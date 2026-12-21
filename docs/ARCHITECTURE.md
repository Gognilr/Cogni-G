# 工智策（Cogni-G）系统架构书 · 源码核验版

> ## ⚠ 2026-07-19 表结构抽查结论（读本书前必看）
>
> 本书被 CLAUDE.md 定为"schema/契约权威事实底座"，但 **`scripts/docs-truth-check.js` 并不核验本书**——它自 2026-06-30 成稿后**从未被自动校验过**。2026-07-19 对全书表结构断言做了机器抽查（`PRAGMA table_info` 逐列比对活动库），结果：
>
> | | 条数 |
> |---|---|
> | 抽查断言（列存在/不存在） | 约 150 |
> | **失败** | **11** |
> | 其中会直接写错代码的 | **4**（recommendations.content_json / decision_snapshots.sha256 / causal_edges.cpt_params_json / historian_samples 三列） |
>
> **`cpt_params_json` 全仓零命中，属本书原文虚构。** 各处已就地加 ⚠ 勘误标注。
>
> **本书的"逐列核验"承诺对 §3/§4（核心表）成立**——那部分 30+ 列断言**零失败**，包括最关键的三表值列名差异。**表结构失败全部集中在 §8「登记表」**，该节原文自称"仅列名登记、未逐列展开"，但实际写了列名且多处有误。**读 §8 请一律回源 `PRAGMA` 复核。**
>
> **已入常驻门禁**：`scripts/docs-truth-check.js` 的 `validateArchitectureColumns()` 现逐列核验本书（DDL 事实源 137 表 / 1468 列，取自源码而非本地库），并反向核验"无 X 列"类勘误防其过期。已在 `npm run verify` 链上。
>
> ## ⚠ 2026-07-19 §5 ML 契约核验结论（**8 处问题，2 处严重**）
>
> §5 无法用列比对覆盖（是运行时契约），已人工逐条核源码。**两条会直接造成静默错误**：
>
> 1. 🔴 **§5.1 P1-01 安全门位置写错**：原文称 predict "内部…process_code 空→不调 ML"。实际 bridge **不把关**，缺 process_code 时 `ml/server.py:117` **静默回退默认工艺 needle_coke**（拿针状焦模型预测别的工艺）。门在各**调用方**手里。新调用点必须自补检查。
> 2. 🔴 **§5.3 What-if 配方不完整**：原文只说改 `actual_value`，但导数特征的 `t0 = current_value` 优先——只改 `actual_value` 会留下**陈旧的 `__rate`/`__accel`**。生产代码 `ipc/ml.ts:1323-1324` 两者都改；**照本书原文抄会重现 B3-4 同族缺陷**。
>
> 另 6 处：§5.3"从不读扁平数组"措辞过宽（原料确实读扁平，且嵌套原料值键是 `value`）；§5.1 wire key 实为 `task_context` 非 `context_json`；§5.2 输出漏 4 个字段（含"不确定性分解"两项）；§5.4 `reverseInfer` 的 TS 类型未声明 `process_code`（靠 IPC 层 `as` 洗掉）；§5.4 `make_objective` 实在 `ml/engines/reverse.py:239` 的闭包内非 server.py；§5.5 端点漏 `/health` 与 `/rag/status`。各处已就地标注。
>
> ## ⚠ 2026-07-19 §6 安全闸 / §7 行业包核验结论
>
> **§7 有一处硬伤（照写拿 undefined）**：`payload` 的"12 段"用的是**数据库表名**，而 `PackPayload` 真实键名是另一套（`cp_graph_nodes`→`graph_nodes`、`area_definitions`→`area_defs`、`product_definitions`→`product_defs` 等 6 处不符；`prompt_templates` 段**根本不存在**，实为 `prompt_domain_block` 字符串），且漏列 `field_classification`/`raw_material_catalog`/`units` 等。**与 §8 表结构同型的"凭表名想象键名"错误。** ✅ 但 sha256 公式、单事务导入、pack.import 一次性 token 三条属实。
>
> **§6 三处过时**：`OP_TTL_OVERRIDES` 从 3 个增至 12 个（均 8h）；"reusable 仅 graph.edit"错——reusable 是 verify 调用方传参、十余 op 在用；`HIGH_RISK_OPS` 从 ~20 增至 ~35。**四级闸框架、脱敏分级、canary、二次令牌等机制本身都在，错的是清单与个别机制描述。** §6.4 出境链精确顺序未逐行核验（已在该节标注）。
>
> 全书表结构 + §5 ML 契约 + §6/§7 已覆盖。**未验**：§9 报告勘误表、§11 对接面索引（均为对其它章节的引用，随其它章节勘误已间接修正）。

> **版本**：v1.0（2026-06-30，为 V4.0 规划核验而作）
> **方法**：逐表/逐接口**直接读源码**得出，每条事实附 `file:line` 出处；与 （历史归档于 rchive/pre-v1.0.0）（逆向工程稿）冲突处**以本书为准**（报告逐列 schema 多处近似/有误，见 §9 勘误表）。
> **定位**：本书是 （历史归档于 rchive/pre-v1.0.0） / （历史归档于 rchive/pre-v1.0.0） 的**事实底座**——V4.0 任何 DDL/JOIN/FK/列名引用以本书为唯一权威；本书未覆盖的表，以 `src/main/database.ts` 的 `SQL_MIGRATIONS` 数组原文为准。
> **覆盖范围声明**：核验聚焦 **V4.0 直接对接面**（任务六层数据表、字段元数据、图谱、安全闸、ML 契约、行业包、能力令牌、角色）。非对接面的表（提示词版本、知识库、血缘等）仅列名登记、未逐列展开——需要时读 database.ts 对应行。

---

## 0. 一眼速览（与 V4.0 强相关的硬事实）

| 关注点 | 源码事实（以此为准） | 出处 |
|---|---|---|
| 角色 | **二元**：`admin` / 操作员（role≠admin）。无"专家"角色 | app.js `isOperatorRole` |
| `external_send_allowed` 在哪张表 | **`field_classification`**（不在 field_dictionary） | database.ts:1585 |
| 三张任务指标表的"值"列**各不相同** | process=`actual_value` / raw=`value_number` / product=`actual_value_number` | database.ts:342/284/396 |
| 图谱设计压/温/介质在哪 | **`cp_graph_edges`（边）**：medium/design_pressure/design_temperature；节点是 `physical_constraints_json`/`class_attrs_json` | database.ts:1740-1742 / 1712/1720 |
| 物理极值表 | `industrial_limits`，主键 `param_code`(=field_code)，列 `min_value/max_value` | database.ts:1689 |
| 工艺隔离键 | `process_code`（ALTER 加到 cp_graph_nodes / field_dictionary / analysis_tasks），工艺注册表 `process_defs` | database.ts:2490-2505 |
| ML predict 入参 | `{ task_id, context_json }`，context_json=原始六层包；非扁平特征 | ml-bridge-service.ts:65 |
| What-if 覆盖路径 | 必须改嵌套 `layer3_process_dynamic[].stages[].units[].metrics[].actual_value` | ipc/ml.ts:1230 |
| reverse_infer 路由 | payload 必带 `process_code`；feature/target 键=真实 field_code；需已训 XGBoost | page-ml-monitor.js:1924 / ml-bridge:318 |
| 金丝雀 | `dimensionless_refs` 表 + outbound-canary 播种 `field_economics` 值 | outbound-canary-service.ts:193 |
| **已发现 BUG** | `goldenBatchRepository.getFieldValues` 对 raw/product 表用了不存在的 `actual_value` 列 → 黄金批次对照块静默恒空 | §10 |

---

## 1. 分层与进程模型（核验自 §架构图 + 源码）

```
Renderer (Vanilla JS, 无框架)  app.js 路由(switchPage) + store.js + eventBus.js + 18 页面
        │ window.api.*（preload.ts contextBridge，唯一通信入口）
        │ ipcRenderer.invoke
   ipc-auth-gate（未登录→UNAUTHORIZED, fail-closed）
   → rate-limiter（30 req/min 令牌桶）
   → ipc-capability-guard（高危 op 二次验证，见 §6）
        │
   IPC Handlers  src/main/ipc/*.ts（registerAllIpcHandlers 统一注册，ipc/index.ts）
        │
   Services  src/services/*.ts（业务编排；★external-model-call-service 为主链）
        │
   Repositories  src/repositories/*.ts（better-sqlite3 同步 API，事务原子）
        │
   SQLite 主库 chemical-decision.db (WAL) + archive.db(冷) + safeStorage(AES-256-GCM)
        │
   Python ML  ml/server.py :17765（主进程 spawn + 崩溃自重启）
```
- **进程**：Electron 主进程 + Renderer + Python ML 子进程。单实例锁。100% 本机，无服务器。
- **沙箱（H6）**：不是独立 DB，而是 `userData` 整体重定向到 `<userData>/sandbox/` + **重启进入**（sandbox-mode.ts:46）。跑同一套 database.ts，故新表正常进 SQL_MIGRATIONS、运行期落当前 userData。

---

## 2. 数据库总览

- 主库 `chemical-decision.db`，WAL。
- ⚠ **勘误（2026-07-19）**：本节原称"建表与迁移全部集中在 `database.ts` 的 `SQL_MIGRATIONS`，新表追加到该数组末尾"——**2026-07-02 W1-1 重构后此说已作废，照做会静默丢失**。现行结构见 CLAUDE.md 开发建议 #4：
  - 建表 DDL → `src/main/db-schema.ts`（38 个 `CREATE TABLE IF NOT EXISTS`）
  - 迁移 → `src/main/db-migrations.ts`：legacy 基线数组（v1，**已冻结，追加=已 stamp 的库不重跑→静默丢失**）+ `VERSIONED_MIGRATIONS` 注册表（**新迁移唯一入口**）
  - **全量 DDL 必须三处合并读取**，只看一处会误判结构不存在
- 实测活动库 **133 张表**（原文"87 个"已过时）。下文逐列展开 V4.0 对接的核心表；其余见 §8 登记表。
- ⚠ **本书全文的 `database.ts:NNNN` 行号在 W1-1 拆分后已全部失效**，仅作历史线索，勿据以定位；以当日 grep 为准。
- **冷热分离**：archive.db 存归档六层快照（archived_context_snapshots / analysis_tasks_archive）。

---

## 3. 任务与六层数据表（A1/A2/A4/C3 取值来源 —— 最关键，逐列核验）

### 3.1 `analysis_tasks`（任务主表，database.ts:211）
关键列：`id`(PK) · `task_code`(UNIQUE) · `task_name` · **`task_type`**(自由 TEXT，C2 新增枚举无需改 schema) · `task_status`(默认 draft) · `creator_name`(NOT NULL，历史) · `creator_user_id`(新归属键) · `confidentiality_level` · `outbound_permission` · `cycle_id` · `cycle_phase_hours` · `forced_routing_policy` · **`process_code`**(ALTER 加，database.ts:2505，工艺隔离键) · `created_at/updated_at`。
> 注意：列是 `task_status` 不是 `status`；状态机 12 态。

### 3.2 三张"任务指标值"表 —— ⚠ **值列名各不相同（务必记牢）**

| 表 | 建表行 | 主"值"列 | 其它值列 | field_code 列 |
|---|---|---|---|---|
| `task_process_metric_values`（工艺参数） | 334 | **`actual_value`** REAL | setpoint_value/average_value/max_value/min_value/current_value/`value_t_minus_1`/`value_t_minus_2` | `field_code` |
| `task_raw_material_metric_values`（原料检验） | 278 | **`value_number`** REAL | value_text | `field_code` |
| `task_product_result_values`（产品质量） | 389 | **`actual_value_number`** REAL | current_value_number/target_value_number/deviation_value | `field_code` |

> **这就是 §10 BUG 的根因**：跨三表取 field_code→数值时，**不能**统一写 `SELECT field_code, actual_value`——后两表无 `actual_value` 列，`db.prepare()` 会抛 `no such column`。正确的统一读法见 §10 修复方案。
> **层级结构**：process 值挂在 `task_device_areas(295) → task_process_stages(306) → task_process_units(320) → task_process_metric_values(334)` 四层，这与六层包 JSON 的 `layer3_process_dynamic[].stages[].units[].metrics[]` 嵌套对应（What-if 覆盖路径，§5.3）。
> `task_raw_materials`(264) 是原料**头表**（material_type_code/supplier_code/is_replaceable…），其检验值在 `task_raw_material_metric_values`（A5 原料替代用头表的 is_replaceable/supplier_code）。

### 3.3 `recommendations`（建议表）
关键列：`id`(PK) · `task_id`(FK) · `recommendation_type` · **`confidence_score`** REAL · **`block_reason`**(规则拦截) · **`physics_check_passed`** · `rejection_tags_json` · `evidence_fields_json`(AI 引用字段集，C3 用) · 决策状态/决策人。
> ⚠ **勘误（2026-07-19）**：本节原写有 `content_json` 列——**该列在 recommendations 表上不存在**（全库 `content_json` 只属于 `sop_documents`）。建议内容实际拆散在 `goal_type/goal_text/action_target_type/action_target_code/action_direction/suggested_range_min/suggested_range_max/model_reasoning_summary` 等具名列上，证据分四列 `evidence_rules_json / evidence_experiences_json / evidence_cases_json / evidence_fields_json`。
> C3 经济影响：从 `action_target_code`（=field_code）+ `suggested_range_*` 取调整量，× `field_economics.value` 算 ΔProfit；不要去解析不存在的 content_json。

---

## 4. 字段元数据与图谱（A2 装置归属 / B3 越限 / B5 拓扑 / C1 定级）

### 4.1 `field_dictionary`（字段字典，database.ts:2010，PK=field_code）
列：`field_code`(PK) · `field_name` · `unit` · `data_type` · `field_category`(raw_material/process/intermediate/product) · `standard_field_type` · `sensitivity_level`(low/medium/high/critical) · `masking_required` · `safe_range_min/max` · `constraint_type`(soft/hard) · `is_steady_key` · `precision_abs` · `test_method` · `aliases_json` · `monotonic_json` · **`fluid`**(关联流体名，物质匹配用) · `phase_hint` · `is_computed`/`compute_expr` · `pack_id` · **`process_code`**(ALTER 加,2504)。
> **`external_send_allowed` 不在本表**（报告 5.3/7.1 此处错）。

### 4.2 `field_classification`（字段分级，database.ts:1579）⚠ C1 命门
列：`id`(PK) · `field_code`(UNIQUE) · `field_category` · `classification`(默认 B) · `restore_whitelist` · **`external_send_allowed`**(默认 1，C 类=0) · `notes` · `pack_id` · `enabled`(ALTER 加，见下)。
> **enabled 陷阱**：`auditRepository.getFieldClassification` 只取 `enabled IS NULL OR enabled=1` 的行（audit-repository.ts:467）；C 类行若 `enabled=0` → 脱敏管道视为"未配置"→回退默认→**经济值可能被放行外发**。C1 必须保证经济字段分级行 `enabled=1`。

### 4.3 `cp_graph_nodes`（图谱节点，database.ts:1705，PK=node_id UUID）
列：`node_id`(PK) · `node_type`(reactor/tank/pump/valve/sensor/unit…) · **`display_name`**(非 node_label) · `x`/`y`/`z`(独立列，**非 position_json**) · **`physical_constraints_json`**(如 `{"max_temp":250}`) · `unit` · `linked_field_code` · `node_code`(物理位号 R-101) · `parent_area_code` · `parent_stage_code`(ALTER,2060) · `health_baseline_at`(设备健康基线,C5) · `cumulative_throughput` · `equipment_class` · **`class_attrs_json`**(设备类属性实例) · `is_active` · **`process_code`**(ALTER,2501)。
> 报告说的 node_label/position_json/stage_code **不存在**。B3/C5 的设备级约束读 `physical_constraints_json` + `class_attrs_json`，**不是** design_pressure（那在边上）。

### 4.4 `cp_graph_edges`（图谱边，database.ts:1732，PK=edge_id）
列：`edge_id`(PK) · **`from_node`/`to_node`**(非 source/target_node_id) · `edge_type`(material/energy/signal) · `flow_quantity`/`flow_unit` · `design_params_json` · **`medium`**(介质名) · **`design_pressure`**(MPa) · **`design_temperature`**(°C) · `is_feedback_loop` · `from_port`/`to_port` · `linked_flow_field_code` · `is_active`。
> B5 拓扑差异比 `from_node/to_node/medium`；B3 流体越限/物质匹配读 `medium`(→substance_safety_props.fluid via aliases) + `design_pressure/temperature`。

### 4.5 `cp_graph_node_metrics`（测点绑定，database.ts:2043）
列：`id`(PK) · `node_id`(FK) · `field_code` · `sort_order` · `is_external_send` · `calibration_date` · `UNIQUE(node_id, field_code)`。
> ⚠ **勘误（2026-07-19）**：本节原称"field_code 全局唯一只在 IPC 层强制，schema 层只有复合约束"——**该描述已过时**。`db-migrations.ts:74`（v3）已建 **`CREATE UNIQUE INDEX idx_node_metrics_field ON cp_graph_node_metrics(field_code)`**，DB 层现有全局唯一约束（实测活动库已生效）。IPC 层阻断式校验仍在，属双层防御。
> ⚠ 但 v3 在**存量脏库**（历史跨节点重复 field_code）上会优雅降级跳过建索引，并记 `migration_pending__unique_idx_node_metrics_field`（db-migrations.ts:1078/1103）。故**不可假定该索引一定存在**，写代码仍需自行处理唯一性冲突。
> A2 装置归属：field_code →(本表)→ node_id →(cp_graph_nodes)→ parent_area_code。

### 4.6 `industrial_limits`（物理极值，database.ts:1689）
列：**`param_code`**(PK，=field_code) · `param_name` · **`min_value`/`max_value`** · `unit` · `enabled` · `pack_id`。
> 报告说的 lower_limit/upper_limit/dangerous_threshold **不存在**。B3 设备风险/A4 滑杆范围读 min_value/max_value。

---

## 5. ML 契约（A4/A5/A6/B2 命门 —— 防 B3-4 同类坑）

### 5.1 predict / predictEphemeral（ml-bridge-service.ts:65/97）
签名 `{ task_id:number, context_json:Record<string,unknown> }`。`context_json`=**原始** `TaskContextPackage`（`taskContextBuilder.build(taskDetail)`，**非脱敏包**）。规范取法（ipc/ml.ts:1067）：
```ts
const taskDetail = processRepository.getTaskDetail(taskId);
const contextPkg = taskContextBuilder.build(taskDetail);
```
- `predict` 会 `saveMLPrediction` 落库；**反事实/What-if 必须用 `predictEphemeral`（不落库）**。
- 进程路由：内部按 `processCodeForTask(task_id)` 路由。

> ✅ **勘误 + 已修复（2026-07-19，安全相关）**：本节原写"process_code 空→遵守 P1-01 安全门（不调 ML、走降级）"——**写的时候是假的**：`predict`/`predictEphemeral` 内部并不把关，`processCodeForTask` 查不到返回 `undefined` → JSON 省略该键 → **`ml/server.py:117` 回退默认工艺 `needle_coke`**，即用针状焦模型给别的工艺预测且**零报错**。P1-01 当时只由各调用方自行实现（`external-model-call-service.ts:369` / `econ-optimizer-service.ts` / `scaleup-service.ts` / `page-ml-monitor.js:2244`），bridge 是敞口。
> **现已把门上收进 bridge**（`assertProcessCodeForPredict`，fail-closed，抛 `[P1-01] <方法名> 拒绝调用…`），故本节原文**现在才成立**。各调用方原有前置检查保留不动——它们能给出更好的用户提示与审计，bridge 层只是兜底。
> ⚠ 修复时实测发现：`processCodeForTask` 原先只判真值，**`'   '` 空白串会被当作有效工艺码放行**，发给 ML 匹配不到引擎后仍旧回退 needle_coke。已改为 trim 后判空（回归锁 SP101-3）。
> 🔒 回归锁：`test/run-tests.js` 的 **SP101**（4 段，含"有 process_code 不得被拦"的对照组防恒抛假绿）。**该段不需要 ml_server 在线**——门在健康检查与任何网络调用之前触发。

- 载荷键名：TS 方法参数叫 `context_json`，但**发给 Python 的 wire key 是 `task_context`**（ml-bridge-service.ts:95/123）。读 server.py 或写 Python 侧测试时按 `task_context` 找。

### 5.2 输出 `MLPredictionOutput`（ml-bridge-service.ts:29）
顶层字段：`prediction_json`(string，需 JSON.parse) · `shap_json` · `anomaly_flags_json` · `model_version` · `ood_status`('in_dist'|'near_boundary'|'out_of_dist'|'unknown') · `ood_score` · `confidence_score` · `trust_score` · `trust_score_breakdown` · **`aleatoric_uncertainty`**(G4 偶然不确定性) · **`epistemic_uncertainty`**(G4 认知不确定性)。**OOD 判定 = `ood_status!=='in_dist'`**，勿自解析 prediction_json。
> ⚠ 勘误（2026-07-19）：原清单漏了 `shap_json`/`model_version`/`aleatoric_uncertainty`/`epistemic_uncertainty` 四项——**后两项正是三轨闭环里的"不确定性分解"**，按原清单会以为该能力不存在。

### 5.3 What-if 覆盖路径（ipc/ml.ts `makeCtx`，B3-4 教训）
**工艺参数**的特征抽取只走 `layer3_process_dynamic[].stages[].units[].metrics[]` 嵌套路径（`ml/engines/common.py:274-286`），**不读扁平 `process_metric_values`**。施加 override = 深拷贝 context_json，遍历该嵌套路径按 field_code 改写。只改扁平数组 = 静默空转（这就是 B3-4：±扰动对模型输入零影响 → 中心差分恒 0 → 整张增益矩阵全 ≈0）。

> 🔴 **勘误（2026-07-19，照原文写会重现 B3-4 同族缺陷）**：原文说"按 field_code 改 `actual_value`"——**只改 `actual_value` 不够**。同一循环里还会调 `_compute_derivative_features`（common.py:286）产出 `{fc}__rate` / `{fc}__accel` / `{fc}__dev` 三个导数特征，而其中 **`t0 = current_value`，`current_value` 缺失才回退 `actual_value`**（common.py:154-156）。
> 故只改 `actual_value` 时：`{fc}` 更新了 ✅，但 `{fc}__rate`/`{fc}__accel` **仍按原始 `current_value` 计算 → 陈旧特征与被覆盖的水平自相矛盾**，模型收到一组物理上不自洽的输入。这正是 common.py 自己警告的"训练/预测错位是静默精度灾难"。
> ✅ **生产代码是对的**（`ipc/ml.ts:1323-1324` **`actual_value` 与 `current_value` 同时改**），错的是本书的配方。**新写 What-if 请照 `makeCtx` 抄，不要照本节原文抄。**

> ⚠ **勘误（2026-07-19）**：原文"从不读扁平数组"**措辞过宽，只对工艺参数成立**。**原料指标确实读扁平结构**：`context['raw_material']` 扁平字典（common.py:261，旧/Excel 路径）**并存** `layer2_raw_material[].metrics[]` 嵌套列表（common.py:267）——且**嵌套原料的值键是 `value`，不是 `actual_value`**。A5 原料替代类 What-if 走的是这条路径，本书原先完全未提。
> ⚠ 另有 `cycle_context` 注入的相位/周期轨迹特征（`cycle_phase_hours`/`run_length_days`/`*__cyc_*`，common.py:294-305）与 `dq_flag_count`——它们**不随工艺参数 override 变化**，做敏感度分析时属于固定背景项。

> 报告 5.1 的"Layer 1–6"是**概念名不是 JSON key**；真实键以 builder 实产为准（如 `layer3_process_dynamic`）。

### 5.4 reverseInfer（ml-bridge-service.ts:318；submit/status/cancel:382-412）
payload `{ target_values, feature_bounds?, fixed_features?, method?, physical_constraints?, num_pareto_solutions?, process_code }`——运行期**必带 process_code**（渲染层 page-ml-monitor.js:2202 确实带）。键=真实 field_code。**前置：该工艺已训 XGBoost**（否则返回 error）。输出 `feature_recommendations[]` + `predicted_at_optimum` +（num_pareto≥2）`pareto_solutions[]`。

> ✅ **勘误 + 已修复（2026-07-19，类型与契约背离）**：`reverseInfer` 的 TS 入参类型**原先没声明 `process_code`**，运行期能通全靠 `ipc/ml.ts` 一句 `payload as Parameters<...>[0]` 把类型洗掉。后果是两条路都是坑：照本节写 TS 字面量会编译报错（多余属性检查），删掉它迎合类型又会静默落默认工艺。
> **现已补上 `process_code?: string` 声明**；并把 IPC 层的盲 `as` 强转换成**运行期校验**——缺失或空白直接返回 `{ ok:false, errorCode:'ML_REVERSE_NO_PROCESS' }`，不再下发。
> ⚠ 类型上仍是可选（ML 端签名允许缺省），**业务上必传**——IPC 边界已强制，勿依赖类型可选性。（`payload` 是 `Record<string, unknown>`，赋给具体类型必然需要一次转换，故 `as` 无法单纯删除；能做的是让它转换前先被校验过。）

> ⚠ **勘误（2026-07-19）**：`make_objective` **不在 server.py**，在 **`ml/engines/reverse.py:239`**（W2-2 拆分后迁走），且它是 `_reverse_infer` 内部的**闭包**、不是模块级函数。A6 经济目标仍按原意——在该闭包内加 `objective_kind:'economic'` 分支，复用 DE/Pareto，不新造优化器。

### 5.5 Python 端点（ml/server.py **:17765**，`ML_PORT` 环境变量可覆盖；do_POST 路由）
> ⚠ 勘误（2026-07-19）：本书原两处写 `:8765`。真实默认端口是 **17765**（`ml/server.py:28`），当初特意避开 Windows 动态/Hyper-V 保留段（6944–8380 会 bind 报 WinError 10013）——按 8765 连必然连不上。
真实存在（2026-07-19 全量核对 server.py 路由表，共 30 个）：`/health` · `/predict` · `/train` · `/train_from_excel` · `/validate_excel` · `/parse_historian_xlsx` · `/parse_lab_xlsx` · `/ocr_extract` · `/prop_lookup` · `/similar_episodes` · `/export_template` · `/set_schema` · `/reverse_infer` · `/reverse_infer_submit` · `/reverse_infer_status` · `/reverse_infer_cancel` · `/suggest_sampling` · `/discover_correlations`(SINDy) · `/drift_status` · `/training_versions` · `/get_version_snapshot` · `/clear_data` · `/train_status` · `/cluster_info` · `/dag_analysis` · `/update_bbn` · `/rag/embed` · `/rag/retrieve` · `/rag/rebuild` · `/rag/status`。
> ⚠ 勘误（2026-07-19）：原清单漏 **`/health`**（`mlBridgeService.isHealthy()` 依赖它，是 predict 的前置闸）与 **`/rag/status`**。
> P3-01 已删 `/similar`、`/anomaly`（报告仍列 /anomaly，已过时）。

---

## 6. 安全闸链与权限（核验自 ipc-capabilities.ts + 6.2 矩阵）

### 6.1 四级闸：认证网关 → 限流(30/min) → Capability Token → 渲染沙箱(contextIsolation/sandbox/nodeIntegration=false)。

### 6.2 Capability Token（ipc-capabilities.ts）
- 默认 TTL 30s（`TOKEN_TTL_MS`，:19）一次性消费。
- ⚠ **勘误（2026-07-19）**：`OP_TTL_OVERRIDES`（:63）**远不止 3 个**。给 **8h** 会话级 TTL 的现有 12 个：`graph.edit` / `historian.import` / `event.edit` / `econ.edit` / `scaleup.edit` / `doe.edit` / `trace.edit` / `sop.edit` / `hazop.edit` / `moc.edit` / `experiment.edit`；另 `collab.import` 刻意只给 **10 分钟一次性**（外来文件=攻击面）。
- ⚠ **勘误（2026-07-19，机制误解）**：原文"reusable 目前仅 graph.edit"**已过时且理解偏差**。`reusable` **不是 op 属性，是调用方在 `verify(token, op, {reusable})` 时传的参数**（ipc-capabilities.ts:212/221——`reusable:false` 才 `store.delete` 消费）。实际传 `reusable:true` 的 op 有十余个（graph.edit / doe.edit / econ.edit / event.edit / experiment.edit / hazop.edit / historian.import / moc.edit / scaleup.edit / sop.edit / trace.edit + 复用 graph.edit 的 cycles/economics/property/unit）。此外 `ipc-policy.ts:24` 有统一入口：`reusable: policy.stepUp === 'session'`。**判定某 op 是否会话级复用，要看它的 verify 调用点，不能看本节。**
- ⚠ **勘误（2026-07-19）**：`HIGH_RISK_OPS`（真实位置 :95-135，非原文"47-68"）**已扩容到约 35 个**，原文清单是旧子集。新增未列的含：`rule:deleteExpressionRule`、`setting.setMultiple`、`rule.expression.edit`、`model.activate`、`model.registry.approve/activate`、`prompt.activate`、`industrialLimits.edit`、`econ.edit`、`scaleup.edit`、`doe/trace/sop/hazop/moc/experiment.edit`、`experiment.train`、`collab.import`、`demo.manage`。**加新高危 op 前必读源码全表，勿数本节。**
- **设计规范**：轻量域写**不复用 graph.edit**（event.edit 先例）。→ V4.0 的 `econ.edit` / `scaleup.edit` 已落地（各自独立会话级 op）。
- **现有 H4 economics 写复用 graph.edit 且无 bug**——因其编辑器内嵌在工艺组态中心页（`ipc/economics.ts:22` 校验 graph.edit reusable，与该页共用 token）；**不要迁移**。

### 6.3 角色（6.2 矩阵，二元）
- operator 可：建/编辑任务、录数据、发起分析(capToken)、采纳/驳回、反馈、图谱写(capToken)、报告导出、审计只读。
- admin 独占：脱敏规则、用户管理、许可证、**行业包导入**、训练沙箱、AI 路由/Provider、系统体检、备份创建/恢复、彻底删除。
- **V4.0 定级**：价格账套/条目/碳因子/行业包编辑 = **admin**；分析/What-if/放大/沙盘演练 = operator。

### 6.4 脱敏出境链（external-model-call-service 主链）
P0 屏蔽(`field_classification.external_send_allowed=0`) → P1 Laplace 加噪 → P2 仿射 a·x+b+ε / Buckingham-π 无量纲化 → P3 直传 → **runCanaryGate**(扫 `dimensionless_refs` 原值 + outbound-canary 播种的 `economics:${field_code}`) → checkDpBudget → HTTPS → v2ProtocolAdapter(AJV) → restore(写 restore_audit_logs 哈希链) → 第二道规则拦截 → 落 recommendations/ai_inference_lineage/decision_snapshots。
> ⚠ **核验程度声明（2026-07-19）**：本链的**关键节点均在源码坐实**——`desensitize`(P0-P3 分级)、`runCanaryGate`、`checkDpBudget`、`v2ProtocolAdapter`、P1-01 安全门、两段式(single/two_stage)诊断-开方均存在。但**精确先后顺序未逐行核验**：实测 `checkDpBudget`(:563) 位于 `desensitize`(:594) **之前**，而 `runCanaryGate`(:850) 在其后，与本节"P3→canary→checkDpBudget"的排列**不完全一致**；两段式调用还会让 canary 覆盖两次出境事件(:977)。**做安全链改动前请直接读 `runOutboundAnalysis` 主体，勿只信本节箭头顺序。**
> C1 第三道防线：把新增价格/毛利加入 outbound-canary 种子集（§7 C1）。

---

## 7. 行业包 `.cgpack`（D2 依据，industry-pack-service.ts）
- 结构：`{ manifest{version,process_code,process_name,…}, payload{…}, sha256 }`。✅ **`sha256 = SHA256(JSON.stringify(payload))` 属实**（`computePackHash`，industry-pack-service.ts:186）。
- ✅ 导入 `importPack(db, pack, opts)`：**单事务**（`db.transaction`，:398）`INSERT OR IGNORE`；导出 `exportPack`；`pack:import` IPC **一次性消费** `pack.import` token（industry-pack.ts:217，admin）——**均属实**。

> 🔴 **勘误（2026-07-19，段名照抄会拿 undefined）**：本节原文列的"12 段"用的是**数据库表名**，而 `PackPayload`（industry-pack-service.ts:125）的**实际键名是另一套**。照原文写 `pack.payload.cp_graph_nodes` 会静默拿 `undefined`。逐项对照：
>
> | 原文段名（=表名，错） | payload 真实键名 |
> |---|---|
> | `cp_graph_nodes` | **`graph_nodes`** |
> | `cp_graph_edges` | **`graph_edges`** |
> | `cp_graph_node_metrics` | **`node_metrics`** |
> | `area_definitions` | **`area_defs`** |
> | `stage_definitions` | **`stage_defs`** |
> | `product_definitions` | **`product_defs`** |
> | `prompt_templates` | **不存在**——实为 `prompt_domain_block?: string`（一个字符串，非模板数组；导入时写 `process_defs.prompt_domain_block`，:692） |
> | field_dictionary / constraint_rules / equipment_classes / cycle_types / industrial_limits | 同名 ✅ |
>
> 且 **"12 段"低估**：`PackPayload` 实际字段更多，原文**漏列**了 `field_classification` / `raw_material_catalog` / `units` / `unit_enums` / `baseline_formulas` / `lag_defaults`（后三者无专属表，存 `app_settings` JSON）。**写 D2 前请以 `interface PackPayload` 源码为唯一键名事实源，勿数本节。**

- **D2 新增两可选段**（version 1.0→1.1，向后兼容）：✅ `economics`(含 items/carbon_factors/field_links，**无价格**) + `scaleup_template`——两键名属实。

---

## 8. 平台级与其它表（登记，V4.0 会引用的）

| 表 | 行 | 关键列 / 用途 |
|---|---|---|
| `process_defs` | 2490 | process_code(PK)/process_name/industry/prompt_domain_block/is_builtin — 工艺注册表（B1 三级绑 process_code 落此） |
| `operation_cycles` | 2224 | cycle_id(PK)/node_id/cycle_type/started_at/ended_at — 周期（C5 设备相位、能耗周期） |
| `unit_conversions` | 2543 | from_unit/to_unit/factor/offset/dimension，UNIQUE(from_unit,dimension,pack_id)；`base=from*factor+offset`，**跨 dimension 报错** — A2/A8 单位归一**走 base 单位**两段换算 |
| `substance_safety_props` | 2524 | fluid/aliases_json/lel/uel/flash/autoignition/tlv/idlh — 按 `cp_graph_edges.medium`→aliases 匹配（B3 安全） |
| `substance_molar_mass` | 2556 | fluid/molar_mass_g_mol — **dormant（V5.7 A3：仅建表/种子，源码未发现业务读写；不可宣称已提供摩尔↔质量换算）** |
| `field_type_dimensions` | 2567 | standard_field_type→M/L/T/Θ 指数 — Buckingham π（B2 scale_invariant 可选） |
| `dimensionless_refs` | 2424 | id/task_id/field_code/ref_value/**ref_source**/created_at — 金丝雀参考值（出境检测）。⚠ 无 `unit` 列（2026-07-19 勘误） |
| `field_economics` | 2264 | field_code(PK)/coeff_type/**value**/currency/note — H4 边际系数（C 级，A4/A6/C3/C5 边际模型） |
| `golden_batches` | 2276 | id/task_id(UNIQUE)/**label**/pinned_at/**is_active** — 黄金批次（**无 quality_score**，C4 动态算经济列） |
| `decision_snapshots` | 1627 | id/snapshot_id/task_id/desens_version/prompt_template_code/rule_version/ml_model_version/ood_status/confidence_score/**`raw_input_hash`**/triggered_rules/llm_explanation/diagnosis_json/tool_trace_json — 防篡改快照模式。⚠ **无 `sha256` 列**，防篡改字段名是 `raw_input_hash`（2026-07-19 勘误） |
| `distillation_corpus` | 1924 | corpus_uuid/task_id/**`usable_for_rag`/`usable_for_fewshot`/`usable_for_sft`/`usable_for_dpo`**(四个独立布尔标志)/**`preferred_label`**/quality_score/validated — 反哺语料。⚠ **无 `corpus_type` 枚举列**（一条语料可同时供多用途，不是单选）、**无 `preference_label`**（拼写是 `preferred_label`）（2026-07-19 勘误） |
| `causal_edges` | 1653 | **`parent`/`child`**(非 *_field_code)/p_value/sample_count/edge_type/updated_at + **`field_code` TEXT 可空**（v21，诊断字段对齐） — BBN。⚠ **无 `cpt_params_json` 列**——该列名全仓零命中，属本书原文虚构；CPT 参数不在此表（2026-07-19 勘误） |
| `historian_samples` | 2181 | id/**`batch_id`/`field_code`/`sampled_at`/`value`** — DCS 导入。⚠ 本书原写的 `timestamp`/`tag_values_json`/`window_id` **三列均不存在**：本表是**长表**（一行一字段一时刻），不是"一行一时刻 + JSON 宽表"（2026-07-19 勘误） |

> 未登记的表（prompt_template_versions/local_knowledge_docs/ai_inference_lineage/task_field_mappings/restore_audit_logs/audit_logs/…）按 database.ts 原文，V4.0 不直接改其结构。

### 8.1 V5.3 版本化迁移增补（2026-07-12 R2 审查后补录；行号=db-migrations.ts）

> ⚠ **全量 DDL = db-schema.ts + db-migrations.ts（legacy 基线 + VERSIONED_MIGRATIONS）三处合并读取**，只审 db-schema.ts 会误判下列结构不存在。
> ⚠ **版本号勘误（2026-07-19）**：本表原写"当前至 v21，下一版 v22"，**已严重过时**——`VERSIONED_MIGRATIONS` 实测最大版本 **v41**，新迁移从 **v42** 起。下表只覆盖 v17–v21，**v22–v41 未登记**，需要时直接读 db-migrations.ts。（CLAUDE.md 顶部写的"已用至 v22"同样过时。）

| 版本 | 结构 | 关键列 |
|---|---|---|
| v17 | `scaleup_runs` 增 6 列 | basis_task_id INTEGER / model_version TEXT / ci_k_used REAL / extrapolation_limit_used REAL / actual_json TEXT / verified_at TEXT（T1 溯源 + T2 实测回录） |
| v19 | 新表 `expression_rules` | id PK / name / process_code（NULL=全局）/ expr_json（受限布尔 AST）/ severity('hard'\|'soft') / enabled / created_at / updated_at + 索引 (process_code,enabled) |
| v20 | `hazop_studies` 增列 | guideword_coverage_json TEXT（研究级引导词覆盖快照，防配置变更篡改历史报告） |
| v21 | `causal_edges` 增列 | field_code TEXT 可空（驳回标签↔字段字典对齐） |

---

## 9. PROJECT_ARCHITECT_REPORT.md 勘误表（开发时勿轻信报告逐列 schema）

| 报告位置 | 报告写法 | 源码实际（本书为准） |
|---|---|---|
| 3.3/3.5 task_process_metric_values | `value/time_dim` | `actual_value`(+setpoint/current/t_minus_1/2)，database.ts:342 |
| 3.5 field_economics | `cost_per_unit` | `value`，database.ts:2268 |
| 3.5 golden_batches | `batch_label/quality_score` | `label/is_active`，**无 quality_score**，database.ts:2276 |
| 3.3 cp_graph_nodes | `node_label/position_json/stage_code` | `display_name`/`x,y,z`/`parent_stage_code`；设计压温在**边**，database.ts:1705/1732 |
| 3.5 cp_graph_edges | `source_node_id/target_node_id` | `from_node/to_node`，database.ts:1734 |
| 3.5 industrial_limits | `lower_limit/upper_limit/dangerous_threshold` | `param_code(PK)/min_value/max_value`，database.ts:1689 |
| 5.3/7.1 external_send_allowed | 在 field_dictionary | 在 **field_classification**，database.ts:1585 |
| 4.1 命名空间表 | 漏列 api.economics | 存在（preload.ts:489） |
| 4.3 端点 | 列 `/similar` `/anomaly` | 已删（P3-01）；真实见 §5.5 |
| 5.1 六层"Layer1-6" | 当作结构名 | 概念名 ≠ JSON key（真实 `layer3_process_dynamic` 等） |

> **报告在大局准确**（三轨闭环全链路、四级安全闸顺序、金丝雀=dimensionless_refs、二元角色矩阵、.cgpack 12 段、ML 端点族），可放心作全局参考；**逐列 schema 必查本书或 database.ts**。

---

## 10. 🐞 审查中发现的真实缺陷

### ✅ BUG-1（已修复 2026-06-30）：`goldenBatchRepository.getFieldValues` 引用不存在的列 → 黄金批次对照静默失效
- **位置**：[golden-batch-repository.ts:61-72](../src/repositories/golden-batch-repository.ts)。
- **现象**：三表 UNION 全写 `SELECT field_code, actual_value`，但 `task_raw_material_metric_values` 无 `actual_value`（真实列 `value_number`）、`task_product_result_values` 无 `actual_value`（真实列 `actual_value_number`）。SQLite 在 `db.prepare()` 编译期校验所有 UNION 分支列名 → **抛 `no such column: actual_value`**。
- **影响**：调用方 [task-context-builder.ts:506/524](../src/services/task-context-builder.ts) `buildGoldenDeltaBlock` 整体 `try/catch`+"静默退化为空数组"（注释 line 495）→ **六层包的"黄金批次对照块"恒空，该功能从未真正生效**（被防御式 try/catch 掩盖，测试不报错）。
- **正确写法（修复建议）**：
```sql
SELECT field_code, actual_value        AS v FROM task_process_metric_values     WHERE task_id=? AND actual_value        IS NOT NULL
UNION ALL
SELECT field_code, value_number        AS v FROM task_raw_material_metric_values WHERE task_id=? AND value_number        IS NOT NULL
UNION ALL
SELECT field_code, actual_value_number AS v FROM task_product_result_values      WHERE task_id=? AND actual_value_number IS NOT NULL
```
  并把读取改 `Number(r.v)`。
- **修复状态（2026-06-30 已落地并验证）**：已按上法修正 [golden-batch-repository.ts:61](../src/repositories/golden-batch-repository.ts)（含三表列名差异警示注释）。验证：`tsc` 零错误；`npx electron test/run-tests.js` **457/0/7**（7 跳过=ml_server 离线，无回归）。**回归锁**：新增 `test/run-tests.js` **S66**（S66-1 断言 getFieldValues 不抛错且 raw/product 值正确回读；S66-2 三表齐全合并）——回退修复则 S66-1 因 prepare 抛错而失败。**下游脱敏安全已核**：对照块经 `desensitization-pipeline.ts:475 processGoldenDeltas` 处理——出包前 `delete _delta_meta`（绝对值绝不外发），无干净线性映射的字段（含 P0/C 类经济机密）整条剔除，仅可外发字段映射到脱敏坐标系；异常则整块删除。故对照块复活后**不引入泄漏**。
- **对 V4.0 的影响**：A1/A2/C4 **不得复用历史坏写法**；`economic-calc-service` 用**正确三表三列**读法（已写入实现规格 A1/A2）。现 `getFieldValues` 已修好，可安全引用。

---

## 11. V4.0 对接面索引（每个新功能挂到的真实事实）

| V4.0 | 读/写的真实表·服务·契约（本书锚点） |
|---|---|
| A1/A2 取量 | 三表三列正确读法（§3.2 + §10）；单位归一走 `unit_conversions` base 段（§8） |
| A1 快照 | 仿 `decision_snapshots` 的 **`raw_input_hash`**（非 sha256，§8 勘误） |
| A2 装置归属 | field_code→cp_graph_node_metrics→cp_graph_nodes.parent_area_code（§4.5/4.3） |
| A4 What-if | predictEphemeral + 嵌套 actual_value 覆盖（§5.1/5.3） |
| A6/A7 | reverse_infer 必带 process_code + econ 目标（§5.4） |
| C1 | field_classification.external_send_allowed=0 + enabled=1 陷阱（§4.2）+ 金丝雀（§6.4） |
| C2 | analysis_tasks.task_type 自由 TEXT（§3.1） |
| C3 | recommendations.**action_target_code + suggested_range_\*** / evidence_fields_json × field_economics.value（**无 content_json**，§3.3 勘误） |
| C5 | cp_graph_nodes.health_baseline_at + physical_constraints_json（§4.3） |
| B1 | scaleup_levels.process_code→process_defs（§8） |
| B3 | 设备越限读 edges.design_pressure/temperature + nodes.physical_constraints_json + industrial_limits.min/max_value（§4.3/4.4/4.6） |
| B5 | 拓扑差异比 from_node/to_node/medium（§4.4） |
| D2 | .cgpack 12 段 + 新增 economics/scaleup_template（§7） |
| D1 | training_sessions 进 SQL_MIGRATIONS；isSandboxActive 门控（§1 沙箱） |
