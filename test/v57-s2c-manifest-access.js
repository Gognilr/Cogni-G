'use strict';

/* V5.7 S2-C：运行清单多态实体反查、compare 下级 ID 授权与 fail-closed。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function expectCode(fn, code) {
  let caught = null;
  try { await fn(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code, `错误码应为 ${code}`);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2c-manifest-'));
  let database;
  let context;
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2c-manifest.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2c-owner', 'S2C Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2c-other', 'S2C Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2c-admin', 'S2C Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, displayName, role = 'operator') => ({ id, username, display_name: displayName, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-C manifest')`);
    const ownTask = Number(addTask.run('S2C-T-OWN', 'own', 'S2C Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2C-T-OTHER', 'other', 'S2C Other', otherId).lastInsertRowid);

    const addWhatif = db.prepare("INSERT INTO whatif_runs (task_id, overrides_json, result_json) VALUES (?, '{}', '{}')");
    const ownWhatif = Number(addWhatif.run(ownTask).lastInsertRowid);
    const otherWhatif = Number(addWhatif.run(otherTask).lastInsertRowid);
    const inconsistentWhatif = Number(addWhatif.run(ownTask).lastInsertRowid);

    const campaignId = Number(db.prepare("INSERT INTO doe_campaigns (name, process_code, objective) VALUES ('S2C DOE', 'S2C-PC', 'S2C-Y')").run().lastInsertRowid);
    const doeRunId = Number(db.prepare("INSERT INTO doe_runs (campaign_id, round_no, suggested_json) VALUES (?, 1, '{}')").run(campaignId).lastInsertRowid);
    const projectId = Number(db.prepare("INSERT INTO scaleup_projects (name, status) VALUES ('S2C Project', 'active')").run().lastInsertRowid);
    const scaleupRunId = Number(db.prepare("INSERT INTO scaleup_runs (project_id, from_level, to_level, basis_task_id) VALUES (?, 'lab', 'pilot', ?)").run(projectId, ownTask).lastInsertRowid);

    const addManifest = db.prepare(`INSERT INTO decision_run_manifests
      (entity_type, entity_id, task_id, input_snapshot_sha256, settings_json, manifest_sha256)
      VALUES (?, ?, ?, ?, '{}', ?)`);
    const ownManifest = Number(addManifest.run('whatif_snapshot', ownWhatif, ownTask, 'own-input', 'own-manifest').lastInsertRowid);
    const otherManifest = Number(addManifest.run('whatif_snapshot', otherWhatif, otherTask, 'other-input', 'other-manifest').lastInsertRowid);
    const inconsistentManifest = Number(addManifest.run('whatif_snapshot', inconsistentWhatif, otherTask, 'bad-input', 'bad-manifest').lastInsertRowid);
    const doeManifest = Number(addManifest.run('doe_run', doeRunId, null, 'doe-input', 'doe-manifest').lastInsertRowid);
    const scaleupManifest = Number(addManifest.run('scaleup_run', scaleupRunId, ownTask, 'scaleup-input', 'scaleup-manifest').lastInsertRowid);
    const unknownManifest = Number(addManifest.run('unknown_entity', 778899, null, 'unknown-input', 'unknown-manifest').lastInsertRowid);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `handler 重复：${channel}`);
      handlers.set(channel, handler);
    };

    context.setCurrentUser(actor(ownerId, 's2c-owner', 'S2C Owner'));
    const ctx = context.createIpcContext();
    const { runManifestService } = require(path.join(root, 'dist', 'services', 'run-manifest-service'));
    const calls = { get: 0, compare: 0 };
    runManifestService.get = (entityType, entityId) => { calls.get++; return { id: 1, entity_type: entityType, entity_id: entityId }; };
    runManifestService.compare = manifestId => { calls.compare++; return { manifest_id: manifestId }; };

    const manifestModule = require(path.join(root, 'dist', 'main', 'ipc', 'run-manifest'));
    manifestModule.registerRunManifestHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler：${channel}`);
      return handler({}, ...args);
    };

    // owner 正例；DOE/scaleup 保持当前 S1 global_authenticated 产品语义。
    assert.strictEqual((await invoke('manifest:get', 'whatif_snapshot', ownWhatif)).ok, true);
    assert.strictEqual((await invoke('manifest:get', 'doe_run', doeRunId)).ok, true);
    assert.strictEqual((await invoke('manifest:get', 'scaleup_run', scaleupRunId)).ok, true);
    assert.strictEqual((await invoke('manifest:compare', ownManifest, { inputSnapshot: {} })).ok, true);
    assert.strictEqual((await invoke('manifest:compare', doeManifest, { inputSnapshot: {} })).ok, true);
    assert.strictEqual((await invoke('manifest:compare', scaleupManifest, { inputSnapshot: {} })).ok, true);
    assert.deepStrictEqual(calls, { get: 3, compare: 3 });

    // 他人、孤儿、不一致、未知多态类型、伪 get 类型全部在 service/业务查询前拒绝。
    const beforeRefusal = { ...calls };
    await expectCode(() => invoke('manifest:get', 'whatif_snapshot', otherWhatif), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('manifest:get', 'whatif_snapshot', 99999999), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('manifest:compare', otherManifest, { inputSnapshot: {} }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('manifest:compare', 99999999, { inputSnapshot: {} }), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('manifest:compare', inconsistentManifest, { inputSnapshot: {} }), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('manifest:compare', unknownManifest, { inputSnapshot: {} }), 'ENTITY_NOT_FOUND');
    const fakeType = await invoke('manifest:get', 'analysis_task', ownTask);
    assert.strictEqual(fakeType.ok, false);
    assert.strictEqual(fakeType.errorCode, 'INVALID_PARAM');
    const invalidCurrent = await invoke('manifest:compare', ownManifest, null);
    assert.strictEqual(invalidCurrent.ok, false);
    assert.strictEqual(invalidCurrent.errorCode, 'INVALID_PARAM');
    assert.deepStrictEqual(calls, beforeRefusal, '拒绝路径不得调用运行清单 get/compare 业务服务');

    // admin 可读取他人 what-if 及其 manifest；实体不存在仍在上文保持 NOT_FOUND。
    context.setCurrentUser(actor(adminId, 's2c-admin', 'S2C Admin', 'admin'));
    assert.strictEqual((await invoke('manifest:get', 'whatif_snapshot', otherWhatif)).ok, true);
    assert.strictEqual((await invoke('manifest:compare', otherManifest, { inputSnapshot: {} })).ok, true);
    assert.deepStrictEqual(calls, { get: 4, compare: 4 });

    console.log('V5.7 S2-C manifest access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
