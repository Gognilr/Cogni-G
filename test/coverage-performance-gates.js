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
assert.strictEqual(pkg.scripts['test:quality-gates'], 'node test/coverage-performance-gates.js && npm run test:v62-closeout && npm run test:v63-b1-sbom && npm run test:v63-s1-settings-control && npm run test:v63-s3-candidate-governance && npm run test:v63-c1-ci && npm run test:v63-h1-semantic-hash && npm run test:v57-t3-fault-injection && npm run test:v63-r1-pipeline && npm run test:v63-r2-decision-ui && npm run test:v63-r2-preload-classification && npm run test:v63-q1-online-ml-gate && npm run test:v63-q1-windows-reparse-gate');
assert.strictEqual(pkg.scripts['coverage:gate'], 'node scripts/coverage-gate.js');
assert.strictEqual(pkg.scripts['performance:gate'], 'node scripts/performance-gate.js');
assert(pkg.scripts['verify:body'].includes('npm run test:remediation-auth-a11y'));
assert(pkg.scripts['verify:body'].includes('npm run test:remediation-main-thread'));
assert(pkg.scripts['verify:nightly'].includes('npm run coverage:gate'));
assert(pkg.scripts['verify:nightly'].includes('npm run performance:gate'));

console.log('coverage/performance gate contracts: PASS');
