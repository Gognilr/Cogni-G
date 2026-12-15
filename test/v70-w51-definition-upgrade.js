'use strict';
// Electron only. COGNI_W51_PREVIOUS must be a trusted built v126 source root.
// Do not pass a data directory. All databases are constructed in this run.
const assert = require('node:assert/strict');
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const Native = require('better-sqlite3');
const version = db => db.pragma('user_version', {simple:true});
const triggers = db => db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB 'trg_w51_delta_*' ORDER BY name").all().map(x=>x.name);
const marker = db => db.prepare("SELECT field_name, safe_range_max FROM field_dictionary WHERE field_code='W51_SYNTHETIC_UPGRADE'").get();
const expected = {field_name:'Synthetic upgrade marker',safe_range_max:42};
const collision = 'trg_w51_delta_field_dictionary_delete';
const wrong = 'CREATE TRIGGER '+collision+' AFTER DELETE ON field_dictionary BEGIN SELECT 1; END';
function inspect(file, check) {
  const db = new Native(file,{readonly:true,fileMustExist:true});
  try {
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
    assert.deepEqual(marker(db),expected);
    check(db);
  } finally { db.close(); }
}

app.whenReady().then(() => {
  const previous = process.env.COGNI_W51_PREVIOUS;
  assert(previous && path.isAbsolute(previous),'supply COGNI_W51_PREVIOUS');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'v70-w51-upgrade-'));
  app.setPath('userData',dir);
  const old = require(path.join(previous,'dist/main/database'));
  const product = require('../dist/main/database');
  const m = require('../dist/main/db-migrations');
  const check = require('../dist/main/migrations/evidence-definition-delta').verifyEvidenceDefinitionDelta;
  assert.notEqual(old,product);
  const latest = m.LATEST_MIGRATION_VERSION;
  const original = path.join(dir,'old.db');
  const upgraded = path.join(dir,'upgraded.db');
  const broken = path.join(dir,'collision','broken.db');
  const block = path.join(dir,'blocked','blocked.db');
  try {
    const baseline = old.initDatabase(original);
    assert.equal(version(baseline),126,'not a genuine v126 build');
    assert.deepEqual(triggers(baseline),[]);
    baseline.exec("INSERT INTO field_dictionary(field_code,field_name,safe_range_max) VALUES ('W51_SYNTHETIC_UPGRADE','Synthetic upgrade marker',42)");
    baseline.pragma('wal_checkpoint(TRUNCATE)');
    old.closeDatabase();
    const oldShape = db => { assert.equal(version(db),126); assert.deepEqual(triggers(db),[]); };
    inspect(original,oldShape);
    for(const file of [upgraded,broken,block]) {
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.copyFileSync(original,file,fs.constants.COPYFILE_EXCL);
    }
    const fresh=product.initDatabase(path.join(dir,'fresh.db'));
    assert.equal(version(fresh),latest);
    assert.deepEqual(m.getMigrationPlan(126).map(x=>x.version),[127,128,129,130,131]);
    assert.equal(triggers(fresh).length,9);
    check(fresh);
    product.closeDatabase();
    console.log('PASS fresh install; real previous build fixture');
    const live=product.initDatabase(upgraded);
    assert.equal(version(live),latest);check(live);
    assert.deepEqual(marker(live),expected);
    product.closeDatabase();
    const snaps=path.join(dir,'db-snapshots');
    const backups=()=>fs.readdirSync(snaps).filter(n=>n.startsWith('pre-upgrade-v126-to-v'+latest+'-')&&n.endsWith('.db'));
    assert.equal(backups().length,1);
    inspect(path.join(snaps,backups()[0]),oldShape);
    const again=product.initDatabase(upgraded);check(again);
    assert.deepEqual(marker(again),expected);
    product.closeDatabase();
    assert.equal(backups().length,1);
    console.log('PASS upgrade, untouched snapshot, reopen without duplicate upgrade');
    fs.writeFileSync(path.join(path.dirname(block),'db-snapshots'),'synthetic obstruction');
    assert.throws(()=>product.initDatabase(block),/升级前快照生成失败/);
    product.closeDatabase();inspect(block,oldShape);
    console.log('PASS refuse upgrade without backup');
    const bad=new Native(broken,{fileMustExist:true});
    bad.exec(wrong);
    bad.close();
    assert.throws(()=>product.initDatabase(broken),e=>e instanceof m.MigrationError && e.message.includes(collision));
    product.closeDatabase();
    inspect(broken,db=>{
      assert.equal(version(db),126);assert.deepEqual(triggers(db),[collision]);
      assert.equal(db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(collision).sql,wrong);
    });
    console.log('PASS late DDL collision rolls back earlier triggers and stamp; no data loss');
    const back=product.initDatabase(upgraded);
    back.transaction(()=>{
      back.exec(m.V131_REVERSE_SQL);
      back.exec(m.V130_REVERSE_SQL);
      back.exec(m.V129_REVERSE_SQL);
      back.exec(m.V128_REVERSE_SQL);
      back.exec(m.V127_REVERSE_SQL);
      back.pragma('user_version = 126');
    })();
    product.closeDatabase();
    inspect(upgraded,oldShape);
    const restored=old.initDatabase(upgraded);
    assert.deepEqual(marker(restored),expected);
    old.closeDatabase();
    const reapplied=product.initDatabase(upgraded);
    check(reapplied);assert.deepEqual(marker(reapplied),expected);
    console.log('PASS reverse on synthetic copy, genuine old startup, forward again');
    reapplied.exec('DROP TRIGGER '+collision+'; '+wrong);
    product.closeDatabase();
    assert.throws(()=>product.initDatabase(upgraded),/W51_DELTA_TRIGGER_MISMATCH/);
    product.closeDatabase();
    inspect(upgraded,db=>{assert.equal(version(db),latest);assert.equal(triggers(db).length,9);});
    console.log('PASS drifted same-name trigger blocks startup at current head');
  } finally {
    product.closeDatabase();old.closeDatabase();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}).then(()=>app.quit(),e=>{console.error(e);app.exit(1);});
