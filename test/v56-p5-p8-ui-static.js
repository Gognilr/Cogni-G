/* V5.6 P5/P8：页面必须消费战役级因子与受控实验 IPC，避免只有后端表而无操作入口。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const page = read('src', 'renderer', 'pages', 'page-doe-center.js');
const preload = read('src', 'main', 'preload.ts');
const doeService = read('src', 'services', 'doe-service.ts');
const experimentService = read('src', 'services', 'experiment-service.ts');

assert.match(page, /doeShowFactorsModal/, 'DOE 页面必须提供战役级因子设计入口');
assert.match(page, /configureFactors\(_doeCampaignId, factors, token\)/, 'DOE 页面必须调用因子配置 IPC');
assert.match(page, /doeFactors/, '新建 DOE 战役必须显式选择因子，而非隐式全字段');
assert.match(doeService, /未显式确认因子时不再静默把所有字段当因子/, '服务端必须禁用全字段隐式回退');
assert.match(page, /setControlledProtocol/, '实验页面必须可固化方案正文与接受标准');
assert.match(page, /recordAcceptanceResult/, '实验页面必须可记录接受标准处理结果');
assert.match(page, /recordSampleEvent/, '实验页面必须可记录样品流转');
assert.match(preload, /setControlledProtocol/, 'preload 必须暴露受控方案 IPC');
assert.match(preload, /recordAcceptanceResult/, 'preload 必须暴露接受标准 IPC');
assert.match(preload, /recordSampleEvent/, 'preload 必须暴露样品流转 IPC');
assert.match(experimentService, /完成实验前必须固化方案正文和接受标准/, '受控实验完成必须硬性校验方案和接受标准');
assert.match(experimentService, /完成实验前必须记录接受标准处理结果/, '受控实验完成必须硬性校验处理结果');

console.log('V5.6 P5/P8 UI and controlled-experiment static contract checks passed');
