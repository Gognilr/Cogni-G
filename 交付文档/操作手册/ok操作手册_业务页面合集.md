# 操作手册 · 业务页面合集

> 本册合并 6 个业务页面的专门操作说明（内容相对集中，合于一册便于查阅）：
> **分析任务中心 · 决策分析中心 · 反馈结果中心 · 规则与约束中心 · 专家经验中心 · 案例复盘中心**。
> 主手册见 `操作手册.md`；端到端流程见 `核心业务流程操作手册.md`；ML/工艺/数据导入/审计/设置另有专册。
> 标记：🔒 需二次验证｜🌐 数据可能出境｜👮 含管理员限制｜⚠️ 易错点。

---

## 目录

1. [分析任务中心](#1-分析任务中心page-task-center)
2. [决策分析中心](#2-决策分析中心page-decision-center)
3. [反馈结果中心](#3-反馈结果中心page-feedback-center)
4. [规则与约束中心](#4-规则与约束中心page-rules-center)
5. [专家经验中心](#5-专家经验中心page-experience-center)
6. [案例复盘中心](#6-案例复盘中心page-case-review)

---

# 1. 分析任务中心（page-task-center）

## 1.1 用途
任务全生命周期的**主控台**，也是日常使用的主入口。一个分析任务历经 12 个状态（创建 → 录数据 → 提交 → 分析 → 决策 → 反馈 → 复盘 → 归档），由状态机统一守卫流转，非法跳转会被拒绝。

## 1.2 界面构成
- **顶部筛选栏**：按任务类型、状态、关键词过滤。
- **任务列表**：表格，列含任务编码/名称/类型/状态/运行模式/创建人/时间；每行末尾「⋯ 更多」菜单。
- **分页**。
- 各类弹窗：创建任务、任务详情抽屉、脱敏预览（三 Tab）、外发确认、报告、离线导入等。

## 1.3 按钮逐项说明

### 顶部 / 行内主操作
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **新建任务** | 建分析任务 | `showCreateTaskModal` → 选任务类型（动态字段）→ 可关联周期 → `createTask` | 写 `analysis_tasks`，数值经 parseFloat/parseInt 校验 |
| **录入数据** | 进任务数据编辑器 | `openTaskDataEditor` | 跳 `page-task-data-editor`（详见专册） |
| **⋯ 更多** | 展开行操作菜单 | `toggleTaskMenu` / `closeTaskMenu` | 容纳下列动作 |

### 分析与发送
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **本地分析** | 纯本地 ML 分析 | `startLocalAnalysis` | 本地预测+规则，不出网 |
| **调用大模型分析** 🔒🌐 | 云端/混合分析 | 二次验证 → `executeSubmitTask` | 触发六层包→脱敏→ML→规则→大模型→还原→规则→建议 |
| **脱敏预览** | 出境前查数据 | `openDesensPreview`（三 Tab：`switchDesensTab`）+ 策略说明 `showDesensStrategyExplain` | 验证脱敏效果 |
| **返回编辑** | 预览后回改 | `desensGoBackToEdit` | |
| **确认外发并发送** 🔒🌐 | 确认出境 | `confirmOutboundAndSend` | 金丝雀闸 + DP 预算扣减 |
| **重试分析** | 失败后重试 | `retryCallModel`（可选重试方式） | 复用脱敏包重发 |

### 离线（断网）通道
| 按钮 | 功能 | 使用方法 |
|------|------|----------|
| **离线导出** | 导出 CDP 数据包 | `cancelOfflineExport` 可取消 |
| **导入离线结果** | 回填隔离机结果 | `showReceiveOfflineResultModal` → `pickOfflineResultFile` → `submitOfflineResult` |

### 查看 / 报告
| 按钮 | 功能 | 使用方法 |
|------|------|----------|
| **查看详情** | 任务详情抽屉 | `viewTaskDetail`：含 ML 预测/SHAP（中文字段名）/k-匿名/快照/审计 |
| **查看上下文** | 六层数据包 | `openContextView` → `page-context-view` |
| **模型结果对比** | 多模型/CDP | `openModelResults` → `page-model-results` |
| **生成报告** | PDF/Word/打印 | `openTaskReport` → `exportReportPdf` / `exportReportDoc` / `printTaskReport` / `closeTaskReport` |
| **导出审计 PDF** | 取证报告 | `exportAuditPdf` |

### 流转 / 沉淀 / 归档
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **进入决策** | 跳决策中心 | `openExpertDecision` | 见 §2 |
| **完成反馈** | 进反馈流程 | `completeFeedback` / `showFeedbackModal` | 见 §3 |
| **生成复盘** | 复盘报告/经验草稿 | `openReviewModal` → `doCompleteReview` → `convertDraftToExp`（转经验） | 沉淀到经验中心 |
| **克隆任务** | 复制为新任务 | `cloneTask` | 复用结构 |
| **归档** 🔒 | 软归档/彻底删除 | `archiveTask`（二次确认） | 移出活跃列表 |

## 1.4 常见流程
1. 新建任务（选类型）→ 录入数据 → 提交审核。
2. 调用大模型分析 🔒🌐 → 脱敏预览 → 确认外发。
3. 完成后去决策中心；断网则离线导出/导入结果。

---

# 2. 决策分析中心（page-decision-center）

## 2.1 用途
专家**审核 AI 建议并决策**的工作台。把"建议"变成"采纳/驳回/部分采纳"的结构化决定，驳回会反哺系统。

## 2.2 界面构成
- 左侧任务/建议列表 + 右侧**全页沉浸式决策视图**。
- 每条建议含：ML 预测+置信区间、**SHAP 贡献度**（中文字段名）、**两段式诊断卡**（根因排序+依据字段，中文名）、相似历史案例、经济性影响系数（C 级仅本地）、规则拦截红卡。
- **结构化驳回抽屉**：5 大类 16 子项原因树。

## 2.3 按钮逐项说明
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **查看决策详情** | 展开任务全部建议 | `viewDecisionDetail` | 拉取 ML/SHAP/诊断/案例 |
| **采纳** | 接受单条建议 | `decideRec` → `confirmDecideRec` | 写决策结果 |
| **驳回** | 拒绝并标原因 | 打开抽屉选标签 → `_submitRejectionDrawer`（`closeRejectionDrawer` 取消） | **轨道3**：更新 BBN 条件概率 / causal_edges |
| **部分采纳** | 只采纳部分字段 | `showPartialInline` → `confirmPartialInline`（`cancelPartialInline` 取消） | 字段级决策 |
| **批量决策** | 一键处理全部 | `batchDecideAll` | 批量采纳 |
| **完成决策** | 关闭决策环 | `confirmCompleteDecision` | 状态推进到待反馈 |
| **记录反馈** | 直接跳反馈 | `showFeedbackModal` → `submitFeedback` | 进入执行反馈 |
| **DPO 裁判** 🌐 | 云端偏好标注 | `_launchDpoJudge` | 自动给候选答案打偏好，喂 DPO 微调集 |

⚠️ **驳回是最有价值的操作**：务必选准结构化标签——系统据此"记住教训"，下次更准。看不懂字段时鼠标悬浮可见原始代号。

## 2.4 常见流程
逐条研判（看 SHAP/诊断/案例）→ 采纳或驳回（选标签）→ 全部处理完点完成决策。

---

# 3. 反馈结果中心（page-feedback-center）

## 3.1 用途
把建议执行后的**真实效果**填回，形成模型再训练的闭环样本（轨道3）；并管理已归档任务的恢复。

## 3.2 界面构成
- 任务列表（含存档前状态/存档时间等列）+ 「⋯ 更多」菜单。
- 反馈录入弹窗、复盘弹窗。

## 3.3 按钮逐项说明
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **录入反馈** | 填实际效果 | `showFeedbackModal` → `completeFeedback` | 写 `execution_feedbacks`，按采纳结果分 A/B/C 样本权重 |
| **生成复盘报告** | 复盘 | `openReviewModal` | 沉淀经验 |
| **查看详情 / 上下文 / 模型结果** | 复用任务视图 | `viewTaskDetail` / `openContextView` / `openModelResults` | 同任务中心 |
| **生成报告** | 报告导出 | `openTaskReport` | PDF/Word |
| **克隆任务** | 复制 | `cloneTask` | |
| **恢复归档任务** 🔒 | 取回归档 | `restoreArchivedTask` | 从归档恢复到活跃 |
| **彻底删除** 🔒 | 永久删除 | `confirmDeleteTask` | 不可逆 |
| **⋯ 更多** | 行操作菜单 | `toggleTaskMenu` / `closeTaskMenu` | |

> **黄金批次**：把效果最优的任务标为黄金批次（在反馈/复盘完成态任务上操作），后续同类任务分析时自动注入"黄金批次偏差对照块"作标杆。仅 `feedback_completed/reviewing/review_completed/archived` 状态可设；任务被删后自动失效。

## 3.4 常见流程
建议现场执行后 → 录入反馈（填实际值）→（可选）设黄金批次 → 完成。

---

# 4. 规则与约束中心（page-rules-center）

## 4.1 用途
给 AI 建议**划红线**。两类约束：**工艺约束规则**（业务规则）+ **绝对物理极值**（Industrial Limits，与工艺设计值分离）。AI 分析前后各有一道规则闸（轨道2）拦截违规建议。

## 4.2 界面构成
- **约束规则表**：列含规则编码/名称/类型/优先级/触发动作/状态/操作。
- **物理极值管理（Industrial Limits）** 区块。
- **草稿规则**：由专家驳回反哺自动生成的候选规则，待人工审批。

## 4.3 按钮逐项说明

### 约束规则
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **新建规则** | 建约束规则 | `showCreateRuleModal` → 选参数编码（下拉，对应 field_code）/类型/优先级/触发动作（阻断/警告/通知）→ `createRule` | 参与双向拦截 |
| **查看/编辑** | 改规则 | `viewRuleDetail` → `saveEditRule` | |
| **启用/停用** | 开关规则 | `toggleRuleEnabled` | 停用即不拦截 |
| **删除** | 删规则 | `deleteConstraintRule` | |
| **导入/导出规则** | 批量迁移 | `importConstraintRules` / `exportConstraintRules` | JSON 互通 |

### 物理极值（Industrial Limits）
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **新增极值** | 加绝对极限 | `openIndustrialLimitForm` → `submitIndustrialLimit`（`closeIndustrialLimitForm` 取消） | 写 `industrial_limits` |
| **编辑** | 改极值 | `editIndustrialLimitByIdx` | |
| **启用/停用** | 开关 | `toggleIndustrialLimitByIdx` | |
| **删除** | 删 | `deleteIndustrialLimitByIdx` | |

### 草稿规则（反哺审批）
| 按钮 | 功能 | 使用方法 |
|------|------|----------|
| **确认草稿** | 采纳系统建议的规则 | `confirmDraftRule`（列表标"待确认草稿"） |
| **忽略草稿** | 拒绝 | `ignoreDraftRule` |

## 4.4 常见流程
按工艺需要建约束规则 + 录入绝对物理极值 → 分析时自动双向拦截 → 定期审批草稿规则。

---

# 5. 专家经验中心（page-experience-center）

## 5.1 用途
沉淀**专家经验条目**，分析时作为 Few-Shot / 知识注入大模型，提升中文化工调优质量。

## 5.2 界面构成
- 经验列表：列含编码/标题/类型/专家/状态/操作。
- 创建经验**分步表单**（向导式）+ 详情抽屉。

## 5.3 按钮逐项说明
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **新建经验** | 录专家经验 | `showCreateExperienceModal` → 分步填写（`expStepNext` / `expStepPrev`）→ `submitExpForm` | 入经验库 |
| **查看详情** | 看经验全文 | `viewExperienceDetail`（抽屉，`closeDrawer` 关闭；`toggleAccordion` 折叠分区） | |
| **启用/停用** | 开关 | `toggleExperienceEnabled` | 停用的不参与注入 |

> 经验也可由任务复盘自动转草稿（任务中心「生成复盘 → 转经验」`convertDraftToExp`）。

## 5.4 常见流程
新建经验（分步填写）→ 启用 → 后续分析自动注入参考。

---

# 6. 案例复盘中心（page-case-review）

## 6.1 用途
把完成的任务整理成**可检索案例库**，并标记优秀（黄金）案例，供相似案例检索（CBR）与经验传承。

## 6.2 界面构成
- 案例列表：列含案例编码/名称/类型/目标/建议范围/执行结果/结果摘要/黄金案例标记/操作。
- 从任务创建案例的预览/创建弹窗 + 详情抽屉。

## 6.3 按钮逐项说明
| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **从任务创建案例** | 任务 → 案例 | `showCreateCaseFromTaskModal` → 预览 `previewCaseFromTask` → `createCaseFromTask` | 入案例库 |
| **查看详情** | 看案例 | `viewCaseDetail` | |
| **标为黄金案例 / 取消** | 标杆案例 | `markGolden` / `cancelGolden` | 优秀案例优先检索 |
| **启用/停用** | 开关 | `toggleCaseEnabled` | 停用不参与检索 |
| **删除** 🔒 | 删案例 | `deleteCaseReview` | |

## 6.4 常见流程
完成的典型任务 → 从任务创建案例（预览确认）→ 标黄金案例 → 后续分析时作为相似案例参考。

---

## 附：六页协作关系

```
分析任务中心 ──建议──→ 决策分析中心 ──驳回标签──→ (反哺) 规则草稿/BBN
     │                      │
     │                   完成决策
     ▼                      ▼
任务数据编辑器          反馈结果中心 ──A/B/C样本──→ (反哺) ML 再训练
     │                      │
     │                   生成复盘
     ▼                      ▼
规则与约束中心(红线)    专家经验中心 / 案例复盘中心 ──注入/检索──→ 后续分析更准
```
