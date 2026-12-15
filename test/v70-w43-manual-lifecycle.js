'use strict';
// 合成边界：真实 Electron IPC handler、数据引擎和临时 SQLite；侧车进程与 RPC 用替身；渲染为合成 VM。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain } = require('electron');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v70-w43-lifecycle-'));
app.setPath('userData', dir);


async function main() {
  const database = require('../dist/main/database');
  const db = database.initDatabase(path.join(dir, 'w43.db'));
  try {
    const { createIpcContext, setCurrentUser } = require('../dist/main/ipc-context');
    const { mlBridgeService } = require('../dist/services/ml-bridge-service');
    const { mlEngineOrchestrator } = require('../dist/services/ml-engine-orchestrator');
    const runtime = require('../dist/services/runtime-mode-service');
    const profile = require('../dist/main/ipc-capabilities');
    const bootstrap = require('../dist/main/bootstrap');
    const { registerMlHandlers } = require('../dist/main/ipc/ml');

    const fixture = (username, role) => {
      const id = Number(db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,?,?)')
        .run(username, username, 'synthetic-only', role).lastInsertRowid);
      return { id, username, display_name: username, role };
    };
    const admin = fixture('w43-excel-admin', 'admin');
    const operator = fixture('w43-excel-operator', 'operator');
    const calls = new Map();
    const register = ipcMain.handle;
    try {
      ipcMain.handle = (topic, action) => calls.set(topic, action);
      registerMlHandlers(createIpcContext());
    } finally { ipcMain.handle = register; }
    const invoke = (topic, ...args) => calls.get(topic)({ sender: { id: 1 } }, ...args);
    const bridge = mlBridgeService;
    let activity = () => ({ ok: true, active: false });
    let requests = 0;
    let finish;
    let healthQueries = 0;
    bridge.callMLService = async endpoint => {
      if (endpoint === '/training_activity') { requests++; return activity(); }
      if (endpoint === '/health') {
        healthQueries++;
        return healthQueries === 1 ? { status: 'ok', service_state: 'warming' }
          : { status: 'ok', service_state: 'ready' };
      }
      if (endpoint === '/train') return new Promise(resolve => { finish = resolve; });
      assert.fail('Unexpected endpoint: ' + endpoint);
    };
    let running = true, stops = 0, starts = 0, stopped = false;
    bootstrap.getMlStatus = () => ({ running });
    bootstrap.setMlUserStopped = value => { stopped = value; };
    bootstrap.resetMlRestartCount = () => {};
    bootstrap.stopMlService = () => { stops++; running = false; mlEngineOrchestrator.stop(); };
    bootstrap.startMlService = () => { starts++; running = true; stopped = false; };
    // 仅在本次临时库测试进程模拟档位选择，不改变任何授权或模型。
    runtime.isProductionMode = () => true;
    profile.securityProfileForAuthorization = () => 'single_user';
    setCurrentUser(operator);
    assert.equal((await invoke('ml:stop')).ok, false);
    assert.equal((await invoke('ml:restart')).ok, false);
    setCurrentUser(admin);
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(admin.id);
    assert.equal((await invoke('ml:stop')).code, 'UNAUTHORIZED');
    db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(admin.id);
    assert.equal(requests, 0);
    activity = () => ({ ok: true, active: true });
    for (const topic of ['ml:stop', 'ml:restart']) {
      assert.equal((await invoke(topic)).code, 'ML_TRAINING_ACTIVE');
    }
    for (const status of [null, {}, { ok: false, active: false }, { ok: true, active: 0 }, new Error('offline')]) {
      activity = () => { if (status instanceof Error) throw status; return status; };
      assert.equal((await invoke('ml:stop')).code, 'ML_TRAINING_STATE_UNKNOWN');
    }
    activity = () => { setCurrentUser(operator); return { ok: true, active: false }; };
    assert.equal((await invoke('ml:restart')).ok, false);
    setCurrentUser(admin);
    const submission = bridge.trainFromSamples([], 'synthetic');
    assert.equal(typeof finish, 'function');
    assert.equal((await invoke('ml:stop')).code, 'ML_LIFECYCLE_BUSY');
    finish({ ok: false }); await submission;
    await bridge.withManualLifecycle(async () => {
      assert.equal((await invoke('ml:restart')).code, 'ML_LIFECYCLE_BUSY');
      await assert.rejects(bridge.trainFromSamples([], 'synthetic'), /启停/);
    });
    assert.deepEqual([stops, starts, stopped], [0, 0, false]);
    console.log('PASS Q141 ADMIN ACTIVITY MUTEX');

    activity = () => ({ ok: true, active: false });
    assert.equal(bootstrap.restoreMlOrchestrator(), true);
    assert.equal(mlEngineOrchestrator.enabled(), true);
    const res = await invoke('ml:restart');
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual([stops, starts, healthQueries], [1, 1, 2]);
    assert.equal(mlEngineOrchestrator.enabled(), true);
    assert.equal((await invoke('ml:stop')).ok, true);
    assert.equal(stopped, true);
    assert.equal(mlEngineOrchestrator.enabled(), false);
    assert.equal((await invoke('ml:restart')).ok, true);
    assert.equal(mlEngineOrchestrator.enabled(), true);
    profile.securityProfileForAuthorization = () => 'controlled';
    assert.equal((await invoke('ml:restart')).ok, true);
    assert.equal(mlEngineOrchestrator.enabled(), false, '受控档保持人工治理');
    mlEngineOrchestrator.stop();
    setCurrentUser(null);
    console.log('PASS Q140 READY RESTORE CONTROLLED');

    const { loadRenderer } = require('./helpers/renderer-vm');
    const setup = user => {
      const decisions = [], actions = [];
      const ml = {
        stop: async () => { actions.push('stop'); return { ok: false, message: 'busy' }; },
        restart: async () => { actions.push('restart'); return { ok: false, message: 'busy' }; },
        setPythonPath: async () => { actions.push('save'); return { ok: true }; },
      };
      const vm = loadRenderer(['src/renderer/pages/page-ml-monitor.js'], {
        Boolean, currentUserInfo: user, window: { api: { ml } },
        showConfirmModal: (_label, confirm) => decisions.push(confirm),
        document: { getElementById: id => id === 'mlPythonPathInput' ? { value: 'synthetic' } : null },
      });
      return { vm, decisions, actions };
    };
    const denied = setup(operator);
    for (const name of ['mlStartService','mlRestartService','mlStopService']) denied.vm.call(name);
    assert.deepEqual([denied.actions.length,denied.decisions.length], [0,0]);
    const { vm, decisions, actions } = setup(admin);
    vm.call('mlStopService');
    vm.call('mlRestartService');
    vm.call('mlStartService');
    await vm.call('mlSavePythonPath');
    assert.deepEqual(actions,['save']);
    assert.equal(decisions.length, 4);
    await decisions[0]();
    await decisions[1]();
    assert.deepEqual(actions,['save','stop','restart']);
    assert.equal(vm.toasts.filter(t => t.type === 'success').length, 0);
    assert.equal(vm.toasts.filter(t => t.type === 'error' && t.message === 'busy').length, 2);
    console.log('PASS Q141 RENDERER CONFIRM');
  } finally { database.closeDatabase(); }
}

app.whenReady().then(main).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
