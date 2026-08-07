/**
 * 迁移 v34：V5.7 M3 可追溯模型注册表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 34,
  label: 'V5.7 M3 可追溯模型注册表',
  statements: [
    `CREATE TABLE IF NOT EXISTS ml_model_registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_version TEXT NOT NULL UNIQUE,
      process_code TEXT NOT NULL,
      training_job_id INTEGER NOT NULL UNIQUE,
      training_run_id TEXT NOT NULL UNIQUE,
      dataset_sha256 TEXT NOT NULL,
      evidence_sha256 TEXT NOT NULL UNIQUE,
      training_metrics_json TEXT NOT NULL,
      validation_json TEXT NOT NULL,
      artifact_paths_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','approved','active','retired')),
      created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      validated_by_user_id INTEGER, validated_by_name TEXT, validated_at TEXT,
      approved_by_user_id INTEGER, approved_by_name TEXT, approved_at TEXT, approval_note TEXT,
      activated_by_user_id INTEGER, activated_by_name TEXT, activated_at TEXT,
      retired_at TEXT, retired_reason TEXT,
      FOREIGN KEY(training_job_id) REFERENCES experiment_training_jobs(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ml_model_registry_process_status ON ml_model_registry(process_code, status, created_at DESC)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_model_registry_one_active_process ON ml_model_registry(process_code) WHERE status = 'active'`,
  ],
};
