'use strict';

/* W3-2 Q-106: actual renderer entry points + registered retry handlers. IPC and DOM
 * boundaries are isolated; no Electron main, industrial data, or disk database.
 * --with-shared additionally validates the two changes integrated by the shared-file owner. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');
const ok = (data) => ({ ok: true, data });
const bad = { ok: false, errorMsg: 'fixture-private-error' };
const element = () => ({ innerHTML: '', isConnected: true, querySelector: () => null });
const escape = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const t = (s, args = {}) => s.replace(/\{(\w+)\}/g, (m, k) => k in args ? String(args[k]) : m);
const action = (name) => 'data-action="' + name + '"';
action.on = (_event, name) => action(name);
const assertRetry = (html, name, text = '读取失败') => {
  assert.ok(html.includes(text) && html.includes(action(name)) && html.includes('重试'), html.slice(0, 250));
  assert.ok(!html.includes(bad.errorMsg), '不将 IPC 错误内部细节渲染给用户');
};
const findings = (n = 0) => ({ findings: [], counts: { total: n, critical: n, high: 0, medium: 0, muted: 0 }, total: 0 });
const rejected = () => { throw new Error(bad.errorMsg); };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function boot(file, api, opts = {}) {
  const content = element();
  const nodes = { ...opts.nodes };
  const actions = {};
  const c = {
    api, t, escapeHtml: escape, taskTypeLabels: {},
    document: { getElementById: (id) => nodes[id] || null, addEventListener() {} },
    getPageContentEl: () => content,
    ensureFieldMeta: async () => {},
    isOperatorRole: () => false,
    showSkeleton: (el) => { el.innerHTML = '<loading/>'; },
    gwAction: action,
    gwRegisterActions: (newActions) => Object.assign(actions, newActions),
    gwEmpty: ({ title, desc = '', action: a = '' }) => '<h3>' + escape(title) + '</h3><p>' + escape(desc) + '</p>' + a,
    gwToolbar: ({ count, filters, actions: a }) => '<span data-test-count="' + count + '"></span>' + [...filters, ...a].join(''),
    icon: () => '',
    formatUtcDate: (s) => s || '',
    showToast: () => {},
    GwProcessName: { ensure: async () => {}, name: String },
    ...opts.globals
  };
  c.window = c;
  if (file) vm.runInNewContext(read('pages/' + file), c, { filename: file });
  return { c, action: actions, content, nodes };
}

const cases = [];
function test(name, fn) { cases.push([name, fn]); }

function bootProjectList(listProjects) {
  const detailReads = [];
  const env = boot(null, { scaleup: {
    listProjects,
    getProject: async id => { detailReads.push(id); return ok({ id, name: '合成项目' }); },
  } }, { globals: {
    currentUserInfo: { id: 7 }, currentPage: 'page-scaleup-center',
    _runtimeMode: 'PRODUCTION', gwApiErr: () => '',
    gwEmptyState: o => o.title + o.actions.map(a => a.label).join(''),
  } });
  for (const file of ['feature-page-modules.js', 'scaleup-api.js', 'scaleup-state.js', 'page-scaleup-center.js']) {
    vm.runInNewContext(read('pages/' + file), env.c, { filename: file });
  }
  env.c._scaleupRenderDetail = detail => '已选择' + detail.id;
  return { ...env, detailReads };
}

test('放大项目：拒绝、失败或损坏的列表不引导新建；真正空列表保留引导', async () => {
  const { c, action, content, detailReads } = bootProjectList(rejected);
  for (const result of [rejected, bad, null, {}, ok(null), ok([null]), ok([{ id: 1 }])]) {
    c._scaleupProjectId = result === rejected ? null : 41;
    c.api.scaleup.listProjects = typeof result === 'function' ? result : async () => result;
    await c.renderScaleupCenter();
    assertRetry(content.innerHTML, 'scaleup.retryProjectList');
    assert.doesNotMatch(content.innerHTML, /暂无放大项目|去新建项目|scaleup.showProjectModal|打开演示/);
  }
  c.api.scaleup.listProjects = async () => ok([]);
  await action['scaleup.retryProjectList']();
  assert.match(content.innerHTML, /暂无放大项目/);
  assert.match(content.innerHTML, /去新建项目/);
  assert.doesNotMatch(content.innerHTML, /读取失败|打开演示/);
  assert.deepEqual(detailReads, [], '列表不可用或为空时，不用旧选择请求详情');
});

test('放大项目：重试保留选择；迟到响应不能覆盖新列表及其他页面', async () => {
  const { c, action, content, detailReads } = bootProjectList(async () => bad);
  c._scaleupProjectId = 42;
  await c.renderScaleupCenter();
  assertRetry(content.innerHTML, 'scaleup.retryProjectList');
  let resolve;
  c.api.scaleup.listProjects = () => new Promise(done => { resolve = done; });
  const slow = action['scaleup.retryProjectList']();
  c.api.scaleup.listProjects = async () => ok([{ id: 41, name: '样本甲' }, { id: 42, name: '样本乙' }]);
  await c.renderScaleupCenter();
  resolve(bad);
  await slow;
  assert.match(content.innerHTML, /样本乙/);
  assert.match(content.innerHTML, /已选择42/);
  assert.doesNotMatch(content.innerHTML, /读取失败/);
  assert.deepEqual(detailReads, [42]);
  const previous = content.innerHTML;
  c.api.scaleup.listProjects = async () => bad;
  const late = c.renderScaleupCenter();
  c.getPageContentEl = () => element();
  await late;
  assert.equal(content.innerHTML, previous);
});

test('审计外发日志：IPC拒绝不说暂无；点重试后真正的空列表才显示空', async () => {
  const env = boot('page-audit-center.js', {
    audit: {
      listDesensitizationRules: async () => [],
      listStrategyTemplates: async () => [],
      listTemplateActivations: async () => [],
      listExternalCallAudits: rejected,
    }
  }, { globals: { auditCenterTab: 'audits', auditLogSubTab: 'external', auditLogPage: 1 } });
  await env.c.renderAuditCenter();
  assertRetry(env.content.innerHTML, 'audit.renderCenter');
  assert.doesNotMatch(env.content.innerHTML, /暂无外发调用记录/);
  env.c.api.audit.listExternalCallAudits = async () => ({ audits: [], total: 0 });
  assert.match(env.content.innerHTML, /外发调用记录/);
  await env.action['audit.renderCenter']();
  assert.match(env.content.innerHTML, /暂无外发调用记录/);
  assert.doesNotMatch(env.content.innerHTML, /读取失败/);
});

test('审计操作日志：失败 envelope、坏响应不冒充为空，重试保留筛选与分页', async () => {
  const calls = [];
  let value = bad;
  const env = boot('page-audit-center.js', { audit: {
    listDesensitizationRules: async () => [],
    listStrategyTemplates: async () => [],
    listTemplateActivations: async () => [],
    listAuditLogs: async (q) => { calls.push(q); return value; },
  } }, { globals: { auditCenterTab: 'audits', auditLogSubTab: 'operation', auditOpLogPage: 3 } });
  env.c._opLogFilters = { operator: 'fixture-user', action: '', start: '', end: '' };
  await env.c.renderAuditCenter();
  assertRetry(env.content.innerHTML, 'audit.renderCenter');
  assert.doesNotMatch(env.content.innerHTML, /暂无操作日志/);
  value = ok({ total: 0 });
  await env.action['audit.renderCenter']();
  assertRetry(env.content.innerHTML, 'audit.renderCenter');
  value = { logs: [], total: 0 };
  await env.action['audit.renderCenter']();
  assert.match(env.content.innerHTML, /暂无操作日志/);
  assert.ok(calls.every((call) => call.operator_name === 'fixture-user' && call.offset === 36));
});

test('沙盘：读取沙箱失败不提示启动沙箱；两个列表分别失败、恢复及真空', async () => {
  const env = boot('page-training-center.js', {
    sandbox: { getStatus: async () => bad },
    task: { list: rejected },
    training: { listSessions: async () => ok([{ id: 5, scenario: { task_code: 'FIXTURE', task_name: '隔离演练' } }]) },
  }, { globals: {
    currentUserInfo: { id: 7, role: 'operator' }, currentPage: 'page-training-center',
    _sandboxActive: false, _runtimeMode: 'DEMO',
  } });
  await env.c.renderTrainingCenter();
  assertRetry(env.content.innerHTML, 'training.refresh');
  assert.doesNotMatch(env.content.innerHTML, /进入沙箱模式并重启/);
  env.c.api.sandbox.getStatus = async () => ok({ active: false });
  await env.action['training.refresh']();
  assert.match(env.content.innerHTML, /进入沙箱模式并重启/);
  env.c._sandboxActive = true;
  env.c.api.sandbox.getStatus = async () => ok({ active: true });
  await env.action['training.refresh']();
  assertRetry(env.content.innerHTML, 'training.refresh');
  assert.match(env.content.innerHTML, /隔离演练/);
  assert.doesNotMatch(env.content.innerHTML, /开始沙盘演练/);
  env.c.api.task.list = async () => ({ tasks: [{ id: 5, task_code: 'TASK-5', task_name: '测试任务' }] });
  env.c.api.training.listSessions = async () => bad;
  await env.action['training.refresh']();
  assertRetry(env.content.innerHTML, 'training.refresh');
  assert.match(env.content.innerHTML, /TASK-5/);
  assert.doesNotMatch(env.content.innerHTML, /隔离演练/);
  env.c.api.task.list = async () => ({ tasks: [] });
  env.c.api.training.listSessions = async () => ok([]);
  await env.action['training.refresh']();
  assert.match(env.content.innerHTML, /暂无可用任务/);
  assert.match(env.content.innerHTML, /最近演练.*暂无数据/);
  assert.doesNotMatch(env.content.innerHTML, /读取失败|TASK-5|隔离演练|data-action="training.start"/);
});

test('沙盘：用户退出、离开页面、沙箱状态不一致或正式模式均不读取演练列表', async () => {
  let statuses = 0, lists = 0;
  const env = boot('page-training-center.js', {
    sandbox: { getStatus: async () => { statuses++; return ok({ active: true }); } },
    task: { list: async () => { lists++; return { tasks: [] }; } },
    training: { listSessions: async () => { lists++; return ok([]); } },
  }, { globals: {
    currentUserInfo: null, currentPage: 'page-training-center',
    _sandboxActive: true, _runtimeMode: 'DEMO',
  } });
  await env.c.renderTrainingCenter();
  env.c.currentUserInfo = { id: 7, role: 'operator' };
  env.c.currentPage = 'page-dashboard';
  await env.c.renderTrainingCenter();
  assert.equal(statuses, 0);
  env.c.currentPage = 'page-training-center';
  for (const [active, mode] of [[false, 'DEMO'], [true, 'PRODUCTION']]) {
    env.c._sandboxActive = active;
    env.c._runtimeMode = mode;
    env.content.innerHTML = '';
    await env.c.renderTrainingCenter();
    assertRetry(env.content.innerHTML, 'training.refresh');
    assert.equal(lists, 0);
  }
});

test('待办：失败不显示 0、空态或批处置；同筛选重试返回真空后才显示无发现', async () => {
  const host = element(), toolbar = element();
  const calls = [];
  let value = bad;
  const env = boot('page-attention-center.js', { attention: { getOutstanding: async (query) => { calls.push(query); return value; } } },
    { nodes: { attnContent: host, attnToolbarHost: toolbar } });
  env.c._attnFilter.severity = 'critical';
  await env.c.renderAttentionCenter();
  assertRetry(host.innerHTML, 'attn.retryRead');
  assert.doesNotMatch(host.innerHTML + toolbar.innerHTML, /当前无待办发现|data-test-count="0"|attn.bulkHandle/);
  assert.equal(env.c._attnCache, null);
  value = ok(findings());
  await env.action['attn.retryRead']();
  assert.match(host.innerHTML, /当前无待办发现/);
  assert.match(toolbar.innerHTML, /data-test-count="0"/);
  assert.ok(calls.every((q) => q.severity === 'critical'));
});

test('待办：更早请求迟到的成功空结果不能盖过最新读取失败', async () => {
  const host = element();
  let complete;
  const env = boot('page-attention-center.js', { attention: { getOutstanding: () => new Promise((r) => { complete = r; }) } },
    { nodes: { attnContent: host, attnToolbarHost: element() } });
  const older = env.c.renderAttentionCenter();
  await nextTurn();
  env.c.api.attention.getOutstanding = async () => ok({ findings: [], counts: {} });
  await env.action['attn.retryRead']();
  complete(ok(findings())); await older;
  assertRetry(host.innerHTML, 'attn.retryRead');
  assert.doesNotMatch(host.innerHTML, /当前无待办发现/);
});

test('驾驶舱待办：失败项不显示 0 或“无”，成功项独立可用，一键重试恢复真空', async () => {
  const dashBody = element();
  const env = boot('page-dashboard.js', {
    task: { list: async (q) => !q.task_statuses || q.task_statuses[0] === 'result_generated' ? bad : { tasks: [{}] } },
    dataQuality: { listEvents: async () => ok([]) },
    rule: { countDraftRules: async () => bad },
    experienceDraft: { list: async () => ok({ count: 0, items: [] }) },
    graph: { listProcesses: async () => ok([]) },
    attention: { getOutstanding: async () => ok({ findings: [], counts: {} }) },
  }, { nodes: { dashBody }, globals: { isOperatorRole: () => true } });
  await env.c._loadDashboard();
  assertRetry(dashBody.innerHTML, 'dash.retryRead', '暂不可用');
  assert.match(dashBody.innerHTML, /data-todo-kind="decision" data-todo-count=""/);
  assert.match(dashBody.innerHTML, /data-todo-kind="feedback" data-todo-count="1"/);
  assert.match(dashBody.innerHTML, /data-todo-kind="draft_rule" data-todo-count=""/);
  assert.doesNotMatch(dashBody.innerHTML, /当前无待办发现|在办任务 0/);
  env.c.api.task.list = async () => ({ tasks: [] });
  env.c.api.rule.countDraftRules = async () => ok({ count: 0 });
  env.c.api.attention.getOutstanding = async () => ok(findings());
  await env.action['dash.retryRead']();
  assert.match(dashBody.innerHTML, /data-todo-kind="decision" data-todo-count="0"/);
  assert.match(dashBody.innerHTML, /当前无待办发现/);
  assert.doesNotMatch(dashBody.innerHTML, /dash.retryRead/);
});

test('回执：读取失败不引导导入，确认空后才显示导入；详情失败可原位重试', async () => {
  const host = element();
  const receipts = [{ batch_id: 14, file_name: 'case-14.csv' }];
  const env = boot('data-gateway/pipeline-shell.js', {
    historian: { listBatches: rejected },
    pipeline: { getState: async () => bad },
  });
  await env.c.GwPipelineShell.render(host);
  assertRetry(host.innerHTML, 'ps.reloadReceipts', '导入回执列表读取失败');
  assert.doesNotMatch(host.innerHTML, /尚无导入回执|导入时序文件/);
  env.c.api.historian.listBatches = async () => ok([]);
  await env.action['ps.reloadReceipts']();
  assert.match(host.innerHTML, /尚无导入回执|导入时序文件/);
  env.c.api.historian.listBatches = async () => ok(receipts);
  await env.action['ps.reloadReceipts']();
  assertRetry(host.innerHTML, 'ps.reloadReceipts', '无法读取该回执的流水线状态');
  env.c.api.pipeline.getState = async (id) => {
    assert.equal(id, 14);
    return ok({ receipt: { batchId: id, fileName: 'case-14.csv', unresolvedExceptionCount: 0 }, steps: [], linkedProductionBatches: [] });
  };
  await env.action['ps.reloadReceipts']();
  assert.match(host.innerHTML, /case-14.csv/);
  assert.doesNotMatch(host.innerHTML, /无法读取/);
});

if (process.argv.includes('--with-shared')) {
  test('例外队列：同步抛错、坏数值和坏列表在各自的行显示失败，其余行独立；重试恢复真空', async () => {
    const host = element();
    const env = boot('page-data-gateway.js', {
      historian: { listUnmappedTags: rejected, listWindows: async () => ok([{ id: 1 }]) },
      dataQuality: { dashboard: async () => ok({ anomalies: {} }) },
      batchAlignment: { listTaskReviews: async () => ok({ unexpected: [] }) },
    }, { nodes: { dgTabContent: host } });
    env.c._dgActiveTab = 'exceptions';
    await env.c._dgRenderExceptionsTab();
    assert.equal((host.innerHTML.match(/读取失败/g) || []).length, 3);
    assert.match(host.innerHTML, /待确认稳态窗.*>1<\/span>/);
    assert.doesNotMatch(host.innerHTML, /当前没有待补录位号|当前范围内没有阻断或严重质量事件|当前没有需要人工复核/);
    assertRetry(host.innerHTML, 'dg.switchTab');
    env.c.api.historian.listUnmappedTags = async () => ok([]);
    env.c.api.dataQuality.dashboard = async () => ok({ anomalies: { major: 0, critical: 0 } });
    env.c.api.batchAlignment.listTaskReviews = async () => ok([]);
    // Actual registered action; isolate unrelated tab-routing at its hand-off.
    env.c.dgSwitchTab = (tab) => {
      assert.equal(tab, 'exceptions');
      return env.c._dgRenderExceptionsTab();
    };
    env.action['dg.switchTab']('exceptions');
    await nextTurn();
    assert.match(host.innerHTML, /当前没有待补录位号/);
    assert.doesNotMatch(host.innerHTML, /读取失败/);
  });
  test('顶栏待办：失败/畸形都显示未知，不进入清零态；恢复成功才显示0', async () => {
    const attrs = new Set(['is-clear']);
    const n = { textContent: '0' };
    const badge = { title: '', setAttribute() {}, removeAttribute() {}, classList: {
      add: (...v) => v.forEach((x) => attrs.add(x)), remove: (...v) => v.forEach((x) => attrs.delete(x)) } };
    const env = boot(null, { attention: { getOutstanding: async () => bad } },
      { nodes: { attnBadge: badge, attnBadgeCount: n } });
    const app = read('app.js');
    const from = app.lastIndexOf('\n', app.indexOf('window.refreshAttentionBadge = ')-2) + 1;
    const to = app.indexOf('// 全局：刷新状态栏动态项', from);
    assert.ok(from >= 0 && to > from);
    vm.runInNewContext(app.slice(from, to), env.c, { filename: 'app.js:refreshAttentionBadge' });
    await env.c.refreshAttentionBadge();
    assert.equal(n.textContent, '—');
    assert.equal(attrs.has('is-clear'), false);
    assert.match(badge.title, /读取失败/);
    env.c.api.attention.getOutstanding = async () => ok(findings());
    await env.c.refreshAttentionBadge();
    assert.equal(n.textContent, '0');
    assert.equal(attrs.has('is-clear'), true);
  });
}

(async () => {
  let errors = 0;
  for (const [name, fn] of cases) {
    try { await fn(); console.log('  ok ' + name); }
    catch (error) { errors++; console.error('  FAIL ' + name + '\n' + error.stack); }
  }
  console.log('Q-106 renderer read states: ' + (cases.length - errors) + '/' + cases.length + ' passed');
  if (errors) process.exitCode = 1;
})();
