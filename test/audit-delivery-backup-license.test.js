'use strict';
// P28 / Q180 数值子项。载入真实壳层，不启动 Electron、触发 DOM 就绪或调用 IPC。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const shell = {
  document: { readyState: 'loading', addEventListener() {}, createElement: () => ({ style: {} }),
    body: { appendChild() {} } },
  t: key => key,
};
shell.window = shell;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8'), shell);
const parse = shell.safeParseFloat;

test('P28 数值：不把非有限、非零下溢或非数值对象当有效输入', () => {
  for (const raw of ['Infinity', '-Infinity', Infinity, NaN, '1e400', '1e-999', '-0.01e-999',
    [1], true, { toString: () => '7' }]) {
    assert.equal(parse(raw), null, String(raw));
    assert.equal(parse(raw, 0), 0);
  }
});

test('P28 数值：拒绝千分位、逗号小数、残缺指数、单位和数字前缀', () => {
  for (const raw of ['1,234.5', '1,234', '1,5', '1,00,000', '1.234,5', '1 234', '1e+', '10bar',
    '0x20', '1.2.3', '1\n2', null, undefined, '', '   ']) {
    assert.equal(parse(raw), null, String(raw));
    assert.equal(parse(raw, 0.7), 0.7);
  }
});

test('P28 数值：保留合法零、点小数、正负号及科学记数', () => {
  for (const [raw, expected] of [[0, 0], ['-0', -0], ['0.0e-999', 0], [' +.25 ', 0.25],
    ['-1.25', -1.25], ['1.', 1], ['1.3E+2', 130], ['5e-324', 5e-324], [0.7, 0.7]]) {
    assert.equal(parse(raw, 9), expected);
  }
});

// P28 缓存断言由原文件注册，不复制断言，不启动第二个进程。
require('./v70-w61-field-caches');
const { DatabaseSync } = require('node:sqlite');
const { loadRenderer } = require('./helpers/renderer-vm');

test('P24 / Q165：跨季归档重叠只算一次，锚缺失或副本分叉必须拒绝', t => {
  const Database = require('better-sqlite3');
  const main = new Database(':memory:'), archive = new Database(':memory:');
  t.after(() => { main.close(); archive.close(); });
  const fields = '(id INTEGER PRIMARY KEY, action_code,action_target_type,action_target_id,action_target_uuid,operator_name,detail_json,created_at,prev_hash,entry_hash)';
  main.exec('CREATE TABLE audit_logs' + fields);
  archive.exec('CREATE TABLE archived_audit_logs' + fields);
  const add = (db, table, id, date) => db.prepare('INSERT INTO ' + table + ' VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id, 'DATABASE_BACKUP_RESTORED', 'analysis_task', 9, null, 'tester', '{}', date, 'h'+(id-1), 'h'+id);
  add(archive,'archived_audit_logs',1,'2026-01-01');
  add(archive,'archived_audit_logs',2,'2026-01-02');
  add(main,'audit_logs',2,'2026-01-02');
  add(main,'audit_logs',3,'2026-06-01');
  // 仅替换库连接与摘要供体；运行真实查询、链遍历、重叠一致性及锚匹配。
  const providers = {
    getDatabase: () => main, getArchiveDatabase: () => archive,
    AUDIT_CHAIN_GENESIS:'h0', computeAuditEntryHash: (_, id) => 'h'+id,
    latestAuditArchiveAnchor: () => ({archive_last_id:2,archive_last_hash:'h2'}),
  };
  const {createRequire} = require('node:module');
  const filename = path.resolve(__dirname,'../dist/repositories/audit-repository.js');
  const localRequire = createRequire(filename), target = {};
  const load = vm.runInThisContext('(function(exports,require){'+fs.readFileSync(filename,'utf8')+'\n})');
  load(target, name => name === '../main/database' ? providers : localRequire(name));
  const repo = new target.AuditRepository();
  const check = repo.verifyChain();
  assert.equal(check.ok, true);
  assert.equal(check.verified, 3); assert.equal(check.total, 3);
  assert.deepEqual(repo.listAuditLogsByTask(9).map(e => e.id), [3,2,1]);
  assert.equal(repo.countHighRiskAuditActions('2025-12-31','2026-06-30').DATABASE_BACKUP_RESTORED,3);
  main.exec("UPDATE audit_logs SET operator_name='changed' WHERE id=2");
  assert.equal(repo.verifyChain().broken_reason, 'ARCHIVE_ANCHOR_MISMATCH');
  main.exec("UPDATE audit_logs SET operator_name='tester' WHERE id=2");
  archive.exec('DELETE FROM archived_audit_logs');
  assert.equal(repo.verifyChain().broken_reason, 'ARCHIVE_ANCHOR_MISMATCH');
});

test('P25 / Q166：同工艺独立批次贡献一次，重复外发不抬高 k', t => {
  const { assessReidentification } = require('../dist/services/reidentification-risk-service');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE analysis_tasks (id PRIMARY KEY, process_code,production_batch_id);
    CREATE TABLE task_field_mappings (id INTEGER PRIMARY KEY, task_id, external_call_id,
      original_field_code, desensitized_value, strategy_type, created_at);
    INSERT INTO analysis_tasks VALUES (1,'P','A'), (2,'P','B'), (3,'P','C'), (4,'P','A'), (5,'other','D');`);
  const emit = (task, call, value) => {
    for (const [field, text] of [['a',value],['b','7']])
      db.prepare("INSERT INTO task_field_mappings VALUES(NULL,?,?,?,?,'RANGE','2026-01-01')").run(task,call,field,text);
  };
  emit(1,1,'1'); emit(2,2,'1.0'); emit(3,3,'2'); emit(5,4,'1');
  assert.equal(assessReidentification(db,1).k,2);
  emit(1,5,'1'); emit(4,6,'1');
  const result = assessReidentification(db,1);
  assert.equal(result.k,2); assert.equal(result.independent_batch_count,3);
  assert.equal(result.duplicate_event_count,2); assert.equal(result.total_fields,2);
});

test('P45 / Q230：发行端与过期状态页三档权益逐格一致，不渲染已激活', async () => {
  const { TIER_FEATURES } = require('../scripts/license-issuer');
  const page = {innerHTML:''};
  const env = loadRenderer(['src/renderer/pages/page-license-center.js'], {
    document:{querySelector:()=>page}, showSkeleton:()=>{},
    icon:name=>'<i class="'+name+'"></i>',
    window:{HumanLabels:{enumLabel:(_,key)=>key},api:{
      license:{getStatus:async()=>({tier:'enterprise',valid:false,in_grace_period:false,days_remaining:0,
        features:[],authorized_packs:[],tier_features:TIER_FEATURES}),getMachineFingerprint:async()=>({fingerprint:'unknown'})},
      pack:{listBundled:async()=>({ok:true,data:[]})},graph:{listProcesses:async()=>({ok:true,data:[]})},
    }},
  });
  await env.window.renderLicenseCenter();
  const card = page.innerHTML.split('授权详情')[0];
  assert.match(card,/已过期/); assert.doesNotMatch(card,/已激活/);
  const tiers = ['standard','enterprise','flagship'];
  assert.deepEqual(Object.keys(TIER_FEATURES).sort(), [...tiers].sort());
  const rows = page.innerHTML.match(/<tr>.*?<\/tr>/g) || [];
  for (const key of new Set(tiers.flatMap(tier=>TIER_FEATURES[tier]))) {
    const row = rows.find(item=>item.includes('>'+key+'</td>'));
    assert.ok(row,key);
    const cells = [...row.matchAll(/<td style="text-align:center[^>]*>(.*?)<\/td>/g)];
    assert.deepEqual(cells.map(cell=>cell[1].includes('class="check"')),tiers.map(tier=>TIER_FEATURES[tier].includes(key)),key);
  }
});

// 只替换 I/O 边界；产品文件均来自本轮构建的 dist。
function withProviders(relative, providers) {
  const filename = path.resolve(__dirname,'../dist/'+relative+'.js');
  const target = {};
  const load = vm.runInThisContext('(function(exports,require){'+fs.readFileSync(filename,'utf8')+'\n})',{filename});
  load(target, name=>Object.hasOwn(providers,name) ? providers[name] : {});
  return target;
}

// 归档读取只用内存库。真实结案和 Chromium 双导出保留给独立 --integration-only。
test('P08 / Q098：配置变更后读取封存报告，历史缺失不回填，改写正文须拒绝', () => {
  assert.equal(require('./v70-w51-closed-report').checkClosedRead(), true);
});

test('P08 / Q036：待决策、结案与历史复活草稿不允许改分析值', t => {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE analysis_tasks(id PRIMARY KEY,task_type,task_status,is_archived,analysis_completed_at);
    CREATE TABLE task_process_metric_values(id PRIMARY KEY, task_id, actual_value);
    INSERT INTO analysis_tasks VALUES(17,'quality_improvement','draft',0,NULL);
    INSERT INTO task_process_metric_values VALUES(44,17,12);`);
  const database = {getDatabase:()=>db};
  const repo = withProviders('repositories/process-repository',{
    '../main/database':database,
    '../shared/scaleup-deduction-exclusion':require('../dist/shared/scaleup-deduction-exclusion'),
    '../shared/task-input-lifecycle':require('../dist/shared/task-input-lifecycle'),
  });
  const handlers = new Map();
  const ipc = withProviders('main/ipc/process',{
    '../ipc-context':{assertPositiveInt:n=>assert.ok(Number.isSafeInteger(n)&&n>0)},
    electron:{ipcMain:{handle:(channel,handler)=>handlers.set(channel,handler)}}, zod:require('zod'),
    '../../main/database':database, '../../repositories/process-repository':repo,
    '../../services/task-value-evidence-service':{updateTaskValueWithManualLineage:(_table,_entity,_id,_data,_actor,update)=>update()},
  });
  ipc.registerProcessHandlers({actor:()=>({id:1}),requireAuth:()=>{},assertEntityAccess:(...args)=>assert.deepEqual(args,['task',17,'write'])});
  const set = n => handlers.get('process:updateMetricValue')({},44,{actual_value:n});
  const value = () => db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=44').get().actual_value;
  set(16); assert.equal(value(),16);
  for(const [state,closed,archived] of [['awaiting_expert_decision',null,0],['review_completed','2026-01-10',0],
    ['draft','2026-01-10',0],['draft',null,1]]) {
    db.prepare('UPDATE analysis_tasks SET task_status=?,analysis_completed_at=?,is_archived=?').run(state,closed,archived);
    assert.throws(()=>set(81),{errorCode:'TASK_INPUTS_FROZEN'});
    assert.equal(value(),16);
  }
});

test('P44 / Q229：异机不可解密或破损的密文不能被状态查询当作可用口令',()=>{
  let machine = 'A', stored = 'A:fixture', writes = 0;
  const {backupService} = withProviders('services/backup-service',{
    '../main/logger':{makeLogger:()=>({})},
    '../repositories/settings-repository':{settingsRepository:{get:()=>stored,set:()=>{writes++;}}},
    './local-secret-protection':{decryptLocalSecret:(value,purpose)=>{
      if (value!==machine+':fixture'||purpose!=='backup-password') throw Error('invalid');
      return 'synthetic-backup-fixture';
    }},
  });
  assert.equal(backupService.hasStoredPassword(),true);
  machine='B'; assert.equal(backupService.hasStoredPassword(),false);
  stored='broken'; assert.equal(backupService.hasStoredPassword(),false);
  stored='B:fixture'; assert.equal(backupService.hasStoredPassword(),true);
  assert.equal(writes,0);
});

test('P09 / Q073：真实驳回抽屉的单条与批量选择，落库后仍可生成人可读经验',async t=>{
  const source = fs.readFileSync(path.resolve(__dirname,'../src/renderer/pages/page-decision-center.js'),'utf8');
  const start = source.indexOf('window._submitRejectionDrawer =');
  const end = source.indexOf('// UI-5: leave_',start);
  assert.ok(start>=0 && end>start);
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE recommendations(id PRIMARY KEY,expert_decision_status,final_execution_value,
    expert_feedback_note,rejection_tags_json,updated_at);
    CREATE TABLE workflow_action_logs(id,entity_type,entity_id,action,note,content_sha256);
    INSERT INTO recommendations(id,expert_decision_status) VALUES (21,'pending'),(22,'pending');`);
  db.transaction=fn=>()=>{db.exec('BEGIN');try{const v=fn();db.exec('COMMIT');return v;}
    catch(e){db.exec('ROLLBACK');throw e;}};
  const database = {getDatabase:()=>db};
  const repo = withProviders('repositories/recommendation-repository',{
    '../main/database':database, '../shared/enums':require('../dist/shared/enums'),
  });
  const { recommendationDecisionWorkflowService:workflow } = withProviders('services/recommendation-decision-workflow-service',{
    '../shared/contracts/rejection-reasons':require('../dist/shared/contracts/rejection-reasons'),
    '../main/database':database, '../repositories/recommendation-repository':repo,
    './workflow-service':{stableContentSha256:require('../dist/shared/contracts/canonical-hash').contentSha256,
      workflowService:{transition:({update})=>update()}},
  });
  const {closedLoopService} = withProviders('services/closed-loop-service',{
    '../shared/contracts/rejection-reasons':require('../dist/shared/contracts/rejection-reasons'),
  });
  const actor = {userId:1,name:'fixture'};
  const payload = (id,raw) => ({recommendation_id:id,expert_decision_status:'rejected',rejection_tags_json:raw});
  const ui = {window:{_rejectionTagFieldMap:{'equipment.capacity':'TEMP'}},closeRejectionDrawer:()=>{},
    document:{querySelectorAll:()=>[{value:'equipment.capacity'}]},
    _doDecideRec:(id,decision,num,raw)=>workflow.decide(payload(id,raw),actor),
    _doBatchReject:tags=>workflow.decideBatch([payload(22,JSON.stringify(tags))],actor)};
  vm.runInNewContext(source.slice(start,end),ui);
  await ui.window._submitRejectionDrawer(21,false);
  await ui.window._submitRejectionDrawer(null,true);
  const labels = [21,22].map(id=>{
    const row=repo.recommendationRepository.getRecommendationDetail(id);
    assert.equal(row.expert_decision_status,'rejected');
    const tags = JSON.parse(row.rejection_tags_json);
    assert.equal(tags[0].field_code,'TEMP');
    return closedLoopService._parseRejectionTags(row.rejection_tags_json);
  });
  assert.deepEqual(labels,['设备限制/设备产能受限','设备限制/设备产能受限']);
});
