import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { AuditActionCode } from '../shared/enums/audit';
import { auditRepository } from '../repositories/audit-repository';
import { recordOrigin, recordTransformation } from './data-provenance-service';

/** V6.8 S4-2b：scaleup_basis = 放大推演的基准值（起始规模的值贴着目标级字段名，不是目标装置读数）。 */
export type TaskValueEvidenceKind = 'file' | 'batch' | 'manual' | 'scaleup_basis' | 'unclassified';
export type TaskValueEvidenceState = 'file' | 'batch' | 'manual_entry' | 'manual_modified' | 'mismatch' | 'scaleup_basis' | 'unclassified';

/** 放大推演基准值行的血缘来源系统标记（建任务时逐值写入，见 scaleup-deduction-service）。 */
export const SCALEUP_BASIS_LINEAGE_SOURCE_SYSTEM = 'SCALEUP_BASIS';

export interface TaskValueEvidenceSummary {
  basis: 'empty' | 'file_source' | 'batch_confirmed' | 'manual_entry' | 'scaleup_basis' | 'mixed' | 'unclassified';
  total: number;
  file: number;
  batch: number;
  manual: number;
  scaleup_basis: number;
  unclassified: number;
  byEntity: Record<string, TaskValueEvidenceState>;
}

interface ActorSnapshot { userId: number; name: string; }

const VALUE_TABLES = {
  task_raw_material_metric_values: {
    entityType: 'task_raw_material_metric_value',
    columns: ['value_number', 'value_text'],
    fieldColumn: 'field_code',
  },
  task_process_metric_values: {
    entityType: 'task_process_metric_value',
    columns: ['setpoint_value', 'actual_value', 'average_value', 'max_value', 'min_value', 'current_value', 'value_t_minus_1', 'value_t_minus_2'],
    fieldColumn: 'field_code',
  },
  task_stage_result_values: {
    entityType: 'task_stage_result_value',
    columns: ['current_value_number', 'current_value_text', 'target_value_number', 'target_value_text'],
    fieldColumn: 'result_code',
  },
  task_product_result_values: {
    entityType: 'task_product_result_value',
    columns: ['current_value_number', 'current_value_text', 'target_value_number', 'target_value_text', 'actual_value_number', 'actual_value_text'],
    fieldColumn: 'field_code',
  },
} as const;

type ValueTable = keyof typeof VALUE_TABLES;

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

function locatorOf(row: Record<string, unknown>): Record<string, unknown> | null {
  const parsed = parseJson(row.source_locator);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown> : null;
}

function locatorColumn(locator: Record<string, unknown> | null): string | null {
  const value = locator?.value_column ?? locator?.target_column ?? locator?.column;
  return value == null ? null : String(value);
}

function sameValue(left: unknown, right: unknown): boolean {
  const a = parseJson(left);
  const b = parseJson(right);
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b) || Math.abs(a - b) <= 1e-10;
  return String(a).trim() === String(b).trim();
}

function isPopulated(value: unknown): boolean {
  return value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '');
}

function isFileLocatorForCell(record: Record<string, unknown>, column: string): boolean {
  return locatorColumn(locatorOf(record)) === column;
}

function getAncestors(db: Database.Database, lineageId: string): Array<Record<string, unknown>> {
  const parents = db.prepare('SELECT input_lineage_id FROM data_transformations WHERE output_lineage_id=?');
  const records = db.prepare('SELECT * FROM data_lineage_records WHERE id=?');
  const found = new Map<string, Record<string, unknown>>();
  const queue = [lineageId];
  const visited = new Set<string>();
  while (queue.length && visited.size < 120) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const parent of parents.all(id) as Array<{ input_lineage_id: string }>) {
      const row = records.get(parent.input_lineage_id) as Record<string, unknown> | undefined;
      if (!row) continue;
      found.set(String(row.id), row);
      queue.push(String(row.id));
    }
  }
  return [...found.values()];
}

function kindForLineage(
  db: Database.Database,
  lineage: Record<string, unknown> | null,
  ancestors: Array<Record<string, unknown>>,
  hasBatchAggregate: boolean,
  productionBatchId: string | null,
): TaskValueEvidenceKind {
  if (!lineage) return hasBatchAggregate ? 'batch' : 'unclassified';
  if (lineage.acquisition_source === 'MANUAL') return 'manual';
  // 放大基准值：不是文件、不是批次、不是手工——如实标出，不让它落进「来源未识别」。
  if (lineage.source_system === SCALEUP_BASIS_LINEAGE_SOURCE_SYSTEM) return 'scaleup_basis';
  if (lineage.source_system === 'WINDOW_AGGREGATE'
    && productionBatchId && String(lineage.batch_id || '') === productionBatchId) return 'batch';
  if (lineage.acquisition_source === 'FILE' || ancestors.some(row => row.acquisition_source === 'FILE')) return 'file';
  if (productionBatchId && String(lineage.batch_id || '') === productionBatchId) return 'batch';
  if (hasBatchAggregate) return 'batch';
  return 'unclassified';
}

function latestCellLineage(
  db: Database.Database,
  candidates: Array<Record<string, unknown>>,
  fieldCode: string,
  column: string,
  populatedColumns: string[],
): Record<string, unknown> | null {
  const matching = candidates.filter(row => String(row.field_code || locatorOf(row)?.field_code || '') === fieldCode);
  const exact = matching.filter(row => locatorColumn(locatorOf(row)) === column);
  if (exact.length) return exact[exact.length - 1];

  // 老版换算输出没有自己的定位符，但转换边仍连到带精确列定位的 FILE 原值。
  const derived = matching.filter(row => row.acquisition_source === 'INTERNAL');
  for (let index = derived.length - 1; index >= 0; index -= 1) {
    const row = derived[index];
    if (getAncestors(db, String(row.id)).some(parent => parent.acquisition_source === 'FILE'
      && isFileLocatorForCell(parent, column))) return row;
  }

  // 兼容旧版逐字段血缘；只有该字段当前恰有一个非空值格时才允许无列定位匹配。
  if (populatedColumns.length === 1) {
    const legacy = matching.filter(row => !locatorColumn(locatorOf(row)));
    if (legacy.length) return legacy[legacy.length - 1];
  }
  return null;
}

function summarizeBasis(counts: Omit<TaskValueEvidenceSummary, 'basis' | 'byEntity'>): TaskValueEvidenceSummary['basis'] {
  if (counts.total === 0) return 'empty';
  const kinds = (['file', 'batch', 'manual', 'scaleup_basis', 'unclassified'] as const).filter(key => counts[key] > 0);
  if (kinds.length > 1) return 'mixed';
  if (kinds[0] === 'file') return 'file_source';
  if (kinds[0] === 'batch') return 'batch_confirmed';
  if (kinds[0] === 'manual') return 'manual_entry';
  if (kinds[0] === 'scaleup_basis') return 'scaleup_basis';
  return 'unclassified';
}

export function inspectTaskValueEvidence(
  taskId: number,
  productionBatchId: string | null,
  database: Database.Database = getDatabase(),
): TaskValueEvidenceSummary {
  const counts = { total: 0, file: 0, batch: 0, manual: 0, scaleup_basis: 0, unclassified: 0 };
  const byEntity: Record<string, TaskValueEvidenceState> = {};
  const lineageTableExists = Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_lineage_records'").get());
  const batchRows = lineageTableExists
    ? database.prepare(`SELECT * FROM data_lineage_records WHERE entity_type='task_window_aggregate'
        AND entity_id LIKE ? ORDER BY created_at,rowid`).all(`${taskId}:%`) as Array<Record<string, unknown>>
    : [];

  for (const [tableName, config] of Object.entries(VALUE_TABLES) as Array<[ValueTable, (typeof VALUE_TABLES)[ValueTable]]>) {
    const columns = config.columns.join(',');
    const rows = database.prepare(`SELECT id,${config.fieldColumn},${columns} FROM ${tableName} WHERE task_id=? ORDER BY id`).all(taskId) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const populatedColumns = config.columns.filter(column => isPopulated(row[column]));
      if (!populatedColumns.length) continue;
      const key = `${config.entityType}:${row.id}`;
      const candidates = lineageTableExists
        ? database.prepare('SELECT * FROM data_lineage_records WHERE entity_type=? AND entity_id=? ORDER BY created_at,rowid')
          .all(config.entityType, String(row.id)) as Array<Record<string, unknown>>
        : [];
      const cellKinds: TaskValueEvidenceKind[] = [];
      let manualModified = false;
      let mismatch = false;
      for (const column of populatedColumns) {
        const fieldCode = String(row[config.fieldColumn] || '');
        const exactLineage = latestCellLineage(database, candidates, fieldCode, column, populatedColumns);
        const ancestors = exactLineage ? getAncestors(database, String(exactLineage.id)) : [];
        const hasBatchAggregate = batchRows.some(lineage => String(lineage.field_code || '') === fieldCode
          && productionBatchId && String(lineage.batch_id || '') === productionBatchId);
        cellKinds.push(kindForLineage(database, exactLineage, ancestors, hasBatchAggregate, productionBatchId));
        if (exactLineage && exactLineage.acquisition_source === 'MANUAL') {
          const parent = database.prepare('SELECT 1 FROM data_transformations WHERE output_lineage_id=? LIMIT 1').get(exactLineage.id);
          manualModified = manualModified || Boolean(parent);
        }
        if (exactLineage && !sameValue(exactLineage.current_value_json, row[column])) mismatch = true;
      }
      const rowKind = cellKinds.includes('manual') ? 'manual' : cellKinds.includes('file') ? 'file'
        : cellKinds.includes('batch') ? 'batch' : cellKinds.includes('scaleup_basis') ? 'scaleup_basis' : 'unclassified';
      byEntity[key] = mismatch ? 'mismatch' : manualModified ? 'manual_modified'
        : rowKind === 'manual' ? 'manual_entry' : rowKind;
      for (const kind of cellKinds) {
        counts.total += 1;
        counts[kind] += 1;
      }
    }
  }
  return { ...counts, basis: summarizeBasis(counts), byEntity };
}

export type TaskValueTable = ValueTable;

/**
 * 任务值格子被任意一条写值路径（手工、化验文件、历史库回填）改写后，覆盖该格子的
 * 文件来源证据快照保持不可变，只落一条偏离审计。三条写值路径共用本函数，避免各写一份。
 */
export function auditFileEvidenceDeviation(
  database: Database.Database,
  input: {
    taskId: number;
    table: ValueTable;
    entityType: string;
    id: number;
    column: string;
    fieldCode: string;
    originalValue: unknown;
    currentValue: unknown;
    priorLineageId: string | null;
    newLineageId: string;
    status: 'DEVIATED_AFTER_MANUAL_EDIT' | 'DEVIATED_AFTER_LAB_REPORT_WRITE' | 'DEVIATED_AFTER_HISTORIAN_BACKFILL';
    actor: ActorSnapshot;
    changedAt: string;
  },
): void {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_file_evidence_snapshots'").get()) return;
  const snapshots = database.prepare('SELECT id,payload_json,lineage_ids_json FROM task_file_evidence_snapshots WHERE task_id=?')
    .all(input.taskId) as Array<{ id: string; payload_json: string; lineage_ids_json: string }>;
  for (const snapshot of snapshots) {
    let facts: Array<Record<string, unknown>> = [];
    let lineageIds: string[] = [];
    try { facts = JSON.parse(snapshot.payload_json)?.facts || []; } catch { /* malformed legacy snapshot stays immutable */ }
    try { lineageIds = JSON.parse(snapshot.lineage_ids_json); } catch { /* locator matching still applies */ }
    const coversCell = facts.some(fact => {
      const locator = fact.locator && typeof fact.locator === 'object' ? fact.locator as Record<string, unknown> : {};
      return String(locator.target_table || '') === input.table
        && String(locator.target_row_id || '') === String(input.id)
        && String(locator.target_column || '') === input.column;
    });
    const coversLineage = Boolean(input.priorLineageId && lineageIds.includes(input.priorLineageId));
    if (!coversCell && !coversLineage) continue;
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.TASK_FILE_EVIDENCE_DEVIATED,
      action_target_type: 'analysis_task',
      action_target_id: input.taskId,
      operator_name: input.actor.name,
      detail_json: JSON.stringify({
        snapshot_id: snapshot.id,
        status: input.status,
        entity_type: input.entityType,
        entity_id: String(input.id),
        table: input.table,
        value_column: input.column,
        field_code: input.fieldCode,
        original_value: input.originalValue,
        current_value: input.currentValue,
        prior_lineage_id: input.priorLineageId,
        // 手工路径沿用既有键名，其余路径用中性键名；两者都指向改写后的那条血缘。
        [input.status === 'DEVIATED_AFTER_MANUAL_EDIT' ? 'manual_lineage_id' : 'new_lineage_id']: input.newLineageId,
        actor_user_id: input.actor.userId,
        changed_at: input.changedAt,
      }),
    }, database);
  }
}

/** 某任务值格子当前生效的血缘（按定位列精确匹配），供非手工写值路径取"被取代的那条"。 */
export function currentCellLineageId(
  database: Database.Database,
  table: ValueTable,
  id: number,
  fieldCode: string,
  column: string,
  populatedColumns: string[],
): string | null {
  const entityType = VALUE_TABLES[table].entityType;
  // 同一毫秒内先后写下的原文件血缘与换算血缘 created_at 相同；id 是随机 UUID，
  // 以它打破平局会随机挑中较早的一条（v68-b2 在完整 verify 中偶发红）。按插入顺序 rowid 取最新。
  const rows = database.prepare(`SELECT * FROM data_lineage_records WHERE entity_type=? AND entity_id=? ORDER BY created_at,rowid`)
    .all(entityType, String(id)) as Array<Record<string, unknown>>;
  const hit = latestCellLineage(database, rows, fieldCode, column, populatedColumns);
  return hit ? String(hit.id) : null;
}

export function taskValueEntityType(table: ValueTable): string {
  return VALUE_TABLES[table].entityType;
}

export function taskValueColumns(table: ValueTable): readonly string[] {
  return VALUE_TABLES[table].columns;
}

export function updateTaskValueWithManualLineage(
  table: ValueTable,
  entityType: string,
  id: number,
  data: Record<string, unknown>,
  actor: ActorSnapshot,
  update: () => void,
  database: Database.Database = getDatabase(),
): void {
  const now = new Date().toISOString();
  const config = VALUE_TABLES[table];
  const editableValueColumns = new Set<string>(config.columns as readonly string[]);
  const changedColumns = Object.keys(data).filter(key => editableValueColumns.has(key));
  const run = database.transaction(() => {
    const before = database.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id) as Record<string, unknown> | undefined;
    update();
    if (!before || !changedColumns.length) return;
    const after = database.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id) as Record<string, unknown> | undefined;
    if (!after) return;
    const fieldColumn = config.fieldColumn;
    const fieldCode = String(after[fieldColumn] || before[fieldColumn] || '').trim();
    const taskId = Number(after.task_id);
    const detail = database.prepare(`SELECT id,source_file_sha256,source_locator,current_value_json,acquisition_source
      FROM data_lineage_records WHERE entity_type=? AND entity_id=? ORDER BY created_at,rowid`).all(entityType, String(id)) as Array<Record<string, unknown>>;
    for (const column of changedColumns) {
      if (sameValue(before[column], after[column])) continue;
      const previous = latestCellLineage(database, detail, fieldCode, column, config.columns.filter(c => isPopulated(before[c])));
      const oldValue = before[column] ?? null;
      const newValue = after[column] ?? null;
      const locator = {
        target_table: table,
        target_row_id: id,
        value_column: column,
        field_code: fieldCode,
        changed_at: now,
        sampled_at: after.sampled_at ?? null,
      };
      const dictionaryFieldCode = fieldCode && database.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(fieldCode)
        ? fieldCode : null;
      const manual = recordOrigin({
        dataClass: 'MANUAL_CORRECTION',
        entityType,
        entityId: String(id),
        fieldCode: dictionaryFieldCode,
        valueKind: 'OBSERVED',
        acquisitionSource: 'MANUAL',
        verificationStatus: 'UNVERIFIED',
        qualityGrade: 'C',
        sourceSystem: 'TASK_DATA_EDITOR',
        sourceLocator: JSON.stringify(locator),
        sourceDeclaredBy: actor.name,
        sourceDeclaredAt: now,
        verifiedBy: actor.name,
        verifiedAt: now,
        verificationNote: '操作人手工录入或修改；UNVERIFIED 表示未独立核验。',
        value: newValue,
        originalValue: oldValue,
        unit: String(after.unit || before.unit || '') || null,
        // 任务格子血缘不带 timestamp：window-aggregate-lineage-service.findUpstream 会把
        // 「时间戳落在窗内的任意逐值血缘」当作批次聚合的上游，带上就会被别的批次任务误认成上游。
        // 采样时刻若有，只进定位信息。
        timestamp: null,
      }, database);
      if (previous) {
        recordTransformation({
          inputLineageIds: String(previous.id),
          outputLineageId: manual.id,
          transformationType: 'manual_correction',
          parameters: { value_column: column, original_value: oldValue, corrected_value: newValue },
          performedBy: actor.name,
          performedAt: now,
        }, database);
      }
      auditFileEvidenceDeviation(database, {
        taskId, table, entityType, id, column, fieldCode,
        originalValue: oldValue, currentValue: newValue,
        priorLineageId: previous ? String(previous.id) : null,
        newLineageId: manual.id,
        status: 'DEVIATED_AFTER_MANUAL_EDIT',
        actor, changedAt: now,
      });
      detail.push({
        id: manual.id,
        field_code: fieldCode,
        acquisition_source: 'MANUAL',
        source_locator: JSON.stringify(locator),
        current_value_json: JSON.stringify(newValue),
        source_file_sha256: null,
      });
    }
  });
  run();
}

const GRADE_RANK: Record<string, number> = { A: 1, B: 2, C: 3, D: 4 };

/**
 * V6.8 Z1 ㉟：本任务每个字段的**输入数据最差质量等级**（取自任务格子血缘 quality_grade）。
 *
 * 决策卡「数据等级」格此前恒为「未知」——建议行上没有逐条等级字段，而输入格的血缘其实都带等级
 * （导入回执/历史库回填按上游回执评级）。同一字段多格取最差：A<B<C<D。没有任何带等级的血缘时不出现在结果里，
 * 界面据此显示「未评估」，不拿缺失冒充合格。
 */
export function inputQualityGradeByField(taskId: number, database: Database.Database = getDatabase()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [table, spec] of Object.entries(VALUE_TABLES)) {
    let rows: Array<{ code: string | null; grade: string | null }> = [];
    try {
      rows = database.prepare(`SELECT t.${spec.fieldColumn} AS code, l.quality_grade AS grade
          FROM ${table} t
          JOIN data_lineage_records l ON l.entity_type=? AND l.entity_id=CAST(t.id AS TEXT)
         WHERE t.task_id=?`).all(spec.entityType, taskId) as typeof rows;
    } catch { continue; }
    for (const row of rows) {
      const code = String(row.code || '').trim();
      const grade = String(row.grade || '').trim().toUpperCase();
      if (!code || !GRADE_RANK[grade]) continue;
      if (!out[code] || GRADE_RANK[grade] > GRADE_RANK[out[code]]) out[code] = grade;
    }
  }
  return out;
}
