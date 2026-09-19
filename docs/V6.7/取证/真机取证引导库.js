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
 * ⑦ **必须以安装目录为 cwd 启动**：从仓库目录起装机态 exe，子进程会继承开发机 cwd，
 *    于是「ml/requirements.txt 存在」这类现场根本不成立的假象会被喂给你（J32 实测）。
 *    boot() 已固定 cwd=path.dirname(EXE)；自己另写 launch 时别忘了。
 * ⑧ **进系统设置要过管理员密码门**：入口是右上角齿轮（不在左侧 nav-item 里，gotoPage 走不到），
 *    点完 switchPage 还会弹应用内密码框，不输密码 activePage 根本不动，且界面上毫无报错——
 *    看起来像"点了没反应"。用 gotoSettings() 一步到位。
 *
 * ── 2026-09-19 阶段 8 新增（备份页 / 首启 / 退出码）─────────────────────────
 * ⑨ **同一段文案既是 Tab 又是动作按钮**：备份页「创建备份」「恢复备份」各有 2 个同名按钮
 *    （子 Tab + 动作）。按 `:has-text()` 点会点中 Tab，全流程空转且**一条 toast 都没有**，
 *    看起来像功能坏了。一律按 `[data-action="bk.createBackup"]` 这类 action 属性定位，
 *    并把"同名按钮数"写进判据现场，免得下次又当成产品缺陷。
 * ⑩ **`#restorePwd` 在一个默认折叠的 `<details>` 里**（summary 是「该备份使用了不同的密码？
 *    点此手动输入」）。直接 fill 会一直报"元素不可见"，**别据此以为 Tab 没切过去**——
 *    我拿"密码框可见"当切 Tab 的循环条件，白点了 11 次。先 `details.open = true` 再 fill。
 * ⑪ **确认框的按钮文案是「确认」不是「确定」**，action 是 `app.executeConfirm`。
 * ⑫ **开户完成后会弹一次「首次使用向导」**（`<dialog id="globalModal">`），它**拦住整个界面**
 *    直到关闭——齿轮点不动、报错是 "intercepts pointer events"。真空机器取证必须先关它。
 * ⑬ **退出码别信管道**：`node x.js | tail` 之后 `echo $?` 拿到的是 `tail` 的码，
 *    一次 `失败=2` 的运行会被记成 `EXIT=0`。一律 `node x.js > log 2>&1; echo $? > f` 再回读。
 * ⑭ **robocopy 的成功码不是 0**：`<8` 均为成功（1 = 有文件被复制，3 = 有复制有多余项，
 *    0 反而是"什么都没拷"）。拿 `-eq 0` 判成败会把正常备份判成失败。
 * ⑮ **.ps1 脚本文件在 Windows PowerShell 5.1 下按 ANSI 读**：不带 BOM 的 UTF-8 中文会整片乱码
 *    并报一堆语法错。内联 `-Command` 没这个问题。取证脚本统一用 Node 写，少一种语言少一类坑。
 * ⑯ **`Get-Process -Name 'python*'` 会把无关进程算成侧车**（本机有 Hermes agent 的 python），
 *    差点把一次 `EPERM` 归因成"侧车没随主程序退出"。查侧车按 `ml_server` 精确名。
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
    cwd: path.dirname(EXE),          // 见坑 ⑦：cwd 必须是安装目录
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
 * 进「系统设置」。两处与别的页不同（见坑 ⑧）：
 * 入口不是左侧 nav-item 而是右上角用户条的齿轮；点完还有一道**管理员密码门**
 * （app.js switchPage 的 ADMIN_PAGES 闸），不输密码页面根本不会切过去，
 * 而且它是应用内的 showModal，不是原生 dialog——dialog 处理器拦不到它。
 */
async function gotoSettings(win, password) {
  await waitOverlaysGone(win);
  await win.click('#userBarSettingsBtn');
  await win.waitForTimeout(800);
  const needPwd = await win.$('#adminAuthPwd');
  if (needPwd) {
    await win.fill('#adminAuthPwd', password || ADMIN.password);
    await win.click('[data-action="app.adminAuthSubmit"]');
  }
  await win.waitForSelector('.settings-nav-item', { timeout: 30000 });
}

/** 切设置页左侧分组项（用可见文案定位，key 不外露）。 */
async function settingsTab(win, label) {
  await win.click('.settings-nav-item:has-text("' + label + '")');
  await win.waitForTimeout(1500);
}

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
  gotoPage, gotoDataGateway, gotoSettings, settingsTab, snapshotDb, withTimeout, finish, EXE, ADMIN,
};
