'use strict';
// 真壳层按 index.html 顺序执行；合成字典、权限回执与 IPC，不打开真实许可或持久化数据。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const old = {field_code:'TEST', field_name:'旧字段', unit:'kg', precision_abs:0.1, safe_range_min:1, safe_range_max:9};
const next = {...old, field_name:'新字段', unit:'g', precision_abs:0.001, safe_range_min:0, safe_range_max:11};
const ok = data => ({ok:true,data});
const pack = {file:'sample.cgpack',manifest:{process_code:'TEST_P',pack_name:'临时测试'}};
const read = file => fs.readFileSync(path.join(__dirname,'../src/renderer',file+'.js'),'utf8');
const scripts = ['format-quantity','app','pages/ui-components','pages/page-decision-center',
  'pages/page-process-graph','pages/onboarding-wizard'].map(f=>new vm.Script(read(f),{filename:f}));

function fixture(rows=[old]) {
  const controls={}, changes=[], messages=[];
  const state={rows, reads:0, deny:false, blocked:false};
  const no=()=>{};
  const doc={readyState:'loading',addEventListener:no,createElement:()=>({style:{}}),
    getElementById:id=>controls[id]||null,querySelectorAll:()=>[],body:{appendChild:no}};
  const write = (rows,data) => {
    if(state.deny) return {ok:false,errorCode:'UNAUTHORIZED'};
    if(state.blocked) return ok({blocked:true});
    state.rows=rows;
    return ok(data);
  };
  const loadPack = async () => write([next],{manifest:pack.manifest});
  const ui=vm.createContext({document:doc,t:x=>x,icon:()=>'',addEventListener:no,
    GwFeatureModules:{processGraphState:{get:()=>null}},console,
    api:{dict:{listFields:async()=>{state.reads++;return ok(state.rows);},
      upsertField:async f=>write([f],f),deleteField:async()=>write([],undefined)},
      pack:{import:loadPack,importBundled:loadPack,listBundled:async()=>ok([pack])}}});
  ui.window=ui;
  for (const script of scripts) script.runInContext(ui);
  Object.assign(ui,{_pgRequestEditToken:async()=>'synthetic',requestCapabilityToken:async()=>'synthetic',
    withCapability:async(k,m,cb)=>cb('synthetic'),currentUserInfo:{role:'admin'},moduleEnabled:()=>false,
    showModal:no,closeModal:no,showToast:(text,type)=>messages.push(type),
    showConfirmModal:(_,fn)=>{state.confirm=fn;},_pgLoadProcessFilter:no,_pgLoadAndRender:no,_pgDictLoadFields:no});
  ui.onQuantityDictChange(reason=>{if(reason==='invalidated')changes.push(reason);});
  async function edit(isEdit=true) {
    ui._pgFieldEditCode=isEdit?'TEST':null;
    const input={Code:'TEST',Name:next.field_name,Unit:next.unit,Precision:'0.001',SafeMin:'0',SafeMax:'11'};
    for (const [key,value] of Object.entries(input)) controls['pgDictFld'+key]={value};
    await ui.pgDictSaveFieldEditor();
  }
  async function wizard() {
    await ui.onboardingOpen();await ui._owSelectPack(pack.file);await ui._owDoImportPack();
  }
  const warm=()=>Promise.all([ui.ensureFieldMeta(),ui.gwFieldLabelInit(),ui.ensureQuantityDictLoaded(),ui._loadRejectionFieldDict()]);
  function check(row) {
    const f=ui.resolveField('TEST'), bounds=ui.fieldSafeRange('TEST');
    const opts=ui._rjFieldOptionsHtml('TEST');
    assert.deepEqual([f.name,f.unit,bounds.min,bounds.max,ui.gwFieldLabel('TEST'),
      ui.formatQuantity('TEST',1.23456,{appendUnit:true}),opts.includes('旧字段'),opts.includes('新字段')],
      row?[row.field_name,row.unit,row.safe_range_min,row.safe_range_max,row.field_name,
        row===old?'1.2 kg':'1.235 g',row===old,row===next]:['TEST','',null,null,'TEST','1.23',false,false]);
  }
  return {ui,state,edit,warm,check,changes,messages,wizard};
}

for(const op of ['create','edit','delete','file','bundled','wizard']){
  test('W6-1 四读口：'+op, async()=>{
    const h=fixture(op==='create'?[]:[old]), u=h.ui;
    await h.warm();h.check(op==='create'?null:old);
    if(op==='create'||op==='edit') await h.edit(op==='edit');
    if(op==='delete'){ u.pgDictDeleteField('TEST');await h.state.confirm(); }
    if(op==='file') await u.pgDoImportPack('{}',false);
    if(op==='bundled') await u.pgDoImportBundled(pack.file,false);
    if(op==='wizard') await h.wizard();
    assert.equal(h.state.rows[0]?.field_name,op==='delete'?undefined:'新字段');
    await h.warm();h.check(op==='delete'?null:next);assert.equal(h.changes.length,1);
  });
}

test('W6-1 被拒或冲突阻断不清空有效字典，不误报导入成功',async()=>{
  const h=fixture();await h.warm();const n=h.state.reads;
  h.state.deny=true;
  await h.edit();h.ui.pgDictDeleteField('TEST');await h.state.confirm();
  h.state.deny=false;h.state.blocked=true;
  await h.ui.pgDoImportPack('{}',false);await h.ui.pgDoImportBundled(pack.file,false);await h.wizard();
  await h.warm();h.check(old);
  assert.equal(h.messages.includes('success'),false);
  assert.equal(h.changes.length,0);assert.equal(h.state.reads,n);
});

for(const late of ['success','error']){
  test('W6-1 失效前在途响应不得回填：'+late,async()=>{
    const h=fixture(), dict=h.ui.api.dict, list=dict.listFields;
    let release;
    const gate=new Promise(done=>{release=done;});
    dict.listFields=async()=>{await gate;if(late==='error')throw Error('late');return ok([old]);};
    const prior=h.warm();await new Promise(setImmediate);
    dict.listFields=list;
    await h.edit();const current=h.warm();await new Promise(setImmediate);
    release();await Promise.all([prior,current]);h.check(next);
  });
}

for(const failure of ['error','unavailable']){
  test('W6-1 字典读取失败后下次预热重试：'+failure,async()=>{
    const h=fixture(), dict=h.ui.api.dict, list=dict.listFields;
    await h.warm();await h.edit();
    dict.listFields=async()=>{
      if(failure==='error')throw Error('temporary');
      return {ok:false,errorCode:'DICT_LIST_FAILED'};
    };
    await h.warm();h.check(null);
    dict.listFields=list;
    await h.warm();h.check(next);
  });
}
