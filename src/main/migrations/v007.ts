/**
 * 迁移 v7：V4.0 B3 放大推演落工况点（风险敏感度复算依据）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 7,
  label: 'V4.0 B3 放大推演落工况点（风险敏感度复算依据）',
  statements: [
    // scaleup_runs 在 legacy 基线（已冻结）建表时无此列。B3 风险量化的参数敏感度段
    // 需复算推演时的目标工况点（±5% 扰动），故把 operating_point 随 run 落库，
    // 令 assessRisk(runId) 自足可复现，不依赖前端重新传参。
    `ALTER TABLE scaleup_runs ADD COLUMN operating_point_json TEXT`,
  ],
};
