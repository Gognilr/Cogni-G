/**
 * 迁移 v73：V6.2 I2：正式物料/能量衡算 v2 契约、运行分类与版本证据
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

function migrateV73ReconciliationV2(db: Database.Database): void {
  const context = '[v73]';
  const tableExists = (name: string): boolean => Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  );
  const columns = (name: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!columns(table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  for (const table of ['reconciliation_models', 'reconciliation_runs', 'field_type_dimensions', 'unit_conversions', 'governance_acl_grants']) {
    if (!tableExists(table)) throw new MigrationError(`${context} 缺少前置表 ${table}`);
  }

  const governanceSql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!governanceSql.includes('RECONCILIATION_MODEL')) {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_governance_grant_immutable;
      DROP TRIGGER IF EXISTS trg_governance_conflicting_model_duties;
      DROP TRIGGER IF EXISTS trg_governance_revocation_terminal;
      DROP INDEX IF EXISTS ux_governance_acl_active;
      DROP INDEX IF EXISTS idx_governance_acl_lookup;
      DROP INDEX IF EXISTS idx_governance_acl_scope;
      DROP TABLE IF EXISTS governance_acl_grants_v72;
      ALTER TABLE governance_acl_grants RENAME TO governance_acl_grants_v72;
      CREATE TABLE governance_acl_grants (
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
          'MODEL_VALIDATION','RECONCILIATION_MODEL','DECISION_CANDIDATE','DECISION','EXPORT','CONFIGURATION_CHANGE_SET'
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
      );
      INSERT INTO governance_acl_grants
        (id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
         granted_by_user_id,granted_at,revoked_at,revoke_reason)
        SELECT id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
          granted_by_user_id,granted_at,revoked_at,revoke_reason
        FROM governance_acl_grants_v72;
      DROP TABLE governance_acl_grants_v72;
      CREATE UNIQUE INDEX ux_governance_acl_active
        ON governance_acl_grants(
          user_id,business_duty,action,resource_type,resource_id,
          COALESCE(site_code,''),COALESCE(plant_code,''),COALESCE(process_code,''),COALESCE(batch_id,'')
        ) WHERE revoked_at IS NULL;
      CREATE INDEX idx_governance_acl_lookup
        ON governance_acl_grants(user_id,action,resource_type,resource_id,revoked_at);
      CREATE INDEX idx_governance_acl_scope
        ON governance_acl_grants(process_code,batch_id,plant_code,site_code);
      CREATE TRIGGER trg_governance_grant_immutable
        BEFORE UPDATE OF user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_by_user_id,granted_at
        ON governance_acl_grants
        BEGIN SELECT RAISE(ABORT, 'GOV_GRANT_IMMUTABLE'); END;
      CREATE TRIGGER trg_governance_conflicting_model_duties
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
        ) BEGIN SELECT RAISE(ABORT, 'GOV_CONFLICTING_MODEL_DUTIES'); END;
      CREATE TRIGGER trg_governance_revocation_terminal
        BEFORE UPDATE OF revoked_at,revoke_reason ON governance_acl_grants
        WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
          OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason))=0
        BEGIN SELECT RAISE(ABORT, 'GOV_REVOCATION_TERMINAL'); END;
    `);
  }

  addColumn('reconciliation_models', 'contract_version',
    "contract_version INTEGER NOT NULL DEFAULT 1 CHECK(contract_version IN (1,2))");
  addColumn('reconciliation_models', 'balance_kind',
    "balance_kind TEXT NOT NULL DEFAULT 'MATERIAL' CHECK(balance_kind IN ('MATERIAL','ENERGY'))");
  addColumn('reconciliation_models', 'system_boundary', 'system_boundary TEXT');
  addColumn('reconciliation_models', 'definition_v2_json', 'definition_v2_json TEXT');
  addColumn('reconciliation_models', 'applicable_modes_json', 'applicable_modes_json TEXT');
  addColumn('reconciliation_models', 'applicable_cycle_phases_json', 'applicable_cycle_phases_json TEXT');
  addColumn('reconciliation_models', 'valid_from', 'valid_from TEXT');
  addColumn('reconciliation_models', 'valid_until', 'valid_until TEXT');
  addColumn('reconciliation_models', 'definition_sha256', 'definition_sha256 TEXT');
  addColumn('reconciliation_models', 'requested_by', 'requested_by TEXT');
  addColumn('reconciliation_models', 'requested_by_user_id', 'requested_by_user_id INTEGER');
  addColumn('reconciliation_models', 'approved_by_user_id', 'approved_by_user_id INTEGER');
  addColumn('reconciliation_models', 'approval_note', 'approval_note TEXT');
  addColumn('reconciliation_models', 'model_series_id', 'model_series_id TEXT');
  addColumn('reconciliation_models', 'supersedes_model_id', 'supersedes_model_id TEXT');
  db.exec(`UPDATE reconciliation_models SET model_series_id=id
    WHERE model_series_id IS NULL OR length(trim(model_series_id))=0`);

  addColumn('reconciliation_runs', 'classification', `classification TEXT CHECK(classification IS NULL OR classification IN (
    'PASSED','DATA_ISSUE','INSTRUMENT_SUSPECT','PROCESS_IMBALANCE','NOT_OBSERVABLE'))`);
  addColumn('reconciliation_runs', 'diagnostics_json', 'diagnostics_json TEXT');
  addColumn('reconciliation_runs', 'evidence_json', 'evidence_json TEXT');
  addColumn('reconciliation_runs', 'model_version', 'model_version INTEGER');
  addColumn('reconciliation_runs', 'model_definition_sha256', 'model_definition_sha256 TEXT');
  addColumn('reconciliation_runs', 'window_start', 'window_start TEXT');
  addColumn('reconciliation_runs', 'window_end', 'window_end TEXT');
  addColumn('reconciliation_runs', 'operating_mode', 'operating_mode TEXT');
  addColumn('reconciliation_runs', 'cycle_phase', 'cycle_phase TEXT');

  // V6.0 的指数表已预留 N（物质的量）的运行时量纲表示，但旧 DDL 没有 n_exp 列。
  // 只扩既有注册表，不建立平行量纲或单位表。
  addColumn('field_type_dimensions', 'n_exp', 'n_exp REAL NOT NULL DEFAULT 0');
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('molar_flow', 0, 0, -1, 0, 0, 'v73', 1);
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('volume_flow', 0, 3, -1, 0, 0, 'v73', 0);
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('energy', 1, 2, -2, 0, 0, 'v73', 0);
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('power', 1, 2, -3, 0, 0, 'v73', 0);

  const unit = db.prepare(`INSERT OR IGNORE INTO unit_conversions
    (from_unit,to_unit,factor,offset,dimension,pack_id) VALUES (?,?,?,?,?,'v73')`);
  for (const row of [
    ['mol/h', 'mol/h', 1, 0, 'molar_flow'], ['kmol/h', 'mol/h', 1000, 0, 'molar_flow'],
    ['m3/h', 'm3/h', 1, 0, 'volume_flow'], ['nm3/h', 'm3/h', 1, 0, 'volume_flow'],
    ['kg/m3', 'kg/m3', 1, 0, 'density'], ['g/cm3', 'kg/m3', 1000, 0, 'density'],
    ['g/ml', 'kg/m3', 1000, 0, 'density'],
    ['fraction', 'fraction', 1, 0, 'ratio'], ['%', 'fraction', 0.01, 0, 'ratio'],
    ['kj', 'kj', 1, 0, 'energy'], ['mj', 'kj', 1000, 0, 'energy'],
    ['gj', 'kj', 1_000_000, 0, 'energy'], ['kwh', 'kj', 3600, 0, 'energy'],
    ['kw', 'kw', 1, 0, 'power'], ['mw', 'kw', 1000, 0, 'power'],
    ['kj/h', 'kw', 1 / 3600, 0, 'power'],
  ] as Array<[string, string, number, number, string]>) unit.run(...row);

  db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_models_v2
    ON reconciliation_models(process_code,contract_version,status,valid_until)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_models_series
    ON reconciliation_models(model_series_id,version DESC)`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_series_version
    ON reconciliation_models(model_series_id,version) WHERE contract_version=2`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_series_active
    ON reconciliation_models(model_series_id) WHERE contract_version=2 AND status='active'`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_series_draft
    ON reconciliation_models(model_series_id) WHERE contract_version=2 AND status='draft'`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_supersedes
    ON reconciliation_models(supersedes_model_id)
    WHERE contract_version=2 AND supersedes_model_id IS NOT NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_classification
    ON reconciliation_runs(batch_id,classification,created_at)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_active_contract
    BEFORE INSERT ON reconciliation_models
    WHEN NEW.contract_version=2 AND NEW.status='active' AND (
      NEW.approved_by IS NULL OR length(trim(NEW.approved_by))=0 OR NEW.approved_at IS NULL
      OR NEW.requested_by_user_id IS NULL OR NEW.approved_by_user_id IS NULL
      OR NEW.requested_by_user_id=NEW.approved_by_user_id
      OR NEW.system_boundary IS NULL OR length(trim(NEW.system_boundary))=0
      OR NEW.definition_v2_json IS NULL OR NEW.definition_sha256 IS NULL
      OR length(NEW.definition_sha256)<>64 OR NEW.valid_from IS NULL OR NEW.valid_until IS NULL
      OR julianday(NEW.valid_from) IS NULL OR julianday(NEW.valid_until) IS NULL
      OR julianday(NEW.valid_from)>=julianday(NEW.valid_until)
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_APPROVAL_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_update_contract
    BEFORE UPDATE ON reconciliation_models
    WHEN NEW.contract_version=2 AND NEW.status='active' AND (
      NEW.approved_by IS NULL OR length(trim(NEW.approved_by))=0 OR NEW.approved_at IS NULL
      OR NEW.requested_by_user_id IS NULL OR NEW.approved_by_user_id IS NULL
      OR NEW.requested_by_user_id=NEW.approved_by_user_id
      OR NEW.system_boundary IS NULL OR length(trim(NEW.system_boundary))=0
      OR NEW.definition_v2_json IS NULL OR NEW.definition_sha256 IS NULL
      OR length(NEW.definition_sha256)<>64 OR NEW.valid_from IS NULL OR NEW.valid_until IS NULL
      OR julianday(NEW.valid_from) IS NULL OR julianday(NEW.valid_until) IS NULL
      OR julianday(NEW.valid_from)>=julianday(NEW.valid_until)
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_APPROVAL_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_version_monotonic
    BEFORE UPDATE OF definition_sha256,definition_v2_json ON reconciliation_models
    WHEN OLD.contract_version=2 AND NEW.definition_sha256<>OLD.definition_sha256 AND NEW.version<=OLD.version
    BEGIN SELECT RAISE(ABORT, 'BAL_V2_VERSION_NOT_INCREMENTED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_revision_insert
    BEFORE INSERT ON reconciliation_models
    WHEN NEW.contract_version=2 AND (
      NEW.model_series_id IS NULL OR length(trim(NEW.model_series_id))=0
      OR (NEW.supersedes_model_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM reconciliation_models previous
        WHERE previous.id=NEW.supersedes_model_id
          AND previous.contract_version=2
          AND previous.model_series_id=NEW.model_series_id
          AND previous.version<NEW.version
      ))
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_REVISION_CHAIN_INVALID'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_revision_update
    BEFORE UPDATE OF model_series_id,supersedes_model_id ON reconciliation_models
    WHEN OLD.contract_version=2 AND (
      NEW.model_series_id IS NULL OR length(trim(NEW.model_series_id))=0
      OR NEW.model_series_id<>OLD.model_series_id
      OR NEW.supersedes_model_id IS NOT OLD.supersedes_model_id
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_REVISION_CHAIN_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_approved_immutable
    BEFORE UPDATE OF process_code,name,version,input_definition_json,output_definition_json,
      inventory_definition_json,loss_definition_json,tolerance,contract_version,balance_kind,
      system_boundary,definition_v2_json,applicable_modes_json,applicable_cycle_phases_json,
      valid_from,valid_until,definition_sha256,requested_by,requested_by_user_id,
      model_series_id,supersedes_model_id
    ON reconciliation_models
    WHEN OLD.contract_version=2 AND OLD.status IN ('active','inactive')
    BEGIN SELECT RAISE(ABORT, 'BAL_V2_APPROVED_REVISION_IMMUTABLE'); END`);

  for (const [table, required] of [
    ['reconciliation_models', ['contract_version','balance_kind','system_boundary','definition_v2_json','valid_from','valid_until','definition_sha256',
      'requested_by','requested_by_user_id','approved_by_user_id','approval_note','model_series_id','supersedes_model_id']],
    ['reconciliation_runs', ['classification','diagnostics_json','evidence_json','model_version','model_definition_sha256','window_start','window_end','operating_mode','cycle_phase']],
  ] as Array<[string, string[]]>) {
    const actual = columns(table);
    for (const column of required) if (!actual.has(column)) throw new MigrationError(`${context} ${table} 缺列 ${column}`);
  }
}

/** 供 I2 专项验证最小结构、自足迁移与反向重迁。 */
export function migrateV73ForTest(db: Database.Database): void {
  migrateV73ReconciliationV2(db);
}

const V73_RESTORE_GOVERNANCE_V72_SQL = `
  DROP TRIGGER IF EXISTS trg_governance_grant_immutable;
  DROP TRIGGER IF EXISTS trg_governance_conflicting_model_duties;
  DROP TRIGGER IF EXISTS trg_governance_revocation_terminal;
  DROP INDEX IF EXISTS ux_governance_acl_active;
  DROP INDEX IF EXISTS idx_governance_acl_lookup;
  DROP INDEX IF EXISTS idx_governance_acl_scope;
  DROP TABLE IF EXISTS governance_acl_grants_v73;
  ALTER TABLE governance_acl_grants RENAME TO governance_acl_grants_v73;
  CREATE TABLE governance_acl_grants (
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
  );
  INSERT INTO governance_acl_grants
    (id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
     granted_by_user_id,granted_at,revoked_at,revoke_reason)
    SELECT id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
      granted_by_user_id,granted_at,revoked_at,revoke_reason
    FROM governance_acl_grants_v73 WHERE resource_type<>'RECONCILIATION_MODEL';
  DROP TABLE governance_acl_grants_v73;
  CREATE UNIQUE INDEX ux_governance_acl_active
    ON governance_acl_grants(
      user_id,business_duty,action,resource_type,resource_id,
      COALESCE(site_code,''),COALESCE(plant_code,''),COALESCE(process_code,''),COALESCE(batch_id,'')
    ) WHERE revoked_at IS NULL;
  CREATE INDEX idx_governance_acl_lookup
    ON governance_acl_grants(user_id,action,resource_type,resource_id,revoked_at);
  CREATE INDEX idx_governance_acl_scope
    ON governance_acl_grants(process_code,batch_id,plant_code,site_code);
  CREATE TRIGGER trg_governance_grant_immutable
    BEFORE UPDATE OF user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_by_user_id,granted_at
    ON governance_acl_grants
    BEGIN SELECT RAISE(ABORT, 'GOV_GRANT_IMMUTABLE'); END;
  CREATE TRIGGER trg_governance_conflicting_model_duties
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
    ) BEGIN SELECT RAISE(ABORT, 'GOV_CONFLICTING_MODEL_DUTIES'); END;
  CREATE TRIGGER trg_governance_revocation_terminal
    BEFORE UPDATE OF revoked_at,revoke_reason ON governance_acl_grants
    WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason))=0
    BEGIN SELECT RAISE(ABORT, 'GOV_REVOCATION_TERMINAL'); END;
`;

export const V73_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_active_contract;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_update_contract;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_version_monotonic;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_revision_insert;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_revision_update;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_approved_immutable;
  DROP INDEX IF EXISTS idx_reconciliation_models_v2;
  DROP INDEX IF EXISTS idx_reconciliation_models_series;
  DROP INDEX IF EXISTS ux_reconciliation_models_series_version;
  DROP INDEX IF EXISTS ux_reconciliation_models_series_active;
  DROP INDEX IF EXISTS ux_reconciliation_models_series_draft;
  DROP INDEX IF EXISTS ux_reconciliation_models_supersedes;
  DROP INDEX IF EXISTS idx_reconciliation_runs_classification;
  ${V73_RESTORE_GOVERNANCE_V72_SQL}
  DELETE FROM unit_conversions WHERE pack_id='v73';
  DELETE FROM field_type_dimensions WHERE pack_id='v73';
  ALTER TABLE reconciliation_runs DROP COLUMN classification;
  ALTER TABLE reconciliation_runs DROP COLUMN diagnostics_json;
  ALTER TABLE reconciliation_runs DROP COLUMN evidence_json;
  ALTER TABLE reconciliation_runs DROP COLUMN model_version;
  ALTER TABLE reconciliation_runs DROP COLUMN model_definition_sha256;
  ALTER TABLE reconciliation_runs DROP COLUMN window_start;
  ALTER TABLE reconciliation_runs DROP COLUMN window_end;
  ALTER TABLE reconciliation_runs DROP COLUMN operating_mode;
  ALTER TABLE reconciliation_runs DROP COLUMN cycle_phase;
  ALTER TABLE reconciliation_models DROP COLUMN contract_version;
  ALTER TABLE reconciliation_models DROP COLUMN balance_kind;
  ALTER TABLE reconciliation_models DROP COLUMN system_boundary;
  ALTER TABLE reconciliation_models DROP COLUMN definition_v2_json;
  ALTER TABLE reconciliation_models DROP COLUMN applicable_modes_json;
  ALTER TABLE reconciliation_models DROP COLUMN applicable_cycle_phases_json;
  ALTER TABLE reconciliation_models DROP COLUMN valid_from;
  ALTER TABLE reconciliation_models DROP COLUMN valid_until;
  ALTER TABLE reconciliation_models DROP COLUMN definition_sha256;
  ALTER TABLE reconciliation_models DROP COLUMN requested_by;
  ALTER TABLE reconciliation_models DROP COLUMN requested_by_user_id;
  ALTER TABLE reconciliation_models DROP COLUMN approved_by_user_id;
  ALTER TABLE reconciliation_models DROP COLUMN approval_note;
  ALTER TABLE reconciliation_models DROP COLUMN supersedes_model_id;
  ALTER TABLE reconciliation_models DROP COLUMN model_series_id;
  ALTER TABLE field_type_dimensions DROP COLUMN n_exp;
`;

export const migration: VersionedMigration = {
  version: 73,
  label: 'V6.2 I2：正式物料/能量衡算 v2 契约、运行分类与版本证据',
  statements: [],
  run: migrateV73ReconciliationV2,
};
