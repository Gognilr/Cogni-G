import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { app } from 'electron';
import { importBuiltinNeedleCokePack, BUILTIN_NEEDLE_COKE_PACK, BUILTIN_PACK_ID } from '../services/industry-pack-service';
// 平台级基准数据 seed（自本文件抽出，2026-07-01）：import 供内部 createAllTables 调用，
// 同时 re-export 保持 `import { seedX } from './database'` 的既有外部调用点不变。
import {
  seedSubstanceSafetyProps, seedUnitConversions, seedUnits,
  seedSubstanceMolarMass, seedFieldTypeDimensions,
} from './db-seeds-platform';
export {
  seedSubstanceSafetyProps, seedUnitConversions, seedUnits,
  seedSubstanceMolarMass, seedFieldTypeDimensions,
};

let db: Database.Database;
/** P2-T10 冷热分离：归档库第二连接（lazy 初始化）*/
let archiveDb: Database.Database | null = null;

export function getDatabasePath(): string {
  const userDataPath = app.getPath('userData');
  return path.join(userDataPath, 'chemical-decision.db');
}

/** P2-T10 冷热分离：获取归档库路径（与主库同目录）*/
export function getArchiveDatabasePath(): string {
  const userDataPath = app.getPath('userData');
  return path.join(userDataPath, 'chemical-decision-archive.db');
}

/**
 * P2-T10 冷热分离：获取归档数据库连接（lazy 初始化）。
 * 归档库只存储 90 天前的冷数据，不开启 foreign_keys 约束。
 * 表结构：archived_audit_logs（与主库 audit_logs 相同 + archived_at 时间戳）。
 */
export function getArchiveDatabase(): Database.Database {
  if (archiveDb) return archiveDb;
  const archivePath = getArchiveDatabasePath();
  const dir = path.dirname(archivePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  archiveDb = new Database(archivePath);
  archiveDb.pragma('journal_mode = WAL');
  archiveDb.pragma('cache_size = -16000');   // G1: 16 MB 缓存（归档库读多写少）
  archiveDb.pragma('synchronous = NORMAL');
  archiveDb.exec(`
    CREATE TABLE IF NOT EXISTS archived_audit_logs (
      id INTEGER PRIMARY KEY,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL,
      operator_name TEXT NOT NULL,
      detail_json TEXT,
      created_at TEXT NOT NULL,
      archived_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_arch_audit_action ON archived_audit_logs(action_code);
    CREATE INDEX IF NOT EXISTS idx_arch_audit_created ON archived_audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_arch_audit_archived ON archived_audit_logs(archived_at);

    -- Phase 5.5：六层 JSON 上下文快照归档表
    CREATE TABLE IF NOT EXISTS archived_context_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_code TEXT NOT NULL,
      task_name TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      archived_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_arch_ctx_task_id ON archived_context_snapshots(task_id);
    CREATE INDEX IF NOT EXISTS idx_arch_ctx_archived ON archived_context_snapshots(archived_at);
  `);
  return archiveDb;
}

/** P2-T10 冷热分离：关闭归档库连接（由 closeDatabase 调用）*/
export function closeArchiveDatabase(): void {
  if (archiveDb) {
    try { archiveDb.close(); } catch { /* ignore */ }
    archiveDb = null;
  }
}

// ── 启动完整性自检 + 滚动快照 + 自动回滚 ───────────────────────────────────────
// 防「强杀/掉电导致 WAL 写入途中损坏 → 一次故障全量丢失」。开主库前：①若库健康，VACUUM INTO
// 产出一份干净单文件快照（轮转保留最近 N 份）；②若 quick_check 发现损坏，自动回滚到最近健康
// 快照（损坏库改名封存、绝不直接删）。自包含、无需密码/UI；快照目录 = 主库同级 db-snapshots/。
const DB_SNAPSHOT_KEEP = 5;
function _dbSnapshotDir(dbPath: string): string {
  return path.join(path.dirname(dbPath), 'db-snapshots');
}
function _listSnapshots(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.startsWith('snapshot-') && f.endsWith('.db'))
    .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .map(x => path.join(dir, x.f));
}
function _takeRollingSnapshot(dbPath: string): void {
  try {
    const dir = _dbSnapshotDir(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const tmp = path.join(dir, `snapshot-${ts}.db`);
    const src = new Database(dbPath, { fileMustExist: true });
    try {
      // VACUUM INTO 产出干净一致的单文件快照（自动合并 WAL，无需单独 checkpoint）
      src.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    } finally {
      src.close();
    }
    // 轮转：仅保留最新 N 份
    for (const old of _listSnapshots(dir).slice(DB_SNAPSHOT_KEEP)) {
      try { fs.unlinkSync(old); } catch { /* ignore */ }
    }
    console.log(`[DB-Guard] 已生成健康快照 ${path.basename(tmp)}（保留最近 ${DB_SNAPSHOT_KEEP} 份）`);
  } catch (e) {
    console.warn('[DB-Guard] 生成快照失败（不阻断启动）:', (e as Error).message);
  }
}
function _restoreFromSnapshot(dbPath: string): void {
  const snaps = _listSnapshots(_dbSnapshotDir(dbPath));
  const newest = snaps.length ? snaps[0] : null;
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  // 不论能否恢复，先把损坏库改名封存（绝不直接删，留作人工深度抓救兜底）
  try {
    fs.renameSync(dbPath, `${dbPath}.corrupt-${ts}`);
    for (const ext of ['-wal', '-shm']) {
      try { if (fs.existsSync(dbPath + ext)) fs.unlinkSync(dbPath + ext); } catch { /* ignore */ }
    }
  } catch (e) {
    console.error('[DB-Guard] 损坏库改名封存失败:', (e as Error).message);
  }
  if (newest && fs.existsSync(newest)) {
    try {
      fs.copyFileSync(newest, dbPath);
      console.warn(`[DB-Guard] ⚠ 检测到主库损坏，已自动回滚到最近健康快照 ${path.basename(newest)}；损坏库封存为 *.corrupt-${ts}`);
    } catch (e) {
      console.error('[DB-Guard] 从快照恢复失败:', (e as Error).message);
    }
  } else {
    console.error(`[DB-Guard] ⚠ 主库损坏且无可用快照，已封存为 *.corrupt-${ts}，将以全新库启动（请用历史备份或联系支持人工恢复）`);
  }
}
/** 开主库前调用：健康→快照；损坏→回滚。任何异常都不得阻断启动。 */
function guardDatabaseHealth(dbPath: string): void {
  try {
    if (!fs.existsSync(dbPath)) return; // 全新安装，无库可检
    let healthy = false;
    try {
      const probe = new Database(dbPath, { fileMustExist: true });
      try {
        healthy = (probe.pragma('quick_check', { simple: true }) as unknown as string) === 'ok';
      } finally {
        probe.close();
      }
    } catch {
      healthy = false; // 连打开/自检都抛 → 视为损坏
    }
    if (healthy) _takeRollingSnapshot(dbPath);
    else _restoreFromSnapshot(dbPath);
  } catch (e) {
    console.warn('[DB-Guard] 自检流程异常（跳过，不阻断启动）:', (e as Error).message);
  }
}

export function initDatabase(dbPath?: string): Database.Database {
  const resolvedPath = dbPath || getDatabasePath();
  try {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    guardDatabaseHealth(resolvedPath); // 开库前：自检 + 滚动快照 / 自动回滚
    db = new Database(resolvedPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('cache_size = -64000');   // G1: 64 MB 页面缓存，减少磁盘 I/O
    db.pragma('synchronous = NORMAL');  // G1: 兼顾持久性与性能（WAL 模式下足够安全）
    // 并发防护：ML 子进程训练读特征与主进程写库可能撞锁；busy_timeout 让写方等待而非
    // 立刻抛 SQLITE_BUSY（WAL 下写串行）。5s 足够覆盖单次事务，超时才报错。
    db.pragma('busy_timeout = 5000');
    createAllTables(db);
    return db;
  } catch (err) {
    console.error(`Failed to init database at ${resolvedPath}:`, err);
    const fallbackPath = path.join(process.cwd(), 'chemical-decision.db');
    if (fallbackPath !== resolvedPath) {
      console.log(`Trying fallback path: ${fallbackPath}`);
      db = new Database(fallbackPath);
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');
      db.pragma('cache_size = -64000');
      db.pragma('synchronous = NORMAL');
      createAllTables(db);
      return db;
    }
    throw err;
  }
}

export function getDatabase(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

export function closeDatabase(): void {
  closeArchiveDatabase(); // P2-T10: 同时关闭归档库
  if (db) {
    db.close();
  }
}

function createAllTables(database: Database.Database): void {
  migrateOldTables(database);

  database.exec(`
    CREATE TABLE IF NOT EXISTS analysis_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_code TEXT NOT NULL UNIQUE,
      task_name TEXT NOT NULL,
      task_type TEXT NOT NULL,
      task_source TEXT NOT NULL DEFAULT 'manual_create',
      linked_batch_code TEXT,
      plant_code TEXT,
      shift_code TEXT,
      operator_name TEXT,
      creator_name TEXT NOT NULL,
      creator_user_id INTEGER,
      confidentiality_level TEXT NOT NULL DEFAULT 'normal',
      outbound_permission INTEGER NOT NULL DEFAULT 0,
      task_status TEXT NOT NULL DEFAULT 'draft',
      target_summary TEXT NOT NULL,
      constraint_summary TEXT,
      expert_note TEXT,
      review_status TEXT,
      feedback_status TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      pre_archive_status TEXT,
      analysis_completed_at TEXT,
      forced_routing_policy TEXT DEFAULT NULL,
      cycle_id INTEGER,
      cycle_phase_hours REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_task_code ON analysis_tasks(task_code);
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_creator_uid ON analysis_tasks(creator_user_id);
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_task_type ON analysis_tasks(task_type);
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_task_status ON analysis_tasks(task_status);
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_created_at ON analysis_tasks(created_at);
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_confidentiality_level ON analysis_tasks(confidentiality_level);

    CREATE TABLE IF NOT EXISTS raw_material_metric_definitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL UNIQUE,
      field_name TEXT NOT NULL,
      data_type TEXT NOT NULL,
      unit TEXT,
      allow_external_send INTEGER NOT NULL DEFAULT 0,
      is_key_metric INTEGER NOT NULL DEFAULT 0,
      description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      standard_field_type TEXT,
      sensitivity_level TEXT DEFAULT 'medium',
      masking_required INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS task_raw_materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      material_type_code TEXT NOT NULL,
      material_type_name TEXT NOT NULL,
      material_batch_code TEXT,
      supplier_code TEXT,
      source_note TEXT,
      is_replaceable INTEGER NOT NULL DEFAULT 0,
      procurement_constraint TEXT,
      raw_note TEXT,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS task_raw_material_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_raw_material_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      value_number REAL,
      value_text TEXT,
      unit TEXT,
      is_external_send INTEGER NOT NULL DEFAULT 0,
      expert_comment TEXT,
      sampled_at TEXT,
      data_source TEXT DEFAULT 'manual',
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (task_raw_material_id) REFERENCES task_raw_materials(id)
    );

    CREATE TABLE IF NOT EXISTS task_device_areas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      area_code TEXT NOT NULL,
      area_name TEXT NOT NULL,
      area_index INTEGER NOT NULL,
      constraint_summary TEXT,
      expert_note TEXT,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS task_process_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_device_area_id INTEGER NOT NULL,
      stage_code TEXT NOT NULL,
      stage_name TEXT NOT NULL,
      stage_index INTEGER NOT NULL,
      stage_goal TEXT,
      stage_constraint TEXT,
      stage_note TEXT,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (task_device_area_id) REFERENCES task_device_areas(id)
    );

    CREATE TABLE IF NOT EXISTS task_process_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_process_stage_id INTEGER NOT NULL,
      unit_code TEXT NOT NULL,
      unit_name TEXT NOT NULL,
      unit_type TEXT NOT NULL,
      unit_index INTEGER NOT NULL,
      is_key_unit INTEGER NOT NULL DEFAULT 0,
      constraint_summary TEXT,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (task_process_stage_id) REFERENCES task_process_stages(id)
    );

    CREATE TABLE IF NOT EXISTS task_process_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_process_stage_id INTEGER NOT NULL,
      task_process_unit_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      setpoint_value REAL,
      actual_value REAL,
      average_value REAL,
      max_value REAL,
      min_value REAL,
      fluctuation_value REAL,
      unit TEXT,
      is_external_send INTEGER NOT NULL DEFAULT 0,
      expert_comment TEXT,
      cpk REAL,
      exceed_duration_minutes REAL,
      process_state TEXT,
      current_value REAL,
      value_t_minus_1 REAL,
      value_t_minus_2 REAL,
      sample_interval_mins INTEGER DEFAULT 120,
      operator_trend_tag TEXT,
      sampled_at TEXT,
      data_source TEXT DEFAULT 'manual',
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (task_process_stage_id) REFERENCES task_process_stages(id),
      FOREIGN KEY (task_process_unit_id) REFERENCES task_process_units(id)
    );

    CREATE INDEX IF NOT EXISTS idx_task_metric_values_task_id ON task_process_metric_values(task_id);
    CREATE INDEX IF NOT EXISTS idx_task_metric_values_stage_id ON task_process_metric_values(task_process_stage_id);
    CREATE INDEX IF NOT EXISTS idx_task_metric_values_unit_id ON task_process_metric_values(task_process_unit_id);
    CREATE INDEX IF NOT EXISTS idx_task_metric_values_field_code ON task_process_metric_values(field_code);

    CREATE TABLE IF NOT EXISTS task_stage_result_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_process_stage_id INTEGER NOT NULL,
      result_code TEXT NOT NULL,
      result_name TEXT NOT NULL,
      current_value_number REAL,
      current_value_text TEXT,
      target_value_number REAL,
      target_value_text TEXT,
      deviation_value REAL,
      conclusion_flag TEXT,
      unit TEXT,
      sample_process_state TEXT,
      sample_time_minutes REAL,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (task_process_stage_id) REFERENCES task_process_stages(id)
    );

    CREATE TABLE IF NOT EXISTS task_product_result_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      current_value_number REAL,
      target_value_number REAL,
      actual_value_number REAL,
      current_value_text TEXT,
      target_value_text TEXT,
      actual_value_text TEXT,
      deviation_value REAL,
      grade_result TEXT,
      conclusion_flag TEXT,
      unit TEXT,
      sampled_at TEXT,
      data_source TEXT DEFAULT 'manual',
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_code TEXT NOT NULL UNIQUE,
      rule_name TEXT NOT NULL,
      rule_type TEXT NOT NULL,
      target_scope_type TEXT NOT NULL,
      target_scope_code TEXT NOT NULL,
      trigger_expression TEXT NOT NULL,
      lower_bound REAL,
      upper_bound REAL,
      priority_level TEXT NOT NULL DEFAULT 'medium',
      hit_action TEXT NOT NULL DEFAULT 'warn',
      rule_description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      pack_id TEXT,                             -- G0：行业包来源标记（NULL=本厂自建）
      source TEXT NOT NULL DEFAULT 'manual'     -- P5-3：规则来源（manual=人工 / auto_from_rejection=驳回沉淀草稿）
    );

    CREATE TABLE IF NOT EXISTS rejected_rule_fingerprints (
      fingerprint TEXT PRIMARY KEY,             -- P5-3：sha256(action_target_code+'|'+action_direction)
      ignored_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expert_experiences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      experience_code TEXT NOT NULL UNIQUE,
      experience_title TEXT NOT NULL,
      experience_type TEXT NOT NULL,
      applicable_goal_type TEXT,
      applicable_area_code TEXT,
      applicable_stage_code TEXT,
      applicable_unit_code TEXT,
      trigger_condition TEXT,
      recommended_action TEXT NOT NULL,
      forbidden_action TEXT,
      success_signal TEXT,
      risk_signal TEXT,
      experience_body TEXT NOT NULL,
      owner_expert_name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT,
      source_task_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS case_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      linked_task_id INTEGER NOT NULL,
      case_code TEXT NOT NULL UNIQUE,
      case_name TEXT NOT NULL,
      case_type TEXT NOT NULL,
      golden_flag INTEGER NOT NULL DEFAULT 0,
      result_summary TEXT NOT NULL,
      deviation_summary TEXT,
      review_summary TEXT,
      generated_experience_flag INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (linked_task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS recommendations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      recommendation_code TEXT NOT NULL,
      recommendation_type TEXT NOT NULL,
      goal_type TEXT NOT NULL,
      goal_text TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_code TEXT NOT NULL,
      action_target_name TEXT NOT NULL,
      action_direction TEXT NOT NULL,
      suggested_range_min REAL,
      suggested_range_max REAL,
      unit TEXT,
      priority_level TEXT NOT NULL DEFAULT 'medium',
      risk_level TEXT NOT NULL DEFAULT 'medium',
      constraint_notes TEXT,
      risk_notes TEXT,
      evidence_rules_json TEXT,
      evidence_experiences_json TEXT,
      evidence_cases_json TEXT,
      model_reasoning_summary TEXT,
      confidence_level TEXT NOT NULL DEFAULT 'medium',
      expert_decision_status TEXT NOT NULL DEFAULT 'pending',
      final_execution_value REAL,
      expert_feedback_note TEXT,
      confidence_score REAL,
      trust_score REAL,
      trust_score_breakdown_json TEXT,
      rejection_tags_json TEXT,
      block_reason TEXT,
      physics_check_passed INTEGER,
      -- P2-1：AI 实际引用的字段编码集合（P2-3 SHAP 一致性的 E 集合来源，P2-1 实现后填充）
      evidence_fields_json TEXT,
      -- P2-3：局部验证摘要（SHAP 一致性 + P2-2 本地裁判分，JSON 对象）
      local_verification_json TEXT,
      -- P2-2：ML 交叉验证裁判结论（corroborated/magnitude_doubt/contradicted/unverifiable）
      verification_verdict TEXT,
      -- P2-3：SHAP 一致性评分（0-1；E 为空时 NULL）
      shap_consistency REAL,
      -- P2-4：四分量加权聚合置信度（ML + 验证 + SHAP一致 + 自检）
      aggregated_confidence REAL,
      -- P3-2：模型自检标记（1=自检发现该字段潜在违规，0/NULL=无）
      self_check_flag INTEGER DEFAULT 0,
      -- P3-2：自检发现的违规描述（JSON 字符串，含 violated_constraint 等）
      self_check_violation TEXT,
      -- P5-1：生成本条建议时使用的 Prompt 模板版本号（template_version_no，用于胜率统计）
      template_version_id TEXT,
      -- G9：AI 引用的知识文档来源（JSON数组 [{doc,fragment}]，来自 LLM 输出的 citations 字段）
      citations_json TEXT,
      -- F 真·多模型主流程：建议来源模型维度（单发为 NULL → 决策中心维持单视图）
      source_provider_id TEXT,
      source_model_name TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE INDEX IF NOT EXISTS idx_recommendations_task_id ON recommendations(task_id);
    CREATE INDEX IF NOT EXISTS idx_recommendations_priority_level ON recommendations(priority_level);
    CREATE INDEX IF NOT EXISTS idx_recommendations_decision_status ON recommendations(expert_decision_status);

    CREATE TABLE IF NOT EXISTS execution_feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      recommendation_id INTEGER,
      feedback_status TEXT NOT NULL DEFAULT 'not_started',
      actual_execution_note TEXT,
      actual_result_summary TEXT,
      deviation_reason TEXT,
      feedback_user TEXT NOT NULL,
      feedback_time TEXT NOT NULL DEFAULT (datetime('now')),
      sample_class TEXT,
      sample_weight REAL,
      actual_values_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (recommendation_id) REFERENCES recommendations(id)
    );

    CREATE TABLE IF NOT EXISTS desensitization_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_code TEXT NOT NULL UNIQUE,
      target_field_code TEXT NOT NULL,
      target_field_category TEXT NOT NULL,
      alias_field_name TEXT,
      strategy_type TEXT NOT NULL,
      allow_external_send INTEGER NOT NULL DEFAULT 0,
      strategy_config_json TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      match_mode TEXT DEFAULT 'field_exact',
      match_standard_type TEXT,
      match_sensitivity_level TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS external_call_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      request_id TEXT NOT NULL,
      endpoint_name TEXT NOT NULL,
      request_payload_hash TEXT NOT NULL,
      request_payload_preview TEXT,
      response_payload_preview TEXT,
      http_status INTEGER,
      call_status TEXT NOT NULL,
      error_message TEXT,
      duration_ms INTEGER,
      desensitization_rule_version TEXT,
      prompt_template_code TEXT,
      prompt_template_version TEXT,
      rendered_prompt_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE INDEX IF NOT EXISTS idx_external_call_audits_task_id ON external_call_audits(task_id);
    CREATE INDEX IF NOT EXISTS idx_external_call_audits_request_id ON external_call_audits(request_id);
    CREATE INDEX IF NOT EXISTS idx_external_call_audits_call_status ON external_call_audits(call_status);
    CREATE INDEX IF NOT EXISTS idx_external_call_audits_created_at ON external_call_audits(created_at);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL DEFAULT 0,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      prev_hash TEXT,
      entry_hash TEXT
    );

    CREATE TABLE IF NOT EXISTS prompt_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_code TEXT NOT NULL UNIQUE,
      template_name TEXT NOT NULL,
      task_type TEXT NOT NULL,
      model_type TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      active_version_no TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      description TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_prompt_templates_task_type ON prompt_templates(task_type);
    CREATE INDEX IF NOT EXISTS idx_prompt_templates_model_type ON prompt_templates(model_type);
    CREATE INDEX IF NOT EXISTS idx_prompt_templates_enabled ON prompt_templates(enabled);

    CREATE TABLE IF NOT EXISTS prompt_template_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_code TEXT NOT NULL,
      version_no TEXT NOT NULL,
      role_prompt TEXT NOT NULL,
      task_prompt TEXT NOT NULL,
      data_prompt TEXT NOT NULL,
      reasoning_prompt TEXT NOT NULL,
      output_prompt TEXT NOT NULL,
      extra_prompt TEXT,
      version_note TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_system_seed INTEGER NOT NULL DEFAULT 0,
      source_version_no TEXT,
      render_preview_example TEXT,
      updated_at TEXT,
      FOREIGN KEY (template_code) REFERENCES prompt_templates(template_code),
      UNIQUE(template_code, version_no)
    );

    CREATE TABLE IF NOT EXISTS prompt_template_usages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      request_id TEXT NOT NULL,
      template_code TEXT NOT NULL,
      template_version_no TEXT NOT NULL,
      model_type TEXT,
      schema_version TEXT NOT NULL,
      rendered_prompt_hash TEXT NOT NULL,
      request_payload_summary TEXT,
      response_payload_summary TEXT,
      call_status TEXT NOT NULL,
      called_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (template_code) REFERENCES prompt_templates(template_code)
    );

    CREATE INDEX IF NOT EXISTS idx_prompt_template_usages_task_id ON prompt_template_usages(task_id);
    CREATE INDEX IF NOT EXISTS idx_prompt_template_usages_request_id ON prompt_template_usages(request_id);
    CREATE INDEX IF NOT EXISTS idx_prompt_template_usages_template_code ON prompt_template_usages(template_code);
    CREATE INDEX IF NOT EXISTS idx_prompt_template_usages_called_at ON prompt_template_usages(called_at);

    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      setting_key TEXT NOT NULL UNIQUE,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_field_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      external_call_id INTEGER,
      target_field_category TEXT NOT NULL,
      original_field_code TEXT NOT NULL,
      original_field_name TEXT NOT NULL,
      original_value TEXT,
      desensitized_value TEXT NOT NULL,
      strategy_type TEXT NOT NULL,
      strategy_params_json TEXT,
      correlation_group_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE INDEX IF NOT EXISTS idx_task_field_mappings_task_id ON task_field_mappings(task_id);
    CREATE INDEX IF NOT EXISTS idx_task_field_mappings_external_call_id ON task_field_mappings(external_call_id);

    CREATE TABLE IF NOT EXISTS desensitization_strategy_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_code TEXT NOT NULL UNIQUE,
      template_name TEXT NOT NULL,
      scenario_type TEXT NOT NULL,
      description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      rule_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_strategy_templates_scenario_type ON desensitization_strategy_templates(scenario_type);
    CREATE INDEX IF NOT EXISTS idx_strategy_templates_enabled ON desensitization_strategy_templates(enabled);

    CREATE TABLE IF NOT EXISTS task_process_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      event_description TEXT,
      relative_time_minutes REAL,
      duration_minutes REAL,
      severity TEXT DEFAULT 'medium',
      is_external_send INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    -- P0-A4 工况事件实体（绝对时间戳 + 影响节点 + 9 类型 + 装置级事件）
    -- task_id=NULL → 装置级事件（不绑定具体任务）
    -- legacy_id：从旧表 task_process_events 迁移时记录原始 id（UNIQUE，幂等迁移用）
    CREATE TABLE IF NOT EXISTS process_events (
      event_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER,              -- NULL=装置级事件
      event_type  TEXT NOT NULL,        -- drum_switch|feed_change|steam_adjust|quench|power_dip|shutdown|startup|instrument_fault|other
      severity    TEXT NOT NULL DEFAULT 'info',  -- info|warning|critical
      started_at  TEXT NOT NULL,
      ended_at    TEXT,
      affected_node_ids_json TEXT,      -- ["uuid",...] 影响的图谱节点
      description TEXT,
      source      TEXT NOT NULL DEFAULT 'manual', -- manual|llm_extract|import
      created_by  TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      legacy_id   INTEGER UNIQUE        -- 迁移自 task_process_events.id（幂等约束）
    );
    CREATE INDEX IF NOT EXISTS idx_events_task ON process_events(task_id);
    CREATE INDEX IF NOT EXISTS idx_events_time ON process_events(started_at);

    CREATE TABLE IF NOT EXISTS task_data_quality_flags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      quality_type TEXT NOT NULL,
      quality_note TEXT,
      affected_duration_minutes REAL,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS quality_lag_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quality_field_code TEXT NOT NULL,
      process_field_code TEXT NOT NULL,
      lag_minutes_min INTEGER NOT NULL DEFAULT 0,
      lag_minutes_max INTEGER NOT NULL DEFAULT 0,
      aggregation TEXT NOT NULL DEFAULT 'mean',
      note TEXT,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS ml_prediction_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL UNIQUE,
      prediction_json TEXT NOT NULL,
      shap_json TEXT,
      anomaly_flags_json TEXT,
      model_version TEXT,
      computed_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS rule_check_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      check_stage TEXT NOT NULL,
      passed INTEGER NOT NULL DEFAULT 0,
      violations_json TEXT,
      checked_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS task_similarity_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_task_id INTEGER NOT NULL,
      similar_task_id INTEGER NOT NULL,
      similarity_score REAL NOT NULL,
      computed_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (source_task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (similar_task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS model_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_name TEXT NOT NULL,
      model_code TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL,
      endpoint_url TEXT NOT NULL,
      api_key_encrypted TEXT,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 1,
      timeout_seconds INTEGER DEFAULT 60,
      max_tokens INTEGER DEFAULT 2000,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_model_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      model_config_id INTEGER NOT NULL,
      model_name TEXT NOT NULL,
      call_source TEXT NOT NULL DEFAULT 'direct',
      raw_response TEXT,
      restored_response TEXT,
      rule_check_json TEXT,
      confidence_score REAL,
      status TEXT NOT NULL DEFAULT 'pending',
      error_message TEXT,
      called_at TEXT DEFAULT (datetime('now')),
      completed_at TEXT,
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (model_config_id) REFERENCES model_configs(id)
    );

    CREATE TABLE IF NOT EXISTS task_export_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      export_file_path TEXT,
      export_hash TEXT NOT NULL,
      exported_at TEXT DEFAULT (datetime('now')),
      imported_at TEXT,
      import_file_path TEXT,
      import_status TEXT DEFAULT 'pending',
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    );

    CREATE TABLE IF NOT EXISTS app_update_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_version TEXT NOT NULL,
      to_version TEXT NOT NULL,
      update_file_path TEXT,
      update_hash TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      error_message TEXT,
      updated_at TEXT DEFAULT (datetime('now')),
      operator_name TEXT
    );

    CREATE TABLE IF NOT EXISTS analysis_tasks_archive (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_task_id INTEGER NOT NULL UNIQUE,
      task_code TEXT NOT NULL,
      task_name TEXT NOT NULL,
      task_type TEXT NOT NULL,
      task_source TEXT NOT NULL,
      linked_batch_code TEXT,
      plant_code TEXT,
      shift_code TEXT,
      operator_name TEXT,
      creator_name TEXT NOT NULL,
      creator_user_id INTEGER,
      confidentiality_level TEXT NOT NULL,
      task_status TEXT NOT NULL,
      target_summary TEXT NOT NULL,
      constraint_summary TEXT,
      expert_note TEXT,
      review_status TEXT,
      feedback_status TEXT,
      task_created_at TEXT NOT NULL,
      task_updated_at TEXT NOT NULL,
      snapshot_json TEXT,
      archived_by TEXT NOT NULL,
      archived_at TEXT NOT NULL DEFAULT (datetime('now')),
      -- #18/#25 P4b：归档任务工艺归属（按工艺分组训练用，存量库由 SQL_MIGRATIONS 的 ALTER 补）
      process_code TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_archive_original_task_id ON analysis_tasks_archive(original_task_id);
    CREATE INDEX IF NOT EXISTS idx_archive_creator_uid ON analysis_tasks_archive(creator_user_id);
    CREATE INDEX IF NOT EXISTS idx_archive_task_type ON analysis_tasks_archive(task_type);
    CREATE INDEX IF NOT EXISTS idx_archive_archived_at ON analysis_tasks_archive(archived_at);
    CREATE INDEX IF NOT EXISTS idx_archive_process ON analysis_tasks_archive(process_code);

    CREATE TABLE IF NOT EXISTS raw_material_catalog (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      material_code TEXT NOT NULL UNIQUE,
      material_name TEXT NOT NULL,
      material_category TEXT,
      default_unit TEXT,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id TEXT                              -- G0：行业包来源标记（NULL=本厂自建）
    );

    CREATE INDEX IF NOT EXISTS idx_raw_material_catalog_code ON raw_material_catalog(material_code);
    CREATE INDEX IF NOT EXISTS idx_raw_material_catalog_category ON raw_material_catalog(material_category);

    CREATE TABLE IF NOT EXISTS raw_material_catalog_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      catalog_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      unit TEXT,
      data_type TEXT NOT NULL DEFAULT 'number',
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      description TEXT,
      FOREIGN KEY (catalog_id) REFERENCES raw_material_catalog(id),
      UNIQUE(catalog_id, field_code)
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_metrics_catalog_id ON raw_material_catalog_metrics(catalog_id);
  `);

  // ── G0 行业包机制：首次安装导入「内置针状焦行业包」───────────────────────────
  // 原 seedProcessDictionaryData / seedConstraintRulesData / seedFieldGovernanceData /
  // seedEquipmentClassDefs 四个种子函数的【数据】已全部迁入 industry-pack-service.ts 的
  // BUILTIN_NEEDLE_COKE_PACK（单一事实来源）。此处按「仅空表插入」语义一次性导入——
  // 覆盖：区域/工段/字段字典/字段分级/产品/原料/约束规则/物理极值/设备类目/周期类型/
  // 领域提示词。各表非空则整段跳过（已播种库 / 用户删过的行不会复活，与原 seed 语义一致）。
  importBuiltinNeedleCokePack(database);

  // 内置针状焦包「后补」约束规则：importBuiltinNeedleCokePack 是 skip+onlyIfEmpty，
  // 约束表非空（已播种的存量库）即整段跳过，故 1.0.0 之后新增的针状焦专属规则不会进存量库。
  // 此处按 rule_code 幂等补写（仅当针状焦包仍在库时），让存量库与新装库规则集一致。
  backfillNeedleCokeConstraintRules(database);

  // 通用元规则（global 作用域，跟具体工厂/图谱/参数无关，非行业包内容）：平台级始终幂等补齐
  seedUniversalConstraintRules(database);

  // 2.7：内置常用纯物质 Antoine 蒸气压关联式（CoolProp 不可用时的回退源），平台级幂等补齐
  seedBuiltinPropCorrelations(database);

  // 物性关联式扩充：密度 rho / 比热 cp（polynomial）+ 粘度 mu（Vogel），CoolProp 回退源，幂等补齐
  seedBuiltinPropProperties(database);

  // 平台级通用 P&ID 设备类目（reactor/compressor/separator/各类阀…）：逐条 class_code 幂等补缺。
  // 须在 importBuiltinNeedleCokePack 之后调用——全新库由包先插 8 个专用类目、本函数再补通用类目；
  // 存量库行业包整段跳过（onlyIfEmpty），由本函数把缺的通用类目补进去（根治「加了没变化」）。
  seedBuiltinEquipmentClasses(database);

  // 平台安全网·阶段一：内置物质燃爆/毒性安全属性（装置无关恒真物性），平台级无条件幂等补齐
  seedSubstanceSafetyProps(database);

  // 平台安全网·阶段三：单位换算因子 + 物质分子量基础表（支撑 G7 unit_convert / 摩尔基准），幂等补齐
  seedUnitConversions(database);
  seedSubstanceMolarMass(database);
  seedUnits(database); // 方案B：录入单位主表（依赖 unit_conversions 已种子以判定 convertible/dimension）

  // 平台安全网·量纲注册表：standard_field_type → M/L/T/Θ（支撑 Buckingham π 量纲齐性），幂等补齐
  seedFieldTypeDimensions(database);

  // 演示图谱拓扑（节点/边，实例数据非行业知识，不进行业包）：仅空库 + 锚点齐备时回填
  seedDemoGraphTopology(database);

  // 针状焦 T-101 沉降罐 / V-101 压缩稳定补测点（字段/分级/极值/节点绑定），存量库幂等补齐。
  // 须在 seedDemoGraphTopology 之后调用，确保 nc-t101/nc-v101 节点已存在再绑测点。
  backfillNeedleCokeNodeEnrichment(database);

  // 阶段 A：工艺定义种子 + nc-*/builtin 行 process_code 回填（须在 importBuiltinNeedleCokePack
  // 与 seedDemoGraphTopology 之后调用，确保区域/工段/字典/节点已存在再回填）
  seedProcessDefs(database);

  // H2 审计哈希链：回填存量行（仅对 entry_hash IS NULL 的行，按 id 顺序建链）
  backfillAuditChain(database);

  // P0-#2 任务归属键迁移：按 display_name 唯一匹配回填 creator_user_id（须在 users 与
  // analysis_tasks(_archive) 均已建表后调用，故置于 createAllTables 末尾）。
  backfillTaskCreatorUserId(database);
}

/**
 * 2.7：内置常用纯物质 Antoine 蒸气压关联式（property_correlations，pack_id='builtin'）。
 *
 * 约定与 prop-correlation-service.evaluateAntoine 一致：log10(P_mmHg) = A − B/(C + T_C)，
 * T 单位 ℃，求值后转 MPa；T_min/T_max 写进 params_json（求值器从 params 读取上下限）。
 * 用途：CoolProp（ML /prop_lookup）不可用时的回退源——相态合理性校验 Tsat / compute_expr 派生字段 / G7 prop_lookup 工具。
 * 幂等：按 (fluid, output_property='psat', pack_id='builtin') 去重，已存在跳过；用户自建/删除互不影响。
 */
function seedBuiltinPropCorrelations(database: Database.Database): void {
  try {
    // 系数取自标准物性手册（Antoine，mmHg / ℃，log10 形式）。
    const rows: Array<{ name: string; fluid: string; A: number; B: number; C: number; tmin: number; tmax: number }> = [
      { name: '水蒸气压 Antoine',        fluid: 'Water',         A: 8.07131, B: 1730.63,  C: 233.426, tmin: 1,    tmax: 100 },
      { name: '甲醇蒸气压 Antoine',      fluid: 'Methanol',      A: 8.07246, B: 1574.99,  C: 238.86,  tmin: -16,  tmax: 91  },
      { name: '乙醇蒸气压 Antoine',      fluid: 'Ethanol',       A: 8.20417, B: 1642.89,  C: 230.30,  tmin: -57,  tmax: 80  },
      { name: '丙酮蒸气压 Antoine',      fluid: 'Acetone',       A: 7.11714, B: 1210.595, C: 229.664, tmin: -13,  tmax: 55  },
      { name: '苯蒸气压 Antoine',        fluid: 'Benzene',       A: 6.90565, B: 1211.033, C: 220.79,  tmin: 8,    tmax: 103 },
      { name: '甲苯蒸气压 Antoine',      fluid: 'Toluene',       A: 6.95464, B: 1344.80,  C: 219.48,  tmin: 6,    tmax: 137 },
      { name: '邻二甲苯蒸气压 Antoine',  fluid: 'o-Xylene',      A: 6.99891, B: 1474.679, C: 213.686, tmin: 32,   tmax: 172 },
      { name: '正戊烷蒸气压 Antoine',    fluid: 'n-Pentane',     A: 6.85296, B: 1064.84,  C: 233.01,  tmin: -50,  tmax: 58  },
      { name: '正己烷蒸气压 Antoine',    fluid: 'n-Hexane',      A: 6.87601, B: 1171.17,  C: 224.41,  tmin: -25,  tmax: 92  },
      { name: '正庚烷蒸气压 Antoine',    fluid: 'n-Heptane',     A: 6.89385, B: 1264.37,  C: 216.64,  tmin: -2,   tmax: 124 },
      { name: '正辛烷蒸气压 Antoine',    fluid: 'n-Octane',      A: 6.91874, B: 1351.99,  C: 209.15,  tmin: 19,   tmax: 152 },
      { name: '环己烷蒸气压 Antoine',    fluid: 'Cyclohexane',   A: 6.84130, B: 1201.53,  C: 222.65,  tmin: 20,   tmax: 81  },
      { name: '正丁烷蒸气压 Antoine',    fluid: 'n-Butane',      A: 6.80896, B: 935.86,   C: 238.73,  tmin: -78,  tmax: 19  },
      { name: '异丁烷蒸气压 Antoine',    fluid: 'IsoButane',     A: 6.74808, B: 882.80,   C: 240.00,  tmin: -86,  tmax: 7   },
      { name: '丙烷蒸气压 Antoine',      fluid: 'Propane',       A: 6.80398, B: 803.81,   C: 246.99,  tmin: -130, tmax: 5   },
      { name: '氨蒸气压 Antoine',        fluid: 'Ammonia',       A: 7.36050, B: 926.132,  C: 240.17,  tmin: -83,  tmax: 60  },
      { name: '乙酸蒸气压 Antoine',      fluid: 'AceticAcid',    A: 7.38782, B: 1533.313, C: 222.309, tmin: 17,   tmax: 157 },
      { name: '乙二醇蒸气压 Antoine',    fluid: 'EthyleneGlycol',A: 8.09080, B: 2088.90,  C: 203.50,  tmin: 50,   tmax: 200 },
      { name: '氯苯蒸气压 Antoine',      fluid: 'Chlorobenzene', A: 6.97808, B: 1431.05,  C: 217.55,  tmin: 62,   tmax: 132 },
      { name: '苯胺蒸气压 Antoine',      fluid: 'Aniline',       A: 7.32010, B: 1731.515, C: 206.049, tmin: 102,  tmax: 185 },
      { name: '苯酚蒸气压 Antoine',      fluid: 'Phenol',        A: 7.13300, B: 1516.072, C: 174.569, tmin: 107,  tmax: 182 },
    ];
    const exists = database.prepare(
      `SELECT 1 FROM property_correlations WHERE lower(fluid)=lower(?) AND output_property='psat' AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO property_correlations (name, formula_type, params_json, valid_range_json, fluid, output_property, unit, pack_id, enabled)
       VALUES (?, 'antoine', ?, ?, ?, 'psat', 'MPa', 'builtin', 1)`
    );
    const tx = database.transaction((list: typeof rows) => {
      for (const r of list) {
        if (exists.get(r.fluid)) continue;
        const params = JSON.stringify({ A: r.A, B: r.B, C: r.C, T_min: r.tmin, T_max: r.tmax });
        const range = JSON.stringify({ T_min_C: r.tmin, T_max_C: r.tmax });
        ins.run(r.name, params, range, r.fluid);
      }
    });
    tx(rows);

    // 水高温段 Antoine（99–374℃，标准第二套常数）：扩宽水的有效温域到临界点附近。
    // 主套(1–100℃)已由上方插入；本行按 name 幂等（fluid 级去重会跳过同 fluid 第二行，故单独守卫）。
    // lookupFromCorrelations 已支持多区间逐条评估，超出主套区间时自动落到本高温段。
    const HT_NAME = '水蒸气压 Antoine(高温段)';
    const htExists = database.prepare(`SELECT 1 FROM property_correlations WHERE name=? LIMIT 1`).get(HT_NAME);
    if (!htExists) {
      const htParams = JSON.stringify({ A: 8.14019, B: 1810.94, C: 244.485, T_min: 99, T_max: 374 });
      const htRange = JSON.stringify({ T_min_C: 99, T_max_C: 374 });
      ins.run(HT_NAME, htParams, htRange, 'Water');
    }
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级通用 P&ID 设备类目（equipment_class_defs，pack_id='builtin'）。
 *
 * 背景：设备类目原仅由内置针状焦包提供 8 个延迟焦化专用类目，且包导入是 onlyIfEmpty 语义——
 * 存量库表非空即整段跳过，导致 1.0.0 之后新增的类目无法进存量库（用户反馈「加了没变化」）。
 * 此处改为平台级【逐条 class_code 幂等补缺】：每次启动补齐通用化工设备类目，存量库重启即生效。
 * 与 importBuiltinNeedleCokePack 的 8 个专用类目互补（class_code 不重复，重复即跳过不覆盖）。
 * class_code 用下划线形式，与 pidSymbolFor 归一匹配 → 画布自动渲染对应 P&ID 符号缩略图。
 * icon 留 NULL：前端按 class_code 渲染真实符号缩略图，不写 emoji（与 no-emoji 设计一致）。
 * 幂等：class_code 已存在即跳过（绝不覆盖用户 / 行业包对同码类目的修改）。
 */
function seedBuiltinEquipmentClasses(database: Database.Database): void {
  try {
    type Attr = { key: string; label: string; unit?: string; type: string; required: boolean };
    type EC = { code: string; name: string; attrs: Attr[]; ports: string[]; sort: number };
    const N = (key: string, label: string, unit: string, required = false): Attr => ({ key, label, unit, type: 'number', required });
    const Tx = (key: string, label: string, required = false): Attr => ({ key, label, type: 'text', required });
    // sort_order 从 100 起，排在针状焦专用类目（10–70）与 other(99) 之后
    const list: EC[] = [
      { code: 'reactor', name: '反应器（通用）', sort: 110, ports: ['feed', 'product', 'vent', 'jacket_in', 'jacket_out'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa', true), N('design_temp_c', '设计温度', '°C', true), N('residence_time_min', '停留时间', 'min')] },
      { code: 'fixed_bed', name: '固定床反应器', sort: 112, ports: ['feed', 'product'],
        attrs: [N('bed_volume_m3', '床层体积', 'm³', true), Tx('catalyst_type', '催化剂类型'), N('design_temp_c', '设计温度', '°C', true), N('design_pressure', '设计压力', 'MPa', true)] },
      { code: 'fluidized_bed', name: '流化床反应器', sort: 114, ports: ['feed', 'gas_in', 'product', 'flue_gas'],
        attrs: [N('bed_diameter_m', '床径', 'm', true), N('gas_velocity_ms', '气速', 'm/s', true), N('design_temp_c', '设计温度', '°C', true)] },
      { code: 'tubular_reactor', name: '管式反应器', sort: 116, ports: ['inlet', 'outlet'],
        attrs: [N('tube_length_m', '管长', 'm', true), N('tube_count', '管数', '根'), N('design_pressure', '设计压力', 'MPa', true)] },
      { code: 'packed_column', name: '填料塔 / 吸收塔', sort: 120, ports: ['feed', 'top_vapor', 'bottoms', 'solvent_in'],
        attrs: [N('diameter_m', '塔径', 'm', true), N('packing_height_m', '填料高度', 'm', true), N('design_pressure', '设计压力', 'MPa')] },
      { code: 'separator', name: '分离器 / 闪蒸罐', sort: 130, ports: ['feed', 'gas_out', 'liquid_out'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa', true), N('design_temp_c', '设计温度', '°C')] },
      { code: 'cyclone', name: '旋风分离器', sort: 132, ports: ['inlet', 'gas_out', 'solids_out'],
        attrs: [N('gas_flow_nm3h', '处理气量', 'Nm³/h', true), N('cut_size_um', '切割粒径', 'µm')] },
      { code: 'centrifuge', name: '离心机', sort: 134, ports: ['feed', 'light_phase', 'heavy_phase'],
        attrs: [N('capacity_m3h', '处理量', 'm³/h', true), N('speed_rpm', '转速', 'rpm', true)] },
      { code: 'filter', name: '过滤器', sort: 136, ports: ['inlet', 'filtrate_out'],
        attrs: [N('filter_area_m2', '过滤面积', 'm²', true), N('design_pressure', '设计压力', 'MPa')] },
      { code: 'compressor', name: '压缩机', sort: 140, ports: ['suction', 'discharge'],
        attrs: [N('flow_nm3h', '设计流量', 'Nm³/h', true), N('discharge_pressure', '排气压力', 'MPa', true), N('power_kw', '轴功率', 'kW')] },
      { code: 'turbine', name: '透平 / 膨胀机', sort: 142, ports: ['inlet', 'outlet'],
        attrs: [N('power_kw', '功率', 'kW', true), N('inlet_pressure', '进口压力', 'MPa', true)] },
      { code: 'cooling_tower', name: '冷却塔', sort: 150, ports: ['hot_water_in', 'cold_water_out', 'air_in'],
        attrs: [N('circulation_m3h', '循环水量', 'm³/h', true), N('approach_c', '逼近温差', '°C')] },
      { code: 'mixer', name: '混合器 / 搅拌罐', sort: 152, ports: ['inlet_a', 'inlet_b', 'outlet'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('power_kw', '搅拌功率', 'kW')] },
      { code: 'crystallizer', name: '结晶器', sort: 154, ports: ['feed', 'product', 'vent'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_temp_c', '设计温度', '°C', true)] },
      { code: 'dryer', name: '干燥器', sort: 156, ports: ['wet_feed', 'dry_product', 'exhaust'],
        attrs: [N('evaporation_kgh', '蒸发量', 'kg/h', true), N('design_temp_c', '设计温度', '°C')] },
      { code: 'storage_tank', name: '储罐 / 储槽', sort: 160, ports: ['inlet', 'outlet', 'vent'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa'), N('design_temp_c', '设计温度', '°C')] },
      { code: 'sphere', name: '球罐', sort: 162, ports: ['inlet', 'outlet', 'vent'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa', true)] },
      { code: 'silo', name: '料仓 / 料斗', sort: 164, ports: ['feed', 'discharge'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('max_level_pct', '最大料位', '%')] },
      { code: 'conveyor', name: '输送机', sort: 166, ports: ['feed', 'discharge'],
        attrs: [N('capacity_th', '输送能力', 't/h', true), N('length_m', '长度', 'm')] },
      { code: 'control_valve', name: '调节阀', sort: 170, ports: ['inlet', 'outlet'],
        attrs: [N('cv_value', '流通系数 Cv', '', true), N('design_pressure', '设计压力', 'MPa')] },
      { code: 'relief_valve', name: '安全阀 / 泄压阀', sort: 172, ports: ['inlet', 'outlet'],
        attrs: [N('set_pressure', '整定压力', 'MPa', true), N('orifice_area_mm2', '喉部面积', 'mm²')] },
      { code: 'flare', name: '火炬 / 烟囱', sort: 180, ports: ['inlet'],
        attrs: [N('max_flow_kgh', '最大排放量', 'kg/h', true), N('height_m', '高度', 'm')] },
      { code: 'sensor', name: '仪表 / 传感器', sort: 190, ports: ['process'],
        attrs: [Tx('measure_type', '测量类型'), N('range_low', '量程下限', ''), N('range_high', '量程上限', '')] },
    ];
    const exists = database.prepare('SELECT 1 FROM equipment_class_defs WHERE class_code = ?');
    const ins = database.prepare(
      `INSERT INTO equipment_class_defs (class_code, class_name, icon, attr_template_json, ports_json, sort_order, is_builtin, is_active, pack_id)
       VALUES (?, ?, NULL, ?, ?, ?, 1, 1, 'builtin')`
    );
    const tx = database.transaction((rows: EC[]) => {
      for (const e of rows) {
        if (exists.get(e.code)) continue;
        ins.run(e.code, e.name, JSON.stringify(e.attrs), JSON.stringify(e.ports), e.sort);
      }
    });
    tx(list);
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级内置物性关联式·密度/比热/粘度（property_correlations，pack_id='builtin'）。
 *
 * 补齐 seedBuiltinPropCorrelations（仅蒸气压 psat）之外的常用物性，作为 CoolProp 不可用时的
 * 回退源（propLookupFromCorrelationsOnly 已扩展返回 rho/mu/cp）：
 *   - 密度 rho(T) [kg/m³]：polynomial（常压液相，coeffs 升幂；25℃ 标准值 + 热膨胀系数构造）
 *   - 比热 cp(T)  [kJ/(kg·K)]：polynomial（常压液相，弱温度依赖）
 *   - 粘度 mu(T)  [mPa·s]：vogel（ln μ = A + B/(C+T)；粘度近指数衰减，多项式会发散故用 Vogel）
 * ⚠ 工程近似：系数均按常压液相在标注温域（params.x_min/x_max 或 T_min/T_max）内有效，
 *   超域求值器返回 null（区间守卫，安全不外推）；精确值仍优先走 CoolProp。
 * 幂等：按 (fluid, output_property, pack_id='builtin') 去重，已存在或用户自建同物性即跳过。
 */
function seedBuiltinPropProperties(database: Database.Database): void {
  try {
    type Row = { name: string; fluid: string; out: 'rho' | 'cp' | 'mu'; ftype: 'polynomial' | 'vogel'; unit: string; params: object; tmin: number; tmax: number };
    // polynomial 行：params 含 coeffs + x_min/x_max（求值器按 x=温度做区间守卫）
    const P = (name: string, fluid: string, out: 'rho' | 'cp', unit: string, coeffs: number[], tmin: number, tmax: number): Row =>
      ({ name, fluid, out, ftype: 'polynomial', unit, params: { coeffs, x_min: tmin, x_max: tmax }, tmin, tmax });
    // vogel 行：params 含 A/B/C + T_min/T_max
    const V = (name: string, fluid: string, A: number, B: number, C: number, tmin: number, tmax: number): Row =>
      ({ name, fluid, out: 'mu', ftype: 'vogel', unit: 'mPa·s', params: { A, B, C, T_min: tmin, T_max: tmax }, tmin, tmax });
    const rows: Row[] = [
      // ── 密度 ρ(T) [kg/m³] ───────────────────────────────────────────────────
      P('水 液相密度', 'Water', 'rho', 'kg/m³', [1000.2, -0.0507, -0.00345], 0, 90),
      P('甲醇 液相密度', 'Methanol', 'rho', 'kg/m³', [809.5, -0.92], 0, 60),
      P('乙醇 液相密度', 'Ethanol', 'rho', 'kg/m³', [806.2, -0.84], 0, 70),
      P('丙酮 液相密度', 'Acetone', 'rho', 'kg/m³', [812.0, -1.10], 0, 55),
      P('苯 液相密度', 'Benzene', 'rho', 'kg/m³', [900.0, -1.06], 8, 80),
      P('甲苯 液相密度', 'Toluene', 'rho', 'kg/m³', [885.3, -0.92], 0, 110),
      P('正己烷 液相密度', 'n-Hexane', 'rho', 'kg/m³', [679.6, -0.99], 0, 60),
      P('正庚烷 液相密度', 'n-Heptane', 'rho', 'kg/m³', [702.0, -0.90], 0, 95),
      P('乙二醇 液相密度', 'EthyleneGlycol', 'rho', 'kg/m³', [1125.1, -0.62], 10, 100),
      // ── 比热 cp(T) [kJ/(kg·K)] ──────────────────────────────────────────────
      P('水 液相比热', 'Water', 'cp', 'kJ/(kg·K)', [4.18], 0, 100),
      P('甲醇 液相比热', 'Methanol', 'cp', 'kJ/(kg·K)', [2.46, 0.0028], 0, 60),
      P('乙醇 液相比热', 'Ethanol', 'cp', 'kJ/(kg·K)', [2.357, 0.0033], 0, 70),
      P('丙酮 液相比热', 'Acetone', 'cp', 'kJ/(kg·K)', [2.088, 0.0029], 0, 55),
      P('苯 液相比热', 'Benzene', 'cp', 'kJ/(kg·K)', [1.681, 0.0024], 8, 80),
      P('甲苯 液相比热', 'Toluene', 'cp', 'kJ/(kg·K)', [1.649, 0.0024], 0, 110),
      P('正己烷 液相比热', 'n-Hexane', 'cp', 'kJ/(kg·K)', [2.168, 0.0037], 0, 60),
      P('正庚烷 液相比热', 'n-Heptane', 'cp', 'kJ/(kg·K)', [2.150, 0.0036], 0, 95),
      P('乙二醇 液相比热', 'EthyleneGlycol', 'cp', 'kJ/(kg·K)', [2.305, 0.0042], 10, 100),
      // ── 粘度 μ(T) [mPa·s]（Vogel，逐条校验过实测值） ──────────────────────────
      V('水 液相粘度(Vogel)', 'Water', -3.7188, 578.919, 137.546, 0, 100),
      V('乙醇 液相粘度(Vogel)', 'Ethanol', -6.789, 2467, 333.9, 0, 70),
      V('乙二醇 液相粘度(Vogel)', 'EthyleneGlycol', -3.457, 917.4, 121.1, 0, 100),
    ];
    const exists = database.prepare(
      `SELECT 1 FROM property_correlations WHERE lower(fluid)=lower(?) AND lower(output_property)=lower(?) AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO property_correlations (name, formula_type, params_json, valid_range_json, fluid, output_property, unit, pack_id, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'builtin', 1)`
    );
    const tx = database.transaction((list: Row[]) => {
      for (const r of list) {
        if (exists.get(r.fluid, r.out)) continue;
        const range = JSON.stringify({ T_min_C: r.tmin, T_max_C: r.tmax });
        ins.run(r.name, r.ftype, JSON.stringify(r.params), range, r.fluid, r.out, r.unit);
      }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}

// ── 平台级基准数据 seed 已抽出至 ./db-seeds-platform（2026-07-01）───────────────
// seedSubstanceSafetyProps / seedUnitConversions / seedUnits / seedSubstanceMolarMass /
// seedFieldTypeDimensions（+ 私有 normUnitCode）整簇为自包含函数（只吃 database 参数），
// 已移出以缩减本文件体积。经本文件顶部 import + re-export 保持既有 import 路径与内部调用点不变。

/**
 * P0-#2：把任务归属键从 creator_name(=display_name) 回填为稳定主键 creator_user_id。
 *
 * 策略（与立项文档 §4.2 一致）：仅当 creator_name 在 users.display_name 中**唯一**匹配
 * 时回填；多义（同名多人）或无匹配（如历史 'system' / 污染数据）一律保持 NULL。
 * NULL 语义 = 无主任务 = 仅 admin 可见（assertTaskAccess 对 operator fail-closed）。
 * 仅更新 creator_user_id IS NULL 的行，幂等可重跑；后续若补建了匹配用户会在下次启动
 * 自动晚绑定。写一条审计 OWNERSHIP_BACKFILL_DONE 供追溯（仅在本次有实际回填时）。
 */
export function backfillTaskCreatorUserId(database: Database.Database): void {
  try {
    const cols = database.prepare(`PRAGMA table_info(analysis_tasks)`).all() as Array<{ name: string }>;
    if (!cols.some(c => c.name === 'creator_user_id')) return; // 列尚不存在（极早期库），跳过

    const backfillOne = (table: string): number => {
      const res = database.prepare(`
        UPDATE ${table}
        SET creator_user_id = (
          SELECT u.id FROM users u WHERE u.display_name = ${table}.creator_name
        )
        WHERE creator_user_id IS NULL
          AND (SELECT COUNT(*) FROM users u2 WHERE u2.display_name = ${table}.creator_name) = 1
      `).run();
      return res.changes;
    };

    const n1 = backfillOne('analysis_tasks');
    const n2 = backfillOne('analysis_tasks_archive');

    if (n1 + n2 > 0) {
      // 统计仍无主（NULL）的任务数，便于追溯
      const nullMain = (database.prepare(
        `SELECT COUNT(*) AS n FROM analysis_tasks WHERE creator_user_id IS NULL`
      ).get() as { n: number }).n;
      try {
        database.prepare(`
          INSERT INTO audit_logs (action_code, action_target_type, action_target_id, operator_name, detail_json, created_at)
          VALUES ('OWNERSHIP_BACKFILL_DONE', 'system', NULL, '系统', ?, datetime('now'))
        `).run(JSON.stringify({ backfilled_tasks: n1, backfilled_archive: n2, remaining_unowned_tasks: nullMain }));
      } catch { /* 审计表结构异常不阻断启动 */ }
      console.log(`[DB] P0-#2 归属回填：tasks=${n1} archive=${n2}，仍无主 tasks=${nullMain}`);
    }
  } catch (e) {
    // 回填失败不阻断启动（归属判定对 NULL 已 fail-closed，安全）
    console.warn('[DB] backfillTaskCreatorUserId 失败（不阻断启动）:', (e as Error).message);
  }
}

function migrateOldTables(database: Database.Database): void {
  const tableExists = (tableName: string): boolean => {
    const row = database.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
    ).get(tableName);
    return !!row;
  };

  const columnExists = (tableName: string, columnName: string): boolean => {
    const rows = database.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
    return rows.some(r => r.name === columnName);
  };

  if (tableExists('task_field_mappings') && !columnExists('task_field_mappings', 'external_call_id')) {
    database.exec(`DROP TABLE IF EXISTS task_field_mappings`);
  }

  if (!tableExists('desensitization_strategy_templates')) {
    // new table, will be created by CREATE TABLE IF NOT EXISTS
  }

  const migrations = [
    'ALTER TABLE process_metric_definitions ADD COLUMN safe_range_min REAL',
    'ALTER TABLE process_metric_definitions ADD COLUMN safe_range_max REAL',
    'ALTER TABLE process_metric_definitions ADD COLUMN constraint_type TEXT DEFAULT \'soft\'',
    'ALTER TABLE process_metric_definitions ADD COLUMN unit_type_group TEXT',
    'ALTER TABLE task_process_metric_values ADD COLUMN cpk REAL',
    'ALTER TABLE task_process_metric_values ADD COLUMN exceed_duration_minutes REAL',
    'ALTER TABLE task_process_metric_values ADD COLUMN process_state TEXT',
    'ALTER TABLE task_stage_result_values ADD COLUMN sample_process_state TEXT',
    'ALTER TABLE task_stage_result_values ADD COLUMN sample_time_minutes REAL',
    // 软归档字段：is_archived=1 时从活跃列表隐藏，支持随时恢复
    'ALTER TABLE analysis_tasks ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE analysis_tasks ADD COLUMN archived_at TEXT',
    'ALTER TABLE analysis_tasks ADD COLUMN pre_archive_status TEXT',
    // 分析完成时间：模型调用完成进入 result_generated 状态时记录
    'ALTER TABLE analysis_tasks ADD COLUMN analysis_completed_at TEXT',
    // 回填：对 analysis_completed_at 为 NULL 但已处于分析完成后状态的历史任务，
    // 用 updated_at 作近似值（updated_at 与 analysis_completed_at 在同一事务内设置，误差极小）
    `UPDATE analysis_tasks SET analysis_completed_at = updated_at
     WHERE analysis_completed_at IS NULL
       AND task_status IN ('result_generated','awaiting_expert_decision','decision_finalized',
                           'awaiting_feedback','feedback_completed','reviewing',
                           'review_completed','archived')`,

    // ── 字段元数据扩展：支持多级脱敏匹配 ────────────────────────────────
    // process_metric_definitions（工序过程指标）
    'ALTER TABLE process_metric_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE process_metric_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE process_metric_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',
    // raw_material_metric_definitions（原料指标）
    'ALTER TABLE raw_material_metric_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE raw_material_metric_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE raw_material_metric_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',
    // stage_result_definitions（中间检测结果）
    'ALTER TABLE stage_result_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE stage_result_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE stage_result_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',
    // product_quality_metric_definitions（成品质量指标）
    'ALTER TABLE product_quality_metric_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE product_quality_metric_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE product_quality_metric_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',

    // F10②：raw_material_catalog_metrics 新增 enabled + description 字段
    'ALTER TABLE raw_material_catalog_metrics ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE raw_material_catalog_metrics ADD COLUMN description TEXT',

    // F6：策略模板按任务类型激活映射表
    `CREATE TABLE IF NOT EXISTS strategy_template_activations (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      task_type    TEXT NOT NULL UNIQUE,
      template_id  INTEGER NOT NULL,
      activated_at TEXT NOT NULL DEFAULT (datetime('now')),
      activated_by TEXT,
      FOREIGN KEY (template_id) REFERENCES desensitization_strategy_templates(id) ON DELETE CASCADE
    )`,
    'CREATE INDEX IF NOT EXISTS idx_sta_task_type ON strategy_template_activations(task_type)',

    // ── desensitization_rules 扩展：支持多级匹配模式 ─────────────────────
    // match_mode: field_exact | standard_type | sensitivity | category_default | system_default
    // 现有规则默认 field_exact，行为与改动前完全一致
    'ALTER TABLE desensitization_rules ADD COLUMN match_mode TEXT DEFAULT \'field_exact\'',
    // 当 match_mode = standard_type 时，用此字段匹配（如 temperature/pressure/purity）
    'ALTER TABLE desensitization_rules ADD COLUMN match_standard_type TEXT',
    // 当 match_mode = sensitivity 时，用此字段匹配（如 low/medium/high/critical）
    'ALTER TABLE desensitization_rules ADD COLUMN match_sensitivity_level TEXT',

    // ── 标准字段模板库 ────────────────────────────────────────────
    `CREATE TABLE IF NOT EXISTS standard_field_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_name TEXT NOT NULL,
      standard_field_type TEXT NOT NULL,
      sensitivity_level TEXT NOT NULL DEFAULT 'medium',
      default_unit TEXT,
      description TEXT,
      typical_range_min REAL,
      typical_range_max REAL
    )`,

    // ── V2.0 P1-T7：字段分级矩阵 ────────────────────────────────────────
    // classification: A=必须可逆（restore 白名单） / B=仅标签（保留脱敏代号） / C=永不外发
    // restore_whitelist: 是否允许 pipelineRestore() 还原（1=允许，0=不允许）
    // external_send_allowed: 是否允许外发给大模型（C类强制0）
    `CREATE TABLE IF NOT EXISTS field_classification (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL UNIQUE,
      field_category TEXT NOT NULL DEFAULT 'process_metric',
      classification TEXT NOT NULL DEFAULT 'B',
      restore_whitelist INTEGER NOT NULL DEFAULT 0,
      external_send_allowed INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_field_classification_code ON field_classification(field_code)`,
    // T10 逐字段恢复审计表
    `CREATE TABLE IF NOT EXISTS restore_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      snapshot_id TEXT,
      field_code TEXT NOT NULL,
      restore_mode TEXT NOT NULL,
      operator_name TEXT NOT NULL DEFAULT '系统',
      restored_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_restore_audit_task ON restore_audit_logs(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_restore_audit_field ON restore_audit_logs(field_code)`,

    // ── V2.0 P2-T2：综合可信度评分 ─────────────────────────────────────────
    // confidence_score: 0-1 数值，综合 OOD 状态 + 预测区间宽度 + SHAP 集中度
    // 保留原有 confidence_level（high/medium/low）字段，两者并存
    'ALTER TABLE recommendations ADD COLUMN confidence_score REAL',

    // ── ADV-1：5 维 TrustScore 几何平均 ──────────────────────────────────────
    // trust_score: 5 维加权几何平均（OOD+区间+SHAP+物理+反馈），范围 [0,1]
    // trust_score_breakdown_json: 各维度明细 JSON（d1_ood/d2_interval/d3_shap/d4_physics/d5_feedback）
    'ALTER TABLE recommendations ADD COLUMN trust_score REAL',
    'ALTER TABLE recommendations ADD COLUMN trust_score_breakdown_json TEXT',

    // ── V2.0 P2-T7：结构化驳回原因 ─────────────────────────────────────────
    // rejection_tags_json: 多级驳回标签数组的 JSON 字符串（驳回时强制非空）
    'ALTER TABLE recommendations ADD COLUMN rejection_tags_json TEXT',

    // ── V2.0 P2-T9：反馈样本权重分层 ───────────────────────────────────────
    // sample_class: A（全采纳/正样本）/ B（混合/部分采纳）/ C（全驳回/负样本）
    // sample_weight: 训练权重（A=1.0, B=0.5, C=2.0），由 completeReview() 自动写入
    'ALTER TABLE execution_feedbacks ADD COLUMN sample_class TEXT',
    'ALTER TABLE execution_feedbacks ADD COLUMN sample_weight REAL',

    // ── V2.0 P2-T5：分析快照机制 ────────────────────────────────────────────
    // 每次 callExternalModel() 生成一条快照，用于追溯当时的版本状态
    `CREATE TABLE IF NOT EXISTS decision_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id TEXT NOT NULL UNIQUE,
      task_id INTEGER NOT NULL,
      desens_version TEXT,
      prompt_template_code TEXT,
      prompt_version_no INTEGER,
      rule_version TEXT,
      ml_model_version TEXT,
      ood_status TEXT,
      confidence_score REAL,
      raw_input_hash TEXT,
      physics_corrected_value REAL,
      triggered_rules TEXT,
      llm_explanation TEXT,
      diagnosis_json TEXT,
      tool_trace_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_decision_snapshots_task ON decision_snapshots(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_decision_snapshots_snapshot ON decision_snapshots(snapshot_id)`,

    // ── DR-8（Phase 4）：贝叶斯 BBN 因果边条件概率表 ───────────────────────
    // 规范来源：深度执行版 §四.2 + 架构书 §2.3.2 "贝叶斯 DAG 因果引擎"
    // 每次专家驳回后通过 Laplace 平滑增量更新，实现"越用越像老总工"的特征
    `CREATE TABLE IF NOT EXISTS causal_edges (
      parent       VARCHAR(64) NOT NULL,          -- 父节点（如 '设备限制'、'传感器漂移'）
      child        VARCHAR(64) NOT NULL,           -- 子节点（如 '物理损坏'、'温度异常'）
      p_value      REAL NOT NULL DEFAULT 0.5,     -- 条件概率权重 P(child|parent)
      sample_count INTEGER NOT NULL DEFAULT 0,    -- 累积观测次数
      edge_type    TEXT DEFAULT 'inferred',       -- 'initial'（P&ID 导入）/ 'inferred'（PC 算法）
      updated_at   DATETIME DEFAULT (datetime('now')),
      PRIMARY KEY (parent, child)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_causal_edges_parent ON causal_edges(parent)`,
    `CREATE INDEX IF NOT EXISTS idx_causal_edges_child ON causal_edges(child)`,

    // ── DR-7（Phase 4）：decision_snapshots 缺失字段补全 ────────────────────
    // 规范来源：深度执行版 §一.A.1 "决策链快照表" DDL
    // 补充 4 个规范书要求的字段，构建不可篡改的完整证据链
    `ALTER TABLE decision_snapshots ADD COLUMN raw_input_hash TEXT`,
    `ALTER TABLE decision_snapshots ADD COLUMN physics_corrected_value REAL`,
    `ALTER TABLE decision_snapshots ADD COLUMN triggered_rules TEXT`,
    `ALTER TABLE decision_snapshots ADD COLUMN llm_explanation TEXT`,

    // ── DR-1（Phase 4）：跨任务持久 FPE UUID 锚点映射表 ────────────────────
    // 规范来源：深度执行版 §二.A "FPE 格式保留加密映射表"
    // 与 task_field_mappings（按任务隔离）不同，此表全局共享，保证同一设备位号
    // 在不同任务中始终映射为同一 FPE 密文，支持跨任务归档溯源
    `CREATE TABLE IF NOT EXISTS desens_uuid_map (
      uuid_anchor VARCHAR(64) PRIMARY KEY,     -- FPE 输出密文，如 'X-AB-4819-Y'
      raw_value   VARCHAR(128) NOT NULL,       -- 真实原始值，如 'R-102A'
      fpe_cipher  VARCHAR(128) NOT NULL,       -- 与 uuid_anchor 一致（规范书冗余字段）
      created_at  DATETIME DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_desens_map_raw ON desens_uuid_map(raw_value)`,

    // ── DR-2（Phase 4）：绝对物理极值沙箱表（Double-Gatekeeper 强依赖）────
    // 规范来源：深度执行版 §一.B.2 DDL + §三.1 DimensionlessTransformer
    // 与 process_metric_definitions 中的设计值不同，此表存储设备/物质的绝对安全极限
    // Buckingham π 公式和 Double-Gatekeeper restore 拦截均从此表读取极值
    `CREATE TABLE IF NOT EXISTS industrial_limits (
      param_code  VARCHAR(32) PRIMARY KEY,     -- 与 field_code 对应，如 'TEMP_REACT_01'
      param_name  VARCHAR(64) NOT NULL,        -- 可读名称，如 '一号反应器温度'
      min_value   REAL NOT NULL,               -- 物理极限下界（绝对安全最低值）
      max_value   REAL NOT NULL,               -- 物理极限上界（绝对安全最高值）
      unit        VARCHAR(16),                 -- 物理单位，如 '℃'、'MPa'、'kg/h'
      enabled     INTEGER NOT NULL DEFAULT 1,  -- 问题#9：启用/禁用（禁用=对脱敏网关视同未配置，回退历史统计）
      updated_at  DATETIME DEFAULT (datetime('now')),
      pack_id     TEXT                          -- G0：行业包来源标记
    )`,

    // ── Phase 5.1（CogniGraph）：工艺拓扑图谱节点表 ─────────────────────────
    // 与现有六层 JSON 数据表双轨并行，旧表不删除，渐进迁移
    // node_type: reactor/tank/heat-exchanger/pump/valve/sensor/unit
    // z 坐标用于液压头单调性验证（Phase 5.4 物理验证器）
    // linked_field_code: 可选关联到 field_classification.field_code（同一物理位置的工艺指标）
    `CREATE TABLE IF NOT EXISTS cp_graph_nodes (
      node_id      TEXT PRIMARY KEY,                           -- UUID
      node_type    TEXT NOT NULL DEFAULT 'unit',              -- 节点类型
      display_name TEXT NOT NULL,                              -- 可读名称，如 '一号反应器'
      x            REAL NOT NULL DEFAULT 0,                   -- 画布 X 坐标（像素）
      y            REAL NOT NULL DEFAULT 0,                   -- 画布 Y 坐标（像素）
      z            REAL NOT NULL DEFAULT 0,                   -- 高程（米），用于液压头验证
      physical_constraints_json TEXT,                         -- 物理约束 JSON，如 {"max_temp":250}
      unit         VARCHAR(16),                               -- 主要工程单位（辅助标注）
      linked_field_code TEXT,                                 -- 关联 field_code（可选）
      node_code    TEXT,                                       -- 物理位号，如 R-101、T-201
      parent_area_code TEXT,                                   -- 区域归属（软属性，UI 过滤分组用）
      health_baseline_at TEXT,                                 -- P0-A3：上次烧焦/检修完成时刻（运行时长=now-此值）
      cumulative_throughput REAL,                              -- P0-A3：累计处理量（吨，可选人工维护）
      equipment_class TEXT,                                    -- P0-A1：设备类目（→ equipment_class_defs.class_code，NULL=未分类）
      class_attrs_json TEXT,                                   -- P0-A1：设备类属性实例值 JSON {key: value}
      is_active    INTEGER NOT NULL DEFAULT 1,               -- 软删除标记（0=已删除）
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_type ON cp_graph_nodes(node_type)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_active ON cp_graph_nodes(is_active)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_field ON cp_graph_nodes(linked_field_code)`,

    // ── Phase 5.1（CogniGraph）：工艺拓扑图谱边表 ────────────────────────────
    // edge_type: material（物料流）/ energy（能量流）/ signal（信号流）
    // is_feedback_loop: 标记反馈回路（Phase 5.4 液压头验证器特殊处理）
    `CREATE TABLE IF NOT EXISTS cp_graph_edges (
      edge_id      TEXT PRIMARY KEY,                           -- UUID
      from_node    TEXT NOT NULL,                              -- 源节点 node_id
      to_node      TEXT NOT NULL,                              -- 目标节点 node_id
      edge_type    TEXT NOT NULL DEFAULT 'material',          -- 边类型
      flow_quantity REAL,                                     -- 设计流量值（数值）
      flow_unit    TEXT,                                       -- 流量单位，如 'kg/h'
      design_params_json TEXT,                                -- 其他设计参数 JSON
      medium       TEXT,                                       -- 介质名称，如 高压氢气、循环水
      design_pressure REAL,                                   -- 额定操作压力（MPa）
      design_temperature REAL,                                -- 额定操作温度（°C）
      is_feedback_loop INTEGER NOT NULL DEFAULT 0,           -- 是否为反馈回路（1=是）
      from_port    TEXT,                                     -- P0-A2：源节点端口（枚举来自 equipment_class_defs.ports_json）
      to_port      TEXT,                                     -- P0-A2：目标节点端口
      linked_flow_field_code TEXT,                           -- P0-D4：边绑定的流量字段（任务中该字段 actual_value=本边实际流量，DVR 衡算校正用）
      is_active    INTEGER NOT NULL DEFAULT 1,               -- 软删除标记
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (from_node) REFERENCES cp_graph_nodes(node_id),
      FOREIGN KEY (to_node) REFERENCES cp_graph_nodes(node_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_edges_from ON cp_graph_edges(from_node)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_edges_to ON cp_graph_edges(to_node)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_edges_active ON cp_graph_edges(is_active)`,

    // ── Phase 8-T1（V3.0）：图谱 Schema 精化 ────────────────────────────────
    // cp_graph_nodes 补全：物理位号 + 区域归属软属性
    `ALTER TABLE cp_graph_nodes ADD COLUMN node_code TEXT`,           // 物理位号，如 R-101、T-201
    `ALTER TABLE cp_graph_nodes ADD COLUMN parent_area_code TEXT`,    // 区域归属（软属性，UI 过滤分组用）
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_code ON cp_graph_nodes(node_code)`,
    // cp_graph_edges 补全：介质 + 设计压力 + 设计温度（从 design_params_json 提升为独立列）
    `ALTER TABLE cp_graph_edges ADD COLUMN medium TEXT`,              // 介质名称，如 高压氢气、循环水
    `ALTER TABLE cp_graph_edges ADD COLUMN design_pressure REAL`,     // 额定操作压力（MPa）
    `ALTER TABLE cp_graph_edges ADD COLUMN design_temperature REAL`,  // 额定操作温度（°C）

    // ── Phase 8-T2（V3.0）：四维时空时序切片 ───────────────────────────────────
    // 在工艺参数值表追加 T-2/T-1/T₀ 历史切片 + 采样间隔 + 操作员趋势判断标签
    // current_value: T₀ 当前值（等同于旧 value_number，提供命名别名语义）
    // value_t_minus_1: T-1 时刻值（默认 2 小时前，由 sample_interval_mins 定义）
    // value_t_minus_2: T-2 时刻值（默认 4 小时前）
    // operator_trend_tag: 操作员判断趋势（RAPID_UP/SLOW_UP/STABLE/SLOW_DOWN/RAPID_DOWN）
    `ALTER TABLE task_process_metric_values ADD COLUMN current_value REAL`,
    `ALTER TABLE task_process_metric_values ADD COLUMN value_t_minus_1 REAL`,
    `ALTER TABLE task_process_metric_values ADD COLUMN value_t_minus_2 REAL`,
    `ALTER TABLE task_process_metric_values ADD COLUMN sample_interval_mins INTEGER DEFAULT 120`,
    `ALTER TABLE task_process_metric_values ADD COLUMN operator_trend_tag TEXT`,

    // ── ADV-4：K-Means 工况分群标签缓存表 ──────────────────────────────────
    // 记录每次预测时路由到的工况簇，用于离线回溯和分布分析
    // feature_hash: 输入特征向量的 MD5 指纹（区分不同工况组合）
    // cluster_id: 归属簇编号（0-based）
    // distance_to_center: 特征点到簇中心的欧氏距离（标准化空间）
    `CREATE TABLE IF NOT EXISTS cp_cluster_labels (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      feature_hash       TEXT NOT NULL,
      cluster_id         INTEGER NOT NULL,
      distance_to_center REAL,
      n_clusters_total   INTEGER NOT NULL,
      assigned_at        TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cplabel_hash ON cp_cluster_labels(feature_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_cplabel_cluster ON cp_cluster_labels(cluster_id)`,

    // ── ADV-5：特征谱系表 ────────────────────────────────────────────────────
    // 记录每个特征字段的来源、变换方式和适用版本，供模型解释性分析
    // source_table: 原始来源表名（如 task_process_metric_values）
    // transformation: 特征工程变换描述（如 'lag_1'、'rolling_mean_3'、'raw'）
    // model_version_range: 该特征生效的 ML 模型版本区间，JSON {from, to}
    // deprecated_at: 若非空表示该特征已废弃（不影响旧模型历史）
    `CREATE TABLE IF NOT EXISTS feature_lineage (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      feature_code        TEXT NOT NULL UNIQUE,
      feature_name        TEXT NOT NULL,
      source_table        TEXT NOT NULL,
      transformation      TEXT NOT NULL DEFAULT 'raw',
      added_at            TEXT NOT NULL DEFAULT (datetime('now')),
      deprecated_at       TEXT,
      model_version_range TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_feature_lineage_code ON feature_lineage(feature_code)`,

    // ── Phase 11-T3（V3.0）：ISA-101 物理拦截字段落库 ───────────────────────
    // block_reason: 物理验证拦截原因（如 HYDRAULIC_HEAD_VIOLATION / MASS_BALANCE_VIOLATION）
    //   为空表示已通过校验（P4 状态），非空表示被拦截（P1 状态）
    // physics_check_passed: NULL=无图谱模式不展示卡，1=通过（P4 蓝边灰卡），0=被拦截（P1 红光卡）
    // 注意：原迁移用 DEFAULT 1，导致历史记录误触 P4；下方 fixup 更正旧数据
    `ALTER TABLE recommendations ADD COLUMN block_reason TEXT`,
    `ALTER TABLE recommendations ADD COLUMN physics_check_passed INTEGER`,
    // Fixup：将因旧 DEFAULT 1 被误设为 1 的非图谱建议（无 GR- 前缀、无 block_reason）清零为 NULL
    `UPDATE recommendations SET physics_check_passed = NULL WHERE physics_check_passed = 1 AND block_reason IS NULL AND recommendation_code NOT LIKE 'GR-%'`,

    // ══════════════════════════════════════════════════════════════════════
    // Phase 8 Stage 0 — 全局契约层（GD-1~7）五张新表
    // 设计文档：PHASE8_DESIGN.md（冻结版）
    // 非破坏：全部 CREATE TABLE IF NOT EXISTS；不 ALTER 任何现有表
    // ══════════════════════════════════════════════════════════════════════

    // ── T1：ai_routing_config（GD-3 路由策略=数据）──────────────────────────
    // 单活动行（config_key='active'），所有路由决策在代码外可配。
    // policy: cloud_only（现状默认） | local_only | hybrid
    // 无 local provider 注册时 effectivePolicy() 强制返回 cloud_only（代码层守卫）。
    `CREATE TABLE IF NOT EXISTS ai_routing_config (
      id                              INTEGER PRIMARY KEY AUTOINCREMENT,
      config_key                      TEXT NOT NULL UNIQUE DEFAULT 'active',
      policy                          TEXT NOT NULL DEFAULT 'cloud_only',
      trust_escalation_threshold      REAL NOT NULL DEFAULT 0.60,
      confidence_escalation_threshold REAL NOT NULL DEFAULT 0.50,
      ood_escalation_states           TEXT NOT NULL DEFAULT 'out_of_dist',
      escalate_on_rule_violation      INTEGER NOT NULL DEFAULT 1,
      interactive_provider_id         TEXT,
      deep_provider_id                TEXT,
      cloud_provider_id               TEXT,
      require_outbound_approval       INTEGER NOT NULL DEFAULT 1,
      local_timeout_ms                INTEGER NOT NULL DEFAULT 120000,
      call_mode                       TEXT NOT NULL DEFAULT 'single',
      tool_loop_enabled               INTEGER NOT NULL DEFAULT 0,
      updated_at                      DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_by                      TEXT
    )`,

    // ── T2：local_knowledge_docs（本地上下文层：SOP/HAZOP 全文等）────────────
    // is_local_only 恒为 1：绝不外发、永不进脱敏管道。
    // vector_id 为 Python RAG 向量库的引用（corpus_uuid 或自定义 ID）。
    `CREATE TABLE IF NOT EXISTS local_knowledge_docs (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_uuid            TEXT NOT NULL UNIQUE,
      doc_type            TEXT NOT NULL,
      title               TEXT NOT NULL,
      content_full        TEXT NOT NULL,
      related_device_codes TEXT,
      related_field_codes TEXT,
      vector_id           TEXT,
      is_local_only       INTEGER NOT NULL DEFAULT 1,
      doc_class           TEXT NOT NULL DEFAULT 'plant_doc', -- G9: plant_doc=本厂资料(SOP/HAZOP/事故复盘) | industry_ref=行业参考(手册/设计规范/标准)
      citation_label      TEXT,                              -- G9: 引用标注文字（"[1] GB/T 1234"），供建议卡脚注
      created_at          DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at          DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_uuid   ON local_knowledge_docs(doc_uuid)`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_type   ON local_knowledge_docs(doc_type)`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_vector ON local_knowledge_docs(vector_id)`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_class  ON local_knowledge_docs(doc_class)`,

    // ── T3：outbound_security_audits（GD-2 脱敏安全闸 + 独立出站审批）────────
    // 独立出站审批机制（非 Capability Token）：pending→approved→sent→completed。
    // 状态机守卫：cloud 发送前必须 consume(approval_uuid).allowed===true；
    //   超过 expires_at 的 approved 单视为 expired，需重新 prepare。
    // system_sign = sha256(决策内容)，实现系统侧双签；operator_approved 是人工侧签。
    // desens_field_map_json = [{real_label,alias,class}] 快照，供审批弹窗展示。
    `CREATE TABLE IF NOT EXISTS outbound_security_audits (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      approval_uuid           TEXT NOT NULL UNIQUE,
      task_id                 INTEGER NOT NULL,
      snapshot_id             TEXT,
      target_provider_id      TEXT NOT NULL,
      target_provider_type    TEXT NOT NULL DEFAULT 'cloud',
      target_endpoint         TEXT,
      desensitization_required INTEGER NOT NULL DEFAULT 1,
      desensitization_applied  INTEGER NOT NULL DEFAULT 0,
      field_total_count        INTEGER,
      field_a_count            INTEGER,
      field_b_count            INTEGER,
      field_c_blocked_count    INTEGER,
      desens_field_map_json    TEXT,
      payload_hash             TEXT NOT NULL,
      payload_token_estimate   INTEGER,
      payload_cost_estimate    REAL,
      skeleton_included        INTEGER NOT NULL DEFAULT 0,
      skeleton_text            TEXT,
      escalation_reason        TEXT,
      escalation_detail_json   TEXT,
      system_sign              TEXT NOT NULL,
      status                   TEXT NOT NULL DEFAULT 'pending',
      operator_name            TEXT,
      operator_approved        INTEGER,
      approval_at              DATETIME,
      approval_note            TEXT,
      sent_at                  DATETIME,
      send_result              TEXT,
      expires_at               DATETIME,
      created_at               DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_outbound_audit_task   ON outbound_security_audits(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_outbound_audit_status ON outbound_security_audits(status)`,
    `CREATE INDEX IF NOT EXISTS idx_outbound_audit_uuid   ON outbound_security_audits(approval_uuid)`,

    // ── T4：distillation_corpus（GD-4 反哺语料超集）────────────────────────────
    // 一张表同时服务 RAG / Few-Shot / SFT / DPO 四种下游，用途位图标记。
    // 从第一天全保真采集（CoT / 偏好对 / 脱敏态 / 血缘），将来微调零字段缺失。
    // contains_raw_check：系统自动扫描疑似原始敏感词（应为0；>0 需人工复核后才可训练）。
    // validated：经人工审核，可进入训练集。
    // rule_vector_id = corpus_uuid，指向 Python 向量库（向量与明文分离）。
    `CREATE TABLE IF NOT EXISTS distillation_corpus (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      corpus_uuid             TEXT NOT NULL UNIQUE,
      task_id                 INTEGER,
      snapshot_id             TEXT,
      outbound_approval_uuid  TEXT,
      usable_for_rag          INTEGER NOT NULL DEFAULT 0,
      usable_for_fewshot      INTEGER NOT NULL DEFAULT 0,
      usable_for_sft          INTEGER NOT NULL DEFAULT 0,
      usable_for_dpo          INTEGER NOT NULL DEFAULT 0,
      system_prompt           TEXT,
      desensitized_prompt     TEXT,
      logic_skeleton          TEXT,
      cloud_response_full     TEXT,
      cloud_cot               TEXT,
      candidate_a             TEXT,
      candidate_b             TEXT,
      preferred_label         TEXT,
      preference_reason       TEXT,
      preference_judge        TEXT,
      distilled_rule          TEXT,
      rule_vector_id          TEXT,
      rule_category           TEXT,
      fewshot_question        TEXT,
      fewshot_answer          TEXT,
      fewshot_task_type       TEXT,
      cloud_model_id          TEXT,
      cloud_model_version     TEXT,
      local_model_id          TEXT,
      local_model_version     TEXT,
      prompt_template_code    TEXT,
      prompt_version_no       INTEGER,
      desens_state            TEXT NOT NULL DEFAULT 'desensitized',
      contains_raw_check      INTEGER NOT NULL DEFAULT 0,
      quality_score           REAL,
      validated               INTEGER NOT NULL DEFAULT 0,
      validated_by            TEXT,
      validated_at            DATETIME,
      task_type               TEXT,
      call_stage              TEXT DEFAULT 'single',
      feature_vector_json     TEXT,                -- P5-2：源任务过程参数归一化余弦向量 {field_code: normalized_value}
      created_at              DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_uuid    ON distillation_corpus(corpus_uuid)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_task    ON distillation_corpus(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_sft     ON distillation_corpus(usable_for_sft, validated)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_dpo     ON distillation_corpus(usable_for_dpo, validated)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_rag     ON distillation_corpus(usable_for_rag)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_vector  ON distillation_corpus(rule_vector_id)`,

    // ── T5：ai_inference_lineage（GD-5 模型血缘）─────────────────────────────
    // 与 decision_snapshots 互补不重复：
    //   snapshots  记"用了哪个模板/规则/ML 版本"
    //   lineage    记"走了哪条路由、哪些大脑、是否升级、谁产出最终结果"
    // 两者经 snapshot_id 关联。
    // route_path_json = ["xgboost","local_llm","cloud_llm"]（执行顺序）
    // brains_used_json = [{model_id, version, kind, trust_score}]（所有参与大脑）
    `CREATE TABLE IF NOT EXISTS ai_inference_lineage (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id                 INTEGER NOT NULL,
      snapshot_id             TEXT,
      recommendation_id       INTEGER,
      routing_mode            TEXT NOT NULL,
      route_path_json         TEXT,
      brains_used_json        TEXT,
      final_brain             TEXT,
      escalated               INTEGER NOT NULL DEFAULT 0,
      escalation_reason       TEXT,
      outbound_approval_uuid  TEXT,
      desens_state            TEXT,
      total_latency_ms        INTEGER,
      created_at              DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_lineage_task ON ai_inference_lineage(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_lineage_snap ON ai_inference_lineage(snapshot_id)`,
    `CREATE INDEX IF NOT EXISTS idx_lineage_rec  ON ai_inference_lineage(recommendation_id)`,

    // ══════════════════════════════════════════════════════════════════════
    // CogniGraph Builder Phase 0 — 数据地基
    // 目标：把"字段元数据"从四层定义表解耦、支持节点挂多测点、补全节点软属性
    // ══════════════════════════════════════════════════════════════════════

    // ── P0-1：字段字典表（field_dictionary）─────────────────────────────────
    // 唯一真相源：以 field_code 为全局主键存储字段元数据。
    // 解耦前：rule-engine/脱敏/layer6 从四层定义表读 safe_range/sensitivity 等。
    // 解耦后：全部改查此表，四层结构表才能安全删除（Phase 5）。
    `CREATE TABLE IF NOT EXISTS field_dictionary (
      field_code          TEXT PRIMARY KEY,        -- 全局唯一（校验在 IPC 层）
      field_name          TEXT NOT NULL,
      unit                TEXT,
      data_type           TEXT NOT NULL DEFAULT 'number',
      field_category      TEXT,                    -- raw_material/process/intermediate/product
      standard_field_type TEXT,                    -- 与脱敏规则 match_standard_type 对齐
      sensitivity_level   TEXT NOT NULL DEFAULT 'medium', -- low/medium/high/critical
      masking_required    INTEGER NOT NULL DEFAULT 0,     -- 1=强制脱敏，0=按规则
      safe_range_min      REAL,                    -- 规则引擎软/硬约束下界
      safe_range_max      REAL,                    -- 规则引擎软/硬约束上界
      constraint_type     TEXT NOT NULL DEFAULT 'soft',  -- soft/hard
      description         TEXT,                   -- 字段说明（可选）
      is_steady_key       INTEGER NOT NULL DEFAULT 0,    -- P0-B1：1=参与稳态窗判定的关键字段
      precision_abs       REAL,                    -- P0-C：绝对精度（仪表精度/化验方法再现性），如 0.5(°C)
      test_method         TEXT,                    -- P0-C：检测标准号，如 GB/T 8929
      aliases_json        TEXT,                    -- P0-C：别名 JSON 数组，如 ["TIC-1101","顶温"]
      monotonic_json      TEXT,                    -- P6-2：单调约束 JSON {target_field_code: 1|-1}（该特征对各目标的单调方向，0/缺失=不约束）
      lag_minutes         INTEGER NOT NULL DEFAULT 0, -- P0-D3：标签字段相对工艺数据的时滞（分钟，产品/中间产物配置；工艺/原料恒 0）
      fluid               TEXT,                    -- G6：关联流体名（CoolProp/关联式通用，如 'Water'/'Propane'/'CO2'）
      phase_hint          TEXT,                    -- G6：已知相态（'liquid'|'vapor'|null），录入时校验相合理性
      is_computed         INTEGER NOT NULL DEFAULT 0, -- G6：1=派生字段（由 compute_expr 计算，不直接录入）
      compute_expr        TEXT,                    -- G6：派生表达式，如 'Tsat(Water,{P_field_code})-{T_field_code}'
      pack_id             TEXT,                    -- G0：行业包来源标记（NULL=本厂自建）
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_field_dict_category ON field_dictionary(field_category)`,
    `CREATE INDEX IF NOT EXISTS idx_field_dict_std_type ON field_dictionary(standard_field_type)`,

    // ── P0-2：节点-测点绑定表（cp_graph_node_metrics）─────────────────────
    // 一个图谱节点可挂多个测点（原 linked_field_code 单字段语义不够用）。
    // 只引用 field_code，元数据全查 field_dictionary（JOIN），不冗余存。
    `CREATE TABLE IF NOT EXISTS cp_graph_node_metrics (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id          TEXT NOT NULL,              -- → cp_graph_nodes.node_id
      field_code       TEXT NOT NULL,              -- → field_dictionary.field_code
      sort_order       INTEGER NOT NULL DEFAULT 0,
      is_external_send INTEGER NOT NULL DEFAULT 1, -- 1=允许外发（脱敏后），0=屏蔽
      calibration_date TEXT,                       -- P0-C：上次标定/校验日期（ISO，可空）
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (node_id) REFERENCES cp_graph_nodes(node_id),
      UNIQUE(node_id, field_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_node_metrics_node  ON cp_graph_node_metrics(node_id)`,
    `CREATE INDEX IF NOT EXISTS idx_node_metrics_field ON cp_graph_node_metrics(field_code)`,

    // ── P0-3：cp_graph_nodes 补列（工段软属性 + 新节点类型支持）────────────
    // parent_stage_code：工段归属（与 parent_area_code 并列），保留工艺相态层级，
    //   Phase 3 构建器按 parent_stage_code 分组渲染 layer3 拓扑，LLM 感知工艺相态。
    `ALTER TABLE cp_graph_nodes ADD COLUMN parent_stage_code TEXT`,

    // ── Phase 5 clean-cut：DROP 四层模板表 ─────────────────────────────────
    // 前置条件（全部在 Phase 3 完成）：
    //   - field_dictionary 已由迁移脚本从四层表灌入字段元数据
    //   - rule-engine / 脱敏管道 / layer6 的查询已全部换源到 field_dictionary
    //   - 任务实例表（task_device_areas / task_process_* / task_raw_materials 等）永久保留
    // DROP 顺序：先删有外键依赖的子表，再删父表。
    `DROP TABLE IF EXISTS process_metric_definitions`,
    `DROP TABLE IF EXISTS stage_result_definitions`,
    `DROP TABLE IF EXISTS process_unit_templates`,
    `DROP TABLE IF EXISTS process_stage_templates`,
    `DROP TABLE IF EXISTS device_area_templates`,
    `DROP TABLE IF EXISTS product_quality_metric_definitions`,

    // audit_logs 新增 action_target_uuid 列（存量数据库迁移）
    `ALTER TABLE audit_logs ADD COLUMN action_target_uuid TEXT`,

    // W-33 多用户体系：users 表
    `CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE,
      display_name  TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'operator',
      is_active     INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)`,
    `CREATE INDEX IF NOT EXISTS idx_users_role     ON users(role)`,

    // Q1b：区域/工段结构化管理表
    `CREATE TABLE IF NOT EXISTS cp_graph_area_defs (
      area_code    TEXT PRIMARY KEY,
      area_name    TEXT NOT NULL,
      area_segment INTEGER NOT NULL DEFAULT 1,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id      TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS cp_graph_stage_defs (
      stage_code TEXT PRIMARY KEY,
      stage_name TEXT NOT NULL,
      area_code  TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id    TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_stage_defs_area ON cp_graph_stage_defs(area_code)`,

    // 字典管理：产品/中间产物定义表
    `CREATE TABLE IF NOT EXISTS cp_graph_product_defs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      product_code TEXT NOT NULL UNIQUE,
      product_name TEXT NOT NULL,
      product_type TEXT NOT NULL DEFAULT 'product',
      default_unit TEXT,
      description  TEXT,
      is_active    INTEGER NOT NULL DEFAULT 1,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id      TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS cp_graph_product_metrics (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      unit       TEXT,
      data_type  TEXT NOT NULL DEFAULT 'number',
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (product_id) REFERENCES cp_graph_product_defs(id),
      UNIQUE(product_id, field_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_product_metrics_pid ON cp_graph_product_metrics(product_id)`,

    // 三种运行模式追踪：为 analysis_tasks 添加 routing_mode 列记录任务使用的模式
    `ALTER TABLE analysis_tasks ADD COLUMN routing_mode TEXT DEFAULT 'cloud_only'`,

    // 2026-06-09：运行模式收紧到任务级——创建任务时可"锁定"专属路由策略
    // （cloud_only/local_only/hybrid），锁定后编排器优先采用本字段而非全局
    // ai_routing_config.policy，杜绝他人事后切换全局开关而意外改变敏感任务的
    // 数据外发路径；NULL = 不锁定，沿用全局策略（向下兼容现状默认行为）。
    `ALTER TABLE analysis_tasks ADD COLUMN forced_routing_policy TEXT DEFAULT NULL`,

    // 2026-06-09 问题#9：物理极值启用/禁用列（存量库迁移；新库由 CREATE TABLE 定义）。
    // 禁用 = 对脱敏网关（getLimit）视同未配置，自动回退历史统计模式，等价于软删除。
    `ALTER TABLE industrial_limits ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`,

    // ══════════════════════════════════════════════════════════════════════
    // P0-B1：历史数据离线文件导入网关（核心能力提升总体开发方案）
    // DCS 历史站人工导出 CSV/Excel → 位号映射 → 批量入库 → 稳态窗识别 → 候选样本
    // ══════════════════════════════════════════════════════════════════════

    // 位号映射表：DCS 位号（TIC-1101.PV）→ field_dictionary.field_code，
    // 含线性单位换算 y = x*scale + offset。
    `CREATE TABLE IF NOT EXISTS historian_tag_mappings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tag_name     TEXT NOT NULL UNIQUE,
      field_code   TEXT NOT NULL,
      scale_factor REAL NOT NULL DEFAULT 1,
      offset_value REAL NOT NULL DEFAULT 0,
      enabled      INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // 导入批次表：file_sha256 UNIQUE 防同文件重复导入（冲突→阻断报错并提示已导入时间）
    `CREATE TABLE IF NOT EXISTS historian_import_batches (
      batch_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name   TEXT NOT NULL,
      file_sha256 TEXT NOT NULL UNIQUE,
      row_count   INTEGER NOT NULL DEFAULT 0,
      time_from   TEXT,
      time_to     TEXT,
      status      TEXT NOT NULL DEFAULT 'imported',
      imported_by TEXT,
      imported_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // 时序样本表：UNIQUE(field_code, sampled_at) 使重叠时间段导入自动幂等去重
    `CREATE TABLE IF NOT EXISTS historian_samples (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id   INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      sampled_at TEXT NOT NULL,
      value      REAL NOT NULL,
      UNIQUE(field_code, sampled_at),
      FOREIGN KEY (batch_id) REFERENCES historian_import_batches(batch_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hist_field_time ON historian_samples(field_code, sampled_at)`,

    // 未映射行暂存表：位号无映射的行先存这里（不静默丢弃），
    // 补录映射后可"仅重跑映射"二次入库（同文件 SHA 重导被阻断的替代通道）。
    `CREATE TABLE IF NOT EXISTS historian_unmapped_rows (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id   INTEGER NOT NULL,
      tag_name   TEXT NOT NULL,
      sampled_at TEXT NOT NULL,
      value      REAL NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES historian_import_batches(batch_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hist_unmapped_batch ON historian_unmapped_rows(batch_id)`,

    // 稳态窗候选表：detectSteadyWindows 输出，candidate → confirmed/rejected；
    // 确认后回链生成的任务（task_id）或 ML 样本批次。
    `CREATE TABLE IF NOT EXISTS steady_state_windows (
      window_id  INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id   INTEGER,
      win_start  TEXT NOT NULL,
      win_end    TEXT NOT NULL,
      stats_json TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'candidate',
      task_id    INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_steady_batch ON steady_state_windows(batch_id)`,

    // 存量库迁移：field_dictionary 增加稳态判据参与标记（新库由上方 CREATE TABLE 定义）
    `ALTER TABLE field_dictionary ADD COLUMN is_steady_key INTEGER NOT NULL DEFAULT 0`,

    // ── P0-A3：操作周期维度（半连续过程时间维）──────────────────────────────
    // operation_cycles：周期实体（生焦/烧焦/检修…），关联周期设备节点。
    // 新表用 CREATE TABLE IF NOT EXISTS（cp_graph 先例，新库/存量库均经此建表）。
    `CREATE TABLE IF NOT EXISTS operation_cycles (
      cycle_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id     TEXT NOT NULL,                 -- → cp_graph_nodes（焦炭塔/加热炉等周期设备）
      cycle_type  TEXT NOT NULL,                 -- coking|decoking|steam_strip|cooldown|maintenance|campaign
      cycle_no    INTEGER,                       -- 周期序号（同节点内递增，Repository 取 MAX+1）
      started_at  TEXT NOT NULL,                 -- ISO 时间
      ended_at    TEXT,                          -- NULL=进行中
      notes       TEXT,
      created_by  TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (node_id) REFERENCES cp_graph_nodes(node_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_op_cycles_node ON operation_cycles(node_id, started_at)`,
    // 设备健康慢变量锚点（cp_graph_nodes）+ 任务关联周期（analysis_tasks）。
    // 两表的新库定义已分别写入各自 CREATE TABLE（cp_graph_nodes 在迁移数组建表 / analysis_tasks 在 createAllTables）；
    // 此处 ALTER 为存量库迁移，新库上幂等静默跳过（duplicate column）。
    `ALTER TABLE cp_graph_nodes ADD COLUMN health_baseline_at TEXT`,
    `ALTER TABLE cp_graph_nodes ADD COLUMN cumulative_throughput REAL`,
    `ALTER TABLE analysis_tasks ADD COLUMN cycle_id INTEGER`,
    `ALTER TABLE analysis_tasks ADD COLUMN cycle_phase_hours REAL`,

    // ── H2 审计哈希链（存量库迁移；新库由 CREATE TABLE 定义含这两列）──────────
    `ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT`,
    `ALTER TABLE audit_logs ADD COLUMN entry_hash TEXT`,

    // ── P0-C 计量元数据层（存量库迁移；新库由 CREATE TABLE 定义含这些列）───────
    `ALTER TABLE field_dictionary ADD COLUMN precision_abs REAL`,
    `ALTER TABLE field_dictionary ADD COLUMN test_method TEXT`,
    `ALTER TABLE field_dictionary ADD COLUMN aliases_json TEXT`,
    `ALTER TABLE cp_graph_node_metrics ADD COLUMN calibration_date TEXT`,
    `ALTER TABLE task_process_metric_values ADD COLUMN sampled_at TEXT`,
    `ALTER TABLE task_process_metric_values ADD COLUMN data_source TEXT DEFAULT 'manual'`,
    `ALTER TABLE task_raw_material_metric_values ADD COLUMN sampled_at TEXT`,
    `ALTER TABLE task_raw_material_metric_values ADD COLUMN data_source TEXT DEFAULT 'manual'`,
    `ALTER TABLE task_product_result_values ADD COLUMN sampled_at TEXT`,
    `ALTER TABLE task_product_result_values ADD COLUMN data_source TEXT DEFAULT 'manual'`,
    // ── P6-2 单调性约束（存量库迁移；新库由 CREATE TABLE 定义含此列）─────────────
    `ALTER TABLE field_dictionary ADD COLUMN monotonic_json TEXT`,

    // ── H4 经济性标注：字段级经济系数（C 级商业机密，永不出境，仅本地展示层计算）──
    `CREATE TABLE IF NOT EXISTS field_economics (
      field_code   TEXT PRIMARY KEY,          -- → field_dictionary.field_code
      coeff_type   TEXT NOT NULL DEFAULT 'per_unit_change',
                                              -- per_unit_change: 每单位变化量对应的经济收益/成本
      value        REAL NOT NULL,             -- 系数值（正=收益，负=成本，CNY/unit）
      currency     TEXT NOT NULL DEFAULT 'CNY',
      note         TEXT,                      -- 备注（仅内部可见）
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── P1-3 黄金批次对照：人工钦定的最优历史任务，用于当前任务的参照对比 ─────
    // task_id 唯一（一个任务只能作一次黄金批次），is_active=0 表示停用（保留记录）
    `CREATE TABLE IF NOT EXISTS golden_batches (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id    INTEGER NOT NULL UNIQUE,   -- → analysis_tasks.id
      label      TEXT,                      -- 批次自定义标注，如"2026Q2最优"
      pinned_at  TEXT NOT NULL DEFAULT (datetime('now')),
      is_active  INTEGER NOT NULL DEFAULT 1 -- 1=启用，0=停用
    )`,
    `CREATE INDEX IF NOT EXISTS idx_golden_batches_active ON golden_batches(is_active, pinned_at)`,

    // ── P2-3/P2-4：可信度增强列（recommendations 表）──────────────────────────
    // evidence_fields_json：AI 实际引用字段编码集合，P2-1 实现后由 parseRecommendations() 填充
    `ALTER TABLE recommendations ADD COLUMN evidence_fields_json TEXT`,
    // local_verification_json：SHAP 一致性 + P2-2 本地裁判明细（JSON 对象，per-task 级）
    `ALTER TABLE recommendations ADD COLUMN local_verification_json TEXT`,
    // P2-2：ML 交叉验证裁判结论
    `ALTER TABLE recommendations ADD COLUMN verification_verdict TEXT`,
    // shap_consistency：SHAP 归因一致性得分 0-1（E 集合为空时 NULL）
    `ALTER TABLE recommendations ADD COLUMN shap_consistency REAL`,
    // aggregated_confidence：四分量加权聚合最终置信度 0-1
    `ALTER TABLE recommendations ADD COLUMN aggregated_confidence REAL`,
    // P3-2：模型自检标记 + 违规描述
    `ALTER TABLE recommendations ADD COLUMN self_check_flag INTEGER DEFAULT 0`,
    `ALTER TABLE recommendations ADD COLUMN self_check_violation TEXT`,

    // ── P0-D2 周期轨迹特征：缓存每个(周期,字段)的 max/min/mean/rise_rate/integral ──
    `CREATE TABLE IF NOT EXISTS cycle_features (
      cycle_id     INTEGER NOT NULL,
      field_code   TEXT NOT NULL,
      features_json TEXT NOT NULL,
      computed_at  TEXT NOT NULL,
      PRIMARY KEY (cycle_id, field_code)
    )`,

    // ── P0-A1 设备类目体系：定义表 + cp_graph_nodes 新列 ────────────────────────
    // class_code 全小写下划线；attr_template_json 为属性模板 JSON 数组，每项含
    // {key, label, unit?, type:'number'|'text'|'enum', options?:[string], required:bool}
    // is_builtin=1 的内置种子禁止删除，仅允许停用（通过 upsert 修改 icon/sort_order 等）
    `CREATE TABLE IF NOT EXISTS equipment_class_defs (
      class_code          TEXT PRIMARY KEY,
      class_name          TEXT NOT NULL,
      icon                TEXT,
      attr_template_json  TEXT NOT NULL DEFAULT '[]',
      ports_json          TEXT,
      sort_order          INTEGER NOT NULL DEFAULT 0,
      is_builtin          INTEGER NOT NULL DEFAULT 0,
      is_active           INTEGER NOT NULL DEFAULT 1,
      pack_id             TEXT
    )`,
    `ALTER TABLE cp_graph_nodes ADD COLUMN equipment_class TEXT`,
    `ALTER TABLE cp_graph_nodes ADD COLUMN class_attrs_json TEXT`,

    // ── P0-A2 端口语义：cp_graph_edges 追加端口列 ───────────────────────────────
    `ALTER TABLE cp_graph_edges ADD COLUMN from_port TEXT`,   // 源端口，枚举来自源节点类目 ports_json
    `ALTER TABLE cp_graph_edges ADD COLUMN to_port   TEXT`,   // 目标端口

    // ── P0-D4 DVR 衡算校正：cp_graph_edges 追加流量字段绑定列（存量库迁移）──────────
    `ALTER TABLE cp_graph_edges ADD COLUMN linked_flow_field_code TEXT`,  // 边绑定的流量字段（任务实际值=本边实际流量）

    // ── P0-D3 多速率时滞对齐：field_dictionary 追加时滞列（存量库迁移）+ 配对去重表 ──────
    `ALTER TABLE field_dictionary ADD COLUMN lag_minutes INTEGER NOT NULL DEFAULT 0`,  // 标签字段相对工艺数据的时滞（分钟）
    // label_pairings：记录已配对的化验值（防重复入池）。UNIQUE(label_field_code, label_sampled_at)
    `CREATE TABLE IF NOT EXISTS label_pairings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label_field_code  TEXT NOT NULL,
      label_sampled_at  TEXT NOT NULL,
      window_id         INTEGER NOT NULL,
      paired_at         TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(label_field_code, label_sampled_at)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_label_pairings_field ON label_pairings(label_field_code)`,

    // ── G0 行业包机制：周期类型枚举表（cycle_type 通用化，由行业包提供）────────────
    // 审计点③：P0-A3 的 cycle_type 原写死焦化专属（coking/decoking…）→ 改为枚举表，
    // 连续装置=campaign 运行周期；间歇装置=ISA-88 batch；焦化=coking/decoking。
    // applies_to_class：可空，限定该周期类型适用的设备类目（equipment_class_defs.class_code）。
    `CREATE TABLE IF NOT EXISTS cycle_type_defs (
      code             TEXT PRIMARY KEY,
      label            TEXT NOT NULL,
      applies_to_class TEXT,                      -- 可空：适用的设备类目（NULL=通用）
      sort_order       INTEGER NOT NULL DEFAULT 0,
      is_builtin       INTEGER NOT NULL DEFAULT 0,
      is_active        INTEGER NOT NULL DEFAULT 1,
      pack_id          TEXT
    )`,

    // ── G0 行业包来源标记：各行业知识表追加 pack_id 溯源列（存量库迁移）───────────
    // 新库由各自 CREATE TABLE 定义含此列（双写）；ALTER 在存量库补列，幂等静默跳过。
    `ALTER TABLE constraint_rules     ADD COLUMN pack_id TEXT`,
    `ALTER TABLE raw_material_catalog ADD COLUMN pack_id TEXT`,
    `ALTER TABLE field_classification ADD COLUMN pack_id TEXT`,
    `ALTER TABLE industrial_limits    ADD COLUMN pack_id TEXT`,
    `ALTER TABLE field_dictionary     ADD COLUMN pack_id TEXT`,
    `ALTER TABLE cp_graph_area_defs   ADD COLUMN pack_id TEXT`,
    `ALTER TABLE cp_graph_stage_defs  ADD COLUMN pack_id TEXT`,
    `ALTER TABLE cp_graph_product_defs ADD COLUMN pack_id TEXT`,
    `ALTER TABLE equipment_class_defs ADD COLUMN pack_id TEXT`,
    // P0-A4 工况事件实体：新表 + 索引 + 旧表数据幂等迁移
    `CREATE TABLE IF NOT EXISTS process_events (
      event_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER,
      event_type  TEXT NOT NULL,
      severity    TEXT NOT NULL DEFAULT 'info',
      started_at  TEXT NOT NULL,
      ended_at    TEXT,
      affected_node_ids_json TEXT,
      description TEXT,
      source      TEXT NOT NULL DEFAULT 'manual',
      created_by  TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      legacy_id   INTEGER UNIQUE
    )`,
    `CREATE INDEX IF NOT EXISTS idx_events_task ON process_events(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_events_time ON process_events(started_at)`,
    `INSERT OR IGNORE INTO process_events
       (legacy_id, task_id, event_type, severity, started_at, description, source, created_at)
     SELECT
       id,
       task_id,
       'other',
       CASE severity WHEN 'high' THEN 'critical' WHEN 'low' THEN 'info' ELSE 'info' END,
       datetime('now'),
       COALESCE(event_type,'') || CASE WHEN event_description IS NOT NULL AND event_description != '' THEN ': ' || event_description ELSE '' END,
       'import',
       datetime('now')
     FROM task_process_events`,
    // P3-1 两段式调用：路由配置 call_mode + 语料分段标记 + 快照诊断块
    `ALTER TABLE ai_routing_config ADD COLUMN call_mode TEXT NOT NULL DEFAULT 'single'`,
    `ALTER TABLE distillation_corpus ADD COLUMN call_stage TEXT DEFAULT 'single'`,
    `ALTER TABLE decision_snapshots ADD COLUMN diagnosis_json TEXT`,
    // P0-B3 化验报告（LIMS）模板解析：模板定义表
    `CREATE TABLE IF NOT EXISTS lab_report_templates (
      template_id   INTEGER PRIMARY KEY AUTOINCREMENT,
      template_name TEXT NOT NULL,
      file_type     TEXT NOT NULL DEFAULT 'xlsx',
      mapping_json  TEXT NOT NULL DEFAULT '[]',
      anchor_json   TEXT,
      enabled       INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── P5-1 Prompt 模板胜率追踪：recommendations 增 template_version_id ──────
    `ALTER TABLE recommendations ADD COLUMN template_version_id TEXT`,

    // ── P5-3 驳回沉淀：constraint_rules 增 source 列（存量库迁移）──────────────
    `ALTER TABLE constraint_rules ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`,

    // ── P4-1 无量纲化脱敏通道：本次外发使用的基准值（C 级数据，永不外发，
    //    不参与任何外发包；restore 时按 (task_id, field_code) 查回 ref 做 sent×ref 还原）──
    `CREATE TABLE IF NOT EXISTS dimensionless_refs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      ref_value REAL NOT NULL,
      ref_source TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(task_id, field_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_dimensionless_refs_task ON dimensionless_refs(task_id)`,

    // ── P6-11 预测-实绩看板：execution_feedbacks 追加结构化实绩列 ──────────────
    // 存储 {target_field_code: actual_value} 键值对 JSON，供区间覆盖率审计与 MAE 计算
    `ALTER TABLE execution_feedbacks ADD COLUMN actual_values_json TEXT`,

    // ── G6 物性计算库：关联式注册表 + field_dictionary 扩列 ──────────────────
    `CREATE TABLE IF NOT EXISTS property_correlations (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL,
      formula_type   TEXT NOT NULL DEFAULT 'antoine',  -- 'antoine' | 'polynomial'
      params_json    TEXT NOT NULL DEFAULT '{}',        -- Antoine:{A,B,C} / polynomial:{coeffs:[a0,a1,...],x_var:'T_C'|'P_MPa'}
      valid_range_json TEXT,                            -- {T_min_C,T_max_C} 或 {P_min_MPa,P_max_MPa}
      fluid          TEXT NOT NULL,                     -- CoolProp 流体名或通用标识
      output_property TEXT NOT NULL DEFAULT 'psat',     -- 'psat'|'tsat'|'rho'|'mu'|'cp'
      unit           TEXT,                              -- 输出单位说明
      pack_id        TEXT,                              -- G0：行业包来源
      enabled        INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_prop_corr_fluid ON property_correlations(fluid, output_property)`,
    // field_dictionary G6 新列（已在 createAllTables 定义，ALTER 为存量库补列）
    `ALTER TABLE field_dictionary ADD COLUMN fluid TEXT`,
    `ALTER TABLE field_dictionary ADD COLUMN phase_hint TEXT`,
    `ALTER TABLE field_dictionary ADD COLUMN is_computed INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE field_dictionary ADD COLUMN compute_expr TEXT`,

    // ── P5-2 Few-Shot 相似检索升级：distillation_corpus 追加特征向量列 ──────────
    // 入库时计算（来源任务的过程参数归一化余弦向量），检索时与当前任务向量做余弦相似度。
    // NULL = 旧条目（入库前此功能未上线），回退到现有任务类型+时间排序。
    `ALTER TABLE distillation_corpus ADD COLUMN feature_vector_json TEXT`,

    // ── G2 化验偏差滚动校正：EWMA 偏差状态表 ─────────────────────────────────────
    // 每目标字段存储当前 EWMA 偏差值（bias_value）与参与计算的样本数（n_samples）。
    // 重训后由 biasCorrectionService.clearBiasForTargets() 清零重积累。
    `CREATE TABLE IF NOT EXISTS pred_bias_state (
      field_code   TEXT PRIMARY KEY,
      bias_value   REAL NOT NULL DEFAULT 0,
      n_samples    INTEGER NOT NULL DEFAULT 0,
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    // ── G9 知识包 RAG：doc_class 分流 + 引用标注 + 建议卡脚注 ─────────────────
    `ALTER TABLE local_knowledge_docs ADD COLUMN doc_class TEXT NOT NULL DEFAULT 'plant_doc'`,
    `ALTER TABLE local_knowledge_docs ADD COLUMN citation_label TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_class ON local_knowledge_docs(doc_class)`,
    `ALTER TABLE recommendations ADD COLUMN citations_json TEXT`,
    // G7 LLM 工具调用回路：路由配置开关 + 快照工具调用轨迹
    `ALTER TABLE ai_routing_config ADD COLUMN tool_loop_enabled INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE decision_snapshots ADD COLUMN tool_trace_json TEXT`,
    // P0-#2 任务归属键迁移：creator_name(display_name) → creator_user_id(users.id 稳定主键)
    // 列在存量库由此 ALTER 补充；全新库由 CREATE TABLE 直接含。回填见 backfillTaskCreatorUserId。
    `ALTER TABLE analysis_tasks ADD COLUMN creator_user_id INTEGER`,
    `ALTER TABLE analysis_tasks_archive ADD COLUMN creator_user_id INTEGER`,
    // 4.2 案例复盘启用/停用：默认启用，停用后从复盘语料/黄金引用中排除（仍可查看/重新启用）
    `ALTER TABLE case_reviews ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`,

    // ── 阶段 A：多工艺维度地基（process_defs + process_code 列）──────────────
    `CREATE TABLE IF NOT EXISTS process_defs (
      process_code        TEXT PRIMARY KEY,
      process_name        TEXT NOT NULL,
      industry            TEXT,
      prompt_domain_block TEXT,
      sort_order          INTEGER DEFAULT 0,
      is_builtin          INTEGER DEFAULT 0,
      pack_id             TEXT,
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `ALTER TABLE cp_graph_nodes    ADD COLUMN process_code TEXT`,
    `ALTER TABLE cp_graph_area_defs  ADD COLUMN process_code TEXT`,
    `ALTER TABLE cp_graph_stage_defs ADD COLUMN process_code TEXT`,
    `ALTER TABLE field_dictionary   ADD COLUMN process_code TEXT`,
    `ALTER TABLE analysis_tasks     ADD COLUMN process_code TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_nodes_process ON cp_graph_nodes(process_code)`,
    `CREATE INDEX IF NOT EXISTS idx_area_process  ON cp_graph_area_defs(process_code)`,
    `CREATE INDEX IF NOT EXISTS idx_field_process ON field_dictionary(process_code)`,

    // ── #18/#25 P4b：归档任务按工艺隔离训练（存量库升级路径）──────────────
    // 全新库由上方 CREATE TABLE 直接含 process_code 列 + idx_archive_process；
    // 存量库（表已存在、无此列）由以下 ALTER 补列。注意：SQL_MIGRATIONS 在主 schema
    // CREATE 之前执行，故全新库这条 ALTER 会"no such table"静默跳过（与 creator_user_id 同模式）。
    // 归档后 getTaskById 仍能取到主表行，故存量归档行从主表 original_task_id 回填 process_code，
    // 推不出的留 NULL，由 trainFromArchived 分组时归 needle_coke。
    `ALTER TABLE analysis_tasks_archive ADD COLUMN process_code TEXT`,
    `UPDATE analysis_tasks_archive
        SET process_code = (SELECT t.process_code FROM analysis_tasks t WHERE t.id = analysis_tasks_archive.original_task_id)
      WHERE process_code IS NULL`,

    // ── 平台级安全网 · 阶段一：物质燃爆/毒性安全属性库（装置无关，恒真物性）──────
    // 与 property_correlations.fluid 对齐，aliases_json 用于 cp_graph_edges.medium free-text 匹配。
    // 纯平台级数据，pack_id='builtin'，种子见 seedSubstanceSafetyProps（按 lower(fluid) 幂等）。
    `CREATE TABLE IF NOT EXISTS substance_safety_props (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fluid TEXT NOT NULL,
      aliases_json TEXT,
      lel_vol_pct REAL,
      uel_vol_pct REAL,
      flash_point_c REAL,
      autoignition_c REAL,
      tlv_ppm REAL,
      idlh_ppm REAL,
      hazard_class TEXT,
      pack_id TEXT DEFAULT 'builtin',
      enabled INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE INDEX IF NOT EXISTS idx_substance_safety_fluid ON substance_safety_props(fluid)`,

    // ── 平台级安全网 · 阶段三：单位换算因子表（同族线性，base 单位归一）──────────
    // 语义：base_value = from_unit_value * factor + offset（to_unit 恒为该 dimension 的 base 单位）。
    // 跨 dimension 不可换算（unit_convert 报错）。温度族用 offset（℃/K/°F），其余族 offset=0。
    `CREATE TABLE IF NOT EXISTS unit_conversions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_unit TEXT NOT NULL,
      to_unit TEXT NOT NULL,
      factor REAL NOT NULL,
      offset REAL NOT NULL DEFAULT 0,
      dimension TEXT NOT NULL,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(from_unit, dimension, pack_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_unit_conv_from ON unit_conversions(from_unit, dimension)`,

    // ── 平台级安全网 · 阶段三：物质分子量基础表（与 substance_safety_props.fluid 对齐）──
    `CREATE TABLE IF NOT EXISTS substance_molar_mass (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fluid TEXT NOT NULL,
      molar_mass_g_mol REAL NOT NULL,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(fluid, pack_id)
    )`,

    // ── 平台级安全网 · 量纲注册表：standard_field_type → M/L/T/Θ 维度指数 ───────────
    // 定义性数据（非经验常数）：支撑 Buckingham π 无量纲化的量纲齐性判断 / 字段分组。
    // dimensionless=1 表示纯无量纲量（百分比/比率/收率等），各指数均 0。
    `CREATE TABLE IF NOT EXISTS field_type_dimensions (
      standard_field_type TEXT NOT NULL,
      m_exp REAL NOT NULL DEFAULT 0,
      l_exp REAL NOT NULL DEFAULT 0,
      t_exp REAL NOT NULL DEFAULT 0,
      theta_exp REAL NOT NULL DEFAULT 0,
      dimensionless INTEGER NOT NULL DEFAULT 0,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(standard_field_type, pack_id)
    )`,

    // ── 方案B：单位录入主表 units（录入下拉单一事实源）─────────────────────────────
    // 与 unit_conversions（换算因子表，仅可线性换算单位）分工：units 装全部录入单位（含
    // %/ppm/pH 等无换算关系的，convertible=0/dimension=NULL）；可换算单位 convertible=1 且
    // 在 unit_conversions 有匹配行（一致性契约，见 seedUnits）。pack_id 支撑行业包自带单位族。
    `CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_code TEXT NOT NULL,
      display_label TEXT NOT NULL,
      group_label TEXT NOT NULL,
      dimension TEXT,
      convertible INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(unit_code, pack_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_units_group ON units(group_label, sort_order)`,

    // ── 字段分级矩阵启用/禁用（与脱敏规则/物理极值/约束规则保持一致的 enabled 语义）──────
    // 默认启用。禁用后该字段分级在脱敏管道中视为"未配置"（getFieldClassification 跳过禁用行），
    // 回退到全局/类目默认脱敏策略。禁用 C 类（external_send_allowed=0）字段会放开其外发，
    // 故前端 toggle 对 C 类强制安全二次确认。
    `ALTER TABLE field_classification ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`,

    // ── 结案/回收站解耦（2026-06-22）：历史上「状态归档(结案)」会顺带软归档(is_archived=1)，
    // 使结案任务落入「任务回收站」。拆分后结案任务留在反馈中心「已归档」筛选项、不再软归档。
    // 此一次性回填把【既是结案又被软归档】的存量任务清出回收站（仅命中 double-write 产物，
    // 手动「移入回收站」的非 archived 任务不受影响）。幂等：跑过后无行匹配。
    `UPDATE analysis_tasks SET is_archived = 0, archived_at = NULL, pre_archive_status = NULL
        WHERE is_archived = 1 AND task_status = 'archived'`,

    // ── #1：补内置针状焦包两个产品质量出参的安全区间初始种子（存量库回填）──────────
    // 全新库由 BUILTIN 包种子直接含值；存量库（onlyIfEmpty 跳过重导）此前 safe_range 为 NULL，
    // 由以下幂等 UPDATE 补上。**仅当当前仍为 NULL 时回填**，绝不覆盖专家后续审核修改的值；
    // 跑过后无行匹配（幂等）。值为初始种子（Lc∈[25,50]nm、CTE∈[0,2.5]×10⁻⁶/℃），待专家校准。
    `UPDATE field_dictionary SET safe_range_min = 25, safe_range_max = 50
        WHERE field_code = 'prod_needle_coke_crystallite_size'
          AND safe_range_min IS NULL AND safe_range_max IS NULL`,
    `UPDATE field_dictionary SET safe_range_min = 0, safe_range_max = 2.5
        WHERE field_code = 'prod_needle_coke_cte'
          AND safe_range_min IS NULL AND safe_range_max IS NULL`,

    // ── S-12c：专家经验中心「日期」列——expert_experiences 原无时间戳列，补 created_at。──────
    // SQLite ADD COLUMN 不支持非常量默认（不能用 datetime('now')），故加普通可空列；
    // 新建经验由 createExpertExperience 写入 now，存量行留 NULL（前端显示「—」）。
    `ALTER TABLE expert_experiences ADD COLUMN created_at TEXT`,

    // ── 策略模板激活：清理历史漂移 task_type 幽灵激活行 ─────────────────────────────
    // 旧版曾把策略模板激活给 abnormal_analysis / optimization_suggestion 等任务中心从未产出的
    // 漂移类型，这些行残留在 strategy_template_activations 里、新激活面板不再渲染其槽位 →
    // 成「幽灵激活」（UI 看不到也删不掉）。此处幂等清理：删除不属于权威 5 类 ∪ 'global' 的行。
    // 与 audit-repository.VALID_ACTIVATION_TASK_TYPES、app.js taskTypeLabels 同口径；跑过后无行匹配。
    `DELETE FROM strategy_template_activations
        WHERE task_type NOT IN ('global','target_achievement','current_optimization','raw_material_reverse','process_reverse','review_diagnosis')`,

    // ── B1 分析发现汇聚中心：发现「确认/静默/认领」状态机持久化 ────────────────────
    // 发现本体是任务派生的（recommendations 的待决策/物理拦截/自检/裁判结论），非实时；
    // 本表只存「用户对某条发现的处置态」，按稳定指纹 finding_key（如 'rec:123'）键控。
    // ack_state ∈ acknowledged|muted|claimed；恢复为 open 时直接删行（无行=open 默认态）。
    `CREATE TABLE IF NOT EXISTS attention_acks (
      finding_key   TEXT PRIMARY KEY,
      ack_state     TEXT NOT NULL,
      ack_user_id   INTEGER,
      ack_user_name TEXT,
      note          TEXT,
      updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── F 真·多模型主流程：建议的模型来源维度 ─────────────────────────────────────
    // 多模型并行分发（callMultiModel）时，N 个 provider 各走完整安全链路、各自落 recommendations，
    // 用以下两列标注来源模型（单发时为 NULL → 决策中心维持单视图，完全向后兼容）。
    `ALTER TABLE recommendations ADD COLUMN source_provider_id TEXT`,
    `ALTER TABLE recommendations ADD COLUMN source_model_name TEXT`,
    // 每模型 meta + 3 维仲裁分（D1 相似度×0.35 + D2 安全×0.40 + D3 可信×0.25）。
    // 独立表、无外键（provider 来自 modelConfigService 的字符串 id，非 model_configs 数字主键）。
    `CREATE TABLE IF NOT EXISTS task_model_arbitration (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id              INTEGER NOT NULL,
      provider_id          TEXT,
      model_name           TEXT NOT NULL,
      status               TEXT NOT NULL DEFAULT 'pending',
      recommendation_count INTEGER DEFAULT 0,
      arbitration_score    REAL,
      arb_breakdown_json   TEXT,
      error_message        TEXT,
      dispatch_round       TEXT,
      created_at           TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_tma_task ON task_model_arbitration(task_id)`,

    // ── 经验沉淀闭环：专家经验回溯来源任务 ─────────────────────────────────────────
    // 反馈完成后「沉淀经验」卡（正/反双向）转出的专家经验，记录其来源任务 id，
    // 使「哪些经验来自任务 X」可程序化查询（旧逻辑仅在 experience_body 文本里留 task_code）。
    // 手工录入（经验中心）/ 存量行留 NULL。
    `ALTER TABLE expert_experiences ADD COLUMN source_task_id INTEGER`,
    `CREATE INDEX IF NOT EXISTS idx_expexp_source_task ON expert_experiences(source_task_id)`,

    // #12/#22（2026-06-29）：任务流转未读提醒。任务分析完成进入决策中心、决策完成进入反馈中心时
    // 置 unread=1，用户点开对应中心的该任务即清零。替代「队列完成强制跳转决策中心」的打扰式交互。
    `ALTER TABLE analysis_tasks ADD COLUMN unread INTEGER NOT NULL DEFAULT 0`,

    // 化验报告导入批次关联模板（存量行留 NULL = 历史批次无模板信息）
    `ALTER TABLE historian_import_batches ADD COLUMN template_id INTEGER`,
    `ALTER TABLE historian_import_batches ADD COLUMN template_name TEXT`,

    // ── 工艺隔离根治（2026-06-30）：把 process_code 提升为贯穿数据导入管道的一等维度。──
    // 此前工艺仅长在 field_dictionary（字段级），稳态窗（唯一聚合多字段的产物）无工艺列 →
    // 跨工艺串味只能在末端 #13 反查重建。现让稳态窗按工艺切分、携带 process_code，从结构上消除串味。
    // 存量窗的 process_code 由 backfillSteadyWindowProcess() 据 stats_json 字段工艺反推回填（启动时）。
    `ALTER TABLE steady_state_windows ADD COLUMN process_code TEXT`,
    `ALTER TABLE historian_import_batches ADD COLUMN process_code TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_steady_process ON steady_state_windows(process_code)`,

    // ── V4.0 A3/A2：经济数据字典与价格账套（绝对经济模型底座）──────────────────
    // 红线：econ_prices.unit_price 及一切派生成本/毛利属 C 级商业机密，永不进 prompt/外发，
    // 仅本地核算与展示（economic-calc-service）。V4.0 迁移纪律：只建新表，零 ALTER 既有表。
    `CREATE TABLE IF NOT EXISTS econ_items (
      item_code    TEXT PRIMARY KEY,
      item_type    TEXT NOT NULL,
      name         TEXT NOT NULL,
      default_unit TEXT,
      note         TEXT,
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS econ_price_books (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL,
      currency       TEXT NOT NULL DEFAULT 'CNY',
      is_active      INTEGER NOT NULL DEFAULT 0,
      effective_from TEXT,
      note           TEXT,
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS econ_prices (
      book_id    INTEGER NOT NULL,
      item_code  TEXT NOT NULL,
      unit_price REAL NOT NULL,
      unit       TEXT,
      PRIMARY KEY (book_id, item_code)
    )`,
    `CREATE TABLE IF NOT EXISTS econ_field_links (
      field_code TEXT PRIMARY KEY,
      item_code  TEXT NOT NULL,
      link_role  TEXT NOT NULL DEFAULT 'consume',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── V4.0 B1/B2：研发放大推演（三级项目档案 + 推演记录）─────────────────────
    // scaleup_runs.predict_json 强制含 CI（{col:{mean,ci_low,ci_high}}），红线二：
    // 放大预测禁止点估计当真值，OOD/外推警示必须持久化可回看。
    `CREATE TABLE IF NOT EXISTS scaleup_projects (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      description TEXT,
      status      TEXT NOT NULL DEFAULT 'active',
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS scaleup_levels (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id    INTEGER NOT NULL,
      level         TEXT NOT NULL,
      process_code  TEXT,
      scale_basis_json TEXT,
      dataset_note  TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(project_id, level)
    )`,
    `CREATE TABLE IF NOT EXISTS scaleup_runs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  INTEGER NOT NULL,
      from_level  TEXT NOT NULL,
      to_level    TEXT NOT NULL,
      scale_ratio REAL,
      predict_json TEXT,
      risk_json   TEXT,
      econ_json   TEXT,
      ood         INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_scaleup_runs_project ON scaleup_runs(project_id, created_at)`,
  ];
  for (const sql of migrations) {
    try {
      database.exec(sql);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 「列已存在」或「表/索引已存在」是幂等迁移的正常情况，静默跳过
      const isIdempotent =
        msg.includes('already has column') ||
        msg.includes('already exists') ||
        msg.includes('duplicate column name') ||
        // 部分迁移（ALTER/UPDATE 既有表）排在主 schema CREATE 之前，全新库上目标表尚不存在，
        // 此时 "no such table" 是预期的（全新库由 schema CREATE + 种子直接到位），静默跳过。
        msg.includes('no such table');
      if (!isIdempotent) {
        console.warn('[DB Migration] 非预期迁移错误:', msg.slice(0, 200));
      }
    }
  }

  // ── 标准字段模板库种子数据（只在表为空时插入） ──────────────────
  const seedCount = (database.prepare('SELECT COUNT(*) AS n FROM standard_field_templates').get() as any).n;
  if (seedCount === 0) {
    const seedInsert = database.prepare(`
      INSERT INTO standard_field_templates (template_name, standard_field_type, sensitivity_level, default_unit, description, typical_range_min, typical_range_max)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const seeds: [string, string, string, string|null, string|null, number|null, number|null][] = [
      ['反应温度',     'temperature',         'high',     '℃',      '反应器内温度',       0,    500],
      ['反应压力',     'pressure',            'high',     'MPa',    '反应器操作压力',      0,    30],
      ['进料流量',     'flow_rate',           'medium',   'L/h',    '原料/产品进出流量',   0,    null],
      ['液位',         'level',               'medium',   '%',      '容器液位高度',        0,    100],
      ['原料浓度',     'concentration',       'high',     '%',      '关键原料的质量分数',  0,    100],
      ['产品纯度',     'purity',              'critical', '%',      '目标产品纯度指标',    0,    100],
      ['反应时间',     'reaction_time',       'medium',   'min',    '批次或停留时间',      0,    null],
      ['催化剂用量',   'catalyst_amount',     'critical', 'kg',     '催化剂投入量',        0,    null],
      ['溶剂用量',     'solvent_volume',      'medium',   'L',      '工艺溶剂使用量',      0,    null],
      ['温差',         'temperature_delta',   'low',      '℃',      '传热温差/进出口温差', null, null],
      ['pH值',         'ph_value',            'medium',   null,     '料液酸碱度',          0,    14],
      ['密度',         'density',             'medium',   'g/cm³',  '物料密度',            null, null],
      ['粘度',         'viscosity',           'low',      'mPa·s',  '物料动力粘度',        null, null],
      ['湿度',         'humidity',            'low',      '%RH',    '环境或物料湿度',      0,    100],
      ['含氧量',       'oxygen_content',      'medium',   '%',      '气相或液相含氧量',    0,    100],
      ['含水量',       'moisture_content',    'medium',   '%',      '物料含水质量分数',    0,    100],
      ['收率',         'yield_rate',          'critical', '%',      '目标产品实际收率',    0,    100],
      ['转化率',       'conversion_rate',     'critical', '%',      '限制反应物转化百分比',0,    100],
      ['选择性',       'selectivity',         'high',     '%',      '目标产物选择性',      0,    100],
      ['能耗',         'energy_consumption',  'medium',   'kWh',    '单批次/单位产品能耗', 0,    null],
    ];
    for (const row of seeds) {
      seedInsert.run(...row);
    }
  }

  // ── 预制脱敏策略模板种子（只在表为空时插入）──────────────────────────────
  // 注意：本 seed 位于 migrateOldTables() 内，该函数在 createAllTables() 的大建表
  // exec（含 desensitization_strategy_templates 的规范 CREATE）之前执行。故必须在此
  // 先幂等建表，否则全新数据库上 SELECT COUNT 会因「no such table」致命中断初始化。
  // 此处 CREATE IF NOT EXISTS 与后续大 exec 中的同名建表等价，幂等无副作用。
  database.exec(`
    CREATE TABLE IF NOT EXISTS desensitization_strategy_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_code TEXT NOT NULL UNIQUE,
      template_name TEXT NOT NULL,
      scenario_type TEXT NOT NULL,
      description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      rule_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const stCount = (database.prepare('SELECT COUNT(*) AS n FROM desensitization_strategy_templates').get() as any).n;
  if (stCount === 0) {
    const stInsert = database.prepare(`
      INSERT OR IGNORE INTO desensitization_strategy_templates
        (template_code, template_name, scenario_type, description, enabled, rule_ids_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, '[]', datetime('now'), datetime('now'))
    `);
    const stSeeds: [string, string, string, string][] = [
      ['tpl_general_desens',    '云端外发通用模板',   'general',              '适用于大多数云端外发场景的通用脱敏配置，按字段敏感度分级处理'],
      ['tpl_quality_pred',      '质量预测外发模板',   'quality_prediction',   '聚焦产品质量指标预测任务，对核心质量数据进行严格脱敏后外发'],
      ['tpl_process_adj',       '工艺调整外发模板',   'process_adjustment',   '工艺参数调整优化任务专用，保留关键控制变量的结构信息'],
      ['tpl_raw_material',      '原料分析外发模板',   'raw_material_analysis','原料质量分析场景，对批次/供应商等商业敏感信息进行全面屏蔽'],
    ];
    for (const row of stSeeds) {
      stInsert.run(...row);
    }
  }
}

// ── 字典管理种子数据：按当前真实工艺图谱（针状焦延迟焦化装置）回填 ──────────
// 注意：必须在 createAllTables 完成全部建表（含 raw_material_catalog / cp_graph_nodes /
// cp_graph_edges）之后调用，否则全新数据库上 migrateOldTables 先于建表执行会触发
// "no such table" 致命错误（这些表不在 SQL_MIGRATIONS 的 CREATE TABLE IF NOT EXISTS 列表中）。
/**
 * 演示图谱拓扑种子（节点/边）——实例数据，非行业知识，不进行业包。
 *
 * G0 行业包机制：原 seedProcessDictionaryData / seedConstraintRulesData /
 * seedFieldGovernanceData / seedEquipmentClassDefs 四个种子函数承载的区域/工段/原料/
 * 产品/字段字典/字段分级/约束规则/物理极值/设备类目等【行业知识】已全部迁入
 * industry-pack-service.ts 的 BUILTIN_NEEDLE_COKE_PACK（单一事实来源），由
 * importBuiltinNeedleCokePack 在首次安装时按"仅空表插入"语义导入。
 * 本函数仅保留演示装置的图谱节点/边回填（锚点节点齐备且 seed-* 节点不存在时执行）。
 */
function seedDemoGraphTopology(database: Database.Database, force = false): void {
  // #10：内置针状焦延迟焦化装置「完整真实工艺图谱」种子（节点 + 边 + 测点绑定）。
  //
  // 设计纲领（对齐 BUILTIN_NEEDLE_COKE_PACK 的 area_defs / stage_defs / equipment_classes / field_dictionary）：
  //   原料预处理区(PREP) → 延迟焦化区(COKE) → 分馏稳定区(FRAC) → 煅烧成型区(CALC)
  //   每个节点都落实 区域(parent_area_code) / 工段(parent_stage_code) / 设备类目(equipment_class) /
  //   物理位号(node_code)，并把字段字典里的工艺/原料/产品测点经 cp_graph_node_metrics 绑定到对应节点。
  //
  // 幂等与安全：
  //   - 仅当图谱**完全为空**时播种（存量库已有用户自建拓扑则整段跳过，绝不覆盖/删除用户数据）；
  //   - 节点 id 用确定性 'nc-xxx' 前缀（INSERT OR IGNORE，可重入）；
  //   - cp_graph_node_metrics.field_code 全局唯一：下表每个 field_code 只绑定到唯一节点（不冲突）；
  //   - 全程 try/catch + 单事务，播种失败不阻断启动（与原 seed 语义一致）。
  try {
    // force=true（#1 按工艺范围重置）：内置针状焦范围已清空但其它工艺包仍在 → 图谱非空，
    // 仍须强制补播 nc-* 拓扑（nc-* 为确定性 id + INSERT OR IGNORE，只补回针状焦、不碰他工艺）。
    if (!force) {
      const existing = (database.prepare(`SELECT COUNT(*) AS n FROM cp_graph_nodes`).get() as any).n;
      if (existing > 0) return; // 正常启动：非空图谱跳过，保护用户既有拓扑
    }

    // [node_id, node_type, display_name, x, y, unit, node_code, area, stage, equipment_class]
    const nodeSeeds: [string, string, string, number, number, string | null, string, string, string, string | null][] = [
      // ── 原料预处理区 PREP ──
      ['nc-f01',   'source',       'FCC油浆进料口',     80,  200, 't/h',    'F-01',  'PREP', 'PREP-SETTLE', null],
      ['nc-t101',  'tank',         '澄清沉降罐',         260, 200, null,     'T-101', 'PREP', 'PREP-SETTLE', 'drum_vessel'],
      ['nc-t102',  'tank',         '原料调合罐',         440, 200, 'g/cm³',  'T-102', 'PREP', 'PREP-BLEND',  'drum_vessel'],
      ['nc-f02',   'source',       '燃料气接入口',       260, 440, 'Nm³/h',  'F-02',  'COKE', 'COKE-HEAT',   null],
      // ── 延迟焦化区 COKE ──
      ['nc-h101',  'furnace',      '一号加热炉',         620, 120, '℃',      'H-101', 'COKE', 'COKE-HEAT',   'furnace'],
      ['nc-h102',  'furnace',      '二号加热炉',         620, 320, '℃',      'H-102', 'COKE', 'COKE-HEAT',   'furnace'],
      ['nc-dc101', 'coke-drum',    '一号焦炭塔',         820, 60,  'MPa',    'DC-101','COKE', 'COKE-REACT',  'coke_drum'],
      ['nc-dc102', 'coke-drum',    '二号焦炭塔',         820, 220, 'MPa',    'DC-102','COKE', 'COKE-REACT',  'coke_drum'],
      ['nc-dc103', 'coke-drum',    '三号焦炭塔',         820, 380, 'MPa',    'DC-103','COKE', 'COKE-REACT',  'coke_drum'],
      ['nc-sp02',  'sample',       '生针状焦采样点',     820, 520, null,     'SP-02', 'COKE', 'COKE-REACT',  null],
      // ── 分馏稳定区 FRAC ──
      ['nc-c101',  'fractionator', '焦化分馏塔',         1040,160, '℃',      'C-101', 'FRAC', 'FRAC-SEP',    'fractionator'],
      ['nc-t103',  'tank',         '循环油缓冲罐',       1040,380, null,     'T-103', 'FRAC', 'FRAC-SEP',    'drum_vessel'],
      ['nc-v101',  'unit',         '气体压缩稳定单元',   1240,120, null,     'V-101', 'FRAC', 'FRAC-COMP',   'other'],
      ['nc-sp01',  'sample',       '循环油采样点',       1240,380, null,     'SP-01', 'FRAC', 'FRAC-SEP',    null],
      ['nc-s02',   'sink',         '焦化轻烃产品出口',   1440,120, 't/h',    'S-02',  'FRAC', 'FRAC-COMP',   null],
      // ── 煅烧成型区 CALC ──
      ['nc-k201',  'furnace',      '回转窑煅烧炉',       1040,560, '℃',      'K-201', 'CALC', 'CALC-KILN',   'calciner'],
      ['nc-t201',  'tank',         '针状焦冷却输送仓',   1240,560, 'g/cm³',  'T-201', 'CALC', 'CALC-COOL',   'drum_vessel'],
      ['nc-s01',   'sink',         '针状焦成品出口',     1440,560, 't/h',    'S-01',  'CALC', 'CALC-COOL',   null],
    ];

    // [node_id, field_code, sort_order, is_external_send]
    // is_external_send=0 仅用于 C 类商业机密产品规格（真密度/晶粒尺寸/CTE，绝不外发）。
    const metricSeeds: [string, string, number, number][] = [
      ['nc-f01', 'rm_fcc_slurry_density_20', 1, 1],
      ['nc-f01', 'rm_fcc_slurry_sulfur',     2, 1],
      ['nc-f01', 'rm_fcc_slurry_ccr',        3, 1],
      ['nc-f01', 'rm_fcc_slurry_ash',        4, 1],
      ['nc-f02', 'rm_fuel_gas_heat_value',   1, 1],
      ['nc-f02', 'rm_fuel_gas_h2s',          2, 1],
      ['nc-t101','t101_interface_level',     1, 1],
      ['nc-t101','t101_settling_temp',       2, 1],
      ['nc-t102','density_20',               1, 1],
      ['nc-v101','v101_discharge_press',     1, 1],
      ['nc-v101','v101_interstage_temp',     2, 1],
      ['nc-h101','h101_outlet_temp',         1, 1],
      ['nc-h102','h102_outlet_temp',         1, 1],
      ['nc-dc101','dc101_top_pressure',      1, 1],
      ['nc-dc102','dc102_top_pressure',      1, 1],
      ['nc-dc103','dc103_top_pressure',      1, 1],
      ['nc-sp02','prod_green_coke_volatile', 1, 1],
      ['nc-sp02','prod_green_coke_moisture', 2, 1],
      ['nc-c101','c101_top_temp',            1, 1],
      ['nc-t103','recycle_ratio',            1, 1],
      ['nc-sp01','prod_circ_oil_density_20', 1, 1],
      ['nc-sp01','prod_circ_oil_ccr',        2, 1],
      ['nc-s02', 'prod_light_hc_density_20', 1, 1],
      ['nc-s02', 'prod_light_hc_distillation',2,1],
      ['nc-k201','calcination_temp',         1, 1],
      ['nc-t201','true_density',             1, 1],
      ['nc-s01', 'prod_needle_coke_true_density',    1, 0], // C 类·强制屏蔽
      ['nc-s01', 'prod_needle_coke_crystallite_size',2, 0], // C 类·强制屏蔽
      ['nc-s01', 'prod_needle_coke_cte',             3, 0], // C 类·强制屏蔽
      ['nc-s01', 'prod_needle_coke_sulfur',          4, 1], // B 类·可脱敏外发
    ];

    // [edge_id, from, to, edge_type, medium, is_feedback_loop]
    const edgeSeeds: [string, string, string, string, string, number][] = [
      ['nce-f01-t101',  'nc-f01',  'nc-t101', 'material', 'FCC油浆（催化裂化油浆）原料', 0],
      ['nce-t101-t102', 'nc-t101', 'nc-t102', 'material', '澄清脱固后油浆',             0],
      ['nce-t102-h101', 'nc-t102', 'nc-h101', 'material', '调合原料油',                 0],
      ['nce-t102-h102', 'nc-t102', 'nc-h102', 'material', '调合原料油',                 0],
      ['nce-f02-h101',  'nc-f02',  'nc-h101', 'energy',   '燃料气',                     0],
      ['nce-f02-h102',  'nc-f02',  'nc-h102', 'energy',   '燃料气',                     0],
      ['nce-h101-dc101','nc-h101', 'nc-dc101','material', '高温重油（约495℃）',         0],
      ['nce-h102-dc102','nc-h102', 'nc-dc102','material', '高温重油（约495℃）',         0],
      ['nce-h102-dc103','nc-h102', 'nc-dc103','material', '高温重油（约495℃）',         0],
      ['nce-dc101-c101','nc-dc101','nc-c101', 'material', '焦化油气',                   0],
      ['nce-dc102-c101','nc-dc102','nc-c101', 'material', '焦化油气',                   0],
      ['nce-dc103-c101','nc-dc103','nc-c101', 'material', '焦化油气',                   0],
      ['nce-dc101-k201','nc-dc101','nc-k201', 'material', '生针状焦',                   0],
      ['nce-dc102-k201','nc-dc102','nc-k201', 'material', '生针状焦',                   0],
      ['nce-dc103-k201','nc-dc103','nc-k201', 'material', '生针状焦',                   0],
      ['nce-dc103-sp02','nc-dc103','nc-sp02', 'material', '生针状焦采样',               0],
      ['nce-c101-t103', 'nc-c101', 'nc-t103', 'material', '塔底循环油（蜡油）',         0],
      ['nce-t103-h101', 'nc-t103', 'nc-h101', 'material', '循环油回炼',                 1], // 反馈回路
      ['nce-t103-sp01', 'nc-t103', 'nc-sp01', 'material', '循环油采样',                 0],
      ['nce-c101-v101', 'nc-c101', 'nc-v101', 'material', '塔顶油气',                   0],
      ['nce-v101-s02',  'nc-v101', 'nc-s02',  'material', '焦化轻烃产品',               0],
      ['nce-k201-t201', 'nc-k201', 'nc-t201', 'material', '煅烧针状焦',                 0],
      ['nce-t201-s01',  'nc-t201', 'nc-s01',  'material', '成品针状焦',                 0],
    ];

    const nodeInsert = database.prepare(`
      INSERT OR IGNORE INTO cp_graph_nodes
        (node_id, node_type, display_name, x, y, z, unit, node_code, parent_area_code, parent_stage_code, equipment_class, is_active)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 1)
    `);
    const metricInsert = database.prepare(`
      INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send)
      VALUES (?, ?, ?, ?)
    `);
    const edgeInsert = database.prepare(`
      INSERT OR IGNORE INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, is_feedback_loop, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);

    const seedTxn = database.transaction(() => {
      for (const [id, type, name, x, y, unit, code, area, stage, eqClass] of nodeSeeds) {
        nodeInsert.run(id, type, name, x, y, unit, code, area, stage, eqClass);
      }
      for (const [nid, fc, so, ext] of metricSeeds) metricInsert.run(nid, fc, so, ext);
      for (const [eid, from, to, type, medium, fb] of edgeSeeds) edgeInsert.run(eid, from, to, type, medium, fb);
    });
    seedTxn();
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 阶段 A：工艺定义种子（process_defs）+ 存量数据 process_code 回填。
 *
 * - INSERT OR IGNORE 内置针状焦工艺定义（process_code='needle_coke'）。
 * - 回填 nc-* 节点 + builtin-needle-coke 的区域/工段/字段字典行。
 * - 幂等：所有 UPDATE 仅更新 process_code IS NULL 的行，重入安全。
 * - try/catch：失败不阻断启动。
 */
function seedProcessDefs(database: Database.Database): void {
  try {
    database.prepare(`
      INSERT OR IGNORE INTO process_defs
        (process_code, process_name, industry, is_builtin, pack_id, sort_order)
      VALUES ('needle_coke', '针状焦延迟焦化', 'needle_coke_delayed_coking', 1, 'builtin-needle-coke', 0)
    `).run();

    database.prepare(
      "UPDATE cp_graph_nodes SET process_code = 'needle_coke' WHERE node_id LIKE 'nc-%' AND process_code IS NULL"
    ).run();
    database.prepare(
      "UPDATE cp_graph_area_defs SET process_code = 'needle_coke' WHERE pack_id = 'builtin-needle-coke' AND process_code IS NULL"
    ).run();
    database.prepare(
      "UPDATE cp_graph_stage_defs SET process_code = 'needle_coke' WHERE pack_id = 'builtin-needle-coke' AND process_code IS NULL"
    ).run();
    database.prepare(
      "UPDATE field_dictionary SET process_code = 'needle_coke' WHERE pack_id = 'builtin-needle-coke' AND process_code IS NULL"
    ).run();

    // B4 迁移：旧版把领域提示词块存全局键 app_settings['pack_prompt_domain_block']，
    // 现按工艺隔离改存 process_defs.prompt_domain_block。对升级库做一次性搬迁：
    // 仅当 needle_coke 行的 prompt_domain_block 仍为空且全局键存在时，把值搬进本工艺行。
    // 幂等：搬迁后 needle_coke 行非空 → 后续启动不再覆盖；全局键保留但已无人读取（废弃）。
    try {
      const needRow = database.prepare(
        "SELECT prompt_domain_block FROM process_defs WHERE process_code = 'needle_coke'"
      ).get() as { prompt_domain_block: string | null } | undefined;
      if (needRow && (needRow.prompt_domain_block == null || needRow.prompt_domain_block === '')) {
        const legacy = database.prepare(
          "SELECT setting_value FROM app_settings WHERE setting_key = 'pack_prompt_domain_block'"
        ).get() as { setting_value: string | null } | undefined;
        if (legacy && legacy.setting_value && legacy.setting_value.trim()) {
          database.prepare(
            "UPDATE process_defs SET prompt_domain_block = ?, updated_at = datetime('now') WHERE process_code = 'needle_coke'"
          ).run(legacy.setting_value);
        }
      }
    } catch { /* 全局键/列缺失时静默（新库无需搬迁） */ }
  } catch (e) {
    console.warn('[DB] seedProcessDefs 失败（不阻断启动）:', (e as Error).message);
  }
}

/**
 * #10 配套：管理员「重置为内置工艺图谱」。
 *
 * 清空当前图谱（节点 / 边 / 测点绑定 / 周期实体）并解除任务对已删周期的关联，
 * 随后调用 seedDemoGraphTopology 重新播种内置针状焦完整拓扑。
 *
 * 破坏性、不可撤销——IPC 层须 requireAdmin + Capability Token 二次确认后才可调用。
 * 删除期间临时关闭 foreign_keys（PRAGMA 在事务内为 no-op，故置于事务外），
 * 避免按 FK 顺序逐表删除的繁琐与误删风险；删除完毕恢复 ON 再播种。
 */
export function resetBuiltinGraphTopology(database: Database.Database): { nodeCount: number; edgeCount: number } {
  database.pragma('foreign_keys = OFF');
  try {
    const txn = database.transaction(() => {
      // #1：「重置为内置图谱」按工艺范围隔离——仅清除内置针状焦(process_code='needle_coke')
      // 与未分类(NULL，本厂自建/历史遗留)节点及其依赖，**保留其它已导入工艺包**（FCC/乙烯等）。
      // 此前为全库 DELETE，会连带摧毁所有导入工艺包 → 本修复改为范围内删除。
      const SCOPE = "(process_code = 'needle_coke' OR process_code IS NULL)";
      const inScope = `node_id IN (SELECT node_id FROM cp_graph_nodes WHERE ${SCOPE})`;
      // 测点绑定（按待删节点）
      database.prepare(`DELETE FROM cp_graph_node_metrics WHERE ${inScope}`).run();
      // 边（任一端落在待删节点；跨工艺边本不应存在，仍按 FK 安全清理）
      database.prepare(
        `DELETE FROM cp_graph_edges WHERE from_node IN (SELECT node_id FROM cp_graph_nodes WHERE ${SCOPE}) OR to_node IN (SELECT node_id FROM cp_graph_nodes WHERE ${SCOPE})`
      ).run();
      // 周期实体绑定在待删节点上 → 随范围一并清除（含其特征），并解除任务对这些周期的关联
      const cyclesInScope = `cycle_id IN (SELECT cycle_id FROM operation_cycles WHERE ${inScope})`;
      try { database.prepare(`DELETE FROM cycle_features WHERE ${cyclesInScope}`).run(); } catch { /* 表可能不存在，忽略 */ }
      try { database.prepare(`UPDATE analysis_tasks SET cycle_id = NULL, cycle_phase_hours = NULL WHERE ${cyclesInScope}`).run(); } catch { /* 列可能不存在，忽略 */ }
      database.prepare(`DELETE FROM operation_cycles WHERE ${inScope}`).run();
      // 节点本体（范围内）
      database.prepare(`DELETE FROM cp_graph_nodes WHERE ${SCOPE}`).run();
    });
    txn();
  } finally {
    database.pragma('foreign_keys = ON');
  }
  seedDemoGraphTopology(database, true); // force：针状焦范围已清空但他工艺包仍在 → 强制补播内置针状焦完整拓扑
  // 阶段 A：重新播种的 nc-* 节点 process_code 为 NULL，须立即回填 needle_coke，
  // 否则「按工艺过滤」下针状焦图谱为空，须等下次启动 seedProcessDefs 才生效。
  try {
    database.prepare(
      "UPDATE cp_graph_nodes SET process_code = 'needle_coke' WHERE node_id LIKE 'nc-%' AND process_code IS NULL"
    ).run();
  } catch { /* process_code 列缺失（旧库）时静默 */ }
  const nodeCount = (database.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get() as { n: number }).n;
  const edgeCount = (database.prepare('SELECT COUNT(*) AS n FROM cp_graph_edges').get() as { n: number }).n;
  return { nodeCount, edgeCount };
}

/**
 * 通用元规则种子（global 作用域）——跟具体工厂/图谱/工艺参数无关，新装即存在。
 *
 * 与 seedConstraintRulesData（绑定演示装置具体测点的示例规则，仅空表插入）不同：
 * 本函数对每条规则用 `INSERT OR IGNORE`（按唯一 rule_code 去重）**无条件幂等执行**，
 * 因此新库、已有库（即便已存在 13 条演示规则）都会被补齐这套通用元规则。
 *
 * 设计原则：只用「相对量 / 百分比 / 守恒律 / 时序连续性」，绝不绑定具体 field_code，
 * 故放到任何装置都成立。引擎评估按 rule_code 分派（见 rule-engine-service
 * evaluateGlobalConstraints / checkRestoredRecommendations），阈值取自 upper_bound。
 * target_scope_code 统一用 '*'（表示作用于全部）。
 */
/**
 * 内置针状焦包「后补」约束规则——存量库幂等补齐。
 *
 * 背景：importBuiltinNeedleCokePack 采用 skip + onlyIfEmpty 语义，约束表一旦非空（任何
 * 已播种过的库）就整段跳过。因此在 BUILTIN_NEEDLE_COKE_PACK 1.0.0 首版之后追加的针状焦
 * 专属规则，新装库能拿到，存量库却永远拿不到。本函数按唯一 rule_code `INSERT OR IGNORE`
 * 把这批后补规则补进存量库，与新装库对齐。
 *
 * 防复活护栏：仅当库中仍存在针状焦包的首版信标规则（RULE-SAFETY-CALC-TEMP）时才补写——
 * 若用户已删除针状焦包或仅导入了其他工艺包，则不向其「复活」针状焦专属规则（与 onlyIfEmpty
 * 的设计意图一致）。规则数据从 BUILTIN_NEEDLE_COKE_PACK（单一事实来源）按 rule_code 过滤派生，
 * 避免与 industry-pack-service.ts 的定义漂移。
 */
const NEEDLE_COKE_BACKFILL_RULE_CODES = new Set([
  'RULE-SAFETY-DC102-PRESSURE',
  'RULE-SAFETY-DC103-PRESSURE',
  'RULE-LIMIT-DENSITY-20',
  'RULE-LIMIT-RECYCLE-RATIO',
  'RULE-RAWMAT-FCC-ASH',
  'RULE-LIMIT-GREEN-COKE-VOLATILE',
  'RULE-LIMIT-NEEDLE-COKE-SULFUR',
  // T-101 沉降罐 / V-101 压缩稳定补测点配套规则（丰实空节点）
  'RULE-LIMIT-T101-INTERFACE',
  'RULE-LIMIT-T101-SETTLE-TEMP',
  'RULE-SAFETY-V101-DISCHARGE',
  'RULE-LIMIT-V101-INTERSTAGE',
]);

export function backfillNeedleCokeConstraintRules(database: Database.Database): void {
  try {
    // 信标：首版 13 条中的安全规则仍在 → 针状焦包确在库，补写才合法
    const anchor = database.prepare(
      "SELECT 1 FROM constraint_rules WHERE rule_code = 'RULE-SAFETY-CALC-TEMP' LIMIT 1"
    ).get();
    if (!anchor) return;

    const rules = (BUILTIN_NEEDLE_COKE_PACK.payload.constraint_rules || [])
      .filter((r) => NEEDLE_COKE_BACKFILL_RULE_CODES.has(r.rule_code));
    if (!rules.length) return;

    const insert = database.prepare(`
      INSERT OR IGNORE INTO constraint_rules
        (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
         trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, pack_id, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const r of rules) {
      insert.run(
        r.rule_code, r.rule_name, r.rule_type, r.target_scope_type, r.target_scope_code,
        r.trigger_expression, r.lower_bound ?? null, r.upper_bound ?? null,
        r.priority_level || 'medium', r.hit_action || 'warn', r.rule_description ?? null,
        BUILTIN_PACK_ID,
      );
    }
  } catch { /* 列缺失（极旧库）等异常静默，不阻断启动 */ }
}

// T-101 沉降罐 / V-101 压缩稳定「补测点」：让原本空节点也落实指标。
// importBuiltinNeedleCokePack 是 skip+onlyIfEmpty，seedDemoGraphTopology 图谱非空即整段跳过，
// 故 1.0.0 之后为这两个节点新增的字段/分级/极值/测点绑定不会进存量库。此处按 field_code/param_code
// 幂等补写（仅当针状焦包仍在库、对应节点仍存在时），让存量库与新装库一致。
const NEEDLE_COKE_ENRICH_FIELD_CODES = new Set([
  't101_interface_level', 't101_settling_temp', 'v101_discharge_press', 'v101_interstage_temp',
]);
// 新增字段→节点的测点绑定（pack 不含 node_metrics，故此映射在此维护）
const NEEDLE_COKE_ENRICH_METRICS: [string, string, number, number][] = [
  ['nc-t101', 't101_interface_level', 1, 1],
  ['nc-t101', 't101_settling_temp',   2, 1],
  ['nc-v101', 'v101_discharge_press', 1, 1],
  ['nc-v101', 'v101_interstage_temp', 2, 1],
];
export function backfillNeedleCokeNodeEnrichment(database: Database.Database): void {
  try {
    // 信标：针状焦包确在库（沿用约束规则 backfill 同款锚点）才补写
    const anchor = database.prepare(
      "SELECT 1 FROM constraint_rules WHERE rule_code = 'RULE-SAFETY-CALC-TEMP' LIMIT 1"
    ).get();
    if (!anchor) return;

    const payload = BUILTIN_NEEDLE_COKE_PACK.payload;
    // ① 字段字典
    const dictRows = (payload.field_dictionary || []).filter((f) => NEEDLE_COKE_ENRICH_FIELD_CODES.has(f.field_code));
    const dictIns = database.prepare(`INSERT OR IGNORE INTO field_dictionary
      (field_name, unit, data_type, field_category, standard_field_type, sensitivity_level, masking_required,
       safe_range_min, safe_range_max, constraint_type, description, pack_id, process_code, field_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needle_coke', ?)`);
    for (const f of dictRows) {
      dictIns.run(
        f.field_name, f.unit ?? null, 'number', f.field_category ?? null,
        f.standard_field_type ?? null, f.sensitivity_level || 'medium', 0,
        f.safe_range_min ?? null, f.safe_range_max ?? null, 'soft', f.description ?? null,
        BUILTIN_PACK_ID, f.field_code,
      );
    }
    // ② 字段分级（restore/send 由 classification 派生，与 importPack 同口径）
    const clsRows = (payload.field_classification || []).filter((c) => NEEDLE_COKE_ENRICH_FIELD_CODES.has(c.field_code));
    const clsIns = database.prepare(`INSERT OR IGNORE INTO field_classification
      (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, pack_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const c of clsRows) {
      const [restore, send] = c.classification === 'A' ? [1, 1] : c.classification === 'C' ? [0, 0] : [0, 1];
      clsIns.run(c.field_code, c.field_category, c.classification, restore, send, c.notes ?? null, BUILTIN_PACK_ID);
    }
    // ③ 物理极值
    const limRows = (payload.industrial_limits || []).filter((il) => NEEDLE_COKE_ENRICH_FIELD_CODES.has(il.param_code));
    const limIns = database.prepare(`INSERT OR IGNORE INTO industrial_limits
      (param_code, param_name, min_value, max_value, unit, pack_id) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const il of limRows) {
      limIns.run(il.param_code, il.param_name, il.min_value, il.max_value, il.unit ?? null, BUILTIN_PACK_ID);
    }
    // ④ 节点-测点绑定（仅当节点存在；INSERT OR IGNORE 幂等）
    const metricIns = database.prepare(`INSERT OR IGNORE INTO cp_graph_node_metrics
      (node_id, field_code, sort_order, is_external_send) VALUES (?, ?, ?, ?)`);
    for (const [nodeId, fieldCode, sort, ext] of NEEDLE_COKE_ENRICH_METRICS) {
      const nodeExists = database.prepare('SELECT 1 FROM cp_graph_nodes WHERE node_id = ?').get(nodeId);
      if (nodeExists) metricIns.run(nodeId, fieldCode, sort, ext);
    }
  } catch { /* 列缺失（极旧库）等异常静默，不阻断启动 */ }
}

function seedUniversalConstraintRules(database: Database.Database): void {
  const insert = database.prepare(`
    INSERT OR IGNORE INTO constraint_rules
      (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
       trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  type GSeed = [string, string, string, string, number | null, number | null, string, string, string];
  // [rule_code, rule_name, rule_type, trigger_expression, lower_bound, upper_bound(=阈值), priority, hit_action, description]
  const seeds: GSeed[] = [
    ['GLOBAL-STEP-CHANGE', '单次调整幅度约束', 'forbidden_adjustment',
      '任一参数单次设定值调整幅度 > 其量程(安全区间跨度)的 20% 须经安全确认',
      null, 20, 'high', 'block',
      '通用安全网：建议值相对当前值的调整幅度超过该参数量程(safe_range 上下界之差)的 20% 时阻断，防止大阶跃引发工艺/设备风险。用占量程百分比判定，与具体参数无关。'],
    ['GLOBAL-SP-DEVIATION', '设定值-实际值偏差约束', 'deviation_control',
      '实际值偏离设定值 > 量程的 15% 提示控制回路异常',
      null, 15, 'medium', 'warn',
      '通用安全网：实际值与设定值之差超过该参数量程的 15% 时预警，提示控制回路可能异常。纯相对量，与具体参数无关。'],
    ['GLOBAL-SUSTAINED-VIOLATION', '持续越限升级约束', 'sustained_violation',
      '某参数在 T-2/T-1/T₀ 连续 3 个时间点均超出其安全区间 → 由预警升级为阻断',
      null, 3, 'high', 'block',
      '通用安全网：参数在最近连续 3 个时间点(T-2/T-1/T₀)都超出其自身 safe_range 时升级为阻断。结合时序与各字段自带区间，与具体参数无关。'],
    ['GLOBAL-MASS-BALANCE', '物料平衡闭合约束', 'mass_balance',
      '任一节点进出物料流量偏差 > ±5% 视为质量不守恒',
      null, 5, 'medium', 'warn',
      '通用安全网：按图谱边 flow_quantity 对每个节点核算进出物料流量，偏差超过 ±5% 时预警(质量守恒)。与具体介质无关。'],
    ['GLOBAL-PHYSICAL-SANITY', '物理合理性约束', 'physical_sanity',
      '百分比类指标须 0–100；浓度/密度/流量/绝对压力须非负',
      null, null, 'high', 'block',
      '通用安全网：按字段单位做物理合理性兜底——百分比(%)类指标必须落在 0–100，浓度/密度/流量/绝对压力类不得为负。与具体参数无关。'],
    ['GLOBAL-FLAMMABILITY-MARGIN', '燃爆裕度约束', 'flammability_margin',
      '可燃介质环境下氧含量接近其爆炸区间(LEL/UEL) 或落入区间时预警；可燃介质温度≥自燃点时预警',
      null, 20, 'high', 'warn',
      '平台安全网：按图谱边介质(medium)归一匹配燃爆属性库——若任务含氧含量类指标且其值落入该可燃介质 [LEL, UEL] 体积%区间或距边界 < 20%(可配)即预警；无氧含量数据时以"可燃介质 + 温度≥自燃点"兜底。按物质危险性自动生效，与具体装置无关。'],
    ['GLOBAL-ENERGY-BALANCE', '能量平衡闭合约束', 'energy_balance',
      '任一节点进出能量流偏差 > ±5% 视为能量不守恒',
      null, 5, 'medium', 'warn',
      '通用安全网：按图谱能量边(edge_type=energy 的 flow_quantity)对每个节点核算进出能量流，偏差超过 ±5% 时预警(能量守恒)，与物料平衡对称。能量流数据稀疏时静默跳过，与具体介质无关。'],
    ['GLOBAL-RATE-SPIKE', '变化率突变约束', 'rate_spike',
      '任一参数相邻时间点变化幅度 > 其量程的 30% 视为突变',
      null, 30, 'medium', 'warn',
      '通用安全网：复用时序导数，对每个参数计算相邻时间点(T₀ vs T-1)变化幅度占量程(safe_range 跨度)百分比，超过 30% 时预警，是 GLOBAL-STEP-CHANGE(建议侧)在真实运行数据侧的补充。时序不全时静默跳过，与具体参数无关。'],
  ];

  for (const s of seeds) {
    insert.run(s[0], s[1], s[2], 'global', '*', s[3], s[4], s[5], s[6], s[7], s[8]);
  }
}

// ── H2 审计哈希链：回填存量行 ───────────────────────────────────────────────
// 对 entry_hash IS NULL 的行（含全新库无任何行的情况）按 id 顺序建链；
// 已有 entry_hash 的行跳过（防止重复启动重算导致链断裂）。
// 创世锚 = SHA256('GENESIS_COGNI_G_AUDIT_CHAIN_V1')，任何安装实例共享同一常量。
export const AUDIT_CHAIN_GENESIS = crypto.createHash('sha256')
  .update('GENESIS_COGNI_G_AUDIT_CHAIN_V1')
  .digest('hex');

export function computeAuditEntryHash(
  prevHash: string,
  id: number,
  action_code: string,
  action_target_type: string,
  action_target_id: number,
  action_target_uuid: string | null,
  operator_name: string,
  detail_json: string | null,
  created_at: string,
): string {
  const canonical = [
    prevHash,
    String(id),
    action_code,
    action_target_type,
    String(action_target_id),
    action_target_uuid ?? '',
    operator_name,
    detail_json ?? '',
    created_at,
  ].join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function backfillAuditChain(database: Database.Database): void {
  // 只回填尚无 entry_hash 的存量行；全量为新库时行数为 0，直接跳过
  const unfilledCount = (database.prepare(
    'SELECT COUNT(*) AS n FROM audit_logs WHERE entry_hash IS NULL'
  ).get() as any).n;
  if (unfilledCount === 0) return;

  const rows = database.prepare(
    'SELECT id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at FROM audit_logs WHERE entry_hash IS NULL ORDER BY id ASC'
  ).all() as Array<{
    id: number; action_code: string; action_target_type: string;
    action_target_id: number; action_target_uuid: string | null;
    operator_name: string; detail_json: string | null; created_at: string;
  }>;

  // 找最近一条已有 entry_hash 的行（若存量行有部分已回填）；否则从创世锚开始
  const lastFilled = database.prepare(
    'SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1'
  ).get() as { entry_hash: string } | undefined;
  let prevHash = lastFilled ? lastFilled.entry_hash : AUDIT_CHAIN_GENESIS;

  const update = database.prepare(
    'UPDATE audit_logs SET prev_hash = ?, entry_hash = ? WHERE id = ?'
  );
  const backfill = database.transaction(() => {
    for (const row of rows) {
      const h = computeAuditEntryHash(
        prevHash, row.id, row.action_code, row.action_target_type,
        row.action_target_id, row.action_target_uuid,
        row.operator_name, row.detail_json, row.created_at,
      );
      update.run(prevHash, h, row.id);
      prevHash = h;
    }
  });
  backfill();
}