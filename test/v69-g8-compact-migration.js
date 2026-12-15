'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
if(!process.versions.electron){
 const dir=fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-migration-')),env={...process.env,G8_MIGRATION_DIR:dir,TEMP:dir,TMP:dir};
 delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;let code=1;
 try{const result=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,stdio:'inherit',windowsHide:true});if(result.error)throw result.error;code=result.status??1;}
 finally{assert.ok(path.resolve(dir).startsWith(path.resolve(require('./helpers/qa-scratch')('E:/CogniG-scratch'))+path.sep));fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}process.exit(code);
}
const {app}=require('electron'),dir=process.env.G8_MIGRATION_DIR;
app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(()=>{
  try {
    const file=path.join(root,'dist/main/migrations/v119.js');
    assert.ok(fs.existsSync(file),'G8_COMPACT_MIGRATION_EXPORTED');
    const migration=require(file);
    assert.equal(typeof migration.migrateV119CompactHistorian,'function','G8_COMPACT_MIGRATION_EXPORTED');
    process.env.COGNIG_RUNTIME_MODE='PRODUCTION';
    const database=require(path.join(root,'dist/main/database'));
    const db=database.initDatabase(path.join(dir,'migration.db'));
    const {V120_REVERSE_SQL} = require(path.join(root, 'dist/main/migrations/v120'));
    const {finalizeMigrationBaseline} = require(path.join(root, 'dist/main/db-migrations'));
    const cycleIndexColumns = () => db.prepare('PRAGMA index_info(idx_op_cycles_node)').all().map(row => row.name);
    assert.deepEqual(cycleIndexColumns(), ['node_id', 'started_at'], 'V120_FRESH_CYCLE_INDEX');
    // 仅对本次新建的空白测试库回退。不能只改版本戳：v125 的表和触发器会残留并阻断重放。
    const {LATEST_MIGRATION_VERSION: head} = require(path.join(root, 'dist/main/db-migrations'));
    const version = () => db.pragma('user_version', {simple:true});
    assert.equal(version(), head);
    db.transaction(() => {
      for (let v = head; v > 120; --v) {
        const reverse = require(path.join(root, 'dist/main/migrations/v' + v))['V' + v + '_REVERSE_SQL'];
        assert.ok(typeof reverse === 'string' && reverse.trim(), 'missing reverse SQL for v' + v);
        db.exec(reverse);
      }
      db.exec(V120_REVERSE_SQL);
      assert.equal(db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('task_analysis_enrichments','mapping_change_proposals','ml_training_configs','evidence_definition_epochs','idx_evidence_epoch_scope') OR name GLOB 'trg_w51_*'").pluck().get(), 0);
      for (const [table, column] of [['decision_snapshots','completion_json'],['recommendations','completion_truncated'],['prediction_observations','actual_capture_method']]) {
        assert.ok(!db.pragma('table_info(' + table + ')').some(c => c.name === column), 'v119 retained ' + column);
      }
      db.pragma('user_version = 119');
    })();
    assert.equal(version(), 119);
    assert.deepEqual(cycleIndexColumns(), [], 'V120_REVERSE_MISSING_INDEX_FIXTURE');
    finalizeMigrationBaseline(db);
    // 从 v119 升级会一路迁到当前 head（v121 之后已不是 120）；守的是「升级后索引回补」，不是 head 数字。
    assert.equal(db.pragma('user_version', { simple: true }), require(path.join(root, 'dist/main/db-migrations')).LATEST_MIGRATION_VERSION, 'V120_STORED_CYCLE_INDEX_UPGRADE');
    assert.deepEqual(cycleIndexColumns(), ['node_id', 'started_at'], 'V120_STORED_CYCLE_INDEX_UPGRADE');
    const invalidCycles = new (require('better-sqlite3'))(':memory:');
    try {
      invalidCycles.exec('CREATE TABLE operation_cycles (node_id TEXT); PRAGMA user_version = 119;');
      assert.throws(() => finalizeMigrationBaseline(invalidCycles), /应用 v120.*已回滚/, 'V120_INDEX_FAILURE_ROLLBACK');
      assert.equal(invalidCycles.pragma('user_version', { simple: true }), 119, 'V120_INDEX_FAILURE_ROLLBACK');
      assert.deepEqual(invalidCycles.prepare('PRAGMA index_list(operation_cycles)').all(), [], 'V120_INDEX_FAILURE_ROLLBACK');
    } finally {
      invalidCycles.close();
    }
    console.log('PASS V120_FRESH_UPGRADE_REVERSE_ROLLBACK');
    // Q-238：按 v78 补表的无外键形态，验证 v120 不能纠正的两类旧库漂移。
    const legacyCycles = new (require('better-sqlite3'))(':memory:');
    try {
      const {migrateOldTables, MigrationError} = require(path.join(root, 'dist/main/db-migrations'));
      legacyCycles.exec(`CREATE TABLE cp_graph_nodes(node_id TEXT PRIMARY KEY);
        CREATE TABLE operation_cycles(node_id TEXT NOT NULL, started_at TEXT NOT NULL);
        INSERT INTO cp_graph_nodes VALUES ('device');
        INSERT INTO operation_cycles VALUES ('device','2026-01-01'), ('missing','2026-01-02');
        PRAGMA user_version = 119;`);
      assert.deepEqual(legacyCycles.pragma('foreign_key_check'), []);
      const rows = () => legacyCycles.prepare('SELECT * FROM operation_cycles ORDER BY started_at').all();
      const before = rows();
      const rejects = code => assert.throws(() => migrateOldTables(legacyCycles),
        error => error instanceof MigrationError && error.message.includes(code));
      rejects('Q238_CYCLE_ORPHAN');
      legacyCycles.exec('CREATE INDEX idx_op_cycles_node ON operation_cycles(started_at)');
      rejects('Q238_CYCLE_INDEX');
      assert.equal(legacyCycles.pragma('user_version', {simple:true}), 119);
      assert.deepEqual(rows(), before);
    } finally {
      legacyCycles.close();
    }
    console.log('PASS Q238_LEGACY_CYCLE_PREFLIGHT');
    const packs=require(path.join(root,'dist/services/industry-pack-service'));
    const pack=packs.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));
    packs.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='historian_field_keys'").get()){
      migration.reverseV119ForTest(db);db.pragma('user_version=118');
    }
    const ingest=(db,batch,rows)=>{for(const r of rows){
      let o=db.prepare('SELECT observation_id,value FROM historian_observations WHERE field_code=? AND sampled_at=?').get(r.fieldCode,r.sampledAt);
      if(!o){const id=db.prepare('INSERT INTO historian_observations(field_code,sampled_at,value) VALUES(?,?,?)').run(r.fieldCode,r.sampledAt,r.value).lastInsertRowid;
        o={observation_id:Number(id),value:r.value};
        db.prepare('INSERT INTO historian_samples(batch_id,field_code,sampled_at,value) VALUES(?,?,?,?)').run(batch,r.fieldCode,r.sampledAt,r.value);}
      db.prepare('INSERT INTO historian_observation_contributions VALUES(?,?,?)').run(o.observation_id,batch,r.value);
      if(r.value===o.value)db.prepare('INSERT INTO historian_observation_sources(observation_id,batch_id) VALUES(?,?)').run(o.observation_id,batch);
      else db.prepare("INSERT INTO historian_observation_conflicts(field_code,sampled_at,existing_value,incoming_value,existing_batch,incoming_batch,status) VALUES(?,?,?,?,?,?,'OPEN')")
        .run(r.fieldCode,r.sampledAt,o.value,r.value,db.prepare('SELECT MIN(batch_id) id FROM historian_observation_sources WHERE observation_id=?').get(o.observation_id).id,batch);
    }};
    const receipts=require(path.join(root,'dist/services/import-receipt-service'));
    const crypto=require('node:crypto'),field='fcc_feed_preheat_temp',at='2026-10-17T00:00:00';
    const create=name=>receipts.writeImportReceipt({fileName:name+'.csv',fileSha256:crypto.createHash('sha256').update(name).digest('hex'),rowCount:1,
      timeFrom:at,timeTo:at,status:'imported',processCode:'fcc',importedBy:'G8 migration',sourceDeclaredBy:'G8 migration',sourceDeclaredAt:new Date().toISOString()},db);
    const a=create('g8-A'),b=create('g8-B'),c=create('g8-C');
    for(const [id,value]of [[a,100],[b,100],[c,110]])db.transaction(()=>ingest(db,id,[{fieldCode:field,sampledAt:at,value}]))();
    const legacyId=db.prepare('SELECT id FROM historian_samples').get().id;
    db.prepare('UPDATE historian_samples SET id=?').run(legacyId+1000);
    const conflictBefore=JSON.stringify(db.prepare('SELECT * FROM historian_observation_conflicts ORDER BY conflict_id').all());
    const versionBefore=db.pragma('user_version',{simple:true});
    const factsBefore=db.prepare('SELECT * FROM historian_observation_contributions ORDER BY observation_id,batch_id,candidate_value').all();
    const columns=()=>db.prepare('PRAGMA table_info(historian_observations)').all().map(row=>row.name);
    db.prepare('UPDATE historian_samples SET value=999').run();
    assert.throws(()=>migration.migrateV119CompactHistorian(db),/投影/,'G8_PROJECTION_MISMATCH_BLOCKS_RETIREMENT');
    assert.ok(columns().includes('observation_id'));
    db.prepare('UPDATE historian_samples SET value=100').run();
    db.prepare('DELETE FROM historian_observation_contributions').run();
    assert.throws(()=>migration.migrateV119CompactHistorian(db),/贡献/,'G8_NO_CONTRIBUTION_BACKFILL');
    for(const fact of factsBefore)db.prepare('INSERT INTO historian_observation_contributions VALUES(?,?,?)').run(fact.observation_id,fact.batch_id,fact.candidate_value);
    const bad='2026-02-30T00:00:00';
    db.prepare('UPDATE historian_observations SET sampled_at=?').run(bad);db.prepare('UPDATE historian_samples SET sampled_at=?').run(bad);
    assert.throws(()=>migration.migrateV119CompactHistorian(db),/TIMESTAMP/,'G8_STRICT_WALL_TIME_ROLLBACK');
    assert.ok(columns().includes('observation_id'));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='historian_field_keys'").get().n,0);
    assert.equal(db.pragma('user_version',{simple:true}),versionBefore);
    db.prepare('UPDATE historian_observations SET sampled_at=?').run(at);db.prepare('UPDATE historian_samples SET sampled_at=?').run(at);
    migration.migrateV119CompactHistorian(db);
    migration.verifyV119CompactHistorian(db);
    assert.deepEqual(columns(),['field_id','sampled_second','value'],'G8_COMPACT_COLUMNS');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='historian_samples'").get().n,0,'G8_PROJECTION_RETIRED_WITHOUT_VIEW');
    assert.deepEqual(db.prepare(`SELECT f.field_code,o.sampled_second,o.value FROM historian_observations o JOIN historian_field_keys f USING(field_id)`).all(),
      [{field_code:field,sampled_second:1792195200,value:100}],'G8_CANONICAL_FACTS_CONSERVED');
    assert.deepEqual(db.prepare('SELECT batch_id FROM historian_observation_sources ORDER BY batch_id').all().map(row=>row.batch_id),[a,b]);
    assert.deepEqual(db.prepare('SELECT batch_id,candidate_value FROM historian_observation_contributions ORDER BY batch_id').all(),
      [{batch_id:a,candidate_value:100},{batch_id:b,candidate_value:100},{batch_id:c,candidate_value:110}],'G8_ALL_CANDIDATES_CONSERVED');
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM historian_observation_conflicts ORDER BY conflict_id').all()),conflictBefore,'G8_CONFLICT_AUDIT_IMMUTABLE');
    for(const table of ['historian_observation_sources','historian_observation_contributions']){
      const plan=db.prepare(`EXPLAIN QUERY PLAN SELECT field_id,sampled_second FROM ${table} WHERE batch_id=?`).all(a).map(row=>row.detail).join('\n');
      assert.match(plan,/SEARCH.*INDEX/,'G8_RECEIPT_INDEX_NO_FULL_SCAN');
    }
    assert.throws(()=>migration.reverseV119ForTest(db),/拒绝/,'G8_NONEMPTY_REVERSE_REFUSES_DATA_LOSS');
    db.prepare('DELETE FROM historian_observation_sources').run();db.prepare('DELETE FROM historian_observation_contributions').run();db.prepare('DELETE FROM historian_observations').run();
    migration.reverseV119ForTest(db);
    assert.ok(columns().includes('observation_id'),'G8_EMPTY_REVERSE_RESTORES_SCHEMA');
    console.log('PASS G8_COMPACT_MIGRATION_EXPORTED');
    console.log('PASS G8_PROJECTION_MISMATCH_BLOCKS_RETIREMENT');
    console.log('PASS G8_NO_CONTRIBUTION_BACKFILL');
    console.log('PASS G8_STRICT_WALL_TIME_ROLLBACK');
    console.log('PASS G8_CANONICAL_AND_ALL_CANDIDATES_CONSERVED');
    console.log('PASS G8_CONFLICT_AUDIT_IMMUTABLE');
    console.log('PASS G8_RECEIPT_INDEX_NO_FULL_SCAN');
    console.log('PASS G8_REVERSE_DATA_LOSS_GUARD');
    database.closeDatabase();app.exit(0);
  }catch(error){console.error('FAIL',error.stack||error);app.exit(1);}
});
