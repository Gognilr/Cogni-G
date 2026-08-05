'use strict';

/** V6.3 R2 窄门：现有决策中心必须消费真实 decisionPipeline，并 fail-closed 渲染六步。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const pagePath = path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js');
const source = fs.readFileSync(pagePath, 'utf8');

for (const method of ['start', 'get', 'cancel', 'retry']) {
  assert.match(source, new RegExp(`window\\.api\\.decisionPipeline\\.${method}\\s*\\(`), `页面必须调用 decisionPipeline.${method}`);
}
assert.match(source, /body \+= _renderDecisionPipelinePanel\(taskId, taskObj, recs, mlPredRaw\)/, '流水线必须嵌入现有决策详情');
assert.doesNotMatch(source, /window\.open\([^)]*decision|renderParallelDecisionCenter/, '不得新建平行决策中心');
assert.match(source, /权限、版本、证据与安全结论由主进程重新核验/, '页面必须声明 renderer 不是授权边界');

let registered = null;
const escapeHtml = value => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const sandbox = {
  console,
  window: { crypto: { subtle: {} } },
  document: { getElementById: () => null },
  TextEncoder,
  Uint8Array,
  setTimeout,
  clearTimeout,
  t: (key, vars) => String(key).replace(/\{(\w+)\}/g, (_, name) => vars && vars[name] != null ? String(vars[name]) : `{${name}}`),
  icon: () => '',
  escapeHtml,
  gwAction: (name, arg) => `data-action="${escapeHtml(name)}" data-arg="${escapeHtml(arg)}"`,
  gwRegisterActions: actions => { registered = actions; },
  fieldUnit: () => '',
  showToast: () => {},
};
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: pagePath });

assert(registered, '页面必须注册 gwAction action registry');
for (const action of ['dec.pipelineStart', 'dec.pipelineRefresh', 'dec.pipelineCancel', 'dec.pipelineRetry']) {
  assert.strictEqual(typeof registered[action], 'function', `${action} 必须通过 gwRegisterActions 注册`);
}

const stepOutputs = {
  O1_CONSTRAINTS: { status: 'READY' },
  O2_ADMISSION: { decisions: [{ status: 'ACCEPTED', reason_codes: [] }, { status: 'REJECTED', reason_codes: ['<unsafe-reason>'] }] },
  O3_ROBUST: { retained_count: 1, considered_count: 2, rejected: [{ reason_codes: ['LOW_MARGIN'] }] },
  O4_STRESS: { candidate_count: 1, abandoned_candidate_ids: [], independent_ml_recalculation: false, candidate_results: [] },
  O5_SHIELD: { status: 'REVIEW_REQUIRED', direct_control_allowed: false, reason_codes: ['HUMAN_APPROVAL_PENDING'] },
  C6_RECEIPT: { receipt_id: 'receipt-ui-1' },
};
const completed = {
  run_id: 'dpr-ui-contract', status: 'COMPLETED', receipt_id: 'receipt-ui-1', failure_code: null,
  steps: Object.keys(stepOutputs).map(step => ({ step, status: 'PASSED', output_sha256: 'a'.repeat(64), output: stepOutputs[step] })),
};
sandbox._decisionPipelineUi[7] = { state: completed, error: '<script>must-escape</script>' };
const html = sandbox._renderDecisionPipelinePanel(7, { task_name: 'R2 task' }, [], null);

for (const step of ['O1', 'O2', 'O3', 'O4', 'O5', 'C6']) assert(html.includes(step), `必须渲染 ${step} 状态`);
for (const label of ['候选漏斗', '压力结论', '安全盾', '拒绝原因', '收据标识']) assert(html.includes(label), `必须渲染 ${label}`);
assert(html.includes('receipt-ui-1'), '必须渲染 C6 收据标识');
assert(html.includes('流水线已安全阻断'), '错误必须以 fail-closed 安全阻断提示呈现');
assert(!html.includes('<script>must-escape</script>'), '错误文本必须 escapeHtml');
assert(!html.includes('<unsafe-reason>'), '拒绝原因必须 escapeHtml');
assert(html.includes('&lt;unsafe-reason&gt;'), '转义后的拒绝原因必须可见');

console.log('V6.3 R2 decision UI contract: real API/actions/six steps/fail-closed passed');
