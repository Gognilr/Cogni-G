'use strict';
// Render through economic/arbitration reads and prepare a rejection drawer only.
// No model, rule check, credentials or state-changing IPC.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, '../src/renderer/pages/page-decision-center.js'), 'utf8');
function part(first, last) {
  const i = source.indexOf(first), j = source.indexOf(last, i);
  assert(i >= 0 && j > i, first);
  return source.slice(i, j);
}
const script = new vm.Script(part('window.viewDecisionDetail = async', 'var _ruleHistory = _decisionRuleHistory(') +
  '} catch (error) { throw error; } };\n' + part('window.batchDecideAll =', '// ── F 多模型：按模型分组'));

async function scenario(stage, rejected) {
  let release, ready, drawers = 0;
  const started = new Promise(resolve => { ready = resolve; });
  async function wait() {
    await new Promise(resolve => { release = resolve; ready(); });
    if (rejected) throw Error('synthetic failure');
  }
  const x = {
    currentUserInfo: {id:22}, currentPage: 'page-decision-center', _n2Request: 0,
    ensureFieldMeta:async()=>{}, _setDecisionPipelineOptions:()=>{}, _n2Read:async()=>null,
    t:key=>key, showToast:()=>{}, openRejectionDrawer:()=>{drawers++;},
    api:{
      task:{getById:async id=>({id,task_status:'awaiting_expert_decision'})},
      ml:{getPrediction:async()=>null}, audit:{listDecisionSnapshots:async()=>[]},
      recommendation:{listByTask:async id=>[{id:id*10,task_id:id,expert_decision_status:'pending',source_model_name:'m'+id}]},
      econ:{marginalImpact:async id=>{if(stage==='cost' && id===70) await wait();return null;}},
      model:{listArbitration:async id=>{
        if(stage==='rank' && id===7) await wait();
        return [{model_name:'m'+id,recommendation_count:1,arbitration_score:2},{model_name:'z'+id}];
      }}
    }
  };
  x.window = x;
  script.runInNewContext(x);
  const old = x.viewDecisionDetail(7);
  await Promise.race([started, old.then(()=>{throw Error('missing delay');})]);
  await x.viewDecisionDetail(8);
  release();
  await old;
  x.batchDecideAll('rejected',8);
  assert.equal(drawers,1);
  assert.equal(x._batchRejectTaskId,8);
  assert.deepEqual(Array.from(x._batchRejectPendingRecs, rec=>rec.task_id),[8]);
  assert.equal(x._decisionBestModel,'m8');
}

async function receiptChecks() {
  const ok = {id:70, task_id:7, expert_decision_status:'accepted'};
  const task = {id:7,task_status:'awaiting_expert_decision'};
  const broken = [
    [null], [false], [{}], [{ok:true,data:[]}], [[null]], [Array(1)], [[{...ok,id:0}]],
    [[{...ok,id:'70'}]], [[{...ok,task_id:8}]], [[{...ok,expert_decision_status:'unknown'}]],
    [[ok,ok]], [[ok],null], [[ok],{...task,id:8}], [[ok],{...task,ok:true}], [[ok],{...task,id:'7'}]
  ];
  async function read(rows, details = task) {
    const calls = [];
    const x = {
      currentUserInfo:{id:22}, currentPage:'page-decision-center', _n2Request:0,
      _currentDecisionRecs:[{...ok,task_id:8}], _decisionBestModel:'previous',
      ensureFieldMeta:async()=>{}, _setDecisionPipelineOptions:()=>{}, _n2Read:async()=>null,
      t:key=>key,showToast:(key,type)=>calls.push(type),
      api:{
        recommendation:{listByTask:async()=>rows}, task:{getById:async()=>details},
        audit:{listDecisionSnapshots:async()=>[]}, ml:{getPrediction:async()=>null},
        econ:{marginalImpact:async()=>{calls.push('cost');return null;}},
        model:{listArbitration:async()=>{calls.push('ranking');return [];}}
      }
    };
    x.window=x;script.runInNewContext(x);
    await x.viewDecisionDetail(7);
    return {calls, pool:x._currentDecisionRecs, best:x._decisionBestModel};
  }
  for(const bad of broken) {
    const result=await read(...bad);
    assert.deepEqual(result.calls,['error'],'unconfirmed rows must not reach ranking: '+JSON.stringify(bad));
    assert.equal(result.pool.length,0);assert.equal(result.best,null);
  }
  const empty=await read([]);
  assert.deepEqual(empty.calls,['ranking']);assert.equal(empty.pool.length,0);
  const rows=['pending','accepted','partially_accepted','rejected'].map((status,i)=>
    ({...ok,id:70+i,expert_decision_status:status}));
  const current=await read(rows);
  assert.deepEqual(current.calls,['cost','cost','cost','cost','ranking']);
  assert.deepEqual(Array.from(current.pool,row=>row.id),[70,71,72,73]);
  console.log('PASS decision handoff input: 15 invalid, true empty, four statuses');
}

(async()=>{
  await receiptChecks();
  for (const stage of ['cost','rank']) for (const rejected of [false,true]) await scenario(stage,rejected);
  console.log('PASS decision detail: stale costs and rankings cannot replace a newer task; 4/4');
})().catch(error=>{console.error(error);process.exitCode=1;});
