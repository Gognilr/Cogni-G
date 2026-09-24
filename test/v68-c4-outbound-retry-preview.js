'use strict';

/** V6.8 C4 / RV3: a retry is a new approval session; only same-run eligible follow-ups auto-bind. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const ui = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-center.js'), 'utf8');
const service = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
const passed = [];
const failed = [];
function check(name, run) {
  try { run(); passed.push(name); }
  catch (error) { failed.push(`${name}：${error && error.message}`); }
}

check('重试仍回到模型与外发方式选择流程', () => {
  const at = ui.indexOf('window.retryCallModelDirect = async function(taskId)');
  assert(at >= 0, 'retryCallModelDirect 不存在');
  const body = ui.slice(at, ui.indexOf('\n};', at));
  assert.match(body, /chooseOutboundMethod\(taskId\)/);
  assert(service.includes('approvedScopes: []'), '每次新分析都必须从空的本轮批准范围开始');
});

check('每个请求都重算精确指纹；本轮已批准的别名范围内后续请求自动沿用并审计', () => {
  assert(service.includes('const contentHash = outboundBodySha256(body)'));
  assert(service.includes('const requestHash = outboundRequestSha256(args[0], args[1], body)'));
  assert(service.includes('const policyVersion = outboundPolicyVersion(previewSession)'));
  assert(service.includes('wasOutboundPreviewConfirmed(taskId, contentHash, requestHash, policyVersion)'));
  assert(service.includes('requestOutboundPreviewApproval({'));
  assert(service.includes('planOutboundPreviewBinding(previewSession.approvedScopes, candidate)'));
  assert(service.includes("bindingPlan.mode === 'auto_bind' && coverageIssues.length === 0"));
  assert(service.includes('AuditActionCode.OUTBOUND_PREVIEW_AUTO_BOUND'));
  assert.match(service, /detail\.content_sha256 === contentHash[\s\S]*detail\.request_sha256 === requestHash[\s\S]*detail\.policy_version === policyVersion/);
  assert(service.includes('matchesOutboundRequestApproval(requestHash, preview)'));
});

check('策略或内容改变后不会命中旧确认，策略在预览期间变化会阻断', () => {
  assert.match(service, /detail\.policy_version === policyVersion/);
  assert(service.includes('outboundPolicyVersion(previewSession) !== policyVersion'));
  assert(service.includes('outboundBodySha256(body) !== contentHash'));
  assert(service.includes('outboundRequestSha256(args[0], args[1], body) !== requestHash'));
});

check('新分析中完全相同的历史首个请求仍需确认并提示一致；新目的地/新增别名展开清单', () => {
  assert(ui.includes("t('与上次确认的预览一致')"));
  assert(ui.includes("var previewDetailsOpen = request.previously_confirmed && !requiresNewScopeReview && coverageIssues.length === 0 ? '' : ' open'"));
  assert(ui.includes("request.binding_reason === 'new_destination' || request.binding_reason === 'new_aliases'"));
  assert.strictEqual((ui.match(/'<details' \+ previewDetailsOpen/g) || []).length, 5,
    '请求体、请求头、身份映射、字段映射和本地上下文都应遵守预览展开状态');
});

console.log(`[TC68-C4-OUTBOUND-RETRY-PREVIEW] 通过 ${passed.length} 项`);
passed.forEach(name => console.log(`  ✓ ${name}`));
if (failed.length) {
  console.error(`[TC68-C4-OUTBOUND-RETRY-PREVIEW] 失败 ${failed.length} 项`);
  failed.forEach(message => console.error(`  ✗ ${message}`));
}
process.exitCode = failed.length ? 1 : 0;
