'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');

if(!process.versions.electron){
  const scratch=require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-seed-retirement-20261019');
  fs.mkdirSync(scratch,{recursive:true});
  const dir=fs.mkdtempSync(path.join(scratch,'run-'));
  const env={...process.env,G8_SEED_RETIREMENT_DIR:dir,TEMP:dir,TMP:dir};
  delete env.NODE_ENV; delete env.ELECTRON_RUN_AS_NODE;
  let code=1;
  try{
    const result=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,stdio:'inherit',windowsHide:true});
    if(result.error)throw result.error;
    code=typeof result.status==='number'?result.status:1;
  }finally{
    assert.ok(path.resolve(dir).startsWith(path.resolve(scratch)+path.sep));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250});
  }
  process.exit(code);
}

const {app}=require('electron');
const dir=process.env.G8_SEED_RETIREMENT_DIR;
app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(()=>{
  let database,passed=0,failed=0;
  const check=(name,fn)=>{try{fn();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name,e.stack||e);}};
  try{
    process.env.COGNIG_RUNTIME_MODE='DEVELOPMENT';
    database=require(path.join(root,'dist/main/database'));
    const db=database.initDatabase(path.join(dir,'seed-retirement.db'));
    const servicePath=path.join(root,'dist/tools/seed-factory/service.js');
    let factory;
    if(process.env.G8_SEED_RETIREMENT_MUTATION==='1'){
      const Module=require('node:module'),m=new Module(servicePath,module);
      let source=fs.readFileSync(servicePath,'utf8');
      const old='receiptChildren.has(table)';
      assert.ok(source.includes(old),'G8_SEED_RETIREMENT_MUTATION_ANCHOR');
      source=source.replace(old,'false');
      m.filename=servicePath;m.paths=Module._nodeModulePaths(path.dirname(servicePath));m._compile(source,servicePath);factory=m.exports.seedFactoryService;
    }else factory=require(servicePath).seedFactoryService;
    const {BUILTIN_DEMO_PACK_ID}=require(path.join(root,'dist/shared/demo-provenance'));
    const dbNow=new Date().toISOString();
    db.prepare("INSERT OR IGNORE INTO process_defs(process_code,process_name,is_builtin) VALUES('needle_coke','针状焦',1)").run();
    const packs=require(path.join(root,'dist/services/industry-pack-service'));
    const pack=packs.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));
    packs.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});
    const field='fcc_feed_preheat_temp';
    if(!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(field))throw new Error('G8_SEED_RETIREMENT_REAL_FCC_FIELD_MISSING');
    const createReceipt=(file,origin,packId)=>Number(db.prepare(`INSERT INTO historian_import_batches
      (file_name,file_sha256,row_count,status,imported_by,imported_at,process_code,data_origin,pack_id)
      VALUES(?,?,1,'imported','G8 retirement fixture',?,'fcc',?,?)`).run(file,require('node:crypto').createHash('sha256').update(file).digest('hex'),dbNow,origin,packId).lastInsertRowid);
    const builtin=createReceipt('g8-builtin.csv','SYNTHETIC_DEMO',BUILTIN_DEMO_PACK_ID);
    const seed=require('./helpers/canonical-historian-fixture');
    seed(db,{batchId:builtin,processCode:'fcc',fieldCode:field,origin:'SYNTHETIC_DEMO',readings:[{sampledAt:'2026-10-01T00:00:00',value:101}]});
    const ownBefore=db.prepare('SELECT COUNT(*) n FROM historian_raw_blocks WHERE batch_id=?').get(builtin).n;
    db.exec('CREATE TABLE test_external_receipt_ref(id INTEGER PRIMARY KEY,batch_id INTEGER REFERENCES historian_import_batches(batch_id));');
    db.prepare('INSERT INTO test_external_receipt_ref(batch_id) VALUES(?)').run(builtin);
    check('G8_SEED_RETIREMENT_UNKNOWN_EXTERNAL_FK_FAILS_CLOSED',()=>{
      assert.throws(()=>factory.retireBuiltinDemoTimeline(db),/test_external_receipt_ref/);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE batch_id=?').get(builtin).n,1);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_raw_blocks WHERE batch_id=?').get(builtin).n,ownBefore);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions WHERE batch_id=?').get(builtin).n,1);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM test_external_receipt_ref WHERE batch_id=?').get(builtin).n,1);
    });
    db.exec('DROP TABLE test_external_receipt_ref');
    const customer=createReceipt('g8-customer.csv','IMPORTED',null);
    seed(db,{batchId:customer,processCode:'fcc',fieldCode:field,readings:[{sampledAt:'2026-10-01T00:00:00',value:101}]});
    const key=db.prepare('SELECT field_id,sampled_second,value FROM historian_observations o JOIN historian_field_keys f USING(field_id) WHERE f.field_code=?').get(field);
    check('G8_SEED_FACTORY_RETIRES_OWN_RECEIPT_CHILDREN',()=>{
      assert.equal(factory.retireBuiltinDemoTimeline(db),1);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE batch_id=?').get(builtin).n,0);
      for(const table of ['historian_receipt_bindings','historian_raw_blocks','historian_observation_sources','historian_observation_contributions'])
        assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE batch_id=?`).get(builtin).n,0,`${table} own receipt child remains`);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE batch_id=?').get(customer).n,1);
      assert.deepEqual(db.prepare('SELECT field_id,sampled_second,value FROM historian_observations o JOIN historian_field_keys f USING(field_id) WHERE f.field_code=?').get(field),key);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_observation_sources WHERE batch_id=?').get(customer).n,1);
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
    });
  }catch(error){failed++;console.error('FAIL G8_SEED_RETIREMENT_SETUP',error.stack||error);}
  finally{if(database)database.closeDatabase();console.log(`G8_SEED_RETIREMENT passed=${passed} failed=${failed}`);app.exit(failed?1:0);}
});
