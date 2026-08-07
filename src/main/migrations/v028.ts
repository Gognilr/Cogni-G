/**
 * 迁移 v28：V1.1.5.6 P5 DOE 战役因子与随机设计
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 28,
  label: 'V1.1.5.6 P5 DOE 战役因子与随机设计',
  statements: [
    `CREATE TABLE IF NOT EXISTS doe_campaign_factors (
      id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL, field_code TEXT NOT NULL,
      factor_type TEXT NOT NULL CHECK (factor_type IN ('continuous','integer','categorical')),
      low REAL, high REAL, levels_json TEXT, unit TEXT, fixed INTEGER NOT NULL DEFAULT 0,
      constraint_json TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE(campaign_id, field_code), FOREIGN KEY (campaign_id) REFERENCES doe_campaigns(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_doe_campaign_factors_campaign ON doe_campaign_factors(campaign_id, sort_order, id)`,
    `CREATE TABLE IF NOT EXISTS doe_campaign_constraints (
      id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL, expression_json TEXT NOT NULL,
      description TEXT, enabled INTEGER NOT NULL DEFAULT 1, FOREIGN KEY (campaign_id) REFERENCES doe_campaigns(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_doe_campaign_constraints_campaign ON doe_campaign_constraints(campaign_id, enabled)`,
  ],
  run: (db) => {
    const col = (name: string, ddl: string) => {
      const exists = db.prepare("SELECT 1 FROM pragma_table_info('doe_runs') WHERE name=?").get(name);
      if (!exists) db.exec(`ALTER TABLE doe_runs ADD COLUMN ${ddl}`);
    };
    col('random_order', 'random_order INTEGER');
    col('design_type', "design_type TEXT NOT NULL DEFAULT 'adaptive'");
  },
};
