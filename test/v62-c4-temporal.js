'use strict';

/* V6.2 C4：安全动态摘要编译专项门 TC62-TEMPORAL。 */
const assert = require('assert');
const { temporalSummaryService, TemporalSummaryError } = require('../dist/services/temporal-summary-service');
const { TEMPORAL_SUMMARY_SCHEMA_SHA256 } = require('../dist/shared/contracts/temporal-summary');

const window = {
  start: '2026-08-01T00:00:00.000Z',
  end: '2026-08-01T12:00:00.000Z',
  timezone: 'UTC',
};

function observation(fieldCode, index, value, unit = 'kg/h', quality_status = 'VALID') {
  return {
    observation_id: `${fieldCode}-${index}`,
    field_code: fieldCode,
    sampled_at: `2026-08-01T${String(index).padStart(2, '0')}:00:00.000Z`,
    value,
    unit,
    quality_status,
  };
}

function assertEvidence(value) {
  assert.strictEqual(value.schema_hash, TEMPORAL_SUMMARY_SCHEMA_SHA256);
  assert(value.formula_id, 'derived value must identify its formula');
  assert(value.formula, 'derived value must carry its formula');
  assert(value.unit, 'derived value must carry a unit');
  assert(Array.isArray(value.source_observation_ids));
}

function allDerived(field) {
  return [
    field.mean, field.std, field.min, field.max, field.slope, field.n,
    field.timepoints.t_minus_2, field.timepoints.t_minus_1, field.timepoints.t0,
    field.dimensionless_derivatives.delta, field.dimensionless_derivatives.curvature,
  ];
}

const tempValues = [10, 10.1, 10.2, 10.1, 10.2, 10.1, 30, 30.1, 30, 30.2, 30.1, 30];
const tempObservations = tempValues.map((value, index) => observation('flow', index, value));
const baseInput = {
  process_code: 'C4-PROCESS-A',
  evidence_window: window,
  lag_policy_sha256: 'a'.repeat(64),
  multi_rate_policy_sha256: 'b'.repeat(64),
  fields: [
    { field_code: 'flow', unit: 'kg/h', observations: tempObservations },
    { field_code: 'pressure', unit: 'kPa', observations: [
      observation('pressure', 0, 1, 'kPa'),
      observation('pressure', 1, 2, 'kPa'),
      observation('pressure', 2, 3, 'kPa'),
    ] },
  ],
  cycle_context: { cycle_id: 'cycle-7', phase_hours: 6, duration_hours: 24 },
};

const result = temporalSummaryService.compile(baseInput);
assert.strictEqual(result.contract, 'temporal_summary.v1');
assert.strictEqual(result.schema_hash, TEMPORAL_SUMMARY_SCHEMA_SHA256);
assert.strictEqual(result.alignment.status, 'READY');
assert.strictEqual(result.fields.length, 2);

const flow = result.fields.find(field => field.field_code === 'flow');
assert(flow);
assert.strictEqual(flow.unit, 'kg/h');
assert.strictEqual(flow.n.value, 12);
assert.strictEqual(flow.min.value, 10);
assert.strictEqual(flow.max.value, 30.2);
assert.strictEqual(flow.timepoints.t0.value, 30);
assert.strictEqual(flow.timepoints.t_minus_1.value, 30.1);
assert.strictEqual(flow.timepoints.t_minus_2.value, 30.2);
assert.strictEqual(flow.slope.unit, 'kg/h/h');
assert(flow.slope.value > 0, 'OLS slope must use explicit observation timestamps');
assert.strictEqual(flow.dimensionless_derivatives.delta.unit, '1');
assert.strictEqual(flow.dimensionless_derivatives.curvature.unit, '1');
for (const value of allDerived(flow)) assertEvidence(value);
for (const changePoint of flow.change_points) {
  assert.strictEqual(changePoint.formula_id, 'changePoint');
  assert.strictEqual(changePoint.schema_hash, TEMPORAL_SUMMARY_SCHEMA_SHA256);
  assert.strictEqual(changePoint.method, 'pelt_l2_bic_v1');
}

assert.strictEqual(result.cycle.phase_hours.value, 6);
assert.strictEqual(result.cycle.phase_ratio.value, 0.25);
assertEvidence(result.cycle.phase_hours);
assertEvidence(result.cycle.phase_ratio);

const reordered = temporalSummaryService.compile({
  ...baseInput,
  fields: [...baseInput.fields].reverse().map(field => ({ ...field, observations: [...field.observations].reverse() })),
});
assert.strictEqual(reordered.canonical_hash, result.canonical_hash, 'ordering is not part of the temporal summary identity');

const unsafe = temporalSummaryService.compile({
  ...baseInput,
  lag_policy_sha256: null,
  multi_rate_policy_sha256: null,
  fields: [
    { field_code: 'bad-unit', unit: 'kg/h', observations: [observation('bad-unit', 1, 3, 't/h'), observation('bad-unit', 2, 4, 'kg/h')] },
    { field_code: 'outside', unit: 'kg/h', observations: [{ ...observation('outside', 1, 3), sampled_at: '2026-07-31T23:00:00.000Z' }] },
    { field_code: 'bad-quality', unit: 'kg/h', observations: [observation('bad-quality', 1, 3, 'kg/h', 'INVALID')] },
    { field_code: 'single', unit: 'kg/h', observations: [observation('single', 1, 3)] },
  ],
});
assert.strictEqual(unsafe.alignment.status, 'DEGRADED');
assert(unsafe.alignment.reason_codes.includes('I4_LAG_POLICY_MISSING'));
assert(unsafe.alignment.reason_codes.includes('I4_MULTI_RATE_POLICY_MISSING'));
assert(unsafe.excluded_observations.some(item => item.reason_code === 'OUTSIDE_EVIDENCE_WINDOW'));
assert(unsafe.excluded_observations.some(item => item.reason_code === 'QUALITY_NOT_USABLE'));
const badUnit = unsafe.fields.find(field => field.field_code === 'bad-unit');
assert.strictEqual(badUnit.status, 'BLOCKED');
assert(badUnit.reason_codes.includes('C4_UNIT_MISMATCH'));
const single = unsafe.fields.find(field => field.field_code === 'single');
assert.strictEqual(single.slope.value, null);
assert(single.slope.reason_codes.includes('C4_SLOPE_INSUFFICIENT_POINTS'));
assert(single.timepoints.t_minus_1.reason_codes.includes('C4_T_MINUS_1_MISSING'));

assert.throws(
  () => temporalSummaryService.compile({ ...baseInput, process_code: ' ' }),
  error => error instanceof TemporalSummaryError && error.code === 'C4_REQUIRED_SCOPE',
);

console.log('V6.2 C4 temporal summary passed: formula/unit/schema evidence, explicit time axis, safe units, change points, cycle phase, dimensionless derivatives, deterministic hash');
