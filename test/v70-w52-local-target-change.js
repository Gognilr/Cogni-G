'use strict';

const assert = require('node:assert/strict');
const { normalizeLocalTaskTargetChange: normalize } = require('../dist/shared/contracts/local-task-target-change');
const field = { fieldCode: 'sample-attr', unit: '%', scale: 'percent_0_to_100' };
const base = {
  schema_version: 1, field_code: 'sample-attr', kind: 'absolute', direction: 'decrease', magnitude: '0.010',
  baseline: { source: 'operator_declared', value: '2.500', unit: '%' },
};
const make = (patch, baselinePatch = {}) => ({ ...base, ...patch, baseline: { ...base.baseline, ...baselinePatch } });
const target = (patch, baselinePatch, metadata = field) => normalize(make(patch, baselinePatch), metadata);
assert.strictEqual(normalize(null, field), null);
assert.throws(() => normalize('降低0.01', field), { errorCode: 'INVALID_TARGET_CHANGE' });
const absolute = target({ kind: 'absolute' });
assert.strictEqual(absolute.intent.kind, 'absolute');
assert.strictEqual(absolute.intent.magnitude, '0.01');
assert.deepStrictEqual(absolute.equivalent, { targetValue: '2.49', unit: '%' });
const points = target({ kind: 'percentage_point' });
assert.strictEqual(points.intent.kind, 'percentage_point');
assert.deepStrictEqual(points.equivalent, { targetValue: '2.49', unit: '%' });
const relative = target({ kind: 'relative_percent', magnitude: '1' });
assert.strictEqual(relative.intent.kind, 'relative_percent');
assert.deepStrictEqual(relative.equivalent, { targetValue: '2.475', unit: '%' });
assert.deepStrictEqual(target({ kind: 'relative_percent', direction: 'increase', magnitude: '0.001' }).equivalent,
  { targetValue: '2.500025', unit: '%' });
const temperature = { ...field, unit: '°C', scale: 'other' };
assert.deepStrictEqual(target({ direction: 'increase', magnitude: '0.1' }, { value: '-1', unit: '°C' }, temperature).equivalent,
  { targetValue: '-0.9', unit: '°C' });
const physical = { ...field, unit: 'kg', scale: 'ratio_scale' };
assert.deepStrictEqual(target({ kind: 'relative_percent', magnitude: '10' }, { value: '20', unit: 'kg' }, physical).equivalent,
  { targetValue: '18', unit: 'kg' });
for (const value of ['0', '-0.01', '0,31', '1e-2', '1.2%', 'NaN', ' 0.1', '0.1\n', '1234567890123', 0.1, null]) {
  assert.throws(() => target({ magnitude: value }), { errorCode: 'INVALID_TARGET_CHANGE' });
}
for (const check of [
  () => target({ schema_version: 2 }),
  () => target({ field_code: 'next-process' }),
  () => target({ override: true }),
  () => target({ kind: 'range' }),
  () => target({ direction: 'holding' }),
  () => target({}, { unit: 'ppm' }),
  () => target({}, { source: 'guess' }),
  () => target({}, { value: '0.001' }),
  () => target({ kind: 'relative_percent' }, { value: '0' }),
  () => target({ kind: 'relative_percent' }, { value: '-1' }),
  () => target({ kind: 'relative_percent' }, { unit: '°C' }, temperature),
  () => target({ kind: 'percentage_point' }, { unit: 'kg' }, physical),
  () => target({ kind: 'percentage_point' }, {}, { ...field, scale: 'other' }),
  () => target({ kind: 'percentage_point', direction: 'increase', magnitude: '2' }, { value: '99' }),
  () => target({ kind: 'absolute' }, { value: '-1' }),
]) assert.throws(check, { errorCode: 'INVALID_TARGET_CHANGE' });
assert.strictEqual(normalize(relative.intent, field).equivalent.targetValue, '2.475');
// Same number, different meaning. Even the two numerically equal intents stay distinct.
assert.strictEqual(target({kind:'relative_percent'}).equivalent.targetValue,'2.49975');
assert.notDeepEqual(points.intent,absolute.intent);
assert.strictEqual(target({kind:'relative_percent',magnitude:'100'}).equivalent.targetValue,'0');
assert.strictEqual(target({kind:'percentage_point',direction:'increase',magnitude:'0.01'},{value:'99.99'}).equivalent.targetValue,'100');
assert.strictEqual(target({kind:'relative_percent',direction:'increase',magnitude:'0.000000001'},
  {value:'0.000000001'}).equivalent.targetValue,'0.00000000100000000001');
for (const bad of [null, {...field,unit:11}, {...field,unit:'x\ny'}, {...field,scale:'other'},
  {...field,scale:'ratio_scale'}, {...field,unit:'kg'}]) {
  assert.throws(()=>normalize(make({}, {unit:bad && bad.unit}),bad),{errorCode:'INVALID_TARGET_CHANGE'});
}
assert.throws(()=>target({kind:'relative_percent',magnitude:'100.000000001'}),{errorCode:'INVALID_TARGET_CHANGE'});
assert.throws(()=>target({kind:'percentage_point',direction:'increase',magnitude:'0.000000001'},{value:'100'}),
  {errorCode:'INVALID_TARGET_CHANGE'});
assert.throws(()=>target({kind:'absolute'},{selected_for_export:true}),{errorCode:'INVALID_TARGET_CHANGE'});
console.log('PASS Q029 three distinct typed local goal intents; no inference from legacy text, exact scale checks');
