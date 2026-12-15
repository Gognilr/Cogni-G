'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { buildWorld, dist } = require('./helpers/s4-deduction-world');

let failed = 0;
app.whenReady().then(async () => {
  const scratch = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g1-budget-'));
  let database;
  let transport;
  let originalExecute;
  try {
    app.setPath('userData', scratch);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(scratch, 'g1.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const world = buildWorld();
    const { db } = world;
    const service = require(dist('services', 'external-model-call-service')).externalModelCallService;
    const config = require(dist('services', 'model-config-service')).modelConfigService;
    const routing = require(dist('repositories', 'routing-policy-repository')).routingPolicyRepository;
    const runtime = require(dist('services', 'runtime-mode-service'));
    const approval = require(dist('main', 'outbound-preview-approval'));
    transport = require(dist('services', 'outbound', 'http-transport'));
    originalExecute = transport.executeHttpAttempt;

    const provider = config.saveProvider({
      id: 'g1-budget-fixture', name: 'G1 合成预算夹具', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-g1-key',
      model_name: 'synthetic-reasoner', enabled: true, timeout_ms: 1000, max_tokens: 2048,
    });
    service.setConfig(config.buildProviderCallConfig(provider));
    routing.setConfig({ call_mode: 'two_stage', tool_loop_enabled: false }, 'g1-budget-test');

    const previews = [];
    approval.setOutboundPreviewWindowProvider(() => ({
      isDestroyed: () => false, isMinimized: () => false, show: () => {}, focus: () => {},
      webContents: { isDestroyed: () => false, send: (channel, request) => {
        if (channel !== 'model:outboundPreviewRequired') return;
        previews.push(request);
        approval.resolveOutboundPreviewApproval(request.preview_id, request.task_id,
          request.can_send ? request.request_sha256 : null);
      } },
    }));

    let requestCount = 0;
    transport.executeHttpAttempt = async () => {
      requestCount++;
      return {
        ok: true, httpStatus: 200,
        responseText: JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 700, completion_tokens: 2048,
            completion_tokens_details: { reasoning_tokens: 2048 } } }),
        thrownError: null, isTimeout: false, isRetryable: false,
        completion: { finishReason: 'length', contentChars: 0, reasoningChars: 0,
          usage: { prompt_tokens: 700, completion_tokens: 2048,
            completion_tokens_details: { reasoning_tokens: 2048 } } },
      };
    };

    const taskId = world.create().task_id;
    db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(taskId);
    runtime.switchMode('PRODUCTION', { name: 'G1 合成门' }, db);
    const result = await service.callExternalModel(taskId, 'G1 合成预算夹具', {
      forceProviderId: provider.id, suppressFinalTransition: true,
    });

    assert.strictEqual(requestCount, 1,
      'G1_STAGE1_BUDGET_EXHAUSTION_RETRY_BOUNDARY: stage-1 budget exhaustion must block before stage 2');
    assert.strictEqual(result.success, false,
      'G1_STAGE1_BUDGET_EXHAUSTION_FORMAL_REASON: formal mode must not return a recommendation');
    assert.match(String(result.error_message || ''), /预算耗尽|输出预算|finish_reason\s*=\s*length/i,
      'G1_STAGE1_BUDGET_EXHAUSTION_FORMAL_REASON: formal failure must identify exhausted stage-1 output budget');
    assert.match(String(result.error_message || ''), /最大输出 Token|重新提交|重试/i,
      'G1_STAGE1_BUDGET_EXHAUSTION_RETRY_GUIDANCE: explain the concrete retry action');
    assert.ok(previews.length > 0 && previews.every(item => item.can_send),
      'G1_STAGE1_BUDGET_EXHAUSTION_SETUP: synthetic outbound preview must be approved before the mocked HTTP response');

    const degraded = db.prepare(`SELECT detail_json FROM audit_logs
      WHERE action_target_id=? AND action_code='TWO_STAGE_DEGRADED' ORDER BY id DESC LIMIT 1`).get(taskId);
    assert.ok(degraded, 'G1_STAGE1_BUDGET_EXHAUSTION_AUDIT_FIELDS: degraded stage must be audited');
    const detail = JSON.parse(degraded.detail_json);
    assert.strictEqual(detail.finish_reason, 'length',
      'G1_STAGE1_BUDGET_EXHAUSTION_AUDIT_FIELDS: audit must retain finish_reason');
    assert.deepStrictEqual(detail.usage, {
      prompt_tokens: 700, completion_tokens: 2048,
      completion_tokens_details: { reasoning_tokens: 2048 },
    }, 'G1_STAGE1_BUDGET_EXHAUSTION_AUDIT_FIELDS: audit must retain provider usage');
    console.log('PASS G1_STAGE1_BUDGET_EXHAUSTION_FORMAL_REASON');
    console.log('PASS G1_STAGE1_BUDGET_EXHAUSTION_AUDIT_FIELDS');
    console.log('PASS G1_STAGE1_BUDGET_EXHAUSTION_RETRY_BOUNDARY');
  } catch (error) {
    failed++;
    console.error(error.stack || error);
  } finally {
    if (transport && originalExecute) transport.executeHttpAttempt = originalExecute;
    try { require(dist('main', 'outbound-preview-approval')).setOutboundPreviewWindowProvider(null); } catch {}
    if (database) database.closeDatabase();
    console.log(JSON.stringify({ failed, scratch }));
    app.exit(failed ? 1 : 0);
  }
});
