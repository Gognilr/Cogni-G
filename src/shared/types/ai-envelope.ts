/**
 * ai-envelope.ts — GD-1 统一 AI 结果契约
 *
 * Phase 8 Stage 0 核心接口：四个"大脑"（XGBoost / 规则引擎 / 本地LLM / 云端LLM）
 * 统一输出此信封。编排器与报告层只认信封，不认来源——新增大脑零改下游。
 *
 * 使用规则：
 *   - 所有产出预测/建议/报告的路径最终返回 AIResultEnvelope<T>
 *   - XGBoost / 规则引擎现有返回值通过 wrapAsEnvelope() 适配，不改其内部实现
 *   - desens_state 由调用链决定，不由大脑自行设置
 */

// ── 枚举 / 联合类型 ─────────────────────────────────────────────────────────

/** 大脑类型：产出结果的计算单元 */
export type BrainType =
  | 'xgboost'       // 本地 XGBoost 定量预测
  | 'rule_engine'   // 规则引擎
  | 'local_llm'     // 本地 LLM（Ollama/vLLM 等）
  | 'cloud_llm';    // 云端 LLM（OpenAI/DeepSeek/Claude 等）

/** Provider 种类（更粗粒度的分类，用于安全/脱敏策略判断） */
export type ProviderKind =
  | 'builtin'   // 内置大脑：xgboost / rule_engine（不走网络）
  | 'local'     // 本地网络：local_llm（不出本机/局域网）
  | 'cloud';    // 公网：cloud_llm（需脱敏 + 出站审批）

/** 数据脱敏状态（本次结果对应的输入数据处于什么脱敏态） */
export type DesensState =
  | 'raw'            // 原始数据（local/builtin 路径）
  | 'desensitized'   // 已脱敏（送往云端的 payload）
  | 'restored'       // 已逆向脱敏还原（云端返回后经程序化还原）
  | 'not_applicable'; // 不涉及（如纯规则引擎场景）

/** 结果状态 */
export type EnvelopeStatus =
  | 'ok'       // 正常
  | 'degraded' // 降级（如本地超时、fallback 到 XGBoost）
  | 'failed';  // 失败

/** OOD 状态（复用 ADV-1 语义） */
export type OodStatus = 'in_dist' | 'near_boundary' | 'out_of_dist';

/** 升级到云端的原因 */
export type EscalationReason =
  | 'low_trust'         // trust_score 低于阈值
  | 'ood'               // 工况超出训练分布
  | 'rule_violation'    // 规则引擎拦截
  | 'low_confidence'    // confidence_score 低于阈值
  | 'manual_override'   // 操作员手动强制升级
  | 'complexity'        // 编排器判定任务复杂度超过本地能力
  | 'local_timeout';    // 本地推理超时

// ── 核心信封 ─────────────────────────────────────────────────────────────────

/**
 * AIResultEnvelope<T> — 统一 AI 结果信封
 *
 * 泛型 T = 结果主体的具体类型，由调用方按需指定：
 *   - XGBoost 路径：T = PredictionOutput
 *   - 规则引擎路径：T = RuleCheckResult
 *   - LLM 路径：T = RecommendationPayload | ReportText
 */
export interface AIResultEnvelope<T = unknown> {
  // —— Provenance（来源标识，写入 GD-5 血缘）——————————————————————
  brain_type: BrainType;
  model_id: string | null;       // provider id / 'xgboost' / 'rule_engine'
  model_version: string | null;  // 模型版本号或 ML 训练版本
  provider_kind: ProviderKind;

  // —— 结果主体 ————————————————————————————————————————————————————
  payload: T;

  // —— 可信度三件套（复用 Phase 2 / ADV-1 字段语义）——————————————
  confidence_score: number | null;   // 0-1，Phase 2 综合可信度
  trust_score: number | null;        // 0-1，ADV-1 五维加权几何平均
  trust_breakdown: Record<string, number> | null; // 五维分解 {d1_ood,d2_interval,...}
  ood_status: OodStatus | null;

  // —— 安全态（由调用链决定，不由大脑自行设置）—————————————————————
  desens_state: DesensState;

  // —— 元数据 ———————————————————————————————————————————————————————
  task_id: number;
  generated_at: string;             // ISO8601
  latency_ms: number | null;

  // —— 降级/错误 ————————————————————————————————————————————————————
  status: EnvelopeStatus;
  degraded_reason: string | null;   // 降级时记录原因（如 'local_timeout_120s'）
}

// ── 编排器决策结构 ───────────────────────────────────────────────────────────

/** 路由模式（与 ai_routing_config.policy 对应） */
export type RoutingPolicy = 'cloud_only' | 'local_only' | 'hybrid';

/** 编排器输入（调用 decide() 时传入） */
export interface OrchestratorInput {
  task_id: number;
  interactive: boolean;                 // true=交互(14B)，false=离线深度(32B)
  // 来自 ML 预测的信号（可空，无信号时保守升级）
  trust_score?: number | null;
  confidence_score?: number | null;
  ood_status?: OodStatus | null;
  rule_violations?: number;             // 规则引擎拦截条数
  manual_override?: 'force_local' | 'force_cloud' | null;
  /**
   * 2026-06-09：运行模式收紧到任务级——任务创建时可"锁定"专属策略
   * （analysis_tasks.forced_routing_policy），届时本字段覆盖全局 ai_routing_config.policy，
   * 防止他人事后切换全局开关而意外改变敏感任务的数据外发路径。
   * null/undefined = 不锁定，沿用全局策略（向下兼容现状）。
   */
  forced_policy?: RoutingPolicy | null;
}

/** 编排器路由决策（preview + execute 共用） */
export interface OrchestratorDecision {
  routing_mode: RoutingPolicy;
  route_path: BrainType[];              // 执行顺序，如 ['xgboost','local_llm','cloud_llm']
  selected_local_provider_id: string | null;
  will_escalate: boolean;               // 是否会升级到云端
  escalation_reason: EscalationReason | null;
  explanation: string;                  // 可解释文本（前端路由预告 + 写入血缘）
}

// ── 工具函数：适配器 ─────────────────────────────────────────────────────────

/**
 * wrapAsEnvelope — 将现有 XGBoost/规则引擎结果包装为统一信封。
 * 不改任何现有内部实现，只在输出层适配。
 */
export function wrapAsEnvelope<T>(params: {
  brain_type: BrainType;
  model_id: string | null;
  model_version: string | null;
  provider_kind: ProviderKind;
  payload: T;
  task_id: number;
  confidence_score?: number | null;
  trust_score?: number | null;
  trust_breakdown?: Record<string, number> | null;
  ood_status?: OodStatus | null;
  desens_state?: DesensState;
  latency_ms?: number | null;
  status?: EnvelopeStatus;
  degraded_reason?: string | null;
}): AIResultEnvelope<T> {
  return {
    brain_type: params.brain_type,
    model_id: params.model_id,
    model_version: params.model_version,
    provider_kind: params.provider_kind,
    payload: params.payload,
    confidence_score: params.confidence_score ?? null,
    trust_score: params.trust_score ?? null,
    trust_breakdown: params.trust_breakdown ?? null,
    ood_status: params.ood_status ?? null,
    desens_state: params.desens_state ?? 'not_applicable',
    task_id: params.task_id,
    generated_at: new Date().toISOString(),
    latency_ms: params.latency_ms ?? null,
    status: params.status ?? 'ok',
    degraded_reason: params.degraded_reason ?? null,
  };
}
