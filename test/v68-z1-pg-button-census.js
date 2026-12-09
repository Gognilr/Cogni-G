'use strict';
/**
 * V6.8 Z1 · 工艺组态按钮普查（TC68-PG-CENSUS）
 *
 * 背景：工艺组态是客户上线第一站（搭工艺、维护字典、绑定测点），约 8.5k 行、133 个 pg.* 交互，
 * 但此前按钮级测试只点过 6 个；装机验收也只间接用过「从图谱导入结构」。首轮普查即抓到
 * 「保存基础信息」恒报失败（X6 2.x 节点无 setLabel，后端其实已存上）。
 *
 * 本门在真实 Electron 窗口里：
 *   ① 源码里渲染出的每个 pg.* action 都要被真实委托触发一次；漏登记处理函数时委托层打出
 *      「未注册的 action」，按失败计（漏登记＝点了没反应）；
 *   ② 走真实界面导入随包工艺包作为夹具（催化裂化；普查中再经「从文件导入」装入针状焦，带间歇设备）；
 *   ③ 按状态（两种视图 / 选中节点 / 管理菜单 / 编辑模式 / 右键菜单 / 任务数据条 / 周期设备 /
 *      DXF 预览 / 字典抽屉各 Tab）收集可见 pg.* 控件逐个触发；触发后新出现的控件（弹层或原地展开）
 *      再下钻，最多两层。每次触发后断言：无未捕获错误、无未处理的 Promise 拒绝、无「未注册 action」、
 *      无把内部错误漏给用户的提示（undefined / [object Object] / is not a function…）、关闭弹层后不留遮罩；
 *   ④ 覆盖率：声明的 pg.* 必须全部被触发过，或在 NOT_REACHED 里写明原因——新增按钮不被覆盖即红。
 *
 * 夹具边界：系统文件对话框在主进程桩掉（按状态返回夹具文件或取消）；二次验证框用测试自建的
 * 测试管理员密码自动通过；图谱写操作的硬许可证门（cognigraph.edit）在主进程桩成放行——签名私钥
 * 不进仓库，许可证门本身由 v67-j5 / FEAT01 守护。高危操作（重置基线 / 退役旧表）在普查末尾单独触发。
 *
 * 用法：node test/v68-z1-pg-button-census.js   （PG_CENSUS_VERBOSE=1 打印每次触发与提示）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');
const { firstLogin } = require('./helpers/ui-first-login');
const { declaredActions: scanDeclared, launchCensusApp, createCensusEngine, assertNoRendererGone } = require('./helpers/ui-action-census');
const { measurePgFullscreen, waitForPgFullscreenRefit } = require('./helpers/pg-fullscreen-refit');

const ROOT = path.resolve(__dirname, '..');
const ADMIN = { displayName: 'PG 普查管理员', username: 'pgcensus', password: 'PgCensus@12345' };
const VERBOSE = process.env.PG_CENSUS_VERBOSE === '1';
const MAX_DEPTH = 3;
// 切视图是「换状态」不是「打开新控件」：两视图后下钻它会在首个状态里就把组态视图的路径全吃掉（DXF 被提前入库、
// 工厂日历在未选工艺时被消费），各视图改由下方显式状态逐个普查
const NO_DRILL = new Set(['pg.viewModeChange']);

const PG_SOURCES = [
  'src/renderer/pages/page-process-graph.js',
  'src/renderer/pages/process-graph-view.js',
  'src/renderer/pages/process-graph-state.js',
  'src/renderer/pages/process-graph-api.js',
  ...fs.readdirSync(path.join(ROOT, 'src/renderer/pages/process-graph')).filter(f => f.endsWith('.js')).map(f => 'src/renderer/pages/process-graph/' + f),
];

const declaredActions = () => scanDeclared('pg.', PG_SOURCES);

/** 普查夹具里到不了的控件：每条必须写明原因。能补状态的不要写进来。 */
const NOT_REACHED = {
  'pg.runRootCausePath': '根因证据路径只对「按确认生产批次冻结」的数据提供（文件来源数据只有图上结构，挂根因名下会误导，界面不渲染该按钮）；普查夹具是回填得到的文件来源数据。服务由 v62-w3-rca 守护',
  'pg.dictDeriveEconomics': '经济模块默认关闭（E1 下线），字段字典不渲染「推导经济系数」按钮——按设计不可见',
  'pg.refreshNodeLoss': '「健康经济损失」卡片随经济模块关闭整块不渲染（E2/T2-2）——按设计不可见',
  // V6.8 S1-7：旧表「退役管理」界面入口已整块删除（pg.retireOldTables / 菜单项），不再声明也不再渲染；主进程 handler 保留，由 V6.7 J1（graph.retire）门守护
  // Z1 ㊽：叠加 / 回放 / 子图建任务原排除于此（夹具没有证据快照）。现以「历史库回填建任务」夹具（同事务冻结文件来源快照）
  // 经真实入口 openTaskOnGraph 进入任务数据条普查，三项已移出本表。
};

/** 派发型 action：同名不同参数是不同功能，按「名+参数」去重。 */
const DISPATCHERS = new Set(['pg.mgmt', 'pg.runDictAction', 'pg.runContextAction', 'pg.dictSwitchTab', 'pg.areaStageTab']);
/** 高危：普查结束后单独触发。 */
const HIGH_RISK = new Set(['pg.doResetBaseline']);
/** 破坏性：同一快照里排在最后触发。 */
// failures / clicked 由普查引擎提供（main 里赋值）
let failures = [];
let clicked = new Map();   // action name -> 次数

function writeDxfFixture(dir) {
  const g = (code, value) => `${code}\n${value}\n`;
  const file = path.join(dir, 'pg-census.dxf');
  fs.writeFileSync(file,
    g(0, 'SECTION') + g(2, 'ENTITIES')
    + g(0, 'INSERT') + g(8, '0') + g(2, 'PUMP') + g(10, '10.0') + g(20, '20.0') + g(30, '0.0')
    + g(0, 'INSERT') + g(8, '0') + g(2, 'TANK') + g(10, '60.0') + g(20, '20.0') + g(30, '0.0')
    + g(0, 'ENDSEC') + g(0, 'EOF'), 'utf8');
  return file;
}

async function main() {
  const declared = declaredActions();
  assert(declared.size >= 100, `声明的 pg.* action 只扫到 ${declared.size} 个，扫描口径失效`);

  const fixDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v68-pg-census-fx-'));
  const dxfFile = writeDxfFixture(fixDir);
  const packFile = path.join(ROOT, 'resources', 'industry-packs', 'needle-coke-demo.cgpack');
  assert(fs.existsSync(packFile), '夹具缺失：resources/industry-packs/needle-coke-demo.cgpack');
  let app;
  let userData;
  let probe;
  try {
    // 文件对话框：打开类按过滤器扩展名返回对应夹具（DXF / 工艺包），其余取消；保存类一律取消
    ({ app, userData, probe } = await launchCensusApp({
      label: 'v68-pg-census',
      fixtures: { dxf: dxfFile, pack: packFile },
      pickOpenFile: (opts, fx) => {
        const exts = [].concat(...(((opts || {}).filters) || []).map(f => f.extensions || [])).map(e => String(e).toLowerCase());
        if (exts.includes('dxf')) return fx.dxf;
        if (exts.includes('cgpack')) return fx.pack;
        return null;
      },
    }));
    const win = await app.firstWindow();
    probe.attachPage(win);   // H11：页面 crash 事件 + 主进程 render-process-gone / child-process-gone 原因采集
    const eng = createCensusEngine({
      win, prefix: 'pg.', pageId: 'page-process-graph', adminPassword: ADMIN.password,
      dispatchers: DISPATCHERS, subAttrRe: /^data-pg-[a-z-]*action$/, highRisk: HIGH_RISK, noDrill: NO_DRILL,
      maxDepth: MAX_DEPTH, verbose: VERBOSE,
      beforeRestore: async () => {
        // 残留的 DXF 预览会把未入库的候选节点留在画布上，污染后续状态
        await win.evaluate(async () => { if (document.getElementById('pgDxfBanner') && window.pgDxfCancelImport) await window.pgDxfCancelImport(); });
        await win.evaluate(() => { try { if (window._pgCloseGraphMgmtMenu) window._pgCloseGraphMgmtMenu(); } catch (e) { /* */ } });
      },
    });
    failures = eng.failures;
    clicked = eng.clicked;
    const { cleanModals, fillCapability, snapshotControls, fire, checkAfter, restoreBase, crawl, clickIfVisible, pageErrors, consoleErrors } = eng;

    await firstLogin(win, ADMIN, { userData, label: 'v68-z1-pg-button-census' });
    await win.evaluate(() => { try { localStorage.setItem('__onboarding_shown_v1', '1'); } catch (e) { /* ignore */ } });
    await win.waitForTimeout(1500);
    await eng.instrument();
    await cleanModals();

    // ── 进入工艺组态（懒加载页） ───────────────────────────────────────────────
    await win.evaluate(() => window.switchPage('page-process-graph'));
    await win.waitForFunction(() => typeof window._pgBuildNodeConfig === 'function', undefined, { timeout: 60000 });
    await win.waitForTimeout(800);

    // ② 夹具：经工艺库画廊导入催化裂化（画廊里的其余控件在普查「管理菜单」态里覆盖）
    await win.evaluate(() => window.pgImportBundledPack());
    await win.waitForSelector('#pgPackGallery [data-action="pg.doImportBundled"]', { timeout: 30000 });
    const packPicked = await win.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('#pgPackGallery [data-action="pg.doImportBundled"]'));
      const el = btns.find(b => /fcc|催化裂化/i.test(b.closest('.pack-card').getAttribute('data-pack-name'))) || btns[0];
      el.click();
      return el.closest('.pack-card').getAttribute('data-pack-name');
    });
    clicked.set('pg.importBundledPack', 1); clicked.set('pg.doImportBundled', 1);
    for (let i = 0; i < 20 && !(await fillCapability()); i++) await win.waitForTimeout(250);
    await win.waitForFunction(() => window._pgGraph && window._pgGraph.getNodes && window._pgGraph.getNodes().length > 0, undefined, { timeout: 60000 });
    if (VERBOSE) console.log(`夹具：${packPicked}，节点 ${await win.evaluate(() => window._pgGraph.getNodes().length)}`);

    // 状态构造
    const setMode = mode => async () => {
      await win.evaluate((m) => {
        const s = document.getElementById('pgViewMode');
        if (s && s.value !== m && Array.from(s.options).some(o => o.value === m)) { s.value = m; s.dispatchEvent(new Event('change', { bubbles: true })); }
      }, mode);
      await win.waitForTimeout(450);
    };
    const inEdit = async () => win.evaluate(() => { const t = document.getElementById('pgEditTools'); return !!t && getComputedStyle(t).display !== 'none'; });
    const enterEdit = async () => { await setMode('config')(); if (!(await inEdit())) await clickIfVisible('pg.enterEditMode'); };
    // 退出编辑：有待保存改动时会弹「有未保存的变更，确定退出？」，代为确认（普查不保存改动）
    const leaveEdit = async () => {
      if (!(await inEdit())) return;
      await clickIfVisible('pg.exitEditMode');
      await win.waitForTimeout(300);
      await win.evaluate(() => { const ok = document.querySelector('[data-action="app.executeConfirm"]'); if (ok) ok.click(); });
      await win.waitForTimeout(300);
    };
    const graphEvent = async (evt, pick) => {
      await win.evaluate(({ e, p }) => {
        const g = window._pgGraph; if (!g) return;
        const fakeE = { preventDefault() {}, stopPropagation() {}, clientX: 320, clientY: 260, shiftKey: !!p.shift };
        if (p.kind === 'edge') { const edge = g.getEdges()[0]; if (edge) g.trigger(e, { edge, cell: edge, e: fakeE }); return; }
        if (p.kind === 'blank') { g.trigger(e, { e: fakeE, x: 40, y: 40 }); return; }
        const nodes = g.getNodes();
        const types = window._PG_CYCLE_CAPABLE_TYPES || [];
        const node = p.kind === 'cycle' ? nodes.find(n => types.indexOf((n.getData() || {}).node_type) >= 0) : nodes[p.index || 0];
        if (node) g.trigger(e, { node, cell: node, e: fakeE });
      }, { e: evt, p: pick });
      await win.waitForTimeout(650);
    };
    const at = (mode, fn) => async () => { await leaveEdit(); await setMode(mode)(); if (fn) await fn(); };
    const inEditThen = fn => async () => { await enterEdit(); if (fn) await fn(); };

    const modes = await win.evaluate(() => { const s = document.getElementById('pgViewMode'); return s ? Array.from(s.options).map(o => o.value) : []; });
    assert(modes.includes('config'), `视图模式里没有 config：${modes.join(',')}`);

    // V6.8 S1-7：「事件记录」收进「更多」菜单、「工厂日历」挪到系统设置，工具栏上不再有直达按钮。
    // 这两个弹层里的控件（新增/删除事件及确认、保存日历）改由本普查直接打开（深度 0），保持「声明的 pg.* 必须触发」覆盖不退；
    // 必须排在所有「模式」态之前——经「更多」菜单进入要多两层，「确认删除」会超出下钻深度，而同名动作一旦在别处点过就不再重复触发。
    await crawl('config·事件记录', at('config', async () => { await win.evaluate(() => window.pgOpenDeviceEventPanel()); await win.waitForTimeout(600); }), null);
    await crawl('config·工厂日历（设置页入口）', at('config', async () => {
      const pc = await win.evaluate(() => { const s = document.getElementById('pgProcessFilter'); const o = s && Array.from(s.options).find(x => x.value); return o ? o.value : ''; });
      await win.evaluate((v) => window.pgOpenPlantCalendar(v || undefined), pc);
      await win.waitForTimeout(600);
    }), null);

    for (const m of modes) await crawl('模式·' + m, at(m), '#page-process-graph');
    for (const m of modes) await crawl(m + '·选中节点', at(m, () => graphEvent('node:click', { index: 0 })), '#page-process-graph');
    await crawl('config·右键节点', at('config', () => graphEvent('node:contextmenu', { index: 0 })), null);
    await crawl('config·编辑模式', inEditThen(null), '#page-process-graph');
    await crawl('config·编辑·选中节点', inEditThen(() => graphEvent('node:click', { index: 0 })), '#page-process-graph');
    await crawl('config·编辑·右键节点', inEditThen(() => graphEvent('node:contextmenu', { index: 0 })), null);
    await crawl('config·编辑·右键连线', inEditThen(() => graphEvent('edge:contextmenu', { kind: 'edge' })), null);
    await crawl('config·编辑·右键空白', inEditThen(() => graphEvent('blank:contextmenu', { kind: 'blank' })), null);

    // 编辑态重命名后出现「保存改动」：重命名走公共输入框（app.* 按钮，普查不点），在这里代为确认
    await crawl('config·编辑·有待保存改动', inEditThen(async () => {
      await win.evaluate(() => { const n = window._pgGraph && window._pgGraph.getNodes().find(x => (x.getData() || {}).node_id); if (n) window.pgCtxRename(n.id); });
      await win.waitForTimeout(400);
      await win.evaluate(() => {
        const inp = document.getElementById('promptModalInput'); if (inp) inp.value = '普查重命名节点';
        const ok = document.querySelector('[data-action="app.executePrompt"]'); if (ok) ok.click();
      });
      await win.waitForTimeout(500);
    }), '#page-process-graph');

    // 管理菜单：「从文件导入工艺包」经对话框桩拿到针状焦包
    await crawl('config·管理菜单', at('config', () => clickIfVisible('pg.toggleGraphMgmtMenu')), '#page-process-graph');

    // DXF 导入预览条
    await crawl('config·DXF 预览', inEditThen(async () => { await clickIfVisible('pg.importDxf'); await win.waitForTimeout(1500); }), null);

    // 周期设备（针状焦的焦炭塔等）：编辑态选中 → 开始周期 → 周期卡片
    const processes = await win.evaluate(() => { const s = document.getElementById('pgProcessFilter'); return s ? Array.from(s.options).map(o => o.value).filter(Boolean) : []; });
    for (const pc of processes) {
      const pickProcess = async () => {
        await win.evaluate((v) => { const s = document.getElementById('pgProcessFilter'); if (s && s.value !== v) { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); } }, pc);
        await win.waitForTimeout(900);
      };
      await crawl(`config·编辑·周期设备(${pc})`, async () => { await leaveEdit(); await pickProcess(); await enterEdit(); await graphEvent('node:click', { kind: 'cycle' }); }, '#page-process-graph');
    }
    // 周期历史翻页：夹具先经产品接口攒 11 个已结束周期（每页 10 条）
    {
      await restoreBase(async () => { await leaveEdit(); await win.evaluate((v) => { const s = document.getElementById('pgProcessFilter'); if (s && s.value !== v) { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); } }, 'fcc'); await win.waitForTimeout(900); await enterEdit(); });
      const cycNode = await win.evaluate(() => { const types = window._PG_CYCLE_CAPABLE_TYPES || []; const n = window._pgGraph.getNodes().find(x => (x.getData() || {}).node_id && types.indexOf((x.getData() || {}).node_type) >= 0); return n ? n.id : null; });
      if (cycNode) {
        const made = await win.evaluate(async (nodeId) => {
          window.pgOpenStartCycleModal(nodeId);
          await new Promise(r => setTimeout(r, 500));
          const sel = document.getElementById('pgNewCycleType');
          const cycleType = sel ? (Array.from(sel.options).find(o => o.value) || {}).value : '';
          if (typeof window.closeModal === 'function') window.closeModal();
          // 先要一次编辑令牌（会弹二次验证，下方代填）；graph.edit 令牌在有效期内可复用
          window.__pgcTok = null;
          _pgRequestEditToken().then(tok => { window.__pgcTok = tok; });
          return { cycleType };
        }, cycNode);
        for (let i = 0; i < 10 && !(await fillCapability()); i++) await win.waitForTimeout(200);
        await win.waitForFunction(() => !!window.__pgcTok, undefined, { timeout: 10000 }).catch(() => failures.push('周期历史夹具：拿不到编辑令牌'));
        const n = await win.evaluate(async ({ nodeId, cycleType }) => {
          let ok = 0;
          for (let i = 0; i < 11; i++) {
            const tok = window.__pgcTok;
            const res = await window.api.cycle.start({ node_id: nodeId, cycle_type: cycleType, notes: null }, tok);
            if (!res || res.ok === false) break;
            const id = res.data && (res.data.cycle_id || res.data.id);
            const end = await window.api.cycle.end(id, undefined, tok);
            if (end && end.ok !== false) ok++;
          }
          return ok;
        }, { nodeId: cycNode, cycleType: made.cycleType });
        if (VERBOSE) console.log('周期历史夹具：', n);
        await crawl('config·编辑·周期历史翻页', async () => { await leaveEdit(); await win.evaluate((v) => { const s = document.getElementById('pgProcessFilter'); if (s && s.value !== v) { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); } }, 'fcc'); await win.waitForTimeout(900); await enterEdit(); await win.evaluate((id) => { const g = window._pgGraph; const node = g.getCellById(id); g.trigger('node:click', { node, cell: node, e: { shiftKey: false } }); }, cycNode); await win.waitForTimeout(1200); }, '#page-process-graph');
      }
    }
    // 标签类字段（产品质量等）的编辑器才有「估计滞后」
    await crawl('字典·field·标签字段', at('config', async () => {
      await win.evaluate(async () => {
        if (!document.getElementById('pgDictTabBtn_field')) { window.pgToggleDictDrawer(); await new Promise(r => setTimeout(r, 500)); }
        document.getElementById('pgDictTabBtn_field').click();
        await new Promise(r => setTimeout(r, 700));
        const row = Array.from(document.querySelectorAll('[data-action="pg.dictOpenFieldEditor"]')).find(b => /prod|product|ron|quality/i.test(b.getAttribute('data-action-args') || ''));
        if (row) row.click();
      });
      await win.waitForTimeout(800);
    }), null);

    // Z1 ㊽：任务数据查看（叠加 / 数据明细 / 时间回放 / 根因 / 子图建任务）。夹具＝真实产品路径：在 fcc 上建任务、
    // 登记导入回执与文件血缘、写历史样本，再走历史库回填（同事务冻结文件来源快照）；进入走任务页用的同一个入口 openTaskOnGraph。
    const taskFixture = await app.evaluate(async (_electronModule, distDir) => {
      const req = process.mainModule.require;
      const crypto = req('crypto');
      const db = req(distDir + '/main/database').getDatabase();
      const { recordAggregateFileLineage } = req(distDir + '/services/import-receipt-service');
      const { backfillTaskFromHistorian } = req(distDir + '/services/task-historian-backfill-service');
      const fields = db.prepare(`SELECT DISTINCT m.field_code, f.unit FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id=m.node_id JOIN field_dictionary f ON f.field_code=m.field_code
        WHERE n.process_code='fcc' AND n.is_active=1 ORDER BY m.field_code LIMIT 6`).all();
      if (!fields.length) return { error: 'fcc 图谱没有测点绑定' };
      const user = db.prepare("SELECT id, display_name, username FROM users WHERE username='pgcensus' AND role='admin' AND is_active=1").get();
      if (!user) throw new Error('PG_CENSUS_FIXTURE_REQUIRES_ITS_AUTHENTICATED_ADMIN');
      const name = user.display_name || user.username;
      const stamp = Date.now();
      const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,creator_name,creator_user_id,target_summary,process_code)
        VALUES (?, '普查·任务数据查看', 'current_optimization', ?, ?, '普查夹具', 'fcc')`).run('PGC-' + stamp, name, user.id).lastInsertRowid);
      const areaId = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,'A','A',0)`).run(taskId).lastInsertRowid);
      const stageId = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'S','S',0)`).run(taskId, areaId).lastInsertRowid);
      const unitId = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,'U','U','unit',0)`).run(taskId, stageId).lastInsertRowid);
      for (const f of fields) {
        db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,unit) VALUES (?,?,?,?,?,?)`)
          .run(taskId, stageId, unitId, f.field_code, f.field_code, f.unit || '');
      }
      const sha = crypto.createHash('sha256').update('pgc-' + stamp).digest('hex');
      const batchId = Number(db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,row_count,status,imported_by,imported_at)
        VALUES ('pgc-dcs.csv',?,?, 'imported', ?, ?)`).run(sha, fields.length * 5, name, new Date().toISOString()).lastInsertRowid);
      recordAggregateFileLineage({
        batchId, fileName: 'pgc-dcs.csv', fileSha256: sha, sourceSystem: 'DCS_FILE_EXPORT', declaredBy: name,
        declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'A',
        fields: fields.map((f, i) => ({ fieldCode: f.field_code, tag: 'PGC-' + i, firstTimestamp: '2026-09-01T04:00:00' })),
      }, db);
      const seedCanonical = req(distDir + '/../test/helpers/canonical-historian-fixture');
      fields.forEach((f, i) => seedCanonical(db, { batchId, processCode: 'fcc', fieldCode: f.field_code,
        readings: ['04', '05', '06', '07', '08'].map((h, j) => ({ sampledAt: `2026-09-01T${h}:00:00`, value: 100 + i * 10 + j })) }));
      const r = backfillTaskFromHistorian({ taskId, t0Iso: '2026-09-01T08:00:00', intervalMins: 120, actor: { userId: user.id, name } }, db);
      return { taskId, published: r.evidence_snapshots.published.length, failures: r.evidence_snapshots.failures };
    }, path.join(ROOT, 'dist').replace(/\\/g, '/'));
    if (VERBOSE) console.log('任务数据夹具：', JSON.stringify(taskFixture));
    if (!taskFixture || !taskFixture.taskId || !taskFixture.published) {
      failures.push(`任务数据夹具建立失败（回填没有冻结出文件来源快照）：${JSON.stringify(taskFixture)}`);
    } else {
      // startMode：进入前停在哪个视图。装机现场是「上次离开时停在组态视图」——入口会切回查看视图并刷新显隐，
      // 「← 返回数据编辑」曾因此被无条件带出（R6 从查看视图起步就撞不到）
      const withTask = (extra, startMode) => async () => {
        await leaveEdit(); await setMode(startMode || 'run')();
        await win.evaluate((id) => window.openTaskOnGraph(id), taskFixture.taskId);
        await win.waitForTimeout(2500);
        if (extra) await extra();
      };
      await restoreBase(withTask(null, 'config'));
      const bar = await win.evaluate(() => {
        const el = document.getElementById('pgTaskDataBar');
        return {
          on: !!el && el.style.display !== 'none', title: (document.getElementById('pgTaskDataTitle') || {}).textContent || '',
          // 现场：失败时说清卡在哪一步（待消费任务 / 已加载快照 / 视图 / 编辑态 / 工艺 / 最近提示）
          pending: window._pgPendingTaskOverlayId || null, snapshot: window._pgOverlaySnapshotId || null,
          view: window._pgViewMode, edit: !!window._pgEditMode, process: window._pgCurrentProcessCode,
          toasts: Array.from(document.querySelectorAll('.toast, .gw-toast')).map(n => n.textContent.trim()).slice(-3),
        };
      });
      if (!bar.on) failures.push(`R6 从任务进入流程图后没有出现任务数据条：${JSON.stringify(bar)}`);
      // Z1 ㊾：「← 返回数据编辑」只在真从数据编辑页跳入时显示——此前视图刷新把它无条件带出来
      const returnShown = await win.evaluate(() => { const b = document.getElementById('pgReturnEditorBtn'); return !!b && getComputedStyle(b).display !== 'none'; });
      if (returnShown) failures.push('R6 不是从数据编辑页进来的，却显示了「← 返回数据编辑」');
      else if (bar.title.indexOf('PGC-') < 0) failures.push(`R6 任务数据条没有标明是哪次任务：「${bar.title}」`);
      await crawl('run·任务数据', withTask(), '#page-process-graph');
      // 从数据编辑页进入（编辑页入口传 returnToEditor）：此时才应出现「← 返回数据编辑」
      await crawl('run·从数据编辑页进入', async () => {
        await leaveEdit(); await setMode('run')();
        await win.evaluate((id) => window.openTaskOnGraph(id, { returnToEditor: true }), taskFixture.taskId);
        await win.waitForTimeout(2500);
      }, '#page-process-graph');
      await crawl('run·任务数据·回放', withTask(async () => { await clickIfVisible('pg.toggleReplay'); await win.waitForTimeout(1500); }), '#page-process-graph');
      await crawl('run·任务数据·选中节点', withTask(() => graphEvent('node:click', { index: 0 })), '#page-process-graph');
    }

    // 字典抽屉各 Tab
    await restoreBase(at('config'));
    const dictTabs = await win.evaluate(async () => {
      if (!document.querySelector('[id^="pgDictTabBtn_"]')) { window.pgToggleDictDrawer(); await new Promise(r => setTimeout(r, 600)); }
      return Array.from(document.querySelectorAll('[id^="pgDictTabBtn_"]')).map(b => b.id.replace('pgDictTabBtn_', ''));
    });
    for (const tab of dictTabs) {
      await crawl('字典·' + tab, at('config', async () => {
        if (tab === 'area' || tab === 'stage') {
          await win.evaluate(() => {
            const el = document.getElementById('pgProcessFilter');
            if (el && Array.from(el.options).some((opt) => opt.value === 'fcc') && el.value !== 'fcc') {
              el.value = 'fcc'; el.dispatchEvent(new Event('change', { bubbles: true }));
            }
          });
          await win.waitForTimeout(500);
        }
        await win.evaluate(async (tb) => {
          if (!document.getElementById('pgDictTabBtn_' + tb)) { window.pgToggleDictDrawer(); await new Promise(r => setTimeout(r, 500)); }
          const b = document.getElementById('pgDictTabBtn_' + tb); if (b) b.click();
        }, tab);
        await win.waitForTimeout(500);
      }), null);
    }

    // 显式回归（普查抓到过的缺陷，按「修复退回必红」写死）
    // R1：候选面板只准编辑内存预览；普通节点的持久化操作仍然禁止。
    const graphRows = () => app.evaluate((_electronModule, distDir) => {
      const req = process.mainModule.require;
      const db = req(distDir + '/main/database').getDatabase();
      const digest = req('crypto').createHash('sha256');
      for (const table of ['cp_graph_nodes', 'cp_graph_edges']) {
        const rows = db.prepare('SELECT * FROM ' + table).all().map(row => JSON.stringify(row)).sort();
        digest.update(table + JSON.stringify(rows));
      }
      return digest.digest('hex');
    }, path.join(ROOT, 'dist').replace(/\\/g, '/'));
    await restoreBase(inEditThen(async () => {
      await win.evaluate((pc) => { const s = document.getElementById('pgProcessFilter'); if (s && s.value !== pc) { s.value = pc; s.dispatchEvent(new Event('change', { bubbles: true })); } }, 'fcc');
      await win.waitForTimeout(900);
      await clickIfVisible('pg.importDxf'); await win.waitForTimeout(1500);
    }));
    const candidate = await win.evaluate(() => {
      const ids = (window._pgDxfCandidateNodes || []).map(n => n.temp_id);
      const g = window._pgGraph; const n = ids.length && g.getCellById(ids[ids.length - 1]);
      if (!n) return null;
      g.trigger('node:click', { node: n, cell: n, e: { shiftKey: false } });
      return n.id;
    });
    assert.ok(candidate, 'R1：夹具未产生 DXF 候选节点');
    const inspector = win.locator('#pgDetailInner');
    const nameBox = inspector.locator('#pgDxfCandName');
    await nameBox.waitFor({ state: 'visible' });
    const actions = await inspector.locator('[data-action]').evaluateAll(els => els.map(el => el.dataset.action).sort());
    assert.deepStrictEqual(actions, ['pg.closeDetail', 'pg.dxfRemoveCandidate', 'pg.dxfRenameCandidate'], 'R1：只允许关闭和两项内存操作');
    const snapshot = () => win.evaluate(id => {
      const node = window._pgGraph.getCellById(id);
      const candidates = window._pgDxfCandidateNodes;
      const item = candidates.find(c => c.temp_id === id);
      return { name: item && item.display_name, ids: candidates.map(c => c.temp_id),
        canvasName: node && node.getData().display_name, drawn: node && node.attr('label/text'),
        hasCell: !!node, edges: window._pgDxfCandidateEdges.filter(e => e.from_node_temp_id === id || e.to_node_temp_id === id).length };
    }, candidate);
    const before = await snapshot();
    const persisted = await graphRows();
    const clickPanel = async action => {
      await inspector.locator('[data-action="' + action + '"]').click();
      clicked.set(action, (clicked.get(action) || 0) + 1);
    };
    await nameBox.fill('  ');
    await clickPanel('pg.dxfRenameCandidate');
    assert.strictEqual((await snapshot()).name, before.name, 'R1：空名称不能改动候选');
    const renamed = '普查 A&B 候选';
    await nameBox.fill(renamed);
    await clickPanel('pg.dxfRenameCandidate');
    const afterRename = await snapshot();
    assert.deepStrictEqual([afterRename.name, afterRename.canvasName, afterRename.drawn], [renamed, renamed, renamed], 'R1：候选、画布和标签必须同步改名');
    assert.strictEqual(await graphRows(), persisted, 'R1：确认前改名不得写入图谱库');
    await clickPanel('pg.dxfRemoveCandidate');
    const afterRemove = await snapshot();
    assert.deepStrictEqual(afterRemove.ids, before.ids.filter(id => id !== candidate), 'R1：仅剔除所选候选');
    assert.ok(!afterRemove.hasCell && afterRemove.edges === 0, 'R1：剔除后不得保留画布节点或悬空连线');
    assert.strictEqual(await graphRows(), persisted, 'R1：确认前剔除不得写入图谱库');
    await win.locator('#pgDxfBanner [data-action="pg.dxfCancelImport"]').click();
    await win.waitForFunction(() => !document.getElementById('pgDxfBanner') && !window._pgDxfCandidateNodes.length &&
      !window._pgDxfCandidateEdges.length && window._pgGraph.getNodes().some(n => (n.getData() || {}).node_id));
    assert.strictEqual(await graphRows(), persisted, 'R1：取消后恢复原图谱，数据库必须保持不变');
    // Q106：在已挂载的测点列表注入一次读取失败，通过实际产品按钮重试，
    // 防止该动作仅做源码声明、或将读取失败渲染为「暂无绑定测点」。
    await restoreBase(inEditThen(() => graphEvent('node:click', { index: 0 })));
    const retryMetrics = await win.evaluate(async () => {
      const host = document.querySelector('#pgDetailInner [id^="pgMetricList_"]');
      if (!host || !window._pgSelectedNodeId) return false;
      const original = window._pgReadOrUnknown;
      try {
        window._pgReadOrUnknown = async () => null;
        await window._pgLoadInspectorMetrics(window._pgSelectedNodeId);
        return host.textContent.includes('读取失败') && !host.textContent.includes('暂无绑定测点');
      } finally { window._pgReadOrUnknown = original; }
    });
    assert.ok(retryMetrics, 'Q106：测点读取失败须保持显式未知并提供重试');
    const retryAction = 'pg.retryInspectorMetrics';
    const retryButton = win.locator('#pgDetailInner [data-action="pg.retryInspectorMetrics"]:visible');
    assert.strictEqual(await retryButton.count(), 1, 'Q106：真正显示且唯一的重试按钮才计入普查');
    await retryButton.click();
    await win.waitForFunction(() => {
      const host = document.querySelector('#pgDetailInner [id^="pgMetricList_"]');
      return host && !host.querySelector('[data-action="pg.retryInspectorMetrics"]') && !host.textContent.includes('读取失败');
    });
    // clickIfVisible is a non-counting setup helper. Record only after the real click and recovery above.
    clicked.set(retryAction, (clicked.get(retryAction) || 0) + 1);
    // R2：恢复默认编号规则后，已打开的编辑器必须显示默认规则（曾只提示成功、表单不变）
    await restoreBase(at('config', async () => { await enterEdit(); await clickIfVisible('pg.openCodeRuleEditor'); await win.waitForTimeout(600); }));
    const defaultPattern = await win.evaluate(() => (window._PG_DEFAULT_CODE_RULE || {}).pattern || null);
    const hasEditor = await win.evaluate(() => { const i = document.getElementById('pgCodePattern'); if (!i) return false; i.value = 'ZZ-{seq}'; return true; });
    if (!hasEditor || !defaultPattern) failures.push('R2 前提不成立：编号规则编辑器未打开或拿不到默认规则');
    else {
      await clickIfVisible('pg.resetCodeRule');
      for (let i = 0; i < 3 && await fillCapability(); i++) { /* */ }
      await win.waitForTimeout(600);
      const shown = await win.evaluate(() => { const i = document.getElementById('pgCodePattern'); return i ? i.value : null; });
      const restoredPattern = await win.evaluate(() => (window._pgCurrentCodeRule || {}).pattern || null);
      if (restoredPattern !== defaultPattern) failures.push(`R2 恢复后实际编号规则未还原：${restoredPattern}`);
      const defaultHumanPattern = '类型前缀-区域段补足2位序号';
      if (shown !== defaultHumanPattern) failures.push(`R2 恢复后编辑器应显示默认规则的人语「${defaultHumanPattern}」，实际「${shown}」`);
    }

    // R3：节点名称必须真的画在画布上，且改名后刷新——P&ID 图元（自定义 shape 'pid'）自引入起从不显示名称，
    //     矩形节点则在统一写 label/text 后改名不刷新。两种形状都要验。
    await restoreBase(at('config', async () => {
      await win.evaluate((pc) => { const s = document.getElementById('pgProcessFilter'); if (s && s.value !== pc) { s.value = pc; s.dispatchEvent(new Event('change', { bubbles: true })); } }, 'fcc');
      await win.waitForTimeout(1200);
    }));
    const drawnText = () => win.evaluate(() => window._pgGraph.getNodes()
      .filter(n => (n.getData() || {}).node_id)
      .map(n => { const v = window._pgGraph.findViewByCell(n); const txt = v && v.container ? Array.from(v.container.querySelectorAll('text')).map(t => t.textContent).join('') : ''; return { id: n.id, shape: n.shape, name: String((n.getData() || {}).display_name || ''), txt }; }));
    const unlabeled = (await drawnText()).filter(x => x.name && x.txt.replace(/\s/g, '').indexOf(x.name.replace(/\s/g, '')) < 0);
    if (unlabeled.length) failures.push(`R3 画布上没画出节点名称：${unlabeled.slice(0, 5).map(x => x.shape + ':' + x.name).join(', ')}（共 ${unlabeled.length}）`);
    const shapes = await drawnText();
    for (const shape of ['pid', 'rect']) {
      const target = shapes.find(x => x.shape === shape);
      if (!target) { failures.push(`R3 前提不成立：fcc 工艺里没有 ${shape} 形状的节点`); continue; }
      await restoreBase(inEditThen(async () => {
        await win.evaluate((id) => window.pgCtxRename(id), target.id);
        await win.waitForTimeout(400);
        await win.evaluate((nm) => { const inp = document.getElementById('promptModalInput'); if (inp) inp.value = nm; const ok = document.querySelector('[data-action="app.executePrompt"]'); if (ok) ok.click(); }, 'R3改名' + shape);
        await win.waitForTimeout(500);
      }));
      const after = (await drawnText()).find(x => x.id === target.id);
      if (!after || after.txt.indexOf('R3改名' + shape) < 0) failures.push(`R3 ${shape} 节点改名后画布未刷新：「${after ? after.txt : '（节点不见了）'}」`);
    }

    // R4（Z1 ㊺）：画布全屏——叠加 / 回放面板展开后画布与节点详情只剩窄带；全屏须真的铺满窗口、节点详情随之变高，Esc 复原
    {
      const measure = () => measurePgFullscreen(win);
      // Z1 ㊾：装机实测「非编辑态按 Esc 退不出全屏」——原 Esc 处理挂在只在编辑态注册的监听上，普查恰在编辑态跑 R4 才恒绿。
      // 现从查看视图、非编辑态起步，并用真键盘 Esc。
      await leaveEdit(); await setMode('run')(); await win.waitForTimeout(300);
      if (await inEdit()) failures.push('R4 前提不成立：未能退出编辑模式');
      const before = await measure();
      await cleanModals();
      await win.evaluate(() => { const b = document.querySelector('[data-action="pg.toggleCanvasFullscreen"]'); if (b) b.click(); });
      // ResizeObserver / X6 的重新适应受页面帧调度影响；最多等5秒，并要求连续两次达到原门槛后再测最终布局。
      const refit = await waitForPgFullscreenRefit(win);
      const full = refit.state;
      if (!refit.ready) {
        if (probe) await probe.sample();
        const lastMem = probe && probe.samples.length ? probe.samples[probe.samples.length - 1] : null;
        failures.push(`R4 全屏后没有重新适应视图：${refit.elapsedMs}ms 有界等待后内容占画布 ${full ? (full.fit * 100).toFixed(0) : 0}%（缩放 ${full && full.zoom}）`
          + `；页面${full && full.visible ? '可见' : '不可见'}、${full && full.focused ? '有' : '无'}焦点；窗口 ${full && full.innerW}x${full && full.innerH} 画布容器 ${full && full.wrapW}x${full && full.wrapH}`
          + (lastMem ? `；系统空闲内存 ${lastMem.freeMB}MB` : ''));
      }
      if (!before || !full) failures.push('R4 找不到画布主体 #pgMainBody');
      else if (!full.on || full.top > 1 || full.height < full.winH - 2) failures.push(`R4 全屏未铺满窗口：top=${full && full.top} height=${full && full.height} / 窗口 ${full && full.winH}`);
      else if (full.detailH < full.winH - 2) failures.push(`R4 全屏后节点详情未随之变高：${full.detailH} / ${full.winH}`);
      await win.keyboard.press('Escape');
      await win.waitForTimeout(300);
      const back = await measure();
      if (back && (back.on || Math.abs(back.height - before.height) > 2)) failures.push(`R4 Esc 未复原：on=${back.on} height ${back.height}（原 ${before.height}）`);
      clicked.set('pg.toggleCanvasFullscreen', (clicked.get('pg.toggleCanvasFullscreen') || 0) + 1);
    }

    // R5（Z1 ㊻）：连线标签随主题取色——此前 X6 默认垫 #fff 底板（暗色主题下刺眼白块，且与文字等大无留白），文字叠深色描边发虚
    {
      const probe = await win.evaluate(() => {
        const out = [];
        document.querySelectorAll('#pgCanvas .x6-edge-label').forEach(g => {
          const rect = g.querySelector('rect'); const text = g.querySelector('text');
          if (!rect || !text || !text.textContent.trim()) return;
          const rs = getComputedStyle(rect), ts = getComputedStyle(text);
          // 期望文字色：主题主文字色（解析 CSS 变量为实际颜色后比较）
          const probe = document.createElement('span'); probe.style.color = 'var(--color-text-primary)'; document.body.appendChild(probe);
          const want = getComputedStyle(probe).color; probe.remove();
          out.push({ txt: text.textContent.trim(), fill: rs.fill, opacity: rs.fillOpacity, stroke: ts.stroke, textFill: ts.fill, wantText: want, rw: rect.getBBox().width, tw: text.getBBox().width,
            dark: !document.documentElement.classList.contains('light-theme') && !document.body.classList.contains('light-theme') });
        });
        return out;
      });
      if (!probe.length) failures.push('R5 前提不成立：画布上没有带文字的连线标签');
      for (const l of probe) {
        if (l.dark && /^rgb\(255, 255, 255\)$/.test(l.fill) && Number(l.opacity) > 0.5) failures.push(`R5 暗色主题下连线标签「${l.txt}」仍垫白底`);
        // Z1 ㊾：文字色须真的是主文字色——此前被「画布 text 防黑闪兜底灰」压住，R5 只查底板 / 描边而恒绿
        if (l.textFill !== l.wantText) failures.push(`R5 连线标签「${l.txt}」文字色 ${l.textFill} 不是主文字色 ${l.wantText}（被其他规则压住）`);
        if (l.stroke && l.stroke !== 'none') failures.push(`R5 连线标签「${l.txt}」文字仍有描边（${l.stroke}）`);
        if (!(l.rw >= l.tw + 6)) failures.push(`R5 连线标签「${l.txt}」底板无留白：底板 ${l.rw} / 文字 ${l.tw}`);
      }
      console.log('[R5] 连线标签', probe.length, '个，样例', JSON.stringify(probe[0] || null));
    }

    // 高危操作：普查末尾按记录的路径单独触发；④ 覆盖率
    await eng.runHighRisk();
    eng.coverage(declared, NOT_REACHED, 'TC68-PG-CENSUS');
    // H11：渲染 / 子进程若曾异常退出（即便被 .catch 吞掉了本次调用），此处也必红并打印 reason / exitCode，不得吞成通过
    await assertNoRendererGone(probe);
  } catch (e) {
    // H11：偶发 `Target crashed` 只有一句话；这里补打退出原因（reason / exitCode）与最近的内存快照
    if (probe) { try { console.log(await probe.format()); } catch (e2) { /* 采集本身失败不遮蔽原错误 */ } }
    throw e;
  } finally {
    if (probe) probe.stop();
    if (app) { try { await app.close(); } catch (e) { /* ignore */ } }
    try { if (userData) fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(fixDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  if (failures.length) {
    console.log(`\n[TC68-PG-CENSUS] ✗ ${failures.length} 处问题：`);
    failures.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
    process.exit(1);
  }
  console.log('[TC68-PG-CENSUS] 通过');
}

main().catch(err => { console.error(err); process.exit(1); });
