/*
 * V5.5 A4/M1-M4 跨层契约哨兵。
 * 不依赖 Electron 数据库，不写入业务数据；Python 行为测试由 ml/tests 下的独立夹具承担。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const doe = read('src', 'services', 'doe-service.ts');
assert.match(doe, /sense:\s*campaign\.sense/, 'DOE 战役 sense 必须传入 ML 采样请求');
assert.match(doe, /strategy:\s*suggestions\.length\s*>\s*1\s*\?\s*'ei_topk'/,
  '多个独立 EI 候选必须命名为 ei_topk，不能伪称 qEI');
assert(!doe.includes('qei_virtual_batch_decorrelated'), 'V5.5 后不得继续声称虚拟批量 qEI');

const gpbo = read('ml', 'engines', 'gpbo.py');
assert.match(gpbo, /sense='minimize'/, '独立采样入口缺省 sense 必须保持历史 minimize 兼容');
assert.match(gpbo, /payload\.get\('sense'\)\s*==\s*'maximize'/, '显式 maximize 必须可穿透 GPBO');

const monitor = read('src', 'renderer', 'pages', 'page-ml-monitor.js');
assert.match(monitor, /kind\s*===\s*'quantile'.*80% 分位预测区间/s,
  'q10/q90 必须展示为中心 80% 分位预测区间');
assert(!monitor.includes('90%置信区间'), '页面不得把所有预测区间统称 90% 置信区间');
assert.match(monitor, /method\s*===\s*'isolated_oof'.*校准\/评估隔离/s,
  '隔离 OOF 的 Conformal 区间必须明确展示校准/评估隔离语义');
assert.match(monitor, /calibration\.nominal_coverage/,
  '页面必须读取 interval_calibration.nominal_coverage，而非假定固定覆盖率');

const training = read('ml', 'engines', 'training.py');
for (const mode of ['random_kfold', 'group_batch', 'time_rolling']) {
  assert(training.includes(`'${mode}'`), `训练引擎必须支持 ${mode}`);
}
for (const key of ['nominal_coverage', 'empirical_coverage', 'calibration_n', 'evaluation_n', 'split_mode']) {
  assert(training.includes(`'${key}'`), `校准元数据必须包含 ${key}`);
}
assert.match(training, /conformal_method\[target\]\s*=\s*'isolated_oof'/,
  '可用 Conformal 必须明确标记隔离 OOF');
assert.match(training, /conformal_method\[target\]\s*=\s*'unavailable'/,
  '低样本不得伪造 Conformal 区间');

const prediction = read('ml', 'engines', 'predict.py');
assert.match(prediction, /sum\(sorted\(all_abs, reverse=True\)\[:3\]\)\s*\/\s*total_abs/,
  'TrustScore D3 必须为 Top-3 绝对贡献占全部绝对贡献');

const diagnosis = read('src', 'services', 'diagnosis-service.ts');
for (const key of ['relative_suspicion', 'probability_calibrated', 'score_semantics', 'ranking_semantics']) {
  assert(diagnosis.includes(key), `诊断结果必须声明 ${key}`);
}
assert.match(diagnosis, /probability_calibrated:\s*false/, '未校准诊断不得输出概率语义');

console.log('V5.5 A4/M1-M4 static contract checks passed');
