'use strict';
/**
 * H5 自动化 UI 冒烟脚本（核心能力提升方案 · 增补篇）
 *
 * 运行：npm run test:ui
 *
 * 流程：临时 userData 隔离库启动（GZT_SMOKE_USERDATA）→ 初始化管理员 → 登录
 *   → 中文遍历全部导航页 + 执行 smoke-actions 注册的 Modal/抽屉动作
 *   → 切英文整套重跑
 *   → 全程监听 pageerror（渲染进程未捕获异常）——这是 t 遮蔽 /
 *     "xxx is not a function" 类崩溃的唯一自动捕获通道，tsc 抓不到。
 *
 * 失败语义：
 *   - pageerror             → 失败（红）
 *   - 注册动作的选择器缺失   → 失败（注册表过期，按纪律必须同步维护）
 *   - console.error         → 警告（黄，不阻断——离线 ML 等环境性错误属预期）
 * 任何失败均截图到 test/smoke-artifacts/。
 *
 * 环境约定（主进程侧支持，见 index.ts / bootstrap.ts）：
 *   GZT_SMOKE_USERDATA  → 重定向 userData（隔离 DB + 隔离单实例锁文件）
 *   GZT_SMOKE=1         → 跳过 ML 服务启动（防抢 8765 端口/误杀生产 ML 进程）
 */

const { _electron } = require('playwright');
const os = require('os');
const path = require('path');
const fs = require('fs');
const ACTIONS = require('./smoke-actions');

const ROOT = path.join(__dirname, '..');
const ARTIFACTS = path.join(__dirname, 'smoke-artifacts');
const ADMIN = { displayName: '冒烟管理员', username: 'smokeadmin', password: 'Smoke@12345' };

const C = { reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m', cyan: '\x1b[36m', gray: '\x1b[90m' };

let failures = [];   // {where, kind, message}
let warnings = [];   // {where, message}
let currentLabel = 'startup';
let shotIdx = 0;

function logOk(msg) { console.log(`  ${C.green}✓${C.reset} ${C.gray}${msg}${C.reset}`); }
function logFail(msg) { console.log(`  ${C.red}✗ ${msg}${C.reset}`); }
function logWarn(msg) { console.log(`  ${C.yellow}⚠ ${msg}${C.reset}`); }

async function screenshot(win, tag) {
  try {
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    const file = path.join(ARTIFACTS, `${String(++shotIdx).padStart(2, '0')}-${tag.replace(/[^\w-]/g, '_')}.png`);
    await win.screenshot({ path: file });
    return file;
  } catch (e) { return null; }
}

async function fail(win, kind, message) {
  failures.push({ where: currentLabel, kind, message });
  const shot = await screenshot(win, `${currentLabel}-${kind}`);
  logFail(`[${currentLabel}] ${kind}: ${String(message).slice(0, 200)}${shot ? `  → ${path.basename(shot)}` : ''}`);
}

/** 关闭全局 Modal + 兜底移除任何残留的原生 dialog（防 top-layer 卡死后续点击） */
async function forceCloseModals(win) {
  await win.evaluate(() => {
    try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ }
    setTimeout(() => {
      document.querySelectorAll('dialog[open]').forEach((d) => {
        try { d.close(); } catch (e) { /* ignore */ }
        if (d.parentNode) d.parentNode.removeChild(d);
      });
    }, 250);
  });
  await win.waitForTimeout(450);
}

/** 执行 smoke-actions 注册表里的一个动作 */
async function runAction(win, pageId, action) {
  for (const op of action.steps) {
    if (op.click) {
      const el = win.locator(op.click).first();
      try {
        await el.waitFor({ state: 'visible', timeout: 4000 });
      } catch (e) {
        await fail(win, 'action-selector-missing', `${action.desc} → 选择器 "${op.click}" 未找到（smoke-actions 注册表过期？按纪律须同步维护）`);
        return;
      }
      await el.click({ timeout: 4000 }).catch(async (e) => fail(win, 'action-click', `${action.desc} → ${e.message}`));
    } else if (op.clickIf) {
      const el = win.locator(op.clickIf).first();
      if (await el.count() > 0 && await el.isVisible().catch(() => false)) {
        await el.click({ timeout: 4000 }).catch(() => { /* 条件动作失败不计 */ });
      }
    } else if (op.fill) {
      await win.fill(op.fill[0], op.fill[1], { timeout: 4000 }).catch(async (e) => fail(win, 'action-fill', `${action.desc} → ${e.message}`));
    } else if (op.wait) {
      await win.waitForTimeout(op.wait);
    } else if (op.closeModal) {
      await forceCloseModals(win);
    }
  }
}

/** 处理管理员页面门卫弹窗（系统设置/许可证） */
async function handleAdminGate(win) {
  const pwdInput = win.locator('#adminAuthPwd');
  try {
    await pwdInput.waitFor({ state: 'visible', timeout: 2500 });
  } catch (e) {
    return false; // 没弹门卫（已解锁或非管理员页）
  }
  await pwdInput.fill(ADMIN.password);
  await win.click('[onclick*="_adminAuthSubmit"]');
  await win.waitForTimeout(700);
  return true;
}

/** V5.1 发布级路径：G2 快速核算入口与 H3 许可证页/受限页守卫。 */
async function runV51ReleaseChecks(win) {
  // 登录后的欢迎/引导弹窗可能仍在 top-layer，先沿用常规 sweep 的清场语义。
  await forceCloseModals(win);
  currentLabel = 'v5.1/economics';
  await win.click('.nav-item[data-page="page-economics-center"]');
  await win.waitForTimeout(900);
  const econReady = await win.evaluate(() =>
    typeof window._econShowQuickSetup === 'function' &&
    typeof window._econSubmitQuickSetup === 'function'
  );
  if (!econReady) await fail(win, 'g2-quick-setup-unavailable', '经济中心未暴露快速核算主路径');
  else logOk('V5.1 G2 快速核算主路径已加载');

  currentLabel = 'v5.1/license';
  await win.evaluate(() => window.switchPage('page-license-center'));
  await handleAdminGate(win);
  await win.waitForTimeout(900);
  const licenseReady = await win.evaluate(() =>
    Boolean(document.getElementById('licenseJsonInput')) && typeof window._refreshLicenseStatus === 'function'
  );
  if (!licenseReady) await fail(win, 'h3-license-refresh-unavailable', '许可证页或授权刷新入口未加载');
  else logOk('V5.1 H3 许可证刷新主路径已加载');

  currentLabel = 'v5.1/guarded-route';
  await win.evaluate(() => window.switchPage('page-scaleup-center'));
  await win.waitForTimeout(700);
  const routeRendered = await win.evaluate(() => {
    const active = document.querySelector('.page.active, .page-content, #pageContent');
    return Boolean(active && active.textContent && active.textContent.trim().length > 0);
  });
  if (!routeRendered) await fail(win, 'h3-guarded-route-blank', '直达放大中心后页面为空白');
  else logOk('V5.1 H3 直达受限页不白屏');
  await forceCloseModals(win);
}

/** V5.2 C3：授权三态真实 DOM 冒烟（菜单显隐 + 直达页守卫 + 升级恢复）。 */
async function runV52AuthorizationChecks(win) {
  await forceCloseModals(win);

  currentLabel = 'v5.2/c3-standard-guard';
  const standard = await win.evaluate(() => {
    window.__licenseStatus = { valid: true, in_grace_period: false, tier: 'standard', features: [] };
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
    if (typeof applyFeatureVisibility === 'function') applyFeatureVisibility();
    const scaleNav = document.querySelector('.nav-item[data-page="page-scaleup-center"]');
    const doeNav = document.querySelector('.nav-item[data-page="page-doe-center"]');
    const before = document.querySelector('.page.active')?.id || '';
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    const after = document.querySelector('.page.active')?.id || '';
    const body = document.body ? document.body.textContent || '' : '';
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      doeDisplay: doeNav ? getComputedStyle(doeNav).display : 'missing',
      before,
      after,
      blockedText: body.indexOf('功能未授权') >= 0 || body.indexOf('需要相应版本的许可证') >= 0,
    };
  });
  if (standard.scaleDisplay !== 'none') await fail(win, 'c3-standard-scaleup-menu-visible', '标准版不应显示 scaleup 菜单');
  if (standard.doeDisplay !== 'none') await fail(win, 'c3-standard-doe-menu-visible', '标准版不应显示 DOE 菜单');
  if (standard.after !== standard.before || !standard.blockedText) {
    await fail(win, 'c3-standard-direct-route-not-blocked', '标准版直达 scaleup 应停留原页并显示功能未授权提示');
  } else {
    logOk('V5.2 C3 标准版隐藏旗舰菜单并阻断直达页');
  }
  await forceCloseModals(win);

  currentLabel = 'v5.2/c3-flagship-restore';
  const flagship = await win.evaluate(() => {
    window.__licenseStatus = { valid: true, in_grace_period: false, tier: 'flagship', features: ['econ.advanced', 'scaleup', 'doe'] };
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
    if (typeof applyFeatureVisibility === 'function') applyFeatureVisibility();
    const scaleNav = document.querySelector('.nav-item[data-page="page-scaleup-center"]');
    const doeNav = document.querySelector('.nav-item[data-page="page-doe-center"]');
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      doeDisplay: doeNav ? getComputedStyle(doeNav).display : 'missing',
      active: document.querySelector('.page.active')?.id || '',
    };
  });
  if (flagship.scaleDisplay === 'none') await fail(win, 'c3-flagship-scaleup-menu-hidden', '旗舰版应恢复 scaleup 菜单');
  if (flagship.doeDisplay === 'none') await fail(win, 'c3-flagship-doe-menu-hidden', '旗舰版应恢复 DOE 菜单');
  if (flagship.active !== 'page-scaleup-center') await fail(win, 'c3-flagship-direct-route-blocked', '旗舰版直达 scaleup 应放行');
  if (flagship.scaleDisplay !== 'none' && flagship.doeDisplay !== 'none' && flagship.active === 'page-scaleup-center') {
    logOk('V5.2 C3 旗舰版恢复菜单并允许直达页');
  }
  await forceCloseModals(win);

  // 恢复演示态，避免污染后续中英文全页面遍历。
  await win.evaluate(() => {
    window.__licenseStatus = null;
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
    if (typeof applyFeatureVisibility === 'function') applyFeatureVisibility();
    if (typeof switchPage === 'function') switchPage('page-dashboard');
  });
  await win.waitForTimeout(700);
}

/** V5.2 S2（Sonnet 半边）：无证演示态 / 企业态真实 DOM 走查。
 *  C3 已覆盖标准↔旗舰两态；S2 增量为无证(演示态) / 企业 两态菜单显隐 + 直达阻断。
 */
async function runV52S2DomChecks(win) {
  await forceCloseModals(win);

  // ── 无证演示态（__licenseStatus=null）：全显 + 直达放行 ──
  currentLabel = 'v5.2/s2-demo';
  const demo = await win.evaluate(() => {
    window.__licenseStatus = null;
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
    if (typeof applyFeatureVisibility === 'function') applyFeatureVisibility();
    const scaleNav = document.querySelector('.nav-item[data-page="page-scaleup-center"]');
    const doeNav   = document.querySelector('.nav-item[data-page="page-doe-center"]');
    const prevPage = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    const afterPage = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      doeDisplay:   doeNav   ? getComputedStyle(doeNav).display   : 'missing',
      prevPage,
      afterPage,
    };
  });
  if (demo.scaleDisplay === 'none') {
    await fail(win, 's2-demo-show-scaleup', '演示态（无证）应显示 scaleup 菜单（全显合约）');
  }
  if (demo.doeDisplay === 'none') {
    await fail(win, 's2-demo-show-doe', '演示态（无证）应显示 DOE 菜单（全显合约）');
  }
  if (demo.afterPage !== 'page-scaleup-center') {
    await fail(win, 's2-demo-route-blocked', '演示态直达 scaleup 应放行（无证=全权）');
  }
  if (demo.scaleDisplay !== 'none' && demo.doeDisplay !== 'none' && demo.afterPage === 'page-scaleup-center') {
    logOk('V5.2 S2 演示态全显且直达放行');
  }
  await forceCloseModals(win);

  // ── 企业态：scaleup/doe 隐藏 + 直达阻断 ──
  currentLabel = 'v5.2/s2-enterprise';
  const enterprise = await win.evaluate(() => {
    window.__licenseStatus = { valid: true, in_grace_period: false, tier: 'enterprise', features: ['econ.advanced'] };
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
    if (typeof applyFeatureVisibility === 'function') applyFeatureVisibility();
    const scaleNav = document.querySelector('.nav-item[data-page="page-scaleup-center"]');
    const doeNav   = document.querySelector('.nav-item[data-page="page-doe-center"]');
    const before = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    const after = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    var body = document.body ? document.body.textContent || '' : '';
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      doeDisplay:   doeNav   ? getComputedStyle(doeNav).display   : 'missing',
      before,
      after,
      blockedText: body.indexOf('功能未授权') >= 0 || body.indexOf('需要相应版本的许可证') >= 0,
    };
  });
  if (enterprise.scaleDisplay !== 'none') {
    await fail(win, 's2-enterprise-scaleup-visible', '企业版不应显示 scaleup 菜单');
  }
  if (enterprise.doeDisplay !== 'none') {
    await fail(win, 's2-enterprise-doe-visible', '企业版不应显示 DOE 菜单');
  }
  if (enterprise.after !== enterprise.before || !enterprise.blockedText) {
    await fail(win, 's2-enterprise-direct-route-not-blocked', '企业版直达 scaleup 应停留原页并显示功能未授权');
  } else {
    logOk('V5.2 S2 企业版隐藏旗舰菜单并阻断直达页');
  }
  await forceCloseModals(win);

  // 恢复演示态，避免污染后续遍历
  await win.evaluate(() => {
    window.__licenseStatus = null;
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
    if (typeof applyFeatureVisibility === 'function') applyFeatureVisibility();
    if (typeof switchPage === 'function') switchPage('page-dashboard');
  });
  await win.waitForTimeout(500);
}

/** 遍历全部导航页 + 执行注册动作 */
async function sweep(win, lang) {
  const pageIds = await win.evaluate(() =>
    Array.from(document.querySelectorAll('.nav-item[data-page]'))
      .filter((n) => getComputedStyle(n).display !== 'none' && getComputedStyle(n).visibility !== 'hidden')
      .map((n) => n.getAttribute('data-page'))
  );
  console.log(`${C.bold}${C.cyan}── ${lang.toUpperCase()} 语言遍历（${pageIds.length} 页）──${C.reset}`);

  for (const pageId of pageIds) {
    currentLabel = `${lang}/${pageId}`;
    const before = failures.length;
    await win.click(`.nav-item[data-page="${pageId}"]`);
    await handleAdminGate(win);          // 系统设置等管理员页门卫
    await win.waitForTimeout(900);       // 页面渲染 settle（含异步数据加载）

    // 执行该页注册的动作
    const actions = ACTIONS[pageId] || [];
    for (const action of actions) {
      await runAction(win, pageId, action);
    }
    await forceCloseModals(win);          // 离页前清场，防残留弹窗污染下一页

    if (failures.length === before) logOk(`${pageId}${actions.length ? `（${actions.length} 个动作）` : ''}`);
  }
}

async function main() {
  const t0 = Date.now();
  const userData = path.join(os.tmpdir(), 'gzt_smoke_' + Date.now());
  fs.mkdirSync(userData, { recursive: true });
  fs.rmSync(ARTIFACTS, { recursive: true, force: true });

  console.log(`${C.bold}${C.cyan}╔════════════════════════════════════════╗`);
  console.log(`║      工智策 UI 冒烟（H5）              ║`);
  console.log(`╚════════════════════════════════════════╝${C.reset}`);
  console.log(`${C.gray}隔离 userData: ${userData}${C.reset}\n`);

  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['.'],
    cwd: ROOT,
    env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
  });

  const win = await app.firstWindow();

  // 渲染进程未捕获异常 = 必失败（t 遮蔽类崩溃的捕获通道）
  win.on('pageerror', (err) => {
    failures.push({ where: currentLabel, kind: 'pageerror', message: String((err && err.stack) || err) });
    logFail(`[${currentLabel}] pageerror: ${String(err).slice(0, 200)}`);
    screenshot(win, `${currentLabel}-pageerror`);
  });
  // console.error = 警告（离线 ML 等环境性错误属预期，不阻断）
  win.on('console', (msg) => {
    if (msg.type() === 'error') warnings.push({ where: currentLabel, message: msg.text().slice(0, 200) });
  });
  // 原生 confirm/alert 自动取消（冒烟不做破坏性确认）
  win.on('dialog', (d) => { d.dismiss().catch(() => {}); });

  // ── 首次初始化管理员 ──
  currentLabel = 'init-admin';
  await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
  await win.fill('#initDisplayName', ADMIN.displayName);
  await win.fill('#initUsername', ADMIN.username);
  await win.fill('#initPassword', ADMIN.password);
  await win.fill('#initPasswordConfirm', ADMIN.password);
  await win.click('#authSubmitBtn');
  logOk('初始化管理员并登录');

  // 等待 auth 遮罩 + 启动动画全部退场
  currentLabel = 'post-login';
  await win.waitForFunction(() => {
    const a = document.getElementById('authOverlay');
    const s = document.getElementById('startupOverlay');
    const hidden = (el) => !el || getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden' || el.style.display === 'none';
    return hidden(a) && hidden(s);
  }, { timeout: 40000 });
  await win.waitForTimeout(800);
  logOk('启动动画退场，进入主界面');

  await runV51ReleaseChecks(win);
  await runV52AuthorizationChecks(win);
  await runV52S2DomChecks(win);

  // ── 中文遍历 ──
  await sweep(win, 'zh');

  // ── 切英文整套重跑 ──
  currentLabel = 'switch-lang';
  await win.evaluate(() => (typeof setLang === 'function' ? setLang('en') : null));
  await win.waitForTimeout(800);
  logOk('已切换英文');
  await sweep(win, 'en');

  await app.close().catch(() => {});
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* 残留临时目录无害 */ }

  // ── 汇总 ──
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n${C.bold}${C.cyan}══ 冒烟结果 ══${C.reset}`);
  console.log(`  耗时 ${secs}s | ${C.red}失败 ${failures.length}${C.reset} | ${C.yellow}警告 ${warnings.length}${C.reset}`);
  if (warnings.length) {
    const byWhere = {};
    warnings.forEach((w) => { byWhere[w.where] = (byWhere[w.where] || 0) + 1; });
    Object.entries(byWhere).forEach(([k, n]) => logWarn(`${k}: ${n} 条 console.error（环境性，详情自行复跑观察）`));
  }
  if (failures.length) {
    console.log(`\n${C.red}${C.bold}失败明细：${C.reset}`);
    failures.forEach((f, i) => console.log(`  ${C.red}${i + 1}. [${f.where}] ${f.kind}${C.reset}\n     ${C.yellow}${f.message.slice(0, 300)}${C.reset}`));
    console.log(`${C.gray}截图见 ${ARTIFACTS}${C.reset}`);
  }
  process.exit(failures.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(`${C.red}冒烟脚本自身异常:${C.reset}`, err);
  process.exit(2);
});
