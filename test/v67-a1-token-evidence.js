'use strict';
/**
 * TC67-A1-TOKEN-EVIDENCE · 主题令牌与表格视觉的**真机**取证门
 *
 * 运行：npm run test:v67-a1-token-evidence
 *
 * ── 为什么必须真机 ─────────────────────────────────────────────────────────
 * V6.7 起线时，「42 个 CSS 变量被引用但从未定义」这条只有 `[静态]` 结论：
 * 集合差 + CSS 规范对 `var()` 替换失败的语义推导。负责人 2026-09-12 明确要求
 * 做成真机取证——**静态推导不得当作实测复述**（见 docs/V6.7/list.md §2 第二轴）。
 *
 * 本门用 Playwright `_electron` 起真实应用（隔离 userData + GZT_SMOKE=1 跳过 ML 侧车），
 * 在真实 Chromium + 真实 styles.css + 真实 app.js 上，于**暗色与浅色两个主题**下取样。
 *
 * ⚠ Windows 取证纪律：`spawnSync(require('electron'), '自写主进程脚本')` 在 Windows
 * GUI 子系统下拿不到 stdout（2026-09-12 实测：0 字节输出 / 改落盘后进程不退出被超时杀）。
 * 真机取证只走 Playwright `_electron.launch()` 这条路。
 *
 * ── 这道门守的是「目标状态」，不是「当前状态」 ─────────────────────────────
 * 断言全部按 A2/C1/G1 修复后应当成立的样子写。**A1 取证轮它必然 exit 1**，
 * 那一次的红态输出就是取证收据，已抄进 docs/V6.7/list.md §4 并标注"修复前一次性收据"。
 * 修复落地后本门转绿；此后再红即为回归。
 *
 * ── 判据为什么这么写 ───────────────────────────────────────────────────────
 * ①「变量有没有定义」在真机上只能靠 `getComputedStyle(el).getPropertyValue('--x')`
 *   返回空串来判——**必须读 `document.body`**，因为主题变量定义在 `.light-theme`
 *   （挂 body）上，读 `documentElement` 永远只看得到 `:root` 的暗色值。这本身也是
 *   A-1 那六处取色的第二个错误，故两个元素都取样、都写进证据。
 * ②「属性是否真的失效」不看变量、看后果：给探针元素套上**源码原样的声明**，
 *   回读计算值，与一个用已定义变量的对照元素比。
 * ③「带兜底的用法是否跟随主题」判据是**两个主题下计算值必须不同**——
 *   相同即证明它永远走写死的兜底值，切主题不动。
 */

const { _electron } = require('playwright');
const os = require('os');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'V6.7', '取证');
const ADMIN = { displayName: '取证管理员', username: 'tokenprobe', password: 'Probe@12345' };

const C = { reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m', gray: '\x1b[90m' };
const failures = [];
let checks = 0;
function ok(msg) { checks++; console.log(`  ${C.green}✓${C.reset} ${C.gray}${msg}${C.reset}`); }
function bad(msg) { checks++; failures.push(msg); console.log(`  ${C.red}✗ ${msg}${C.reset}`); }
function assert(cond, msg) { cond ? ok(msg) : bad(msg); }

function withTimeout(promise, ms, label) {
  let timer;
  const to = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} 超时（${ms}ms）`)), ms); });
  return Promise.race([promise, to]).finally(() => clearTimeout(timer));
}

/**
 * 被引用但（静态扫描认定）从未定义的变量清单。
 * 与 docs/V6.7/全局共性缺陷普查-普查清单.txt 同源；`--css` / `--token` 是注释里的
 * 说明文字，不是真实用法，已剔除。
 */
const UNDEFINED_VARS = [
  '--accent-blue', '--accent-blue-dim', '--accent-color', '--bg-accent', '--bg-active',
  '--bg-surface-hover', '--card', '--card-bg', '--color-accent-cyan',
  '--color-bg-hover', '--color-bg-subtle', '--color-danger', '--color-danger-soft',
  '--color-legacy-38b2ac', '--color-legacy-4f8cff', '--color-legacy-68d391', '--color-legacy-b794f4',
  '--color-legacy-f5a524', '--color-primary', '--color-status-danger', '--color-status-success',
  '--color-success', '--color-success-soft', '--color-text-secondary', '--color-warning', '--error',
  '--error-color', '--primary', '--space-3', '--space-4', '--success-10', '--success-color',
  '--surface-2', '--surface-hover', '--text', '--text-disabled', '--warning-10', '--warning-bg',
  '--warning-border', '--warning-color',
];

/** 对照组：确实有定义的变量，用来证明探针本身有鉴别力（不是"什么都读不到"） */
const DEFINED_CONTROL = ['--color-text-primary', '--accent', '--border', '--chart-series-1'];

/** 在页面里跑的取样函数（整段序列化进渲染进程执行） */
function sampleInPage(payload) {
  const { undefinedVars, controlVars } = payload;
  const out = { vars: {}, control: {}, effects: {}, notes: [] };

  const host = document.createElement('div');
  host.id = '__tokenProbeHost';
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:600px';
  document.body.appendChild(host);

  const bodyCS = getComputedStyle(document.body);
  const htmlCS = getComputedStyle(document.documentElement);

  // ① 变量在真机上读不读得到（body 与 html 各取一次）
  for (const v of undefinedVars) {
    out.vars[v] = { body: bodyCS.getPropertyValue(v).trim(), html: htmlCS.getPropertyValue(v).trim() };
  }
  for (const v of controlVars) {
    out.control[v] = { body: bodyCS.getPropertyValue(v).trim(), html: htmlCS.getPropertyValue(v).trim() };
  }

  // ② A-1：把 page-data-gateway.js:1773-1774 的取色表达式原样搬过来，喂给真实 canvas
  (function canvasProbe() {
    const canvas = document.createElement('canvas');
    canvas.width = 200; canvas.height = 100;      // 赋 width 会把 2D 上下文状态重置为默认值
    host.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const css = getComputedStyle(document.documentElement);   // ← 源码原样：读的是 html
    const defaultStroke = ctx.strokeStyle;
    const lineColor = (css.getPropertyValue('--accent-blue') || 'var(--color-legacy-3b82f6)').trim();
    const gridColor = (css.getPropertyValue('--border-color') || 'var(--color-legacy-444)').trim();
    ctx.strokeStyle = gridColor;
    const afterGridLegacy = ctx.strokeStyle;          // 旧写法（读 --border-color）的落点，留作对照
    // 现行写法：--border-color 已按项目裁定整体消除、统一为 --border，且经 themeColor 取实色
    let gridViaEntry = null;
    try { gridViaEntry = window.themeColor('--border'); } catch (e) { gridViaEntry = 'THREW: ' + e.message; }
    ctx.strokeStyle = gridViaEntry;
    const afterGrid = ctx.strokeStyle;
    ctx.strokeStyle = lineColor;
    const afterLine = ctx.strokeStyle;
    // page-dashboard.js:659 的变体（`.trim()` 先于 `||`，落到 'currentColor'）
    const dashColor = css.getPropertyValue('--primary').trim();
    ctx.strokeStyle = dashColor || 'currentColor';
    const afterDash = ctx.strokeStyle;
    // 旧写法（读 html）对照：浅色主题下取到的是 :root 的暗色值
    const textColorLegacy = (css.getPropertyValue('--text-primary') || 'var(--color-legacy-222)').trim();
    // 现行唯一入口 window.themeColor（读 body）—— 这才是要守的东西
    let viaEntry = null, entryThrewOnUnknown = false;
    try { viaEntry = window.themeColor('--text-primary'); } catch (e) { viaEntry = 'THREW: ' + e.message; }
    try { window.themeColor('--definitely-not-a-real-token-v67'); } catch (e) { entryThrewOnUnknown = true; }
    out.effects.canvas = {
      defaultStroke, lineColorExpr: lineColor, gridColorExpr: gridColor,
      afterGrid, afterGridLegacy, afterLine, afterDash, gridViaEntry,
      textColorLegacyFromHtml: textColorLegacy,
      textColorFromBody: getComputedStyle(document.body).getPropertyValue('--text-primary').trim(),
      textColorViaThemeColor: viaEntry,
      themeColorThrowsOnUnknownToken: entryThrewOnUnknown,
    };
  })();

  // ③ A-2：无兜底 var() 的真实后果（源码原样声明）
  (function noFallbackProbe() {
    const mk = (css) => { const d = document.createElement('div'); d.style.cssText = css; host.appendChild(d); return getComputedStyle(d); };
    out.effects.noFallback = {
      // page-audit-center.js:2079 柱状图柱子
      barBackground: mk('width:40px;height:20px;background:var(--primary);border-radius:3px 3px 0 0').backgroundColor,
      // 对照：同位置换成确实有定义的 --accent
      barBackgroundControl: mk('width:40px;height:20px;background:var(--accent)').backgroundColor,
      // page-audit-center.js:2093 关键 KPI 数字
      kpiColor: mk('font-size:24px;font-weight:800;color:var(--primary)').color,
      kpiColorControl: mk('font-size:24px;font-weight:800;color:var(--accent)').color,
      // page-scaleup-center.js:148 表头底色
      theadBackground: mk('background:var(--surface-hover)').backgroundColor,
      // styles.css:5670 .ml-result-panel 左侧色条
      mlPanelBorder: (function () { const d = document.createElement('div'); d.className = 'ml-result-panel'; host.appendChild(d); return getComputedStyle(d).borderLeftColor; })(),
      // 继承基准：host 自身的 color，用来判断"退回继承"还是"拿到了主色"
      inheritedColor: getComputedStyle(host).color,
    };
  })();

  // ④ A-3：带兜底 var() —— 判据是两个主题下是否相同（相同＝永远走写死兜底）
  (function withFallbackProbe() {
    const mk = (css) => { const d = document.createElement('div'); d.style.cssText = css; host.appendChild(d); return getComputedStyle(d); };
    out.effects.withFallback = {
      // page-process-graph.js:402（工艺图谱回放游标标签），共 33 处同型
      graphSecondaryText: mk('color:var(--color-text-secondary,#94A1B5)').color,
      // 对照：改用确实有定义、且暗/浅两套都覆盖的令牌
      graphSecondaryControl: mk('color:var(--color-text-regular)').color,
    };
  })();

  // ⑤ 手记②：裸 .gw-tag（无 tag-* 变体）在真机上的 color / background / font-size
  (function bareTagProbe() {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'color:rgb(1,2,3)';   // 给一个可辨认的继承色，便于判断"是不是纯继承"
    const bare = document.createElement('span');
    bare.className = 'gw-tag';
    bare.textContent = '针状焦延迟焦化装置';
    const variant = document.createElement('span');
    variant.className = 'gw-tag tag-success';
    variant.textContent = '对照';
    const neighbour = document.createElement('span');
    neighbour.style.cssText = 'font-size:calc(12px*var(--font-scale))';
    neighbour.textContent = '相邻说明文字';
    wrap.appendChild(bare); wrap.appendChild(variant); wrap.appendChild(neighbour);
    host.appendChild(wrap);
    const b = getComputedStyle(bare), v = getComputedStyle(variant), n = getComputedStyle(neighbour);
    out.effects.bareTag = {
      color: b.color, background: b.backgroundColor, fontSize: b.fontSize,
      inheritedColor: getComputedStyle(wrap).color,
      variantColor: v.color, variantBackground: v.backgroundColor,
      neighbourFontSize: n.fontSize,
      bodyColor: getComputedStyle(document.body).color,
    };
  })();

  // ⑥ 手记④：gw-table 表头与 .mono 单元格的对齐
  (function alignProbe() {
    const wrap = document.createElement('div');
    wrap.innerHTML = '<table class="gw-table"><thead><tr>'
      + '<th id="__thTag">原始位号</th><th class="col-num" id="__thNum">缩放</th></tr></thead><tbody><tr>'
      + '<td class="mono" id="__tdTag">TIC-1101</td><td class="mono-num" id="__tdNum">1.25</td>'
      + '</tr></tbody></table>';
    host.appendChild(wrap);
    out.effects.align = {
      thTag: getComputedStyle(wrap.querySelector('#__thTag')).textAlign,
      tdTag: getComputedStyle(wrap.querySelector('#__tdTag')).textAlign,
      thNum: getComputedStyle(wrap.querySelector('#__thNum')).textAlign,
      tdNum: getComputedStyle(wrap.querySelector('#__tdNum')).textAlign,
      monoRuleHasTextAlign: (function () {
        const d = document.createElement('span'); d.className = 'mono'; host.appendChild(d);
        return getComputedStyle(d).textAlign;
      })(),
    };
  })();

  // ⑦ 手记⑤-2：三层披露六格证据卡——调真实渲染函数，不自己拼 HTML
  (function disclosureProbe() {
    if (!window.ThreeTierDisclosure || typeof window.ThreeTierDisclosure.render !== 'function') {
      out.notes.push('window.ThreeTierDisclosure 不可用，六格取样跳过');
      return;
    }
    const model = window.ThreeTierDisclosure.buildDisclosureModel({ conclusion: '取证探针' });
    const wrap = document.createElement('div');
    wrap.style.cssText = 'width:900px';
    wrap.innerHTML = window.ThreeTierDisclosure.render(model);
    host.appendChild(wrap);
    const cells = wrap.querySelectorAll('.gw-three-tier-disclosure .gw-evidence-cell');
    out.effects.disclosure = {
      cellCount: cells.length,
      offsets: Array.from(cells).map((c) => c.offsetTop),
      marginTops: Array.from(cells).map((c) => getComputedStyle(c).marginTop),
      heights: Array.from(cells).map((c) => c.getBoundingClientRect().height),
    };
  })();

  host.remove();
  return out;
}

async function measure(win, label) {
  return win.evaluate(sampleInPage, { undefinedVars: UNDEFINED_VARS, controlVars: DEFINED_CONTROL });
}

function isTransparent(c) { return !c || c === 'transparent' || /rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(c); }
function isPureBlack(c) { return String(c).toLowerCase() === '#000000' || String(c).toLowerCase() === 'rgb(0, 0, 0)'; }

(async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gzt-a1-token-'));
  let app = null;
  const startedAt = Date.now();
  const pageErrors = [];

  try {
    console.log(`${C.bold}TC67-A1-TOKEN-EVIDENCE · 主题令牌真机取证${C.reset}`);
    console.log(`${C.gray}  隔离 userData: ${userData}${C.reset}`);

    app = await withTimeout(_electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    }), 60000, 'Electron 启动');

    const win = await withTimeout(app.firstWindow(), 60000, '首个渲染窗口');
    win.on('pageerror', (e) => pageErrors.push(String((e && e.stack) || e)));
    win.on('dialog', (d) => { d.dismiss().catch(() => {}); });

    // 首次初始化管理员并登录——取证要在真实登录后的页面上做，不在登录遮罩上做
    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 60000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const a = document.getElementById('authOverlay');
      const s = document.getElementById('startupOverlay');
      const hidden = (el) => !el || getComputedStyle(el).display === 'none' || el.style.display === 'none';
      return hidden(a) && hidden(s);
    }, null, { timeout: 60000 });
    console.log(`${C.gray}  已登录，开始取样${C.reset}`);

    // ── 暗色主题取样 ──
    await win.evaluate(() => { try { document.body.classList.remove('light-theme'); document.documentElement.classList.remove('light-theme-pre'); } catch (e) {} });
    await win.waitForTimeout(250);
    const dark = await measure(win, 'dark');

    // ── 浅色主题取样（走真实 setTheme，走应用自己的通路）──
    await win.evaluate(() => { if (typeof window.setTheme === 'function') return window.setTheme('light'); document.body.classList.add('light-theme'); });
    await win.waitForTimeout(400);
    const lightThemeOn = await win.evaluate(() => document.body.classList.contains('light-theme'));
    const light = await measure(win, 'light');

    // ══════════════════════════════════════════════════════════════════════
    console.log(`\n${C.bold}【0】探针自检：对照变量必须读得到（否则整轮取样无鉴别力）${C.reset}`);
    for (const v of DEFINED_CONTROL) {
      assert(dark.control[v].body !== '', `对照变量 ${v} 在暗色 body 上读得到值：「${dark.control[v].body}」`);
    }
    assert(lightThemeOn, '真实 window.setTheme("light") 已把 .light-theme 挂到 body 上');
    assert(dark.control['--color-text-primary'].body !== light.control['--color-text-primary'].body,
      `对照变量 --color-text-primary 随主题变化（暗「${dark.control['--color-text-primary'].body}」→ 浅「${light.control['--color-text-primary'].body}」）`);

    console.log(`\n${C.bold}【1】42 个变量在真机上是否有定义${C.reset}`);
    const missingDark = UNDEFINED_VARS.filter((v) => dark.vars[v].body === '' && dark.vars[v].html === '');
    console.log(`${C.gray}  暗色：${missingDark.length} / ${UNDEFINED_VARS.length} 个在 body 与 html 上都读不到值${C.reset}`);
    console.log(`${C.gray}  清单：${missingDark.join(' ')}${C.reset}`);
    assert(missingDark.length === 0,
      `不得存在"被引用但真机上读不到值"的 CSS 变量（实测 ${missingDark.length} 个：${missingDark.slice(0, 6).join(' ')}${missingDark.length > 6 ? ' …' : ''}）`);

    console.log(`\n${C.bold}【2】A-1 Canvas 取色的真实落点${C.reset}`);
    const cvD = dark.effects.canvas, cvL = light.effects.canvas;
    console.log(`${C.gray}  暗色 strokeStyle 默认=${cvD.defaultStroke} → 赋网格色后=${cvD.afterGrid} → 赋曲线色后=${cvD.afterLine} → 赋驾驶舱色后=${cvD.afterDash}${C.reset}`);
    console.log(`${C.gray}  旧写法（读已消除的 --border-color）落点=${cvD.afterGridLegacy}，表达式拿到「${cvD.gridColorExpr}」——留作反面对照${C.reset}`);
    console.log(`${C.gray}  现行写法 themeColor('--border') 拿到「${cvD.gridViaEntry}」${C.reset}`);
    console.log(`${C.gray}  浅色主题下 --text-primary：旧写法读 html=「${cvL.textColorLegacyFromHtml}」 读 body=「${cvL.textColorFromBody}」 经 themeColor()=「${cvL.textColorViaThemeColor}」${C.reset}`);
    assert(!isPureBlack(cvD.afterLine), `数据浏览曲线色不得落回默认黑（实测赋值后 strokeStyle=${cvD.afterLine}）`);
    assert(!isPureBlack(cvD.afterGrid), `网格色不得落回默认黑（实测赋值后 strokeStyle=${cvD.afterGrid}）`);
    assert(isPureBlack(cvD.afterGridLegacy),
      `反面对照必须仍然成立：读已消除的 --border-color 应当落回默认黑，否则说明这个变量又被谁复活了（实测 ${cvD.afterGridLegacy}）`);
    assert(!isPureBlack(cvD.afterDash), `驾驶舱迷你折线色不得落回默认黑（实测赋值后 strokeStyle=${cvD.afterDash}）`);
    assert(cvL.textColorViaThemeColor === cvL.textColorFromBody,
      `Canvas 取色唯一入口 themeColor() 必须读承载主题的 body（浅色主题下它给「${cvL.textColorViaThemeColor}」，body 实际是「${cvL.textColorFromBody}」；旧写法读 html 给的是「${cvL.textColorLegacyFromHtml}」）`);
    assert(cvL.themeColorThrowsOnUnknownToken,
      'themeColor() 遇到未定义令牌必须抛异常而不是静默回退（否则 Canvas 又会拿到不可用的值却不报错）');

    console.log(`\n${C.bold}【3】A-2 无兜底 var() 的真实后果${C.reset}`);
    const nfD = dark.effects.noFallback;
    console.log(`${C.gray}  柱状图柱子 background=${nfD.barBackground}（对照 --accent=${nfD.barBackgroundControl}）${C.reset}`);
    console.log(`${C.gray}  关键 KPI color=${nfD.kpiColor}（对照 --accent=${nfD.kpiColorControl}；继承基准=${nfD.inheritedColor}）${C.reset}`);
    console.log(`${C.gray}  放大中心表头 background=${nfD.theadBackground}；ML 结果面板左边框=${nfD.mlPanelBorder}${C.reset}`);
    assert(!isTransparent(nfD.barBackground), `审计中心柱状图柱子必须有背景色（实测 ${nfD.barBackground}）`);
    assert(nfD.kpiColor !== nfD.inheritedColor, `关键 KPI 数字必须拿到主色而不是退回继承色（实测 ${nfD.kpiColor}，继承基准 ${nfD.inheritedColor}）`);
    assert(!isTransparent(nfD.theadBackground), `放大中心表头必须有底色（实测 ${nfD.theadBackground}）`);

    console.log(`\n${C.bold}【4】A-3 带兜底 var() 是否跟随主题${C.reset}`);
    const wfD = dark.effects.withFallback, wfL = light.effects.withFallback;
    console.log(`${C.gray}  工艺图谱次要文字：暗色=${wfD.graphSecondaryText} 浅色=${wfL.graphSecondaryText}${C.reset}`);
    console.log(`${C.gray}  对照（已定义令牌）：暗色=${wfD.graphSecondaryControl} 浅色=${wfL.graphSecondaryControl}${C.reset}`);
    assert(wfD.graphSecondaryControl !== wfL.graphSecondaryControl, '探针自检：对照令牌确实随主题变色');
    assert(wfD.graphSecondaryText !== wfL.graphSecondaryText,
      `带兜底的 var(--color-text-secondary,#94A1B5) 必须随主题变色（实测暗色 ${wfD.graphSecondaryText} / 浅色 ${wfL.graphSecondaryText}；两者相同即说明永远走写死兜底）`);

    console.log(`\n${C.bold}【5】裸 .gw-tag（手记②）${C.reset}`);
    const tgD = dark.effects.bareTag, tgL = light.effects.bareTag;
    console.log(`${C.gray}  暗色：color=${tgD.color} background=${tgD.background} font-size=${tgD.fontSize}（继承基准 ${tgD.inheritedColor}；相邻文字 ${tgD.neighbourFontSize}）${C.reset}`);
    console.log(`${C.gray}  浅色：color=${tgL.color} background=${tgL.background}${C.reset}`);
    console.log(`${C.gray}  对照 .tag-success：color=${tgD.variantColor} background=${tgD.variantBackground}${C.reset}`);
    assert(tgD.color !== tgD.inheritedColor, `裸 .gw-tag 必须有自己的文字色而不是纯继承（实测 ${tgD.color}，继承基准 ${tgD.inheritedColor}）`);
    assert(!isTransparent(tgD.background), `裸 .gw-tag 必须有背景，否则不成其为标签（实测 ${tgD.background}）`);
    assert(tgD.fontSize === tgD.neighbourFontSize,
      `裸 .gw-tag 字号必须与相邻正文同档并跟随全局字号（实测标签 ${tgD.fontSize} vs 相邻 ${tgD.neighbourFontSize}）`);

    console.log(`\n${C.bold}【6】表格对齐（手记④）${C.reset}`);
    const alD = dark.effects.align;
    const norm = (v) => ({ start: 'left', end: 'right' })[v] || v;   // 逻辑值归一到物理值（LTR）
    console.log(`${C.gray}  .mono 裸类 text-align=${alD.monoRuleHasTextAlign}（归一后 ${norm(alD.monoRuleHasTextAlign)}）${C.reset}`);
    console.log(`${C.gray}  标识符列：th=${alD.thTag} td.mono=${alD.tdTag}；数值列：th=${alD.thNum} td.mono=${alD.tdNum}${C.reset}`);
    assert(norm(alD.monoRuleHasTextAlign) !== 'right', `.mono 不得强制右对齐（它表示等宽字体，不表示数值列；实测 text-align=${alD.monoRuleHasTextAlign}）`);
    assert(norm(alD.thTag) === norm(alD.tdTag), `标识符列表头与内容对齐必须一致（实测 th=${alD.thTag} / td=${alD.tdTag}）`);
    assert(norm(alD.thNum) === norm(alD.tdNum), `数值列表头与内容对齐必须一致（实测 th=${alD.thNum} / td=${alD.tdNum}）`);

    console.log(`\n${C.bold}【7】三层披露六格（手记⑤-2）${C.reset}`);
    const dcD = dark.effects.disclosure;
    if (!dcD) {
      bad('三层披露六格未取到样本（window.ThreeTierDisclosure 不可用）');
    } else {
      console.log(`${C.gray}  格数=${dcD.cellCount} offsetTop=${JSON.stringify(dcD.offsets)} marginTop=${JSON.stringify(dcD.marginTops)}${C.reset}`);
      assert(dcD.cellCount === 6, `六格证据卡必须恰好 6 格（实测 ${dcD.cellCount}）`);
      const uniqOffsets = Array.from(new Set(dcD.offsets));
      assert(uniqOffsets.length === 1,
        `六格必须在同一条水平线上（实测 offsetTop=${JSON.stringify(dcD.offsets)}、marginTop=${JSON.stringify(dcD.marginTops)}；出现 12px 即为 .data-panel+.data-panel 的相邻兄弟 margin 命中横排）`);
    }

    console.log(`\n${C.bold}【8】取证过程本身的健康度${C.reset}`);
    assert(pageErrors.length === 0, `取证期间渲染进程不得有未捕获异常（实测 ${pageErrors.length} 条${pageErrors[0] ? '：' + pageErrors[0].slice(0, 160) : ''}）`);

    // ── 证据落盘 ──
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    const evidence = {
      gate: 'TC67-A1-TOKEN-EVIDENCE',
      capturedAt: new Date().toISOString(),
      electron: process.versions.electron || null,
      isolatedUserData: userData,
      elapsedMs: Date.now() - startedAt,
      themes: { dark, light },
      pageErrors,
      summary: {
        undefinedOnRealMachine: missingDark,
        checks,
        failures: failures.length,
      },
    };
    const file = path.join(EVIDENCE_DIR, 'A1-令牌真机取证.json');
    fs.writeFileSync(file, JSON.stringify(evidence, null, 2), 'utf-8');
    console.log(`\n${C.gray}证据已落盘：${path.relative(ROOT, file)}${C.reset}`);
  } catch (e) {
    bad(`取证流程异常：${(e && e.stack) || e}`);
  } finally {
    if (app) { try { await app.close(); } catch (e) { /* 关不掉不改变结论 */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* 临时目录清理失败不改变结论 */ }
  }

  console.log('\n' + '='.repeat(72));
  if (failures.length) {
    console.log(`${C.red}${C.bold}TC67-A1-TOKEN-EVIDENCE 失败：${failures.length} / ${checks} 项${C.reset}`);
    failures.forEach((f, i) => console.log(`  ${C.red}${i + 1}. ${f}${C.reset}`));
    process.exit(1);
  }
  console.log(`${C.green}${C.bold}TC67-A1-TOKEN-EVIDENCE 通过：${checks}/${checks}${C.reset}`);
  process.exit(0);
})();
