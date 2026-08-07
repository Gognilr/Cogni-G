/**
 * 迁移 v50：V6.0 K1 合包：模型资格 3 表 + 生产证据快照 + 配置变更集
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  // V6.0 K1（Wave 4 地基）：模型资格、正式证据快照与配置变更集的持久化底座。
  // 规格源 = DB 改造清单 §10（资格三表）/ §13（production_evidence_snapshots）+
  // list.md K1（配置变更集表）。资格状态不反写 ml_model_registry.status：注册表仍是
  // 生命周期/Champion 的唯一事实源；engineering_complete 与 evidence_complete 也必须分列，
  // 不允许用一个“已完成”标志掩盖工程验证与生产证据的差别。
  version: 50,
  label: 'V6.0 K1 合包：模型资格 3 表 + 生产证据快照 + 配置变更集',
  statements: [],
  run: (db) => {
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
    const tableExists = (name: string): boolean =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    for (const parent of ['ml_model_registry', 'analysis_tasks', 'recommendations', 'production_batches']) {
      if (!tableExists(parent)) throw new MigrationError(`[v50] 前置表 ${parent} 缺席，不能建立 K1 资格与证据外键`);
    }

    db.exec(`CREATE TABLE IF NOT EXISTS model_qualifications (
      id TEXT PRIMARY KEY,
      model_registry_id INTEGER NOT NULL,
      qualification_status TEXT NOT NULL CHECK(qualification_status IN ('DEVELOPMENT','VALIDATED','QUALIFIED','SUSPENDED','RETIRED')),
      engineering_complete INTEGER NOT NULL DEFAULT 0 CHECK(engineering_complete IN (0,1)),
      evidence_complete INTEGER NOT NULL DEFAULT 0 CHECK(evidence_complete IN (0,1)),
      training_batch_count INTEGER,
      validation_batch_count INTEGER,
      training_time_start TEXT,
      training_time_end TEXT,
      validation_time_start TEXT,
      validation_time_end TEXT,
      raw_material_domain_json TEXT,
      operating_domain_json TEXT,
      engineering_tolerance_json TEXT,
      validation_metrics_json TEXT,
      ood_metrics_json TEXT,
      shadow_metrics_json TEXT,
      qualified_by TEXT,
      qualified_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_model_qualifications_registry
      ON model_qualifications(model_registry_id, qualification_status, updated_at)`);

    db.exec(`CREATE TABLE IF NOT EXISTS model_validation_runs (
      id TEXT PRIMARY KEY,
      model_registry_id INTEGER NOT NULL,
      validation_type TEXT NOT NULL CHECK(validation_type IN ('TIME_HOLDOUT','BATCH_HOLDOUT','OOD','ENGINEERING_TOLERANCE','SHADOW')),
      dataset_snapshot_id TEXT,
      metrics_json TEXT NOT NULL,
      pass INTEGER NOT NULL CHECK(pass IN (0,1)),
      executed_at TEXT NOT NULL,
      executed_by TEXT,
      FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_model_validation_runs_registry
      ON model_validation_runs(model_registry_id, validation_type, executed_at)`);

    db.exec(`CREATE TABLE IF NOT EXISTS model_deployment_history (
      id TEXT PRIMARY KEY,
      model_registry_id INTEGER NOT NULL,
      previous_model_registry_id INTEGER,
      action TEXT NOT NULL,
      reason TEXT,
      approved_by TEXT,
      executed_at TEXT NOT NULL,
      FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id),
      FOREIGN KEY (previous_model_registry_id) REFERENCES ml_model_registry(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_model_deployment_history_registry
      ON model_deployment_history(model_registry_id, executed_at)`);

    db.exec(`CREATE TABLE IF NOT EXISTS production_evidence_snapshots (
      id TEXT PRIMARY KEY,
      task_id INTEGER NOT NULL,
      recommendation_id INTEGER,
      batch_id TEXT,
      evidence_status TEXT NOT NULL,
      data_grade TEXT,
      model_status TEXT,
      ood_status TEXT,
      rule_status TEXT,
      safety_status TEXT,
      economic_status TEXT,
      evidence_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (recommendation_id) REFERENCES recommendations(id),
      FOREIGN KEY (batch_id) REFERENCES production_batches(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_production_evidence_task ON production_evidence_snapshots(task_id, created_at)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_production_evidence_batch ON production_evidence_snapshots(batch_id, created_at)`);

    // G3c 的工作流（草稿→影响预览→双人复核→版本化生效）后续由服务层实现；K1 只建
    // 持久化真相：变更集头记录 + 可逐项 diff 的明细。configuration_domain/target_key 保持
    // 通用，避免为规则、极值、分级、账套各造一套平行表。
    db.exec(`CREATE TABLE IF NOT EXISTS configuration_change_sets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('DRAFT','PENDING_REVIEW','APPROVED','APPLIED','REJECTED','CANCELLED')),
      requires_four_eyes INTEGER NOT NULL DEFAULT 0 CHECK(requires_four_eyes IN (0,1)),
      impact_preview_json TEXT,
      configuration_version INTEGER,
      requested_by TEXT NOT NULL,
      requested_by_user_id INTEGER,
      reviewed_by TEXT,
      reviewed_by_user_id INTEGER,
      reviewed_at TEXT,
      applied_by TEXT,
      applied_by_user_id INTEGER,
      applied_at TEXT,
      review_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_config_change_sets_status ON configuration_change_sets(status, updated_at)`);
    db.exec(`CREATE TABLE IF NOT EXISTS configuration_change_items (
      id TEXT PRIMARY KEY,
      change_set_id TEXT NOT NULL,
      configuration_domain TEXT NOT NULL CHECK(configuration_domain IN ('RULE','INDUSTRIAL_LIMIT','FIELD_CLASSIFICATION','ECONOMIC_PRICE_BOOK')),
      target_key TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (change_set_id) REFERENCES configuration_change_sets(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_config_change_items_set ON configuration_change_items(change_set_id)`);

    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) throw new MigrationError(`[v50] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
    const required = [
      'model_qualifications', 'model_validation_runs', 'model_deployment_history',
      'production_evidence_snapshots', 'configuration_change_sets', 'configuration_change_items',
    ];
    for (const name of required) {
      if (!tableExists(name)) throw new MigrationError(`[v50] 表 ${name} 未建立`);
    }
    const fk = (table: string, parent: string, from: string): boolean =>
      (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; from: string }>)
        .some(row => row.table === parent && row.from === from);
    if (!fk('model_qualifications', 'ml_model_registry', 'model_registry_id')
      || !fk('production_evidence_snapshots', 'production_batches', 'batch_id')
      || !fk('configuration_change_items', 'configuration_change_sets', 'change_set_id')) {
      throw new MigrationError('[v50] K1 必需外键未建立');
    }
    log.info(`[v50] 模型资格 3 表 + 生产证据快照 + 配置变更集就位（foreign_key_check=${fkAfter}）`);
  },
};
