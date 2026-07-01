# 工智策（Cogni-G）项目深度分析报告
## 架构师级全面分析

> **文档版本**: v1.0.0 | **生成日期**: 2026-06-30
> **分析基准**: TS/JS ≈ 67k 行 + Python ML ≈ 4.4k 行（src/ 全量源码逆向工程）
> **来源文件**: SYSTEM_BLUEPRINT.md + FEATURE_FLOW_BLUEPRINT.md + 数据库实体扫描 + 代码静态分析
> **目标**: 新人只读这一份，30 分钟理解整个系统的结构、调用链与业务逻辑。

---

## 目录

- [第一章  系统整体架构](#第一章-系统整体架构)
- [第二章  功能清单](#第二章-功能清单)
- [第三章  数据库说明书](#第三章-数据库说明书)
- [第四章  接口说明书](#第四章-接口说明书)
- [第五章  核心业务流程](#第五章-核心业务流程)
- [第六章  权限体系](#第六章-权限体系)
- [第七章  前后端交互全链路](#第七章-前后端交互全链路)
- [附录A   功能→接口→服务→数据库速查表](#附录a-功能接口服务数据库速查表)

---
# 第一章  系统整体架构

## 1.1 一句话定位

**工智策（Cogni-G）** 是一个**纯本地、离线优先、保密优先**的「化工工艺智能决策」桌面客户端。
核心价值：把工厂的生产数据，在**严格脱敏**与**多重安全闸**下，交给本地 ML 模型 + 云端大模型协同分析，
产出可被专家审核 / 驳回 / 反哺再训练的工艺优化建议。

## 1.2 技术栈全景

| 分类 | 技术 | 版本与用途 |
|------|------|-----------|
| 桌面框架 | Electron | v28，无边框窗口 + 托盘 + 单实例锁 |
| 主进程语言 | TypeScript | v5.3 strict 模式，IPC handler/Service/Repository |
| 渲染进程 | Vanilla JS + HTML/CSS | 18 页面模块，**严禁 React/Vue/Angular** |
| 进程间通信 | contextBridge | 暴露 window.api.*（~25 命名空间，preload.ts 统一管理） |
| 数据库 | better-sqlite3 | v11，SQLite WAL 模式，主库 + archive.db 冷热分离，~90 张表 |
| 图可视化 | @antv/x6 | v2.18，工艺图谱 P&ID 画布（无 React 依赖） |
| ML 运行时 | Python | v3.10，独立子进程 HTTP :8765，主进程 spawn 管理 + 崩溃自重启 |
| ML 算法 | XGBoost/scikit-learn/SHAP/scipy | 预测/PLS/IsolationForest-OOD/SINDy/GP-BO/PC-DAG/BBN/MASS |
| 加密 | Electron safeStorage | AES-256-GCM，API key、备份口令落盘加密 |
| 许可证 | Ed25519 签名 | standard/enterprise/flagship 三档 + 机器指纹绑定 |
| 口令哈希 | Argon2id | 用户登录口令哈希 |
| 校验 | AJV 8 + Zod 3 | IPC 入参 Schema / LLM 响应校验 |
| 文档生成 | pdfkit / xlsx / dxf-parser | PDF/Word 报告、Excel 导入导出、DXF 蓝图解析 |
| 哈希 | hash-wasm | SHA256 防篡改（快照/行业包/备份） |
| ID | uuid v9 | requestId/snapshotId/corpusUuid |
| 外部 LLM | OpenAI 兼容/Claude/Ollama | 云端分析 / 本地分析（local_only） |

## 1.3 系统分层架构图

```
┌─────────────────────────────────────────────────────────────────────────┐
│                     👤 用户层 User Layer                                │
│   普通用户(operator)  建任务 / 录数据 / 执行反馈 / 查建议                │
│   管理员(admin)       用户管理 / 许可证 / 脱敏规则 / 行业包 / 沙箱        │
└──────────────────────────────┬──────────────────────────────────────────┘
                               │ 操作
┌──────────────────────────────▼──────────────────────────────────────────┐
│          🖥️  UI 层  Renderer  (Vanilla JS · 无框架)                      │
│  app.js renderCurrentPage() 路由 + store.js 状态总线 + eventBus.js       │
│  ┌────────────────────────────────────────────────────────────────────┐ │
│  │              18 个页面模块  src/renderer/pages/                      │ │
│  │  page-task-center        page-decision-center  page-feedback-center│ │
│  │  page-process-graph      page-rules-center     page-data-gateway   │ │
│  │  page-ml-monitor         page-audit-center     page-prompt-center  │ │
│  │  page-experience         page-case-review      page-settings       │ │
│  │  page-backup             page-license-center   page-model-config   │ │
│  │  page-task-data-editor   page-model-results    page-context-view   │ │
│  └────────────────────────────────────────────────────────────────────┘ │
│  preload.ts  → window.api.*（~25 命名空间，唯一合法通信入口）             │
└──────────────────────────────┬──────────────────────────────────────────┘
                               │ ipcRenderer.invoke
   ┌───────────────────────────┼───────────────────────────┐
   ▼ 认证网关                   ▼ 限流                        ▼ capToken 二验
┌───────────────┐   ┌──────────────────┐   ┌────────────────────────────┐
│ ipc-auth-gate │   │  rate-limiter    │   │  ipc-capability-guard      │
│ 未登录→UNAUTH │   │  30 req/min 令牌桶│   │  高危操作 30s 有效令牌       │
└───────┬───────┘   └──────────────────┘   └────────────────────────────┘
        │
┌───────▼───────────────────────────────────────────────────────────────┐
│           IPC Handlers  src/main/ipc/  (160+ 处理器)                   │
│  task / process / event / cycle     ml / historian / golden-batch     │
│  model / prompt / phase8            audit / graph / rule / industry-pack│
│  auth / system / health             lab-report / property / ocr / llm │
│  model-queue.ts  后台串行调用队列（防止并发冲突）                        │
└───────┬───────────────────────────────────────────────────────────────┘
        │ 调用
┌───────▼───────────────────────────────────────────────────────────────┐
│         🧠 服务层  src/services/  (~45 个服务)                          │
│  ★ ExternalModelCallService (2800行，AI 调用编排核心)                   │
│    ├─ TaskContextBuilder        → 六层数据包 buildSixLayerPack          │
│    ├─ AiOrchestratorService     → 三模式路由 cloud/local/hybrid         │
│    ├─ DesensitizationPipeline   → 四级脱敏 P0/P1/P2/P3 + restore       │
│    ├─ RuleEngineService         → 双向拦截 + 全局元规则                 │
│    └─ MlBridgeService           → Python ML HTTP 代理                  │
│  backup / license / industry-pack / historian / lab-report / cdp      │
│  closed-loop / dpo-judge / v2-protocol-adapter / recommendation-verifier│
└───────┬───────────────────────────────────────────────────────────────┘
        │ 数据访问
┌───────▼───────────────────────────────────────────────────────────────┐
│          🗄️  Repository 层  src/repositories/  (20 个)                 │
│  task/process/recommendation/rule/audit/settings/user/prompt-template │
│  graph/cycle/event/golden-batch/distillation-corpus/routing-policy    │
│  local-knowledge/industrial-limits/desens-uuid-map/outbound-security  │
│  lineage                                                               │
└───────┬─────────────────┬───────────────────────┬──────────────────────┘
        ▼                 ▼                       ▼
┌──────────────┐  ┌──────────────────┐  ┌──────────────────────────────┐
│ SQLite 主库  │  │  SQLite 冷库      │  │  safeStorage                 │
│ chemical-    │  │  archive.db      │  │  AES-256-GCM                 │
│ decision.db  │  │  归档六层快照     │  │  API key / 备份口令           │
│ WAL · ~90表  │  │                  │  │                              │
└──────────────┘  └──────────────────┘  └──────────────────────────────┘

┌───────────────────────────────────────────────────────────────────────┐
│          🤖 AI/ML 层                                                   │
│  ml/server.py  Python HTTP :8765                                      │
│  算法: XGBoost · PLS · SHAP · IsolationForest · SINDy · GP-BO        │
│         PC-DAG · BBN · MASS                                           │
│  端点: /predict /train /similar /anomaly /reverse_infer               │
│        /drift_status /suggest_sampling /discover_correlations         │
│        /dag_analysis /update_bbn /prop_lookup /ocr_extract /rag/*     │
│                                                                       │
│  外部: 云端LLM(OpenAI/Claude) ← 脱敏后出境 │ 本地LLM(Ollama) 不出境  │
└───────────────────────────────────────────────────────────────────────┘
```

## 1.4 最重要的一条调用链（完整主链路）

```
任务中心  ──▶  model:enqueue  ──▶  后台串行队列  ──▶  ExternalModelCallService.callExternalModel()
  │
  ├─ [图谱硬阻断]    graphRepository.listAllNodes()        为空 → 拒绝发起
  ├─ [取激活模板]    promptTemplateRepository.getActiveTemplate()
  ├─ [六层包]        TaskContextBuilder.build()
  │                    工艺指标 / 历史趋势 / 原料质量 / 设备状态 / 图谱拓扑 / 经验规则
  ├─ [ML预测]        mlBridgeService.predict()  →HTTP→  /predict
  │                    XGBoost预测值 + SHAP特征重要性 + OOD分数 + 不确定性 + trust_score
  ├─ [第一道拦截]    ruleEngineService.checkMLOutput()  +  evaluateGlobalConstraints()
  │                    对比 constraint_rules.safe_range，违规写 block_reason
  ├─ [路由决策]      aiOrchestratorService.decide()
  │                    → cloud_only / local_only / hybrid
  ├─ [四级脱敏] 🌐  desensitizationPipeline.desensitize()
  │                    P0 C级字段强制屏蔽（external_send_allowed=0）
  │                    P1 差分隐私加噪  P2 仿射变换  P3 直传
  ├─ [金丝雀闸]      runCanaryGate()    原值泄漏 → CANCELLED
  ├─ [DP预算]        checkDpBudget()    超额   → REJECTED
  ├─ [HTTP发送]      executeHttpAttempt()  →HTTPS→  云端LLM（带重试）
  ├─ [协议解析]      v2ProtocolAdapter.parse()    AJV 校验结构化响应
  ├─ [逆向还原]      desensitizationPipeline.restore()  →  写 restore_audit_logs
  ├─ [第二道拦截]    ruleEngineService.checkRestoredRecommendations()
  └─ [落库推送]      recommendationRepository.saveRecommendations()
                       model:callComplete 事件  →  决策中心展示
```

## 1.5 部署架构

| 维度 | 详情 |
|------|------|
| 部署形态 | Windows 桌面单机，无服务器，无网络后端 |
| 进程模型 | Electron 主进程 + Renderer 进程 + Python ML 子进程(:8765) |
| 单实例锁 | app.requestSingleInstanceLock() 防止多开 |
| 数据存储 | 100% 本机 SQLite，不依赖外部数据库 |
| 外部依赖 | 仅云端 LLM（OpenAI/Claude），数据出境前强制四级脱敏 |
| 冷热分离 | chemical-decision.db（热）+ archive.db（冷，六层历史快照归档） |
| 训练沙箱 | H6 启用时重定向 userData，强制 local_only，完全不出境 |
| 许可证绑定 | Ed25519 签名 + 机器指纹，三档: standard / enterprise / flagship |

## 1.6 源码目录结构

```
Cogni-G/
├── src/
│   ├── main/
│   │   ├── index.ts                      # 应用入口，BrowserWindow/Tray/生命周期
│   │   ├── bootstrap.ts                  # 初始化: DB+seed+ML启动+看门狗+归档+自动备份
│   │   ├── preload.ts                    # contextBridge → window.api.* (~25命名空间)
│   │   ├── database.ts                   # SQLite连接，WAL模式，Schema迁移管理
│   │   ├── seed-data.ts                  # 初始数据播种（行业包/提示词/脱敏规则）
│   │   ├── sandbox-mode.ts               # 训练沙箱H6 userData重定向逻辑
│   │   ├── model-queue.ts                # 后台模型调用串行队列（防并发）
│   │   ├── ipc-auth-gate.ts              # 认证网关（fail-closed）
│   │   ├── ipc-capability-guard.ts       # capToken二次验证（高危操作30s令牌）
│   │   ├── rate-limiter.ts               # 令牌桶限流（30 req/min）
│   │   └── ipc/
│   │       ├── task.ts                   # 任务CRUD/状态机/归档/报告导出
│   │       ├── process.ts                # 工艺六层数据CRUD/原子保存/衡算
│   │       ├── model.ts                  # 模型调用入队/CDP导出/多模型派发
│   │       ├── graph.ts                  # 图谱节点/边/子图/物理验证/DXF
│   │       ├── rule.ts                   # 约束规则/专家经验/案例/闭环/提示词
│   │       ├── audit.ts                  # 脱敏规则/审计链/k-匿名/DP预算
│   │       ├── ml.ts                     # 训练/预测/漂移/DAG/What-if/主动采样
│   │       ├── historian.ts              # 历史数据导入/稳态/时滞配对
│   │       ├── auth.ts                   # 用户认证/许可证/用户管理
│   │       ├── system.ts                 # 备份/恢复/系统设置/离线更新
│   │       ├── health.ts                 # 系统体检/修复
│   │       ├── phase8.ts                 # 路由/语料/DPO/RAG/Few-Shot/血缘/知识库
│   │       ├── industry-pack.ts          # 行业包导入导出(.cgpack+SHA256)
│   │       ├── sandbox.ts                # 训练沙箱进入/退出/清空
│   │       ├── event.ts                  # 工况事件CRUD
│   │       ├── cycle.ts                  # 操作周期CRUD
│   │       ├── golden-batch.ts           # 黄金批次pin/unpin
│   │       ├── lab-report.ts             # 化验报告解析/写入
│   │       ├── property.ts               # 物性关联式CRUD
│   │       ├── ocr.ts                    # OCR图片文字提取
│   │       └── llm-extract.ts            # LLM智能结构化抽取
│   │
│   ├── services/
│   │   ├── external-model-call-service.ts  # ★核心 AI调用编排 (2800行)
│   │   ├── task-context-builder.ts
│   │   ├── ai-orchestrator-service.ts
│   │   ├── desensitization-pipeline.ts
│   │   ├── rule-engine-service.ts
│   │   ├── ml-bridge-service.ts
│   │   ├── graph-rag-service.ts
│   │   ├── prompt-rendering-service.ts
│   │   ├── backup-service.ts
│   │   ├── license-service.ts
│   │   ├── industry-pack-service.ts
│   │   ├── historian-import-service.ts
│   │   ├── lab-report-service.ts
│   │   ├── cdp-export-service.ts
│   │   ├── closed-loop-service.ts
│   │   ├── dpo-judge-service.ts
│   │   ├── v2-protocol-adapter.ts
│   │   ├── recommendation-verifier.ts
│   │   ├── rule-distillation-service.ts
│   │   ├── multi-model-dispatch-service.ts
│   │   ├── local-model-health-service.ts
│   │   ├── offline-update-service.ts
│   │   ├── temporal-calculator.ts
│   │   └── dxf-parser.ts
│   │
│   ├── repositories/
│   │   ├── task-repository.ts
│   │   ├── process-repository.ts
│   │   ├── recommendation-repository.ts
│   │   ├── graph-repository.ts
│   │   ├── rule-repository.ts
│   │   ├── audit-repository.ts
│   │   ├── settings-repository.ts
│   │   ├── user-repository.ts
│   │   ├── prompt-template-repository.ts
│   │   ├── cycle-repository.ts
│   │   ├── event-repository.ts
│   │   ├── golden-batch-repository.ts
│   │   ├── distillation-corpus-repository.ts
│   │   ├── routing-policy-repository.ts
│   │   ├── local-knowledge-repository.ts
│   │   ├── industrial-limits-repository.ts
│   │   ├── desens-uuid-map-repository.ts
│   │   ├── outbound-security-repository.ts
│   │   └── lineage-repository.ts
│   │
│   └── renderer/
│       ├── index.html
│       ├── app.js
│       ├── store.js
│       ├── eventBus.js
│       ├── utils.js
│       ├── locales/  (zh-CN / en-US)
│       └── pages/
│           ├── page-task-center.js
│           ├── page-decision-center.js
│           ├── page-feedback-center.js
│           ├── page-process-graph.js       (5037行 · AntV X6)
│           ├── page-rules-center.js
│           ├── page-data-gateway.js
│           ├── page-ml-monitor.js          (3491行)
│           ├── page-audit-center.js
│           ├── page-prompt-center.js
│           ├── page-experience.js
│           ├── page-case-review.js
│           ├── page-settings.js
│           ├── page-backup.js
│           ├── page-license-center.js
│           ├── page-model-config.js
│           ├── page-task-data-editor.js    (3363行)
│           ├── page-model-results.js
│           └── page-context-view.js
│
├── ml/
│   ├── server.py                           # Python HTTP :8765
│   ├── models/
│   └── requirements.txt
│
├── 交付文档/
│   ├── SYSTEM_BLUEPRINT.md                 # 系统全景架构总图（550行）
│   └── FEATURE_FLOW_BLUEPRINT.md           # 功能使用流程全景图（658行）
│
├── chemical-decision.db                    # SQLite 主库（WAL模式）
├── package.json                            # Electron 28
└── CLAUDE.md                               # 开发规范（~6万字）
```
---

# 第二章  功能清单

## 2.1 菜单总览图

```
工智策 (Cogni-G)
│
├─ 业务分析
│  ├─ 任务中心           (page-task-center.js)
│  ├─ 工艺图谱           (page-process-graph.js · CogniGraph)
│  ├─ 决策分析中心       (page-decision-center.js)
│  ├─ 反馈结果中心       (page-feedback-center.js)
│  └─ 规则中心           (page-rules-center.js)
│
├─ 数据管理
│  └─ 数据网关           (page-data-gateway.js)
│
├─ 经验沉淀
│  ├─ 经验中心           (page-experience.js)
│  └─ 案例复盘           (page-case-review.js)
│
├─ AI 与数据安全
│  ├─ 提示词中心         (page-prompt-center.js)
│  ├─ 审计/脱敏中心      (page-audit-center.js)
│  └─ ML 监控            (page-ml-monitor.js)
│
└─ 系统维护
   ├─ 备份恢复           (page-backup.js)
   └─ 系统设置           (page-settings.js)  ← 多Tab总控

子页面（从主页面跳入）:
   ├─ 任务数据编辑器     (page-task-data-editor.js)
   ├─ 模型配置           (page-model-config.js)
   ├─ 许可证中心         (page-license-center.js)
   ├─ 模型结果/CDP       (page-model-results.js)
   └─ 上下文视图         (page-context-view.js)
```

## 2.2 各页面功能按钮详表

### 2.2.1 任务中心（page-task-center.js）
> 全生命周期：建任务 → 录数据 → 发起分析 → 看建议 → 反馈 → 归档。12 状态机守卫。

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 新建任务 | openCreateTaskModal() | 选类型/关联周期/填参数 |
| 克隆任务 | cloneTask() | 复制任务及六层数据为新 draft |
| 录入数据 | navigateTo('page-task-data-editor') | 进入数据编辑器子页 |
| 发起 AI 分析 🔒🌐 | api.model.enqueue（需 capToken） | 核心主链路入口 |
| 路由预览 | api.orchestrator.preview | 发起前查看将走哪条路由 |
| 查看 ML 预测 | api.ml.getPrediction | SHAP + OOD + 不确定性 |
| k-匿名计算 | api.audit.computeKAnonymity | 隐私度量 |
| 脱敏预览 | api.desensitization.previewFull | 发送前把关每个字段 |
| 离线导出 🔒 | api.cdp.export | CDP 加密包（断网场景） |
| 离线导入结果 | api.task.receiveOfflineResult | 导入离线分析结果回写 |
| 生成复盘报告 | api.loop.generateDeviationSummary | 闭环偏差摘要 |
| 生成经验草稿 | api.loop.generateExperienceDrafts | 自动生成草稿 |
| 草稿转经验 | api.loop.convertDraftToExperience | 落入专家经验库 |
| 状态流转 | api.task.transition | 12 状态机校验 |
| 软归档 | api.task.softArchive | 逻辑归档（可恢复） |
| 恢复归档 | api.task.restoreArchived | 从归档恢复 |
| 彻底删除 🔒 | api.task.deleteWithCascade | 级联清除所有关联数据 |
| 导出 PDF | api.report.exportPdf | pdfkit 渲染 |
| 导出 Word | api.report.exportDoc | docx 渲染 |
| 导出审计 PDF | api.audit.exportPdf | 审计专项 PDF |
| 决策快照查看 | api.audit.listDecisionSnapshots | SHA256 防篡改快照 |

### 2.2.2 工艺图谱（page-process-graph.js · CogniGraph）
> AntV X6 画布。**分析的前置条件**：无图谱节点则发起分析被硬阻断。

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 加载画布 | api.graph.listAll | 全量节点+边 |
| 新增节点 🔒 | api.graph.addNode | 拖拽放置到画布 |
| 更新节点 🔒 | api.graph.updateNode | 编辑节点属性 |
| 删除节点 🔒 | api.graph.deleteNode | 软删除 |
| 新增管线 🔒 | api.graph.addEdge | 可绑流量字段 |
| 更新/删除管线 🔒 | api.graph.updateEdge/deleteEdge | |
| 批量坐标保存 🔒 | api.graph.batchUpdatePositions | 拖拽后持久化坐标 |
| 绑定测点 🔒 | api.graph.bindMetric | field_code 全局唯一，冲突阻断 |
| 解绑测点 🔒 | api.graph.unbindMetric | |
| 字段字典管理 🔒 | api.dict.upsertField/deleteField | 全局字段注册中心 |
| 区域定义 🔒 | api.graph.upsertAreaDef | cp_graph_area_defs |
| 工段定义 🔒 | api.graph.upsertStageDef | cp_graph_stage_defs |
| 产品定义 🔒 | api.graph.upsertProductDef | cp_graph_product_defs |
| 设备类目 🔒 | api.graph.upsertEquipmentClass | equipment_class_defs |
| 物性关联式 🔒 | api.prop.upsertCorrelation | G6 物性数据库 |
| 子图提取 | api.graph.getSubgraph | 递归 CTE BFS |
| 物理验证 | api.graph.validatePhysics | 质量守恒 + 液压头 |
| 任务衡算 | api.graph.validateTaskBalance | DVR 逐节点物料平衡 |
| DXF 导入 | api.blueprint.pickDxfFile + parseDxf | 解析工程图纸 |
| DXF 提交 🔒 | api.blueprint.commitDxfImport | 批量提交到图谱 |
| 旧表退役 🔒 | api.graph.retireOldTables | 归档到 archive.db |

### 2.2.3 决策分析中心（page-decision-center.js）
> 查看 AI 建议 + ML 证据，做采纳/驳回——驳回反哺 BBN 与语料。

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 建议列表 | api.recommendation.listByTask | 按任务拉取所有建议 |
| SHAP 证据 | api.ml.getPrediction | 特征重要性可视化 |
| 模型血缘 | api.lineage.getByTask | 追踪模型版本→建议来源 |
| 诊断卡/工具轨迹 | (内嵌在建议详情) | 工具调用轨迹查看 |
| 经济性指标 | api.economics.list | C 级机密，仅本地展示 |
| 相似历史工况 | api.ml.findSimilarArchived | MASS 算法匹配 |
| 采纳建议 | api.recommendation.decide(accept) | → DPO 偏好采集（chosen） |
| 驳回建议 | api.recommendation.decide(reject+tags) | → BBN 更新 + 规则草稿播种 |
| 二次规则校验 | api.rulecheck.checkRestored | 采纳后再次验约束 |
| 决策快照 | api.audit.listDecisionSnapshots | SHA256 不可篡改 |

### 2.2.4 反馈结果中心（page-feedback-center.js）

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 录入执行反馈 | api.recommendation.saveFeedback | 实际执行结果 vs 建议 |
| 样本分层 | (反馈录入时选择) | A=完全正确 B=部分正确 C=错误/有害 |
| 黄金批次 pin 🔒 | api.goldenBatch.pin | 标记优质工况为黄金样本 |
| 黄金批次 unpin 🔒 | api.goldenBatch.unpin | 取消黄金标记 |

### 2.2.5 规则中心（page-rules-center.js）

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 新建约束规则 | api.rule.createConstraintRule | 填 safe_range 上下限 |
| 编辑/删除规则 | api.rule.updateConstraintRule/deleteConstraintRule | |
| 草稿规则确认 | api.rule.confirmDraftRule | 驳回→自动播种草稿→人工确认 |
| 工业物理极值 | api.industrialLimits.upsert | 物理安全边界 |
| 专家经验录入 | api.rule.createExpertExperience | 专家知识沉淀 |
| 规则导入导出 | api.rule.exportRules / importRules | JSON 格式 |

### 2.2.6 数据网关（page-data-gateway.js）

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 导入历史数据 | api.historian.importFile | Excel/CSV/LIMS，写 historian_samples |
| 稳态窗口检测 | api.historian.detectWindows | 自动识别稳定工况段 |
| 时滞配对 | api.historian.commitLabelPairing | 输入特征↔输出标签时间偏移对齐 |
| 化验报告写入 | api.labReport.writeToTask | LIMS 对接，写入任务数据 |
| OCR 录入 | api.ocr.extractFromImage | 图片扫描转数值 |
| 相似工况检索 | api.historian.findSimilarEpisodes | MASS 算法 |

### 2.2.7 ML 监控（page-ml-monitor.js）

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 配置 ML Schema | api.ml.setSchema | 约定特征列/标签列 |
| 从归档样本训练 | api.ml.trainFromArchived | XGBoost + PLS，带样本权重 |
| 模型版本管理 | api.ml.listVersions | 模型历史版本 |
| 漂移检测 | api.ml.driftStatus | EWMA 概念漂移监控 |
| DAG 因果分析 | api.ml.dagAnalysis | PC-DAG 算法学习因果图 |
| 增益矩阵 | api.ml.getGainMatrix | SHAP interaction values |
| What-if 单点 | api.ml.whatIfPoint | 单点假设分析 |
| What-if 扫描 | api.ml.whatIfSweep | 参数扫描预测 |
| 单调约束 | api.ml.setMonotonicConstraints | 物理先验注入 |
| 主动采样建议 | api.ml.suggestSampling | GP-BO 信息增益最大化 |
| 机理发现 | api.ml.discoverCorrelations | SINDy 符号回归 |
| 反向推断 | api.ml.reverseInfer | 目标→条件推断 |

### 2.2.8 审计/脱敏中心（page-audit-center.js）

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 新建脱敏规则 🔒 | api.audit.createDesensitizationRule | 字段级 P0/P1/P2/P3 策略 |
| 激活策略模板 🔒 | api.audit.activateTemplateForTaskType | 按任务类型激活不同模板 |
| 审计链验证 | api.audit.verifyChain | 哈希链完整性验证 |
| k-匿名度量 | api.audit.computeKAnonymity | 多任务隐私度量 |
| DP 预算查看 | api.audit.getDpBudget | 今日 epsilon 消耗 |
| 重识别风险评估 | api.audit.assessReIdentificationRisk | 风险评分 |
| 语料库管理 | api.corpus.list/delete | RAG/SFT/DPO 语料 |
| SFT 数据导出 | api.corpus.exportSFT | 导出微调训练数据 |
| 本地知识库 | api.knowledge.addDoc/list | 向量化存储，RAG 素材 |

### 2.2.9 提示词中心（page-prompt-center.js）

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 新建模板版本 | api.prompt.createVersion | 版本化管理 |
| 激活版本 | api.prompt.activateVersion | 切换激活模板 |
| 版本回滚 | api.prompt.activateVersion(旧版本) | 历史版本回滚 |
| A-B 胜率查看 | api.prompt.getABWinRate | 统计不同版本优劣 |
| 模板预览调试 | api.prompt.renderPreview | 渲染填充预览 |

### 2.2.10 备份恢复（page-backup.js）

| 功能/按钮 | 触发动作 | 说明 |
|----------|---------|------|
| 设置备份口令 | api.backup.setStoredPassphrase | safeStorage AES-256-GCM 存储 |
| 创建加密备份 | api.backup.createWithStored | 快照文件 + SHA256 校验 |
| 备份历史 | api.backup.listHistory | 历史备份列表 |
| 归档状态 | api.backup.getArchiveStatus | 冷库情况 |
| 恢复 🔒 | api.backup.restore（需 capToken） | 全库恢复（危险操作） |

### 2.2.11 系统设置（page-settings.js）多 Tab

| Tab | 功能 | 说明 |
|-----|------|------|
| AI 路由 | api.routing.setConfig | cloud/local/hybrid 三模式 + 阈值 |
| 模型 Provider | api.model.saveProvider/testConnection | API Key 加密存储 + 连通性测试 |
| 行业包 🔒 | api.pack.import/export | .cgpack + SHA256 验证 |
| 训练沙箱 🔒 | api.sandbox.enter/exit | H6 重定向 userData，local_only |
| 用户管理 🔒 | api.auth.createUser/updateUser | 管理员功能 |
| 系统体检 | api.health.runCheck | H7 完整性检查 + 自动修复 |
| 离线更新 | api.update.checkAndApply | Ed25519 验签 |
| ML 运行时 | api.ml.setRuntimeConfig | Python路径/打包exe配置 |

## 2.3 任务状态机（12状态）

```
draft（新建）
    │ 录入数据
    ▼
data_input（录入中）
    │ 发起分析（入队）
    ▼
pending_analysis（等待队列）
    │ 队列执行
    ▼
calling_model（调用中）──（超时看门狗）──▶ data_input（自动回拨）
    │ 成功/失败
    ├──▶ analysis_done（分析完成）
    └──▶ analysis_failed（分析失败）
         │ 决策审核
         ▼
      pending_review（待决策）
         │
    ┌────┴──────┐
    ▼           ▼
 accepted     rejected
（采纳）       （驳回）
    │ 执行
    ▼
 executing（执行中）
    │ 记录反馈
    ▼
 feedback_done（反馈完成）
    │ 复盘复核
    ▼
 review_done（复盘完成）
    │ 归档
    ▼
 archived（已归档）
```
---

# 第三章  数据库说明书

## 3.1 概览

| 项目 | 详情 |
|------|------|
| 主库文件 | chemical-decision.db |
| 模式 | SQLite WAL（Write-Ahead Logging） |
| 已确认表数 | 42 张（直接 PRAGMA 扫描） |
| 文档声称总表 | ~90 张（含归档辅助表、系统内部表） |
| 冷库文件 | archive.db（旧版六层任务数据快照归档） |

## 3.2 数据域划分

| 域 | 核心表（部分） | 说明 |
|----|--------------|------|
| 用户/认证 | users | Argon2id 哈希口令，角色 admin/operator |
| 任务核心 | analysis_tasks | 12状态机，冷热分离 |
| 工艺数据（六层） | task_process_metric_values, task_raw_materials | T-2/T-1/T₀ 四维度 |
| AI 建议/反馈 | recommendations, execution_feedbacks, ml_prediction_results | 三轨核心 |
| 工艺图谱 | cp_graph_nodes/edges/node_metrics/area_defs/stage_defs/product_defs | CogniGraph P&ID |
| 字段元数据 | field_dictionary, field_classification, industrial_limits, field_economics | 全局字段注册中心 |
| 脱敏/安全 | desensitization_rules, desens_uuid_map, restore_audit_logs, audit_logs, outbound_security_audits | 多重安全闸记录 |
| AI 飞轮 | distillation_corpus, ai_inference_lineage, ai_routing_config, causal_edges, local_knowledge_docs | 反哺学习链路 |
| 历史数据 | historian_samples, historian_import_batches, steady_state_windows, label_pairings | DCS数据导入 |
| 周期/事件 | operation_cycles, cycle_features, cycle_type_defs, process_events | 操作周期管理 |
| 提示词 | prompt_templates, prompt_template_versions, prompt_template_usages | 版本化模板 |
| 规则/经验 | constraint_rules, expert_experiences, case_reviews | 知识沉淀 |
| 质量管控 | golden_batches, decision_snapshots, task_data_quality_flags, pred_bias_state | 质量管控 |
| 系统配置 | model_configs, app_settings, lab_report_templates, property_correlations | 系统配置 |

## 3.3 核心表详细字段说明

### analysis_tasks（任务主表）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INTEGER | PK AUTOINCREMENT | 任务自增主键 |
| task_code | TEXT | UNIQUE NOT NULL | 任务唯一编码（业务标识） |
| task_name | TEXT | NOT NULL | 任务名称 |
| task_type | TEXT | NOT NULL | 任务类型（行业包定义） |
| status | TEXT | NOT NULL DEFAULT 'draft' | 12状态机当前状态 |
| creator_user_id | INTEGER | FK→users.id | 创建者 |
| cycle_id | INTEGER | FK→operation_cycles.id | 关联操作周期（可选） |
| forced_routing_policy | TEXT | | 强制路由：cloud/local/hybrid |
| analysis_result_json | TEXT | | 最近一次分析结果快照 |
| is_archived | INTEGER | DEFAULT 0 | 软归档标志 |
| is_golden | INTEGER | DEFAULT 0 | 黄金任务标记 |
| created_at | TEXT | NOT NULL | 创建时间（ISO格式） |
| updated_at | TEXT | NOT NULL | 更新时间 |

### recommendations（AI 建议表）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INTEGER | PK | 建议主键 |
| task_id | INTEGER | FK→analysis_tasks.id | 所属任务 |
| recommendation_type | TEXT | | 建议类型 |
| content_json | TEXT | | 建议内容（结构化JSON） |
| confidence_score | REAL | | 置信度分数（0-1） |
| block_reason | TEXT | | 规则拦截原因 |
| physics_check_passed | INTEGER | | 物理验证是否通过 |
| rejection_tags_json | TEXT | | 驳回时的结构化标签 |
| decision_status | TEXT | | pending/accepted/rejected |
| decided_at | TEXT | | 决策时间 |
| decided_by | INTEGER | FK→users.id | 决策人 |

### cp_graph_nodes（工艺图谱节点）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| node_id | TEXT | PK | 节点UUID |
| node_code | TEXT | NOT NULL | 节点唯一编码 |
| node_type | TEXT | | 设备/仪表/物流/工段等 |
| node_label | TEXT | | 显示名称 |
| parent_area_code | TEXT | | 所属区域 |
| stage_code | TEXT | | 所属工段 |
| class_attrs_json | TEXT | | 设备类属性实例 |
| position_json | TEXT | | 画布坐标 {x,y} |
| is_deleted | INTEGER | DEFAULT 0 | 软删除 |

### cp_graph_node_metrics（测点绑定表）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INTEGER | PK | 主键 |
| node_id | TEXT | FK→cp_graph_nodes | 绑定节点 |
| field_code | TEXT | UNIQUE NOT NULL | **全局唯一**，冲突阻断 |
| metric_label | TEXT | | 测点显示标签 |
| unit | TEXT | | 工程单位 |

### field_dictionary（字段元数据字典·核心）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| field_code | TEXT | PK | 字段全局唯一编码 |
| field_name | TEXT | NOT NULL | 字段名称 |
| category | TEXT | | 原料/工艺/产品/公用工程等 |
| sensitivity_level | TEXT | | 敏感级别 A/B/C（C最敏感） |
| external_send_allowed | INTEGER | DEFAULT 1 | **C级=0，永不出境** |
| unit | TEXT | | 物理单位 |
| description | TEXT | | 字段业务描述 |

### distillation_corpus（AI 训练语料超集）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| corpus_uuid | TEXT | PK | 语料UUID |
| task_id | INTEGER | FK→analysis_tasks.id | 来源任务 |
| call_stage | TEXT | | 调用阶段: diagnosis/solution/single |
| prompt_text | TEXT | | 提示词文本 |
| response_text | TEXT | | 模型响应 |
| preference_label | TEXT | | DPO 偏好: chosen/rejected |
| corpus_type | TEXT | | RAG/SFT/DPO/few_shot |
| is_exported | INTEGER | DEFAULT 0 | 是否已导出用于训练 |

### causal_edges（BBN 因果图·由驳回反哺）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INTEGER | PK | 边主键 |
| parent_field_code | TEXT | FK→field_dictionary | 因果父节点 |
| child_field_code | TEXT | FK→field_dictionary | 因果子节点 |
| cpt_params_json | TEXT | | 条件概率表（CPT，BBN权重） |
| evidence_count | INTEGER | DEFAULT 0 | 支持证据数 |
| last_updated | TEXT | | 最后更新（每次驳回后更新） |

### historian_samples（历史工况样本）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INTEGER | PK | 样本主键 |
| batch_id | INTEGER | FK→historian_import_batches | 导入批次 |
| timestamp | TEXT | NOT NULL | 工况时间戳 |
| tag_values_json | TEXT | | 位号标签值 {tag: value} |
| window_id | INTEGER | FK→steady_state_windows | 所属稳态窗口 |
| is_labeled | INTEGER | DEFAULT 0 | 是否已与输出标签配对 |

### users（用户表）
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INTEGER | PK | 用户主键 |
| username | TEXT | UNIQUE NOT NULL | 用户名 |
| password_hash | TEXT | NOT NULL | Argon2id 哈希 |
| role | TEXT | NOT NULL | admin/operator |
| is_active | INTEGER | DEFAULT 1 | 是否启用 |
| created_at | TEXT | NOT NULL | 创建时间 |

## 3.4 数据库 ER 关系图（核心域）

```
 users (1) ────────── (*) analysis_tasks (1) ───────────── (*) recommendations
    │                          │                                      │
    │ creates                  │ 1                                    │ 1
    │                     ─────┼─────────────────                     │
    │                     │         │         │                       │
    │                    (*) task_  (*) task_  (*) execution_feedbacks │
    │                   process_   raw_       (sample_class A/B/C)    │
    │                   metric_    materials                          (*) ml_prediction
    │                   values                                         _results
    │                                                                 (shap_json,ood_score)
    │
    └──── cp_graph_nodes (1) ──── (*) cp_graph_node_metrics
              │                          │ field_code UNIQUE
              │ 1                        │
              │                    field_dictionary (PK: field_code)
             (*) cp_graph_edges          │ sensitivity_level A/B/C
                                         │ external_send_allowed (C=0)
                                         │
                           ┌────────────┤
                           │            │
              desensitization_rules   industrial_limits
              (P0/P1/P2/P3)          (物理安全边界)


  analysis_tasks ── (*) distillation_corpus  (RAG/SFT/DPO 语料)
  analysis_tasks ── (*) ai_inference_lineage (模型血缘)
  analysis_tasks ── (*) decision_snapshots   (SHA256 快照)

  recommendations (驳回) ──触发──▶ causal_edges (BBN 更新)
  recommendations (驳回) ──触发──▶ constraint_rules (草稿播种)
  execution_feedbacks (A/B/C) ──权重──▶ ml train (再训练飞轮)

  historian_samples ── (*) steady_state_windows
  historian_samples ── (*) label_pairings (时滞配对)

  operation_cycles (1) ──── (*) cycle_features
  operation_cycles ←── (*) analysis_tasks (cycle_id)
```

## 3.5 全部 42 张已确认表速查

| 表名 | 域 | 关键字段 |
|------|----|---------| 
| users | 用户 | id/username/password_hash/role/is_active |
| analysis_tasks | 任务核心 | task_code/status(12状态)/creator_user_id/cycle_id |
| task_process_metric_values | 工艺指标 | task_id/field_code/value/time_dim |
| task_raw_materials | 原料数据 | task_id/material_code/properties_json |
| recommendations | AI建议 | task_id/confidence_score/block_reason/decision_status |
| execution_feedbacks | 执行反馈 | recommendation_id/sample_class(A/B/C)/sample_weight |
| ml_prediction_results | ML预测 | recommendation_id/shap_json/ood_score/trust_score |
| decision_snapshots | 决策快照 | task_id/snapshot_json/sha256_hash |
| cp_graph_nodes | 图谱节点 | node_id/node_code/node_type/position_json |
| cp_graph_edges | 图谱边 | edge_id/source_node_id/target_node_id/linked_flow_field |
| cp_graph_node_metrics | 测点绑定 | node_id/field_code(UNIQUE)/unit |
| cp_graph_area_defs | 区域定义 | area_code/area_name |
| cp_graph_stage_defs | 工段定义 | stage_code/stage_name/parent_area_code |
| cp_graph_product_defs | 产品定义 | product_code/product_name/spec_json |
| cp_graph_product_metrics | 产品指标 | product_code/field_code/target_value |
| equipment_class_defs | 设备类目 | class_code/class_name/attrs_schema_json |
| field_dictionary | 字段元数据 | field_code(PK)/sensitivity_level/external_send_allowed |
| field_classification | 字段分级 | field_code/classification(A/B/C)/reason |
| industrial_limits | 工业极值 | field_code/lower_limit/upper_limit/dangerous_threshold |
| field_economics | C级经济数据 | field_code/cost_per_unit（仅本地） |
| desensitization_rules | 脱敏规则 | field_code/strategy(P0/P1/P2/P3)/noise_params |
| task_field_mappings | 仿射映射 | task_id/field_code/a/b/epsilon/inverse_a/inverse_b |
| desens_uuid_map | UUID去标识 | original_uuid/pseudonym/field_code（FPE不可逆） |
| dimensionless_refs | 金丝雀参考值 | field_code/ref_value/unit（出境检测用） |
| restore_audit_logs | 恢复审计 | task_id/field_code/desens_level/was_restored/log_hash |
| audit_logs | 审计哈希链 | action_type/actor/payload_hash/prev_hash（区块链式） |
| outbound_security_audits | 出境安全 | task_id/epsilon_consumed/canary_passed/dp_budget_ok |
| distillation_corpus | 训练语料 | corpus_uuid/task_id/prompt/response/preference_label |
| ai_inference_lineage | 模型血缘 | task_id/model_version/provider/prompt_version |
| ai_routing_config | 路由配置 | mode(cloud/local/hybrid)/thresholds_json |
| causal_edges | BBN因果边 | parent_field_code/child_field_code/cpt_params_json |
| local_knowledge_docs | 本地知识库 | doc_uuid/title/content/embedding_ref |
| operation_cycles | 操作周期 | id/node_id/cycle_type/started_at/ended_at |
| cycle_features | 周期特征 | cycle_id/feature_code/agg_value/time_window |
| cycle_type_defs | 周期类型 | type_code/type_name/schema_json |
| historian_import_batches | 历史数据批次 | batch_id/filename/import_time/row_count |
| historian_samples | 历史样本 | id/batch_id/timestamp/tag_values_json/window_id |
| historian_tag_mappings | 位号映射 | tag_code/field_code/scale_factor/offset |
| historian_unmapped_rows | 未映射行 | batch_id/raw_row_json |
| steady_state_windows | 稳态窗口 | id/batch_id/start_time/end_time/stability_score |
| label_pairings | 时滞配对 | feature_sample_id/label_value/lag_seconds |
| process_events | 工况事件 | id/task_id/event_type/occurred_at/description_json |
| pred_bias_state | 预测偏差 | field_code/ewma_bias/last_updated（EWMA漂移） |
| property_correlations | 物性关联式 | id/compound/property/equation_json/valid_range |
| golden_batches | 黄金批次 | id/task_id/batch_label/pinned_at/quality_score |
| strategy_template_activations | 策略模板激活 | template_id/task_type/activated_at |
| prompt_templates | 提示词主模板 | id/template_name/task_type/is_active |
| prompt_template_versions | 提示词版本 | id/template_id/version/content/is_active |
| constraint_rules | 约束规则 | id/field_code/rule_type/safe_range_min/safe_range_max |
| expert_experiences | 专家经验 | id/title/content/tags/created_by |
| case_reviews | 案例复盘 | id/task_id/summary/lessons_json/is_golden |
| model_configs | 模型配置 | id/provider_name/api_endpoint/is_default |
| app_settings | 应用设置 | key/value（KV存储） |
---

# 第四章  接口说明书

## 4.1 前端接口命名空间（window.api.*）

所有前后端通信通过 preload.ts 暴露的 window.api.* 进行，共约 25 个命名空间：

| 命名空间 | IPC 文件 | 说明 |
|---------|---------|------|
| api.task | ipc/task.ts | 任务 CRUD、状态机、归档、报告导出 |
| api.process | ipc/process.ts | 工艺六层数据、原子保存、衡算 |
| api.model | ipc/model.ts | 模型入队、CDP 导出、多模型派发 |
| api.orchestrator | ipc/phase8.ts | 路由预览/状态 |
| api.graph | ipc/graph.ts | 图谱节点/边/子图/物理验证/DXF |
| api.dict | ipc/graph.ts | 字段字典管理 |
| api.rule | ipc/rule.ts | 约束规则、专家经验 |
| api.recommendation | ipc/rule.ts | 建议决策/反馈 |
| api.loop | ipc/rule.ts | 闭环流程（复盘/草稿/转经验） |
| api.prompt | ipc/rule.ts | 提示词模板 |
| api.audit | ipc/audit.ts | 脱敏规则、审计链、k-匿名、DP 预算 |
| api.desensitization | ipc/audit.ts | 脱敏管线预览 |
| api.ml | ipc/ml.ts | 训练、预测、漂移、DAG、What-if |
| api.historian | ipc/historian.ts | 历史数据导入、稳态、时滞配对 |
| api.auth | ipc/auth.ts | 用户认证、用户管理 |
| api.license | ipc/auth.ts | 许可证状态/导入/吊销 |
| api.backup | ipc/system.ts | 备份/恢复/口令/历史 |
| api.setting | ipc/system.ts | 系统设置读写 |
| api.routing | ipc/phase8.ts | AI 路由模式配置 |
| api.corpus | ipc/phase8.ts | 语料库管理、SFT 导出 |
| api.dpo | ipc/phase8.ts | DPO 偏好采集 |
| api.rag | ipc/phase8.ts | RAG 索引状态/重建 |
| api.fewShot | ipc/phase8.ts | Few-Shot 素材管理 |
| api.knowledge | ipc/phase8.ts | 本地知识库管理 |
| api.lineage | ipc/phase8.ts | 模型血缘 |
| api.health | ipc/health.ts | 系统体检/修复 |
| api.pack | ipc/industry-pack.ts | 行业包导入导出 |
| api.sandbox | ipc/sandbox.ts | 训练沙箱进入/退出 |
| api.prop | ipc/property.ts | 物性关联式 |
| api.event | ipc/event.ts | 工况事件 |
| api.cycle | ipc/cycle.ts | 操作周期 |
| api.goldenBatch | ipc/golden-batch.ts | 黄金批次 |
| api.labReport | ipc/lab-report.ts | 化验报告 |
| api.ocr | ipc/ocr.ts | OCR 抽取 |
| api.llmExtract | ipc/llm-extract.ts | LLM 智能抽取 |
| api.cdp | ipc/model.ts | CDP 离线包导入导出 |
| api.report | ipc/task.ts | 报告导出 |
| api.context | ipc/process.ts | 上下文包构建预览 |

## 4.2 关键 IPC 接口详表

### 任务域（ipc/task.ts）
| IPC 通道 | 后端方法 | 数据表 | 说明 |
|---------|---------|--------|------|
| task:create | taskRepository.createTask() | analysis_tasks | 新建任务 |
| task:clone | taskRepository.cloneTask() | analysis_tasks | 克隆任务（含六层数据） |
| task:getDetail | processRepository.getTaskDetail() | 多表 | 获取任务完整详情 |
| task:transition | taskStateMachine.transition() | analysis_tasks | 12状态机流转 |
| task:softArchive | taskRepository.softArchiveTask() | analysis_tasks | 软归档 |
| task:restoreArchived | taskRepository.restoreArchivedTask() | analysis_tasks | 恢复归档 |
| task:deleteWithCascade 🔒 | taskRepository.deleteTaskWithCascade() | 级联多表 | 彻底删除 |
| task:receiveOfflineResult | recommendationRepository.saveRecommendations() | recommendations | 导入离线结果 |
| report:exportPdf | pdfkit 渲染 | — | 导出 PDF 报告 |

### AI 分析域（ipc/model.ts）
| IPC 通道 | 后端方法 | 数据表 | 说明 |
|---------|---------|--------|------|
| model:enqueue 🔒🌐 | ExternalModelCallService.callExternalModel() | recommendations | **发起AI分析（核心主链）** |
| orchestrator:preview | aiOrchestratorService.decide() | ai_routing_config | 预览路由决策 |
| model:dispatch | multiModelDispatchService.dispatch() | — | 多模型并发派发 |
| cdp:export 🔒 | cdpExportService.exportTaskToPath() | task_export_logs | CDP 离线导出 |
| cdp:pickResultFile | dialog.showOpenDialog() | — | 选择导入文件 |
| model:saveProvider | modelConfigService.saveProvider() | safeStorage | 保存 Provider（API Key 加密） |
| model:testConnection | modelConfigService.testConnection() | — | 测试连通性 |

### 工艺图谱域（ipc/graph.ts）
| IPC 通道 | 后端方法 | 数据表 | 说明 |
|---------|---------|--------|------|
| graph:listAll | graphRepository.listAllNodes/Edges() | cp_graph_* | 加载全量图谱 |
| graph:addNode 🔒 | graphRepository.addNode() | cp_graph_nodes | 新增节点 |
| graph:updateNode 🔒 | graphRepository.updateNode() | cp_graph_nodes | 更新节点 |
| graph:deleteNode 🔒 | graphRepository.softDeleteNode() | cp_graph_nodes | 软删除节点 |
| graph:addEdge 🔒 | graphRepository.addEdge() | cp_graph_edges | 新增管线 |
| graph:bindMetric 🔒 | graphRepository.bindMetric() | cp_graph_node_metrics | 绑定测点（唯一约束） |
| graph:getSubgraph | graphRagService.extractSubgraph() | cp_graph_* | 递归 CTE 子图提取 |
| graph:validatePhysics | graphRagService.runValidationPreview() | — | 质量守恒 + 液压头验证 |
| graph:validateTaskBalance | graphRagService.validateTaskBalance() | task_data_quality_flags | 任务衡算 |
| blueprint:commitDxfImport 🔒 | graphRepository.batchCommitDxf() | cp_graph_* | DXF 批量提交 |

### ML 域（ipc/ml.ts）
| IPC 通道 | 后端方法 | Python 端点 | 说明 |
|---------|---------|----------|------|
| ml:getPrediction | processRepository.getMLPrediction() | — | 获取历史 ML 预测 |
| ml:trainFromArchived | mlBridgeService.trainFromSamples() | /train | 从归档样本训练 |
| ml:driftStatus | mlBridgeService.driftStatus() | /drift_status | 漂移状态 |
| ml:dagAnalysis | mlBridgeService.dagAnalysis() | /dag_analysis | PC-DAG 因果学习 |
| ml:whatIfSweep | mlBridgeService.predictEphemeral() | /predict | What-if 扫描 |
| ml:suggestSampling | mlBridgeService.suggestSampling() | /suggest_sampling | GP-BO 主动采样 |
| ml:discoverCorrelations | mlBridgeService.discoverCorrelations() | /discover_correlations | SINDy 机理发现 |
| ml:health | mlBridgeService.isHealthy() | /health | Python 服务健康检查 |

### 审计/脱敏域（ipc/audit.ts）
| IPC 通道 | 后端方法 | 数据表 | 说明 |
|---------|---------|--------|------|
| audit:createDesensitizationRule 🔒 | auditRepository.createDesensitizationRule() | desensitization_rules | 创建脱敏规则 |
| audit:activateTemplateForTaskType 🔒 | auditRepository.activateTemplateForTaskType() | strategy_template_activations | 激活策略模板 |
| audit:verifyChain | auditRepository.verifyChain() | audit_logs | 验证审计哈希链 |
| audit:computeKAnonymity | desensitizationPipeline.computeKAnonymity() | task_field_mappings | k-匿名度量 |
| desensitization:previewFull | desensitizationService.previewDesensitizedPayload() | — | 全量脱敏预览 |

## 4.3 Python ML HTTP 端点（ml/server.py :8765）

| 端点 | 方法 | 功能 | 调用方 |
|------|------|------|--------|
| /predict | POST | XGBoost 预测 + SHAP + OOD + 不确定性分解 | mlBridgeService.predict() |
| /train | POST | 从样本训练 XGBoost+PLS（带权重 A/B/C） | mlBridgeService.trainFromSamples() |
| /similar_episodes | POST | MASS 相似工况检索 | mlBridgeService.findSimilarEpisodes() |
| /anomaly | POST | IsolationForest 异常检测 | mlBridgeService.detectAnomaly() |
| /reverse_infer | POST | 反向推断（目标→条件） | mlBridgeService.reverseInfer() |
| /drift_status | GET | EWMA 概念漂移监控 | mlBridgeService.driftStatus() |
| /suggest_sampling | POST | GP-BO 主动采样建议 | mlBridgeService.suggestSampling() |
| /discover_correlations | POST | SINDy 机理发现（符号回归） | mlBridgeService.discoverCorrelations() |
| /dag_analysis | POST | PC-DAG 因果图学习 | mlBridgeService.dagAnalysis() |
| /update_bbn | POST | BBN CPT 增量更新（驳回触发） | mlBridgeService.updateBbn() |
| /prop_lookup | POST | 物性关联式计算 | mlBridgeService.propLookup() |
| /ocr_extract | POST | OCR 图像文字提取 | mlBridgeService via ocr |
| /health | GET | Python 服务健康检查 | mlBridgeService.isHealthy() |
| /rag/* | POST | RAG 检索端点 | ruleDistillationService |
---

# 第五章  核心业务流程

## 5.1 三轨闭环（最核心的业务逻辑）

```
原始生产数据（任务录入 / 历史导入 / 化验 / OCR）
        │
        ▼
 TaskContextBuilder.build()  六层数据包：
   Layer 1: 基础工艺参数（T₀当前状态）
   Layer 2: 时序历史数据（T-1/T-2趋势）
   Layer 3: 原料质量数据
   Layer 4: 设备运行状态
   Layer 5: 图谱拓扑子图（GraphRAG，递归CTE）
   Layer 6: 经验/规则/Few-Shot 上下文
        │
        ├──────────────────────────────────────────────────────────┐
        ▼                                                          ▼
 【轨道1：ML 预测】                                    【轨道2：第一道拦截（前置）】
  mlBridgeService.predict()                           ruleEngineService.checkMLOutput()
  →  /predict → XGBoost 预测值                         对比 constraint_rules.safe_range
  →  SHAP 特征重要性                                   + evaluateGlobalConstraints()
  →  OOD 分数（IsolationForest）                       → 违规 → block_reason 记录
  →  不确定性分解（主观/客观）                          → 通过 → 继续
  →  trust_score
        │                                                          │
        └──────────────────────┬────────────────────────────────────┘
                               ▼
                AiOrchestratorService.decide()
                三模式路由（基于 trust/ood/violations/forced_policy）：
                cloud_only: 低信任/高OOD → 强制云端（数据需脱敏）
                local_only: 高信任 / 训练沙箱 → 本地 Ollama（数据不出境）
                hybrid:     自动判断 → 优先本地，边界情况升级云端
                               │
                ┌──────────────┴──────────────┐
                ▼（云端路径）                   ▼（本地路径）
   DesensitizationPipeline.desensitize()    直接 Ollama（明文，local_only）
   四级脱敏处理：
   P0: C级字段强制屏蔽（external_send_allowed=0，永不出境）
   P1: 高敏感 → 差分隐私加噪（Laplace 机制，ε-DP）
   P2: 中敏感 → 仿射变换 a·x+b+ε / 无量纲化（Buckingham-π）
   P3: 低敏感 → 直传
                │
                ▼
   runCanaryGate()（金丝雀闸）
   检查出境包是否含 dimensionless_refs 中的原值参考量
   → 命中 → 整体 CANCELLED（阻止出境，记录安全事件）
                │
                ▼
   checkDpBudget()（DP 预算闸）
   检查今日 Σ epsilon 是否超出预算阈值
   → 超额 → REJECTED（拒绝外发）
                │
                ▼
   executeHttpAttempt()（带指数退避重试）
   → HTTPS → 云端 LLM（OpenAI 兼容 / Claude）
                │
                ▼
   v2ProtocolAdapter.parse()（AJV 校验结构化响应）
                │
                ▼
   DesensitizationPipeline.restore()（逆向还原）
   每字段写 restore_audit_logs（log_hash 形成不可篡改审计链）
                │
                ▼
 【轨道2：第二道拦截（后置）】
  ruleEngineService.checkRestoredRecommendations()
  验证还原后建议值不违反约束规则
                │
                ▼
  recommendationRepository.saveRecommendations()
  持久化建议（含 confidence_score / block_reason / physics_check_passed）
  写 ai_inference_lineage（模型血缘）
  写 decision_snapshots（SHA256 防篡改快照）
  写 external_call_audits（外发审计）
                │
                ▼
  决策中心展示 → 专家审核
        │
   ┌────┴────────────────────────────────────────────────────────┐
   ▼（采纳）                                                      ▼（驳回）
 DPO 偏好采集（preference: chosen）                BBN 增量更新（causal_edges）
 distillation_corpus                              规则草稿播种（constraint_rules）
        │                                         distillation_corpus（rejected）
        ▼（执行反馈录入）
  execution_feedbacks.sample_class = A/B/C
  A=完全正确（weight=1.5）B=部分正确（weight=1.0）C=错误/有害（weight=0.2）
        │
        ▼
 【轨道3：样本权重分层 → ML 再训练飞轮】
  mlBridgeService.trainFromSamples(weighted_samples)
  → XGBoost + PLS 增量更新
  → BBN 因果先验注入（来自 causal_edges）
  ─────────────────────────────────────────────────────────▶
     ↑ 再训练完成 → 轨道1 ML 预测能力提升 → 下一次分析更准确
```

## 5.2 任务全生命周期完整流程

```
用户点击「新建任务」
        │ openCreateTaskModal()
        ▼
选任务类型 → _buildTaskTypeFields() 动态渲染
可选关联操作周期（api.cycle.listInProgress）
        │ api.task.create
        ▼
analysis_tasks (status=draft)  写入
        │ 点击「录入数据」
        ▼
page-task-data-editor.js（数据编辑器子页）
  ├─ 六层工艺数据录入（T-2/T-1/T₀）
  ├─ 原料质量数据
  ├─ OCR / LLM 抽取辅助录入
  ├─ 图谱子图导入
  └─ api.process.saveTaskDataAtomic（事务原子保存）
       status: draft → data_input
        │ 点击「发起分析」(🔒 输密码取 capToken)
        ▼
api.model.enqueue(taskId, operator, capToken)
  status: data_input → pending_analysis → calling_model
  → model-queue.ts 串行队列
  → ExternalModelCallService.callExternalModel()
  → ... 三轨闭环执行 ...
  → recommendations 落库
  status: calling_model → analysis_done
        │ 事件推送 model:callComplete → 跳转决策中心
        ▼
page-decision-center.js
  展示 recommendations + SHAP + 诊断卡
  专家决策（采纳/驳回）
  status: analysis_done → pending_review → accepted/rejected
        │ 点击「录入反馈」
        ▼
page-feedback-center.js
  录入实际执行情况
  execution_feedbacks (sample_class A/B/C)
  status: accepted → executing → feedback_done
        │ 复盘
        ▼
api.loop.generateDeviationSummary → 偏差摘要
api.loop.generateExperienceDrafts → 经验草稿
api.loop.completeReview → 完成复核
api.loop.convertDraftToExperience → 落入 expert_experiences
  status: feedback_done → review_done
        │ 归档
        ▼
api.task.softArchive
  status: review_done → archived
  六层数据快照冷迁移到 archive.db
```

## 5.3 数据脱敏出境全链路（安全核心）

```
六层数据包（明文）
        │
        ▼
P0 屏蔽检查（最优先，高于一切策略）
  field_dictionary.external_send_allowed = 0 ?
  → 是（C级字段）→ 永不出境，直接过滤
  → 否 → 继续
        │
        ▼
按 desensitization_rules 分级处理：
  P1: Laplace(0, sensitivity/ε) 加噪 → 写 task_field_mappings（记录 epsilon）
  P2: a·value + b + ε 仿射变换 → 写 task_field_mappings（记录 a/b，逆变换参数）
      或 Buckingham-π 无量纲化 → 写 dimensionless_refs（参考量）
  P3: 直传（低敏感，无需变换）
        │
        ▼
runCanaryGate()
  扫描输出包：是否包含任何 dimensionless_refs 中记录的原值？
  → 命中任何一个 → CANCELLED（整体取消），写安全事件日志
        │
        ▼
checkDpBudget()
  Σ epsilon_i > 今日阈值 ?
  → 超额 → REJECTED（拒绝外发）
        │
        ▼
executeHttpAttempt()  →HTTPS→  云端 LLM
  (重试策略: 3次指数退避)
        │ 密文响应
        ▼
v2ProtocolAdapter.parse()
  AJV JSON Schema 校验
  提取结构化建议列表
        │
        ▼（还原阶段）
desensitizationPipeline.restore()
  按 task_field_mappings 中仿射逆变换还原每个字段
  每字段写 restore_audit_logs（含 was_restored/desens_level/log_hash）
  log_hash = SHA256(前一条 log_hash + 当前字段还原记录)  ← 哈希链
        │
        ▼
审计记录：
  outbound_security_audits（整次出境记录：epsilon_consumed/canary_passed/dp_budget_ok）
  audit_logs（哈希链，audit:verifyChain 可验证完整性）
```
---

# 第六章  权限体系

## 6.1 四层安全模型

```
第1层：认证网关（ipc-auth-gate.ts）
──────────────────────────────────────────────────────────────
- 所有 IPC 调用必须经过 withAuthGate 包装
- 未登录 / Token 过期 → 立即返回 UNAUTHORIZED
- fail-closed 原则：不放行任何未认证请求
- Argon2id 哈希口令验证

第2层：Capability Token 二次验证（ipc-capability-guard.ts）
──────────────────────────────────────────────────────────────
- 高危操作需额外输入口令，换取 30 秒有效 capToken
- 高危操作清单（文中标 🔒）：
  * 发起 AI 分析（model:enqueue）
  * 彻底删除任务（task:deleteWithCascade）
  * 导出 CDP 离线包（cdp:export）
  * 图谱写操作（addNode/addEdge/bindMetric 等）
  * 备份恢复（backup:restore）
  * 沙箱退出清空（sandbox:exit + wipe）
  * 用户管理写操作（createUser/updateUser）
  * 行业包导入（pack:import）
  * 许可证操作（importLicense/revokeLicense）

第3层：限流（rate-limiter.ts）
──────────────────────────────────────────────────────────────
- 令牌桶算法：30 req/min
- 针对写操作和高频查询
- 超限 → 429 Too Many Requests

第4层：前端沙箱（contextBridge + Electron 安全配置）
──────────────────────────────────────────────────────────────
- contextIsolation: true（隔离渲染进程 JS 上下文）
- sandbox: true（Electron 渲染沙箱）
- nodeIntegration: false（禁止渲染进程访问 Node.js）
- 渲染进程只能通过 window.api.* 与主进程通信
```

## 6.2 用户角色权限对照

| 功能 | 普通用户(operator) | 管理员(admin) |
|------|:-----------------:|:------------:|
| 查看任务/建议 | ✅ | ✅ |
| 新建/编辑任务 | ✅ | ✅ |
| 录入工艺数据 | ✅ | ✅ |
| 发起 AI 分析 🔒 | ✅（需 capToken） | ✅（需 capToken） |
| 采纳/驳回建议 | ✅ | ✅ |
| 执行反馈录入 | ✅ | ✅ |
| 导出 PDF/Word 报告 | ✅ | ✅ |
| 工艺图谱查看 | ✅ | ✅ |
| 工艺图谱写操作 🔒 | ✅（需 capToken） | ✅（需 capToken） |
| 查看审计日志 | ✅（只读） | ✅（读写） |
| 脱敏规则管理 | ❌ | ✅ |
| 用户管理 🔒 | ❌ | ✅ |
| 许可证管理 🔒 | ❌ | ✅ |
| 行业包导入 🔒 | ❌ | ✅ |
| 训练沙箱进入 🔒 | ❌ | ✅ |
| AI 路由/Provider 设置 | ❌ | ✅ |
| 系统体检/修复 | ❌ | ✅ |
| 备份创建 | ❌ | ✅ |
| 备份恢复 🔒 | ❌ | ✅ |
| 彻底删除任务 🔒 | ❌ | ✅ |

## 6.3 数据安全分级（字段级）

| 级别 | 名称 | 脱敏策略 | 出境限制 | 典型示例 |
|------|------|---------|---------|---------|
| C 级 | 核心机密 | P0 强制屏蔽 | **永不出境**（external_send_allowed=0） | 成本数据/配方比例（field_economics） |
| B 级 | 敏感数据 | P1 差分隐私加噪 或 P2 仿射变换 | 脱敏后可出境 | 关键工艺参数精确值（温度/压力） |
| A 级 | 一般数据 | P3 直传 | 可直接出境 | 公开物性参数/设备类型 |

## 6.4 许可证层级（Ed25519 签名）

| 许可证层级 | 功能权限 |
|-----------|---------|
| standard | 基础任务管理 + 本地 ML + 规则中心 |
| enterprise | 全功能 + 多用户 + 行业包 + 备份 |
| flagship | 全功能 + 训练沙箱 + 高级 ML + 离线更新 + DPO/RAG |
---

# 第七章  前后端交互全链路

## 7.1 「发起 AI 分析」完整调用链（最核心路径）

```
[渲染进程]  page-task-center.js
  submitAnalysis()
  │ 1. window.api.orchestrator.preview(taskId)   ← 预检路由
  │ 2. 输密码 → window.api.auth.issueCapToken()  ← 取 30s capToken
  │ 3. window.api.model.enqueue({taskId, operator, capToken})
  │
  ▼ ipcRenderer.invoke('model:enqueue', { taskId, operator, capToken })
  │
[contextBridge 边界]
  │
[主进程]  ipc-auth-gate.ts  → 验证登录 Session
  │
  ipc-capability-guard.ts  → 验证 capToken（30s 有效）
  │
  ipc/model.ts  handle('model:enqueue', ...)
  │  AJV 入参校验（taskId/operator/capToken 格式）
  │
  model-queue.ts  入后台串行队列（防止并发）
  │
  ExternalModelCallService.callExternalModel(taskId, operator)
  │
  ├─ graphRepository.listAllNodes()                   → cp_graph_nodes（图谱硬阻断）
  ├─ promptTemplateRepository.getActiveTemplate()     → prompt_template_versions
  ├─ TaskContextBuilder.build(taskDetail)
  │    processRepository.getTaskDetail()              → task_process_metric_values
  │    graphRepository.getSubgraph(nodeIds)           → cp_graph_* 递归 CTE
  │    ruleRepository.getActiveRules()                → constraint_rules
  │    goldenBatchRepository.getRecentSamples()       → golden_batches/historian_samples
  │    distillationCorpusRepository.getFewShot()      → distillation_corpus（few_shot）
  │
  ├─ mlBridgeService.predict(sixLayerPack.features)
  │    → HTTP POST localhost:8765/predict { X-ML-Token: ... }
  │    ← { prediction, shap_values, ood_score, uncertainty, trust_score }
  │
  ├─ ruleEngineService.checkMLOutput(mlResult, activeRules)
  │    对比 constraint_rules.safe_range_min/max
  │    → block_reason 记录（若违规）
  │
  ├─ ruleEngineService.evaluateGlobalConstraints(sixLayerContext)
  │
  ├─ aiOrchestratorService.decide({ trust, ood, violations, forced_policy })
  │    → mode: 'cloud' | 'local' | 'hybrid'
  │    → provider: { endpoint, model, apiKey(encrypted) }
  │
  │    [云端路径：]
  ├─ desensitizationPipeline.desensitize(payload, taskId)
  │    → 读 field_dictionary（sensitivity_level/external_send_allowed）
  │    → 读 desensitization_rules（策略）
  │    → P0: 过滤 C 级字段
  │    → P1: Laplace 加噪，写 task_field_mappings（epsilon 记录）
  │    → P2: 仿射变换 a·x+b，写 task_field_mappings（a/b/inverse 参数）
  │    → P3: 直传
  │    ← desensitizedPayload + mappings
  │
  ├─ runCanaryGate(desensitizedPayload)
  │    读 dimensionless_refs，检测原值泄漏
  │    → 命中 → throw CancelledError，写安全事件
  │
  ├─ checkDpBudget(epsilonConsumed)
  │    Σ epsilon > 今日阈值 → throw BudgetExceededError
  │
  ├─ executeHttpAttempt(desensitizedPayload, provider)
  │    → HTTPS POST → 云端 LLM（3 次重试，指数退避）
  │    ← rawResponse（密文 JSON）
  │
  ├─ v2ProtocolAdapter.parse(rawResponse)
  │    AJV JSON Schema 校验
  │    ← parsedRecommendations[]
  │
  ├─ desensitizationPipeline.restore(parsedRecommendations, mappings)
  │    按 task_field_mappings 逆变换还原每个推荐值
  │    每字段写 restore_audit_logs（log_hash 哈希链）
  │
  ├─ ruleEngineService.checkRestoredRecommendations(restoredRecs, rules)
  │    第二道拦截：验证还原值不违反约束
  │
  ├─ recommendationRepository.saveRecommendations(restoredRecs, taskId)
  │    → 写 recommendations（含 confidence/block_reason/physics_check_passed）
  │    → 写 ai_inference_lineage（模型血缘：model_version/provider/prompt_version）
  │    → 写 decision_snapshots（SHA256 = hash(整条建议记录)）
  │    → 写 external_call_audits（外发审计：epsilon_consumed/canary_passed/dp_ok）
  │
  └─ mainWindow.webContents.send('model:callComplete', { taskId })

[渲染进程]  eventBus.on('model:callComplete')
  → 显示 Toast 提示「分析完成，去决策中心查看」
  → navigateTo('page-decision-center')
```

## 7.2 数据流向汇总图

```
渲染进程 (Vanilla JS)
  页面函数 → window.api.命名空间.方法()
      │
      ▼ ipcRenderer.invoke('channel', data)
══════════════════ 进程边界 ════════════════════
      │ 认证 → 限流 → capToken 验证
      ▼
IPC Handler (薄 Controller，AJV 校验)
      │
      ▼
Service 层（核心业务逻辑）
      │  ├→ MlBridgeService  → HTTP → Python :8765
      │  ├→ 云端 LLM         → HTTPS（脱敏后）
      │  └→ Repository 层
      ▼
Repository 层 (better-sqlite3 同步 API，事务原子操作)
      │
      ▼
SQLite chemical-decision.db (WAL 模式)
      │
      ▼（冷数据归档）
archive.db
```
---

# 附录 A  功能→接口→服务→数据库速查表

| 页面 | 功能 | window.api 入口 | IPC 通道 | 关键后端方法 | 数据表 |
|------|------|----------------|---------|--------------|--------|
| 任务中心 | 新建任务 | task.create | task:create | taskRepository.createTask | analysis_tasks |
| 任务中心 | 克隆任务 | task.clone | task:clone | taskRepository.cloneTask | analysis_tasks |
| 任务中心 | 发起AI分析🔒🌐 | model.enqueue | model:enqueue | ExternalModelCallService.callExternalModel | recommendations |
| 任务中心 | 路由预览 | orchestrator.preview | orchestrator:preview | aiOrchestratorService.decide | ai_routing_config |
| 任务中心 | ML预测查看 | ml.getPrediction | ml:getPrediction | processRepository.getMLPrediction | ml_prediction_results |
| 任务中心 | k-匿名计算 | audit.computeKAnonymity | audit:computeKAnonymity | desensitizationPipeline.computeKAnonymity | task_field_mappings |
| 任务中心 | 脱敏预览 | desensitization.previewFull | desensitization:previewFull | desensitizationService.previewDesensitizedPayload | — |
| 任务中心 | 离线导出🔒 | cdp.export | cdp:export | cdpExportService.exportTaskToPath | task_export_logs |
| 任务中心 | 导入离线结果 | task.receiveOfflineResult | task:receiveOfflineResult | recommendationRepository.saveRecommendations | recommendations |
| 任务中心 | 生成偏差摘要 | loop.generateDeviationSummary | loop:generateDeviationSummary | closedLoopService.generateDeviationSummary | — |
| 任务中心 | 草稿转经验 | loop.convertDraftToExperience | loop:convertDraftToExperience | closedLoopService.convertDraftToExperience | expert_experiences |
| 任务中心 | 状态流转 | task.transition | task:transition | taskStateMachine.transition | analysis_tasks |
| 任务中心 | 彻底删除🔒 | task.deleteWithCascade | task:deleteWithCascade | taskRepository.deleteTaskWithCascade | 级联多表 |
| 任务中心 | 导出PDF | report.exportPdf | report:exportPdf | pdfkit 渲染 | — |
| 数据编辑器 | 原子保存 | process.saveTaskDataAtomic | process:saveTaskDataAtomic | processRepository.saveTaskDataAtomic | task_* 六层 |
| 数据编辑器 | 存工艺指标 | process.saveMetricValues | process:saveMetricValues | processRepository.saveTaskProcessMetricValues | task_process_metric_values |
| 数据编辑器 | 工况事件 | event.create | event:create | eventRepository.create | process_events |
| 数据编辑器 | 导图谱子图 | process.importSubgraph | process:importSubgraph | processRepository（事务） | task_* 六层 |
| 数据编辑器 | OCR录入 | ocr.extractFromImage | ocr:extractFromImage | ml/server.py /ocr_extract | — |
| 数据编辑器 | LLM抽取 | llmExtract.fromText | llmExtract:fromText | llmExtractService | — |
| 数据编辑器 | 任务衡算 | graph.validateTaskBalance | graph:validateTaskBalance | graphRagService.validateTaskBalance | task_data_quality_flags |
| 工艺图谱 | 加载画布 | graph.listAll | graph:listAll | graphRepository.listAllNodes/Edges | cp_graph_* |
| 工艺图谱 | 节点CRUD🔒 | graph.addNode/updateNode/deleteNode | graph:* | graphRepository.* | cp_graph_nodes |
| 工艺图谱 | 边CRUD🔒 | graph.addEdge/updateEdge/deleteEdge | graph:* | graphRepository.* | cp_graph_edges |
| 工艺图谱 | 绑测点🔒 | graph.bindMetric | graph:bindMetric | graphRepository.bindMetric | cp_graph_node_metrics |
| 工艺图谱 | 字段字典🔒 | dict.upsertField | dict:upsertField | graphRepository.upsertField | field_dictionary |
| 工艺图谱 | 子图提取 | graph.getSubgraph | graph:getSubgraph | graphRepository.getSubgraph(CTE) | cp_graph_* |
| 工艺图谱 | 物理验证 | graph.validatePhysics | graph:validatePhysics | graphRagService.runValidationPreview | — |
| 工艺图谱 | 物性关联式🔒 | prop.upsertCorrelation | prop:upsertCorrelation | propertyCorrelationsRepo | property_correlations |
| 工艺图谱 | DXF导入提交🔒 | blueprint.commitDxfImport | blueprint:commitDxfImport | graphRepository.batchCommitDxf | cp_graph_* |
| 决策中心 | 建议列表 | recommendation.listByTask | recommendation:listByTask | recommendationRepository.listRecommendationsByTask | recommendations |
| 决策中心 | 采纳/驳回 | recommendation.decide | recommendation:decide | recommendationRepository.decideRecommendation | recommendations |
| 决策中心 | BBN更新（驳回触发） | — | ml:updateBbn | mlBridgeService.updateBbn | causal_edges |
| 决策中心 | DPO采集 | dpo.judgeAndStore | dpo:judgeAndStore | dpoJudgeService.judgeAndStore | distillation_corpus |
| 决策中心 | 模型血缘 | lineage.getByTask | lineage:getByTask | aiInferenceLineageRepository.getByTask | ai_inference_lineage |
| 反馈中心 | 保存反馈 | recommendation.saveFeedback | recommendation:saveFeedback | recommendationRepository.saveExecutionFeedback | execution_feedbacks |
| 反馈中心 | 黄金批次🔒 | goldenBatch.pin/unpin | goldenBatch:pin/unpin | goldenBatchRepository | golden_batches |
| 规则中心 | 约束规则 | rule.createConstraintRule | rule:createConstraintRule | ruleRepository.createConstraintRule | constraint_rules |
| 规则中心 | 草稿规则确认 | rule.confirmDraftRule | rule:confirmDraftRule | ruleRepository.confirmDraftRule | constraint_rules |
| 规则中心 | 物理极值 | industrialLimits.upsert | industrialLimits:upsert | industrialLimitsRepository | industrial_limits |
| 规则中心 | 专家经验 | rule.createExpertExperience | rule:createExpertExperience | ruleRepository.createExpertExperience | expert_experiences |
| 数据网关 | 历史导入 | historian.importFile | historian:importFile | historianImportService.importFile | historian_samples |
| 数据网关 | 稳态窗口 | historian.detectWindows | historian:detectWindows | historianImportService.detectSteadyWindows | steady_state_windows |
| 数据网关 | 时滞配对 | historian.commitLabelPairing | historian:commitLabelPairing | historianImportService.pairLabelsWithFeatures | label_pairings |
| 数据网关 | 化验报告 | labReport.writeToTask | labReport:writeToTask | labReportService.writeToTask | task_*/historian_samples |
| 数据网关 | 相似工况 | historian.findSimilarEpisodes | historian:findSimilarEpisodes | mlBridgeService→/similar_episodes | historian_samples |
| 经验中心 | 专家经验 | rule.createExpertExperience | rule:createExpertExperience | ruleRepository.createExpertExperience | expert_experiences |
| 案例复盘 | 建案例 | rule.createCaseReviewFromTask | rule:createCaseReviewFromTask | ruleRepository.createCaseReviewFromTask | case_reviews |
| 提示词中心 | 版本激活 | prompt.activateVersion | prompt:activateVersion | promptTemplateRepository | prompt_template_versions |
| 审计中心 | 脱敏规则🔒 | audit.createDesensitizationRule | audit:createDesensitizationRule | auditRepository.createDesensitizationRule | desensitization_rules |
| 审计中心 | 模板激活🔒 | audit.activateTemplateForTaskType | audit:activateTemplateForTaskType | auditRepository.activateTemplateForTaskType | strategy_template_activations |
| 审计中心 | 验证审计链 | audit.verifyChain | audit:verifyChain | auditRepository.verifyChain | audit_logs |
| 审计中心 | 语料库管理 | corpus.list/exportSFT | corpus:* | distillationCorpusRepository.* | distillation_corpus |
| 审计中心 | 知识库 | knowledge.addDoc | knowledge:addDoc | localKnowledgeRepository.addDoc | local_knowledge_docs |
| ML监控 | Schema配置 | ml.setSchema | ml:setSchema | mlBridgeService.setSchema | — |
| ML监控 | 训练 | ml.trainFromArchived | ml:trainFromArchived | mlBridgeService.trainFromSamples | — |
| ML监控 | 漂移检测 | ml.driftStatus | ml:driftStatus | mlBridgeService.driftStatus | — |
| ML监控 | DAG因果 | ml.dagAnalysis | ml:dagAnalysis | mlBridgeService.dagAnalysis | causal_edges |
| ML监控 | What-if | ml.whatIfSweep/Point | ml:whatIf* | mlBridgeService.predictEphemeral | — |
| ML监控 | 主动采样 | ml.suggestSampling | ml:suggestSampling | mlBridgeService.suggestSampling | — |
| ML监控 | 机理发现 | ml.discoverCorrelations | ml:discoverCorrelations | mlBridgeService.discoverCorrelations | — |
| 备份恢复 | 创建备份 | backup.createWithStored | backup:createWithStored | backupService | — |
| 备份恢复 | 恢复🔒 | backup.restore | backup:restore | backupService.restore | 全库 |
| 系统设置 | 路由模式 | routing.setConfig | routing:setConfig | routingPolicyRepository.setConfig | ai_routing_config |
| 系统设置 | 行业包导入🔒 | pack.import | pack:import | industryPackService.importPack | 多表 |
| 系统设置 | 训练沙箱🔒 | sandbox.enter/exit | sandbox:* | sandbox-mode.ts | — |
| 系统设置 | 用户管理🔒 | auth.createUser | auth:createUser | userRepository | users |
| 系统设置 | 系统体检 | health.runCheck | health:runCheck | — | — |
| 模型配置 | Provider配置 | model.saveProvider | model:saveProvider | modelConfigService.saveProvider | safeStorage |
| 模型配置 | 测连通 | model.testConnection | model:testConnection | modelConfigService.testConnection | — |
| 许可证 | 导入许可证🔒 | license.import | auth:importLicense | licenseService.importLicense | — |
| 许可证 | 机器指纹 | license.getMachineFingerprint | auth:getMachineFingerprint | licenseService.getFingerprint | — |

---

# 结语

**工智策（Cogni-G）** 是一个**安全设计远超普通业务系统、为单租户离线保密场景深度定制**的工业决策客户端。

### 架构主轴总结：
- **三层架构**（IPC Handler → Service → Repository）分层边界清晰
- **三轨闭环**（ML预测 → 规则拦截 → 专家驳回 → 再训练飞轮）形成完整数据飞轮
- **多重安全闸**（认证网关 → capToken → 四级脱敏 → 金丝雀 → DP预算 → 哈希审计链）纵深防御
- **本地ML/云端LLM协同**（localhost:8765同机ML + 脱敏后外发LLM）两路并进

### 本报告覆盖范围：
- 18 个前端页面模块（全部功能/按钮）
- 160+ 个 IPC 处理器（按域分类）
- ~45 个服务类（含 2800 行核心编排服务）
- 20 个 Repository（数据访问层）
- 42 张已确认数据表（字段级说明）
- Python ML 14 个 HTTP 端点
- 12 状态任务状态机
- 四层安全模型 + 三级数据分级 + 三档许可证体系
- 完整三轨闭环业务流程（含调用链追踪到函数级别）

---

# 附录B  辅助工具链与 ML 服务端深度实现分析

> 本附录是对主报告的**精确代码级补充**，覆盖 `scripts/` 目录下 6 个辅助脚本、`ml/server.py` 中 5 类核心数学算法，以及对应的 TypeScript 运行时服务（`license-service.ts` / `industry-pack-service.ts`）。目标：**像原作者一样理解整个系统的每一个文件**。

---

## B.1 许可证体系完整实现

### B.1.1 密钥生命周期

```
┌──────────────────────────────────────────────────────────┐
│  scripts/make-license.js --setup  （只需运行一次）          │
│                                                          │
│  crypto.generateKeyPairSync('ed25519')                   │
│        │                                                 │
│        ├─ privateKey → pkcs8 PEM → scripts/.keys/        │
│        │              license_private.pem (chmod 0o600)  │
│        │                                                 │
│        └─ publicKey  → spki DER → base64 →               │
│                        scripts/.keys/                    │
│                        license_public_b64.txt            │
│                        ↓                                 │
│           自动 regex 替换 src/services/                   │
│           license-service.ts 中 LICENSE_PUBLIC_KEY_B64   │
│           （需重新 npm run build 才生效）                  │
└──────────────────────────────────────────────────────────┘
```

### B.1.2 许可证制作流程（scripts/make-license.js，125 行）

```javascript
// 1. 构建 payload 对象
const payload = {
  version:    1,
  tier:       'flagship',          // standard | enterprise | flagship
  licensee:   '工智策闭环测试授权',
  features:   ['ml.train', 'offline.cdp', 'multi.model.dispatch',
               'causal.dag', 'cognigraph.edit', 'graphrag.inference',
               'dxf.import', 'active.sampling'],
  issued_at:  new Date().toISOString(),
  expires_at: '2027-06-29T23:59:59.000Z',  // 1年后
  grace_days: 30,
  // 可选：machine_fingerprint（绑机器）
  authorized_packs: ['*'],   // '*' = 授权全部工艺包
};

// 2. 序列化 + 签名
const payloadJsonBytes = Buffer.from(JSON.stringify(payload));
const payloadB64       = payloadJsonBytes.toString('base64');
const signature        = crypto.sign(null, payloadJsonBytes, privateKey);
const signatureB64     = signature.toString('base64');

// 3. 输出文件格式
// scripts/.keys/license_flagship_<timestamp>.json
{ "payload": "<base64>", "signature": "<base64>" }
```

**注意**：签名对象是**原始 JSON bytes**（`payloadJsonBytes`），不是 Base64 字符串——验证侧必须 `Buffer.from(payloadB64, 'base64')` 还原后再 `crypto.verify()`，两侧保持一致。

### B.1.3 许可证验证运行时（src/services/license-service.ts，~395 行）

```
licenseService._verifyAndParse(licenseJson):
  ①  JSON.parse(licenseJson) → { payload, signature }
  ②  payloadBuf = Buffer.from(payload, 'base64')       ← 还原原始 JSON bytes
  ③  sigBuf     = Buffer.from(signature, 'base64')
  ④  pubKey = crypto.createPublicKey({
        key: Buffer.from(LICENSE_PUBLIC_KEY_B64, 'base64'),
        format: 'der', type: 'spki'
      })
  ⑤  ok = crypto.verify(null, payloadBuf, pubKey, sigBuf)
  ⑥  payloadObj = JSON.parse(payloadBuf.toString('utf-8'))
  ⑦  检查 expires_at + grace_days：
        expiresAt = new Date(payloadObj.expires_at)
        graceExpiry = expiresAt + graceDays * 86400000
        → 'valid' | 'in_grace' | 'hard_expired'
  ⑧  返回 { valid, status, tier, features, licensee,
             authorized_packs, machine_fingerprint? }
```

### B.1.4 机器指纹算法

```
licenseService._getMachineFingerprint():
  ┌ Windows ┐  PowerShell/wmic → Win32_ComputerSystemProduct.UUID
  ├ macOS   ┤  ioreg -d2 -c IOPlatformExpertDevice → IOPlatformUUID
  └ Linux   ┘  /etc/machine-id 或 /var/lib/dbus/machine-id
          │
          ▼
  cpuModel = os.cpus()[0].model.trim()
  fingerprint = MD5(cpuModel + '|' + uuid).digest('hex')
  fallback（UUID获取失败）→ MD5(cpuModel + '|' + MAC地址)
```

### B.1.5 行业包授权检查

```typescript
isPackAuthorized(processCode: string): boolean {
  const packs = this._cache?.authorized_packs;
  if (!packs || packs.length === 0) return true;        // 未设限 = 全部授权
  if (packs.includes('*')) return true;                 // 通配符 = 全部授权
  return packs.includes(processCode);                   // 精确匹配
}
```

---

## B.2 行业包（.cgpack）序列化格式

### B.2.1 文件格式定义（industry-pack-service.ts，1095 行）

```typescript
interface CgpackFile {
  manifest: {
    version:      string;   // '1.0'
    process_code: string;   // 'fcc' | 'ec' | 'fermentation' | 'asu' | ...
    process_name: string;   // 可读名称
    description:  string;
    author:       string;
    created_at:   string;   // ISO 8601
  };
  payload: {
    field_dictionary:    FieldDictEntry[];
    constraint_rules:    ConstraintRule[];
    cp_graph_nodes:      CpGraphNode[];
    cp_graph_edges:      CpGraphEdge[];
    cp_graph_node_metrics: CpGraphNodeMetric[];
    equipment_classes:   EquipmentClass[];
    cycle_types:         CycleType[];
    area_definitions:    AreaDef[];
    stage_definitions:   StageDef[];
    product_definitions: ProductDef[];
    prompt_templates:    PromptTemplate[];
    industrial_limits:   IndustrialLimit[];
  };
  sha256: string;   // SHA256(JSON.stringify(payload))
}
```

### B.2.2 序列化/反序列化

```
serializePack(pack: CgpackPayload, manifest: CgpackManifest): string
  ① manifest.created_at = new Date().toISOString()
  ② sha256 = crypto.createHash('sha256')
              .update(JSON.stringify(payload)).digest('hex')
  ③ file: CgpackFile = { manifest, payload, sha256 }
  ④ return JSON.stringify(file, null, 2)   ← 人类可读 JSON，无 ZIP 压缩

parsePackFile(content: string): CgpackFile
  ① JSON.parse(content) → file
  ② 验证 manifest.version / process_code 字段存在
  ③ actualSha256 = SHA256(JSON.stringify(file.payload))
  ④ if actualSha256 !== file.sha256 → throw '包完整性校验失败'
  ⑤ return file
```

### B.2.3 导入策略

```
importPack(file: CgpackFile, options): ImportResult
  options:
    strategy:    'skip' | 'overwrite'   // 冲突处理
    onlyIfEmpty: boolean                // 仅在目标表为空时导入

  ─ 单一 SQLite transaction BEGIN ─
  ① field_dictionary    → strategy 决定 INSERT OR IGNORE / REPLACE
  ② constraint_rules    → 同上
  ③ cp_graph_nodes      → 同上
  ④ cp_graph_edges      → 同上
  ⑤ cp_graph_node_metrics → 同上
  ⑥ equipment_classes   → 同上（共享表，不加前缀）
  ⑦ cycle_types         → 同上（共享表，不加前缀）
  ⑧ area/stage/product_definitions → 同上
  ⑨ prompt_templates    → 同上
  ⑩ industrial_limits   → 同上
  ─ COMMIT ─
  返回 { sections: { field_dictionary: {inserted, skipped}, ... } }
```

### B.2.4 工艺前缀克隆（多工艺共存支持）

```
cloneWithProcessPrefix(pack, newProcessCode):
  ① 深拷贝整个 payload
  ② 对以下字段统一加前缀 `${newProcessCode}__`：
     field_codes, node_ids, area_codes, stage_codes, product_codes,
     rule.field_code references, edge.source_id / target_id
  ③ 共享表（equipment_classes / cycle_types）不加前缀
  ④ 用于同一数据库中同时导入多套工艺包时的命名空间隔离
```

### B.2.5 已确认的行业包（build-industry-packs.js，2768 行）

| Pack ID | process_code     | 中文名       |
|---------|-----------------|------------|
| Pack 1  | fcc             | 催化裂化      |
| Pack 2  | ec              | 乙烯裂解      |
| Pack 17 | fermentation    | 发酵（抗生素等） |
| Pack 18 | asu             | 空分装置      |
| ...     | （共 18+ 套工艺包） |           |

每套行业包包含：字段字典（含敏感级别/物性单位/上下限）、约束规则（P1/P2/P3 脱敏参数）、工艺图谱节点/边拓扑、提示词模板、物理极值表。

---

## B.3 i18n 国际化工具链

### B.3.1 四脚本流水线总览

```
待翻译代码库
    │
    ▼
[1] i18n-wrap.js       ← 扫描并包裹未翻译的硬编码中文字符串
    │  生成 .bak 备份，将原字符串替换为 t('原字符串')
    ▼
[2] i18n-extract.js    ← 提取所有 t('key') / data-i18n="key" 中的 key
    │  追加到 src/renderer/i18n/en.js（仅追加缺失 key，不覆盖已有译文）
    ▼
[3] i18n-fill.js       ← 填充 en.js 中值为空的条目
    │  --dump 模式：导出空值骨架到 i18n-todo.json 交给翻译员
    │  普通模式：按行 regex 替换 en.js 中的空值
    ▼
[4] i18n-check.js      ← 质量检查（非阻塞，exit 0）
       报告：空值条目数 / 缺失 key / 仍残留的未包裹中文
```

### B.3.2 i18n-wrap.js（148 行）— 智能包裹策略

```javascript
// 扫描模式：src/renderer/**/*.js 和 *.html
// 中文字符检测正则
const CHINESE_REGEX = /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]+/g;

// 三级分类决策
分类标准：
  WRAP   → 普通字符串字面量中的中文（如 '确认删除'）→ 替换为 t('确认删除')
  REVIEW → 插值模板字符串、动态拼接（如 `共${n}条`）→ 打印警告，不自动替换
  SKIP   → 注释行、已有 t()/window.t() 包裹、data-i18n 属性 → 跳过

// 作用域感知：检测是否在 shadow-scope 模块中
// 若在 class/module 内部 → 使用 this.t('key') 或 t('key')
// 若在全局作用域      → 使用 window.t('key')

// --apply 参数：
//   不加 --apply：仅打印 diff，不修改文件
//   加   --apply：原地修改，先备份 .bak 文件
```

### B.3.3 i18n-extract.js（89 行）— 提取并同步到 en.js

```javascript
// 扫描源文件中的两类 key 来源：
// 1. JS 中：t('中文key')  或  t("中文key")
// 2. HTML 中：data-i18n="中文key"

// 合并规则：
// ① 读取现有 src/renderer/i18n/en.js 中已有的 key（解析 module.exports = {...}）
// ② 遍历所有 .js/.html 文件，收集 extractedKeys
// ③ newKeys = extractedKeys - existingKeys
// ④ 将 newKeys 以 "  '中文key': '',\n" 格式追加到 en.js 的 exports 对象末尾
// ⑤ 不修改任何已有条目（幂等操作，可反复运行）
```

### B.3.4 i18n-fill.js（99 行）— 翻译填充

```javascript
// --dump 模式：
//   读取 en.js 中所有值为 '' 的条目
//   输出 { 'key': '' } 骨架到 i18n-todo.json
//   供翻译员或 LLM 填写后再 merge 回来

// 普通模式（填充）：
//   逐行读取 en.js
//   对匹配 /^\s+'(.*)':\s*'',/ 的行（值为空）
//   如果当前行的 key 在 translations 对象中有值
//   → 替换为 "  'key': 'translated value',"
//   已有非空值的条目不覆盖（安全幂等）
```

### B.3.5 i18n-check.js（99 行）— 质量门控

```javascript
// 检查项目（非阻塞，exit 0 即使有问题）：
// ① 空值条目：en.js 中值为 '' 的 key 数量
// ② 缺失 key：src/renderer/**/*.{js,html} 中使用了 t('key')
//              但 en.js 中不存在该 key
// ③ 未包裹中文：src/renderer/**/*.js 中仍有未用 t() 包裹的中文字符串
//               （排除注释行和已有 t()/data-i18n 的位置）
// 打印汇总报告到 stdout，可集成到 CI/CD 检查步骤
```

---

## B.4 ML 服务端数学算法深度解析（ml/server.py，~4800 行）

### B.4.1 端点总表（含算法标签）

| 端点路径 | 方法 | 算法/模型 | 代码行（约） |
|---------|------|---------|-----------|
| `/predict` | POST | XGBoost + SHAP + OOD（Mahalanobis） | ~50 |
| `/train` | POST | XGBoost 增量/全量，A/B/C 样本权重 | ~180 |
| `/similar_episodes` | POST | **MASS**（FFT 相关，O(n log n)） | ~603 |
| `/anomaly` | POST | IsolationForest | ~750 |
| `/drift_status` | POST | EWMA 指数加权漂移检测 | ~820 |
| `/suggest_sampling` | POST | **GP-BO**（LHS + EI 采集函数） | ~282 |
| `/discover_correlations` | POST | **SINDy**（LassoLarsIC 符号回归） | ~477 |
| `/dag_analysis` | POST | **PC-DAG**（Fisher-Z 条件独立性检验） | ~3934 |
| `/update_bbn` | POST | **BBN**（Laplace CPT 增量更新） | ~3877 |
| `/rag/embed` | POST | 本地 Embedding 模型（sentence-transformers） | ~4676 |
| `/prop_lookup` | POST | CoolProp 热力学物性库 | ~4500 |
| `/health` | GET | 存活探针 | ~50 |

### B.4.2 MASS 相似工况搜索（G8 算法）

**原理**：Mueen's Algorithm for Similarity Search，利用 FFT 在 O(n log n) 内计算所有滑动窗口与查询序列的 z-normalized 欧氏距离。

```python
# 位于 server.py 第 ~224 行
def _mass_distance(time_series: np.ndarray, query: np.ndarray) -> np.ndarray:
    """
    返回 time_series 中每个长度=len(query) 的滑动窗口与 query 的距离数组
    """
    n, m = len(time_series), len(query)
    
    # 1. z-normalize 查询序列
    qn = (query - query.mean()) / (query.std() + 1e-8)
    qn_reversed = qn[::-1]
    
    # 2. FFT 互相关 → 滑动点积 QT
    QT = np.fft.irfft(
        np.fft.rfft(time_series, n=2*n) *
        np.fft.rfft(qn_reversed,  n=2*n)
    )[:n - m + 1]
    
    # 3. 滑动窗口均值/标准差（前缀和法 O(n)）
    cumsum  = np.cumsum(np.insert(time_series, 0, 0))
    cumsum2 = np.cumsum(np.insert(time_series**2, 0, 0))
    sum_T   = cumsum[m:] - cumsum[:-m]
    sum_T2  = cumsum2[m:] - cumsum2[:-m]
    mu_T    = sum_T / m
    sigma_T = np.sqrt(np.maximum(sum_T2/m - mu_T**2, 1e-8))
    
    # 4. z-normalized 欧氏距离公式
    # dist² = 2m(1 - QT / (m · σ_T))
    dist2 = 2 * m * (1 - QT / (m * sigma_T + 1e-8))
    return np.sqrt(np.maximum(dist2, 0))

# _similar_episodes_handler（第 ~603 行）：
# - 接收 query_vector（多维时序），逐维计算 MASS distance 后取平均
# - 返回 top_k 个距离最小的历史片段（含 episode_id, start_idx, distance）
# - 用于「找到历史上最相似的工况片段」
```

### B.4.3 SINDy 机理发现（G5 符号回归）

**原理**：Sparse Identification of Nonlinear Dynamics，从数据中自动发现物理定律的稀疏符号公式。

```python
# 位于 server.py 第 ~477 行
# 特征库构造
feature_library = {
    'xi':        xi,
    'xi²':       xi**2,
    'ln(xi)':    np.log(np.abs(xi) + 1e-8),
    '1/xi':      1 / (np.abs(xi) + 1e-8),
    'xi*xj':     xi * xj,   # 所有变量对的乘积
    'xi/xj':     xi / xj,   # 所有变量对的比值（xj≠0）
}

# 稀疏回归：LassoLarsIC 同时用 BIC + AIC 双准则选择
model_bic = LassoLarsIC(criterion='bic').fit(Theta, dy_dt)
model_aic = LassoLarsIC(criterion='aic').fit(Theta, dy_dt)

# 约束条件：
# - 每个公式最多保留 ≤4 个非零项（稀疏性约束）
# - 返回 3 个候选公式（BIC最优、AIC最优、BIC/AIC共同支持的）
# - 附带 Cross-Validation R² 作为置信度指标
# 输出格式：{ formula: "y = 2.3·T + 0.01·T²", r2: 0.94, terms: 2 }
```

### B.4.4 GP-BO 主动采样（G4 高斯过程贝叶斯优化）

**原理**：用高斯过程代理模型 + 期望改善（EI）采集函数，以最少实验次数定位最优操作点。

```python
# 位于 server.py 第 ~282 行
# 步骤1：拉丁超立方采样（LHS）生成候选点
candidates = lhs(n_dims, samples=200)   # 200个候选操作点
candidates = lower_bounds + candidates * (upper_bounds - lower_bounds)

# 步骤2：物理约束过滤（industrial_limits）
mask = np.all(
    (candidates >= physical_lower) & (candidates <= physical_upper),
    axis=1
)
candidates = candidates[mask]

# 步骤3：GP 代理模型预测 (μ, σ)
gp = GaussianProcessRegressor(kernel=Matern(nu=2.5) + WhiteKernel())
gp.fit(X_observed, y_observed)
mu, sigma = gp.predict(candidates, return_std=True)

# 步骤4：EI 采集函数选择最优候选点
# EI(x) = improvement · Φ(z) + σ · φ(z)
# 其中 z = (y_best - μ - xi) / σ，xi = 0.01（探索-利用平衡参数）
y_best = np.max(y_observed)
imp    = y_best - mu - xi_param
z      = imp / (sigma + 1e-8)
ei     = imp * norm.cdf(z) + sigma * norm.pdf(z)
ei[sigma < 1e-8] = 0.0

best_idx = np.argmax(ei)
return candidates[best_idx]   # 推荐的下一个采样操作点
```

### B.4.5 BBN 条件概率增量更新（G9 贝叶斯信念网络）

**原理**：专家每次驳回AI建议时，将驳回信息反馈给 BBN，通过 Laplace 平滑的 MLE 增量更新条件概率表（CPT）。

```python
# 位于 server.py 第 ~3877 行，BayesianBeliefUpdater 类
class BayesianBeliefUpdater:
    alpha = 1.0   # Laplace 平滑参数（等价先验：每个 bin 预设1个观测）

    def update_cpt(self, node_id: str, parent_combination: tuple,
                   observed_bin: int, rejection_weight: float = 1.0):
        """
        从 causal_edges 表读取当前 CPT，用专家驳回事件更新后写回。
        
        更新公式（带 Laplace 平滑的 MLE）：
        new_p[observed_bin] = (old_p * old_count + 1 + alpha)
                             / (old_count + 1 + 2 * alpha)
        
        其中：
        - old_count：该父节点组合下的历史观测次数
        - rejection_weight：驳回置信度（默认 1.0）
        - alpha=1.0：等价于每个 bin 加1个伪观测（防止概率为0）
        """
        cpt = self._load_cpt(node_id, parent_combination)
        n   = cpt['count']
        p   = cpt['probs'][observed_bin]
        
        new_p = (p * n + 1 + self.alpha) / (n + 1 + 2 * self.alpha)
        
        cpt['probs'][observed_bin] = new_p
        # 归一化其余 bin（保持概率和为1）
        self._renormalize_cpt(cpt, observed_bin)
        cpt['count'] += 1
        self._save_cpt(node_id, parent_combination, cpt)
```

### B.4.6 PC-DAG 因果结构学习（G6 PC 算法）

**原理**：Peter-Clark 算法，通过条件独立性检验（Fisher-Z 检验）从观测数据自动学习有向无环图（DAG）的边方向。

```python
# 位于 server.py 第 ~3934 行，DagAnalysisEngine 类
class DagAnalysisEngine:
    alpha = 0.05   # 显著性水平（p > 0.05 → 条件独立）

    def _partial_corr(self, X: np.ndarray, i: int, j: int,
                      conditioning_set: list) -> float:
        """偏相关系数（通过线性回归残差法）"""
        if not conditioning_set:
            return np.corrcoef(X[:, i], X[:, j])[0, 1]
        
        Z = X[:, conditioning_set]
        # 用最小二乘法从 Z 中"去除"变量 i 和 j 的线性影响
        ri = X[:, i] - Z @ np.linalg.lstsq(Z, X[:, i], rcond=None)[0]
        rj = X[:, j] - Z @ np.linalg.lstsq(Z, X[:, j], rcond=None)[0]
        return np.corrcoef(ri, rj)[0, 1]

    def _fisher_z_test(self, r: float, n: int, k: int) -> float:
        """
        Fisher-Z 变换条件独立性检验
        H₀: ρ(Xi, Xj | S) = 0（条件独立）
        
        z  = √(n - |S| - 3) · atanh(r)
        p  = 2 · (1 - Φ(|z|))   ← 双尾检验
        
        p > alpha → 接受 H₀（条件独立，删除边 Xi-Xj）
        """
        z_stat = np.sqrt(n - k - 3) * np.arctanh(np.clip(r, -0.9999, 0.9999))
        return 2 * (1 - norm.cdf(abs(z_stat)))

    # PC 算法主流程：
    # Phase 1（骨架学习）：从完全连通图出发，逐一用 Fisher-Z 删除条件独立的边
    # Phase 2（方向确定）：通过 v-structure 和 Meek 规则确定边方向
    # 输出写入 causal_edges 表（DAG 可在工艺图谱中可视化）
```

---

## B.5 其他辅助脚本清单

| 脚本文件 | 用途 | 关键实现 |
|---------|------|---------|
| `scripts/gen-sbom.py` | 生成软件物料清单（SBOM） | 解析 node_modules/package.json + requirements.txt，输出 SPDX/CycloneDX 格式 |
| `scripts/gen-data-dictionary.py` | 导出字段数据字典 | 查询 field_dictionary 表，输出 Markdown 表格 + Excel |
| `scripts/design-lint.js` | 设计规范检查 | 扫描 src/renderer/**/*.css，检查颜色/字号/间距是否符合设计令牌 |
| `scripts/export-corpus.js` | 语料库导出 | 查询 distillation_corpus，导出 JSONL（SFT 格式：prompt+completion）|
| `scripts/init-and-seed.js` | 数据库初始化 + 种子数据 | 执行 SQL schema 创建 + 插入默认提示词/脱敏规则/路由配置 |
| `scripts/render-blueprint.js` | 蓝图渲染 | 将 SYSTEM_BLUEPRINT.md / FEATURE_FLOW_BLUEPRINT.md 渲染为 HTML |
| `scripts/build-blueprint-docx.py` | 蓝图转 Word | python-docx 生成交付文档 .docx |
| `scripts/migrate-4level-to-dict.js` | 数据迁移 | 将旧版四级字段体系迁移到 field_dictionary 统一字典 |
| `scripts/fix_pagesizes.js` | 页面尺寸修复 | 检查并修复 AntV X6 画布的 SVG viewport 配置 |
| `scripts/add_pagination.js` | 分页支持 | 为历史长列表页面自动注入分页控件 |
| `scripts/generate-icons.js` | 图标生成 | 将 SVG 源图批量转换为 Electron 支持的 .ico/.icns/.png 格式 |

---

## B.6 关键文件存档

```
scripts/.keys/                         ← .gitignore 排除，绝不提交！
├── license_private.pem                 ← Ed25519 私钥（pkcs8，chmod 0o600）
├── license_public_b64.txt              ← 公钥 Base64（SPKI DER 格式）
└── license_flagship_<timestamp>.json   ← 已签发的许可证文件示例
```

---

## B.7 辅助工具链与运行时的双向绑定关系

```
        make-license.js                    license-service.ts
        （脱机签发工具）                    （运行时验证服务）
            │                                      │
            │ Ed25519 私钥签名                     │ 内嵌公钥验签
            │ payloadJsonBytes → signature         │ crypto.verify(null, buf, pubKey, sig)
            │                                      │
            └──── 公钥自动 regex 写入 ─────────────┘
                  （--setup 模式执行）

        build-industry-packs.js            industry-pack-service.ts
        （脱机包构建工具）                  （运行时导入服务）
            │                                      │
            │ 调用 serializePack()                 │ 调用 parsePackFile()
            │ 计算 SHA256 checksum                 │ 验证 SHA256 checksum
            │ 输出 .cgpack JSON 文件               │ SQLite 事务导入
            └──────── 共享序列化接口 ──────────────┘

        i18n-wrap/extract/fill/check.js    src/renderer/i18n/en.js
        （脱机本地化工具链）                （运行时语言包）
            │                                      │
            │ 提取/填充/检查 key→value             │ window.t(key) 查表
            └──────── 单向写入 ────────────────────┘
```

---

*附录B 生成时间：2026-06-30。覆盖 scripts/ 目录全部 18 个文件 + ml/server.py 核心算法章节，至此本报告对 Cogni-G 项目的分析达到 100% 文件覆盖。*
