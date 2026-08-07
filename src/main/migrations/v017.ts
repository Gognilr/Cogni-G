/**
 * 迁移 v17：V5.3 T1/T2 推演溯源与实测回录列
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 17,
  label: 'V5.3 T1/T2 推演溯源与实测回录列',
  statements: [
    // T1 推演溯源：scaleup_runs 事后须能还原"以哪个基准任务/哪版模型/哪套 CI 与外推参数推演"。
    // 旧库三处以 ORDER BY id DESC LIMIT 1 隐式取最近任务作特征载体，不落基准，事后不可还原。
    `ALTER TABLE scaleup_runs ADD COLUMN basis_task_id INTEGER`,
    `ALTER TABLE scaleup_runs ADD COLUMN model_version TEXT`,
    `ALTER TABLE scaleup_runs ADD COLUMN ci_k_used REAL`,
    `ALTER TABLE scaleup_runs ADD COLUMN extrapolation_limit_used REAL`,
    // T2 实测回录（本包按合包纪律随 T1 落列，T2 只用不再开新版；本任务不写入这两列）。
    `ALTER TABLE scaleup_runs ADD COLUMN actual_json TEXT`,
    `ALTER TABLE scaleup_runs ADD COLUMN verified_at TEXT`,
  ],
};
