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

/** 渲染处出现过的 pg.* action（gwAction('pg.x') / gwAction.on('evt','pg.x')）。 */
function declaredActions() {
  const names = new Set();
  for (const rel of PG_SOURCES) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of src.matchAll(/gwAction(?:\.on\(\s*'[a-z]+'\s*,\s*|\(\s*)'(pg\.[A-Za-z0-9_]+)'/g)) names.add(m[1]);
  }
  return names;
}

/** 普查夹具里到不了的控件：每条必须写明原因。能补状态的不要写进来。 */
const NOT_REACHED = {
  'pg.runRootCausePath': '根因证据路径只对「按确认生产批次冻结」的数据提供（文件来源数据只有图上结构，挂根因名下会误导，界面不渲染该按钮）；普查夹具是回填得到的文件来源数据。服务由 v62-w3-rca 守护',
  'pg.dictDeriveEconomics': '经济模块默认关闭（E1 下线），字段字典不渲染「推导经济系数」按钮——按设计不可见',
  'pg.refreshNodeLoss': '「健康经济损失」卡片随经济模块关闭整块不渲染（E2/T2-2）——按设计不可见',
  'pg.retireOldTables': '退役按钮只在退役前置条件全部满足时渲染，新库不满足；退役本身由 V6.7 J1（graph.retire）门守护',
  // Z1 ㊽：叠加 / 回放 / 子图建任务原排除于此（夹具没有证据快照）。现以「历史库回填建任务」夹具（同事务冻结文件来源快照）
  // 经真实入口 openTaskOnGraph 进入任务数据条普查，三项已移出本表。
};

/** 派发型 action：同名不同参数是不同功能，按「名+参数」去重。 */
const DISPATCHERS = new Set(['pg.mgmt', 'pg.runDictAction', 'pg.runContextAction', 'pg.dictSwitchTab', 'pg.areaStageTab']);
/** 高危：普查结束后单独触发。 */
const HIGH_RISK = new Set(['pg.doResetBaseline', 'pg.retireOldTables']);
/** 破坏性：同一快照里排在最后触发。 */
const isDestructive = name => /delete|Delete|remove|Remove|unbind|Unbind|endCycle|retire|Reset|Cancel/.test(name);
const LEAK_RE = /undefined|\bnull\b|NaN|\[object Object\]|is not a function|Cannot read|is not defined|未知错误/;
const MODAL_SEL = '#globalModal, .modal-overlay, dialog[open], .gw-drawer';

const failures = [];
const clicked = new Map();   // action name -> 次数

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

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v68-pg-census-'));
  const dxfFile = writeDxfFixture(userData);
  const packFile = path.join(ROOT, 'resources', 'industry-packs', 'needle-coke-demo.cgpack');
  assert(fs.existsSync(packFile), '夹具缺失：resources/industry-packs/needle-coke-demo.cgpack');
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    // 文件对话框：打开类按过滤器扩展名返回对应夹具（DXF / 工艺包），其余取消；保存类一律取消
    await app.evaluate(({ dialog }, fixtures) => {
      const pick = (opts) => {
        const exts = [].concat(...(((opts || {}).filters) || []).map(f => f.extensions || [])).map(e => String(e).toLowerCase());
        if (exts.includes('dxf')) return fixtures.dxf;
        if (exts.includes('cgpack')) return fixtures.pack;
        return null;
      };
      dialog.showOpenDialog = async (a, b) => { const f = pick(b || a); return f ? { canceled: false, filePaths: [f] } : { canceled: true, filePaths: [] }; };
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined });
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    }, { dxf: dxfFile, pack: packFile });
    // 图谱写操作的硬许可证门桩成放行（evaluate 体内没有 require，经 process.mainModule 取同一份模块缓存）
    const stubbed = await app.evaluate((_electronModule, distDir) => {
      const ls = process.mainModule.require(distDir + '/services/license-service').licenseService;
      ls.requireFeature = () => {};
      return typeof ls.requireFeature === 'function';
    }, path.join(ROOT, 'dist').replace(/\\/g, '/'));
    assert(stubbed, '许可证门未能桩成放行');

    const win = await app.firstWindow();
    const pageErrors = [];
    win.on('pageerror', e => pageErrors.push(String(e && e.message || e)));
    const consoleErrors = [];
    win.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

    await firstLogin(win, ADMIN, { userData, label: 'v68-z1-pg-button-census' });
    await win.evaluate(() => { try { localStorage.setItem('__onboarding_shown_v1', '1'); } catch (e) { /* ignore */ } });
    await win.waitForTimeout(1500);

    // 记录：未处理的 Promise 拒绝、用户可见提示
    await win.evaluate(() => {
      window.__pgc = { rejections: [], toasts: [] };
      window.addEventListener('unhandledrejection', ev => {
        const r = ev.reason; window.__pgc.rejections.push(String(r && (r.stack || r.message) || r));
      });
      const orig = window.showToast;
      window.showToast = function (msg, type) { window.__pgc.toasts.push({ msg: String(msg), type: String(type || '') }); return orig.apply(this, arguments); };
    });

    const cleanModals = async () => {
      await win.evaluate(() => {
        try { if (typeof window.closeModal === 'function') window.closeModal(); } catch (e) { /* ignore */ }
        document.querySelectorAll('dialog').forEach(d => { try { d.close && d.close(); } catch (e) { /* */ } try { d.remove(); } catch (e) { /* */ } });
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        // 右键菜单 / 管理菜单等浮层靠「下一次点击文档」收起：点一下空白，顺带消耗残留的一次性监听
        document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await win.waitForTimeout(150);
    };
    await cleanModals();

    // ── 进入工艺组态（懒加载页） ───────────────────────────────────────────────
    await win.evaluate(() => window.switchPage('page-process-graph'));
    await win.waitForFunction(() => typeof window._pgBuildNodeConfig === 'function', undefined, { timeout: 60000 });
    await win.waitForTimeout(800);

    const fillCapability = async () => {
      const has = await win.evaluate(() => !!document.getElementById('capabilityPasswordInput'));
      if (!has) return false;
      await win.fill('#capabilityPasswordInput', ADMIN.password);
      await win.evaluate(() => document.getElementById('capabilitySubmitBtn').click());
      await win.waitForTimeout(600);
      return true;
    };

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

    // ③ 普查工具
    const snapshotControls = async (scope) => win.evaluate((scopeSel) => {
      const roots = scopeSel ? Array.from(document.querySelectorAll(scopeSel)) : [document];
      const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
      const out = [];
      const seen = new Set();
      roots.forEach(root => Array.from(root.querySelectorAll('[data-action^="pg."]')).filter(visible).forEach(el => {
        if (seen.has(el)) return; seen.add(el);
        el.setAttribute('data-pgc-id', Math.random().toString(36).slice(2, 12));
        out.push({ id: el.getAttribute('data-pgc-id'), name: el.getAttribute('data-action'), args: el.getAttribute('data-action-args') || '', sub: Array.from(el.attributes).filter(a => /^data-pg-[a-z-]*action$/.test(a.name)).map(a => a.value).join('/'), event: el.getAttribute('data-action-event') || 'click', text: (el.textContent || el.value || '').trim().slice(0, 30) });
      }));
      return out;
    }, scope || null);

    const modalOpen = async () => win.evaluate(() => {
      const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
      return Array.from(document.querySelectorAll('#globalModal, .modal-overlay, dialog[open], .gw-drawer-overlay')).some(vis);
    });

    const drain = async () => win.evaluate(() => ({ rejections: window.__pgc.rejections.splice(0), toasts: window.__pgc.toasts.splice(0) }));

    const fire = async (ctl) => win.evaluate((c) => {
      const el = document.querySelector('[data-pgc-id="' + c.id + '"]');
      if (!el) return 'gone';
      // 提交类按钮：先把同一表单容器里的空输入填上测试值，走到真实写入的成功路径（只测校验提示没有意义）
      if (/[sS]ave|[sS]ubmit|[aA]dd[A-Z]|[cC]onfirm|doStart|doConnect|[cC]reate[A-Z]|doAdd/.test(c.name)) {
        const vis = n => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        // 表单范围＝离按钮最近的、内含空输入框的祖先（字典里一屏有多组同构的新增行，不能按类名取大容器）
        const emptyInputs = n => Array.from(n.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=password]), textarea')).some(i => vis(i) && !i.readOnly && !i.disabled && !String(i.value || '').trim());
        let box = el.parentElement;
        for (let up = 0; box && up < 8 && !emptyInputs(box); up++) box = box.parentElement;
        window.__pgcSeq = (window.__pgcSeq || 0) + 1;
        const seq = window.__pgcSeq;
        if (box) {
          box.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea').forEach(inp => {
            if (!vis(inp) || inp.readOnly || inp.disabled || String(inp.value || '').trim()) return;
            if (inp.type === 'number') inp.value = '1';
            else if (inp.type === 'password') return;
            else if (/code|Code|CODE/.test(inp.id + ' ' + (inp.name || ''))) inp.value = 'PGC' + seq;
            else inp.value = '普查' + seq;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
          });
          box.querySelectorAll('select').forEach(sel => {
            if (!vis(sel) || sel.disabled || sel.value) return;
            const opt = Array.from(sel.options).find(o => o.value && !o.disabled);
            if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); }
          });
        }
      }
      if (c.event === 'click') { el.click(); return 'ok'; }
      if (c.event === 'change') {
        if (el.tagName === 'SELECT' && el.options.length) {
          const next = Array.from(el.options).findIndex((o, i) => i !== el.selectedIndex && !o.disabled);
          if (next >= 0) el.selectedIndex = next;
        } else if (el.type === 'checkbox' || el.type === 'radio') { el.checked = !el.checked; }
        else { el.value = el.value || '1'; }
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return 'ok';
      }
      if (c.event === 'input') { el.value = 'a'; el.dispatchEvent(new Event('input', { bubbles: true })); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); return 'ok'; }
      el.dispatchEvent(new Event(c.event, { bubbles: true }));
      return 'ok';
    }, ctl);

    const seenKeys = new Set();
    // 右键菜单 / 字典新增等共用一个派发 action、不带参数，靠 data-pg-*-action 区分功能
    const keyOf = c => DISPATCHERS.has(c.name) ? c.name + '|' + c.args + '|' + c.sub : c.name;
    const highRiskPaths = new Map();   // name -> { stateName, enter, pathKeys }

    // 公共输入框（重命名 / 图上建任务目标等，app.* 按钮）：填测试文本并确认，让动作走完
    const answerPrompt = async () => win.evaluate(() => {
      const inp = document.getElementById('promptModalInput');
      const ok = document.querySelector('[data-action="app.executePrompt"]');
      if (!inp || !ok || !inp.getBoundingClientRect().width) return false;
      inp.value = '普查输入'; ok.click(); return true;
    });
    const checkAfter = async (label, beforeErrCount, beforeConsole) => {
      await win.waitForTimeout(350);
      for (let i = 0; i < 4 && await fillCapability(); i++) { /* 连续的二次验证 */ }
      if (await answerPrompt()) { await win.waitForTimeout(600); for (let i = 0; i < 3 && await fillCapability(); i++) { /* */ } }
      const d = await drain();
      const newPageErr = pageErrors.slice(beforeErrCount);
      const newConsole = consoleErrors.slice(beforeConsole).filter(t => /\[gwAction\]/.test(t));
      if (newPageErr.length) failures.push(`${label}：未捕获错误 ${newPageErr.join(' | ')}`);
      if (d.rejections.length) failures.push(`${label}：未处理的 Promise 拒绝 ${d.rejections.map(r => r.split('\n')[0]).join(' | ')}`);
      if (newConsole.length) failures.push(`${label}：${newConsole.join(' | ')}`);
      for (const tst of d.toasts) if (LEAK_RE.test(tst.msg)) failures.push(`${label}：提示把内部错误漏给了用户「${tst.msg.slice(0, 120)}」`);
      if (VERBOSE) console.log('   ·', label, d.toasts.map(t => `[${t.type}]${t.msg.slice(0, 60)}`).join(' '));
      return d.toasts;
    };

    const restoreBase = async (enter) => {
      await cleanModals();
      // 残留的 DXF 预览会把未入库的候选节点留在画布上，污染后续状态
      await win.evaluate(async () => { if (document.getElementById('pgDxfBanner') && window.pgDxfCancelImport) await window.pgDxfCancelImport(); });
      await win.evaluate(() => { try { if (window._pgCloseGraphMgmtMenu) window._pgCloseGraphMgmtMenu(); } catch (e) { /* */ } });
      const onPage = await win.evaluate(() => { const p = document.getElementById('page-process-graph'); return !!p && p.classList.contains('active'); });
      if (!onPage) {
        await win.evaluate(() => window.switchPage('page-process-graph'));
        await win.waitForTimeout(800);
      }
      if (await modalOpen()) {
        await cleanModals();
        if (await modalOpen()) failures.push('恢复基态后仍有关不掉的遮罩/弹层');
      }
      if (enter) await enter();
    };

    /** 回到状态并按路径依次触发父控件；任一父控件找不到即返回 false。 */
    const replay = async (enter, pathKeys) => {
      await restoreBase(enter);
      for (const k of pathKeys) {
        const c = (await snapshotControls(null)).find(x => keyOf(x) === k);
        if (!c) return false;
        await drain();
        await fire(c);
        await win.waitForTimeout(450);
        for (let i = 0; i < 3 && await fillCapability(); i++) { /* */ }
      }
      await drain();
      return true;
    };

    /**
     * 普查一层：depth 0 取 scope 内全部可见控件；更深层只取「父控件触发后新出现」的控件。
     * 每个控件触发前都从状态起点重放父路径，保证它面对的是干净的前置状态。
     */
    // 上次触发只得到警告/错误提示（前置条件不满足）的控件，允许在后续状态各重试一次
    const retryable = new Set();
    const crawlLevel = async (stateName, enter, scope, pathKeys, parentBefore, triedHere) => {
      if (!(await replay(enter, pathKeys))) return;
      let candidates = await snapshotControls(pathKeys.length ? null : scope);
      if (parentBefore) candidates = candidates.filter(c => !parentBefore.has(keyOf(c)));
      for (const c of candidates) {
        if (HIGH_RISK.has(c.name) && !highRiskPaths.has(c.name)) highRiskPaths.set(c.name, { stateName, enter, pathKeys });
      }
      candidates = candidates.filter(c => !HIGH_RISK.has(c.name));
      candidates.sort((a, b) => Number(isDestructive(a.name)) - Number(isDestructive(b.name)));
      for (const c of candidates) {
        const key = keyOf(c);
        if (triedHere.has(key)) continue;
        if (seenKeys.has(key) && !retryable.has(key)) continue;
        triedHere.add(key);
        seenKeys.add(key);
        if (!(await replay(enter, pathKeys))) break;
        const pre = await snapshotControls(null);
        const preKeys = new Set(pre.map(keyOf));
        const fresh = pre.find(x => keyOf(x) === key);
        if (!fresh) { seenKeys.delete(key); continue; }
        const label = `[${stateName}${pathKeys.length ? ' → ' + pathKeys.join(' → ') : ''}] ${c.name}${c.args ? ' ' + c.args.slice(0, 40) : ''}「${c.text}」`;
        const e0 = pageErrors.length, c0 = consoleErrors.length;
        if ((await fire(fresh)) !== 'ok') { seenKeys.delete(key); continue; }
        clicked.set(c.name, (clicked.get(c.name) || 0) + 1);
        const toasts = await checkAfter(label, e0, c0);
        if (toasts.some(t => t.type === 'warning' || t.type === 'error' || /^请先/.test(t.msg || ''))) retryable.add(key); else retryable.delete(key);
        if (pathKeys.length < MAX_DEPTH && !NO_DRILL.has(c.name)) {
          const post = await snapshotControls(null);
          const appeared = post.some(x => !preKeys.has(keyOf(x)) && (!seenKeys.has(keyOf(x)) || HIGH_RISK.has(x.name)));
          if (appeared) await crawlLevel(stateName, enter, scope, pathKeys.concat([key]), preKeys, triedHere);
        }
      }
    };
    const crawl = (stateName, enter, scope) => crawlLevel(stateName, enter, scope, [], null, new Set());

    // 状态构造
    const setMode = mode => async () => {
      await win.evaluate((m) => {
        const s = document.getElementById('pgViewMode');
        if (s && s.value !== m && Array.from(s.options).some(o => o.value === m)) { s.value = m; s.dispatchEvent(new Event('change', { bubbles: true })); }
      }, mode);
      await win.waitForTimeout(450);
    };
    const clickIfVisible = async (action) => {
      await win.evaluate((a) => {
        const el = Array.from(document.querySelectorAll('[data-action="' + a + '"]')).find(e => e.getBoundingClientRect().width > 0);
        if (el) el.click();
      }, action);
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
      const user = db.prepare('SELECT id, display_name, username FROM users ORDER BY id LIMIT 1').get();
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
      const ins = db.prepare('INSERT INTO historian_samples (batch_id,field_code,sampled_at,value) VALUES (?,?,?,?)');
      fields.forEach((f, i) => ['04', '05', '06', '07', '08'].forEach((h, j) => ins.run(batchId, f.field_code, `2026-09-01T${h}:00:00`, 100 + i * 10 + j)));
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
        await win.evaluate(async (tb) => {
          if (!document.getElementById('pgDictTabBtn_' + tb)) { window.pgToggleDictDrawer(); await new Promise(r => setTimeout(r, 500)); }
          const b = document.getElementById('pgDictTabBtn_' + tb); if (b) b.click();
        }, tab);
        await win.waitForTimeout(500);
      }), null);
    }

    // 显式回归（普查抓到过的缺陷，按「修复退回必红」写死）
    // R1：DXF 预览候选节点未入库，面板不得给出写操作（曾点「开始新周期」报 node_id 不能为空）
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
    if (!candidate) failures.push('R1 前提不成立：DXF 预览没有产生候选节点');
    else {
      await win.waitForTimeout(800);
      const writeCtl = await win.evaluate(() => Array.from(document.querySelectorAll('#pgDetailInner [data-action]')).map(e => e.getAttribute('data-action')).filter(a => a !== 'pg.closeDetail'));
      if (writeCtl.length) failures.push(`R1 DXF 候选节点的面板给出了写操作：${writeCtl.join(', ')}`);
    }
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
      if (shown !== defaultPattern) failures.push(`R2 恢复默认编号规则后编辑器仍显示「${shown}」，应为「${defaultPattern}」`);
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
      const measure = () => win.evaluate(() => {
        const body = document.getElementById('pgMainBody');
        const detail = document.getElementById('pgDetailPanel');
        if (!body) return null;
        const r = body.getBoundingClientRect();
        // 适应度：画布内容在屏幕上占画布的比例（取宽高里较大的一维）；zoomToFit 后应接近 1，除非被最大缩放封顶
        const vp = document.querySelector('#pgCanvas .x6-graph-svg-viewport'); const cv = document.getElementById('pgCanvas');
        const a = vp && vp.getBoundingClientRect(), b = cv && cv.getBoundingClientRect();
        const fit = a && b && b.width && b.height ? Math.max(a.width / b.width, a.height / b.height) : 0;
        const zoom = window._pgGraph && window._pgGraph.zoom ? window._pgGraph.zoom() : null;
        return { top: r.top, height: r.height, winH: window.innerHeight, detailH: detail ? detail.getBoundingClientRect().height : 0, on: body.classList.contains('pg-body-fullscreen'), fit, zoom };
      });
      // Z1 ㊾：装机实测「非编辑态按 Esc 退不出全屏」——原 Esc 处理挂在只在编辑态注册的监听上，普查恰在编辑态跑 R4 才恒绿。
      // 现从查看视图、非编辑态起步，并用真键盘 Esc。
      await leaveEdit(); await setMode('run')(); await win.waitForTimeout(300);
      if (await inEdit()) failures.push('R4 前提不成立：未能退出编辑模式');
      const before = await measure();
      await cleanModals();
      await win.evaluate(() => { const b = document.querySelector('[data-action="pg.toggleCanvasFullscreen"]'); if (b) b.click(); });
      await win.waitForTimeout(800);
      const full = await measure();
      // Z1 ㊾：画布尺寸大变后须重新适应（此前全屏后图仍缩在一角）
      if (full && !(full.fit >= 0.85 || (full.zoom != null && full.zoom >= 1.49))) failures.push(`R4 全屏后没有重新适应视图：内容占画布 ${(full.fit * 100).toFixed(0)}%（缩放 ${full.zoom}）`);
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

    // 高危操作：普查末尾按记录的路径单独触发
    for (const name of HIGH_RISK) {
      const found = highRiskPaths.get(name);
      if (!found) continue;
      if (!(await replay(found.enter, found.pathKeys))) { failures.push(`[高危] ${name}：记录的路径无法重放`); continue; }
      const ctl = (await snapshotControls(null)).find(c => c.name === name);
      if (!ctl) { failures.push(`[高危] ${name}：重放后控件不在`); continue; }
      const e0 = pageErrors.length, c0 = consoleErrors.length;
      await fire(ctl);
      clicked.set(name, (clicked.get(name) || 0) + 1);
      await checkAfter(`[高危·${found.stateName}] ${name}`, e0, c0);
    }

    // ④ 覆盖率
    const notClicked = [...declared].filter(n => !clicked.has(n) && !NOT_REACHED[n]).sort();
    const staleExclusions = Object.keys(NOT_REACHED).filter(n => clicked.has(n) || !declared.has(n));
    console.log(`\n[TC68-PG-CENSUS] 声明 ${declared.size} · 触发 ${[...declared].filter(n => clicked.has(n)).length} · 排除 ${Object.keys(NOT_REACHED).length} · 未覆盖 ${notClicked.length}`);
    if (notClicked.length) failures.push(`以下 pg.* 未被触发，且不在 NOT_REACHED：\n     ${notClicked.join('\n     ')}`);
    if (staleExclusions.length) failures.push(`NOT_REACHED 里有已可触发或已不存在的条目（应删除）：${staleExclusions.join(', ')}`);
  } finally {
    if (app) { try { await app.close(); } catch (e) { /* ignore */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  if (failures.length) {
    console.log(`\n[TC68-PG-CENSUS] ✗ ${failures.length} 处问题：`);
    failures.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
    process.exit(1);
  }
  console.log('[TC68-PG-CENSUS] 通过');
}

main().catch(err => { console.error(err); process.exit(1); });
