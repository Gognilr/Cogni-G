/**
 * V6.2 H2 · 灰箱组合门。
 *
 * 该服务是纯函数式边界：不训练、不访问数据库、不把缺失基线转换成 0。
 * 训练和推理仍复用 ml/engines/training.py 的 residual architecture；这里
 * 固化跨主进程/模型工件边界上的单位、量纲、schema、OOD 和分量收据。
 */

import { contentSha256 } from '../shared/contracts/canonical-hash';
import {
  HYBRID_FAILURE_CODES,
  HYBRID_MODEL_CONTRACT,
  type HybridBaselineEvidence,
  type HybridCompositionInput,
  type HybridCompositionResult,
  type HybridFailureCode,
  type HybridOodStatus,
  type HybridResidualEvidence,
} from '../shared/contracts/hybrid-model';

export class HybridModelError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(code + ': ' + message);
    this.name = 'HybridModelError';
    this.code = code;
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HybridModelError('HYBRID_REQUIRED_FIELD', label + ' 不能为空');
  }
  return value.trim();
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HybridModelError('HYBRID_NONFINITE', label + ' 必须是有限数值');
  }
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new HybridModelError('HYBRID_REVISION_INVALID', label + ' 必须是正整数');
  }
  return Number(value);
}

function same(actual: string, expected: string): boolean {
  return actual.trim() === expected.trim();
}

function ood(value: unknown): HybridOodStatus {
  if (value === 'IN_DOMAIN' || value === 'NEAR_BOUNDARY'
    || value === 'OUT_OF_DOMAIN' || value === 'UNKNOWN') {
    return value;
  }
  throw new HybridModelError('HYBRID_OOD_INVALID', 'ood_status 不在 H2 契约枚举内');
}

function interval(value: unknown): HybridResidualEvidence['interval'] {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HybridModelError('HYBRID_INTERVAL_INVALID', 'prediction interval 必须是对象');
  }
  const raw = value as Record<string, unknown>;
  const lower = finite(raw.lower, 'interval.lower');
  const upper = finite(raw.upper, 'interval.upper');
  if (lower > upper) throw new HybridModelError('HYBRID_INTERVAL_INVALID', 'interval 下界大于上界');
  return {
    lower,
    upper,
    method: text(raw.method, 'interval.method'),
    calibrated: raw.calibrated === true,
  };
}

function validateBaseline(
  baseline: HybridBaselineEvidence | null,
  input: HybridCompositionInput,
): HybridBaselineEvidence | null {
  if (baseline == null) return null;
  const value = baseline as unknown as Record<string, unknown>;
  if (text(value.approval_status, 'baseline.approval_status') !== 'APPROVED') {
    throw new HybridModelError('MECHANISM_UNAPPROVED', '机理基线不是 APPROVED 修订');
  }
  if (text(value.evaluation_status, 'baseline.evaluation_status') !== 'READY') {
    throw new HybridModelError('BASELINE_UNAVAILABLE', '机理评估未产生可用基线输出');
  }
  if (text(value.output_field_code, 'baseline.output_field_code') !== input.target_field_code) {
    throw new HybridModelError('HYBRID_TARGET_MISMATCH', '机理基线输出字段与目标不一致');
  }
  const unit = text(value.unit, 'baseline.unit');
  const dimension = text(value.dimension, 'baseline.dimension');
  if (!same(unit, input.expected_unit)) {
    throw new HybridModelError('UNIT_MISMATCH', '机理基线单位与目标不一致');
  }
  if (!same(dimension, input.expected_dimension)) {
    throw new HybridModelError('DIMENSION_MISMATCH', '机理基线量纲与目标不一致');
  }
  return {
    fragment_id: text(value.fragment_id, 'baseline.fragment_id'),
    revision: positiveInteger(value.revision, 'baseline.revision'),
    formula_revision: text(value.formula_revision, 'baseline.formula_revision'),
    approval_status: 'APPROVED',
    evaluation_status: 'READY',
    output_field_code: input.target_field_code,
    value: finite(value.value, 'baseline.value'),
    unit,
    dimension,
    baseline_hash: value.baseline_hash == null ? null : text(value.baseline_hash, 'baseline.baseline_hash'),
  };
}

function validateResidual(
  residual: HybridResidualEvidence | null,
  input: HybridCompositionInput,
): HybridResidualEvidence | null {
  if (residual == null) return null;
  const value = residual as unknown as Record<string, unknown>;
  const unit = text(value.unit, 'residual.unit');
  const dimension = text(value.dimension, 'residual.dimension');
  if (!same(unit, input.expected_unit)) {
    throw new HybridModelError('UNIT_MISMATCH', '学习残差单位与目标不一致');
  }
  if (!same(dimension, input.expected_dimension)) {
    throw new HybridModelError('DIMENSION_MISMATCH', '学习残差量纲与目标不一致');
  }
  const modelVersion = text(value.model_version, 'residual.model_version');
  const schemaHash = text(value.feature_schema_hash, 'residual.feature_schema_hash');
  if (!same(schemaHash, input.expected_feature_schema_hash)) {
    throw new HybridModelError('SCHEMA_MISMATCH', '模型特征 schema hash 与运行时不一致');
  }
  return {
    value: finite(value.value, 'residual.value'),
    unit,
    dimension,
    model_version: modelVersion,
    feature_schema_hash: schemaHash,
    ood_status: ood(value.ood_status),
    interval: interval(value.interval),
  };
}

function result(
  input: HybridCompositionInput,
  values: Partial<HybridCompositionResult>,
): HybridCompositionResult {
  const base = {
    contract: HYBRID_MODEL_CONTRACT,
    target_field_code: input.target_field_code,
    status: 'BLOCKED' as const,
    degradation_action: null,
    failure_codes: [] as HybridFailureCode[],
    predicted_value: null,
    baseline_value: null,
    residual_value: null,
    residual_applied: false,
    unit: input.expected_unit,
    dimension: input.expected_dimension,
    ood_status: 'UNKNOWN' as const,
    interval: null,
    mechanism_fragment_id: null,
    mechanism_revision: null,
    mechanism_formula_revision: null,
    model_version: null,
    feature_schema_hash: null,
    ...values,
  };
  return { ...base, canonical_hash: contentSha256(base) };
}

export class HybridModelService {
  compose(input: HybridCompositionInput): HybridCompositionResult {
    const target = text(input?.target_field_code, 'target_field_code');
    const expectedUnit = text(input?.expected_unit, 'expected_unit');
    const expectedDimension = text(input?.expected_dimension, 'expected_dimension');
    const expectedSchemaHash = text(input?.expected_feature_schema_hash, 'expected_feature_schema_hash');
    const normalized = { ...input, target_field_code: target, expected_unit: expectedUnit,
      expected_dimension: expectedDimension, expected_feature_schema_hash: expectedSchemaHash };

    let baseline: HybridBaselineEvidence | null;
    try {
      baseline = validateBaseline(input.baseline, normalized);
    } catch (error) {
      const message = String(error);
      const code = (error as HybridModelError)?.code;
      const mapped: HybridFailureCode = HYBRID_FAILURE_CODES.includes(code as HybridFailureCode)
        ? code as HybridFailureCode
        : message.includes('有限数值') ? 'BASELINE_NONFINITE' : 'BASELINE_UNAVAILABLE';
      return result(normalized, { failure_codes: [mapped] });
    }
    if (!baseline) return result(normalized, { failure_codes: ['BASELINE_UNAVAILABLE'] });
    const baselineValue = baseline.value as number;

    let residual: HybridResidualEvidence | null;
    try {
      residual = validateResidual(input.residual, normalized);
    } catch (error) {
      const message = String(error);
      const code = (error as HybridModelError)?.code;
      const mapped: HybridFailureCode = HYBRID_FAILURE_CODES.includes(code as HybridFailureCode)
        ? code as HybridFailureCode
        : message.includes('有限数值') ? 'RESIDUAL_NONFINITE' : 'RESIDUAL_UNAVAILABLE';
      return result(normalized, {
        baseline_value: baselineValue,
        mechanism_fragment_id: baseline.fragment_id,
        mechanism_revision: baseline.revision,
        mechanism_formula_revision: baseline.formula_revision,
        failure_codes: [mapped],
      });
    }
    if (!residual) {
      return result(normalized, {
        baseline_value: baselineValue,
        mechanism_fragment_id: baseline.fragment_id,
        mechanism_revision: baseline.revision,
        mechanism_formula_revision: baseline.formula_revision,
        failure_codes: ['RESIDUAL_UNAVAILABLE'],
      });
    }

    const common = {
      baseline_value: baselineValue,
      residual_value: residual.value,
      ood_status: residual.ood_status,
      mechanism_fragment_id: baseline.fragment_id,
      mechanism_revision: baseline.revision,
      mechanism_formula_revision: baseline.formula_revision,
      model_version: residual.model_version,
      feature_schema_hash: residual.feature_schema_hash,
    };
    if (residual.ood_status === 'OUT_OF_DOMAIN') {
      return result(normalized, {
        ...common,
        status: 'BASELINE_ONLY',
        degradation_action: 'BASELINE_ONLY',
        predicted_value: baselineValue,
        residual_applied: false,
        interval: null,
      });
    }
    if (residual.ood_status === 'UNKNOWN') {
      return result(normalized, { ...common, failure_codes: ['OOD_REJECTED'] });
    }
    const predicted = baselineValue + (residual.value as number);
    if (!Number.isFinite(predicted)) {
      return result(normalized, { ...common, failure_codes: ['COMPOSITION_NONFINITE'] });
    }
    return result(normalized, {
      ...common,
      status: 'READY',
      predicted_value: predicted,
      residual_applied: true,
      interval: residual.interval,
    });
  }
}

export const hybridModelService = new HybridModelService();
