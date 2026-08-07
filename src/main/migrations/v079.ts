/**
 * 迁移 v79：V6.2 I7：经济分层、结构化动作包与反馈证据
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/**
 * v79 · V6.2 I7 经济分层、结构化动作包与反馈证据。
 *
 * I7 扩展既有建议、反馈和经济运行事实，不建立第二套建议/经济真相表。
 * JSON 字段保留动作轨迹与批次/工况快照，哈希用于重放与训练准入反查。
 */
function migrateV79RecommendationAction(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!tableExists(table)) throw new MigrationError(`[v79] 前置表 ${table} 缺失`);
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name),
    );
    if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  addColumn('recommendations', 'action_package_json', 'action_package_json TEXT');
  addColumn('recommendations', 'action_package_sha256', 'action_package_sha256 TEXT');

  addColumn('execution_feedbacks', 'execution_trajectory_json', 'execution_trajectory_json TEXT');
  addColumn('execution_feedbacks', 'executed_at', 'executed_at TEXT');
  addColumn('execution_feedbacks', 'observation_started_at', 'observation_started_at TEXT');
  addColumn('execution_feedbacks', 'observation_ended_at', 'observation_ended_at TEXT');
  addColumn('execution_feedbacks', 'observation_window_json', 'observation_window_json TEXT');
  addColumn('execution_feedbacks', 'production_batch_id', 'production_batch_id TEXT');
  addColumn('execution_feedbacks', 'operating_snapshot_json', 'operating_snapshot_json TEXT');
  addColumn('execution_feedbacks', 'actual_quality_json', 'actual_quality_json TEXT');
  addColumn('execution_feedbacks', 'actual_energy_json', 'actual_energy_json TEXT');
  addColumn('execution_feedbacks', 'actual_revenue', 'actual_revenue REAL');
  addColumn('execution_feedbacks', 'abort_reason', 'abort_reason TEXT');
  addColumn('execution_feedbacks', 'feedback_evidence_status', 'feedback_evidence_status TEXT');
  addColumn('execution_feedbacks', 'feedback_evidence_sha256', 'feedback_evidence_sha256 TEXT');

  addColumn('economic_calculation_runs', 'economic_result_layer', "economic_result_layer TEXT NOT NULL DEFAULT 'OPPORTUNITY_ESTIMATE'");
  addColumn('economic_calculation_runs', 'economic_result_json', "economic_result_json TEXT NOT NULL DEFAULT '{}' ");
  addColumn('economic_calculation_runs', 'economic_result_sha256', 'economic_result_sha256 TEXT');
  addColumn('economic_calculation_runs', 'source_run_id', 'source_run_id TEXT');
  addColumn('economic_calculation_runs', 'confirmed_by', 'confirmed_by TEXT');
  addColumn('economic_calculation_runs', 'confirmed_at', 'confirmed_at TEXT');

  // v52/v60 时代的 ACTUAL 运行没有 I7 分层列；按既有 calculation_type 回填，
  // 不把历史 ACTUAL 误归到估计层。后续新写入由 service 显式绑定层级。
  db.exec(`UPDATE economic_calculation_runs
    SET economic_result_layer = CASE
      WHEN calculation_type='ACTUAL' THEN 'PRODUCTION_ACTUAL'
      ELSE 'OPPORTUNITY_ESTIMATE'
    END
    WHERE economic_result_layer='OPPORTUNITY_ESTIMATE'`);

  db.exec(`CREATE INDEX IF NOT EXISTS idx_recommendations_action_package
    ON recommendations(action_package_sha256)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_feedback_evidence_status
    ON execution_feedbacks(feedback_evidence_status, feedback_time)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_economic_result_layer
    ON economic_calculation_runs(task_id, economic_result_layer, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_economic_source_run
    ON economic_calculation_runs(source_run_id)`);

  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_i7_economic_layer_insert_contract
    BEFORE INSERT ON economic_calculation_runs
    WHEN NEW.economic_result_layer NOT IN ('OPPORTUNITY_ESTIMATE','PRODUCTION_ACTUAL','FINANCE_CONFIRMED')
      OR (NEW.economic_result_layer='FINANCE_CONFIRMED'
        AND (trim(COALESCE(NEW.confirmed_by,''))=''
          OR trim(COALESCE(NEW.confirmed_at,''))=''
          OR length(COALESCE(NEW.economic_result_sha256,''))<>64))
    BEGIN SELECT RAISE(ABORT, 'I7_ECONOMIC_RESULT_LAYER_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_i7_economic_layer_legacy_actual
    AFTER INSERT ON economic_calculation_runs
    WHEN NEW.calculation_type='ACTUAL' AND NEW.economic_result_layer='OPPORTUNITY_ESTIMATE'
    BEGIN
      UPDATE economic_calculation_runs
         SET economic_result_layer='PRODUCTION_ACTUAL'
       WHERE id=NEW.id;
    END`);

  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM economic_calculation_runs
    WHERE economic_result_layer NOT IN ('OPPORTUNITY_ESTIMATE','PRODUCTION_ACTUAL','FINANCE_CONFIRMED')
       OR trim(COALESCE(economic_result_json,''))=''`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError('[v79] 存在非法经济分层或空经济结果正文');
  for (const table of ['recommendations', 'execution_feedbacks', 'economic_calculation_runs']) {
    if (!tableExists(table)) throw new MigrationError(`[v79] ${table} 未建立`);
  }
}

/** 供 I7 专项验证 fresh / reverse / re-forward。 */
export function migrateV79ForTest(db: Database.Database): void {
  migrateV79RecommendationAction(db);
}

export const V79_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_i7_economic_layer_legacy_actual;
  DROP TRIGGER IF EXISTS trg_i7_economic_layer_insert_contract;
  DROP INDEX IF EXISTS idx_economic_source_run;
  DROP INDEX IF EXISTS idx_economic_result_layer;
  DROP INDEX IF EXISTS idx_feedback_evidence_status;
  DROP INDEX IF EXISTS idx_recommendations_action_package;
  ALTER TABLE economic_calculation_runs DROP COLUMN confirmed_at;
  ALTER TABLE economic_calculation_runs DROP COLUMN confirmed_by;
  ALTER TABLE economic_calculation_runs DROP COLUMN source_run_id;
  ALTER TABLE economic_calculation_runs DROP COLUMN economic_result_sha256;
  ALTER TABLE economic_calculation_runs DROP COLUMN economic_result_json;
  ALTER TABLE economic_calculation_runs DROP COLUMN economic_result_layer;
  ALTER TABLE execution_feedbacks DROP COLUMN feedback_evidence_sha256;
  ALTER TABLE execution_feedbacks DROP COLUMN feedback_evidence_status;
  ALTER TABLE execution_feedbacks DROP COLUMN abort_reason;
  ALTER TABLE execution_feedbacks DROP COLUMN actual_revenue;
  ALTER TABLE execution_feedbacks DROP COLUMN actual_energy_json;
  ALTER TABLE execution_feedbacks DROP COLUMN actual_quality_json;
  ALTER TABLE execution_feedbacks DROP COLUMN operating_snapshot_json;
  ALTER TABLE execution_feedbacks DROP COLUMN production_batch_id;
  ALTER TABLE execution_feedbacks DROP COLUMN observation_window_json;
  ALTER TABLE execution_feedbacks DROP COLUMN observation_ended_at;
  ALTER TABLE execution_feedbacks DROP COLUMN observation_started_at;
  ALTER TABLE execution_feedbacks DROP COLUMN executed_at;
  ALTER TABLE execution_feedbacks DROP COLUMN execution_trajectory_json;
  ALTER TABLE recommendations DROP COLUMN action_package_sha256;
  ALTER TABLE recommendations DROP COLUMN action_package_json;
`;

export const migration: VersionedMigration = {
  version: 79,
  label: 'V6.2 I7：经济分层、结构化动作包与反馈证据',
  statements: [],
  run: migrateV79RecommendationAction,
};
