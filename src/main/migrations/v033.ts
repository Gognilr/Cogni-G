/**
 * 迁移 v33：V5.7 M2 实验训练适配执行收据
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 33,
  label: 'V5.7 M2 实验训练适配执行收据',
  statements: [
    `ALTER TABLE experiment_training_jobs ADD COLUMN training_config_json TEXT`,
    `ALTER TABLE experiment_training_jobs ADD COLUMN training_run_id TEXT`,
    `ALTER TABLE experiment_training_jobs ADD COLUMN execution_status TEXT NOT NULL DEFAULT 'not_started' CHECK(execution_status IN ('not_started','running','succeeded','failed'))`,
    `ALTER TABLE experiment_training_jobs ADD COLUMN training_log_json TEXT`,
    `ALTER TABLE experiment_training_jobs ADD COLUMN training_metrics_json TEXT`,
    `ALTER TABLE experiment_training_jobs ADD COLUMN artifact_paths_json TEXT`,
    `ALTER TABLE experiment_training_jobs ADD COLUMN failure_reason TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_training_jobs_run ON experiment_training_jobs(training_run_id)`,
  ],
};
