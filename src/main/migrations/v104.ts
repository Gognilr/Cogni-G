/** V6.8 B5：导入回执与分析任务之间的原子、可恢复关联。 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'task_import_handoff_links';

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    batch_id INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('create','attach')),
    source_kind TEXT NOT NULL CHECK(source_kind IN ('HISTORIAN_TIMESERIES','CONTROLLED_FACTS')),
    process_code TEXT NOT NULL CHECK(length(trim(process_code))>0),
    analysis_purpose TEXT NOT NULL CHECK(length(trim(analysis_purpose))>0),
    request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND lower(request_sha256) NOT GLOB '*[^0-9a-f]*'),
    actor_user_id INTEGER NOT NULL CHECK(actor_user_id>0),
    actor_name TEXT NOT NULL CHECK(length(trim(actor_name))>0),
    created_at TEXT NOT NULL,
    FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id) ON DELETE RESTRICT,
    FOREIGN KEY(task_id) REFERENCES analysis_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_import_handoff_task
    ON ${TABLE}(task_id,created_at DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_import_handoff_receipt
    ON ${TABLE}(batch_id,created_at DESC)`);
}

function verify(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE);
  if (!exists) throw new MigrationError('[v104] 导入回执任务关联表缺失');
  const columns = new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const name of ['id','idempotency_key','batch_id','task_id','mode','source_kind','process_code',
    'analysis_purpose','request_sha256','actor_user_id','actor_name','created_at']) {
    if (!columns.has(name)) throw new MigrationError(`[v104] ${TABLE} 缺少列 ${name}`);
  }
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string }>;
  for (const parent of ['historian_import_batches','analysis_tasks','users']) {
    if (!foreignKeys.some(row => row.table === parent)) throw new MigrationError(`[v104] ${TABLE} 必须引用 ${parent}`);
  }
  const indexes = new Set((db.prepare(`PRAGMA index_list(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const index of ['idx_task_import_handoff_task','idx_task_import_handoff_receipt']) {
    if (!indexes.has(index)) throw new MigrationError(`[v104] ${TABLE} 缺少索引 ${index}`);
  }
}

export function migrateV104ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

export const V104_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_task_import_handoff_task;
  DROP INDEX IF EXISTS idx_task_import_handoff_receipt;
  DROP TABLE IF EXISTS ${TABLE};
`;

export const migration: VersionedMigration = {
  version: 104,
  label: 'V6.8 B5：导入回执到任务的原子幂等关联',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
