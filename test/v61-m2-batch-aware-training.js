/* V6.1 M2：批次身份、去重和 group_batch 防泄漏静态契约。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
// V6.8 S3-2（S3-b）：归档训练主体已纯移动到 services/archive-training-service，断言照旧守同一批代码——读 IPC 薄壳 + 服务。
const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml.ts'), 'utf8')
  + '\n' + fs.readFileSync(path.join(root, 'src', 'services', 'archive-training-service.ts'), 'utf8');
const historian = fs.readFileSync(path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
const trainingIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml-training.ts'), 'utf8');
const monitor = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8');
const training = fs.readFileSync(path.join(root, 'ml', 'engines', 'training.py'), 'utf8');

for (const key of ['_production_batch_id', '_process_code', '_source_kind', '_quality_grade', '_label_verification_status',
  '_source_lineage_ids', '_source_import_receipt_ids', '_steady_state_window_id', '_sampled_at', '_window_start', '_window_end']) {
  assert(ipc.includes(key), `任务训练样本必须携带 ${key}`);
  assert(historian.includes(key), `化验/稳态配对样本必须携带 ${key}`);
}
for (const key of ['_import_receipt_id', '_steady_state_window_id', '_sampled_at', '_window_start', '_window_end']) {
  assert(historian.includes(key), `配对样本必须携带血缘时间字段 ${key}`);
}
assert(/filter\(k => !k\.startsWith\('_'\)\)/.test(ipc), '去重键不得把身份元数据当作模型内容');
assert(/batchDedupeCount/.test(ipc) && /byProductionBatch/.test(ipc), '同批多任务必须去重');
assert(/matchedWindows\.length !== 1/.test(historian) && /production_batch_count\) !== 1/.test(historian), '零批次、多批次或窗口归属歧义必须 fail-closed');
assert(/x\.process_code === labelProc/.test(historian), '化验标签只能匹配同工艺稳态窗');
assert(/validation_group_field != '_production_batch_id'/.test(training), 'group_batch 必须固定真实批次元数据');
assert(/有效批次不足 2 个；未回退到随机验证/.test(training), '空批次或不足两组必须 fail-closed');
assert(/同一生产批次跨训练\/验证集；已阻断/.test(training), '跨训练验证批次泄漏必须阻断');
assert(/not c\.startswith\('_'\)/.test(training), 'Python 特征推断不得吸收下划线身份元数据');
// W4-2：持久工艺配置取代进程内 Map。J29 用 SQLite 重开及侧车回显验证同一份策略。
assert(/config = prepareTrainingConfig\(getDatabase\(\), pc, groupSamples\)/.test(ipc)
  && /trainingConfigFacts\(config\)/.test(ipc)
  && /trainConfiguredSamples\(config, sqlitePool, gate\.run\.trainingRunId/.test(ipc)
  && /validationReceiptFields\(validation\)/.test(ipc), '归档候选、训练桥和验证收据必须沿用同工艺配置');
assert(/saveTrainingConfig\(db, processCode, parsed\.data, ctx\.actor\(\)\)/.test(trainingIpc)
  && /readTrainingConfig\(getDatabase\(\), processCode\)\?\.validation/.test(trainingIpc),
  '验证策略必须按工艺保存和读回，禁止被归档训练静默重置');
// V6.8 S2-3（R18，2026-09-30）：「指标 Schema」研究页签整段删除，前端不再提供验证策略与分组字段的填写入口；
// 「group_batch 只能按真实生产批次分组」由上方 training.py 的服务端断言守，这里改守「前端没有任何可填分组列的入口」。
assert(!/mlValidationGroupField|validation_group_field|id="mlValidationMode"/.test(monitor),
  'R18：前端不得再提供可填写的验证分组字段（group_batch 只能固定真实生产批次元数据）');
console.log('V6.1 M2 batch-aware training checks passed');
