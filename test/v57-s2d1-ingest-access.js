'use strict';

/* V5.7 S2-D1：化验导入、LLM 抽取、SOP、MOC 实际 handler 权限顺序测试。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function expectEntityError(invoke, code, label) {
  await assert.rejects(
    Promise.resolve().then(invoke),
    error => Boolean(error && error.errorCode === code),
    `${label} 应抛出 ${code}`,
  );
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2d1-ingest-'));
  const originalHandle = ipcMain.handle;
  const restores = [];
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2d1-ingest.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const labIpc = require(path.join(root, 'dist', 'main', 'ipc', 'lab-report'));
    const llmIpc = require(path.join(root, 'dist', 'main', 'ipc', 'llm-extract'));
    const sopIpc = require(path.join(root, 'dist', 'main', 'ipc', 'sop'));
    const mocIpc = require(path.join(root, 'dist', 'main', 'ipc', 'moc'));
    const capabilities = require(path.join(root, 'dist', 'main', 'ipc-capabilities')).capabilityManager;
    const labService = require(path.join(root, 'dist', 'services', 'lab-report-service')).labReportService;
    const llmService = require(path.join(root, 'dist', 'services', 'llm-extract-service'));
    const auditRepository = require(path.join(root, 'dist', 'repositories', 'audit-repository')).auditRepository;
    const sopService = require(path.join(root, 'dist', 'services', 'sop-service')).sopService;
    const mocService = require(path.join(root, 'dist', 'services', 'moc-service')).mocService;

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2d1-owner', 'S2D1 Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2d1-other', 'S2D1 Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2d1-admin', 'S2D1 Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-D1')`);
    const ownTask = Number(addTask.run('S2D1-T-OWN', 'own', 'S2D1 Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2D1-T-OTHER', 'other', 'S2D1 Other', otherId).lastInsertRowid);

    context.setCurrentUser(actor(ownerId, 's2d1-owner', 'S2D1 Owner'));
    const ctx = context.createIpcContext();
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    labIpc.registerLabReportHandlers(ctx);
    llmIpc.registerLlmExtractHandlers(ctx);
    sopIpc.registerSopHandlers(ctx);
    mocIpc.registerMocHandlers(ctx);
    ipcMain.handle = originalHandle;
    for (const channel of ['labReport:writeToTask', 'llmExtract:fromText', 'sop:generate', 'moc:create']) {
      assert.strictEqual(typeof handlers.get(channel), 'function', `${channel} 应注册真实 handler`);
    }

    const effects = { token: 0, template: 0, file: 0, labWrite: 0, model: 0, audit: 0, sop: 0, moc: 0 };
    const captures = { auditOperator: null, sopActor: null, mocInput: null };
    const replace = (object, key, replacement) => {
      const original = object[key];
      restores.push(() => { object[key] = original; });
      object[key] = replacement(original);
    };
    replace(capabilities, 'verify', () => () => { effects.token++; return true; });
    replace(labService, 'getTemplate', () => () => {
      effects.template++;
      return { template_id: 1, template_name: 'S2D1', mapping_json: '[]', anchor_json: null };
    });
    replace(labService, 'parseLabFile', () => async () => { effects.file++; return { cells: [] }; });
    replace(labService, 'applyMapping', () => () => ({ fieldValues: [], sampledAt: null, failures: [] }));
    replace(labService, 'writeToTask', () => taskId => { effects.labWrite++; return { task_id: taskId, written: 0 }; });
    replace(llmService, 'extractFromText', () => async () => {
      effects.model++;
      return { events: [], values: [], parse_ok: true, model_used: 's2d1-local', source: 'local' };
    });
    replace(auditRepository, 'writeAuditLog', original => params => {
      if (params.action_code === 'LLM_EXTRACT') {
        effects.audit++;
        captures.auditOperator = params.operator_name;
        return { id: 0 };
      }
      return original.call(auditRepository, params);
    });
    replace(sopService, 'generateFromGolden', () => (taskId, serviceActor) => {
      effects.sop++;
      captures.sopActor = serviceActor;
      return { id: 1, golden_task_id: taskId };
    });
    replace(mocService, 'createRequest', () => input => {
      effects.moc++;
      captures.mocInput = input;
      return { id: 1, ...input };
    });

    const labParams = taskId => ({ task_id: taskId, file_path: 'S2D1.xlsx', template_id: 1, capabilityToken: 'spoof-token' });
    const mocParams = taskId => ({
      title: 'S2D1 MOC', process_code: 'S2D1-PC', requester: 'renderer-spoof',
      economic_basis: { task_id: taskId, after_overrides: { x: 1 } },
    });

    // owner 正例，并证明 renderer 伪造姓名不进入审计/SOP/MOC actor。
    assert.strictEqual((await handlers.get('labReport:writeToTask')({}, labParams(ownTask))).ok, true);
    assert.strictEqual((await handlers.get('llmExtract:fromText')({}, 'owner text', ownTask, false)).ok, true);
    assert.strictEqual(captures.auditOperator, 'S2D1 Owner');
    assert.strictEqual((await handlers.get('sop:generate')({}, ownTask, 'spoof-token')).ok, true);
    assert.strictEqual(captures.sopActor.name, 'S2D1 Owner');
    assert.strictEqual((await handlers.get('moc:create')({}, mocParams(ownTask), 'spoof-token')).ok, true);
    assert.strictEqual(captures.mocInput.requester, 'S2D1 Owner');
    assert.strictEqual(captures.mocInput.requesterUserId, ownerId);

    // 无 task economic_basis 的 MOC 保持原语义：不做实体解析，仍经 token 后进入 service。
    const mocBeforeNoTask = effects.moc;
    const noTaskMoc = await handlers.get('moc:create')({}, {
      title: 'No task MOC', process_code: 'S2D1-PC', requester: 'renderer-spoof', reason: 'manual',
    }, 'spoof-token');
    assert.strictEqual(noTaskMoc.ok, true);
    assert.strictEqual(effects.moc, mocBeforeNoTask + 1);
    assert.strictEqual(captures.mocInput.economicBasis, null);

    const businessCounts = () => ({
      moc: db.prepare('SELECT COUNT(*) AS n FROM moc_requests').get().n,
      sop: db.prepare('SELECT COUNT(*) AS n FROM sop_documents').get().n,
      raw: db.prepare('SELECT COUNT(*) AS n FROM task_raw_material_metric_values').get().n,
      process: db.prepare('SELECT COUNT(*) AS n FROM task_process_metric_values').get().n,
      product: db.prepare('SELECT COUNT(*) AS n FROM task_product_result_values').get().n,
    });

    // foreign：guard 必须早于 token/file/model/audit/service/DB。
    for (const key of Object.keys(effects)) effects[key] = 0;
    const beforeForeign = businessCounts();
    const foreignCases = [
      ['labReport:writeToTask', [{}, labParams(otherTask)]],
      ['llmExtract:fromText', [{}, 'foreign text', otherTask, true]],
      ['sop:generate', [{}, otherTask, 'spoof-token']],
      ['moc:create', [{}, mocParams(otherTask), 'spoof-token']],
    ];
    for (const [channel, args] of foreignCases) {
      await expectEntityError(() => handlers.get(channel)(...args), 'ENTITY_ACCESS_DENIED', channel);
    }
    assert.deepStrictEqual(effects, { token: 0, template: 0, file: 0, labWrite: 0, model: 0, audit: 0, sop: 0, moc: 0 });
    assert.deepStrictEqual(businessCounts(), beforeForeign, '越权必须零业务 DB 写入');

    // 不存在实体同样在 token/业务副作用前返回稳定 NOT_FOUND。
    const missingCases = [
      ['labReport:writeToTask', [{}, labParams(99999999)]],
      ['llmExtract:fromText', [{}, 'missing text', 99999999, false]],
      ['sop:generate', [{}, 99999999, 'spoof-token']],
      ['moc:create', [{}, mocParams(99999999), 'spoof-token']],
    ];
    for (const [channel, args] of missingCases) {
      await expectEntityError(() => handlers.get(channel)(...args), 'ENTITY_NOT_FOUND', channel);
    }
    assert.deepStrictEqual(effects, { token: 0, template: 0, file: 0, labWrite: 0, model: 0, audit: 0, sop: 0, moc: 0 });
    assert.deepStrictEqual(businessCounts(), beforeForeign);

    context.setCurrentUser(actor(adminId, 's2d1-admin', 'S2D1 Admin', 'admin'));
    assert.strictEqual((await handlers.get('labReport:writeToTask')({}, labParams(otherTask))).ok, true);
    assert.strictEqual((await handlers.get('llmExtract:fromText')({}, 'admin text', otherTask, false)).ok, true);
    assert.strictEqual(captures.auditOperator, 'S2D1 Admin');
    assert.strictEqual((await handlers.get('sop:generate')({}, otherTask, 'spoof-token')).ok, true);
    assert.strictEqual((await handlers.get('moc:create')({}, mocParams(otherTask), 'spoof-token')).ok, true);
    assert.strictEqual(captures.mocInput.requester, 'S2D1 Admin');

    console.log('V5.7 S2-D1 ingest access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    while (restores.length) {
      try { restores.pop()(); } catch (_) {}
    }
    try {
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      context.setCurrentUser(null);
    } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
