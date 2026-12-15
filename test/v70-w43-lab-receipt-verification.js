'use strict';
// ELECTRON_RUN_AS_NODE=1 <electron> test/v70-w43-lab-receipt-verification.js
// 仅使用本测试建立的临时库 / CSV。不上岗、不走训练。夹具供同树实导、IPC 联验复用。
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {runNodeFixture} = require('./helpers/isolated-node-fixture');
const { randomUUID, createHash } = require('node:crypto');
const sha = v => createHash('sha256').update(v).digest('hex');
const context = () => require('../dist/main/ipc-context');

function seedRegisteredLabReceiptFixture(db) {
  const run = (sql, ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
  const processCode = 'Lab_A', batchId = 'ab-2', batchNo = 'batch-02', fieldCode = 'lab_synthetic_x';
  const unit = 'kg', itemName = 'TEST-X', wallSampledAt = '2024-05-01T10:10:00', observedAt = '2024-05-01T02:10:00.000Z';
  const now = new Date().toISOString(), grantId = randomUUID();
  const person = name => run("INSERT INTO users(username,display_name,password_hash,role) VALUES (?,'同名','fixture',?)",
    name, name === 'verifier' ? 'operator' : 'admin');
  const issuer = person('issuer'), sourceUserId = person('source'), verifierUserId = person('verifier');
  const login = id => context().setCurrentUser(db.prepare('SELECT id,username,display_name,role FROM users WHERE id=?').get(id));
  run('INSERT INTO process_defs(process_code,process_name,created_at) VALUES(?,?,?)', processCode, processCode, now);
  run(`INSERT INTO lab_verifier_grants(grant_id,user_id,process_code,process_created_at,granted_by,granted_at)
    VALUES(?,?,?,?,?,?)`, grantId, verifierUserId, processCode, now, issuer, now);
  run(`INSERT INTO field_dictionary(field_code,field_name,unit,process_code,field_category,data_type,aliases_json)
    VALUES (?,?,?,?,'quality','number',?)`, fieldCode, itemName, unit, processCode, JSON.stringify([itemName]));
  run("INSERT INTO cp_graph_nodes(node_id,node_type,display_name,process_code,is_active) VALUES ('lab-test','sink','示例',?,1)",processCode);
  run("INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES ('lab-test',?)",fieldCode);
  run(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_by_user_id,created_at,updated_at,data_origin)
    VALUES (?,?,'process',?,'confirmed',?,?,?,'IMPORTED')`,batchId,processCode,batchNo,sourceUserId,now,now);
  const runId = run(`INSERT INTO model_training_runs(process_code,source_type,training_run_id,dataset_snapshot_json,
    dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name)
    VALUES (?,'IMPORTED_MODEL','fixture','{}',?,'{}','{}','{}','validated','fixture')`,processCode,sha('fixture'));
  const modelId = run(`INSERT INTO ml_model_registry(model_version,process_code,training_run_evidence_id,training_run_id,
    dataset_sha256,evidence_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name)
    VALUES ('synthetic-only',?,?,'fixture',?,?,'{}','{}','{}','candidate','fixture')`,processCode,runId,sha('fixture'),sha('model'));
  const start = '2024-05-01T10:00:00', end = '2024-05-01T11:00:00';
  const taskId = run(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_status,creator_name,creator_user_id,
    target_summary,production_batch_id,process_code,data_origin,evidence_status,evidence_window_start,evidence_window_end,evidence_window_source)
    VALUES (?,'合成任务','current_optimization','draft','同名',?,'测试',?,?,'IMPORTED','batch_confirmed',?,?,'steady_window')`,
    randomUUID(),sourceUserId,batchId,processCode,start,end);
  run('UPDATE analysis_tasks SET responsible_user_id=? WHERE id=?',verifierUserId,taskId);
  run('INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)',
    verifierUserId,processCode,issuer,now);
  const windowId = run(`INSERT INTO steady_state_windows(win_start,win_end,stats_json,status,task_id,process_code,data_origin)
    VALUES (?,?,'{}','confirmed',?,?,'IMPORTED')`,start,end,taskId,processCode);
  run(`INSERT INTO batch_process_windows(id,batch_id,process_code,window_start,window_end,window_type,
    steady_state_window_id,confidence,alignment_method,created_at,data_origin)
    VALUES (?,?,?,?,?,'steady',?,1,'STEADY_WINDOW_CONTAINMENT',?,'IMPORTED')`,
    'steady-link:'+windowId,batchId,processCode,start,end,windowId,now);
  const observationId = randomUUID();
  run(`INSERT INTO prediction_observations(id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,created_at,purpose,data_origin)
    VALUES (?,?,?,?,?,1,'2024-05-01T01:00:00.000Z','SHADOW','IMPORTED')`,observationId,modelId,taskId,batchId,fieldCode);
  login(sourceUserId);
  return {taskId,observationId,sourceUserId,verifierUserId,grantId,batchId,batchNo,fieldCode,unit,processCode,
    login,wallSampledAt,observedAt,itemName,windowId,issuer,modelId};
}

async function prepareRegisteredLabFile(db, f, dir) {
  const filePath = path.join(dir,'synthetic.csv');
  fs.writeFileSync(filePath,'sample_no,batch_no,sampled_at,tested_at,status,method,item,value,unit\n' +
    ['S1',f.batchNo,f.wallSampledAt,'2024-05-01T10:20:00','approved','M',f.itemName,0,f.unit].join(',')+'\n');
  const { limsOperatorImportService: service } = require('../dist/services/lims-operator-import-service');
  const preview = await service.preview(filePath, f.processCode, db);
  const plan = preview.automaticMapping.plan;
  const choices = plan.decisions.map(d => ({
    raw_tag:d.raw_tag, candidate_index:d.candidates.findIndex(c=>c.field_code===f.fieldCode),
    source_unit:f.unit, unit_action:'DIRECT',
  }));
  assert.equal(choices.length,1);
  assert(choices[0].candidate_index >= 0);
  await service.confirmMappings({file_path:filePath,process_code:f.processCode,default_timezone:'Asia/Shanghai',choices},
    { userId:f.sourceUserId,operatorName:'同名' }, db);
  return {filePath, expectedFileSha256:preview.fileSha256};
}

async function importRegisteredLabReceipt(db, f, dir) {
  const {filePath,expectedFileSha256} = await prepareRegisteredLabFile(db,f,dir);
  const { limsOperatorImportService: service } = require('../dist/services/lims-operator-import-service');
  const {batchId:receiptId} = await service.importFile({filePath,processCode:f.processCode,operatorName:'同名',
    operatorUserId:f.sourceUserId,operatorEvidence:{expectedFileSha256,sourceTimezone:'Asia/Shanghai',
      assertCurrent:()=>assert.equal(context().getCurrentUser()?.id,f.sourceUserId)}},db);
  const {id:upstreamId,entity_id:readingKey} = db.prepare(
    "SELECT id,entity_id FROM data_lineage_records WHERE entity_type='historian_field_reading' AND import_batch_id=?").get(receiptId);
  f.login(f.verifierUserId);
  return {receiptId,upstreamId,readingKey};
}

module.exports = {seedRegisteredLabReceiptFixture,prepareRegisteredLabFile,importRegisteredLabReceipt};

async function main(dir) {
  const Module = require('node:module'), previous = Module._load;
  const shell = {app:{getPath:()=>dir,getAppPath:()=>path.resolve(__dirname,'..'),isPackaged:false},ipcMain:{handle(){}}};
  Module._load = function(name,...args) { return name === 'electron' ? shell : previous.call(this,name,...args); };
  let database, failure;
  try {
    database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir,'synthetic.db'));
    const one = (sql,...args) => db.prepare(sql).get(...args);
    const run = (sql,...args) => db.prepare(sql).run(...args);
    const count = table => one('SELECT count(*) n FROM '+table).n;
    const exists = table => !!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",table);
    assert.equal(db.pragma('user_version',{simple:true}),131);
    assert(exists('lab_verifier_grants') && exists('lab_measured_cells'));
    const f = seedRegisteredLabReceiptFixture(db);
    const { taskId,observationId,fieldCode,batchNo,unit,observedAt } = f;
    const { receiptId,upstreamId,readingKey } = await importRegisteredLabReceipt(db,f,dir);
    const { listRegisteredLabReceipts:list,verifyRegisteredLabReceipt:verify,resolveRegisteredLabReceipt:resolve } =
      require('../dist/services/lab-receipt-verification-service');
    const { recordDedicatedLabCellReview:write } = require('../dist/services/lab-cell-review-service');
    const { assertTaskInputsWritable } = require('../dist/shared/task-input-lifecycle');
    const { auditRepository } = require('../dist/repositories/audit-repository');
    let passed = 0;
    const pass = label => console.log('PASS', ++passed, label);
    const ticket = () => {
      const items = list(db,{taskId});
      assert.equal(items.length,1);
      const [{ticket,...publicFields}] = items;
      assert.match(ticket,/^[a-f0-9]{64}$/);
      assert.deepEqual(publicFields,{receiptId,batchNo,fieldCode,value:0,unit,sourceRow:2,sampledAtUtc:observedAt});
      return ticket;
    };
    const ref = {taskId,observationId,fieldCode,receiptId,upstreamId,readingKey};
    const submit = (token,callback=write) => verify(db,{taskId,ticket:token},callback);
    const noWrites = () => {
      for (const table of ['lab_measured_cells','lab_cell_review_sources','lab_cell_reviews']) assert.equal(count(table),0);
      assert(!one("SELECT 1 FROM audit_logs WHERE action_code='LAB_CELL_REVIEW_VERIFIED'"));
      assert.equal(one('SELECT actual_value FROM prediction_observations WHERE id=?',observationId).actual_value,null);
    };
    const mutation = (label,mutate) => {
      db.exec('SAVEPOINT neg');
      try {
        mutate();
        assert.deepEqual(list(db,{taskId}),[],label);
        assert.throws(()=>resolve(db,ref),undefined,label);
      } finally { db.exec('ROLLBACK TO neg; RELEASE neg'); }
      noWrites();
      pass(label);
    };
    const task = s => run('UPDATE analysis_tasks SET '+s+' WHERE id=?',taskId);
    const prediction = s => run('UPDATE prediction_observations SET '+s+' WHERE id=?',observationId);
    const meta = update => {
      const envelope = JSON.parse(one('SELECT original_value_json j FROM data_lineage_records WHERE id=?',upstreamId).j);
      update(envelope.originalValue);
      run('UPDATE data_lineage_records SET original_value_json=? WHERE id=?',JSON.stringify(envelope),upstreamId);
    };
    db.pragma('query_only=ON');
    try { ticket(); } finally { db.pragma('query_only=OFF'); }
    noWrites();
    pass('CSV→确认映射→冻结回执→具名操作员只读列举；零值、UTC、字段、批号、行和不透明票，无预测/模型');
    assert.throws(()=>list(db,{taskId,receiptId}));
    assert.throws(()=>verify(db,{taskId,ticket:ticket(),sourceUserId:f.sourceUserId},write));
    assert.throws(()=>verify(db,{taskId:taskId+1,ticket:ticket()},write));
    assert.throws(()=>submit('f'.repeat(64)));
    assert.throws(()=>resolve(db,ref));
    const prior = ticket(); ticket();
    assert.throws(()=>submit(prior));
    const sessionTicket = ticket();
    f.login(f.verifierUserId);
    assert.throws(()=>submit(sessionTicket));
    for (const id of [f.sourceUserId,f.issuer]) {
      f.login(id);
      assert.deepEqual(list(db,{taskId}),[]);
    }
    f.login(f.verifierUserId);
    pass('伪造/跨任务/旧票/重登拒绝，来源人及未获授权管理员无候选');

    mutation('失去人员任务权限',()=>task('responsible_user_id=NULL'));
    mutation('失去批次权限',()=>run('DELETE FROM user_access_scopes WHERE user_id=?',f.verifierUserId));
    mutation('数字申报者本人即使有实名授权也拒绝',()=>{
      run(`INSERT INTO lab_verifier_grants(grant_id,user_id,process_code,process_created_at,granted_by,granted_at)
        SELECT ?,?,process_code,created_at,?,? FROM process_defs WHERE process_code=?`,
        randomUUID(),f.sourceUserId,f.issuer,new Date().toISOString(),f.processCode);
      f.login(f.sourceUserId);
    });
    f.login(f.verifierUserId);
    for (const [label,sql] of [
      ['未绑批次','production_batch_id=NULL'],['缺任务确认证据','evidence_status=NULL'],['错工艺',"process_code=NULL"],
      ['归档','is_archived=1'],['复活痕迹',"pre_archive_status='archived'"],['放大推演',"task_type='scale_up_deduction'"],
      ['复活草稿仍有分析完成时间',"analysis_completed_at='2024-01-01T01:00:00Z'"],
      ['窗不匹配',"evidence_window_start='2024-05-01T10:30:00'"],
      ...['calling_model','awaiting_offline_result','analysis_failed','result_generated','awaiting_expert_decision',
        'decision_finalized','awaiting_feedback','feedback_completed','reviewing','review_completed','archived']
        .map(status=>['不可核验状态或缺依据：'+status,"task_status='"+status+"'"]),
    ]) mutation(label,()=>task(sql));
    mutation('批次取消确认',()=>run("UPDATE production_batches SET status='draft' WHERE id=?",f.batchId));
    mutation('稳态窗取消确认',()=>run("UPDATE steady_state_windows SET status='candidate' WHERE window_id=?",f.windowId));
    mutation('缺稳态窗与生产批次关联',()=>run('DELETE FROM batch_process_windows WHERE steady_state_window_id=?',f.windowId));
    mutation('多窗不选最近',()=>run(`INSERT INTO steady_state_windows(win_start,win_end,stats_json,status,task_id,process_code,data_origin)
      SELECT win_start,win_end,stats_json,status,task_id,process_code,data_origin FROM steady_state_windows WHERE window_id=?`,f.windowId));
    mutation('字段时滞使样本越窗',()=>run('UPDATE field_dictionary SET lag_minutes=15 WHERE field_code=?',fieldCode));
    mutation('时滞策略歧义',()=>{
      for (const minutes of [1,2]) run(`INSERT INTO quality_lag_configs(quality_field_code,process_field_code,lag_minutes_min,lag_minutes_max)
        VALUES (?,?,?,?)`,fieldCode,fieldCode,minutes,minutes);
    });
    for (const [label,sql] of [
      ['缺预测','predicted_value=NULL'],['已填零值','actual_value=0'],['已填单位',"actual_unit='kg'"],
      ['预测无区',"created_at='2024-05-01T01:00:00'"],['预测与样本同刻',"created_at='"+observedAt+"'"],
      ['后补预测',"created_at='2024-05-01T02:11:00Z'"],['未预先固定批次','batch_id=NULL'],
    ]) mutation(label,()=>prediction(sql));
    mutation('重复预测跨用途也拒绝',()=>run(`INSERT INTO prediction_observations
      (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,created_at,purpose,data_origin)
      SELECT ?,model_registry_id,task_id,batch_id,target_field_code,predicted_value,created_at,'ANALYSIS',data_origin
      FROM prediction_observations WHERE id=?`,randomUUID(),observationId));
    mutation('重复原件不以同值消歧',()=>run(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,source_system,
       source_file_sha256,source_locator,import_batch_id,source_declared_by,source_declared_at,original_value_json,created_at)
      SELECT ?,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,source_system,
       source_file_sha256,source_locator,import_batch_id,source_declared_by,source_declared_at,original_value_json,created_at
      FROM data_lineage_records WHERE id=?`,randomUUID(),upstreamId));
    for (const [label,change] of [
      ['旧无证据',r=>delete r.labEvidenceV1],['历史重推',r=>r.reboundFrom='other'],
      ['无显式批号',r=>r.batchNo=null],['错批号',r=>r.batchNo='batch-03'],['单位不符',r=>r.unit='g'],
      ['原行变化',r=>r.sourceRow=3],['原值变化',r=>r.value=1],['非肯定审核结论',r=>r.reviewStatus='unapproved'],
      ['原始人是字符串',r=>r.labEvidenceV1.sourceUserId=String(f.sourceUserId)],
      ['借用同名数字身份',r=>r.labEvidenceV1.sourceUserId=f.issuer],
      ['来源缺时区',r=>r.labEvidenceV1.sourceTimezone=null],['来源时间变化',r=>r.labEvidenceV1.rawSampledAt='2024-05-01T09:00:00'],
      ['时区矛盾',r=>r.labEvidenceV1.sourceTimezone='UTC'],['来源秒地址变化',r=>r.labEvidenceV1.readingKey='unrelated'],
      ['文件指纹替换',r=>r.labEvidenceV1.fileSha256=sha('other')],
    ]) mutation(label,()=>meta(change));
    mutation('错冻结数字操作者',()=>run('UPDATE historian_import_mapping_receipts SET operator_user_id=? WHERE batch_id=?',f.issuer,receiptId));
    mutation('撤销后不复用原绑定',()=>run(`INSERT INTO historian_receipt_bindings(batch_id,reason,created_at)
      VALUES (?,'REVOKE',?)`,receiptId,new Date().toISOString()));
    mutation('治理版本已变更',()=>run('UPDATE source_profiles SET current_mapping_revision=current_mapping_revision+1 WHERE process_code=?',f.processCode));
    mutation('规范历史点已移走',()=>run('DELETE FROM historian_observation_sources WHERE batch_id=?',receiptId));
    mutation('另一任务相同批次字段预测不能被抢领',()=>{
      const other = Number(run(`INSERT INTO analysis_tasks(task_code,task_name,task_type,creator_name,target_summary,production_batch_id,process_code,data_origin)
        SELECT ?,task_name,task_type,creator_name,target_summary,production_batch_id,process_code,data_origin FROM analysis_tasks WHERE id=?`,
        randomUUID(),taskId).lastInsertRowid);
      run(`INSERT INTO prediction_observations(id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,created_at,purpose,data_origin)
        SELECT ?,model_registry_id,?,batch_id,target_field_code,predicted_value,created_at,purpose,data_origin
        FROM prediction_observations WHERE id=?`,randomUUID(),other,observationId);
    });
    const revokeTicket = ticket();
    run('UPDATE lab_verifier_grants SET revoked_by=?,revoked_at=? WHERE grant_id=?',f.issuer,new Date().toISOString(),f.grantId);
    assert.throws(()=>submit(revokeTicket));
    assert.deepEqual(list(db,{taskId}),[]);
    run(`INSERT INTO lab_verifier_grants(grant_id,user_id,process_code,process_created_at,granted_by,granted_at)
        SELECT ?,?,process_code,created_at,?,? FROM process_defs WHERE process_code=?`,
      randomUUID(),f.verifierUserId,f.issuer,new Date().toISOString(),f.processCode);
    assert.throws(()=>submit(revokeTicket));
    const aba = ticket();
    prediction('predicted_value=2'); prediction('predicted_value=1');
    assert.throws(()=>submit(aba));
    noWrites();
    pass('列表后撤权/再授权、预测 ABA 不复活旧票');
    const log = (from,to) => auditRepository.writeAuditLog({
      action_code:'TASK_STATUS_CHANGED',action_target_type:'analysis_task',action_target_id:taskId,
      detail_json:JSON.stringify({from,to}),operator_name:'fixture',
    },db);
    const sibling = new (require('better-sqlite3'))(db.name,{timeout:0});
    try {
      const external = ticket();
      sibling.prepare("UPDATE prediction_observations SET predicted_value=2 WHERE id=?").run(observationId);
      sibling.prepare("UPDATE prediction_observations SET predicted_value=1 WHERE id=?").run(observationId);
      assert.throws(()=>submit(external));
      let blocked = false;
      assert.throws(()=>submit(ticket(),()=>{
        assert.throws(()=>sibling.prepare("UPDATE prediction_observations SET predicted_value=3 WHERE id=?").run(observationId),
          e=>e.code==='SQLITE_BUSY');
        blocked = true;
        throw new Error('collision');
      }),/collision/);
      assert(blocked); noWrites();
    } finally { sibling.close(); }
    pass('跨连接 ABA 和并发写碰撞：仅新票可用，单格回调已拿 IMMEDIATE 写锁');
    const cold = database.getArchiveDatabase();
    log('draft','ready_for_review');
    task("task_status='ready_for_review'");
    ticket();
    // 仅在合成进程把维护时刻推进 120 天，用原归档服务移动连续前缀并校验锚点。
    const { archiveMaintenanceService } = require('../dist/services/archive-maintenance-service');
    const Clock = Date;
    try {
      global.Date = class extends Clock {
        constructor(...args) { if (args.length) super(...args); else super(Clock.now()+120*86400000); }
      };
      assert(archiveMaintenanceService.archiveOldAuditLogs().archived > 0);
    } finally { global.Date = Clock; }
    assert.equal(auditRepository.verifyChain().ok,true);
    const when = new Date().toISOString();
    run("UPDATE analysis_tasks SET task_status='result_generated',analysis_completed_at=? WHERE id=?",when,taskId);
    log('calling_model','result_generated');
    assert.deepEqual(list(db,{taskId}),[]);
    const recId = Number(run(`INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text,
      action_target_type,action_target_code,action_target_name,action_direction) VALUES (?,'demo','test','test','test','test',?,'test','hold')`,
      taskId,fieldCode).lastInsertRowid);
    ticket();
    task("task_status='awaiting_expert_decision'");
    log('result_generated','awaiting_expert_decision');
    assert.throws(()=>assertTaskInputsWritable(db,taskId));
    const decided = ticket();
    run("UPDATE recommendations SET expert_decision_status='accepted' WHERE id=?",recId);
    assert.throws(()=>submit(decided)); noWrites();
    assert.deepEqual(list(db,{taskId}),[]);
    run("UPDATE recommendations SET expert_decision_status='pending' WHERE id=?",recId);
    pass('正序解析前置审计/双库入口；已分析仅未决可见，分析输入仍冻结，列表后决定拒绝');
    mutation('未知决定状态',()=>run("UPDATE recommendations SET expert_decision_status='unknown' WHERE id=?",recId));
    mutation('审定值即使为零也已决定',()=>run("UPDATE recommendations SET final_execution_value=0 WHERE id=?",recId));
    mutation('退回 pending 仍有审定历史',()=>run(`INSERT INTO workflow_action_logs(entity_type,entity_id,action,to_status,actor_name)
      VALUES ('recommendation',?,'expert_decision','rejected','fixture')`,recId));
    mutation('结案后改回待审',()=>log('archived','draft'));
    mutation('历史工作流已有审定',()=>run(`INSERT INTO workflow_action_logs(entity_type,entity_id,action,to_status,actor_name)
      VALUES ('task',?,'task_transition','decision_finalized','fixture')`,taskId));
    const coldDecision = cold.prepare(`INSERT INTO archived_audit_logs
      (id,action_code,action_target_type,action_target_id,operator_name,created_at)
      VALUES (0,'EXECUTION_VALUE_CONFIRMED','analysis_task',?,'fixture',?)`);
    cold.exec('SAVEPOINT synthetic_decision');
    try {
      coldDecision.run(taskId,when);
      assert.deepEqual(list(db,{taskId}),[]);
    } finally { cold.exec('ROLLBACK TO synthetic_decision; RELEASE synthetic_decision'); }
    pass('冷库决定证据同样阻断');
    assert.throws(()=>submit(ticket(),(connection,ref)=>{
      const result = write(connection,ref);
      connection.prepare("UPDATE recommendations SET expert_decision_status='accepted' WHERE id=?").run(recId);
      return result;
    }));
    noWrites();
    assert.equal(one('SELECT expert_decision_status s FROM recommendations WHERE id=?',recId).s,'pending');
    pass('同一事务写入口若夹入审定，凭证和审定一起撤回');
    assert.throws(()=>submit(ticket(),()=>({verified:true})));
    db.exec(`CREATE TEMP TRIGGER fail_review BEFORE INSERT ON audit_logs WHEN NEW.action_code='LAB_CELL_REVIEW_VERIFIED'
        BEGIN SELECT RAISE(ABORT,'lab_audit_fault'); END`);
    assert.throws(()=>submit(ticket()),/lab_audit_fault/);
    noWrites(); db.exec('DROP TRIGGER temp.fail_review');
    assert.throws(()=>submit(ticket(),(connection,ref)=>{
      assert(connection.inTransaction);
      write(connection,ref);
      throw new Error('after_cell_fault');
    }),/after_cell_fault/);
    noWrites();
    pass('假成功、审计写入失败、落格后异常均整体回滚');
    const frozen = () => ['analysis_tasks','recommendations','prediction_observations','ml_model_registry','data_lineage_records',
      'historian_import_batches','task_product_result_values','task_process_metric_values','task_raw_material_metric_values',
      'task_stage_result_values'].map(name=>db.prepare('SELECT * FROM '+name).all());
    const before = frozen(), finalTicket = ticket();
    assert.deepEqual(submit(finalTicket),{verified:true});
    assert.throws(()=>submit(finalTicket));
    assert.deepEqual(list(db,{taskId}),[]);
    assert.throws(()=>db.transaction(()=>write(db,ref)).immediate());
    const row = one('SELECT * FROM lab_measured_cells WHERE observation_id=?',observationId);
    assert.equal(row.actual_value,0); assert.equal(row.source_user_id,f.sourceUserId); assert.equal(row.recorded_by_user_id,f.verifierUserId);
    for (const table of ['lab_measured_cells','lab_cell_review_sources','lab_cell_reviews']) assert.equal(count(table),1);
    assert.equal(one("SELECT count(*) n FROM audit_logs WHERE action_code='LAB_CELL_REVIEW_VERIFIED'").n,1);
    assert.deepEqual(frozen(),before);
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
    assert.equal(auditRepository.verifyChain().ok,true);
    pass('独立实绩+证书+审计各一，重放及重复认领拒绝；原回执、观测、模型、建议、四层任务数据不变');
  } catch (error) {
    failure=error; throw error;
  } finally {
    const cleanup=[];
    try { database?.closeDatabase(); } catch (error) { cleanup.push(error); }
    Module._load=previous;
    if (cleanup.length) throw new AggregateError(failure ? [failure,...cleanup] : cleanup,'Fixture cleanup failed');
  }
}
if (require.main===module) runNodeFixture(__filename,'registered-lab-receipt-',main).catch(error=>{ console.error(error); process.exitCode=1; });
