'use strict';

/**
 * V6.8 H12：侧车其余推断端点（/drift_status、/reverse_infer*、/suggest_sampling、/discover_correlations、
 * /model_card_evidence）按版本加载——真实侧车（本机 ML venv）+ 真实 bridge（生产模式）。
 *
 * 夹具说明（门的诚实边界）：侧车是真的（本门自己起、临时 ML_MODEL_DIR、随机端口、结束即杀），训练 / 版本目录 /
 * 信任清单 / 各端点按版本出结果全部走真实 Python 代码；bridge 的生产模式切换走真实 runtime-mode-service。
 * 唯一替身是 `resolveActiveQualifiedModel`（上岗模型的注册 / 治理链路由 H10 门覆盖，本门不重复搭编排器夹具），
 * 它在本门里直接指向「当前上岗版本」。
 *
 *   ① 训练候选之后，生产模式经 bridge 调各端点：请求上岗版本、回报版本核对通过、结果与候选之前逐值一致
 *   ② 指定候选版本（直连侧车）得到候选结果：除主动采样外与「最近一次训练」入口一致、不同于上岗版本
 *   ③ 版本不存在（上岗版本目录被挪走）/ 加载并缓存之后才篡改 → bridge 各方法 MlLoadedModelMismatch，不带任何结果，不回退
 *   ④ 旧侧车（忽略版本参数、不回报 served_training_run_id）→ bridge 拒用，不把别的版本的结果当上岗版本的
 *   ⑤ 开发模式主动采样须明确指定版本，其他端点不带版本、不预检；其他端点直连不带版本取最近一次训练；轮询 status / cancel 带版本但不预检
 *   ⑦ 生产模式没有上岗模型 → 各调用面 fail-closed 拒用（与 /predict 同口径）
 */
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// H12 正例使用同一任务的明确实测与编译结果；只探索，不假设 EI 的业务方向。
function samplingFixture(compiler, processCode, current, bounds) {
  const task_id = 1201;
  const measured = Object.keys(bounds);
  const set = compiler.compile({
    process_code: processCode, task_id, operation: 'GPBO', current_values: current,
    fields: measured.map(field_code => ({
      field_code, process_code: processCode, field_category: 'process', quantity_kind: 'DIMENSIONLESS',
      variable_role: 'MV', constraint_type: 'hard',
      safe_range_min: bounds[field_code][0], safe_range_max: bounds[field_code][1],
    })),
  });
  const opt = compiler.toOptimizerPayload(set);
  assert.strictEqual(opt.constraint_status, 'READY');
  assert.deepStrictEqual(opt.constraint_failures, []);
  assert.deepStrictEqual(opt.mv_whitelist, measured);
  assert.deepStrictEqual(opt.bounds, bounds);
  assert.deepStrictEqual(opt.current_values, current);
  assert.deepStrictEqual(opt.mechanism_constraints, []);
  const request = { process_code: processCode, task_id, acquisition: 'explore', top_k: 5, target: 'y', measured, uncertainty: {} };
  const wire = { process_code: processCode, task_id, acquisition: request.acquisition, top_k: request.top_k,
    target: request.target, uncertainty: request.uncertainty };
  return { request, set, wire: {
    ...wire, bounds: opt.bounds, limits: Object.fromEntries(opt.limits.map(x => [x.field_code, [x.min, x.max]])),
    max_step_change: opt.max_step_change, mechanism_constraints: opt.mechanism_constraints,
    current_values: opt.current_values, mv_whitelist: opt.mv_whitelist,
    constraint_set_sha256: opt.constraint_set_sha256, constraint_status: opt.constraint_status, constraint_failures: opt.constraint_failures,
  } };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h12-'));
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  let sidecar = null;
  try {
    const port = await freePort();
    const python = process.env.COGNIG_TEST_ML_PYTHON ? path.resolve(process.env.COGNIG_TEST_ML_PYTHON) : path.join(root, 'ml', '.venv', 'Scripts', 'python.exe');
    assert.ok(fs.existsSync(python), '本机 ML venv 不存在：' + python);
    const sidecarLog = fs.openSync(path.join(dir, 'sidecar.log'), 'w');
    sidecar = spawn(python, [path.join(root, 'ml', 'server.py')], {
      cwd: path.join(root, 'ml'),
      env: { ...process.env, ML_PORT: String(port), ML_MODEL_DIR: modelsDir, ML_AUTH_TOKEN: '', ML_PARENT_PID: '', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      stdio: ['ignore', sidecarLog, sidecarLog], windowsHide: true,
    });
    const base = `http://127.0.0.1:${port}`;
    const sc = async (route, payload) => {
      const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), signal: AbortSignal.timeout(180000) });
      const body = await response.json().catch(() => ({}));
      return { status: response.status, body };
    };
    for (let i = 0; ; i++) {
      try { const r = await fetch(base + '/health', { signal: AbortSignal.timeout(2000) }); if (r.ok) break; } catch { /* 等待侧车起来 */ }
      if (sidecar.exitCode !== null) throw new Error('侧车提前退出，日志：' + fs.readFileSync(path.join(dir, 'sidecar.log'), 'utf8').slice(-2000));
      if (i > 240) throw new Error('侧车 60 秒内未就绪');
      await sleep(250);
    }

    process.env.NODE_ENV = 'test';
    process.env.COGNIPLANT_TEST_ML_SERVICE_URL = base;
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'h12.db'));
    const db = database.getDatabase();
    const bridgeModule = require(dist('services', 'ml-bridge-service'));
    const bridge = bridgeModule.mlBridgeService;
    const runtime = require(dist('services', 'runtime-mode-service'));
    const eligibility = require(dist('services', 'ml-model-eligibility'));
    const capabilities = require(dist('main', 'ipc-capabilities'));
    delete process.env.NODE_ENV;
    delete process.env.COGNIPLANT_TEST_ML_SERVICE_URL;
    capabilities.bindSecurityProfileResolver(() => 'single_user');
    db.prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','single_user')").run();
    runtime.switchMode('PRODUCTION', { name: 'H12 门' });

    const PC = 'h12_gate';
    const LABEL = 'y';
    const CTX = { raw_material: { x1: 4.2, x2: 6.1 } };
    const BOUNDS = { x1: [1, 6], x2: [3, 8] };
    const sampling = samplingFixture(require(dist('services', 'constraint-compiler-service')).constraintCompilerService,
      PC, CTX.raw_material, BOUNDS);
    const pool = (n, a, b, offset, shift) => Array.from({ length: n }, (_, i) => {
      const x1 = 1.0 + shift + (i % 17) * 0.37; const x2 = 3.0 + shift + (i % 11) * 0.51;
      return { x1, x2, [LABEL]: a * x1 + b * x2 + offset + (i % 5) * 0.01 };
    });
    const trainReal = async (runId, { n, a, b, offset = 0, shift = 0 }) => {
      // 两个版本共用同一份合成配置。配置代次与训练版本是独立的身份。
      const config_revision = 1;
      const schema = await sc('/set_schema', { process_code: PC, config_revision, feature_cols: ['x1', 'x2'], label_cols: [LABEL], model_type: 'xgboost', hyperparam_search: false });
      assert.strictEqual(schema.status, 200, JSON.stringify(schema));
      assert.ok(schema.body.ok && schema.body.config_revision === config_revision && schema.body.process_code === PC);
      const added = await sc('/train', { process_code: PC, config_revision, samples: pool(n, a, b, offset, shift), training_run_id: runId, replace_pool: true });
      assert.ok(added.status === 200 && added.body.ok, JSON.stringify(added));
      assert.strictEqual(added.body.config_revision, config_revision);
      for (;;) {
        const st = await sc('/train_status', { process_code: PC });
        if (st.body.status !== 'training') { assert.notStrictEqual(String(st.body.status).toLowerCase(), 'failed', JSON.stringify(st.body)); break; }
        await sleep(300);
      }
      await sleep(1500);   // 侧车先置完成、后落数据池并重签清单（既有行为）：留出写盘时间，避免下一次训练撞上
    };

    // 上岗版本由门控制（替身：上岗模型的注册 / 治理链路由 H10 门覆盖）
    let active = null;
    eligibility.resolveActiveQualifiedModel = () => active
      ? { eligible: true, reasonCode: 'OK', model: { training_run_id: active } }
      : { eligible: false, reasonCode: 'NO_ACTIVE_MODEL' };

    const spyOn = () => {
      const calls = []; const original = bridge.callMLService;
      bridge.callMLService = function (route, payload, ...rest) { calls.push({ route, payload }); return original.call(this, route, payload, ...rest); };
      return { calls, restore: () => { bridge.callMLService = original; } };
    };
    const withSpy = async (fn) => { const spy = spyOn(); try { return { value: await fn(), calls: spy.calls }; } finally { spy.restore(); } };

    // bridge 的六个调用面（每个返回结果，不吞错）
    const surfaces = {
      drift: () => bridge.driftStatus(CTX, PC),
      reverse: () => bridge.reverseInfer({ target_values: { [LABEL]: 10 }, feature_bounds: BOUNDS, process_code: PC }),
      sampling: () => bridge.suggestSampling(sampling.request, sampling.set),
      card: () => bridge.getModelCardEvidence(PC),
      discover: () => bridge.discoverCorrelations(LABEL, ['x1', 'x2'], PC),
    };
    const routeOf = { drift: '/drift_status', reverse: '/reverse_infer', sampling: '/suggest_sampling', card: '/model_card_evidence', discover: '/discover_correlations' };
    const runSurfaces = async (names = Object.keys(surfaces)) => {
      const out = {};
      for (const n of names) out[n] = await surfaces[n]();
      return out;
    };
    const attempt = async (fn) => { try { return { value: await fn(), error: null }; } catch (e) { return { value: null, error: e }; } };
    const strip = (o) => { const c = { ...o }; delete c.served_training_run_id; return c; };

    // ══ 训练上岗版本 V1，记录基线 ═══════════════════════════════════════════════
    const V1 = 'run-h12-v1'; const V2 = 'run-h12-v2';
    await trainReal(V1, { n: 120, a: 2, b: 1 });
    active = V1;
    let baseline;
    await test('基线：生产模式经 bridge 调各端点，请求上岗版本 V1 并通过版本核对；重型端点先预检版本能否加载', async () => {
      const { value, calls } = await withSpy(() => runSurfaces());
      baseline = value;
      for (const [n, route] of Object.entries(routeOf)) {
        const call = calls.find(c => c.route === route);
        assert.ok(call, route + ' 必须被调用');
        assert.strictEqual(call.payload.training_run_id, V1, route + ' 必须带上岗版本');
        assert.strictEqual(baseline[n].served_training_run_id, V1, route + ' 回报版本');
      }
      assert.ok(calls.some(c => c.route === '/model_version_status' && c.payload.training_run_id === V1), '预检版本能否加载');
      assert.strictEqual(baseline.reverse.ok, true, JSON.stringify(baseline.reverse));
      assert.ok(baseline.sampling.ok && baseline.sampling.suggestions.length > 0);
      assert.strictEqual(baseline.card.available, true);
    });

    await test('指定上岗版本也不能把历史裸请求当成有任务证据的采样', async () => {
      const raw = await sc('/suggest_sampling', { process_code: PC, training_run_id: V1, bounds: BOUNDS,
        limits: { x1: [0, 20], x2: [0, 20] }, target: LABEL });
      assert.strictEqual(raw.status, 200);
      assert.strictEqual(raw.body.ok, false);
      assert.strictEqual(raw.body.code, 'CONSTRAINT_IDENTITY_MISSING');
      assert.ok(!raw.body.suggestions?.length);
    });

    // ══ 训练候选 V2（特征分布与关系都不同）：「最近一次训练」入口变成 V2 ═══════════════════
    await trainReal(V2, { n: 260, a: -3, b: 4, offset: 50, shift: 2 });
    const direct = (route, run, extra = {}) => sc(route, { process_code: PC, ...(run !== undefined ? { training_run_id: run } : {}), ...extra });
    const directBodies = {
      drift: ['/drift_status', { context: CTX }],
      reverse: ['/reverse_infer', { target_values: { [LABEL]: 10 }, feature_bounds: BOUNDS }],
      sampling: ['/suggest_sampling', sampling.wire],
      card: ['/model_card_evidence', {}],
    };

    await test('① 训练候选之后，生产模式经 bridge 调各端点：仍按上岗版本 V1，整份回应与候选之前逐值一致（机理发现拟合工艺数据池，仅校验版本，见下条）', async () => {
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(modelsDir, PC, 'model_meta.json'), 'utf8')).training_run_id, V2, '前提：最近一次训练已是候选');
      const after = await runSurfaces(['drift', 'reverse', 'sampling', 'card']);
      for (const n of Object.keys(after)) assert.deepStrictEqual(after[n], baseline[n], n + ' 必须与候选之前逐值一致');
    });

    await test('② 指定候选版本（直连）得到候选结果：除主动采样外与「最近一次训练」入口一致，且不同于上岗版本', async () => {
      for (const [n, [route, extra]] of Object.entries(directBodies)) {
        const cand = await direct(route, V2, extra); const legacy = await direct(route, undefined, extra); const nullRun = await direct(route, null, extra);
        assert.strictEqual(cand.status, 200, route); assert.strictEqual(cand.body.served_training_run_id, V2);
        if (n === 'sampling') {
          assert.ok(cand.body.ok && cand.body.suggestions?.length);
          for (const refusal of [legacy, nullRun]) {
            assert.strictEqual(refusal.status, 200);
            assert.strictEqual(refusal.body.ok, false);
            assert.strictEqual(refusal.body.code, 'MODEL_VERSION_UNAVAILABLE');
            assert.match(refusal.body.error, /版本/);
            assert.ok(!('suggestions' in refusal.body) && !('served_training_run_id' in refusal.body));
          }
        } else {
          assert.strictEqual(legacy.body.served_training_run_id, V2, route + ' 旧调用取最近一次训练');
          assert.deepStrictEqual(strip(cand.body), strip(legacy.body), route + ' 候选版本 = 最近一次训练');
          assert.deepStrictEqual(strip(nullRun.body), strip(legacy.body), route + ' null 等同没给');
        }
        assert.notDeepStrictEqual(strip(cand.body), strip(baseline[n]), route + ' 候选结果必须不同于上岗版本');
      }
    });

    await test('①b 机理发现：生产模式带上岗版本（先预检），拟合数据仍是工艺数据池——结果与不带版本的直连一致，只多回报服务版本', async () => {
      const viaBridge = await surfaces.discover();
      const legacy = await direct('/discover_correlations', undefined, { target: LABEL, inputs: ['x1', 'x2'] });
      assert.strictEqual(viaBridge.served_training_run_id, V1);
      assert.strictEqual(legacy.body.served_training_run_id, V2);
      assert.deepStrictEqual(strip(viaBridge), strip(legacy.body));
    });

    await test('⑤ 开发模式主动采样须明确指定版本，其他端点不带版本、不预检', async () => {
      runtime.switchMode('DEVELOPMENT', { name: 'H12 门' });
      try {
        const others = Object.keys(surfaces).filter(n => n !== 'sampling');
        const { value, calls } = await withSpy(async () => {
          for (const fields of [{}, { training_run_id: null }]) {
            const denied = await attempt(() => bridge.suggestSampling({ ...sampling.request, ...fields }, sampling.set));
            assert.ok(denied.error && bridgeModule.isMlLoadedModelMismatch(denied.error));
            assert.strictEqual(denied.value, null);
          }
          return runSurfaces(others);
        });
        assert.ok(!calls.some(c => c.route === routeOf.sampling), '未选版本不得发出采样请求');
        for (const route of others.map(n => routeOf[n])) {
          const call = calls.find(c => c.route === route);
          assert.ok(call && !('training_run_id' in call.payload), route + ' 开发模式不带版本：' + JSON.stringify(call));
        }
        assert.ok(!calls.some(c => c.route === '/model_version_status'), '开发模式不预检');
        assert.strictEqual(value.drift.served_training_run_id, V2, '开发模式取最近一次训练');
        const explicit = await withSpy(() => bridge.suggestSampling({ ...sampling.request, training_run_id: V1 }, sampling.set));
        assert.ok(explicit.calls.some(c => c.route === '/model_version_status' && c.payload.training_run_id === V1));
        assert.ok(explicit.calls.some(c => c.route === routeOf.sampling && c.payload.training_run_id === V1));
        assert.deepStrictEqual(explicit.value, baseline.sampling, '显式选 V1 不得取最近的 V2');
      } finally { runtime.switchMode('PRODUCTION', { name: 'H12 门' }); }
    });

    await test('⑦ 生产模式没有上岗模型 → 各调用面 fail-closed 拒用（与 /predict 同口径），且根本不打到侧车；开发模式不受影响', async () => {
      const saved = active; active = null;
      try {
        const spy = spyOn();
        try {
          for (const n of Object.keys(surfaces)) {
            const r = await attempt(surfaces[n]);
            assert.ok(r.error && bridgeModule.isMlLoadedModelMismatch(r.error), n + ' 必须拒用：' + (r.error && r.error.message));
            assert.strictEqual(r.value, null, n + ' 不得带结果');
          }
          for (const [n, fn] of Object.entries({ submit: () => bridge.reverseInferSubmit({ target_values: { [LABEL]: 10 }, feature_bounds: BOUNDS, process_code: PC }), status: () => bridge.reverseInferStatus(PC), cancel: () => bridge.reverseInferCancel(PC) })) {
            const r = await attempt(fn);
            assert.ok(r.error && bridgeModule.isMlLoadedModelMismatch(r.error), n + ' 必须拒用');
          }
          assert.strictEqual(spy.calls.length, 0, '拒用发生在请求侧车之前：' + JSON.stringify(spy.calls.map(c => c.route)));
        } finally { spy.restore(); }
        runtime.switchMode('DEVELOPMENT', { name: 'H12 门' });
        try {
          const dev = await surfaces.drift();
          assert.strictEqual(dev.ok, true, '开发模式无上岗模型照常取最近一次训练');
        } finally { runtime.switchMode('PRODUCTION', { name: 'H12 门' }); }
      } finally { active = saved; }
    });

    await test('⑤b 反算异步链：submit 带上岗版本并预检；status / cancel 带上岗版本但不预检（每秒轮询不加额外往返）；状态随版本', async () => {
      const { value: sub, calls } = await withSpy(() => bridge.reverseInferSubmit({ target_values: { [LABEL]: 10 }, feature_bounds: BOUNDS, process_code: PC }));
      assert.ok(sub.ok && sub.job_id, JSON.stringify(sub));
      assert.strictEqual(calls.find(c => c.route === '/reverse_infer_submit').payload.training_run_id, V1);
      assert.ok(calls.some(c => c.route === '/model_version_status'), 'submit 预检');
      let status; let statusCalls = [];
      for (let i = 0; i < 300; i++) {
        const r = await withSpy(() => bridge.reverseInferStatus(PC)); status = r.value; statusCalls = r.calls;
        if (['done', 'failed', 'cancelled'].includes(status.status)) break;
        await sleep(200);
      }
      assert.strictEqual(status.status, 'done', JSON.stringify(status));
      assert.strictEqual(status.job_id, sub.job_id);
      assert.strictEqual(statusCalls.find(c => c.route === '/reverse_infer_status').payload.training_run_id, V1);
      assert.ok(!statusCalls.some(c => c.route === '/model_version_status'), '轮询不预检');
      const cancel = await withSpy(() => bridge.reverseInferCancel(PC));
      assert.strictEqual(cancel.calls.find(c => c.route === '/reverse_infer_cancel').payload.training_run_id, V1);
      assert.ok(!cancel.calls.some(c => c.route === '/model_version_status'));
      const unversioned = await direct('/reverse_infer_status', undefined);
      assert.strictEqual(unversioned.body.status, 'idle', '不带版本的轮询看不到上岗版本的任务');
    });

    await test('④ 旧侧车（忽略版本参数、不回报 served_training_run_id）：bridge 各方法拒用，不把别的版本的结果当上岗版本的', async () => {
      const original = bridge.callMLService;
      bridge.callMLService = async function (route, payload, ...rest) {
        if (route === '/model_version_status') return original.call(this, route, payload, ...rest);
        const stripped = { ...payload }; delete stripped.training_run_id;   // 旧侧车不认版本参数
        const out = await original.call(this, route, stripped, ...rest);
        if (out && typeof out === 'object') delete out.served_training_run_id;
        return out;
      };
      try {
        for (const n of Object.keys(surfaces)) {
          const r = await attempt(surfaces[n]);
          assert.ok(r.error && bridgeModule.isMlLoadedModelMismatch(r.error), n + ' 必须拒用：' + (r.error && r.error.message));
          assert.ok(/未声明/.test(r.error.message), '原因要说清侧车没回报版本：' + r.error.message);
          assert.strictEqual(r.value, null);
        }
        for (const [n, fn] of Object.entries({ submit: () => bridge.reverseInferSubmit({ target_values: { [LABEL]: 10 }, feature_bounds: BOUNDS, process_code: PC }), status: () => bridge.reverseInferStatus(PC), cancel: () => bridge.reverseInferCancel(PC) })) {
          const r = await attempt(fn);
          assert.ok(r.error && bridgeModule.isMlLoadedModelMismatch(r.error), n + ' 必须拒用');
        }
      } finally { bridge.callMLService = original; }
    });

    await test('③a 上岗版本目录不存在（被挪走）→ bridge 各方法 MlLoadedModelMismatch，不带任何结果、不回退到最近一次训练；还原后恢复', async () => {
      const v1Dir = path.join(modelsDir, PC, 'versions', V1); const moved = path.join(dir, 'v1-moved-away');
      fs.renameSync(v1Dir, moved);
      try {
        for (const n of Object.keys(surfaces)) {
          const r = await attempt(surfaces[n]);
          assert.ok(r.error && bridgeModule.isMlLoadedModelMismatch(r.error), n + ' 必须拒用：' + (r.error && r.error.message));
          assert.strictEqual(r.value, null, n + ' 不得带结果');
        }
        for (const [n, fn] of Object.entries({ submit: () => bridge.reverseInferSubmit({ target_values: { [LABEL]: 10 }, feature_bounds: BOUNDS, process_code: PC }), status: () => bridge.reverseInferStatus(PC), cancel: () => bridge.reverseInferCancel(PC) })) {
          const r = await attempt(fn);
          assert.ok(r.error && bridgeModule.isMlLoadedModelMismatch(r.error), n + ' 必须拒用');
        }
        const raw = await direct('/drift_status', V1, { context: CTX });
        assert.strictEqual(raw.status, 409); assert.strictEqual(raw.body.code, 'ML_VERSION_UNAVAILABLE'); assert.strictEqual(raw.body.reason_code, 'VERSION_NOT_FOUND');
      } finally { fs.renameSync(moved, v1Dir); }
      const back = await runSurfaces(['drift', 'reverse', 'sampling', 'card']);
      for (const n of Object.keys(back)) assert.deepStrictEqual(back[n], baseline[n], n + ' 还原后与最初逐值一致');
    });

    await test('③b V1 已加载并缓存之后才篡改工件 → bridge 各方法拒用（侧车 409 VERSION_INTEGRITY_FAILED），不回退；还原后恢复', async () => {
      await runSurfaces(['drift']);   // 确保已缓存
      const target = path.join(modelsDir, PC, 'versions', V1, 'xgb_model_y.pkl');
      const original = fs.readFileSync(target);
      fs.appendFileSync(target, Buffer.from('h12-late-tamper'));
      try {
        for (const n of Object.keys(surfaces)) {
          const r = await attempt(surfaces[n]);
          assert.ok(r.error && bridgeModule.isMlLoadedModelMismatch(r.error), n + ' 必须拒用：' + (r.error && r.error.message));
          assert.strictEqual(r.value, null);
        }
        const raw = await direct('/suggest_sampling', V1, directBodies.sampling[1]);
        assert.strictEqual(raw.status, 409); assert.strictEqual(raw.body.reason_code, 'VERSION_INTEGRITY_FAILED');
        const cand = await direct('/drift_status', V2, { context: CTX });
        assert.strictEqual(cand.status, 200, '候选版本不受上岗版本被篡改影响（各版本独立信任根）');
      } finally { fs.writeFileSync(target, original); }
      const back = await runSurfaces(['drift', 'reverse', 'sampling', 'card']);
      for (const n of Object.keys(back)) assert.deepStrictEqual(back[n], baseline[n], n + ' 还原后与最初逐值一致');
    });

    await test('⑧ ml:driftStatus 的 preload 出口已按 R-C 退役（驾驶舱取数已撤，H12 复核）：preload 不再暴露，主进程 handler 与 bridge 服务仍在并走版本入口，已登记 backend-only', () => {
      assert.ok(!fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8').includes("ipcRenderer.invoke('ml:driftStatus'"), 'preload 不应再暴露 ml:driftStatus');
      assert.ok(fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml.ts'), 'utf8').includes("'ml:driftStatus'"), '主进程 handler 必须保留');
      assert.strictEqual(typeof bridge.driftStatus, 'function');
      const allow = require(path.join(root, 'scripts', 'ipc-contract-check.js')).BACKEND_ONLY_ALLOWLIST.find((e) => e.channel === 'ml:driftStatus');
      assert.ok(allow && allow.owner === 'V6.8-S5-1' && allow.reason && allow.reviewDate, '必须登记 backend-only');
    });

    console.log(`v68-h12-versioned-endpoints: ${total - failed} 通过，${failed} 失败`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  } finally {
    if (sidecar && sidecar.exitCode === null) {
      sidecar.kill();
      await sleep(800);
      if (sidecar.exitCode === null) { try { sidecar.kill('SIGKILL'); } catch { /* 已退出 */ } }
    }
    try { require(dist('main', 'database')).closeDatabase(); } catch { /* 清理阶段忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode || 0);
  }
});
