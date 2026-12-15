'use strict';
// 同一用户真实路由和五个入口；只替换任务回执与 DOM，不调用模型。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {loadRenderer} = require('./helpers/renderer-vm');
const read = rel => fs.readFileSync(path.resolve(__dirname,'../src/renderer',rel),'utf8');
const app = read('app.js');
const part = (a,b) => app.slice(app.indexOf(a),app.indexOf(b,app.indexOf(a)));
const route = part('var _navSeq =', 'function _markPageEdit') +
  part('window.openDecisionForTask =','// 全流程总向导（流程条）');
const turn = () => new Promise(done => setImmediate(done));
function routeFixture() {
  const detail = [], restore = [];
  const gate = [], page = { querySelector:()=>null };
  const ctx = {
    currentUserInfo:{id:5,role:'operator'}, currentPage:'page-task-center', _appLockActive:false,
    document:{ getElementById:id=>id==='pageTitle'?{}:id.startsWith('page-')?page:null, querySelectorAll:()=>[] },
    _saveLastPage:()=>{}, isPageAllowedForCurrentRole:()=>true,
    ADMIN_PAGES:[], PAGE_FEATURE_KEYS:{}, pageTitles:{}, console,
    ensurePageRuntime:()=>new Promise(r=>gate.push(r)),
    restorePageState:async id=>{restore.push(id);return true;},
    viewDecisionDetail:async (id,visit)=>{detail.push([id,visit.seq]);return true;},
    closeDecisionDetail:()=>{restore.push('denied');},
  };
  ctx.window=ctx;
  vm.runInNewContext(route,ctx);
  return {ctx,detail,restore,gate};
}
async function main(){
  const {ctx,detail,restore,gate} = routeFixture();
  const p = 'src/renderer/pages/';
  const fixture = loadRenderer(['page-task-center','flow-guide','page-dashboard','page-attention-center','command-palette'].map(n=>p+n+'.js'), {
    WeakMap, currentUserInfo:ctx.currentUserInfo, isPageAllowedForCurrentRole:()=>true,
    document:{ getElementById:()=>null, addEventListener:()=>{}, querySelector:()=>null },
    window:{ openDecisionForTask:ctx.openDecisionForTask }
  });
  const entries = [
    id=>fixture.actions['task.openExpertDecision'](id),
    id=>fixture.window.flowGuideContinue(id,'decision'),
    id=>fixture.actions['dash.openFinding'](id),
    id=>fixture.actions['attn.goto'](id),
    id=>fixture.window.cmdkJumpToTask({id,task_status:'awaiting_expert_decision'})
  ];
  for(let i=0;i<entries.length;i++){
    entries[i](501+i);
    gate.shift()(); await turn();
    assert.deepEqual(detail.at(-1),[501+i,i+1]);
  }
  assert.equal(detail.length,5); assert.deepEqual(restore,[]);
  for(const bad of [0,-1,1.5,'7',Number.MAX_SAFE_INTEGER+1,NaN]) assert.equal(ctx.openDecisionForTask(bad),false);
  ctx.openDecisionForTask(71);ctx.switchPage('page-dashboard');ctx.openDecisionForTask(72);
  gate.pop()();await turn();for(const ready of gate.splice(0))ready();await turn();
  assert.deepEqual(detail.map(v=>v[0]),[501,502,503,504,505,72]);
  ctx.openDecisionForTask(81);ctx.currentUserInfo={id:5,role:'operator'};gate.shift()();await turn();
  ctx.openDecisionForTask(82);ctx.isPageAllowedForCurrentRole=()=>false;gate.shift()();await turn();
  assert.equal(detail.length,6,'同 ID 换会话、撤权均不挂载');
  ctx.isPageAllowedForCurrentRole=()=>true;
  ctx.viewDecisionDetail=async()=>false;ctx.openDecisionForTask(83);gate.shift()();await turn();
  assert.deepEqual(restore,['denied'],'拒绝后回列表，不回放保存筛选或默认首条');
  // 延迟任务列表响应不得覆盖新一代导航。
  const source=read('pages/page-decision-center.js');
  const list=source.slice(source.indexOf('async function renderDecisionCenter()'),source.indexOf('// B-4: 规则检验结果渲染'));
  const content={innerHTML:'loading'};
  let release;
  Object.assign(ctx,{getPageContentEl:()=>content,_n2Request:0,ensureFieldMeta:async()=>{},
    DECISION_TASK_STATUSES:['result_generated'],showSkeleton:()=>{},
    api:{graph:{listProcesses:async()=>[]},task:{list:()=>new Promise(r=>{release=r;})}}});
  vm.runInNewContext(list,ctx);
  const old=ctx.renderDecisionCenter();await turn();
  ctx._beginPageVisit('page-decision-center');content.innerHTML='current';release({tasks:[]});await old;
  assert.equal(content.innerHTML,'current');
}
main().catch(err=>{ console.error(err);process.exitCode=1; });
