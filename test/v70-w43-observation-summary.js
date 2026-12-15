'use strict';
// Run from repo root with node test/v70-w43-observation-summary.js.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const page = fs.readFileSync('src/renderer/pages/page-decision-center.js','utf8');
const ui = { t:(s, args={})=>s.replace(/\{(\w+)\}/g, (_, k)=>args[k]),
  icon:()=>'', escapeHtml:s=>String(s).replaceAll('<','&lt;'),
  _buildN2Disclosure:()=>null, _n2Snapshot:null, taskId:7 };
vm.createContext(ui);
const start=page.indexOf('function _n2TaskSummary(');
if(start>=0) vm.runInContext(page.slice(start,page.indexOf('// P2-T7:',start)),ui);
const open=page.indexOf('var _managementDisclosure ='), end=page.indexOf('    }\n    var taskName = taskObj',open);
assert.ok(open>0 && end>open);
const block=new vm.Script(page.slice(open,end));
const original={observations:3,with_interval:1,coverage:1,error_percent:0.00012};
let checked=0;
function draw(row, shaped=true) {
  ui._n2PerformanceResp=shaped ? {ok:true,data:{...original,...row}} : row;
  ui._n2Performance=ui._n2PerformanceResp?.data;
  ui.body='';
  block.runInContext(ui); checked++;
  assert.doesNotMatch(ui.body,/NaN|Infinity|private-sentinel/);
  return ui.body;
}
const first=draw({predicted_value:'private-sentinel'});
assert.match(first,/100% \(1\/1\)/);
assert.match(first,/实绩记录 3 条，其中 1 条有区间.*不代表模型资格/);
assert.match(first,/0\.00012%/);
assert.match(first,/以预测值的绝对值为分母/);
assert.match(draw({coverage:0,error_percent:0}),/>0%<.*0% \(0\/1\)/);
assert.match(draw({with_interval:3,coverage:2/3}),/66\.67% \(2\/3\)/);
assert.match(draw({observations:100000,with_interval:100000,coverage:99999/100000}),/&lt;100% \(99999\/100000\)/);
assert.match(draw({error_percent:null,with_interval:0,coverage:null}),/未知.*无可核对区间/);
assert.match(draw({observations:0,with_interval:0,coverage:null,error_percent:null}),/暂无符合统计条件的实绩记录/);
for(const bad of [{coverage:0.5},{coverage:-1},{coverage:1.1},{coverage:null},{coverage:NaN},
  {with_interval:0},{with_interval:4},{with_interval:1.5},{observations:'3'},{observations:-1},
  {error_percent:Infinity},{error_percent:-1},{error_percent:'0'},
  {error_percent:0,observations:0,with_interval:0,coverage:null}]) {
  const html=draw(bad);assert.match(html,/未能核实任务统计/);assert.doesNotMatch(html,/%/);
}
for (const bad of [null,original,{ok:'true',data:original},{ok:false,data:original},{ok:true}])
  assert.match(draw(bad,false),/未能核实任务统计/);
console.log('PASS Q204 task observations',checked);
