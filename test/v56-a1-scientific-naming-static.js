/*
 * V5.6 A1 科学命名静态契约：不启动 Electron/ML 服务，不写入业务数据。
 * 单点 z 距离必须称为标准化新颖度；D4/D5 的名称必须与当前代理实现一致。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const prediction = read('ml', 'engines', 'predict.py');
assert.match(prediction, /'standardized_novelty_info': standardized_novelty_info/,
  '新预测必须输出 standardized_novelty_info');
assert.match(prediction, /'metric': 'standardized_novelty'/,
  '单点训练分布距离必须明确标为 standardized_novelty');
assert(!/['"]psi_info['"]:\s*psi_info/.test(prediction),
  '新预测不得继续把单点 z 距离写为 psi_info');
assert.match(prediction, /'d4_training_domain': round\(d4, 4\)/,
  'D4 新输出键必须表明训练域一致性');
assert.match(prediction, /'d5_sample_support': round\(d5, 4\)/,
  'D5 新输出键必须表明样本支持度');
assert.match(prediction, /Training-domain Alignment Score/,
  'D4 实现说明不得再宣称物理一致性');
assert.match(prediction, /Sample Support Score/,
  'D5 实现说明不得再宣称闭环反馈密度');

const training = read('ml', 'engines', 'training.py');
assert.match(training, /'standardized_novelty_scores': novelty_scores/,
  'drift_status 单点输出必须使用 standardized_novelty_scores');
assert(!/['"]psi_scores['"]:\s*scores/.test(training),
  'drift_status 不得把单点距离输出为 psi_scores');

const monitor = read('src', 'renderer', 'pages', 'page-ml-monitor.js');
assert.match(monitor, /t\('标准化新颖度: '\)/,
  '监控页必须按标准化新颖度展示新预测');
assert.match(monitor, /t\('训练域一致性'\)/,
  '监控页必须准确展示 D4 名称');
assert.match(monitor, /t\('样本支持度'\)/,
  '监控页必须准确展示 D5 名称');

const locale = read('src', 'renderer', 'locales', 'en.js');
for (const key of ['标准化新颖度: ', '高新颖度字段: ', '训练域一致性', '样本支持度']) {
  assert(locale.includes(`"${key}"`), `英文词典缺少 A1 键：${key}`);
}

console.log('V5.6 A1 scientific naming static contract checks passed');
