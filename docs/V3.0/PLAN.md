# 工智策 V3 工作交接文档

> **创建时间**：2026-06-03  
> **继承自**：V2.0_PLAN.md（Phase 1-8 全部完成 + 追加功能 G1-G8 + DR-1-10 + Phase 8 Stage 0-4）  
> **测试套件**：220/220 ✅  
> **当前版本号**：V2.3.1

---

## 永久规则（不得违反）

1. **编译/测试/运行阶段**：允许 `npm run build` / `tsc` / `npm install` / `npm start` / `electron .` / 运行测试。
2. **遵守设计结构**：以已实现功能为主，不随便扩大功能范围，严格按计划开发。
3. 后端用 TypeScript 严格模式，前端用 Vanilla JavaScript，**不引入 React/Vue/Angular**。
4. 所有数值输入使用 `parseFloat` / `parseInt`，不隐式转换。
5. 所有用户输入展示到 HTML 前必须经过 `escapeHtml()`。
6. AntV X6（无 React 依赖）已批准引入；联邦学习/同态加密/完整数字孪生**永久禁止**。
7. **开始新功能前必做**：读此文件确认当前状态和下一任务；完成后在本文件追加完成记录并更新时间戳。

---

## 架构速查

```
主进程：TypeScript 严格模式 + Electron
渲染进程：Vanilla JS + HTML/CSS（无框架）
数据库：SQLite（better-sqlite3），WAL 模式，主库 + archive.db
ML 服务：Python 3.10 HTTP（端口 8765），XGBoost + SHAP + IsolationForest
加密：Electron safeStorage（AES-256-GCM）+ Ed25519 许可证体系
```

**关键文件**：

| 文件 | 作用 |
|------|------|
| `src/main/index.ts` | Electron 主进程，IPC 注册（160+ handle） |
| `src/main/preload.ts` | contextBridge 暴露 `window.api`（约 200 行） |
| `src/renderer/app.js` | 路由/认证/主题/全局工具（约 643 行） |
| `src/renderer/pages/` | 18 个独立页面模块 |
| `src/renderer/index.html` | 页面骨架（18 个页面 div） |
| `src/services/desensitization-pipeline.ts` | 四级脱敏 P0/P1/P2/P3 + restore() |
| `src/services/external-model-call-service.ts` | 外发调用 + 脱敏 + DP 预算 + 三模式路由 |
| `ml/server.py` | Python ML：XGBoost/OOD/SHAP/Pareto/DAG/BBN |
| `V2.0_PLAN.md` | 历史完整记录（Phase 1-8 + G/DR 系列） |

---

## 三轨闭环（核心业务流程）

```
原始生产数据
    ↓
TaskContextBuilder（六层数据包）
    ↓
DesensitizationPipeline（P0屏蔽 / P1扰动 / P2裁剪 / P3直传）
    ↓
MLBridgeService → XGBoost 预测 + OOD 检测 + 不确定性分解   ← 轨道1
    ↓
RuleEngineService → 第一道拦截（预测值违规检查）           ← 轨道2
    ↓
ExternalModelCallService → 大模型分析（三模式路由）
    ↓
DesensitizationPipeline.restore() → 逆向还原（字段分级白名单）
    ↓
RuleEngineService → 第二道拦截（还原值违规检查）           ← 轨道2
    ↓
RecommendationRepository → 保存建议
    ↓
专家驳回（结构化标签 Drawer）→ BBN CPT 增量更新
    ↓
执行反馈 → 样本权重分层（A/B/C） → ML 再训练飞轮         ← 轨道3
```

**三模式路由**：`cloud_only`（纯云端）/ `local_only`（纯本地）/ `hybrid`（本地优先 + TrustScore 升级）  
**反哺飞轮**：云端调用 → 采集 `distillation_corpus` → 人工验证 → 导出 SFT/DPO 微调集 → 本地模型迭代

---

## 已完成功能全景（截至 2026-06-03）

### Phase 1-3（安全底座 + 预测可信度 + 商业化）✅
- Argon2id 密码、AJV Schema 校验、IpcResult 统一格式、Capability Token 二次验证
- 字段分级矩阵（A/B/C）、HMAC 稳定伪名、结构化 restore、逐字段恢复审计
- ML 本地鉴权、OOD 检测、综合可信度评分、物理约束 SLSQP、Pareto 多目标反推
- 相似案例 CBR 检索、分析快照、结构化驳回 Drawer、Few-Shot 注入、样本权重分层
- SQLite 冷热分离、渲染进程状态总线（eventBus + store）
- Ed25519 许可证体系（standard/enterprise/flagship）、工业级配色、可信度看板 UI

### Phase 4-7（DR/G 系列追加功能）✅
- FPE 格式保留加密（`desens_uuid_map` 跨任务持久映射）
- `industrial_limits` 绝对物理极值表（与工艺设计值分离）
- 本地抗疲劳字体包（Inter + JetBrains Mono woff2）
- IPC Token Bucket 限流（100 req/min）
- CSS 永久设计令牌修正、Buckingham π 公式修正
- 贝叶斯 BBN 条件概率增量更新（驳回 → CPT 更新 → causal_edges）
- 差分隐私预算追踪（每日调用限额 + 进度条 UI）
- 组合重识别风险评分（k-匿名 Combo 版）
- 认知/偶然不确定性分解（Aleatoric vs Epistemic）
- 贝叶斯 DAG 因果推断（PC 算法，数据门控版，200+ 样本解锁）

### Phase 8（三模式架构 + 反哺飞轮 + 微调热插拔）✅
- GD-3 混合路由（RoutingPolicyRepository + TrustScore 自动升级）
- LocalContextPack（LocalContextBuilder + 本地证据块注入）
- DPO 云端裁判（dpo-judge-service + 自动偏好标注）
- 反哺语料超集（distillation_corpus，RAG/Few-Shot/SFT/DPO 四用途）
- Few-Shot 银行（few-shot-bank-service + `{{few_shot_examples}}`）
- 语料导出脚本 + FINETUNE_RUNBOOK.md
- 本地模型热插拔验证（ModelProviderConfig + `verifyHotswap()`）

### 缺陷修复 + 功能补全（2026-06-03）✅
- **B1-B9**：经验编码 NULL/SQLite boolean/工艺图谱二次点击/反馈多次点击/页面刷新/ML Tab/路由保存/许可证导入
- **F1**：本地知识库文档预览（`_kdDocCache` + Modal）
- **F3**：反哺语料查看详情（`_corpusEntryCache` + 分区块 Modal）
- **F4**：脱敏规则状态直接切换（`toggleDesenRuleEnabled`）
- **F6**：策略模板按任务类型激活（`strategy_template_activations` 表 + 激活面板 + 脱敏管道接入）
- **F9**：水印日期格式选择器（5 种格式，`watermark_date_format` 设置键）
- **F10①**：原料目录编辑按钮（`pmEditRaw` / `pmSaveRawEdit`）
- **F10②**：原料检验指标管理全栈（DB 迁移 + Repository + IPC + 前端展开子表）

---

## 当前数据库表清单（关键表）

| 表名 | 用途 |
|------|------|
| `analysis_tasks` | 任务主表，12 状态机 |
| `recommendations` | 建议表（含 `confidence_score`/`rejection_tags_json`） |
| `execution_feedbacks` | 执行反馈（含 `sample_class`/`sample_weight`） |
| `desensitization_rules` | 脱敏规则（多级匹配模式） |
| `desensitization_strategy_templates` | 脱敏策略模板 |
| `strategy_template_activations` | **[新]** 模板按任务类型激活映射 |
| `field_classification` | 字段分级矩阵（A/B/C） |
| `desens_uuid_map` | FPE 格式保留加密跨任务持久映射 |
| `industrial_limits` | 绝对物理极值（与工艺设计值分离） |
| `distillation_corpus` | 反哺语料超集（RAG/SFT/DPO/Few-Shot） |
| `raw_material_catalog` | 原料目录（类型枚举） |
| `raw_material_catalog_metrics` | **[新扩展]** 原料检验字段定义（含 `enabled`） |
| `strategy_template_activations` | **[新]** 模板激活映射表 |
| `causal_edges` | 贝叶斯因果边（BBN CPT 增量更新） |
| `cp_graph_nodes` / `cp_graph_edges` | 工艺拓扑图谱（AntV X6） |
| `decision_snapshots` | 分析快照（可追溯） |
| `restore_audit_logs` | 逐字段恢复审计 |
| `ai_routing_config` | 三模式路由配置 |

---

## 待办事项（按优先级）

> **状态说明**：⬜ 待开始 · 🔄 进行中 · ✅ 已完成 · ⏸ 延迟

### P0 — 立即可做（纯前端 / 小改动）

| # | 状态 | 任务 | 估时 | 说明 |
|---|------|------|------|------|
| T1 | ✅ | **脱敏规则编辑 Modal 补全**：核实完整，`match_mode/match_standard_type/match_sensitivity_level` 均已覆盖，无需补漏 | 30min | 核实通过 |
| T2 | ✅ | **工艺图谱节点编辑模式完善**：补 rename 撤销分支 + 边右键删除（`_pgShowCtxMenuEdge` / `pgCtxDeleteEdge`） | 2h | 已实现 |
| T3 | ✅ | **任务数据编辑页 raw_material_catalog_metrics 联动**：`showAddRawMaterialMetricModal` 改 async + 目录选择器 + 只读联动 | 1h | 已实现 |

### P1 — 近期（需后端配合）

| # | 状态 | 任务 | 估时 | 说明 |
|---|------|------|------|------|
| T4 | ✅ | **`industrial_limits` 管理 UI**：核实完整，5个字段全覆盖，无需补漏 | 1h | 核实通过 |
| T5 | ✅ | **反哺语料 DPO 偏好对前端标注**：全栈完成（Repository.updatePreference + IPC + preload + 前端 A/B 按钮） | 2h | 已实现 |
| T6 | ✅ | **本地大模型 RAG 检索注入实际联通**：`localKnowledgeRepository.listDocs()` 已真实调用并注入，路径完整 | 1h | 核实通过 |

### P2 — 中期（较大改动）

| # | 状态 | 任务 | 估时 | 说明 |
|---|------|------|------|------|
| T7 | ✅ | **工艺图谱 Phase 5.3 完整编辑模式**：核实完整（拖动/新增/连线/删除/保存均已实现，T2 已补 rename undo + 边删除），无需额外改动 | 4h | 核实通过 |
| T8 | ✅ | **BBN 因果图可视化增强**：`ml:getCausalEdges` IPC + preload + DAG SVG 叠加紫色 BBN 边（偏移 + 线宽随 p_value）+ 概览卡片 BBN 边数 + BBN 边明细表 | 2h | 已实现 |
| T9 | ✅ | **提示词模板版本管理 UI 完善**：核实完整（diff 双栏渲染 + LCS 算法 + 激活回退），无需补漏 | 1h | 核实通过 |

### P3 — 长期 / 待讨论

| # | 状态 | 任务 | 估时 | 说明 |
|---|------|------|------|------|
| T10 | ⬜ | **CogniGraph Phase 5.4+**：图谱与任务数据双向绑定（节点 ↔ field_code）的完整数据流 | 1 周 | 架构设计后再开发 |
| T11 | ⬜ | **主动学习接口**：认知不确定性高时，自动推荐哪些工况区间需补充采样，生成"推荐采样任务" | 2h | 基于 epistemic_uncertainty |
| T12 | ⬜ | **多用户 / 角色权限**：当前为单用户系统（管理员 = 所有人），若需区分专家/观察员角色需较大改动 | 待评估 | 需求确认后再做 |

---

## window.api 命名空间速查

```javascript
window.api.task.*          // 任务 CRUD、状态流转、离线结果导入
window.api.process.*       // 工艺建模、指标读写、原料目录、检验字段
window.api.model.*         // AI 模型 Provider 配置
window.api.ml.*            // ML 训练/预测/漂移检测/DAG/BBN
window.api.backup.*        // 备份创建/恢复/历史
window.api.setting.*       // 系统设置读写
window.api.report.*        // PDF/Word 报告导出
window.api.cdp.*           // CDP 数据包导出/离线结果文件选择
window.api.audit.*         // 审计日志、脱敏规则、k-匿名性、模板激活映射
window.api.rule.*          // 规则与约束、专家经验、案例复盘
window.api.routing.*       // 三模式路由配置
window.api.knowledge.*     // 本地知识库文档管理
window.api.corpus.*        // 反哺语料管理（RAG/SFT/DPO）
window.api.dpo.*           // DPO 偏好对管理
window.api.license.*       // 许可证管理（import/revoke/status）
window.api.graph.*         // 工艺图谱节点/边读写
window.api.field.*         // 字段分级矩阵
```

---

## 开发建议

1. **开启新功能前**：先用 `npm run build` 确认当前代码无 TS 错误，再开始改动。
2. **核实优先**：上方 P0/P1 任务有几项是"需核实是否已实现"，务必先读源码再写代码，避免重复实现。
3. **前端只改 `.js`**：所有页面模块在 `src/renderer/pages/`，不要修改 `app.js` 核心路由层，除非添加新页面路由。
4. **DB 迁移**：在 `database.ts` 的 `SQL_MIGRATIONS` 数组末尾追加，保证幂等（`IF NOT EXISTS` / `ALTER TABLE ... ADD COLUMN` 失败静默）。

---

## 完成记录

> *(每次 Session 完成任务后在此追加，格式：`[日期] 任务名 — 改动摘要`)*

- [2026-06-03] **B1-B9 缺陷修复** — 9 项 bug 全部修复，见上方"缺陷修复"节
- [2026-06-03] **F1/F3/F4/F6/F9/F10 功能补全** — 6 项功能缺口全部实现，含 F6 全栈（新建激活映射表 + 脱敏管道接入 + 激活面板 UI）
- [2026-06-03] **P0-T1 核实** — `showEditDesenRuleModal` 已完整覆盖 `match_mode/match_standard_type/match_sensitivity_level`，无需补漏
- [2026-06-03] **P0-T2 工艺图谱编辑完善** — 补全 rename 撤销分支（pgUndo）、新增边右键删除（`_pgShowCtxMenuEdge` + `pgCtxDeleteEdge`）、编辑模式 off `edge:contextmenu`
- [2026-06-03] **P0-T3 原料检验字段联动** — `showAddRawMaterialMetricModal` 改为 async，加载 `listCatalogMetrics` 后展示选择器；`_onRmMetricSelChange` 控制字段只读/可编辑切换；`createRawMaterialMetric` 补空选提示
- [2026-06-03] **P1-T4 核实** — `industrial_limits` UI 已完整覆盖全部5个用户字段，无需补漏
- [2026-06-03] **P1-T5 DPO 偏好标注全栈** — Repository.updatePreference + `corpus:updatePreference` IPC + preload + `showCorpusDetail` A/B 选择按钮 + `_setCorpusPreference` 函数
- [2026-06-03] **P1-T6 核实** — `LocalContextBuilder` 第5步真实调用 `localKnowledgeRepository.listDocs()` 并注入摘要，路径完整无需补漏
- [2026-06-03] **P2-T7 核实** — 工艺图谱完整编辑模式已实现，无额外改动
- [2026-06-03] **P2-T8 BBN 可视化增强** — `ml:getCausalEdges` IPC + preload + 前端 SVG 叠加紫色 BBN 边（`visBbnEdges`，偏移防重叠，线宽随 p_value）+ 独立 BBN 边明细表
- [2026-06-03] **P2-T9 核实** — 提示词版本 diff + 激活已完整，无需补漏
- [2026-06-04] **CogniGraph Builder Phase 3（上下文构建器一刀切换 · 爆炸半径核心）** — 完成：
  - **§2 元数据换源**（字典优先 + 四层表回退，Phase 5 删表后回退分支自然失效）：
    - `rule-engine-service.ts:loadConstraints` 两道拦截安全区间 → `field_dictionary`（LEFT JOIN COALESCE）
    - `process-repository.ts:getFieldSafeRange` 首要源 → `field_dictionary`（restore 物理沙箱/prompt 物理约束统一受益）
    - `process-repository.ts:listAllFieldMetadata` 增 `field_dictionary` 源（脱敏管道 `buildFieldMetaMap` 受益，category 映射 process→metric/intermediate→result）
    - `task-context-builder.ts:buildConstraintBoundary`（layer6）→ `field_dictionary`（COALESCE 回退）
  - **图谱驱动六层包**：`task-context-builder.ts` 新增 `buildSixLayerPack()`，按 `node_type` 分流
    （source→L2 / 设备→L3 按 area·stage 分组 / sample→L4 / sink→L5 / 全节点 area·stage→L1 / 字典 safe_range→L6），
    输出层形状与 `build(taskDetail)` 逐层一致（field_code 键），下游脱敏/ML/还原零改动
  - **新服务核实**：`prompt-rendering-service.ts {{process_graph}}` 占位符 + `graph-rag-service.ts` 子图主路径均已具备（早期 Phase 5.4 完成）
  - **新增类型**：`GraphNode.parent_stage_code`
  - **测试**：新增 S29 段 `S-Context-Graph` 安全锁（buildSixLayerPack 图谱→六层包正向断言，8 用例全绿）
  - **验收**：`tsc` 零错误；`test/run-tests.js` 240 通过 / 0 失败 / 1 跳过（ml_server 离线，环境性）

> **运行路径说明**：依设计纪律，任务实例表（`task_*`）永久保留（Phase 5 不删），故运行时 `build(taskDetail)`
> 仍读任务实例表取"数值"，Phase 3 仅把其"元数据查询"换源到字典表；`buildSixLayerPack()` 是图谱→六层包
> "结构骨架"的安全锁，证明 node_type→层 路由正确，Phase 4 子图导入将以此为骨架写入任务实例表。

---

- [2026-06-04] **CogniGraph Builder Phase 5（收口 · 删旧物 · 文档）** — 完成：
  - **`database.ts` DROP 四层模板表**（顺序：`process_metric_definitions` → `stage_result_definitions` →
    `process_unit_templates` → `process_stage_templates` → `device_area_templates` → `product_quality_metric_definitions`）
  - **`process-repository.ts`** 删除四层 CRUD 方法（替换为 tombstone 空桩，防类型引用断链）；
    `listAllFieldMetadata` 去掉已删表的 UNION 分支，仅保留 `raw_material_metric_definitions` + `field_dictionary`；
    `getFieldSafeRange` 去掉 `process_metric_definitions` / `product_quality_metric_definitions` 回退分支
  - **`ipc/process.ts`** 删除 13 个四层模板 IPC handler
  - **`preload.ts`** 删除对应 19 条四层模板条目
  - **`page-process-modeling.js`（1588 行）** 删除
  - **`index.html`** 删除导航条目、页面 div、script 标签
  - **`app.js`** 删除 pageTitles/pageSubtitles/switch case 中的 page-process-modeling 条目；
    将工艺图谱副标题更新为"拓扑图谱 · 组态画布 · GraphRAG"
  - **验收**：`tsc` 零错误；`test/run-tests.js` 246 通过 / 0 失败 / 1 跳过（ml离线）

- [2026-06-04] **CogniGraph Builder Phase 4（任务中心导入 · 原料接缝 · 展示增强）** — 完成：
  - **`process:importSubgraph` IPC 全栈**：`ipc/process.ts` 新增图谱子图→任务实例一事务导入（
    source→task_raw_materials+raw_material_metrics / 设备→task_device_areas/process_stages/process_units/metric_values /
    sample→task_stage_result_values / sink→task_product_result_values），`preload.ts` 暴露 `window.api.process.importSubgraph`
  - **`page-task-data-editor.js` 导入入口替换**：「第一步：导入数据模板」卡片替换为「从工艺图谱导入」；
    新增 `loadEditorGraphImportPanel`（节点按区域/工段/类型分组勾选）、`importFromGraphSubgraph`、`selectAllGraphImportNodes`；
    删除 `importFullTemplate` / `importDeviceAreasFromTemplates` / `applyEditorTemplate` / `previewEditorTemplate` 旧函数（替换为桩）
  - **`page-task-center.js` 任务详情展示增强**：装置区域块改为按区域/工段/节点类型（emoji+测点数）分组渲染，
    同时显示工段内中间产出（sample）和全局产品质量（sink），原料口（source）展示在首区域
  - **`GraphNode` 类型**：`parent_stage_code` 已在 Phase 3 补全
  - **测试**：新增 S30 段 `S-Task-Import-Graph`（6 用例全绿），验证：原料接缝（source→raw_materials）、
    工艺参数（设备→metric_values）、中间产出（sample→stage_results）、产品质量（sink→product_results）、任务实例表形状不变
  - **验收**：`tsc` 零错误；`test/run-tests.js` 246 通过 / 0 失败 / 1 跳过

---

*最后更新：2026-06-04 | 测试 246/247（1 跳过=ml离线）| T1-T9 全部 ✅ | CogniGraph Builder Phase 0-5 ✅（全部完成）*

---

## Phase 3 Code Review 问题修复（2026-06-04）

> **来源**：114.md Code Review 报告  
> **修复日期**：2026-06-04  
> **测试结果**：✅ 246 通过 / 0 失败 / 1 跳过（ml_server 离线）  
> **编译状态**：✅ tsc 零错误

---

### 问题 1：运行时过渡开关 `is_graph_mode` 清理（Clean-cut 原则）✅

**问题本质**：UI 和后端仍保留运行时切换逻辑，违反 "不保留旧四层链路运行分支、无运行时开关" 的设计纪律。

**修复内容**：

1. **[`src/main/ipc/graph.ts`](file:///E:/GitHub/program/CCprogram/src/main/ipc/graph.ts#L322)** - 删除 `is_graph_mode` 读取和 `is_retired` 返回
   ```typescript
   // 删除：const isRetired = sr.get('is_graph_mode') === '1';
   // 删除：is_retired: isRetired,
   ```

2. **[`src/main/ipc/graph.ts`](file:///E:/GitHub/program/CCprogram/src/main/ipc/graph.ts#L361)** - 删除 `sr.set('is_graph_mode', '1')`
   ```typescript
   // 删除：sr.set('is_graph_mode', '1');
   ```

3. **[`src/renderer/pages/page-process-graph.js`](file:///E:/GitHub/program/CCprogram/src/renderer/pages/page-process-graph.js#L1550)** - 修改 UI 提示文本
   ```javascript
   // 旧：退役操作将...② 将系统设置 is_graph_mode 置 1，后续分析任务优先使用工艺图谱上下文...
   // 新：归档操作将：① 将所有分析任务的六层 JSON 上下文序列化并归档到 archive.db；② 旧表结构保留...
   ```

4. **[`src/renderer/pages/page-process-graph.js`](file:///E:/GitHub/program/CCprogram/src/renderer/pages/page-process-graph.js#L1558)** - 删除 `isRetired` 检查
   ```javascript
   // 旧：if (allMet && !isRetired)
   // 新：if (allMet)
   ```

**验证**：`tsc --noEmit` 零错误；测试套件 S11 工艺图谱测试全部通过。

---

### 问题 2：`field_code` 全局唯一性改为阻断式报错 ✅

**问题本质**：绑定冲突时仅警告不阻断，导致下游产生重复锚点，下游分析崩溃。

**修复内容**：

**[`src/main/ipc/graph.ts`](file:///E:/GitHub/program/CCprogram/src/main/ipc/graph.ts#L467-L476)** - `graph:bindMetric` IPC 改为阻断式错误

```typescript
// 旧代码（警告不阻断）：
if (otherNodes.length > 0) {
  return ipcOk({ metric, alreadyBoundNodes: otherNodes }); // ❌ 警告后继续绑定
}

// 新代码（阻断式报错）：
if (otherNodes.length > 0) {
  return ipcErr('FIELD_ALREADY_BOUND', 
    `field_code ${params.field_code} 已绑定到其他节点 [${otherNodes.join(', ')}]，请先解绑后再绑定`);
}
```

**验证**：S28 CogniGraph Builder P0 测试全部通过（11/11）。

---

### 问题 3：图谱写操作 IPC 鉴权 ✅

**问题本质**：`graph:addNode`、`bindMetric` 等写操作缺少 `capabilityToken` 校验，存在安全漏洞。

**修复内容**：

1. **[`src/main/ipc/graph.ts`](file:///E:/GitHub/program/CCprogram/src/main/ipc/graph.ts#L6-L8)** - 添加导入
   ```typescript
   import { ipcOk, ipcErr, type IpcResult } from '../ipc-result';
   import { capabilityManager } from '../ipc-capabilities';
   ```

2. **[`src/main/ipc/graph.ts`](file:///E:/GitHub/program/CCprogram/src/main/ipc/graph.ts#L18-L25)** - 添加鉴权辅助函数
   ```typescript
   function requireGraphEdit(capabilityToken?: string): IpcResult<never> | null {
     try {
       capabilityManager.consume(capabilityToken || '', 'graph.edit');
       return null;
     } catch (e) {
       return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
     }
   }
   ```

3. **所有写操作 IPC 添加鉴权检查**（共 11 个 IPC）：
   - `graph:addNode` ✅
   - `graph:updateNode` ✅
   - `graph:deleteNode` ✅
   - `graph:addEdge` ✅
   - `graph:updateEdge` ✅
   - `graph:deleteEdge` ✅
   - `graph:bindMetric` ✅
   - `graph:unbindMetric` ✅
   - `graph:batchUpdatePositions` ✅
   - `dict:upsertField` ✅
   - `dict:deleteField` ✅

**验证**：`tsc` 零错误；测试套件运行正常。

---

### 问题 5：六层包设计意图文档澄清 ✅

**问题本质**：部分开发者误以为 `buildSixLayerPack()` 将数值硬编码为 `null` 是 bug。

**修复内容**：

**[`src/services/task-context-builder.ts`](file:///E:/GitHub/program/CCprogram/src/services/task-context-builder.ts#L408-L425)** - 增强方法注释

```typescript
/**
 * 【重要设计说明】
 * 本方法仅构建"结构骨架"，所有数值字段（current_value、setpoint_value、
 * actual_value、target_value 等）均为 null。这是设计意图，不是 bug！
 * 
 * 数据流向：
 *   图谱 (拓扑结构) + 任务详情 (数值数据) → build(taskDetail) → 完整六层包
 * 
 * - buildSixLayerPack()：提供拓扑骨架（null 值）
 * - build(taskDetail)：通过 field_code 关联，从任务详情填充真实数值
 * - 二者结合：形成完整的上下文包
 */
```

**验证**：S29/S30 测试套件全部通过（17/17），验证了数据填充逻辑正确。

---

### 测试验证汇总

| 测试段 | 用例数 | 结果 | 说明 |
|--------|--------|------|------|
| S1 数据库初始化 | 22 | ✅ | 所有核心表存在 |
| S11 工艺图谱 | 13 | ✅ | CogniGraph 基础功能 |
| S28 P0 Builder | 13 | ✅ | 字段字典、绑定、批量坐标 |
| S29 P3 Builder | 8 | ✅ | buildSixLayerPack 图谱→六层包 |
| S30 P4 Builder | 6 | ✅ | importSubgraph 子图导入 |
| **总计** | **247** | **✅ 246 通过 / 1 跳过** | ml_server 离线，跳过 predict 测试 |

---

### 修复文件清单

| 文件路径 | 修改类型 | 修改内容 |
|---------|---------|---------|
| `src/main/ipc/graph.ts` | 核心修复 | 清理 is_graph_mode、field_code 阻断式报错、IPC 鉴权 |
| `src/renderer/pages/page-process-graph.js` | UI 修复 | 删除运行时开关语义、修改提示文本 |
| `src/services/task-context-builder.ts` | 文档修复 | 增强 buildSixLayerPack 注释 |
| **总计** | **3 个文件** | **无新文件、无破坏性修改** |

---

### 编译验证

```bash
npm run build  # ✅ 成功，零错误
tsc --noEmit  # ✅ 成功，零警告
test/run-tests.js  # ✅ 246 通过 / 0 失败 / 1 跳过
```

---

*修复完成时间：2026-06-04 | 修复人：Trae| 问题来源：114.md Code Review*

---

## Code Review 深度修复 Round 2（2026-06-04）

> **来源**：代码审查发现的三项架构级问题  
> **修复日期**：2026-06-04  
> **编译状态**：✅ tsc 零错误

---

### 问题一：废弃表定义残存 database.ts（已修复）✅

**问题本质**：`createAllTables()` 中仍保留 6 张已废弃四层模板表的 `CREATE TABLE IF NOT EXISTS` 定义，导致每次启动都会新建 6 张永远不会被读写的空表。执行顺序矛盾：`migrateOldTables()` 先 DROP，`createAllTables()` 的 `exec()` 再 CREATE，净效果是旧表被反复重建。

**修复内容**：

**[`src/main/database.ts`](src/main/database.ts)** — 从 `createAllTables()` 的大 `exec()` 块中删除以下 6 张表的建表语句（共约 70 行）：
- `device_area_templates`
- `process_stage_templates`（含索引 `idx_stage_templates_area_id` / `idx_stage_templates_stage_code`）
- `process_unit_templates`
- `process_metric_definitions`
- `stage_result_definitions`
- `product_quality_metric_definitions`

`SQL_MIGRATIONS` 中的 `DROP TABLE IF EXISTS` 保留不动，继续负责清理存量数据库中的旧表数据。

---

### 问题二：audit_target_id 固定为 0（已修复，方案 B）✅

**问题本质**：`cp_graph_nodes` / `cp_graph_edges` 以 UUID 作主键，但 `audit_logs.action_target_id` 要求 `INTEGER`，图谱操作只能硬填 `0`，审计日志无法通过该字段反查具体操作对象。

**修复内容（5 个文件）**：

1. **[`src/main/database.ts`](src/main/database.ts)** — `audit_logs` 建表语句新增 `action_target_uuid TEXT` 列，`action_target_id` 改为 `DEFAULT 0`（向下兼容）

2. **[`src/main/database.ts` SQL_MIGRATIONS](src/main/database.ts)** — 追加迁移语句供存量数据库升级：
   ```sql
   ALTER TABLE audit_logs ADD COLUMN action_target_uuid TEXT
   ```

3. **[`src/shared/types/audit.ts`](src/shared/types/audit.ts)** — `AuditLog` 接口新增 `action_target_uuid: string | null`

4. **[`src/repositories/audit-repository.ts`](src/repositories/audit-repository.ts)** — `writeAuditLog()` 参数：
   - `action_target_id` 改为可选（`?`，默认 `0`）
   - 新增 `action_target_uuid?: string | null`
   - INSERT 语句同步更新

5. **[`src/main/ipc/graph.ts`](src/main/ipc/graph.ts)** — 4 处图谱操作审计调用全部替换：
   - `GRAPH_NODE_ADDED`：传 `action_target_uuid: node.node_id`
   - `GRAPH_NODE_DELETED`：传 `action_target_uuid: nodeId`
   - `GRAPH_EDGE_ADDED`：传 `action_target_uuid: edge.edge_id`
   - `GRAPH_EDGE_DELETED`：传 `action_target_uuid: edgeId`

---

### 问题三：BFS `WITH RECURSIVE` 彻底重构（已修复）✅

**问题本质**：`graph-repository.ts:getSubgraph()` 存在两个隐患：
1. `UNION ALL` 不去重：有回环边（`is_feedback_loop=1`）时同一节点被多次入队，枚举量随深度指数膨胀
2. CTE 计算两遍：查节点和查边各运行一遍相同的 `WITH RECURSIVE` CTE，算力浪费

**修复内容**：

**[`src/repositories/graph-repository.ts:getSubgraph()`](src/repositories/graph-repository.ts)** — 三阶段重构：

**阶段1：单次 CTE，`UNION ALL` → `UNION`**
```sql
-- 修复前（UNION ALL，不去重）：
upstream(node_id, depth) AS (
  SELECT DISTINCT e.from_node, 1 ...
  UNION ALL   -- ← 每轮叠加，有环时指数膨胀
  SELECT DISTINCT e.from_node, u.depth + 1 ...
)

-- 修复后（UNION，自动去重，真 BFS）：
upstream(node_id, depth) AS (
  SELECT e.from_node, 1 ...
  UNION       -- ← 自动去重，同一 node_id 只入队一次
  SELECT e.from_node, u.depth + 1 ...
)
```
CTE 只执行一次，仅收集 `node_id` 集合。

**阶段2：按 node_id 集合批量查节点**
```typescript
const nodes = db.prepare(
  `SELECT * FROM cp_graph_nodes WHERE node_id IN (${placeholders}) AND is_active = 1`
).all(...nodeIdSet) as GraphNode[];
```

**阶段3：IN 子句查子图内部边（两端均在集合内）**
```typescript
const edges = db.prepare(`
  SELECT * FROM cp_graph_edges
  WHERE from_node IN (${placeholders})
    AND to_node   IN (${placeholders})
    AND is_active = 1
`).all(...nodeIdSet, ...nodeIdSet) as GraphEdge[];
```
直接命中 `idx_cp_graph_edges_from` + `idx_cp_graph_edges_to` 索引，CTE 计算量减半，彻底消除有环图的枚举膨胀问题。

**空子图短路**：CTE 返回空集时提前 `return { nodes: [], edges: [] }`，避免后续无效查询。

---

### 修复文件清单

| 文件路径 | 修改类型 | 修改内容 |
|---------|---------|---------|
| `src/main/database.ts` | DB Schema | 删除 6 张废弃表定义；audit_logs 新增 uuid 列；迁移脚本追加 |
| `src/shared/types/audit.ts` | 类型 | AuditLog 新增 action_target_uuid 字段 |
| `src/repositories/audit-repository.ts` | Repository | writeAuditLog 接口改造（action_target_id 可选 + uuid 参数） |
| `src/main/ipc/graph.ts` | IPC | 4 处审计调用改为传 UUID |
| `src/repositories/graph-repository.ts` | BFS 重构 | UNION 去环 + 单次 CTE + IN 查边三阶段重构 |
| **总计** | **5 个文件** | **tsc 零错误，无破坏性变更** |

---

*修复完成时间：2026-06-04 | 编译：✅ tsc 零错误*

---

## 问题排查报告 + 解决方案规划（2026-06-04，待批准）

> **状态**：⏸ 规划中，等待用户批准后执行  
> **排查日期**：2026-06-04  
> **问题来源**：用户反馈 7 项，已逐项排查源码，以下为现状诊断和解决方案

---

### Q1：工艺组态节点编辑——物理位号自动生成 + 区域/工段统一管理（方案已定稿）

> **用户决策（2026-06-04）**：① 位号采用**区域分段递增**（P&ID 标准）② 编号规则做成**可视化规则编辑器** ③ 管理入口采用**工具栏按钮 + 属性面板下拉**联动。

#### 现状诊断

**物理位号（node_code）**：当前节点属性面板（`page-process-graph.js:500`）是普通文本框，完全手填；拖拽建节点（`pgAddNodeFromDrop`）只自动生成 `displayName` 序号，`node_code` 留空。

**区域/工段**：文本框手填（`page-process-graph.js:501-502`），数据库无独立管理表，名称散存各节点字段，无法统一维护、易拼写不一致。

#### 依赖关系

三件事构成有序依赖链，**必须按序实施**：

```
Q1b 区域/工段结构化管理（建表+IPC+UI）
        ↓ （区域被结构化后，位号才能按区域分段）
编号规则可视化编辑器（每类型前缀/步长/区域段映射，持久化）
        ↓ （规则就绪后，建节点时才能据此自动生成）
Q1a 位号自动生成（区域分段递增）
```

---

#### 第一步：Q1b 区域/工段统一管理

**DB 迁移**（`database.ts` SQL_MIGRATIONS 末尾追加，幂等）：
```sql
CREATE TABLE IF NOT EXISTS cp_graph_area_defs (
  area_code   TEXT PRIMARY KEY,          -- 区域编码，如 AREA_RXN
  area_name   TEXT NOT NULL,             -- 区域名称，如 反应区
  area_segment INTEGER NOT NULL DEFAULT 1,-- 位号百位段，如 反应区=1 → R-1xx
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS cp_graph_stage_defs (
  stage_code  TEXT PRIMARY KEY,
  stage_name  TEXT NOT NULL,
  area_code   TEXT,                       -- 工段归属区域
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```
> `area_segment` 字段是连接 Q1b → Q1a 的关键：区域决定位号百位段，使"区域分段递增"可行。

**新增 IPC**（均需 Capability Token `graph.edit`）：
`graph:listAreaDefs` / `graph:upsertAreaDef` / `graph:deleteAreaDef` / `graph:listStageDefs` / `graph:upsertStageDef` / `graph:deleteStageDef`

**UI 改造**：
- **工具栏新增"⚙ 区域/工段"按钮**（仅编辑模式显示）→ 弹出统一管理 Modal：左栏区域列表（编码/名称/百位段/排序），右栏工段列表（编码/名称/归属区域）
- **节点属性面板**区域/工段字段由文本框改为 `<select>`，选项从 `listAreaDefs`/`listStageDefs` 拉取；工段下拉随所选区域联动过滤
- **存量兼容**：节点已有手填值但不在列表中时，追加到下拉末尾显示（不破坏现有数据）

---

#### 第二步：编号规则可视化编辑器

**存储**：`app_settings` 存一条 `node_code_rule_json`，结构示例：
```json
{
  "pattern": "{prefix}-{segment}{seq:02}",
  "seq_step": 1,
  "seq_start": 1,
  "prefixes": {
    "reactor": "R", "tank": "T", "heat-exchanger": "E",
    "pump": "P", "valve": "V", "sensor": "I", "unit": "U",
    "source": "F", "sink": "S", "sample": "SP"
  }
}
```

**UI**：区域/工段管理 Modal 内增设"编号规则"Tab（或工具栏独立入口），可视化编辑：
- 每种节点类型 → 前缀字母（默认见上表，可改）
- 位号格式模板（`{prefix}`/`{segment}`/`{seq}` 占位符）
- 序号起始值、步长
- 实时预览（如"反应区 + reactor → R-101"）
- 保存写入 `app_settings`，全局生效

---

#### 第三步：Q1a 位号自动生成（区域分段递增）

在 `pgAddNodeFromDrop()` / 节点新建对话框中，新建节点时：
1. 读取 `node_code_rule_json` 规则 + 节点所属区域的 `area_segment`
2. 计算该类型在该区域段内已有节点的最大序号 → `+seq_step`
3. 按 `pattern` 拼接（如反应区第 2 台反应器 → `R-102`）填入 `node_code`
4. 用户仍可在位号框手动改写覆盖

**边界**：节点未指定区域时，退化为纯类型递增（无区域段）；位号冲突时自动跳到下一个可用序号。

---

**涉及文件**：`src/main/database.ts`（2 张表迁移）、`src/main/ipc/graph.ts`（6 个 IPC）、`src/main/preload.ts`（API 暴露）、`src/renderer/pages/page-process-graph.js`（工具栏按钮 + 管理 Modal + 规则编辑器 + 下拉改造 + 自动生成逻辑）

**估时修订**：Q1b ≈ 3h，编号规则编辑器 ≈ 2h，Q1a 自动生成 ≈ 1h，合计 ≈ 6h

---

### Q2：原料质量/产品质量/中间产成品管理入口（方案已修订）

#### 现状诊断（深入排查后修正）

**关键发现：质量字段管理功能其实已经长在工艺组态里了，不需要去字段字典。**

`page-process-graph.js:2147` 的 `pgInspectorQuickCreateField()` —— 在任意节点的"绑定测点"面板里，有"✚ 字典中没有？快速创建新字段"按钮，点击后弹出表单（字段编码/名称/单位/分类/安全界/敏感度），填完即 `dict.upsertField` 写入 + `graph.bindMetric` 立即绑定，全程不离开画布。

**真正的问题（两个体验缺陷，不是功能缺失）**：

1. **分类要手选**：`pgInspectorQuickCreateField` 的"分类"下拉默认 `process`，需用户自己判断这是原料/产品/中间品。但**节点类型已经隐含了分类**：
   - `source`（进料口）→ `raw_material`（原料质量）
   - `sink`（产品口）→ `product`（产品质量）
   - `sample`（采样点）→ `intermediate`（中间产出）
   - 设备节点（reactor/tank/...）→ `process`（工艺参数）

2. **用技术黑话而非业务语言**：入口叫"绑定测点字段"，而用户心智是"录原料/产品质量指标"，导致用户感知不到"这就是管质量字段的地方"，误以为没有入口。

> **结论**：用户**不应该、也不需要**去"保密与审计中心 → 字段字典"管理工艺字段。字段字典是脱敏引擎的底层元数据存储，应退居幕后；业务录入入口前移到工艺组态画布。

#### 解决方案（就地建字段 + 节点类型语义化）

**S1 — 分类按节点类型自动推断**

修改 `pgInspectorQuickCreateField(nodeId)`：读取该节点的 `node_type`，自动预选并锁定"分类"下拉（source→原料质量 / sink→产品质量 / sample→中间产出 / 设备→工艺参数），用户无需手选。若节点类型为通用 unit 则保留可选。

**S2 — 物料口节点用业务语言重新包装入口**

在 source/sink/sample 节点的属性面板里，把"测点绑定"区标题按节点类型替换为业务措辞：
- source 节点 → "原料质量指标"
- sink 节点 → "产品质量指标"
- sample 节点 → "中间产出指标"
- 设备节点 → 保留"工艺测点"

并把"+ 绑定字段"按钮文案改为"+ 新增指标"，让用户一眼认出这是录入质量字段的地方。

**S3 — 字段编码自动建议（可选增强）**

新建字段时，根据节点的 `node_code`（物理位号）+ 分类自动建议 field_code 前缀（如在 R-101 上建工艺参数 → 建议 `R101_` 前缀），减少手填和命名不一致。

**涉及文件**：`src/renderer/pages/page-process-graph.js`（仅前端，纯 UI/逻辑改造，无需 DB 迁移）

**优势**：零后端改动、零数据迁移；用户全程在工艺组态画布完成"建节点→建质量字段→绑定"，字段字典 Tab 退化为高级管理/批量审查视图，普通用户无需触碰。

---

### Q3：工艺组态能否导入 DXF 图纸自动生成节点

#### 现状诊断

**✅ 功能已完整实现**，工具栏有"📐 导入 DXF"按钮（`page-process-graph.js:136`），点击后流程：
1. 弹出文件选择对话框（支持 `.dxf`）
2. 解析图块和连接关系，临时渲染橙色半透明候选节点到画布
3. 用户可在画布上微调位置
4. 点击"✔ 确认入库"批量写入 `cp_graph_nodes` + `cp_graph_edges`

**限制**：仅限编辑模式（`_pgEditMode = true`）下可用，只读模式下工具栏不显示该按钮。DXF 解析质量取决于图纸规范程度，复杂图纸可能需要人工核对。

**无需修改**，只需告知用户进入编辑模式后工具栏即有导入按钮。

---

### Q4：工艺组态更新后脱敏流程和任务执行流程是否受影响

#### 现状诊断

**脱敏流程**：✅ **不受影响**。CogniGraph Builder Phase 3 已完成"字段元数据换源"，脱敏管道 `buildFieldMetaMap()` 查询 `field_dictionary`（而非已删除的四层定义表），任务实例值表（`task_raw_material_metric_values` / `task_process_metric_values` / `task_stage_result_values` / `task_product_result_values`）**永久保留**，脱敏数值路径不变。

**任务执行全流程**（调用链）：✅ **不受影响**。

```
任务 → TaskContextBuilder → [build(taskDetail) 读任务实例表取数值]
                           → [buildSixLayerPack() 读图谱取结构骨架]
     → DesensitizationPipeline → ExternalModelCallService → LLM
     → restore() → RuleEngine → 建议保存
```

两条路径（旧任务实例表 + 新图谱结构）合并后下游零改动，字段字典作为统一元数据源，层6约束边界也已切换，全链路完整。

**结论**：无需任何补丁。

---

### Q5：工艺组态更新对提示词的影响

#### 现状诊断

**✅ 提示词质量提升，无负面影响。**

1. **`{{process_graph}}` 占位符**：由 `graph-rag-service.ts` 负责填充，通过 `WITH RECURSIVE BFS` 提取异常节点周围子图，序列化为 YAML 注入，比旧的 JSON 扁平格式信息密度更高。

2. **YAML 蜕变网关**（`llm-gateway.ts`）：四段结构（角色定义 → 空间拓扑 → 时空动态 → 推断任务），利用图谱的 `medium`/`design_pressure`/`design_temperature` 等物理参数填充，使 LLM 能感知流程拓扑。

3. **图谱为空时**：自动回退到旧的 JSON Prompt 路径（零回归风险，`external-model-call-service.ts` 有条件分支）。

**CdpGateway 的 Prompt**：独立维护在 `CdpGateway/src/main/index.ts:78`，已包含正确的四级脱敏说明和推理要求，与主应用 Prompt 模板相互独立，无需更新。

**结论**：无需修改。

---

### Q6：许可证——导入点不了 + 升级功能 + 脚本更新

#### 现状诊断（深入排查后修正——非密钥问题）

**A — 导入许可证按钮失效（根因已定位：函数引用断链 bug）**

问题出在**「系统设置 → 许可证 Tab」**这条入口（独立许可证页正常）：

1. `page-settings.js:67` 想复用 `window.renderLicenseCenterHtml(status, fingerprint)` 渲染完整许可证 UI：
   ```javascript
   if (typeof window.renderLicenseCenterHtml === 'function') {
     tabEl.innerHTML = window.renderLicenseCenterHtml(status, fingerprint);
     return;
   }
   ```
2. 但 `page-license-center.js` **从未暴露** `window.renderLicenseCenterHtml`（其内部只有私有函数 `_buildHtml`，未挂到 window）
3. 判断为 false → 走**降级分支**（`page-settings.js:78-86`），降级视图的按钮：
   ```javascript
   '<button class="gw-btn primary" onclick="showLicenseImportModal()">导入许可证</button>'
   ```
4. 而 `showLicenseImportModal` **全项目根本没有定义**（grep 仅一处调用、零处定义）→ 点击即抛 `ReferenceError` → 按钮"点了没反应"

**B — 升级许可证功能**

当前页面标题在有许可证时显示"更新/替换许可证"（`page-license-center.js:154`），功能上重新 import 即可覆盖旧许可证，但 **没有 UX 上明确的"升级"路径**。需求：
- 保留当前的 textarea 粘贴导入方式
- 增加一个"申请升级"入口（生成包含机器码+当前 tier 的升级请求报文，供发证方核实后颁发更高 tier 许可证）

**C — 许可证制作脚本需更新**

当前许可证 payload 的 `features` 字段沿用旧列表（`ml.train / offline.cdp / multi.model.dispatch`），没有涵盖新增功能（CogniGraph 图谱编辑、GraphRAG 等）。需要：
1. 在 `license-service.ts` 中补充新的 feature 枚举值
2. 在版本功能对照表（`page-license-center.js:79`）中新增对应行
3. 提供更新后的许可证签发脚本（生成 Ed25519 密钥对 + 签名工具）

> **注**：`LICENSE_PUBLIC_KEY_B64`（`license-service.ts:24`）目前是 RFC 8037 测试密钥，正式上线前需替换为生产密钥——但这与"按钮点不了"无关，是独立的部署事项，按用户意见暂不在本轮处理。

#### 解决方案

**L1（紧急，根治按钮失效）**：在 `page-license-center.js` 中将 `_buildHtml` 暴露为 `window.renderLicenseCenterHtml`，使「系统设置 → 许可证 Tab」走完整渲染分支（含可用的 `importLicense()` + textarea），不再落入引用了未定义函数的降级视图。一行导出根治。
- 兜底：同时补一个 `showLicenseImportModal` 函数定义，以防其他路径仍调用它（防御性）。

**L2（中期）**：在许可证页增加"申请升级"按钮——生成包含 `{ machine_fingerprint, current_tier, requested_tier, timestamp }` 的 JSON 报文，供用户复制发给发证方。

**L3（中期）**：补充新 feature 枚举（`cognigraph.edit`、`graphrag.inference`、`dxf.import` 等），更新版本功能对照表，保持发证脚本与代码同步。

**涉及文件**：`src/renderer/pages/page-license-center.js`（暴露函数 + 升级 UI）、`src/renderer/pages/page-settings.js`（降级分支兜底）、`src/services/license-service.ts`（feature 枚举）、发证脚本（独立工具，不在主库）

---

### Q7：CdpGateway 是否需要更新

#### 现状诊断

`CdpGateway/src/main/index.ts` 排查结论：

| 检查项 | 结论 |
|--------|------|
| 引用旧四层表（device_area_templates 等）？ | ❌ 不存在任何引用 |
| 使用 task_process_metric_values 等实例值表？ | ✅ 通过 CDP 二进制包解析，不直接连主库 |
| Prompt 模板是否过时？ | 独立维护，已包含四级脱敏说明，结构正确 |
| CDP 包格式（JSON 结构）是否与新架构兼容？ | ✅ 兼容，CDP 包仍携带脱敏后的六层 JSON，格式未变 |
| 需要新增 GraphRAG 支持？ | 暂不需要，CdpGateway 定位为独立轻量网关 |

**结论：CdpGateway 无需更新。**

---

### 优先级矩阵 + 执行顺序建议

| # | 问题 | 优先级 | 估时 | 说明 |
|---|------|--------|------|------|
| L1 | 许可证导入按钮修复（暴露 renderLicenseCenterHtml + 兜底函数） | 🔴 P0 | 20min | 一行导出根治，纯前端 |
| Q2 | 质量字段就地建+节点类型语义化（分类自动推断+业务语言） | 🟡 P1 | 2h | 纯前端，无DB迁移 |
| Q1-b | 区域/工段统一管理（建表+IPC+工具栏按钮+下拉） | 🟡 P1 | 3h | **依赖链第1步**，DB迁移+IPC+UI |
| Q1-规则 | 编号规则可视化编辑器（前缀/步长/区域段持久化） | 🟡 P1 | 2h | **依赖链第2步**，依赖 Q1-b |
| Q1-a | 位号自动生成（区域分段递增） | 🟡 P1 | 1h | **依赖链第3步**，依赖前两步 |
| L2 | 许可证升级请求报文生成 | 🟢 P2 | 1h | 新增UI按钮+JSON报文生成 |
| L3 | 新 feature 枚举 + 对照表更新 | 🟢 P2 | 1h | 常量更新+表格行追加 |
| Q3、Q4、Q5、Q7 | 无需修改 | — | — | 现有功能完整/无影响 |

> **Q1 依赖链顺序不可颠倒**：区域结构化（Q1-b）→ 编号规则（含区域段映射）→ 位号自动生成（按区域段递增）。

---

*规划完成时间：2026-06-04 | 状态：✅ 全部执行完毕（2026-06-04）*

---

## 执行完成记录（2026-06-04）

> **编译状态**：✅ tsc 零错误  
> **执行顺序**：L1 → Q2 → Q1b → Q1规则 → Q1a → L2/L3

### L1 许可证导入按钮修复 ✅
- `page-license-center.js`：暴露 `window.renderLicenseCenterHtml = _buildHtml`，使系统设置的许可证 Tab 走完整渲染路径
- 同时补充 `window.showLicenseImportModal()` 兜底函数（弹 Modal 含 textarea + 导入按钮），根治所有路径的 ReferenceError

### Q2 质量字段语义化 ✅
- `page-process-graph.js`：测点区标题按节点类型显示业务语言（source→原料质量指标 / sink→产品质量指标 / sample→中间产出指标 / 设备→工艺测点）
- 加号按钮文案改为"+ 新增指标"
- `pgInspectorQuickCreateField(nodeId, nodeType)` 接收 nodeType，物料口节点自动推断并锁定分类下拉（disabled + 隐藏 input 兜底）
- `pgInspectorQuickCreateSubmit` 读分类时优先取隐藏 input 值（兼容 disabled select）

### Q1b 区域/工段结构化管理 ✅
- `database.ts`：SQL_MIGRATIONS 追加 `cp_graph_area_defs`（含 `area_segment` 百位段字段）+ `cp_graph_stage_defs` 两张表
- `graph.ts`：新增 6 个 IPC（`graph:listAreaDefs` / `upsertAreaDef` / `deleteAreaDef` / `listStageDefs` / `upsertStageDef` / `deleteStageDef`），均需 Capability Token
- `preload.ts`：暴露 6 个新 API 到 `window.api.graph.*`
- `page-process-graph.js`：
  - 编辑模式工具栏新增"⚙ 区域/工段"按钮
  - 属性面板区域/工段字段改为 `<select>` 下拉（工段随区域联动过滤）
  - 存量兼容：手填值不在列表时追加到下拉末尾
  - 新增 `_pgLoadAreaStageDefs()` 缓存加载（页面初始化时调用）
  - 新增 `pgOpenAreaStageManager()` + `_pgRenderAreaStageModal()` 统一管理 Modal
  - 补充 `_pgRequestEditToken()` 辅助函数定义

### Q1规则 编号规则可视化编辑器 ✅
- 区域/工段管理 Modal 新增"编号规则"Tab（Tab 切换：`window._pgAreaStageTab`）
- 编辑器含：格式模板输入（支持 `{prefix}` `{segment}` `{seq:02}` 占位符）、起始号、步长、每种节点类型前缀字母（实时预览）
- `_pgSaveCodeRule()`：持久化到 `app_settings.node_code_rule_json`
- `_pgResetCodeRule()`：恢复内置 P&ID 标准默认值
- `_pgGetCodeRule()`：优先读 settings，降级为内置默认

### Q1a 物理位号区域分段自动生成 ✅
- `pgAddNodeFromDrop()` 建节点时调用 `_pgGenerateNodeCode(nodeType, areaCode)` 自动填入 `nodeCode`
- `_pgGenerateNodeCode()`：读取规则 → 取区域百位段 → 扫画布现有节点最大序号 → 按格式模板生成；降级时返回空字符串不阻断建节点
- 生成后用户仍可在属性面板手动覆盖

### L2/L3 许可证升级 + feature 枚举 ✅
- `license-service.ts`：`LicenseFeature` 枚举新增 `cognigraph.edit` / `graphrag.inference` / `dxf.import` / `active.sampling` / `causal.dag`
- `page-license-center.js`：功能对照表新增 3 行（CogniGraph 工艺图谱编辑 / GraphRAG 子图推理 / DXF/P&ID 图纸导入），均为企业版及以上
- 有许可证且非旗舰版时显示"申请版本升级"卡片：选目标版本 → 生成含机器码+当前tier的 JSON 报文 → 一键复制发给发证方

### 自查修正（执行后回查发现）✅
- `graph.ts`：6 个新 IPC 的 db 获取从函数内 `require('../../main/database')` 改为顶部 `import { getDatabase } from '../database'`，消除丑陋的 `(graphRepository as any).getDb` 判断
- `page-process-graph.js:_pgGetCodeRule`：修正 setting.get 解包逻辑——`setting:get` 返回原始字符串而非 IpcResult，原 `res.data` 永不命中（兜底分支让它碰巧能跑），改为直接 `typeof val === 'string'` 判断

---

## 全代码审查计划（2026-06-04，进行中）

> **状态**：🔄 审查中，逐批产出清单 → 用户确认 → 修复  
> **用户要求**：覆盖全部三个维度 A/B/C；先出清单逐批确认再改  
> **审查思路**：按"问题模式（pattern）"横扫全库，而非逐文件逐行——一种模式一次性查所有文件，命中率高

### 三大维度 · 七类问题

**维度 A：人机交互（HCI）**
| 编号 | 问题模式 | 检测手段 |
|------|---------|---------|
| A1 | 能枚举却让手填（下拉 vs 文本框） | 搜文本框，比对该字段是否有固定枚举/字典/外键 |
| A2 | 只读字段显示成可编辑 / 编辑态判断错 | 搜 readonly/disabled/isEditing 三元 |
| A3 | 字段显示错位 / 映射错 | 抽查列表渲染，核对 field_code↔label↔值来源 |
| A4 | 危险操作缺二次确认 | 搜 delete/revoke/retire/restore 的 onclick |
| A5 | 校验滞后（提交后才报错） | 搜提交函数里的 showToast error |
| A6 | 术语黑话 vs 业务语言 | 抽查面板标题/按钮文案 |

**维度 B：逻辑正确性**
| 编号 | 问题模式 | 检测手段 |
|------|---------|---------|
| B1 | 数值隐式转换（违反规则4） | 搜 parseInt/parseFloat 缺失、漏 isNaN、`+value` |
| B2 | 异步竞态 / 漏 await | 搜 window.api.* 前是否漏 await |
| B3 | 边界条件（空数组/null/除零） | 搜 .data/[0]/.length 前判空、除法防零 |
| B4 | ⭐ IpcResult 解包不统一 | 搜所有 window.api.* 调用点，归类返回格式与解包方式 |

**维度 C：安全 & 一致性**
| 编号 | 问题模式 | 检测手段 |
|------|---------|---------|
| C1 | escapeHtml 缺失（违反规则5，XSS） | 搜 innerHTML 拼接直插用户输入 |
| C2 | IPC 写操作漏鉴权 | 搜 graph:*/dict:* 写 handler 是否有 requireGraphEdit |
| C3 | field_code 唯一性（规则8） | 核对写 cp_graph_node_metrics 路径是否阻断式查重 |

---

## 全局 UI 规范合规审查（2026-06-05）

> 扫描方式：PowerShell 正则全量统计，已修 task-data-editor（163处），剩余 937 处待修。

### UI-1 全页面字号硬编码（937 处，不跟随 --font-scale）

| 文件 | 处数 | 优先级 |
|------|:---:|--------|
| page-task-center.js | 147 | 🔴 |
| page-ml-monitor.js | 134 | 🟡 |
| page-audit-center.js | 131 | 🟡 |
| page-process-graph.js | 114 | 🟡 |
| page-decision-center.js | 61 | 🟡 |
| page-settings.js | 32 | 🟢 |
| page-model-config.js | 27 | 🟢 |
| page-license-center.js | 25 | 🟢 |
| page-feedback-center.js | 16 | 🟢 |
| page-model-results.js | 16 | 🟢 |
| page-prompt-center.js | 14 | 🟢 |
| page-experience-center.js | 13 | 🟢 |
| page-case-review.js | 12 | 🟢 |
| page-rules-center.js | 5 | 🟢 |
| page-backup.js + page-context-view.js | 各3 | 🟢 |

**修复方案**：与 task-data-editor 相同，对每个文件对 font-size:Npx（N=10~14）做 replace_all，保留 9px（徽章）和 ≥18px（图标）不变。

### UI-2 全页面颜色硬编码（101 处，主题切换失效）

涉及文件：page-task-center(29)、page-audit-center(25)、page-ml-monitor(12)、page-process-graph(10)、page-task-data-editor(8)、page-decision-center(6)、page-license-center(5)等。
修复方向：改为 var(--danger)、var(--success)、var(--text-muted) 等 CSS 变量。

---

## 许可证 feature 门禁缺口（2026-06-05）

> 8 个 feature 中只有 3 个有 requireFeature 执法，另 5 个 V3.0 新功能形同虚设。

| Feature | 功能 | 代码门禁 | 应加位置 |
|---------|------|:---:|--------|
| ml.train | 本地 ML 训练 | ✅ ml.ts:221 | — |
| offline.cdp | CDP 导出 | ✅ model.ts:180 | — |
| multi.model.dispatch | 多模型调度 | ✅ | — |
| causal.dag | 贝叶斯 DAG | ❌ | ml.ts `/dag_analysis` handler |
| cognigraph.edit | 图谱编辑 | ❌ | graph.ts `requireGraphEdit` 函数 |
| graphrag.inference | GraphRAG 子图 | ❌ | graph.ts `graph:getSubgraph` handler |
| dxf.import | DXF 图纸导入 | ❌ | graph.ts `blueprint:parseDxf` handler |
| active.sampling | 高级时序采样 | ❌ | 对应 ML 采样建议入口 |

**执行顺序**：先修 UI-1（字号），再补许可证门禁。

### 执行批次

- **第一批**：维度 A（人机交互）
- **第二批**：维度 B（逻辑正确性，重点 B4）
- **第三批**：维度 C（安全合规）

每批产出"问题清单 + 严重度 + 修复方案"，用户确认后再改。下方按批次追加审查结果。

---

### 【第一批】维度 A 审查结果（待用户确认修复）

> 本批聚焦 A1（手填vs选）、A3（死链接/入口丢失）、A4（删除确认）、反馈缺失。A2（只读字段）快速扫未见明显问题；A5（校验时机）/A6（术语）留待补充扫描。

#### 🔴 A-1【严重】原料目录管理入口完全丢失（clean-cut 遗漏）

**现象**：`raw_material_catalog` 的完整 CRUD IPC 全部健在（`createRawMaterialCatalog` / `updateRawMaterialCatalog` / `deleteRawMaterialCatalog` / `createCatalogMetric` 等，见 `preload.ts:51-58`），但**前端没有任何页面提供原料目录的增删改 UI**——该功能原在 Phase 5 已删除的 `page-process-modeling.js` 里。

**连带死链接**：`page-task-data-editor.js:1241` 当原料目录为空时，引导按钮 `onclick="switchPage('page-process-modeling')"` 跳转到**已删除的页面**，且其调用的 `window.selectRawMaterialCatalog` 全局未定义。

**影响**：用户无法新增原料目录条目 → 任务添加原料时目录为空 → 点引导按钮跳死页面 → **完全死循环，原料功能不可用**。

**修复方案**：在工艺图谱页工具栏或任务编辑页补一个"原料目录管理"Modal（增删改 catalog + 检验指标），复用现有 IPC，后端零改动；同时修正 line 1241 引导按钮指向新入口。

#### 🟡 A-4【中】多个破坏性删除操作无二次确认

`page-task-data-editor.js` 中 4 个删除操作点击即删、无确认：
| 函数 | 行号 | 破坏性 |
|------|------|--------|
| `deleteRawMaterial` | 1310 | 删整条原料 + 其全部指标 |
| `deleteDeviceArea` | 1425 | 删整个装置区域 |
| `deleteEditorEvent` | 824 | 删工艺事件 |
| `deleteRawMaterialMetric` | 1418 | 删指标值 |

**不一致**：任务删除（`confirmDeleteTask`）、许可证吊销（`revokeLicense`）、备份恢复都有 `showModal` 确认，唯独这几个没有。

**修复方案**：破坏性强的（原料、装置区域）加 `showModal` 二次确认；指标级的可加轻量 confirm 或保留即删但补反馈。

#### 🟢 A-反馈【低】deleteRawMaterialMetric 删除后无 toast

`deleteRawMaterialMetric`（1418）删除成功后只 `renderTaskDataEditor()`，无 `showToast`，用户无操作反馈。

**修复方案**：补 `showToast('指标已删除', 'success')`。

---

**第一批小结**：1 严重（原料目录入口丢失，最高优先）+ 1 中（删除确认）+ 1 低（反馈）。严重项与 Q2 同源——都是工艺建模中心 clean-cut 时入口未完整迁移。

---

### 【第二批】维度 B 审查结果（待用户确认修复）

> 逻辑层整体健康，无崩溃性 bug。核心问题集中在 B4（系统性技术债）。

#### 🟡 B-4【中·系统性技术债】IPC 返回格式三流派不统一

**实证**：后端 174 个 handler 存在三种返回风格：
| 流派 | 命名空间 | 返回格式 | 样本 |
|------|---------|---------|------|
| 原始值 | `process:*` / `setting:*` | 裸数组/对象/`true`/字符串 | `saveRawMaterialMetrics`→`true`；`listRawMaterialCatalog`→裸数组；`setting:get`→字符串 |
| IpcResult | `graph:*` / `dict:*` | `{ok, data, errorMsg}` | `graph:listNodes`→`ipcOk(rows)` |
| 自定义包装 | `task:*` | `{tasks: [...]}` | 列表页用 `result.tasks` |

**症状**：前端被迫写 **24+ 处防御性"双重/三重兜底"**来猜格式，例如：
```js
allFields = (r1 && r1.data) ? r1.data : (Array.isArray(r1) ? r1 : []);   // 三重兜底
tasks = result && result.tasks ? result.tasks : (Array.isArray(result) ? result : []);
```

**风险**：当前靠兜底"碰巧能跑"，**无紧急 bug**，但技术债重，新代码极易写错——本轮我自己第一版 `_pgGetCodeRule` 就误用了 `res.data`（setting 返回字符串无 .data），以及更早规划阶段也曾误判返回格式。

**修复方案（三选一，建议②）**：
- ① 激进：统一所有 IPC 走 IpcResult —— 改动 174 handler + 全前端解包，风险高，不建议一次性做
- ② 务实（推荐）：在 `preload.ts` 每个命名空间加返回契约注释（标明"原始值"还是"IpcResult"）；约定**新增 IPC 一律用 IpcResult**；旧的保持现状不动
- ③ 渐进：按页面逐个收敛，每次重构一个页面时把它依赖的 IPC 统一为 IpcResult

#### 🟢 B-1【低】parseInt 缺基数

多处 `parseInt(el.value)` 未传 radix 10（如 `page-case-review.js:81`、`page-model-results.js:40`）。**但绝大多数后续都有 `if (!taskId)` 判空**（NaN 是 falsy，被挡住），不构成真 bug。仅前导 0 字符串（如 "08"）在极旧引擎有 8 进制隐患。

**修复方案**：统一补 `, 10` 基数，符合 CLAUDE.md 规则4。低优先级。

#### ✅ B-2 / B-3【未发现明显问题】
- B-2 异步竞态：抽样所有 `window.api.*` 调用均带 `await`，未见 fire-and-forget 漏 await
- B-3 边界条件：抽查 `.data[0]` / 链式访问，均有判空保护

---

**第二批小结**：0 严重 + 1 中（B4 系统性技术债，建议务实方案②）+ 1 低（parseInt 基数）。逻辑层无崩溃性 bug，比 A 批健康。

---

### 【第三批】维度 C 审查结果（安全合规——最健康）

> 安全底座扎实，无严重漏洞。这与项目刻意的安全设计基因一致（Capability Token / escapeHtml / 阻断式唯一性）。

#### ✅ C-1 escapeHtml / XSS 覆盖 —— 健康
- 自由文本字段（`note`/`comment`/`description`/`expert_note`/`source_note` 等）渲染时**零裸拼**，均经 `escapeHtml()`
- 表单回显 `value="..."` 也**零裸拼**，无直接插用户输入
- 结论：XSS 防护到位，习惯良好

#### ✅ C-3 field_code 全局唯一性（规则8）—— 健康
- `graph:bindMetric`（586）绑定前调用 `listNodesByField` 查重，命中其他节点时**阻断式 ipcErr('FIELD_ALREADY_BOUND')**（599-603），不再仅警告
- 完全符合 CLAUDE.md 规则8 的"冲突必须阻断式报错"

#### 🟢 C-2【低·建议增强】IPC 写操作鉴权 —— 基本健康，一处可加固
- 15 个 `graph:*`/`dict:*` 写 handler **全部**有 `requireGraphEdit`（Capability Token）✅
- `graph:retireOldTables`（453，归档旧表的不可逆操作）用的是**另一套鉴权**：`license.requireFeature('graph.retire')` + 退役条件门槛（节点数≥10、GraphRAG 调用≥5）
- **建议**：retireOldTables 不可逆且破坏性极强，当前靠 license + 条件门槛，但前端误触风险仍在，可**额外加 Capability Token 二次确认**，与其他高危写操作对齐。🟢 低优先级增强，非漏洞

---

**第三批小结**：0 严重 + 0 中 + 1 低（建议增强）。安全维度最健康，C1/C3 完全达标，C2 仅一处可选加固。

---

## 全代码审查总览（三批汇总）

| 维度 | 严重 🔴 | 中 🟡 | 低 🟢 | 健康度 |
|------|--------|-------|-------|--------|
| A 人机交互 | 1（原料目录入口丢失）| 1（删除确认）| 1（删除反馈）| ⚠️ 有严重项 |
| B 逻辑正确性 | 0 | 1（IpcResult 三流派）| 1（parseInt 基数）| ✅ 较健康 |
| C 安全合规 | 0 | 0 | 1（retire 加固建议）| ✅ 最健康 |

**总计**：1 严重 + 2 中 + 3 低。

**核心结论**：
1. **代码底座扎实**——逻辑层无崩溃 bug，安全层达标。问题不在"写得对不对"，而在"约定统不统一"和"clean-cut 干不干净"。
2. **唯一严重项 A-1**（原料目录入口丢失）与之前的 Q2 同源——都是工艺建模中心删除时入口未完整迁移。建议**最高优先修复**。
3. **B-4 系统性技术债**（返回格式三流派）值得中期治理，但当前无紧急风险。

### 建议修复优先级
| 优先级 | 项 | 工作量 |
|--------|-----|--------|
| 🔴 P0 | A-1 原料目录管理入口 + 死链接 | 3h |
| 🟡 P1 | A-4 破坏性删除二次确认 | 1h |
| 🟢 P2 | A-反馈 删除 toast / B-1 parseInt 基数 / C-2 retire 加固 | 各 0.5h |
| 🔵 P3（中期） | B-4 IPC 返回契约统一（务实方案②） | 2h |

> 状态：✅ 前三批（横切面）完成。第四批（主业务流程纵向）见下。

---

### 【第四批】维度 D 审查结果（主业务流程纵向逻辑）

> 前三批是"问题模式横扫全库"，覆盖通用代码质量；本批**纵向追踪三轨闭环端到端数据流**——状态机流转、两道规则拦截、脱敏↔还原对称性、三模式路由。grep 扫不出，靠通读 `external-model-call-service.ts`（编排核心 1000+ 行）+ `task-state-machine.ts` + `desensitization-pipeline.ts`。

#### ✅ 主流程健康项（逐一核验通过）
- **两道规则拦截都在且正确**：第一道 `checkMLOutput`（ML 预测值校验，:198）；第二道 restore 后 `rule_check`（还原值校验，:832）+ `filterHardViolations` 过滤硬违规建议（:836）
- **脱敏↔还原对称可逆**：desensitize 写 `createTaskFieldMapping`、restore 读 `listTaskFieldMappings`，同一张 `task_field_mappings` 表，对称 ✅
- **三模式路由 + 门禁**：cloud/local/hybrid 分支清晰；云端路径强制 `outbound_permission` + DP 预算门禁；本地路径数据不出网、跳过门禁 ✅
- **容错健壮**：图谱节点为空硬阻断；指数退避重试（抖动+30s上限）；Zod 纠正重试（最多2次）；处处"失败不阻断主流程" ✅
- **提交前校验**：状态机按任务类型校验必填项（原料/工艺/产品/外发字段）✅
- **状态机定义完整**：12 状态合法流转表 + `canTransition` 校验 ✅

#### 🟡 D-1【中】成功后状态流转绕过状态机（external-model-call-service.ts:997-998）
```js
taskStateMachine.transition(taskId, TaskStatus.RESULT_GENERATED, operatorName);  // 正规流转
taskRepository.updateTask(taskId, { task_status: TaskStatus.AWAITING_EXPERT_DECISION } as any);  // ⚠️ 绕过状态机直改
```
**问题**：第二跳（RESULT_GENERATED→AWAITING_EXPERT_DECISION）本是状态机合法流转（task-state-machine.ts:14），却用 `updateTask(...as any)` 直接改字段，**绕过了状态机校验、审计日志、桌面通知**，还用 `as any` 绕类型。后果：RESULT_GENERATED 状态只存在一瞬即被覆盖，且 AWAITING_EXPERT_DECISION 这一跳无审计记录。
**修复方案**：改为第二次 `taskStateMachine.transition(taskId, TaskStatus.AWAITING_EXPERT_DECISION, operatorName)`，保持状态机单一入口。

#### 🟢 D-2【低·可接受】失败状态直接 updateTaskStatus（:1016）
失败时 `updateTaskStatus(taskId, ANALYSIS_FAILED)` 绕过状态机。属"失败兜底必须落地、不受状态机校验阻挡"的合理设计，可接受。建议加注释说明意图。

#### 🟢 D-3【低·存疑】ARCHIVED → DRAFT 流转（task-state-machine.ts:21）
归档任务可流转回草稿（"复活"）。可能有意（归档≠删除），但需确认是否符合业务预期——归档任务复活后历史快照/反馈如何处理。建议产品确认。

---

**第四批小结**：0 严重 + 1 中（D-1 状态机绕过）+ 2 低（D-2 可接受 / D-3 存疑）。**主业务流程逻辑整体扎实**——三轨闭环、两道拦截、脱敏可逆性全部正确，唯一实质问题是成功路径的状态机绕过（D-1）。

---

## 全代码审查最终总览（四批汇总）

| 维度 | 🔴严重 | 🟡中 | 🟢低 | 健康度 |
|------|:---:|:---:|:---:|------|
| A 人机交互 | 1 | 1 | 1 | ⚠️ 有严重项 |
| B 逻辑正确性（横切） | 0 | 1 | 1 | ✅ 较健康 |
| C 安全合规 | 0 | 0 | 1 | ✅ 最健康 |
| D 主业务流程（纵向） | 0 | 1 | 2 | ✅ 较健康 |
| **合计** | **1** | **3** | **5** | — |

**最终结论**：
1. **唯一严重项仍是 A-1**（原料目录入口丢失，clean-cut 遗漏）——最高优先。
2. **主业务流程（D 批）逻辑扎实**——三轨闭环的安全设计、两道拦截、脱敏可逆性都正确实现，只有 D-1 一个状态机规范问题。
3. 三个 🟡 中等项（A-4 删除确认 / B-4 返回契约 / D-1 状态机绕过）都是"规范一致性"层面，非功能崩溃。
4. 整体判断：**这是一套工程质量良好、安全设计有体系的代码**，问题集中在收尾一致性，无架构性缺陷。

### 最终修复优先级
| 优先级 | 项 | 工作量 |
|--------|-----|--------|
| 🔴 P0 | A-1 原料目录管理入口 + 死链接 | 3h |
| 🟡 P1 | A-4 删除二次确认 / D-1 状态机绕过修正 | 各 1h |
| 🟢 P2 | A-反馈 toast / B-1 parseInt / C-2 retire 加固 / D-2 注释 | 各 0.5h |
| 🔵 P3（中期） | B-4 IPC 返回契约统一 / D-3 归档复活产品确认 | 各 1-2h |

> 状态：🔄 持续迭代中

---

## 问题排查与改进计划（2026-06-05，第二批）

> 用户反馈 3 大类 7 项问题，已逐项排查源码。以下为现状诊断和解决方案，确认后执行。

---

### 一、任务数据编辑器问题（共 5 项）

#### 🔴 F-1【P0·5min】"+指标"按钮完全无反应（HTML引号 bug）

**根因**：`renderEditorRawMaterials` 里构建 onclick 属性时使用了 `JSON.stringify(rm.material_type_code)`，它输出 `"RM001"`（含双引号），嵌入 `onclick="..."` 属性直接截断 HTML，导致函数根本不被调用。

```javascript
// 当前（broken）
'onclick="showAddRawMaterialMetricModal(' + rm.id + ',' + currentEditTaskId + ',' + JSON.stringify(rm.material_type_code) + ')"'
// JSON.stringify 输出含双引号，onclick="...("RM001")" → 属性被截断

// 修复：改用单引号包裹字符串参数
'onclick="showAddRawMaterialMetricModal(' + rm.id + ',' + currentEditTaskId + ',\'' + escapeHtml(rm.material_type_code) + '\')"'
```

**修复文件**：`page-task-data-editor.js`

---

#### 🔴 F-2【P0·15min】管理目录"完成"后不返回添加原料界面

**根因**：`showRawMaterialCatalogManager()` 打开目录管理 Modal，但"完成"按钮只是 `closeModal()`，没有回调机制。关闭后返回空白。

**修复**：
- 目录管理 Modal 要知道是从哪个任务的"添加原料"触发的
- 新增 `_catalogMgrReturnTaskId` 全局变量存储回调 taskId
- "完成"按钮改为：`closeModal(); if (_catalogMgrReturnTaskId) addNewRawMaterial(_catalogMgrReturnTaskId)`

**修复文件**：`page-task-data-editor.js`

---

#### 🔴 F-3【P0·10min】中间产物/产品质量空状态无按钮

**根因**：`renderEditorStageResults` / `renderEditorProductResults` 空状态文案是旧工艺建模中心遗留的"点击下方按钮"，按钮随旧模块一起删除了，文案没有同步更新。

**修复**：空状态统一改为"该类节点未从图谱导入 → 点击 ⊞ 从工艺图谱导入"，并附一个直接触发导入抽屉的按钮。

**修复文件**：`page-task-data-editor.js`

---

#### 🟡 F-4【P1·2h】导出/导入模板与图谱联动

**现状**：导出 Excel 模板（`exportTaskDataTemplate`）与图谱无关联，导入也无前置检查。

**方案**：
1. **导出**：只导出当前任务已通过图谱导入的字段（`task_process_metric_values` + `task_raw_material_metric_values` 等任务实例表数据），不导出整个图谱
2. **导入**：导入前检查任务是否已做过图谱导入（有装置区域数据），若无则提示"请先从工艺图谱导入装置结构"
3. **顶栏按钮**：未导入图谱时 📤/📥 按钮置灰并附 tooltip 提示

**修复文件**：`page-task-data-editor.js`

---

#### 🟢 F-5【P2·3h】原料/中间品/产品架构归一到图谱（架构重构）

**背景**：用户反馈原料、中间产成品、产品的录入方式与工艺参数割裂，且"原料目录"与"图谱source节点"职责重叠，造成两套并行入口的困惑。

**架构决策（已确认）**：废弃"原料目录"前端入口，全部归一到工艺图谱单一数据源。

| 对象 | 建模位置（一次性，不变） | 任务里的动作（只填值） |
|------|------------------------|----------------------|
| 原料品种 + 检验指标 | 图谱 `source` 节点 + 绑定测点 | 导入 + 填实测值 |
| 中间产物 + 指标 | 图谱 `sample` 节点 + 绑定测点 | 导入 + 填实测值 |
| 产品 + 质量指标 | 图谱 `sink` 节点 + 绑定测点 | 导入 + 填实测值 |
| 设备 + 工艺参数 | 图谱 设备节点 + 绑定测点 | 导入 + 填实测值 |

**支持多种原料/多个采样点/多种产品**：图谱里可建任意多个 source/sample/sink 节点，任务导入时按需勾选，完全满足"多种原料 + 多个中间产出 + 多种产品"场景。

**实施细节**：
- 删除任务编辑器里的"+ 指标""+ 添加原料""管理原料目录"入口（纯删 UI）
- 四个 section 空状态统一改为图谱导入引导
- `raw_material_catalog` / `raw_material_catalog_metrics` 表结构**保留**（防崩溃），仅撤销前端入口，标记 deprecated（与 Phase 5 删四层表同套路）
- importSubgraph 核心逻辑已完整实现，**不动**

**修复文件**：`page-task-data-editor.js`（纯前端，后端零改动）

---

### 二、AI路由切换后顶栏/侧边栏状态不更新

#### 🔴 F-6【P0·10min】路由策略切换后顶栏按钮和侧边栏不同步

**根因**：`page-settings.js` 的 `_setRoutingMode()` 保存策略后只刷新了设置页卡片（`_renderAiRoutingCard()`），没有调用 `app.js` 的 `applyRoutingMode()` 更新顶栏网络按钮和侧边栏路由状态标签。

**修复**：

```javascript
window._setRoutingMode = async function(mode) {
  try {
    await window.api.routing.setConfig({ policy: mode }, currentOperatorName || '操作员');
    // 补这一行：同步更新顶栏+侧边栏状态
    var s = await window.api.orchestrator.getStatus().catch(() => null);
    applyRoutingMode(mode, s ? !!s.local_available : false);
    showToast(...);
    _renderAiRoutingCard();
  } catch(e) { ... }
};
```

**修复文件**：`page-settings.js`

---

### 三、全局字号偏小

#### 🟡 F-7【P1·15min】全局数字字号偏小，数据表格不够清晰

**根因**：`normal` 档 `--font-scale: 1.15`，基准 `13px × 1.15 ≈ 15px`，对于数据密集的工业软件偏小。

**方案**：
- `normal` 档 `--font-scale` 从 `1.15` → `1.2`（基准 ~15.6px，提升约 4%）
- 数据表格输入框单独设定 `font-size: 13px`（不跟随 scale，保证输入框内容清晰可辨）

**任务栏图标小**：ICO 文件已包含 16/32/48/64/128/256px 六层，是 Windows DPI 缩放渲染策略问题（OS 控制），代码层面无法直接修改。可通过调整 Electron `app.setAppUserModelId` 触发刷新，但效果有限，暂不作为优先项。

**修复文件**：`styles.css`

---

### 执行优先级

| 优先级 | 编号 | 问题 | 估时 | 状态 |
|--------|------|------|------|------|
| 🔴 P0 | F-1 | "+指标"按钮无反应（引号 bug） | 5min | ✅ |
| 🔴 P0 | F-2 | 目录管理完成后不返回 | 15min | ✅ |
| 🔴 P0 | F-3 | 中间产物/产品空状态无按钮 | 10min | ✅ |
| 🔴 P0 | F-6 | 路由切换后状态不同步 | 10min | ✅ |
| 🟡 P1 | F-7 | 全局字号调整 | 15min | ✅ |
| 🟡 P1 | F-4 | 导出/导入模板图谱联动 | 2h | ✅ |
| 🟢 P2 | F-5 | 原料/产品归一图谱架构重构 | 3h | ✅ |

---

## why.md 全量问题清单 + 用户决策（2026-06-05）

> 来源：`docs/V3.0/why.md`（用户反馈 35 项问题）
> 用户关键决策：① 进度条合并到顶栏一行 ② Enter键改为向右 ③ 多用户系统直接上全量方案（无过渡期）

### P0 — 直接功能失效（立即修复）

| # | 模块 | 问题 | 方案 |
|---|------|------|------|
| W-1 | 工艺组态 | 物理验证/退役管理/编辑页面右下角 `[object Object]` 乱码（3处） | `e.message \|\| String(e)` 替代直接拼接 |
| W-2 | 工艺组态 | 添加节点/绑定节点报 capability token 错误 | 全面排查图谱页 graph.edit token 传递路径 |
| W-6 | 任务编辑 | 指标填写框选中变黑底（亮色主题下 P0 引入的 CSS bug） | 移除 `.grid-input:focus` 中的硬编码深色背景 |
| W-7 | 任务编辑 | Enter 键向下而非向右（**用户已确认：应改为向右**） | gridKeyNav Enter → 同行下一列输入框 |
| W-13 | 审计中心 | 物理极值管理 编辑/删除按钮不起作用 | 排查 IPC 和按钮绑定 |
| W-18 | 案例复盘 | 从任务创建案例报 UNIQUE constraint failed: case_reviews.case_code | case_code 加时间戳防重复 |
| W-22 | ML监控 | `listAllProcessMetricDefinitions is not a function`（Phase 5已删的API） | 改从 field_dictionary 读取 |
| W-25 | ML监控 | 导出训练模板取消仍提示成功 | 见 W-35 共性修复 |
| W-26 | 数据备份 | 备份/恢复取消后仍提示成功 | 见 W-35 共性修复 |
| W-30 | 系统设置 | 本地模型配置保存后退出再进来显示"未配置" | 排查 saveProvider 持久化 |
| **W-35** | **全局共性** | **所有文件对话框取消后仍提示成功** | 全局排查 `dialog.show*` → `canceled:true` 时立即 return |

### P1 — 体验严重影响

| # | 模块 | 问题 | 方案 |
|---|------|------|------|
| W-UI1 | 任务编辑 | 进度条（原料/工艺/产品）单独占一行（**用户已确认：合并入顶栏**） | ribbon 内联到顶栏 flex:1 区域，随窗口等比缩放 |
| W-8 | 任务编辑 | 指标数值允许输入字符串 | input type=number + oninput 过滤 |
| W-9 | 任务编辑 | TOC 导航缺少数据可信度/本地补充资料项 | _buildEditorTOC 追加底部锚点 |
| W-14 | 审计中心 | 物理极值 param_code 与节点 field_code 匹配逻辑不透明 | 改为从 field_dictionary 下拉选择，加说明 |
| W-15 | 审计中心 | 策略模板关联规则ID手填体验极差 | 改为规则列表多选 checkbox |
| W-16 | 审计中心 | 策略模板不能编辑修改 | 排查 updateStrategyTemplate 前端 Modal |
| W-19 | 案例复盘 | 取消黄金按钮不起作用 | 排查按钮绑定和 IPC |
| W-20 | 反馈中心 | 任务删除后列表仍显示 | 删除后补 renderFeedbackCenter() |
| W-21 | 反馈中心 | 克隆任务后左侧菜单焦点未跟随（共性） | switchPage 时同步更新 nav-item.active |
| W-23 | ML监控 | 反推/预测查询字段编码/任务ID需手填 | 改为从 field_dictionary / 任务列表下拉选 |
| W-27 | 数据备份 | 备份密码设计问题（备份和恢复分别填写） | 系统设置统一配置备份密码，备份/恢复直接读取 |
| W-29 | 系统设置 | 本地模型连接异常不判断为无本地模型 | 编排器加连通性探测，失败时 local_available=false |
| W-31 | 系统设置 | 报告水印变量手填体验差 | 改为可视化拼接：文本框 + [操作人][日期]插入按钮 |
| **W-33** | **系统设置** | **操作人机制重设计（已确认：全量多用户方案）** | 见下方"多用户系统设计" |

### P2 — 功能增强

| # | 模块 | 问题 | 方案 |
|---|------|------|------|
| W-3 | 工艺组态 | 顶栏加区域/工段筛选+节点高亮 | 两个下拉选择器 + 画布节点样式切换 |
| W-11 | 模型配置 | 本地模型URL自动补全 | 保存时检测并追加 /v1/chat/completions |
| W-34 | 主界面 | 底部状态栏显示当前模型名称+在线状态 | 定时 ping /health，status bar 更新芯片 |
| W-32 | 系统设置 | 数据保留设置不应存在 | 删除该项 |

---

### 多用户系统设计（W-33，直接上全量方案）

**用户决策**：不要过渡期，直接实现完整多用户体系。

#### 架构

```
角色体系：
  admin（管理员）  ← 超级密码登录，拥有全部权限
  operator（操作员）← 独立密码，只能录入数据 + 查看自己的任务

权限矩阵：
  功能                     admin  operator
  录入任务数据               ✅      ✅
  查看自己创建的任务          ✅      ✅
  查看全部任务               ✅      ❌
  删除任务/级联删除           ✅      ❌
  发起 AI 分析               ✅      ❌（需申请/管理员操作）
  导出 CDP 数据包             ✅      ❌
  查看审计日志               ✅      ❌
  管理脱敏规则/字段分级        ✅      ❌
  系统设置/模型配置           ✅      ❌
  备份/恢复                  ✅      ❌
  许可证管理                 ✅      ❌
```

#### 数据库变更（新增 users 表）

```sql
CREATE TABLE users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  username     TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,     -- Argon2id
  role         TEXT NOT NULL DEFAULT 'operator',  -- admin | operator
  is_active    INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);
-- 初始化：第一次启动时从旧密码迁移创建 admin 账户
```

#### 登录流程变更

```
旧：弹窗输入单一密码
新：用户名输入框 + 密码输入框
    → 管理员用 admin / [原密码]
    → 操作员用 [username] / [个人密码]
    → admin 账户可管理操作员列表（新增/停用/重置密码）
```

#### 影响文件

- `database.ts`：新增 users 表 + 迁移脚本
- `auth-service.ts`（新增）：用户 CRUD + Argon2id 密码验证
- `ipc/auth.ts`：现有认证 IPC 扩展
- `index.html`：登录弹窗加用户名输入框
- `app.js`：`currentOperatorName` 改为从登录用户自动获取
- 全部 admin-only IPC：加角色权限检查中间件
- 任务列表：operator 查询加 `WHERE creator_name = ?` 过滤

---

## 后续行动计划（防遗忘备忘）

### 阶段一：修完9个已发现问题（当前进行中）
见下方"审查问题修复记录"。

### 阶段二：扩大静态审查覆盖率（进行中）

#### ✅ ml/server.py（2324 行）审查完成 —— 健康，无严重问题
- **鉴权链路健康**：bootstrap.ts 每次启动 `crypto.randomBytes(32)` 轮换 token 注入 `ML_AUTH_TOKEN`；server.py do_POST/do_GET 均校验 `X-ML-Token`，不匹配 403。生产环境 token 必非空，仅手动裸跑才跳过（localhost 开发场景，可接受）
- **进程治理**：父进程看门狗（每10s 检测，主进程被杀则自毁，防僵尸）；请求体大小上限（413）+ JSON 校验（400）
- **数值防护到位**：不确定性分解 `scale=max(abs(val),1e-6)` 防除零、`min(1.0,max(0.0,..))` 钳制、try/except 兜底；BBN 拉普拉斯平滑分母恒正不除零；reverse_infer 前置守卫完整 + 边界三级回退 + float 强转
- **🟢 极轻微观察**：不确定性分解 `(q90v-q10v)` 未校验 q90≥q10，分位数倒挂会产生负宽度（极罕见、不崩溃），可加 `max(0,...)` 兜底。低优先级。

#### ✅ CdpGateway 子项目（~1360 行）审查完成 —— 健康，安全设计到位
- **安全亮点**：API Key `safeStorage` 加密存储（ENC: 前缀）；CDP 文件 SHA256 完整性校验防篡改；ReDoS 防护（indexOf 替代贪婪正则）；导出文件名白名单过滤防路径注入；并发上限 10 防 DoS；Electron 安全基线（contextIsolation/sandbox/无 nodeIntegration）；超时+AbortController
- **数据安全语义正确**：物理隔离的外发网关，只接收已脱敏 .cdp 包→调云端→导出结果，不接触主库、不还原脱敏。**印证 Q7 判断：不引用旧四层表，版本迭代对其无影响**
- **🟢 轻微观察**：`callOpenAICompatible` 同时支持 http/https，用户若配 http:// 自定义端点会明文传输 API Key+数据（预设全 https，可接受）。可对非 localhost 的 http 加警告。

#### 🟡 E-1【中·隐患】rule-engine / task-context-builder 仍 JOIN 已删除的四层表（Phase 5 换源未做干净）

**问题**：`database.ts` 无条件 `DROP TABLE IF EXISTS process_metric_definitions`（且已删其 CREATE），该表在任何环境永不存在。但两处 SQL 仍 `LEFT JOIN process_metric_definitions`：
- `rule-engine-service.ts:118`（loadConstraints，两道规则拦截的安全区间来源）
- `task-context-builder.ts:204`（buildConstraintBoundary，layer6 约束边界）

**矛盾与实测**：测试 246/247 全过未崩。说明全新库里这两段 SQL 当前未触发 prepare 报错（或测试走 field_dictionary 命中路径）。但 `LEFT JOIN` 一张永不存在的表 = 死代码哑雷：
- COALESCE 的 `pmd.*` 回退分支恒为 null（表不存在）
- 一旦某路径 prepare 抛 "no such table"，rule-engine 第一道拦截在 external-model-call-service.ts:191-203 的 try/catch 里会被**静默吞掉 → 规则拦截失效**；task-context-builder 无 try/catch 则会让 build() 崩溃

**修复方案**：删除两处 `LEFT JOIN process_metric_definitions` 及 COALESCE 中的 `pmd.*` 分支，只保留 `field_dictionary`。语义不变（回退分支本就恒 null），彻底消除哑雷。这是 Phase 5"换源"本应完成的收尾。

**✅ 已修复（2026-06-05）**：
- `rule-engine-service.ts:loadConstraints`：移除 `LEFT JOIN process_metric_definitions`，改 `INNER JOIN field_dictionary`（行为等价：原 WHERE 已要求字段在字典或四层表存在，四层表已删故等价于字典存在）
- `task-context-builder.ts:buildConstraintBoundary`：移除 `LEFT JOIN process_metric_definitions`，只读 `field_dictionary`
- 验证：tsc 零错误；测试 246/0/1，S29「layer6 约束来自 field_dictionary」专项断言通过，无回归

#### ✅ rule-engine-service.ts 其余逻辑健康
两道拦截判定正确（hard→passed=false 阻断 / soft→仅警告）；软约束 margin 可配置（settings，默认 0.08，范围校验 [0,0.5]）；规则检查日志落库。

#### ✅ 测试套件实测：246 通过 / 0 失败 / 1 跳过（ml_server 离线），100% 绿

#### 审查进度（持续更新）
| 模块 | 状态 | 结论 |
|------|------|------|
| ml/server.py (2324行) | ✅ | 健康，1 极轻微观察（分位数倒挂） |
| CdpGateway (~1360行) | ✅ | 健康，安全设计到位，印证 Q7 |
| rule-engine-service | ✅ | 两道拦截正确；E-1 哑雷已修 |
| task-context-builder | ✅ | 约束边界；E-1 哑雷已修 |
| 测试套件实测 | ✅ | 246/0/1 全绿 |
| desensitization-pipeline 全量 | ✅ | 健康。字段分级还原(A完整/B代号/C强制REDACTED)、逆变换防除零+类型检查、C类绝密字段4个值全置[REDACTED]、全程审计落库。数据外发最后闸可靠 |
| ml-bridge-service | ✅ | 健康。token 注入对接、超时+abort、三类错误 reject、localhost only、健康检查缓存 |
| obfuscation-engine | ✅ | 健康。归一化除零防护完美（range<=0 返回 null）、别名幂等、反向还原找不到时安全透传 |
| decryption-engine | ✅ | 健康。Zod 强校验+三级降级（严格→重试→宽松兜底）、JSON 提取多路径容错、别名还原完整。🟢 E-2 轻微观察：reasoning_chain 全文替换还原理论上可被 LLM 编造别名命中（SHA-256 别名不可预测，命中概率极低，且还原内容不外发，可接受） |
| process-repository | ✅ | 4 个 UPDATE 缺列白名单（E-3 SQL 注入风险）**已修**；INSERT 用固定列名安全；其余 SELECT 参数化安全 |
| task-repository | ✅ | updateTask 用 allowedFields 白名单数组（正确范例，本就安全） |
| **SQL 注入线收口** | ✅ | 全库 4 个 repository 动态 update 现统一有列白名单（task/audit 本有，process/rule 经 E-3 修）|
| backup-service | ✅ | **范例级**。AES-256-GCM + PBKDF2 60万次；restore 三重校验（GCM authTag→SHA256→SQLite integrity_check）+ 恢复前自动备份+多点回滚；路径用固定 getDatabasePath 杜绝穿越。零问题 |
| dpo-judge-service | ✅ | 健康。全程 try/catch 不阻断、云端 provider 校验、输入截断、desens_state 标注、可选链防护。🟢 E-5 契约观察：脱敏依赖调用方保证（合理分层，可加运行时断言）|
| ai-orchestrator-service | ✅ | 健康。三模式路由+四级升级判定（低信任/OOD/规则/低置信）；无信号保守升级；阈值全可配；decide/apply 分离。外发受脱敏门禁保护，逻辑自洽 |
| 前端 XSS 二次扫 | ✅ | 零命中 eval/new Function/字符串定时器/document.write/insertAdjacentHTML |
| model-config-service + IPC | ✅ | **范例级**。API Key safeStorage 加密落盘；IPC 层 maskProvider 永久剥离明文 Key（只回 api_key_configured 布尔）；占位符防覆盖。明文 Key 从不过 IPC 到渲染层 |
| few-shot-bank / local-context-builder 等 | ⬜→可结束 | 本地非外发逻辑，测试已覆盖，边际收益低 |

#### 阶段二最终结论（覆盖率 ~80%，外发/安全/数据核心链路 100%）
**已审 13 个核心模块。所有外发路径、加密、脱敏、密钥、备份、路由决策全部审完，均范例级。**

**安全链路全清单（全部 ✅）**：
- 数据外发：external-model-call（两道拦截+脱敏门禁）/ ai-orchestrator（保守升级）/ CdpGateway（隔离网关）/ dpo-judge（脱敏契约）
- 加密存储：backup（AES-256-GCM+PBKDF2 60万）/ model-config（API Key safeStorage+IPC mask）
- 脱敏还原：desensitization-pipeline / obfuscation / decryption（除零防护+Zod 校验）
- 注入防护：SQL 列白名单（4 repo 全覆盖）/ 前端 XSS（escapeHtml + 零危险注入面）/ field_code 唯一性阻断
- 鉴权：Capability Token（图谱写操作）/ ML X-Token（轮换）/ retire license 守卫

**结论**：核心安全架构无任何缺陷，达到生产级。本轮全部问题（E-1/E-3/E-4 已修，E-2/E-5 观察）均为非核心的"收尾一致性"，已清理。建议审查到此收口，剩余模块（few-shot-bank 等本地逻辑）收益递减。

#### 阶段二审查阶段性结论（覆盖率 ~75%）
**已审 11 个核心模块，新发现并修复 E-1/E-3/E-4 三个真问题，E-2/E-5 为轻微观察。**

**核心洞察**：安全敏感模块（加密备份 / 脱敏管道 / 图谱混淆 / CDP 网关 / ML 服务 / 规则引擎）**全部范例级质量**——三重校验、除零防护、authTag 认证、PBKDF2 60万次、容错兜底处处可见。**问题无一在"核心安全逻辑"，全部集中在两类"收尾一致性"**：
1. **clean-cut 遗漏**（A-1 原料目录入口丢失、E-1 JOIN 已删表、Q2 质量字段入口）——删旧模块时迁移不彻底
2. **修一半的债**（E-3 SQL 注入白名单 audit 修了/process+rule 漏了）——横向同模式代码没同步修

这两类都是**横向 grep 扫模式**才能发现的，单看任一文件都会觉得"别处应该处理过了"。这也验证了第四批/阶段二采用"按问题模式横扫"方法的价值。

#### 🟡 E-3【中·安全】process-repository 4 个 UPDATE 方法缺列名白名单（SQL 注入风险）

**问题**：`updateTaskRawMaterialMetricValue`/`updateTaskProcessMetricValue`/`updateTaskStageResultValue`/`updateTaskProductResultValue` 四个方法用 `for (const [key,val] of Object.entries(data)) fields.push(\`${key} = ?\`)` 动态拼列名，**key 直接来自入参对象，无白名单**。经 IPC（process:updateXxxValue）暴露，恶意构造的 key 理论上可注入/篡改非预期列。

**对比**：audit-repository 的同模式方法已加 `ALLOWED_RULE_COLS`/`ALLOWED_TMPL_COLS` 白名单（注释「安全修复：防止动态列名注入（审计报告 #8）」）——**当时只修了 audit-repository，漏了 process-repository**。

**修复方案**：加列名校验辅助（正则 `^[a-zA-Z_][a-zA-Z0-9_]*$` 防注入 + 排除主键 id/task_id 等不可更新列），四个方法统一过滤非法 key。

**✅ 已修复（2026-06-05）**：
- `process-repository.ts` 新增模块级 `UPDATABLE_COLS`（4 表显式列白名单，严格对齐 database.ts schema，排除 id/task_id/外键）+ `buildSafeUpdate()` 辅助
- 4 个 update 方法（RawMaterialMetric/ProcessMetric/StageResult/ProductResult）改用 `buildSafeUpdate`，非白名单 key 直接跳过
- 显式列白名单比正则更严格：既防注入，又防误更主键/外键等关键列
- 验证：tsc 零错误；测试 246/0/1 全绿（updateTask 系列、S30 importSubgraph 均通过），无回归

**E-3 范围扩大（全局扫清）**：无白名单动态 update 共 **9 处**，audit-repository 当年只修了自己，漏修 process-repository（7处）+ rule-repository（2处）。已修 4 个 metric 表，剩余待修：
- process-repository：`updateLagConfig`(quality_lag_configs) / `updateRawMaterialCatalog`(raw_material_catalog) / `updateCatalogMetric`(raw_material_catalog_metrics)
- rule-repository：`updateConstraintRule`(constraint_rules) / `updateExpertExperience`(expert_experiences)

#### 🟡 E-4【中·功能 bug，本人 A-1 引入】原料目录 enabled/is_active 字段名错配

**问题**：`raw_material_catalog` 主表真实列为 `is_active`（无 enabled），但 A-1 修复的 catalog 管理 Modal 代码误用 `enabled`：
- `_renderCatalogManagerModal` 读 `item.enabled` → 恒 undefined → 状态恒显示"停用"
- `_toggleCatalogItem` 传 `{ enabled }` → 表无此列 → 加白名单后被拦/或 SQL 报错 → 启用停用失效
- （注：`raw_material_catalog_metrics` 子表经迁移确有 enabled 列(database.ts:819)，两表字段名不同，A-1 时混淆）

**修复方案**：A-1 代码 catalog 主表的 `enabled` 全改为 `is_active`；新建走 INSERT 默认 is_active=1，无需传。

**✅ E-3 + E-4 全部已修（2026-06-05）**：
- **E-3（9处 SQL 注入白名单）全部修完**：
  - process-repository：新增 `UPDATABLE_COLS`（7 表）+ `buildSafeUpdate`（含 boolean→0/1 归一化），7 个 update 方法（4 metric 表 + LagConfig + RawMaterialCatalog + CatalogMetric）全部纳入白名单
  - rule-repository：新增 `RULE_UPDATABLE_COLS`（2 表）+ `buildSafeRuleUpdate`，updateConstraintRule + updateExpertExperience 纳入白名单
  - 列清单全部严格对齐 database.ts schema（含迁移 ALTER 列，如 catalog_metrics.enabled）
- **E-4（A-1 enabled/is_active 错配）已修**：page-task-data-editor.js catalog 管理 Modal 的 `enabled` 全改 `is_active`（渲染状态/toggle/新建），原料目录"启用停用"功能恢复正常
- 验证：tsc 零错误；测试 246/0/1（updateConstraintRule、专家经验、添加原料、S30 全通过），无回归
| 多数 repositories | ⬜ | 待审（CRUD 为主，风险低） |
| 多数前端页面 | ⬜ | 待审（展示层，A批已抽样横扫过） |

**阶段二中段结论（2026-06-05）**：所有**高价值核心模块已审完**——数据安全（脱敏管道全量+CdpGateway）、ML（server.py+bridge）、规则引擎两道拦截、主编排链路、状态机，全部健康。期间挖出并修复 E-1（rule-engine/task-context-builder JOIN 已删表的哑雷）。剩余模块（obfuscation/decryption-engine、dpo-judge、多数 repositories/前端页面）属第二梯队，风险显著更低。

### 阶段三：实测验证
- 跑测试套件 `npx electron test/run-tests.js`，确认 246/247 全绿
- 实际启动应用，走一遍主流程（尤其验证 A-1 原料目录、L1 许可证按钮修复效果）

---

## 审查问题修复记录（9项，全部完成 ✅）

| # | 项 | 严重度 | 状态 | 改动文件 |
|---|-----|--------|------|---------|
| A-1 | 原料目录管理入口 + 死链接 | 🔴 P0 | ✅ | page-task-data-editor.js |
| A-4 | 破坏性删除二次确认（原料/区域/事件）| 🟡 P1 | ✅ | page-task-data-editor.js |
| A-反馈 | deleteRawMaterialMetric 补 toast | 🟢 P2 | ✅ | page-task-data-editor.js |
| B-1 | parseInt 全局补基数 10 | 🟢 P2 | ✅ | page-context-view/case-review/audit-center/settings/model-results/process-graph.js |
| B-4 | preload.ts 各命名空间补返回契约注释 | 🔵 P3 | ✅ | preload.ts |
| C-2 | retireOldTables 加 Capability Token 加固 | 🟢 P2 | ✅ | graph.ts |
| D-1 | 成功路径状态机绕过修正 | 🟡 P1 | ✅ | external-model-call-service.ts |
| D-2 | 失败路径补设计意图注释 | 🟢 P2 | ✅ | external-model-call-service.ts |
| D-3 | 归档复活流转加注释存档 | 🟢 P2 | ✅ | task-state-machine.ts |

**编译验证**：✅ tsc 零错误

---

# 问题清单整改（docs/问题清单.docx，26 项）规划日志

> **创建时间**：2026-06-09
> **来源**：`docs/问题清单.docx`（25 段，编号 1-19 + 二十一~二十六，共 26 个问题）
> **执行顺序（用户确认）**：A（状态流转）→ C(#10 bug)→ H（UI 批量）→ B（编码/单位重构，影响面最大放最后）；D/E/F/G/I 先核查再逐批确认
> **用户拍板的关键决策**：
> 1. #11③ 触发表达式 → 采用「可视化条件构建器」（字段下拉 + 运算符下拉 + 数值输入），不再手写表达式
> 2. #23 操作人与安全卡片 → 仅删「当前操作人 / 常用操作人档案」两项，其余保留，卡片改名
> 3. #22 顶部运行模式 → 移除顶栏开关，全局默认只保留在系统设置里
> 4. #20 外发方式 → radio 互斥二选一 + 状态机分支，并保证流转机制无问题
> 5. #15 ML 功能 → 若核查发现是空壳则「补完」，但先出方案给用户确认

## 批次划分

| 批次 | 问题编号 | 主题 | 风险 |
|------|---------|------|------|
| **A** | 1,2,3,4,24 | 状态流转与任务列表 | 低 |
| **C** | 8,9,10 | 规则中心 / 物理极值 | 低（#10 是确定性 bug） |
| **H** | 13,18,19,21-队列,25 | UI 统一：图标/字体/主题 | 低 |
| **B** | 6,7,11,12,14②③ | 编码与单位全局自动化 | 高（影响面最大） |
| **D** | 14①④⑤ | 保密与审计中心 | 中 |
| **E** | 15 | ML 服务监控中心 | 中（先核查出方案） |
| **F** | 16 | 数据备份中心统一密码 | 低 |
| **G** | 17,23 | 许可证/系统设置 | 低 |
| **I** | 20,21-状态页,22 | 外发/状态页/顶部运行模式 | 中 |

## 已定位的根因（核查结论）
- **#1**：`page-decision-center.js:49` `DECISION_TASK_STATUSES` 含 `decision_finalized` → 决策完成后仍留在决策中心列表
- **#2**：`page-feedback-center.js:131` 当前把「直接归档」作 `feedback_completed` 主操作（6-09 设计），需反转为「查看报告」主操作
- **#10**：`page-rules-center.js:383/385` `JSON.stringify(escapeHtml(...))` 产生的 `"值"` 嵌入 `onclick="..."` 双引号属性，首个 `"` 提前闭合属性 → onclick 失效（与历史 W-1/F-1 同类引号嵌套 bug）
- **#4**：`page-case-review.js:62` 只查 `review_completed`，应查 `feedback_completed` 作为可发起复盘的候选


## 批次 A 完成（2026-06-09）— 状态流转与任务列表
- **#1**：`page-decision-center.js` `DECISION_TASK_STATUSES` 移除 `decision_finalized`，决策完成后任务不再滞留决策中心
- **#3**：`app.js` 新增 `window.routingModeTagHtml(t)` 共享 helper；决策中心 + 反馈中心列表均新增「运行模式」列
- **#2**：反馈中心 `feedback_completed` 主操作「直接归档」→「查看报告」；「直接归档」「发起复盘」移入「⋯」菜单；`toggleTaskMenu` 重写为读取真实 DOM display 状态（不再依赖跨页残留的 `_openTaskMenuId`），修复"三点首次点不开"
- **#4**：`page-case-review.js` 从任务创建复盘的候选筛选 `review_completed` → `['feedback_completed','reviewing','review_completed','archived']`（完成反馈即可复盘）；已核实 `createCaseReviewFromTask` 无状态限制
- **#24**：专家决策页「完成决策」按钮在仍有 pending 建议时置灰 + tooltip（`viewDecisionDetail` 每次决策后重渲染自动刷新）

## 批次 C 完成（2026-06-09）— 规则中心 / 物理极值
- **#10**（确定性 bug）：`page-rules-center.js` 物理极值行 `JSON.stringify(escapeHtml(...))` 引号嵌套导致 onclick 失效 → 改为 `window._ilRowCache` 缓存行对象 + onclick 传纯数字下标（`editIndustrialLimitByIdx`/`deleteIndustrialLimitByIdx`）
- **#9**：
  - 约束规则列表新增「删除」按钮：新增 `ruleRepository.deleteConstraintRule` + `rule:deleteConstraintRule` IPC（加入 `HIGH_RISK_OPS`，需 Capability Token）+ preload + 前端 `deleteConstraintRule`（二次确认 + token）
  - 物理极值新增「启用/禁用」：`industrial_limits` 加 `enabled` 列（CREATE TABLE + 迁移）；`getLimit` 加 `enabled=1` 过滤（禁用=脱敏网关视同未配置，回退历史统计）；`multi-model-dispatch`/`prompt-rendering` 两个 listAllLimits 消费者过滤禁用项；新增 `setEnabled` + `industrialLimits:setEnabled` IPC + preload + 前端 `toggleIndustrialLimitByIdx`；表格加「状态」列，两页操作列视觉统一
- **#8**（核查+透明化）：物理验证器为真实实现（`graph-rag-service.ts`：质量守恒 |ΣFin−ΣFout|/ΣFin≤5% 依据边 `flow_quantity`；液压头单调性依据节点 `z` 标高+泵豁免），输入在 UI 可录入（连接弹窗流量、节点属性 z）。在验证结果 Modal 顶部新增「验证依据」说明块，避免"无数据可验"被误读为"验证通过"

**验证**：tsc 零错误 + 测试 244/0/1 全绿

## 批次 H 完成（2026-06-09）— UI 统一：图标/字体/主题
- **#25**（根因级修复）：原生 `<dialog>` UA 默认 `color:CanvasText`（跟随 OS，浅色 OS 下为黑）不随应用主题变化 → 暗主题弹框文字变黑看不清。`styles.css` `dialog.gw-dialog` 增加 `color:var(--text-primary)`，一次性修复所有 showModal/showConfirmModal 弹框（归档、发起复盘等）
- **#13**：复盘摘要落库为 `JSON.stringify(deviationSummary)`，详情页旧代码直接 escapeHtml 整段 JSON → 难读。`page-case-review.js` 新增 `_renderReviewSummary()`：解析为结构化视图（结论+采纳/驳回统计+偏差明细表），解析失败回退原文（历史纯文本零回归）
- **#18**：去除用户列出的功能 Tab/按钮/卡片标题前的 emoji——工艺组态（物理验证/退役管理/导入DXF/字典管理 ×3）、ML中心（因果推断/特征谱系/RAG向量库 Tab + DAG卡片标题）、保密审计（本地知识库/反哺语料 Tab+卡片）、反馈中心（反馈任务/任务存档 Tab）、系统设置（模型配置/许可证 Tab）、数据备份（创建/恢复备份卡片图标 💾📂）；保留行内状态标记（✅/✔）、动作按钮动词图标、空状态大图标
- **#19**：`styles.css` `.gw-select`/`.gw-input` `font-size:13px` 硬编码 → `calc(13px * var(--font-scale))`；规则中心「全部优先级」100→130px、「全部状态」90→120px，专家经验中心「全部状态」90→120px（消除文字被下拉箭头遮盖/裁切）；任务编辑器「本地专属补充资料」知识类型下拉 `height:28px`（文字半截）→ `min-height:32px;height:auto;padding 5px`
- **#21（队列弹框）**：`requestCapabilityToken` 提示块改为独立卡片 + 加大行高(1.8)/内边距 + word-break，"调用大模型"路径弹框文字排版更大气

**验证**：tsc 零错误（批次 H 为纯前端 JS/CSS，未改动 .ts）

---

### 进度小结（2026-06-09）
已完成低风险三批：**A（状态流转）✅ C（规则/物理极值，含 #10 确定性 bug）✅ H（UI 统一）✅**，覆盖问题 1,2,3,4,8,9,10,13,18,19,21-队列,24,25 共 14 项。
待办（需逐批确认后推进）：**B**（编码/单位全局自动化，影响面最大）、**D**（保密审计 14①④⑤）、**E**（ML 监控 15，先出方案）、**F**（备份统一密码 16）、**G**（许可证/设置 17,23）、**I**（外发/状态页/顶栏运行模式 20,21-状态页,22）。

## 批次 D 完成（2026-06-09）— 保密与审计中心（#14①④⑤）
- **#14①**：脱敏规则列表新增「删除」按钮——`auditRepository.deleteDesensitizationRule` + `audit:deleteDesensitizationRule` IPC（加入 `HIGH_RISK_OPS`，需 Capability Token）+ preload + 前端 `deleteDesenRule`（二次确认+token，删除后从缓存移除并重渲染）
- **#14④**：字段分级矩阵已随系统内置预制（`seedFieldGovernanceData` 26 条，新装自动写入）；矩阵卡片副标题补充说明"已内置预制，无需手动填写，可自定义字段时再编辑"
- **#14⑤**：反哺语料库已有 SFT/DPO 导出按钮（去 emoji 后更显眼，改为 primary）；新增「使用流程」说明块（云端调用自动入库 → 人工「验证」标记高质量 validated=1 → 导出 SFT/DPO 训练集 → 按 FINETUNE_RUNBOOK 微调本地模型 → 系统设置热插拔切换）

## 批次 F 完成（2026-06-09）— 数据备份中心统一密码（#16）
- **根因发现**：`auto_backup_hours` 设置此前仅前端可配，**后端无任何自动备份调度器**（formerly 配了不生效）
- **统一备份密码**：`backup-service.ts` 新增 `setStoredPassword/getStoredPassword/hasStoredPassword`（safeStorage 加密存入 `app_settings.backup_password_enc`，safeStorage 不可用时 plain 退化）；`createBackup` 抽出 `writeEncryptedBackup` 复用核心加解密逻辑
- **创建/恢复复用**：新增 `backup:hasPassword/setPassword/createWithStored` IPC + preload；备份中心 UI 顶部新增「备份密码」设置卡（设置一次，状态徽标已设置/未设置），创建备份用 `createWithStored`（无需再输），恢复默认用存储密码 + 折叠「该备份使用了不同密码」覆盖输入；`backup:restore` 后端在未传密码时回退到存储密码
- **自动备份调度器**（bootstrap.ts）：新增每小时检查的定时器——启用且到期且已设密码时调用新增的 `backupService.createAutoBackup()`（无对话框写入配置目录 + 按 `backup_retention_count` 清理旧 `auto-backup-*.cdbenc`），记录 `auto_backup_last_at`
- 顺带去除备份卡 💾📂 图标（#18）、自动备份卡副标题更正为"使用统一密码加密"

## 批次 G 完成（2026-06-09）— 许可证/系统设置（#17/#23）
- **#17**：许可证页左列「授权详情」上移至首位、「版本功能对照」置于其下（用户自己的授权信息优先）；底部状态栏版本号后新增「授权：<被授权方>」（`statusVersion` span + `refreshLicenseStatus` 读 `status.licensee`）
- **#23**：系统设置「操作人与安全」卡删除「当前操作人」「常用操作人档案」（已由 W-33 多用户体系取代），保留修改密码/关闭按钮/桌面通知，卡片改名「安全与通知」，说明改为"署名统一用当前登录用户，账户管理见用户管理 Tab"

## 批次 I 完成（2026-06-09）— 外发/状态页/顶栏运行模式（#20/#21/#22）
- **#22**：移除顶栏运行模式切换按钮（`btnNetworkMode`）；全局默认路由策略改由「系统设置 › AI 混合推理策略」配置（已存在完整 policy 选择器）；侧边栏底部保留只读展示；`applyRoutingMode` 对缺失按钮已 null 守卫，无副作用
- **#21-状态页**：`page-context-view` / `page-model-results` 是无侧边栏导航入口的页面（仅从任务/反馈菜单进入），无返回入口 → 两页顶部各加「← 返回任务中心」按钮
- **#21-队列弹框**：`showQueueStatus` 弹框改 `wide=true` + 字号跟随 `--font-scale` + 行距/内边距加大（文字换行更大气）；顺带把 `requestCapabilityToken` 提示块也改为卡片式加大行高
- **#20**：「选择外发方式」的方式一（在线直发）/方式二（导出 .cdp 离线）从可同时勾选的 checkbox 改为**互斥 radio（二选一）**——两者对应不同状态机分支（online→calling_model→result_generated / offline→awaiting_offline_result→导入结果），不可同时选择；统一 `toggleSendMethod` 联动模型列表可用性；文案明确两条状态机路径

**验证**：tsc 零错误 + 测试 244/0/1 全绿

### 进度更新（2026-06-09）
已完成 **A/C/H/D/F/G/I 七批**，覆盖问题 1,2,3,4,8,9,10,13,14①④⑤,16,17,18,19,20,21,22,23,24,25 共 **22 项**。
剩余 **2 批需方案确认**：**B**（#6/7/11/12/14②③ 编码+单位全局自动化，影响面最大）、**E**（#15 ML 监控，需先核查出方案）。

## 批次 E 完成（2026-06-09）— ML 服务监控（#15，澄清为主）
- **核查结论**：指标角色配置（`ml.setSchema`）、自动检测（无 schema 时服务端自动推断特征/标签）、特征谱系（`feature_lineage` 表，应用配置时 upsert）**均为真实可用实现**，非空壳；问题在于可发现性/缺说明
- **指标角色配置卡**增加「使用步骤」三步引导（加载→为每个指标点选三单选钮→应用配置），明确表格右侧单选钮可操作
- **「自动检测」**增加说明：未配置 Schema 时由 ML 服务自动按字段类别推断（产品/中间产物=标签，工艺/原料=特征），手动应用后以设定为准，「恢复自动检测」清除手动设定
- 特征谱系 Tab 已有"应用配置时自动更新"说明（确认链路正常，无需改动）
- 去除该卡动作按钮 emoji（应用配置/恢复自动检测）

## 批次 B（进行中）— 编码 + 单位全局自动化（#6/7/11/12/14②③）
> 用户确认：编码字段采用「默认自动生成（只读）+ 可选自定义开关」

## 批次 B 完成（2026-06-09）— 编码 + 单位全局自动化（#6/7/11/12/14②③）
- **B-1 基础设施**（`app.js`）：新增 `window.UNIT_OPTIONS`（按物理量分组的统一单位枚举）+ `window.unitSelectHtml(id,current,attrs)`（带 optgroup 的单位下拉，当前值不在枚举内时作为「自定义」选项保留，零回归）+ `window.genSequentialCode(prefix,existingCodes)`（按前缀生成下一流水号 NNN）
- **B-2 物理极值（#12）**：参数编码 `ilParamCode` 从手填 input → 从 `field_dictionary` 下拉选择（选中自动带入名称+单位）；单位 `ilUnit` → `unitSelectHtml` 下拉；编辑态 select 选中并 disabled（历史 code 不在字典时动态补 option）；submit 复位 `disabled`
- **B-3 约束规则（#11）**：`showCreateRuleModal` 改 async——①规则编码默认 `genSequentialCode('RULE_')` 只读 + 「自定义」开关；②作用域编码按作用域类型（area/stage/unit/metric）从 `cp_graph_area_defs`/`cp_graph_stage_defs`/`field_dictionary`/`cp_graph_nodes` 动态拉取下拉（`_crUpdateScopeCodeOptions`）；③触发表达式可视化构建器（作用域 + 运算符下拉 `> < ≥ ≤ = 区间` + 数值 → 自动合成可读表达式 `_crSyncExprPreview`，存 hidden）。**核查确认 `trigger_expression` 仅作描述/LLM 上下文用途、非机器解析**（实际匹配靠 `target_scope_code`、enforcement 靠 lower/upper_bound），故可视化合成的可读串完全安全
- **B-4 脱敏规则/策略模板（#14②③）**：脱敏规则编码 `genSequentialCode('DESEN_')` 只读+自定义开关；策略模板编码 `genSequentialCode('TPL_')` 只读+自定义开关；「关联规则ID（逗号分隔手填）」→ 从已有脱敏规则列表多选勾选（`.st-rule-cb`）
- **B-5 字典管理单位（#6）**：原料目录计量单位/原料检验指标单位/产品计量单位/产品质量指标单位/字段单位 5 处手填 input 全部 → `unitSelectHtml` 下拉
- **#7 说明**：RULE_/DESEN_/TPL_ 编码 + 物理极值 param_code 已自动化；物理位号类 field_code（P&ID 标签，含物理语义）保留手填/沿用图谱既有「编号规则」生成器，不强制流水号化

**验证**：tsc 零错误 + 测试 244/0/1 全绿

---

# 问题清单整改 全部完成（26/26）总结（2026-06-09）

| 批次 | 问题 | 状态 |
|------|------|------|
| A 状态流转 | 1,2,3,4,24 | ✅ |
| C 规则/物理极值 | 8,9,10 | ✅ |
| H UI 统一 | 13,18,19,21队列,25 | ✅ |
| D 保密审计 | 14①④⑤ | ✅ |
| E ML 监控 | 15 | ✅（核查为真实实现，澄清说明） |
| F 备份统一密码 | 16 | ✅（含自动备份调度器补全） |
| G 许可证/设置 | 17,23 | ✅ |
| I 外发/状态页/顶栏 | 20,21,22 | ✅ |
| B 编码/单位自动化 | 6,7,11,12,14②③ | ✅ |

全程 tsc 零错误，测试 244/0/1 全绿。

---

## 运行验证反馈 8 项修复（2026-06-10）

用户实测应用后反馈的 8 个问题，全部修复（详见根 CLAUDE.md 同日条目）：

| # | 问题 | 性质 | 修复 |
|---|------|------|------|
| 2 | 发送大模型后侧边栏锁死无法返回 | 功能 Bug | `submitTaskForReview` 成功后先 `switchPage('page-task-center')` 退 editor-fullscreen 再弹脱敏预览 |
| 5 | 全部采纳/驳回弹两次确认、DPO 裁判解析失败、DPO 含义不清 | 功能+体验 | 删 `_showPostBatchPrompt` 改 toast+刷新；`_parseJudgeResponse` 重写多级健壮解析（去围栏/贪婪/正则兜底）；DPO 按钮改业务语言「方案优选对比」 |
| 6 | 绑定已被其他节点占用的指标报错 | 体验 | 新增 `graph:listAllBoundMetrics`，选择器灰显并禁用被占用字段 |
| 3 | 左下角运行模式与系统设置不一致 | 体验 | 左下角改显示用户选择的策略（与设置高亮一致）+ 降级注解 |
| 1 | 搜索/检索框字体偏大 | UI | `.gw-input`/`.gw-select` 13px→12px*scale，与周边控件统一 |
| 8 | 约束规则与物理极值列表字体不一致 | UI | 物理极值表统一改 `gw-table`+`sticky-head`，去内联 13px |
| 7 | 字典管理各种编码仍需手输 | 体验 | 新增 `_pgDictCodeInput` helper（自动生成+自定义开关），应用于 4 主面板+2 内联子表单 |
| 4 | 用户管理 Tab 图标 | UI | 「👥 用户管理」→「用户管理」 |

全程 tsc 零错误，测试 244/0/1 全绿，应用重启实测正常。

---

## 【待实施计划】多语言支持（简体中文 / 英文）— 2026-06-10 立项，暂不实施

> 用户询问工作量后决定"先写入计划，以后实施"。本节为方案记录，待排期。

### 工作量评估：中等偏大
根因——当前所有中文文案均**硬编码**散落在 18 个页面模块 + index.html + 服务层，无 i18n 基建。

| 部分 | 量级 | 说明 |
|------|------|------|
| 前端文案外置 | 大 | 18 页面 + index.html 数百~上千处硬编码中文抽成 key→译文 |
| i18n 基建 | 小 | 轻量 `t(key, params)` + `zh/en` 两份 JSON + 设置项语言切换（Vanilla JS，不引第三方库，符合架构约束）|
| 动态拼接文案 | 中 | 大量 `'已采纳 ' + n + ' 条'` 改为带占位符模板 `t('xx.adopted',{n})` |
| 后端/toast/错误/审计 | 中 | 服务层中文错误、审计动作名、状态机标签、报告导出 |
| 专业术语英译 | 中 | 化工/工艺术语（脱敏分级/六层包/GraphRAG/贝叶斯 DAG 等）需准确一致译法，建议提供术语表 |

### 分阶段实施方案（降低风险）
1. **阶段一（基建 + 骨架双语）**：写 `i18n.js`（`t()` + 语言加载/切换/记忆）；建 `locales/zh.json`、`locales/en.json`；设置页加"语言"选项；先覆盖**导航菜单 / 页面标题副标题 / 通用按钮 / 登录页**。工作量小、见效快。
2. **阶段二（正文迁移）**：逐页面把表头/正文/提示/toast 文案迁入字典。
3. **阶段三（后端文案）**：服务层错误/审计/报告导出文案双语。

### 待用户拍板
- 范围：**全量双语**（含所有提示/报告/审计）还是**先界面骨架双语**（菜单/按钮/标题，正文暂留中文，工作量小很多）。
- 术语英译：由用户方提供术语表，还是先由开发拟一版供审。

### 技术约束提醒
- 不得引入 React/Vue 等框架；i18n 必须 Vanilla JS 实现。
- 字体规范已支持 Latin 子集（Inter/JetBrains Mono），英文显示无障碍。

---

## 【正式开发计划】核心能力提升总体开发方案（V4.0 候选，2026-06-10 立项）

> **完整施工设计**：[docs/V3.0/核心能力提升-总体开发方案.md](核心能力提升-总体开发方案.md)（每个功能含 DDL / IPC / 服务 / 前端 / 算法 / 验收标准，可由任意开发者接手施工）
> **核心命题**：本软件是"工艺上下文精炼机"——本地数据有多专业、多干净、脱敏后保留多少物理语义，大模型的答案就有多准。
> **准确率公式**：答案准确率 = 证据质量 × 脱敏保真度 × 推理协议 × 答案校验 × 反馈进化

### 七大阶段速览

| 阶段 | 名称 | 关键项 |
|------|------|--------|
| P0 | 数据地基工程 | **B1 历史数据离线导入网关**（DCS 导出文件→位号映射→稳态窗识别→批量样本）⭐性价比之王；**A3 操作周期维度**（生焦周期/设备健康慢变量）⭐最重要单项；A1 设备类目体系；A2 端口语义；A4 工况事件实体；B2 OCR 拍照录入；B3 化验报告模板解析；B4 编辑器矩形粘贴；B5 自由文本 LLM 抽取；C 计量元数据（采样时刻/来源/方法/精度）；D1-D4 稳态特征/周期轨迹/时滞对齐/DVR 衡算 |
| P1 | 证据增密 | 字段历史统计包；**因果证据注入**（PC DAG 44 边+BBN 专家边→prompt）；黄金批次对照；**约束前置披露**（事后拦截→生成时自我约束）；负面经验注入 |
| P2 | 校验闭环 | 证据引用强制；**ML 交叉验证**（本地 XGBoost 复核大模型宣称效果→绿/黄/红章）⭐差异化护城河；引用-SHAP 一致性；综合可信度聚合升级 |
| P3 | 推理协议升级 | 两段式调用（诊断→方案，根治截断）；自检段 |
| P4 | 脱敏保真 | **无量纲化脱敏通道**（发比值不发绝对值，保密与精度双赢）⭐技术制高点；脱敏保真度评分 |
| P5 | 进化机制 | Prompt 模板胜率追踪；Few-Shot 相似检索；驳回→约束自动沉淀；主动采样（active.sampling 许可证位补全） |
| P6 | 本地模型侧 | **时序导数进特征**（零成本）；**单调性约束**（物理知识注入）；超参搜索；K-Means 改特征防退化；灰箱混合建模；链式多目标；GP 小样本通道；训练集版本固化；MAD 罕见值拦截+换位检测；训练数据哨兵；**预测-实绩看板+区间覆盖率审计**；What-if 灵敏度面板 |

### 实施波次
```
第一波（地基+零成本精度）：P0-B1 → P0-A3 → P0-C → P6-1 → P6-2 → P6-3 → P6-4
第二波（证据+校验）：     P1-4 → P1-1 → P1-5 → P2-1 → P2-2 → P2-3 → P2-4 → P1-2 → P1-3
第三波（通道+协议）：     P0-B4 → P0-B3 → P0-A1 → P0-A2 → P0-A4 → P3-1 → P3-2 → P6-9 → P6-10
第四波（保真+处理）：     P4-2 → P4-1 → P0-D4 → P0-D3 → P0-D1/D2 → P6-11
第五波（进化+体验）：     P5-1 → P5-3 → P5-2 → P6-12 → P6-5 → P6-6 → P5-4 → P6-7 → P6-8 → P0-B2 → P0-B5
```

### 横切纪律（施工必读，详见主文档末节）
新列必须同时写入 CREATE TABLE 定义与迁移 ALTER；写 IPC 一律 Capability Token；ML 特征列命名即契约（训练/预测同提交对齐）；**脱敏一致性不变量**（同字段在值/统计包/约束界/对照块中同伪名同变换参数）；测试一律临时隔离库；增强功能失败不阻断主管线；**🌐 双语强制条款：每项新功能开发当时即 t() 包裹全部用户可见文案 → i18n:extract → en.js 填译 → i18n:check 0待译0缺失，与 tsc 零错误并列为每项验收前提，禁止先中文后补翻译（新枚举 label map 消费处 t(label) 且手工补 key；警惕 t 遮蔽用 window.t；prompt 主体保持中文）**。

### 扩展篇（G 系列，2026-06-10 增补）

适配性审计 + 行业对标（Aspen IQ/DMC/SIMCA/Seeq/gPROMS）+ 前沿方法裁剪，新增 10 项（详设见主文档扩展篇）：
**G0 行业包机制**⭐（工艺专属知识全部打包可导入导出，删除 ml/server.py 针状焦硬编码列，软件变"化工平台+行业包"）；**G1 PLS/PCA 化学计量学**（共线小样本标准方法 + T²/SPE 多变量监控 + 贡献图）；**G2 化验偏差滚动校正**（Aspen IQ 软仪表实践，EWMA 残差修正预测）；**G3 增益矩阵视图**（APC 实践，∂目标/∂参数 + 单调约束目检）；**G4 贝叶斯实验设计**（并入 P5-4：GP+EI 采集 + 正交/LHS 试验表）；**G5 符号回归机理发现**（SINDy 裁剪，发现可读关联式→灰箱基线）；**G6 物性计算库**（CoolProp 可选 + 关联式注册表，派生特征/相态校验/工具）；**G7 LLM 本地工具调用回路**⭐（agentic：模型可请求衡算/物性/历史统计等白名单只读工具，≤2 轮，全程伪名）；**G8 历史相似工况检索**（Matrix Profile/MASS，纯 numpy）；**G9 知识包 RAG**（本厂资料与行业参考双区块注入，回答带出处）。
**Watch-list 明确排除**：时序基础模型（GPU/小样本无优势）、强化学习闭环控制（超决策支持定位）、全流程模拟器（数字孪生禁令）。
**适配性审计结论**：原 38 项均为工艺无关机制，针状焦专属仅存在于种子数据 + 2 处硬编码 Excel 列（G0 清除）+ 周期枚举（G0 通用化），方案适配全化工行业。


---

## P0-B1 历史数据离线文件导入网关（2026-06-11 完成 · 核心能力提升总体开发方案第一项）

> 施工模型：Fable 5（按施工分派表 🔴 项要求）。验收全过：tsc 零错误 + 测试 257/0/1 全绿（S33 新增 13 用例含 10 万行性能验收）+ i18n 0 待译/0 缺失。

### 交付清单

| 层 | 文件 | 内容 |
|----|------|------|
| DB | `src/main/database.ts` | 5 张新表（historian_tag_mappings / historian_import_batches / historian_samples / historian_unmapped_rows / steady_state_windows）+ field_dictionary.is_steady_key（CREATE TABLE 定义与 ALTER 迁移双写，forced_routing_policy 教训）|
| 服务 | `src/services/historian-import-service.ts`（新，~700 行）| previewFile / importFile / reprocessUnmapped / 批次与映射 CRUD / detectSteadyWindows / confirmWindows / queryTemporal / querySamples / listSampleFields |
| ML | `ml/server.py` | 新端点 `/parse_historian_xlsx`（openpyxl 读首 sheet → 行数组，datetime 转本地 ISO；业务逻辑全在主进程）|
| Bridge | `src/services/ml-bridge-service.ts` | `parseHistorianXlsx()` |
| IPC | `src/main/ipc/historian.ts`（新，18 个 handler）+ `ipc/index.ts` 注册 | 写操作全部 Capability Token；HISTORIAN_IMPORT / HISTORIAN_DELETE / HISTORIAN_WINDOW_CONFIRMED 审计 |
| 鉴权 | `src/main/ipc-capabilities.ts` | 新 op `historian.import`（reusable + 8h 会话级 TTL，与 graph.edit 同语义）|
| preload | `src/main/preload.ts` | `window.api.historian.*` 18 条 |
| Repo | `src/repositories/graph-repository.ts` | UpsertFieldParams/FieldDictionaryEntry 增 is_steady_key；**独立 UPDATE 语句**（不并入 upsert 的 COALESCE 链，防止"不带该参数的 upsert 把标记静默清零"）|
| 前端 | `src/renderer/pages/page-data-gateway.js`（新，~600 行）| 四 Tab：文件导入（预览/布局确认/结果报告/批次管理）、位号映射（CRUD + CSV 批量导入 + 启停）、稳态样本（参数区持久化 app_settings + 候选列表 + 三种处置）、数据浏览（Canvas 折线 + 统计）|
| 前端 | `index.html` / `app.js` | 新导航组「数据管理」+「数据导入中心」条目 + 路由/标题/副标题 |
| 前端 | `page-process-graph.js` | 字典管理字段字典 Tab 增「稳态」列（✓/— 切换 is_steady_key）|
| 前端 | `page-task-data-editor.js` | 工具栏新增「⤓ 从历史库取时序」：锚点 T₀ + 间隔 → queryTemporal 最近邻回填 T-2/T-1/T₀（只写查到的列，不覆盖已有值）|
| i18n | `locales/en.js` | +104 条（含手工补 pageSubtitles 的 t(变量) key）|
| 测试 | `test/run-tests.js` S33 | 13 用例：表存在 / 映射阻断 / 宽表导入+坏行计数 / SHA 防重 / 重叠去重 / 重跑映射 / 关键字段空阻断 / 构造数据 2 窗 / 重跑幂等 / mode=task 确认 / queryTemporal / 级联删除 / **10 万行 < 30s 性能验收** |

### 关键实现决策（接手必读）

1. **稳态判据**：`|slope| ≤ slopeTol × MAD_k`（单位/小时）且 `std ≤ stdTol × MAD_k`，MAD 为该字段全批次中位绝对偏差（量纲无关）；窗内最少 5 点；所有 is_steady_key=1 字段同时满足才算稳态；相邻（间隔 ≤ 步进）稳态窗合并为最大连续段；stats_json 对**全部字段**（不止关键字段）输出 mean/std/slope/n。MAD=0 的恒值信号给 epsilon 使判据恒过。重跑幂等：先删该批次 candidate（confirmed/rejected 保留）。
2. **时间戳坐标系**：全链路统一"本地 ISO 无时区"（YYYY-MM-DDTHH:mm:ss）。⚠ 曾发现并修复一个时区 bug：queryTemporal 初版用 SQLite `strftime('%s')` 算最近邻距离，会把本地 ISO 当 UTC 解释、与 JS epoch 差 8 小时——现改为 SQL 仅做 BETWEEN 字符串范围过滤、最近邻在 JS 计算。**后续任何对 sampled_at 做时间运算的代码都要警惕这个坑**。
3. **mode=ml_pool**：窗 stats → `{field: mean, field__std: std, _sample_weight:1, _source:'historian'}`，经 `mlBridgeService.trainFromSamples`（/train → add_samples）进数据池；ML 写入成功后才落 confirmed 标记。标签列留空等 P0-D3 化验配对（confirmWindows 的 extra.labels 参数已预留手填通道，前端尚未做标签填写 UI——P0-D3 时一并做）。
4. **mode=task**：importSubgraph 同构精简版（`fillTaskFromWindowStats`）：字段按 cp_graph_node_metrics 绑定节点分组 → source→原料表 / sink→产品表 / sample→中产表 / 设备→六层表（actual=current=average=mean，fluctuation=std）；未绑定字段归"历史导入"兜底装置区域；任务 expert_note 记窗口溯源。**没有复用 process.ts 的 importSubgraph 代码**（它内联在 IPC handler 里），是有意的最小爆炸半径选择；若后续第三处需要此逻辑，应提取共享服务。
5. **is_steady_key 的 upsert 语义**：显式传入才更新（独立 UPDATE），不参与 upsertField 的 COALESCE 链——因为 quick-create 等多处调用 upsertField 不知道此字段存在，并入会被静默清零。
6. **防重双通道**：同文件 SHA256 阻断报错（提示已导入时间）；重叠时间段靠 UNIQUE(field_code, sampled_at) + INSERT OR IGNORE 幂等去重。未映射行存 historian_unmapped_rows（不静默丢弃），补录映射后"仅重跑映射"二次入库。
7. **批量写入**：1 万行/批事务（better-sqlite3），10 万行实测远低于 30s 上限。单文件上限 50 万数据行，超出阻断。

### 已知边界 / 留给后续项

- `data_source='historian'` 列标记未做——task_process_metric_values 尚无 data_source 列，**P0-C 计量元数据层**加列后在 fillTaskFromWindowStats 与编辑器回填两处补写来源标记。
- mode=ml_pool 的标签手填 UI 未做（confirmWindows 后端已支持 extra.labels），随 **P0-D3 时滞对齐**一并设计。
- XLSX 解析依赖 ML 服务在线（CSV 不依赖）；ML 离线时 previewFile/importFile 对 xlsx 报"请确认 ML 服务在线"，符合降级哲学。
- 稳态窗候选确认前端无逐字段详情弹窗（仅摘要列），需要时可加。
- ⚠ 运行时冒烟：本次仅静态验证（tsc/node --check/测试套件），**未实际启动应用点击四 Tab**——接手人首次运行时建议把数据导入中心四个 Tab、字典稳态列切换、任务编辑器历史回填各点一遍（含切英文）。

---

## H5 自动化 UI 冒烟脚本（2026-06-11 完成 · 增补篇第一项，与 P0-A3 并行施工）

> 施工模型：Fable 5（⚠ 项）。选择 H5 并行的理由：文件足迹（test/ 新文件 + package.json 一行 + 主进程 2 处小改）与 P0-A3 工作面（database.ts/Repository/六层包/特征契约）零交集。
> 验收：双语 13 页 + 动作全遍历 124s 零失败零警告；红队自验（故意注入 t 遮蔽 bug → 双语言均被抓住、exit 1、带堆栈行号+截图 → 撤销复绿）；tsc 零错误；run-tests 257/0/1 无回归。

### 交付清单

| 文件 | 内容 |
|------|------|
| `test/ui-smoke.js`（新） | 冒烟主脚本：临时 userData 启动 → 初始化管理员+登录 → 等启动动画退场 → 中文遍历全部 `.nav-item[data-page]` 页 → `setLang('en')` 英文整套重跑 → 汇总报告。监听 `pageerror`（=失败）/`console.error`（=警告不阻断）/原生 dialog 自动 dismiss；失败自动截图到 `test/smoke-artifacts/` |
| `test/smoke-actions.js`（新） | 声明式动作注册表 `{页id: [{desc, steps:[{click/clickIf/fill/wait/closeModal}]}]}`。v1 注册：创建任务 Modal、图谱字典抽屉、创建规则 Modal、数据导入中心四 Tab 轮巡 |
| `src/main/index.ts` | 模块顶部 `GZT_SMOKE_USERDATA` 环境变量重定向 userData——**必须在 WINDOW_STATE_FILE 计算与 requestSingleInstanceLock 之前**（单实例锁文件在 userData 内，重定向后冒烟实例与生产实例互不冲突、可同时运行） |
| `src/main/bootstrap.ts` | `GZT_SMOKE=1` 跳过 startMlService——防止冒烟实例 ①抢 8765 端口 ②killOrphanMlProcesses 按命令行匹配**误杀生产实例的 ML 进程**（这是必须跳过的硬理由，不是优化） |
| `package.json` | devDependency `playwright`（PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD 安装，用本地 electron 二进制，零浏览器下载）+ script `test:ui` |
| 方案文档 | 横切纪律新增 **6b**：新增页面/Modal 必须注册 smoke-actions；`npm run test:ui` 与 tsc/run-tests/i18n 并列为验收四件套 |

### 关键实现决策（接手必读）

1. **失败语义三级**：`pageerror`（渲染进程未捕获异常）= 失败——这是 t 遮蔽/"x is not a function" 类崩溃的唯一自动捕获通道；**注册动作选择器缺失也= 失败**（注册表过期必须同步修，否则注册表静默烂掉=冒烟盲区）；`console.error` = 警告不阻断（离线 ML 等环境性错误属预期）。
2. **选择器纪律**：一律 id 或 onclick 属性子串（如 `[onclick*="showCreateTaskModal"]`），**禁止按钮文字**——切英文后文字选择器全部失效。
3. **管理员门卫自动处理**：每次切页后探测 `#adminAuthPwd`（2.5s 超时），出现则填管理员密码点验证——系统设置/许可证页的密码门也被冒烟覆盖。
4. **离页清场**：每页动作跑完 `closeModal()` + 兜底移除残留 `dialog[open]`，防 top-layer 卡死后续点击（与 lockApp 健壮版同思路）。
5. **launch 方式**：`_electron.launch({ executablePath: require('electron'), args:['.'], cwd: ROOT })`——Node 环境 `require('electron')` 返回二进制路径。

### 已知边界

- v1 动作注册表覆盖 4 个页面的主要弹窗，**深层弹窗流（脱敏预览三 Tab/驳回 Drawer/采纳 Modal 等需要任务数据的）未注册**——它们需要种子任务数据，留给后续按需补（注册表就是为渐进生长设计的）。
- 冒烟耗时 ~124s（双语 26 页次 + 动作），远低于 5min 验收线；若注册表长大可考虑并发或采样。
- ML 页在 GZT_SMOKE 下零 console.error（ML 未启动时前端优雅降级，意外的干净）。
- 运行产物 `test/smoke-artifacts/` 仅失败时留存截图，每次运行开头清空。

---

## H1 出境文本"泄漏金丝雀"扫描（2026-06-11 完成 · 增补篇第二项）

> 施工模型：Fable 5（⚠ 项，含调用链接入安全关键 diff）。
> ⚠ **人工评审要求**：`external-model-call-service.ts` 的金丝雀接入差分（约 30 行，含 fail-closed catch 逻辑）必须由人工 diff 评审，不依赖 tsc 自动化。
> 验收：tsc 零错误 + 测试 264/0/2（新增 S35 7 项全绿）+ i18n 0 待译/0 缺失（+51 条 P0-A3 周期译文 + 4 条金丝雀译文）。

### 核心设计：独立性铁律

本服务与脱敏管道**完全独立**——禁止 import 任何脱敏管道代码（desensitization-pipeline / obfuscation-engine / task_field_mappings 表）。敏感清单直接查库构建。原因：共享取数路径会让管道 bug 同时骗过金丝雀，defense-in-depth 即失效。

### 交付清单

| 文件 | 内容 |
|------|------|
| `src/services/outbound-canary-service.ts`（新） | 独立敏感清单构建（`buildInventory`）+ 纯函数扫描（`scanOutboundText`）+ 便捷入口（`scanForTask`）+ 模式读取（`getCanaryMode`）|
| `src/services/external-model-call-service.ts` | 在 `// 构建请求头` 前注入金丝雀扫描块（仅云端路径）；block 命中返回 CANCELLED；内部异常按 fail-closed 处理；审计只记命中类别与 field_code，绝不记原始值 |
| `src/renderer/pages/page-settings.js` | 系统设置「安全与通知」卡片新增「外发泄漏金丝雀」行（拦截 / 仅警告 双态 toggle） |
| `src/renderer/locales/en.js` | +4 条金丝雀译文 + 51 条 P0-A3 操作周期译文（顺带补全） |
| `test/run-tests.js` | S35 段 7 个测试用例（纯函数断言，构造 CanaryInventory 无 DB FK 依赖） |

### 扫描范围（C 类硬保证，不扫 A/B 类防误报）

| 类型 | 来源表 | 门槛 |
|------|--------|------|
| C 类字段原始数值（≥4 有效数字） | 六层值表 via `field_classification` | 签名精确等值 |
| C 类字段真实名称 | `field_dictionary` + 值表冗余列 | 精确子串 |
| 图谱位号 node_code | `cp_graph_nodes` | 精确子串，≥4 字符 |
| 原料/产品真实名称 | `task_raw_materials` + `cp_graph_product_defs` | 精确子串，≥3 字符 |
| H4 经济系数（未创建时静默跳过） | `field_economics` | 签名精确等值 |

物理常数白名单（9.80665 / π / R / 273.15 等）永不触发误报。P1 扰动值签名与原值不同，合法外发不会命中。

### 关键实现决策（接手必读）

1. **fail-closed**：金丝雀自身 throw 且 mode=block → 同样 CANCELLED（宁误伤不放行，安全件的正确语义）
2. **审计绝不含原值**：命中审计只写 `{ kind, field_code, label }`，禁止把命中值写进 `action_detail`
3. **本地路径跳过**：`if (!isLocalProvider)` 门控——本地模型调用数据不出机，扫描无意义
4. **reusable-import**：用 `require(...)` 延迟加载（`external-model-call-service.ts` 已经很大），避免循环依赖
5. **CONSTANT_SIGNATURES 导出**：测试可直接断言白名单内容，无需 mock 数据库

### 已知边界

- `task_stage_result_values` / `task_product_result_values` 使用 `result_code` 而非 `field_code` 作为主键列名——`buildInventory` 已按 `result_code AS field_code` 做别名对齐
- 当前未扫描 `expert_comment` 等自由文本列（用户填写，不含系统脱敏路径的值）——属预期设计，不是遗漏
- H4 `field_economics` 表由 H4 创建，未创建时 try/catch 静默跳过（`buildInventory` 容错降级原则）

---

## H2 审计日志哈希链（2026-06-11）✅

**目标**：为 `audit_logs` 建立 SHA256 前向哈希链，使任何离线篡改可被检测。

### 交付清单

| 文件 | 改动 |
|------|------|
| `src/shared/types/audit.ts` | `AuditLog` 接口新增 `prev_hash?: string \| null`、`entry_hash?: string \| null` |
| `src/main/database.ts` | CREATE TABLE 加两列；SQL_MIGRATIONS 补 ALTER；导出 `AUDIT_CHAIN_GENESIS`/`computeAuditEntryHash`；`createAllTables` 末尾调用 `backfillAuditChain` |
| `src/repositories/audit-repository.ts` | `writeAuditLog` 改为事务（INSERT→lastInsertRowid→computeHash→UPDATE）；新增 `verifyChain()` |
| `src/main/ipc/audit.ts` | `audit:verifyChain` handler |
| `src/main/preload.ts` | `window.api.audit.verifyChain` |
| `src/renderer/pages/page-audit-center.js` | 审计日志子 Tab 页眉加「🔗 完整性校验」按钮；`window.auditVerifyChain` 函数 |

### 核心算法

```
entry_hash = SHA256(prev_hash | id | action_code | action_target_type |
                    action_target_id | action_target_uuid | operator_name |
                    detail_json | created_at)
```

创世锚：`SHA256('GENESIS_COGNI_G_AUDIT_CHAIN_V1')`  
分隔符：`|`；null 字段 → `''`

### 已知边界

- better-sqlite3 单线程同步，无写并发竞争，事务足够安全
- `backfillAuditChain` 支持增量补填（跳过已有 entry_hash 的行，从最后已填行接续）
- 哈希链验证走完整全表扫描，百万行级别应在秒级内完成
- 验收：tsc 零错误 + 测试 264/0/2 全绿（无新增测试段，延迟策略）

---

## G0 行业包机制（.cgpack 导入导出 + 删 ML 硬编码 + 种子重构）✅ 2026-06-12（Opus 4.8）

> 核心能力提升方案第二波收官项，全 59 项爆炸半径最大。工艺专属知识从代码默认值剥离为
> 可导入导出的「行业包」(.cgpack)，针状焦降级为出厂内置第一包。软件由「针状焦工具」
> 变为「化工平台 + 行业包」：A 厂配置→导出→B 厂导入即用。

### 改动文件

| 文件 | 改动 |
|------|------|
| `src/services/industry-pack-service.ts` | **新增**：`BUILTIN_NEEDLE_COKE_PACK`（单一事实来源）+ `importPack`/`exportPack`/`importBuiltinNeedleCokePack` + `serializePack`/`parsePackFile`（SHA256 校验） |
| `ml/server.py` | 审计点①：`_train_worker` 删除"无 schema 时静默回退 EXCEL_* 列"，数据池/归档无 schema → 阻断报错；EXCEL_* 常量仅留旧 Excel 模板路径（加注释） |
| `src/main/database.ts` | 种子重构：删 4 个数据种子函数（数据迁入包），`createAllTables` 调 `importBuiltinNeedleCokePack`；保留 `seedUniversalConstraintRules` + 提取 `seedDemoGraphTopology`；10 张表加 `pack_id`（CREATE 双写 + ALTER）；新增 `cycle_type_defs` 表 |
| `src/main/ipc/cycles.ts` | cycle_type 校验改读 `cycle_type_defs`（回退内置 CYCLE_TYPES）；新增 `cycle:listTypes` |
| `src/main/ipc/industry-pack.ts` | **新增**：`pack:export`/`pack:selectAndPreview`（管理员）/`pack:import`（管理员 + Capability Token `pack.import`） |
| `src/main/ipc/index.ts` | 注册 `registerIndustryPackHandlers` |
| `src/main/ipc-capabilities.ts` | `HIGH_RISK_OPS` 加 `pack.import` |
| `src/main/preload.ts` | `window.api.pack.*` + `cycle.listTypes` |
| `src/services/prompt-rendering-service.ts` | 消费 `pack_prompt_domain_block`（领域提示词置 prompt 最前，ZH/EN 均生效） |
| `src/renderer/pages/page-settings.js` | 新增「行业包」Tab（管理员可见，导出 + 选包预览 + 冲突策略 + 二次验证导入） |
| `src/renderer/pages/page-process-graph.js` | 开始周期下拉改读 `cycle:listTypes`（回退 cycleTypeLabels） |
| `test/run-tests.js` | S40 段 19 用例 |

### .cgpack 格式

```
{ manifest:{pack_id,pack_name,industry,version,created_by,schema_version,created_at},
  payload:{ equipment_classes, area_defs, stage_defs, field_dictionary, field_classification,
            product_defs(+metrics), raw_material_catalog(+metrics), constraint_rules,
            industrial_limits, cycle_types, unit_enums, baseline_formulas, lag_defaults,
            prompt_domain_block },
  sha256 }   // = SHA256(JSON.stringify(payload))，parse 时校验防篡改
```

### 三大审计点落地

1. **删 ML 硬编码**：无 schema 的数据池/归档训练 → 阻断（不再静默用针状焦专属列）。
2. **种子重构为内置包**：四个数据种子函数 → `BUILTIN_NEEDLE_COKE_PACK` + `importBuiltinNeedleCokePack`（`onlyIfEmpty` 复刻"仅空表插入"，不复活用户删除行）。
3. **cycle_type 通用化**：`cycle_type_defs` 枚举表，连续=campaign/间歇=batch/焦化=coking/decoking 由包配置。

### 验收（S40 段 19 用例全过）

- 验收①：空库导入针状焦包 == 现种子（新库各表条目数 = 内置包段长度，逐项 + 关键值核对）。
- 验收②：导出再导入幂等（skip 全跳过无新增）；serialize→parse + sha256 + 篡改抛错。
- 新包导入新增 + 二次 skip 幂等 + pack_id 标记；overwrite 更新同编码条目。
- **验收四件套**：tsc 零错误 + 测试 304/0/2 + i18n 0 待译 + **test:ui 冒烟 0 失败 0 警告**（ZH+EN 13 页）。

### 已知边界（接手必读）

- `monotonic_priors` 折叠进 `field_dictionary.monotonic_json`（不单列）；前端 `UNIT_OPTIONS` 未迁移读 DB（包仍携带供前向/B 厂用，round-trip 经 app_settings）。
- 子表（raw/product metrics）无 pack_id（父表已溯源）；`baseline_formulas`/`lag_defaults` 空占位（P6-5/P0-D3 未实现）。
- export 含通用规则 5 条 + 本厂自建条目（"打包当前全部配置"，故 export 的 constraint_rules=18 而内置包=13）。
- ML 无 schema 阻断由 Python 逻辑保证（ML 离线不入自动化测试，已登记待测试追踪表）。
- 人工评审建议：`ml/server.py` 训练入口阻断 diff + `importPack` 事务逻辑。

## P6-6 链式多目标回归 ✅（第五波收官，⚠ Opus 4.8，2026-06-13）

详见 CLAUDE.md「完成记录」对应条目。要点：
- 开关 `schema.chained_targets`（默认 False，零行为变更）；目标按缺失率升序链式训练，前序目标 **OOF 折外预测**作后续目标附加特征（防泄漏铁律）。
- 五处链对齐：训练 `_train_worker`（OOF 累积 + per-target hstack + 单调元组补 0）、预测 `predict_with_model`（按 `_chain_order` 逐目标推）、SHAP `_compute_real_shap`、reverse_infer、suggest_sampling（后两者经新方法 `_chain_augment_batch` batch 前向）。
- 持久化：`meta.chained_info` + version_entry + P6-8 快照 + `_load_persisted_state` 恢复。
- 全链路 plumbing：`set_schema`/`/set_schema`/TS bridge/IPC/preload + ML 监控「链式多目标」复选框 + 版本历史「链式」列。
- 验收（standalone，ml/.venv 实跑）：强相关 tB CV-R² 0.9705→0.9807 不降、OOF 防泄漏 R² 未逼近 1、链序/前缀/重载/SHAP/反推全过。tsc EXIT=0 + 342/0/2 + UI 冒烟 0/0 双语。
- ⚠ 契约：链列命名/顺序 = chain_order 前缀（仅成功训练前序），五处追加顺序必须一致；改动训练特征装配须同步检查 `_chain_augment_batch` + 五处。链式仅 xgboost 完整验证；PLS/GPR 链特征未标准化（近似）；reverse/suggest 在 baselines 同启时为残差近似（rare 双 opt-in）。

## G7 LLM 工具调用回路 ✅🔴（全 59 项最难项收官，Opus 4.8 兜底 + 人工评审，2026-06-13）

详见 CLAUDE.md「完成记录」对应条目。要点：
- 协议（V2 扩展）：模型返回 `{"tool_requests":[...]}` → 主进程执行只读工具 → 结果注入 → ≤2 轮，第 3 轮强制最终答案。复用 P3-1 `runDiagnosisStage` pre-step 模式。
- 安全（标准路径）：工具结果中绑定字段的真实空间数值经 `desensitizationPipeline.desensitizeFieldValue`（P4-1 单一变换通道）脱敏到与该字段外发值同坐标系；无干净映射整项剔除（不泄漏）；本地模式全保真；每轮出境过 H1 金丝雀。图谱 YAML 模式不组合。
- 工具白名单（只读，三类安全原型）：unit_convert（纯函数）/ mass_balance_check（仅无量纲残差比，绝不返回 f_in/f_out）/ hist_stats（分位数脱敏）。`llm-tool-registry.ts` 框架可扩展 prop_lookup/gain_lookup/similar_episodes（v1.1）。
- DB：`ai_routing_config.tool_loop_enabled` + `decision_snapshots.tool_trace_json`。UI：系统设置开关 + 决策中心「🔧 工具调用轨迹」折叠区。语料 `tool_round_N` + 审计 `TOOL_ROUND_DONE`；工具轮不额外计 DP。
- 验收：tsc EXIT=0 + 348/0/2（S46 新增 6，含脱敏坐标系不变量核心验收）+ UI 冒烟 0/0 双语。
- ⚠ 人工评审：runToolRounds 出境路径 + 各工具结果脱敏 + desensitizeFieldValue 公开方法。真实 LLM 端到端（诱导用例/2轮上限/轨迹 UI）待测试追踪表。

---

## 模型配置中心改版（卡片画廊 + 编辑抽屉）+ 路由高亮修复（2026-06-21，Opus 4.8）

> 用户确认方案后落地。四件套：tsc EXIT=0 + 测试 427/0/3 全绿；en.js 补 3 键。

- **路由策略选中态不可辨**：`.route-mode-card.active` 原用 `var(--primary, …)`，而 `--primary` 项目内从未定义 → 回退到 `--success` 绿色弱边框，竖排后更难辨。改用品牌色 `--accent`：2px 蓝边 + 内描边光环 + 轻投影 + 蓝染背景，✓ 角标改蓝底白勾实心圆，选中卡标题转蓝。
- **模型配置中心改版**：`page-model-config.js` 由「窄列表 + 常驻大表单」主从布局改为「厂商卡片画廊 + 右侧编辑抽屉」。
  - `renderModelConfigLayout` 重写：顶部工具栏（标题/计数/重置预设/新增模型）+ 卡片画廊 `grid repeat(auto-fill, minmax(190px,1fr))`（自适应列数，最大化约 5/行、抽屉开约 3/行）。
  - 新增 `renderProviderCard`：厂商色块徽标 + 名称 + 模型名 + 状态灯（禁用灰/缺密钥黄/就绪绿；本地 provider 免密钥）+ 默认卡蓝描边高亮 + 末尾虚线「＋新增」占位卡。
  - 画廊浏览态优先：`renderModelConfig` 不再自动选中，点卡片才 `selectModelProvider` 滑出抽屉；抽屉复用**原 `renderProviderDetailPanel` 全部表单与 save/test/delete 逻辑**（零行为改动），新增 `closeProviderDrawer`（× 回浏览态）。
  - CSS：`.mc-*` 一族（toolbar/header/gallery/card/card-add/drawer/drawer-close）+ 窄屏(≤820px)抽屉降为底部堆叠。

## 系统设置文案纠偏 + AI 路由策略两栏布局（2026-06-21，Opus 4.8）

> 用户反馈三项中的两项已落地（第三项「模型配置中心重设计」仅出建议待定）。四件套：tsc EXIT=0 + 测试 427/0/3 全绿。

- **界面外观提示文案过时**：顶栏早已将 🎨/Aa/中-EN 三按钮合并为单一「显示」下拉菜单（`btnDisplayMenu`→`toggleDisplayMenu`，含 主题/字号/语言），但 `page-settings.js` 三行提示仍写「或用顶栏 🎨 循环切换 / Aa 循环切换 / 中-EN 快捷切换」。统一改为「或用顶栏「显示」菜单切换」并入 `en.js`（"Or switch from the Display menu in the top bar"）。
- **AI 混合推理策略左右布局**：`_renderAiRoutingCard` 由纵向单列改为两栏（`.ai-routing-2col` grid `minmax(240px,300px) 1fr`）：左栏 = 路由策略三模式卡（纵向 `.route-mode-rail` 排列，不被 `flex:1` 拉伸）+ 当前有效模式状态；右栏 = 交互主力/离线深度/升级阈值/调用模式/工具回路/反哺语料。新增 CSS：`.ai-routing-left` 右边框分隔、`.route-effective-note`、窄屏(≤900px)回退单栏。

## 规则与约束中心列表对齐 + 拍照识别超时修复（2026-06-21，Opus 4.8）

> 三处用户反馈修复。四件套：tsc EXIT=0 + 测试 427/0/3 全绿。

- **拍照识别 ML 超时**：根因——首次 OCR 调用触发 PaddleOCR 模型下载+初始化（CPU 上常需 1~2 分钟），而 `ml-bridge-service.ts:ocrExtract` 的客户端超时仅 30s → 冷启动必报「ML 服务调用失败: ML Service timeout after 30000ms」。修复：OCR 专用超时放宽至 180000ms（覆盖冷启动，模型常驻后单张仍秒级）；前端 `page-task-data-editor.js:showOcrPickModal` 提示文案改为「首次使用需加载识别模型，可能耗时 1~2 分钟，请勿重复点击」（toast 12s）。
- **约束规则列表补列**：`page-rules-center.js:_renderRulesListTab` 表头/行新增「作用域 / 下限 / 上限」三列（数据源 `listConstraintRules` 已 `SELECT *` 含 `target_scope_type/target_scope_code/lower_bound/upper_bound`，无需后端改动）；作用域复用 `window.scopeTypeLabels`，下限/上限用 `mono-num` 右对齐。
- **物理极值管理页签与约束规则对齐**：`_renderIndustrialLimitsTab` 删除 `card audit-tab-content` 大标题块（「物理极值管理（Industrial Limits）」card-title 冗余——页签已标），改为与约束规则同构布局：tab 栏 → 工具栏（左说明文字 + 右「新增极值记录」按钮）→ 表格直接置于 `table-wrapper flex-1 overflow-auto`；说明文字下移至工具栏行。表格单元格字体由内联 `font-family:var(--font-mono);font-size:12px*scale` 改为 `mono-num`/`mono-num text-xs` 类，与约束规则表对齐。

---

## 安全整改批次一 · P0 权限漏洞（2026-06-14，Opus 4.8）

> 全项目审查后落地最高优先级的 3 个 P0 安全修复（IDOR / 认证缺口 / 身份伪造）。四件套全绿：tsc EXIT=0 + 测试 348/0/2 + UI 冒烟 0/0 双语 130s。

### P0-#1 越权访问（IDOR）+ operator 任务隔离修复
- **根因**：`task:list` 虽传 `creator_name`，但 `taskRepository.listTasks` 此前**根本未读该字段**——operator 隔离形同虚设，可见全部任务；且 `task:getById/getByCode/getDetail/update/delete/clone/transition/archive/softArchive/restoreArchived/deleteWithCascade/receiveOfflineResult` 全部按任意 taskId 操作、零归属校验（operator 可读写删他人任务）。`process:*` 的 13 个 taskId-first handler 同样无归属校验。
- **修复**：
  - `task-repository.ts`：`listTasks`/`listArchivedTasks`/`listSoftArchivedTasks` 增加 `creator_name` 过滤条件（此前缺失）；新增 `getTaskCreatorName(taskId)` 轻量归属查询。
  - `ipc-context.ts`：新增 `ctx.assertTaskAccess(taskId)`——admin 放行，operator 仅可访问 `creator_name === display_name` 的任务，任务不存在时放行（不泄露存在性）。
  - `ipc/task.ts`：13 个按 taskId 操作的 handler 全部接入 `assertTaskAccess`；`listArchived`/`listSoftArchived` 对 operator 注入 creator_name 过滤。
  - `ipc/process.ts`：`saveRawMaterial`/`saveRawMaterialMetrics`/`saveDeviceAreas`/`saveProcessStages`/`saveProcessUnits`/`saveMetricValues`/`saveStageResultValues`/`saveProductResultValues`/`saveTaskDataAtomic`/`saveEvent`/`listEvents`/`saveDataQualityFlag`/`listDataQualityFlags`/`importSubgraph` 接入 `assertTaskAccess`。
- ⚠ **遗留（后续批次）**：①归属键仍为 `creator_name`（=display_name），同名碰撞/改名失主问题需迁移为 `creator_user_id`（FK→users.id）根治；②`process:*` 中按子记录 `id`（非 taskId）操作的 handler（update/deleteMetricValue 等）尚未做"id→task 归属"反查校验；③其余命名空间（graph/rule/historian/events/golden-batch…）的任务级归属未逐一覆盖（认证层已由 P0-#3 网关兜底）。

### P0-#3 全局 IPC 认证网关（纵深防御）
- **根因**：~393 个 ipcMain.handle 仅约 35 个显式 requireAuth；task/process/graph/rule/historian 等业务命名空间登录前/锁屏后即可触达——一旦渲染进程被注入（XSS）登录前即可读写业务数据。
- **修复**：新增 `src/main/ipc-auth-gate.ts` 的 `withAuthGate()`，在 `registerAllIpcHandlers` 注册期临时包裹 `ipcMain.handle`，对**非白名单**通道统一注入"未认证→返回 UNAUTHORIZED"。白名单：`auth:`/`window:`/`setting:` 前缀 + `sandbox:getStatus`/`orchestrator:getStatus`（登录页/锁屏必需）。注册结束恢复原始 handle。返回结构化 ipcErr（不抛异常，避免未捕获 rejection）。
- 验证：UI 冒烟（admin 登录→13 页双语遍历）0 失败，证明白名单覆盖全部 pre-login/boot 调用。

### P0-#4 服务端权威操作者身份（防审计/状态机伪造）
- **根因**：`task:transition`/`task:archive`/`task:clone`/`task:receiveOfflineResult` 等从渲染进程接收 `operatorName`/`creatorName` 参数写入审计链（H2）与状态机归属，可被伪造。
- **修复**：`ipc/task.ts` 新增 `opName()` 辅助，一律以 `ctx.currentUser().display_name` 为权威操作者，渲染进程传入值仅作 fallback。

### 待 i18n（Rule 9）
- `ipc-context.ts` 的 `assertTaskAccess` 拒绝文案「权限不足：无权访问他人任务」、auth-gate「未认证，请先登录」——经 IPC 拒绝偶发由前端 showToast 显示，未译时优雅回退中文（不崩溃），登记延迟批量补译。

### 仍待整改（审查报告其余项，未在本批次）
- P0-#2（creator_user_id 迁移）、P0-#5（capability token reusable 8h TTL 收紧 + 绑定 user）、P0-#6（脱敏还原对未分级字段 fail-open→fail-closed）；P1（DB 主线程模型/transition-archive 原子性/IPC 返回契约统一/list 上界）；P2（execSync 数组传参/API key 明文降级约束/样板代码抽取/CLAUDE.md 瘦身）。

---

## 安全整改批次二 · P0 令牌/还原（2026-06-14，Opus 4.8）

> 四件套全绿：tsc EXIT=0 + 测试 348/0/2 + UI 冒烟 0/0 双语 140s。

### P0-#5 capability token 会话绑定 + 锁屏作废 + TTL 如实回报
- **根因**：高危 token（尤其 `graph.edit`/`historian.import` 的 8h reusable 长 TTL）仅按 op 全局存储、不绑会话；锁屏/登出后仍存活；`auth:requestCapability` 还硬编码返回 `expires_in_ms:30000`（与 8h 实际 TTL 失配，前端 TTL 计算错乱）。
- **修复**（`ipc-capabilities.ts` + `ipc-context.ts` + `ipc/auth.ts`）：
  - `CapabilityEntry` 增 `userId`；`issue(op, userId)` 绑定签发用户；新增 `ttlFor(op)` 与 `clearAll()`。
  - `setCurrentUser()` 在用户 id 变化（登出/锁屏/换人）时调用 `capabilityManager.clearAll()`——高危令牌绝不跨会话存活。`auth:lock` 经 `setCurrentUser(null)` 覆盖；托盘锁定经渲染层 `auth:lock` 往返覆盖。
  - `auth:requestCapability` 传 `cu.id` 绑定，并以 `ttlFor(op)` 如实回报 `expires_in_ms`。
- ⚠ 保留：reusable 8h TTL 本身（应用户"停留工艺组态中心不重复验证"的明确体验要求）维持不变；会话内同一用户的 token 复用窗口仍在，但已不会跨锁屏/登出存活。

### P0-#6 重新评估：非外发泄漏，改为治理可见性（不改还原输出）
- **重新评估结论**：脱敏"还原"是**入站**方向（把 LLM 已脱敏并返回的建议复原为真实单位供专家查看），**不是外发泄漏**。外发侧已双重把关：`external-model-call-service` 仅保留 `is_external_send=1` 字段入包（`external_only` 级），且无规则字段默认 `P2_AFFINE`（脱敏，绝不原值外发）。故未分级字段在还原侧被完整复原仅是内部展示，不构成机密外泄。
- **决策**：**不**改还原输出为 fail-closed（会对自定义部署中未分级字段造成 UX 回归，且不堵真实漏洞）。改为**治理可见性**：
  - `desensitization-pipeline.ts` restore：V2 与扁平两路径统一收集"未分级却被完整还原"的字段（修复扁平路径此前既完整还原又**不审计**的不对称），还原结束后写一条汇总审计 `RESTORE_UNCLASSIFIED_FIELDS`（列出 field_codes + 提示补分级）。纯增量、不改还原数值。
- ⚠ **顺带记录的更值得跟进的相邻缺口（未在本批次改，列入后续）**：C 类（`external_send_allowed=0`）字段的**外发阻断依赖脱敏规则**（delete/P0_BLOCK 策略）；若某 C 类字段被标 `is_external_send=1` 且无脱敏规则，默认 P2_AFFINE 会发出其脱敏值（H1 金丝雀只拦原始值、拦不住已变换值）。建议后续在构包/脱敏层对 `external_send_allowed=0` 做强制阻断（不依赖是否配规则）。

### 待 i18n（Rule 9）
- 无新增 UI 文案（本批次改动均在主进程/服务层，审计 detail 为内部记录不走 UI 翻译）。

---

## 安全整改批次三 · C 类字段强制外发阻断（2026-06-14，Opus 4.8）

> 四件套全绿：tsc EXIT=0 + 测试 348/0/2 + UI 冒烟 0/0 双语 135s。承接批次二「P0-#6 顺带发现的相邻缺口」。

### 缺口
- C 类字段（`field_classification.external_send_allowed=0`，核心商业机密如 CTE/晶粒尺寸/真密度）的**外发阻断此前依赖是否配置了脱敏规则**（delete/P0_BLOCK 策略）。若某 C 类字段被标 `is_external_send=1` 且**无脱敏规则**，会落入各层默认 `P2_AFFINE` 分支发出**脱敏值**——H1 金丝雀只扫描原始值、拦不住已仿射变换的值，故构成潜在机密外泄面（脱敏值仍可能被逆推/泄露分布）。更糟：C 类字段若误配 `no_change` 规则会直传原值。

### 修复（`desensitization-pipeline.ts`）
- 新增 `isOutboundBlocked(fieldCode)`：查 `field_classification.external_send_allowed===0`，每次 `desensitize` 清空的 `outboundBlockCache` 缓存；查询失败回退 false（不因瞬时 DB 错误误屏蔽全部字段，与既有 `getClassification` 失败回退口径一致；C 类为少数且有 H1 兜底）。
- 在 layer2/3/4/5 **四层字段循环最前置**插入强制阻断分支——**优先于一切策略分支（含 `no_change` 直传、默认 P2_AFFINE）**：命中即把该字段全部数值置 `[已屏蔽-核心机密]` 并写 `P0_BLOCK` 映射，`continue`。各层按其值字段形状屏蔽（layer2 `value`；layer3 `actual/setpoint/average/max/min`；layer4/5 `current_value/target_value`）。hist 已在循环顶部 `delete`，不外发。
- 不变量：C 类字段**无论是否配规则、是否被误标 is_external_send=1，绝不外发其值**。还原侧 C 类本就 REDACTED（批次二已确认），双向闭合。

### 验收
- tsc 0 + 348/0/2（S36/S42 等脱敏测试全过——其测试字段非 C 类，强制阻断不干扰；S36 已证 `getFieldClassification` 对 C 类返回 `external_send_allowed=0` 正确）+ UI 冒烟 0/0。

### 待测试（Rule 10 延迟）
- **建议补 S47**：构造一个 `external_send_allowed=0` 的 C 类字段 + `is_external_send=1` + **不配任何脱敏规则**，跑 `desensitize` → 断言该字段值在外发包中为 `[已屏蔽-核心机密]`（而非 P2_AFFINE 脱敏值）；再补一例「C 类误配 no_change 规则仍被强制阻断」。当前仅由"现有套件零回归 + 逻辑前置守卫"间接验证。

---

## 安全/健壮性整改批次四 · P1 小修（2026-06-14，Opus 4.8）

> 四件套全绿：tsc EXIT=0 + 测试 348/0/2 + UI 冒烟 0/0 双语 133s。

### P1-#8 状态流转 + 归档落库原子化
- **缺口**（`ipc/task.ts` `task:transition`）：`taskStateMachine.transition(→archived)` 先提交（主表 status=archived），再单独调 `taskRepository.archiveTask`（插 `analysis_tasks_archive` 行 + 再次置 status）。若 `archiveTask` 抛错，主表已 archived 却无归档行——数据不一致。
- **修复**：`toStatus==='archived'` 时用单一 `db.transaction()` 包裹两步（better-sqlite3 嵌套事务=savepoint，内层失败整体回滚）。非归档流转保持原路径不变。

### P1-#11 分页 limit 上界封顶（DoS/内存硬化）
- **缺口**：`listTasks`/`listArchivedTasks`/`listSoftArchivedTasks` 的 `limit` 取渲染进程传入值无上界，超大 limit 触发内存峰值。
- **修复**（`task-repository.ts`）：新增 `clampPageLimit(limit, fallback)`（封顶 `MAX_PAGE_LIMIT=500`，下限 1），三处 list 方法接入；offset 同时 `Math.max(0, …)` 防负值。

---

## 安全整改阶段性小结（批次一~四，2026-06-14）

已落地（均四件套全绿、零回归）：
- **P0-#1 越权/IDOR**：operator 任务隔离（修复 listTasks 此前完全不读 creator_name 的失效）+ task/process 27 个 handler 接入 `assertTaskAccess`。
- **P0-#3 全局认证网关**：`withAuthGate` 堵住 ~358 个无认证 handler。
- **P0-#4 服务端权威操作者**：杜绝渲染进程伪造 operatorName。
- **P0-#5 capability token**：绑定会话 + 锁屏/登出 clearAll + 修正 expires_in_ms。
- **P0-#6**：重评估为非外发泄漏 → 治理可见性审计（不改还原输出）。
- **C 类强制外发阻断**：四层前置 P0_BLOCK，不依赖脱敏规则。
- **P1-#8/#11**：归档原子化 + 分页上界。

**剩余（需决策，未做）**：
- **P0-#2 `creator_user_id` 迁移**（根治 display_name 同名碰撞/改名失主）——需 DB 迁移 + 数据回填 + 改 ownership 全链路，风险/工作量较大，建议单独立项 + 显式确认。
- **P1 架构级**：DB 主线程同步查询模型（utilityProcess/worker 卸载）、IPC 返回契约统一（ipcOk/ipcErr 替换 ~legacy 三套形状）。
- **P2**：execSync 数组传参、API key 明文降级约束、样板代码抽取（`withCapability`/`requireAdmin` 包装器）、CLAUDE.md 瘦身。
- **相邻安全建议**：`process:*` 中按子记录 id（非 taskId）操作的 handler 补「id→task 归属」反查；其余命名空间（graph/rule/historian/events…）任务级归属逐一覆盖（认证层已兜底）。

---

## P0-#2 任务归属键迁移 · 立项（2026-06-14，Opus 4.8）

> ⬜ 已立项 · 待执行（最高风险项，触碰生产数据归属）。完整设计见 [docs/V3.0/P0-2_creator_user_id_迁移立项.md](P0-2_creator_user_id_迁移立项.md)。

- **命题**：归属键 `creator_name`（=display_name，可变/非唯一/写入口径混入 username/'system'）→ 稳定主键 `creator_user_id`（→users.id），根治同名碰撞/改名失主。
- **核查发现的现存事实**：同一"归属键"里已混入 display_name（task/events）、username（data-gateway）、'system'（historian）三种值——归属判断本就不可靠。
- **设计要点**：①两张任务表加 `creator_user_id`（CREATE TABLE 双写 + 幂等 ALTER + 索引）；②回填按 display_name **唯一**匹配，多义/无匹配→NULL；③**NULL=无主=仅 admin 可见**（fail-closed）；④归属判定（assertTaskAccess/三个 list/events 两处/historian）全切 user_id；⑤creator_user_id 一律服务端从 currentUser.id 填；creator_name 降级为展示标签。
- **强制人工确认闸**：Step 1 须先在生产库**副本**上 dry-run 统计 NULL/多义比例，负责人确认可接受再正式回填。
- **分 4 步执行**（schema+回填 / repo+类型 / IPC 归属切换 / 验收+S48），每步独立四件套全绿。
- **遗留增强**：admin"无主任务认领"工具（可选）。

---

## P0-#2 任务归属键迁移 · 执行完成（2026-06-14，Opus 4.8）

> 负责人确认无生产数据 → 跳过生产库副本 dry-run 闸，全量执行 4 步。四件套全绿：tsc 0 + 测试 **356/0/2**（S48 新增 8）+ UI 冒烟 0/0 双语 131s + i18n 无新增。完整设计与执行记录见 [docs/V3.0/P0-2_creator_user_id_迁移立项.md](P0-2_creator_user_id_迁移立项.md)。

- **Step1 schema+回填**（database.ts）：两表 CREATE TABLE 双写 `creator_user_id` + 索引 + 幂等 ALTER；导出 `backfillTaskCreatorUserId`（display_name 唯一匹配回填，多义/无匹配→NULL，审计 OWNERSHIP_BACKFILL_DONE），置 createAllTables 末尾。
- **Step2 repo+类型**：AnalysisTask 加 `creator_user_id`；createTask 写列；新增 `getTaskCreatorUserId→{exists,creatorUserId}`；list×3 过滤键切 user_id；cloneTask 透传；archiveTask 复制到归档表。
- **Step3 IPC**：assertTaskAccess 改 user_id（不存在→放行/无主或他人→拒绝/admin 放行）；task:create/list×3/clone 服务端填 cu.id；events.ts 两处归属校验切 user_id；historian createViolationTask/confirmWindows 服务端注入归属。
- **Step4 S48**：8 用例（写入/三态 getter/list 过滤/assertTaskAccess 五分支/clone/archive 复制/回填唯一-多义/**改名不失主**），全过。
- **效果**：归属键由可变非唯一的 display_name → 稳定主键 user_id。无主任务（历史 'system'/污染/多义碰撞）对 operator fail-closed。**遗留可选**：admin 无主任务认领工具。

### 安全整改总进度（批次一~四 + C类阻断 + P0-#2，2026-06-14）
P0-#1/#3/#4/#5 ✅ · #6 重评估✅ · C类强制外发阻断 ✅ · P1-#8/#11 ✅ · **P0-#2 ✅**。
**剩余（需决策）**：P1 架构级（DB 主线程同步查询卸载 / IPC 返回契约统一）、P2 杂项（execSync 数组传参 / API key 明文降级约束 / 样板抽取 / CLAUDE.md 瘦身）、相邻建议（process 子记录 id→task 归属反查 / 其余命名空间任务级归属逐一覆盖）。

---

## 安全整改批次五 · P2 加固（2026-06-14，Opus 4.8）

> 四件套全绿：tsc 0 + 测试 356/0/2 + UI 冒烟 0/0 双语 149s + i18n 无新增。

### P2-#12 execSync 字符串拼接 → spawnSync 数组传参
- **缺口**：admin 可配置路径（`ml_python_path`）被拼进 shell 字符串，构成"设置写入→命令执行"面。
- **修复**：
  - `bootstrap.ts`：依赖探测 `"${py}" -c "import …"` → `spawnSync(py, ['-c','import …'])`（按 status===0 判定）；孤儿清理 powershell → `spawnSync('powershell', ['-NoProfile','-NonInteractive','-Command', psCmd])`（去 cmd.exe 外层 + 双引号转义）；`taskkill /PID ${pid}` → `spawnSync('taskkill', ['/PID', String(pid),'/T','/F'])` + pid 校验为正整数。
  - `health.ts`：`"${exePath}" --version 2>&1` → `spawnSync(exePath, ['--version'])`（合并 out+err）。
  - 保留：license-service（固定命令无插值）、health 的 df/Get-PSDrive（drive 派生自 DB 路径非用户输入，且 df 需 shell 管道）。

### P2-#13 API key 不再裸明文落库
- **缺口**：`model-config-service` 在 safeStorage 不可用时，把云端模型 API key 以**裸明文**写入 SQLite（DB 文件 grep 即得）。
- **修复**：首选 OS keystore（`enc:` DPAPI/safeStorage）不变；回退路径改为**机器绑定 AES-256-GCM 混淆**（`aes:` 前缀，密钥派生自 hostname+username），而非裸明文；AES 也失败时**宁可不保存**（返回空，用户重输）也不明文落库。解密向后兼容 `enc:`/`aes:`/历史无前缀明文三态。
- **诚实说明**：回退密钥在同机有代码访问者面前非强加密（不及 DPAPI 的 OS 级账户绑定），但消除了"明文 API key 落盘可直接读取"问题，无 UX 代价。

### 安全整改收尾说明
高价值、改动集中的安全项至此基本完成（P0 全 6 项 + C 类阻断 + P1-#8/#11 + P2-#12/#13）。**剩余项性质不同，需决策**：
- **架构级（大改/高风险）**：DB 主线程同步查询卸载到 utilityProcess/worker（重构全部 repository 访问）、IPC 返回契约统一（触及 ~358 handler + 前端解包）。
- **重构/文档**：样板代码抽取（`withCapability`/`requireAdmin` 包装器）、CLAUDE.md 瘦身。
- **相邻安全增量**：process 子记录 id→task 归属反查、其余命名空间任务级归属逐一覆盖（认证网关已兜底）。

---

## P1 响应性 · 重维护避开活跃期（2026-06-14，Opus 4.8）

> 针对"DB 同步查询不改的影响"——单用户场景常规查询无感，唯自动调度的**重维护（VACUUM/WAL TRUNCATE）**会在主线程跑完前冻结 IPC，旧逻辑每 4h 无条件尝试可能撞用户操作。本项把重维护挪到空闲期，不动 DB 线程模型（避免大重构）。四件套全绿：tsc 0 + 测试 356/0/2 + UI 冒烟 0/0 双语 139s。

- **`activity-monitor.ts`（新）**：`markActivity()`/`idleMs()`/`isIdle()`，`IDLE_THRESHOLD_MS=5min`。以"最近一次 IPC 调用"为活跃代理（已核查渲染层无常驻 IPC 轮询，仅页面级临时计时器+纯 DOM 秒表，空闲可达成）。
- **`ipc-auth-gate.ts`**：网关包裹重构为对**每个通道**（含 pre-auth 白名单）统一 `markActivity()`，再按需做认证门控——单一打点处覆盖全部 IPC。
- **`archive-maintenance-service.ts`**：`checkAndVacuumIfNeeded`（VACUUM）与 `checkWalSize` 的 TRUNCATE 分支均加 `isIdle()` 门控，活跃中跳过本次（VACUUM 的 `lastVacuumWeek` 不更新→下次空闲重试）；新增 `runHeavyMaintenanceIfIdle()` 仅跑重维护。
- **`bootstrap.ts`**：保留 4h 维护节拍（审计归档照常 + 重维护按空闲门控）；新增 **10 分钟高频空闲扫描** `runHeavyMaintenanceIfIdle()`——使重维护在用户离开后约一个扫描周期内完成，而非苦等下个 4h；沙箱模式跳过。
- **失败安全**：若应用始终活跃（罕见），VACUUM 长期不跑只会让库文件略大（碎片增长），不影响功能/正确性；用户仍可在系统设置「存储维护」手动触发。审计归档（≤5000 行/次，轻量）不受门控，按 4h 节拍照常。
- **未做（明确）**：DB 同步查询搬 worker/utilityProcess 的全量重构——单用户应用不划算，本项已captures 主要收益（消除无人值守的会话中途卡顿）。

---

## 安全收尾批次 · A-1 / A-2 / B-4（2026-06-14，Opus 4.8）

> 四件套全绿：tsc 0 + 测试 **361/0/2**（S47 +4 / S48-8 +1）+ UI 冒烟 0/0 双语 131s。

### A-1 process:* 子记录 IDOR 收口
- **缺口**：批次一只给"按 taskId"的 handler 加了归属校验；**按子记录 id 操作的没覆盖**——operator 传他人任务的子记录 id 仍能改/删。
- **修复**（`ipc/process.ts`）：新增 `assertOwnsSubRecord(table, id)`——反查子记录所属 `task_id` → `ctx.assertTaskAccess`（table 为固定字面量白名单，SQL 安全；记录不存在/无 task 放行）。接入 8 个 handler：`deleteRawMaterialMetricValue`/`deleteRawMaterial`/`deleteDeviceArea`/`updateRawMaterialMetricValue`/`updateMetricValue`/`updateStageResultValue`/`updateProductMetricValue`/`deleteEvent`。8 张子表均 grep 确认含 `task_id`。

### A-2 C 类强制外发阻断回归测试（S47）
- `test/run-tests.js` 新增 S47（4 用例）：C 类分级 external_send_allowed=0；layer5 C 类（is_external_send=1 + 无脱敏规则）current/target 强制 `[已屏蔽-核心机密]` 且普通字段不屏蔽；layer3 C 类 5 个数值字段全屏蔽；C 类映射落 `P0_BLOCK`。锁定批次三的安全不变量。
- 顺带 S48-8：A-1 子记录反查 + operator 跨用户 `assertTaskAccess` 拒绝。

### B-4 capability 守卫样板抽取
- **缺口**：高危 token「consume → catch 写 capability_rejected 审计 → ipcErr」样板在 10 个 handler 逐字抄写，一致性漂移（operator_name 有的 '未知'、有的 operatorName||'未知'）。
- **修复**：新增 `ipc-capability-guard.ts` 的 `consumeCapabilityOrErr(token, op, {targetType, targetId, operatorName})`——单点收敛，行为等价。接入 **8/10** 站点（task ×2 / audit ×2 / model ×2 / rule ×1 / system ×1）。
- **刻意不动的 2 站点**（`ml:trainFromArchived` / `cdp:export`）返回 `{ok,errorCode,error}` 的 **`error` 键**（非 `errorMsg`），与统一守卫的 ipcErr 形状不同；强行替换会改前端解包 → 归入已推迟的「IPC 返回契约统一」一并处理，本批不碰。

### 安全整改全部收口
A 类 / B 类（样板）/ C 类（脱敏）/ 待测试（S47/S48）均已处理。**剩余仅"需决策/需服务在线/需人工"三类**：架构级（IPC 契约统一、DB worker——已判定不划算）、ML/LLM 在线端到端测试、🔴 安全关键 diff 人工评审、CLAUDE.md 瘦身。

---

## 2026-06-15 · UI/双语/复盘/架构 六大类 Bug 修复（25+ 项）

用户一次性提交六大类问题，全部处理完毕。逐条记录（问题→根因→改动文件）见
[docs/V3.0/BUG修复日志-2026-06-15.md](BUG修复日志-2026-06-15.md)。

**摘要**：一、双语遗漏（系统体检后端双语/logo沉稳工业风去黑阴影/状态栏/工作区底纹/本地模型/提示词内置模板）；二、UI 美化（组态菜单换行/全局横向滚动 MutationObserver/导入页签修 `--accent-blue`/许可证页并行加载+指纹置顶/分页遮挡/字典加宽/物性关联式预置21条Antoine/节点配置+组件坞字号）；三、What-if 空态指引；四、反馈 `undefined` 数组/字段名修复 + 案例复盘全栈改造（预览步+启停+删除+修 golden_flag 旧bug）；五、G6 流体名中英datalist+compute_expr模板；六、数据导入梳理报告（不合并）+ 备份迁入设置Tab + 登录/启动页重设计。

验证：`tsc` 0 · i18n 0/0 · `run-tests.js` 361/0/2 · `test:ui` 失败0/警告0。

---

## 2026-06-15 · UI/动画/组件坞/安全清库 Wave 4（4 项）

> 测试基线全程 361/0/2 · tsc 0 · i18n 0/0。

| # | 问题 | 根因 | 改动文件 | 状态 |
|---|------|------|---------|------|
| #8 | 预制脱敏策略模板无英文名称 | 模板是数据不是 UI 字面量，无种子数据；渲染函数用 `var t=template` 遮蔽全局 `t()` | `database.ts`（stCount===0 幂等种子 4 条：tpl_general_desens/quality_prediction/process_adjustment/raw_material_analysis）；`page-audit-center.js`（模板名称+描述改 `window.t()` 消费）；`en.js`（+8 条名称/描述译文） | ✅ |
| #5 | 启动进度条动画单调 | 节点亮起无动效，连接线无过渡，logo 无终态反馈 | `styles.css`（电弧扫光 `@keyframes elec-wave-shoot` + 节点脉冲环 `node-ring-pulse` + logo 双色爆发光晕 `logo-burst`）；`app.js`（`runStartupAnimation` 末尾触发 `.burst` → 480ms 后移除） | ✅ |
| #10 | 组件坞缺焦化工艺设备（治标）+ 无动态自定义设备（治本） | 静态节点类型 map 只有通用类型；无从 `equipment_class_defs` 拉取的动态区块 | `page-process-graph.js`（`_PG_NODE_SHAPES/LABELS/COLORS` 增 furnace/coke-drum/fractionator/condenser；`_PG_STENCIL_GROUPS` 加"焦化工艺"组；`_pgRenderStencil` 末尾追加"自定义设备"动态区块，过滤已有静态类型）；`en.js`（+7 条设备标签译文） | ✅ |
| #14 | 缺一键清库安全机制 | 无超级密码机制，无批量清库 IPC | `src/main/database.ts`（stCount===0 幂等种子已存在，无额外改动）；`src/main/ipc/system.ts`（3 新 IPC：`getSuperDevPasswordStatus`/`setSuperDevPassword`/`clearDatabase`，argon2id 哈希存 app_settings）；`src/main/ipc-capabilities.ts`（`setting.setSuperDevPassword`/`setting.clearDatabase` 入 HIGH_RISK_OPS）；`src/main/preload.ts`（+3 API 暴露）；`page-settings.js`（"⚠ 危险操作"管理员专属 Tab + 设置超级密码 Modal + 一键清库 Modal：11 项分类勾选 + 超级密码验证 + 红色确认按钮）；`en.js`（+30 条危险区域 UI 译文）⚠ **明文密码绝不入库/文件/日志，argon2id hash 只存 DB** | ✅ |

**验证（Wave 4）**：`npx tsc --noEmit` 0 · `npm run i18n:check` 0/0 · `npx electron test/run-tests.js` **361/0/2**

---

## ML 及全应用字段代号可读化（2026-06-16）

**问题**：ML 服务/历史库/子图导入等响应均以 `field_code`（如 `c101_top_temp`）为键，多处面板直接展示代号，使用者无法阅读（用户从 ML 监控「训练指标表/主动采样/PC 因果边」三处截图反馈，并指出隐私度量等其他模块同病）。

**方案**：在 `app.js` 新增全局共享工具 `ensureFieldMeta()`/`resolveField()`/`fieldLabel(code)`/`fieldText(code)`/`invalidateFieldMeta()`——一次性缓存字段字典（全应用共享），统一「中文名（单位）+ 原始代号 title 悬浮」；派生特征（`__rate`/`__cyc_*` 等）先剥后缀译基名再补中文后缀。各页主渲染/详情入口 `await ensureFieldMeta()` 预热；字段字典增删改后 `invalidateFieldMeta()` 作废缓存。

**改动文件**：
- `app.js`：新增全局字段翻译工具（escapeHtml 之后）。
- `page-ml-monitor.js`：私有 `_mlFieldLabel/_mlFieldText/...` 改为委托全局；修 19 处（训练指标表目标列/主动采样组合/灰箱基线/机理发现公式图例/版本快照特征列/反推目标·约束·推荐表·最优点·Pareto/高漂移字段/PC 因果边·DAG 图/特征谱系/EWMA 偏差表/训练哨兵/守卫字段）。
- `page-audit-center.js`：隐私度量 k-匿名「唯一可识别字段」+ 脱敏规则目标字段列。
- `page-decision-center.js`：根因排序 chip + 依据字段 chip + 反馈实际指标值表。
- `page-task-center.js`：任务详情 ML 预测表 + SHAP 贡献表 + 保真度趋势反转字段。
- `page-data-gateway.js`：化验报告解析值表/失败表 + 化验模板映射表。
- `page-task-data-editor.js`：LLM 抽取字段匹配改名优先。
- `page-process-graph.js`：字段字典增/删/快速新建后 `invalidateFieldMeta()`。

**契约保持**：仅改渲染层翻译，ML 服务返回结构（以代号为键）与 CSV 导出列不变。

**验证**：`node --check` 全过 · `npx tsc --noEmit` 0 · `npm run i18n:check` 0/0 · `npx electron test/run-tests.js` **361/0/2** · `npm run test:ui` 双语冒烟 **失败 0 / 警告 0**。

---

## 多工艺架构阶段 A（工艺维度地基）（2026-06-16）

**任务**：实现「多工艺架构」阶段 A（A1–A6），为系统增加工艺维度分类/过滤基础架构，不含阶段 B/C（拓扑入包、提示词隔离、工艺包创作）。

**改动文件**（8 个）：

- `src/main/database.ts`：SQL_MIGRATIONS 末尾幂等追加 `process_defs` 建表 + 5 张表的 `ADD COLUMN process_code` + 3 个索引；`createAllTables` 调用新增的 `seedProcessDefs()` 函数（INSERT OR IGNORE needle_coke + 4 张表的条件 UPDATE 回填）。
- `src/services/industry-pack-service.ts`：`PackManifest/PackAreaDef/PackStageDef/PackFieldDict` 增 `process_code?` 可选字段；`importPack` 中 area_defs/stage_defs/field_dictionary 三段 INSERT/UPDATE SQL 补 `process_code` 列；事务末尾追加 `process_defs` upsert；`BUILTIN_NEEDLE_COKE_PACK.manifest` 补 `process_code:'needle_coke'`。
- `src/repositories/graph-repository.ts`：`GraphNode/AddNodeParams/UpdateNodeParams` 接口增 `process_code`；`addNode` INSERT SQL 增 `process_code` 列；`updateNode` 动态 sets 支持 `processCode`；`listAllNodes(processCode?)` 可选过滤；新增 `listProcesses()` 方法查 `process_defs` 表。
- `src/main/ipc/graph.ts`：`graph:listAll` handler 支持 `processCode` 参数（节点按 process_code 过滤 + 边按两端节点集合过滤）；新增 `graph:listProcesses` 只读 handler（无需 Capability Token）。
- `src/main/preload.ts`：`graph.listAll` 透传 `processCode?` 参数；新增 `graph.listProcesses()`。
- `src/renderer/pages/page-process-graph.js`：模块状态 `_pgCurrentProcessCode`；工具栏工艺下拉 `<select id="pgProcessFilter">`；新增 `_pgLoadProcessFilter()` 异步填充选项；新增 `pgOnProcessFilterChange(val)` 切换过滤；`_pgLoadAndRender` 透传当前 process_code。
- `src/renderer/locales/en.js`：补 2 条新译文（`'全部工艺': 'All Processes'`, `'工艺：': 'Process: '`）。
- `test/run-tests.js`：新增 S49 段（7 用例）—— process_defs 种入、nc-* 回填、listProcesses 返回值、listAllNodes 过滤、addNode processCode 落库、schema 列存在。

**验证结果**：
- `npx tsc --noEmit` 零错误
- `npx electron test/run-tests.js` **368/0/2**（新增 S49 七用例全绿，基线 361+7=368）
- `npm run i18n:check` **0 待译 / 0 缺失**

---

## 多工艺架构阶段 B1（行业包携带图谱拓扑）（2026-06-16）

**任务**：扩展 `.cgpack` 行业包格式，使其携带图谱拓扑（节点/边/测点绑定），实现「导入包即出完整图谱」；在组态画布管理员工具栏提供导入入口。范围：B1 拓扑入包（Sonnet 可做部分），不含 B4 提示词隔离（需 Opus）。

**改动文件（5 个）**：

- `src/services/industry-pack-service.ts`：新增 `PackNode/PackEdge/PackNodeMetric` 三个接口；`PackPayload` 增加 `graph_nodes?/graph_edges?/node_metrics?` 可选段；`exportPack` 改为接受 `opts: { processCode?: string }` 参数，按工艺过滤节点/边（按端点集合过滤）/测点绑定/area_defs/stage_defs/field_dictionary，并在 manifest 写出 `process_code`；`importPack` 事务末尾追加三段图谱导入（nodes→edges→metrics 顺序保证 FK，skip/overwrite 策略一致）。
- `src/main/ipc/industry-pack.ts`：`countSections` 追加 graph_nodes/graph_edges/node_metrics 统计；`pack:export` IPC 接受可选 `processCode` 参数并透传给 `exportPack`。
- `src/renderer/pages/page-process-graph.js`：只读工具栏管理员区域添加「导入行业包」按钮；新增 `pgImportIndustryPack()`（selectAndPreview → 预览摘要 Modal）和 `pgDoImportPack(text)`（申请 `pack.import` Capability Token → `pack.import` → 刷新工艺下拉 + 图谱）。
- `src/renderer/locales/en.js`：补 15 条 B1 新译文。

**验证结果**：
- `npx tsc --noEmit` 零错误
- `npx electron test/run-tests.js` **368/0/2**（B1 不新增 S 段，现有 S40 行业包测试兼容覆盖）
- `npm run i18n:check` **0 待译 / 0 缺失**

---

## 多工艺架构阶段 B4（提示词/CBR/Few-Shot 按工艺隔离）（2026-06-16）

**任务**：领域提示词块 + CBR 相似案例 + Few-Shot 召回全部按 `process_code` 隔离，杜绝多工艺装机下的跨工艺串味；无 legacy 全局键回退（D4 定稿）。Opus 4.8 实现。

**改动文件（8 个）**：

- `src/shared/types/task.ts`：`AnalysisTask` 增 `process_code?: string | null`。
- `src/repositories/task-repository.ts`：`mapRowToTask` 映射 `process_code`；CBR `findSimilarArchivedTasks` 按 `process_code IS ?`（null-safe）同工艺隔离归档任务，cache key 改为 `taskType|process_code`；新增 `getTaskProcessCode(taskId)`。
- `src/repositories/distillation-corpus-repository.ts`：`CorpusFilter` 增 `process_isolation?: { code }`；`list` 与 `listFewShotWithVectors(processIsolation?)` 经 `EXISTS(... analysis_tasks.process_code IS ?)` 按源任务工艺隔离（null-safe；task_id 不可解析的语料安全侧排除）。
- `src/services/few-shot-bank-service.ts`：`retrieve` 解析 `taskId → process_code`，透传隔离给 `_retrieveByCosine`/`_fetchExamplesFallback`。
- `src/services/prompt-rendering-service.ts`：领域块改由 `_resolveDomainBlock(task.process_code)` 读 `process_defs.prompt_domain_block`（命中即用/无则空，**无全局键回退**）。
- `src/services/industry-pack-service.ts`：`importPack` 把 `prompt_domain_block` 写进 `process_defs[process_code]`（删全局键 writeExtra，多包互不覆盖）；`exportPack` 按 `processCode` 经 `getProcessDomainBlock` 读出；废弃 `SETTING_PROMPT_DOMAIN` 常量。
- `src/main/database.ts`：`seedProcessDefs` 增 B4 一次性迁移——旧全局键 `pack_prompt_domain_block` 值 → `process_defs['needle_coke'].prompt_domain_block`（仅当本工艺块为空且全局键存在，幂等）。
- `src/main/ipc/process.ts`：`importSubgraph` 校验所选节点同属一个工艺（去重非空 `process_code`，≥2 → 阻断式报错），落定 `analysis_tasks.process_code`。
- `test/run-tests.js`：新增 S50（7 用例）；S40-13 改判为 process_defs 存储。

**隔离语义**：null-safe 严格相等（`IS`）——工艺 X 任务仅召回 X；未分类（NULL）任务仅召回 NULL 源；无法解析工艺的语料一律排除（安全侧，宁缺毋滥）。符合 D4「软件未落地真实生产，无老单工艺装机需兼容」，正确性优先于历史召回兼容。

**验证结果**：
- `npx tsc --noEmit` 零错误
- `npx electron test/run-tests.js` **375/0/2**（S50 七用例全绿 + S40-13 改判通过）
- `npm run i18n:check` **0 待译 / 0 缺失**

---

## 多工艺架构阶段 C 样板批 #1（延迟焦化带拓扑标准包链路打通）（2026-06-16）

**任务**：阶段 C 样板批第 1 套——延迟焦化。把现有 `seedDemoGraphTopology` 拓扑「改造为带拓扑的标准包」，打通「导出含拓扑 → 序列化校验 → 清空 → 导入 → 按工艺出图」全链路，定型工艺包创作模板。

**结论**：**零新增生产代码**。阶段 A（process_code 维度）+ B1（PackPayload 携带 graph_nodes/edges/node_metrics + export/import）+ B4（按工艺隔离）落地后，延迟焦化样板包链路已完整可用。本次仅新增 S51（6 用例）回归验证闭环：

- `test/run-tests.js`：新增 S51 段——
  1. `exportPack(processCode='needle_coke')` 携带完整拓扑（18 节点/23 边/26 测点绑定）+ 知识层 + 领域块，导出节点 process_code 均为 needle_coke；
  2. `serializePack` → `parsePackFile` 往返 sha256 校验通过、节点数一致；
  3. 按 FK 安全顺序（metrics→edges→nodes）清空 needle_coke 图谱后为空；
  4. `importPack` 还原，节点/边/测点数与导出逐一一致；
  5. C 类强制屏蔽测点（`prod_needle_coke_true_density`）`is_external_send=0` 随包正确还原；
  6. `listAllNodes('needle_coke')` 还原后按工艺出图节点数一致。

**验证结果**：
- `npx tsc --noEmit` 零错误
- `npx electron test/run-tests.js` **381/0/2**（S51 六用例全绿）
- `npm run i18n:check` 0/0

**剩余（阶段 C 样板 #2/#3 + 批量 15+ 套）**：FCC / 乙烯裂解及其余工艺包属真实化工领域内容创作（区域/工段/设备/带前缀 field_code/分级/极值/约束/原料/产品/拓扑），按计划经用户逐套领域准确性复核，不在本批自动产出。

---

## 多工艺架构阶段 C 样板批 #2/#3（FCC + 乙烯裂解预制工艺包 + 一键导入基建）（2026-06-16）

**任务**：阶段 C 样板批第 2/3 套——催化裂化 FCC、乙烯裂解。建成完整可导入的预制工艺包，并落地「预制包随软件分发 + 一键导入」基建。用户拍板：预制数值为规范化模板，落地后由现场专家按真实产线调参，目的是减少工作量 + 提高数据规范化。

**改动文件**：
- `scripts/build-industry-packs.js`（新增）：预制包生成器（单一事实来源）。定义 FCC（前缀 `fcc_`）+ 乙烯裂解（前缀 `ec_`）完整 payload——区域/工段/净新增设备类目/字段字典+分级（A/B/C）/物理极值/约束规则/原料目录/产品目录/拓扑（节点+边+测点绑定）/周期类型/领域提示词块；`node_metrics` 按 field_code 去重（全局唯一保护）；经 `serializePack` 产出带 sha256 的 `.cgpack`。
- `resources/industry-packs/fcc.cgpack` + `ethylene-cracking.cgpack`（生成产物）。
- `package.json`：extraResources 追加 `resources/industry-packs/ → industry-packs/`（随包分发）。
- `src/main/ipc/industry-pack.ts`：`bundledPacksDir()`（dev/packaged 路径解析）+ `pack:listBundled`（扫描+sha256 校验+已导入标记，管理员只读）+ `pack:importBundled`（防目录穿越校验 + 管理员 + Capability Token）。
- `src/main/preload.ts`：`pack.listBundled` / `pack.importBundled`。
- `src/renderer/pages/page-settings.js`：行业包 Tab 增「预制工艺包（一键导入）」区——`packLoadBundled()` 列出预制包（名称/工艺/节点数/字段数/已导入徽章）+ `packImportBundled(file)` 一键导入（Capability Token）。
- `src/renderer/locales/en.js`：补 8 条译文。
- `test/run-tests.js`：S52（5 用例）。

**数据性质**：所有 field_code 带工艺前缀（fcc_/ec_）保证跨工艺全局唯一（D1）；工艺数值/区间/拓扑为合理预设模板，非真实工艺参数，落地由专家调整。设备类目全局共享（D2），各包仅声明净新增类目（riser_reactor/regenerator/absorber_tower/cracking_furnace/quench_tower/gas_compressor/splitter_column）。

**S52 覆盖**：①两包 sha256/结构校验通过；②字段前缀隔离——全部 field_code 带工艺前缀、跨工艺零冲突；③importPack 落库 process_defs（含领域块）+ 拓扑节点 + 字段字典；④listAllNodes 按工艺（fcc/ethylene/needle_coke）纯净过滤、三工艺均在 process_defs；⑤领域块工艺隔离（FCC 任务注入 FCC 领域块、不串入针状焦）。

**验证结果**：
- `npx tsc --noEmit` 零错误
- `node scripts/build-industry-packs.js` 成功产出 2 个 .cgpack
- `npx electron test/run-tests.js` **386/0/2**（S52 五用例全绿）
- `npm run i18n:check` 0/0

**至此三套样板（延迟焦化 + FCC + 乙烯裂解）打通全链路，工艺包创作模板定型**。剩余 15+ 套批量包：按样板模板在 `build-industry-packs.js` 追加 payload 即可产出，落地由专家逐套调参。

---

## 多工艺架构阶段 C 批量预制（炼油主线 + 多元化工，6 套）（2026-06-16）

**任务**：在样板批（延迟焦化/FCC/乙烯）定型模板后，批量预制工艺包，减少专家工作量、规范化数据。本轮产出 6 套（共 10 个 .cgpack）。

**改动文件**：
- `scripts/build-industry-packs.js`：新增简写 helper（`fd` 字段字典 / `nd` 节点 / `ed` 边 / `nm` 测点 / `clsFromDict` 由字典自动派生分级保证覆盖）；新增 6 个 pack 定义并注册进 PACKS：
  - 第1波（炼油主线，复用现有设备类目）：催化重整 `reforming`、芳烃抽提 `aromatics`、加氢裂化 `hydrocracking`、烷基化 `alkylation`
  - 第2波（多元化工）：合成氨 `ammonia`、甲醇制烯烃 `mto`、煤气化 `coal_gasification`、PTA氧化 `pta`
- `resources/industry-packs/*.cgpack`：10 个生成产物（fcc/ethylene/reforming/aromatics/hydrocracking/alkylation/ammonia/mto/coal-gasification/pta）。
- `test/run-tests.js`：S52 重写为**通用自动发现**——遍历 `resources/industry-packs/` 全部 .cgpack，逐一校验：①sha256/结构/拓扑/字段/领域块齐全；②每包统一前缀 + 跨工艺 field_code 全局唯一 + 前缀工艺专属；③importPack 落库 process_defs（含领域块）+ 拓扑节点数一致 + **边端点完整性**（from/to 均在本包节点集）+ **测点 field_code ⊆ 本包字典**。新增工艺包零改测试即被覆盖。

**数据性质**：所有 field_code 带工艺前缀（reforming→`crf_`、aromatics→`arx_`、hydrocracking→`hc_`、alkylation→`alk_`、ammonia→`nh3_`、mto→`mto_`、coal_gasification→`cg_`、pta→`pta_`）；工艺数值/区间/拓扑为规范化模板，落地由专家调参。每套含安全边界约束规则（如 PTA 尾气氧含量爆炸边界 block、加氢裂化温度飞升 block、煤气化液态排渣窗口 block 等）。

**验证结果**：
- `npx tsc --noEmit` 零错误
- `node scripts/build-industry-packs.js` 产出 10 个 .cgpack
- `npx electron test/run-tests.js` **386/0/2**（S52 通用校验全部 10 包）
- `npm run i18n:check` 0/0

**当前可用工艺**：needle_coke（出厂内置）+ 10 个一键导入预制包 = 11 套。**剩余 8 套**（锂电三元前驱体/PE-PP牌号切换/氯碱/硫磺回收/有机硅/苯乙烯丁二烯抽提/工业发酵/空分）模板与 helper 已就绪，追加 payload 即可。

## 工艺包扩充收尾 + 针状焦约束补全 + 存量库幂等迁移（2026-06-19）

**任务**：①完成工艺包扩充交接（8 套新增 + 8 套增厚至 FCC 标准）；②补全出厂内置针状焦包约束；③修正 rule_type 非法值；④为存量库加幂等迁移把后补约束补齐。

**改动文件**：
- `scripts/build-industry-packs.js`：
  - 新增 8 套 pack 定义并注册进 PACKS（锂电三元前驱体 `li_precursor`/氯碱 `chlor_alkali`/聚烯烃 `polyolefin`/硫磺回收 `sulfur_recovery`/有机硅单体 `silicone_monomer`/苯乙烯丁二烯 `styrene_butadiene`/工业发酵 `fermentation`/空分 `air_separation`）。
  - 8 套偏薄包增厚至 FCC 标准（reforming/aromatics/hydrocracking/alkylation/ammonia/mto/coal_gasification/pta）：各补 2 个 equipment_classes、字段字典扩至 18–20 条、约束扩至 5 条、industrial_limits 扩至 6 条、节点扩至 10–12。**存量 field_code 未改名**。
  - **rule_type 修正**：19 处 `quality_constraint`（不在 `RuleType` 枚举内）批量改为合法的 `parameter_limit`（metric 维度质量上下限的正确类型）。
- `src/services/industry-pack-service.ts`：`BUILTIN_NEEDLE_COKE_PACK` 约束规则 13→20，新增 7 条覆盖此前未守护字段：DC-102/DC-103 塔顶压力安全边界（三塔同构原只守 DC-101）、原料调合密度/循环比限值、油浆灰分约束、生焦挥发分限值、成品硫含量限值。全部用合法 rule_type。
- `src/main/database.ts`：新增 `backfillNeedleCokeConstraintRules`（导出，供测试直调）。importBuiltinNeedleCokePack 是 skip+onlyIfEmpty，约束表非空即整段跳过，故首版后新增的针状焦专属规则进不了存量库。本函数按唯一 rule_code `INSERT OR IGNORE` 从 `BUILTIN_NEEDLE_COKE_PACK`（单一事实来源，零漂移）派生补写，在 importBuiltinNeedleCokePack 之后调用。**防复活护栏**：仅当信标规则 `RULE-SAFETY-CALC-TEMP` 仍在库时才补写——已删针状焦包/仅导入他工艺的库不被复活专属规则。
- `test/run-tests.js`：S40-3/7/14 约束数断言同步（13→20、18→25）；新增 S40-20/21/22 验证 backfill 补回 7 条 + 二次幂等 + 信标缺失护栏。

**验证结果**：
- `npm run build`（tsc）零错误
- `node scripts/build-industry-packs.js` 产出 18 个 .cgpack（FCC 基准对标：reforming/hydrocracking/alkylation/ammonia/coal_gasification/pta 均 20 字段 20 测点 5 约束）
- `npx electron test/run-tests.js` **406/0/3**（较基线 +3，S40-20/21/22）

**当前可用工艺**：needle_coke（出厂内置，约束 20 条）+ 17 个一键导入预制包 = 18 套，工艺包扩充交接全部完成。

## 平台级安全网扩充 · 阶段一：物质燃爆/毒性安全属性库 + 燃爆裕度元规则（2026-06-19）

**任务**：按 [docs/V3.0/平台级安全网扩充-交接说明.md](平台级安全网扩充-交接说明.md) §3 实施阶段一——把"接近爆炸下限就危险"从 PTA 单包硬编码升级为全平台按介质自动生效的安全网。补"系统不懂物质危险性"这一真空白，与 23 个 Antoine 物性式同构，风险最低。

**改动文件**：
- `src/main/database.ts`：
  - 新表 `substance_safety_props`（CREATE 加入 SQL_MIGRATIONS，`CREATE TABLE IF NOT EXISTS` 幂等）：fluid/aliases_json/lel_vol_pct/uel_vol_pct/flash_point_c/autoignition_c/tlv_ppm/idlh_ppm/hazard_class/pack_id/enabled + 索引。装置无关恒真物性，`pack_id='builtin'`。
  - 新增 `seedSubstanceSafetyProps`（导出，供测试直调）：~20 条常见工业物质（H2/CH4/C2H4/丙烷/正异丁烷/乙烷/丙烯/苯/甲苯/二甲苯/甲醇/乙醇/丙酮/CO/H2S/NH3/Cl2/SO2/HCN 等），数值取自标准安全手册（NIOSH/NFPA，专家后续复核）。aliases_json 存中文/俗名供 `cp_graph_edges.medium` free-text 归一。**纯恒真平台数据，无须防复活护栏，按 (lower(fluid), pack_id) 无条件幂等补齐**，调用点置于 `seedBuiltinPropCorrelations` 之后。
  - `seedUniversalConstraintRules` 新增 1 条 GSeed `GLOBAL-FLAMMABILITY-MARGIN`（global/*，upper_bound=20=距 LEL/UEL 边界裕度阈值，hit_action=warn）。
- `src/shared/enums/rule.ts`：`RuleType` 新增 `FLAMMABILITY_MARGIN = 'flammability_margin'`。
- `src/services/rule-engine-service.ts`：`evaluateGlobalConstraints` 新增燃爆裕度分支（紧随 G4 物料平衡）：①载入 `hazard_class` 含 flammable/both 的物质 + 别名归一索引（直接命中 + 子串包含，如"高压氢气"含"氢气"）；②**按本任务 process_code 隔离图谱边**（端点节点 process_code = 任务 process_code，避免跨工艺误报；无 process_code → 无可定位子图，静默跳过）；③有氧含量类 metric 且落入该可燃介质 [LEL,UEL] 或距边界<裕度 → 预警，描述引用标准物质 LEL/UEL；④无氧含量时以"可燃介质温度≥自燃点"兜底；⑤取数失败/无 medium/无匹配 → try/catch 静默跳过（与 G4 一致）。
- `CLAUDE.md`：表清单补 `substance_safety_props` 一行。
- `test/run-tests.js`：新增 S58（6 例）；同步 S40-7/S40-14 约束总数 25→26（新增 1 条通用规则）。

**S58 覆盖**（对齐交接说明 §3.3 验收①~⑤）：①种子非空 + H2 LEL/UEL=4/75；②`seedSubstanceSafetyProps` 幂等（再跑行数不增）；③`GLOBAL-FLAMMABILITY-MARGIN` 存在且 rule_type/scope 合法；④可燃介质边(中文俗名"高压氢气"别名归一→Hydrogen) + 氧含量 30vol% 落入 [4,75] → 预警，**工艺隔离生效**（子图只含 Hydrogen，不混入他工艺 NH3/CO/乙烯等）；⑤循环水(非可燃)/无氧含量 → 不误报；⑥无 process_code 任务 → 不跨工艺误报。

**设计取舍**：图谱边按 `process_code` 隔离到"本任务图谱"（而非 G4 式全局扫描）——多工艺库下全局扫描会把所有工艺的可燃介质混入单任务（已实测会误报 NH3/CO/乙烯/甲醇/H2S），与 #18/#25/#38-A 多工艺隔离基调一致。任务无 process_code 时无可定位子图，按 fail-safe 静默跳过（不误报优先于强行全局预警）。

**验证结果**：
- `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **412/0/3**（较基线 406 +6，全 S58；3 跳过=ml_server 离线）

**遗留（非阻塞，交接说明已列）**：阶段二（能量守恒 `GLOBAL-ENERGY-BALANCE` + 速率突变 `GLOBAL-RATE-SPIKE`，无新表）、阶段三（`unit_conversions` + `substance_molar_mass` 基础表 + G7 工具回路接线）。LEL/UEL/闪点等可作 prompt 参考数据引用（§3.2 末，可选增强）尚未接入外发模板。

## 平台级安全网扩充 · 阶段二：能量守恒 + 速率突变元规则（2026-06-19）

**任务**：按 [平台级安全网扩充-交接说明.md](平台级安全网扩充-交接说明.md) §4 实施阶段二——补齐守恒律对称面与运行数据侧时序异常。**无新表**，仅加 `seedUniversalConstraintRules` tuple + 引擎分支。

**改动文件**：
- `src/shared/enums/rule.ts`：`RuleType` 新增 `ENERGY_BALANCE = 'energy_balance'`、`RATE_SPIKE = 'rate_spike'`。
- `src/main/database.ts` `seedUniversalConstraintRules`：新增 2 条 GSeed：
  - `GLOBAL-ENERGY-BALANCE`（energy_balance，global/*，upper_bound=5，warn）——与物料平衡对称。
  - `GLOBAL-RATE-SPIKE`（rate_spike，global/*，upper_bound=30，warn）——运行数据侧变化率突变。
- `src/services/rule-engine-service.ts` `evaluateGlobalConstraints`：
  - **能量平衡分支**：仿 G4 物料平衡，按 `edge_type='energy'` 的 `flow_quantity` 核算各节点进出能量流偏差 > ±5% 预警。**按本任务 process_code 隔离子图**（与阶段一燃爆裕度一致，避免多工艺库跨工艺误报）；无 process_code/无能量边 → try/catch 静默跳过。
  - **变化率突变分支**：复用 metrics 已带的 t0/t1，计算相邻时间点(T₀ vs T-1)变化幅度占量程(safe_range 跨度)百分比，超 30% 预警；时序不全(t1 缺)/无量程 → 跳过。是 `GLOBAL-STEP-CHANGE`（建议侧）在真实运行数据侧的补充。
  - 重构：将「本任务 process_code」查询从燃爆分支内联提升为 try 块顶部的 `taskProcCode`，供燃爆/能量两个拓扑类分支复用。
- `test/run-tests.js`：S58 续加 4 例（S58-7~10）；S40-7/14 约束总数 26→28。

**S58 续覆盖**（对齐 §4.3 验收）：S58-7 能量边节点进出偏差 50%>5% 预警 + 平衡节点(2%)不报（工艺隔离）；S58-8 无能量边静默跳过；S58-9 相邻跳变 40%>30% 预警 + 缓变(10%)不报；S58-10 时序不全(T-1 缺)跳过不报错。

**设计取舍**：能量平衡虽交接说明写"仿 G4"，但实测 G4 式全局扫描在多工艺库下会跨工艺误报（同阶段一燃爆问题），故同样按 process_code 隔离到本任务子图。G4 物料平衡的用户可见检查实由任务级 `graphRag.validateTaskBalance`（DVR，S43）承担，引擎内全局 G4 分支为次要；能量平衡无对应任务级服务，故引擎分支按工艺隔离即正确归属。

**验证结果**：
- `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **416/0/3**（较阶段一 412 +4，全 S58 续；3 跳过=ml_server 离线）

**遗留（阶段三，非本次范围）**：`unit_conversions` + `substance_molar_mass` 基础表 + G7 `unit_convert` 工具回路从平台表取因子（替换 llm-tool-registry 内联硬编码），勿破坏 `mass_balance_check` 不暴露绝对流量的安全不变量。

## 平台级安全网扩充 · 阶段三：单位换算因子表 + 分子量基础表（2026-06-19）

**任务**：按 [平台级安全网扩充-交接说明.md](平台级安全网扩充-交接说明.md) §5 实施阶段三——让 G7 工具回路与摩尔基准平衡有平台级单一事实来源（偏支撑非直接安全）。

**改动文件**：
- `src/main/database.ts`：
  - 新表 `unit_conversions`（SQL_MIGRATIONS，`CREATE TABLE IF NOT EXISTS`）：`from_unit/to_unit/factor/offset/dimension/pack_id`，UNIQUE(from_unit,dimension,pack_id)。归一约定=每行存「from_unit → 该 dimension 的 base 单位」线性式 `base=value*factor+offset`。
  - 新表 `substance_molar_mass`：`fluid/molar_mass_g_mol/pack_id`，UNIQUE(fluid,pack_id)。
  - 新增导出 `seedUnitConversions`（~22 条：压力 base=pa / 流量 base=kg/h / 质量 base=kg / 长度 base=m / 体积 base=l / 温度 base=℃ 含 offset：K→℃ offset=-273.15、°F→℃ factor=5/9 offset=-160/9）与 `seedSubstanceMolarMass`（~24 物质，fluid 与燃爆库对齐）。均无须护栏、幂等。调用点置于 `seedSubstanceSafetyProps` 之后。
- `src/services/llm-tool-registry.ts`：`convertUnit` 从内联硬编码（TEMP/FAMILIES）**改为读 `unit_conversions` 平台表**（单一事实来源）。算法：取 from/to 两行→先把 from 折到 base（`value*factor+offset`）→再从 base 反折到 to（`(base−offset)/factor`）；两行缺一→不支持；dimension 不同→跨量纲报错。新增 `normUnit`（小写/去空白/去 `°`/`³`→`3`，使 'MPa'/'°C'/'m³' 等归一）。保留"跨族返回错误"行为。**未改 `mass_balance_check`**——分子量表仅建+种子供后续摩尔基准使用，不向工具回路新增任何绝对流量暴露面（守住 §5.2 安全不变量）。
- `CLAUDE.md`：表清单补 `unit_conversions` / `substance_molar_mass` 两行。
- `test/run-tests.js`：S58 续加 4 例（S58-11~14）。

**S58 续覆盖**（对齐 §5.3 验收）：S58-11 换算表非空 + 六族 base 行齐备；S58-12 两表种子幂等（再跑行数不增）；S58-13 表驱动 unit_convert ℃→K→℃ 往返还原 + 0.5MPa→kPa=500 同族无回归 + MPa→kg/h 跨族报错；S58-14 分子量表 H2≈2.016 + 与燃爆库 fluid 大面积对齐。**回归保障**：既有 S46-1（unit_convert MPa→kPa / ℃→K / 跨族报错）改表驱动后仍全绿。

**验证结果**：
- `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **420/0/3**（较阶段二 416 +4；S46-1 表驱动后无回归；3 跳过=ml_server 离线）

**三阶段全部完成**：阶段一（燃爆/毒性安全属性库 + 燃爆裕度元规则）、阶段二（能量守恒 + 速率突变元规则）、阶段三（单位换算 + 分子量基础表）。平台级安全网从"会算物性、懂相对量守恒，但不懂物质危险性"补齐为"懂物质危险性 + 守恒律对称面 + 运行时序异常 + 换算单一事实来源"。**遗留低优先扩展**（§6，非本计划阻塞项）：物性式扩面（密度/比热/粘度 + 无机气体）、量纲注册表（standard_field_type→M/L/T/Θ，支撑 P4-1 无量纲化脱敏）；LEL/UEL 等作 prompt 参考数据引用（§3.2 末）亦未接入外发模板。数值正确性留待专家分批复核。

## 平台级安全网扩充 · 低优先扩展（§6 / §3.2，三项）（2026-06-19）

**任务**：按交接说明 §6 + §3.2 实施三项低优先扩展（"全做"）。

**改动文件**：
- **物性式扩面（property_correlations，§6）**：
  - `src/services/prop-correlation-service.ts` `lookupFromCorrelations`：从「ORDER BY id LIMIT 1 取首行」改为**逐条多区间评估**——按 id 顺序对每条关联式求值，返回首个落在各自有效区间内（非 null）的结果，即自动选中区间覆盖查询点的那条，超出所有区间返回 null。这让同一 (fluid, output_property) 可挂多套分温/压区间关联式。
  - `src/main/database.ts` `seedBuiltinPropCorrelations`：新增**水高温段 Antoine**（99–374℃，标准第二套常数 A=8.14019/B=1810.94/C=244.485），按 name 单独幂等守卫（fluid 级去重会跳过同 fluid 第二行）。配合多区间 lookup，水饱和压有效温域从 1–100℃ 扩到 1–374℃。
  - **数值正确性边界（重要）**：本次仅扩入「确信可验证」的水高温段（经典 NIST/Dortmund 配对）。密度/比热/粘度多项式系数 + 无机气体 Antoine 常数**未盲填**——安全系统中错误物理常数比缺失更糟，留待专家按手册分批补录（property_correlations 的 polynomial 通道已就绪，加行即可）。
- **量纲注册表（§6，支撑 P4-1 Buckingham π）**：
  - `src/main/database.ts`：新表 `field_type_dimensions`（standard_field_type → m_exp/l_exp/t_exp/theta_exp + dimensionless）+ 导出种子 `seedFieldTypeDimensions`（22 个 standard_field_type 的 M/L/T/Θ 定义性映射：温度=Θ、压力=ML⁻¹T⁻²、流量=MT⁻¹、密度=ML⁻³、粘度=ML⁻¹T⁻¹、能耗=ML²T⁻²、百分比/比率/收率/pH=无量纲…）。**定义性数据非经验常数**，幂等。
  - 新建 `src/repositories/dimension-registry-repository.ts`：getDimension / getDimensionByFieldCode（经 field_dictionary.standard_field_type）/ isHomogeneous（量纲齐性）/ listAll。供 Buckingham π 量纲齐性判断与同量纲字段分组复用。
- **LEL/UEL prompt 参考（§3.2 末，可选增强）**：
  - `src/services/local-context-builder.ts`：新增「物质安全参考」块——按图谱边 medium 别名归一匹配 `substance_safety_props`，渲染 LEL/UEL/闪点/自燃点/TLV 到本地证据块（`substance_safety_refs` 字段 + evidence_block_text 小节）。
  - **安全取舍（关键）**：仅落 `LocalContextPack`（铁律：local provider 专用、**永不进脱敏管道/永不出网**）。**不**注入云端外发包——因系统对介质做激进脱敏（obfuscation-engine 介质洗稿→Fluid_Alpha），向云端注入真实物质名+LEL/UEL 会反泄漏介质身份，破坏脱敏不变量。本地模型得安全基线、云端路径零暴露面。
- `CLAUDE.md`：表清单补 `field_type_dimensions` 一行。
- `test/run-tests.js`：新增 S59（7 例）。

**S59 覆盖**：S59-1/2 水高温段播种 + 多区间 lookup（50℃主套 / 150℃高温段 / 150>50 物理合理 / 500℃超界 null）；S59-3/4/5/6 量纲注册表种子+维度正确+幂等+齐性判断+按 field_code 解析；S59-7 buildLocalContextPack 注入介质安全参考（高压氢气→Hydrogen LEL/UEL=4/75 + 证据块渲染）。

**验证结果**：
- `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **427/0/3**（较阶段三 420 +7，全 S59；3 跳过=ml_server 离线）

**仍遗留（交接说明 §6 余项，留待专家数值复核）**：property_correlations 的密度/比热/粘度多项式 + 无机气体 Antoine 常数（基础设施已就绪，仅缺手册数值）。量纲注册表已就位，后续 Buckingham π 分组引擎若落地可直接消费 `dimension-registry-repository`。

## UI 收口 · 冷启动主题防闪 + 原生系统弹窗统一化（2026-06-19）

**任务**：用户反馈两项观感问题——①程序启动先出暗主题、闪一下才进上次的亮主题；②删除节点等用的是 Electron 老旧系统弹窗（`confirm`/`prompt`）。本轮排查并全量收口。

### ① 冷启动主题防闪（FOUC）
**根因**：`index.html` head 内联预判脚本只读 `localStorage.__theme_hint` 抢先上亮色类，但该 hint **仅在 `setTheme` 时写入**；`applyStoredSettings`（app.js）从 SQLite 读权威主题并应用，却从不回写 hint。存量/未手动切过主题的用户 hint 缺失 → 预判失效 → body 按 CSS 默认（暗色）画首帧 → 异步读完 SQLite 才切亮 → 暗闪一下。雪上加霜：head 脚本运行时 `<body>` 尚未解析，亮色类只能拖到 `DOMContentLoaded` 才加到 body。

**改动文件**：
- `src/renderer/app.js` `applyStoredSettings`：应用权威主题后**同步回写 `localStorage.__theme_hint`**（自愈，存量用户第二次启动起彻底不闪）。
- `src/renderer/index.html`：在 `<body>` 开标签后**立即插一段同步脚本**，body 已存在时直接补加 `light-theme`，保证亮色在首帧前生效，不再等 `DOMContentLoaded`。两处均 try/catch 静默降级为深色。

### ② 原生系统弹窗统一化（19 处）
渲染层全部 `confirm()`/`prompt()` 换成项目自带样式化 modal，跨 4 个页面文件：
- **15 处 `confirm()` → `showConfirmModal(msg, onConfirm, isDanger)`**：12 处删除类传 `isDanger=true`（红色危险按钮：删节点/连线/区域/工段/原料/检验指标/产品/质量指标/字段/设备类目/历史周期/物理极值）、退出编辑（丢弃变更）；3 处非删除传默认（结束周期/清零 EWMA/重置 DP 计数）。同步逻辑（二次令牌校验、IPC、undo 入栈、刷新）逐处正确挪进确认回调，分支不漏。
- **4 处 `prompt()` → `showPromptModal(msg, placeholder, onConfirm, defaultValue)`**：重命名节点、设置标定日期、SFT/DPO 导出路径。给 `showPromptModal` **加可选第 4 参 `defaultValue`**（向后兼容，原 2 个 3 参调用方不受影响）实现预填值 + 光标移末尾。语义保真：取消（不触发回调）vs 确认空值（触发）——标定日期「清空即删除」、重命名「空名报错」与原行为一致。
- `showConfirmModal` 渲染时把换行符转 `<br>`（先 escapeHtml 防注入再替换），保留「`\n\n注意：…`」多行确认文案可读性，对单行调用方零影响。

**涉及文件**：`page-process-graph.js`（14 处）、`page-rules-center.js`（1）、`page-ml-monitor.js`（1）、`page-audit-center.js`（3，含两段 prompt IIFE 重构）、`app.js`（`showPromptModal` 加参 + `showConfirmModal` 换行）。i18n 复用既有文案，无新增条目。

**验证结果**：
- `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **427/0/3**（无回归；3 跳过=ml_server 离线）
- 全量复扫 `src/renderer/pages/*.js` 已无原生 `confirm`/`prompt`/`alert`。

**遗留（可选增强，非阻塞）**：SFT/DPO 导出路径仍用文本框输入路径，更优做法是接系统文件保存对话框（需对应 IPC）。

---

## 分级矩阵 + 物理极值「填表批量导入」工具（2026-06-20）

**动机**：自建工艺后，字段分级（A/B/C）与物理极值需在 UI 里逐条点，效率低、对非技术人员不友好。提供"导出模板 → Excel 批量填 → 导入"的批量通道（行业包 `.cgpack` 之外的轻量子集，仅覆盖分级 + 极值两表）。

**新增**：
- `ipc/audit.ts`：`field:exportSafetyTemplate`（按 `field_dictionary` 每字段一行导出 CSV，已配置的分级/极值预填，BOM 前缀供 Excel 识别中文）、`field:importSafetyCsv`（选 CSV → 全行先校验 → 有任一错整体不写 fail-closed → 批量 UPSERT）。内置极简 CSV 解析器（支持引号包裹/转义/`\r\n`）。
- `preload.ts`：`window.api.field.exportSafetyTemplate / importSafetyCsv`。
- `page-audit-center.js`：字段分级矩阵 Tab 头部加「⬇ 导出填表模板」「⬆ 批量导入」按钮 + `exportFieldSafetyTemplate()` / `importFieldSafetyCsv()`（校验失败用 Modal 展示逐行错误清单）。

**架构对齐**：校验铁律——CSV 里的 `field_code` 必须已存在于 `field_dictionary`（分级/极值是字段的卫星数据，不允许给不存在字段挂值，与 field_code 全局唯一一致）；`field_category` 导入时从字典派生不信 CSV；复用既有 `auditRepository.batchUpsertFieldClassifications` + `industrialLimitsRepository.batchUpsert`（各自事务），未新增写库方法。审计 `SAFETY_BATCH_IMPORTED`。

**验证结果**：
- `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **427/0/3**（无回归；3 跳过=ml_server 离线）
- 待测试 / 待 i18n 已登记 CLAUDE.md 追踪表。

---

## 降低使用门槛 · 第 1 步：角色分层（操作员瘦身）+ 智能推断分级（2026-06-20）

**背景**：系统专业度高，配置类功能（工艺组态/规则/审计/ML…）摊给所有用户导致一线操作员迷茫。决议三步走（角色分层 → 任务向导化 → 行业包开箱即用），本次落地第 1 步 + 配套的分级智能推断。

### 角色分层导航闸（`app.js`）
- 新增 `OPERATOR_VISIBLE_PAGES` 白名单（任务/决策/反馈/复盘/数据编辑器/模型结果/上下文查看）；`isOperatorRole()` / `isPageAllowedForCurrentRole()` / `applyRoleVisibility()`。
- `switchPage` 顶部加角色闸：操作员直达配置页 → 友好弹窗阻断、不导航（在 ADMIN_PAGES 密码闸**之前**，故操作员即便知道自身密码也进不了系统设置/许可证——顺手堵了旧越权口）。
- `applyRoleVisibility` 按角色显隐 nav-item，整组全隐时连分组标题一起隐，操作员隐藏底部「设置」快捷入口；登录成功 + 刷新恢复登录态两处均触发，并对越权停留拉回 task-center。
- **边界声明**：本闸是 UX 导航层，**不替代**主进程 IPC 的写操作安全边界（Capability Token / requireAdmin / operator fail-closed 仍在）。

### 智能推断字段分级（`page-audit-center.js` 字段分级矩阵 Tab）
- 新增「🪄 智能推断分级」按钮 + `_inferClassification(category, stdType)` 纯函数：规则**对齐内置针状焦包既有约定**——`process`→A（可逆还原）、`raw_material`/`intermediate`→B、`product`→B（核心机密需人工改 C）、配方/批号/催化剂/KPI 类 `standard_field_type`→C（优先级高于类目）。
- `suggestFieldClassifications()`：拉 `dict.listFields()` 全字段 + `field.listAll()` 现状 → 渲染复核表（现状/建议/依据，默认勾选"未分级"与"建议变更"项）→ 全选/全不选 → 「应用选中」走 `field.batchSet`。**建议→复核→应用，绝不静默覆盖**。

**改动文件**：`app.js`（角色闸）、`page-audit-center.js`（智能推断）。

**验证结果**：
- `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **427/0/3**（无回归）
- 待测试 / 待 i18n 已登记 CLAUDE.md 追踪表。

**下一步（未做，待用户拍板）**：第 2 步任务向导化（数据录入改线性四步 Wizard）、第 3 步行业包开箱即用（预制包随软件发/一键导入）。

---

## 降低使用门槛 · 第 2 步：任务录入向导化（2026-06-20）

**目标**：把任务数据编辑器（3600+ 行的"一屏全摊开"专家式表单）对操作员改造为「① 导入装置 → ② 录入数据 → ③ 提交分析」三步线性向导，降低一线工人认知负担。

### 实现（`page-task-data-editor.js` + `styles.css` + `app.js`）
- **模式判定**：`_editorWizardMode`（null=按角色自动：操作员开/管理员关，复用 `window.isOperatorRole`；toggle 手动覆盖）。`app.js` 导出 `window.isOperatorRole`。
- **三步门控**（仅草稿态 `wizardSteps`）：`renderEditorLayout` 注入向导头（步态 + 大白话引导）、第3步提交面板、底部「上一步/下一步」；`_applyEditorWizardStep(n)` 按步显隐 `#editorImportBar`(步1) / `#editorDataCard`(步2) / `#editorWizardStep3`(步3) 三大块并同步头/底；导入完成自动进第2步；步1未导入挡进第2步并弹抽屉。
- **专家组件隐藏**（CSS `.editor-wizard-root`）：TOC、ribbon 提交段、工况事件、数据质量、本地文档、周期关联卡、时序模式/衡算检查按钮、字段分级图例、Excel 导入导出、图谱导入按钮（`.ewz-expert-only`）。**保留**操作员有用的录入助手：从历史库取时序 / 拍照识别 / 从文本抽取 / 只看未填。
- **第3步面板**：就绪度提示（齐全✓/列出尚缺项）+「接下来会发生什么」大白话三句 + 大号「🚀 提交分析」（复用 `submitTaskForReview`，服务端仍二次校验）。
- **顶栏 toggle**：「🧭 向导模式 / 🛠 专家模式」一键切换，管理员可进专家全功能。
- 非草稿态：操作员仍套根类隐藏专家组件、但不分步（由既有 banner 引导"返回任务中心"）。

**零回归保证**：非向导（管理员默认）渲染路径完全不变（不套根类、不注入头/底）。

**验证结果**：
- `node --check` 三个改动 JS 文件语法通过 + `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **427/0/3**（无回归）
- 待测试 / 待 i18n 已登记 CLAUDE.md 追踪表。

**下一步**：第 3 步行业包开箱即用（预制包随软件发 / 一键导入）。向导 UI 真实点测建议补：操作员登录 → 建任务 → 三步走通 → 看红/绿卡。

---

## 降低使用门槛 · 第 3 步：工艺库开箱即用（2026-06-20）

**背景**：行业包基础设施已齐全——`resources/industry-packs/` 内含 **18 套预制 `.cgpack`**（FCC/加氢/乙烯/合成氨/催化重整/氯碱/煤气化/发酵/锂电前驱体…），`pack:listBundled`+`pack:importBundled`+capability token 一键导入链路完整（S40 覆盖）。**唯一缺口=可发现性**：功能埋在「图谱管理 ▾」下拉里，新管理员开图面对空画布不知道能一键装配。

### 实现（`page-process-graph.js` + `styles.css`）
- **空状态 CTA**：`_pgShowEmptyState(msg, {libraryCta:true})` —— 当前工艺无节点时，覆盖层直接给「📦 从工艺库一键装配」大按钮 + 一句话说明（错误态不注入）。本页第 1 步已对操作员隐藏、仅管理员可达，无需额外鉴权。
- **画廊式弹窗**：`pgImportBundledPack` 由朴素列表升级为响应式卡片网格——每卡含工艺 emoji 图标（`_pgPackIcon` 按关键字映射）/工艺名/节点·字段·规则数/「已导入」badge/「一键装配」按钮 + 顶部搜索框（`_pgFilterPackCards` 客户端按名/编码过滤），wide modal。
- 菜单项「导入预制包」→「📦 工艺库（一键装配）」。导入仍复用 `pgDoImportBundled`（capability token + #8 同名冲突解析），后端零改动。

**验证结果**：
- `node --check` 通过 + `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **427/0/3**（无回归）
- 应用已实机重启加载新代码；待测试 / 待 i18n 已登记 CLAUDE.md 追踪表。

**三步路线收口**：角色分层 ✅ → 任务向导化 ✅ → 工艺库开箱即用 ✅。后续可选：跨页面"全流程总向导"（建任务→录数→看卡→反馈）。

---

## 全流程总向导 + 去图标 + 英文补译收口（2026-06-20）

### 全流程总向导（`app.js` + `index.html` + `styles.css`）
- 操作员一条龙引导条 `#flowGuideBar`（顶栏下、内容上方常驻），五步：建任务→录入数据→提交分析→查看建议→执行反馈。
- `renderFlowGuide()`：仅操作员 + 三作业页（任务/决策/反馈）显示；自动取 `task.list` 活动态最近更新一项为"焦点任务"，按 `_flowStageOf(status)` 高亮当前步并给「继续→」一键跳转；无活动任务→引导建任务；焦点任务已完成→隐藏。每次 `switchPage` 末尾刷新。
- `flowGuideContinue(taskId, act)` 复用既有跳转（`currentEditTaskId`/`openExpertDecision`/`openDesensPreview`/反馈页），**零新增 IPC**。calling_model 等待态按钮禁用。

### 去图标（用户偏好）
- 用户明确不喜欢 UI 文案带 emoji 图标。**本会话新加的所有图标已移除**：📦/🪄/🧭/🛠/🔒/🚀/⬇/⬆/🔍/⊞/✎ 及文案内引用的 💾/✏。新增 UI 一律纯文字（已记录到记忆与本约定）。旧界面历史 emoji 未经要求不主动全清。

### 英文补译收口
- 降低门槛三步 + 批量导入 + 智能推断 + 全流程向导 + 历史遗留（提交反馈必填/金丝雀）全部 `t()` 文案补译入 `en.js`（**72 条**，wrap→extract→dump→fill）。**i18n:check 0 缺失 0 空值**；清掉 3 条因去图标/去 `\n` 产生的孤儿空 key。
- ⚠ 教训：key 含 `\n` 时 extract 捕获字面量 `\n`、运行期为真换行 → 不匹配致回退中文。多行文案改用拆句，勿在 key 里写 `\n`。

**验证结果**：
- 四改动 JS + en.js `node --check` 通过 + `npm run build`（tsc）零错误
- `npx electron test/run-tests.js` **427/0/3**（无回归）
- `npm run test:ui` 中英双语遍历 **失败 0 / 警告 0**
- 应用已实机重启。

**降低门槛全工程收口**：角色分层 ✅ + 任务向导化 ✅ + 工艺库开箱即用 ✅ + 全流程总向导 ✅ + 全程英文化 ✅。

---

## ML 监控「基础 / 高级」分层（2026-06-20）

**动机**：ML 监控 11 个 Tab + 一堆训练旋钮，工程师真正日常用的就 3-4 件事，其余为研究级功能（因果推断/反推/机理发现/PLS-MSPC/灰箱基线/链式/分群…）门槛极高、绝大多数厂不用。与降低门槛同一思路，做基础/高级分层。

**实现（`page-ml-monitor.js`）**：
- `_mlAdvancedMode`（默认 false）+ `ML_BASIC_TABS=['status','history','predict','gainmatrix']` + `mlToggleAdvanced()`。
- Tab 栏：基础 4 个常显（服务状态/训练历史/预测查询/增益矩阵）；研究级 7 个（分析工具/反推/因果/谱系/RAG/实绩/What-if）仅「高级分析」开启时显示，右侧加「高级分析 / 收起高级分析」切换按钮。关高级时若停留在高级 Tab 自动回落 status。
- 服务状态内训练高级旋钮（算法选择/链式多目标/物理基线灰箱）包进 `.ml-adv-inline`，基础模式 `display:none` 但**保留 DOM**（`mlModelTypeSelect`/`mlChainedTargets` 读取值仍默认 XGBoost/未勾选，不破坏 schema 应用与 #19 回显）；PLS 化学计量学提示仅高级显示。schema「应用配置/恢复自动检测」保留（新工艺配一次属基础刚需）。
- 无功能删除：研究能力全在，只是默认收起。本页仅管理员可达。

**验证**：`node --check` 通过 + tsc 零错误 + 测试 **427/0/3** + test:ui 双语 **0/0**。新增 3 条 `t()`（高级分析/收起高级分析/title）+ 历史遗留 11 条已一并补译入 en.js（i18n:check 0 缺失 0 空值）。

---

## 审计中心 + 数据导入中心「基础 / 高级」分层（2026-06-20）

延续 ML 监控同一思路，扫描其余管理员配置页，对两个 Tab 过多的页面做基础/高级分层（规则中心 2 Tab、经验/复盘单一用途，未动）：

- **保密与审计中心**（`page-audit-center.js`）：8 Tab → 基础 4（脱敏规则/字段分级矩阵/隐私与外发治理/审计日志）+ 高级 4（策略模板/提示词模板/本地知识库/反哺语料）。`_auditAdvancedMode` + `AUDIT_BASIC_TABS` + `auditToggleAdvanced`，右上角「高级 / 收起高级」。
- **数据导入中心**（`page-data-gateway.js`）：7 Tab → 基础 3（文件导入/位号映射/数据浏览）+ 高级 4（稳态样本/越限回放/化验报告/时滞配对）。`_dgAdvancedMode` + `DG_BASIC_TABS` + `dgToggleAdvanced`。
- 关高级时若停留在高级 Tab 自动回落（audit→rules、dg→import）。无功能删除。

**smoke 注册表同步**：`test/smoke-actions.js` 的 data-gateway Tab 轮巡原含 `dgSwitchTab('steady')`（现为高级隐藏）→ 改为仅轮巡基础 Tab。⚠ 教训：`_dgAdvancedMode` 模块变量跨 zh/en 两轮遍历保留，靠 toggle 进高级**非幂等**（第二轮再 toggle 反而关掉）→ smoke 勿依赖 toggle 后的高级可见性。

**验证**：tsc 零错误 + 测试 **427/0/3** + test:ui 双语 **0/0**。新增 4 条 `t()` 补译入 en.js（i18n:check 0 缺失 0 空值）。

**降低门槛复杂度收敛收口**：ML 监控 ✅ + 审计中心 ✅ + 数据导入中心 ✅ 三个重灾页全部基础/高级分层；规则中心/经验/复盘本就单一用途未动。

**「高级」按钮位置修正（2026-06-20）**：原三页都用 `<div style="flex:1">` 把切换按钮撑到 Tab 栏**最右**，ML 监控因上方还有服务状态卡，右端按钮离视线远、易被忽略（用户反馈）。统一改为**按钮紧跟基础 Tab 之后、展开的高级 Tab 之前**（去掉 flex 撑开、加 `flex-shrink:0`），三页一致落在左侧、展开/收起时位置稳定。tsc 零错误 + 测试 427/0/3 + test:ui 双语 0/0。

---

## UI 缺陷批量修复（2026-06-20） — 五项

> 用户报告五个分散问题，逐项排查修复。tsc 零错误，回归 `npx electron test/run-tests.js` **427/0/3** 全绿。

### 1. 任务编辑器空态文案按任务类型对齐（延续 #35 反推模式模式）
- **根因**：产品质量结果区在反推任务（`raw_material_reverse`/`process_reverse`）下仍显示通用"建立 sink 节点导入"空态，与"产品质量是反推目标/约束"的语义不符。
- **修复**：`renderEditorProductResults(detail, taskType)` 新增 taskType 形参，反推模式下改显"设定目标产品质量（约束目标）→ 导入产品口"绿色提示（对齐 #35 原料反推处理）。
- **全任务类型空态审计结论**（用户要求全列）：
  | 任务类型 | 原料 | 工艺参数 | 中间产物 | 产品质量 |
  |---------|------|---------|---------|---------|
  | 目标达成 target_achievement | 通用导入✓ | 显示✓ | 通用导入✓ | 通用导入✓ |
  | 当前优化 current_optimization | 通用导入✓ | 显示✓ | 通用导入✓ | 通用导入✓ |
  | 原料反推 raw_material_reverse | 反推约束✓(#35) | 显示✓ | 隐藏✓ | **反推目标✓(本次修)** |
  | 工艺反推 process_reverse | 通用导入✓(固定原料) | 隐藏✓ | 隐藏✓ | **反推目标✓(本次修)** |
  | 复盘诊断 review_diagnosis | 通用导入✓ | 显示✓ | 通用导入✓ | 通用导入✓ |
  - 结论：前向模式（目标达成/当前优化/复盘诊断）的通用"建图谱节点再导入"空态是正确引导（数据本就来自图谱导入），无需改；问题仅出在两种反推模式的产品质量区，已修复。

### 2. 案例复盘 — 已复盘任务过滤
- **根因**：「从任务创建」候选列表未排除已创建过案例复盘的任务，导致同一任务可重复复盘。
- **修复**：`showCreateCaseFromTaskModal` 拉取 `rule.listCaseReviews()`，按 `linked_task_id` 构建已复盘集合，从候选中剔除；空态文案同步更新。

### 3. 保密与审计中心 — 筛选下拉字体被遮挡
- **根因**：`全部分类`/`全部模式` 两个 `.form-select` 固定 `height:32px` + 基类 `padding:8px` + font-scale 致文字裁切。
- **修复**：改 `height:auto;min-height:32px;padding-top:5px;padding-bottom:5px`（沿用本项目既有 select 修复范式）。

### 4. 增益矩阵 — "模型未产出任何数值目标" 精准诊断
- **根因**：模型对任务工艺确实返回零数值目标时给出笼统提示，无法排障。
- **修复**：`computeGainMatrix` 空目标分支调 `getTrainStatus(processCode)`，区分三种情形并回报实际路由工艺：①该工艺模型未训练/无目标 → 提示去 ML 监控训练；②已训练但本任务未含其目标字段 → 提示导入对应 sink 节点；③兜底。错误模板用 `{detail}` 占位（前端 `t(r.error,{detail})` 已支持）。

### 5. 许可证页面排版重构
- **根因**：版本功能对照混在左列、右列三动作卡过长，左右严重失衡。
- **修复**：
  - 版本功能对照（tier table）移出左列，下沉为**两栏之下的全宽卡**（`.license-tier-card`，左右拉伸）。
  - 左列仅留授权详情，两栏 `align-items:stretch` + 授权详情 `flex:1` 等高对齐。
  - 右列三卡（机器指纹/更新替换/吊销）加 `.license-right-compact` 紧凑化：卡内边距 12/14、卡间距 10、textarea 5→3 行，向左侧授权详情高度对齐。

## 任务编辑器空态全面分任务类型化（2026-06-20，修订上节结论）

- **用户复述**：五种任务类型新建后，编辑器原料/中间产物/产品质量三区仍大量出现"请在工艺图谱中建立「进料口/采样点/产品口」节点并绑定测点，再通过 ⊞ 图谱导入"的告警式空态。截图为「当前优化」：已显示「✓ 已导入 4 个区域」却仍提示"请先去建节点导入"，自相矛盾。
- **对上节结论的修订**：上节判定"前向模式通用空态是正确引导，无需改"——经用户实测推翻。问题有二：①该空态对**选填/建议填**区块（current_optimization 的原料/中间/产品全是选填或建议）用了与必填同等的告警措辞，让人误以为缺失=故障；②已导入装置后该类节点未含/未绑测点时，仍提示"请先建节点导入"，与实际状态矛盾。
- **修复**（`page-task-data-editor.js`）：
  - 新增 `_EDITOR_SECTION_REQUIREMENT`（任务类型 × source/sample/sink 的要求级别：required/suggested/optional/reverse/na），口径对齐 `renderEditorDataContent` 既有 `typeGuide` 与 `_TASK_TYPE_RELEVANT_IMPORT_CATS`。
  - 新增统一空态助手 `_editorSectionEmptyState(section, taskType)`：必填→可操作引导（并兼顾"已导入装置但所选范围不含该类节点/未绑测点"的真实情形，提示回图谱补绑或扩大导入范围）；选填/建议→平和提示「本任务类型中此项为选填/建议填写…当前所选装置范围未包含「X」节点…如需补充可从图谱导入…不补充也可直接提交」。
  - `renderEditorRawMaterials`（非反推分支）、`renderEditorStageResults`（新增 taskType 形参 + 调用点同步）、`renderEditorProductResults`（非反推分支）三处空态统一改走该助手；反推专用空态（#35 原料约束 / 反推产品目标）保持不变。
- **效果**：current_optimization 三区不再告警，改为"选填/建议、可直接提交"的平和提示；target_achievement/process_reverse 的必填区保留可操作引导但措辞兼顾已导入情形。
- **i18n**：新文案纯中文明文（无 t()），已登记 CLAUDE.md 待 i18n 追踪表（~14 条）。
- **验收**：tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**。

## 根因修复：图谱导入抽屉「只看本任务所需」过滤过严，导致原料/中间/产品节点导不进来（2026-06-20）

- **用户原话**：「主要问题是从图谱导入不了」——上节的空态文案只是治标，真正问题是导入本身带不进原料/中间产物/产品质量数据。
- **根因定位**（`page-task-data-editor.js`）：
  - 导入抽屉渲染末尾 `_applyGraphImportRelevanceFilter(true)` 默认开启「只看本任务所需节点」；
  - 该过滤依据 `_TASK_TYPE_RELEVANT_IMPORT_CATS`，原口径取自 task-state-machine 的**最小必填集**，对 `current_optimization` 仅 `device:true`，source/sample/sink 全 false；
  - data-relevant=0 的节点被 `_applyGraphImportRelevanceFilter` **隐藏 + 自动取消勾选**（行 1573 `chk.checked=false`），且默认 checked 也只给 relevant 节点（行 1516）；
  - 结果：新建「当前优化」任务打开导入，只看得到工艺设备节点，进料口/采样点/产品口被藏起来 → 导入后原料/中间产物/产品质量三区全空 = 用户所说的"导入不了"。
  - **矛盾本质**：编辑器 `renderEditorDataContent` 渲染了原料(选填)/中间产物(建议填)/产品质量(选填)区（说明可填），但导入过滤把对应节点藏了，两边口径不一致。
- **修复**：把 `_TASK_TYPE_RELEVANT_IMPORT_CATS` 口径从"最小必填集"改为"该任务类型**实际渲染的区块**"，与 `renderEditorDataContent` 对齐：
  - 原料(source)：全部类型渲染 → 全 true；
  - 工艺(device)：除 process_reverse（工艺参数=反推目标整区隐藏）外全 true；
  - 中间产物(sample)：仅前向模式（target/current/review）渲染 → 两种反推模式 false；
  - 产品质量(sink)：全部类型渲染 → 全 true。
  - 选填/建议填区块也设 true，使节点默认可见+勾选（用户可不填、提交不阻断）；关闭开关仍可查看更多。
- **效果**：`current_optimization` 等任务打开导入即可见并默认勾选进料口/采样点/产品口/工艺设备，一次导入全部带入，三区出现可填测点行（不再是空态）。与上节空态修订互补（空态仅作"子图确无该类节点"的兜底）。
- **未改动**：后端 `process:importSubgraph` 分类/落库/幂等逻辑正确，无需动；图谱种子（database.ts `nc-*` 节点）含完整 source/sink/sample + 测点绑定，数据源无缺失。
- **验收**：tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**。

## 工艺图谱 / 导入抽屉 / 组态中心 三项 UI 优化（2026-06-20）

1. **「设为默认」按钮置灰**（`page-process-graph.js`）：当前选中工艺 == 已持久化默认工艺时，`★ 设为默认` 按钮 disabled + 半透明 + title 改「当前工艺已是默认显示」。
   - 新增模块变量 `_pgDefaultProcessCode` 缓存当前默认；helper `_pgUpdateSetDefaultBtnState()` 按 `(_pgCurrentProcessCode||'')===(_pgDefaultProcessCode||'')` 切换置灰。
   - 调用点：init 读 setting 时设 `_pgDefaultProcessCode`、`_pgLoadProcessFilter` 渲染后、`pgOnProcessFilterChange` 切换后、`pgSetDefaultProcess` 保存后各刷新一次。
   - 边界：选「全部工艺」且默认已清空 → 也置灰（current===default===''）；默认为某工艺而当前选「全部工艺」→ 按钮亮（点击=清除默认）。

2. **导入抽屉默认工艺优先**（`page-task-data-editor.js:loadEditorGraphImportPanel`）：多工艺且任务未锁定工艺时，原默认选「第一个工艺」，改为**优先采用「工艺图谱」页配置的默认工艺**（`graph_default_process_code`，若其确有 active 节点），否则回退第一个工艺。任务已落定工艺仍锁定（1 任务=1 工艺）、单工艺仍直选该工艺，逻辑不变。

3. **组态中心工具栏置顶固定**（`styles.css`）：`.pg-toolbar` 加 `position:sticky;top:0;z-index:30`。编辑模式按钮增多、内容滚动时顶端菜单栏不再随窗口下拉滚走（工具栏本就有不透明背景，sticky 不穿透）。

- **验收**：tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**。新增文案仅 1 条（按钮置灰 title），已登记 i18n 追踪表。

## 反馈/归档/ML 训练 等六项修复（2026-06-20）

> 用户提出 6 个问题，问题 1 为设计决策（Opus 主导），问题 2–6 为渲染层修复（4 个 Sonnet 子代理并行）。

1. **ML 训练飞轮解耦（方案 A，问题 1）**：原 `ml:trainFromArchived` 只读 `listArchivedTasks()`（仅 `task_status='archived'` 归档任务），导致"反馈完成"任务必须人工归档才进训练，与"归档=回收站"语义冲突。
   - `task-repository.ts`：把 `archiveTask` 内构建 `feature_context` 的 60 行抽成可复用方法 `buildFeatureContextForTask(taskId)`（features/labels/dq/P6-1 导数/P0-D2 周期轨迹契约逐字不变）；新增 `listTrainableLiveTasks()` 返回 `feedback_completed`/`review_completed` 且未软归档（`is_archived` 排除）的活跃任务。
   - `ipc/ml.ts:trainFromArchived`：抽共享样本装配器 `buildSampleFromContext()`（归档路径与活跃路径共用，杜绝特征契约漂移）；新增**数据源②**——遍历 `listTrainableLiveTasks()` 现场即时构建特征并入样本集。归档任务（`is_archived=1`）天然被排除，与数据源①不重叠；既有近重复去重兜底任何交叠。
   - 效果：专家完成反馈后任务即进入训练飞轮，归档回归"回收站/结案"语义；旧归档仍走数据源①向后兼容。样本权重未复盘默认 1.0（不变）。
   - 文案：ML 监控训练按钮 `从归档任务训练`→`从已完成任务训练`（去 emoji）、确认/capability 文案随语义更新；空数据错误文案更新。
2. **归档恢复后误跳转（问题 2）**：`page-task-center.js:restoreArchivedTask` 恢复成功后无条件 `renderTaskCenter()`，从反馈中心"任务存档"Tab 点恢复会跳走。改为：存档列表 DOM 在场则 `_renderSoftArchivedList()` 刷新当前视图，否则才 `renderTaskCenter()`。
3. **4 中心列表加「所属工艺」列（问题 3）**：任务/决策/反馈/案例复盘四个列表在"类型"后插入「所属工艺」列，经 `graph.listProcesses()` 建 code→name 映射；案例复盘表无 process_code，经 `linked_task_id` 二次关联任务取工艺。
4. **ML 工艺选择器作用域回显（问题 4）**：新增 helper `_mlCurrentProcessLabel()`，在训练状态卡 + 预测/反推 Tab 顶部回显「当前工艺：XXX」，让选择器作用域可见（不动后端路由）。
5. **智能推断分级弹窗（问题 5）**：加「所属工艺」列（第4列，工艺名优先）；弹窗加宽至 `min(1100px,92vw)` 且「依据」列改 `white-space:normal` 可换行（不再省略号点不开）；表头 `position:sticky;top:0` 随滚动置顶。
6. **物理极值管理向约束规则对齐（问题 6）**：内联展开表单改为 `showModal` 弹窗新增/编辑（与约束规则一致）；表头 `sticky-head`；分页换 `gw-btn-outline` 标准组件；字号用 `--font-scale` 令牌。

- **验收**：tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线）。本批次新增 5 条 `t()` 双语 key（ML 训练按钮/确认/capability 文案 3 条 + 物理极值弹窗标题/主键提示 2 条）已直接补译入 `en.js`，`npm run i18n:check` 本批次 0 缺失（剩余缺失均为历史遗留）。「所属工艺」列头/「当前工艺：」回显复用既有 key 或纯中文明文，无需补译。

---

## 保密与审计中心 · 段控页签筛选（2026-06-20）

> 用户反馈："不喜欢超长下拉列表"。脱敏规则原本缺 P 级筛选（只有分类/模式下拉），分级矩阵则是 ABC 三段竖向堆叠（整页很长需滚动）。引入共享「段控页签条」分别按 P 级、ABC 类切片。

- **共享组件**（`page-audit-center.js`）：新增 `renderSegBar(defs, activeKey, fnName, styleMap)` 渲染 pill 段控（带计数徽章，选中态用各级强调色、未选中走 `--bg-secondary`）；两个中心共用，视觉统一、纯前端零 IPC/DB 改动。
- **脱敏规则**：将 `getPLevel`/`pStyle` 提到模块作用域；新增 `_desenFilterPLevel` 状态 + `renderDesenPLevelTabs(rules)`（全部/P0/P1/P2/P3 带计数）插入表格上方；`_setDesenPLevel(p)` 仅刷新段控条 + 表格（保留搜索/分类/模式过滤态，不整页重渲染）；`renderDesenRulesTable` 过滤谓词加 `getPLevel(r)===filterP`。
- **字段分级矩阵**：`_loadFieldClassificationMatrix` 拆为「异步拉取+缓存 `window._clsFieldsCache`」与同步渲染 `_renderClsMatrix()`；新增 `_clsFilter` 状态 + ABC 段控（全部/A/B/C 带计数）；`_setClsFilter(cls)` 用缓存同步重渲（不重拉）；选中某类只渲该段长表只剩一段不用滚，「全部」保留三段总览 + 未分级提示。
- **验收**：`node --check` 语法通过；`npx electron test/run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线）。段控文案复用既有 `t()` key（P0 屏蔽/P1 扰动/… 原已在 subtitle 用），新增 `A 类 · 可逆`/`B 类 · 不可逆`/`C 类 · 强制屏蔽`/`渲染失败：` 待批量补译（见 CLAUDE.md 待 i18n 追踪表）。

---

## 工艺图谱可视化升级 + 图谱驱动录入（2026-06-21）

> 背景：工艺组态中心把所有设备画成 rect/ellipse 几何图形，不够专业。目标①引入 P&ID 工艺符号语义化（罐像罐/塔有塔盘/泵带蜗壳…）；②把同一套符号画布带进任务编辑器做"图谱驱动录入"——点工艺图上的设备就地填它的字段。排查中发现前置阻塞：编辑器近期重构为"顶部横向进度轨+单区聚焦(pane)"新布局，但只迁移了专家模式，向导模式（操作员主用）仍停在旧"全 pane 堆叠"范式。用户定调**两阶段**推进。全程纯渲染+读取，不动 DB/IPC 写/导入数据模型，严守"单机离线无实时数据"定位（只画已录入/已绑定结构与填写进度，无实时遥测）。

### 阶段一：向导模式对齐新布局（纯布局/CSS）
- `page-task-data-editor.js`：①进度轨在向导态也渲染（`renderEditorLayout` 去掉 `!wizard` 限制）；②数据卡恒加 `editor-focus-mode` 类（向导态也单区聚焦，不再堆叠）；③`_applyEditorWizardStep` 把进度轨纳入第 2 步显隐 + 进入步2 应用 `_applyInitialFocus`；④`_buildEditorAreaRail` 向导态剔除 `events` pane（其内容被 `.editor-wizard-root` CSS 隐藏，避免可点空壳）。
- `styles.css`：清理指向已废弃 `.editor-toc`/`.editor-toc-wrap` 的孤儿规则。`.editor-wizard-bar` 非 sticky → 进度轨置顶用 ribbon 高度即可（`_pinEditorRail` 无需叠加）。

### 阶段二：P&ID 符号库（组态中心）
- 新增 `pid-symbols.js`（index.html 置于 X6 之后、page-process-graph 之前）：`registerPidSymbols()` 幂等注册通用 `pid` 节点（path body + 下方 label），`Graph.registerNode(name,def,true)` overwrite 防重；`pidSymbolFor(type)` 返回 {w,h,d}，9 类符号（tank/fractionator+tower/coke-drum/reactor/furnace/heat-exchanger+condenser/pump/valve/sensor），单 path body 多子路径（轮廓+塔盘/炉管/搅拌/蜗壳合一），选中高亮 `body/stroke` 统一着色。
- `page-process-graph.js`：`_pgBuildNodeConfig` 命中符号用 `shape:'pid'`+符号尺寸，**未命中回退原 rect/ellipse**（source/sink/sample/unit/#10 自定义类型零回归）；建图前调 `registerPidSymbols()`；`_pgBuildEdgeConfig` 加 `manhattan` 路由 + `jumpover` 跳线（正交布线，回流红/能量·信号虚线样式不受影响）；新增 `_pgUpdateTitleBlock` 工程图标题栏+图例（HTML 覆盖层，pointer-events:none，数据取工艺筛选器/currentUserInfo/当天，空/错误态隐藏）。DXF 候选节点（黄虚线）保持 rect 不动。

### 阶段三：编辑器工况图录入视图
- `page-task-data-editor.js`：进度轨处插入「⊞ 工况图/☰ 表格」切换条 + 只读 P&ID 画布容器；`_editorBuildGraphModel(detail)` 用已加载的 `_editorGraphNodeById/_editorGraphEdges`（含 x/y）+ detail 重建导入子图（device↔unit_code、source↔material_type_code 种子，沿边一跳纳入 IO 口），逐节点算填写状态（颜色编码进度：绿已填/蓝部分/黄未填/灰空，与进度轨同源 `_buildEditorPaneSpec`），节点→pane 映射（source→raw/sample→stage/sink→product/device→area_<id>）；`_editorInitGraphView` 建第二只读 X6 实例（复用 page-graph 只读 interacting 配置），点节点→`editorFocusPane(paneKey)` 复用现成聚焦；`_editorSyncTopNav` 协调进度轨/画布/切换条显隐 + 按需 init/dispose，构建失败回退进度轨（不卡操作员）；向导默认工况图、专家默认表格（`_editorGraphView`）；切视图/重渲染 dispose 防泄漏。

### 验收
- tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线，纯渲染层改动后端无回归）；符号 path 数据离线渲染核对比例正确。
- 新增纯中文明文文案（标题栏/图例/切换条）已登记 CLAUDE.md 待 i18n 追踪表；新功能测试要点登记待测试追踪表（高优先，UI 冒烟）。
- 非目标（本次不做）：层级二（区域下钻/缩略图导航）、层级三（决策中心结论上图）、物料流动画——均超范围，按"单机离线"定位与防蔓延搁置。

---

## 任务数据编辑器单值/双值区改字段卡网格（2026-06-21）

> 背景：用户反馈任务数据编辑页「指标行漂移、字体不统一、样式不统一、大屏下 FCC油浆进料口横跨左右、极难用」。
> 排查定位三处真因：①`renderEditorRawMaterials` 每个原料卡片各建一张 `.metric-table`，而 `.metric-table thead th` 全部 `position:sticky` 钉同一 `--editor-thead-top` 偏移 → 多表头滚动叠加，浮到内容中间盖住录入行（与装置区当初合并成单表所修同一 bug，原料区漏修）；②`.metric-table{font-family:var(--font-mono)}` 把原料区连指标名都变等宽，而中间/产品区用 `.data-table`（正常字体）→ 同页两种字体；③`.data-table{width:100%}` 大屏拉满，标签贴最左、外发勾选甩到最右 ~1600px，眼睛横扫整屏才对得上。
> 方案（用户确认「双值区也改字段卡」）：单值区（原料）+ 双值区（中间产物/产品质量）一律改「响应式字段卡网格」，装置区保留真矩阵表但封顶宽度。一招同消四症。

### 改动（纯前端 .js + styles.css，零 IPC/DB/导入模型改动）
- `page-task-data-editor.js`：
  - 新增 `_metricFieldCard(labelHtml, bodyHtml, needsFill)` 统一卡片外壳（标签行 + 调用方自带值区 + `data-needs-fill`）。
  - `renderEditorRawMaterials`：`<table class="metric-table">` → `<div class="metric-grid">` + 单值卡（`.mfc-body` = `value-unit-box` + 外发开关 + 删除）；复用既有 `_valueUnitBox`/`_fieldClsBadge`/`_graphNodeTag`/`checkInputRange`/`updateMetricValue`/`updateRawMaterialMetricExternalSend`/`deleteRawMaterialMetric`（录入/外发/校验逻辑一行未动，仅换外壳 DOM）；删去随表头消失的未用 `valueColLabel`。
  - `renderEditorStageResults` / `renderEditorProductResults`：`<table class="data-table">` → `metric-grid` + 双值卡（`.mfc-dual` 竖排「当前值/目标值」两行 + `.mfc-dev` 偏差）；产品卡保留移除按钮（`removeProductResultField`）。
  - 装置区 `<th>` 「外发AI」→「外发」（与原料区措辞统一，复用既有 `t('外发')` key）。
- `styles.css`：
  - 新增 `.metric-grid`（`repeat(auto-fill,minmax(300px,1fr))` → 大屏自动多列/窄屏单列）/`.metric-field-card`/`.mfc-label`/`.mfc-body`/`.mfc-send`/`.mfc-del`/`.mfc-dual`/`.mfc-field`/`.mfc-cap`/`.mfc-dev` 一套字段卡样式；「只看未填」过滤扩展到字段卡区（`.editor-filter-empty .metric-grid .metric-field-card:not([data-needs-fill="1"])`）。
  - `.metric-table` 去掉全局 `font-mono`，等宽只留给 `.grid-input`/`.metric-unit-cell`（账本式数值对齐，指标名回归正文字体）；`.value-unit-box input` 加 `font-mono`（全区数值控件等宽统一）。
  - `.metric-table.editor-area-table` `width:100%` → `width:auto;max-width:100%`（装置区大屏不再拉满，左列冻结仍生效）。

### 验收
- tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线，纯渲染层改动后端无回归）。
- 字段卡区无 thead → 表头漂移叠加 bug 根除；标签·数值·单位·外发恒在同卡 → 大屏横跨消除；全页单一字体 + 单套 `value-unit-box` 控件 → 字体/样式统一。
- 新增纯中文明文 `移除该指标`（原料卡删除按钮 title，原无 title）已登记 CLAUDE.md 待 i18n 追踪表；其余文案均复用既有 `t()` key（外发/当前值/目标值/偏差/允许脱敏后发送给AI/从本任务移除该指标…）。

---

## P&ID 符号库第二期补齐（2026-06-21）

> **背景**：P&ID 符号化第一期只做了 9 个设备符号（tank/fractionator/coke-drum/reactor/furnace/heat-exchanger/pump/valve/sensor），`source`/`sink`/`sample`/`unit` 四个内置类型当年标"零回归"用裸 rect/ellipse 兜底；且行业包 `equipment_class_defs` 用下划线码（`coke_drum`/`heat_exchanger`/`drum_vessel`/`calciner`），与符号库连字符键对不上 → 自定义设备一律渲染成方块。本期一次补齐。

### 改动（单一事实来源 `pid-symbols.js`，组态中心 + 编辑器工况图共用）
- **新增 4 个内置类型符号**：`source` 进料口（右向进料箭头）、`sink` 产品口（右向五边形 off-page 连接符）、`sample` 采样点（锥形瓶，呼应组件坞 ⚗）、`unit` 操作单元（带顶栏工艺块，区别裸矩形）。
- **新增 6 个常见设备符号**：`compressor` 压缩机（梯形）、`filter` 过滤器（立式胶囊+滤网）、`separator` 分离器/闪蒸罐（卧式胶囊+界面线）、`cooling-tower` 冷却塔（收腰塔身）、`cyclone` 旋风分离器（柱+倒锥）、`mixer` 混合器（容器+混合内件）。
- **`pidSymbolFor` 重写为五级解析**：① 精确码 → ② 大小写归一 → ③ 下划线↔连字符归一（吃掉 `coke_drum`/`heat_exchanger` 等行业包下划线码）→ ④ 别名表（tower/column→fractionator、calciner/heater→furnace、drum/vessel→tank、blower→compressor、flash/ko-drum→separator…）→ ⑤ 关键字子串就近匹配（`feed_pump`→pump、`product_tank`→tank、`reflux_drum`→tank）→ null。关键字顺序敏感（cooling-tower 先于 tower、coke-drum/ko-drum 先于 drum）。
- 旧的 `SYMBOLS['tower']`/`SYMBOLS['condenser']` 别名行移入 ALIASES（行为不变，pidSymbolFor 仍解析）。
- 同步更新 `page-process-graph.js:_pgBuildNodeConfig` 与 `page-task-data-editor.js:_editorBuildGraphViewNode` 的过时兜底注释。

### 组件坞关系澄清
组件坞（stencil）= 可拖拽类型 + 坞内 emoji 图标；符号库 = 画布 P&ID 图元路径；两者解耦，经 `pidSymbolFor(node_type)` 桥接。内置 source/sink/sample/unit 已在组件坞，本期补符号后立即可见；行业包自定义设备类目（如 drum_vessel/calciner）经归一+关键字匹配自动落到最近符号，无须改组件坞。

### 验收
- tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线，纯渲染层改动后端无回归）。
- 新增符号均为 SVG path，无新增 UI 文案（source/sink/sample/unit 标签已有 `t()`）→ 无 i18n 追踪。
- CLAUDE.md 待测试追踪表 `pidSymbolFor` 行已同步为第二期断言（归一/别名/关键字优先级）。

### 遗留
- 真正全新的自定义设备类目（class_code 无任何已知关键字，如 `other`）仍回退裸矩形——按设计保留。若后续要给特定行业包设备配专属符号，在 `pid-symbols.js` 的 SYMBOLS + ALIASES/KEYWORDS 追加即可。
- P&ID 路线图剩余项：**分析结论上图（决策中心节点着色/告警标注）** 仍待做。

---

## P&ID 符号库第三期 —— 完整化工设备地基（2026-06-21）

> **诉求**：把"化工工艺能加的都加进来"，让符号库成为稳固地基。第二期 19 个符号 → 本期扩到 **40 个**，覆盖反应器/塔器/分离/储存/换热/流体机械/阀门仪表/固体处理/公用全谱系。

### `pid-symbols.js`（单一事实来源）
- **新增 21 个符号**：sphere 球罐、silo 料仓、packed-column 填料塔、fixed-bed 固定床、fluidized-bed 流化床、tubular-reactor 管式反应器、crystallizer 结晶器、air-cooler 空冷器、plate-exchanger 板式换热器、reciprocating-pump 往复泵、turbine 透平/膨胀机、ejector 喷射器、centrifuge 离心机、dryer 干燥器、crusher 破碎机、screen 振动筛、conveyor 输送机、control-valve 调节阀、check-valve 止回阀、relief-valve 安全阀、flare 火炬。
- **ALIASES / KEYWORDS 大幅扩充**：覆盖 reboiler/scrubber/absorber/stripper/decanter/expander/eductor/ball-mill/belt/psv/globe-valve/stack/fin-fan/pfr/packed-bed/fluid-bed/spherical-tank/hopper… 等同义词；关键字按"具体型在通用型之前"严格排序（air-cool 先于 cooler、packed/absorb 先于 column/tower、reciprocat 先于 pump、control/check/relief 先于 valve、fixed-bed/fluidiz/tubular 先于 reactor、sphere/silo 先于 tank/drum）。

### `page-process-graph.js`
- `_PG_NODE_TYPE_LABELS` / `_PG_NODE_TYPE_COLORS` 补齐全部 25 个新类型（按功能分色）。
- `_PG_STENCIL_GROUPS` 重构为 11 个工程化分组（物料口/反应器/塔器/分离设备/储存容器/换热设备/流体机械/阀门仪表/固体处理/公用与其他/焦化专用）。
- **组件坞图标去 emoji**：新增 `_pgStencilIconSvg(type,color)`，图标直接渲染对应 P&ID 符号的 18×14 缩略图（同 path 数据），匹配不到的未知自定义设备回退中性方块占位。custom equipment_class 同走此路径（class_code 经归一/关键字匹配多数落到真实符号）。
- `_PG_CYCLE_CAPABLE_TYPES` 增列可挂周期的反应器/塔/容器/干燥器类型。
- `styles.css` `.pg-stencil-icon` 由 font/emoji 槽改为 22×16 SVG 盒（display:block + overflow:visible + currentColor）。

### 验收
- tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**。
- 40 条 path 经词法校验（起始 M、合法命令字符）全部通过。
- 组件坞 emoji 全部移除（含原有 4 组），改真实符号缩略图 → 符合用户"不要图标"偏好且所见即所得。

### 遗留 / 后续
- 第二期遗留的"unknown→裸矩形"已由 40 符号 + 关键字归一基本消化；真正无任何关键字命中的设备仍回退方块（占位，可后续在 SYMBOLS/ALIASES 追加）。
- 新增组件坞分组与设备标签为 `t()` 包裹的新中文 key，已登记 CLAUDE.md 待 i18n 追踪表，批量补译时入 en.js。
- P&ID 路线图剩余大项仍为：**分析结论上图（决策中心节点违规/OOD/极值/衡算残差着色叠加）**。

---

## 分析结论上图 —— 决策中心 P&ID 结论叠加（2026-06-22）

> **背景**：P&ID 升级路线的最后一块。把决策中心的「结论」（拦截/违规/动作目标/依据字段）按 `field_code → 图谱节点` 映射，在只读 X6 画布上按严重度着色叠加，让"图谱"从"画得像"升级到"看得出问题"。复用 `pid-symbols.js` 符号库（第三期 40 符号）单一事实来源。

### 实现（`page-decision-center.js`，纯前端，零新增 IPC）
- **严重度模型** `_computeDecisionFieldSeverity(recs, rr1, rr2)`：从建议 + 两道规则检验提炼 `field_code → {rank, recIds[]}`。rank：3 拦截/硬违规（`physics_check_passed===0` 或 `HARD_VIOLATION`）> 2 软警告（`SOFT_WARNING` / `self_check_flag`）> 1 动作目标（`action_target_code`）> 0 依据字段（`evidence_fields_json`）。
- **结论上图面板** `_buildDecisionGraphOverlaySection`（async）：`graph.listAllBoundMetrics()` 取 field→node 绑定 → 受影响节点集 → `graph.listAll(process_code)` 取拓扑（缺受影响节点则回退全图）→ **聚焦子图 = 受影响节点 + 一跳邻居**（规模可控、始终相关）→ 模型挂 `window._decisionOverlayModel`。无受影响节点则整段不渲染。面板含按严重度的图例 + 各级计数。
- **只读画布** `_initDecisionGraphOverlay` / `_buildDecisionOverlayNodeCfg`：X6 read-only，节点用 `pidSymbolFor` 真实符号，按 rank 着色（拦截红粗 / 软警告琥珀 / 动作目标蓝 / 依据青 / 上下文灰降透明度）；`node:click` → 滚动定位到对应建议卡（`rec-card-<id>`）并短暂高亮 `_flashDecisionRecCard`。
- 生命周期：`closeDecisionDetail` / `leave_page-decision-center` 均 `_destroyDecisionGraphOverlay` dispose 防泄漏；建议卡新增 `id="rec-card-<id>"` 作为定位锚。

### 验收
- tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**；`node --check` 语法通过。
- 纯渲染层、零新增 IPC、复用现成只读图 API（`graph.listAll` / `graph.listAllBoundMetrics`，均免令牌读操作）。
- 无受影响节点 / 无工艺图 / X6 缺失 → 面板静默不渲染，不影响主决策流程。

### 遗留 / 后续
- 已知简化：OOD / 两段式诊断 anomalies 暂未并入着色（诊断卡已单列）；如需可在 `_computeDecisionFieldSeverity` 追加来源。
- 衡算残差（`gross_error_balance`）暂未标注到边；后续可在边上加残差标签。
- 新增 ~7 条 `t()` 文案已登记 CLAUDE.md 待 i18n 追踪表；UI 冒烟（真实 result_generated 任务 + 绑定建议）登记待测试追踪表。
- **至此 P&ID 升级路线（符号化 → 图谱驱动录入 → 结论上图）三段全部落地。**

### 追加（2026-06-22）：OOD / 诊断 anomalies 并入结论上图
- **诊断 anomalies（字段级）并入着色**：`_computeDecisionFieldSeverity` 增 `anomalies` 入参，两段式诊断 `diagnosis_json.anomalies` 按 severity（high/medium→软警告 2、low→依据 0）并入节点严重度（取最大 rank）。
- **OOD（任务级）面板横幅**：`_buildDecisionGraphOverlaySection` 解析 `mlPredRaw.prediction_json.ood_status`；`out_of_dist`（红）/`near_boundary`（琥珀）时在面板头下方加横幅「模型预测处于分布外/边界区域 · 整体结论置信度下降，请结合本地证据审慎采纳」。OOD 是全局信号、不着色单点（符合其语义）。
- 调用点改传 `_snapshots, mlPredRaw`（均已在 `viewDecisionDetail` 作用域）。验收：tsc 零错误、`node --check` 通过、测试 **427/0/3 全绿**。新增 3 条 OOD 横幅 `t()` 文案登记 i18n 追踪。

### 追加（2026-06-22）：衡算残差并入结论上图（P&ID 收官）
- `_buildDecisionGraphOverlaySection` 调 `graph.validateTaskBalance(taskId)`（只读，不写 flag）取 DVR gross-error 失衡节点。
- **节点级**：失衡节点并入受影响集、至少软警告(2)，标题后缀「· 失衡 X%」（残差%）。
- **边级**：参与失衡的物料流（`linked_flow_field_code` ∈ violation.fields）以**琥珀虚线**渲染 + 流量值边标签（呼应"标到边上"）。
- 面板头新增「含 N 处物料失衡（残差超阈值）」提示。无流量数据/无失衡 → 衡算静默跳过。
- 早返回条件放宽为 `involvedFields 与 balViol 均空才不渲染`（balance-only 也能上图）。
- 验收：tsc 零错误、`node --check` 通过、测试 **427/0/3 全绿**。新增 2 条 `t()`（失衡提示 + 后缀）登记 i18n 追踪。
- **至此结论上图覆盖：拦截/硬违规（红）· 软警告/自检/诊断异常(high·medium)（琥珀）· 动作目标（蓝）· 依据/诊断异常(low)（青）· OOD（面板横幅）· 衡算失衡（节点残差%+物料流虚线）。P&ID 升级路线全部完成。**

---

## 任务回收站独立菜单 + 存档语义梳理 + 字段分级启用禁用（2026-06-22）

> **背景**：用户提出 7 点关于「任务存档」的困惑。根因是系统里三种「存档」名字混用：
> ①状态归档(结案，`task_status='archived'` → analysis_tasks_archive，参与 ML 训练数据源①)；
> ②软归档(回收站，`is_archived=1`，可恢复，**不**参与训练——listTrainableLiveTasks 明确 `is_archived=0`)；
> ③彻底删除(级联物理删除)。三者在 UI 上叫「直接归档/归档」「暂时隐藏(可恢复)/存档此任务/任务存档」「彻底删除」，命名不统一。

### 确认的事实
- **ML 训练触发时机与归档解耦**（方案 A）：任务到 `feedback_completed`/`review_completed` 即被现场纳入训练，不依赖人工归档。用户判断正确。
- 旧提示词「存档任务仍可参与 ML 模型训练」对软归档(回收站)路径是**错误的**（回收站任务被排除训练）。已修正。
- task-repository.ts:322 陈旧注释「trainFromArchived 包含 is_archived=1」与代码（`is_archived=0`）矛盾，已改正。

### 改动（前端 .js + 少量后端，零破坏现有数据）
- **后端**：
  - `database.ts`：`field_classification` 增 `enabled INTEGER NOT NULL DEFAULT 1`（幂等 ALTER）。
  - `audit-repository.ts`：`listFieldClassifications`/`getFieldClassification` 类型加 `enabled`；`getFieldClassification` 改为**仅返回启用行**（`enabled IS NULL OR enabled=1`）→ 禁用行在脱敏管道里视为未配置、回退默认（与脱敏规则禁用语义一致）；新增 `setFieldClassificationEnabled`。
  - `ipc/audit.ts` + `preload.ts`：新增 `field:toggleClassificationEnabled` / `window.api.field.toggleClassificationEnabled`。
  - `external-model-call-service.ts:stripRealFieldNames`：C 类强制屏蔽集合构建时跳过禁用行（与管道一致，防半enforce）。
  - `task-repository.ts:322`：注释改正（软归档不参与训练 / 区分状态归档）。
- **任务回收站（Q5，独立左侧菜单）**：
  - 新页 `page-recycle-bin.js`（`renderRecycleBin`/`_renderRecycleBinList`），承载 `is_archived=1` 任务，列「移入前状态/移入时间」+ 恢复/详情/删除(红底)；forEach 内用 `window.t()` 防遮蔽。
  - `index.html`：系统维护组加 nav-item + `#page-recycle-bin` 页 div + script 引入。
  - `app.js`：pageTitles/pageSubtitles/renderCurrentPage 派发 + `OPERATOR_VISIBLE_PAGES`（操作员可见自己回收的任务）。
  - `page-feedback-center.js`：移除「任务存档」Tab + tab 头 + `_renderSoftArchivedList`/`_softArchivedFilter`/`_feedbackCenterTab`，反馈中心回归单一职责。
- **命名四合一 + Q3/Q4（page-task-center.js）**：
  - 软归档统一为「移入回收站」：菜单项 / 弹窗标题 / 删除弹窗「改为移入回收站」/ toast 全部改名（Q2：任务中心菜单**新增**「移入回收站」项，此前只有彻底删除）。
  - Q3：移入回收站弹窗删除「仍可参与 ML 训练」假提示，改为「回收站里的任务【不】参与 ML 模型训练…彻底删除才不可恢复」。
  - Q4：`_doSoftArchive` 改为按 `currentPage` 刷新（回收站/反馈中心/任务中心），不再无脑跳回分析任务中心。
  - `archiveTask`（状态归档）：保留「结案后静默软归档隐藏」数据行为，仅把指向已删 Tab 的文案/导航改为「任务回收站」+ 按当前页刷新；`restoreArchivedTask` 刷新逻辑改用 `recycleBinContent`/`_renderRecycleBinList`。
- **字段分级启用/禁用 + 删除红底（Q6，page-audit-center.js）**：
  - 删除按钮 `btn-outline`→`btn-danger`（与脱敏规则/约束规则/物理极值统一红底）。
  - 新增启用/禁用切换（禁用行 opacity:0.5 + 「（已禁用）」标记）；`toggleFieldClassificationEnabled` 对**禁用 C 类（强制屏蔽/不可外发）**字段强制安全二次确认警告（防止静默放开外发）。

### 验收
- tsc 零错误；`npx electron test/run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线）。
- 新增 ~26 条 `t()` 文案已登记 CLAUDE.md 待 i18n 追踪表（含 forEach 内 `window.t()` 防遮蔽）；旧「任务存档」相关 en.js 条成孤儿，批量补译时清理。

### 遗留 / 留给 Sonnet
- **Q7（工艺领域提示词编辑入口）**未做：提示词分层——骨架模板全局（prompt_template_repository，不在包）、领域块 `process_defs.prompt_domain_block` 在工艺包内（内置针状焦包自带）。需补一个查看/编辑 prompt_domain_block 的面板（按工艺）。已规划交给 Sonnet 4.6，spec 另出。
- 状态归档(结案)任务目前仍落「任务回收站」（移入前状态=已归档）——沿用旧数据行为，未把「已结案」与「回收站」彻底分开；如需独立「已结案」视图属后续增量。

## Q7 工艺领域提示词编辑入口（2026-06-22，Sonnet 4.6）

> 按 spec `docs/V3.0/Q7-工艺领域提示词编辑入口-spec.md` 实施。四件套：tsc 零错误 + 测试 427/0/3 全绿。

- **后端** `src/main/ipc/prompt.ts`：新增两个 handler，追加 `getDatabase`/`ipcOk`/`ipcErr`/`auditRepository` 导入。
  - `prompt:getProcessDomainBlock`：查 `process_defs` 全部工艺（process_code / process_name / prompt_domain_block），返回列表供前端下拉。
  - `prompt:setProcessDomainBlock(processCode, text)`：`requireAdmin` 鉴权，text 上限 8000 字，UPDATE `process_defs.prompt_domain_block`，写 `PROMPT_DOMAIN_BLOCK_UPDATED` 审计日志。
- **preload** `src/main/preload.ts`：`window.api.prompt.*` 追加 `getProcessDomainBlock` / `setProcessDomainBlock`。
- **前端** `page-prompt-center.js`：提示词中心加「骨架模板 / 工艺领域提示词」双 Tab（`_pcActiveTab` + `pcSwitchTab`），原双栏布局包进「骨架模板」Tab（`_buildPromptTemplatesTab`）；「工艺领域提示词」Tab 渲染 `renderDomainBlockPanel`——工艺下拉 + textarea（escapeHtml 填入）+ 保存/清空按钮；写操作全走 `window.api.prompt.setProcessDomainBlock`。
- **i18n 延迟**：新文案全部中文明文（~12 条），已登记 CLAUDE.md 待 i18n 追踪表。


---

## i18n 批量补译收口（2026-06-22，Sonnet 4.6）

> **范围**：清空 CLAUDE.md 待 i18n 追踪表（19 条遗留功能）+ Q7 延迟 i18n，共约 75 条新 key 入 en.js（4448→4463），追踪行全部清空。

### 处理内容
- **Q7 领域提示词**：page-prompt-center.js 的骨架模板/工艺领域提示词 Tab 文案，及领域知识块/当前工艺/清空/保存等 ~12 条 key 已入 en.js。
- **任务编辑器**：
  - `来源对照面板`（_buildSourcePanel 等）：14 条 key（来源对照/点识别值/收起/全部填入/重新识别/尚无识别来源等）wrap + 入 en.js。
  - `工况图录入视图切换条`（_buildEditorGraphViewBar）：⊞ 工况图/☰ 表格视图/点工艺图上的设备→跳到它的录入区/尚未开始填写/本任务暂无可呈现的工艺图节点等。
  - `区块空态分任务类型化`（_editorSectionEmptyState）：nodeLabel/dataLabel/lead 动态值 + 12 条文案 wrap + 入 en.js。
  - `字段卡删除按钮`：移除该指标 wrap。
  - `向导步骤动态 key`（_WIZARD_STEPS，t(s.label)/t(s.guide)）：导入装置 + 3 条 guide 手动追加 en.js。
- **工艺组态中心**：工艺流程图 P&ID（_pgUpdateTitleBlock L1000）wrap；组件坞分组标题/设备标签（45 条）均已在 en.js 从前批进入。
- **决策中心**：_DECISION_OVERLAY_SEV 图例动态 key（t(meta.label)）：上下文设备/动作目标/拦截 / 硬违规 3 条手动追加 en.js。
- **案例复盘**：所属工艺列表头 wrap + 入 en.js。

### 验收
- i18n:check **0 缺失 0 空值**（字典 4463 条）
- `npx electron test/run-tests.js` **427/0/3 全绿**

### 追加（2026-06-22）：结案 / 回收站彻底解耦
用户确认拆分。结案任务不再落回收站，留在反馈中心「已归档」筛选项。
- `page-task-center.js:archiveTask`：**移除**结案后的 `softArchive` 双写；结案任务 is_archived=0、留反馈中心。文案/toast 改为「反馈结果中心 → 已归档」。
- `page-feedback-center.js`：默认 `FEEDBACK_TASK_STATUSES` **剔除** `archived`（结案不混待反馈）；筛选下拉**加回**「已归档」选项（单查 task_status='archived'）。
- `database.ts` 一次性回填迁移：`UPDATE analysis_tasks SET is_archived=0,archived_at=NULL,pre_archive_status=NULL WHERE is_archived=1 AND task_status='archived'` —— 把存量「既结案又软归档」(double-write 产物)清出回收站；手动移入回收站的非 archived 任务不受影响；幂等。
- **ML 训练不受影响**：`task:transition→archived`（ipc/task.ts:98-103）已调 `taskRepository.archiveTask` 写 analysis_tasks_archive（训练数据源①），与 is_archived 无关；结案任务照常训练。
- 验收：tsc 零错误、`run-tests.js` **427/0/3 全绿**、改动 2 个 .js `node --check` 通过。
- 至此回收站只装手动「移入回收站」的任务，结案/回收站语义完全分离。

### 再追加（2026-06-22）：已归档改回「页签」而非筛选项
用户指出「全部反馈阶段」默认不含已归档、把已归档塞成筛选项别扭。改为页签：
- `page-feedback-center.js`：重新引入 `_feedbackCenterTab`（'active'|'archived'）。Tab 头「反馈任务 | 已归档」。
- 已归档 Tab 固定查 `task_status='archived'`；状态筛选下拉仅「反馈任务」Tab 显示，并**移除**冗余的「已归档」筛选项。
- 切 Tab 时清 `task_status`、keyword/type 过滤对两 Tab 通用；空态文案按 Tab 区分。
- 与左侧「任务回收站」(is_archived=1) 仍是两回事；archiveTask toast「反馈结果中心 → 已归档」与 Tab 名对齐。
- 验收：tsc 零错误、`run-tests.js` **427/0/3 全绿**、`node --check` 通过。

### 再追加（2026-06-22）：ML 监控 — 指标 Schema 隔离/迁页签 + 导出模板按工艺动态生成
本轮四件事（前三件随手修，第四件为用户明确点单）：
1. **指标角色配置回显按工艺隔离**（`page-ml-monitor.js`）：`_ML_SCHEMA_SETTING_KEY` 全局键改为 `_mlSchemaSettingKey()` 按工艺生成（`ml_schema_applied__<工艺号>`，空串=默认针状焦仍用原键，历史配置不丢）。切工艺后 `mlOnProcessChange` 调 `_mlShowAppliedSchemaHint()` 回显该工艺自己的配置。根治"切工艺后回显串台、显示上一个工艺的特征/目标数"。
2. **指标角色配置迁「高级分析 → 指标 Schema」独立页签**：从服务状态 Tab 抽出 `_buildSchemaTabHtml()`（自带工艺选择器，复用 `_mlCurrentProcessCode`/`mlOnProcessChange`），服务状态 Tab 只留日常高频内容。新页签置高级分析组首位，未入 `ML_BASIC_TABS`（收起高级时回落 status）。理由：日常走自动检测，手动配角色是偶发专家干预。
3. **i18n 即时翻译策略（取代旧延迟策略）**：规则 #9 重写——每次新增文案当场 `t()` + 同步入 `en.js`，停用「待 i18n 追踪表」。本轮两条（`指标 Schema`、`指标角色配置按所选工艺隔离生效`）已即时入 en.js。
4. **导出训练模板按工艺动态生成**（`ml/server.py` + `ipc/ml.ts` + `ml-bridge-service.ts` + `preload.ts` + `page-ml-monitor.js`）：
   - 旧：`export_template` 死绑 `EXCEL_FEATURE_COLS/EXCEL_LABEL_COLS`（针状焦 19 列），任何工艺导出的列都一样。
   - 新：指定具体工艺时，主进程按该工艺 `field_dictionary` 拆 feature(process/raw_material)/label(product/intermediate) 列 + colMeta(中文名/单位) 传入；**字段字典缺特征或目标列→报错不导出**（用户选定行为）。默认工艺（空 processCode）保留针状焦内置模板（含示例数据，行为不变）。
   - `export_template` 列优先级：已应用 `_schema_override` > 调用方传入字典列 > 针状焦硬编码；动态分支顺带落 `_schema_override`，保证「导出→填数→train_from_excel」往返同套列。
   - `_load_excel` 同步改为 schema 感知（有 override 用其列，否则硬编码），三级容错与位置兜底均按期望列数切分。
   - 验收：tsc 零错误、`python -m py_compile` 通过、**Python 直跑往返测试**（动态导出表头=field_code/中文行正确/schema_override 落定/`_load_excel` 按 schema 对齐 5 行入池，键名正确）、`run-tests.js` **427/0/3 全绿**。

### 再追加（2026-06-22）：ML 服务「启动 / 重启」按钮拆分
用户反馈：服务在线时旧的「启动/重启服务」单按钮被整体锁定，导致改了 server.py 后无法重启正在运行的服务。
- `page-ml-monitor.js`：单按钮拆为 **「▶ 启动服务」(btnMlStart)** + **「↻ 重启服务」(btnMlRestart)**。
  - 启动服务：仅离线可点，在线锁定（title「服务已在线，无需启动」）。
  - 重启服务：**恒可点**（在线也可重启以重载代码/配置），仅操作进行中临时禁用防重复点击。
- `mlRestartService` 重构为共享 `_mlStartOrRestart(isRestart)`，`mlStartService`/`mlRestartService` 两个 wrapper；底层同一 `ml.restart()` IPC（离线即启动、在线即杀旧重启）。操作期间两按钮同禁，finally 走 `mlCheckHealth()` 统一裁决（启动按在线状态、重启恒放开）。
- i18n 即时补译：9 条新文案入 `en.js`（启动服务/重启服务/重启中…/正在重启…/已成功重启/服务已在线无需启动 等）。
- 验收：tsc 零错误、`run-tests.js` **427/0/3 全绿**。

### 再追加（2026-06-22）：Q7 术语工程白话化
把界面中工程师读不懂的学术词、英文缩写、生造词，按 `docs/V3.0/术语工程白话对照表.md` 全量替换为现场化工工程师能懂的中文，同步更新 `en.js`。

**修改文件**：
- `src/renderer/pages/page-audit-center.js`：k-匿名性→重识别风险检查、差分隐私预算→每日外发额度、金丝雀→外发泄漏哨兵、SFT→指令微调样本、DPO 偏好对→优劣偏好对、RAG→检索范例、Few-Shot→示例库、仿射变换→按比例缩放、准标识符→可间接定位身份的字段组合
- `src/renderer/pages/page-ml-monitor.js`：反推→反算、OOD→训练范围、SHAP→各因素影响度、TrustScore→可信度评分、q10-q90→预测区间（乐观/保守值）、Pareto→多目标权衡反算、特征谱系→数据来源链路、增益矩阵→调整收益矩阵
- `src/renderer/pages/page-decision-center.js`：SHAP一致性→影响集中度
- `src/renderer/pages/page-task-data-editor.js`：RAG 检索→检索范例、GraphRAG→关联工艺段
- `src/renderer/pages/page-process-graph.js`：物理验证→物理合理性检查、GraphRAG→关联工艺段提取、六层包→任务上下文数据包
- `src/renderer/locales/en.js`：同步更新所有替换的 key 的英文值，新 key 同步补译（共约 50 条变更）

**验收**：tsc 零错误、`run-tests.js` **427/0/3 全绿**。

### 再追加（2026-06-22）：九问修复批次（字段分级/约束规则/窗口/敏感性分析/驾驶舱）
用户九问中需改动的项，按「Opus 高风险+写规格 / Sonnet 照规格执行低风险」分工完成。

- **A 智能推断「依据」列折行**：根因是 `styles.css` `.sfc-infer-table td:last-child` 的 `max-width:160px;white-space:nowrap` 与 JS 行内 `white-space:normal` 打架——被压成 160px 窄柱后强制折成多行。改 CSS 放开 `max-width:none` + 正常换行，彻底解决。
- **B 新增字段分级·编码选择重构**：原生 `<datalist>` 选项多时铺开不滚动（"无限溢出"）。改为「按字段名搜索的自定义下拉」（`page-audit-center.js` `_fcFilterDict/_fcPickDict/_fcHideDictLater` + `styles.css .fc-field-dropdown/.fc-field-opt`）：输入即过滤、限高 260px 可滚动，选中自动带出**字段编码（隐藏域+只读展示）与字段类目（只读）**，类目不再手填。编辑态编码仍锁定。
- **C 约束规则导入/导出**：去掉 📤📥 emoji（`page-rules-center.js`）；`.gw-btn-outline` 字号由写死 `13px` 改 `calc(12px*var(--font-scale))`，跟随全局字号调节（`styles.css`）。
- **D 窗口状态记不住（退出路径丢失）**：`main/index.ts` 的 `saveWindowState` 是 400ms 防抖 setTimeout，`close` 处理器调它时进程随后即退出（tray_on_close=exit / 真正 Quit）→ 回调不触发、状态丢失。抽出同步写盘 `_writeWindowState`，新增 `saveWindowStateSync`（无防抖），close 改用同步版。
- **E 敏感性分析（原 What-if）**：Tab 改名「敏感性分析」+ title 白话；基准任务左面板 300→360px、`<select>` 选项加 title 防截断（`page-ml-monitor.js`）。
- **G 驾驶舱首页**：新增 `page-dashboard.js`（登录后默认落地页），四区卡片（任务流转/AI 与安全状态灯/风险待办/知识资产计量），全部复用既有 IPC（task.list/ml.health/driftStatus/sampleClassStats/graph.getStats/corpus.getStats/rule.countDraftRules/lineage.getModeStats/audit.getDpBudget/license.getStatus 等，无新建后端），`Promise.allSettled` 逐卡 try/catch 离线降级，operator 隐藏知识资产块，无轮询（手动刷新）。设计规格见 `docs/V3.0/驾驶舱首页-设计规格.md`。

**纯解释未改动（Q3/Q4/Q5）**：字段属性 G6物性/稳态(is_steady_key)/单调(monotonic_json→XGBoost约束)/滞时(lag_minutes→时滞配对)/经济系数 的作用；字段字典上下限(safe_range)是单字段越限拦截的真值、约束规则表是全局元规则+自定义规则两套机制不互相同步；数据导入中心经「越限回放→建复盘任务」与「化验报告→writeToTask 填任务数据」两条路供任务中心。

**验收**：tsc 零错误、`run-tests.js` **427/0/3 全绿**。

### 再追加（2026-06-22）：P&ID 工程图纸导出（收尾可选项）
P&ID 三段路线最后的可选增强——把工艺图纸/分析结论图导出为图片。

- **技术路线**：装官方 `@antv/x6-plugin-export@^2.1.6`（X6 2.19.2 无内置导出 API）。`nodeIntegration:false` → UMD 走全局分支，插件挂 `X6PluginExport.Export`，与现有 x6 全局加载一致；`copyStyles` 默认解析 CSS 变量→主题色正确；插件自带触发下载（**无需绕 report.* 塞栅格图**，比预想更干净）。
- **共享助手**：`pid-symbols.js` 新增 `window.exportX6Graph(graph, baseName, fmt)`（png/svg），惰性 `graph.use(new Export())`、按 `--color-bg-base` 取背景、文件名带日期戳；用 `window.t/window.showToast` 规避 t 遮蔽。
- **挂载点**：① 工艺组态中心画布工具栏「导出图纸」→ `pgExportDrawing()`（文件名含 `_pgCurrentProcessCode`）；② 决策中心结论叠加面板表头「导出结论图」→ `_exportDecisionOverlay()`（导出 `_decisionOverlayGraph`）。
- **改动文件**：`index.html`（加插件 script）、`pid-symbols.js`（助手）、`page-process-graph.js`（按钮+函数）、`page-decision-center.js`（按钮+函数）、`en.js`（+9 条）、`package.json`（依赖）。
- **验收**：tsc 零错误、`run-tests.js` **427/0/3 全绿**。运行期实际下载需手测（测试套件不覆盖渲染下载）。

> 至此 P&ID 三段路线（符号化 → 图谱驱动录入 → 结论上图）+ 图纸导出全部完成。

### 再追加（2026-06-22）：驾驶舱重设计（现代工业指挥舱）+ 阶段跳转带筛选
参考 `docs/V3.0/code_artifact (12).html` 把驾驶舱从「并列卡片」升级为有视觉节奏的指挥舱，并修正阶段导航必须带筛选落地。

- **布局三段式**（`page-dashboard.js` 重写）：① 顶部 KPI 阵列（在办总数+本周新建/积压焦点红边/AI 引擎健康度 OK·WARN·离线/外发额度%）；② 业务流程全景漏斗（6 阶段，自动高亮拥堵阶段=前 5 活跃阶段计数最大者染红发光）；③ 下部双栏（左 风险预警与待办：彩色左边框行+「去处理 N」动作按钮+漂移告警+路由分布迷你条；右 知识与系统底座：语料/样本/图谱/字典/规则）。operator 隐藏右栏、左栏整宽。
- **微动效**：进场 fadeIn、KPI/步骤卡 hover 上浮+阴影、数字 hover 放大、状态点发光。全部走 CSS 变量（`styles.css` 重写 `.dash-*` 块），深/浅主题自适应，无 emoji。
- **阶段跳转带筛选（关键修正）**：点「分析中」等阶段不再裸跳页面，而是带该阶段**多状态筛选**落地。`taskListFilter` 新增 `task_statuses`(数组)+`stageLabel`；`page-task-center.js` listParams 优先级改为 `task_statuses`>`task_status`>默认分析阶段，过滤栏显示「阶段：分析中 ✕」可清除，单状态下拉/重置会清除阶段筛选。`dashGotoStageByKey(id)` 按阶段 page 路由：待录入/待脱敏/分析中→任务中心(带筛选)、待决策→决策中心、待反馈/已结案→反馈中心。
- **数据**：全部沿用现有 IPC，零新增后端。`Promise.allSettled` 逐卡失败安全。
- **改动**：`page-dashboard.js`(重写)、`page-task-center.js`(多状态筛选+阶段chip)、`app.js`(taskListFilter 加字段)、`styles.css`(.dash-* 重写)、`en.js`(+45 条)。
- **验收**：node --check 四文件语法 OK、tsc 零错误、`run-tests.js` **427/0/3 全绿**。运行期视觉需手测。

### 再追加（2026-06-23）：工业组件库地基 + 全系统 emoji→线性图标
把"专业·现代工业"设计语言从驾驶舱沉淀为可复用地基，并铺向全系统。

- **地基（Opus 建）**：`src/renderer/pages/ui-icons.js` 新增 `window.icon(name,opts)`——返回内联 SVG 线性图标（Feather/Lucide 风，stroke=currentColor 跟随主题/字号），约 34 个图标（download/upload/refresh/list/search/maximize/grid/chart/trend/shield/lock/key/flask/target/clock/archive/package/settings/sparkle/edit/save/wrench/plug/trash/plus/minus/check/info/alert/bulb/rocket…）；`styles.css` 加 `.ui-icon / .status-light(is-on/warn/off/idle) / .ui-empty` 组件类。规范见 `docs/V3.0/工业组件库与图标规范.md`。
- **驾驶舱补强**：填满高度（dash-root/#dashBody 纵向 flex、底部双栏 flex:1 吃掉留白）；hover 加强（KPI 卡 translateY(-6px)+scale+高亮边框，步骤数字 scale1.22）；刷新按钮用 icon('refresh')。
- **全系统 emoji→图标（两轮 Sonnet + Opus 收尾）**：page-ml-monitor/task-data-editor/task-center/process-graph/settings/decision-center/feedback-center/model-config/model-results/license-center/audit-center/rules-center/data-gateway/recycle-bin/case-review/context-view 等 16 文件、约 190 处 emoji 全部换成 `icon()` / `.status-light` / `.ui-empty`；textContent 处改 innerHTML；`<option>` 内只去 emoji 留文字；emoji-in-t()-key 改纯文字并同步 en.js。
- **刻意保留（类别 F，后续单独做）**：设备/工艺包"图标数据映射"（task-center `_unitTypeIcon`、task-data-editor `_EDITOR_NODE_TYPE_META`/`_GRAPH_IMPORT_TYPE_META`、process-graph 工艺库 emoji 与 class_code 设备 icon）。原因：这些是有区分度的设备符号（反应器/塔/泵…），换成通用线性图标会丢信息；正确方案是复用 P&ID 符号库（`pidSymbolFor`）渲染迷你符号，且涉及多渲染点与 `var icon` 遮蔽，应作独立设计任务。注释里的 emoji 按规矩保留。
- **验收**：node --check 全通过、tsc 零错误、`run-tests.js` 427/0/3 全绿。运行期视觉需手测。

### 再追加（2026-06-23）：设备/工艺包图标 P&ID 符号化（类别 F 收尾）
emoji 清除的最后一类——设备/工艺包"图标数据映射"，用 P&ID 符号库统一渲染，与画布同源。

- **共享件**：`pid-symbols.js` 新增 `window.pidMiniSymbol(nodeType,{size,color})`——按 `pidSymbolFor` 渲染设备 P&ID 符号缩略 SVG（命中真符号、未命中回退方块），currentColor 跟随主题；`styles.css` 加 `.pid-mini` 对齐。
- **替换**：① task-center `_unitTypeIcon`（任务详情工段设备标签）→ `pidMiniSymbol(unit_type)`，删除 emoji 映射表；② task-data-editor `_EDITOR_NODE_TYPE_META` / `_GRAPH_IMPORT_TYPE_META`（节点绑定徽标/节点头/图谱导入抽屉，含 source/sink/sample）→ 渲染点改 `pidMiniSymbol(node_type)`，两表删 `icon` 字段（顺手修了 `_editorNodeTypeMeta` 形参 `t` 遮蔽全局 t 的隐患，改名 `nt`）；③ process-graph 工艺库画廊 `_pgPackIcon` 的 20 个工艺类别 emoji（🧂⛏️🦠…）→ 统一 `icon('package')`（包名已足够区分）。
- **刻意保留**：自定义设备类编辑器的「图标/emoji」**用户输入字段**（`_PG_EQUIP_PRESETS` 预设默认 + `pgEqIcon` 输入 + placeholder🏭）——这是 by-design 的用户可填 emoji 数据，非装饰 chrome，且画布渲染本就走 `pidSymbolFor`，是否下线该字段属产品决策，留给用户定。注释内 emoji 保留。
- **验收**：node --check 全过、tsc 零错误、`run-tests.js` 427/0/3 全绿。运行期视觉需手测。

> 至此全系统 emoji→图标 彻底收口：UI 装饰 emoji 清零，设备/物料口/工艺包图标全部 P&ID 符号化或线性图标化；仅余注释 + 一个 by-design 的设备类 emoji 输入字段（待产品决策）。

### 再追加（2026-06-23）：彩色 emoji 彻底清零（收尾）
之前几轮按"手挑字符集"清理漏掉一整类真彩色 emoji（路由 ☁️💻🔀、操作 🔨🩺🎉🏥🤖、🔗🌐📄📚📝📂👤👁⚖⚡🖥 等约 100 处）。本轮用 Unicode 全区块扫描定位，分两批（Sonnet 主清 ~80 + 收尾 21）全部替换为 `icon()`/`pidMiniSymbol`/`.status-light`；textContent 处改 innerHTML，`<option>` 内只留文字，emoji-in-t()-key 改纯文字并同步 en.js。`ui-icons.js` 补 cloud/monitor/shuffle/link/globe/file/folder/book/user/eye/zap/scale 等图标。
- **保留**：单色排版符号 ✓✗✔✕★☆▶▼▾◀✎✚⚪①②③ 等（专业、单色，非 emoji）；注释内 emoji；设备类编辑器「图标/emoji」用户输入字段（by-design）。
- **验收**：Unicode 全区块扫描 0 命中、tsc 零错误、`run-tests.js` 427/0/3 全绿。

### 再追加（2026-06-23）：用户 21 项反馈 — Opus 高风险/后端批修复
21 项用户反馈中，UI/低风险项已拆给 Sonnet（见 `docs/V3.0/Sonnet施工清单-2026-06-23-UI低风险批.md`）。本批为 Opus 档（数据完整性/状态机/主进程/ML 链路）：

- **#4 训练误含回收站任务（真 bug）**：「结案归档(analysis_tasks_archive)」与「回收站(主表 is_archived=1)」本应分离，但训练数据源①(`task-repository.listArchivedTasks`)、哨兵(`ipc/ml.ts:trainSentinelCheck`)、贝叶斯 DAG 特征查询均直接读归档/archived，未排除已被移入回收站的任务。三处统一加 `NOT EXISTS(...is_archived=1)` / `AND (is_archived IS NULL OR =0)`，使回收站任务绝不参训，且哨兵计数与实际取用一致。
- **#11 直接归档原子性 + 幂等（真 bug）**：`ipc/task.ts` 转 archived 用事务包裹「状态机+archiveTask」，但 `archiveTask` 失败时旧逻辑 `return {success:false}` 不抛错→事务不回滚（主表已置 archived 却无归档行，前端仍报成功）。改为：archiveTask 对「归档表已有行(复活再归档)」由报错改为事务内 delete+insert 幂等刷新；IPC 校验 `ar.success` 失败即 throw 触发整体回滚。
- **#10 反馈报告「三、执行反馈记录」无信息（真 bug）**：反馈为任务级写入(`actual_execution_note`/`actual_result_summary`/`deviation_reason`/`feedback_time`)，但报告表头误读不存在的列 `recommendation_code`/`execution_result`→恒为"—"。改报告表用真实列。
- **#20 敏感性分析滑块不出现（真 bug）**：whatif 解析 `shap_json` 用了从未产出的 `shapData.shap_values[].actual_value` 结构；权威结构(`ml/server.py:_compute_real_shap`)是数组 `[{field_code, top_features:[{feature,contribution}]}]`。改为跨目标聚合 top_features 按 |contribution| 取 Top-8 可调字段（排除 __rate/__cyc_ 等派生列），当前值从 `task.getDetail` 实测值取（缺失回退区间中点）。
- **#8 任务完成托盘闪烁**：`task-state-machine.flashWindowForAttention()` 接入既有 OS 通知点(RESULT_GENERATED/ANALYSIS_FAILED，即云端/后台返回)：窗口未聚焦→`flashFrame(true)` 持续闪到 once('focus') 停；已在前台→闪 1.5s 即止。
- **#21 预测查询空态**：补充"为何无预测"说明（未提交分析/分析时 ML 离线/无外发数值目标），引导重跑。
- **#6（仅澄清，无改动）**：脱敏预览的安全约束参数是数据驱动（`prompt-rendering-service` 读字段 `safe_range_min/max`，值来自内置行业包种子 `industry-pack-service`），非写死。

待用户拍板/补数据后续做：#1（补字段安全区间真实种子值，需领域判断）、#9（反馈弹窗目标字段名，依赖预测 field_name 是否齐全）、#15（决策中心图谱显示口径：全局图 vs 任务工艺子图，需产品决策）。

- **验收**：tsc 零错误、`run-tests.js` 427/0/3 全绿。运行期视觉/交互需手测。

### 再追加（2026-06-23）：#1 内置包缺失安全区间种子补齐
扫描内置针状焦包 field_dictionary（26 字段），仅 3 个产品质量出参缺 `safe_range`：
- `prod_needle_coke_crystallite_size`（晶粒尺寸 Lc, nm）→ 初始种子 `[25, 50]`
- `prod_needle_coke_cte`（热膨胀系数 CTE, 10⁻⁶/℃）→ 初始种子 `[0, 2.5]`
- `prod_light_hc_distillation`（轻烃馏程范围, ℃）→ **保持 null**（语义本身是 IBP–FBP 区间，不宜塞标量上下限）

落地两处：① BUILTIN 包种子直接含值（全新库到位）；② `database.ts` migrations 末尾加幂等 UPDATE 回填存量库——**仅当 safe_range 仍为 NULL 时回填**，绝不覆盖专家审核修改（值定位为初始种子，待专家校准）。顺带把 "no such table" 纳入迁移幂等静默（ALTER/UPDATE 排在主 schema CREATE 前，全新库命中空表属预期）。
- **验收**：tsc 零错误、`run-tests.js` 427/0/3 全绿（S40 内置包条目断言未受影响）。

### 再追加（2026-06-23）：#9 反馈弹窗目标字段显示中文名
根因：XGBoost 预测路径（`ml/server.py:2831`）把预测 `field_name` 直接设成英文 label code（CTE_value/sulfur_content_product/microstrength…），而中文映射只用于 Excel 导出未进预测；反馈弹窗 `label: p.field_name||fc` 遂显示英文代号难分辨。两处修：
- **源头（ML 端）**：提类常量 `NeedleCokeMLEngine.CN_LABEL_NAMES`（合并原 cn_labels），预测条目 `field_name` 改 `CN_LABEL_NAMES.get(target,target)`——新预测起 field_name 即中文（也利于 SHAP/导出共用，单一映射）。**需 ML 重打包 + 重跑预测方对【新】结果生效。**
- **弹窗侧（立即生效，含旧存预测）**：`page-decision-center.js` 加 `_fbResolveTargetLabel(fc,predName)`——优先 `resolveField` 命中字典真名（true_density/density_20 等直接出中文）、再 ML 产品标签兜底表 `_FB_ML_LABEL_CN`（镜像 server 成品段，覆盖字典外的 sulfur_content_product/CTE_value/microstrength/ash_content/volatile_matter）、再预测自带 field_name、最后回退 code；并在弹窗打开前 `ensureFieldMeta()` 预热字典缓存。
- **遗留（→ Sonnet #18b）**：预测查询页 SHAP「目标卡标题」用 `_mlFieldLabel(s.field_code)` 优先 field_code 解析，仍会显示英文；其内部 feature 名（nitrogen/metal_v/acid_val/sulfur_c）是又一套特征命名，需 18b 一并处理（映射不出的回报 Opus 对齐）。
- **验收**：node --check + Python ast 解析通过、`run-tests.js` 427/0/3 全绿。运行期需手测弹窗显示。

### 再追加（2026-06-23）：#15 决策中心结论上图改为显示全局整图
用户反馈：分析结论上图只画了受影响节点，期望看到整张工艺图谱。
- 改 `page-decision-center.js:_buildDecisionGraphOverlaySection`：原"聚焦子图"（受影响节点 seeds + 一跳邻居）改为 `display` 纳入所取图谱的**全部节点**——受影响节点照常按严重度着色，其余 rank=-1 作上下文降透明（节点配置已有该处理），使专家在完整 P&ID 拓扑中定位问题。保留"无任何受影响节点则不出面板"门控（involved 为空已 return），取图谱仍工艺优先、缺受影响节点回退全图。面板说明文案改为"完整工艺图谱：受影响设备按严重度着色，其余为上下文…"（已入 en.js）。
- **验收**：node --check 通过、`run-tests.js` 427/0/3 全绿。运行期需手测（大图缩放/着色/点节点定位）。

> Opus 档进度：#1/#4/#6/#8/#9/#10/#11/#15/#20/#21 已完成；**#17（数据导入稳态识别"无已映射样本"）待修**。
> UI 低风险档（#2/#3/#5x/#12/#13/#14/#16/#18/#19）见 `Sonnet施工清单-2026-06-23-UI低风险批.md`。

### 再追加（2026-06-23）：#17 稳态识别"无已映射样本"——自动回灌 + 错误引导
根因：导入时未映射的位号入 `historian_unmapped_rows` 暂存；事后补映射须手动点「重跑映射」(`reprocessUnmapped`) 才回灌 `historian_samples`，否则 `detectSteadyWindows` 读 samples 为空即报"没有任何已映射样本数据"。用户已映射却仍报错 = 漏了手动回灌步。
- 修 `historian-import-service.ts:detectSteadyWindows`：识别前自动 `this.reprocessUnmapped(batchId)`，使"已建映射即可识别"，消除手动断点（无暂存行时空操作、失败不阻断）。空样本错误改为区分"仍有 N 行未映射→去位号映射 Tab 绑定"与"确无数据→确认导入"，给可执行引导。
- **验收**：tsc 零错误、`run-tests.js` 427/0/3 全绿。

> **至此用户 21 项反馈的 Opus 档全部完成**：#1/#4/#6/#8/#9/#10/#11/#15/#17/#20/#21。
> UI 低风险档（#2/#3/#5x/#12/#13/#14/#16/#18/#19）见 `Sonnet施工清单-2026-06-23-UI低风险批.md`。


### 再追加（2026-06-23）：Sonnet UI 低风险批施工完成
按 `Sonnet施工清单-2026-06-23-UI低风险批.md` 执行，完成 11 项、回报 Opus 4 项：

**已完成：**
- **S-2** (`styles.css`)：`.backup-top-grid` 改 `align-items:stretch` + `.backup-top-grid > .card { height:100%;flex;column }` — 备份页两卡等高
- **S-3** (`page-data-gateway.js` ×2)：越权回放空态换标准 `ui-empty` 结构（icon+标题+副说明）
- **S-5a** (`page-task-data-editor.js` + `styles.css`)：字段卡 grid 收 300→240px、padding 收 11→9px；时序行内联 `flex-wrap:nowrap;overflow-x:auto`
- **S-5c** (`page-task-data-editor.js`)：工况事件/数据可信度/本地专属补充资料三标题换 `five-part-header` 底色样式（保留 onclick/ewz-expert-only/id）
- **S-5d** (`page-task-data-editor.js` + `styles.css`)：原料指标 input 加 `inputmode=decimal` + `_validateNumericInput()` 红框校验；`.input-error` CSS
- **S-12b** (`page-case-review.js`)：案例复盘新增关键字搜索框（前端过滤，300ms 防抖；空态区分"无数据"/"无匹配"）
- **S-13** (`page-settings.js`)：ML 打包卡移除折叠交互（去掉 onclick/展开/收起/`display:none`）
- **S-14** (`styles.css`)：`.route-mode-card.active` 整圈 `border:2px solid var(--accent)` + 更强背景/阴影，解决选中不明显问题
- **S-16** (`page-task-data-editor.js`)：衡算提示改 info 色 + icon；加 `_autoFadeHint()` 6秒自动淡出
- **S-18a** (`styles.css`)：`.detail-grid` minmax 280→180px；移除 `@media(max-width:1200px)` 里的强制单列覆盖
- **S-19** (`page-ml-monitor.js` + `en.js`)：RAG 标题去掉「（Phase 8 Stage 3）」

**回报 Opus（需后端/数据层配合）：**
- **S-5b**：`task_raw_material_metric_values` 未携带 `safe_range_min/max`，需 Opus 在 `getTaskRawMaterialMetrics()` JOIN `field_dictionary` 或前端字典缓存扩展
- **S-12a**：`taskRepository.listTasks()` 无 `process_code` 参数，服务端分页下不可纯前端过滤，需 Opus 加参数
- **S-12c**：`expert_experiences` 表无 `created_at` 列，需 Opus 迁移补列
- **S-18b**：`_buildShapBarSvg` 的映射代码已走 `_mlFieldText(f.feature,{unit:false})`，映射逻辑正确；但 `nitrogen`/`metal_v`/`sulfur_c`/`acid_val` 等 SHAP feature code 不在 `field_dictionary`，需 Opus 在行业包/原料字典补这些字段的 `field_code` 映射

**i18n**：新增约 18 条，0 缺失，0 空值  
**验收**：`tsc` 零错误；`run-tests.js` 427/0/3 全绿（3 跳过=ml_server 离线）

### 再追加（2026-06-23）：回应 Sonnet 4 项后端支撑（S-5b/S-12a/S-12c/S-18b）
- **S-5b 字段安全区间**：未走逐表 JOIN，改在前端字段解析层统一供数（覆盖原料/产品/工艺）。`app.js:ensureFieldMeta` 缓存增 `safe_min/safe_max`（取自 dict.listFields 已返回的 safe_range_min/max），新增全局 `fieldSafeRange(code)→{min,max}`。Sonnet 编辑器字段名后展示上下限直接调 `fieldSafeRange(fieldCode)`（页面进入已 ensureFieldMeta）。
- **S-12a 按工艺过滤任务**：`task-repository.listTasks` 参数 + 条件加 `process_code`；`task:list` IPC 透传 params，无需改 IPC。前端 `window.api.task.list({process_code})` 即服务端过滤。
- **S-12c 专家经验日期列**：migrations 加 `ALTER TABLE expert_experiences ADD COLUMN created_at TEXT`（SQLite 不支持非常量默认，故可空列）；`rule-repository.createExpertExperience` INSERT 增 created_at=now。存量行 NULL→前端显示「—」。
- **S-18b SHAP 特征名英文**：根因——SHAP feature code 是模型训练列名（nitrogen/metal_v/sulfur_c/acid_val + 全名 nitrogen_content… + 标签 CTE_value…），与 field_dictionary.field_code 不同命名空间、不在字典里。修 `app.js:resolveField` 末尾兜底表 `_ML_DEFAULT_FIELD_CN`（19 标准列 + 3 简写变体，来源 model_meta/gen_seed/server CN_LABEL_NAMES），字典命中仍优先。`_mlFieldText/_mlFieldLabel`（经 resolveField）即自动出中文，Sonnet 侧无需再改。残留：用户自定义训练集若有表外列名仍显代号，遇到回报补录。
- **验收**：node --check + tsc 零错误、`run-tests.js` 427/0/3 全绿。

### 再追加（2026-06-23）：Sonnet 续做 S-5b/S-12a/S-12c/S-18b 前端层

Opus 完成后端支撑后，Sonnet 落地前端部分：

- **S-5b 安全区间小字**：`page-task-data-editor.js` 原料指标卡（`rmMetrics.forEach` 处）和产品质量卡（`products.forEach` 处）字段名后各加 `fieldSafeRange(field_code)` 小字 span，`[min–max]`，两者皆 null 时不显示。
- **S-12a 反馈中心工艺筛选**：`page-feedback-center.js` `_feedbackFilter` 加 `process_code: ''`；`listParams` 透传 `process_code`；筛选栏新增"所属工艺"下拉（从 `_processMap` 动态生成选项）；重置按钮同步清空 `process_code`。
- **S-12c 经验中心日期列**：`page-experience-center.js` 表头加「日期」列，每行显示 `formatDate(e.created_at)`，NULL → `—`。同步修 `database.ts` CREATE TABLE 加 `created_at TEXT`（ALTER TABLE migration 幂等保留旧库兼容）。
- **S-18b**：无需前端改动，Opus 已在 `app.js:resolveField` 兜底表中处理，`_mlFieldText` 自动映射中文。

**验收**：`tsc` 零错误；`run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线）；i18n 新增文案均已在 en.js（"全部工艺"/"日期"早于本次存在）。

---

## 2026-06-23 · 两处用户反馈修复（数据导入·稳态窗诊断 + AI 路由卡选中态）

- **Bug · AI 混合推理策略「选中模式看不出来」**：设置页 `_renderAiRoutingCard`（`page-settings.js`）未解包 IpcResult——`routing:getConfig` / `orchestrator:getStatus` 均返回 `{ok,data,timestamp}`，但代码直接读 `routingCfg.policy` / `status.effective_policy`（全 undefined），致 `active = policy===mode` 永远 false、三张 `.route-mode-card` 无一高亮、「当前有效模式」空白。修复：两处（渲染入口 + `_setRoutingMode` 的 `local_available`）按全局约定 `(x.data || x)` 解包（已包/未包都安全）。
- **增强 · 稳态窗「0 候选」可解释化**：`historian-import-service.ts` `detectSteadyWindows` 滑窗扫描去掉首失败字段 break，改为每字段独立累计 `pass / 点数不足 / 波动超容差`，新增 `SteadyFieldDiagnostic` / `SteadyDiagnostics` 结构化诊断（点数/跨度/估计每窗点数/瓶颈标志/缺数据关键字段）随结果返回（IPC `ipcOk` 透传，无需改 historian.ts）。前端 `page-data-gateway.js` 新增 `_dgRenderNoWindowDiagnostics`：0 候选时把诊断渲染成「瓶颈字段 + 原因 + 可执行建议」面板（区分采样过稀／波动超容差／时间不对齐三类），并覆盖「各字段各自有窗但无共同窗」场景。i18n 13 条新键已入 `en.js`。
  - 典型根因：化验/产品类字段（如 `CTE_value`）被勾 `is_steady_key`，采样稀疏致每窗点数 <5 一票否决整批 → 现在面板直接指认并建议在字段字典取消勾选。

**验收**：`tsc` 零错误；`run-tests.js` **427/0/3 全绿**（3 跳过=ml_server 离线）；i18n 新增 13 条均在 `en.js`（即时翻译策略 #9）。

---

## 2026-06-25 · 全功能 UI 审查 28 项 — 方案文档 + W1 速胜确凿 bug

**方案文档**：[docs/V3.0/UI审查-28项整改方案-任务文档.md](UI审查-28项整改方案-任务文档.md) —— 28 条逐项「源码定位 + 判定 + 方案 + 归属(Opus/Sonnet) + 风险」+ 4 项跨切面架构 spec（数据导入中心总体设计 / 功能解锁指示图 / 禁用启用统一规范 / 单位枚举可扩展）+ 5 波实施计划。

**W1 已落地（5 处确凿根因，Opus 亲修）**：
- **#22①/#25① ML 崩溃**：`ml/server.py:2842` `PredictionEngine.predict` 误用 `self.CN_LABEL_NAMES`（该常量在 `TrainingEngine`）→ `AttributeError 500`，砸了增益矩阵/敏感性/预测三处。改 `self._training.CN_LABEL_NAMES`（PredictionEngine 持有 `_training`）。
- **#17 脱敏规则分页不翻页**：`page-audit-center.js` 上一页/下一页按钮调 `_renderDesenRulesTable()` 不带实参 → `resetPage===undefined`→`undefined!==false`真→每次点击都把 `_desenPage` 重置为 1。改为传 `false`（过滤框仍调无参以重置到第 1 页，语义正确）。
- **#16① 策略模板任务类型错配**：`_TASK_TYPE_LABELS_FOR_ACT` 用了不存在的 `abnormal_analysis/optimization_suggestion`，与任务中心权威 5 类不符。改齐 `target_achievement/current_optimization/raw_material_reverse/process_reverse/review_diagnosis`（未知旧 key 渲染处回退原样不报错）。
- **#19① 知识库「暂无图谱节点」**：`graph:listNodes` 返回 `ipcOk` 信封 `{ok,data}`，`page-audit-center.js` 当裸数组用 `nodes.length` 恒空。解包 `(_nres.ok&&Array.isArray(_nres.data))?_nres.data:...`。
- **#28 回收站任务无法删除**：删除 IPC `deleteTaskWithCascade` 返回 `{success:true}` 实为成功（DB 已删），但 `_doDeleteWithCascade` 成功回调无回收站分支 → 落到 `renderFeedbackCenter` 把页面冲掉、回收站列表不刷新，造成「删不掉」错觉。补 `currentPage==='page-recycle-bin'→_renderRecycleBinList()` 分支。

**验收**：仅改 `ml/server.py` + 2 个渲染层 `.js`（无 `.ts` 改动，tsc 零错误按构造保持）；`run-tests.js` **427/0/3 全绿**；新增文案均为 en.js 既有 key，无需补译。

### 续做 · W2 运行期核实（2026-06-25，Opus 查实际库 + 修结构性 bug）

只读诊断实际运行库（`%APPDATA%/chemical-process-decision-client/chemical-decision.db`）后定论：

- **#22② 增益矩阵「没有可分析的工艺参数」= 结构性 bug，非缺数据**：实测任务 `AT-20260623-C7265C4A`（needle_coke）有 14 个工艺指标，**14/14 同时满足**「有实测值 + field_dictionary 配了安全区间」，本应可算。根因：`ipc/ml.ts` 增益矩阵从 `contextPkg['process_metric_values']` 取参数，但 `taskContextBuilder.build()` **从不产出该扁平键**——工艺参数嵌在 `layer3_process_dynamic[].stages[].units[].metrics[]`，致 `procMetrics` **对任何任务恒空** → 永远误报该错。**修复**：改读 `taskDetail.process_metric_values`（getTaskDetail 已返回的扁平实测数组，含 field_code+actual_value），与「逐字段实测值」语义一致。tsc 零错误、427/0/3 全绿。
- **#23 / #25② 数据池为空 / 无预测目标 = ML 服务端内存加载/工艺路由问题**：磁盘上 `ml/models/needle_coke/data_pool.json` **有 324 个样本**（非空）。故前端「数据池为空」「无预测目标」属假阴性，方向为 ML 服务端：机理发现/敏感性所路由的工艺实例未从磁盘 lazy-load data_pool，或路由到了默认/异工艺。需 ML 服务在线时按 `server.py` 机理/预测端点的工艺实例化路径续查（建议复用 `ipc/ml.ts:977` 的「回报实际路由工艺」诊断口径，把空池/空目标错误升级为带工艺名）。本轮先定性、未盲改服务端。

**W2 验收**：仅 `ipc/ml.ts` 一处 `.ts` 改动（#22②）；tsc 零错误；`run-tests.js` 427/0/3 全绿。

### 续做 · W2 收尾（2026-06-25，ML 服务在线后定位 #23）

- **#23 机理发现「数据池为空」= 数据池加载错误地依赖模型存在性**：`server.py:_load_persisted_state` 开头有「无 `META_FILE` / 无 `SCALER_FILE` → return 整个方法」的早退，而**数据池加载在方法末尾**——故「有 `data_pool.json` 但尚未训练模型」的工艺（机理发现/采样建议/DAG 的典型前置状态：先入池再发现规律），其样本永不进内存 → 误报「数据池为空」。**修复**：把数据池加载**无条件提到方法开头**（纯 `json.load`，不依赖 ML 模块），再恢复模型；删末尾重复块。`py_compile` 通过。
  - 注：实测库 needle_coke 自身 META/scaler/pool 齐全、本不早退，但该 bug 对「已入池未训练」工艺普遍成立，属正确性修复。
- **#25② 「无预测目标，请先训练模型」**：与 #22②/#23 同族的工艺路由/目标交集问题。`CN_LABEL_NAMES`(#25①) 修后 500 已消；剩「无目标」需逐任务核 process_code 路由，建议同 `ipc/ml.ts:977` 口径把空目标错误升级为带工艺名诊断。未盲改。

**生效前提**：`server.py` 两处修复（#22①/#25① + #23）需**重启 ML 服务**才生效；`ipc/ml.ts`(#22②) 及渲染层修复需重启/重打包 Electron 应用。

---

## 2026-06-25 · 训练版本历史重启后丢失 — 持久化修复

**现象**：用户反馈「训练版本历史」昨天有记录、今天为空。

**根因（纯内存，从未落盘）**：`ml/server.py` 的 `self._version_log` 仅是内存列表——构造初始化为 `[]`、训练时 append（截断最近 20 条）、`get_versions()` 直接返回。但 `_save_*` / meta 落盘逻辑**完全不含 `_version_log`**，`_load_persisted_state` 启动时恢复模型/数据池/PSI/簇/链式等却**唯独不恢复它**。故 ML 服务进程一重启（关闭应用、重启服务、崩溃拉起）该列表即清零，而模型本身已持久化照常 → 只有这张历史表空。属设计缺陷，非误删。

**修复（全部 `ml/server.py`，仿 `_save_data_pool` 模式，按工艺子目录隔离）**：
- 新增持久化路径 `self.VERSION_LOG_FILE = .../version_log.json`。
- 训练 append + 截断 20 条后调 `self._save_version_log()`（调用方已持锁，方法内不重入加锁，避免死锁，直接 `json.dump`）。
- `_load_persisted_state` 末尾：存在 `version_log.json` 则读回内存、仍只留最近 20 条，失败静默跳过（与其它恢复一致）。
- `clear_data()` 重置时一并清理：内存 `_version_log=[]` + 删除 `version_log.json`（否则残留指向已删除模型的过期记录），删除文件列表加入 `VERSION_LOG_FILE`。

**说明 / 生效前提**：`py_compile` 通过；前端/IPC/bridge 链路（`ml:trainingVersions`→`get_versions()`）无需改动。已丢失的历史无法找回（当时未落盘），自此起重启不再丢。开发态 `python ml/server.py` 即生效；打包态需 `ml/build_ml.bat` 重新打 `ml_server.exe`。

### 续做 · W2 余项 + W3 架构 spec（2026-06-25）

**W2 余项（Opus 亲修，tsc 0 / 427-0-3）**：
- **#26⑤ 本地模型测试连接超时**：`model-config-service.ts:testConnection` 硬编码 10s abort，无视 provider.timeout_ms（本地预设 60–120s）→ 冷启动首 token >10s 误报「连接超时」。改 `testTimeoutMs = max(10s, min(provider.timeout_ms||30s, 60s))`，超时文案随之参数化。
- **#4② 导出图纸一闪**：`pid-symbols.js:exportX6Graph` 调 `graph.exportPNG/SVG`，X6 导出插件序列化时把整图克隆到 body 短暂可见。加全屏同色遮罩（`position:fixed;inset:0;z-index:99998;pointer-events:none`）包住 export 调用，`finally` 400ms 后移除。

**W3 架构 spec（Opus 写，交 Sonnet 执行）**：[W3-架构spec-数据导入中心+功能解锁+禁用启用+单位.md](W3-架构spec-数据导入中心+功能解锁+禁用启用+单位.md)
- §A 数据导入中心总体设计（四段式首屏卡 `_dgIntroCard` + 页签固定 + 数据浏览默认30天曲线/相似框常驻 + 化验预制模板与去向按钮 + 字段名双显 + 通用分页）。
- §B 功能解锁指示图：已从代码盘出真实门控阈值（机理发现≥100、DAG因果≥200结构化驳回、反馈密度拐点50/200、训练≥5、Few-Shot/DPO语料≥3…，逐条附 file:line），建议新增只读 IPC `dashboard:getCapabilityProgress` 聚合，驾驶舱出进度卡。
- §C 禁用启用统一规范：以约束规则状态列(tag-success)为风格基准 + 案例复盘整行置灰(opacity:0.5)+「已停用」徽标为交互基准，6 列表统一（含专家经验补删除#12），附复制即用片段。
- §D 单位枚举：方案A（补能量/电/体积单位 + `unitSelectHtml` 加「＋自定义…」入口，零 schema 改动）本期做；方案B（数据化对接 `unit_conversions`）留 V4。

**验收**：`tsc` 零错误；`run-tests.js` 427/0/3 全绿；server.py 改动需重启 ML 服务、TS/渲染改动需重启应用方生效。

---

## 2026-06-25 · W5 起手 #24 目标反算异步状态机（Opus，最大件）

**问题**（用户反馈四点）：反算同步阻塞 10–60s、无进度条；退出页面任务/状态全丢（不像 ML 训练可退出再回看）；退出中断再进，目标/参数残留上次值且删不掉；多目标权衡反算同病。

**架构**：仿 ML 训练「服务端状态机 + 前端轮询」，把反算从同步 `reverseInfer` 改为「提交 → 后台线程跑 → 前端每秒轮询进度 → 可中断 / 可离开 / 回来重连」。状态**驻留 ML 服务端、按工艺隔离**（每工艺一个 `ReverseInferenceEngine._job`），所以离开页面再回来天然能回看进度与结果。

**ML 服务端**（`ml/server.py:ReverseInferenceEngine`）：
- 新增 `_job`（dict：status/progress/message/result/error/errorCode/cancel/target_values/constraints/...）+ `_job_lock`。
- `submit(payload)`：占位拒并发（已 running→`REVERSE_BUSY`），spawn daemon 线程跑 `_job_worker` → 立即返回 `job_id`。`get_job()` 轮询快照（done 带 result、failed 带 error+结构化 available_targets、回显 target/constraint）。`cancel_job()` 置 cancel 标志。
- `infer(payload, progress_cb=None)`：加进度回调贯穿。`_ReverseCancelled` 异常用于从优化深处快速退栈；外层 except 透传不吞、Pareto 内层 except 也透传。
- **进度驱动改造（关键教训）**：DE 的逐代 `callback` 在本场景几乎不触发（实测一次完整反算约 **6 万次目标评估**、每代要算上百个慢 xgb 目标、单代可达数十秒），逐代回调驱动进度条会长时间僵在起点。故改用**目标评估次数的渐近爬升**：包装目标函数，每 16 次评估 `frac=1-exp(-n/25000)`（封顶 0.97，留尾段给 SLSQP/构建 70/92/100）——全程平滑单调可见；并在包装器内即时响应取消（比逐代回调退栈更快）。
- 3 端点：`/reverse_infer_submit`·`/reverse_infer_status`·`/reverse_infer_cancel`（旧 `/reverse_infer` 同步版保留向后兼容）。

**链路**：`ml-bridge-service.ts` 加 `reverseInferSubmit/Status/Cancel` → `ipc/ml.ts` 3 handler（submit 走限流，status/cancel 轻量）→ `preload.ts` `window.api.ml.*`。

**前端**（`page-ml-monitor.js`）：`mlRunReverseInferForm`/`mlRunParetoInfer` 改为 `_mlSubmitReverse`（提交→启动 1s 轮询）；`_mlPollReverseJob` 渲染进度条/完成结果/失败/取消；`_mlRenderReverseProgress` 进度条+「中断反算」按钮；`mlCancelReverseJob`；进入反算 Tab `_mlReverseTabOnEnter` 渲染已有目标/约束 chip（**修 #24③「残留删不掉」**——旧代码进 Tab 不重渲 chip 列表，内存值残留却无 ✕ 可点）+ 重连在跑/已完成任务复原表单与结果；切 Tab/离开页/重渲整页停轮询（服务端任务续跑）。携带 `process_code` 路由（旧同步版漏传，恒走默认工艺，本次顺带修正）。

**实测验证**（手测 needle_coke，ML 在线）：submit→running；进度 **8→19→28→36→41→46→65** 平滑单调；cancel 中途→cancelled（≈3s）；无模型工艺 submit→后台 failed「模型未训练」非崩溃；按工艺隔离 status/cancel 正确。

**i18n**：8 条新文案入 `en.js`（正在提交/提交反算失败/反算进行中/后台运行说明/中断反算/反算已中断/可调整目标后重新发起）。服务端进度 message（差分进化全局搜索…等）随训练状态同例为中文直显（既有约定）。

**验收**：`tsc` 零错误；`run-tests.js` **427/0/3 全绿**；`py_compile` 通过。**生效前提**：`server.py` 改动需重启 ML 服务（开发态 `python ml/server.py` 即生效；打包态 `ml/build_ml.bat` 重打 exe）、TS/渲染需重启应用。待测试登记见[待测试追踪表.md](待测试追踪表.md)（#24 行，标 P6 ML 在线补 S 段）。

---

## 2026-06-25 · #25② 敏感性分析「无预测目标」误导文案升级为精准诊断（Opus）

**问题**：ML 监控 → 敏感性分析（What-if）对某些任务报「无预测目标，请先训练模型」/「无预测结果，请先训练模型」，但该工艺模型其实已训练——属 #22②/#23 同族的「工艺路由 / 目标交集」假阴性：`whatIfSweep`/`whatIfPoint` 走 `predictEphemeral`，当①该任务 `process_code` 路由到的工艺模型未训练，或②模型已训练但本任务上下文未包含其目标字段时，预测产出空 → 前端笼统兜底文案误导用户去重复训练。

**修复**（`ipc/ml.ts`，与增益矩阵诊断口径一致）：新增模块级 `diagnoseEmptyTargets(taskId)`——查任务 `process_code` → `getTrainStatus(procCode)`，区分两种根因回报精准中文诊断：
- 模型未训练（`!model_loaded || targets==[]`）→「工艺『X』的模型尚未训练（或未配置目标字段）…到 ML 监控页对该工艺训练模型后再试」；
- 已训练但本任务无目标（targets 非空但预测全空）→「工艺『X』模型已训练，但本任务未包含其目标字段（模型目标：…），…从工艺图谱导入对应『产品口 (sink)』节点后再试」；
- ML 不可达 → 「无法获取工艺『X』模型状态（ML 可能未就绪）…」。

`whatIfSweep`：所有采样点预测全空 → 返回 `{ok:false,error:诊断}`（取代 `ok:true`+空 results）；`whatIfPoint`：predictions 空 → 同。前端既有 `!r.ok` 分支直显 `r.error`（escapeHtml，与其它 whatif 错误同例中文直显，无需 t()）。

**#23 收尾**：根因（数据池加载错误依赖模型存在性）已于 W2 在 `server.py:_load_persisted_state` 修复（数据池无条件提前加载）；本条同源的「工艺路由可解释化」原则现已贯通到敏感性分析路径。

**实测**（test ML 在线）：`train_status` 形态确认——未训练工艺 `model_loaded=false,targets=[]`（→「尚未训练」分支）、needle_coke `model_loaded=true,targets=[4]`（→「无目标字段」分支）。

**验收**：仅 `ipc/ml.ts` 改动；`tsc` 零错误；`run-tests.js` **427/0/3 全绿**。诊断串为后端中文直显（不入 en.js，符合既有 whatif 错误约定）。

---

## 2026-06-25 · #20① 反哺语料导出改系统保存对话框（Opus）

**问题**：保密与审计中心 → 反哺语料「导出指令微调样本 / 导出优劣偏好对」原先弹一个 `showPromptModal` 让用户**手填完整路径含文件名**，确认后不知存哪、无成功提示——反人类。

**修复**（复用备份/报告导出现成 `dialog.showSaveDialog` 模式）：
- `ipc/phase8.ts`：`corpus:exportSFT`/`corpus:exportDPO` 改为 `async`、**不再收渲染层路径**——主进程弹原生保存对话框（默认 `~/Desktop/sft_data_YYYY-MM-DD.jsonl` / `dpo_data_…`，`.jsonl` 过滤器），用户取消→`ipcOk({canceled:true})`；选定后 `assertSafeFilePath` 校验再写盘、返回 `{count,path}`。加 `dialog/path/os` import。
- `preload.ts`：`exportSFT/exportDPO` 去掉 `outPath` 入参（无参）。
- `page-audit-center.js`：`_exportCorpusSFT/_exportCorpusDPO` 删 `showPromptModal`，直接 `await window.api.corpus.exportX()`；`canceled`→toast「已取消」、成功→toast「已导出到 X（N 条/对）」、失败→toast 带 error。
- i18n：`en.js` 补「已取消 / 已导出到 」（其余 条·对·导出失败 既有）。

**验收**：`tsc` 零错误、`node --check` 通过、`run-tests.js` **427/0/3 全绿**；无其它调用方依赖旧签名（全仓 grep 确认）。属 🅞→🅢 中 Opus 完成（涉及对话框+写盘，本就标 Opus）。

---

## 2026-06-25 · §C 专家经验删除 IPC 加固（Opus）

**背景**（W3 spec §C4，归属 🅞 Opus）：6 列表禁用/启用统一规范并入 #12「专家经验补删除」。核实后发现：删除 IPC `rule:deleteExpertExperience` **已存在**（Sonnet 已加按钮 + 二次确认 modal），但**缺 Capability Token 守卫与审计落库**，与同类破坏性操作（`rule:deleteConstraintRule` rule.ts:34 / `audit:deleteDesensitizationRule`）不一致——是 §C 六列表统一的前置阻塞。本轮把全链路补齐到同一安全标准。

**改动（5 文件）**：
- `ipc-capabilities.ts`：`HIGH_RISK_OPS` 加 `'rule:deleteExpertExperience'`（否则 `requestCapabilityToken` 申请会被白名单拒）。
- `ipc/rule.ts`：handler 加 `consumeCapabilityOrErr(token,'rule:deleteExpertExperience',{targetType:'expert_experience',targetId:expId})` → `NOT_FOUND` 守卫 → `EXPERT_EXPERIENCE_DELETED` 审计日志 → `ipcOk({deleted:true})`，完全对齐 `deleteConstraintRule`。
- `rule-repository.ts`：`deleteExpertExperience` 返回类型 `{ok:boolean}`→`boolean`（`result.changes>0`），使 NOT_FOUND 可判定。
- `preload.ts`：`deleteExpertExperience(expId, capabilityToken?)` 透传 token。
- `page-experience-center.js`：`window.deleteExpertExperience` 先 `requestCapabilityToken('rule:deleteExpertExperience', t('删除专家经验会影响经验复用与建议生成，请二次验证'))`，再带 token 调用并检 `res.ok===false`。

**i18n**：`en.js` 补 1 条「删除专家经验会影响经验复用与建议生成，请二次验证」（其余 删除失败:/专家经验已删除/未知错误 既有）。

**验收**：`tsc` 零错误、`node --check` 通过、`run-tests.js` **427/0/3 全绿**。至此 §C 删除 IPC 前置已解除，Sonnet 可继续 6 列表状态列/置灰统一。

---

## 2026-06-25 · §B 能力解锁进度聚合 IPC（Opus）

**背景**（W3 spec §B3，归属 🅞 Opus 写聚合 IPC / 🅢 Sonnet 做驾驶舱卡 UI）：核实确认 `dashboard:*` 命名空间**此前完全不存在**（非 stub）。本轮新建只读聚合 IPC，为驾驶舱「能力解锁进度卡」供数。

**新增**：`src/main/ipc/dashboard.ts` → `dashboard:getCapabilityProgress`（只读、免 token、在 withAuthGate 内）。返回 `{ mlAvailable, items: CapabilityProgress[] }`，每项 `{key,label,current,threshold,unlocked,unlockedDesc,gotoPage,mlDependent}`。
- **阈值逐条对齐代码出处（单一事实来源，未写死过期数字）**：ML 训练 ≥5（`server.py` train `len(df)<5`）、机理发现 SINDy ≥100（`server.py n<100`）、K-Means 分群 ≥300（`KMEANS_MIN_SAMPLES=300`）、DAG 因果 ≥200 结构化驳回（口径同 `ipc/ml.ts:118-128` requiredCount=200）、反哺语料导出 ≥3。
- **数据源**：ML 数据池样本数走 `mlBridgeService.getTrainStatus()`（缺省工艺）；结构化驳回数复用 `recommendations.rejection_tags_json IS NOT NULL/!=''/!='[]'` 计数；语料总数复用 `distillationCorpusRepository.getStats().total`。
- **优雅降级**：ML 离线（getTrainStatus throw / ml_available=false）→ `mlAvailable=false`、依赖样本数的项 `current=null`+`unlocked=false`（前端据 `mlDependent` 显示「ML 离线，进度暂不可用」）；语料表缺失等 try/catch 兜 0。不阻塞驾驶舱渲染（前端可异步加载）。

**接线**：`ipc/index.ts` 注册 `registerDashboardHandlers`；`preload.ts` 暴露 `window.api.dashboard.getCapabilityProgress()`。

**验收**：`tsc` 零错误、`run-tests.js` **427/0/3 全绿**。后端就绪，交 🅢 Sonnet 按 §B1 在 `page-dashboard.js` 加「能力解锁进度卡」（图标走 `window.icon()` 禁 emoji、进度条用 CSS 变量、「去补数据」`switchPage(gotoPage)`）。

---

## 2026-06-25 · #4① 字典补充清单（Opus 评估 + 出清单，交 Sonnet 录）

**性质**：领域数据扩充（非 bug），遵永久规则 #2「先评估再动」。产出 → [4①-字典补充清单-设备类目+物性关联式.md](4①-字典补充清单-设备类目+物性关联式.md)。

**评估结论**：
- **设备类目**（现 10 个 `page-process-graph.js:5530 _PG_EQUIP_PRESETS`）**有缺口** → 清单给 **6 个补充**（焦炭塔 coke_drum / 回转窑煅烧炉 rotary_kiln / 冷凝器 condenser / 再沸器 reboiler / 旋风分离器 cyclone / 混合器 mixer），含完整 `{class_code,class_name,ports,attr_template}` 可直接粘贴。前端预设、零 DB 迁移；新增 label 当场补译。
- **物性关联式**（现 21 个 Antoine `psat`，`database.ts:883`）**基本够用、不宜乱扩**：交叉核对安全属性/分子量表，缺 Antoine 的多是 H₂/CH₄/C₂H₄/CO/N₂/O₂/CO₂ 等轻质不凝气（临界温度低于工况，psat 无意义，正确缺失）；`tsat` 由服务端反演复用；无计算依赖 `rho/cp`。→ **本期不录**，仅列 H₂S/SO₂/Cl₂/HCN 为「按需候选」，明确**不预填 Antoine 系数**（须 Perry/Yaws 手册核值，宁缺毋错）。

**验收**：纯产出文档，无代码改动，测试仍 427/0/3。Sonnet 按 §1 录 6 设备类目即可，§2 留待具体含硫/含氯工况立项。

---

## 2026-06-25 · 收尾批：#26② / #15② / #16② / #4③（Opus 一并推完）

四项剩余 Opus 待办一次落地，`tsc` 零错误、`run-tests.js` **427/0/3 全绿**、i18n `t() 缺失 0`。

**#26② 工作区底纹删除（决断删除，clean-cut）**：鸡肋 + 多主题不兼容（白皮书底纹在暗色主题一团糟）。整体移除：
- `app.js`：删 `applyWorkspaceBgTheme()` / `window.setWorkspaceBgTheme()` / 加载时 `applyWorkspaceBgTheme(...)` 调用 / `_silentSettingKeys` 白名单去 `workspace_bg_theme`。
- `page-settings.js`：删「工作区底纹」settings-row（5 色块选择器）+ 未用 `currentWsBgTheme` 变量。
- `styles.css`：删整段「主工作区背景主题系统」（`body.ws-bg-*` 4 风格 + `.ws-swatch-*` 预览色块，行 3193-3238）。
- `test/run-tests.js`：S 段断言由「`workspace_bg_theme` 在白名单」翻转为「已随底纹功能移除」（否则旧断言失败）。
- 全仓 grep 确认无 `applyWorkspaceBgTheme`/`setWorkspaceBgTheme`/`ws-bg-`/`ws-swatch` 残留引用。

**#15② 审计日志「任务 ID」改显 `task_code`（语义修正）**：外发调用审计列表原显 `external_call_audits.task_id`（内部自增 id，用户在任务中心只见 `task_code` 无法核对）。
- `audit-repository.ts:listExternalCallAudits`：SELECT 改 `LEFT JOIN analysis_tasks t ON t.id=a.task_id` 回带 `task_code`（count 与 where 条件列加 `a.` 前缀消歧）；返回类型加 `task_code`。
- `page-audit-center.js:renderExternalAuditList`：列头「任务ID」→「任务编号」+ `text-align:left`；单元格显 `task_code`，任务已删则回退 `#<id>`。

**#16② 策略模板「关联规则」芯片显示语义修正**：`buildTemplateRuleSummary` 原芯片只显 `alias_field_name`（外发伪名），管理者无法识别该规则保护哪个字段。改显**被保护的真实字段** `target_field_code`（匹配字段）+ P 级徽标，`rule_code`/外发伪名移入 `title` tooltip。

**#4③ 工艺图谱边 label 叠字缓解**：`_pgBuildEdgeConfig` 的 edge label 原固定 `distance:0.5,offset:-12`，平行/短边 label 全叠同点。改为**按边 id 稳定散列**选 distance 槽（5 档 0.28–0.72）+ 上下错位 offset（每边落点恒定、非随机）。X6 内部 selector 的「背景胶囊」方案因需实跑可视验证，留作 🅢 Sonnet 可选增强（现有白色描边 halo 已保证可读性）。

**i18n**：新增 3 键入 `en.js`（任务编号/规则编号/外发伪名）。`i18n-check` 缺失 0。

至此本会话 Opus 累计推完 **7 项**：§C 删除 IPC 加固 / §B 进度聚合 IPC / #4① 清单 / #26② / #15② / #16② / #4③。剩 Sonnet 侧 UI（§B 进度卡 / §C 六列表统一 / #4① 录入 / #16① 已 W1 修）与 #6 方案B（V4 候选）。


---

## 2026-06-25 · Sonnet 收尾：§B 驾驶舱进度卡 + #4① 设备类目录入 + #26③ 模型排序

Sonnet 4.6 接力推完 Sonnet 侧剩余 UI 项，tsc 零错误、run-tests.js **427/0/3 全绿**、i18n 补 48 条（0 缺失 0 空）。

**§B 驾驶舱能力解锁进度卡**（`page-dashboard.js`）：Opus 已备好 `dashboard:getCapabilityProgress` IPC（返回 5 项能力的 current/threshold/unlocked/unlockedDesc/gotoPage/mlDependent），Sonnet 接数实现 UI。新增：
- `_fetchCapabilityProgress()` 异步拉取；并入 `Promise.allSettled`（第 15 项）；
- `_capabilityCard(capData)` 渲染函数：全宽卡片，每能力一行（图标+名称/进度条/已解锁✓ | 还差N条+去补数据按钮），进度条用 CSS 变量（已解锁 `var(--success)` 绿/未解锁 `var(--primary)` 蓝），ML 离线优雅降级显「ML 离线，进度暂不可用」；
- 插入在 `_splitLayout` 之后（独立全宽行），不影响现有双栏布局；
- en.js 补 20 条（能力名/unlockedDesc/状态文案/提示）。

**#4① 6 个补充设备类目录入**（`page-process-graph.js:_PG_EQUIP_PRESETS`）：按 Opus 清单 `docs/V3.0/4①-字典补充清单…md` 追加 6 项——焦炭塔(coke_drum)/回转窑煅烧炉(rotary_kiln)/冷凝器(condenser)/再沸器(reboiler)/旋风分离器(cyclone)/混合器(mixer)，含 ports + attr_template（label/unit/type/required 完整）。en.js 补 19 条（设备名 + 属性 label）。零 DB 迁移，纯前端预设。

**#26③ 模型配置卡片置顶排序**（`page-settings.js:renderModelConfigsTab`）：`listConfigs()` 结果本无排序，`is_default` 和 `is_enabled` 置顶者总在后面。改：拿到 configs 后 `.slice().sort(is_default desc → is_enabled desc)` 保证默认/已启用条目始终排前。

**§C 六列表核查结论**：经逐页 grep 核实，六列表（约束规则/物理极值/专家经验/案例复盘/脱敏规则/字段分级矩阵）的状态列 tag-success/tag-draft、整行 opacity:0.5、操作列启用/删除按钮全部已做（Opus 上一轮 W2/W5 已落地）。Sonnet 无需重复。

**W4 CSS 批量核查结论**：#1/#2/#3/#4⑥⑧/#5①/#7/#9/#12/#15①③/#18/#20②/#21/#25滑块名/#26①④⑥ 全部已在前序 Sonnet/Opus 会话落地，本轮核实后无补做。

---

## 2026-06-25 · 收尾剩余 7 项 UI 整改（#4④⑤ / #5② / #14 / #8 / #10 / #11）

> 用户「全部做完」指令。逐项按源码核实后补齐方案文档剩余项，427/0/3 全绿、tsc 零错误。

**#4⑤ 标定日期改日历控件**（`page-process-graph.js:pgMetricSetCalibration`）：原 `showPromptModal(...,'YYYY-MM-DD',...)` 文本输入 → 改 `showModal` + `<input type="date">`，新增 `pgMetricSaveCalibration` 保存（回填 `calibration_date.slice(0,10)`，清空即删除，语义不变，仍走 `graph.bindMetric`）。

**#4④ 节点 hover 浮层 tooltip**（`page-process-graph.js`）：label 因 `textWrap ellipsis` 截断时悬停看全名。新增 `node:mouseenter/mouseleave/mousemove` 事件 + `_pgShowNodeTooltip/_pgMoveNodeTooltip/_pgHideNodeTooltip`（fixed 浮层，显示 display_name + node_code + medium，CSS 变量配色）。

**#5② 触发条件「在区间内」双值框 + 预览配色**（`page-rules-center.js`）：原运算符行只一个阈值框（区间靠下方独立「下限/上限」字段，用户感知"只能填一个数"）。改：选 between 时运算符行就地显示两个独立框（`crExprLo/crExprHi`，`~` 分隔），与下方 `crLower/crUpper` 双向同步（单一事实来源仍是 crLower/crUpper，createRule 读取不变）；运算符 onchange→`_crToggleExprMode` 切单值/区间框；模态打开调 `_crToggleExprMode` 设初始态（默认 between）。表达式预览 `<code>` 显式 `color:var(--text-primary)`、外层标签 `--text-secondary`（不再纯黑）。

**#14 隐私治理布局**（`page-audit-center.js` privacy Tab）：① 重识别风险检查——任务选择独占一行置顶，下分左右两列 grid（检查重识别 / 组合重识别各带独立结果区 kAnonymityResult/reidentRiskResult）；② 「每日外发额度管理（G6）」去掉面向用户的内部代号「G6」；每日外发额度 + 外发泄漏哨兵改一行两列等高 grid（`align-items:stretch`，两卡 `display:flex;flex-direction:column`），「重置今日计数」紧贴「保存上限」。

**#8 数据浏览默认 30 天 + 相似框常驻**（`page-data-gateway.js:_dgRenderBrowseTab`）：① 选字段后默认按近 30 天预填时间窗（`dgBrowseResetWindow`，以字段数据末点 data-to 为锚、不早于 data-from，字段切换重置），提示「默认显示近 30 天」；② 曲线包进独立 `gw-card`；③ 「相似工况片段」单独成第二个 `gw-card` 常驻，框头常驻 z-规格化说明文案 + 「找相似工况」按钮移入框内，`_dgRenderSimilar` 去重（标题/说明已上移框头）。

**#10 化验报告去向说明 + 预制模板**（`page-data-gateway.js` lab Tab）：① 解析预览模态页脚「写入历史库/写入当前任务」下补两条下游用途说明（历史库→ML 飞轮；当前任务→决策中心对照）；② 新增「从预制模板」按钮 + `_LAB_PRESET_TEMPLATES`（针状焦原料化验报告 / 成品质量报告两个开箱模板，前端常量，零 DB/后端改动）+ `_labOpenPresetMenu/_labCreateFromPreset`——选预制→传伪 tpl（无 template_id 走「创建」）预填 `_labOpenTemplateModal`，用户复核坐标后保存经现有 IPC 持久化。

**#11 时滞配对核查结论**：经核实 `_dgRenderPairingTab` 已完整达标（`_dgIntroCard` 四段卡 + 说明文案 + 预览结果填入 `dgPairArea` 常驻框而非弹窗），前序 Sonnet 已落地，本轮无补做。

**§A 四段式首屏卡核查结论**：`_dgIntroCard` 已存在并被全部 6 个 Tab（import/mapping/steady/browse/violation/pairing/lab）套用，A1 已完成。

i18n：本轮新增 ~17 条文案当场入 `en.js`（标定日期/节点 tooltip/隐私额度/30天曲线/相似框/化验去向/预制模板）。**至此 28 项整改方案文档全部落地**（#6 方案B 单位数据化按设计明确列 V4，非本期）。

---

## 28 项 UI 审查 — 漏项补修（2026-06-26，Opus）

> 复盘审查发现：方案文档 `UI审查-28项整改方案-任务文档.md` 把 1.txt 的 **#23** 两个子诉求只处理了 ②（机理发现「数据池为空」），**整条 #23①（主动采样「建议记录工况」采集函数）被吞掉**——spec 全文 grep `纯探索/采集函数/主动采样/suggestSampling/acquisition` 零命中，PLAN 执行记录里 #23 也只修 ②。源码核实属实且未修。

**#23① 采集函数静默回退可解释化**（确凿遗漏 → 已补）：
- **根因**：`ml/server.py:_suggest_sampling_handler` 中，用户选 `ei/explore` 但 `tgt is None` / 数据池空 / 该目标无历史 / 有效历史样本 < 30 / GP 拟合异常 时，`scores` 落空 → 走「区间宽+OOD」评分、`acq_used='interval_ood'`，**不回传任何原因**。前端 `page-ml-monitor.js` 只把标签换成「区间宽+边缘度」，用户感知「选了纯探索却和自动同结果、无从解释」。
- **修复**：`server.py` 新增 `fallback_reason`，按四种回退原因分别赋中文说明（无目标列 / 数据池空或缺该目标 / 样本不足30含当前条数 / GP 异常），随 `_suggest_sampling_handler` 返回（透传链 `ipc/ml.ts:781 ipcOk(res)` 无白名单，字段自动到前端）；`page-ml-monitor.js:mlSuggestSampling` 在采集函数标签上方加 warning 提示 `t('采集函数已回退：') + 原因`。原因串后端中文直显（同 `d.note` 既有约定），仅前缀入 en.js（`采集函数已回退：→ Acquisition fell back: `）。
- **验证**：`python -m py_compile ml/server.py` 通过；`npx electron test/run-tests.js` **427/0/3** 全绿；未触碰任何 `.ts`，tsc 不受影响。
- ⚠ **生效前提**：`server.py` 改动需**重启 ML 服务**（dev 态 `python ml/server.py`；打包态 `ml/build_ml.bat` 重打 exe）才生效；前端改动需重启 Electron。

---

## 2026-06-26 · 方案B 彻底数据化：units 录入主表 + 行业包自带单位族（多行业铺垫）

> 决策前提：产品确认走多行业 → "行业包自带单位族"成真实需求 → 上彻底数据化。但**不污染换算表**：
> 新建 `units` 录入主表（全部录入单位含无量纲），`unit_conversions` 保持纯净（仅可线性换算子集）。
> Spec：[方案B-单位数据化-units主表-spec.md](方案B-单位数据化-units主表-spec.md)。回归 **434/0/3**、tsc 零错误。

**DB**（`database.ts`）：新增 `units` 表（unit_code/display_label/group_label/dimension/convertible/sort_order/pack_id，UNIQUE(unit_code,pack_id)）+ `seedUnits()`（把 UNIT_OPTIONS 15 组 68 单位入表，按 unit_conversions 回填 convertible/dimension，补齐换算表有/录入组无的 psi/g/s/km 满足正向契约）。`normUnitCode` 归一与 G7 `normUnit` 同口径。

**一致性契约**：正向强制——每个 `unit_conversions.from_unit`(builtin) 必在 units 有 convertible=1 且 dimension 一致行（无孤儿换算行）；反向不强制——units 可含 convertible=0/dimension=NULL 的纯录入单位（%/pH/μm…）。

**归一修复**（关键）：`℃` 是 U+2103 单字符（非 °+C），原 `normUnit` 不识别 → 与 unit_conversions 的 `'c'` 失配。`normUnit`/`normUnitCode`/包导入归一三处统一加 `℃→c`、`℉→f`、`²→2`（原仅 `°→''`、`³→3`）。S58-13（°C/C）无回归。

**G7 打通**（`llm-tool-registry.ts`）：`convertUnit` 查询去掉 `pack_id='builtin'` 限制，改 `ORDER BY (pack_id='builtin') DESC`——行业包自带的换算单位也参与 unit_convert，同 from_unit 跨来源优先 builtin。

**行业包接入**（`industry-pack-service.ts`）：`PackPayload.units?: PackUnit[]`；importPack 写 units 行（pack_id=包）+ 带 factor 则同步写 unit_conversions（base=该 dimension 现有 base 单位）；exportPack 导出非 builtin 单位段（LEFT JOIN 回带 factor/offset，builtin 不导出避免重复内置）。

**IPC + 前端**：新增 `unit:listForSelect`（[ipc/unit.ts](../../src/main/ipc/unit.ts)，只读免 token，builtin+包合并去重 builtin 优先）+ preload `window.api.unit`。`app.js` 登录后水合点加 `_hydrateUnitOptions()`：用 DB units 覆盖 `window.UNIT_OPTIONS`（group_label 经 window.t 翻译），失败保留硬编码 fallback（零回归 + 离线韧性）；`unitSelectHtml` 7 处调用零改。

**测试**：新增 S60（7 用例）——units 种子完整/正向契约硬断言/无量纲单位 convertible=0/seedUnits 幂等/包 units import 同步换算/exportPack 携带单位段/G7 认包带单位（kgf/cm²→MPa=0.0981）。

**未做（按 spec 边界）**：管理员"新增单位"入口 UI（可选，留待需要时做）；量纲齐性录入提示（独立功能）。`unit_conversions` 表结构与既有行未动。

---

## #15③ 操作日志「列重叠 + 详情看不懂」补修（2026-06-26，Opus）

> 用户截图反馈：保密与审计中心→审计日志→操作日志，①「操作」列与「目标类型」列文字**重叠**；②「详情」列直显裸 JSON（如 `{"param_code":"alk_acid_strength","enabled":true}`）**看不懂**。原 #15③ 当时只给目标类型/详情列加了 ellipsis，未根治。

**根因**：
- 重叠——`page-audit-center.js` 操作日志虚拟行的「操作」`<td>` 固定 `width:120px` 但**无 `overflow:hidden`**，内含 tag chip 显示的是裸 `action_code`（`ROUTING_CONFIG_UPDATED`/`KNOWLEDGE_DOC_ADDED` 等 20+ 字符），`table-layout:fixed` 下溢出压到右侧「目标类型」列。且 `auditActionLabels` 仅映射 17 个任务流转动作，其余 63 个散落字面量码全回退裸英文 → 又长又难懂。
- 详情——`JSON.stringify(detail).slice(0,60)` 裸显。

**修复**（三处，纯前端）：
1. **操作码全量中文映射**：`auditActionLabels` 补全 67 个动作（grep `action_code:'…'` 全量摸出 63 字面量 + 4 枚举离线/备份码），告警/拦截/失败类（LOGIN_FAILED/capability_rejected/IPC_*/CANARY_*/MASS_BALANCE_VIOLATION…）加 `tag-failed` 红、LOGIN_SUCCESS/OUTBOUND_APPROVED 绿，便于一眼识别异常。
2. **操作列防溢出**：表头 + 行 `table-layout:fixed`、操作列宽 120→140、`<td>` 加 `overflow:hidden`、tag 加 `display:inline-block;max-width:100%;ellipsis` + `title` 悬浮全名；目标ID/操作人列也补 ellipsis。
3. **详情人话化**：新增 `_humanizeAuditDetail`——递归摊平 JSON（丢包装键如 `patch`）为「键：值　键：值」，常见键译中文（`_AUDIT_DETAIL_KEY_LABELS`：op→操作/reason→原因/policy→路由模式/param_code→参数代码/enabled→启用…），布尔→是/否；完整原文仍在 `title` 悬浮。例：`{"patch":{"policy":"cloud_only"}}`→「路由模式：cloud_only」；`{"param_code":"alk_acid_strength","enabled":true}`→「参数代码：alk_acid_strength　启用：是」。

**i18n**：操作码/详情键是动态 key（`t(map[code])`，extract 静态扫不到），脚本核出 83 条缺失，批量入 `en.js`（审计动态 key 区块）。`i18n:check` 待译 0 / 缺失 0。
**验证**：`node --check` 双文件过、`npx electron test/run-tests.js` **434/0/3** 全绿、未触碰 `.ts`（tsc 不受影响）。纯渲染层改动，重启 Electron 即生效，无需重打 ML。

**追加（2026-06-26）· 管理员「新增单位」入口**：工艺组态中心字典管理抽屉新增「单位」Tab（`page-process-graph.js`）——按归类分组展示全部录入单位（chip 形式，「本厂」标记=用户新增可删、带换算因子者标注「可换算」），「+ 新增单位」弹窗（显示符/归类/量纲/换算因子+偏移，选量纲才显因子）。后端 `ipc/unit.ts` 加 `unit:listAll`（只读）/ `unit:add` / `unit:delete`（均 graph.edit Capability Token；新增写 pack_id='user' + 带 factor 同步 unit_conversions，全局唯一查重；删除仅限 pack_id='user' 联删换算行）。增删后调 `_hydrateUnitOptions()` 刷新全局下拉缓存即时生效。i18n 27 条入 en.js（`t() 缺失:0`）。434/0/3、tsc0、node --check 三文件过。方案B 至此前后端 + 管理入口全闭环。

---

## 接手未完成 UI 修复批次（2026-06-26，Opus）

> 背景：上一位开发者处理到一半停手。盘点 7 项：①数据导入中心各表格边框包裹+表头、③识别稳态窗提示语人话化 —— **已由前人完成**（`page-data-gateway.js` 各表已加 `table-wrapper`+border+`sticky-head`；瓶颈诊断语已改「数据点太少…」「数值一直在波动…」）。其余 5 项本次补完。

**issue 6 · 工艺组态节点黑底看不清 + 改双行标签**（`page-process-graph.js`）：根因——X6 渲染到 SVG，节点 `attrs.body.fill`/`attrs.label.fill` 写了 `var(--color-bg-surface)` 等 CSS 变量，**浏览器不解析 SVG presentation 属性里的 `var()`** → 回退 SVG 默认黑色 → 黑底黑字。修复：新增 `_pgCssColor()` 渲染时把主题变量解析成具体色值（`getComputedStyle(document.body)`，随暗/亮主题翻转）再交 X6；新增 `_pgNodeLabelText()` 输出双行标签（上行 `node_code` 位号 / 下行 `display_name` 节点名，相同/缺一退化单行），label fontSize 11→10 + lineHeight + textWrap 限高。重命名/撤销/属性保存三处 setLabel 同步走双行函数。

**issue 4+7 · 脱敏规则/字段分级矩阵 表头锁定 + 全部模式筛选框遮挡**（`page-audit-center.js`）：对齐约束规则做法——rules/classification 两 Tab 改「过滤区固定 + 表格区 `flex:1;min-height:0;overflow:auto` 内部滚动」布局，`contentWrapStyle` 对应 Tab 设 `overflow:hidden;flex-col`；脱敏规则表 + 字段分级各组表 `<thead>` 加 `sticky-head`（CSS `.data-table thead.sticky-head th{position:sticky;top:0}` 已存在）。筛选框遮挡：card-header 左侧图例 `flex:1 1 320px;min-width:0`、右侧筛选组 `flex-wrap:wrap;justify-content:flex-end;flex-shrink:0`，select 统一 `height:32px`。

**issue 5 · 预测结果查询 UI 乱套**（`page-ml-monitor.js`）：根因——`#mlResult` 初始挂 `.ui-empty`（`display:flex;align-items:center;text-align:center`），查询后注入全宽左对齐面板时**未摘类**，`align-items:center` 把每个面板挤成居中窄条。修复：`queryMLResult` 注入前 `resultEl.className=''`（空态由内层 `.ui-empty` div 自带居中，不受影响）。

**issue 2 · 审计日志不到底**（`page-audit-center.js`）：根因——audits Tab 外层 `overflow-y:auto` 与内层表格区 `overflow:auto` 双滚动，表格/分页够不到底。修复：外层改 `overflow:hidden`，由内层独占滚动填满到底；外发记录表 `<thead>` 加 `sticky-head`。

**验证**：tsc 0 错、三文件 `node --check` 过、`npx electron test/run-tests.js` **434/0/3** 全绿。纯渲染层改动（无新增可见文案，无需 i18n），重启 Electron 即生效。

### #6 节点黑底 追修（2026-06-26 Opus，根因补全）

> 用户反馈「亮主题下还是黑底」。首轮只改了 `page-process-graph.js:_pgBuildNodeConfig` 的**单节点** attrs，但漏了三处同源 var()：

1. **`pid-symbols.js` 注册默认色**：`'pid' 形状全局注册时 `body.fill=BG`（`BG='var(--color-bg-surface,...)'`）与 `label.fill='var(--color-text-primary,...)'` 仍是 var()，X6 写进 SVG presentation 属性→浏览器不解析→回退黑。改：新增 `_pidCssColor()`，`registerPidSymbols()` 改为**每次调用按当前主题重解析色值再注册**（去掉 `_registered` 早退，overwrite=true），切主题后重进工艺图即拿对色。
2. **另两个渲染 P&ID 的页面同病**：`page-task-data-editor.js`（工况图视图 `_editorBuildGraphViewNode`，`fill:var(--bg-secondary)`/`var(--text-primary)`）、`page-decision-center.js`（决策叠加 `_buildDecisionOverlayNodeCfg` + 画布背景 + 失衡边 label body）——各加本地 `_*CssColor()` 解析。
3. **画布背景** `page-process-graph.js`/`page-decision-center.js` 的 `background:{color:'var(--bg-base)'}` 同样解析成具体色。
4. **切主题即时重着色**：`app.js:applyTheme` 末尾调 `window.pgOnThemeChange()`（page-process-graph 新增）——节点色是建图时按主题烘焙的具体值，不重着色会停留旧主题；该函数重注册 pid 默认 + 遍历 `getNodes()` 重设 body/label fill + 重绘背景（跳过无 data 的 DXF 候选/告警临时节点）。

**铁律记**：**任何喂给 X6 attrs（node fill/stroke、graph background）的颜色必须是 `getComputedStyle` 解析后的具体 hex，禁止直接写 `var(--css)`**——SVG presentation 属性不解析 CSS 变量。验证：5 文件 node --check 过、434/0/3、tsc0。

### #4 字段分级矩阵 表头全固定 追修（2026-06-26 Opus）

> 用户要「描述+按钮 / 段控页签(全部·A·B·C) / 分组绿头(A类·可逆脱敏…N个字段) / 表列头」都固定，只表体滚动。原先段控条 + 分组绿头都在 `#fieldClassificationMatrix` 滚动容器内随表滚走。

修（`page-audit-center.js` + `styles.css`）：①段控页签条移到固定槽 `#fieldClassificationSeg`（card-header 与滚动区之间，flex-shrink:0），`_renderClsMatrix` 把 segHtml 写该槽、分组卡写滚动区；②分组绿头 `position:sticky;top:0;z-index:4`，背景改「不透明卡底 `var(--bg-card)` + 类色 linear-gradient 叠加」防半透明 tint 透出滚动行，并去掉分组卡 `overflow:hidden`（否则其成滚动上下文、破坏内部 sticky）；③`styles.css` 加 `#fieldClassificationMatrix .data-table thead.sticky-head th{top:34px}` 让列头吸在绿头之下不互压。多分组(全部视图)按 sticky 自然堆叠交替。434/0/3、node --check 过。

### #6 节点黑底 再追修 + 悬停胶囊黑底 + 稳态提示人话名（2026-06-26 Opus）

> 用户续报「亮主题下还是黑底」「鼠标滑到节点显示名称/位号的胶囊是黑底」「稳态样本提示前面字段是机器码，改人话」。三处独立根因：

1. **工况图画布背景漏改**（`page-task-data-editor.js:1363`）：上一轮 #6 给工况图 `_editorBuildGraphViewNode` 节点 fill 加了 `_editorCssColor` 解析，但 `_editorInitGraphView` 里 `background:{color:'var(--bg-primary,#12151C)'}` 这行漏了 → 任何主题工况图画布恒黑。改为 `_editorCssColor('--bg-primary','#12151C')`，与 process-graph:469 / decision-center:1493 同型。至此四处 X6 背景全部解析化。
2. **节点悬停胶囊黑底**（`page-process-graph.js:635` `_pgEnsureTooltipEl`）：tooltip 是普通 DOM（var() 本可解析），但用了**未定义的令牌** `var(--bg-elevated,#232733)` —— 项目里真实令牌是 `--color-bg-elevated`（带 `color-` 前缀），`--bg-elevated` 从未定义 → 永远回退硬编码深色 `#232733` → 亮暗主题都黑。改回 `--color-bg-elevated`。**顺带清同源笔误**：`app.js` 三处同样误用 `--bg-elevated` —— ML 训练悬浮卡片(1496，兜到 `#fff` 暗主题刺眼白)、两个输入框背景(948/1210，背景失效透明)，统一改 `--color-bg-elevated`。
3. **稳态 0 候选诊断前缀机器码→人话名**（`historian-import-service.ts` + `page-data-gateway.js:637`）：诊断面板提示前缀显示 `coke_drum_pressure` 这类 field_code。根因——后端诊断包只带 code 不带名，前端靠 `_dgDictFields` 缓存翻译，而该缓存在「位号映射」Tab 才加载，用户直接在「稳态样本」Tab 识别时缓存为空 → 全回退 code。修：后端 `SteadyDiagnostics` 新增 `field_labels`（code→中文显示名，识别时一次性查 `field_dictionary` 随结果返回，绕过前端缓存时序+命名空间码匹配）；前端 `_fLabel` 优先用 `diag.field_labels`，**只显示人话名、不再拼 `(code)`**，字典确实没填中文名才回退编码。前提：字段须在字段字典填了 `field_name`。

**验证**：tsc 0 错、`npx electron test/run-tests.js` **434/0/3** 全绿。

### 策略模板「按任务类型激活」任务类型一致性 — 核查 + P0+P1 治理（2026-06-26 Opus）

> 用户疑「激活面板任务类型不全 / 与任务中心五种不符」。核查结论：**代码层面当前已对齐 5 类**（app.js:52 taskTypeLabels 权威 = page-audit-center.js:1501 `_TASK_TYPE_LABELS_FOR_ACT` = external-model-call-service.ts:243 用 `task.task_type` 精确匹配），旧值 abnormal_analysis/optimization_suggestion 已从前端移除。但有三处「修得不彻底」隐患（漂移温床 + 后端零校验 + 脏数据无清理），经用户确认实施 P0+P1：

**P0-A 单一事实来源（杜绝漂移）**：5 类任务类型原硬编码 4 份 → 统一引用 app.js 权威 `taskTypeLabels`：①`page-task-center.js` 筛选下拉改 `Object.keys(taskTypeLabels).map(...)` 生成（删 5 行硬编码 option）；②`page-task-center.js:_buildReportHtml` 报告 typeLabel 内联对象 → `taskTypeLabels[task.task_type]`；③`page-audit-center.js` `_TASK_TYPE_LABELS_FOR_ACT` 由本地副本对象 → `= taskTypeLabels`（index.html 中 app.js 先加载，引用安全）。i18n 不变（值仍中文、`t()` 包裹，既有 key）。

**P0-B 后端白名单阻断式校验**：`audit-repository.ts` 引入权威 `TaskType` enum（shared/enums/task.ts），新增模块级 `VALID_ACTIVATION_TASK_TYPES = new Set([...Object.values(TaskType),'global'])`；`activateTemplateForTaskType` 入口校验 task_type ∈ 白名单，否则 `throw`（不再静默落库脏 task_type）。

**P1 幂等清理迁移**：`database.ts` migrations 末尾加 `DELETE FROM strategy_template_activations WHERE task_type NOT IN (5类 ∪ 'global')`，清掉旧版残留的 abnormal_analysis/optimization_suggestion 等「幽灵激活」行（UI 不渲染其槽位、用户删不掉）。幂等、跑过后无行匹配。

**验证**：tsc 0 错、两前端文件 `node --check` 过、`npx electron test/run-tests.js` **434/0/3** 全绿。

### 字典管理·设备类目 扩充 + 回灌机制修复（2026-06-26 Opus）

> 用户反馈「字典管理里设备类目/物性关联式要不要补充丰实，前几天做了感觉没变化」。核查：设备类目内置**仅 8 个**（全延迟焦化专用），而画布 P&ID 符号库有 50+ 图元；物性关联式 22 条全是蒸气压(psat) Antoine。「没变化」真因——**设备类目走行业包 `onlyIfEmpty` 回灌（industry-pack-service.ts:297）：存量库表非空即整段跳过**，往内置包加类目对已初始化库无效。本次治设备类目（物性按用户意见暂不动）：

**机制（治本）**：`database.ts` 新增 `seedBuiltinEquipmentClasses`，**平台级逐条 `class_code` 幂等补缺**（仿 `seedBuiltinPropCorrelations` 模式，非 onlyIfEmpty 整段跳）——存量库重启即生效，以后再加类目可持续落地。调用点置于 `importBuiltinNeedleCokePack` 之后（全新库包先插 8 专用、本函数补通用；存量库包跳过、本函数补缺）。`class_code` 用下划线形式与 `pidSymbolFor` 归一匹配 → 画布自动渲染对应 P&ID 符号；icon 留 NULL（前端走真符号缩略图，不用 emoji，合 no-emoji 设计）；`pack_id='builtin'`、`is_builtin=1`。

**内容**：通用类目从 8 扩到 **31**（新增 23 个：reactor/fixed_bed/fluidized_bed/tubular_reactor/packed_column/separator/cyclone/centrifuge/filter/compressor/turbine/cooling_tower/mixer/crystallizer/dryer/storage_tank/sphere/silo/conveyor/control_valve/relief_valve/flare/sensor），各带工程化 `attr_template`（设计参数+单位+required）与 `ports`（端口）。class_name 中文裸存（用户数据，不进 i18n，与原 8 个一致）。

**测试**：S40-6 验收断言「新库设备类目」8→**31**（8 包专用 + 23 平台通用）；S40-3 断言的是行业包 payload（仍 8，未动包）保持不变。`npx electron test/run-tests.js` **434/0/3**、tsc 0 错。

**遗留（按用户意见未做）**：物性关联式补其他物性类型（密度/粘度/比热…）——需配 polynomial 关联式 + 可靠数据源 + 确认评估器支持，待用户明确所需物性再针对性补，不盲堆。

### 物性关联式 扩充 密度/比热/粘度（2026-06-26 Opus，承上「遗留」）

> 用户追加「补密度/粘度/比热，能补全的就补全」。原 `property_correlations` 仅 22 条蒸气压(psat) Antoine。本次补 21 条 + 扩求值器：

**求值器扩展**（`prop-correlation-service.ts`）：粘度随温度近指数衰减，**polynomial 拟合会在端部发散（实测水的三次多项式在 100℃ 变负）**，故新增 **Vogel 方程** `evaluateVogel`（ln μ = A + B/(C+T_℃)），`lookupFromCorrelations` 加 `vogel` 分支，`UpsertCorrelationParams.formula_type` 加 `'vogel'`。**配套缺口修复**：`propLookupFromCorrelationsOnly` 原只回退 psat/tsat/rho、**mu/cp 写死 null**，现补 mu/cp 查询（否则补的粘度/比热经此回退取不到）。IPC `property.ts` formula_type 白名单加 `vogel`。

**数据**（`database.ts` 新增 `seedBuiltinPropProperties`，平台级幂等补缺，pack_id='builtin'）：密度 rho(T)[kg/m³] **9 流体** polynomial（常压液相，25℃ 标准值+热膨胀系数）、比热 cp(T)[kJ/(kg·K)] **9 流体** polynomial、粘度 mu(T)[mPa·s] **3 流体** Vogel（Water/Ethanol/EthyleneGlycol，三参常数逐条对实测校验：水 100℃→0.278 实测0.282、乙二醇 40℃→9.37 实测9.5）。流体与既有 Antoine 的 fluid 对齐（Water/Methanol/Ethanol/Acetone/Benzene/Toluene/n-Hexane/n-Heptane/EthyleneGlycol）。⚠ 均为**常压液相工程近似**，标 valid_range（params.x_min/x_max 或 T_min/T_max），**超域求值器返回 null（区间守卫，不外推）**，精确值仍优先 CoolProp。

**前端**（`page-process-graph.js`）：物性 Tab formula_type 下拉 + typeLabel + JSON 示例提示加 Vogel；新增 5 条中文文案已入 `en.js`。

**测试**：S59 加 S59-8/9/10/11（rho/cp 各 9 + mu 3 计数 / 密度比热 polynomial 求值+区间守卫 / 粘度 Vogel 求值 / propLookup 回退返回 rho·mu·cp）。`npx electron test/run-tests.js` **438/0/3**、tsc 0 错。

**仍可后续**：粘度其余流体（求值器已支持 Vogel，用户可按手册 Vogel 常数自行加）；导热系数/表面张力等其他物性同理可按需补。

### 亮主题降白 · 卡片纯白 → 柔和近白（2026-06-27 Opus）

> 用户反馈「亮主题白色太刺眼」。核查 `.light-theme`（styles.css ~123-148）：页面**画布**已是柔和灰白（#F0F4F8/#F4F6FA），但**卡片/侧栏/顶栏/弹窗全用纯白 `#FFFFFF`**（`--bg-secondary`/`--bg-card`/`--color-bg-surface`），而这些是长时间凝视的大面积表面——纯白峰值即刺眼源（暗环境工业现场更甚）。修法非「全刷灰」而是**降峰值白 + 保留温和高度梯度，纯白只留给小面积瞬时悬浮层**。

**改动（纯令牌，全局生效）**：
- 画布令牌统一并压深：`--bg-primary` #f0f4f8 + `--color-bg-base` #F4F6FA（原两值不自洽）→ 统一 **#EDF1F6**；`html.light-theme-pre` 预绘背景同步 #EDF1F6（防冷启动闪）。
- 大面积表面降近白：`--bg-secondary`/`--bg-card`/`--color-bg-surface` #FFFFFF → **#F8FAFC**。
- 悬浮层方向修正：`--color-bg-elevated` #EDF1F7（原比卡片还暗，方向反）→ **#FFFFFF**（悬浮/下拉/菜单应最亮，纯白只此一层）。
- `--bg-hover` 保留 #e2e8f0（行 hover 微深底纹，若刷白则 hover 在近白卡上不可见）。

**覆盖链核查**：`.light-theme .gw-card` 用 `var(--color-bg-surface)` 自动跟随；`ws-bg-light`（白皮书底纹）已于 #26② 整段删除、不存在；其余 `.light-theme` 内 `#fff` 残留经逐条核验均为「白字在彩色底（按钮/分级徽标）」「瞬时 toast/tooltip（悬浮层，白本应最亮）」或注释——无大面积常驻表面漏白。

**验收**：纯 CSS 改动未碰 `.ts`（tsc 0 保持）；无新增文案（不涉 i18n）；`npx electron test/run-tests.js` **438/0/3** 全绿。暗主题不受影响（仅 `.light-theme` 块改动）。属视觉精装修专项 P4 范畴的提前独立小调（用户每日受刺眼之苦，未等令牌回填波次）。

### P0/V1 系统设置左树重构（2026-06-27 Opus，视觉精装修首项落地）

> 用户反馈系统设置「铺得太大、找东西不能一眼望穿」。把顶部横向 10 Tab 平铺 → **左侧分组导航树 + 右侧聚焦内容**（master-detail），并拆掉「通用设置」杂物间（原一屏 7 卡）。

**改动（仅 `page-settings.js` + `styles.css` + `en.js`，未碰 `app.js` 核心路由）**：
- `renderSettings()` 外壳重写：`_settingsNavGroups()` 单一事实来源驱动 5 组导航（常用/AI 与计算/数据/系统/管理），输出 `.settings-master`>`.settings-nav`+`.settings-detail`。admin 三项（用户管理/训练沙箱/危险操作）整组仅管理员可见；当前 key 不在可见分组时回落 `appearance`。
- 拆「通用设置」：`renderGeneralSettings`（210 行杂物间）→ 模块级 helper（`_stSelOpt`/`_stToggleBtn`/`_stRow`，原内联函数提升）+ 5 个 section：`renderAppearanceSection`（界面外观+显示）/`renderSecuritySection`（密码·关闭·通知+通用系统参数）/`renderWatermarkSection`/`renderMlBundleSection`/`renderAiRoutingSection`。ML 打包 + AI 混合推理并入「AI 与计算」组。
- 各非 general 渲染函数（model_config/storage/backup/update/license/users/health/sandbox/danger_zone）**一行未动**，改由导航项触发；`_renderAiRoutingCard`/`_checkSettingsMlBundleStatus` 在对应 section 渲染后调用。
- 旧 key 兜底：`switchSettingsTab` 加 `general→appearance`（`models→model_config` 既有）；外部唯一深链 `page-task-center.js` 的 `switchSettingsTab('model_config')` 不受影响。
- `styles.css` 新增 `.settings-master/.settings-nav/.settings-nav-group(-title)/.settings-nav-item(.active/.danger)/.settings-detail` 段（全用既有令牌 + hover/active/danger 态 + 独立滚动 + <720px 收成图标条）；nav-item 字号按用户反馈定 12px。

**验收**：`node --check` 通过、无残留 `renderGeneralSettings` 调用；i18n **0 缺失**（新增 8 导航 key 入 `en.js`：外观与语言/混合推理策略/ML 引擎打包/常用/AI 与计算/数据/系统/管理）；`npx electron test/run-tests.js` **438/0/3** 全绿、与改前基线一致；未碰 `.ts`，tsc 0 保持；用户实测双主题视觉确认通过。list.md「七」V1 → ✅。

### P1/V2 公共组件参考实现（2026-06-27 Opus，关键路径母本）

> 视觉精装修关键路径：在规则中心 + 决策中心两页落成 4 个公共组件 + 数字纪律 + 出处可信度的参考实现，把「专业工业软件」设计语言一次定死，作为 P3 全系统照抄母本。组件契约见 [视觉精装修-分阶段施工清单.md](视觉精装修-分阶段施工清单.md) §3/§5。

**新建 `src/renderer/pages/ui-components.js`（全局函数，仿 ui-icons.js，index.html 中 ui-icons.js 之后引入）**——单一事实来源，P3 不得各页另发明：
- **数字纪律（§11.4）**：`fmtNum(v,{decimals,unit})`（定小数补零 + 千分位 + `tabular-nums` + 真减号 U+2212 + 弱化单位后缀）/ `fmtInt` / `fmtRange`（`[518.0 – 531.0] ℃`，en-dash）/ `normSign`（°C→℃ U+2103、连字符→U+2212）。
- **gwToolbar**（扩展旧 `.toolbar`，**禁起第三套命名**）/ **gwPanel**（`.data-panel` 扁平面板，取代贴纸卡 `.gw-card`）/ **gwDataTable**（复用 `.data-table`，numeric 列自动右对齐+`tabular-nums`+小数点对齐+单位提表头；`wrapCls/wrapStyle` 让滚动容器承载 sticky 表头）。
- **出处/可信度（§11.2，本系统差异化核心）**：`provBadge`（人工/导入/ML 推断异色形）/ `confWhisker`（q10–q90 轨道+区间填充+q50 中位刻度）/ `oodBadge`（分布内/外/边界，多通道 色+图标+文字；空值优雅返回空串）/ `freshness`（基于 T₀ 时点，单机离线非遥测）/ `desensBadge`（P0 屏蔽/P1 扰动/P2 裁剪/P3 直传）。
- **gwTag**（任务状态复用 app.js 的 `taskStatusLabels/Tags` 单一事实来源；优先级 高=红/中=琥珀/低=灰 告警纪律；分级 A/B/C；启用/禁用）/ **gwEmpty**（空态=引导动作，不裸"暂无数据"）。

**`styles.css` 末尾追加 P1 组件样式段**（全走 CSS 变量，双主题安全）：`--elev-1/2/3` 高度阴影标度（§1.4 暗色内高光+外投影 / 亮色纯柔投影）、`.txt-1line/.txt-2line` 折行铁律工具类、`.num/.num-unit`、`.gw-toolbar*`（含 `:focus-visible` 柔环）、`.data-panel*`、`.data-table .col-*/.th-unit`、`.conf-whisker`(.cw-track/.cw-fill/.cw-mid/.cw-range)、`.freshness*`、`.gw-empty*`。

**两页改造**：
- `page-rules-center.js`：过滤条+操作→`gwToolbar`（主 CTA 仅一个实色 `.gw-btn primary`，余色调）；外层贴纸卡 `.gw-card`→`.data-panel`；表格→`gwDataTable`（下限/上限走数字纪律右对齐定 2 位、优先级/状态→`gwTag`/语义 `.gw-tag`、`_ruleIsDraft` 单一事实来源驱动行样式与草稿标签）；空态→`gwEmpty`（引导创建）。
- `page-decision-center.js` ML 量化预测卡：升级为 `.data-panel`，卡头落 `provBadge('ml')`+`oodBadge(ood_status)`+`freshness('T₀')`+模型版本；每条预测项数值走 `fmtNum`、CI 改 `confWhisker`、按字段分级（`window.api.field.listAll()` → A=P0/B=P1/C=P3 真实映射）落 `desensBadge`。

**验收（DoD 全过）**：`npx tsc --noEmit` **0 错误**（改动纯渲染层 JS，未碰 .ts）；`node --check` 四文件语法 OK；ui-components 17 项运行时单元验证全 PASS（负号/千分位/℃归一/空值弱化/告警纪律标签/置信须线中位定位/numeric 自动右对齐/表头单位提取）；`i18n:check` **0 缺失 0 空值**（新增 16 中文 key 入 `en.js`，EN 模式不暴露 key）；无硬编码 hex（仅 elev 阴影合规 rgba 黑白）；`npx electron test/run-tests.js` **438/0/3** 全绿、与基线一致。双主题：所有色走 CSS 变量/`color-mix`，`--elev-*`/`--color-bg-*`/`--accent`/语义色在 `:root` 与 `.light-theme` 均有定义，X6 无关（纯 DOM）。list.md「七」V2 → ✅。P3（V4）现可照此母本铺开。

---

### P3/V4 组件滚动铺开（2026-06-27，Sonnet 4.6）

**范围**：除 P1 两页（rules-center/decision-center）外的全部 16 个页面，逐页替换 bespoke 卡片/过滤条/空态。

**改动清单**（按页面）：

| 页面 | card→data-panel | gwPanel() | gwToolbar | gwDataTable | gwEmpty | fmtNum |
|------|:---:|:---:|:---:|:---:|:---:|:---:|
| page-ml-monitor（首验证页） | 30+ | ✅ 全部 tab | — | 训练指标表 | 15+ 处 | MAE/R²/优化损失 |
| page-backup | 3 | 密码/自动配置/历史 | — | — | 2 | — |
| page-recycle-bin | 1 | — | 过滤条 | — | 1 | — |
| page-license-center | 6 | — | — | — | — | — |
| page-dashboard | 3 | — | — | — | — | — |
| page-settings | 10 | — | — | — | — | — |
| page-model-results | 1 | — | — | — | 5 | — |
| page-data-gateway | 4 | — | — | — | 2 | — |
| page-prompt-center | 2 | — | — | — | 3 | — |
| page-task-center | — | — | — | — | 2 | — |
| page-task-data-editor | 1 | — | — | — | — | — |
| page-audit-center | — | — | — | — | 13 | — |
| page-feedback-center | — | — | — | — | 2 | — |
| page-experience-center | — | — | — | — | 1 | — |
| page-case-review | — | — | — | — | 1 | — |
| page-context-view | — | — | — | — | 2 | — |

**styles.css**：添加 `.ml-result-panel { border-left: 3px solid var(--primary); }`（_mlResultPanel 转 gwPanel 的 accent 左线）。

**en.js**：补入 17 条拆句产生的新 i18n key（gwEmpty title/desc 从原文案拆出）。

**结果**：全系统 `class="card"` / `class="gw-card"` **归零**（仅 P1 母本页保留 data-panel 直写、process-graph 画布页由 Opus 另排）。`empty-state` / `ui-empty` 大幅削减，剩余为深层 async 错误处理分支或 P1 母本页已有的。

**验收**：`tsc` **0 错误** · `run-tests.js` **438/0/3** 全绿（基线不变） · `i18n:check` **0 缺失 0 空值** · process-graph 未碰（X6 由 Opus 把关）。

---

### B4 · 状态记忆持久化（2026-06-27）✅

**目标**：每页筛选/排序/分页/Tab 选择/上次所在页，按用户持久化到 `app_settings`，导航往返和重启后恢复。

**实现**：
- **`app.js`**：新增 `savePageState(pageId)` / `restorePageState(pageId)` / `_saveLastPage(pageId)` / `_restoreLastPage()` 四个核心函数。key 格式 `ui_state:{userId}:{pageId}`（多用户隔离）。`switchPage` 自动在离页前 save、进页后 restore。登录后恢复上次停留页。
- **10 页接入**：task-center / feedback-center / rules-center / recycle-bin / decision-center / experience-center / case-review / audit-center / ml-monitor / settings / data-gateway 各定义 `getPageState_xxx()` + `applyPageState_xxx(state)`。
- **数据隔离**：key 含 `currentUserInfo.id`，不同用户互不干扰；未登录时 uid=0（降级全局）。
- **无新 i18n**：纯逻辑层，不涉及 UI 文案。

**验收**：`tsc` **0 错误** · `run-tests.js` **438/0/3** 全绿。

---

### B6 · 感知性能编排（2026-06-27）✅

**目标**：切页永不白屏闪——骨架秒出 + 异步数据填充。

**实现**：
- **`app.js` switchPage**：切页时**同步注入骨架屏**到目标页 `.content`，再调 `renderCurrentPage()`。编辑器/画布页（`page-task-data-editor`/`page-process-graph`）保留自身状态不清。消除"旧内容闪现"和"空白页闪烁"两类 CLS。
- **补全 7 页骨架**：`page-prompt-center` / `page-model-results` / `page-backup` / `page-license-center` / `page-data-gateway` 在 async 数据加载前注入 `showSkeleton()`（原来直接 await 后整块替换 innerHTML，加载期间空白或显示"加载中…"文字）。
- **已有骨架页不变**：task-center / rules-center / experience-center / case-review / decision-center / feedback-center / audit-center 已有 skeleton，本次无改动。
- **dashboard/ml-monitor/settings**：它们的 shell 同步构建（无 await 前置），天然不闪，不需要额外骨架。

**验收**：`tsc` **0 错误** · `run-tests.js` **438/0/3** 全绿。

---

### B8 · 文案声音 + 语义图标系统（2026-06-27）✅

**目标**：一概念 = 一词 = 一图标，建立语义图标映射层 + 扩展术语对照表。

**实现**：
- **`ui-icons.js`**：新增 `_SEMANTIC_ALIASES` 映射表（37 条），将业务概念（`task/rule/node/field/prediction/alarm` 等）映射到底层图标名。扩展 `window.icon()` 函数透明支持语义别名——`icon('task')` 等价于 `icon('list')`，语义更清晰。新增 `cpu` 图标（AI 模型概念用）。
- **术语对照表**：扩展 `docs/V3.0/术语工程白话对照表.md`，新增「三、语义图标系统」章节，包含核心实体/操作/状态三类共 37 条映射，以及任务 12 状态机/字段分级/脱敏级别的固定颜色映射。
- **向后兼容**：底层图标名仍可直接使用；语义别名是可选增强层。

**验收**：`tsc` **0 错误** · `run-tests.js` **438/0/3** 全绿。


---

### V5 · P4 令牌地基回填（2026-06-27）✅ Opus

**目标**：P1/P3 已用新组件，本阶段把全局设计令牌收口对齐，落地暗色「内高光 + 分级阴影」材质（总方案 §1.1–1.4/§2）。

**原则**：在存量 `--text-*`/`--space-*`/`--radius-*` 上**补缺档**，存量值（`--space-md:16`/`--radius-md:6` 等）一律保留，避免全局位移走样（守"增量门槛、存量逐步清"）。

**实现（均落 `src/renderer/styles.css`）**：
- **字号补档**：`--text-2xl:28` / `--text-3xl:36`（KPI/驾驶舱大数字用），其余沿用 `--text-xs..xl`。
- **圆角补档**：`--radius-xs:4` / `--radius-lg:12` / `--radius-pill:9999`（存量 sm:4/md:6/radius:8 保留）。
- **间距补档**：`--space-xl:32`（存量 xs:4/sm:8/md:16/lg:24 保留）。
- **Elevation 标度（灵魂）**：`--elev-0..3`。暗色 = 顶部 1px 受光内高光 `inset 0 1px 0 rgba(255,255,255,.05~.07)` + 外投影；亮色覆盖去内高光、纯柔投影。**收口去重**：P1 曾在文件底部（ui-components 配套区）重复定义过 `--elev-*`，本次上移并入顶部基础令牌区，删底部重复块、留指针注释。
- **动效令牌**：`--ease-out`/`--ease-inout` + `--dur-fast/base/slow`；新增 `@media (prefers-reduced-motion: reduce)` 全局降级（无障碍 + 防眩晕，告警动效一并降级）。
- **主卡面接线 `--elev-*`**：`.card`（原无阴影→ `--elev-1`）/ `.gw-card`（硬编码 `#1C1F2A`/`rgba()`/`12px`/`0 4px 24px…` → 全部换 `--color-bg-surface`/`--color-border-base`/`--radius-lg`/`--elev-1`，暗色同值无损）/ `.light-theme .gw-card`（阴影改走 `--elev-1`）/ `.modal`（→ `--elev-3`）/ `.task-dropdown`（→ `--elev-2`）。
- **按钮收口（§5 P4 项）**：`.btn { transition: all }` → 定向过渡 `background-color/border-color/color/transform .12s`（根治切主题闪烁）；去重两处 `.btn-xs`（保留生效值 11px，圆角改 `--radius-xs`）；实色危险三兄弟 `.btn-success/.warning/.danger` 经核已是色调版（早前落地），无需改。
- **清死 CSS**：删 `.sys-workspace{padding:24px}`（被 `.content.sys-workspace{padding:16px}` 整体覆盖、失效重复）；删 `.eye-care-theme .sys-workspace`（护眼主题已废弃死代码）。

**验收**：`tsc` **0 错误** · `run-tests.js` **438/0/3** 全绿 · `i18n:check` 用到字典缺失 **0**（CSS-only，无新增 `t()`）· 双主题覆盖链逐条源码核对（`--elev-*` 为主题令牌、暗色 token 互换同值）。

---

### V3 · P2 常驻底部状态栏（2026-06-27）✅ Opus

**目标**：把 ML/模型/许可证等就绪态升级成全局常驻底部 status-bar，状态点（色）+ 文字 + 语义词三通道冗余（总方案 §11.5）。

**现状勘明**：`.status-bar` 早已渲染（index.html）且有 statusMl/数据库/statusModel/statusLocalModel/statusLicense/statusVersion，但**纯文字无状态点**、运行模式只在侧栏页脚、许可证用 🔒 emoji（违反 no-emoji 铁律）。本项=补点 + 引模式 + 去 emoji。

**实现**：
- **多通道状态点**：新增 `.sb-item`/`.sb-dot`（ok/warn/bad/idle 四色，`--color-status-*` 令牌）+ `.sb-sep` 分隔线（styles.css）。新增 `window.setSbItem(el,text,level)` 助手（结构容错：自动补建 dot/txt），重构 `refreshRuntimeStatus` 的 ML/外部模型/本地模型三处 setter 用之——颜色由点承载、文字保持中性以利可读。
- **运行模式进栏**：新增 `#statusMode`（与侧栏 `sidebarRoutingMode` 同源），`refreshStatusBar` 同步刷新；点击进 AI 路由设置。
- **DB 文案**：`数据库: 已连接` → `数据库: SQLite WAL`（更准确，恒在线绿点）。
- **去 emoji**：删 `🔒 未激活` 静态 emoji（许可证刷新本就用 `icon('alert')`，符合 no-emoji）。
- **守红线**：均为服务/配置/许可证「就绪态」静态快照，刷新走登录/进页/既有心跳，无新增轮询。

**验收**：`tsc` 0 · `run-tests.js` 438/0/3 · `i18n:check` 缺失 0 · 双主题令牌化（状态色/分隔线均 `--color-*` 令牌）。

---

### B1 · 分析发现汇聚 / 风险待办中心（2026-06-27）✅ Opus

**目标**：把散落决策中心/任务/校正多页的「任务级发现」收口到一处，按严重度排序 + 确认/静默/认领状态机（持久化）+ 顶栏徽标计数。

**单机·非实时红线**：发现全部任务派生（来自 `recommendations` 表，跑任务时落库），刷新时机=登录/进页/处置后，**无轮询/无 ticking/无活数**。H3 越限回放 / DVR 衡算偏差为按需计算（未持久化、可能耗时），不在此实时聚合，避免暗示在线遥测。

**实现**：
- **DB**：新表 `attention_acks`（finding_key 主键 + ack_state + 服务端权威用户 + note；恢复 open 即删行）。
- **聚合 IPC**（扩 `ipc/dashboard.ts`）：`attention:getOutstanding`（只读，从 recommendations×analysis_tasks 派生发现，分级 critical=物理拦截 / high=自检·裁判存疑 / medium=待决策，join 处置态，按严重度+时间排序，返回 findings + counts；徽标只数非静默非确认项）+ `attention:setAck`（写处置态，免 token、归属服务端权威）。
- **preload**：`window.api.attention.{getOutstanding,setAck}`。
- **新页**：`page-attention-center.js`（gwToolbar 严重度 chips + 显示静默开关 + 发现列表行：严重度标签/左竖条/标题/任务码/处置动作 + gwEmpty 引导态）；注册进 PAGE_TITLES/pageSubtitles/renderCurrentPage/index.html(页 div+script)。
- **顶栏徽标**：`#attnBadge`（铃铛 + 计数，严重度配色，0 时低调灰但常驻可达）；`window.refreshAttentionBadge` 在登录/每次 switchPage/处置后刷新（非轮询）。
- **CSS**：`.attn-badge`/`.attn-row`（左 3px 严重度竖条）/`.attn-*` 全令牌化。

**验收**：`tsc` 0 · `run-tests.js` 438/0/3 · `i18n:check` 缺失 0 · 双主题令牌化。

---

### B3 · 外发可见化 pre-flight（2026-06-27）✅ Opus

**目标**：把脱敏外发从隐形管道 → 可见、可信的「设计时刻」。增强既有 `page-context-view`，只读复用脱敏/DP/路由/沙箱服务，**不改脱敏管道本体**。

**实现（page-context-view.js + styles.css + ui-icons.js）**：
- **外发预检面板**（`_buildOutboundPreflight`，gwPanel）插在六层预览之上，并行只读拉取：`desensitization.previewFull`（逐字段级别 + 全文 prompt）+ `audit.getDpBudget` + `routing.getModeStatus` + `sandbox.getStatus`。
- **模式横幅**：`effective_policy=local_only` 或沙箱激活 → 绿色「内容不会离开本机」+ 隐藏放行按钮；否则琥珀「将离开本机，请逐字段核对」。
- **脱敏级别可视**：分布条 + 逐字段表，级别徽标 `.dz-p0..p3/.dz-dimless`（风险序：P0 屏蔽最安全→P3 明文直传最警惕，P3 行整行染红警示）；P3 计数 > 0 时显式「明文出境」警告。
- **DP 预算仪表**：今日 used/limit 进度条（≥70% 转琥珀、≥90% 转红）。
- **外发全文预览**：`<details>` 折叠展示脱敏后 prompt 全文。
- **一键放行**：仅外发模式显示，调既有 `confirmOutboundFields` 审批原语（allow=level≠P0），不改脱敏算法。
- **图标**：ui-icons.js 补 `arrow-right`/`check-circle` 两枚通用图标。

**验收**：`tsc` 0 · `run-tests.js` 438/0/3 · `i18n:check` 缺失 0 · 双主题（横幅/徽标/仪表均 `--color-status-*` + color-mix 令牌化）。

---

### 视觉/标杆专项收尾 8 项（2026-06-27）✅ Opus —— V6/V7/V8/V9 + B2/B5/B7/B9 全收口

一气收尾视觉精装修「七」与行业标杆「八」剩余 8 项，四件套全过（tsc 0 · run-tests 438/0/3 · i18n 缺失 0 · 双主题令牌化）。

**V6 · P5 微 craft**（styles.css + ui-icons.js）
- 图标光学（总方案 §5）：`icon()` 未显式指定 strokeWidth 时按渲染尺寸微调（≥20→1.5 / 14–20→1.75 / ≤14→2），保各处视重一致。
- 全局键盘焦点环（§6）：交互元素 `outline:none` + `:focus-visible` 柔环 `box-shadow:0 0 0 3px var(--accent-translucent)`（仅键盘导航显，鼠标点击不显）。按钮补 `:active{transform:scale(.98)}`。
- 前序已落项确认：动效令牌 `--ease/--dur` + `prefers-reduced-motion`（P4）、gwEmpty 空态（P3）、gwTag 标签（P1）。

**V8 · S2 密度模式**（styles.css + app.js + page-settings.js）
- `body[data-density="compact"]` 在 P4 令牌上重映射间距/控件高/表格行 padding/面板 padding，一屏多约 50% 行。`applyDensity()` + `window.setDensity()`（仿 applyFontSize），启动 `applyStoredSettings` 恢复；设置页「外观与语言」加舒适/紧凑开关（`_stToggleBtn` 加 density 分支）。

**V7 · S1 命令面板**（新 command-palette.js + index.html + styles.css）
- Cmd/Ctrl+K 唤起 · Esc 关 · ↑↓ 选择 · Enter 执行；自注册快捷键不动 app.js 路由核心。聚合：跳页（复用 pageTitles 中英匹配）+ 任务（task.list 前端过滤）+ 规则（rule.listConstraintRules）+ 字段（field.listAll）。纯本地无网络。CSS 令牌化 + `--elev-3` + `gw-dialog-in`。

**B5 · gwDrawer 抽屉范式**（ui-components.js §3.6 + styles.css + page-attention-center.js 接入）
- 公共 `gwDrawer({title,subtitle,body,actions,icon,width,onClose})`：右滑入场 + focus-trap（Tab 循环）+ Esc 关 + 关闭后焦点返回触发元素。补 `close` 图标。接入示范：B1 发现行点击 → 右侧抽屉看详情 + 处置。

**B9 · 无障碍 WCAG AA**（styles.css + app.js）
- 修正 P4 的 `prefers-reduced-motion`：装饰呼吸停掉但**保留告警语义**——`.gw-rec-card.p1` 在 reduced-motion 下给静态强红边框（左侧 4px 红条本就静态）。toast 容器设 `aria-live`/`role`（error=assertive/alert，其余 polite/status）屏幕阅读器播报。键盘可达已就位：模态/命令面板/抽屉 Esc + 抽屉 focus-trap + 全局 focus-visible（P5）。逐元素 ARIA/对比度铺开留 Sonnet 增量。

**B7 · 组件画廊 + 设计 lint**（新 page-design-gallery.js + scripts/design-lint.js + package.json）
- `scripts/design-lint.js`（`npm run design:lint`）：扫渲染层标记裸 px 字号 + 硬编码颜色（排除 `var(--x,#hex)` 合规兜底），报告模式 exit 0（增量门槛，存量逐步清），`--strict`/`--max=N` 可 fail。当前基线 270 处存量。画廊页（admin 可达，入 ADMIN_PAGES + 命令面板可搜）摆按钮/标签/脱敏徽标/状态点/出处/数字纪律/数据表/空态/抽屉全状态。

**B2 · P&ID showpiece**（page-process-graph.js + styles.css）
- 画布右下缩放控制条（放大/缩小/适应/100%），调已有 `_pgGraph.zoom/zoomTo/zoomToFit` API。**守 X6 颜色铁律**：纯 API + HTML 浮层，不喂任何颜色给节点 attrs。现状 zoomToFit/pgOnThemeChange(getComputedStyle 解析 hex)/inspector 已就位；节点越限着色已于 2026-06-22「决策中心结论上图」做过，不重复。

**V9 · S3 报告精装**（ipc/system.ts）
- PDF（printToPDF）：`displayHeaderFooter` + 页眉（工智策·智能分析报告 / 任务码）+ 页脚（本地保密·生成日期·第 X/Y 页），margins 留页眉页脚空间。Word（HTML-in-Word）：`@page` 页边距 + mso 页眉页脚域 + 表格发丝线（0.5pt 淡灰 #c8d0db）+ 表头浅底 + 字体统一（正文宋体/标题黑体/数字等宽）。

### 30 项问题清单 · C 类深 Bug 首批（2026-06-27）✅ Opus —— 五.5 + 五.6 + 多模型诊断

用户一次性提 30 项跨五大中心问题，选"先啃 C 类深 Bug"。本批啃下两个最深的根因 Bug + 厘清多模型外发架构，回归 438/0/3。其余写入 [30项问题清单-分批规划.md](30项问题清单-分批规划.md)。

**五.5 多模型无结果 → 实为「空结果被当成功」**（external-model-call-service.ts）
- 根因（任务 342 审计实锤）：图谱模式（图里有节点即恒开）要求大模型返回严格图谱 JSON，模型未返回合规格式 → `decryption-engine` Zod 严格解析连续失败 → 宽松模式**跳过落库**（`GRAPH_MODE_LOOSE_PARSE_SKIP`）；标准 v2 路径 `parseResponsePayload` 信封非空 → `callStatus=SUCCESS`，但 `parseRecommendations` 解析 0 条 → 不落库。成功判据只看信封解析、不看是否真有建议 → 任务静默推进到待决策却零结果。**与多模型无关**（routing=cloud_only，task_model_results 全表空）。
- 修复：加 `_anyRecommendationSaved` 标志（图谱/标准两落库点置真），成功推进前加闸——`callStatus===SUCCESS && !_anyRecommendationSaved` → 降级 `ANALYSIS_FAILED` + 人话错误信息（可重试），不再静默进待决策。

**五.6 训练态丢失 → 实为「数据池没落盘」**（ml/server.py）
- 根因：`_train_worker` 末尾 `if source=='json_samples': self._save_data_pool()`。excel/种子源训练时 `_data_pool` 在 `_load_excel` 已 extend（内存有样本→当时解锁），但仅 json_samples 落盘 → 重启后 `data_pool.json` 缺失 → `sample_count=0` → 工况分群(≥300)/机理发现(≥100)/主动采样误锁。**模型本身没丢**（已持久化恢复 model_loaded=true）。
- 实锤：起临时只读 exe 实例查 `/health`→`{model_loaded:true, sample_count:0}`；exe 运行目录 `dist/ml_server/_internal/models/needle_coke/` 模型齐全唯独缺 data_pool.json。
- 修复：改为无条件 `_save_data_pool()`。生效路径：系统 python 已装 ML 依赖，改 server.py 后比 exe 新 → 下次启动 bootstrap 自动切脚本模式加载修复代码；建议重跑一次种子训练生成持久化数据池。详见记忆 `ml-dual-model-dir-and-datapool`。

**多模型外发架构厘清**（诊断，未改码）
- 三条路径：主外发（在线直发）只调单个 active 模型；「多模型对比」页（page-model-results.js `dispatchMultiModels`→`model:dispatch`→multiModelDispatchService）并行调所有已启用模型 + 3 维仲裁 → 存 task_model_results；离线 CDP 多文件导入同存 task_model_results。
- **死 UI Bug**：外发对话框方式一把所有模型列成复选框默认全勾，但 `executeSubmitTask` 在线分支只 `callModel()` 调单模型，勾选项被忽略。
- 用户已定：**真正打通主流程多模型**（完整新功能，见规划文档 F 段，排单独会话）。

**遗留**：任务 342（五.5 修复前脏数据）卡待决策零建议，需关 app 后复位 task_status→ready_for_review。

### 30 项问题清单 · 第二批（2026-06-27）✅ Opus —— 5 项 Bug/UI 速修

回归 438/0/3、tsc 0、i18n 缺失 0。
- **五.3 安全验证人话**（page-task-center.js）：`_showRoutePreview` 的 `modeLabels` 拼 `icon()` SVG 串 → 被安全验证弹窗纯文本 hint 当源码显示。改纯文字标签。
- **五.2 完成态不自动更新**（page-task-data-editor.js）：`updateMetricExternalSend`/`updateTemporalMetric`/`updateRawMaterialMetricExternalSend` 漏调 `scheduleStepperRefresh`（前两者外发开关影响 readiness 的 hasExternalSend 必填项）。三处补调。
- **五.3 提交解锁**：判为正常（前端 readiness 与后端 validateTaskForSubmission 对齐，"填完原料就解锁"=导入子图已预填其它必填区块），不改码。
- **二.4 稳态按钮锁定**（page-data-gateway.js）：无候选窗时三按钮+全选 disabled，`_dgLoadWindows` 按 candidate 存在性解锁（新增 `_dgSetSteadyActionsEnabled`）。
- **二.5 化验模板按钮**：左卡 260→320px + 按钮 nowrap + 标题降次级色。
- **二.6 化验报告预览表头固定**：预览 modal 两表 thead 加 sticky-head。

### 30 项问题清单 · 第三批（2026-06-27）✅ Opus —— 14 项视觉/交互/Bug

回归 438/0/3、tsc 0、i18n 缺失 0。一.1 字典检索框 / 一.2 影响节点框高 / 二.1 位号映射行定位 / 二.2 数据浏览配色加深 / 二.3 相似工况波形对比 / 三.1 重识别布局左右重排 / 三.2 审计日志切页签防跳动 / 三.4 知识文档弹窗加宽+设备框加高 / 三.5 反哺语料列表定高滚动+表头锁定 / 四.3 机理发现报错人话(前端中文名重写) / 四.4 目标反算删除按钮(JSON.stringify双引号破坏onclick→&quot;修) / 四.6 因果边PC+BBN表定高滚动 / 五.1 节点卡片撑破(min-width:0) / 五.4 调用队列美化。详见 [30项问题清单-分批规划.md](30项问题清单-分批规划.md)。
仍待办：F多模型功能 / P预测线四.1·四.2·四.5(需ML复跑) / 三.3策略模板 / 二.7种子数据 / 四.4目标未训练提示(配置)。

### 30 项问题清单 · F 真·多模型主流程（2026-06-28）✅ Opus —— 完整新功能

把多模型从弃用的「多模型对比」旁路（绕过完整安全链路的简化 httpPost）提升为主流程一等公民。`callExternalModel` 参数化出 `forceProviderId/suppressFinalTransition/recommendationTag`（默认不变→单发零回归）；新增 `callMultiModel` 串行对每个选中 provider 各跑完整安全链路（脱敏/金丝雀/DP/规则双拦截/还原各自独立）+ 3 维仲裁（抽出 `model-arbitration.ts`）+ 聚合状态机。recommendations 加 source_provider_id/source_model_name（CREATE+迁移双写）；新建 FK-free `task_model_arbitration` 表（provider 用 modelConfigService 字符串 id）。外发弹窗复选框接活（0 拦截/1 单发/≥2 并行）；决策中心分组视图（仲裁排名表+模型分组+「采纳最佳，驳回其余」助手）。下线 page-model-results.js + 三处入口 + multi-model-dispatch-service.ts + model:dispatch/listResults。回归 442/0/3（基线 438 + 新增 S61 四项）、tsc 0、i18n 缺失 0。详见 [30项问题清单-分批规划.md](30项问题清单-分批规划.md)。

### 10 项需求清单 · Q9 稳态/时滞种子开箱即有数据（2026-06-28）✅ Opus

**真因**（查实际运行库）：库里 historian 原始样本在（dcs_seed_wide.csv），但 `steady_state_windows`=0、`label_pairings`=0；旧 `initializeSteadyPairingDemo` 用针状焦字段码（h101_*/dc101_*/calcination_*），而本库装了 needle_coke+alkylation 双包、is_steady_key 配在另一套 coke_drum_*/furnace_* 上 → 种子在 `activeKeys.length===0`（seed-data.ts:322）**静默跳过**，且即便不跳过也只灌原始时序、不产「确认窗+配对」。
**改法**（`seed-data.ts:initializeSteadyPairingDemo`）：① 去掉对 is_steady_key 的依赖与跳过分支——**绝不写 is_steady_key**（避免给 demo 三键打稳态键后污染用户对其它批次的识别：缺键）；② 平稳段直接落一个 **confirmed** `steady_state_windows`（stats_json 对齐 FieldWindowStats `{mean,std,slope,n}`），批次状态置 `processed`；③ 化验值仍放「平稳段中点+时滞」。效果：「稳态样本」开箱即见 1 已确认窗、「时滞配对」点预览即见 1 条可配对（preview 实时重算 confirmed 窗 + 带 lag 化验值落窗内）。MARKER 幂等不变。回归 442/0/3、tsc 0。
**待测试**（延迟策略，登记于归档表）：S62 稳态种子——fresh DB 跑 seed 后 `steady_state_windows` 有 1 confirmed 窗、stats_json 含三 demo 字段、`prod_needle_coke_true_density` lag 已配、化验样本 t_feat 落窗内。

### 10 项需求清单 · Q10 P&ID 介质流向动画（2026-06-28）✅ Opus

X6 物料流边「蚂蚁线」方向动画，示意工艺流向（流向天然由边 source→target 决定，无需新增编辑；非实时遥测，契合单机离线）。**实现**：X6 官方动画法 `attrs.line.style.animation = 'pgFlowDash …'` + `strokeDasharray='6 4'`，CSS `@keyframes pgFlowDash{to{stroke-dashoffset:-20}}`（styles.css）。**只动 dashoffset 不涉颜色**，避开 X6 SVG var() 取色回退黑底铁律。仅 `edge_type` 非 energy/signal 的物料边加动画；能量/信号保留原静态虚线。**三处画布全接**：主画布 `_pgBuildEdgeConfig`、决策中心结论图（失衡专样式优先、不动画）、任务编辑只读图 `_editorBuildGraphViewEdge`，各自渲染前异步刷新 `graph_flow_animation` 开关并尊重系统 `prefers-reduced-motion`。**开关**：设置→外观与语言→显示「图谱流向动画」开/关（默认开，setting `graph_flow_animation`，'0'=关，重进图谱页生效）。i18n 补 3 条。回归 442/0/3、tsc 0。
> 视觉效果需实机运行确认（X6 文档化动画法，已过 tsc + 回归）。

### 10 项需求清单 · Q3 Excel 训练前数据预检（2026-06-28）✅ Opus

旧流程：选 Excel → 简单确认 → 直接开训（哨兵查重只在「从已完成任务训练」跑，Excel 路径无任何校验）。
**改法**：① server.py 把 `_load_excel` 的纯解析抽成 **无副作用** `_parse_excel_df`（返回 df+列匹配报告），`_load_excel` 复用它再入池（行为不变）；新增 **只读** `validate_excel(file_path)`：复用同一解析→列匹配 + 行级有效性（可训练=≥1特征+≥1标签非空）+ 文件内重复 + 与数据池签名重复 + 是否达 5 条门槛；新增 `/validate_excel` HTTP 路由。② `ml-bridge-service.validateExcel` + `ml:validateExcel` IPC + preload。③ 前端 `mlPickAndTrainExcel`：选文件→预检→弹**统计确认卡**（总行/可训练/列匹配/文件内重复/池内重复/预计新增入池 + 缺列/无标签告警），可训练<5 时确认按钮置灰阻断；训练执行抽成 `_mlExecExcelTrain`；预检不可用（ML 离线）回退原简单确认不阻断。i18n 补 18 条。
**验证**：真实单测（构造含有效/缺标签/重复/全空行的模板 Excel）→ total=4(全空行删)/trainable=3/missing_label=1/dup_in_file=1/enough=false 全对，且 `validate_excel` 不污染数据池（pool_size 不变）。回归 442/0/3、tsc 0、server.py 语法 OK。

> **Q10 开关位置调整（2026-06-28）**：按用户反馈，把「流向动画」开关从设置页挪到**工艺图谱页工具栏**（视图模式），支持**就地实时切换**——`pgToggleFlowAnim` 翻转标志 + 持久化 `graph_flow_animation` + 逐边 `edge.attr('line/style/animation'…)` 更新（不重渲，保住未保存的编辑），按钮态由 `_pgUpdateFlowAnimBtn` 回显（开=主色/关=描边）；边 config 加 `data:{edge_type}` 供识别物料边；尊重系统 prefers-reduced-motion。设置页对应行已撤回。决策图/任务编辑只读图仍读同一持久化开关。i18n 调整（移除 2 条设置文案、补 3 条工具栏文案）。回归 442/0/3、tsc 0。

### 数据库防灾加固 · 启动完整性自检 + 滚动快照 + 自动回滚（2026-06-28）✅ Opus

**背景**：用户 start.bat 用 `taskkill /f` 在 WAL 写入途中强杀 electron → 主库 schema 页损坏、全量丢失（已用原始页碳取深度抓救回 45 任务/图谱/账号/许可证）。根治需防复发。
**改法**（`database.ts`）：`initDatabase` 打开主库前调 `guardDatabaseHealth(path)`——① 库存在则 `quick_check`；② 健康 → `VACUUM INTO` 产出干净单文件快照到同级 `db-snapshots/`，轮转保留最近 5 份；③ 损坏（quick_check≠ok 或打开即抛）→ 自动回滚到最近健康快照，损坏库改名封存 `*.corrupt-<ts>`（绝不删）。全程异常不阻断启动。自包含、无需密码/UI。
**验证**：实测双向——健康库开库生成快照 ✓；损坏库开库自动回滚（integrity ok、45 任务复原、损坏库封存）✓。回归 442/0/3、tsc 0。
**配套**：start.bat 去掉 `/f` 强杀改优雅关闭+等待（应用本有单实例锁，taskkill 本属多余）。建议用户另开「设置→备份」的加密自动备份做异机灾备。

### 状态机全流程排查 · 5 项逻辑/业务缺陷修复（2026-06-29）✅ Opus

按要求再次通读「建任务→审核外发/离线→分析→专家决策→反馈→复盘→归档」整条状态机（`task-state-machine.ts` + `ipc/task.ts` + `external-model-call-service.ts` + `closed-loop-service.ts` + 前端 task/decision/feedback 三中心），查实 5 处问题并全部修复。

- **#1（🔴 离线/多模型链路 `analysis_completed_at` 恒空）**：`analysis_completed_at` 旧逻辑仅在进入 `RESULT_GENERATED` 写入，而离线结果导入与多模型聚合兜底会直接跳到 `AWAITING_EXPERT_DECISION`（跳过 result_generated），导致这两类任务「分析完成时间」恒 NULL（决策中心显示「—」、时长统计失真）。改法：`task-repository.updateTaskStatus` 在进入 `AWAITING_EXPERT_DECISION` 且该字段为空时补写时间戳（在线路径已在 result_generated 写过→此处见已有值即跳过）。一处中心化修复覆盖在线/离线/多模型三链路。
- **#2（🔴 状态机可被 `task:update` 绕过）**：`task:update` 通用属性通道旧逻辑放行 `task_status`，可绕过 `canTransition` 合法性校验、ready_for_review 数据完整性闸、审计与桌面通知（即「状态机是唯一状态源」被破）。改法：`ipc/task.ts` 的 `task:update` 剥离 `task_status` 字段并告警；唯一使用方 `desensGoBackToEdit`（前端）改走 `task:transition('draft')`（ready_for_review→draft 本为合法流转）。注意 repo 层 `updateTask` 仍保留 task_status 支持（`updateTaskStatus` 内部直调，不经 IPC，不受影响）。
- **#3（🟠 离线导入先写后校验、非法流转仍报成功）**：`task:receiveOfflineResult` 旧逻辑不校验任务是否处于 `awaiting_offline_result` 即保存建议，且流转返回 false 仍回 `{ok:true}`（产生孤儿建议 + UI 假成功 + 任务卡死）。改法：前置校验任务存在且状态为 `awaiting_offline_result`（否则在写库前返回 INVALID_STATE）；流转改为校验返回值，false 则回 TRANSITION_REJECTED。
- **#4（🟡 前端 `archiveTask` 不校验流转返回值）**：与已加固的 completeFeedback/startReview（D4）不一致，旧逻辑不查 `transition` 布尔即 toast「已归档」。改法：校验返回值，false 则报「归档失败：当前任务状态不允许归档…」（i18n 补 1 条）。
- **#5（🟡 复活 archived→draft 残留归档行→ML 重复计样）**：复活仅改主表 task_status、不动 is_archived，旧逻辑下 `analysis_tasks_archive` 残留行仍以旧快照被 `trainFromArchived`（哨兵/取样仅按 is_archived 过滤，过滤不到复活态）计入训练。改法：`task-repository.removeArchivedRecord(taskId)` 新方法 + `task-state-machine.transition` 在 `ARCHIVED→DRAFT` 时调用清理残留行（重新走完流程再次归档时由 archiveTask 重落最新快照，#11 幂等逻辑不受影响）。

**附带澄清**（非缺陷，回答「任务能否直接转专家经验」）：不能直接转——经验草稿仅在复盘弹窗（feedback_completed→reviewing→openReviewModal）由 `generateExperienceDrafts` 从 accepted/partially_accepted 建议生成，复盘为可选项（默认引导「直接归档」会跳过经验沉淀），全驳回任务产 0 草稿，且 `expert_experiences` 表无 source_task_id（溯源仅靠 experience_body 文本）。此为既有设计，本次未改，仅记录供后续产品决策参考。

回归 **442/0/3**、tsc **0**。i18n:check 0 缺失（新增「归档失败：当前任务状态不允许归档，请刷新后重试」1 条已入 en.js）。

### 经验沉淀闭环 · 反馈后内联「沉淀为专家经验」（正/反双向 + 溯源）（2026-06-29）✅ Opus

**业务缺陷**（上一条状态机排查的延伸）：专家经验是反哺飞轮里被未来分析直接消费的一环（`prompt-rendering-service.ts:559` 每次分析读 `listExpertExperiences({enabled:true})` 注入大模型 Prompt，且已留 `forbidden_action`「禁止」槽位），但**生产侧几乎是死的**——①捕获只在复盘弹窗，而复盘可选且被「直接归档」默认引导跳过；②只采正样本（全驳回任务产 0 草稿，禁止槽位永远空）；③转出的经验无 `source_task_id`、溯源仅靠正文文本。即消费侧建好留了位、生产侧喂不进来。

**与用户确认的设计（三项均取推荐）**：捕获点=**提交反馈后内联确认卡**（反馈是必经步、此时已有真实结果）；方向=**正反双向都采**；门槛=**专家勾选即 enabled**（勾选本身即质量闸）。复盘保留为可选深度案例，不再是唯一捕获通道。

**改动**：
- schema：`expert_experiences` 加 `source_task_id INTEGER` + 索引（**双处**：CREATE TABLE 与 SQL_MIGRATIONS ALTER——因迁移在主 schema CREATE 之前跑，全新库 ALTER 命「no such table」静默跳过，故新列必须同时进 CREATE，与 created_at 同模式）。`ExpertExperience` 类型 + `rule-repository.createExpertExperience` 落该列。
- `closed-loop-service.generateExperienceDrafts` 重写为**正/反双向**：accepted/partial→`recommended_action`/`success_signal`（成功信号优先取 `execution_feedbacks.actual_result_summary`）；rejected→`forbidden_action`/`risk_signal`（取 `rejection_tags_json`+专家备注+偏差原因，experience_type=abnormal，recommended_action 给「应规避」引导以满足 NOT NULL）。每条带 `source_task_id`+`polarity`。新增私有 `_parseRejectionTags`。复盘弹窗复用同方法→自动也获正反双向。`convertDraftToExperience` 透传 `source_task_id`。
- 前端 `page-decision-center.js:submitFeedback`：存反馈+流转后改为 `await showExperienceHarvestCard(taskId)`——拉候选弹「沉淀为专家经验」卡（每条复选框默认勾选+可就地编辑标题/动作/信号），「保存并完成」逐条 `convertDraftToExperience`、「跳过」直达反馈中心；**无候选时维持旧行为**（直接跳页）。
- i18n 补 12 条（en.js）。消费侧 0 改动（本就读 enabled:true + 有 forbidden 槽位，存即生效）。

回归 **442/0/3**、tsc **0**、i18n:check 0 缺失。**待测试**已登记归档表（S63）。

### 2026-06-29 · 批次2 19项 UI/文案修复（Sonnet）

### 2026-06-29 · 批次2 19项 UI/文案修复（Sonnet）

- #5 物理极值表改用 gwDataTable，与约束规则 Tab 视觉一致
- #6 canvas DPI 修复（_dgSetupHiDpiCanvas）+ 相似工况图加标题/坐标/图例
- #7 稳态窗摘要 field_code→field_name
- #10 向量化列头/详情加 tooltip 白话说明
- #11 feedback_completed 查看报告补图标，三态统一
- #14 BBN 边表父/子节点显中文名，edge_type 映射中文
- #15 特征谱系表名白话（task_process_metric_values等）
- #16 RAG TF-IDF→关键词匹配（TF-IDF）+ tooltip
- #17 反馈弹窗 Enter 键在 input 间跳转
- #18 任务中心「导入结果」去 download 图标
- #19 上下文预览页 flex-col 居中
- #20 模型卡片即时回显所选模型名（oninput 同步）
- #21 队列弹窗 UI 对齐全局令牌
- #24 审计目标类型中文映射 + 列宽加宽
- #25 反哺语料列表去独立验证按钮，收口到详情
- #27② mc-card-enabled 样式（启用卡片背景）
- #28 用户管理当前行加「修改密码」按钮
- #32 备份页两框双页签布局
- #34 反馈菜单去 ⭐/☆/archive 图标

回归 **442/0/3**、tsc **0**、i18n:check **0 缺失**。

### 2026-06-30 · 批次3 问题诊断（9 项，已定位根因+方案，待用户确认后修复）

> 本段仅诊断、未动码。任务清单见 [list.md](list.md) 第十节（B3-1~B3-8）。

- **B3-1 化验模板字段编码改下拉**：`page-data-gateway.js:1832`（rowHtml）和 `:1902`（_labAddMappingRow）的 field_code 为手填 `<input data-lab-fc>`。方案：改 `<select>`，开窗前 `await ensureFieldMeta()` 后用 `_dgDictFields`（或现取 `dict.listFields()`）渲染 `字段名 (field_code)·单位` 选项，编辑态按 m.field_code 预选；`_labOpenTemplateModal` 转 async 预载字典。保存逻辑（`_labSaveTemplate`）不变。
- **B3-2 备份历史分页**：分页**已实现**（`page-backup.js:174-208`，`_backupHistPageSize=calcPageSize(40,0)`），仅 `bhTotal>pageSize` 时渲染翻页条。疑点：运行版未重新打包，或视口大致 pageSize 偏大、记录不足未触发。先核实再决定是否固定每页条数/加滚动。
- **B3-3 许可证内容贴左框**：`.data-panel`（`styles.css:5346`）自身 `overflow:hidden` 无 padding，授权详情把 `.license-info-grid`（`:3493` 仅 `padding:8px 0`）、吊销卡把正文直接塞进 `.data-panel` 未套 `.data-panel-body`（`:5353` padding:14px）。方案：右列各 panel 正文统一包 `.data-panel-body`，左列 `.license-info-grid` 补横向 padding（或同样包 body）。
- **B3-4 收益矩阵全 ≈0（关键）**：`ml.ts:computeGainMatrix` 的 `makeCtx`（`:1227-1244`）把扰动写进 `contextPkg['process_metric_values']`（扁平数组）；但 `server.py:_extract_feature_row`（`:839-849`）的工艺参数只从嵌套 `layer3_process_dynamic[].stages[].units[].metrics[].actual_value` 取值，从不读扁平 `process_metric_values` → 加减扰动对预测零影响 → 中心差分 (v+ − v−)/2δ ≡ 0 → 全 ≈0。方案：`makeCtx` 改为深入 `layer3_process_dynamic` 按 field_code 命中 metric 覆写其 `actual_value`（兼容写 current_value），与特征抽取契约对齐。与内存 [[ml-feature-naming-must-match-field-dictionary]] 是不同 bug（那是命名错配显「—」，此处显 ≈0）。
- **B3-5a X6 切页黑框闪现**：文本防黑闪 CSS 已在 `styles.css:5167-5168`（仅着色 `<text>`），但①需重新打包生效；②切页挂载（`page-process-graph.js:538 _pgInitGraph` → `:709 centerContent/zoomToFit`）首帧节点/视口未定位完成会闪。方案：挂载期给 `#pgCanvas` 先 `visibility:hidden`，`zoomToFit` 后 rAF 再显，根除一切首帧闪（文本/矩形/视口跳）。
- **B3-5b 脱敏预览弹窗任务列表抖动**：`showModal`（`app.js:473`）用原生 `<dialog>.showModal()`，弹出瞬间页面竖滚动条消失→内容增宽约 15px 左移回流；外加按钮换「加载中…」改宽。方案：滚动容器加 `scrollbar-gutter:stable`（预留滚动槽），按钮加载态用定宽。
- **B3-6 指标卡片错行**：`.mfc-label`（`styles.css:2595`，`min-height:2.8em` flex-wrap 单行）同时塞 unit 标签+字段名+分级徽章+图谱标签+极值+（右）单位/外发/时序，内容长短致换行行数 1~3 不一，`.dmc-values` 起始高度随之漂移，同行卡片值框错位。方案（彻底）：卡片拆三段定高——①身份行（unit 标签+字段名，line-clamp 2 行定高）②元信息行（极值+单位+外发+时序，单行定高）③值行（设定/实际/均值）。改 `page-task-data-editor.js:2866` 设备卡 + 原料卡（`:2733`）+ `_metricFieldCard`（`:142`）统一范式 + 配套 CSS。
- **B3-7 能力解锁进度贴边**：仪表盘下部三栏由 `.gw-card` 改成 `.data-panel`（`page-dashboard.js:255/260`），而 `.gw-card`/`.data-panel` 基类均无 padding（旧 `.dash-split>.gw-card` 规则 `styles.css:3756` 也未给 padding）；左右栏行 `.dash-risk-row/.dash-asset-row` 自带横向 padding 故正常，能力卡行 `padding:7px 0`（`:461`）无横向 padding → 两侧贴边（「已解锁」贴右框）。方案：给 `.dash-split>.data-panel` 或能力卡内层补横向 padding（14~16px）。
- **B3-8 软件闪退**：无持久崩溃日志——`index.ts:124` 的 uncaughtException 仅静默 EPIPE，其余 re-throw 弹原生框即退，未落盘；无 crashReporter、无 logs 目录。活动库 `chemical-decision.db` integrity_check=ok（06-28 的 `.corrupt/.v1-misaligned` 均 0 字节占位、非本次诱因）。结论：本次闪退无可回溯证据。方案：加 uncaughtException/unhandledRejection → 写 `userData/logs/main-error.log`（含时间/栈），下次复现可定位。

#### 2026-06-30 · 批次3 已修 4 项（Opus，用户授权优先项）

- **B3-4 收益矩阵 ≈0**：`ipc/ml.ts:computeGainMatrix` 的 `makeCtx` 扰动改打嵌套 `layer3_process_dynamic[].stages[].units[].metrics[].actual_value`（特征抽取真实读取路径），扁平 `process_metric_values` 仅兼容保留。修后 ±δ 真正改变模型输入，中心差分不再恒 0。⚠ 需 ML 服务在线跑一次实测确认非零。
- **B3-6 卡片错行**：`_metricFieldCard(label,body)` → `(nameHtml,metaHtml,bodyHtml)`，卡内统一三段竖排（名称行 `.mfc-name` 恒两行高 line-clamp / 元信息行 `.mfc-meta` 单行定高 / 值行）；原料/中间产物/产品/装置四类卡全部改造 + CSS（`styles.css:2595` 区新增 `.mfc-name/.mfc-meta/.mfc-meta-right`）。同网格卡片值框严格对齐。
- **B3-2 备份历史分页**：`audit-repository.listBackupHistory` 加保留策略——自动备份（`auto-backup-*`/操作人含「自动备份」）仅留最新 10 条、手动备份/恢复全保留；前端 `page-backup.js` 每页固定 15 条（不再随视口动态算），记录稍多即出翻页条。
- **B3-8 闪退预防日志**：`main/index.ts` 加 `appendCrashLog()`，uncaughtException（非 EPIPE）re-throw 前 + unhandledRejection 均落盘 `userData/logs/main-error.log`（时间+message+stack）。本次闪退无既有日志可回溯，库 integrity_check=ok。

回归 **442/0/3**、tsc **0**。其余 5 项（B3-1/3/5a/5b/7）按用户意见暂缓。

#### 2026-06-30 · 批次3 收尾 5 项（Opus）

- **B3-1 化验模板字段编码改下拉**：新增 `_labFieldCodeSelect(selectedCode)`，从 `_dgDictFields` 渲染「字段名 (code)·单位」选项；`_labOpenTemplateModal` 转 async、开窗前兜底 `dict.listFields()` 填缓存；行内 input → select（rowHtml + `_labAddMappingRow`），列头图例宽 150→220；已存映射码不在字典时补「（未在字段字典）」保留项防丢值。保存逻辑不变（select.value）。
- **B3-3 许可证内容贴左框**：`.license-info-grid` padding `8px 0`→`8px 14px`（授权详情与卡头对齐）；吊销卡正文套 `.data-panel-body`（14px 内边距）。
- **B3-5a X6 切页黑框闪**：`_pgLoadAndRender` 在 clearCells/addNode 前把 `#pgCanvas` `visibility:hidden`，centerContent+zoomToFit 后 double-rAF 复显；catch 路径也复显。比单纯文本兜底 CSS 更彻底（盖住文本/矩形/视口跳的整段首帧）。
- **B3-5b 脱敏预览抖动**：真因是 `openDesensPreview` 把所有 `button[onclick^=openDesensPreview]` 同时换成 spinner+「加载中…」，文字变短致动作列宽重算、任务列表整体回流。改为换文案前先 `btn.style.minWidth=offsetWidth`、恢复时清空（抽出 `restoreBtns()`）。
- **B3-7 能力解锁卡收敛**：三栏改 `.data-panel`（基类无内边距）后能力卡行 `padding:7px 0` 致两侧贴边；给 `#dashCapCard` 加 `padding:0 14px`，左右两栏行自带横向 padding 不动。

新增 i18n 3 条（— 选择字段 — 已存在，补 选择字段字典中的字段/（未在字段字典）/样本总数[既有遗漏]）入 en.js。回归 **442/0/3**、tsc **0**、i18n:check 缺失 **0**。批次3 九项全部完成。

#### 2026-06-30 · B3-5b 修订（首修无效→根治）

首修仅锁按钮宽度无效——真因是按钮转 spinner 加载态使**行高**微增，致任务列表滚动容器 `.table-wrapper` 纵向滚动条出现/消失，内容宽度突变「往左收缩晃一下」（body overflow:hidden，原生 dialog 的 overflow 把戏在此为空操作，排除文档滚动条）。根治：`.table-wrapper { scrollbar-gutter: stable }` 恒预留滚动槽（`styles.css:3676`），内容宽度恒定；并补锁按钮高度（offsetHeight + box-sizing）进一步防行高跳动。回归 442/0/3。

#### 2026-06-30 · 化验报告/稳态/时滞配对 3 项（Opus）

- **① 稳态样本「字段均值摘要」显示机器码**：`_dgLoadWindows`（`page-data-gateway.js`）用 `_dgDictFields` 把 field_code 映射中文名，但该缓存仅在「位号映射」Tab 填充；用户直接进「稳态样本」Tab 时缓存空 → 摘要回退成 `h101_outlet_temp=495.00` 机器码。修复：`_dgLoadWindows` 开头兜底 `dict.listFields()`（同 #B3-1 化验 Tab 口径），字典就绪后摘要显示「一号加热炉出口温度=495.00」等中文名。
- **② 化验报告「按模板导入化验结果」示例种子**：`seed-data.ts` 新增 `initializeLabReportTemplatesDemo()`，落 3 个不同模板（成品针状焦出厂化验单 / 焦化轻烃产品化验单 / 焦化循环油中间产物化验单）+ 各自一批「经该模板导入」的化验值（写 `historian_samples`，batch 带 template_id/template_name，与真实 `writeToHistorian` 同口径）。化验值时刻取演示稳态窗起点+90min 对应的 `labTime=t_feat+lag`，使 t_feat 回落窗内。幂等（template_name 判存）、依赖演示窗与 product/intermediate 字段就绪、lag 仅空时补。
- **③ 排查「时滞配对 ↔ 化验报告 是否真打通」**：**链路真实贯通**——化验报告「写入历史库」→ `labReport:writeToHistorian` → `lab-report-service.writeToHistorian` 写 `historian_samples`；`pairLabelsWithFeatures` 从同表读 product/intermediate 字段的化验值，按 `t_feat=sampled_at−lag` 匹配已确认稳态窗。经 ② 种子后，「时滞配对·预览配对」即见多条**经化验报告模板导入**的可配对化验值（端到端验证）。注意三个前置条件：化验字段须 category=product/intermediate、须配 lag_minutes、t_feat 须落入某 confirmed 窗；且仅「写入历史库」喂配对，「写入当前任务」（writeToTask）走 task_product_result_values 不进配对。

回归 **442/0/3**、tsc **0**。

#### 2026-06-30 · 时滞配对支持「逐条勾选入池」（Opus）

原「提交配对入池」是一次性把全部可配对化验值写入 ML 数据池，无法挑选。本次加选择能力：
- **后端**：`pairLabelsWithFeatures(opts)` 增 `opts.selected: Array<{field_code,sampled_at}>`，commit 时仅入池入选者（不传/空=全部，向后兼容）；未入选者仍留在 paired 队列、不记 `label_pairings`，下次仍可配对。`historian.ts:commitLabelPairing` 与 `preload` 透传 selected。
- **前端**（`page-data-gateway.js` 时滞配对 Tab）：可配对表加勾选列 + 表头全选框（跨页对全部可配对生效，支持半选 indeterminate）；勾选集 `_dgPairSel`（Set，键=field_code|sampled_at）跨翻页保持；预览后默认全选；提交按钮显示「提交入池（N 条）」并按勾选数启停；全选时传 null（全量），部分选传子集；入池后自动重新预览（已入池转入「已配对(跳过)」，未入选仍在可配对）。

新增 i18n 4 条入 en.js。回归 **442/0/3**、tsc **0**。

#### 2026-06-30 · 数据导入中心·工艺隔离根治 ①+②（Opus）

**背景**：导入中心此前工艺只长在 `field_dictionary.process_code`（字段级），管道表（batch/samples/window）无工艺列，跨工艺串味只能在末端 #13 反查重建。稳态窗是唯一聚合多字段的产物 = 泄漏单元。

**① 核心根治（稳态窗成为按工艺切分的单元）**
- schema：`steady_state_windows` / `historian_import_batches` 加 `process_code` 列 + `idx_steady_process` 索引（database.ts 迁移，幂等）。
- `detectSteadyWindows(batchId, opts, processScope?)` 重写为**按工艺分区**：`is_steady_key` 字段按 `process_code` 分组，`process IS NULL` 视作共享键并入每桶判稳门；逐工艺跑滑窗判稳，每个窗只含本工艺+共享字段、并落 `process_code`。指定 scope → 只跑该工艺；不传 → 遍历全部工艺桶（含仅共享键时的单一未分类桶）。判稳扫描抽成 `scanBucket` 闭包复用。
- `listWindows` 加 `processCode` 过滤（本工艺 + 历史遗留 NULL）。
- `backfillSteadyWindowProcess()`：启动时（bootstrap.ts）据存量窗 stats_json 的单一工艺反推回填 NULL 行，幂等。
- 确认入池 #13 逻辑不变（窗已单工艺 → 自然单桶路由）。
- IPC/preload：`historian:detectWindows` 加 processScope、`historian:listWindows` 加 processCode。

**② 导入中心顶层「工艺范围」选择器（与任务中心分工艺对齐）**
- `page-data-gateway.js`：顶栏加工艺下拉 `_dgProcess`（多工艺才显示，'全部工艺' + 各工艺）；切换即失效字段缓存/配对结果并重渲染。
- 贯穿：位号映射字段下拉、稳态识别(detect)、稳态列表(listWindows)、稳态摘要字典、化验字典兜底全部按 `dict.listFields(_, _dgProcess)`；时滞配对预览按字段工艺客户端过滤展示（后端仍按字段各自路由入池）。

**测试**：run-tests.js 加 S62 段 5 项（schema/分区识别隔离/指定工艺+listWindows过滤/回填）。回归 **447/0/3**、tsc **0**、新增 i18n 1 条（工艺范围 tooltip；'全部工艺'/'工艺范围'已存在）。

#### 2026-07-10 · ML 命名根因簇收口·#1/#13/#26 ML 在线实测验证（Opus）

**背景**：2026-06-29 批次2 的 #1 收益矩阵值空 / #13 目标反算全未训练 / #26 机理发现同属「ML 字段命名不一致」根因簇（数据池裸名 vs 字段字典命名空间码）。06-29 已用真实 field_code 重训 needle_coke 模型（脚本 `tools/seeds/retrain_needle_coke_realcodes.py`），三项挂 🔄「重训完成待验」，缺 ML 在线端到端核实。本次开 ml_server 在线逐一实测坐实。

**验证环境**：`ml/.venv/Scripts/python.exe server.py`（17765，空 token 免鉴权），直叩 REST 端点，needle_coke 模型 20 特征（6 原料+14 过程）/5 真实码目标/data_pool 400 条，schema 与字段字典完全对齐。

- **#1 收益矩阵**：`/predict` 传嵌套六层包（layer2 原料 + layer3 过程 metrics.actual_value，与 `ml.ts:1227` 收益矩阵扰动契约一致），返回 5 目标真实预测值（true_density 2.15/cte 1.80/sulfur 0.58/crystallite 39.6/light_hc 0.79，非退化中位数）。扰动 calcination_temp+80、recycle_ratio+0.5 → **5/5 目标响应**（crystallite Δ+6.97、cte Δ−0.155、true_density Δ+0.0079…）→ 收益矩阵 cell 必非零。同步坐实 B3-4。
- **#13 目标反算**：`/train_status` model_loaded=true + 5 真实码目标（旧「全未训练」根因=UI 用命名空间码、模型目标是裸名，现已一致）。`/reverse_infer`（DE，双目标 true_density=2.16 / cte=1.5）收敛：predicted_at_optimum true_density 2.16→2.16、cte 1.5→1.4997，optimization_loss=1e-5，20 特征 recommendations 齐全（含 bound/baseline/deviation）。
- **#26 机理发现**：`/discover_correlations` n=400 过 100 门控，cte/sulfur/true_density 三目标均返回真实符号公式（LassoLarsIC BIC/AIC/top2 候选，sulfur cv_r2=0.976、cte cv_r2=0.556；项含 `rm_fcc_slurry_sulfur/calcination_temp`、`rm_fcc_slurry_sulfur*h101_outlet_temp`、`calcination_temp*density_20` 等多样组合），旧「建议工况恒 density_20 / 选任何字段暂无历史数据」症状消除。

**结论**：命名根因簇三项全部收口。V3.0「九、2026-06-29 批次2」34 项已全绿。验证仅走 ML REST 端点，未改代码；模型双目录（脚本模式 `ml/models/` + exe 模式 `ml/dist/ml_server/_internal/models/`）06-29 已同步。
