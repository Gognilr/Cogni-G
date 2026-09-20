/**
 * userData 目录布局常量和共享搬迁实现。
 *
 * 该模块只依赖 fs/path，必须能在 database/logger/ml-paths 等模块求值前加载。
 */
import fs from 'fs';
import path from 'path';

/** 主库文件名，database.ts 与 A1-F 搬迁共同使用。 */
export const MAIN_DB_FILE_NAME = 'chemical-decision.db';

/** 归档库文件名。 */
export const ARCHIVE_DB_FILE_NAME = 'chemical-decision-archive.db';

/**
 * DB-Guard 快照目录名（主库同级）。
 *
 * 唯一来源：搬迁白名单、`database._dbSnapshotDir()` 与 R65 的残留清理都从这里取。
 * 各写一遍字面量的话，改名时漏掉任何一处都会让"快照跟着走 / 快照被清掉"静默失效。
 */
export const SNAPSHOT_DIR_NAME = 'db-snapshots';

/**
 * 只允许迁移应用自己的持久化数据。
 * Chromium 的 Cache/GPUCache/Cookies/Network/Local Storage/lockfile 等运行时
 * 状态由新 userData 目录自行重建，不得跨目录迁移。
 */
export const APPLICATION_DATA_ENTRY_NAMES = new Set<string>([
  MAIN_DB_FILE_NAME,
  ARCHIVE_DB_FILE_NAME,
  'ml',
  SNAPSHOT_DIR_NAME,
  // ⚠ `backup-trust-anchor.v1.enc` 已随备份签名层于 V6.7 J71 **整体退役**，新库不再产生它。
  // 仍留在白名单里，是因为**旧目录可能有残留**：换数据目录时一并带走，
  // 好过在旧位置留下一个没人管的孤儿文件。它已无任何读取方，搬过去也不会被用到。
  'backup-trust-anchor.v1.enc',
  'logs',
]);

/** 白名单里哪些条目是 SQLite 库（= 要按三件套整体搬迁的条目）。 */
const SQLITE_DB_ENTRY_NAMES: readonly string[] = [MAIN_DB_FILE_NAME, ARCHIVE_DB_FILE_NAME];

/**
 * WAL 模式的伴生文件后缀。
 *
 * ⚠ 这不是"顺手多搬两个文件"：本仓库的库全程 `journal_mode = WAL`，`.db` / `-wal` / `-shm`
 * **是一个整体**。只搬主库会把所有尚未 checkpoint 的已提交事务留在原地——库还能打开，
 * 内容却悄悄退回上一次 checkpoint，没有任何报错。2026-09-09 现场功能测试包的启动失败就是
 * 从这里开始的：A1 搬走主库、把 `-wal`/`-shm` 落在旧目录（旧目录也因此 `rmdir` 不掉）。
 */
const SQLITE_SIDECAR_SUFFIXES: readonly string[] = ['-wal', '-shm'];

/** 一个库条目实际涉及的文件名，**按搬迁顺序**排列：伴生文件先走、主库最后走。 */
function sqliteEntryFileNames(entry: string): string[] {
  if (!SQLITE_DB_ENTRY_NAMES.includes(entry)) return [entry];
  return [...SQLITE_SIDECAR_SUFFIXES.map(suffix => entry + suffix), entry];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 清理跨卷复制失败时可能已经创建的目标项。
 * 清理本身失败时，错误必须同时带出源、目标两侧路径，便于人工恢复。
 */
function cleanupFailedDestination(src: string, dst: string, cause: unknown): void {
  try {
    fs.rmSync(dst, { recursive: true, force: true });
  } catch (cleanupError) {
    throw new Error(
      `搬迁失败：源路径 ${src}，目标路径 ${dst}；原始错误 ${errorMessage(cause)}；` +
      `清理目标失败：${errorMessage(cleanupError)}`,
    );
  }
}

function rollbackMoved(from: string, to: string, moved: string[]): string[] {
  const rollbackFailed: string[] = [];
  for (const entry of [...moved].reverse()) {
    const src = path.join(to, entry);
    const dst = path.join(from, entry);
    try {
      moveApplicationEntry(to, from, entry);
    } catch (error) {
      rollbackFailed.push(`${entry}（源路径 ${src}，目标路径 ${dst}：${errorMessage(error)}）`);
    }
  }
  return rollbackFailed;
}

/**
 * 搬迁一个条目。跨卷时遵守“先复制成功，再删除源”的顺序；复制失败后
 * 先清理目标侧可能留下的部分内容，再把错误交给上层做整体回滚。
 */
function moveEntry(src: string, dst: string): void {
  try {
    fs.renameSync(src, dst);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
  }

  try {
    fs.cpSync(src, dst, { recursive: true, errorOnExist: true, force: false });
  } catch (error) {
    cleanupFailedDestination(src, dst, error);
    throw new Error(`跨卷复制失败：源路径 ${src}，目标路径 ${dst}；${errorMessage(error)}`);
  }
  fs.rmSync(src, { recursive: true, force: true });
}

/**
 * 搬一个白名单条目。SQLite 库按三件套整体搬：**`-wal`/`-shm` 先走、主库最后走**。
 *
 * 顺序不是风格问题——中途失败时，"目标目录里有主库却没有它的 WAL"是唯一会**静默丢数据**
 * 的中间态（库照常打开，内容退回上一次 checkpoint）；反过来"目标只有伴生文件、主库还在原地"
 * 一眼可见，且由上层的目标冲突预检拦住。伴生文件不存在是正常的（干净关闭的库没有 `-wal`）。
 */
function moveApplicationEntry(from: string, to: string, entry: string): void {
  for (const name of sqliteEntryFileNames(entry)) {
    const src = path.join(from, name);
    if (!fs.existsSync(src)) continue;
    moveEntry(src, path.join(to, name));
  }
}

/**
 * 把 from 下的应用数据条目逐项搬到 to。
 * 返回值只记录白名单应用数据的目标冲突；非白名单运行时条目完全不计入
 * skipped。目标冲突在任何搬迁开始前预检，保证返回 skipped 时源目录未改变。
 */
export function moveDirectoryContents(from: string, to: string): string[] {
  fs.mkdirSync(to, { recursive: true });
  const entries = fs.readdirSync(from).filter((entry) => APPLICATION_DATA_ENTRY_NAMES.has(entry));
  // 冲突预检要覆盖伴生文件：目标目录里只留着一个 `-wal` 也是"这里已经被用起来了"，
  // 拿它去配一个陌生主库比不搬更危险。
  const skipped = entries.filter((entry) =>
    sqliteEntryFileNames(entry).some((name) => fs.existsSync(path.join(to, name))));
  if (skipped.length > 0) return skipped;

  const moved: string[] = [];
  for (const entry of entries) {
    const src = path.join(from, entry);
    const dst = path.join(to, entry);
    try {
      moveApplicationEntry(from, to, entry);
      moved.push(entry);
    } catch (error) {
      let cleanupError: unknown = null;
      try {
        for (const name of sqliteEntryFileNames(entry)) {
          cleanupFailedDestination(path.join(from, name), path.join(to, name), error);
        }
      } catch (caught) {
        cleanupError = caught;
      }

      const rollbackFailed = rollbackMoved(from, to, moved);
      if (rollbackFailed.length > 0 || cleanupError) {
        throw new Error(
          `搬迁条目 ${entry} 失败：源路径 ${src}，目标路径 ${dst}；原始错误 ${errorMessage(error)}。` +
          `${cleanupError ? `清理失败：${errorMessage(cleanupError)}。` : ''}` +
          `回滚失败：${rollbackFailed.length > 0 ? rollbackFailed.join('、') : '无'}。`,
        );
      }
      throw new Error(
        `搬迁条目 ${entry} 失败：源路径 ${src}，目标路径 ${dst}；${errorMessage(error)}。` +
        `已回滚，源目录 ${from} 保持原样，目标目录 ${to} 已清理。`,
      );
    }
  }
  return skipped;
}
