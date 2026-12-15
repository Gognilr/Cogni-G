'use strict';
// Electron only. COGNI_W43_PREVIOUS points at a trusted built v127 source tree, not a data directory.
const assert = require('node:assert/strict');
const { app } = require('electron');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const Native = require('better-sqlite3');
const version = db => db.pragma('user_version',{simple:true});
const tables = ['scaleup_morris_runs','lab_receipt_snapshots','task_knowledge_notes','lab_verifier_grants','lab_measured_cells','lab_cell_review_sources','lab_cell_reviews'];
const marker = db => db.prepare("SELECT field_name FROM field_dictionary WHERE field_code='LAB_UPGRADE_MARKER'").get().field_name;
const bad = 'trg_lab_review_immutable';
const dummy = 'CREATE TRIGGER '+bad+' BEFORE UPDATE ON field_dictionary BEGIN SELECT 1; END';
function inspect(file,expected) {
  const db = new Native(file,{readonly:true,fileMustExist:true});
  try {
    assert.equal(version(db),expected);
    assert.equal(marker(db),'synthetic marker');
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
    for(const name of tables) {
      const found=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      assert.equal(!!found,expected===131);
      if(found)assert.equal(db.prepare('SELECT COUNT(*) n FROM '+name).get().n,0);
    }
  }finally { db.close(); }
}
app.whenReady().then(()=>{
  const previous=process.env.COGNI_W43_PREVIOUS;
  assert(previous && path.isAbsolute(previous),'supply COGNI_W43_PREVIOUS');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lab-upgrade-'));
  app.setPath('userData',dir);
  const before=require(path.join(previous,'dist/main/database'));
  const product=require('../dist/main/database');
  const m=require('../dist/main/db-migrations');
  const file=path.join(dir,'lab.db');
  const conflict=path.join(dir,'collision','lab.db');
  try {
    assert.notEqual(before,product);
    const v127=before.initDatabase(file);
    assert.equal(version(v127),127);
    v127.exec("INSERT INTO field_dictionary(field_code,field_name) VALUES('LAB_UPGRADE_MARKER','synthetic marker')");
    v127.pragma('wal_checkpoint(TRUNCATE)');
    before.closeDatabase();
    inspect(file,127);
    fs.mkdirSync(path.dirname(conflict));
    fs.copyFileSync(file,conflict,fs.constants.COPYFILE_EXCL);
    const broken=new Native(conflict,{fileMustExist:true});
    broken.exec(dummy);broken.close();
    assert.deepEqual(m.getMigrationPlan(127).map(x=>x.version),[128,129,130,131]);
    assert.throws(()=>product.initDatabase(conflict),e=>e instanceof m.MigrationError && e.message.includes(bad));
    product.closeDatabase();inspect(conflict,127);
    console.log('PASS last DDL collision: no tables or grants, version and marker retained');
    product.initDatabase(file);product.closeDatabase();inspect(file,131);
    product.initDatabase(file);product.closeDatabase();inspect(file,131);
    const snaps=path.join(dir,'db-snapshots');
    const backups=fs.readdirSync(snaps).filter(s=>s.startsWith('pre-upgrade-v127-to-v131-')&&s.endsWith('.db'));
    assert.equal(backups.length,1);
    inspect(path.join(snaps,backups[0]),127);
    console.log('PASS genuine previous build → v128 → v129 → v130 → v131, one pre-upgrade backup, reopen, no generated grants or reviews');
    const clone=product.initDatabase(file);
    clone.transaction(()=>{clone.exec(m.V131_REVERSE_SQL);clone.exec(m.V130_REVERSE_SQL);clone.exec(m.V129_REVERSE_SQL);clone.exec(m.V128_REVERSE_SQL);clone.pragma('user_version=127');})();
    product.closeDatabase();inspect(file,127);
    const again=before.initDatabase(file);
    assert.equal(marker(again),'synthetic marker');before.closeDatabase();
    const converted=product.initDatabase(file);
    assert.equal(version(converted),131);
    converted.exec('DROP TRIGGER '+bad+'; '+dummy);
    product.closeDatabase();
    assert.throws(()=>product.initDatabase(file),e=>e instanceof m.MigrationError && e.message.includes(bad));
    product.closeDatabase();inspect(file,131);
    console.log('PASS synthetic reverse, v127 re-open, forward again, altered same-name trigger blocks startup');
  } finally {
    before.closeDatabase(); product.closeDatabase();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}).then(()=>app.quit(),e=>{console.error(e);app.exit(1);});
