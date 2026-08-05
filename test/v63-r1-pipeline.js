'use strict';

/** V6.3 R1：真实 Electron IPC 编排、重算、幂等、失败/重试与禁止直控。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const sha = value => crypto.createHash('sha256').update(String(value)).digest('hex');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v63-r1-'));
  const originalHandle = ipcMain.handle;
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'r1.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    const { mlBridgeService } = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));
    const actor = { id: 1, username: 'r1-admin', display_name: 'R1 Admin', role: 'admin' };
    const now = '2026-08-05T00:00:00.000Z';
    db.prepare(`INSERT INTO users(id,username,display_name,password_hash,role,is_active,created_at)
      VALUES (1,'r1-admin','R1 Admin','test','admin',1,?)`).run(now);
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,plant_code,created_by_user_id,created_at,updated_at)
      VALUES ('r1-batch','R1-PC','process','R1-001',?,?, 'confirmed','R1-PLANT',1,?,?)`).run(now, now, now, now);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,creator_user_id,responsible_user_id,executor_user_id,target_summary,process_code,plant_code,production_batch_id)
      VALUES ('R1-TASK','R1 task','process_optimization','R1 Admin',1,1,1,'R1 pipeline','R1-PC','R1-PLANT','r1-batch')`).run().lastInsertRowid);
    const whatifId = Number(db.prepare("INSERT INTO whatif_runs(task_id,overrides_json,result_json) VALUES (?,'{}','{}')").run(taskId).lastInsertRowid);
    db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,process_code,evidence_status,data_grade,model_status,ood_status,rule_status,safety_status,economic_status,
       evidence_json,snapshot_status,snapshot_sha256,evidence_window_start,evidence_window_end,evidence_timezone,created_at)
      VALUES ('r1-snapshot',?,'r1-batch','R1-PC','QUALIFIED','A','QUALIFIED','IN_DOMAIN','corroborated','WITHIN','ACTUAL_COMPLETE',
       ?,'VALID',?,?,?,?,?)`).run(taskId, JSON.stringify({ dims: { mv: 'MV_ACTIONABLE', physicsCheckPassed: true } }), sha('snapshot'), now, now, 'UTC', now);
    const manifestId = Number(db.prepare(`INSERT INTO decision_run_manifests
      (entity_type,entity_id,task_id,evidence_snapshot_id,input_snapshot_sha256,model_version,model_pool_sha256,graph_sha256,
       rule_set_sha256,unit_set_sha256,algorithm_version,settings_json,manifest_sha256,created_at)
      VALUES ('whatif_snapshot',?,?,?,?,?,?,?,?,?,?,'{}',?,?)`).run(
      whatifId, taskId, 'r1-snapshot', sha('input'), 'r1-model', sha('pool'), sha('graph'), sha('rules'), sha('units'), 'r1-algorithm', sha('manifest'), now,
    ).lastInsertRowid);
    const trainingEvidenceId = Number(db.prepare(`INSERT INTO model_training_runs
      (process_code,source_type,source_reference,training_run_id,dataset_snapshot_json,dataset_sha256,
       training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at)
      VALUES ('R1-PC','LOCAL_TRAINING','r1-fixture','r1-training','{}',?,'{}','{}','{}','validated',1,'R1 Admin',?)`)
      .run(sha('dataset'), now).lastInsertRowid);
    db.prepare(`INSERT INTO ml_model_registry
      (id,model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,
       training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at)
      VALUES (1,'r1-model','R1-PC',?,'r1-training',?,?,'{}','{}','{}','active',1,'R1 Admin',?)`)
      .run(trainingEvidenceId, sha('dataset'), sha('model-evidence'), now);
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,process_code,field_category,data_type,unit,standard_field_type,safe_range_min,safe_range_max,max_step_change,variable_role,is_manipulable)
      VALUES ('MV_TEMP','temperature','R1-PC','process','number','C','temperature',0,100,10,'MV',1)`).run();
    db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id)
      VALUES ('temperature',0,0,0,1,0,'r1')`).run();

    const grantor = { userId: 1, name: 'R1 Admin', role: 'admin' };
    governanceService.grantAccess(grantor, 1, 'ANALYST', {
      action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: String(manifestId),
      scope: { process_code: 'R1-PC', plant_code: 'R1-PLANT', batch_id: 'r1-batch' },
    });
    const originalPredict = mlBridgeService.predictEphemeral;
    mlBridgeService.predictEphemeral = async () => ({
      prediction_json: JSON.stringify({ predictions: [{ field_code: 'QUALITY', predicted_value: 0.9, lower: 0.8, upper: 1.0 }] }),
      ood_status: 'in_dist',
    });

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require(path.join(root, 'dist', 'main', 'ipc', 'pipeline')).registerPipelineHandlers(context.createIpcContext());
    context.setCurrentUser(actor);
    const invoke = (channel, payload) => handlers.get(channel)({}, payload);
    const envelope = id => ({
      contract: 'decision_candidate_envelope.v1', candidate_id: id, source: 'GPBO', snapshot_id: 'renderer-fake-snapshot',
      process_code: 'RENDERER-FAKE-PC', model_registry_id: 1, feature_schema_sha256: sha('features'), constraint_set_sha256: sha('renderer-fake-constraints'),
      variables: [{ field_code: 'MV_TEMP', from_value: 50, to_value: 55, unit: 'C', max_step: 10, max_rate: 10 }],
      predicted_outcomes: { QUALITY: { point: 0.9, lower: 0.8, upper: 1.0, unit: '%' } },
      ood: 'IN_DOMAIN', cvar: 0.1, cvar_status: 'CALIBRATED', objective_values: { QUALITY: 0.9 }, random_seed: 7,
    });
    const request = { manifest_id: manifestId, idempotency_key: 'r1-pipeline-idem-0001', intent: { goal: '在安全边界内提高质量', preferred_strategy: 'BALANCED' }, candidates: [envelope('r1-candidate')], objective_senses: { QUALITY: 'maximize' } };

    // renderer 只能提交 registry id；主进程必须交叉核对工艺、manifest 版本与 active/approved 状态。
    db.prepare("UPDATE ml_model_registry SET process_code='OTHER-PC' WHERE id=1").run();
    const wrongModelScope = await invoke('decisionPipeline:start', { ...request, idempotency_key: 'r1-model-scope-0000' });
    assert.strictEqual(wrongModelScope.ok, false);
    assert.strictEqual(wrongModelScope.errorCode, 'MODEL_REGISTRY_SCOPE_MISMATCH');
    db.prepare("UPDATE ml_model_registry SET process_code='R1-PC',status='candidate' WHERE id=1").run();
    const nonAuthoritativeModel = await invoke('decisionPipeline:start', { ...request, idempotency_key: 'r1-model-status-0000' });
    assert.strictEqual(nonAuthoritativeModel.ok, false);
    assert.strictEqual(nonAuthoritativeModel.errorCode, 'MODEL_REGISTRY_NOT_AUTHORITATIVE');
    db.prepare("UPDATE ml_model_registry SET status='active' WHERE id=1").run();

    const completed = await invoke('decisionPipeline:start', request);
    assert.strictEqual(completed.ok, true, completed.error);
    assert.strictEqual(completed.data.status, 'COMPLETED');
    assert.deepStrictEqual(completed.data.steps.map(step => step.step), ['O1_CONSTRAINTS', 'O2_ADMISSION', 'O3_ROBUST', 'O4_STRESS', 'O5_SHIELD', 'C6_RECEIPT']);
    assert(completed.data.receipt_id);
    const o1 = completed.data.steps[0].output;
    assert.strictEqual(o1.process_code, 'R1-PC', 'renderer 伪 process 必须由 manifest 重算覆盖');
    const o5 = completed.data.steps[4].output;
    assert.strictEqual(o5.direct_control_allowed, false);
    assert.deepStrictEqual(o5.control_write_channels, []);
    assert.notStrictEqual(o5.status, 'EXECUTABLE_SUGGESTION', '未获真人批准不得显示为可执行建议');
    const o4 = completed.data.steps[3].output;
    assert.strictEqual(o4.evaluation_mode, 'CONSERVATIVE_O3_INTERVAL_REUSE');
    assert.strictEqual(o4.independent_ml_recalculation, false, '不得把 O3 静态区间复用冒充逐场景独立 ML 重算');
    assert(o4.warnings.includes('INDEPENDENT_STRESS_EXECUTOR_UNAVAILABLE'));
    const { contentSha256 } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));
    const { content_sha256: o4ContentSha, ...o4Body } = o4;
    assert.strictEqual(o4ContentSha, contentSha256(o4Body), 'O4 content hash 必须绑定 conservative 来源与警告');

    const replay = await invoke('decisionPipeline:start', request);
    assert.strictEqual(replay.ok, true);
    assert.strictEqual(replay.data.run_id, completed.data.run_id);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='DECISION_PIPELINE_STARTED'").get().n, 1);
    const conflict = await invoke('decisionPipeline:start', { ...request, intent: { goal: '偷换目标' } });
    assert.strictEqual(conflict.ok, false);
    assert.strictEqual(conflict.errorCode, 'IDEMPOTENCY_CONFLICT');

    const read = await invoke('decisionPipeline:get', { run_id: completed.data.run_id });
    assert.strictEqual(read.ok, true);
    assert.strictEqual(read.data.steps.every(step => /^[0-9a-f]{64}$/.test(step.output_sha256)), true, '每一步必须携带规范 SHA-256');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_type='decision_pipeline_run'").get().n >= 8, true);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_type='decision_pipeline_run' AND (detail_json LIKE '%attempted_write_channels%DCS%' OR detail_json LIKE '%attempted_write_channels%PLC%' OR detail_json LIKE '%attempted_write_channels%MES%')").get().n, 0);

    // ML await 期间允许真实取消；取消检查发生在短事务落账之前，不得留下候选半成品。
    mlBridgeService.predictEphemeral = async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      return { prediction_json: JSON.stringify({ predictions: [{ field_code: 'QUALITY', predicted_value: 0.9, lower: 0.8, upper: 1.0 }] }), ood_status: 'in_dist' };
    };
    const cancellableRequest = { ...request, idempotency_key: 'r1-pipeline-cancel-0002', candidates: [envelope('r1-cancelled')], supersedes_run_id: completed.data.run_id };
    const running = invoke('decisionPipeline:start', cancellableRequest);
    let cancelRunId = null;
    for (let i = 0; i < 20 && !cancelRunId; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
      const row = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='DECISION_PIPELINE_STARTED' ORDER BY id DESC LIMIT 1").get();
      const detail = row ? JSON.parse(row.detail_json) : null;
      if (detail?.idempotency_key === cancellableRequest.idempotency_key) cancelRunId = detail.run_id;
    }
    assert(cancelRunId, '取消测试必须观察到已持久化 RUNNING');
    const cancelled = await invoke('decisionPipeline:cancel', { run_id: cancelRunId });
    assert.strictEqual(cancelled.ok, true);
    assert.strictEqual(cancelled.data.status, 'CANCELLED');
    const cancelledStart = await running;
    assert.strictEqual(cancelledStart.ok, true);
    assert.strictEqual(cancelledStart.data.status, 'CANCELLED');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM decision_candidate_admissions WHERE candidate_id='r1-cancelled'").get().n, 0);

    mlBridgeService.predictEphemeral = async () => ({ prediction_json: JSON.stringify({ predictions: [{ field_code: 'QUALITY', predicted_value: 0.9, lower: 0.8, upper: 1.0 }] }), ood_status: 'in_dist' });
    const retried = await invoke('decisionPipeline:retry', { run_id: cancelRunId, idempotency_key: 'r1-pipeline-retry-0003' });
    assert.strictEqual(retried.ok, true, retried.errorMsg);
    assert.strictEqual(retried.data.status, 'COMPLETED');
    assert.strictEqual(retried.data.supersedes_run_id, cancelRunId);

    // 审计写故障注入：O1 已落账、O2 step receipt 写失败。失败必须显式编码；删除失败尾记录模拟
    // 进程在写失败状态前崩溃，新的 orchestrator 实例应从 O1 收据恢复，而不是重写 O1。
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { DecisionPipelineOrchestrator } = require(path.join(root, 'dist', 'services', 'decision-pipeline-orchestrator'));
    const originalAuditWrite = auditRepository.writeAuditLog;
    let injected = false;
    auditRepository.writeAuditLog = (entry, targetDb) => {
      const detail = JSON.parse(entry.detail_json || '{}');
      if (!injected && entry.action_code === 'DECISION_PIPELINE_STEP_RECORDED' && detail.step_receipt?.step === 'O2_ADMISSION') {
        injected = true;
        throw new Error('injected R1 step audit failure');
      }
      if (injected && entry.action_code === 'DECISION_PIPELINE_FAILED') {
        throw new Error('injected R1 process-loss before failure tail');
      }
      return originalAuditWrite(entry, targetDb);
    };
    const recoveryRequest = { ...request, idempotency_key: 'r1-audit-recovery-0004', candidates: [envelope('r1-recovery')], supersedes_run_id: retried.data.run_id };
    const failedAudit = await invoke('decisionPipeline:start', recoveryRequest);
    assert.strictEqual(failedAudit.ok, false);
    assert.strictEqual(failedAudit.errorCode, 'PIPELINE_AUDIT_WRITE_FAILED');
    assert(injected);
    const recoveryStart = db.prepare("SELECT action_target_uuid AS run_id FROM audit_logs WHERE action_code='DECISION_PIPELINE_STARTED' AND detail_json LIKE '%r1-audit-recovery-0004%' ORDER BY id DESC LIMIT 1").get();
    assert(recoveryStart?.run_id);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_uuid=? AND action_code='DECISION_PIPELINE_STEP_RECORDED' AND detail_json LIKE '%O1_CONSTRAINTS%'").get(recoveryStart.run_id).n, 1);
    auditRepository.writeAuditLog = originalAuditWrite;
    const scope = governanceService.resolveResourceScope('DECISION_CANDIDATE', String(manifestId));
    const grant = governanceService.assertAccess(grantor, { action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: String(manifestId), scope });
    const restarted = await new DecisionPipelineOrchestrator(db).start(recoveryRequest, { userId: 1, name: 'R1 Admin', role: 'admin' }, { ...grant, scope });
    assert.strictEqual(restarted.status, 'COMPLETED');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_uuid=? AND action_code='DECISION_PIPELINE_STEP_RECORDED' AND detail_json LIKE '%O1_CONSTRAINTS%'").get(recoveryStart.run_id).n, 1, '重启恢复不得重复落账已完成 O1');

    // 规则/机理冲突必须来自主进程证据快照并在 O5 fail-closed，不能硬编码 PASS。
    db.prepare("UPDATE production_evidence_snapshots SET rule_status='contradicted' WHERE id='r1-snapshot'").run();
    const ruleConflict = await invoke('decisionPipeline:start', { ...request, idempotency_key: 'r1-rule-conflict-0005', candidates: [envelope('r1-rule-conflict')], supersedes_run_id: restarted.run_id });
    assert.strictEqual(ruleConflict.ok, false);
    assert(['O2_NO_FEASIBLE_CANDIDATE', 'O5_SAFETY_BLOCKED'].includes(ruleConflict.errorCode), `规则冲突必须在 O2/O5 fail-closed，实际=${ruleConflict.errorCode}`);
    db.prepare("UPDATE production_evidence_snapshots SET rule_status='corroborated' WHERE id='r1-snapshot'").run();

    // OOD/缺失区间导致真实 O2 无可行候选；没有统一压力执行器时，受控 service-level
    // 缺场景结果必须放弃，而不是伪造逐场景 ML 输出。
    mlBridgeService.predictEphemeral = async () => ({ prediction_json: JSON.stringify({ predictions: [{ field_code: 'QUALITY', predicted_value: 0.9 }] }), ood_status: 'out_of_dist' });
    const noFeasible = await invoke('decisionPipeline:start', { ...request, idempotency_key: 'r1-no-feasible-0006', candidates: [envelope('r1-ood-wide')] });
    assert.strictEqual(noFeasible.ok, false);
    assert.strictEqual(noFeasible.errorCode, 'O2_NO_FEASIBLE_CANDIDATE');
    const { stressScenarioService } = require(path.join(root, 'dist', 'services', 'stress-scenario-service'));
    const stressScenarios = stressScenarioService.buildScenarioMatrix();
    const abandoned = stressScenarioService.analyze({ scenarios: stressScenarios, objective_senses: { QUALITY: 'maximize' }, max_violation_probability: 0,
      candidates: [{ candidate_id: 'r1-stress-unavailable', admission_status: 'ACCEPTED', evaluations: [] }] });
    assert.deepStrictEqual(abandoned.abandoned_candidate_ids, ['r1-stress-unavailable']);
    assert(abandoned.candidate_results[0].abandonment_reasons.includes('SCENARIO_EVALUATION_MISSING_OR_FAILED'));

    // 版本变更后旧幂等请求必须 fail-closed；不得拿旧规则/证据重放。
    db.prepare('UPDATE decision_run_manifests SET rule_set_sha256=? WHERE id=?').run(sha('rules-v2'), manifestId);
    const stale = await invoke('decisionPipeline:start', request);
    assert.strictEqual(stale.ok, false);
    assert.strictEqual(stale.errorCode, 'STALE_VERSION_REPLAY');

    mlBridgeService.predictEphemeral = originalPredict;
    console.log('V6.3 R1 TC63-PIPELINE: Electron IPC/O1-O5/C6/idempotency/stale replay/no-control passed');
    setTimeout(() => app.exit(0), 50);
  } finally {
    ipcMain.handle = originalHandle;
    try { database?.closeDatabase(); } catch {}
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
