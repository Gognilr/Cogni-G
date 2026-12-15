import './packaged-debug-guard';
import { app, BrowserWindow, Menu, Tray, nativeImage, screen, nativeTheme, dialog } from 'electron';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { closeDatabase } from './database';
import { mqInit } from './model-queue';
import { bootstrapApp, getLastBootstrapFailure, stopMlService, scheduleQuitBackup } from './bootstrap';
import { shouldPromptFirstRunMode, promptFirstRunMode, applyAutomaticFirstRunMode } from './first-run-mode-prompt';
import {
  createIpcContext,
  setMainWindow,
  setIsQuitting,
  setIsAuthenticated,
  getIsAuthenticated,
  getCurrentUser,
} from './ipc-context';
import { startIdleLockWatcher, AUTO_LOCK_SETTING_KEY, type IdleLockReason } from './idle-lock';
import { applySandboxRedirectAtStartup, getSharedUiPreference, setSharedUiPreference } from './sandbox-mode';
import { closeLogStream, makeLogger, getLogFilePath, resumeLogStream } from './logger';
import { reportStartupFailure, StartupFailure } from './startup-failure';
import { getDatabasePath } from './database';
import { PRODUCT_VERSION_LABEL } from '../shared/product-version';
import { resolveAppUserModelId, migrateLegacyUserDataDir, resolveAssetPath } from './product-identity';
import { applyConfiguredDataDirAtStartup, writeUninstallDataDirHint } from './data-location';
import { normalizeEconomicsFlag } from '../shared/economics-flag';

const log = makeLogger('App');
// A2 与沙箱重定向完成前不打开默认目录下的日志文件。
void closeLogStream();

// ── E1/T1-4：经济模块运行时总开关归一化（必须在任何窗口创建之前）───────────────
// 归一化把 env 收敛成 '1'/'0' 两个确定值，随后 spawn 的渲染进程与 sandbox preload
// 继承同一个值——preload 无法 require 本地模块，只能读 env，所以两侧必须先对齐。
// 默认关闭；打开方式 COGNIG_ECONOMICS=on（保鲜链 npm run verify:econ 即以打开态跑）。
if (normalizeEconomicsFlag()) log.info('[E1] 经济模块已打开（COGNIG_ECONOMICS），econ:*/economics:* 通道将注册');
else log.info('[E1] 经济模块已下线（默认），econ:*/economics:* 通道不注册');

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let _renderCrashCount = 0; // 渲染进程崩溃自愈计数（防重载风暴，成功加载后归零）
let _quitBackupAttempted = false; // W4-3：退出备份仅触发一次

// R61：启动失败弹窗要显示的三个绝对路径。**每次都现取**，不缓存——A2 重定向与 A1 搬迁
// 都会在启动早期改写 userData，缓存下来的值会把现场引到一个根本没在用的目录去找证据。
function currentStartupPaths(): { userDataDir: string; logFile: string; dbPath: string } {
  let userDataDir = '(未知)';
  let logFile = '(未知)';
  let dbPath = '(未知)';
  try { userDataDir = app.getPath('userData'); } catch { /* ready 之前极端情况下取不到 */ }
  try { logFile = getLogFilePath(); } catch { /* 同上 */ }
  try { dbPath = getDatabasePath(); } catch { /* 同上 */ }
  return { userDataDir, logFile, dbPath };
}

// ── A1：产品身份 + userData 一次性搬迁（必须最先做）─────────────────────────
// setAppUserModelId 必须在任何窗口创建之前：Windows 用 AppUserModelID 决定"这个窗口属于
// 哪个应用"，不设置时开发态会归到 electron.exe，任务栏显示 Electron 图标、固定到任务栏
// 也固定错对象。ID 与 package.json 的 build.appId 单一来源，不在两处硬编码。
//
// 紧接着做 userData 搬迁，且必须在 `WINDOW_STATE_FILE` 计算、`applySandboxRedirectAtStartup()`
// 以及 database/logger/ml-paths 任何一个被 require **之前**——
// 它们都在模块顶层就把路径解析好了，晚一步就晚了。
{
  const appUserModelId = resolveAppUserModelId();
  if (appUserModelId) app.setAppUserModelId(appUserModelId);
  else log.warn('[A1] 未能从 package.json 读到 appId（开发态 build.appId 或打包态注入字段均缺失），跳过 setAppUserModelId（任务栏图标可能归错应用）');

  // 冒烟/沙箱走的是独立 userData，与老目录搬迁无关，跳过以免把冒烟目录当成"新目录已存在"。
  if (!process.env.GZT_SMOKE_USERDATA && process.env.GZT_SMOKE !== '1') {
    // A2/A1 的失败都必须**中止启动**，但同样必须让用户**看见原因**：静默崩溃和静默开空库
    // 一样糟——用户不知道数据其实好好地待在配置路径或旧目录里，只会以为数据没了。
    // showErrorBox 在 app ready 之前即可用，正好覆盖这段极早期的失败。
    try {
      // A2：数据目录配置必须在 A1 旧目录搬迁**之前**生效——搬迁的目标应当是"实际存数据的地方"。
      const dataLoc = applyConfiguredDataDirAtStartup();
      if (dataLoc.reason === 'redirected') {
        log.info(`[A2] 数据目录已按配置重定向：${dataLoc.dataDir}（默认目录 ${dataLoc.defaultDir}）`);
      }
      // R66：把「最终生效的数据目录」写成卸载器能直接读的一行纯文本。
      // 必须在 A2 重定向之后：在那之前写会把默认目录当成数据目录记下来。
      writeUninstallDataDirHint(dataLoc.defaultDir, dataLoc.dataDir);

      const migration = migrateLegacyUserDataDir();
      if (migration.migrated) {
        log.info(`[A1] 用户数据目录已搬迁：${migration.legacyPath} → ${migration.targetPath}`
          + (migration.skipped.length > 0 ? `（目标已存在同名项，跳过：${migration.skipped.join('、')}）` : ''));
      } else if (migration.reason === 'target_in_use') {
        log.warn(`[A1] 新旧用户数据目录各自都有主库，按新目录启动、旧目录原样保留：${migration.legacyPath}`);
      } else if (migration.reason === 'legacy_residue') {
        // 已经搬过了的稳定终态：旧目录只剩非白名单残留（Cache 等），rmdir 删不掉而已。
        // 按 warn 打会让每次启动都像出了事，按 info 打是因为它仍是排障时的有用坐标。
        log.info(`[A1] 用户数据已在新目录，旧目录只剩非应用数据残留（不影响启动）：${migration.legacyPath}`);
      }
    } catch (error) {
      const message = (error as Error).message || String(error);
      resumeLogStream();
      try { log.error(`[A2/A1] 数据目录解析失败，已中止启动：${message}`); } catch { /* 日志目录可能就是不可用的那个 */ }
      // R61：与数据库失败共用同一段可诊断文本——现场拿到的必须是路径，不是形容词。
      reportStartupFailure('无法定位数据目录，已中止启动', { stage: 'data_location', message }, currentStartupPaths());
      app.exit(1);
    }
  }
}

// ── 防止非聚焦 / 被遮挡窗口冻结合成帧与定时器（必须在 app ready 前设置）─────────
// 根因（CDP 实测确认）：登录后启动动画在 DOM 层已正常跑完并把遮罩置 display:none，
// 但当窗口未获 OS 焦点 / 被其他窗口遮挡时，Chromium 会暂停该渲染进程的合成帧输出，
// 屏幕便停留在"进度条"那一帧；用户点一下窗口（触发重绘 + 取得焦点）才"进得去"。
// 这三个开关从源头关闭：渲染进程后台化、被遮挡窗口后台化、定时器后台节流，
// 确保桌面工控应用的画面始终实时刷新（比单窗口的 backgroundThrottling:false 更彻底）。
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-background-timer-throttling');

// ── H5 UI 冒烟支持：userData 重定向 ───────────────────────────────────────────
// 冒烟脚本（test/ui-smoke.js）通过 GZT_SMOKE_USERDATA 指定临时目录，使冒烟实例
// 用完全隔离的数据库。必须在 WINDOW_STATE_FILE 计算与 requestSingleInstanceLock
// 之前执行（单实例锁文件位于 userData 内，重定向后冒烟实例与生产实例互不冲突）。
if (process.env.GZT_SMOKE_USERDATA) {
  // Electron 43 在 ready 前调用 app.setPath('userData') 会阻塞 app.whenReady()。
  // UI 冒烟由 --user-data-dir 在 Electron 进程启动阶段完成隔离；这里仅保留
  // 标记，不能再重复改写 userData。
} else if (process.env.GZT_SMOKE !== '1') {
  // ── H6 训练沙箱模式：userData 级重定向（与冒烟正交，冒烟优先时跳过沙箱）──────
  // 必须同样在 WINDOW_STATE_FILE 计算与单实例锁之前执行：沙箱进程与生产进程使用
  // 不同的 userData（亦即不同的单实例锁文件），互不冲突；核心不变量"沙箱进程从不
  // 持有生产库路径"由此处的 userData 整体重定向保证。
  applySandboxRedirectAtStartup();
}
resumeLogStream();

// ── 窗口状态持久化 ─────────────────────────────────────────────────────────────
interface WindowState { width: number; height: number; x?: number; y?: number; maximized: boolean; }
const WINDOW_STATE_FILE = path.join(app.getPath('userData'), 'window-state.json');
const WINDOW_STATE_SAVE_DELAY_MS = 400;  // 防抖延迟，避免频繁写磁盘
let _windowStateSaveTimer: ReturnType<typeof setTimeout> | null = null;

function loadWindowState(): WindowState {
  try {
    const raw = fs.readFileSync(WINDOW_STATE_FILE, 'utf-8');
    const s = JSON.parse(raw) as WindowState;
    // 坐标合法性校验：防止多显示器拔屏后窗口跑出可见区域
    if (typeof s.width === 'number' && typeof s.height === 'number') {
      if (typeof s.x === 'number' && typeof s.y === 'number') {
        const displays = screen.getAllDisplays();
        const visible = displays.some(d => {
          const b = d.bounds;
          return s.x! >= b.x - 50 && s.y! >= b.y - 50
              && s.x! < b.x + b.width - 50 && s.y! < b.y + b.height - 50;
        });
        if (!visible) { s.x = undefined; s.y = undefined; }
      }
      return s;
    }
  } catch { /* 文件不存在或解析失败，使用默认值 */ }
  return { width: 1440, height: 900, maximized: false };
}

// 实际写盘（同步）：最大化时保存还原尺寸，用 getNormalBounds()。
function _writeWindowState(win: BrowserWindow): void {
  try {
    if (win.isDestroyed()) return;
    const maximized = win.isMaximized();
    const b = maximized ? win.getNormalBounds() : win.getBounds();
    const state: WindowState = { width: b.width, height: b.height, x: b.x, y: b.y, maximized };
    fs.writeFileSync(WINDOW_STATE_FILE, JSON.stringify(state), 'utf-8');
  } catch { /* 写入失败静默忽略 */ }
}

// 防抖保存：用于 resize / move / maximize 等高频事件，避免频繁写磁盘。
function saveWindowState(win: BrowserWindow): void {
  if (_windowStateSaveTimer) clearTimeout(_windowStateSaveTimer);
  _windowStateSaveTimer = setTimeout(() => _writeWindowState(win), WINDOW_STATE_SAVE_DELAY_MS);
}

// 同步保存：用于 close / 退出路径——进程随后可能立即结束，不能依赖防抖 setTimeout
// （否则 tray_on_close=exit 或真正 Quit 时，最后一次尺寸/最大化状态会丢失）。
function saveWindowStateSync(win: BrowserWindow): void {
  if (_windowStateSaveTimer) { clearTimeout(_windowStateSaveTimer); _windowStateSaveTimer = null; }
  _writeWindowState(win);
}

// ── 单实例锁：阻止多开 ────────────────────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // 已有实例在运行，直接退出
  app.quit();
} else {
  // 第二个实例启动时，激活并聚焦已有窗口
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ── 全局 EPIPE 防崩溃 ─────────────────────────────────────────────────────────
// 生产环境 stdout/stderr 管道断开后，Electron 的 replyWithError 调用 console.warn
// 会同步抛出 EPIPE（而非异步 error 事件），绕过流 error 监听器直接成为 uncaughtException。
// 方案一：包装 console 方法，在写入层拦截 EPIPE（最精准）
const _wrapForEpipe = (fn: (...a: any[]) => void) => function(this: any, ...a: any[]) {
  try { fn.apply(this, a); } catch (e: any) { if ((e as NodeJS.ErrnoException)?.code !== 'EPIPE') throw e; }
};
console.warn  = _wrapForEpipe(console.warn.bind(console));
console.log   = _wrapForEpipe(console.log.bind(console));
console.error = _wrapForEpipe(console.error.bind(console));
// 方案二：流层兜底（某些路径仍走异步 error 事件）
process.stdout.on('error', (err: NodeJS.ErrnoException) => { if (err.code !== 'EPIPE') throw err; });
process.stderr.on('error', (err: NodeJS.ErrnoException) => { if (err.code !== 'EPIPE') throw err; });
// ── #B3-8 崩溃落盘：把未捕获异常 / 未处理 Promise 拒绝写入 userData/logs/main-error.log ──
// 此前 uncaughtException 仅静默 EPIPE、其余直接 re-throw 弹原生框即退出，不留任何可回溯证据，
// 导致「软件突然闪退」无从排查。现在在 re-throw（保持原崩溃行为）之前先把时间+栈追加落盘。
function appendCrashLog(kind: string, err: unknown): void {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const e = err as Error | NodeJS.ErrnoException | undefined;
    const line =
      `\n===== ${new Date().toISOString()} · ${kind} =====\n` +
      `message: ${(e && (e as Error).message) || String(err)}\n` +
      `stack: ${(e && (e as Error).stack) || '(no stack)'}\n`;
    fs.appendFileSync(path.join(logDir, 'main-error.log'), line, 'utf8');
  } catch { /* 落盘失败不得反过来引发新的崩溃 */ }
}

// 方案三：最终兜底 —— 任何漏网的 EPIPE uncaughtException 一律静默忽略
process.on('uncaughtException', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') return; // 静默：管道断开不是真正的错误
  appendCrashLog('uncaughtException', err);
  // 非 EPIPE 的未处理异常：重新抛出让 Electron 弹出原生错误框（保持既有崩溃行为，仅多了落盘）
  throw err;
});

// 未处理的 Promise 拒绝：不直接崩溃，但落盘留证（异步链路的静默失败往往是闪退诱因）
process.on('unhandledRejection', (reason: unknown) => {
  appendCrashLog('unhandledRejection', reason);
});

// ── 创建共享上下文实例 ────────────────────────────────────────────────────────
const ctx = createIpcContext();

function createWindow(): void {
  const ws = loadWindowState();

  // 问题#2：消除「亮色用户登录页出现前先闪一下深色」。
  // 原生窗口 backgroundColor 此前写死深色 #12151C，亮色主题用户在 show() 合成首帧前
  // 会看到这一帧深色底。改为按上次保存的主题设置（DB settings.theme）动态取色，
  // 与 index.html 预判脚本对 body 应用的主题一致 → 原生底色与首帧同色，杜绝闪屏。
  let _startupBg = '#12151C';
  try {
    const { settingsRepository } = require('../repositories/settings-repository') as typeof import('../repositories/settings-repository');
    const sharedTheme = getSharedUiPreference('theme');
    const legacyTheme = (settingsRepository.get('theme') as string | null) || 'dark';
    const themePref = sharedTheme || (['dark', 'light', 'system'].includes(legacyTheme) ? legacyTheme : 'dark');
    // U29 存量迁移：首次运行新版本时把当前模式旧 DB 主题写入共享白名单文件。
    if (!sharedTheme) setSharedUiPreference('theme', themePref);
    const useLight = themePref === 'light' || (themePref === 'system' && !nativeTheme.shouldUseDarkColors);
    _startupBg = useLight ? '#EFECE6' : '#12151C'; // 亮色暖灰基底 / 深色基底（与 styles.css --color-bg-base 对齐）
  } catch { /* DB 未就绪等情形：深色兜底，渲染层仍会异步应用真实主题 */ }

  mainWindow = new BrowserWindow({
    width:  ws.width,
    height: ws.height,
    ...(ws.x !== undefined && ws.y !== undefined ? { x: ws.x, y: ws.y } : {}),
    // 1366×768 / 150% 缩放时 workArea 约为 911×512 DIP；固定 1200×720 会令
    // 窗口超出工作区且无法缩回。下限保留可操作空间，同时允许该标准工控终端完整落窗。
    minWidth: 800,
    minHeight: 480,
    title: '工智策 - 化工工艺智能决策客户端',
    // A1：打包态从 resources/ 取实体文件，不依赖 asar 内读取。
    icon: resolveAssetPath(path.join('img', 'gongzhice_windows_icon.ico')),
    autoHideMenuBar: true,
    frame: false,
    // 问题#1：消除登录页出现前的暗色空窗闪烁。
    // 不设 show:false 时窗口以默认状态立即可见（先是空白无框窗 → 再加载内容 → did-finish-load 二次 show），
    // 表现为"暗色页面闪一下"。改为创建即隐藏 + 首帧绘制完成（ready-to-show）才显示，
    // 并预置与当前主题一致的底色（见上方 _startupBg），杜绝任何中间态空窗与深色闪屏。
    show: false,
    backgroundColor: _startupBg,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
      // 桌面工控应用：窗口失焦/被遮挡时不节流定时器与渲染，
      // 否则启动动画的 setTimeout 链会被 Chromium 后台节流卡住（表现为"要点一下才继续"）
      backgroundThrottling: false,
    },
  });

  // 恢复最大化状态（必须在 loadFile 之后，否则部分系统上可能闪烁）
  mainWindow.loadFile(path.join(__dirname, '..', '..', 'src', 'renderer', 'index.html'));

  // 恢复最大化状态（loadFile 之后执行，避免部分系统上的闪烁）
  if (ws.maximized) mainWindow.maximize();

  // 首帧绘制完成才显示窗口（配合 show:false + backgroundColor），消除空窗闪烁；
  // 主动取得焦点：确保启动/登录动画期间窗口处于前台聚焦态，触发合成器持续输出帧，
  // 避免"DOM 已更新但屏幕停在进度条那一帧"。
  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); }
  });
  // 兜底：极少数环境 ready-to-show 可能不触发，用 did-finish-load 保证窗口最终一定可见。
  mainWindow.webContents.once('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) { mainWindow.show(); mainWindow.focus(); }
  });

  // ── 导航加固（纵深防御）─────────────────────────────────────────────────────
  // 本应用是单窗口本地页面（file:// 加载 index.html），SPA 路由全在内存、从不真实跳转，
  // 也从不打开新窗口。若渲染层被注入（如某处漏 escapeHtml），下面两道闸阻止攻击者：
  //   ① setWindowOpenHandler → 一律 deny：杜绝 window.open / target=_blank 弹出无沙箱新窗；
  //   ② will-navigate → 只放行应用入口文件本身（P1-3：此前仅校验 file:// 协议，任意本地
  //      HTML 都可跳转，扩大了 preload/会话 API 被滥用与浏览器外发的攻击面）；其余全部拦截 + 审计。
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const _appEntryHtml = path.join(__dirname, '..', '..', 'src', 'renderer', 'index.html');
  const _normPath = (p: string): string => {
    try { return fs.realpathSync.native(p).toLowerCase(); } catch { return path.resolve(p).toLowerCase(); }
  };
  const _entryNorm = _normPath(_appEntryHtml);
  const denyUnexpectedNavigation = (e: Electron.Event, url: string): void => {
    let allowed = false;
    try {
      if (url.startsWith('file://')) {
        // fileURLToPath 只取文件路径，忽略 query/hash（内存路由的 #/... 不触发 will-navigate）。
        const targetPath = fileURLToPath(url);
        if (_normPath(targetPath) === _entryNorm) allowed = true;
      }
    } catch { allowed = false; }
    if (!allowed) {
      e.preventDefault();
      log.warn(`[Nav] 已拦截非入口导航: ${url.slice(0, 120)}`);
    }
  };
  mainWindow.webContents.on('will-navigate', denyUnexpectedNavigation);
  mainWindow.webContents.on('will-redirect', denyUnexpectedNavigation);

  // ── 渲染进程崩溃自愈 ────────────────────────────────────────────────────────
  // 此前渲染进程崩溃只会白屏、需用户手动重启。现落盘留证 + 自动重载首页；
  // 用计数器防"崩溃→重载→再崩溃"风暴，超过 3 次放弃自愈（白屏但已留日志）。
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    appendCrashLog('render-process-gone', new Error(details?.reason || 'unknown'));
    if (details?.reason !== 'clean-exit' && _renderCrashCount < 3 && mainWindow && !mainWindow.isDestroyed()) {
      _renderCrashCount++;
      try { mainWindow.reload(); } catch { /* ignore */ }
    }
  });
  // 成功加载后归零计数（每次 did-finish-load 都重置，区别于上方 once 的首帧显示逻辑）。
  mainWindow.webContents.on('did-finish-load', () => { _renderCrashCount = 0; });

  // ── 窗口状态保存事件：resize / move / maximize / unmaximize ─────────────────
  const _saveState = () => { if (mainWindow) saveWindowState(mainWindow); };
  mainWindow.on('resize',      _saveState);
  mainWindow.on('move',        _saveState);
  mainWindow.on('maximize',    _saveState);
  mainWindow.on('unmaximize',  _saveState);

  mainWindow.on('close', (e) => {
    // 关闭前最后保存一次：必须同步落盘（退出路径不能依赖防抖 timer，否则状态丢失）
    if (mainWindow) {
      saveWindowStateSync(mainWindow);
    }
    if (!ctx.getIsQuitting()) {
      // 读取用户设置：tray_on_close=exit 则直接退出，默认最小化到托盘
      let trayOnClose = 'minimize';
      try {
        const { settingsRepository } = require('../repositories/settings-repository') as typeof import('../repositories/settings-repository');
        trayOnClose = (settingsRepository.get('tray_on_close') as string | null) ?? 'minimize';
      } catch { /* default */ }
      if (trayOnClose === 'exit') {
        ctx.setIsQuitting(true);
        return;
      }
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    setMainWindow(null);
  });

  // 同步到 ipc-context 共享状态
  setMainWindow(mainWindow);

  mqInit(mainWindow); // 初始化后台队列管理器
}

function createTray(): void {
  // Q2：托盘使用 32px 图标，HiDPI 显示更清晰
  const iconPath = resolveAssetPath(path.join('img', 'png', 'gongzhice_icon_32.png'));
  try {
    tray = new Tray(iconPath);
  } catch {
    try {
      tray = new Tray(nativeImage.createEmpty());
    } catch {
      tray = null;
      return; // 托盘在当前环境不可用，静默跳过
    }
  }
  tray.setToolTip('工智策');
  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示',
      click: () => { mainWindow?.show(); },
    },
    {
      label: '锁定',
      click: () => {
        setIsAuthenticated(false);
        mainWindow?.show();
        mainWindow?.webContents.send('app:lock');
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => { setIsQuitting(true); app.quit(); },
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('click', () => { mainWindow?.show(); });
}

function createAppMenu(): void {
  const isProd = !process.env['ELECTRON_IS_DEV'];
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '应用',
      submenu: [
        {
          label: '关于工智策',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: '关于工智策',
              message: `工智策 ${PRODUCT_VERSION_LABEL}`,
              detail: '当前正式产品版本如上。V5.5 为研发任务战线代号，不代表正式发布版本。',
            });
          },
        },
        { type: 'separator' },
        { label: '隐藏到托盘', accelerator: 'CmdOrCtrl+W', click: () => { mainWindow?.hide(); } },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', click: () => { setIsQuitting(true); app.quit(); } },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', accelerator: 'CmdOrCtrl+Z', role: 'undo' },
        { label: '重做', accelerator: 'Shift+CmdOrCtrl+Z', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', accelerator: 'CmdOrCtrl+X', role: 'cut' },
        { label: '复制', accelerator: 'CmdOrCtrl+C', role: 'copy' },
        { label: '粘贴', accelerator: 'CmdOrCtrl+V', role: 'paste' },
        { label: '全选', accelerator: 'CmdOrCtrl+A', role: 'selectAll' },
      ],
    },
    ...(!isProd ? [{
      label: '开发',
      submenu: [
        { label: '开发者工具', accelerator: 'F12', role: 'toggleDevTools' as const },
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', role: 'reload' as const },
      ],
    }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── 应用生命周期 ──────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  // Z1（2026-09-29 装机实测）：没拿到单实例锁时上面只调了 `app.quit()`——它是异步的，ready 照样会触发。
  // 此前第二个实例因此把整套启动跑了一遍（DB 健康快照、迁移检查、拉起自己的 ML 侧车），
  // 把正在使用的那个实例的侧车挤掉：用户在应用开着时再点一次快捷方式，模型治理页就变成「服务离线」。
  // 第二个实例只负责把已有窗口唤到前台（second-instance 事件），这里什么都不做。
  if (!gotLock) return;
  // V6.7 J3：**建库之前**问一次"这台机器怎么用"。必须在 bootstrapApp() 之前——
  // 随包演示语料植入与演示种子都在它里面，等窗口起来再问已经晚了。
  // 只在全新库 + 没给 COGNIG_RUNTIME_MODE + 非冒烟/沙箱时出现；用户选择退出则不建库。
  // V6.8 S2-4（R19）：客户只有正式模式——干净客户包首启不问、固定 PRODUCTION；沙盘新库固定 DEMO。
  // 只有未打包 / 内部功能测试包才走下面的首启询问（研发 / 正式二元对照测试要用）。
  applyAutomaticFirstRunMode();
  if (shouldPromptFirstRunMode() && promptFirstRunMode() === null) {
    app.quit();
    return;
  }

  if (!bootstrapApp()) {
    // R61：不再只丢一句结论。失败阶段、错误原文、数据目录与日志文件路径必须同时给到
    // 现场——这四项缺任何一项，实施人员都只能把弹窗原话转述回来，无法自助取证。
    const failure: StartupFailure = getLastBootstrapFailure()
      || { stage: 'init_database', message: '未捕获到错误详情（请查看日志文件）' };
    reportStartupFailure('工智策启动失败', failure, currentStartupPaths());
    app.quit();
    return;
  }

  createAppMenu();
  createWindow();
  // UI 冒烟实例不建托盘：冒烟进程用完即杀，残留托盘图标会污染桌面，
  // 且托盘与生产实例共用同一图标资源，容易让人误以为生产实例还在运行。
  // 与 bootstrap.ts 中 GZT_SMOKE=1 跳过 ML 服务启动是同一约定。
  if (process.env.GZT_SMOKE !== '1') createTray();

  // V6.7 K5：空闲自动锁屏。`auto_lock_minutes` 这个设置项此前是死的——界面有、能存、
  // 有取值校验，但全仓库无人读取。K1 放宽逐操作二次验证之后，"人离开工位"这条风险
  // 需要由它来接住，因此这里把它接上。冒烟实例同样跳过：冒烟不登录，接了也不会触发，
  // 但留个计时器徒增噪声。
  if (process.env.GZT_SMOKE !== '1') {
    startIdleLockWatcher({
      readMinutes: () => {
        try {
          const { settingsRepository } = require('../repositories/settings-repository') as
            typeof import('../repositories/settings-repository');
          // app_settings.setting_value 非空；只有真正缺行才采用界面默认 30。
          // 保持原数字转换（包括旧库 '01' 等已生效短时限），损坏值仍由 K5 判定。
          const configured = settingsRepository.get(AUTO_LOCK_SETTING_KEY);
          return configured === null ? 30 : Number(configured);
        } catch {
          // 库还没就绪或读失败：保留 K5 不锁语义，区别于成功读取且缺行。见 idle-lock.ts 对归一化的说明。
          return 0;
        }
      },
      isAuthenticated: () => getIsAuthenticated(),
      lock: (reason: IdleLockReason) => {
        const actor = getCurrentUser();
        setIsAuthenticated(false);
        mainWindow?.webContents.send('app:lock');
        try {
          const { auditRepository } = require('../repositories/audit-repository') as
            typeof import('../repositories/audit-repository');
          auditRepository.writeAuditLog({
            action_code: 'SESSION_AUTO_LOCKED',
            action_target_type: 'session',
            operator_name: actor ? (actor.display_name || actor.username) : '',
            detail_json: JSON.stringify({ reason }),
          });
        } catch (error) {
          // 审计写不进去也必须已经锁上：锁屏是防护动作，不能因为留痕失败而不防护。
          log.error(`自动锁屏审计写入失败：${(error as Error).message}`);
        }
      },
    });
  }
  const { registerAllIpcHandlers } = require('./ipc/index') as typeof import('./ipc/index');
  registerAllIpcHandlers(ctx);
  // V6.9 I3b：上次没跑完的重算作业（改对应 / 撤销后排的）在后台续跑
  (require('./rebind-scheduler') as typeof import('./rebind-scheduler')).kickRebindJobs();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      mainWindow?.show();
    }
  });
}).catch((err) => {
  log.error(`App initialization failed: ${err}`);
});

app.on('before-quit', (event) => {
  setIsQuitting(true);
  // W4-3：退出时触发最优努力备份（最多等 5s，完成后再 app.exit）
  if (!_quitBackupAttempted) {
    _quitBackupAttempted = true;
    const triggered = scheduleQuitBackup(() => {
      stopMlService();
      closeDatabase();
      tray?.destroy();
      app.exit(0);
    });
    if (triggered) {
      event.preventDefault(); // 暂停退出，等待备份回调
      return;
    }
  }
  stopMlService(); // 优雅关闭 ML 服务（无备份或备份已完成时）
});

app.on('window-all-closed', () => {
  if (ctx.getIsQuitting()) {
    closeDatabase();
    tray?.destroy();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  }
});
