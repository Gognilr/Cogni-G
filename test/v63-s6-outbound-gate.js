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
 * V6.8 R12（2026-09-26 负责人裁定）：单机产品撤除第二审批人（require_outbound_approval 闸与
 * outbound:approve/reject/getPending/listPending/listAudits 通道），外发唯一人工确认是 C2 逐请求完整预览。
 * 本门现锁定：不等待任何审批、C2 预览恰好一次、预览被拒零外发、台账写失败 fail-closed、台账与审计原子、
 * 通道已退役；以及仓库层审批状态机不变量（过期不复用、不重复消费）。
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
    assert.ok(!serviceSrc.includes('_requireOutboundApproval'), 'S6_STATIC_SECOND_APPROVER_GATE_ALIVE：外发调用链仍读取 require_outbound_approval（R12 已撤除第二审批人）');
    assert.ok(serviceSrc.includes("_approvalMode = 'operator_preview'"), 'S6_STATIC_APPROVAL_MODE_MISSING：外发台账未标注 operator_preview');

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
      endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 1000,
      cost_per_kilo_token: 0.01,
    });
    routingRepo.setConfig({ policy: 'cloud_only', cloud_provider_id: cloudProvider.id, require_outbound_approval: true }, 'S6 Test Setup');

    const initiatorId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('s6-initiator','S6 Initiator','x','operator')").run().lastInsertRowid);

    const createTask = (name) => {
      const task = taskRepo.createTask({
        task_name: name, task_type: 'target_achievement', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: 'S6 Initiator', creator_user_id: initiatorId, target_summary: 'S6 outbound gate',
      });
      db.prepare("UPDATE analysis_tasks SET process_code='S6_PROCESS', outbound_permission=1, task_status='ready_for_review' WHERE id=?").run(task.id);
      return task.id;
    };
    const asInitiator = () => context.setCurrentUser({ id: initiatorId, username: 's6-initiator', display_name: 'S6 Initiator', role: 'operator' });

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
    let rejectLocalPreview = false;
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
            request.can_send && !rejectLocalPreview ? request.request_sha256 : null,
          );
        },
      },
    }));

    const fakeEvent = { sender: { id: 1 } };
    const resetCounters = () => { networkCalls = 0; recommendationWrites = 0; localPreviewApprovals = 0; };

    // ═══════════════════════════════════════════════════════════════════════
    // V6.8 R12（负责人裁定 2026-09-26）：单机产品不设第二审批人。原 S6 双人审批闸
    // （require_outbound_approval：审批人≠发起人，静默轮询 60 分钟）在单人装机永远批不了，
    // 已撤除；外发唯一人工确认是发送前 C2 逐请求完整预览。以下场景锁定新行为：
    //   A 即使库里 require_outbound_approval 仍为 1，也不等待任何审批，但 C2 预览必须恰好一次；
    //   B 操作者在 C2 预览里拒绝 → 零外发、零建议写入；
    //   C 台账写入失败仍 fail-closed；D 台账消费与审计原子；E 第二审批人 IPC 通道已退役。
    // ═══════════════════════════════════════════════════════════════════════
    resetCounters();
    routingRepo.setConfig({ require_outbound_approval: true }, 'S6 test: legacy flag left on');
    asInitiator();
    const taskIdA = createTask('R12 no second approver, preview confirmed');
    const tokenA = capabilityManager.issue('model:callExternalModel', initiatorId);
    const resultA = await Promise.race([
      handlers.get('model:callExternalModel')(fakeEvent, taskIdA, 'spoofed-initiator-name', tokenA),
      sleep(8000).then(() => ({ success: false, error_message: 'S6_RED_WAITS_FOR_SECOND_APPROVER：仍在等待第二审批人' })),
    ]);
    assert.strictEqual(resultA.success, true, resultA.error_message);
    assert.strictEqual(networkCalls, 1, '确认后应且仅应外发一次');
    assert.strictEqual(localPreviewApprovals, 1, 'S6_RED_PREVIEW_SKIPPED：外发前必须恰好经过一次 C2 逐请求完整预览');
    assert.strictEqual(recommendationWrites, 1);
    const recA = outboundRepo.listByTask(taskIdA)[0];
    assert.strictEqual(recA.status, 'sent');
    assert.strictEqual(recA.operator_name, 'system:auto-policy', 'S6_RED_AUTO_APPROVAL_IMPERSONATES_HUMAN：台账批准人不得冒充人工');
    assert.notStrictEqual(recA.operator_name, 'S6 Initiator', '台账批准人不得复用发起人身份');
    assert.notStrictEqual(recA.escalation_reason, 'manual_override', 'S6_RED_ESCALATION_REASON_HARDCODED');
    assert.strictEqual(recA.escalation_reason, 'policy_direct_cloud', 'cloud_only 策略直连云端，escalation_reason 应诚实标注');
    assert.strictEqual(JSON.parse(recA.escalation_detail_json).approval_mode, 'operator_preview');
    const consumedA = db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='OUTBOUND_APPROVAL_CONSUMED'
      AND action_target_id=? ORDER BY id DESC LIMIT 1`).get(taskIdA);
    assert.ok(consumedA, '台账消费必须写 OUTBOUND_APPROVAL_CONSUMED');
    assert.strictEqual(JSON.parse(consumedA.detail_json).approval_mode, 'operator_preview');

    // B：C2 预览被拒 → 零外发。
    resetCounters();
    rejectLocalPreview = true;
    let resultB;
    let taskIdB;
    try {
      taskIdB = createTask('R12 operator rejects preview');
      const tokenB = capabilityManager.issue('model:callExternalModel', initiatorId);
      resultB = await handlers.get('model:callExternalModel')(fakeEvent, taskIdB, 'x', tokenB);
    } finally {
      rejectLocalPreview = false;
    }
    assert.strictEqual(resultB.success, false);
    assert.strictEqual(localPreviewApprovals, 1, '拒绝路径同样先展示了 C2 预览');
    assert.strictEqual(networkCalls, 0, 'S6_RED_SENT_AFTER_PREVIEW_REJECT：预览被拒仍然外发');
    assert.strictEqual(outboundRepo.listByTask(taskIdB)[0].status, 'consumed', 'S6_RED_LEDGER_CLAIMS_SENT：预览被拒、零 HTTP，台账不得记为已发送（Z1 ⑬）');
    assert.strictEqual(recommendationWrites, 0);

    // C：台账消费写入失败必须 fail-closed（不得吞异常继续外发）。
    resetCounters();
    const taskIdC = createTask('R12 ledger consume write failure');
    const tokenC = capabilityManager.issue('model:callExternalModel', initiatorId);
    const origConsume = outboundRepo.consumeApproval;
    outboundRepo.consumeApproval = () => { throw new Error('S6 injected consume failure'); };
    let resultC;
    try {
      resultC = await handlers.get('model:callExternalModel')(fakeEvent, taskIdC, 'x', tokenC);
    } finally {
      outboundRepo.consumeApproval = origConsume;
    }
    assert.strictEqual(resultC.success, false);
    assert.strictEqual(networkCalls, 0, 'S6_RED_FAIL_OPEN_ON_WRITE_FAILURE：台账写入失败仍然外发');
    assert.strictEqual(recommendationWrites, 0);

    // D：台账「批准+消费」与审计落账原子——审计写入故障必须整体回滚，且不得外发。
    resetCounters();
    const taskIdD = createTask('R12 ledger audit fault injection');
    const tokenD = capabilityManager.issue('model:callExternalModel', initiatorId);
    const origWriteAudit = auditRepo.writeAuditLog;
    auditRepo.writeAuditLog = (entry) => {
      if (entry && entry.action_code === 'OUTBOUND_APPROVAL_CONSUMED') throw new Error('S6 injected audit failure');
      return origWriteAudit(entry);
    };
    let resultD;
    try {
      resultD = await handlers.get('model:callExternalModel')(fakeEvent, taskIdD, 'x', tokenD);
    } finally {
      auditRepo.writeAuditLog = origWriteAudit;
    }
    assert.strictEqual(resultD.success, false);
    assert.strictEqual(networkCalls, 0, 'S6_RED_SENT_DESPITE_AUDIT_FAILURE：审计写入失败仍然外发');
    const recD = outboundRepo.listByTask(taskIdD)[0];
    assert.strictEqual(recD.status, 'pending', 'S6_RED_NOT_ATOMIC：批准+消费+审计事务未在审计失败时整体回滚');

    const direct = require(path.join(root, 'dist', 'services', 'external-model-call-service')).externalModelCallService;
    const firstReview = db.prepare('UPDATE analysis_tasks SET outbound_permission=0 WHERE id=?');
    for (const approve of [false, true]) {
      resetCounters();
      const id = createTask(approve ? 'Approved first outbound review' : 'Cancelled first outbound review');
      firstReview.run(id);
      rejectLocalPreview = !approve;
      try {
        const result = await direct.callExternalModel(id, 'S6 Initiator', { requestOutboundReview: true });
        assert.strictEqual(result.success, approve, result.error_message);
        assert.strictEqual(localPreviewApprovals, 1);
        assert.strictEqual(networkCalls, approve ? 1 : 0);
        assert.strictEqual(taskRepo.getTaskById(id).outbound_permission, approve);
      } finally {
        rejectLocalPreview = false;
      }
    }

    // E：第二审批人 IPC 通道已退役（注册表与 preload 都不再暴露）。
    for (const channel of ['outbound:approve', 'outbound:reject', 'outbound:getPending', 'outbound:listPending', 'outbound:listAudits']) {
      assert.ok(!handlers.has(channel), `S6_RED_SECOND_APPROVER_CHANNEL_ALIVE：${channel} 仍被注册`);
    }
    const preloadSrc = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    assert.ok(!/ipcRenderer\.invoke\('outbound:/.test(preloadSrc), 'S6_RED_SECOND_APPROVER_PRELOAD_ALIVE：preload 仍暴露 outbound:* 通道');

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
