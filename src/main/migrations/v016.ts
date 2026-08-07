/**
 * 迁移 v16：V4/V5 整改 O1：graph_snapshots 补 prev_sha256 哈希链（MOC 快照防篡改，报告第十节#4）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 16,
  label: 'V4/V5 整改 O1：graph_snapshots 补 prev_sha256 哈希链（MOC 快照防篡改，报告第十节#4）',
  statements: [
    // 与 decision_snapshots 同理：每张快照锚定"同工艺上一张快照的 sha256"，形成单向哈希链，
    // 快照序列被删/改可被检出。genesis（每工艺首张）prev_sha256=NULL。
    // 落库写入在 moc-service.takeSnapshot（本迁移仅补列 + 回填存量链）。
    `ALTER TABLE graph_snapshots ADD COLUMN prev_sha256 TEXT`,
  ],
  run: (db) => {
    // 存量回填：按 process_code 分组、id 升序，prev_sha256 = 前一张 sha256（首张=NULL）。
    const rows = db.prepare(
      `SELECT id, process_code, sha256 FROM graph_snapshots ORDER BY process_code ASC, id ASC`
    ).all() as Array<{ id: number; process_code: string; sha256: string }>;
    const upd = db.prepare(`UPDATE graph_snapshots SET prev_sha256 = ? WHERE id = ?`);
    let curProc: string | null = null;
    let prev: string | null = null;
    for (const r of rows) {
      if (r.process_code !== curProc) { curProc = r.process_code; prev = null; }
      upd.run(prev, r.id);
      prev = r.sha256;
    }
  },
};
