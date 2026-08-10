/**
 * userData 目录内的文件布局常量。
 *
 * 单独成模块是为了**没有副作用**：`product-identity.ts` 的搬迁逻辑必须在
 * `database.ts` / `logger.ts` / `ml-paths.ts` 被 require 之前运行，一旦为了拿这个文件名
 * 去 import `database.ts`，就会把"在模块顶层解析 userData 路径"的那批代码一起拉起来，
 * 正好破坏它要守的前置条件。
 *
 * 这里也是 A1-F 判据的事实源：主库文件是否存在 == 这个目录是否被真正用过。
 * 两处各写一遍 'chemical-decision.db' 迟早对不上，而对不上的表现是"搬迁静默不发生"，
 * 与 A1 原缺陷同型。
 *
 * 只 import `fs`/`path` 这类无副作用的内建模块——本模块会被搬迁逻辑在极早期 require，
 * 不能牵出任何在模块顶层解析 userData 的代码。
 */
import fs from 'fs';
import path from 'path';

/** 主库文件名（`database.ts` 的 `getDatabasePath()` 与 A1-F 搬迁判据共用）。 */
export const MAIN_DB_FILE_NAME = 'chemical-decision.db';

/** 归档库文件名（冷热分离第二连接）。 */
export const ARCHIVE_DB_FILE_NAME = 'chemical-decision-archive.db';

/**
 * 搬一个条目。跨卷时回退为「先整份复制，复制成功再删源」——顺序不能反：
 * 先删后拷一旦中断就是数据消失。
 */
function moveEntry(src: string, dst: string): void {
  try {
    fs.renameSync(src, dst);
  } catch (error) {
    // EXDEV：跨卷 rename 在所有平台都是硬失败。A1-F 用不到（新旧目录同在 %APPDATA% 下），
    // 但 A2 的**主要用途正是 C: → D:**，不处理这条等于功能在最典型场景下直接不可用。
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    fs.cpSync(src, dst, { recursive: true, errorOnExist: true, force: false });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/**
 * 把 `from` 目录下的条目逐项搬到 `to`，返回因目标已存在同名项而跳过的条目名。
 *
 * 为什么不是 `fs.renameSync(from, to)`：目标目录通常**已经存在**（Electron 会在主模块求值
 * 之前就把 userData 建出来），整体 rename 到已存在目录在 Windows 上必失败。这正是 A1-F 的
 * 根因之一。
 *
 * 同名项一律**跳过而不覆盖**：此时目标里通常只有 Electron 自建的脚手架（`lockfile` 还正被
 * 本进程占用，抢它只会抛异常），而真正要救的库、`ml/`、`db-snapshots/`、备份信任锚都不会撞名。
 *
 * **中途失败必须整体回滚**：逐项搬迁天然有"搬了 k 个、第 k+1 个炸了"的中间态，而调用方
 * （A2 的 `changeDataDir`）对用户承诺的是"配置未写入、下次启动仍用原目录、数据未丢失"。
 * 不回滚的话这句承诺是假的——原目录少了前 k 项，应用重启后带着半个数据目录跑，
 * 比直接失败难查得多。回滚本身再失败时，错误里必须**同时给出两个路径**，让人能手工救。
 *
 * A1-F（旧目录搬迁）与 A2（数据目录变更）共用本实现——两份各自演化的搬家代码迟早分叉，
 * 而分叉的表现是"某一侧悄悄漏搬了某个子目录"。
 */
export function moveDirectoryContents(from: string, to: string): string[] {
  const skipped: string[] = [];
  const moved: string[] = [];
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from)) {
    const src = path.join(from, entry);
    const dst = path.join(to, entry);
    if (fs.existsSync(dst)) { skipped.push(entry); continue; }
    try {
      moveEntry(src, dst);
      moved.push(entry);
    } catch (error) {
      const rollbackFailed: string[] = [];
      for (const done of moved) {
        try { moveEntry(path.join(to, done), path.join(from, done)); }
        catch { rollbackFailed.push(done); }
      }
      const reason = (error as Error).message;
      if (rollbackFailed.length > 0) {
        throw new Error(
          `搬迁「${entry}」失败（${reason}），且回滚未能全部完成。`
          + `以下条目仍留在 ${to}：${rollbackFailed.join('、')}；其余已退回 ${from}。`
          + '请在两个目录间手工核对后再启动应用——此时任何一侧都不是完整的数据目录。',
        );
      }
      throw new Error(`搬迁「${entry}」失败（${reason}）。已回滚，${from} 保持原样。`);
    }
  }
  return skipped;
}
