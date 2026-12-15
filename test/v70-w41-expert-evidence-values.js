'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const s=fs.readFileSync(path.join(__dirname,'../src/renderer/pages/page-decision-center.js'),'utf8');
const h={window:{},gwRegisterActions(){},t:x=>x,icon:()=>'',fieldLabel:x=>x,escapeHtml:x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')};
vm.createContext(h);vm.runInContext(s,h);
test('Q071: versioned evidence coordinates and the absence of numbers survive the expert table',()=>{
 const html=(actual,limit,unit)=>h.renderDecisionRuleCheckSection({determinate:true,passed:false,violations:[{field_code:'fixture',rule_description:'witness',violation_level:'HARD_VIOLATION',actual_value:actual,limit_value:limit,unit}]},null);
 const both=html(0,1.234567777,'kg/h'); assert.match(both,/>0 kg\/h</);assert.match(both,/>1\.23457 kg\/h</);
 assert.match(html(1e-10,0,'ratio'),/>1e-10 ratio</);
 const close=html(0.30000000000000004,0.3,'unit');assert.match(close,/>0\.30000000000000004 unit</);assert.match(close,/>0\.3 unit</);
 const absent=html(null,Infinity,'unit');assert.equal((absent.match(/>—<\/td>/g)||[]).length,2);assert.doesNotMatch(absent,/0 unit|Infinity|NaN/);
 assert.match(html(5,2,undefined),/>5<\/td>/);assert.doesNotMatch(html(3,1,'<i>'),/<i>/);
});
