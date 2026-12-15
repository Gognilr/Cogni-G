'use strict';
// Q137: only named renderer IPC, actual repository SQL and native in-memory SQLite.
// No product DB, no stored files, no model or temperature lookup outside this fixture.
const assert = require('node:assert/strict'), fs = require('node:fs'), ts = require('typescript');
const db = require('better-sqlite3')(':memory:');
const repo = fs.readFileSync('src/repositories/process-repository.ts', 'utf8');
const ipc = fs.readFileSync('src/main/ipc/process.ts', 'utf8');
const start=repo.indexOf('  /** Q137: bind the instance');
const end=repo.indexOf('  /**\n   * V6.7 J53',start);
const hook=ipc.indexOf('  // Q137: an editor check');
assert(start>=0 && end>start && hook>=0,'Missing scoped reader');
const source='class ProcessRepository {\n'+repo.slice(start,end)+'\n}\n'+
  'const processRepository=new ProcessRepository();\nfunction register(){\n'+ipc.slice(hook)+'\nregister();';
const compiled=ts.transpileModule(source,{reportDiagnostics:true,compilerOptions:{
  target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}});
assert.deepEqual(compiled.diagnostics,[]);
let handler;
let current={id:7,role:'operator',username:'fixture'};
let denied=false, lookups=0, lookup=async()=>null, fallback=()=>({tsat:null});
const ctx={requireAuth(){assert.ok(current);}, currentUser(){return current;},
  assertEntityAccess:(kind,id,action)=>{assert.deepEqual([kind,id,action],['task',100,'read']); if(denied)throw Error('denied');}};
new Function('z','getDatabase','ipcMain','ctx','mlBridgeService','propLookupFromCorrelationsOnly',compiled.outputText)(
  require('zod').z,()=>db,{handle:(name,fn)=>{assert.equal(name,'process:valueSanityCheck');handler=fn;}},ctx,
  {propLookup:(...args)=>{lookups++;return lookup(...args);}},(...args)=>fallback(...args));

db.exec(`
 CREATE TABLE users(id,role,username,is_active,account_kind);
 INSERT INTO users VALUES(7,'operator','fixture',1,'human');
 CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY, process_code, task_type, data_origin, created_at, analysis_completed_at,
   pack_id, task_source,creator_user_id,responsible_user_id,executor_user_id);
 CREATE TABLE task_device_areas(id INTEGER PRIMARY KEY,task_id,area_code);
 CREATE TABLE task_process_stages(id INTEGER PRIMARY KEY,task_id,task_device_area_id,stage_code);
 CREATE TABLE task_process_units(id INTEGER PRIMARY KEY,task_id,task_process_stage_id,unit_code);
 CREATE TABLE task_process_metric_values(id INTEGER PRIMARY KEY,task_id,task_process_stage_id,task_process_unit_id,field_code,unit,
   actual_value,setpoint_value);
 CREATE TABLE task_product_result_values(task_id,field_code,actual_value_number);
 CREATE TABLE task_raw_material_metric_values(task_id,field_code,value_number);
 CREATE TABLE industrial_limits(param_code,min_value,max_value,unit,enabled);
 CREATE TABLE field_dictionary(field_code,unit,process_code,fluid,phase_hint,standard_field_type,safe_range_min,safe_range_max);
 CREATE TABLE cp_graph_nodes(node_id,node_code,process_code,parent_area_code,parent_stage_code,is_active);
 CREATE TABLE cp_graph_node_metrics(node_id,field_code);
 CREATE TABLE app_settings(setting_key,setting_value);
 INSERT INTO field_dictionary VALUES('V','°C','A','fixture',NULL,'temperature',NULL,NULL);
`);
const add = (id,v)=>{
  db.prepare("INSERT INTO analysis_tasks VALUES(?,'A','current_optimization','IMPORTED',?,?,NULL,NULL,7,NULL,NULL)")
    .run(id,id===100?'2026-03-11':'2026-03-01',id===100?null:'2026-03-05');
  db.prepare("INSERT INTO task_device_areas VALUES(?,?,'area')").run(id,id);
  db.prepare("INSERT INTO task_process_stages VALUES(?,?,?,'stage')").run(id,id,id);
  db.prepare("INSERT INTO task_process_units VALUES(?,?,?,'unit')").run(id,id,id);
  db.prepare("INSERT INTO task_process_metric_values VALUES(?,?,?,?,'V','°C',?,90)").run(id,id,id,id,v);
};
const request={task_id:100,row_id:100,field_code:'V',unit:'°C',value:90};
const call=(patch={})=>handler(null,{...request,...patch});
const check=async(level,patch={})=>{
  const r=await call(patch);
  assert.equal(r.ok,true); assert.deepEqual(r.data.scope,{...request,...patch});assert.equal(r.data.level,level);
  return r.data;
};
(async()=>{
  add(100,90);
  for(let n=1;n<=19;n++)add(n,89+n%3);
  db.exec("INSERT INTO task_product_result_values VALUES(19,'V',90); INSERT INTO task_raw_material_metric_values VALUES(19,'V',90)");
  assert.equal((await check('not_evaluated')).reason,'INSUFFICIENT_HISTORY');
  assert.equal((await handler(null,{field_code:'V',value:90})).ok,false);
  for(const patch of [{task_id:'100'},{row_id:0},{unit:''},{value:NaN},{value:Infinity},{process_code:'forged'}])
    assert.equal((await call(patch)).ok,false);
  for(const patch of [{row_id:1},{field_code:'X'},{unit:'K'}])
    assert.equal((await check('not_evaluated',patch)).reason,'SCOPE_UNAVAILABLE');
  add(20,91);
  assert.equal((await check('ok')).phaseState,'not_applicable');
  const outlier=await check('rare',{value:18});
  assert.deepEqual(outlier.detail,{median:90,mad:1,k:5});
  assert.equal((await check('rare',{value:0})).scope.value,0);
  const exceptions=[
    "UPDATE analysis_tasks SET process_code='B' WHERE id=20",
    "UPDATE analysis_tasks SET creator_user_id=8 WHERE id=20",
    "UPDATE analysis_tasks SET task_type='scale_up_deduction' WHERE id=20",
    "UPDATE analysis_tasks SET pack_id='demo' WHERE id=20",
    "UPDATE analysis_tasks SET data_origin='TEST_MANUAL' WHERE id=20",
    "UPDATE analysis_tasks SET analysis_completed_at='2026-03-11' WHERE id=20",
    "UPDATE analysis_tasks SET analysis_completed_at=NULL WHERE id=20",
    "UPDATE task_device_areas SET area_code='other' WHERE id=20",
    "UPDATE task_process_stages SET stage_code='other' WHERE id=20",
    "UPDATE task_process_units SET unit_code='other' WHERE id=20",
    "UPDATE task_process_units SET task_process_stage_id=19 WHERE id=20",
    "UPDATE task_process_metric_values SET unit='K' WHERE id=20",
    "UPDATE task_process_metric_values SET field_code='Other' WHERE id=20",
    "UPDATE task_process_metric_values SET actual_value=NULL WHERE id=20",
    "INSERT INTO task_process_metric_values VALUES(500,20,20,20,'V','°C',90,90)"
  ];
  for(const sql of exceptions) {
    db.exec('SAVEPOINT vary'); db.exec(sql);
    assert.equal((await check('not_evaluated')).reason,'INSUFFICIENT_HISTORY',sql);
    db.exec('ROLLBACK TO vary; RELEASE vary');
  }
  db.exec("UPDATE analysis_tasks SET creator_user_id=8, executor_user_id=7 WHERE id=20");
  await check('ok');
  denied=true;assert.equal((await call()).ok,false);denied=false;
  db.exec('UPDATE users SET is_active=0');assert.equal((await call()).ok,false);
  db.exec("UPDATE users SET is_active=1; UPDATE field_dictionary SET phase_hint='liquid'");
  assert.equal((await check('ok')).phaseState,'unavailable');
  assert.equal(lookups,0);
  db.exec(`INSERT INTO field_dictionary VALUES('P','MPa','A','fixture',NULL,'pressure',1,2);
    INSERT INTO cp_graph_nodes VALUES('n','unit','A','area','stage',1);
    INSERT INTO cp_graph_node_metrics VALUES('n','P'), ('n','V');`);
  lookup=async()=>{throw Error('fixture offline');};
  fallback=()=>{throw Error('fixture unavailable');};
  assert.equal((await check('ok')).phaseState,'unavailable');assert.equal(lookups,1);
  lookup=async()=>({ok:true,source:'fixture',tsat:80});
  const warning=await check('ok');
  assert.equal(warning.phaseState,'warning');assert.equal(warning.phaseWarning.result,'phase_implausible');
  const editor=fs.readFileSync('src/renderer/pages/page-task-data-editor.js','utf8');
  const begin=editor.indexOf('var _pendingSanity = null;'),end=editor.indexOf('window._doSanityReplace =',begin);
  assert(begin>=0 && end>begin);
  const status={style:{}}, field={dataset:{tdeId:'100',tdeIn:'metric',col:'actual',tdeUnit:'°C',fieldCode:'V'},value:'18',
    closest:()=>({querySelector:()=>status})};
  lookup=async()=>({ok:true,source:'fixture',tsat:10});
  const actor=current;
  const root={dataset:{},contains:el=>el===field};
  const ui={api:{process:{valueSanityCheck:params=>handler(null,params)}}};
  new Function('window','document','currentUserInfo','currentPage','currentEditTaskId','t',editor.slice(begin,end))(
    ui,{getElementById:()=>root,querySelector:()=>null},actor,'page-task-data-editor',100,s=>s);
  await ui._editorSanityBlurHandler({target:field});
  assert.match(status.textContent,/历史中少见/);
  assert.match(status.textContent,/相态提示基于估算/);
  denied=true;await ui._editorSanityBlurHandler({target:field});
  assert.match(status.textContent,/未完成/);assert.doesNotMatch(status.textContent,/少见/);denied=false;
  field.dataset.tdeUnit='K';
  await ui._editorSanityBlurHandler({target:field});
  assert.match(status.textContent,/口径无法核实/);field.dataset.tdeUnit='°C';
  console.log('PASS Q137 BLUR -> HANDLER -> REPOSITORY -> STATUS');
  lookup=async()=>({ok:true,source:'fixture',tsat:95});
  assert.equal((await check('ok')).phaseState,'checked');
  for(const mutate of [()=>{current={...current};},()=>{denied=true;},
    ()=>db.exec("UPDATE task_process_units SET unit_code='changed' WHERE id=100")]){
    let finish;
    lookup=()=>new Promise(resolve=>{finish=resolve;});
    const pending=call();
    assert.equal(typeof finish,'function');
    mutate();finish({ok:true,source:'fixture',tsat:80});
    const result=await pending;assert.equal(result.ok,false);assert.equal(result.data,undefined);denied=false;
  }
  console.log('PASS Q137 ACTUAL SCOPE',exceptions.length,'excluded groups; rights, stale, phase and zero');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.close());
