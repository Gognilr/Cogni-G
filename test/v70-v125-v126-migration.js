'use strict';
// Exact staged migration proof; every database below is synthetic and runner-local.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const mode = process.env.COGNI_V7_MIGRATION_MODE;
const scratch = process.env.COGNI_V7_MIGRATION_SCRATCH;
const source = process.env.COGNI_V7_MIGRATION_ROOT;
assert.ok(mode === 'baseline' || mode === 'verify', 'select baseline or verify');
assert.ok(scratch && /^cognig-v7-migration-[a-zA-Z0-9-]+$/.test(path.basename(scratch)) && fs.existsSync(scratch), 'use only a disposable runner directory');
assert.ok(source && fs.existsSync(path.join(source, 'dist', 'main', 'database.js')));
const dist = (...parts) => path.join(source, 'dist', ...parts);
const baselinePath = path.join(scratch, 'baseline.db');
const brokenPath = path.join(scratch, 'broken.db');
const broken125 = path.join(scratch, 'broken-125.db');
const blocked = path.join(scratch, 'no-upgrade-snapshot', 'old.db');
const legacyId = path.join(scratch, 'observation-id.json');
const hasColumn = db => db.prepare('PRAGMA table_info(prediction_observations)').all().some(row => row.name === 'actual_capture_method');
const evidenceTable = db => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='evidence_definition_epochs'").get());
const userVersion = db => db.pragma('user_version', { simple: true });
function createLegacyObservation(db) {
  const name='Synthetic migration observer', code='synthetic_v126_quality', pc='synthetic_v126';
  const uid=Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('v126_admin',?,'test-only','admin')").run(name).lastInsertRowid);
  const actor={userId:uid,name,role:'admin'};
  require(dist('services','governance-service')).governanceService.grantAccess(actor,uid,'MODEL_TRAINER',
    {action:'CREATE',resource_type:'MODEL_VALIDATION',resource_id:'*',scope:{process_code:pc}});
  db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run(code,'Synthetic observation quality');
  const snapshot=JSON.stringify({schema_version:1,measurements:[]});
  const hash=crypto.createHash('sha256').update(snapshot).digest('hex');
  const candidate=Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES (?,'FEEDBACK','synthetic',?,?,'consumed',?)").run(pc,snapshot,hash,name).lastInsertRowid);
  const cfg=JSON.stringify({feature_field_codes:[code],target_field_codes:[code]});
  const validation=JSON.stringify({passed:true,dataset_sha256:hash});
  const paths=JSON.stringify({snapshot_path:'/synthetic/snapshot.json',artifact_paths:{model_meta:'/synthetic/meta.json',scaler:'/synthetic/scaler.pkl',models:['/synthetic/model.pkl']}});
  const metrics=JSON.stringify({status:{[code]:{r2:0.9,validation_available:true,validation_mode:'kfold_random',skill_score:0.9}},version:{version_id:1,training_run_id:'synthetic-v126',sample_count:1,target_count:1,snapshot_path:'/synthetic/snapshot.json',artifact_paths:{model_meta:'/synthetic/meta.json',scaler:'/synthetic/scaler.pkl',models:['/synthetic/model.pkl']}}});
  const run=Number(db.prepare("INSERT INTO model_training_runs (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name) VALUES (?,?,'LOCAL_TRAINING','synthetic-v126',?,?,?,?,?,?,'validated',?,?)").run(candidate,pc,cfg,snapshot,hash,metrics,validation,paths,uid,name).lastInsertRowid);
  const model=require(dist('services','model-registry-service')).modelRegistryService.registerCandidate(run,actor);
  const obs=require(dist('services','prediction-observation-service')).predictionObservationService;
  const p=obs.recordPrediction({model_registry_id:model.id,target_field_code:code,predicted_value:55,predicted_lower:40,predicted_upper:60},name);
  obs.recordActual(p.id,{actual_value:42,actual_unit:'%'},name);
  fs.writeFileSync(legacyId,JSON.stringify(p.id));
}
app.whenReady().then(() => {
  const userData=path.join(scratch,'electron-'+mode);fs.mkdirSync(userData,{recursive:true});app.setPath('userData',userData);
  const database=require(dist('main','database'));
  const loadDb=filename=>{database.initDatabase(filename);return database.getDatabase();};
  try {
    if(mode==='baseline'){
      assert.ok(!fs.existsSync(baselinePath)&&!fs.existsSync(brokenPath));
      const old=loadDb(baselinePath);
      assert.equal(userVersion(old),124);assert.equal(hasColumn(old),false);assert.equal(evidenceTable(old),false);
      createLegacyObservation(old);
      old.pragma('wal_checkpoint(TRUNCATE)');database.closeDatabase();
      fs.copyFileSync(baselinePath,brokenPath);
      fs.copyFileSync(baselinePath,broken125);
      fs.mkdirSync(path.dirname(blocked));
      fs.copyFileSync(baselinePath,blocked);
      fs.writeFileSync(path.join(path.dirname(blocked),'db-snapshots'),'synthetic directory obstruction');
      const collision=loadDb(broken125);
      // Break package 125 after its table has been created. The table must roll back too.
      collision.exec('CREATE INDEX idx_evidence_epoch_scope ON prediction_observations(id)');
      collision.pragma('wal_checkpoint(TRUNCATE)'); database.closeDatabase();
      const broken=loadDb(brokenPath);
      broken.exec('ALTER TABLE prediction_observations ADD COLUMN actual_capture_method INTEGER');
      broken.pragma('wal_checkpoint(TRUNCATE)');database.closeDatabase();
      console.log('Prepared real v124 old-product fixture and separate schema-failure copy');
    }else{
      const migrations=require(dist('main','db-migrations'));
      assert.deepEqual(migrations.getMigrationPlan(124).map(x=>x.version),[125,126,127,128,129,130,131]);
      const Native=require(path.join(source,'node_modules','better-sqlite3'));
      const id=JSON.parse(fs.readFileSync(legacyId,'utf8'));
      const checkOld = filename => {
        const original=new Native(filename,{readonly:true,fileMustExist:true});
        try {
          assert.equal(userVersion(original),124); assert.equal(hasColumn(original),false); assert.equal(evidenceTable(original),false);
          assert.equal(original.prepare('SELECT actual_value FROM prediction_observations WHERE id=?').get(id).actual_value,42);
          assert.deepEqual(original.pragma('foreign_key_check'),[]);
          assert.equal(original.pragma('integrity_check',{simple:true}),'ok');
        } finally { original.close(); }
      };
      checkOld(baselinePath);
      const old=loadDb(baselinePath);
      assert.deepEqual(old.pragma('foreign_key_check'),[]);
      const backups = path.join(scratch,'db-snapshots');
      const pre=fs.readdirSync(backups).filter(n=>n.startsWith('pre-upgrade-v124-to-v131-')&&n.endsWith('.db'));
      assert.equal(pre.length,1);checkOld(path.join(backups,pre[0]));
      assert.equal(userVersion(old),131);assert.equal(evidenceTable(old),true);assert.equal(hasColumn(old),true);
      const row=old.prepare('SELECT actual_value,actual_unit,actual_capture_method FROM prediction_observations WHERE id=?').get(id);
      assert.deepEqual([row.actual_value,row.actual_unit,row.actual_capture_method],[42,'%','UNKNOWN']);
      database.closeDatabase();
      const again=loadDb(baselinePath);
      assert.equal(userVersion(again),131);
      assert.equal(again.prepare('SELECT actual_capture_method FROM prediction_observations WHERE id=?').get(id).actual_capture_method,'UNKNOWN');
      assert.equal(fs.readdirSync(backups).filter(n=>n.startsWith('pre-upgrade-v124-to-v131-')).length,1);
      database.closeDatabase();
      assert.throws(()=>loadDb(blocked),/升级前快照生成失败/);
      database.closeDatabase();checkOld(blocked);
      assert.throws(()=>loadDb(broken125),/应用 v125.*idx_evidence_epoch_scope/);
      database.closeDatabase();checkOld(broken125);
      console.log('LOCK-D SNAPSHOT intact v124; no-backup stop; failed v125 rolled back table and stamp; reopen stable');
      const fresh=loadDb(path.join(scratch,'fresh.db'));
      assert.equal(userVersion(fresh),131);assert.equal(evidenceTable(fresh),true);assert.ok(hasColumn(fresh));database.closeDatabase();
      assert.throws(()=>loadDb(brokenPath), /V126_PREDICTION_ACTUAL_CAPTURE_SCHEMA_INCOMPLETE|v126/);
      database.closeDatabase();
      const broken=new Native(brokenPath,{readonly:true,fileMustExist:true});
      try{
        assert.equal(userVersion(broken),125,'failed v126 must not stamp its version');
        assert.equal(evidenceTable(broken),true,'v125 is a separate committed package');
        const row=broken.prepare('SELECT actual_value FROM prediction_observations WHERE id=?').get(id);
        assert.equal(row.actual_value,42);
        assert.deepEqual(broken.pragma('foreign_key_check'),[]);
        assert.equal(broken.pragma('integrity_check',{simple:true}),'ok');
      }finally{broken.close();}
      console.log('v124->125->126->127->128->129->130->131, fresh v131, old UNKNOWN preserved, failed v126 retained v125 and unchanged value');
    }
    app.exit(0);
  }catch(error){console.error(error);app.exit(1);}
  finally{database.closeDatabase();}
}).catch(error=>{console.error(error);app.exit(1);});
