/**
 * 迁移 v74：V6.2 C1：权威生产证据快照 v2、不可变替代链与工件锚
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出；V6.5 R42 使新库的 v2 生命周期
 * 与 LEGACY_V1 第五态保持一致，存量库的状态归一化由 v95 完成。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/**
 * v74 · V6.2 C1 权威生产证据快照 v2。
 *
 * 只扩展既有 `production_evidence_snapshots`；大对象继续冻结在 evidence_json，
 * 可检索身份/时间窗/四根锚/生命周期提升为列。`graph_snapshot_id` 仅作 nullable
 * legacy 兼容位：G3 已证明 graph_snapshots 是死表，v2 写入必须保持 NULL。
 */
function migrateV74ProductionEvidenceSnapshotV2(db: Database.Database): void {
  const context = '[v74]';
  const tableExists = (name: string): boolean => Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  );
  const columns = (name: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!columns(table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  for (const table of [
    'production_evidence_snapshots', 'analysis_tasks', 'production_batches',
    'artifact_versions', 'artifact_dependency_edges', 'decision_run_manifests',
  ]) {
    if (!tableExists(table)) throw new MigrationError(`${context} 缺少前置表 ${table}`);
  }

  addColumn('production_evidence_snapshots', 'snapshot_contract_version',
    'snapshot_contract_version INTEGER NOT NULL DEFAULT 1 CHECK(snapshot_contract_version IN (1,2))');
  addColumn('production_evidence_snapshots', 'process_code', 'process_code TEXT');
  addColumn('production_evidence_snapshots', 'evidence_window_start', 'evidence_window_start TEXT');
  addColumn('production_evidence_snapshots', 'evidence_window_end', 'evidence_window_end TEXT');
  addColumn('production_evidence_snapshots', 'evidence_timezone', 'evidence_timezone TEXT');
  addColumn('production_evidence_snapshots', 'graph_snapshot_id', 'graph_snapshot_id INTEGER');
  addColumn('production_evidence_snapshots', 'graph_artifact_uid', 'graph_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'graph_sha256', 'graph_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'semantic_artifact_uid', 'semantic_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'semantic_schema_sha256', 'semantic_schema_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'unit_artifact_uid', 'unit_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'unit_set_sha256', 'unit_set_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'constraint_artifact_uid', 'constraint_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'constraint_set_sha256', 'constraint_set_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'snapshot_sha256', 'snapshot_sha256 TEXT');
  // v1 遗留行使用独立的 LEGACY_V1 生命周期态；七维内容裁决与 v2 发布拒绝
  // 分别由 evidence_status / 服务结果承载，不能把这三个语义混用。
  addColumn('production_evidence_snapshots', 'snapshot_status',
    "snapshot_status TEXT NOT NULL DEFAULT 'LEGACY_V1' CHECK(snapshot_status IN ('VALID','STALE','REVOKED','LEGACY_V1'))");
  addColumn('production_evidence_snapshots', 'artifact_uid', 'artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'supersedes_snapshot_id', 'supersedes_snapshot_id TEXT');
  addColumn('production_evidence_snapshots', 'superseded_by_snapshot_id', 'superseded_by_snapshot_id TEXT');
  addColumn('production_evidence_snapshots', 'published_at', 'published_at TEXT');
  addColumn('production_evidence_snapshots', 'invalidated_at', 'invalidated_at TEXT');
  addColumn('production_evidence_snapshots', 'invalidation_reason', 'invalidation_reason TEXT');

  addColumn('decision_run_manifests', 'evidence_snapshot_id', 'evidence_snapshot_id TEXT');
  addColumn('decision_run_manifests', 'evidence_snapshot_artifact_uid', 'evidence_snapshot_artifact_uid TEXT');

  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_hash
    ON production_evidence_snapshots(process_code,snapshot_sha256)
    WHERE snapshot_contract_version=2`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_artifact
    ON production_evidence_snapshots(artifact_uid)
    WHERE artifact_uid IS NOT NULL`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_supersedes
    ON production_evidence_snapshots(supersedes_snapshot_id)
    WHERE supersedes_snapshot_id IS NOT NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_production_evidence_v2_scope
    ON production_evidence_snapshots(process_code,batch_id,snapshot_status,published_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_decision_manifest_evidence_snapshot
    ON decision_run_manifests(evidence_snapshot_id)`);

  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_insert_contract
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
        WHERE v.artifact_uid=NEW.unit_artifact_uid AND v.kind='UNIT_SET'
          AND v.content_sha256=NEW.unit_set_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.constraint_artifact_uid AND v.kind='CONSTRAINT_SET'
          AND v.scope_key=NEW.process_code AND v.content_sha256=NEW.constraint_set_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.artifact_uid AND v.kind='EVIDENCE_SNAPSHOT'
          AND v.content_sha256=NEW.snapshot_sha256 AND v.status='ACTIVE')
    ) BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_V2_CONTRACT_REQUIRED'); END`);

  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_content_immutable
    BEFORE UPDATE OF id,task_id,recommendation_id,batch_id,evidence_status,data_grade,model_status,
      ood_status,rule_status,safety_status,economic_status,evidence_json,created_at,derivation_source,
      derived_model_registry_id,snapshot_contract_version,process_code,evidence_window_start,
      evidence_window_end,evidence_timezone,graph_snapshot_id,graph_artifact_uid,graph_sha256,
      semantic_artifact_uid,semantic_schema_sha256,unit_artifact_uid,unit_set_sha256,
      constraint_artifact_uid,constraint_set_sha256,snapshot_sha256,artifact_uid,published_at,
      supersedes_snapshot_id
    ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_delete_immutable
    BEFORE DELETE ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_status_monotonic
    BEFORE UPDATE OF snapshot_status ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2 AND OLD.snapshot_status<>NEW.snapshot_status
      AND NOT (
        (OLD.snapshot_status='VALID' AND NEW.snapshot_status IN ('STALE','REVOKED'))
        OR (OLD.snapshot_status IN ('STALE','LEGACY_V1') AND NEW.snapshot_status='REVOKED')
      )
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_STATUS_TRANSITION_INVALID'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_supersede_chain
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
    ) BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_SUPERSEDE_CHAIN_INVALID'); END`);

  const required = [
    'snapshot_contract_version','process_code','evidence_window_start','evidence_window_end','evidence_timezone',
    'graph_snapshot_id','graph_artifact_uid','graph_sha256','semantic_artifact_uid','semantic_schema_sha256',
    'unit_artifact_uid','unit_set_sha256','constraint_artifact_uid','constraint_set_sha256','snapshot_sha256',
    'snapshot_status','artifact_uid','supersedes_snapshot_id','superseded_by_snapshot_id','published_at',
    'invalidated_at','invalidation_reason',
  ];
  const actual = columns('production_evidence_snapshots');
  for (const column of required) if (!actual.has(column)) throw new MigrationError(`${context} production_evidence_snapshots 缺列 ${column}`);
}

/** 供 C1 专项验证 fresh / reverse / re-forward。 */
export function migrateV74ForTest(db: Database.Database): void {
  migrateV74ProductionEvidenceSnapshotV2(db);
}

export const V74_REVERSE_SQL = `
  -- v6.5 v94 的投影索引依赖 snapshot_contract_version；老链回退前必须先摘除。
  DROP INDEX IF EXISTS idx_production_evidence_blocked_reason;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_insert_contract;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_content_immutable;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_delete_immutable;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_status_monotonic;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_supersede_chain;
  DROP INDEX IF EXISTS ux_production_evidence_v2_hash;
  DROP INDEX IF EXISTS ux_production_evidence_v2_artifact;
  DROP INDEX IF EXISTS ux_production_evidence_v2_supersedes;
  DROP INDEX IF EXISTS idx_production_evidence_v2_scope;
  DROP INDEX IF EXISTS idx_decision_manifest_evidence_snapshot;
  ALTER TABLE decision_run_manifests DROP COLUMN evidence_snapshot_artifact_uid;
  ALTER TABLE decision_run_manifests DROP COLUMN evidence_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN invalidation_reason;
  ALTER TABLE production_evidence_snapshots DROP COLUMN invalidated_at;
  ALTER TABLE production_evidence_snapshots DROP COLUMN published_at;
  ALTER TABLE production_evidence_snapshots DROP COLUMN superseded_by_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN supersedes_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN snapshot_status;
  ALTER TABLE production_evidence_snapshots DROP COLUMN snapshot_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN constraint_set_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN constraint_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN unit_set_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN unit_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN semantic_schema_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN semantic_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN graph_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN graph_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN graph_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN evidence_timezone;
  ALTER TABLE production_evidence_snapshots DROP COLUMN evidence_window_end;
  ALTER TABLE production_evidence_snapshots DROP COLUMN evidence_window_start;
  ALTER TABLE production_evidence_snapshots DROP COLUMN process_code;
  ALTER TABLE production_evidence_snapshots DROP COLUMN snapshot_contract_version;
`;

export const migration: VersionedMigration = {
  version: 74,
  label: 'V6.2 C1：权威生产证据快照 v2、不可变替代链与工件锚',
  statements: [],
  run: migrateV74ProductionEvidenceSnapshotV2,
};
