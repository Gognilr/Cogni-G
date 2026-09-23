/** V6.8 B4：文件来源任务的生产批次事后对齐与歧义待办。 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'task_batch_alignment_reviews';

function tableExists(db: Database.Database): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE));
}

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    review_id TEXT PRIMARY KEY,
    task_id INTEGER NOT NULL,
    window_id INTEGER NOT NULL,
    process_code TEXT NOT NULL CHECK(length(trim(process_code))>0),
    status TEXT NOT NULL CHECK(status IN ('LINKED','PENDING_REVIEW','NO_MATCH')),
    production_batch_id TEXT,
    candidate_batch_ids_json TEXT NOT NULL DEFAULT '[]',
    alignment_method TEXT NOT NULL,
    confidence_basis TEXT NOT NULL,
    reason_code TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(task_id,window_id),
    CHECK((status='LINKED' AND production_batch_id IS NOT NULL) OR
          (status<>'LINKED' AND production_batch_id IS NULL)),
    FOREIGN KEY(task_id) REFERENCES analysis_tasks(id),
    FOREIGN KEY(window_id) REFERENCES steady_state_windows(window_id),
    FOREIGN KEY(production_batch_id) REFERENCES production_batches(id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_batch_alignment_reviews_status
    ON ${TABLE}(status,process_code,updated_at DESC)`);
}

function verify(db: Database.Database): void {
  if (!tableExists(db)) throw new MigrationError('[v103] 文件任务批次对齐待办表缺失');
  const expected = [
    'review_id','task_id','window_id','process_code','status','production_batch_id',
    'candidate_batch_ids_json','alignment_method','confidence_basis','reason_code','created_at','updated_at',
  ];
  const actual = new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const column of expected) if (!actual.has(column)) throw new MigrationError(`[v103] ${TABLE} 缺少列 ${column}`);
  const fks = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string }>;
  for (const parent of ['analysis_tasks','steady_state_windows','production_batches']) {
    if (!fks.some(row => row.table === parent)) throw new MigrationError(`[v103] ${TABLE} 必须引用 ${parent}`);
  }
  const indexes = db.prepare(`PRAGMA index_list(${TABLE})`).all() as Array<{ name: string }>;
  if (!indexes.some(row => row.name === 'idx_task_batch_alignment_reviews_status')) {
    throw new MigrationError(`[v103] ${TABLE} 待办查询索引缺失`);
  }
}

export function migrateV103ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

export const V103_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_task_batch_alignment_reviews_status;
  DROP TABLE IF EXISTS ${TABLE};
`;

export const migration: VersionedMigration = {
  version: 103,
  label: 'V6.8 B4：文件来源任务生产批次事后对齐与歧义待办',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
