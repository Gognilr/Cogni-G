'use strict';
// T09/H14: actual candidate card, no real account, transport or records.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync('src/renderer/pages/page-decision-center.js','utf8');
const start=source.indexOf('window._expHarvestDrafts = []');
const end=source.indexOf('// ══',source.indexOf('window.saveExperienceHarvest =',start));
assert(start > 0 && end > start);
const code=new vm.Script(source.slice(start,end));
const ok = id=>({ok:true,data:{experience_id:id,already_in_library:false}});
const ignored={ok:true,data:{ignored:true}};
const wait=()=>new Promise(resolve=>setImmediate(resolve));
function boot(){
  let dialog;
  const rows=[11,22].map(draft_id=>({source_task_id:7,draft_id,status:'pending',polarity:'positive',experience_title:'draft'}));
  const f={currentUserInfo:{id:5},currentPage:'page-feedback-center',_capModalVersion:0,
    _fbPresentation:{task:7},_n2Request:0,messages:[],closed:0,jumps:[],calls:[],rows,
    t:(s,v)=>v?s.replace('{n}',String(v.n)):s,gwAction:()=>'',icon:()=>'',escapeHtml:s=>s,
    showToast:(msg,kind)=>f.messages.push([msg,kind]),switchPage:id=>f.jumps.push(id),
    setTimeout:cb=>{f.delayed=cb;},_capOpenModal:()=>dialog,closeModal:()=>{f.closed++;dialog=null;},
    document:{getElementById:key=>dialog?.elements[key]},
    showModal(){
      f._capModalVersion++;
      const elements={'decSaveExpHarvest-7':{}};
      for (let i=0;i<2;i++)for(const key of ['Chk','Title','Action','Signal'])
        elements['expHarv'+key+'_'+i]={checked:true,value:' original '+i+' '};
      dialog={elements,contains:el=>Object.values(elements).includes(el)};
    }
  };
  f.window=f;
  f.api={experienceDraft:{}};
  for(const op of ['ignore','confirm'])f.api.experienceDraft[op]=data=>{
    f.calls.push([op,data.draft_id,data.experience_title]);
    return new Promise((ok,no)=>{f.reply=ok;f.fail=no;});
  };
  code.runInNewContext(f);
  f.open=()=>f.showExperienceHarvestCard(7,rows);
  return f;
}
(async()=>{
  for(const change of [f=>{f.currentUserInfo={id:5};},f=>{f.currentUserInfo.id=6;},f=>{f.currentPage='other';},
    f=>{f._currentDecisionTaskId=8;},f=>{f._n2Request++;},f=>{f._capModalVersion++;},
    f=>{f.showModal();},f=>{f._expHarvestDrafts=[];},f=>{f.rows[1].draft_id=23;},f=>{f.rows[1].source_task_id=9;}]){
    for(const when of [0,1,2]){
      const f=boot();await f.open();
      if(!when){change(f);f.saveExperienceHarvest(7);assert.equal(f.calls.length,0);continue;}
      const work=f.saveExperienceHarvest(7);
      if(when===2){f.reply(ok(1));await wait();}
      change(f);f.reply(ok(when));await wait();
      assert.equal(f.calls.length,when);await work;
      assert.equal(f.closed+f.messages.length+f.jumps.length,0);
    }
  }
  for(const bad of [null,true,{ok:true},{ok:false,data:ok(2).data},{ok:true,error:'x',data:ok(2).data},
    ok(0),ok('2'),ok(1),{ok:true,data:{experience_id:2,already_in_library:true}},'throw']){
    const f=boot();await f.open();const work=f.saveExperienceHarvest(7);
    f.reply(ok(1));await wait();
    if(bad==='throw')f.fail(Error('synthetic'));else f.reply(bad);
    await work;assert.equal(f.messages.at(-1)[1],'warning');assert.equal(f.calls.length,2);
  }
  for(const response of [ignored,{ok:true},null]){
    const f=boot();await f.open();const input=f.document.getElementById('expHarvChk_1');input.checked=false;
    await f.saveExperienceHarvest(8);assert.equal(f.calls.length,0);
    const work=f.saveExperienceHarvest(7);await f.saveExperienceHarvest(7);f.skipExperienceHarvest();
    assert.equal(input.disabled,true);assert.equal(f.closed,0);
    f.reply(ok(1));await wait();f.reply(response);await work;
    assert.deepEqual(f.calls,[['confirm',11,'original 0'],['ignore',22,undefined]]);
    assert.equal(f.messages[0][1],response===ignored?'success':'warning');
    f.showModal();f.delayed();assert.equal(f.jumps.length,0);
  }
  const f=boot();await f.open();const work=f.saveExperienceHarvest(7);
  f.reply(ok(1));await wait();f.reply(ok(2));await work;f.delayed();
  assert.deepEqual(f.messages,[['已沉淀 2 条专家经验','success']]);assert.deepEqual(f.jumps,['page-feedback-center']);
  const g=boot();await g.open();g.skipExperienceHarvest();assert.equal(g.calls.length,0);
  g.currentUserInfo={id:6};g.delayed();assert.equal(g.jumps.length,0);
  const n=boot();await n.showExperienceHarvestCard(7,[]);n.delayed();assert.deepEqual(n.jumps,['page-feedback-center']);
  // Emulate native dialog.close(): only the close event guarantees that the
  // app's animation (or reduced-motion fallback) has removed the old dialog.
  for (const kind of ['empty','skip','save']) for (const change of ['same','actor','modal','page']) {
    const v=boot();
    if(kind==='empty')v.showModal();else await v.open();
    const old=v._capOpenModal(), originalQuery=v.document.getElementById;
    let mounted=old, finish;
    v.document.getElementById=id=>id==='globalModal'?mounted:originalQuery(id);
    old.addEventListener=(event,cb,opts)=>{assert.equal(event,'close');assert.equal(opts.once,true);finish=cb;};
    if(kind==='save'){
      const work=v.saveExperienceHarvest(7);
      v.reply(ok(3));await wait();v.reply(ok(4));await work;
    } else if(kind==='empty')await v.showExperienceHarvestCard(7,[]);
    else v.skipExperienceHarvest();
    assert.equal(v.closed,1);v.delayed?.();
    assert.deepEqual(v.jumps,[],'must not navigate before dialog removal');
    if(change==='actor')v.currentUserInfo={id:5};
    if(change==='modal'){v.showModal();mounted=v._capOpenModal();}
    if(change==='page')v.currentPage='other';
    if(mounted===old)mounted=null;
    finish();
    assert.deepEqual(v.jumps,change==='same'?['page-feedback-center']:[]);
  }
  // Retain H14 and S5-3's original entry point and explicit candidate handoff.
  assert(source.includes('showExperienceHarvestCard(taskId, workflowResult.data.experienceCandidates)'));
  assert(!source.includes('.generateExperienceDrafts('));
  assert(!source.slice(source.indexOf('window.skipExperienceHarvest ='),source.indexOf('window.saveExperienceHarvest =')).includes('experienceDraft.ignore'));
  console.log('PASS T09: 12 close handoffs, 30 stale boundaries, 10 unconfirmed saves, ignore, skip, empty and positive flows.');
})().catch(err=>{console.error(err.message.slice(0,240));process.exitCode=1;});
