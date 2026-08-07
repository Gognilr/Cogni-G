/**
 * 迁移 v72：V6.2 G4：资源级 ACL、职责分离与服务端证据推导标记
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys } from './helpers';

function migrateV72Governance(db: Database.Database): void {
  const context = '[v72]';
  const tableExists = (name: string): boolean => Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  );
  const columns = (name: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!tableExists(table) || columns(table).has(column)) return;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  db.exec(`CREATE TABLE IF NOT EXISTS governance_acl_grants (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    business_duty TEXT NOT NULL CHECK(business_duty IN (
      'PROCESS_ENGINEER','ANALYST','MODEL_TRAINER','MODEL_VALIDATOR',
      'MODEL_ACTIVATOR','SAFETY_REVIEWER','DECISION_APPROVER','AUDITOR'
    )),
    action TEXT NOT NULL CHECK(action IN (
      'READ','CREATE','EDIT','SUBMIT','REVIEW','APPROVE','VALIDATE','ACTIVATE','EXECUTE','EXPORT','DELETE'
    )),
    resource_type TEXT NOT NULL CHECK(resource_type IN (
      'PRODUCTION_BATCH','GRAPH_REVISION','FIELD_SEMANTIC','MECHANISM_ASSERTION','CAUSAL_ASSERTION',
      'MODEL_VALIDATION','DECISION_CANDIDATE','DECISION','EXPORT','CONFIGURATION_CHANGE_SET'
    )),
    resource_id TEXT NOT NULL CHECK(length(trim(resource_id)) > 0),
    site_code TEXT CHECK(site_code IS NULL OR length(trim(site_code)) > 0),
    plant_code TEXT CHECK(plant_code IS NULL OR length(trim(plant_code)) > 0),
    process_code TEXT CHECK(process_code IS NULL OR length(trim(process_code)) > 0),
    batch_id TEXT CHECK(batch_id IS NULL OR length(trim(batch_id)) > 0),
    granted_by_user_id INTEGER NOT NULL,
    granted_at TEXT NOT NULL,
    revoked_at TEXT,
    revoke_reason TEXT,
    CHECK(resource_id <> '*' OR site_code IS NOT NULL OR plant_code IS NOT NULL OR process_code IS NOT NULL OR batch_id IS NOT NULL),
    FOREIGN KEY(user_id) REFERENCES users(id),
    FOREIGN KEY(granted_by_user_id) REFERENCES users(id)
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_governance_acl_active
    ON governance_acl_grants(
      user_id,business_duty,action,resource_type,resource_id,
      COALESCE(site_code,''),COALESCE(plant_code,''),COALESCE(process_code,''),COALESCE(batch_id,'')
    ) WHERE revoked_at IS NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_governance_acl_lookup
    ON governance_acl_grants(user_id,action,resource_type,resource_id,revoked_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_governance_acl_scope
    ON governance_acl_grants(process_code,batch_id,plant_code,site_code)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_governance_grant_immutable
    BEFORE UPDATE OF user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_by_user_id,granted_at
    ON governance_acl_grants
    BEGIN SELECT RAISE(ABORT, 'GOV_GRANT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_governance_conflicting_model_duties
    BEFORE INSERT ON governance_acl_grants
    WHEN (
      NEW.business_duty='MODEL_TRAINER' AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR')
      )
    ) OR (
      NEW.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR') AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty='MODEL_TRAINER'
      )
    ) BEGIN SELECT RAISE(ABORT, 'GOV_CONFLICTING_MODEL_DUTIES'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_governance_revocation_terminal
    BEFORE UPDATE OF revoked_at,revoke_reason ON governance_acl_grants
    WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason))=0
    BEGIN SELECT RAISE(ABORT, 'GOV_REVOCATION_TERMINAL'); END`);

  // 配置域扩展只扩工作流外壳；G4 不创建图谱/机理/因果业务真相表。
  if (tableExists('configuration_change_items')) {
    const expected = ['id', 'change_set_id', 'configuration_domain', 'target_key', 'before_json', 'after_json', 'created_at'];
    const actual = [...columns('configuration_change_items')];
    if (actual.join('|') !== expected.join('|')) {
      throw new MigrationError(`${context} configuration_change_items 结构漂移，拒绝重建`);
    }
    db.exec('DROP TABLE IF EXISTS configuration_change_items_v72');
    db.exec(`CREATE TABLE configuration_change_items_v72 (
      id TEXT PRIMARY KEY,
      change_set_id TEXT NOT NULL,
      configuration_domain TEXT NOT NULL CHECK(configuration_domain IN (
        'RULE','CONSTRAINT_RULE','INDUSTRIAL_LIMIT','FIELD_CLASSIFICATION','ECONOMIC_PRICE_BOOK',
        'GRAPH_REVISION','FIELD_SEMANTIC','MECHANISM_ASSERTION','CAUSAL_ASSERTION','MODEL_QUALIFICATION'
      )),
      target_key TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(change_set_id) REFERENCES configuration_change_sets(id)
    )`);
    db.exec(`INSERT INTO configuration_change_items_v72
      (id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at)
      SELECT id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at
      FROM configuration_change_items`);
    db.exec('DROP TABLE configuration_change_items');
    db.exec('ALTER TABLE configuration_change_items_v72 RENAME TO configuration_change_items');
    db.exec('CREATE INDEX idx_config_change_items_set ON configuration_change_items(change_set_id)');
  }

  addColumn('configuration_change_sets', 'site_code', 'site_code TEXT');
  addColumn('configuration_change_sets', 'plant_code', 'plant_code TEXT');
  addColumn('configuration_change_sets', 'process_code', 'process_code TEXT');
  addColumn('configuration_change_sets', 'batch_id', 'batch_id TEXT');
  addColumn('model_qualifications', 'assessed_by_user_id', 'assessed_by_user_id INTEGER');
  addColumn('model_validation_runs', 'executed_by_user_id', 'executed_by_user_id INTEGER');
  addColumn('production_evidence_snapshots', 'derivation_source',
    "derivation_source TEXT NOT NULL DEFAULT 'UNVERIFIED_LEGACY_INPUT'");
  addColumn('production_evidence_snapshots', 'derived_model_registry_id', 'derived_model_registry_id INTEGER');

  if (tableExists('configuration_change_sets')) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_config_changeset_no_self_review
      BEFORE UPDATE OF reviewed_by_user_id ON configuration_change_sets
      WHEN NEW.requires_four_eyes=1 AND NEW.requested_by_user_id IS NOT NULL
       AND NEW.reviewed_by_user_id=NEW.requested_by_user_id
      BEGIN SELECT RAISE(ABORT, 'GOV_AUTHOR_REVIEWER_SEPARATION'); END`);
  }
  const registryCols = tableExists('ml_model_registry') ? columns('ml_model_registry') : new Set<string>();
  const runCols = tableExists('model_training_runs') ? columns('model_training_runs') : new Set<string>();
  if (registryCols.has('training_run_evidence_id') && registryCols.has('validated_by_user_id')
    && registryCols.has('activated_by_user_id') && runCols.has('created_by_user_id')) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_trainer_not_validator
      BEFORE UPDATE OF validated_by_user_id ON ml_model_registry
      WHEN NEW.validated_by_user_id IS NOT NULL AND NEW.validated_by_user_id=(
        SELECT created_by_user_id FROM model_training_runs WHERE id=NEW.training_run_evidence_id
      ) BEGIN SELECT RAISE(ABORT, 'GOV_TRAINER_VALIDATOR_SEPARATION'); END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_trainer_not_activator
      BEFORE UPDATE OF activated_by_user_id ON ml_model_registry
      WHEN NEW.activated_by_user_id IS NOT NULL AND NEW.activated_by_user_id=(
        SELECT created_by_user_id FROM model_training_runs WHERE id=NEW.training_run_evidence_id
      ) BEGIN SELECT RAISE(ABORT, 'GOV_TRAINER_ACTIVATOR_SEPARATION'); END`);
  }

  requireExactColumns(db, context, 'governance_acl_grants', [
    'id', 'user_id', 'business_duty', 'action', 'resource_type', 'resource_id',
    'site_code', 'plant_code', 'process_code', 'batch_id', 'granted_by_user_id',
    'granted_at', 'revoked_at', 'revoke_reason',
  ]);
  requireForeignKeys(db, context, 'governance_acl_grants', [
    { parent: 'users', from: 'user_id' }, { parent: 'users', from: 'granted_by_user_id' },
  ]);
  const governanceSql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  for (const token of ['MODEL_TRAINER', 'GRAPH_REVISION', "resource_id <> '*'", 'length(trim(resource_id)) > 0']) {
    if (!governanceSql.includes(token)) throw new MigrationError(`${context} governance_acl_grants 缺少约束 ${token}`);
  }
  for (const index of ['ux_governance_acl_active', 'idx_governance_acl_lookup', 'idx_governance_acl_scope']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(index)) {
      throw new MigrationError(`${context} 缺索引 ${index}`);
    }
  }
  for (const trigger of [
    'trg_governance_grant_immutable', 'trg_governance_conflicting_model_duties',
    'trg_governance_revocation_terminal',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺触发器 ${trigger}`);
    }
  }
}

/** 供 G4 专项直接验证最小结构自足性。 */
export function migrateV72ForTest(db: Database.Database): void {
  migrateV72Governance(db);
}

export const V72_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_config_changeset_no_self_review;
  DROP TRIGGER IF EXISTS trg_model_trainer_not_validator;
  DROP TRIGGER IF EXISTS trg_model_trainer_not_activator;
  DROP TRIGGER IF EXISTS trg_governance_grant_immutable;
  DROP TRIGGER IF EXISTS trg_governance_conflicting_model_duties;
  DROP TRIGGER IF EXISTS trg_governance_revocation_terminal;
  DROP INDEX IF EXISTS ux_governance_acl_active;
  DROP INDEX IF EXISTS idx_governance_acl_lookup;
  DROP INDEX IF EXISTS idx_governance_acl_scope;
  DROP TABLE IF EXISTS governance_acl_grants;
  DROP TABLE IF EXISTS configuration_change_items_v71;
  CREATE TABLE configuration_change_items_v71 (
    id TEXT PRIMARY KEY,
    change_set_id TEXT NOT NULL,
    configuration_domain TEXT NOT NULL CHECK(configuration_domain IN ('RULE','INDUSTRIAL_LIMIT','FIELD_CLASSIFICATION','ECONOMIC_PRICE_BOOK')),
    target_key TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(change_set_id) REFERENCES configuration_change_sets(id)
  );
  INSERT INTO configuration_change_items_v71
    (id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at)
    SELECT id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at
    FROM configuration_change_items;
  DROP TABLE configuration_change_items;
  ALTER TABLE configuration_change_items_v71 RENAME TO configuration_change_items;
  CREATE INDEX idx_config_change_items_set ON configuration_change_items(change_set_id);
  ALTER TABLE configuration_change_sets DROP COLUMN site_code;
  ALTER TABLE configuration_change_sets DROP COLUMN plant_code;
  ALTER TABLE configuration_change_sets DROP COLUMN process_code;
  ALTER TABLE configuration_change_sets DROP COLUMN batch_id;
  ALTER TABLE model_qualifications DROP COLUMN assessed_by_user_id;
  ALTER TABLE model_validation_runs DROP COLUMN executed_by_user_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN derivation_source;
  ALTER TABLE production_evidence_snapshots DROP COLUMN derived_model_registry_id;
`;

export const migration: VersionedMigration = {
  version: 72,
  label: 'V6.2 G4：资源级 ACL、职责分离与服务端证据推导标记',
  statements: [],
  run: migrateV72Governance,
};
