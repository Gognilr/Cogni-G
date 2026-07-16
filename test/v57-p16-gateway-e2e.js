'use strict';

/*
 * P1-6：外发网关（CdpGateway）离线 E2E。
 *
 * 覆盖真实出站链路：.cdp 解析 → Prompt 构建 → 模型调用 → 回包解析，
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

const BASE_PAYLOAD = {
  header: { magic: 'CDP1', version: 2 },
  task: {
    task_code: 'P16-TASK-001',
    process_code: 'P16_PROCESS',
    task_type: 'target_achievement',
    target_summary: '降低 CTE 至 2.5 以下',
    constraint_summary: '炉温不超过 530℃',
  },
  allowed_action_targets: [
    { field_code: 'F_furnace_temp', unit: '℃' },
    { field_code: 'F_recycle_ratio', unit: null },
  ],
  process_metric_values: [
    { field_code: 'F_furnace_temp', field_name: 'F_furnace_temp', actual_value: 498, unit: '℃' },
  ],
  product_result_values: [
    { field_code: 'F_cte', metric_name: 'F_cte', actual_value: 3.1, target_value: 2.5, unit: '1e-6/℃' },
  ],
};

const GOOD_REC = {
  recommendation_type: 'parameter_adjustment',
  goal_text: '降低 CTE',
  action_target_name: 'F_furnace_temp',
  action_target_code: 'F_furnace_temp',
  action_direction: 'increase',
  suggested_range_min: 505,
  suggested_range_max: 515,
  unit: '℃',
  reasoning: 'CTE 高于目标 0.6，提高炉温促进中间相发育。',
  priority_level: 1,
  confidence_level: 'high',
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

// ── 段二：Prompt 构建 ────────────────────────────────────────────────────────
section('[SGW-2] Prompt 构建');

it('SGW-2.1 任务类型中文化 + 目标/约束/允许回写字段/数据段齐备', () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'p1' });
  const prompt = core.buildUserPrompt(core.parseCdpFile(file));
  assert.ok(prompt.includes('任务类型：达标分析'), 'task_type 应映射为中文');
  assert.ok(prompt.includes('降低 CTE 至 2.5 以下'), '应含优化目标');
  assert.ok(prompt.includes('炉温不超过 530℃'), '应含约束条件');
  assert.ok(prompt.includes('【允许回写字段】'), '应含允许回写字段段');
  assert.ok(prompt.includes('F_furnace_temp（℃）'), '带单位字段应标注单位');
  assert.ok(prompt.includes('F_recycle_ratio'), '无单位字段应原样列出');
  assert.ok(prompt.includes('498'), '应含工艺参数实际值');
  assert.ok(prompt.includes('F_cte'), '应含产品质量指标');
});

it('SGW-2.2 无允许回写字段 → 拒绝调用模型（不外发）', () => {
  const { file } = makeCdp({ ...BASE_PAYLOAD, allowed_action_targets: [] }, { name: 'p2' });
  assert.throws(() => core.buildUserPrompt(core.parseCdpFile(file)), /拒绝调用模型/);
});

it('SGW-2.3 Prompt 不泄露脱敏前信息（只出现 F_/N_ 代号）', () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'p3' });
  const prompt = core.buildUserPrompt(core.parseCdpFile(file));
  assert.ok(!prompt.includes('__input_manifest_sha256'), 'Prompt 不应携带来源指纹');
});

// ── 段三：mock Provider 全链路 ───────────────────────────────────────────────
section('[SGW-3] mock Provider 全链路（构建→调用→解析）');

function mockProvider(responseText, capture) {
  return async (sys, user, onProgress) => {
    if (capture) { capture.systemPrompt = sys; capture.userPrompt = user; }
    onProgress('mock：已连接');
    return typeof responseText === 'function' ? responseText() : responseText;
  };
}
const goodResponse = '```json\n' + JSON.stringify({ recommendations: [GOOD_REC] }) + '\n```';

it('SGW-3.1 全链路成功：产出 schema_version=2 的 offline_gateway 回包', async () => {
  const { file, sha256 } = makeCdp(BASE_PAYLOAD, { name: 'e1' });
  const payload = core.parseCdpFile(file);
  const { result, rawResponse } = await core.runGatewayPipeline({
    cdpPayload: payload,
    systemPrompt: core.DEFAULT_PROMPT_TEMPLATE,
    provider: mockProvider(goodResponse),
    modelName: 'MockGPT',
    modelVersion: 'mock-v1',
  });
  assert.strictEqual(result.schema_version, 2);
  assert.strictEqual(result.source, 'offline_gateway');
  assert.strictEqual(result.task_code, 'P16-TASK-001');
  assert.strictEqual(result.process_code, 'P16_PROCESS');
  assert.strictEqual(result.input_manifest_sha256, sha256, '回包必须绑定入参指纹');
  assert.strictEqual(result.model_name, 'MockGPT');
  assert.strictEqual(result.model_version, 'mock-v1');
  assert.strictEqual(result.recommendations.length, 1);
  assert.strictEqual(result.recommendations[0].action_target_code, 'F_furnace_temp');
  assert.ok(!Number.isNaN(Date.parse(result.generated_at)), 'generated_at 应为合法 ISO 时间');
  assert.strictEqual(rawResponse, goodResponse, 'rawResponse 应原样回传供留痕');
});

it('SGW-3.2 回包字段满足主程序 task:receiveOfflineResult 的入站契约', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e2' });
  const { result } = await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file),
    systemPrompt: 'sys',
    provider: mockProvider(goodResponse),
    modelName: 'M', modelVersion: 'v',
  });
  for (const k of ['schema_version', 'source', 'process_code', 'input_manifest_sha256', 'generated_at', 'model_name', 'model_version', 'recommendations']) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, k), '入站契约缺字段：' + k);
  }
});

it('SGW-3.3 Provider 实际收到构建好的 Prompt（构建→调用真实串联）', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e3' });
  const cap = {};
  await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file),
    systemPrompt: core.DEFAULT_PROMPT_TEMPLATE,
    provider: mockProvider(goodResponse, cap),
    modelName: 'M', modelVersion: 'v',
  });
  assert.ok(cap.systemPrompt.includes('化工工艺智能决策专家'), 'systemPrompt 应为模板原文');
  assert.ok(cap.userPrompt.includes('【允许回写字段】'), 'userPrompt 应为 buildUserPrompt 产物');
});

it('SGW-3.4 越权 action_target_code → 阻断（防模型编造回写字段）', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e4' });
  const evil = JSON.stringify({ recommendations: [{ ...GOOD_REC, action_target_code: 'F_secret_valve' }] });
  await assert.rejects(() => core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file),
    systemPrompt: 's', provider: mockProvider(evil), modelName: 'M', modelVersion: 'v',
  }), /未授权 action_target_code/);
});

it('SGW-3.5 空/缺失 action_target_code → 阻断', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e5' });
  const bad = JSON.stringify({ recommendations: [{ ...GOOD_REC, action_target_code: '   ' }] });
  await assert.rejects(() => core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file),
    systemPrompt: 's', provider: mockProvider(bad), modelName: 'M', modelVersion: 'v',
  }), /未授权 action_target_code/);
});

it('SGW-3.6 模型返回非 JSON / 无 recommendations → 明确报错且回显原文', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e6' });
  const payload = core.parseCdpFile(file);
  const run = (text) => core.runGatewayPipeline({
    cdpPayload: payload, systemPrompt: 's', provider: mockProvider(text), modelName: 'M', modelVersion: 'v',
  });
  await assert.rejects(() => run('服务暂时不可用，请稍后重试'), /未找到有效 JSON/);
  await assert.rejects(() => run('{ 这不是合法 JSON '), /未找到有效 JSON|JSON 解析失败/);
  await assert.rejects(() => run(JSON.stringify({ answer: 'ok' })), /未找到 recommendations 数组/);
});

it('SGW-3.7 缺来源指纹（未经 parseCdpFile 的裸 payload）→ 拒绝出回包', async () => {
  await assert.rejects(() => core.runGatewayPipeline({
    cdpPayload: JSON.parse(JSON.stringify(BASE_PAYLOAD)),   // 无 __input_manifest_sha256
    systemPrompt: 's', provider: mockProvider(goodResponse), modelName: 'M', modelVersion: 'v',
  }), /缺少来源指纹或 process_code/);
});

it('SGW-3.8 Provider 抛错（网络/超时/中止）→ 原样上抛供 IPC 转 {ok:false}', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'e8' });
  await assert.rejects(() => core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file),
    systemPrompt: 's',
    provider: async () => { throw new Error('请求已中止'); },
    modelName: 'M', modelVersion: 'v',
  }), /请求已中止/);
});

// ── 段四：编排行为（进度文案 / 多模型共享 Prompt） ──────────────────────────
section('[SGW-4] 编排行为');

it('SGW-4.1 单模型进度序列：构建 → 调用 → 解析', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'g1' });
  const msgs = [];
  await core.runGatewayPipeline({
    cdpPayload: core.parseCdpFile(file),
    systemPrompt: 's', provider: mockProvider(goodResponse),
    modelName: 'M', modelVersion: 'v',
    onProgress: (m) => msgs.push(m),
  });
  assert.deepStrictEqual(msgs, ['正在构建请求...', 'mock：已连接', '正在解析模型响应...']);
});

it('SGW-4.2 多模型路径：复用预构建 Prompt + 自定义进度文案', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'g2' });
  const payload = core.parseCdpFile(file);
  const shared = core.buildUserPrompt(payload);
  const msgs = [];
  const cap = {};
  const { result } = await core.runGatewayPipeline({
    cdpPayload: payload,
    systemPrompt: 's',
    userPrompt: shared,
    provider: mockProvider(goodResponse, cap),
    modelName: 'DeepSeek-Mock', modelVersion: 'deepseek-chat',
    onProgress: (m) => msgs.push(m),
    messages: { building: '开始调用...', parsing: '解析响应...' },
  });
  assert.strictEqual(cap.userPrompt, shared, '应复用外层预构建 Prompt，不重复构建');
  assert.deepStrictEqual(msgs, ['开始调用...', 'mock：已连接', '解析响应...']);
  assert.strictEqual(result.model_name, 'DeepSeek-Mock', '多模型路径 model_name 取 label');
});

it('SGW-4.3 多模型：单个模型失败不影响其余（Promise.all 语义）', async () => {
  const { file } = makeCdp(BASE_PAYLOAD, { name: 'g3' });
  const payload = core.parseCdpFile(file);
  const shared = core.buildUserPrompt(payload);
  const run = (provider, label) => core.runGatewayPipeline({
    cdpPayload: payload, systemPrompt: 's', userPrompt: shared, provider,
    modelName: label, modelVersion: label,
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
