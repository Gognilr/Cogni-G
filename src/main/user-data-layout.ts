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
 */

/** 主库文件名（`database.ts` 的 `getDatabasePath()` 与 A1-F 搬迁判据共用）。 */
export const MAIN_DB_FILE_NAME = 'chemical-decision.db';

/** 归档库文件名（冷热分离第二连接）。 */
export const ARCHIVE_DB_FILE_NAME = 'chemical-decision-archive.db';
