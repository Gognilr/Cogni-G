'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const { run, validateReport, resolveOutputDir } = require(path.join(root, 'scripts', 'v60-x4-kpi-measure'));
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-x4-'));

try {
  assert.throws(() => resolveOutputDir(root), /必须严格位于/, '仓库根目录必须在任何删除前被阻断');
  assert.throws(() => resolveOutputDir('.'), /必须严格位于/, '相对当前仓库目录不得成为输出目录');
  assert.throws(
    () => resolveOutputDir(path.join(root, 'docs', 'V6.0', 'evidence')),
    /必须严格位于/,
    '证据根目录本身不得成为递归删除目标',
  );
  assert.strictEqual(resolveOutputDir(outDir), path.resolve(outDir), '系统临时目录下的专用子目录应放行');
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
