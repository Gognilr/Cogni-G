'use strict';
// Restore one old behaviour in memory; never rewrite shared working-tree files.
const fs=require('fs'),path=require('path'),Module=require('module'),ts=require('typescript');
const root=path.resolve(__dirname,'..');
const ownIndex=process.argv.findIndex(arg=>arg.replace(/\\/g,'/').endsWith('/v69-n1-mutation-child.js'));
const args=process.argv.slice(ownIndex+1),kind=args[0],target=args[1];
const rules={
 t1service:['src/services/external-model-call-service.ts','...completionAuditDetail(responsePayload,attemptResult?.completion,_recCountThisCall),',''],
 t7prefix:['src/main/packaged-debug-policy.ts','^(?:--|-|\\/)','^--'],
 t7gatewayprefix:['CdpGateway/src/main/packaged-debug-policy.ts','^(?:--|-|\\/)','^--'],
 t8send:['CdpGateway/src/main/index.ts','const approved=consumeGatewayApproval(event.sender.id,cdpPayload,[config],approval);','const approved={requests:[{bodySha256:bodySha256(buildChatRequestBody(extractOutboundMessages(cdpPayload),{model:String(config.model)}))}]};'],
 t8multi:['CdpGateway/src/main/index.ts','approved=consumeGatewayApproval(event.sender.id,cdpPayload,models,approval);','approved={requests:models.map(cfg=>({bodySha256:bodySha256(buildChatRequestBody(sharedMessages,{model:String(cfg.model)}))}))} as any;'],
 t8hash:['CdpGateway/src/main/index.ts',"config.approvedBodySha256 || ''",'config.approvedBodySha256 || bodySha256(body)'],
 t6census:['CdpGateway/src/renderer/index.html','id="dropZone"','id="dropZone" onclick="window.__legacyConfirm()"'],
 t25:['docs/V6.8/新机器装机测试清单-20261015.md','已被','仍由'],
 t3goal:['src/services/outbound/outbound-identity-projection.ts', 'const inventory = buildInventory(taskId);\n  const db = getDatabase();', 'return payload;\n  const inventory = buildInventory(taskId);\n  const db = getDatabase();'],
 t3draft:['src/services/closed-loop-service.ts','recommendationRepository.listRecommendationsByTask(taskId).map(rec => restoreOutboundIdentityPayload(taskId, rec))','recommendationRepository.listRecommendationsByTask(taskId)'],
 t5:['CdpGateway/src/renderer/index.html','文件本身不加密','AES-256 加密数据包'],
 t7:['src/main/packaged-debug-policy.ts','if (!packaged || ALLOW_PACKAGED_DEBUG)','if (true || !packaged || ALLOW_PACKAGED_DEBUG)'],
 t9:['src/services/task-state-machine.ts',"if (outcome === 'cancelled') {","if (false && outcome === 'cancelled') {"],
 t9choice:['src/renderer/pages/task-readiness.js','!offlineLicensed && ',' '],
 t10:['src/main/ipc/model.ts',"if(current?.task_status==='analysis_failed' && !taskStateMachine.transition(taskId,TaskStatus.READY_FOR_REVIEW,operator))", "if(false && current?.task_status==='analysis_failed' && !taskStateMachine.transition(taskId,TaskStatus.READY_FOR_REVIEW,operator))"],
 t11:['src/renderer/pages/data-gateway/operator-import-panel.js',"_mode !== 'LIMS' && plan.tag_list_active === true","_mode !== 'LIMS' && plan.decisions.some(function(d){return d.method==='TAG_LIST_EXACT' && d.disposition==='NEEDS_CONFIRMATION';})"],
 t12:['src/services/duplicate-import-preview.ts','if (!processCode) return null;','return null;\n  if (!processCode) return null;'],
 t13:['src/services/file-evidence-window.ts','export const TAIL_WINDOW_MAX_HOURS = 24;','export const TAIL_WINDOW_MAX_HOURS = 8;'],
 t14:['src/renderer/pages/page-decision-center.js',"var body=escapeHtml(decisionNarrativeText(sentence));","var body=escapeHtml(sentence);"],
 t17:['src/renderer/app.js',"h.readiness_code === 'MODEL_NOT_LOADED'","false"],
 t20:['src/renderer/app.js',"return formatDate(raw);","return formatDate(dateStr);"],
 t21:['src/renderer/pages/data-gateway/operator-import-panel.js',"if (tagPrefilled) body +=","if (false) body +="],
 t22:['src/renderer/pages/onboarding-wizard.js','if (!selected && !_ow.packFile) {','if (false && !selected && !_ow.packFile) {'],
 t23:['src/renderer/app.js',"t('模式: 沙箱 · 仅本地')","t('模式: 仅云端')"],
};
const selected=rules[kind];if(!selected)throw new Error('unknown mutation '+kind);
let applied=0;
const originalRead=fs.readFileSync.bind(fs);
function change(file,source){
 const relative=path.relative(root,String(file)).replace(/\\/g,'/');
 if(relative!==selected[0])return source;
 if(!source.includes(selected[1]))throw new Error('Mutation anchor missing: '+kind);
 applied++;return source.replace(selected[1],selected[2]);
}
fs.readFileSync=function(file,options){const content=originalRead(file,options);if(typeof content==='string')return change(file,content);return content;};
const jsLoader=Module._extensions['.js'];
Module._extensions['.js']=function(mod,file){
 const relative=path.relative(root,file).replace(/\\/g,'/');
 if(relative.startsWith('dist/') && selected[0]==='src/'+relative.slice(5).replace(/\.js$/,'.ts')){
  const sourceFile=path.join(root,selected[0]);const source=change(sourceFile,originalRead(sourceFile,'utf8'));
  return mod._compile(ts.transpileModule(source,{compilerOptions:{module:1,target:9,esModuleInterop:true}}).outputText,file);
 }
 return jsLoader(mod,file);
};
// Draft regression must restore both old generation and old persistence safeguards.
if(kind==='t3draft'){
 const previous=Module._extensions['.js'];
 Module._extensions['.js']=function(mod,file){
  if(file.replace(/\\/g,'/').endsWith('/dist/services/experience-draft-service.js')){
   let source=originalRead(file,'utf8').replace(/const restored = \(0, outbound_identity_projection_1.restoreOutboundIdentityPayload\)\(taskId, draft\);/,'const restored = draft;').replace(/\(0, legacy_material_aliases_1.assertNoOutboundAliases\)\(restored\);/g,'');
   return mod._compile(source,file);
  }
  return previous(mod,file);
 };
}
process.on('exit',()=>console.log('MUTATION_APPLIED '+kind+' '+applied));
process.argv=[process.argv[0],path.resolve(root,target),...args.slice(2)];
require(path.resolve(root,target));
