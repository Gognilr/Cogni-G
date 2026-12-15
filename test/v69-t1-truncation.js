'use strict';
const assert=require('assert'),http=require('http'),fs=require('fs'),vm=require('vm');
const {app,BrowserWindow}=require('electron');
app.whenReady().then(async()=>{
  const database=require('../dist/main/database');database.initDatabase(':memory:');
  const {v2ProtocolAdapter}=require('../dist/services/v2-protocol-adapter');
  const {executeHttpAttempt}=require('../dist/services/outbound/http-transport');
  const {completionAuditDetail,retryTruncatedCompletion}=require('../dist/services/outbound/truncated-completion');
  const rec={recommendation_code:'REC1',suggestion_five_part:{goal:{goal_type:'quality_target',goal_text:'合成目标'},action:{action_target_code:'synthetic',action_target_name:'合成温度'}}};
  const text='{"recommendations":['+JSON.stringify(rec)+',{"recommendation_code":"REC2","suggestion_five_part":';
  let requests=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{requests.push(JSON.parse(body));res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:null}]})+'\n\n');res.end('data: '+JSON.stringify({choices:[{delta:{},finish_reason:'length'}],usage:{completion_tokens:32}})+'\n\ndata: [DONE]\n\n');});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let win,failed=0;
  const check=async(name,fn)=>{try{await fn();console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+': '+e.message);}};
  try{
    const endpoint='http://127.0.0.1:'+server.address().port;
    const body=JSON.stringify({model:'synthetic',messages:[],max_tokens:32,stream:true});
    const first=await executeHttpAttempt(endpoint,{'Content-Type':'application/json'},body,1000);
    const parsed=v2ProtocolAdapter.parseResponsePayload(JSON.parse(first.responseText).choices[0].message.content);
    await check('T1_SALVAGED_RESULT_EXPLICIT_MARKER',()=>{assert.equal(parsed.truncated,true);assert.equal(parsed.salvaged_count,1);});
    await check('Q214_NON_JSON_OR_ERROR_RESULT_REFUSED', () => {
      for (const body of ['Inference failed: insufficient quota', '{"error":"quota"}', '{}']) {
        assert.equal(v2ProtocolAdapter.parseResponsePayload(body), null);
      }
      assert.ok(v2ProtocolAdapter.parseResponsePayload('{"result_summary":"合成诊断","diagnostic_findings":[{"finding":"合成观察"}]}'));
    });
    const audit=require('../dist/repositories/audit-repository').auditRepository;
    // Execute the actual service persistence callback, with real SQLite audit sealing.
    // This is the permitted service-segment gate; it does not claim full callExternalModel coverage.
    const service=fs.readFileSync('src/services/external-model-call-service.ts','utf8');
    const start=service.lastIndexOf('persistBusinessAudit: () => {');
    const finish=service.indexOf('\n    };',start);
    assert.ok(start>=0 && finish>start,'T1_SERVICE_AUDIT_SEGMENT_FOUND');
    const segment=service.slice(start+'persistBusinessAudit: '.length,finish).trim().replace(/,$/,'');
    const scope={exports:{},require,JSON,CallStatus:{SUCCESS:'success'},callStatus:'success',isLocalProvider:true,
      responsePayload:parsed,attemptResult:first,_recCountThisCall:1,taskId:1,operatorName:'合成测试',requestId:'synthetic',durationMs:1,
      AuditActionCode:{MODEL_CALL_SUCCEEDED:'MODEL_CALL_SUCCEEDED'},auditRepository:audit,completionAuditDetail,createDecisionEvidence:()=>({synthetic:true})};
    vm.runInNewContext(require('typescript').transpileModule('('+segment+')();',{compilerOptions:{module:1,target:9}}).outputText,scope);
    const event=database.getDatabase().prepare("SELECT * FROM audit_logs WHERE action_code='MODEL_CALL_SUCCEEDED' ORDER BY id DESC LIMIT 1").get();
    await check('T1_AUDIT_PARTIAL_SUCCESS',()=>{const row=database.getDatabase().prepare("SELECT detail_json FROM audit_logs WHERE action_code='MODEL_CALL_SUCCEEDED' ORDER BY id DESC LIMIT 1").get();const actual=JSON.parse(row.detail_json);assert.equal(actual.completion_state,'partial_success');assert.equal(actual.finish_reason,'length');assert.equal(actual.usage.completion_tokens,32);});
    const source=fs.readFileSync('src/renderer/pages/page-decision-center.js','utf8');
    const begin=source.indexOf('function renderPartialCompletionWarning('),end=source.indexOf('\nwindow.viewDecisionDetail',begin);
    const ctx={t:(s,v)=>s.replace('{n}',v?.n),escapeHtml:s=>String(s).replace(/</g,'&lt;'),gwAction:()=> 'data-action="dec.cloneTask"'};
    vm.createContext(ctx);vm.runInContext(source.slice(begin,end),ctx);
    const html=ctx.renderPartialCompletionWarning([event],1);
    win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    await check('T1_DECISION_DOM_PARTIAL_WARNING',async()=>{const text=await win.webContents.executeJavaScript("document.querySelector('[role=alert]')?.textContent || ''");assert.match(text,/只收到 1 条完整建议/);assert.match(text,/重新分析/);});
    await check('Q216_ARCHIVED_AUDIT_AND_LATER_SUCCESS_KEEP_PARTIAL_WARNING', () => {
      const snapshots = [{ completion_json: '{"truncated":false}' }, { completion_json: '{"truncated":true,"salvaged_count":2}' }];
      assert.match(ctx.renderPartialCompletionWarning([], 1, [{ completion_truncated: 0 }, { completion_truncated: 1 }], snapshots), /只收到 1 条完整建议/);
      assert.match(ctx.renderPartialCompletionWarning([], 1, [], snapshots), /只收到 2 条完整建议/);
    });
    await retryTruncatedCompletion({attempt:first,reasoning:true,body,maxTokens:32,allowed:()=>true,execute:b=>executeHttpAttempt(endpoint,{'Content-Type':'application/json'},b,1000)});
    await check('T1_REASONING_SINGLE_RETRY_HIGHER_BUDGET',()=>{assert.equal(requests.length,2);assert.ok(requests[1].max_tokens>requests[0].max_tokens);});
  }finally{if(win)win.destroy();await new Promise(resolve=>server.close(resolve));database.closeDatabase();}
  app.exit(failed?1:0);
}).catch(e=>{console.error(e);app.exit(1);});
