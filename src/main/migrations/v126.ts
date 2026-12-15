import type Database from 'better-sqlite3';
import type { VersionedMigration } from './types';

// An imported prediction does not prove that the *actual* was imported too.
// Leave historical values/locations unchanged; an unspecified capture stays UNKNOWN.
const COLUMN = 'actual_capture_method';
export function verifyV126ActualCapture(db: Database.Database): void {
  const col = (db.prepare('PRAGMA table_info(prediction_observations)').all() as
    Array<{name: string; type: string; notnull: number; dflt_value: string | null}>).find(c => c.name === COLUMN);
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='prediction_observations'").get() as {sql: string} | undefined;
  const ddl = (table?.sql ?? '').replace(/\s+/g,'').toUpperCase();
  if (!col || col.type.toUpperCase() !== 'TEXT' || !col.notnull || col.dflt_value !== "'UNKNOWN'"
    || !ddl.includes("CHECK(ACTUAL_CAPTURE_METHODIN('UNKNOWN','MANUAL_NOTE','TASK_MEASUREMENT'))")) {
    throw new Error('V126_PREDICTION_ACTUAL_CAPTURE_SCHEMA_INCOMPLETE');
  }
}
export const migration: VersionedMigration = {
  version: 126, label: 'V7.0 W4-3：区分任务化验与手工备忘的实绩来源', statements: [],
  run: db => {
    const cols = db.prepare('PRAGMA table_info(prediction_observations)').all() as Array<{name:string}>;
    if (!cols.some(c => c.name === COLUMN)) {
      db.exec("ALTER TABLE prediction_observations ADD COLUMN actual_capture_method TEXT NOT NULL DEFAULT 'UNKNOWN' "
        + "CHECK(actual_capture_method IN ('UNKNOWN','MANUAL_NOTE','TASK_MEASUREMENT'))");
    }
    verifyV126ActualCapture(db);
  },
};

export const V126_REVERSE_SQL = 'ALTER TABLE prediction_observations DROP COLUMN actual_capture_method;';
