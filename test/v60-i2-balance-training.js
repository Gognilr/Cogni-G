'use strict';

/* V6.0 I2：装置平衡配置与 A 类训练资格门，独立执行，不占 run-tests.js。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-i2-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'i2.db'));
    const db = database.getDatabase();
    const { reconciliationService } = require(path.join(root, 'dist', 'services', 'reconciliation-service'));
    const now = '2026-07-26T00:00:00.000Z';
    const processCode = 'I2-PC';
    const batchId = 'batch-i2';
    const fieldCodes = ['i2-feed', 'i2-product', 'i2-inventory', 'i2-loss'];
    const field = db.prepare('INSERT INTO field_dictionary (field_code, field_name, unit, standard_field_type, precision_abs) VALUES (?,?,?,?,?)');
    fieldCodes.forEach(code => field.run(code, code, 'kg/h', 'flow', 0.3));
    db.prepare('INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(batchId, processCode, 'process', 'I2-BATCH-001', 'confirmed', now, now);

    const model = reconciliationService.save(null, {
      process_code: processCode, name: 'I2 装置物料平衡',
      input_definition: [{ field_code: 'i2-feed' }],
      output_definition: [{ field_code: 'i2-product' }],
      inventory_definition: [{ field_code: 'i2-inventory' }],
      loss_definition: [{ field_code: 'i2-loss' }],
      tolerance: 0.05, status: 'active',
    }, 'I2-test');
    assert.strictEqual(model.tolerance, 0.05, '允许偏差必须复用 I1 的 α 配置');
    assert.strictEqual(reconciliationService.assessBatchTrainingEligibility(processCode, batchId).code, 'NOT_CHECKED', '已配置但未协调的批次不得进入 A 类训练池');

    const insertRun = db.prepare(`INSERT INTO reconciliation_runs (id,model_id,batch_id,status,residuals_json,created_at)
      VALUES (?,?,?,?,?,?)`);
    insertRun.run('i2-failed', model.id, batchId, 'FAILED', JSON.stringify({ eliminated: [] }), '2026-07-26T01:00:00.000Z');
    let gate = reconciliationService.assessBatchTrainingEligibility(processCode, batchId);
    assert.strictEqual(gate.eligible_for_a, false);
    assert.strictEqual(gate.code, 'OVER_LIMIT', 'χ² 未通过必须阻断 A 类资格');

    insertRun.run('i2-eliminated', model.id, batchId, 'PASSED_AFTER_ELIMINATION', JSON.stringify({ eliminated: [{ label: 'i2-product', z: 4, step: 1 }] }), '2026-07-26T02:00:00.000Z');
    gate = reconciliationService.assessBatchTrainingEligibility(processCode, batchId);
    assert.strictEqual(gate.eligible_for_a, false);
    assert.strictEqual(gate.code, 'OVER_LIMIT', '剔除测点后通过不得进入 A 类训练池');

    insertRun.run('i2-passed', model.id, batchId, 'PASSED', JSON.stringify({ eliminated: [] }), '2026-07-26T03:00:00.000Z');
    gate = reconciliationService.assessBatchTrainingEligibility(processCode, batchId);
    assert.strictEqual(gate.eligible_for_a, true);
    assert.strictEqual(gate.code, 'PASSED', '只有直接通过的平衡批次可保留 A 类资格');
    assert.strictEqual(reconciliationService.assessBatchTrainingEligibility(processCode, null).code, 'NOT_BATCH_BOUND', '历史未绑批次任务不应被误报为已平衡');
    assert.strictEqual(reconciliationService.assessBatchTrainingEligibility('I2-NO-CONFIG', batchId).code, 'PROCESS_MISMATCH', '批次工艺与请求工艺不同时必须阻断');
    console.log('V6.0 I2 balance training gate regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
