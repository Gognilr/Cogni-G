# 工智策 · 功能使用流程全景图（Feature Flow Blueprint）

> 逆向工程产物 · 基于真实源码调用关系（前端函数 → `window.api` → IPC → Service → Repository → DB/ML）
> 生成时间：2026-06-14 · 配套文件：架构总图见 [SYSTEM_BLUEPRINT.md](SYSTEM_BLUEPRINT.md)
> **读法**：以左侧菜单为骨架，每个菜单列出全部功能；每个功能给出「**点了之后一步步发生什么 + 每步背后调了哪些看不见的后端方法**」。

---

## 0. 怎么读这份文档（链路记法）

每个步骤用统一记法标注「这一步谁在干活」：

```
前端函数()  ▸  api.命名空间.方法  ▸  IPC 通道 'x:y' (ipc/文件.ts)  ▸  Service/Repository.方法()  ▸  数据表 / ML
```

- **前端函数**：在 `src/renderer/pages/page-*.js` 里的渲染/事件处理函数。
- **api.\***：`src/main/preload.ts` 暴露的桥接调用（渲染进程唯一能碰主进程的入口）。
- **IPC 通道**：主进程 `ipcMain.handle('x:y', ...)`，文件在 `src/main/ipc/`。
- **Service/Repository**：真正干活的业务方法，`src/services/` 与 `src/repositories/`。
- **🔒 标记**：该步需 **Capability Token 二次验证**（高危操作，输密码换 30s 令牌）。
- **🌐 标记**：该步可能**数据出境**（走脱敏 + 金丝雀 + DP 预算闸）。

> 贯穿全局的安全闸：所有 IPC 先过 `withAuthGate`（未登录→UNAUTHORIZED），写操作过令牌桶限流（30 req/min）。后文不再每步重复。

---

## 1. 菜单 → 功能 总览

<!-- fig:menu-overview -->
```mermaid
flowchart LR
  ROOT["工智策"]

  ROOT --> M1["业务分析"]
  ROOT --> M2["数据管理"]
  ROOT --> M3["经验沉淀"]
  ROOT --> M4["AI 与数据安全"]
  ROOT --> M5["系统维护"]

  M1 --> F11["任务中心<br/>建/录/分析/归档"]
  M1 --> F12["工艺图谱<br/>建模/绑点/子图/DXF"]
  M1 --> F13["决策分析中心<br/>看建议/采纳驳回"]
  M1 --> F14["反馈结果中心<br/>执行反馈/黄金批次"]
  M1 --> F15["规则中心<br/>约束/极值/草稿规则"]

  M2 --> F21["数据网关<br/>历史导入/稳态/时滞/化验/相似工况"]

  M3 --> F31["经验中心<br/>专家经验库"]
  M3 --> F32["案例复盘<br/>任务→案例/黄金任务"]

  M4 --> F41["提示词中心<br/>模板版本/A-B胜率"]
  M4 --> F42["审计/脱敏中心<br/>规则/审计链/k匿名/DP"]
  M4 --> F43["ML 监控<br/>训练/漂移/DAG/What-if"]

  M5 --> F51["备份恢复<br/>加密备份/归档"]
  M5 --> F52["系统设置<br/>模型/路由/行业包/沙箱/许可证/用户"]

  F11 -.子页.-> S1["任务数据编辑器<br/>page-task-data-editor"]
  F13 -.子页.-> S2["模型结果/CDP<br/>page-model-results"]
  F52 -.子页.-> S3["模型配置 page-model-config<br/>许可证 page-license-center"]
```

---

## 2. 业务分析

### 2.1 任务中心（page-task-center.js）

> 全生命周期：建任务 → 录数据 → 发起分析 → 看建议 → 反馈 → 归档。12 状态机由 `taskStateMachine.transition()` 守卫。

#### 功能：新建任务

<!-- fig:flow-new-task -->
```mermaid
flowchart TB
  A["点「新建任务」→ openCreateTaskModal()"] --> B["选任务类型 _buildTaskTypeFields()<br/>动态渲染该类型字段"]
  B --> C["可选：关联操作周期<br/>api.cycle.listInProgress ▸ cycleRepository.listInProgress"]
  C --> D["提交 ▸ api.task.create<br/>parseFloat/parseInt 数值校验"]
  D --> E["IPC 'task:create' (ipc/task.ts)<br/>▸ taskRepository.createTask()"]
  E --> F["写 analysis_tasks<br/>status=draft / 生成 task_code / creator_user_id"]
  F --> G["返回 → 列表刷新 renderTaskCenter()<br/>提示「去录入数据」"]
```

1. 点「新建任务」→ `openCreateTaskModal()` 弹窗。
2. 选任务类型 → `_buildTaskTypeFields()` / `_taskTypeGuide` 按类型动态渲染字段与引导。
3. （可选）关联进行中的操作周期 ▸ `api.cycle.listInProgress` ▸ `'cycle:listInProgress'` ▸ `cycleRepository.listInProgress()`。
4. 提交（数值走 `parseFloat/parseInt`）▸ `api.task.create` ▸ `'task:create'`(ipc/task.ts) ▸ `taskRepository.createTask()` ▸ 写 `analysis_tasks`（status=draft，生成 `task_code`，记 `creator_user_id`）。
5. 成功 → `renderTaskCenter()` 刷新列表。

#### 功能：克隆任务
- `cloneTask()` ▸ `api.task.clone` ▸ `'task:clone'` ▸ `taskRepository.cloneTask()` ▸ 复制任务及其六层数据为新 draft。

#### 功能：录入/编辑任务数据
- 行内「录入数据」→ `navigateTo('page-task-data-editor')`，进入**任务数据编辑器**（详见 §2.6）。

#### 功能：发起 AI 分析（核心）

<!-- fig:flow-run-analysis -->
```mermaid
sequenceDiagram
  participant UI as page-task-center
  participant ORCH as orchestrator.preview
  participant MQ as model:enqueue → model-queue
  participant EMC as ExternalModelCallService
  participant TCB as TaskContextBuilder
  participant ML as mlBridgeService → ml/server.py
  participant RE as ruleEngineService
  participant DE as desensitizationPipeline
  participant LLM as 云端/本地 LLM
  participant REPO as recommendationRepository

  UI->>ORCH: 预览路由 api.orchestrator.preview ▸ aiOrchestratorService.decide()
  UI->>MQ: 确认发起 api.model.enqueue (🔒 capToken)
  MQ->>EMC: callExternalModel(taskId, operator)
  Note over EMC: 图谱为空→硬阻断 graphRepository.listAllNodes()
  EMC->>TCB: build() 六层数据包
  EMC->>ML: predict() XGBoost+SHAP+OOD+trust
  EMC->>RE: checkMLOutput() 第一道拦截
  EMC->>EMC: evaluateGlobalConstraints() 全局元规则
  EMC->>DE: 🌐 desensitize() 四级脱敏
  Note over EMC: runCanaryGate() 金丝雀 + checkDpBudget() DP预算
  EMC->>LLM: executeHttpAttempt() 发脱敏包(带重试)
  LLM-->>EMC: 密文响应 ▸ v2ProtocolAdapter 解析
  EMC->>DE: restore() 逆向还原 + restore_audit_logs
  EMC->>RE: checkRestoredRecommendations() 第二道拦截
  EMC->>REPO: saveRecommendations() 落库
  REPO-->>UI: model:callComplete 事件 → 提示「去决策中心查看」
```

1. （可选）预览将走哪条路由 ▸ `api.orchestrator.preview` ▸ `'orchestrator:preview'`(ipc/phase8.ts) ▸ `aiOrchestratorService.decide()`。
2. 点「发起分析」(🔒 输密码取 capToken) ▸ `api.model.enqueue` ▸ `'model:enqueue'`(ipc/model.ts) ▸ 进 `model-queue.ts` 后台串行队列。
3. 队列执行 ▸ `externalModelCallService.callExternalModel()`：
   - 图谱硬阻断检查 ▸ `graphRepository.listAllNodes()`（为空则拒绝）。
   - 取激活模板 ▸ `promptTemplateRepository.getActiveTemplate()`。
   - 建六层包 ▸ `taskContextBuilder.build()`。
   - ML 预测 ▸ `mlBridgeService.predict()` →（HTTP）`ml/server.py /predict`。
   - 第一道拦截 ▸ `ruleEngineService.checkMLOutput()` + `evaluateGlobalConstraints()`。
   - 路由决策 ▸ `aiOrchestratorService.decide()`（cloud/local/hybrid，hybrid 按 trust/ood 自动升级）。
   - 🌐 脱敏 ▸ `desensitizationPipeline.desensitize()` → 金丝雀 `runCanaryGate()` → DP 预算 `checkDpBudget()`。
   - 发送 ▸ `executeHttpAttempt()` → 云端/本地 LLM；解析 ▸ `v2ProtocolAdapter`。
   - 还原 ▸ `desensitizationPipeline.restore()`（写 `restore_audit_logs`）。
   - 第二道拦截 ▸ `ruleEngineService.checkRestoredRecommendations()`。
   - 落库 ▸ `recommendationRepository.saveRecommendations()` ▸ 写 `recommendations`。
4. 完成 → `onModelCallComplete` 事件刷新；去决策中心看建议。

#### 功能：查看 ML 预测 / k-匿名（任务详情）
- 详情弹窗 ▸ `api.task.getDetail` ▸ `'task:getDetail'` ▸ `processRepository.getTaskDetail()`。
- ML 预测 ▸ `api.ml.getPrediction` ▸ `'ml:getPrediction'` ▸ `processRepository.getMLPrediction()`。
- k-匿名 ▸ `api.audit.computeKAnonymity` ▸ `'audit:computeKAnonymity'` ▸ `desensitizationPipeline.computeKAnonymity()`。
- 决策快照 ▸ `api.audit.listDecisionSnapshots` ▸ `auditRepository.listDecisionSnapshotsByTask()`。

#### 功能：脱敏预览 & 确认外发（发送前把关）
- 见 §5.2「审计/脱敏中心」的脱敏链；任务中心入口 ▸ `api.desensitization.previewFull` ▸ `'desensitization:previewFull'` ▸ `desensitizationService.previewDesensitizedPayload()`。
- 逐字段确认 ▸ `api.audit.upsertRuleForField` ▸ `auditRepository.upsertRuleForField()`。

#### 功能：离线导出 / 导入结果（断网场景 CDP）
- 导出脱敏数据包 (🔒) ▸ `api.cdp.export` ▸ `'cdp:export'`(ipc/model.ts) ▸ `cdpExportService.exportTaskToPath()`。
- 选结果文件 ▸ `api.cdp.pickResultFile`；导入回写 ▸ `api.task.receiveOfflineResult` ▸ `'task:receiveOfflineResult'` ▸ `recommendationRepository.saveRecommendations()`。

#### 功能：复盘报告 / 经验草稿（闭环收尾）
- 偏差摘要 ▸ `api.loop.generateDeviationSummary` ▸ `'loop:generateDeviationSummary'`(ipc/rule.ts) ▸ `closedLoopService.generateDeviationSummary()`。
- 经验草稿 ▸ `api.loop.generateExperienceDrafts` ▸ `closedLoopService.generateExperienceDrafts()`。
- 完成复核 ▸ `api.loop.completeReview` ▸ `closedLoopService.completeReview()`。
- 草稿转经验 ▸ `api.loop.convertDraftToExperience` ▸ `closedLoopService.convertDraftToExperience()`。

#### 功能：状态流转 / 归档 / 删除
- 流转 ▸ `api.task.transition` ▸ `'task:transition'` ▸ `taskStateMachine.transition()`（12 状态机校验）。
- 软归档 ▸ `api.task.softArchive` ▸ `taskRepository.softArchiveTask()`；恢复 ▸ `api.task.restoreArchived`。
- 彻底删除 (🔒) ▸ `api.task.deleteWithCascade` ▸ `taskRepository.deleteTaskWithCascade()`。

#### 功能：导出报告
- PDF/Word ▸ `api.report.exportPdf` / `exportDoc` ▸ `'report:exportPdf'` ▸ pdfkit 渲染（HTML 由渲染进程 `_buildReportHtml()` 生成）。
- 审计 PDF ▸ `api.audit.exportPdf` ▸ `auditPdfService.exportTaskAuditPdf()`。

### 2.2 工艺图谱（page-process-graph.js · CogniGraph）

> AntV X6 画布。**这是分析的前置**：无图谱节点则发起分析被硬阻断。所有写操作 🔒 需 Capability Token。

<!-- fig:flow-graph-model -->
```mermaid
flowchart TB
  A["进入工艺图谱 renderProcessGraph()<br/>api.graph.listAll ▸ graphRepository.listAllNodes/Edges"] --> B["拖拽加节点 🔒<br/>api.graph.addNode ▸ graphRepository.addNode → cp_graph_nodes"]
  B --> C["连管线 🔒<br/>api.graph.addEdge/updateEdge → cp_graph_edges<br/>(可绑流量字段 linked_flow_field)"]
  C --> D["绑测点 🔒<br/>api.graph.bindMetric ▸ graphRepository.bindMetric<br/>→ cp_graph_node_metrics (field_code 全局唯一,冲突阻断)"]
  D --> E["批量存坐标 🔒<br/>api.graph.batchUpdatePositions"]
  E --> F["子图提取(GraphRAG)<br/>api.graph.getSubgraph ▸ graphRepository.getSubgraph (递归CTE)"]
  F --> G["物理验证<br/>api.graph.validatePhysics ▸ graphRagService.runValidationPreview<br/>(质量守恒+液压头)"]
```

#### 功能：画布加载 / 节点边 CRUD
- 加载 ▸ `api.graph.listAll` ▸ `'graph:listAll'`(ipc/graph.ts) ▸ `graphRepository.listAllNodes()` + `listAllEdges()`。
- 加/改/删节点 🔒 ▸ `api.graph.addNode/updateNode/deleteNode` ▸ `graphRepository.addNode/updateNode/softDeleteNode()` ▸ `cp_graph_nodes`。
- 加/改/删边 🔒 ▸ `api.graph.addEdge/updateEdge/deleteEdge` ▸ `graphRepository.addEdge/updateEdge/softDeleteEdge()` ▸ `cp_graph_edges`。
- 批量坐标 🔒 ▸ `api.graph.batchUpdatePositions` ▸ `graphRepository.batchUpdatePositions()`。

#### 功能：节点-测点绑定
- 列绑定 ▸ `api.graph.listNodeMetrics` ▸ `graphRepository.listNodeMetrics()`。
- 绑/解绑 🔒 ▸ `api.graph.bindMetric/unbindMetric` ▸ `graphRepository.bindMetric/unbindMetric()` ▸ `cp_graph_node_metrics`（**`field_code` 全局唯一，冲突阻断式报错**）。

#### 功能：字段字典管理
- 列/增改删 🔒 ▸ `api.dict.listFields/upsertField/deleteField` ▸ `'dict:*'` ▸ `graphRepository.listFields/upsertField/deleteField()` ▸ `field_dictionary`。

#### 功能：区域/工段/产品/设备类目 定义
- 区域 🔒 ▸ `api.graph.upsertAreaDef/deleteAreaDef` ▸ `cp_graph_area_defs`。
- 工段 🔒 ▸ `api.graph.upsertStageDef/deleteStageDef` ▸ `cp_graph_stage_defs`。
- 产品 + 指标 🔒 ▸ `api.graph.upsertProductDef/upsertProductMetric` ▸ `cp_graph_product_defs/_metrics`。
- 设备类目 🔒 ▸ `api.graph.upsertEquipmentClass/deleteEquipmentClass` ▸ `graphRepository.upsertEquipmentClass()` ▸ `equipment_class_defs`。

#### 功能：物性关联式（G6）
- 列/增改删 🔒 ▸ `api.prop.listCorrelations/upsertCorrelation/deleteCorrelation` ▸ `'prop:*'`(ipc/property.ts) ▸ `property_correlations`。
- 查物性 ▸ `api.prop.lookup` ▸ `mlBridgeService.propLookup()` →（HTTP）`ml/server.py /prop_lookup`。

#### 功能：子图提取 & 物理验证（GraphRAG）
- 子图 ▸ `api.graph.getSubgraph/extractSubgraph` ▸ `graphRagService.extractSubgraph()`（基于 `graphRepository.getSubgraph()` 递归 CTE BFS）。
- 物理验证 ▸ `api.graph.validatePhysics` ▸ `graphRagService.runValidationPreview()`（质量守恒 + 液压头）。
- 任务衡算 ▸ `api.graph.validateTaskBalance` ▸ `graphRagService.validateTaskBalance()`（DVR 逐节点物料平衡）。

#### 功能：DXF 蓝图导入
- 选文件 ▸ `api.blueprint.pickDxfFile`；解析 ▸ `api.blueprint.parseDxf` ▸ `dxf-parser.ts`；人工确认后提交 🔒 ▸ `api.blueprint.commitDxfImport` ▸ `graphRepository.batchCommitDxf()`。

#### 功能：旧表退役（归档）
- 状态 ▸ `api.graph.getRetirementStatus`；执行 🔒 ▸ `api.graph.retireOldTables`（条件触发，归档到 archive.db）。

### 2.3 决策分析中心（page-decision-center.js）

> 看 AI 给的建议、ML 证据、诊断卡、工具调用轨迹，并做**采纳/驳回**——驳回会反哺 BBN 与语料。

<!-- fig:flow-decision -->
```mermaid
flowchart TB
  A["进入 renderDecisionCenter()<br/>api.recommendation.listByTask ▸ listRecommendationsByTask"] --> B["看证据<br/>api.ml.getPrediction(SHAP) + api.lineage.getByTask(血缘)<br/>+ api.audit.listDecisionSnapshots"]
  B --> C{"专家判断"}
  C -->|采纳| D["api.recommendation.decide accept<br/>▸ recommendationRepository.decideRecommendation"]
  C -->|驳回·结构化标签| E["api.recommendation.decide reject+tags<br/>▸ decideRecommendation + aggregateRejectionPatterns"]
  E --> F["BBN 增量更新 ▸ mlBridgeService.updateBbn<br/>→ ml/server.py /update_bbn → causal_edges"]
  E --> G["规则草稿播种 ▸ ruleRepository.checkAndSeedRejectionDrafts"]
  D --> H["二次规则校验 api.rulecheck.checkRestored<br/>▸ ruleEngineService.checkRestoredRecommendations"]
  D --> I["DPO 偏好采集 api.dpo.judgeAndStore<br/>▸ dpoJudgeService.judgeAndStore → distillation_corpus"]
```

#### 功能：建议列表 + 证据展示
- 列建议 ▸ `api.recommendation.listByTask` ▸ `'recommendation:listByTask'`(ipc/rule.ts) ▸ `recommendationRepository.listRecommendationsByTask()`。
- SHAP/预测 ▸ `api.ml.getPrediction` ▸ `processRepository.getMLPrediction()`；相似归档 ▸ `api.ml.findSimilarArchived` ▸ `taskRepository.findSimilarArchivedTasks()`。
- 模型血缘 ▸ `api.lineage.getByTask` ▸ `aiInferenceLineageRepository.getByTask()`。
- 经济性 ▸ `api.economics.list`（C 级机密，仅本地展示）。

#### 功能：采纳 / 驳回建议
- 决策 ▸ `api.recommendation.decide` ▸ `'recommendation:decide'` ▸ `recommendationRepository.decideRecommendation()`。
- 驳回时 ▸ `aggregateRejectionPatterns()` + BBN 更新 `mlBridgeService.updateBbn()`（→`/update_bbn`→`causal_edges`）+ 规则草稿播种 `ruleRepository.checkAndSeedRejectionDrafts()`。
- 二次规则校验 ▸ `api.rulecheck.checkRestored`/`checkMLOutput` ▸ `ruleEngineService.*`。

#### 功能：保存反馈 / 状态流转 / DPO
- 反馈 ▸ `api.recommendation.saveFeedback` ▸ `recommendationRepository.saveExecutionFeedback()`。
- 流转 ▸ `api.task.transition` ▸ `taskStateMachine.transition()`。
- DPO 偏好 ▸ `api.dpo.judgeAndStore` ▸ `'dpo:judgeAndStore'`(ipc/phase8.ts) ▸ `dpoJudgeService.judgeAndStore()` ▸ `distillation_corpus`。

### 2.4 反馈结果中心（page-feedback-center.js）

> 执行反馈采集 + 黄金批次标记（最优历史任务作为对照参照）。

<!-- fig:flow-feedback -->
```mermaid
flowchart TB
  A["进入 renderFeedbackCenter()<br/>api.task.list + api.task.listSoftArchived"] --> B["填执行反馈(实际指标值)<br/>→ 进决策中心 api.recommendation.saveFeedback<br/>▸ saveExecutionFeedback → execution_feedbacks(sample_class A/B/C)"]
  B --> C["设/取消黄金批次<br/>api.goldenBatch.pin/unpin ▸ goldenBatchRepository → golden_batches"]
  C --> D["黄金批次进六层包对照<br/>taskContextBuilder.buildGoldenDeltaBlock (下次分析时)"]
  B --> E["样本权重分层 → ML 再训练飞轮<br/>(见 ML监控/trainFromArchived)"]
```

#### 功能：反馈列表
- ▸ `api.task.list` + `api.task.listSoftArchived` ▸ `taskRepository.listTasks/listSoftArchivedTasks()`。

#### 功能：黄金批次设/取消
- 列 ▸ `api.goldenBatch.list`；查 ▸ `api.goldenBatch.isGolden`。
- 设/取消 ▸ `api.goldenBatch.pin/unpin` ▸ `'goldenBatch:*'`(ipc/golden-batch.ts) ▸ `goldenBatchRepository` ▸ `golden_batches`（仅 feedback_completed 等状态可设）。

### 2.5 规则中心（page-rules-center.js）

> 约束规则、绝对物理极值、专家草稿规则确认。第一/二道拦截用的就是这里的规则。

#### 功能：约束规则 CRUD
- 列/详情 ▸ `api.rule.listConstraintRules/getConstraintRuleDetail` ▸ `'rule:*'`(ipc/rule.ts) ▸ `ruleRepository.listConstraintRules/getConstraintRuleDetail()`。
- 增/改 ▸ `api.rule.createConstraintRule/updateConstraintRule` ▸ `ruleRepository.createConstraintRule/updateConstraintRule()` ▸ `constraint_rules`。
- 删 (🔒) ▸ `api.rule.deleteConstraintRule` ▸ `ruleRepository.deleteConstraintRule()`。
- 导出/导入 ▸ `api.rule.exportConstraintRules/importConstraintRules`。

#### 功能：草稿规则（驳回自动播种）确认
- 计数 ▸ `api.rule.countDraftRules` ▸ `ruleRepository.countDraftRules()`。
- 确认 (🔒) ▸ `api.rule.confirmDraftRule` ▸ `ruleRepository.confirmDraftRule()`；忽略 ▸ `api.rule.ignoreDraftRule`。

#### 功能：绝对物理极值（industrial_limits）
- 列/增改删/启停 ▸ `api.industrialLimits.list/upsert/delete/setEnabled` ▸ `'industrialLimits:*'`(ipc/audit.ts) ▸ `industrialLimitsRepository.*` ▸ `industrial_limits`。
- 字段/区域下拉数据 ▸ `api.dict.listFields` + `api.graph.listAreaDefs/listStageDefs/listNodes`。

### 2.6 任务数据编辑器（page-task-data-editor.js · 任务中心子页）

> 「新建任务」后录数据的主战场。多步：导图谱子图 → 填指标/原料 → 录事件 → 关联周期 → 原子保存 → 提交审核。

<!-- fig:flow-edit-data -->
```mermaid
flowchart TB
  A["进入 renderTaskDataEditor()<br/>api.task.getDetail ▸ processRepository.getTaskDetail"] --> B["Step1 导图谱子图<br/>api.graph.listNodes → 选节点 → api.process.importSubgraph<br/>▸ 一事务生成任务六层结构"]
  B --> C["Step2 填工艺指标(含T-2/T-1/T0四维)<br/>api.process.updateMetricValue / saveMetricValues"]
  C --> D["Step2b 原料 + 检验指标<br/>api.process.saveRawMaterial / saveRawMaterialMetrics<br/>(目录来自 listRawMaterialCatalog)"]
  D --> E["可选录入助手:<br/>OCR api.ocr.extractFromImage / LLM抽取 api.llmExtract.fromText<br/>/ 历史回填 api.historian.queryTemporal"]
  E --> F["Step3 录工况事件<br/>api.event.create ▸ eventRepository.create → process_events"]
  F --> G["Step4 关联操作周期<br/>api.cycle.getContext ▸ cycleRepository.getCycleContext"]
  G --> H["数值合理性检查<br/>api.process.valueSanityCheck (MAD罕见值/数字换位)"]
  H --> I["原子保存 api.process.saveTaskDataAtomic<br/>▸ processRepository.saveTaskDataAtomic (单事务)"]
  I --> J["可选衡算 api.graph.validateTaskBalance<br/>提交审核 api.task.transition"]
```

#### 功能：加载任务 / 导入图谱子图
- 加载 ▸ `api.task.getDetail` ▸ `processRepository.getTaskDetail()`。
- 选图谱节点 ▸ `api.graph.listNodes/listEdges/listAreaDefs/listStageDefs`；导入 ▸ `api.process.importSubgraph` ▸ `'process:importSubgraph'`(ipc/process.ts)（一事务把子图→任务六层实例）。

#### 功能：录入/编辑各层数据
- 工艺指标 ▸ `api.process.saveMetricValues/updateMetricValue` ▸ `processRepository.saveTaskProcessMetricValues/updateTaskProcessMetricValue()`。
- 阶段结果 ▸ `api.process.saveStageResultValues/updateStageResultValue`；产品 ▸ `saveProductResultValues/updateProductMetricValue`。
- 原料 + 检验 ▸ `api.process.saveRawMaterial/saveRawMaterialMetrics` ▸ `processRepository.saveTaskRawMaterial/saveTaskRawMaterialMetrics()`；目录 ▸ `listRawMaterialCatalog/listCatalogMetrics`。
- 数据质量旗标 ▸ `api.process.saveDataQualityFlag/listDataQualityFlags`。

#### 功能：录入助手（OCR / LLM 抽取 / 历史回填）
- OCR ▸ `api.ocr.extractFromImage` ▸ `'ocr:extractFromImage'`(ipc/ocr.ts) →（HTTP）`ml/server.py /ocr_extract`。
- LLM 文本抽取 ▸ `api.llmExtract.fromText` ▸ `'llmExtract:fromText'`(ipc/llm-extract.ts)（默认 local_only，出云需前端已确认 🌐）。
- 历史回填 ▸ `api.historian.queryTemporal` ▸ `historianImportService.queryTemporal()`。

#### 功能：工况事件录入
- 列/增/删 ▸ `api.event.list/create/delete` ▸ `'event:*'`(ipc/events.ts) ▸ `eventRepository.list/create/delete()` ▸ `process_events`（operator 跨任务改被 FORBIDDEN）。

#### 功能：周期关联 / 数值校验 / 原子保存
- 周期上下文 ▸ `api.cycle.getContext` ▸ `cycleRepository.getCycleContext()`。
- 合理性 ▸ `api.process.valueSanityCheck` ▸ `processRepository.valueSanityCheck()`（MAD 罕见值 + 数字换位）。
- 原子保存 ▸ `api.process.saveTaskDataAtomic` ▸ `processRepository.saveTaskDataAtomic()`（单事务）。
- 模板导入导出 ▸ `api.template.exportTaskData/importTaskData`。
- 提交审核 ▸ `api.task.transition` ▸ `taskStateMachine.transition()`；可选衡算 ▸ `api.graph.validateTaskBalance`。

---

## 3. 数据管理

### 3.1 数据网关（page-data-gateway.js）

> 历史数据离线导入（Excel/CSV）→ 稳态窗口识别 → 时滞配对 → 化验报告解析 → 相似工况检索。多 Tab。

<!-- fig:flow-historian -->
```mermaid
flowchart TB
  A["选文件 api.historian.pickFile<br/>预览 api.historian.previewFile ▸ previewFile"] --> B["配标签映射<br/>api.historian.upsertMapping/importMappingsCsv → historian_tag_mappings"]
  B --> C["导入 🔒 api.historian.importFile<br/>▸ historianImportService.importFile → historian_samples + _import_batches"]
  C --> D["未映射行补救 api.historian.reprocessUnmapped"]
  C --> E["稳态窗口识别 🔒 api.historian.detectWindows<br/>▸ detectSteadyWindows → steady_state_windows"]
  E --> F["人工确认窗口 🔒 api.historian.confirmWindows<br/>(可建任务/入训练池)"]
  C --> G["时滞配对 api.historian.previewLabelPairing<br/>→ commit 🔒 ▸ pairLabelsWithFeatures → label_pairings"]
  C --> H["违规回放 api.historian.replayViolations<br/>→ 建任务 api.historian.createViolationTask"]
```

#### 功能：文件导入
- 选/预览 ▸ `api.historian.pickFile/previewFile` ▸ `historianImportService.previewFile()`。
- 导入 🔒 ▸ `api.historian.importFile` ▸ `'historian:importFile'`(ipc/historian.ts) ▸ `historianImportService.importFile()` ▸ `historian_samples` + `historian_import_batches`。
- 批次管理 ▸ `api.historian.listBatches/deleteBatch` 🔒。
- 未映射补救 ▸ `api.historian.reprocessUnmapped` 🔒。

#### 功能：标签映射
- 列/增删 🔒 ▸ `api.historian.listMappings/upsertMapping/deleteMapping` ▸ `historianImportService.*` ▸ `historian_tag_mappings`。
- CSV 批量 🔒 ▸ `api.historian.importMappingsCsv`。

#### 功能：稳态窗口识别
- 识别 🔒 ▸ `api.historian.detectWindows` ▸ `historianImportService.detectSteadyWindows()` ▸ `steady_state_windows`。
- 列/确认/驳回 🔒 ▸ `api.historian.listWindows/confirmWindows/rejectWindow`。

#### 功能：时滞配对（多速率对齐）
- 预览 ▸ `api.historian.previewLabelPairing` ▸ `historianImportService.pairLabelsWithFeatures(preview)`。
- 提交 🔒 ▸ `api.historian.commitLabelPairing` ▸ `pairLabelsWithFeatures(commit)`（入 ML 训练池 + `label_pairings`，需 ML 在线）。
- 估算滞后 ▸ `api.historian.estimateResidence` ▸ `historianImportService.estimateResidenceTime()`。

#### 功能：化验报告（LIMS）解析

<!-- fig:flow-lab-report -->
```mermaid
flowchart TB
  A["建/选模板 api.labReport.listTemplates/upsertTemplate 🔒"] --> B["选化验文件 api.labReport.pickFile<br/>解析 api.labReport.parseFile ▸ labReportService.parseLabFile"]
  B --> C["套映射预览 api.labReport.applyAndPreview<br/>▸ labReportService.applyMapping (cell/header模式)"]
  C --> D{"写入目标"}
  D -->|写任务 🔒| E["api.labReport.writeToTask ▸ writeToTask<br/>(原料/工艺/产品三表命中)"]
  D -->|写历史库 🔒| F["api.labReport.writeToHistorian ▸ writeToHistorian<br/>→ historian_samples (INSERT OR IGNORE)"]
```

- 模板 🔒 ▸ `api.labReport.listTemplates/upsertTemplate/deleteTemplate` ▸ `'labReport:*'`(ipc/lab-report.ts) ▸ `labReportService.*` ▸ `lab_report_templates`。
- 解析/预览 ▸ `api.labReport.parseFile/applyAndPreview` ▸ `labReportService.parseLabFile/applyMapping()`。
- 写入 🔒 ▸ `api.labReport.writeToTask/writeToHistorian` ▸ `labReportService.writeToTask/writeToHistorian()`。

#### 功能：数据浏览 / 相似工况检索（G8）
- 浏览样本 ▸ `api.historian.listSampleFields/querySamples` ▸ `historianImportService.listSampleFields/querySamples()`。
- 找相似工况 ▸ `api.historian.findSimilarEpisodes` ▸ `historianImportService.findSimilarEpisodes()` →（HTTP）`ml/server.py /similar_episodes`（MASS 算法，需 ML 在线）。

---

## 4. 经验沉淀

### 4.1 经验中心（page-experience-center.js）
- 列/详情 ▸ `api.rule.listExpertExperiences/getExpertExperienceDetail` ▸ `'rule:*'` ▸ `ruleRepository.listExpertExperiences/getExpertExperienceDetail()` ▸ `expert_experiences`。
- 增/改 ▸ `api.rule.createExpertExperience/updateExpertExperience` ▸ `ruleRepository.createExpertExperience/updateExpertExperience()`。
- 用途：作为 Few-Shot 来源注入大模型提示。

### 4.2 案例复盘（page-case-review.js）
- 从任务建案例 ▸ `api.rule.createCaseReviewFromTask` ▸ `ruleRepository.createCaseReviewFromTask()` ▸ `case_reviews`。
- 列/详情/改 ▸ `api.rule.listCaseReviews/getCaseReviewDetail/updateCaseReview`。
- 标记黄金任务 ▸ `api.rule.markCaseAsGoldenTask` ▸ `ruleRepository.markCaseAsGoldenTask()`。

---

## 5. AI 与数据安全

### 5.1 提示词中心（page-prompt-center.js）
- 列模板/版本 ▸ `api.prompt.listTemplates/listVersions` ▸ `'prompt:*'`(ipc/prompt.ts) ▸ `promptTemplateRepository.*` ▸ `prompt_templates/_versions`。
- 版本详情/胜率 ▸ `api.prompt.getVersionDetail/getVersionWinRates`（A-B 胜率来自 `prompt_template_usages`）。
- 新建版本 ▸ `api.prompt.createVersion`；激活/回滚 ▸ `api.prompt.activateVersion/rollbackVersion`。

### 5.2 审计 / 脱敏中心（page-audit-center.js）

> 数据安全总控台：脱敏规则、策略模板激活、外发审计链、k-匿名、DP 预算、重识别风险、反哺语料、本地知识库。

<!-- fig:flow-desensitize -->
```mermaid
flowchart TB
  A["脱敏规则管理<br/>api.audit.listDesensitizationRules/createDesensitizationRule<br/>▸ auditRepository → desensitization_rules"] --> B["策略模板按任务类型激活<br/>api.audit.activateTemplateForTaskType ▸ strategy_template_activations"]
  B --> C["发送时管线消费(见发起分析)<br/>desensitizationPipeline.desensitize 五级匹配"]
  C --> D["外发审计链 api.audit.listExternalCallAudits<br/>+ 验链 api.audit.verifyChain ▸ auditRepository.verifyChain (哈希链)"]
  C --> E["隐私度量<br/>k匿名 computeKAnonymity / 重识别 computeReidentificationRisk<br/>/ DP预算 getDpBudget/setDpBudgetLimit"]
```

#### 功能：脱敏规则
- 列/增/改/删 ▸ `api.audit.listDesensitizationRules/createDesensitizationRule/updateDesensitizationRule/deleteDesensitizationRule`(🔒删) ▸ `auditRepository.*` ▸ `desensitization_rules`。

#### 功能：策略模板 + 按任务类型激活
- 列/建 ▸ `api.audit.listStrategyTemplates/createStrategyTemplate` ▸ `desensitization_strategy_templates`。
- 激活/取消 ▸ `api.audit.activateTemplateForTaskType/deactivateTemplateForTaskType` ▸ `auditRepository.activateTemplateForTaskType()` ▸ `strategy_template_activations`。

#### 功能：外发审计链 / 验链
- 列审计 ▸ `api.audit.listExternalCallAudits/getExternalCallAuditDetail` ▸ `external_call_audits`。
- 验哈希链 ▸ `api.audit.verifyChain` ▸ `auditRepository.verifyChain()`（防篡改）。
- 操作日志 ▸ `api.audit.listAuditLogs/listAuditLogsByTask`。

#### 功能：隐私度量（k-匿名 / 重识别 / DP 预算）
- k-匿名 ▸ `api.audit.computeKAnonymity` ▸ `desensitizationPipeline.computeKAnonymity()`。
- 重识别风险 ▸ `api.audit.computeReidentificationRisk` ▸ `desensitizationPipeline.computeReidentificationRisk()`。
- DP 预算 ▸ `api.audit.getDpBudget/setDpBudgetLimit/resetDpBudgetToday`。

#### 功能：反哺语料 / 本地知识库
- 语料列/统计/校验 ▸ `api.corpus.list/getStats/validate` ▸ `'corpus:*'`(ipc/phase8.ts) ▸ `distillationCorpusRepository.*` ▸ `distillation_corpus`。
- 导出 SFT/DPO ▸ `api.corpus.exportSFT/exportDPO`；改偏好 ▸ `api.corpus.updatePreference`。
- 知识库（永不出网）▸ `api.knowledge.listDocs/addDoc/deleteDoc` ▸ `localKnowledgeRepository.*` ▸ `local_knowledge_docs`。

#### 功能：字段分级矩阵
- 列/设/批量 ▸ `api.field.listAll/setClassification/batchSet` ▸ `'field:*'`(ipc/audit.ts) ▸ `auditRepository.upsertFieldClassification/batchUpsertFieldClassifications()` ▸ `field_classification`。
- 恢复审计 ▸ `api.field.listRestoreAuditLogs` ▸ `restore_audit_logs`。

### 5.3 ML 监控（page-ml-monitor.js）

> 模型生命周期总控：训练、版本、漂移、DAG 因果、增益矩阵、What-if、单调约束、主动采样、机理发现、EWMA 偏差校正。

<!-- fig:flow-ml-train -->
```mermaid
flowchart TB
  A["配置特征/标签 schema<br/>api.ml.setSchema ▸ mlBridgeService.setSchema → /set_schema"] --> B{"训练数据源"}
  B -->|归档任务| C["哨兵检查 api.ml.trainSentinelCheck<br/>→ 训练 🔒 api.ml.trainFromArchived ▸ trainFromSamples → /train"]
  B -->|Excel模板| D["api.ml.pickExcelFile → trainFromExcel → /train_from_excel"]
  C --> E["版本历史 api.ml.trainingVersions<br/>▸ mlBridgeService.trainingVersions"]
  E --> F["漂移检测 api.ml.driftStatus → /drift_status"]
  E --> G["性能报告 api.ml.getPerformanceReport<br/>+ 样本分层 api.ml.sampleClassStats"]
  A --> H["训练后清偏差 api.ml.clearBiasState<br/>▸ biasCorrectionService.clearBiasForTargets"]
```

#### 功能：Schema 配置 + 训练
- 配 schema ▸ `api.ml.setSchema` ▸ `'ml:setSchema'`(ipc/ml.ts) ▸ `mlBridgeService.setSchema()` →`/set_schema`（特征/标签/算法/灰箱基线/链式目标）。
- 哨兵检查 ▸ `api.ml.trainSentinelCheck`；从归档训练 🔒 ▸ `api.ml.trainFromArchived` ▸ `taskRepository.listArchivedTasks()` + `taskContextBuilder.build()` + `mlBridgeService.trainFromSamples()` →`/train`。
- 从 Excel 训练 ▸ `api.ml.pickExcelFile/trainFromExcel` →`/train_from_excel`；模板 ▸ `api.ml.exportTemplate`。
- 清数据 ▸ `api.ml.clearData` →`/clear_data`；训练状态 ▸ `api.ml.trainStatus`。

#### 功能：版本 / 漂移 / 性能
- 版本历史/快照 ▸ `api.ml.trainingVersions/getVersionSnapshot` ▸ `mlBridgeService.trainingVersions/getVersionSnapshot()`。
- 漂移 ▸ `api.ml.driftStatus` ▸ `mlBridgeService.driftStatus()` →`/drift_status`。
- 性能报告/样本分层 ▸ `api.ml.getPerformanceReport/sampleClassStats` ▸ `recommendationRepository.getSampleClassStats()`。
- 特征血缘 ▸ `api.ml.getFeatureLineage` ▸ `feature_lineage`。

#### 功能：因果与解释（DAG / BBN / 增益矩阵 / What-if）
- DAG ▸ `api.ml.dagStatus/dagAnalysis` ▸ `mlBridgeService.dagAnalysis()` →`/dag_analysis`（PC 算法，200+ 样本解锁）。
- BBN 边 ▸ `api.ml.getCausalEdges/updateBbn` ▸ `causal_edges`。
- 增益矩阵 ▸ `api.ml.computeGainMatrix`（中心差分 ∂target/∂param，ephemeral）。
- What-if ▸ `api.ml.whatIfSweep/whatIfPoint`（响应曲线/联动预测，ephemeral，用 `mlBridgeService.predictEphemeral()` 不污染基线）。
- 反向反推 ▸ `api.ml.reverseInfer` ▸ `mlBridgeService.reverseInfer()` →`/reverse_infer`。

#### 功能：主动采样 / 机理发现 / 偏差校正 / 分群
- 主动采样 ▸ `api.ml.suggestSampling` ▸ `mlBridgeService.suggestSampling()` →`/suggest_sampling`（GP-EI/纯探索）。
- 机理发现 ▸ `api.ml.discoverCorrelations` ▸ `mlBridgeService.discoverCorrelations()` →`/discover_correlations`（SINDy，100+ 样本）。
- EWMA 偏差校正 ▸ `api.ml.getBiasState/clearBiasState` ▸ `biasCorrectionService.getBiasState/clearBiasForTargets()` ▸ `pred_bias_state`。
- 分群信息 ▸ `api.ml.clusterInfo` →`/cluster_info`。

#### 功能：ML 服务运维
- 健康/重启 ▸ `api.ml.health/restart` ▸ `mlBridgeService.isHealthy()`。
- Python 路径 ▸ `api.ml.getPythonPath/setPythonPath`；打包 exe ▸ `api.ml.getBundleStatus/buildExe`。
- RAG 索引 ▸ `api.rag.status/rebuild` ▸ `ruleDistillationService.getStatus/rebuildIndex()`。

---

## 6. 系统维护

### 6.1 备份恢复（page-backup.js）

<!-- fig:flow-backup -->
```mermaid
flowchart TB
  A["设统一备份口令 api.backup.setPassword<br/>(safeStorage AES-256-GCM 落盘)"] --> B["创建加密备份 api.backup.createWithStored<br/>▸ backupService → 加密快照文件"]
  B --> C["备份历史 api.backup.listHistory<br/>+ 归档状态 api.backup.getArchiveStatus"]
  C --> D["恢复 🔒 api.backup.restore<br/>▸ backupService.restore (capToken 二次验证)"]
```

- 口令 ▸ `api.backup.hasPassword/setPassword`（safeStorage 加密）。
- 备份 ▸ `api.backup.createWithStored` ▸ `'backup:*'`(ipc/system.ts) ▸ `backupService`；验证 ▸ `api.backup.verify`。
- 恢复 🔒 ▸ `api.backup.restore`；历史/归档状态 ▸ `api.backup.listHistory/getArchiveStatus`。
- 目录选择 ▸ `api.setting.selectDirectory`。

### 6.2 系统设置（page-settings.js）

> 多 Tab 总控：模型 Provider、路由模式、行业包、训练沙箱、许可证、用户管理、系统体检、更新、ML 运行时。

#### 功能：AI 路由模式（三模式）
- 读/改 ▸ `api.routing.getConfig/setConfig` ▸ `'routing:*'`(ipc/phase8.ts) ▸ `routingPolicyRepository.getConfig/setConfig()` ▸ `ai_routing_config`。
- 编排器状态 ▸ `api.orchestrator.getStatus` ▸ `aiOrchestratorService.getStatus()`。

#### 功能：模型配置（多模型派发）
- 列/增删 ▸ `api.model.listConfigs/upsertConfig/deleteConfig` ▸ `settingsRepository.*ModelConfig()` ▸ `model_configs`。
- （Provider 详细配置在子页 page-model-config，见 §7.1）。

#### 功能：行业包（G0）导入导出
- 导出 ▸ `api.pack.export` ▸ `'pack:export'`(ipc/industry-pack.ts) ▸ `industryPackService.exportPack()`（`.cgpack` + SHA256）。
- 选/预览 ▸ `api.pack.selectAndPreview`；导入 🔒(op=pack.import) ▸ `api.pack.import` ▸ `industryPackService.importPack()`。

#### 功能：训练沙箱（H6）
- 状态 ▸ `api.sandbox.getStatus`；进入 ▸ `api.sandbox.enter`（重启切 userData，强制 local_only）。
- 退出 🔒(op=sandbox.wipe 清空时) ▸ `api.sandbox.exit` ▸ `'sandbox:*'`(ipc/sandbox.ts)。

#### 功能：用户管理（管理员）
- 列/建/改 ▸ `api.auth.listUsers/createUser/updateUser` ▸ `'auth:*'`(ipc/auth.ts) ▸ `userRepository.*` ▸ `users`（Argon2id 口令）。
- 重置口令/启停 ▸ `api.auth.resetPassword/setUserActive`。

#### 功能：系统体检（H7）/ 更新 / ML 运行时
- 体检/修复 ▸ `api.health.runCheck/fix` ▸ `'health:*'`(ipc/health.ts)。
- 离线更新 ▸ `api.update.getVersion/verify/apply/rollback/listHistory` ▸ `offline-update-service`（Ed25519 验签）。
- ML 运行时 ▸ `api.ml.getBundleStatus/buildExe/setPythonPath`；语料统计 ▸ `api.corpus.getStats`。

---

## 7. 从设置/任务进入的子页

### 7.1 模型配置（page-model-config.js）
- Provider 列/存/删 ▸ `api.model.listProviders/saveProvider/deleteProvider` ▸ `'model:*'`(ipc/model.ts) ▸ `modelConfigService.*`（API key 经 safeStorage 加密）。
- 设默认 ▸ `api.model.setDefaultProvider`；测连通 ▸ `api.model.testConnection` ▸ `modelConfigService.testConnection()`。
- 本地模型探活 ▸ `api.local.ping` ▸ `localModelHealthService.ping()`。
- 微调热插拔验证 ▸ `api.finetune.verifyHotswap` ▸ `aiOrchestratorService.getFinetuneInfo()`。
- 重置预设 ▸ `api.model.resetProviders` ▸ `modelConfigService.resetToPresets()`。

### 7.2 许可证（page-license-center.js）
- 状态/指纹 ▸ `api.license.getStatus/getMachineFingerprint` ▸ `'auth:getLicenseStatus'`(ipc/auth.ts) ▸ `licenseService`（Ed25519 验签）。
- 导入/吊销 ▸ `api.license.import/revoke` ▸ `licenseService.importLicense/revoke()`。

### 7.3 模型结果 / CDP（page-model-results.js）
- 列结果 ▸ `api.model.listResults` ▸ `taskRepository.listTaskModelResults()`。
- 多模型派发 ▸ `api.model.dispatch` ▸ `multiModelDispatchService.dispatch()`。
- 渲染提示词 ▸ `api.prompt.renderTemplate` ▸ `promptRenderingService.renderTemplate()`。
- CDP 导入导出 ▸ `api.cdp.import/export` ▸ `cdpExportService.*`。

### 7.4 上下文视图（page-context-view.js）
- 建六层包 ▸ `api.context.build` ▸ `'context:build'` ▸ `taskContextBuilder.build()`。
- 脱敏管线预览 ▸ `api.desensitization.pipelineProcess` ▸ `desensitizationPipeline.desensitize()`。

---

## 8. 全功能 → 后端方法 速查表（method-level index）

> 一行一功能：菜单/页面 → 功能 → 入口 API → IPC 通道 → 关键 Service/Repository 方法 → 主要数据表。

| 页面 | 功能 | api 入口 | IPC 通道 | 关键后端方法 | 表 |
|------|------|----------|----------|--------------|-----|
| 任务中心 | 新建任务 | task.create | task:create | taskRepository.createTask | analysis_tasks |
| 任务中心 | 克隆任务 | task.clone | task:clone | taskRepository.cloneTask | analysis_tasks |
| 任务中心 | 发起分析 | model.enqueue | model:enqueue | externalModelCallService.callExternalModel | recommendations |
| 任务中心 | 路由预览 | orchestrator.preview | orchestrator:preview | aiOrchestratorService.decide | ai_routing_config |
| 任务中心 | ML 预测查看 | ml.getPrediction | ml:getPrediction | processRepository.getMLPrediction | ml_prediction_results |
| 任务中心 | k-匿名 | audit.computeKAnonymity | audit:computeKAnonymity | desensitizationPipeline.computeKAnonymity | task_field_mappings |
| 任务中心 | 离线导出 | cdp.export | cdp:export | cdpExportService.exportTaskToPath | task_export_logs |
| 任务中心 | 离线导入结果 | task.receiveOfflineResult | task:receiveOfflineResult | recommendationRepository.saveRecommendations | recommendations |
| 任务中心 | 复盘/经验草稿 | loop.* | loop:* | closedLoopService.* | expert_experiences |
| 任务中心 | 状态流转 | task.transition | task:transition | taskStateMachine.transition | analysis_tasks |
| 任务中心 | 彻底删除 | task.deleteWithCascade | task:deleteWithCascade | taskRepository.deleteTaskWithCascade | (级联) |
| 任务中心 | 导出报告 | report.exportPdf/Doc | report:export* | pdfkit / _buildReportHtml | — |
| 数据编辑器 | 导图谱子图 | process.importSubgraph | process:importSubgraph | processRepository (事务) | task_* 六层 |
| 数据编辑器 | 存工艺指标 | process.saveMetricValues | process:saveMetricValues | processRepository.saveTaskProcessMetricValues | task_process_metric_values |
| 数据编辑器 | 原料+检验 | process.saveRawMaterial(Metrics) | process:saveRawMaterial* | processRepository.saveTaskRawMaterial* | task_raw_materials |
| 数据编辑器 | 原子保存 | process.saveTaskDataAtomic | process:saveTaskDataAtomic | processRepository.saveTaskDataAtomic | task_* 六层 |
| 数据编辑器 | OCR 录入 | ocr.extractFromImage | ocr:extractFromImage | ml/server.py /ocr_extract | — |
| 数据编辑器 | LLM 抽取 | llmExtract.fromText | llmExtract:fromText | llmExtractService | — |
| 数据编辑器 | 工况事件 | event.create | event:create | eventRepository.create | process_events |
| 数据编辑器 | 衡算校验 | graph.validateTaskBalance | graph:validateTaskBalance | graphRagService.validateTaskBalance | task_data_quality_flags |
| 工艺图谱 | 节点 CRUD | graph.addNode 等 | graph:addNode 等 | graphRepository.addNode | cp_graph_nodes |
| 工艺图谱 | 边 CRUD | graph.addEdge 等 | graph:addEdge 等 | graphRepository.addEdge | cp_graph_edges |
| 工艺图谱 | 绑测点 | graph.bindMetric | graph:bindMetric | graphRepository.bindMetric | cp_graph_node_metrics |
| 工艺图谱 | 字段字典 | dict.upsertField | dict:upsertField | graphRepository.upsertField | field_dictionary |
| 工艺图谱 | 子图提取 | graph.getSubgraph | graph:getSubgraph | graphRepository.getSubgraph (CTE) | cp_graph_* |
| 工艺图谱 | 物理验证 | graph.validatePhysics | graph:validatePhysics | graphRagService.runValidationPreview | — |
| 工艺图谱 | 物性关联式 | prop.upsertCorrelation | prop:upsertCorrelation | property_correlations repo | property_correlations |
| 工艺图谱 | DXF 导入 | blueprint.commitDxfImport | blueprint:commitDxfImport | graphRepository.batchCommitDxf | cp_graph_* |
| 决策中心 | 列建议 | recommendation.listByTask | recommendation:listByTask | recommendationRepository.listRecommendationsByTask | recommendations |
| 决策中心 | 采纳/驳回 | recommendation.decide | recommendation:decide | recommendationRepository.decideRecommendation | recommendations |
| 决策中心 | BBN 更新 | (驳回触发) | ml:updateBbn | mlBridgeService.updateBbn | causal_edges |
| 决策中心 | DPO 采集 | dpo.judgeAndStore | dpo:judgeAndStore | dpoJudgeService.judgeAndStore | distillation_corpus |
| 决策中心 | 模型血缘 | lineage.getByTask | lineage:getByTask | aiInferenceLineageRepository.getByTask | ai_inference_lineage |
| 反馈中心 | 保存反馈 | recommendation.saveFeedback | recommendation:saveFeedback | recommendationRepository.saveExecutionFeedback | execution_feedbacks |
| 反馈中心 | 黄金批次 | goldenBatch.pin/unpin | goldenBatch:pin/unpin | goldenBatchRepository | golden_batches |
| 规则中心 | 约束规则 | rule.createConstraintRule | rule:createConstraintRule | ruleRepository.createConstraintRule | constraint_rules |
| 规则中心 | 草稿规则确认 | rule.confirmDraftRule | rule:confirmDraftRule | ruleRepository.confirmDraftRule | constraint_rules |
| 规则中心 | 物理极值 | industrialLimits.upsert | industrialLimits:upsert | industrialLimitsRepository.upsertLimit | industrial_limits |
| 数据网关 | 历史导入 | historian.importFile | historian:importFile | historianImportService.importFile | historian_samples |
| 数据网关 | 稳态窗口 | historian.detectWindows | historian:detectWindows | historianImportService.detectSteadyWindows | steady_state_windows |
| 数据网关 | 时滞配对 | historian.commitLabelPairing | historian:commitLabelPairing | historianImportService.pairLabelsWithFeatures | label_pairings |
| 数据网关 | 化验写入 | labReport.writeToTask | labReport:writeToTask | labReportService.writeToTask | task_*/historian_samples |
| 数据网关 | 相似工况 | historian.findSimilarEpisodes | historian:findSimilarEpisodes | ml/server.py /similar_episodes | historian_samples |
| 经验中心 | 专家经验 | rule.createExpertExperience | rule:createExpertExperience | ruleRepository.createExpertExperience | expert_experiences |
| 案例复盘 | 建案例 | rule.createCaseReviewFromTask | rule:createCaseReviewFromTask | ruleRepository.createCaseReviewFromTask | case_reviews |
| 提示词中心 | 版本激活 | prompt.activateVersion | prompt:activateVersion | promptTemplateRepository | prompt_template_versions |
| 审计/脱敏 | 脱敏规则 | audit.createDesensitizationRule | audit:createDesensitizationRule | auditRepository.createDesensitizationRule | desensitization_rules |
| 审计/脱敏 | 模板激活 | audit.activateTemplateForTaskType | audit:activateTemplateForTaskType | auditRepository.activateTemplateForTaskType | strategy_template_activations |
| 审计/脱敏 | 验链 | audit.verifyChain | audit:verifyChain | auditRepository.verifyChain | audit_logs |
| 审计/脱敏 | 反哺语料 | corpus.list/exportSFT | corpus:* | distillationCorpusRepository.* | distillation_corpus |
| 审计/脱敏 | 知识库 | knowledge.addDoc | knowledge:addDoc | localKnowledgeRepository.addDoc | local_knowledge_docs |
| ML 监控 | 配 schema | ml.setSchema | ml:setSchema | mlBridgeService.setSchema | — |
| ML 监控 | 训练 | ml.trainFromArchived | ml:trainFromArchived | mlBridgeService.trainFromSamples | — |
| ML 监控 | 漂移 | ml.driftStatus | ml:driftStatus | mlBridgeService.driftStatus | — |
| ML 监控 | DAG 因果 | ml.dagAnalysis | ml:dagAnalysis | mlBridgeService.dagAnalysis | causal_edges |
| ML 监控 | What-if | ml.whatIfSweep/Point | ml:whatIf* | mlBridgeService.predictEphemeral | — |
| ML 监控 | 主动采样 | ml.suggestSampling | ml:suggestSampling | mlBridgeService.suggestSampling | — |
| ML 监控 | 机理发现 | ml.discoverCorrelations | ml:discoverCorrelations | mlBridgeService.discoverCorrelations | — |
| 备份恢复 | 备份 | backup.createWithStored | backup:createWithStored | backupService | — |
| 备份恢复 | 恢复 | backup.restore | backup:restore | backupService.restore | (全库) |
| 系统设置 | 路由模式 | routing.setConfig | routing:setConfig | routingPolicyRepository.setConfig | ai_routing_config |
| 系统设置 | 行业包导入 | pack.import | pack:import | industryPackService.importPack | (多表) |
| 系统设置 | 训练沙箱 | sandbox.enter/exit | sandbox:* | sandbox-mode.ts | — |
| 系统设置 | 用户管理 | auth.createUser | auth:createUser | userRepository | users |
| 系统设置 | 系统体检 | health.runCheck | health:runCheck | (健康检查集) | — |
| 模型配置 | Provider | model.saveProvider | model:saveProvider | modelConfigService.saveProvider | (safeStorage) |
| 模型配置 | 测连通 | model.testConnection | model:testConnection | modelConfigService.testConnection | — |
| 许可证 | 导入 | license.import | auth:importLicense | licenseService.importLicense | — |

---

> **结语**：本文档以「菜单→功能→逐步流程→方法级链路」组织，覆盖 18 个页面的全部功能。配合 [SYSTEM_BLUEPRINT.md](SYSTEM_BLUEPRINT.md)（看系统怎么搭）一起读：本文件回答「**点哪儿、走几步、每步谁在后台干活**」，架构图回答「**整体怎么分层、数据怎么流**」。
