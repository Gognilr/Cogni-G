'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert'),ts=require('typescript');
function functions(source,names){const file=ts.createSourceFile('renderer.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);return file.statements.filter(node=>{const text=node.getText(file);return names.some(name=>text.startsWith('window.'+name+' =')||text.startsWith('function '+name+'('));}).map(node=>node.getText(file)).join('\n');}
async function main(){
  const decision=fs.readFileSync('src/renderer/pages/page-decision-center.js','utf8');
  const context={t:s=>s,escapeHtml:s=>String(s).replace(/</g,'&lt;')};vm.createContext(context);
  vm.runInContext(functions(decision,['decisionNarrativeText','renderDecisionNarrative']),context);
  const {applyLlmOutputPolicy}=require('../dist/services/llm-output-policy-service');
  const payload={recommendations:[{suggestion_five_part:{constraints_and_risks:{constraint_notes:['参考 REC2，当前值 520 处于安全区间[500,530]内。'],risk_notes:[]},evidence:{model_reasoning_summary:'参考 REC2。'}}}]};
  const result=applyLlmOutputPolicy(payload,{}).payload;
  assert.ok(JSON.stringify(result).includes('REC2'),'T14_REC2_RETAINED');
  const html=context.renderDecisionNarrative('参考 REC2，当前值[待本地证据复核]处于安全区间[[待本地证据复核],[待本地证据复核]]内。');
  assert.ok(html.includes('REC2'));assert.ok(!html.includes('[待本地证据复核]'),'T14_NO_BRACKET_PLACEHOLDER_CHAINS');assert.ok(html.includes('<details>'),'T14_MULTIPLE_PENDING_FOLDED');
  console.log('PASS T14_REC2_RETAINED; T14_NO_BRACKET_PLACEHOLDER_CHAINS; T14_MULTIPLE_PENDING_FOLDED');
  const app=fs.readFileSync('src/renderer/app.js','utf8');let modal={},restarts=0;const rendered={};
  const el={};const ctx={window:{api:{prompt:{listTemplates:async()=>[]},model:{listProviders:async()=>[]},ml:{health:async()=>({state:'degraded',readiness_code:'MODEL_NOT_LOADED',readiness_message:'合成：尚无本厂模型'}),getStatus:async()=>({maxRestartsHit:true,restartCount:5}),restart:async()=>{restarts++;return{ok:true,message:'合成已重启'};}}},setSbItem:(element,text,level)=>{rendered[element.id]={text,level};}},document:{getElementById:id=>(id==='statusMl'||id==='statusMode'?{id}:null)},currentUserInfo:{role:'admin'},currentRoutingPolicy:'cloud_only',t:(s,v)=>s.replace('{n}',v?.n),escapeHtml:String,gwAction:name=>'data-action="'+name+'"',showModal:(title,body,footer)=>{modal={title,body,footer};},showToast(){},gwApiErr:(_x,f)=>f,currentDateFormat:'iso'};
  vm.createContext(ctx);vm.runInContext(functions(app,['showMlStatusPanel','restartMlFromStatus','refreshRuntimeStatus','refreshStatusBar','formatDate','formatUtcDate']),ctx);
  await ctx.window.showMlStatusPanel();assert.ok(modal.footer.includes('app.restartMl'),'T17_RESTART_AFTER_LIMIT');await ctx.window.restartMlFromStatus();assert.equal(restarts,1);
  ctx.window.refreshRuntimeStatus();await new Promise(resolve=>setImmediate(resolve));assert.equal(rendered.statusMl.text,'ML服务: 可用（尚无本厂模型）');assert.equal(rendered.statusMl.level,'idle','T17_NO_MODEL_NEUTRAL');
  ctx.window._sandboxActive=true;ctx.window.refreshStatusBar();assert.equal(rendered.statusMode.text,'模式: 沙箱 · 仅本地','T23_SANDBOX_STATUS_LOCAL_ONLY');
  assert.equal(ctx.formatUtcDate('2026-10-22 01:23:00'),ctx.formatDate('2026-10-22T01:23:00Z'),'T20_SQLITE_UTC_EXPLICIT_ZONE');
  assert.notEqual(ctx.formatUtcDate('2026-10-22 01:23:00'),'2026-10-22 01:23:00','T20_FORMATTED_TIMESTAMP');
  const ledger=ts.createSourceFile('ml.js',fs.readFileSync('src/renderer/pages/page-ml-monitor.js','utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  let rowFunction;function findRow(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='_mlPredictionRowHtml')rowFunction=node.getText(ledger);ts.forEachChild(node,findRow);}findRow(ledger);assert.ok(rowFunction);
  vm.runInContext(rowFunction,ctx);
  const rowHtml=ctx._mlPredictionRowHtml({id:1,target_field_code:'synthetic',predicted_value:1,created_at:'2026-10-22 01:23:00'});
  assert.ok(rowHtml.includes(ctx.formatUtcDate('2026-10-22 01:23:00')),'T20_REAL_PREDICTION_LEDGER_ROW_LOCAL_TIME');
  console.log('PASS T20_REAL_PREDICTION_LEDGER_ROW_LOCAL_TIME');
  console.log('PASS T17_RESTART_AFTER_LIMIT; T17_NO_MODEL_NEUTRAL; T23_SANDBOX_STATUS_LOCAL_ONLY; T20_SQLITE_UTC_EXPLICIT_ZONE');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
