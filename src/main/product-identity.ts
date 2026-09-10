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
 *
 * V6.5 R38 补充：打包态读不到 `build.appId`。electron-builder 在把 `package.json` 写进
 * asar 时会**无条件剥离 `build` 键**（`app-builder-lib` 的 `cleanupPackageJson` /
 * `ignoredPackageMetadataProperties` 硬编码在它自己的依赖里，本仓库没有开关能关掉），
 * 开发态直接读源码树上的 `package.json` 不受影响，打包态运行的是 asar 内被剥过的那份，
 * `build` 整段消失，此前的读法在打包态必然拿到 `undefined`。
 * 修法是靠 electron-builder 自带的 `build.extraMetadata`——它在剥离 `build` **之前**把内容
 * 深合并进正在打包的 `package.json`，且合并对象里的键不受剥离名单管——把 appId 顶格投影
 * 出来。`build.appId` 仍是 electron-builder 自己解析安装包标识（NSIS 注册表项等）唯一读的
 * 字段，`build.extraMetadata.appId` 只是同一个值为了在打包态的运行时 `package.json` 里
 * 存活而多开的一个投影，两个键都在 `package.json` 的 `build` 段里、彼此相邻，不是分裂到
 * 源码里的第二次手工抄写；`test/v64-a1-product-identity.js` 断言两者相等，防止未来只改一处。
 * 运行时读法相应变成两级：先按开发态读 `build.appId`，读不到再按打包态读顶格 `appId`
 * （只有打包态的 `package.json` 才会有这个顶格字段，开发态源码树上的 `package.json` 没有）。
 *
 * 配套的打包约定（原写在 `package.json` 的 `build.extraResources[0]._comment` 里，
 * 但 electron-builder 的 FileSet schema 不接受额外键，整个打包会在校验阶段直接失败，
 * 故挪到这里）：**图标必须落到 `resources/img/` 而不是留在 asar 内**——
 * Tray / nativeImage 从 asar 读图标在 Windows 上不可靠，表现为托盘图标空白，
 * 或任务栏图标回退到 Electron 默认图标。
 */
import { app } from 'electron';
import path from 'path';
import fs from 'fs';
import { MAIN_DB_FILE_NAME, moveDirectoryContents } from './user-data-layout';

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
 * 纯函数版本：从一份已解析的 `package.json` 对象里解出 AppUserModelID。
 * 单独导出是为了让 `test/v64-a1-product-identity.js` 能在**不实际跑一遍 electron-builder
 * 打包**的前提下，把 electron-builder 真实的 `fileTransformer.createTransformer()` 剥离
 * 结果喂给这同一个函数验证——测的是这个函数本身，不是测试自己重新写的一份逻辑副本。
 *
 * 读不到时**不编一个**——返回 null 让调用方跳过设置并记日志，编一个 ID 会让
 * 开发态和安装态被 Windows 当成两个不同应用，比不设置更难排查。
 *
 * 开发态：`package.json` 未经 electron-builder 处理，`build.appId` 原样可读。
 * 打包态：`build` 整段已被剥离（见上方模块注释），改读 `build.extraMetadata` 投影出来的
 * 顶格 `appId` 字段——两者值必须相等，由 `test/v64-a1-product-identity.js` 断言把关。
 */
export function resolveAppUserModelIdFromPackageJson(pkg: Record<string, unknown>): string | null {
  const build = pkg.build as { appId?: unknown } | undefined;
  const buildAppId = build && typeof build.appId === 'string' ? build.appId.trim() : '';
  const packagedAppId = typeof pkg.appId === 'string' ? (pkg.appId as string).trim() : '';
  const appId = buildAppId || packagedAppId;
  return appId || null;
}

export function resolveAppUserModelId(): string | null {
  return resolveAppUserModelIdFromPackageJson(readPackageJson());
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
  /**
   * `target_in_use` = **新旧目录各自都有主库**，不合并、不覆盖；
   * `legacy_residue` = 目标已有主库、旧目录只剩非主库残留（搬完后 `rmdir` 删不掉的
   *   Chromium 运行时目录等），即"已经搬过了"的稳定终态；
   * `moved` = 逐项搬入完成。原 `target_exists` 已废弃：它把 Electron 预建的空目录
   * 也算作"已迁过"，是 A1-F 的根因，语义上必须与"真的被用过"区分开。
   *
   * ⚠ `target_in_use` 与 `legacy_residue` 必须分开：合成一个的后果实测过——搬迁成功后的
   * **每一次**启动都在日志里打"新旧目录各自都有主库"，而旧目录里根本没有库。排障的人会
   * 据此去找那个并不存在的第二个库（2026-09-09 现场事故排查中真的被它带偏过）。
   */
  reason: 'no_legacy_dir' | 'target_in_use' | 'legacy_residue' | 'same_path' | 'moved';
  legacyPath: string;
  targetPath: string;
  /** 因目标已存在同名项而跳过的条目（正常只会是 Electron 自建的脚手架，如 lockfile）。 */
  skipped: string[];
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
 * 应尽早调用（database / logger / ml-paths / backup-trust-service / sandbox-mode 都在模块
 * 顶层解析路径），但**"抢在自己模块之前"救不了这个函数**——见下面 A1-F。
 *
 * ── A1-F（2026-08-10 实机暴露并修正）────────────────────────────────────────
 * 原实现以 `fs.existsSync(targetPath)` 判断"是否已经迁过"，而 **Electron 在主模块被求值
 * 之前就把 userData 目录建好了**（最小复现：只含 `productName` 的空应用，主模块第一行
 * `fs.existsSync(app.getPath('userData'))` 即为 `true`）。于是该分支恒真，整体搬迁那条路
 * **一次都没执行过**，交付即死代码；实机表现就是原注释预判的那种"我的数据全没了"——
 * 现象预判对了，却没防住，因为**目录不是我们的代码建的**。
 *
 * 改用两条判据：
 *   · 目标目录里有没有**主库文件** —— 它是应用写出的第一份不可再生状态，Electron 不会
 *     代建。有 = 这个目录真的被用过（或已迁完），不合并不覆盖；无 = 只是空脚手架。
 *   · 搬迁改为**逐项搬入**：目标目录此刻已经存在，`renameSync` 到已存在目录在 Windows 上
 *     必失败。同名项一律跳过——此时目标里只可能是 Electron 自建的脚手架（`lockfile` 还
 *     正被本进程占用，抢它只会抛异常），而真正要救的 DB / `ml/` / `db-snapshots/` /
 *     备份信任锚都不会撞名。
 *
 * 四种情形：
 *   · 路径相同      → 未改名，无事可做；
 *   · 旧目录不存在  → 全新安装，无事可做；
 *   · 目标已有主库  → 真的被用过，**不动旧目录**，按目标启动（两个真实库不替用户合并）；
 *   · 其余          → 逐项搬入，搬完尝试清掉空的旧目录。
 *
 * 失败必须抛出并中止启动：静默落到空库就是上面说的那种最伤人的故障。
 */
export function migrateLegacyUserDataDir(): UserDataMigrationResult {
  const targetPath = app.getPath('userData');
  const legacyPath = path.join(app.getPath('appData'), LEGACY_USER_DATA_DIR_NAME);
  const base: Omit<UserDataMigrationResult, 'migrated' | 'reason' | 'skipped'> = { legacyPath, targetPath };

  if (path.resolve(legacyPath) === path.resolve(targetPath)) {
    return { migrated: false, reason: 'same_path', skipped: [], ...base };
  }
  if (!fs.existsSync(legacyPath)) {
    return { migrated: false, reason: 'no_legacy_dir', skipped: [], ...base };
  }
  if (fs.existsSync(path.join(targetPath, MAIN_DB_FILE_NAME))) {
    // 目标已被真正用起来了：合并两个库没有正确答案，交给人判断比替人做主安全。
    // 但"旧目录里还有没有库"要如实分开——搬完后旧目录常因非白名单残留而 rmdir 不掉，
    // 那是已经搬过了，不是两个库并存。
    const legacyStillHasMainDb = fs.existsSync(path.join(legacyPath, MAIN_DB_FILE_NAME));
    return {
      migrated: false,
      reason: legacyStillHasMainDb ? 'target_in_use' : 'legacy_residue',
      skipped: [],
      ...base,
    };
  }

  let skipped: string[] = [];
  try {
    // 与 A2 数据目录变更共用同一份搬家实现：两份各自演化迟早分叉，而分叉的表现是
    // "某一侧悄悄漏搬了某个子目录"。
    skipped = moveDirectoryContents(legacyPath, targetPath);
    // 搬空后清掉旧目录；删不掉不算失败——下次启动只会再走一遍空搬迁，无副作用。
    try { fs.rmdirSync(legacyPath); } catch { /* 目录非空或被占用，保留 */ }
  } catch (error) {
    throw new UserDataMigrationError(
      `用户数据目录迁移失败：无法把 ${legacyPath} 搬到 ${targetPath}（${(error as Error).message}）。`
      + '已中止启动以免落到空库——你的数据仍在原目录，一个字节都没丢。'
      + '请关闭所有本程序实例后重试；若仍失败，可手工把该目录内容移入新路径再启动。',
    );
  }
  return { migrated: true, reason: 'moved', skipped, ...base };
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
