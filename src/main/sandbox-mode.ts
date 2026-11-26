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
import crypto from 'crypto';
import Database from 'better-sqlite3';
import { writeSandboxLicenseSeed } from './sandbox-license-seed';

// 模块加载时捕获——此刻尚未发生沙箱重定向。UI 冒烟显式 userData 隔离优先，
// 避免测试进程读写真实用户的共享主题文件。
const REAL_USERDATA = process.env.GZT_SMOKE_USERDATA
  ? path.resolve(process.env.GZT_SMOKE_USERDATA)
  : app.getPath('userData');
const FLAG_FILE = path.join(REAL_USERDATA, '.sandbox-active');
const WIPE_PENDING_FILE = path.join(REAL_USERDATA, '.sandbox-wipe-pending');
const SANDBOX_DIR = path.join(REAL_USERDATA, 'sandbox');
const SHARED_UI_PREFS_FILE = path.join(REAL_USERDATA, 'shared-ui-preferences.json');

type SharedUiPreferences = {
  theme?: 'dark' | 'light' | 'system';
};

let _sandboxActive = false;
let productionDataDir: string | undefined;

/** 真实（生产）userData 根目录——永不随重定向变化 */
export function getRealUserDataDir(): string { return REAL_USERDATA; }
/** 沙箱目录（`<realUserData>/sandbox/`） */
export function getSandboxDir(): string { return SANDBOX_DIR; }
/** 当前进程是否运行在沙箱模式 */
export function isSandboxActive(): boolean { return _sandboxActive; }

/** 正常/沙箱共享的纯 UI 偏好；业务配置仍留在各自隔离的数据库中。 */
export function getSharedUiPreference(key: keyof SharedUiPreferences): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(SHARED_UI_PREFS_FILE, 'utf-8')) as SharedUiPreferences;
    const value = parsed && parsed[key];
    if (key === 'theme' && (value === 'dark' || value === 'light' || value === 'system')) return value;
  } catch { /* 文件不存在或损坏时安全回退到当前模式旧设置 */ }
  return null;
}

export function setSharedUiPreference(key: keyof SharedUiPreferences, value: string): void {
  if (key !== 'theme' || !['dark', 'light', 'system'].includes(value)) {
    throw new Error('不支持的共享界面偏好');
  }
  let current: SharedUiPreferences = {};
  try { current = JSON.parse(fs.readFileSync(SHARED_UI_PREFS_FILE, 'utf-8')) as SharedUiPreferences; } catch { /* 首次写入 */ }
  const next: SharedUiPreferences = { ...current, theme: value as SharedUiPreferences['theme'] };
  const tmp = `${SHARED_UI_PREFS_FILE}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
    // copyFileSync 在 Windows 上可覆盖既有目标；内容先完整落到临时文件，损坏时读取侧安全回退。
    fs.copyFileSync(tmp, SHARED_UI_PREFS_FILE);
  } finally {
    try { if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true }); } catch { /* 不覆盖原错误 */ }
  }
}

/**
 * 必须在 index.ts 顶部、WINDOW_STATE_FILE 计算与 requestSingleInstanceLock 之前调用，
 * 且当 GZT_SMOKE_USERDATA 已设置时跳过（冒烟测试隔离优先，两者正交）。
 *  1) 生产模式启动：完成上一次"退出沙箱并清空"遗留的 wipe-pending。
 *  2) 沙箱模式启动：把 userData 重定向到沙箱目录。
 */
export function applySandboxRedirectAtStartup(): void {
  productionDataDir = app.getPath('userData');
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

function assertManagedSandboxPath(target: string): void {
  const root = path.resolve(REAL_USERDATA);
  const resolved = path.resolve(target);
  if (resolved === root || path.dirname(resolved) !== root) {
    throw new Error('沙箱暂存路径越界，已阻断操作');
  }
}

const MAIN_COUNT_TABLES = ['analysis_tasks', 'recommendations', 'execution_feedbacks'];
const ARCHIVE_COUNT_TABLES = ['archived_audit_logs', 'archived_context_snapshots'];

function databaseCounts(db: Database.Database, tables: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  for (const table of tables) {
    if (exists.get(table)) {
      counts[table] = Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    }
  }
  return counts;
}

function verifyDatabaseSnapshot(filePath: string, expected: Record<string, number>): void {
  const snapshot = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const quickCheck = String(snapshot.pragma('quick_check', { simple: true }) || '');
    if (quickCheck.toLowerCase() !== 'ok') throw new Error(`数据库完整性检查失败：${quickCheck || 'unknown'}`);
    const actual = databaseCounts(snapshot, Object.keys(expected));
    for (const [table, count] of Object.entries(expected)) {
      if (actual[table] !== count) throw new Error(`${table} 行数核验失败（生产 ${count}，沙箱 ${actual[table] ?? 0}）`);
    }
  } finally {
    snapshot.close();
  }
}

/**
 * 用 SQLite 在线备份取得 WAL 一致快照，在临时目录完成完整性与关键表计数核验后
 * 才原子替换既有沙箱。任何关键步骤失败都会保留旧沙箱并向调用方抛错。
 */
export async function cloneProductionToSandbox(): Promise<void> {
  // 懒加载避免启动重定向阶段形成 database 循环依赖。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const dbmod = require('./database') as typeof import('./database');
  const mainDb = dbmod.getDatabase();
  const archiveDb = dbmod.getArchiveDatabase();
  const mainExpected = databaseCounts(mainDb, MAIN_COUNT_TABLES);
  const archiveExpected = databaseCounts(archiveDb, ARCHIVE_COUNT_TABLES);

  const nonce = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const stageDir = path.join(REAL_USERDATA, `.sandbox-stage-${nonce}`);
  const previousDir = path.join(REAL_USERDATA, `.sandbox-previous-${nonce}`);
  assertManagedSandboxPath(stageDir);
  assertManagedSandboxPath(previousDir);
  assertManagedSandboxPath(SANDBOX_DIR);

  let previousMoved = false;
  fs.mkdirSync(stageDir, { recursive: false });
  try {
    const mainTarget = path.join(stageDir, 'chemical-decision.db');
    const archiveTarget = path.join(stageDir, 'chemical-decision-archive.db');
    await mainDb.backup(mainTarget);
    await archiveDb.backup(archiveTarget);

    const mlSrc = path.join(productionDataDir ?? app.getPath('userData'), 'ml');
    if (fs.existsSync(mlSrc)) fs.cpSync(mlSrc, path.join(stageDir, 'ml'), { recursive: true, errorOnExist: false });

    verifyDatabaseSnapshot(mainTarget, mainExpected);
    verifyDatabaseSnapshot(archiveTarget, archiveExpected);

    if (fs.existsSync(SANDBOX_DIR)) {
      fs.renameSync(SANDBOX_DIR, previousDir);
      previousMoved = true;
    }
    try {
      fs.renameSync(stageDir, SANDBOX_DIR);
    } catch (swapError) {
      if (previousMoved && !fs.existsSync(SANDBOX_DIR) && fs.existsSync(previousDir)) {
        fs.renameSync(previousDir, SANDBOX_DIR);
        previousMoved = false;
      }
      throw swapError;
    }
    if (previousMoved && fs.existsSync(previousDir)) {
      try { fs.rmSync(previousDir, { recursive: true, force: true }); } catch { /* 新沙箱已核验并切换，旧副本稍后清理 */ }
    }
  } catch (error) {
    try { if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* 保留原错误 */ }
    throw new Error(`生产数据克隆失败，未进入沙箱：${(error as Error).message}`);
  }
}

/**
 * 进入沙箱模式：写标记（可选先克隆生产数据）。仅生产模式可调用。
 * 调用方负责随后重启（app.relaunch + quit）。
 */
export async function enterSandbox(opts: { cloneProduction?: boolean }): Promise<void> {
  if (_sandboxActive) throw new Error('已在沙箱模式中');
  if (opts.cloneProduction) await cloneProductionToSandbox();
  else {
    fs.mkdirSync(SANDBOX_DIR, { recursive: true });
    // V6.8 S2-4：沙盘新库是空库、沙盘内又禁止导入许可证——把生产库当前的许可证作为一次性种子带过去，
    // 沙盘首次建库后由 applySandboxLicenseSeed 重新验签再导入。复制生产库的沙盘（上面一支）库里本来就有，不需要。
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { settingsRepository } = require('../repositories/settings-repository') as typeof import('../repositories/settings-repository');
      writeSandboxLicenseSeed(SANDBOX_DIR, settingsRepository.get('license_file'));
    } catch { /* 读不到生产库许可证就不带：沙盘仍可用，只是没有授权上下文 */ }
  }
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
