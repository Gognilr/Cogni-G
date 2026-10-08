'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { aggregateCoverage, evaluateCoverage } = require('../scripts/coverage-gate');
const { evaluatePerformance } = require('../scripts/performance-gate');

const root = path.resolve(__dirname, '..');
const target = 'dist/main/ipc/auth.js';
const url = pathToFileURL(path.join(root, target)).href;
const coverage = aggregateCoverage([{
  result: [{
    url,
    functions: [
      { functionName: 'covered', ranges: [{ startOffset: 0, endOffset: 10, count: 1 }] },
      { functionName: 'missed', ranges: [{ startOffset: 11, endOffset: 20, count: 0 }] },
    ],
  }],
}], { overallFunctionPercent: 50, files: { [target]: 50 } }, root);
assert.strictEqual(coverage.files[target].percent, 50);
assert.deepStrictEqual(evaluateCoverage(coverage), []);

const absent = aggregateCoverage([], { overallFunctionPercent: 1, files: { [target]: 1 } }, root);
assert(evaluateCoverage(absent).some((message) => message.includes('未出现在')));

const externalTarget = 'dist/services/external-model-call-service.js';
const externalSource = fs.readFileSync(path.join(root, externalTarget), 'utf8');
const pointMarker = '_approval = _osr.createApproval({';
const pointOffset = externalSource.indexOf(pointMarker);
assert(pointOffset >= 0, 'coverage fixture marker must exist in the compiled target');
const pointThresholds = {
  overallFunctionPercent: 1,
  files: { [externalTarget]: 1 },
  requiredPoints: { [externalTarget]: [{ name: 'outbound_create', marker: pointMarker }] },
};
const coveredPoint = aggregateCoverage([{ result: [{
  url: pathToFileURL(path.join(root, externalTarget)).href,
  functions: [{ functionName: 'callExternalModel', ranges: [{ startOffset: 0, endOffset: externalSource.length, count: 1 }] }],
}] }], pointThresholds, root);
assert.deepStrictEqual(evaluateCoverage(coveredPoint), []);
const missedPoint = aggregateCoverage([{ result: [{
  url: pathToFileURL(path.join(root, externalTarget)).href,
  functions: [{ functionName: 'callExternalModel', ranges: [
    { startOffset: 0, endOffset: externalSource.length, count: 1 },
    { startOffset: pointOffset, endOffset: pointOffset + pointMarker.length, count: 0 },
  ] }],
}] }], pointThresholds, root);
assert(evaluateCoverage(missedPoint).some((message) => message.includes('缺少 V8 执行证据')));
const missingMarker = aggregateCoverage([], {
  overallFunctionPercent: 0,
  files: { [externalTarget]: 0 },
  requiredPoints: { [externalTarget]: [{ name: 'renamed_range', marker: '__COVERAGE_MARKER_MUST_NOT_EXIST__' }] },
}, root);
assert(evaluateCoverage(missingMarker).some((message) => message.includes('标记缺失或不唯一')));

const thresholds = {
  minimumScale: 100000,
  minimumQueryCount: 1,
  maximumMedianMs: 250,
  maximumSampleMs: 750,
  maximumScanMedianMs: 50,
};
assert.deepStrictEqual(evaluatePerformance({
  scale: 100000,
  results: [{ name: 'indexed', medianMs: 12, maxMs: 20, flag: 'INDEX' }],
}, thresholds), []);
assert(evaluatePerformance({
  scale: 99999,
  results: [{ name: 'scan', medianMs: 60, maxMs: 800, flag: 'SCAN' }],
}, thresholds).length >= 3);

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const coverageThresholds = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'coverage-thresholds.json'), 'utf8'));
assert(coverageThresholds.overallFunctionPercent >= 50, 'overall coverage threshold must not be relaxed');
assert(coverageThresholds.files['dist/services/external-model-call-service.js'] >= 30, 'existing external-model threshold must not be relaxed');
assert(coverageThresholds.files['dist/main/entity-access-guard.js'] > 0, 'entity access guard must be in the real V8 gate');
assert(coverageThresholds.files['dist/services/champion-challenger-service.js'] > 0, 'champion/challenger must be in the real V8 gate');
assert.strictEqual(coverageThresholds.requiredPoints['dist/services/external-model-call-service.js'].length, 4, 'outbound approval segment must keep four strict execution points');
const qualityGates = pkg.scripts['test:quality-gates'];
for (const requiredGate of [
  'node test/coverage-performance-gates.js',
  'npm run test:v62-closeout',
  'npm run test:v63-b1-sbom',
  'npm run test:v63-s1-settings-control',
  'npm run test:v63-s3-candidate-governance',
  'npm run test:v63-c1-ci',
  'npm run test:v63-h1-semantic-hash',
  'npm run test:v57-t3-fault-injection',
  'npm run test:v63-r1-pipeline',
  'npm run test:v63-r2-decision-ui',
  'npm run test:v63-r2-preload-classification',
  'npm run test:v63-q1-online-ml-gate',
  'npm run test:v63-q1-windows-reparse-gate',
  'npm run test:v63-q1-performance-boundary',
  'npm run test:v68-b6-feedback-prefill',
]) {
  assert(qualityGates.includes(requiredGate), `test:quality-gates 缺少必需门：${requiredGate}`);
}
assert(
  qualityGates.indexOf('npm run test:v63-q1-online-ml-gate') < qualityGates.indexOf('npm run test:v63-q1-performance-boundary'),
  'online ML gate must run before performance boundary',
);
// V6.8 S4-2b 复核：Windows cmd 单条命令上限 8191 字符，超了 npm 只报「The command line is too long.」、整条链一项不跑。
// 链太长就拆成子脚本（如 test:quality-gates → test:quality-gates-v68），不要等到 verify 里才炸。
for (const [name, body] of Object.entries(pkg.scripts)) {
  assert(body.length <= 8000, `package.json 脚本 ${name} 长 ${body.length} 字符，超过 Windows 命令行安全上限 8000，请拆成子脚本`);
}
assert.strictEqual(pkg.scripts['coverage:gate'], 'node scripts/coverage-gate.js');
assert.strictEqual(pkg.scripts['performance:gate'], 'node scripts/performance-gate.js');
assert.strictEqual(pkg.scripts['test:v63-q1-performance-boundary'], 'node test/v63-q1-performance-boundary.js');
assert(pkg.scripts['verify:body'].includes('npm run test:remediation-auth-a11y'));
assert(pkg.scripts['verify:body'].includes('npm run test:remediation-main-thread'));
assert(pkg.scripts['verify:body'].includes('npm run test:v57-t3-fault-injection'));
assert(pkg.scripts['verify:nightly'].includes('npm run coverage:gate'));
assert(pkg.scripts['verify:nightly'].includes('npm run performance:gate'));

console.log('coverage/performance gate contracts: PASS');
