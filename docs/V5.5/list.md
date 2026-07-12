# V5.5 · 决策可信闭环与实验工作流补强 — 任务清单（唯一状态源）

> **当前正式产品版本声明**：完整版本号为 **V1.1.5.4**，简称 **5.4**。本目录中的 **V5.5** 是下一阶段研发任务战线代号；在完成发布验收前，不代表正式产品版本号已经变更。
> **立项基线**：2026-07-12，git `main@69daee0`，TypeScript 零错误，测试 **852/0/17**（869 项，17 项均为 ml_server 离线条件跳过），`npm run verify` 全绿；数据库迁移已用至 **v22**，下一迁移必须从 **v23** 开始。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 暂缓 / ⚠ 需高阶复核 / 🔴 安全或算法关键项。
> **本文件是 V5.5 唯一任务状态源**：开工前将 ⬜ 改为 🔄 并写明主责模型/日期；完工后改为 ✅，同步更新 [PLAN-实现规格.md](PLAN-实现规格.md) 完成记录。
> **任务定位**：本战线不继续横向堆页面，主攻审计确认的正确性、实验可追溯、审批留痕、算法验证与架构债务。

---

## 一、不可突破的边界

1. 保持 Electron + TypeScript + Vanilla JavaScript + SQLite + Python ML 侧车，不引入 React/Vue/Angular。
2. 保持“单机、非实时、辅助决策”定位；不建设实时控制、完整数字孪生、联邦学习或同态加密。
3. V5.5 的实验记录是轻量 ELN/LIMS 对接底座，不替代完整 LIMS、MES、DCS 或法定电子签名平台。
4. 所有模型输出继续坚持 CI/OOD/外推提示和“辅助不替代专家结论”；不得把启发式分数包装成统计概率。
5. 新迁移唯一入口仍为 `src/main/db-migrations.ts::VERSIONED_MIGRATIONS`；legacy 基线冻结。
6. 新测试优先拆入 `test/v55-*.js`，由 `test/run-tests.js` 单点 require，禁止继续把大段实现堆进主测试文件。
7. 涉及模型、审批、安全、表达式或外发链路的任务由 GPT-5.6 主责，必须附独立复核记录；**不以 Claude 可用性或周限制作为前置条件**。

---

## 二、执行顺序与迁移纪律

### 2.1 V5.5 协同模型与努力程度

| 角色 | 主要职责 | 推荐努力程度 | 共享文件权限 |
|---|---|---|---|
| **GPT-5.6（主责）** | 后端、迁移、算法、IPC、测试、集成、最终决策与验收 | 极高 / 高 | 唯一可在占位期间改 `db-migrations.ts`、`preload.ts`、`run-tests.js` 尾部 |
| **Sonnet（少量前端）** | 纯页面视图、组件迁移、i18n、静态UI测试；不得单独改业务判定或安全边界 | 中 / 高 | 仅主责已冻结契约后的 renderer 文件 |
| **Terra（独立算法复核）** | DOE方向、区间语义、验证切分、可信度指标的反例与验收审查 | 高 | 默认只读；仅在GPT-5.6明确委派的独立测试文件内写入 |
| **Luna（测试与体验核验）** | ML在线临时环境、端到端矩阵、双主题/键盘可达性、i18n核验 | 中 / 高 | 默认只读；可维护独立 `test/v55-*` 或UI冒烟夹具 |
| **Sol（数据与发布复核）** | v23 DDL/FK、升级演练、manifest确定性、发布清单与证据归档 | 高 / 中 | 默认只读；可维护独立迁移fixture/审计脚本 |

努力程度含义：**极高**=跨层高风险实现与最终收口；**高**=有状态/算法/迁移契约的完整交付；**中**=边界明确的实现或验证；**低**=文案、清单或定向复核。Terra、Luna、Sol 是并行辅助，不改变 GPT-5.6 对最终合并与结论的责任。

```text
P0 正确性：A1 → A2 → A3 → A4
                    ↓
工作流骨架：W1 → W2/W3/W4/W5
                    ↓
实验与复现：E1 → E2 → E3 → E4 → R1/R2/R3/R4
                    ↓
算法验证：M1 → M2 → M3/M4 → M5
                    ↓
工程收口：G1 → G2/G3 → G4 → Q1
```

- **v23 合包纪律**：W1、W3、W4、E1、R1、G1 所需 DDL 先由同一负责人汇总成一个 v23 原子迁移包；在 v23 合并完成前，其他任务不得自行创建 v24。
- **共享文件互斥**：`src/main/db-migrations.ts`、`src/main/preload.ts`、`test/run-tests.js` 尾部同一时间只允许一条实现线修改。
- **算法优先级**：A1 是确定性错误，必须先于任何 DOE 增强或新实验功能修复。

---

## 三、任务总表（27 项，约 55–65 人天）

### 波次 A · P0/P1 算法正确性与展示口径

| ID | 状态 | 任务 | 主要落点 | 主责（努力） | 协作/复核（努力） | 估算 |
|---|---|---|---|---|---|---:|
| A1 | ✅ 2026-07-12 · GPT-5.6 + Terra | **DOE 优化方向修复（P0）**：把 campaign `sense` 贯穿 DOE service → ML bridge → `/suggest_sampling`；EI 同时支持 maximize/minimize；默认 maximize 必须与 UI 一致 | `doe-service.ts` / `ml-bridge-service.ts` / `ml/engines/gpbo.py` / `ml/tests/test_gpbo_sense.py` | GPT-5.6（极高） | Terra 反例/镜像审查（高） | 1.5 |
| A2 | ✅ 2026-07-12 · GPT-5.6 + Terra | **批量采样命名与算法诚实化**：当前普通 EI Top-K 不再标称 `qei_virtual_batch_decorrelated`；本期优先改名为 `ei_topk`，若实现局部惩罚去相关则另开明确测试，不冒充 qEI | `doe-service.ts` / `gpbo.py` / DOE UI | GPT-5.6（高） | Terra 算法命名复核（中）；Sonnet 文案（低） | 1 |
| A3 | ✅ 2026-07-12 · GPT-5.6 + Sonnet | **预测区间语义统一**：XGBoost q10–q90 显示“80%分位区间”；GPR ±1.645σ 显示“约90%预测区间”；Conformal 按实际 nominal coverage 展示；禁止统称“90%置信区间” | `page-ml-monitor.js` / `locales/en.js` | GPT-5.6（高） | Sonnet 页面/i18n（中）；Terra 统计口径复核（中） | 1.5 |
| A4 | ✅ 2026-07-12 · GPT-5.6 + Terra | **算法正确性回归**：新增纯函数测试覆盖 maximize/minimize 镜像、sense 缺失兼容、区间标签选择、Top-K 策略名称；ML 在线段验证实际端点契约 | `test/v55-algorithm-contract.js` / Python 单测 | GPT-5.6（高） | Luna 在线矩阵核验（高） | 1.5 |

### 波次 W · 业务状态机、审批与签名留痕

| ID | 状态 | 任务 | 主要落点 | 主责（努力） | 协作/复核（努力） | 估算 |
|---|---|---|---|---|---|---:|
| W1 | ✅ 2026-07-12 · GPT-5.6 | **通用工作流留痕骨架**：v23 新增 `workflow_action_logs`，记录 entity_type/entity_id、from/to status、actor_user_id/name/role、action、note、content_sha256、时间；服务层提供事务内状态迁移+留痕 | migration v23 / `workflow-service.ts` | GPT-5.6（极高） | Sol v23/事务审查（高） | 2.5 |
| W2 | ✅ 2026-07-12 · GPT-5.6 | **DOE 战役收官状态机**：active → completed；completed 禁止继续推荐/回录未完成轮次；支持管理员 reopen 并留痕；页面“已完成”变为真实可达状态 | DOE service/IPC/preload/UI | GPT-5.6（高） | Sonnet 状态入口（低）；Luna 流程冒烟（中） | 1.5 |
| W3 | ✅ 2026-07-12 · GPT-5.6 | **HAZOP 研究级评审**：draft → in_review → reviewed → approved；保存 reviewer/approver，未全部人工复核的行不得批准；状态变化进入 workflow_action_logs | HAZOP service/IPC/preload/UI + v23 | GPT-5.6（极高） | Sonnet 页面（中）；Sol 审批证据复核（中） | 2.5 |
| W4 | ✅ 2026-07-12 · GPT-5.6 + Sol | **SOP 签发与版本链**：新增 parent_sop_id、issued_by_user_id/name、issued_at、content_sha256；已签发版本不可原地修改，新版本必须从已签发版本派生 | SOP service/IPC/preload + v23 + 独立回归 | GPT-5.6（高） | Sonnet 页面/报告（低）；Sol Hash复核（中） | 2 |
| W5 | ✅ 2026-07-12 · GPT-5.6 + Sol | **MOC 职责分离与放大项目生命周期**：默认阻止发起人批准本人 MOC；scaleup project 增 active/completed/archived 状态与关闭条件；可配置单人模式例外但必须审计 | MOC/scaleup services + IPC/preload + v23 + 独立回归 | GPT-5.6（高） | Sonnet 页面（低）；Terra 权限反例（中） | 2 |

### 波次 E · 轻量实验记录与样品批次底座

| ID | 状态 | 任务 | 主要落点 | 主责（努力） | 协作/复核（努力） | 估算 |
|---|---|---|---|---|---|---:|
| E1 | ✅ 2026-07-12 · GPT-5.6 | **实验记录数据模型（v23）**：新增 `experiment_records`、`experiment_samples`、`experiment_measurements`、`experiment_attachments`；只存附件元数据/路径/Hash，不把大文件塞 SQLite | migration v23 / schema assertions | GPT-5.6（极高） | Sol DDL/备份审查（高） | 3 |
| E2 | ✅ 2026-07-12 · GPT-5.6 | **实验记录服务与权限**：结构化 CRUD、状态 draft/in_progress/completed/void；样品码唯一、作废不可物理删除；写走新 `experiment.edit` Capability；operator 仅访问本人/被分配记录 | services/IPC/preload | GPT-5.6（极高） | Terra 权限与状态反例（中） | 3 |
| E3 | ✅ 2026-07-12 · GPT-5.6 + Sonnet | **DOE/放大/任务/批次永久关联**：实验记录可绑定 task、DOE campaign/run、scaleup run、生产批次；从 DOE 回录或 scaleup 实测带入时保留 source_measurement_id | experiment services + DOE/scaleup Drawer + 静态回归 | GPT-5.6（高） | Sonnet 关联入口（低）；Luna 流程核验（中） | 2.5 |
| E4 | ✅ 2026-07-12 · GPT-5.6 + Sonnet | **实验记录工作台 UI**：在现有 DOE/放大页面以 Drawer/Tab 进入，不新建重复大中心；样品、测量、方法、仪器、附件均结构化输入；守 UX 五公约 | DOE page + shared drawer + 静态回归 | Sonnet（高） | GPT-5.6 契约/安全集成（高）；Luna 双主题核验（中） | 3 |

### 波次 R · 可复现推演与知识回流

| ID | 状态 | 任务 | 主要落点 | 主责（努力） | 协作/复核（努力） | 估算 |
|---|---|---|---|---|---|---:|
| R1 | ✅ 2026-07-12 · GPT-5.6 | **不可变运行清单（Run Manifest）**：v23 新增 `decision_run_manifests`；固化输入任务/数据快照 Hash、模型 version/pool SHA、图谱快照、规则集 Hash、单位/设置摘要、算法版本 | migration v23 / `run-manifest-service.ts` | GPT-5.6（极高） | Sol 确定性Hash审查（高） | 3 |
| R2 | ✅ 2026-07-12 · GPT-5.6 | **推演/DOE 创建时自动签封**：scaleup run、DOE round、What-if 关键结果创建后同事务写 manifest；失败不得只写业务行不写 manifest | scaleup/doe/whatif services + v23 `whatif_runs` | GPT-5.6（高） | Terra 原子性测试复核（中） | 2 |
| R3 | ✅ 2026-07-12 · GPT-5.6 + Sonnet | **复现实验入口**：只读展示 manifest 差异；允许“以历史输入复制新草稿”，禁止覆盖历史记录；报告打印 manifest 摘要与 Hash | manifest IPC + DOE readonly Drawer + 静态回归 | GPT-5.6（高） | Sonnet 只读视图（中）；Luna UX核验（中） | 2.5 |
| R4 | ✅ 2026-07-12 · GPT-5.6 + Sol | **实测结果回流候选**：完成且已复核的实验/放大结果可生成“黄金批次候选/模型校准候选”，仅人工确认后进入现有黄金批次或训练池 | experiment/closed-loop/golden-batch + 独立回归 | GPT-5.6（高） | Luna 候选闭环核验（中） | 2.5 |

### 波次 M · 工业算法验证与可信度校准

| ID | 状态 | 任务 | 主要落点 | 主责（努力） | 协作/复核（努力） | 估算 |
|---|---|---|---|---|---|---:|
| M1 | ✅ 2026-07-12 · GPT-5.6 + Terra/Sonnet | **分组/时间验证模式**：训练 schema 增 validation_mode=random_kfold/group_batch/time_rolling；生产默认优先 group_batch，有时间戳时可选 time_rolling | training/server/bridge/schema UI + 定向回归 | GPT-5.6（极高） | Terra 方法反例审查（高） | 3 |
| M2 | ✅ 2026-07-12 · GPT-5.6 + Terra/Sonnet | **区间覆盖率校准**：按目标记录 nominal coverage、实际 coverage、样本数、分组；低样本明确 unavailable；Conformal 校准集不得与评估集复用 | training/predict + interval UI + 定向回归 | GPT-5.6（极高） | Terra 校准集隔离审查（高） | 3 |
| M3 | ✅ 2026-07-12 · GPT-5.6 + Terra/Sonnet | **TrustScore 语义修正**：D3 实现与“Top-3 SHAP集中度”说明一致；前端统一称“可信度指标”而非概率；增加基于执行反馈的分箱校准报告 | predict/IPC/monitor + 定向回归 | GPT-5.6（高） | Sonnet 展示/i18n（中）；Terra 统计口径（中） | 2 |
| M4 | ✅ 2026-07-12 · GPT-5.6 + Terra | **诊断分数诚实化**：未经校准的 noisy-OR softmax 从“后验概率”改为“相对怀疑度”；保留 weak_evidence、路径和样本数；有校准数据后才允许概率措辞 | `diagnosis-service.ts` / `diagnosis-score.ts` / monitor + 独立回归 | GPT-5.6（高） | Sonnet 文案（低）；Terra 概率措辞复核（中） | 1 |
| M5 | ✅ 2026-07-12 · GPT-5.6 + Terra/Sol | **ML 在线验收矩阵**：固定临时模型目录/测试数据，激活现有17个离线 skip；验证 train→predict→DOE→scaleup，不污染仓库 `ml/models` | 临时目录/随机端口 health 夹具 + test | GPT-5.6（高） | Luna 临时环境/矩阵核验（高） | 2.5 |

### 波次 G/Q · 数据完整性、前端架构与发布收口

| ID | 状态 | 任务 | 主要落点 | 主责（努力） | 协作/复核（努力） | 估算 |
|---|---|---|---|---|---|---:|
| G1 | ✅ 2026-07-12 · GPT-5.6 + Sol | **业务外键与孤儿治理（v23）**：DOE/HAZOP/scaleup/experiment/manifest 新表补 FK/index；迁移前报告孤儿，禁止静默删除；新库 hard、历史库给修复清单 | migration v23 + 只读 integrity scan + 独立回归 | GPT-5.6（高） | Sol 升级演练复核（高） | 2.5 |
| G2 | ✅ 2026-07-12 · GPT-5.6 + Sonnet | **Renderer 事件模型首刀**：决策驳回 Drawer 迁 `gwDrawer`；选一个高风险页面把内联事件改为 data-action 委托；保留兼容层并刷新 design-lint 基线 | renderer/shared components + 静态回归 | Sonnet（高） | GPT-5.6 安全/契约验收（高）；Luna 键盘核验（中） | 2.5 |
| G3 | ✅ 2026-07-12 · GPT-5.6 + Sol | **IPC/页面巨石拆分首刀**：`ipc/ml.ts` 按训练/预测/诊断拆注册文件；`page-ml-monitor.js` 先拆纯 view-builder，不迁移状态所有权 | `ipc/ml-training.ts` + 保持注册契约 + 静态核验 | GPT-5.6（高） | Sonnet 纯view-builder（中）；Sol 边界审查（中） | 3 |
| G4 | ✅ 2026-07-13 · GPT-5.6 + 发布责任人 | **版本与发布口径收口**：所有用户可见位置声明当前正式版本 `V1.1.5.4`、简称 `5.4`；V5.5仅为研发代号；完成历史密钥轮换/吊销和许可证分发检查后才允许发布 | package/build/docs/release checklist | GPT-5.6（中） | Sol 发布清单核验（中）；持钥/发布责任人已确认外部动作完成 | 1.5 |
| Q1 | ✅ 2026-07-12 · GPT-5.6 + Terra/Luna/Sol | **V5.5 全链验收**：全新库、v22升级、脏数据演练、双主题UI、ML在线/离线、权限矩阵、报告与复现；最终 `npm run verify` + `npm run test:ui` | all gates | GPT-5.6（极高） | Terra 算法、Luna UI/在线、Sol 迁移/发布并行复核（高） | 2 |

---

## 四、发布阻断条件

以下任一项未完成，V5.5 不得声明收官或发布：

1. A1 DOE maximize/minimize 镜像测试未通过。
2. W3 HAZOP 未形成研究级复核/批准留痕。
3. R2 新生成的关键推演记录存在“业务行有、manifest 无”的情况。
4. M1 仍只提供随机 KFold，却对外宣称跨批次/跨时间泛化可靠。
5. G1 新业务表无 FK/index 或迁移会静默删除历史孤儿。
6. Q1 未在 ML 在线与离线两种环境分别给出验收证据。
7. 历史云端密钥轮换/吊销、正式版本与许可证分发口径未完成外部确认。（已于 2026-07-13 确认完成）

---

## 五、统一验收规则

- 后端数值输入全部显式 `parseFloat` / `parseInt` 并验证有限数。
- 所有用户内容上屏经 `escapeHtml()`；内联字符串参数只允许 `gwOnArg()`，新增页面优先事件委托。
- 所有写 IPC：登录认证 + 业务归属 + 必要的 role/license/capability；前端显隐不算安全边界。
- 状态迁移必须在同一事务内完成“业务状态更新 + workflow_action_logs 写入”。
- 实验记录、manifest、审批日志只允许逻辑作废，不允许无痕物理覆盖。
- 算法测试必须覆盖异常、退化、低样本、缺字段、未知单位、OOD、maximize/minimize 两方向。
- 每项完成后至少执行定向测试；整波完成执行 `npm run verify`；Q1 额外执行 `npm run test:ui` 和 ML 在线矩阵。

---

## 六、完成记录

> 格式：`- YYYY-MM-DD · ID · 模型 · 改动摘要 · 测试增量/最终基线 · 验证证据`

- 2026-07-12 · INIT · Codex · 根据全系统源码审计创建 V5.5 任务状态源与详细实现规格；声明当前正式产品版本为 **V1.1.5.4（简称 5.4）**，V5.5 仅为研发战线代号 · 文档项，未改代码，未运行代码门禁。
