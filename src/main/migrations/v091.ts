/**
 * V6.5 S6/S8/S11 基础结构：合成演示包隔离、ML readiness 配置/OOD 证据、经济价格时态。
 *
 * 这是一项从 v90 递增的正式迁移。存量行不回填为合成数据：没有明确来源的行保留
 * data_origin=LEGACY_EXISTING，pack_id 保持 NULL；V6.5 生成器只写自己的演示标记。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const MARKED_TABLES = [
  'historian_import_batches', 'historian_samples', 'steady_state_windows',
  'production_batches', 'material_lots', 'batch_material_links', 'batch_process_windows',
  'data_lineage_records', 'analysis_tasks', 'recommendations', 'execution_feedbacks',
  'prediction_observations', 'production_evidence_snapshots',
  'economic_calculation_runs', 'econ_calc_snapshots',
  'label_pairings', 'operation_cycles', 'cycle_features', 'quality_lag_configs', 'historian_tag_mappings',
  'expert_experiences', 'task_field_mappings', 'causal_edges', 'feature_lineage', 'cp_cluster_labels',
  'pred_bias_state', 'ml_prediction_results', 'ml_training_snapshots', 'ml_pool_samples',
  'ml_lineage_consumptions', 'distillation_corpus',
  'ml_readiness_configuration',
  'econ_items', 'econ_field_links', 'econ_price_books', 'econ_prices', 'field_dictionary',
  'task_raw_materials', 'task_raw_material_metric_values', 'task_product_result_values',
] as const;

function tableExists(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function columns(db: Database.Database, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name));
}

function addColumn(db: Database.Database, table: string, column: string, ddl: string): void {
  if (!tableExists(db, table)) return;
  if (!columns(db, table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

function migrateMarkedTables(db: Database.Database): void {
  for (const table of MARKED_TABLES) {
    addColumn(db, table, 'pack_id', 'pack_id TEXT');
    addColumn(db, table, 'data_origin', "data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING'");
  }
  // 外部 ML 资产和训练台账本身也需要可识别的合成来源，便于 S12 备份/恢复审计。
  for (const table of ['model_training_candidates', 'model_training_runs', 'ml_model_registry', 'model_validation_runs', 'model_qualifications']) {
    addColumn(db, table, 'pack_id', 'pack_id TEXT');
    addColumn(db, table, 'data_origin', "data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING'");
  }
}

function migrateEconPrices(db: Database.Database): void {
  if (!tableExists(db, 'econ_prices')) return;
  const current = columns(db, 'econ_prices');
  const hasTemporalPrimaryKey = current.has('effective_at') && current.has('data_origin');
  if (!hasTemporalPrimaryKey) {
    // 与 v85 同一处坑：`ALTER TABLE … RENAME` 在现代 SQLite 下会重解析整个 schema，
    // 老库升级链里任何一处既有的损坏触发器/视图都会在这里炸出与本迁移无关的报错
    // （M4 的 v1 fixture 里 trg_production_evidence_v2_insert_contract 就引用了该库
    // 不存在的列）。legacy_alter_table 让 RENAME 只改表名、不重解析引用，正是 SQLite
    // 官方 12 步建表重建法要求的做法。用完立刻关回去，不留全局副作用。
    db.pragma('legacy_alter_table = ON');
    try {
      db.exec('ALTER TABLE econ_prices RENAME TO _v91_econ_prices_old');
    } finally {
      db.pragma('legacy_alter_table = OFF');
    }
    db.exec(`CREATE TABLE econ_prices (
      book_id INTEGER NOT NULL,
      item_code TEXT NOT NULL,
      unit_price REAL NOT NULL,
      unit TEXT,
      effective_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00Z',
      pack_id TEXT,
      data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING',
      PRIMARY KEY (book_id, item_code, effective_at)
    )`);
    const oldColumns = columns(db, '_v91_econ_prices_old');
    const packExpr = oldColumns.has('pack_id') ? 'p.pack_id' : 'NULL';
    const originExpr = oldColumns.has('data_origin') ? "COALESCE(p.data_origin,'LEGACY_EXISTING')" : "'LEGACY_EXISTING'";
    db.exec(`INSERT INTO econ_prices (book_id,item_code,unit_price,unit,effective_at,pack_id,data_origin)
      SELECT p.book_id,p.item_code,p.unit_price,p.unit,
             COALESCE(b.effective_from,'1970-01-01T00:00:00Z'),${packExpr},${originExpr}
        FROM _v91_econ_prices_old p
        LEFT JOIN econ_price_books b ON b.id=p.book_id`);
    db.exec('DROP TABLE _v91_econ_prices_old');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_econ_prices_effective ON econ_prices(book_id,item_code,effective_at DESC)');
}

function createReadinessConfiguration(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ml_readiness_configuration (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    process_code TEXT NOT NULL,
    model_registry_id INTEGER NOT NULL,
    model_schema_version TEXT NOT NULL,
    capability TEXT NOT NULL,
    config_version TEXT NOT NULL,
    thresholds_json TEXT NOT NULL,
    source_action TEXT NOT NULL,
    created_by_user_id INTEGER,
    created_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    pack_id TEXT,
    data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING',
    UNIQUE(process_code,model_registry_id,model_schema_version,capability,config_version)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_ml_readiness_configuration_lookup
    ON ml_readiness_configuration(process_code,model_registry_id,model_schema_version,capability,active,created_at DESC)`);
}

function assertV91(db: Database.Database): void {
  if (tableExists(db, 'econ_prices')) {
    const econCols = columns(db, 'econ_prices');
    for (const required of ['effective_at', 'pack_id', 'data_origin']) {
      if (!econCols.has(required)) throw new MigrationError(`[v91] econ_prices.${required} 未落地`);
    }
  }
  if (tableExists(db, 'ml_readiness_configuration') && !columns(db, 'ml_readiness_configuration').has('thresholds_json')) {
    throw new MigrationError('[v91] ml_readiness_configuration.thresholds_json 未落地');
  }
}

/**
 * 仅供迁移可靠性夹具使用：把当前 v91 产物摘回 v90 形状，再验证 v91 可重建。
 * 不作为生产降级路径；生产库只允许向前迁移。
 */
export const V91_REVERSE_SQL = `
  DROP TABLE IF EXISTS ml_readiness_configuration;
  DROP INDEX IF EXISTS idx_econ_prices_effective;
  CREATE TABLE _v91_reverse_econ_prices (
    book_id INTEGER NOT NULL,
    item_code TEXT NOT NULL,
    unit_price REAL NOT NULL,
    unit TEXT,
    PRIMARY KEY (book_id, item_code)
  );
  INSERT OR REPLACE INTO _v91_reverse_econ_prices (book_id,item_code,unit_price,unit)
    SELECT book_id,item_code,unit_price,unit FROM econ_prices ORDER BY effective_at ASC;
  DROP TABLE econ_prices;
  PRAGMA legacy_alter_table = ON;
  ALTER TABLE _v91_reverse_econ_prices RENAME TO econ_prices;
  PRAGMA legacy_alter_table = OFF;

  ALTER TABLE historian_import_batches DROP COLUMN data_origin;
  ALTER TABLE historian_samples DROP COLUMN data_origin;
  ALTER TABLE steady_state_windows DROP COLUMN data_origin;
  ALTER TABLE production_batches DROP COLUMN data_origin;
  ALTER TABLE material_lots DROP COLUMN data_origin;
  ALTER TABLE batch_material_links DROP COLUMN data_origin;
  ALTER TABLE batch_process_windows DROP COLUMN data_origin;
  ALTER TABLE data_lineage_records DROP COLUMN data_origin;
  ALTER TABLE analysis_tasks DROP COLUMN data_origin;
  ALTER TABLE recommendations DROP COLUMN data_origin;
  ALTER TABLE execution_feedbacks DROP COLUMN data_origin;
  ALTER TABLE prediction_observations DROP COLUMN data_origin;
  ALTER TABLE production_evidence_snapshots DROP COLUMN data_origin;
  ALTER TABLE economic_calculation_runs DROP COLUMN data_origin;
  ALTER TABLE econ_calc_snapshots DROP COLUMN data_origin;
  ALTER TABLE label_pairings DROP COLUMN data_origin;
  ALTER TABLE operation_cycles DROP COLUMN data_origin;
  ALTER TABLE cycle_features DROP COLUMN data_origin;
  ALTER TABLE quality_lag_configs DROP COLUMN data_origin;
  ALTER TABLE historian_tag_mappings DROP COLUMN data_origin;
  ALTER TABLE expert_experiences DROP COLUMN data_origin;
  ALTER TABLE task_field_mappings DROP COLUMN data_origin;
  ALTER TABLE causal_edges DROP COLUMN data_origin;
  ALTER TABLE feature_lineage DROP COLUMN data_origin;
  ALTER TABLE cp_cluster_labels DROP COLUMN data_origin;
  ALTER TABLE pred_bias_state DROP COLUMN data_origin;
  ALTER TABLE ml_prediction_results DROP COLUMN data_origin;
  ALTER TABLE ml_training_snapshots DROP COLUMN data_origin;
  ALTER TABLE ml_pool_samples DROP COLUMN data_origin;
  ALTER TABLE ml_lineage_consumptions DROP COLUMN data_origin;
  ALTER TABLE distillation_corpus DROP COLUMN data_origin;
  ALTER TABLE econ_items DROP COLUMN data_origin;
  ALTER TABLE econ_field_links DROP COLUMN data_origin;
  ALTER TABLE econ_price_books DROP COLUMN data_origin;
  ALTER TABLE field_dictionary DROP COLUMN data_origin;
  ALTER TABLE task_raw_materials DROP COLUMN data_origin;
  ALTER TABLE task_raw_material_metric_values DROP COLUMN data_origin;
  ALTER TABLE task_product_result_values DROP COLUMN data_origin;

  ALTER TABLE historian_import_batches DROP COLUMN pack_id;
  ALTER TABLE historian_samples DROP COLUMN pack_id;
  ALTER TABLE steady_state_windows DROP COLUMN pack_id;
  ALTER TABLE production_batches DROP COLUMN pack_id;
  ALTER TABLE material_lots DROP COLUMN pack_id;
  ALTER TABLE batch_material_links DROP COLUMN pack_id;
  ALTER TABLE batch_process_windows DROP COLUMN pack_id;
  ALTER TABLE data_lineage_records DROP COLUMN pack_id;
  ALTER TABLE analysis_tasks DROP COLUMN pack_id;
  ALTER TABLE recommendations DROP COLUMN pack_id;
  ALTER TABLE execution_feedbacks DROP COLUMN pack_id;
  ALTER TABLE prediction_observations DROP COLUMN pack_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN pack_id;
  ALTER TABLE economic_calculation_runs DROP COLUMN pack_id;
  ALTER TABLE econ_calc_snapshots DROP COLUMN pack_id;
  ALTER TABLE label_pairings DROP COLUMN pack_id;
  ALTER TABLE operation_cycles DROP COLUMN pack_id;
  ALTER TABLE cycle_features DROP COLUMN pack_id;
  ALTER TABLE quality_lag_configs DROP COLUMN pack_id;
  ALTER TABLE historian_tag_mappings DROP COLUMN pack_id;
  ALTER TABLE expert_experiences DROP COLUMN pack_id;
  ALTER TABLE task_field_mappings DROP COLUMN pack_id;
  ALTER TABLE causal_edges DROP COLUMN pack_id;
  ALTER TABLE feature_lineage DROP COLUMN pack_id;
  ALTER TABLE cp_cluster_labels DROP COLUMN pack_id;
  ALTER TABLE pred_bias_state DROP COLUMN pack_id;
  ALTER TABLE ml_prediction_results DROP COLUMN pack_id;
  ALTER TABLE ml_training_snapshots DROP COLUMN pack_id;
  ALTER TABLE ml_pool_samples DROP COLUMN pack_id;
  ALTER TABLE ml_lineage_consumptions DROP COLUMN pack_id;
  ALTER TABLE distillation_corpus DROP COLUMN pack_id;
  ALTER TABLE econ_price_books DROP COLUMN pack_id;
  ALTER TABLE task_raw_materials DROP COLUMN pack_id;
  ALTER TABLE task_raw_material_metric_values DROP COLUMN pack_id;
  ALTER TABLE task_product_result_values DROP COLUMN pack_id;
  ALTER TABLE model_training_candidates DROP COLUMN data_origin;
  ALTER TABLE model_training_runs DROP COLUMN data_origin;
  ALTER TABLE ml_model_registry DROP COLUMN data_origin;
  ALTER TABLE model_validation_runs DROP COLUMN data_origin;
  ALTER TABLE model_qualifications DROP COLUMN data_origin;
  ALTER TABLE model_training_candidates DROP COLUMN pack_id;
  ALTER TABLE model_training_runs DROP COLUMN pack_id;
  ALTER TABLE ml_model_registry DROP COLUMN pack_id;
  ALTER TABLE model_validation_runs DROP COLUMN pack_id;
  ALTER TABLE model_qualifications DROP COLUMN pack_id;
`;

export const migration: VersionedMigration = {
  version: 91,
  label: 'V6.5 S6/S8/S11：演示来源隔离、ML readiness 配置与经济价格时态版本',
  statements: [],
  run: (db) => {
    db.transaction(() => {
      migrateMarkedTables(db);
      migrateEconPrices(db);
      createReadinessConfiguration(db);
      assertV91(db);
    })();
  },
};
