/**
 * V6.7 首客验收 · 真机取证引导库
 *
 * 用途：用 Playwright `_electron` 驱动**装机态**的工智策（不是开发态编译运行），
 * 做界面/数据/审计三侧取证。2026-09-13 首客全链验收期间实际使用并逐条踩通。
 *
 * 用法（从仓库根目录跑）：
 *   const lib = require('./docs/V6.7/取证/真机取证引导库');
 *   const { app, win } = await lib.boot(pageErrors);
 *
 * ── 踩过的坑，别再踩一遍 ─────────────────────────────────────────────────
 * ① **登录成功后启动动画遮罩会再出现一次**，会拦住之后的所有点击。
 *    必须用 `waitOverlaysGone()` 等它真正让位，只判 `display` 不够（还有 opacity）。
 * ② **`window.api` 是 contextBridge 冻结对象，改不了**。想拦 IPC 看实参，
 *    只能包 `window.submitAuth` 这类渲染层函数，或在主进程侧 `app.evaluate` 打桩。
 * ③ **列表里逐行勾选会触发整表重渲染**，一次性抓一批节点引用，
 *    第一次点击后剩下的全是已脱离文档的旧节点 → 必须每次重新定位。
 * ④ **Electron 关闭时机不可靠**，绝不把成败交给自然退出：一律 `finish(code)` 硬落退出码。
 * ⑤ 文件选择对话框用 `stubOpenDialog` 在主进程侧打桩——被选中的文件是真的，
 *    只是不必有人去点。下游解析、决策、IPC、落库全是真的。
 * ⑥ 取库快照时 **WAL 三件套必须一起拷，且目标端的旧三件套要先删**：
 *    应用正常退出会 checkpoint 并删掉 -wal/-shm，目标目录若留着上一次的旧 -wal，
 *    SQLite 会拿新主库配旧 WAL，报 "database disk image is malformed"——
 *    看着像真机库坏了，其实是取证方式坏了。
 */

const { _electron } = require('playwright');
const fs = require('fs');
const path = require('path');

const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const ADMIN = { username: 'admin', password: 'CogniG2026' };

function withTimeout(p, ms, label) {
  return Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' 超时 ' + ms + 'ms')), ms)),
  ]);
}

/** 起装机态应用 → 过启动遮罩 → 登录 → 返回 {app, win}。 */
async function boot(pageErrors) {
  const app = await withTimeout(_electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    env: { ...process.env, COGNIG_RUNTIME_MODE: 'PRODUCTION' },
  }), 90000, '应用启动');

  const win = await withTimeout(app.firstWindow(), 90000, '首个窗口');
  if (pageErrors) win.on('pageerror', e => pageErrors.push(String((e && e.stack) || e)));
  win.on('dialog', d => d.dismiss().catch(() => {}));

  await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 60000 });
  const init = await win.$('#authInitForm');
  if (init && await init.isVisible()) throw new Error('出现初始化分支——userData 不是预期的已开户状态');

  await win.waitForFunction(() => {
    const s = document.getElementById('startupOverlay');
    return !s || getComputedStyle(s).display === 'none' || s.style.display === 'none';
  }, null, { timeout: 60000 }).catch(() => {});
  await win.waitForSelector('#authUsername', { state: 'visible', timeout: 30000 });
  await win.fill('#authUsername', ADMIN.username);
  await win.fill('#authPassword', ADMIN.password);
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const a = document.getElementById('authOverlay');
    return !a || getComputedStyle(a).display === 'none' || a.style.display === 'none';
  }, null, { timeout: 60000 });
  return { app, win };
}

/** 等所有全屏遮罩真正让位（见坑 ①）。 */
async function waitOverlaysGone(win) {
  await win.waitForFunction(() => {
    const vis = (id) => {
      const el = document.getElementById(id);
      if (!el) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01;
    };
    return !vis('startupOverlay') && !vis('authOverlay');
  }, null, { timeout: 60000 });
}

/** 主进程侧打桩文件选择对话框（见坑 ⑤）。 */
async function stubOpenDialog(app, filePath) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    dialog.showOpenDialogSync = () => [p];
  }, filePath);
}

/** 记录 toast：它会自动消失，必须用 MutationObserver 全程记。 */
async function captureToasts(win) {
  await win.evaluate(() => {
    window.__toastLog = [];
    const hook = () => {
      const c = document.getElementById('toast-container');
      if (!c || c.__hooked) return;
      c.__hooked = true;
      new MutationObserver(muts => muts.forEach(m => Array.from(m.addedNodes)
        .forEach(n => { if (n.innerText) window.__toastLog.push(n.innerText.trim().replace(/\n×$/, '')); })))
        .observe(c, { childList: true });
    };
    hook();
    new MutationObserver(hook).observe(document.body, { childList: true });
  });
}

const readToasts = win => win.evaluate(() => (window.__toastLog || []).slice());

async function gotoPage(win, dataPage) {
  await waitOverlaysGone(win);
  const active = await win.evaluate(() => {
    const el = document.querySelector('.nav-item.active');
    return el ? el.getAttribute('data-page') : null;
  });
  if (active !== dataPage) await win.click(`[data-page="${dataPage}"]`);
  await win.waitForTimeout(2500);
}

const gotoDataGateway = win => gotoPage(win, 'page-data-gateway');

/**
 * 取真机库的一致快照（见坑 ⑥）。返回主库路径，用 better-sqlite3 只读打开即可。
 */
function snapshotDb(dstDir) {
  const src = path.join(process.env.APPDATA, '工智策');
  fs.mkdirSync(dstDir, { recursive: true });
  const triple = ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm'];
  for (const f of triple) {
    const t = path.join(dstDir, f);
    if (fs.existsSync(t)) fs.unlinkSync(t); // 先清旧的，否则新主库会配上旧 WAL
  }
  for (const f of triple) {
    const s = path.join(src, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dstDir, f));
  }
  return path.join(dstDir, 'chemical-decision.db');
}

/** 硬落退出码（见坑 ④）。 */
function finish(code) {
  setTimeout(() => process.exit(code), 1500);
}

module.exports = {
  boot, waitOverlaysGone, stubOpenDialog, captureToasts, readToasts,
  gotoPage, gotoDataGateway, snapshotDb, withTimeout, finish, EXE, ADMIN,
};
