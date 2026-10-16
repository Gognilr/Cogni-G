/**
 * V6.9 I3（R32、R34）：原值层与可改对应。
 *
 *   · historian_raw_blocks：每次导入保存全部位号列的原始读数（回执 × 位号列 × 每 65,536 个读数一块；
 *     `Int32` 相对秒 + `Float64` 原值，不换算、不改单位）；只写不改（BEFORE UPDATE 拦下），随回执删除一起删。
 *   · historian_receipt_bindings：回执当前生效的对应关系台账（导入 / 改对应重算 / 撤销），只追加；
 *     冻结回执 historian_import_mapping_receipts 仍记录「导入当时用的是什么」，不受影响。
 *   · historian_rebind_jobs：改对应 / 撤销后按新对应重算受影响字段的作业（可续跑）。
 *   · task_binding_corrections：受影响任务的更正标注；任务值与证据快照一律不改（R32）。
 *     引用 analysis_tasks ⇒ 删任务时随任务删除（task-cascade-policy 从 schema 现算）；batch_id 不加外键：
 *     回执被删后，任务曾经依据过它这件事仍要可查（与映射例外同口径）。
 * 不依赖可选旧表（两张父表 historian_import_batches / analysis_tasks 是基线表）；可重复执行。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLES = ['historian_raw_blocks', 'historian_receipt_bindings', 'historian_rebind_jobs', 'task_binding_corrections'];
const INDEXES = ['idx_raw_blocks_batch_tag', 'idx_receipt_bindings_batch', 'idx_rebind_jobs_status', 'idx_task_binding_corrections_task'];
const TRIGGERS = ['trg_raw_blocks_immutable', 'trg_receipt_bindings_append_only'];

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS historian_raw_blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES historian_import_batches(batch_id),
    raw_tag TEXT NOT NULL CHECK(length(trim(raw_tag))>0),
    raw_tag_normalized TEXT NOT NULL CHECK(length(raw_tag_normalized)>0),
    column_index INTEGER NOT NULL CHECK(column_index>=0),
    block_seq INTEGER NOT NULL CHECK(block_seq>=0),
    t0 TEXT NOT NULL,
    n INTEGER NOT NULL CHECK(n>0 AND n<=65536),
    payload BLOB NOT NULL,
    payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64),
    declared_unit TEXT,
    description TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(batch_id, column_index, block_seq)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[0]} ON historian_raw_blocks(batch_id, raw_tag_normalized)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${TRIGGERS[0]}
    BEFORE UPDATE ON historian_raw_blocks
    BEGIN SELECT RAISE(ABORT, 'RAW_BLOCK_IMMUTABLE'); END`);

  db.exec(`CREATE TABLE IF NOT EXISTS historian_receipt_bindings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES historian_import_batches(batch_id),
    profile_id TEXT,
    profile_version INTEGER,
    mapping_revision INTEGER,
    reason TEXT NOT NULL CHECK(reason IN ('IMPORT','REBIND','REVOKE')),
    job_id TEXT,
    actor_name TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[1]} ON historian_receipt_bindings(batch_id, id)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${TRIGGERS[1]}
    BEFORE UPDATE ON historian_receipt_bindings
    BEGIN SELECT RAISE(ABORT, 'RECEIPT_BINDING_APPEND_ONLY'); END`);

  db.exec(`CREATE TABLE IF NOT EXISTS historian_rebind_jobs (
    job_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    from_revision INTEGER NOT NULL,
    to_revision INTEGER NOT NULL,
    reason TEXT NOT NULL CHECK(reason IN ('CHANGE','REVOKE','LATE_BIND')),
    status TEXT NOT NULL CHECK(status IN ('QUEUED','RUNNING','DONE','FAILED')),
    fields_json TEXT NOT NULL DEFAULT '[]',
    receipts_json TEXT NOT NULL DEFAULT '[]',
    progress_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT,
    error TEXT,
    actor_name TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[2]} ON historian_rebind_jobs(status, created_at)`);

  db.exec(`CREATE TABLE IF NOT EXISTS task_binding_corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES analysis_tasks(id),
    batch_id INTEGER NOT NULL,
    job_id TEXT NOT NULL REFERENCES historian_rebind_jobs(job_id),
    field_codes_json TEXT NOT NULL,
    from_revision INTEGER NOT NULL,
    to_revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    acknowledged_at TEXT,
    acknowledged_by TEXT,
    reanalysis_task_id INTEGER,
    UNIQUE(task_id, batch_id, job_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[3]} ON task_binding_corrections(task_id)`);
}

function verify(db: Database.Database): void {
  for (const table of TABLES) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      throw new MigrationError(`[v114] 缺少表 ${table}`);
    }
  }
  const fk = (table: string, parent: string): boolean =>
    (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string }>).some(row => row.table === parent);
  if (!fk('historian_raw_blocks', 'historian_import_batches')) throw new MigrationError('[v114] 原值块必须引用回执');
  if (!fk('historian_receipt_bindings', 'historian_import_batches')) throw new MigrationError('[v114] 绑定台账必须引用回执');
  if (!fk('task_binding_corrections', 'analysis_tasks')) throw new MigrationError('[v114] 任务更正必须引用任务');
  for (const name of INDEXES) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name)) throw new MigrationError(`[v114] 缺少索引 ${name}`);
  }
  const triggerSql = (name: string): string => ((db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql?: string } | undefined)?.sql) ?? '';
  if (!/RAW_BLOCK_IMMUTABLE/.test(triggerSql(TRIGGERS[0]))) throw new MigrationError('[v114] 原值块只写不改触发器缺失');
  if (!/RECEIPT_BINDING_APPEND_ONLY/.test(triggerSql(TRIGGERS[1]))) throw new MigrationError('[v114] 绑定台账只追加触发器缺失');
}

export function migrateV114ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v113：先摘触发器与索引，再按依赖倒序删表（原值与台账随表一起丢，调用方应先确认）。 */
export const V114_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${TRIGGERS[0]};
  DROP TRIGGER IF EXISTS ${TRIGGERS[1]};
  DROP INDEX IF EXISTS ${INDEXES[3]};
  DROP INDEX IF EXISTS ${INDEXES[2]};
  DROP INDEX IF EXISTS ${INDEXES[1]};
  DROP INDEX IF EXISTS ${INDEXES[0]};
  DROP TABLE IF EXISTS task_binding_corrections;
  DROP TABLE IF EXISTS historian_rebind_jobs;
  DROP TABLE IF EXISTS historian_receipt_bindings;
  DROP TABLE IF EXISTS historian_raw_blocks;
`;

export const migration: VersionedMigration = {
  version: 114,
  label: 'V6.9 I3：原值层（historian_raw_blocks）、回执绑定台账、重算作业与任务更正标注',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
