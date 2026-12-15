'use strict';

/**
 * V6.8 S5-1（R25）· 驾驶舱收拢：只留四块。
 *
 *   ① 四块齐全且只有四块：开工清单 / 待办 / 本厂数据引擎只读卡 / 图谱一行就绪；每块带 data-dash-block 身份，
 *      网格的直接子项逐个核对（多一块、少一块、没标身份都红）；开工清单全部完成或操作员视图时它自己隐藏，其余三块不受影响
 *   ② 待办四类各有夹具计数一致：待决策 / 待反馈 / 导入例外 / 待确认草稿规则，行上的数字、按钮上的数字、跳转目标与夹具一致；
 *      导入例外用真实库里的质量例外与真实服务查询（阻断 + 严重、未处理，与「处理质量例外」抽屉同口径）；
 *      操作员没有导入例外一行；读不到的行说「暂不可用」而不是 0；分析发现并入同一块（计数、前几条、前往、确认）
 *   ③ 被撤的指标与入口不可达：ML 健康度 / 漂移 / 差分隐私预算指标条、流程管道、工艺一张图、知识底座、四域迷你卡的函数与动作已删，
 *      首屏渲染时对应的 IPC 一次都不拉；独立的「分析发现汇聚」页除路由表 / 容器 / 脚本标签外没有任何入口，角标弹窗已删
 *   ④ 角标跳转：顶栏角标仍在，点击回驾驶舱全局场景并定位到待办块（只定位一次）
 *   ⑤ 能力进度并入引擎卡：单机档只读、受控档整段可点；不露内部编码；引擎卡原有的只读 / 单按钮约束不退
 *   ⑥ 版面：网格不再有按子项数写死的行模板，S3-4 的 72px 止血已撤；块的样式有定义
 *   ⑦ 门自检（反例）：块解析器对多一块 / 少一块 / 缺身份的网格给出红，证明 ① 看得见
 *   ⑧ 收据：亮色截图、变异反例收据落在 docs/V6.8/取证/运行产物/S5-1-*
 * 变异反例见 docs/V6.8/取证/运行产物/S5-1-*。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 界面上绝不能出现的内部标识（与 S3-4 同口径）。 */
const INTERNAL_ID = /[A-Z]{2,}_[A-Z0-9_]{2,}|#\d+|process_code|field_code|window_id|\bfcc_[a-z_]+\b|rec:\d+/;
const DASH = 'src/renderer/pages/page-dashboard.js';

/** 网格直接子项：返回 .dash-grid 下每个一级 div 的开标签。 */
function gridChildren(html) {
  const start = html.indexOf('<div class="dash-grid">');
  if (start < 0) return null;
  const re = /<(\/?)div\b[^>]*>/g;
  re.lastIndex = start;
  const out = [];
  let depth = 0; let m;
  while ((m = re.exec(html))) {
    if (m[1] === '/') { depth--; if (depth === 0) break; continue; }
    depth++;
    if (depth === 2) out.push(m[0]);
  }
  return out;
}
const blockIds = (html) => (gridChildren(html) || []).map((tag) => (/data-dash-block="([a-z]+)"/.exec(tag) || [])[1] || '(无身份)');

// ── 夹具 ───────────────────────────────────────────────────────────────────────
const TASKS = [
  ...['result_generated', 'result_generated', 'awaiting_expert_decision'].map((s, i) => ({ id: 10 + i, task_status: s, created_at: '2020-01-01T00:00:00.000Z' })),   // 待决策 3
  ...['decision_finalized', 'awaiting_feedback'].map((s, i) => ({ id: 20 + i, task_status: s, created_at: '2020-01-01T00:00:00.000Z' })),                             // 待反馈 2
  { id: 30, task_status: 'draft', created_at: new Date().toISOString() },
  { id: 31, task_status: 'calling_model', created_at: '2020-01-01T00:00:00.000Z' },
  { id: 32, task_status: 'archived', created_at: '2020-01-01T00:00:00.000Z' },
];
const EXPECT = { decision: 3, feedback: 2, import_exception: 5, draft_rule: 4, experience_draft: 2 };
const FINDINGS = {
  findings: [
    { findingKey: 'rec:1', taskId: 11, taskCode: 'T-0011', taskName: '催化裂化<b>调优</b>', severity: 'critical', title: '物理拦截', ackState: 'open' },
    { findingKey: 'rec:2', taskId: 12, taskCode: 'T-0012', taskName: '甲', severity: 'high', title: '验证存疑', ackState: 'open' },
    { findingKey: 'rec:3', taskId: 13, taskCode: 'T-0013', taskName: '乙', severity: 'medium', title: '待决策', ackState: 'claimed' },
    { findingKey: 'rec:4', taskId: 14, taskCode: 'T-0014', taskName: '丙', severity: 'medium', title: '待决策', ackState: 'acknowledged' },
    { findingKey: 'rec:5', taskId: 15, taskCode: 'T-0015', taskName: '丁', severity: 'medium', title: '待决策', ackState: 'muted' },
  ],
  counts: { total: 3, critical: 1, high: 1, medium: 1, muted: 1 },
  total: 4,
};
const READY = { base_readiness_status: 'READY', checks: ['TOPOLOGY_SCOPE', 'EDGE_CLASSIFICATION', 'MEASUREMENT_BINDING', 'MEASUREMENT_QUALITY', 'EXTERNAL_GOVERNANCE'].map((key) => ({ key, status: 'READY' })) };
const ENGINE = (profile) => ({ phase: 'ACCUMULATING', security_profile: profile, engine_enabled: true, progress: { current: 12, required: 30 }, reason_code: 'ACCUMULATING', paired_sample_count: 12, paired_batch_count: 3, last_run: { status: 'SUCCEEDED', finished_at: '2026-10-05T08:30:00.000Z' } });
const CAPS = { mlAvailable: true, items: Array.from({ length: 8 }, (_, i) => ({ key: 'cap_' + i, label: '能力' + i, current: 1, threshold: 10, runnable: i < 2, production_ready: i < 1, quality_blockers: [], next_actions: [] })) };

/** 全量 IPC 桩：记录每个调用；没给的通道一律 { ok:false }。 */
function makeApi(over = {}) {
  const calls = [];
  const base = {
    task: { list: async (q) => { calls.push(['task.list', q]); const st = q && q.task_statuses; return { tasks: st ? TASKS.filter((x) => st.includes(x.task_status)) : TASKS }; } },
    rule: { countDraftRules: async () => { calls.push(['rule.countDraftRules']); return { ok: true, data: { count: EXPECT.draft_rule } }; } },
    experienceDraft: { list: async () => { calls.push(['experienceDraft.list']); return { ok: true, data: { count: EXPECT.experience_draft, items: [] } }; } },   // V6.8 H14 第五类
    dataQuality: { listEvents: async (q) => { calls.push(['dataQuality.listEvents', q]); return { ok: true, data: new Array(EXPECT.import_exception).fill({ id: 'x' }) }; } },
    attention: { getOutstanding: async (q) => { calls.push(['attention.getOutstanding', q]); return { ok: true, data: FINDINGS }; }, setAck: async (q) => { calls.push(['attention.setAck', q]); return { ok: true }; } },
    license: { getStatus: async () => ({ valid: false }) },
    model: { listProviders: async () => [] },
    historian: { listBatches: async () => ({ ok: true, data: [] }) },
    graph: {
      listProcesses: async () => ({ ok: true, data: [{ process_code: 'fcc', process_name: '催化裂化' }] }),
      getReadiness: async () => ({ ok: true, data: READY }),
    },
    ml: { engineStatus: async () => ({ ok: true, data: ENGINE('single_user') }) },
    dashboard: { getCapabilityProgress: async (processCode) => ({ ok: true, data: { ...CAPS, process_code: processCode } }) },
  };
  const merged = { ...base };
  for (const k of Object.keys(over)) merged[k] = { ...(base[k] || {}), ...over[k] };
  // 包一层记录所有调用（含没给桩的通道）
  const wrap = (ns, obj) => new Proxy(obj, {
    get: (t, k) => {
      if (k in t) return t[k];
      return async (...a) => { calls.push([ns + '.' + String(k), ...a]); return { ok: false }; };
    },
  });
  const api = new Proxy({}, {
    get: (_t, ns) => {
      if (typeof ns !== 'string') return undefined;
      return wrap(ns, merged[ns] || {});
    },
  });
  return { api, calls };
}

/** 加载驾驶舱（可同时加载 index-actions），返回跑一遍 _loadDashboard 的结果。 */
function boot({ api, operator = false, extra = [], elements = {}, globals = {} } = {}) {
  const body = { innerHTML: '' };
  const els = { dashBody: body, ...elements };
  const switched = [];
  const env = loadRenderer([DASH, ...extra], {
    switchPage: (id) => switched.push(id),
    isOperatorRole: () => operator,
    document: { getElementById: (id) => els[id] || null, querySelector: () => null, querySelectorAll: () => [], readyState: 'complete', addEventListener() {} },
    window: { api, __securityProfile: 'single_user' },
    ...globals,
  });
  return { env, body, els, switched };
}
async function render(opts) {
  const b = boot(opts);
  await b.env.context._loadDashboard();
  await sleep(30);
  return { ...b, html: b.body.innerHTML };
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s5-1-'));
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'dash.db'));
    const db = database.getDatabase();
    db.pragma('foreign_keys = OFF');
    const { listQualityEvents } = require(dist('services', 'data-quality-event-service'));

    // ① 四块 ────────────────────────────────────────────────────────────────────
    await test('① 管理员首屏：恰好四块，顺序为 开工清单 / 待办 / 本厂数据引擎 / 图谱一行就绪，每块都带身份标记', async () => {
      const { api } = makeApi();
      const { html } = await render({ api });
      assert.deepStrictEqual(blockIds(html), ['startup', 'todo', 'engine', 'graph'], blockIds(html).join(','));
      for (const id of ['dashStartupChecklist', 'dashTodo', 'dashEngineCard', 'dashGraphReadiness']) assert.ok(html.includes(`id="${id}"`), id);
    });

    await test('① 开工清单全部完成 → 它自己隐藏，其余三块照常；操作员视图同样不出开工清单', async () => {
      const done = makeApi({
        license: { getStatus: async () => ({ valid: true }) },
        graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 'fcc', process_name: '催化裂化' }] }), getReadiness: async () => ({ ok: true, data: READY }) },
        model: { listProviders: async () => [{ enabled: 1 }] },
        historian: { listBatches: async () => ({ ok: true, data: [{ id: 1 }] }) },
        task: { list: async (q) => { const st = q && q.task_statuses; return { tasks: st ? TASKS.filter((x) => st.includes(x.task_status)) : TASKS }; } },
      });
      const { html } = await render({ api: done.api });
      assert.deepStrictEqual(blockIds(html), ['todo', 'engine', 'graph']);
      const op = await render({ api: makeApi().api, operator: true });
      assert.deepStrictEqual(blockIds(op.html), ['todo', 'engine', 'graph'], '操作员：没有开工清单；引擎卡仍显示（有状态可读）');
    });

    await test('① 其余三块缺数据时各自消失而不是占位：读不到引擎状态与图谱就绪度 → 只剩待办（操作员视图）', async () => {
      const { api } = makeApi({ graph: { listProcesses: async () => ({ ok: true, data: [] }) } });
      const { html } = await render({ api, operator: true });
      assert.deepStrictEqual(blockIds(html), ['todo']);
    });

    await test('① 首页上不再有别的块：旧指标条 / 流程管道 / 工艺一张图 / 知识底座 / 四域迷你卡的容器一个都不渲染', async () => {
      const { html } = await render({ api: makeApi().api });
      for (const gone of ['dash-kpi-strip', 'dash-pipe-card', 'dashGraphSlot', 'dash-main-area', 'dash-row-bottom', 'dashAssetsMini', 'dashTopLines', 'dash-bottom-mini"']) {
        assert.ok(!html.includes(gone), `首页仍渲染了 ${gone}`);
      }
      assert.strictEqual((gridChildren(html) || []).length, 4);
    });

    // ② 待办四类 ─────────────────────────────────────────────────────────────────
    const todoRows = (html) => [...html.matchAll(/data-todo-kind="([a-z_]+)" data-todo-count="(\d*)"/g)].map((m) => [m[1], m[2] === '' ? null : parseInt(m[2], 10)]);

    await test('② 待办四类：待决策 / 待反馈 / 导入例外 / 待确认草稿规则各一行，行上数字与夹具一致（3 / 2 / 5 / 4）', async () => {
      const { api } = makeApi();
      const { html } = await render({ api });
      assert.deepStrictEqual(todoRows(html), [['decision', EXPECT.decision], ['feedback', EXPECT.feedback], ['import_exception', EXPECT.import_exception], ['draft_rule', EXPECT.draft_rule], ['experience_draft', EXPECT.experience_draft]]);
      // 按钮上的数字与跳转目标
      const btn = (kind, act, arg) => {
        const row = html.slice(html.indexOf(`data-todo-kind="${kind}"`)); const end = row.indexOf('</button>');
        const seg = row.slice(0, end);
        assert.ok(seg.includes(`data-act="${act}"`) && seg.includes(`data-arg="${arg}"`), `${kind} 按钮的动作不对：${seg.slice(0, 260)}`);
        return seg;
      };
      assert.ok(btn('decision', 'dash.switchPage', 'page-decision-center').includes('dash-action-badge">3<'));
      assert.ok(btn('feedback', 'dash.switchPage', 'page-feedback-center').includes('dash-action-badge">2<'));
      assert.ok(btn('import_exception', 'dash.openImportExceptions', '').includes('dash-action-badge">5<'));
      assert.ok(btn('draft_rule', 'dash.switchPage', 'page-rules-center').includes('dash-action-badge">4<'));
      assert.ok(btn('experience_draft', 'dash.openExperienceDrafts', '').includes('dash-action-badge">2<'));
      assert.deepStrictEqual(plain(Object.keys(todoRows(html).reduce((o, [k]) => ({ ...o, [k]: 1 }), {}))), ['decision', 'feedback', 'import_exception', 'draft_rule', 'experience_draft']);
    });

    await test('② 数字来自对的来源：待决策 / 待反馈按任务状态集合各查一次，导入例外只数「未处理 + 阻断 / 严重」，草稿规则走 rule.countDraftRules', async () => {
      const { api, calls } = makeApi();
      await render({ api });
      const taskStatusQueries = calls.filter((c) => c[0] === 'task.list' && c[1] && c[1].task_statuses).map((c) => c[1].task_statuses.join(','));
      assert.ok(taskStatusQueries.includes('result_generated,awaiting_expert_decision'), taskStatusQueries.join(' | '));
      assert.ok(taskStatusQueries.includes('decision_finalized,awaiting_feedback'), taskStatusQueries.join(' | '));
      const q = calls.find((c) => c[0] === 'dataQuality.listEvents');
      assert.ok(q, '导入例外没有去查质量例外');
      assert.deepStrictEqual(plain(q[1]), { resolved: false, severities: ['critical', 'major'], limit: 500 });
      assert.ok(calls.some((c) => c[0] === 'rule.countDraftRules'), '草稿规则没有走 countDraftRules');
    });

    await test('② 导入例外用真实库对账：5 条未处理阻断 / 严重 + 干扰项（已处理 / 轻微 / 提示）→ 待办里只数那 5 条', async () => {
      const ins = db.prepare(`INSERT INTO data_quality_events (id, event_type, severity, message, resolved, created_at) VALUES (?,?,?,?,?,?)`);
      const now = new Date().toISOString();
      [['c1', 'critical', 0], ['c2', 'critical', 0], ['c3', 'critical', 0], ['m1', 'major', 0], ['m2', 'major', 0],
        ['r1', 'critical', 1], ['n1', 'minor', 0], ['n2', 'minor', 0], ['i1', 'info', 0]]
        .forEach(([id, sev, resolved]) => ins.run(id, 'GATE_EVENT', sev, '夹具', resolved, now));
      const { api } = makeApi({ dataQuality: { listEvents: async (q) => ({ ok: true, data: listQualityEvents(db, q) }) } });
      const { html } = await render({ api });
      assert.strictEqual(todoRows(html).find(([k]) => k === 'import_exception')[1], 5);
      assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM data_quality_events WHERE resolved=0 AND severity IN ('critical','major')`).get().n, 5, '夹具自身对账');
    });

    await test('② 操作员没有「导入例外」一行（该项只有管理员能处理），其余三类不变', async () => {
      const { html } = await render({ api: makeApi().api, operator: true });
      assert.deepStrictEqual(todoRows(html).map(([k]) => k), ['decision', 'feedback', 'draft_rule', 'experience_draft']);
    });

    await test('② 读不到的行说「暂不可用」而不是 0，且行上没有按钮；为 0 的行说「无」', async () => {
      const broken = makeApi({
        task: { list: async (q) => { if (q && q.task_statuses && q.task_statuses[0] === 'decision_finalized') throw new Error('boom'); return { tasks: [] }; } },
        dataQuality: { listEvents: async () => ({ ok: false }) },
        rule: { countDraftRules: async () => ({ ok: true, data: { count: 0 } }) },
      });
      const { html } = await render({ api: broken.api });
      assert.deepStrictEqual(todoRows(html), [['decision', 0], ['feedback', null], ['import_exception', null], ['draft_rule', 0], ['experience_draft', 2]]);
      const seg = (kind) => { const i = html.indexOf(`data-todo-kind="${kind}"`); return html.slice(i, html.indexOf('</div>', i)); };
      assert.ok(seg('feedback').includes('暂不可用') && !seg('feedback').includes('<button'));
      assert.ok(seg('import_exception').includes('暂不可用') && !seg('import_exception').includes('<button'));
      assert.ok(seg('decision').includes('>无<') && !seg('decision').includes('<button'));
    });

    await test('② 分析发现并入待办块：计数三类、前几条（已确认 / 已静默的不列）、前往决策与就地确认；任务名转义；不露内部编码', async () => {
      const { html, env } = await (async () => { const r = await render({ api: makeApi().api }); return { html: r.html, env: r.env }; })();
      const todo = html.slice(html.indexOf('id="dashTodo"'), html.indexOf('id="dashEngineCard"'));
      assert.ok(todo.includes('data-todo-section="findings"'));
      assert.ok(/物理拦截<\/span>|物理拦截 1/.test(todo) && todo.includes('验证存疑 1') && todo.includes('待决策 1'), '三类计数');
      const listed = [...todo.matchAll(/data-todo-finding="([^"]+)"/g)].map((m) => m[1]);
      assert.deepStrictEqual(listed, ['rec:1', 'rec:2', 'rec:3'], '已确认 / 已静默的不再列出');
      assert.ok(todo.includes('催化裂化&lt;b&gt;调优&lt;/b&gt;') && !todo.includes('<b>调优'), '任务名转义');
      assert.ok(/data-act="dash\.openFinding" data-arg="11"/.test(todo) && /data-act="dash\.ackFinding" data-arg="rec:1"/.test(todo));
      assert.ok(!INTERNAL_ID.test(todo.replace(/<[^>]+>/g, ' ')), '待办块不得露出内部标识');
      assert.ok(typeof env.actions['dash.openFinding'] === 'function' && typeof env.actions['dash.ackFinding'] === 'function' && typeof env.actions['dash.openImportExceptions'] === 'function', '三个委托动作必须注册');
    });

    await test('② 分析发现的动作：前往决策 → 记任务定位并切到决策中心；确认 → setAck(acknowledged) 后刷新角标与驾驶舱；导入例外 → 打开质量例外抽屉（抽屉脚本缺失时退回数据接入页）', async () => {
      const { api, calls } = makeApi();
      let badge = 0; let drawer = 0;
      const r = boot({ api, globals: { window: { api, __securityProfile: 'single_user', refreshAttentionBadge: () => { badge++; }, dgQOpenResolve: () => { drawer++; } } } });
      const targets = [];
      r.env.window.openDecisionForTask = id => { targets.push(id); r.switched.push('page-decision-center'); };
      r.env.actions['dash.openFinding'](11);
      assert.deepStrictEqual(r.switched, ['page-decision-center']);
      assert.deepStrictEqual(targets, [11]);
      r.env.actions['dash.openImportExceptions']();
      assert.strictEqual(drawer, 1); assert.deepStrictEqual(r.switched, ['page-decision-center'], '抽屉在位时不切页');
      const ackedBefore = calls.length;
      r.env.context.renderDashboard = async () => {};   // 重渲染不是本条要守的
      await r.env.actions['dash.ackFinding']('rec:1');
      assert.ok(calls.slice(ackedBefore).some((c) => c[0] === 'attention.setAck' && c[1].findingKey === 'rec:1' && c[1].state === 'acknowledged'));
      assert.strictEqual(badge, 1);
      const r2 = boot({ api });
      r2.env.actions['dash.openImportExceptions']();
      assert.deepStrictEqual(r2.switched, ['page-data-gateway']);
    });

    // ③ 被撤的指标与入口 ───────────────────────────────────────────────────────────
    await test('③ 指标条上的 ML 健康度 / 漂移 / 差分隐私预算：首屏文案里没有，对应 IPC 一次都不拉', async () => {
      const { api, calls } = makeApi();
      const { html } = await render({ api });
      const text = html.replace(/<[^>]+>/g, ' ');
      for (const word of ['AI 引擎健康度', 'AI 分析引擎健康度', '外发算力额度', '新颖度', '漂移', '差分隐私', '核心行动焦点', '风险预警与待办行动']) assert.ok(!text.includes(word), `首屏仍有「${word}」`);
      const used = new Set(calls.map((c) => c[0]));
      for (const ch of ['ml.health', 'ml.driftStatus', 'audit.getDpBudget', 'lineage.getModeStats', 'corpus.getStats', 'ml.sampleClassStats', 'graph.getStats', 'dict.listFields', 'rule.listConstraintRules', 'graph.listNodes', 'graph.listEdges', 'econ.equipmentLoss', 'dashboard.sceneSummary']) {
        assert.ok(!used.has(ch), `首屏仍在拉 ${ch}（该数据已没有出口）`);
      }
    });

    await test('③ 被撤块的渲染函数与委托动作都已删除（不是藏起来）', async () => {
      const { env } = boot({ api: makeApi().api });
      for (const fn of ['_kpiStrip', '_kpiRow', '_kpiCard', '_pipelineCard', '_riskCard', '_riskRow', '_actionBtn', '_bottomMiniRow', '_assetsCard', '_assetRow', '_processGraphSvg', '_loadProcessGraphAsync', '_sceneSummaryRow', '_dashTopLines', '_fetchMlHealth', '_fetchDriftStatus', '_fetchDpBudget', '_fetchModeStats']) {
        assert.strictEqual(typeof env.context[fn], 'undefined', `${fn} 还在`);
      }
      for (const fn of ['dashGotoStageByKey', 'dashboardOpenKpi', 'dashOpenKnowledgeBaseDetail']) assert.strictEqual(typeof env.window[fn], 'undefined', `window.${fn} 还在`);
      for (const act of ['dash.openKnowledgeBaseDetail', 'dash.gotoStageByKey', 'dash.openKpi']) assert.strictEqual(env.actions[act], undefined, `动作 ${act} 还注册着`);
      const src = read(...DASH.split('/'));
      assert.ok(!/ml\.health\(|driftStatus|getDpBudget/.test(src), '驾驶舱源码里不应再有这三个指标的取数');
    });

    await test('③ 独立的「分析发现汇聚」页没有任何入口：只剩路由表 / 容器 / 脚本标签；角标弹窗及其三个动作已删', async () => {
      const rendererDir = path.join(root, 'src', 'renderer');
      const strip = (src, html) => (html ? src.replace(/<!--[\s\S]*?-->/g, '') : src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1'));
      const hits = [];
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { if (e.name === 'locales' || e.name === 'assets') continue; walk(p); continue; }
          if (!/\.(js|html)$/.test(e.name) || e.name === 'page-attention-center.js') continue;
          const rel = path.relative(rendererDir, p).replace(/\\/g, '/');
          strip(fs.readFileSync(p, 'utf8'), e.name.endsWith('.html')).split(/\r?\n/).forEach((l) => { if (/page-attention-center|openAttentionPopup|attn\.openCenter|renderAttentionCenter/.test(l)) hits.push(rel + ':' + l.trim()); });
        }
      };
      walk(rendererDir);
      const allowed = [
        (h) => h === 'index.html:<div id="page-attention-center" class="page">',
        (h) => h === 'index.html:<script src="pages/page-attention-center.js"></script>',
        (h) => /^app\.js:'page-attention-center':\s+'[^']*',?$/.test(h),
        (h) => h === "app.js:case 'page-attention-center': renderAttentionCenter(); break;",
      ];
      const others = hits.filter((h) => !allowed.some((ok) => ok(h)));
      assert.deepStrictEqual(others, [], `这些位置仍可进入分析发现汇聚页：\n  ${others.join('\n  ')}`);
      assert.strictEqual(hits.filter((h) => h.startsWith('app.js:')).length, 3, 'app.js 应只剩标题 / 副标题 / 渲染分发三处');
      const page = loadRenderer(['src/renderer/pages/page-attention-center.js'], { switchPage: () => {}, window: { api: {} } });
      for (const act of ['attn.closeModal', 'attn.openCenter', 'attn.popupGoto']) assert.strictEqual(page.actions[act], undefined, `${act} 还注册着`);
      assert.strictEqual(typeof page.window.openAttentionPopup, 'undefined');
      assert.ok(!/nav-item[^>]*data-page="page-attention-center"/.test(read('src', 'renderer', 'index.html')), '侧栏不得有汇聚页入口');
    });

    await test('③ 只撤入口不删后端：attention 的 IPC / preload 通道、汇聚页渲染入口都还在', () => {
      const ipcAll = fs.readdirSync(path.join(root, 'src', 'main', 'ipc')).filter((n) => n.endsWith('.ts')).map((n) => read('src', 'main', 'ipc', n)).join('\n');
      for (const ch of ['attention:getOutstanding', 'attention:setAck', 'attention:bulkAck', 'dataQuality:listEvents', 'rule:countDraftRules']) assert.ok(ipcAll.includes(`'${ch}'`), `IPC ${ch} 被删了`);
      const preload = read('src', 'main', 'preload.ts');
      for (const m of ['getOutstanding', 'setAck', 'bulkAck']) assert.ok(new RegExp('\\b' + m + '\\s*:').test(preload), `preload 缺 ${m}`);   // 按「键名:」精确匹配，防止被改名后子串仍命中
      assert.ok(/function renderAttentionCenter|async function renderAttentionCenter/.test(read('src', 'renderer', 'pages', 'page-attention-center.js')));
    });

    await test('③ 取数出口退役（H12 复核，R-C）：graph:getStats / ml:driftStatus / lineage:getModeStats 的 preload 出口已撤，主进程 handler 仍在，并登记 backend-only（owner V6.8-S5-1）', () => {
      const preload = read('src', 'main', 'preload.ts');
      const ipcAll = fs.readdirSync(path.join(root, 'src', 'main', 'ipc')).filter((n) => n.endsWith('.ts')).map((n) => read('src', 'main', 'ipc', n)).join('\n');
      for (const ch of ['graph:getStats', 'ml:driftStatus', 'lineage:getModeStats']) {
        assert.ok(!preload.includes(`ipcRenderer.invoke('${ch}'`), `preload 不应再暴露 ${ch}`);
        assert.ok(ipcAll.includes(`'${ch}'`), `主进程 handler ${ch} 被删了`);
        const allow = require(path.join(root, 'scripts', 'ipc-contract-check.js')).BACKEND_ONLY_ALLOWLIST.find((e) => e.channel === ch);
        assert.ok(allow && allow.owner === 'V6.8-S5-1' && allow.reason && allow.reviewDate, `${ch} 必须登记 backend-only（owner V6.8-S5-1）`);
      }
    });

    // ④ 角标跳转 ───────────────────────────────────────────────────────────────────
    await test('④ 顶栏角标仍在，点击 → 回驾驶舱全局场景并定位到待办块；定位只发生一次', async () => {
      const html = read('src', 'renderer', 'index.html');
      assert.ok(/<button id="attnBadge" class="attn-badge" data-action="idx\.openAttention"/.test(html), '角标按钮必须保留并指向 idx.openAttention');
      assert.ok(/id="attnBadgeCount"/.test(html));
      assert.ok(/window\.refreshAttentionBadge = function/.test(read('src', 'renderer', 'app.js')), '角标计数刷新必须保留');
      let scrolled = 0; let focused = 0;
      const todoEl = { scrollIntoView: () => { scrolled++; }, focus: () => { focused++; } };
      const { api } = makeApi();
      const r = boot({ api, extra: ['src/renderer/pages/index-actions.js'], elements: { dashTodo: todoEl } });
      assert.strictEqual(typeof r.env.actions['idx.openAttention'], 'function', '角标动作必须注册');
      r.env.context._dashScene = 'scaleup';                      // 停在别的场景
      r.env.actions['idx.openAttention']();
      assert.deepStrictEqual(r.switched, ['page-dashboard']);
      assert.strictEqual(r.env.context._dashScene, 'global', '必须回到全局场景');
      assert.strictEqual(scrolled, 0, '切页本身不滚动，等待办块渲染出来');
      await r.env.context._loadDashboard(); await sleep(20);
      assert.strictEqual(scrolled, 1, '待办块渲染后应定位到它'); assert.strictEqual(focused, 1);
      await r.env.context._loadDashboard(); await sleep(20);
      assert.strictEqual(scrolled, 1, '定位只发生一次（普通刷新不再抢滚动）');
      const idx = read('src', 'renderer', 'pages', 'index-actions.js');
      assert.ok(!/openAttentionPopup/.test(idx), '角标动作不得再开弹窗');
    });

    // ⑤ 引擎卡并入能力进度 ───────────────────────────────────────────────────────────
    await test('⑤ 能力进度并入引擎卡：单机档只读（无按钮 / 无委托动作），管理员视图才有；内容为生产就绪数与技术可运行数；不露内部编码', async () => {
      const { api } = makeApi();
      const slot = { innerHTML: '' };
      const r = await render({ api, elements: { dashCapMini: slot } });
      const card = r.html.slice(r.html.indexOf('id="dashEngineCard"'), r.html.indexOf('id="dashGraphReadiness"'));
      assert.ok(card.includes('id="dashCapMini"'), '引擎卡里有能力进度槽位');
      assert.ok(!/<button|<input|<select|<a\s|data-act|href=/i.test(card), '单机档引擎卡只读');
      const text = slot.innerHTML.replace(/<[^>]+>/g, ' ');
      assert.ok(text.includes('能力进度') && /1\s*\/\s*8/.test(text) && /项生产证据已就绪/.test(text) && text.includes('技术可运行 2 / 8'), text);
      assert.ok(!INTERNAL_ID.test(text), `能力进度露出了内部标识：${(text.match(INTERNAL_ID) || [])[0]}`);
      assert.ok(!/cap_\d|production_ready|runnable/.test(slot.innerHTML), '不露字段编码');
      const op = await render({ api, operator: true, elements: { dashCapMini: { innerHTML: '' } } });
      assert.ok(!op.html.includes('dashCapMini'), '操作员视图没有能力进度');
    });

    await test('⑤ 受控档：引擎卡仍是「一个模型治理按钮」，能力进度一段可点（div，不是第二个按钮）并打开能力详情', async () => {
      const ctrl = makeApi({ ml: { engineStatus: async () => ({ ok: true, data: ENGINE('controlled') }) } });
      const r = await render({ api: ctrl.api });
      const card = r.html.slice(r.html.indexOf('id="dashEngineCard"'), r.html.indexOf('id="dashGraphReadiness"'));
      assert.strictEqual((card.match(/<button/g) || []).length, 1, '整张卡只有一个按钮');
      assert.ok(/<button[^>]*data-act="dash\.openModelGovernance"/.test(card));
      assert.ok(/id="dashCapMini"[^>]*data-act="dash\.openCapabilityDetail"/.test(card), '能力进度一段可点');
      assert.strictEqual(typeof r.env.actions['dash.openCapabilityDetail'], 'function');
      assert.strictEqual(typeof r.env.window.dashOpenCapabilityDetail, 'function', '详情抽屉函数仍在，受控档可达');
    });

    await test('⑤ 引擎卡原约束不退：七态文案走原纯函数、无引擎状态时不出卡、名字转义', async () => {
      const bad = makeApi({ graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 'p', process_name: '<img src=x onerror=alert(1)>' }] }), getReadiness: async () => ({ ok: true, data: READY }) } });
      const r = await render({ api: bad.api, operator: true });
      assert.ok(!r.html.includes('<img') && r.html.includes('&lt;img'), '工艺名必须转义');
      const none = makeApi({ ml: { engineStatus: async () => ({ ok: false }) } });
      const r2 = await render({ api: none.api, operator: true });
      assert.ok(r2.html.includes('dashEngineCard') && r2.html.includes('暂无法读取'), '读不到状态保留工艺并明确未知');
      assert.ok(!r2.html.includes('生产合格训练样本 0 条'), '未知状态不伪装成零');
      const model = plain(r.env.window.dashEngineCardModel(ENGINE('single_user')));
      assert.strictEqual(model.headline, '积累数据中');
    });

    // ⑥ 版面 ─────────────────────────────────────────────────────────────────────
    await test('⑥ 网格理顺：.dash-grid 没有按子项数写死的行模板，S3-4 的 72px 止血已撤；四个块都有样式', () => {
      const css = read('src', 'renderer', 'styles.css').replace(/\r\n/g, '\n');
      const rule = /\.dash-grid\s*\{([^}]*)\}/.exec(css);
      assert.ok(rule, '找不到 .dash-grid 规则');
      assert.ok(!/grid-template-rows/.test(rule[1]), '.dash-grid 不得再写死行模板');
      assert.ok(!/minmax\(72px/.test(css), '72px 下限止血应已撤');
      assert.ok(!/dashTopLines/.test(css) && !/dash-kpi-strip|dash-main-area|dash-row-bottom|dash-pipe\b/.test(css), '旧版面的样式不应残留');
      const bare = css.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, '');   // 去掉 @media 段，只看常规规则
      for (const cls of ['dash-block--startup', 'dash-block--todo', 'dash-block--engine', 'dash-block--graph']) {
        assert.ok(new RegExp('\\.' + cls + '\\s*\\{[^}]*grid-column').test(bare), `${cls} 没有自己的版面规则`);
      }
      assert.ok(!/grid-row\s*:\s*span/.test(bare), '不再有跨行块（跨行块会把相邻行撑出空档）');
      assert.ok(/@media \(max-width: 1000px\)[^\n]*\.dash-grid\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/.test(css), '窄窗口单列');
    });

    // ⑦ 门自检（反例）──────────────────────────────────────────────────────────────
    await test('⑦ 门自检：块解析器对「多一块 / 少一块 / 缺身份 / 顺序错」都能给出异常（① 看得见这些反例）', () => {
      const mk = (...tags) => '<div class="dash-grid">' + tags.map((t) => `<div class="gw-card" ${t}><span>x</span></div>`).join('') + '</div>';
      const good = mk('data-dash-block="startup"', 'data-dash-block="todo"', 'data-dash-block="engine"', 'data-dash-block="graph"');
      assert.deepStrictEqual(blockIds(good), ['startup', 'todo', 'engine', 'graph']);
      assert.deepStrictEqual(blockIds(mk('data-dash-block="startup"', 'data-dash-block="todo"', 'data-dash-block="engine"', 'data-dash-block="graph"', 'data-dash-block="kpi"')).length, 5, '多一块');
      assert.deepStrictEqual(blockIds(mk('data-dash-block="todo"', 'data-dash-block="engine"')).length, 2, '少块');
      assert.ok(blockIds(mk('data-dash-block="todo"', 'class="extra"')).includes('(无身份)'), '缺身份');
      assert.notDeepStrictEqual(blockIds(mk('data-dash-block="todo"', 'data-dash-block="startup"')), ['startup', 'todo'], '顺序');
    });

    // ⑧ 收据 ─────────────────────────────────────────────────────────────────────
    await test('⑧ 收据：亮色截图（PNG、非空）与全部变异反例收据（每条红在预期断言、源文件与 dist 逐字节还原）', () => {
      const base = path.join(root, 'docs', 'V6.8', '取证', '运行产物');
      const dirs = fs.readdirSync(base).filter((n) => /^S5-1-\d{8}$/.test(n)).sort();
      assert.ok(dirs.length >= 1, '没有 S5-1-<日期> 收据目录');
      const dir = path.join(base, dirs[dirs.length - 1]);
      const shotDir = path.join(dir, 'screenshots');
      const shots = fs.existsSync(shotDir) ? fs.readdirSync(shotDir).filter((n) => /light.*\.png$/i.test(n)) : [];
      assert.ok(shots.length >= 1, '缺少亮色截图');
      for (const s of shots) {
        const buf = fs.readFileSync(path.join(shotDir, s));
        assert.ok(buf.length > 10000 && buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a', `${s} 不是有效 PNG`);
      }
      const cxDir = path.join(dir, 'counterexamples');
      const cx = fs.existsSync(cxDir) ? fs.readdirSync(cxDir).filter((n) => /^cx-s5-1-.*\.txt$/.test(n)) : [];
      assert.ok(cx.length >= 44, `变异反例收据只有 ${cx.length} 份`);
      for (const f of cx) {
        const text = fs.readFileSync(path.join(cxDir, f), 'utf8');
        assert.ok(/restored_identical=yes/.test(text), `${f} 没有逐字节还原`);
        assert.ok(/预期转红（任一）：.* → 是/.test(text), `${f} 没有红在预期断言`);
      }
    });

    console.log(`v68-s5-1-dashboard: ${total - failed} 通过，${failed} 失败`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  } finally {
    try { require(dist('main', 'database')).closeDatabase(); } catch { /* 清理阶段忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode || 0);
  }
});
