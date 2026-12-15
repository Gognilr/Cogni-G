// 03-W: feedback renderer and receipt protocol only. No real tasks, models or writes.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const source=fs.readFileSync('src/renderer/pages/page-decision-center.js','utf8');
const start=source.indexOf('// P6-11：记录本次反馈弹窗'),stop=source.indexOf('// ══',source.indexOf('window.submitFeedback =',start));
assert(start>=0&&stop>start);
function fixture(){
  const fields={fbNote:{value:' note '},fbResult:{value:' result '},fbDeviation:{value:''},
    fbActual_X:{value:'0',focus(){}},fbSubmitBtn:{disabled:false}};
  const f={fields,dialog:null,html:'',events:[],sent:[],drafts:[],currentPage:'page-feedback-center',currentUserInfo:{id:1},
    currentOperatorName:'synthetic',_capModalVersion:0,_capOpenModal:()=>f.dialog,
    t:s=>s,gwAction:s=>s,escapeHtml:String,icon:()=>'',gwApiErr:(e,s)=>e.message||s,
    showModal:(title,body)=>{ f.html=body;f._capModalVersion++;f.dialog={addEventListener(){},querySelectorAll:()=>Object.values(fields)}; },
    document:{getElementById:k=>k==='globalModal'?f.dialog:fields[k]},
    showToast:(message,kind)=>f.events.push([message,kind]), showExperienceHarvestCard:async (id,rows)=>f.drafts.push([id,rows]),
    prediction:{field_code:'X',q10:0.001,predicted_value:0.005,q90:0.009,unit:'mg/L'},
    api:{task:{},ml:{getPrediction:async()=>({task_id:5,prediction_json:JSON.stringify([f.prediction])})},
      workflow:{submitExecutionFeedback:async data=>{f.sent.push(data);return f.reply;}}},
    reply:{ok:true,data:{
      feedback:{task_id:5,id:22,recommendation_id:null,feedback_status:'completed',actual_execution_note:'note',
        actual_result_summary:'result',deviation_reason:null,actual_values_json:'{"X":0}',feedback_evidence_status:'PARTIAL',
        feedback_evidence_sha256:'a'.repeat(64)},
      taskStatus:'feedback_completed',idempotent:false,payloadHash:'b'.repeat(64),
      experienceCandidates:[{draft_id:21,source_task_id:5,status:'pending'}]
    }}
  };
  f.window=f;vm.runInNewContext(source.slice(start,stop),f);
  f.open=()=>f.showFeedbackModal(5);f.save=()=>f.submitFeedback(5);
  return f;
}
let n=0,bad=0;
async function test(name,fn){
  ++n;try{await fn(fixture());}catch(e){bad++;console.error('FAIL',name,String(e.message).slice(0,100));}
}
async function run(){
  // Real ml:getPrediction returns null or a row keyed by task_id; never use a name as a JSON key.
  const prediction={field_code:'X',field_name:'Quality',predicted_value:0,unit:'kg'};
  for(const [label,record] of [
    ['wrong task',{task_id:6,prediction_json:JSON.stringify([prediction])}],
    ['missing task',{prediction_json:JSON.stringify([prediction])}],
    ['malformed',{task_id:5,prediction_json:'{'}],
    ...[
      ['only a name',[{field_name:'X'}]],['duplicate code',[prediction,{...prediction,unit:'t'}]],
      ['identical rows',[prediction,prediction]],['trim collision',[{...prediction,field_code:' X '},prediction]],
      ['ambiguous label',[prediction,{...prediction,field_code:'Y'}]],
      ['invalid code',[{field_code:42}]],['invalid unit',[{...prediction,unit:42}]],
      ['empty row',[null]]
    ].map(([key,rows])=>[key,{task_id:5,prediction_json:JSON.stringify(rows)}])
  ])await test(label,async f=>{
    f.api.ml.getPrediction=async()=>record;
    let other=0;f.api.scaleupDeduction={report:async()=>{other++;}};
    await f.open();assert.doesNotMatch(f.html,/fbActual_/);assert.match(f.html,/仍可填写文字反馈/);
    f.reply.data.feedback.actual_values_json=null;
    await f.save();assert.equal(f.sent.length,1);assert.equal(f.sent[0].actual_values_json,undefined);
    assert.equal(f.sent[0].task_id,5);assert.equal(f.drafts.length,1);assert.equal(other,0);
  });
  await test('independent field retained',async f=>{
    f.api.ml.getPrediction=async()=>({task_id:5,prediction_json:JSON.stringify({predictions:[
      {...prediction,unit:''},{field_code:'Y',field_name:'Other'},{field_code:'Y',unit:'t'}]})});
    await f.open();assert.match(f.html,/fbActual_X/);assert.match(f.html,/0 单位未登记/);
    assert.doesNotMatch(f.html,/fbActual_Y/);assert.match(f.html,/仍可填写文字反馈/);
    await f.save();assert.equal(f.sent[0].actual_values_json,'{"X":0}');
  });
  const target={target_code:'X',target_name:'Quality',unit:'mg/L',range_min:0,range_max:1};
  for(const [scenario,res,allow] of [
    ['matching',{ok:true,data:{task_id:5,rows:[target]}},true],
    ['other task',{ok:true,data:{task_id:7,rows:[target]}}],
    ['duplicate',{ok:true,data:{task_id:5,rows:[target,{...target,unit:'g/L'}]}}],
    ['no task',{ok:true,data:{rows:[target]}}],
    ['failed',{ok:false,data:{task_id:5,rows:[target]}}]
  ])await test('deduction '+scenario,async f=>{
    f.api.ml.getPrediction=async()=>null;
    f.api.scaleupDeduction={report:async args=>{assert.equal(args.task_id,5);return res;}};
    await f.open();
    if (allow) { assert.match(f.html,/中试实测值/);assert.match(f.html,/fbActual_X/);assert.match(f.html,/\[0, 1\]/); }
    else { assert.doesNotMatch(f.html,/fbActual_/);f.reply.data.feedback.actual_values_json=null; }
    await f.save();assert.equal(f.sent[0].actual_values_json,allow?'{"X":0}':undefined);assert.equal(f.drafts.length,1);
  });
  await test('quantiles not 90% coverage',async f=>{
    await f.open();assert.match(f.html,/q10–q90，覆盖率未核实/);assert.doesNotMatch(f.html,/90%/);
    assert.match(f.html,/0.005 mg\/L/);assert.match(f.html,/0.001, 0.009/);
    f.prediction.q10=0.02;await f.open();assert.doesNotMatch(f.html,/0.009, 0.02/);
  });
  for(const replay of [true,false])await test('valid record '+replay,async f=>{
    await f.open();f.reply.data.idempotent=replay;await Promise.all([f.save(),f.save()]);
    assert.equal(f.sent.length,1);assert.equal(f.sent[0].actual_values_json,'{"X":0}');
    assert.equal(f.drafts.length,1);assert.equal(f.events.length,1);assert.equal(f.events[0][1],'warning');
    assert.match(f.events[0][0],replay?/原反馈/:/证据仍不完整/);
  });
  await test('no actuals',async f=>{
    await f.open();f.fields.fbActual_X.value='';f.reply.data.feedback.actual_values_json=null;
    await f.save();assert.equal(f.drafts.length,1);assert.equal(f.sent[0].actual_values_json,undefined);
  });
  for(const [key,value] of Object.entries({task_id:6,id:0,recommendation_id:2,feedback_status:'pending',actual_execution_note:'other',
      actual_result_summary:'other',deviation_reason:'other',actual_values_json:'{"X":1}',feedback_evidence_status:'COMPLETE',feedback_evidence_sha256:'bad'}))
    await test('invalid '+key,async f=>{
      await f.open();f.reply.data.feedback[key]=value;await f.save();await f.save();
      assert.equal(f.sent.length,1);assert.equal(f.drafts.length,0);assert.equal(f.events.length,1);
      assert.match(f.events[0][0],/无法确认/);
    });
  for (const reply of [undefined,{}, {ok:true,data:null},{ok:true,data:{}}])await test('empty receipt',async f=>{
    await f.open();f.reply=reply;await f.save();assert.equal(f.events.length,1);
    assert.match(f.events[0][0],/无法确认/);assert.equal(f.drafts.length,0);
  });
  await test('explicit refusal is not success',async f=>{
    await f.open();f.reply={ok:false};await f.save();assert.equal(f.events[0][1],'error');
    assert.equal(f.fields.fbSubmitBtn.disabled,false);assert.equal(f.fields.fbResult.readOnly,false);
  });
  for(const badValue of ['1mg','1e-999','1e999'])await test('bad numeric '+badValue,async f=>{
    await f.open();f.fields.fbActual_X.value=badValue;await f.save();assert.equal(f.sent.length,0);
  });
  await test('task mismatch',async f=>{await f.open();await f.submitFeedback(6);assert.equal(f.sent.length,0);});
  for(const scenario of ['draft task','bad status','dialog failure'])await test(scenario,async f=>{
    await f.open();
    if(scenario==='draft task')f.reply.data.experienceCandidates[0].source_task_id=6;
    if(scenario==='bad status')f.reply.data.experienceCandidates[0].status='confirmed';
    if(scenario==='dialog failure')f.showExperienceHarvestCard=async()=>{throw new Error('ui');};
    await f.save();await f.save();assert.equal(f.sent.length,1);assert.equal(f.drafts.length,0);
    assert.match(f.events.at(-1)[0],/反馈已记录，经验候选未能显示/);assert.equal(f.fields.fbSubmitBtn.disabled,true);
  });
  for(const scenario of ['page','actor','dialog'])await test('late '+scenario,async f=>{
    await f.open();const original=f.reply;let finish;f.reply=new Promise(r=>{finish=r;});
    const pending=f.save();
    if(scenario==='page')f.currentPage='page-next';
    if(scenario==='actor')f.currentUserInfo={id:1};
    if(scenario==='dialog')f.showModal('new','next');
    finish(original);await pending;assert.equal(f.events.length,0);assert.equal(f.drafts.length,0);
  });
  await test('late load',async f=>{
    let finish;f.api.ml.getPrediction=()=>new Promise(r=>{finish=r;});const pending=f.open();
    f.showModal('new','next');finish(null);await pending;assert.equal(f.html,'next');
  });
  console.log('T09 feedback page',n-bad,'/',n);if(bad)process.exitCode=1;
}
run().catch(e=>{console.error(e);process.exitCode=1;});
