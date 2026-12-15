'use strict';
// No Electron, OS notification, user database, or real clock. Use the actual compiled
// settings repository, preference service, task notification path, and idle watcher.
const assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm'), ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE app_settings(setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT)');
const seed=db.prepare('INSERT OR REPLACE INTO app_settings VALUES(?,?,NULL)');
const read=p=>fs.readFileSync(p,'utf8');
const actor={userId:3,role:'operator'};
let fail=false, shown=0, committed='RESULT_GENERATED', tick, authenticated=true, seconds=0;
const events={},locks=[],queue=[];
const logger={makeLogger:()=>({warn(){},info(){},error(){}})};
const fakes={
  '../main/database':{getDatabase:()=>{if(fail)throw Error('unavailable');return db;}},
  '../main/logger':logger,'./logger':logger,
  '../main/sandbox-mode':{getSharedUiPreference:()=>null},
  '../services/local-secret-protection':{},'../repositories/audit-repository':{},
  './runtime-mode-service':{},'../repositories/task-repository':{taskRepository:{getTaskById:()=>({task_status:committed})}},
  '../shared/enums':{TaskStatus:new Proxy({},{get:(_,k)=>k})},
  electron:{Notification:class {static isSupported(){return true;}show(){shown++;}},
    powerMonitor:{on:(name,handler)=>{events[name]=handler;},getSystemIdleTime:()=>seconds}}
};
const fakeRequire=id=>{assert(Object.hasOwn(fakes,id),id);return fakes[id];};
function compiled(name){
  const exports={};
  vm.runInNewContext(read('dist/'+name+'.js'),{exports,require:fakeRequire,
    queueMicrotask:f=>queue.push(f),setInterval:f=>{tick=f;return {unref(){}};},clearInterval(){}});
  return exports;
}
const svc=compiled('services/settings-control-service').settingsControlService;
fakes['../repositories/settings-repository']=compiled('repositories/settings-repository');
const machine=compiled('services/task-state-machine').taskStateMachine;
const idle=compiled('main/idle-lock');
const src=read('src/main/index.ts');
const callback=src.match(/readMinutes: (\(\) => \{[\s\S]*?\n      \}),\s*isAuthenticated:/);
assert(callback,'missing main readMinutes');
const js=ts.transpile('('+callback[1]+')',{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS});
const readMinutes=vm.runInNewContext(js,{require:fakeRequire,AUTO_LOCK_SETTING_KEY:idle.AUTO_LOCK_SETTING_KEY});
idle.startIdleLockWatcher({readMinutes,isAuthenticated:()=>authenticated,lock:why=>locks.push(why)});
const lock='auto_lock_minutes', notify='desktop_notifications';
function poll(s,expected){
  seconds=s;tick();assert.deepEqual(locks.splice(0),expected?['IDLE_TIMEOUT']:[]);
}
function deliver(status,expected){
  const n=shown;
  machine.scheduleStateNotification(1,'synthetic',status);
  queue.shift()();
  assert.equal(shown-n,expected);
}
const actions={},messages=[],listeners={};
const group={querySelector:()=>null,querySelectorAll:()=>buttons};
const input={value:'30',defaultValue:'30',parentElement:group,classList:{remove(){}},
  addEventListener:(name,fn)=>{listeners[name]=fn;}};
const buttons=['1','0'].map(value=>({dataset:{settingKey:notify,settingValue:value},
  parentElement:group,classList:{toggle(k,on){this[k]=on;}}}));
const save=(key,value)=>({ok:true,data:svc.setPublicPreference(actor,key,value)});
const ui={document:{addEventListener(){},getElementById:id=>id==='settingAutoLock'?input:null},
  icon:()=>'',escapeHtml:x=>x,t:x=>x,gwRegisterActions:map=>Object.assign(actions,map),
  gwAction:Object.assign(()=>'',{on:()=>''}),showToast:(_,type)=>messages.push(type),
  api:{settingsControl:{setPreference:save}}};
ui.window=ui;
vm.runInNewContext(read('src/renderer/pages/page-settings.js'),ui);
ui._settingsBindSecurityMultiListeners();
const render=()=>ui.renderSecuritySection(svc.listPublicPreferences(actor));
async function run(){
  assert.match(render(),/id="settingAutoLock"[^>]*value="30"/);
  poll(1799,false);poll(1800,true);
  deliver('RESULT_GENERATED',1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM app_settings').get().n,0);
  authenticated=false;poll(10000,false);events.suspend();assert.deepEqual(locks,[]);authenticated=true;
  // Legacy preferences are not effective model requests or deletion policies.
  seed.run('default_api_timeout','521');seed.run('data_retention_days','1685');
  const original=ui.gwAction;
  ui.gwAction=Object.assign((op,arg)=>'data-action="'+op+'" data-arg="'+arg+'"',{on:()=>''});
  ui.currentUserInfo={role:'operator'};
  assert.match(render(),/请联系管理员/);assert.doesNotMatch(render(),/data-arg="model_config"/);
  ui.currentUserInfo={role:'admin'};
  const panel=render();
  assert.match(panel,/data-action="settings.switchTab" data-arg="model_config"/);
  assert.match(panel,/单位为毫秒/);assert.match(panel,/不会触发自动删除/);
  assert.doesNotMatch(panel,/settingRetention|settingApiTimeout|521|1685/);
  assert.equal(actions['settings.retentionChange'],undefined);
  assert.equal(svc.getPublicPreference(actor,'default_api_timeout'),'521');
  assert.equal(svc.getPublicPreference(actor,'data_retention_days'),'1685');
  const router=ui.switchSettingsTab;
  let destination;
  ui.switchSettingsTab=target=>{destination=target;};
  actions['settings.switchTab']('model_config');
  assert.equal(destination,'model_config');
  ui.switchSettingsTab=router;ui.gwAction=original;
  console.log('PASS Q168 EXISTING MODEL ROUTE NO FALSE RETENTION');
  for(const [raw,n] of [['01',1],['1',1],['240',240],['0',0]]){
    seed.run(lock,raw);
    assert.equal(svc.getPublicPreference(actor,lock),String(n));
    assert.equal(svc.listPublicPreferences(actor)[lock],String(n));
    if(n)poll(n*60-1,false);
    poll(n?n*60:99999,!!n);
    events['lock-screen']();events.suspend();
    assert.deepEqual(locks.splice(0),n?['SYSTEM_LOCK_SCREEN','SYSTEM_SUSPEND']:[]);
  }
  for(const raw of ['-1','1.5','241','broken','']){
    seed.run(lock,raw);seed.run(notify,raw);
    assert.match(render(),/不会自动锁定/);assert.match(render(),/暂不发送/);
    poll(99999,false);deliver('RESULT_GENERATED',0);
    assert.throws(()=>svc.setPublicPreference(actor,lock,raw));
    assert.throws(()=>svc.setPublicPreference(actor,notify,raw));
    assert.equal(fakes['../repositories/settings-repository'].settingsRepository.get(lock),raw);
  }
  seed.run(lock,'30');seed.run(notify,'1');
  machine.scheduleStateNotification(1,'synthetic','RESULT_GENERATED');
  const pending=actions['settings.setToggle'](buttons[1]);
  assert(buttons.every(b=>b.disabled)); assert.deepEqual(messages,[]);
  await pending;queue.shift()();assert.equal(shown,1);
  assert.equal(buttons[1].classList['btn-primary'],true);
  assert.equal(svc.getPublicPreference(actor,notify),'0');
  committed='ANALYSIS_FAILED';deliver(committed,0);
  await actions['settings.setToggle'](buttons[0]);deliver(committed,1);
  deliver('RESULT_GENERATED',0);
  committed='ARCHIVED';deliver(committed,0);
  committed='AWAITING_EXPERT_DECISION';deliver('RESULT_GENERATED',1);
  input.value='1';await listeners.change();poll(59,false);poll(60,true);
  assert.deepEqual(messages.splice(0),['success','success','success']);
  for(const value of ['-1','01','241','1.1','']){
    input.value=value;await listeners.change();assert.equal(input.value,'1');
    assert.deepEqual(messages.splice(0),['error']);
  }
  for(const reject of [()=>({ok:false}),()=>undefined,()=>Promise.reject(Error('offline'))]){
    ui.api.settingsControl.setPreference=reject;
    input.value='0';await listeners.change();assert.equal(input.value,'1');
    await actions['settings.setToggle'](buttons[1]);
    assert.equal(buttons[0].classList['btn-primary'],true);
    assert.deepEqual(messages.splice(0),['error','error']);
    assert(!input.disabled && buttons.every(b=>!b.disabled));poll(60,true);
  }
  fail=true;
  poll(99999,false);deliver('RESULT_GENERATED',0);
  const unavailable=ui.renderSecuritySection({_securityReadFailed:true});
  assert.match(unavailable,/状态未知/);assert.doesNotMatch(unavailable,/settingAutoLock|data-setting-key="desktop_notifications"/);
  fail=false;poll(60,true);
  console.log('Q168 notification commit/recheck, idle clock, K5 invalid/disabled, control receipts passed');
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{idle.stopIdleLockWatcher();db.close();});
