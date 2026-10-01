/**
 * V6.2 I1 read-only graph data overlay.
 *
 * The overlay is projected from an explicit, immutable production evidence
 * snapshot. It never selects a "latest" task, batch, golden task, or
 * reconciliation run, and never substitutes design values or guessed scope.
 */
import { getDatabase } from '../main/database';
import { industrialQuantityService } from './industrial-quantity-service';
import { goldenCohortMemberSnapshotIds, goldenCohortService } from './golden-cohort-service';
import type { GoldenCohortFieldEnvelope, GoldenCohortSelection } from '../shared/contracts/golden-cohort';
import { FILE_EVIDENCE_KIND, FILE_EVIDENCE_LABEL, fileEvidenceRef, isFileEvidenceRef, listFileEvidenceCandidates, loadFileEvidenceAuthority } from './file-evidence-snapshot-ref';

type JsonObject = Record<string, unknown>;

interface SnapshotAuthority {
  snapshot_id: string;
  task_id: number;
  /** Z1 ㊹：文件来源证据没有生产批次，以下批次字段为 null；batch_process_code 取任务工艺 */
  batch_id: string | null;
  evidence_status: string;
  data_grade: string | null;
  snapshot_created_at: string;
  derivation_source: string;
  evidence_json: string;
  task_process_code: string;
  task_batch_id: string | null;
  batch_no: string | null;
  batch_process_code: string;
  batch_quality_grade: string | null;
  batch_status: string | null;
  evidence_kind?: 'AUTHORITATIVE' | typeof FILE_EVIDENCE_KIND;
}

interface TaskValue {
  field_code: string;
  value: number;
  unit: string | null;
  observed_at: string | null;
  relative_sample_time_minutes: number | null;
  source_kind: 'PROCESS' | 'RAW_MATERIAL' | 'PRODUCT_RESULT' | 'STAGE_RESULT';
  source_priority: number;
  source_row_id: number;
}

interface ReconciliationValue {
  adjustment: number | null;
  residual: number | null;
  residual_zscore: number | null;
  run_ids: string[];
  status: string;
}

interface ReconciliationContext {
  values: Map<string, ReconciliationValue>;
  default_status: string;
  diagnostic_codes: string[];
}

interface GoldenContext {
  status: 'AVAILABLE' | 'COHORT_AVAILABLE' | 'NOT_REFERENCED' | 'INVALID_REFERENCE' | 'PROCESS_MISMATCH' | 'BLOCKED_SAME_ORIGIN';
  snapshot_id: string | null;
  batch_id: string | null;
  task_id: number | null;
  values: Map<string, TaskValue>;
  envelopes: Map<string, GoldenCohortFieldEnvelope>;
  cohort: GoldenCohortSelection | null;
}

export class GraphOverlayError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'GraphOverlayError';
    this.errorCode = errorCode;
  }
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function parseObject(raw: string | null | undefined): JsonObject | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonObject : null;
  } catch {
    return null;
  }
}

function snapshotRefs(authority: SnapshotAuthority): JsonObject {
  const evidence = parseObject(authority.evidence_json);
  const refs = evidence?.refs && typeof evidence.refs === 'object' && !Array.isArray(evidence.refs)
    ? evidence.refs as JsonObject : {};
  const consumer = evidence?.consumer_refs && typeof evidence.consumer_refs === 'object' && !Array.isArray(evidence.consumer_refs)
    ? evidence.consumer_refs as JsonObject : {};
  return { ...refs, ...consumer };
}

function stringRef(refs: JsonObject, key: string): string | null {
  const value = refs[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function stringArrayRef(refs: JsonObject, pluralKey: string, singularKey: string): string[] {
  const plural = refs[pluralKey];
  const raw = Array.isArray(plural) ? plural : [refs[singularKey]];
  return [...new Set(raw.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim()))];
}

function loadSnapshotAuthority(snapshotId: string): SnapshotAuthority {
  const id = typeof snapshotId === 'string' ? snapshotId.trim() : '';
  if (!id) throw new GraphOverlayError('SNAPSHOT_ID_REQUIRED', '必须选择权威生产证据快照');
  if (isFileEvidenceRef(id)) {
    // Z1 ㊹：文件来源证据走独立分支，不经过、也不放宽下面的权威判定
    let file;
    try { file = loadFileEvidenceAuthority(getDatabase(), id); } catch (error) {
      throw new GraphOverlayError(String((error as { errorCode?: string }).errorCode || 'FILE_EVIDENCE_INVALID'), (error as Error).message);
    }
    return {
      snapshot_id: file.snapshot_ref,
      task_id: file.task_id,
      batch_id: null,
      evidence_status: file.evidence_status,
      data_grade: null,
      snapshot_created_at: file.published_at,
      derivation_source: 'TASK_FILE_EVIDENCE',
      // 不携带任何黄金 / 校正引用：批次相关附加比对对文件证据一律「未引用」
      evidence_json: '{}',
      task_process_code: file.process_code,
      task_batch_id: null,
      batch_no: null,
      batch_process_code: file.process_code,
      batch_quality_grade: null,
      batch_status: null,
      evidence_kind: FILE_EVIDENCE_KIND,
    };
  }
  const row = getDatabase().prepare(`SELECT
      snapshot.id AS snapshot_id,
      snapshot.task_id,
      snapshot.batch_id,
      snapshot.evidence_status,
      snapshot.data_grade,
      snapshot.created_at AS snapshot_created_at,
      snapshot.derivation_source,
      snapshot.evidence_json,
      task.process_code AS task_process_code,
      task.production_batch_id AS task_batch_id,
      batch.batch_no,
      batch.process_code AS batch_process_code,
      batch.data_quality_grade AS batch_quality_grade,
      batch.status AS batch_status
    FROM production_evidence_snapshots snapshot
    JOIN analysis_tasks task ON task.id=snapshot.task_id
    JOIN production_batches batch ON batch.id=snapshot.batch_id
    WHERE snapshot.id=?`).get(id) as SnapshotAuthority | undefined;
  if (!row) throw new GraphOverlayError('EVIDENCE_SNAPSHOT_NOT_FOUND', '生产证据快照不存在或未绑定权威生产批次');
  if (row.batch_status !== 'confirmed') {
    throw new GraphOverlayError('PRODUCTION_BATCH_NOT_CONFIRMED', '生产批次未确认或已失效，已拒绝叠加其证据快照');
  }
  if (row.derivation_source !== 'SERVER_DB_FACTS') {
    throw new GraphOverlayError('EVIDENCE_SNAPSHOT_NOT_AUTHORITATIVE', '生产证据快照不是由服务端权威事实推导，已拒绝叠加');
  }
  if (!row.batch_id || row.task_batch_id !== row.batch_id) {
    throw new GraphOverlayError('SNAPSHOT_TASK_BATCH_MISMATCH', '生产证据快照、任务与批次关系不一致');
  }
  if (!row.task_process_code || row.task_process_code !== row.batch_process_code) {
    throw new GraphOverlayError('SNAPSHOT_PROCESS_MISMATCH', '生产证据快照的任务工艺与批次工艺不一致');
  }
  return row;
}

function valuesForTask(taskId: number): { values: Map<string, TaskValue>; duplicateFields: Set<string> } {
  const rows = getDatabase().prepare(`SELECT field_code,value,unit,observed_at,relative_sample_time_minutes,
      source_kind,source_priority,source_row_id
    FROM (
      SELECT field_code,actual_value AS value,unit,sampled_at AS observed_at,
        NULL AS relative_sample_time_minutes,'PROCESS' AS source_kind,1 AS source_priority,id AS source_row_id
      FROM task_process_metric_values WHERE task_id=? AND actual_value IS NOT NULL
      UNION ALL
      SELECT field_code,value_number AS value,unit,sampled_at AS observed_at,
        NULL AS relative_sample_time_minutes,'RAW_MATERIAL' AS source_kind,2 AS source_priority,id AS source_row_id
      FROM task_raw_material_metric_values WHERE task_id=? AND value_number IS NOT NULL
      UNION ALL
      SELECT field_code,actual_value_number AS value,unit,sampled_at AS observed_at,
        NULL AS relative_sample_time_minutes,'PRODUCT_RESULT' AS source_kind,3 AS source_priority,id AS source_row_id
      FROM task_product_result_values WHERE task_id=? AND actual_value_number IS NOT NULL
      UNION ALL
      SELECT result_code AS field_code,current_value_number AS value,unit,NULL AS observed_at,
        sample_time_minutes AS relative_sample_time_minutes,'STAGE_RESULT' AS source_kind,4 AS source_priority,id AS source_row_id
      FROM task_stage_result_values WHERE task_id=? AND current_value_number IS NOT NULL
    ) ORDER BY source_priority,source_row_id`).all(taskId, taskId, taskId, taskId) as Array<{
      field_code: string;
      value: unknown;
      unit: string | null;
      observed_at: string | null;
      relative_sample_time_minutes: unknown;
      source_kind: TaskValue['source_kind'];
      source_priority: number;
      source_row_id: number;
    }>;
  const values = new Map<string, TaskValue>();
  const duplicateFields = new Set<string>();
  for (const row of rows) {
    if (!row.field_code || !finite(row.value)) continue;
    if (values.has(row.field_code)) {
      duplicateFields.add(row.field_code);
      continue;
    }
    values.set(row.field_code, {
      field_code: row.field_code,
      value: row.value,
      unit: typeof row.unit === 'string' && row.unit.trim() ? row.unit.trim() : null,
      observed_at: typeof row.observed_at === 'string' && row.observed_at.trim() ? row.observed_at : null,
      relative_sample_time_minutes: finite(row.relative_sample_time_minutes) ? row.relative_sample_time_minutes : null,
      source_kind: row.source_kind,
      source_priority: Number(row.source_priority),
      source_row_id: Number(row.source_row_id),
    });
  }
  return { values, duplicateFields };
}

function numericArray(value: unknown): Array<number | null> {
  return Array.isArray(value) ? value.map(item => finite(item) ? item : null) : [];
}

function labelsArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(item => typeof item === 'string' ? item.trim() : '') : [];
}

function reconciliationForSnapshot(authority: SnapshotAuthority): ReconciliationContext {
  const runIds = stringArrayRef(snapshotRefs(authority), 'reconciliation_run_ids', 'reconciliation_run_id');
  const out = new Map<string, ReconciliationValue>();
  if (runIds.length === 0) {
    return { values: out, default_status: 'NOT_REFERENCED', diagnostic_codes: [] };
  }
  const db = getDatabase();
  const query = db.prepare(`SELECT run.id,run.adjusted_values_json,run.residuals_json
    FROM reconciliation_runs run JOIN reconciliation_models model ON model.id=run.model_id
    WHERE run.id=? AND run.batch_id=? AND model.process_code=?`);
  let matchedRunCount = 0;
  let residualLabelsMissing = false;
  let adjustmentLabelsMissing = false;
  for (const runId of runIds) {
    const row = query.get(runId, authority.batch_id, authority.batch_process_code) as {
      id: string;
      adjusted_values_json: string | null;
      residuals_json: string | null;
    } | undefined;
    if (!row) continue;
    matchedRunCount += 1;
    const adjusted = parseObject(row.adjusted_values_json);
    const residuals = parseObject(row.residuals_json);
    const adjustmentLabels = labelsArray(adjusted?.labels);
    const residualLabels = labelsArray(residuals?.labels);
    const adjustments = numericArray(adjusted?.adjustments);
    const formalResiduals = numericArray(residuals?.residuals ?? residuals?.u_hat);
    const zScores = numericArray(residuals?.z_scores);
    const hasAdjustmentPayload = adjustments.length > 0;
    const hasResidualPayload = formalResiduals.length > 0 || zScores.length > 0;
    if (hasAdjustmentPayload && adjustmentLabels.length === 0) adjustmentLabelsMissing = true;
    if (hasResidualPayload && residualLabels.length === 0) residualLabelsMissing = true;

    // Each payload owns its labels. Reusing adjusted-value indices for
    // residual vectors silently assigns evidence to the wrong field.
    const runValues = new Map<string, ReconciliationValue>();
    adjustmentLabels.forEach((fieldCode, index) => {
      if (!fieldCode) return;
      runValues.set(fieldCode, {
        adjustment: adjustments[index] ?? null,
        residual: null,
        residual_zscore: null,
        run_ids: [row.id],
        status: 'PARTIAL',
      });
    });
    residualLabels.forEach((fieldCode, index) => {
      if (!fieldCode) return;
      const entry = runValues.get(fieldCode) ?? {
        adjustment: null,
        residual: null,
        residual_zscore: null,
        run_ids: [row.id],
        status: 'PARTIAL',
      };
      entry.residual = formalResiduals[index] ?? null;
      entry.residual_zscore = zScores[index] ?? null;
      runValues.set(fieldCode, entry);
    });

    for (const [fieldCode, entry] of runValues) {
      if (hasResidualPayload && residualLabels.length === 0) {
        entry.status = entry.adjustment == null ? 'BLOCKED_RESIDUAL_LABELS_MISSING' : 'PARTIAL_RESIDUAL_LABELS_MISSING';
      } else if (hasAdjustmentPayload && adjustmentLabels.length === 0) {
        entry.status = entry.residual == null && entry.residual_zscore == null
          ? 'BLOCKED_ADJUSTMENT_LABELS_MISSING'
          : 'PARTIAL_ADJUSTMENT_LABELS_MISSING';
      } else if (entry.adjustment != null && (entry.residual != null || entry.residual_zscore != null)) {
        entry.status = 'AVAILABLE';
      } else {
        entry.status = 'PARTIAL_VALUE_UNAVAILABLE';
      }
      const previous = out.get(fieldCode);
      if (!previous) out.set(fieldCode, entry);
      else out.set(fieldCode, {
        adjustment: null,
        residual: null,
        residual_zscore: null,
        run_ids: [...previous.run_ids, row.id],
        status: 'AMBIGUOUS',
      });
    }
  }
  const diagnosticCodes: string[] = [];
  if (residualLabelsMissing) diagnosticCodes.push('RECONCILIATION_RESIDUAL_LABELS_MISSING');
  if (adjustmentLabelsMissing) diagnosticCodes.push('RECONCILIATION_ADJUSTMENT_LABELS_MISSING');
  const defaultStatus = matchedRunCount === 0
    ? 'REFERENCED_RUN_INVALID'
    : residualLabelsMissing
      ? 'BLOCKED_RESIDUAL_LABELS_MISSING'
      : adjustmentLabelsMissing
        ? 'BLOCKED_ADJUSTMENT_LABELS_MISSING'
        : 'REFERENCED_VALUE_UNAVAILABLE';
  return { values: out, default_status: defaultStatus, diagnostic_codes: diagnosticCodes };
}

function goldenForSnapshot(authority: SnapshotAuthority): GoldenContext {
  const refs = snapshotRefs(authority);
  if (Object.prototype.hasOwnProperty.call(refs, 'golden_cohort')) {
    const resolved = goldenCohortService.resolveReference(authority.snapshot_id, refs.golden_cohort);
    if (!resolved.ok) {
      return {
        status: 'INVALID_REFERENCE', snapshot_id: null, batch_id: null, task_id: null,
        values: new Map(), envelopes: new Map(), cohort: null,
      };
    }
    return {
      status: 'COHORT_AVAILABLE', snapshot_id: null, batch_id: null, task_id: null,
      values: new Map(),
      envelopes: new Map(resolved.selection.envelopes.map(envelope => [envelope.field_code, envelope])),
      cohort: resolved.selection,
    };
  }
  const goldenSnapshotId = stringRef(refs, 'golden_evidence_snapshot_id');
  if (!goldenSnapshotId) {
    return { status: 'NOT_REFERENCED', snapshot_id: null, batch_id: null, task_id: null, values: new Map(), envelopes: new Map(), cohort: null };
  }
  if (goldenSnapshotId === authority.snapshot_id) {
    return { status: 'BLOCKED_SAME_ORIGIN', snapshot_id: goldenSnapshotId, batch_id: authority.batch_id, task_id: authority.task_id, values: new Map(), envelopes: new Map(), cohort: null };
  }
  let golden: SnapshotAuthority;
  try {
    golden = loadSnapshotAuthority(goldenSnapshotId);
  } catch {
    return { status: 'INVALID_REFERENCE', snapshot_id: goldenSnapshotId, batch_id: null, task_id: null, values: new Map(), envelopes: new Map(), cohort: null };
  }
  if (golden.batch_process_code !== authority.batch_process_code) {
    return { status: 'PROCESS_MISMATCH', snapshot_id: golden.snapshot_id, batch_id: golden.batch_id, task_id: golden.task_id, values: new Map(), envelopes: new Map(), cohort: null };
  }
  if (golden.task_id === authority.task_id || golden.batch_id === authority.batch_id) {
    return { status: 'BLOCKED_SAME_ORIGIN', snapshot_id: golden.snapshot_id, batch_id: golden.batch_id, task_id: golden.task_id, values: new Map(), envelopes: new Map(), cohort: null };
  }
  const pinned = getDatabase().prepare(`SELECT 1 FROM golden_batches
    WHERE task_id=? AND is_active=1 AND (production_batch_id IS NULL OR production_batch_id=?)`).get(golden.task_id, golden.batch_id);
  if (!pinned) {
    return { status: 'INVALID_REFERENCE', snapshot_id: golden.snapshot_id, batch_id: golden.batch_id, task_id: golden.task_id, values: new Map(), envelopes: new Map(), cohort: null };
  }
  return {
    status: 'AVAILABLE',
    snapshot_id: golden.snapshot_id,
    batch_id: golden.batch_id,
    task_id: golden.task_id,
    values: valuesForTask(golden.task_id).values,
    envelopes: new Map(),
    cohort: null,
  };
}

function compareGolden(
  fieldCode: string,
  actual: TaskValue | undefined,
  golden: TaskValue | undefined,
  precisionAbs: unknown,
  precisionUnit: unknown,
): {
  golden_value: number | null;
  golden_delta: number | null;
  standardized_deviation: number | null;
  golden_comparison_status: string;
} {
  if (!actual || !golden) {
    return { golden_value: null, golden_delta: null, standardized_deviation: null, golden_comparison_status: 'VALUE_UNAVAILABLE' };
  }
  if (!actual.unit || !golden.unit) {
    return { golden_value: null, golden_delta: null, standardized_deviation: null, golden_comparison_status: 'BLOCKED_UNIT_MISSING' };
  }
  let convertedGolden: number;
  try {
    if (actual.unit.trim().toLowerCase() === golden.unit.trim().toLowerCase()) convertedGolden = golden.value;
    else {
      const quantity = industrialQuantityService.fromField(fieldCode, golden.value, golden.unit);
      convertedGolden = industrialQuantityService.toDisplay(quantity, actual.unit).value;
    }
  } catch {
    return { golden_value: null, golden_delta: null, standardized_deviation: null, golden_comparison_status: 'BLOCKED_DIMENSION_MISMATCH' };
  }
  const delta = actual.value - convertedGolden;
  // precision_abs is expressed in field_dictionary.unit. Do not divide a delta
  // in another display unit by that number unless the unit identity is proven.
  const normalizedPrecisionUnit = typeof precisionUnit === 'string' ? precisionUnit.trim().toLowerCase() : '';
  const scale = finite(precisionAbs) && precisionAbs > 0
    && normalizedPrecisionUnit === actual.unit.trim().toLowerCase() ? precisionAbs : null;
  return {
    golden_value: convertedGolden,
    golden_delta: delta,
    standardized_deviation: scale == null ? null : delta / scale,
    golden_comparison_status: scale == null ? 'AVAILABLE_SCALE_UNAVAILABLE' : 'AVAILABLE',
  };
}

function compareGoldenCohort(
  actual: TaskValue | undefined,
  envelope: GoldenCohortFieldEnvelope | undefined,
): {
  golden_value: number | null;
  golden_delta: number | null;
  standardized_deviation: number | null;
  golden_comparison_status: string;
} {
  if (!actual || !envelope || envelope.median == null) {
    return {
      golden_value: null,
      golden_delta: null,
      standardized_deviation: null,
      golden_comparison_status: envelope?.status === 'INCOMPARABLE_UNIT'
        ? 'COHORT_BLOCKED_UNIT_MISMATCH' : 'COHORT_VALUE_UNAVAILABLE',
    };
  }
  if ((actual.unit || '').trim().toLowerCase() !== (envelope.unit || '').trim().toLowerCase()) {
    return { golden_value: null, golden_delta: null, standardized_deviation: null, golden_comparison_status: 'COHORT_BLOCKED_UNIT_MISMATCH' };
  }
  const delta = actual.value - envelope.median;
  const standardized = envelope.iqr != null && envelope.iqr > 0 ? delta / envelope.iqr : null;
  return {
    golden_value: envelope.median,
    golden_delta: delta,
    standardized_deviation: standardized,
    golden_comparison_status: standardized == null ? 'COHORT_AVAILABLE_IQR_UNAVAILABLE' : 'COHORT_AVAILABLE',
  };
}

// ── G1 · 不确定性上图（V6.6）────────────────────────────────────────────────
//
// 冻结口径见 docs/工艺图谱可视化增强方案.md §9（G2 只读）。三条纪律先于代码：
//
//  ① **区间宽度只有除以该字段量程后才可跨字段比较。** 活动库实测：四个已绑定
//     测点的预测区间原始宽度**全是 0.04**，归一化后分别是 0.16% / 1.60% /
//     4.00% / 66.67%——同一个数字差 400 倍。直接画原始宽度等于画噪声。
//  ② **量程与区间必须证明同单位才能相除。** 与本文件 compareGolden 同纪律：
//     单位不同一时先走 industrialQuantityService 转换，转换不了就失效关闭，
//     不拿两个不同单位的数硬除。
//  ③ **OOD 是「这一次预测」的属性，不是某个字段的属性；** 而快照里
//     consumer_refs.evidence_gate.ood 是**模型资格期的 OOD 率**（另一件事）。
//     两者分开投影、分别标注，不合并成一个"绿灯"。
//
// 视觉分档阈值：仅用于把宽度分成"窄/宽"两桶给渲染层配色，**不是覆盖率保证**，
// 也不参与任何统计结论。R53 未落地前，任何"区间覆盖 90%"的叙述只对历史混合
// 分布成立，本层不得复述。
const UNCERTAINTY_NARROW_NORMALIZED_WIDTH = 0.10;

type UncertaintyState =
  | 'INTERVAL_NARROW'
  | 'INTERVAL_WIDE'
  | 'INTERVAL_WIDER_THAN_RANGE'
  | 'POINT_ESTIMATE_ONLY'
  | 'NOT_NORMALIZABLE'
  | 'NO_PREDICTION';

type NormalizationStatus =
  | 'AVAILABLE'
  | 'RANGE_UNAVAILABLE'
  | 'BLOCKED_UNIT_MISMATCH'
  | 'UNIT_UNPROVEN'
  | 'NO_INTERVAL';

interface FieldPrediction {
  predicted_value: number | null;
  interval_low: number | null;
  interval_high: number | null;
  source: 'PREDICTION_OBSERVATION' | 'ML_CONFORMAL' | 'ML_QUANTILE' | 'ML_POINT_ESTIMATE';
  method: string | null;
  calibration: unknown;
  lineage: 'SNAPSHOT_LINEAGE_PINNED' | 'TASK_SCOPED_NOT_PINNED';
}

interface UncertaintyContext {
  predictions: Map<string, FieldPrediction>;
  runtime: Record<string, unknown>;
  qualification: Record<string, unknown> | null;
  pinned_evidence_ids: string[];
  diagnostic_codes: string[];
}

/** 归一化的 OOD 词表。predict.py 用 in_dist/near_boundary/out_of_dist/unknown；
 *  H2 契约（hybrid-model-service）用 IN_DOMAIN/NEAR_BOUNDARY/OUT_OF_DOMAIN/UNKNOWN。
 *  这里统一到后者，未知词一律 UNKNOWN——**不得**默认成 IN_DOMAIN。 */
function normalizeOodStatus(raw: unknown): 'IN_DOMAIN' | 'NEAR_BOUNDARY' | 'OUT_OF_DOMAIN' | 'UNKNOWN' {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'in_dist' || value === 'in_domain') return 'IN_DOMAIN';
  if (value === 'near_boundary') return 'NEAR_BOUNDARY';
  if (value === 'out_of_dist' || value === 'out_of_domain') return 'OUT_OF_DOMAIN';
  return 'UNKNOWN';
}

/** 快照冻结的模型资格证据。model_refs[].task_evidence_ids 钉住了本快照认可的
 *  prediction_observations 行；evidence_gate.ood 是资格期 OOD 率，不是本工况。 */
function frozenModelEvidence(authority: SnapshotAuthority): {
  pinned: string[];
  qualification: Record<string, unknown> | null;
} {
  const evidence = parseObject(authority.evidence_json);
  const pinned: string[] = [];
  const modelRefs = evidence && Array.isArray(evidence.model_refs) ? evidence.model_refs as unknown[] : [];
  for (const ref of modelRefs) {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) continue;
    const ids = (ref as JsonObject).task_evidence_ids;
    if (!Array.isArray(ids)) continue;
    for (const id of ids) if (typeof id === 'string' && id.trim()) pinned.push(id.trim());
  }
  const consumer = evidence?.consumer_refs && typeof evidence.consumer_refs === 'object' && !Array.isArray(evidence.consumer_refs)
    ? evidence.consumer_refs as JsonObject : {};
  const gate = consumer.evidence_gate && typeof consumer.evidence_gate === 'object' && !Array.isArray(consumer.evidence_gate)
    ? consumer.evidence_gate as JsonObject : {};
  const ood = gate.ood && typeof gate.ood === 'object' && !Array.isArray(gate.ood) ? gate.ood as JsonObject : null;
  if (!ood) return { pinned: [...new Set(pinned)], qualification: null };
  const refs = Array.isArray(ood.refs) ? ood.refs : [];
  const first = refs.length && refs[0] && typeof refs[0] === 'object' && !Array.isArray(refs[0])
    ? refs[0] as JsonObject : {};
  return {
    pinned: [...new Set(pinned)],
    qualification: {
      // 这是模型资格期在其资格数据集上的 OOD 率，**不是本批次工况的 OOD 判定**。
      scope: 'MODEL_QUALIFICATION_NOT_THIS_RUN',
      status: typeof ood.status === 'string' ? ood.status : null,
      observed_ood_rate: finite(first.observed_ood_rate) ? first.observed_ood_rate : null,
      max_ood_rate: finite(first.max_ood_rate) ? first.max_ood_rate : null,
      model_registry_id: finite(first.model_registry_id) ? first.model_registry_id : null,
      qualification_status: typeof first.qualification_status === 'string' ? first.qualification_status : null,
      source: typeof first.source === 'string' ? first.source : null,
    },
  };
}

function uncertaintyForSnapshot(authority: SnapshotAuthority): UncertaintyContext {
  const db = getDatabase();
  const predictions = new Map<string, FieldPrediction>();
  const diagnosticCodes: string[] = [];
  const { pinned, qualification } = frozenModelEvidence(authority);
  const pinnedSet = new Set(pinned);

  // ① 首选来源：prediction_observations。它是**追加式**的预测—实绩台账，
  //    并被快照 model_refs.task_evidence_ids 钉住，所以能与冻结证据对得上。
  const observationRows = db.prepare(`SELECT id,target_field_code,predicted_value,predicted_lower,predicted_upper,created_at
    FROM prediction_observations WHERE task_id=? AND purpose='ANALYSIS' ORDER BY created_at,id`).all(authority.task_id) as Array<{
      id: string; target_field_code: string;
      predicted_value: number | null; predicted_lower: number | null; predicted_upper: number | null;
      created_at: string;
    }>;
  let unpinnedObservationCount = 0;
  for (const row of observationRows) {
    const fieldCode = typeof row.target_field_code === 'string' ? row.target_field_code.trim() : '';
    if (!fieldCode) continue;
    const isPinned = pinnedSet.has(row.id);
    if (!isPinned) unpinnedObservationCount += 1;
    const existing = predictions.get(fieldCode);
    // 同字段多行时，被快照钉住的那行胜出；都没钉住则保留最早一行并如实标注。
    if (existing && !(isPinned && existing.lineage !== 'SNAPSHOT_LINEAGE_PINNED')) continue;
    predictions.set(fieldCode, {
      predicted_value: finite(row.predicted_value) ? row.predicted_value : null,
      interval_low: finite(row.predicted_lower) ? row.predicted_lower : null,
      interval_high: finite(row.predicted_upper) ? row.predicted_upper : null,
      source: 'PREDICTION_OBSERVATION',
      method: null,
      calibration: null,
      lineage: isPinned ? 'SNAPSHOT_LINEAGE_PINNED' : 'TASK_SCOPED_NOT_PINNED',
    });
  }
  if (unpinnedObservationCount > 0) {
    diagnosticCodes.push('PREDICTION_OBSERVATION_NOT_PINNED_BY_SNAPSHOT');
  }

  // ② 补充来源：ml_prediction_results。该表是 INSERT OR REPLACE，**可被后续重训
  //    覆盖**，所以它不是冻结证据；必须带 computed_at / model_version，并与快照
  //    时刻比对后如实声明，不得混进"快照事实"里。
  const predictionRow = db.prepare(`SELECT prediction_json,model_version,computed_at
    FROM ml_prediction_results WHERE task_id=?`).get(authority.task_id) as {
      prediction_json: string | null; model_version: string | null; computed_at: string | null;
    } | undefined;
  const parsed = predictionRow ? parseObject(predictionRow.prediction_json) : null;
  const computedAt = predictionRow?.computed_at ?? null;
  const snapshotAt = Date.parse(authority.snapshot_created_at);
  const computedTs = computedAt ? Date.parse(computedAt) : NaN;
  const runtimeLineage = Number.isFinite(snapshotAt) && Number.isFinite(computedTs)
    ? (computedTs > snapshotAt ? 'PREDICTION_AFTER_SNAPSHOT' : 'PREDICTION_AT_OR_BEFORE_SNAPSHOT')
    : 'PREDICTION_TIME_UNPROVEN';
  if (predictionRow && runtimeLineage === 'PREDICTION_AFTER_SNAPSHOT') diagnosticCodes.push('PREDICTION_AFTER_SNAPSHOT');

  const items = parsed && Array.isArray(parsed.predictions) ? parsed.predictions as unknown[] : [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as JsonObject;
    const fieldCode = typeof row.field_code === 'string' ? row.field_code.trim() : '';
    if (!fieldCode || predictions.has(fieldCode)) continue;   // 台账优先，不被缓存覆盖
    const point = finite(row.predicted_value) ? row.predicted_value : null;
    // conformal 区间带方法与校准证据，优先于分位数模型直出的 q10/q90。
    const hasConformal = finite(row.conf_lo) && finite(row.conf_hi);
    const hasQuantile = finite(row.q10) && finite(row.q90);
    if (point == null && !hasConformal && !hasQuantile) continue;
    predictions.set(fieldCode, {
      predicted_value: point,
      interval_low: hasConformal ? row.conf_lo as number : hasQuantile ? row.q10 as number : null,
      interval_high: hasConformal ? row.conf_hi as number : hasQuantile ? row.q90 as number : null,
      source: hasConformal ? 'ML_CONFORMAL' : hasQuantile ? 'ML_QUANTILE' : 'ML_POINT_ESTIMATE',
      method: typeof row.conf_method === 'string' ? row.conf_method : null,
      calibration: row.interval_calibration ?? null,
      lineage: 'TASK_SCOPED_NOT_PINNED',
    });
  }

  const runtime: Record<string, unknown> = predictionRow ? {
    status: 'AVAILABLE',
    // 运行级 OOD：描述这一次预测的全部目标，**不是**逐字段判定。
    ood_status: normalizeOodStatus(parsed?.ood_status),
    ood_score: finite(parsed?.ood_score) ? parsed.ood_score : null,
    uncertainty_decision: typeof parsed?.uncertainty_decision === 'string' ? parsed.uncertainty_decision : null,
    abstained: parsed?.abstained === true,
    abstain_reasons: Array.isArray(parsed?.abstain_reasons)
      ? (parsed.abstain_reasons as unknown[]).filter((code): code is string => typeof code === 'string') : [],
    applicability_domain_level: parsed?.applicability_domain && typeof parsed.applicability_domain === 'object'
      && !Array.isArray(parsed.applicability_domain)
      ? ((parsed.applicability_domain as JsonObject).level ?? null) : null,
    model_version: predictionRow.model_version ?? null,
    computed_at: computedAt,
    lineage: runtimeLineage,
  } : {
    status: 'NO_PREDICTION_RECORD',
    ood_status: null, ood_score: null, uncertainty_decision: null, abstained: false, abstain_reasons: [],
    applicability_domain_level: null, model_version: null, computed_at: null, lineage: null,
  };
  if (!predictionRow) diagnosticCodes.push('ML_PREDICTION_RECORD_ABSENT');

  return { predictions, runtime, qualification, pinned_evidence_ids: pinned, diagnostic_codes: diagnosticCodes };
}

/**
 * 把一条字段级预测折算成渲染层可以直接照做的六态之一。
 *
 * 归一化基准是 field_dictionary.safe_range_[min|max]——它是字典层唯一逐字段、
 * 与单位一起声明的量程。**不用 precision_abs**：那是仪表/方法精度，不是量程，
 * 且活动库 30 条测点绑定实测全为 NULL，拿它当尺度会整片失效还看不出来。
 */
function projectUncertainty(
  fieldCode: string,
  prediction: FieldPrediction | undefined,
  slotUnit: string | null,
  dictionaryUnit: unknown,
  safeRangeMin: unknown,
  safeRangeMax: unknown,
): Record<string, unknown> {
  const base = {
    predicted_value: prediction?.predicted_value ?? null,
    interval_low: prediction?.interval_low ?? null,
    interval_high: prediction?.interval_high ?? null,
    interval_unit: slotUnit,
    interval_source: prediction?.source ?? null,
    interval_method: prediction?.method ?? null,
    interval_calibration: prediction?.calibration ?? null,
    lineage: prediction?.lineage ?? null,
    // OOD 只对"这个字段真有预测"时才适用；没有预测的槽位不承接运行级 OOD 结论。
    ood_applies: Boolean(prediction),
    normalization_basis: null as string | null,
    range_low: null as number | null,
    range_high: null as number | null,
    normalized_width: null as number | null,
  };
  if (!prediction) {
    return { ...base, state: 'NO_PREDICTION' as UncertaintyState, normalization_status: 'NO_INTERVAL' as NormalizationStatus };
  }
  const low = prediction.interval_low;
  const high = prediction.interval_high;
  if (!finite(low) || !finite(high) || high < low) {
    return { ...base, state: 'POINT_ESTIMATE_ONLY' as UncertaintyState, normalization_status: 'NO_INTERVAL' as NormalizationStatus };
  }
  const width = high - low;

  // 单位没被观测值锚定时，区间到底是哪个单位无法证明——失效关闭，不猜。
  const unit = typeof slotUnit === 'string' && slotUnit.trim() ? slotUnit.trim() : null;
  if (!unit) {
    return { ...base, state: 'NOT_NORMALIZABLE' as UncertaintyState, normalization_status: 'UNIT_UNPROVEN' as NormalizationStatus };
  }
  const dictUnit = typeof dictionaryUnit === 'string' && dictionaryUnit.trim() ? dictionaryUnit.trim() : null;
  if (!dictUnit) {
    return { ...base, state: 'NOT_NORMALIZABLE' as UncertaintyState, normalization_status: 'UNIT_UNPROVEN' as NormalizationStatus };
  }
  if (!finite(safeRangeMin) || !finite(safeRangeMax) || safeRangeMax <= safeRangeMin) {
    return { ...base, state: 'NOT_NORMALIZABLE' as UncertaintyState, normalization_status: 'RANGE_UNAVAILABLE' as NormalizationStatus };
  }
  let rangeLow = safeRangeMin;
  let rangeHigh = safeRangeMax;
  if (dictUnit.toLowerCase() !== unit.toLowerCase()) {
    try {
      rangeLow = industrialQuantityService.toDisplay(industrialQuantityService.fromField(fieldCode, safeRangeMin, dictUnit), unit).value;
      rangeHigh = industrialQuantityService.toDisplay(industrialQuantityService.fromField(fieldCode, safeRangeMax, dictUnit), unit).value;
    } catch {
      return { ...base, state: 'NOT_NORMALIZABLE' as UncertaintyState, normalization_status: 'BLOCKED_UNIT_MISMATCH' as NormalizationStatus };
    }
  }
  const span = Math.abs(rangeHigh - rangeLow);
  if (!finite(span) || span <= 0) {
    return { ...base, state: 'NOT_NORMALIZABLE' as UncertaintyState, normalization_status: 'RANGE_UNAVAILABLE' as NormalizationStatus };
  }
  const normalized = width / span;
  const state: UncertaintyState = normalized > 1
    ? 'INTERVAL_WIDER_THAN_RANGE'
    : normalized <= UNCERTAINTY_NARROW_NORMALIZED_WIDTH ? 'INTERVAL_NARROW' : 'INTERVAL_WIDE';
  return {
    ...base,
    state,
    normalization_status: 'AVAILABLE' as NormalizationStatus,
    normalization_basis: 'FIELD_SAFE_RANGE',
    range_low: rangeLow,
    range_high: rangeHigh,
    // 原样输出，不夹到 [0,1]：>1 本身就是要被看见的事实。
    normalized_width: normalized,
  };
}

export class GraphDataOverlayService {
  /** Minimal authority resolution for IPC ACL checks before any overlay data is projected. */
  /** Z1 ㊹：文件来源证据按任务过访问控制（没有批次根）；权威快照返回空数组。 */
  resolveAccessTaskIds(snapshotId: string): number[] {
    const id = typeof snapshotId === 'string' ? snapshotId.trim() : '';
    if (!isFileEvidenceRef(id)) return [];
    try { return [loadFileEvidenceAuthority(getDatabase(), id).task_id]; } catch (error) {
      throw new GraphOverlayError(String((error as { errorCode?: string }).errorCode || 'FILE_EVIDENCE_INVALID'), (error as Error).message);
    }
  }

  /** Z1 ㊹：文件来源证据候选（未关联确认生产批次的任务）；权限过滤由 IPC 逐任务做。 */
  /**
   * Z1 ㊽：从任务进入流程图——按任务找它可叠加的那份证据快照。
   * 先认按确认批次冻结的权威快照（与 listCandidates 同口径），没有再取该任务最新的文件来源快照；
   * 都没有返回 null（界面据此如实说明「还没有冻结的数据」）。访问控制由调用方（IPC）按任务 / 批次做。
   */
  findSnapshotForTask(taskId: number): Record<string, unknown> | null {
    if (!Number.isSafeInteger(taskId) || taskId <= 0) throw new GraphOverlayError('TASK_ID_REQUIRED', '必须指定任务');
    const db = getDatabase();
    const task = db.prepare('SELECT id, task_code, task_name, process_code, production_batch_id FROM analysis_tasks WHERE id=?')
      .get(taskId) as { id: number; task_code: string | null; task_name: string | null; process_code: string | null; production_batch_id: string | null } | undefined;
    if (!task) throw new GraphOverlayError('TASK_NOT_FOUND', '任务不存在或已被删除');
    const base = { task_id: task.id, task_code: task.task_code, task_name: task.task_name, process_code: task.process_code };
    if (task.production_batch_id) {
      const row = db.prepare(`SELECT snapshot.id AS snapshot_id, snapshot.batch_id, batch.batch_no, batch.process_code
        FROM production_evidence_snapshots snapshot
        JOIN production_batches batch ON batch.id=snapshot.batch_id
        WHERE snapshot.task_id=? AND snapshot.batch_id=? AND batch.status='confirmed'
          AND snapshot.derivation_source='SERVER_DB_FACTS' AND batch.process_code=?
        ORDER BY snapshot.created_at DESC, snapshot.id LIMIT 1`).get(task.id, task.production_batch_id, task.process_code) as Record<string, unknown> | undefined;
      if (row) return { ...base, snapshot_id: row.snapshot_id, evidence_kind: 'AUTHORITATIVE', batch_id: row.batch_id, batch_no: row.batch_no ?? null, process_code: row.process_code };
      return null;
    }
    // 未关联批次：取该任务最新一份文件来源快照（有效性在 get / replay 时由 loadFileEvidenceAuthority 再验一遍）
    const file = db.prepare(`SELECT id FROM task_file_evidence_snapshots
      WHERE task_id=? AND evidence_status='BLOCKED' AND process_code=?
      ORDER BY published_at DESC, id LIMIT 1`).get(task.id, task.process_code) as { id: string } | undefined;
    return file ? { ...base, snapshot_id: fileEvidenceRef(String(file.id)), evidence_kind: FILE_EVIDENCE_KIND, batch_id: null, batch_no: null } : null;
  }

  listFileCandidates(processCode?: string, limit = 100): Array<Record<string, unknown>> {
    const normalized = typeof processCode === 'string' && processCode.trim() ? processCode.trim() : null;
    return listFileEvidenceCandidates(getDatabase(), normalized, limit);
  }

  resolveAccessBatchIds(snapshotId: string): string[] {
    const id = typeof snapshotId === 'string' ? snapshotId.trim() : '';
    if (!id) throw new GraphOverlayError('SNAPSHOT_ID_REQUIRED', '必须选择权威生产证据快照');
    if (isFileEvidenceRef(id)) return [];
    const root = getDatabase().prepare(`SELECT batch_id,evidence_json
      FROM production_evidence_snapshots WHERE id=?`).get(id) as { batch_id: string; evidence_json: string } | undefined;
    if (!root) throw new GraphOverlayError('EVIDENCE_SNAPSHOT_NOT_FOUND', '生产证据快照不存在');
    const ids = [root.batch_id];
    const evidence = parseObject(root.evidence_json);
    const refs = evidence?.refs && typeof evidence.refs === 'object' && !Array.isArray(evidence.refs)
      ? evidence.refs as JsonObject : {};
    const consumer = evidence?.consumer_refs && typeof evidence.consumer_refs === 'object' && !Array.isArray(evidence.consumer_refs)
      ? evidence.consumer_refs as JsonObject : {};
    Object.assign(refs, consumer);
    const goldenSnapshotId = stringRef(refs, 'golden_evidence_snapshot_id');
    if (goldenSnapshotId) {
      const goldenRoot = getDatabase().prepare(`SELECT batch_id
        FROM production_evidence_snapshots WHERE id=?`).get(goldenSnapshotId) as { batch_id: string } | undefined;
      if (goldenRoot?.batch_id) ids.push(goldenRoot.batch_id);
    }
    for (const memberSnapshotId of goldenCohortMemberSnapshotIds(refs.golden_cohort)) {
      const memberRoot = getDatabase().prepare(`SELECT batch_id
        FROM production_evidence_snapshots WHERE id=?`).get(memberSnapshotId) as { batch_id: string } | undefined;
      if (memberRoot?.batch_id) ids.push(memberRoot.batch_id);
    }
    return [...new Set(ids)];
  }

  /** ACL must be applied to batchIds before calling this selection-only projection. */
  listCandidates(batchIds: readonly string[], processCode?: string, limit = 100): Array<Record<string, unknown>> {
    const ids = [...new Set(batchIds.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))];
    if (ids.length === 0) return [];
    const bounded = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
    const normalizedProcess = typeof processCode === 'string' && processCode.trim() ? processCode.trim() : null;
    const marks = ids.map(() => '?').join(',');
    return getDatabase().prepare(`SELECT
        snapshot.id AS snapshot_id,
        snapshot.batch_id,
        batch.batch_no,
        batch.process_code,
        batch.status AS batch_status,
        snapshot.evidence_status,
        snapshot.data_grade,
        snapshot.created_at AS snapshot_created_at
      FROM production_evidence_snapshots snapshot
      JOIN analysis_tasks task ON task.id=snapshot.task_id
      JOIN production_batches batch ON batch.id=snapshot.batch_id
      WHERE snapshot.batch_id IN (${marks})
        AND batch.status='confirmed'
        AND snapshot.derivation_source='SERVER_DB_FACTS'
        AND task.production_batch_id=snapshot.batch_id
        AND task.process_code=batch.process_code
        AND (? IS NULL OR batch.process_code=?)
      ORDER BY batch.start_time DESC,batch.created_at DESC,snapshot.created_at DESC,snapshot.id
      LIMIT ?`).all(...ids, normalizedProcess, normalizedProcess, bounded) as Array<Record<string, unknown>>;
  }

  get(snapshotId: string): Record<string, unknown> {
    const authority = loadSnapshotAuthority(snapshotId);
    const db = getDatabase();
    const { values: actual, duplicateFields } = valuesForTask(authority.task_id);
    const golden = goldenForSnapshot(authority);
    const reconciliation = reconciliationForSnapshot(authority);
    const uncertainty = uncertaintyForSnapshot(authority);
    const flags = db.prepare(`SELECT field_code,quality_type,quality_note,affected_duration_minutes
      FROM task_data_quality_flags WHERE task_id=? ORDER BY field_code,id`).all(authority.task_id) as Array<Record<string, unknown>>;
    const flagsByField = new Map<string, Array<Record<string, unknown>>>();
    for (const flag of flags) {
      const fieldCode = String(flag.field_code || '');
      if (!fieldCode) continue;
      const list = flagsByField.get(fieldCode) ?? [];
      list.push({
        code: flag.quality_type,
        note: flag.quality_note ?? null,
        affected_duration_minutes: finite(flag.affected_duration_minutes) ? flag.affected_duration_minutes : null,
      });
      flagsByField.set(fieldCode, list);
    }

    const rows = db.prepare(`SELECT
        node.node_id,node.display_name,node.linked_field_code,
        metric.id AS binding_id,metric.field_code,metric.sort_order,
        field.field_name,field.unit AS dictionary_unit,field.canonical_unit,field.quantity_kind,
        field.value_semantics,field.instrument_role,field.decision_role,
        field.mapping_status,field.mapping_confidence,field.precision_abs,
        field.safe_range_min,field.safe_range_max
      FROM cp_graph_nodes node
      LEFT JOIN cp_graph_node_metrics metric ON metric.node_id=node.node_id
      LEFT JOIN field_dictionary field ON field.field_code=metric.field_code
      WHERE node.is_active=1 AND node.process_code=?
      ORDER BY node.node_id,metric.sort_order,metric.id`).all(authority.batch_process_code) as Array<Record<string, unknown>>;
    const nodes = new Map<string, { node_id: string; display_name: string; linked_field_code: string | null; metric_slots: Array<Record<string, unknown>> }>();
    for (const row of rows) {
      const nodeId = String(row.node_id);
      let node = nodes.get(nodeId);
      if (!node) {
        node = {
          node_id: nodeId,
          display_name: String(row.display_name || ''),
          linked_field_code: typeof row.linked_field_code === 'string' && row.linked_field_code ? row.linked_field_code : null,
          metric_slots: [],
        };
        nodes.set(nodeId, node);
      }
      const fieldCode = typeof row.field_code === 'string' ? row.field_code : '';
      if (!fieldCode) continue;
      const value = actual.get(fieldCode);
      const referenceValue = golden.status === 'AVAILABLE' ? golden.values.get(fieldCode) : undefined;
      const comparison = golden.status === 'COHORT_AVAILABLE'
        ? compareGoldenCohort(value, golden.envelopes.get(fieldCode))
        : golden.status === 'AVAILABLE'
          ? compareGolden(fieldCode, value, referenceValue, row.precision_abs, row.dictionary_unit)
        : { golden_value: null, golden_delta: null, standardized_deviation: null, golden_comparison_status: `GOLDEN_${golden.status}` };
      const cohortEnvelope = golden.status === 'COHORT_AVAILABLE' ? golden.envelopes.get(fieldCode) : undefined;
      const rec = reconciliation.values.get(fieldCode);
      node.metric_slots.push({
        field_code: fieldCode,
        field_name: row.field_name ?? fieldCode,
        value: value?.value ?? null,
        unit: value?.unit ?? row.dictionary_unit ?? null,
        canonical_unit: row.canonical_unit ?? null,
        quantity_kind: row.quantity_kind ?? 'UNKNOWN',
        value_semantics: row.value_semantics ?? 'INSTANT',
        role: row.decision_role ?? 'UNKNOWN',
        instrument_role: row.instrument_role ?? 'NONE',
        slot: ['MV', 'CV', 'QV', 'STATE'].includes(String(row.decision_role)) ? row.decision_role : 'OTHER',
        quality: {
          evidence_status: authority.evidence_status,
          batch_grade: authority.batch_quality_grade ?? authority.data_grade,
          semantic_mapping_status: row.mapping_status ?? 'DRAFT',
          mapping_confidence: finite(row.mapping_confidence) ? row.mapping_confidence : null,
          value_status: value ? (duplicateFields.has(fieldCode) ? 'SELECTED_BY_SOURCE_PRECEDENCE' : 'OBSERVED') : 'MISSING',
          flags: flagsByField.get(fieldCode) ?? [],
        },
        observed_at: value?.observed_at ?? null,
        effective_at: null,
        relative_sample_time_minutes: value?.relative_sample_time_minutes ?? null,
        source_kind: value?.source_kind ?? null,
        ...comparison,
        golden_sample_count: cohortEnvelope?.n ?? null,
        golden_envelope: cohortEnvelope ? {
          min: cohortEnvelope.min, p10: cohortEnvelope.p10, p25: cohortEnvelope.p25,
          median: cohortEnvelope.median, p75: cohortEnvelope.p75, p90: cohortEnvelope.p90, max: cohortEnvelope.max,
          iqr: cohortEnvelope.iqr, status: cohortEnvelope.status,
        } : null,
        reconciliation_adjustment: rec?.adjustment ?? null,
        reconciliation_residual: rec?.residual ?? null,
        reconciliation_residual_zscore: rec?.residual_zscore ?? null,
        reconciliation_status: rec?.status ?? reconciliation.default_status,
        // G1：不确定性是**附注层**，与上面的观测事实并列而不混淆——observed 值来自
        // 冻结快照，预测区间来自台账/预测缓存，两者的血缘各自标注。
        uncertainty: projectUncertainty(
          fieldCode,
          uncertainty.predictions.get(fieldCode),
          value?.unit ?? null,
          row.dictionary_unit,
          row.safe_range_min,
          row.safe_range_max,
        ),
      });
    }

    let primaryUndeclaredCount = 0;
    const projectedNodes = [...nodes.values()].map(node => {
      let primaryFieldCode: string | null = null;
      let primarySelection: string;
      if (node.linked_field_code && node.metric_slots.some(slot => slot.field_code === node.linked_field_code)) {
        primaryFieldCode = node.linked_field_code;
        primarySelection = 'NODE_LINKED_FIELD';
      } else if (node.metric_slots.length === 1) {
        primaryFieldCode = String(node.metric_slots[0].field_code);
        primarySelection = 'ONLY_BOUND_METRIC';
      } else if (node.metric_slots.length > 1) {
        primaryFieldCode = String(node.metric_slots[0].field_code);
        primarySelection = 'BINDING_SORT_ORDER';
      } else {
        primarySelection = 'NO_BOUND_METRIC';
        primaryUndeclaredCount += 1;
      }
      return {
        node_id: node.node_id,
        display_name: node.display_name,
        primary_metric_field_code: primaryFieldCode,
        primary_metric_selection: primarySelection,
        metric_slots: node.metric_slots,
      };
    });

    const edges = db.prepare(`SELECT edge.edge_id,edge.from_node,edge.to_node,edge.linked_flow_field_code,
        field.unit AS flow_dictionary_unit,field.quantity_kind AS flow_quantity_kind
      FROM cp_graph_edges edge
      JOIN cp_graph_nodes source ON source.node_id=edge.from_node
      JOIN cp_graph_nodes target ON target.node_id=edge.to_node
      LEFT JOIN field_dictionary field ON field.field_code=edge.linked_flow_field_code
      WHERE edge.is_active=1 AND source.is_active=1 AND target.is_active=1
        AND source.process_code=? AND target.process_code=?`).all(
      authority.batch_process_code,
      authority.batch_process_code,
    ) as Array<{
      edge_id: string; from_node: string; to_node: string; linked_flow_field_code: string | null;
      flow_dictionary_unit: string | null; flow_quantity_kind: string | null;
    }>;
    // G2：未绑定流量字段的边永远画不出桑基带。活动库实测 23 条活动边 **全部**
    // 未绑定——这不是边角情况，是当前的全量状态，必须显式上报而不是静默不画。
    const unboundFlowEdgeCount = edges.filter(edge => !edge.linked_flow_field_code).length;

    const unassignedCount = Number((db.prepare(`SELECT COUNT(*) AS count
      FROM cp_graph_nodes WHERE is_active=1 AND process_code IS NULL`).get() as { count: number }).count);
    const diagnostics: Array<Record<string, unknown>> = [];
    if (unassignedCount > 0) diagnostics.push({ code: 'UNASSIGNED_PROCESS_NODES_EXCLUDED', count: unassignedCount });
    if (primaryUndeclaredCount > 0) diagnostics.push({ code: 'PRIMARY_METRIC_UNDECLARED', count: primaryUndeclaredCount });
    if (unboundFlowEdgeCount > 0) diagnostics.push({ code: 'EDGE_FLOW_FIELD_UNBOUND', count: unboundFlowEdgeCount });
    if (!['AVAILABLE', 'COHORT_AVAILABLE'].includes(golden.status)) diagnostics.push({ code: `GOLDEN_${golden.status}`, count: 1 });
    if (reconciliation.default_status === 'NOT_REFERENCED') diagnostics.push({ code: 'RECONCILIATION_RUN_NOT_REFERENCED', count: 1 });
    for (const code of reconciliation.diagnostic_codes) diagnostics.push({ code, count: 1 });
    for (const code of uncertainty.diagnostic_codes) diagnostics.push({ code, count: 1 });

    return {
      available: true,
      // Z1 ㊹：证据类别必须随结果一起声明，界面据此标注「文件来源证据 · 未关联确认生产批次」
      evidence_kind: authority.evidence_kind ?? 'AUTHORITATIVE',
      evidence_label: authority.evidence_kind === FILE_EVIDENCE_KIND ? FILE_EVIDENCE_LABEL : null,
      authority: {
        snapshot_id: authority.snapshot_id,
        snapshot_created_at: authority.snapshot_created_at,
        task_id: authority.task_id,
        batch_id: authority.batch_id,
        process_code: authority.batch_process_code,
        derivation_source: authority.derivation_source,
      },
      batch: {
        id: authority.batch_id,
        batch_no: authority.batch_no,
        process_code: authority.batch_process_code,
        quality_grade: authority.batch_quality_grade,
        status: authority.batch_status,
      },
      evidence_status: authority.evidence_status,
      golden_reference: {
        status: golden.status,
        snapshot_id: golden.snapshot_id,
        batch_id: golden.batch_id,
        sample_batch_count: golden.cohort?.sample_batch_count ?? (golden.status === 'AVAILABLE' ? 1 : 0),
        selection_sha256: golden.cohort?.selection_sha256 ?? null,
      },
      reconciliation_available: reconciliation.values.size > 0,
      uncertainty_context: {
        // 预测层永远与冻结快照分开声明：有没有预测、来自哪、算于何时。
        available: uncertainty.predictions.size > 0,
        predicted_field_count: uncertainty.predictions.size,
        runtime: uncertainty.runtime,
        model_qualification: uncertainty.qualification,
        pinned_evidence_ids: uncertainty.pinned_evidence_ids,
        narrow_normalized_width: UNCERTAINTY_NARROW_NORMALIZED_WIDTH,
        normalization_basis: 'FIELD_SAFE_RANGE',
        declaration: '区间宽度已按 field_dictionary 量程归一化后才可跨字段比较；窄/宽只是视觉分档，不是覆盖率保证。运行级 OOD 描述本次预测的全部目标，与快照内的模型资格 OOD 率不是同一件事。',
      },
      nodes: projectedNodes,
      edges: edges.map(edge => {
        const fieldCode = edge.linked_flow_field_code;
        const rec = fieldCode ? reconciliation.values.get(fieldCode) : undefined;
        const flowValue = fieldCode ? actual.get(fieldCode) : undefined;
        return {
          edge_id: edge.edge_id,
          from_node: edge.from_node,
          to_node: edge.to_node,
          flow_field_code: fieldCode,
          flow_value: flowValue?.value ?? null,
          // 观测行的单位是流量值的真实单位；字典单位与量类用于判定"能不能放同一把尺子上量"。
          flow_unit: flowValue?.unit ?? edge.flow_dictionary_unit ?? null,
          flow_dictionary_unit: edge.flow_dictionary_unit ?? null,
          flow_quantity_kind: edge.flow_quantity_kind ?? null,
          reconciliation_adjustment: rec?.adjustment ?? null,
          reconciliation_residual: rec?.residual ?? null,
          reconciliation_residual_zscore: rec?.residual_zscore ?? null,
          reconciliation_status: rec?.status ?? reconciliation.default_status,
        };
      }),
      diagnostics,
      declaration: '叠加仅来自显式选择且经授权的服务端生产证据快照；节点逐字段展示，未归属节点、未钉定任务/黄金/协调运行和不可证明的比较均失效关闭。',
    };
  }
}

export const graphDataOverlayService = new GraphDataOverlayService();
