/**
 * 迁移 v62：V6.1 P8：统一 DCS/LIMS 映射例外可恢复队列与审批状态机
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys, requireIndex } from './helpers';

const V62_EXCEPTION_TYPES = [
  'UNMAPPED_TAG',
  'AMBIGUOUS_MATCH',
  'UNIT_CONFLICT',
  'PROCESS_CONFLICT',
  'UNBOUND_FIELD',
  'TEMPLATE_DRIFT',
  'DUPLICATE_CONFLICT',
] as const;

const V62_EXCEPTION_STATUSES = [
  'OPEN',
  'ASSIGNED',
  'PENDING_APPROVAL',
  'RESOLVED',
  'REJECTED',
] as const;

const V62_EXCEPTION_COLUMNS = [
  'exception_id', 'fingerprint_sha256', 'operation_id', 'import_batch_id', 'unmapped_row_id',
  'source_kind', 'profile_id', 'profile_version', 'process_code', 'exception_type',
  'conflict_kind', 'raw_tag', 'raw_tag_normalized', 'field_code', 'sampled_at',
  'candidate_value', 'existing_sample_id', 'existing_value', 'source_unit', 'target_unit',
  'candidates_json', 'proposed_rule_json', 'evidence_json', 'evidence_sha256', 'status',
  'assigned_to_user_id', 'assigned_to_name', 'resolution_note', 'published_mapping_revision',
  'row_revision', 'created_by_user_id', 'created_by_name', 'created_at', 'updated_at', 'resolved_at',
] as const;

function v62ExceptionTableSql(tableName: string): string {
  return `CREATE TABLE ${tableName} (
    exception_id TEXT PRIMARY KEY,
    fingerprint_sha256 TEXT NOT NULL UNIQUE,
    operation_id TEXT,
    import_batch_id INTEGER,
    unmapped_row_id INTEGER,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('BACKFILL','DCS','LIMS')),
    profile_id TEXT,
    profile_version INTEGER,
    process_code TEXT,
    exception_type TEXT NOT NULL CHECK(exception_type IN (
      'UNMAPPED_TAG','AMBIGUOUS_MATCH','UNIT_CONFLICT','PROCESS_CONFLICT',
      'UNBOUND_FIELD','TEMPLATE_DRIFT','DUPLICATE_CONFLICT'
    )),
    conflict_kind TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT,
    sampled_at TEXT,
    candidate_value REAL,
    existing_sample_id INTEGER,
    existing_value REAL,
    source_unit TEXT,
    target_unit TEXT,
    candidates_json TEXT NOT NULL DEFAULT '[]'
      CHECK(json_valid(candidates_json) AND json_type(candidates_json)='array'),
    proposed_rule_json TEXT
      CHECK(proposed_rule_json IS NULL OR json_valid(proposed_rule_json)),
    evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
    evidence_sha256 TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN (
      'OPEN','ASSIGNED','PENDING_APPROVAL','RESOLVED','REJECTED'
    )),
    assigned_to_user_id INTEGER,
    assigned_to_name TEXT,
    resolution_note TEXT,
    published_mapping_revision INTEGER,
    row_revision INTEGER NOT NULL DEFAULT 1 CHECK(row_revision >= 1),
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT,
    CHECK(
      (source_kind='BACKFILL'
        AND operation_id IS NOT NULL AND import_batch_id IS NOT NULL AND unmapped_row_id IS NOT NULL)
      OR
      (source_kind='DCS'
        AND operation_id IS NULL AND import_batch_id IS NOT NULL)
      OR
      (source_kind='LIMS' AND operation_id IS NULL)
    ),
    CHECK((profile_id IS NULL AND profile_version IS NULL)
      OR (profile_id IS NOT NULL AND profile_version IS NOT NULL)),
    CHECK((assigned_to_user_id IS NULL AND assigned_to_name IS NULL)
      OR (assigned_to_user_id IS NOT NULL AND assigned_to_name IS NOT NULL)),
    CHECK(status!='PENDING_APPROVAL' OR proposed_rule_json IS NOT NULL),
    CHECK(status NOT IN ('RESOLVED','REJECTED') OR
      (resolution_note IS NOT NULL AND length(trim(resolution_note)) > 0 AND resolved_at IS NOT NULL)),
    CHECK(published_mapping_revision IS NULL OR
      (status='RESOLVED' AND profile_id IS NOT NULL AND profile_version IS NOT NULL)),
    FOREIGN KEY(operation_id) REFERENCES historian_mapping_backfill_operations(operation_id)
      DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version),
    FOREIGN KEY(profile_id, profile_version, published_mapping_revision)
      REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision)
  )`;
}

function verifyV62MappingExceptionWorkflow(db: Database.Database): void {
  requireExactColumns(db, '[v62]', 'historian_mapping_exceptions', [...V62_EXCEPTION_COLUMNS]);
  requireForeignKeys(db, '[v62]', 'historian_mapping_exceptions', [
    { parent: 'historian_mapping_backfill_operations', from: 'operation_id' },
    { parent: 'source_profiles', from: 'profile_id' },
    { parent: 'source_profile_mapping_revisions', from: 'published_mapping_revision' },
  ]);
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_batch');
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_status');
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_assignee');
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_profile');
  const ddl = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='historian_mapping_exceptions'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  for (const value of [...V62_EXCEPTION_TYPES, ...V62_EXCEPTION_STATUSES, 'BACKFILL', 'DCS', 'LIMS']) {
    if (!ddl.includes(`'${value}'`)) {
      throw new MigrationError(`[v62] historian_mapping_exceptions 缺少枚举约束 ${value}`);
    }
  }
  if (!/source_kind='BACKFILL'[\s\S]*operation_id IS NOT NULL[\s\S]*unmapped_row_id IS NOT NULL/i.test(ddl)) {
    throw new MigrationError('[v62] BACKFILL 来源未保持 operation/unmapped 成对引用约束');
  }
  const invalidJson = (db.prepare(`SELECT COUNT(*) AS n FROM historian_mapping_exceptions
    WHERE json_valid(evidence_json)=0 OR json_valid(candidates_json)=0
      OR json_type(candidates_json)!='array'
      OR (proposed_rule_json IS NOT NULL AND json_valid(proposed_rule_json)=0)`).get() as { n: number }).n;
  if (invalidJson > 0) {
    throw new MigrationError(`[v62] 映射例外存在 ${invalidJson} 行非法 JSON`);
  }
  const orphans = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
  if (orphans.length > 0) {
    throw new MigrationError(`[v62] 重建后 foreign_key_check 命中 ${orphans.length} 条`);
  }
}

function migrateV62MappingExceptionWorkflow(db: Database.Database): void {
  requireExactColumns(db, '[v62 preflight]', 'historian_mapping_exceptions', [
    'exception_id', 'operation_id', 'import_batch_id', 'unmapped_row_id', 'exception_type',
    'conflict_kind', 'raw_tag', 'raw_tag_normalized', 'field_code', 'sampled_at',
    'candidate_value', 'existing_sample_id', 'existing_value', 'source_unit', 'target_unit',
    'evidence_json', 'evidence_sha256', 'status', 'created_by_user_id', 'created_by_name',
    'created_at',
  ]);
  requireForeignKeys(db, '[v62 preflight]', 'historian_mapping_exceptions', [
    { parent: 'historian_mapping_backfill_operations', from: 'operation_id' },
  ]);
  const rows = db.prepare('SELECT * FROM historian_mapping_exceptions ORDER BY exception_id').all() as Array<{
    exception_id: string;
    operation_id: string;
    import_batch_id: number;
    unmapped_row_id: number;
    exception_type: string;
    conflict_kind: string;
    raw_tag: string;
    raw_tag_normalized: string;
    field_code: string | null;
    sampled_at: string;
    candidate_value: number;
    existing_sample_id: number | null;
    existing_value: number | null;
    source_unit: string | null;
    target_unit: string | null;
    evidence_json: string;
    evidence_sha256: string;
    status: string;
    created_by_user_id: number;
    created_by_name: string;
    created_at: string;
  }>;
  for (const row of rows) {
    if (!V62_EXCEPTION_TYPES.includes(row.exception_type as typeof V62_EXCEPTION_TYPES[number])) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 类型非法：${row.exception_type}`);
    }
    if (row.status !== 'OPEN') {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 状态无法无损迁移：${row.status}`);
    }
    let evidence: unknown;
    try {
      evidence = JSON.parse(row.evidence_json);
    } catch {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} evidence_json 已损坏`);
    }
    const actualHash = createHash('sha256').update(row.evidence_json, 'utf8').digest('hex');
    if (actualHash !== row.evidence_sha256) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} evidence hash 校验失败`);
    }
    if (!evidence || typeof evidence !== 'object') {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} evidence 必须是对象`);
    }
  }

  db.exec(`
    DROP INDEX IF EXISTS idx_hist_mapping_exceptions_batch;
    DROP INDEX IF EXISTS idx_hist_mapping_exceptions_status;
    ALTER TABLE historian_mapping_exceptions RENAME TO _v62_historian_mapping_exceptions_old;
    ${v62ExceptionTableSql('historian_mapping_exceptions')};
  `);
  const operation = db.prepare(`SELECT profile_id, profile_version
    FROM historian_mapping_backfill_operations WHERE operation_id=?`);
  const profile = db.prepare(`SELECT process_code FROM source_profiles
    WHERE profile_id=? AND version=?`);
  const insert = db.prepare(`INSERT INTO historian_mapping_exceptions (
    exception_id,fingerprint_sha256,operation_id,import_batch_id,unmapped_row_id,source_kind,
    profile_id,profile_version,process_code,exception_type,conflict_kind,raw_tag,
    raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,existing_value,
    source_unit,target_unit,candidates_json,proposed_rule_json,evidence_json,evidence_sha256,status,
    assigned_to_user_id,assigned_to_name,resolution_note,published_mapping_revision,row_revision,
    created_by_user_id,created_by_name,created_at,updated_at,resolved_at
  ) VALUES (?,?,?,?,?,'BACKFILL',?,?,?,?,?,?,?,?,?,?,?,?,?,?,'[]',NULL,?,?,'OPEN',
    NULL,NULL,NULL,NULL,1,?,?,?,?,NULL)`);
  for (const row of rows) {
    const op = operation.get(row.operation_id) as {
      profile_id: string;
      profile_version: number;
    } | undefined;
    if (!op) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 的 backfill operation 不存在`);
    }
    const profileRow = profile.get(op.profile_id, op.profile_version) as {
      process_code: string;
    } | undefined;
    if (!profileRow) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 的来源档案不存在`);
    }
    const fingerprint = createHash('sha256')
      .update(`BACKFILL\u0000${row.exception_id}\u0000${row.evidence_sha256}`, 'utf8')
      .digest('hex');
    insert.run(
      row.exception_id,
      fingerprint,
      row.operation_id,
      row.import_batch_id,
      row.unmapped_row_id,
      op.profile_id,
      op.profile_version,
      profileRow.process_code,
      row.exception_type,
      row.conflict_kind,
      row.raw_tag,
      row.raw_tag_normalized,
      row.field_code,
      row.sampled_at,
      row.candidate_value,
      row.existing_sample_id,
      row.existing_value,
      row.source_unit,
      row.target_unit,
      row.evidence_json,
      row.evidence_sha256,
      row.created_by_user_id,
      row.created_by_name,
      row.created_at,
      row.created_at,
    );
  }
  db.exec(`
    DROP TABLE _v62_historian_mapping_exceptions_old;
    CREATE INDEX idx_hist_mapping_exceptions_batch
      ON historian_mapping_exceptions(import_batch_id, status, exception_type);
    CREATE INDEX idx_hist_mapping_exceptions_status
      ON historian_mapping_exceptions(status, updated_at DESC);
    CREATE INDEX idx_hist_mapping_exceptions_assignee
      ON historian_mapping_exceptions(assigned_to_user_id, status, updated_at DESC);
    CREATE INDEX idx_hist_mapping_exceptions_profile
      ON historian_mapping_exceptions(profile_id, profile_version, status, updated_at DESC);
  `);
  const migrated = db.prepare('SELECT exception_id,evidence_json,evidence_sha256 FROM historian_mapping_exceptions')
    .all() as Array<{ exception_id: string; evidence_json: string; evidence_sha256: string }>;
  if (migrated.length !== rows.length) {
    throw new MigrationError(`[v62] 例外重建行数不一致（before=${rows.length}, after=${migrated.length}）`);
  }
  for (const row of rows) {
    const after = migrated.find(item => item.exception_id === row.exception_id);
    if (!after || after.evidence_json !== row.evidence_json || after.evidence_sha256 !== row.evidence_sha256) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 的 evidence/hash 未原样保留`);
    }
  }
  verifyV62MappingExceptionWorkflow(db);
}

/**
 * v62 反向演练只允许没有产生 P8 工作流事实时回到 v61。任何 DCS/LIMS 例外、
 * 指派、候选、拟议规则或终态都属于生产事实，反向脚本 loud fail，绝不静默丢弃。
 */
export const V62_REVERSE_SQL = `
  CREATE TEMP TABLE _v62_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v62_reverse_guard_check BEFORE INSERT ON _v62_reverse_guard
  WHEN EXISTS (
    SELECT 1 FROM historian_mapping_exceptions
    WHERE source_kind!='BACKFILL'
       OR status!='OPEN'
       OR candidates_json!='[]'
       OR proposed_rule_json IS NOT NULL
       OR assigned_to_user_id IS NOT NULL
       OR assigned_to_name IS NOT NULL
       OR resolution_note IS NOT NULL
       OR published_mapping_revision IS NOT NULL
       OR row_revision!=1
       OR updated_at!=created_at
       OR resolved_at IS NOT NULL
  )
  BEGIN
    SELECT RAISE(ABORT, 'v62 reverse blocked: P8 workflow facts exist');
  END;
  INSERT INTO _v62_reverse_guard(id) VALUES (1);
  DROP TRIGGER _v62_reverse_guard_check;
  DROP TABLE _v62_reverse_guard;

  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_batch;
  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_status;
  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_assignee;
  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_profile;
  ALTER TABLE historian_mapping_exceptions RENAME TO _v62_historian_mapping_exceptions_new;
  CREATE TABLE historian_mapping_exceptions (
    exception_id TEXT PRIMARY KEY,
    operation_id TEXT NOT NULL,
    import_batch_id INTEGER NOT NULL,
    unmapped_row_id INTEGER NOT NULL,
    exception_type TEXT NOT NULL,
    conflict_kind TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT,
    sampled_at TEXT NOT NULL,
    candidate_value REAL NOT NULL,
    existing_sample_id INTEGER,
    existing_value REAL,
    source_unit TEXT,
    target_unit TEXT,
    evidence_json TEXT NOT NULL,
    evidence_sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(operation_id, unmapped_row_id, exception_type, conflict_kind),
    FOREIGN KEY(operation_id) REFERENCES historian_mapping_backfill_operations(operation_id)
      DEFERRABLE INITIALLY DEFERRED
  );
  INSERT INTO historian_mapping_exceptions (
    exception_id,operation_id,import_batch_id,unmapped_row_id,exception_type,conflict_kind,
    raw_tag,raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,
    existing_value,source_unit,target_unit,evidence_json,evidence_sha256,status,
    created_by_user_id,created_by_name,created_at
  )
  SELECT exception_id,operation_id,import_batch_id,unmapped_row_id,exception_type,conflict_kind,
    raw_tag,raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,
    existing_value,source_unit,target_unit,evidence_json,evidence_sha256,status,
    created_by_user_id,created_by_name,created_at
  FROM _v62_historian_mapping_exceptions_new;
  DROP TABLE _v62_historian_mapping_exceptions_new;
  CREATE INDEX idx_hist_mapping_exceptions_batch
    ON historian_mapping_exceptions(import_batch_id, exception_type, status);
  CREATE INDEX idx_hist_mapping_exceptions_status
    ON historian_mapping_exceptions(status, created_at DESC);
`;

export const migration: VersionedMigration = {
  version: 62,
  label: 'V6.1 P8：统一 DCS/LIMS 映射例外可恢复队列与审批状态机',
  statements: [],
  run: migrateV62MappingExceptionWorkflow,
};
