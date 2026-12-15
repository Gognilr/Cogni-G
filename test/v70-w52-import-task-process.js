'use strict';
// B4 + Q191. Real handler and SQLite; synthetic tasks, graph rows and session only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const source = fs.readFileSync('src/main/ipc/process.ts','utf8');
const start = source.indexOf("ipcMain.handle('process:importSubgraph'");
const end = source.indexOf('\n  });',start);
assert(start > 0 && end > start);
const js = ts.transpileModule(source.slice(start,end+6),{ compilerOptions:{target:ts.ScriptTarget.ES2020} }).outputText;
const sql = new DatabaseSync(':memory:');
sql.exec(`
CREATE TABLE users(id INTEGER PRIMARY KEY,is_active INTEGER);
CREATE TABLE user_access_scopes(user_id INTEGER,plant_code TEXT,unit_code TEXT,process_code TEXT);
INSERT INTO users VALUES(9,1),(10,1);
INSERT INTO user_access_scopes VALUES(9,NULL,NULL,'A'),(10,NULL,NULL,'B');
CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY,process_code TEXT, cycle_id INTEGER,production_batch_id TEXT);
CREATE TABLE task_raw_materials(task_id,material_type_code,material_type_name,material_batch_code,supplier_code,source_note,is_replaceable,procurement_constraint,raw_note);
CREATE TABLE task_raw_material_metric_values(task_id,field_code);
CREATE TABLE task_product_result_values(task_id,field_code);
CREATE TABLE task_process_metric_values(task_id,field_code);
CREATE TABLE task_stage_result_values(task_id,result_code);
CREATE TABLE task_process_units(task_id,unit_code);
CREATE TABLE task_device_areas(task_id,id,area_code);
CREATE TABLE task_process_stages(task_id,id,task_device_area_id,stage_code);
CREATE TABLE cp_graph_area_defs(area_code,area_name);
CREATE TABLE cp_graph_stage_defs(stage_code,stage_name);
`);
let beforeBegin;
let access = true, frozen = false, fail = false, graphReads = 0, handler;
const db = {
  prepare:q=>sql.prepare(q),
  transaction(fn) {
    const run=()=>{ beforeBegin?.();sql.exec('BEGIN IMMEDIATE');
      try { const result=fn();sql.exec('COMMIT');return result; }
      catch(e) { sql.exec('ROLLBACK');throw e; } };
    run.immediate=run;
    return run;
  }
};
const graphRepository = {
  listAllNodes(){ graphReads++;return ['A','B',null].map(code=>({
    node_id:code||'unclassified',display_name:'Synthetic',node_type:'source',process_code:code
  })); },
  listNodeMetrics(){ if(fail)throw Error('metric failure');return []; }
};
// Load the actual scope service, SQL scope predicate and error class. Only the
// database connector and unused unrelated entity methods are substituted.
const modules = {
  '../shared/entity-access-error':fs.readFileSync('src/shared/entity-access-error.ts','utf8'),
  './historian-receipt-access':fs.readFileSync('src/services/historian-receipt-access.ts','utf8'),
  './access':fs.readFileSync('src/services/production-batch-access-service.ts','utf8')
};
const loaded = {'../main/database':{getDatabase:()=>db},'../main/entity-access-guard':{}};
function linked(name){
  if(!Object.hasOwn(loaded,name)) {
    assert.ok(Object.hasOwn(modules,name),name);
    const code=ts.transpileModule(modules[name],{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    new Function('require','exports',code)(linked,loaded[name]={});
  }
  return loaded[name];
}
const {productionBatchAccessService}=linked('./access');
const {EntityAccessError}=linked('../shared/entity-access-error');
let actor={id:2,role:'admin'};
const ctx={currentUser:()=>actor,assertPositiveInt:n=>assert.equal(n,1),assertTaskAccess:()=>{if(!access)throw Error('unauthorized');}};
new Function('ipcMain','ctx','require','assertTaskValuesWritable','productionBatchAccessService','EntityAccessError',js)(
  {handle(name,fn){assert.equal(name,'process:importSubgraph');handler=fn;}},ctx,
  name=>{if(name==='../../repositories/graph-repository')return {graphRepository};
    assert.equal(name,'../../main/database');return {getDatabase:()=>db};},
  ()=>{if(frozen)throw Error('frozen');},productionBatchAccessService,EntityAccessError
);
const run = (...ids)=>handler(null,1,ids);

function reset(code,cycle,batch) {
  sql.exec('DELETE FROM task_raw_materials; DELETE FROM analysis_tasks');
  sql.prepare('INSERT INTO analysis_tasks VALUES(1,?,?,?)').run(code,cycle,batch);
}
function check(code,cycle,batch,rows) {
  const row=sql.prepare('SELECT * FROM analysis_tasks WHERE id=1').get();
  assert.deepEqual([row.process_code,row.cycle_id,row.production_batch_id],[code,cycle,batch]);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM task_raw_materials').get().n,rows);
}
reset('A',7,'batch-A');
access=false;assert.throws(()=>run('A'),/unauthorized/);access=true;
frozen=true;assert.throws(()=>run('A'),/frozen/);frozen=false;
assert.equal(graphReads,0);check('A',7,'batch-A',0);
for(const selection of [['B'],['B','unclassified'],['A','B'],['A','inactive'],['A','A']]){
  assert.equal(run(...selection).success,false,selection.join(','));
  check('A',7,'batch-A',0);
}
assert.equal(run('unclassified').success,true);check('A',7,'batch-A',1);
assert.equal(run('A','unclassified').success,true);check('A',7,'batch-A',2);
assert.equal(run('A').counts.skipped_nodes,1);check('A',7,'batch-A',2);
reset('A',null,null);
assert.equal(run('B').success,false);check('A',null,null,0);
for(const [cycle,batch] of [[7,null],[null,'batch-A']]){
  reset(null,cycle,batch);assert.equal(run('A').success,false);check(null,cycle,batch,0);
}
for(const initial of [null,'']){
  reset(initial,null,null);assert.equal(run('unclassified').success,true);check(initial,null,null,1);
  fail=true;assert.throws(()=>run('A'),/metric failure/);fail=false;check(initial,null,null,1);
  assert.equal(run('A','unclassified').success,true);check('A',null,null,2);
  assert.equal(run('B').success,false);check('A',null,null,2);
}
function denied(...ids) {
  assert.throws(()=>run(...ids),e=>e instanceof EntityAccessError && e.code==='ENTITY_ACCESS_DENIED');
}
actor={id:9,role:'operator'};
reset(null,null,null);
denied('B');denied('B','unclassified');check(null,null,null,0);
actor={id:10,role:'operator'};
denied('A');check(null,null,null,0);
assert.equal(run('B').success,true);check('B',null,null,1);
reset('A',7,'batch-A');
actor={id:9,role:'operator'};
const list=graphRepository.listAllNodes;
graphRepository.listAllNodes=()=>[{node_id:'padded',display_name:'Synthetic',node_type:'source',process_code:' A '}];
denied('padded');check('A',7,'batch-A',0);
graphRepository.listAllNodes=list;
sql.exec('UPDATE users SET is_active=0 WHERE id=9');
denied('A');check('A',7,'batch-A',0);
sql.exec('UPDATE users SET is_active=1 WHERE id=9');
// Revoke between resolving the nodes and acquiring the transaction, not before selecting.
beforeBegin=()=>{beforeBegin=undefined;sql.exec('DELETE FROM user_access_scopes WHERE user_id=9');};
denied('A','unclassified');check('A',7,'batch-A',0);
assert.equal(run('unclassified').success,true);check('A',7,'batch-A',1);
sql.exec("INSERT INTO user_access_scopes VALUES(9,NULL,NULL,'A')");
assert.equal(run('A').success,true);check('A',7,'batch-A',2);
sql.exec('DELETE FROM user_access_scopes WHERE user_id=9');
denied('A');check('A',7,'batch-A',2); // even when the node would be skipped
sql.exec('INSERT INTO user_access_scopes VALUES(9,NULL,NULL,NULL)');
reset(null,null,null);
assert.equal(run('B').success,true);check('B',null,null,1);
reset(null,null,null);
sql.exec('ALTER TABLE user_access_scopes RENAME TO unavailable_scopes');
assert.throws(()=>run('A'),/no such table/);check(null,null,null,0);
sql.close();
console.log('PASS 03-AT: live process scope, revocation, actor changes and lookup failure.');
console.log('PASS 03-AP: task process retained, no rebind of pinned tasks, stale selections and rollback.');
