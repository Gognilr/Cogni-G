/**
 * 迁移 v83：V6.3 O-4：决策流水线运行台账迁出可归档审计表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns } from './helpers';

/**
 * v83 · V6.3 O-4 决策流水线运行台账。
 *
 * 修复的事实缺陷：`DecisionPipelineOrchestrator` 的运行状态、幂等台账与 step receipt
 * 此前唯一存放在主库 `audit_logs`，而 `archive-maintenance-service.archiveOldAuditLogs()`
 * 会把 90 天前的审计行整段搬进 archive.db 并从主库删除。归档一旦发生，同一 manifest +
 * 幂等键会被判为全新请求，`SUPERSEDE_REQUIRED` 保护与历史 run 读取一并失效——不是"看不到
 * 历史"，是保护真的没了。
 *
 * 处理方式：把流水线状态迁到这张**不参与归档**的追加式台账，`audit_logs` 那一份保持不变
 * （审计链完整性与冷热分离都不受影响），编排器改为只读本表。审计行仍可按 90 天归档，
 * 流水线状态不再随之消失。
 */
function migrateV83PipelineRunEvents(db: Database.Database): void {
  const context = '[v83]';
  db.exec(`CREATE TABLE IF NOT EXISTS decision_pipeline_run_events (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id         TEXT NOT NULL,
    manifest_id    INTEGER NOT NULL,
    action_code    TEXT NOT NULL CHECK(action_code IN (
                     'DECISION_PIPELINE_STARTED','DECISION_PIPELINE_STEP_RECORDED',
                     'DECISION_PIPELINE_COMPLETED','DECISION_PIPELINE_FAILED',
                     'DECISION_PIPELINE_CANCELLED','DECISION_PIPELINE_SUPERSEDED')),
    detail_json    TEXT NOT NULL CHECK(json_valid(detail_json) AND json_type(detail_json)='object'),
    operator_name  TEXT NOT NULL,
    created_at     TEXT NOT NULL
  )`);
  const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='decision_pipeline_run_events'").get() as { ok?: number } | undefined;
  if (!table?.ok) throw new MigrationError(`${context} decision_pipeline_run_events 未建立`);
  requireExactColumns(db, context, 'decision_pipeline_run_events', [
    'id', 'run_id', 'manifest_id', 'action_code', 'detail_json', 'operator_name', 'created_at',
  ]);
  db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_events_run ON decision_pipeline_run_events(run_id, id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_pipeline_run_events_manifest ON decision_pipeline_run_events(manifest_id, action_code, id)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_pipeline_run_events_insert_contract
    BEFORE INSERT ON decision_pipeline_run_events
    WHEN trim(NEW.run_id)='' OR trim(NEW.operator_name)='' OR trim(NEW.created_at)=''
    BEGIN SELECT RAISE(ABORT, 'O4_PIPELINE_RUN_EVENT_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_pipeline_run_events_immutable_update
    BEFORE UPDATE ON decision_pipeline_run_events
    BEGIN SELECT RAISE(ABORT, 'O4_PIPELINE_RUN_EVENT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_pipeline_run_events_immutable_delete
    BEFORE DELETE ON decision_pipeline_run_events
    BEGIN SELECT RAISE(ABORT, 'O4_PIPELINE_RUN_EVENT_IMMUTABLE'); END`);
  for (const index of ['idx_pipeline_run_events_run', 'idx_pipeline_run_events_manifest']) {
    if (!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='index' AND name=?").get(index)) throw new MigrationError(`${context} 缺少索引 ${index}`);
  }
  for (const trigger of ['trg_pipeline_run_events_insert_contract', 'trg_pipeline_run_events_immutable_update', 'trg_pipeline_run_events_immutable_delete']) {
    if (!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
  }

  // 回填：存量库里已有的流水线运行仍只存在于 audit_logs，不搬过来就等于本迁移把它们
  // 一次性作废（幂等键失配、历史 run 读不到）。`action_target_uuid` 是后期 ALTER 追加的
  // 可选列，老库整链重放时可能尚未存在——按仓库纪律先 PRAGMA 探列，缺列则跳过回填，
  // 不让本迁移在旧库上整包回滚。
  const auditColumns = new Set(
    (db.prepare('PRAGMA table_info(audit_logs)').all() as Array<{ name: string }>).map(row => row.name),
  );
  if (auditColumns.has('action_target_uuid') && auditColumns.has('action_target_id')) {
    db.exec(`INSERT INTO decision_pipeline_run_events (run_id, manifest_id, action_code, detail_json, operator_name, created_at)
      SELECT action_target_uuid, action_target_id, action_code, detail_json, operator_name, created_at
        FROM audit_logs
       WHERE action_target_type='decision_pipeline_run'
         AND action_target_uuid IS NOT NULL AND trim(action_target_uuid)<>''
         AND operator_name IS NOT NULL AND trim(operator_name)<>''
         AND detail_json IS NOT NULL AND json_valid(detail_json) AND json_type(detail_json)='object'
         AND action_code IN ('DECISION_PIPELINE_STARTED','DECISION_PIPELINE_STEP_RECORDED',
                             'DECISION_PIPELINE_COMPLETED','DECISION_PIPELINE_FAILED',
                             'DECISION_PIPELINE_CANCELLED','DECISION_PIPELINE_SUPERSEDED')
       ORDER BY id ASC`);
  }
}

/** 供 O-4 专项验证 fresh / reverse / re-forward。 */
export function migrateV83ForTest(db: Database.Database): void {
  migrateV83PipelineRunEvents(db);
}

export const V83_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_pipeline_run_events_insert_contract;
  DROP TRIGGER IF EXISTS trg_pipeline_run_events_immutable_update;
  DROP TRIGGER IF EXISTS trg_pipeline_run_events_immutable_delete;
  DROP INDEX IF EXISTS idx_pipeline_run_events_run;
  DROP INDEX IF EXISTS idx_pipeline_run_events_manifest;
  DROP TABLE IF EXISTS decision_pipeline_run_events;
`;

export const migration: VersionedMigration = {
  version: 83,
  label: 'V6.3 O-4：决策流水线运行台账迁出可归档审计表',
  statements: [],
  run: migrateV83PipelineRunEvents,
};
