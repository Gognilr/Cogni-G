'use strict';

/* V6.0 K3：模型治理页必须消费真实 registry / qualification IPC，不得重建临时列表。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const page = read('src', 'renderer', 'pages', 'page-ml-monitor.js');
const preload = read('src', 'main', 'preload.ts');
const ipc = read('src', 'main', 'ipc', 'model-qualification.ts');
const capability = read('src', 'main', 'ipc-capabilities.ts');

assert(page.includes("window.api.modelRegistry.list"), 'K3 UI 必须读取真实 modelRegistry 列表');
assert(page.includes("window.api.modelQualification.listLatest"), 'K3 UI 必须读取真实 qualification 事实');
assert(!page.includes('industrial_variables') && !page.includes('temporaryModelList'), 'K3 不得建立平行临时模型列表');
for (const gate of ['DATA', 'TIME_HOLDOUT', 'BATCH_HOLDOUT', 'OOD', 'ENGINEERING_TOLERANCE', 'SHADOW']) {
  assert(page.includes('gates.' + gate), `K3 必须展示 ${gate} 资格门`);
}
assert(page.includes('var formalOk = registryOk && qualified'), '正式建议门必须同时要求 registry approved/active 与 Qualified');
assert(!preload.includes("modelQualification:latest") && preload.includes("modelQualification:listLatest") && preload.includes("modelQualification:assess"), 'preload 只保留页面消费的资格列表/评估 IPC，legacy latest bridge 必须退役');
assert(ipc.includes("parseIpcInput") && ipc.includes("ctx.requireAdmin") && ipc.includes("capabilityManager.consume"), '资格评估 IPC 必须校验输入、管理员和单次 capability');
assert(capability.includes("'model.qualification.assess'"), '资格评估 capability 必须注册为高危操作');
console.log('V6.0 K3 model governance UI regression passed');
