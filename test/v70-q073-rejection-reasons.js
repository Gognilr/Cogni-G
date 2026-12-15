'use strict';
// 合成、离线；真实页面函数、注册后的 IPC、工作流和内存 SQL。模型、权限会话及与标签无关的检索为替身。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadRenderer } = require('./helpers/renderer-vm');
const catalog = require('../dist/shared/contracts/rejection-reasons');
const authority = { '../shared/contracts/rejection-reasons':catalog };
const known = { id:'equipment.capacity', category:'设备限制', label:'设备产能受限', field_code:'TEMP' };
const expected = '设备限制/设备产能受限';
const forged = { id:known.id, category:'伪造', label:'非法标签', parent:'AX', child:'BY', field_code:' TEMP ' };
const input = (id,tags) => ({ recommendation_id:id, expert_decision_status:'rejected',
  rejection_tags_json:JSON.stringify(tags), idempotency_key:'decision-' + id });

function load(relative, providers) {
  const filename = path.resolve(__dirname,'../dist/'+relative+'.js'), target = {};
  const run = vm.runInThisContext('(function(exports,require){'+fs.readFileSync(filename,'utf8')+'\n})',{filename});
  run(target, name => Object.hasOwn(providers,name) ? providers[name] : {});
  return target;
}

function harness(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE analysis_tasks(id PRIMARY KEY,task_code,task_name);
    INSERT INTO analysis_tasks VALUES (10,'AT-10','历史任务');
    CREATE TABLE recommendations(id INTEGER PRIMARY KEY, task_id DEFAULT 10, priority_level, recommendation_code,
      expert_decision_status DEFAULT 'pending', action_target_name, action_direction, goal_text DEFAULT '合成',
      final_execution_value,expert_feedback_note,rejection_tags_json,updated_at);
    INSERT INTO recommendations(id) VALUES (1),(2),(3),(4),(5),(6);
    CREATE TABLE workflow_action_logs(id INTEGER PRIMARY KEY,entity_type,entity_id,action,from_status,
      to_status,actor_user_id,actor_name,actor_role,note,content_sha256,created_at);
    CREATE TABLE causal_edges(parent,child,p_value,sample_count,edge_type,field_code,updated_at,UNIQUE(parent,child));`);
  // 适配 better-sqlite3 的数组绑定与嵌套事务；实际执行 SQL，不代写决策结果。
  const prepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = prepare(sql), all = statement.all.bind(statement);
    statement.all = (...args) => all(...(Array.isArray(args[0]) ? args[0] : args));
    return statement;
  };
  db.transaction = fn => () => {
    db.exec('SAVEPOINT stage');
    try { const result = fn(db); db.exec('RELEASE stage'); return result; }
    catch (err) { db.exec('ROLLBACK TO stage; RELEASE stage'); throw err; }
  };
  const common = { ...authority, '../main/database':{ getDatabase:()=>db }, '../shared/enums':require('../dist/shared/enums') };
  const repo = load('repositories/recommendation-repository',common);
  const workflow = load('services/workflow-service',{ ...common,
    '../shared/contracts/canonical-hash':require('../dist/shared/contracts/canonical-hash') });
  const providers = { ...common, '../repositories/recommendation-repository':repo,
    '../repositories/task-repository':{taskRepository:{
      getTaskById:()=>({task_name:'历史任务',task_code:'AT-10'}), findSimilarArchivedTasks:()=>[{task_id:10}] }} };
  const decision = load('services/recommendation-decision-workflow-service',{ ...providers, './workflow-service':workflow,
    './pinned-production-evidence': { productionActionAdmission:()=>null } });
  let bbn=0, drafts=0;
  decision.recommendationDecisionWorkflowService.sedimentRejectionDrafts = () => { drafts++; return 0; };
  const handlers = new Map();
  const {registerRuleHandlers} = load('main/ipc/rule',{
    electron:{ipcMain:{handle:(key,fn)=>handlers.set(key,fn)}}, zod:require('zod'),
    '../database':common['../main/database'], '../ipc-result':require('../dist/main/ipc-result'),
    '../logger':{ makeLogger:()=>({debug(){},warn(){}}) },
    '../../shared/contracts/rejection-reasons':catalog,
    '../../shared/contracts/recommendation-action':require('../dist/shared/contracts/recommendation-action'),
    '../../services/recommendation-decision-workflow-service':decision,
    '../../services/ml-bridge-service':{mlBridgeService:{updateBbn:async()=>{bbn++;return {ok:true,new_p_value:1};}}},
  });
  registerRuleHandlers({
    currentUser:()=>({id:1,username:'fixture',role:'operator'}),
    assertPositiveInt:id=>assert.ok(Number.isSafeInteger(id)&&id>0),
    assertEntityAccess:(kind,id,mode)=>{assert.equal(kind,'recommendation');assert.equal(mode,'write');if(id===6)throw Error('DENIED');},
  });
  const {closedLoopService} = load('services/closed-loop-service',{ ...providers,
    '../shared/scaleup-deduction-exclusion':require('../dist/shared/scaleup-deduction-exclusion'),
    './outbound/outbound-identity-projection':{restoreOutboundIdentityPayload:(_,value)=>value} });
  const {promptRenderingService:prompt} = load('services/prompt-rendering-service',{ ...providers,
    '../repositories/settings-repository':{settingsRepository:{get:()=>null}},
    '../repositories/prompt-template-repository':{promptTemplateRepository:{
      computeRenderedPromptHash:workflow.stableContentSha256,buildRenderedPromptMetadata:()=>({}) }} });
  prompt.buildKnowledgeContextFromDB = () => ({});
  prompt._buildCandidateSpaceText = prompt._buildFewShotBlock = () => '';
  const template = {role_prompt:'',task_prompt:'',data_prompt:'{{rejection_history}}',reasoning_prompt:'',output_prompt:''};
  return { db, one:(...args)=>handlers.get('recommendation:decide')({},...args),
    batch:items=>handlers.get('recommendation:decideBatch')({},items).data,
    row:id=>repo.recommendationRepository.getRecommendationDetail(id),
    logs:id=>workflow.workflowService.list('recommendation',id),
    experience:()=>closedLoopService.generateExperienceDrafts(10),
    history:()=>prompt.renderTemplate(template,{task:{id:99}}).user_text,
    calls:()=>[bbn,drafts,db.prepare('SELECT COUNT(*) AS n FROM causal_edges').get().n] };
}

test('抽屉的 16 项与主进程一致，翻译只用于展示，字段选择和批量发送保留人语',async()=>{
  let body, submitted;
  const selected=[], field={};
  const ui=loadRenderer(['src/renderer/pages/page-decision-center.js'],{
    t:key=>'EN:'+key, document:{getElementById:id=>id==='rejection-field-selectors'?field:null,querySelectorAll:()=>selected},
    window:{_rjFieldDictCache:[],gwDrawer:opts=>{body=opts.body;return {el:{addEventListener(){}},close(){}};}},
  });
  ui.window.openRejectionDrawer(null,true);
  const choices = [...body.matchAll(/<input[^>]+class="rejection-tag-cb"[^>]*>/g)].map(([html])=>{
    const get = name => html.match(new RegExp(' '+name+'="([^"]*)"'))[1];
    return {id:get('value'),category:get('data-category'),label:get('data-label')};
  });
  assert.equal(choices.length,16);
  assert.deepEqual(choices,catalog.REJECTION_REASONS);
  selected.push({value:known.id,dataset:{category:known.category,label:known.label}});
  ui.call('_renderRejectionFieldSelectors');
  assert.ok(field.innerHTML.includes('EN:设备产能受限'));
  ui.window._rejectionTagFieldMap[known.id]='TEMP';
  ui.context._doBatchReject=tags=>{submitted=JSON.parse(JSON.stringify(tags));};
  await ui.window._submitRejectionDrawer(null,true);
  assert.deepEqual(submitted,[known]);
});

test('单批实际 handler → SQLite → 经验与本机提示；伪造文案不覆盖目录，标签不是因果边', async t=>{
  const h=harness(t);
  const first=await h.one(input(1,[forged,known]));
  assert.equal(first.idempotent,false);
  const batch=h.batch([input(2,[known.id]),input(3,[{id:'invented',label:known.label,category:known.category}])]);
  assert.equal(batch.succeeded,1);assert.equal(batch.results[1].errorCode,'INVALID_PARAM');
  assert.deepEqual(JSON.parse(h.row(1).rejection_tags_json),[known]);
  assert.equal(h.row(3).expert_decision_status,'pending');
  assert.deepEqual(h.experience().map(r=>r.risk_signal),[expected,expected]);
  const rendered=h.history();
  assert.equal(rendered.split(expected).length-1,2);
  assert.doesNotMatch(rendered,/equipment\.capacity|非法标签|伪造|TEMP/);
  await Promise.resolve();
  assert.deepEqual(h.calls(),[0,2,0]);
  assert.equal(h.batch([input(2,[known.id])]).results[0].idempotent,true);
  await Promise.resolve();
  assert.deepEqual(h.calls(),[0,2,0]);
});

test('拒绝越权、幂等漂移、坏值；旧两参数只写已授权的那一行，日志失败回滚',async t=>{
  const h=harness(t);
  assert.throws(()=>h.batch([input(1,[known]),input(6,[known])]),/DENIED/);
  await assert.rejects(h.one(input(6,[known])),/DENIED/);
  assert.equal(h.logs(1).length,0);
  const a={...input(1,[known]),recommendation_id:6,decision_at:'2000-01-01'};
  await h.one(1,a);
  assert.equal(h.row(6).expert_decision_status,'pending');
  assert.notEqual(h.row(1).updated_at,a.decision_at);
  assert.equal((await h.one(1,a)).idempotent,true);
  await assert.rejects(h.one(1,{...a,rejection_tags_json:'["safety.risk"]'}),{errorCode:'IDEMPOTENCY_CONFLICT'});
  assert.equal(h.logs(1).length,1);
  const stale = h.batch([{recommendation_id:1,expert_decision_status:'rejected'}]);
  assert.equal(stale.results[0].errorCode,'STATE_CONFLICT');
  assert.deepEqual(h.calls(),[0,1,0]);
  for(const tags of [[],[null],[{}],[{id:'constructor'}],[known,{id:'custom'}],
      [{id:known.id,field_code:7}],[known,{...known,field_code:'Z'}]]){
    await assert.rejects(h.one(input(3,tags)),{errorCode:'INVALID_PARAM'});
  }
  assert.equal(h.logs(3).length,0);
  h.db.exec("CREATE TRIGGER fail BEFORE INSERT ON workflow_action_logs BEGIN SELECT RAISE(ABORT,'write fails'); END");
  await assert.rejects(h.one(input(4,[known])),/write fails/);
  assert.equal(h.row(4).expert_decision_status,'pending');
  assert.equal(h.logs(4).length,0);
});

test('历史文本保留、原形回读，非目录值和损坏 ID 不送入提示或因果学习', async t=>{
  const h=harness(t);
  const old = JSON.stringify([{parent:known.category,child:known.label},null,{id:'missing',label:'伪造'}]);
  h.db.prepare("UPDATE recommendations SET expert_decision_status='rejected',rejection_tags_json=? WHERE id=1").run(old);
  await h.one(input(2,['old.import',{category:'旧大类',label:'旧条目'}]));
  assert.equal(h.row(1).rejection_tags_json,old);
  const unverified = catalog.normalizeRejectionTags(JSON.stringify([{label:known.id}]));
  assert.equal(catalog.readRejectionReasons(unverified).reasons.length,0);
  assert.equal(h.experience()[0].risk_signal,expected);
  assert.match(h.experience()[1].risk_signal,/旧大类\/旧条目/);
  assert.ok(h.history().includes(expected));
  assert.doesNotMatch(h.history(),/旧条目|old\.import|伪造/);
  assert.deepEqual(h.calls(),[0,1,0]);
});

test('Q095 单条和批量共用批准范围；合法零保留，越界或单位、工艺错配不写',async t=>{
  const h=harness(t);
  h.db.exec(`ALTER TABLE analysis_tasks ADD COLUMN process_code TEXT DEFAULT 'P';
    ALTER TABLE recommendations ADD COLUMN action_target_type TEXT DEFAULT 'metric';
    ALTER TABLE recommendations ADD COLUMN action_target_code TEXT DEFAULT 'F';
    ALTER TABLE recommendations ADD COLUMN unit TEXT DEFAULT 'u';
    ALTER TABLE recommendations ADD COLUMN current_value_at_proposal REAL DEFAULT 0;
    ALTER TABLE recommendations ADD COLUMN current_value_unit_at_proposal TEXT DEFAULT 'u';
    ALTER TABLE recommendations ADD COLUMN suggested_range_min REAL DEFAULT -1;
    ALTER TABLE recommendations ADD COLUMN suggested_range_max REAL DEFAULT 2;
    CREATE TABLE field_dictionary(field_code,process_code,unit,safe_range_min,safe_range_max,max_step_change);
    INSERT INTO field_dictionary VALUES ('F','P','u',-3,1,0.5);
    CREATE TABLE industrial_limits(param_code,unit,min_value,max_value,enabled);
    INSERT INTO industrial_limits VALUES ('F','u',-0.25,3,1);`);
  const accept = (id, value) => ({recommendation_id:id, expert_decision_status:'partially_accepted',final_execution_value:value});
  assert.equal((await h.one(accept(1,0))).final_execution_value,0);
  const response = h.batch([accept(2,0),accept(3,2),accept(4,0.75),accept(5,-0.5)]);
  assert.equal(response.succeeded,1);
  assert.equal(h.row(2).final_execution_value,0);
  assert.deepEqual(response.results.slice(1).map(x=>x.errorCode),['APPROVAL_OUT_OF_RANGE','APPROVAL_STEP_EXCEEDED','APPROVAL_OUT_OF_RANGE']);
  for (const value of [NaN,Infinity,'0',3]) await assert.rejects(h.one(accept(3,value)));
  h.db.exec("UPDATE field_dictionary SET process_code='P2'");
  await assert.rejects(h.one(accept(3,0)),{errorCode:'APPROVAL_FIELD_MISMATCH'});
  h.db.exec("UPDATE field_dictionary SET process_code='P',unit='u2'");
  assert.equal(h.batch([accept(3,0)]).failed,1);
  assert.equal(h.logs(3).length,0);
});

test('同名字段的驳回模式按工艺隔离，忽略不影响另一工艺，不生成可直接启用的规则',t=>{
  const {db}=harness(t);
  db.exec(`ALTER TABLE analysis_tasks ADD COLUMN process_code TEXT DEFAULT 'P';
    ALTER TABLE analysis_tasks ADD COLUMN task_type TEXT DEFAULT 'current_optimization';
    INSERT INTO analysis_tasks (id,process_code) VALUES(11,'P2');
    ALTER TABLE recommendations ADD COLUMN action_target_type TEXT DEFAULT 'metric';
    ALTER TABLE recommendations ADD COLUMN action_target_code TEXT DEFAULT 'F';
    UPDATE recommendations SET task_id=CASE WHEN id<=3 THEN 10 ELSE 11 END,
      expert_decision_status='rejected',action_direction='increase';
    CREATE TABLE constraint_rules(id INTEGER PRIMARY KEY,rule_code,rule_name,rule_type,target_scope_type,
      target_scope_code,trigger_expression,priority_level,hit_action,rule_description,enabled,source,binding_form,binding_json);
    CREATE TABLE constraint_rule_rejection_sources(rule_id REFERENCES constraint_rules(id) ON DELETE CASCADE,
      recommendation_id,task_id,created_at);
    CREATE TABLE rejected_rule_fingerprints(fingerprint PRIMARY KEY);
    CREATE TABLE field_dictionary(field_code,process_code);
    INSERT INTO field_dictionary VALUES('F','P');`);
  const common={'../main/database':{getDatabase:()=>db},crypto:require('node:crypto'),
    '../services/constraint-rule-binding':require('../dist/services/constraint-rule-binding')};
  const rules=load('repositories/rule-repository',common);
  const decisions=load('services/recommendation-decision-workflow-service',{...common,
    '../repositories/recommendation-repository':load('repositories/recommendation-repository',common),
    '../repositories/rule-repository':rules}).recommendationDecisionWorkflowService;
  assert.equal(decisions.sedimentRejectionDrafts(20,[1,1]),1);
  const first=db.prepare('SELECT * FROM constraint_rules').get();
  assert.equal(first.enabled,0);
  const evidence=rules.ruleRepository.getConstraintRuleDetail(first.id).rejection_evidence;
  assert.equal(evidence.total_count,3);
  assert.equal(evidence.source_recommendation_count,3);
  assert.equal(evidence.source_task_count,1);
  assert.throws(()=>rules.ruleRepository.confirmDraftRule(first.id),/结构化/);
  assert.equal(rules.ruleRepository.ignoreDraftRule(first.id),true);
  assert.equal(decisions.sedimentRejectionDrafts(20,[1,4]),1);
  const second=db.prepare('SELECT * FROM constraint_rules').get();
  assert.notEqual(first.rule_code,second.rule_code);
  assert.equal(second.enabled,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM constraint_rule_rejection_sources WHERE task_id=11').get().n,3);
  assert.throws(()=>rules.ruleRepository.confirmDraftRule(second.id),/专属字段/);
  assert.equal(decisions.sedimentRejectionDrafts(20,[1,4]),0);
});
