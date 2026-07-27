'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const { PilotWorkbench } = require(path.join(root, 'dist', 'tools', 'pilot', 'pilot-workbench'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-p1-'));
const write = (name, value) => {
  const file = path.join(temp, name);
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
};
const digest = (char) => char.repeat(64);

try {
  const plan = {
    schema_version: 1,
    pilot_id: 'P1-SHADOW-TEST',
    mode: 'OFFLINE_SHADOW',
    frozen_at: '2026-07-01T00:00:00.000Z',
    frozen_by: 'Independent Reviewer',
    readiness_gate: {
      process_code: 'needle_coke',
      declared_material_scope: ['A', 'B'],
      declared_operating_regimes: ['normal', 'high_load'],
      time_out_definition: '2026-07-02及以后批次',
      required_target_fields: ['cte'],
      expected_ood_boundary: '训练范围外原料或工况必须标记OUT',
      planned_min_independent_batches: 30,
      planned_min_calendar_days: 90,
    },
    batches: [
      { batch_id: 'B001', production_at: '2026-07-01T00:00:00.000Z', material_scope: 'A', operating_regime: 'normal', is_time_out: false },
      { batch_id: 'B002', production_at: '2026-07-02T00:00:00.000Z', material_scope: 'B', operating_regime: 'high_load', is_time_out: true },
    ],
  };
  const unsafePlan = JSON.parse(JSON.stringify(plan));
  unsafePlan.pilot_id = 'P1-UNSAFE';
  unsafePlan.batches[0].batch_id = '../escape';
  assert.throws(() => PilotWorkbench.prepare(write('unsafe-plan.json', unsafePlan), path.join(temp, 'unsafe-workspace')), /只能含/);
  const workspace = path.join(temp, 'workspace');
  const workbench = PilotWorkbench.prepare(write('plan.json', plan), workspace);
  assert.throws(() => PilotWorkbench.prepare(write('plan-copy.json', plan), workspace), /工作区已存在/);
  assert(!fs.existsSync(path.join(workspace, 'batches', 'B001', 'result.json')));

  const input = (batchId, importedAt) => ({
    schema_version: 1,
    batch_id: batchId,
    imported_at: importedAt,
    source_receipts: [{ receipt_id: `R-${batchId}`, source_file_sha256: digest('a'), source_declared_by: 'Data Owner' }],
    feature_snapshot_sha256: digest('b'),
    data_quality_status: 'A',
  });
  const prediction = (batchId, predictedAt, value, blocked = false) => ({
    schema_version: 1,
    batch_id: batchId,
    predicted_at: predictedAt,
    model_registry_id: 1,
    model_version: 'v-test',
    data_passed: !blocked,
    ood_status: blocked ? 'OUT' : 'IN',
    evidence_gate_status: blocked ? 'Blocked' : 'Qualified',
    blocked_reasons: blocked ? ['OOD_OUT'] : [],
    targets: [{ field_code: 'cte', predicted_value: value, predicted_lower: value - 1, predicted_upper: value + 1 }],
    recommendations: blocked ? [] : [{ field_code: 'temperature', recommended_value: 500 + value }],
  });
  const result = (batchId, observedAt, value) => ({
    schema_version: 1,
    batch_id: batchId,
    observed_at: observedAt,
    source_file_sha256: digest('c'),
    source_declared_by: 'Lab Reviewer',
    targets: [{ field_code: 'cte', actual_value: value, unit: '1e-6/K', lineage_id: `L-${batchId}` }],
  });

  const leaked = { ...input('B001', '2026-07-01T01:00:00.000Z'), final_result: 3.2 };
  assert.throws(() => workbench.importBatch('B001', write('leaked.json', leaked)), /提前泄漏/);
  assert.throws(() => workbench.importBatch('B002', write('b2-too-early.json', input('B002', '2026-07-02T01:00:00.000Z'))), /前序批次/);

  workbench.importBatch('B001', write('b1-input.json', input('B001', '2026-07-01T01:00:00.000Z')));
  assert.throws(() => workbench.unlockResult('B001', write('b1-result-before-freeze.json', result('B001', '2026-07-01T03:00:00.000Z', 3.1))), /冻结预测后/);
  workbench.freezePrediction('B001', write('b1-prediction.json', prediction('B001', '2026-07-01T02:00:00.000Z', 3)));
  assert.throws(() => workbench.importBatch('B002', write('b2-still-early.json', input('B002', '2026-07-02T01:00:00.000Z'))), /前序批次/);
  assert.throws(() => workbench.unlockResult('B001', write('b1-stale-result.json', result('B001', '2026-07-01T01:30:00.000Z', 3.1))), /晚于冻结预测/);
  const comparison = workbench.unlockResult('B001', write('b1-result.json', result('B001', '2026-07-01T03:00:00.000Z', 3.5)));
  assert.strictEqual(comparison.targets[0].error, 0.5);
  assert.strictEqual(comparison.targets[0].interval_covered, true);

  workbench.importBatch('B002', write('b2-input.json', input('B002', '2026-07-02T01:00:00.000Z')));
  workbench.freezePrediction('B002', write('b2-prediction.json', prediction('B002', '2026-07-02T02:00:00.000Z', 4, true)));
  workbench.unlockResult('B002', write('b2-result.json', result('B002', '2026-07-02T03:00:00.000Z', 5.5)));
  workbench.verify();
  const cliOutput = childProcess.execFileSync(process.execPath, [
    path.join(root, 'dist', 'tools', 'pilot', 'cli.js'), 'verify', '--workspace', workspace,
  ], { encoding: 'utf8' });
  assert(cliOutput.includes('校验通过'));

  const report = JSON.parse(fs.readFileSync(path.join(workspace, 'reports', 'pilot-report.json'), 'utf8'));
  assert.strictEqual(report.progress.completed_batches, 2);
  assert.strictEqual(report.metrics.data_pass_rate, 0.5);
  assert.strictEqual(report.metrics.ood_rate, 0.5);
  assert.strictEqual(report.metrics.blocked_reasons.OOD_OUT, 1);
  assert.strictEqual(report.evidence_status, 'EVIDENCE_INCOMPLETE');
  assert(report.readiness_coverage.missing.some((item) => item.startsWith('独立批次不足')));
  assert(report.truthful_disclaimer.includes('不证明真实试点'));

  const reportMarkdown = path.join(workspace, 'reports', 'pilot-report.md');
  const reportMarkdownOriginal = fs.readFileSync(reportMarkdown);
  assert(reportMarkdownOriginal.toString('utf8').includes('逐批工件 SHA-256'));
  fs.appendFileSync(reportMarkdown, 'tampered');
  assert.throws(() => workbench.verify(), /报告工件哈希不一致/);
  fs.writeFileSync(reportMarkdown, reportMarkdownOriginal);
  workbench.verify();

  const frozenPrediction = path.join(workspace, 'batches', 'B001', 'prediction.json');
  fs.appendFileSync(frozenPrediction, ' ');
  assert.throws(() => workbench.verify(), /工件哈希不一致/);

  console.log('V6.0 P1 pilot workbench regression passed');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
