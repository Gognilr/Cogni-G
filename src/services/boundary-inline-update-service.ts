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

function ensureInvalidationSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS boundary_snapshot_invalidations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL,
      process_code TEXT,
      target_kind TEXT NOT NULL,
      reason TEXT NOT NULL,
      invalidated_by TEXT NOT NULL,
      invalidated_at TEXT NOT NULL
    );
  `);
}

/** 同事务落回字典 / 极值 / 规则，并失效关联旧边界快照。 */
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
      if (cols.has('description') && input.note !== undefined) { sets.push('description = ?'); params.push(input.note); }
      if (cols.has('updated_at')) { sets.push('updated_at = ?'); params.push(now); }
      if (sets.length === 0) throw new Error('没有可更新的字典列');
      params.push(fieldCode);
      const info = db.prepare(`UPDATE field_dictionary SET ${sets.join(', ')} WHERE field_code = ?`).run(...params);
      updatedRows = info.changes;
      if (updatedRows === 0) throw new Error(`未找到字段字典记录：${fieldCode}`);
    } else if (input.targetKind === 'industrial_limit') {
      const cols = tableColumns(db, 'industrial_limits');
      if (cols.size === 0) throw new Error('industrial_limits 表不存在');
      const minCol = cols.has('min_value') ? 'min_value' : (cols.has('lower_limit') ? 'lower_limit' : null);
      const maxCol = cols.has('max_value') ? 'max_value' : (cols.has('upper_limit') ? 'upper_limit' : null);
      const sets: string[] = [];
      const params: unknown[] = [];
      if (minCol && input.min !== undefined) { sets.push(`${minCol} = ?`); params.push(input.min); }
      if (maxCol && input.max !== undefined) { sets.push(`${maxCol} = ?`); params.push(input.max); }
      if (cols.has('unit') && input.unit !== undefined) { sets.push('unit = ?'); params.push(input.unit); }
      if (cols.has('updated_at')) { sets.push('updated_at = ?'); params.push(now); }
      if (sets.length === 0) throw new Error('没有可更新的工业极值列');
      let where = 'field_code = ?';
      params.push(fieldCode);
      if (input.targetId && cols.has('id')) {
        where = 'id = ?';
        params.length = 0;
        if (minCol && input.min !== undefined) params.push(input.min);
        if (maxCol && input.max !== undefined) params.push(input.max);
        if (cols.has('unit') && input.unit !== undefined) params.push(input.unit);
        if (cols.has('updated_at')) params.push(now);
        params.push(input.targetId);
      } else if (pc && cols.has('process_code')) {
        where += ' AND process_code = ?';
        params.push(pc);
      }
      const info = db.prepare(`UPDATE industrial_limits SET ${sets.join(', ')} WHERE ${where}`).run(...params);
      updatedRows = info.changes;
      if (updatedRows === 0) throw new Error(`未找到工业极值记录：${fieldCode}`);
    } else if (input.targetKind === 'constraint_rule') {
      const cols = tableColumns(db, 'constraint_rules');
      if (cols.size === 0) throw new Error('constraint_rules 表不存在');
      const sets: string[] = [];
      const params: unknown[] = [];
      if (cols.has('min_value') && input.min !== undefined) { sets.push('min_value = ?'); params.push(input.min); }
      if (cols.has('max_value') && input.max !== undefined) { sets.push('max_value = ?'); params.push(input.max); }
      if (cols.has('description') && input.note !== undefined) { sets.push('description = ?'); params.push(input.note); }
      if (cols.has('updated_at')) { sets.push('updated_at = ?'); params.push(now); }
      if (sets.length === 0) throw new Error('没有可更新的约束规则列');
      let where = '';
      if (input.targetId && cols.has('id')) {
        where = 'id = ?';
        params.push(input.targetId);
      } else if (cols.has('field_code')) {
        where = 'field_code = ?';
        params.push(fieldCode);
      } else {
        throw new Error('更新约束规则必须指定 targetId');
      }
      const info = db.prepare(`UPDATE constraint_rules SET ${sets.join(', ')} WHERE ${where}`).run(...params);
      updatedRows = info.changes;
      if (updatedRows === 0) throw new Error(`未找到约束规则记录：${input.targetId || fieldCode}`);
    }

    // 登记并失效相关旧快照
    ensureInvalidationSchema(db);
    let invalidatedSnapshots = 0;
    const snapCols = tableColumns(db, 'decision_snapshots');
    if (snapCols.has('id')) {
      invalidatedSnapshots = Number((db.prepare('SELECT COUNT(*) AS cnt FROM decision_snapshots').get() as { cnt?: number })?.cnt || 0);
      if (snapCols.has('is_stale')) {
        db.prepare('UPDATE decision_snapshots SET is_stale = 1').run();
      }
    }
    db.prepare(`
      INSERT INTO boundary_snapshot_invalidations (
        field_code, process_code, target_kind, reason, invalidated_by, invalidated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      fieldCode,
      pc,
      input.targetKind,
      `原地修改边界 [${input.min ?? '—'}, ${input.max ?? '—'}]${input.unit ? ' ' + input.unit : ''}`,
      by,
      now,
    );

    return { updatedRows, invalidatedSnapshots };
  });

  const outcome = commit();
  return {
    targetKind: input.targetKind,
    fieldCode,
    updatedRows: outcome.updatedRows,
    invalidatedSnapshots: outcome.invalidatedSnapshots,
    updatedAt: now,
    summary: `已更新 ${input.targetKind}（${fieldCode}）${outcome.updatedRows} 条记录，并标记 ${outcome.invalidatedSnapshots} 个旧快照失效`,
  };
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
  if (!tableExists(db, 'tasks')) {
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

  const tCols = tableColumns(db, 'tasks');
  const codeExpr = tCols.has('task_code') ? 'task_code' : "'' AS task_code";
  const nameExpr = tCols.has('task_name') ? 'task_name' : (tCols.has('title') ? 'title AS task_name' : "'' AS task_name");
  const sql = pc && tCols.has('process_code')
    ? `SELECT id, ${codeExpr}, ${nameExpr} FROM tasks WHERE process_code = ? ORDER BY id DESC LIMIT 5`
    : `SELECT id, ${codeExpr}, ${nameExpr} FROM tasks ORDER BY id DESC LIMIT 5`;
  const recentTasks = (pc && tCols.has('process_code')
    ? db.prepare(sql).all(pc)
    : db.prepare(sql).all()) as Array<{ id: number; task_code?: string; task_name?: string }>;

  const mvCols = tableColumns(db, 'task_metric_values');
  const hasMv = mvCols.has('task_id') && mvCols.has('field_code') && (mvCols.has('value_num') || mvCols.has('metric_value'));
  const valCol = mvCols.has('value_num') ? 'value_num' : 'metric_value';

  const results: BoundaryDryRunTaskResult[] = recentTasks.map(task => {
    let observed: number | null = null;
    if (hasMv) {
      try {
        const row = db.prepare(`SELECT ${valCol} AS v FROM task_metric_values WHERE task_id = ? AND field_code = ? LIMIT 1`)
          .get(task.id, fieldCode) as { v?: number | null } | undefined;
        if (row && typeof row.v === 'number' && Number.isFinite(row.v)) observed = row.v;
      } catch {
        observed = null;
      }
    }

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
