import { TaskType, TaskSource, TaskStatus, ConfidentialityLevel } from '../enums';

export interface AnalysisTask {
  id: number;
  task_code: string;
  task_name: string;
  task_type: TaskType;
  task_source: TaskSource;
  linked_batch_code: string | null;
  plant_code: string | null;
  shift_code: string | null;
  operator_name: string | null;
  creator_name: string;
  /** P0-#2 任务归属稳定主键（→users.id）；NULL=无主（仅 admin 可见）。creator_name 降级为展示标签。 */
  creator_user_id: number | null;
  /** V6.1 R3：生产批次任务的责任人/执行人；NULL 表示尚未分派。 */
  responsible_user_id?: number | null;
  executor_user_id?: number | null;
  confidentiality_level: ConfidentialityLevel;
  outbound_permission: boolean;
  task_status: TaskStatus;
  target_summary: string;
  constraint_summary: string | null;
  expert_note: string | null;
  review_status: string | null;
  feedback_status: string | null;
  created_at: string;
  updated_at: string;
  // 软归档字段（migration 添加，旧记录为 null）
  is_archived?: number | null;
  archived_at?: string | null;
  pre_archive_status?: string | null;
  // 分析完成时间：模型调用完成、状态转为 result_generated 的时刻
  analysis_completed_at?: string | null;
  // 运行模式：cloud_only / local_only / hybrid（任务调用完成后写入，记录"实际使用过的"模式）
  routing_mode?: string | null;
  // 2026-06-09：任务级锁定的运行策略（创建时选定，覆盖全局 ai_routing_config.policy）
  // null = 不锁定，跟随全局默认；否则为 cloud_only/local_only/hybrid 之一
  forced_routing_policy?: string | null;
  // P0-A3：任务关联操作周期（可选）。cycle_id → operation_cycles；
  // cycle_phase_hours = 数据对应周期内第几小时（供六层包/ML 特征注入工况相位）
  cycle_id?: number | null;
  cycle_phase_hours?: number | null;
  // 阶段 A/B4：任务所属工艺（→ process_defs.process_code）。导入子图或文件来源建任务时落定。
  // 用于按工艺隔离领域提示词块 / CBR 相似案例 / Few-Shot 召回（1 任务 = 1 工艺）。NULL=未分类。
  process_code?: string | null;
  /** V6.0 F1/F3：任务的权威生产批次锚点；文件来源任务可留空，之后再关联。 */
  production_batch_id?: string | null;
  runtime_mode?: string | null;
  evidence_status?: string | null;
  /** V6.8 RV2：按任务当前非空值重算的来源概览；与批次对齐内部状态 evidence_status 分离。 */
  value_evidence_basis?: {
    basis: 'empty' | 'file_source' | 'batch_confirmed' | 'manual_entry' | 'scaleup_basis' | 'mixed' | 'unclassified';
    total: number;
    file: number;
    batch: number;
    manual: number;
    scaleup_basis: number;
    unclassified: number;
  };
  data_quality_grade?: string | null;
  /** V6.7 J86：任务上下文沿用数据库行的来源标记，供归档训练台账传播。 */
  data_origin?: string | null;
  /** #12/#22：未读标志（1=流转到新中心未点开；0=已读）。 */
  unread?: number;
}

export interface RawMaterialCondition {
  id: number;
  task_id: number;
  material_type_code: string;
  material_type_name: string;
  material_batch_code: string | null;
  supplier_code: string | null;
  source_note: string | null;
  is_replaceable: boolean;
  procurement_constraint: string | null;
  raw_note: string | null;
}

export interface RawMaterialMetricValue {
  id: number;
  task_id: number;
  task_raw_material_id: number;
  field_code: string;
  field_name: string;
  value_number: number | null;
  value_text: string | null;
  /** V6.7 J49：窗口标准差（`{field}__std` 的取值来源）。人工录入的任务留 NULL。 */
  fluctuation_value?: number | null;
  unit: string | null;
  is_external_send: boolean;
  expert_comment: string | null;
  evidence_state?: 'file' | 'batch' | 'manual_entry' | 'manual_modified' | 'mismatch' | 'scaleup_basis' | 'unclassified';
}

export interface RawMaterialMetricDefinition {
  id: number;
  field_code: string;
  field_name: string;
  data_type: string;
  unit: string | null;
  allow_external_send: boolean;
  is_key_metric: boolean;
  description: string | null;
  enabled: boolean;
}
