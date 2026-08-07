/**
 * 迁移 v20：V5.3 W1 HAZOP 引导词覆盖范围快照
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 20,
  label: 'V5.3 W1 HAZOP 引导词覆盖范围快照',
  statements: [
    // 每份研究应可复现地说明实际评估过的「参数类 × 引导词」组合；不能在导出时读取当前全局配置，
    // 否则配置变更会篡改历史报告的覆盖范围。
    `ALTER TABLE hazop_studies ADD COLUMN guideword_coverage_json TEXT`,
  ],
};
