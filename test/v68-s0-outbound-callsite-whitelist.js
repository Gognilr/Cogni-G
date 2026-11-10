'use strict';

/**
 * V6.8 S0-3 · 出站调用点白名单静态门。
 *
 * 背景（2026-09-29 普查）：正式分析出境只走 `outbound/http-transport.ts`，受 C1 身份投影、C2 完整预览、
 * C3 策略覆盖与泄漏扫描约束；但曾有两条路径自带 `https.request` / `fetch`，绕开了整套外发闸
 * （DPO 评判发送已还原的建议文本；日志抽取的云端路径发送未脱敏交接班原文）。
 *
 * 本门把「谁能主动发起网络请求」变成一张必须逐条写理由的表：
 *   · `src` 下（不含渲染层）任何文件出现 http/https/http2 引入、`fetch(`、`net.request/net.fetch/net.connect`、
 *     XMLHttpRequest/WebSocket 或常见 HTTP 客户端库，且不在白名单 → 红；
 *   · 白名单文件的调用点数量必须与登记的数量一致（多一处也红，逼着回来看这条理由还成不成立）；
 *   · 白名单里登记了、源码里已经没有调用点的条目 → 红（过期条目不留）。
 * 新增出站调用点必须先走外发闸，或在此登记理由并经复核。
 *
 * 只扫源码，不依赖构建产物。渲染层无 Node 网络能力（CSP + contextIsolation），另有 Electron 策略门守着。
 *
 * 2026-09-30（负责人裁定 S0-3 待裁定 ⑤「要补」）：扫描范围扩到独立应用 `CdpGateway/src`（含其渲染层）；
 * 增加「http/https 模块别名」规则（`const lib = https;` 之后再 `lib.request(...)` 的写法此前只能靠 import 行间接识别）；
 * CdpGateway 唯一出站点须先过 `assertPublicHttpsDestination`、解析走 `publicOnlyLookup`（源码锁定）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const SRC = path.join(root, 'src');
const CDP_SRC = path.join(root, 'CdpGateway', 'src');

/** file → { calls: 登记的调用点行数, reason: 为什么它不需要外发闸 } */
const WHITELIST = {
  'src/services/outbound/http-transport.ts': {
    calls: 1,
    reason: '分析外发的唯一通道：调用它之前已过 C1 身份投影、C2 完整预览确认、C3 策略覆盖与泄漏扫描。',
  },
  'src/services/ml-bridge-service.ts': {
    calls: 2,
    reason: '本机 ML 侧车（回环地址 127.0.0.1 上的 17765 端口），Electron net 只连本机进程，不出机。',
  },
  'src/services/model-config-service.ts': {
    calls: 1,
    reason: '模型「连接测试」：请求体是固定的探测短句，不含任何任务/工艺数据；只在管理员点「测试连接」时发起。',
  },
  'src/services/local-report-service.ts': {
    calls: 3,
    reason: '本地融合报告：调用方（phase8 localReport:generate）只选 provider_type=local 且已启用的模型，不会发往云端 provider。',
  },
  'src/services/dpo-judge-service.ts': {
    calls: 3,
    reason: 'S0-3：DPO 评判只允许本地模型（provider_type=local），云端 provider 一律拒绝、零 HTTP；候选文本是已还原的真实建议，不得外发。',
  },
  'src/services/llm-extract-service.ts': {
    calls: 1,
    reason: 'S0-3：粘贴日志抽取只允许本地模型（provider_type=local），服务端拒绝云端路径；原文未脱敏，不得外发。',
  },
  'src/services/local-model-health-service.ts': {
    calls: 3,
    reason: '本地模型健康探测：只发无正文、无密钥的 GET（读模型列表），不携带任务数据；RV-1 起探测地址在 IPC 入口限定为本机或内网。',
  },
  'CdpGateway/src/main/index.ts': {
    calls: 1,
    reason: '离线外发网关（独立应用）：只把主程序导出的 .cdp 包里已脱敏、已过 C1 投影的消息原样发给模型；目的地强制公网 HTTPS（assertPublicHttpsDestination），DNS 解析拒绝私网（publicOnlyLookup），拒绝重定向；V6.9 G12 起流式接收（请求函数 https.request 由本文件注入 chat-stream.ts，后者不引入任何网络模块），正文限 2 MiB、原始字节限 64 MiB。',
  },
};

const PATTERNS = {
  'http/https 引入': /(?:from\s+|require\(\s*)['"](?:node:)?https?['"]/,
  'http2 引入': /(?:from\s+|require\(\s*)['"](?:node:)?http2['"]/,
  'HTTP 客户端库引入': /(?:from\s+|require\(\s*)['"](?:axios|node-fetch|undici|got|ws|superagent|request|needle)['"]/,
  'http(s).request/get 调用': /\bhttps?\.(?:request|get)\s*\(/,
  'fetch 调用': /(?:^|[^.\w$])fetch\s*\(|\bglobalThis\.fetch\b|\bwindow\.fetch\b/,
  'Electron net 调用': /\bnet\.(?:request|fetch|connect)\s*\(/,
  'XHR / WebSocket': /\bXMLHttpRequest\b|\bnew\s+WebSocket\b/,
  'http/https 模块别名': /(?:=|\?|:)\s*(?:https?|http2)\s*(?:[;,):]|$)/,
};

/** 返回出现调用点的行号（同一行只计一次；忽略 // 与块注释行）。 */
function scanSource(text) {
  const lines = [];
  text.split('\n').forEach((line, index) => {
    if (/^\s*(\*|\/\*|\/\/)/.test(line)) return;
    const code = line.replace(/\/\/.*$/, '');
    if (Object.values(PATTERNS).some((re) => re.test(code))) lines.push(index + 1);
  });
  return lines;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === path.join(SRC, 'renderer')) continue;   // 主应用渲染层另有 Electron 策略门；CdpGateway 渲染层照扫
      walk(full, out);
    } else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

let failed = 0;
let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.message || error)); }
}

// ── 门自检：扫描器本身不是恒真 ────────────────────────────────────────────────
test('① 扫描器能识别各类出站写法，且不误伤注释与同名方法', () => {
  const positives = [
    "import https from 'https';",
    "const http = require('http');",
    "import { request } from 'node:https';",
    "const r = await fetch(url, { method: 'POST' });",
    'const r = await globalThis.fetch(url);',
    'const q = net.request({ url });',
    "import axios from 'axios';",
    'const s = new WebSocket(url);',
    'https.request(options, cb);',
    'const lib = https;',
    'const lib = isHttps ? https : http;',
  ];
  for (const line of positives) assert.deepStrictEqual(scanSource(line), [1], `应识别：${line}`);
  const negatives = [
    "// import https from 'https';",
    ' * 用 fetch(url) 调用',
    'const x = repo.fetch(id);',
    'const prefetch = 1;',
    "const s = 'nothing';",
  ];
  for (const line of negatives) assert.deepStrictEqual(scanSource(line), [], `不应识别：${line}`);
});

// ── 真实源码扫描 ─────────────────────────────────────────────────────────────
const found = {};
for (const file of [...walk(SRC), ...(fs.existsSync(CDP_SRC) ? walk(CDP_SRC) : [])]) {
  const lines = scanSource(fs.readFileSync(file, 'utf8'));
  if (lines.length) found[path.relative(root, file).split(path.sep).join('/')] = lines;
}

test('② 没有任何白名单之外的出站调用点', () => {
  const stray = Object.entries(found).filter(([file]) => !WHITELIST[file]);
  assert.deepStrictEqual(
    stray.map(([file, lines]) => `${file}:${lines.join(',')}`),
    [],
    '出现未登记的出站调用点：新增网络请求必须先走外发闸（C1/C2/C3），或在本门白名单登记理由并经复核',
  );
});

test('③ 白名单文件的调用点数量与登记一致', () => {
  const drift = Object.entries(WHITELIST)
    .filter(([file, spec]) => (found[file] || []).length > 0 && found[file].length !== spec.calls)
    .map(([file, spec]) => `${file}：登记 ${spec.calls} 处，实际 ${found[file].length} 处（行 ${found[file].join(',')}）`);
  assert.deepStrictEqual(drift, [], '白名单文件里的调用点数量变了：回来复核这条理由是否仍成立，再更新登记数');
});

test('④ 白名单没有过期条目，且每条都写了理由', () => {
  const stale = Object.keys(WHITELIST).filter((file) => !found[file]);
  assert.deepStrictEqual(stale, [], '这些白名单文件里已经没有出站调用点：删掉条目');
  for (const [file, spec] of Object.entries(WHITELIST)) {
    assert.ok(spec.reason && spec.reason.length >= 15, `${file} 缺少理由`);
    assert.ok(Number.isInteger(spec.calls) && spec.calls > 0, `${file} 登记数无效`);
  }
});

test('⑤ 两条旧旁路的源码锁定：云端裁判/云端抽取的分支不复存在', () => {
  const dpo = fs.readFileSync(path.join(SRC, 'services', 'dpo-judge-service.ts'), 'utf8');
  assert.ok(/provider_type\s*===\s*'local'/.test(dpo), 'DPO 评判必须按 provider_type=local 选裁判');
  assert.ok(!/provider_type\s*!==\s*'cloud'/.test(dpo), 'DPO 评判不得再要求云端 provider');
  const extract = fs.readFileSync(path.join(SRC, 'services', 'llm-extract-service.ts'), 'utf8');
  assert.ok(!/selectCloudModel/.test(extract), '日志抽取不得再有云端模型选择');
  assert.ok(/CLOUD_EXTRACT_NOT_ALLOWED/.test(extract), '日志抽取必须显式拒绝云端路径');
});

test('⑥ CdpGateway 唯一出站点：先校验公网 HTTPS 目的地，解析走公网专用 lookup，且扫描覆盖到它', () => {
  assert.ok(fs.existsSync(CDP_SRC), 'CdpGateway/src 必须在扫描范围内');
  assert.ok(found['CdpGateway/src/main/index.ts'], 'CdpGateway 的出站点必须被扫描识别（含别名写法）');
  const gw = fs.readFileSync(path.join(CDP_SRC, 'main', 'index.ts'), 'utf8');
  const guard = gw.indexOf('await assertPublicHttpsDestination(');
  // V6.9 G12：请求函数在 index.ts 里以 https.request 注入给 chat-stream.ts 执行；锁的是注入点本身。
  const send = gw.search(/\bhttps\.request\b/);
  assert.ok(guard > 0 && send > guard, '发请求之前必须先 assertPublicHttpsDestination');
  assert.ok(/lookup:\s*publicOnlyLookup/.test(gw.slice(send, send + 600)), '请求必须使用 publicOnlyLookup 解析（拒绝私网 / 重绑定）');
  assert.ok(!found['CdpGateway/src/main/chat-stream.ts'], 'chat-stream.ts 只执行注入的请求函数，自身不得引入网络模块');
  const renderer = path.join(CDP_SRC, 'renderer');
  const rendererHits = fs.existsSync(renderer) ? walk(renderer).filter((f) => scanSource(fs.readFileSync(f, 'utf8')).length) : [];
  assert.deepStrictEqual(rendererHits, [], 'CdpGateway 渲染层不得有出站调用');
});

console.log(`[V68-S0-OUTBOUND-CALLSITE-WHITELIST] ${total - failed}/${total} 通过`);
process.exit(failed ? 1 : 0);
