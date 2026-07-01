/**
 * H6 训练沙箱模式 — userData 级隔离（320 条污染事故的产品化教训）
 *
 * 核心不变量：沙箱进程从不持有生产库路径。
 *   实现手段——在 app.whenReady 之前、任何路径计算/单实例锁之前，按"沙箱标记文件"
 *   把 **userData 整体**重定向到 `<realUserData>/sandbox/`。一刀切隔离 DB / ML 数据池 /
 *   few-shot / 备份等全部落在 userData 下的产物，杜绝漏改某条路径导致测试数据直写生产库。
 *
 * 切换方式 = 重启进入（不做进程内热切换）：
 *   - 进入沙箱：写标记文件 → 重启 → 启动时检测到标记 → 重定向 userData。
 *   - 退出沙箱：删标记文件 → 重启 → 启动时无标记 → 回到生产 userData。
 *
 * "清空沙箱目录"采用 wipe-pending 标记（不能删正在运行进程占用的当前沙箱目录）：
 *   退出沙箱并勾选"清空"时，在真实 userData 根写 `.sandbox-wipe-pending` 标记并重启；
 *   下次以生产模式启动（无沙箱标记）时检测到该标记 → 此刻沙箱进程已完全退出、文件句柄
 *   全部释放 → 安全 rmSync 整个沙箱目录 → 删除 wipe-pending 标记。
 *
 * 本模块的静态依赖刻意只保留 electron(app)/path/fs，不静态依赖 database/服务层，
 * 以便任意服务（如 external-model-call-service）可安全 import 而不引入循环依赖。
 */
import { app } from 'electron';
import path from 'path';
import fs from 'fs';

// 模块加载时捕获——此刻尚未发生任何重定向，故这是真实的生产 userData 根目录。
const REAL_USERDATA = app.getPath('userData');
const FLAG_FILE = path.join(REAL_USERDATA, '.sandbox-active');
const WIPE_PENDING_FILE = path.join(REAL_USERDATA, '.sandbox-wipe-pending');
const SANDBOX_DIR = path.join(REAL_USERDATA, 'sandbox');

let _sandboxActive = false;

/** 真实（生产）userData 根目录——永不随重定向变化 */
export function getRealUserDataDir(): string { return REAL_USERDATA; }
/** 沙箱目录（`<realUserData>/sandbox/`） */
export function getSandboxDir(): string { return SANDBOX_DIR; }
/** 当前进程是否运行在沙箱模式 */
export function isSandboxActive(): boolean { return _sandboxActive; }

/**
 * 必须在 index.ts 顶部、WINDOW_STATE_FILE 计算与 requestSingleInstanceLock 之前调用，
 * 且当 GZT_SMOKE_USERDATA 已设置时跳过（冒烟测试隔离优先，两者正交）。
 *  1) 生产模式启动：完成上一次"退出沙箱并清空"遗留的 wipe-pending。
 *  2) 沙箱模式启动：把 userData 重定向到沙箱目录。
 */
export function applySandboxRedirectAtStartup(): void {
  // 1) 生产模式（无沙箱标记）下，若有 wipe-pending，清空沙箱目录。
  try {
    if (fs.existsSync(WIPE_PENDING_FILE) && !fs.existsSync(FLAG_FILE)) {
      try { fs.rmSync(SANDBOX_DIR, { recursive: true, force: true }); } catch { /* 忽略 */ }
      try { fs.rmSync(WIPE_PENDING_FILE, { force: true }); } catch { /* 忽略 */ }
    }
  } catch { /* 忽略 */ }

  // 2) 沙箱模式：重定向 userData。
  try {
    if (fs.existsSync(FLAG_FILE)) {
      fs.mkdirSync(SANDBOX_DIR, { recursive: true });
      app.setPath('userData', SANDBOX_DIR);
      _sandboxActive = true;
    }
  } catch { /* 忽略——重定向失败则保持生产模式，宁可不进沙箱也不静默串库 */ }
}

/** 对生产库做 WAL checkpoint，使主 .db 文件在文件级拷贝前为最新（懒加载 database 避免循环依赖） */
function checkpointProductionDb(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const dbmod = require('./database');
    try { dbmod.getDatabase().pragma('wal_checkpoint(FULL)'); } catch { /* 忽略 */ }
  } catch { /* 忽略 */ }
}

/** 文件级把生产数据克隆进沙箱目录（先 checkpoint） */
function cloneProductionToSandbox(): void {
  checkpointProductionDb();
  const dbFiles = [
    'chemical-decision.db',
    'chemical-decision-archive.db',
  ];
  for (const name of dbFiles) {
    const src = path.join(REAL_USERDATA, name);
    const dst = path.join(SANDBOX_DIR, name);
    try { if (fs.existsSync(src)) fs.copyFileSync(src, dst); } catch { /* 忽略单文件失败 */ }
  }
  // ML 数据池目录（递归拷贝）
  const mlSrc = path.join(REAL_USERDATA, 'ml');
  const mlDst = path.join(SANDBOX_DIR, 'ml');
  try {
    if (fs.existsSync(mlSrc)) fs.cpSync(mlSrc, mlDst, { recursive: true });
  } catch { /* 忽略——克隆 ML 数据池失败不阻断进入沙箱（沙箱可空池起步） */ }
}

/**
 * 进入沙箱模式：写标记（可选先克隆生产数据）。仅生产模式可调用。
 * 调用方负责随后重启（app.relaunch + quit）。
 */
export function enterSandbox(opts: { cloneProduction?: boolean }): void {
  if (_sandboxActive) throw new Error('已在沙箱模式中');
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  if (opts.cloneProduction) cloneProductionToSandbox();
  fs.writeFileSync(FLAG_FILE, new Date().toISOString(), 'utf-8');
}

/**
 * 退出沙箱模式：删标记。可选写 wipe-pending（下次生产启动时清空沙箱目录）。仅沙箱模式可调用。
 * 调用方负责随后重启。
 */
export function exitSandbox(opts: { wipeSandbox?: boolean }): void {
  if (!_sandboxActive) throw new Error('当前不在沙箱模式');
  try { fs.rmSync(FLAG_FILE, { force: true }); } catch { /* 忽略 */ }
  if (opts.wipeSandbox) {
    // 不能删除当前进程占用的沙箱目录（DB 句柄打开中），延迟到下次生产启动时清空。
    try { fs.writeFileSync(WIPE_PENDING_FILE, new Date().toISOString(), 'utf-8'); } catch { /* 忽略 */ }
  }
}
