/**
 * 迁移 v66：V6.1 M7：观测与回执解耦（canonical observation + 多来源 + 冲突版本）、按工艺必需稳态键、批次质量聚合
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireIndex } from './helpers';

function migrateV66ObservationDecoupling(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const columnExists = (table: string, column: string): boolean =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(r => r.name === column);

  // 存量夹具会把 user_version 回拨后重迁，此时 v66 产物可能仍在。
  // 允许重建的条件：观测事实**能够从 historian_samples 无损重建**。
  // 两类事实重建不出来，遇到就 loud 失败，绝不静默丢弃可追溯证据：
  //   ① 冲突记录（含已裁决的）——samples 里根本没有这一维度；
  //   ② 多来源观测——historian_samples 带全局 UNIQUE(field_code, sampled_at)，
  //      一个键只能存一个 batch_id，回填必然把「N 个回执共同上报同一观测」压成 1 条。
  // 首轮的判据是「无冲突即可重建」，理由写的是「多来源必然落冲突表」——不成立：
  //   同键同值走的是复用分支，压根不产生冲突行。按那个判据放行会静默抹掉多来源血缘。
  if (tableExists('historian_observations')) {
    const obsRows = (db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get() as { n: number }).n;
    if (obsRows > 0) {
      const conflictRows = tableExists('historian_observation_conflicts')
        ? (db.prepare('SELECT COUNT(*) AS n FROM historian_observation_conflicts').get() as { n: number }).n : 0;
      if (conflictRows > 0) {
        throw new MigrationError(
          `[v66] 观测表已有 ${obsRows} 行事实且存在 ${conflictRows} 条冲突记录，拒绝重建`
        );
      }
      const multiSourceRows = tableExists('historian_observation_sources')
        ? (db.prepare(`SELECT COUNT(*) AS n FROM (
             SELECT observation_id FROM historian_observation_sources
              GROUP BY observation_id HAVING COUNT(*) > 1)`).get() as { n: number }).n
        : 0;
      if (multiSourceRows > 0) {
        throw new MigrationError(
          `[v66] 观测表已有 ${obsRows} 行事实且存在 ${multiSourceRows} 条多来源观测（无法从兼容投影重建），拒绝重建`
        );
      }
    }
    db.exec('DROP TABLE IF EXISTS historian_observation_conflicts');
    db.exec('DROP TABLE IF EXISTS historian_observation_sources');
    db.exec('DROP TABLE IF EXISTS historian_observations');
  }
  // 首轮曾计划建 production_batch_quality_summary 视图并留下这句 DROP，最终改为不建视图。
  // 保留这一句只为清理「在改主意之前跑过 v66」的开发库残留，正常链路上它是 no-op。
  db.exec('DROP VIEW IF EXISTS production_batch_quality_summary');

  // 1) canonical observation 表
  db.exec(`
    CREATE TABLE historian_observations (
      observation_id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code     TEXT NOT NULL,
      sampled_at     TEXT NOT NULL,
      value          REAL NOT NULL,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(field_code, sampled_at)
    );
    CREATE INDEX idx_obs_field_time ON historian_observations(field_code, sampled_at);
    CREATE INDEX idx_obs_time       ON historian_observations(sampled_at);

    CREATE TABLE historian_observation_sources (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      observation_id INTEGER NOT NULL,
      batch_id       INTEGER NOT NULL,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(observation_id, batch_id),
      FOREIGN KEY (observation_id) REFERENCES historian_observations(observation_id),
      FOREIGN KEY (batch_id)       REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_obs_src_batch ON historian_observation_sources(batch_id);
    CREATE INDEX idx_obs_src_obs   ON historian_observation_sources(observation_id);

    CREATE TABLE historian_observation_conflicts (
      conflict_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code     TEXT NOT NULL,
      sampled_at     TEXT NOT NULL,
      existing_value REAL NOT NULL,
      incoming_value REAL NOT NULL,
      existing_batch INTEGER,
      incoming_batch INTEGER NOT NULL,
      status         TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RESOLVED_KEEP','RESOLVED_REPLACE','REJECTED')),
      resolved_by    TEXT,
      resolved_at    TEXT,
      resolution_note TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (existing_batch) REFERENCES historian_import_batches(batch_id),
      FOREIGN KEY (incoming_batch) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_obs_conflict_key ON historian_observation_conflicts(field_code, sampled_at, status);
  `);

  // 2) 按工艺必需稳态键：复用 field_dictionary（既有真相表），不建平行表。
  if (!columnExists('field_dictionary', 'is_steady_required')) {
    db.exec(`ALTER TABLE field_dictionary ADD COLUMN is_steady_required INTEGER NOT NULL DEFAULT 0`);
  }

  // 3) 批次质量聚合：不建视图（视图依赖的表在反向演练时会被摘除，视图变孤儿导致迁移链断裂）。
  //   口径的唯一实现是 src/services/batch-quality-summary.ts，本迁移不产出任何数据库对象。

  // 4) 存量回填：historian_samples → canonical observation + 单来源。
  //   同 (field_code, sampled_at) 多行时取最小 batch_id 的值为 canonical（与旧 INSERT OR IGNORE 语义一致：
  //   首达观测胜出），其余行生成来源关系。异值冲突在旧库不可能存在（UNIQUE 约束保证），故无需回填冲突。
  if (tableExists('historian_samples')) {
    // 回填观测：同 (field_code, sampled_at) 取最小 id 的值为 canonical（首达观测语义）。
    db.exec(`
      INSERT OR IGNORE INTO historian_observations (field_code, sampled_at, value)
        SELECT field_code, sampled_at, value FROM historian_samples
        WHERE id IN (SELECT MIN(id) FROM historian_samples GROUP BY field_code, sampled_at);
    `);
    // 回填来源：只回填 batch_id 在 historian_import_batches 中真实存在的行（过滤孤儿，
    // 夹具库可能构造了指向不存在回执的 samples）。孤儿样本的 canonical 观测仍保留，
    // 但来源关系不建行——服务层写入时会逐条校验回执存在性。
    db.exec(`
      INSERT OR IGNORE INTO historian_observation_sources (observation_id, batch_id)
        SELECT o.observation_id, s.batch_id
        FROM historian_samples s
        JOIN historian_observations o ON o.field_code = s.field_code AND o.sampled_at = s.sampled_at
        WHERE EXISTS (SELECT 1 FROM historian_import_batches b WHERE b.batch_id = s.batch_id);
    `);
  }

  verifyV66ObservationDecoupling(db);
}

function verifyV66ObservationDecoupling(db: Database.Database): void {
  const context = '[v66]';
  requireExactColumns(db, context, 'historian_observations', [
    'observation_id', 'field_code', 'sampled_at', 'value', 'created_at',
  ]);
  requireExactColumns(db, context, 'historian_observation_sources', [
    'id', 'observation_id', 'batch_id', 'created_at',
  ]);
  requireExactColumns(db, context, 'historian_observation_conflicts', [
    'conflict_id', 'field_code', 'sampled_at', 'existing_value', 'incoming_value',
    'existing_batch', 'incoming_batch', 'status', 'resolved_by', 'resolved_at', 'resolution_note', 'created_at',
  ]);
  requireIndex(db, context, 'historian_observations', 'idx_obs_field_time');
  requireIndex(db, context, 'historian_observation_sources', 'idx_obs_src_batch');
  requireIndex(db, context, 'historian_observation_conflicts', 'idx_obs_conflict_key');
  // is_steady_required 列
  const col = (db.prepare(`PRAGMA table_info(field_dictionary)`).all() as Array<{ name: string }>)
    .some(r => r.name === 'is_steady_required');
  if (!col) throw new MigrationError(`${context} field_dictionary.is_steady_required 缺失`);
}

/**
 * v66 反向：只摘除观测三表。
 *
 * 守卫阻断**任何**冲突记录（不止 OPEN）与多来源观测：已裁决的冲突是人工改写测量事实的
 * 唯一证据，多来源关系无法从 historian_samples 的兼容投影重建（该表 (field_code, sampled_at)
 * 全局唯一，一个键只存得下一个回执）。首轮只挡 OPEN，等于允许静默丢弃这两类事实。
 *
 * `field_dictionary.is_steady_required` **保留不摘**：SQLite 的 DROP COLUMN 在本项目的
 * 存量库上不可靠，重建 field_dictionary 会波及大量外键引用；该列默认 0，留着对 v65 及以下
 * 的代码完全无副作用，重迁 v66 时由 columnExists 判据跳过。（首轮注释写"反向用重建法"，
 * 而 SQL 里根本没有这段——注释与代码不符本身就是缺陷，此处按实际行为如实描述。）
 */
export const V66_REVERSE_SQL = `
  CREATE TEMP TABLE _v66_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v66_reverse_guard_check BEFORE INSERT ON _v66_reverse_guard
  WHEN EXISTS (SELECT 1 FROM historian_observation_conflicts)
    OR EXISTS (SELECT 1 FROM historian_observation_sources
                GROUP BY observation_id HAVING COUNT(*) > 1)
  BEGIN
    SELECT RAISE(ABORT, 'v66 反向阻断：存在冲突记录或多来源观测，这两类事实无法从兼容投影重建');
  END;
  INSERT INTO _v66_reverse_guard DEFAULT VALUES;
  DROP TRIGGER _v66_reverse_guard_check;
  DROP TABLE _v66_reverse_guard;
  DROP TABLE IF EXISTS historian_observation_conflicts;
  DROP TABLE IF EXISTS historian_observation_sources;
  DROP TABLE IF EXISTS historian_observations;
`;

// ─── v67：analysis_tasks 标准证据时间窗（M10 / PLAN §8.9 末段）────────────────────
//
// 问题（本轮实测确认的源码事实）：任务上根本没有「这批数据发生在什么时候」这一列。
//   task-context-builder 的 buildEventTimeline 因此拿 `analysis_tasks.created_at`
//   当历史参考时间，取它 ±24h 的 process_events。稳态窗任务的窗可能是 2026-06-27，
//   任务却在今天才落库——查出来的是「今天前后的事件」，与该批数据毫无关系。
//
// 本包只补三列 + 一条索引，不建表、不改既有列、不动任何业务行的语义：
//   evidence_window_start / evidence_window_end  证据窗（半闭区间按 <= 处理，与
//     batch_process_windows / steady_state_windows 既有查询口径一致）；
//   evidence_window_source                       窗从哪来（steady_window /
//     batch_process_window），用于区分「有据可查」与「服务层回填」，不允许写 'created_at'。
//
// 三列均为裸列（不挂 FK）：与 v47 的 analysis_tasks 4 列同理——SQLite 的
//   ALTER TABLE DROP COLUMN 不允许删「被外键定义引用的列」，挂 FK 会让本包的反向脚本
//   只能靠重建 analysis_tasks 回退（SM2 串行纪律要求反向必须可执行）。
//
// 存量回填按「与写侧同一条选窗规则」执行，不臆造：
//   ① 稳态窗任务：steady_state_windows.task_id 命中 → MIN(win_start)/MAX(win_end)。
//      现行 mode='task' 是一窗一任务，MIN/MAX 即该窗本身；用聚合只是防御历史多窗数据。
//   ② 生产批次任务：按 production_batch_id + 批次 process_code，复刻
//      production-batch-task-service.prepare() 的 `ORDER BY confidence DESC,
//      window_end DESC, id DESC LIMIT 1`，回填出的窗与该任务当初实际取数的窗一致。
//   ③ 两者都不命中 → 三列保持 NULL。绝不用 created_at 兜底：那正是本包要消灭的错误口径，
//      写进列里只会把「不知道」伪装成「知道」。

export const migration: VersionedMigration = {
  version: 66,
  label: 'V6.1 M7：观测与回执解耦（canonical observation + 多来源 + 冲突版本）、按工艺必需稳态键、批次质量聚合',
  statements: [],
  run: migrateV66ObservationDecoupling,
};
