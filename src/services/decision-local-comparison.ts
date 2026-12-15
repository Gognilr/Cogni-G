import { getDatabase } from '../main/database';
import { processRepository } from '../repositories/process-repository';
import { ActionTargetType } from '../shared/enums';
import type { Recommendation } from '../shared/types';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { computeTaskInputSha256 } from './analysis-enrichment-service';
import { computeGraphRevisionContent, computeFieldSemanticSetContent,
  computeUnitSetContent, computeConstraintSetContent } from './artifact-version-service';
import { qualifiedLocalModel } from './ml-model-eligibility';
import { mlBridgeService } from './ml-bridge-service';
import { readPinnedProductionEvidence } from './pinned-production-evidence';
import { ruleEngineService } from './rule-engine-service';
import { isProductionMode } from './runtime-mode-service';
import { taskContextBuilder } from './task-context-builder';
import { applyNestedOverrides } from './whatif-predict-service';

export const FOUR_POINT_VERSION = 'decision-local-four.v1';
export type Proposal = Omit<Recommendation, 'id' | 'created_at' | 'updated_at'> & {
  block_reason?:string|null; physics_check_passed?:number|null;
};
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
function requireFact(ok: unknown): asserts ok {
  if (!ok) throw new Error('LOCAL_COMPARISON_UNVERIFIED');
}
function unique<T>(rows: T[]): T { requireFact(rows.length === 1); return rows[0]; }
function codes(raw: unknown): string[] {
  requireFact(Array.isArray(raw) && raw.length > 0 && raw.every(v => typeof v === 'string' && v.trim() === v && v));
  requireFact(raw.length === new Set(raw).size);
  return raw;
}

// Never use model names or the most recent task prediction as an eligibility signal.
export function currentComparisonScope(taskId: number) {
  const db = getDatabase();
  const task = db.prepare('SELECT process_code,production_batch_id,is_archived FROM analysis_tasks WHERE id=?')
    .get(taskId) as {process_code:string;production_batch_id:string;is_archived:number}|undefined;
  if (!task?.process_code || task.is_archived || !task.production_batch_id || !isProductionMode(db)) return null;
  const pc = task.process_code;
  const model = qualifiedLocalModel(pc);
  if (!model || model.status !== 'active' || model.process_code !== pc || !model.training_run_id ||
      !model.model_version || !/^[a-f0-9]{64}$/.test(model.qualificationReceipt) || !model.evidence_sha256 || !model.dataset_sha256) return null;
  const head = unique(db.prepare(`SELECT s.id,s.snapshot_sha256,s.artifact_uid,a.status,a.content_sha256 FROM production_evidence_snapshots s
    JOIN production_batches b ON b.id=s.batch_id AND b.process_code=s.process_code AND b.status='confirmed'
    LEFT JOIN artifact_versions a ON a.artifact_uid=s.artifact_uid AND a.kind='EVIDENCE_SNAPSHOT'
    WHERE s.task_id=? AND s.process_code=? AND s.batch_id=? AND s.snapshot_contract_version=2
      AND s.recommendation_id IS NULL AND s.superseded_by_snapshot_id IS NULL`)
    .all(taskId, pc, task.production_batch_id) as {id:string;snapshot_sha256:string;artifact_uid:string;status:string;content_sha256:string}[]);
  requireFact(head.status === 'ACTIVE' && head.content_sha256 === head.snapshot_sha256);
  const pin = readPinnedProductionEvidence(db,taskId,head.id,head.snapshot_sha256);
  const f = pin.frozen;
  requireFact(head.artifact_uid && !pin.invalidated_at && !pin.invalidation_reason && pin.current_status === 'VALID' && pin.frozen_gate?.scope === 'BATCH_INPUT' &&
    ['QUALIFIED','CONDITIONAL','EXPERIMENTAL'].includes(pin.frozen_status) && f.process_code === pc &&
    f.production_batch_id === task.production_batch_id && f.recommendation_id === null);
  const anchors = f.anchors;
  requireFact(anchors.graph.sha256 === contentSha256(computeGraphRevisionContent(db,pc)) &&
    anchors.field_semantics.sha256 === contentSha256(computeFieldSemanticSetContent(db,pc)) &&
    anchors.units.sha256 === contentSha256(computeUnitSetContent(db)) &&
    anchors.constraints.sha256 === contentSha256(computeConstraintSetContent(db,pc)));
  for (const anchor of Object.values(anchors)) {
    requireFact(db.prepare("SELECT 1 FROM artifact_versions WHERE artifact_uid=? AND status='ACTIVE' AND content_sha256=?")
      .get(anchor.artifact_uid,anchor.sha256));
  }
  const detail = processRepository.getTaskDetail(taskId);
  requireFact(detail && detail.task.process_code === pc && detail.task.production_batch_id === task.production_batch_id);
  const training = db.prepare(`SELECT training_config_json FROM model_training_runs WHERE id=?
    AND training_run_id=? AND process_code=? AND dataset_sha256=? AND lineage_status='active'`)
    .get(model.training_run_evidence_id,model.training_run_id,pc,model.dataset_sha256) as {training_config_json:string}|undefined;
  requireFact(training);
  const config = JSON.parse(training.training_config_json);
  const features = codes(config.feature_field_codes);
  const targets = codes(config.target_field_codes);
  const identity = {
    task_id: taskId, process_code: pc, batch_id: task.production_batch_id,
    input_sha256: computeTaskInputSha256(detail), evidence_id: pin.id, evidence_sha256: pin.sha,
    evidence_uid: head.artifact_uid, graph_sha256: anchors.graph.sha256, model_id: model.id,
    model_version: model.model_version, training_run_id: model.training_run_id,
    model_evidence_sha256: model.evidence_sha256, dataset_sha256: model.dataset_sha256,
    layout_sha256: contentSha256({ features,targets }),
    // Local revocation/renewal invalidates the comparison even if the model name is unchanged.
    // Never export the qualification receipt itself to the UI, a manifest or a provider.
    admission_sha256: contentSha256({ taskId, qualification:model.qualificationReceipt }),
  };
  return { identity, detail, features, targets, facts:f.facts };
}
type Scope = NonNullable<ReturnType<typeof currentComparisonScope>>;
type Metric = { field_code:string; field_name:string; unit:string; precision_abs:number|null };
interface Field extends Metric {
  variable_role:string; safe_range_min:number|null; safe_range_max:number|null; max_step_change:number|null;
}
function field(pc: string, code: string) {
  const meta = unique(getDatabase().prepare(`SELECT field_code,field_name,unit,precision_abs,variable_role,
    safe_range_min,safe_range_max,max_step_change FROM field_dictionary WHERE field_code=? AND process_code=?`)
    .all(code,pc) as Field[]);
  requireFact(meta.unit?.trim() && (meta.precision_abs == null || (finite(meta.precision_abs) && meta.precision_abs > 0)));
  return meta;
}
const metric = (v: Metric): Metric => ({field_code:v.field_code,field_name:v.field_name,unit:v.unit,precision_abs:v.precision_abs});
interface Target extends Metric { predicted_value:number; low:number; high:number; goal:number|null; coverage:number }
export interface ComparisonPoint {
  position:'low'|'mid'|'high'|'current'; value:number; targets:Target[];
  domain:'in_dist'|'near_boundary'; margin:number; rule:'pass'|'warning'|'blocked'|'unchecked';
  comparison:'not_compared'|'dominated'|'frontier'; reliability:'PREDICT'|'DEGRADED';
}
export interface Comparison {
  source:'SYSTEM_PREDICTED'; field:Metric; points:ComparisonPoint[];
}

// A goal must be explicit. Compare components within one target/unit only; never add
// distances or interval widths from different dimensions into an arbitrary score.
export function comparePoints(points: ComparisonPoint[]): ComparisonPoint[] {
  const scores = points.map(p => {
    if (p.domain !== 'in_dist' || p.rule !== 'pass' || p.margin < 0 || p.reliability !== 'PREDICT' || !p.targets.length ||
        p.targets.some(t => !finite(t.goal))) return null;
    const score = [-p.margin, ...p.targets.flatMap(t => [
      Math.max(Math.abs(t.high - t.goal!), Math.abs(t.low - t.goal!)), t.high - t.low,
    ])];
    return score.every(finite) ? score : null;
  });
  const distinct = new Set(points.filter((_,i) => scores[i]).map(p => p.value));
  return points.map((p,i) => {
    const score = scores[i];
    if (!score || distinct.size < 2) return {...p, comparison:'not_compared'};
    const dominated = scores.some(other => other && other.length === score.length &&
      other.every((v,k) => v <= score[k]) && other.some((v,k) => v < score[k]));
    return {...p, comparison:dominated ? 'dominated' : 'frontier'};
  });
}

export async function computeLocalComparison(scope: Scope, proposal: Proposal, guard: () => void): Promise<Comparison> {
  const {identity,detail,features,targets,facts} = scope;
  const {task_id:taskId, process_code:pc} = identity;
  const code = proposal.action_target_code;
  const low = proposal.suggested_range_min, high = proposal.suggested_range_max;
  const current = proposal.current_value_at_proposal;
  requireFact(proposal.action_target_type === ActionTargetType.METRIC && !proposal.completion_truncated &&
    !proposal.block_reason && proposal.physics_check_passed !== 0 && finite(low) && finite(high) &&
    low < high && finite(current) && features.includes(code) && !targets.includes(code));
  const mv = field(pc,code);
  const observed = unique(detail.process_metric_values.filter(v => v.field_code === code));
  const frozen = unique(facts.filter(v => v.field_code === code));
  requireFact(mv.variable_role === 'MV' && proposal.current_value_source_table_at_proposal === 'task_process_metric_values' && proposedUnitMatches() && observed.actual_value === current && frozen.value === current);
  function proposedUnitMatches() {
    return [proposal.unit, proposal.current_value_unit_at_proposal, observed.unit, frozen.unit].every(u => u === mv.unit);
  }
  const limits = getDatabase().prepare('SELECT min_value,max_value,unit FROM industrial_limits WHERE enabled=1 AND param_code=?')
    .all(code) as {min_value:number|null;max_value:number|null;unit:string}[];
  requireFact(limits.every(l => l.unit === mv.unit));
  const lower = Math.max(...[mv.safe_range_min,...limits.map(l => l.min_value)].filter(finite));
  const upper = Math.min(...[mv.safe_range_max,...limits.map(l => l.max_value)].filter(finite));
  requireFact(finite(lower) && finite(upper) && lower < upper && low >= lower && high <= upper &&
    (mv.max_step_change == null || (finite(mv.max_step_change) && Math.max(Math.abs(low-current), Math.abs(high-current)) <= mv.max_step_change)));
  const metadata = targets.map(k => {
    const meta = field(pc,k);
    const product = detail.product_result_values.filter(v => v.field_code === k);
    const goal = product.length === 1 && product[0].unit === meta.unit && finite(product[0].target_value_number)
      ? product[0].target_value_number : null;
    return {...metric(meta),goal};
  });
  const context = JSON.stringify(taskContextBuilder.build(detail));
  async function predict(value: number) {
    guard();
    const modified = JSON.parse(context) as Record<string,unknown>;
    requireFact(applyNestedOverrides(modified,{[code]:value},taskId).length === 0);
    const result = await mlBridgeService.predictEphemeral({task_id:taskId,context_json:modified},
      { processCode:pc, trainingRunId:identity.training_run_id, confirm:guard });
    guard();
    const ood = result.ood_status, reliability = result.uncertainty_decision;
    requireFact(result.served_training_run_id === identity.training_run_id && (ood === 'in_dist' || ood === 'near_boundary') &&
      (reliability === 'PREDICT' || reliability === 'DEGRADED'));
    const raw = JSON.parse(result.prediction_json);
    requireFact(raw.source === 'xgboost' && Array.isArray(raw.predictions) && raw.predictions.length === targets.length);
    // The distance flag cannot override the independent applicability assessment.
    const assessment = raw.applicability_domain;
    requireFact((assessment?.level === 'IN_DOMAIN' || assessment?.level === 'NEAR_BOUNDARY') &&
      (result.applicability_domain == null || result.applicability_domain.level === assessment.level) &&
      (raw.ood_status == null || raw.ood_status === ood) &&
      (raw.uncertainty_decision == null || raw.uncertainty_decision === reliability));
    const domain = assessment.level === 'NEAR_BOUNDARY' || ood === 'near_boundary' ? 'near_boundary' as const : 'in_dist' as const;
    if (domain === 'in_dist') requireFact(assessment.formal_recommendation_allowed === true);
    const predictions: Target[] = metadata.map(meta => {
      const row = unique<any>(raw.predictions.filter((r:{field_code:string}) => r.field_code === meta.field_code));
      const {predicted_value:prediction,conf_lo:lo,conf_hi:hi,interval_calibration:cal} = row;
      requireFact((row.unit == null || row.unit === '' || row.unit === meta.unit) && finite(prediction) &&
        finite(lo) && finite(hi) && lo <= prediction && prediction <= hi && cal?.status === 'available' &&
        cal.calibrated === true && cal.split_mode === 'time_rolling_batch' && finite(cal.empirical_coverage) &&
        cal.empirical_coverage >= 0 && cal.empirical_coverage <= 1);
      return {...meta,predicted_value:prediction,low:lo,high:hi,coverage:cal.empirical_coverage};
    });
    return { targets:predictions, domain, reliability } as const;
  }
  const points: ComparisonPoint[] = [];
  const values = { low, mid:low / 2 + high / 2, high, current };
  for (const position of ['low','mid','high','current'] as const) {
    const value = values[position];
    const measured = await predict(value);
    // Q051: separate execution, same input and version. No submitted goal or cached result.
    requireFact(contentSha256(measured) === contentSha256(await predict(value)));
    const checks = [
      ruleEngineService.checkMLOutput(taskId,{predictions:[{field_code:code,predicted_value:value},
        ...measured.targets.map(t => ({field_code:t.field_code,predicted_value:t.predicted_value}))]},false),
      ruleEngineService.evaluateGlobalConstraints(taskId,false),
    ];
    const margin = Math.min(value-lower,upper-value);
    requireFact(finite(margin));
    const rule = checks.some(c => c.determinate !== true) ? 'unchecked' :
      margin < 0 || checks.some(c => !c.passed || c.violations.some(v => v.violation_level === 'HARD_VIOLATION')) ? 'blocked' :
      checks.some(c => c.violations.some(v => v.violation_level === 'SOFT_WARNING')) ? 'warning' : 'pass';
    points.push({position,value,...measured,margin,rule,comparison:'not_compared'});
  }
  return {source:'SYSTEM_PREDICTED',field:metric(mv),points:comparePoints(points)};
}
