import crypto from 'crypto';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  CAPABILITY_GATE_CONTRACT_VERSION,
  CAPABILITY_GATE_DEFINITIONS,
  productionDimensionsOf,
  CapabilityKey,
  CapabilityMetric,
} from './capability-gate-contract';
import { deriveDagEvidenceSummary } from './derived-metric-service';
import { resolveProductionEligibleModel } from './ml-model-eligibility';
import { createProcessHistorianReader } from './authorized-historian-reader';

export interface MlReadinessRequest {
  process_code: string;
  capability: CapabilityKey;
  model_registry_id?: number;
}

export interface MlReadinessThresholds {
  version: string;
  process_code: string;
  capability: CapabilityKey;
  model_registry_id?: number | null;
  model_schema_version?: string | null;
  min_effective_samples: number;
  min_independent_batches: number;
  min_time_span_days: number;
  min_raw_material_domains: number;
  min_operating_domains: number;
  min_verified_labels_per_target: number;
  target_fields: string[];
  max_ood_rate: number;
}

export interface MlReadinessAction {
  code: string;
  page: string;
  label: string;
}

export interface MlReadinessResult {
  process_code: string;
  capability: CapabilityKey;
  model_registry_id: number | null;
  contract_version: typeof CAPABILITY_GATE_CONTRACT_VERSION;
  runnable: boolean;
  production_ready: boolean;
  effective_sample_count: number;
  independent_batch_count: number;
  verified_labels_by_target: Record<string, number>;
  time_span_days: number;
  raw_material_domain_count: number;
  operating_domain_count: number;
  quality_blockers: Array<{ code: string; count: number }>;
  evidence_snapshot_id: string | null;
  next_actions: MlReadinessAction[];
}

export type MlColdStartState = 'zero_data' | 'accumulating' | 'onboarded' | 'unavailable';

export interface MlProductionColdStartStatus {
  state: MlColdStartState;
  paired_sample_count: number | null;
  paired_batch_count: number | null;
  minimum_sample_count: number | null;
  minimum_batch_count: number | null;
  minimum_interval_coverage: number | null;
  thresholds_frozen: boolean;
  eligibility_reason_code: string | null;
}

interface EvidenceRow {
  batch_id: string;
  evidence_key: string;
  evidence_at: string | null;
}

interface GatheredEvidence {
  metric_count: number;
  evidence_rows: EvidenceRow[];
  independent_batch_count?: number;
  time_span_days?: number;
  verified_labels_by_target: Record<string, number>;
  raw_material_domain_count: number;
  operating_domain_count: number;
  blocker_counts: Map<string, number>;
  observed_ood_rate: number | null;
  evidence_facts: Record<string, unknown>;
}

const ADMITTED_GRADES = new Set(['A', 'B']);
const CAPABILITY_KEYS = new Set(CAPABILITY_GATE_DEFINITIONS.map(item => item.key));

function tableExists(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function columns(db: Database.Database, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name));
}

function positiveInteger(value: unknown): number | null {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function finiteNonnegative(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function productionPairedTrainingCounts(db: Database.Database, processCode: string): { samples: number; batches: number } | null {
  const poolColumns = columns(db, 'ml_pool_samples');
  const batchColumns = columns(db, 'production_batches');
  if (!['sample_id', 'process_code', 'production_batch_id', 'window_id', 'label_identity', 'lineage_status', 'data_origin'].every(name => poolColumns.has(name))
    || !['id', 'process_code', 'status', 'data_quality_grade'].every(name => batchColumns.has(name))) return null;
  const row = db.prepare(`SELECT COUNT(DISTINCT p.sample_id) AS samples,
      COUNT(DISTINCT p.production_batch_id) AS batches
    FROM ml_pool_samples p
    JOIN production_batches b ON b.id=p.production_batch_id AND b.process_code=p.process_code
    WHERE p.process_code=? AND p.lineage_status='active'
      AND p.production_batch_id IS NOT NULL AND p.window_id IS NOT NULL
      AND p.label_identity IS NOT NULL AND trim(p.label_identity)<>''
      AND p.data_origin IN ('IMPORTED','REAL_PRODUCTION')
      AND b.status='confirmed' AND b.data_quality_grade IN ('A','B')`)
    .get(processCode) as { samples?: number; batches?: number } | undefined;
  if (!row || !Number.isSafeInteger(Number(row.samples)) || !Number.isSafeInteger(Number(row.batches))) return null;
  return { samples: Number(row.samples), batches: Number(row.batches) };
}

function coldStartThresholds(db: Database.Database, processCode: string, modelId: number | null): {
  minimumSamples: number | null; minimumBatches: number | null; minimumCoverage: number | null;
} {
  if (!modelId || !tableExists(db, 'ml_readiness_configuration')) {
    return { minimumSamples: null, minimumBatches: null, minimumCoverage: null };
  }
  const row = db.prepare(`SELECT thresholds_json FROM ml_readiness_configuration
    WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
    ORDER BY created_at DESC,id DESC LIMIT 1`).get(processCode, modelId) as { thresholds_json?: string } | undefined;
  const value = parseObject(row?.thresholds_json);
  const minSamples = Number(value?.min_effective_samples);
  const minBatches = Number(value?.min_independent_batches);
  const minCoverage = finiteNonnegative(value?.min_interval_coverage);
  return {
    minimumSamples: Number.isSafeInteger(minSamples) && minSamples > 0 ? minSamples : null,
    minimumBatches: Number.isSafeInteger(minBatches) && minBatches > 0 ? minBatches : null,
    minimumCoverage: minCoverage !== null && minCoverage > 0 && minCoverage <= 1 ? minCoverage : null,
  };
}

export function deriveMlColdStartState(
  pairedSampleCount: number | null,
  productionEligible: boolean,
  eligibilityReasonCode: string | null,
): MlColdStartState {
  if (pairedSampleCount === null || eligibilityReasonCode === 'ML_MODEL_ELIGIBILITY_UNAVAILABLE') return 'unavailable';
  if (productionEligible) return 'onboarded';
  return pairedSampleCount === 0 ? 'zero_data' : 'accumulating';
}

function parseObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function normalizeThresholds(raw: unknown, request: MlReadinessRequest): MlReadinessThresholds | null {
  const value = parseObject(raw);
  if (!value) return null;
  const targetFields = Array.isArray(value.target_fields)
    ? Array.from(new Set(value.target_fields.map(String).map(v => v.trim()).filter(Boolean)))
    : [];
  const modelId = value.model_registry_id == null ? null : positiveInteger(value.model_registry_id);
  const normalized: MlReadinessThresholds = {
    version: typeof value.version === 'string' ? value.version.trim() : '',
    process_code: typeof value.process_code === 'string' ? value.process_code.trim() : '',
    capability: value.capability as CapabilityKey,
    model_registry_id: modelId,
    model_schema_version: typeof value.model_schema_version === 'string' ? value.model_schema_version.trim() : null,
    min_effective_samples: positiveInteger(value.min_effective_samples) || 0,
    min_independent_batches: positiveInteger(value.min_independent_batches) || 0,
    min_time_span_days: positiveInteger(value.min_time_span_days) || 0,
    min_raw_material_domains: positiveInteger(value.min_raw_material_domains) || 0,
    min_operating_domains: positiveInteger(value.min_operating_domains) || 0,
    min_verified_labels_per_target: positiveInteger(value.min_verified_labels_per_target) || 0,
    target_fields: targetFields,
    max_ood_rate: finiteNonnegative(value.max_ood_rate) ?? -1,
  };
  if (!normalized.version || normalized.process_code !== request.process_code || normalized.capability !== request.capability) return null;
  if (request.model_registry_id != null && normalized.model_registry_id !== request.model_registry_id) return null;
  // 所有能力共有的五维：缺一即 fail-closed。
  if (!normalized.model_schema_version
    || normalized.min_effective_samples <= 0
    || normalized.min_independent_batches <= 0
    || normalized.min_time_span_days <= 0
    || normalized.min_raw_material_domains <= 0
    || normalized.min_operating_domains <= 0) return null;
  // V6.7 J69：逐目标标签与 OOD 两维**按能力声明**要求，而不是一律强求。
  // 以前一律强求 ⇒ 冻结入口只能服务 model_qualification，另外 7 项永远配不出合法门槛。
  // ⚠ 这不是放宽：声明要这一维的能力，判定一字未改；不要这一维的能力，
  //   其阈值必须**缺省或为空**，写了半个值一样 fail-closed（下面显式拒绝）。
  const dimensions = productionDimensionsOf(request.capability);
  if (!dimensions) return null;
  if (dimensions.perTargetLabels) {
    if (normalized.min_verified_labels_per_target <= 0 || normalized.target_fields.length === 0) return null;
  } else if (normalized.target_fields.length > 0 || normalized.min_verified_labels_per_target > 0) {
    return null; // 不要这一维却写了值：契约与配置不一致，宁可 fail-closed
  }
  if (dimensions.oodRate) {
    if (normalized.max_ood_rate < 0 || normalized.max_ood_rate > 1) return null;
  } else if (normalized.max_ood_rate >= 0) {
    return null; // 同上：不要 OOD 维却冻了 OOD 上限
  }
  return normalized;
}

/**
 * 读取既有模型资格记录中由后续正式准入链冻结的能力配置。
 * M3 不接受 IPC 传入的阈值，也不制造全工艺统一常量；缺配置时必须保持 production_ready=false。
 */
function loadThresholds(db: Database.Database, request: MlReadinessRequest): MlReadinessThresholds | null {
  if (!request.model_registry_id || !tableExists(db, 'ml_readiness_configuration')) return null;
  // V6.5 S8：配置表是唯一冻结来源。即使旧 qualification JSON 仍然带有同名
  // 段，删除/停用此表记录也必须让 production_ready fail-closed，不能回退旧快照。
  const row = db.prepare(`SELECT thresholds_json
    FROM ml_readiness_configuration
    WHERE process_code=? AND model_registry_id=? AND capability=? AND active=1
    ORDER BY created_at DESC,id DESC LIMIT 1`).get(
    request.process_code, request.model_registry_id, request.capability,
  ) as { thresholds_json?: string } | undefined;
  return normalizeThresholds(row?.thresholds_json, request);
}

function addBlocker(blockers: Map<string, number>, code: string, count = 1): void {
  if (count > 0) blockers.set(code, (blockers.get(code) || 0) + count);
}

function getObservedOodRate(db: Database.Database, modelId?: number): number | null {
  if (!modelId || !tableExists(db, 'model_validation_runs')) return null;
  const row = db.prepare(`SELECT metrics_json FROM model_validation_runs
    WHERE model_registry_id=? AND validation_type='OOD'
    ORDER BY executed_at DESC,rowid DESC LIMIT 1`).get(modelId) as { metrics_json?: string } | undefined;
  const metrics = parseObject(row?.metrics_json);
  for (const key of ['observed_ood_rate', 'ood_rate', 'rate']) {
    const value = finiteNonnegative(metrics?.[key]);
    if (value !== null && value <= 1) return value;
  }
  return null;
}

function gatherEvidence(db: Database.Database, request: MlReadinessRequest): GatheredEvidence {
  const blockers = new Map<string, number>();
  const productionCols = columns(db, 'production_batches');
  const requiredBatchCols = ['id', 'process_code', 'status', 'data_quality_grade'];
  if (requiredBatchCols.some(col => !productionCols.has(col))) {
    addBlocker(blockers, 'BATCH_EVIDENCE_UNAVAILABLE');
    return {
      metric_count: 0, evidence_rows: [], verified_labels_by_target: {},
      raw_material_domain_count: 0, operating_domain_count: 0,
      blocker_counts: blockers, observed_ood_rate: null,
      evidence_facts: { missing: 'production_batches' },
    };
  }

  const batches = db.prepare(`SELECT id,data_quality_grade,start_time,end_time
    FROM production_batches WHERE process_code=? AND status='confirmed' ORDER BY id`)
    .all(request.process_code) as Array<{ id: string; data_quality_grade: string | null; start_time: string | null; end_time: string | null }>;
  const admittedBatchIds = new Set<string>();
  for (const batch of batches) {
    const grade = String(batch.data_quality_grade || '').toUpperCase();
    if (ADMITTED_GRADES.has(grade)) admittedBatchIds.add(batch.id);
    else addBlocker(blockers, grade ? `QUALITY_GRADE_${grade}` : 'QUALITY_GRADE_MISSING');
  }
  if (batches.length === 0) addBlocker(blockers, 'CONFIRMED_BATCH_MISSING');

  const evidenceRows: EvidenceRow[] = [];
  const windowRows: Array<{ batch_id: string; steady_state_window_id: number | null; window_start: string; window_end: string; window_type: string }> = [];
  const windowCols = columns(db, 'batch_process_windows');
  if (['batch_id', 'process_code', 'steady_state_window_id', 'window_start', 'window_end', 'window_type'].every(col => windowCols.has(col))
    && tableExists(db, 'steady_state_windows')) {
    windowRows.push(...db.prepare(`SELECT w.batch_id,w.steady_state_window_id,w.window_start,w.window_end,w.window_type
      FROM batch_process_windows w
      JOIN steady_state_windows s ON s.window_id=w.steady_state_window_id AND s.process_code=w.process_code
      WHERE w.process_code=? ORDER BY w.batch_id,w.window_start,w.steady_state_window_id`)
      .all(request.process_code) as typeof windowRows);
  } else {
    addBlocker(blockers, 'STEADY_WINDOW_EVIDENCE_UNAVAILABLE');
  }
  const windowBatches = new Set<string>();
  const operatingDomains = new Set<string>();
  for (const row of windowRows) {
    if (!admittedBatchIds.has(row.batch_id) || row.steady_state_window_id == null || !row.window_start || !row.window_end) continue;
    windowBatches.add(row.batch_id);
    operatingDomains.add(row.window_type || 'UNDECLARED');
    evidenceRows.push({ batch_id: row.batch_id, evidence_key: `window:${row.steady_state_window_id}`, evidence_at: row.window_end });
  }
  addBlocker(blockers, 'STEADY_WINDOW_MISSING', [...admittedBatchIds].filter(id => !windowBatches.has(id)).length);

  const taskCols = columns(db, 'analysis_tasks');
  if (['id', 'process_code', 'production_batch_id', 'task_status'].every(col => taskCols.has(col))) {
    const taskRows = db.prepare(`SELECT id,production_batch_id,task_status,created_at
      FROM analysis_tasks
      WHERE process_code=? AND production_batch_id IS NOT NULL
        AND task_status IN ('feedback_completed','review_completed','archived')
        AND task_type <> 'scale_up_deduction'
      ORDER BY production_batch_id,id`).all(request.process_code) as Array<{
        id: number; production_batch_id: string; task_status: string; created_at: string | null;
      }>;
    const seenTaskBatches = new Set<string>();
    for (const row of taskRows) {
      if (!admittedBatchIds.has(row.production_batch_id) || seenTaskBatches.has(row.production_batch_id)) continue;
      seenTaskBatches.add(row.production_batch_id);
      evidenceRows.push({ batch_id: row.production_batch_id, evidence_key: `closed-task-batch:${row.production_batch_id}`, evidence_at: row.created_at });
    }
  }

  const labelCounts: Record<string, number> = {};
  const labelBatches = new Set<string>();
  const lineageBatches = new Set<string>();
  const lineageCols = columns(db, 'data_lineage_records');
  if (['id', 'batch_id', 'field_code', 'verification_status'].every(col => lineageCols.has(col))) {
    const labels = db.prepare(`SELECT batch_id,field_code,verification_status
      FROM data_lineage_records
      WHERE batch_id IN (SELECT id FROM production_batches WHERE process_code=? AND status='confirmed')
      ORDER BY batch_id,field_code,id`).all(request.process_code) as Array<{
        batch_id: string | null; field_code: string | null; verification_status: string;
      }>;
    const uniqueVerified = new Set<string>();
    for (const row of labels) {
      if (!row.batch_id || !admittedBatchIds.has(row.batch_id)) continue;
      lineageBatches.add(row.batch_id);
      if (!row.field_code || !['VERIFIED', 'APPROVED'].includes(row.verification_status)) continue;
      labelBatches.add(row.batch_id);
      const key = `${row.batch_id}\u0000${row.field_code}`;
      if (uniqueVerified.has(key)) continue;
      uniqueVerified.add(key);
      labelCounts[row.field_code] = (labelCounts[row.field_code] || 0) + 1;
    }
  } else {
    addBlocker(blockers, 'SOURCE_LINEAGE_EVIDENCE_UNAVAILABLE');
  }
  addBlocker(blockers, 'SOURCE_LINEAGE_MISSING', [...admittedBatchIds].filter(id => !lineageBatches.has(id)).length);
  addBlocker(blockers, 'VERIFIED_LABEL_MISSING', [...admittedBatchIds].filter(id => !labelBatches.has(id)).length);

  const materialDomains = new Set<string>();
  const materialLinkCols = columns(db, 'batch_material_links');
  const materialCols = columns(db, 'material_lots');
  if (['batch_id', 'material_lot_id'].every(col => materialLinkCols.has(col))
    && ['id', 'material_code'].every(col => materialCols.has(col))) {
    const materials = db.prepare(`SELECT DISTINCT l.batch_id,m.material_code
      FROM batch_material_links l JOIN material_lots m ON m.id=l.material_lot_id
      JOIN production_batches b ON b.id=l.batch_id
      WHERE b.process_code=? AND b.status='confirmed'`).all(request.process_code) as Array<{ batch_id: string; material_code: string }>;
    for (const row of materials) if (admittedBatchIds.has(row.batch_id) && row.material_code) materialDomains.add(row.material_code);
  }

  const requiresVerifiedLabel = request.capability === 'ml_train' || request.capability === 'model_qualification';
  const eligibleEvidenceRows = evidenceRows.filter(row =>
    lineageBatches.has(row.batch_id) && (!requiresVerifiedLabel || labelBatches.has(row.batch_id)));
  const uniqueEvidence = new Map(eligibleEvidenceRows.map(row => [row.evidence_key, row]));
  const capabilityDefinition = CAPABILITY_GATE_DEFINITIONS.find(item => item.key === request.capability)!;
  let capabilityEvidenceRows = [...uniqueEvidence.values()];
  let independentBatchCount: number | undefined;
  let capabilityTimeSpanDays: number | undefined;
  let capabilityFacts: Record<string, unknown> = {};
  let metricCount = uniqueEvidence.size;
  if (capabilityDefinition.metric === 'structured_causal_events' && tableExists(db, 'recommendations')) {
    const summary = deriveDagEvidenceSummary(db, request.process_code);
    metricCount = summary.effective_event_count;
    independentBatchCount = summary.independent_batch_count;
    capabilityTimeSpanDays = summary.time_span_days;
    capabilityFacts = { dag_evidence: summary };
  } else if (capabilityDefinition.metric === 'closed_loop_prediction_events' && tableExists(db, 'prediction_observations')) {
    // V6.8 S3-c（v110）：影子预测不是闭环事件（候选模型没有被分析用到），只数分析台账；老库没有 purpose 列时口径不变。
    const analysisOnly = columns(db, 'prediction_observations').has('purpose') ? " AND p.purpose='ANALYSIS'" : '';
    const rows = db.prepare(`SELECT p.id,p.batch_id,p.target_field_code,p.observed_at,p.created_at
      FROM prediction_observations p
      JOIN production_batches b ON b.id=p.batch_id
      WHERE b.process_code=? AND p.predicted_lower IS NOT NULL AND p.predicted_upper IS NOT NULL
        AND p.actual_value IS NOT NULL AND b.status='confirmed'
        AND b.data_quality_grade IN ('A','B')${analysisOnly}
      ORDER BY COALESCE(p.observed_at,p.created_at) DESC,p.id DESC`)
      .all(request.process_code) as Array<{
        id: string; batch_id: string; target_field_code: string;
        observed_at: string | null; created_at: string | null;
      }>;
    const seen = new Set<string>();
    capabilityEvidenceRows = [];
    for (const row of rows) {
      const eventAt = row.observed_at || row.created_at;
      const key = `${row.batch_id}\u0000${row.target_field_code}\u0000${eventAt || row.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      capabilityEvidenceRows.push({
        batch_id: row.batch_id,
        evidence_key: `prediction:${key}`,
        evidence_at: eventAt,
      });
    }
    metricCount = capabilityEvidenceRows.length;
    capabilityFacts = {
      prediction_evidence_keys: capabilityEvidenceRows.map(row => row.evidence_key),
    };
  } else if (capabilityDefinition.metric === 'a_class_feedback_facts' && tableExists(db, 'execution_feedbacks')) {
    const rows = db.prepare(`SELECT t.production_batch_id AS batch_id,
        MAX(COALESCE(f.feedback_time,f.created_at,t.updated_at,t.created_at)) AS event_at
      FROM execution_feedbacks f
      JOIN analysis_tasks t ON t.id=f.task_id
      JOIN production_batches b ON b.id=t.production_batch_id
      WHERE t.process_code=? AND f.sample_class='A'
        AND t.task_type <> 'scale_up_deduction'
        AND b.status='confirmed' AND b.data_quality_grade IN ('A','B')
      GROUP BY t.production_batch_id
      ORDER BY event_at DESC`).all(request.process_code) as Array<{ batch_id: string; event_at: string | null }>;
    capabilityEvidenceRows = rows.map(row => ({
      batch_id: row.batch_id,
      evidence_key: `a-feedback-batch:${row.batch_id}`,
      evidence_at: row.event_at,
    }));
    metricCount = capabilityEvidenceRows.length;
    capabilityFacts = {
      a_feedback_batch_ids: capabilityEvidenceRows.map(row => row.batch_id),
    };
  } else if (capabilityDefinition.metric === 'immutable_readiness_snapshots' && request.model_registry_id && tableExists(db, 'model_qualifications')) {
    metricCount = Number((db.prepare(`SELECT COUNT(*) AS n FROM model_qualifications
      WHERE model_registry_id=?`).get(request.model_registry_id) as { n: number }).n || 0);
  } else if (capabilityDefinition.metric === 'ordered_sequence_points') {
    type ParsedSequenceWindow = { start: string; end: string; startMs: number; endMs: number };
    const eligibleWindows: Array<ParsedSequenceWindow | null> = windowRows
      .filter(row => admittedBatchIds.has(row.batch_id) && row.steady_state_window_id != null)
      .map(row => {
        const startMs = Date.parse(row.window_start);
        const endMs = Date.parse(row.window_end);
        return Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= endMs
          ? { start: row.window_start, end: row.window_end, startMs, endMs }
          : null;
      });
    if (eligibleWindows.some(window => window === null)) addBlocker(blockers, 'SEQUENCE_WINDOW_INVALID');
    const orderedWindows = eligibleWindows.filter((window): window is ParsedSequenceWindow => window !== null)
      .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
    // Merge overlapping confirmed production windows first, so a canonical key in two
    // windows is read once without retaining millions of point identities in memory.
    const ranges: Array<{ start: string; end: string; endMs: number }> = [];
    for (const window of orderedWindows) {
      const last = ranges[ranges.length - 1];
      if (last && window.startMs <= last.endMs) {
        if (window.endMs > last.endMs) { last.end = window.end; last.endMs = window.endMs; }
      } else {
        ranges.push({ start: window.start, end: window.end, endMs: window.endMs });
      }
    }
    const reader = createProcessHistorianReader(db, { processCode: request.process_code, purpose: 'training' });
    metricCount = 0;
    let lastCanonicalIdentity: string | null = null;
    for (const range of ranges) {
      let cursor: string | undefined;
      do {
        const page = reader.readProcessWindow({ start: range.start, end: range.end, pageSize: 2000, ...(cursor ? { cursor } : {}) });
        // Stable field/time ordering allows bounded adjacent de-duplication by the
        // canonical source set; projection sample IDs are not point identity.
        for (const point of page.points) {
          const identity = JSON.stringify([
            point.fieldCode,
            point.sampledAt,
            point.sources.map(source => source.receiptId).sort((left, right) => left - right),
          ]);
          if (identity !== lastCanonicalIdentity) metricCount += 1;
          lastCanonicalIdentity = identity;
        }
        if (page.hasMore && (!page.nextCursor || page.nextCursor === cursor)) {
          throw new Error('训练序列读取分页游标无效');
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }
  } else if (capabilityDefinition.metric === 'deduplicated_window_rows') {
    metricCount = new Set(windowRows
      .filter(row => admittedBatchIds.has(row.batch_id) && row.steady_state_window_id != null)
      .map(row => row.steady_state_window_id)).size;
  }

  return {
    metric_count: metricCount,
    evidence_rows: capabilityEvidenceRows,
    independent_batch_count: independentBatchCount,
    time_span_days: capabilityTimeSpanDays,
    verified_labels_by_target: Object.fromEntries(Object.entries(labelCounts).sort(([a], [b]) => a.localeCompare(b))),
    raw_material_domain_count: materialDomains.size,
    operating_domain_count: operatingDomains.size,
    blocker_counts: blockers,
    observed_ood_rate: getObservedOodRate(db, request.model_registry_id),
    evidence_facts: {
      confirmed_batch_ids: batches.map(row => row.id),
      admitted_batch_ids: [...admittedBatchIds].sort(),
      evidence_keys: [...uniqueEvidence.keys()].sort(),
      verified_labels_by_target: labelCounts,
      raw_material_domains: [...materialDomains].sort(),
      operating_domains: [...operatingDomains].sort(),
      capability: capabilityFacts,
    },
  };
}

function spanDays(rows: EvidenceRow[]): number {
  const times = rows
    .map(row => row.evidence_at ? Date.parse(row.evidence_at) : NaN)
    .filter(Number.isFinite);
  if (times.length < 2) return 0;
  return Math.max(0, (Math.max(...times) - Math.min(...times)) / 86_400_000);
}

function nextAction(code: string, page: string, label: string): MlReadinessAction {
  return { code, page, label };
}

export function evaluateMlReadiness(
  request: MlReadinessRequest,
  gathered: GatheredEvidence,
  thresholds: MlReadinessThresholds | null,
): MlReadinessResult {
  const definition = CAPABILITY_GATE_DEFINITIONS.find(item => item.key === request.capability)!;
  const evidenceRows = gathered.evidence_rows;
  const independentBatchCount = gathered.independent_batch_count
    ?? new Set(evidenceRows.map(row => row.batch_id)).size;
  const timeSpanDays = gathered.time_span_days ?? spanDays(evidenceRows);
  const runnable = gathered.metric_count >= (definition.runnableMinimum ?? Number.POSITIVE_INFINITY);
  const blockers = new Map(gathered.blocker_counts);
  const actions: MlReadinessAction[] = [];

  if (!runnable) actions.push(nextAction('REACH_RUNNABLE_MINIMUM', definition.gotoPage, definition.nextAction));
  let productionReady = false;
  if (!thresholds) {
    // V6.7 J63 曾在这里分出过 `PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE`——因为当时
    // 8 项里只有 model_qualification 有冻结入口，把另外 7 项报成"管理员还没配"
    // 等于把用户指向一个不存在的按钮。**J69 已经给 8 项全部接上入口**，
    // 那条分支随之成为死码，故删除：现在"缺门槛"只有一种含义——**还没冻**。
    // ⚠ 若将来又出现"契约要求配、产品没地方配"的能力，正确做法是补入口，
    //   不是把这条分型加回来当遮羞布。`TC67-J69-CAPABILITY-FREEZE-COVERAGE` 看着这件事。
    addBlocker(blockers, 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING');
    actions.push(nextAction('CONFIGURE_PRODUCTION_THRESHOLD', definition.gotoPage,
      `在「模型治理 → 预声明门槛」里冻结「${definition.label}」的生产证据门`));
  } else {
    let gateFailed = false;
    const check = (ok: boolean, code: string, label: string): void => {
      if (!ok) {
        gateFailed = true;
        addBlocker(blockers, code);
        actions.push(nextAction(code, definition.gotoPage, label));
      }
    };
    check(gathered.metric_count >= thresholds.min_effective_samples, 'EFFECTIVE_SAMPLE_COUNT_INSUFFICIENT', '补齐质量准入、去重和对齐后的有效样本');
    check(independentBatchCount >= thresholds.min_independent_batches, 'INDEPENDENT_BATCH_COUNT_INSUFFICIENT', '补齐独立生产批次');
    check(timeSpanDays >= thresholds.min_time_span_days, 'TIME_SPAN_INSUFFICIENT', '延长生产证据时间覆盖');
    check(gathered.raw_material_domain_count >= thresholds.min_raw_material_domains, 'RAW_MATERIAL_DOMAIN_INSUFFICIENT', '补齐原料域覆盖');
    check(gathered.operating_domain_count >= thresholds.min_operating_domains, 'OPERATING_DOMAIN_INSUFFICIENT', '补齐工况域覆盖');
    for (const target of thresholds.target_fields) {
      check((gathered.verified_labels_by_target[target] || 0) >= thresholds.min_verified_labels_per_target,
        'VERIFIED_LABEL_COUNT_INSUFFICIENT', `补齐目标 ${target} 的已核验标签`);
    }
    // V6.7 J69：OOD 只对声明了这一维的能力校验。对 dag / corpus_export 之流，
    // "模型 OOD 率"没有语义，强求它只会把它们永久钉在 OOD_EVIDENCE_MISSING 上。
    const oodRequired = productionDimensionsOf(request.capability)?.oodRate === true;
    if (oodRequired) {
      if (gathered.observed_ood_rate === null) {
        gateFailed = true;
        addBlocker(blockers, 'OOD_EVIDENCE_MISSING');
        actions.push(nextAction('OOD_EVIDENCE_MISSING', 'page-ml-monitor', '执行并冻结 OOD 验证'));
      } else {
        check(gathered.observed_ood_rate <= thresholds.max_ood_rate, 'OOD_RATE_EXCEEDED', '扩充域覆盖或重新训练以降低 OOD');
      }
    }
    productionReady = runnable && !gateFailed;
  }

  const evidenceSnapshotId = gathered.metric_count > 0 || evidenceRows.length || Object.keys(gathered.verified_labels_by_target).length
    // 裸摘要：承载形状是 `m3:<hex>`，前缀已由 `m3:` 承担命名空间，再套一层引用串只会让
    // 这个 ID 变成 `m3:semantic-sha256:v1:...`，对既有解析方毫无意义。
    ? `m3:${semanticSha256Hex('ml.readiness-evidence-snapshot', {
      contract: CAPABILITY_GATE_CONTRACT_VERSION,
      process_code: request.process_code,
      capability: request.capability,
      model_registry_id: request.model_registry_id || null,
      evidence: gathered.evidence_facts,
    })}`
    : null;

  return {
    process_code: request.process_code,
    capability: request.capability,
    model_registry_id: request.model_registry_id || null,
    contract_version: CAPABILITY_GATE_CONTRACT_VERSION,
    runnable,
    production_ready: productionReady,
    effective_sample_count: gathered.metric_count,
    independent_batch_count: independentBatchCount,
    verified_labels_by_target: gathered.verified_labels_by_target,
    time_span_days: Number(timeSpanDays.toFixed(3)),
    raw_material_domain_count: gathered.raw_material_domain_count,
    operating_domain_count: gathered.operating_domain_count,
    quality_blockers: [...blockers.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => a.code.localeCompare(b.code)),
    evidence_snapshot_id: evidenceSnapshotId,
    next_actions: actions.filter((action, index, all) => all.findIndex(item => item.code === action.code && item.label === action.label) === index),
  };
}

export class MlReadinessService {
  get(raw: MlReadinessRequest, db: Database.Database = getDatabase()): MlReadinessResult {
    const processCode = typeof raw?.process_code === 'string' ? raw.process_code.trim() : '';
    if (!processCode || processCode.length > 128) throw new Error('process_code 不合法');
    if (!CAPABILITY_KEYS.has(raw?.capability)) throw new Error('capability 不合法');
    const modelId = raw.model_registry_id == null ? undefined : positiveInteger(raw.model_registry_id);
    if (raw.model_registry_id != null && !modelId) throw new Error('model_registry_id 必须是正整数');
    const request: MlReadinessRequest = { process_code: processCode, capability: raw.capability, model_registry_id: modelId || undefined };
    return evaluateMlReadiness(request, gatherEvidence(db, request), loadThresholds(db, request));
  }

  getAll(processCode: string, modelRegistryId?: number, db: Database.Database = getDatabase()): MlReadinessResult[] {
    return CAPABILITY_GATE_DEFINITIONS.map(definition => this.get({
      process_code: processCode,
      capability: definition.key,
      model_registry_id: modelRegistryId,
    }, db));
  }

  /** Real production paired samples plus the frozen D1 sample/batch thresholds and live promotion predicate. */
  getProductionColdStartStatus(processCodeRaw: unknown, db: Database.Database = getDatabase()): MlProductionColdStartStatus {
    const processCode = typeof processCodeRaw === 'string' ? processCodeRaw.trim() : '';
    if (!processCode || processCode.length > 128) throw new Error('process_code 不合法');
    const counts = productionPairedTrainingCounts(db, processCode);
    const active = db.prepare(`SELECT id FROM ml_model_registry
      WHERE process_code=? AND status='active' ORDER BY id DESC LIMIT 1`).get(processCode) as { id: number } | undefined;
    const eligibility = resolveProductionEligibleModel(processCode);
    const frozen = coldStartThresholds(db, processCode, active?.id ?? null);
    const thresholdsFrozen = frozen.minimumSamples !== null && frozen.minimumBatches !== null && frozen.minimumCoverage !== null;
    return {
      state: deriveMlColdStartState(counts?.samples ?? null, eligibility.eligible,
        eligibility.eligible ? null : eligibility.reasonCode),
      paired_sample_count: counts?.samples ?? null,
      paired_batch_count: counts?.batches ?? null,
      minimum_sample_count: frozen.minimumSamples,
      minimum_batch_count: frozen.minimumBatches,
      minimum_interval_coverage: frozen.minimumCoverage,
      thresholds_frozen: thresholdsFrozen,
      eligibility_reason_code: eligibility.eligible ? null : eligibility.reasonCode,
    };
  }
}

export const mlReadinessService = new MlReadinessService();
