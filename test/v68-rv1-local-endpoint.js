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

    await test('Q136/Q138 仅以当前任务、原文和登记单位生成本地识别证据，预览零请求零写值', async () => {
      const db = database.getDatabase();
      const { matchOcrBlocks } = require(path.join(root, 'dist', 'services', 'ocr-match-service'));
      const { buildLocalTextRecognitionPreview } = require(path.join(root, 'dist', 'services', 'llm-extract-service'));
      const proc = db.prepare("INSERT INTO process_defs (process_code, process_name, is_builtin) VALUES (?,?,0)");
      proc.run('rv1_rec_a', '合成工艺 A'); proc.run('rv1_rec_b', '合成工艺 B');
      const task = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code) VALUES (?,?,'review_diagnosis','draft','合成测试','本地预览',?)");
      const a = Number(task.run('RV1-REC-A', '合成任务 A', 'rv1_rec_a').lastInsertRowid);
      const b = Number(task.run('RV1-REC-B', '合成任务 B', 'rv1_rec_b').lastInsertRowid);
      const dict = db.prepare("INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,process_code,aliases_json) VALUES (?,?,?,?,?,?)");
      dict.run('rv1_in', '入口温度', '℃', 'temperature', 'rv1_rec_a', '["入口测温"]');
      dict.run('rv1_dup1', '双份温度', '℃', 'temperature', 'rv1_rec_a', null);
      dict.run('rv1_dup2', '双份温度', '℃', 'temperature', 'rv1_rec_a', null);
      dict.run('rv1_other', '出口温度', '℃', 'temperature', 'rv1_rec_b', null);
      dict.run('rv1_nil', '未登记测点', 'unregistered', 'temperature', 'rv1_rec_a', null);
      const product = db.prepare('INSERT INTO task_product_result_values(task_id,field_code,field_name,unit) VALUES (?,?,?,?)');
      const target = Number(product.run(a, 'rv1_in', '入口温度', '℃').lastInsertRowid);
      product.run(a, 'rv1_dup1', '双份温度', '℃');
      product.run(a, 'rv1_dup2', '双份温度', '℃');
      product.run(a, 'rv1_nil', '未登记测点', 'unregistered');
      product.run(b, 'rv1_other', '出口温度', '℃');
      const nodes = db.prepare("INSERT INTO cp_graph_nodes (node_id,node_type,display_name,process_code,is_active) VALUES (?,'sink',?,?,1)");
      nodes.run('rv1_node_a', 'T-101', 'rv1_rec_a'); nodes.run('rv1_node_b', 'T-108', 'rv1_rec_b');
      nodes.run('rv1_pump', '泵1', 'rv1_rec_a'); nodes.run('rv1_pump10', '泵10', 'rv1_rec_a');
      const raw = (text, confidence = 0.96) => ({ text, confidence, box: [] });
      installStubs('{}');
      try {
        const one = matchOcrBlocks([raw('入口测温：0 ℃')], a)[0];
        assert.strictEqual(one.value, 0);
        assert.strictEqual(one.block_reason, null);
        assert.deepStrictEqual(one.target, { kind:'product', row_id:target, field_code:'rv1_in', field_name:'入口温度', unit:'℃' });
        const invalid = [
          ['出口温度：9 ℃', 'NO_FIELD'], ['入口温度：36 kPa', 'UNIT_MISMATCH'], ['入口温度：36', 'MISSING_UNIT'],
          ['入口温度：1,5 ℃', 'UNRECOGNIZED_READING'], ['双份温度：24 ℃', 'AMBIGUOUS_FIELD'],
          ['未登记测点：37 unregistered', 'UNVERIFIED_UNIT'],
          ['入口温度：1e-999 ℃', 'UNRECOGNIZED_READING'], ['入口温度：36 C', 'UNIT_MISMATCH'],
        ];
        for (const [source, reason] of invalid) assert.strictEqual(matchOcrBlocks([raw(source)],a)[0].block_reason,reason,source);
        assert.strictEqual(matchOcrBlocks([raw('入口温度：36 ℃',0.71)],a)[0].block_reason, 'LOW_OCR_CONFIDENCE');
        assert.ok(matchOcrBlocks([raw('入口温度：36 ℃'),raw('入口温度：41 ℃')],a).every(row => row.block_reason === 'CONFLICTING_READINGS'));

        const many = Array.from({length: 1000}, () => raw('入口温度：37 ℃'));
        many.push(raw('入口温度：45 ℃'));
        assert.throws(() => matchOcrBlocks(many, a), /OCR_PREVIEW_TOO_LARGE/);
        const value = (name, value, unit) => ({ field_name: name, value, unit });
        const event = (name, time) => ({ event_type:'other', started_at:time, description:'合成切换', affected_node_names:[name] });
        const realText = ['入口测温：37 ℃','2026-02-03 04:05:06 T-101 合成切换'].join('\n');
        const fakeReply = JSON.stringify({values:[value('入口测温',37,'℃'),value('入口测温',45,'℃')],
          events:[event('T-101','2026-02-03T04:05:06'),event('T-108','2026-02-03T04:05:06'),event('T-101','2026-02-03T07:05:06')]});
        const receipt = buildLocalTextRecognitionPreview(fakeReply, realText, a);
        assert.strictEqual(receipt.parse_ok, true);
        assert.strictEqual(receipt.values[0].evidence.target.row_id, target);
        assert.strictEqual(receipt.values[0].evidence.source_text, '入口测温：37 ℃');
        assert.strictEqual(receipt.values[1].evidence.block_reason, 'NO_SOURCE_EVIDENCE');
        assert.deepStrictEqual(receipt.events.map(row=>row.can_apply), [true,false,false]);
        for (const lines of ['2026-02-03 04:05:06 T-101\n合成切换', '2026-02-03 04:05:06 T-1019 合成切换',
          '2026-02-03 04:05:06 T-101 合成切换\n2026-02-03 04:05:06 T-101 合成切换']) {
          assert.strictEqual(buildLocalTextRecognitionPreview(fakeReply,lines,a).events[0].can_apply, false);
        }
        // Same dictionary, same task and timestamp: substring evidence is not enough.
        const identify = (text, patch = {}) => buildLocalTextRecognitionPreview(JSON.stringify({events:[{
          event_type:'other', started_at:'2026-02-03T04:05:06', description:'停机',
          affected_node_names:['泵1'], ...patch,
        }]}), '2026-02-03 04:05:06 ' + text, a).events[0];
        for (const text of ['泵10 停机','循环泵1 停机','泵1号 停机','泵1 未停机','泵1 未 停机',
          '泵1 停机中','泵1 未停机；泵2 停机','泵1 停机 泵2 复机','泵1 停机？','泵1 停机 停机']) {
          assert.strictEqual(identify(text).can_apply,false,text);
          assert.strictEqual(identify(text).source_line,null,text);
        }
        const explicit=identify('泵1，停机。');
        assert.strictEqual(explicit.can_apply,true);
        assert.strictEqual(explicit.source_line,'2026-02-03 04:05:06 泵1，停机。');
        assert.strictEqual(explicit.node_matches[0].match.node_id,'rv1_pump');
        assert.strictEqual(identify('泵10 停机',{affected_node_names:['泵10']}).can_apply,true);
        assert.strictEqual(identify('泵1、泵10 停机',{affected_node_names:['泵10','泵1']}).can_apply,true);
        assert.strictEqual(identify('泵1 停机 2026-02-03 04:06:00',{ended_at:'2026-02-03T04:06:00'}).can_apply,true);
        assert.strictEqual(identify('泵1 停机 2026-02-03 04:04:00',{ended_at:'2026-02-03T04:04:00'}).can_apply,false);
        assert.strictEqual(identify('泵1 临时 停机',{description:'临时 停机'}).can_apply,true);
        assert.strictEqual(identify('T-101 停机',{affected_node_names:['T-101']}).can_apply,true);
        assert.strictEqual(identify('T-1010 停机',{affected_node_names:['T-101']}).can_apply,false);
        assert.strictEqual(identify('泵1 停机',{affected_node_names:['泵1','泵1']}).can_apply,false);
        const withOmittedConflict = buildLocalTextRecognitionPreview(fakeReply, realText + '\n入口温度：39 ℃', a);
        assert.strictEqual(withOmittedConflict.values[0].evidence.block_reason, 'CONFLICTING_READINGS');
        assert.strictEqual(db.prepare('SELECT current_value_number FROM task_product_result_values WHERE id=?').get(target).current_value_number, null);

        // 真 IPC 注册、普通文件选择流程；测试图片和 OCR 回包均由夹具产生，不启实际识别模型。
        const { dialog } = require('electron');
        const { mlBridgeService } = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));
        const { registerOcrHandlers } = require(path.join(root, 'dist', 'main', 'ipc', 'ocr'));
        const syntheticFile = path.join(dir,'synthetic-recognition.png');
        fs.writeFileSync(syntheticFile, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT/cAAAAASUVORK5CYII=', 'base64'));
        const originalPicker = dialog.showOpenDialog;
        const originalHandle = ipcMain.handle;
        const originalOcr = mlBridgeService.ocrExtract;
        const handles = new Map();
        const syntheticWindow = { sender: { id: 1136 } };
        let previews = 0;
        try {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [syntheticFile] });
          ipcMain.handle = (channel, handler) => handles.set(channel, handler);
          mlBridgeService.ocrExtract = async () => {
            previews++;
            return { available: true, results: [raw('入口测温：37 ℃')] };
          };
          let syntheticActor = { id: 1 };
          registerOcrHandlers({
            currentUser: () => syntheticActor,
            assertPositiveInt: (id) => { assert.ok(Number.isInteger(id) && id > 0); },
            assertEntityAccess: (entity,id,action) => assert.deepStrictEqual([entity,id,action], ['task',a,'read']),
            assertSafeFilePath: (location) => assert.strictEqual(location,syntheticFile),
            getMainWindow: () => null, sensitiveIpcLimiter: { tryRemoveTokens: () => true },
          });
          const file = await handles.get('ocr:selectImage')(syntheticWindow);
          assert.strictEqual(file.ok,true);
          const preview = await handles.get('ocr:extractFromImage')(syntheticWindow,file.data.imagePath,a);
          assert.strictEqual(preview.ok,true);
          assert.strictEqual(preview.data.candidates[0].target.row_id,target);
          assert.strictEqual(preview.data.candidates[0].value,37);
          assert.strictEqual(previews,1);
          await handles.get('ocr:selectImage')(syntheticWindow);
          mlBridgeService.ocrExtract = async () => {
            syntheticActor = { id: 2 };
            return { available: true, results: [raw('入口测温：36 ℃')] };
          };
          const stale = await handles.get('ocr:extractFromImage')(syntheticWindow,file.data.imagePath,a);
          assert.strictEqual(stale.ok, false);
          assert.strictEqual(stale.errorCode, 'UNAUTHORIZED');
          assert.strictEqual(stale.data, undefined);
          console.log('PASS Q136 exact evidence, unit, underflow, conflict, picker and switched-session rejection');
        } finally {
          mlBridgeService.ocrExtract = originalOcr;
          ipcMain.handle = originalHandle;
          dialog.showOpenDialog = originalPicker;
        }
        assert.strictEqual(calls.length, 0, '所有识别证据由合成回包同步生成，无模型/网络调用或数据库值写入');
      } finally { removeStubs(); }
    });

    await test('Q138 核对后的事件仍为手工未核实记录；保留节点、拒止过期和重复', async () => {
      const db = database.getDatabase();
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      const { registerEventHandlers } = require(path.join(root, 'dist', 'main', 'ipc', 'events'));
      const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
      const ownerId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('rv1-manual','RV1 Manual','x','operator')").run().lastInsertRowid);
      const taskId = db.prepare("SELECT id FROM analysis_tasks WHERE task_code='RV1-REC-A'").get().id;
      db.prepare('UPDATE analysis_tasks SET creator_user_id=? WHERE id=?').run(ownerId, taskId);
      const old = ipcMain.handle;
      const handles = new Map();
      context.setCurrentUser({ id: ownerId, username:'rv1-manual', display_name:'RV1 Manual', role:'operator' });
      try {
        ipcMain.handle = (channel, handler) => handles.set(channel, handler);
        registerEventHandlers(context.createIpcContext());
        const token = capabilityManager.issue('event.edit', ownerId);
        const input = {
          task_id:taskId, process_code:'rv1_rec_a', event_type:'other',
          started_at:'2026-02-03T04:05:06', ended_at:null, description:'合成切换',
          affected_node_ids_json:'["rv1_node_a"]',
          reviewed_recognition:{source_line:'2026-02-03 04:05:06 T-101 合成切换', node_names:['T-101']},
        };
        const create = (override={}) => handles.get('event:create')({}, {...input, ...override}, token);
        const count = () => db.prepare('SELECT count(*) n FROM process_events WHERE task_id=?').get(taskId).n;
        for (const tail of ['泵10 停机','泵1 未停机','泵1 未停机；泵10 停机']) {
          const reply=await create({description:'停机', affected_node_ids_json:'["rv1_pump"]',
            reviewed_recognition:{source_line:'2026-02-03 04:05:06 '+tail,node_names:['泵1']}});
          assert.strictEqual(reply.ok,false,tail);
          assert.strictEqual(reply.errorCode,'EVENT_SCOPE_CHANGED',tail);
          assert.strictEqual(count(),0);
        }
        for (const wrong of [{process_code:'rv1_rec_b'}, {affected_node_ids_json:'["rv1_node_b"]'},
          {production_batch_id:'forbidden'}, {confirmation_status:'CONFIRMED'}, {description:'无原文'}]) {
          assert.strictEqual((await create(wrong)).ok,false);
        }
        db.prepare("UPDATE cp_graph_nodes SET is_active=0 WHERE node_id='rv1_node_a'").run();
        assert.strictEqual((await create()).ok,false);
        db.prepare("UPDATE cp_graph_nodes SET is_active=1 WHERE node_id='rv1_node_a'").run();
        assert.strictEqual(count(),0);
        // Use the existing single success fixture to test the real render/submit handoff.
        const { loadRenderer } = require('./helpers/renderer-vm');
        const { buildLocalTextRecognitionPreview } = require(path.join(root,'dist','services','llm-extract-service'));
        const event = {
          event_type:input.event_type, started_at:input.started_at, description:input.description,
          affected_node_names:['T-101'],
        };
        const preview = buildLocalTextRecognitionPreview(JSON.stringify({events:[{
          ...event, description:'停机', affected_node_names:['泵1'],
        },event]}), '2026-02-03 04:05:06 泵1 未停机\n'+input.reviewed_recognition.source_line, taskId);
        assert.deepStrictEqual(preview.events.map(x=>x.can_apply),[false,true]);
        const dialog={open:true,classList:{contains:()=>false}}, editor={dataset:{}};
        const ids={editorScrollContainer:editor,globalModal:dialog,llmApplyBtn:{disabled:false},
          'llm-evt-0':{checked:true},'llm-evt-1':{checked:false}};
        let saved, attempts=0;
        const renderer=loadRenderer(['src/renderer/pages/page-task-data-editor.js'],{
          currentEditTaskId:taskId,currentPage:'page-task-data-editor',currentUserInfo:{id:ownerId},
          Boolean,requestEventEditToken:async()=>token,
          document:{addEventListener(){},getElementById:id=>ids[id]||null},
          window:{GwFeatureModules:{taskDataEditorState:{get:()=>null}},_currentEditorTaskId:taskId,
            api:{event:{create:async(body,grant)=>{
              attempts++;
              assert.strictEqual(grant,token);
              assert.deepStrictEqual(JSON.parse(JSON.stringify(body)),input);
              saved=await handles.get('event:create')({},body,grant);
              return saved;
            }}}},
        });
        renderer.call('_showLlmExtractResultModal',preview,taskId);
        assert.match(renderer.modals.at(-1).body,/id="llm-evt-0" disabled/);
        assert.strictEqual(await renderer.call('applyLlmExtractResult'),false);
        assert.strictEqual(attempts,0);
        ids['llm-evt-1'].checked=true;
        assert.strictEqual(await renderer.call('applyLlmExtractResult'),true);
        assert.strictEqual(attempts,1);
        assert.strictEqual(saved.ok,true,JSON.stringify(saved));
        assert.ok(saved.data.event_id > 0);
        assert.strictEqual(saved.data.affected_node_ids_json, input.affected_node_ids_json);
        assert.strictEqual(saved.data.task_id,taskId);
        assert.strictEqual(saved.data.process_code,input.process_code);
        assert.strictEqual(saved.data.production_batch_id,null);
        assert.strictEqual(saved.data.source,'manual');
        assert.strictEqual(saved.data.confirmation_status,'UNCONFIRMED');
        assert.strictEqual((await create()).errorCode,'EVENT_ALREADY_RECORDED');
        db.prepare('UPDATE analysis_tasks SET is_archived=1 WHERE id=?').run(taskId);
        const frozen = await create({started_at:'2026-02-03T04:05:07', reviewed_recognition:{
          source_line:'2026-02-03 04:05:07 T-101 合成切换', node_names:['T-101'],
        }});
        assert.strictEqual(frozen.errorCode,'EVENT_NOT_RECORDED');
        assert.strictEqual(count(),1);
        console.log('PASS Q138 real registered event handler, authorized node retained, stale, duplicate and frozen rejected');
      } finally {
        ipcMain.handle = old;
        context.setCurrentUser(null);
      }
    });

    await test('Q137 未评估单列，数字换位不移动小数点', async () => {
      const db = database.getDatabase();
      const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
      const task = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary) VALUES (?,?,'review_diagnosis','draft','合成测试','历史检查')");
      const addObserved = db.prepare("INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number,unit) VALUES (?,?,?,?,'kg/h')");
      for (let i=0; i<24; i++) {
        const taskId = Number(task.run('RV1-Q137-'+i,'Q137 纯合成样本').lastInsertRowid);
        addObserved.run(taskId,'rv1_stat_small','历史样本 A',1.22 + (i % 7) * 0.01);
        addObserved.run(taskId,'rv1_stat_swap','历史样本 B',34 + (i % 7));
        addObserved.run(taskId,'rv1_stat_no_mad','历史样本 C',9);
      }
      assert.deepStrictEqual(processRepository.valueSanityCheck('rv1_stat_empty',7), {level:'not_evaluated',reason:'INSUFFICIENT_HISTORY',detail:null});
      assert.deepStrictEqual(processRepository.valueSanityCheck('rv1_stat_no_mad',7), {level:'not_evaluated',reason:'DEGENERATE_HISTORY',detail:null});
      assert.strictEqual(processRepository.valueSanityCheck('rv1_stat_small',12.5).level, 'rare', '不能把小数点换到相邻位');
      const genuine = processRepository.valueSanityCheck('rv1_stat_swap',73);
      assert.strictEqual(genuine.level,'suspect_transposition');
      assert.strictEqual(genuine.detail.candidate,37);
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
