import type Database from 'better-sqlite3';
import { canonicalJson, contentSha256 } from '../shared/contracts/canonical-hash';
import {
  ADMISSION_CHECK_ORDER,
  ADMISSION_STATUSES,
  CANDIDATE_OOD_STATUSES,
  CANDIDATE_ADMISSION_CONTRACT,
  CANDIDATE_SOURCES,
  CVAR_STATUSES,
  DECISION_CANDIDATE_ENVELOPE_CONTRACT,
  candidateAdmissionSha256,
  decisionCandidateEnvelopeSha256,
  type CandidateAdmissionCheck,
  type AdmissionCheckCode,
  type AdmissionCheckStatus,
  type AdmissionStatus,
  type CandidateAdmissionDecision,
  type CandidateIndependentPrediction,
  type CandidateOodStatus,
  type CandidatePredictedOutcome,
  type DecisionCandidateEnvelope,
} from '../shared/contracts/candidate-admission';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { evaluate as evaluateEvidence, normalizeDims, type RawSevenDims } from './production-evidence-gate-service';
import { constraintCompilerService } from './constraint-compiler-service';
import type { ConstraintSet } from '../shared/contracts/constraint-set';
import type { GovernanceDuty, GovernanceScope } from './governance-service';

type DB = Database.Database;

export class CandidateAdmissionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CandidateAdmissionError';
    this.code = code;
  }
}

export interface CandidateProductionEvidence {
  snapshot_id: string;
  raw_dims: RawSevenDims;
  evidence_status?: string | null;
  evidence_refs?: string[];
}

export interface CandidateAdmissionInput {
  envelope: DecisionCandidateEnvelope;
  constraint_set: ConstraintSet;
  current_values?: Record<string, number>;
  independent_prediction?: CandidateIndependentPrediction | null;
  production_evidence?: CandidateProductionEvidence | null;
  existing_candidate_ids?: string[];
  peer_candidates?: DecisionCandidateEnvelope[];
  objective_senses?: Record<string, 'maximize' | 'minimize'>;
}

export interface CandidateAdmissionBatchInput {
  manifest_id: number;
  actor: { user_id?: number | null; name: string };
  /** 仅由主进程在治理校验后附加；renderer 的 IPC schema 不接受该字段。 */
  governance?: { grant_id: string; duty: GovernanceDuty; scope: GovernanceScope };
  candidates: CandidateAdmissionInput[];
}

export interface CandidateAdmissionBatchResult {
  contract: typeof CANDIDATE_ADMISSION_CONTRACT;
  manifest_id: number;
  process_code: string;
  feasible: boolean;
  accepted_count: number;
  conditional_count: number;
  rejected_count: number;
  no_feasible_reason_codes: string[];
  decisions: CandidateAdmissionDecision[];
}

export type CandidatePredictionResolver = (
  envelope: DecisionCandidateEnvelope,
) => Promise<import('../shared/contracts/candidate-admission').CandidateIndependentPrediction | null>;

interface ManifestRow {
  id: number;
  task_id: number | null;
  process_code?: string | null;
  evidence_snapshot_id: string | null;
}

interface SnapshotRow {
  id: string;
  task_id: number;
  process_code: string | null;
  evidence_status: string | null;
  data_grade: string | null;
  model_status: string | null;
  ood_status: string | null;
  rule_status: string | null;
  safety_status: string | null;
  economic_status: string | null;
  evidence_json: string | null;
  snapshot_status: string | null;
}

interface StoredAdmissionRow {
  admission_id: string;
  envelope_sha256: string;
  decision_json: string;
}

const HASH64 = /^[0-9a-f]{64}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function hash(value: unknown): boolean { return typeof value === 'string' && HASH64.test(value.toLowerCase()); }
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function uniqueSorted(values: string[]): string[] { return [...new Set(values.filter(Boolean))].sort(); }

function outcomeValues(value: unknown): Record<string, CandidatePredictedOutcome> {
  const source = object(value);
  if (!source) return {};
  const result: Record<string, CandidatePredictedOutcome> = {};
  for (const [key, raw] of Object.entries(source)) {
    const row = object(raw);
    if (!row || !finite(row.point) || typeof row.unit !== 'string' || !row.unit.trim()) continue;
    const normalized: CandidatePredictedOutcome = { point: row.point, unit: row.unit.trim() };
    if (row.lower !== undefined) normalized.lower = row.lower as number;
    if (row.upper !== undefined) normalized.upper = row.upper as number;
    result[key] = normalized;
  }
  return result;
}

function safeEnvelopeHash(envelope: DecisionCandidateEnvelope): string {
  try { return decisionCandidateEnvelopeSha256(envelope); } catch { return '0'.repeat(64); }
}

function readSnapshotEvidence(row: SnapshotRow): CandidateProductionEvidence {
  let parsed: Record<string, unknown> = {};
  try { parsed = row.evidence_json ? JSON.parse(row.evidence_json) as Record<string, unknown> : {}; } catch { parsed = {}; }
  const dims = object(parsed.dims) || object(object(parsed.evidence)?.dims) || {};
  const rawDims: RawSevenDims = {
    dataGrade: row.data_grade ?? (dims.dataGrade as string | null | undefined),
    modelStatus: row.model_status ?? (dims.modelStatus as string | null | undefined),
    ood: row.ood_status ?? (dims.ood as string | null | undefined),
    ruleVerdict: row.rule_status ?? (dims.ruleVerdict as string | null | undefined),
    ruleBlocked: dims.ruleBlocked === true,
    physicsCheckPassed: typeof dims.physicsCheckPassed === 'boolean' ? dims.physicsCheckPassed : null,
    safety: row.safety_status ?? (dims.safety as string | null | undefined),
    mv: (dims.mv as string | null | undefined),
    economic: row.economic_status ?? (dims.economic as string | null | undefined),
    hierarchicalDivergence: dims.hierarchicalDivergence === true,
    missingEvidence: Array.isArray(dims.missingEvidence) ? dims.missingEvidence.filter(item => typeof item === 'string') as string[] : undefined,
  };
  const refs = object(parsed.refs);
  return {
    snapshot_id: row.id,
    raw_dims: rawDims,
    evidence_status: row.evidence_status,
    evidence_refs: refs ? Object.keys(refs).sort() : [],
  };
}

function fieldConstraint(set: ConstraintSet, fieldCode: string): { unit: string | null; dimension: string | null } | null {
  const item = set.constraints.find(constraint => constraint.scope.field_codes.includes(fieldCode)
    && ['FIELD_SAFE_RANGE', 'INDUSTRIAL_LIMIT', 'EQUIPMENT_WORKSPACE'].includes(constraint.kind));
  return item ? { unit: item.unit, dimension: item.dimension } : null;
}

function valuesFromVariables(envelope: DecisionCandidateEnvelope): { values: Record<string, number>; baselines: Record<string, number>; duplicateFields: string[] } {
  const values: Record<string, number> = {};
  const baselines: Record<string, number> = {};
  const duplicateFields: string[] = [];
  for (const variable of Array.isArray(envelope.variables) ? envelope.variables : []) {
    if (typeof variable?.field_code !== 'string') continue;
    if (values[variable.field_code] !== undefined) duplicateFields.push(variable.field_code);
    if (finite(variable.to_value)) values[variable.field_code] = variable.to_value;
    if (finite(variable.from_value)) baselines[variable.field_code] = variable.from_value;
  }
  return { values, baselines, duplicateFields };
}

function isDominated(
  candidate: DecisionCandidateEnvelope,
  peers: DecisionCandidateEnvelope[],
  senses: Record<string, 'maximize' | 'minimize'>,
): boolean {
  const objectives = candidate.objective_values || {};
  for (const peer of peers) {
    if (peer.candidate_id === candidate.candidate_id) continue;
    const peerObjectives = peer.objective_values || {};
    const keys = Object.keys(objectives).filter(key => finite(objectives[key]) && finite(peerObjectives[key]));
    if (keys.length === 0) continue;
    let atLeastAsGood = true;
    let strictlyBetter = false;
    for (const key of keys) {
      const sense = senses[key] || 'maximize';
      const current = objectives[key];
      const other = peerObjectives[key];
      if (sense === 'maximize') {
        if (other < current) atLeastAsGood = false;
        if (other > current) strictlyBetter = true;
      } else {
        if (other > current) atLeastAsGood = false;
        if (other < current) strictlyBetter = true;
      }
    }
    if (atLeastAsGood && strictlyBetter) return true;
  }
  return false;
}

export class CandidateAdmissionService {
  constructor(private readonly database?: DB) {}

  private db(): DB { return this.database ?? getDatabase(); }

  /** 纯确定性候选准入；不写数据库、不接受 renderer 自报为生产证据。 */
  evaluate(input: CandidateAdmissionInput): CandidateAdmissionDecision {
    const envelope = input.envelope as DecisionCandidateEnvelope;
    const set = input.constraint_set;
    const checks: CandidateAdmissionCheck[] = [];
    const allReasons: string[] = [];
    const allConditions: string[] = [];
    const add = (code: AdmissionCheckCode, status: AdmissionCheckStatus, reasons: string[] = [], refs: string[] = []): void => {
      checks.push({ order: ADMISSION_CHECK_ORDER.indexOf(code) + 1, code, status, reason_codes: uniqueSorted(reasons), evidence_refs: uniqueSorted(refs) });
      allReasons.push(...(status === 'FAIL' ? reasons : []));
      allConditions.push(...(status === 'CONDITIONAL' ? reasons : []));
    };
    const envelopeHash = safeEnvelopeHash(envelope);
    const baseRefs = [text(envelope.snapshot_id), text(envelope.constraint_set_sha256)].filter(Boolean);
    const schemaReasons: string[] = [];
    if (envelope.contract !== DECISION_CANDIDATE_ENVELOPE_CONTRACT) schemaReasons.push('ENVELOPE_CONTRACT_INVALID');
    if (!ID_PATTERN.test(text(envelope.candidate_id))) schemaReasons.push('CANDIDATE_ID_INVALID');
    if (!(CANDIDATE_SOURCES as readonly string[]).includes(envelope.source)) schemaReasons.push('CANDIDATE_SOURCE_INVALID');
    if (!text(envelope.snapshot_id)) schemaReasons.push('SNAPSHOT_ID_MISSING');
    if (!text(envelope.process_code)) schemaReasons.push('PROCESS_CODE_MISSING');
    if (!Number.isSafeInteger(envelope.model_registry_id) || envelope.model_registry_id <= 0) schemaReasons.push('MODEL_REGISTRY_ID_INVALID');
    if (!hash(envelope.feature_schema_sha256)) schemaReasons.push('FEATURE_SCHEMA_HASH_INVALID');
    if (!hash(envelope.constraint_set_sha256)) schemaReasons.push('CONSTRAINT_SET_HASH_INVALID');
    if (!set || set.contract !== 'constraint_set.v2') schemaReasons.push('CONSTRAINT_SET_INVALID');
    if (set && set.content_sha256 !== envelope.constraint_set_sha256) schemaReasons.push('CONSTRAINT_SET_HASH_MISMATCH');
    if (set && set.process_code !== envelope.process_code) schemaReasons.push('CONSTRAINT_PROCESS_SCOPE_MISMATCH');
    const variableView = valuesFromVariables(envelope);
    if (variableView.duplicateFields.length > 0) schemaReasons.push(...variableView.duplicateFields.map(field => `DUPLICATE_VARIABLE:${field}`));
    if (!Array.isArray(envelope.variables) || envelope.variables.length === 0) schemaReasons.push('VARIABLES_EMPTY');
    for (const variable of Array.isArray(envelope.variables) ? envelope.variables : []) {
      if (!text(variable?.field_code)) schemaReasons.push('VARIABLE_FIELD_MISSING');
      if (!finite(variable?.from_value) || !finite(variable?.to_value)) schemaReasons.push(`VARIABLE_NON_FINITE:${text(variable?.field_code) || 'unknown'}`);
      if (!text(variable?.unit)) schemaReasons.push(`VARIABLE_UNIT_MISSING:${text(variable?.field_code) || 'unknown'}`);
      if (variable?.max_step !== undefined && (!finite(variable.max_step) || variable.max_step < 0)) schemaReasons.push(`VARIABLE_STEP_INVALID:${text(variable?.field_code) || 'unknown'}`);
      if (variable?.max_rate !== undefined && (!finite(variable.max_rate) || variable.max_rate < 0)) schemaReasons.push(`VARIABLE_RATE_INVALID:${text(variable?.field_code) || 'unknown'}`);
    }
    const outcomes = outcomeValues(envelope.predicted_outcomes);
    if (Object.keys(outcomes).length === 0) schemaReasons.push('PREDICTED_OUTCOMES_EMPTY');
    for (const [field, outcome] of Object.entries(outcomes)) {
      if (outcome.lower !== undefined && !finite(outcome.lower)) schemaReasons.push(`OUTCOME_LOWER_NON_FINITE:${field}`);
      if (outcome.upper !== undefined && !finite(outcome.upper)) schemaReasons.push(`OUTCOME_UPPER_NON_FINITE:${field}`);
      if (finite(outcome.lower) && finite(outcome.upper) && outcome.lower > outcome.upper) schemaReasons.push(`OUTCOME_INTERVAL_INVALID:${field}`);
    }
    if (!CANDIDATE_OOD_STATUSES.includes(envelope.ood)) schemaReasons.push('OOD_STATUS_INVALID');
    if (!CVAR_STATUSES.includes(envelope.cvar_status)) schemaReasons.push('CVAR_STATUS_INVALID');
    if (envelope.cvar !== undefined && envelope.cvar !== null && !finite(envelope.cvar)) schemaReasons.push('CVAR_NON_FINITE');
    for (const [key, value] of Object.entries(envelope.objective_values || {})) if (!finite(value)) schemaReasons.push(`OBJECTIVE_NON_FINITE:${key}`);
    add('SCHEMA_FINITE', schemaReasons.length > 0 ? 'FAIL' : 'PASS', uniqueSorted(schemaReasons), baseRefs);

    const mvReasons: string[] = [];
    for (const variable of Array.isArray(envelope.variables) ? envelope.variables : []) {
      if (!set?.mv_whitelist.includes(variable.field_code)) mvReasons.push(`NON_MV_FIELD:${variable.field_code}`);
    }
    if (!set?.mv_whitelist.length) mvReasons.push('MV_WHITELIST_MISSING');
    add('MV_WHITELIST', mvReasons.length > 0 ? 'FAIL' : 'PASS', mvReasons, baseRefs);

    const unitReasons: string[] = [];
    for (const variable of Array.isArray(envelope.variables) ? envelope.variables : []) {
      const meta = set ? fieldConstraint(set, variable.field_code) : null;
      if (!text(variable.unit)) unitReasons.push(`UNIT_MISSING:${variable.field_code}`);
      if (meta?.unit && meta.unit !== variable.unit) unitReasons.push(`UNIT_MISMATCH:${variable.field_code}`);
      if (!meta?.dimension) unitReasons.push(`DIMENSION_MISSING:${variable.field_code}`);
    }
    if (set?.failure_codes.some(code => code.startsWith('UNIT_MISSING:') || code.startsWith('DIMENSION_MISSING:'))) {
      unitReasons.push(...set.failure_codes.filter(code => code.startsWith('UNIT_MISSING:') || code.startsWith('DIMENSION_MISSING:')));
    }
    add('UNIT_DIMENSION', unitReasons.length > 0 ? 'FAIL' : 'PASS', unitReasons, baseRefs);

    const baselineValues: Record<string, number> = { ...(set?.current_values || {}), ...(input.current_values || {}) };
    for (const [field, value] of Object.entries(variableView.baselines)) if (!finite(baselineValues[field])) baselineValues[field] = value;
    const evaluation = set ? constraintCompilerService.evaluateCandidate(set, variableView.values, { currentValues: baselineValues }) : { passed: false, reasons: ['CONSTRAINT_SET_INVALID'], checked_constraint_ids: [], constraint_set_sha256: '' };
    const stepReasons = evaluation.reasons.filter(reason => reason.startsWith('STEP_') || reason.startsWith('SLOPE_'));
    for (const variable of Array.isArray(envelope.variables) ? envelope.variables : []) {
      const delta = Math.abs(variable.to_value - variable.from_value);
      if (variable.max_step !== undefined && finite(variable.max_step) && delta > variable.max_step) stepReasons.push(`STEP_LIMIT_EXCEEDED:${variable.field_code}`);
      if (variable.max_rate !== undefined && finite(variable.max_rate) && delta > variable.max_rate) stepReasons.push(`RATE_LIMIT_EXCEEDED:${variable.field_code}`);
    }
    add('STEP_RATE', stepReasons.length > 0 ? 'FAIL' : 'PASS', stepReasons, [...baseRefs, ...evaluation.checked_constraint_ids]);

    const workspaceReasons = evaluation.reasons.filter(reason => reason.startsWith('OUT_OF_BOUNDS:') || reason.startsWith('BOUNDS_MISSING:') || reason.startsWith('CONSTRAINT_CONFLICT:') || reason.startsWith('FIELD_SAFE_RANGE_') || reason.startsWith('INDUSTRIAL_') || reason.startsWith('EQUIPMENT_'));
    if (set?.failure_codes) workspaceReasons.push(...set.failure_codes.filter(code => code.startsWith('CONSTRAINT_CONFLICT:') || code.startsWith('BOUNDS_MISSING:') || code.startsWith('FIELD_SAFE_RANGE_') || code.startsWith('INDUSTRIAL_') || code.startsWith('EQUIPMENT_')));
    add('INDUSTRIAL_WORKSPACE', workspaceReasons.length > 0 ? 'FAIL' : 'PASS', workspaceReasons, [...baseRefs, ...evaluation.checked_constraint_ids]);

    const physicalReasons = evaluation.reasons.filter(reason => reason.startsWith('EXPRESSION_') || reason.startsWith('MONOTON') || reason.startsWith('MECHANISM_') || reason.startsWith('BALANCE_'));
    const unclassifiedHardFailures = (set?.failure_codes || []).filter(code => ![
      ...mvReasons, ...unitReasons, ...stepReasons, ...workspaceReasons,
    ].includes(code));
    physicalReasons.push(...unclassifiedHardFailures.filter(code => code !== 'MV_WHITELIST_MISSING'));
    add('PHYSICAL_MECHANISM', physicalReasons.length > 0 ? 'FAIL' : 'PASS', physicalReasons, [...baseRefs, ...evaluation.checked_constraint_ids]);

    const predictionReasons: string[] = [];
    const independent = input.independent_prediction;
    const independentOutcomes = outcomeValues(independent?.predicted_outcomes);
    if (!independent) predictionReasons.push('PREDICT_EPHEMERAL_MISSING');
    else {
      for (const [field, expected] of Object.entries(outcomes)) {
        const actual = independentOutcomes[field];
        if (!actual) predictionReasons.push(`PREDICT_EPHEMERAL_TARGET_MISSING:${field}`);
        else if (Math.abs(actual.point - expected.point) > 1e-9 * Math.max(1, Math.abs(expected.point), Math.abs(actual.point))) predictionReasons.push(`PREDICT_EPHEMERAL_MISMATCH:${field}`);
      }
    }
    add('PREDICT_EPHEMERAL', predictionReasons.length > 0 ? 'FAIL' : 'PASS', predictionReasons, baseRefs);

    const ood = independent?.ood || envelope.ood;
    const oodReasons: string[] = [];
    let oodStatus: AdmissionCheckStatus = 'PASS';
    if (ood === 'OUT_OF_DOMAIN') { oodStatus = 'FAIL'; oodReasons.push('OOD_OUT_OF_DOMAIN'); }
    else if (ood === 'NEAR_BOUNDARY') { oodStatus = 'CONDITIONAL'; oodReasons.push('OOD_NEAR_BOUNDARY'); }
    else if (ood === 'UNKNOWN') { oodStatus = 'CONDITIONAL'; oodReasons.push('OOD_UNKNOWN'); }
    add('OOD', oodStatus, oodReasons, baseRefs);

    const intervalReasons: string[] = [];
    let intervalStatus: AdmissionCheckStatus = 'PASS';
    if (!independent || independent.interval_available !== true) {
      intervalStatus = 'CONDITIONAL';
      intervalReasons.push('CONFORMAL_INTERVAL_UNAVAILABLE');
    } else {
      for (const [field, outcome] of Object.entries(independentOutcomes)) {
        if (outcome.lower === undefined || outcome.upper === undefined) intervalReasons.push(`CONFORMAL_INTERVAL_MISSING:${field}`);
      }
      if (intervalReasons.length > 0) intervalStatus = 'CONDITIONAL';
    }
    add('CONFORMAL_INTERVAL', intervalStatus, intervalReasons, baseRefs);

    const cvarReasons: string[] = [];
    let cvarStatus: AdmissionCheckStatus = 'PASS';
    const cvarValue = independent?.cvar ?? envelope.cvar;
    const cvarAvailability = independent?.cvar_status || envelope.cvar_status;
    if (cvarAvailability !== 'CALIBRATED' || !finite(cvarValue)) {
      cvarStatus = 'CONDITIONAL';
      cvarReasons.push('RISK_UNAVAILABLE');
    }
    add('CVAR', cvarStatus, cvarReasons, baseRefs);

    const evidenceReasons: string[] = [];
    let evidenceStatus: AdmissionCheckStatus = 'FAIL';
    const evidence = input.production_evidence;
    if (!evidence || evidence.snapshot_id !== envelope.snapshot_id) evidenceReasons.push('PRODUCTION_EVIDENCE_SNAPSHOT_MISMATCH');
    else {
      const rawDims: RawSevenDims = { ...evidence.raw_dims };
      if (independent?.ood) rawDims.ood = independent.ood;
      if (!rawDims.mv && mvReasons.length === 0) rawDims.mv = 'MV_ACTIONABLE';
      if (!rawDims.safety && workspaceReasons.length === 0) rawDims.safety = 'WITHIN';
      const verdict = evaluateEvidence(normalizeDims(rawDims));
      evidenceReasons.push(...verdict.reasons.map(reason => reason.code));
      evidenceReasons.push(...verdict.conditions, ...verdict.experimental);
      evidenceStatus = verdict.status === 'BLOCKED' ? 'FAIL' : verdict.status === 'QUALIFIED' ? 'PASS' : 'CONDITIONAL';
    }
    add('PRODUCTION_EVIDENCE', evidenceStatus, evidenceReasons, [...baseRefs, ...(evidence?.evidence_refs || [])]);

    const duplicateReasons: string[] = [];
    if ((input.existing_candidate_ids || []).includes(envelope.candidate_id)) duplicateReasons.push('DUPLICATE_CANDIDATE_ID');
    add('DUPLICATE', duplicateReasons.length > 0 ? 'FAIL' : 'PASS', duplicateReasons, baseRefs);

    const dominated = isDominated(envelope, input.peer_candidates || [], input.objective_senses || {});
    add('NON_DOMINATED', dominated ? 'FAIL' : 'PASS', dominated ? ['DOMINATED_CANDIDATE'] : [], baseRefs);

    const failed = checks.filter(check => check.status === 'FAIL');
    const conditional = checks.filter(check => check.status === 'CONDITIONAL');
    const status: AdmissionStatus = failed.length > 0 ? 'REJECTED' : conditional.length > 0 ? 'CONDITIONAL' : 'ACCEPTED';
    const reasonCodes = uniqueSorted(failed.flatMap(check => check.reason_codes));
    const conditionCodes = uniqueSorted(conditional.flatMap(check => check.reason_codes));
    const decisionBase = {
      contract: CANDIDATE_ADMISSION_CONTRACT,
      candidate_id: text(envelope.candidate_id),
      envelope_sha256: envelopeHash,
      constraint_set_sha256: text(envelope.constraint_set_sha256),
      snapshot_id: text(envelope.snapshot_id),
      process_code: text(envelope.process_code),
      status,
      reason_codes: reasonCodes,
      condition_codes: conditionCodes,
      checks: checks.sort((a, b) => a.order - b.order),
    } as const;
    const admissionId = `ca-${candidateAdmissionSha256(decisionBase).slice(0, 32)}`;
    return {
      ...decisionBase,
      admission_id: admissionId,
      created_at: new Date().toISOString(),
    };
  }

  /**
   * 由主进程把 resolver 绑定到 `mlBridgeService.predictEphemeral` 后调用。
   * resolver 的结果才是独立复核证据；renderer 传入的 envelope 预测值只用于比对，
   * 不会被直接当作通过凭据。
   */
  async admitBatchWithPredictor(
    input: CandidateAdmissionBatchInput,
    resolver: CandidatePredictionResolver,
    database?: DB,
    beforePersist?: () => void,
  ): Promise<CandidateAdmissionBatchResult> {
    const candidates: CandidateAdmissionInput[] = [];
    for (const candidate of input.candidates) {
      let independentPrediction: CandidateAdmissionInput['independent_prediction'] = null;
      try { independentPrediction = await resolver(candidate.envelope); } catch { independentPrediction = null; }
      candidates.push({ ...candidate, independent_prediction: independentPrediction });
    }
    beforePersist?.();
    return this.admitBatch({ ...input, candidates }, database);
  }

  /** 按同一 manifest 批量评估并将每个候选追加到准入账；同内容重复调用幂等。 */
  admitBatch(input: CandidateAdmissionBatchInput, database?: DB): CandidateAdmissionBatchResult {
    const db = database ?? this.db();
    if (!Number.isSafeInteger(input.manifest_id) || input.manifest_id <= 0) throw new CandidateAdmissionError('INVALID_MANIFEST_ID', 'manifest_id 必须是正整数');
    const actorName = text(input.actor?.name);
    if (!actorName) throw new CandidateAdmissionError('ACTOR_REQUIRED', 'actor.name 不能为空');
    if (!Array.isArray(input.candidates) || input.candidates.length === 0 || input.candidates.length > 500) throw new CandidateAdmissionError('CANDIDATES_INVALID', '候选数量必须在 1–500 之间');
    const manifest = db.prepare(`SELECT m.id,m.task_id,m.evidence_snapshot_id,t.process_code
      FROM decision_run_manifests m LEFT JOIN analysis_tasks t ON t.id=m.task_id WHERE m.id=?`).get(input.manifest_id) as ManifestRow | undefined;
    if (!manifest) throw new CandidateAdmissionError('MANIFEST_NOT_FOUND', `运行清单 ${input.manifest_id} 不存在`);
    const processCode = text(manifest.process_code);
    if (!processCode || !manifest.evidence_snapshot_id) throw new CandidateAdmissionError('MANIFEST_SCOPE_INCOMPLETE', '运行清单必须绑定 task/process/evidence snapshot');
    const snapshot = db.prepare(`SELECT id,task_id,process_code,evidence_status,data_grade,model_status,ood_status,
      rule_status,safety_status,economic_status,evidence_json,snapshot_status
      FROM production_evidence_snapshots WHERE id=?`).get(manifest.evidence_snapshot_id) as SnapshotRow | undefined;
    if (!snapshot || snapshot.snapshot_status !== 'VALID' || snapshot.task_id !== manifest.task_id || text(snapshot.process_code) !== processCode) {
      throw new CandidateAdmissionError('PRODUCTION_EVIDENCE_INVALID', 'manifest 绑定的生产证据快照无效或作用域不一致');
    }
    const serverEvidence = readSnapshotEvidence(snapshot);
    const decisions = input.candidates.map(candidateInput => {
      if (candidateInput.envelope.snapshot_id !== manifest.evidence_snapshot_id || candidateInput.envelope.process_code !== processCode) {
        throw new CandidateAdmissionError('CANDIDATE_SCOPE_MISMATCH', `候选 ${text(candidateInput.envelope.candidate_id) || '<unknown>'} 与 manifest 作用域不一致`);
      }
      return this.evaluate({ ...candidateInput, production_evidence: serverEvidence });
    });
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get();
    if (!table) throw new CandidateAdmissionError('ADMISSION_SCHEMA_MISSING', '候选准入账尚未迁移到当前版本');
    const persisted = db.transaction(() => decisions.map((decision, index) => this.persistDecision(
      db, input.manifest_id, input.candidates[index].envelope, decision, actorName,
      input.actor.user_id ?? null, input.governance,
    )))();
    const accepted = persisted.filter(item => item.status === 'ACCEPTED').length;
    const conditional = persisted.filter(item => item.status === 'CONDITIONAL').length;
    const rejected = persisted.length - accepted - conditional;
    const noFeasibleReasons = uniqueSorted(persisted.filter(item => item.status === 'REJECTED').flatMap(item => item.reason_codes));
    return {
      contract: CANDIDATE_ADMISSION_CONTRACT,
      manifest_id: input.manifest_id,
      process_code: processCode,
      feasible: accepted + conditional > 0,
      accepted_count: accepted,
      conditional_count: conditional,
      rejected_count: rejected,
      no_feasible_reason_codes: accepted + conditional > 0 ? [] : noFeasibleReasons.length > 0 ? noFeasibleReasons : ['NO_FEASIBLE_CANDIDATE'],
      decisions: persisted,
    };
  }

  private persistDecision(
    db: DB,
    manifestId: number,
    envelope: DecisionCandidateEnvelope,
    decision: CandidateAdmissionDecision,
    actorName: string,
    actorUserId: number | null,
    governance?: CandidateAdmissionBatchInput['governance'],
  ): CandidateAdmissionDecision {
    const envelopeSha = safeEnvelopeHash(envelope);
    const existing = db.prepare(`SELECT admission_id,envelope_sha256,decision_json FROM decision_candidate_admissions
      WHERE manifest_id=? AND candidate_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(manifestId, text(envelope.candidate_id)) as StoredAdmissionRow | undefined;
    if (existing) {
      if (existing.envelope_sha256 !== envelopeSha) throw new CandidateAdmissionError('CANDIDATE_ID_REUSE', `候选 ID ${text(envelope.candidate_id)} 已绑定其他信封`);
      try { return JSON.parse(existing.decision_json) as CandidateAdmissionDecision; }
      catch { throw new CandidateAdmissionError('ADMISSION_RECORD_CORRUPTED', `候选 ${text(envelope.candidate_id)} 的准入记录不可解析`); }
    }
    const now = decision.created_at;
    const decisionJson = canonicalJson(decision);
    const envelopeJson = canonicalJson(envelope);
    const decisionHash = contentSha256(decision);
    db.prepare(`INSERT INTO decision_candidate_admissions
      (admission_id,manifest_id,candidate_id,process_code,snapshot_id,source,envelope_sha256,
       constraint_set_sha256,status,reason_codes_json,checks_json,envelope_json,decision_json,
       decision_sha256,created_by_user_id,created_by_name,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      decision.admission_id, manifestId, decision.candidate_id, decision.process_code, decision.snapshot_id,
      envelope.source, envelopeSha, decision.constraint_set_sha256, decision.status,
      canonicalJson(decision.reason_codes), canonicalJson(decision.checks), envelopeJson, decisionJson,
      decisionHash, actorUserId, actorName, now,
    );
    auditRepository.writeAuditLog({
      action_code: 'CANDIDATE_ADMISSION_RECORDED',
      action_target_type: 'decision_candidate_admission',
      action_target_uuid: decision.admission_id,
      operator_name: actorName,
      detail_json: canonicalJson({
        manifest_id: manifestId,
        candidate_id: decision.candidate_id,
        status: decision.status,
        reason_codes: decision.reason_codes,
        envelope_sha256: envelopeSha,
        decision_sha256: decisionHash,
        actor_user_id: actorUserId,
        governance: governance ? {
          grant_id: governance.grant_id,
          duty: governance.duty,
          scope: governance.scope,
        } : null,
      }),
    }, db);
    return decision;
  }
}

export const candidateAdmissionService = new CandidateAdmissionService();
