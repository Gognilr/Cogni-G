/**
 * 迁移 v29：V1.1.5.6 P8 受控实验与样品流转
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 29,
  label: 'V1.1.5.6 P8 受控实验与样品流转',
  statements: [
    `CREATE TABLE IF NOT EXISTS experiment_sample_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER NOT NULL, sample_id INTEGER,
      event_type TEXT NOT NULL CHECK (event_type IN ('received','moved','split','merged','consumed','void')),
      quantity REAL, unit TEXT, location TEXT, related_sample_ids_json TEXT, reason TEXT,
      actor_user_id INTEGER, actor_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (experiment_id) REFERENCES experiment_records(id), FOREIGN KEY (sample_id) REFERENCES experiment_samples(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_sample_events_scope ON experiment_sample_events(experiment_id, sample_id, created_at, id)`,
  ],
  run: (db) => {
    const add = (name: string, ddl: string) => {
      const exists = db.prepare("SELECT 1 FROM pragma_table_info('experiment_records') WHERE name=?").get(name);
      if (!exists) db.exec(`ALTER TABLE experiment_records ADD COLUMN ${ddl}`);
    };
    add('protocol_snapshot_json', 'protocol_snapshot_json TEXT');
    add('acceptance_criteria_json', 'acceptance_criteria_json TEXT');
    add('acceptance_result_json', 'acceptance_result_json TEXT');
    add('deviation_json', 'deviation_json TEXT');
    add('method_version', 'method_version TEXT');
    add('instrument_calibration_status', 'instrument_calibration_status TEXT');
  },
};
