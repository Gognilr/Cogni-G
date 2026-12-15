'use strict';
// Deferred unified gate: run after the final build. Uses no DB, production
// records, model endpoint, network, or renderer. Exercises the actual wire DTOs.
const assert = require('node:assert/strict');
const { KINDS, pin, gainLevel, validFinding } = require('../dist/services/background-evidence/contracts');
const { projectOutboundEnrichmentBlocks, enforceOutboundTopLevelKeys } = require('../dist/services/outbound/context-projection');
const { bindAnalysisPreview, analysisPreviewForWire } = require('../dist/services/outbound/analysis-preview-evidence');
const { ENRICHMENT_BLOCK_KEYS } = require('../dist/services/analysis-enrichment-kinds');
const A='F_'+'A'.repeat(20),B='F_'+'B'.repeat(20);
const admitted = {X:A,Y:B};
const alias = key=>admitted[key]||null;
const tf = code=>alias(code)?{strategy:'P2_AFFINE',map:x=>-2*x+8,mapDelta:x=>-2*x}:null;
const identity = text=>text;
const model = {id:9,model_version:'local-only',process_code:'private-process',status:'active',training_run_id:'run-9',
  activated_at:'2025-01-01',evidence_sha256:'b'.repeat(64),qualificationReceipt:'c'.repeat(64)};
const lock=pin(model,'private-process');
assert.equal(lock.run,'run-9');
assert.equal(lock.approval,model.qualificationReceipt);
assert.equal(pin(null,'private-process'),null);
assert.equal(pin(model,'OTHER'),null);
for(const change of [{training_run_id:'  '},{status:'approved'},{activated_at:null},{qualificationReceipt:null},{evidence_sha256:'changed'}])
  assert.equal(pin({...model,...change},'private-process'),null);
assert.notDeepEqual(pin({...model,qualificationReceipt:'d'.repeat(64)},'private-process'),lock);
assert.deepEqual([0.099,-0.1,0.999,-1,1.001].map(gainLevel),['LOW','MEDIUM','MEDIUM','HIGH','HIGH']);

function raw(kind,...rows) {
  return {contract:'background_analysis.v1',kind,process:'private-process',task:9933,input:'e'.repeat(64),
    rows,model:kind==='similar_batches'||kind==='root_cause'?null:lock};
}
const values={
  local_gain:{field:'X',target:'Y',elasticity:-0.217387,level:'MEDIUM',direction:'NEGATIVE',cluster:{id:0,count:4}},
  reverse_range:{field:'X',low:13.25,high:14.75},sampling_gap:{field:'X',band:'HIGH'},
  root_cause:{field:'X',symptom:'Y',weak:true},similar_batches:{count:3},
};
const context=Object.fromEntries(KINDS.map(kind=>[ENRICHMENT_BLOCK_KEYS[kind],raw(kind,{
  ...values[kind],batch_id:'secret-batch',notes:'secret-note',source_time:'secret-time',raw_gain:9876.543,
})]));
context.causal_evidence=[{from_field:'X',to_field:'Y',strength:0.121,n:172}];
context.causal_topology={source:'merged',inferred_edges:[{from_field:'X',to_field:'DENIED'}]};
context.shadow_explain={raw:'unsafe'};
projectOutboundEnrichmentBlocks(context,tf,alias);
enforceOutboundTopLevelKeys(context);
assert.deepEqual(context.ml_local_gain,[{field:A,target:B,level:'MEDIUM',direction:'NEGATIVE'}]);
assert.deepEqual(context.ml_sampling_gap,[{field:A,summary:'高端工况样本稀疏'}]);
assert.deepEqual(context.root_cause_chain,[{field:A,symptom:B,weak:true,claim:'HYPOTHESIS'}]);
assert.deepEqual(context.ml_reverse_range,[{field:A,low:-21.5,high:-18.5,status:'REACHABLE'}]);
assert.deepEqual(context.similar_batches_summary,[{count:3}]);
assert.deepEqual(context.causal_evidence,[{from_field:A,to_field:B,source:'data_inferred'}]);
assert.deepEqual(context.causal_topology,{source:'graph'});
const json=JSON.stringify(context);
for(const token of ['secret','process','9933','cluster','9876','13.25','14.75','0.217387','0.121','run-9','unsafe','"X"','"Y"'])
  assert.equal(json.includes(token),false,token);
for(const [transform,rename] of [[()=>null,alias],[tf,()=>null],[tf,identity],[tf,()=> 'X'],
  [()=>({strategy:'P3_PASS',map:identity}),alias],[()=>({strategy:'P2_AFFINE',map:identity}),alias],
  [()=>({strategy:'P2_AFFINE',map:()=>Infinity}),alias]]) {
  const v={ml_reverse_range:raw('reverse_range',values.reverse_range)};
  projectOutboundEnrichmentBlocks(v,transform,rename);
  assert.deepEqual(v,{});
}
const point={ml_reverse_range:raw('reverse_range',{field:'X',low:13,high:13})};
projectOutboundEnrichmentBlocks(point,tf,alias);
assert.equal(point.ml_reverse_range[0].low,-18);
assert.equal(point.ml_reverse_range[0].high,-18);
for(const row of [{...values.local_gain,level:'HIGH'},{...values.local_gain,elasticity:Infinity},{...values.local_gain,direction:'POSITIVE'}])
  assert.equal(validFinding('local_gain',row),false);
const stale={ml_local_gain:raw('reverse_range',values.reverse_range),ml_sampling_gap:raw('sampling_gap',{field:'X',band:'SECRET'}),
  root_cause_chain:raw('root_cause',{field:'DENIED',symptom:'Y',weak:true}),similar_batches_summary:raw('similar_batches',{count:100})};
projectOutboundEnrichmentBlocks(stale,tf,alias);
assert.deepEqual(stale,{});

const text='analysis\n'+json;
const proof=bindAnalysisPreview(json,text,identity);
assert.equal(proof.evidence.similar_batches[0].count,3);
assert.equal(bindAnalysisPreview(json,'forged',identity),undefined);
// The first occurrence of A can belong to causal_evidence, outside the five
// analysis blocks. Exercise an invalid alias AND a valid-looking edit in each
// block, independently of top-level order. Never keep a partial proof.
assert.deepEqual(proof.evidence,Object.fromEntries(KINDS.map(k=>[k,context[ENRICHMENT_BLOCK_KEYS[k]]])));
assert.equal(bindAnalysisPreview(json,text,s=>s.replaceAll(A,'secret')),undefined);
const edits={reverse_range:{low:-22},local_gain:{level:'HIGH'},sampling_gap:{summary:'低端工况样本稀疏'},
  root_cause:{weak:false},similar_batches:{count:4}};
for (const kind of KINDS) {
  const key=ENRICHMENT_BLOCK_KEYS[kind];
  const before=JSON.stringify(context[key]);
  const after=JSON.stringify([{...context[key][0],...edits[kind]}]);
  assert.ok(json.includes(before),kind);
  assert.notEqual(after,before,kind);
  const changed=json.replace(before,after);
  assert.ok(bindAnalysisPreview(changed,'analysis\n'+changed,identity),kind);
  assert.equal(bindAnalysisPreview(json,text,s=>s.replace(before,after)),undefined,kind);
}
for(const route of ['direct','cdp']) {
  function wire(content,role='user') {
    const req={messages:[{role:'system',content:'header'},{role,content}]};
    return JSON.stringify(route==='cdp'?{request:req}:req);
  }
  assert.deepEqual(analysisPreviewForWire(proof,wire(text),route,true),proof.evidence);
  // Even a change outside those blocks invalidates the full wire binding.
  const otherContext={...context,causal_evidence:[]};
  assert.equal(analysisPreviewForWire(proof,wire('analysis\n'+JSON.stringify(otherContext)),route,true),undefined);
  for(const body of [wire(text+'tamper'),wire(text,'tool'),wire('faux '+text),'{}','{'])
    assert.equal(analysisPreviewForWire(proof,body,route,true),undefined);
  assert.equal(analysisPreviewForWire(proof,wire(text),route,false),undefined);
}
