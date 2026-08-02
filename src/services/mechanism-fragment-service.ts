/**
 * V6.2 H1 · 局部机理片段校验与受限评估。
 *
 * 该服务只接受声明式片段和受限 AST，不执行公式字符串；它负责把缺输入、
 * 缺参数、单位/量纲不符、越域、非有限数和未批准修订转成显式状态。
 * H2 才负责把 mechanism contribution 与 ML residual 组合，本服务不会把
 * residual 或 baseline 缺失伪装成 0。
 */

import {
  MECHANISM_EQUIPMENT_CLASSES,
  MECHANISM_FAILURE_CODES,
  MECHANISM_FRAGMENT_CATALOG,
  MECHANISM_FRAGMENT_CONTRACT,
  MECHANISM_FRAGMENT_STATUSES,
  MECHANISM_DEGRADATION_ACTIONS,
  buildMechanismSchemaContent,
  type MechanismApplicabilityDomain,
  type MechanismDegradationAction,
  type MechanismEquipmentClass,
  type MechanismFailureCode,
  type MechanismFieldRef,
  type MechanismFragment,
  type MechanismFragmentStatus,
  type MechanismSchemaContent,
} from '../shared/contracts/mechanism-fragment';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import {
  collectFields,
  evaluateExprNumeric,
  ExprEvalSkip,
  validateExprAst,
  type ExprNode,
} from './expression-ast';

export interface MechanismObservedValue {
  value: number;
  unit: string;
  dimension?: string | null;
}

export interface MechanismEvaluationInput {
  observations: Record<string, MechanismObservedValue | number>;
  parameters?: Record<string, MechanismObservedValue | number>;
  as_of?: string | null;
  baseline_available?: boolean;
}

export interface MechanismEquationResult {
  equation_code: string;
  output_field_code: string;
  value: number | null;
  unit: string;
  dimension: string;
  status: 'READY' | 'BLOCKED';
}

export interface MechanismEvaluationResult {
  contract: typeof MECHANISM_FRAGMENT_CONTRACT;
  fragment_id: string;
  revision: number;
  status: 'READY' | 'DEGRADED' | 'BLOCKED';
  failure_codes: MechanismFailureCode[];
  degradation_action: MechanismDegradationAction | null;
  ood_status: 'IN_DOMAIN' | 'OUT_OF_DOMAIN' | 'UNKNOWN';
  outputs: Record<string, MechanismObservedValue>;
  equation_results: MechanismEquationResult[];
  mechanism_contribution: Record<string, MechanismObservedValue> | null;
  residual_contribution: null;
  prediction_interval: null;
  model_version: null;
  baseline_available: boolean;
  baseline_only: boolean;
  canonical_hash: string;
}

export class MechanismFragmentError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(code + ': ' + message);
    this.name = 'MechanismFragmentError';
    this.code = code;
  }
}

type JsonRecord = Record<string, unknown>;

function object(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MechanismFragmentError('MECH_OBJECT_REQUIRED', label + ' 必须是对象');
  }
  return value as JsonRecord;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new MechanismFragmentError('MECH_REQUIRED_FIELD', label + ' 不能为空');
  }
  return value.trim();
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new MechanismFragmentError('MECH_ARRAY_REQUIRED', label + ' 必须是非空数组');
  }
  return value;
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new MechanismFragmentError('MECH_FINITE_REQUIRED', label + ' 必须是有限数值');
  }
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new MechanismFragmentError('MECH_REVISION_INVALID', label + ' 必须是正整数');
  }
  return Number(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sameUnit(actual: string, expected: string): boolean {
  return actual.trim().toLowerCase() === expected.trim().toLowerCase();
}

function sameDimension(actual: string | null | undefined, expected: string): boolean {
  return typeof actual === 'string' && actual.trim() === expected.trim();
}

function validateFieldRef(raw: unknown, label: string, role: MechanismFieldRef['role']): MechanismFieldRef {
  const value = object(raw, label);
  const declaredRole = text(value.role, label + '.role');
  if (declaredRole !== role) throw new MechanismFragmentError('MECH_FIELD_ROLE_INVALID', label + '.role 必须为 ' + role);
  return {
    field_code: text(value.field_code, label + '.field_code'),
    role,
    unit: text(value.unit, label + '.unit'),
    dimension: text(value.dimension, label + '.dimension'),
    required: value.required !== false,
    description: text(value.description, label + '.description'),
  };
}

function validateDomain(raw: unknown, equipmentClass: MechanismEquipmentClass): MechanismApplicabilityDomain {
  const value = object(raw, 'applicability');
  const declaredClass = text(value.equipment_class, 'applicability.equipment_class') as MechanismEquipmentClass;
  if (declaredClass !== equipmentClass || !MECHANISM_EQUIPMENT_CLASSES.includes(declaredClass)) {
    throw new MechanismFragmentError('MECH_DOMAIN_CLASS_MISMATCH', '适用域设备类必须与片段设备类一致');
  }
  const media = array(value.media, 'applicability.media').map((item, index) => text(item, 'applicability.media[' + index + ']'));
  const phases = array(value.phases, 'applicability.phases').map((item, index) => text(item, 'applicability.phases[' + index + ']'));
  const conditions = array(value.conditions, 'applicability.conditions').map((rawCondition, index) => {
    const label = 'applicability.conditions[' + index + ']';
    const condition = object(rawCondition, label);
    const min = condition.min === null || condition.min === undefined ? null : finite(condition.min, label + '.min');
    const max = condition.max === null || condition.max === undefined ? null : finite(condition.max, label + '.max');
    if (min === null && max === null) throw new MechanismFragmentError('MECH_DOMAIN_UNBOUNDED', label + ' 必须声明上下界至少一项');
    if (min !== null && max !== null && min > max) throw new MechanismFragmentError('MECH_DOMAIN_RANGE_INVALID', label + ' 下界大于上界');
    return {
      field_code: text(condition.field_code, label + '.field_code'),
      unit: text(condition.unit, label + '.unit'),
      min, max,
      inclusive_min: condition.inclusive_min !== false,
      inclusive_max: condition.inclusive_max !== false,
    };
  });
  return {
    equipment_class: declaredClass,
    media,
    phases: phases as MechanismApplicabilityDomain['phases'],
    conditions,
    notes: text(value.notes, 'applicability.notes'),
  };
}

function validateFragmentShape(input: unknown): MechanismFragment {
  const value = object(input, 'fragment');
  if (value.contract !== MECHANISM_FRAGMENT_CONTRACT) {
    throw new MechanismFragmentError('MECH_CONTRACT_MISMATCH', '机理片段 contract 不匹配');
  }
  const equipmentClass = text(value.equipment_class, 'equipment_class') as MechanismEquipmentClass;
  if (!MECHANISM_EQUIPMENT_CLASSES.includes(equipmentClass)) {
    throw new MechanismFragmentError('MECH_EQUIPMENT_CLASS_INVALID', '未知设备类 ' + equipmentClass);
  }
  const status = text(value.approval_status, 'approval_status') as MechanismFragmentStatus;
  if (!MECHANISM_FRAGMENT_STATUSES.includes(status)) {
    throw new MechanismFragmentError('MECH_STATUS_INVALID', '未知批准状态 ' + status);
  }
  const fragment: MechanismFragment = {
    contract: MECHANISM_FRAGMENT_CONTRACT,
    fragment_id: text(value.fragment_id, 'fragment_id'),
    name: text(value.name, 'name'),
    equipment_class: equipmentClass,
    revision: positiveInteger(value.revision, 'revision'),
    formula_revision: text(value.formula_revision, 'formula_revision'),
    approval_status: status,
    approval: object(value.approval, 'approval') as unknown as MechanismFragment['approval'],
    valid_from: value.valid_from == null ? null : text(value.valid_from, 'valid_from'),
    valid_to: value.valid_to == null ? null : text(value.valid_to, 'valid_to'),
    supersedes_fragment_id: value.supersedes_fragment_id == null ? null : text(value.supersedes_fragment_id, 'supersedes_fragment_id'),
    inputs: [],
    controls: [],
    states: [],
    outputs: [],
    equations: [],
    parameters: [],
    applicability: validateDomain(value.applicability, equipmentClass),
    degradation: [],
    provenance: object(value.provenance, 'provenance') as unknown as MechanismFragment['provenance'],
  };
  const approval = fragment.approval;
  if (approval.approved_by != null && typeof approval.approved_by !== 'string') {
    throw new MechanismFragmentError('MECH_APPROVAL_INVALID', 'approval.approved_by 必须是字符串或 null');
  }
  if (approval.approved_at != null && typeof approval.approved_at !== 'string') {
    throw new MechanismFragmentError('MECH_APPROVAL_INVALID', 'approval.approved_at 必须是字符串或 null');
  }
  if (status === 'APPROVED' && (!approval.approved_by || !approval.approved_at)) {
    throw new MechanismFragmentError('MECH_APPROVAL_REQUIRED', 'APPROVED 修订必须有批准人和批准时间');
  }
  if (fragment.valid_from && fragment.valid_to && fragment.valid_from > fragment.valid_to) {
    throw new MechanismFragmentError('MECH_VALIDITY_INVALID', '片段有效期下界大于上界');
  }

  const refs = [
    ...array(value.inputs, 'inputs').map((item, index) => validateFieldRef(item, 'inputs[' + index + ']', 'INPUT')),
    ...(Array.isArray(value.controls) ? value.controls : []).map((item, index) => validateFieldRef(item, 'controls[' + index + ']', 'CONTROL')),
    ...array(value.states, 'states').map((item, index) => validateFieldRef(item, 'states[' + index + ']', 'STATE')),
    ...array(value.outputs, 'outputs').map((item, index) => validateFieldRef(item, 'outputs[' + index + ']', 'OUTPUT')),
  ];
  const fieldCodes = new Set(refs.map(ref => ref.field_code));
  if (fieldCodes.size !== refs.length) throw new MechanismFragmentError('MECH_FIELD_DUPLICATE', '输入/控制/状态/输出 field_code 必须唯一');
  fragment.inputs = refs.filter(ref => ref.role === 'INPUT');
  fragment.controls = refs.filter(ref => ref.role === 'CONTROL');
  fragment.states = refs.filter(ref => ref.role === 'STATE');
  fragment.outputs = refs.filter(ref => ref.role === 'OUTPUT');

  fragment.parameters = array(value.parameters, 'parameters').map((rawParameter, index) => {
    const label = 'parameters[' + index + ']';
    const parameter = object(rawParameter, label);
    const source = object(parameter.source, label + '.source');
    const defaultValue = parameter.default_value == null ? null : finite(parameter.default_value, label + '.default_value');
    const validFrom = parameter.valid_from == null ? null : text(parameter.valid_from, label + '.valid_from');
    const validTo = parameter.valid_to == null ? null : text(parameter.valid_to, label + '.valid_to');
    if (validFrom && validTo && validFrom > validTo) throw new MechanismFragmentError('MECH_PARAMETER_VALIDITY_INVALID', label + ' 有效期倒置');
    return {
      parameter_code: text(parameter.parameter_code, label + '.parameter_code'),
      unit: text(parameter.unit, label + '.unit'),
      dimension: text(parameter.dimension, label + '.dimension'),
      required: parameter.required !== false,
      default_value: defaultValue,
      source: {
        kind: text(source.kind, label + '.source.kind') as MechanismFragment['parameters'][number]['source']['kind'],
        reference: text(source.reference, label + '.source.reference'),
        citation: source.citation == null ? null : text(source.citation, label + '.source.citation'),
      },
      valid_from: validFrom,
      valid_to: validTo,
      uncertainty_abs: parameter.uncertainty_abs == null ? null : finite(parameter.uncertainty_abs, label + '.uncertainty_abs'),
      uncertainty_rel: parameter.uncertainty_rel == null ? null : finite(parameter.uncertainty_rel, label + '.uncertainty_rel'),
    };
  });
  const parameterCodes = new Set(fragment.parameters.map(parameter => parameter.parameter_code));
  if (parameterCodes.size !== fragment.parameters.length) throw new MechanismFragmentError('MECH_PARAMETER_DUPLICATE', 'parameter_code 必须唯一');

  fragment.equations = array(value.equations, 'equations').map((rawEquation, index) => {
    const label = 'equations[' + index + ']';
    const equation = object(rawEquation, label);
    const expression = text(equation.expression, label + '.expression');
    const outputFieldCode = text(equation.output_field_code, label + '.output_field_code');
    if (!fieldCodes.has(outputFieldCode)) throw new MechanismFragmentError('MECH_EQUATION_OUTPUT_UNKNOWN', label + ' 输出字段未声明');
    const inputFieldCodes = array(equation.input_field_codes, label + '.input_field_codes')
      .map((item, fieldIndex) => text(item, label + '.input_field_codes[' + fieldIndex + ']'));
    if (!Array.isArray(equation.parameter_codes)) {
      throw new MechanismFragmentError('MECH_EQUATION_PARAMETERS_INVALID', label + '.parameter_codes 必须是数组');
    }
    const equationParameterCodes = equation.parameter_codes.map((item, parameterIndex) =>
      text(item, label + '.parameter_codes[' + parameterIndex + ']'));
    for (const fieldCode of inputFieldCodes) {
      if (!fieldCodes.has(fieldCode)) throw new MechanismFragmentError('MECH_EQUATION_INPUT_UNKNOWN', label + ' 输入字段未声明：' + fieldCode);
    }
    for (const parameterCode of equationParameterCodes) {
      if (!parameterCodes.has(parameterCode)) throw new MechanismFragmentError('MECH_EQUATION_PARAMETER_UNKNOWN', label + ' 参数未声明');
    }
    const ast = equation.expression_ast == null
      ? null
      : equation.expression_ast as MechanismFragment['equations'][number]['expression_ast'];
    if (ast !== null) {
      const checked = validateExprAst(ast as unknown as ExprNode, { root: 'number' });
      if (!checked.ok) throw new MechanismFragmentError('MECH_EQUATION_INVALID', label + ' AST 无效：' + (checked.error || 'unknown'));
      for (const code of collectFields(ast as unknown as ExprNode)) {
        if (!fieldCodes.has(code) && !parameterCodes.has(code)) {
          throw new MechanismFragmentError('MECH_EQUATION_REFERENCE_UNKNOWN', label + ' AST 引用了未声明字段/参数：' + code);
        }
      }
    }
    return {
      equation_code: text(equation.equation_code, label + '.equation_code'),
      equation_kind: text(equation.equation_kind, label + '.equation_kind') as MechanismFragment['equations'][number]['equation_kind'],
      expression,
      expression_ast: ast,
      output_field_code: outputFieldCode,
      input_field_codes: inputFieldCodes,
      parameter_codes: equationParameterCodes,
      output_unit: text(equation.output_unit, label + '.output_unit'),
      output_dimension: text(equation.output_dimension, label + '.output_dimension'),
    };
  });
  const equationCodes = new Set(fragment.equations.map(equation => equation.equation_code));
  if (equationCodes.size !== fragment.equations.length) throw new MechanismFragmentError('MECH_EQUATION_DUPLICATE', 'equation_code 必须唯一');

  fragment.degradation = array(value.degradation, 'degradation').map((rawPolicy, index) => {
    const label = 'degradation[' + index + ']';
    const policy = object(rawPolicy, label);
    const failureCode = text(policy.failure_code, label + '.failure_code') as MechanismFailureCode;
    if (!MECHANISM_FAILURE_CODES.includes(failureCode)) throw new MechanismFragmentError('MECH_FAILURE_CODE_INVALID', '未知失败码 ' + failureCode);
    const action = text(policy.action, label + '.action') as MechanismDegradationAction;
    if (!MECHANISM_DEGRADATION_ACTIONS.includes(action)) throw new MechanismFragmentError('MECH_DEGRADATION_ACTION_INVALID', '未知降级动作 ' + action);
    return {
      failure_code: failureCode,
      action,
      audit_code: text(policy.audit_code, label + '.audit_code'),
      operator_message: text(policy.operator_message, label + '.operator_message'),
    };
  });
  const failureCodes = new Set(fragment.degradation.map(policy => policy.failure_code));
  for (const code of MECHANISM_FAILURE_CODES) {
    if (!failureCodes.has(code)) throw new MechanismFragmentError('MECH_DEGRADATION_INCOMPLETE', '缺少失败码 ' + code + ' 的降级策略');
  }
  const conditionFields = new Set(fragment.applicability.conditions.map(condition => condition.field_code));
  for (const code of conditionFields) {
    if (!fieldCodes.has(code)) throw new MechanismFragmentError('MECH_DOMAIN_FIELD_UNKNOWN', '适用域字段未声明：' + code);
  }
  return fragment;
}

function policyFor(fragment: MechanismFragment, code: MechanismFailureCode): MechanismDegradationAction {
  return fragment.degradation.find(policy => policy.failure_code === code)?.action ?? 'BLOCK';
}

function failureResult(
  fragment: MechanismFragment,
  input: MechanismEvaluationInput,
  failureCodes: MechanismFailureCode[],
  action: MechanismDegradationAction,
  oodStatus: MechanismEvaluationResult['ood_status'],
  equationResults: MechanismEquationResult[] = [],
): MechanismEvaluationResult {
  const uniqueCodes = [...new Set(failureCodes)];
  const baselineOnly = action !== 'BLOCK';
  const base = {
    contract: MECHANISM_FRAGMENT_CONTRACT,
    fragment_id: fragment.fragment_id,
    revision: fragment.revision,
    status: action === 'BLOCK' ? 'BLOCKED' as const : 'DEGRADED' as const,
    failure_codes: uniqueCodes,
    degradation_action: action,
    ood_status: oodStatus,
    outputs: {},
    equation_results: equationResults,
    mechanism_contribution: null,
    residual_contribution: null,
    prediction_interval: null,
    model_version: null,
    baseline_available: input.baseline_available === true,
    baseline_only: baselineOnly,
  };
  return { ...base, canonical_hash: contentSha256(base) };
}

function observed(raw: unknown, expectedUnit: string, expectedDimension: string, label: string): MechanismObservedValue {
  if (typeof raw === 'number') return { value: finite(raw, label + '.value'), unit: expectedUnit, dimension: expectedDimension };
  const value = object(raw, label);
  return {
    value: finite(value.value, label + '.value'),
    unit: text(value.unit, label + '.unit'),
    dimension: value.dimension == null ? null : text(value.dimension, label + '.dimension'),
  };
}

function outside(value: number, condition: MechanismApplicabilityDomain['conditions'][number], actualUnit: string): boolean {
  if (!sameUnit(actualUnit, condition.unit)) return true;
  if (condition.min !== null && (condition.inclusive_min ? value < condition.min : value <= condition.min)) return true;
  if (condition.max !== null && (condition.inclusive_max ? value > condition.max : value >= condition.max)) return true;
  return false;
}

export class MechanismFragmentService {
  listCatalog(): MechanismFragment[] {
    return clone(MECHANISM_FRAGMENT_CATALOG) as MechanismFragment[];
  }

  buildSchemaContent(): MechanismSchemaContent {
    return buildMechanismSchemaContent();
  }

  validate(input: unknown): MechanismFragment {
    return validateFragmentShape(input);
  }

  evaluate(inputFragment: unknown, input: MechanismEvaluationInput): MechanismEvaluationResult {
    const fragment = validateFragmentShape(inputFragment);
    if (!input || typeof input !== 'object') throw new MechanismFragmentError('MECH_INPUT_REQUIRED', '评估输入必须是对象');
    if (fragment.approval_status !== 'APPROVED') {
      return failureResult(fragment, input, ['UNAPPROVED_REVISION'], policyFor(fragment, 'UNAPPROVED_REVISION'), 'UNKNOWN');
    }
    const observations = input.observations || {};
    const parameters = input.parameters || {};
    const values: Record<string, number> = {};
    const normalized: Record<string, MechanismObservedValue> = {};
    const fields = [...fragment.inputs, ...fragment.controls, ...fragment.states];
    for (const field of fields) {
      const raw = observations[field.field_code];
      if (raw === undefined || raw === null) {
        if (field.required) return failureResult(fragment, input, ['MISSING_INPUT'], policyFor(fragment, 'MISSING_INPUT'), 'UNKNOWN');
        continue;
      }
      try {
        const value = observed(raw, field.unit, field.dimension, 'observations.' + field.field_code);
        if (!sameUnit(value.unit, field.unit)) return failureResult(fragment, input, ['UNIT_MISMATCH'], policyFor(fragment, 'UNIT_MISMATCH'), 'UNKNOWN');
        if (!sameDimension(value.dimension, field.dimension)) return failureResult(fragment, input, ['DIMENSION_MISMATCH'], policyFor(fragment, 'DIMENSION_MISMATCH'), 'UNKNOWN');
        values[field.field_code] = value.value;
        normalized[field.field_code] = value;
      } catch (error) {
        const message = String(error);
        const code: MechanismFailureCode = message.includes('有限数值')
          ? 'NAN_INPUT'
          : message.includes('.dimension') ? 'DIMENSION_MISMATCH' : 'UNIT_MISMATCH';
        return failureResult(fragment, input, [code], policyFor(fragment, code), 'UNKNOWN');
      }
    }
    for (const condition of fragment.applicability.conditions) {
      const value = normalized[condition.field_code];
      if (!value) return failureResult(fragment, input, ['MISSING_INPUT'], policyFor(fragment, 'MISSING_INPUT'), 'UNKNOWN');
      if (outside(value.value, condition, value.unit)) {
        return failureResult(fragment, input, ['OUT_OF_DOMAIN'], policyFor(fragment, 'OUT_OF_DOMAIN'), 'OUT_OF_DOMAIN');
      }
    }
    for (const parameter of fragment.parameters) {
      const raw = parameters[parameter.parameter_code];
      if (raw === undefined || raw === null) {
        if (parameter.default_value === null && parameter.required) {
          return failureResult(fragment, input, ['MISSING_PARAMETER'], policyFor(fragment, 'MISSING_PARAMETER'), 'IN_DOMAIN');
        }
        if (parameter.default_value !== null) values[parameter.parameter_code] = parameter.default_value;
        continue;
      }
      try {
        const value = observed(raw, parameter.unit, parameter.dimension, 'parameters.' + parameter.parameter_code);
        if (!sameUnit(value.unit, parameter.unit)) return failureResult(fragment, input, ['UNIT_MISMATCH'], policyFor(fragment, 'UNIT_MISMATCH'), 'IN_DOMAIN');
        if (!sameDimension(value.dimension, parameter.dimension)) return failureResult(fragment, input, ['DIMENSION_MISMATCH'], policyFor(fragment, 'DIMENSION_MISMATCH'), 'IN_DOMAIN');
        if (input.as_of && ((parameter.valid_from && input.as_of < parameter.valid_from) || (parameter.valid_to && input.as_of > parameter.valid_to))) {
          return failureResult(fragment, input, ['PARAMETER_OUT_OF_VALIDITY'], policyFor(fragment, 'PARAMETER_OUT_OF_VALIDITY'), 'IN_DOMAIN');
        }
        values[parameter.parameter_code] = value.value;
      } catch (error) {
        const message = String(error);
        const code: MechanismFailureCode = message.includes('有限数值')
          ? 'NAN_INPUT'
          : message.includes('.dimension') ? 'DIMENSION_MISMATCH' : 'UNIT_MISMATCH';
        return failureResult(fragment, input, [code], policyFor(fragment, code), 'IN_DOMAIN');
      }
    }
    const equationResults: MechanismEquationResult[] = [];
    const outputs: Record<string, MechanismObservedValue> = {};
    for (const equation of fragment.equations) {
      if (!equation.expression_ast) {
        return failureResult(fragment, input, ['EQUATION_INVALID'], policyFor(fragment, 'EQUATION_INVALID'), 'IN_DOMAIN', equationResults);
      }
      try {
        const value = evaluateExprNumeric(equation.expression_ast as unknown as ExprNode, values);
        if (!Number.isFinite(value)) throw new ExprEvalSkip('机理输出不是有限数值');
        const result = {
          equation_code: equation.equation_code,
          output_field_code: equation.output_field_code,
          value,
          unit: equation.output_unit,
          dimension: equation.output_dimension,
          status: 'READY' as const,
        };
        equationResults.push(result);
        outputs[equation.output_field_code] = { value, unit: equation.output_unit, dimension: equation.output_dimension };
      } catch {
        return failureResult(fragment, input, ['NAN_OUTPUT'], policyFor(fragment, 'NAN_OUTPUT'), 'IN_DOMAIN', equationResults);
      }
    }
    const base = {
      contract: MECHANISM_FRAGMENT_CONTRACT,
      fragment_id: fragment.fragment_id,
      revision: fragment.revision,
      status: 'READY' as const,
      failure_codes: [] as MechanismFailureCode[],
      degradation_action: null,
      ood_status: 'IN_DOMAIN' as const,
      outputs,
      equation_results: equationResults,
      mechanism_contribution: outputs,
      residual_contribution: null,
      prediction_interval: null,
      model_version: null,
      baseline_available: input.baseline_available === true,
      baseline_only: false,
    };
    return { ...base, canonical_hash: contentSha256(base) };
  }
}

export const mechanismFragmentService = new MechanismFragmentService();
