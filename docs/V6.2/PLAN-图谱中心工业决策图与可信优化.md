# V6.2 · 图谱中心工业决策图与可信优化详细方案

> 编制日期：2026-07-29  
> 文档状态：**规划完成，未激活实施**  
> 任务状态源：[list.md](list.md)  
> 当前活跃战线仍为：[../V6.1/list.md](../V6.1/list.md)  
> 编制模型：GPT-5.6 Sol（高推理，协调与集成）；源码/数据契约、化工现场语义、高级架构与安全治理分别经过独立只读复核。  
> 范围声明：本方案只规定 V6.2 的产品、架构、数据、算法、安全和验收合同，不修改业务代码、不预占迁移号、不切换动态基线。

---

## 0. 执行结论

本轮三个问题不能用三个孤立功能回答：

1. **图谱中心怎样更专业、更好用**：不是继续增加菜单，而是把批次、时间、异常、质量、衡算、黄金参照、建议和审计放回同一张可回放的工艺状态图。
2. **现有功能怎样更贴近化工现场**：先纠正跨量纲节点均值、简单流量求和、无条件黄金批次、脱离工况的稳态、只有最终值的建议等工业语义错误。
3. **怎样让图谱更精确地服务大模型和极值优化**：建立一份可复现的生产证据快照和类型化上下文编译器，在其上发展局部机理 + ML 残差、图时序 Challenger、自适应不确定性、候选准入和稳健多目标优化。

V6.2 的核心产品不是“更大的图”，而是下面这条可验证链：

> **权威生产事实 → 工业语义与时间对齐 → 不可变证据快照 → 四路确定性编译 → 模型/规则/机理联合判断 → 候选准入 → 人工批准建议 → 执行反馈与实绩观测 → 可重放证据收据**

准确率不会因为把更多原始点直接塞给大模型而自然提高。可证明的提升来自：

- 训练和推理使用同一字段、单位、时间、批次和特征版本；
- 工况、事件、时滞、质量和物料/能量约束进入特征与验证；
- 按真实生产批次做时间/批次/工况留出，防止同批数据泄漏；
- OOD、预测区间、模型分歧和机理残差可触发降级或拒答；
- 每次预测和优化都能回到同一输入快照重放。

本版本仍然是**决策支持系统**，不是自动控制系统。任何大模型、图模型、优化器或策略学习都不得直接写 DCS/MES 设定值。

---

## 1. 三个问题与三组解决方案

| 原问题 | V6.2 解决方案 | 直接产物 | 成功判据 |
|---|---|---|---|
| 图谱中心还有什么大升级空间 | **专业工作面**：运行、分析、组态、审计四视图；批次回放、根因路径、工业就绪度、图上生成任务、版本差异 | W1～W6 | 操作员可在一个连续页面完成“选批次→看异常→理解原因→生成任务/查看建议”，无需菜单往返 |
| 现有功能怎样更贴近现实生产 | **工业语义纠偏**：叠加、衡算、测点、稳态、黄金批次、事件周期、经济与动作包 | I1～I7 | 化工反例全部按正确口径通过或阻断，不再跨量纲平均、无基准衡算或无条件对标 |
| 怎样提高给大模型和优化器的数据质量与预测准确性 | **可信上下文与稳健优化**：证据快照、四路编译、局部机理、时空 Challenger、不确定性、候选准入、携证据决策 | C1～C6、H1～H6、O0～O6 | 同一快照可重放；外发零原始 historian 泄漏；复杂模型只在同基准实证胜出后晋级；无可行候选时诚实拒答 |

三组方案共享同一语义、快照、权限和证据底座，不允许各自建立平行数据真相。

---

## 2. 源码核验后的现状与缺口

### 2.1 可以直接复用的能力

| 现有能力 | 源码证据 | V6.2 复用方式 |
|---|---|---|
| 工艺图谱与字段字典 | `src/repositories/graph-repository.ts` 的 `listAllNodes(processCode?)`、`upsertField()`；`field_dictionary`、`cp_graph_*` | 继续作为图谱定义和字段事实层，不引入第二套图数据库或字段主数据 |
| 六层任务上下文 | `src/services/task-context-builder.ts` 的 `TaskContextBuilder`、`buildSixLayerPack()`、`buildCausalTopology()` | 扩展现有包和编译入口，不再创建第三个 TaskContextBuilder |
| 工业量纲与单位 | `src/repositories/dimension-registry-repository.ts`、`src/services/industrial-quantity-service.ts`、`unit_conversions`、`field_type_dimensions` | 所有聚合、衡算、导数、机理和优化先过单位/量纲门 |
| 数据协调 | `src/services/reconciliation-service.ts` 的模型、运行和 `assessBatchTrainingEligibility()` | 升级为正式物料/能量衡算事实源；图谱简单求和只保留为组态提醒 |
| 本地数值模型 | `src/services/ml-bridge-service.ts`，`ml/engines/training.py`、`reverse.py` | 复用 XGBoost/GPR、残差基线、反算、CVaR、GPBO/DE，不新造平行优化器 |
| 模型证据与观察闭环 | `model_validation_runs`、`prediction_observations`、`model_qualifications`、`model_deployment_history` | 支撑 batch/time/OOD/shadow 验证、Champion/Challenger 和预测—实绩闭环 |
| 生产证据门 | `src/services/production-evidence-gate-service.ts` 的七维联判与四态结果 | 作为候选和建议准入的一层；`QUALIFIED` 只表示声明范围证据通过，不代表自动执行 |
| 决策运行清单与快照 | `decision_run_manifests`、`production_evidence_snapshots`、`graph_snapshots`、`decision_snapshots` | 扩展为编译 manifest 和决策收据，避免重复建表 |
| 配置变更工作流 | `src/services/configuration-change-set-service.ts` | 扩展变更域和职责分离；不恢复 V6.0 已退役的独立 MOC 中心 |
| 脱敏、路由和审计 | `src/services/desensitization-pipeline.ts`、`external-model-call-service.ts`、审计哈希链 | 所有云端上下文仍走分级、脱敏、预算和最终 body 审计 |

### 2.2 必须修正的现状

#### A. 图谱叠加当前不是工业上可解释的节点状态

`src/services/graph-data-overlay-service.ts` 的 `get()` 把同一节点绑定的全部实测数值直接 `mean()`，温度、压力、流量和组成可能被混合平均；黄金参照也执行同样平均。`valuesForTask()` 未读取阶段结果值，边查询没有按 `process_code` 过滤；返回名 `reconciliation_residual` 实际取的是协调调整量。

**裁定**：删除跨字段原值均值。节点只显示明确选定的主指标，或按 MV/CV/QV/状态槽分开展示；比较统一使用逐字段标准化偏差，不能再把多个量纲压成一个“节点均值”。

#### B. 图谱物料衡算是组态级粗检查，不是装置级正式衡算

`src/services/graph-rag-service.ts` 的 `validateMassBalance()`/任务衡算以进入和离开节点的流量直接求和，默认固定容差，缺少质量/摩尔/实际体积/标准体积、干湿基、组成、时间基准、回流、库存积累、反应和损失语义。

`src/services/reconciliation-service.ts` 已具备输入、输出、库存、损失、系数、单位归一、精度、可观测性和批次训练资格，应该成为正式衡算事实源。

**裁定**：

- GraphRAG 简单衡算降级为“流量边组态完整性预览”；
- 正式物料/能量衡算只认已批准 `reconciliation_models` 和对应 `reconciliation_runs`；
- 未声明基准、跨量纲或不可观测时返回 `NOT_CHECKED/BLOCKED`，不得生成看似精确的残差。

#### C. GraphRAG 和上下文构建存在重复与作用域漂移

- `TaskContextBuilder.buildCausalTopology()` 组装一次图谱/因果上下文；
- `GraphRagService.buildProcessGraphContext()` 再序列化一次；
- `prompt-rendering-service.ts` 把该文本注入 `process_graph`；
- `llm-gateway.ts` 仍有自己的动态摘要与图谱表达；
- `src/services/local-context-builder.ts` 使用 `graphRepository.listAllNodes()`，未传工艺作用域。

**裁定**：引入统一 `GraphProjectionService` 和类型化 `CanonicalContextIR`。所有消费者只接收投影，不自行查库拼装；同一外发请求最多出现一个规范图谱块。

#### D. 当前“因果边”不能直接称为时态因果机理证据

`causal_edges` 只有 `(parent, child, p_value, sample_count, edge_type)`；`TaskContextBuilder` 还会合并 `dag_cached_topology`。它缺少工艺范围、时滞、工况、数据快照、估计器、置信区间、混杂假设、负对照、审批和撤销。

**裁定**：BBN 驳回标签、统计关联、物理拓扑、控制关系和机理因果分成不同边族；只有通过证据协议的断言才能进入约束或高级根因解释。

#### E. 现有 Pareto 表述强于实现证据

`src/services/econ-optimizer-service.ts` 的 `numPareto` 主要请求多组策略点；`ml/engines/reverse.py` 已返回 CVaR 基础，但未证明这些点构成完整非支配前沿，也未统一保存每个候选的 OOD、区间、约束和拒绝原因。

**裁定**：在实现并验证非支配集合之前，产品称“保守/均衡/积极策略点”；复用现有优化器，新增统一候选信封和候选准入服务，不再建设第二套寻优引擎。

#### F. 权限与变更职责仍不足以支撑决策级发布

`src/main/ipc-context.ts` 当前主要是 `admin/operator`；`ConfigurationChangeSetService` 虽有四眼复核，但配置域和业务角色有限，且 `registerAutoApplied()` 仍存在。`src/main/ipc/rule.ts` 存在“登记失败不阻断直接编辑”的兼容路径。

**裁定**：V6.2 激活后先完成资源级 ACL、职责分离和审计原子性；高风险语义、机理、因果、约束和模型资格不得自动应用，审计失败必须回滚业务写入。

---

## 3. 目标架构

```mermaid
flowchart LR
    A["生产批次、任务值、Historian/LIMS、事件、反馈"] --> B["事实解析与数据血缘"]
    G["图谱定义、字段字典、单位物性、规则与约束"] --> C["权威生产证据快照 v2"]
    B --> C
    C --> D["CanonicalContextIR"]
    D --> E1["数值特征投影<br/>本地 ML"]
    D --> E2["物理/规则投影<br/>衡算与约束"]
    D --> E3["根因子图投影<br/>诊断与回放"]
    D --> E4["最小充分语义投影<br/>受控 LLM"]
    E1 --> F["预测、区间、OOD、模型分歧"]
    E2 --> F
    E3 --> F
    E4 --> F
    F --> H["DecisionCandidateEnvelope"]
    H --> I["CandidateAdmissionService"]
    I -->|通过或有条件| J["人工批准建议"]
    I -->|拒绝| K["拒绝原因与缺证清单"]
    J --> L["执行反馈与实绩观测"]
    L --> M["DecisionReceipt + Champion/Challenger 证据"]
    M --> C
```

### 3.1 一份事实、四种投影

| 投影 | 消费者 | 必需内容 | 明确排除 |
|---|---|---|---|
| `NUMERIC_FEATURES` | XGBoost/GPR/灰箱/图时序 | 数值、单位、时间窗、缺失掩码、质量、schema hash | 显示名、未对齐文本、未批准推断值 |
| `PHYSICS_RULES` | 协调、规则、机理、优化器 | 流股、基准、库存、约束、机理 revision、变量可操纵性 | 无单位值、LLM 生成约束 |
| `ROOT_CAUSE_GRAPH` | 图谱中心、诊断 | 作用域内节点/边、事件、时滞、证据等级、反例 | 全厂无关子图、把相关边标成因果 |
| `LLM_SEMANTIC` | 云/本地 LLM | 别名化字段、统计摘要、趋势、异常、受控子图、evidence ID | 原始 historian、C 类字段、内部位号/路径、财务敏感原值 |

### 3.2 事实与定义分离

- `graph_snapshots`：冻结图谱定义版本；
- `production_evidence_snapshots`：冻结某任务/批次/证据窗的运行事实；
- `decision_run_manifests`：冻结编译器、规则、单位、模型和算法版本；
- `decision receipt`：冻结最终候选、拒绝原因、人工选择和报告哈希。

运行值不得覆盖图谱定义；图谱修改不得重写历史任务使用的版本。

---

## 4. 六个核心数据契约

以下是实现时必须冻结的逻辑合同。字段名可在 G2/G3 中微调，但含义和拒绝条件不得弱化。

### 4.1 工业字段语义 `IndustrialFieldSemanticV1`

```typescript
type IndustrialFieldSemanticV1 = {
  field_code: string;                 // 现有全局唯一字段码
  semantic_id: string;                // 不随现场别名变化的不可变身份
  process_code: string;
  asset_id?: string;
  source_profile_id?: string;
  source_tag?: string;
  quantity_kind: string;              // temperature / mass_flow / composition...
  canonical_unit: string;
  value_semantics: 'INSTANT' | 'RATE' | 'TOTAL' | 'LAB_RESULT' | 'STATE' | 'SETPOINT';
  variable_role: 'PV' | 'SP' | 'OP' | 'MODE' | 'MV' | 'CV' | 'QV' | 'STATE';
  medium?: string;
  phase?: 'GAS' | 'LIQUID' | 'SOLID' | 'MULTIPHASE' | 'UNKNOWN';
  basis?: {
    mass_or_molar?: 'MASS' | 'MOLAR';
    dry_or_wet?: 'DRY' | 'WET';
    actual_or_standard?: 'ACTUAL' | 'STANDARD';
    reference_temperature?: number;
    reference_pressure?: number;
  };
  sampling_period_s?: number;
  expected_lag_s?: { min: number; max: number };
  mapping_status: 'DRAFT' | 'APPROVED' | 'AMBIGUOUS' | 'REVOKED';
  mapping_confidence: number;
  semantic_revision: number;
};
```

硬规则：

1. `field_code` 仍遵守全系统全局唯一和 `${process_code}__${raw}` 命名空间规则；
2. 未识别 `quantity_kind` 或 `canonical_unit` 的字段可以显示，但不得参加衡算、机理或优化；
3. `AMBIGUOUS/REVOKED` 映射不得由 LLM 或 renderer 猜测补齐；
4. 标准命名空间、版本和映射批准证据必须显式保存；没有一致性测试时不宣称全面标准合规。

### 4.2 权威证据快照 `ProductionEvidenceSnapshotV2`

```typescript
type ProductionEvidenceSnapshotV2 = {
  snapshot_id: string;
  process_code: string;
  production_batch_id: string;
  task_id?: number;
  evidence_window: { start: string; end: string; timezone: string };
  graph_snapshot_id: number;
  graph_sha256: string;
  semantic_schema_sha256: string;
  feature_schema_sha256?: string;
  lineage_ids: string[];
  facts: Array<{
    field_code: string;
    value: number | string | null;
    unit: string;
    observed_at?: string;
    effective_at?: string;
    quality_code?: string;
    lineage_id: string;
  }>;
  events: Array<{ event_id: string; type: string; start: string; end?: string }>;
  cycle_context?: Record<string, unknown>;
  data_quality: Record<string, unknown>;
  reconciliation_run_ids: string[];
  constraint_set_sha256: string;
  status: 'VALID' | 'STALE' | 'REVOKED' | 'BLOCKED';
  snapshot_sha256: string;
};
```

要求：

- 同一规范化输入必须生成同一哈希；
- 快照不可原地修改，只能生成 superseding snapshot；
- 上游字段映射、图谱、单位、证据窗或血缘被撤销时，定向标记依赖快照；
- 读取快照必须执行 process/batch 实体 ACL。

### 4.3 图谱投影服务 `GraphProjectionService`

建议新建 `src/services/graph-projection-service.ts`，成为图谱读模型的唯一入口：

```text
project(snapshotId, profile, anchor, budget)
profiles = INTERNAL_NUMERIC | INTERNAL_PHYSICS | UI_REPLAY | UI_ROOT_CAUSE | OUTBOUND_LLM
```

共同约束：

- 查询必须带 `process_code` 和授权资源根；
- 节点、边、测点都有稳定 ID 和 revision；
- OUTBOUND 使用稳定别名，不暴露真实位号、设备名、路径或 C 类值；
- 节点数、边数、字段数、Token 和字节均有确定性预算；
- 返回 `included[]/excluded[]/reason[]`，不得静默裁剪；
- `prompt-rendering-service.ts`、`llm-gateway.ts`、`TaskContextBuilder` 和 UI 不再自行查询/序列化全图。

### 4.4 类型化中间表示 `CanonicalContextIR`

```typescript
type CanonicalContextIR = {
  snapshot_ref: { id: string; sha256: string };
  scope: { site?: string; plant?: string; process_code: string; batch_id: string };
  semantics: { schema_sha256: string; fields: IndustrialFieldSemanticV1[] };
  temporal_alignment: {
    evidence_window: { start: string; end: string };
    lag_policy_sha256: string;
    multi_rate_policy_sha256: string;
  };
  facts: unknown[];
  provenance: unknown[];
  graph_revision: { id: number; sha256: string };
  mechanism_evidence: unknown[];
  causal_evidence: unknown[];
  constraints: unknown[];
  policy: { classification_revision: string; route: string };
  compiler: { version: string; profile: string; manifest_sha256: string };
};
```

编译顺序固定为：

```text
解析授权资源范围
→ 读取不可变快照
→ 字段身份与单位归一
→ 时间/时滞/多速率对齐
→ 数据质量与血缘检查
→ 生成 CanonicalContextIR
→ 按 profile 白名单投影
→ 计算 hash/manifest
```

任何步骤缺关键语义，优化投影必须阻断；LLM 投影可以删减，但必须说明删减原因。

### 4.5 候选信封 `DecisionCandidateEnvelope`

现有 What-if、反算、GPBO、DE/Pareto 统一输出：

```typescript
type DecisionCandidateEnvelope = {
  candidate_id: string;
  source: 'WHAT_IF' | 'REVERSE' | 'GPBO' | 'DE_STRATEGY';
  snapshot_id: string;
  process_code: string;
  model_registry_id: number;
  feature_schema_sha256: string;
  variables: Array<{
    field_code: string;
    from_value: number;
    to_value: number;
    unit: string;
    max_step?: number;
    max_rate?: number;
  }>;
  predicted_outcomes: Record<string, {
    point: number;
    lower?: number;
    upper?: number;
    unit: string;
  }>;
  ood: 'IN_DOMAIN' | 'NEAR_BOUNDARY' | 'OUT_OF_DOMAIN' | 'UNKNOWN';
  cvar?: number | null;
  cvar_status: 'CALIBRATED' | 'UNAVAILABLE';
  objective_values: Record<string, number>;
  random_seed?: number;
};
```

### 4.6 候选准入与决策收据

建议新建 `src/services/candidate-admission-service.ts`，固定顺序：

```text
Schema/有限数
→ MV 白名单
→ 单位、步长、斜率
→ 工业极值与设备工作区
→ 物料/能量/机理约束
→ predictEphemeral 独立复核
→ OOD
→ Conformal/Mondrian 区间
→ CVaR 可用性
→ production evidence gate
→ 非支配性与重复候选
→ ACCEPTED / CONDITIONAL / REJECTED
```

每一步写稳定机读码和证据引用。没有尾部校准数据时返回 `RISK_UNAVAILABLE`，不得用普通置信分数冒充 CVaR。

`DecisionReceiptV1` 至少固定：

- 输入快照、图谱、语义、特征、机理、因果和约束 revision/hash；
- 模型、训练、验证、Champion/Challenger 身份；
- 优化配置、随机种子、候选全集；
- 每个候选的规则/机理/OOD/区间/CVaR/准入结果；
- 被选、未选、淘汰原因；
- 操作者、复核者、批准者、外部 MOC 编号；
- 报告/导出物哈希。

状态只能由主进程根据证据推导，renderer 不得提交 `QUALIFIED`。

---

## 5. 解决方案一：图谱中心专业工作面

### 5.1 四视图，不新增四个菜单

在现有图谱中心内部按工作目的切换：

| 视图 | 用户 | 默认能力 | 禁止能力 |
|---|---|---|---|
| 运行视图 | operator | 选择授权批次、回放、查看异常/质量/建议、生成任务 | 编辑拓扑、DXF 导入、字段绑定、约束发布 |
| 分析视图 | 工艺工程师/分析员 | 根因路径、黄金对比、What-if、证据检查、建议草稿 | 直接发布图谱/模型/约束 |
| 组态视图 | admin/工艺组态员 | 编辑模式、DXF、绑定、语义、单位、约束草稿 | 绕过复核直接生效 |
| 审计视图 | 审计员/批准人 | 图谱版本、快照、模型、候选、人工决策和导出重放 | 修改历史证据 |

DXF 只允许在**编辑模式**进入；导入先产生草稿和差异，不直接改正式图。写入仍须 Capability Token、实体 ACL、独立复核和原子发布。

### 5.2 批次时间轴与状态回放

页面路径保持在图谱中心，不跳转后中断：

```text
选择生产批次
→ 自动加载 evidence snapshot
→ 时间轴选择 T-2/T-1/T0 或事件前后窗
→ 图上展示各角色指标、质量码、变化率和协调状态
→ 点击异常节点打开证据路径
→ 原地生成分析任务或查看已有任务
→ 返回仍保留批次、时间窗、锚点和缩放状态
```

性能策略：

- 原始 historian 点只在本机聚合；
- UI 按时间窗和屏幕像素下采样，保留 min/max/首末/变点；
- 默认只拉视口和锚点相关子图；
- 取消、切批次或离页应中止旧请求；
- 缓存键必须包含 batch、window、graph revision、semantic revision。

### 5.3 根因证据路径

每条路径显示明确证据类型：

- `PHYSICAL_FLOW`：真实物料/能量拓扑；
- `CONTROL_RELATION`：测量—控制—执行关系；
- `MECHANISM_ASSERTION`：已批准局部机理；
- `STATISTICAL_ASSOCIATION`：统计关联；
- `CAUSAL_HYPOTHESIS`：待验证因果假设；
- `CAUSAL_VALIDATED`：通过证据协议的因果断言；
- `EVENT_OBSERVATION`：启动、切换、故障、人工动作；
- `MODEL_ATTRIBUTION`：SHAP/图模型归因。

UI 不允许只用颜色暗示“因果强度”；必须显示类型、时滞、适用工况、证据数、区间和最近复核时间。

### 5.4 工业就绪度体检

不输出一个缺乏物理意义的总分，而是给可修复清单：

1. 拓扑和工艺归属；
2. 物料/能量/信号/控制边分类；
3. 测点绑定、单位、量纲和变量角色；
4. 计量质量、标定和新鲜度；
5. 关键流股、库存项和衡算模型；
6. 外发分级和脱敏策略；
7. 模型覆盖、特征 schema 和 OOD 支撑；
8. 图谱 revision、变更和历史任务引用完整性。

每项返回 `READY/WARNING/BLOCKED/NOT_APPLICABLE`、证据、影响、修复入口和责任角色。

### 5.5 图上生成任务

复用 V6.1 的权威批次、自动字段装配和 `process.importSubgraph`：

- 用户只选择问题锚点、证据窗和目标；
- 系统自动选最小充分子图、相关 MV/CV/QV、原料/中间/产品字段；
- 创建前展示“源字段→合格字段→任务字段→本地模型字段→可外发字段”漏斗；
- 缺关键字段、质量差、跨工艺或没有授权时阻断；
- 任务保存 snapshot ID，而不是只复制当前均值后失去原始证据。

### 5.6 图谱版本差异与外部 MOC

V6.0 已退役独立 MOC/HAZOP 中心，V6.2 不恢复旧页面、旧 IPC 或旧表。方案为：

- 复用 `graph_snapshots` 和 `configuration_change_sets`；
- 新增图谱/语义/机理/因果/约束变更域；
- 内部完成草稿、diff、影响预览、规则/物理/模型重检和四眼复核；
- 企业已有 MOC 时只保存外部单号、状态和证据附件哈希；
- 外部 MOC pending 时可继续离线/影子分析，但阻断执行级发布。

---

## 6. 解决方案二：现有能力的化工现场语义加深

### 6.1 图谱叠加

#### 修改

- `GraphDataOverlayService.valuesForTask()` 补阶段结果值；
- 节点输出 `metric_slots[]`，每个字段独立带值、单位、角色、质量、时间和 golden delta；
- 只允许同字段、同单位/可换算单位做历史或黄金比较；
- 边按 `process_code` 过滤；
- 协调调整量命名为 `reconciliation_adjustment`，正式残差引用 `reconciliation_runs.residuals_json`；
- 黄金参照由条件匹配服务返回，不再取最新启用黄金任务。

#### 验收反例

- 同一节点 350 ℃、1.8 MPa、120 t/h 不得生成“157.27”节点状态；
- 当前工艺不得显示其他工艺的边；
- 阶段结果值可叠加；
- 同字段单位可换算后比较，量纲不一致直接 `BLOCKED_DIMENSION_MISMATCH`。

### 6.2 物料与能量衡算

#### 语义模型

每个流股至少声明：

- `stream_code`、系统边界、方向；
- 外部进料/产品/内部回流/放空/排污/损失；
- 质量/摩尔/实际体积/标准体积；
- 速率或区间累计量；
- 干基/湿基、组成、密度；
- 标准温度和压力；
- 观测时间与累计窗口。

每个衡算模型声明：

- 输入、输出、库存积累、损失和反应化学计量；
- 测量方差/精度和可观测性；
- 适用运行模式和周期相位；
- 模型版本、批准人和有效期。

#### 实现裁定

- `ReconciliationService` 是正式 truth source；
- GraphRAG 只展示“边是否配置完整/明显异常”，不自行给装置通过章；
- 能量衡算使用焓流/功率/热损失，不把温度直接相加；
- 结果区分 `DATA_ISSUE`、`INSTRUMENT_SUSPECT`、`PROCESS_IMBALANCE`、`NOT_OBSERVABLE`。

#### 验收夹具

1. kg/h 与 t/h 可换算后闭合；
2. kg/h 与 kmol/h 缺分子量时阻断；
3. Nm³/h 与实际 m³/h 缺标准状态时阻断；
4. 储罐液位上升对应库存积累时通过；
5. 内部回流不计入系统总进出；
6. 反应物消耗/生成按化学计量闭合；
7. 信号边和能量边不进入质量衡算；
8. 精度不足或矩阵秩不足返回不可观测，而不是假通过。

### 6.3 测点和计量状态

绑定不仅是 `tag → field_code`，还必须形成：

```text
来源档案 + 工艺 + 资产/端口 + 字段身份 + PV/SP/OP/MODE
+ 单位/基准 + 量程 + 采样周期 + 质量码 + 标定状态 + 权威来源优先级
```

消费顺序：

1. 有效主测点；
2. 已批准替代测点；
3. 经验证计算值；
4. 人工核验值；
5. 否则缺失，不允许静默取零或猜测。

标定过期、质量码坏、来源冲突或采样过旧必须进入证据等级、UI 和模型准入。

### 6.4 稳态、时间和时滞

稳态不等于“波动小”。平直的坏仪表也可能被误判为稳态。判稳必须同时满足：

- 工艺/产品/工况定义的关键字段齐全；
- CR/PELT 等统计判稳通过；
- 数据质量、变化率和冻结/平线检测通过；
- 无启动、停工、切料、切换、仪表故障等污染事件；
- 配方、原料、负荷、周期相位、活动列车/设备状态一致；
- 适用的物料衡算运行合格；
- 化验标签按停留时滞和取样/完成时间配对。

冻结的 steady context 包含 recipe/feed family、throughput band、cycle phase、active train、事件重叠、质量和协调 run ID。

### 6.5 条件匹配黄金批次族

黄金参照不是“最新/最优单任务”，而是按以下条件筛选的 cohort：

```text
process + product/recipe + feed family + load band
+ season/utility regime + catalyst/equipment age
+ cycle phase + active train + operating mode
```

准入条件：

- 真实生产批次；
- 数据质量和关键字段完整；
- 衡算/安全合格；
- 产品质量实绩已回写；
- 执行反馈和经济口径可解释；
- 无未关闭异常或人工造假标记。

输出不只给一个均值，而给中位数、分位包络、样本数、工况距离和不能比较的原因。

### 6.6 事件、周期和设备健康

事件至少记录：

- 来源、开始/结束、确认状态；
- 触发变量、人工动作、恢复动作；
- 根因状态和影响范围；
- 与任务、批次、图谱节点和反馈的关系。

设备/催化剂周期健康不只按运行天数，应综合：

- 累计处理量；
- 超温/超压/高腐蚀等严重工况暴露；
- 启停、切换和再生次数；
- 检修/标定质量；
- 关键性能衰减和不确定性。

### 6.7 经济口径、动作包和反馈

经济结果分三层：

- `OPPORTUNITY_ESTIMATE`：模型估计机会损失；
- `PRODUCTION_ACTUAL`：按实绩计算的生产损失/收益；
- `FINANCE_CONFIRMED`：财务确认结果。

建议不再只有 `final_execution_value`，而是结构化动作包：

```text
变量 + 当前值 + 目标区间 + 单位 + 调整方向
+ 单步上限 + 最大变化速率 + 分段步骤
+ 观察期 + 监测变量 + 停止条件 + 回退条件
+ 前置联锁/许可 + 责任人 + 批准证据
```

反馈必须记录实际执行轨迹、执行时间、观察窗、批次/工况快照、实际质量/能耗/收益和中止原因。没有完整执行与观察证据的反馈不得直接成为 A 类训练样本。

---

## 7. 解决方案三：可信上下文、混合模型与稳健优化

### 7.1 工业上下文编译器

#### 目标

把复杂后台处理变成前端操作员看不见但可审计的确定性编译过程。操作员只选择批次和问题，系统完成字段识别、单位归一、时滞对齐、质量判断、子图裁剪和外发预算。

#### 关键规则

- 编译器只消费已批准的字段、图谱和快照；
- 同一 snapshot + profile + compiler version 必须产生同一 hash；
- 所有删减、替代、缺失和拒绝都结构化记录；
- LLM 不参与字段映射、因果方向、单位推断和硬约束生成；
- 云端包永远是摘要和证据引用，不是完整 historian 镜像。

### 7.2 时态因果—机理证据图

新增的是**断言与证据层**，不是把 `causal_edges` 改个名字。

#### 断言

```text
process/asset/field scope
+ cause/effect
+ direction/sign/effect size
+ lag range/distribution
+ applicable regime/time
+ hypothesis/validated/rejected/revoked
+ author/reviewer/approver
+ supersedes relation
```

#### 证据记录

```text
dataset/context snapshot hash
+ estimator/code version
+ sample/batch/regime coverage
+ confidence interval
+ confounders and assumptions
+ negative-control/placebo result
+ contradiction and counterexample
+ review decision
```

边族必须分开：

- 物理拓扑；
- 控制拓扑；
- BBN 专家反馈关系；
- 统计关联；
- 因果假设；
- 已验证因果断言。

缺时间对齐、量纲未知、跨工况符号不稳定或证据冲突时，只能保留为 `hypothesis/heuristic`。

### 7.3 局部机理 + ML 残差

复用 `ml/engines/training.py` 现有 residual architecture：

```text
y_pred = approved_mechanism_baseline + learned_residual
```

每个机理片段必须有：

- 公式 revision 和批准状态；
- 输入/输出字段、单位和维度；
- 参数来源和有效期；
- 适用设备、介质、相态和工况；
- 越域、NaN、参数缺失的显式失败策略；
- 机理贡献、残差贡献、区间、OOD 和模型版本。

baseline 异常不能静默当 0。混合模型先作为 Challenger，与当前 Champion 和朴素基线使用同批次、同时间、同工况留出对照。

### 7.4 拓扑感知时空 Challenger

前置 No-Go 条件：

- 节点身份不稳定；
- 图谱没有 revision；
- 字段语义或单位不完整；
- 时态快照不能重放；
- 训练与验证存在同批次泄漏。

满足前置后，图时序模型也只能先影子运行：

- Champion/Challenger 使用同一不可变输入快照；
- 成对记录预测、区间、延迟、失败、资源和实际值；
- Challenger 不写 `recommendations`，不影响主响应；
- 超时/熔断与 Champion 隔离；
- 不自动切换模型；
- 只有在预注册 batch/time/OOD/极端工况和工程容差门胜出后，经独立审批才可晋级。

### 7.5 自适应不确定性与拒答

复用现有 OOD、Conformal/Mondrian 和模型分歧证据，按工艺、产品、负荷、周期和时间滚动校准。

输出四档：

| 档位 | 条件 | 产品行为 |
|---|---|---|
| `PREDICT` | 域内、区间合格、机理/模型一致、证据充分 | 展示预测和建议候选 |
| `DEGRADED` | 域边缘或区间较宽 | 展示保守结果、扩大观察窗、限制动作 |
| `CHECK_ONLY` | 模型分歧或关键证据缺失 | 只展示核查项和根因线索 |
| `ABSTAIN` | OOD、硬约束冲突、区间失效、数据 D | 拒答并给补证路径 |

覆盖率、区间宽度、拒答率和极端工况表现必须与 MAE/RMSE 同等展示。

### 7.6 风险约束的多目标优化

#### 不另造优化器

继续复用现有 What-if、`predictEphemeral`、反算、GPBO、DE 和 CVaR；V6.2 增加统一约束编译、候选信封、非支配筛选和准入。

#### 目标

- 产品质量；
- 收率；
- 能耗；
- 变动成本和收益；
- 排放；
- 设备寿命/严重工况暴露；
- 安全裕度；
- 操作复杂度。

#### 硬约束

- 绝对工业极值；
- 设备工作区和联锁；
- MV 白名单；
- 单步、斜率和累计变化；
- 单位/量纲；
- 物料/能量守恒；
- 机理适用域；
- 周期/运行模式；
- OOD 和最低证据等级。

#### 输出

先通过独立非支配筛选，再给“保守/均衡/积极策略点”。每个点包含：

- 各目标区间，不只点估计；
- 最坏情形和 CVaR；不可校准时明确不可用；
- 对原料、公用工程、仪表偏差、设备衰减和模型失配的压力测试；
- 硬约束余量；
- 被淘汰候选及原因；
- 动作包、观察期和回退条件。

无可行候选是合法结果，系统必须返回“为什么放弃优化”，不能强行给方案。

### 7.7 携证据决策

`ProductionEvidenceGateService` 的四态作为底座，但新增语义：

- `QUALIFIED`：声明范围的证据门通过；
- `CONDITIONAL`：需满足明确条件；
- `EXPERIMENTAL`：仅影子/试验；
- `BLOCKED`：不得进入建议。

任何状态都不等于自动执行许可。执行级显示还必须通过候选准入、实体 ACL、职责分离、必要外部 MOC 和人工批准。

---

## 8. 数据库、服务与接口落地设计

### 8.1 存储策略

实施时迁移号必须取当时 `VERSIONED_MIGRATIONS` 最大值 + 1；不得修改 legacy 基线或提前把本方案写死为某个版本。

| 需求 | 优先复用 | 允许的最小扩展 | 禁止 |
|---|---|---|---|
| 字段语义当前事实 | `field_dictionary` | 补不可变 semantic ID、规范量、标准版本、当前批准 revision；追加式 revision 表保存历史 | 新建第二张活跃字段字典 |
| 图谱定义版本 | `graph_snapshots` | 补父 revision、状态、批准和 supersedes 元数据 | 恢复旧 `moc_requests` |
| 生产运行快照 | `production_evidence_snapshots` | 补 snapshot/hash/compiler/status/revocation 结构；大对象仍可 JSON + 索引列 | 为四个消费者各建一套快照 |
| 编译/决策清单 | `decision_run_manifests` | 补 compiler/profile/candidate/receipt 引用或独立附属明细表 | renderer 自报证据状态 |
| 血缘 | `data_lineage_records/data_usage_links` | 补必要的来源类型和 snapshot usage | 无血缘复制任务值 |
| 因果 | 保留 `causal_edges` 兼容 BBN/legacy | 新增 append-only assertion + evidence 记录，明确 edge family | 把旧 p_value 直接升级成硬因果 |
| 约束变更 | `configuration_change_sets/items` | 扩展 domain、外部 MOC 引用、原子审计 | 高风险 `registerAutoApplied()` |
| 候选评估 | `decision_run_manifests` + 新明细 | 仅新增候选/检查明细和 rejection code 记录 | 每个优化器各存一套不可比较结果 |

### 8.2 建议服务边界

| 服务 | 职责 | 不负责 |
|---|---|---|
| `industrial-semantic-service.ts` | 字段身份、单位、基准、角色、批准 revision | 自动猜测现场语义 |
| `graph-projection-service.ts` | 工艺作用域图投影、别名化、预算和裁剪说明 | 自行生成生产事实 |
| `context-compiler-service.ts` | snapshot → CanonicalContextIR → 四路投影 | 业务页面直接查库拼包 |
| `causal-evidence-service.ts` | 断言、证据、审批、冲突、supersede | 把相关性自动晋级因果 |
| `candidate-admission-service.ts` | 所有候选统一安全/证据准入 | 生成候选或下发控制 |
| `decision-proof-service.ts` | 收据、hash、重放和报告证据 | 修改历史决定 |

现有 `TaskContextBuilder`、`ReconciliationService`、`MLBridgeService`、`ProductionEvidenceGateService`、`ConfigurationChangeSetService`、规则/脱敏/外发服务继续作为底层能力，不被替换。

### 8.3 IPC 与 preload 原则

- 只读图谱运行能力扩展现有 `window.api.graph.*`，不新建“专家中心”命名空间；
- 编译器内部投影、真实位号映射、完整候选全集不直接暴露 renderer；
- 组态写入使用 `graph.edit` 或经 G2 冻结的新高危 op，必须 Capability Token；
- 所有 IPC 使用 strict schema、服务端 `process_code/batch_id` ACL、稳定错误码、审计和幂等；
- 角色不能仅靠前端隐藏按钮；operator 即使直接调 IPC 也必须被拒绝；
- 任务、批次、图谱 revision、模型、决策和导出均作为实体访问资源。

### 8.4 角色与职责分离

V6.2 需要在现有 admin/operator 之上表达业务职责：

- process engineer / analyst；
- model trainer；
- model validator；
- safety reviewer；
- decision approver；
- auditor。

必须满足：

- author ≠ reviewer；
- trainer ≠ validator/activator；
- constraint editor ≠ approver；
- 图谱/语义/机理/因果/安全限不能 auto-apply；
- 高风险业务写与审计/outbox 同事务，审计失败回滚；
- 所有权限同时包含 action、resource、site/plant/process/batch scope。

---

## 9. 分阶段实施顺序

### Wave 0：激活、基线与治理（G0～G4）

1. V6.1 前置真实完成；
2. 冻结现有叠加、衡算、模型、区间、OOD、反算和策略点基线；
3. 冻结工业语义和版本/hash 合同；
4. 建立资源级 ACL、职责分离、审计原子性、迁移和性能预算。

**退出门**：没有歧义映射；同输入 hash 确定；跨工艺 ACL 负向测试通过。

### Wave 1：工业语义纠偏（I1～I4）

先改权限/审计原子性，再修叠加、衡算、测点和稳态。禁止 UI 先行把错误语义包装得更漂亮。

**退出门**：跨量纲、标准状态、库存、回流、坏仪表和事件污染反例全部有正确结果。

### Wave 2：证据快照与编译器（C1～C6）

先内部只读编译，不接云端新能力；对比现有六层包，证明没有字段和作用域漂移，再切换消费者。

**退出门**：同一快照四路投影可重放；GraphRAG 只出现一个规范块；云端 C 类/原始 historian 泄漏为零。

### Wave 3：专业工作面（W1～W6）

以编译器和快照为唯一数据源，完成批次回放、根因、就绪度、图上任务和版本差异。

**退出门**：operator 连续旅程、页面状态恢复、角色负向测试和大图性能通过。

### Wave 4：混合与图时序 Challenger（H1～H6）

局部机理先行；灰箱残差后行；图时序最后，且始终先作为 Challenger。

**退出门**：批次/时间/OOD/工况留出预注册；复杂模型实证优于 Champion 和朴素基线；回退演练通过。

### Wave 5：候选准入与稳健优化（O0～O4）

先建立统一候选信封和准入，再扩展目标/场景；禁止先做炫目的 Pareto 页面。

**退出门**：属性/对抗测试无 infeasible 输出；无 CVaR 证据时诚实失败；无控制写通道。

### Wave 6：受控现场试点（O5、Q1～Q8）

只选低风险、可回退的少量工艺和问题，记录基线、建议、实际动作、实绩和人工负担。

**退出门**：工艺负责人签字；产品声明与真实证据一致；完整 `npm run verify`、UI、在线 ML、性能和安全门全绿。

### Wave 7：研究门（O6）

安全策略学习另行 Go/No-Go。没有可验证环境、控制屏障、独立安全评审和零直控通道时不立项。

---

## 10. 验收矩阵

### 10.1 工业语义

| 编号 | 场景 | 期望 |
|---|---|---|
| TC62-SEM-001 | 同字段现场别名往返 | semantic ID 不变，revision 可追溯 |
| TC62-SEM-002 | 两个来源同 tag、不同工艺 | 按 source profile + process 隔离 |
| TC62-SEM-003 | 映射置信度低或多候选 | 阻断自动入模/衡算，进入例外队列 |
| TC62-OVERLAY-001 | 节点含温度、压力、流量 | 不产生跨字段均值 |
| TC62-BAL-001 | kg/h + t/h | 换算后闭合 |
| TC62-BAL-002 | kg/h + kmol/h 且无分子量 | 阻断 |
| TC62-BAL-003 | 储罐库存增加 | 正确计入 accumulation |
| TC62-STEADY-001 | 平直坏仪表 | 不判为有效稳态 |
| TC62-GOLDEN-001 | 产品相同但负荷/原料不同 | 不进入同一默认 cohort |

### 10.2 上下文与外发

| 编号 | 场景 | 期望 |
|---|---|---|
| TC62-CTX-001 | 同 snapshot/profile 重编译 | 字节级规范输出或 canonical hash 一致 |
| TC62-CTX-002 | local context 请求工艺 A | 不含工艺 B 节点 |
| TC62-CTX-003 | 云端 profile | C 类值、真实位号、文件路径为 0 |
| TC62-CTX-004 | GraphRAG + prompt | 只出现一个 canonical graph block |
| TC62-CTX-005 | 删除字段触发预算 | 有删减理由和最终 Token/bytes 重算 |
| TC62-CTX-006 | 伪造 LLM evidence ID | 响应拒绝入库/降级 |
| TC62-CTX-007 | snapshot 被撤销 | 下游 manifest 定向 stale |

### 10.3 模型与因果

| 编号 | 场景 | 期望 |
|---|---|---|
| TC62-HYB-001 | baseline + residual | 数值、单位和分量收据正确 |
| TC62-HYB-002 | baseline NaN/越域 | 不静默当 0，降级或拒答 |
| TC62-GTS-001 | Challenger 影子运行 | 与 Champion 同快照；不写 recommendation |
| TC62-GTS-002 | Challenger 超时 | 不拖垮 Champion 主响应 |
| TC62-CEG-001 | 旧 `causal_edges` 关联 | 只能标 legacy/BBN/hypothesis |
| TC62-CEG-002 | 因果断言缺 lag/数据 hash | 不得晋级 validated |
| TC62-CEG-003 | 跨工况符号冲突 | 降级并展示冲突证据 |
| TC62-UQ-001 | OOD 或区间失效 | ABSTAIN，且给补证路径 |

### 10.4 优化与决策

| 编号 | 场景 | 期望 |
|---|---|---|
| TC62-OPT-001 | 非 MV 字段被优化 | 拒绝 |
| TC62-OPT-002 | 候选越 max step/rate | 拒绝并保存原因 |
| TC62-OPT-003 | dominated 候选 | 从展示集剔除、原始评估仍可审计 |
| TC62-OPT-004 | 无 CVaR 校准 | `RISK_UNAVAILABLE` |
| TC62-OPT-005 | 全部候选不可行 | 返回“无可行方案”，不伪造建议 |
| TC62-OPT-006 | 重复随机种子与快照 | 结果可重放 |
| TC62-DEC-001 | renderer 提交 qualified | 服务端忽略/拒绝，自行推导 |
| TC62-DEC-002 | 作者尝试批准自己的高危变更 | 阻断 |
| TC62-DEC-003 | 审计写失败 | 业务事务回滚 |
| TC62-DEC-004 | 搜索控制写 IPC | 0 个自动设定值通道 |

### 10.5 性能与恢复

建议固定基准夹具，而不是用日常小库证明性能：

- 1k/10k 图节点；
- 百万 historian 点；
- 24 小时、7 天和完整长周期窗口；
- 100/1,000 个候选；
- 本地 ML 在线、离线、超时、崩溃和取消；
- Electron 主进程中途退出与数据库 busy。

记录：

- 编译 P50/P95/P99；
- 峰值内存；
- 图/时序加载耗时；
- 缓存命中/失效；
- 主线程最长阻塞；
- 恢复后是否存在半成品 snapshot/receipt；
- Challenger 是否影响主链延迟和稳定性。

具体性能阈值在 G1 用现场硬件基线冻结，规划阶段不凭空写营销数字。

---

## 11. 安全、治理与失效策略

### 11.1 安全红线

1. 原始 historian、未脱敏逐点时序、C 类字段、真实位号和内部路径不出境；
2. LLM 不创建字段映射、因果结论、硬约束或执行许可；
3. 模型和优化器没有写 DCS/MES 的 IPC/HTTP 通道；
4. 高风险变更必须有实体 ACL、Capability Token、职责分离和原子审计；
5. 证据冲突时降级或阻断，不用默认值伪装成功；
6. 历史快照、断言和决定只能 supersede，不能原地重写。

### 11.2 故障处理

| 故障 | 行为 |
|---|---|
| ML 服务离线/超时 | 回退已验证本地基线或只展示规则/机理检查；不启动云端数值替代 |
| LLM 超时/超预算 | 保留本地数值与证据链，外发失败可重试，不产生空建议 |
| 图谱/语义 revision 不匹配 | 编译阻断并提示重新生成 snapshot |
| 数据质量 D/OOD | ABSTAIN |
| 机理和 ML 显著冲突 | CHECK_ONLY/EXPERIMENTAL |
| 审计或 receipt 写失败 | 业务状态不提交 |
| Challenger 崩溃 | 熔断 Challenger，不影响 Champion |
| 无可行优化候选 | 明确返回无可行域及缺证/约束原因 |

### 11.3 回滚

- 数据库迁移整包事务，异常恢复到旧 head；
- 新编译器先双跑比对，不立即替换旧消费者；
- 模型通过 registry/deployment history 回退 Champion；
- 图谱/语义/约束发布保留父 revision；
- 页面通过 feature flag 逐角色开放；
- 影子结果不写正式 recommendations；
- 禁止为了回滚便利修改或重放历史 snapshot。

---

## 12. Go/No-Go 与产品声明

### 12.1 语义与编译器 Go

- 所有进入模型/衡算/优化的字段规范映射覆盖率 100%；
- 无歧义映射；
- 跨工艺隔离和 ACL 负向测试通过；
- 同输入确定性 hash；
- 云端敏感泄漏为 0；
- 审计故障注入通过。

### 12.2 因果与模型 Go

- 因果估计器、假设、lag 和反例检查预先声明；
- 时间、批次和工况留出无泄漏；
- 混合模型引用已批准公式 revision；
- 图时序模型有稳定节点身份和同快照成对影子记录；
- 实证胜过 Champion/朴素基线；
- 可靠性、覆盖率、延迟和回退门通过。

### 12.3 优化与决策 Go

- 硬约束可由独立 evaluator 重放；
- 属性/对抗测试不产生 infeasible 建议；
- CVaR 有校准证据或明确不可用；
- evidence receipt hash 可验证；
- ACL、职责分离和必要外部 MOC 通过；
- 无任何自动控制写通道。

### 12.4 可说与不可说

在现场对照完成前，只能说：

- “建立了可复现的工业上下文和证据链”；
- “新增了影子 Challenger 和稳健候选准入”；
- “在指定数据集和工况下达到某项离线/影子指标”。

不能说：

- “全面符合 ISA/ISO 标准”；
- “图模型一定提高准确率”；
- “已得到完整 Pareto 前沿”；
- “实现了工业最优控制”；
- “系统完美无瑕或行业唯一”。

---

## 13. 外部技术依据

外部资料只用于校准术语和设计方向，最终实现仍以项目源码、现场数据和验收结果为准：

1. ISA-95：企业—控制系统活动模型和层级边界，[ISA 官方页面](https://www.isa.org/standards-and-publications/isa-standards/isa-95-standard)。
2. OPC UA PA-DIM：过程自动化设备信息模型和语义互操作，[OPC Foundation 规范](https://reference.opcfoundation.org/specs/OPC-30081/6)。
3. 混合第一性原理与机器学习建模综述，[Computers & Chemical Engineering](https://www.sciencedirect.com/science/article/pii/S0098135424003442)。
4. 面向过程故障传播的图模型研究，[Control Engineering Practice](https://www.sciencedirect.com/science/article/pii/S0967066124001485)。
5. 非平稳时间序列的自适应 Conformal 预测，[PMLR](https://proceedings.mlr.press/v162/zaffran22a.html)。
6. 化工过程安全强化学习综述；本方案只吸收安全约束和影子验证思想，不据此开放直控，[Processes](https://www.mdpi.com/2227-9717/13/6/1791)。
7. NIST AI RMF 1.0：AI 风险治理、测量和管理框架，[NIST](https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-ai-rmf-10)。

---

## 14. 交付边界

本方案和 [list.md](list.md) 共同构成 V6.2 的规划基线。当前不代表：

- V6.2 已激活；
- 任何代码或迁移已实现；
- V6.1 已完成；
- 新模型已提升准确率；
- 现场试点已通过；
- 已生成 Git 提交或推送远端。

项目负责人明确切线后，协调者必须先执行 `list.md` 的 G0，并以当时源码、迁移 head、测试基线和现场数据重新确认所有前置条件。
