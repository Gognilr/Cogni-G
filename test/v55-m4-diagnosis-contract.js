/* V5.5 M4：未校准 noisy-OR 只作为相对怀疑度排序的纯函数回归。 */
const assert = require('assert');
const path = require('path');

const { normalizeRelativeSuspicion } = require(path.join(__dirname, '..', 'dist', 'services', 'diagnosis-score'));

const scores = normalizeRelativeSuspicion(new Map([
  ['根因A', Math.log(3)],
  ['根因B', Math.log(1)],
]));

assert.strictEqual(scores.get('根因A'), 0.75, '相对怀疑度必须稳定归一，供排序而非概率叙述');
assert.strictEqual(scores.get('根因B'), 0.25, '相对怀疑度必须稳定归一，供排序而非概率叙述');
assert.strictEqual(normalizeRelativeSuspicion(new Map()).size, 0, '空输入必须返回空结果');
console.log('V5.5 M4 diagnosis contract tests passed');
