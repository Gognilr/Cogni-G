/**
 * 迁移 v71：V6.2 G3：版本与哈希契约（工件版本登记、依赖 DAG 与失效传播审计）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/**
 * v71 · V6.2 G3 版本与哈希契约。
 *
 * 本包**只新建表**，不读任何既有列，因此在任何历史链路上都自足
 * （v70 的教训：引用后期 ALTER 追加列会让整包在老库上回滚）。
 * 唯一触碰既有表的是给 `decision_run_manifests` 追加一列外键式引用，
 * 且在追加前先探表存在与列是否已有。
 *
 * 身份约束下沉到 CHECK 与触发器，而不是靠服务层自觉：
 * `artifact_uid` 由 `kind@scope#sha256` 三段推导，CHECK 直接钉死这个等式，
 * 于是任何绕过服务层的裸 INSERT 也造不出身份与内容不符的行。
 */
function migrateV71ArtifactVersionContract(db: Database.Database): void {
  const KINDS = "'GRAPH_REVISION','FIELD_SEMANTIC_SET','UNIT_SET','CONSTRAINT_SET','FEATURE_SCHEMA','MECHANISM_SCHEMA','EVIDENCE_SNAPSHOT','COMPILER_MANIFEST','DECISION_RECEIPT'";

  db.exec(`CREATE TABLE IF NOT EXISTS artifact_versions (
    artifact_uid        TEXT PRIMARY KEY,
    kind                TEXT NOT NULL,
    scope_key           TEXT NOT NULL,
    content_sha256      TEXT NOT NULL,
    content_json        TEXT,
    business_ref        TEXT,
    status              TEXT NOT NULL DEFAULT 'ACTIVE',
    superseded_by       TEXT,
    created_by          TEXT NOT NULL,
    created_at          TEXT NOT NULL,
    invalidation_id     TEXT,
    invalidated_at      TEXT,
    invalidation_reason TEXT,
    CHECK (kind IN (${KINDS})),
    CHECK (status IN ('ACTIVE','SUPERSEDED','STALE','REVOKED')),
    CHECK (length(content_sha256) = 64),
    CHECK (length(trim(scope_key)) > 0),
    CHECK (content_json IS NULL OR json_valid(content_json)),
    CHECK (artifact_uid = kind || '@' || scope_key || '#' || content_sha256)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_versions_kind_scope
    ON artifact_versions(kind, scope_key, status)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_versions_business_ref
    ON artifact_versions(business_ref)`);

  // 依赖边只登记"下游钉了哪个上游"。种类层面的合法性（是否为已声明的直接上游）
  // 由 `artifact-version.ts` 的 DAG 在服务层判定——把九种类的邻接表塞进 CHECK
  // 会让每次契约演进都要改迁移，得不偿失；库层只保证不自指、不悬挂。
  db.exec(`CREATE TABLE IF NOT EXISTS artifact_dependency_edges (
    downstream_uid TEXT NOT NULL,
    upstream_uid   TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    PRIMARY KEY (downstream_uid, upstream_uid),
    CHECK (downstream_uid <> upstream_uid),
    FOREIGN KEY (downstream_uid) REFERENCES artifact_versions(artifact_uid),
    FOREIGN KEY (upstream_uid)   REFERENCES artifact_versions(artifact_uid)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_edges_upstream
    ON artifact_dependency_edges(upstream_uid)`);

  db.exec(`CREATE TABLE IF NOT EXISTS artifact_invalidations (
    invalidation_id TEXT PRIMARY KEY,
    root_uid        TEXT NOT NULL,
    trigger         TEXT NOT NULL,
    target_status   TEXT NOT NULL,
    reason          TEXT NOT NULL,
    impact_json     TEXT NOT NULL,
    impact_sha256   TEXT NOT NULL,
    actor           TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    CHECK (target_status IN ('STALE','REVOKED')),
    CHECK (json_valid(impact_json)),
    CHECK (length(impact_sha256) = 64)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_invalidations_root
    ON artifact_invalidations(root_uid, created_at)`);

  // ── 不可变性与状态单调性：三条触发器 ──────────────────────────────────────
  // 与 G2 的 semantic_id 同一思路：身份与内容的保证不能依赖"所有写入方都记得走服务层"，
  // 漏一次就不再是保证。可变的只有状态列与失效登记列。
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_artifact_version_immutable
    BEFORE UPDATE OF artifact_uid, kind, scope_key, content_sha256, content_json, created_by, created_at
    ON artifact_versions
    WHEN OLD.artifact_uid IS NOT NEW.artifact_uid
      OR OLD.kind IS NOT NEW.kind
      OR OLD.scope_key IS NOT NEW.scope_key
      OR OLD.content_sha256 IS NOT NEW.content_sha256
      OR OLD.content_json IS NOT NEW.content_json
      OR OLD.created_by IS NOT NEW.created_by
      OR OLD.created_at IS NOT NEW.created_at
    BEGIN
      SELECT RAISE(ABORT, '工件版本的身份与内容不可变：改内容必须注册新版本');
    END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_artifact_version_no_reactivate
    BEFORE UPDATE OF status ON artifact_versions
    WHEN NEW.status = 'ACTIVE' AND OLD.status <> 'ACTIVE'
    BEGIN
      SELECT RAISE(ABORT, '工件状态不得回到 ACTIVE：失效后重新生效只能表达为注册新版本');
    END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_artifact_version_revoked_terminal
    BEFORE UPDATE OF status ON artifact_versions
    WHEN OLD.status = 'REVOKED' AND NEW.status <> 'REVOKED'
    BEGIN
      SELECT RAISE(ABORT, 'REVOKED 是终态：被撤销的工件不得降级为 STALE 或 SUPERSEDED');
    END`);

  // ── 既有清单接入 DAG ────────────────────────────────────────────────────────
  // `decision_run_manifests` 是 COMPILER_MANIFEST 的存量形态。补一列指向工件登记，
  // 让"这次运行钉了哪套定义"可从既有表直达 DAG，而不是再建一张平行清单表。
  const hasManifests = !!db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_run_manifests'"
  ).get();
  if (hasManifests) {
    const cols = new Set(
      (db.prepare('PRAGMA table_info(decision_run_manifests)').all() as Array<{ name: string }>).map(c => c.name)
    );
    if (!cols.has('compiler_artifact_uid')) {
      db.exec('ALTER TABLE decision_run_manifests ADD COLUMN compiler_artifact_uid TEXT');
    }
  }

  verifyV71ArtifactVersionContract(db);
}

function verifyV71ArtifactVersionContract(db: Database.Database): void {
  const context = '[v71]';
  for (const table of ['artifact_versions', 'artifact_dependency_edges', 'artifact_invalidations']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      throw new MigrationError(`${context} 缺表 ${table}`);
    }
  }
  for (const trigger of [
    'trg_artifact_version_immutable',
    'trg_artifact_version_no_reactivate',
    'trg_artifact_version_revoked_terminal',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺触发器 ${trigger}`);
    }
  }
  // 不变式：身份必须等于 kind@scope#sha256（CHECK 已钉死，这里对存量数据再验一次，
  // 因为 CHECK 只在写入时生效，从旧备份恢复的库不会被重新校验）。
  const badUid = db.prepare(`SELECT COUNT(*) AS n FROM artifact_versions
     WHERE artifact_uid <> kind || '@' || scope_key || '#' || content_sha256`).get() as { n: number };
  if (badUid.n > 0) throw new MigrationError(`${context} 存在 ${badUid.n} 行工件身份与内容不符`);
  // 不变式：依赖边不得悬挂——悬挂边会让失效传播漏掉真实下游。
  const dangling = db.prepare(`SELECT COUNT(*) AS n FROM artifact_dependency_edges e
     WHERE NOT EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_uid = e.downstream_uid)
        OR NOT EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_uid = e.upstream_uid)`).get() as { n: number };
  if (dangling.n > 0) throw new MigrationError(`${context} 存在 ${dangling.n} 条悬挂依赖边`);
}

/** 供专项直接在最小结构库上验证 v71 自足性的测试入口（同 v70 的理由）。 */
export function migrateV71ForTest(db: Database.Database): void {
  migrateV71ArtifactVersionContract(db);
}

/** v71 反向：先摘触发器与索引，再摘表，最后摘既有表上追加的列。 */
export const V71_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_artifact_version_immutable;
  DROP TRIGGER IF EXISTS trg_artifact_version_no_reactivate;
  DROP TRIGGER IF EXISTS trg_artifact_version_revoked_terminal;
  DROP INDEX IF EXISTS idx_artifact_versions_kind_scope;
  DROP INDEX IF EXISTS idx_artifact_versions_business_ref;
  DROP INDEX IF EXISTS idx_artifact_edges_upstream;
  DROP INDEX IF EXISTS idx_artifact_invalidations_root;
  DROP TABLE IF EXISTS artifact_dependency_edges;
  DROP TABLE IF EXISTS artifact_invalidations;
  DROP TABLE IF EXISTS artifact_versions;
  ALTER TABLE decision_run_manifests DROP COLUMN compiler_artifact_uid;
`;

export const migration: VersionedMigration = {
  version: 71,
  label: 'V6.2 G3：版本与哈希契约（工件版本登记、依赖 DAG 与失效传播审计）',
  statements: [],
  run: migrateV71ArtifactVersionContract,
};
