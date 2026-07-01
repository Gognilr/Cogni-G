# Phase 8 · Stage 0 全局契约层 — 技术设计定稿

> **状态**：设计冻结（2026-05-31）。本文件是 Phase 8 全部施工的唯一图纸。
> **原则**：契约先行，地基一次浇筑。Stage 1-4 只允许"消费"本文定义的结构，不允许新增跨模式契约。
> **已锁定的三项关键取舍**（用户拍板）：
> 1. RAG 向量存 **Python ML 服务侧**（faiss/numpy），SQLite 只存规则文本 + vector_id 引用
> 2. 外发人工核验 = **独立出站审批机制**（不复用 Capability Token），独立弹窗 + 独立审计表 + 独立审批单状态机
> 3. 本地专属丰富数据 = **新建独立本地上下文层** `LocalContextPack`，只在 `provider_type=local` 注入，永不进脱敏管道、永不出网

---

## 0. 总览：新增 5 张表 + 1 处 JSON 扩展 + Python 侧向量库

| # | 表名 | 服务的契约 | 依赖 |
|---|------|-----------|------|
| T1 | `ai_routing_config` | GD-3 路由策略=数据 | 无 |
| T2 | `local_knowledge_docs` | 本地上下文层 / RAG 源 | 无 |
| T3 | `outbound_security_audits` | GD-2 脱敏安全闸 + 出站审批 | task / snapshot |
| T4 | `distillation_corpus` | GD-4 反哺语料超集 | task / snapshot / T3 |
| T5 | `ai_inference_lineage` | GD-5 模型血缘 | task / snapshot / rec / T3 |
| 扩展 | `model_providers_config`（JSON blob）追加字段 | GD-7 热插拔 | 无（非破坏） |
| Python | `ml/models/rag_index/`（faiss + id_map） | GD-4 RAG 检索层 | — |

**迁移顺序**：T1 → T2 → T3 → T4 → T5（database.ts migrations 数组按此追加；现有 57 张表 → 62 张）。
**非破坏保证**：全部为 `CREATE TABLE IF NOT EXISTS` 新增；`model_providers_config` 仅追加可选字段；**不 ALTER 任何现有表、不改任何现有列**。模式 A 路径零触碰。

---

## GD-1 · 统一 AI 结果契约（TS 接口，无表）

四个"大脑"（XGBoost / 规则引擎 / 本地 LLM / 云端 LLM）统一输出此信封。编排器与报告层只认信封，不认来源。新增大脑零改下游。

```typescript
// src/shared/types/ai-envelope.ts
export type BrainType = 'xgboost' | 'rule_engine' | 'local_llm' | 'cloud_llm';
export type ProviderKind = 'builtin' | 'local' | 'cloud';   // builtin = xgboost/规则引擎
export type DesensState = 'raw' | 'desensitized' | 'restored' | 'not_applicable';
export type EnvelopeStatus = 'ok' | 'degraded' | 'failed';
export type OodStatus = 'in_dist' | 'near_boundary' | 'out_of_dist';

export interface AIResultEnvelope<T = unknown> {
  // —— 来源标识（provenance，写入 GD-5 血缘）——
  brain_type: BrainType;
  model_id: string | null;            // provider id / 'xgboost' / 'rule_engine'
  model_version: string | null;
  provider_kind: ProviderKind;

  // —— 结果主体 ——
  payload: T;                         // 预测/建议/报告，具体类型由调用方泛型指定

  // —— 可信度三件套（复用现有字段语义）——
  confidence_score: number | null;    // 0-1，Phase 2
  trust_score: number | null;         // 0-1，ADV-1 五维
  trust_breakdown: Record<string, number> | null;
  ood_status: OodStatus | null;

  // —— 安全态 ——
  desens_state: DesensState;          // 该结果对应数据的脱敏状态

  // —— 元数据 ——
  task_id: number;
  generated_at: string;               // ISO8601
  latency_ms: number | null;

  // —— 降级/错误 ——
  status: EnvelopeStatus;
  degraded_reason: string | null;
}
```

**约束**：任何产出预测/建议/报告的代码路径，最终都必须返回 `AIResultEnvelope`。XGBoost 与规则引擎的现有返回值由一个 `wrapAsEnvelope()` 适配器包装，不改它们内部实现。

---

## GD-2 · 脱敏安全闸 + 独立出站审批（T3 表 + 服务 + 状态机）

### T3 表：`outbound_security_audits`

```sql
CREATE TABLE IF NOT EXISTS outbound_security_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  approval_uuid TEXT NOT NULL UNIQUE,        -- 出站审批单号（UUID）
  task_id INTEGER NOT NULL,
  snapshot_id TEXT,                          -- 关联 decision_snapshots

  -- 目标（绝不存 api_key）
  target_provider_id TEXT NOT NULL,
  target_provider_type TEXT NOT NULL,        -- 恒为 'cloud'（local 不入此表）
  target_endpoint TEXT,                      -- 域名级端点，脱敏展示用

  -- 脱敏核验快照
  desensitization_required INTEGER NOT NULL DEFAULT 1,
  desensitization_applied INTEGER NOT NULL DEFAULT 0,
  field_total_count INTEGER,
  field_a_count INTEGER,                     -- A类·可还原
  field_b_count INTEGER,                     -- B类·仅代号
  field_c_blocked_count INTEGER,             -- C类·屏蔽不外发
  desens_field_map_json TEXT,                -- 字段对照表快照 [{real_label, alias, class}]

  -- 出站内容指纹
  payload_hash TEXT NOT NULL,                -- sha256(完整出站 payload)
  payload_token_estimate INTEGER,
  payload_cost_estimate REAL,
  skeleton_included INTEGER NOT NULL DEFAULT 0,
  skeleton_text TEXT,                        -- 本地LLM提炼的逻辑骨架（脱敏态，供审阅）

  -- 升级原因（可解释）
  escalation_reason TEXT,                    -- low_trust|ood|rule_violation|low_confidence|manual_override|complexity
  escalation_detail_json TEXT,               -- {trust:0.41, ood:'out_of_dist', threshold:0.60}

  -- 双签：系统签 + 人工签
  system_sign TEXT NOT NULL,                 -- sha256(决策内容)，系统自动签
  status TEXT NOT NULL DEFAULT 'pending',    -- pending|approved|rejected|sent|completed|expired
  operator_name TEXT,
  operator_approved INTEGER,                 -- 0/1
  approval_at DATETIME,
  approval_note TEXT,

  -- 发送结果
  sent_at DATETIME,
  send_result TEXT,                          -- success|failed
  expires_at DATETIME,                       -- 审批单有效期（默认 +10min，防陈旧批准）

  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_outbound_audit_task   ON outbound_security_audits(task_id);
CREATE INDEX IF NOT EXISTS idx_outbound_audit_status ON outbound_security_audits(status);
CREATE INDEX IF NOT EXISTS idx_outbound_audit_uuid   ON outbound_security_audits(approval_uuid);
```

### 出站安全闸服务（唯一收口点）

```typescript
// src/services/outbound-security-gate.ts
export type EscalationReason =
  | 'low_trust' | 'ood' | 'rule_violation'
  | 'low_confidence' | 'manual_override' | 'complexity';

export interface OutboundGateRequest {
  task_id: number;
  snapshot_id: string;
  resolved_provider: ModelProviderConfig;     // 编排器解析出的目标 provider
  desensitized_package: Record<string, unknown>;
  logic_skeleton?: string;                    // 本地LLM提炼的骨架（如有）
  escalation_reason: EscalationReason;
  escalation_detail: Record<string, unknown>;
}

export interface OutboundFieldSummary {
  total: number; a: number; b: number; c_blocked: number;
  map: Array<{ real_label: string; alias: string; class: 'A' | 'B' | 'C' }>;
}

export interface OutboundGateDecision {
  approval_uuid: string;
  requires_approval: boolean;                 // cloud=true；local 不会进此服务
  desensitization_applied: boolean;
  payload_hash: string;
  field_summary: OutboundFieldSummary;
  token_estimate: number;
  cost_estimate: number;
  skeleton_text?: string;
  escalation_reason: EscalationReason;
  escalation_detail: Record<string, unknown>;
  expires_at: string;
  status: 'pending';
}

export class OutboundSecurityGate {
  /** 唯一收口：任何 cloud 外发前必经。创建 pending 审批单，返回核验详情供前端弹窗。 */
  prepare(req: OutboundGateRequest): OutboundGateDecision;

  /** 操作员批准（独立机制，非 capability token）。校验未过期 → status=approved。 */
  approve(approvalUuid: string, operator: string, note?: string): IpcResult<void>;

  /** 操作员放弃。status=rejected，发送被永久阻断。 */
  reject(approvalUuid: string, operator: string, note?: string): IpcResult<void>;

  /** 实际发送前消费：必须 status=approved 且未过期，否则拒发。发送后置 sent/completed。 */
  consume(approvalUuid: string): { allowed: boolean; reason?: string };
}
```

### 审批单状态机
```
prepare() ─► pending ──approve()──► approved ──consume()──► sent ──► completed
                │                                              │
            reject()                                       send失败
                ▼                                              ▼
            rejected（永久阻断）                            failed（可重新prepare）
                          超过 expires_at ──► expired（需重新 prepare）
```

### 安全红线（GD-2 核心不变量）
1. `external-model-call-service.ts` 现行第 209 行无条件 `desensitize()` → 改为：**只有当 `resolved_provider.provider_type==='cloud'` 才脱敏并走 Gate**；`local` 直接喂原始、跳过 Gate。
2. 任何 cloud 发送前**必须** `consume(approval_uuid).allowed===true`，否则抛错并写审计 `OUTBOUND_BLOCKED`。
3. `local` 路径**不创建** T3 行（不是外发），但在 GD-5 血缘里标注 `desens_state='raw'` + "原始数据未出本机"。

---

## GD-3 · 路由策略 = 数据（T1 表）

### T1 表：`ai_routing_config`（单活动行）

```sql
CREATE TABLE IF NOT EXISTS ai_routing_config (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  config_key TEXT NOT NULL UNIQUE DEFAULT 'active',   -- 单例
  policy TEXT NOT NULL DEFAULT 'cloud_only',          -- cloud_only|local_only|hybrid
  trust_escalation_threshold REAL NOT NULL DEFAULT 0.60,
  confidence_escalation_threshold REAL NOT NULL DEFAULT 0.50,
  ood_escalation_states TEXT NOT NULL DEFAULT 'out_of_dist',  -- CSV: near_boundary,out_of_dist
  escalate_on_rule_violation INTEGER NOT NULL DEFAULT 1,
  interactive_provider_id TEXT,              -- 交互主力（14B）local provider id
  deep_provider_id TEXT,                     -- 离线深度（32B）local provider id
  cloud_provider_id TEXT,                    -- 升级目标 cloud provider id
  require_outbound_approval INTEGER NOT NULL DEFAULT 1,  -- 出站强制人工核验
  local_timeout_ms INTEGER NOT NULL DEFAULT 120000,     -- 本地超时回退云端/XGBoost
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT
);
```

### 策略服务
```typescript
// src/services/routing-policy-service.ts
export type RoutingPolicy = 'cloud_only' | 'local_only' | 'hybrid';
export interface RoutingConfig {
  policy: RoutingPolicy;
  trust_escalation_threshold: number;
  confidence_escalation_threshold: number;
  ood_escalation_states: OodStatus[];
  escalate_on_rule_violation: boolean;
  interactive_provider_id: string | null;
  deep_provider_id: string | null;
  cloud_provider_id: string | null;
  require_outbound_approval: boolean;
  local_timeout_ms: number;
}
export class RoutingPolicyService {
  getConfig(): RoutingConfig;
  setConfig(patch: Partial<RoutingConfig>, operator: string): IpcResult<RoutingConfig>;
  /** 关键守卫：无任何 local provider 注册时，强制 policy=cloud_only（UI 灰化 B/C）。 */
  effectivePolicy(): RoutingPolicy;
}
```

---

## GD-4 · 反哺语料超集（T4 表 + Python 向量库）

**核心设计**：一张表服务 RAG / Few-Shot / SFT / DPO 四种下游，用途位图标记，**从第一天全保真采集**，将来微调零字段缺失。

### T4 表：`distillation_corpus`

```sql
CREATE TABLE IF NOT EXISTS distillation_corpus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  corpus_uuid TEXT NOT NULL UNIQUE,
  task_id INTEGER,
  snapshot_id TEXT,
  outbound_approval_uuid TEXT,               -- 溯源是哪次外发（关联 T3）

  -- 用途位图（一条可多用）
  usable_for_rag INTEGER NOT NULL DEFAULT 0,
  usable_for_fewshot INTEGER NOT NULL DEFAULT 0,
  usable_for_sft INTEGER NOT NULL DEFAULT 0,
  usable_for_dpo INTEGER NOT NULL DEFAULT 0,

  -- ===== SFT 素材（instruction-response 含 CoT）=====
  system_prompt TEXT,
  desensitized_prompt TEXT,                  -- 发给云端的脱敏 prompt 全文
  logic_skeleton TEXT,                       -- 本地LLM提炼骨架（如有）
  cloud_response_full TEXT,                  -- 云端完整响应
  cloud_cot TEXT,                            -- 思维链（<think> 内容，如有）

  -- ===== DPO 素材（偏好对）=====
  candidate_a TEXT,                          -- 本地方案A（脱敏态）
  candidate_b TEXT,                          -- 本地方案B（脱敏态）
  preferred_label TEXT,                      -- 'a' | 'b'
  preference_reason TEXT,                    -- 云端裁判理由
  preference_judge TEXT,                     -- 裁判模型 id

  -- ===== RAG 素材（提炼规则；向量在 Python 侧）=====
  distilled_rule TEXT,
  rule_vector_id TEXT,                       -- = corpus_uuid，指向 Python 向量库
  rule_category TEXT,                        -- safety|process|economic

  -- ===== Few-Shot 素材 =====
  fewshot_question TEXT,
  fewshot_answer TEXT,
  fewshot_task_type TEXT,

  -- ===== 血缘（GD-5）=====
  cloud_model_id TEXT,
  cloud_model_version TEXT,
  local_model_id TEXT,
  local_model_version TEXT,
  prompt_template_code TEXT,
  prompt_version_no INTEGER,

  -- ===== 安全 + 质量门 =====
  desens_state TEXT NOT NULL DEFAULT 'desensitized',  -- 出网素材恒为 desensitized
  contains_raw_check INTEGER NOT NULL DEFAULT 0,       -- 自动扫描疑似原始敏感词（应为0，>0 需复核）
  quality_score REAL,
  validated INTEGER NOT NULL DEFAULT 0,                -- 经人工验证可入训练集
  validated_by TEXT,
  validated_at DATETIME,

  task_type TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_corpus_uuid       ON distillation_corpus(corpus_uuid);
CREATE INDEX IF NOT EXISTS idx_corpus_task       ON distillation_corpus(task_id);
CREATE INDEX IF NOT EXISTS idx_corpus_sft        ON distillation_corpus(usable_for_sft, validated);
CREATE INDEX IF NOT EXISTS idx_corpus_dpo        ON distillation_corpus(usable_for_dpo, validated);
CREATE INDEX IF NOT EXISTS idx_corpus_rag        ON distillation_corpus(usable_for_rag);
```

### Python ML 服务侧 RAG 向量库（用户定：向量存 Python 侧）
```
ml/models/rag_index/
  rule_vectors.faiss        # faiss-cpu 索引（或 rule_vectors.npy + numpy 余弦）
  rule_id_map.json          # { faiss_internal_idx: corpus_uuid }
  embed_meta.json           # { model: 'bge-m3', dim: 1024, count: N }
```
新增 Python 端点（沿用 `X-ML-Token` 鉴权）：
| 端点 | 方法 | 入参 | 出参 |
|------|------|------|------|
| `/rag/embed` | POST | `{vector_id, text}` | `{ok, vector_id}` |
| `/rag/retrieve` | POST | `{query, top_k}` | `{hits:[{vector_id, similarity}]}` |
| `/rag/rebuild` | POST | `{items:[{vector_id,text}]}` | `{ok, count}` |
| `/rag/status` | GET | — | `{rule_count, dim, embed_model}` |

> 检索流程：Node 侧用 `/rag/retrieve` 拿到 `vector_id`(=corpus_uuid) 列表 → 回 SQLite `distillation_corpus` / `local_knowledge_docs` 取 `distilled_rule`/全文片段 → 注入本地 LLM。**向量与明文分离**：向量在 Python，规则明文在 SQLite。

### 导出器（Stage 4，现在写好不执行训练）
```typescript
// src/services/corpus-export-service.ts
export class CorpusExportService {
  /** 导出 LlamaFactory SFT 格式（usable_for_sft=1 AND validated=1）。 */
  exportSFT(outPath: string): { count: number; path: string };
  /** 导出 DPO 偏好对格式（usable_for_dpo=1 AND validated=1）。 */
  exportDPO(outPath: string): { count: number; path: string };
}
// SFT 行：{ "instruction": system+prompt, "input": "", "output": cloud_response_full(含CoT) }
// DPO 行：{ "prompt": ..., "chosen": preferred, "rejected": other }
```

---

## GD-5 · 模型血缘贯穿（T5 表）

### T5 表：`ai_inference_lineage`

```sql
CREATE TABLE IF NOT EXISTS ai_inference_lineage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  snapshot_id TEXT,
  recommendation_id INTEGER,                 -- 关联具体建议（可空）

  routing_mode TEXT NOT NULL,                -- cloud_only|local_only|hybrid
  route_path_json TEXT,                      -- ["xgboost","local_llm","cloud_llm","local_merge"]
  brains_used_json TEXT,                     -- AIResultEnvelope 来源数组（model_id+version+kind+trust）
  final_brain TEXT,                          -- 产出最终结果的大脑

  escalated INTEGER NOT NULL DEFAULT 0,
  escalation_reason TEXT,
  outbound_approval_uuid TEXT,               -- 若升级，关联 T3 审批单
  desens_state TEXT,                         -- 本次链路整体脱敏态

  total_latency_ms INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_lineage_task ON ai_inference_lineage(task_id);
CREATE INDEX IF NOT EXISTS idx_lineage_rec  ON ai_inference_lineage(recommendation_id);
```

> 与现有 `decision_snapshots`（已含 prompt/rule/ml 版本）**互补不重复**：snapshots 记"用了哪个模板/规则/ML 版本"，lineage 记"走了哪条路由、哪些大脑、是否升级、谁产出最终结果"。两者经 `snapshot_id` 关联。

---

## GD-6 · 模式 A 不变性回归锁（测试设计，无表）

新增测试段 **S25**（`test/run-tests.js`）：

```
前提：ai_routing_config.policy='cloud_only'（或无任何 local provider 注册）
断言：
  1. 解析出的 provider_type === 'cloud' → desensitize() 被调用（脱敏 applied）
  2. 出站 payload 结构与"Phase 8 前基线 fixture"逐字段一致（不含 LocalContextPack）
  3. 本地 LLM 路径未被触发（brains_used 不含 local_llm）
  4. callExternalModel 的 IpcResult 形状与现状一致
  5. 现有 S1-S24 全绿（无回归）
基线 fixture：动手前先跑一次现状流程，把脱敏包 hash / 审计形状 / 输出结构存为 test/fixtures/mode_a_baseline.json
```

---

## GD-7 · 本地模型热插拔点（JSON 扩展，非破坏）

`model_providers_config`（app_settings 内 JSON blob）每条 provider 追加可选字段：

```typescript
export interface ModelProviderConfig {
  // —— 现有字段（不动）——
  id: string; provider_type: 'local' | 'cloud'; vendor: string;
  endpoint_url: string; model_name: string; api_key?: string; /* ... */

  // —— GD-7 新增（全部可选，缺省即现状）——
  model_role?: 'interactive' | 'deep' | 'finetuned' | 'cloud';  // 编排器路由依据
  is_finetuned?: boolean;
  base_model?: string;                       // 'qwen2.5-14b-instruct'
  finetune_method?: 'lora' | 'sft' | 'dpo' | null;
  finetune_corpus_range?: string;            // 'corpus#1-#5000'
  finetune_date?: string;
}
```

> **热插拔成立的证明（8.13）**：微调出的 GGUF 部署到 Ollama → 在模型配置页**新增一个 local provider**，填 `is_finetuned=true, model_role='finetuned'` → 编排器按 `model_role`+版本路由 → **调用链零改动**。Stage 4 用占位小模型走通这条全链路即验收。

---

## 本地上下文层 `LocalContextPack`（用户定：新建独立层）

**铁律**：只在 `resolved_provider.provider_type==='local'` 时组装注入；**永不进入 `OutboundSecurityGate`、永不进脱敏管道、永不出网**。云端路径看不到它。

### T2 表：`local_knowledge_docs`（SOP/HAZOP 全文等本地知识）
```sql
CREATE TABLE IF NOT EXISTS local_knowledge_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_uuid TEXT NOT NULL UNIQUE,
  doc_type TEXT NOT NULL,                    -- sop|hazop|incident_review|maintenance_log|coa
  title TEXT NOT NULL,
  content_full TEXT NOT NULL,                -- 全文（本地·不脱敏·不出网）
  related_device_codes TEXT,                 -- CSV
  related_field_codes TEXT,                  -- CSV
  vector_id TEXT,                            -- Python RAG 向量ID（本地检索）
  is_local_only INTEGER NOT NULL DEFAULT 1,  -- 恒为1：绝不外发
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_localdoc_type ON local_knowledge_docs(doc_type);
```

### 组装契约（运行时拼装，不持久化整包）
```typescript
// src/services/local-context-builder.ts
export interface LocalContextPack {
  task_id: number;
  timeseries_trends: Array<{ field_code: string; field_name_real: string;
    trend_text: string; window_hours: number; volatility: number }>;
  device_states: Array<{ device_code: string; device_name_real: string;
    status: 'normal'|'alarm'|'maintenance'; running_hours: number; last_maintenance: string|null }>;
  shift_context: { shift_name: string; operator: string;
    shift_anomalies: string[]; operation_log_summary: string } | null;
  real_materials: Array<{ code: string; real_name: string; spec: string }>;
  economic_context: { raw_cost: number|null; target_yield: number|null; energy_target: number|null } | null;
  retrieved_docs: Array<{ doc_type: string; title: string; excerpt: string }>;  // 经 RAG 检索
  similar_cases_full: Array<{ task_code: string; full_detail: string; similarity: number }>;
}
export class LocalContextBuilder {
  /** 仅在 provider_type=local 时调用。数据源全在本机。 */
  build(taskId: number): LocalContextPack;
}
```

### 数据来源映射（多数复用现有，少量新增）
| LocalContextPack 字段 | 数据来源 | 是否新增 |
|----------------------|---------|---------|
| timeseries_trends | `task_process_metric_values` 历史（本地计算趋势） | 复用+计算 |
| device_states | `cp_graph_nodes` + 设备字段 | 复用 |
| real_materials | 任务原料真实名（未脱敏，本地直读） | 复用 |
| retrieved_docs | **T2 `local_knowledge_docs`** + Python RAG | 新增 |
| similar_cases_full | 现有 CBR（本地取全文，非 Top-3 摘要） | 复用+扩展 |
| shift_context / economic_context | 任务扩展字段（如无则 null，渐进补） | 可选新增 |

---

## 新增 IPC 汇总（preload 暴露 `window.api.*`）

```typescript
// 路由策略（GD-3）
'routing:getConfig'        () => IpcResult<RoutingConfig>
'routing:setConfig'        (patch, operator) => IpcResult<RoutingConfig>
'routing:getModeStatus'    () => IpcResult<{ policy, effective_policy, local_available, providers }>

// 编排器路由预告（8.4，任务卡用）
'orchestrator:preview'     (taskId) => IpcResult<OrchestratorDecision>

// 出站审批（GD-2，独立机制）
'outbound:getPending'      (approvalUuid) => IpcResult<OutboundGateDecision>
'outbound:approve'         (approvalUuid, operator, note?) => IpcResult<void>
'outbound:reject'          (approvalUuid, operator, note?) => IpcResult<void>
'outbound:listAudits'      (taskId) => IpcResult<OutboundAudit[]>

// 反哺语料（GD-4 / Stage 3-4）
'corpus:list'              (filter) => IpcResult<CorpusRow[]>
'corpus:validate'          (corpusUuid, operator) => IpcResult<void>
'corpus:exportSFT'         (outPath) => IpcResult<{count, path}>
'corpus:exportDPO'         (outPath) => IpcResult<{count, path}>

// RAG（8.9，代理 Python）
'rag:retrieve'             (query, topK) => IpcResult<Hit[]>
'rag:rebuild'              () => IpcResult<{count}>
'rag:status'               () => IpcResult<{rule_count, embed_model}>

// 本地知识文档（本地上下文层）
'knowledge:listDocs'       (docType?) => IpcResult<LocalDoc[]>
'knowledge:addDoc'         (doc) => IpcResult<{doc_uuid}>
'knowledge:deleteDoc'      (docUuid) => IpcResult<void>

// 血缘（GD-5）
'lineage:getByTask'        (taskId) => IpcResult<LineageRow[]>
```

全部新增 handler 采用现有 `IpcResult<T>` 格式；`outbound:approve/reject`、`corpus:validate`、`knowledge:deleteDoc` 列为敏感操作（写审计，DR-10 窗口来源校验）。

---

## 编排器接口（8.4，消费 GD-1/GD-3）

```typescript
// src/services/ai-orchestrator-service.ts
export interface OrchestratorInput {
  task_id: number;
  interactive: boolean;                       // true=交互(14B)，false=离线(32B)
  manual_override?: 'force_local' | 'force_cloud' | null;
}
export interface OrchestratorDecision {
  routing_mode: RoutingPolicy;
  route_path: BrainType[];
  selected_local_provider: string | null;
  will_escalate: boolean;
  escalation_reason: EscalationReason | null;
  explanation: string;                        // 可解释文本（前端路由预告 + 入血缘）
}
export class AIOrchestratorService {
  /** 纯决策（不执行），供任务卡 orchestrator:preview。 */
  decide(input: OrchestratorInput): OrchestratorDecision;
  /** 执行四级漏斗，产出统一信封 + 写 GD-5 血缘。 */
  execute(input: OrchestratorInput): Promise<AIResultEnvelope>;
}
```

---

## 兼容性声明（模式 A 零回归的保证）

1. **不 ALTER 现有表、不删现有列**——只新增 5 张表 + JSON 可选字段。
2. `external-model-call-service.ts` 唯一改动点：把第 209 行无条件脱敏改为按 `provider_type` 分支。`cloud` 分支行为与现状逐字节一致（GD-6 fixture 锁定）。
3. 无 local provider 时 `effectivePolicy()` 强制 `cloud_only`，所有新表/新层不参与 → 现有客户零感知。
4. 新增的 5 张表在 `cloud_only` 下：`outbound_security_audits` 仅当 `require_outbound_approval=1` 写入（默认开，但不改变发送内容）；其余 4 张表无写入。
5. Python RAG 端点缺失（旧 ML 服务）时，RAG 检索降级为空，不阻断主流程。

---

## Stage 1-4 如何消费本契约（施工映射）

| 任务 | 消费的契约 | 产出 |
|------|-----------|------|
| 8.1 条件脱敏闸 | GD-2 OutboundSecurityGate + T3 | provider_type 分支 + 审批单创建 |
| 8.2 双模型接入 | GD-3 config + GD-7 字段 | 14B/32B 登记 + 健康探测 |
| 8.3 软测量融合 | GD-1 信封 + LocalContextPack | XGBoost+SHAP 证据块注入本地 LLM |
| 8.4 编排器 | GD-1/GD-3 + 全部 | decide()/execute() + 写 GD-5 |
| 8.5 三模式 UI | GD-3 + routing:* IPC | 设置页三模式卡 + 任务卡预告 + 状态栏 |
| 8.6 本地化报告 | GD-1 + LocalContextPack + RAG | 云端结果 + 本地语境融合 + HAZOP 兜底 |
| 8.7 模式A回归锁 | GD-6 | S25 测试段 |
| 8.8 语料采集 | GD-4 T4 + GD-5 | 每次外发全保真落库 |
| 8.9 RAG 蒸馏 | GD-4 Python 向量库 + T4 | bge-m3 嵌入 + 检索落地 |
| 8.10 Few-Shot | GD-4 T4 fewshot_* | 相似度注入 |
| 8.11/8.12 导出 | GD-4 CorpusExportService | SFT/DPO 文件（不训练） |
| 8.13 热插拔验证 | GD-7 | 占位模型走通微调上线链路 |

---

*设计冻结：2026-05-31 | 关联：V2.0_PLAN.md Phase 8 | 三项关键取舍已由用户拍板*
