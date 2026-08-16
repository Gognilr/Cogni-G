/** V6.5 heavy/R6 显式交付路径的静态契约。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const deliveryScript = fs.readFileSync(path.join(root, 'scripts', 'v65-delivery-gate.js'), 'utf8');
const verifyBody = String(pkg.scripts['verify:body'] || '');
const nightly = String(pkg.scripts['verify:nightly'] || '');

assert.strictEqual(pkg.scripts['verify:v65-delivery'], 'node scripts/v65-delivery-gate.js',
  'V6.5 交付重门必须有显式编排入口');
for (const required of ['runNpm(\'build\')', "runNpm('test:v65-heavy')", "runNpm('test:v65-r6-field-artifact'", '--db-path', '--backup-dir']) {
  assert.ok(deliveryScript.includes(required), `交付编排器缺少：${required}`);
}
assert.ok(nightly.includes('npm run test:v65-heavy'), 'nightly 必须保留 heavy 覆盖');
assert.ok(!verifyBody.includes('test:v65-heavy'), '普通 verify:body 不应吞入分钟级 heavy');
assert.ok(!verifyBody.includes('test:v65-r6-field-artifact'), '普通 verify:body 不应调用要求外部路径的 R6');
console.log('V6.5 delivery routing contract: PASS');
