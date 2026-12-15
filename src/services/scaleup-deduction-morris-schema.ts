import type Database from 'better-sqlite3';

// 由统一迁移清单登记。旧 scaleup_runs 不包含新推演的证据，不能用于补建。
const createTable = `CREATE TABLE scaleup_morris_runs (
  run_id TEXT NOT NULL PRIMARY KEY CHECK(length(run_id)=36),
  task_id INTEGER NOT NULL REFERENCES analysis_tasks(id) ON DELETE CASCADE,
  model_registry_id INTEGER NOT NULL CHECK(model_registry_id>0),
  training_run_id TEXT NOT NULL CHECK(length(trim(training_run_id))>0),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64),
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  result_sha256 TEXT NOT NULL CHECK(length(result_sha256)=64),
  created_at TEXT NOT NULL
)`;
const createIndex = 'CREATE INDEX idx_scaleup_morris_task ON scaleup_morris_runs(task_id,run_id)';
const freeze = `CREATE TRIGGER trg_scaleup_morris_immutable BEFORE UPDATE ON scaleup_morris_runs
  BEGIN SELECT RAISE(ABORT, 'SCALEUP_MORRIS_IMMUTABLE'); END`;

export function upScaleupMorrisRuns(db: Database.Database): void {
  for (const sql of [createTable, createIndex, freeze]) {
    db.exec(sql.replace(/^CREATE (TABLE|INDEX|TRIGGER) /, 'CREATE $1 IF NOT EXISTS '));
  }
  verifyScaleupMorrisRuns(db);
}

export function verifyScaleupMorrisRuns(db: Database.Database): void {
  const normalize = (s: string) => s.replace(/ IF NOT EXISTS /i, ' ').replace(/\s+/g, ' ').trim();
  for (const [type, name, sql] of [
    ['table', 'scaleup_morris_runs', createTable],
    ['index', 'idx_scaleup_morris_task', createIndex],
    ['trigger', 'trg_scaleup_morris_immutable', freeze],
  ]) {
    const row = db.prepare('SELECT sql FROM sqlite_master WHERE type=? AND name=?').get(type, name) as {sql: string} | undefined;
    if (!row || normalize(row.sql) !== normalize(sql)) throw new Error('放大推演敏感度结构不匹配：' + name);
  }
}

export const SCALEUP_MORRIS_RUNS_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_scaleup_morris_immutable;
  DROP INDEX IF EXISTS idx_scaleup_morris_task;
  DROP TABLE IF EXISTS scaleup_morris_runs;
`;
