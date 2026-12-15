'use strict';
// Runtime exercise of the same first-row selection, N2 model and three-tier renderer.
// No production DB/IPC, no permission to re-check a hash or a recommendation.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const read = name => fs.readFileSync('src/renderer/pages/' + name + '.js', 'utf8');
const page = read('page-decision-center');
const ui = { t: k => k, gwAction: () => '', escapeHtml: s => String(s).replaceAll('<', '&lt;') };
ui.window = ui;
vm.createContext(ui);
vm.runInContext(read('three-tier-disclosure'), ui);
vm.runInContext(page.slice(page.indexOf('function _n2Tone'), page.indexOf('// P2-T7:')), ui);
const task = { id: 14, process_code: 'P', production_batch_id: 'B' };
const rec = { id: 23, task_id: 14, action_target_code: 'X', suggested_range_min: 0 };
function sample(forRec = false) {
  const id = forRec ? rec.id : null;
  const gate = {
    gate_version:'N1-v2', derivation_source:'SERVER_DB_FACTS', recommendation_id:id,
    scope:forRec ? 'RECOMMENDATION' : 'BATCH_INPUT', status:'BLOCKED',
    reasons:[{ code:'SAFETY_EXCEEDED', message:'private-sentinel' }, { code:'DATA_GRADE_D' }],
    conditions:[], experimental:[], data:{task_id:14, batch_id:'B', grade:'D'},
    model:{status:'NOT_USED'}, ood:{status:null}, rules:{status:'corroborated'},
    safety:{status:'EXCEEDED', rows:[{reading:'private-sentinel'}]}, economic:{status:'ESTIMATED'},
    mv:{status:forRec ? 'MV_ACTIONABLE':'NOT_APPLICABLE', target_field_code:forRec?'X':null},
  };
  const row = { id:'C1', task_id:14, recommendation_id:id, batch_id:'B', evidence_status:'BLOCKED',
    snapshot_contract_version:2, snapshot_status:'VALID', snapshot_sha256:'f'.repeat(64), invalidated_at:null };
  const full = { ...row, data_grade:'D', model_status:'NOT_USED', ood_status:null, rule_status:'corroborated',
    safety_status:'EXCEEDED', economic_status:'ESTIMATED', process_code:'P', superseded_by_snapshot_id:null,
    evidence:{ contract:'production_evidence_snapshot.v2', process_code:'P', production_batch_id:'B',
      task_id:14, recommendation_id:id, consumer_refs:{evidence_gate:gate}, reasons:[{message:'legacy-sentinel'}] } };
  return {row, full, gate};
}
let checks=0;
async function draw(change, opts={}) {
  const x = sample(opts.item);
  change(x);
  const list = opts.list || {ok:true, data:[x.row, sample().row]};
  const requests = [];
  ui.api = { productionEvidence:{ get:async id => {
    requests.push(id);
    if (opts.throwGet) throw Error('private-sentinel');
    return opts.reply || {ok:true, data:x.full};
  }} };
  const cur = opts.task || task;
  // The legacy reader unconditionally reused the first row, even for another suggestion.
  const snapshot = ui._n2Read ? await ui._n2Read(list, cur, 14) : x.full;
  const model = ui._buildN2Disclosure(snapshot, opts.management ? null : (opts.rec || rec), 14);
  const html = model ? ui.ThreeTierDisclosure.render(model) : '';
  assert.match(html, opts.expected || /无法核实当前证据/);
  assert.doesNotMatch(html + JSON.stringify(model), /private-sentinel|legacy-sentinel|建议区间已核验/);
  assert.deepEqual(requests, opts.noGet ? [] : ['C1']);
  if (model) {
    assert.equal(model.cells.length, 6);
    if (!opts.active || opts.management) assert.equal(model.technicalEvidence, null);
    if (!opts.active) assert.ok(model.cells.every(c=>c.tone !== 'success'));
  }
  checks++;
  return model;
}
(async()=>{
  const noop = () => {};
  const blocked = await draw(noop, { active:true, expected:/批次输入快照.*已阻断.*超出安全限值.*数据等级不足/ });
  assert.equal(blocked.technicalEvidence.scope,'BATCH_INPUT');
  assert.match(ui.ThreeTierDisclosure.render(blocked), /区间未单独核验/);
  await draw(noop, { management:true, active:true, expected:/批次输入快照.*已阻断/ });
  await draw(noop, { item:true, active:true, expected:/本条建议的证据快照.*已阻断/ });
  for (const option of [{management:true}, {rec:{...rec,id:24}}, {rec:{...rec,task_id:15}}, {rec:{...rec,action_target_code:'Y'}}])
    await draw(noop, {...option,item:true,expected:/未作判断/});
  await draw(({gate, row, full})=>{
    gate.status=row.evidence_status=full.evidence_status='CONDITIONAL';
    gate.reasons=[]; gate.conditions=['MODEL_NOT_USED','ECON_ESTIMATED','OOD_UNKNOWN'];
    gate.data.grade=full.data_grade='A'; gate.safety.status=full.safety_status='WITHIN';
  }, {active:true,expected:/有条件.*本次无本厂历史数据支撑/});
  function qualified({gate, row, full}) {
    gate.status=row.evidence_status=full.evidence_status='QUALIFIED';
    gate.reasons=[]; gate.data.grade=full.data_grade='A'; gate.safety.status=full.safety_status='WITHIN';
    gate.model.status=full.model_status='QUALIFIED'; gate.ood.status=full.ood_status='IN_DOMAIN';
    gate.economic.status=full.economic_status='ACTUAL_COMPLETE';
  }
  await draw(qualified, {active:true,expected:/批次输入快照.*合格/});
  await draw(x=>{ qualified(x); x.full.safety_status=x.gate.safety.status='EXCEEDED'; });
  await draw(x=>{ qualified(x); x.full.model_status=x.gate.model.status='NOT_USED'; });
  await draw(({full})=>full.snapshot_status='STALE', {expected:/已失效/});
  await draw(({full})=>full.snapshot_status='REVOKED', {expected:/已撤销/});
  await draw(({full})=>full.superseded_by_snapshot_id='C2', {expected:/已被替代/});
  await draw(({row})=>row.snapshot_contract_version=1, {expected:/历史快照/,noGet:true});
  await draw(noop, {list:{ok:true,data:[]},expected:/未找到本批次/,noGet:true});
  await draw(noop, {task:{id:14},list:{ok:true,data:[]},expected:/^$/,noGet:true});
  await draw(noop, {list:{ok:false,data:[]},noGet:true});
  await draw(noop, {throwGet:true});
  await draw(noop, {reply:{ok:false,data:sample().full}});
  await draw(({row})=>row.task_id=13, {noGet:true});
  await draw(({row})=>row.batch_id='B2', {noGet:true});
  for(const mutate of [
    x=>x.full.task_id=13, x=>x.full.id='C2', x=>x.full.process_code='Q',
    x=>x.full.snapshot_sha256='a'.repeat(64), x=>x.full.evidence.production_batch_id='B2',
    x=>x.full.invalidated_at='2027-03-01', x=>x.full.evidence.consumer_refs={},
    x=>x.gate.reasons=[], x=>x.gate.scope='RECOMMENDATION', x=>x.gate.data.task_id=13,
    x=>x.gate.model.status='QUALIFIED', x=>x.gate.safety.status='WITHIN',
    x=>x.gate.status='QUALIFIED', x=>x.gate.recommendation_id=23,
  ]) await draw(mutate);
  assert.match(page, /await _n2Read\(_fetched\[5\], taskObj, taskId\);\s+if \(!stillHere\(\)\) return;/);
  // Suspend at the real first-row get. A late result must not reach the next render phase.
  const begin = page.indexOf('window.viewDecisionDetail =');
  const end = page.indexOf('    // 构建 field_code', begin);
  assert.ok(begin > 0 && end > begin);
  vm.runInContext(page.slice(begin,end) + 'return "continued"; } catch(e) { throw e; } };', ui);
  Object.assign(ui, { currentUserInfo:{id:17}, currentPage:'page-decision-center',
    ensureFieldMeta:async()=>{}, _setDecisionPipelineOptions:()=>{}, gwUnwrap:r=>r && r.data });
  async function route(change, wanted) {
    const x = sample();
    const ok = async()=>null;
    let unblock, saw;
    const called = new Promise(resolve=>{ saw=resolve; });
    ui.api = { recommendation:{ listByTask:async()=>[{...rec,expert_decision_status:'pending'}] }, task:{ getById:async()=>task },
      ml:{ getPrediction:ok }, audit:{ listDecisionSnapshots:ok },
      productionEvidence:{ listByTask:async()=>({ok:true,data:[x.row]}), get:()=>new Promise(resolve=>{
        unblock=resolve; saw();
      }) } };
    const pending=ui.viewDecisionDetail(14);
    await Promise.race([called,pending.then(()=>{throw Error('did not reach get');})]);
    change(); unblock({ok:true,data:x.full});
    assert.equal(await pending, wanted); checks++;
  }
  await route(noop,'continued');
  await route(()=>{ui.currentUserInfo={id:17};});
  await route(()=>{ui._currentDecisionTaskId=13;});
  await route(()=>{ui.currentPage='page-dashboard';});
  console.log('PASS Q203 decision v2', checks);
})().catch(e=>{console.error(e);process.exitCode=1;});
