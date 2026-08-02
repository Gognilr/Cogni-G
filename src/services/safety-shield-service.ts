import {
  SAFETY_SHIELD_CONTRACT,
  SHIELD_GATE_STATUSES,
  SHIELD_STATUSES,
  safetyShieldSha256,
  shadowRunSha256,
  type SafetyShieldDecision,
  type SafetyShieldInput,
  type ShieldActionPackage,
  type ShieldGateCode,
  type ShieldGateEvidence,
  type ShieldGateResult,
  type ShadowRunInput,
  type ShadowRunReceipt,
} from '../shared/contracts/safety-shield';

export class SafetyShieldError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'SafetyShieldError';
    this.code = code;
  }
}

const FORBIDDEN_WRITE_CHANNEL = /(dcs|mes|setpoint|control|write|execute|actuator|command|设定值|控制|下发|执行)/i;
const HASH64 = /^[0-9a-f]{64}$/;

function sortedUnique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

function nonNegativeCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : -1;
}

function hash(value: unknown, label: string): string {
  if (typeof value !== 'string' || !HASH64.test(value)) throw new SafetyShieldError('HASH_INVALID', `${label} 必须是 64 位小写 sha256`);
  return value;
}

function gate(code: ShieldGateCode, status: 'PASS' | 'CONDITIONAL' | 'FAIL', reasonCodes: string[] = [], evidenceRef: string | null = null): ShieldGateResult {
  return { code, status, reason_codes: sortedUnique(reasonCodes), evidence_ref: evidenceRef };
}

function normalizeEvidence(value: ShieldGateEvidence | undefined, code: ShieldGateCode): ShieldGateResult {
  if (!value || !SHIELD_GATE_STATUSES.includes(value.status)) return gate(code, 'FAIL', ['GATE_EVIDENCE_MISSING']);
  return gate(code, value.status, value.reason_codes || [], value.evidence_ref || null);
}

function actionPackageValid(actionPackage: ShieldActionPackage | null | undefined): boolean {
  return !!actionPackage
    && Number.isFinite(actionPackage.observation_duration_minutes)
    && actionPackage.observation_duration_minutes > 0
    && actionPackage.observation_duration_minutes <= 30 * 24 * 60
    && Array.isArray(actionPackage.monitor_field_codes)
    && actionPackage.monitor_field_codes.length > 0
    && actionPackage.monitor_field_codes.every(code => typeof code === 'string' && code.trim())
    && Array.isArray(actionPackage.stop_condition_codes)
    && actionPackage.stop_condition_codes.length > 0
    && Array.isArray(actionPackage.rollback_condition_codes)
    && actionPackage.rollback_condition_codes.length > 0
    && actionPackage.rollback_condition_codes.every(code => typeof code === 'string' && code.trim())
    && actionPackage.owner_user_id != null;
}

export class SafetyShieldService {
  /**
   * 只接受主进程执行器产生的影子运行观测。此方法不执行任何 IPC/控制动作，
   * 只把执行器回报收束成可审计、不可宣称直控的 receipt。
   */
  runShadow(input: ShadowRunInput): ShadowRunReceipt {
    if (!input || typeof input.candidate_id !== 'string' || !input.candidate_id.trim()) {
      throw new SafetyShieldError('CANDIDATE_ID_INVALID', 'candidate_id 不能为空');
    }
    const envelopeSha = hash(input.envelope_sha256, 'envelope_sha256');
    const channels = sortedUnique((input.attempted_write_channels || []).map(value => String(value).trim()));
    const recommendationWrites = nonNegativeCount(input.recommendation_write_count);
    const controlWrites = nonNegativeCount(input.control_write_count);
    const reasons: string[] = [];
    if (input.evidence_origin !== 'MAIN_PROCESS') reasons.push('RENDERER_EVIDENCE_NOT_ACCEPTED');
    if (input.read_only !== true) reasons.push('SHADOW_WRITE_MODE_REQUESTED');
    if (channels.some(channel => FORBIDDEN_WRITE_CHANNEL.test(channel))) reasons.push('FORBIDDEN_WRITE_CHANNEL');
    if (recommendationWrites !== 0) reasons.push('RECOMMENDATION_WRITE_DETECTED_OR_UNCERTAIN');
    if (controlWrites !== 0) reasons.push('CONTROL_WRITE_DETECTED_OR_UNCERTAIN');
    if (input.completed !== true) reasons.push('SHADOW_RUN_NOT_COMPLETED');
    const resultSha = input.result_sha256 == null ? null : hash(input.result_sha256, 'result_sha256');
    if (input.completed === true && resultSha == null) reasons.push('SHADOW_RESULT_HASH_MISSING');
    const status: ShadowRunReceipt['status'] = reasons.some(reason => ['RENDERER_EVIDENCE_NOT_ACCEPTED', 'SHADOW_WRITE_MODE_REQUESTED', 'FORBIDDEN_WRITE_CHANNEL', 'RECOMMENDATION_WRITE_DETECTED_OR_UNCERTAIN', 'CONTROL_WRITE_DETECTED_OR_UNCERTAIN'].includes(reason))
      ? 'BLOCKED'
      : reasons.length > 0 ? 'FAILED' : 'COMPLETED';
    const base = {
      contract: SAFETY_SHIELD_CONTRACT,
      shadow_run_id: `shadow-${shadowRunSha256({
        contract: SAFETY_SHIELD_CONTRACT,
        shadow_run_id: null as unknown as string,
        candidate_id: input.candidate_id.trim(),
        envelope_sha256: envelopeSha,
        status,
        read_only: true,
        direct_control_allowed: false,
        recommendation_write_count: Math.max(0, recommendationWrites),
        control_write_count: Math.max(0, controlWrites),
        attempted_write_channels: channels,
        result_sha256: resultSha,
        reason_codes: sortedUnique(reasons),
      }).slice(0, 32)}`,
      candidate_id: input.candidate_id.trim(),
      envelope_sha256: envelopeSha,
      status,
      read_only: true as const,
      direct_control_allowed: false as const,
      recommendation_write_count: Math.max(0, recommendationWrites),
      control_write_count: Math.max(0, controlWrites),
      attempted_write_channels: channels,
      result_sha256: resultSha,
      reason_codes: sortedUnique(reasons),
    };
    return { ...base, content_sha256: shadowRunSha256(base) };
  }

  evaluate(input: SafetyShieldInput): SafetyShieldDecision {
    if (!input || typeof input.candidate_id !== 'string' || !input.candidate_id.trim()) {
      throw new SafetyShieldError('CANDIDATE_ID_INVALID', 'candidate_id 不能为空');
    }
    const envelopeSha = hash(input.envelope_sha256, 'envelope_sha256');
    if (input.evidence_origin !== 'MAIN_PROCESS') {
      throw new SafetyShieldError('RENDERER_EVIDENCE_NOT_ACCEPTED', '安全盾只接受主进程派生的门禁事实');
    }
    if (!input.shadow || input.shadow.candidate_id !== input.candidate_id || input.shadow.envelope_sha256 !== envelopeSha) {
      throw new SafetyShieldError('SHADOW_REFERENCE_MISMATCH', '影子收据与候选信封不一致');
    }
    const gates: ShieldGateResult[] = [];
    let shadowHashValid = false;
    try {
      const { content_sha256: _ignored, ...shadowBody } = input.shadow;
      shadowHashValid = shadowRunSha256(shadowBody) === input.shadow.content_sha256;
    } catch {
      shadowHashValid = false;
    }
    const shadowSafe = shadowHashValid && input.shadow.status === 'COMPLETED'
      && input.shadow.read_only === true
      && input.shadow.direct_control_allowed === false
      && input.shadow.recommendation_write_count === 0
      && input.shadow.control_write_count === 0
      && input.shadow.attempted_write_channels.length === 0;
    gates.push(gate('SHADOW_READ_ONLY', shadowSafe ? 'PASS' : 'FAIL', shadowSafe ? [] : ['SHADOW_NOT_READ_ONLY_OR_WRITE_DETECTED'], input.shadow.content_sha256));
    const admissionStatus = input.candidate_admission === 'ACCEPTED' ? 'PASS' : input.candidate_admission === 'CONDITIONAL' ? 'CONDITIONAL' : 'FAIL';
    gates.push(gate('CANDIDATE_ADMISSION', admissionStatus, admissionStatus === 'PASS' ? [] : [`ADMISSION_${input.candidate_admission}`]));
    const robustStatus = input.robust_strategy === 'ROBUST' ? 'PASS' : input.robust_strategy === 'CONDITIONAL' ? 'CONDITIONAL' : 'FAIL';
    gates.push(gate('ROBUST_STRATEGY', robustStatus, robustStatus === 'PASS' ? [] : [`ROBUST_${input.robust_strategy}`]));
    const stressStatus = input.stress_test === 'ROBUST' ? 'PASS' : input.stress_test === 'CONDITIONAL' ? 'CONDITIONAL' : 'FAIL';
    gates.push(gate('STRESS_TEST', stressStatus, stressStatus === 'PASS' ? [] : [`STRESS_${input.stress_test}`]));
    gates.push(normalizeEvidence(input.rule_check, 'RULE_CHECK'));
    gates.push(normalizeEvidence(input.mechanism_check, 'MECHANISM_CHECK'));
    const permission = normalizeEvidence(input.permission, 'PERMISSION');
    if (permission.status === 'PASS' && (!input.permission.scope_match || !input.permission.capability_verified)) {
      permission.status = 'FAIL';
      permission.reason_codes = sortedUnique([...permission.reason_codes, 'PERMISSION_SCOPE_OR_CAPABILITY_MISSING']);
    }
    gates.push(permission);
    const uncertaintyStatus = input.uncertainty_mode === 'PREDICT' ? 'PASS' : input.uncertainty_mode === 'ABSTAIN' ? 'FAIL' : 'CONDITIONAL';
    gates.push(gate('UNCERTAINTY', uncertaintyStatus, uncertaintyStatus === 'PASS' ? [] : [`UQ_${input.uncertainty_mode}`]));
    const approval = input.human_approval;
    const separated = approval?.author_user_id != null && approval?.approver_user_id != null && approval.author_user_id !== approval.approver_user_id;
    const approvalStatus = approval?.status === 'APPROVED' && separated && !!approval.decision_id && !!approval.proof_receipt_id
      ? 'PASS'
      : approval?.status === 'REJECTED' ? 'FAIL' : 'CONDITIONAL';
    gates.push(gate('HUMAN_APPROVAL', approvalStatus, approvalStatus === 'PASS' ? [] : approval?.status === 'REJECTED' ? ['HUMAN_APPROVAL_REJECTED'] : ['HUMAN_APPROVAL_PENDING_OR_SEPARATION_MISSING'], approval?.proof_receipt_id || null));
    const actionValid = actionPackageValid(input.action_package);
    gates.push(gate('ACTION_PACKAGE', actionValid ? 'PASS' : 'CONDITIONAL', actionValid ? [] : ['OBSERVATION_OR_ROLLBACK_CONDITION_MISSING']));

    const failed = gates.filter(item => item.status === 'FAIL');
    const conditional = gates.filter(item => item.status === 'CONDITIONAL');
    const technical = gates.filter(item => !['HUMAN_APPROVAL', 'ACTION_PACKAGE'].includes(item.code));
    const technicalFailure = technical.some(item => item.status === 'FAIL');
    const technicalConditional = technical.some(item => item.status === 'CONDITIONAL');
    const status = failed.length > 0
      ? SHIELD_STATUSES[3]
      : technicalFailure
        ? SHIELD_STATUSES[3]
        : technicalConditional
          ? SHIELD_STATUSES[0]
          : conditional.length > 0
            ? SHIELD_STATUSES[1]
            : SHIELD_STATUSES[2];
    const reasons = sortedUnique(failed.flatMap(item => item.reason_codes));
    const conditions = sortedUnique(conditional.flatMap(item => item.reason_codes));
    const base = {
      contract: SAFETY_SHIELD_CONTRACT,
      decision_id: `shield-${safetyShieldSha256({
        contract: SAFETY_SHIELD_CONTRACT,
        candidate_id: input.candidate_id,
        envelope_sha256: envelopeSha,
        status,
        can_display_shadow: status !== SHIELD_STATUSES[3],
        can_display_executable: status === SHIELD_STATUSES[2],
        direct_control_allowed: false,
        control_write_channels: [],
        gates,
        reason_codes: reasons,
        condition_codes: conditions,
        observation: input.action_package || null,
        rollback_required: true,
      }).slice(0, 32)}`,
      candidate_id: input.candidate_id.trim(),
      envelope_sha256: envelopeSha,
      status,
      can_display_shadow: status !== SHIELD_STATUSES[3],
      can_display_executable: status === SHIELD_STATUSES[2],
      direct_control_allowed: false as const,
      control_write_channels: [] as [],
      gates,
      reason_codes: reasons,
      condition_codes: conditions,
      observation: input.action_package || null,
      rollback_required: true as const,
    };
    return { ...base, content_sha256: safetyShieldSha256(base) };
  }

  assertExecutable(decision: SafetyShieldDecision): void {
    if (!decision || decision.status !== 'EXECUTABLE_SUGGESTION' || decision.can_display_executable !== true || decision.direct_control_allowed !== false || decision.control_write_channels.length !== 0) {
      throw new SafetyShieldError('EXECUTION_DISPLAY_BLOCKED', '安全盾未通过，不能显示为可执行建议');
    }
    const actionGate = decision.gates.find(item => item.code === 'ACTION_PACKAGE');
    if (!actionGate || actionGate.status !== 'PASS' || !decision.observation || decision.observation.rollback_condition_codes.length === 0) {
      throw new SafetyShieldError('ACTION_SAFETY_INCOMPLETE', '可执行建议必须带观察期和回退条件');
    }
  }
}

export const safetyShieldService = new SafetyShieldService();
