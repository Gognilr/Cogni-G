import type Database from 'better-sqlite3';
import { MigrationError, type VersionedMigration } from './types';

const TABLE = 'ml_training_configs';
const columns = ['process_code', 'revision', 'settings_json', 'updated_at', 'updated_by', 'updated_by_user_id'];

export function verifyV124MlTrainingConfigs(db: Database.Database): void {
  const rows = db.prepare('PRAGMA table_info(ml_training_configs)').all() as Array<{name: string; pk: number}>;
  if (!columns.every(name => rows.some(row => row.name === name))
    || !rows.some(row => row.name === 'process_code' && row.pk === 1)) {
    throw new MigrationError('[v124] 训练配置表缺失列或工艺主键');
  }
}

export const migration: VersionedMigration = {
  version: 124,
  label: 'V7.0 W4-2：按工艺持久化训练特征与配置',
  statements: [],
  run: db => {
    db.exec("CREATE TABLE IF NOT EXISTS ml_training_configs ("
      + "process_code TEXT PRIMARY KEY NOT NULL CHECK(length(process_code) BETWEEN 1 AND 64 AND substr(process_code,1,1) GLOB '[A-Za-z0-9]' AND process_code NOT GLOB '*[^A-Za-z0-9_-]*'),"
      + "revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),"
      + "settings_json TEXT NOT NULL CHECK(json_valid(settings_json) AND json_type(settings_json)='object'),"
      + "updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, updated_by_user_id INTEGER"
      + ") WITHOUT ROWID");
    verifyV124MlTrainingConfigs(db);
  },
};

export const V124_REVERSE_SQL = 'DROP TABLE IF EXISTS ' + TABLE + ';';
