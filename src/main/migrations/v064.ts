/**
 * 迁移 v64：V6.1 M5：训练快照、SQLite 样本池与上游失效传播
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireForeignKeys, requireIndex } from './helpers';

function verifyV64MlLineageInvalidation(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const columnExists = (table: string, name: string): boolean =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === name);
  for (const table of ['ml_training_snapshots', 'ml_pool_samples', 'ml_lineage_consumptions', 'ml_upstream_invalidations']) {
    if (!tableExists(table)) throw new MigrationError(`[v64] 缺少 ${table}`);
  }
  for (const table of ['model_training_candidates', 'model_training_runs', 'model_qualifications']) {
    for (const column of ['lineage_status', 'lineage_invalidated_at', 'lineage_invalidation_reason']) {
      if (!columnExists(table, column)) throw new MigrationError(`[v64] ${table}.${column} 缺失`);
    }
  }
  requireForeignKeys(db, '[v64]', 'ml_pool_samples', [
    { parent: 'ml_training_snapshots', from: 'snapshot_id' },
  ]);
  requireForeignKeys(db, '[v64]', 'ml_lineage_consumptions', [
    { parent: 'ml_training_snapshots', from: 'snapshot_id' },
    { parent: 'ml_upstream_invalidations', from: 'invalidation_id' },
  ]);
  for (const [table, index] of [
    ['ml_training_snapshots', 'idx_ml_training_snapshots_scope'],
    ['ml_pool_samples', 'idx_ml_pool_samples_rebuild'],
    ['ml_pool_samples', 'idx_ml_pool_samples_batch'],
    ['ml_lineage_consumptions', 'idx_ml_lineage_source'],
    ['ml_lineage_consumptions', 'idx_ml_lineage_consumer'],
    ['ml_upstream_invalidations', 'idx_ml_invalidations_source'],
  ] as Array<[string, string]>) {
    requireIndex(db, '[v64]', table, index);
  }
  const invalidHashes = (db.prepare(`SELECT COUNT(*) AS n FROM ml_training_snapshots
    WHERE length(snapshot_sha256)!=64 OR json_valid(snapshot_json)=0
       OR json_valid(production_batch_ids_json)=0 OR json_valid(import_receipt_ids_json)=0
       OR json_valid(window_ids_json)=0 OR json_valid(label_ids_json)=0`).get() as { n: number }).n;
  if (invalidHashes > 0) throw new MigrationError(`[v64] 训练快照存在 ${invalidHashes} 行非法 JSON/hash`);
  const fk = db.pragma('foreign_key_check') as unknown[];
  if (fk.length > 0) throw new MigrationError(`[v64] foreign_key_check 命中 ${fk.length} 条`);
}

function migrateV64MlLineageInvalidation(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  // 只校验 v64 **真正引用**的前置表：三张要 ALTER 补列的表，以及资格传播要 JOIN 的注册表。
  // 曾经把 historian_import_batches / production_batches 也列进来，但 v64 对它们既不建外键
  // 也不改结构——那两张表由基线 schema 建，最小 v1/v2 存量夹具升级时尚不存在，
  // 于是整包在夹具路径上 loud 失败。上游来源是否存在由服务层写入时逐条校验，不在迁移期要求。
  for (const parent of [
    'model_training_candidates', 'model_training_runs', 'ml_model_registry', 'model_qualifications',
  ]) {
    if (!tableExists(parent)) throw new MigrationError(`[v64] 前置表 ${parent} 缺席`);
  }
  // 存量夹具会把 user_version 回拨后重迁，此时 v64 产物可能仍在。空表允许重建；
  // 一旦已有 M5 事实就 loud 失败，绝不静默丢弃可追溯血缘。
  for (const table of [
    'ml_lineage_consumptions', 'ml_upstream_invalidations', 'ml_pool_samples', 'ml_training_snapshots',
  ]) {
    if (!tableExists(table)) continue;
    const rows = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    if (rows > 0) throw new MigrationError(`[v64] ${table} 已存在且有 ${rows} 行 M5 事实，拒绝重建`);
    db.exec(`DROP TABLE ${table}`);
  }
  const addColumn = (table: string, column: string, ddl: string): void => {
    const exists = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .some(row => row.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  for (const table of ['model_training_candidates', 'model_training_runs', 'model_qualifications']) {
    addColumn(table, 'lineage_status',
      "TEXT NOT NULL DEFAULT 'active' CHECK(lineage_status IN ('active','stale','revoked'))");
    addColumn(table, 'lineage_invalidated_at', 'TEXT');
    addColumn(table, 'lineage_invalidation_reason', 'TEXT');
  }
  db.exec(`
    CREATE TABLE ml_training_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND json_type(snapshot_json)='object'),
      snapshot_sha256 TEXT NOT NULL UNIQUE CHECK(length(snapshot_sha256)=64),
      production_batch_ids_json TEXT NOT NULL CHECK(json_valid(production_batch_ids_json) AND json_type(production_batch_ids_json)='array'),
      import_receipt_ids_json TEXT NOT NULL CHECK(json_valid(import_receipt_ids_json) AND json_type(import_receipt_ids_json)='array'),
      window_ids_json TEXT NOT NULL CHECK(json_valid(window_ids_json) AND json_type(window_ids_json)='array'),
      label_ids_json TEXT NOT NULL CHECK(json_valid(label_ids_json) AND json_type(label_ids_json)='array'),
      quality_rule_version TEXT NOT NULL,
      code_version TEXT NOT NULL,
      model_schema_version TEXT NOT NULL,
      lineage_status TEXT NOT NULL DEFAULT 'active'
        CHECK(lineage_status IN ('active','stale','revoked')),
      invalidated_at TEXT,
      invalidation_reason TEXT,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_ml_training_snapshots_scope
      ON ml_training_snapshots(process_code,lineage_status,created_at DESC);

    CREATE TABLE ml_pool_samples (
      sample_id TEXT PRIMARY KEY,
      snapshot_id TEXT NOT NULL,
      process_code TEXT NOT NULL,
      production_batch_id TEXT,
      window_id TEXT,
      label_identity TEXT,
      sample_json TEXT NOT NULL CHECK(json_valid(sample_json) AND json_type(sample_json)='object'),
      sample_sha256 TEXT NOT NULL CHECK(length(sample_sha256)=64),
      lineage_status TEXT NOT NULL DEFAULT 'active'
        CHECK(lineage_status IN ('active','stale','revoked')),
      invalidated_at TEXT,
      invalidation_reason TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(snapshot_id,sample_sha256),
      FOREIGN KEY(snapshot_id) REFERENCES ml_training_snapshots(snapshot_id)
    );
    CREATE INDEX idx_ml_pool_samples_rebuild
      ON ml_pool_samples(process_code,lineage_status,created_at,sample_id);
    CREATE INDEX idx_ml_pool_samples_batch
      ON ml_pool_samples(production_batch_id,lineage_status);

    CREATE TABLE ml_upstream_invalidations (
      invalidation_id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL
        CHECK(source_type IN ('IMPORT_RECEIPT','PRODUCTION_BATCH','STEADY_WINDOW','LABEL','LINEAGE')),
      source_id TEXT NOT NULL,
      invalidation_type TEXT NOT NULL
        CHECK(invalidation_type IN ('RECEIPT_DELETE','BATCH_REVOKE','QUALITY_DOWNGRADE','LABEL_CORRECTION','LINEAGE_INVALIDATION')),
      target_status TEXT NOT NULL CHECK(target_status IN ('stale','revoked')),
      reason TEXT NOT NULL,
      impact_json TEXT NOT NULL CHECK(json_valid(impact_json) AND json_type(impact_json)='object'),
      impact_sha256 TEXT NOT NULL CHECK(length(impact_sha256)=64),
      invalidated_by TEXT NOT NULL,
      invalidated_at TEXT NOT NULL
    );
    CREATE INDEX idx_ml_invalidations_source
      ON ml_upstream_invalidations(source_type,source_id,invalidated_at DESC);

    CREATE TABLE ml_lineage_consumptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL
        CHECK(source_type IN ('IMPORT_RECEIPT','PRODUCTION_BATCH','STEADY_WINDOW','LABEL','LINEAGE')),
      source_id TEXT NOT NULL,
      consumer_type TEXT NOT NULL
        CHECK(consumer_type IN ('POOL_SAMPLE','TRAINING_SNAPSHOT','TRAINING_CANDIDATE','TRAINING_RUN','MODEL_QUALIFICATION','DERIVED_ARTIFACT')),
      consumer_id TEXT NOT NULL,
      snapshot_id TEXT NOT NULL,
      lineage_status TEXT NOT NULL DEFAULT 'active'
        CHECK(lineage_status IN ('active','stale','revoked')),
      invalidation_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(source_type,source_id,consumer_type,consumer_id,snapshot_id),
      FOREIGN KEY(snapshot_id) REFERENCES ml_training_snapshots(snapshot_id),
      FOREIGN KEY(invalidation_id) REFERENCES ml_upstream_invalidations(invalidation_id)
    );
    CREATE INDEX idx_ml_lineage_source
      ON ml_lineage_consumptions(source_type,source_id,lineage_status);
    CREATE INDEX idx_ml_lineage_consumer
      ON ml_lineage_consumptions(consumer_type,consumer_id,lineage_status);
  `);
  verifyV64MlLineageInvalidation(db);
}

/**
 * v64 可逆演练只允许尚无训练快照、SQLite 池样本或失效事件时摘除结构。
 * 一旦产生 M5 事实即 loud fail，避免把可追溯关系静默降级回 Python 文件。
 */
export const V64_REVERSE_SQL = `
  CREATE TEMP TABLE _v64_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v64_reverse_guard_check BEFORE INSERT ON _v64_reverse_guard
  WHEN EXISTS (SELECT 1 FROM ml_training_snapshots)
    OR EXISTS (SELECT 1 FROM ml_pool_samples)
    OR EXISTS (SELECT 1 FROM ml_lineage_consumptions)
    OR EXISTS (SELECT 1 FROM ml_upstream_invalidations)
    OR EXISTS (SELECT 1 FROM model_training_candidates WHERE lineage_status!='active')
    OR EXISTS (SELECT 1 FROM model_training_runs WHERE lineage_status!='active')
    OR EXISTS (SELECT 1 FROM model_qualifications WHERE lineage_status!='active')
  BEGIN
    SELECT RAISE(ABORT, 'v64 reverse blocked: ML lineage or invalidation facts exist');
  END;
  INSERT INTO _v64_reverse_guard(id) VALUES (1);
  DROP TRIGGER _v64_reverse_guard_check;
  DROP TABLE _v64_reverse_guard;

  DROP TABLE ml_lineage_consumptions;
  DROP TABLE ml_upstream_invalidations;
  DROP TABLE ml_pool_samples;
  DROP TABLE ml_training_snapshots;
  ALTER TABLE model_qualifications DROP COLUMN lineage_invalidation_reason;
  ALTER TABLE model_qualifications DROP COLUMN lineage_invalidated_at;
  ALTER TABLE model_qualifications DROP COLUMN lineage_status;
  ALTER TABLE model_training_runs DROP COLUMN lineage_invalidation_reason;
  ALTER TABLE model_training_runs DROP COLUMN lineage_invalidated_at;
  ALTER TABLE model_training_runs DROP COLUMN lineage_status;
  ALTER TABLE model_training_candidates DROP COLUMN lineage_invalidation_reason;
  ALTER TABLE model_training_candidates DROP COLUMN lineage_invalidated_at;
  ALTER TABLE model_training_candidates DROP COLUMN lineage_status;
`;

export const migration: VersionedMigration = {
  version: 64,
  label: 'V6.1 M5：训练快照、SQLite 样本池与上游失效传播',
  statements: [],
  run: migrateV64MlLineageInvalidation,
};
