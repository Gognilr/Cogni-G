# 工智策（Cogni-G）系统架构说明

> 本文档描述工智策 **`v1.0.0`** 的现行系统架构、数据模型、ML 服务契约、安全闸链与行业包规范。动态版本号、迁移头、端口与工具链锁以 [CURRENT_BASELINE.md](CURRENT_BASELINE.md) 为准。本文档的表结构与列名由 `npm run test:docs-truth` 依据源码 DDL 自动逐列核验。

---

## 1. 系统分层与进程模型

```text
Renderer（Vanilla JS + HTML/CSS，4 主线 + 2 折叠组导航壳 + AntV X6 2D 工艺图谱）
        │ window.api.*（src/main/preload.ts contextBridge 唯一通信入口）
        │ ipcRenderer.invoke
   认证网关（未登录 fail-closed） → 令牌桶限流 → Capability Guard（高危二次验证）
        │
   IPC Handlers（src/main/ipc/*.ts，统一注册于 src/main/ipc/index.ts）
        │
   Services（src/services/*.ts，业务编排、脱敏、规则、ML 桥接、报告与证据门）
        │
   Repositories（src/repositories/*.ts，better-sqlite3 同步事务 API）
        │
   SQLite 主库 chemical-decision.db（WAL） + 冷归档库 archive.db + safeStorage（AES-256-GCM）
        │
   本地冻结 Python ML 侧车（ml/server.py，127.0.0.1:17765，X-ML-Token 鉴权）
```

- **进程组成**：Electron 主进程 + 渲染进程（`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`）+ 本机 Python ML 子进程（由主进程拉起并监管崩溃重启），单实例锁运行，无中心服务器。
- **离线双机部署**：独立桌面程序 **工智策·外发网关（`CdpGateway/`）** 负责在物理隔离外网机上接收脱敏 `.cdp` 请求包、调用云端模型（支持流式汇总与非流式 JSON 兼容）并生成 `.cdpr` 回包。
- **训练沙箱**：通过将 `userData` 整体重定向至 `<userData>/sandbox/` 并重启进入（`src/main/sandbox-mode.ts`），与正式数据库物理隔离。

---

## 2. 数据库分层与迁移机制

- **主库与冷库**：主库 `chemical-decision.db` 启用 `WAL` 与外键约束；冷归档库 `archive.db` 存储归档六层快照与 90 天以上审计归档，并通过锚点表与启动对账保持防篡改连续性。
- **DDL 三处合并事实源**：
  1. `src/main/db-schema.ts`：基础建表 DDL（39 张核心表初始定义）；
  2. `src/main/migrations/legacy-baseline.ts`：冻结的初始基线迁移；
  3. `src/main/db-migrations.ts` + `src/main/migrations/*.ts`：`VERSIONED_MIGRATIONS` 版本化增量迁移注册表（**新增迁移唯一入口**，每包独立 SQLite 事务，失败整包回滚并硬停，禁止静默降级空库）。
- **核心表与列名规范**：以源码 DDL 为唯一权威；当前全量 DDL 事实源规模由 `npm run test:docs-truth` 动态核验输出。

---

## 3. 核心业务数据表（逐列核验）

### 3.1 `analysis_tasks`（任务主表）

关键列：`id`（PK）· `task_code`（UNIQUE）· `task_name` · `task_type` · `task_status` · `creator_name` · `creator_user_id` · `confidentiality_level` · `outbound_permission` · `cycle_id` · `cycle_phase_hours` · `forced_routing_policy` · `process_code`（工艺隔离键）· `created_at` · `updated_at`。

### 3.2 三张任务指标值表

三张值表的主数值列名各不相同，跨表查询必须按表显式别名投影（如统一 `AS v`）：

| 表 | 主数值列 | 其它关键值列 | 关联字段列 |
|---|---|---|---|
| `task_process_metric_values` | `actual_value` | `setpoint_value` / `average_value` / `max_value` / `min_value` / `current_value` / `value_t_minus_1` / `value_t_minus_2` | `field_code` |
| `task_raw_material_metric_values` | `value_number` | `value_text` | `field_code` |
| `task_product_result_values` | `actual_value_number` | `current_value_number` / `target_value_number` / `deviation_value` | `field_code` |

工艺参数表挂接在 `task_device_areas` → `task_process_stages` → `task_process_units` → `task_process_metric_values` 四级树上，对应任务上下文包中的 `layer3_process_dynamic[].stages[].units[].metrics[]`。

### 3.3 `recommendations`（建议表）

关键列：`id`（PK）· `task_id`（FK）· `recommendation_type` · `goal_type` · `goal_text` · `action_target_type` · `action_target_code` · `action_direction` · `suggested_range_min` · `suggested_range_max` · `model_reasoning_summary` · `confidence_score` · `block_reason` · `physics_check_passed` · `rejection_tags_json` · `evidence_rules_json` · `evidence_experiences_json` · `evidence_cases_json` · `evidence_fields_json`。

---

## 4. 字段元数据与工艺图谱

### 4.1 `field_dictionary`（字段字典）

主键 `field_code`（全系统全局唯一；跨工艺撞码时由仓储层写入 `${process_code}__${raw}` 命名空间）。
核心列：`field_code` · `field_name` · `unit` · `data_type` · `field_category` · `standard_field_type` · `sensitivity_level` · `masking_required` · `safe_range_min` · `safe_range_max` · `constraint_type` · `is_steady_key` · `precision_abs` · `test_method` · `aliases_json` · `monotonic_json` · `fluid` · `phase_hint` · `is_computed` · `compute_expr` · `pack_id` · `process_code`。

### 4.2 `field_classification`（字段分级与外发准入）

控制字段分级与是否允许外发。核心列：`id` · `field_code`（UNIQUE）· `field_category` · `classification` · `restore_whitelist` · `external_send_allowed`（C 类机密固定为 `0`）· `notes` · `pack_id` · `enabled`。
查询仅取 `enabled IS NULL OR enabled = 1` 的生效行；敏感字段必须保持 `enabled = 1` 以避免脱敏分级回退。

### 4.3 `cp_graph_nodes`（图谱节点）

核心列：`node_id`（PK）· `node_type` · `display_name` · `x` · `y` · `z` · `physical_constraints_json` · `unit` · `linked_field_code` · `node_code` · `parent_area_code` · `parent_stage_code` · `health_baseline_at` · `cumulative_throughput` · `equipment_class` · `class_attrs_json` · `is_active` · `process_code`。

### 4.4 `cp_graph_edges`（图谱边）

设计压力、设计温度与介质属性位于边上。核心列：`edge_id`（PK）· `from_node` · `to_node` · `edge_type` · `flow_quantity` · `flow_unit` · `design_params_json` · `medium` · `design_pressure` · `design_temperature` · `is_feedback_loop` · `from_port` · `to_port` · `linked_flow_field_code` · `is_active`。

### 4.5 `cp_graph_node_metrics`（节点-测点绑定）

核心列：`id` · `node_id`（FK）· `field_code` · `sort_order` · `is_external_send` · `calibration_date`。约束层面具备 `UNIQUE(node_id, field_code)` 以及面向 `field_code` 的全局唯一约束（IPC 阻断校验 + 数据库唯一索引双层防线；兼容存量脏库场景时服务层仍显式处理唯一冲突）。

### 4.6 `industrial_limits`（物理极值表）

核心列：`param_code`（PK，对应字典字段编码）· `param_name` · `min_value` · `max_value` · `unit` · `enabled` · `pack_id`。

### 4.7 平台级辅助表

| 表 | 关键列与用途 |
|---|---|
| `process_defs` | `process_code`（PK）/ `process_name` / `industry` / `prompt_domain_block` / `is_builtin` —— 工艺注册表 |
| `operation_cycles` | `cycle_id`（PK）/ `node_id` / `cycle_type` / `started_at` / `ended_at` —— 设备运行周期 |
| `unit_conversions` | `from_unit` / `to_unit` / `factor` / `offset` / `dimension` —— 走基准单位的两段量纲换算，跨量纲阻断 |
| `substance_safety_props` | `fluid` / `aliases_json` / `lel_vol_pct` / `uel_vol_pct` / `flash_point_c` / `autoignition_c` / `tlv_ppm` / `idlh_ppm` / `hazard_class` —— 介质安全属性 |
| `field_type_dimensions` | `standard_field_type` → M/L/T/Θ 量纲指数，支撑 Buckingham-π 无量纲化 |
| `dimensionless_refs` | `id` / `task_id` / `field_code` / `ref_value` / `ref_source` / `created_at` —— 出境金丝雀检测参考值 |
| `golden_batches` | `id` / `task_id`（UNIQUE）/ `label` / `pinned_at` / `is_active` —— 黄金批次 |
| `decision_snapshots` | `id` / `snapshot_id` / `task_id` / `desens_version` / `prompt_template_code` / `rule_version` / `ml_model_version` / `ood_status` / `confidence_score` / `raw_input_hash` / `triggered_rules` / `llm_explanation` / `diagnosis_json` / `tool_trace_json` —— 防篡改决策快照 |
| `distillation_corpus` | `corpus_uuid` / `task_id` / `usable_for_rag` / `usable_for_fewshot` / `usable_for_sft` / `usable_for_dpo` / `preferred_label` / `quality_score` / `validated` —— 多用途反哺语料 |
| `causal_edges` | `parent` / `child` / `p_value` / `sample_count` / `edge_type` / `updated_at` / `field_code` —— 统计/专家因果关联边 |
| `historian_samples` | `id` / `batch_id` / `field_code` / `sampled_at` / `value` —— DCS 历史采样长表 |
| `expression_rules` | `id` / `name` / `process_code` / `expr_json` / `severity` / `enabled` —— 跨字段表达式约束规则 AST |
| `field_economics` | `field_code`（PK）/ `coeff_type` / `value` / `currency` / `note` —— 边际经济系数（随 `COGNIG_ECONOMICS` 默认关闭） |

---

## 5. ML 推理侧车契约

- **服务端口与鉴权**：`ml/server.py` 监听回环地址 `127.0.0.1`（默认端口见 [CURRENT_BASELINE.md](CURRENT_BASELINE.md)，可通过环境变量 `ML_PORT` 覆盖），所有业务请求携带 `X-ML-Token`。
- **工艺隔离与 fail-closed**：`ml-bridge-service.ts` 在 `predict` / `predictEphemeral` 入口及 `ipc/ml.ts` 在 `reverseInfer` 入口强制校验 `process_code` 非空（trim 后判空），拒绝静默回退默认工艺。
- **预测与临时预测**：
  - `predict`：接收 `{ task_id, context_json }`（发送至 Python 的 wire key 为 `task_context`），传原始六层上下文包而非脱敏包，结果落库。
  - `predictEphemeral`：供 What-if、局部灵敏度与多方案比选使用，不污染正式预测台账。
  - 返回 `MLPredictionOutput` 包含 `prediction_json`、`shap_json`、`anomaly_flags_json`、`model_version`、`ood_status`（`in_dist` / `near_boundary` / `out_of_dist` / `unknown`）、`ood_score`、`confidence_score`、`trust_score`、`trust_score_breakdown`、`aleatoric_uncertainty`、`epistemic_uncertainty`。
- **What-if 覆盖规范**：工艺参数特征抽取走嵌套路径 `layer3_process_dynamic[].stages[].units[].metrics[]`，覆盖参数时必须**同时更新 `actual_value` 与 `current_value`**，以免导数特征（`__rate` / `__accel` / `__dev`）残留旧值造成物理不自洽。原料指标同时兼容 `context['raw_material']` 扁平字典与 `layer2_raw_material[].metrics[]`（值键为 `value`）。
- **目标反推**：`reverseInfer` 必传 `process_code`，特征/目标键均为真实 `field_code`，前置为该工艺具备已训合格本地模型；核心目标函数定义于 `ml/engines/reverse.py`。
- **不可变发布与空模型策略**：模型按工艺以不可变代次原子切换发布；随包 `ml_models/` 目录保持为空，不捆绑演示/合成模型。
- **HTTP 端点全表（43 个）**：
  `/clear_data` · `/cluster_info` · `/dag_analysis` · `/data_pool_columns` · `/discover_correlations` · `/drift_status` · `/excel_training_outcome` · `/exploratory/shap` · `/exploratory/similar` · `/exploratory/status` · `/exploratory/train` · `/exploratory/whatif` · `/export_template` · `/get_version_snapshot` · `/health` · `/model_card_evidence` · `/model_version_status` · `/ocr_extract` · `/parse_historian_xlsx` · `/parse_lab_xlsx` · `/predict` · `/prop_lookup` · `/prune_versions` · `/rag/embed` · `/rag/rebuild` · `/rag/retrieve` · `/rag/status` · `/reconcile` · `/reverse_infer` · `/reverse_infer_cancel` · `/reverse_infer_status` · `/reverse_infer_submit` · `/set_schema` · `/similar_batches` · `/similar_episodes` · `/suggest_sampling` · `/train` · `/train_from_excel` · `/train_status` · `/training_activity` · `/training_versions` · `/update_bbn` · `/validate_excel`。

---

## 6. 安全闸链、权限与脱敏出境

### 6.1 四级安全闸与 Capability Token

- 请求链：认证网关 → 令牌桶限流 → `ipc-capabilities.ts`（Capability Token / 安全档位）→ 渲染层沙箱。
- **默认 TTL**：一次性 `30 秒`；`OP_TTL_OVERRIDES` 对 10 项操作覆写会话级/短窗口 TTL（`graph.edit` / `historian.import` / `event.edit` / `econ.edit` / `scaleup.edit` / `trace.edit` / `sop.edit` / `provenance.edit` 为 8 小时；`econ.formula.approve` / `collab.import` 为 10 分钟）。是否消费由调用点 `reusable` 参数决定。
- **高危操作白名单**：`HIGH_RISK_OPS` 共 64 项；声明式策略表 `IPC_POLICIES` 统一驱动认证、授权与审计动作。
- **双安全档位**：
  - `single_user`（默认，单机专家模式）：登录即授权日常写操作，但硬编码 `ALWAYS_STEP_UP_OPS`（23 项，涵盖不可逆破坏、数据出境、全局安全/证据边界与受控审批）仍强制二次密码验证。
  - `controlled`（受控模式）：全部 `HIGH_RISK_OPS` 均要求二次验证并联动职责授权。
  - 两种档位均不影响完整审计记录（`audit_logs`）。

### 6.2 角色模型

系统采用二元基础角色（`admin` / 普通操作员 `role !== 'admin'`），并辅以具名核验人授权等细粒度职责机制。`admin` 独占脱敏规则治理、用户与安全档位管理、许可证、系统体检、备份恢复与彻底删除等高权限操作。

### 6.3 脱敏出境与双道规则链

在线直连、离线 `.cdp` 导出与脱敏预览共用统一授权信封 `prepareAuthorizedOutboundEnvelope()`：

1. 预算与权限前置校验（含 DP 预算检查与工艺外发许可）；
2. 六层白名单脱敏投影（P0 屏蔽 / P1 Laplace 加噪 / P2 仿射或无量纲化 / P3 受控直传；剥离可联立反解 C 类真值的偏差值与偏差比）；
3. `runCanaryGate` 金丝雀泄漏扫描（覆盖无量纲参考原值与机密字段值）；
4. 人工外发预览逐项确认；
5. 调用外部模型（直连或经 `CdpGateway` 离线 `.cdp` / `.cdpr`）；
6. 基于落库盐与别名词表快照执行白名单逆向还原（写 `restore_audit_logs` 哈希链）；
7. 第二道安全规则拦截（含在线图谱两段式分支与无区间禁调字段拦截）；
8. 落库建议、推理血缘与不可篡改决策快照。

> 精确调用顺序与错误处理以 `src/services/external-model-call-service.ts` 与 `src/services/outbound/` 源码为准。

---

## 7. 行业工艺包 `.cgpack`

- **文件结构**：`{ manifest, payload, sha256 }`，其中 `sha256` 为 `payload` 规范化 JSON 的 SHA-256 散列（见 `src/services/industry-pack-service.ts` `computePackHash`）。
- **导入保障**：`importPack` 在单个 SQLite 事务内执行；`pack:import` / `pack:importBundled` 经 `IPC_POLICIES` 校验 `pack.import` 令牌。
- **`PackPayload` 权威键名**：
  - 拓扑与结构：`graph_nodes` · `graph_edges` · `node_metrics` · `area_defs` · `stage_defs` · `equipment_classes` · `cycle_types` · `product_defs` · `raw_material_catalog`
  - 元数据与安全：`field_dictionary` · `field_classification` · `constraint_rules` · `expression_rules` · `industrial_limits` · `units` · `instrument_precision_defaults`
  - 扩展与提示词：`unit_enums` · `baseline_formulas` · `lag_defaults` · `prompt_domain_block` · `scaleup_template` · `economics`（可选结构定义，绝不包含价格账套）

---

## 8. 经济模块边界

经济核算能力通过运行时总开关 `COGNIG_ECONOMICS`（`src/shared/economics-flag.ts`）控制，默认关闭。关闭态下经济命名空间与界面入口整体隐藏，代码保留在 TypeScript 编译范围内以确保结构保鲜；`economic_status` 固定为 `DECLARED_MISSING`，永不阻断生产证据门或主分析链。详细边界与重开条件见 [specs/经济模块暂时下线方案.md](specs/经济模块暂时下线方案.md)。
