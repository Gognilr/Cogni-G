/**
 * 迁移 v30：V1.1.5.6 P6/P7 训练暂存与实测来源
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 30,
  label: 'V1.1.5.6 P6/P7 训练暂存与实测来源',
  statements: [
    `CREATE TABLE IF NOT EXISTS training_staging_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_id INTEGER NOT NULL UNIQUE, experiment_id INTEGER NOT NULL,
      process_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','consumed','rejected')),
      dataset_snapshot_json TEXT NOT NULL, dataset_sha256 TEXT NOT NULL, created_by_user_id INTEGER, created_by_name TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), consumed_at TEXT,
      FOREIGN KEY(candidate_id) REFERENCES experiment_feedback_candidates(id), FOREIGN KEY(experiment_id) REFERENCES experiment_records(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_training_staging_scope ON training_staging_items(process_code, status, created_at)`,
    `CREATE TABLE IF NOT EXISTS experiment_training_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, staging_item_id INTEGER NOT NULL, process_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','validated','failed')),
      dataset_snapshot_json TEXT NOT NULL, dataset_sha256 TEXT NOT NULL, model_version TEXT, validation_json TEXT,
      created_by_user_id INTEGER, created_by_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT, finished_at TEXT, FOREIGN KEY(staging_item_id) REFERENCES training_staging_items(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_training_jobs_scope ON experiment_training_jobs(staging_item_id, status, created_at)`,
  ],
  run: (db) => {
    for (const [name, ddl] of [['source_measurement_id', 'source_measurement_id INTEGER'], ['source_type', 'source_type TEXT'], ['source_operator_name', 'source_operator_name TEXT'], ['source_reason', 'source_reason TEXT']]) {
      if (!db.prepare("SELECT 1 FROM pragma_table_info('doe_runs') WHERE name=?").get(name)) db.exec(`ALTER TABLE doe_runs ADD COLUMN ${ddl}`);
    }
  },
};
