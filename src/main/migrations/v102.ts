/** V6.8 B3：映射 revision 撤销回执与受影响任务索引。 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const REVOCATIONS = 'source_mapping_revision_revocations';
const RECEIPTS = 'source_mapping_revision_revocation_receipts';
const TASKS = 'source_mapping_revision_revocation_tasks';

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${REVOCATIONS} (
    revocation_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL CHECK(profile_version>0),
    mapping_revision INTEGER NOT NULL CHECK(mapping_revision>0),
    reason TEXT NOT NULL CHECK(length(trim(reason))>0),
    actor_user_id INTEGER NOT NULL CHECK(actor_user_id>0),
    actor_name TEXT NOT NULL CHECK(length(trim(actor_name))>0),
    affected_receipt_count INTEGER NOT NULL CHECK(affected_receipt_count>=0),
    affected_task_count INTEGER NOT NULL CHECK(affected_task_count>=0),
    affected_receipts_sha256 TEXT NOT NULL CHECK(length(affected_receipts_sha256)=64),
    affected_tasks_sha256 TEXT NOT NULL CHECK(length(affected_tasks_sha256)=64),
    created_at TEXT NOT NULL,
    UNIQUE(profile_id,profile_version,mapping_revision),
    FOREIGN KEY(profile_id,profile_version,mapping_revision)
      REFERENCES source_profile_mapping_revisions(profile_id,profile_version,mapping_revision)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ${RECEIPTS} (
    revocation_id TEXT NOT NULL,
    batch_id INTEGER NOT NULL CHECK(batch_id>0),
    status TEXT NOT NULL DEFAULT 'MAPPING_REVOKED' CHECK(status='MAPPING_REVOKED'),
    PRIMARY KEY(revocation_id,batch_id),
    FOREIGN KEY(revocation_id) REFERENCES ${REVOCATIONS}(revocation_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ${TASKS} (
    revocation_id TEXT NOT NULL,
    task_id INTEGER NOT NULL CHECK(task_id>0),
    task_name TEXT NOT NULL,
    batch_id INTEGER NOT NULL CHECK(batch_id>0),
    status TEXT NOT NULL DEFAULT 'MAPPING_REVOKED' CHECK(status='MAPPING_REVOKED'),
    PRIMARY KEY(revocation_id,task_id,batch_id),
    FOREIGN KEY(revocation_id) REFERENCES ${REVOCATIONS}(revocation_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_mapping_revocations_profile
    ON ${REVOCATIONS}(profile_id,profile_version,mapping_revision DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_mapping_revocation_receipts_batch
    ON ${RECEIPTS}(batch_id,revocation_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_mapping_revocation_tasks_task
    ON ${TASKS}(task_id,revocation_id)`);
}

function verify(db: Database.Database): void {
  for (const table of [REVOCATIONS, RECEIPTS, TASKS]) {
    if (!tableExists(db, table)) throw new MigrationError(`[v102] 映射撤销表缺失：${table}`);
  }
  const columns: Record<string, string[]> = {
    [REVOCATIONS]: ['revocation_id','profile_id','profile_version','mapping_revision','reason','actor_user_id','actor_name',
      'affected_receipt_count','affected_task_count','affected_receipts_sha256','affected_tasks_sha256','created_at'],
    [RECEIPTS]: ['revocation_id','batch_id','status'],
    [TASKS]: ['revocation_id','task_id','task_name','batch_id','status'],
  };
  for (const [table, expected] of Object.entries(columns)) {
    const actual = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name));
    for (const column of expected) if (!actual.has(column)) throw new MigrationError(`[v102] ${table} 缺少列 ${column}`);
  }
  const revisionFks = db.prepare(`PRAGMA foreign_key_list(${REVOCATIONS})`).all() as Array<{ table: string }>;
  if (!revisionFks.some(row => row.table === 'source_profile_mapping_revisions')) {
    throw new MigrationError('[v102] 撤销记录必须引用目标映射 revision');
  }
}

export function migrateV102ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

export const V102_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_mapping_revocation_tasks_task;
  DROP INDEX IF EXISTS idx_mapping_revocation_receipts_batch;
  DROP INDEX IF EXISTS idx_mapping_revocations_profile;
  DROP TABLE IF EXISTS ${TASKS};
  DROP TABLE IF EXISTS ${RECEIPTS};
  DROP TABLE IF EXISTS ${REVOCATIONS};
`;

export const migration: VersionedMigration = {
  version: 102,
  label: 'V6.8 B3：映射 revision 撤销及回执任务影响标记',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
