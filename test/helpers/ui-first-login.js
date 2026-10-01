'use strict';
/**
 * 界面测试共用：首次建管理员并登录（冒烟 userData 为空库）。
 *
 * 为什么要抽出来：完整 verify 中 v64-u234 / v64-o64-4 / v68-z1-pg-button-census 先后在这一步超时，
 * 现场是「初始化表单可见、authError=请填写所有字段」——点提交那一刻表单是空的。单跑 4.6s 完成、
 * 6 实例并发 18 次全过，负载解释不成立。主进程在 render-process-gone 时会自动 reload 首页，
 * 渲染进程若在启动期崩溃一次，刚填好的表单即被清空。以前的写法把这条证据连同临时 userData 一起删了。
 *
 * 本助手：填完核对四个输入确有值再提交；全程计数页面加载次数；失败时把 authError、输入状态、
 * userData/logs/main-error.log（崩溃自愈日志）打印并追加到仓库外的 E:/CogniG-scratch/ui-login-anomalies.log；
 * **只有确认页面被重载过**才重填重试一次，并大声告警——不把崩溃静默吞掉。
 */
const fs = require('fs');
const path = require('path');

// 仓库外的测试产物统一放 E:/CogniG-scratch/，不得散落在盘符根目录（负责人 2026-10-01）
const ANOMALY_LOG = process.env.COGNIG_UI_LOGIN_ANOMALY_LOG || 'E:/CogniG-scratch/ui-login-anomalies.log';

function appendAnomaly(evidence) {
  fs.mkdirSync(path.dirname(ANOMALY_LOG), { recursive: true });
  fs.appendFileSync(ANOMALY_LOG, evidence);
}

async function readyState(win) {
  return win.evaluate(() => {
    const hidden = id => { const n = document.getElementById(id); return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden'; };
    const v = id => ((document.getElementById(id) || {}).value || '').length;
    return {
      ready: hidden('authOverlay') && hidden('startupOverlay'),
      initVisible: !hidden('authInitForm'),
      authError: ((document.getElementById('authError') || {}).textContent || '').trim(),
      lengths: ['initDisplayName', 'initUsername', 'initPassword', 'initPasswordConfirm'].map(v),
    };
  }).catch(e => ({ ready: false, evalError: String(e && e.message || e) }));
}

function crashLog(userData) {
  try { return fs.readFileSync(path.join(userData, 'logs', 'main-error.log'), 'utf8').slice(-4000); } catch { return ''; }
}

const INIT_FIELDS = ['initDisplayName', 'initUsername', 'initPassword', 'initPasswordConfirm'];

/**
 * Z1 r28 取证：完整 verify 里出现过「填完四个字段后 initUsername 变空、其余三个仍在」[16,0,14,14]——
 * 只空一个不像页面重载（重载会四个全空）。在页面里给四个输入装证据陷阱：清空写入的调用栈、
 * input/change/reset/focus/blur 事件（含 isTrusted）、元素是否被替换。出现空字段时整份落盘再判。
 */
async function installTrap(win) {
  await win.evaluate((ids) => {
    if (window.__cgLoginTrap) return;
    const log = []; window.__cgLoginTrap = log;
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    const now = () => Math.round(performance.now());
    ids.forEach((id) => {
      const el = document.getElementById(id); if (!el) return;
      el.__cgOriginal = true;
      Object.defineProperty(el, 'value', {
        configurable: true,
        get() { return desc.get.call(this); },
        set(v) {
          if (!v) log.push({ id, t: now(), kind: 'set-empty', stack: String(new Error().stack).split('\n').slice(2, 9).map(s => s.trim()).join(' | ') });
          desc.set.call(this, v);
        },
      });
      ['input', 'change', 'reset', 'focus', 'blur'].forEach(ev => el.addEventListener(ev, e => log.push({ id, t: now(), kind: ev, trusted: e.isTrusted, len: desc.get.call(el).length })));
    });
    document.addEventListener('reset', () => log.push({ kind: 'form-reset', t: now() }), true);
  }, INIT_FIELDS).catch(() => { /* 陷阱装不上不影响登录本身 */ });
}

async function trapReport(win) {
  return win.evaluate((ids) => ({
    log: (window.__cgLoginTrap || []).slice(-60),
    replaced: ids.filter(id => { const el = document.getElementById(id); return !el || !el.__cgOriginal; }),
    active: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : null,
    initVisible: (() => { const n = document.getElementById('authInitForm'); return !!n && getComputedStyle(n).display !== 'none'; })(),
  }), INIT_FIELDS).catch(e => ({ evalError: String(e && e.message || e) }));
}

async function fillAll(win, admin) {
  const values = [admin.displayName, admin.username, admin.password, admin.password];
  for (let i = 0; i < INIT_FIELDS.length; i++) await win.fill('#' + INIT_FIELDS[i], values[i]);
}

async function fillAndSubmit(win, admin, label) {
  await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 90000 });
  await installTrap(win);
  await fillAll(win, admin);
  let st = await readyState(win);
  if (st.lengths && st.lengths.some(n => n === 0)) {
    // 取证落盘后重填一次并大声告警；再空就判失败——不静默吞
    const report = await trapReport(win);
    const evidence = `[${new Date().toISOString()}] ${label || 'ui-test'}: 填表后有空字段 ${JSON.stringify(st.lengths)}（字段序 ${INIT_FIELDS.join(',')}）\n`
      + `trap=${JSON.stringify(report)}\n\n`;
    console.warn('⚠ ' + evidence);
    try { appendAnomaly(evidence); } catch { /* 仓库外证据文件写失败不影响判定 */ }
    await win.waitForTimeout(300);
    await fillAll(win, admin);
    st = await readyState(win);
    if (st.lengths && st.lengths.some(n => n === 0)) throw new Error('首次登录：重填后仍有空字段 ' + JSON.stringify(st.lengths) + ' ' + evidence);
  }
  await win.click('#authSubmitBtn');
}

/**
 * @param {import('playwright').Page} win
 * @param {{displayName:string, username:string, password:string}} admin
 * @param {{userData:string, label?:string, timeoutMs?:number}} opts
 */
async function firstLogin(win, admin, opts) {
  const label = opts.label || 'ui-test';
  const timeout = opts.timeoutMs || 90000;
  let loads = 0;
  const onLoad = () => { loads++; };
  win.on('load', onLoad);
  try {
    await fillAndSubmit(win, admin, label);
    const loadsAtSubmit = loads;
    const deadline = Date.now() + timeout;
    let retried = false;
    for (;;) {
      const st = await readyState(win);
      if (st.ready) return { retried };
      const reloaded = loads > loadsAtSubmit;
      if (!retried && reloaded && st.initVisible) {
        const evidence = `[${new Date().toISOString()}] ${label}: 提交后页面被重载（load ${loadsAtSubmit}→${loads}），表单已清空，重填重试一次。\n`
          + `state=${JSON.stringify(st)}\nmain-error.log:\n${crashLog(opts.userData) || '(无)'}\n\n`;
        console.warn('⚠ ' + evidence);
        try { appendAnomaly(evidence); } catch { /* 仓库外证据文件写失败不影响判定 */ }
        retried = true;
        await fillAndSubmit(win, admin, label);
        continue;
      }
      if (Date.now() > deadline) {
        const evidence = `[${new Date().toISOString()}] ${label}: 首次登录 ${timeout / 1000}s 未完成。loads=${loads}（提交时 ${loadsAtSubmit}），retried=${retried}\n`
          + `state=${JSON.stringify(st)}\nmain-error.log:\n${crashLog(opts.userData) || '(无)'}\n\n`;
        try { appendAnomaly(evidence); } catch { /* ignore */ }
        throw new Error('首次登录未完成：' + evidence);
      }
      await win.waitForTimeout(500);
    }
  } finally {
    win.off('load', onLoad);
  }
}

/** 只做「填初始化表单 → 核对四字段 → 空字段取证并重填一次 → 提交」，等待登录完成仍由调用方自己做 */
async function fillInitFormAndSubmit(win, admin, label) {
  return fillAndSubmit(win, admin, label);
}

module.exports = { firstLogin, fillInitFormAndSubmit };
