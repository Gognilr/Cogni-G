'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveDiagnosticOutput } = require('./diagnostic-output');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_TESTS = [
  'test/p1-state-auth-audit.js',
  'test/v57-m5-decision-evidence.js',
];

function normalizeUrl(url) {
  try {
    const pathname = new URL(url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    return decodeURIComponent(pathname).replace(/\\/g, '/').toLowerCase();
  } catch (_) {
    return String(url || '').replace(/\\/g, '/').toLowerCase();
  }
}

function functionKey(fn) {
  const first = fn.ranges && fn.ranges[0];
  return `${fn.functionName || '<anonymous>'}:${first ? first.startOffset : -1}:${first ? first.endOffset : -1}`;
}

function aggregateCoverage(documents, thresholds, rootDir) {
  const merged = new Map();
  for (const document of documents) {
    for (const script of document.result || []) {
      const normalized = normalizeUrl(script.url);
      for (const relative of Object.keys(thresholds.files)) {
        const expected = path.resolve(rootDir, relative).replace(/\\/g, '/').toLowerCase();
        if (normalized !== expected) continue;
        let functions = merged.get(relative);
        if (!functions) {
          functions = new Map();
          merged.set(relative, functions);
        }
        for (const fn of script.functions || []) {
          const key = functionKey(fn);
          const covered = (fn.ranges || []).some((range) => Number(range.count) > 0);
          functions.set(key, Boolean(functions.get(key) || covered));
        }
      }
    }
  }

  const files = {};
  let total = 0;
  let covered = 0;
  for (const [relative, minimum] of Object.entries(thresholds.files)) {
    const functions = merged.get(relative);
    const fileTotal = functions ? functions.size : 0;
    const fileCovered = functions ? [...functions.values()].filter(Boolean).length : 0;
    const percent = fileTotal === 0 ? 0 : Number((fileCovered * 100 / fileTotal).toFixed(2));
    files[relative] = { covered: fileCovered, total: fileTotal, percent, minimum };
    total += fileTotal;
    covered += fileCovered;
  }
  const overallPercent = total === 0 ? 0 : Number((covered * 100 / total).toFixed(2));
  return {
    files,
    overall: {
      covered,
      total,
      percent: overallPercent,
      minimum: thresholds.overallFunctionPercent,
    },
  };
}

function evaluateCoverage(report) {
  const failures = [];
  for (const [file, result] of Object.entries(report.files)) {
    if (result.total === 0) failures.push(`${file} 未出现在 V8 覆盖率数据中`);
    else if (result.percent < result.minimum) {
      failures.push(`${file} 函数覆盖率 ${result.percent}% < ${result.minimum}%`);
    }
  }
  if (report.overall.percent < report.overall.minimum) {
    failures.push(`关键模块总函数覆盖率 ${report.overall.percent}% < ${report.overall.minimum}%`);
  }
  return failures;
}

function runGate(argv = process.argv.slice(2)) {
  const thresholds = JSON.parse(fs.readFileSync(path.join(__dirname, 'coverage-thresholds.json'), 'utf8'));
  const output = resolveDiagnosticOutput(argv, {
    name: 'coverage-gate',
    baselineDir: path.join(ROOT, 'docs', 'V5.2', 'metrics'),
  });
  const coverageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v8-coverage-'));
  const electron = require('electron');
  try {
    for (const testFile of DEFAULT_TESTS) {
      const child = spawnSync(electron, ['--no-sandbox', testFile], {
        cwd: ROOT,
        env: { ...process.env, NODE_V8_COVERAGE: coverageDir },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 180000,
      });
      process.stdout.write(child.stdout || '');
      process.stderr.write(child.stderr || '');
      if (child.error) throw child.error;
      if (child.status !== 0) throw new Error(`覆盖率测试失败：${testFile}（退出码 ${child.status}）`);
    }

    const documents = fs.readdirSync(coverageDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(fs.readFileSync(path.join(coverageDir, name), 'utf8')));
    const report = aggregateCoverage(documents, thresholds, ROOT);
    const failures = evaluateCoverage(report);
    fs.mkdirSync(output.outputDir, { recursive: true });
    const reportPath = path.join(output.outputDir, 'coverage-gate.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      generatedAt: new Date().toISOString(),
      tests: DEFAULT_TESTS,
      ...report,
      passed: failures.length === 0,
      failures,
    }, null, 2));
    for (const [file, result] of Object.entries(report.files)) {
      console.log(`[coverage] ${file}: ${result.percent}% (${result.covered}/${result.total}), gate ${result.minimum}%`);
    }
    console.log(`[coverage] overall: ${report.overall.percent}% (${report.overall.covered}/${report.overall.total}), gate ${report.overall.minimum}%`);
    console.log(`[coverage] report: ${reportPath}`);
    if (failures.length) {
      failures.forEach((failure) => console.error(`[coverage] FAIL: ${failure}`));
      return 1;
    }
    console.log('[coverage] PASS');
    return 0;
  } finally {
    fs.rmSync(coverageDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    process.exitCode = runGate();
  } catch (error) {
    console.error('[coverage] ERROR:', error && error.stack || error);
    process.exitCode = 1;
  }
}

module.exports = { aggregateCoverage, evaluateCoverage, normalizeUrl, runGate };
