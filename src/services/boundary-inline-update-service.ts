/**
 * Batch 3（P2）：红线总表跨表原地保存服务 + 旧快照失效 + 最近 5 任务试检。
 *
 * 事务与安全：
 * - 单一 SQLite 事务内更新目标来源（field_dictionary / industrial_limits / constraint_rules）；
 * - 同步将关联旧快照登记失效（幂等表 boundary_snapshot_invalidations，兼容精简测试库）；
 * - 区间校验 min <= max，拒绝 NaN / Infinity；
 * - 试检只读最近 5 个任务，零副作用。
 */
import type Database from 'better-sqlite3';

export type BoundaryInlineTargetKind = 'dict' | 'industrial_limit' | 'constraint_rule';

export interface InlineBoundaryUpdateInput {
  targetKind: BoundaryInlineTargetKind;
  fieldCode: string;
  processCode?: string | null;
  targetId?: number | null;
  min?: number | null;
  max?: number | null;
  unit?: string | null;
  repeatabilityR?: number | null;
  note?: string | null;
}

export interface InlineBoundaryUpdateResult {
  targetKind: BoundaryInlineTargetKind;
  fieldCode: string;
  updatedRows: number;
  invalidatedSnapshots: number;
  updatedAt: string;
  summary: string;
}

export interface BoundaryDryRunTaskResult {
  taskId: number;
  taskCode: string;
  taskName: string;
  status: 'pass' | 'violation' | 'no_data';
  observedValue: number | null;
  reason: string;
}

export interface BoundaryDryRunResult {
  fieldCode: string;
  min: number | null;
  max: number | null;
  checkedCount: number;
  violationCount: number;
  passCount: number;
  noDataCount: number;
  tasks: BoundaryDryRunTaskResult[];
}

export interface BoundaryServiceDeps {
  db?: Database.Database;
}

function loadDefaultDb(): Database.Database {
  // 延迟加载，避免纯 Node 单测注入内存 DB 时静态触发 Electron 初始化。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../main/database') as { getDatabase: () => Database.Database };
  return mod.getDatabase();
}

function resolveDb(deps?: BoundaryServiceDeps): Database.Database {
  return deps?.db ?? loadDefaultDb();
}

function tableExists(db: Database.Database, name: string): boolean {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1").get(name));
  } catch {
    return false;
  }
}

function tableColumns(db: Database.Database, name: string): Set<string> {
  if (!tableExists(db, name)) return new Set();
  try {
    const rows = db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>;
    return new Set(rows.map(r => r.name));
  } catch {
    return new Set();
  }
}

function assertValidRange(min?: number | null, max?: number | null): void {
  if (min != null && (typeof min !== 'number' || !Number.isFinite(min))) {
    throw new Error('下限必须是有限数值');
  }
  if (max != null && (typeof max !== 'number' || !Number.isFinite(max))) {
    throw new Error('上限必须是有限数值');
  }
  if (min != null && max != null && min > max) {
    throw new Error(`区间不合法：下限 (${min}) 不能大于上限 (${max})`);
  }
}

function clearQuantityCacheSafely(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('./industrial-quantity-service') as { industrialQuantityService?: { clearCache?: () => void } };
    mod.industrialQuantityService?.clearCache?.();
  } catch {
    // 纯 Node 单测无 Electron 环境时忽略缓存清理
  }
}

/** 同事务失效受影响的生产证据快照（对齐 production_evidence_snapshots 权威状态）。 */
function invalidateAffectedEvidenceSnapshots(
  db: Database.Database,
  processCode: string | null,
  reason: string,
  now: string,
): number {
  const pesCols = tableColumns(db, 'production_evidence_snapshots');
  if (!pesCols.has('snapshot_status') || !pesCols.has('invalidated_at')) {
    return 0;
  }
  const hasAnalysisTasks = tableExists(db, 'analysis_tasks');
  if (processCode && hasAnalysisTasks) {
    const info = db.prepare(`
      UPDATE production_evidence_snapshots
      SET snapshot_status = 'STALE',
          invalidated_at = ?,
          invalidation_reason = ?
      WHERE snapshot_status = 'ACTIVE'
        AND task_id IN (SELECT id FROM analysis_tasks WHERE process_code = ?)
    `).run(now, reason, processCode);
    return info.changes;
  }
  const info = db.prepare(`
    UPDATE production_evidence_snapshots
    SET snapshot_status = 'STALE',
        invalidated_at = ?,
        invalidation_reason = ?
    WHERE snapshot_status = 'ACTIVE'
  `).run(now, reason);
  return info.changes;
}

function writeBoundaryAuditLog(
  db: Database.Database,
  input: InlineBoundaryUpdateInput,
  fieldCode: string,
  by: string,
  updatedRows: number,
  invalidatedSnapshots: number,
): void {
  if (!tableExists(db, 'audit_logs')) return;
  try {
    db.prepare(`
      INSERT INTO audit_logs (
        action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      'BOUNDARY_INLINE_UPDATED',
      input.targetKind,
      input.targetId ?? 0,
      fieldCode,
      by,
      JSON.stringify({
        target_kind: input.targetKind,
        field_code: fieldCode,
        process_code: input.processCode ?? null,
        min: input.min ?? null,
        max: input.max ?? null,
        unit: input.unit ?? null,
        repeatability_r: input.repeatabilityR ?? null,
        note: input.note ?? null,
        updated_rows: updatedRows,
        invalidated_snapshots: invalidatedSnapshots,
      }),
    );
  } catch {
    // 审计写失败不覆盖主事务语义
  }
}

/** 同事务落回字典 / 极值 / 规则，并失效关联旧生产证据快照。 */
export function applyInlineBoundaryUpdate(
  input: InlineBoundaryUpdateInput,
  actor?: { username?: string },
  deps?: BoundaryServiceDeps,
): InlineBoundaryUpdateResult {
  const fieldCode = String(input.fieldCode || '').trim();
  if (!fieldCode) throw new Error('fieldCode 不能为空');
  assertValidRange(input.min, input.max);
  if (input.repeatabilityR != null && (typeof input.repeatabilityR !== 'number' || !Number.isFinite(input.repeatabilityR) || input.repeatabilityR <= 0)) {
    throw new Error('重复性限 r 必须是大于 0 的有限数值');
  }

  const db = resolveDb(deps);
  const now = new Date().toISOString();
  const by = actor?.username || 'system';
  const pc = input.processCode ? String(input.processCode).trim() : null;

  const commit = db.transaction((): { updatedRows: number; invalidatedSnapshots: number } => {
    let updatedRows = 0;

    if (input.targetKind === 'dict') {
      const cols = tableColumns(db, 'field_dictionary');
      if (cols.size === 0) throw new Error('field_dictionary 表不存在');
      const sets: string[] = [];
      const params: unknown[] = [];
      if (cols.has('safe_range_min') && input.min !== undefined) { sets.push('safe_range_min = ?'); params.push(input.min); }
      if (cols.has('safe_range_max') && input.max !== undefined) { sets.push('safe_range_max = ?'); params.push(input.max); }
      if (cols.has('unit') && input.unit !== undefined) { sets.push('unit = ?'); params.push(input.unit); }
      if (cols.has('repeatability_r') && input.repeatabilityR !== undefined) { sets.push('repeatability_r = ?'); params.push(input.repeatabilityR); }
      if (cols.has('repeatability_note') && input.note !== undefined && input.repeatabilityR !== undefined) {
        sets.push('repeatability_note = ?');
        params.push(input.note);
      }
      if (cols.has('updated_at')) { sets.push('updated_at = ?'); params.push(now); }
      if (sets.length === 0) throw new Error('没有可更新的字典列');
      params.push(fieldCode);
      const info = db.prepare(`UPDATE field_dictionary SET ${sets.join(', ')} WHERE field_code = ?`).run(...params);
      updatedRows = info.changes;
      if (updatedRows === 0) throw new Error(`未找到字段字典记录：${fieldCode}`);
    } else if (input.targetKind === 'industrial_limit') {
      const cols = tableColumns(db, 'industrial_limits');
      if (cols.size === 0) throw new Error('industrial_limits 表不存在');
      const sets: string[] = [];
      const params: unknown[] = [];
      if (cols.has('min_value') && input.min !== undefined && input.min !== null) { sets.push('min_value = ?'); params.push(input.min); }
      if (cols.has('max_value') && input.max !== undefined && input.max !== null) { sets.push('max_value = ?'); params.push(input.max); }
      if (cols.has('unit') && input.unit !== undefined) { sets.push('unit = ?'); params.push(input.unit); }
      if (cols.has('updated_at')) { sets.push('updated_at = ?'); params.push(now); }
      if (sets.length === 0) throw new Error('没有可更新的工业极值列');
      params.push(fieldCode);
      const info = db.prepare(`UPDATE industrial_limits SET ${sets.join(', ')} WHERE param_code = ?`).run(...params);
      updatedRows = info.changes;
      if (updatedRows === 0) throw new Error(`未找到工业极值记录：${fieldCode}`);
    } else if (input.targetKind === 'constraint_rule') {
      const cols = tableColumns(db, 'constraint_rules');
      if (cols.size === 0) throw new Error('constraint_rules 表不存在');
      const sets: string[] = [];
      const params: unknown[] = [];
      if (cols.has('lower_bound') && input.min !== undefined) { sets.push('lower_bound = ?'); params.push(input.min); }
      if (cols.has('upper_bound') && input.max !== undefined) { sets.push('upper_bound = ?'); params.push(input.max); }
      if (cols.has('rule_description') && input.note !== undefined) { sets.push('rule_description = ?'); params.push(input.note); }
      if (cols.has('updated_at')) { sets.push('updated_at = ?'); params.push(now); }
      if (sets.length === 0) throw new Error('没有可更新的约束规则列');
      let where = '';
      if (input.targetId && cols.has('id')) {
        where = 'id = ?';
        params.push(input.targetId);
      } else if (cols.has('target_scope_code')) {
        where = 'target_scope_code = ?';
        params.push(fieldCode);
      } else {
        throw new Error('更新约束规则必须指定 targetId');
      }
      const info = db.prepare(`UPDATE constraint_rules SET ${sets.join(', ')} WHERE ${where}`).run(...params);
      updatedRows = info.changes;
      if (updatedRows === 0) throw new Error(`未找到约束规则记录：${input.targetId || fieldCode}`);
    }

    const reason = `原地修改边界 ${input.targetKind}(${fieldCode}) [${input.min ?? '—'}, ${input.max ?? '—'}]${input.unit ? ' ' + input.unit : ''}`;
    const invalidatedSnapshots = invalidateAffectedEvidenceSnapshots(db, pc, reason, now);
    writeBoundaryAuditLog(db, input, fieldCode, by, updatedRows, invalidatedSnapshots);

    return { updatedRows, invalidatedSnapshots };
  });

  const outcome = commit();
  clearQuantityCacheSafely();
  return {
    targetKind: input.targetKind,
    fieldCode,
    updatedRows: outcome.updatedRows,
    invalidatedSnapshots: outcome.invalidatedSnapshots,
    updatedAt: now,
    summary: `已更新 ${input.targetKind}（${fieldCode}）${outcome.updatedRows} 条记录，并标记 ${outcome.invalidatedSnapshots} 个旧快照失效`,
  };
}

/** 从真实三张任务值表联合提取指定任务与字段的实测数值。 */
function readTaskObservedValue(db: Database.Database, taskId: number, fieldCode: string): number | null {
  const lookups: Array<{ table: string; col: string }> = [
    { table: 'task_process_metric_values', col: 'actual_value' },
    { table: 'task_raw_material_metric_values', col: 'value_number' },
    { table: 'task_product_result_values', col: 'actual_value_number' },
  ];
  for (const { table, col } of lookups) {
    if (!tableExists(db, table)) continue;
    try {
      const row = db.prepare(
        `SELECT ${col} AS v FROM ${table} WHERE task_id = ? AND field_code = ? AND ${col} IS NOT NULL LIMIT 1`,
      ).get(taskId, fieldCode) as { v?: number | null } | undefined;
      if (row && typeof row.v === 'number' && Number.isFinite(row.v)) {
        return row.v;
      }
    } catch {
      // 单表查询异常继续下一张值表
    }
  }
  return null;
}

/** 对最近 5 个任务试检新边界区间 [min, max]（纯只读）。 */
export function dryRunBoundaryOnRecentTasks(
  input: { fieldCode: string; processCode?: string | null; min?: number | null; max?: number | null },
  deps?: BoundaryServiceDeps,
): BoundaryDryRunResult {
  const fieldCode = String(input.fieldCode || '').trim();
  if (!fieldCode) throw new Error('fieldCode 不能为空');
  assertValidRange(input.min, input.max);

  const db = resolveDb(deps);
  const pc = input.processCode ? String(input.processCode).trim() : null;
  if (!tableExists(db, 'analysis_tasks')) {
    return {
      fieldCode,
      min: input.min ?? null,
      max: input.max ?? null,
      checkedCount: 0,
      violationCount: 0,
      passCount: 0,
      noDataCount: 0,
      tasks: [],
    };
  }

  const sql = pc
    ? 'SELECT id, task_code, task_name FROM analysis_tasks WHERE process_code = ? ORDER BY id DESC LIMIT 5'
    : 'SELECT id, task_code, task_name FROM analysis_tasks ORDER BY id DESC LIMIT 5';
  const recentTasks = (pc
    ? db.prepare(sql).all(pc)
    : db.prepare(sql).all()) as Array<{ id: number; task_code?: string; task_name?: string }>;

  const results: BoundaryDryRunTaskResult[] = recentTasks.map(task => {
    const observed = readTaskObservedValue(db, task.id, fieldCode);

    if (observed === null) {
      return {
        taskId: task.id,
        taskCode: String(task.task_code || `#${task.id}`),
        taskName: String(task.task_name || `任务 #${task.id}`),
        status: 'no_data',
        observedValue: null,
        reason: `未录入 ${fieldCode} 数值`,
      };
    }
    if (input.min != null && observed < input.min) {
      return {
        taskId: task.id,
        taskCode: String(task.task_code || `#${task.id}`),
        taskName: String(task.task_name || `任务 #${task.id}`),
        status: 'violation',
        observedValue: observed,
        reason: `低于下限：实测 ${observed} < ${input.min}`,
      };
    }
    if (input.max != null && observed > input.max) {
      return {
        taskId: task.id,
        taskCode: String(task.task_code || `#${task.id}`),
        taskName: String(task.task_name || `任务 #${task.id}`),
        status: 'violation',
        observedValue: observed,
        reason: `超出上限：实测 ${observed} > ${input.max}`,
      };
    }
    return {
      taskId: task.id,
      taskCode: String(task.task_code || `#${task.id}`),
      taskName: String(task.task_name || `任务 #${task.id}`),
      status: 'pass',
      observedValue: observed,
      reason: `在边界内：实测 ${observed}`,
    };
  });

  return {
    fieldCode,
    min: input.min ?? null,
    max: input.max ?? null,
    checkedCount: results.length,
    violationCount: results.filter(r => r.status === 'violation').length,
    passCount: results.filter(r => r.status === 'pass').length,
    noDataCount: results.filter(r => r.status === 'no_data').length,
    tasks: results,
  };
}
