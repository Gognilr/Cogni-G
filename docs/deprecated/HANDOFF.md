# 工智策 · AI 工作交接文档

**最后更新：2026-05-30**

---

## 一、项目基础信息

**项目名称**：工智策（化工工艺智能决策系统）
**类型**：Electron 单机桌面应用，本地保密模式，无云端依赖
**主要路径**：
- 主程序：`E:\GitHub\program\Claudeprogram\`
- 网关程序：`E:\GitHub\program\CdpGateway\`

**技术栈**：
- 主进程：TypeScript 严格模式 + Electron
- 渲染进程：Vanilla JS + HTML/CSS（无框架，无打包工具）
- 数据库：SQLite（better-sqlite3）+ 归档库 archive.db
- ML 服务：Python 3.10 HTTP（端口 8765），XGBoost + SHAP + IsolationForest

**永久规则（不得违反）**：
1. **【2026-05-29 变更】已进入编译/测试/运行阶段。** 允许 `npm run build` / `tsc` / `npm install` / `npm start` / `electron .` / 运行测试与排查启动错误。旧规则「只管修改代码，不运行/编译/测试」已废止。
2. 遵守源代码的设计结构，以已实现功能为主，不随意扩大功能范围，严格按照计划开发。
3. 后端 TypeScript 严格模式，前端 Vanilla JavaScript，不引入 React/Vue/Angular 等前端框架。
4. 所有数值输入使用 `parseFloat`/`parseInt` 而非隐式转换。
5. 所有用户输入展示到 HTML 前必须经过 `escapeHtml()`。

---

## 二、关键文件地图

### 主程序（Claudeprogram）

```
src/main/
  index.ts                   # 精简入口（186行）：窗口/托盘/应用生命周期
  bootstrap.ts               # ML 服务启动/重启/DB初始化/定时维护
  ipc-context.ts             # 共享上下文：auth状态/限流/校验工具函数
  ipc-capabilities.ts        # Capability Token 机制（8个高危 IPC 二次验证）
  ipc-result.ts              # IpcResult<T> 统一返回格式 + 错误码常量
  model-queue.ts             # 模型调用后台队列管理器
  database.ts                # SQLite 初始化/迁移/冷热分离
  preload.ts                 # contextBridge → window.api（约 320 行）
  utils/rate-limiter.ts      # 令牌桶限流器
  ipc/
    index.ts                 # 统一注册所有 IPC handlers
    auth.ts                  # auth:* + license:* handlers
    task.ts                  # task:* + cdp:pickResultFile handlers
    process.ts               # process:* handlers
    ml.ts                    # ml:* handlers（含 DAG）
    model.ts                 # model:* + cdp:export/import handlers
    audit.ts                 # audit:* + field:* handlers
    rule.ts                  # rule:* handlers
    prompt.ts                # prompt:* handlers
    graph.ts                 # graph:* handlers（AntV X6 工艺图）
    system.ts                # backup:*/setting:*/report:*/template:*/update:* handlers

src/services/
  external-model-call-service.ts   # LLM 调用、脱敏、重试退避、OOM保护
  desensitization-pipeline.ts      # 四级脱敏 + 物理边界沙箱 + 结构化 restore
  task-state-machine.ts            # 12状态机
  ml-bridge-service.ts             # Python ML 服务 HTTP 客户端（含 setAuthToken）
  license-service.ts               # Ed25519 许可证校验/导入/吊销
  backup-service.ts                # 备份/恢复/完整性校验
  archive-maintenance-service.ts   # SQLite 冷热分离/WAL checkpoint/VACUUM
  closed-loop-service.ts           # 复盘闭环/样本权重分层
  prompt-rendering-service.ts      # Prompt 渲染（CBR 相似案例 + Few-Shot 注入）
  v2-protocol-adapter.ts           # AJV Schema 校验 + V2 协议适配
  schemas/v2-response.schema.ts    # LLM 响应 JSON Schema 定义

src/repositories/
  task-repository.ts               # 任务 CRUD + CBR 相似案例检索
  recommendation-repository.ts    # 推荐 + 结构化驳回 + 样本分类
  audit-repository.ts              # 审计日志 + restore_audit_logs + decision_snapshots
  process-repository.ts            # 工艺数据 + 物理安全范围
  ...

src/renderer/
  app.js                     # 路由/认证/主题/全局工具（约 643 行）
  eventBus.js                # 极简 pub/sub 状态总线（29 行）
  store.js                   # 全局响应式 store（38 行）
  index.html                 # 页面骨架（18 个页面 div）
  styles.css                 # 工业级配色（底色 #0E1116）+ 三主题
  assets/fonts/              # Inter + JetBrains Mono woff2（本地字体）
  pages/                     # 18 个页面模块（per-page JS）

CdpGateway/
  src/main/index.ts          # 网关主进程（IPC + AI 调用 + 多模型并行）
  src/main/preload.ts        # contextBridge
  src/renderer/app.js        # 网关前端（约 700 行）
  src/renderer/index.html    # 网关 HTML（3 个 Tab）
  src/renderer/styles.css    # 网关样式

ml/
  server.py                  # Python ML HTTP 服务（XGBoost/SHAP/OOD/DAG/反推）
  requirements.txt           # numpy/pandas/scikit-learn/xgboost/shap/openpyxl/joblib
```

---

## 三、前端页面结构（18 个页面）

| page id | 导航名称 | 渲染函数 |
|---|---|---|
| page-task-center | 分析任务中心 | renderTaskCenter() |
| page-process-modeling | 工艺建模中心 | renderProcessModeling() |
| page-rules-center | 规则与约束中心 | renderRulesCenter() |
| page-decision-center | 决策分析中心 | renderDecisionCenter() |
| page-experience-center | 专家经验中心 | renderExperienceCenter() |
| page-case-review | 案例复盘中心 | renderCaseReview() |
| page-model-config | 模型接口配置 | renderModelConfig() |
| page-prompt-center | 提示词中心 | renderPromptCenter() |
| page-audit-center | 保密与审计中心 | renderAuditCenter() |
| page-task-data-editor | 任务数据编辑 | renderTaskDataEditor() |
| page-context-view | 上下文预览 | renderContextView() |
| page-ml-monitor | ML 服务监控 | renderMLMonitor() |
| page-model-results | 多模型结果对比 | renderModelResults() |
| page-backup | 数据备份中心 | renderBackup() |
| page-settings | 系统设置 | renderSettings() |
| page-feedback-center | 反馈结果中心 | renderFeedbackCenter() |
| page-license-center | 许可证管理 | renderLicenseCenter() |
| page-process-graph | 工艺图（AntV X6） | renderProcessGraph() |

---

## 四、核心架构：三轨闭环

```
原始生产数据
    ↓
TaskContextBuilder（六层数据包）
    ↓
DesensitizationPipeline（四级脱敏 P0/P1/P2/P3）
  + HMAC 稳定伪名（T8）
  + 外发前移除真实字段名（T5）
    ↓
MLBridgeService → XGBoost + OOD 检测 + 综合可信度评分   ← 轨道1
    ↓
RuleEngineService → 第一道拦截                           ← 轨道2
    ↓
ExternalModelCallService → 大模型分析
  + AJV Schema 校验（T2）
  + CBR 相似案例注入（P2-T4）
  + Few-Shot 驳回教训注入（P2-T8）
    ↓
DesensitizationPipeline.restore()
  + 字段分级驱动（A类还原/B类保留/C类REDACTED）
  + 物理边界沙箱（clamp + 审计）
    ↓
RuleEngineService → 第二道拦截                           ← 轨道2
    ↓
RecommendationRepository → 保存建议（含 confidence_score）
    ↓
专家采纳/驳回（结构化驳回 Drawer + Pareto 方案对比）
    ↓
归档复盘 → CBR 特征向量 + 样本权重分层 → ML 再训练闭环
```

**任务状态机（12 状态）**：
`draft → ready_for_review → calling_model → result_generated → awaiting_expert_decision → decision_finalized → awaiting_feedback → feedback_completed → reviewing → review_completed → archived`（另有 `analysis_failed` 分支可重试）

---

## 五、V2.0 全部完成工作

### Phase 1：安全底座（✅ 全部完成，2026-05-27）

| T# | 功能 | 关键文件 |
|---|---|---|
| T1 | Argon2id 密码升级（hash-wasm，无 native rebuild） | `ipc/auth.ts` |
| T2 | AJV JSON Schema 强校验（LLM 响应格式验证） | `services/v2-protocol-adapter.ts`, `schemas/` |
| T3 | IpcResult\<T\> 统一返回格式 | `ipc-result.ts` |
| T4 | 高风险 IPC Capability Token（8 个高危操作二次验证） | `ipc-capabilities.ts` |
| T5 | 外发请求彻底移除真实字段名 | `external-model-call-service.ts` |
| T6 | ML 服务本地鉴权（X-ML-Token 随机轮换） | `bootstrap.ts`, `ml-bridge-service.ts`, `ml/server.py` |
| T7 | 字段分级矩阵（A/B/C 三级，field_classification 表） | `database.ts`, `audit-repository.ts` |
| T8 | HMAC 稳定伪名（P_XXXXXXXXXXXX 格式） | `desensitization-pipeline.ts` |
| T9 | 结构化引用回填 restore 重构（字段分级驱动） | `desensitization-pipeline.ts` |
| T10 | 逐字段恢复审计（restore_audit_logs 表） | `database.ts`, `audit-repository.ts` |

### Phase 2：预测可信度 + 专家反馈深化（✅ 全部完成，2026-05-27）

| T# | 功能 | 关键文件 |
|---|---|---|
| T1 | OOD 异常检测（IsolationForest，三色状态） | `ml/server.py` |
| T2 | 综合可信度评分（0-1，OOD+区间+SHAP集中度） | `ml/server.py`, `database.ts` |
| T3 | 物理约束层 SLSQP 精化 | `ml/server.py` |
| T4 | CBR 相似案例检索（Top-3，5分钟缓存） | `task-repository.ts`, `prompt-rendering-service.ts` |
| T5 | 分析快照机制（decision_snapshots 表） | `database.ts`, `audit-repository.ts` |
| T6 | 多目标反推 + Pareto 方案（保守/平衡/激进） | `ml/server.py`, `ml-bridge-service.ts` |
| T7 | 结构化驳回原因（Drawer + 17 个子项树形选择） | `recommendation-repository.ts`, `page-decision-center.js` |
| T8 | 动态 Few-Shot 注入（历史驳回教训 ≤3 条） | `prompt-rendering-service.ts` |
| T9 | 反馈样本权重分层（A=1.0/B=0.5/C=2.0） | `closed-loop-service.ts`, `ml/server.py` |
| T10 | SQLite 冷热分离（archive.db + WAL + VACUUM） | `database.ts`, `archive-maintenance-service.ts` |
| T11 | Renderer 轻量状态总线（eventBus + store） | `eventBus.js`, `store.js` |

### Phase 3：商业化体系 + 前端工业化（✅ 全部完成，2026-05-27）

| T# | 功能 | 关键文件 |
|---|---|---|
| T1 | Ed25519 许可证体系（版本分层 + 机器指纹） | `services/license-service.ts`, `pages/page-license-center.js` |
| T2 | 工业级配色（底色 #0E1116 + Inter/JetBrains Mono 字体） | `styles.css`, `assets/fonts/` |
| T3 | 预测可信度看板 UI（OOD 三色 LED + 置信度进度条 + SHAP 柱图） | `pages/page-ml-monitor.js` |
| T4 | 专家反馈抽屉表单（物理安全区间校验 + 相似案例对比） | `pages/page-decision-center.js` |
| T5 | 脱敏分级可视化（A/B/C 徽章 + C 类查看原值二次确认） | `pages/page-audit-center.js` |
| T6 | Pareto 方案对比卡片（三列 Grid，收益/风险/难度） | `pages/page-ml-monitor.js` |

### 追加功能（✅ 已完成）

| 功能 | 完成时间 | 关键文件 |
|---|---|---|
| 贝叶斯 DAG 因果推断引擎（数据门控版，200样本解锁） | 2026-05-28 | `ml/server.py`, `ipc/ml.ts`, `page-ml-monitor.js` |
| G1 SQLite PRAGMA 调优（64MB 缓存 + synchronous=NORMAL） | 2026-05-28 | `database.ts` |
| G2 物理边界沙箱 Double-Gatekeeper（restore clamp + 审计） | 2026-05-28 | `desensitization-pipeline.ts`, `process-repository.ts` |
| G3~G8 + Phase 4 DR + Phase 5~7 ADV（详见 V2.0_PLAN.md） | 2026-05-28 | 多文件 |
| Issue 7：离线结果导入改为多文件选择器（.cdp/.json 多选） | 2026-05-29 | `ipc/task.ts`, `ipc/model.ts`, `page-task-center.js` |
| Issue 8：归档「查看报告」HTML 覆盖层 + 打印/PDF/Word 导出 | 2026-05-29 | `ipc/system.ts`, `page-task-center.js`, `page-feedback-center.js` |
| 报告水印自定义（{operator}/{date} 变量，系统设置配置） | 2026-05-29 | `page-settings.js`, `styles.css` |
| CdpGateway 多模型改造（并行发送 + 批量导出） | 2026-05-29 | `CdpGateway/src/main/index.ts`, `CdpGateway/src/renderer/app.js` |
| 5 项 CdpGateway 缺陷修复（multiProgressList/abort/删除确认/进度行ID/CJK正则） | 2026-05-29 | CdpGateway 多个文件 |
| CJK 正则全量修复（ipc/model.ts + ipc/system.ts 共 4 处；CdpGateway 1 处） | 2026-05-30 | `ipc/model.ts`, `ipc/system.ts`, `CdpGateway/src/main/index.ts` |
| **ML-ENH-1** 无量纲偏差比（setpoint_deviation_ratio / target_deviation_ratio） | 2026-05-30 | `task-context-builder.ts` |
| **ML-ENH-2** 分析提示块（时滞/数据质量/偏差比说明注入 LLM prompt） | 2026-05-30 | `external-model-call-service.ts` |
| **ML-FIX-A/B/C/E** ML 闭环架构修复（见下方说明） | 2026-05-30 | `external-model-call-service.ts`, `task-repository.ts`, `ipc/ml.ts`, `ml/server.py` |

#### ML-FIX-A/B/C/E 详细说明（2026-05-30）

发现根因：**任务级随机仿射盐（`getTaskSalt()`，0.70–1.30 倍随机缩放）是安全特性，但导致跨任务 ML 训练/预测在数学上不自洽**——同一物理量在不同任务被随机缩放成不同的数，XGBoost 无法从噪声中学习。

解决方案：**本地可信 ML 改吃原始数据（方案①）**——ML 在同机 localhost 鉴权保护下，处于"数据不出本机"边界内；脱敏**仅**用于外发 LLM。

| 子修复 | 文件 | 内容 |
|---|---|---|
| E 根因 | `external-model-call-service.ts` | ML predict 改传原始 `contextPackage`；规则校验直接用原始预测值；删除 `restoreMLPredictions()` |
| A 归档训练 | `task-repository.ts` | `archiveTask` 持久化原始扁平特征（工艺+原料+产品质量+dq_flag_count）至 `feature_context` |
| A 归档训练 | `ipc/ml.ts` | `trainFromArchived` 读 `feature_context`，动态 `setSchema` 后训练，旧版归档给出明确提示 |
| B 原料特征 | `ml/server.py` | 新增 `_extract_feature_row()` 统一特征提取，兼容 `raw_material` 扁平+`layer2_raw_material` 嵌套；三处（预测/PSI/漂移）全改用统一函数 |
| B+Item 2 | `ml/server.py` | `_extract_feature_row` 附加 `dq_flag_count`，与训练侧对齐 |
| 防泄露 | `external-model-call-service.ts` | `buildMLContextBlock` 改为全相对量（SHAP→占比%，预测→偏差%+区间宽%，规则→超限%）不外发绝对数值 |
| 幂等性 | `ml/server.py` | `add_samples` 按 `_task_id` 去重，重复训练不累积重复样本 |

**首次使用注意**：旧模型在脱敏空间训练，已与新原始空间不兼容。建议先「清空数据」再「从归档任务训练」。

#### 研究报告借鉴增强（2026-05-30）

依据《面向离散手工数据的化工流程大模型脱敏推演与因果反推深度研究报告》，对照源码分批实施。
**核心原则**：所有外发 LLM 内容一律用无量纲/相对量/定性等级/脱敏代号；`ml_context`（requestPayload）仅审计不外发，真正外发面是 `userContent` 内各 block（contextJson + analysisHints + mlBlock + resampleBlock）。

| 编号 | 功能 | 关键文件 | 要点 |
|---|---|---|---|
| ① | LLM 不确定性注入 + 推理规则 | `external-model-call-service.ts` | `buildMLContextBlock` §0 段：OOD 定性 + 可信度/TrustScore/认知·偶然不确定性（0-1）+ 推理规则（不确定性高→保守+建议补采样） |
| ② | 数值化时滞 | `task-context-builder.ts` | `buildLagConfig` 补 `lag_min_minutes`/`lag_max_minutes`/`aggregation`；analysisHints 引导按区间时间对齐 |
| ③ | semantic_summary（TabLLM 式） | `task-context-builder.ts`, `shared/types/process.ts` | `buildSemanticSummary()` 生成 CPK/趋势/超限/数据质量/事件 5 类自然语言句（field_code + 无量纲/定性） |
| ⑤ | 主动补采样建议（Citrine 闭环规则版） | `external-model-call-service.ts` | `buildResamplingSuggestions()` 复用 epistemic/OOD/PSI/缺失字段/高severity事件，零额外 ML 往返 |
| ④ | causal_topology 统一 + DAG 融合 | `shared/types/process.ts`, `task-context-builder.ts`, `ipc/ml.ts`, `page-ml-monitor.js`, `external-model-call-service.ts` | `buildCausalTopology()` 图谱代号化（N1/N2 + node_type + linked_field + edge_type）；`dagAnalysis` 缓存因果边到 `dag_cached_topology`；开关 `dag_topology_fusion_enabled='1'` 时合并为低置信 `inferred_edges`；DAG 标签页"已解锁"卡片有联动开关 + 解锁提示 |

**明确不做**：PIML/ROM 连续化重构、TSSUMP 时序合成（需领域 PDE/连续时序，与手工稀疏数据+单机约束不符）；Time-LLM 重编程（需训练模型，对 API 外部 LLM 不适用）。

**新增设置项**：`dag_topology_fusion_enabled`（'1'/'0' 联动开关）、`dag_cached_topology`（DAG 因果边缓存 JSON）。

### 历史 Session 1-8 完成工作（摘要）

- **Session 1-4**：HTTP 重试退避、ML 训练系统（XGBoost/SHAP）、Phase 1-5 ML 安全增强（仿射盐/K-Fold/分位数回归/Laplace DP/PSI 漂移）、55 项 V1.x 清单全部完成
- **Session 5-8**：app.js 拆分（5892行→643行核心+16页面模块）、工艺建模/任务数据编辑/决策分析完善、page-feedback-center.js 新增、B-1~B-6 Bug 修复

---

## 六、重要 API 结构（window.api 命名空间）

```javascript
// ── 任务 ──
window.api.task.receiveOfflineResult(taskId, jsonTexts[], operatorName)
// jsonTexts 支持 string | string[]（向后兼容）

// ── CDP 文件 ──
window.api.cdp.pickResultFile()
// 返回 { ok, files:[{fileName, jsonText}], errors:[{fileName, error}] }

window.api.cdp.export(taskId, dir, options, capabilityToken)
// 需要 Capability Token（高危操作）

// ── 报告 ──
window.api.report.exportPdf(html, taskCode)   // 返回 { ok, filePath }
window.api.report.exportDoc(html, taskCode)   // 返回 { ok, filePath }

// ── 认证 ──
window.api.auth.requestCapability(password, op)
// 二次验证密码，签发 30s TTL 一次性 token（高危操作前调用）
window.api.auth.lock()                         // 主进程端锁定

// ── 许可证 ──
window.api.license.getStatus()
window.api.license.import(licenseJson)
window.api.license.getMachineFingerprint()

// ── 设置 ──
window.api.setting.get(key)     // 常用：watermark_text / operator_name / theme / font_size
window.api.setting.set(key, value)

// ── ML ──
window.api.ml.dagStatus()       // 返回 { currentCount, requiredCount:200, unlocked, progressPct }
window.api.ml.dagAnalysis()     // 需 200+ 结构化驳回样本解锁

// ── CdpGateway 网关程序 ──
window.api.config.getModels()                          // 返回 [{label, baseUrl, apiKey, model, timeout}]
window.api.config.saveModels(models[])
window.api.gateway.sendMulti(cdpPayload, models[], promptTemplate)
// 返回 { ok, results:[{ok, label, result, rawResponse}], successCount, failCount }
window.api.cdp.exportMultiResults(results[])
// 弹出目录选择框，每模型写一个 JSON 文件，返回 { ok, files, dir }
```

---

## 七、新引入依赖库

| 库 | 用途 | 是否需要 rebuild |
|---|---|---|
| `hash-wasm` | Argon2id 密码哈希 | 否（纯 WASM） |
| `ajv@8` | LLM 输出 JSON Schema 校验 | 否（纯 JS） |
| `@antv/x6` | 工艺图画布（page-process-graph） | 否（Canvas/SVG） |
| `xlsx` | Excel 模板导入/导出 | 否（纯 JS） |
| Node.js `crypto` Ed25519 | 许可证签名校验 | 否（Node.js 15+ 原生） |

---

## 八、安全架构关键设计

| 机制 | 位置 | 说明 |
|---|---|---|
| 主进程端认证门卡 | `ipc-context.ts` `requireAuth()` | 7 个高危 handler 均调用，DevTools 无法绕过 |
| Capability Token | `ipc-capabilities.ts` | 8 个高危操作需先 `auth:requestCapability` 二次验证，30s 一次性 token |
| IPC 窗口 ID 校验 | `ipc/model.ts`, `ipc/system.ts` | `event.sender.id !== ctx.mainWindowId` 时拒绝并记审计 |
| 令牌桶限流 | `utils/rate-limiter.ts` | 敏感 IPC 30次/分钟 |
| ML 服务鉴权 | `bootstrap.ts` | 每次启动/重启生成随机 token，经 `X-ML-Token` header 验证 |
| 字段分级外发控制 | `external-model-call-service.ts` | C 类字段强制不外发，替换为脱敏代号 |
| 物理边界沙箱 | `desensitization-pipeline.ts` | restore 后三个数值字段 clamp 到安全范围，越界写审计 |
| **ML 数据流隔离** | `external-model-call-service.ts` | 本地 ML 吃**原始数据**；脱敏（含任务级随机仿射盐）**仅**用于外发外部 LLM；ML block 进外发 prompt 前全改为相对量（占比%/偏差%），不含绝对数值 |

---

## 九、开发注意事项

### 新增 IPC handler 的标准流程

1. 在对应的 `src/main/ipc/*.ts` 文件中添加 `ipcMain.handle(...)`
2. 在 `src/main/preload.ts` 对应命名空间暴露新方法
3. 若为高危操作：在 `ipc-capabilities.ts` 的 `HIGH_RISK_OPS` 中注册，并在 handler 中调用 `capabilityManager.consume()`
4. 若需认证：在 handler 头部调用 `ctx.requireAuth()`
5. 若为新命名空间：在 `src/main/ipc/index.ts` 注册

### 新增页面的标准流程

1. 新建 `src/renderer/pages/page-xxx.js`，定义 `renderXxx()` 全局函数
2. 在 `src/renderer/index.html` 添加 `<div id="page-xxx" class="page">` 容器，并在底部引入脚本
3. 在 `src/renderer/app.js` 的 `PAGE_TITLES` 和 `switchPage()` 中注册

### CJK 文件名正则的正确写法

所有文件名安全化正则统一使用 Unicode 转义，不得使用字符字面量：
```typescript
// ✅ 正确
.replace(/[^A-Za-z0-9_一-鿿\-]/g, '_')

// ❌ 错误（依赖文件编码）
.replace(/[^A-Za-z0-9_一-鿿-]/g, '_')
```

### ML 数据流开发规范（2026-05-30 起生效）

**本地 ML 始终用原始数据，脱敏仅用于外发 LLM**：
- `external-model-call-service.ts` 给 `mlBridgeService.predict()` 传的是 `contextPackage`（原始），不是 `desensitizedPackage`
- `task-repository.ts` `archiveTask()` 持久化的特征也是原始物理值
- 任何新增的 ML 训练/预测路径都必须遵守此原则
- 若需将 ML 结果展示给外部 LLM，必须转换为无量纲/相对量（占比%、偏差%），不得暴露绝对数值

**`_extract_feature_row(context)`**：`ml/server.py` 的统一特征提取入口，兼容原料指标的两种结构（扁平和嵌套），所有新增的特征提取场景应复用此函数。

**首次「从归档训练」前必须先「清空数据」**：旧模型在脱敏空间训练，与新原始空间不兼容，直接叠加训练会污染模型。

### 外发 LLM 内容的唯一通道与脱敏铁律（2026-05-30 起生效）

- **真正外发给外部大模型的只有 `userContent`**（external-model-call-service.ts 内组装），= `renderedPrompt` + 脱敏 `contextJson` + `analysisHints` + `mlBlock` + `resampleBlock`。
- **`requestPayload`（含 `ml_context`）仅用于审计日志，不外发**（line 注明）。新增 ML 信息要给 LLM 时，**必须加到上述 block，而非 ml_context**。
- **任何进入 userContent 的数值都必须是无量纲/相对量/定性等级/脱敏代号**：偏差比、占比%、相对超限%、0-1 分值、OOD 定性、节点代号（N1/N2）、field_code。**严禁外发绝对物理值**。
- `causal_topology` 节点一律代号化，不得外发 `display_name`/`node_code`；`semantic_summary` 用 field_code + 无量纲量。

### V2.0_PLAN.md

开始新功能前必须先读 `V2.0_PLAN.md`，确认当前 Phase 状态和下一任务。完成后在对应任务行更新状态，并在完成记录区追加条目。

---

### restore() V2 嵌套 schema 修复（2026-05-31）

`desensitization-pipeline.ts` `restore()` 修复了 V2 嵌套建议结构下建议值无法还原的问题：

| 项 | 修复前 | 修复后 |
|---|---|---|
| restore_audit_logs | 0 条（resolveFieldCode 不认 V2 嵌套） | ✅ FULL_RESTORE 产生审计记录 |
| 专家看到的建议值 | 脱敏数（偶尔大模型碰巧用真实值） | ✅ 逆变换为真实物理量（℃/MPa） |
| C类字段不外发 | — | ✅ 实测 payload 验证（Ni/V 完全未出现） |

**已知限制（待修）**：图谱模式激活时（App 有图谱节点），`ObfuscationContext.aliasField()` 产生 `F_xxxx` 临时别名，`restore()` 无法反查 → `restoration_failed`。不崩溃，短期不影响业务。  
**✅ 方案 A 已实施（2026-05-31）**：`obfuscation-engine.ts` 加 `getFieldAliasEntries()`；`external-model-call-service.ts` 在 `clear()` 前持久化别名到 `task_field_mappings`（strategy_type=FIELD_ALIAS）；`restore()` 加 `aliasToCode` 反查，F_xxxx 别名可正确还原；图谱别名限制已关闭。

### 字段分级矩阵（field_classification）配置

针状焦工艺 18 个字段已配置，规则：

| 分级 | 字段 | 含义 |
|---|---|---|
| **A类** (12) | 炉温×2/塔压×3/循环比/分馏塔温/煅烧温/真密度/CTE/产品硫/灰分 | 建议值逆变换为真实物理量，写 restore_audit_logs |
| **B类** (4) | 密度/硫含量/氮含量/残炭 | 外发分析，别名保留，不逆变换 |
| **C类** (2) | Ni（镍）/ V（钒） | 完全不外发，实测 payload 验证通过 |

---

*文档最后更新：2026-05-31（端到端业务闭环测试 + restore() V2 修复 + 图谱别名 F_xxxx 修复 + 字段分级矩阵配置）*
