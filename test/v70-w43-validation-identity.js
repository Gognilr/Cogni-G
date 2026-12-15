'use strict';
// Validate read-only table callbacks. Never construct a real validation write.
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const source=fs.readFileSync('src/renderer/pages/page-ml-monitor.js','utf8');
function part(a,b){const i=source.indexOf(a),j=source.indexOf(b,i);assert(i>=0&&j>i,a);return source.slice(i,j);}
const code=part('function _mlLifecycleAdmin()', 'window.mlStopService =')+
  part('function _mlModelRow(', '/**')+part('var _MLVAL_TYPES =','window.mlRecordValidationRun =')+
  part('function _mlReviewMetricText(', 'window.mlSubmitValidationRun =')+
  part('function _mlValTypeLabel(', 'gwRegisterActions({');
const row={id:'v1',model_registry_id:7,validation_type:'BATCH_HOLDOUT',dataset_snapshot_id:'0'.repeat(64),
  metrics_json:'{"mae_by_target":{"Y":0}}',executed_at:'2026-01-01 03:30:00',pass:1,
  current_for_snapshot:true,can_correct:true};
async function run(correct,rows,change) {
  const opened=[],messages=[],previews=[];
  let modal=correct?{}:null,root={};
  const ctx={_capModalVersion:3,_mlGovernanceRequest:12,_mlGovernanceRows:[{id:7,process_code:'p'}],
    currentUserInfo:{role:'admin',id:5},currentPage:'page-ml-monitor',mlMonitorTab:'governance',
    _mlCurrentProcessCode:'p',document:{getElementById:()=>root},_capOpenModal:()=>modal,
    close:()=>{modal=null;},replace:()=>{modal={};ctx._capModalVersion++;},redraw:()=>{root={};},detach:()=>{root=null;},
    gwAction:()=> 'action',showModal:(_,html)=>opened.push(html),showToast:s=>messages.push(s),gwApiErr:(_,s)=>s,
    t:String,escapeHtml:String,api:{modelValidation:{list:async id=>{assert.equal(id,7);return {ok:true,data:rows};}}},
    mlRecordValidationRun:(id,process,previous)=>previews.push([id,process,previous.id])};
  ctx.window=ctx;
  vm.runInNewContext(code,ctx);
  const pending=correct?ctx.mlCorrectValidationRun(7,row.id):ctx.mlListValidationRuns(7);
  if(change)change(ctx);await pending;
  return {opened,messages,previews};
}
(async()=>{
  const history={...row,id:'old',pass:0,can_correct:false,current_for_snapshot:false};
  const current=await run(false,[row,history]);
  assert.match(current.opened[0],/通过/);assert.match(current.opened[0],/未通过/);
  assert.match(current.opened[0],/Y：0/);assert.equal(current.opened[0].split('追加更正').length-1,1);
  assert.deepEqual((await run(true,[row,history])).previews,[[7,'p','v1']]);
  assert.match((await run(false,[])).opened[0],/尚无/);
  for(const correct of [false,true]){
    for(const records of [[{...row,pass:'1'}],[{...row,pass:true}],[{...row,pass:null}],
      [row,row],[row,{...history,model_registry_id:8}],[null,row],[{...row,current_for_snapshot:false}],
      [{...row,can_correct:'true'}],[{...row,id:' '}], [{...row,current_for_snapshot:1}]]){
      const out=await run(correct,records);
      assert.equal(out.opened.length+out.previews.length,0,'invalid list must not open');
      assert.equal(out.messages.length,1);
    }
    for(const change of [c=>c.currentPage='other',c=>c.mlMonitorTab='history',c=>c._mlCurrentProcessCode='q',
      c=>c._mlGovernanceRequest++,c=>c.currentUserInfo.id++,c=>c.currentUserInfo={...c.currentUserInfo},
      c=>c.currentUserInfo.role='operator',c=>c.redraw(),c=>c.detach(),c=>c.replace(),c=>{c.replace();c.close();},
      c=>c._mlGovernanceRows=[{id:7,process_code:'p'}]]){
      const out=await run(correct,[row],change);
      assert.equal(out.opened.length+out.previews.length+out.messages.length,0,'discard stale list/previews');
    }
  }
  assert.equal((await run(true,[row],c=>c.close())).previews.length,0);
  console.log('PASS Q142/Q143: 20 inconsistent lists, 25 stale requests; retained zero, history, empty, valid preview');
})().catch(e=>{console.error(e);process.exitCode=1;});
