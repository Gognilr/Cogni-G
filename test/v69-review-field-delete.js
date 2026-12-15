'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');
const root = path.resolve(__dirname, '..');
const handlers = new Map();
const originalHandle = ipcMain.handle;
ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
app.whenReady().then(async () => {
  const scratchRoot = path.resolve(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-field-delete-20261019'));
  const requestedScratch = process.env.FIELD_DELETE_RUN_DIR;
  const scratch = path.resolve(requestedScratch || path.join(scratchRoot, `run-${process.pid}`));
  const validScratch = scratch.toLowerCase().startsWith(`${scratchRoot}${path.sep}`.toLowerCase());
  let exitCode = 1;
  let database;
  let license;
  let oldStatus;
  try {
    assert(validScratch, 'FIELD_DELETE_RUN_DIR must stay under E:\\CogniG-scratch\\v69-field-delete-20261019');
    fs.mkdirSync(scratch, {recursive:true});
    app.setPath('userData', path.join(scratch, 'userData'));
    fs.mkdirSync(app.getPath('userData'), {recursive:true});
    database = require(path.join(root, 'dist/main/database'));
    database.initDatabase(path.join(app.getPath('userData'), 'field-delete.db'));
    const db = database.getDatabase();
    const userId = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('fd-admin','Field Delete','x','admin')").run().lastInsertRowid);
    const ctxmod = require(path.join(root, 'dist/main/ipc-context'));
    ctxmod.setCurrentUser({id:userId,username:'fd-admin',display_name:'Field Delete',role:'admin'});
    license = require(path.join(root, 'dist/services/license-service')).licenseService;
    oldStatus = license.getLicenseStatus;
    license.getLicenseStatus = () => ({valid:true,in_grace_period:false,tier:'enterprise',features:['cognigraph.edit']});
    const { capabilityManager } = require(path.join(root, 'dist/main/ipc-capabilities'));
    const token = capabilityManager.issue('graph.edit', userId);
    require(path.join(root, 'dist/main/ipc/graph')).registerGraphHandlers(ctxmod.createIpcContext());
    const call = (code, cap=token) => handlers.get('dict:deleteField')({}, code, cap);
    db.prepare("INSERT INTO field_dictionary(field_code,field_name,data_type) VALUES('fd_history','历史字段','number')").run();
    db.prepare("INSERT INTO historian_field_keys(field_code) VALUES('fd_history')").run();
    const fieldId = db.prepare("SELECT field_id FROM historian_field_keys WHERE field_code='fd_history'").get().field_id;
    db.prepare("INSERT INTO historian_observations(field_id,sampled_second,value) VALUES(?,?,?)").run(fieldId, 1796163600, 42.5);
    const denied = call('fd_history');
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.errorCode, 'FIELD_HAS_HISTORICAL_READINGS', 'FIELD_DELETE_PRESERVES_CANONICAL_HISTORY: expected a structured refusal, not raw FK text');
    assert.match(denied.errorMsg, /1.*历史读数.*不能删除/);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM historian_observations o JOIN historian_field_keys k USING(field_id) WHERE k.field_code='fd_history'").get().n, 1);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM field_dictionary WHERE field_code='fd_history'").get().n, 1);
    const noToken = call('fd_history', null);
    assert.strictEqual(noToken.errorCode, 'CAPABILITY_REQUIRED');

    db.prepare("INSERT INTO field_dictionary(field_code,field_name,data_type) VALUES('fd_empty','空字段','number')").run();
    db.prepare("INSERT INTO historian_field_keys(field_code) VALUES('fd_empty')").run();
    const removed = call('fd_empty');
    assert.strictEqual(removed.ok, true, 'FIELD_DELETE_REMOVES_EMPTY_CANONICAL_KEY: empty key should not block dictionary deletion');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM historian_field_keys WHERE field_code='fd_empty'").get().n, 0);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM field_dictionary WHERE field_code='fd_empty'").get().n, 0);
    console.log('PASS FIELD_DELETE_PRESERVES_CANONICAL_HISTORY');
    console.log('PASS FIELD_DELETE_REMOVES_EMPTY_CANONICAL_KEY');
    console.log('PASS FIELD_DELETE_REQUIRES_GRAPH_EDIT_CAPABILITY');
    console.log('[V69-FIELD-DELETE] 3/3');
    exitCode = 0;
  } catch (e) {
    console.error(e && e.stack || e);
  } finally {
    if (license && oldStatus) license.getLicenseStatus = oldStatus;
    try { if (database) database.closeDatabase(); } catch (_) {}
    ipcMain.handle = originalHandle;
    if (validScratch) {
      try { fs.rmSync(scratch, {recursive:true, force:true}); } catch (_) {}
    }
    app.exit(exitCode);
  }
}).catch(e=>{console.error(e&&e.stack||e);app.exit(1)});
