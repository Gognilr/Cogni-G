'use strict';

/*
 * V6.3 S6 · TC63-OUTBOUND-GATE：外发人工审批闸——服务/IPC 级动态反例。
 *
 * 背景（复核 §4.3 / docs/V6.3/list.md S6）：external-model-call-service.ts 此前在每次云端
 * 调用中自建审批、立即自批准、立即消费；理由硬编码 'Stage1 automatic pre-approval'，
 * escalation_reason 硬编码 'manual_override'；require_outbound_approval 从未被读取；
 * 整段包在吞异常 catch{} 里，审批写失败仍照发；outbound.getPending/approve/reject/listAudits
 * 四个 IPC 的 renderer 消费为 0。
 *
 * 本测试不满足于文本 grep——按 list.md 的要求，负向用例从真实 IPC（model:callExternalModel /
 * outbound:approve / outbound:reject）发起，驱动完整 ML→规则→路由→出站审批→HTTP 管线，
 * 用 mock 的 HTTP 传输层计数验证"批准前绝不外发"。仅审批状态机内部不变量（过期复用、
 * 重复消费）在 repository 层直接验证——这是 IPC 层委托的同一份状态机，服务层的轮询/消费
 * 逻辑复用它，不构成平行真相。
 *
 * 运行：npx electron --no-sandbox test/v63-s6-outbound-gate.js
 * 前置：npm run build（dist/ 必须是本次修改后的最新编译产物）。
 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function waitUntil(predicate, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let ok = false;
    try { ok = !!predicate(); } catch (_) { ok = false; }
    if (ok) return true;
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs || 50);
  }
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v63-s6-outbound-'));
  const originalHandle = ipcMain.handle;
  let database;
  let context;
  const originals = [];
  const replace = (obj, key, value) => {
    const old = obj[key];
    originals.push(() => { obj[key] = old; });
    obj[key] = value;
  };

  try {
    // ── 静态特征（快而便宜，先行拦截字面回归）─────────────────────────────
    const serviceSrc = fs.readFileSync(path.join(root, 'src', 'services', 'external-model-call-service.ts'), 'utf8');
    assert.ok(!serviceSrc.includes('Stage1 automatic pre-approval'), 'S6_STATIC_AUTO_APPROVAL_TEXT：硬编码自动预批准文案仍在');
    assert.ok(!/escalation_reason:\s*'manual_override'/.test(serviceSrc), 'S6_STATIC_ESCALATION_HARDCODED：escalation_reason 仍硬编码为 manual_override');
    assert.ok(!serviceSrc.includes('T3 写入失败不阻断主流程'), 'S6_STATIC_FAIL_OPEN_COMMENT：审批写失败不阻断的注释仍在');
    assert.ok(serviceSrc.includes('_requireOutboundApproval'), 'S6_STATIC_POLICY_NOT_WIRED：外发调用链未见 require_outbound_approval 变量接线');

    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's6.db'));
    const db = database.getDatabase();

    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const taskRepo = require(path.join(root, 'dist', 'repositories', 'task-repository')).taskRepository;
    const promptRepo = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository')).promptTemplateRepository;
    const graphRepo = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const recRepo = require(path.join(root, 'dist', 'repositories', 'recommendation-repository')).recommendationRepository;
    const modelConfig = require(path.join(root, 'dist', 'services', 'model-config-service')).modelConfigService;
    const routingRepo = require(path.join(root, 'dist', 'repositories', 'routing-policy-repository')).routingPolicyRepository;
    const outboundRepo = require(path.join(root, 'dist', 'repositories', 'outbound-security-repository')).outboundSecurityRepository;
    const ml = require(path.join(root, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;
    const modelRegistry = require(path.join(root, 'dist', 'services', 'model-registry-service')).modelRegistryService;
    const modelQualification = require(path.join(root, 'dist', 'services', 'model-qualification-service')).modelQualificationService;
    const rules = require(path.join(root, 'dist', 'services', 'rule-engine-service')).ruleEngineService;
    const pipeline = require(path.join(root, 'dist', 'services', 'desensitization-pipeline')).desensitizationPipeline;
    const adapter = require(path.join(root, 'dist', 'services', 'v2-protocol-adapter')).v2ProtocolAdapter;
    const transport = require(path.join(root, 'dist', 'services', 'outbound', 'http-transport'));
    const llmGateway = require(path.join(root, 'dist', 'services', 'llm-gateway'));
    const auditRepo = require(path.join(root, 'dist', 'repositories', 'audit-repository')).auditRepository;

    // ── 固件：启用模板 / 图谱节点 / 云端 provider / 路由策略 / 两个真实用户 ──────
    if (!promptRepo.getActiveTemplate('target_achievement')) {
      db.prepare("INSERT INTO prompt_templates (template_code, template_name, task_type, model_type, is_default, active_version_no, enabled) VALUES ('S6_TPL','S6测试模板','target_achievement',NULL,1,'1',1)").run();
      db.prepare("INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt, reasoning_prompt, output_prompt, created_by) VALUES ('S6_TPL','1','角色','任务','{{context}}','推理','仅返回 JSON','test')").run();
    }
    graphRepo.addNode({ displayName: 'S6节点', nodeType: 'unit', nodeCode: 'S6-N1', parentAreaCode: '测试区', parentStageCode: '测试段', processCode: 'S6_PROCESS' });

    const cloudProvider = modelConfig.saveProvider({
      id: 's6-cloud', name: 'S6 Cloud', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', model_name: 'stub', enabled: true, timeout_ms: 1000,
      cost_per_kilo_token: 0.01,
    });
    routingRepo.setConfig({ policy: 'cloud_only', cloud_provider_id: cloudProvider.id, require_outbound_approval: true }, 'S6 Test Setup');

    const initiatorId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('s6-initiator','S6 Initiator','x','operator')").run().lastInsertRowid);
    const approverId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('s6-approver','S6 Approver','x','admin')").run().lastInsertRowid);

    const createTask = (name) => {
      const task = taskRepo.createTask({
        task_name: name, task_type: 'target_achievement', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: 'S6 Initiator', creator_user_id: initiatorId, target_summary: 'S6 outbound gate',
      });
      db.prepare("UPDATE analysis_tasks SET process_code='S6_PROCESS', outbound_permission=1, task_status='ready_for_review' WHERE id=?").run(task.id);
      return task.id;
    };
    const asInitiator = () => context.setCurrentUser({ id: initiatorId, username: 's6-initiator', display_name: 'S6 Initiator', role: 'operator' });
    const asApprover = () => context.setCurrentUser({ id: approverId, username: 's6-approver', display_name: 'S6 Approver', role: 'admin' });

    // ── ML/规则/响应打桩：完整跑到出站审批门，不在 HTTP 层之前提前失败 ─────────
    let networkCalls = 0;
    let recommendationWrites = 0;
    replace(modelRegistry, 'list', processCode => processCode === 'S6_PROCESS'
      ? [{ id: 6001, process_code: 'S6_PROCESS', status: 'active' }]
      : []);
    replace(modelQualification, 'latest', modelId => modelId === 6001
      ? { id: 's6-qualified', model_registry_id: modelId, qualification_status: 'QUALIFIED', evidence_complete: true }
      : null);
    replace(ml, 'predict', async () => ({
      prediction_json: JSON.stringify({ predictions: [], confidence_score: 0.9, ood_status: 'in_distribution' }),
      shap_json: '[]', anomaly_flags_json: null, model_version: 's6-test',
    }));
    replace(rules, 'checkMLOutput', () => ({ passed: true, violations: [], summary: '通过' }));
    replace(rules, 'evaluateGlobalConstraints', () => ({ passed: true, violations: [], summary: '通过', determinate: true }));
    replace(rules, 'checkRestoredRecommendations', () => ({ passed: true, violations: [], summary: '通过' }));
    replace(pipeline, 'restore', (taskId, payload) => ({
      restored_json: payload,
      rule_check: rules.checkRestoredRecommendations(taskId, payload),
    }));
    replace(llmGateway, 'buildStructuredPrompt', () => ({ graphMode: false, systemPrompt: '', userPrompt: '' }));
    replace(adapter, 'parseResponsePayload', () => ({
      schema_version: 'v2', request_id: 's6-response', result_summary: 'ok', recommendations: [{}],
      predicted_results: [], risk_analysis: { overall_risk_level: 'low', risk_items: [] },
      explanations: { key_factors: [], sensitivity_analysis: '', model_reasoning_summary: '' },
    }));
    replace(adapter, 'parseRecommendations', () => [{
      task_id: 0, recommendation_code: `S6-${Date.now()}-${Math.random().toString(36).slice(2)}`, recommendation_type: 'process_adjustment',
      goal_type: 'target_achievement', goal_text: 'test', action_target_type: 'process_metric',
      action_target_code: 's6_field', action_target_name: 'S6 Field', action_direction: 'increase',
      suggested_range_min: 1, suggested_range_max: 2, unit: 'u', constraint_notes_json: '[]',
      risk_notes_json: '[]', evidence_rules_json: '[]', evidence_experiences_json: '[]',
      evidence_cases_json: '[]', model_reasoning_summary: 'test', priority_level: 'medium',
      risk_level: 'low', confidence_level: 'high', expert_decision_status: 'pending',
    }]);
    replace(recRepo, 'saveRecommendations', () => { recommendationWrites++; });
    for (const key of ['bulkUpdateConfidence', 'bulkUpdateConfidenceScore', 'bulkUpdateTrustScore',
      'bulkUpdateVerificationVerdict', 'bulkUpdateShapConsistency', 'bulkUpdateAggregatedConfidence']) {
      replace(recRepo, key, () => {});
    }
    replace(recRepo, 'listRecommendationsByTask', () => []);
    const verifier = require(path.join(root, 'dist', 'services', 'recommendation-verifier')).recommendationVerifier;
    replace(verifier, 'verifyRecommendations', async () => ({ verdict: 'verified', score: 1, details: [] }));
    replace(transport, 'executeHttpAttempt', async () => {
      networkCalls++;
      return { ok: true, httpStatus: 200, responseText: '{}', thrownError: null, isTimeout: false, isRetryable: false };
    });

    // ── 注册真实 IPC handler（与 v57-t3-fault-injection 同一套接线方式）─────────
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    asInitiator();
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'model')).registerModelHandlers(ctx);
    require(path.join(root, 'dist', 'main', 'ipc', 'phase8')).registerPhase8Handlers(ctx);
    ipcMain.handle = originalHandle;

    // C2: this legacy S6 regression is about the separate outbound-security approval state
    // machine. Simulate the authenticated local operator approving the exact C2 request hash
    // so the test can continue to exercise S6's pending/self-approval/reject/consume behavior.
    // C2 has its own renderer and fingerprint regressions for the actual review UI.
    const previewApproval = require(path.join(root, 'dist', 'main', 'outbound-preview-approval'));
    let localPreviewApprovals = 0;
    previewApproval.setOutboundPreviewWindowProvider(() => ({
      isDestroyed: () => false,
      isMinimized: () => false,
      show: () => {},
      focus: () => {},
      webContents: {
        isDestroyed: () => false,
        send: (channel, request) => {
          if (channel !== 'model:outboundPreviewRequired') return;
          localPreviewApprovals++;
          assert.match(request.content_sha256, /^[a-f0-9]{64}$/i, 'C2 preview includes the serialized body fingerprint');
          assert.match(request.request_sha256, /^semantic-sha256:v1:outbound\.request:[a-f0-9]{64}$/i, 'C2 preview includes the versioned full request fingerprint');
          assert.ok(request.destination_url && request.call_stage, 'C2 preview identifies destination and call stage');
          previewApproval.resolveOutboundPreviewApproval(
            request.preview_id,
            request.task_id,
            request.can_send ? request.request_sha256 : null,
          );
        },
      },
    }));

    const fakeEvent = { sender: { id: 1 } };
    const resetCounters = () => { networkCalls = 0; recommendationWrites = 0; localPreviewApprovals = 0; };

    // ═══════════════════════════════════════════════════════════════════════
    // 场景 1：require_outbound_approval=true 时，批准前必须阻塞，不得自动放行；
    //         发起人自批必须被拒绝；伪 actor（renderer 自报姓名）必须被忽略；
    //         escalation_reason 必须诚实反映"策略直连云端"，不得是 manual_override。
    // ═══════════════════════════════════════════════════════════════════════
    resetCounters();
    asInitiator();
    const taskId1 = createTask('S6 human approval happy path');
    const token1 = capabilityManager.issue('model:callExternalModel', initiatorId);
    const callPromise1 = handlers.get('model:callExternalModel')(fakeEvent, taskId1, 'spoofed-initiator-name', token1);

    const got1 = await waitUntil(() => outboundRepo.listPending().some((p) => p.task_id === taskId1), 8000, 50);
    if (!got1) {
      const earlyResult = await Promise.race([
        callPromise1.then(result => ({ state: 'resolved', result }), error => ({ state: 'rejected', error: String(error?.message || error) })),
        sleep(100).then(() => null),
      ]);
      assert.ok(got1, `S6_SETUP_FAILED：等待出站审批单创建超时（管线未能跑到审批门）；early=${JSON.stringify(earlyResult)}`);
    }
    const rec1 = outboundRepo.listPending().find((p) => p.task_id === taskId1);
    assert.strictEqual(rec1.status, 'pending');
    assert.notStrictEqual(rec1.escalation_reason, 'manual_override', 'S6_RED_ESCALATION_REASON_HARDCODED：escalation_reason 仍硬编码为人工强制升级');
    assert.strictEqual(rec1.escalation_reason, 'policy_direct_cloud', 'cloud_only 策略直连云端，未发生真实升级，escalation_reason 应诚实标注');

    // 红色特征：批准前必须仍是 pending，且尚未发出任何网络请求。
    await sleep(250);
    assert.strictEqual(outboundRepo.getApproval(rec1.approval_uuid).status, 'pending', 'S6_RED_AUTO_APPROVED：require_outbound_approval=true 时仍被自动批准');
    assert.strictEqual(networkCalls, 0, 'S6_RED_SENT_BEFORE_APPROVAL：人工批准前已经外发');

    // 发起人自批：必须被拒绝，状态保持 pending。
    const selfApprove = handlers.get('outbound:approve')(fakeEvent, rec1.approval_uuid, 'irrelevant-renderer-name', 'self approve');
    assert.strictEqual(selfApprove.ok, false, 'S6_RED_SELF_APPROVAL：发起人自批未被拒绝');
    assert.strictEqual(outboundRepo.getApproval(rec1.approval_uuid).status, 'pending');

    // 真正的审批人（非发起人）批准；renderer 传入的 operator 字符串必须被忽略（伪 actor）。
    asApprover();
    const approveResult1 = handlers.get('outbound:approve')(fakeEvent, rec1.approval_uuid, 'totally-fake-name-from-renderer', 'approved by real approver');
    assert.strictEqual(approveResult1.ok, true, JSON.stringify(approveResult1));

    const result1 = await callPromise1;
    assert.strictEqual(result1.success, true, result1.error_message);
    assert.strictEqual(networkCalls, 1, '批准后应且仅应发生一次外发');
    assert.strictEqual(localPreviewApprovals, 1, 'S6 批准后还必须通过一次精确指纹绑定的 C2 本机预览');
    assert.strictEqual(recommendationWrites, 1);
    const rec1Final = outboundRepo.getApproval(rec1.approval_uuid);
    assert.strictEqual(rec1Final.status, 'sent');
    assert.strictEqual(rec1Final.operator_name, 'S6 Approver', 'S6_RED_FAKE_ACTOR：审批 actor 必须来自主进程会话，不采信 renderer 自报的姓名');

    // 重复消费同一 approval（通过 IPC 再批一次，此时状态已是 sent，非 pending）。
    const reApprove1 = handlers.get('outbound:approve')(fakeEvent, rec1.approval_uuid, 'x', 'again');
    assert.strictEqual(reApprove1.ok, false, 'S6_RED_DOUBLE_APPROVE：已消费的审批单仍可再次批准');

    // ═══════════════════════════════════════════════════════════════════════
    // 场景 2：拒绝后必须终止外发，不得继续发送。
    // ═══════════════════════════════════════════════════════════════════════
    resetCounters();
    asInitiator();
    const taskId2 = createTask('S6 rejection path');
    const token2 = capabilityManager.issue('model:callExternalModel', initiatorId);
    const callPromise2 = handlers.get('model:callExternalModel')(fakeEvent, taskId2, 'x', token2);
    const got2 = await waitUntil(() => outboundRepo.listPending().some((p) => p.task_id === taskId2), 8000, 50);
    assert.ok(got2, 'S6_SETUP_FAILED：场景2 等待审批单创建超时');
    const rec2 = outboundRepo.listPending().find((p) => p.task_id === taskId2);

    asApprover();
    const rejectResult2 = handlers.get('outbound:reject')(fakeEvent, rec2.approval_uuid, 'x', 'not authorized to send');
    assert.strictEqual(rejectResult2.ok, true, JSON.stringify(rejectResult2));

    const result2 = await callPromise2;
    assert.strictEqual(result2.success, false);
    assert.strictEqual(result2.call_status, 'cancelled');
    assert.strictEqual(networkCalls, 0, 'S6_RED_SENT_AFTER_REJECTION：拒绝后仍然外发');
    assert.strictEqual(localPreviewApprovals, 0, 'S6 外发审批被拒绝后不应进入 C2 发送预览');
    assert.strictEqual(recommendationWrites, 0);
    assert.strictEqual(outboundRepo.getApproval(rec2.approval_uuid).status, 'rejected');

    // ═══════════════════════════════════════════════════════════════════════
    // 场景 3：require_outbound_approval=false 时的显式策略自动放行——诚实标注，
    //         actor 不得冒充人工也不得复用发起人身份，escalation_reason 不得硬编码。
    // ═══════════════════════════════════════════════════════════════════════
    resetCounters();
    routingRepo.setConfig({ require_outbound_approval: false }, 'S6 test');
    asInitiator();
    const taskId3 = createTask('S6 auto policy success');
    const token3 = capabilityManager.issue('model:callExternalModel', initiatorId);
    const result3 = await handlers.get('model:callExternalModel')(fakeEvent, taskId3, 'x', token3);
    assert.strictEqual(result3.success, true, result3.error_message);
    assert.strictEqual(networkCalls, 1);
    assert.strictEqual(localPreviewApprovals, 1, '显式自动外发策略仍不能绕过 C2 本机预览确认');
    const rec3 = outboundRepo.listByTask(taskId3)[0];
    assert.strictEqual(rec3.status, 'sent');
    assert.strictEqual(rec3.operator_name, 'system:auto-policy', 'S6_RED_AUTO_APPROVAL_IMPERSONATES_HUMAN：自动放行不得冒充人工审批人');
    assert.notStrictEqual(rec3.operator_name, 'S6 Initiator', '自动放行不得复用发起人身份充当"审批人"');
    assert.strictEqual(rec3.escalation_reason, 'policy_direct_cloud');

    // ═══════════════════════════════════════════════════════════════════════
    // 场景 4：审批记录写入失败必须 fail-closed（不得吞异常继续外发）——
    //         在自动策略路径（require_outbound_approval=false）注入 consumeApproval 故障。
    // ═══════════════════════════════════════════════════════════════════════
    resetCounters();
    const taskId4 = createTask('S6 auto-policy consume write failure');
    const token4 = capabilityManager.issue('model:callExternalModel', initiatorId);
    const origConsume = outboundRepo.consumeApproval;
    outboundRepo.consumeApproval = () => { throw new Error('S6 injected consume failure'); };
    let result4;
    try {
      result4 = await handlers.get('model:callExternalModel')(fakeEvent, taskId4, 'x', token4);
    } finally {
      outboundRepo.consumeApproval = origConsume;
    }
    assert.strictEqual(result4.success, false);
    assert.strictEqual(networkCalls, 0, 'S6_RED_FAIL_OPEN_ON_WRITE_FAILURE：审批落账写入失败仍然外发');
    assert.strictEqual(recommendationWrites, 0);

    // ═══════════════════════════════════════════════════════════════════════
    // 场景 5：消费审批与审计落账必须原子——人工批准后，审计写入故障必须回滚
    //         整个"消费"事务（状态不得落地为 sent），且不得外发。
    // ═══════════════════════════════════════════════════════════════════════
    resetCounters();
    routingRepo.setConfig({ require_outbound_approval: true }, 'S6 test');
    asInitiator();
    const taskId5 = createTask('S6 audit fault injection');
    const token5 = capabilityManager.issue('model:callExternalModel', initiatorId);
    const callPromise5 = handlers.get('model:callExternalModel')(fakeEvent, taskId5, 'x', token5);
    const got5 = await waitUntil(() => outboundRepo.listPending().some((p) => p.task_id === taskId5), 8000, 50);
    assert.ok(got5, 'S6_SETUP_FAILED：场景5 等待审批单创建超时');
    const rec5 = outboundRepo.listPending().find((p) => p.task_id === taskId5);

    asApprover();
    const approveResult5 = handlers.get('outbound:approve')(fakeEvent, rec5.approval_uuid, 'x', 'ok');
    assert.strictEqual(approveResult5.ok, true);
    // 紧随批准之后、下一次轮询检测到 approved 状态并进入消费事务之前，同步注入审计故障。
    const origWriteAudit = auditRepo.writeAuditLog;
    auditRepo.writeAuditLog = (entry) => {
      if (entry && entry.action_code === 'OUTBOUND_APPROVAL_CONSUMED') throw new Error('S6 injected audit failure');
      return origWriteAudit(entry);
    };
    let result5;
    try {
      result5 = await callPromise5;
    } finally {
      auditRepo.writeAuditLog = origWriteAudit;
    }
    assert.strictEqual(result5.success, false);
    assert.strictEqual(networkCalls, 0, 'S6_RED_SENT_DESPITE_AUDIT_FAILURE：审计写入失败仍然外发');
    const rec5Final = outboundRepo.getApproval(rec5.approval_uuid);
    assert.strictEqual(rec5Final.status, 'approved', 'S6_RED_NOT_ATOMIC：消费+审计事务未在审计失败时整体回滚（状态不应变为 sent）');

    // ═══════════════════════════════════════════════════════════════════════
    // 场景 6（repository 层状态机不变量，被服务/IPC 两条路径共同依赖，非平行真相）：
    //   过期审批不得被复用；同一 approval 不得被重复消费。
    // ═══════════════════════════════════════════════════════════════════════
    const expiredApproval = outboundRepo.createApproval({
      task_id: createTask('S6 expired approval fixture'),
      target_provider_id: cloudProvider.id,
      desensitization_applied: true,
      field_summary: { total: 0, a: 0, b: 0, c_blocked: 0, map: [] },
      payload_hash: 'sha256:s6-expired-fixture',
      escalation_reason: 'policy_direct_cloud',
      escalation_detail: { requested_by: 'nobody' },
      expires_minutes: 30,
    });
    // 直接把过期时间改到过去，避免依赖 SQLite datetime() 负数修饰符的边界解析行为。
    db.prepare("UPDATE outbound_security_audits SET expires_at = datetime('now', '-10 minutes') WHERE approval_uuid = ?").run(expiredApproval.approval_uuid);
    const approveExpired = outboundRepo.approve(expiredApproval.approval_uuid, 'someone', 'x');
    assert.strictEqual(approveExpired.ok, false, 'S6_RED_EXPIRED_REUSE：已过期的审批单仍可被批准');
    assert.strictEqual(outboundRepo.getApproval(expiredApproval.approval_uuid).status, 'expired');
    const consumeExpired = outboundRepo.consumeApproval(expiredApproval.approval_uuid);
    assert.strictEqual(consumeExpired.allowed, false, 'S6_RED_EXPIRED_CONSUME：已过期的审批单仍可被消费外发');

    const dupApproval = outboundRepo.createApproval({
      task_id: createTask('S6 duplicate consume fixture'),
      target_provider_id: cloudProvider.id,
      desensitization_applied: true,
      field_summary: { total: 0, a: 0, b: 0, c_blocked: 0, map: [] },
      payload_hash: 'sha256:s6-dup-fixture',
      escalation_reason: 'policy_direct_cloud',
      escalation_detail: { requested_by: 'nobody' },
      expires_minutes: 30,
    });
    const approveDup = outboundRepo.approve(dupApproval.approval_uuid, 'approver-x', 'ok');
    assert.strictEqual(approveDup.ok, true);
    const consumeDup1 = outboundRepo.consumeApproval(dupApproval.approval_uuid);
    assert.strictEqual(consumeDup1.allowed, true);
    const consumeDup2 = outboundRepo.consumeApproval(dupApproval.approval_uuid);
    assert.strictEqual(consumeDup2.allowed, false, 'S6_RED_DUPLICATE_CONSUME：同一 approval 被重复消费，可能导致重复外发');

    console.log('V6.3 S6 outbound approval gate — dynamic red/green regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    while (originals.length) { try { originals.pop()(); } catch (_) {} }
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).then(() => app.quit()).catch((error) => {
  console.error(error);
  // ⚠ 必须用 app.exit(1)：app.quit() 会吞掉 process.exitCode，断言失败也会以 exit 0 收场。
  app.exit(1);
});
