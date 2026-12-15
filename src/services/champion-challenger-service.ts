import { randomUUID } from 'crypto';
import { DATA_ENGINE_USER_ID } from '../main/data-engine-identity';
import { mlReadinessConfigService } from './ml-readiness-config-service';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { modelValidationRunRepository } from '../repositories/model-validation-run-repository';
import { governanceService } from './governance-service';
import {
  CHAMPION_ACTIONS,
  CHAMPION_CHALLENGER_CONTRACT,
  CHAMPION_DECISIONS,
  ChampionAction,
  ChampionChallengerAssessment,
  ChampionChallengerCriteria,
  ChampionDeploymentResult,
  ChampionGateResult,
  ChampionRollbackSignal,
  DEFAULT_CHAMPION_CRITERIA,
  championAssessmentSha256,
  championCriteriaSha256,
} from '../shared/contracts/champion-challenger';
import { ModelRegistryActor, modelRegistryService } from './model-registry-service';
import { datasetSha256 } from './formal-training-run-service';

export class ChampionChallengerError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'ChampionChallengerError';
    this.errorCode = errorCode;
  }
}

interface RegistryRow {
  id: number;
  process_code: string;
  status: string;
  training_run_evidence_id: number;
  created_by_user_id: number | null;
  model_version: string;
}

interface ValidationRow {
  id: string;
  validation_type: string;
  dataset_snapshot_id: string | null;
  metrics_json: string;
  pass: number;
  executed_at: string;
  executed_by_user_id: number | null;
}

interface QualificationRow {
  id: string;
  qualification_status: string;
  evidence_complete: number;
  updated_at: string;
}

const VALIDATION_TYPES = ['TIME_HOLDOUT', 'BATCH_HOLDOUT', 'OOD', 'ENGINEERING_TOLERANCE', 'SHADOW'] as const;
const HARD_BLOCK_REASONS = new Set([
  'NO_ACTIVE_CHAMPION',
  'CANDIDATE_NOT_APPROVED',
  'QUALIFICATION_NOT_QUALIFIED',
  'VALIDATION_EVIDENCE_MISSING',
  'VALIDATION_ACTOR_UNIDENTIFIED',
  'SHADOW_RECOMMENDATION_WRITE',
  'SHADOW_SNAPSHOT_MISMATCH',
  'CONSTRAINT_VIOLATION_LIMIT_EXCEEDED',
  'OOD_LIMIT_EXCEEDED',
  'MODEL_REGISTRY_EVIDENCE_DRIFT',
]);

function positiveId(value: unknown, name: string): number {
  const raw = String(value).trim();
  if (!/^[1-9]\d*$/.test(raw)) throw new ChampionChallengerError('INVALID_MODEL_ID', `${name} 必须是正整数`);
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) throw new ChampionChallengerError('INVALID_MODEL_ID', `${name} 必须是安全整数`);
  return id;
}

function parseObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function metricNumber(metrics: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = finiteNumber(metrics[key]);
    if (value !== null) return value;
  }
  return null;
}

function metricBoolean(metrics: Record<string, unknown>, ...keys: string[]): boolean | null {
  for (const key of keys) if (typeof metrics[key] === 'boolean') return metrics[key] as boolean;
  return null;
}

function targetMetrics(metrics: Record<string, unknown>, metricName: 'mae' | 'rmse'): Record<string, number> {
  const candidates = [metrics[`${metricName}_by_target`], metrics.metrics_by_target];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const row = candidate as Record<string, unknown>;
    const nested = row[metricName];
    const source = nested && typeof nested === 'object' && !Array.isArray(nested)
      ? nested as Record<string, unknown> : row;
    const output: Record<string, number> = {};
    for (const [key, value] of Object.entries(source)) {
      const n = finiteNumber(value);
      if (n !== null && n >= 0) output[key] = n;
    }
    if (Object.keys(output).length > 0) return output;
  }
  return {};
}

// Read-side comparison of stored facts. Never silently reduce a declared target
// set to those rows that happened to have numbers in both records.
function completeMae(raw: Record<string,unknown>, declared: readonly string[]): boolean {
  const direct = raw.mae_by_target;
  const alternative = raw.metrics_by_target;
  const supplied = [direct,alternative].filter(value=>value!==undefined);
  if (!declared.length || !supplied.length) return false;
  const values = targetMetrics(raw,'mae');
  return supplied.every(value=>{
    if (!value || typeof value!=='object' || Array.isArray(value)) return false;
    const map = value as Record<string,unknown>;
    const source = map.mae && typeof map.mae==='object' && !Array.isArray(map.mae)
      ? map.mae as Record<string,unknown> : map;
    return Object.keys(source).length===declared.length && declared.every(key=>
      Object.prototype.hasOwnProperty.call(source,key) &&
      typeof source[key]==='number' && Number.isFinite(source[key]) &&
      source[key]>=0 && values[key]===source[key]);
  });
}

// A historical pass flag alone cannot repair an incomplete declaration or two
// inconsistent names for the same metric. Evaluate recorded facts only.
function coherentFact(kind: string, metrics: Record<string, unknown>, targets: readonly string[]): boolean {
  const consistent = (...keys: string[]): boolean => {
    const values = keys.filter(key => Object.hasOwn(metrics, key)).map(key => metrics[key]);
    return values.every(value => value === values[0]);
  };
  if (kind === 'OOD') return consistent('observed_ood_rate', 'ood_rate');
  if (kind === 'SHADOW') {
    return consistent('sample_count', 'n', 'observations') && consistent('failure_rate', 'shadow_failure_rate') &&
      consistent('constraint_violation_rate', 'constraint_violations_rate') && consistent('same_snapshot', 'snapshot_match') &&
      consistent('recommendations_written', 'recommendation_writes');
  }
  if (kind === 'TIME_HOLDOUT' || kind === 'BATCH_HOLDOUT') {
    const missing = metrics.d1_missing;
    return (missing === undefined || (Array.isArray(missing) && missing.length === 0)) && completeMae(metrics, targets);
  }
  if (kind !== 'ENGINEERING_TOLERANCE') return false;
  // P95 and legacy maximum error are distinct statistics, not aliases.
  const errors = metrics.abs_error_p95_by_target ?? metrics.max_abs_error_by_target;
  const missing = metrics.p95_missing_targets;
  if (missing !== undefined && (!Array.isArray(missing) || missing.length)) return false;
  if (!targets.length || !errors || typeof errors !== 'object' || Array.isArray(errors) ||
      Object.keys(errors).length !== targets.length) return false;
  const tolerance = metrics.tolerance_by_target;
  return targets.every(target => {
    if (!Object.hasOwn(errors, target)) return false;
    const error = finiteNumber((errors as Record<string, unknown>)[target]);
    if (error === null || error < 0) return false;
    if (tolerance === undefined) return true;
    if (!tolerance || typeof tolerance !== 'object' || Array.isArray(tolerance) || !Object.hasOwn(tolerance,target)) return false;
    const limit = finiteNumber((tolerance as Record<string, unknown>)[target]);
    return limit !== null && error <= limit;
  });
}

function activeCriteria(): ChampionChallengerCriteria {
  // H6 thresholds are a versioned contract, not renderer-supplied knobs. A caller
  // cannot loosen a gate after seeing the candidate metrics.
  return { ...DEFAULT_CHAMPION_CRITERIA };
}

export interface ChampionEvaluateOptions {
  champion_model_registry_id?: unknown;
  actor?: ModelRegistryActor;
}

/** S5：`model_validation_runs` 唯一的应用层写入请求形状；renderer 只传候选证据，
 *  actor、trainer 独立性和治理鉴权全部由服务端重算，不接受 renderer 声称的角色。 */
export interface ValidationRunRecordInput {
  model_registry_id: unknown;
  /** 调用方必须显式声明预期工艺，服务端据此拒绝跨工艺引用，而不是隐式信任 model_registry_id。 */
  process_code: unknown;
  validation_type: unknown;
  /** 必须是 64 位十六进制内容哈希（与系统内 dataset_sha256 同一约定），拒绝任意文本引用。 */
  dataset_snapshot_id: unknown;
  metrics: unknown;
  pass: unknown;
  supersedes_validation_id?: string;
  correction_reason?: string;
}

export interface ValidationRunRecord {
  id: string;
  model_registry_id: number;
  validation_type: string;
  dataset_snapshot_id: string;
  pass: boolean;
  executed_at: string;
  executed_by_user_id: number;
}

export class ChampionChallengerService {
  private registry(modelId: number): RegistryRow {
    const row = getDatabase().prepare(`SELECT id,process_code,status,training_run_evidence_id,created_by_user_id,model_version
      FROM ml_model_registry WHERE id=?`).get(modelId) as RegistryRow | undefined;
    if (!row) throw new ChampionChallengerError('MODEL_NOT_FOUND', '模型注册记录不存在');
    return row;
  }

  private trainerUserId(model: RegistryRow): number | null {
    const row = getDatabase().prepare('SELECT created_by_user_id FROM model_training_runs WHERE id=?')
      .get(model.training_run_evidence_id) as { created_by_user_id: number | null } | undefined;
    return row?.created_by_user_id ?? model.created_by_user_id ?? null;
  }

  private declaredTargets(model: RegistryRow): string[] {
    const row = getDatabase().prepare(
      'SELECT training_config_json FROM model_training_runs WHERE id=? AND process_code=?'
    ).get(model.training_run_evidence_id,model.process_code) as { training_config_json:string } | undefined;
    const fields = parseObject(row?.training_config_json).target_field_codes;
    if (!Array.isArray(fields) || !fields.length || new Set(fields).size!==fields.length ||
        fields.some(k=>typeof k!=='string' || !k || k.trim()!==k)) return [];
    return fields;
  }

  private latestQualification(modelId: number): QualificationRow | null {
    return getDatabase().prepare(`SELECT id,qualification_status,evidence_complete,updated_at
      FROM model_qualifications WHERE model_registry_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 1`)
      .get(modelId) as QualificationRow | null;
  }

  private validationFacts(model: RegistryRow): Record<typeof VALIDATION_TYPES[number], ValidationRow | null> {
    const db = getDatabase();
    const result = {} as Record<typeof VALIDATION_TYPES[number], ValidationRow | null>;
    for (const type of VALIDATION_TYPES) {
      result[type] = db.prepare(`SELECT id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by_user_id
        FROM model_validation_runs WHERE model_registry_id=? AND validation_type=?
        ORDER BY executed_at DESC,rowid DESC LIMIT 1`).get(model.id, type) as ValidationRow | null;
    }
    return result;
  }

  private factGate(
    model: RegistryRow,
    fact: ValidationRow | null,
    reason: string,
    targets: readonly string[] = [],
  ): { gate: ChampionGateResult; reasons: string[]; metrics: Record<string, unknown> } {
    const reasons: string[] = [];
    const metrics = parseObject(fact?.metrics_json);
    const reference = typeof fact?.dataset_snapshot_id === 'string' && fact.dataset_snapshot_id.trim()
      ? fact.dataset_snapshot_id.trim() : null;
    if (!fact || fact.pass !== 1 || !reference) reasons.push(reason);
    else if (!coherentFact(fact.validation_type, metrics, targets)) reasons.push('VALIDATION_EVIDENCE_MISSING');
    // R13（2026-09-28 负责人裁定）：单机产品不设第二审批人——训练者本人登记的验证记录照样计入；
    // 执行人身份缺失的记录仍不计入（说不清谁做的验证，就不能当证据）。是否本人复核由界面按执行人 = 训练者推导标注。
    if (!fact?.executed_by_user_id || !Number.isSafeInteger(fact.executed_by_user_id)) {
      reasons.push('VALIDATION_ACTOR_UNIDENTIFIED');
    }
    return {
      gate: { passed: reasons.length === 0, evidence_reference: reference, metrics: {
        ...metrics, validation_id: fact?.id ?? null, pass: fact?.pass === 1,
        executed_by_user_id: fact?.executed_by_user_id ?? null, executed_at: fact?.executed_at ?? null,
      } },
      reasons,
      metrics,
    };
  }

  private findChampion(candidate: RegistryRow, raw: unknown): RegistryRow | null {
    const db = getDatabase();
    if (raw !== undefined && raw !== null) {
      const champion = this.registry(positiveId(raw, 'champion_model_registry_id'));
      if (champion.process_code !== candidate.process_code || champion.status !== 'active') {
        throw new ChampionChallengerError('CHAMPION_SCOPE_INVALID', 'Champion 必须是同工艺当前 active 模型');
      }
      return champion;
    }
    return db.prepare(`SELECT id,process_code,status,training_run_evidence_id,created_by_user_id,model_version
      FROM ml_model_registry WHERE process_code=? AND status='active' ORDER BY activated_at DESC,id DESC LIMIT 1`)
      .get(candidate.process_code) as RegistryRow | null;
  }

  private persistAssessment(assessment: ChampionChallengerAssessment, actor?: ModelRegistryActor): void {
    const db = getDatabase();
    const hash = championAssessmentSha256(assessment);
    const tx = db.transaction(() => {
      db.prepare(`INSERT INTO model_champion_decisions
        (id,process_code,candidate_model_registry_id,champion_model_registry_id,decision,criteria_json,
         gate_results_json,evidence_json,reason_codes_json,assessment_sha256,evaluated_by_user_id,evaluated_by_name,evaluated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        assessment.decision_id, assessment.process_code, assessment.candidate_model_registry_id,
        assessment.champion_model_registry_id, assessment.decision, JSON.stringify(assessment.criteria),
        JSON.stringify(assessment.gate_results), JSON.stringify(assessment.evidence),
        JSON.stringify(assessment.reason_codes), hash, actor?.userId ?? null, actor?.name ?? null, assessment.evaluated_at,
      );
      auditRepository.writeAuditLog({
        action_code: 'ML_CHAMPION_DECISION_RECORDED', action_target_type: 'model_champion_decisions',
        action_target_uuid: assessment.decision_id, operator_name: actor?.name || '系统',
        detail_json: JSON.stringify({ contract: CHAMPION_CHALLENGER_CONTRACT, assessment_sha256: hash,
          decision: assessment.decision, reason_codes: assessment.reason_codes }),
      });
    });
    tx();
  }

  evaluate(candidateModelIdRaw: unknown, options: ChampionEvaluateOptions = {}): ChampionChallengerAssessment {
    const candidate = this.registry(positiveId(candidateModelIdRaw, 'candidate_model_registry_id'));
    const champion = this.findChampion(candidate, options.champion_model_registry_id);
    const criteria = activeCriteria();
    const criteriaSha256 = championCriteriaSha256(criteria);
    const gateResults: Record<string, ChampionGateResult> = {};
    const reasons: string[] = [];
    const evidence: Record<string, unknown> = {
      candidate_model_version: candidate.model_version,
      champion_model_version: champion?.model_version ?? null,
      validation_contract: 'server_db_facts.v1',
    };

    const qualification = this.latestQualification(candidate.id);
    gateResults.qualification = {
      passed: qualification?.qualification_status === 'QUALIFIED' && qualification.evidence_complete === 1,
      evidence_reference: qualification?.id ?? null,
      metrics: { status: qualification?.qualification_status ?? null, evidence_complete: qualification?.evidence_complete === 1 },
    };
    if (!gateResults.qualification.passed) reasons.push('QUALIFICATION_NOT_QUALIFIED');
    gateResults.approval = { passed: candidate.status==='approved', evidence_reference:String(candidate.id),
      metrics:{status:candidate.status} };
    if (!gateResults.approval.passed) reasons.push('CANDIDATE_NOT_APPROVED');
    if (!champion) {
      gateResults.champion = { passed: false, evidence_reference: null, metrics: {} };
      reasons.push('NO_ACTIVE_CHAMPION');
    } else {
      gateResults.champion = { passed: true, evidence_reference: String(champion.id), metrics: { status: champion.status } };
    }

    const candidateDeclared = this.declaredTargets(candidate);
    const championDeclared = champion ? this.declaredTargets(champion) : [];
    const candidateFacts = this.validationFacts(candidate);
    const championFacts = champion ? this.validationFacts(champion) : null;
    const batch = this.factGate(candidate, candidateFacts.BATCH_HOLDOUT, 'BATCH_HOLDOUT_EVIDENCE_MISSING', candidateDeclared);
    const time = this.factGate(candidate, candidateFacts.TIME_HOLDOUT, 'TIME_HOLDOUT_EVIDENCE_MISSING', candidateDeclared);
    const engineering = this.factGate(candidate, candidateFacts.ENGINEERING_TOLERANCE, 'ENGINEERING_TOLERANCE_EVIDENCE_MISSING', candidateDeclared);
    gateResults.batch_holdout = batch.gate; gateResults.time_holdout = time.gate; gateResults.engineering_tolerance = engineering.gate;
    reasons.push(...batch.reasons, ...time.reasons, ...engineering.reasons);

    const oodFact = this.factGate(candidate, candidateFacts.OOD, 'OOD_EVIDENCE_MISSING');
    const oodRate = metricNumber(oodFact.metrics, 'observed_ood_rate', 'ood_rate');
    const oodPassed = oodFact.gate.passed && oodRate !== null && oodRate >= 0 && oodRate <= criteria.max_ood_rate;
    gateResults.ood = { ...oodFact.gate, passed: oodPassed, metrics: { ...oodFact.gate.metrics, observed_ood_rate: oodRate, max_ood_rate: criteria.max_ood_rate } };
    reasons.push(...oodFact.reasons);
    if (!oodPassed && oodFact.reasons.length === 0) reasons.push('OOD_LIMIT_EXCEEDED');

    const shadowFact = this.factGate(candidate, candidateFacts.SHADOW, 'SHADOW_EVIDENCE_MISSING');
    const shadowSamples = metricNumber(shadowFact.metrics, 'sample_count', 'n', 'observations');
    const shadowFailureRate = metricNumber(shadowFact.metrics, 'failure_rate', 'shadow_failure_rate');
    const constraintRate = metricNumber(shadowFact.metrics, 'constraint_violation_rate', 'constraint_violations_rate');
    const sameSnapshot = metricBoolean(shadowFact.metrics, 'same_snapshot', 'snapshot_match') === true;
    const recommendationsWritten = metricNumber(shadowFact.metrics, 'recommendations_written', 'recommendation_writes');
    const shadowPassed = shadowFact.gate.passed && shadowSamples !== null && Number.isSafeInteger(shadowSamples) && shadowSamples >= criteria.min_shadow_samples
      && shadowFailureRate !== null && shadowFailureRate >= 0 && shadowFailureRate <= criteria.max_shadow_failure_rate && sameSnapshot
      && recommendationsWritten === 0;
    gateResults.shadow = { ...shadowFact.gate, passed: shadowPassed, metrics: {
      ...shadowFact.gate.metrics, sample_count: shadowSamples, min_shadow_samples: criteria.min_shadow_samples,
      failure_rate: shadowFailureRate, max_shadow_failure_rate: criteria.max_shadow_failure_rate,
      same_snapshot: sameSnapshot, recommendations_written: recommendationsWritten,
    } };
    reasons.push(...shadowFact.reasons);
    if (shadowFact.gate.passed && (shadowSamples===null || !Number.isSafeInteger(shadowSamples) || shadowSamples<0 ||
        shadowFailureRate===null || shadowFailureRate<0 || shadowFailureRate>1 ||
        recommendationsWritten===null || !Number.isSafeInteger(recommendationsWritten) || recommendationsWritten<0)) {
      reasons.push('VALIDATION_EVIDENCE_MISSING');
    }
    if (!sameSnapshot && shadowFact.reasons.length === 0) reasons.push('SHADOW_SNAPSHOT_MISMATCH');
    if (recommendationsWritten !== null && recommendationsWritten > 0) reasons.push('SHADOW_RECOMMENDATION_WRITE');
    if (!shadowPassed && shadowFact.reasons.length === 0 && shadowSamples !== null && shadowSamples < criteria.min_shadow_samples) reasons.push('SHADOW_SAMPLE_INSUFFICIENT');
    if (!shadowPassed && shadowFact.reasons.length === 0 && shadowFailureRate !== null && shadowFailureRate > criteria.max_shadow_failure_rate) reasons.push('SHADOW_FAILURE_RATE_EXCEEDED');

    const constraintsPassed = constraintRate !== null && constraintRate >= 0 && constraintRate <= criteria.max_constraint_violation_rate;
    gateResults.constraints = { passed: shadowFact.gate.passed && constraintsPassed, evidence_reference: shadowFact.gate.evidence_reference, metrics: {
      constraint_violation_rate: constraintRate, max_constraint_violation_rate: criteria.max_constraint_violation_rate,
    } };
    if (!constraintsPassed) reasons.push('CONSTRAINT_VIOLATION_LIMIT_EXCEEDED');

    const candidateMae = targetMetrics(batch.metrics, 'mae');
    const championMae = championFacts ? targetMetrics(parseObject(championFacts.BATCH_HOLDOUT?.metrics_json), 'mae') : {};
    const comparedTargets = Object.keys(candidateMae).filter(target => Object.prototype.hasOwnProperty.call(championMae, target));
    const regressions = comparedTargets.filter(target => candidateMae[target] > championMae[target] * (1 + criteria.max_regression_ratio));
    const championBatch = champion && championFacts
      ? this.factGate(champion,championFacts.BATCH_HOLDOUT,'BATCH_HOLDOUT_EVIDENCE_MISSING',championDeclared) : null;
    const sameTargets = candidateDeclared.length>0 && candidateDeclared.length===championDeclared.length &&
      candidateDeclared.every(code=>championDeclared.includes(code));
    const sameHoldout = batch.gate.passed && championBatch?.gate.passed===true &&
      candidateFacts.BATCH_HOLDOUT?.dataset_snapshot_id===championFacts?.BATCH_HOLDOUT?.dataset_snapshot_id;
    const complete = sameTargets && completeMae(batch.metrics,candidateDeclared) &&
      !!championBatch && completeMae(championBatch.metrics,championDeclared);
    const comparisonPassed = !!champion && champion.id!==candidate.id && sameHoldout && complete &&
      comparedTargets.length===candidateDeclared.length && regressions.length===0;
    gateResults.comparison = { passed: comparisonPassed, evidence_reference: batch.gate.evidence_reference, metrics: {
      candidate_mae_by_target: candidateMae, champion_mae_by_target: championMae,
      declared_targets_match: sameTargets, batch_reference_matches: sameHoldout, complete_metrics: complete,
      compared_targets: comparedTargets, regressed_targets: regressions, max_regression_ratio: criteria.max_regression_ratio,
    } };
    if (!comparisonPassed) reasons.push(regressions.length > 0 ? 'CHALLENGER_REGRESSION' : 'COMPARISON_METRICS_MISSING');

    const uniqueReasons = [...new Set(reasons)];
    const allGatesPassed = uniqueReasons.length===0 && Object.values(gateResults).every(gate => gate.passed);
    const decision = allGatesPassed
      ? 'PROMOTE_ELIGIBLE'
      : uniqueReasons.some(reason => HARD_BLOCK_REASONS.has(reason)) ? 'BLOCKED' : 'HOLD';
    const evaluatedAt = new Date().toISOString();
    const assessment: ChampionChallengerAssessment = {
      contract: CHAMPION_CHALLENGER_CONTRACT,
      decision_id: randomUUID(), decision, process_code: candidate.process_code,
      candidate_model_registry_id: candidate.id, champion_model_registry_id: champion?.id ?? null,
      criteria, criteria_sha256: criteriaSha256, gate_results: gateResults, reason_codes: uniqueReasons,
      evidence: { ...evidence, candidate_validation: Object.fromEntries(Object.entries(candidateFacts).map(([k, v]) => [k, v?.id ?? null])),
        champion_validation: championFacts ? Object.fromEntries(Object.entries(championFacts).map(([k, v]) => [k, v?.id ?? null])) : null },
      evaluated_at: evaluatedAt,
    };
    this.persistAssessment(assessment, options.actor);
    return assessment;
  }

  private writeDeploymentHistory(modelId: number, previousModelId: number | null, action: ChampionAction, reason: string, actor: ModelRegistryActor, decisionId: string): string {
    const id = randomUUID();
    getDatabase().prepare(`INSERT INTO model_deployment_history
      (id,model_registry_id,previous_model_registry_id,action,reason,approved_by,executed_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, modelId, previousModelId, action, JSON.stringify({ reason, decision_id: decisionId, contract: CHAMPION_CHALLENGER_CONTRACT }), actor.name, new Date().toISOString());
    auditRepository.writeAuditLog({ action_code: action === 'ROLLBACK' || action === 'CIRCUIT_BREAKER_ROLLBACK' ? 'ML_CHAMPION_ROLLBACK' : 'ML_CHALLENGER_PROMOTED', action_target_type: 'model_deployment_history', action_target_uuid: id, operator_name: actor.name,
      detail_json: JSON.stringify({ model_registry_id: modelId, previous_model_registry_id: previousModelId, decision_id: decisionId }) });
    return id;
  }

  promote(candidateModelIdRaw: unknown, note: unknown, actor: ModelRegistryActor): ChampionDeploymentResult {
    const memo = String(note ?? '').trim();
    if (!memo) throw new ChampionChallengerError('PROMOTION_NOTE_REQUIRED', 'Champion/Challenger 晋级必须填写说明');
    const assessment = this.evaluate(candidateModelIdRaw, { actor });
    if (assessment.decision !== 'PROMOTE_ELIGIBLE') {
      throw new ChampionChallengerError('CHAMPION_PROMOTION_BLOCKED', `Challenger 不满足晋级门：${assessment.reason_codes.join('、')}`);
    }
    const candidate = this.registry(assessment.candidate_model_registry_id);
    const previousId = assessment.champion_model_registry_id;
    try {
      modelRegistryService.activate(candidate.id, memo, actor);
      const historyId = this.writeDeploymentHistory(candidate.id, previousId, 'CHALLENGER_PROMOTE', memo, actor, assessment.decision_id);
      return { assessment, action: 'CHALLENGER_PROMOTE', registry_model_id: candidate.id, deployment_history_id: historyId };
    } catch (error) {
      throw new ChampionChallengerError('CHAMPION_PROMOTION_FAILED', (error as Error).message);
    }
  }

  private verifiedRollbackTarget(current: RegistryRow): RegistryRow {
    const db = getDatabase();
    const history = db.prepare(`SELECT previous_model_registry_id FROM model_deployment_history
      WHERE model_registry_id=? AND previous_model_registry_id IS NOT NULL
        AND action IN ('CHALLENGER_PROMOTE','ACTIVATE','ROLLBACK','CIRCUIT_BREAKER_ROLLBACK')
      ORDER BY executed_at DESC,rowid DESC LIMIT 1`).get(current.id) as { previous_model_registry_id: number } | undefined;
    const previousId = history?.previous_model_registry_id;
    const target = previousId ? this.registry(previousId) : db.prepare(`SELECT id,process_code,status,training_run_evidence_id,created_by_user_id,model_version
      FROM ml_model_registry WHERE process_code=? AND status='retired' AND id<>? ORDER BY retired_at DESC,id DESC LIMIT 1`)
      .get(current.process_code, current.id) as RegistryRow | null;
    if (!target || target.process_code !== current.process_code || target.status !== 'retired') {
      throw new ChampionChallengerError('VERIFIED_ROLLBACK_TARGET_MISSING', '没有同工艺、已验证且可回退的历史模型');
    }
    const qualification = this.latestQualification(target.id);
    if (qualification?.qualification_status !== 'QUALIFIED' || qualification.evidence_complete !== 1) {
      throw new ChampionChallengerError('VERIFIED_ROLLBACK_TARGET_UNQUALIFIED', '历史模型缺少 Qualified 资格证据，禁止回退');
    }
    try { modelRegistryService.verifyRegisteredModel(target.id); }
    catch (error) { throw new ChampionChallengerError('MODEL_REGISTRY_EVIDENCE_DRIFT', (error as Error).message); }
    return target;
  }

  rollback(processCodeRaw: unknown, reason: unknown, actor: ModelRegistryActor, action: ChampionAction = 'ROLLBACK'): ChampionDeploymentResult {
    const processCode = String(processCodeRaw ?? '').trim();
    const memo = String(reason ?? '').trim();
    if (!processCode) throw new ChampionChallengerError('PROCESS_CODE_REQUIRED', '回退必须指定工艺');
    if (!memo) throw new ChampionChallengerError('ROLLBACK_REASON_REQUIRED', '模型回退必须填写原因');
    const current = getDatabase().prepare(`SELECT id,process_code,status,training_run_evidence_id,created_by_user_id,model_version
      FROM ml_model_registry WHERE process_code=? AND status='active' ORDER BY activated_at DESC,id DESC LIMIT 1`).get(processCode) as RegistryRow | null;
    if (!current) throw new ChampionChallengerError('ACTIVE_MODEL_MISSING', '该工艺没有可回退的 active 模型');
    const target = this.verifiedRollbackTarget(current);
    const assessment: ChampionChallengerAssessment = {
      contract: CHAMPION_CHALLENGER_CONTRACT, decision_id: randomUUID(), decision: 'ROLLBACK_REQUIRED', process_code: processCode,
      candidate_model_registry_id: target.id, champion_model_registry_id: current.id, criteria: activeCriteria(),
      criteria_sha256: championCriteriaSha256(activeCriteria()),
      gate_results: { rollback_target: { passed: true, evidence_reference: String(target.id), metrics: { status: target.status } } },
      reason_codes: [action === 'CIRCUIT_BREAKER_ROLLBACK' ? 'CIRCUIT_BREAKER_OPEN' : 'MANUAL_ROLLBACK'],
      evidence: { current_model_registry_id: current.id, target_model_registry_id: target.id, reason: memo }, evaluated_at: new Date().toISOString(),
    };
    this.persistAssessment(assessment, actor);
    try {
      modelRegistryService.activate(target.id, memo, actor, true);
      const historyId = this.writeDeploymentHistory(target.id, current.id, action, memo, actor, assessment.decision_id);
      return { assessment, action, registry_model_id: target.id, deployment_history_id: historyId };
    } catch (error) {
      throw new ChampionChallengerError('CHAMPION_ROLLBACK_FAILED', (error as Error).message);
    }
  }

  automaticRollback(processCode: unknown, signal: ChampionRollbackSignal, actor: ModelRegistryActor): ChampionDeploymentResult | { rolled_back: false; reason_codes: string[] } {
    const criteria = activeCriteria();
    const failureRate = finiteNumber(signal?.shadow_failure_rate);
    const constraintRate = finiteNumber(signal?.constraint_violation_rate);
    const breached = signal?.circuit_open === true
      || (failureRate !== null && failureRate > criteria.max_shadow_failure_rate)
      || (constraintRate !== null && constraintRate > criteria.max_constraint_violation_rate);
    if (!breached) return { rolled_back: false, reason_codes: ['CIRCUIT_NOT_OPEN'] };
    const reason = String(signal?.reason || 'H6 shadow/constraint circuit breaker opened').trim();
    return this.rollback(processCode, reason, actor, 'CIRCUIT_BREAKER_ROLLBACK');
  }

  /** metrics 结构随 validation_type 不同；这里复用 factGate 读侧同一套字段名约定，
   *  拒绝缺少可判定字段或字段类型/量纲非法的记录，避免"写进去但读不出来"的伪证据。 */
  private assertMetricsShape(type: typeof VALIDATION_TYPES[number], metrics: Record<string, unknown>): void {
    const invalid = (why: string): never => { throw new ChampionChallengerError('VALIDATION_METRICS_INVALID', `${type} 验证 metrics 结构非法：${why}`); };
    if (type === 'BATCH_HOLDOUT' || type === 'TIME_HOLDOUT') {
      const mae = targetMetrics(metrics, 'mae');
      if (Object.keys(mae).length === 0) invalid('必须包含至少一个目标的有限非负 mae_by_target/metrics_by_target.mae');
      return;
    }
    if (type === 'ENGINEERING_TOLERANCE') {
      // V6.8 S3-c：数据引擎写 abs_error_p95_by_target（时间滚动绝对误差 P95，与化验重复性 r 同口径）；旧 max_abs_error_by_target 保留给人工路径。
      const tolerance = metrics.abs_error_p95_by_target ?? metrics.max_abs_error_by_target;
      if (!tolerance || typeof tolerance !== 'object' || Array.isArray(tolerance)) invalid('必须包含 abs_error_p95_by_target 或 max_abs_error_by_target 对象');
      const entries = Object.entries(tolerance as Record<string, unknown>);
      if (entries.length === 0 || entries.some(([, v]) => finiteNumber(v) === null || (finiteNumber(v) as number) < 0)) {
        invalid('abs_error_p95_by_target / max_abs_error_by_target 每个目标必须是有限非负数值');
      }
      return;
    }
    if (type === 'OOD') {
      const rate = metricNumber(metrics, 'observed_ood_rate', 'ood_rate');
      if (rate === null || rate < 0 || rate > 1) invalid('必须包含 [0,1] 区间的有限 observed_ood_rate/ood_rate');
      return;
    }
    // SHADOW
    const samples = metricNumber(metrics, 'sample_count', 'n', 'observations');
    const failureRate = metricNumber(metrics, 'failure_rate', 'shadow_failure_rate');
    const constraintRate = metricNumber(metrics, 'constraint_violation_rate', 'constraint_violations_rate');
    const sameSnapshot = metricBoolean(metrics, 'same_snapshot', 'snapshot_match');
    const recWritten = metricNumber(metrics, 'recommendations_written', 'recommendation_writes');
    if (samples === null || samples < 0) invalid('必须包含非负 sample_count/n/observations');
    if (failureRate === null || failureRate < 0 || failureRate > 1) invalid('必须包含 [0,1] 区间的 failure_rate/shadow_failure_rate');
    if (constraintRate === null || constraintRate < 0 || constraintRate > 1) invalid('必须包含 [0,1] 区间的 constraint_violation_rate/constraint_violations_rate');
    if (sameSnapshot === null) invalid('必须包含布尔值 same_snapshot/snapshot_match');
    if (recWritten === null || recWritten < 0) invalid('必须包含非负 recommendations_written/recommendation_writes');
  }

  /** 人工录入不继承引擎身份；先核原始目标键，不能先过滤非法格再放行剩余值。 */
  private assertReviewMetrics(modelId: number, type: typeof VALIDATION_TYPES[number], metrics: Record<string, unknown>, passed: boolean): void {
    const invalid = (message: string): never => { throw new ChampionChallengerError('VALIDATION_METRICS_INVALID', message); };
    if (['validation_origin', 'engine_run_id', 'supersedes_validation_id', 'correction_reason'].some(k => k in metrics)) {
      invalid('人工记录不得指定引擎来源或更正链。');
    }
    if (type === 'SHADOW') {
      const n = metricNumber(metrics, 'sample_count', 'n', 'observations');
      const written = metricNumber(metrics, 'recommendations_written', 'recommendation_writes');
      if (!Number.isSafeInteger(n) || !Number.isSafeInteger(written) || (passed && n === 0)) {
        invalid('请填写整数样本数和写入次数；零样本不能判为通过。');
      }
    }
    if (type !== 'BATCH_HOLDOUT' && type !== 'TIME_HOLDOUT' && type !== 'ENGINEERING_TOLERANCE') return;
    const declared = new Set(mlReadinessConfigService.declaredTargets(modelId));
    const nested = metrics.metrics_by_target;
    if (nested !== undefined && (!nested || typeof nested !== 'object' || Array.isArray(nested))) invalid('验证指标结构无效。');
    const obj = (nested || {}) as Record<string, unknown>;
    const flat = nested !== undefined && !('mae' in obj) && !('rmse' in obj);
    const primary = type === 'ENGINEERING_TOLERANCE' ? (metrics.abs_error_p95_by_target ?? metrics.max_abs_error_by_target)
      : (metrics.mae_by_target ?? (flat ? nested : obj.mae));
    for (const map of [primary, metrics.mae_by_target, metrics.rmse_by_target, metrics.abs_error_p95_by_target, metrics.max_abs_error_by_target,
      ...(flat ? [nested] : [obj.mae, obj.rmse])]) {
      if (map === undefined) continue;
      if (!map || typeof map !== 'object' || Array.isArray(map)) invalid('验证指标结构无效。');
      for (const [target, value] of Object.entries(map as Record<string, unknown>)) {
        if (!declared.has(target)) {
          throw new ChampionChallengerError('VALIDATION_TARGET_OUT_OF_SCOPE', '验证指标只能填写此模型训练收据声明的目标字段。');
        }
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid('目标误差须为有限非负数。');
      }
    }
    if (passed && (!declared.size || !primary || Object.keys(primary as object).length !== declared.size)) {
      invalid('通过前必须填写全部声明目标的误差。');
    }
  }

  /**
   * V6.3 O-3：把 `dataset_snapshot_id` 从"名义绑定"做实。
   *
   * S5 当轮只校验 64 位十六进制格式，手打 64 个字符即可通过；本方法要求该哈希必须
   * 是同工艺下**已登记的数据集快照**——即 `model_training_candidates` 里由
   * `freezeTrainingCandidate()` 从真实数据集内容算出的 `dataset_sha256`。调用方
   * 无法自选这个值：它由内容决定，改内容就换哈希。
   *
   * 再按 `startFormalTrainingRun()` 同一纪律重算一次：库内快照正文被原地改过（或哈希
   * 被改过）时判为漂移并阻断，不让一份已不可信的"证据"支撑晋级。
   *
   * 复用既有登记表而非新建快照表：`model_training_candidates` 本就是全仓数据集冻结的
   * 权威入口（UNIQUE(process_code, dataset_sha256)、正文不可原地改），另起一张表只会
   * 制造第二个事实源。这与 O-3 登记时"需新增快照登记表与迁移"的初判不同——那是登记
   * 时尚未核到既有登记表所致，此处以源码事实为准，本轮不新增迁移。
   */
  private assertDatasetSnapshotBound(snapshotId: string, processCode: string): void {
    const row = getDatabase().prepare(
      'SELECT id, dataset_snapshot_json, dataset_sha256 FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?',
    ).get(processCode, snapshotId) as { id: number; dataset_snapshot_json: string; dataset_sha256: string } | undefined;
    if (!row) {
      throw new ChampionChallengerError('DATASET_SNAPSHOT_NOT_REGISTERED',
        `dataset_snapshot_id ${snapshotId} 在工艺 ${processCode} 下没有对应的已冻结数据集快照；验证记录必须引用真实冻结的训练候选，不接受自造哈希`);
    }
    const recomputed = datasetSha256(row.dataset_snapshot_json);
    if (recomputed !== row.dataset_sha256) {
      throw new ChampionChallengerError('DATASET_SNAPSHOT_HASH_DRIFT',
        `训练候选 #${row.id} 数据集哈希漂移（库内 ${row.dataset_sha256}，重算 ${recomputed}）：快照定版后被改动，不得据此登记验证记录`);
    }
  }

  /**
   * S5：`model_validation_runs` 的唯一应用层写入口。写入前重算训练者/验证者独立性与
   * governance ACL（VALIDATE 动作、MODEL_VALIDATION 资源），R13 允许本人复核；拒绝跨工艺引用、
   * 数据集快照未登记/哈希漂移（O-3 起为真实绑定，非格式校验）、metrics 结构非法与重复
   * 登记；写入与审计同一事务，审计失败则整条记录连同 id 一起回滚，不占用 id、不留半写状态。
   */
  recordValidationRun(input: ValidationRunRecordInput, actor: ModelRegistryActor): ValidationRunRecord {
    // 拿写锁后再读职责、快照、资格与前项；并发更正不能看到同一前项。
    return getDatabase().transaction(() => this.appendValidationRun(input, actor)).immediate();
  }

  private appendValidationRun(input: ValidationRunRecordInput, actor: ModelRegistryActor): ValidationRunRecord {
    const modelId = positiveId(input.model_registry_id, 'model_registry_id');
    const model = this.registry(modelId);

    const declaredProcess = typeof input.process_code === 'string' ? input.process_code.trim() : '';
    if (!declaredProcess) throw new ChampionChallengerError('PROCESS_CODE_REQUIRED', '登记验证记录必须声明工艺代码');
    if (declaredProcess !== model.process_code) {
      throw new ChampionChallengerError('CROSS_PROCESS_REFERENCE', `声明工艺 ${declaredProcess} 与模型注册工艺 ${model.process_code} 不一致，禁止跨工艺引用验证记录`);
    }

    if (!(VALIDATION_TYPES as readonly string[]).includes(String(input.validation_type))) {
      throw new ChampionChallengerError('VALIDATION_TYPE_INVALID', 'validation_type 必须是 TIME_HOLDOUT/BATCH_HOLDOUT/OOD/ENGINEERING_TOLERANCE/SHADOW 之一');
    }
    const validationType = input.validation_type as typeof VALIDATION_TYPES[number];

    const snapshotId = typeof input.dataset_snapshot_id === 'string' ? input.dataset_snapshot_id.trim().toLowerCase() : '';
    if (!/^[a-f0-9]{64}$/.test(snapshotId)) {
      throw new ChampionChallengerError('DATASET_SNAPSHOT_ID_INVALID', 'dataset_snapshot_id 必须是 64 位十六进制内容哈希，禁止裸文本/可猜测引用充当数据集快照绑定');
    }
    this.assertDatasetSnapshotBound(snapshotId, declaredProcess);

    if (!input.metrics || typeof input.metrics !== 'object' || Array.isArray(input.metrics)) {
      throw new ChampionChallengerError('VALIDATION_METRICS_INVALID', 'metrics 必须是对象');
    }
    const metrics: Record<string, unknown> = { ...(input.metrics as Record<string, unknown>) };
    this.assertMetricsShape(validationType, metrics);

    if (typeof input.pass !== 'boolean') throw new ChampionChallengerError('VALIDATION_PASS_INVALID', 'pass 必须是布尔值');

    if (actor.userId !== DATA_ENGINE_USER_ID) this.assertReviewMetrics(modelId, validationType, metrics, input.pass);

    // 核验 governance ACL 是否授予验证职责（R13 起训练者本人也可登记验证记录）。
    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——训练者本人可做此步，不再拒绝；如实记录是否本人复核（审计 + 界面标注），客观质量门不变。
    // 本步操作人已随记录保存，是否本人复核由界面按「操作人 = 训练者」推导标注；训练者身份缺失照旧 fail-closed
    try {
      governanceService.assertResourceAccess(actor, { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId) });
    } catch (error) {
      const value = error as { errorCode?: unknown; message?: unknown };
      throw new ChampionChallengerError(typeof value?.errorCode === 'string' ? value.errorCode : 'VALIDATION_ACTOR_UNAUTHORIZED', String(value?.message || '验证执行者缺少 MODEL_VALIDATION 的 VALIDATE 治理授权'));
    }

    const db = getDatabase();
    const now = new Date().toISOString();
    const correcting = input.supersedes_validation_id !== undefined || input.correction_reason !== undefined;
    if (correcting) {
      const parent = typeof input.supersedes_validation_id === 'string' ? input.supersedes_validation_id.trim() : '';
      const reason = typeof input.correction_reason === 'string' ? input.correction_reason.trim() : '';
      if (!parent || !reason || reason.length > 500 || actor.userId === DATA_ENGINE_USER_ID ||
          !db.prepare("SELECT 1 FROM users WHERE id=? AND is_active=1 AND role='admin' AND account_kind='human'").get(actor.userId)) {
        throw new ChampionChallengerError('VALIDATION_CORRECTION_INVALID', '更正需要原记录、有效管理员身份和更正原因。');
      }
      const previous = this.listValidationRuns(modelId).find(row => row.validation_type === validationType);
      if (!previous || previous.id !== parent || previous.dataset_snapshot_id !== snapshotId) {
        throw new ChampionChallengerError('VALIDATION_CORRECTION_STALE', '原记录已变化，或不属于本次验证。请重新核对。');
      }
      if (!previous.can_correct) {
        throw new ChampionChallengerError('VALIDATION_CORRECTION_LOCKED', '仅未审批且未经资格评估的人工候选可以追加更正。');
      }
      const prior = Date.parse(previous.executed_at);
      if (!Number.isFinite(prior) || previous.executed_at !== new Date(prior).toISOString() || prior >= Date.parse(now)) {
        throw new ChampionChallengerError('VALIDATION_CORRECTION_TIME', '登记顺序无法确认，请检查本机时间后重试。');
      }
      metrics.supersedes_validation_id = parent;
      metrics.correction_reason = reason;
    } else if (modelValidationRunRepository.findDuplicate(modelId, validationType, snapshotId, db)) {
      throw new ChampionChallengerError('VALIDATION_RUN_DUPLICATE', '已存在相同模型、类型与快照的记录，不能重复登记。请核对原记录。');
    }

    const id = randomUUID();
    modelValidationRunRepository.insert({
      id, model_registry_id: modelId, validation_type: validationType, dataset_snapshot_id: snapshotId,
      metrics_json: JSON.stringify(metrics), pass: input.pass ? 1 : 0, executed_at: now,
      executed_by: actor.name, executed_by_user_id: actor.userId,
    }, db);
    auditRepository.writeAuditLog({
      action_code: 'MODEL_VALIDATION_RUN_RECORDED', action_target_type: 'model_validation_runs', action_target_uuid: id,
      operator_name: actor.name,
      detail_json: JSON.stringify({ model_registry_id: modelId, process_code: declaredProcess, validation_type: validationType,
        dataset_snapshot_id: snapshotId, pass: input.pass === true, supersedes_validation_id: metrics.supersedes_validation_id }),
    }, db);
    return { id, model_registry_id: modelId, validation_type: validationType, dataset_snapshot_id: snapshotId, pass: input.pass === true, executed_at: now, executed_by_user_id: actor.userId };
  }

  listValidationRuns(modelIdRaw: unknown) {
    const modelId = positiveId(modelIdRaw, 'model_registry_id');
    const model = this.registry(modelId);
    const db = getDatabase();
    const editable = (model.status === 'candidate' || model.status === 'validated') && !this.latestQualification(modelId)
      && !!db.prepare(`SELECT 1 FROM model_training_runs run JOIN users u ON u.id=run.created_by_user_id
          WHERE run.id=? AND run.process_code=? AND u.account_kind='human' AND u.id<>?`)
        .get(model.training_run_evidence_id, model.process_code, DATA_ENGINE_USER_ID);
    const seenTypes = new Set<string>();
    const seenSnapshots = new Set<string>();
    const human = db.prepare("SELECT 1 FROM users WHERE id=? AND account_kind='human' AND id<>?");
    return modelValidationRunRepository.listByModel(modelId).map(row => {
      const currentType = !seenTypes.has(row.validation_type);
      seenTypes.add(row.validation_type);
      const key = JSON.stringify([row.validation_type, row.dataset_snapshot_id]);
      const currentSnapshot = !seenSnapshots.has(key);
      seenSnapshots.add(key);
      const values = parseObject(row.metrics_json);
      const manual = !!row.executed_by_user_id && row.executed_by_user_id !== DATA_ENGINE_USER_ID &&
        !('engine_run_id' in values) && (!('validation_origin' in values) || values.validation_origin === 'MANUAL');
      const canCorrect = editable && currentType && manual && !!row.dataset_snapshot_id &&
        !!human.get(row.executed_by_user_id, DATA_ENGINE_USER_ID);
      return { ...row, current_for_snapshot: currentSnapshot, can_correct: canCorrect };
    });
  }
}

export const championChallengerService = new ChampionChallengerService();

export function isChampionDecision(value: unknown): value is ChampionChallengerAssessment['decision'] {
  return typeof value === 'string' && (CHAMPION_DECISIONS as readonly string[]).includes(value);
}

export function isChampionAction(value: unknown): value is ChampionAction {
  return typeof value === 'string' && (CHAMPION_ACTIONS as readonly string[]).includes(value);
}
