/** V6.8 B2：任务 Excel 模板导入，任务值、逐值文件血缘和文件来源快照原子写入。 */
import * as crypto from 'crypto';
import type Database from 'better-sqlite3';
import type { SafeXlsxResult, SafeXlsxSheet } from './safe-xlsx-ingestion-service';
import { xlsxRowsToRecords } from './safe-xlsx-ingestion-service';
import { industrialQuantityService } from './industrial-quantity-service';
import { recordConsumption, recordOrigin, recordTransformation } from './data-provenance-service';
import { autopublishEvidenceSnapshot } from './evidence-snapshot-autopublish';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
import { assertTaskInputsWritable } from '../shared/task-input-lifecycle';

export interface TaskFileImportActor {
  userId: number;
  name: string;
}

export interface TaskFileImportResult {
  task_id: number;
  snapshot_id: string | null;
  snapshot_sha256: string | null;
  total: number;
  counts: Record<ImportTable, number>;
}

type ImportTable = 'task_process_metric_values' | 'task_stage_result_values'
  | 'task_product_result_values' | 'task_raw_material_metric_values';
type ImportColumn = 'setpoint_value' | 'actual_value' | 'current_value_number'
  | 'target_value_number' | 'actual_value_number' | 'value_number';
type SheetValueMapping = { header: string; column: ImportColumn };
type SheetMapping = {
  name: string;
  table: ImportTable;
  entity_type: string;
  code_column: 'field_code' | 'result_code';
  fields: SheetValueMapping[];
};

const SHEET_MAPPINGS: readonly SheetMapping[] = [
  { name: '工艺参数', table: 'task_process_metric_values', entity_type: 'task_process_metric_value', code_column: 'field_code',
    fields: [{ header: '设定值', column: 'setpoint_value' }, { header: '实测值', column: 'actual_value' }] },
  { name: '中间检测', table: 'task_stage_result_values', entity_type: 'task_stage_result_value', code_column: 'result_code',
    fields: [{ header: '当前值', column: 'current_value_number' }, { header: '目标值', column: 'target_value_number' }] },
  { name: '产品指标', table: 'task_product_result_values', entity_type: 'task_product_result_value', code_column: 'field_code',
    fields: [{ header: '当前值', column: 'current_value_number' }, { header: '目标值', column: 'target_value_number' }, { header: '实际值', column: 'actual_value_number' }] },
  { name: '原料参数', table: 'task_raw_material_metric_values', entity_type: 'task_raw_material_metric_value', code_column: 'field_code',
    fields: [{ header: '数值', column: 'value_number' }] },
];

interface PendingCell {
  table: ImportTable;
  entity_type: string;
  row_id: number;
  field_code: string;
  column: ImportColumn;
  original_value: number;
  value: number;
  source_unit: string | null;
  target_unit: string | null;
  conversion: { value: number; unit: string } | null;
  sheet: string;
  row_number: number;
  source_header: string;
  source_column_number: number;
}

function codedError(errorCode: string, message: string): Error & { errorCode: string } {
  return Object.assign(new Error(`${errorCode}：${message}`), { errorCode });
}

function parsePositiveRowId(raw: unknown, sheetName: string): number | null {
  if (raw == null || String(raw).trim() === '') return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw codedError('SCHEMA_VALIDATION_FAILED', `${sheetName} 包含非法行 id`);
  const id = Number(text);
  if (!Number.isSafeInteger(id) || id <= 0) throw codedError('SCHEMA_VALIDATION_FAILED', `${sheetName} 包含非法行 id`);
  return id;
}

function parseNumber(raw: unknown, sheetName: string, header: string): number | null {
  if (raw == null || String(raw).trim() === '') return null;
  const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(value)) throw codedError('SCHEMA_VALIDATION_FAILED', `${sheetName} 的 ${header} 不是有效数值`);
  return value;
}

function excelColumnName(zeroBased: number): string {
  let n = zeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function importedRows(sheet: SafeXlsxSheet): Array<{ row: Record<string, unknown>; physicalRow: number }> {
  if (!Array.isArray(sheet.rowNumbers) || sheet.rowNumbers.length !== sheet.rows.length) {
    throw codedError('XLSX_SOURCE_ROW_MISSING', `${sheet.name} 缺少原始工作表行号，已拒绝无位置血缘导入`);
  }
  return xlsxRowsToRecords(sheet.rows).map((row, index) => ({ row, physicalRow: sheet.rowNumbers[index + 1] }));
}

function unitsForCell(
  db: Database.Database,
  fieldCode: string,
  rawValue: number,
  sourceUnit: string | null,
  targetUnit: string | null,
  sheet: string,
  header: string,
): { value: number; conversion: PendingCell['conversion'] } {
  const source = sourceUnit?.trim() || null;
  const target = targetUnit?.trim() || null;
  if (source === target) return { value: rawValue, conversion: null };
  if (!source || !target) {
    throw codedError('FILE_UNIT_AMBIGUOUS', `${sheet} 的 ${header} 单位缺失，无法与任务单位核对`);
  }
  try {
    const quantity = industrialQuantityService.fromField(fieldCode, rawValue, source, db);
    const display = industrialQuantityService.toDisplay(quantity, target, db);
    if (!Number.isFinite(display.value)) throw new Error('换算结果不是有限数值');
    return { value: display.value, conversion: { value: display.value, unit: target } };
  } catch (error) {
    throw codedError('FILE_UNIT_CONVERSION_FAILED', `${sheet} 字段 ${fieldCode} 的 ${source} → ${target} 换算失败：${(error as Error).message}`);
  }
}

function ensureFileReceipt(
  db: Database.Database,
  workbook: SafeXlsxResult,
  rowCount: number,
  actor: TaskFileImportActor,
  now: string,
): number {
  if (!/^[a-f0-9]{64}$/i.test(workbook.sha256)) throw codedError('B2_FILE_HASH_INVALID', 'XLSX 摄入未返回有效 SHA-256');
  const existing = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?')
    .get(workbook.sha256.toLowerCase()) as { batch_id: number } | undefined;
  if (existing) return Number(existing.batch_id);
  const result = db.prepare(`INSERT INTO historian_import_batches
    (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at)
    VALUES (?,?,?,NULL,NULL,'task_file_imported',?,?)`)
    .run(workbook.fileName, workbook.sha256.toLowerCase(), rowCount, actor.name, now);
  return Number(result.lastInsertRowid);
}

/**
 * 只接受未绑定生产批次的任务。V2 批次快照是权威生产证据，报表文件导入不能暗中改变它。
 * 所有任务值更新、FILE 血缘、单位变换、任务消费链接与文件来源快照均在一个事务中提交。
 */
export function importTaskTemplateFile(
  db: Database.Database,
  taskId: number,
  workbook: SafeXlsxResult,
  actor: TaskFileImportActor,
): TaskFileImportResult {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) throw codedError('INVALID_PARAM', 'taskId 无效');
  if (!Number.isSafeInteger(actor.userId) || actor.userId <= 0 || !actor.name.trim()) {
    throw codedError('B2_IMPORT_ACTOR_REQUIRED', '文件导入必须绑定已登录操作员');
  }
  const task = db.prepare('SELECT id,process_code,production_batch_id FROM analysis_tasks WHERE id=?')
    .get(taskId) as { id: number; process_code: string | null; production_batch_id: string | null } | undefined;
  if (!task) throw codedError('ENTITY_NOT_FOUND', '任务不存在');
  // V6.8 S4-2a：放大推演任务的数值来自放大基准，不接受模板文件导入。
  if (isScaleupDeductionTask(db, taskId)) throw codedError('SCALEUP_DEDUCTION_TASK_NO_IMPORT', '放大推演任务的数值来自放大基准，不能再补入文件 / 化验 / 历史库数据（混进来源不同的数据，基准值就分不清了）；请回到放大推演页重新发起。');

  const byName = new Map(workbook.sheets.map(sheet => [sheet.name, sheet] as const));
  const authorizedRows: Array<{
    mapping: SheetMapping;
    headers: string[];
    row: Record<string, unknown>;
    physicalRow: number;
    id: number;
    existing: { task_id: number; field_code: string; unit: string | null };
    codeHeader: number;
  }> = [];
  // 第一遍只核对整份文件中的子行归属，避免较早行的单位/数值错误遮蔽后续越权行。
  for (const mapping of SHEET_MAPPINGS) {
    const sheet = byName.get(mapping.name);
    if (!sheet) continue;
    const headers = sheet.rows[0]?.map(value => String(value ?? '').trim()) ?? [];
    if (!headers.length) continue;
    const idHeader = headers.indexOf('id');
    if (idHeader < 0) continue;
    const codeHeader = headers.indexOf(mapping.code_column);
    for (const { row, physicalRow } of importedRows(sheet)) {
      const id = parsePositiveRowId(row.id, mapping.name);
      if (id == null) continue;
      const existing = db.prepare(`SELECT task_id,${mapping.code_column} AS field_code,unit FROM ${mapping.table} WHERE id=?`)
        .get(id) as { task_id: number; field_code: string; unit: string | null } | undefined;
      if (!existing) throw codedError('ENTITY_NOT_FOUND', `${mapping.name} 包含不存在的任务数据行`);
      if (Number(existing.task_id) !== taskId) throw codedError('ENTITY_ACCESS_DENIED', `${mapping.name} 包含无权修改的任务数据行`);
      authorizedRows.push({ mapping, headers, row, physicalRow, id, existing, codeHeader });
    }
  }

  const pending: PendingCell[] = [];
  const uniqueTargetCells = new Set<string>();
  for (const { mapping, headers, row, physicalRow, id, existing, codeHeader } of authorizedRows) {
    const unitColumn = headers.indexOf('单位');
    if (codeHeader >= 0 && row[mapping.code_column] != null
      && String(row[mapping.code_column]).trim() !== String(existing.field_code).trim()) {
      throw codedError('SCHEMA_VALIDATION_FAILED', `${mapping.name} 的 id 与字段编码不匹配`);
    }
    for (const field of mapping.fields) {
      const columnNumber = headers.indexOf(field.header);
      if (columnNumber < 0) continue;
      const rawValue = parseNumber(row[field.header], mapping.name, field.header);
      if (rawValue == null) continue;
      const targetKey = `${mapping.table}:${id}:${field.column}`;
      if (uniqueTargetCells.has(targetKey)) throw codedError('SCHEMA_VALIDATION_FAILED', `${mapping.name} 重复包含目标单元格 ${id}/${field.column}`);
      uniqueTargetCells.add(targetKey);
      const sourceUnit = unitColumn < 0 ? null : (String(row['单位'] ?? '').trim() || null);
      const targetUnit = existing.unit?.trim() || null;
      const normalized = unitsForCell(db, String(existing.field_code), rawValue, sourceUnit, targetUnit, mapping.name, field.header);
      pending.push({
        table: mapping.table,
        entity_type: mapping.entity_type,
        row_id: id,
        field_code: String(existing.field_code),
        column: field.column,
        original_value: rawValue,
        value: normalized.value,
        source_unit: sourceUnit,
        target_unit: targetUnit,
        conversion: normalized.conversion,
        sheet: mapping.name,
        row_number: physicalRow,
        source_header: field.header,
        source_column_number: columnNumber,
      });
    }
  }

  const counts: Record<ImportTable, number> = {
    task_process_metric_values: 0,
    task_stage_result_values: 0,
    task_product_result_values: 0,
    task_raw_material_metric_values: 0,
  };
  if (pending.length === 0) return { task_id: taskId, snapshot_id: null, snapshot_sha256: null, total: 0, counts };
  // 先完成整份文件的任务根/子行归属预检，再检查可写入状态。这样混入跨任务行时，
  // 总是先拒绝越权数据，不会被任务工艺或批次状态的业务校验遮蔽。
  if (!task.process_code) throw codedError('TASK_PROCESS_REQUIRED', '任务缺少工艺，不能导入文件事实');
  if (task.production_batch_id) {
    throw codedError('B2_BATCH_TASK_FILE_IMPORT_FORBIDDEN', '已绑定生产批次的任务不能用未核验文件覆盖批次证据');
  }

  const now = new Date().toISOString();
  let snapshotId: string | null = null;
  let snapshotSha: string | null = null;
  db.transaction(() => {
    assertTaskInputsWritable(db, taskId);
    const currentTask = db.prepare('SELECT process_code,production_batch_id FROM analysis_tasks WHERE id=?')
      .get(taskId) as { process_code: string | null; production_batch_id: string | null } | undefined;
    if (!currentTask || currentTask.process_code !== task.process_code) throw codedError('STATE_CONFLICT', '任务工艺在导入期间发生变化');
    if (currentTask.production_batch_id) throw codedError('B2_BATCH_TASK_FILE_IMPORT_FORBIDDEN', '任务已绑定生产批次，拒绝文件覆盖');

    const receiptId = ensureFileReceipt(db, workbook, pending.length, actor, now);
    const facts: Array<{ lineage_id: string; field_code: string; locator: Record<string, unknown>; value: number; unit: string | null }> = [];
    for (const item of pending) {
      const current = db.prepare(`SELECT task_id,${item.table === 'task_stage_result_values' ? 'result_code' : 'field_code'} AS field_code,unit FROM ${item.table} WHERE id=?`)
        .get(item.row_id) as { task_id: number; field_code: string; unit: string | null } | undefined;
      if (!current || Number(current.task_id) !== taskId || String(current.field_code) !== item.field_code
        || (current.unit?.trim() || null) !== item.target_unit) {
        throw codedError('STATE_CONFLICT', `任务字段 ${item.field_code} 在导入期间发生变化`);
      }
      const updated = db.prepare(`UPDATE ${item.table} SET ${item.column}=? WHERE id=? AND task_id=?`)
        .run(item.value, item.row_id, taskId);
      if (updated.changes !== 1) throw codedError('STATE_CONFLICT', `任务字段 ${item.field_code} 写入冲突`);

      const cell = `${excelColumnName(item.source_column_number)}${item.row_number}`;
      const locator = {
        file_name: workbook.fileName,
        file_sha256: workbook.sha256.toLowerCase(),
        worksheet: item.sheet,
        row: item.row_number,
        source_column: item.source_header,
        cell,
        target_table: item.table,
        target_row_id: item.row_id,
        target_column: item.column,
        field_code: item.field_code,
        source_unit: item.source_unit,
        target_unit: item.target_unit,
        unit_conversion: item.conversion ? { method: 'industrial_quantity_service', value: item.value, unit: item.conversion.unit } : null,
      };
      const sourceLineage = recordOrigin({
        dataClass: 'FILE_REPORT',
        entityType: item.entity_type,
        entityId: String(item.row_id),
        fieldCode: item.field_code,
        valueKind: item.column === 'setpoint_value' || item.column === 'target_value_number' ? 'ASSUMED' : 'OBSERVED',
        acquisitionSource: 'FILE',
        verificationStatus: 'UNVERIFIED',
        qualityGrade: 'BLOCKED',
        sourceSystem: 'TASK_TEMPLATE_XLSX',
        sourceFileSha256: workbook.sha256.toLowerCase(),
        sourceLocator: JSON.stringify(locator),
        importBatchId: receiptId,
        sourceDeclaredBy: actor.name,
        sourceDeclaredAt: now,
        value: item.original_value,
        originalValue: item.original_value,
        unit: item.source_unit,
        timestamp: null,
      }, db);

      let targetLineage = sourceLineage;
      if (item.conversion) {
        targetLineage = recordOrigin({
          dataClass: 'DERIVED',
          entityType: item.entity_type,
          entityId: String(item.row_id),
          fieldCode: item.field_code,
          valueKind: 'CALCULATED',
          acquisitionSource: 'INTERNAL',
          verificationStatus: 'UNVERIFIED',
          qualityGrade: 'BLOCKED',
          sourceLocator: JSON.stringify(locator),
          value: item.value,
          originalValue: item.original_value,
          unit: item.target_unit,
          timestamp: null,
        }, db);
        recordTransformation({
          inputLineageIds: sourceLineage.id,
          outputLineageId: targetLineage.id,
          transformationType: 'unit_convert',
          parameters: { field_code: item.field_code, from: item.source_unit, to: item.target_unit, input_value: item.original_value, output_value: item.value },
          performedBy: actor.name,
          performedAt: now,
        }, db);
      }
      recordConsumption({
        lineageIds: targetLineage.id,
        consumerType: 'task',
        consumerId: String(taskId),
        purpose: `task_file_import:${item.table}:${item.row_id}:${item.column}`,
      }, db);
      facts.push({ lineage_id: targetLineage.id, field_code: item.field_code, locator, value: item.value, unit: item.target_unit });
      counts[item.table] += 1;
    }

    const published = autopublishEvidenceSnapshot(db, {
      task_id: taskId,
      process_code: String(task.process_code),
      source_kind: 'TASK_TEMPLATE_FILE',
      import_batch_id: receiptId,
      source_file_name: workbook.fileName,
      source_file_sha256: workbook.sha256.toLowerCase(),
      facts,
      actor_user_id: actor.userId,
      actor_name: actor.name,
      declared_at: now,
    });
    snapshotId = published.snapshot_id;
    snapshotSha = published.snapshot_sha256;
  })();

  return { task_id: taskId, snapshot_id: snapshotId, snapshot_sha256: snapshotSha, total: pending.length, counts };
}
