'use strict';

/*
 * P1-6：外发网关（CdpGateway）离线 E2E。
 *
 * 覆盖真实出站链路：.cdp 解析 → 取包内预构建消息 → 模型调用 → 封回包（解析只在主程序），
 * Provider 由 mock 注入（不联网），走的是 index.ts 生产路径同一个 runGatewayPipeline。
 *
 * 前置：需要 CdpGateway 已编译（本脚本会尝试自动 tsc）。缺 node_modules 时 loud skip。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const GW = path.join(ROOT, 'CdpGateway');
const CORE_JS = path.join(GW, 'dist', 'main', 'cdp-core.js');

let passed = 0, failed = 0;
const failures = [];
// 测试登记后串行执行：it 接受 async fn，必须 await 后再计分，否则 async 断言会变成
// unhandled rejection 而测试假绿。
const queue = [];
function it(name, fn) { queue.push({ name, fn }); }
function section(title) { queue.push({ section: title }); }
async function runQueue() {
  for (const item of queue) {
    if (item.section) { console.log('\n  \x1b[1m' + item.section + '\x1b[0m'); continue; }
    try {
      await item.fn();
      passed++; console.log('  \x1b[32m✓\x1b[0m ' + item.name);
    } catch (e) {
      failed++; failures.push({ name: item.name, err: e });
      console.log('  \x1b[31m✗\x1b[0m ' + item.name + '\n      ' + String(e.message).slice(0, 200));
    }
  }
}

// ── 确保子项目已编译（源码变更后必须重编，否则测的是旧产物） ──────────────
function ensureBuilt() {
  // 直接跑 typescript 的 JS 入口：Windows 上 execFileSync 拉 .cmd 会 EINVAL，且不必起 shell。
  const tscJs = path.join(GW, 'node_modules', 'typescript', 'lib', 'tsc.js');
  if (fs.existsSync(tscJs)) {
    execFileSync(process.execPath, [tscJs, '-p', path.join(GW, 'tsconfig.main.json')], { cwd: GW, stdio: 'pipe' });
    return 'built';
  }
  if (fs.existsSync(CORE_JS)) return 'stale-dist';
  return 'unavailable';
}

let buildState;
try {
  buildState = ensureBuilt();
} catch (e) {
  console.error('\x1b[31mCdpGateway 编译失败，P1-6 网关 E2E 无法运行：\x1b[0m\n' + String(e.stdout || e.message));
  process.exit(1);
}
if (buildState === 'unavailable') {
  console.log('\x1b[33m⚠ SKIP：CdpGateway/node_modules 未安装且无 dist 产物，网关 E2E 跳过（非通过）。\x1b[0m');
  console.log('  修复：cd CdpGateway && npm install');
  process.exit(0);
}
if (buildState === 'stale-dist') {
  console.log('\x1b[33m⚠ 警告：CdpGateway 无 tsc，使用既有 dist 产物（可能非最新源码）。\x1b[0m');
}

const core = require(CORE_JS);

// ── CDP 夹具构建（与主程序导出格式一致：CDP1 + SHA256(json) + json） ────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p16-gw-'));
function makeCdp(payloadObj, opts = {}) {
  const json = Buffer.from(JSON.stringify(payloadObj), 'utf-8');
  const sum = opts.badChecksum ? crypto.randomBytes(32) : crypto.createHash('sha256').update(json).digest();
  const magic = Buffer.from(opts.magic || 'CDP1');
  const file = path.join(TMP, (opts.name || 'pkg') + '.cdp');
  fs.writeFileSync(file, Buffer.concat([magic, sum, json]));
  return { file, sha256: sum.toString('hex') };
}

// 主程序导出的 .cdp 自带预构建、已脱敏并过出境门的 request.messages；网关只搬运、不重建提示词。
const OUTBOUND_MESSAGES = [
  { role: 'system', content: '【外发系统策略】你是受控分析组件。' },
  { role: 'user', content: '任务：降低 F_cte；允许回写 F_furnace_temp（℃）；当前 498。' },
];
const BASE_PAYLOAD = {
  header: { magic: 'CDP1', version: 2 },
  task: {
    task_code: 'P16-TASK-001',
    process_code: 'P16_PROCESS',
    task_type: 'target_achievement',
  },
  request: { model: 'mock', messages: OUTBOUND_MESSAGES },
};

console.log('\n\x1b[1m\x1b[36mP1-6 网关离线 E2E（mock Provider）\x1b[0m');

// ── 段一：.cdp 解析与完整性 ──────────────────────────────────────────────────
section('[SGW-1] CDP 解析与完整性');

it('SGW-1.1 合法 .cdp 解析成功，并注入来源指纹 __input_manifest_sha256', () => {
  const { file, sha256 } = makeCdp(BASE_PAYLOAD, { name: 'good' });
  const payload = core.parseCdpFile(file);
  assert.strictEqual(payload.task.task_code, 'P16-TASK-001');
  assert.strictEqual(payload.__input_manifest_sha256, sha256, '指纹必须等于文件内 SHA256，主程序据此做来源绑定');
});

it('SGW-1.2 被篡改的 .cdp（校验和不符）拒绝解析', () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'tampered', badChecksum: true });
  assert.throws(() => core.parseCdpFile(file), /校验失败/);
});

it('SGW-1.3 正文改动但校验和未同步 → 校验失败（防内容替换）', () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'swap' });
  const buf = fs.readFileSync(file);
  const evil = Buffer.from(JSON.stringify({ ...BASE_PAYLOAD, task: { ...BASE_PAYLOAD.task, process_code: 'EVIL' } }), 'utf-8');
  fs.writeFileSync(file, Buffer.concat([buf.subarray(0, 36), evil]));
  assert.throws(() => core.parseCdpFile(file), /校验失败/);
});

it('SGW-1.4 魔数错误 → 格式错误', () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'badmagic', magic: 'XXXX' });
  assert.throws(() => core.parseCdpFile(file), /格式错误/);
});

it('SGW-1.5 长度不足 → 文件损坏', () => {
  const file = path.join(TMP, 'short.cdp');
  fs.writeFileSync(file, Buffer.from('CDP1'));
  assert.throws(() => core.parseCdpFile(file), /长度不足/);
});

it('SGW-1.6 缺少 header.magic → 文件头不正确', () => {
  const { file } = makeCdp({ task: BASE_PAYLOAD.task }, { name: 'nohdr' });
  assert.throws(() => core.parseCdpFile(file), /文件头不正确/);
});

// ── 段二：外发内容只取包内预构建消息 ────────────────────────────────────────
// 旧 SGW-2（网关自建 Prompt、校验允许回写字段）已随「解析与校验只在主程序一处」作废：
// 网关若自建提示词，发出去的就是未经脱敏与出境门的内容。
section('[SGW-2] 外发内容只取包内预构建消息');

it('SGW-2.1 取出的消息与包内 request.messages 逐条一致', () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'm1' });
  assert.deepStrictEqual(core.extractOutboundMessages(core.parseCdpFile(file)), OUTBOUND_MESSAGES);
});

it('SGW-2.2 旧格式包（有 allowed_action_targets、无 request）→ 拒绝调用模型', () => {
  const legacy = { header: BASE_PAYLOAD.header, task: BASE_PAYLOAD.task, allowed_action_targets: [{ field_code: 'F_furnace_temp', unit: '℃' }] };
  const { file } = makeCdp(legacy, { name: 'm2' });
  assert.throws(() => core.extractOutboundMessages(core.parseCdpFile(file)), /旧版导出包|不含外发消息/);
});

it('SGW-2.3 外发消息不携带来源指纹', () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'm3' });
  const text = JSON.stringify(core.extractOutboundMessages(core.parseCdpFile(file)));
  assert.ok(!text.includes('__input_manifest_sha256'), '来源指纹只用于回包绑定，不得外发');
});

// ── 段三：mock Provider 全链路 ───────────────────────────────────────────────
section('[SGW-3] mock Provider 全链路（取消息→调用→封回包）');

function mockProvider(responseText, capture, meta = {}) {
  return async (messages, onProgress) => {
    if (capture) capture.messages = messages;
    onProgress('mock：已连接');
    const text = typeof responseText === 'function' ? responseText() : responseText;
    return { text, finishReason: meta.finishReason ?? 'stop', usage: meta.usage ?? { total_tokens: 42 } };
  };
}
const goodResponse = '```json\n' + JSON.stringify({ recommendations: [{ action_target_code: 'F_furnace_temp' }] }) + '\n```';

it('SGW-3.1 全链路成功：产出 schema_version=2 的 offline_gateway 回包，原文逐字带回', async () => {
  const { file, sha256 } = makeCdp(BASE_PAYLOAD, { name: 'e1' });
  const { result, rawResponse } = await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file), provider: mockProvider(goodResponse), modelName: 'MockGPT', modelVersion: 'mock-v1',
  });
  assert.strictEqual(result.schema_version, 2);
  assert.strictEqual(result.source, 'offline_gateway');
  assert.strictEqual(result.task_code, 'P16-TASK-001');
  assert.strictEqual(result.process_code, 'P16_PROCESS');
  assert.strictEqual(result.input_manifest_sha256, sha256, '回包必须绑定入参指纹');
  assert.strictEqual(result.model_name, 'MockGPT');
  assert.strictEqual(result.model_version, 'mock-v1');
  assert.strictEqual(result.raw_completion, goodResponse, '模型原文逐字带回，由主程序解析');
  assert.ok(!('recommendations' in result), '网关不得自己解析 recommendations');
  assert.strictEqual(result.finish_reason, 'stop');
  assert.deepStrictEqual(result.usage, { total_tokens: 42 });
  assert.ok(!Number.isNaN(Date.parse(result.generated_at)), 'generated_at 应为合法 ISO 时间');
  assert.strictEqual(rawResponse, goodResponse, 'rawResponse 应原样回传供留痕');
});

it('SGW-3.2 回包字段满足主程序 task:receiveOfflineResult 的入站契约', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e2' });
  const { result } = await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file), provider: mockProvider(goodResponse), modelName: 'M', modelVersion: 'v',
  });
  for (const k of ['schema_version', 'source', 'process_code', 'input_manifest_sha256', 'generated_at', 'model_name', 'model_version', 'raw_completion', 'finish_reason', 'usage']) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, k), '入站契约缺字段：' + k);
  }
});

it('SGW-3.3 Provider 实际收到包内原样消息（取消息→调用真实串联）', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e3' });
  const cap = {};
  await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file), provider: mockProvider(goodResponse, cap), modelName: 'M', modelVersion: 'v',
  });
  assert.deepStrictEqual(cap.messages, OUTBOUND_MESSAGES);
});

it('SGW-3.4 推理预算耗尽（空正文 + finish_reason=length）→ 如实带回形态，不在传输层判死', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e4' });
  const { result } = await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file), provider: mockProvider('', null, { finishReason: 'length' }), modelName: 'M', modelVersion: 'v',
  });
  assert.strictEqual(result.raw_completion, '');
  assert.strictEqual(result.finish_reason, 'length', '归因证据必须保留给主程序');
});

it('SGW-3.5 旧格式包走全链路 → 调用前拒绝，Provider 不被调用', async () => {
  const legacy = { header: BASE_PAYLOAD.header, task: BASE_PAYLOAD.task, allowed_action_targets: [{ field_code: 'F_furnace_temp' }] };
  const { file } = makeCdp(legacy, { name: 'e5' });
  let called = false;
  await assert.rejects(() => core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file), provider: async () => { called = true; return { text: '' }; }, modelName: 'M', modelVersion: 'v',
  }), /旧版导出包|不含外发消息/);
  assert.strictEqual(called, false, '旧包不得触发任何外发');
});

it('SGW-3.6 缺来源指纹（未经 parseCdpFile 的裸 payload）→ 拒绝出回包', async () => {
  await assert.rejects(() => core.runGatewayPipeline({
    cdpPayload: JSON.parse(JSON.stringify(BASE_PAYLOAD)),   // 无 __input_manifest_sha256
    provider: mockProvider(goodResponse), modelName: 'M', modelVersion: 'v',
  }), /缺少来源指纹或 process_code/);
});

it('SGW-3.7 Provider 抛错（网络/超时/中止）→ 原样上抛供 IPC 转 {ok:false}', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e8' });
  await assert.rejects(() => core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file), provider: async () => { throw new Error('请求已中止'); }, modelName: 'M', modelVersion: 'v',
  }), /请求已中止/);
});

// ── 段四：编排行为（进度文案 / 多模型共享消息） ──────────────────────────────
section('[SGW-4] 编排行为');

it('SGW-4.1 单模型进度序列：读取 → 调用 → 封装', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'g1' });
  const msgs = [];
  await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file), provider: mockProvider(goodResponse), modelName: 'M', modelVersion: 'v',
    onProgress: (m) => msgs.push(m),
  });
  assert.deepStrictEqual(msgs, ['正在读取外发内容...', 'mock：已连接', '正在封装回包...']);
});

it('SGW-4.2 多模型路径：复用预取消息 + 自定义进度文案', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'g2' });
  const payload = core.parseCdpFile(file);
  const shared = core.extractOutboundMessages(payload);
  const msgs = [];
  const cap = {};
  const { result } = await core.runGatewayPipeline({
    cdpPayload: payload, messagesOverride: shared, provider: mockProvider(goodResponse, cap),
    modelName: 'DeepSeek-Mock', modelVersion: 'deepseek-chat',
    onProgress: (m) => msgs.push(m),
    messages: { building: '开始调用...', parsing: '解析响应...' },
  });
  assert.strictEqual(cap.messages, shared, '应复用外层预取的消息，不重复读取');
  assert.deepStrictEqual(msgs, ['开始调用...', 'mock：已连接', '解析响应...']);
  assert.strictEqual(result.model_name, 'DeepSeek-Mock', '多模型路径 model_name 取 label');
});

it('SGW-4.3 多模型：单个模型失败不影响其余（Promise.all 语义）', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'g3' });
  const payload = core.parseCdpFile(file);
  const shared = core.extractOutboundMessages(payload);
  const run = (provider, label) => core.runGatewayPipeline({
    cdpPayload: payload, messagesOverride: shared, provider, modelName: label, modelVersion: label,
  }).then(r => ({ ok: true, label, result: r.result }), e => ({ ok: false, label, error: e.message }));

  const results = await Promise.all([
    run(mockProvider(goodResponse), 'ok-model'),
    run(async () => { throw new Error('未配置 API Key'); }, 'bad-model'),
  ]);
  assert.strictEqual(results[0].ok, true, '正常模型应成功');
  assert.strictEqual(results[1].ok, false, '异常模型应失败');
  assert.match(results[1].error, /未配置 API Key/);
  assert.strictEqual(results[0].result.model_name, 'ok-model');
});

section('[SGW-5] 真实主程序导出与导入');
it('SGW-5.1 别名化 CDP 真实往返（graph_mode 0/1），错误工艺与来源仍拒收', () => {
  // 子进程退出后由本套件统一清理隔离数据库和 CDP，单跑子测仍保留取证目录。
  const env = { ...process.env, TEMP: TMP, TMP: TMP, TMPDIR: TMP };
  delete env.NODE_ENV;
  const args = ['--no-sandbox'];
  if (process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    args.push('--ozone-platform=headless', '--disable-gpu');
  }
  execFileSync(require('electron'), [...args, path.join(ROOT, 'test/v68-installed-offline-roundtrip.js')],
    { cwd: ROOT, env, stdio: 'pipe', timeout: 120000 });
});

// ── 汇总 ─────────────────────────────────────────────────────────────────────
(async () => {
  await runQueue();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* 临时目录清理失败不影响结论 */ }
  console.log(`\n\x1b[1mP1-6 网关 E2E：\x1b[32m通过 ${passed}\x1b[0m \x1b[31m失败 ${failed}\x1b[0m`);
  if (failed) {
    failures.forEach((f, i) => console.log(`  ${i + 1}. ${f.name}\n     ${f.err.stack || f.err.message}`));
    process.exit(1);
  }
  process.exit(0);
})();
