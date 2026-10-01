/* V5.5 M1/M2 renderer contract smoke: standalone by design, no run-tests.js coupling.
 *
 * V6.8 S2-3（R18，2026-09-30）：原断言守模型治理页「指标 Schema」与「预测查询」两个研究页签里的验证策略选择器与
 * 区间校准证据渲染。两个页签已从前端删除（研究类功能不设前端入口），验证策略改由后台按工艺默认配置。
 * 升级为守：①前端确实不再有这两处入口；②后端仍接收并保留第七个 validation 参数、三种验证方式仍可选；
 * ③仍在用的训练历史页签继续展示区间覆盖率与校准样本数。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8');
const training = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml-training.ts'), 'utf8');
assert.doesNotMatch(source, /id="mlValidationMode"/, 'R18: schema UI (validation mode picker) must be gone from the renderer');
assert.doesNotMatch(source, /_mlIntervalCalibrationSummary/, 'R18: prediction-query calibration rendering must be gone from the renderer');
for (const mode of ['random_kfold', 'group_batch', 'time_rolling']) {
  assert.match(training, new RegExp(mode), `backend must still accept validation mode ${mode}`);
}
assert.match(training, /ipcMain\.handle\('ml:setSchema'[\s\S]{0,400}validation\?: MlValidationConfig/, 'ml:setSchema must still take the seventh validation argument');
assert.match(training, /configuredValidationByProcess\.set\(key, \{ \.\.\.validation \}\)/, 'successful validation config must be retained per process');
assert.match(source, /empirical_coverage/, 'observed coverage must still be rendered (training history / model card)');
console.log('V5.5 M1/M2 validation renderer static contract passed');
