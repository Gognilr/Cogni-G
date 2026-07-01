# 工智策（CogniPlant）· 全功能操作手册

> 化工工艺智能决策系统 · 终端用户与管理员操作指南
> 编写方式：源码逆向分析 —— **① 系统菜单树 → ② 功能清单 → ③ 页面分析 → ④ 按钮分析 → ⑤ 操作手册流程**
> 配套文档：架构见 `SYSTEM_BLUEPRINT.md`，调用链见 `FEATURE_FLOW_BLUEPRINT.md`，脑图见 `SYSTEM_MINDMAP.md`，安全见 `安全保密设计说明.md`。
> **重点页面**另有专册：`操作手册_ML服务监控中心.md`、`操作手册_工艺组态中心.md`。

---

## 阅读约定（重要标记）

| 标记 | 含义 |
|------|------|
| 🔒 | 该操作为**高危操作**，需 **Capability Token 二次验证**（重新输入登录口令换取 30 秒临时令牌后才放行）。 |
| 🌐 | 该操作可能**数据出境**（发往云端大模型），会先经过四级脱敏 + 金丝雀拦截 + 差分隐私（DP）预算闸。 |
| 👮 | 仅**管理员（admin）**可见或可操作，操作员（operator）无此权限。 |
| ⚠️ | 易错点 / 前置条件，照做可避免失败。 |

> 全局安全闸（每个操作默认生效，后文不再重复）：所有后台调用先过登录认证（未登录 → 操作被拒）；写操作再过令牌桶限流（30 次/分钟）。

---

# ① 系统菜单树

登录后界面分三段：**顶栏**（主题/语言/字号/锁定）+ **左侧菜单**（5 大分组 10 个功能页）+ **主内容区**。菜单树如下（括号内为源码页面模块名）：

```
工智策
├─ 业务分析
│  ├─ 分析任务中心        (page-task-center)      ← 日常主入口
│  ├─ 决策分析中心        (page-decision-center)
│  ├─ 反馈结果中心        (page-feedback-center)
│  ├─ 工艺组态中心        (page-process-graph)    ← 重点页 · 见专册
│  └─ 规则与约束中心      (page-rules-center)
├─ 数据管理
│  └─ 数据导入中心        (page-data-gateway)
├─ 经验沉淀
│  ├─ 专家经验中心        (page-experience-center)
│  └─ 案例复盘中心        (page-case-review)
├─ AI 与数据安全
│  ├─ 保密与审计中心      (page-audit-center)     ← 提示词模板已并入此页
│  └─ ML 服务监控中心     (page-ml-monitor)       ← 重点页 · 见专册
└─ 系统维护
   └─ 系统设置            (page-settings)         ← 含模型配置/备份/许可证/用户/行业包/沙箱/升级/危险操作
```

**隐藏/子页面**（无独立菜单项，从上述页面跳入）：
- 任务数据编辑器 `page-task-data-editor` —— 从「分析任务中心 → 录入数据」进入。
- 模型结果对比 / CDP `page-model-results` —— 从任务详情进入。
- 六层上下文查看 `page-context-view` —— 从任务详情「查看上下文」进入。
- 模型配置 `page-model-config`、许可证 `page-license-center`、备份 `page-backup`、专家经验 —— 作为系统设置/经验页的内嵌内容。

---

# ② 功能清单（按菜单）

| 分组 | 页面 | 核心功能 |
|------|------|----------|
| 业务分析 | **分析任务中心** | 新建任务·录入数据·发起分析（本地/云端/离线导出导入）·查看预测·脱敏预览·生成报告·克隆·归档·复盘 |
| | **决策分析中心** | 查看 AI 建议+SHAP 依据+相似案例·逐条/批量采纳·结构化驳回·部分采纳·完成决策·DPO 裁判 |
| | **反馈结果中心** | 录入执行实际效果·标黄金批次·复盘报告·恢复归档任务 |
| | **工艺组态中心** | 画 P&ID 拓扑图·绑测点·子图·DXF 导入·物理验证·字典管理·周期/事件·图谱退役（详见专册） |
| | **规则与约束中心** | 工艺约束规则 CRUD·绝对物理极值表·草稿规则审批·规则导入导出 |
| 数据管理 | **数据导入中心** | 历史数据文件导入·位号映射·稳态工况识别·数据浏览/越限回放·化验报告解析·多速率时滞配对 |
| 经验沉淀 | **专家经验中心** | 录入/启停专家经验（供 AI 参考） |
| | **案例复盘中心** | 任务→案例·标优秀案例·案例库管理 |
| AI 与数据安全 | **保密与审计中心** | 脱敏规则·策略模板·提示词模板·外发审计链·隐私度量(k-匿名/DP)·字段分级矩阵·本地知识库·反哺语料 |
| | **ML 服务监控中心** | 训练/版本/反推/预测/因果/特征谱系/RAG/实绩对照/What-if/增益矩阵（详见专册） |
| 系统维护 | **系统设置** | 通用·模型配置·存储维护·数据备份·系统升级·许可证·用户管理·系统体检·行业包·训练沙箱·危险操作 |

---

# ③ 页面分析 + ④ 按钮分析（逐页）

> 每页给出：**用途 → 界面构成 → 每个按钮的功能/使用方法/关联业务**。重点页（ML 监控、工艺组态）只列概要，详见专册。

---

## 3.1 分析任务中心（page-task-center）

**用途**：任务全生命周期主控台。一个分析任务历经 12 状态（创建→录数据→提交→分析→决策→反馈→复盘→归档），状态机统一守卫流转。

**界面构成**：顶部筛选栏（任务类型/状态/关键词）+ 任务列表（表格，每行带「⋯ 更多」菜单）+ 分页。

**按钮一览**：

| 按钮 / 入口 | 功能 | 使用方法 | 关联业务 |
|------------|------|----------|----------|
| **新建任务** | 创建分析任务 | 弹窗选任务类型（目标达成/当前优化/原料反推/工艺反推/复盘诊断）→ 按类型动态填字段 → 可关联操作周期 → 提交 | 写 `analysis_tasks`；数值经 parseFloat/parseInt 校验 |
| **录入数据** | 进入任务数据编辑器 | 列表行点击 → 跳 `page-task-data-editor` | 先从工艺图谱导入子图，再填原料/工艺/质量数据 |
| **发起分析（本地）** | 纯本地 ML 分析 | 选任务 → startLocalAnalysis | 本地 XGBoost 预测 + 规则拦截，不出境 |
| **调用大模型分析** 🔒🌐 | 云端/混合分析 | 二次验证 → 脱敏预览确认 → 出境 | 六层包→脱敏→ML→规则→大模型→还原→再规则→生成建议 |
| **脱敏预览** | 查看出境前数据 | openDesensPreview，三 Tab：字段明细/完整文本/易读摘要 | 验证脱敏效果；可看策略说明 |
| **确认外发并发送** 🔒🌐 | 确认出境 | confirmOutboundAndSend | 触发金丝雀闸 + DP 预算扣减 |
| **离线导出** | 断网机分析 | 导出 CDP 数据包文件 | 在隔离机分析后回传 |
| **导入离线结果** | 回填离线分析 | pickOfflineResultFile → submitOfflineResult | 解析结果文件入库 |
| **查看详情** | 任务详情抽屉 | viewTaskDetail：含 ML 预测/SHAP/k-匿名/快照/审计 | 决策依据汇总 |
| **查看上下文** | 六层数据包 | openContextView → `page-context-view` | 审查送模型的原始上下文 |
| **生成报告** | PDF/Word 报告 | openTaskReport → 导出 PDF/Word/打印 | exportReportPdf / exportReportDoc / printTaskReport |
| **导出审计 PDF** | 取证报告 | exportAuditPdf | 脱敏+恢复审计链 |
| **克隆任务** | 复制为新任务 | cloneTask | 复用结构快速建相似任务 |
| **完成反馈** | 进入反馈流程 | completeFeedback | 跳反馈结果中心 |
| **生成复盘** | 复盘报告/经验草稿 | openReviewModal → convertDraftToExp | 沉淀到经验中心 |
| **归档** 🔒 | 软归档/彻底删除 | archiveTask（二次确认） | 移出活跃列表 |
| **重试分析** | 失败后重试 | retryCallModel，可选重试方式 | 复用脱敏包重发 |

> 详细 round-trip 流程见后文 §5 标准工作流。

---

## 3.2 决策分析中心（page-decision-center）

**用途**：专家审核 AI 建议并决策。

**界面**：左侧任务/建议列表 + 右侧建议详情（ML 预测、SHAP 贡献条、相似历史案例、两段式诊断卡、经济性影响系数）。驳回时弹「结构化驳回抽屉」（5 大类 16 子项原因树）。

**按钮一览**：

| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **查看决策详情** | 展开某条建议 | viewDecisionDetail | 拉取 ML/SHAP/案例 |
| **采纳** | 接受单条建议 | decideRec → confirmDecideRec | 写决策结果 |
| **驳回** | 拒绝并标原因 | 打开 driver 抽屉选结构化标签 → _submitRejectionDrawer | **反哺**：更新 BBN 条件概率表 / causal_edges |
| **部分采纳** | 采纳部分字段 | showPartialInline → confirmPartialInline | 字段级决策 |
| **批量决策** | 一键处理全部 | batchDecideAll | 批量采纳 |
| **完成决策** | 关闭决策环 | confirmCompleteDecision | 状态推进到决策完成 |
| **记录反馈** | 直接跳反馈 | showFeedbackModal → submitFeedback | 进入执行反馈 |
| **DPO 裁判** 🌐 | 云端偏好标注 | _launchDpoJudge | 自动给候选答案偏好打标，喂 DPO 微调集 |

> 驳回是**最有价值的操作**：结构化标签会让系统"记住教训"，下次分析更准。

---

## 3.3 反馈结果中心（page-feedback-center）

**用途**：把建议执行后的**真实效果**填回，形成模型再训练的闭环样本。

**按钮一览**：

| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **录入反馈** | 填实际效果 | showFeedbackModal → completeFeedback | 写 `execution_feedbacks`，按采纳结果分 A/B/C 样本权重 |
| **设为黄金批次** / **取消** | 标杆任务对照 | markGolden / cancelGolden（在反馈/复盘完成态任务上） | 后续任务自动生成"黄金批次偏差对照块"注入分析 |
| **生成复盘报告** | 复盘 | openReviewModal | 沉淀经验 |
| **恢复归档任务** 🔒 | 取回归档 | restoreArchivedTask | 从归档恢复到活跃 |
| **彻底删除** 🔒 | 永久删除 | confirmDeleteTask | 不可逆 |

---

## 3.4 工艺组态中心（page-process-graph）— 概要

**用途**：用 AntV X6 画布绘制装置 P&ID 拓扑（节点+有向边），给关键测点**绑定数据字段**。**这是所有分析的前提**——没有图谱节点，发起分析会被硬阻断。

**顶部工具栏（只读模式）**：⊞适应窗口 / ＋放大 / －缩小 / ↺刷新 / **物理验证** / **退役管理** / **导入 DXF** / **字典管理** / **事件记录** / **✏编辑图谱**🔒。
**编辑模式工具栏**：↩撤销 / 🧩组件坞 / ＋节点 / ⚙编号规则 / 字典管理 / 事件记录 / 💾保存变更 / ✕退出编辑。
**字典管理抽屉 7 个页签**：区域 / 工段 / 原料 / 产品 / 字段 / 设备类目 / 物性关联式。

> 每个按钮、每个页签、节点属性面板（绑测点/起周期）的完整说明见 **`操作手册_工艺组态中心.md`**。

---

## 3.5 规则与约束中心（page-rules-center）

**用途**：给 AI 建议划红线——工艺约束规则 + 绝对物理极值。AI 分析前后各一道规则闸拦截违规建议。

**按钮一览**：

| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **新建规则** | 建约束规则 | showCreateRuleModal → createRule | 写规则表，参与双向拦截 |
| **编辑/保存** | 改规则 | viewRuleDetail → saveEditRule | |
| **启用/停用** | 开关规则 | toggleRuleEnabled | |
| **删除** | 删规则 | deleteConstraintRule | |
| **导入/导出规则** | 批量迁移 | importConstraintRules / exportConstraintRules | JSON 互通 |
| **物理极值：新增/编辑/启停/删除** | 绝对极限表 | openIndustrialLimitForm → submitIndustrialLimit / editIndustrialLimitByIdx / toggleIndustrialLimitByIdx / deleteIndustrialLimitByIdx | `industrial_limits`，与工艺设计值分离 |
| **草稿规则：确认/忽略** | 审批系统建议的规则 | confirmDraftRule / ignoreDraftRule | 由驳回反哺自动生成的候选规则 |

---

## 3.6 数据导入中心（page-data-gateway）

**用途**：批量导入历史数据、识别稳态工况、对齐多速率时滞、解析化验报告、找相似工况。**7 个页签**：

| 页签 | 用途 | 关键按钮 |
|------|------|----------|
| **文件导入** | 导入历史数据文件 | 选文件(dgPickFile) → 导入(dgDoImport) → 重处理未映射(dgReprocessUnmapped) |
| **位号映射** | 位号↔字段映射 | 保存映射(dgSaveMapping)、开关(dgToggleMapping)、CSV 导入(dgImportMappingCsv)、删除(dgDeleteMapping) |
| **稳态样本** | 自动识别稳态工况段 | 检测稳态窗(dgDetectWindows)、全选(dgToggleAllWindows)、删批次(dgDeleteBatch) |
| **数据浏览** | 查历史曲线 | 查询(dgBrowseQuery)、**找相似工况**(dgBrowseFindSimilar，MASS 算法) |
| **越限回放** | 历史越限段诊断 | 越限回放(dgVioReplay)、看详情(dgVioShowDetail)、**生成复盘诊断任务**(dgVioCreateTask) |
| **化验报告** | 化验单模板解析 | 新建/编辑模板(_labOpenCreateModal/_labOpenEditModal)、加映射行(_labAddMappingRow)、选模板应用(_labPickAndApply)、写历史库(_labDoWriteHistorian)、写入任务(_labDoWriteTask) |
| **时滞配对** | 多速率特征-标签对齐 | 预览配对(dgPairPreview)、提交入池(dgPairCommit) |

⚠️ 越限回放生成的诊断任务，可直接进入分析流程定位根因。

---

## 3.7 专家经验中心（page-experience-center）

**用途**：沉淀专家经验条目，分析时作为 Few-Shot/知识注入大模型。

| 按钮 | 功能 |
|------|------|
| **新建经验** | showCreateExperienceModal → 分步表单(expStepNext/Prev) → submitExpForm |
| **查看详情** | viewExperienceDetail（抽屉） |
| **启用/停用** | toggleExperienceEnabled（停用的不参与注入） |

---

## 3.8 案例复盘中心（page-case-review）

**用途**：把完成的任务整理成可检索案例库；标记优秀案例。

| 按钮 | 功能 |
|------|------|
| **从任务创建案例** | showCreateCaseFromTaskModal → previewCaseFromTask → createCaseFromTask |
| **标为优秀/取消** | markGolden / cancelGolden |
| **查看详情** | viewCaseDetail |
| **启用/停用** | toggleCaseEnabled |
| **删除** 🔒 | deleteCaseReview |

---

## 3.9 保密与审计中心（page-audit-center）👮 主要面向管理员

**用途**：数据保密总控台。**8 个页签**：

| 页签 | 用途 | 关键按钮 |
|------|------|----------|
| **脱敏规则** | P0屏蔽/P1扰动/P2裁剪/P3直传规则 | 新建(showCreateDesenRuleModal→createDesenRule)、编辑(showEditDesenRuleModal→saveEditDesenRule)、启停(toggleDesenRuleEnabled)、删除(deleteDesenRule) |
| **策略模板** | 脱敏策略组合 | 新建模板(showCreateStrategyTemplateModal→createStrategyTemplate)、按任务类型激活(openActivateTemplateModal→_doActivateForType/_doActivateMultiTypes)、停用(deactivateForTaskType) |
| **提示词模板** | 大模型 Prompt 模板/版本/Diff（原提示词中心并入） | 见 §3.13 |
| **审计日志** | 外发记录 + 操作日志 | 看外发详情(showExternalAuditDetail)、**验链**(auditVerifyChain) |
| **隐私度量** | k-匿名/重识别/DP预算 | 算 k-匿名(checkKAnonymity)、重识别风险(checkReidentRisk)、**设 DP 上限**(saveDpBudgetLimit)、**今日清零**(resetDpBudgetToday) |
| **字段分级矩阵** | A/B/C 分级（C 级永不出境） | 看 C 级原值(viewCFieldOriginalValue) 🔒 |
| **本地知识库** | 上传 SOP/HAZOP 供 AI 参考 | 新增文档(showAddKnowledgeDocModal→saveKnowledgeDoc)、预览(previewKnowledgeDoc)、删除(deleteKnowledgeDoc) |
| **反哺语料** | RAG/SFT/DPO 语料超集 | 看详情(showCorpusDetail)、校验(_validateCorpusEntry)、设偏好(_setCorpusPreference)、**导出 SFT/DPO**(_exportCorpusSFT/_exportCorpusDPO)、统计(_loadCorpusStats) |

> **验链**(auditVerifyChain) 是关键运维动作：定期点一次，确认审计哈希链未被篡改。

---

## 3.10 ML 服务监控中心（page-ml-monitor）— 概要 👮

**用途**：本地机器学习模型的训练与运维。**10 个页签**：服务状态 / 训练历史 / 反推推理 / 预测查询 / 因果推断 / 特征谱系 / RAG 向量库 / 实绩对照 / What-if 分析 / 增益矩阵。

> 每个页签、每个按钮（含训练 schema、灰箱基线、链式多目标、主动采样、机理发现、Pareto 反推、增益矩阵等）的完整说明见 **`操作手册_ML服务监控中心.md`**。

---

## 3.11 系统设置（page-settings）👮 多数页签仅管理员

**用途**：系统配置与维护中枢。**11 个页签**：

| 页签 | 用途 | 关键按钮 |
|------|------|----------|
| **通用设置** | 主题/字号/语言/工作区底纹/水印/桌面通知 | setTheme / setLang / setWorkspaceBgTheme |
| **模型配置** | 云端/本地大模型 Provider | 见 §3.12 |
| **存储维护** | WAL/归档/VACUUM 状态 | renderStorageMaintenanceTab |
| **数据备份** | 加密备份/恢复 | 见 §3.14 |
| **系统升级** | 导入 `.cdupdate` | 选包(selectUpdateFile)→验签(verifyUpdatePackage)→应用(applyUpdate)🔒→回滚(rollbackUpdate) |
| **许可证** | Ed25519 许可证 | 见 §3.13 |
| **用户管理** 👮 | 增/停/重置/提权 | 建用户(settingsCreateUser/_doCreateUser)、停启(settingsDeactivateUser/settingsActivateUser)、重置口令(settingsResetPassword/_doResetPassword)🔒、提为管理员(settingsPromoteToAdmin) |
| **系统体检** | 一键自检+修复 | 运行体检(settingsRunHealthCheck)、修复项(settingsFixHealthItem) |
| **行业包** 👮 | `.cgpack` 导入导出 | 选文件(packSelectFile)、导入(packDoImport)🔒、导出(packDoExport)、清理导入(packClearImport) |
| **训练沙箱** 👮 | 隔离试训练 | 进入(sandboxEnter)、退出(sandboxExit)🔒（可选清空） |
| **⚠ 危险操作** 👮 | 清库等 | 清空数据库(openClearDatabaseModal)🔒、设超级开发口令(openSetSuperDevPasswordModal)、构建 ML exe(settingsBuildMlExe) |

---

## 3.12 模型配置（page-model-config，系统设置内嵌）

| 按钮 | 功能 | 关联业务 |
|------|------|----------|
| **添加 Provider** | 新增大模型 | showCreateProviderModal → createProvider；填厂商/模型/API Key | API Key 经 AES-256-GCM 加密落盘 |
| **测试连通** | 探活 | testProviderFromDetail / pingLocalProvider（本地） | |
| **设为默认** | 默认模型 | setDefaultProvider | |
| **保存/删除** | 编辑 Provider | saveProviderDetail / deleteProvider | |
| **高级参数** | 温度/top_p 等 | toggleAdvancedParams | |
| **微调热插拔验证** | 验证本地微调模型 | verifyFinetuneHotswap | 本地模型迭代上线前校验 |
| **重置为内置** | 恢复默认 | resetModelProviders | |

> 运行模式（纯云端/纯本地/混合）在系统设置的 AI 路由区配置：混合=本地优先，难题按 TrustScore 自动升级云端。

---

## 3.13 许可证 / 提示词模板

**许可证**（page-license-center）：复制机器指纹(copyMachineFingerprint)、生成升级申请(generateUpgradeRequest/_copyUpgradeRequest)、从文件导入许可证(loadLicenseFromFile/importLicense)🔒、吊销(revokeLicense)🔒。换机器会导致指纹变化、许可证失效，需重新申请绑定。

**提示词模板**（page-prompt-center，已并入审计中心页签）：选模板(selectPromptTemplate)、新建版本(showCreateVersionModal→createPromptVersion)、激活版本(activatePromptVersion)、版本 Diff(showPromptVersionDiff)、查看详情(viewPromptVersionDetail)。

---

## 3.14 数据备份（page-backup，系统设置内嵌）

| 按钮 | 功能 |
|------|------|
| **设置备份口令** | saveBackupPassword（统一加密口令） |
| **立即备份** | createBackup（AES 加密） |
| **选自动备份目录** | selectAutoBackupDir |
| **加载历史** | loadBackupHistory |
| **恢复备份** 🔒 | restoreBackup（二次验证，覆盖现库） |

---

# ⑤ 操作手册流程（端到端工作流）

> 强烈建议**首次使用按此顺序**走通一遍闭环。

## 闭环全景

```
① 建工艺图谱 → ② 建任务+录数据 → ③ 一键 AI 分析 → ④ 审核采纳/驳回 → ⑤ 执行并反馈 → ⑥ 沉淀经验 + 模型再训练
                                                                              └──── 越用越准 ────┘
```

## 步骤①：建立工艺图谱（首次必做）

1. 进入 **业务分析 → 工艺组态中心**。
2. 点 **✏编辑图谱**🔒（二次验证）进入编辑模式。
3. 从 **🧩组件坞** 拖入节点（反应器/塔/换热器/泵/阀/传感器/进料口/产品口/采样点…），用管线连接成流向。
4. 点击节点 → 右侧属性面板 → **绑定测点字段**（关键步骤：分析靠这些字段取数）。
5. 点 **💾保存变更**。可选：**导入 DXF** 从图纸自动提取候选节点后人工确认。
6. ⚠️ **没有图谱节点 → 发起分析会被硬阻断**。

## 步骤②：新建任务并录入数据

1. **分析任务中心 → 新建任务**：选任务类型，填基本信息，可关联操作周期。
2. 列表点 **录入数据** → 任务数据编辑器：
   - 第一步：**从工艺图谱导入子图**（自动生成本任务数据结构）。
   - 填原料条件 / 工艺参数（支持 T-2/T-1/T₀ 三时点时序）/ 成品质量目标。
   - 录入助手：📷 OCR 识别化验单 / ✨ LLM 文本抽取 / 历史数据回填。
   - 录工况事件 → 数值合理性检查（异常值/数字换位会二次确认）→ **保存**（原子事务）。
3. 数据齐 → **提交审核**。

## 步骤③：发起 AI 分析

- 选任务 → **调用大模型分析** 🔒🌐（二次验证）。后台依次：
  本地 ML 预测 → 第一道规则拦截 → 按运行模式路由 →（云端则）脱敏出境 → 大模型分析 → 还原 → 第二道规则拦截 → 生成建议。
- **脱敏预览** 可在出境前核对数据；C 级商业机密字段（如经济系数）**永不出境**。
- 断网场景：**离线导出** → 隔离机分析 → **导入离线结果**。
- ⚠️ 云端每日有 DP 预算上限，耗尽需次日或在审计中心调整。

## 步骤④：查看并决策

- **决策分析中心**：逐条看 AI 建议 + ML 预测 + **SHAP 依据** + 相似案例 + 诊断卡。
- **采纳** 或 **驳回**（驳回务必选结构化标签 → 反哺系统进步）→ **完成决策**。

## 步骤⑤：执行反馈

- **反馈结果中心**：把建议执行后的**实际效果**填回；最优任务标 **黄金批次** 作后续对照。

## 步骤⑥：沉淀经验 + 模型再训练

- 任务中心/反馈中心 **生成复盘报告、经验草稿**；案例复盘整理成案例库。
- **ML 服务监控中心**：积累足够反馈样本后，从归档任务重新训练本地模型（详见专册）。

---

## 管理员日常维护清单

| 周期 | 动作 | 入口 |
|------|------|------|
| 每次重要分析后 | 验链确认审计未篡改 | 审计中心 → 审计日志 → 验链 |
| 定期 | 加密备份 | 系统设置 → 数据备份 → 立即备份 |
| 按需 | 调 DP 预算上限 | 审计中心 → 隐私度量 |
| 上线新模型前 | 微调热插拔验证 | 模型配置 → 微调热插拔验证 |
| 试训练 | 进训练沙箱（隔离、不污染生产） | 系统设置 → 训练沙箱 |
| 出问题时 | 系统体检一键修复 | 系统设置 → 系统体检 |

## 安全须知

- 高危操作（删除/恢复/还原/导出/图谱写/字典写/行业包导入/沙箱清空/清库等）均需 **Capability Token**（重输口令换 30 秒令牌）。
- 操作员不能跨任务修改他人数据（系统强制阻断）；口令以 Argon2id 存储，无明文。
- C 级字段永不出境；云端出境全程脱敏 + 金丝雀 + DP 预算三闸。
