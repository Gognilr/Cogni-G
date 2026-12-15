'use strict';
/* W5-1 Q193: page source and synthetic IPC only, not a model authorization test. */
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert/strict');
const page = fs.readFileSync(path.resolve(__dirname, '../src/renderer/pages/page-ml-monitor.js'), 'utf8');
function block(start, stop) {
  const i = page.indexOf(start), j = page.indexOf(stop, i);
  assert(i >= 0 && j > i, start);
  return page.slice(i, j);
}
const sections = block('window.mlOnProcessChange = async function', 'function _mlTrainingSourceLabel') +
  block('function _mlGovernanceGate(', 'var _mlLedgerSeq');
function state() {
  const gates = { DATA:true, TIME_HOLDOUT:true, BATCH_HOLDOUT:true, OOD:true,
    ENGINEERING_TOLERANCE:true, SHADOW:true, D1_BACKTEST:true, D1_FORMAL:true, CURRENT_SHADOW:true };
  const row = { id:7, process_code:'A', status:'active', model_version:'model#7' };
  const record = { model_registry_id:7, qualification_status:'QUALIFIED', engineering_complete:true,
    evidence_complete:true, missing_evidence:[], gate_results:gates };
  const ok = data => ({ok:true, data});
  const registry = { listTrainingReceipts: () => ok([]), list: () => ok([row]) };
  const qualification = { listLatest: () => ok({7:record}),
    readinessProgress: () => ok({model_registry_id:7,process_code:'A',thresholds_frozen:false,total_verified:11}) };
  const api = { modelRegistry:registry, modelQualification:qualification };
  let el = {innerHTML:''};
  const identity = value => String(value);
  const ctx = { api, document:{getElementById:k=>k==='mlGovernanceList'?el:null}, currentUserInfo:{id:1,role:'admin'},
    _mlCurrentProcessCode:'A', _mlGovernanceRows:[], _mlPendingExcel:null, _mlExcelRevision:0,
    _mlShowAppliedSchemaHint(){}, mlRefreshTrainStatus(){}, mlRefreshReadiness(){},
    gwAction:identity, _mlLifecycleAdmin:()=>true, escapeHtml:identity, icon:identity, formatUtcDate:identity,
    t:(key,params)=>params?key.replace('{done}',params.done):key, productionStatusBadge:(code,label)=>code+':'+label };
  ctx.window = ctx;
  vm.runInNewContext(sections,ctx);
  return {gates,row,record,registry,qualification,ctx,ok, refresh:ctx.mlRefreshModelGovernance,
    render:async()=>{await ctx.mlRefreshModelGovernance();return el.innerHTML;}, element:()=>el,
    replace:()=>{el={innerHTML:'other'};}};
}
async function run() {
  let failures = 0, count = 0;
  async function check(name,fn) {
    ++count;
    try { await fn(state()); } catch(e) { ++failures; console.error('FAIL',name, String(e.message).slice(0,110)); }
  }
  await check('active is not a runtime permit', async s=>{
    const html=await s.render(); assert(!html.includes('允许进入正式建议链'));
    assert(html.includes('CONDITIONAL:最近评估合格，使用时须复核'));
    assert(html.includes('当前已核验标签合计 11 条')); assert.equal(s.ctx._mlModelRow(7),s.row);
  });
  for(const missing of [null,undefined,['待核实']]) await check('missing list is explicit',async s=>{
    s.record.missing_evidence=missing; const html=await s.render();
    assert(!html.includes('CONDITIONAL:'));assert(html.includes('资格证据不完整'));
  });
  for(const formal of [false,undefined,'true']) await check('waiver is not formal D1',async s=>{
    s.gates.D1_FORMAL=formal;
    assert(!(await s.render()).includes('CONDITIONAL:'));
  });
  await check('multiple active versions are not conditional',async s=>{
    s.registry.list=()=>s.ok([s.row,{...s.row,id:8}]);
    s.qualification.listLatest=()=>s.ok({7:s.record,8:{...s.record,model_registry_id:8}});
    const html=await s.render();assert(html.includes('资格证据不完整'));assert(!html.includes('CONDITIONAL:'));
  });
  await check('approved is not active',async s=>{
    s.row.status='approved'; const html=await s.render();
    assert(html.includes('BLOCKED:已批准，未激活')); assert(!html.includes('允许进入正式建议链'));
  });
  for (const key of ['evidence_complete','engineering_complete','DATA','SHADOW','CURRENT_SHADOW','D1_BACKTEST']) {
    await check('incomplete '+key,async s=>{
      if (key in s.record) s.record[key]=false; else s.gates[key]='false';
      const html=await s.render(); assert(html.includes('资格证据不完整'));assert(!html.includes('已取得资格'));
    });
  }
  await check('missing record is distinct from null',async s=>{
    s.qualification.listLatest=()=>s.ok({});
    assert((await s.render()).includes('读取资格记录失败'));assert.equal(s.ctx._mlModelRow(7),null);
    s.qualification.listLatest=()=>s.ok({7:null});assert((await s.render()).includes('BLOCKED:尚未评估'));
  });
  await check('wrong model or wrong progress process',async s=>{
    s.record.model_registry_id=8;assert((await s.render()).includes('读取资格记录失败'));
    s.record.model_registry_id=7;s.qualification.readinessProgress=()=>s.ok({model_registry_id:7,process_code:'B',total_verified:99});
    const html=await s.render(); assert(html.includes('资格进度读取失败'));assert(!html.includes('合计 99'));
  });
  await check('registry errors, duplicates and cross-process',async s=>{
    for (const data of [null,[s.row,s.row],[{...s.row,process_code:'B'}]]) {
      s.registry.list=()=>s.ok(data);const html=await s.render();
      assert(html.includes('读取模型注册表失败')); assert(!html.includes('model#7'));assert(!html.includes('暂无已注册'));
    }
  });
  await check('error and true zero distinct; healthy receipts remain usable',async s=>{
    const receipt={id:2,process_code:'A',registrable:true,status:'completed',training_run_id:'runA'};
    s.registry.list=()=>s.ok([]);
    for (const result of [null,{ok:false},s.ok([{...receipt,process_code:'B'}]),s.ok('bad')]){
      s.registry.listTrainingReceipts=()=>result;const html=await s.render();
      assert(html.includes('训练收据读取失败'));assert(!html.includes('当前工艺还没有训练收据'));assert(!html.includes('runA'));
    }
    s.registry.listTrainingReceipts=()=>s.ok([receipt]);assert((await s.render()).includes('ml.registerCandidate'));
    receipt.registrable='false';assert(!(await s.render()).includes('ml.registerCandidate'));
    s.registry.listTrainingReceipts=()=>s.ok([]);assert((await s.render()).includes('当前工艺还没有训练收据'));
  });
  for (const edge of ['process','actor','same-user-relogin','host','newer-success','newer-error']){
    await check('late '+edge,async s=>{
      let finish,started;
      const ready=new Promise(resolve=>{started=resolve;});
      s.qualification.readinessProgress=()=>new Promise(resolve=>{finish=resolve;started();});
      const old=s.refresh(); await ready;
      const first=s.element();
      if (edge==='process') { s.registry.list=()=>s.ok([]);await s.ctx.mlOnProcessChange('B'); }
      if (edge==='actor') s.ctx.currentUserInfo.id=2;
      if (edge==='same-user-relogin') s.ctx.currentUserInfo={id:1,role:'admin'};
      if (edge==='host') s.replace();
      if (edge.startsWith('newer-')) { s.registry.list=()=>edge==='newer-success'?s.ok([]):null;await s.refresh(); }
      finish(s.ok({model_registry_id:7,process_code:'A',total_verified:22}));await old;
      assert(!first.innerHTML.includes('model#7'));assert(!s.element().innerHTML.includes('model#7'));assert.equal(s.ctx._mlModelRow(7),null);
    });
  }
  // J38: button, receipt identity and visible session only. No registry service or actual authorization.
  const receipt={id:2,training_run_id:'r2',process_code:'A',status:'validated',registered_model_id:null,registrable:true};
  const candidate={id:9,training_run_evidence_id:2,training_run_id:'r2',process_code:'A',model_version:'mA',
    dataset_sha256:'a'.repeat(64),evidence_sha256:'b'.repeat(64),status:'candidate'};
  async function prepared(s,empty=true) {
    const log=[],calls=[],button={disabled:false},ctx=s.ctx;
    ctx.currentPage='page-ml-monitor';ctx.mlMonitorTab='governance';
    ctx._mlLifecycleAdmin=()=>ctx.currentUserInfo?.role==='admin';
    ctx.showToast=(m,k)=>log.push(k);ctx.gwApiErr=(_r,txt)=>txt;
    if(empty)s.registry.list=()=>s.ok([]);
    s.registry.listTrainingReceipts=()=>s.ok([receipt]);
    s.registry.registerCandidate=id=>new Promise((resolve,reject)=>calls.push({id,resolve,reject}));
    s.element().contains=el=>el===button;
    assert((await s.render()).includes('ml.registerCandidate'));
    return {log,calls,button,click:(id=2,el=button)=>ctx.mlRegisterCandidate(id,el)};
  }
  for(const invalid of [null,{ok:true},{ok:'true',data:candidate},{ok:true,errorCode:'failed',data:candidate},
    ...[{id:0},{training_run_evidence_id:1},{training_run_id:'other'},{process_code:'B'},
      {model_version:''},{evidence_sha256:'x'},{dataset_sha256:''},{status:'madeup'}].map(update=>({ok:true,data:{...candidate,...update}})),
    'throw']) await check('registration not confirmed',async s=>{
    const b=await prepared(s);const op=b.click();
    if(invalid==='throw')b.calls[0].reject(Error('not displayed'));else b.calls[0].resolve(invalid);
    await op;assert.deepEqual(b.log,['warning']);assert(b.button.disabled);
    await b.click();assert.equal(b.calls.length,1);
  });
  for(const status of ['candidate','validated','approved','active','retired'])await check('registered '+status,async s=>{
    const b=await prepared(s,status==='candidate');
    for(const id of [0,9,'2bad',null]){const ignored=b.click(id);assert.equal(b.calls.length,0);await ignored;}
    const unrelated=b.click(2,{});assert.equal(b.calls.length,0);await unrelated;
    const op=b.click('2'),twice=b.click();assert.deepEqual(b.calls.map(c=>c.id),[2]);await twice;
    b.calls[0].resolve(s.ok({...candidate,status}));await op;assert.deepEqual(b.log,['success']);
  });
  await check('denied registration',async s=>{
    const b=await prepared(s);const op=b.click();b.calls[0].resolve({ok:false});await op;
    assert.equal(b.button.disabled,false);assert.deepEqual(b.log,['error']);
    s.ctx.currentUserInfo.role='operator';assert(!(await s.render()).includes('ml.registerCandidate'));
  });
  for(const mutate of [s=>{s.ctx.currentUserInfo.id=2;},s=>{s.ctx.currentUserInfo={id:1,role:'admin'};},
    s=>{s.ctx.currentUserInfo.role='operator';},s=>{s.ctx.currentPage='other';},s=>{s.ctx.mlMonitorTab='other';},
    s=>{s.ctx._mlCurrentProcessCode='B';},s=>s.replace(),async s=>{s.element().contains=()=>false;await s.refresh();}]) {
    for(const pending of [false,true]) await check('registration stale '+pending,async s=>{
      const b=await prepared(s);const op=pending?b.click():null;await mutate(s);
      if(pending){b.calls[0].resolve(s.ok(candidate));await op;}
      else {const q=b.click();assert.equal(b.calls.length,0);await q;}
      assert.deepEqual(b.log,[]);
    });
  }
  console.log('W51 GOVERNANCE DISPLAY',count-failures,'/',count);
  if (failures) process.exitCode=1;
}
const deadline=setTimeout(()=>{console.error('governance fixture stalled');process.exitCode=1;},3000);
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>clearTimeout(deadline));
