'use strict';
// T08: in-memory contract only. No database, migrations, credentials or model calls.
const assert = require('node:assert/strict');
const {contentSha256:hash}=require('../dist/shared/contracts/canonical-hash');
const {recordTaskObservation:record,readCurrentTaskObservation:read}=require('../dist/services/task-observation-journal');
function fixture() {
  const at = m => new Date(Date.UTC(2020,0,1,0,m)).toISOString();
  const sel = {taskId:1,executionId:2,sampleId:'sample1',targetField:'Y'};
  const outcome = {...sel,processCode:'P',productionBatchId:'B1',unit:'unit1'};
  const link = {id:'prediction1',modelId:3,trainingRunId:'run1'};
  const times = {windowStart:at(5),windowEnd:at(10)};
  const forecast = {...outcome,...times,...link,issuedAt:at(1),purpose:'ANALYSIS',value:2};
  const context = {inputsFrozen:true,confirmedBatch:true,archived:false,candidates:[forecast],forecastDigest:hash(forecast),
    frozen:{...outcome,...times,confirmed:true,executedAt:at(4),actionField:'A',forecastRef:link}};
  const facts = [0,1].map(i=>({...outcome,lineageId:'L'+i,sourceRecordId:'R'+i,verified:true,
    sampledAt:at(7),availableAt:at(11+i),value:i}));
  const events=[], audits=[], state={allowed:true,mutate:false};
  const api = {
    authorize:()=>({allowed:state.allowed,actorId:1}),authorizeRead:()=>({allowed:state.allowed,actorId:2}),
    context:()=>context, measurement:(l,r)=>facts.find(f=>f.lineageId===l&&f.sourceRecordId===r),
    byRequest:(_,req)=>state.noIndex?null:events.find(e=>e.requestId===req)??null,
    head:()=>state.noHead?null:(events.at(-1)||null),
    previouslyUsed:(_,l)=>events.some(e=>e.observation?.fact.lineageId===l),
    appendIfCurrent:event=>{
      if(state.mutate)event.observation.fact.value=30;
      if(state.noWrite)return true;
      const stored=structuredClone(event);
      if(state.wrongBody)stored.observation.fact.value=8;
      events.push(stored);return true;
    },
    audit:a=>{if(!state.noAudit)audits.push({...a,...(state.wrongAudit?{revision:7}:{})});},
    history:()=>structuredClone(events),auditFor:id=>{
      if(state.readFault)throw Error('test audit read');
      return audits.find(a=>a.id===id);
    },
  };
  const port = {snapshot:fn=>fn(api),immediate:fn=>{
    const n=events.length;
    try{return fn(api);}catch(e){events.length=n;audits.length=n;throw e;}
  }};
  const submit = (i)=>record(port,i===2?{...sel,requestId:'K2',action:'REVOKE',parent:events[1].id,reason:'void'}:
    {...sel,requestId:'K'+i,lineageId:'L'+i,sourceRecordId:'R'+i,
      ...(i===0?{action:'APPEND',parent:null}:{action:'CORRECT',parent:events[0].id,reason:'correction'})});
  return {api,context,events,audits,state,facts,submit,view:()=>read(port,sel)};
}
let n=0,failed=0;
function test(name,fn) {
  ++n;
  try { fn(fixture()); } catch(e) { ++failed; console.error('FAIL',name,e.message.slice(0,100)); }
}
test('replay and corrected zero',s=>{
  const r=s.submit(0);assert.equal(s.view().value,0);assert.equal(s.submit(0).eventId,r.eventId);
  s.submit(1);assert.equal(s.view().forecast.absoluteError,1);assert.equal(s.submit(0).current,false);
  assert.equal(s.audits.length,2);assert.equal(s.audits[0].eventHash,hash(['task-observation-event.v1',s.events[0]]));
  assert.notEqual(s.audits[0].eventHash,s.audits[0].requestHash);
  assert(!('observation' in s.audits[0]));assert(!('value' in s.audits[0]));
});
for(const [name,alter] of [
  ['old measurement',s=>{s.events[0].observation.fact.value=999;}],
  ['old match',s=>{s.events[0].observation.result.forecastId='other';}],
  ['old sample availability',s=>{s.events[0].observation.fact.availableAt='2020-01-01T00:09:00.000Z';}],
  ['head plus source',s=>{s.events[1].observation.fact.value=s.facts[1].value=999;}],
  ['head match state',s=>{s.events[1].observation.result.state='MEASUREMENT_ONLY';}],
  ['old audit missing digest',s=>{delete s.audits[0].eventHash;}],
  ['mispaired digest',s=>{s.audits[1].eventHash=s.audits[0].eventHash;}],
  ['revoked history',s=>{s.submit(2);assert.equal(s.view().state,'REVOKED');s.events[0].observation.fact.value=999;}],
]) test(name,s=>{
  s.submit(0);s.submit(1);alter(s);assert.deepEqual(s.view(),{state:'PENDING',reason:'HISTORY'});
});
test('adapter mutation rollback',s=>{
  s.state.mutate=true;assert.throws(()=>s.submit(0),/CONTENT_CHANGED/);
  assert.equal(s.events.length+s.audits.length,0);s.state.mutate=false;s.submit(0);assert.equal(s.view().value,0);
});
test('live-only mismatch or denial',s=>{
  s.submit(0);s.facts[0].value=2;assert.deepEqual(s.view(),{state:'PENDING',reason:'SOURCE'});
  s.state.allowed=false;assert.throws(s.view,/FORBIDDEN/);assert.throws(()=>s.submit(0),/FORBIDDEN/);
});
for(const fault of ['noWrite','noHead','noIndex','noAudit','wrongBody','wrongAudit','readFault']) {
  test('silent adapter failure: '+fault,s=>{
    s.state[fault]=true;
    assert.throws(()=>s.submit(0),fault==='readFault'?/test audit read/:/UNCONFIRMED/);
    assert.equal(s.events.length+s.audits.length,0);
    s.state[fault]=false;
    const receipt=s.submit(0);
    assert.equal(receipt.state,'RECORDED');
    assert.equal(s.submit(0).eventId,receipt.eventId);
    assert.deepEqual([s.events.length,s.audits.length],[1,1]);
  });
}
test('cannot replay drifted historical body as an accepted receipt',s=>{
  s.submit(0);s.submit(1);
  assert.equal(s.submit(0).current,false);
  s.events[0].observation.result.state='MEASUREMENT_ONLY';
  assert.throws(()=>s.submit(0),/UNCONFIRMED/);
  assert.deepEqual([s.events.length,s.audits.length],[2,2]);
});
test('missing head audit blocks replay and correction',s=>{
  s.submit(0);delete s.audits[0].eventHash;
  for(const i of [0,1])assert.throws(()=>s.submit(i),/UNCONFIRMED/);
  assert.deepEqual([s.events.length,s.audits.length],[1,1]);
});
for(const [offset,matched] of [[-1,true],[0,true],[1,false],[60_000,false],[179_999,false],[180_000,false]]) {
  test('forecast offset from frozen execution: '+offset,s=>{
    const candidate=s.context.candidates[0];
    candidate.issuedAt=new Date(Date.parse(s.context.frozen.executedAt)+offset).toISOString();
    s.context.forecastDigest=hash(candidate);
    const first=s.submit(0);
    assert.equal(first.attribution,matched?'MATCHED':'MEASUREMENT_ONLY');
    if(!matched) assert.equal(s.events[0].observation.result.reason,'LATE_PREDICTION');
    assert.equal(s.view().value,0);
    assert.equal(s.submit(0).eventId,first.eventId);
    assert.equal(s.view().forecast?.absoluteError??null,matched?2:null);
    s.submit(1);
    assert.equal(s.view().value,1);
    assert.equal(s.view().forecast?.absoluteError??null,matched?1:null);
    s.submit(2);
    assert.equal(s.view().state,'REVOKED');
    assert.deepEqual([s.events.length,s.audits.length],[3,3]);
  });
}
test('simultaneous execution, issue and sampling is still not a forecast',s=>{
  const proposal=s.context.candidates[0], instant=s.facts[0].sampledAt;
  s.context.frozen.executedAt=s.context.frozen.windowStart=proposal.windowStart=proposal.issuedAt=instant;
  s.context.forecastDigest=hash(proposal);
  assert.equal(s.submit(0).attribution,'MEASUREMENT_ONLY');
  assert.equal(s.view().forecast,null);
});
// The two SQLite fixtures explicitly return null for absent rows; an adapter
// exception swallowed as undefined/false is not absence or proof of uniqueness.
for(const key of ['head','byRequest','previouslyUsed']) {
  for(const value of [undefined, null, 0, '', false]) {
    if(key==='previouslyUsed' ? value===false : value===null) continue;
    test(key+' invalid response: '+typeof value,s=>{
      const original=s.api[key];let calls=0;
      s.api[key]=(...args)=>++calls===1 ? value : original(...args);
      assert.throws(()=>s.submit(0),/UNCONFIRMED/);
      assert.deepEqual([s.events.length,s.audits.length],[0,0]);
    });
  }
}
for(const value of [0,undefined,false,'',{}, {length:0},null]) test('history shape '+typeof value,s=>{
  assert.deepEqual(s.view(),{state:'EMPTY'});
  s.api.history=()=>value;
  assert.deepEqual(s.view(),{state:'PENDING',reason:'HISTORY'});
});
test('empty history with an unreadable head is not an empty stream',s=>{
  s.api.head=()=>undefined;
  assert.deepEqual(s.view(),{state:'PENDING',reason:'HISTORY'});
});
test('a missing uniqueness verdict blocks correction without invalidating exact replay',s=>{
  const original=s.submit(0);
  s.api.previouslyUsed=()=>undefined;
  assert.equal(s.submit(0).eventId,original.eventId);
  assert.throws(()=>s.submit(1),/UNCONFIRMED/);
  assert.equal(s.view().value,0);
  assert.deepEqual([s.events.length,s.audits.length],[1,1]);
});
test('unknown request lookup does not authorize a revocation',s=>{
  s.submit(0);s.submit(1);
  const find=s.api.byRequest;let calls=0;
  s.api.byRequest=(...args)=>++calls===1 ? undefined : find(...args);
  assert.throws(()=>s.submit(2),/UNCONFIRMED/);
  assert.equal(s.view().value,1);
  assert.deepEqual([s.events.length,s.audits.length],[2,2]);
});
// Unreadable IDs cannot be ruled out as duplicates, whatever the row order.
// Retain verified facts, and never backfill a missing prediction into the event.
for (const [kind,bad] of [
  ['null',null],['undefined',undefined],['missing',{}],['invalid',{id:34}],
  ['blank',{id:''}],['padded',{id:' prediction1'}],['inherited',Object.create({id:'other'})],
  ['sparse',null],['duplicate',{id:'prediction1'}],
]) for (const first of [true,false]) for (const write of [true,false]) {
  test(kind+' first='+first+' write='+write,s=>{
    const rows=s.context.candidates;
    const forecast=rows[0];
    if(!write) s.submit(0);
    if(first)rows.unshift(bad);else rows.push(bad);
    if(kind==='sparse')delete rows[first?0:1];
    if(write){
      assert.equal(s.submit(0).attribution,'MEASUREMENT_ONLY');
      assert.equal(s.events[0].observation.result.reason,'FORECAST_AMBIGUOUS');
      assert.equal(s.events[0].observation.forecastHash,null);
    }
    const result=s.view();
    assert.equal(result.state,'OBSERVED');assert.equal(result.value,0);
    assert.equal(result.forecast,null);
    s.context.candidates=[forecast];
    assert.equal(s.view().forecast?.absoluteError??null,write?null:2);
    assert.deepEqual([s.events.length,s.audits.length],[1,1]);
  });
}
test('unrelated IDs are not evidence for or against the specific prediction',s=>{
  s.context.candidates.unshift({id:'other'});
  assert.equal(s.submit(0).attribution,'MATCHED');
  assert.equal(s.view().forecast.absoluteError,2);
});
test('no frozen forecast does not require a forecast list',s=>{
  s.context.frozen.forecastRef=null;
  s.context.forecastDigest=null;
  s.context.candidates=[null];
  assert.equal(s.submit(0).attribution,'MEASUREMENT_ONLY');
  assert.equal(s.events[0].observation.result.reason,'NO_PREDICTION');
  assert.equal(s.view().value,0);assert.equal(s.view().forecast,null);
});
console.log('T08 IN-MEMORY CONTENT PAIRING',n-failed,'/',n);if(failed)process.exitCode=1;
