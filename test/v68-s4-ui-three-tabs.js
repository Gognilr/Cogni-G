'use strict';

/**
 * V6.8 S4-2c（R24 / S4 方案 §5、§6.1 ui-three-tabs 行）· 放大推演界面 7 → 3 页签。
 *
 * 在 vm 沙箱里加载**真实**的 ui-components / scaleup-api / scaleup-state / page-scaleup-center 渲染层源码（只桩 DOM、window.api、
 * 提示与弹层），渲染真实的 HTML、并通过真实的 gwAction 委托（捕获 document 监听器）触发点击 / 变更。
 *
 * 正向：
 *   ① 页签集合恰为三个（项目与规模 / 推演 / 报告与实测）；经济开关开启时才多一个经济页签，关闭时经济渲染函数一次都不被调用；
 *   ② 项目与规模页：旧驾驶舱并入只读摘要 + 三级档案 + 字段对应入口卡；字段对应弹层先摆有疑问的、已确认的折叠；
 *   ③ 推演页：新建向导（起始级 / 基准任务 / 目标级）+ 就绪清单 + 任务列表；满足条件才可「开始推演」，建任务后直接走 window.startTaskAnalysis；
 *      旧推演向导 / 族速览 / 推演记录 / 风险 / 拓扑差异 / 机理校核收进折叠区「历史推演（旧）」，默认收起（收起时旧接口一次都不空跑）、展开可达；
 *   ④ 报告与实测页：逐条命中 / 偏离、先验证据、披露语、导出；录入实测入口只在决策完成后出现；
 *   ⑤ 入口只在 featureVisible('scaleup') 时出现（菜单项与页面容器都带 data-feature="scaleup"，路由表指向同一个键）。
 * 仍须挡住：
 *   ⑥ 被合并的旧页签键（驾驶舱 / 三级档案 / π / 推演记录 / 风险 / 拓扑差异 / 机理校核）一律不可达：切换后落在三个新页签之一；经济页签在开关关闭时不可达；
 *   ⑦ 不露字段编码 / 裸 JSON；任务名等用户文本一律转义；没有内联 JS。
 * 变异反例见 docs/V6.8/取证/运行产物/S4-2c-*。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const rendererDir = path.join(root, 'src', 'renderer');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const read = rel => fs.readFileSync(path.join(rendererDir, rel), 'utf8');

// ── 沙箱 ──────────────────────────────────────────────────────────────────────────────
function makeSandbox() {
  const els = {};
  const listeners = {};
  const toasts = [];
  const calls = { startTaskAnalysis: [], viewTaskDetail: [], create: [], assess: [], basis: [], renders: 0, legacyApis: [] };
  const mkEl = (id, extra) => Object.assign({
    id, value: '', innerHTML: '', textContent: '', disabled: false, style: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild() {}, addEventListener() {}, removeEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
    setAttribute() {}, getAttribute() { return null; }, closest() { return null; }, insertBefore() {}, remove() {},
  }, extra || {});
  const ctx = {
    currentUserInfo: { id: 7 }, currentPage: 'page-scaleup-center',
    console, setTimeout: () => 0, clearTimeout() {},
    formatUtcDate: value => String(value || ''), // Isolated host; real UTC formatting has its own T20 gate.
    navigator: { userAgent: 'node' }, localStorage: { getItem() { return null; }, setItem() {} },
    document: {
      createElement: () => mkEl(''), getElementById: id => els[id] || null,
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }, removeEventListener() {},
      querySelector() { return null; }, querySelectorAll() { return []; }, body: mkEl('body'), documentElement: mkEl('html'), readyState: 'complete',
    },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(`
    var t = function (k, p) { if (p) { Object.keys(p).forEach(function (n) { k = k.split('{' + n + '}').join(String(p[n])); }); } return k; };
    window.t = t;
    var escapeHtml = function (s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); };
    window.escapeHtml = escapeHtml;
    var taskStatusLabels = { draft: '草稿', ready_for_review: '待分析', decision_finalized: '决策已定', result_generated: '结果已生成' };
  `, ctx);
  for (const f of ['pages/ui-icons.js', 'pages/ui-components.js', 'pages/feature-page-modules.js', 'pages/scaleup-dashboard-contract.js',
    'pages/scaleup-api.js', 'pages/scaleup-state.js', 'pages/scaleup-view.js', 'pages/page-scaleup-center.js']) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  // 页面外壳依赖的全局：全部桩成可观察的
  ctx.moduleEnabled = () => false;
  ctx.isOperatorRole = () => false;
  ctx.showToast = (message, kind) => toasts.push({ message, kind });
  ctx.showModal = () => {}; ctx.closeModal = () => {}; ctx.showConfirmModal = () => {};
  ctx.acquireCapabilityToken = async () => 'tok-1';
  ctx.viewTaskDetail = id => calls.viewTaskDetail.push(id);
  ctx.startTaskAnalysis = id => calls.startTaskAnalysis.push(id);
  ctx.renderScaleupCenter = () => { calls.renders++; };
  ctx.window.gwFieldLabel = code => '字段·' + code;
  ctx.api = ctx.window.api = {
    scaleupDeduction: {
      basisTasks: async p => { calls.basis.push(p); return { ok: true, data: [{ id: 11, task_name: '草稿基准<b>任务</b>', task_status: 'draft', created_at: '2026-10-01 10:00:00' }] }; },
      assess: async p => { calls.assess.push(p); return ctx.__assessResult || { ok: true, data: { ready: true, blocks: [], notes: ['起始级有 1 个字段没有对应关系，本次分析没有使用它们'], scale_ratio: 37.0, extrapolation_exceeded: true, plan: { carried: [{ from_field_code: 'secret_from_code' }, { from_field_code: 'secret_from_code2' }] } } }; },
      create: async (p, token) => { calls.create.push({ p, token }); return ctx.__createResult || { ok: true, data: { task_id: 42, reused: false } }; },
      list: async () => ({ ok: true, data: ctx.__list || [] }),
      report: async () => ({ ok: true, data: ctx.__reports || [] }),
      exportReport: async () => ({ ok: true, data: { html: '<p>x</p>', file_name: 'f' } }),
    },
    scaleup: {
      listProjects: async () => ({ ok: true, data: [] }),
      listFieldMappings: async () => ({ ok: true, data: ctx.__mappings }),
      listBasisTasks: async () => { calls.legacyApis.push('listBasisTasks'); return { ok: true, data: [] }; },
      listRuns: async () => { calls.legacyApis.push('listRuns'); return { ok: true, data: [] }; },
    },
    report: { exportPdf: async () => ({ ok: true, filePath: 'x' }), exportDoc: async () => ({ ok: true, filePath: 'x' }) },
  };
  const el = (id, extra) => (els[id] = mkEl(id, extra));
  // 点击 / 变更：按渲染出的 data-action 属性在真实委托里分发
  const fire = (html, action, eventType = 'click') => {
    const m = new RegExp('<[^>]*data-action="' + action.replace(/\./g, '\\.') + '"[^>]*>').exec(html);
    assert.ok(m, `渲染结果里找不到 action ${action}`);
    const tag = m[0];
    const attr = n => { const mm = new RegExp(n + '="([^"]*)"').exec(tag); return mm ? mm[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null; };
    const node = { getAttribute: n => attr(n), closest() { return node; }, value: '' };
    const fns = listeners[eventType] || [];
    assert.ok(fns.length > 0, `没有 ${eventType} 委托监听器`);
    fns.forEach(fn => fn({ target: node }));
  };
  const run = code => vm.runInContext(code, ctx);
  return { ctx, els, el, fire, run, toasts, calls, mkEl };
}

const tabKeys = html => [...html.matchAll(/scaleupSwitchTab\(%22(\w+)%22\)/g)].map(m => m[1]);
const DETAIL = { id: 3, name: '项目甲', levels: { lab: { process_code: 'p_lab', scale_basis_json: '{"volume_m3":1}' }, pilot: null, prod: null } };
const render = (s, canManage = true) => { s.ctx.__d = DETAIL; return s.run(`_scaleupRenderDetail(__d, ${canManage})`); };

async function main() {
  // ═══ ① 页签集合 ═══════════════════════════════════════════════════════════════════
  await test('① 页签集合恰为三个：项目与规模 / 推演 / 报告与实测（经济开关关闭）；经济渲染函数一次都不被调用', () => {
    const s = makeSandbox();
    let econCalls = 0;
    s.ctx._scaleupRenderEconomy = () => { econCalls++; return '<div id="econ"></div>'; };
    const html = render(s);
    assert.deepStrictEqual(tabKeys(html), ['project', 'deduce', 'report']);
    for (const label of ['项目与规模', '>推演<', '报告与实测']) assert.ok(html.includes(label), `页签标签 ${label}`);
    for (const gone of ['驾驶舱', '三级档案</button>', '推演记录</button>', '机理校核</button>', '拓扑差异</button>', '经济性']) assert.ok(!new RegExp('role="tab"[^>]*>' + gone.replace('<', '').replace('>', '')).test(html) || gone.includes('三级档案'), `旧页签 ${gone} 不应是页签`);
    s.run("_scaleupTab = 'economy'");
    const html2 = render(s);
    assert.ok(!html2.includes('id="econ"'), '经济开关关闭：即便状态指向 economy 也不渲染经济页签');
    assert.strictEqual(econCalls, 0);
    // 开关开启：多一个经济页签（本批不动它），其余三个不变
    s.ctx.moduleEnabled = key => key === 'economics';
    s.run("_scaleupTab = 'economy'");
    const on = render(s);
    assert.deepStrictEqual(tabKeys(on), ['project', 'deduce', 'report', 'economy']);
    assert.ok(on.includes('id="econ"') && econCalls === 1, '开关开启时经济页签照常渲染');
  });

  // ═══ ⑥ 旧页签键不可达 ═════════════════════════════════════════════════════════════
  await test('⑥ 旧页签键（dashboard / levels / pi / runs / risk / topo / mechanism / economy / 任意未知键）经 scaleupSwitchTab 一律落回三个新页签之一；runs → 推演；经济关闭时 economy 不可达', () => {
    const s = makeSandbox();
    const land = key => { s.ctx.__k = key; s.run('scaleupSwitchTab(__k)'); return s.run('_scaleupTab'); };
    const expected = { dashboard: 'project', levels: 'project', pi: 'project', runs: 'deduce', risk: 'project', topo: 'project', mechanism: 'project', economy: 'project', bogus: 'project', project: 'project', deduce: 'deduce', report: 'report' };
    for (const [key, want] of Object.entries(expected)) assert.strictEqual(land(key), want, `${key} → ${want}`);
    s.run("_scaleupTab = 'risk'");
    assert.deepStrictEqual(tabKeys(render(s)).filter(k => k === 'risk'), [], '渲染时若状态里残留旧键，也不会出现旧页签');
    assert.strictEqual(s.run('_scaleupTab'), 'project', '渲染前把残留旧键归一化');
    // 旧入口 openScaleupProject（驾驶舱族速览点击）现在落在推演页并展开折叠区
    s.run('openScaleupProject = window.openScaleupProject'); // 保证已定义
    s.ctx.switchPage = () => {};
    s.run('window.openScaleupProject(7)');
    assert.strictEqual(s.run('_scaleupTab'), 'deduce');
    assert.strictEqual(s.run('_scaleupLegacyOpen'), true);
    // 源码里没有任何一处再把页签状态设成旧键
    const src = read('pages/page-scaleup-center.js');
    assert.ok(!/_scaleupTab\s*=\s*'(dashboard|levels|runs|pi|risk|topo|mechanism)'/.test(src), '源码里不得再把页签设为旧键');
    assert.ok(!/key:\s*'(dashboard|levels|runs|pi|risk|topo|mechanism)'\s*,\s*label:\s*t\('(驾驶舱|三级档案|推演记录)/.test(src));
  });

  // ═══ ② 项目与规模 ═════════════════════════════════════════════════════════════════
  await test('② 项目与规模页：只读摘要容器（原驾驶舱 + π）+ 三级档案 + 字段对应入口卡；没有新建推演向导与报告', () => {
    const s = makeSandbox();
    s.run("_scaleupTab = 'project'");
    const html = render(s);
    assert.ok(html.includes('id="scaleupDashBox"'), '驾驶舱并入为只读摘要');
    assert.ok(html.includes('项目摘要') && html.includes('三级档案'));
    assert.ok(html.includes('id="suMapFromLevel"') && html.includes('id="suMapToLevel"') && html.includes('scaleup.showFieldMappingModal'), '字段对应入口卡');
    assert.ok(!html.includes('id="suDedFrom"') && !html.includes('id="scaleupReportBox"'));
    assert.ok(!html.includes('scaleupFamilySummaryBox'), '族速览不在项目与规模页（放进历史推演折叠区）');
  });

  await test('② 字段对应弹层：先摆有疑问的（待确认 / 已否决 / 需人工换算），已确认的折叠；没有疑问时给出明确空态', async () => {
    const s = makeSandbox();
    const box = s.el('suMapBody');
    s.el('suMapFromLevel', { value: 'lab' }); s.el('suMapToLevel', { value: 'pilot' });
    s.run("_scaleupDetailCache = { levels: { lab: { process_code: 'p_a' }, pilot: { process_code: 'p_b' } } }");
    s.ctx.__mappings = {
      from_field_codes: [], to_field_codes: [], counts: { CONFIRMED: 2, SUGGESTED: 1, REJECTED: 0 },
      mappings: [
        { id: 1, from_field_code: 'f_sug', to_field_code: 't_sug', mapping_status: 'SUGGESTED', quantity_kind: 'temp' },
        { id: 2, from_field_code: 'f_ok', to_field_code: 't_ok', mapping_status: 'CONFIRMED', quantity_kind: 'temp' },
        { id: 3, from_field_code: 'f_unit', to_field_code: 't_unit', mapping_status: 'CONFIRMED', quantity_kind: 'flow', unit_conversion_note: '单位不同需人工换算' },
      ],
    };
    await s.run('window.scaleupRenderFieldMappingBody()');
    const html = box.innerHTML;
    const detailsAt = html.indexOf('<details');
    assert.ok(detailsAt > 0, '已确认的折叠在 details 里');
    const before = html.slice(0, detailsAt);
    const folded = html.slice(detailsAt);
    assert.ok(before.includes('字段·f_sug') && before.includes('字段·f_unit'), '有疑问的（待确认、需人工换算）在前面');
    assert.ok(!before.includes('字段·f_ok'), '已确认且无疑问的不在前面');
    assert.ok(folded.includes('字段·f_ok') && !folded.includes('字段·f_sug'));
    s.ctx.__mappings = { ...s.ctx.__mappings, mappings: [s.ctx.__mappings.mappings[1]] };
    await s.run('window.scaleupRenderFieldMappingBody()');
    assert.ok(box.innerHTML.includes('没有需要处理的疑问项'), '全部已确认：明确告诉使用者没有待处理项');
  });

  // ═══ ③ 推演页 ═════════════════════════════════════════════════════════════════════
  await test('③ 推演页：新建向导三个下拉 + 就绪清单 + 任务列表 + 折叠区；折叠区默认收起，旧向导 / 族速览 / 旧接口一次都不渲染不调用', () => {
    const s = makeSandbox();
    s.run("_scaleupTab = 'deduce'");
    const html = render(s);
    for (const id of ['suDedFrom', 'suDedBase', 'suDedTo', 'suDedReadiness', 'suDedStartBtn', 'suDedList']) assert.ok(html.includes(`id="${id}"`), `缺 ${id}`);
    assert.ok(/id="suDedStartBtn"[^>]*\sdisabled/.test(html), '条件未核对前「开始推演」不可点');
    assert.ok(html.includes('id="scaleupLegacySection"') && html.includes('历史推演（旧）') && html.includes('aria-expanded="false"'));
    assert.ok(!html.includes('id="suFrom"') && !html.includes('scaleupFamilySummaryBox') && !html.includes('id="suRunBtn"'), '收起时不渲染旧向导 / 族速览');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.legacyApis)), [], '收起时旧接口零调用');
    // 展开：旧向导与四个面板切换可达
    s.run('_scaleupLegacyOpen = true');
    const open = render(s);
    assert.ok(open.includes('aria-expanded="true"') && open.includes('id="suFrom"') && open.includes('scaleupFamilySummaryBox'), '展开后旧推演向导与族速览可达');
    for (const key of ['runs', 'risk', 'topo', 'mechanism']) assert.ok(open.includes('data-action-args="[&quot;' + key + '&quot;]"'), `折叠区面板切换 ${key}`);
    for (const label of ['推演向导与记录', '风险', '拓扑差异', '机理校核']) assert.ok(open.includes(label));
    // 折叠按钮的真实委托：切换状态并重渲
    const s2 = makeSandbox();
    s2.run("_scaleupTab = 'deduce'");
    const h = render(s2);
    s2.fire(h, 'scaleup.toggleLegacy');
    assert.strictEqual(s2.run('_scaleupLegacyOpen'), true);
    assert.strictEqual(s2.calls.renders, 1);
    s2.fire(h, 'scaleup.toggleLegacy');
    assert.strictEqual(s2.run('_scaleupLegacyOpen'), false);
    s2.fire(open, 'scaleup.legacyPanel');
    assert.ok(['runs', 'risk', 'topo', 'mechanism'].includes(s2.run('_scaleupLegacyPanel')));
  });

  await test('③ 就绪清单：条件满足 → 显示倍数 / 可换算个数 / 外推警示、「开始推演」可点；不满足 → 一次列全缺项、按钮不可点；不露字段编码', async () => {
    const s = makeSandbox();
    const readiness = s.el('suDedReadiness'); const start = s.el('suDedStartBtn', { disabled: true });
    s.el('suDedFrom', { value: 'lab' }); s.el('suDedTo', { value: 'pilot' }); s.el('suDedBase', { value: '11' });
    s.run('_scaleupProjectId = 3');
    await s.run('window.scaleupDedAssess()');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.assess)), [{ project_id: 3, from_level: 'lab', to_level: 'pilot', base_task_id: 11 }]);
    assert.ok(readiness.innerHTML.includes('条件已满足') && readiness.innerHTML.includes('放大倍数 37') && readiness.innerHTML.includes('可带入 2 个字段'));
    assert.ok(readiness.innerHTML.includes('超出可信外推范围') && readiness.innerHTML.includes('没有对应关系'));
    assert.ok(!/secret_from_code/.test(readiness.innerHTML), '就绪清单不得露出字段编码');
    assert.strictEqual(start.disabled, false);
    s.ctx.__assessResult = { ok: true, data: { ready: false, blocks: [{ code: 'A', message: '中试级还没有绑定工艺' }, { code: 'B', message: '所选基准任务里还没有任何数值' }], notes: [], plan: null, scale_ratio: null } };
    await s.run('window.scaleupDedAssess()');
    assert.ok(readiness.innerHTML.includes('还差以下几项') && readiness.innerHTML.includes('中试级还没有绑定工艺') && readiness.innerHTML.includes('所选基准任务里还没有任何数值'), '缺项一次列全');
    assert.strictEqual(start.disabled, true);
    // 没选基准任务：不请求、给提示
    s.els.suDedBase.value = '';
    const n = s.calls.assess.length;
    await s.run('window.scaleupDedAssess()');
    assert.strictEqual(s.calls.assess.length, n);
    assert.ok(readiness.innerHTML.includes('请先选一个基准任务'));
  });

  await test('③ 基准任务下拉：草稿也可选，带状态；任务名转义；起始级变化重载并重新核对', async () => {
    const s = makeSandbox();
    const sel = s.el('suDedBase');
    s.el('suDedFrom', { value: 'pilot' }); s.el('suDedTo', { value: 'prod' }); s.el('suDedReadiness'); s.el('suDedStartBtn');
    s.run('_scaleupProjectId = 3');
    await s.run('window.scaleupDedLoadBasis()');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.basis)), [{ project_id: 3, from_level: 'pilot' }]);
    assert.ok(sel.innerHTML.includes('草稿基准&lt;b&gt;任务&lt;/b&gt;') && sel.innerHTML.includes('草稿'), '草稿任务入下拉，名字转义');
    assert.ok(!sel.innerHTML.includes('<b>'));
    assert.strictEqual(sel.disabled, false);
    assert.strictEqual(s.calls.assess.length, 1, '加载完立刻核对一次');
  });

  await test('③ 开始推演：先取 scaleup.edit 令牌建任务，建出后直接走统一入口 window.startTaskAnalysis(taskId)；同一请求重放返回已有任务时只打开不重复分析；失败给出原因不开始分析', async () => {
    const s = makeSandbox();
    s.el('suDedFrom', { value: 'lab' }); s.el('suDedTo', { value: 'pilot' }); s.el('suDedBase', { value: '11' }); s.el('suDedStartBtn'); s.el('suDedList');
    s.run('_scaleupProjectId = 3');
    await s.run('window.scaleupDedStart()');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.create)), [{ p: { project_id: 3, from_level: 'lab', to_level: 'pilot', base_task_id: 11 }, token: 'tok-1' }]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.startTaskAnalysis)), [42]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.viewTaskDetail)), []);
    s.ctx.__createResult = { ok: true, data: { task_id: 42, reused: true } };
    await s.run('window.scaleupDedStart()');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.startTaskAnalysis)), [42], '重放不重复开始分析');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.viewTaskDetail)), [42]);
    s.ctx.__createResult = { ok: false, error: { code: 'X', message: '中试级还没有绑定工艺' } };
    await s.run('window.scaleupDedStart()');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.startTaskAnalysis)), [42], '建任务失败不得开始分析');
    assert.ok(s.toasts.some(x => x.kind === 'error'));
    // 没有基准任务
    s.els.suDedBase.value = '';
    const before = s.calls.create.length;
    await s.run('window.scaleupDedStart()');
    assert.strictEqual(s.calls.create.length, before);
  });

  await test('③ 任务列表：状态 / 方向 / 倍数 / 外推 / 先验证据一行看全；草稿显示「开始分析」；任务名转义；操作员看不到「开始分析」与「开始推演」', async () => {
    const s = makeSandbox();
    const box = s.el('suDedList');
    s.run('_scaleupProjectId = 3');
    s.ctx.__list = [
      { project_id: 3, task_id: 5, task_name: '放大<img src=x onerror=1>', from_level: 'lab', to_level: 'pilot', scale_ratio: 37.123456, extrapolation_exceeded: 1, task_status: 'draft', ml_prior_status: null },
      { project_id: 3, task_id: 6, task_name: '已决策任务', from_level: 'pilot', to_level: 'prod', scale_ratio: 4, extrapolation_exceeded: 0, task_status: 'decision_finalized', ml_prior_status: 'available' },
    ];
    await s.run('window.scaleupRenderDeductionList(3)');
    const html = box.innerHTML;
    assert.ok(!html.includes('<img') && html.includes('&lt;img'), '任务名转义');
    assert.ok(html.includes('37.12') && html.includes('外推') && html.includes('本次无本厂历史数据支撑') && html.includes('有模型先验'));
    assert.ok(html.includes('小试') && html.includes('中试') && html.includes('生产'));
    assert.ok((html.match(/scaleup\.dedStartRow/g) || []).length === 1, '只有草稿行有「开始分析」');
    s.fire(html, 'scaleup.dedOpen');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.viewTaskDetail)), [5]);
    s.fire(html, 'scaleup.dedStartRow');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.startTaskAnalysis)), [5]);
    s.ctx.isOperatorRole = () => true;
    await s.run('window.scaleupRenderDeductionList(3)');
    assert.ok(!box.innerHTML.includes('scaleup.dedStartRow'), '操作员无「开始分析」');
    s.run("_scaleupTab = 'deduce'");
    assert.ok(!render(s, false).includes('id="suDedStartBtn"'), '操作员无「开始推演」');
    s.ctx.__list = [];
    await s.run('window.scaleupRenderDeductionList(3)');
    assert.ok(box.innerHTML.includes('还没有放大推演任务'));
  });

  await test('Q106 基准任务失败非空，重试只重读该级；换级不能借用旧就绪结果', async () => {
    const s = makeSandbox();
    const sel = s.el('suDedBase', { value: '11' });
    const from = s.el('suDedFrom', { value: 'lab' });
    s.el('suDedTo', { value: 'pilot' });
    const ready = s.el('suDedReadiness');
    const start = s.el('suDedStartBtn');
    s.run('_scaleupProjectId = 3');
    const api = s.ctx.api.scaleupDeduction;
    let release, checks = 0;
    api.assess = () => {
      if (++checks > 1) return Promise.resolve({ ok: false });
      return new Promise(resolve => { release = resolve; });
    };
    const old = s.run('window.scaleupDedAssess()');
    from.value = 'pilot';
    api.basisTasks = async () => { throw new Error('fixture-private-error'); };
    await s.run('window.scaleupDedLoadBasis()');
    release({ ok: true, data: { ready: true } });
    await old;
    assert.ok(sel.disabled && start.disabled && !sel.value);
    assert.doesNotMatch(sel.innerHTML, /暂无可用任务|fixture-private-error/);
    assert.match(sel.innerHTML, /读取失败/);
    await s.run('window.scaleupDedAssess()');
    assert.doesNotMatch(ready.innerHTML, /条件已满足|fixture-private-error/);
    const retry = [];
    api.basisTasks = async p => { retry.push({ ...p }); return { ok: true, data: [] }; };
    s.fire(ready.innerHTML, 'scaleup.retryDedBasis');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(retry, [{ project_id: 3, from_level: 'pilot' }]);
    assert.match(sel.innerHTML, /该级别暂无可用任务/);
    assert.doesNotMatch(ready.innerHTML, /重试/);
    assert.ok(sel.disabled && start.disabled);
    assert.equal(checks, 1, '基准任务未读到前不重新核对');
    assert.equal(s.calls.create.length, 0);
  });

  await test('Q106 推演任务失败可单独重试，不虚报暂无任务或展示残缺记录', async () => {
    const s = makeSandbox();
    const box = s.el('suDedList');
    s.run('_scaleupProjectId = 3');
    const api = s.ctx.api.scaleupDeduction;
    const row = { project_id: 3, task_id: 42, task_name: '样本', task_status: 'draft',
      from_level: 'lab', to_level: 'pilot', scale_ratio: 1, extrapolation_exceeded: 0 };
    for (const result of [null, { ok: false, errorMsg: 'fixture-private-error' },
      { ok: true, data: [null] }, { ok: true, data: [{ ...row, project_id: 4 }] },
      { ok: true, data: [{ ...row, scale_ratio: null }] }]) {
      api.list = async () => result;
      await s.run('window.scaleupRenderDeductionList(3)');
      assert.match(box.innerHTML, /读取失败/);
      assert.doesNotMatch(box.innerHTML, /还没有放大推演任务|开始分析|fixture-private-error/);
    }
    const calls = [];
    api.list = async p => { calls.push({ ...p }); return { ok: true, data: [row] }; };
    s.fire(box.innerHTML, 'scaleup.retryDedList');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(calls, [{ project_id: 3 }]);
    assert.match(box.innerHTML, /样本/);
    assert.doesNotMatch(box.innerHTML, /读取失败/);
    assert.equal(s.calls.basis.length + s.calls.create.length + s.calls.assess.length, 0);
  });

  await test('Q106 旧列表响应、换项目与离页均不覆盖新列表或启用开始按钮', async () => {
    const s = makeSandbox();
    s.run('_scaleupProjectId = 3');
    const api = s.ctx.api.scaleupDeduction;
    const sel = s.el('suDedBase'), box = s.el('suDedList');
    const from = s.el('suDedFrom', { value: 'lab' });
    s.el('suDedReadiness'); const start = s.el('suDedStartBtn');
    let oldBasis, oldList;
    api.basisTasks = () => new Promise(resolve => { oldBasis = resolve; });
    api.list = () => new Promise(resolve => { oldList = resolve; });
    const basis = s.run('window.scaleupDedLoadBasis()');
    const list = s.run('window.scaleupRenderDeductionList(3)');
    from.value = 'pilot';
    api.basisTasks = async () => ({ ok: true, data: [{}] });
    api.list = async () => { throw new Error('fixture-private-error'); };
    await s.run('window.scaleupDedLoadBasis()');
    await s.run('window.scaleupRenderDeductionList(3)');
    oldBasis({ ok: true, data: [{ id: 9, task_name: '旧级', task_status: 'draft', created_at: '2026-01-01' }] });
    oldList({ ok: true, data: [] });
    await Promise.all([basis, list]);
    assert.match(sel.innerHTML, /读取失败/);
    assert.match(box.innerHTML, /读取失败/);
    assert.ok(start.disabled && sel.disabled);
    assert.equal(s.calls.assess.length, 0);
    api.list = async () => ({ ok: true, data: [] });
    for (const transition of ['_scaleupProjectId = 4', 'currentPage = "page-dashboard"', 'currentUserInfo = null']) {
      s.run('_scaleupProjectId = 3; currentPage = "page-scaleup-center"');
      const late = s.run('window.scaleupRenderDeductionList(3)');
      s.run(transition);
      await late;
      assert.doesNotMatch(box.innerHTML, /还没有放大推演任务/);
    }
  });

  // ═══ ④ 报告与实测 ═════════════════════════════════════════════════════════════════
  const REPORT = {
    task_id: 5, task_name: '放大<b>报告</b>任务', task_status: 'decision_finalized', from_label: '小试', to_label: '中试', scale_ratio: 37, extrapolation_exceeded: true,
    unmapped_count: 1, created_at: '2026-10-08 10:00:00',
    prior: { status: 'available', disclosure: '起始规模基准工况的模型预测（区间已按放大倍数放宽），不是目标装置的预测，仅作先验参考', development_reference: false,
      entries: [{ field_code: 'secret_prior_code', field_name: '反应温度', unit: '℃', mean: 233.4, ci_low: 220, ci_high: 245 }] },
    rows: [
      { recommendation_id: 1, target_code: 'secret_t1', target_name: '反应温度', direction: 'adjust', range_min: 150, range_max: 250, unit: '℃', risk_level: 'medium', decision_status: 'accepted', actual_value: 210, verdict: 'hit', deviation: 0 },
      { recommendation_id: 2, target_code: 'secret_t2', target_name: '进料量', direction: 'adjust', range_min: 10, range_max: 20, unit: 't/h', risk_level: 'medium', decision_status: 'accepted', actual_value: 25, verdict: 'above', deviation: 5 },
      { recommendation_id: 3, target_code: 'secret_t3', target_name: '压力', direction: 'adjust', range_min: 1, range_max: 2, unit: 'MPa', risk_level: 'low', decision_status: 'accepted', actual_value: null, verdict: 'no_actual', deviation: null },
    ],
    counts: { total: 3, hit: 1, miss: 1, pending: 1 }, feedback: { time: 'x', summary: 's', note: 'n', deviation_reason: null },
    disclosures: ['放大倍数超出可靠外推范围，所有建议区间只能作为中试方案的起点，必须以中试实测为准。', '本次无本厂历史数据支撑'],
  };
  await test('④ 报告与实测页：逐条命中 / 偏高 / 待实测 + 计数 + 先验证据 + 披露语 + 导出；任务名转义；不露字段编码；录入实测入口只在决策完成后出现', async () => {
    const s = makeSandbox();
    const box = s.el('scaleupReportBox');
    s.ctx.__reports = [REPORT];
    await s.run('window.scaleupRenderReportBox(3)');
    const html = box.innerHTML;
    assert.ok(!html.includes('<b>报告') && html.includes('&lt;b&gt;报告'), '任务名转义');
    for (const text of ['命中区间', '高于区间', '待实测', '命中 1 项 · 偏离 1 项 · 待实测 1 项', '反应温度', '进料量', '先验证据', '有模型先验', '233.4', '放大倍数超出可靠外推范围', '本次无本厂历史数据支撑', '超出可信外推范围']) {
      assert.ok(html.includes(text), `报告缺 ${text}`);
    }
    assert.ok(!/secret_/.test(html), '不露字段编码');
    assert.ok(html.includes('scaleup.dedExport') && html.includes('导出 PDF') && html.includes('导出 Word'));
    assert.ok(html.includes('scaleup.dedFeedback') && html.includes('录入中试实测'), '决策完成后可录入中试实测');
    // 状态不对 / 操作员：无录入入口
    s.ctx.__reports = [{ ...REPORT, task_status: 'result_generated' }];
    await s.run('window.scaleupRenderReportBox(3)');
    assert.ok(!box.innerHTML.includes('scaleup.dedFeedback'), '未决策不可录入');
    s.ctx.__reports = [REPORT]; s.ctx.isOperatorRole = () => true;
    await s.run('window.scaleupRenderReportBox(3)');
    assert.ok(!box.innerHTML.includes('scaleup.dedFeedback'), '操作员不可录入');
    // 空态与旧推演提示
    s.ctx.__reports = [];
    await s.run('window.scaleupRenderReportBox(3)');
    assert.ok(box.innerHTML.includes('还没有放大推演报告') && box.innerHTML.includes('历史推演（旧）'));
    // 委托：打开任务、录入实测
    s.ctx.__reports = [REPORT]; s.ctx.isOperatorRole = () => false;
    await s.run('window.scaleupRenderReportBox(3)');
    let fed = null; s.ctx.showFeedbackModal = id => { fed = id; };
    s.fire(box.innerHTML, 'scaleup.dedFeedback');
    assert.strictEqual(fed, 5);
    s.fire(box.innerHTML, 'scaleup.dedOpen');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.calls.viewTaskDetail)), [5]);
  });

  // ═══ ⑤ 入口 ═══════════════════════════════════════════════════════════════════════
  await test('⑤ 入口只在 featureVisible(scaleup) 时出现：菜单项与页面容器都带 data-feature="scaleup"，路由表指向同一个键；建任务入口只在放大页', () => {
    const index = read('index.html');
    assert.match(index, /<div class="nav-item" data-page="page-scaleup-center" data-feature="scaleup"/);
    assert.match(index, /<div id="page-scaleup-center" class="page" data-feature="scaleup">/);
    const app = read('app.js');
    assert.match(app, /var PAGE_FEATURE_KEYS = \{ 'page-scaleup-center': 'scaleup' \};/);
    // 放大推演任务的「建」只在放大页：渲染层其余文件不得调用 create 通道
    for (const f of fs.readdirSync(path.join(rendererDir, 'pages')).filter(n => n.endsWith('.js'))) {
      if (f === 'scaleup-api.js' || f === 'page-scaleup-center.js') continue;
      assert.ok(!/scaleupDeduction\.create|deductionCreate/.test(read('pages/' + f)), `${f} 不得创建放大推演任务`);
    }
    assert.ok(!/scaleupDeduction\.create|deductionCreate/.test(read('app.js')));
    // 新建推演向导不在一个 featureVisible 之外的位置被渲染：只由 _scaleupRenderDeduceTab 产出，而它只在页面 render 路径里
    const src = read('pages/page-scaleup-center.js');
    assert.strictEqual((src.match(/_scaleupRenderDeduceTab\(/g) || []).length, 2, '定义 + 唯一调用点');
    assert.match(read('pages/task-readiness.js'), /window\.startTaskAnalysis = async function/);
  });

  // ═══ ⑦ 纪律 ═══════════════════════════════════════════════════════════════════════
  await test('⑦ 渲染层纪律：新页签代码没有内联 JS（onclick 等）、没有 emoji、没有裸 JSON 输入框；动作全部登记；英文词典同步', () => {
    const src = read('pages/page-scaleup-center.js');
    const block = src.slice(src.indexOf('var SCALEUP_MAIN_TABS'), src.indexOf('window.scaleupRenderLifecycleMenu = async'));
    assert.ok(block.length > 3000);
    assert.ok(!/\son(click|change|input)\s*=/.test(block), '不得写内联事件');
    assert.ok(!/<textarea|JSON\.parse\(|JSON\.stringify\(/.test(block), '不露裸 JSON、不要求手打结构');
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(block), '不用 emoji 代替图标');
    const actions = [...block.matchAll(/gwAction(?:\.on)?\((?:'change', )?'(scaleup\.[A-Za-z]+)'/g)].map(m => m[1]);
    assert.ok(actions.length >= 12, '新页签用到的 action 数：' + actions.length);
    for (const name of new Set(actions)) assert.ok(src.includes(`'${name}': function`), `action ${name} 未登记`);
    // 数值：倍数展示走 toPrecision 的有效数字，不硬编码 toFixed
    assert.ok(!/toFixed\(/.test(block), '不得用 toFixed 冒充精度');
    const en = read('locales/en.js');
    for (const key of ['项目与规模', '报告与实测', '历史推演（旧）', '新建放大推演', '录入中试实测', '放大基准值来自基准任务，如需调整请改基准任务后重新发起']) {
      assert.ok(en.includes(`"${key}":`), `en.js 缺 ${key}`);
    }
  });

  console.log(`\nV6.8 S4-2c 放大推演界面三页签：${passed} 通过，${failed} 失败`);
  process.exit(failed === 0 && passed > 0 ? 0 : 1);
}

main().catch(error => { console.error(error); process.exit(1); });
