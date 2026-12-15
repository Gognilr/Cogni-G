import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { verifiedCaptureSql } from '../shared/contracts/evidence-rule-scope';
import type Database from 'better-sqlite3';
import { DEFAULT_CHAMPION_CRITERIA } from '../shared/contracts/champion-challenger';
import { isEngineAdmittedOrigin, SHADOW_MIN_DISTINCT_BATCHES, SHADOW_MIN_OBSERVATIONS_PER_TARGET } from './ml-engine-contract';

/** Read-side diagnostic only. This cannot attest an experiment, authorize an actor or promote a model.
 * Supply an already authorized, pinned epoch. No lookup of a "latest" run or old qualification.
 * A later integration must verify migrations, artifacts, frozen governance and D1 independently.
 */
export interface ShadowEpoch {
  processCode: string;
  modelId: number;
  trainingRunId: string;
  datasetSha256: string;
  configId: number;
  configVersion: string;
}
type RecordRow = Record<string, unknown>;
type Gap = 'INSUFFICIENT_LABELS' | 'INSUFFICIENT_BATCHES' | 'INCOMPLETE_INTERVALS' | 'LOW_COVERAGE'
  | 'FAILURE_RATE' | 'OOD_MISSING' | 'OOD_RATE' | 'AMBIGUOUS_OBSERVATION' | 'INVALID_INTERVAL'
  | 'BATCH_OR_SOURCE_CONFLICT' | 'INVALID_TIME_ORDER' | 'INVALID_VALUE';
export interface TargetAudit {
  field: string;
  attempts: number; failed: number; measured: number; batches: number;
  excludedSource: number; excludedCapture: number; pending: number;
  intervals: number; covered: number; oodJudged: number; oodFlagged: number;
  failureRate: number | null; coverage: number | null; oodRate: number | null; gaps: Gap[];
}
export interface ShadowAudit {
  state: 'CAPTURE_SCHEMA_UNAVAILABLE' | 'READ_UNAVAILABLE' | 'EPOCH_MISMATCH' | 'TARGET_MISMATCH'
    | 'THRESHOLDS_UNAVAILABLE' | 'TARGET_GAPS' | 'OBSERVATION_CHECKS_MET';
  targets: TargetAudit[];
}
const text = (x: unknown): x is string => typeof x === 'string' && !!x.trim() && x === x.trim();
const positiveId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
function object(raw: unknown): RecordRow {
  try {
    const obj: unknown = typeof raw === 'string' ? JSON.parse(raw) : null;
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj as RecordRow : {};
  } catch { return {}; }
}
function fields(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || !raw.length || !raw.every(text) || new Set(raw).size !== raw.length) return null;
  return [...raw].sort();
}
function instant(raw: unknown): number {
  // Date-only and zone-less labels do not establish which event came first.
  if (!text(raw)) return Number.NaN;
  const m = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(raw);
  if (!m) return Number.NaN;
  const day = Date.parse(m[1]+'T00:00:00Z');
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0,10) !== m[1]) return Number.NaN;
  return Date.parse(raw);
}
interface Limits { count: number; batches: number; coverage: number; ood: number; }
function targetAudit(field: string, rows: Iterable<RecordRow>, limits: Limits): TargetAudit {
  const seen = new Set<number>(), batches = new Set<string>(), gaps = new Set<Gap>();
  let attempts=0, failed=0, measured=0, intervals=0, covered=0, oodJudged=0, oodFlagged=0;
  let excludedSource=0, excludedCapture=0, pending=0;
  for (const r of rows) {
    if (!isEngineAdmittedOrigin(r.data_origin)) { excludedSource++; continue; }
    if (!positiveId(r.task_id) || seen.has(r.task_id)) { gaps.add('AMBIGUOUS_OBSERVATION'); continue; }
    seen.add(r.task_id);
    if (!text(r.batch_id) || r.batch_id !== r.current_batch || r.confirmed !== 1 || r.task_origin !== r.data_origin) {
      gaps.add('BATCH_OR_SOURCE_CONFLICT'); continue;
    }
    attempts++;
    if (r.predicted_value == null) { failed++; continue; }
    if (!finite(r.predicted_value)) { gaps.add('INVALID_VALUE'); continue; }
    if (r.ood_flag === 0 || r.ood_flag === 1) { oodJudged++; oodFlagged += r.ood_flag; }
    if (r.actual_value == null) { pending++; continue; }
    if (r.actual_capture_method !== 'TASK_MEASUREMENT') { excludedCapture++; continue; }
    if (!finite(r.actual_value)) { gaps.add('INVALID_VALUE'); continue; }
    if (!(instant(r.created_at) < instant(r.observed_at))) { gaps.add('INVALID_TIME_ORDER'); continue; }
    if (r.cell_verified !== 1) { excludedCapture++; continue; }
    measured++; batches.add(r.batch_id);
    if (r.predicted_lower == null && r.predicted_upper == null) continue;
    if (!finite(r.predicted_lower) || !finite(r.predicted_upper) || r.predicted_lower > r.predicted_upper) {
      gaps.add('INVALID_INTERVAL'); continue;
    }
    intervals++;
    if (r.actual_value >= r.predicted_lower && r.actual_value <= r.predicted_upper) covered++;
  }
  const failureRate = attempts ? failed / attempts : null;
  const coverage = intervals ? covered / intervals : null;
  const oodRate = oodJudged ? oodFlagged / oodJudged : null;
  if (measured < limits.count) gaps.add('INSUFFICIENT_LABELS');
  if (batches.size < limits.batches) gaps.add('INSUFFICIENT_BATCHES');
  if (intervals !== measured) gaps.add('INCOMPLETE_INTERVALS');
  if (coverage !== null && coverage < limits.coverage) gaps.add('LOW_COVERAGE');
  if (failureRate !== null && failureRate > DEFAULT_CHAMPION_CRITERIA.max_shadow_failure_rate) gaps.add('FAILURE_RATE');
  if (!oodJudged || oodJudged !== attempts-failed) gaps.add('OOD_MISSING');
  if (oodRate !== null && oodRate > limits.ood) gaps.add('OOD_RATE');
  return { field, attempts, failed, measured, batches:batches.size, excludedSource, excludedCapture, pending,
    intervals, covered, oodJudged, oodFlagged, failureRate, coverage, oodRate, gaps:[...gaps] };
}

export function readShadowEvidenceAudit(db: Database.Database, epoch: ShadowEpoch): ShadowAudit {
  const blank = (state:ShadowAudit['state']): ShadowAudit => ({state,targets:[]});
  try {
    return db.transaction((): ShadowAudit => {
      const cols = db.prepare('PRAGMA table_info(prediction_observations)').all() as RecordRow[];
      if (!cols.some(c => c.name === 'actual_capture_method')) return blank('CAPTURE_SCHEMA_UNAVAILABLE');
      if (!epoch || !text(epoch.processCode) || !positiveId(epoch.modelId) || !positiveId(epoch.configId)
        || !text(epoch.trainingRunId) || !text(epoch.configVersion) || !text(epoch.datasetSha256)
        || !/^[a-f0-9]{64}$/i.test(epoch.datasetSha256)) return blank('EPOCH_MISMATCH');
      const pinned = db.prepare(`SELECT c.id,c.config_version,c.thresholds_json,r.training_config_json
        FROM ml_model_registry m
        JOIN model_training_runs r ON r.id=m.training_run_evidence_id AND r.process_code=m.process_code
          AND r.dataset_sha256=m.dataset_sha256 AND r.training_run_id=m.training_run_id
        JOIN ml_readiness_configuration c ON c.model_registry_id=m.id AND c.process_code=m.process_code
          AND c.model_schema_version=m.model_version AND c.capability='model_qualification' AND c.active=1
        WHERE m.id=? AND m.process_code=? AND m.training_run_id=? AND m.dataset_sha256=?
          AND m.status IN ('candidate','validated','approved','active') AND r.lineage_status='active'
          AND r.status='validated' LIMIT 2`).all(epoch.modelId,epoch.processCode,epoch.trainingRunId,epoch.datasetSha256) as RecordRow[];
      if (pinned.length !== 1 || pinned[0].id !== epoch.configId || pinned[0].config_version !== epoch.configVersion) {
        return blank('EPOCH_MISMATCH');
      }
      const frozen = object(pinned[0].thresholds_json);
      const targets = fields(frozen.target_fields);
      const trained = fields(object(pinned[0].training_config_json).target_field_codes);
      if (!targets || !trained || trained.length !== targets.length || targets.some((v,i)=>trained[i]!==v)) return blank('TARGET_MISMATCH');
      const { min_verified_labels_per_target:n, min_independent_batches:b, min_interval_coverage:c, max_ood_rate:o } = frozen;
      if (!positiveId(n) || !positiveId(b) || !finite(c) || c <= 0 || c > 1 || !finite(o) || o < 0 || o > 1) {
        return blank('THRESHOLDS_UNAVAILABLE');
      }
      const limits = {count: Math.max(n,SHADOW_MIN_OBSERVATIONS_PER_TARGET),batches:Math.max(b,SHADOW_MIN_DISTINCT_BATCHES),
        coverage:c,ood:o};
      const read = db.prepare(`SELECT o.task_id,o.batch_id,o.data_origin,o.predicted_value,o.predicted_lower,o.predicted_upper,
          o.actual_value,o.actual_capture_method,${verifiedCaptureSql()} AS cell_verified,o.created_at,o.observed_at,o.ood_flag,t.production_batch_id AS current_batch,
          t.data_origin AS task_origin,CASE WHEN b.status='confirmed' AND t.process_code=b.process_code THEN 1 ELSE 0 END AS confirmed
        FROM prediction_observations o LEFT JOIN analysis_tasks t ON t.id=o.task_id
        LEFT JOIN production_batches b ON b.id=o.batch_id AND b.process_code=?
        WHERE o.model_registry_id=? AND o.purpose='SHADOW' AND o.target_field_code=?`);
      const result = targets.map(field=>targetAudit(field,read.iterate(epoch.processCode,epoch.modelId,field) as Iterable<RecordRow>,limits));
      return {state:result.some(r=>r.gaps.length>0)?'TARGET_GAPS':'OBSERVATION_CHECKS_MET',targets:result};
    })();
  } catch { return blank('READ_UNAVAILABLE'); }
}

/**
 * R54 只冻结资格评估实际使用的台账；不把独立凭证、备忘或尚未核实的值
 * 填入 prediction_observations。引擎必须重现当时的逐目标整份影子账；
 * 人工评估只重放截止评估时刻已核实的 ANALYSIS 行，后来新收实绩不倒灌。
 * 用有序、分行摘要防同总数替换；表内业务值不进审计。
 */
export function qualificationLedgerDigest(
  db: Database.Database, epoch: ShadowEpoch, cutoff: string, targets: string[],
  engine: boolean, verifiedLabels: Record<string, number>,
): string {
  if (!db.inTransaction || !Number.isFinite(instant(cutoff)) || !fields(targets)) throw new Error('R54_LEDGER_SCOPE');
  const purpose = engine ? 'SHADOW' : 'ANALYSIS';
  const rows = db.prepare(`SELECT o.id,o.task_id,o.batch_id,o.target_field_code,o.purpose,o.data_origin,o.ood_flag,
      o.created_at,o.predicted_value,o.predicted_lower,o.predicted_upper,o.actual_capture_method,
      o.observed_at,o.actual_value,o.actual_unit,o.actual_lineage_id,${verifiedCaptureSql('snapshot')} AS verified,
      l.version,l.entity_id,l.source_file_sha256,l.source_declared_by,l.verified_by,l.verified_at,l.verification_status
    FROM prediction_observations o LEFT JOIN data_lineage_records l ON l.id=o.actual_lineage_id
    WHERE o.model_registry_id=? AND o.purpose=? AND o.target_field_code=?
    ORDER BY o.id`);
  let digest = semanticSha256Hex('r54.ledger.v1',{epoch,cutoff,purpose});
  for (const field of [...targets].sort()) {
    const measured = new Set<number>();
    for (const row of rows.iterate(cutoff,epoch.modelId,purpose,field) as Iterable<RecordRow>) {
      if (!isEngineAdmittedOrigin(row.data_origin) || (!engine && row.verified !== 1)) continue;
      if (!text(row.id) || !positiveId(row.task_id) || !(instant(row.created_at) <= instant(cutoff))) {
        throw new Error('R54_LEDGER_UNBOUND');
      }
      if (row.verified === 1) {
        if (!text(row.actual_lineage_id) || !positiveId(row.version) || !text(row.verified_by) ||
            !text(row.source_declared_by) || row.source_declared_by === row.verified_by ||
            !(instant(row.created_at) < instant(row.observed_at) && instant(row.observed_at) <= instant(row.verified_at)
              && instant(row.verified_at) <= instant(cutoff))) throw new Error('R54_LEDGER_UNVERIFIED');
        measured.add(row.task_id);
      }
      digest = semanticSha256Hex('r54.ledger.row.v1',{digest,row});
    }
    if (!measured.size || verifiedLabels[field] !== measured.size) throw new Error('R54_LEDGER_MISMATCH');
  }
  return digest;
}
