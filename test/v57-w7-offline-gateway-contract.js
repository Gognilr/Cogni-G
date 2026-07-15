'use strict';

/* W7：主程序 CDP 与独立网关的回包契约、安全边界静态门。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const exportSource = read('src/services/cdp-export-service.ts');
const gatewaySource = read('CdpGateway/src/main/index.ts');
const receiveSource = read('src/main/ipc/task.ts');
const pickerSource = read('src/main/ipc/model.ts');

assert(exportSource.includes('allowed_action_targets'), 'CDP 必须声明可回写字段白名单');
assert(exportSource.includes("confidentiality: 'integrity_checked_not_encrypted'"), 'CDP 必须如实声明非加密属性');
assert(gatewaySource.includes("source: 'offline_gateway'"), '网关必须输出 offline_gateway 来源');
assert(gatewaySource.includes('schema_version: 2'), '网关必须输出 V2 回包');
assert(gatewaySource.includes('input_manifest_sha256: inputHash'), '网关必须回传输入指纹');
assert(gatewaySource.includes("if (url.protocol !== 'https:')"), '网关必须拒绝 HTTP 外发');
assert(gatewaySource.includes('MAX_RESPONSE_BYTES'), '网关必须限制响应体积');
assert(gatewaySource.includes('localController.abort()'), '每个模型必须使用独立超时取消器');
assert(receiveSource.includes("source !== 'offline_gateway'"), '接收端必须校验网关来源');
assert(pickerSource.includes("'cdpr'"), '主程序必须可选择网关默认 .cdpr 回包');

console.log('V5.7 W7 offline gateway contract: PASS');
