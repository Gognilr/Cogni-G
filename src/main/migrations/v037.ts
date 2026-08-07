/**
 * 迁移 v37：V5.8 B1 经济字段正式核算必填标记
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 37,
  label: 'V5.8 B1 经济字段正式核算必填标记',
  statements: [
    // 旧绑定保持非必填，避免在缺少适用范围配置时把跨工艺历史数据误判为缺失；
    // 新建/复核后的绑定由界面显式标记，才进入正式核算完整性闸门。
    `ALTER TABLE econ_field_links ADD COLUMN required_for_formal_calc INTEGER NOT NULL DEFAULT 0`,
  ],
};
