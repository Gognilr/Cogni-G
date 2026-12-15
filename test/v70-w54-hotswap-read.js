'use strict';
// Q169: real read-only IPC listener and decision code; no transport, provider keys or capability.
const fs = require('node:fs'), assert = require('node:assert/strict'), ts = require('typescript');
const {DatabaseSync} = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec("CREATE TABLE users(id INTEGER, username TEXT, role TEXT, account_kind TEXT, is_active INTEGER);" +
  "INSERT INTO users VALUES(7,'demo','admin','human',1);" +
  "CREATE TABLE ai_routing_config(config_key TEXT, policy TEXT, interactive_provider_id TEXT," +
  "trust_escalation_threshold REAL, ood_escalation_states TEXT, updated_by TEXT);");
let loads=0, configWrites=0;
const stubs = {
  '../main/database':{getDatabase:()=>db}, '../database':{getDatabase:()=>db},
  '../main/logger':{makeLogger:()=>({})},
  '../repositories/settings-repository':{settingsRepository:{
    get(){loads++; return null;},set(){configWrites++;throw Error('unexpected write');}}},
  './local-endpoint-policy':{}, './outbound/provider-protocol':{}, './outbound/http-transport':{},
  crypto:{},os:{},
};
function compile(file, narrow) {
  const code = fs.readFileSync(file,'utf8');
  const result = ts.transpileModule(narrow ? narrow(code) : code,{fileName:file,reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true}});
  assert.deepEqual(result.diagnostics,[]);
  const out={};
  new Function('exports','require',result.outputText)(out,k=>{
    assert(Object.hasOwn(stubs,k),'unexpected import '+k);return stubs[k];
  });
  return out;
}
const repo = compile('src/repositories/routing-policy-repository.ts');
stubs['../repositories/routing-policy-repository']=stubs['../../repositories/routing-policy-repository']=repo;
const models=compile('src/services/model-config-service.ts'), m=models.modelConfigService;
stubs['./model-config-service']=stubs['../../services/model-config-service']=models;
const engine=compile('src/services/ai-orchestrator-service.ts'), orch=engine.aiOrchestratorService;
stubs['../../services/ai-orchestrator-service']=engine;
const ipc=compile('src/main/ipc/phase8.ts',s=>{
  const lo=s.indexOf("ipcMain.handle('finetune:verifyHotswap'");
  const hi=s.indexOf("ipcMain.handle('rag:rebuild'",lo);
  assert(lo>=0 && hi>lo);
  return 'export function mount(ipcMain,ctx,ipcOk,ipcErr){'+s.slice(lo,hi)+'}';
});
const actor={id:7,username:'demo',role:'admin'};
const ctx={mainWindowId:1,currentUser:()=>actor,requireAuth(){assert(actor.id);},
  requireAdmin(){assert.equal(actor.role,'admin');}};
let listener;
ipc.mount({handle(name,fn){assert.equal(name,'finetune:verifyHotswap');listener=fn;}},ctx,
  data=>({ok:true,data}),errorCode=>({ok:false,errorCode}));
function run(id='test',sender=1){
  const before=db.prepare('SELECT total_changes() AS n').get().n;
  const r=listener({sender:{id:sender}},id);
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
  assert.equal(loads,0);assert.equal(configWrites,0);
  return r;
}
const item={id:'test',name:'Test',provider_type:'local',enabled:false,is_finetuned:true,
  endpoint_url:'mock',model_name:'synthetic',base_model:'base',finetune_method:'lora',
  api_key:'never-surface',finetune_corpus_range:'never-surface'};
assert.equal(run().errorCode,'PROVIDER_NOT_READY'); // No preset creation on a cold start.
m.initialized=true;m.providers=[item];
assert.equal(run().errorCode,'HOTSWAP_VERIFY_FAILED'); // Empty config is not an instruction to initialize.
db.exec("INSERT INTO ai_routing_config VALUES('active','hybrid','original',0.6,'out_of_dist','fixture')");
assert.equal(run('test',2).errorCode,'IPC_UNAUTHORIZED_SENDER');
ctx.mainWindowId=null;assert.equal(run().errorCode,'IPC_UNAUTHORIZED_SENDER');ctx.mainWindowId=1;
actor.role='operator';assert.equal(run().errorCode,'UNAUTHORIZED');actor.role='admin';
for (const expr of ["role='operator'","account_kind='system'","is_active=0","username='different'"]) {
  db.exec('SAVEPOINT guard; UPDATE users SET '+expr);
  assert.equal(run().errorCode,'UNAUTHORIZED');
  db.exec('ROLLBACK TO guard; RELEASE guard');
}
for(const bad of [null,{},'', 'test ', 'other'])assert.equal(run(bad).errorCode,'PROVIDER_NOT_READY');
for(const bad of [{provider_type:'cloud'},{is_finetuned:'true'},{is_finetuned:false},{enabled:'false'},
                   {endpoint_url:''},{model_name:null}]) {
  m.providers=[{...item,...bad}];assert.equal(run().errorCode,'PROVIDER_NOT_READY');
}
m.providers=[item,item];assert.equal(run().errorCode,'PROVIDER_NOT_READY');m.providers=[item];
for (const [policy,limit,ood,escalate] of [['hybrid',0.6,'out_of_dist',false],['hybrid',0.99,'out_of_dist',true],
  ['hybrid',0.6,'in_dist',true],['local_only',0.99,'in_dist',false],['cloud_only',0.6,'out_of_dist',true]]) {
  db.prepare('UPDATE ai_routing_config SET policy=?, trust_escalation_threshold=?, ood_escalation_states=?').run(policy,limit,ood);
  const r=run();
  assert.deepEqual(r,{ok:true,data:{simulation_only:true,provider_id:'test',provider_name:'Test',
    is_finetuned:true,provider_enabled:false,finetune_info:{base_model:'base',finetune_method:'lora'},
    decision_will_escalate:escalate,decision_selected_provider:escalate?null:'test'}});
  const real=orch.decide({task_id:1,interactive:true,trust_score:0.9,ood_status:'in_dist'});
  assert.equal(real.will_escalate,escalate);
  assert.equal(real.selected_local_provider_id,escalate?null:'original');
  assert.equal(m.providers[0].enabled,false);
}
item.enabled=true;item.name=' Test ';const preview=run();assert.equal(preview.data.provider_enabled,true);
assert.equal(preview.data.provider_name,'Test');item.name=' ';assert.equal(run().data.provider_name,'test');
for(const expr of ["policy='unknown'","trust_escalation_threshold=NULL","ood_escalation_states='unknown'"]){
  db.exec('SAVEPOINT bad; UPDATE ai_routing_config SET '+expr);
  assert.equal(run().errorCode,'HOTSWAP_VERIFY_FAILED');db.exec('ROLLBACK TO bad; RELEASE bad');
}
assert.equal(db.prepare('SELECT updated_by FROM ai_routing_config').get().updated_by,'fixture');
db.exec('DROP TABLE ai_routing_config');assert.equal(run().errorCode,'HOTSWAP_VERIFY_FAILED');
db.exec('DROP TABLE users');assert.equal(run().errorCode,'UNAUTHORIZED');
db.close();
console.log('PASS Q169 administrator-only simulation: 5 policy paths, unchanged routing, no activation or transport');
