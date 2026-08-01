/**
 * V6.2 I2 · 正式物料/能量衡算 v2 纯契约。
 *
 * 本文件不访问数据库、不做单位换算。数据库事实解析与 WLS 调用只允许发生在
 * ReconciliationService，避免 GraphRAG 或 renderer 形成第二套“正式衡算”。
 */

export const RECONCILIATION_CONTRACT_VERSION = 2 as const;

export const RECONCILIATION_BALANCE_KINDS = ['MATERIAL', 'ENERGY'] as const;
export type ReconciliationBalanceKind = typeof RECONCILIATION_BALANCE_KINDS[number];

export const RECONCILIATION_TARGET_BASES = ['MASS', 'MOLAR', 'VOLUME', 'ENERGY'] as const;
export type ReconciliationTargetBasis = typeof RECONCILIATION_TARGET_BASES[number];

export const RECONCILIATION_STREAM_ROLES = [
  'EXTERNAL_FEED', 'PRODUCT', 'INTERNAL_RECYCLE', 'VENT', 'BLOWDOWN', 'LOSS',
  'INVENTORY_ACCUMULATION', 'REACTION_CONSUMPTION', 'REACTION_GENERATION',
  'PHASE_TRANSFER_IN', 'PHASE_TRANSFER_OUT',
  'ENTHALPY_IN', 'ENTHALPY_OUT', 'POWER_IN', 'POWER_OUT', 'HEAT_LOSS',
] as const;
export type ReconciliationStreamRole = typeof RECONCILIATION_STREAM_ROLES[number];

export const RECONCILIATION_DIRECTIONS = ['IN', 'OUT', 'INTERNAL'] as const;
export type ReconciliationDirection = typeof RECONCILIATION_DIRECTIONS[number];

export const RECONCILIATION_CLASSIFICATIONS = [
  'PASSED', 'DATA_ISSUE', 'INSTRUMENT_SUSPECT', 'PROCESS_IMBALANCE', 'NOT_OBSERVABLE',
] as const;
export type ReconciliationClassification = typeof RECONCILIATION_CLASSIFICATIONS[number];

export const RECONCILIATION_DIAGNOSTIC_CODES = {
  MODEL_NOT_APPROVED: 'BAL_MODEL_NOT_APPROVED',
  MODEL_NOT_YET_EFFECTIVE: 'BAL_MODEL_NOT_YET_EFFECTIVE',
  MODEL_EXPIRED: 'BAL_MODEL_EXPIRED',
  MODEL_CONTRACT_INVALID: 'BAL_MODEL_CONTRACT_INVALID',
  BATCH_NOT_FOUND: 'BAL_BATCH_NOT_FOUND',
  BATCH_NOT_CONFIRMED: 'BAL_BATCH_NOT_CONFIRMED',
  PROCESS_MISMATCH: 'BAL_PROCESS_MISMATCH',
  MODE_MISMATCH: 'BAL_MODE_MISMATCH',
  CYCLE_PHASE_MISMATCH: 'BAL_CYCLE_PHASE_MISMATCH',
  WINDOW_INVALID: 'BAL_WINDOW_INVALID',
  FIELD_NOT_FOUND: 'BAL_FIELD_NOT_FOUND',
  FIELD_PROCESS_MISMATCH: 'BAL_FIELD_PROCESS_MISMATCH',
  SEMANTIC_GATE_BLOCKED: 'BAL_SEMANTIC_GATE_BLOCKED',
  MISSING_EVIDENCE: 'BAL_MISSING_EVIDENCE',
  NON_FINITE_VALUE: 'BAL_NON_FINITE_VALUE',
  EVIDENCE_WINDOW_MISSING: 'BAL_EVIDENCE_WINDOW_MISSING',
  EVIDENCE_WINDOW_MISMATCH: 'BAL_EVIDENCE_WINDOW_MISMATCH',
  OBSERVATION_OUTSIDE_WINDOW: 'BAL_OBSERVATION_OUTSIDE_WINDOW',
  BASIS_INCOMPATIBLE: 'BAL_BASIS_INCOMPATIBLE',
  STANDARD_STATE_MISSING: 'BAL_STANDARD_STATE_MISSING',
  ACTUAL_STATE_UNAVAILABLE: 'BAL_ACTUAL_STATE_UNAVAILABLE',
  MOLAR_MASS_MISSING: 'BAL_MOLAR_MASS_MISSING',
  DENSITY_MISSING: 'BAL_DENSITY_MISSING',
  COMPOSITION_MISSING: 'BAL_COMPOSITION_MISSING',
  PRECISION_MISSING: 'BAL_PRECISION_MISSING',
  INTERNAL_RECYCLE_EXCLUDED: 'BAL_INTERNAL_RECYCLE_EXCLUDED',
  PHASE_TRANSFER_ACCOUNTED: 'BAL_PHASE_TRANSFER_ACCOUNTED',
  MATRIX_NOT_OBSERVABLE: 'BAL_MATRIX_NOT_OBSERVABLE',
  MATRIX_ILL_CONDITIONED: 'BAL_MATRIX_ILL_CONDITIONED',
  MATRIX_NO_REDUNDANCY: 'BAL_MATRIX_NO_REDUNDANCY',
  GRAPH_ADVISORY_ONLY: 'BAL_GRAPH_ADVISORY_ONLY',
} as const;
export type ReconciliationDiagnosticCode = typeof RECONCILIATION_DIAGNOSTIC_CODES[keyof typeof RECONCILIATION_DIAGNOSTIC_CODES];

export interface ReconciliationV2Term {
  field_code: string;
  stream_code: string;
  boundary_role: ReconciliationStreamRole;
  direction: ReconciliationDirection;
  /** 正数幅值；符号由 boundary_role 唯一确定，避免同一流股出现两套方向真相。 */
  coefficient?: number;
  /** 体积基转质量/摩尔基时引用的已批准密度字段；运行 payload 不得自报密度。 */
  density_field_code?: string | null;
  /** 组分衡算或干湿基换算引用的已批准组成字段；运行 payload 不得自报组成。 */
  composition_field_code?: string | null;
  composition_role?: 'COMPONENT_FRACTION' | 'MOISTURE_FRACTION' | null;
}

export interface ReconciliationV2Definition {
  contract_version: typeof RECONCILIATION_CONTRACT_VERSION;
  balance_kind: ReconciliationBalanceKind;
  system_boundary: string;
  target_basis: ReconciliationTargetBasis;
  target_dry_or_wet: 'DRY' | 'WET' | 'NOT_APPLICABLE';
  target_actual_or_standard: 'ACTUAL' | 'STANDARD' | 'NOT_APPLICABLE';
  reference_temperature_c?: number | null;
  reference_pressure_kpa?: number | null;
  applicable_modes: string[];
  applicable_cycle_phases: string[];
  terms: ReconciliationV2Term[];
}

export interface ReconciliationContractIssue {
  code: typeof RECONCILIATION_DIAGNOSTIC_CODES.MODEL_CONTRACT_INVALID;
  path: string;
  message: string;
}

const MATERIAL_ROLES = new Set<ReconciliationStreamRole>([
  'EXTERNAL_FEED', 'PRODUCT', 'INTERNAL_RECYCLE', 'VENT', 'BLOWDOWN', 'LOSS',
  'INVENTORY_ACCUMULATION', 'REACTION_CONSUMPTION', 'REACTION_GENERATION',
  'PHASE_TRANSFER_IN', 'PHASE_TRANSFER_OUT',
]);
const ENERGY_ROLES = new Set<ReconciliationStreamRole>([
  'ENTHALPY_IN', 'ENTHALPY_OUT', 'POWER_IN', 'POWER_OUT', 'HEAT_LOSS',
]);

export function streamRoleDirection(role: ReconciliationStreamRole): ReconciliationDirection {
  if (role === 'EXTERNAL_FEED' || role === 'ENTHALPY_IN' || role === 'POWER_IN') return 'IN';
  if (role === 'PRODUCT' || role === 'VENT' || role === 'BLOWDOWN' || role === 'LOSS'
    || role === 'ENTHALPY_OUT' || role === 'POWER_OUT' || role === 'HEAT_LOSS') return 'OUT';
  return 'INTERNAL';
}

/** 守恒式符号。内部回流在系统总边界上恒为 0，不能被重复计入进/出。 */
export function streamRoleSign(role: ReconciliationStreamRole): -1 | 0 | 1 {
  if (role === 'INTERNAL_RECYCLE') return 0;
  if (role === 'EXTERNAL_FEED' || role === 'REACTION_GENERATION' || role === 'PHASE_TRANSFER_IN'
    || role === 'ENTHALPY_IN' || role === 'POWER_IN') return 1;
  return -1;
}

export function validateReconciliationV2Definition(definition: ReconciliationV2Definition): ReconciliationContractIssue[] {
  const issues: ReconciliationContractIssue[] = [];
  const add = (path: string, message: string) => issues.push({
    code: RECONCILIATION_DIAGNOSTIC_CODES.MODEL_CONTRACT_INVALID,
    path,
    message,
  });
  if (definition.contract_version !== 2) add('contract_version', '正式衡算契约版本必须为 2');
  if (!(RECONCILIATION_BALANCE_KINDS as readonly string[]).includes(definition.balance_kind)) add('balance_kind', '未知衡算类型');
  if (!definition.system_boundary?.trim()) add('system_boundary', '系统边界不能为空');
  if (!(RECONCILIATION_TARGET_BASES as readonly string[]).includes(definition.target_basis)) add('target_basis', '未知目标基准');
  if (definition.balance_kind === 'ENERGY' && definition.target_basis !== 'ENERGY') add('target_basis', '能量衡算必须使用 ENERGY 目标基准');
  if (definition.balance_kind === 'MATERIAL' && definition.target_basis === 'ENERGY') add('target_basis', '物料衡算不得使用 ENERGY 目标基准');
  if (!Array.isArray(definition.applicable_modes) || definition.applicable_modes.length === 0
    || definition.applicable_modes.some(v => typeof v !== 'string' || !v.trim())) add('applicable_modes', '必须声明至少一个适用运行模式');
  if (!Array.isArray(definition.applicable_cycle_phases) || definition.applicable_cycle_phases.length === 0
    || definition.applicable_cycle_phases.some(v => typeof v !== 'string' || !v.trim())) add('applicable_cycle_phases', '必须声明至少一个适用周期相位');
  if (definition.target_basis === 'VOLUME') {
    if (definition.target_actual_or_standard === 'NOT_APPLICABLE') add('target_actual_or_standard', '体积衡算必须声明实际或标准状态');
    if (definition.target_actual_or_standard === 'STANDARD'
      && !(Number.isFinite(definition.reference_temperature_c) && Number.isFinite(definition.reference_pressure_kpa)
        && Number(definition.reference_pressure_kpa) > 0 && Number(definition.reference_temperature_c) > -273.15)) {
      add('reference_temperature_c', '标准体积衡算必须声明有效参比温度和绝对压力');
    }
  } else if (definition.target_actual_or_standard !== 'NOT_APPLICABLE') {
    add('target_actual_or_standard', '非体积衡算的状态基准必须为 NOT_APPLICABLE');
  }
  if (definition.balance_kind === 'ENERGY' && definition.target_dry_or_wet !== 'NOT_APPLICABLE') {
    add('target_dry_or_wet', '能量衡算的干湿基必须为 NOT_APPLICABLE');
  }
  if (!Array.isArray(definition.terms) || definition.terms.length < 2) add('terms', '正式衡算至少需要两个流股项');
  const fields = new Set<string>();
  let positive = 0;
  let negative = 0;
  (definition.terms || []).forEach((term, index) => {
    const path = `terms[${index}]`;
    if (!term.field_code?.trim()) add(`${path}.field_code`, 'field_code 不能为空');
    else if (fields.has(term.field_code.trim())) add(`${path}.field_code`, '同一字段不得在正式方程中重复');
    else fields.add(term.field_code.trim());
    if (!term.stream_code?.trim()) add(`${path}.stream_code`, 'stream_code 不能为空');
    if (!(RECONCILIATION_STREAM_ROLES as readonly string[]).includes(term.boundary_role)) add(`${path}.boundary_role`, '未知流股角色');
    if (!(RECONCILIATION_DIRECTIONS as readonly string[]).includes(term.direction)) add(`${path}.direction`, '未知方向');
    else if ((RECONCILIATION_STREAM_ROLES as readonly string[]).includes(term.boundary_role)
      && streamRoleDirection(term.boundary_role) !== term.direction) add(`${path}.direction`, '方向与流股角色不一致');
    const coefficient = term.coefficient ?? 1;
    if (!Number.isFinite(coefficient) || coefficient <= 0) add(`${path}.coefficient`, '系数必须是有限正数，符号由流股角色确定');
    const allowed = definition.balance_kind === 'MATERIAL' ? MATERIAL_ROLES : ENERGY_ROLES;
    if (!allowed.has(term.boundary_role)) add(`${path}.boundary_role`, '流股角色与衡算类型不一致');
    const sign = streamRoleSign(term.boundary_role);
    if (sign > 0) positive += 1;
    if (sign < 0) negative += 1;
    if (term.composition_field_code && !term.composition_role) add(`${path}.composition_role`, '引用组成字段时必须声明组成用途');
    if (!term.composition_field_code && term.composition_role) add(`${path}.composition_field_code`, '声明组成用途时必须引用组成字段');
  });
  if (positive === 0 || negative === 0) add('terms', '系统边界内必须同时存在正向和负向守恒项');
  return issues;
}

export function classifyReconciliationEngine(
  status: 'PASSED' | 'PASSED_AFTER_ELIMINATION' | 'FAILED' | 'UNOBSERVABLE' | 'ILL_CONDITIONED' | 'NO_REDUNDANCY',
  _eliminatedCount = 0,
): ReconciliationClassification {
  if (status === 'PASSED') return 'PASSED';
  if (status === 'PASSED_AFTER_ELIMINATION') return 'INSTRUMENT_SUSPECT';
  if (status === 'UNOBSERVABLE' || status === 'ILL_CONDITIONED' || status === 'NO_REDUNDANCY') return 'NOT_OBSERVABLE';
  return 'PROCESS_IMBALANCE';
}
