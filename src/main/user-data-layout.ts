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
 * 只允许迁移应用自己的持久化数据。
 * Chromium 的 Cache/GPUCache/Cookies/Network/Local Storage/lockfile 等运行时
 * 状态由新 userData 目录自行重建，不得跨目录迁移。
 */
export const APPLICATION_DATA_ENTRY_NAMES = new Set<string>([
  MAIN_DB_FILE_NAME,
  ARCHIVE_DB_FILE_NAME,
  'ml',
  'db-snapshots',
  'backup-trust-anchor.v1.enc',
  'logs',
]);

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
      moveEntry(src, dst);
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
 * 把 from 下的应用数据条目逐项搬到 to。
 * 返回值只记录白名单应用数据的目标冲突；非白名单运行时条目完全不计入
 * skipped。目标冲突在任何搬迁开始前预检，保证返回 skipped 时源目录未改变。
 */
export function moveDirectoryContents(from: string, to: string): string[] {
  fs.mkdirSync(to, { recursive: true });
  const entries = fs.readdirSync(from).filter((entry) => APPLICATION_DATA_ENTRY_NAMES.has(entry));
  const skipped = entries.filter((entry) => fs.existsSync(path.join(to, entry)));
  if (skipped.length > 0) return skipped;

  const moved: string[] = [];
  for (const entry of entries) {
    const src = path.join(from, entry);
    const dst = path.join(to, entry);
    try {
      moveEntry(src, dst);
      moved.push(entry);
    } catch (error) {
      let cleanupError: unknown = null;
      try {
        cleanupFailedDestination(src, dst, error);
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
