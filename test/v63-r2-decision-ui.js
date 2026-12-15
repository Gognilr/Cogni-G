'use strict';

/** V6.3 R2 窄门：正式详情只读；原 R2 维护合同及六步失败状态仍须独立验证。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const pagePath = path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js');
const source = fs.readFileSync(pagePath, 'utf8');
const pipelineSource = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'pipeline.ts'), 'utf8');
const preloadSource = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
const pipelineOptionsSource = pipelineSource.slice(
  pipelineSource.indexOf("ipcMain.handle('decisionPipeline:options'"),
  pipelineSource.indexOf("ipcMain.handle('decisionPipeline:start'"),
);

for (const method of ['options', 'start', 'get', 'cancel', 'retry']) {
  assert.match(source, new RegExp(`window\\.api\\.decisionPipeline\\.${method}\\s*\\(`), `页面必须调用 decisionPipeline.${method}`);
}
assert.match(preloadSource, /decisionPipeline:options/, 'preload 必须暴露只读 decisionPipeline:options');
assert(pipelineOptionsSource.length > 0, 'pipeline registrar 必须注册 options handler');
assert.match(pipelineOptionsSource, /ctx\.requireAuth\(\)[\s\S]*ctx\.assertTaskAccess\(parsed\.data\.task_id\)/, 'options 必须先认证并验证任务访问');
assert.match(pipelineOptionsSource, /s\.snapshot_status='VALID'/, 'options 只能返回 VALID 生产证据清单');
assert.match(pipelineOptionsSource, /ctx\.assertEntityAccess\('run_manifest', manifest\.id, 'execute'\)/, '每个清单必须经过 entity-access-guard execute');
assert.match(pipelineOptionsSource, /status IN \('active','approved'\)/, '模型必须限制为 active/approved');
assert.match(pipelineOptionsSource, /DECISION_PIPELINE_OPTIONS_UNAVAILABLE/, '未知和越权任务必须使用统一不泄露错误');
assert.match(pipelineOptionsSource, /getLatestForManifest\(manifest\.id\)/, 'options 必须使用编排器审计重放一致恢复流水线状态');
assert.match(pipelineOptionsSource, /active_run: activeRun/, 'options 必须把最近状态交给页面做 RUNNING/FAILED/CANCELLED 恢复');
assert.match(source, /active_run/, 'renderer 必须消费主进程返回的 active_run');
// R48 supersedes the placement requirement, not the maintenance IPC contract.
const detail = source.slice(source.indexOf('window.viewDecisionDetail ='), source.indexOf('window._currentDecisionTaskId = null;', source.indexOf('window.viewDecisionDetail =')));
assert.match(detail, /window\.renderDecisionLocalComparison\(taskObj, recs, _snapshots, _fetched\[7\]\)/, '正式决策详情仅使用有依据的只读结果');
assert.doesNotMatch(detail, /_renderDecisionPipelinePanel\(|dec\.pipeline(?:Start|Refresh|Cancel|Retry)|decisionPipeline\.(?:start|retry|cancel|get)\s*\(/, '正式详情不展示或调用手工流水线');
assert.match(source, /<select id="decisionPipelineManifest"/, 'manifest 必须使用安全下拉而非手填 ID');
assert.match(source, /<select id="decisionPipelineModel"/, 'model 必须使用安全下拉而非手填 ID');
assert.doesNotMatch(source, /<input id="decisionPipeline(?:Manifest|Model)"/, '不得保留 manifest/model 手填输入框');
assert.match(source, /id="decisionTaskSelector"/, '决策中心必须提供授权任务/批次选择器');
assert.match(source, /gwAction\.on\('change', 'dec\.selectTask'\)/, '授权任务/批次选择器必须走委托 action');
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
  showToast: () => {},
};
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
// V6.7 D2：页面现在把枚举人语交给 src/renderer/human-labels.js（唯一注册表），
// 真实运行时由 index.html 在 app.js 之前加载。本沙箱必须**真的把它加载进来**，
// 而不是 stub 掉——stub 会让"页面显示的是人语还是裸枚举"这件事在门里不可见。
const labelsPath = path.join(root, 'src', 'renderer', 'human-labels.js');
vm.runInContext(fs.readFileSync(labelsPath, 'utf8'), sandbox, { filename: labelsPath });
assert.strictEqual(typeof sandbox.window.HumanLabels?.enumLabel, 'function', 'human-labels.js 必须在页面之前挂上 window.HumanLabels');
vm.runInContext(source, sandbox, { filename: pagePath });

assert(registered, '页面必须注册 gwAction action registry');
for (const action of ['dec.pipelineStart', 'dec.pipelineRefresh', 'dec.pipelineCancel', 'dec.pipelineRetry', 'dec.selectTask']) {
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
sandbox._decisionPipelineUi[7] = {
  state: completed,
  error: '<script>must-escape</script>',
  options: {
    manifests: [{ id: 101, model_version: 'model-v1', evidence_snapshot_id: 'snapshot-v1' }],
    models: [{ id: 202, model_version: 'model-v1', status: 'active' }],
  },
};
const html = sandbox._renderDecisionPipelinePanel(7, { task_name: 'R2 task' }, [], null);

for (const step of ['O1', 'O2', 'O3', 'O4', 'O5', 'C6']) assert(html.includes(step), `必须渲染 ${step} 状态`);
for (const label of ['候选漏斗', '压力结论', '安全盾', '拒绝原因', '收据标识']) assert(html.includes(label), `必须渲染 ${label}`);
assert(html.includes('receipt-ui-1'), '必须渲染 C6 收据标识');
assert(html.includes('流水线已安全阻断'), '错误必须以 fail-closed 安全阻断提示呈现');
assert(!html.includes('<script>must-escape</script>'), '错误文本必须 escapeHtml');
assert(!html.includes('<unsafe-reason>'), '拒绝原因必须 escapeHtml');
assert(html.includes('&lt;unsafe-reason&gt;'), '转义后的拒绝原因必须可见');
assert(html.includes('<select id="decisionPipelineManifest"'), '必须渲染 manifest selector');
assert(html.includes('<select id="decisionPipelineModel"'), '必须渲染 model selector');
assert(html.includes('snapshot-v1'), 'manifest selector 必须展示主进程返回的证据快照');

// Z1 ㉟：没有可执行清单/已上岗模型、也从没跑过时，整块收成一行可展开说明——
// 不再把九个输入框和六个「等待主进程权威结果」摆在专家面前（V6.8 R1 云端分析不依赖本地模型）。
sandbox._decisionPipelineUi[8] = { options: { manifests: [], models: [] } };
const idle = sandbox._renderDecisionPipelinePanel(8, { task_name: 'cloud task' }, [{ action_target_code: 'x', current_value_at_proposal: 5.58 }], null);
assert(idle.startsWith('<details') && idle.includes('id="decisionPipelinePanel"'), '无运行条件时应收成 details 一行');
assert(idle.includes('决策流水线未启用'), '一行说明必须点明「未启用」及原因');
assert(!idle.includes('decisionPipelineManifest') && !idle.includes('等待主进程权威结果') && !idle.includes('O1'), '无运行条件时不得再渲染下拉框与六步');
// 有运行条件时照旧完整渲染，且当前值取建议落库时冻结的 current_value_at_proposal
sandbox._decisionPipelineUi[9] = { options: sandbox._decisionPipelineUi[7].options };
const ready = sandbox._renderDecisionPipelinePanel(9, { task_name: 'ready task' }, [{ action_target_code: 'x', current_value_at_proposal: 5.58 }], null);
assert(ready.includes('<select id="decisionPipelineManifest"') && /id="decisionPipelineFrom"[^>]*value="5\.58"/.test(ready), '当前值应取 current_value_at_proposal');
assert(ready.includes('未启动') && !ready.includes('等待主进程权威结果'), '从未启动的步骤应显示「未启动」');

console.log('V6.3 R2 decision UI contract: real API/actions/six steps/fail-closed passed');
