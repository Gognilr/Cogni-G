/**
 * 迁移 v14：V5.0 V5-9 离线协作包交换台账表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 14,
  label: 'V5.0 V5-9 离线协作包交换台账表',
  statements: [
    // .cgxpack 导出/导入台账：sha256=完整性散列，hmac_verified=口令 HMAC 真实性
    // 校验结果（1/0/NULL=未提供口令），result_json=各段 新增/跳过/覆盖 计数。
    `CREATE TABLE IF NOT EXISTS collab_exchange_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      direction   TEXT NOT NULL,
      pack_uuid   TEXT NOT NULL,
      machine_label TEXT,
      kinds_json  TEXT,
      sha256      TEXT NOT NULL,
      hmac_verified INTEGER,
      result_json TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_collab_exchange_created ON collab_exchange_log(created_at)`,
  ],
};
