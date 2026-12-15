'use strict';
// 只使用独立合成 CSV / SQLite。最终冻结候选统一验收时由 Electron 的 Node 入口运行。
const assert = require('node:assert/strict');
const path = require('node:path');
const {runNodeFixture} = require('./helpers/isolated-node-fixture');
const Module = require('node:module');
const {seedRegisteredLabReceiptFixture,importRegisteredLabReceipt} = require('./v70-w43-lab-receipt-verification');

async function main(dir) {
  const original = Module._load;
  const shell = { app:{getPath:()=>dir,getAppPath:()=>path.resolve(__dirname,'..'),isPackaged:false},ipcMain:{handle(){}} };
  Module._load = function(name,...args) { return name === 'electron' ? shell : original.call(this,name,...args); };
  let database, failure;
  try {
    database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir,'synthetic.db'));
    const {upLabReceiptSnapshots:up,verifyLabReceiptSnapshots:check,LAB_RECEIPT_SNAPSHOTS_REVERSE_SQL:reverse}
      = require('../dist/main/migrations/lab-receipt-snapshots');
    const {listRegisteredLabReceipts:list,verifyRegisteredLabReceipt:verify} =
      require('../dist/services/lab-receipt-verification-service');
    const {recordDedicatedLabCellReview:write} = require('../dist/services/lab-cell-review-service');
    const {readVerifiedLabReceiptProof:read} = require('../dist/services/lab-receipt-proof-service');
    const {executeTaskCascade} = require('../dist/repositories/task-cascade-policy');
    const run = (sql,...args) => db.prepare(sql).run(...args);
    const one = (sql,...args) => db.prepare(sql).get(...args);
    const rollback = fn => {
      db.exec('SAVEPOINT synthetic');
      try { fn(); } finally { db.exec('ROLLBACK TO synthetic; RELEASE synthetic'); }
    };
    check(db);
    rollback(() => {
      db.exec(reverse);
      db.exec('CREATE TRIGGER trg_lab_receipt_snapshot_required BEFORE INSERT ON lab_cell_reviews BEGIN SELECT 1; END');
      assert.throws(()=>up(db));
      assert(!one("SELECT 1 FROM sqlite_master WHERE name='lab_receipt_snapshots'"));
      db.exec('DROP TRIGGER trg_lab_receipt_snapshot_required');
      up(db); check(db);
      db.exec('DROP TRIGGER trg_lab_receipt_snapshot_immutable');
      assert.throws(()=>check(db));
    });

    const f=seedRegisteredLabReceiptFixture(db);
    const {taskId,observationId,fieldCode,batchId,modelId,processCode}=f;
    const ref={taskId,observationId,modelId,fieldCode,processCode,batchId};
    const receipt=await importRegisteredLabReceipt(db,f,dir);
    const ticket=()=>list(db,{taskId})[0].ticket;
    const attach=token=>verify(db,{taskId,ticket:token},write);
    const load=()=>one('SELECT * FROM lab_receipt_snapshots');
    const unmodified=()=>['analysis_tasks','prediction_observations','ml_model_registry','data_lineage_records',
      'historian_import_batches','task_product_result_values','lab_verifier_grants']
      .map(table=>db.prepare('SELECT * FROM '+table).all());
    const before=unmodified();
    const prior=ticket();
    const config=Number(run(`INSERT INTO quality_lag_configs(quality_field_code,process_field_code,lag_minutes_min,lag_minutes_max)
      VALUES(?,?,5,12)`,fieldCode,fieldCode).lastInsertRowid);
    assert.throws(()=>attach(prior));
    db.exec(`CREATE TEMP TRIGGER fail_after_snapshot BEFORE INSERT ON lab_cell_reviews
      WHEN EXISTS (SELECT 1 FROM lab_receipt_snapshots WHERE source_version=NEW.source_version)
      BEGIN SELECT RAISE(ABORT,'AFTER_SNAPSHOT'); END`);
    const failed=ticket();
    assert.throws(()=>attach(failed),/AFTER_SNAPSHOT/);
    db.exec('DROP TRIGGER temp.fail_after_snapshot');
    assert.throws(()=>attach(failed));
    for (const table of ['lab_receipt_snapshots','lab_cell_reviews','lab_cell_review_sources','lab_measured_cells'])
      assert.equal(one('SELECT count(*) n FROM '+table).n,0);
    assert.equal(read(db,ref),null);
    const fresh=ticket();
    assert.deepEqual(attach(fresh),{verified:true});
    assert.throws(()=>attach(fresh));
    assert.deepEqual(unmodified(),before);
    const stored=load(), a=JSON.parse(stored.alignment_json);
    assert.equal(a.format,2);
    assert.equal(a.window.steadyId,f.windowId);
    assert.equal(a.window.linkId,'steady-link:'+f.windowId);
    assert.equal(a.window.effectiveStartWallSecond,Date.UTC(2024,4,1,10,5)/1000);
    assert.equal(a.window.effectiveEndWallSecond,Date.UTC(2024,4,1,11,12)/1000);
    assert.deepEqual(a.lag.rules,[{id:config,processField:fieldCode,lo:5,hi:12}]);
    assert.equal(a.lag.basis,'QUALITY_LAG_CONFIGS');
    assert.equal(a.time.zone,'Asia/Shanghai');
    assert.equal(a.time.offsetMinutes,480);
    assert.equal(a.time.wall,f.wallSampledAt);
    assert.equal(a.time.utc,f.observedAt);
    assert.equal(a.time.wallOffsetSeconds,28800);
    const binding = one('SELECT * FROM historian_receipt_bindings WHERE batch_id=?',receipt.receiptId);
    assert.equal(a.mapping.profileId,binding.profile_id);
    assert.equal(a.mapping.profileVersion,binding.profile_version);
    assert.equal(a.mapping.revision,binding.mapping_revision);
    assert.equal(a.mapping.binding,binding.id);
    assert.equal(a.prediction.id,observationId);
    const expected={...ref,sourceVersion:stored.source_version,fingerprint:stored.fingerprint,
      receiptId:receipt.receiptId,sourceRow:2,observedAt:f.observedAt,value:0,unit:f.unit};
    const readonly=fn=>{
      const start=one('SELECT total_changes() n').n;
      db.pragma('query_only=ON');
      try { fn(); } finally { db.pragma('query_only=OFF'); }
      assert.equal(one('SELECT total_changes() n').n,start);
    };
    const current=()=>readonly(()=>assert.deepEqual(read(db,ref),expected));
    current();
    for (const diff of [{taskId:taskId+1},{batchId:'other'},{processCode:'other'},{fieldCode:'other'},
      {modelId:modelId+1},{observationId:'other'}]) assert.equal(read(db,{...ref,...diff}),null);
    for (const id of [f.sourceUserId,f.issuer]) {
      f.login(id); readonly(()=>assert.equal(read(db,ref),null));
    }
    f.login(f.verifierUserId); current();
    assert.throws(()=>run("UPDATE lab_receipt_snapshots SET alignment_json=alignment_json"),/IMMUTABLE/);
    const invalid=fn=>{ rollback(()=>{ fn(); readonly(()=>assert.equal(read(db,ref),null)); }); current(); };
    invalid(()=>run('UPDATE analysis_tasks SET responsible_user_id=NULL WHERE id=?',taskId));
    invalid(()=>run('DELETE FROM user_access_scopes WHERE user_id=?',f.verifierUserId));
    invalid(()=>run('UPDATE lab_verifier_grants SET revoked_at=?,revoked_by=? WHERE grant_id=?',
      new Date().toISOString(),f.issuer,f.grantId));
    invalid(()=>{
      for (const lo of [6,5]) run('UPDATE quality_lag_configs SET lag_minutes_min=? WHERE id=?',lo,config);
      assert.equal(one('SELECT invalidated FROM lab_cell_review_sources').invalidated,1);
    });
    invalid(()=>{
      for (const h of ['11:01','11:00']) run('UPDATE steady_state_windows SET win_end=? WHERE window_id=?',
        '2024-05-01T'+h+':00',f.windowId);
    });
    invalid(()=>{
      for (const h of ['11:01','11:00']) run('UPDATE batch_process_windows SET window_end=? WHERE steady_state_window_id=?',
        '2024-05-01T'+h+':00',f.windowId);
    });
    invalid(()=>{
      for (const v of [binding.mapping_revision+1,binding.mapping_revision])
        run('UPDATE source_profiles SET current_mapping_revision=? WHERE profile_id=? AND version=?',
          v,binding.profile_id,binding.profile_version);
    });
    invalid(()=>{
      const priorLog=one("SELECT * FROM audit_logs WHERE action_code='LAB_CELL_REVIEW_VERIFIED'");
      require('../dist/repositories/audit-repository').auditRepository.writeAuditLog(priorLog,db);
    });
    invalid(()=>{
      db.exec('DROP TRIGGER trg_lab_receipt_snapshot_immutable');
      run("UPDATE lab_receipt_snapshots SET alignment_json=json_set(alignment_json,'$.time.offsetMinutes',0)");
    });
    // 反向、再升级，只留不带历史依据的凭证。不得从现行参数倒填旧证。
    invalid(()=>{
      db.exec(reverse); up(db); check(db);
      assert(!load()); assert(one('SELECT 1 FROM lab_cell_reviews'));
      assert.throws(()=>run('INSERT INTO lab_receipt_snapshots VALUES (?,?,?)',
        stored.source_version,stored.fingerprint,stored.alignment_json),/NOT_NEW/);
      assert.deepEqual(list(db,{taskId}),[]);
    });
    rollback(()=>{
      run("UPDATE analysis_tasks SET task_status='decision_finalized' WHERE id=?",taskId);
      assert.deepEqual(list(db,{taskId}),[]);
      current();
      executeTaskCascade(db,taskId);
      run('DELETE FROM analysis_tasks WHERE id=?',taskId);
      assert(!load());
      assert(one("SELECT id FROM audit_logs WHERE action_code='LAB_CELL_REVIEW_VERIFIED'"));
      assert.deepEqual(db.pragma('foreign_key_check'),[]);
    });
    current();
    assert.deepEqual(unmodified(),before);
    const clock=Date;
    try {
      global.Date=class extends clock {
        constructor(...args) { if(args.length) super(...args); else super(clock.now()+120*86400000); }
      };
      assert(require('../dist/services/archive-maintenance-service').archiveMaintenanceService.archiveOldAuditLogs().archived>0);
    } finally { global.Date=clock; }
    assert(!one("SELECT 1 FROM audit_logs WHERE action_code='LAB_CELL_REVIEW_VERIFIED'"));
    current();
  } catch (error) {
    failure=error; throw error;
  } finally {
    const cleanup=[];
    try { database?.closeDatabase(); } catch (error) { cleanup.push(error); }
    Module._load=original;
    if (cleanup.length) throw new AggregateError(failure ? [failure,...cleanup] : cleanup,'Fixture cleanup failed');
  }
}
runNodeFixture(__filename,'lab-proof-synthetic-',main).catch(error=>{console.error(error);process.exitCode=1;});
