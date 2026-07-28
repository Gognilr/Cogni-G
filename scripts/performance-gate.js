'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveDiagnosticOutput } = require('./diagnostic-output');

const ROOT = path.resolve(__dirname, '..');

function evaluatePerformance(report, thresholds) {
  const failures = [];
  const results = Array.isArray(report.results) ? report.results : [];
  if (Number(report.scale) < thresholds.minimumScale) {
    failures.push(`样本规模 ${report.scale} < ${thresholds.minimumScale}`);
  }
  if (results.length < thresholds.minimumQueryCount) {
    failures.push(`查询样本 ${results.length} < ${thresholds.minimumQueryCount}`);
  }
  for (const result of results) {
    if (!Number.isFinite(result.medianMs) || !Number.isFinite(result.maxMs)) {
      failures.push(`${result.name || 'unknown'} 缺少有效耗时`);
      continue;
    }
    if (result.medianMs > thresholds.maximumMedianMs) {
      failures.push(`${result.name} median ${result.medianMs}ms > ${thresholds.maximumMedianMs}ms`);
    }
    if (result.maxMs > thresholds.maximumSampleMs) {
      failures.push(`${result.name} max ${result.maxMs}ms > ${thresholds.maximumSampleMs}ms`);
    }
    if (result.flag === 'SCAN' && result.medianMs > thresholds.maximumScanMedianMs) {
      failures.push(`${result.name} 全表扫描 median ${result.medianMs}ms > ${thresholds.maximumScanMedianMs}ms`);
    }
  }
  return failures;
}

function runGate(argv = process.argv.slice(2)) {
  const thresholds = JSON.parse(fs.readFileSync(path.join(__dirname, 'performance-thresholds.json'), 'utf8'));
  const output = resolveDiagnosticOutput(argv, {
    name: 'performance-gate',
    baselineDir: path.join(ROOT, 'docs', 'V5.2', 'metrics'),
  });
  const sampleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-performance-gate-'));
  try {
    const child = spawnSync(require('electron'), [
      path.join('scripts', 'slow-query-sample.js'),
      `--scale=${thresholds.minimumScale}`,
      '--k=3',
      `--output-dir=${sampleDir}`,
    ], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180000,
    });
    process.stdout.write(child.stdout || '');
    process.stderr.write(child.stderr || '');
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(`慢查询采样失败（退出码 ${child.status}）`);

    const reportFile = fs.readdirSync(sampleDir).find((name) => /^perf-slowquery-.*\.json$/i.test(name));
    if (!reportFile) throw new Error('慢查询采样未生成 JSON 报告');
    const report = JSON.parse(fs.readFileSync(path.join(sampleDir, reportFile), 'utf8'));
    const failures = evaluatePerformance(report, thresholds);
    const gateReport = {
      generatedAt: new Date().toISOString(),
      thresholds,
      sample: report,
      passed: failures.length === 0,
      failures,
    };
    fs.mkdirSync(output.outputDir, { recursive: true });
    const reportPath = path.join(output.outputDir, 'performance-gate.json');
    fs.writeFileSync(reportPath, JSON.stringify(gateReport, null, 2));
    const slowest = [...report.results].sort((a, b) => b.medianMs - a.medianMs)[0];
    console.log(`[performance] scale=${report.scale}, queries=${report.results.length}, slowest=${slowest ? `${slowest.medianMs}ms ${slowest.name}` : 'n/a'}`);
    console.log(`[performance] report: ${reportPath}`);
    if (failures.length) {
      failures.forEach((failure) => console.error(`[performance] FAIL: ${failure}`));
      return 1;
    }
    console.log('[performance] PASS');
    return 0;
  } finally {
    fs.rmSync(sampleDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    process.exitCode = runGate();
  } catch (error) {
    console.error('[performance] ERROR:', error && error.stack || error);
    process.exitCode = 1;
  }
}

module.exports = { evaluatePerformance, runGate };
