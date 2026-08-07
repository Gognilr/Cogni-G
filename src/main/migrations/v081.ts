/**
 * 迁移 v81：V6.2 H6：Champion/Challenger 资格决策账
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/**
 * v81 · V6.2 H6 Champion/Challenger 资格决策账。
 *
 * `model_qualifications` 和 `model_validation_runs` 保持既有职责；本表只追加保存
 * H6 的服务端判定、预注册门槛、同快照影子证据和拒绝原因。决策账不可更新/删除，
 * 部署动作仍写入既有 `model_deployment_history`，避免建立第二套发布状态机。
 */
function migrateV81ChampionDecisions(db: Database.Database): void {
  const context = '[v81]';
  db.exec(`CREATE TABLE IF NOT EXISTS model_champion_decisions (
    id TEXT PRIMARY KEY,
    process_code TEXT NOT NULL,
    candidate_model_registry_id INTEGER NOT NULL,
    champion_model_registry_id INTEGER,
    decision TEXT NOT NULL CHECK(decision IN ('PROMOTE_ELIGIBLE','HOLD','BLOCKED','ROLLBACK_REQUIRED')),
    criteria_json TEXT NOT NULL CHECK(json_valid(criteria_json) AND json_type(criteria_json)='object'),
    gate_results_json TEXT NOT NULL CHECK(json_valid(gate_results_json) AND json_type(gate_results_json)='object'),
    evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json) AND json_type(evidence_json)='object'),
    reason_codes_json TEXT NOT NULL CHECK(json_valid(reason_codes_json) AND json_type(reason_codes_json)='array'),
    assessment_sha256 TEXT NOT NULL CHECK(length(assessment_sha256)=64),
    evaluated_by_user_id INTEGER,
    evaluated_by_name TEXT,
    evaluated_at TEXT NOT NULL,
    FOREIGN KEY(candidate_model_registry_id) REFERENCES ml_model_registry(id),
    FOREIGN KEY(champion_model_registry_id) REFERENCES ml_model_registry(id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_model_champion_decisions_scope ON model_champion_decisions(process_code,evaluated_at,decision)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_champion_decisions_immutable_update
    BEFORE UPDATE ON model_champion_decisions
    BEGIN SELECT RAISE(ABORT, 'H6_CHAMPION_DECISION_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_champion_decisions_immutable_delete
    BEFORE DELETE ON model_champion_decisions
    BEGIN SELECT RAISE(ABORT, 'H6_CHAMPION_DECISION_IMMUTABLE'); END`);
  const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='model_champion_decisions'").get() as { ok?: number } | undefined;
  if (!table?.ok) throw new MigrationError(`${context} model_champion_decisions 未建立`);
  for (const trigger of ['trg_model_champion_decisions_immutable_update', 'trg_model_champion_decisions_immutable_delete']) {
    const row = db.prepare('SELECT 1 AS ok FROM sqlite_master WHERE type=\'trigger\' AND name=?').get(trigger) as { ok?: number } | undefined;
    if (!row?.ok) throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
  }
}

/** 供 H6 专项验证 fresh / replay。 */
export function migrateV81ForTest(db: Database.Database): void {
  migrateV81ChampionDecisions(db);
}

export const V81_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_model_champion_decisions_immutable_update;
  DROP TRIGGER IF EXISTS trg_model_champion_decisions_immutable_delete;
  DROP INDEX IF EXISTS idx_model_champion_decisions_scope;
  DROP TABLE IF EXISTS model_champion_decisions;
`;

export const migration: VersionedMigration = {
  version: 81,
  label: 'V6.2 H6：Champion/Challenger 资格决策账',
  statements: [],
  run: migrateV81ChampionDecisions,
};
