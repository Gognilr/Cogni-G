'use strict';
// Synthetic model card, real D1 scorer and display functions. No generate/write/activation service.
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {assessProductionBacktest}=require('../dist/services/ml-production-backtest');
const text=fs.readFileSync(path.join(__dirname,'../src/renderer/pages/page-ml-monitor.js'),'utf8');
function section(a,b){const i=text.indexOf(a),j=text.indexOf(b,i);assert(i>=0&&j>i,a);return text.slice(i,j);}
const source=section('function _mlLifecycleAdmin()', 'window.mlStopService =')+
  section('function _mlModelRow(', '/**')+section('function _mlCardNum(', '// ── V6.3 S5：');
const row={id:9,process_code:'P',model_version:'V3',training_run_id:'R1',dataset_sha256:'a'.repeat(64),evidence_sha256:'b'.repeat(64)};
function fixture() {
  const mode='time_rolling_batch';
  const d1=assessProductionBacktest({
    version:{interval_calibration:{Y:{status:'available',empirical_coverage:.95,split_mode:mode}}},
    status:{Y:{validation_mode:mode,validation_available:true,skill_score:.12,previous_value_baseline:{skill_score:.02,available:true}}}
  },['Y'],.95,{registeredTargets:['Y']});
  assert.equal(d1.passed,true);
  const data={model_registry_id:9,model_version:'V3',process_code:'P'};
  const payload={schema_version:1,card_type:'industrial_ml_model_card',model_registry_id:9,model_version:'V3',
    evidence_sha256:row.evidence_sha256,applicable_process:{process_code:'P'},
    training:{training_run_id:'R1',dataset_sha256:row.dataset_sha256,target_ranges:{Y:{count:12}}},
    validation:{d1_production_backtest:d1},model_card_evaluation:{targets:{Y:{status:'available',
      skill_score:{value:.1,model_mae:.000012,baseline_mae:.00003},williams:{points:[]}}}}};
  const root={},shown=[],failures=[];
  const x={currentUserInfo:{id:1,role:'admin'},currentPage:'page-ml-monitor',mlMonitorTab:'governance',
    _mlCurrentProcessCode:'P',_mlGovernanceRows:[{...row}],_mlGovernanceRequest:1,_capModalVersion:1,
    document:{getElementById:()=>root},_capOpenModal:()=>null,
    t:k=>k,escapeHtml:s=>String(s).replace(/</g,'&lt;'),gwApiErr:()=>'',gwAction:()=>'',_mlFieldLabel:k=>k,
    _mlValidationModeLabel:k=>k,showModal:(_,body)=>shown.push(body),showToast:(_,kind)=>failures.push(kind),
    api:{modelRegistry:{generateCard:async id=>{
      assert.equal(id,9);return {ok:true,data:{...data,card_json:JSON.stringify(payload)}};
    }}}};
  x.window=x;vm.runInNewContext(source,x);
  return {x,shown,failures,payload,data,d1,show:()=>x.mlShowModelCard(9)};
}
(async()=>{
  const positive=fixture();await positive.show();
  assert.match(positive.shown[0],/状态：满足/);
  assert.match(positive.shown[0],/0\.000012 \/ 0\.00003/);
  assert.equal(positive.x._mlCardNum(0),'0');
  assert.equal(positive.x._mlCardNum(null),'—');
  assert.doesNotMatch(positive.x._mlWilliamsSvg([{leverage:null,standardized_residual:0}],.3,3),/<circle/);
  assert.match(positive.x._mlWilliamsSvg([{leverage:0,standardized_residual:0}],.3,3),/<circle/);
  for(const change of [s=>s.d1.passed='false',s=>s.d1.targets.Y.passed=false,
    s=>s.d1.missing.push('hold'),s=>s.d1.targets.Y.missing.push('hold'),s=>s.d1.targets.Y.interval_coverage=.94996,
    s=>s.d1.targets.Y.interval_coverage=1.1,s=>s.d1.targets.Y.validation_available=false,
    s=>s.d1.targets.Y.previous_value_skill_score=0,s=>s.payload.training.target_ranges.Z={count:3}]){
    const s=fixture();change(s);await s.show();assert.equal(s.shown.length,1);
    assert.match(s.shown[0],/回测结论未能核实/);
  }
  assert.doesNotMatch(positive.x._mlCardNum(Number.MAX_VALUE),/Infinity/);
  const noEvaluation=fixture();noEvaluation.payload.model_card_evaluation={status:'unavailable'};
  await noEvaluation.show();assert.match(noEvaluation.shown[0],/当前模型没有可核验的独立评估证据/);
  const below=fixture();below.d1.passed=false;below.d1.targets.Y.passed=false;
  below.d1.targets.Y.interval_coverage=.94996;await below.show();
  assert.match(below.shown[0],/94\.996%/);
  for(const change of [s=>s.data.model_registry_id=10,s=>s.data.process_code='Q',s=>s.data.model_version='V1',
    s=>s.payload.model_registry_id=8,s=>s.payload.model_version='V1',s=>s.payload.applicable_process.process_code='Q',
    s=>s.payload.training.training_run_id='R0',s=>s.payload.training.dataset_sha256='wrong',s=>s.payload.evidence_sha256='wrong']){
    const s=fixture();change(s);await s.show();assert.equal(s.shown.length,0);assert.deepEqual(s.failures,['error']);
  }
  for(const change of [x=>x.currentUserInfo={...x.currentUserInfo},x=>x.currentUserInfo.id=2,x=>x.currentUserInfo.role='operator',
    x=>x.currentPage='page-settings',x=>x.mlMonitorTab='history',x=>x._mlCurrentProcessCode='Q',
    x=>x._mlGovernanceRows=[{...row}],x=>x._mlGovernanceRequest++,x=>x._capModalVersion++]){
    const s=fixture(),pending=s.show();change(s.x);await pending;
    assert.equal(s.shown.length+s.failures.length,0);
  }
  const a=fixture();a.x.api.modelRegistry.generateCard=async()=>{throw Error('offline');};
  await a.show();assert.equal(a.shown.length,0);assert.deepEqual(a.failures,['error']);
  console.log('PASS model card: exact zero/small/coverage, 9 contradictions, 9 wrong identities, 9 stale contexts, offline');
})().catch(e=>{console.error(e.message.slice(0,350));process.exitCode=1;});
