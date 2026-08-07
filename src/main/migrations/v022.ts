/**
 * 迁移 v22：V5.4 M2 机理关联式库及推演和反哺扩展列
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 22,
  label: 'V5.4 M2 机理关联式库及推演和反哺扩展列',
  statements: [
    `CREATE TABLE IF NOT EXISTS mechanism_correlations (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      description   TEXT,
      process_code  TEXT,
      expr_json     TEXT NOT NULL,
      binding_json  TEXT,
      placeholder_labels_json TEXT,
      criterion_type TEXT NOT NULL DEFAULT 'ratio',
      deviation_pct REAL,
      range_lo REAL, range_hi REAL,
      severity      TEXT NOT NULL DEFAULT 'soft',
      builtin       INTEGER NOT NULL DEFAULT 0,
      pack_id       TEXT,
      enabled       INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_mech_corr_scope ON mechanism_correlations(process_code, enabled)`,
  ],
  // 全新库的 db-schema.ts 可能已带 F1 列；迁移仍须兼容 v21 存量库，故在同一原子包内按实况补列。
  run: (db) => {
    const addIfMissing = (table: string, column: string, ddl: string): void => {
      const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (!tableExists) return; // M4 极简历史夹具不含该业务表；真实 v21 库均有，缺表不应阻断演练升级。
      const exists = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
      if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addIfMissing('scaleup_runs', 'family_tag', 'family_tag TEXT');
    addIfMissing('scaleup_runs', 'mechanism_json', 'mechanism_json TEXT');
    addIfMissing('distillation_corpus', 'quality_score', 'quality_score REAL');
    addIfMissing('distillation_corpus', 'quality_scored_at', 'quality_scored_at TEXT');
  },
};
