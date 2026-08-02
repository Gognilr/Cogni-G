/**
 * V6.2 I3 · 测点语义与计量状态的纯契约。
 *
 * 这里不访问数据库，负责稳定的状态/错误码和数值判定；数据库读取、来源档案
 * 作用域、优先级及观测冲突由 measurement-state-service.ts 编排。这样 renderer、
 * 主进程服务和专项测试共享同一套 fail-closed 判据，不在多个入口各写一份。
 */
import type {
  EvidenceGrade,
  IndustrialFieldSemanticV1,
  MeasurementStatus,
} from './industrial-semantics';

export const MEASUREMENT_GATE_CODES = {
  FIELD_NOT_FOUND: 'MEASURE_FIELD_NOT_FOUND',
  PROCESS_MISMATCH: 'MEASURE_PROCESS_MISMATCH',
  MAPPING_NOT_APPROVED: 'MEASURE_MAPPING_NOT_APPROVED',
  LOW_CONFIDENCE: 'MEASURE_LOW_CONFIDENCE',
  INSTRUMENT_ROLE_MISSING: 'MEASURE_INSTRUMENT_ROLE_MISSING',
  INSTALLATION_MISSING: 'MEASURE_INSTALLATION_MISSING',
  RANGE_MISSING: 'MEASURE_RANGE_MISSING',
  RANGE_INVALID: 'MEASURE_RANGE_INVALID',
  SAMPLING_PERIOD_MISSING: 'MEASURE_SAMPLING_PERIOD_MISSING',
  CALIBRATION_MISSING: 'MEASURE_CALIBRATION_MISSING',
  CALIBRATION_NOT_YET_VALID: 'MEASURE_CALIBRATION_NOT_YET_VALID',
  CALIBRATION_EXPIRED: 'MEASURE_CALIBRATION_EXPIRED',
  STATUS_NOT_ACTIVE: 'MEASURE_STATUS_NOT_ACTIVE',
  SOURCE_POLICY_MISSING: 'MEASURE_SOURCE_POLICY_MISSING',
  SOURCE_POLICY_INVALID: 'MEASURE_SOURCE_POLICY_INVALID',
  QUALITY_MISSING: 'MEASURE_QUALITY_MISSING',
  QUALITY_BAD: 'MEASURE_QUALITY_BAD',
  QUALITY_UNKNOWN: 'MEASURE_QUALITY_UNKNOWN',
  CONFLICT_OPEN: 'MEASURE_SOURCE_CONFLICT_OPEN',
  STALE: 'MEASURE_STALE',
  FUTURE: 'MEASURE_FUTURE',
  VALUE_INVALID: 'MEASURE_VALUE_INVALID',
  VALUE_OUT_OF_RANGE: 'MEASURE_VALUE_OUT_OF_RANGE',
  ABSENT: 'MEASURE_ABSENT',
} as const;
export type MeasurementGateCode = typeof MEASUREMENT_GATE_CODES[keyof typeof MEASUREMENT_GATE_CODES];

export type CalibrationStatus = 'VALID' | 'NOT_CONFIGURED' | 'NOT_YET_VALID' | 'EXPIRED';

export interface MeasurementContractResult {
  allowed: boolean;
  reasons: MeasurementGateCode[];
  calibration_status: CalibrationStatus;
}

export interface MeasurementValueResult {
  allowed: boolean;
  reasons: MeasurementGateCode[];
}

export type QualityDisposition = 'GOOD' | 'BAD' | 'UNKNOWN';

const INSTRUMENT_MEASUREMENT_ROLES = new Set(['PV', 'SP', 'OP', 'MODE']);
const GOOD_QUALITY_KEYS = new Set(['GOOD', 'VALID', 'OK', 'ACCEPT', 'ACCEPTED']);
const BAD_QUALITY_KEYS = new Set(['BAD', 'INVALID', 'SUSPECT', 'STALE', 'FAIL', 'FAILED']);

const unique = <T>(values: T[]): T[] => Array.from(new Set(values));

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function timestampMs(value: string | null | undefined): number | null {
  if (!value || typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 静态测点契约门：绑定和任意实测消费都必须先过此门。
 * `at` 明确传入是为了让回放/专项测试不依赖当前时钟。
 */
export function evaluateMeasurementContract(
  semantic: IndustrialFieldSemanticV1 | undefined,
  processCode?: string | null,
  at = new Date().toISOString(),
): MeasurementContractResult {
  if (!semantic) {
    return {
      allowed: false,
      reasons: [MEASUREMENT_GATE_CODES.FIELD_NOT_FOUND],
      calibration_status: 'NOT_CONFIGURED',
    };
  }

  const reasons: MeasurementGateCode[] = [];
  if (processCode != null && semantic.process_code !== processCode) {
    reasons.push(MEASUREMENT_GATE_CODES.PROCESS_MISMATCH);
  }
  if (semantic.mapping_status !== 'APPROVED') reasons.push(MEASUREMENT_GATE_CODES.MAPPING_NOT_APPROVED);
  if (!(semantic.mapping_confidence >= 0.8)) reasons.push(MEASUREMENT_GATE_CODES.LOW_CONFIDENCE);
  if (!INSTRUMENT_MEASUREMENT_ROLES.has(semantic.instrument_role)) {
    reasons.push(MEASUREMENT_GATE_CODES.INSTRUMENT_ROLE_MISSING);
  }
  if (!semantic.installation_position || !semantic.installation_position.trim()) {
    reasons.push(MEASUREMENT_GATE_CODES.INSTALLATION_MISSING);
  }

  const rangeMin = semantic.instrument_range_min;
  const rangeMax = semantic.instrument_range_max;
  if (!finite(rangeMin) || !finite(rangeMax)) reasons.push(MEASUREMENT_GATE_CODES.RANGE_MISSING);
  else if (rangeMin >= rangeMax) reasons.push(MEASUREMENT_GATE_CODES.RANGE_INVALID);

  if (!finite(semantic.sampling_period_s) || semantic.sampling_period_s <= 0) {
    reasons.push(MEASUREMENT_GATE_CODES.SAMPLING_PERIOD_MISSING);
  }

  const atMs = timestampMs(at);
  const fromMs = timestampMs(semantic.calibration_valid_from);
  const untilMs = timestampMs(semantic.calibration_valid_until);
  let calibration_status: CalibrationStatus = 'NOT_CONFIGURED';
  if (fromMs == null || untilMs == null) {
    reasons.push(MEASUREMENT_GATE_CODES.CALIBRATION_MISSING);
  } else if (fromMs > untilMs) {
    calibration_status = 'EXPIRED';
    reasons.push(MEASUREMENT_GATE_CODES.CALIBRATION_EXPIRED);
  } else if (atMs == null || atMs < fromMs) {
    calibration_status = 'NOT_YET_VALID';
    reasons.push(MEASUREMENT_GATE_CODES.CALIBRATION_NOT_YET_VALID);
  } else if (atMs > untilMs) {
    calibration_status = 'EXPIRED';
    reasons.push(MEASUREMENT_GATE_CODES.CALIBRATION_EXPIRED);
  } else {
    calibration_status = 'VALID';
  }

  const status: MeasurementStatus = semantic.measurement_status ?? 'UNKNOWN';
  if (status !== 'ACTIVE') reasons.push(MEASUREMENT_GATE_CODES.STATUS_NOT_ACTIVE);

  return {
    allowed: reasons.length === 0,
    reasons: unique(reasons),
    calibration_status,
  };
}

export function evaluateMeasurementValue(
  value: unknown,
  semantic: IndustrialFieldSemanticV1,
): MeasurementValueResult {
  const reasons: MeasurementGateCode[] = [];
  if (!finite(value)) return { allowed: false, reasons: [MEASUREMENT_GATE_CODES.VALUE_INVALID] };
  if (finite(semantic.instrument_range_min) && value < semantic.instrument_range_min) {
    reasons.push(MEASUREMENT_GATE_CODES.VALUE_OUT_OF_RANGE);
  }
  if (finite(semantic.instrument_range_max) && value > semantic.instrument_range_max) {
    reasons.push(MEASUREMENT_GATE_CODES.VALUE_OUT_OF_RANGE);
  }
  return { allowed: reasons.length === 0, reasons: unique(reasons) };
}

/** 默认允许两倍采样周期，且至少保留 60 秒的现场抖动窗口。 */
export function measurementMaxAgeSeconds(samplingPeriodSeconds: number, override?: number): number {
  if (finite(override) && override > 0) return override;
  return Math.max(60, samplingPeriodSeconds * 2);
}

/**
 * 将来源档案的 `{GOOD: "good", BAD: "bad"}` 约定转换成统一质量状态。
 * 没有约定或未命中约定都返回 UNKNOWN，禁止把未知质量码当成 good。
 */
export function classifyQualityCode(
  qualityCode: string | null | undefined,
  convention: Record<string, string> | null | undefined,
): QualityDisposition {
  if (!qualityCode || !qualityCode.trim()) return 'UNKNOWN';
  const code = qualityCode.trim().toLowerCase();
  for (const [key, configured] of Object.entries(convention ?? {})) {
    const keyNorm = key.trim().toUpperCase();
    const configuredNorm = String(configured).trim().toLowerCase();
    if (code !== configuredNorm && code !== keyNorm.toLowerCase()) continue;
    if (GOOD_QUALITY_KEYS.has(keyNorm)) return 'GOOD';
    if (BAD_QUALITY_KEYS.has(keyNorm)) return 'BAD';
  }
  return 'UNKNOWN';
}

export function evidenceGradeRank(grade: EvidenceGrade): number {
  return ['MEASURED', 'RECONCILED', 'DERIVED', 'MANUAL', 'ABSENT'].indexOf(grade);
}

