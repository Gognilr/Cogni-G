'use strict';

/* W7：主程序 CDP 与独立网关的回包契约、安全边界静态门。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const exportSource = read('src/services/cdp-export-service.ts');
// V6.9 G12：网关主进程早已拆成 index.ts（入口/IPC）、cdp-core.ts（回包封装）、security-boundaries.ts（目的地校验），
// 本门此前只读 index.ts，9-19 拆分后三条回包断言恒红且本门未接进任何链；现按「网关主进程源码整体」守能力。
// 改流式后响应上限与空闲超时在 chat-stream.ts：守的是「有上限、每个模型独立取消且有空闲超时」，不守旧写法。
const gatewayMainSource = read('CdpGateway/src/main/index.ts');
const gatewayStreamSource = read('CdpGateway/src/main/chat-stream.ts');
const gatewaySource = [gatewayMainSource, read('CdpGateway/src/main/cdp-core.ts'),
  read('CdpGateway/src/main/security-boundaries.ts'), gatewayStreamSource].join('\n');
const receiveSource = read('src/main/ipc/task.ts');
const pickerSource = read('src/main/ipc/model.ts');
const gatewayHtml = read('CdpGateway/src/renderer/index.html');
assert(!/AES[- ]?256|加密数据包|赛博解密/.test(gatewayHtml) && gatewayHtml.includes('文件本身不加密'), 'T5_GATEWAY_TRUTHFUL_CONFIDENTIALITY：网关界面不得宣称 .cdp 已加密');

assert(exportSource.includes('allowed_action_targets'), 'CDP 必须声明可回写字段白名单');
assert(exportSource.includes("confidentiality: 'integrity_checked_not_encrypted'"), 'CDP 必须如实声明非加密属性');
assert(gatewaySource.includes("source: 'offline_gateway'"), '网关必须输出 offline_gateway 来源');
assert(gatewaySource.includes('schema_version: 2'), '网关必须输出 V2 回包');
assert(gatewaySource.includes('input_manifest_sha256: inputHash'), '网关必须回传输入指纹');
assert(gatewaySource.includes("if (url.protocol !== 'https:')"), '网关必须拒绝 HTTP 外发');
assert(/MAX_STREAM_TEXT_CHARS\s*=/.test(gatewayStreamSource) && /MAX_STREAM_RAW_BYTES\s*=/.test(gatewayStreamSource)
  && /chars\s*>\s*MAX_STREAM_TEXT_CHARS/.test(gatewayStreamSource) && /raw\s*>\s*MAX_STREAM_RAW_BYTES/.test(gatewayStreamSource), '网关必须限制响应体积（正文与原始字节）');
assert(/const localController = new AbortController\(\)/.test(gatewayMainSource) && /signal:\s*localController\.signal/.test(gatewayMainSource)
  && /idleTimeoutMs:/.test(gatewayMainSource) && /idleTimer\s*=\s*setTimeout/.test(gatewayStreamSource), '每个模型必须使用独立的取消器，并有空闲超时');
assert(/stream:\s*true/.test(gatewayStreamSource) && !/stream:\s*false/.test(gatewayStreamSource), '网关必须流式接收（非流式在生成超过约 12 秒时会被重置，G12）');
assert(receiveSource.includes("source !== 'offline_gateway'"), '接收端必须校验网关来源');
assert(pickerSource.includes("'cdpr'"), '主程序必须可选择网关默认 .cdpr 回包');

console.log('V5.7 W7 offline gateway contract: PASS');
