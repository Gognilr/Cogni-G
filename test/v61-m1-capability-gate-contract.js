/* V6.1 M1：能力门槛契约的反例测试。
 * 运行：node test/v61-m1-capability-gate-contract.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const contractPath = path.join(root, 'src', 'services', 'capability-gate-contract.ts');
const source = fs.readFileSync(contractPath, 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const sandbox = { exports: {}, module: { exports: {} } };
vm.runInNewContext(compiled, sandbox, { filename: contractPath });
const contract = sandbox.exports;

const definitions = contract.CAPABILITY_GATE_DEFINITIONS;
assert.strictEqual(definitions.length, 8, '必须覆盖八类能力');
assert.strictEqual(new Set(definitions.map((item) => item.key)).size, 8, '能力键必须唯一');
assert.strictEqual(new Set(definitions.map((item) => item.metric)).size, 8, '八类能力不得共用统计单位');

const byKey = (rows, key) => rows.find((item) => item.key === key);
const results = contract.evaluateCapabilityGates({
  // 反例：300 条训练行不能冒充 100 个等间隔序列点或 300 个去重窗口。
  metrics: { effective_training_rows: 300, structured_causal_events: 200, approved_corpus_events: 3 },
});
assert.strictEqual(byKey(results, 'ml_train').runnable, true, '既有训练运行下限仍可作为 runnable');
assert.strictEqual(byKey(results, 'mechanism').runnable, false, 'SINDy 不得借用训练行数解锁');
assert.strictEqual(byKey(results, 'clustering').runnable, false, '聚类不得借用训练行数解锁');
assert(byKey(results, 'mechanism').blockers.includes('EVIDENCE_METRIC_UNAVAILABLE'), '缺序列证据必须显式降级');
assert(byKey(results, 'clustering').blockers.includes('EVIDENCE_METRIC_UNAVAILABLE'), '缺窗口证据必须显式降级');
assert.strictEqual(byKey(results, 'dag').runnable, true, 'DAG 只消费结构化因果事件');
assert.strictEqual(byKey(results, 'corpus_export').runnable, true, '语料导出只消费审核通过语料事件');

const evidenceRows = contract.evaluateCapabilityGates({
  metrics: {
    closed_loop_prediction_events: 1,
    a_class_feedback_facts: 3,
    immutable_readiness_snapshots: 1,
  },
});
assert.strictEqual(byKey(evidenceRows, 'trust_score').runnable, true, 'TrustScore 只消费闭环预测实绩事件');
assert.strictEqual(byKey(evidenceRows, 'sop_envelope').runnable, true, 'SOP 只消费 A 类反馈事实');
assert.strictEqual(byKey(evidenceRows, 'model_qualification').runnable, true, '资格只消费不可变就绪度快照');

for (const item of [...results, ...evidenceRows]) {
  assert.strictEqual(item.production_ready, false, `${item.key} 不得把算法下限伪装成生产就绪`);
  assert(item.blockers.includes('PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'), `${item.key} 必须要求按工艺/模型/能力配置生产门槛`);
  assert.strictEqual(item.contractVersion, 'v6.1-m1', '每项必须带契约版本');
}

const dashboard = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'dashboard.ts'), 'utf8');
assert(/evaluateCapabilityGates/.test(dashboard), '驾驶舱必须消费 M1 单一门槛契约');
assert(/ordered_sequence_points:\s*null/.test(dashboard) && /deduplicated_window_rows:\s*null/.test(dashboard),
  'M1 在 M3 前必须明确 SINDy/聚类证据缺失，而不是复用 sample_count');

const dashboardRenderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-dashboard.js'), 'utf8');
assert(/item\.production_ready/.test(dashboardRenderer), '驾驶舱必须单独消费生产证据就绪结论');
assert(/仅技术可运行/.test(dashboardRenderer), '算法下限通过时必须明确仅代表技术可运行');
assert(/生产证据已就绪/.test(dashboardRenderer), '生产证据就绪必须有独立人语状态');

console.log('V6.1 M1 capability gate contract checks passed');
