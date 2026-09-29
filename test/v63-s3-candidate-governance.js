'use strict';

/** V6.3 S3：候选准入真实 IPC、CREATE 职责、服务器作用域/actor 与原子审计。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const sha = value => crypto.createHash('sha256').update(String(value)).digest('hex');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v63-s3-'));
  const originalHandle = ipcMain.handle;
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's3.db'));
    // V6.8 单机单人：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    require(path.join(root, 'dist', 'main', 'ipc-capabilities')).bindSecurityProfileResolver(() => 'controlled');
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    const { constraintCompilerService } = require(path.join(root, 'dist', 'services', 'constraint-compiler-service'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));

    const now = '2026-08-05T00:00:00.000Z';
    const addUser = (name, role = 'operator') => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`)
      .run(name, name, 'test-hash', role, now).lastInsertRowid);
    const adminId = addUser('s3-admin', 'admin');
    const analystId = addUser('s3-analyst');
    const engineerId = addUser('s3-engineer');
    const ordinaryId = addUser('s3-ordinary');
    const actor = (id, role = 'operator') => ({ id, username: `u-${id}`, display_name: `actor-${id}`, role });

    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,plant_code,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      's3-batch', 'S3-PC', 'process', 'S3-001', now, now, 'confirmed', 'S3-PLANT', adminId, now, now,
    );
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,creator_user_id,responsible_user_id,executor_user_id,
       target_summary,process_code,plant_code,production_batch_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      'S3-TASK', 'S3 task', 'process_optimization', 's3-analyst', analystId, engineerId, ordinaryId,
      'S3 candidate governance', 'S3-PC', 'S3-PLANT', 's3-batch',
    ).lastInsertRowid);
    const whatifId = Number(db.prepare("INSERT INTO whatif_runs(task_id,overrides_json,result_json) VALUES (?,'{}','{}')")
      .run(taskId).lastInsertRowid);
    db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,process_code,evidence_status,data_grade,model_status,ood_status,rule_status,
       safety_status,economic_status,evidence_json,snapshot_status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      's3-snapshot', taskId, 's3-batch', 'S3-PC', 'QUALIFIED', 'A', 'QUALIFIED', 'IN_DOMAIN',
      'corroborated', 'WITHIN', 'ACTUAL_COMPLETE', JSON.stringify({ dims: { mv: 'MV_ACTIONABLE', physicsCheckPassed: true } }), 'VALID', now,
    );
    const manifestId = Number(db.prepare(`INSERT INTO decision_run_manifests
      (entity_type,entity_id,task_id,evidence_snapshot_id,input_snapshot_sha256,settings_json,manifest_sha256,created_at)
      VALUES (?,?,?,?,?,'{}',?,?)`).run(
      'whatif_snapshot', whatifId, taskId, 's3-snapshot', sha('input'), sha('manifest'), now,
    ).lastInsertRowid);
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,process_code,field_category,unit,safe_range_min,safe_range_max,max_step_change)
      VALUES (?,?,?,?,?,?,?,?)`).run('MV_TEMP', 'temperature', 'S3-PC', 'process', 'C', 0, 100, 10);

    const grantor = { userId: adminId, name: 's3-admin', role: 'admin' };
    const grant = (userId, duty, scope, resourceId = String(manifestId)) => governanceService.grantAccess(
      grantor, userId, duty,
      { action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: resourceId, scope },
    );
    grant(adminId, 'ANALYST', { process_code: 'S3-PC', plant_code: 'S3-PLANT', batch_id: 's3-batch' });
    grant(analystId, 'ANALYST', { process_code: 'S3-PC', plant_code: 'S3-PLANT', batch_id: 's3-batch' });
    grant(engineerId, 'PROCESS_ENGINEER', { process_code: 'S3-PC', plant_code: 'S3-PLANT', batch_id: 's3-batch' });
    governanceService.grantAccess(grantor, ordinaryId, 'ANALYST', {
      action: 'READ', resource_type: 'DECISION_CANDIDATE', resource_id: String(manifestId),
      scope: { process_code: 'S3-PC', plant_code: 'S3-PLANT', batch_id: 's3-batch' },
    });

    const set = constraintCompilerService.compileForProcess('S3-PC', {
      operation: 'GPBO', taskId, snapshotRef: 's3-snapshot', requiredFields: ['MV_TEMP'],
    }, db);
    const envelope = (candidateId, to = 55) => ({
      contract: 'cogni.decision-candidate-envelope.v1', candidate_id: candidateId, source: 'GPBO',
      snapshot_id: 's3-snapshot', process_code: 'S3-PC', model_registry_id: 1,
      feature_schema_sha256: sha('features'), constraint_set_sha256: set.content_sha256,
      variables: [{ field_code: 'MV_TEMP', from_value: 50, to_value: to, unit: 'C', max_step: 10, max_rate: 10 }],
      predicted_outcomes: { QUALITY: { point: 0.9, lower: 0.8, upper: 1, unit: '%' } },
      ood: 'IN_DOMAIN', cvar: 0.1, cvar_status: 'CALIBRATED', objective_values: { quality: 0.9 }, random_seed: 1,
    });

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require(path.join(root, 'dist', 'main', 'ipc', 'ml')).registerMlHandlers(context.createIpcContext());
    const invoke = (payload) => handlers.get('ml:admitCandidates')({}, payload);

    // renderer 无 actor/scope 注入面；服务器会话与 manifest/task/snapshot 决定身份及作用域。
    context.setCurrentUser(actor(ordinaryId));
    const noDuty = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-no-duty')] });
    assert.strictEqual(noDuty.ok, false);
    assert.strictEqual(noDuty.errorCode, 'GOV_ACCESS_DENIED');
    const fakeActor = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-fake')], actor: { user_id: adminId } });
    assert.strictEqual(fakeActor.ok, false);
    assert.strictEqual(fakeActor.errorCode, 'SCHEMA_VALIDATION_FAILED');

    // 错工艺、错 site（候选没有权威 site 事实，site 限定 grant 必须 fail-closed）均不可创建。
    grant(ordinaryId, 'ANALYST', { process_code: 'OTHER-PC' }, '*');
    grant(ordinaryId, 'PROCESS_ENGINEER', { site_code: 'OTHER-SITE' }, '*');
    const crossScope = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-cross-scope')] });
    assert.strictEqual(crossScope.ok, false);
    assert.strictEqual(crossScope.errorCode, 'GOV_ACCESS_DENIED');

    for (const [id, role, label] of [[adminId, 'admin', 'admin'], [analystId, 'operator', 'ANALYST'], [engineerId, 'operator', 'PROCESS_ENGINEER']]) {
      context.setCurrentUser(actor(id, role));
      const result = await invoke({ manifest_id: manifestId, candidates: [envelope(`s3-${label}`)] });
      assert.strictEqual(result.ok, true, `${label} CREATE grant should admit`);
    }
    const audit = db.prepare(`SELECT operator_name,detail_json FROM audit_logs
      WHERE action_code='CANDIDATE_ADMISSION_RECORDED' ORDER BY id DESC LIMIT 1`).get();
    const detail = JSON.parse(audit.detail_json);
    assert.strictEqual(audit.operator_name, `actor-${engineerId}`);
    assert.strictEqual(detail.actor_user_id, engineerId);
    assert.strictEqual(detail.governance.duty, 'PROCESS_ENGINEER');
    assert.deepStrictEqual(detail.governance.scope, { batch_id: 's3-batch', plant_code: 'S3-PLANT', process_code: 'S3-PC' });

    // 同内容重试幂等；同 ID 异内容失败且不占第二条记录。
    context.setCurrentUser(actor(analystId));
    const first = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-idem')] });
    const duplicate = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-idem')] });
    assert.strictEqual(first.ok, true);
    assert.strictEqual(duplicate.ok, true);
    assert.strictEqual(duplicate.data.decisions[0].admission_id, first.data.decisions[0].admission_id);
    const reused = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-idem', 56)] });
    assert.strictEqual(reused.ok, false);
    assert.strictEqual(reused.errorCode, 'CANDIDATE_ID_REUSE');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM decision_candidate_admissions WHERE candidate_id='s3-idem'").get().n, 1);

    // 正文写失败与审计写失败都回滚；解除故障后同一 candidate ID 可以成功使用。
    db.exec(`CREATE TRIGGER s3_inject_write_fault BEFORE INSERT ON decision_candidate_admissions
      WHEN NEW.candidate_id='s3-write-fault' BEGIN SELECT RAISE(ABORT,'S3_WRITE_FAULT'); END`);
    const writeFault = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-write-fault')] });
    assert.strictEqual(writeFault.ok, false);
    db.exec('DROP TRIGGER s3_inject_write_fault');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM decision_candidate_admissions WHERE candidate_id='s3-write-fault'").get().n, 0);
    assert.strictEqual((await invoke({ manifest_id: manifestId, candidates: [envelope('s3-write-fault')] })).ok, true);

    const originalAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = input => {
      if (input.action_code === 'CANDIDATE_ADMISSION_RECORDED') throw Object.assign(new Error('S3 audit fault'), { code: 'AUDIT_UNAVAILABLE' });
      return originalAudit.call(auditRepository, input);
    };
    const auditFault = await invoke({ manifest_id: manifestId, candidates: [envelope('s3-audit-fault')] });
    assert.strictEqual(auditFault.ok, false);
    assert.strictEqual(auditFault.errorCode, 'AUDIT_UNAVAILABLE');
    auditRepository.writeAuditLog = originalAudit;
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM decision_candidate_admissions WHERE candidate_id='s3-audit-fault'").get().n, 0);
    assert.strictEqual((await invoke({ manifest_id: manifestId, candidates: [envelope('s3-audit-fault')] })).ok, true);

    // 在独立预测 await 期间切换主进程会话，旧 actor 不得继续落账。
    context.setCurrentUser(actor(analystId));
    const switching = invoke({ manifest_id: manifestId, candidates: [envelope('s3-session-switch')] });
    context.setCurrentUser(actor(ordinaryId));
    const switched = await switching;
    assert.strictEqual(switched.ok, false);
    assert.strictEqual(switched.errorCode, 'SESSION_ACTOR_CHANGED');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM decision_candidate_admissions WHERE candidate_id='s3-session-switch'").get().n, 0);

    console.log('V6.3 S3 candidate governance: real IPC policy/scope/actor/atomicity passed');
    setTimeout(() => app.exit(0), 50);
  } finally {
    ipcMain.handle = originalHandle;
    try { database?.closeDatabase(); } catch {}
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
