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
const { fillInitFormAndSubmit } = require('./helpers/ui-first-login');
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
let cleanupOnFailure = async () => {};

function logOk(msg) { console.log(`  ${C.green}✓${C.reset} ${C.gray}${msg}${C.reset}`); }
function logFail(msg) { console.log(`  ${C.red}✗ ${msg}${C.reset}`); }
function logWarn(msg) { console.log(`  ${C.yellow}⚠ ${msg}${C.reset}`); }

function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${timeoutMs}ms）`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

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

/** 关闭全局 Modal + 抽屉 + 兜底移除任何残留的原生 dialog（防 top-layer 卡死后续点击）
 * 2026-07-19：新增 closeDrawer() 兜底——抽屉（#drawerOverlay/#mainDrawer，showDrawer/closeDrawer
 * 体系，如专家经验中心创建向导）与全局 Modal 是两套独立机制，只清 Modal 留下抽屉遮罩会导致
 * 后续所有点击被全屏 overlay 拦截、级联炸穿整套遍历（本文件曾因此真实发生过）。
 */
async function forceCloseModals(win) {
  await win.evaluate(() => {
    try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ }
    try { if (typeof closeDrawer === 'function') closeDrawer(); } catch (e) { /* ignore */ }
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
    } else if (op.select) {
      // { select: ['css选择器', '值'] } —— <select> 下拉选值并派发 change（找不到/选不中 = 失败）
      const el = win.locator(op.select[0]).first();
      try {
        await el.waitFor({ state: 'visible', timeout: 4000 });
      } catch (e) {
        await fail(win, 'action-selector-missing', `${action.desc} → 选择器 "${op.select[0]}" 未找到（smoke-actions 注册表过期？按纪律须同步维护）`);
        return;
      }
      await el.selectOption(op.select[1], { timeout: 4000 }).catch(async (e) => fail(win, 'action-select', `${action.desc} → ${e.message}`));
    } else if (op.expectVisible) {
      try {
        await win.locator(op.expectVisible).first().waitFor({ state: 'visible', timeout: 4000 });
      } catch (e) {
        await fail(win, 'action-effect-missing', action.desc + ' → 点击后未显示 ' + op.expectVisible);
        return;
      }
    } else if (op.expectGone) {
      // { expectGone: 'css选择器' } —— 断言元素**已从 DOM 消失**（超时仍在 = 失败）。
      //
      // ⚠ 这能抓「按钮点得到但点了没反应」的 op。click/select 只验证元素存在且可点，
      // 不验证处理器是否真的跑了——P1-4 事件委托迁移后的抽屉死按钮 bug（showDrawer 无差别
      // stopPropagation 截断 gwAction 的 document 委托，「创建专家经验」向导与提示词
      // 「新建版本/版本对比」抽屉全部点不动）正是因此长期未被冒烟发现：内联=0、action
      // 全注册、按钮可见可点，静态门禁与冒烟俱绿。**凡是"点了应该关闭/消失"的交互，
      // 都应该配一条 expectGone，否则等于只测了按钮画得出来。**
      const el = win.locator(op.expectGone).first();
      try {
        await el.waitFor({ state: 'detached', timeout: 4000 });
      } catch (e) {
        await fail(win, 'action-effect-missing',
          `${action.desc} → 点击后 "${op.expectGone}" 仍在 DOM 中（按钮可点但处理器未生效——事件委托被截断？）`);
        return;
      }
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
  await win.click('[data-action="app.adminAuthSubmit"]');
  await win.waitForTimeout(700);
  return true;
}

/**
 * P1-4 事件委托基建：真实浏览器内的派发校验。
 *
 * 静态契约（test/v57-p14-action-delegation.js）只能证明「渲染的 action 都有注册」，
 * 证明不了「点下去 handler 真的被调用、参数真的还原」。委托层是全渲染层迁移的地基，
 * 地基必须在真 Chromium 里点一次。attention-center 不在侧栏、常规 sweep 扫不到，
 * 故此处用注入节点直接验基建本身。
 */
async function runP14DelegationChecks(win) {
  currentLabel = 'p14/delegation';
  await forceCloseModals(win);

  const ready = await win.evaluate(() =>
    typeof window.gwAction === 'function' && typeof window.gwRegisterActions === 'function'
  );
  if (!ready) { await fail(win, 'p14-infra-missing', 'gwAction/gwRegisterActions 未暴露到 window'); return; }

  // 注册一个只用于冒烟的 action，渲染 → 真实点击 → 断言参数还原。
  const result = await win.evaluate(() => {
    return new Promise((resolve) => {
      try {
        window.__p14Got = null;
        window.gwRegisterActions({
          '__smoke.probe': function (id, name, el, ev) {
            window.__p14Got = { id: id, name: name, hasEl: !!el, hasEv: !!ev, idType: typeof id };
          },
        });
        var host = document.createElement('div');
        // 特意用含引号/尖括号的脏值，验证属性转义与 JSON 还原不被击穿
        host.innerHTML = '<button id="__p14Btn" ' + window.gwAction('__smoke.probe', 42, 'a"b<c\'d&e') + '>probe</button>';
        document.body.appendChild(host);
        var btn = document.getElementById('__p14Btn');
        var attr = btn.getAttribute('data-action');
        btn.click();

        // 非 click 事件走「惰性安装」分支：渲染期才装监听，这里验它真的装上了。
        window.__p14Changed = null;
        window.gwRegisterActions({
          '__smoke.probeChange': function (tag, el) { window.__p14Changed = { tag: tag, checked: el.checked }; },
        });
        var host2 = document.createElement('div');
        host2.innerHTML = '<input type="checkbox" id="__p14Chk" ' + window.gwAction.on('change', '__smoke.probeChange', 'muted') + '>';
        document.body.appendChild(host2);
        var chk = document.getElementById('__p14Chk');
        chk.checked = true;
        chk.dispatchEvent(new Event('change', { bubbles: true }));

        setTimeout(function () {
          var got = window.__p14Got;
          var changed = window.__p14Changed;
          host.remove(); host2.remove();
          resolve({ attr: attr, got: got, changed: changed });
        }, 50);
      } catch (e) { resolve({ error: String(e && e.message || e) }); }
    });
  });

  if (result.error) { await fail(win, 'p14-probe-threw', '委托探针异常：' + result.error); return; }
  if (result.attr !== '__smoke.probe') { await fail(win, 'p14-attr-wrong', 'data-action 属性未正确渲染：' + result.attr); return; }
  if (!result.got) { await fail(win, 'p14-not-dispatched', '真实点击未触发委托 handler（基建在真实浏览器中不工作）'); return; }
  if (result.got.id !== 42 || result.got.idType !== 'number') {
    await fail(win, 'p14-arg-type', '数字参数未保真：' + JSON.stringify(result.got)); return;
  }
  if (result.got.name !== 'a"b<c\'d&e') {
    await fail(win, 'p14-arg-escape', '含引号/尖括号的参数未原样还原：' + JSON.stringify(result.got)); return;
  }
  if (!result.got.hasEl || !result.got.hasEv) { await fail(win, 'p14-el-ev', 'handler 未收到 (element, event) 尾参'); return; }
  if (!result.changed || result.changed.tag !== 'muted' || result.changed.checked !== true) {
    await fail(win, 'p14-lazy-listener', 'change 事件未派发：非 click 类型的惰性监听安装失效 — ' + JSON.stringify(result.changed)); return;
  }
  logOk('P1-4 事件委托：真实点击派发 + 参数保真（数字/脏字符串）+ (el,ev) 尾参 + change 惰性监听');

  // page-settings 迁移量最大（66 处，含沙箱/清库等高危项），但**不在侧栏、常规 sweep 扫不到**，
  // 其 smoke-actions 注册项又是 clickIf（失配静默跳过）——等于零点击覆盖。此处实点左树切换验证。
  currentLabel = 'p14/settings-tab';
  await win.evaluate(() => window.switchPage('page-settings'));
  await handleAdminGate(win);
  await win.waitForTimeout(900);
  const tabSel = '[data-action="settings.switchTab"][data-action-args=\'["security"]\']';
  const hasTab = await win.evaluate((sel) => !!document.querySelector(sel), tabSel);
  if (!hasTab) {
    // 左树项存在但选择器不匹配 = 迁移后 action 名/参数与此处不一致，属真实回归
    const names = await win.evaluate(() =>
      Array.from(document.querySelectorAll('[data-action^="settings.switchTab"]'))
        .map((n) => n.getAttribute('data-action-args')).slice(0, 8));
    await fail(win, 'p14-settings-tab-missing', '设置页左树未渲染 settings.switchTab（现有参数：' + JSON.stringify(names) + '）');
  } else {
    await win.click(tabSel, { timeout: 5000 });
    await win.waitForTimeout(600);
    const switched = await win.evaluate(() => window.currentSettingsTab);
    if (switched !== 'security') await fail(win, 'p14-settings-tab-noop', '点击设置左树未切换 tab（currentSettingsTab=' + switched + '）');
    else logOk('P1-4 设置页左树：data-action 带参选择器实点生效（→ security）');
  }
  await win.evaluate(() => window.switchPage('page-dashboard'));
  await win.waitForTimeout(400);
}

/** V5.1 发布级路径：G2 快速核算入口与 H3 许可证页/受限页守卫。 */
async function runV51ReleaseChecks(win) {
  // 登录后的欢迎/引导弹窗可能仍在 top-layer，先沿用常规 sweep 的清场语义。
  await forceCloseModals(win);
  currentLabel = 'v5.1/economics';
  // V6.5 E1：经济模块整体下线（默认关）时，侧栏入口按设计就不该存在——这里顺带把
  // 「看不见」变成真实浏览器里的收据，而不是只有静态断言。打开态（保鲜链）走原路径。
  const economicsOnline = await win.evaluate(() =>
    !!(window.api && window.api.moduleFlags && window.api.moduleFlags.economics));
  if (!economicsOnline) {
    const econNavVisible = await win.locator('.nav-item[data-page="page-economics-center"]').first()
      .isVisible().catch(() => false);
    if (econNavVisible) await fail(win, 'econ-nav-still-visible', '经济模块已下线，侧栏仍能看到经济推演入口');
    else logOk('V6.5 E1 经济下线态：侧栏无经济入口（真实渲染层核验）');
  } else {
    await win.click('.nav-item[data-page="page-economics-center"]');
    await win.waitForTimeout(900);
    const econReady = await win.evaluate(() =>
      typeof window._econShowQuickSetup === 'function' &&
      typeof window._econSubmitQuickSetup === 'function'
    );
    if (!econReady) await fail(win, 'g2-quick-setup-unavailable', '经济中心未暴露快速核算主路径');
    else logOk('V5.1 G2 快速核算主路径已加载');
  }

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
    const before = document.querySelector('.page.active')?.id || '';
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    const after = document.querySelector('.page.active')?.id || '';
    const body = document.body ? document.body.textContent || '' : '';
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      before,
      after,
      blockedText: body.indexOf('功能未授权') >= 0 || body.indexOf('需要相应版本的许可证') >= 0,
    };
  });
  // V6.0 Q3：DOE 实验设计中心退役，其菜单显隐断言随之移除（Q5 清账）。
  if (standard.scaleDisplay !== 'none') await fail(win, 'c3-standard-scaleup-menu-visible', '标准版不应显示 scaleup 菜单');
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
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      active: document.querySelector('.page.active')?.id || '',
    };
  });
  // V6.0 Q3：DOE 菜单显隐断言随实验设计中心退役移除（Q5 清账）。
  if (flagship.scaleDisplay === 'none') await fail(win, 'c3-flagship-scaleup-menu-hidden', '旗舰版应恢复 scaleup 菜单');
  if (flagship.active !== 'page-scaleup-center') await fail(win, 'c3-flagship-direct-route-blocked', '旗舰版直达 scaleup 应放行');
  if (flagship.scaleDisplay !== 'none' && flagship.active === 'page-scaleup-center') {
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
    const prevPage = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    const afterPage = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      prevPage,
      afterPage,
    };
  });
  // V6.0 Q3：DOE 菜单显隐断言随实验设计中心退役移除（Q5 清账）。
  if (demo.scaleDisplay === 'none') {
    await fail(win, 's2-demo-show-scaleup', '演示态（无证）应显示 scaleup 菜单（全显合约）');
  }
  if (demo.afterPage !== 'page-scaleup-center') {
    await fail(win, 's2-demo-route-blocked', '演示态直达 scaleup 应放行（无证=全权）');
  }
  if (demo.scaleDisplay !== 'none' && demo.afterPage === 'page-scaleup-center') {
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
    const before = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    if (typeof switchPage === 'function') switchPage('page-scaleup-center');
    const after = document.querySelector('.page.active') ? document.querySelector('.page.active').id : '';
    var body = document.body ? document.body.textContent || '' : '';
    return {
      scaleDisplay: scaleNav ? getComputedStyle(scaleNav).display : 'missing',
      before,
      after,
      blockedText: body.indexOf('功能未授权') >= 0 || body.indexOf('需要相应版本的许可证') >= 0,
    };
  });
  // V6.0 Q3：DOE 菜单显隐断言随实验设计中心退役移除（Q5 清账）。
  if (enterprise.scaleDisplay !== 'none') {
    await fail(win, 's2-enterprise-scaleup-visible', '企业版不应显示 scaleup 菜单');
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

/** V5.2 S1：首次安装完整链路冒烟（空库首启 → 向导/demo → 建任务 → 核心分析页 → 反馈/报告契约）。 */
async function runV52S1FirstInstallChecks(win) {
  await forceCloseModals(win);

  currentLabel = 'v5.2/s1-first-install';
  const flow = await win.evaluate(async () => {
    const out = {
      onboardingReady: typeof window.onboardingOpenFromEmpty === 'function',
      demoStatusOk: false,
      demoInstalled: false,
      taskCreated: false,
      taskRoundTrip: false,
      mlHealthOk: false,
      rulesOk: false,
      econOk: false,
      feedbackApiReady: false,
      reportApiReady: false,
      pages: {},
      errors: [],
    };
    try {
      if (out.onboardingReady) {
        await window.onboardingOpenFromEmpty();
        out.onboardingModalText = (document.body && document.body.textContent || '').indexOf('首次使用向导') >= 0;
        if (typeof closeModal === 'function') closeModal();
      }
    } catch (e) { out.errors.push('onboarding:' + e.message); }
    try {
      const st = await window.api.demo.status();
      out.demoStatusOk = !!(st && st.ok);
      out.demoInstalled = !!(st && st.data && st.data.installed);
    } catch (e) { out.errors.push('demo:' + e.message); }
    try {
      const task = await window.api.task.create({
        task_name: 'S1 首次安装链路冒烟',
        task_type: 'target_achievement',
        task_source: 'manual',
        confidentiality_level: 'normal',
        target_summary: 'V5.2 S1 smoke task',
      });
      const id = task && task.id;
      out.taskCreated = Number.isFinite(Number(id)) && Number(id) > 0;
      if (out.taskCreated && window.api.task.getById) {
        const again = await window.api.task.getById(id);
        out.taskRoundTrip = !!(again && again.id === id && again.task_name === task.task_name);
      }
      out.taskId = id || null;
    } catch (e) { out.errors.push('task:' + e.message); }
    try {
      const mh = await window.api.ml.health();
      out.mlHealthOk = !!mh && typeof mh.healthy === 'boolean';
    } catch (e) { out.errors.push('ml:' + e.message); }
    try {
      const rules = await window.api.rule.listConstraintRules({ limit: 1 });
      out.rulesOk = !!rules;
    } catch (e) { out.errors.push('rule:' + e.message); }
    // V6.5 E1：经济模块可整体下线（默认关），关闭态下 window.api.econ 为 undefined、
    // 经济中心整页不可达。此时不把"经济核算不可用"当冒烟失败——它是产品的既定形态；
    // 打开态（COGNIG_ECONOMICS=on，保鲜链）下仍按原样断言。
    out.economicsOnline = !!(window.api.moduleFlags && window.api.moduleFlags.economics);
    try {
      if (out.taskId && out.economicsOnline) {
        const econ = await window.api.econ.calcTask(out.taskId);
        out.econOk = !!(econ && (econ.ok || econ.success || econ.data));
      }
    } catch (e) { out.errors.push('econ:' + e.message); }
    out.feedbackApiReady = !!(window.api.workflow && typeof window.api.workflow.submitExecutionFeedback === 'function' && window.api.recommendation && typeof window.api.recommendation.getFeedbacks === 'function');
    out.reportApiReady = !!(window.api.report && typeof window.api.report.exportPdf === 'function' && typeof window.api.report.exportDoc === 'function');
    const pageIds = ['page-task-center', 'page-ml-monitor', 'page-rules-center', 'page-feedback-center']
      .concat(out.economicsOnline ? ['page-economics-center'] : []);
    for (const pageId of pageIds) {
      try {
        if (typeof switchPage === 'function') switchPage(pageId);
        // page-ml-monitor 等低频页走 _pageRuntimeScripts 懒加载 + 异步状态恢复/字典读取，
        // 切页初期仅有无文本的骨架屏占位，固定 120ms 会与脚本加载竞态；按上限轮询等待真实渲染落地，
        // 同时显式拒绝「页面加载失败」兜底错误态（不削弱断言）。
        const deadline = Date.now() + 4000;
        let ready = false;
        let lastText = '';
        while (Date.now() < deadline) {
          const active = document.querySelector('.page.active');
          lastText = (active && active.textContent || '').trim();
          if (active && active.id === pageId && lastText.length > 0) {
            ready = lastText.indexOf('页面加载失败') < 0 && lastText.indexOf('Failed to load page') < 0;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        out.pages[pageId] = ready;
        if (!ready && lastText) {
          out.errors.push('page:' + pageId + ':load-error:' + lastText.slice(0, 120));
        }
      } catch (e) {
        out.pages[pageId] = false;
        out.errors.push('page:' + pageId + ':' + e.message);
      }
    }
    try { if (typeof switchPage === 'function') switchPage('page-dashboard'); } catch (e) { /* ignore */ }
    return out;
  });

  if (!flow.onboardingReady) await fail(win, 's1-onboarding-missing', '首启向导入口 window.onboardingOpenFromEmpty 不存在');
  if (!flow.onboardingModalText) await fail(win, 's1-onboarding-not-rendered', '首启向导未能打开或标题不可见');
  if (!flow.demoStatusOk) await fail(win, 's1-demo-status-failed', 'demo:status 只读探测失败');
  if (!flow.taskCreated || !flow.taskRoundTrip) await fail(win, 's1-task-roundtrip-failed', '建任务后无法按 id 读回一致数据');
  if (!flow.mlHealthOk) await fail(win, 's1-ml-health-contract-failed', 'ML 健康检查 IPC 未返回稳定结构');
  if (!flow.rulesOk) await fail(win, 's1-rule-analysis-unavailable', '规则中心只读列表不可用');
  if (flow.economicsOnline && !flow.econOk) await fail(win, 's1-econ-calc-unavailable', '经济核算 calcTask 对新任务不可用');
  if (!flow.feedbackApiReady) await fail(win, 's1-feedback-api-missing', '反馈 API saveFeedback/getFeedbacks 未暴露');
  if (!flow.reportApiReady) await fail(win, 's1-report-api-missing', '报告导出 API exportPdf/exportDoc 未暴露');
  for (const [pageId, ok] of Object.entries(flow.pages || {})) {
    if (!ok) await fail(win, 's1-core-page-blank', `${pageId} 首次安装链路直达为空或未激活`);
  }
  if ((flow.errors || []).length) {
    logWarn(`S1 过程中捕获非阻断错误：${flow.errors.slice(0, 4).join(' | ')}`);
  }
  if (
    flow.onboardingReady && flow.onboardingModalText && flow.demoStatusOk &&
    flow.taskCreated && flow.taskRoundTrip && flow.mlHealthOk && flow.rulesOk &&
    (!flow.economicsOnline || flow.econOk) && flow.feedbackApiReady && flow.reportApiReady &&
    Object.values(flow.pages || {}).every(Boolean)
  ) {
    logOk('V5.2 S1 首次安装链路 UI 冒烟通过');
  }
  await forceCloseModals(win);
}

/**
 * page-backup / page-model-config：均不在侧栏（`.nav-item[data-page=...]` 里没有它们），
 * 只能通过系统设置的 Tab 切换（`settings.switchTab('backup'|'model_config')`）到达，
 * 常规 sweep 完全扫不到——此前是真正的 0 覆盖页。此处仿 runP14DelegationChecks 里
 * settings 左树 tab 实点的范式，专项巡检这两页里"恒渲染、非破坏性"的交互：
 *   - page-backup：创建/恢复 tab 切换 + 密码/自动配置 tab 切换 + 密码可见性切换
 *     （**不点** bk.createBackup / bk.restoreBackup / bk.saveBackupPassword /
 *     bk.saveSetting / bk.selectAutoBackupDir —— 前三个是破坏性写操作或需要已设密码
 *     的前置状态，selectAutoBackupDir 会弹原生文件夹选择框，冒烟里点了会卡死）
 *   - page-model-config：新增模型 Modal 开/关（mc.showCreateModal → mc.closeModal）
 *     （**不点** mc.resetProviders / mc.selectProvider —— resetProviders 会重写
 *     provider 配置，selectProvider 依赖厂商卡片是否存在，空库首启时可能一张都没有，
 *     用硬 click 会在空库场景下产生假失败）
 */
async function runSettingsSubPageChecks(win) {
  await forceCloseModals(win);

  currentLabel = 'p14/settings-backup-tab';
  await win.evaluate(() => window.switchPage('page-settings'));
  await handleAdminGate(win);
  await win.waitForTimeout(700);
  await win.click('[data-action="settings.switchTab"][data-action-args=\'["backup"]\']', { timeout: 5000 })
    .catch(async (e) => fail(win, 'action-selector-missing', `设置左树"数据备份"未找到 → ${e.message}`));
  await win.waitForTimeout(700);

  const backupReady = await win.evaluate(() => !!document.getElementById('settingsBackupBody'));
  if (!backupReady) {
    await fail(win, 'backup-tab-not-rendered', 'settingsBackupBody 容器未渲染（renderBackup 未挂载？）');
  } else {
    // 创建/恢复 tab 切换（bk.switchTab1）
    await win.click('[data-action="bk.switchTab1"][data-action-args=\'["restore"]\']', { timeout: 4000 })
      .catch(async (e) => fail(win, 'action-selector-missing', `bk.switchTab1[restore] → ${e.message}`));
    await win.waitForTimeout(300);
    await win.click('[data-action="bk.switchTab1"][data-action-args=\'["create"]\']', { timeout: 4000 })
      .catch(async (e) => fail(win, 'action-selector-missing', `bk.switchTab1[create] → ${e.message}`));
    await win.waitForTimeout(300);
    // 自动备份配置/备份密码 tab 切换（bk.switchTab2）——密码显隐切换必须在「密码」tab 仍激活时点，
    // 顺序写反会点到已 display:none 的 unifiedBackupPwd 输入框旁的图标，导致 actionability 超时。
    await win.click('[data-action="bk.switchTab2"][data-action-args=\'["password"]\']', { timeout: 4000 })
      .catch(async (e) => fail(win, 'action-selector-missing', `bk.switchTab2[password] → ${e.message}`));
    await win.waitForTimeout(300);
    // 密码显隐切换（非破坏性 UI 态）——趁「密码」panel 仍可见时点
    await win.click('[data-action="bk.togglePwdVisibility"][data-action-args=\'["unifiedBackupPwd"]\']', { timeout: 4000 })
      .catch(async (e) => fail(win, 'action-selector-missing', `bk.togglePwdVisibility → ${e.message}`));
    await win.waitForTimeout(200);
    await win.click('[data-action="bk.switchTab2"][data-action-args=\'["autoconfig"]\']', { timeout: 4000 })
      .catch(async (e) => fail(win, 'action-selector-missing', `bk.switchTab2[autoconfig] → ${e.message}`));
    await win.waitForTimeout(200);
    logOk('page-backup：创建/恢复 tab + 密码/自动配置 tab + 密码显隐 实点覆盖');
  }
  await forceCloseModals(win);

  currentLabel = 'p14/settings-model-config-tab';
  await win.click('[data-action="settings.switchTab"][data-action-args=\'["model_config"]\']', { timeout: 5000 })
    .catch(async (e) => fail(win, 'action-selector-missing', `设置左树"模型配置"未找到 → ${e.message}`));
  await win.waitForTimeout(700);

  const mcReady = await win.evaluate(() => !!document.getElementById('settingsModelConfigBody'));
  if (!mcReady) {
    await fail(win, 'model-config-tab-not-rendered', 'settingsModelConfigBody 容器未渲染（renderModelConfig 未挂载？）');
  } else {
    await win.click('[data-action="mc.showCreateModal"]', { timeout: 4000 })
      .catch(async (e) => fail(win, 'action-selector-missing', `mc.showCreateModal → ${e.message}`));
    await win.waitForTimeout(500);
    await win.click('[data-action="mc.closeModal"]', { timeout: 4000 })
      .catch(async (e) => fail(win, 'action-selector-missing', `mc.closeModal → ${e.message}`));
    await win.waitForTimeout(300);
    logOk('page-model-config：新增模型 Modal 开/关 实点覆盖');
  }
  await forceCloseModals(win);

  await win.evaluate(() => window.switchPage('page-dashboard'));
  await win.waitForTimeout(400);
}

/** 遍历全部导航页 + 执行注册动作 */
async function sweep(win, lang) {
  // Batch 4B（P4-4）：先展开所有折叠组，确保折叠组内页面 100% 冒烟覆盖
  await win.evaluate(() => {
    document.querySelectorAll('.nav-section-collapsible[data-nav-group]').forEach((sec) => {
      const key = sec.getAttribute('data-nav-group');
      if (typeof window.setNavGroupCollapsed === 'function') {
        window.setNavGroupCollapsed(key, false, false);
      } else {
        sec.classList.remove('is-collapsed');
        const btn = sec.querySelector('.nav-group-toggle');
        if (btn) btn.setAttribute('aria-expanded', 'true');
      }
    });
  });
  const pageIds = await win.evaluate(() =>
    Array.from(document.querySelectorAll('.nav-item[data-page]'))
      .filter((n) => getComputedStyle(n).display !== 'none' && getComputedStyle(n).visibility !== 'hidden')
      .map((n) => n.getAttribute('data-page'))
  );
  console.log(`${C.bold}${C.cyan}── ${lang.toUpperCase()} 语言遍历（${pageIds.length} 页）──${C.reset}`);

  for (const pageId of pageIds) {
    currentLabel = `${lang}/${pageId}`;
    const before = failures.length;
    // 导航项若被残留 top-layer/异步页面遮挡，Playwright 默认会长时间重试而让整套冒烟无输出卡死。
    // 冒烟的正确语义是记录该页不可达并继续巡检其它页，而不是无限等待。
    try {
      await win.click(`.nav-item[data-page="${pageId}"]`, { timeout: 5000 });
    } catch (e) {
      await fail(win, 'navigation-click', `${pageId} 导航点击超时或不可达：${String((e && e.message) || e).slice(0, 180)}`);
      await forceCloseModals(win);
      continue;
    }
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

/**
 * V6.1 Q2 · 键盘、响应式、字号与主题的**真实 DOM 验收**（含 X4 并入的画布项）。
 *
 * 这些都不是源码正则能证明的事：
 *  · 补了 tabindex 不等于按 Enter 有反应（委托层只听 click，div 上的 Enter 不合成 click）；
 *  · 窄窗与放大字号下的横向溢出只有在真实布局里才会出现；
 *  · 暗色主题"切了"不等于"能看"——背景与文字同时变或都不变，都会得到看不见的界面。
 */
async function runQ2AccessibilityChecks(win) {
  // ① 键盘：Q2 命名界面的控件必须可聚焦，且 Enter 真能触发动作。
  currentLabel = 'q2-keyboard';
  try {
    const r = await win.evaluate(() => {
      const probe = document.createElement('div');
      probe.setAttribute('tabindex', '0');
      probe.setAttribute('data-action', '__q2_probe__');
      probe.textContent = 'probe';
      document.body.appendChild(probe);
      let fired = 0;
      window.gwRegisterActions({ __q2_probe__: () => { fired++; } });
      probe.focus();
      const focused = document.activeElement === probe;
      probe.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      probe.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      // 原生 button 不得被重复触发（浏览器自身会合成 click）
      const btn = document.createElement('button');
      btn.setAttribute('data-action', '__q2_probe__');
      document.body.appendChild(btn);
      const beforeBtn = fired;
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const btnExtra = fired - beforeBtn;
      probe.remove(); btn.remove();
      delete window._gwActionRegistry.__q2_probe__;
      return { focused, fired, btnExtra };
    });
    if (!r.focused) await fail(win, 'q2-keyboard-focus', 'tabindex 元素无法获得焦点');
    if (r.fired !== 2) {
      await fail(win, 'q2-keyboard-activate',
        `Enter/Space 未能触发 data-action（触发 ${r.fired} 次，应为 2）——补了 tabindex 却按不动，比够不到更像程序卡死`);
    }
    if (r.btnExtra !== 0) {
      await fail(win, 'q2-keyboard-double',
        `原生 button 上被重复合成点击 ${r.btnExtra} 次——浏览器已合成 click，再补一次等于双击提交`);
    }
    if (r.focused && r.fired === 2 && r.btnExtra === 0) logOk('Q2 键盘：可聚焦 + Enter/Space 可触发 + 原生控件不重复触发');
  } catch (e) {
    await fail(win, 'q2-keyboard', `键盘可达性检查异常：${String(e.message || e)}`);
  }

  // ② 响应式 + 字号：窄窗与大字号下不得出现横向溢出。
  currentLabel = 'q2-responsive';
  const sizes = [[1280, 800, 'normal'], [1024, 700, 'normal'], [1024, 700, 'large']];
  for (const [w, h, fontSize] of sizes) {
    try {
      await win.setViewportSize({ width: w, height: h });
      await win.evaluate((fs) => document.body.setAttribute('data-font-size', fs), fontSize);
      await win.waitForTimeout(250);
      const overflow = await win.evaluate(() => {
        const de = document.documentElement;
        return { scrollW: de.scrollWidth, clientW: de.clientWidth };
      });
      // 容 2px：滚动条与亚像素取整的正常误差。
      if (overflow.scrollW > overflow.clientW + 2) {
        await fail(win, 'q2-h-overflow',
          `${w}x${h} / 字号 ${fontSize} 下出现横向溢出（scrollWidth ${overflow.scrollW} > clientWidth ${overflow.clientW}）`);
      } else {
        logOk(`Q2 响应式：${w}x${h} / 字号 ${fontSize} 无横向溢出`);
      }
    } catch (e) {
      await fail(win, 'q2-responsive', `${w}x${h}/${fontSize} 布局检查异常：${String(e.message || e)}`);
    }
  }
  await win.evaluate(() => document.body.setAttribute('data-font-size', 'normal'));
  await win.setViewportSize({ width: 1280, height: 800 }).catch(() => {});

  // ③ 主题：切暗色后背景必须真的变，且文字与背景不得同色（同色=看不见的界面）。
  currentLabel = 'q2-theme';
  try {
    // ⚠ 不得用 eval 把函数字符串送进页面：CSP 是 script-src 'self' 且无 unsafe-eval
    //   （P1-4 加固的成果），页面内 eval 会被直接拒绝。整个函数体内联传入即可。
    const light = await win.evaluate(async () => {
      await window.setTheme('light');
      const cs = getComputedStyle(document.body);
      return { bg: cs.backgroundColor, fg: cs.color };
    });
    const dark = await win.evaluate(async () => {
      await window.setTheme('dark');
      const cs = getComputedStyle(document.body);
      return { bg: cs.backgroundColor, fg: cs.color };
    });
    if (light.bg === dark.bg) {
      await fail(win, 'q2-theme-noop', `切换主题后背景色未变（${light.bg}）——主题开关是摆设`);
    } else if (dark.bg === dark.fg || light.bg === light.fg) {
      await fail(win, 'q2-theme-contrast', `主题下文字与背景同色（暗 ${dark.fg}/${dark.bg}，亮 ${light.fg}/${light.bg}）`);
    } else {
      logOk(`Q2 主题：亮 ${light.bg} / 暗 ${dark.bg} 均可读`);
    }
    await win.evaluate(() => window.setTheme('light'));
  } catch (e) {
    await fail(win, 'q2-theme', `主题检查异常：${String(e.message || e)}`);
  }
}

async function main() {
  const t0 = Date.now();
  const userData = path.join(os.tmpdir(), 'gzt_smoke_' + Date.now());
  let app = null;
  let cleaned = false;
  fs.mkdirSync(userData, { recursive: true });
  fs.rmSync(ARTIFACTS, { recursive: true, force: true });

  cleanupOnFailure = async () => {
    if (cleaned) return;
    cleaned = true;
    if (app) await app.close().catch(() => {});
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* 残留临时目录无害 */ }
  };

  console.log(`${C.bold}${C.cyan}╔════════════════════════════════════════╗`);
  console.log(`║      工智策 UI 冒烟（H5）              ║`);
  console.log(`╚════════════════════════════════════════╝${C.reset}`);
  console.log(`${C.gray}隔离 userData: ${userData}${C.reset}\n`);

  currentLabel = 'electron-launch';
  app = await withTimeout(_electron.launch({
    executablePath: require('electron'),
    // Windows 无交互/远程会话下 Electron 43 的 GPU 子进程可能反复启动失败；
    // 仅测试入口关闭 GPU 并禁用沙箱，生产启动参数不变。
    args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
    cwd: ROOT,
    env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
  }), 45000, 'Electron 启动');

  currentLabel = 'first-window';
  const win = await withTimeout(app.firstWindow(), 45000, '首个渲染窗口');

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
  // ㊸：填表后核对四字段、空字段先取证落盘再重填一次（完整 verify 中偶发「只剩用户名为空」）
  await fillInitFormAndSubmit(win, ADMIN, 'ui-smoke');
  logOk('初始化管理员并登录');

  // 等待 auth 遮罩 + 启动动画全部退场
  currentLabel = 'post-login';
  await win.waitForFunction(() => {
    const a = document.getElementById('authOverlay');
    const s = document.getElementById('startupOverlay');
    const hidden = (el) => !el || getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden' || el.style.display === 'none';
    return hidden(a) && hidden(s);
    // Playwright 签名是 waitForFunction(fn, arg, options)：options 写在第 2 位会被当成
    // 传给页面函数的 arg，超时静默回落到默认 30s。这里写的 40s 此前从未生效。
  }, undefined, { timeout: 40000 });
  await win.waitForTimeout(800);
  logOk('启动动画退场，进入主界面');

  // G4：技术包三段 SemVer 不能泄露为用户可见正式产品版本。
  currentLabel = 'g4-product-version';
  try {
    await win.waitForFunction(() => document.getElementById('statusVersion')?.textContent?.includes('V1.0.0'), { timeout: 5000 });
    logOk('Q2 状态栏显示正式产品版本 V1.0.0');
  } catch (e) {
    await fail(win, 'product-version-mismatch', '状态栏未显示正式产品版本 V1.0.0');
  }

  await runV51ReleaseChecks(win);
  await runP14DelegationChecks(win);
  await runSettingsSubPageChecks(win);
  await runV52AuthorizationChecks(win);
  await runV52S2DomChecks(win);
  await runV52S1FirstInstallChecks(win);

  // V5.9 U28：在真实 renderer 中验证角色与沙箱的组合显隐，不只做源码正则。
  currentLabel = 'v59-sandbox-training-visibility';
  try {
    const visibility = await win.evaluate(() => {
      const item = document.querySelector('.nav-item[data-page="page-training-center"]');
      if (!item) return { error: 'training nav missing' };
      const originalUser = window.currentUserInfo;
      const originalSandbox = !!window._sandboxActive;
      window._sandboxActive = false;
      window.applyRoleVisibility();
      const normalHidden = getComputedStyle(item).display === 'none';
      window.currentUserInfo = { ...(originalUser || {}), role: 'operator' };
      window._sandboxActive = true;
      window.applyRoleVisibility();
      const operatorSandboxVisible = getComputedStyle(item).display !== 'none' &&
        window.isPageAllowedForCurrentRole('page-training-center');
      window.currentUserInfo = originalUser;
      window._sandboxActive = originalSandbox;
      window.applyRoleVisibility();
      return { normalHidden, operatorSandboxVisible };
    });
    if (visibility.error || !visibility.normalHidden || !visibility.operatorSandboxVisible) {
      throw new Error(JSON.stringify(visibility));
    }
    logOk('V5.9 U28 正常模式隐藏、操作员沙箱模式显示培训入口');
  } catch (e) {
    await fail(win, 'v59-training-visibility', `培训入口角色/沙箱组合错误：${String(e.message || e)}`);
  }

  await runQ2AccessibilityChecks(win);

  // ── 中文遍历 ──
  await sweep(win, 'zh');

  // ── 切英文整套重跑 ──
  currentLabel = 'switch-lang';
  await win.evaluate(() => (typeof setLang === 'function' ? setLang('en') : null));
  await win.waitForTimeout(800);
  logOk('已切换英文');
  await sweep(win, 'en');

  await cleanupOnFailure();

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

main().catch(async (err) => {
  await cleanupOnFailure();
  console.error(`${C.red}冒烟脚本自身异常:${C.reset}`, err);
  process.exit(2);
});
