'use strict';

/**
 * V6.8 S0-3 · 封堵两条绕开外发闸的出境旁路（安全，D 级）。
 *
 * 旁路 1：DPO 评判（决策页「方案优选对比」→ dpo:judgeAndStore）自带 https.request，
 *         发送的是决策页拼出的、已还原的真实建议文本（真实参数名与建议摘要），弹窗却写「已脱敏」。
 * 旁路 2：日志文本抽取的云端路径（llmExtract:fromText，allowCloud=true）把未脱敏的交接班原文发给云端模型，
 *         只有一个确认框。
 *
 * 本门（桩掉 http.request / https.request / fetch，逐次数调用）锁定：
 *   ① DPO：只有云端 provider 时拒绝，零 HTTP，人话原因；
 *   ② DPO：第二道断言——即便选择函数被污染成返回云端 provider，也零 HTTP；
 *   ③ DPO：云端为默认、本地也启用时，只向本地端点发一次请求，云端零请求；
 *   ④ 抽取：allowCloud=true 一律拒绝，零 HTTP（哪怕云端已配置且路由指向它）；
 *   ⑤ 抽取：路由的交互/深度模型指向云端 provider、且没有本地模型 → 无模型，零 HTTP；
 *   ⑥ 抽取：启用本地 provider → 恰好一次 fetch，目标为本地端点，结果标 local，合法 JSON 解析成功；
 *   ⑥b 抽取：事件按节点显示名匹配到图谱节点（修 cp_graph_nodes 列名缺陷）；
 *   ⑦ 抽取 IPC：allowCloud=true → CLOUD_EXTRACT_NOT_ALLOWED；无本地模型 → 人话提示，不再返回 requireCloudConfirm；
 *   ⑧ 界面与说明源码锁定：粘贴日志不再有「改用云端」确认、决策页不再说云端裁判。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
let failed = 0;
let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s0-'));
  const nodeHttp = require('http');
  const nodeHttps = require('https');
  const realHttpRequest = nodeHttp.request;
  const realHttpsRequest = nodeHttps.request;
  const realFetch = globalThis.fetch;
  const calls = [];
  const LOCAL_URL = 'http://127.0.0.1:11434/v1/chat/completions';
  const CLOUD_URL = 'https://api.example-cloud.test/v1/chat/completions';
  const JUDGE_REPLY = JSON.stringify({ choices: [{ message: { content: '{"preferred":"a","reason":"方案A更稳妥","confidence":0.8}' } }] });
  const EXTRACT_REPLY = JSON.stringify({ choices: [{ message: { content: JSON.stringify({ events: [{ event_type: 'other', description: '交接班', affected_node_names: [] }], values: [] }) } }] });

  const resetCalls = () => { calls.length = 0; };
  function installStubs(replyBody) {
    const fakeRequest = (via) => (...args) => {
      const first = args[0];
      const options = typeof first === 'string' ? { hostname: new URL(first).hostname } : first;
      calls.push({ via, host: options.hostname || options.host || String(first) });
      const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
      const req = new EventEmitter();
      req.write = () => true;
      req.destroy = () => {};
      req.end = () => {
        const res = new EventEmitter();
        if (cb) cb(res);
        setImmediate(() => { res.emit('data', Buffer.from(replyBody)); res.emit('end'); });
      };
      return req;
    };
    nodeHttp.request = fakeRequest('http.request');
    nodeHttps.request = fakeRequest('https.request');
    globalThis.fetch = async (url) => {
      calls.push({ via: 'fetch', host: new URL(String(url)).hostname });
      return { ok: true, status: 200, text: async () => replyBody };
    };
  }
  function removeStubs() {
    nodeHttp.request = realHttpRequest;
    nodeHttps.request = realHttpsRequest;
    globalThis.fetch = realFetch;
  }

  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's0.db'));
    const { modelConfigService } = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const { routingPolicyRepository } = require(path.join(root, 'dist', 'repositories', 'routing-policy-repository'));
    const { dpoJudgeService, DPO_LOCAL_JUDGE_REQUIRED_MESSAGE } = require(path.join(root, 'dist', 'services', 'dpo-judge-service'));
    const { extractFromText, LLM_EXTRACT_LOCAL_MODEL_REQUIRED_MESSAGE } = require(path.join(root, 'dist', 'services', 'llm-extract-service'));

    // 先关掉全部预置 provider，再按用例单独配置，避免预置项干扰
    for (const provider of modelConfigService.listProviders()) {
      modelConfigService.saveProvider({ id: provider.id, enabled: false, is_default: false });
    }
    const cloud = modelConfigService.saveProvider({
      id: 's0_cloud', name: 'S0 云端', provider_type: 'cloud', vendor: 'openai', endpoint_url: CLOUD_URL,
      api_key: 'sk-test', model_name: 'cloud-model', enabled: true, is_default: true,
    });
    const local = modelConfigService.saveProvider({
      id: 's0_local', name: 'S0 本地', provider_type: 'local', vendor: 'ollama', endpoint_url: LOCAL_URL,
      api_key: '', model_name: 'qwen2.5:14b', enabled: false, is_default: false,
    });
    const setLocalEnabled = (on) => modelConfigService.saveProvider({ id: local.id, enabled: on, is_default: false });
    const setRouting = (patch) => routingPolicyRepository.setConfig(patch, 's0-test');

    const judgeInput = {
      task_id: 1, task_type: 'goal_achievement', desensitized_prompt: '任务 #1 方案 A/B 优选对比',
      candidate_a: 'TIC-1101 反应温度 由 502.9 升至 505', candidate_b: 'FIC-2201 进料量 由 120 降至 118',
    };
    const extractText = '早班交接：TIC-1101 反应温度 502.9 ℃，2 号加热炉 08:30 切鼓';

    await test('① DPO：只有云端 provider 时拒绝，零 HTTP，原因是人话', async () => {
      installStubs(JUDGE_REPLY); resetCalls();
      try {
        const result = await dpoJudgeService.judgeAndStore(judgeInput, 'tester');
        assert.strictEqual(result.ok, false);
        assert.strictEqual(result.error, DPO_LOCAL_JUDGE_REQUIRED_MESSAGE);
        assert.ok(/本地大模型/.test(result.error) && !/[A-Z_]{6,}/.test(result.error), '原因应为人话，不含内部码');
        assert.strictEqual(calls.length, 0, `云端 provider 不得产生任何 HTTP：${JSON.stringify(calls)}`);
      } finally { removeStubs(); }
    });

    await test('② DPO：第二道断言——选择函数被污染成返回云端 provider 时仍零 HTTP', async () => {
      installStubs(JUDGE_REPLY); resetCalls();
      const original = modelConfigService.findEnabledProviderByType;
      modelConfigService.findEnabledProviderByType = () => ({ ...cloud, provider_type: 'cloud', enabled: true });
      try {
        const result = await dpoJudgeService.judgeAndStore(judgeInput, 'tester');
        assert.strictEqual(result.ok, false);
        assert.strictEqual(calls.length, 0, `第二道断言应拦下：${JSON.stringify(calls)}`);
      } finally { modelConfigService.findEnabledProviderByType = original; removeStubs(); }
    });

    await test('③ DPO：云端为默认、本地也启用 → 只向本地端点发请求，云端零请求', async () => {
      setLocalEnabled(true);
      installStubs(JUDGE_REPLY); resetCalls();
      try {
        const result = await dpoJudgeService.judgeAndStore(judgeInput, 'tester');
        assert.strictEqual(calls.length, 1, `应恰好一次请求：${JSON.stringify(calls)}`);
        assert.strictEqual(calls[0].host, '127.0.0.1', '请求必须发往本地端点');
        assert.ok(!calls.some((c) => /example-cloud/.test(c.host)), '云端主机零请求');
        assert.strictEqual(result.ok, true, `本地裁判应照常工作：${result.error}`);
        assert.strictEqual(result.preferred, 'a');
      } finally { removeStubs(); setLocalEnabled(false); }
    });

    await test('④ 抽取：allowCloud=true 一律拒绝，零 HTTP（云端已配置且路由指向它）', async () => {
      setRouting({ policy: 'cloud_only', cloud_provider_id: cloud.id });
      installStubs(EXTRACT_REPLY); resetCalls();
      try {
        await assert.rejects(() => extractFromText({ text: extractText, taskId: 1, allowCloud: true }),
          (error) => error && error.code === 'CLOUD_EXTRACT_NOT_ALLOWED');
        assert.strictEqual(calls.length, 0, `云端路径不得产生 HTTP：${JSON.stringify(calls)}`);
      } finally { removeStubs(); }
    });

    await test('⑤ 抽取：路由的交互/深度模型指向云端 provider、且无本地模型 → 无模型，零 HTTP', async () => {
      setRouting({ interactive_provider_id: cloud.id, deep_provider_id: cloud.id });
      installStubs(EXTRACT_REPLY); resetCalls();
      try {
        await assert.rejects(() => extractFromText({ text: extractText, taskId: 1, allowCloud: false }),
          (error) => error && error.code === 'NO_MODEL_AVAILABLE');
        assert.strictEqual(calls.length, 0, `路由指向云端也不得发请求：${JSON.stringify(calls)}`);
      } finally { removeStubs(); setRouting({ interactive_provider_id: null, deep_provider_id: null }); }
    });

    await test('⑥ 抽取：启用本地 provider → 恰好一次 fetch，目标为本地端点，结果标 local', async () => {
      setLocalEnabled(true);
      installStubs(EXTRACT_REPLY); resetCalls();
      try {
        const result = await extractFromText({ text: extractText, taskId: 1, allowCloud: false });
        assert.strictEqual(calls.length, 1, `应恰好一次请求：${JSON.stringify(calls)}`);
        assert.deepStrictEqual(calls[0], { via: 'fetch', host: '127.0.0.1' });
        assert.strictEqual(result.source, 'local');
        assert.strictEqual(result.model_used, 'qwen2.5:14b');
        assert.strictEqual(result.parse_ok, true, '本地模型返回合法 JSON 应解析成功（曾因节点匹配查错列名恒判失败）');
      } finally { removeStubs(); setLocalEnabled(false); }
    });

    await test('⑥b 抽取：合法 JSON 解析成功，工况事件按节点显示名匹配到图谱节点（修 cp_graph_nodes 列名）', async () => {
      const db = database.getDatabase();
      db.prepare(`INSERT INTO cp_graph_nodes (node_id, node_type, display_name, node_code, process_code, is_active)
        VALUES ('s0-node-1', 'equipment', '2号加热炉', 'F-102', 's0-proc', 1)`).run();
      const reply = JSON.stringify({ choices: [{ message: { content: JSON.stringify({
        events: [{ event_type: 'drum_switch', description: '08:30 切鼓', affected_node_names: ['2号加热炉'] }], values: [] }) } }] });
      setLocalEnabled(true);
      installStubs(reply); resetCalls();
      try {
        const result = await extractFromText({ text: extractText, taskId: 1, allowCloud: false });
        assert.strictEqual(result.parse_ok, true);
        const match = result.events[0].node_matches[0].match;
        assert.ok(match && match.node_id === 's0-node-1', `应匹配到 2号加热炉：${JSON.stringify(match)}`);
        assert.strictEqual(calls.length, 1);
      } finally { removeStubs(); setLocalEnabled(false); }
    });

    await test('⑦ 抽取 IPC：allowCloud=true → CLOUD_EXTRACT_NOT_ALLOWED；无本地模型 → 人话提示且不再返回 requireCloudConfirm', async () => {
      const handlers = {};
      const originalHandle = ipcMain.handle;
      ipcMain.handle = (channel, fn) => { handlers[channel] = fn; };
      try {
        const { registerLlmExtractHandlers } = require(path.join(root, 'dist', 'main', 'ipc', 'llm-extract'));
        registerLlmExtractHandlers({
          assertEntityAccess() {},
          currentUser: () => ({ username: 'tester', display_name: 'tester' }),
        });
      } finally { ipcMain.handle = originalHandle; }
      const handler = handlers['llmExtract:fromText'];
      assert.strictEqual(typeof handler, 'function');
      installStubs(EXTRACT_REPLY); resetCalls();
      try {
        const denied = await handler({}, extractText, 1, true);
        assert.strictEqual(denied.ok, false);
        assert.strictEqual(denied.errorCode, 'CLOUD_EXTRACT_NOT_ALLOWED');
        const none = await handler({}, extractText, 1, false);
        assert.strictEqual(none.ok, false, '没有本地模型时应失败，而不是让前端弹云端确认框');
        assert.strictEqual(none.errorCode, 'NO_MODEL_AVAILABLE');
        assert.strictEqual(none.errorMsg, LLM_EXTRACT_LOCAL_MODEL_REQUIRED_MESSAGE);
        assert.ok(!('data' in none) || !none.data || !('requireCloudConfirm' in none.data));
        assert.strictEqual(calls.length, 0, `两次都不得产生 HTTP：${JSON.stringify(calls)}`);
      } finally { removeStubs(); }
    });

    await test('⑧ 界面与说明源码锁定：粘贴日志无「改用云端」，决策页不再说云端裁判', async () => {
      const editor = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-data-editor.js'), 'utf8');
      assert.ok(!/requireCloudConfirm|llmExtractCloudConfirmed/.test(editor), '编辑器不得保留云端确认路径');
      assert.ok(!/确认使用云端模型|原始文本将被发送至云端模型/.test(editor), '编辑器不得再有「确认使用云端模型」');
      assert.ok(/粘贴日志识别需要本地模型；也可直接手工录入或导入文件。/.test(editor), '无本地模型时必须给出指定的人话提示');
      const decision = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
      assert.ok(!/交给云端大模型当裁判|由云端大模型作为裁判|文本摘要（已脱敏）/.test(decision), '决策页不得再声称由云端裁判或「已脱敏」');
      const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'llm-extract.ts'), 'utf8');
      assert.ok(!/requireCloudConfirm:\s*true/.test(ipc), 'IPC 不得再返回 requireCloudConfirm');
    });
  } finally {
    removeStubs();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
  }
  console.log(`[V68-S0-OUTBOUND-BYPASS] ${total - failed}/${total} 通过`);
  app.exit(failed ? 1 : 0);
}).catch((error) => { console.error(error); app.exit(1); });
