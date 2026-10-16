/** V6.9 I3c：保留旧确认窗的更正标注；新数据必须生成并确认新窗，旧证据保持可查。 */
import type Database from 'better-sqlite3';
import { type VersionedMigration, MigrationError } from './types';
const TABLE = 'historian_corrected_windows';
function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    window_id INTEGER PRIMARY KEY,
    batch_id INTEGER NOT NULL,
    job_id TEXT NOT NULL REFERENCES historian_rebind_jobs(job_id),
    corrected_at TEXT NOT NULL
  )`);
}
export function migrateV116ForTest(db: Database.Database): void {
  install(db);
  if ((db.prepare(`PRAGMA table_info(${TABLE})`).all() as unknown[]).length !== 4) throw new MigrationError('[v116] 窗更正标注结构不完整');
}
export const V116_REVERSE_SQL = `DROP TABLE IF EXISTS ${TABLE};`;
export const migration: VersionedMigration = {
  version: 116, label: 'V6.9 I3c：已确认稳态窗更正标注与训练排除', statements: [],
  run: db => db.transaction(() => migrateV116ForTest(db))(),
};
