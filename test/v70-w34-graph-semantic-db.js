'use strict';
// Real migrated SQLite, registered quantity and pack precision readers. No plant data or sidecar.
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const root=path.resolve(__dirname,'..');
if(!process.versions.electron){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cogni-w34-sem-'));
  try {
    const env={...process.env,W34_SEM_DIR:dir,TEMP:dir,TMP:dir};delete env.ELECTRON_RUN_AS_NODE;
    const r=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,stdio:'inherit',timeout:90000,windowsHide:true});
    if(r.error)throw r.error;process.exitCode=r.status??1;
  }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:150});}
}else{
  const app=require('electron').app;
  const dir=process.env.W34_SEM_DIR;
  if(!dir)throw Error('launch with node test/v70-w34-graph-semantic-db.js');
  app.setPath('userData',dir);
  const D=p=>require(path.join(root,'dist',p));let database;
  app.whenReady().then(()=>{
    database=D('main/database');const db=database.initDatabase(path.join(dir,'test.db'));
    const seed=D('main/db-seeds-platform');seed.seedFieldTypeDimensions(db);seed.seedUnitConversions(db);seed.seedUnits(db);
    const {deriveCurrentGraphBalance}=D('services/graph-balance-inputs'),pc='w34sem',at='2026-08-01T00:00:00Z';
    db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES(?,?)').run(pc,'Synthetic mass boundary');
    for(const [id,type] of [['s','source'],['n','unit'],['t','sink']])
      db.prepare('INSERT INTO cp_graph_nodes(node_id,node_type,display_name,process_code,is_active,created_at,updated_at) VALUES(?,?,?,?,1,?,?)')
        .run(id,type,id,pc,at,at);
    for(const [id,from,to] of [['in','s','n'],['out','n','t']]){
      const code='w34sem_'+id;
      db.prepare(`INSERT INTO field_dictionary(field_code,field_name,process_code,field_category,standard_field_type,unit,
        quantity_kind,canonical_unit,value_semantics,basis_mass_or_molar,basis_dry_or_wet,mapping_status,mapping_confidence,precision_abs)
        VALUES(?,?,?,'process_metric','flow','kg/h','MASS_FLOW','kg/h','RATE','MASS','WET','APPROVED',0.8,1)`).run(code,code,pc);
      db.prepare("INSERT INTO cp_graph_edges(edge_id,from_node,to_node,edge_type,linked_flow_field_code,is_active,created_at,updated_at) VALUES(?,?,?,'material',?,1,?,?)")
        .run(id,from,to,code,at,at);
    }
    const derive=()=>deriveCurrentGraphBalance(pc,db);const good=derive();assert.equal(good.definition.equations.length,1);
    for(const [field,value,reason] of [
      ['mapping_confidence',0.79,'FLOW_FIELD_NOT_CONFIRMED'],['basis_mass_or_molar','MOLAR','FLOW_MASS_BASIS_UNCONFIRMED'],
      ['basis_mass_or_molar',null,'FLOW_MASS_BASIS_UNCONFIRMED'],['basis_dry_or_wet',null,'FLOW_DRY_WET_BASIS_UNCONFIRMED'],
    ]){
      db.exec('SAVEPOINT case_sem');try{
        db.prepare("UPDATE field_dictionary SET "+field+"=? WHERE field_code='w34sem_in'").run(value);
        const rejected=derive();assert.equal(rejected.definition,null);assert.ok(rejected.diagnostics.some(d=>d.code===reason&&d.edge_id==='in'),reason);
      }finally{db.exec('ROLLBACK TO case_sem; RELEASE case_sem');}
      assert.equal(derive().fingerprint,good.fingerprint);
    }
    db.prepare("UPDATE field_dictionary SET precision_abs=NULL WHERE field_code='w34sem_in'").run();
    db.prepare("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES('pack_instrument_precision_defaults',?)")
      .run(JSON.stringify({[pc]:[{instrument_class:'FLOW',relative_precision:0.01}]}));
    const v=derive().definition.variables.find(x=>x.term_id==='in');assert.equal(v.precision_abs,null);assert.equal(v.default_precision_relative,0.01);
    db.prepare("UPDATE field_dictionary SET basis_mass_or_molar=NULL WHERE field_code='w34sem_in'").run();
    assert.equal(derive().definition,null,'a template precision cannot invent the measurement basis'); 
    console.log('W34_SEMANTIC_SQLITE: explicit approved mass semantics, confidence threshold, nullable/molar/wet-dry rejection, and pack advisory passed');
  }).then(()=>finish(0),e=>{console.error(e);finish(1);});
  function finish(code){
    try{database?.closeDatabase();}catch(e){console.error(e);code=1;}
    app.exit(code);
  }
}
