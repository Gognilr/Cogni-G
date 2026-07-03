import Database from 'better-sqlite3';

/** W2-1：全部建表 DDL 从 database.ts 机械迁入（行号搬运，不改内容）*/
export function createCoreSchema(database: Database.Database): void {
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
}
