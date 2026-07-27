'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const { run, validateReport } = require(path.join(root, 'scripts', 'v60-x4-kpi-measure'));
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-x4-'));

try {
  const { report, reportPath } = run(outDir);
  assert.strictEqual(validateReport(report), true);
  assert(fs.existsSync(reportPath), '必须生成可审计 JSON 记录');
  assert.strictEqual(report.waves.filter((x) => x.status === 'MEASURED_AUTOMATION_ONLY').length, 4);
  assert(report.waves.filter((x) => x.status === 'MEASURED_AUTOMATION_ONLY').every((x) => x.automation_assistance_events === 0));
  assert(report.waves.every((x) => x.human_completion_minutes === null && x.human_assistance_count === null), '自动化报告不得伪造人工 KPI');
  assert.strictEqual(report.waves.find((x) => x.wave === 'Wave 5').status, 'EVIDENCE_GAP');
  console.log('V6.0 X4 KPI 自动化实测工装 regression passed');
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
