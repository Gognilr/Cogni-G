'use strict';

/* P1-01/P1-06：模型终态事务、并发冲突与认证审计 fail-closed 回归。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');
const { argon2id, argon2Verify } = require('hash-wasm');

function codeOf(error) {
  return error && error.errorCode;
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p1-state-auth-'));
  const originalHandle = ipcMain.handle;
  let database;
  let context;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'p1-state-auth.db'));
    const db = database.getDatabase();
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { recommendationRepository } = require(path.join(root, 'dist', 'repositories', 'recommendation-repository'));
    const { settingsRepository } = require(path.join(root, 'dist', 'repositories', 'settings-repository'));
    const { userRepository } = require(path.join(root, 'dist', 'repositories', 'user-repository'));
    const { taskStateMachine } = require(path.join(root, 'dist', 'services', 'task-state-machine'));
    const {
      commitModelResponseAtomically,
      commitStagedModelResponsesAtomically,
      externalModelCallService,
    } = require(path.join(root, 'dist', 'services', 'external-model-call-service'));
    const { TaskStatus } = require(path.join(root, 'dist', 'shared', 'enums'));

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary)
      VALUES (?,?,'current_optimization',?,'P1 Test','P1')`);
    const makeTask = (code, status = TaskStatus.CALLING_MODEL) =>
      Number(addTask.run(code, code, status).lastInsertRowid);

    // V7 W5-2 Q037：真库中手工当前值与文件实测列分别可作为诊断输入，只有目标时保持草稿。
    const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
    db.prepare("INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES ('q037_proc','Q037 合成工艺',0)").run();
    function makeReviewDraft(name, product, externalSend = true, forcedRouting = null) {
      const task = taskRepository.createTask({
        task_name: name, task_type: 'review_diagnosis', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: 'P1 Test', target_summary: '虚构复盘验证', process_code: 'q037_proc', forced_routing_policy: forcedRouting,
      });
      const id = task.id;
      processRepository.saveTaskDeviceAreas(id, [{ area_code: 'q037-area', area_name: '示例装置', area_index: 1 }]);
      const area = processRepository.getTaskDeviceAreas(id)[0];
      processRepository.saveTaskProcessStages(id, area.id, [{ stage_code: 'q037-stage', stage_name: '示例阶段', stage_index: 1 }]);
      const stage = processRepository.getTaskProcessStages(id)[0];
      processRepository.saveTaskProcessUnits(id, stage.id, [{
        unit_code: 'q037-unit', unit_name: '示例设备', unit_type: 'other', unit_index: 1,
      }]);
      const unit = processRepository.getTaskProcessUnits(id)[0];
      processRepository.saveTaskProcessMetricValues(id, stage.id, unit.id, [{
        field_code: 'q037-input', field_name: '示例过程', actual_value: 1, unit: 'kg', is_external_send: externalSend,
      }]);
      processRepository.saveTaskStageResultValues(id, stage.id, [{
        result_code: 'q037-intermediate', result_name: '示例中间产品', current_value_number: 1, unit: 'kg',
      }]);
      processRepository.saveTaskProductResultValues(id, [{
        field_code: 'q037-product', field_name: '示例产品', unit: 'kg', ...product,
      }]);
      return id;
    }
    const manualReview = makeReviewDraft('Q037 录入当前观察', { current_value_number: 0 });
    const importReview = makeReviewDraft('Q037 导入明确实测', { actual_value_number: 0 });
    for (const id of [manualReview, importReview]) {
      assert.strictEqual(taskStateMachine.transition(id, TaskStatus.READY_FOR_REVIEW, 'P1 Test'), true);
      assert.strictEqual(taskRepository.getTaskById(id).task_status, TaskStatus.READY_FOR_REVIEW);
    }
    const targetOnly = makeReviewDraft('Q037 仅目标', { target_value_number: 10 });
    assert.throws(() => taskStateMachine.transition(targetOnly, TaskStatus.READY_FOR_REVIEW, 'P1 Test'), /成品质量未录入/);
    const noSend = makeReviewDraft('Q037 保留外发选择门', { current_value_number: 1 }, false);
    assert.throws(() => taskStateMachine.transition(noSend, TaskStatus.READY_FOR_REVIEW, 'P1 Test'), /允许外发/);
    for (const id of [targetOnly, noSend]) {
      assert.strictEqual(taskRepository.getTaskById(id).task_status, TaskStatus.DRAFT);
      assert.strictEqual(Number(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=? AND action_code='TASK_STATUS_CHANGED'").get(id).n), 0);
    }
    console.log('PASS Q037 review draft requires a product observation and retains all other submission gates');

    const { requiresLoopbackOnly, isLiteralLoopback } = require(path.join(root, 'dist', 'services', 'routing-lock'));
    const { prepareAuthorizedOutboundEnvelope } = require(path.join(root, 'dist', 'services', 'outbound', 'authorized-outbound-envelope'));
    const { cdpExportService } = require(path.join(root, 'dist', 'services', 'cdp-export-service'));
    for (const policy of ['cloud_only', 'hybrid']) {
      const id = makeReviewDraft('03-A ' + policy, { actual_value_number: 0 }, false, policy);
      assert.throws(() => taskStateMachine.transition(id, TaskStatus.READY_FOR_REVIEW, 'P1 Test'), /允许外发/);
      assert.strictEqual(requiresLoopbackOnly(db, id), false);
    }
    const lockedTarget = makeReviewDraft('03-A 锁不替代观察', { target_value_number: 1 }, false, 'local_only');
    assert.throws(() => taskStateMachine.transition(lockedTarget, TaskStatus.READY_FOR_REVIEW, 'P1 Test'), /成品质量未录入/);
    const lockedId = makeReviewDraft('03-A 仅本机', { actual_value_number: 0 }, false, 'local_only');
    assert.strictEqual(requiresLoopbackOnly(db, lockedId), true);
    assert.strictEqual(requiresLoopbackOnly(db, noSend), false);
    assert.strictEqual(requiresLoopbackOnly(db, makeReviewDraft('03-A 保留旧路径', { actual_value_number: 1 }, true, 'local_only')), false);
    assert.throws(() => requiresLoopbackOnly(db, -1), /任务不可用/);
    assert.strictEqual(taskStateMachine.transition(lockedId, TaskStatus.READY_FOR_REVIEW, 'P1 Test'), true);
    assert.throws(() => taskStateMachine.transition(lockedId, TaskStatus.AWAITING_OFFLINE_RESULT, 'P1 Test'), /ROUTING_LOCAL_ONLY/);
    assert.strictEqual(prepareAuthorizedOutboundEnvelope(taskRepository.getTaskById(lockedId), 1, true).code, 'ROUTING_LOCAL_ONLY');
    const blockedFile = path.join(dir, 'blocked.cdp');
    await assert.rejects(cdpExportService.exportTaskToPath(lockedId, blockedFile, {}, 'P1 Test', true), /ROUTING_LOCAL_ONLY/);
    assert.strictEqual(fs.existsSync(blockedFile), false);
    assert.strictEqual(taskRepository.getTaskById(lockedId).task_status, TaskStatus.READY_FOR_REVIEW);
    for (const url of ['http://127.0.0.1:8080', 'http://[::1]:8080']) assert.strictEqual(isLiteralLoopback(url), true);
    for (const url of ['http://localhost', 'http://10.0.0.1', 'https://example.invalid', 'http://user@127.0.0.1', null])
      assert.strictEqual(isLiteralLoopback(url), false);
    console.log('PASS 03-A local task accepts measured zero, refuses cloud and CDP without creating a file');

    // 成功两跳在一个外层事务内完成，重复回调不得重复迁移或写终态审计。
    const successTask = makeTask('P1-STATE-SUCCESS');
    const successResult = taskStateMachine.finalizeModelCall(successTask, 'succeeded', 'P1 Test');
    assert.strictEqual(successResult.changed, true);
    assert.strictEqual(taskRepository.getTaskById(successTask).task_status, TaskStatus.AWAITING_EXPERT_DECISION);
    const successAuditCount = Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=? AND action_code='TASK_STATUS_CHANGED'"
    ).get(successTask).n);
    assert.strictEqual(successAuditCount, 2);
    const replayResult = taskStateMachine.finalizeModelCall(successTask, 'succeeded', 'P1 Test');
    assert.strictEqual(replayResult.changed, false);
    assert.strictEqual(Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=? AND action_code='TASK_STATUS_CHANGED'"
    ).get(successTask).n), successAuditCount);

    // 审计故障必须回滚状态，任务保留 calling_model 可恢复态。
    const auditFaultTask = makeTask('P1-STATE-AUDIT-FAULT');
    const originalWriteAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = () => { throw new Error('injected audit fault'); };
    let auditFault = null;
    try {
      taskStateMachine.finalizeModelCall(auditFaultTask, 'succeeded', 'P1 Test');
    } catch (error) {
      auditFault = error;
    }
    auditRepository.writeAuditLog = originalWriteAudit;
    assert.strictEqual(codeOf(auditFault), 'AUDIT_WRITE_FAILED');
    assert.strictEqual(taskRepository.getTaskById(auditFaultTask).task_status, TaskStatus.CALLING_MODEL);
    assert.strictEqual(Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=?"
    ).get(auditFaultTask).n), 0);

    // 并发胜者已改态后，旧成功回调只能得到稳定 STATE_CONFLICT，不能覆盖胜者。
    const conflictTask = makeTask('P1-STATE-CONFLICT');
    assert(taskRepository.compareAndSetTaskStatus(
      conflictTask, TaskStatus.CALLING_MODEL, TaskStatus.ANALYSIS_FAILED
    ));
    let conflict = null;
    try {
      taskStateMachine.finalizeModelCall(conflictTask, 'succeeded', 'P1 Test');
    } catch (error) {
      conflict = error;
    }
    assert.strictEqual(codeOf(conflict), 'STATE_CONFLICT');
    assert.strictEqual(taskRepository.getTaskById(conflictTask).task_status, TaskStatus.ANALYSIS_FAILED);

    // transition 嵌套在调用方事务时使用 savepoint；最外层回滚后不得发送幽灵通知。
    await Promise.resolve();
    const notificationTask = makeTask('P1-STATE-NOTIFY');
    const originalNotify = taskStateMachine.sendStateNotification;
    const notifications = [];
    taskStateMachine.sendStateNotification = (name, status) => notifications.push({ name, status });
    assert.throws(() => {
      db.transaction(() => {
        assert.strictEqual(taskStateMachine.transition(notificationTask, TaskStatus.ANALYSIS_FAILED, 'P1 Test'), true);
        throw new Error('outer rollback');
      })();
    }, /outer rollback/);
    await Promise.resolve();
    assert.strictEqual(taskRepository.getTaskById(notificationTask).task_status, TaskStatus.CALLING_MODEL);
    assert.strictEqual(notifications.length, 0);
    assert.strictEqual(Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=?"
    ).get(notificationTask).n), 0);
    taskStateMachine.sendStateNotification = originalNotify;

    // 响应后的建议、快照、调用元数据、业务审计与终态必须同一最外层事务。
    db.exec('CREATE TABLE IF NOT EXISTS p1_model_response_metadata (task_id INTEGER PRIMARY KEY, request_id TEXT NOT NULL)');
    const saveArtifact = (taskId, code) => {
      recommendationRepository.saveRecommendations(taskId, [{
        task_id: taskId,
        recommendation_code: code,
        recommendation_type: 'process_adjustment',
        goal_type: 'stability_target',
        goal_text: 'P1 atomic',
        action_target_type: 'metric',
        action_target_code: 'P1_METRIC',
        action_target_name: 'P1 Metric',
        action_direction: 'hold',
        suggested_range_min: null,
        suggested_range_max: null,
        unit: null,
        priority_level: 'medium',
        risk_level: 'low',
        constraint_notes: null,
        risk_notes: null,
        evidence_rules_json: null,
        evidence_experiences_json: null,
        evidence_cases_json: null,
        model_reasoning_summary: 'P1 atomic',
        confidence_level: 'medium',
        expert_decision_status: 'pending',
        final_execution_value: null,
        expert_feedback_note: null,
      }]);
      auditRepository.createDecisionSnapshot({ snapshot_id: `snap-${code}`, task_id: taskId });
    };
    const countsFor = taskId => ({
      recs: Number(db.prepare('SELECT COUNT(*) AS n FROM recommendations WHERE task_id=?').get(taskId).n),
      snaps: Number(db.prepare('SELECT COUNT(*) AS n FROM decision_snapshots WHERE task_id=?').get(taskId).n),
      metadata: Number(db.prepare('SELECT COUNT(*) AS n FROM p1_model_response_metadata WHERE task_id=?').get(taskId).n),
      succeeded: Number(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_id=? AND action_code='MODEL_CALL_SUCCEEDED'").get(taskId).n),
      multi: Number(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_target_id=? AND action_code='MULTI_MODEL_DISPATCH_SUCCEEDED'").get(taskId).n),
    });

    const responseAuditFaultTask = makeTask('P1-RESPONSE-AUDIT-FAULT');
    auditRepository.writeAuditLog = params => {
      if (params.action_code === 'MODEL_CALL_SUCCEEDED') throw new Error('injected terminal business audit fault');
      return originalWriteAudit.call(auditRepository, params);
    };
    assert.throws(() => commitModelResponseAtomically({
      taskId: responseAuditFaultTask,
      operatorName: 'P1 Test',
      suppressFinalTransition: false,
      unit: {
        outcome: 'succeeded',
        persistArtifacts: () => saveArtifact(responseAuditFaultTask, 'P1-ATOMIC-FAULT'),
        persistCallMetadata: () => db.prepare('INSERT INTO p1_model_response_metadata(task_id,request_id) VALUES (?,?)').run(responseAuditFaultTask, 'fault'),
        persistBusinessAudit: () => auditRepository.writeAuditLog({
          action_code: 'MODEL_CALL_SUCCEEDED', action_target_type: 'analysis_task',
          action_target_id: responseAuditFaultTask, operator_name: 'P1 Test', detail_json: '{}',
        }),
      },
    }), /injected terminal business audit fault/);
    auditRepository.writeAuditLog = originalWriteAudit;
    assert.strictEqual(taskRepository.getTaskById(responseAuditFaultTask).task_status, TaskStatus.CALLING_MODEL);
    assert.deepStrictEqual(countsFor(responseAuditFaultTask), { recs: 0, snaps: 0, metadata: 0, succeeded: 0, multi: 0 });

    const responseConflictTask = makeTask('P1-RESPONSE-CONFLICT');
    assert(taskRepository.compareAndSetTaskStatus(responseConflictTask, TaskStatus.CALLING_MODEL, TaskStatus.ANALYSIS_FAILED));
    let artifactCalls = 0;
    assert.throws(() => commitModelResponseAtomically({
      taskId: responseConflictTask,
      operatorName: 'P1 Test',
      suppressFinalTransition: false,
      unit: {
        outcome: 'succeeded',
        persistArtifacts: () => { artifactCalls += 1; saveArtifact(responseConflictTask, 'P1-ATOMIC-CONFLICT'); },
        persistCallMetadata: () => db.prepare('INSERT INTO p1_model_response_metadata(task_id,request_id) VALUES (?,?)').run(responseConflictTask, 'conflict'),
        persistBusinessAudit: () => {},
      },
    }), error => codeOf(error) === 'STATE_CONFLICT');
    assert.strictEqual(artifactCalls, 0);
    assert.deepStrictEqual(countsFor(responseConflictTask), { recs: 0, snaps: 0, metadata: 0, succeeded: 0, multi: 0 });

    const responseSuccessTask = makeTask('P1-RESPONSE-SUCCESS');
    const atomicParams = {
      taskId: responseSuccessTask,
      operatorName: 'P1 Test',
      suppressFinalTransition: false,
      unit: {
        outcome: 'succeeded',
        persistArtifacts: () => saveArtifact(responseSuccessTask, 'P1-ATOMIC-SUCCESS'),
        persistCallMetadata: () => db.prepare('INSERT OR REPLACE INTO p1_model_response_metadata(task_id,request_id) VALUES (?,?)').run(responseSuccessTask, 'success'),
        persistBusinessAudit: () => auditRepository.writeAuditLog({
          action_code: 'MODEL_CALL_SUCCEEDED', action_target_type: 'analysis_task',
          action_target_id: responseSuccessTask, operator_name: 'P1 Test', detail_json: '{}',
        }),
      },
    };
    assert.deepStrictEqual(commitModelResponseAtomically(atomicParams), { artifactsApplied: true });
    assert.strictEqual(taskRepository.getTaskById(responseSuccessTask).task_status, TaskStatus.AWAITING_EXPERT_DECISION);
    assert.deepStrictEqual(countsFor(responseSuccessTask), { recs: 1, snaps: 1, metadata: 1, succeeded: 1, multi: 0 });
    assert.deepStrictEqual(commitModelResponseAtomically(atomicParams), { artifactsApplied: false });
    assert.deepStrictEqual(countsFor(responseSuccessTask), { recs: 1, snaps: 1, metadata: 1, succeeded: 1, multi: 0 });

    const makeStagedUnit = (taskId, suffix) => ({
      outcome: 'succeeded',
      persistArtifacts: () => saveArtifact(taskId, `P1-MULTI-${suffix}`),
      persistCallMetadata: () => db.prepare(
        'INSERT OR REPLACE INTO p1_model_response_metadata(task_id,request_id) VALUES (?,?)'
      ).run(taskId, `multi-${suffix}`),
      persistBusinessAudit: () => auditRepository.writeAuditLog({
        action_code: 'MODEL_CALL_SUCCEEDED', action_target_type: 'analysis_task',
        action_target_id: taskId, operator_name: 'P1 Test', detail_json: JSON.stringify({ provider: suffix }),
      }),
    });
    const persistMultiAudit = taskId => auditRepository.writeAuditLog({
      action_code: 'MULTI_MODEL_DISPATCH_SUCCEEDED', action_target_type: 'analysis_task',
      action_target_id: taskId, operator_name: 'P1 Test', detail_json: '{}',
    });

    const multiFaultTask = makeTask('P1-MULTI-AUDIT-FAULT');
    auditRepository.writeAuditLog = params => {
      if (params.action_code === 'MULTI_MODEL_DISPATCH_SUCCEEDED') throw new Error('injected multi aggregate audit fault');
      return originalWriteAudit.call(auditRepository, params);
    };
    assert.throws(() => commitStagedModelResponsesAtomically({
      taskId: multiFaultTask,
      outcome: 'succeeded',
      operatorName: 'P1 Test',
      stage: { units: [makeStagedUnit(multiFaultTask, 'A'), makeStagedUnit(multiFaultTask, 'B')] },
      persistAggregate: () => persistMultiAudit(multiFaultTask),
    }), /injected multi aggregate audit fault/);
    auditRepository.writeAuditLog = originalWriteAudit;
    assert.strictEqual(taskRepository.getTaskById(multiFaultTask).task_status, TaskStatus.CALLING_MODEL);
    assert.deepStrictEqual(countsFor(multiFaultTask), { recs: 0, snaps: 0, metadata: 0, succeeded: 0, multi: 0 });

    const multiConflictTask = makeTask('P1-MULTI-CONFLICT');
    assert(taskRepository.compareAndSetTaskStatus(multiConflictTask, TaskStatus.CALLING_MODEL, TaskStatus.ANALYSIS_FAILED));
    let multiArtifactCalls = 0;
    const conflictUnit = makeStagedUnit(multiConflictTask, 'CONFLICT');
    conflictUnit.persistArtifacts = () => { multiArtifactCalls += 1; saveArtifact(multiConflictTask, 'P1-MULTI-CONFLICT'); };
    assert.throws(() => commitStagedModelResponsesAtomically({
      taskId: multiConflictTask,
      outcome: 'succeeded',
      operatorName: 'P1 Test',
      stage: { units: [conflictUnit] },
      persistAggregate: () => persistMultiAudit(multiConflictTask),
    }), error => codeOf(error) === 'STATE_CONFLICT');
    assert.strictEqual(multiArtifactCalls, 0);
    assert.deepStrictEqual(countsFor(multiConflictTask), { recs: 0, snaps: 0, metadata: 0, succeeded: 0, multi: 0 });

    const multiSuccessTask = makeTask('P1-MULTI-SUCCESS');
    const multiParams = {
      taskId: multiSuccessTask,
      outcome: 'succeeded',
      operatorName: 'P1 Test',
      stage: { units: [makeStagedUnit(multiSuccessTask, 'A'), makeStagedUnit(multiSuccessTask, 'B')] },
      persistAggregate: () => persistMultiAudit(multiSuccessTask),
    };
    assert.deepStrictEqual(commitStagedModelResponsesAtomically(multiParams), { artifactsApplied: true });
    assert.strictEqual(taskRepository.getTaskById(multiSuccessTask).task_status, TaskStatus.AWAITING_EXPERT_DECISION);
    assert.deepStrictEqual(countsFor(multiSuccessTask), { recs: 2, snaps: 2, metadata: 1, succeeded: 2, multi: 1 });
    assert.deepStrictEqual(commitStagedModelResponsesAtomically(multiParams), { artifactsApplied: false });
    assert.deepStrictEqual(countsFor(multiSuccessTask), { recs: 2, snaps: 2, metadata: 1, succeeded: 2, multi: 1 });

    // 真实 provider 调用异常 + 聚合审计失败：每个已建立的 external_call_audit
    // 必须从 SENDING 收尾；聚合事务失败不得留下终态、DP、血缘、routing 或仲裁副作用。
    const modelConfigService = require(path.join(root, 'dist', 'services', 'model-config-service')).modelConfigService;
    const mlBridgeService = require(path.join(root, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;
    const ruleEngineService = require(path.join(root, 'dist', 'services', 'rule-engine-service')).ruleEngineService;
    const graphRepository = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const httpTransport = require(path.join(root, 'dist', 'services', 'outbound', 'http-transport'));
    const licenseService = require(path.join(root, 'dist', 'services', 'license-service')).licenseService;
    const originals = [];
    const replace = (object, key, value) => {
      const previous = object[key];
      originals.push(() => { object[key] = previous; });
      object[key] = value;
    };
    try {
      if (!db.prepare("SELECT 1 FROM prompt_templates WHERE task_type='current_optimization' AND enabled=1 LIMIT 1").get()) {
        db.prepare("INSERT INTO prompt_templates (template_code,template_name,task_type,is_default,active_version_no,enabled) VALUES ('P1_MULTI_TPL','P1 Multi','current_optimization',1,'1',1)").run();
        db.prepare("INSERT INTO prompt_template_versions (template_code,version_no,role_prompt,task_prompt,data_prompt,reasoning_prompt,output_prompt,created_by) VALUES ('P1_MULTI_TPL','1','角色','任务','{{context}}','推理','仅返回JSON','P1 Test')").run();
      }
      graphRepository.addNode({
        displayName: 'P1 Multi Node', nodeType: 'unit', nodeCode: 'P1-MULTI-NODE',
        parentAreaCode: 'P1', parentStageCode: 'P1', processCode: 'P1_PROCESS',
      });
      const providerA = modelConfigService.saveProvider({
        id: 'p1-provider-a', name: 'P1 Provider A', provider_type: 'local', vendor: 'custom',
        endpoint_url: 'http://127.0.0.1:1/v1/chat/completions', model_name: 'p1-a',
        enabled: true, timeout_ms: 1000,
      });
      const providerB = modelConfigService.saveProvider({
        id: 'p1-provider-b', name: 'P1 Provider B', provider_type: 'local', vendor: 'custom',
        endpoint_url: 'http://127.0.0.1:2/v1/chat/completions', model_name: 'p1-b',
        enabled: true, timeout_ms: 1000,
      });
      const providerFaultTask = makeTask('P1-REAL-PROVIDER-FAULT');
      db.prepare("UPDATE analysis_tasks SET process_code='P1_PROCESS' WHERE id=?").run(providerFaultTask);
      replace(licenseService, 'requireFeature', () => {});
      replace(mlBridgeService, 'predict', async () => ({
        prediction_json: JSON.stringify({ predictions: [], confidence_score: 0.9, ood_status: 'in_distribution' }),
        shap_json: '[]', anomaly_flags_json: null, model_version: 'p1-fixture',
      }));
      replace(ruleEngineService, 'checkMLOutput', () => ({ passed: true, violations: [], summary: '通过' }));
      replace(ruleEngineService, 'evaluateGlobalConstraints', () => ({ passed: true, violations: [], summary: '通过' }));
      // 严格分支走真实调用服务与 HTTP 封装，仅在 fetch 边界注入失败响应，绝不联网。
      const requests = [];
      replace(global, 'fetch', async (url, init) => {
        requests.push({ url, redirect: init.redirect });
        return new Response('synthetic denial', { status: 403 });
      });
      await assert.rejects(httpTransport.executeHttpAttempt('http://10.0.0.1', {}, '{}', 1000, undefined, lockedId, true),
        /ROUTING_LOCAL_ONLY/);
      const lockedRun = async (id, providerId) => {
        const runId = makeTask(id);
        db.prepare("UPDATE analysis_tasks SET process_code='P1_PROCESS', forced_routing_policy='local_only' WHERE id=?").run(runId);
        return externalModelCallService.callExternalModel(runId, 'P1 Test', { forceProviderId: providerId });
      };
      const vanished = await lockedRun('P1-03-A-VANISHED', 'provider-not-present');
      assert.match(vanished.error_message || '', /ROUTING_LOCAL_ONLY/);
      assert.strictEqual(requests.length, 0);
      const denied = await lockedRun('P1-03-A-BOUND', providerA.id);
      assert.strictEqual(denied.success, false);
      assert(requests.length > 0, '本机请求未到达合成传输：' + denied.error_message);
      assert(requests.every(x => x.url === providerA.endpoint_url && x.redirect === 'error'));
      console.log('PASS 03-A missing binding fails closed; pinned model reaches simulated fetch with redirects disabled');

      replace(httpTransport, 'executeHttpAttempt', async () => {
        throw new Error('injected real provider exception');
      });
      replace(auditRepository, 'writeAuditLog', params => {
        if (params.action_code === 'MULTI_MODEL_DISPATCH_FAILED') {
          throw new Error('injected aggregate audit failure');
        }
        return originalWriteAudit.call(auditRepository, params);
      });

      const dpBefore = settingsRepository.get('dp_budget_used_today');
      const routingBefore = taskRepository.getTaskById(providerFaultTask).routing_mode;
      let aggregateFailure = null;
      try {
        await externalModelCallService.callMultiModel(
          providerFaultTask, 'P1 Test', [providerA.id, providerB.id],
        );
      } catch (error) {
        aggregateFailure = error;
      }
      assert.match(String(aggregateFailure && aggregateFailure.message), /injected aggregate audit failure/);
      assert.strictEqual(taskRepository.getTaskById(providerFaultTask).task_status, TaskStatus.CALLING_MODEL);
      const externalRows = db.prepare(
        'SELECT call_status,error_message FROM external_call_audits WHERE task_id=? ORDER BY id'
      ).all(providerFaultTask);
      assert.strictEqual(externalRows.length, 2, '两个真实 provider 异常均应建立并收尾调用审计');
      assert(externalRows.every(row => row.call_status === 'failed' && /provider exception/.test(row.error_message || '')),
        `provider 异常后不得遗留 SENDING：${JSON.stringify(externalRows)}`);
      assert.strictEqual(Number(db.prepare(
        'SELECT COUNT(*) AS n FROM task_model_arbitration WHERE task_id=?'
      ).get(providerFaultTask).n), 0);
      assert.strictEqual(Number(db.prepare(
        'SELECT COUNT(*) AS n FROM ai_inference_lineage WHERE task_id=?'
      ).get(providerFaultTask).n), 0);
      assert.strictEqual(taskRepository.getTaskById(providerFaultTask).routing_mode, routingBefore);
      assert.strictEqual(settingsRepository.get('dp_budget_used_today'), dpBefore);
    } finally {
      while (originals.length) originals.pop()();
    }

    // 源码级防回归：响应产物只能登记为延迟动作，并由原子收口函数提交。
    const externalSource = fs.readFileSync(path.join(root, 'src', 'services', 'external-model-call-service.ts'), 'utf8');
    assert(!externalSource.includes('updateTaskStatus('));
    assert(externalSource.includes('responsePersistenceActions.push'));
    assert(externalSource.includes('commitModelResponseAtomically({'));
    assert(externalSource.includes('commitStagedModelResponsesAtomically({'));
    assert(externalSource.includes('persistenceStage,'));

    // 捕获认证 IPC handler，验证审计故障下普通/管理员登录与 capability 均 fail-closed。
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `重复注册 handler: ${channel}`);
      handlers.set(channel, handler);
    };
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'auth')).registerAuthHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };
    const password = 'P1-Audit-Password!';

    // 初始管理员创建会自动建立管理员会话，也必须在审计故障下整事务回滚。
    auditRepository.writeAuditLog = () => { throw new Error('injected initial-admin audit fault'); };
    const initialAdminBlocked = await invoke('auth:createInitialAdmin', {
      username: 'p1-admin', displayName: 'P1 Admin', password,
    });
    assert.strictEqual(initialAdminBlocked.ok, false);
    assert.strictEqual(initialAdminBlocked.errorCode, 'AUDIT_UNAVAILABLE');
    // V6.8 S3-2（S3-b）：v109 起库里恒有一个系统账号（数据引擎），这里数的是真人账号。
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) AS n FROM users WHERE account_kind='human'").get().n), 0);
    assert.strictEqual(context.getCurrentUser(), null);
    auditRepository.writeAuditLog = originalWriteAudit;
    const initialAdmin = await invoke('auth:createInitialAdmin', {
      username: 'p1-admin', displayName: 'P1 Admin', password,
    });
    assert.strictEqual(initialAdmin.ok, true);
    const adminId = Number(initialAdmin.data.id);
    context.setCurrentUser(null);

    const passwordHash = await argon2id({
      password,
      salt: crypto.randomBytes(16),
      parallelism: 1,
      iterations: 3,
      memorySize: 65536,
      hashLength: 32,
      outputType: 'encoded',
    });
    const insertUser = db.prepare(
      'INSERT INTO users (username,display_name,password_hash,role) VALUES (?,?,?,?)'
    );
    const operatorId = Number(insertUser.run('p1-operator', 'P1 Operator', passwordHash, 'operator').lastInsertRowid);

    auditRepository.writeAuditLog = () => { throw new Error('injected auth audit fault'); };
    context.setCurrentUser(null);
    const adminLoginBlocked = await invoke('auth:login', 'p1-admin', password);
    assert.strictEqual(adminLoginBlocked.ok, false);
    assert.strictEqual(adminLoginBlocked.errorCode, 'AUDIT_UNAVAILABLE');
    assert.strictEqual(context.getCurrentUser(), null);
    const operatorLoginBlocked = await invoke('auth:login', 'p1-operator', password);
    assert.strictEqual(operatorLoginBlocked.ok, false);
    assert.strictEqual(operatorLoginBlocked.errorCode, 'AUDIT_UNAVAILABLE');
    assert.strictEqual(context.getCurrentUser(), null);

    context.setCurrentUser({ id: adminId, username: 'p1-admin', display_name: 'P1 Admin', role: 'admin' });
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const originalIssue = capabilityManager.issue;
    let issueCalls = 0;
    capabilityManager.issue = function (...args) {
      issueCalls += 1;
      return originalIssue.apply(capabilityManager, args);
    };
    const capabilityBlocked = await invoke('auth:requestCapability', password, 'graph.reset');
    assert.strictEqual(capabilityBlocked.ok, false);
    assert.strictEqual(capabilityBlocked.errorCode, 'AUDIT_UNAVAILABLE');
    assert.strictEqual(issueCalls, 0);
    const failedCapabilityBlocked = await invoke('auth:requestCapability', 'wrong-password', 'graph.reset');
    assert.strictEqual(failedCapabilityBlocked.ok, false);
    assert.strictEqual(failedCapabilityBlocked.errorCode, 'AUDIT_UNAVAILABLE');
    assert.strictEqual(issueCalls, 0);
    capabilityManager.issue = originalIssue;
    auditRepository.writeAuditLog = originalWriteAudit;

    // 审计恢复后才允许建立会话/签发 token，并留下批准记录。
    context.setCurrentUser(null);
    const adminLogin = await invoke('auth:login', 'p1-admin', password);
    assert.strictEqual(adminLogin.ok, true);
    assert.strictEqual(context.getCurrentUser().id, adminId);
    const capability = await invoke('auth:requestCapability', password, 'graph.reset');
    assert.strictEqual(capability.ok, true);
    assert(capability.data && capability.data.token);
    assert.strictEqual(Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='capability_request_approved' AND action_target_id=?"
    ).get(adminId).n), 1);
    assert.strictEqual(Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='LOGIN_SUCCESS' AND action_target_id IN (?,?)"
    ).get(adminId, operatorId).n), 1);

    // 角色矩阵：operator 对所有账号管理写入口均被拒，且不能借 UI 隐藏绕过。
    context.setCurrentUser({ id: operatorId, username: 'p1-operator', display_name: 'P1 Operator', role: 'operator' });
    const operatorDenied = [
      await invoke('auth:createUser', { username: 'p1-denied-create', displayName: 'Denied', password, role: 'operator' }),
      await invoke('auth:updateUser', adminId, { display_name: 'Denied Update' }),
      await invoke('auth:resetPassword', adminId, 'Denied-Password!'),
      await invoke('auth:setUserActive', adminId, false),
    ];
    assert(operatorDenied.every(result => result.ok === false && result.errorCode === 'UNAUTHORIZED'));
    assert.strictEqual(userRepository.findByUsername('p1-denied-create'), null);
    assert.strictEqual(userRepository.findById(adminId).display_name, 'P1 Admin');

    // admin 成功矩阵：每个业务写都必须同时产生对应正式审计。
    context.setCurrentUser({ id: adminId, username: 'p1-admin', display_name: 'P1 Admin', role: 'admin' });
    const managedCreate = await invoke('auth:createUser', {
      username: 'p1-managed', displayName: 'P1 Managed', password, role: 'operator',
    });
    assert.strictEqual(managedCreate.ok, true);
    const managedId = Number(managedCreate.data.id);
    const managedUpdate = await invoke('auth:updateUser', managedId, { display_name: 'P1 Managed Updated' });
    assert.strictEqual(managedUpdate.ok, true);
    const managedResetPassword = 'P1-Managed-Reset!';
    assert.strictEqual((await invoke('auth:resetPassword', managedId, managedResetPassword)).ok, true);
    assert.strictEqual(await argon2Verify({
      password: managedResetPassword,
      hash: userRepository.findById(managedId).password_hash,
    }), true);
    assert.strictEqual((await invoke('auth:setUserActive', managedId, false)).ok, true);
    assert.strictEqual(userRepository.findById(managedId).is_active, 0);
    assert.strictEqual((await invoke('auth:setUserActive', managedId, true)).ok, true);
    const changedAdminPassword = 'P1-Admin-Changed!';
    assert.strictEqual((await invoke('auth:changeOwnPassword', password, changedAdminPassword)).ok, true);
    assert.strictEqual(await argon2Verify({
      password: changedAdminPassword,
      hash: userRepository.findById(adminId).password_hash,
    }), true);
    for (const action of [
      'USER_CREATED', 'USER_UPDATED', 'USER_PASSWORD_RESET',
      'USER_DEACTIVATED', 'USER_ACTIVATED', 'OWN_PASSWORD_CHANGED',
    ]) {
      assert(Number(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE action_code=?').get(action).n) >= 1,
        `成功业务写必须产生审计 ${action}`);
    }

    // affected rows：不存在目标必须稳定 NOT_FOUND，不能返回伪成功，也不能写审计。
    const missingId = 987654321;
    const auditCountBeforeMissing = Number(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n);
    assert.strictEqual((await invoke('auth:updateUser', missingId, { display_name: 'Ghost' })).errorCode, 'NOT_FOUND');
    assert.strictEqual((await invoke('auth:resetPassword', missingId, 'Ghost-Password1!')).errorCode, 'NOT_FOUND');
    assert.strictEqual((await invoke('auth:setUserActive', missingId, false)).errorCode, 'NOT_FOUND');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n), auditCountBeforeMissing);

    // 审计故障矩阵：五类账号业务写必须全部回滚，并返回稳定 AUDIT_UNAVAILABLE。
    const beforeManaged = userRepository.findById(managedId);
    const beforeAdminHash = userRepository.findById(adminId).password_hash;
    auditRepository.writeAuditLog = () => { throw new Error('injected account mutation audit fault'); };
    const createAuditFault = await invoke('auth:createUser', {
      username: 'p1-create-rollback', displayName: 'Rollback', password, role: 'operator',
    });
    const updateAuditFault = await invoke('auth:updateUser', managedId, { display_name: 'Must Roll Back' });
    const resetAuditFault = await invoke('auth:resetPassword', managedId, 'Must-Rollback-Password1!');
    const activeAuditFault = await invoke('auth:setUserActive', managedId, false);
    const ownPasswordAuditFault = await invoke(
      'auth:changeOwnPassword', changedAdminPassword, 'Must-Rollback-Admin-Password1!',
    );
    for (const result of [
      createAuditFault, updateAuditFault, resetAuditFault, activeAuditFault, ownPasswordAuditFault,
    ]) {
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.errorCode, 'AUDIT_UNAVAILABLE');
    }
    auditRepository.writeAuditLog = originalWriteAudit;
    assert.strictEqual(userRepository.findByUsername('p1-create-rollback'), null);
    const afterManaged = userRepository.findById(managedId);
    assert.strictEqual(afterManaged.display_name, beforeManaged.display_name);
    assert.strictEqual(afterManaged.password_hash, beforeManaged.password_hash);
    assert.strictEqual(afterManaged.is_active, beforeManaged.is_active);
    assert.strictEqual(userRepository.findById(adminId).password_hash, beforeAdminHash);

    // W5-2 S02：注册真实录入 handler，在独立测试库验证合法编辑与父任务绑定。
    require(path.join(root, 'dist', 'main', 'ipc', 'process')).registerProcessHandlers(ctx);
    const subTask = makeTask('P1-S02-OWN', TaskStatus.DRAFT);
    const nextTask = makeTask('P1-S02-NEXT', TaskStatus.DRAFT);
    const assignTask = db.prepare('UPDATE analysis_tasks SET creator_user_id=?, executor_user_id=? WHERE id=?');
    assignTask.run(operatorId, null, subTask);
    assignTask.run(operatorId, null, nextTask);
    const operator = { id: operatorId, username: 'p1-operator', display_name: 'P1 Operator', role: 'operator' };
    context.setCurrentUser(operator);
    const raw = await invoke('process:saveRawMaterial', subTask, {
      material_type_code: 'p1-s02-material', material_type_name: 'Synthetic material',
    });
    const metric = { field_code: 'p1-s02-field', field_name: 'Synthetic field', unit: 'kg', value_number: 4 };
    assert.strictEqual(await invoke('process:saveRawMaterialMetrics', subTask, raw.id, [metric]), true);
    const rawMetrics = () => processRepository.getTaskRawMaterialMetrics(subTask);
    const before = rawMetrics();
    assert.strictEqual(before.length, 1);
    assert.strictEqual(before[0].task_raw_material_id, raw.id);
    assert.strictEqual(before[0].value_number, 4);
    assert.strictEqual(await invoke('process:updateRawMaterialMetricValue', before[0].id, { value_number: 5 }), true);
    assert.strictEqual(rawMetrics()[0].value_number, 5);
    assert.strictEqual(rawMetrics()[0].unit, 'kg');
    const persisted = rawMetrics();
    assert.strictEqual(await invoke('process:saveRawMaterialMetrics', subTask, raw.id, []), true);

    const invalid = { errorCode: 'INVALID_PARAM' };
    for (const id of [String(raw.id), '', 0, -1, 0.1, null, NaN, true, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(invoke('process:deleteRawMaterial', id), invalid);
      await assert.rejects(invoke('process:updateRawMaterialMetricValue', id, { value_number: 99 }), invalid);
      await assert.rejects(invoke('process:saveRawMaterialMetrics', subTask, id, [metric]), invalid);
      await assert.rejects(invoke('process:clearTaskSection', id, 'raw'), invalid);
    }
    await assert.rejects(invoke('process:deleteRawMaterial', Number.MAX_SAFE_INTEGER), { errorCode: 'ENTITY_NOT_FOUND' });
    assert.deepStrictEqual(rawMetrics(), persisted);
    await assert.rejects(invoke('process:saveRawMaterialMetrics', nextTask, raw.id, [metric]), { errorCode: 'ENTITY_NOT_FOUND' });
    assert.deepStrictEqual(processRepository.getTaskRawMaterialMetrics(nextTask), []);
    assert.deepStrictEqual(rawMetrics(), persisted);

    // 没有现行归属则拒绝；合法分派保留通常业务权限，不是收紧为仅创建人。
    assignTask.run(adminId, null, subTask);
    await assert.rejects(invoke('process:deleteRawMaterial', raw.id), { errorCode: 'ENTITY_ACCESS_DENIED' });
    await assert.rejects(invoke('process:clearTaskSection', subTask, 'raw'), { errorCode: 'ENTITY_ACCESS_DENIED' });
    await assert.rejects(invoke('process:updateRawMaterialMetricValue', before[0].id, { value_number: 6 }),
      { errorCode: 'ENTITY_ACCESS_DENIED' });
    assert.deepStrictEqual(rawMetrics(), persisted);
    assignTask.run(adminId, operator.id, subTask);
    assert.strictEqual(await invoke('process:updateRawMaterialMetricValue', before[0].id, { value_number: 6 }), true);
    assert.strictEqual(rawMetrics()[0].value_number, 6);
    const historical = rawMetrics();
    db.prepare('UPDATE analysis_tasks SET is_archived=1 WHERE id=?').run(subTask);
    await assert.rejects(invoke('process:deleteRawMaterialMetricValue', before[0].id), { errorCode: 'TASK_INPUTS_FROZEN' });
    assert.deepStrictEqual(rawMetrics(), historical);

    const nextRaw = await invoke('process:saveRawMaterial', nextTask, {
      material_type_code: 'p1-s02-open', material_type_name: 'Synthetic editable material',
    });
    assert.strictEqual(await invoke('process:saveRawMaterialMetrics', nextTask, nextRaw.id, [metric]), true);
    assert.strictEqual(await invoke('process:deleteRawMaterial', nextRaw.id), true);
    assert.deepStrictEqual(processRepository.getTaskRawMaterials(nextTask), []);
    assert.deepStrictEqual(processRepository.getTaskRawMaterialMetrics(nextTask), []);
    assert.deepStrictEqual(rawMetrics(), historical);
    console.log('PASS S02 task sub-records: strict ids, truthful parent, owner/assignee and frozen history');
    console.log('P1 state/auth audit regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
