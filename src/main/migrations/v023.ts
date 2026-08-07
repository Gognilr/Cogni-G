/**
 * 迁移 v23：V5.5 W1/W3/E1/R1 工作流、HAZOP、实验记录与运行清单底座
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 23,
  label: 'V5.5 W1/W3/E1/R1 工作流、HAZOP、实验记录与运行清单底座',
  statements: [
    // 任何研究级状态变化都必须在同一事务内写入此表；不能以 UI 状态替代可审计的事实记录。
    `CREATE TABLE IF NOT EXISTS workflow_action_logs (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type        TEXT NOT NULL,
      entity_id          INTEGER NOT NULL,
      action             TEXT NOT NULL,
      from_status        TEXT,
      to_status          TEXT NOT NULL,
      actor_user_id      INTEGER,
      actor_name         TEXT NOT NULL,
      actor_role         TEXT,
      note               TEXT,
      content_sha256     TEXT,
      created_at         TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_workflow_action_logs_entity
       ON workflow_action_logs(entity_type, entity_id, created_at, id)`,
    `CREATE INDEX IF NOT EXISTS idx_workflow_action_logs_actor
       ON workflow_action_logs(actor_user_id, created_at, id)`,
    // E1：轻量 ELN/LIMS 连接层。附件仅保存元数据、路径和 hash，禁止把二进制大文件塞进 SQLite。
    `CREATE TABLE IF NOT EXISTS experiment_records (
      id                     INTEGER PRIMARY KEY AUTOINCREMENT,
      code                   TEXT NOT NULL UNIQUE,
      title                  TEXT NOT NULL,
      process_code           TEXT NOT NULL,
      status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_progress', 'completed', 'void')),
      owner_user_id          INTEGER,
      owner_name             TEXT,
      linked_task_id         INTEGER,
      linked_doe_campaign_id INTEGER,
      linked_doe_run_id      INTEGER,
      linked_scaleup_run_id  INTEGER,
      linked_batch_code      TEXT,
      protocol_name          TEXT,
      protocol_version       TEXT,
      started_at             TEXT,
      completed_at           TEXT,
      void_reason            TEXT,
      created_at             TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at             TEXT,
      FOREIGN KEY (linked_task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (linked_doe_campaign_id) REFERENCES doe_campaigns(id),
      FOREIGN KEY (linked_doe_run_id) REFERENCES doe_runs(id),
      FOREIGN KEY (linked_scaleup_run_id) REFERENCES scaleup_runs(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_records_scope ON experiment_records(process_code, status, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_records_owner ON experiment_records(owner_user_id, status, created_at)`,
    `CREATE TABLE IF NOT EXISTS experiment_assignments (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id     INTEGER NOT NULL,
      user_id           INTEGER NOT NULL,
      user_name         TEXT NOT NULL,
      assigned_by_user_id INTEGER,
      assigned_by_name  TEXT,
      created_at        TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(experiment_id, user_id),
      FOREIGN KEY (experiment_id) REFERENCES experiment_records(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_assignments_user ON experiment_assignments(user_id, experiment_id)`,
    `CREATE TABLE IF NOT EXISTS experiment_samples (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id     INTEGER NOT NULL,
      sample_code       TEXT NOT NULL UNIQUE,
      parent_sample_id  INTEGER,
      batch_code        TEXT,
      sample_type       TEXT,
      collected_at      TEXT,
      collected_by      TEXT,
      storage_condition TEXT,
      status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'void')),
      created_at        TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
      FOREIGN KEY (parent_sample_id) REFERENCES experiment_samples(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_samples_experiment ON experiment_samples(experiment_id, status, created_at)`,
    `CREATE TABLE IF NOT EXISTS experiment_measurements (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id         INTEGER NOT NULL,
      sample_id             INTEGER,
      field_code            TEXT NOT NULL,
      value_number          REAL,
      value_text            TEXT,
      unit                  TEXT,
      method_code           TEXT,
      method_version        TEXT,
      instrument_code       TEXT,
      reagent_lot           TEXT,
      measured_at           TEXT,
      measured_by_user_id   INTEGER,
      measured_by_name      TEXT,
      source_task_id        INTEGER,
      source_measurement_type TEXT,
      source_measurement_id INTEGER,
      status                TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'void')),
      created_at            TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (value_number IS NOT NULL OR value_text IS NOT NULL),
      FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
      FOREIGN KEY (sample_id) REFERENCES experiment_samples(id),
      FOREIGN KEY (source_task_id) REFERENCES analysis_tasks(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_measurements_record ON experiment_measurements(experiment_id, status, measured_at)`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_measurements_sample ON experiment_measurements(sample_id, field_code)`,
    `CREATE TABLE IF NOT EXISTS experiment_attachments (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id   INTEGER NOT NULL,
      sample_id       INTEGER,
      file_name       TEXT NOT NULL,
      local_path      TEXT NOT NULL,
      file_sha256     TEXT NOT NULL,
      mime_type       TEXT,
      file_size       INTEGER,
      attachment_type TEXT,
      created_by      TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
      FOREIGN KEY (sample_id) REFERENCES experiment_samples(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_attachments_record ON experiment_attachments(experiment_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS experiment_feedback_candidates (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      experiment_id      INTEGER NOT NULL,
      candidate_type     TEXT NOT NULL CHECK (candidate_type IN ('golden_batch_candidate', 'model_calibration_candidate')),
      status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
      reason             TEXT NOT NULL,
      created_by_user_id INTEGER,
      created_by_name    TEXT NOT NULL,
      created_at         TEXT NOT NULL DEFAULT (datetime('now')),
      decided_by_user_id INTEGER,
      decided_by_name    TEXT,
      decided_at         TEXT,
      decision_note      TEXT,
      golden_batch_id    INTEGER,
      training_eligible  INTEGER NOT NULL DEFAULT 0,
      UNIQUE(experiment_id, candidate_type),
      FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
      FOREIGN KEY (golden_batch_id) REFERENCES golden_batches(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_experiment_feedback_candidates_scope ON experiment_feedback_candidates(experiment_id, status, candidate_type)`,
    // R1：多态实体不可用普通 FK 表达，因此用 entity_type/entity_id + 唯一约束防止同一运行重复签封。
    `CREATE TABLE IF NOT EXISTS decision_run_manifests (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type           TEXT NOT NULL,
      entity_id             INTEGER NOT NULL,
      task_id               INTEGER,
      input_snapshot_sha256 TEXT NOT NULL,
      model_version         TEXT,
      model_pool_sha256     TEXT,
      graph_snapshot_id     INTEGER,
      graph_sha256          TEXT,
      rule_set_sha256       TEXT,
      unit_set_sha256       TEXT,
      settings_json         TEXT NOT NULL,
      algorithm_version     TEXT,
      manifest_sha256       TEXT NOT NULL,
      source_manifest_id    INTEGER,
      created_at            TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(entity_type, entity_id),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (graph_snapshot_id) REFERENCES graph_snapshots(id),
      FOREIGN KEY (source_manifest_id) REFERENCES decision_run_manifests(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_decision_run_manifests_task ON decision_run_manifests(task_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS whatif_runs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id        INTEGER NOT NULL,
      overrides_json TEXT NOT NULL,
      result_json    TEXT NOT NULL,
      book_id        INTEGER,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_whatif_runs_task ON whatif_runs(task_id, created_at)`,
  ],
  run: (db) => {
    const addIfMissing = (table: string, column: string, ddl: string): void => {
      const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (!tableExists) return;
      const exists = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
      if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addIfMissing('hazop_studies', 'version_no', 'version_no INTEGER NOT NULL DEFAULT 1');
    addIfMissing('hazop_studies', 'parent_study_id', 'parent_study_id INTEGER');
    addIfMissing('hazop_studies', 'approved_by_user_id', 'approved_by_user_id INTEGER');
    addIfMissing('hazop_studies', 'approved_by_name', 'approved_by_name TEXT');
    addIfMissing('hazop_studies', 'approved_at', 'approved_at TEXT');
    addIfMissing('hazop_studies', 'content_sha256', 'content_sha256 TEXT');
    addIfMissing('hazop_rows', 'reviewed_by_user_id', 'reviewed_by_user_id INTEGER');
    addIfMissing('hazop_rows', 'reviewed_by_name', 'reviewed_by_name TEXT');
    addIfMissing('hazop_rows', 'reviewed_at', 'reviewed_at TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_hazop_studies_status ON hazop_studies(status, created_at, id)');
    // W4：签发后的 SOP 为不可变版本；修订必须派生新 draft，不覆盖历史正文或签发证据。
    addIfMissing('sop_documents', 'parent_sop_id', 'parent_sop_id INTEGER');
    addIfMissing('sop_documents', 'issued_by_user_id', 'issued_by_user_id INTEGER');
    addIfMissing('sop_documents', 'issued_by_name', 'issued_by_name TEXT');
    addIfMissing('sop_documents', 'issued_at', 'issued_at TEXT');
    addIfMissing('sop_documents', 'content_sha256', 'content_sha256 TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sop_documents_parent ON sop_documents(parent_sop_id, created_at)');
    // W5：以稳定用户主键落实 MOC 发起/审批职责分离；显示名仍保留为历史快照。
    addIfMissing('moc_requests', 'requester_user_id', 'requester_user_id INTEGER');
    addIfMissing('moc_requests', 'approver_user_id', 'approver_user_id INTEGER');
    addIfMissing('moc_requests', 'self_approval_exception', 'self_approval_exception INTEGER NOT NULL DEFAULT 0');
    // W5：放大项目生命周期责任快照，status=active/completed/archived。
    addIfMissing('scaleup_projects', 'completed_at', 'completed_at TEXT');
    addIfMissing('scaleup_projects', 'completed_by_user_id', 'completed_by_user_id INTEGER');
    addIfMissing('scaleup_projects', 'completed_by_name', 'completed_by_name TEXT');
    addIfMissing('scaleup_projects', 'archived_at', 'archived_at TEXT');
    addIfMissing('scaleup_projects', 'archived_by_user_id', 'archived_by_user_id INTEGER');
    addIfMissing('scaleup_projects', 'archived_by_name', 'archived_by_name TEXT');
    // R4：测量必须显式人工复核后才能生成黄金批次/模型校准候选。
    addIfMissing('experiment_measurements', 'reviewed_by_user_id', 'reviewed_by_user_id INTEGER');
    addIfMissing('experiment_measurements', 'reviewed_by_name', 'reviewed_by_name TEXT');
    addIfMissing('experiment_measurements', 'reviewed_at', 'reviewed_at TEXT');
    addIfMissing('experiment_measurements', 'review_note', 'review_note TEXT');
  },
};
