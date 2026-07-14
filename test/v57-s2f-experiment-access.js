'use strict';

/* V5.7 S2-F：隔离 SQLite + 真实 experiment handler，验证实验根继承与跨根来源拼接。 */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2f-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's2f.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('exp-owner', 'Exp Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('exp-other', 'Exp Other', 'x', 'operator').lastInsertRowid);
    const assignedId = Number(addUser.run('exp-assigned', 'Exp Assigned', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('exp-admin', 'Exp Admin', 'x', 'admin').lastInsertRowid);
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-F')`);
    const ownTask = Number(addTask.run('EF-T-OWN', 'own task', 'Exp Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('EF-T-OTHER', 'other task', 'Exp Other', otherId).lastInsertRowid);
    const projectId = Number(db.prepare("INSERT INTO scaleup_projects (name, status) VALUES ('EF Project', 'active')").run().lastInsertRowid);
    const scaleupRun = Number(db.prepare("INSERT INTO scaleup_runs (project_id, from_level, to_level, actual_json) VALUES (?, 'lab', 'pilot', '{\"x\":{\"value\":1}}')").run(projectId).lastInsertRowid);
    const campaignId = Number(db.prepare("INSERT INTO doe_campaigns (name, process_code, objective) VALUES ('EF DOE', 'PC', 'Y')").run().lastInsertRowid);
    const doeRun = Number(db.prepare("INSERT INTO doe_runs (campaign_id, round_no, suggested_json) VALUES (?, 1, '{}')").run(campaignId).lastInsertRowid);

    const addExperiment = db.prepare(`INSERT INTO experiment_records
      (code, title, process_code, status, owner_user_id, owner_name) VALUES (?, ?, 'PC', 'in_progress', ?, ?)`);
    const ownExp = Number(addExperiment.run('EF-E-OWN', 'own exp', ownerId, 'Exp Owner').lastInsertRowid);
    const otherExp = Number(addExperiment.run('EF-E-OTHER', 'other exp', otherId, 'Exp Other').lastInsertRowid);
    db.prepare(`INSERT INTO experiment_assignments (experiment_id, user_id, user_name)
      VALUES (?, ?, 'Exp Assigned')`).run(otherExp, assignedId);
    const addSample = db.prepare("INSERT INTO experiment_samples (experiment_id, sample_code) VALUES (?, ?)");
    const ownSample = Number(addSample.run(ownExp, 'EF-S-OWN').lastInsertRowid);
    const otherSample = Number(addSample.run(otherExp, 'EF-S-OTHER').lastInsertRowid);
    const addMeasurement = db.prepare("INSERT INTO experiment_measurements (experiment_id, field_code, value_number) VALUES (?, 'x', 1)");
    const ownMeasurement = Number(addMeasurement.run(ownExp).lastInsertRowid);
    const otherMeasurement = Number(addMeasurement.run(otherExp).lastInsertRowid);
    const addCandidate = db.prepare(`INSERT INTO experiment_feedback_candidates
      (experiment_id, candidate_type, status, reason, created_by_name, training_eligible)
      VALUES (?, 'model_calibration_candidate', 'confirmed', 'EF', ?, 1)`);
    const ownCandidate = Number(addCandidate.run(ownExp, 'Exp Owner').lastInsertRowid);
    const otherCandidate = Number(addCandidate.run(otherExp, 'Exp Other').lastInsertRowid);
    const addStaging = db.prepare(`INSERT INTO training_staging_items
      (candidate_id, experiment_id, process_code, dataset_snapshot_json, dataset_sha256)
      VALUES (?, ?, 'PC', '{"measurements":[1]}', 'hash')`);
    const ownStaging = Number(addStaging.run(ownCandidate, ownExp).lastInsertRowid);
    const otherStaging = Number(addStaging.run(otherCandidate, otherExp).lastInsertRowid);
    const addJob = db.prepare(`INSERT INTO experiment_training_jobs
      (staging_item_id, process_code, dataset_snapshot_json, dataset_sha256)
      VALUES (?, 'PC', '{"measurements":[1]}', 'hash')`);
    const ownJob = Number(addJob.run(ownStaging).lastInsertRowid);
    const otherJob = Number(addJob.run(otherStaging).lastInsertRowid);

    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
    const capability = require(dist('main', 'ipc-capabilities')).capabilityManager;
    const service = require(dist('services', 'experiment-service')).experimentService;
    const effects = { token: 0, service: 0, create: 0, measurement: 0, event: 0, stage: 0, job: 0, validate: 0 };
    replace(capability, 'verify', () => { effects.token++; });
    replace(service, 'create', (input, actor) => { effects.create++; return { id: 1000, ...input, owner_user_id: actor.userId }; });
    replace(service, 'addMeasurement', (id, input) => { effects.measurement++; return { id: 1001, experiment_id: id, ...input }; });
    replace(service, 'recordSampleEvent', (id, input) => { effects.event++; return { id: 1002, experiment_id: id, ...input }; });
    replace(service, 'stageTrainingCandidate', (id) => { effects.stage++; return { id, candidate_id: id }; });
    replace(service, 'createTrainingJob', (id) => { effects.job++; return { id, staging_item_id: id }; });
    replace(service, 'validateTrainingJob', (id) => { effects.validate++; return { id }; });

    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'experiment')).registerExperimentHandlers(ctx);
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };
    const asUser = (id, username, display_name, role = 'operator') => context.setCurrentUser({ id, username, display_name, role });

    asUser(ownerId, 'exp-owner', 'Exp Owner');
    assert.strictEqual((await invoke('experiment:get', ownExp)).data.id, ownExp, 'owner 可读本人实验');
    await expectCode(() => Promise.resolve(invoke('experiment:get', otherExp)), 'ENTITY_ACCESS_DENIED');
    asUser(assignedId, 'exp-assigned', 'Exp Assigned');
    assert.strictEqual((await invoke('experiment:get', otherExp)).data.id, otherExp, 'assignment 保持可访问');
    assert.strictEqual((await invoke('experiment:stageTrainingCandidate', otherCandidate, 'token')).ok, true, 'assigned 可推进候选');
    asUser(adminId, 'exp-admin', 'Exp Admin', 'admin');
    assert.strictEqual((await invoke('experiment:get', otherExp)).data.id, otherExp, 'admin 可跨实验访问');
    assert.strictEqual((await invoke('experiment:createTrainingJob', otherStaging, 'token')).ok, true);
    assert.strictEqual((await invoke('experiment:validateTrainingJob', otherJob, 'token')).ok, true);

    asUser(ownerId, 'exp-owner', 'Exp Owner');
    const created = await invoke('experiment:create', {
      title: 'linked', process_code: 'PC', linked_task_id: ownTask,
      linked_doe_campaign_id: campaignId, linked_doe_run_id: doeRun, linked_scaleup_run_id: scaleupRun,
    }, 'token');
    assert.strictEqual(created.data.owner_user_id, ownerId);
    const sourceOk = await invoke('experiment:addMeasurement', ownExp, {
      field_code: 'x', value_number: 2, source_measurement_type: 'experiment_measurement', source_measurement_id: ownMeasurement,
    }, 'token');
    assert.strictEqual(sourceOk.ok, true);
    const eventOk = await invoke('experiment:recordSampleEvent', ownExp, {
      sample_id: ownSample, related_sample_ids: [ownSample, ownSample], event_type: 'moved', location: 'L1',
    }, 'token');
    assert.strictEqual(eventOk.ok, true);
    assert.strictEqual((await invoke('experiment:stageTrainingCandidate', ownCandidate, 'token')).ok, true);
    assert.strictEqual((await invoke('experiment:createTrainingJob', ownStaging, 'token')).ok, true);
    assert.strictEqual((await invoke('experiment:validateTrainingJob', ownJob, 'token')).ok, true);

    const beforeDenied = { ...effects };
    await expectCode(() => Promise.resolve(invoke('experiment:create', {
      title: 'splice', process_code: 'PC', linked_task_id: otherTask,
    }, 'token')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('experiment:addMeasurement', ownExp, {
      field_code: 'x', value_number: 2, source_task_id: otherTask,
    }, 'token')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('experiment:addMeasurement', ownExp, {
      field_code: 'x', value_number: 2, source_measurement_type: 'experiment_measurement', source_measurement_id: otherMeasurement,
    }, 'token')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('experiment:recordSampleEvent', ownExp, {
      sample_id: ownSample, related_sample_ids: [ownSample, otherSample], event_type: 'merged',
    }, 'token')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('experiment:stageTrainingCandidate', otherCandidate, 'token')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('experiment:createTrainingJob', otherStaging, 'token')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('experiment:validateTrainingJob', otherJob, 'token')), 'ENTITY_ACCESS_DENIED');
    assert.deepStrictEqual(effects, beforeDenied, '跨根拒绝不得消费 token 或进入 service');

    const malformed = await invoke('experiment:recordSampleEvent', ownExp, {
      sample_id: ownSample, related_sample_ids: [`${otherSample}junk`], event_type: 'merged',
    }, 'token');
    assert.strictEqual(malformed.errorCode, 'INVALID_PARAM', 'related_sample_id 必须完整匹配正整数字符串');
    assert.deepStrictEqual(effects, beforeDenied, '畸形子实体 ID 不得消费 token 或进入 service');

    for (const [channel, args] of [
      ['experiment:get', [999999]],
      ['experiment:stageTrainingCandidate', [999999, 'token']],
      ['experiment:createTrainingJob', [999999, 'token']],
      ['experiment:validateTrainingJob', [999999, 'token']],
    ]) await expectCode(() => Promise.resolve(invoke(channel, ...args)), 'ENTITY_NOT_FOUND');
    assert.deepStrictEqual(effects, beforeDenied, '不存在下级实体不得消费 token 或进入 service');
    console.log('V5.7 S2-F experiment entity access regression passed');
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
