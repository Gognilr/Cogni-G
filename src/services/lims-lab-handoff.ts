import { createProcessHistorianReader } from './authorized-historian-reader';
import { historianReadingKey } from './historian-reading-identity';
/**
 * V6.8 S3-5：化验文件回执 → 任务产品层（task_product_result_values.actual_value_number）。
 *
 * 落哪一层与时序交接完全同规则（task-layer-placement 唯一实现：按字段绑定的图谱节点类型分层，
 * source → 原料层、sink → 产品层、sample → 中间产物层，其余设备 → 工艺层；没有绑定的化验项目落产品层），
 * 否则同一字段经两条路径会落到不同的表、下游按层读取会读错。
 *
 * 化验回执与时序回执的落值口径不同，本模块只管化验回执：
 *  · 时序回执取文件末段稳态时段内的均值（S3-6）；化验值是离散的单次检测结果，没有「窗内均值」可言，
 *    也不套末段稳态选窗；
 *  · 化验值有时滞（只对化验项目生效；原料层字段没配时滞时按 0）：取样时刻 T 的化验结果反映的是 [T − lag_max, T − lag_min] 那段工况
 *    （`quality_lag_configs`，缺省退回字典 lag_minutes，再缺省按 0）。因此：
 *      - 任务已有证据时段 [S, E]（先导入过时序文件）→ 只取「对应工况落在 [S, E] 内」的化验值，
 *        即取样时刻 ∈ [S + lag_min, E + lag_max]；多条候选取「对应工况时刻最贴近 E」的一条；
 *      - 任务没有证据时段（新建任务 / 空任务）→ 每个化验项目取文件里最新的一条，不杜撰时段；
 *  · 取不到对应化验值的字段不写，如实列在「未补入」里；时滞策略互相冲突的字段同样不写（R28：有歧义不进）。
 *
 * 逐值血缘同 RV2（化验报告写任务）：每个落值格子一条 LAB_RESULT / FILE 血缘（来源系统 LIMS_FILE_EXPORT），
 * 并经「化验时滞对齐」转换边连回该化验值自己的逐值血缘（再往上是文件行），可一路下钻到源文件那一行。
 * 文件来源标记 origin = 'lims_import'。
 */
import { captureLabCellSource } from './lab-cell-review-service';
import type Database from 'better-sqlite3';
import { recordConsumption, recordOrigin, recordTransformation } from './data-provenance-service';
import { taskValueEntityType, type TaskValueTable } from './task-value-evidence-service';
import { TaskLayerPlacement, lookupFieldBinding, layerForBinding, type TaskValueLayer } from './task-layer-placement';
import { predictionObservationService } from './prediction-observation-service';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
import { assertTaskInputsWritable } from '../shared/task-input-lifecycle';

export interface LabPick {
  field_code: string;
  reading_key: string;
  sampled_at: string;
  value: number;
  lag_minutes_min: number;
  lag_minutes_max: number;
  /** 满足条件的候选化验值条数（>1 说明按「最贴近窗末」做了取舍，审计里留痕） */
  candidate_count: number;
  basis: 'LAG_ALIGNED_TO_EVIDENCE_WINDOW' | 'LATEST_SAMPLE';
}

export interface LabSelection {
  picks: LabPick[];
  /** 没有可落值的字段（字段编码 → 原因） */
  omitted: Array<{ field_code: string; reason: 'NO_SAMPLE_IN_WINDOW' | 'LAG_POLICY_AMBIGUOUS' }>;
  evidence_window: { start: string; end: string } | null;
}

export interface LabLedgerSummary {
  filled: string[];
  skipped: Array<{ field_code: string; reason: string }>;
}

export interface LabWriteResult {
  written: number;
  /** 回填预测台账实绩的结果（与 RV2 化验回录同口径；取不到具名回录人时全部不回填） */
  ledger: LabLedgerSummary;
  /** 每个字段实际落到的表（供审计与门核对） */
  tables: Record<string, string>;
  lineage_recorded: number;
  selection: LabSelection;
}

interface LagPolicy { min: number; max: number; ambiguous: boolean }

function fail(errorCode: string, message: string): never {
  throw Object.assign(new Error(message), { errorCode });
}

/** 回执里的样本是否来自 LIMS 化验文件（有 LIMS_FILE_EXPORT 逐值血缘即是）。 */
export function isLimsLabReceipt(db: Database.Database, batchId: number): boolean {
  return !!db.prepare(`SELECT 1 FROM data_lineage_records
    WHERE import_batch_id=? AND source_system='LIMS_FILE_EXPORT' AND entity_type='historian_field_reading' LIMIT 1`).get(batchId);
}

function lagPolicyFor(db: Database.Database, fieldCode: string, processFields: Set<string>): LagPolicy {
  const hasTable = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='quality_lag_configs'").get();
  const configs = hasTable
    ? db.prepare(`SELECT process_field_code, lag_minutes_min, lag_minutes_max, aggregation FROM quality_lag_configs
        WHERE quality_field_code=? AND enabled=1 ORDER BY id`).all(fieldCode) as Array<{
          process_field_code: string; lag_minutes_min: number; lag_minutes_max: number; aggregation: string;
        }>
    : [];
  const scoped = configs.filter(row => processFields.has(row.process_field_code));
  if (scoped.length > 0) {
    const signatures = new Set(scoped.map(row => `${row.lag_minutes_min}|${row.lag_minutes_max}`));
    if (signatures.size !== 1) return { min: 0, max: 0, ambiguous: true };
    const min = Number(scoped[0].lag_minutes_min);
    const max = Number(scoped[0].lag_minutes_max);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < min) return { min: 0, max: 0, ambiguous: true };
    return { min, max, ambiguous: false };
  }
  const legacy = db.prepare('SELECT lag_minutes FROM field_dictionary WHERE field_code=?')
    .get(fieldCode) as { lag_minutes: number | null } | undefined;
  const lag = Number(legacy?.lag_minutes);
  return Number.isFinite(lag) && lag >= 0 ? { min: lag, max: lag, ambiguous: false } : { min: 0, max: 0, ambiguous: false };
}

/** 纯选择：不写库。 */
export function selectLabValues(
  db: Database.Database,
  batchId: number,
  processCode: string,
  evidenceWindow: { start: string; end: string } | null,
): LabSelection {
  const receipt = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as {process_code:string|null}|undefined;
  if (receipt?.process_code !== processCode) fail('LIMS_RECEIPT_PROCESS_MISMATCH','化验回执不属于所选工艺');
  const rows: Array<{reading_key:string;field_code:string;sampled_at:string;value:number}> = [];
  const reader = createProcessHistorianReader(db,{processCode,purpose:'task'});
  let cursor:string|undefined;
  do {
    const page=reader.readReceiptContribution({batchId,pageSize:1000,...(cursor?{cursor}:{})});
    for(const point of page.points) if(point.sources.some(source=>source.receiptId===batchId)) rows.push({
      reading_key:historianReadingKey(point.fieldCode,point.sampledAt),field_code:point.fieldCode,sampled_at:point.sampledAt,value:point.value});
    cursor=page.hasMore?page.nextCursor??undefined:undefined;
  } while(cursor);
  const byField = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!Number.isFinite(Number(row.value)) || !Number.isFinite(Date.parse(row.sampled_at))) continue;
    const list = byField.get(row.field_code) ?? [];
    list.push(row);
    byField.set(row.field_code, list);
  }
  const processFields = new Set((db.prepare('SELECT field_code FROM field_dictionary WHERE process_code=?')
    .all(processCode) as Array<{ field_code: string }>).map(row => row.field_code));
  const startMs = evidenceWindow ? Date.parse(evidenceWindow.start) : NaN;
  const endMs = evidenceWindow ? Date.parse(evidenceWindow.end) : NaN;
  const windowed = !!evidenceWindow && Number.isFinite(startMs) && Number.isFinite(endMs);

  const picks: LabPick[] = [];
  const omitted: LabSelection['omitted'] = [];
  for (const [fieldCode, samples] of byField) {
    const lag = lagPolicyFor(db, fieldCode, processFields);
    if (lag.ambiguous) { omitted.push({ field_code: fieldCode, reason: 'LAG_POLICY_AMBIGUOUS' }); continue; }
    let candidates = samples;
    let chosen = samples[samples.length - 1];
    if (windowed) {
      const lo = startMs + lag.min * 60_000;
      const hi = endMs + lag.max * 60_000;
      candidates = samples.filter(sample => {
        const at = Date.parse(sample.sampled_at);
        return at >= lo && at <= hi;
      });
      if (candidates.length === 0) { omitted.push({ field_code: fieldCode, reason: 'NO_SAMPLE_IN_WINDOW' }); continue; }
      const lagMidMs = ((lag.min + lag.max) / 2) * 60_000;
      chosen = candidates.reduce((best, sample) => {
        const distance = Math.abs(Date.parse(sample.sampled_at) - lagMidMs - endMs);
        const bestDistance = Math.abs(Date.parse(best.sampled_at) - lagMidMs - endMs);
        return distance < bestDistance || (distance === bestDistance && sample.sampled_at > best.sampled_at) ? sample : best;
      });
    }
    picks.push({
      field_code: fieldCode, reading_key: chosen.reading_key, sampled_at: chosen.sampled_at, value: Number(chosen.value),
      lag_minutes_min: lag.min, lag_minutes_max: lag.max, candidate_count: candidates.length,
      basis: windowed ? 'LAG_ALIGNED_TO_EVIDENCE_WINDOW' : 'LATEST_SAMPLE',
    });
  }
  return { picks, omitted, evidence_window: windowed ? evidenceWindow : null };
}

interface LayerSpec { table: TaskValueTable; keyColumn: 'field_code' | 'result_code'; valueColumn: string }
const LAYER_SPECS: Record<TaskValueLayer, LayerSpec> = {
  process: { table: 'task_process_metric_values', keyColumn: 'field_code', valueColumn: 'actual_value' },
  raw_material: { table: 'task_raw_material_metric_values', keyColumn: 'field_code', valueColumn: 'value_number' },
  product: { table: 'task_product_result_values', keyColumn: 'field_code', valueColumn: 'actual_value_number' },
  stage_result: { table: 'task_stage_result_values', keyColumn: 'result_code', valueColumn: 'current_value_number' },
};

/** 化验项目的目标层：与时序交接同规则；没有图谱绑定的化验项目落产品层。 */
export function labLayerFor(db: Database.Database, fieldCode: string): TaskValueLayer {
  const bind = lookupFieldBinding(db, fieldCode);
  return bind ? layerForBinding(bind) : 'product';
}

/** 必须在交接事务内调用。 */
export function writeLabValuesToTask(
  db: Database.Database,
  input: {
    taskId: number;
    processCode: string;
    receipt: { batch_id: number; file_name: string; file_sha256: string };
    selection: LabSelection;
    actor: { user_id: number; name: string };
  },
): LabWriteResult {
  const { taskId, receipt, selection } = input;
  // V6.8 S4-2a：放大推演任务的数值来自放大基准，化验值不能落进去（也就不会触发台账回填）。
  if (isScaleupDeductionTask(db, taskId)) fail('SCALEUP_DEDUCTION_TASK_NO_IMPORT', '放大推演任务的数值来自放大基准，不能再补入文件 / 化验 / 历史库数据（混进来源不同的数据，基准值就分不清了）；请回到放大推演页重新发起。');
  assertTaskInputsWritable(db, taskId);
  const fieldInfo = db.prepare('SELECT field_name, unit FROM field_dictionary WHERE field_code=?');
  const sampleLineage = db.prepare(`SELECT id FROM data_lineage_records
    WHERE entity_type='historian_field_reading' AND entity_id=? AND field_code=? AND import_batch_id=? AND source_system='LIMS_FILE_EXPORT' ORDER BY rowid DESC LIMIT 1`);
  const placement = new TaskLayerPlacement(db, taskId);
  const planned = selection.picks.map(pick => ({ pick, layer: labLayerFor(db, pick.field_code) }));

  // 冲突：目标层已有值，或该字段已在任务的另一层存在 → 整体拒绝（不覆盖、不重复计入）
  const conflicts: string[] = [];
  for (const { pick, layer } of planned) {
    const target = LAYER_SPECS[layer];
    const rows = db.prepare(`SELECT ${target.valueColumn} AS v FROM ${target.table} WHERE task_id=? AND ${target.keyColumn}=?`)
      .all(taskId, pick.field_code) as Array<{ v: number | null }>;
    const otherLayer = (Object.values(LAYER_SPECS) as LayerSpec[]).some(spec => spec.table !== target.table
      && !!db.prepare(`SELECT 1 FROM ${spec.table} WHERE task_id=? AND ${spec.keyColumn}=?`).get(taskId, pick.field_code));
    if (rows.some(row => row.v !== null && row.v !== undefined) || otherLayer) conflicts.push(pick.field_code);
  }
  if (conflicts.length > 0) {
    fail('B5_TASK_FIELD_CONFLICT', `任务中已存在字段 ${conflicts.join('、')} 的数据；为避免覆盖或重复计入，本次未补入任何化验值。`
      + '请新建一个空任务后再补入，或在任务数据编辑页手工处理这些字段。');
  }

  const now = new Date().toISOString();
  let lineageRecorded = 0;
  const tables: Record<string, string> = {};
  const ledger: LabLedgerSummary = { filled: [], skipped: [] };
  for (const { pick, layer } of planned) {
    const target = LAYER_SPECS[layer];
    const bind = lookupFieldBinding(db, pick.field_code);
    const info = fieldInfo.get(pick.field_code) as { field_name: string; unit: string | null } | undefined;
    const name = info?.field_name || pick.field_code;
    const unit = info?.unit ?? null;
    const existing = db.prepare(`SELECT id FROM ${target.table} WHERE task_id=? AND ${target.keyColumn}=? ORDER BY id LIMIT 1`)
      .get(taskId, pick.field_code) as { id: number } | undefined;
    let rowId: number;
    if (existing) {
      rowId = Number(existing.id);
      db.prepare(`UPDATE ${target.table} SET ${target.valueColumn}=?, sampled_at=?, data_source='lab_report' WHERE id=? AND task_id=?`)
        .run(pick.value, pick.sampled_at, rowId, taskId);
    } else if (layer === 'product') {
      rowId = Number(db.prepare(`INSERT INTO task_product_result_values
        (task_id, field_code, field_name, actual_value_number, unit, sampled_at, data_source)
        VALUES (?,?,?,?,?,?,'lab_report')`).run(taskId, pick.field_code, name, pick.value, unit, pick.sampled_at).lastInsertRowid);
    } else if (layer === 'stage_result') {
      rowId = Number(db.prepare(`INSERT INTO task_stage_result_values
        (task_id, task_process_stage_id, result_code, result_name, current_value_number, unit, sampled_at, data_source)
        VALUES (?,?,?,?,?,?,?,'lab_report')`).run(taskId, placement.sampleStage(), pick.field_code, name, pick.value, unit, pick.sampled_at).lastInsertRowid);
    } else if (layer === 'raw_material' && bind) {
      const matId = placement.rawMaterial(bind, `LIMS-B${receipt.batch_id}`, `化验文件回执 #${receipt.batch_id}`);
      rowId = Number(db.prepare(`INSERT INTO task_raw_material_metric_values
        (task_id, task_raw_material_id, field_code, field_name, value_number, unit, is_external_send, sampled_at, data_source)
        VALUES (?,?,?,?,?,?,?,?,'lab_report')`).run(taskId, matId, pick.field_code, name, pick.value, unit, bind.is_external_send ?? 0, pick.sampled_at).lastInsertRowid);
    } else {
      const parents = placement.processParents(bind ?? null);
      rowId = Number(db.prepare(`INSERT INTO task_process_metric_values
        (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, unit, is_external_send, actual_value, sampled_at, data_source)
        VALUES (?,?,?,?,?,?,?,?,?,'lab_report')`).run(taskId, parents.stageId, parents.unitId, pick.field_code, name, unit, bind?.is_external_send ?? 0, pick.value, pick.sampled_at).lastInsertRowid);
    }
    tables[pick.field_code] = target.table;
    const entityType = taskValueEntityType(target.table);
    const locator = {
      origin: 'lims_import',
      file_name: receipt.file_name,
      file_sha256: receipt.file_sha256.toLowerCase(),
      import_batch_id: receipt.batch_id,
      historian_reading_key: pick.reading_key,
      sampled_at: pick.sampled_at,
      target_table: target.table,
      target_row_id: rowId,
      value_column: target.valueColumn,
      target_column: target.valueColumn,
      field_code: pick.field_code,
      lag_minutes_min: pick.lag_minutes_min,
      lag_minutes_max: pick.lag_minutes_max,
      basis: pick.basis,
      candidate_count: pick.candidate_count,
    };
    const lineage = recordOrigin({
      dataClass: 'LAB_RESULT',
      entityType,
      entityId: String(rowId),
      fieldCode: pick.field_code,
      valueKind: 'OBSERVED',
      acquisitionSource: 'FILE',
      verificationStatus: 'UNVERIFIED',
      qualityGrade: 'B',
      sourceSystem: 'LIMS_FILE_EXPORT',
      sourceFileSha256: receipt.file_sha256.toLowerCase(),
      sourceLocator: JSON.stringify(locator),
      importBatchId: receipt.batch_id,
      sourceDeclaredBy: input.actor.name,
      sourceDeclaredAt: now,
      value: pick.value,
      originalValue: pick.value,
      unit,
      // 任务格子血缘不带 timestamp，避免被批次窗口聚合误认成上游（见 task-value-evidence-service）。
      timestamp: null,
    }, db);
    const upstream = sampleLineage.get(pick.reading_key, pick.field_code, receipt.batch_id) as { id: string } | undefined;
    if (upstream) {
      recordTransformation({
        inputLineageIds: upstream.id,
        outputLineageId: lineage.id,
        transformationType: 'lims_lag_alignment',
        parameters: {
          historian_reading_key: pick.reading_key,
          sampled_at: pick.sampled_at,
          lag_minutes_min: pick.lag_minutes_min,
          lag_minutes_max: pick.lag_minutes_max,
          basis: pick.basis,
          candidate_count: pick.candidate_count,
          evidence_window: selection.evidence_window,
        },
        performedBy: input.actor.name,
        performedAt: now,
      }, db);
    }
    recordConsumption({
      lineageIds: lineage.id,
      consumerType: 'task',
      consumerId: String(taskId),
      purpose: `lims_import:${target.table}:${rowId}:${target.valueColumn}`,
    }, db);
    lineageRecorded += 1;

    // 与 RV2（化验回录 recordLedger）同口径：化验值是预测实绩的唯一正当来源——任务里有该目标的未回填台账行就回填。
    // 取不到具名回录人时不回填（宁可不记，也不拿别人顶替回录人）；「本来就不是预测目标」是常态，不记。
    const outcome = predictionObservationService.backfillActualFromTask({
      task_id: taskId, field_code: pick.field_code, actual_value: pick.value, actual_unit: null,
      observed_at: pick.sampled_at, task_cell_lineage_id: lineage.id,
    }, input.actor.name);
    captureLabCellSource(db, { taskId, lineageId: lineage.id, source: 'LIMS',
      writerUserId: input.actor.user_id, receiptSha256: receipt.file_sha256.toLowerCase() });
    if (outcome.filled) ledger.filled.push(outcome.field_code);
    else if (outcome.reason && outcome.reason !== 'NO_OPEN_OBSERVATION') ledger.skipped.push({ field_code: outcome.field_code, reason: outcome.reason });
  }
  return { written: selection.picks.length, lineage_recorded: lineageRecorded, ledger, tables, selection };
}
