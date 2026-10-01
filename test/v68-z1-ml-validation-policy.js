'use strict';
/**
 * V6.8 Z1 D1 第六堵墙（负责人裁定：放宽数据收录门槛，不卡死按生产批次）。
 *
 * 缺陷形态：默认验证口径 group_batch 要求每条样本都有 `_production_batch_id`；V6.8 R2 让文件导入任务
 * 不绑生产批次 ⇒ 文件导入这条主路的模型永远拿不到交叉验证指标、永远注册不了。
 * 守：① 样本时间按 批次过程窗 → 文件导入证据时间窗 → 任务创建时间 取，来源如实；
 *     ② 按批次留出遇到无批次样本 ⇒ 本次改用时间滚动留出（字段 _sampled_at），原因进收据；全有批次 / 非批次口径不变；
 *     ③ ml.ts 送侧车、写收据的都是这个实际口径，样本时间来自 sampleTimeForTask（回退任一处即红）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const policy = require(path.join(ROOT, 'dist', 'services', 'ml-validation-policy'));

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`  ✓ ${name}`); };

check('样本时间：批次过程窗 → 文件导入证据时间窗 → 任务创建时间，来源如实', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, evidence_window_start TEXT, evidence_window_end TEXT, created_at TEXT)');
  db.prepare('INSERT INTO analysis_tasks VALUES (1, ?, ?, ?)').run('2026-06-06T00:00:00', '2026-06-10T23:00:00', '2026-09-29T08:00:00');
  db.prepare('INSERT INTO analysis_tasks VALUES (2, NULL, NULL, ?)').run('2026-09-27T17:00:00');
  assert.deepStrictEqual(policy.sampleTimeForTask(db, 1, { window_start: 'a', window_end: 'b' }),
    { start: 'a', end: 'b', source: 'batch_process_window' });
  assert.deepStrictEqual(policy.sampleTimeForTask(db, 1, null),
    { start: '2026-06-06T00:00:00', end: '2026-06-10T23:00:00', source: 'file_import_range' });
  assert.deepStrictEqual(policy.sampleTimeForTask(db, 2, undefined),
    { start: null, end: '2026-09-27T17:00:00', source: 'task_created_at' });
  assert.deepStrictEqual(policy.sampleTimeForTask(db, 99, null), { start: null, end: null, source: null });
  db.close();
});

check('按批次留出遇到无批次样本 ⇒ 改用时间滚动留出并写明原因；全有批次 / 非批次口径保持不变', () => {
  const groupBatch = { mode: 'group_batch', groupField: '_production_batch_id', folds: 5 };
  const withBatch = [{ _production_batch_id: 'B1' }, { _production_batch_id: 'B2' }];
  const mixed = [{ _production_batch_id: 'B1' }, { _production_batch_id: null }, { _production_batch_id: '  ' }];
  const kept = policy.effectiveValidationForSamples(groupBatch, withBatch);
  assert.strictEqual(kept.mode, 'group_batch');
  assert.strictEqual(kept.fallback_reason, null);
  const switched = policy.effectiveValidationForSamples(groupBatch, mixed);
  assert.strictEqual(switched.mode, 'time_rolling');
  assert.strictEqual(switched.timeField, '_sampled_at');
  assert.strictEqual(switched.folds, 5);
  assert.strictEqual(switched.configured_mode, 'group_batch');
  assert(/2\/3 条样本未关联生产批次/.test(switched.fallback_reason), `原因须写明缺批次条数：${switched.fallback_reason}`);
  assert.strictEqual(policy.effectiveValidationForSamples({ mode: 'time_rolling_batch', groupField: '_production_batch_id', timeField: '_sampled_at' }, mixed).mode, 'time_rolling');
  const random = policy.effectiveValidationForSamples({ mode: 'random_kfold', folds: 3 }, mixed);
  assert.strictEqual(random.mode, 'random_kfold');
  assert.strictEqual(random.fallback_reason, null);
});

check('ml.ts：送侧车与写收据用的是实际口径，样本时间来自 sampleTimeForTask', () => {
  // V6.8 S3-2（S3-b）：归档训练主体已纯移动到 archive-training-service，守同一批代码。
  const ml = fs.readFileSync(path.join(ROOT, 'src/main/ipc/ml.ts'), 'utf8')
    + '\n' + fs.readFileSync(path.join(ROOT, 'src/services/archive-training-service.ts'), 'utf8');
  assert(/const validation = effectiveValidationForSamples\(getConfiguredMlValidation\(pc\), groupSamples\)/.test(ml), '未按样本计算实际验证口径');
  assert(!/pc,\s*getConfiguredMlValidation\(pc\),/.test(ml), 'setSchema 仍直接送配置口径（无批次样本时必然不可验证）');
  assert(/trainingConfig:\s*\{\s*validation, entry: 'ml:trainFromArchived'/.test(ml), '收据未记录实际验证口径');
  assert(/_sampled_at: sampleTime\.end,/.test(ml) && /_sampled_at_source: sampleTime\.source,/.test(ml), '样本时间未取自 sampleTimeForTask');
});

check('数据接入两条入池路径同口径：按样本定验证口径并写进收据，稳态窗样本带时间', () => {
  const hist = fs.readFileSync(path.join(ROOT, 'src/services/historian-import-service.ts'), 'utf8');
  assert(/const validation = effectiveValidationForSamples\(getConfiguredMlValidation\(processCode\), samples\)/.test(hist), 'declareTrainingSchema 未按样本定口径');
  assert(!/processCode, getConfiguredMlValidation\(processCode\),/.test(hist), 'declareTrainingSchema 仍直接送配置口径');
  assert.strictEqual((hist.match(/effectiveValidation = await this\.declareTrainingSchema\(db, pc, subs\)/g) || []).length, 2, '两条入池路径都须接住实际口径');
  assert.strictEqual((hist.match(/\.\.\.validationReceiptFields\(effectiveValidation\)/g) || []).length, 2, '两条入池路径都须把实际口径写进收据');
  assert(/_sampled_at: w\.win_end,/.test(hist), '稳态窗样本缺时间，时间滚动留出无从切分');
  const receipt = policy.validationReceiptFields(policy.effectiveValidationForSamples({ mode: 'group_batch', groupField: '_production_batch_id' }, [{}]));
  assert.strictEqual(receipt.mode, 'time_rolling');
  assert.strictEqual(receipt.configured_mode, 'group_batch');
  assert(receipt.validation_fallback_reason, '收据须写明为何改口径');
});

console.log(`v68-z1-ml-validation-policy: ${passed}/4 passed`);
if (passed !== 4) process.exit(1);
