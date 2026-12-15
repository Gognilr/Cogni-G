'use strict';

// Call the real two-stage service with a synthetic SQLite world. Only the wire
// transport is replaced: both previews, graph restoration, rules, final write
// and local audit go through production code. No external endpoint is contacted.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { app } = require('electron');
const {freshGraphTask} = require('./helpers/v70-fresh-graph-task');
const { buildWorld, dist } = require('./helpers/s4-deduction-world');
const timeout = setTimeout(() => { console.error('W41 absolute watchdog'); app.exit(1); }, 120000);
const near = (a,b,tolerance=1e-10) => assert.ok(Number.isFinite(a) && Math.abs(a-b) <= tolerance, `${a} != ${b}`);
let cases = 0;
const pass = name => { cases++; console.log('PASS ' + name); };

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-w41-'));
  let database, approval, transport, original, exitCode = 1;
  try {
    app.setPath('userData', dir);
    database = require(dist('main','database'));
    database.initDatabase(path.join(dir,'synthetic.db'));
    require(dist('services','seed-data')).initializeSeedData();
    const w = buildWorld(), db = w.db;
    const mech = require(dist('services','mechanism-correlation-service')).mechanismCorrelationService;
    const quantities = require(dist('services','industrial-quantity-service')).industrialQuantityService;
    const temp = 's42t_temp', delta = 's42t_other';
    db.prepare("UPDATE field_dictionary SET standard_field_type='temperature' WHERE field_code=?").run(temp);
    db.prepare("UPDATE field_dictionary SET standard_field_type='temperature_delta' WHERE field_code=?").run(delta);
    quantities.clearCache();
    const row = mech.list().find(r => r.name === 'Arrhenius 温度敏感性' && r.builtin);
    assert.ok(row, 'real factory preset');
    // Simulate an existing pre-upgrade binding; evaluation must not rewrite it.
    db.prepare('UPDATE mechanism_correlations SET binding_json=? WHERE id=?').run(JSON.stringify({$temp_k:temp}), row.id);
    const arr = mech.list().find(r => r.id === row.id);
    const val = (field,v,unit) => ({ [field]: { value:v, unit } });
    const evaluate = (r,left,right) => mech.evaluateCorrelation(r,left,right);
    let e = evaluate(arr,val(temp,500,'K'),val(temp,226.85,'℃'));
    assert.equal(e.passed,true,JSON.stringify(e)); near(e.basis_value,Math.exp(-50000/(8.314*500)),1e-14); near(e.target_value,e.basis_value,1e-14);
    e = evaluate(arr,val(temp,350,'℃'),val(temp,623.15,'K'));
    assert.equal(e.passed,true); near(e.basis_value,Math.exp(-50000/(8.314*623.15)),1e-14); near(e.target_value,e.basis_value,1e-14);
    const fieldRow = (slot,code,label) => ({ ...arr, builtin:0, pack_id:null,
      expr_json:JSON.stringify({t:'field',code:slot}), binding_json:JSON.stringify({[slot]:code}),
      placeholder_labels_json:JSON.stringify({[slot]:label}) });
    e = evaluate(fieldRow('$t',temp,'温度(℃)'),val(temp,500,'K'),val(temp,500,'K'));
    near(e.target_value,226.85);
    e = evaluate(fieldRow('$t',temp,'绝对温度(K)'),val(temp,350,'℃'),val(temp,350,'℃'));
    near(e.target_value,623.15);
    pass('factory formula and explicit target units: 500 K = 226.85 °C, 350 °C = 623.15 K');
    const one = val(delta,10,'K'), diff = fieldRow('$t',delta,'温差(Δ℃)');
    e = evaluate(diff,one,val(delta,10,'℃')); assert.equal(e.passed,true,JSON.stringify(e)); near(e.target_value,10);
    const unknown = r => { assert.equal(r.passed,null,JSON.stringify(r)); assert.equal(r.skipped,true); assert.equal(r.target_value,undefined); };
    unknown(evaluate(fieldRow('$t',delta,'绝对温度(K)'),one,one));
    unknown(evaluate(fieldRow('$t',temp,'温差(ΔK)'),val(temp,10,'℃'),val(temp,10,'℃')));
    unknown(evaluate(arr,val(temp,5,'MPa'),val(temp,5,'MPa')));
    unknown(evaluate(arr,val(temp,0,'K'),val(temp,273,'K')));
    unknown(evaluate(fieldRow('$t',temp,'无声明'),val(temp,5,'℃'),val(temp,5,'℃')));
    unknown(evaluate(arr,{},{}));
    const expr = { ...fieldRow('$k',temp,'温度(K)'), expr_json:JSON.stringify({t:'bin',op:'-',l:{t:'field',code:'$k'},r:{t:'field',code:'$c'}}),
      binding_json:JSON.stringify({$k:temp,$c:temp}),placeholder_labels_json:JSON.stringify({$k:'温度(K)',$c:'温度(℃)'}) };
    e=evaluate(expr,val(temp,500,'K'),val(temp,350,'℃')); near(e.basis_value,273.15); near(e.target_value,273.15);
    assert.equal(mech.list().find(r=>r.id===arr.id).binding_json,arr.binding_json);
    pass('slot isolation, delta vs absolute, missing/mismatched evidence, binding preserved');

    const { externalModelCallService: svc, admitRestoredCandidates } = require(dist('services','external-model-call-service'));
    const engine = require(dist('services','rule-engine-service')).ruleEngineService;
    const config = require(dist('services','model-config-service')).modelConfigService;
    const routing = require(dist('repositories','routing-policy-repository')).routingPolicyRepository;
    transport = require(dist('services','outbound','http-transport')); original = transport.executeHttpAttempt;
    approval = require(dist('main','outbound-preview-approval'));
    let provider = config.saveProvider({id:'w41-graph', name:'合成', provider_type:'cloud',vendor:'custom',
      endpoint_url:'https://example.invalid/v1/chat/completions',api_key:'synthetic-only',model_name:'synthetic',enabled:true,timeout_ms:1000});
    svc.setConfig(config.buildProviderCallConfig(provider));
    routing.setConfig({call_mode:'two_stage',tool_loop_enabled:false},'w41-fixture');
    approval.setOutboundPreviewWindowProvider(()=>({isDestroyed:()=>false,isMinimized:()=>false,show(){},focus(){},
      webContents:{isDestroyed:()=>false,send(ch,r){if(ch==='model:outboundPreviewRequired') approval.resolveOutboundPreviewApproval(r.preview_id,r.task_id,r.can_send?r.request_sha256:null);}}}));
    // Do not let unrelated demo rules change the constraints of the synthetic task.
    db.prepare('UPDATE constraint_rules SET enabled=0').run();
    const identity=require(dist('services','outbound','outbound-identity-projection'));
    let calls=0, currentTask=0, priorAlias=null, target=temp, mode='ok';
    transport.executeHttpAttempt = async (url,headers,body) => {
      assert.equal(url,provider.endpoint_url); calls++;
      const text=JSON.parse(body).messages.map(m=>m.content).join('\n');
      const node=(text.match(/\bNode_[A-F0-9]{8}\b/)||[])[0];
      const local=provider.provider_type==='local';
      const alias=(text.match(/\bF_[A-F0-9]{4,20}\b/)||[])[0] || (local?node:null);
      assert.ok(alias && node,'real graph request');
      if (local) {
        assert.equal(new URL(url).hostname,'127.0.0.1','raw task data must stay on the loopback mock');
        assert.ok(text.includes(temp),'local request really carries the synthetic original field code');
      }

      const metric = local ? target : mode==='stale-field' ? priorAlias
        : target===temp ? identity.fieldAliasForClassification(currentTask,temp) : target;
      if (!local && calls===2 && target===temp && mode!=='stale-field') {
        assert.match(metric,/^F_[A-F0-9]{20}$/); assert.ok(text.includes(metric),'cloud response may only echo an alias sent in this call');
        assert.ok(!text.includes(temp),'cloud request must not carry original synthetic field');
      }
      const response = calls===1 ? {anomalies:[{field:alias,observation:'合成偏差',severity:'low'}],root_cause_ranking:[],summary:'合成待核查诊断'}
        : {target_node:mode==='unknown-node'?'Node_AAAAAAAA':node,action_type:'HOLD',target_metric:metric,reasoning_chain:'这是合成测试解释，仅用于验证规则与建议写入。'};
      return {ok:true,httpStatus:200,responseText:JSON.stringify({choices:[{message:{content:JSON.stringify(response)}}]}),thrownError:null,isTimeout:false,isRetryable:false};
    };
    const task = (scaleup=false) => {
      const id=freshGraphTask(w);
      db.prepare('UPDATE analysis_tasks SET outbound_permission=1,task_type=? WHERE id=?').run(scaleup?'scale_up_deduction':'current_optimization',id);
      return id;
    };
    const count=(table,id,condition='')=>db.prepare(`SELECT count(*) n FROM ${table} WHERE ${table==='audit_logs'?'action_target_id':'task_id'}=? ${condition}`).get(id).n;
    const run=async (id,expected) => {
      calls=0; currentTask=id;
      if(provider.provider_type==='local') {
        db.prepare("UPDATE analysis_tasks SET forced_routing_policy='local_only',outbound_permission=0 WHERE id=?").run(id);
        db.prepare("UPDATE task_process_metric_values SET is_external_send=0 WHERE task_id=? AND field_code=?").run(id,temp);
      }
      const r=await svc.callExternalModel(id,'W41 合成',{forceProviderId:provider.id,suppressFinalTransition:true});
      assert.equal(calls,2,JSON.stringify({error:r.error_message,calls}));
      assert.equal(r.success,expected,r.error_message);
      assert.equal(count('recommendations',id),expected?1:0);
      assert.equal(count('audit_logs',id,"AND action_code='GRAPH_MODE_RECOMMENDATION_SAVED'"),expected?1:0);
      return r;
    };
    const good=task();
    await run(good,true);
    assert.equal(db.prepare('SELECT action_target_code FROM recommendations WHERE task_id=?').get(good).action_target_code,temp);
    assert.ok(count('rule_check_logs',good,"AND check_stage='second' AND passed=1 AND determinate=1")>=1);
    const logged=db.prepare("SELECT detail_json FROM audit_logs WHERE action_target_id=? AND action_code='GRAPH_MODE_RECOMMENDATION_SAVED'").get(good);
    assert.equal(JSON.parse(logged.detail_json).target_metric,temp);
    priorAlias=identity.fieldAliasForClassification(good,temp);
    pass('cloud HMAC wire alias restored to task canonical field in stored row and local audit');

    const addForbidden=() => db.prepare(`INSERT INTO constraint_rules
      (rule_code,rule_name,rule_type,target_scope_type,target_scope_code,trigger_expression,priority_level,hit_action,enabled,binding_form,binding_json)
      VALUES ('W41-forbid','Synthetic forbidden','forbidden_adjustment','metric',?,'合成','medium','block',1,'forbidden',?)`)
      .run(temp,JSON.stringify({form:'forbidden',fields:[temp],max_change:null,direction:'both'}));
    addForbidden();
    let id=task(); await run(id,false);
    const proof=db.prepare("SELECT violations_json FROM rule_check_logs WHERE task_id=? AND check_stage='second' ORDER BY id DESC LIMIT 1").get(id);
    assert.ok(JSON.parse(proof.violations_json).some(v=>v.field_code===temp && v.violation_level==='HARD_VIOLATION' && v.range_end==='structured'));
    const mixed=admitRestoredCandidates(id,[{field_code:temp},{field_code:'s42t_prod'}]);
    assert.ok(mixed.ok,JSON.stringify(mixed)); assert.deepEqual(mixed.candidates,[{field_code:'s42t_prod'}]);
    assert.ok(count('rule_check_logs',id,"AND check_stage='second' AND passed=1") >= 1);
    pass('no-magnitude forbidden rejected, unaffected candidate rechecked');
    db.prepare("DELETE FROM constraint_rules WHERE rule_code='W41-forbid'").run();
    target='not_a_task_field'; id=task(); await run(id,false);
    assert.ok(count('audit_logs',id,"AND action_code='DECISION_EVIDENCE_BLOCKED'")>=1);
    target=temp; mode='stale-field'; await run(task(),false); mode='ok';
    id=task(true); await run(id,false); // Real scale-up mode requires both range ends.
    mode='unknown-node'; id=task(); await run(id,false); mode='ok';
    for (const failure of ['unknown','error']) {
      const orig=engine.checkRestoredRecommendations;
      engine.checkRestoredRecommendations=function(...args) {
        if(failure==='error') throw new Error('synthetic read failure');
        return {...orig.apply(this,args),passed:true,determinate:false};
      };
      try { await run(task(),false); } finally { engine.checkRestoredRecommendations=orig; }
    }
    pass('task-external, real hard range, unresolvable node, unknown and failed checks never persist');
    provider=config.saveProvider({id:'w41-loopback',name:'合成本机',provider_type:'local',vendor:'custom',
      endpoint_url:'http://127.0.0.1:11434/v1/chat/completions',api_key:'synthetic-only',model_name:'synthetic',enabled:true,timeout_ms:1000});
    target=temp; mode='ok';
    const localGood=task(); await run(localGood,true);
    assert.equal(db.prepare('SELECT action_target_code FROM recommendations WHERE task_id=?').get(localGood).action_target_code,temp);
    assert.ok(count('rule_check_logs',localGood,"AND check_stage='second' AND determinate=1 AND passed=1")>=1);
    addForbidden(); const denied=task(); await run(denied,false);
    assert.ok(count('rule_check_logs',denied,"AND check_stage='second' AND passed=0")>=1);
    db.prepare("DELETE FROM constraint_rules WHERE rule_code='W41-forbid'").run();
    target='synthetic_field_outside_local_task'; const outside=task(); await run(outside,false);
    assert.ok(count('rule_check_logs',outside,"AND check_stage='second' AND passed=0")>=1);
    pass('real local-only route: explicit loopback transport, no outbound permission, non-external metric, forbidden/outside zero writes');
    exitCode=0;
  } catch (e) { console.error(e.stack||e); }
  finally {
    if (approval) approval.setOutboundPreviewWindowProvider(null);
    if (transport && original) transport.executeHttpAttempt=original;
    if (database) database.closeDatabase();
    // Electron retains profile files until process exit. The CI temp-root owner cleans after exit.
    console.log('isolated_fixture='+dir); clearTimeout(timeout);
    console.log(JSON.stringify({suite:'w41-graph-gate-and-units',cases,passed:exitCode===0})); app.exit(exitCode);
  }
}).catch(e=>{console.error(e);app.exit(1);});
