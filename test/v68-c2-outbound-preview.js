'use strict';

/** V6.8 C2: every cloud request is previewed and transport-bound to its approved fingerprint. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const approval = require(path.join(root, 'dist', 'main', 'outbound-preview-approval'));
const binding = require(path.join(root, 'dist', 'services/outbound/outbound-preview-binding'));
const service = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
const approvalSource = fs.readFileSync(path.join(root, 'src/main/outbound-preview-approval.ts'), 'utf8');
const ipc = fs.readFileSync(path.join(root, 'src/main/ipc/model.ts'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'src/main/preload.ts'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-center.js'), 'utf8');
const envelope = fs.readFileSync(path.join(root, 'src/services/outbound/authorized-outbound-envelope.ts'), 'utf8');
const auditEnum = fs.readFileSync(path.join(root, 'src/shared/enums/audit.ts'), 'utf8');
const humanLabels = fs.readFileSync(path.join(root, 'src/renderer/human-labels.js'), 'utf8');

let failed = 0;
function test(name, run) {
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

async function run() {
  const sent = [];
  const fakeWindow = {
    isDestroyed: () => false,
    isMinimized: () => false,
    show: () => sent.push('show'),
    focus: () => sent.push('focus'),
    webContents: {
      isDestroyed: () => false,
      send: (channel, request) => sent.push({ channel, request }),
    },
  };
  approval.setOutboundPreviewWindowProvider(() => fakeWindow);

  const url = 'https://model.example/v1/chat/completions';
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer hidden-secret' };
  const body = JSON.stringify({ model: 'fixture-model', messages: [{ role: 'user', content: '原文映射后内容' }], stream: true });
  const bodyHash = approval.outboundBodySha256(body);
  const requestHash = approval.outboundRequestSha256(url, headers, body);
  test('请求指纹覆盖最终请求体、发送地址和请求头；确认值必须精确匹配', () => {
    assert.match(bodyHash, /^[a-f0-9]{64}$/);
    assert.match(requestHash, /^semantic-sha256:v1:outbound\.request:[a-f0-9]{64}$/);
    assert.notStrictEqual(requestHash, bodyHash);
    assert(approval.matchesOutboundRequestApproval(requestHash, requestHash));
    assert(!approval.matchesOutboundRequestApproval(requestHash, bodyHash));
    assert.notStrictEqual(requestHash, approval.outboundRequestSha256(url, headers, body + ' '));
    assert.notStrictEqual(requestHash, approval.outboundRequestSha256(url + '?route=other', headers, body));
  });

  const pending = approval.requestOutboundPreviewApproval({
    task_id: 6802,
    call_stage: 'tool_round_1',
    request_id: 'fixture-request',
    policy_version: 'policy-fixture',
    content_sha256: bodyHash,
    request_sha256: requestHash,
    destination_url: url,
    header_summary: [{ name: 'Authorization', value: '••••••（凭据已隐藏）' }],
    local_context_json: '{"local":"fixture"}',
    outbound_body: JSON.stringify(JSON.parse(body), null, 2),
    identity_mappings: [],
    field_mappings: [],
    previously_confirmed: false,
    can_send: true,
    coverage_issues: [],
  });
  const sentRequest = sent.find(item => item && item.channel === 'model:outboundPreviewRequired');
  test('预览请求只发给绑定主窗口，审批 ID 绑定同一任务', () => {
    assert(sent.includes('show') && sent.includes('focus'));
    assert(sentRequest, '主窗口必须收到预览事件');
    assert.strictEqual(sentRequest.request.task_id, 6802);
    assert.strictEqual(sentRequest.request.request_sha256, requestHash);
    assert.strictEqual(approval.pendingOutboundPreviewTask(sentRequest.request.preview_id), 6802);
    assert.strictEqual(approval.resolveOutboundPreviewApproval(sentRequest.request.preview_id, 6803, requestHash), false);
  });
  assert(approval.resolveOutboundPreviewApproval(sentRequest.request.preview_id, 6802, requestHash));
  assert.strictEqual(await pending, requestHash);

  test('请求取消或内容变化后不会沿用原请求确认指纹', () => {
    assert(!approval.matchesOutboundRequestApproval(requestHash, null));
    assert(!approval.matchesOutboundRequestApproval(requestHash,
      approval.outboundRequestSha256(url, headers, body + '\n{"injected":"not previewed"}')));
  });

  test('同地址同策略且别名均已批准时自动沿用；新别名和新地址要求预览；策略变化阻断', () => {
    const scopes = [];
    const first = {
      destination_sha256: 'destination-a', policy_version: 'policy-v1', request_sha256: 'request-1',
      identity_mapping_keys: ['task-alias', 'process-alias'], field_mapping_keys: ['field-a'],
    };
    const initialPlan = binding.planOutboundPreviewBinding(scopes, first);
    assert.strictEqual(initialPlan.mode, 'confirm');
    assert.strictEqual(initialPlan.reason, 'initial');
    binding.recordOutboundPreviewBinding(scopes, first);

    const sameApprovedAliases = { ...first, request_sha256: 'request-2' };
    assert.strictEqual(binding.planOutboundPreviewBinding(scopes, sameApprovedAliases).mode, 'auto_bind');

    const newAlias = { ...sameApprovedAliases, request_sha256: 'request-3', field_mapping_keys: ['field-a', 'field-b'] };
    const aliasPlan = binding.planOutboundPreviewBinding(scopes, newAlias);
    assert.strictEqual(aliasPlan.mode, 'confirm');
    assert.strictEqual(aliasPlan.reason, 'new_aliases');
    assert.deepStrictEqual(aliasPlan.new_field_mapping_indexes, [1]);
    assert.deepStrictEqual(aliasPlan.new_identity_mapping_indexes, []);
    binding.recordOutboundPreviewBinding(scopes, newAlias);
    assert.strictEqual(binding.planOutboundPreviewBinding(scopes, { ...newAlias, request_sha256: 'request-4' }).mode, 'auto_bind');

    const newDestination = { ...newAlias, destination_sha256: 'destination-b', request_sha256: 'request-5' };
    const destinationPlan = binding.planOutboundPreviewBinding(scopes, newDestination);
    assert.strictEqual(destinationPlan.mode, 'confirm');
    assert.strictEqual(destinationPlan.reason, 'new_destination');
    assert.deepStrictEqual(destinationPlan.new_identity_mapping_indexes, [0, 1]);
    assert.deepStrictEqual(destinationPlan.new_field_mapping_indexes, [0, 1]);

    const changedPolicy = { ...sameApprovedAliases, policy_version: 'policy-v2' };
    assert.strictEqual(binding.planOutboundPreviewBinding(scopes, changedPolicy).mode, 'blocked');
  });

  test('每次请求先扫最终正文并查策略覆盖；后续按本轮绑定审计或展示完整预览后才发送', () => {
    const wrapperStart = service.indexOf('async function executeGuardedOutboundAttempt(');
    const wrapperEnd = service.indexOf('export interface ModelCallConfig', wrapperStart);
    assert(wrapperStart >= 0 && wrapperEnd > wrapperStart, '集中外发包装器必须存在');
    const wrapper = service.slice(wrapperStart, wrapperEnd);
    const firstBodyCheck = wrapper.indexOf("inspectAuthorizedOutboundBody(taskId, body, 'direct')");
    const bindingPlan = wrapper.indexOf('planOutboundPreviewBinding(');
    const autoBoundAudit = wrapper.indexOf('AuditActionCode.OUTBOUND_PREVIEW_AUTO_BOUND');
    const prompt = wrapper.indexOf('requestOutboundPreviewApproval({');
    const approvedCheck = wrapper.indexOf('matchesOutboundRequestApproval(requestHash, preview)');
    const secondBodyCheck = wrapper.indexOf("inspectAuthorizedOutboundBody(taskId, body, 'direct')", firstBodyCheck + 1);
    const policyRecheck = wrapper.indexOf('outboundPolicyVersion(previewSession) !== policyVersion');
    const transport = wrapper.indexOf('return executeHttpAttempt(');
    assert(firstBodyCheck >= 0 && firstBodyCheck < bindingPlan && bindingPlan < autoBoundAudit);
    const bodyChecks = envelope.slice(envelope.indexOf('export function inspectAuthorizedOutboundBody('));
    assert(bodyChecks.indexOf('assertNoOutboundIdentityLeaks(') >= 0);
    assert(bodyChecks.indexOf('assertNoOutboundIdentityLeaks(') < bodyChecks.indexOf('inspectOutboundPolicyCoverage('));
    assert(bindingPlan < prompt);
    assert(prompt < approvedCheck && approvedCheck < secondBodyCheck);
    const recordPermission = wrapper.indexOf('recordReviewedOutboundPermission(');
    assert(secondBodyCheck < policyRecheck && policyRecheck < recordPermission && recordPermission < transport);
    assert.strictEqual((service.match(/executeHttpAttempt\(/g) || []).length, 1,
      '只有集中包装器能直接调用 HTTP 传输');
  });

  test('诊断段、工具轮、主请求和图谱纠正重试均有独立阶段标识，拒绝不会被降级吞掉', () => {
    for (const stage of ['two_stage_diagnosis', 'tool_round_${round}', 'final_solution', 'two_stage_solution', 'graph_correction_retry_']) {
      assert(service.includes(stage), `缺少阶段标签 ${stage}`);
    }
    assert(/if \(e instanceof OutboundPreviewRejectedError\) throw e;/.test(service), '诊断拒绝不能降级为单段调用');
    assert(/if \(e instanceof OutboundPreviewRejectedError\) \{[\s\S]{0,350}CallStatus\.CANCELLED/.test(service), '工具轮拒绝必须取消整次调用');
  });

  test('操作员只在首个真实云端请求确认一次；新增别名重新预览并标出，选择阶段不授权正文', () => {
    assert(ui.includes("var previewDetailsOpen = request.previously_confirmed && !requiresNewScopeReview && coverageIssues.length === 0 ? '' : ' open'"),
      '首次、变化或新增别名请求须默认展开');
    assert((ui.match(/'<details' \+ previewDetailsOpen/g) || []).length >= 5, '完整清单各区块须按本次指纹展开');
    for (const token of ['request.outbound_body', 'request.local_context_json', 'identity_mappings', 'field_mappings',
      'request.request_sha256', 'resolvePreview(null)', '本地原文和值', '依据策略', 'coverage_issues', 'issue.required_role',
      'new_identity_mapping_indexes', 'new_field_mapping_indexes', '本次新增', 'task.chooseOutboundMethod', '继续分析']) {
      assert(ui.includes(token), `UI 必须展示/处理 ${token}`);
    }
    assert(ui.includes('window.confirmOutboundAndSend = window.chooseOutboundMethod'));
    assert(!ui.includes('window.api.task.update(taskId, { outbound_permission: true })'));
    assert(!ui.includes("t('确认无误，授权外发 →')"), '选择阶段不得继续显示二次外发授权按钮');
    assert(preload.includes("ipcRenderer.invoke('model:resolveOutboundPreview'"));
    assert(preload.includes("ipcRenderer.on('model:outboundPreviewRequired'"));
  });

  test('主进程审批限制主窗口、登录身份和任务执行权限，并留存不含正文的确认摘要', () => {
    assert(ipc.includes('event.sender.id !== ctx.mainWindowId'));
    assert(ipc.includes("ctx.requireAuth()"));
    assert(ipc.includes("ctx.assertEntityAccess('task', taskId, 'execute')"));
    assert(ipc.includes('parseIpcInput(z.tuple(['), '审批 IPC 入参必须走统一 schema 校验');
    assert(ipc.includes('return ipcOk(resolveOutboundPreviewApproval('), '审批 IPC 结果必须走统一 IpcResult 返回契约');
    assert(ui.includes('if (!result || !result.ok || !result.data)'), '渲染层必须检查结构化审批结果');
    assert(service.includes('AuditActionCode.OUTBOUND_PREVIEW_CONFIRMED'));
    assert(service.includes('AuditActionCode.OUTBOUND_PREVIEW_AUTO_BOUND'));
    assert(service.includes('content_sha256: contentHash'));
    assert(service.includes('request_sha256: requestHash'));
    assert(auditEnum.includes("OUTBOUND_PREVIEW_CONFIRMED = 'OUTBOUND_PREVIEW_CONFIRMED'"));
    assert(auditEnum.includes("OUTBOUND_PREVIEW_AUTO_BOUND = 'OUTBOUND_PREVIEW_AUTO_BOUND'"));
    assert(humanLabels.includes("OUTBOUND_PREVIEW_CONFIRMED: '确认完整外发请求'"));
    assert(humanLabels.includes("OUTBOUND_PREVIEW_AUTO_BOUND: '本轮自动沿用外发确认'"));
    assert(approvalSource.includes('10 * 60 * 1000'), '未处理的审批应有有限期限');
  });

  console.log(failed === 0 ? 'TC68-C2-OUTBOUND-PREVIEW 全部通过' : `TC68-C2-OUTBOUND-PREVIEW 失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
}

run().catch(error => {
  console.error((error && error.stack) || error);
  process.exit(1);
});
