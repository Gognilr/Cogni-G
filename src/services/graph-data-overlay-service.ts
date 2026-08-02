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

type JsonObject = Record<string, unknown>;

interface SnapshotAuthority {
  snapshot_id: string;
  task_id: number;
  batch_id: string;
  evidence_status: string;
  data_grade: string | null;
  snapshot_created_at: string;
  derivation_source: string;
  evidence_json: string;
  task_process_code: string;
  task_batch_id: string;
  batch_no: string;
  batch_process_code: string;
  batch_quality_grade: string | null;
  batch_status: string;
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

export class GraphDataOverlayService {
  /** Minimal authority resolution for IPC ACL checks before any overlay data is projected. */
  resolveAccessBatchIds(snapshotId: string): string[] {
    const id = typeof snapshotId === 'string' ? snapshotId.trim() : '';
    if (!id) throw new GraphOverlayError('SNAPSHOT_ID_REQUIRED', '必须选择权威生产证据快照');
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
        field.mapping_status,field.mapping_confidence,field.precision_abs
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

    const edges = db.prepare(`SELECT edge.edge_id,edge.linked_flow_field_code
      FROM cp_graph_edges edge
      JOIN cp_graph_nodes source ON source.node_id=edge.from_node
      JOIN cp_graph_nodes target ON target.node_id=edge.to_node
      WHERE edge.is_active=1 AND source.is_active=1 AND target.is_active=1
        AND source.process_code=? AND target.process_code=?`).all(
      authority.batch_process_code,
      authority.batch_process_code,
    ) as Array<{ edge_id: string; linked_flow_field_code: string | null }>;

    const unassignedCount = Number((db.prepare(`SELECT COUNT(*) AS count
      FROM cp_graph_nodes WHERE is_active=1 AND process_code IS NULL`).get() as { count: number }).count);
    const diagnostics: Array<Record<string, unknown>> = [];
    if (unassignedCount > 0) diagnostics.push({ code: 'UNASSIGNED_PROCESS_NODES_EXCLUDED', count: unassignedCount });
    if (primaryUndeclaredCount > 0) diagnostics.push({ code: 'PRIMARY_METRIC_UNDECLARED', count: primaryUndeclaredCount });
    if (!['AVAILABLE', 'COHORT_AVAILABLE'].includes(golden.status)) diagnostics.push({ code: `GOLDEN_${golden.status}`, count: 1 });
    if (reconciliation.default_status === 'NOT_REFERENCED') diagnostics.push({ code: 'RECONCILIATION_RUN_NOT_REFERENCED', count: 1 });
    for (const code of reconciliation.diagnostic_codes) diagnostics.push({ code, count: 1 });

    return {
      available: true,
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
      nodes: projectedNodes,
      edges: edges.map(edge => {
        const fieldCode = edge.linked_flow_field_code;
        const rec = fieldCode ? reconciliation.values.get(fieldCode) : undefined;
        return {
          edge_id: edge.edge_id,
          flow_field_code: fieldCode,
          flow_value: fieldCode ? actual.get(fieldCode)?.value ?? null : null,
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
