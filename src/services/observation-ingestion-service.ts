/**
 * V6.1 M7：观测与回执解耦的写入服务（canonical observation + 多来源 + 冲突版本）。
 *
 * 裁定 19 / PLAN §8.3-13：
 *   - 同字段同时间同值 → 复用 canonical observation 并追加来源（observation_sources）。
 *   - 同键异值 → 进入冲突队列（observation_conflicts），人工裁决，禁止 INSERT OR IGNORE 静默吞修订。
 *
 * 本服务是 historian_samples 唯一写入口的替代层：调用方（导入/回灌/LIMS/化验）不再直接
 * INSERT historian_samples，而是经 ingestObservations 写入 canonical 层；historian_samples
 * 由本服务同步维护为「canonical 值 × 首个回执」的兼容投影，供尚未切换的读路径继续使用。
 *
 * 内存契约（B5 边界，勿回退）：入参是 **Iterable**，不是数组。导入主链必须传
 * better-sqlite3 的 `.iterate()` 游标，让暂存库的行按需流出。首轮实现用 `.all()`
 * 把整份暂存样本物化成两份 JS 数组，50 万行 / 200 万单元格场景下直接击穿 B5 的
 * 有界内存门，而 B5 专项只覆盖 streamHistorianFile、抓不到导入提交阶段的这条回归。
 */
import type Database from 'better-sqlite3';
import { auditRepository } from '../repositories/audit-repository';
import { AuditActionCode } from '../shared/enums/audit';

export interface ObservationInput {
  fieldCode: string;
  sampledAt: string;
  value: number;
}

export interface IngestResult {
  /** 复用已有 canonical observation 的条数（同键同值，追加来源）。 */
  reused: number;
  /** 新建 canonical observation 的条数。 */
  created: number;
  /** 进入冲突队列的条数（同键异值）。 */
  conflicts: number;
  /** 追加的来源关系条数。 */
  sourcesAdded: number;
  /** 因非有限值被显式拒绝的条数（不静默丢弃，如实上报）。 */
  rejected: number;
}

interface ObservationStatements {
  findObs: Database.Statement;
  insertObs: Database.Statement;
  insertSource: Database.Statement;
  insertConflict: Database.Statement;
  findOpenConflict: Database.Statement;
  upsertSample: Database.Statement;
  findExistingBatch: Database.Statement;
}

// 反复导入小批次时复用原生 SQL 句柄，避免每次调用都等待 V8 GC 释放
// better-sqlite3 Statement；不缓存业务数据，也不改变事务边界。
const statementCache = new WeakMap<object, ObservationStatements>();

function getObservationStatements(db: Database.Database): ObservationStatements {
  const cached = statementCache.get(db);
  if (cached) return cached;
  const statements: ObservationStatements = {
    findObs: db.prepare(
      'SELECT observation_id, value FROM historian_observations WHERE field_code = ? AND sampled_at = ?',
    ),
    insertObs: db.prepare(
      'INSERT INTO historian_observations (field_code, sampled_at, value) VALUES (?, ?, ?)',
    ),
    insertSource: db.prepare(
      'INSERT OR IGNORE INTO historian_observation_sources (observation_id, batch_id) VALUES (?, ?)',
    ),
    insertConflict: db.prepare(`
      INSERT INTO historian_observation_conflicts
        (field_code, sampled_at, existing_value, incoming_value, existing_batch, incoming_batch)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    findOpenConflict: db.prepare(`
      SELECT conflict_id FROM historian_observation_conflicts
       WHERE field_code = ? AND sampled_at = ? AND incoming_value = ?
         AND incoming_batch = ? AND status = 'OPEN'
    `),
    // V6.7 J14：血缘来源**从批次继承**，不在这里写字面量。
    // "这批数据是什么来源"是回执的属性而不是每一行的属性；让投影去抄一份字面量，
    // 迟早和回执分家（本仓库在映射签名上刚犯过同型错误，见 K12）。
    // 子查询取不到时退回列默认值，绝不因血缘缺失而让导入失败。
    upsertSample: db.prepare(`
      INSERT INTO historian_samples (batch_id, field_code, sampled_at, value, data_origin)
      VALUES (?, ?, ?, ?,
        COALESCE((SELECT data_origin FROM historian_import_batches WHERE batch_id = ?), 'LEGACY_EXISTING'))
       ON CONFLICT(field_code, sampled_at)
       DO UPDATE SET batch_id = excluded.batch_id, value = excluded.value,
                     data_origin = excluded.data_origin
    `),
    findExistingBatch: db.prepare(
      'SELECT batch_id FROM historian_observation_sources WHERE observation_id = ? ORDER BY id LIMIT 1',
    ),
  };
  statementCache.set(db, statements);
  return statements;
}

/**
 * 把一批观测写入 canonical 层。必须在调用方的事务内执行（本函数不自带事务，
 * 以便与导入回执/血缘同事务提交，满足裁定 20「业务写与审计同一提交语义」）。
 *
 * @param db      数据库句柄
 * @param batchId 来源回执 ID（historian_import_batches.batch_id）
 * @param rows    观测行的**可迭代游标**（已映射 field_code、已规范化时间、已换算值）
 */
export function ingestObservations(
  db: Database.Database,
  batchId: number,
  rows: Iterable<ObservationInput>,
): IngestResult {
  const { findObs, insertObs, insertSource, insertConflict, findOpenConflict, upsertSample, findExistingBatch } = getObservationStatements(db);
  // 冲突去重：同一 (字段, 时刻, 新值, 来源回执) 已有未裁决记录时不再重复入队。
  // 回灌可以对同一批暂存行反复重跑，无此判据会把裁决队列刷成同一件事的成百上千条。
  // 兼容投影：historian_samples 必须镜像 canonical。用 upsert 而非裸 INSERT——
  // 裸 INSERT 在投影残留（samples 有行、observations 无行）时会撞 UNIQUE 并回滚整个导入事务。

  const result: IngestResult = { reused: 0, created: 0, conflicts: 0, sourcesAdded: 0, rejected: 0 };

  for (const row of rows) {
    if (!Number.isFinite(row.value)) { result.rejected++; continue; } // 非有限值不入库（契约：显式拒绝）
    const existing = findObs.get(row.fieldCode, row.sampledAt) as
      | { observation_id: number; value: number }
      | undefined;

    if (!existing) {
      // 全新观测：建 canonical + 来源 + 兼容投影。
      const obsId = insertObs.run(row.fieldCode, row.sampledAt, row.value).lastInsertRowid as number;
      insertSource.run(obsId, batchId);
      // 末尾再传一次 batchId：血缘来源由子查询从该回执继承（见 upsertSample 定义）。
      upsertSample.run(batchId, row.fieldCode, row.sampledAt, row.value, batchId);
      result.created++;
      result.sourcesAdded++;
      continue;
    }

    if (existing.value === row.value) {
      // 同键同值：复用 canonical，追加来源（幂等）。
      const added = insertSource.run(existing.observation_id, batchId).changes;
      result.reused++;
      result.sourcesAdded += added;
      continue;
    }

    // 同键异值：进入冲突队列，不静默吞。兼容投影保持首达观测不变。
    result.conflicts++;
    if (findOpenConflict.get(row.fieldCode, row.sampledAt, row.value, batchId)) continue;
    const existingBatch = findExistingBatch.get(existing.observation_id) as
      | { batch_id: number }
      | undefined;
    insertConflict.run(
      row.fieldCode,
      row.sampledAt,
      existing.value,
      row.value,
      existingBatch?.batch_id ?? null,
      batchId,
    );
  }

  return result;
}

/**
 * 冲突裁决：保留现有值（KEEP）/ 替换为新值（REPLACE）/ 驳回（REJECTED）。
 * REPLACE 时同步更新 canonical 值与兼容投影。
 *
 * 裁定 20：人工改写测量事实属业务写，审计必须与之同提交语义——审计写在同一事务内。
 *
 * ⚠ 尚无 IPC / preload 出口：本函数当前只被服务层与专项调用。裁决界面属 P8 例外抽屉
 * 或独立裁决面板的范围，未落地前不得宣称「冲突可由操作员裁决」。加后端专用例外来
 * 制造「可达」假象正是 F-35 批评的欠账，故不加。
 */
export function resolveObservationConflict(
  db: Database.Database,
  conflictId: number,
  resolution: 'RESOLVED_KEEP' | 'RESOLVED_REPLACE' | 'REJECTED',
  resolvedBy: string,
  note?: string,
): void {
  const operator = typeof resolvedBy === 'string' ? resolvedBy.trim() : '';
  if (!operator) throw new Error('冲突裁决必须记录裁决人');
  const conflict = db.prepare(
    'SELECT * FROM historian_observation_conflicts WHERE conflict_id = ?'
  ).get(conflictId) as
    | {
        conflict_id: number;
        field_code: string;
        sampled_at: string;
        existing_value: number;
        incoming_value: number;
        existing_batch: number | null;
        incoming_batch: number;
        status: string;
      }
    | undefined;
  if (!conflict) throw new Error(`冲突记录不存在：${conflictId}`);
  if (conflict.status !== 'OPEN') throw new Error(`冲突记录已裁决（${conflict.status}），不能重复处理`);

  const now = new Date().toISOString();
  db.transaction(() => {
    if (resolution === 'RESOLVED_REPLACE') {
      db.prepare(
        'UPDATE historian_observations SET value = ? WHERE field_code = ? AND sampled_at = ?'
      ).run(conflict.incoming_value, conflict.field_code, conflict.sampled_at);
      db.prepare(
        'UPDATE historian_samples SET value = ?, batch_id = ? WHERE field_code = ? AND sampled_at = ?'
      ).run(conflict.incoming_value, conflict.incoming_batch, conflict.field_code, conflict.sampled_at);
      const obs = db.prepare(
        'SELECT observation_id FROM historian_observations WHERE field_code = ? AND sampled_at = ?'
      ).get(conflict.field_code, conflict.sampled_at) as { observation_id: number } | undefined;
      if (obs) {
        // 新值来源登记为该观测的来源。同时**摘除**只提供过旧值的原来源：
        // 保留它等于让那个回执为一个它从未上报过的值背书，血缘就成了伪证。
        db.prepare(
          'INSERT OR IGNORE INTO historian_observation_sources (observation_id, batch_id) VALUES (?, ?)'
        ).run(obs.observation_id, conflict.incoming_batch);
        if (conflict.existing_batch != null && conflict.existing_batch !== conflict.incoming_batch) {
          db.prepare(
            'DELETE FROM historian_observation_sources WHERE observation_id = ? AND batch_id = ?'
          ).run(obs.observation_id, conflict.existing_batch);
        }
      }
    }
    db.prepare(
      `UPDATE historian_observation_conflicts
       SET status = ?, resolved_by = ?, resolved_at = ?, resolution_note = ?
       WHERE conflict_id = ?`
    ).run(resolution, operator, now, note ?? null, conflictId);
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.OBSERVATION_CONFLICT_RESOLVED,
      action_target_type: 'historian_observation_conflict',
      action_target_id: conflictId,
      operator_name: operator,
      detail_json: JSON.stringify({
        resolution,
        field_code: conflict.field_code,
        sampled_at: conflict.sampled_at,
        existing_value: conflict.existing_value,
        incoming_value: conflict.incoming_value,
        existing_batch: conflict.existing_batch,
        incoming_batch: conflict.incoming_batch,
        note: note ?? null,
      }),
    });
  })();
}
