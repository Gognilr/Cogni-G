/**
 * 迁移 v8：V4.0 D2 经济条目/字段绑定/碳因子 pack_id 溯源列（行业包经济段）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 8,
  label: 'V4.0 D2 经济条目/字段绑定/碳因子 pack_id 溯源列（行业包经济段）',
  statements: [
    // 行业包 economics 段导入的经济条目/字段绑定/碳因子需打 pack_id 溯源标记（NULL=本厂自建），
    // 与其他知识表口径一致。红线：econ_prices/econ_price_books（价格账套=C 级机密）不加入包、不加此列。
    `ALTER TABLE econ_items ADD COLUMN pack_id TEXT`,
    `ALTER TABLE econ_field_links ADD COLUMN pack_id TEXT`,
    `ALTER TABLE econ_carbon_factors ADD COLUMN pack_id TEXT`,
  ],
};
