'use strict';

/* V5.7 M5：ML/规则证据异常必须 fail-closed，且不得伪装为 passed。 */
const assert = require('assert');
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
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
    const taskRepo = require(path.join(root, 'dist', 'repositories', 'task-repository')).taskRepository;
    const promptRepo = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository')).promptTemplateRepository;
    const graphRepo = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const recRepo = require(path.join(root, 'dist', 'repositories', 'recommendation-repository')).recommendationRepository;
    const modelConfig = require(path.join(root, 'dist', 'services', 'model-config-service')).modelConfigService;
    const ml = require(path.join(root, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;
    const rules = require(path.join(root, 'dist', 'services', 'rule-engine-service')).ruleEngineService;
    const pipeline = require(path.join(root, 'dist', 'services', 'desensitization-pipeline')).desensitizationPipeline;
    const adapter = require(path.join(root, 'dist', 'services', 'v2-protocol-adapter')).v2ProtocolAdapter;
    const verifier = require(path.join(root, 'dist', 'services', 'recommendation-verifier')).recommendationVerifier;
    const transport = require(path.join(root, 'dist', 'services', 'outbound', 'http-transport'));
    const llmGateway = require(path.join(root, 'dist', 'services', 'llm-gateway'));

    if (!promptRepo.getActiveTemplate('target_achievement')) {
      db.prepare("INSERT INTO prompt_templates (template_code, template_name, task_type, model_type, is_default, active_version_no, enabled) VALUES ('M5_TPL','M5测试模板','target_achievement',NULL,1,'1',1)").run();
      db.prepare("INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt, reasoning_prompt, output_prompt, created_by) VALUES ('M5_TPL','1','角色','任务','{{context}}','推理','仅返回 JSON','test')").run();
    }
    graphRepo.addNode({ displayName: 'M5节点', nodeType: 'unit', nodeCode: 'M5-N1', parentAreaCode: '测试区', parentStageCode: '测试段', processCode: 'M5_PROCESS' });
    const provider = modelConfig.saveProvider({
      id: 'm5-local', name: 'M5 Local', provider_type: 'local', vendor: 'custom',
      endpoint_url: 'http://127.0.0.1:1/v1/chat/completions', model_name: 'stub', enabled: true, timeout_ms: 1000,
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
    const mlOk = async () => ({
      prediction_json: JSON.stringify({ predictions: [], confidence_score: 0.9, ood_status: 'in_distribution' }),
      shap_json: '[]', anomaly_flags_json: null, model_version: 'm5-test',
    });
    const ruleOk = () => ({ passed: true, violations: [], summary: '通过' });
    let networkCalls = 0;
    let recommendationWrites = 0;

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
    for (const key of ['bulkUpdateConfidence', 'bulkUpdateConfidenceScore', 'bulkUpdateTrustScore',
      'bulkUpdateVerificationVerdict', 'bulkUpdateShapConsistency', 'bulkUpdateAggregatedConfidence']) {
      replace(recRepo, key, () => {});
    }
    replace(recRepo, 'listRecommendationsByTask', () => []);
    replace(verifier, 'verifyRecommendations', async () => ({ verdict: 'verified', score: 1, details: [] }));

    // 降级分支：缺少 process_code 时明确不可决策，且不进入网络/推荐持久化。
    const degraded = await svc.callExternalModel(createTask('M5 degraded', false), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(degraded.success, false);
    assert.strictEqual(degraded.decision_evidence.state, 'degraded');
    assert.strictEqual(degraded.decision_evidence.decision_allowed, false);
    assert.match(degraded.error_message, /ML_SKIPPED_NO_PROCESS/);
    assert.strictEqual(networkCalls, 0);
    assert.strictEqual(recommendationWrites, 0);

    // ML timeout 必须在 provider/HTTP 前 fail-closed。
    replace(ml, 'predict', async () => { throw new Error('ML request timeout'); });
    const mlTimeout = await svc.callExternalModel(createTask('M5 ML timeout'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(mlTimeout.decision_evidence.state, 'blocked');
    assert.strictEqual(mlTimeout.decision_evidence.ml_status, 'unavailable');
    assert.match(mlTimeout.error_message, /ML_PREDICT_TIMEOUT/);
    assert.strictEqual(networkCalls, 0);
    assert.strictEqual(recommendationWrites, 0);

    // V6.1 M9：特征契约漂移与「服务不可用」必须分开记账。前者重试无意义——模型工件
    // 的特征口径与当前平台不同，重跑多少次都只会算出错值，必须单独原因码 fail-closed。
    replace(ml, 'predict', async () => {
      const err = new Error('特征契约不一致，拒绝在漂移契约上静默预测：window_feature_schema_hash_mismatch');
      err.code = 'ML_FEATURE_SCHEMA_DRIFT';
      throw err;
    });
    const mlDrift = await svc.callExternalModel(createTask('M5 ML schema drift'), 'M5 Test', { forceProviderId: provider.id, suppressFinalTransition: true });
    assert.strictEqual(mlDrift.decision_evidence.state, 'blocked');
    assert.strictEqual(mlDrift.decision_evidence.ml_status, 'failed', '契约漂移是证据不可用，不是服务不可用');
    assert.match(mlDrift.error_message, /ML_FEATURE_SCHEMA_DRIFT/);
    assert.doesNotMatch(mlDrift.error_message, /ML_PREDICT_UNAVAILABLE/, '不得混进可重试的环境异常原因码');
    assert.strictEqual(networkCalls, 0, '契约漂移必须在 provider/HTTP 前阻断');
    assert.strictEqual(recommendationWrites, 0);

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
