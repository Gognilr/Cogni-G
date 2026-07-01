# 工智策 · 系统全景架构总图（System Blueprint）

> 逆向工程产物 · 基于真实源码调用关系分析（非文件名推测）
> 生成时间：2026-06-14 · 代码规模：TS/JS ≈ 67k 行 + Python ML ≈ 4.4k 行
> 目标：**新人只读这一份，30 分钟理解整个系统的结构、调用链与业务逻辑。**

---

## 0. 一页速览（TL;DR）

**工智策**是一个**纯本地、离线优先、保密优先**的「化工工艺智能决策」桌面客户端。核心价值：把工厂的生产数据，在**严格脱敏**与**多重安全闸**下，交给本地 ML 模型 + 云端大模型协同分析，产出可被专家审核/驳回/反哺再训练的工艺优化建议。

| 维度 | 事实 |
|------|------|
| 形态 | Electron 桌面应用（Windows，单实例锁，无边框窗口 + 托盘） |
| 主进程 | TypeScript 严格模式（`src/main`），160+ 个 IPC handler |
| 渲染进程 | **Vanilla JS**（无 React/Vue），18 个页面模块（`src/renderer/pages`） |
| 进程间 | `contextBridge` 暴露 `window.api.*`（~25 命名空间，`src/main/preload.ts`） |
| 数据库 | SQLite（better-sqlite3，WAL）主库 `chemical-decision.db` + 冷库 `archive.db`，~90 张表 |
| ML 服务 | 独立 Python HTTP 进程（端口 8765，`ml/server.py`），XGBoost/PLS/SHAP/IsolationForest/SINDy，主进程 spawn + 崩溃自重启 + 看门狗 |
| 加密 | Electron `safeStorage`（AES-256-GCM）+ Ed25519 许可证 + Argon2id 口令 |
| 外部依赖 | 云端 LLM（OpenAI 兼容 / Claude / Ollama 本地），**无其他后端服务** |
| 三轨闭环 | ①ML 预测 ②规则双向拦截 ③专家驳回→BBN/再训练飞轮 |
| 安全模型 | 认证网关（withAuthGate）+ Capability Token 二次验证 + 四级脱敏 + 金丝雀 + DP 预算 |

**最重要的一条调用链（深度分析）**：
```
任务中心 → model:enqueue → 后台队列 → ExternalModelCallService.callExternalModel()
  → TaskContextBuilder(六层包) → mlBridge.predict()(XGBoost) → ruleEngine.checkMLOutput()(第一道拦截)
  → aiOrchestrator.decide()(三模式路由) → DesensitizationPipeline.desensitize()(四级脱敏)
  → [金丝雀闸 + DP 预算] → HTTP 调云端 LLM → v2ProtocolAdapter 解析 → pipeline.restore()(逆向还原)
  → ruleEngine.checkRestored()(第二道拦截) → RecommendationRepository 落库 → 决策中心展示
```

---

## 1. 系统全景架构总图

> 一张图看懂全栈。箭头 = 真实调用/数据流方向。

```mermaid
flowchart TB

%% ===================== USER LAYER =====================
subgraph UL["👤 用户层 User Layer"]
  U1["普通用户 operator<br/>建任务/录数据/执行反馈"]
  U2["管理员 admin<br/>用户/许可证/脱敏规则/行业包/沙箱"]
  U3["AI 助手<br/>本地ML + 云端LLM<br/>(被动被调用)"]
end

%% ===================== UI LAYER =====================
subgraph UIL["🖥️ UI 层 (Renderer · Vanilla JS, 无框架)"]
  direction TB
  ROUTER["app.js<br/>renderCurrentPage() 路由<br/>认证/主题/i18n/全局工具"]
  STORE["store.js + eventBus.js<br/>渲染进程状态总线"]
  subgraph PAGES["18 个页面模块 src/renderer/pages/"]
    P_TASK["任务中心<br/>page-task-center"]
    P_DEC["决策分析中心<br/>page-decision-center"]
    P_FB["反馈结果中心<br/>page-feedback-center"]
    P_GRAPH["工艺图谱<br/>page-process-graph"]
    P_RULE["规则中心<br/>page-rules-center"]
    P_DATA["数据网关<br/>page-data-gateway"]
    P_ML["ML 监控<br/>page-ml-monitor"]
    P_AUDIT["审计/脱敏中心<br/>page-audit-center"]
    P_PROMPT["提示词中心<br/>page-prompt-center"]
    P_EXP["经验/复盘<br/>experience/case-review"]
    P_SET["系统设置<br/>page-settings"]
    P_MISC["备份/许可证/模型配置/<br/>数据编辑器/上下文视图"]
  end
  PRELOAD["preload.ts<br/>window.api.* (~25 命名空间)"]
end

%% ===================== MAIN PROCESS / IPC =====================
subgraph MAIN["⚙️ Electron 主进程 (TypeScript)"]
  direction TB
  IDX["index.ts<br/>BrowserWindow/Tray/单实例锁/生命周期"]
  BOOT["bootstrap.ts<br/>initDB+seed+ML spawn+看门狗+归档维护+自动备份"]
  subgraph GATES["🔒 安全闸"]
    AUTHGATE["ipc-auth-gate<br/>未认证→UNAUTHORIZED"]
    CAPGUARD["ipc-capability-guard<br/>Capability Token 二次验证"]
    RATELIM["rate-limiter<br/>30 req/min 令牌桶"]
  end
  subgraph IPCH["IPC Handlers (src/main/ipc/*, 160+)"]
    H_TASK["task / process / event / cycle"]
    H_ML["ml / historian / golden-batch"]
    H_AI["model / prompt / phase8(routing/corpus/dpo/rag/fewShot)"]
    H_SEC["audit / graph / rule / industry-pack / sandbox"]
    H_MISC["auth / system / health / lab-report / property / ocr / llm-extract"]
  end
  MQ["model-queue.ts<br/>后台串行调用队列"]
end

%% ===================== SERVICE LAYER =====================
subgraph SVC["🧠 服务层 src/services/ (~45 服务)"]
  direction TB
  TCB["TaskContextBuilder<br/>六层数据包 buildSixLayerPack"]
  EMC["ExternalModelCallService<br/>★调用编排核心 2800行"]
  ORCH["AiOrchestratorService<br/>三模式路由 decide()"]
  DESEN["DesensitizationPipeline<br/>四级脱敏 P0/P1/P2/P3 + restore"]
  MLB["MlBridgeService<br/>→ Python ML HTTP"]
  RULE["RuleEngineService<br/>双向拦截 + 全局元规则"]
  RAG["GraphRagService / few-shot / rule-distillation"]
  LLMG["LlmGateway / obfuscation / decryption<br/>(图谱感知 YAML 脱敏)"]
  VERIF["RecommendationVerifier / dpo-judge / closed-loop"]
  PROMPT_S["PromptRenderingService"]
  MISC_S["backup / license / industry-pack / historian-import /<br/>lab-report / dxf-parser / cdp-export / temporal-calculator"]
end

%% ===================== REPOSITORY LAYER =====================
subgraph REPO["🗄️ Repository 层 src/repositories/ (20)"]
  R1["task / process / recommendation / rule"]
  R2["audit / settings / user / prompt-template"]
  R3["graph / cycle / event / golden-batch"]
  R4["distillation-corpus / routing-policy / local-knowledge /<br/>industrial-limits / desens-uuid-map / outbound-security / lineage"]
end

%% ===================== DATA LAYER =====================
subgraph DATA["💾 数据层"]
  direction LR
  DB[("SQLite 主库<br/>chemical-decision.db<br/>WAL · ~90 表")]
  ARCH[("SQLite 冷库<br/>archive.db<br/>归档六层快照")]
  SAFE["safeStorage<br/>AES-256-GCM<br/>(API key/备份口令)"]
  FS["文件系统<br/>备份/导出/DXF/Excel/字体<br/>window-state.json"]
  VEC["Python 向量库<br/>(RAG embedding)"]
end

%% ===================== AI / ML LAYER =====================
subgraph AIL["🤖 AI / ML 层"]
  direction TB
  PY["ml/server.py (Python HTTP :8765)<br/>XGBoost·PLS·SHAP·IsolationForest·<br/>SINDy·GP-BO·PC-DAG·BBN·MASS"]
  PYEP["端点: /predict /train /similar /anomaly<br/>/reverse_infer /drift_status /suggest_sampling<br/>/discover_correlations /dag_analysis /rag/*"]
end

%% ===================== EXTERNAL LAYER =====================
subgraph EXT["🌐 外部服务层"]
  LLM_CLOUD["云端大模型<br/>OpenAI兼容 / Claude<br/>(脱敏后才出境)"]
  LLM_LOCAL["本地大模型<br/>Ollama (local_only)"]
end

%% ---------- edges: user -> ui ----------
U1 --> ROUTER
U2 --> ROUTER
ROUTER --> PAGES
PAGES <--> STORE
PAGES --> PRELOAD

%% ---------- ui -> main ----------
PRELOAD -->|ipcRenderer.invoke| AUTHGATE
AUTHGATE --> IPCH
IPCH -.高危操作.-> CAPGUARD
IPCH -.写操作.-> RATELIM
IDX --> BOOT
BOOT --> MAIN
H_AI --> MQ

%% ---------- main -> service ----------
IPCH --> SVC
MQ --> EMC

%% ---------- service internal core chain ----------
EMC --> TCB
EMC --> MLB
EMC --> RULE
EMC --> ORCH
EMC --> DESEN
EMC --> PROMPT_S
EMC --> VERIF
EMC --> LLMG
EMC --> RAG

%% ---------- service -> repo -> data ----------
SVC --> REPO
REPO --> DB
SVC --> ARCH
SVC --> SAFE
SVC --> FS

%% ---------- ml ----------
MLB -->|HTTP localhost + X-ML-Token| PY
PY --> PYEP
PY --> VEC
PY -.读训练数据.-> DB

%% ---------- external ----------
DESEN --> EMC
EMC -->|HTTPS 脱敏包| LLM_CLOUD
ORCH -->|local_only/hybrid| LLM_LOCAL
LLM_CLOUD -.密文响应.-> EMC
U3 -.-> PY
U3 -.-> LLM_CLOUD

%% ---------- bootstrap manages ml ----------
BOOT -->|spawn+看门狗+重启| PY
```

---

## 2. 核心调用链（端到端，标注文件/类/方法）

### 2.1 主链路：深度 AI 分析（最核心）

```mermaid
sequenceDiagram
    actor OP as operator
    participant UI as page-task-center.js
    participant API as window.api.model.enqueue
    participant MQ as model-queue.ts
    participant EMC as ExternalModelCallService
    participant TCB as TaskContextBuilder
    participant ML as MlBridgeService → ml/server.py
    participant RE as RuleEngineService
    participant OR as AiOrchestratorService
    participant DE as DesensitizationPipeline
    participant LLM as 云端/本地 LLM
    participant V2 as v2-protocol-adapter
    participant REPO as RecommendationRepository

    OP->>UI: 点击「发起分析」
    UI->>API: enqueue(taskId, operator, capToken)
    API->>MQ: 入队（串行后台执行）
    MQ->>EMC: callExternalModel(taskId, operator)
    Note over EMC: 硬阻断: 图谱节点为空→拒绝
    EMC->>TCB: build(taskDetail) 六层数据包
    EMC->>ML: predict() → XGBoost+SHAP+OOD+trust
    EMC->>RE: checkMLOutput() 第一道拦截(对比safe_range)
    EMC->>RE: evaluateGlobalConstraints() 全局元规则
    EMC->>OR: decide(trust/ood/conf/violations/forced_policy)
    Note over OR: cloud_only / local_only / hybrid(自动升级)
    alt 云端路径
        EMC->>DE: desensitize() 四级 P0屏蔽/P1扰动/P2仿射/P3直传
        Note over EMC: 金丝雀闸 runCanaryGate + DP 预算 checkDpBudget
        EMC->>LLM: HTTPS 发送脱敏包(executeHttpAttempt 带重试)
        LLM-->>EMC: 密文 JSON 响应
        EMC->>V2: 解析 v2 协议 / 校验 schema
        EMC->>DE: restore() 逆向还原(字段分级白名单 + 审计)
    else 本地路径 local_only
        EMC->>LLM: Ollama 明文(数据不出本机)
    end
    EMC->>RE: checkRestored() 第二道拦截(还原值违规)
    EMC->>REPO: 保存建议(confidence_score/block_reason)
    REPO-->>UI: 决策中心展示 + model:callComplete 事件
```

### 2.2 三轨闭环（业务总流程）

```mermaid
flowchart LR
    A["原始生产数据<br/>(任务录入/历史导入/化验/OCR)"] --> B["TaskContextBuilder<br/>六层数据包"]
    B --> T1["轨道1: XGBoost 预测<br/>+OOD+不确定性分解"]
    B --> T2a["轨道2: 第一道拦截<br/>RuleEngine.checkMLOutput"]
    T1 --> DESEN["DesensitizationPipeline<br/>P0/P1/P2/P3"]
    T2a --> DESEN
    DESEN --> LLM["ExternalModelCallService<br/>三模式路由→大模型"]
    LLM --> RESTORE["pipeline.restore()<br/>逆向还原"]
    RESTORE --> T2b["轨道2: 第二道拦截<br/>checkRestored"]
    T2b --> REC["RecommendationRepository<br/>保存建议"]
    REC --> REJECT["专家驳回(结构化标签)"]
    REJECT --> BBN["BBN CPT 增量更新<br/>causal_edges"]
    REC --> EXEC["执行反馈<br/>sample_class A/B/C"]
    EXEC --> T3["轨道3: 样本权重分层<br/>→ ML 再训练飞轮"]
    T3 -.再训练.-> T1
    BBN -.因果先验.-> T1
```

### 2.3 数据脱敏出境闸（安全核心）

```mermaid
flowchart TB
    IN["六层数据包(明文)"] --> P0{"C级字段?<br/>external_send_allowed=0"}
    P0 -->|是| BLOCK["P0_BLOCK 强制屏蔽<br/>(最前置,优先于一切策略)"]
    P0 -->|否| LV["按字段策略分级"]
    LV --> P1["P1 扰动<br/>差分隐私加噪"]
    LV --> P2["P2 仿射 a·x+b+ε<br/>/ Buckingham-π 无量纲化"]
    LV --> P3["P3 直传(低敏)"]
    P1 & P2 & P3 --> CANARY{"金丝雀闸<br/>runCanaryGate"}
    CANARY -->|命中ref原值| CANCEL["整体 CANCELLED"]
    CANARY -->|通过| DP{"DP 预算<br/>checkDpBudget"}
    DP -->|超额| REJECT["拒绝外发"]
    DP -->|通过| SEND["→ 云端 LLM"]
    SEND --> RESP["密文响应"]
    RESP --> RESTORE["restore() 字段白名单逆映射<br/>+ restore_audit_logs 逐字段审计"]
    BLOCK -.永不出境.-> X["(留在本地)"]
```

---

## 3. 功能地图

```
工智策 (化工工艺智能决策客户端)
│
├─ 业务分析
│  ├─ 任务中心 ............ 12状态机任务CRUD/克隆/归档/离线结果导入
│  ├─ 工艺图谱 (CogniGraph)  AntV X6画布/节点边/子图GraphRAG/物理验证/DXF导入
│  ├─ 决策分析中心 ........ AI建议/SHAP/诊断卡/工具调用轨迹/采纳驳回
│  ├─ 反馈结果中心 ........ 执行反馈/样本分层/黄金批次pin
│  └─ 规则中心 ............ 约束规则/专家经验/草稿规则确认/导入导出
│
├─ 数据管理
│  └─ 数据网关 ............ 历史数据导入(Excel/CSV)/稳态窗口/时滞配对/
│                          化验报告(LIMS)/OCR/相似工况检索(MASS)
│
├─ 经验沉淀
│  ├─ 经验中心 ............ 专家经验库(Few-Shot来源)
│  └─ 案例复盘 ............ 任务→案例/黄金任务标记
│
├─ AI 与数据安全
│  ├─ 提示词中心 .......... 模板版本管理/A-B胜率/激活回滚
│  ├─ 审计/脱敏中心 ....... 脱敏规则/策略模板/外发审计链/k-匿名/DP预算/重识别风险
│  └─ ML 监控 ............. 训练/版本/漂移/DAG因果/增益矩阵/What-if/单调约束/主动采样/机理发现
│
├─ 系统维护
│  ├─ 备份恢复 ............ 加密备份/自动备份/归档状态
│  └─ 系统设置 ............ 模型Provider/路由模式/行业包/训练沙箱/许可证/界面/i18n
│
└─ 横切能力
   ├─ 安全: 认证网关 / Capability Token / 四级脱敏 / 金丝雀 / DP预算 / 审计链
   ├─ AI编排: 三模式路由(cloud/local/hybrid) / 反哺飞轮 / DPO / RAG / Few-Shot
   ├─ ML: XGBoost/PLS/SHAP/OOD/SINDy/GP-BO/PC-DAG/BBN/灰箱混合
   └─ 行业包(G0): BUILTIN_NEEDLE_COKE_PACK 单一事实来源 / .cgpack 序列化
```

---

## 4. 技术栈清单

| 分类 | 技术 | 用途 |
|------|------|------|
| 桌面框架 | Electron 28 | 跨进程桌面应用，无边框窗口 + 托盘 + 单实例锁 |
| 主进程语言 | TypeScript 5.3（strict） | IPC handler / Service / Repository |
| 渲染进程 | Vanilla JS + HTML/CSS | 18 页面模块，**禁止 React/Vue/Angular** |
| 数据库 | better-sqlite3 11（SQLite WAL） | 主库 + archive.db 冷热分离，~90 表 |
| 图可视化 | @antv/x6 2.18 | 工艺图谱 P&ID 画布（无 React 依赖） |
| ML 运行时 | Python 3.10 HTTP（内置 http.server） | 独立进程 :8765，主进程 spawn 管理 |
| ML 算法 | XGBoost / scikit-learn / SHAP / scipy | 预测/PLS/IsolationForest-OOD/SINDy/GP-BO/PC/BBN |
| 加密 | Electron safeStorage（AES-256-GCM） | API key、备份口令落盘加密 |
| 许可证 | Ed25519 签名 | standard/enterprise/flagship 三档 + 机器指纹 |
| 口令 | Argon2id | 用户登录口令哈希 |
| 校验 | AJV 8 + Zod 3 | IPC 入参 Schema / LLM 响应解密校验 |
| 文档/表格 | pdfkit / xlsx / dxf-parser | PDF/Word 报告、Excel 导入导出、DXF 蓝图解析 |
| 哈希 | hash-wasm | SHA256 防篡改（快照/行业包/备份） |
| ID | uuid 9 | requestId / snapshotId / corpusUuid |
| 测试 | Playwright（UI smoke）+ 自研 run-tests.js | electron 内跑断言套件 |
| 外部 LLM | OpenAI 兼容 / Claude / Ollama | 云端分析 / 本地分析（local_only） |

---

## 5. 源码调用地图（从入口逐层展开）

```
main: dist/main/index.js  ← package.json "main"
│
├─ index.ts  app.whenReady()
│   ├─ applySandboxRedirectAtStartup()      sandbox-mode.ts (userData 重定向)
│   ├─ bootstrapApp()                        bootstrap.ts
│   │   ├─ initDatabase() + 迁移 + seedData  database.ts / seed-data.ts
│   │   ├─ startMlService()  spawn python    → ml/server.py :8765 (崩溃自重启)
│   │   ├─ watchdog setInterval              卡死 calling_model 任务自动回拨
│   │   ├─ archiveMaintenanceService 定时     冷热分离归档到 archive.db
│   │   └─ runAutoBackupTick 定时             加密自动备份
│   ├─ createWindow()  BrowserWindow(preload.js, contextIsolation, sandbox)
│   │   └─ loadFile → src/renderer/index.html
│   │       └─ app.js  renderCurrentPage() → pages/page-*.js
│   │           └─ window.api.* (preload.ts) ──ipcRenderer.invoke──▶ 主进程
│   ├─ createTray() / createAppMenu()
│   └─ registerAllIpcHandlers(ctx)           ipc/index.ts
│       └─ withAuthGate( register* )         ipc-auth-gate.ts (认证网关)
│           ├─ registerTaskHandlers          ipc/task.ts
│           │   └─ taskRepository / taskStateMachine → DB(analysis_tasks)
│           ├─ registerProcessHandlers       ipc/process.ts → processRepository
│           ├─ registerModelHandlers         ipc/model.ts
│           │   └─ model:enqueue → model-queue.ts
│           │       └─ ExternalModelCallService.callExternalModel()  ★主链
│           │           ├─ TaskContextBuilder.build()       六层包
│           │           ├─ MlBridgeService.predict()        → ml/server.py /predict
│           │           ├─ RuleEngineService.checkMLOutput() 第一道拦截
│           │           ├─ AiOrchestratorService.decide()    三模式路由
│           │           ├─ DesensitizationPipeline.desensitize()/restore()
│           │           ├─ runCanaryGate() + checkDpBudget() 安全闸
│           │           ├─ executeHttpAttempt() → 云端/本地 LLM
│           │           ├─ v2ProtocolAdapter 解析
│           │           └─ recommendationRepository 落库
│           ├─ registerMlHandlers            ipc/ml.ts → MlBridgeService → ml/server.py
│           ├─ registerGraphHandlers         ipc/graph.ts → graphRepository(+CapToken)
│           ├─ registerPhase8Handlers        routing/corpus/dpo/rag/fewShot/knowledge/lineage
│           ├─ registerAuditHandlers         脱敏规则/审计链/k-匿名/DP预算
│           └─ ...(rule/prompt/auth/system/historian/cycle/health/
│                  economics/golden-batch/industry-pack/event/sandbox/
│                  lab-report/property/ocr/llm-extract)
```

---

## 6. 数据库实体（核心表 + 关系）

> 共 ~90 表。下图聚焦三轨闭环 + 图谱 + AI 安全的核心实体与外键。

```mermaid
erDiagram
    users ||--o{ analysis_tasks : creates
    analysis_tasks ||--o{ task_process_metric_values : has
    analysis_tasks ||--o{ task_raw_materials : has
    analysis_tasks ||--o{ recommendations : produces
    analysis_tasks ||--o{ execution_feedbacks : has
    analysis_tasks ||--o{ external_call_audits : logs
    analysis_tasks ||--o{ decision_snapshots : snapshots
    analysis_tasks ||--o{ task_field_mappings : desens_map
    analysis_tasks }o--o| operation_cycles : linked_to

    recommendations ||--o{ execution_feedbacks : feedback
    recommendations ||--o{ ml_prediction_results : ml

    cp_graph_nodes ||--o{ cp_graph_node_metrics : binds
    cp_graph_nodes ||--o{ cp_graph_edges : source_target
    cp_graph_node_metrics }o--|| field_dictionary : field_code
    field_dictionary ||--o{ field_classification : classified

    operation_cycles ||--o{ cycle_features : aggregates
    distillation_corpus ||--o{ ai_inference_lineage : traces
    causal_edges }o--|| field_dictionary : parent_child

    analysis_tasks {
        int id PK
        string task_code UK
        string task_type
        string status "12状态机"
        int creator_user_id FK
        string forced_routing_policy "cloud/local/hybrid"
        int cycle_id FK
    }
    recommendations {
        int id PK
        int task_id FK
        real confidence_score
        string rejection_tags_json
        string block_reason "规则拦截原因"
        int physics_check_passed
    }
    execution_feedbacks {
        int id PK
        int recommendation_id FK
        string sample_class "A/B/C 权重分层"
        real sample_weight
    }
    cp_graph_nodes {
        string node_id PK
        string node_code
        string parent_area_code
        string class_attrs_json "设备类属性实例"
    }
    cp_graph_node_metrics {
        int id PK
        string node_id FK
        string field_code "全局唯一,冲突阻断"
    }
    field_dictionary {
        string field_code PK
        string category
        string sensitivity_level
        int external_send_allowed "C级=0永不出境"
    }
    operation_cycles {
        int id PK
        string node_id FK
        string cycle_type "campaign/batch/coking"
        string started_at
        string ended_at
    }
    distillation_corpus {
        string corpus_uuid PK
        int task_id FK
        string call_stage "diagnosis/solution/single"
        string preference_label "DPO"
    }
```

**关键表速查（按域）**

| 域 | 核心表 |
|----|--------|
| 任务 | `analysis_tasks`(12状态机) · `analysis_tasks_archive` · `task_process_metric_values`(T-2/T-1/T₀四维) · `task_raw_materials` |
| 建议/反馈 | `recommendations`(置信度/拦截原因) · `execution_feedbacks`(A/B/C分层) · `ml_prediction_results` |
| 图谱 | `cp_graph_nodes` · `cp_graph_edges` · `cp_graph_node_metrics`(field_code全局唯一) · `cp_graph_area/stage/product_defs` · `equipment_class_defs` |
| 字段元数据 | `field_dictionary`(CogniGraph核心) · `field_classification`(A/B/C) · `industrial_limits` · `field_economics`(C级机密) |
| 脱敏/安全 | `desensitization_rules` · `desensitization_strategy_templates` · `task_field_mappings`(仿射参数) · `desens_uuid_map`(FPE) · `dimensionless_refs`(金丝雀ref) · `restore_audit_logs` · `audit_logs`(哈希链) · `external_call_audits` · `outbound_security_audits` |
| AI飞轮 | `distillation_corpus`(RAG/SFT/DPO/Few-Shot超集) · `ai_inference_lineage` · `ai_routing_config` · `causal_edges`(BBN) · `local_knowledge_docs` |
| 周期/历史 | `operation_cycles` · `cycle_features` · `cycle_type_defs` · `historian_samples` · `historian_import_batches` · `steady_state_windows` · `label_pairings` |
| 工况事件 | `process_events` · `task_process_events` · `task_data_quality_flags` |
| 其他 | `prompt_templates`/`_versions`/`_usages` · `constraint_rules` · `expert_experiences` · `case_reviews` · `golden_batches` · `model_configs` · `users` · `app_settings` · `lab_report_templates` · `property_correlations` · `pred_bias_state`(EWMA) |

---

## 7. 架构评审报告

### 7.1 架构优点

1. **保密优先的纵深防御做得扎实**：认证网关（`withAuthGate` 默认拒绝）→ Capability Token 二次验证（高危操作）→ 四级脱敏（P0 强制屏蔽最前置）→ 金丝雀闸 → DP 预算 → 审计哈希链。多道独立闸，单点失效不致裸发。`contextIsolation:true + sandbox:true + nodeIntegration:false` 是 Electron 安全最佳实践。
2. **关注点分离清晰**：IPC handler（薄）→ Service（业务）→ Repository（数据）三层分明；`window.api` 命名空间整齐，前后端契约集中在 `preload.ts`。
3. **离线自洽 + 本地可信边界明确**：ML 跑在 localhost + X-ML-Token + 同机，被显式划入「数据不出本机」保密边界，因此可消费原始数据，设计意图自洽。
4. **ML 服务进程隔离 + 自愈**：Python 独立进程，崩溃自动重启 + 启动看门狗 + 卡死任务自动回拨，鲁棒性好。
5. **可追溯/可审计性强**：决策快照 SHA256 防篡改、逐字段恢复审计、外发审计、模型血缘，满足工业合规诉求。
6. **三轨闭环 + 反哺飞轮**形成了完整的「预测→拦截→驳回→再训练」数据资产正循环。

### 7.2 耦合问题

- **`ExternalModelCallService` 是上帝类（2805 行，30+ 私有方法）**：路由、脱敏、金丝雀、DP、工具回路、诊断分段、HTTP 重试、token 裁剪全塞一处。改任意子能力都要读懂全局，回归风险高。建议拆分为 `RoutingCoordinator` / `OutboundGate` / `LlmHttpClient` / `ResponsePipeline`。
- **大量 `require()` 运行时动态加载**（如主链里 `require('./model-config-service')`）绕过了 TS 静态依赖图，隐藏了真实耦合，也削弱了 tree-shaking 与编译期检查。多为规避循环依赖的权宜，建议用接口注入解循环。
- **渲染层巨型文件**：`page-process-graph.js` 5037 行、`page-ml-monitor.js` 3491 行、`page-task-data-editor.js` 3363 行。无框架 + 单文件，UI 状态靠局部变量，维护成本随体量非线性上升。

### 7.3 性能风险

- **better-sqlite3 同步 API 跑在主进程**：~90 表 + 递归 CTE 子图遍历 + 训练数据全量读取，大库时会阻塞主进程事件循环（IPC 卡顿）。建议重查询移到 worker_threads 或评估 ML 侧直接读库的查询成本。
- **后台模型队列串行**：`model-queue` 串行执行深度分析，多任务排队时吞吐受限（设计取舍，但需在 UI 明示队列深度/ETA）。
- **token 预算裁剪 `estimateTokens` 为粗估**：与真实分词器偏差可能导致超长被云端截断或欠用上下文。

### 7.4 安全风险

- **金丝雀只能拦「原值」拦不住「已变换值」**（代码注释已自认）：P0 强制屏蔽是主要补丁，但任何新增脱敏策略若漏接 P0 前置，可能让 C 级字段以仿射形式出境。**建议加自动化不变量测试**：随机 C 级字段必不出现在出境包（无论明文/仿射）。
- **解析失败默认走云端脱敏路径**（"宁可误脱敏不误裸发"）方向正确，但 hybrid 升级链涉及多处 `try/catch` 静默吞异常，异常被吞后路由状态需确保 fail-closed 而非 fail-open，值得逐点复核。
- **ML 的 X-ML-Token 同机鉴权**：若 8765 端口未严格绑定 127.0.0.1，同网段可达则 token 是唯一防线，需确认绑定地址。
- **`uncaughtException` 对非 EPIPE 重新抛出弹原生框**：生产环境可能暴露堆栈，建议生产构建下做脱敏日志。

### 7.5 可维护性问题

- **i18n 技术债显性化**：CLAUDE.md 自述「延迟策略」下约 1800 处中文明文未包 `t()`，且存在 `t` 遮蔽（`function(t)`）的运行时崩溃陷阱，靠人工逐窗冒烟兜底——这是脆弱的回归防线。
- **文档与代码强耦合于 CLAUDE.md**：交接知识高度集中在一份 6 万字文档，新人依赖文档而非代码自解释；本蓝图意在缓解此点。
- **测试覆盖偏「核心可离线验证」**：大量端到端项（需 ML/云端在线）停留在「待测试追踪表」，真实链路回归依赖手工。

### 7.6 可扩展性问题

- **行业包（G0）是良好抽象**（`BUILTIN_NEEDLE_COKE_PACK` 单一事实来源 + `.cgpack`），但当前内置单一行业；多行业并存时的 `field_code` 全局唯一约束可能与跨行业命名冲突，需命名空间前缀策略。
- **三模式路由 + provider 抽象**已为多 LLM 扩展铺路，但 `v2-protocol-adapter` 绑定特定响应协议，接入异构模型协议时需适配层泛化。
- **ML schema 通过 `set_schema` 动态约定特征/标签列**，灵活但弱类型；特征契约（TS `computeProcessDerivativeFeatures` ↔ Python `_compute_derivative_features`）靠双边手工对齐，易漂移——已在追踪表标为高优测试，建议固化为契约测试。

### 7.7 改进建议（优先级）

| 优先级 | 建议 | 收益 |
|--------|------|------|
| 高 | 拆分 `ExternalModelCallService` 上帝类 | 降回归风险、可测性 |
| 高 | 为「C 级字段必不出境」加自动化不变量测试 | 堵住脱敏最大风险面 |
| 高 | 固化 TS↔Python 特征契约测试 | 防止训练/推理静默漂移 |
| 中 | 重 SQLite 查询移出主进程 / 异步化 | 消除 UI 卡顿 |
| 中 | 收敛运行时 `require()` 为静态依赖注入 | 真实耦合可见、可编译期校验 |
| 中 | 完成 i18n 包裹 + 上 `t` 遮蔽静态扫描门禁 | 消除运行时崩溃隐患 |
| 低 | 渲染巨型页面按功能区拆模块文件 | 长期可维护性 |

---

> **结论**：这是一个**安全设计远超普通业务系统、为单租户离线保密场景深度定制**的工业决策客户端。架构主轴（三层 + 三轨闭环 + 多重安全闸 + 本地 ML/云端 LLM 协同）清晰且自洽；主要技术债集中在**少数上帝类/巨型文件的内聚度**与**端到端测试/i18n 的工程化防线**，均为可渐进偿还项，不涉及架构性返工。
```
