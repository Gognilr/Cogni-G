'use strict';

/* V5.7 S2-E：隔离 SQLite + 真实 scaleup handler，验证全局项目与任务/实验来源隔离。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

async function expectCode(run, code) {
  let caught = null;
  try { await run(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2e-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's2e.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('scale-owner', 'Scale Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('scale-other', 'Scale Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('scale-admin', 'Scale Admin', 'x', 'admin').lastInsertRowid);
    const projectId = Number(db.prepare("INSERT INTO scaleup_projects (name, status) VALUES ('Shared Project', 'active')").run().lastInsertRowid);
    db.prepare("INSERT INTO scaleup_levels (project_id, level, process_code) VALUES (?, 'lab', 'PC-FROM')").run(projectId);
    db.prepare("INSERT INTO scaleup_levels (project_id, level, process_code) VALUES (?, 'pilot', 'PC-TO')").run(projectId);
    const runId = Number(db.prepare(`INSERT INTO scaleup_runs
      (project_id, from_level, to_level, predict_json) VALUES (?, 'lab', 'pilot', '{"y":{"mean":1,"ci_low":0,"ci_high":2}}')`).run(projectId).lastInsertRowid);

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary, process_code, task_status, created_at, analysis_completed_at)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-E', ?, 'result_generated', ?, ?)`);
    const ownFrom = Number(addTask.run('SF-OWN', 'own from', 'Scale Owner', ownerId, 'PC-FROM', '2026-01-01', '2026-01-01').lastInsertRowid);
    const otherFrom = Number(addTask.run('SF-OTHER', 'other from', 'Scale Other', otherId, 'PC-FROM', '2026-02-01', '2026-02-01').lastInsertRowid);
    const ownTo = Number(addTask.run('ST-OWN', 'own to', 'Scale Owner', ownerId, 'PC-TO', '2026-01-01', '2026-01-01').lastInsertRowid);
    const otherTo = Number(addTask.run('ST-OTHER', 'other to', 'Scale Other', otherId, 'PC-TO', '2026-02-01', '2026-02-01').lastInsertRowid);
    const addProduct = db.prepare(`INSERT INTO task_product_result_values
      (task_id, field_code, field_name, actual_value_number) VALUES (?, 'y', 'Y', 1)`);
    [ownFrom, otherFrom, ownTo, otherTo].forEach((id) => addProduct.run(id));

    const addExperiment = db.prepare(`INSERT INTO experiment_records
      (code, title, process_code, owner_user_id, owner_name) VALUES (?, ?, 'PC-TO', ?, ?)`);
    const ownExperiment = Number(addExperiment.run('SE-OWN', 'own exp', ownerId, 'Scale Owner').lastInsertRowid);
    const otherExperiment = Number(addExperiment.run('SE-OTHER', 'other exp', otherId, 'Scale Other').lastInsertRowid);
    const addMeasurement = db.prepare(`INSERT INTO experiment_measurements
      (experiment_id, field_code, value_number) VALUES (?, 'y', 1)`);
    const ownMeasurement = Number(addMeasurement.run(ownExperiment).lastInsertRowid);
    const otherMeasurement = Number(addMeasurement.run(otherExperiment).lastInsertRowid);

    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
    const capability = require(dist('main', 'ipc-capabilities')).capabilityManager;
    const license = require(dist('services', 'license-service')).licenseService;
    const service = require(dist('services', 'scaleup-service')).scaleupService;
    const effects = { token: 0, service: 0, run: 0, record: 0, currentTask: [], actualTask: [] };
    replace(capability, 'verify', () => { effects.token++; });
    replace(license, 'requireFeatureIfLicensed', () => undefined);
    const hit = (result) => { effects.service++; return result; };
    replace(service, 'listProjects', () => hit([{ id: projectId }]));
    replace(service, 'getProject', (id) => hit({ id }));
    replace(service, 'getProjectSummary', (id) => hit({ id }));
    replace(service, 'getLevelCurrentValues', (id, level, taskId) => {
      effects.service++; effects.currentTask.push(taskId); return { project_id: id, level, task: { id: taskId } };
    });
    replace(service, 'listBasisTasks', () => hit([
      { id: otherFrom, task_code: 'SF-OTHER', task_name: 'other from', created_at: '2026-02-01' },
      { id: ownFrom, task_code: 'SF-OWN', task_name: 'own from', created_at: '2026-01-01' },
    ]));
    replace(service, 'upsertLevel', (p) => hit(p));
    replace(service, 'deleteProject', (id) => hit({ id }));
    replace(service, 'completeProject', (id) => hit({ id }));
    replace(service, 'archiveProject', (id) => hit({ id }));
    replace(service, 'runScaleup', async (id, from, to, point, taskId) => {
      effects.run++; return { ok: true, project_id: id, basis_task_id: taskId };
    });
    replace(service, 'listRuns', () => hit([{ id: runId }]));
    replace(service, 'setFamilyTag', (id) => hit({ id }));
    replace(service, 'listFamilyTags', () => hit([]));
    replace(service, 'getFamilySummary', () => hit([]));
    replace(service, 'buildFeasibilityReport', (id) => hit({ id }));
    replace(service, 'assessEcon', (p) => hit(p));
    replace(service, 'assessRisk', async (p) => hit(p));
    replace(service, 'assessGlobalSensitivity', async (p) => hit(p));
    replace(service, 'recordActuals', (p) => { effects.record++; return p; });
    replace(service, 'getActualCandidates', (id, taskId) => {
      effects.service++; effects.actualTask.push(taskId); return { run_id: id, task: { id: taskId } };
    });
    replace(service, 'diffTopology', (id) => hit({ project_id: id }));

    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'scaleup')).registerScaleupHandlers(ctx);
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };
    const asUser = (id, username, display_name, role = 'operator') => context.setCurrentUser({ id, username, display_name, role });

    asUser(ownerId, 'scale-owner', 'Scale Owner');
    assert.strictEqual((await invoke('scaleup:getProject', projectId)).data.id, projectId, '全局共享 project 对 operator 可读');
    assert.strictEqual((await invoke('scaleup:listRuns', projectId)).data[0].id, runId);
    assert.strictEqual((await invoke('scaleup:setFamilyTag', runId, 'family', 'token')).data.id, runId, '全局共享 run 对 operator 可写（仍需 token）');
    assert.strictEqual((await invoke('scaleup:assessEcon', { run_id: runId }, 'token')).data.run_id, runId);
    assert.strictEqual((await invoke('scaleup:globalSensitivity', { run_id: runId })).data.run_id, runId);

    const current = await invoke('scaleup:getLevelCurrentValues', projectId, 'lab');
    assert.strictEqual(current.data.task.id, ownFrom, '自动当前值不得选择更新的他人任务');
    const basis = await invoke('scaleup:listBasisTasks', projectId, 'lab');
    assert.deepStrictEqual(basis.data.map((x) => x.id), [ownFrom], 'operator 基准任务列表仅本人');
    const run = await invoke('scaleup:run', { project_id: projectId, from_level: 'lab', to_level: 'pilot' }, 'token');
    assert.strictEqual(run.data.basis_task_id, ownFrom, '自动推演基准不得选择他人任务');
    const candidates = await invoke('scaleup:getActualCandidates', runId);
    assert.strictEqual(candidates.data.task.id, ownTo, '自动实测候选不得选择更新的他人任务');

    const actual = { y: { value: 1, source_type: 'experiment_measurement', source_task_id: ownTo, source_measurement_id: ownMeasurement } };
    assert.strictEqual((await invoke('scaleup:recordActuals', { run_id: runId, actuals: actual }, 'token')).ok, true);

    const beforeDenied = { token: effects.token, service: effects.service, run: effects.run, record: effects.record };
    await expectCode(() => Promise.resolve(invoke('scaleup:getLevelCurrentValues', projectId, 'lab', otherFrom)), 'ENTITY_ACCESS_DENIED');
    const deniedRun = await invoke('scaleup:run', { project_id: projectId, from_level: 'lab', to_level: 'pilot', basis_task_id: otherFrom }, 'token');
    assert.strictEqual(deniedRun.errorCode, 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('scaleup:getActualCandidates', runId, otherTo)), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('scaleup:recordActuals', {
      run_id: runId, actuals: {
        y: { value: 1, source_type: 'manual_entry', source_reason: 'own first', source_task_id: ownTo },
        z: { value: 2, source_type: 'manual_entry', source_reason: 'other later', source_task_id: otherTo },
      },
    }, 'token')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('scaleup:recordActuals', {
      run_id: runId, actuals: { y: { value: 1, source_type: 'experiment_measurement', source_measurement_id: otherMeasurement } },
    }, 'token')), 'ENTITY_ACCESS_DENIED');
    assert.deepStrictEqual(
      { token: effects.token, service: effects.service, run: effects.run, record: effects.record },
      beforeDenied,
      '任务/测量拼接拒绝不得消费 token 或进入放大服务',
    );

    asUser(adminId, 'scale-admin', 'Scale Admin', 'admin');
    const adminBasis = await invoke('scaleup:listBasisTasks', projectId, 'lab');
    assert.deepStrictEqual(adminBasis.data.map((x) => x.id), [otherFrom, ownFrom], 'admin 保留全量任务列表');
    const adminCurrent = await invoke('scaleup:getLevelCurrentValues', projectId, 'lab');
    assert.strictEqual(effects.currentTask.at(-1), undefined, 'admin 自动选择语义仍交由服务层全局最近任务');

    asUser(ownerId, 'scale-owner', 'Scale Owner');
    await expectCode(() => Promise.resolve(invoke('scaleup:getProject', 999999)), 'ENTITY_NOT_FOUND');
    console.log('V5.7 S2-E scaleup entity access regression passed');
  } finally {
    while (originals.length) {
      const [object, key, value] = originals.pop();
      object[key] = value;
    }
    try { database?.closeDatabase(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
