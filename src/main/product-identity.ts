/**
 * V6.4 A1：产品身份的**唯一事实源**。
 *
 * 此前 Windows 任务栏图标不对、开发态与安装态的 userData 目录不一致，根子在于"这个产品
 * 叫什么"散在三处各说各话：`package.json.name`（英文包名）、`build.appId`、以及界面上的
 * 中文产品名。Windows 靠 AppUserModelID 把窗口归到某个应用上，没有显式设置时开发态会
 * 归到 electron.exe，任务栏自然显示 Electron 的图标、固定到任务栏也固定错对象。
 *
 * 这里把 appId 从 `package.json` 的 `build.appId` **读出来**而不是再抄一遍——两处硬编码
 * 迟早对不上，而对不上的表现（图标偶尔正确、固定后又变回去）极难归因。
 */
import { app } from 'electron';
import path from 'path';
import fs from 'fs';

/** 迁移前的 userData 目录名（= 迁移前 `app.getName()` 的取值，即 package.json 的 name）。 */
export const LEGACY_USER_DATA_DIR_NAME = 'chemical-process-decision-client';

function readPackageJson(): Record<string, unknown> {
  // 打包态 package.json 在 asar 内，`app.getAppPath()` 指向 asar 根，fs 可直接读。
  const candidates = [
    path.join(app.getAppPath(), 'package.json'),
    path.join(__dirname, '..', '..', 'package.json'),
  ];
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf-8');
      return JSON.parse(raw) as Record<string, unknown>;
    } catch { /* 试下一个候选 */ }
  }
  return {};
}

/**
 * AppUserModelID：与 `package.json` 的 `build.appId` 同源。
 * 读不到时**不编一个**——返回 null 让调用方跳过设置并记日志，编一个 ID 会让
 * 开发态和安装态被 Windows 当成两个不同应用，比不设置更难排查。
 */
export function resolveAppUserModelId(): string | null {
  const pkg = readPackageJson();
  const build = pkg.build as { appId?: unknown } | undefined;
  const appId = build && typeof build.appId === 'string' ? build.appId.trim() : '';
  return appId || null;
}

/** 产品显示名：`productName` 优先，回退 `name`。userData 目录名由它决定。 */
export function resolveProductName(): string {
  const pkg = readPackageJson();
  const productName = typeof pkg.productName === 'string' ? pkg.productName.trim() : '';
  const name = typeof pkg.name === 'string' ? pkg.name.trim() : '';
  return productName || name;
}

export interface UserDataMigrationResult {
  migrated: boolean;
  reason: 'no_legacy_dir' | 'target_exists' | 'same_path' | 'renamed';
  legacyPath: string;
  targetPath: string;
}

export class UserDataMigrationError extends Error {
  readonly errorCode = 'USER_DATA_MIGRATION_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'UserDataMigrationError';
  }
}

/**
 * A1：userData 目录一次性搬迁。
 *
 * 加上 `productName: "工智策"` 之后，`app.getPath('userData')` 从
 * `%APPDATA%\chemical-process-decision-client` 变成 `%APPDATA%\工智策`。主库、日志、
 * ML 模型目录、备份信任锚、`window-state.json` **全在里面**。不搬的话，老用户升级后
 * 打开看到的是一个全新空库——现象是"我的数据全没了"，而磁盘上其实一个字节都没丢，
 * 这种故障最伤信任，也最容易被误判成数据损坏。
 *
 * 必须在**任何 userData 消费者被 require 之前**调用（database / logger / ml-paths /
 * backup-trust-service / sandbox-mode 都在模块顶层就解析路径）。
 *
 * 三种情形：
 *   · 旧目录不存在  → 全新安装，无事可做；
 *   · 新目录已存在  → 已经迁过（或用户已在新目录用起来了），**不动旧目录**，按新目录启动；
 *   · 旧有新无      → `renameSync` 整体搬迁（同盘符是原子的，不会搬到一半）。
 *
 * 失败必须抛出并中止启动：静默落到空库就是上面说的那种最伤人的故障。
 */
export function migrateLegacyUserDataDir(): UserDataMigrationResult {
  const targetPath = app.getPath('userData');
  const legacyPath = path.join(app.getPath('appData'), LEGACY_USER_DATA_DIR_NAME);
  const base: Omit<UserDataMigrationResult, 'migrated' | 'reason'> = { legacyPath, targetPath };

  if (path.resolve(legacyPath) === path.resolve(targetPath)) {
    return { migrated: false, reason: 'same_path', ...base };
  }
  if (!fs.existsSync(legacyPath)) {
    return { migrated: false, reason: 'no_legacy_dir', ...base };
  }
  if (fs.existsSync(targetPath)) {
    // 两者都在：不合并、不覆盖。合并两个库没有正确答案，交给人判断比替人做主安全。
    return { migrated: false, reason: 'target_exists', ...base };
  }
  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.renameSync(legacyPath, targetPath);
  } catch (error) {
    throw new UserDataMigrationError(
      `用户数据目录迁移失败：无法把 ${legacyPath} 搬到 ${targetPath}（${(error as Error).message}）。`
      + '已中止启动以免落到空库——你的数据仍在原目录，一个字节都没丢。'
      + '请关闭所有本程序实例后重试；若仍失败，可手工把该目录改名为新路径再启动。',
    );
  }
  return { migrated: true, reason: 'renamed', ...base };
}

/**
 * A1：图标等静态资源的路径解析。
 *
 * 打包后 `__dirname` 落在 `app.asar` 内部。`BrowserWindow` 的 icon 尚可从 asar 读，
 * 但 `Tray`/`nativeImage.createFromPath` 从 asar 读在 Windows 上并不可靠——表现是托盘
 * 图标空白、任务栏回退到 Electron 默认图标，而这类现象又极易被 Windows 的图标缓存
 * 掩盖成"时好时坏"。故打包态一律走 `extraResources` 落到 `resources/` 的实体文件。
 *
 * @param relative 相对仓库根的路径，如 `img/gongzhice_windows_icon.ico`
 */
export function resolveAssetPath(relative: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, relative)
    : path.join(__dirname, '..', '..', relative);
}
