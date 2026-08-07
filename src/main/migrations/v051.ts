/**
 * 迁移 v51：V6.0 M1：prediction_observations 预测—实绩闭环
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  // V6.0 M1：预测—实绩闭环。清单曾标 v49；实际 head 已被 Wave 4 使用，故连续落在 v51。
  version: 51,
  label: 'V6.0 M1：prediction_observations 预测—实绩闭环',
  statements: [],
  run: (db) => {
    const exists = (name: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    for (const table of ['ml_model_registry', 'analysis_tasks', 'production_batches', 'field_dictionary', 'data_lineage_records']) {
      if (!exists(table)) throw new MigrationError(`[v51] 前置表 ${table} 缺失`);
    }
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
    db.exec(`CREATE TABLE IF NOT EXISTS prediction_observations (
      id TEXT PRIMARY KEY,
      model_registry_id INTEGER NOT NULL,
      task_id INTEGER,
      batch_id TEXT,
      target_field_code TEXT NOT NULL,
      predicted_value REAL,
      predicted_lower REAL,
      predicted_upper REAL,
      actual_value REAL,
      actual_unit TEXT,
      actual_lineage_id TEXT,
      error_value REAL,
      error_percent REAL,
      observed_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (batch_id) REFERENCES production_batches(id),
      FOREIGN KEY (target_field_code) REFERENCES field_dictionary(field_code),
      FOREIGN KEY (actual_lineage_id) REFERENCES data_lineage_records(id),
      CHECK (predicted_lower IS NULL OR predicted_upper IS NULL OR predicted_lower <= predicted_upper)
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_prediction_batch ON prediction_observations(batch_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_prediction_model_target ON prediction_observations(model_registry_id,target_field_code,observed_at)');
    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) throw new MigrationError(`[v51] foreign_key_check 从 ${fkBefore} 升至 ${fkAfter}`);
    const fk = (parent: string, from: string): boolean => (db.prepare('PRAGMA foreign_key_list(prediction_observations)').all() as Array<{ table: string; from: string }>).some(x => x.table === parent && x.from === from);
    if (!exists('prediction_observations') || !fk('ml_model_registry', 'model_registry_id') || !fk('production_batches', 'batch_id') || !fk('data_lineage_records', 'actual_lineage_id')) {
      throw new MigrationError('[v51] prediction_observations 结构或外键缺失');
    }
    log.info(`[v51] prediction_observations 已就位（foreign_key_check=${fkAfter}）`);
  },
};
