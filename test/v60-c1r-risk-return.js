/* C1r：风险—收益前沿专项。只验证 OOF 尾部证据可计算，缺证据必须降级。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const reverse = read('ml', 'engines', 'reverse.py');
const training = read('ml', 'engines', 'training.py');
const page = read('src', 'renderer', 'pages', 'page-ml-monitor.js');
const en = read('src', 'renderer', 'locales', 'en.js');

assert.match(reverse, /def compute_economic_cvar\b/, '必须提供可审计的 CVaR 计算器');
assert.match(reverse, /_economic_risk_return_at\b/, '优化目标必须计算候选点风险收益');
assert.match(reverse, /make_objective\(deviation_penalty_weight: float, cvar_weight/, 'CVaR 权重必须进入优化目标');
assert.match(reverse, /risk_return/, '反算结果必须携带风险收益证据');
assert.match(training, /cvar_calibration/, '训练必须固化 OOF 尾部校准证据');
assert.match(training, /_calibration_mask/, 'CVaR 证据必须来自隔离校准折');
// V6.8 S2-3（R18，2026-09-30）：目标反算研究页签已从前端删除，风险—收益前沿不再在模型治理页渲染；
// 计算与证据（上方与下方的 Python 断言）保留给后台与 S4 放大推演 / 任务分析使用。
assert.doesNotMatch(page, /_riskReturnFrontierHtml\b|最差 5% 情形（CVaR）/, 'R18：模型治理页不应再渲染反算的风险—收益前沿');
assert.match(en, /'风险—收益前沿':/, '已有英文词条保留（后续任务分析复用时不必重译）');

const python = path.join(root, 'ml', '.venv', 'Scripts', 'python.exe');
const script = [
  'import json, sys',
  "sys.path.insert(0, 'ml')",
  'import numpy as np',
  'from engines.reverse import compute_economic_cvar',
  "cal={'yield': {'status':'available','lower_tail_factor':-2.0,'upper_tail_factor':2.0}}",
  "ok=compute_economic_cvar(np, {'yield':100}, {'yield':90}, {'yield':110}, [('yield', 3.0)], 10, cal)",
  "bad=compute_economic_cvar(np, {'yield':100}, {}, {}, [('yield', 3.0)], 10, cal)",
  "det=compute_economic_cvar(np, {}, {}, {}, [], 10, cal)",
  "assert ok['status']=='available' and ok['expected_return']==310 and ok['cvar_5']==250",
  "assert bad['status']=='unavailable' and 'cvar_5' not in bad",
  "assert det['status']=='unavailable' and 'cvar_5' not in det",
  "print(json.dumps({'ok':ok['cvar_5'], 'bad':bad['status']}))",
].join('\n');
const out = execFileSync(python, ['-c', script], { cwd: root, encoding: 'utf8' });
assert.match(out, /"ok": 250/, 'CVaR 应使用最差 5% 尾部，而非点估计');
assert.match(out, /"bad": "unavailable"/, '缺分位证据必须显式不可用');
console.log('v60-c1r-risk-return: passed');
