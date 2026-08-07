/**
 * 迁移 v38：V5.8 B3 经济字段角色与计价资格契约
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 38,
  label: 'V5.8 B3 经济字段角色与计价资格契约',
  statements: [
    // 历史绑定统一标识为 unreviewed，不再以字段名或单位启发式作为正式计价放行依据。
    `ALTER TABLE econ_field_links ADD COLUMN measurement_role TEXT NOT NULL DEFAULT 'unreviewed'`,
    `ALTER TABLE econ_field_links ADD COLUMN pricing_eligibility TEXT NOT NULL DEFAULT 'blocked'`,
    // 既有绑定是已上线的计价配置，迁移时保留其直接计价语义；新建/复核绑定须显式选择。
    `UPDATE econ_field_links SET measurement_role = 'quantity', pricing_eligibility = 'direct' WHERE measurement_role = 'unreviewed'`,
  ],
};
