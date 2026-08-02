import {
  FIELD_ACCEPTANCE_CONTRACT,
  fieldAcceptanceSha256,
  type FieldAcceptanceCase,
  type FieldAcceptanceInput,
  type FieldAcceptanceResult,
  type FieldAcceptanceSignoff,
  type FieldAcceptanceTestEvidence,
} from '../shared/contracts/field-acceptance';

export class FieldAcceptanceError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'FieldAcceptanceError';
    this.code = code;
  }
}

function clean(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function sortedUnique(values: readonly string[]): string[] { return [...new Set(values.map(clean).filter(Boolean))].sort(); }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function nonNegativeInteger(value: unknown): boolean { return Number.isInteger(value) && Number(value) >= 0; }
function mean(values: number[]): number { return values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(12)) : 0; }
function requireText(value: unknown, code: string, label: string): string {
  const normalized = clean(value);
  if (!normalized) throw new FieldAcceptanceError(code, `${label} 不能为空`);
  return normalized;
}

function validateSignoff(signoff: FieldAcceptanceSignoff): void {
  requireText(signoff.user_id, 'SIGNOFF_USER_REQUIRED', 'signoff.user_id');
  requireText(signoff.evidence_ref, 'SIGNOFF_EVIDENCE_REQUIRED', 'signoff.evidence_ref');
  if (!['PROJECT_OWNER', 'PROCESS_OWNER'].includes(signoff.role)) throw new FieldAcceptanceError('SIGNOFF_ROLE_INVALID', '签字角色无效');
  const signedAt = requireText(signoff.signed_at, 'SIGNOFF_TIME_REQUIRED', 'signoff.signed_at');
  if (!Number.isFinite(Date.parse(signedAt))) throw new FieldAcceptanceError('SIGNOFF_TIME_INVALID', '签字时间无效');
}

function validateAcceptanceTest(value: unknown, label: 'FAT' | 'SAT'): FieldAcceptanceTestEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FieldAcceptanceError('FAT_SAT_EVIDENCE_REQUIRED', `${label} 验收证据必须是对象`);
  const raw = value as Record<string, unknown>;
  const status = raw.status;
  const statuses = ['PASS', 'CONDITIONAL', 'BLOCKED', 'PENDING_EXTERNAL_EXECUTION'] as const;
  if (typeof status !== 'string' || !statuses.includes(status as typeof statuses[number])) throw new FieldAcceptanceError(`${label}_STATUS_INVALID`, `${label} 验收状态无效`);
  const siteRef = requireText(raw.site_ref, `${label}_SITE_REQUIRED`, `${label}.site_ref`);
  const evidenceRef = requireText(raw.evidence_ref, `${label}_EVIDENCE_REQUIRED`, `${label}.evidence_ref`);
  const executedAt = raw.executed_at == null ? null : requireText(raw.executed_at, `${label}_TIME_REQUIRED`, `${label}.executed_at`);
  if (executedAt !== null && !Number.isFinite(Date.parse(executedAt))) throw new FieldAcceptanceError(`${label}_TIME_INVALID`, `${label}.executed_at 无效`);
  if (status === 'PASS' && executedAt === null) throw new FieldAcceptanceError(`${label}_TIME_REQUIRED`, `${label} 通过时必须有执行时间`);
  return { status: status as FieldAcceptanceTestEvidence['status'], site_ref: siteRef, executed_at: executedAt, evidence_ref: evidenceRef };
}

function validateCase(item: FieldAcceptanceCase): void {
  const id = requireText(item.case_id, 'CASE_ID_REQUIRED', 'case_id');
  requireText(item.process_code, 'CASE_PROCESS_REQUIRED', `${id}.process_code`);
  requireText(item.source_ref, 'CASE_SOURCE_REQUIRED', `${id}.source_ref`);
  if (!['QUALITY_VARIATION', 'ENERGY_INTENSITY', 'CONSTRAINT_NEAR_MISS', 'ROOT_CAUSE', 'OTHER'].includes(item.problem_type)) throw new FieldAcceptanceError('PROBLEM_TYPE_INVALID', `${id} problem_type 无效`);
  for (const [label, values] of [['production_batch_ids', item.production_batch_ids], ['evidence_snapshot_ids', item.evidence_snapshot_ids], ['recommendation_ids', item.recommendation_ids]] as const) {
    if (!Array.isArray(values) || values.length === 0 || values.some(value => !clean(value))) throw new FieldAcceptanceError('CASE_REF_REQUIRED', `${id}.${label} 必须有真实引用`);
  }
  if (!finite(item.completion_minutes) || item.completion_minutes < 0 || !nonNegativeInteger(item.help_requests) || !nonNegativeInteger(item.false_positive_count) || !nonNegativeInteger(item.false_negative_count)) throw new FieldAcceptanceError('CASE_METRICS_INVALID', `${id} 现场指标无效`);
  if (!['ACCEPTED', 'REJECTED', 'OVERRIDDEN', 'NOT_APPLICABLE'].includes(item.adoption)) throw new FieldAcceptanceError('ADOPTION_INVALID', `${id} adoption 无效`);
  if (typeof item.rollback_performed !== 'boolean') throw new FieldAcceptanceError('CASE_ROLLBACK_FLAG_INVALID', `${id} rollback_performed 必须是布尔值`);
  if (!['PASS', 'CONDITIONAL', 'BLOCKED'].includes(item.constraint_status)) throw new FieldAcceptanceError('CONSTRAINT_STATUS_INVALID', `${id} constraint_status 无效`);
  if (item.benefit_value != null && (!finite(item.benefit_value) || !requireText(item.benefit_unit, 'BENEFIT_UNIT_REQUIRED', `${id}.benefit_unit`) || !requireText(item.benefit_source_ref, 'BENEFIT_SOURCE_REQUIRED', `${id}.benefit_source_ref`))) throw new FieldAcceptanceError('BENEFIT_INVALID', `${id} 收益证据无效`);
}

export class FieldAcceptanceService {
  evaluate(input: FieldAcceptanceInput): FieldAcceptanceResult {
    if (!input || input.contract && input.contract !== FIELD_ACCEPTANCE_CONTRACT) throw new FieldAcceptanceError('CONTRACT_INVALID', '现场验收契约版本不支持');
    const acceptanceId = requireText(input.acceptance_id, 'ACCEPTANCE_ID_REQUIRED', 'acceptance_id');
    const pilotId = requireText(input.o6_pilot_id, 'O6_PILOT_REQUIRED', 'o6_pilot_id');
    if (input.product_claim_requested !== undefined && typeof input.product_claim_requested !== 'boolean') throw new FieldAcceptanceError('PRODUCT_CLAIM_FLAG_INVALID', 'product_claim_requested 必须是布尔值');
    if (!input.fat_sat || typeof input.fat_sat !== 'object' || Array.isArray(input.fat_sat)) throw new FieldAcceptanceError('FAT_SAT_EVIDENCE_REQUIRED', 'fat_sat 必须同时包含 FAT 和 SAT 证据');
    const fat = validateAcceptanceTest(input.fat_sat.fat, 'FAT');
    const sat = validateAcceptanceTest(input.fat_sat.sat, 'SAT');
    if (!['SIGNED', 'REVIEW_REQUIRED', 'NO_FIELD_CONCLUSION', 'SHADOW_ONLY', 'BLOCKED'].includes(input.o6_status)) throw new FieldAcceptanceError('O6_STATUS_INVALID', 'o6_status 无效');
    if (!['REAL_PRODUCTION', 'SYNTHETIC', 'MIXED'].includes(input.data_origin)) throw new FieldAcceptanceError('DATA_ORIGIN_INVALID', 'data_origin 无效');
    if (!Array.isArray(input.cases) || input.cases.length === 0 || input.cases.length > 1000) throw new FieldAcceptanceError('CASES_INVALID', 'cases 必须为 1–1000 条');
    const cases = [...input.cases].sort((a, b) => clean(a.case_id).localeCompare(clean(b.case_id)));
    const ids = new Set<string>();
    for (const item of cases) {
      validateCase(item);
      const id = clean(item.case_id);
      if (ids.has(id)) throw new FieldAcceptanceError('CASE_DUPLICATE', `case ${id} 重复`);
      ids.add(id);
    }
    const processCodes = sortedUnique(cases.map(item => item.process_code));
    if (processCodes.length !== 1) throw new FieldAcceptanceError('CASE_PROCESS_SCOPE_MISMATCH', '同一验收包的案例必须属于同一 process_code');
    const problemTypes = sortedUnique(cases.map(item => item.problem_type)) as FieldAcceptanceResult['problem_types'];
    if (typeof input.real_environment_confirmed !== 'boolean') throw new FieldAcceptanceError('REAL_ENVIRONMENT_FLAG_INVALID', 'real_environment_confirmed 必须是布尔值');
    const blockers: string[] = [];
    if (input.data_origin !== 'REAL_PRODUCTION') blockers.push('DATA_ORIGIN_NOT_REAL_PRODUCTION');
    if (input.real_environment_confirmed !== true) blockers.push('REAL_ENVIRONMENT_CONFIRMATION_REQUIRED');
    if (fat.status !== 'PASS') blockers.push('FAT_NOT_PASSED');
    if (sat.status !== 'PASS') blockers.push('SAT_NOT_PASSED');
    if (input.o6_status !== 'SIGNED') blockers.push('O6_PILOT_NOT_SIGNED');
    if (problemTypes.length < 3) blockers.push('THREE_PROBLEM_TYPES_REQUIRED');
    if (cases.some(item => item.constraint_status === 'BLOCKED')) blockers.push('CONSTRAINT_BLOCKED_CASE');
    const signoffs = Array.isArray(input.signoffs) ? input.signoffs.slice().sort((a, b) => `${a.role}\u0000${a.user_id}`.localeCompare(`${b.role}\u0000${b.user_id}`)) : [];
    for (const signoff of signoffs) validateSignoff(signoff);
    const projectOwner = signoffs.find(signoff => signoff.role === 'PROJECT_OWNER');
    const processOwner = signoffs.find(signoff => signoff.role === 'PROCESS_OWNER');
    if (!projectOwner || !processOwner) blockers.push('FIELD_SIGNOFF_REQUIRED');
    else if (projectOwner.user_id === processOwner.user_id) blockers.push('INDEPENDENT_SIGNOFF_REQUIRED');
    const blocked = cases.some(item => item.constraint_status === 'BLOCKED') && input.product_claim_requested === true;
    if (blocked) blockers.push('PRODUCT_CLAIM_BLOCKED');
    const status: FieldAcceptanceResult['status'] = blocked ? 'BLOCKED' : blockers.length ? 'NO_FIELD_CONCLUSION' : 'SIGNED';
    const base = {
      contract: FIELD_ACCEPTANCE_CONTRACT,
      acceptance_id: acceptanceId,
      o6_pilot_id: pilotId,
      process_code: processCodes[0],
      status,
      claim_status: status === 'SIGNED' ? 'PRODUCT_CLAIM_ALLOWED' as const : input.product_claim_requested === true ? 'NO_FIELD_CONCLUSION' as const : 'REPORT_ONLY' as const,
      claim_block_reasons: [...new Set(blockers)].sort(),
      fat_sat: { fat, sat },
      problem_types: problemTypes,
      case_count: cases.length,
      summary: {
        mean_completion_minutes: mean(cases.map(item => item.completion_minutes)),
        mean_help_requests: mean(cases.map(item => item.help_requests)),
        false_positive_count: cases.reduce((sum, item) => sum + item.false_positive_count, 0),
        false_negative_count: cases.reduce((sum, item) => sum + item.false_negative_count, 0),
        adopted_count: cases.filter(item => item.adoption === 'ACCEPTED').length,
        rejected_count: cases.filter(item => item.adoption === 'REJECTED').length,
        overridden_count: cases.filter(item => item.adoption === 'OVERRIDDEN').length,
        rollback_count: cases.filter(item => item.rollback_performed).length,
        constraint_blocked_count: cases.filter(item => item.constraint_status === 'BLOCKED').length,
        benefit_observation_count: cases.filter(item => item.benefit_value != null).length,
      },
      signoff_user_ids: sortedUnique(signoffs.map(signoff => signoff.user_id)),
    } satisfies Omit<FieldAcceptanceResult, 'content_sha256'>;
    return { ...base, content_sha256: fieldAcceptanceSha256(base) };
  }
}

export const fieldAcceptanceService = new FieldAcceptanceService();
