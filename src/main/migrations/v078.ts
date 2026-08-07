/**
 * 迁移 v78：V6.2 I6：事件—周期—设备健康证据闭环
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireIndex } from './helpers';

/**
 * v78 · V6.2 I6 事件—周期—设备健康证据闭环。
 *
 * 事件字段采用追加列保持旧事件可读；设备健康使用追加式证据表，
 * 不把“运行天数”升级成伪健康结论。健康证据修正只能追加新行。
 */
function migrateV78EquipmentHealth(db: Database.Database): void {
  // 最小 v1 fixture / 极早期存量库可能尚未承载 P0-A3/A4 的两张表；
  // 先幂等补齐旧事实骨架，再追加 I6 字段，不能把“缺表”误报成迁移失败。
  db.exec(`CREATE TABLE IF NOT EXISTS operation_cycles (
    cycle_id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    cycle_type TEXT NOT NULL DEFAULT 'campaign',
    cycle_no INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    notes TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS process_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    started_at TEXT NOT NULL,
    ended_at TEXT,
    affected_node_ids_json TEXT,
    description TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    legacy_id INTEGER UNIQUE
  )`);
  const addColumn = (table: string, column: string, ddl: string): void => {
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
    );
    if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  addColumn('process_events', 'process_code', 'process_code TEXT');
  addColumn('process_events', 'production_batch_id', 'production_batch_id TEXT');
  addColumn('process_events', 'confirmation_status', "confirmation_status TEXT NOT NULL DEFAULT 'UNCONFIRMED'");
  addColumn('process_events', 'trigger_variable', 'trigger_variable TEXT');
  addColumn('process_events', 'human_action', 'human_action TEXT');
  addColumn('process_events', 'recovery_action', 'recovery_action TEXT');
  addColumn('process_events', 'root_cause_status', "root_cause_status TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addColumn('process_events', 'impact_scope_json', "impact_scope_json TEXT NOT NULL DEFAULT '{}' ");
  addColumn('process_events', 'feedback_ids_json', "feedback_ids_json TEXT NOT NULL DEFAULT '[]'");

  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_process_time
    ON process_events(process_code, started_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_batch_time
    ON process_events(production_batch_id, started_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_confirmation
    ON process_events(confirmation_status, root_cause_status)`);

  db.exec(`CREATE TABLE IF NOT EXISTS equipment_health_evidence (
    evidence_id              TEXT PRIMARY KEY,
    node_id                  TEXT NOT NULL,
    cycle_id                 INTEGER,
    process_code             TEXT,
    observed_at              TEXT NOT NULL,
    cumulative_throughput   REAL,
    throughput_unit          TEXT,
    severe_exposure_json     TEXT NOT NULL DEFAULT '{}',
    startup_count            INTEGER NOT NULL DEFAULT 0,
    switch_count             INTEGER NOT NULL DEFAULT 0,
    regeneration_count       INTEGER NOT NULL DEFAULT 0,
    maintenance_quality      TEXT NOT NULL DEFAULT 'UNKNOWN',
    performance_decay_json   TEXT NOT NULL DEFAULT '{}',
    uncertainty_json         TEXT NOT NULL DEFAULT '{}',
    source                    TEXT NOT NULL,
    source_record_id         TEXT,
    created_by               TEXT,
    evidence_sha256          TEXT NOT NULL,
    created_at                TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (node_id) REFERENCES cp_graph_nodes(node_id),
    FOREIGN KEY (cycle_id) REFERENCES operation_cycles(cycle_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_health_evidence_node_time
    ON equipment_health_evidence(node_id, observed_at, evidence_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_health_evidence_cycle_time
    ON equipment_health_evidence(cycle_id, observed_at, evidence_id)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_health_evidence_immutable_update
    BEFORE UPDATE ON equipment_health_evidence
    BEGIN SELECT RAISE(ABORT, 'I6_HEALTH_EVIDENCE_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_health_evidence_immutable_delete
    BEFORE DELETE ON equipment_health_evidence
    BEGIN SELECT RAISE(ABORT, 'I6_HEALTH_EVIDENCE_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_health_evidence_contract
    BEFORE INSERT ON equipment_health_evidence
    WHEN trim(NEW.evidence_id)='' OR trim(NEW.node_id)=''
      OR trim(NEW.observed_at)='' OR trim(NEW.source)=''
      OR length(NEW.evidence_sha256)<>64
      OR NEW.startup_count < 0 OR NEW.switch_count < 0 OR NEW.regeneration_count < 0
      OR NEW.maintenance_quality NOT IN ('UNKNOWN','ACCEPTED','DEGRADED','FAILED')
    BEGIN SELECT RAISE(ABORT, 'I6_HEALTH_EVIDENCE_CONTRACT_REQUIRED'); END`);

  verifyV78EquipmentHealth(db);
}

function verifyV78EquipmentHealth(db: Database.Database): void {
  const context = '[v78]';
  const eventColumns = new Set(
    (db.prepare('PRAGMA table_info(process_events)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of [
    'process_code', 'production_batch_id', 'confirmation_status', 'trigger_variable',
    'human_action', 'recovery_action', 'root_cause_status', 'impact_scope_json', 'feedback_ids_json',
  ]) {
    if (!eventColumns.has(column)) throw new MigrationError(`${context} process_events 缺列 ${column}`);
  }
  const healthColumns = new Set(
    (db.prepare('PRAGMA table_info(equipment_health_evidence)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of [
    'evidence_id', 'node_id', 'cycle_id', 'process_code', 'observed_at', 'cumulative_throughput',
    'throughput_unit', 'severe_exposure_json', 'startup_count', 'switch_count', 'regeneration_count',
    'maintenance_quality', 'performance_decay_json', 'uncertainty_json', 'source', 'source_record_id',
    'created_by', 'evidence_sha256', 'created_at',
  ]) {
    if (!healthColumns.has(column)) throw new MigrationError(`${context} equipment_health_evidence 缺列 ${column}`);
  }
  for (const index of ['idx_events_process_time', 'idx_events_batch_time', 'idx_events_confirmation',
    'idx_health_evidence_node_time', 'idx_health_evidence_cycle_time']) {
    const table = index.startsWith('idx_health_') ? 'equipment_health_evidence' : 'process_events';
    requireIndex(db, context, table, index);
  }
  for (const trigger of ['trg_health_evidence_immutable_update', 'trg_health_evidence_immutable_delete', 'trg_health_evidence_contract']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
    }
  }
  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM equipment_health_evidence
    WHERE trim(evidence_id)='' OR trim(node_id)='' OR trim(observed_at)='' OR trim(source)=''
       OR length(evidence_sha256)<>64 OR startup_count < 0 OR switch_count < 0 OR regeneration_count < 0
       OR maintenance_quality NOT IN ('UNKNOWN','ACCEPTED','DEGRADED','FAILED')`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError(`${context} 存在非法设备健康证据`);
}

/** 供 I6 专项验证 fresh / reverse / re-forward。 */
export function migrateV78ForTest(db: Database.Database): void {
  migrateV78EquipmentHealth(db);
}

export const V78_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_health_evidence_contract;
  DROP TRIGGER IF EXISTS trg_health_evidence_immutable_update;
  DROP TRIGGER IF EXISTS trg_health_evidence_immutable_delete;
  DROP INDEX IF EXISTS idx_health_evidence_cycle_time;
  DROP INDEX IF EXISTS idx_health_evidence_node_time;
  DROP TABLE IF EXISTS equipment_health_evidence;
  DROP INDEX IF EXISTS idx_events_confirmation;
  DROP INDEX IF EXISTS idx_events_batch_time;
  DROP INDEX IF EXISTS idx_events_process_time;
  ALTER TABLE process_events DROP COLUMN feedback_ids_json;
  ALTER TABLE process_events DROP COLUMN impact_scope_json;
  ALTER TABLE process_events DROP COLUMN root_cause_status;
  ALTER TABLE process_events DROP COLUMN recovery_action;
  ALTER TABLE process_events DROP COLUMN human_action;
  ALTER TABLE process_events DROP COLUMN trigger_variable;
  ALTER TABLE process_events DROP COLUMN confirmation_status;
  ALTER TABLE process_events DROP COLUMN production_batch_id;
  ALTER TABLE process_events DROP COLUMN process_code;
`;

export const migration: VersionedMigration = {
  version: 78,
  label: 'V6.2 I6：事件—周期—设备健康证据闭环',
  statements: [],
  run: migrateV78EquipmentHealth,
};
