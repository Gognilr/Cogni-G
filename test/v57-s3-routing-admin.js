'use strict';

/* V5.7 S3：routing:setConfig admin + 单次 system step-up 实际 handler 测试。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s3-routing-'));
  const originalHandle = ipcMain.handle;
  let database;
  let routingRepository;
  let originalSetConfig;
  try {
    // Renderer → preload 的真实调用契约：第三参数必须贯通 capability token，
    // 不得残留旧 operatorName 形参，否则主进程会把用户名误当 token。
    const preloadSource = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const appSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
    const settingsSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-settings.js'), 'utf8');
    assert.match(
      preloadSource,
      /setConfig:\s*\(patch: unknown, capabilityToken: string\)\s*=>\s*ipcRenderer\.invoke\('routing:setConfig', patch, capabilityToken\)/,
      'preload routing:setConfig 必须把 capabilityToken 原样传给 handler',
    );
    assert.match(appSource, /withCapability\(\s*'setting\.setMultiple'[\s\S]*?routing\.setConfig\(patch, token\)/);
    assert.doesNotMatch(appSource + settingsSource, /routing\.setConfig\([^\n]*currentOperatorName/);
    // P1-4 事件委托迁移后该调用从内联 onchange 移入 gwRegisterActions 的 handler，
    // 写法由 `{interactive_provider_id:` 变为 `{ interactive_provider_id:`（多一个空格）。
    // 断言原意不变：交互模型选择仍必须走 window._saveRoutingConfig 包装（该包装贯通 capability token）。
    assert.match(settingsSource, /window\._saveRoutingConfig\(\{\s*interactive_provider_id:/);
    assert.match(settingsSource, /var saved = await window\._saveRoutingConfig\(\{ policy: mode \}, true\)/);

    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's3-routing.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const phase8 = require(path.join(root, 'dist', 'main', 'ipc', 'phase8'));
    const capabilityManager = require(path.join(root, 'dist', 'main', 'ipc-capabilities')).capabilityManager;
    routingRepository = require(path.join(root, 'dist', 'repositories', 'routing-policy-repository')).routingPolicyRepository;

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const operatorId = Number(addUser.run('s3-route-operator', 'S3 Route Operator', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s3-route-admin', 'S3 Route Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role) => ({ id, username, display_name, role });

    context.setCurrentUser(actor(operatorId, 's3-route-operator', 'S3 Route Operator', 'operator'));
    const ctx = context.createIpcContext();
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    phase8.registerPhase8Handlers(ctx);
    ipcMain.handle = originalHandle;
    const getConfig = handlers.get('routing:getConfig');
    const setConfig = handlers.get('routing:setConfig');
    assert.strictEqual(typeof getConfig, 'function');
    assert.strictEqual(typeof setConfig, 'function');

    // 先通过只读 handler 固化默认行；getConfig 不增加 admin/token 门。
    const initial = await getConfig({});
    assert.strictEqual(initial.ok, true);
    assert.strictEqual(initial.data.policy, 'cloud_only');

    let repositoryWrites = 0;
    originalSetConfig = routingRepository.setConfig;
    routingRepository.setConfig = (...args) => {
      repositoryWrites++;
      return originalSetConfig.apply(routingRepository, args);
    };
    const configRow = () => db.prepare("SELECT * FROM ai_routing_config WHERE config_key='active'").get();
    const stableConfig = () => {
      const row = { ...configRow() };
      delete row.updated_at;
      return row;
    };

    const baseline = stableConfig();
    context.setCurrentUser(null);
    const unauth = await setConfig({}, { policy: 'hybrid' }, 'not-a-token');
    assert.strictEqual(unauth.ok, false);
    assert.strictEqual(unauth.errorCode, 'UNAUTHORIZED');
    assert.strictEqual(repositoryWrites, 0);
    assert.deepStrictEqual(stableConfig(), baseline, '未登录拒绝不得修改路由配置');

    context.setCurrentUser(actor(operatorId, 's3-route-operator', 'S3 Route Operator', 'operator'));
    const operatorToken = capabilityManager.issue('setting.setMultiple', operatorId);
    const operatorDenied = await setConfig({}, { policy: 'hybrid' }, operatorToken);
    assert.strictEqual(operatorDenied.ok, false);
    assert.strictEqual(operatorDenied.errorCode, 'UNAUTHORIZED');
    assert.strictEqual(repositoryWrites, 0, 'operator 即使持有 step-up 也不得写全局路由');
    assert.deepStrictEqual(stableConfig(), baseline);

    context.setCurrentUser(actor(adminId, 's3-route-admin', 'S3 Route Admin', 'admin'));
    const badToken = await setConfig({}, { policy: 'hybrid' }, 'wrong-token');
    assert.strictEqual(badToken.ok, false);
    assert.strictEqual(badToken.errorCode, 'CAPABILITY_REQUIRED');
    assert.strictEqual(repositoryWrites, 0);
    assert.deepStrictEqual(stableConfig(), baseline);

    const expiredToken = capabilityManager.issue('setting.setMultiple', adminId);
    const realDateNow = Date.now;
    Date.now = () => realDateNow() + 31_000;
    let expired;
    try {
      expired = await setConfig({}, { policy: 'hybrid' }, expiredToken);
    } finally {
      Date.now = realDateNow;
    }
    assert.strictEqual(expired.ok, false);
    assert.strictEqual(expired.errorCode, 'CAPABILITY_EXPIRED');
    assert.strictEqual(repositoryWrites, 0);
    assert.deepStrictEqual(stableConfig(), baseline);

    const validToken = capabilityManager.issue('setting.setMultiple', adminId);
    const saved = await setConfig({}, {
      policy: 'hybrid', trust_escalation_threshold: 0.72, require_outbound_approval: true,
    }, validToken);
    assert.strictEqual(saved.ok, true);
    assert.strictEqual(saved.data.policy, 'hybrid');
    assert.strictEqual(repositoryWrites, 1);
    const persisted = configRow();
    assert.strictEqual(persisted.policy, 'hybrid');
    assert.strictEqual(persisted.trust_escalation_threshold, 0.72);
    assert.strictEqual(persisted.updated_by, 'S3 Route Admin', '操作者必须来自主进程会话');
    const routeAudits = db.prepare("SELECT * FROM audit_logs WHERE action_code='ROUTING_CONFIG_UPDATED'").all();
    assert.strictEqual(routeAudits.length, 1);
    assert.strictEqual(routeAudits[0].operator_name, 'S3 Route Admin');

    // setting.setMultiple 是 single-use；同一 token 不得重放。
    const replay = await setConfig({}, { policy: 'local_only' }, validToken);
    assert.strictEqual(replay.ok, false);
    assert.strictEqual(replay.errorCode, 'CAPABILITY_REQUIRED');
    assert.strictEqual(repositoryWrites, 1);
    assert.strictEqual(configRow().policy, 'hybrid');

    // operator 仍可读取全局路由并继续普通分析，只失去全局配置写权限。
    context.setCurrentUser(actor(operatorId, 's3-route-operator', 'S3 Route Operator', 'operator'));
    const operatorRead = await getConfig({});
    assert.strictEqual(operatorRead.ok, true);
    assert.strictEqual(operatorRead.data.policy, 'hybrid');

    console.log('V5.7 S3 routing admin regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    if (routingRepository && originalSetConfig) routingRepository.setConfig = originalSetConfig;
    try {
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      context.setCurrentUser(null);
    } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
