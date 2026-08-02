/** V6.2 C4：安全动态摘要编译器。 */
import { contentSha256 } from '../shared/contracts/canonical-hash';
import {
  TEMPORAL_SUMMARY_CONTRACT,
  TEMPORAL_SUMMARY_FORMULAS,
  TEMPORAL_SUMMARY_SCHEMA_SHA256,
  TEMPORAL_SUMMARY_SCHEMA_VERSION,
  type TemporalChangePoint,
  type TemporalCycleContext,
  type TemporalCycleSummary,
  type TemporalDerivedStatus,
  type TemporalDerivedValue,
  type TemporalEvidenceWindow,
  type TemporalFieldInput,
  type TemporalFieldSummary,
  type TemporalObservation,
  type TemporalSummaryExcludedObservation,
  type TemporalSummaryInput,
  type TemporalSummaryResult,
  type TemporalSummaryFormulaId,
  type TemporalTimepoint,
} from '../shared/contracts/temporal-summary';
import { peltChangePoints } from './steady-state-detector';

const INVALID_QUALITY = new Set(['INVALID', 'BAD', 'REJECTED', 'MISSING', 'CONFLICT', 'OUT_OF_RANGE', 'STALE', 'REVOKED']);
const TIME_EPSILON_MS = 1;

export class TemporalSummaryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'TemporalSummaryError';
    this.code = code;
  }
}

interface ValidObservation extends TemporalObservation {
  time_ms: number;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TemporalSummaryError('C4_REQUIRED_SCOPE', `${label} 不能为空`);
  }
  return value.trim();
}

function parseTime(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TemporalSummaryError('C4_TIME_INVALID', `${label} 不是有效时间：${value}`);
  return parsed;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function round(value: number): number {
  return Number(value.toFixed(10));
}

function formula(id: TemporalSummaryFormulaId): string {
  return TEMPORAL_SUMMARY_FORMULAS[id];
}

function derived(
  formulaId: TemporalSummaryFormulaId,
  value: number | null,
  unit: string,
  sourceObservationIds: string[],
  status: TemporalDerivedStatus,
  reasonCodes: string[] = [],
): TemporalDerivedValue {
  return {
    value: value === null ? null : round(value),
    unit,
    formula_id: formulaId,
    formula: formula(formulaId),
    schema_hash: TEMPORAL_SUMMARY_SCHEMA_SHA256,
    source_observation_ids: [...sourceObservationIds],
    status,
    reason_codes: [...reasonCodes],
  };
}

function timepoint(
  formulaId: 'timepoint',
  observation: ValidObservation | null,
  unit: string,
  reasonCodes: string[] = [],
): TemporalTimepoint {
  const source = observation ? [observation.observation_id] : [];
  const status: TemporalDerivedStatus = observation ? 'AVAILABLE' : 'MISSING';
  return {
    ...derived(formulaId, observation?.value ?? null, unit, source, status, reasonCodes),
    timestamp: observation?.sampled_at ?? null,
  };
}

function emptyDerived(
  formulaId: TemporalSummaryFormulaId,
  unit: string,
  reason: string,
  sources: string[] = [],
): TemporalDerivedValue {
  return derived(formulaId, null, unit, sources, 'MISSING', [reason]);
}

function stableObservationIds(observations: readonly ValidObservation[]): string[] {
  return observations.map(item => item.observation_id).sort();
}

function validateWindow(window: TemporalEvidenceWindow): { startMs: number; endMs: number } {
  const startMs = parseTime(requiredText(window.start, 'evidence_window.start'), 'evidence_window.start');
  const endMs = parseTime(requiredText(window.end, 'evidence_window.end'), 'evidence_window.end');
  requiredText(window.timezone, 'evidence_window.timezone');
  if (endMs < startMs) throw new TemporalSummaryError('C4_WINDOW_INVALID', '证据窗结束时间早于开始时间');
  return { startMs, endMs };
}

function normalizeFieldInput(
  input: TemporalFieldInput,
  window: { startMs: number; endMs: number },
  excluded: TemporalSummaryExcludedObservation[],
): { fieldCode: string; declaredUnit: string | null; observations: ValidObservation[]; reasons: string[] } {
  const fieldCode = requiredText(input.field_code, 'field_code');
  const declaredUnit = typeof input.unit === 'string' && input.unit.trim() ? input.unit.trim() : null;
  const reasons: string[] = [];
  const valid: ValidObservation[] = [];
  const seenTimes = new Map<number, ValidObservation>();
  for (const raw of input.observations ?? []) {
    const observationId = typeof raw?.observation_id === 'string' ? raw.observation_id.trim() : '';
    const rawField = typeof raw?.field_code === 'string' ? raw.field_code.trim() : '';
    if (!observationId || rawField !== fieldCode) {
      if (observationId) excluded.push({ observation_id: observationId, field_code: rawField || fieldCode, reason_code: 'FIELD_SCOPE_MISMATCH' });
      continue;
    }
    if (!finite(raw.value)) {
      excluded.push({ observation_id: observationId, field_code: fieldCode, reason_code: 'NON_FINITE_VALUE' });
      continue;
    }
    const unit = typeof raw.unit === 'string' && raw.unit.trim() ? raw.unit.trim() : '';
    if (!unit || (declaredUnit && unit !== declaredUnit)) {
      excluded.push({ observation_id: observationId, field_code: fieldCode, reason_code: 'UNIT_MISSING_OR_MISMATCH' });
      reasons.push('C4_UNIT_MISMATCH');
      continue;
    }
    const timeMs = parseTime(raw.sampled_at, `${fieldCode}.${observationId}.sampled_at`);
    if (timeMs < window.startMs || timeMs > window.endMs) {
      excluded.push({ observation_id: observationId, field_code: fieldCode, reason_code: 'OUTSIDE_EVIDENCE_WINDOW' });
      continue;
    }
    const quality = raw.quality_status ?? 'VALID';
    if (quality === 'INVALID' || INVALID_QUALITY.has(String(quality).toUpperCase())) {
      excluded.push({ observation_id: observationId, field_code: fieldCode, reason_code: 'QUALITY_NOT_USABLE' });
      reasons.push('C4_QUALITY_NOT_USABLE');
      continue;
    }
    const observation: ValidObservation = { ...raw, field_code: fieldCode, unit, time_ms: timeMs };
    const prior = seenTimes.get(timeMs);
    if (prior) {
      excluded.push({ observation_id: observationId, field_code: fieldCode, reason_code: 'DUPLICATE_TIMESTAMP' });
      reasons.push('C4_DUPLICATE_TIMESTAMP');
      continue;
    }
    seenTimes.set(timeMs, observation);
    valid.push(observation);
  }
  valid.sort((a, b) => a.time_ms - b.time_ms || a.observation_id.localeCompare(b.observation_id));
  if (!declaredUnit && valid.length === 0) reasons.push('C4_UNIT_REQUIRED');
  const units = new Set(valid.map(item => item.unit));
  if (units.size > 1) reasons.push('C4_UNIT_MISMATCH');
  return { fieldCode, declaredUnit: declaredUnit ?? valid[0]?.unit ?? null, observations: valid, reasons: [...new Set(reasons)] };
}

function buildFieldSummary(
  normalized: ReturnType<typeof normalizeFieldInput>,
): TemporalFieldSummary {
  const observations = normalized.observations;
  const sourceIds = stableObservationIds(observations);
  const unit = normalized.declaredUnit;
  const reasonCodes = [...normalized.reasons];
  const blocked = reasonCodes.some(code => code === 'C4_UNIT_MISMATCH' || code === 'C4_DUPLICATE_TIMESTAMP' || code === 'C4_QUALITY_NOT_USABLE');
  const usable = !blocked && observations.length > 0 && !!unit;
  if (!usable && observations.length === 0) reasonCodes.push('C4_NO_VALID_OBSERVATION');
  const valueUnit = unit ?? 'unknown';
  const metricStatus: TemporalDerivedStatus = usable ? 'AVAILABLE' : 'BLOCKED';
  const values = observations.map(item => item.value);
  const meanValue = usable ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const variance = usable && meanValue !== null
    ? values.reduce((sum, value) => sum + (value - meanValue) ** 2, 0) / values.length
    : null;
  const minValue = usable ? Math.min(...values) : null;
  const maxValue = usable ? Math.max(...values) : null;

  let slopeValue: number | null = null;
  if (usable && observations.length >= 2) {
    const t0 = observations[0].time_ms / 3_600_000;
    const times = observations.map(item => item.time_ms / 3_600_000 - t0);
    const tMean = times.reduce((sum, value) => sum + value, 0) / times.length;
    const xMean = meanValue as number;
    let numerator = 0;
    let denominator = 0;
    for (let i = 0; i < times.length; i += 1) {
      numerator += (times[i] - tMean) * (values[i] - xMean);
      denominator += (times[i] - tMean) ** 2;
    }
    if (denominator > 0) slopeValue = numerator / denominator;
    else reasonCodes.push('C4_SLOPE_TIME_AXIS_INVALID');
  } else if (usable) {
    reasonCodes.push('C4_SLOPE_INSUFFICIENT_POINTS');
  }

  const t0 = observations.length >= 1 ? observations[observations.length - 1] : null;
  const t1 = observations.length >= 2 ? observations[observations.length - 2] : null;
  const t2 = observations.length >= 3 ? observations[observations.length - 3] : null;
  const timepoints = {
    t_minus_2: timepoint('timepoint', t2, valueUnit, t2 ? [] : ['C4_T_MINUS_2_MISSING']),
    t_minus_1: timepoint('timepoint', t1, valueUnit, t1 ? [] : ['C4_T_MINUS_1_MISSING']),
    t0: timepoint('timepoint', t0, valueUnit, t0 ? [] : ['C4_T0_MISSING']),
  };

  const canDeriveDelta = usable && t0 && t1 && minValue !== null && maxValue !== null && meanValue !== null;
  const scale = canDeriveDelta ? Math.max(Math.abs(meanValue as number), (maxValue as number) - (minValue as number)) : 0;
  const delta = canDeriveDelta && scale > 0
    ? derived('delta', (t0!.value - t1!.value) / scale, '1', [t1!.observation_id, t0!.observation_id], 'AVAILABLE')
    : emptyDerived('delta', '1', !usable ? 'C4_FIELD_BLOCKED' : scale <= 0 ? 'C4_ZERO_REFERENCE_SCALE' : 'C4_T_MINUS_1_MISSING', sourceIds);
  const canDeriveCurvature = canDeriveDelta && !!t2;
  const curvature = canDeriveCurvature && scale > 0
    ? derived('curvature', (t0!.value - 2 * t1!.value + t2!.value) / scale, '1', [t2!.observation_id, t1!.observation_id, t0!.observation_id], 'AVAILABLE')
    : emptyDerived('curvature', '1', !usable ? 'C4_FIELD_BLOCKED' : !t2 ? 'C4_T_MINUS_2_MISSING' : 'C4_ZERO_REFERENCE_SCALE', sourceIds);

  let changePoints: TemporalChangePoint[] = [];
  if (usable && observations.length >= 10) {
    const indices = peltChangePoints(values, { minSegment: 5 });
    changePoints = indices
      .filter(index => index > 0 && index < observations.length)
      .map(index => ({
        index,
        timestamp: observations[index].sampled_at,
        observation_id: observations[index].observation_id,
        method: 'pelt_l2_bic_v1',
        formula_id: 'changePoint' as const,
        formula: formula('changePoint'),
        schema_hash: TEMPORAL_SUMMARY_SCHEMA_SHA256,
        source_observation_ids: sourceIds,
      }));
  } else {
    reasonCodes.push(usable ? 'C4_CHANGE_POINT_INSUFFICIENT_POINTS' : 'C4_FIELD_BLOCKED');
  }

  const status: TemporalFieldSummary['status'] = !usable
    ? 'BLOCKED'
    : reasonCodes.length > 0 || delta.status !== 'AVAILABLE' || curvature.status !== 'AVAILABLE'
      ? 'DEGRADED'
      : 'READY';
  return {
    field_code: normalized.fieldCode,
    unit,
    source_observation_ids: sourceIds,
    mean: usable ? derived('mean', meanValue, valueUnit, sourceIds, metricStatus) : emptyDerived('mean', valueUnit, 'C4_FIELD_BLOCKED', sourceIds),
    std: usable ? derived('std', Math.sqrt(variance as number), valueUnit, sourceIds, metricStatus) : emptyDerived('std', valueUnit, 'C4_FIELD_BLOCKED', sourceIds),
    min: usable ? derived('min', minValue, valueUnit, sourceIds, metricStatus) : emptyDerived('min', valueUnit, 'C4_FIELD_BLOCKED', sourceIds),
    max: usable ? derived('max', maxValue, valueUnit, sourceIds, metricStatus) : emptyDerived('max', valueUnit, 'C4_FIELD_BLOCKED', sourceIds),
    slope: slopeValue !== null
      ? derived('slope', slopeValue, `${valueUnit}/h`, sourceIds, 'AVAILABLE')
      : emptyDerived('slope', `${valueUnit}/h`, !usable
        ? 'C4_FIELD_BLOCKED'
        : observations.length < 2
          ? 'C4_SLOPE_INSUFFICIENT_POINTS'
          : 'C4_SLOPE_UNAVAILABLE', sourceIds),
    n: usable ? derived('n', observations.length, 'count', sourceIds, 'AVAILABLE') : emptyDerived('n', 'count', 'C4_FIELD_BLOCKED', sourceIds),
    timepoints,
    dimensionless_derivatives: { delta, curvature },
    change_points: changePoints,
    status,
    reason_codes: [...new Set(reasonCodes)],
  };
}

function cycleSummary(context: TemporalCycleContext | null | undefined): TemporalCycleSummary {
  const cycleId = typeof context?.cycle_id === 'string' && context.cycle_id.trim() ? context.cycle_id.trim() : null;
  const phase = finite(context?.phase_hours) && (context?.phase_hours as number) >= 0 ? context?.phase_hours as number : null;
  const duration = finite(context?.duration_hours) && (context?.duration_hours as number) > 0 ? context?.duration_hours as number : null;
  const phaseSources: string[] = cycleId ? [`cycle:${cycleId}`] : [];
  const phaseMetric = phase !== null
    ? derived('cyclePhase', phase, 'hour', phaseSources, 'AVAILABLE')
    : emptyDerived('cyclePhase', 'hour', 'C4_CYCLE_PHASE_MISSING', phaseSources);
  const ratioMetric = phase !== null && duration !== null && phase <= duration
    ? derived('cyclePhaseRatio', phase / duration, '1', phaseSources, 'AVAILABLE')
    : emptyDerived('cyclePhaseRatio', '1', phase === null ? 'C4_CYCLE_PHASE_MISSING' : duration === null ? 'C4_CYCLE_DURATION_MISSING' : 'C4_CYCLE_PHASE_INVALID', phaseSources);
  return { cycle_id: cycleId, phase_hours: phaseMetric, phase_ratio: ratioMetric };
}

function alignment(input: TemporalSummaryInput): TemporalSummaryResult['alignment'] {
  const reasons: string[] = [];
  if (!input.lag_policy_sha256) reasons.push('I4_LAG_POLICY_MISSING');
  if (!input.multi_rate_policy_sha256) reasons.push('I4_MULTI_RATE_POLICY_MISSING');
  return {
    lag_policy_sha256: input.lag_policy_sha256 ?? null,
    multi_rate_policy_sha256: input.multi_rate_policy_sha256 ?? null,
    status: reasons.length === 0 ? 'READY' : 'DEGRADED',
    reason_codes: reasons,
  };
}

export class TemporalSummaryService {
  compile(input: TemporalSummaryInput): TemporalSummaryResult {
    const processCode = requiredText(input.process_code, 'process_code');
    const evidenceWindow = {
      start: requiredText(input.evidence_window?.start, 'evidence_window.start'),
      end: requiredText(input.evidence_window?.end, 'evidence_window.end'),
      timezone: requiredText(input.evidence_window?.timezone, 'evidence_window.timezone'),
    };
    const window = validateWindow(evidenceWindow);
    const excluded: TemporalSummaryExcludedObservation[] = [];
    const fields = (input.fields ?? [])
      .map(field => buildFieldSummary(normalizeFieldInput(field, window, excluded)))
      .sort((a, b) => a.field_code.localeCompare(b.field_code));
    const align = alignment(input);
    const issues = [...align.reason_codes];
    for (const field of fields) issues.push(...field.reason_codes);
    const base = {
      contract: TEMPORAL_SUMMARY_CONTRACT,
      schema_version: TEMPORAL_SUMMARY_SCHEMA_VERSION,
      schema_hash: TEMPORAL_SUMMARY_SCHEMA_SHA256,
      process_code: processCode,
      evidence_window: evidenceWindow,
      alignment: align,
      fields,
      cycle: cycleSummary(input.cycle_context),
      excluded_observations: excluded.sort((a, b) => a.field_code.localeCompare(b.field_code) || a.observation_id.localeCompare(b.observation_id) || a.reason_code.localeCompare(b.reason_code)),
      issues: [...new Set(issues)].sort(),
    };
    return { ...base, canonical_hash: contentSha256(base) };
  }
}

export const temporalSummaryService = new TemporalSummaryService();
