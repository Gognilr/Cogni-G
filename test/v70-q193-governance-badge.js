'use strict';
// Joint check: use the governance renderer and the actual shared badge, not its 06-R stand-in.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const read = file => fs.readFileSync('src/renderer/' + file, 'utf8');
const dict = read('locales/en.js'), badge = read('pages/production-status.js');
const page = read('pages/page-ml-monitor.js');
function section(first, end) {
  const start = page.indexOf(first), stop = page.indexOf(end, start);
  assert(start >= 0 && stop > start, first);
  return page.slice(start, stop);
}
const pageCode = section('window.mlOnProcessChange = async function', 'function _mlTrainingSourceLabel') +
  section('function _mlGovernanceGate(', 'var _mlLedgerSeq');
async function check(english, badgeFirst) {
  const host = {innerHTML:''}, ok = data => ({ok:true,data});
  const row = {id:1,status:'active',process_code:'p',model_version:'m1'};
  const gates = {DATA:true,TIME_HOLDOUT:true,BATCH_HOLDOUT:true,ENGINEERING_TOLERANCE:true,OOD:true,SHADOW:true,
    D1_BACKTEST:true,CURRENT_SHADOW:true};
  const q = {model_registry_id:1,qualification_status:'QUALIFIED',engineering_complete:true,evidence_complete:true,gate_results:gates};
  const ctx = vm.createContext({
    currentUserInfo:{id:1,role:'admin'}, _mlCurrentProcessCode:'p', _mlGovernanceRows:[],
    _mlLifecycleAdmin:()=>true, gwAction:String, formatUtcDate:String, icon:String, escapeHtml:String,
    document:{getElementById:id=>id==='mlGovernanceList'?host:null},
    api:{modelRegistry:{list:()=>ok([row]), listTrainingReceipts:()=>ok([])},
      modelQualification:{listLatest:()=>ok({1:q}),readinessProgress:()=>ok({model_registry_id:1,process_code:'p',thresholds_frozen:false,total_verified:0})}}
  });
  ctx.window = ctx;
  if (badgeFirst) vm.runInContext(badge, ctx);
  vm.runInContext(dict, ctx);
  ctx.t = key => english ? ctx.__I18N_EN[key] || key : key;
  vm.runInContext(pageCode, ctx);
  if (!badgeFirst) vm.runInContext(badge, ctx);
  const render = async (status, label) => {
    await ctx.mlRefreshModelGovernance();
    assert.ok(host.innerHTML.includes('production-status-' + status + '">' + label + '</span>'), label);
    assert.ok(!host.innerHTML.includes('production-status-qualified'));
  };
  await render('conditional', english?'Passed the last assessment; recheck before use':'最近评估合格，使用时须复核');
  gates.CURRENT_SHADOW=false;
  await render('blocked', english?'Formal recommendation model gate not met':'尚未满足正式建议模型门');
  gates.CURRENT_SHADOW=true;
  row.status='approved';
  await render('blocked', english?'Approved, not active':'已批准，未激活');
  assert.ok(ctx.productionStatusBadge(null, 'OK').includes(english?'>Unassessed<':'>未评估<'));
  assert.ok(ctx.productionStatusBadge('CONDITIONAL').includes(english?'>Conditional<':'>有条件<'));
  assert.ok(ctx.productionStatusBadge('EXPERIMENTAL').includes(english?'>Experimental<':'>试运行<'));
  assert.equal(ctx.t('历史最近采样'), english?'Nearest historian sample':'历史最近采样');
}
(async()=>{
  for (const english of [false,true]) for (const first of [false,true]) await check(english,first);
  console.log('PASS Q193 GOVERNANCE + BADGE 4/4');
})().catch(e=>{console.error(e);process.exitCode=1;});
