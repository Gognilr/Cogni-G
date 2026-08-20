/**
 * V6.5 R42：把 v1 证据快照的生命周期哨兵从 BLOCKED 分离为 LEGACY_V1。
 *
 * `BLOCKED` 仍然是 evidence_status 的内容裁决，也仍然可以作为发布结果语义
 * 的历史文案；它不再是 snapshot_status 的合法生命周期值。2190 条 v1 行不能
 * 改成 VALID，否则会穿透所有只读 VALID 查询、准入、回放和失效传播。这里仅重建
 * 这一列的 CHECK/default，保留 v2 的 VALID/STALE/REVOKED 和所有其它事实列。
 *
 * SQLite 没有 ALTER COLUMN；用 ADD 临时列 → DROP/ADD 目标列 → 回填的窄变换，
 * 不改表名、不触碰外键目标，也不改 evidence_json 或 snapshot_sha256。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'production_evidence_snapshots';
const TEMP_STATUS = '_v095_previous_snapshot_status';
const LEGACY_STATUS_DDL =
  "snapshot_status TEXT NOT NULL DEFAULT 'LEGACY_V1' CHECK(snapshot_status IN ('VALID','STALE','REVOKED','LEGACY_V1'))";

type SchemaObject = { name: string; sql: string };

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function tableColumns(db: Database.Database): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>)
    .map(row => row.name));
}

function schemaObjects(db: Database.Database, type: 'index' | 'trigger'): SchemaObject[] {
  return db.prepare(
    `SELECT name, sql FROM sqlite_master
       WHERE type=? AND tbl_name=? AND sql IS NOT NULL ORDER BY name`,
  ).all(type, TABLE) as SchemaObject[];
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function canonicalTriggerSql(sql: string): string {
  // v2 触发器只在 snapshot_contract_version=2 上生效；这里同步替换旧的
  // 状态枚举，避免 schema 中继续留有“STALE/BLOCKED -> REVOKED”的生命周期语义。
  return sql.replace(
    /OLD\.snapshot_status\s+IN\s*\(\s*'STALE'\s*,\s*'BLOCKED'\s*\)/gi,
    "OLD.snapshot_status IN ('STALE','LEGACY_V1')",
  );
}

function dropObjects(db: Database.Database, indexes: SchemaObject[], triggers: SchemaObject[]): void {
  for (const trigger of triggers) db.exec(`DROP TRIGGER IF EXISTS ${quoteIdentifier(trigger.name)}`);
  for (const index of indexes) db.exec(`DROP INDEX IF EXISTS ${quoteIdentifier(index.name)}`);
}

function recreateObjects(db: Database.Database, indexes: SchemaObject[], triggers: SchemaObject[]): void {
  for (const index of indexes) db.exec(index.sql);
  for (const trigger of triggers) db.exec(canonicalTriggerSql(trigger.sql));
}

function migrateLegacyLifecycleStatus(db: Database.Database): void {
  if (!tableExists(db, TABLE)) return;
  const columns = tableColumns(db);
  if (!columns.has('snapshot_status')) return;

  const tableRow = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
  ).get(TABLE) as { sql: string | null } | undefined;
  const tableSql = tableRow?.sql || '';
  // 全新库经 v074 已直接得到第五态；v95 对它只做一致性检查，不重复改列。
  if (tableSql.includes("DEFAULT 'LEGACY_V1'") && tableSql.includes("'LEGACY_V1'))")) {
    const oldRows = Number((db.prepare(
      `SELECT COUNT(*) AS n FROM ${TABLE} WHERE snapshot_status='BLOCKED'`,
    ).get() as { n: number }).n);
    if (oldRows !== 0) throw new MigrationError('[v95] LEGACY_V1 schema 仍有非法 BLOCKED 生命周期行');
    return;
  }
  if (!tableSql.includes("DEFAULT 'BLOCKED'") || !tableSql.includes("'BLOCKED'))")) {
    throw new MigrationError('[v95] snapshot_status 既不是旧 BLOCKED schema，也不是 LEGACY_V1 schema');
  }
  if (columns.has(TEMP_STATUS)) throw new MigrationError(`[v95] ${TEMP_STATUS} 已存在，拒绝覆盖`);

  const indexes = schemaObjects(db, 'index');
  const triggers = schemaObjects(db, 'trigger');
  const hasContractVersion = columns.has('snapshot_contract_version');
  const oldStatus = quoteIdentifier(TEMP_STATUS);
  const legacyPredicate = hasContractVersion
    ? `snapshot_contract_version=1 AND ${oldStatus}='BLOCKED'`
    : `${oldStatus}='BLOCKED'`;

  dropObjects(db, indexes, triggers);
  db.exec(`ALTER TABLE ${TABLE} ADD COLUMN ${oldStatus} TEXT`);
  db.exec(`UPDATE ${TABLE} SET ${oldStatus}=snapshot_status`);
  db.exec(`ALTER TABLE ${TABLE} DROP COLUMN snapshot_status`);
  db.exec(`ALTER TABLE ${TABLE} ADD COLUMN ${LEGACY_STATUS_DDL}`);
  db.exec(`UPDATE ${TABLE}
    SET snapshot_status=CASE WHEN ${legacyPredicate} THEN 'LEGACY_V1' ELSE ${oldStatus} END`);
  db.exec(`ALTER TABLE ${TABLE} DROP COLUMN ${oldStatus}`);
  recreateObjects(db, indexes, triggers);

  const finalSql = (db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
  ).get(TABLE) as { sql: string }).sql;
  if (!finalSql.includes("DEFAULT 'LEGACY_V1'") || !finalSql.includes("'LEGACY_V1'))")) {
    throw new MigrationError('[v95] snapshot_status LEGACY_V1 CHECK/default 未落地');
  }
  const illegalRows = Number((db.prepare(
    `SELECT COUNT(*) AS n FROM ${TABLE} WHERE snapshot_status='BLOCKED'`,
  ).get() as { n: number }).n);
  if (illegalRows !== 0) throw new MigrationError(`[v95] 仍有 ${illegalRows} 条 BLOCKED 生命周期行`);
}

/** 供 R42 专项和迁移可靠性钻使用。 */
export function migrateV95ForTest(db: Database.Database): void {
  migrateLegacyLifecycleStatus(db);
}

export const V95_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_insert_contract;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_content_immutable;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_delete_immutable;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_status_monotonic;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_supersede_chain;
  DROP INDEX IF EXISTS ux_production_evidence_v2_hash;
  DROP INDEX IF EXISTS ux_production_evidence_v2_artifact;
  DROP INDEX IF EXISTS ux_production_evidence_v2_supersedes;
  DROP INDEX IF EXISTS idx_production_evidence_v2_scope;
  DROP INDEX IF EXISTS idx_production_evidence_blocked_reason;
  ALTER TABLE production_evidence_snapshots ADD COLUMN _v095_reverse_snapshot_status TEXT;
  UPDATE production_evidence_snapshots SET _v095_reverse_snapshot_status=snapshot_status;
  ALTER TABLE production_evidence_snapshots DROP COLUMN snapshot_status;
  ALTER TABLE production_evidence_snapshots ADD COLUMN snapshot_status TEXT NOT NULL DEFAULT 'BLOCKED' CHECK(snapshot_status IN ('VALID','STALE','REVOKED','BLOCKED'));
  UPDATE production_evidence_snapshots
    SET snapshot_status=CASE
      WHEN snapshot_contract_version=1 AND _v095_reverse_snapshot_status='LEGACY_V1' THEN 'BLOCKED'
      ELSE _v095_reverse_snapshot_status END;
  ALTER TABLE production_evidence_snapshots DROP COLUMN _v095_reverse_snapshot_status;
  CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_hash
    ON production_evidence_snapshots(process_code,snapshot_sha256)
    WHERE snapshot_contract_version=2;
  CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_artifact
    ON production_evidence_snapshots(artifact_uid)
    WHERE artifact_uid IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_supersedes
    ON production_evidence_snapshots(supersedes_snapshot_id)
    WHERE supersedes_snapshot_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_production_evidence_v2_scope
    ON production_evidence_snapshots(process_code,batch_id,snapshot_status,published_at);
  CREATE INDEX IF NOT EXISTS idx_production_evidence_blocked_reason
    ON production_evidence_snapshots(blocked_reason_code,snapshot_contract_version);
  CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_insert_contract
    BEFORE INSERT ON production_evidence_snapshots
    WHEN NEW.snapshot_contract_version=2 AND (
      NEW.task_id IS NULL OR NEW.batch_id IS NULL OR NEW.process_code IS NULL
      OR length(trim(NEW.process_code))=0
      OR NEW.evidence_window_start IS NULL OR NEW.evidence_window_end IS NULL
      OR NEW.evidence_timezone IS NULL OR length(trim(NEW.evidence_timezone))=0
      OR julianday(NEW.evidence_window_start) IS NULL OR julianday(NEW.evidence_window_end) IS NULL
      OR julianday(NEW.evidence_window_start)>=julianday(NEW.evidence_window_end)
      OR NEW.graph_snapshot_id IS NOT NULL
      OR NEW.graph_artifact_uid IS NULL OR NEW.semantic_artifact_uid IS NULL
      OR NEW.unit_artifact_uid IS NULL OR NEW.constraint_artifact_uid IS NULL
      OR NEW.graph_sha256 IS NULL OR length(NEW.graph_sha256)<>64
      OR NEW.semantic_schema_sha256 IS NULL OR length(NEW.semantic_schema_sha256)<>64
      OR NEW.unit_set_sha256 IS NULL OR length(NEW.unit_set_sha256)<>64
      OR NEW.constraint_set_sha256 IS NULL OR length(NEW.constraint_set_sha256)<>64
      OR NEW.snapshot_sha256 IS NULL OR length(NEW.snapshot_sha256)<>64
      OR NEW.artifact_uid IS NULL OR NEW.published_at IS NULL
      OR NEW.snapshot_status<>'VALID'
      OR NEW.derivation_source<>'SERVER_DB_FACTS'
      OR NEW.supersedes_snapshot_id=NEW.id
      OR (NEW.supersedes_snapshot_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM production_evidence_snapshots predecessor
        WHERE predecessor.id=NEW.supersedes_snapshot_id
          AND predecessor.snapshot_contract_version=2
          AND predecessor.process_code=NEW.process_code AND predecessor.batch_id=NEW.batch_id
          AND predecessor.superseded_by_snapshot_id IS NULL
          AND predecessor.snapshot_status<>'REVOKED'
      ))
      OR NOT EXISTS (
        SELECT 1 FROM analysis_tasks task JOIN production_batches batch ON batch.id=NEW.batch_id
        WHERE task.id=NEW.task_id AND task.production_batch_id=NEW.batch_id
          AND task.process_code=NEW.process_code AND batch.process_code=NEW.process_code
          AND lower(batch.status)='confirmed'
      )
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.graph_artifact_uid AND v.kind='GRAPH_REVISION'
          AND v.scope_key=NEW.process_code AND v.content_sha256=NEW.graph_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.semantic_artifact_uid AND v.kind='FIELD_SEMANTIC_SET'
          AND v.scope_key=NEW.process_code AND v.content_sha256=NEW.semantic_schema_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.unit_artifact_uid AND v.content_sha256=NEW.unit_set_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.constraint_artifact_uid AND v.kind='CONSTRAINT_SET'
          AND v.scope_key=NEW.process_code AND v.content_sha256=NEW.constraint_set_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.artifact_uid AND v.kind='EVIDENCE_SNAPSHOT'
          AND v.content_sha256=NEW.snapshot_sha256 AND v.status='ACTIVE')
    ) BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_V2_CONTRACT_REQUIRED'); END;
  CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_content_immutable
    BEFORE UPDATE OF id,task_id,recommendation_id,batch_id,evidence_status,data_grade,model_status,
      ood_status,rule_status,safety_status,economic_status,evidence_json,created_at,derivation_source,
      derived_model_registry_id,snapshot_contract_version,process_code,evidence_window_start,
      evidence_window_end,evidence_timezone,graph_snapshot_id,graph_artifact_uid,graph_sha256,
      semantic_artifact_uid,semantic_schema_sha256,unit_artifact_uid,unit_set_sha256,
      constraint_artifact_uid,constraint_set_sha256,snapshot_sha256,artifact_uid,published_at,
      supersedes_snapshot_id
    ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END;
  CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_delete_immutable
    BEFORE DELETE ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END;
  CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_status_monotonic
    BEFORE UPDATE OF snapshot_status ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2 AND OLD.snapshot_status<>NEW.snapshot_status
      AND NOT (
        (OLD.snapshot_status='VALID' AND NEW.snapshot_status IN ('STALE','REVOKED'))
        OR (OLD.snapshot_status IN ('STALE','BLOCKED') AND NEW.snapshot_status='REVOKED')
      )
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_STATUS_TRANSITION_INVALID'); END;
  CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_supersede_chain
    BEFORE UPDATE OF superseded_by_snapshot_id ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2 AND (
      OLD.superseded_by_snapshot_id IS NOT NULL OR NEW.superseded_by_snapshot_id IS NULL
      OR NEW.superseded_by_snapshot_id=OLD.id
      OR NOT EXISTS (
        SELECT 1 FROM production_evidence_snapshots successor
        WHERE successor.id=NEW.superseded_by_snapshot_id
          AND successor.snapshot_contract_version=2
          AND successor.supersedes_snapshot_id=OLD.id
          AND successor.batch_id=OLD.batch_id AND successor.process_code=OLD.process_code
      )
    ) BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_SUPERSEDE_CHAIN_INVALID'); END;
`;

export const migration: VersionedMigration = {
  version: 95,
  label: 'V6.5 R42：生产证据快照生命周期第五态 LEGACY_V1',
  statements: [],
  run: migrateLegacyLifecycleStatus,
};
