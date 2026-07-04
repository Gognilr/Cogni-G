# 工智策 V4.0 升级 · 总体开发规划（PLAN）

> **创建时间**：2026-06-30
> **依据**：[工智策_软件功能说明书_v4.0.0.md](工智策_软件功能说明书_v4.0.0.md)（定稿）
> **范围**：A 经济效益推演中心（A1–A8）+ B 研发放大推演中心（B1–B5）+ C 经济能力嵌入增强（C1–C5）+ D 平台能力复用增强（D1–D2），共 20 项
> **基线**：V2.3.1 / V3.0（CogniGraph Builder Phase 0-6 全完成）+ V4.0 ML/导入/工艺隔离修复 9 项全完成（465/0/1）
> **协作规则**：遵守 CLAUDE.md 永久规则；任务状态唯一源 = [list.md](list.md)（V4.0 功能升级 20 项）；领项即占位（⬜→🔄），完工即更新（🔄→✅）并在本文件追加完成记录。
> **相关**：此前已完成的 ML/导入/工艺隔离 9 项修复见 [list-修复-ML与导入与工艺隔离.md](list-修复-ML与导入与工艺隔离.md)。
>
> ## 📐 施工图在哪？
> 本文件是**战略规划**（为什么做、做什么、分几波）。**逐功能"拿到即可写代码落地"的实现规格**（可粘贴的 DDL、精确函数/IPC/preload 签名、前端落点、算法步骤、验收 DoD、测试段）见 **[PLAN-实现规格.md](PLAN-实现规格.md)**。开发者领项后**直接读实现规格书对应卡片**施工；本文件读一遍建立全局即可。

> ## 📕 权威事实底座：[系统架构书-源码核验版.md](系统架构书-源码核验版.md)
> 第四轮审查**亲自逐表读源码**产出了一份源码核验的系统架构书——V4.0 一切 DDL/JOIN/FK/列名/ML 契约**以它为唯一权威**（每条附 file:line）。它取代了 [PROJECT_ARCHITECT_REPORT.md](../../PROJECT_ARCHITECT_REPORT.md)（逆向稿）在 schema 上的地位。
> **本轮还发现并修复了一个真实缺陷 BUG-1（✅ 已修复 2026-06-30）**：`goldenBatchRepository.getFieldValues` 对 raw/product 两表用了不存在的 `actual_value` 列（真实列分别是 `value_number`/`actual_value_number`），`db.prepare()` 编译期即抛错，被 `buildGoldenDeltaBlock` 的 try/catch 静默吞掉 → 黄金批次对照块恒空、该功能从未生效。**已按正确三列修正**（golden-batch-repository.ts:61），`tsc` 零错误 + 测试 **455/0/7** 无回归，且已核脱敏管线 `processGoldenDeltas` 出包前删 `_delta_meta`、剔除 P0/C 类字段 → 对照块复活不引入泄漏。详情见架构书 §10。

> ## ✅ 已与架构说明书对齐（第三轮审查，2026-06-30）
> 本规划已对照 [PROJECT_ARCHITECT_REPORT.md](../../PROJECT_ARCHITECT_REPORT.md) 全文核对，并以**源码为准**解决了文档与源码的冲突。**架构报告勘误登记**（开发时勿轻信报告的逐列 schema，完整版见架构书 §9）：
> | 报告位置 | 报告写法 | 源码实际（以此为准） |
> |---|---|---|
> | 3.5 task_process_metric_values | `value/time_dim` | **`actual_value`**（golden-batch-repo:64、ml.ts:162） |
> | 3.5 field_economics | `cost_per_unit` | **`value`**（database.ts:2264 DDL） |
> | 3.5 golden_batches | 含 `quality_score/batch_label` | **`label/is_active`，无 quality_score**（database.ts:2276）——C4 故用动态计算 |
> | 5.3/7.1 external_send_allowed | 在 `field_dictionary` | **在 `field_classification`**（database.ts:1585、audit-repo:467），且仅 `enabled=1` 行生效（见 C1 enabled 陷阱） |
> | 4.1 命名空间表 | 漏列 `api.economics` | 实际存在（preload.ts:489，decision-center 在用） |
> | 5.1 六层"Layer 1–6"命名 | 概念名 | 真实 JSON key 为 `layer3_process_dynamic` 等，以 builder 实产为准 |
>
> 报告在**大局**（三轨闭环全链路、四层安全闸、金丝雀=dimensionless_refs、权限矩阵=二元 admin/operator、.cgpack 12 段结构、ML 端点）准确可信，已据此校准本规划。

---

## 一、可行性总评（结论先行）

**结论：V4.0 说明书整体高度可行，且对系统是一次"质的提升"。** 它不是推翻重建，而是在已稳固的底座上做**价值层（经济）+ 场景层（研发放大）**两个维度的纵向延伸。核查实际代码后，说明书声称"已有"的能力全部属实，且部分 V4.0 功能的底层引擎已经存在，只缺"经济目标 + 业务外壳"。

### 1.1 核查实证（说明书声称已有 vs 代码实际）

| 说明书引用的现有能力 | 代码实证 | 结论 |
|---|---|---|
| 工艺图谱 CogniGraph | `cp_graph_nodes/edges/node_metrics` + `graph-repository.ts` + `page-process-graph.js` | ✅ 属实 |
| ML 预测 + OOD + 不确定性 | `ml/server.py` PredictionEngine | ✅ 属实 |
| **差分进化反推 / Pareto 多目标**（A6/A7 底座） | `ml/server.py:3491` `scipy.optimize.differential_evolution` + `:3825` `num_pareto>=2` 三方案模式 | ✅ **引擎已存在**，缺"经济目标函数" |
| **SINDy 符号回归**（B2 底座） | `ml/server.py:478` `/discover_correlations`（LASSO/BIC 稀疏拟合） | ✅ **引擎已存在** |
| 规则引擎 / 物理验证 | `rule-repository.ts` + GraphRAG 物理验证器 | ✅ 属实 |
| 脱敏管线（C1 底座） | `desensitization-pipeline.ts` 四级 P0/P1/P2/P3 + 字段分级 A/B/C | ✅ 属实，经济字段可挂 P0 |
| **字段级经济系数**（A1/C3 底座） | **`field_economics` 表（H4）已存在** + `ipc/economics.ts`（list/upsert/delete，写需 Capability Token，value 标 C 级永不出境） | ✅ **已有雏形**，缺核算引擎与 UI |
| 黄金批次（C4 底座） | `golden_batches` 表 + `golden-batch-repository.ts` + `ipc/golden-batch.ts` | ✅ 属实，缺经济列 |
| 设备健康派生（C5 底座） | `equipment-health.ts`（运行时长/周期相位派生） | ✅ 属实，缺"损失货币化" |
| H6 训练沙箱（D1 底座） | `sandbox-mode.ts` + `ipc/sandbox.ts`（独立库/模型隔离/不耗 ε/强制 local_only） | ✅ 属实 |
| 行业包三表 + IPC（D2 底座） | `industry-pack-service.ts` + 12 个 `.cgpack`（resources/industry-packs/） | ✅ 属实，缺经济/放大模板段 |

> **关键判断**：A6/A7/B2 这三项看似最难（优化、多目标、符号回归），其算法引擎**已在 ml/server.py 落地并久经测试**，V4.0 的工作量集中在"接经济目标函数 + 业务编排 + 前端"，而非从零造算法。这显著降低了实施风险。

### 1.2 为什么是"质的提升"

当前系统回答的是 **"工况是否正常、参数怎么调更优、是否违规"**（物理/质量维度）。V4.0 让系统额外回答 **"这样调值不值钱、换原料省不省、放大会不会赔"**（经济/决策维度），并把"小试→中试→生产"这条研发主线纳入推演。这是从 **"工艺助手"** 到 **"工艺-经济决策平台"** 的定位跃迁，对目标客户（中小化工/研究院/中试基地）是直接的付费价值点，而非锦上添花。

### 1.3 主要风险与缓解（详见第六节）

1. **经济核算的口径风险**——边际测算 ≠ 财务核算，必须在 UI/报告显著声明边界（说明书红线一已明确）。
2. **放大推演的外推风险**——SINDy/相似准则在外推区不确定性陡增，B 模块必须强制输出置信区间 + OOD 警示，禁止给"点估计即真值"的错觉。
3. **经济敏感数据外泄风险**——价格/成本/利润是 C 级机密，C1 必须做到"本地计算、永不进 prompt/外发"，复用现有 P0 屏蔽 + 现有 `field_economics` 的"永不出境"约束（已在 ipc/economics.ts 注释固化）。

---

## 二、现状底座盘点（V4.0 可直接复用的资产）

| 能力域 | 复用资产 | V4.0 用途 |
|---|---|---|
| 经济系数 | `field_economics`(field_code/coeff_type/value/currency) + economics IPC | A1 核算的字段级单价/系数来源 |
| 优化引擎 | `/reverse_infer` DE + Pareto 三方案 | A6/A7 经济寻优直接复用，仅换目标函数 |
| 机理发现 | `/discover_correlations` SINDy | B2 从小试/中试数据提动力学 |
| 预测 | `/predict`（质量/收率/能耗） | A4 What-if、B2 放大后预测 |
| 图谱 | GraphRepository + BFS 子图 | B1 三级图谱、B5 拓扑差异、C5 设备定位 |
| 脱敏 | desensitization-pipeline 四级 + 字段分级 | C1 经济字段 P0 屏蔽 |
| 任务 | `analysis_tasks.task_type`(自由 TEXT) + 策略模板按 task_type 激活 | C2 新任务类型零 schema 改动 |
| 黄金批次 | golden_batches + repo | C4 经济列扩展 |
| 设备健康 | equipment-health.ts | C5 损失货币化 |
| 沙箱 | sandbox-mode.ts | D1 培训外壳 |
| 行业包 | industry-pack-service + 12 包 | D2 经济/放大模板段 |
| 单位换算 | `unit_conversions`(G7) | 能耗/价格跨单位归一 |

---

## 三、总体架构设计（新增物 / 改动面）

### 3.1 新增数据库表（追加到 `database.ts` SQL_MIGRATIONS 末尾，幂等）

| 表名 | 用途 | 关键列 |
|---|---|---|
| `econ_price_books` | A3 价格账套（多套切换） | id, name, currency, is_active, effective_from, note |
| `econ_price_items` | A3 账套明细：原料/产品/能源单价 | book_id, item_type(raw/product/energy), item_code, unit_price, unit |
| `econ_energy_meters` | A2 能耗项定义（电/蒸汽/循环水/燃料气/氮气/压缩空气） | code, name, energy_type, default_unit, node_code(可空，分装置) |
| `econ_calc_snapshots` | A1 核算结果快照（可追溯，SHA256 防篡改，复用 decision_snapshots 模式） | task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json |
| `econ_carbon_factors` | A8 能耗→碳排折算因子（平台级，pack 可提供） | energy_type, kg_co2_per_unit, unit, source |
| `scaleup_projects` | B1 放大项目（绑定三级图谱） | id, name, lab_graph_set, pilot_graph_set, prod_graph_set, status |
| `scaleup_levels` | B1 三级数据档案 | project_id, level(lab/pilot/prod), graph_node_set_json, dataset_ref |
| `scaleup_runs` | B2/B3/B4 推演记录 | project_id, from_level, to_level, predict_json, risk_json, econ_json, sindy_model_json |
| `training_sessions` | D1 沙盘演练记录（沙箱内） | sandbox_id, case_ref, score_json, report_json, created_at |

> **红线遵守**：所有"价值"列（unit_price/cost/margin）继承 `field_economics.value` 的 C 级定级——**永不进 prompt/外发**，仅本地展示与核算。新表均挂 `pack_id` 概念时复用 builtin 单一事实来源约定。

### 3.2 新增服务（`src/services/`）

| 服务 | 职责 | 复用 |
|---|---|---|
| `economic-calc-service.ts` | A1/A2 核算引擎：原料成本+能耗成本+产品收入→毛利；分装置分项 | field_economics + econ_price_* + unit_conversions |
| `whatif-service.ts` | A4 What-if 编排：参数→ML 预测→经济核算→差量 | ml-bridge predict + economic-calc |
| `material-substitution-service.ts` | A5 原料替代综合经济评估 | economic-calc + 原料目录 |
| `econ-optimizer-service.ts` | A6/A7 编排：构造经济目标函数 → 调 /reverse_infer（DE/Pareto） | 现有 reverse_infer |
| `carbon-accounting-service.ts` | A8 碳排核算 | econ_carbon_factors + 能耗 |
| `scaleup-service.ts` | B1–B5 编排：三级数据、放大推演、风险、经济、拓扑差异 | SINDy + predict + graph BFS + economic-calc |
| `equipment-loss-service.ts` | C5 设备健康→每日经济损失货币化 | equipment-health + economic-calc |

### 3.3 ML 服务改动（`ml/server.py`）

| 端点 | 改动 | 优先级 |
|---|---|---|
| `/reverse_infer` | 新增 `objective_kind: 'economic'`，目标函数 = Σ(field_economics 系数 × ΔX) − 罚项；复用现有 DE/Pareto 框架，**不新造优化器**。payload **必带 `process_code`**；feature/target/econ_coeffs 键须真实 field_code；前置=该工艺已训 XGBoost | A6/A7 |
| `/discover_correlations`（SINDy） | **可选**：增 `scale_invariant` 选项（Buckingham π 无量纲化，复用 `field_type_dimensions`），仅 B2 需跨尺度物理校正时 | B2 |
| B2 放大预测 | **首选 TS 编排**：用 from_level 工艺已训模型 `predictEphemeral`（嵌套 override，见规格 §0-E）+ TS 侧 CI 随 scale_ratio 放大 + OOD。**不新增 `/scaleup_predict` 整端点**（降风险，便于单测/回滚） | B2/B3 |

### 3.4 新增 IPC 命名空间（`preload.ts` + `ipc/`）

```
window.api.econ.*       // A1-A8：核算、价格账套、What-if、替代、寻优、碳排（写需 econ.edit token，admin-only 编辑）
window.api.scaleup.*    // B1-B5：放大项目、三级数据、推演、风险、经济、拓扑差异（写需 scaleup.edit token）
window.api.training.*   // D1：沙盘演练会话、评分、报告（仅 isSandboxActive() 时可用，强制 local_only）
```
> **不动既有 economics: 命名空间**（源码排查：其 upsert/delete 全部 4 处写调用都在工艺组态中心页 `page-process-graph.js`，与字段编辑共用 graph.edit，**现状无 bug**，强行迁移反会弄坏该页）。`econ.*` 是 V4.0 **新表**的并存命名空间，写操作用**新增** `econ.edit` op（仅在新页 `page-economics-center` 取得）；`field_economics` 逐字段系数编辑继续留在工艺组态中心页（graph.edit），新页只读。

### 3.5 新增前端页面（`src/renderer/pages/` + index.html + app.js 路由）

| 页面模块 | 菜单 | 承载 |
|---|---|---|
| `page-economics-center.js` | 经济效益推演中心（新增） | A1–A8 |
| `page-scaleup-center.js` | 研发放大推演中心（新增） | B1–B5 |
| （增强既有）`page-task-center.js` | 分析任务中心 | C2 价值优化任务类型 |
| （增强既有）`page-decision-center.js` | 决策分析中心 | C3 AI 建议经济影响 |
| （增强既有）`page-audit-center.js` | 保密与审计中心 | C1 经济字段脱敏标识 |
| （增强既有）`page-case-review.js` | 黄金批次/案例复盘 | C4 经济列 + D1 入口 |
| （增强既有）`page-process-graph.js` + `page-ml-monitor.js` | 工艺图谱/ML 监控 | B5/C5 |
| （增强既有）行业包管理 UI | 行业包 | D2 经济/放大模板段 |

> 前端铁律（详见实现规格书 §0-D）：Vanilla JS 无框架；只用 `styles.css` CSS 变量不写死色值；图标走 `window.icon()` **无 emoji**；字号走 `--text-*`、数字等宽（JetBrains Mono + tabular-nums）；escapeHtml 兜底；新文案即时 i18n（`t('中文')` + 同步 en.js，遮蔽作用域用 `window.t()`，禁 `\n` 作 key）；**单机·非实时**：不引入轮询/流式/在线遥测，数值皆任务派生静态快照。

---

## 四、分阶段实施波次（对齐说明书第九节四阶段）

> 每阶段完工门：`npm run build` tsc 零错误 + `npx electron test/run-tests.js` 全绿 + `npm run i18n:check` 0 缺失。

### 第一阶段 · 经济核算地基（A1、A2、A3、C1、C2）
**目标**：打通"工艺数据→经济数据"，建价格账套，经济字段脱敏，新增价值任务类型。
- A3 价格账套表 + IPC + 管理 UI（多账套切换、生效期）
- A2 能耗项定义 + 分装置分项
- A1 `economic-calc-service` 核算引擎 + 当前工况毛利总览卡 + econ_calc_snapshots 落库
- C1 经济字段并入脱敏管线 P0 屏蔽 + 审计中心标识
- C2 `analysis_tasks.task_type` 增"利润最大化/能耗最小化/成本最低化"枚举值（零 schema 改动）+ 任务向导选项

### 第二阶段 · AI 与推演经济化（C3、A4、A5、C4）
- C3 决策中心每条 AI 建议挂"预计收益/成本变化/风险等级"（由 economic-calc 算 Δ，**本地**）
- A4 `whatif-service` What-if 利润推演（参数滑杆→实时质量/收率/能耗/利润）
- A5 原料替代经济评估（不同供应商/品质/价格对比表）
- C4 golden_batches 增经济列（毛利/单位能耗成本/单位原料成本/综合经济评分）+ 筛选

### 第三阶段 · 研发放大推演中心（B1–B5）
- B1 scaleup_projects/levels 表 + 三级数据档案 + 各绑对应图谱
- B2 `/scaleup_predict` + SINDy scale_invariant + `scaleup-service` 推演引擎（**强制输出置信区间**）
- B3 放大风险量化（失败概率/设备风险/原料时间损失/参数敏感度，复用 DE 敏感度）
- B4 放大经济性评估（接经济核算 + 投资回报 + 风险损失）
- B5 三级图谱拓扑差异对比（graph BFS diff，标注新增/缺失/变化）

### 第四阶段 · 寻优与绿色（A6、A7、C5、A8）
- A6 `econ-optimizer-service` 经济目标 + `/reverse_infer objective_kind=economic`（利润最大/能耗最低/成本最低）
- A7 Pareto 多目标（利润/质量/能耗前沿，复用现有三方案模式）
- C5 `equipment-loss-service` 结垢/失活/效率下降→每日经济损失（货币化）
- A8 `carbon-accounting-service` 能耗折碳排 + 节能改造效益 + 碳成本

### 同步增强 · 复用能力外壳（D1、D2）
- D1 沙箱培训外壳：案例训练模式/参数演练/后果推演/评分/培训报告（沙箱内，强制 local_only、不耗 ε）
- D2 行业包增"经济模型模板"段 + "放大推演模板"段；导入导出/安装/升级/卸载（复用现有 .cgpack 机制）

---

## 五、依赖与建设顺序（关键路径）

```
field_economics(已有) ─┐
econ_price_books/items ─┼─→ economic-calc-service ─┬─→ A1 核算总览
econ_energy_meters     ─┘                          ├─→ A4 What-if ──→ C3 建议经济影响
                                                    ├─→ A5 原料替代
                                                    ├─→ A6/A7 寻优(复用 DE/Pareto)
                                                    ├─→ C4 黄金批次经济列
                                                    ├─→ C5 设备损失
                                                    ├─→ A8 碳排
                                                    └─→ B4 放大经济性
scaleup tables ─→ SINDy/scaleup_predict ─→ B2 ─→ B3 风险 ─→ B5 拓扑差异
```
**核心路径**：`economic-calc-service` 是 A 模块与 C/B4 的公共底座，必须第一阶段先稳。B 模块可与 A 后半段并行（不同开发者）。

---

## 六、风险与红线（强制约束）

| 风险 | 约束 / 缓解 |
|---|---|
| 经济核算被当成财务核算 | 所有核算 UI/报告固定声明"工艺优化边际测算，不替代 ERP/财务正式利润核算"（红线一） |
| 放大推演被当确定性真值 | B2/B3 **强制**输出置信区间 + OOD 警示；外推区高不确定性醒目标红；禁止隐藏 epistemic 不确定性 |
| 经济敏感数据外泄 | 价格/成本/利润 = C 级，C1 走 P0 屏蔽，**永不进 prompt/外发**（沿用 field_economics 既有约束 + 脱敏管线）；外发前由现有出境校验兜底 |
| field_code 全局唯一 | 经济系数挂 field_code，沿用现有阻断式唯一性闸，不破坏铁律 #8 |
| 写操作鉴权（**审查修正**） | V4.0 **新表**写 IPC 用**新增**独立会话级 op `econ.edit` / `scaleup.edit`（仿 `event.edit`，在各自新页取得），不复用离页即失效的 `graph.edit`。**既有 H4 economics: 保持 graph.edit 不动**——排查确认其写调用全在工艺组态中心页内、现状无 bug，迁移反会破坏 [page-process-graph.js:5509](../../src/renderer/pages/page-process-graph.js) |
| 角色越权（**审查修正**） | 系统**仅二元角色 admin/操作员，无"专家"**；价格账套/碳因子/行业包编辑 = admin-only，分析/What-if/放大/沙盘 = 操作员可用 |
| 沙箱机制误解（**审查修正**） | H6 沙箱=**userData 整体重定向 + 重启**（非独立 DB、非进程内热切换）；`training_sessions` 正常进 SQL_MIGRATIONS，运行期落当前 userData；D1 仅在 `isSandboxActive()` 时可用，否则引导去设置进沙箱 |
| UI/字体/令牌不合规（**审查修正**） | 强制 §0-D：**无 emoji**（`window.icon()`）、CSS 变量不写死色值、`--text-*` 字号、数字等宽（JetBrains Mono/tabular-nums）、标准页面外壳、escapeHtml |
| 暗示在线/实时 | **单机·非实时红线**：不引入轮询/ticking/流式/遥测；经济/放大数值=任务派生静态快照；What-if/沙盘的"即时重算"是用户驱动本地计算，文案动效不得暗示活数据 |
| 不引入禁止技术 | 仅用已批准栈（scipy/xgboost/AntV X6）；联邦学习/同态加密/完整数字孪生永久禁止；不引入 React/Vue |

---

## 七、验收门（每项功能 DoD）

1. tsc 零错误 + 现有测试套件全绿（回归防线，不可省）。
2. 新功能在 `test/run-tests.js` 末尾追加 `section('S...')`（或登记到待测试追踪表）。
3. 新增 UI 文案即时 i18n（en.js 同步，i18n:check 0 缺失）。
4. 写 IPC 经 Capability Token 校验；经济敏感字段经脱敏路径验证（不外发）。
5. 经济/放大输出带边界声明与不确定性（红线）。
6. 完工后在本文件追加完成记录，并把 list.md 对应项 🔄→✅。

---

## 八、完成记录（V4/V5 代码审查整改 · Sonnet 4.6 渲染层）

- **2026-07-04 · S1 P0 DOE 弹窗按钮失效修复（Sonnet 4.6）**：`showModal` footer 参数从 button 对象数组改回 HTML 字符串（原传对象 `.toString()` → `[object Object]`）；顺带修 token 落 DOM 安全问题——`doeConfirmSuggest(token)` 改为 `doeConfirmSuggest()` 内部自取 token，彻底消除 token 序列化进 onclick 属性。
- **2026-07-04 · S2 工艺码/区域/目标字段改动态下拉（Sonnet 4.6）**：`hazopShowGenerateModal()` / `mocShowCreateModal()` / `doeShowCampaignModal()` 均改 async，从 `listProcesses()` 动态载入工艺下拉；HAZOP 装置区联动 `hazopUpdateAreaOpts()` 过滤 `listNodes()` 节点；DOE 目标字段从 `dict.listFields()` 生成 `<select>`，无字段时优雅降级 `<input>`。
- **2026-07-04 · S3 DOE 结构化结果录入（Sonnet 4.6）**：`doeShowResultModal(runId)` 改 async，从 campaign+run 数据提取目标字段与参数字段，逐字段生成 `<input type="number">`（目标字段带"目标"徽标排首位）；`doeRecordResult()` 改用 `parseFloat` 逐字段校验，目标字段空值阻断，降级为无字段时的 JSON textarea。
- **2026-07-04 · S4 MOC 经济影响卡解析渲染（Sonnet 4.6）**：`_mocRenderEcon()` 改为解析 `econ_impact_json`（JSON.parse），提取 `deltaProfit/deltaCost/riskLevel` 渲染色彩数值卡（`var(--success)/var(--danger)` 着色），附"边际估算，非财务核算"声明；JSON 格式异常或字段缺失时优雅降级。
- **2026-07-04 · S5 safety-center CSS 变量修正（Sonnet 4.6）**：修正 13 处不存在的 CSS 变量（`--info-bg/--info/--success-bg/--danger-bg`）→ 改用 `gw-tag info/success/danger` 类；`font-size:12px` → `calc(12px * var(--font-scale))`；`var(--success,#4ade80)` → `var(--success)` 等。
- **2026-07-04 · S6 状态文案中文化（Sonnet 4.6）**：MOC diff 状态（added/removed/changed）补 `MOC_DIFF_STATUS_LABEL` 映射解决英文直出；HAZOP 状态、DOE 状态、采集函数文案均走 `t()` + en.js 即时翻译。
- **2026-07-04 · S7 HAZOP 0 行生成改 warning 提示（Sonnet 4.6）**：`hazopGenerate` 加 `process_code` 非空前置校验；0 行返回改 warning toast 并说明原因，替代原成功 toast 误导用户。
- **2026-07-04 · S8 skeleton 首屏 + 局部重渲染保滚动（Sonnet 4.6）**：DOE/HAZOP/MOC 三块渲染入口均先写 `_DOE_SKELETON`/`_SAFETY_SKELETON` 占位再 await 数据；`doeSelectCampaign`/`hazopSelectStudy`/`mocSelect` 改为局部重渲染——保存列表滚动位置 → 仅请求当前选项 detail → 更新右侧面板 + 恢复滚动，消除整页重建导致的滚动位置丢失。模块级 `_doeCampaignsCache`/`_hazopStudiesCache`/`_mocListCache` 缓存列表数据。

---

## 八、工作量与建议节奏（粗估）

| 阶段 | 主要交付 | 粗估规模 | 模型建议 |
|---|---|---|---|
| 一 | 5 表 + economic-calc + 1 新页 + 脱敏接入 | 中 | Opus 主导地基，Sonnet 跟 UI |
| 二 | 4 服务编排 + What-if UI + 黄金批次列 | 中 | 可并行 |
| 三 | B 模块全栈（新页 + ML 端点 + 4 服务） | 大 | Opus 主导 ML 端点与不确定性 |
| 四 | 寻优目标函数 + 碳排 + 设备损失 | 中 | Opus 兜底目标函数正确性 |
| D | 沙箱外壳 + 行业包模板段 | 小-中 | Sonnet 可承接 |

> 落地遵循说明书四阶段顺序；A 模块地基稳后，B 可并线推进。每阶段独立可交付、可回归，不做"大爆炸"合并。

---

## 完成记录

> 按 CLAUDE.md Rule 7：每完成一项在此追加（功能编号 + 改动文件 + 验证结果 + 遗留），并同步 list.md 状态。

### 2026-07-03 · D2 行业工艺包管理增强（Opus 4.8）

**背景**：勘误 E-1——无 industry_pack_* 三表，真实机制 = `.cgpack`（manifest + payload + SHA256）+ 各知识表 pack_id 溯源。本项按真实机制给 payload 增两可选段。**安全红线：价格账套（econ_prices/econ_price_books）= C 级机密，绝不入包。**

**改动文件**：
- **DDL**：`src/main/db-migrations.ts` 新增 v8 —— 给 `econ_items`/`econ_field_links`/`econ_carbon_factors` 加 `pack_id` 溯源列（ALTER，V4.0 新表走版本化迁移）。**econ_prices/econ_price_books 不加此列、不入包。**
- **序列化**：`src/services/industry-pack-service.ts` `PackPayload` 增两可选段——`economics: { items, carbon_factors, field_links }`（**绝不含价格**）+ `scaleup_template: { levels, suggested_fields }`；新增 `PackEconItem`/`PackCarbonFactor`/`PackEconFieldLink`/`PackEconomics`/`PackScaleupTemplate` 类型。老包缺段按空处理（向后兼容，sha256 自然覆盖新段）。
- **导出** `exportPack`：经济段只查 `econ_items`/`econ_carbon_factors`/`econ_field_links` 三表（按工艺过滤字段绑定与条目），**代码层根本不查 econ_prices/econ_price_books**（红线落到调用面）；放大模板段按 processCode 从 `scaleup_levels` 派生 level→scale_basis + econ 关联字段作 suggested_fields。
- **导入** `importPack`：事务内新增经济段 upsert（items/carbon_factors/field_links，打 pack_id，冲突策略沿用 skip/overwrite、onlyIfEmpty）+ 放大模板段落 `app_settings.pack_scaleup_template`（无专属表，仿 baseline_formulas forward-compat）。**纵深防御：只读 economics 的三个已知子段，即便包内恶意注入 prices/price_books/econ_prices 也一律忽略。**
- **IPC/前端**：`src/main/ipc/industry-pack.ts` `countSections` 增经济/放大条目计数；`src/renderer/pages/page-process-graph.js` 导入预览列出经济条目/碳因子/经济字段绑定/放大模板级别数 + 「含经济模型/含放大模板」徽标 + 「价格账套为本地机密，绝不入包」提示。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 D2 文案；`test/run-tests.js` 新增 S88 三例（**离线**：导出经济/放大段且序列化文本**绝不含价格值/账套名/unit_price**；导入落库打 pack_id + 恶意注入价格被忽略（econ_prices/price_books 表零变化）；老 v1.0 包向后兼容 + scaleup_template 落 app_settings）。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **511/0/14**（S88-1~3 全过，跳过均为 ml_server 离线在线段）+ i18n:check 缺失 0 + design:lint 通过（设计令牌违例 270 未增）。

**遗留**：
1. **卸载/升级生命周期未实现**：源码核查确认当前行业包机制**仅导入/导出，无 uninstall/removePack 落点**（全库 grep 零命中）；故经济段的"卸载只删 pack_id 匹配条目"无处挂载——pack_id 列已就位，待将来包卸载功能落地时可直接用。
2. scaleup_template 导入仅落 app_settings（forward-compat），未做"一键套用为新放大项目"的消费端；属可选增强。
3. C1 备注的出包前 Fable 5 二次安全评审建议：D2 是价格红线关键改动，出包前建议对 exportPack/importPack 的经济段 diff 做一次人工安全复核（S88-1 已自动化断言序列化无价格泄漏）。

### 2026-07-03 · B5 三级图谱拓扑差异对比（Opus 4.8）

**背景**：B 模块收官项。跨工艺（lab/pilot/prod）node_id 各异，故拓扑对比以**位号 node_code** 为稳定标识（边以两端位号 + 介质为键），符合铁律#8 位号语义。

**改动文件**：
- **服务**：`src/services/scaleup-service.ts` 新增 `diffTopology(projectId, levelA, levelB)`（只读不落库）。各级取绑定工艺 `graphRepository.listAllNodes(pc)` + `listAllEdges()`（按节点归属过滤）；**节点**按 node_code 集合差，changed 逐项比 `node_type/equipment_class/physical_constraints_json/class_attrs_json`（后两者经键排序 canonicalJson 稳定比对）；**边**按 `(from_code, to_code, medium)` 集合差，changed 比 `design_pressure/design_temperature/flow_quantity`；无位号节点排除并 loud warn；端点无位号的边跳过。返回 nodes/edges 差异列表 + summary 六计数 + warnings。
- **IPC/preload**：`src/main/ipc/scaleup.ts` 新增 `scaleup:diffTopology`（只读免 token）；`src/main/preload.ts` 暴露 `window.api.scaleup.diffTopology(projectId, levelA, levelB)`。
- **前端**：`src/renderer/pages/page-scaleup-center.js` 新增「拓扑差异」Tab——基准/对比级别选择 + 对比按钮 + summary 计数徽标 + 节点差异清单 + 管线差异清单，状态色标（新增绿 `success` / 缺失红 `danger` / 变化黄 `warning`），变化属性逐项列 `field: from → to`；warnings 常驻。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 B5 文案；`test/run-tests.js` 新增 S84 两例（**纯 DB**：造两工艺图谱差异 → 验证节点/管线 added/removed/changed 计数、R-101 变化含 physical_constraints_json；同工艺无差异 + 无位号节点排除告警 + 同级别报错）。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **506/0/14**（S84-1~2 全过，跳过均为 ml_server 离线在线段）+ i18n:check 缺失 0 + design:lint 通过（设计令牌违例 270 未增）。

**遗留**：
1. **X6 双画布可视化未做**：施工卡前端描述的"左右双画布高亮"依赖 `page-process-graph.js`（392KB）只读画布渲染抽为可复用模块（技术债 W2-4），本轮以色标差异清单达成 DoD（差集正确 + 变化属性逐项列出）；双画布随 W2-4 拆分单列（届时消费同一 `diffTopology` 结果着色即可）。
2. 节点变化仅比对四个语义关键属性（类型/类目/物理约束/类属性），坐标 x/y/z 等纯视觉属性不计入差异（避免噪声）。

### 2026-07-03 · B3 放大风险量化评估（Opus 4.8）

**背景**：B 模块第三环，依赖 B2（runScaleup 已落 predict_json 含 CI）。红线二：强制输出不确定性来源，越限为筛查提示非确定判定。

**改动文件**：
- **DDL**：`src/main/db-migrations.ts` `VERSIONED_MIGRATIONS` 新增 v7 `ALTER TABLE scaleup_runs ADD COLUMN operating_point_json TEXT`（scaleup_runs 在冻结的 legacy 基线建表，故走版本化 ALTER；令 `assessRisk(runId)` 自足可复现敏感度工况点，不依赖前端重传）。`runScaleup` 的 INSERT 同步落 `operating_point_json`。
- **服务**：`src/services/scaleup-service.ts` 新增 `assessRisk()` 四段：① **失败概率** = 关键目标越界尾概率（正态近似，σ 由 80% CI 区间 q10–q90 反推，读 `industrial_limits` param_code=field_code）⊕ 平均相对 CI 宽度（半权）⊕ OOD 分量（run.ood 抬 0.3），独立合成到 [0,1]；② **参数敏感度** = 逐字段 ±5% 扰动 `predictEphemeral` 复算目标均值最大摆幅并排序，**限流**：仅工况点内字段、显式勾选、>20 阻断、2N 次调用、ML 离线优雅降级；③ **设备越限**（读边不读节点作管线越限）= 候选工况（工况点 ∪ 目标均值）对照 to 级工艺图谱设计包络：`cp_graph_edges.design_pressure/design_temperature`、`cp_graph_nodes.physical_constraints_json.max_temp`、边介质 → `substance_safety_props` 闪点/自燃点；④ **原料/时间损失** = 失败概率 × 单次放大试验成本。结果写回 `scaleup_runs.risk_json`。附 Abramowitz-Stegun erf 正态 CDF。
- **IPC/preload**：`src/main/ipc/scaleup.ts` 新增 `scaleup:assessRisk`（写 risk_json，需 `scaleup.edit` token，async）；`src/main/preload.ts` 暴露 `window.api.scaleup.assessRisk()`。
- **前端**：`src/renderer/pages/page-scaleup-center.js` 新增「风险」Tab——选推演记录、单次试验成本、敏感度字段勾选（来自该 run 的 operating_point_json，≤20），展示失败概率徽标 + 合成依据 + 预期损失 + 目标越界尾概率表（复用 `renderCIBadge`）+ 设备越限筛查清单 + 敏感度排名表 + `renderOODBanner`；常驻「非确定判定、请结合物理复核」声明。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 B3 文案；`test/run-tests.js` 新增 S82 两例（**纯 DB 离线**：造图谱/物质安全/物理极值/工况点 → 验证越界尾概率、edge_pressure/node_temp_constraint/substance_flash 越限、预期损失=失败概率×成本、risk_json 写回；及无极值/无成本降级路径）。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **504/0/14**（S82-1~2 全过，跳过均为 ml_server 离线在线段）+ i18n:check 缺失 0 + design:lint 报告模式通过。

**遗留**：
1. 参数敏感度段需 ML 在线端到端跑绿（S82 仅覆盖离线核心三段：失败概率/设备越限/预期损失；敏感度 ML 路径可在开发者装 ml 依赖后手测，或随 S81/S76 在线段一并转绿）。
2. 设备越限为筛查提示，假定工况与设计口径同单位（压力 MPa / 温度 °C），UI 已常驻单位复核声明；跨单位精确换算（unit_conversions）未接入，属可选增强。
3. 失败概率合成权重（CI 半权、OOD 0.3）为工程缺省，未做设置化。

### 2026-07-03 · C4 黄金批次库经济增强（Codex）

**改动文件**：
- **服务**：`src/services/economic-calc-service.ts` 新增 `goldenEconRows(bookId?)`，对 `goldenBatchRepository.listActive()` 每条黄金批次按需调用 `calcForTask()`，动态附加毛利、原料成本、能耗成本、产品收入、产出量、单位原料成本、单位能耗成本、单位毛利与 0–100 经济评分；不改 `EconCalcResult` 既有字段语义。
- **IPC/preload**：`src/main/ipc/econ.ts` 新增 `econ:goldenEconRows` 只读 handler，`src/main/preload.ts` 暴露 `window.api.econ.goldenEconRows()`；接口免 token，仅本地返回经济敏感派生值，不进入外发链路。
- **前端**：`src/renderer/pages/page-case-review.js` 在案例复盘页新增「黄金批次经济」面板，支持账套切换、最低评分筛选、按经济评分/毛利/单位原料成本/单位能耗成本排序，并展示毛利、单位原料成本、单位能耗成本、经济评分、账套与 warnings。页面只消费 `econ:goldenEconRows()`，不自行拼经济核算逻辑。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 C4 文案；`test/run-tests.js` 新增 S85，覆盖动态经济列、评分排序关系、切换账套后值变化，以及 `golden_batches` 不新增冗余经济列。

**验证结果**：`npm run verify` 全绿——tsc 零错误；Electron 测试 **488/0/14**（S85-1~2 全过，跳过项均为 ml_server 离线在线段）；i18n:check 0 缺失/0 空；design:lint 通过（报告模式）。

**遗留**：C4 当前为服务层 + 页面层闭环，未额外做浏览器视觉冒烟；黄金批次经济评分口径为“单位毛利在当前黄金批次集合内归一化到 0–100”，适合本页排序筛选，不作为财务评分。

### 2026-07-03 · A5 原料替代经济评估（Codex）

**改动文件**：
- **DDL**：`src/main/db-migrations.ts` 在 `VERSIONED_MIGRATIONS` 新增 v4 `econ_material_alternatives` 与 `idx_econ_material_alt_item`，按 W1-1 规则独立事务升级，不改 legacy 基线。
- **服务**：新建 `src/services/material-substitution-service.ts`，提供候选原料 CRUD 与 `evaluate()`；候选只允许绑定 `econ_items.item_type='raw'`，`quality_json` 归一化为数值对象；评估时复用 `whatIfService.run()`，在内存中替换候选单价与品质覆盖，不写回价格账套或任务值表，并保留 What-if 降级路径的品质影响。
- **IPC/preload**：`src/main/ipc/econ.ts` 新增 `econ:listAlternatives` / `econ:upsertAlternative` / `econ:deleteAlternative` / `econ:evaluateAlternative`；写操作统一 `econ.edit` token，读与评估免 token；`src/main/preload.ts` 暴露 `window.api.econ.*` 对应方法。
- **前端**：`src/renderer/pages/page-economics-center.js` 新增操作员可用 Tab「原料替代」，支持任务与原料筛选、候选维护（admin-only）、对比当前/替代的原料成本、产品收入、能耗成本、毛利、品质变化与结论（更优/持平/更差）。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 A5 文案；`test/run-tests.js` 新增 S77，覆盖候选 CRUD 原料类型约束、品质 JSON 数值化、候选单价降低但品质惩罚后毛利符号正确。

**验证结果**：`npm run verify` 全绿：tsc 零错误；Electron 测试 **486/0/14**（S77-1~2 全过，跳过项均为 ml_server 离线在线段）；i18n:check 0 缺失/0 空；design:lint 通过（报告模式）。

**遗留**：A5 当前完成离线/本地 What-if 评估闭环；ML 在线品质预测会随 A4/S76 在线段在 ml_server 可用时一并端到端转绿。候选单价仅参与本次内存推演，不落库覆盖正式账套价格。

### 2026-07-03 · A4 What-if 利润推演（Codex）

**改动文件**：
- **服务**：`src/services/whatif-service.ts` 新增 `WhatIfService.run()` / `listAdjustableFields()`；按任务 `taskId` 做最新请求序列治理，过期响应标记 `stale`；构造六层包后只覆盖 `layer3_process_dynamic[].stages[].units[].metrics[].actual_value/current_value`，调用 `mlBridgeService.predictEphemeral()`，不落库、不覆盖任务基线预测；`process_code` 为空或 ML 调用失败时退化为 `field_economics` 系数估算并给出 warning。
- **经济核算底座**：`src/services/economic-calc-service.ts` 新增 `calcWithOverrides()` 与 `readTaskNumericValues()`，支持虚拟字段值重算原料/能耗/产品分项与毛利，不写回三张任务值表。
- **IPC/preload**：`src/main/ipc/econ.ts` 新增 `econ:whatif` / `econ:whatifFields`（只读免 token）；`src/main/preload.ts` 暴露 `window.api.econ.whatif()` / `whatifFields()`。
- **前端**：`src/renderer/pages/page-economics-center.js` 新增操作员可用 Tab「What-if」，滑杆范围优先 `industrial_limits`，再退到字段安全范围/历史 3σ/本地窗口；250ms 防抖触发本地 IPC，右侧显示质量/收率变化、能耗成本变化、利润变化、预测目标表、OOD 红条和降级提示；前端不拼 `context_json`。
- **i18n/测试**：`src/renderer/locales/en.js` 补 A4 文案；`test/run-tests.js` 新增 S76，覆盖虚拟覆盖不写库、无工艺模型系数降级、whatifFields 范围来源、ML 在线嵌套覆盖端到端（离线自动 skip）。

**验证结果**：`npm run build` 通过；`npm test` = **484/0/14**（S76-1~3 通过，S76-4 因 ml_server 离线 skip）；`npm run i18n:check` 0 缺失/0 空；`node scripts/design-lint.js` 通过（报告模式）。

**遗留**：S76-4 需在 ml_server 在线且训练依赖可用时转绿；A5 原料替代经济评估可复用 `whatIfService.run()`。

### 2026-07-03 · C2 价值优化任务类型（Opus 4.8，承接 Sonnet 项，零 schema 改动）

**背景**：`analysis_tasks.task_type` 为自由 TEXT，本项只增枚举值 + 向导 + 提示词 seed，不动任何表结构。

**改动文件**：
- **枚举**：`src/shared/enums/task.ts` `TaskType` 增 `PROFIT_MAX/ENERGY_MIN/COST_MIN`。关键联动：`audit-repository.VALID_ACTIVATION_TASK_TYPES = new Set([...Object.values(TaskType),'global'])` **随枚举自动扩展** → 策略脱敏模板可按经济类型激活（复核方案 C2 步骤 2「机制自动覆盖新类型」自动落实）。
- **迁移白名单同口径**：`src/main/db-migrations.ts` 的「幽灵激活」一次性清理 DELETE（v0→v1 基线）白名单从 5 类扩为 8 类，与 VALID_ACTIVATION_TASK_TYPES / taskTypeLabels 三处同口径（该 DELETE 仅基线期跑一次，用户后建的经济类激活不受影响，此改仅防注释口径漂移）。`audit-repository.ts` 两处「5 类」注释同步更新为「随枚举全集」。
- **前端**：`app.js` `taskTypeLabels` 增 3 短标签（筛选/列表/详情单一事实来源）；`page-task-center.js` 创建向导 `<select id="ctType">` 增 3 选项 + `_taskTypeGuide` 增 3 条目标/约束引导文案（经济定量核算归口经济效益推演中心，向导只收集意图）。
- **提示词 seed**：`src/services/seed-data.ts` 增 3 条经济领域提示词模板（profit_max/energy_min/cost_min），指示 LLM 关注收率/能耗/成本权衡方向，**红线：明确禁止喂入/编造任何价格金额**（价格属 C 级本地机密）。
- **i18n**：`en.js` 增 18 条中英键（含向导选项/引导文案/短标签）。
- **测试**：`test/run-tests.js` 新增 S74（3 例：三类任务可建且 task_type 正确落库 / 提示词按类型命中 seed / 策略激活白名单接纳经济类型且拒绝非法类型）。

**验证结果**：`npm run verify` 全绿——tsc 零错误（枚举扩展无 exhaustive switch 破坏）+ 测试 **479/0/13** + i18n:check 0 缺失 + design:lint 通过。

**遗留**：
1. C2 步骤 4「下游识别」：决策中心识别三类 → 触发 C3 经济影响展示——C3 已由并行交付落地，后续可在其中对三类经济任务做针对性展示强化（非阻塞）。
2. S74-2 需显式 `initializeSeedData()`（测试环境默认不跑 seed）；属测试自足处理，非生产路径问题。

### 2026-07-02 · A3 经济数据字典与价格账套管理（Opus 4.8，承接 Sonnet 项）

**背景**：第一阶段地基「绝对第一」项。DDL 四表（econ_items/econ_price_books/econ_prices/econ_field_links）已由 2026-07-02 Fable 5 A2 交付一并建好；econ.edit token op、preload econ.* 命名空间、ipc/econ.ts 注册均已就位。本次补齐 A3 的写 handler、preload 扩展与管理 UI。

**改动文件**：
- **IPC**：`src/main/ipc/econ.ts` 新增 12 个 handler（读免 token：listItems/listBooks/listPrices/listFieldLinks；写需 `econ.edit`：upsertItem/deleteItem/upsertBook/activateBook/deleteBook/upsertPrice/deletePrice/upsertFieldLink/deleteFieldLink）。写鉴权统一 `requireEconToken`（复用既有 capabilityManager，与 economics: 的 graph.edit 并存不合并，遵守 §5.0.2 三条禁令）。关键不变量：账套激活单事务全表置 0→目标置 1（全局互斥）；条目被 econ_prices/econ_field_links 引用时删除返回 `IN_USE`；删账套单事务级联删价格；单价 upsert 前校验账套/条目存在。
- **preload**：`src/main/preload.ts` `window.api.econ.*` 扩展 12 方法（写方法末参 `token?`）。
- **前端新页**：`src/renderer/pages/page-economics-center.js`（Vanilla JS，按 §5.0.3 六步接入）——两 Tab：「价格账套」（账套列表激活高亮 + 选中账套价格明细行内增删改）/「条目与绑定」（econ_items 目录 CRUD + econ_field_links 字段绑定 CRUD）。页面级 `ensureEconToken()`（8h 会话级缓存，仿 requestEventEditToken）；写按钮 admin-only（`isOperatorRole()` 门控）；顶栏常驻「价格为本地机密，永不外发」徽标（红线）。`index.html` 加页面骨架 + nav-item + script；`app.js` 加 pageTitles/pageSubtitles/renderCurrentPage 分发。**页壳已建，A1 核算总览 / A2 能耗成本分析 Tab 可后续续加**。
- **i18n**：`en.js` 新增 40 条中英键（i18n:check 0 缺失）。
- **测试**：`test/run-tests.js` 新增 S70（5 例，纯 DB 离线，验证激活互斥/引用阻断/级联删/upsert 幂等/JOIN 取名）。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **468/0/13**（基线 463/0/13；新增 5 全过 = S70）+ i18n:check 0 缺失 + design:lint 通过（新页零新增违例）。

**遗留**：
1. A3 建议增值项（CSV/Excel 批量导入价格、演示账套种子）未做——非阻塞，可空闲填充。
2. S70 为 DB 不变量层测试（econ IPC handler 落到同一 SQL；本仓测试无 ipcMain 直调范式，与 S71 测 service 层同源）；handler 端到端可在后续 UI 冒烟覆盖。
3. 角色可见性：page-economics-center 暂未加入 OPERATOR_VISIBLE_PAGES（当前仅 A3 admin 配置 Tab；待 A1/A2 操作员分析 Tab 落地后再开放并默认落分析 Tab）。

### 2026-07-02 · A2 + A6/A7 + B2（🔴 Fable 5 四项一次交付）

**改动文件**：
- DDL：`src/main/database.ts` SQL_MIGRATIONS 末尾追加 7 张新表（`econ_items/econ_price_books/econ_prices/econ_field_links`（A3 计价底座，供 A2 使用）+ `scaleup_projects/scaleup_levels/scaleup_runs`），全部 `CREATE TABLE IF NOT EXISTS`、零 ALTER。
- **A2**：新建 `src/services/economic-calc-service.ts`（**EconCalcResult 接口已冻结**，A1/A4/A5/C3/C4/C5/B4 消费方勿改字段；三表三正确列 UNION 取值、unit_conversions base 域单位对齐、缺账套/缺价/跨量纲全降级 warnings 不抛错、能耗行经 cp_graph_node_metrics→cp_graph_nodes 上卷 node/area）；`ipc/econ.ts` 新命名空间（calcTask/energyByArea 只读免 token）。
- **A6/A7**：`ml/server.py` `ReverseInferenceEngine.infer` 增 `objective_kind='economic'` 分支（econ_coeffs 键校验 + 经济价值目标函数 + 归一尺度使 Pareto 权重有效 + `econ_value_at_optimum` 回报；target 模式行为零改动，`expected_gain` 对负 loss clamp）；新建 `src/services/econ-optimizer-service.ts`（buildEconomicPayload 三口径：profit 全系数 maximize / energy 能耗绑定系数 minimize / cost 负系数 minimize；前置已训模型门 + P1-01 空工艺阻断）；`econ:optimizeSubmit` IPC；`page-ml-monitor.js` 反算 Tab 增「③ 经济目标寻优」（复用 #24 异步轮询，单/Pareto 结果卡显示预期经济价值 + 边界声明）。
- **B2**：新建 `src/services/scaleup-service.ts`（runScaleup：from 级最近任务六层包 + 工况点**嵌套 layer3 覆盖**（§0-E.2）+ predictEphemeral + TS 侧 `ci_width=base×(1+k·ln(ratio))` 放大 + OOD/外推双判定 + 公式回退明确拒绝 + predict_json 强制含 CI 落库；设置键 `scaleup_ci_k`=0.5 / `scaleup_extrapolation_ratio`=10）；`ipc/scaleup.ts`（run ✔ scaleup.edit / listRuns 免）；`ui-components.js` 新增公共组件 `renderCIBadge/renderOODBanner`（A4/B2/B3 统一口径，红线二）。
- 基建：`ipc-capabilities.ts` 增 `econ.edit`/`scaleup.edit`（8h 会话级 reusable）；`preload.ts` 增 `window.api.econ.*`/`window.api.scaleup.*`；`ipc/index.ts` 注册；`en.js` 19 条新 key。
- 测试：`test/run-tests.js` 末尾追加 S71（A2 离线 5 例）/ S78（A6/A7：1 例离线 payload 组装 + 2 例 ML 在线）/ S81（B2：4 例 ML 在线）。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **463/0/13**（基线 457/0/7；新增 6 过 = S71×5 + S78-1，新增 6 skip 均为 ml_server 离线自动跳过）+ i18n:check 0 缺失 + design:lint 通过；`py_compile server.py` 通过。

**遗留**：
1. S78-2/3、S81-1~4 原为 ML 在线段；2026-07-04 已在本机 ML 在线环境补跑转绿，并修正 A6 method=minimize 经济目标误走局部优化导致的 S78-2 收敛错误。仍建议保留业务手测清单：ECON_COEFFS_EMPTY 结构化错误 / target 模式零回归 / 真实 UI 嵌套覆盖生效。
2. A2 分项 UI（page-economics-center Tab「能耗成本」）随 A3/A1 页面落地；B2 推演 Tab UI 随 B1 建 page-scaleup-center 后加薄层——两者均为消费既有 IPC + 公共组件的 Sonnet 级工作。
3. A6 红线"寻优解须过规则引擎/物理验证二次校验才提示可执行"目前以 UI 常驻声明落实；待 C3/决策链路接入后改为程序化校验闸。

### 2026-07-02 · A1 经济效益核算总览（毛利）（Codex）

**改动文件**：
- **DDL**：`src/main/db-migrations.ts` 在 `VERSIONED_MIGRATIONS` 新增 v2 `econ_calc_snapshots` 与 `idx_econ_snap_task`，遵守 W1-1 迁移规则，不再追加 legacy 基线。
- **服务**：`src/services/economic-calc-service.ts` 新增 `snapshot()` / `listSnapshots()`；复用 A2 冻结的 `calcForTask()` 结果，`breakdown_json` 做 SHA256 留痕，不改 `EconCalcResult` 字段契约。
- **IPC/preload**：`src/main/ipc/econ.ts` + `src/main/preload.ts` 新增 `econ:snapshot`（写需 `econ.edit`）/ `econ:listSnapshots`（只读免 token）。
- **前端**：`src/renderer/pages/page-economics-center.js` 默认落「核算总览」，新增「能耗成本」分析 Tab；操作员仅开放分析 Tab，管理员保留 A3 价格账套/条目绑定管理 Tab；页面常驻「工艺优化边际测算，不替代 ERP/财务正式利润核算」边界声明。`src/renderer/pages/page-task-center.js` 增任务行入口「经济核算」；`src/renderer/app.js` 开放操作员访问经济中心分析视图。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 A1/A2 新文案；`test/run-tests.js` 新增 S72（3 例，纯 DB/service 离线）。

**验证结果**：开工基线 `npm run build` 通过、`npx electron test/run-tests.js` = **468/0/13**；完成后 `npm run build` 通过、`npm run i18n:check` 0 缺失/0 待译、`npm run design:lint` 通过（报告模式）、`npx electron test/run-tests.js` = **471/0/13**（S72 三例全绿）。

**遗留**：
1. C1 经济字段脱敏安全链路未启动，下一项应单独领 C1。
2. 报告导出页脚声明尚未接 PDF/Word 导出；A1 页面常驻边界声明已落，报告联动随报告链路单独补。

### 2026-07-03 · C1 经济字段脱敏与本地核算（Codex）

**改动文件**：
- **字段分级**：`src/repositories/audit-repository.ts` 新增经济字段识别（`field_economics` / `econ_field_links`）、`markEconomicFieldsConfidential()` 一键标 C，并强制 `enabled=1`；服务端阻断禁用经济机密字段，防止 enabled 陷阱绕过 P0 屏蔽。
- **IPC/preload**：`src/main/ipc/audit.ts` + `src/main/preload.ts` 新增 `field:markEconomicConfidential` / `window.api.field.markEconomicConfidential()`，用于审计中心一键定级。
- **金丝雀**：`src/services/outbound-canary-service.ts` 扩种经济敏感值：`field_economics`、仅激活账套的 `econ_prices.unit_price`、最近 5 条 `econ_calc_snapshots` 分量（raw_cost/energy_cost/product_revenue/gross_margin）。
- **前端**：`src/renderer/pages/page-audit-center.js` 字段分级矩阵新增「标记经济字段」按钮、经济机密锁形徽标、经济字段禁用红色阻断提示；`src/renderer/locales/en.js` 补齐新文案。
- **测试**：`test/run-tests.js` 新增 S73 三例，覆盖经济字段定级、P0_BLOCK 脱敏、金丝雀扩种控量。

**验证结果**：开工基线 `npm run build` 通过；完成后 `npm run build` 通过、`npm run i18n:check` 0 缺失/0 待译、`npx electron test/run-tests.js` = **474/0/13**（S73 三例全绿）。

**遗留**：
1. C1 未做 Fable 5 二次人工安全评审；出包前建议按 list.md 原备注补一次安全 diff 复核。
2. 经济字段脱敏链路已收口；第一阶段剩余 C2 已在 list.md 占位，避免并行覆盖。

### 2026-07-03 · C3 AI 建议经济影响评估（Codex）

**改动文件**：
- **服务**：`src/services/economic-calc-service.ts` 新增 `marginalImpact()`，按建议目标字段/建议区间中点、任务三张值表当前值、`field_economics` 字段系数计算 `deltaProfit` / `deltaCost`；兼容 `evidence_fields_json` 中带 current/suggested 的结构化字段，缺当前值/缺建议值/缺经济系数时降级为 null 并写明 `basis`，不伪造金额。
- **IPC/preload**：`src/main/ipc/econ.ts` 新增 `econ:marginalImpact` 只读免 token；`src/main/preload.ts` 暴露 `window.api.econ.marginalImpact()`。
- **前端**：`src/renderer/pages/page-decision-center.js` 在每条建议卡新增本地经济影响行，显示「预计收益 / 成本 Δ / 风险」和常驻脚注「边际估算，非财务核算」；缺系数时显示「待标注经济系数（去 A3/H4 补）」。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 C3 文案；`test/run-tests.js` 新增 S75 两例，覆盖边际收益/成本变化/风险等级与缺系数降级。

**验证结果**：`npm run build` 通过；`npm run i18n:check` 0 缺失/0 待译；`npx electron test/run-tests.js` = **476/0/13**（S75 两例全绿）。

**遗留**：
1. C3 为本地边际估算，不替代 ERP/财务正式核算；页面已常驻脚注。
2. 当前 UI 按建议列表逐条读 `econ:marginalImpact`，后续如建议量显著增大，可补批量 IPC 优化。

### 2026-07-03 · B1 小试→中试→生产三级数据管理（Codex）

**改动文件**：
- **服务**：`src/services/scaleup-service.ts` 在既有 B2 `runScaleup()` 基础上补齐 B1 项目/三级档案能力：`createProject()` / `listProjects()` / `getProject()` / `upsertLevel()` / `deleteProject()`；三级档案固定 `lab/pilot/prod`，`scale_basis` 归一化为 JSON，绑定工艺必须存在于 `process_defs`，同项目同级别 upsert 幂等更新，项目删除同步清理 `scaleup_levels` 与 `scaleup_runs`。列表 `level_count` 改为 `COUNT(DISTINCT l.id)`，避免多条推演记录放大计数。
- **IPC/preload**：`src/main/ipc/scaleup.ts` 新增 B1 读写 handler（`scaleup:listProjects/getProject/createProject/upsertLevel/deleteProject`）；写操作统一校验 `scaleup.edit` reusable token。`src/main/preload.ts` 暴露同名 `window.api.scaleup.*` 方法。
- **前端**：新增 `src/renderer/pages/page-scaleup-center.js`，`src/renderer/index.html` / `src/renderer/app.js` 接入导航、页面容器、脚本、标题、副标题和路由。页面包含放大项目列表、lab/pilot/prod 三级卡片、工艺绑定与规模基准录入；顺带把 B2 遗留的推演记录薄 UI 接到同页（消费既有 `scaleup.run/listRuns`，结果显示 CI 与 OOD 标签，不改 B2 引擎）。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 B1/B2 页面 45 条中英 key；`test/run-tests.js` 新增 S80 三例，覆盖项目 create/list/get、三级档案 upsert 去重、删除项目级联清理 levels/runs。
- **状态源**：`docs/V4.0/list.md` B1 更新为 ✅，总进度更新为 13/20。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **494/0/14**（S80 三例全绿，ML 离线段按预期 skip）+ `i18n:check` 0 缺失/0 待译 + `design:lint` 通过（报告模式）。

**遗留**：
1. B2 在线端到端 S81 仍因本机 `ml_server` 离线跳过；B1 不新增 ML 依赖。
2. B3/B4/B5 仍按 list.md 分工待领，其中 B3/B5 标注 ⚠，领取前需匹配模型要求。

### 2026-07-03 · B4 放大经济性评估（Codex）

**改动文件**：
- **服务**：`src/services/scaleup-service.ts` 新增 `assessEcon()`。读取 B2 `scaleup_runs.predict_json` 中每个目标字段的 `mean`，作为内存覆盖传给 `economicCalcService.calcWithOverrides()`，不写回任务值；目标工艺优先取 `to_level.process_code`，缺省回退 `from_level.process_code`；同工艺启用黄金批次作为现产对照，取毛利最高者计算 `vsCurrentMargin`。
- **ROI 口径**：`investment_cny` 与 `annual_factor` 由用户输入，`annualized_margin_delta = vsCurrentMargin × annual_factor`，`roi = annualized_margin_delta / investment_cny`；缺投资或缺黄金批次时降级为 null + warning，不伪造财务结论。评估结果写回 `scaleup_runs.econ_json`，价格/成本/毛利仍仅本地留痕。
- **IPC/preload**：`src/main/ipc/scaleup.ts` 新增 `scaleup:assessEcon`，写 `econ_json` 需 `scaleup.edit` token；`src/main/preload.ts` 暴露 `window.api.scaleup.assessEcon()`。
- **前端**：`src/renderer/pages/page-scaleup-center.js` 新增「经济性」Tab，支持选择推演记录、价格账套、改造投资和年化系数，展示放大级毛利、产品收入、原料/能耗成本、现产对照毛利、差额、ROI、回收期提示和降级 warning；页面常驻“边际估算，不替代财务核算；价格、成本和毛利仅本地留存”声明。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 B4 页面文案；`test/run-tests.js` 新增 S83 两例，覆盖预测量覆盖产品/能耗、现产差额/ROI、`econ_json` 写回，以及无黄金批次时的降级。
- **状态源**：`docs/V4.0/list.md` B4 更新为 ✅，总进度更新为 14/20。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **496/0/14**（S83 两例全绿，ML 离线段按预期 skip）+ `i18n:check` 0 缺失/0 待译 + `design:lint` 通过（报告模式）。

**遗留**：
1. B4 当前以已落库 B2 推演记录为输入，不新增 ML 在线依赖；S81 在线段仍需 ML 服务在线后单独跑。
2. 投资回收期按用户输入年化系数估算，尚未接入企业财务口径；页面与结果均保留边界声明。

### 2026-07-03 · A8 碳排与绿色工厂核算（Codex）

**改动文件**：
- **DDL**：`src/main/db-migrations.ts` 在 `VERSIONED_MIGRATIONS` 新增 v5 `econ_carbon_factors` 与 `idx_econ_carbon_factors_updated`，按 W1-1 迁移规则独立版本化，不追加 legacy 基线。
- **服务**：新增 `src/services/carbon-accounting-service.ts`，提供 `listFactors()` / `upsertFactor()` / `deleteFactor()` / `carbonForTask()` / `savingsOf()`。任务碳排复用 `economicCalcService.calcForTask()` 的能耗分项，按 `energy_type` 或能耗条目名匹配因子，必要时经 `unit_conversions` 做单位折算；缺因子或不可换算时给 warning，不伪造碳排。
- **IPC/preload**：`src/main/ipc/econ.ts` 新增 `econ:listCarbonFactors` / `econ:upsertCarbonFactor` / `econ:deleteCarbonFactor` / `econ:carbonTask`；因子写操作统一校验 `econ.edit` token，任务碳排为只读本地核算。`src/main/preload.ts` 暴露对应 `window.api.econ.*` 方法。
- **前端**：`src/renderer/pages/page-economics-center.js` 新增「碳排核算」Tab，展示总碳排、折合吨碳排、能耗分项碳排、占比条和 warning；管理员可在同页维护碳排因子，所有展示字段经转义，数值输入显式 `parseFloat`。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 A8 页面文案；`test/run-tests.js` 新增 S79 两例，覆盖能耗量 × 因子折算、缺因子 warning、因子更新后按需重算，以及不写回任务能耗值。
- **状态源**：`docs/V4.0/list.md` A8 更新为 ✅，总进度更新为 15/20。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **498/0/14**（S79 两例全绿，ML 离线段按预期 skip）+ `i18n:check` 0 缺失/0 待译 + `design:lint` 通过（报告模式）。

**遗留**：
1. A8 当前为本地因子核算与任务级分项展示，不替代企业正式碳盘查或第三方认证口径。
2. 碳价/碳成本暂未接入正式账套，`carbonCost` 保持 null；后续如接入碳价，应继续按经济敏感数据处理并保持本地留痕。

### 2026-07-03 · D1 操作员虚拟推演培训（Codex）

**改动文件**：
- **DDL**：`src/main/db-migrations.ts` 在 `VERSIONED_MIGRATIONS` 新增 v6 `training_sessions` 与 `idx_training_sessions_created`，按 H6 真实机制走正常数据库迁移；运行期由沙箱 userData 重定向决定落沙箱库，不做进程内热切换。
- **服务**：新增 `src/services/training-service.ts`，提供 `startSession()` / `applyAction()` / `finishSession()` / `listSessions()`。会话从任务或案例关联任务载入初始工况，参数演练复用 A4 `whatIfService.run()`，动作序列写入 `actions_json`，完成时按默认权重安全 0.4 / 质量 0.3 / 经济 0.2 / 能耗 0.1 生成 `score_json` 与 `report_json`；权重可由 `app_settings.training_score_weights` 覆盖。
- **IPC/preload**：新增 `src/main/ipc/training.ts` 并在 `src/main/ipc/index.ts` 注册 `training:start` / `training:action` / `training:finish` / `training:listSessions`。所有入口前置 `isSandboxActive()`，非沙箱直接返回 `SANDBOX_ONLY`；`src/main/preload.ts` 暴露 `window.api.training.*`。
- **前端**：新增 `src/renderer/pages/page-training-center.js`，`src/renderer/app.js` / `src/renderer/index.html` 接入导航、页面容器、标题、副标题与脚本。非沙箱显示进入训练沙箱设置入口；沙箱内支持选择演练任务、学员标识、参数滑杆、后果刷新、完成评分、最近演练回看。`src/renderer/pages/page-case-review.js` 在沙箱模式下为案例行和黄金批次经济行增加「进入沙盘」入口。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 D1 文案，并顺手补齐当前工作区 B3 风险评估页面的缺失英文 key，保证 i18n:check 0 缺失；`test/run-tests.js` 新增 S87 四例，覆盖 `training_sessions` 表、startSession、applyAction→finishSession、非沙箱门禁 `SANDBOX_ONLY`。
- **状态源**：`docs/V4.0/list.md` D1 更新为 ✅，总进度更新为 16/20；B3 仍保持 🔄，未计入本项完成。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 **502/0/14**（S87 四例全绿，ML 离线段按预期 skip）+ `i18n:check` 0 缺失/0 待译 + `design:lint` 通过（报告模式）。

**遗留**：
1. D1 当前报告为本地沙箱训练复盘报告，未接正式 PDF/Word 报告导出；如后续接入 report 服务，仍应保持沙箱内落库与非生产写回。
2. 页面中的后果推演依赖 A4 What-if；若任务没有可调工艺字段，会显示暂无可调整参数，不伪造演练数据。

### 2026-07-03 · C5 设备健康经济损失诊断（Codex）

**改动文件**：
- **服务**：新增 `src/services/equipment-loss-service.ts`，提供 `estimateForNode(taskId,nodeId)` / `estimateForTask(taskId)`。服务复用 `equipment-health.ts` 的运行天数派生，按节点绑定测点读取当前任务工艺值；基线优先取 setpoint / average / T-1 / safe_range 中点，退化偏移经 `field_economics` 边际系数或激活账套能耗价格折算为每日损失。缺节点、缺测点、缺基线、缺系数时返回 `dailyLossCny:null` 和 basis，不臆测金额；`confidence` 在无 ML 可信度来源时保持 null。
- **IPC/preload**：`src/main/ipc/econ.ts` 新增只读免 token 的 `econ:equipmentLoss(taskId)` / `econ:equipmentLossNode(taskId,nodeId)`；`src/main/preload.ts` 暴露 `window.api.econ.equipmentLoss()` / `equipmentLossNode()`。
- **前端**：`src/renderer/pages/page-process-graph.js` 在节点属性面板新增「健康经济损失」卡，按最近任务/同工艺任务估算单节点损失并支持任务下拉切换；`src/renderer/pages/page-ml-monitor.js` 在服务状态页新增设备健康经济损失汇总卡，按任务展示 Top 损失与数据不足项；`src/renderer/pages/page-case-review.js` 在案例详情按关联任务附设备损失 Top 列表。
- **i18n/测试**：`src/renderer/locales/en.js` 补齐 C5 页面文案；`test/run-tests.js` 新增 S86 两例，覆盖能耗高于基线时每日损失折算、缺基线节点 null 降级不崩。
- **状态源**：`docs/V4.0/list.md` C5 更新为 ✅，总进度更新为 19/20，仅 D2 待领。

**验证结果**：`npm run build` 通过；`npm test` = **508/0/14**（S86 两例全绿，ML 离线段按预期 skip）；`npm run i18n:check` 0 缺失/0 待译。最终完工门以本轮 `npm run verify` 为准。

**遗留**：
1. C5 当前为设备退化代理量的本地估算，只用于诊断排序和复盘辅助，不替代维修诊断、能效标定或财务正式损失核算。
2. 置信度字段按规格预留；当前未读取 ML 可信度来源，保持 null，避免伪造模型置信度。

### 2026-07-04 · 收尾补项与 ML 在线门禁复核（Codex）

**改动文件**：
- **P5-4/G4**：`src/main/ipc/ml.ts` 新增试验表 CSV 生成与 `ml:exportExperimentPlanCsv`，按字段 `safe_range` 支持 2~4 个参数、显式水平或 3 水平默认；组合数不超 `maxRows` 时输出全因子，超限时输出行数受限 LHS。`src/main/preload.ts` 暴露 `window.api.ml.exportExperimentPlanCsv()`；`src/renderer/pages/page-ml-monitor.js` 在主动采样建议结果处增加「导出试验表 CSV」入口。
- **G5**：`src/main/ipc/ml.ts` 新增 `ml:handleDiscoveredFormula`，支持候选式 `baseline` / `knowledge` / `discard` 三操作：采纳写 `app_settings.ml_discovered_formula_registry` 并返回 `needs_retrain=true`，存入知识库写 `local_knowledge_docs`，丢弃写注册表状态；前端候选公式卡新增三个处置按钮。
- **A6/A7 修复**：`ml/engines/reverse.py` 修正 `objective_kind='economic'` 且 `method=minimize|maximize` 时的路由，统一进入 differential evolution，由 `econ_sense` 表达经济方向，避免 S78-2 停在中位数而未把正收益特征推向上界。
- **稳定性**：`src/services/ml-bridge-service.ts` 对本地 ML HTTP 的 `ERR_EMPTY_RESPONSE` / `ECONNRESET` / `ECONNREFUSED` / `socket hang up` 增加短重试，只重试连接级瞬断，不重试 HTTP 非 200 或业务错误；`test/run-tests.js` 修复 Electron 测试汇总后进程不退出，并新增 S99 覆盖 CSV 生成器、边界校验和新入口暴露。
- **i18n/文档**：`src/renderer/locales/en.js` 补齐本次新增 UI 文案；`docs/V3.0/待测试追踪表.md`、`docs/V4.0/list.md` 更新 S78/S81 在线段与 G4/G5 补项状态。

**验证结果**：`npm run build` 通过；ML 服务在线后 `npm test` = **574/0/1**；`npm run verify` 全绿（tsc 零错误 + 测试 **574/0/1** + i18n:check 0 缺失/0 空值 + design:lint 报告模式通过）；`npm run test:ui` 全绿（中英文 18 页遍历 + ML 监控动作，失败 0 / 警告 0）。

**遗留**：
1. G4/G5 的入口与主进程写链路已补，自动化覆盖到 helper/handler 暴露与 UI 冒烟；真实样本≥100 的机理发现点击链路、原生保存对话框确认路径仍可在业务验收时手点。
2. design:lint 仍会报告既有历史告警，但当前脚本为报告模式且完工门已通过；本轮未扩大处理历史视觉/XSS 启发式债务。

### 2026-07-04 · 三经济任务类型补默认脱敏策略模板激活映射（Fable/Opus）

**背景**：核查发现 V4.0 C2 三个价值优化任务类型（profit_max/energy_min/cost_min）虽有一对一提示词模板（seed-data.ts:263 起 8 套齐全），但脱敏策略模板侧无专属默认激活映射，运行时仅走 global 兜底。

**改动文件**：
- `src/services/seed-data.ts` · `initializeDefaultTemplateActivations()` 重构：①经典 5 类 + global 仍仅在激活表全空时播默认；②新增经济 3 类 → 工艺优化模板（process_adjustment）的一次性补种，用 `app_settings.seed_econ_strategy_activation_done` 标记幂等，老库升级也能拿到默认绑定，仅填空槽不覆盖用户改绑；③模板码解析改候选链（general_standard/tpl_general_desens 等两套种子码任一存在都能绑），修此前只认语义码在全新库上 tpl_* 码环境失配的隐患。

**验证结果**：`npm run verify` 全绿——tsc 零错误 + 测试 560/0/16（ML 离线本轮 skip）+ i18n:check 0 缺失 + design:lint 报告模式通过。

**遗留**：经济类敏感数据（价格/成本/毛利，C 级）本不进外发包，工艺优化模板兜底语义成立；如后续要更精细可再拆经济专属策略模板。
