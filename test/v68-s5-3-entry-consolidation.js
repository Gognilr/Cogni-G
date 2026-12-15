'use strict';

/**
 * V6.8 S5-3（R25）· 其余入口收拢。只动前端入口，后端服务 / IPC / preload 一个不删。
 *   ① 上下文预览不再单独成页（无容器 / 无路由 / 无标题 / 不在操作员白名单），内容进证据抽屉 L3「技术全文」：
 *      按任务号开抽屉、抽屉里按需加载脱敏上下文预览（预览逻辑原样、渲染进抽屉容器）；三层披露带任务号时 L3 抽屉才带这一节；
 *      任务菜单 / 反馈菜单的「上下文预览」入口改开抽屉，不再切页
 *   ② 配置修改记录撤出导航与路由，成为「保密与审计 → 审计日志」的一个子页签（筛选项）：子页签在、宿主容器在、
 *      真实渲染出修改记录；其它子页签不带宿主容器
 *   ③ 组件画廊打包版隐藏：打包态不可用、开发态可用、读不到按不可用（fail-closed）；命令面板打包态搜不到、开发态搜得到；
 *      switchPage 直达在打包态被挡回驾驶舱、开发态不挡
 *   ④ 决策页移除「方案优选对比（DPO 评判）」按钮与弹窗；DPO 服务仍可经原 IPC（dpo:judgeAndStore）调用，
 *      preload 通道与主进程处理器原样保留，也没有被改成自动调用
 *   ⑤ 决策页不再手动生成经验草稿：没有候选就当没有、不再调用 generateExperienceDrafts；提交执行反馈后随反馈自动生成的候选仍会弹出；
 *      服务端工作流仍自动生成草稿
 *   ⑥ 命令面板搜到任务后按任务当前状态跳到所在页面（分析阶段 → 分析任务；结果已生成 / 待决策 → 决策分析；
 *      决策定稿及之后 → 反馈与验证；已归档 → 反馈与验证的「已归档」页签），并把目标页关键字筛选设成任务编号
 *   ⑦ 保密与审计页签条的分组标题不是页签：更小字号、竖线分隔、不可聚焦、无 hover、不响应鼠标（S5-2 复核移交）
 *   ⑧ 驾驶舱待办「分析发现」补「全部确认」：只作用于当前列出的未处理发现；执行前确认弹窗说明条数；
 *      列出的恰好是全部时走既有批量确认通道，否则逐条确认列出的那几条，绝不顺带确认没列出的（S5-1 复核移交）
 *   ⑨ 英文词条齐全；⑩ 收据：全部变异反例收据（每条红在预期断言、源文件逐字节还原）落在 docs/V6.8/取证/运行产物/S5-3-*
 * 变异反例见 docs/V6.8/取证/运行产物/S5-3-*。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { app, ipcMain } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let failed = 0;
let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.message || error)); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (v) => JSON.parse(JSON.stringify(v));

const appSrc = read('src/renderer/app.js');
const htmlSrc = read('src/renderer/index.html');
const cssSrc = read('src/renderer/styles.css');
const en = read('src/renderer/locales/en.js');
const ctxSrc = read('src/renderer/pages/page-context-view.js');
const evSrc = read('src/renderer/pages/evidence-drawer.js');
const decSrc = read('src/renderer/pages/page-decision-center.js');
const taskSrc = read('src/renderer/pages/page-task-center.js');
const fbSrc = read('src/renderer/pages/page-feedback-center.js');
const mlSrc = read('src/renderer/pages/page-ml-monitor.js');
const auditSrc = read('src/renderer/pages/page-audit-center.js');
const cpSrc = read('src/renderer/pages/command-palette.js');

// 动态错误一律落成失败，不让 Electron 弹出主进程错误对话框把门挂住
process.on('uncaughtException', (e) => { console.error('未捕获异常：' + (e && e.stack || e)); require('electron').app.exit(1); });
const EXTRA = { Boolean, gwEmpty: (o) => '<empty>' + ((o && o.title) || '') + '</empty>' };
const DOM_STUB = { getElementById: () => null, addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [] };

// ── 夹具：证据抽屉 ─────────────────────────────────────────────────────────────
function mountDrawer(extra) {
  const drawers = [];
  const box = { innerHTML: '' };
  const loads = [];
  const r = loadRenderer(['src/renderer/pages/evidence-drawer.js'], {
    ...EXTRA,
    document: { ...DOM_STUB, getElementById: (id) => (id === 'evCtxResult' ? box : null) },
    gwDrawer: (opts) => { drawers.push(opts); return { el: null }; },
    window: {
      gwDrawer: (opts) => { drawers.push(opts); return { el: null }; },
      buildContextPreviewInto: (taskId, el) => { loads.push({ taskId, el }); },
    },
    ...(extra || {}),
  });
  return { r, drawers, box, loads };
}

// ── 夹具：审计中心（真实渲染保密与审计页）───────────────────────────────────────
function universalApi(extra) {
  const base = {
    listExternalCallAudits: async () => ({ audits: [], total: 0 }),
    listAuditLogs: async () => ({ logs: [], total: 0 }),
  };
  return new Proxy({}, {
    get: (_t, ns) => {
      if (ns === 'configChangeSet' && extra && extra.configChangeSet) return extra.configChangeSet;
      return new Proxy({}, { get: (_t2, m) => base[m] || (async () => (/^(list|get)/.test(String(m)) ? [] : {})) });
    },
  });
}
async function renderAudit(subTab, extra) {
  const el = { innerHTML: '' };
  const host = { innerHTML: '' };
  const r = loadRenderer(['src/renderer/pages/page-config-changeset.js', 'src/renderer/pages/page-audit-center.js'], {
    ...EXTRA,
    getPageContentEl: () => el,
    ensureFieldMeta: async () => {},
    showSkeleton: () => {},
    auditCenterTab: 'audits',
    auditLogSubTab: subTab,
    auditLogPage: 1,
    auditOpLogPage: 1,
    document: { ...DOM_STUB, getElementById: (id) => (id === 'auditConfigChangeHost' ? host : null) },
    formatDate: (v) => String(v),
    formatUtcDate: (v) => String(v),
    window: { api: universalApi(extra) },
  });
  await r.context.renderAuditCenter();
  await sleep(40);
  return { r, el, host };
}

// ── 夹具：命令面板（假 DOM）────────────────────────────────────────────────────
function mountPalette({ withTaskCenter, tasks, packaged, extraGlobals }) {
  const els = {};
  const mk = (id) => {
    const e = { id, style: {}, value: '', innerHTML: '', _l: {},
      addEventListener(ev, fn) { (this._l[ev] = this._l[ev] || []).push(fn); }, querySelectorAll() { return []; }, appendChild() {}, focus() {} };
    if (id) els[id] = e;
    return e;
  };
  const document = {
    createElement: () => mk(null),
    body: { appendChild(e) { els.cmdkOverlay = e; mk('cmdkInput'); mk('cmdkList'); } },
    getElementById: (id) => els[id] || null,
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const jumps = [], decisionIds = [];
  const files = (withTaskCenter ? ['src/renderer/pages/page-task-center.js'] : []).concat(['src/renderer/pages/command-palette.js']);
  const r = loadRenderer(files, {
    document,
    pageTitles: { 'page-dashboard': '驾驶舱', 'page-task-center': '分析任务', 'page-design-gallery': '组件画廊' },
    currentUserInfo: { id: 42, role: 'admin' }, isPageAllowedForCurrentRole: () => true, WeakMap,
    switchPage: (id) => { jumps.push(id); },
    taskListFilter: { keyword: 'x', task_type: 'y', task_status: 'z', task_statuses: ['q'], stageLabel: 's', page: 3, pageSize: 20, total: 0 },
    _feedbackFilter: { keyword: 'x', task_type: 'y', task_status: 'z', process_code: '', page: 3, pageSize: 20, total: 0 },
    window: {
      _feedbackCenterTab: 'active',
      openDecisionForTask(id) { decisionIds.push(id); jumps.push('page-decision-center'); },
      _appPackaged: packaged,
      isDesignGalleryAvailable: () => packaged === false,
      api: {
        task: { list: async () => ({ tasks: tasks || [] }) },
        rule: { listConstraintRules: async () => [] },
        field: { listAll: async () => [] },
      },
    },
    ...(extraGlobals || {}),
  });
  return { r, els, jumps, decisionIds };
}
async function paletteSearch(p, q) {
  await p.r.window.openCommandPalette();
  const input = p.els.cmdkInput;
  input.value = q;
  input._l.input[0]();
  await sleep(420);
  return p.els.cmdkList.innerHTML;
}
const keyEv = (key) => ({ key, preventDefault() {} });

// ── 夹具：驾驶舱待办 ───────────────────────────────────────────────────────────
function mountDashboard(api, extra) {
  const confirms = [];
  const calls = { render: 0, badge: 0 };
  const r = loadRenderer(['src/renderer/pages/page-dashboard.js'], {
    ...EXTRA,
    document: DOM_STUB,
    showConfirmModal: (msg, cb) => { confirms.push({ msg, cb }); },
    renderDashboard: () => { calls.render++; },
    window: { api, refreshAttentionBadge: () => { calls.badge++; } },
    ...(extra || {}),
  });
  return { r, confirms, calls };
}
const FINDINGS = {
  counts: { critical: 1, high: 0, medium: 2, total: 3, muted: 1 },
  findings: [
    { findingKey: 'rec:11', severity: 'critical', title: '物理验证拦截：建议未通过安全/守恒校验', taskId: 1, taskCode: 'T-1', taskName: 'a', ackState: 'open' },
    { findingKey: 'rec:12', severity: 'medium', title: '待专家决策：分析建议等待二次博弈审批', taskId: 2, taskCode: 'T-2', taskName: 'b', ackState: 'acknowledged' },
    { findingKey: 'rec:13', severity: 'medium', title: '待专家决策：分析建议等待二次博弈审批', taskId: 3, taskCode: 'T-3', taskName: 'c', ackState: 'muted' },
    { findingKey: 'rec:14', severity: 'medium', title: '待专家决策：分析建议等待二次博弈审批', taskId: 4, taskCode: 'T-4', taskName: 'd', ackState: 'open' },
  ],
};

(async () => {
  await app.whenReady();
  try {
    // ① 上下文预览 ────────────────────────────────────────────────────────────
    await test('① 反：上下文预览不再是页面——无容器 / 无路由 / 无标题 / 不在操作员白名单 / 无渲染函数 / 无页面级 action', () => {
      assert.ok(!/id="page-context-view"/.test(htmlSrc), '页面容器应已撤');
      assert.ok(!/page-context-view/.test(appSrc), 'app.js 里不得再有该页（标题 / 副标题 / 路由 / 白名单）');
      assert.ok(!/renderContextView|contextReturnToOrigin|loadContextView|ctxTaskId/.test(ctxSrc + mlSrc), '页面渲染函数与任务号输入框应已撤');
      assert.ok(!/'ctx\.returnToOrigin'|'ctx\.load'/.test(ctxSrc), '页面级 action 应已撤');
      assert.ok(!/switchPage\('page-context-view'\)/.test(mlSrc + taskSrc + fbSrc + ctxSrc), '不得再有切到该页的调用');
      assert.ok(!/window\.openContextView = /.test(mlSrc), 'openContextView 不再由 ML 监控页定义');
    });

    await test('① 正：按任务号开「技术全文」抽屉——只含上下文预览一节（没有结论卡），按钮带任务号', () => {
      const { r, drawers } = mountDrawer();
      r.window.EvidenceDrawer.openTaskTechnical(42);
      assert.strictEqual(drawers.length, 1, '应开一个抽屉');
      const d = drawers[0];
      assert.strictEqual(d.title, '结论技术全文');
      assert.ok(d.body.includes('data-act="evidence.loadContext"') && d.body.includes('data-arg="42"'), '应有带任务号的「加载」按钮');
      assert.ok(d.body.includes('id="evCtxResult"'), '应有预览结果容器');
      assert.ok(d.body.includes('加载脱敏上下文预览'));
      assert.ok(!d.body.includes('暂无结论'), '只开上下文预览时不应出现结论卡');
      assert.ok(!d.body.includes('buildContextPreviewInto') && !/onclick/i.test(d.body), '不得内联 JS');
    });

    await test('① 正反：三层披露的 L3 抽屉带任务号时才有上下文预览一节；不带则没有（结论卡照旧）', () => {
      const { r, drawers } = mountDrawer();
      const base = { conclusion: '本次无本厂历史数据支撑', cells: [], technicalEvidence: { snapshotId: 's1', reasons: [], conditions: [] } };
      r.window.EvidenceDrawer.openConclusion({ ...base, taskId: 7 });
      r.window.EvidenceDrawer.openConclusion({ ...base });
      assert.ok(drawers[0].body.includes('data-act="evidence.loadContext"') && drawers[0].body.includes('data-arg="7"'));
      assert.ok(drawers[0].body.includes('本次无本厂历史数据支撑'), '带任务号时结论卡仍在');
      assert.ok(!drawers[1].body.includes('evidence.loadContext') && !drawers[1].body.includes('evCtxResult'), '不带任务号不得有上下文预览一节');
    });

    await test('① 正：点「加载」→ 把预览渲染进抽屉里的容器，参数是任务号与容器；找不到容器时不抛', () => {
      const { r, box, loads } = mountDrawer();
      r.actions['evidence.loadContext']('42');
      assert.strictEqual(loads.length, 1);
      assert.strictEqual(String(loads[0].taskId), '42');
      assert.strictEqual(loads[0].el, box, '渲染目标应是抽屉里的 #evCtxResult');
      const none = mountDrawer({ document: DOM_STUB });
      none.r.actions['evidence.loadContext']('42');
      assert.strictEqual(none.loads.length, 0, '没有容器就不调用');
    });

    await test('① 正：预览逻辑原样——渲染进容器的内容含外发预检与各层摘要；非法任务号不渲染', async () => {
      const el = { innerHTML: '' };
      const toasts = [];
      const r = loadRenderer(['src/renderer/pages/page-context-view.js'], {
    ...EXTRA,
        document: DOM_STUB,
        showProgress() {}, updateProgress() {}, hideProgress() {},
        gwPanel: (o) => '<section>' + o.title + o.body + '</section>',
        gwEmpty: (o) => '<empty>' + o.title + '</empty>',
        window: { api: {
          context: { build: async () => ({}) },
          desensitization: {
            pipelineProcess: async () => ({ task_summary: '摘要X', data_quality: { overall_score: 0.9, flags: [] }, layer1_static: { a: 1 }, layer2_raw_material: {}, layer3_process_dynamic: [1], layer4_intermediate: [], layer5_product_quality: [], layer6_constraint_boundary: [1, 2], events: [], lag_config: [], desensitization_note: '说明' }),
            previewFull: async () => ({ fields: [{ field_name: '反应温度', level: 'P1', original_value: 1, desensitized_value: 2 }], p1_count: 1, p3_count: 0, prompt_text: '全文' }),
          },
          audit: { getDpBudget: async () => ({ limit: 10, used: 1 }) },
          routing: { getModeStatus: async () => ({ ok: true, data: { effective_policy: 'hybrid' } }) },
          sandbox: { getStatus: async () => ({ ok: true, data: { active: false } }) },
        } },
      });
      r.toasts.forEach((x) => toasts.push(x));
      await r.window.buildContextPreviewInto(5, el);
      assert.ok(el.innerHTML.includes('外发预检') && el.innerHTML.includes('反应温度'), '应含外发预检与逐字段表');
      assert.ok(el.innerHTML.includes('任务摘要') && el.innerHTML.includes('L6-约束边界') && el.innerHTML.includes('2 条约束'), '应含各层摘要');
      const el2 = { innerHTML: 'keep' };
      await r.window.buildContextPreviewInto('abc', el2);
      assert.strictEqual(el2.innerHTML, 'keep', '非法任务号不渲染');
    });

    await test('① 正：任务菜单 / 反馈菜单的「上下文预览」入口改开抽屉，不再切页、不再传来源页', () => {
      const opened = [];
      const r = loadRenderer(['src/renderer/pages/page-context-view.js'], {
    ...EXTRA,
        document: DOM_STUB,
        window: { EvidenceDrawer: { openTaskTechnical: (id) => opened.push(id) } },
      });
      r.window.openContextView(9);
      assert.deepStrictEqual(opened, [9]);
      assert.ok(/'task\.menuOpenContextView': function \(tid\) \{ openContextView\(tid\); closeTaskMenu\(\); \}/.test(taskSrc), '任务菜单入口');
      assert.ok(/'fb\.openContext':\s+function \(tid\) \{ openContextView\(tid\); closeTaskMenu\(\); \}/.test(fbSrc), '反馈菜单入口');
    });

    await test('① 正反：三层披露带任务号 → 点技术全文把任务号交给抽屉；不带则没有；三处调用点都传了任务号', () => {
      const opened = [];
      const r = loadRenderer(['src/renderer/pages/three-tier-disclosure.js'], {
    ...EXTRA,
        document: DOM_STUB,
        window: { EvidenceDrawer: { openConclusion: (m) => opened.push(m) } },
      });
      const log = { id: 22, action_code: 'OFFLINE_IMPORT_VERIFIED', created_at: '2026-09-23T09:02:00.000Z',
        detail_json: JSON.stringify({ decision_evidence: { state: 'complete', source_mode: 'offline_import', ml_status: 'not_used', first_rule_status: 'not_applicable', rule_status: 'passed', decision_allowed: true, reason_codes: ['ML_NO_QUALIFIED_MODEL'] } }) };
      const withTask = r.window.ThreeTierDisclosure.renderMlNotUsedDisclosure([log], { taskId: 7 });
      const without = r.window.ThreeTierDisclosure.renderMlNotUsedDisclosure([log]);
      const key = (html) => /data-arg="(technical-\d+)"/.exec(html)[1];
      r.actions['disclosure.openTechnical'](key(withTask));
      r.actions['disclosure.openTechnical'](key(without));
      assert.strictEqual(opened[0].taskId, 7);
      assert.strictEqual(opened[1].taskId, undefined, '不传任务号就没有');
      assert.ok(/renderMlNotUsedDisclosure\(_decisionAuditLogs, \{ taskId: taskId \}\)/.test(taskSrc), '任务详情传任务号');
      assert.ok(/renderMlNotUsedDisclosure\(_reviewAuditLogs, \{ taskId: taskId \}\)/.test(taskSrc), '复盘报告传任务号');
      assert.ok(/renderMlNotUsedDisclosure\(_decisionAuditLogs, \{ taskId: taskId \}\)/.test(decSrc), '决策详情传任务号');
    });

    // ② 配置修改记录 ───────────────────────────────────────────────────────────
    await test('② 反：配置修改记录不在导航、无页面容器、无路由 / 标题 / 副标题、无页面级渲染函数', () => {
      assert.ok(!/data-page="page-config-changeset"/.test(htmlSrc), '导航项应已撤');
      assert.ok(!/id="page-config-changeset"/.test(htmlSrc), '页面容器应已撤');
      assert.ok(!/page-config-changeset|renderConfigChangeSet\(/.test(appSrc), 'app.js 里不得再有该页');
      const cc = read('src/renderer/pages/page-config-changeset.js');
      assert.ok(!/getPageContentEl|async function renderConfigChangeSet\(/.test(cc), '不得再按页面渲染');
      assert.ok(/async function renderConfigChangeSetInto\(/.test(cc));
    });

    await test('② 正：审计日志有「配置修改记录」子页签；选中它才有宿主容器，并真实渲染出修改记录', async () => {
      const row = { id: 3, configuration_version: 3, applied_by: '管理员', applied_at: '2026-10-09 10:00:00',
        impact_preview_json: JSON.stringify({ by_item: [{ domain: 'INDUSTRIAL_LIMIT', target_key: 'reactor_temp', diff: [{ field: 'max_value', before: 1, after: 2 }] }] }) };
      const on = await renderAudit('config', { configChangeSet: { list: async () => ({ ok: true, data: [row] }) } });
      assert.ok(on.el.innerHTML.includes('data-act="audit.switchLogSubTab" data-arg="config"'), '应有子页签按钮');
      assert.ok(on.el.innerHTML.includes('配置修改记录'));
      assert.ok(on.el.innerHTML.includes('id="auditConfigChangeHost"'), '选中时应有宿主容器');
      assert.ok(on.host.innerHTML.includes('v3') && on.host.innerHTML.includes('管理员'), '宿主容器里应渲染出修改记录：' + on.host.innerHTML.slice(0, 120));
      const off = await renderAudit('external');
      assert.ok(off.el.innerHTML.includes('data-arg="config"'), '其它子页签下也看得到这个筛选项');
      assert.ok(!off.el.innerHTML.includes('id="auditConfigChangeHost"'), '没选中不得有宿主容器');
      assert.strictEqual(off.host.innerHTML, '', '没选中不渲染修改记录');
    });

    await test('② 正：点进配置修改记录子页签先回列表；前三个子页签的数据加载口径不变（操作日志只在选中时读）', () => {
      assert.ok(/if \(key === 'config' && typeof _ccsSelectedId !== 'undefined'\) _ccsSelectedId = null;/.test(auditSrc), '每次进入先回列表');
      assert.ok(/\} else if \(auditLogSubTab === 'operation'\) \{\s*try \{ opLogData = await window\.api\.audit\.listAuditLogs/.test(auditSrc), '操作日志只在选中时读取');
      assert.ok(/subTabBtn\('external'/.test(auditSrc) && /subTabBtn\('operation'/.test(auditSrc), '原有两个子页签仍在');
    });

    // ③ 组件画廊 ───────────────────────────────────────────────────────────────
    function galleryAvailable(packaged) {
      const m = /function isDesignGalleryAvailable\(\) \{[^}]*\}/.exec(appSrc);
      assert.ok(m, 'app.js 应定义 isDesignGalleryAvailable');
      const ctx = vm.createContext({ window: { _appPackaged: packaged } });
      return vm.runInContext(m[0] + '; isDesignGalleryAvailable()', ctx);
    }
    await test('③ 打包态不可用、开发态可用、读不到按不可用（fail-closed）', () => {
      assert.strictEqual(galleryAvailable(true), false);
      assert.strictEqual(galleryAvailable(false), true);
      assert.strictEqual(galleryAvailable(undefined), false);
    });

    async function directJump(packaged) {
      const start = appSrc.indexOf('function switchPage(pageId, opts) {');
      const end = appSrc.indexOf('\n}', start);
      const fnText = appSrc.slice(start, end + 2);
      const toasts = [];
      const ctx = vm.createContext(new Proxy({
        window: { _appPackaged: packaged, moduleEnabled: () => true },
        document: { getElementById: () => ({}), querySelectorAll: () => [] },
        console: { warn() {}, log() {} },
        t: (s) => s,
        showToast: (m) => toasts.push(m),
        isDesignGalleryAvailable: () => packaged === false,
      }, { has: () => true, get: (t, k) => (k in t ? t[k] : undefined), set: (t, k, v) => { t[k] = v; return true; } }));
      try { vm.runInContext(fnText + "; switchPage('page-design-gallery');", ctx); } catch (e) { /* 后续依赖未桩，忽略；只看守卫那一步 */ }
      return toasts;
    }
    await test('③ switchPage 直达：打包态被挡回驾驶舱并提示；开发态不挡', async () => {
      assert.ok((await directJump(true)).includes('该功能已下线，已返回驾驶舱'), '打包态应被挡');
      assert.ok(!(await directJump(false)).includes('该功能已下线，已返回驾驶舱'), '开发态不应被挡');
    });

    await test('③ 命令面板：打包态搜不到「组件画廊」，开发态搜得到', async () => {
      const packed = mountPalette({ packaged: true });
      const dev = mountPalette({ packaged: false });
      const a = await paletteSearch(packed, '组件画廊');
      const b = await paletteSearch(dev, '组件画廊');
      assert.ok(!a.includes('组件画廊'), '打包态不得出现：' + a.slice(0, 200));
      assert.ok(b.includes('组件画廊'), '开发态应能搜到：' + b.slice(0, 200));
    });

    // ④ DPO ────────────────────────────────────────────────────────────────────
    await test('④ 反：决策页没有 DPO 评判入口——无按钮、无 action、无弹窗函数、不调 window.api.dpo', () => {
      const r = loadRenderer(['src/renderer/pages/page-decision-center.js'], {
    ...EXTRA, document: DOM_STUB, window: {} });
      assert.strictEqual(r.actions['dec.launchDpoJudge'], undefined);
      assert.strictEqual(r.actions['dec.doDpoJudge'], undefined);
      assert.strictEqual(typeof r.actions['dec.batchDecideAll'], 'function', '其它批量按钮仍在');
      assert.ok(!/launchDpoJudge|_doDpoJudge|_dpoCandText|window\.api\.dpo|dpoSelA/.test(decSrc), '页面源码里不得再有 DPO 评判入口');
      assert.ok(!/方案优选对比/.test(decSrc.replace(/\/\/.*$/gm, '')), '按钮文案不得再出现（注释除外）');
      assert.ok(/gwAction\('dec\.batchDecideAll', 'accepted', taskId\)/.test(decSrc) && /gwAction\('dec\.batchDecideAll', 'rejected', taskId\)/.test(decSrc), '全部采纳 / 全部驳回仍在');
    });

    await test('④ 正：DPO 服务仍可经原 IPC 调用——主进程处理器原样保留、真调用到服务；preload 出口已按 R-C 退役并登记 backend-only（H12 复核升级自「preload 通道保留」）', async () => {
      assert.ok(!/ipcRenderer\.invoke\('dpo:judgeAndStore'/.test(read('src/main/preload.ts')), 'preload 通道应已退役（无渲染层调用方的悬空出口）');
      const allow = require(path.join(root, 'scripts', 'ipc-contract-check.js')).BACKEND_ONLY_ALLOWLIST.find((e) => e.channel === 'dpo:judgeAndStore');
      assert.ok(allow && allow.owner === 'V6.8-S5-3' && allow.reason && allow.reviewDate, 'dpo:judgeAndStore 必须登记为 backend-only（owner V6.8-S5-3）');
      const phase8 = require(path.join(root, 'dist', 'main', 'ipc', 'phase8'));
      const dpo = require(path.join(root, 'dist', 'services', 'dpo-judge-service')).dpoJudgeService;
      const auditRepo = require(path.join(root, 'dist', 'repositories', 'audit-repository')).auditRepository;
      const handlers = new Map();
      const originalHandle = ipcMain.handle;
      const originalJudge = dpo.judgeAndStore;
      const originalWrite = auditRepo.writeAuditLog;
      const seen = [];
      const ctx = {
        mainWindowId: null, requireAuth() {}, assertEntityAccess() {}, requireAdmin() {},
        currentUser: () => ({ id: 1, username: 'u', display_name: 'U', role: 'admin' }),
        sensitiveIpcLimiter: { tryRemoveTokens: () => true },
      };
      try {
        ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
        phase8.registerPhase8Handlers(ctx);
        ipcMain.handle = originalHandle;
        dpo.judgeAndStore = async (input) => { seen.push(input); return { ok: true, corpus_uuid: 'x', preferred: 'a' }; };
        auditRepo.writeAuditLog = () => {};
        assert.strictEqual(typeof handlers.get('dpo:judgeAndStore'), 'function', '主进程处理器应仍注册');
        const res = await handlers.get('dpo:judgeAndStore')({ sender: { id: 1 } }, { task_id: 1, task_type: 't', desensitized_prompt: 'p', candidate_a: 'a', candidate_b: 'b' }, 'x');
        assert.strictEqual(res.ok, true);
        assert.strictEqual(seen.length, 1, '应真调用到 DPO 服务');
      } finally {
        ipcMain.handle = originalHandle;
        dpo.judgeAndStore = originalJudge;
        auditRepo.writeAuditLog = originalWrite;
      }
    });

    await test('④ 正：没有被改成自动调用——决策 / 反馈 / 任务页都不调 dpo.judgeAndStore', () => {
      for (const [name, src] of [['决策', decSrc], ['反馈', fbSrc], ['任务', taskSrc], ['驾驶舱', read('src/renderer/pages/page-dashboard.js')]]) {
        assert.ok(!/api\.dpo\b|dpo\.judgeAndStore|dpo:judgeAndStore/.test(src.replace(/\/\/.*$/gm, '')), `${name}页不得调用 DPO 评判`);
      }
    });

    // ⑤ 经验草稿 ───────────────────────────────────────────────────────────────
    await test('⑤ 反：决策页不再手动生成经验草稿——无「生成经验草稿」按钮、没有候选时不调 generateExperienceDrafts', async () => {
      const gen = [];
      const jumps = [];
      const r = loadRenderer(['src/renderer/pages/page-decision-center.js'], {
    ...EXTRA,
        document: DOM_STUB,
        switchPage: (id) => jumps.push(id),
        window: { api: { loop: { generateExperienceDrafts: async (id) => { gen.push(id); return [{ experience_title: 'x' }]; } } } },
      });
      assert.ok(!/生成经验草稿/.test(decSrc), '页面里不得有「生成经验草稿」按钮');
      assert.ok(!/\.generateExperienceDrafts\(/.test(decSrc), '页面源码里不得再调用 generateExperienceDrafts');
      await r.context.showExperienceHarvestCard(1, undefined);
      await sleep(260);
      assert.strictEqual(gen.length, 0, '没有候选时不得手动生成');
      assert.ok(jumps.includes('page-feedback-center'), '没有候选就直接去反馈结果中心');
      assert.strictEqual(r.modals.length, 0, '没有候选不弹卡');
    });

    await test('⑤ 正：随执行反馈自动生成的候选仍会弹出；服务端工作流仍自动生成草稿；提交后把候选交给卡片', async () => {
      const r = loadRenderer(['src/renderer/pages/page-decision-center.js'], {
    ...EXTRA, document: DOM_STUB, window: {} });
      await r.context.showExperienceHarvestCard(1, [{ polarity: 'positive', experience_title: '提高进料温度', recommended_action: '升温', success_signal: '收率升' }]);
      assert.strictEqual(r.modals.length, 1);
      assert.strictEqual(r.modals[0].title, '沉淀为专家经验');
      assert.ok(r.modals[0].body.includes('提高进料温度'));
      assert.ok(/showExperienceHarvestCard\(taskId, workflowResult\.data\.experienceCandidates\)/.test(decSrc), '提交反馈后把自动生成的候选交给卡片');
      const wf = read('src/services/execution-feedback-workflow-service.ts');
      // V6.8 H14：工作流改经待确认草稿台账落库（experienceDraftService.persistForTask 内部仍调本地规则生成器），守的能力不变
      assert.ok(/experienceDraftService\.persistForTask\(/.test(wf) && /experienceCandidates/.test(wf), '服务端工作流仍在提交反馈时自动生成草稿');
      assert.ok(/closedLoopService\.generateExperienceDrafts\(/.test(read('src/services/experience-draft-service.ts')), '草稿台账落库仍由本地规则生成器产出候选');
    });

    // ⑥ 命令面板：按任务状态跳转 ────────────────────────────────────────────────
    const CASES = [
      ['draft', 'page-task-center', 'keyword:task'],
      ['calling_model', 'page-task-center', 'keyword:task'],
      ['analysis_failed', 'page-task-center', 'keyword:task'],
      ['result_generated', 'page-decision-center', null],
      ['awaiting_expert_decision', 'page-decision-center', null],
      ['decision_finalized', 'page-feedback-center', 'keyword:feedback'],
      ['awaiting_feedback', 'page-feedback-center', 'keyword:feedback'],
      ['feedback_completed', 'page-feedback-center', 'keyword:feedback'],
      ['archived', 'page-feedback-center', 'archived'],
    ];
    for (const withTaskCenter of [true, false]) {
      await test(`⑥ 按任务当前状态跳转（${withTaskCenter ? '沿用任务列表的 taskStagePage' : '无 taskStagePage 时的内置口径'}）：${CASES.length} 种状态各到对应页面`, () => {
        for (const [status, page, extra] of CASES) {
          const p = mountPalette({ withTaskCenter });
          p.r.window.cmdkJumpToTask({ id: 5, task_code: 'ZZ-5', task_name: '任务五', task_status: status });
          assert.deepStrictEqual(p.jumps, [page], `${status} 应跳 ${page}，实际 ${JSON.stringify(p.jumps)}`);
          assert.deepStrictEqual(p.decisionIds, page === 'page-decision-center' ? [5] : []);
          const tf = plain(p.r.context.taskListFilter), ff = plain(p.r.context._feedbackFilter);
          if (extra === 'keyword:task') {
            assert.strictEqual(tf.keyword, 'ZZ-5', `${status}：任务页关键字应设为任务编号`);
            assert.strictEqual(tf.task_statuses, null); assert.strictEqual(tf.page, 1);
          } else {
            assert.strictEqual(tf.keyword, 'x', `${status}：不去任务页就不动它的筛选`);
          }
          if (extra === 'keyword:feedback' || extra === 'archived') {
            assert.strictEqual(ff.keyword, 'ZZ-5', `${status}：反馈页关键字应设为任务编号`);
            assert.strictEqual(p.r.window._feedbackCenterTab, extra === 'archived' ? 'archived' : 'active', `${status}：页签`);
          } else {
            assert.strictEqual(ff.keyword, 'x');
          }
        }
      });
    }

    await test('⑥ 命令面板里搜到的任务项：上下键选中 + 回车，按各自状态落到不同页面（不再一律分析任务页）', async () => {
      const tasks = [
        { id: 1, task_code: 'ZZ-1', task_name: '甲', task_status: 'draft' },
        { id: 2, task_code: 'ZZ-2', task_name: '乙', task_status: 'result_generated' },
        { id: 3, task_code: 'ZZ-3', task_name: '丙', task_status: 'feedback_completed' },
      ];
      const landed = [];
      for (let i = 0; i < tasks.length; i++) {
        const p = mountPalette({ withTaskCenter: true, tasks });
        const html = await paletteSearch(p, 'ZZ-');
        assert.ok(html.includes('ZZ-1') && html.includes('ZZ-2') && html.includes('ZZ-3'), '三条任务都应在结果里：' + html.slice(0, 200));
        const key = p.els.cmdkInput._l.keydown[0];
        for (let k = 0; k < i; k++) key(keyEv('ArrowDown'));
        key(keyEv('Enter'));
        landed.push(p.jumps[0]);
      }
      assert.deepStrictEqual(landed, ['page-task-center', 'page-decision-center', 'page-feedback-center']);
      assert.ok(/run: function \(\) \{ _jumpToTask\(t2\); \}/.test(cpSrc), '任务项的 run 走 _jumpToTask');
      assert.ok(!/switchPage\('page-task-center'\)/.test(cpSrc), '不得再硬编码分析任务页');
    });

    await test('⑥ 输入法不跳页，过期搜索不覆盖，新会话不能执行旧命令', async () => {
      const task = { id: 17, task_code: '工单七', task_status: 'result_generated' };
      const p = mountPalette({ tasks: [task], packaged: true });
      p.r.window.openCommandPalette();
      const input = p.els.cmdkInput, press = input._l.keydown[0];
      input._l.compositionstart[0]();
      input.value = '工单';
      input._l.input[0]({isComposing:true});
      press(keyEv('Enter'));
      assert.deepStrictEqual(p.jumps, []);
      input._l.compositionend[0](); press({...keyEv('Enter'), keyCode:229});
      await sleep(220);
      assert.ok(p.els.cmdkList.innerHTML.includes('工单七'));
      p.r.context.currentUserInfo = { id: 55, role: 'operator' };
      press(keyEv('Enter'));
      assert.deepStrictEqual(p.jumps, []);
      assert.strictEqual(p.els.cmdkList.innerHTML, '');
      let release;
      p.r.window.api.task.list = () => new Promise(resolve => { release = resolve; });
      p.r.window.openCommandPalette();
      input.value='工单'; input._l.input[0](); await sleep(220);
      p.r.window.api.task.list = async () => ({tasks:[]});
      input.value='分析任务'; input._l.input[0](); await sleep(220);
      release({tasks:[task]}); await sleep(0);
      assert.ok(p.els.cmdkList.innerHTML.includes('分析任务') && !p.els.cmdkList.innerHTML.includes('工单七'));
      p.r.context.isPageAllowedForCurrentRole = () => false;
      press(keyEv('Enter'));
      assert.deepStrictEqual(p.jumps, []);
    });
    await test('⑥ 操作员面板不检索管理员资料，不展示未授权页和已撤入口', async () => {
      const hidden = ['page-attention-center','page-ml-monitor','page-economics-center','page-settings','page-scaleup-center'];
      const p = mountPalette({ packaged:true, extraGlobals: {
        pageTitles: Object.fromEntries(hidden.map(pid=>[pid, '隐藏页'])),
        isPageAllowedForCurrentRole: pid => !['page-rules-center','page-audit-center','page-settings'].includes(pid)
      } });
      let reads = 0;
      p.r.window.__securityProfile = 'single_user';
      p.r.window.PAGE_FEATURE_KEYS = {'page-scaleup-center':'scaleup'};
      p.r.window.featureVisible = () => false;
      p.r.window.moduleEnabled = () => false;
      p.r.window.api.rule.listConstraintRules = p.r.window.api.field.listAll = async () => { reads++; return []; };
      assert.ok(!(await paletteSearch(p, '隐藏页')).includes('隐藏页'));
      assert.strictEqual(reads,0);
    });

    // ⑦ 分组标题样式 ─────────────────────────────────────────────────────────────
    await test('⑦ 保密与审计页签条：分组标题带专用类、无 tabindex / 无 action / 无 role=button；页签仍可点', async () => {
      const { el } = await renderAudit('external');
      const titles = el.innerHTML.match(/<span class="audit-tab-group-title"[^>]*>[^<]*<\/span>/g) || [];
      assert.strictEqual(titles.length, 2, '两组都应有标题：' + titles.length);
      for (const t of titles) {
        assert.ok(!/tabindex|data-act|role="button"|onclick/i.test(t), '标题不可聚焦、不可点：' + t);
        assert.ok(/role="presentation"/.test(t), '标题应声明为非交互');
      }
      assert.ok(titles[0].includes('记录') && titles[1].includes('外发与知识配置'));
      assert.ok(!/style="[^"]*font-size[^"]*"/.test(titles.join('')), '样式进样式表，不再内联');
      const tabs = el.innerHTML.match(/<div class="audit-tab[ "][^>]*>/g) || [];
      assert.ok(tabs.length >= 8 && tabs.every((x) => x.includes('data-act="audit.switchTab"')), '页签仍是可点的页签');
    });

    await test('⑦ 样式：标题比页签字号更小、竖线分隔、不响应鼠标、不可选中、没有 hover 规则', () => {
      const rule = (sel) => { const m = new RegExp(sel.replace(/[.[\]"=]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(cssSrc); return m ? m[1] : null; };
      const title = rule('.audit-tab-group-title');
      const tab = rule('.audit-tab');
      assert.ok(title && tab, '样式应存在');
      const px = (s) => Number(/font-size:\s*calc\((\d+)px/.exec(s)[1]);
      assert.ok(px(title) < px(tab), `标题字号 ${px(title)} 应小于页签 ${px(tab)}`);
      assert.ok(/pointer-events:\s*none/.test(title) && /user-select:\s*none/.test(title) && /cursor:\s*default/.test(title), '不响应鼠标 / 不可选 / 默认光标');
      const sep = rule('.audit-tab-group-title[data-audit-group="config"]');
      assert.ok(sep && /border-left:\s*2px solid/.test(sep), '第二组前应有竖线分隔');
      assert.ok(!/\.audit-tab-group-title[^{]*:hover/.test(cssSrc), '标题不得有 hover 规则');
    });

    // ⑧ 全部确认 ─────────────────────────────────────────────────────────────────
    await test('⑧ 驾驶舱待办「分析发现」：有未处理发现才出「全部确认」，按钮只带当前列出的未处理那几条', () => {
      const { r } = mountDashboard({});
      const html = r.context._todoFindings(FINDINGS);
      assert.ok(html.includes('data-todo-ack-all="1"') && html.includes('data-act="dash.ackAllFindings"'), '应有全部确认按钮');
      assert.ok(html.includes('data-arg="rec:11,rec:14"'), '只带未处理的两条，已确认 / 静默的不带：' + /data-act="dash.ackAllFindings"[^>]*/.exec(html));
      const none = r.context._todoFindings({ counts: { critical: 0, high: 0, medium: 0, total: 0 }, findings: [] });
      assert.ok(!none.includes('dash.ackAllFindings'), '没有可确认的发现就不出按钮');
      const na = r.context._todoFindings(null);
      assert.ok(!na.includes('dash.ackAllFindings'), '读不到数据也不出按钮');
    });

    await test('⑧ 点「全部确认」先弹确认窗说明条数，确认之前一次写操作都没有', async () => {
      const calls = { bulk: 0, ack: 0 };
      const api = { attention: { bulkAck: async () => { calls.bulk++; return { ok: true, data: { acked: 0, denied: 0 } }; }, setAck: async () => { calls.ack++; return { ok: true }; }, getOutstanding: async () => ({ ok: true, data: { counts: { total: 2 } } }) } };
      const m = mountDashboard(api);
      m.r.actions['dash.ackAllFindings'](['rec:11', 'rec:14']);
      assert.strictEqual(m.confirms.length, 1, '应弹确认窗');
      assert.ok(m.confirms[0].msg.includes('2 条'), '应说明条数：' + m.confirms[0].msg);
      assert.deepStrictEqual(calls, { bulk: 0, ack: 0 }, '确认之前不得写');
      m.r.actions['dash.ackAllFindings']([]);
      m.r.actions['dash.ackAllFindings'](['abc', 'rec:0', '../x']);
      assert.strictEqual(m.confirms.length, 1, '没有合法发现键不弹窗');
      assert.ok(m.r.toasts.some((x) => x.type === 'info'), '应提示没有可确认的发现');
    });

    await test('⑧ 列出的恰好是全部未处理 → 走既有批量确认通道（单次、不带筛选），确认后刷新驾驶舱与角标', async () => {
      const bulk = [], ack = [];
      const api = { attention: {
        bulkAck: async (p) => { bulk.push(p); return { ok: true, data: { acked: 2, denied: 0 } }; },
        setAck: async (p) => { ack.push(p); return { ok: true }; },
        getOutstanding: async () => ({ ok: true, data: { counts: { total: 2 } } }),
      } };
      const m = mountDashboard(api);
      m.r.actions['dash.ackAllFindings'](['rec:11', 'rec:14']);
      await m.confirms[0].cb();
      assert.deepStrictEqual(plain(bulk), [{}], '批量通道调用一次，不带筛选');
      assert.strictEqual(ack.length, 0);
      assert.ok(m.r.toasts.some((x) => x.type === 'success' && x.message.includes('2')), '应提示已确认 2 条');
      assert.strictEqual(m.calls.render, 1); assert.strictEqual(m.calls.badge, 1);
    });

    await test('⑧ 还有没列出的（总数大于列出条数）→ 只逐条确认列出的，绝不走会顺带确认没列出的批量通道', async () => {
      const bulk = [], ack = [];
      const api = { attention: {
        bulkAck: async (p) => { bulk.push(p); return { ok: true, data: { acked: 9, denied: 0 } }; },
        setAck: async (p) => { ack.push(p); return { ok: true }; },
        getOutstanding: async () => ({ ok: true, data: { counts: { total: 9 } } }),
      } };
      const m = mountDashboard(api);
      m.r.actions['dash.ackAllFindings'](['rec:11', 'rec:14']);
      await m.confirms[0].cb();
      assert.strictEqual(bulk.length, 0, '不得走批量通道');
      assert.deepStrictEqual(plain(ack), [{ findingKey: 'rec:11', state: 'acknowledged' }, { findingKey: 'rec:14', state: 'acknowledged' }]);
      assert.strictEqual(m.calls.render, 1);
    });

    await test('⑧ 无权限的条数如实说（警示提示），批量失败时给出原因且不刷新', async () => {
      const partial = mountDashboard({ attention: {
        bulkAck: async () => ({ ok: true, data: { acked: 1, denied: 1 } }), setAck: async () => ({ ok: true }),
        getOutstanding: async () => ({ ok: true, data: { counts: { total: 2 } } }),
      } });
      partial.r.actions['dash.ackAllFindings'](['rec:11', 'rec:14']);
      await partial.confirms[0].cb();
      assert.ok(partial.r.toasts.some((x) => x.type === 'warning' && x.message.includes('因无权限未处理')), '应如实报告无权限条数');
      const bad = mountDashboard({ attention: {
        bulkAck: async () => ({ ok: false, errorMsg: '写入失败' }), setAck: async () => ({ ok: true }),
        getOutstanding: async () => ({ ok: true, data: { counts: { total: 2 } } }),
      } });
      bad.r.actions['dash.ackAllFindings'](['rec:11', 'rec:14']);
      await bad.confirms[0].cb();
      assert.ok(bad.r.toasts.some((x) => x.type === 'error'), '失败应报错');
      assert.strictEqual(bad.calls.render, 0, '失败不刷新');
    });

    // ⑨ 英文词条 ─────────────────────────────────────────────────────────────────
    await test('⑨ 新增文案都有英文词条', () => {
      for (const k of ['脱敏上下文预览', '加载脱敏上下文预览', '全部确认', '当前没有可确认的发现', '核对这个任务将交给大模型的脱敏内容与逐字段脱敏级别；点击后才会构建，不会自动外发。',
        '将确认当前列出的 {n} 条未处理发现。此操作只标记已确认，不会自动采纳建议或改变任务状态。', '配置修改记录']) {
        assert.ok(en.includes(`"${k}":`) || en.includes(`'${k}':`), `en.js 缺词条：${k}`);
      }
    });

    // ⑩ 收据 ─────────────────────────────────────────────────────────────────────
    await test('⑩ 收据：全部变异反例收据（每条红在预期断言、源文件逐字节还原）', () => {
      const base = path.join(root, 'docs', 'V6.8', '取证', '运行产物');
      const dirs = fs.readdirSync(base).filter((n) => /^S5-3-\d{8}$/.test(n)).sort();
      assert.ok(dirs.length >= 1, '没有 S5-3-<日期> 收据目录');
      const cxDir = path.join(base, dirs[dirs.length - 1], 'counterexamples');
      const cx = fs.existsSync(cxDir) ? fs.readdirSync(cxDir).filter((n) => /^cx-s5-3-.*\.txt$/.test(n)) : [];
      assert.ok(cx.length >= 40, `变异反例收据只有 ${cx.length} 份`);
      for (const f of cx) {
        const text = fs.readFileSync(path.join(cxDir, f), 'utf8');
        assert.ok(/restored_identical=yes/.test(text), `${f} 没有逐字节还原`);
        assert.ok(/预期转红（任一）：.* → 是/.test(text), `${f} 没有红在预期断言`);
      }
    });

    console.log(`v68-s5-3-entry-consolidation: ${total - failed} 通过，${failed} 失败`);
    app.exit(failed ? 1 : 0);
  } catch (error) {
    console.error(error && error.stack || error);
    app.exit(1);
  }
})();
