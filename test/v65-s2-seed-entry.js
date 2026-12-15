'use strict';

// TC65-SEED-ENTRY：只使用隔离临时库；不触碰活动库。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');
const countCanonicalDemoReadings = (db) => Number(db.prepare(`SELECT COUNT(DISTINCT c.field_id || ':' || c.sampled_second || ':' || c.batch_id) n
  FROM historian_observation_contributions c JOIN historian_import_batches b USING(batch_id)
  WHERE b.source_declared_by='V65_SYNTHETIC_DEMO'`).get().n);

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s2-'));
app.setPath('userData', tempDir);

function readPlan() {
  const mod = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  return mod.seedFactoryService.preview({ scenario: 'needle-coke', spanDays: 3, seed: 654321, dryRun: true });
}

async function runOne(dbPath) {
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(dbPath);
  const mod = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const db = database.getDatabase();
  const { productionEvidenceGateService: gate } = require(path.join(root, 'dist', 'services', 'production-evidence-gate-service'));
  const { productionActionAdmission } = require(path.join(root, 'dist', 'services', 'pinned-production-evidence'));
  const original = gate.createV2;
  let checked = 0;
  let report;
  // 同一条已绑批次的待决建议：发布前缺证必须拒绝。保留真实授权、C1 和正式批准逻辑。
  gate.createV2 = function (input) {
    if (input.consumer_refs?.source !== 'short_demo_input') return original.call(this, input);
    const pending = db.prepare(`SELECT r.id FROM recommendations r JOIN analysis_tasks t ON r.task_id=t.id
      WHERE r.task_id=? AND t.production_batch_id=? AND r.expert_decision_status='pending'
      ORDER BY r.id DESC LIMIT 1`).get(input.task_id, input.batch_id);
    assert.ok(pending);
    assert.throws(() => productionActionAdmission(db, input.task_id, pending.id, null),
      err => err.message === 'PRODUCTION_BATCH_EVIDENCE_REQUIRED');
    const result = original.call(this, input);
    assert.ok(result.persisted, JSON.stringify(result.reasons));
    const snapshot = db.prepare('SELECT evidence_status,evidence_json FROM production_evidence_snapshots WHERE id=?').get(result.id);
    assert.strictEqual(snapshot.evidence_status, 'CONDITIONAL');
    const body = JSON.parse(snapshot.evidence_json);
    assert.strictEqual(body.consumer_refs.evidence_gate.scope, 'BATCH_INPUT');
    assert.strictEqual(body.consumer_refs.evidence_gate.model.status, 'NOT_USED');
    assert.ok(body.lineage_ids.length > 0 && body.model_refs.length === 0);
    checked++;
    return result;
  };
  try {
    report = await mod.seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 654321, dryRun: false });
  } finally {
    delete gate.createV2;
  }
  assert.strictEqual(checked, report.plan.expectedFeedbacks);
  assert.strictEqual(db.prepare(`SELECT COUNT(DISTINCT t.id) n FROM analysis_tasks t
    JOIN recommendations r ON r.task_id=t.id AND r.expert_decision_status='accepted'
    JOIN production_evidence_snapshots s ON s.task_id=t.id AND s.batch_id=t.production_batch_id
    WHERE s.snapshot_contract_version=2 AND s.data_origin='SYNTHETIC_DEMO' AND s.pack_id=t.pack_id`).get().n, checked);
  const keyCounts = {
    historian: countCanonicalDemoReadings(db),
    batches: Number(db.prepare("SELECT COUNT(*) n FROM production_batches WHERE source_system='V65_SYNTHETIC_DEMO'").get().n),
    // V6.7 H2：同上——`target_summary` 是任务列表里人会读的一句话，前缀已改人话；
    // 计数改认血缘列 `data_origin`，与改文案解耦。
    tasks: Number(db.prepare("SELECT COUNT(*) n FROM analysis_tasks WHERE data_origin='SYNTHETIC_DEMO'").get().n),
    // V6.7 H2：口径由「显示名字面量」改为**结构化血缘列** `data_origin`。
    // `feedback_user` 是人会读的「谁反馈的」列，已从内部标记改成「演示种子账号」；
    // 守「演示数据落库量」这个能力就该认血缘列，不该认某一句显示文案（改文案不该让门变红）。
    feedbacks: Number(db.prepare("SELECT COUNT(*) n FROM execution_feedbacks WHERE data_origin='SYNTHETIC_DEMO'").get().n),
    predictions: Number(db.prepare("SELECT COUNT(*) n FROM prediction_observations WHERE id LIKE 'V65_SYNTHETIC_DEMO-PRED-%'").get().n),
  };
  database.closeDatabase();
  return { report, keyCounts };
}

async function main() {
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const plan = readPlan();
  assert.strictEqual(plan.halfDaySlices, 6);
  assert.strictEqual(plan.seed, 654321);
  assert.strictEqual(plan.marker, 'V65_SYNTHETIC_DEMO');

  const before = fs.readdirSync(tempDir).sort();
  const dryPlan = readPlan();
  const after = fs.readdirSync(tempDir).sort();
  assert.deepStrictEqual(after, before, 'S2 dry-run 不应创建数据库/输出文件');
  assert.deepStrictEqual(dryPlan, plan, 'S2 同一 seed 的 dry-run 计划必须稳定');

  const first = await runOne(path.join(tempDir, 'one', 'chemical-decision.db'));
  const second = await runOne(path.join(tempDir, 'two', 'chemical-decision.db'));
  assert.deepStrictEqual(second.keyCounts, first.keyCounts, 'S2 同一 seed 的关键行数必须完全可复现');
  assert.strictEqual(first.report.plan.seed, second.report.plan.seed);
  assert.strictEqual(first.report.datasetSha256, second.report.datasetSha256, 'S2 同一 seed 的数据工厂摘要必须稳定');
  assert.ok(first.keyCounts.historian > 0 && first.keyCounts.batches > 0 && first.keyCounts.feedbacks === 300);
  // R59：预测观测行数断言**跟生成计划走，不写魔数**。此前这里硬编码 `=== 800`，
  // R52① 把 `expectedPredictionObservations` 由 800 调到 820（给 trust_score 门槛留冗余）
  // 后本门必红——而 R52 按分级验证未复跑完整 `verify`，这条连带伤直到复核补跑主链才暴露。
  // 改为引用 `readPlan()` 得到的权威计划：计划怎么声明，落库就得是多少。
  assert.strictEqual(first.keyCounts.predictions, plan.expectedPredictionObservations,
    `S2 预测观测行数必须等于生成计划声明的量（计划=${plan.expectedPredictionObservations}，实得=${first.keyCounts.predictions}）`);

  for (const file of [
    'rebuild_needle_coke_tasks.py',
    'rebuild_ml_import_center.py',
    'rebuild_experience_lab_desens.py',
    'rebuild_perf_report_actuals.py',
  ]) {
    const text = fs.readFileSync(path.join(root, 'tools', 'seeds', file), 'utf8');
    assert.match(text, /DEPRECATED \(V6\.5 S2\)/, `${file} 缺少退役声明`);
  }
  assert.ok(fs.existsSync(path.join(root, 'tools', 'seeds', 'GIT-RM-LIST.txt')));
  console.log(JSON.stringify({ gate: 'TC65-SEED-ENTRY', plan, keyCounts: first.keyCounts, result: 'GREEN' }));
  await mlStub.close();
  app.quit();
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
