/**
 * 迁移 v101：V6.8 B2 · 文件来源任务证据快照。
 *
 * 文件来源任务的值没有生产批次和可证明的观测时刻，不能进入 C1 V2 权威生产快照。
 * 本表只冻结导入文件、回执、时间窗（若为时序聚合）、逐值血缘与导入人，并把证据状态
 * 明确标为 BLOCKED；它不会被当作 production_evidence_snapshots 的 V2 准入证据。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'task_file_evidence_snapshots';

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id TEXT PRIMARY KEY,
    task_id INTEGER NOT NULL,
    process_code TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('TASK_TEMPLATE_FILE','HISTORIAN_FILE_WINDOW')),
    import_batch_id INTEGER NOT NULL,
    source_file_name TEXT NOT NULL,
    source_file_sha256 TEXT NOT NULL CHECK(length(source_file_sha256)=64 AND lower(source_file_sha256) NOT GLOB '*[^0-9a-f]*'),
    evidence_status TEXT NOT NULL DEFAULT 'BLOCKED' CHECK(evidence_status='BLOCKED'),
    evidence_window_start TEXT,
    evidence_window_end TEXT,
    fact_count INTEGER NOT NULL CHECK(fact_count>0),
    lineage_ids_json TEXT NOT NULL CHECK(json_valid(lineage_ids_json)),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
    snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64 AND lower(snapshot_sha256) NOT GLOB '*[^0-9a-f]*'),
    declared_by_user_id INTEGER NOT NULL CHECK(declared_by_user_id>0),
    declared_by TEXT NOT NULL CHECK(length(trim(declared_by))>0),
    declared_at TEXT NOT NULL,
    published_at TEXT NOT NULL,
    FOREIGN KEY(task_id) REFERENCES analysis_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(import_batch_id) REFERENCES historian_import_batches(batch_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_file_evidence_task ON ${TABLE}(task_id,published_at DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_file_evidence_receipt ON ${TABLE}(import_batch_id,published_at DESC)`);
}

function verify(db: Database.Database): void {
  if (!tableExists(db, TABLE)) throw new MigrationError('[v101] 文件来源任务快照表未创建');
  const columns = (db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name);
  for (const column of ['task_id','source_kind','import_batch_id','source_file_sha256','evidence_status',
    'fact_count','lineage_ids_json','payload_json','snapshot_sha256','declared_by_user_id','published_at']) {
    if (!columns.includes(column)) throw new MigrationError(`[v101] 文件来源任务快照缺少列 ${column}`);
  }
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string; from: string }>;
  if (!foreignKeys.some(row => row.table === 'analysis_tasks' && row.from === 'task_id')
    || !foreignKeys.some(row => row.table === 'historian_import_batches' && row.from === 'import_batch_id')) {
    throw new MigrationError('[v101] 文件快照必须引用任务与原始文件回执');
  }
}

export function migrateV101ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

export const V101_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_task_file_evidence_receipt;
  DROP INDEX IF EXISTS idx_task_file_evidence_task;
  DROP TABLE IF EXISTS ${TABLE};
`;

export const migration: VersionedMigration = {
  version: 101,
  label: 'V6.8 B2：文件来源任务证据快照',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
