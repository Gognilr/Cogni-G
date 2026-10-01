'use strict';

/**
 * V6.8 第三轮复核 RV-1（负责人 2026-09-30 裁定「按建议改，端点限回环和内网」）。
 *
 * 「本地」provider 是配置里自报的类型；主分析链对本地 provider 走明文、不脱敏、不经 C2 的路径，
 * DPO 评判与日志抽取也只认本地模型。把云端地址登记成「本地」，原始数据就直接出境。
 *
 * 本门（桩掉 http.request / https.request / fetch，逐次数调用）锁定：
 *   ① 判定：localhost、127/8、::1、10/8、172.16/12、192.168/16、fc00::/7、IPv4 映射的 IPv6 通过；
 *      公网 IP、172.32.x、0.0.0.0、169.254.x、其它主机名（含 *.local、形似内网的域名）、非 http(s) 一律不通过；
 *   ② 保存：本地 provider 填外网端点 → 拒（人话）；填内网 IP → 通过；已有的坏配置可以停用，不能启用；
 *      云端 provider 不受影响；
 *   ③ 测试连接：本地 provider 端点在外网 → 失败且零 HTTP；
 *   ④ DPO：启用的本地 provider 端点在外网（旧配置）→ 拒，零 HTTP；
 *   ⑤ 日志抽取：同上 → 服务抛 LOCAL_ENDPOINT_NOT_PRIVATE，IPC 给人话，零 HTTP；
 *   ⑥ local:ping：探测外网地址 → 拒，零 HTTP；探测 127.0.0.1 → 照常探测；
 *   ⑦ 主分析链：入口（绑定 provider 后、任何 HTTP 前）与发送函数内两处校验，源码锁定；
 *   ⑧ 该放行的仍放行：本地端点在本机时 DPO / 抽取各恰好一次请求、发往本机。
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-rv1-'));
  const nodeHttp = require('http');
  const nodeHttps = require('https');
  const realHttpRequest = nodeHttp.request;
  const realHttpsRequest = nodeHttps.request;
  const realFetch = globalThis.fetch;
  const calls = [];
  const LOCAL_URL = 'http://127.0.0.1:11434/v1/chat/completions';
  const EXTERNAL_URL = 'https://api.example-cloud.test/v1/chat/completions';
  const JUDGE_REPLY = JSON.stringify({ choices: [{ message: { content: '{"preferred":"a","reason":"方案A更稳妥","confidence":0.8}' } }] });
  const EXTRACT_REPLY = JSON.stringify({ choices: [{ message: { content: JSON.stringify({ events: [], values: [] }) } }] });

  function installStubs(replyBody) {
    calls.length = 0;
    const fakeRequest = (via) => (...args) => {
      const first = args[0];
      const options = typeof first === 'string' || first instanceof URL ? { hostname: new URL(String(first)).hostname } : first;
      calls.push({ via, host: options.hostname || options.host || String(first) });
      const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
      const req = new EventEmitter();
      req.write = () => true;
      req.destroy = () => {};
      req.setTimeout = () => req;
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.setEncoding = () => {};
        if (cb) cb(res);
        setImmediate(() => { res.emit('data', Buffer.from(replyBody)); res.emit('end'); });
      };
      return req;
    };
    nodeHttp.request = fakeRequest('http.request');
    nodeHttp.get = (...args) => { const r = fakeRequest('http.get')(...args); r.end(); return r; };
    nodeHttps.request = fakeRequest('https.request');
    globalThis.fetch = async (url) => {
      calls.push({ via: 'fetch', host: new URL(String(url)).hostname });
      return { ok: true, status: 200, text: async () => replyBody, json: async () => JSON.parse(replyBody) };
    };
  }
  const realHttpGet = nodeHttp.get;
  function removeStubs() {
    nodeHttp.request = realHttpRequest;
    nodeHttp.get = realHttpGet;
    nodeHttps.request = realHttpsRequest;
    globalThis.fetch = realFetch;
  }

  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'rv1.db'));
    const policy = require(path.join(root, 'dist', 'services', 'local-endpoint-policy'));
    const { modelConfigService } = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const { dpoJudgeService } = require(path.join(root, 'dist', 'services', 'dpo-judge-service'));
    const { extractFromText } = require(path.join(root, 'dist', 'services', 'llm-extract-service'));

    for (const provider of modelConfigService.listProviders()) {
      modelConfigService.saveProvider({ id: provider.id, enabled: false, is_default: false });
    }
    // 旧版本留下的坏配置：绕过保存校验直接写进内存（模拟 RV-1 之前保存的「本地」外网端点）
    const plantBadLocal = () => {
      const list = modelConfigService.providers;
      const existing = list.find((p) => p.id === 'rv1_bad_local');
      const row = {
        id: 'rv1_bad_local', name: 'RV1 伪本地', provider_type: 'local', vendor: 'ollama', endpoint_url: EXTERNAL_URL,
        api_key: '', model_name: 'qwen2.5:14b', enabled: true, is_default: false, timeout_ms: 30000,
        temperature: 0.1, max_tokens: 512, input_token_limit: 8192, top_p: 0.9, frequency_penalty: 0, presence_penalty: 0,
        system_prompt_prefix: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      };
      if (existing) Object.assign(existing, row); else list.push(row);
    };
    const disableAllLocal = () => {
      for (const p of modelConfigService.providers) if (p.provider_type === 'local') p.enabled = false;
    };

    await test('① 判定：回环 / 私网 / ULA / 映射通过；公网、边界外、主机名、非 http(s) 不通过', async () => {
      const pass = ['http://localhost:11434', 'http://127.0.0.1:8000/v1', 'http://127.8.9.10', 'http://[::1]:11434',
        'http://10.1.2.3:8000', 'http://172.16.0.5', 'http://172.31.255.254', 'https://192.168.1.20/v1/chat/completions',
        'http://[fd12:3456::1]:8080', 'http://[::ffff:192.168.0.9]:11434', 'http://LOCALHOST:1'];
      const fail = ['https://api.deepseek.com/v1', 'http://8.8.8.8', 'http://172.32.0.1', 'http://172.15.9.9', 'http://0.0.0.0:11434',
        'http://169.254.1.1', 'http://gpu-server.lan', 'http://printer.local', 'http://10.0.0.1.evil.test',
        'http://192.168.1.1.nip.io', 'ftp://127.0.0.1', 'file:///etc/hosts', '', 'not a url', 'http://[2001:db8::1]', 'http://[::ffff:8.8.8.8]'];
      for (const url of pass) assert.strictEqual(policy.checkLocalEndpoint(url).ok, true, `应通过：${url}`);
      for (const url of fail) assert.strictEqual(policy.checkLocalEndpoint(url).ok, false, `应拒绝：${url}`);
      const message = policy.localEndpointRejectedMessage(policy.checkLocalEndpoint('https://api.deepseek.com'));
      assert.ok(/本机或内网/.test(message) && /云端/.test(message), '提示应为人话并指出正确做法');
    });

    await test('② 保存：本地填外网 → 拒；填内网 IP → 通过；坏配置可停用不可启用；云端不受影响', async () => {
      assert.throws(() => modelConfigService.saveProvider({ name: 'X', provider_type: 'local', vendor: 'ollama', endpoint_url: EXTERNAL_URL, enabled: true }),
        (e) => e.code === 'LOCAL_ENDPOINT_NOT_PRIVATE' && /本机或内网/.test(e.message));
      assert.throws(() => modelConfigService.saveProvider({ name: 'X2', provider_type: 'local', vendor: 'ollama', endpoint_url: EXTERNAL_URL, enabled: false }),
        (e) => e.code === 'LOCAL_ENDPOINT_NOT_PRIVATE', '停用状态下新填外网端点同样拒绝');
      const ok = modelConfigService.saveProvider({ id: 'rv1_lan', name: '内网 GPU', provider_type: 'local', vendor: 'ollama',
        endpoint_url: 'http://192.168.10.8:11434', model_name: 'qwen', enabled: true });
      assert.strictEqual(ok.endpoint_url, 'http://192.168.10.8:11434');
      assert.throws(() => modelConfigService.saveProvider({ id: 'rv1_lan', endpoint_url: 'https://evil.example.com' }),
        (e) => e.code === 'LOCAL_ENDPOINT_NOT_PRIVATE', '改成外网端点应拒绝');
      plantBadLocal();
      modelConfigService.saveProvider({ id: 'rv1_bad_local', enabled: false });
      assert.strictEqual(modelConfigService.getProvider('rv1_bad_local').enabled, false, '坏配置必须能被停用');
      assert.throws(() => modelConfigService.saveProvider({ id: 'rv1_bad_local', enabled: true }),
        (e) => e.code === 'LOCAL_ENDPOINT_NOT_PRIVATE', '坏配置不能被启用');
      const cloud = modelConfigService.saveProvider({ id: 'rv1_cloud', name: '云端', provider_type: 'cloud', vendor: 'openai',
        endpoint_url: EXTERNAL_URL, api_key: 'sk-x', model_name: 'm', enabled: true });
      assert.strictEqual(cloud.endpoint_url, EXTERNAL_URL, '云端 provider 不受本规则影响');
      modelConfigService.saveProvider({ id: 'rv1_cloud', enabled: false });
      modelConfigService.saveProvider({ id: 'rv1_lan', enabled: false });
    });

    await test('③ 测试连接：本地端点在外网 → 失败、人话、零 HTTP', async () => {
      plantBadLocal();
      installStubs('{}');
      try {
        const result = await modelConfigService.testConnection('rv1_bad_local');
        assert.strictEqual(result.success, false);
        assert.ok(/本机或内网/.test(result.message));
        assert.strictEqual(calls.length, 0, JSON.stringify(calls));
        await assert.rejects(() => modelConfigService.diagnoseConnection('rv1_bad_local'), (e) => e.code === 'LOCAL_ENDPOINT_NOT_PRIVATE');
        assert.strictEqual(calls.length, 0, '诊断同样零 HTTP');
      } finally { removeStubs(); }
    });

    const judgeInput = {
      task_id: 1, task_type: 'goal_achievement', desensitized_prompt: '任务 #1 方案 A/B 优选对比',
      candidate_a: 'TIC-1101 反应温度 由 502.9 升至 505', candidate_b: 'FIC-2201 进料量 由 120 降至 118',
    };
    const extractText = '早班交接：TIC-1101 反应温度 502.9 ℃';

    await test('④ DPO：启用的「本地」provider 端点在外网 → 拒，零 HTTP', async () => {
      disableAllLocal(); plantBadLocal();
      installStubs(JUDGE_REPLY);
      try {
        const result = await dpoJudgeService.judgeAndStore(judgeInput, 'tester');
        assert.strictEqual(result.ok, false);
        assert.ok(/本机或内网/.test(result.error || ''), result.error);
        assert.strictEqual(calls.length, 0, JSON.stringify(calls));
      } finally { removeStubs(); }
    });

    await test('⑤ 日志抽取：「本地」端点在外网 → 服务拒、IPC 人话、零 HTTP', async () => {
      disableAllLocal(); plantBadLocal();
      installStubs(EXTRACT_REPLY);
      try {
        await assert.rejects(() => extractFromText({ text: extractText, taskId: 1, allowCloud: false }),
          (e) => e.code === 'LOCAL_ENDPOINT_NOT_PRIVATE');
        const handlers = {};
        const originalHandle = ipcMain.handle;
        ipcMain.handle = (channel, fn) => { handlers[channel] = fn; };
        try {
          const { registerLlmExtractHandlers } = require(path.join(root, 'dist', 'main', 'ipc', 'llm-extract'));
          registerLlmExtractHandlers({ assertEntityAccess() {}, currentUser: () => ({ username: 'tester', display_name: 'tester' }) });
        } finally { ipcMain.handle = originalHandle; }
        const result = await handlers['llmExtract:fromText']({}, extractText, 1, false);
        assert.strictEqual(result.ok, false);
        assert.strictEqual(result.errorCode, 'LOCAL_ENDPOINT_NOT_PRIVATE');
        assert.strictEqual(calls.length, 0, JSON.stringify(calls));
      } finally { removeStubs(); }
    });

    await test('⑥ local:ping：外网地址拒绝且零 HTTP；本机地址照常探测', async () => {
      const handlers = {};
      const originalHandle = ipcMain.handle;
      ipcMain.handle = (channel, fn) => { handlers[channel] = fn; };
      try {
        const { registerPhase8Handlers } = require(path.join(root, 'dist', 'main', 'ipc', 'phase8'));
        registerPhase8Handlers({ currentUser: () => ({ username: 'tester', display_name: 'tester', role: 'admin' }),
          requireAdmin() {}, requireAuth() {}, assertEntityAccess() {}, actor: () => ({ userId: 1, name: 'tester', role: 'admin' }) });
      } finally { ipcMain.handle = originalHandle; }
      const ping = handlers['local:ping'];
      assert.strictEqual(typeof ping, 'function');
      installStubs('{"models":[]}');
      try {
        const denied = await ping({}, 'probe-ext', 'http://203.0.113.10:11434');
        assert.strictEqual(denied.ok, false);
        assert.strictEqual(denied.errorCode, 'LOCAL_ENDPOINT_NOT_PRIVATE');
        assert.strictEqual(calls.length, 0, JSON.stringify(calls));
        const allowed = await ping({}, 'probe-local', 'http://127.0.0.1:11434');
        assert.strictEqual(allowed.ok, true, JSON.stringify(allowed));
      } finally { removeStubs(); }
    });

    await test('⑦ 主分析链：入口与发送函数内两处校验（源码锁定）', async () => {
      const src = fs.readFileSync(path.join(root, 'src', 'services', 'external-model-call-service.ts'), 'utf8');
      const guarded = src.slice(src.indexOf('async function executeGuardedOutboundAttempt'), src.indexOf('async function executeGuardedOutboundAttempt') + 800);
      assert.ok(/if \(isLocalProvider\) \{[\s\S]*?checkLocalEndpoint\(args\[0\]\)[\s\S]*?throw/.test(guarded), '发送函数内必须对本地路径校验目的地');
      const entry = src.indexOf("action_code: 'LOCAL_ENDPOINT_REJECTED'");
      const firstSend = src.indexOf('await executeGuardedOutboundAttempt(');
      assert.ok(entry > 0 && entry < firstSend, '入口校验必须在第一次发送之前');
      assert.ok(/if \(isLocalProvider\) \{\s*const endpointVerdict = checkLocalEndpoint\(this\.config\.endpoint_url\);/.test(src), '入口按绑定后的实际端点校验');
    });

    await test('⑧ 该放行的仍放行：本地端点在本机 → DPO / 抽取各恰好一次、发往本机', async () => {
      disableAllLocal();
      modelConfigService.saveProvider({ id: 'rv1_good_local', name: '本机', provider_type: 'local', vendor: 'ollama',
        endpoint_url: LOCAL_URL, model_name: 'qwen2.5:14b', enabled: true });
      installStubs(JUDGE_REPLY);
      try {
        await dpoJudgeService.judgeAndStore(judgeInput, 'tester');
        assert.strictEqual(calls.length, 1, JSON.stringify(calls));
        assert.strictEqual(calls[0].host, '127.0.0.1');
      } finally { removeStubs(); }
      installStubs(EXTRACT_REPLY);
      try {
        const result = await extractFromText({ text: extractText, taskId: 1, allowCloud: false });
        assert.strictEqual(result.source, 'local');
        assert.strictEqual(calls.length, 1, JSON.stringify(calls));
        assert.strictEqual(calls[0].host, '127.0.0.1');
      } finally { removeStubs(); }
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    removeStubs();
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`[V68-RV1-LOCAL-ENDPOINT] ${total - failed}/${total} 通过`);
    process.exit(failed ? 1 : 0);
  }
});
