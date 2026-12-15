'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),Module=require('module');
const {loadRenderer}=require('./helpers/renderer-vm');const root=path.resolve(__dirname,'..');let passed=0,failed=0;
const flush=()=>new Promise(r=>setImmediate(r));
async function test(name,run){try{await run();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+': '+e.message);}}
function queue(result){const statuses=new Map([[42,'ready_for_review'],[43,'ready_for_review']]),events=[],calls=[];const filename=path.join(root,'dist/main/model-queue.js');const m=new Module(filename);m.filename=filename;const req=Module.createRequire(filename);m.require=id=>{
 // 隔离任务参考、后台增强，不能从 Node 夹具启动真实数据库或模型。
 if(id.endsWith('/outbound/task-local-reference'))return {captureTaskReferenceOrigin:()=>null};
 if(id.endsWith('/analysis-enrichment-service'))return {analysisEnrichmentService:{ensure:async()=>{}}};
 if(id.includes('external-model-call-service'))return {externalModelCallService:{setConfig:()=>{},callExternalModel:async(id,actor,opts)=>{calls.push({id,opts});return typeof result==='function'?result(id):result;},callMultiModel:async()=>{throw Error('unexpected multi');}}};
 if(id.includes('model-config-service'))return {modelConfigService:{getActiveProviderConfig:()=>null}};
 if(id.includes('task-state-machine'))return {taskStateMachine:{transition:(id,s)=>{statuses.set(id,s);events.push({type:'state',id,status:s});return true;},finalizeModelCall:(id)=>{statuses.set(id,'analysis_failed');events.push({type:'state',id,status:'analysis_failed'});return {changed:true,status:'analysis_failed'};}}};
 if(id.includes('task-repository'))return {taskRepository:{getTaskById:id=>({id,task_status:statuses.get(id)}),updateTaskStatus:(id,s)=>{statuses.set(id,s);events.push({type:'state',id,status:s});}}};
 return req(id);
 };m._compile(fs.readFileSync(filename,'utf8'),filename);m.exports.mqInit({webContents:{send:(type,payload)=>events.push({type,payload})}});return {...m.exports,statuses,events,calls};}
(async()=>{
 await test('QUEUE 快速失败后不被前端回推 calling_model',async()=>{const q=queue({success:false,call_status:'failed',error_message:'GRAPH_EMPTY_BLOCKED'});const e=loadRenderer(['src/renderer/pages/page-task-center.js'],{currentOperatorName:'队列测试',requestCapabilityToken:async()=> 'test-token',document:{getElementById:()=>null},window:{api:{model:{enqueue:async(...args)=>q.mqEnqueue(args[0],args[1],args[3])},task:{transition:async(id,s)=>{q.statuses.set(id,s);}}}}});vm.runInContext('renderTaskCenter=function(){};',e.context);await e.window.callModel(42,['chosen']);await flush();assert.strictEqual(q.statuses.get(42),'analysis_failed');assert.strictEqual(q.mqGetStatus().processing,null);});
 await test('QUEUE 主进程在失败通知前完成失败状态',async()=>{const q=queue({success:false,call_status:'failed'});q.mqEnqueue(42,'actor');await flush();const notice=q.events.findIndex(e=>e.type==='model:callComplete');const failure=q.events.findIndex(e=>e.type==='state'&&e.status==='analysis_failed');assert.ok(failure>=0&&failure<notice);});
 await test('OBS5 单选模型传到实际服务，不回落默认模型',async()=>{const q=queue({success:false,call_status:'failed'});q.mqEnqueue(42,'actor',['chosen']);await flush();assert.deepStrictEqual(q.calls[0].opts,{forceProviderId:'chosen',requestOutboundReview:false});});
 await test('QUEUE 重复入队不多发；等待项随后处理',async()=>{let resolve;const q=queue(id=>id===42?new Promise(r=>resolve=r):{success:false,call_status:'failed'});assert.strictEqual(q.mqEnqueue(42,'actor').success,true);assert.strictEqual(q.mqEnqueue(42,'actor').success,false);assert.strictEqual(q.mqEnqueue(43,'actor').success,true);await flush();assert.deepStrictEqual(q.calls.map(x=>x.id),[42]);resolve({success:false,call_status:'failed'});await flush();await flush();assert.deepStrictEqual(q.calls.map(x=>x.id),[42,43]);assert.strictEqual(q.statuses.get(43),'analysis_failed');});
 console.log(JSON.stringify({passed,failed}));process.exitCode=failed?1:0;
})().catch(e=>{console.error(e);process.exitCode=1;});
