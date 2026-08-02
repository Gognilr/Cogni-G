import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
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
  'VALIDATION_ACTOR_NOT_INDEPENDENT',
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

function activeCriteria(): ChampionChallengerCriteria {
  // H6 thresholds are a versioned contract, not renderer-supplied knobs. A caller
  // cannot loosen a gate after seeing the candidate metrics.
  return { ...DEFAULT_CHAMPION_CRITERIA };
}

export interface ChampionEvaluateOptions {
  champion_model_registry_id?: unknown;
  actor?: ModelRegistryActor;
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
  ): { gate: ChampionGateResult; reasons: string[]; metrics: Record<string, unknown> } {
    const reasons: string[] = [];
    const metrics = parseObject(fact?.metrics_json);
    const reference = typeof fact?.dataset_snapshot_id === 'string' && fact.dataset_snapshot_id.trim()
      ? fact.dataset_snapshot_id.trim() : null;
    if (!fact || fact.pass !== 1 || !reference) reasons.push(reason);
    const trainer = this.trainerUserId(model);
    if (!fact?.executed_by_user_id || !Number.isSafeInteger(fact.executed_by_user_id)
      || (trainer !== null && fact.executed_by_user_id === trainer)) {
      reasons.push('VALIDATION_ACTOR_NOT_INDEPENDENT');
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
    if (candidate.status !== 'approved') reasons.push('CANDIDATE_NOT_APPROVED');
    if (!champion) {
      gateResults.champion = { passed: false, evidence_reference: null, metrics: {} };
      reasons.push('NO_ACTIVE_CHAMPION');
    } else {
      gateResults.champion = { passed: true, evidence_reference: String(champion.id), metrics: { status: champion.status } };
    }

    const candidateFacts = this.validationFacts(candidate);
    const championFacts = champion ? this.validationFacts(champion) : null;
    const batch = this.factGate(candidate, candidateFacts.BATCH_HOLDOUT, 'BATCH_HOLDOUT_EVIDENCE_MISSING');
    const time = this.factGate(candidate, candidateFacts.TIME_HOLDOUT, 'TIME_HOLDOUT_EVIDENCE_MISSING');
    const engineering = this.factGate(candidate, candidateFacts.ENGINEERING_TOLERANCE, 'ENGINEERING_TOLERANCE_EVIDENCE_MISSING');
    gateResults.batch_holdout = batch.gate; gateResults.time_holdout = time.gate; gateResults.engineering_tolerance = engineering.gate;
    reasons.push(...batch.reasons, ...time.reasons, ...engineering.reasons);

    const oodFact = this.factGate(candidate, candidateFacts.OOD, 'OOD_EVIDENCE_MISSING');
    const oodRate = metricNumber(oodFact.metrics, 'observed_ood_rate', 'ood_rate');
    const oodPassed = oodFact.gate.passed && oodRate !== null && oodRate <= criteria.max_ood_rate;
    gateResults.ood = { ...oodFact.gate, passed: oodPassed, metrics: { ...oodFact.gate.metrics, observed_ood_rate: oodRate, max_ood_rate: criteria.max_ood_rate } };
    reasons.push(...oodFact.reasons);
    if (!oodPassed && oodFact.reasons.length === 0) reasons.push('OOD_LIMIT_EXCEEDED');

    const shadowFact = this.factGate(candidate, candidateFacts.SHADOW, 'SHADOW_EVIDENCE_MISSING');
    const shadowSamples = metricNumber(shadowFact.metrics, 'sample_count', 'n', 'observations');
    const shadowFailureRate = metricNumber(shadowFact.metrics, 'failure_rate', 'shadow_failure_rate');
    const constraintRate = metricNumber(shadowFact.metrics, 'constraint_violation_rate', 'constraint_violations_rate');
    const sameSnapshot = metricBoolean(shadowFact.metrics, 'same_snapshot', 'snapshot_match') === true;
    const recommendationsWritten = metricNumber(shadowFact.metrics, 'recommendations_written', 'recommendation_writes');
    const shadowPassed = shadowFact.gate.passed && shadowSamples !== null && shadowSamples >= criteria.min_shadow_samples
      && shadowFailureRate !== null && shadowFailureRate <= criteria.max_shadow_failure_rate && sameSnapshot
      && recommendationsWritten === 0;
    gateResults.shadow = { ...shadowFact.gate, passed: shadowPassed, metrics: {
      ...shadowFact.gate.metrics, sample_count: shadowSamples, min_shadow_samples: criteria.min_shadow_samples,
      failure_rate: shadowFailureRate, max_shadow_failure_rate: criteria.max_shadow_failure_rate,
      same_snapshot: sameSnapshot, recommendations_written: recommendationsWritten,
    } };
    reasons.push(...shadowFact.reasons);
    if (!sameSnapshot && shadowFact.reasons.length === 0) reasons.push('SHADOW_SNAPSHOT_MISMATCH');
    if (recommendationsWritten !== null && recommendationsWritten > 0) reasons.push('SHADOW_RECOMMENDATION_WRITE');
    if (!shadowPassed && shadowFact.reasons.length === 0 && shadowSamples !== null && shadowSamples < criteria.min_shadow_samples) reasons.push('SHADOW_SAMPLE_INSUFFICIENT');
    if (!shadowPassed && shadowFact.reasons.length === 0 && shadowFailureRate !== null && shadowFailureRate > criteria.max_shadow_failure_rate) reasons.push('SHADOW_FAILURE_RATE_EXCEEDED');

    const constraintsPassed = constraintRate !== null && constraintRate <= criteria.max_constraint_violation_rate;
    gateResults.constraints = { passed: shadowFact.gate.passed && constraintsPassed, evidence_reference: shadowFact.gate.evidence_reference, metrics: {
      constraint_violation_rate: constraintRate, max_constraint_violation_rate: criteria.max_constraint_violation_rate,
    } };
    if (!constraintsPassed) reasons.push('CONSTRAINT_VIOLATION_LIMIT_EXCEEDED');

    const candidateMae = targetMetrics(batch.metrics, 'mae');
    const championMae = championFacts ? targetMetrics(parseObject(championFacts.BATCH_HOLDOUT?.metrics_json), 'mae') : {};
    const comparedTargets = Object.keys(candidateMae).filter(target => Object.prototype.hasOwnProperty.call(championMae, target));
    const regressions = comparedTargets.filter(target => candidateMae[target] > championMae[target] * (1 + criteria.max_regression_ratio));
    const comparisonPassed = !!champion && comparedTargets.length > 0 && regressions.length === 0;
    gateResults.comparison = { passed: comparisonPassed, evidence_reference: batch.gate.evidence_reference, metrics: {
      candidate_mae_by_target: candidateMae, champion_mae_by_target: championMae,
      compared_targets: comparedTargets, regressed_targets: regressions, max_regression_ratio: criteria.max_regression_ratio,
    } };
    if (!comparisonPassed) reasons.push(regressions.length > 0 ? 'CHALLENGER_REGRESSION' : 'COMPARISON_METRICS_MISSING');

    const uniqueReasons = [...new Set(reasons)];
    const allGatesPassed = Object.values(gateResults).every(gate => gate.passed);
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
}

export const championChallengerService = new ChampionChallengerService();

export function isChampionDecision(value: unknown): value is ChampionChallengerAssessment['decision'] {
  return typeof value === 'string' && (CHAMPION_DECISIONS as readonly string[]).includes(value);
}

export function isChampionAction(value: unknown): value is ChampionAction {
  return typeof value === 'string' && (CHAMPION_ACTIONS as readonly string[]).includes(value);
}
