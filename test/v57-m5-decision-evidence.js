'use strict';

/* V5.7 M5 升级：可选 ML 的未使用证据如实记录，真正的规则/OOD硬门仍 fail-closed。 */
const assert = require('assert');
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const decisionCenterSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
  assert.doesNotMatch(decisionCenterSource, /local_verification_json|verification_verdict|suspect_citations|本地佐证/,
    'decision center must not display the retired local-verifier or suspect-citation signal');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-m5-evidence-'));
  const originals = [];
  let database;
  const replace = (obj, key, value) => {
    const old = obj[key];
    originals.push(() => { obj[key] = old; });
    obj[key] = value;
  };

  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'm5-evidence.db'));
    const db = database.getDatabase();
    const svc = require(path.join(root, 'dist', 'services', 'external-model-call-service')).externalModelCallService;
    const cdp = require(path.join(root, 'dist', 'services', 'cdp-export-service')).cdpExportService;
    const exportCdp = async taskId => {
      const file = path.join(dir, 'task-' + taskId + '.cdp');
      await cdp.exportTaskToPath(taskId, file, {}, 'M5 Test', true);
      return fs.readFileSync(file);
    };
    const taskRepo = require(path.join(root, 'dist', 'repositories', 'task-repository')).taskRepository;
    const promptRepo = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository')).promptTemplateRepository;
    const graphRepo = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const recRepo = require(path.join(root, 'dist', 'repositories', 'recommendation-repository')).recommendationRepository;
    const modelConfig = require(path.join(root, 'dist', 'services', 'model-config-service')).modelConfigService;
    const ml = require(path.join(root, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;
    const registry = require(path.join(root, 'dist', 'services', 'model-registry-service')).modelRegistryService;
    const qualification = require(path.join(root, 'dist', 'services', 'model-qualification-service')).modelQualificationService;
    const eligibilityModule = require(path.join(root, 'dist', 'services', 'ml-model-eligibility'));
    const runtimeMode = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
    const routingRepo = require(path.join(root, 'dist', 'repositories', 'routing-policy-repository')).routingPolicyRepository;
    const outboundRepo = require(path.join(root, 'dist', 'repositories', 'outbound-security-repository')).outboundSecurityRepository;
    const rules = require(path.join(root, 'dist', 'services', 'rule-engine-service')).ruleEngineService;
    const pipeline = require(path.join(root, 'dist', 'services', 'desensitization-pipeline')).desensitizationPipeline;
    const adapter = require(path.join(root, 'dist', 'services', 'v2-protocol-adapter')).v2ProtocolAdapter;
    const verifier = require(path.join(root, 'dist', 'services', 'recommendation-verifier')).recommendationVerifier;
    const outboundPreview = require(path.join(root, 'dist', 'main', 'outbound-preview-approval'));
    const transport = require(path.join(root, 'dist', 'services', 'outbound', 'http-transport'));
    const llmGateway = require(path.join(root, 'dist', 'services', 'llm-gateway'));
    const evaluateGlobalConstraints = rules.evaluateGlobalConstraints.bind(rules);

    if (!promptRepo.getActiveTemplate('target_achievement')) {
      db.prepare("INSERT INTO prompt_templates (template_code, template_name, task_type, model_type, is_default, active_version_no, enabled) VALUES ('M5_TPL','M5测试模板','target_achievement',NULL,1,'1',1)").run();
      db.prepare("INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt, reasoning_prompt, output_prompt, created_by) VALUES ('M5_TPL','1','角色','任务','{{context}}','推理','仅返回 JSON','test')").run();
    }
    graphRepo.addNode({ displayName: 'M5节点', nodeType: 'unit', nodeCode: 'M5-N1', parentAreaCode: '测试区', parentStageCode: '测试段', processCode: 'M5_PROCESS' });
    const provider = modelConfig.saveProvider({
      id: 'm5-local', name: 'M5 Local', provider_type: 'local', vendor: 'custom',
      endpoint_url: 'http://127.0.0.1:1/v1/chat/completions', model_name: 'stub', enabled: true, timeout_ms: 1000,
    });
    const cloudProvider = modelConfig.saveProvider({
      id: 'm5-cloud', name: 'M5 Cloud', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 1000,
    });
    svc.setConfig(modelConfig.buildProviderCallConfig(provider));

    const createTask = (name, withProcess = true) => {
      const task = taskRepo.createTask({
        task_name: name, task_type: 'target_achievement', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: 'M5 Test', target_summary: 'M5 evidence',
      });
      if (withProcess) db.prepare("UPDATE analysis_tasks SET process_code='M5_PROCESS' WHERE id=?").run(task.id);
      return task.id;
    };
    const addGlobalConstraintMetric = (taskId, values) => {
      db.prepare(`INSERT OR REPLACE INTO field_dictionary
        (field_code,field_name,data_type,safe_range_min,safe_range_max)
        VALUES (?,?,'number',?,?)`).run(values.fieldCode, values.fieldName, values.min, values.max);
      db.prepare("INSERT OR IGNORE INTO field_classification (field_code,classification,external_send_allowed) VALUES (?,'B',1)").run(values.fieldCode);
      const areaId = Number(db.prepare(`INSERT INTO task_device_areas(task_id,area_code,area_name,area_index)
        VALUES (?,?,'M5规则区域',1)`).run(taskId, `M5-AREA-${values.fieldCode}`).lastInsertRowid);
      const stageId = Number(db.prepare(`INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)
        VALUES (?,?,?,'M5规则阶段',1)`).run(taskId, areaId, `M5-STAGE-${values.fieldCode}`).lastInsertRowid);
      const unitId = Number(db.prepare(`INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
        VALUES (?,?,?,'M5规则装置','unit',1)`).run(taskId, stageId, `M5-UNIT-${values.fieldCode}`).lastInsertRowid);
      db.prepare(`INSERT INTO task_process_metric_values
        (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,setpoint_value,actual_value,current_value,value_t_minus_1,value_t_minus_2,unit)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        taskId, stageId, unitId, values.fieldCode, values.fieldName,
        values.setpoint ?? null, values.actual, values.current ?? null,
        values.tMinus1 ?? null, values.tMinus2 ?? null, 'u',
      );
    };
    const mlOk = async () => ({
      prediction_json: JSON.stringify({ predictions: [], confidence_score: 0.9, ood_status: 'in_distribution' }),
      shap_json: '[]', anomaly_flags_json: null, model_version: 'm5-test',
      confidence_score: 0.9,
      trust_score: 0.85, trust_score_breakdown: { d1_ood: 0.9 },
    });
    const ruleOk = () => ({ passed: true, violations: [], summary: '通过' });
    let networkCalls = 0;
    let recommendationWrites = 0;
    let mlCalls = 0;
    let ephemeralMlCalls = 0;
    let verifierCalls = 0;
    let outboundPreviewCount = 0;
    const evidenceWrites = { trust: [], verdict: [], shap: [], aggregate: [] };

    // C2: a cloud request must receive a complete-preview approval. This fixture simulates
    // the authenticated local operator approving the exact request fingerprint.
    outboundPreview.setOutboundPreviewWindowProvider(() => ({
      isDestroyed: () => false,
      isMinimized: () => false,
      show: () => {},
      focus: () => {},
      webContents: {
        isDestroyed: () => false,
        send: (channel, request) => {
          if (channel !== 'model:outboundPreviewRequired') return;
          outboundPreviewCount++;
          outboundPreview.resolveOutboundPreviewApproval(
            request.preview_id,
            request.task_id,
            request.can_send ? request.request_sha256 : null,
          );
        },
      },
    }));

    replace(transport, 'executeHttpAttempt', async () => {
      networkCalls++;
      return { ok: true, httpStatus: 200, responseText: '{}', thrownError: null, isTimeout: false, isRetryable: false };
    });
    replace(llmGateway, 'buildStructuredPrompt', () => ({ graphMode: false, systemPrompt: '', userPrompt: '' }));
    replace(adapter, 'parseResponsePayload', () => ({
      schema_version: 'v2', request_id: 'm5-response', result_summary: 'ok', recommendations: [{}],
      predicted_results: [], risk_analysis: { overall_risk_level: 'low', risk_items: [] },
      explanations: { key_factors: [], sensitivity_analysis: '', model_reasoning_summary: '' },
    }));
    replace(adapter, 'parseRecommendations', () => [{
      task_id: 0, recommendation_code: `M5-${Date.now()}`, recommendation_type: 'process_adjustment',
      goal_type: 'target_achievement', goal_text: 'test', action_target_type: 'process_metric',
      action_target_code: 'm5_field', action_target_name: 'M5 Field', action_direction: 'increase',
      suggested_range_min: 1, suggested_range_max: 2, unit: 'u', constraint_notes_json: '[]',
      risk_notes_json: '[]', evidence_rules_json: '[]', evidence_experiences_json: '[]',
      evidence_cases_json: '[]', model_reasoning_summary: 'test', priority_level: 'medium',
      risk_level: 'low', confidence_level: 'high', expert_decision_status: 'pending',
    }]);
    replace(recRepo, 'saveRecommendations', () => { recommendationWrites++; });
    replace(recRepo, 'bulkUpdateConfidence', () => {});
    replace(recRepo, 'bulkUpdateConfidenceScore', () => {});
    replace(recRepo, 'bulkUpdateTrustScore', taskId => { evidenceWrites.trust.push(taskId); });
    replace(recRepo, 'bulkUpdateVerificationVerdict', taskId => { evidenceWrites.verdict.push(taskId); });
    replace(recRepo, 'bulkUpdateShapConsistency', taskId => { evidenceWrites.shap.push(taskId); });
    replace(recRepo, 'bulkUpdateAggregatedConfidence', (taskId, value) => { evidenceWrites.aggregate.push({ taskId, value }); });
    replace(recRepo, 'listRecommendationsByTask', () => []);
    replace(verifier, 'verifyRecommendations', async () => { verifierCalls++; throw new Error('A4: verifier must stay disabled'); });
    replace(ml, 'predict', async () => { mlCalls++; return mlOk(); });
    replace(ml, 'predictEphemeral', async () => { ephemeralMlCalls++; return mlOk(); });
    replace(rules, 'evaluateGlobalConstraints', ruleOk);
    replace(rules, 'checkMLOutput', ruleOk);
    replace(rules, 'checkRestoredRecommendations', ruleOk);

    // V6.8 A1：正式模式没有已激活且资格证据完整的模型，也要进入云端出站审批链。
    // 当前库没有注册模型；外发走显式策略自动审批，便于在回归中验证审批记录和实际 HTTP 路径。
    const noModelTask = createTask('M5 no qualified model');
    db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(noModelTask);
    routingRepo.setConfig({ policy: 'cloud_only', cloud_provider_id: cloudProvider.id, require_outbound_approval: false }, 'M5 Test');
    runtimeMode.switchMode('PRODUCTION', { name: 'M5 Test' });
    const noModel = await svc.callExternalModel(noModelTask, 'M5 Test', { forceProviderId: cloudProvider.id, suppressFinalTransition: true });
    assert.strictEqual(noModel.success, true, noModel.error_message);
    assert.strictEqual(noModel.decision_evidence.ml_status, 'not_used');
    assert.strictEqual(noModel.decision_evidence.first_rule_status, 'not_applicable');
    assert.strictEqual(noModel.decision_evidence.decision_allowed, true);
    assert.ok(noModel.decision_evidence.reason_codes.includes('ML_NO_QUALIFIED_MODEL'));
    assert.strictEqual(mlCalls, 0, '没有合格注册模型时不得调用 ML 侧车');
    assert.strictEqual(verifierCalls, 0, '无 ML 模型时不得运行 recommendation-verifier');
    for (const name of ['trust', 'verdict', 'shap', 'aggregate']) {
      assert.ok(!evidenceWrites[name].includes(noModelTask), `无 ML 任务不得写入 ${name} 证据`);
    }
    assert.strictEqual(networkCalls, 1, '无 ML 仍应进入外发审批并抵达 provider');
    assert.strictEqual(outboundPreviewCount, 1, '云端 HTTP 请求必须先显示并确认完整出境预览');
    const approvals = outboundRepo.listByTask(noModelTask);
    assert.strictEqual(approvals.length, 1, '无 ML 的生产分析应先创建出站审批记录');
    assert.strictEqual(JSON.parse(approvals[0].escalation_detail_json).ml_evidence.ml_status, 'not_used');
    const successAudit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='MODEL_CALL_SUCCEEDED' AND action_target_id=? ORDER BY id DESC LIMIT 1").get(noModelTask);
    assert.strictEqual(JSON.parse(successAudit.detail_json).decision_evidence.ml_status, 'not_used');

    // A2：同一无模型任务走 CDP 时，通用决策状态、原因码和准入结论与直连一致；
    // 运输完整性另列 Hash/规则原因，且缺省 ML 不再伪装成 rule_check_passed=false。
    const noModelCdp = await exportCdp(noModelTask);
    const noModelCdpPayload = JSON.parse(noModelCdp.subarray(36).toString('utf8'));
    assert.strictEqual(noModelCdpPayload.assumptions.ml_status, noModel.decision_evidence.ml_status);
    assert.strictEqual(noModelCdpPayload.assumptions.first_rule_status, noModel.decision_evidence.first_rule_status);
    assert.strictEqual(noModelCdpPayload.assumptions.rule_check_passed, null);
    assert.strictEqual(ephemeralMlCalls, 0, '无合格模型时 CDP 不得尝试 ML 推理');
    const noModelCdpHash = noModelCdp.subarray(4, 36).toString('hex');
    const noModelCdpContext = JSON.parse(db.prepare(
      'SELECT c5_context_json FROM cdp_export_contexts WHERE task_id=? AND input_manifest_sha256=?'
    ).get(noModelTask, noModelCdpHash).c5_context_json);
    const exportedDecisionEvidence = noModelCdpContext.decision_evidence;
    for (const key of ['state', 'ml_status', 'first_rule_status', 'rule_status', 'decision_allowed', 'reason_codes']) {
      assert.deepStrictEqual(exportedDecisionEvidence[key], noModel.decision_evidence[key], `direct/CDP ${key} parity`);
    }

    replace(rules, 'evaluateGlobalConstraints', () => ({
      passed: false, determinate: false, summary: 'M5 CDP 全局规则未能判定', violations: [],
    }));
    await assert.rejects(
      exportCdp(noModelTask),
      /GLOBAL_RULE_INDETERMINATE/,
      'CDP export must keep indeterminate global rules fail-closed like direct calls',
    );
    replace(rules, 'evaluateGlobalConstraints', ruleOk);
    runtimeMode.switchMode('DEVELOPMENT', { name: 'M5 Test' });
    networkCalls = 0;
    recommendationWrites = 0;
    replace(ml, 'isModelLoadedForProcess', async () => true);

    // 只有本地已加载模型、没有注册/生产资格记录时，研发模式仍可使用临时预测并披露为演示参考。
    replace(registry, 'list', () => []);
    const demoTask = createTask('M5 development bundled model');
    const ephemeralBeforeDemo = ephemeralMlCalls;
    const demoModel = await svc.callExternalModel(demoTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(demoModel.success, true, demoModel.error_message);
    assert.strictEqual(demoModel.decision_evidence.ml_status, 'passed');
    assert.ok(demoModel.decision_evidence.reason_codes.includes('ML_DEVELOPMENT_UNQUALIFIED_MODEL'));
    assert.strictEqual(mlCalls, 0, '开发模式演示模型使用不走生产预测落库方法');
    assert.strictEqual(ephemeralMlCalls, ephemeralBeforeDemo + 1, '无注册记录但侧车已加载的研发模型仍会被调用');
    assert.strictEqual(verifierCalls, 0, '研发演示模型不得运行 recommendation-verifier');
    for (const name of ['trust', 'verdict', 'shap', 'aggregate']) {
      assert.ok(!evidenceWrites[name].includes(demoTask), `研发演示模型不得写入 ${name} 证据`);
    }
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results WHERE task_id=?').get(demoTask).n, 0,
      '研发演示预测不得持久化到 ml_prediction_results');
    const demoSnapshot = db.prepare(`SELECT ml_model_version,ood_status,confidence_score FROM decision_snapshots
      WHERE task_id=? ORDER BY created_at DESC,id DESC LIMIT 1`).get(demoTask);
    assert.ok(demoSnapshot, '研发演示分析仍记录决策快照');
    assert.deepStrictEqual([demoSnapshot.ml_model_version, demoSnapshot.ood_status, demoSnapshot.confidence_score], [null, null, null],
      '演示模型版本、OOD 和置信度不得写入生产决策快照');

    // 无已加载模型时照常分析，只记录 not_used。
    replace(ml, 'isModelLoadedForProcess', async () => false);
    const mlCallsBeforeNotLoaded = mlCalls;
    const notLoadedTask = createTask('M5 development model not loaded');
    const notLoaded = await svc.callExternalModel(notLoadedTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(notLoaded.success, true, notLoaded.error_message);
    assert.strictEqual(notLoaded.decision_evidence.ml_status, 'not_used');
    assert.ok(notLoaded.decision_evidence.reason_codes.includes('ML_DEVELOPMENT_MODEL_NOT_LOADED'));
    assert.strictEqual(mlCalls, mlCallsBeforeNotLoaded, '研发模式无已加载模型不得调用预测');

    replace(ml, 'isModelLoadedForProcess', async () => true);
    replace(ml, 'predictEphemeral', async () => {
      const err = new Error('开发模型的特征契约不匹配');
      err.code = 'ML_FEATURE_SCHEMA_DRIFT';
      throw err;
    });
    const devFailureTask = createTask('M5 development ML failure');
    const devFailure = await svc.callExternalModel(devFailureTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(devFailure.success, true, devFailure.error_message);
    assert.strictEqual(devFailure.decision_evidence.ml_status, 'not_used');
    assert.ok(devFailure.decision_evidence.reason_codes.includes('ML_FEATURE_SCHEMA_DRIFT'));
    replace(ml, 'predictEphemeral', async () => { ephemeralMlCalls++; return mlOk(); });

    // 同一库切回正式模式时，随包模型没有本厂资格证据仍由生产资格门拦住。
    const productionTask = createTask('M5 production bundled model');
    runtimeMode.switchMode('PRODUCTION', { name: 'M5 Test' });
    const mlCallsBeforeProduction = mlCalls;
    const productionBundled = await svc.callExternalModel(productionTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(productionBundled.success, true, productionBundled.error_message);
    assert.strictEqual(productionBundled.decision_evidence.ml_status, 'not_used');
    assert.strictEqual(mlCalls, mlCallsBeforeProduction, '正式模式同一库未通过生产资格门的模型不得调用');

    runtimeMode.switchMode('DEVELOPMENT', { name: 'M5 Test' });
    replace(ml, 'isModelLoadedForProcess', async () => true);
    networkCalls = 0;
    recommendationWrites = 0;

    replace(registry, 'list', processCode => processCode === 'M5_PROCESS'
      ? [{ id: 7001, model_version: 'm5-test', process_code: 'M5_PROCESS', status: 'active' }]
      : []);
    replace(qualification, 'latest', id => id === 7001
      ? { id: 'm5-qualified', model_registry_id: id, qualification_status: 'QUALIFIED', evidence_complete: true }
      : null);
    replace(eligibilityModule, 'resolveProductionEligibleModel', processCode => ({
      eligible: true,
      model: { id: 7001, model_version: 'm5-test', process_code: processCode, status: 'active' },
    }));

    const qualifiedCdpTask = createTask('M5 CDP qualified model');
    const qualifiedCdp = await exportCdp(qualifiedCdpTask);
    const qualifiedCdpPayload = JSON.parse(qualifiedCdp.subarray(36).toString('utf8'));
    assert.strictEqual(qualifiedCdpPayload.assumptions.ml_status, 'passed');
    assert.strictEqual(qualifiedCdpPayload.assumptions.first_rule_status, 'passed');
    assert.strictEqual(qualifiedCdpPayload.assumptions.ml_prediction_source, 'current_qualified_model');
    assert.strictEqual(ephemeralMlCalls, 2, '演示调用不落库；已资格模型的 CDP 路径仍采用不落库本机推理');

    replace(ml, 'predictEphemeral', async () => ({ prediction_json: '{broken-json', model_version: 'm5-test' }));
    const malformedMlTask = createTask('M5 CDP malformed ML result');
    await assert.rejects(
      exportCdp(malformedMlTask),
      /ML_OUTPUT_INVALID/,
      'malformed qualified-model output must fail closed like the direct path',
    );
    replace(ml, 'predictEphemeral', async () => { ephemeralMlCalls++; return mlOk(); });

    // 空工艺即使存在合格模型也必须跳过 ML，并继续 fail-closed。
    const noProcessCalls = mlCalls;
    const degraded = await svc.callExternalModel(createTask('M5 no process', false), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(degraded.success, false);
    assert.strictEqual(degraded.decision_evidence.state, 'degraded');
    assert.strictEqual(degraded.decision_evidence.decision_allowed, false);
    assert.strictEqual(degraded.decision_evidence.ml_status, 'skipped');
    assert.match(degraded.error_message, /ML_SKIPPED_NO_PROCESS/);
    assert.strictEqual(mlCalls, noProcessCalls, '空工艺不得调用 ML');
    assert.strictEqual(networkCalls, 0);
    assert.strictEqual(recommendationWrites, 0);

    // 合格模型超时不阻断外发，证据标 not_used 并保留超时原因。
    replace(ml, 'predict', async () => { mlCalls++; throw new Error('ML request timeout'); });
    const mlTimeout = await svc.callExternalModel(createTask('M5 ML timeout'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(mlTimeout.success, true, mlTimeout.error_message);
    assert.strictEqual(mlTimeout.decision_evidence.state, 'complete');
    assert.strictEqual(mlTimeout.decision_evidence.ml_status, 'not_used');
    assert.strictEqual(mlTimeout.decision_evidence.first_rule_status, 'not_applicable');
    assert.ok(mlTimeout.decision_evidence.reason_codes.includes('ML_PREDICT_TIMEOUT'));
    assert.strictEqual(networkCalls, 1);
    assert.strictEqual(recommendationWrites, 1);
    networkCalls = 0;
    recommendationWrites = 0;

    replace(ml, 'predict', async () => {
      mlCalls++;
      const error = new Error('ML service offline');
      error.code = 'ECONNREFUSED';
      throw error;
    });
    const mlUnavailableTask = createTask('M5 ML unavailable');
    const mlUnavailable = await svc.callExternalModel(mlUnavailableTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(mlUnavailable.success, true, mlUnavailable.error_message);
    assert.strictEqual(mlUnavailable.decision_evidence.ml_status, 'not_used');
    assert.ok(mlUnavailable.decision_evidence.reason_codes.includes('ML_PREDICT_UNAVAILABLE'));
    replace(ml, 'predictEphemeral', async () => { ephemeralMlCalls++; throw new Error('ML service offline'); });
    const mlUnavailableCdp = await exportCdp(mlUnavailableTask);
    const mlUnavailableCdpPayload = JSON.parse(mlUnavailableCdp.subarray(36).toString('utf8'));
    const mlUnavailableCdpHash = mlUnavailableCdp.subarray(4, 36).toString('hex');
    const mlUnavailableCdpContext = JSON.parse(db.prepare(
      'SELECT c5_context_json FROM cdp_export_contexts WHERE task_id=? AND input_manifest_sha256=?'
    ).get(mlUnavailableTask, mlUnavailableCdpHash).c5_context_json);
    for (const key of ['state', 'ml_status', 'first_rule_status', 'rule_status', 'decision_allowed', 'reason_codes']) {
      assert.deepStrictEqual(mlUnavailableCdpContext.decision_evidence[key], mlUnavailable.decision_evidence[key], `direct/CDP unavailable ${key} parity`);
    }
    assert.strictEqual(mlUnavailableCdpPayload.assumptions.ml_status, mlUnavailable.decision_evidence.ml_status);
    assert.strictEqual(networkCalls, 1);
    assert.strictEqual(recommendationWrites, 1);
    networkCalls = 0;
    recommendationWrites = 0;

    // 非 OOD 主动拒答和服务不可用一致：标 not_used 后继续分析；J68 的 OOD 禁令单独保留。
    const { MlPredictionAbstainedError } = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));
    replace(ml, 'predict', async () => { mlCalls++; throw new MlPredictionAbstainedError({ abstain_reasons: ['FEATURES_MISSING'] }); });
    const mlAbstain = await svc.callExternalModel(createTask('M5 ML abstain'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(mlAbstain.success, true, mlAbstain.error_message);
    assert.strictEqual(mlAbstain.decision_evidence.ml_status, 'not_used');
    assert.strictEqual(mlAbstain.decision_evidence.first_rule_status, 'not_applicable');
    assert.ok(mlAbstain.decision_evidence.reason_codes.includes('ML_UQ_ABSTAIN'));
    assert.ok(mlAbstain.decision_evidence.reason_codes.includes('FEATURES_MISSING'));
    assert.strictEqual(networkCalls, 1);
    assert.strictEqual(recommendationWrites, 1);
    networkCalls = 0;
    recommendationWrites = 0;

    // 已合格模型在正式模式报告 OOD 时仍必须命中 A-01 L1，不能按普通拒答放行。
    replace(ml, 'predict', async () => { mlCalls++; throw new MlPredictionAbstainedError({ abstain_reasons: ['OUT_OF_DOMAIN'] }); });
    const qualifiedOodModel = { id: 7001, process_code: 'M5_PROCESS', status: 'active' };
    replace(registry, 'list', () => [qualifiedOodModel]);
    replace(registry, 'verifyRegisteredModel', () => ({
      registry: qualifiedOodModel,
      evidence: {
        job: {
          status: 'validated', source_type: 'LOCAL_TRAINING', source_reference: 'm5-production-run-2026',
          dataset_snapshot_json: '{"data_origin":"REAL_PRODUCTION","batch_count":8}',
          training_config_json: '{"target_field_codes":["M5_TARGET"]}',
        },
        metrics: {
          status: { M5_TARGET: {
            validation_mode: 'time_rolling_batch', validation_available: true, skill_score: 0.2,
            previous_value_baseline: { available: true, skill_score: 0.1 },
          } },
          version: { interval_calibration: { M5_TARGET: {
            status: 'available', split_mode: 'time_rolling_batch', empirical_coverage: 0.9,
          } } },
        },
      },
    }));
    replace(qualification, 'latest', () => ({ qualification_status: 'QUALIFIED', evidence_complete: true }));
    db.prepare(`INSERT INTO ml_readiness_configuration
      (process_code,model_registry_id,model_schema_version,capability,config_version,thresholds_json,source_action,created_by_name)
      VALUES ('M5_PROCESS',7001,'m5-schema','model_qualification','m5-d1-fixture','{"min_interval_coverage":0.8}','M5_TEST','M5 Test')`).run();
    const oodTask = createTask('M5 ML OOD');
    const productionDriftTask = createTask('M5 production ML schema drift');
    runtimeMode.switchMode('PRODUCTION', { name: 'M5 Test' });
    replace(ml, 'predict', async () => {
      mlCalls++;
      const err = new Error('正式模型特征契约漂移：window_feature_schema_hash_mismatch');
      err.code = 'ML_FEATURE_SCHEMA_DRIFT';
      throw err;
    });
    const productionDrift = await svc.callExternalModel(productionDriftTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(productionDrift.success, true, productionDrift.error_message);
    assert.strictEqual(productionDrift.decision_evidence.state, 'complete');
    assert.strictEqual(productionDrift.decision_evidence.ml_status, 'not_used');
    assert.strictEqual(productionDrift.decision_evidence.first_rule_status, 'not_applicable');
    assert.ok(productionDrift.decision_evidence.reason_codes.includes('ML_FEATURE_SCHEMA_DRIFT'));
    assert.strictEqual(networkCalls, 1, '正式模型特征契约漂移应记 not_used 并继续到 provider');
    const driftAlert = db.prepare(`SELECT detail_json FROM audit_logs
      WHERE action_code='ML_FEATURE_SCHEMA_DRIFT_ALERT' AND action_target_id=? ORDER BY id DESC LIMIT 1`).get(productionDriftTask);
    assert.ok(driftAlert, '正式模型特征契约漂移必须写管理员告警审计');
    assert.strictEqual(JSON.parse(driftAlert.detail_json).required_action, 'retrain_or_rollback');
    networkCalls = 0;
    recommendationWrites = 0;
    replace(ml, 'predict', async () => { mlCalls++; throw new MlPredictionAbstainedError({ abstain_reasons: ['OUT_OF_DOMAIN'] }); });
    const mlOod = await svc.callExternalModel(oodTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(mlOod.success, false, JSON.stringify(mlOod.decision_evidence));
    assert.strictEqual(mlOod.decision_evidence.state, 'blocked');
    assert.strictEqual(mlOod.decision_evidence.ml_status, 'abstained');
    assert.ok(mlOod.decision_evidence.reason_codes.includes('OUT_OF_DOMAIN'));
    assert.strictEqual(networkCalls, 0);
    assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE action_code='PRODUCTION_OOD_RECOMMENDATION_BLOCKED' AND action_target_id=?").get(oodTask), 'OOD 拒答必须留下专属 L1 审计');
    runtimeMode.switchMode('DEVELOPMENT', { name: 'M5 Test' });

    // RV1：真实出厂规则中的 warn 与 block 输入违规都是分析提示/升级信号，不阻断异常工况分析。
    replace(registry, 'list', () => [qualifiedOodModel]);
    replace(ml, 'predict', async () => { mlCalls++; return mlOk(); });
    replace(ml, 'predictEphemeral', async () => { ephemeralMlCalls++; return mlOk(); });
    replace(rules, 'evaluateGlobalConstraints', evaluateGlobalConstraints);
    const warnAction = db.prepare("SELECT hit_action FROM constraint_rules WHERE rule_code='GLOBAL-SP-DEVIATION'").get();
    const blockAction = db.prepare("SELECT hit_action FROM constraint_rules WHERE rule_code='GLOBAL-SUSTAINED-VIOLATION'").get();
    assert.strictEqual(warnAction.hit_action, 'warn', 'warn 回归必须使用出厂设定值偏差规则');
    assert.strictEqual(blockAction.hit_action, 'block', 'block 回归必须使用出厂持续越限规则');

    networkCalls = 0;
    const warnTask = createTask('M5 global warn input');
    addGlobalConstraintMetric(warnTask, {
      fieldCode: 'M5_GLOBAL_WARN', fieldName: 'M5设定值偏差', min: 0, max: 100,
      setpoint: 10, actual: 30,
    });
    const warnEvaluation = evaluateGlobalConstraints(warnTask);
    assert.strictEqual(warnEvaluation.passed, true);
    assert.strictEqual(warnEvaluation.violations[0].violation_level, 'SOFT_WARNING');
    const globalWarn = await svc.callExternalModel(warnTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(globalWarn.success, true, 'warn 级全局输入违规应抵达 provider');
    assert.strictEqual(globalWarn.decision_evidence.rule_status, 'violated');
    assert.ok(globalWarn.decision_evidence.reason_codes.includes('GLOBAL_CONSTRAINT_VIOLATION'));
    assert.ok(globalWarn.decision_evidence.rule_violations.some(v => v.field_code === 'M5_GLOBAL_WARN' && v.violation_level === 'SOFT_WARNING'));
    assert.strictEqual(networkCalls, 1, 'warn 级全局输入规则命中后仍应抵达 provider');

    const warnCdp = await exportCdp(warnTask);
    const warnCdpHash = warnCdp.subarray(4, 36).toString('hex');
    const warnCdpContextRow = db.prepare(
      'SELECT c5_context_json FROM cdp_export_contexts WHERE task_id=? AND input_manifest_sha256=?'
    ).get(warnTask, warnCdpHash);
    const warnCdpEvidence = JSON.parse(warnCdpContextRow.c5_context_json).decision_evidence;
    assert.strictEqual(warnCdpEvidence.rule_status, globalWarn.decision_evidence.rule_status, 'direct/CDP 全局违规状态一致');
    assert.deepStrictEqual(warnCdpEvidence.reason_codes, globalWarn.decision_evidence.reason_codes, 'direct/CDP 全局违规原因一致');
    assert.deepStrictEqual(warnCdpEvidence.rule_violations, globalWarn.decision_evidence.rule_violations, 'direct/CDP 全局违规明细一致');

    networkCalls = 0;
    const blockTask = createTask('M5 global block input');
    addGlobalConstraintMetric(blockTask, {
      fieldCode: 'M5_GLOBAL_BLOCK', fieldName: 'M5持续越限', min: 0, max: 100,
      actual: 120, current: 120, tMinus1: 120, tMinus2: 120,
    });
    const blockEvaluation = evaluateGlobalConstraints(blockTask);
    assert.strictEqual(blockEvaluation.passed, false);
    assert.strictEqual(blockEvaluation.violations[0].violation_level, 'HARD_VIOLATION');
    const globalBlock = await svc.callExternalModel(blockTask, 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(globalBlock.success, true, globalBlock.error_message);
    assert.strictEqual(globalBlock.decision_evidence.rule_status, 'violated');
    assert.ok(globalBlock.decision_evidence.rule_violations.some(v => v.field_code === 'M5_GLOBAL_BLOCK' && v.violation_level === 'HARD_VIOLATION'));
    assert.strictEqual(networkCalls, 1, 'block 级输入规则命中后仍应抵达 provider 以分析异常工况');

    networkCalls = 0;
    recommendationWrites = 0;
    replace(rules, 'evaluateGlobalConstraints', () => ({
      passed: false, determinate: false, summary: 'M5 全局约束无法形成结论', violations: [],
    }));
    const indeterminate = await svc.callExternalModel(createTask('M5 global indeterminate'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(indeterminate.success, false);
    assert.ok(indeterminate.decision_evidence.reason_codes.includes('GLOBAL_RULE_INDETERMINATE'));
    assert.strictEqual(networkCalls, 0, '全局规则无法判定时仍须在 provider/HTTP 前阻断');
    assert.strictEqual(recommendationWrites, 0);
    replace(registry, 'list', processCode => processCode === 'M5_PROCESS'
      ? [{ id: 7001, process_code: 'M5_PROCESS', status: 'active' }]
      : []);
    replace(rules, 'evaluateGlobalConstraints', ruleOk);

    // R8：研发模式特征契约漂移应单独记原因并继续分析；生产模式的漂移降级由 RV4 覆盖。
    replace(ml, 'predict', async () => {
      const err = new Error('特征契约不一致，拒绝在漂移契约上静默预测：window_feature_schema_hash_mismatch');
      err.code = 'ML_FEATURE_SCHEMA_DRIFT';
      throw err;
    });
    const mlDrift = await svc.callExternalModel(createTask('M5 ML schema drift'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(mlDrift.success, true, mlDrift.error_message);
    assert.strictEqual(mlDrift.decision_evidence.state, 'complete');
    assert.strictEqual(mlDrift.decision_evidence.ml_status, 'not_used');
    assert.ok(mlDrift.decision_evidence.reason_codes.includes('ML_FEATURE_SCHEMA_DRIFT'));
    assert.strictEqual(networkCalls, 1, '研发模式契约漂移不得阻断 provider');
    assert.strictEqual(recommendationWrites, 1);

    networkCalls = 0;
    recommendationWrites = 0;
    replace(ml, 'predict', mlOk);
    replace(rules, 'checkMLOutput', () => { throw new Error('first rule crashed'); });
    const firstRule = await svc.callExternalModel(createTask('M5 first rule'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(firstRule.decision_evidence.rule_status, 'failed');
    assert.match(firstRule.error_message, /FIRST_RULE_EXECUTION_FAILED/);
    assert.strictEqual(networkCalls, 0);
    assert.strictEqual(recommendationWrites, 0);

    replace(rules, 'checkMLOutput', ruleOk);
    replace(rules, 'evaluateGlobalConstraints', ruleOk);
    replace(pipeline, 'restore', (taskId, payload) => ({
      restored_json: payload,
      rule_check: rules.checkRestoredRecommendations(taskId, payload),
    }));
    replace(rules, 'checkRestoredRecommendations', () => { throw new Error('second rule crashed'); });
    const secondRule = await svc.callExternalModel(createTask('M5 second rule'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(secondRule.success, false);
    assert.strictEqual(secondRule.decision_evidence.rule_status, 'failed');
    assert.match(secondRule.error_message, /SECOND_RULE_EXECUTION_FAILED/);
    assert.strictEqual(networkCalls, 1, '第二道规则依赖模型响应，只允许已发生的一次调用');
    assert.strictEqual(recommendationWrites, 0, '第二道规则异常不得保存建议');

    // 正常路径保持：ML + 两道规则均通过时网络调用及建议保存各一次。
    replace(rules, 'checkRestoredRecommendations', ruleOk);
    const normal = await svc.callExternalModel(createTask('M5 normal'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(normal.success, true, normal.error_message);
    assert.strictEqual(networkCalls, 2);
    assert.strictEqual(recommendationWrites, 1);
    assert.strictEqual(verifierCalls, 0, '直连链不得调用已停用的 recommendation-verifier');
    assert.ok(!evidenceWrites.verdict.length, '直连链不得再写 verification_verdict');
    assert.ok(evidenceWrites.trust.length > 0, '存在合格 ML 预测时保留模型提供的 TrustScore');
    assert.ok(evidenceWrites.shap.length > 0, '存在合格 ML 预测时才保存 SHAP 一致性');
    const normalAggregate = evidenceWrites.aggregate.find(write => write.taskId !== noModelTask && write.value === 0.9);
    assert.ok(normalAggregate, 'verdictToScore 不参与聚合；模型置信度 0.9 单独归一后仍为 0.9');

    const evidenceAudits = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code IN ('DECISION_EVIDENCE_BLOCKED','DECISION_EVIDENCE_DEGRADED')").all();
    assert.ok(evidenceAudits.length >= 4);
    assert.ok(evidenceAudits.every(row => JSON.parse(row.detail_json).decision_allowed === false));
    console.log('V5.7 M5 decision evidence regression passed');
  } finally {
    while (originals.length) { try { originals.pop()(); } catch (_) {} }
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
