'use strict';

/**
 * V6.4 O64-4 · 反例门（TC64-PAGE-SPLIT）：模型治理页与工艺组态页的补偿性拆分。
 *
 * 背景：M1 可维护性门规定 critical 文件「严格只降不升」，且明令不得为过门调大基线。
 * U1/G2 使 page-process-graph.js 7574 → 7718、U3 使 page-ml-monitor.js 5447 → 5466，
 * 三条 critical 恶化（含 pageDomSignals 4100 → 4102）。功能改动本身正当，正确处置是
 * 把成块的 Tab 拆成独立模块。本门守的就是「拆完之后这些 Tab 还真的能用」。
 *
 * 为什么必须有动态一段：拆文件最典型的静默失效不是搬错代码，而是**漏登记装载入口**——
 * 函数还在仓库里、静态断言全绿，运行时却 undefined。工艺组态页是全仓库唯一的懒加载页，
 * 它的模块要登记在 app.js 的 _pageRuntimeScripts 而不是 index.html，两处任选其一都错。
 * 所以本门在真实 Electron 窗口里点开这四个 Tab，而不是只 grep 文件是否存在。
 *
 * 用法：node test/v64-o64-4-page-split.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const ADMIN = { displayName: 'O64-4 门管理员', username: 'o644admin', password: 'O644Gate@12345' };

const checks = [];
function check(name, fn) {
  try { fn(); checks.push({ name, ok: true }); }
  catch (error) { checks.push({ name, ok: false, error: String(error && error.message || error) }); }
}
async function checkAsync(name, fn) {
  try { await fn(); checks.push({ name, ok: true }); }
  catch (error) { checks.push({ name, ok: false, error: String(error && error.message || error) }); }
}

const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// 拆分前 page-ml-monitor.js 在 design-lint `toFixedLiteralByFile` 上的存量。
// 用于证明拆分是「债务搬家」而不是「借拆文件新开额度」：三项之和必须等于它。
const ML_TOFIXED_BEFORE_SPLIT = 52;

async function main() {
  // ══ 静态一段：拆分事实、装载登记、M1 口径、design-lint 存量守恒 ══════════
  const indexHtml = read('src/renderer/index.html');
  const appJs = read('src/renderer/app.js');
  const mlMain = read('src/renderer/pages/page-ml-monitor.js');
  const pgMain = read('src/renderer/pages/page-process-graph.js');
  const mlModules = ['dag-causal-tab.js', 'diagnosis-tab.js'];
  const pgModules = ['dict-equipment-class-tab.js', 'dict-unit-property-tab.js'];

  check('① 模型治理页搬出的两个 Tab 模块存在，且经 index.html 装载', () => {
    for (const f of mlModules) {
      assert(fs.existsSync(path.join(ROOT, 'src/renderer/pages/ml-monitor', f)), `缺模块 ${f}`);
      assert(indexHtml.includes('pages/ml-monitor/' + f), `index.html 未装载 ${f}`);
    }
  });

  check('① 主文件不再持有被搬走的函数声明（否则等于复制而非拆分）', () => {
    assert(!/function _buildDagTabHtml\b/.test(mlMain), 'page-ml-monitor.js 仍声明 _buildDagTabHtml');
    assert(!/function _buildDiagnosisTabHtml\b/.test(mlMain), 'page-ml-monitor.js 仍声明 _buildDiagnosisTabHtml');
    assert(!/function _pgDictRenderEquipClassPanel\b/.test(pgMain), 'page-process-graph.js 仍声明 _pgDictRenderEquipClassPanel');
    assert(!/function _pgDictRenderUnitPanel\b/.test(pgMain), 'page-process-graph.js 仍声明 _pgDictRenderUnitPanel');
    // 调用方一律未改：Tab 分发与 action 注册表仍按原名转调。
    assert(/_buildDagTabHtml\(\)/.test(mlMain), 'Tab 分发不再调用 _buildDagTabHtml');
    assert(/_buildDiagnosisTabHtml\(\)/.test(mlMain), 'Tab 分发不再调用 _buildDiagnosisTabHtml');
  });

  check('② 工艺组态页是懒加载页：模块必须登记在 _pageRuntimeScripts 且早于主文件；index.html 不得装载', () => {
    const listStart = appJs.indexOf("'page-process-graph': [");
    assert(listStart > 0, '未找到 _pageRuntimeScripts 的 page-process-graph 清单');
    const list = appJs.slice(listStart, appJs.indexOf(']', listStart));
    for (const f of pgModules) {
      assert(fs.existsSync(path.join(ROOT, 'src/renderer/pages/process-graph', f)), `缺模块 ${f}`);
      assert(list.includes('pages/process-graph/' + f), `懒加载清单未登记 ${f}`);
      assert(list.indexOf('pages/process-graph/' + f) < list.indexOf('pages/page-process-graph.js'),
        `${f} 必须排在 page-process-graph.js 之前`);
      assert(!indexHtml.includes('pages/process-graph/' + f), `懒加载页模块不得写进 index.html：${f}`);
    }
  });

  check('③ M1 口径实测：两个 critical 文件行数与最差 pageDomSignals 均已回到基线之下', () => {
    // 直接调评分器本体，不复制它的度量公式——公式只能有一处实现。
    const { collect } = require(path.join(ROOT, 'scripts', 'maintainability-score.js'));
    const baseline = JSON.parse(read('scripts/m1-maintainability-baseline.json'));
    const snap = collect();
    const lineOf = f => {
      const row = snap.top.files.find(r => r.file === f);
      assert(row, `评分器未收录 ${f}`);
      return row.lines;
    };
    const mlBase = baseline.critical.fileLines['src/renderer/pages/page-ml-monitor.js'];
    const pgBase = baseline.critical.fileLines['src/renderer/pages/page-process-graph.js'];
    const mlNow = lineOf('src/renderer/pages/page-ml-monitor.js');
    const pgNow = lineOf('src/renderer/pages/page-process-graph.js');
    assert(mlNow <= mlBase, `page-ml-monitor.js ${mlNow} > 基线 ${mlBase}`);
    assert(pgNow <= pgBase, `page-process-graph.js ${pgNow} > 基线 ${pgBase}`);
    const dom = snap.dimensions.find(d => d.key === 'pageDomSignals');
    assert(dom, '评分器未产出 pageDomSignals 维度');
    assert(dom.value <= baseline.dimensions.pageDomSignals,
      `pageDomSignals ${dom.value} > 基线 ${baseline.dimensions.pageDomSignals}`);
    // 基线数字一个都不许被调大——本门与 M1 门共用同一份基线文件。
    assert.strictEqual(mlBase, 5447, 'page-ml-monitor.js 的 M1 基线被改动过');
    assert.strictEqual(pgBase, 7574, 'page-process-graph.js 的 M1 基线被改动过');
    assert.strictEqual(baseline.dimensions.pageDomSignals, 4100, 'pageDomSignals 基线被改动过');
  });

  check('④ design-lint toFixed 存量总量守恒：拆分只是把债务搬家，没有新开额度', () => {
    const dl = JSON.parse(read('scripts/design-lint-baseline.json'));
    const t = dl.toFixedLiteralByFile;
    const sum = t['src\\renderer\\pages\\page-ml-monitor.js']
      + t['src\\renderer\\pages\\ml-monitor\\dag-causal-tab.js']
      + t['src\\renderer\\pages\\ml-monitor\\diagnosis-tab.js'];
    assert.strictEqual(sum, ML_TOFIXED_BEFORE_SPLIT,
      `拆分后三项之和 ${sum} ≠ 拆分前 ${ML_TOFIXED_BEFORE_SPLIT}：借拆文件抬高了存量额度`);
  });

  // ══ 动态一段：真实窗口点开四个 Tab ═══════════════════════════════════════
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v64-o644-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const win = await app.firstWindow();
    const pageErrors = [];
    win.on('pageerror', error => pageErrors.push(String(error && error.message || error)));

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = id => { const n = document.getElementById(id); return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden'; };
      return hidden('authOverlay') && hidden('startupOverlay');
      // waitForFunction(fn, arg, options)：options 放第 2 位会被当作 arg，超时回落默认 30s。
      // 本轮完整 verify 就是在这里 30s 超时的（报错写 30000、代码写 40000，对不上即此因）。
    }, undefined, { timeout: 40000 });
    // 首启向导会在登录后 ~900ms 自动弹出并以 <dialog open> 拦掉所有点击，与本门待验证的
    // 性质无关。标记"已看过"只能阻止后续弹出，本次已排入队列的那一次仍会来，故等它出现后
    // 再统一清掉残留 <dialog>（reduced-motion 下 showModal 的关闭动画从不触发，旧节点会滞留）。
    await win.evaluate(() => { try { localStorage.setItem('__onboarding_shown_v1', '1'); } catch (e) { /* ignore */ } });
    await win.waitForTimeout(1500);
    async function forceCleanModals() {
      await win.evaluate(() => {
        document.querySelectorAll('dialog').forEach((d) => {
          try { d.close && d.close(); } catch (e) { /* ignore */ }
          try { d.remove(); } catch (e) { /* ignore */ }
        });
      });
    }
    await forceCleanModals();

    // 点击一律用元素自身的 .click()（经真实 data-action 事件委托派发），而不是 Playwright
    // 的坐标点击：首启向导被移除后 body 仍会在命中测试里挡住目标，那属于测试环境的弹窗残留，
    // 与"搬出的模块能不能用"无关。委托链路本身仍被真实走过一遍。
    const clickBySelector = async (selector) => {
      const hit = await win.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        el.click();
        return true;
      }, selector);
      assert(hit, `未找到可点击元素：${selector}`);
    };
    const clickTabByText = async (text) => {
      const hit = await win.evaluate((label) => {
        const btns = Array.prototype.slice.call(document.querySelectorAll('.pm-tab-btn'));
        const el = btns.find(b => (b.textContent || '').indexOf(label) >= 0);
        if (!el) return false;
        el.click();
        return true;
      }, text);
      assert(hit, `未找到 Tab 按钮：${text}`);
    };

    // ── 模型治理页：高级分析 → 因果关系分析 / 异常诊断 ──────────────────────
    await checkAsync('⑤ 模型治理页「因果关系分析」Tab 点开后骨架真的渲染出来（漏装载则函数 undefined）', async () => {
      await win.evaluate(() => window.switchPage('page-ml-monitor'));
      await win.waitForSelector('#page-ml-monitor.active', { timeout: 30000 });
      await forceCleanModals();
      // 因果/诊断属研究级 Tab，先展开「高级分析」——走真实按钮而不是改内部变量。
      await clickBySelector('button[data-research="true"]');
      await clickTabByText('因果关系分析');
      await win.waitForSelector('#dagStatusCard', { timeout: 30000 });
      const html = await win.evaluate(() => {
        const el = document.getElementById('dagStatusCard');
        return el ? el.innerHTML : '';
      });
      assert(html && html.length > 0, '#dagStatusCard 渲染为空');
      const seen = await win.evaluate(() => ({
        skeleton: typeof window._buildDagTabHtml,
        result: typeof window._buildDagResultHtml,
        svg: typeof window._buildDagSvg,
      }));
      assert.strictEqual(seen.skeleton, 'function', '_buildDagTabHtml 未装载');
      assert.strictEqual(seen.result, 'function', '_buildDagResultHtml 未装载');
      assert.strictEqual(seen.svg, 'function', '_buildDagSvg 未装载');
    });

    await checkAsync('⑤ 模型治理页「异常诊断」Tab 点开后症状面板真的渲染出来', async () => {
      await clickTabByText('异常诊断');
      await win.waitForFunction(() => {
        const el = document.getElementById('mlTabContent') || document.querySelector('#page-ml-monitor .page-content');
        return !!el && /异常诊断向导/.test(el.textContent || '');
      }, undefined, { timeout: 30000 });
      const ok = await win.evaluate(() => typeof window._buildDiagnosisTabHtml === 'function'
        && typeof window._renderDiagSymptomPanel === 'function');
      assert(ok, '搬出的诊断函数在运行时不可见——模块未被装载');
    });

    // ── 工艺组态页（唯一懒加载页）：字典管理 → 设备类目 / 单位 ───────────────
    await checkAsync('⑥ 工艺组态页懒加载后，搬出的字典 Tab 函数在运行时可见（漏登记清单必红）', async () => {
      await forceCleanModals();
      await win.evaluate(() => window.switchPage('page-process-graph'));
      await win.waitForFunction(() => typeof window._pgBuildNodeConfig === 'function', { timeout: 60000 });
      const seen = await win.evaluate(() => ({
        equip: typeof window._pgDictRenderEquipClassPanel,
        unit: typeof window._pgDictRenderUnitPanel,
        prop: typeof window._pgDictRenderPropCorrPanel,
      }));
      assert.strictEqual(seen.equip, 'function', '_pgDictRenderEquipClassPanel 未装载');
      assert.strictEqual(seen.unit, 'function', '_pgDictRenderUnitPanel 未装载');
      assert.strictEqual(seen.prop, 'function', '_pgDictRenderPropCorrPanel 未装载');
    });

    await checkAsync('⑥ 字典管理抽屉里「设备类目」与「单位」两个 Tab 真的渲染出内容', async () => {
      await win.evaluate(() => window.pgToggleDictDrawer());
      await win.waitForSelector('#pgDictTabBtn_equipclass', { timeout: 30000 });
      await clickBySelector('#pgDictTabBtn_equipclass');
      await win.waitForFunction(() => {
        const el = document.getElementById('pgDictPanel_equipclass');
        return !!el && (el.innerHTML || '').length > 0;
      }, undefined, { timeout: 30000 });
      await clickBySelector('#pgDictTabBtn_unit');
      await win.waitForFunction(() => {
        const el = document.getElementById('pgDictPanel_unit');
        return !!el && (el.innerHTML || '').length > 0;
      }, undefined, { timeout: 30000 });
    });

    check('⑦ 整段旅程无未捕获的页面错误', () => {
      assert.strictEqual(pageErrors.length, 0, '页面抛出未捕获错误：' + pageErrors.join(' | '));
    });
  } finally {
    if (app) { try { await app.close(); } catch (e) { /* ignore */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  let failed = 0;
  for (const c of checks) {
    if (c.ok) console.log('  ✓ ' + c.name);
    else { failed += 1; console.log('  ✗ ' + c.name + '\n     ↳ ' + c.error); }
  }
  console.log(`\n[TC64-PAGE-SPLIT] ${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
