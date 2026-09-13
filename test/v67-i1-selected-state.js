'use strict';
/**
 * TC67-I1-SELECTED-STATE · 页签/分段控件「选中态可辨」真机门
 *
 * 运行：npm run test:v67-i1-selected-state
 *
 * ── 起因 ───────────────────────────────────────────────────────────────────
 * 负责人 2026-09-12：「模型治理里面我选择了顶部的页签，看不出是选择的哪个？没有选中背景变化」。
 * 排查后确认这不是某一个页面的问题——渲染层四套页签（`pm-tab-btn` / `audit-tab` / `.tab` /
 * 提示词中心的内联页签）**用的是同一套视觉语言：文字变主色 + 2px 下划线，一律没有背景差异**。
 *
 * ── 判据（本门定的「可辨」标准）─────────────────────────────────────────────
 * 选中项与未选中项之间：
 *   ① **背景色必须不同** —— 负责人明确要的就是这一条；也是唯一在色觉障碍、
 *      低对比屏、强光现场下都还站得住的通道；
 *   ② 文字色仍应不同（保留既有语言，不是替换）；
 *   ②b **底色必须是主色（--accent）的淡化，不能是中性灰**。
 *      负责人复看第一版时一眼看出问题：「怎么看是灰色的，别的都是蓝色、淡蓝色」——
 *      我当时把悬停写成了 `var(--bg-hover)`（弹层实心抬升色，暗色 #252936，蓝红差仅 17）。
 *      「看着像不像蓝色」不可机器判定，但「底色的 RGB 是不是就等于主色的 RGB」可以：
 *      `color-mix(… var(--accent) N% …)` 的计算值形如 `rgba(59,130,246,0.22)`，RGB 正是主色；
 *      任何中性灰令牌都过不了这一条。
 *   ③ 下划线（border-bottom）必须**真的量得到**——源码里写着不等于画出来了，所以量渲染后的实际值。
 *      这一条当场抓到一个既存缺陷：驾驶舱场景页签（gwTabs）的 `.gw-tabs > .tab { border-bottom: … transparent }`
 *      与 `.tab.active { border-bottom-color: var(--accent) }` **特异性相同**（都是 0,2,0）而写在后面，
 *      于是选中态实测 `border-bottom-width=2px` 但颜色是 `rgba(0,0,0,0)`——**下划线一直是透明的**。
 *      （顺带纠正一个我自己的错误猜测：`.pm-tab-bar` 上的内联 `flex-wrap:wrap;align-items:center`
 *        并没有破坏 pm-tab 的下划线，实测它一直是 2px 主色。静态读码猜出来的因果不算数。）
 * 三条都在**暗色与浅色两个主题**下各测一次：只在一个主题下可辨等于没解决。
 *
 * ── 为什么必须真机 ─────────────────────────────────────────────────────────
 * 类名有没有、CSS 里写没写，静态扫描都能看；但「同一个元素上内联样式覆盖了类样式之后
 * 到底长什么样」只有渲染后才知道。V6.7 A1 已经吃过一次亏（CSS 里写得好好的令牌，
 * 真机上整条属性是失效的）。
 */

const { _electron } = require('playwright');
const os = require('os');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'V6.7', '取证');
const SHOT_DIR = path.join(EVIDENCE_DIR, 'I1-页签截图');
const ADMIN = { displayName: '页签取证管理员', username: 'tabprobe', password: 'Tab@123456' };

const C = { reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', gray: '\x1b[90m' };
const failures = [];
let checks = 0;
function ok(msg) { checks++; console.log(`  ${C.green}✓${C.reset} ${C.gray}${msg}${C.reset}`); }
function bad(msg) { checks++; failures.push(msg); console.log(`  ${C.red}✗ ${msg}${C.reset}`); }
function assert(cond, msg) { cond ? ok(msg) : bad(msg); }

/**
 * 颜色 → [r,g,b]（0-255），解析不了返回 null。
 * **必须同时认两种语法**：Chromium 对 `color-mix()` 的计算值返回的是现代的
 * `color(srgb 0.231373 0.509804 0.964706 / 0.22)`（0-1 浮点），而不是 `rgba(...)`。
 * 第一版只写了 rgba 分支，于是把「颜色其实完全正确」的用例判成了红——
 * 是探针的解析能力不足，不是产品有问题，这种红必须能一眼分辨出来。
 */
function rgbTriple(value) {
  const v = String(value || '');
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const c = /color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(v);
  if (c) return [1, 2, 3].map((i) => Math.round(Number(c[i]) * 255));
  return null;
}
/** 取 alpha；不带 alpha 的实色视为 1；解析不了返回 0。两种语法都认。 */
function alphaOf(value) {
  const v = String(value || '');
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)/.exec(v);
  if (m) return Number(m[1]);
  const c = /color\(\s*srgb\s+[\d.]+\s+[\d.]+\s+[\d.]+\s*\/\s*([\d.]+)\s*\)/.exec(v);
  if (c) return Number(c[1]);
  if (/^color\(\s*srgb/.test(v) || /^rgb\(/.test(v)) return 1;
  return 0;
}

function withTimeout(promise, ms, label) {
  let timer;
  const to = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} 超时（${ms}ms）`)), ms); });
  return Promise.race([promise, to]).finally(() => clearTimeout(timer));
}

/**
 * 被测页签族。selector 取「同一条页签栏里的所有可选项」，activeClass 是选中态类名。
 * 只列**登录后无业务数据也能渲染出来**的，避免门依赖语料。
 */
const TAB_FAMILIES = [
  { key: 'pm-tab', page: 'page-ml-monitor', label: '模型治理页签', item: '.pm-tab-btn', active: 'pm-tab-active' },
  { key: 'audit-tab', page: 'page-audit-center', label: '审计中心页签', item: '.audit-tab', active: 'active' },
  // V6.7 I1：提示词中心原来是全仓库第四套页签写法（内联三元），已并入 pm-tab-btn；
  // 这里连它一起量，保证"并进来"不是口头承诺。
  { key: 'prompt-tab', page: 'page-prompt-center', label: '提示词中心页签', item: '.pm-tab-btn', active: 'pm-tab-active' },
  // gwTabs 共享组件（驾驶舱场景切换、放大中心）。它的 `.gw-tabs > .tab { background: none }`
  // 特异性高于 `.tab.active`，会把选中底色盖掉——这一条专门盯着那个覆盖。
  { key: 'gw-tabs', page: 'page-dashboard', label: '驾驶舱场景页签', item: '.gw-tabs > .tab', active: 'active' },
];

/** 在页面里跑：对每个页签族取「选中项」与「首个未选中项」的渲染后样式 */
function sampleTabs(families) {
  const out = {};
  // 主色的 RGB：用探针元素把 var(--accent) 解析成 rgb(...)，以便与底色逐通道比对
  const probe = document.createElement('span');
  probe.style.cssText = 'position:fixed;left:-99999px;color:var(--accent)';
  document.body.appendChild(probe);
  out.__accent = getComputedStyle(probe).color;
  probe.remove();
  for (const fam of families) {
    const nodes = Array.from(document.querySelectorAll(`#${fam.page} ${fam.item}`));
    if (nodes.length < 2) { out[fam.key] = { error: `只找到 ${nodes.length} 个页签项（需要 ≥2）` }; continue; }
    const activeNode = nodes.find((n) => n.classList.contains(fam.active));
    const idleNode = nodes.find((n) => !n.classList.contains(fam.active));
    if (!activeNode || !idleNode) { out[fam.key] = { error: '找不到选中项或未选中项' }; continue; }
    const pick = (el) => {
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        text: (el.textContent || '').trim().slice(0, 16),
        color: cs.color,
        background: cs.backgroundColor,
        borderBottomColor: cs.borderBottomColor,
        borderBottomWidth: cs.borderBottomWidth,
        fontWeight: cs.fontWeight,
        // 下划线是否真的占了像素：宽度 > 0 且颜色不是全透明
        underlineVisible: parseFloat(cs.borderBottomWidth) > 0 && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(cs.borderBottomColor),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };
    out[fam.key] = {
      count: nodes.length,
      active: pick(activeNode),
      idle: pick(idleNode),
      activeSelector: `#${fam.page} ${fam.item}.${fam.active}`,
      idleSelector: `#${fam.page} ${fam.item}:not(.${fam.active})`,
    };
  }
  return out;
}

(async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gzt-i1-tab-'));
  let app = null;
  const pageErrors = [];
  try {
    console.log(`${C.bold}TC67-I1-SELECTED-STATE · 页签选中态真机取证${C.reset}`);
    app = await withTimeout(_electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    }), 60000, 'Electron 启动');
    const win = await withTimeout(app.firstWindow(), 60000, '首个渲染窗口');
    win.on('pageerror', (e) => pageErrors.push(String((e && e.stack) || e)));
    win.on('dialog', (d) => { d.dismiss().catch(() => {}); });

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 60000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = (el) => !el || getComputedStyle(el).display === 'none' || el.style.display === 'none';
      return hidden(document.getElementById('authOverlay')) && hidden(document.getElementById('startupOverlay'));
    }, null, { timeout: 60000 });

    // 逐页打开，让页签真实渲染出来
    for (const fam of TAB_FAMILIES) {
      await win.evaluate((p) => window.switchPage(p), fam.page);
      await win.waitForTimeout(900);
    }
    await win.waitForTimeout(600);

    /**
     * 悬停态必须**真的把鼠标移上去**才量得到（CSS :hover 无法用 JS 直接触发）。
     * 悬的是"第一个未选中项"，量完立刻把鼠标移开，免得污染下一族的取样。
     */
    async function sampleHoverAndShoot(bucket, themeTag) {
      for (const fam of TAB_FAMILIES) {
        const s2 = bucket[fam.key];
        if (!s2 || s2.error) continue;
        await win.evaluate((p) => window.switchPage(p), fam.page);
        await win.waitForTimeout(600);
        // 先把鼠标挪开再截图：**截的必须是静止态**。第一版是「先悬停、再截图」，
        // 拍出来的第一个未选页签带着 hover 高亮，看图的人会误以为有两个选中项。
        await win.mouse.move(5, 5);
        await win.waitForTimeout(200);
        try {
          fs.mkdirSync(SHOT_DIR, { recursive: true });
          const bar = win.locator(`#${fam.page} ${fam.item}`).first().locator('xpath=..');
          await bar.screenshot({ path: path.join(SHOT_DIR, `${themeTag}-${fam.key}.png`) });
        } catch (e) { /* 截图失败不改变门的结论 */ }
        try {
          await win.hover(s2.idleSelector, { timeout: 4000 });
          await win.waitForTimeout(250);
          s2.hover = await win.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const cs = getComputedStyle(el);
            return { background: cs.backgroundColor, color: cs.color };
          }, s2.idleSelector);
        } catch (e) {
          s2.hoverError = String(e && e.message);
        }
        await win.mouse.move(5, 5);
        await win.waitForTimeout(120);
      }
    }

    const dark = await win.evaluate(sampleTabs, TAB_FAMILIES);
    await sampleHoverAndShoot(dark, 'dark');
    await win.evaluate(() => (typeof window.setTheme === 'function' ? window.setTheme('light') : document.body.classList.add('light-theme')));
    await win.waitForTimeout(500);
    for (const fam of TAB_FAMILIES) { await win.evaluate((p) => window.switchPage(p), fam.page); await win.waitForTimeout(700); }
    const light = await win.evaluate(sampleTabs, TAB_FAMILIES);
    await sampleHoverAndShoot(light, 'light');

    for (const fam of TAB_FAMILIES) {
      console.log(`\n${C.bold}【${fam.label}】${fam.item}${C.reset}`);
      for (const [themeName, sample] of [['暗色', dark], ['浅色', light]]) {
        const s = sample[fam.key];
        if (!s || s.error) { bad(`${fam.label}（${themeName}）取样失败：${s ? s.error : '无样本'}`); continue; }
        console.log(`${C.gray}  ${themeName}｜选中「${s.active.text}」 color=${s.active.color} bg=${s.active.background} 下划线=${s.active.borderBottomWidth}/${s.active.borderBottomColor}${C.reset}`);
        console.log(`${C.gray}  ${themeName}｜未选「${s.idle.text}」 color=${s.idle.color} bg=${s.idle.background} 下划线=${s.idle.borderBottomWidth}/${s.idle.borderBottomColor}${C.reset}`);
        if (s.hover) console.log(`${C.gray}  ${themeName}｜未选悬停 bg=${s.hover.background}${C.reset}`);
        if (s.hoverError) console.log(`${C.gray}  ${themeName}｜悬停取样失败：${s.hoverError}${C.reset}`);
        assert(s.active.background !== s.idle.background,
          `${fam.label}（${themeName}）选中项必须有背景差异（实测选中 ${s.active.background} / 未选 ${s.idle.background}）`);
        assert(s.active.color !== s.idle.color,
          `${fam.label}（${themeName}）选中项文字色应与未选不同（实测 ${s.active.color} / ${s.idle.color}）`);
        assert(s.active.underlineVisible,
          `${fam.label}（${themeName}）选中项下划线必须真的量得到（实测 宽=${s.active.borderBottomWidth} 色=${s.active.borderBottomColor}）`);
        const accentRgb = rgbTriple(sample.__accent);
        const activeRgb = rgbTriple(s.active.background);
        assert(accentRgb && activeRgb && accentRgb.join(',') === activeRgb.join(','),
          `${fam.label}（${themeName}）选中底色必须是主色的淡化、不得是中性灰`
          + `（主色 ${sample.__accent}；实测底色 ${s.active.background}）`);
        if (s.hover) {
          const hoverRgb = rgbTriple(s.hover.background);
          assert(hoverRgb && accentRgb && hoverRgb.join(',') === accentRgb.join(','),
            `${fam.label}（${themeName}）未选项悬停底色也必须在主色家族（实测 ${s.hover.background}）`);
          assert(alphaOf(s.hover.background) < alphaOf(s.active.background),
            `${fam.label}（${themeName}）悬停必须比选中更淡，否则悬一下就分不清哪个是选中`
            + `（悬停 α=${alphaOf(s.hover.background)} / 选中 α=${alphaOf(s.active.background)}）`);
        }
      }
    }

    console.log(`\n${C.bold}【取证过程健康度】${C.reset}`);
    assert(pageErrors.length === 0, `取证期间不得有未捕获异常（实测 ${pageErrors.length} 条${pageErrors[0] ? '：' + pageErrors[0].slice(0, 150) : ''}）`);

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'I1-页签选中态真机取证.json'),
      JSON.stringify({ gate: 'TC67-I1-SELECTED-STATE', capturedAt: new Date().toISOString(), themes: { dark, light }, pageErrors, checks, failures: failures.length }, null, 2), 'utf-8');
    console.log(`${C.gray}证据已落盘：docs/V6.7/取证/I1-页签选中态真机取证.json${C.reset}`);
  } catch (e) {
    bad(`取证流程异常：${(e && e.stack) || e}`);
  } finally {
    if (app) { try { await app.close(); } catch (e) { /* 关不掉不改变结论 */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* 清理失败不改变结论 */ }
  }

  console.log('\n' + '='.repeat(72));
  if (failures.length) {
    console.log(`${C.red}${C.bold}TC67-I1-SELECTED-STATE 失败：${failures.length} / ${checks} 项${C.reset}`);
    failures.forEach((f, i) => console.log(`  ${C.red}${i + 1}. ${f}${C.reset}`));
    process.exit(1);
  }
  console.log(`${C.green}${C.bold}TC67-I1-SELECTED-STATE 通过：${checks}/${checks}${C.reset}`);
  process.exit(0);
})();
