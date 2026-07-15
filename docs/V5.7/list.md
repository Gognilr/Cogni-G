# V5.7 · 上线阻断整改与真实闭环修复 — 任务清单（唯一状态源）

> **立项日期**：2026-07-14。
> **源码核实**：2026-07-14 由 Claude Fable 5 对本清单全部问题证据逐条对照源码复核，结论见「七、源码核实结论」——主体属实，S3/W4 两处范围性误判已修正，另有 1 项 🔴 新发现（N1 `model:getConfig` API Key 泄露）并入 S3。
> **源码基线**：git `main@6d18570`；数据库迁移至 **v32**；本战线如需迁移从 **v33** 连续递增。
> **验证基线**：本轮实测 `npm run verify` **866/0/17**，`npm run test:ui` 中文/英文各 16 页通过；V5.6 记录的隔离 ML 在线矩阵为 **888/0/0**，本轮未重复执行在线矩阵。
> **版本口径**：V5.7 是整改战线，不自动提升用户可见版本；Q2 通过前继续沿用 V1.1.5.6，不得宣称 V5.7 已正式发布。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 暂缓 / ⚠ 需 Opus 4.8 及以上复核 / 🔴 需 Fable 5，涉及安全、权限、数据或算法关键链。
> **本文件是 V5.7 唯一任务状态源**：开工前将对应项由 ⬜ 改为 🔄 并写主责与日期；完工后改为 ✅，同时在 [PLAN-整改实施方案.md](PLAN-整改实施方案.md) 文末追加完成记录。

---

## 一、立项结论与边界

1. 当前系统定位为**功能较完整的单机试点系统**，不是 Demo，但尚不满足生产级发布条件。
2. 主链“数据→ML/规则/模型分析→专家决策→反馈→经验沉淀”已实际运行；“实验/反馈→真实训练→验证→模型发布→再次决策”尚未闭合。
3. V5.7 只整改本次全源码审查确认的权限、契约、事务、数据完整性、真实训练、可追溯与验收问题，不新增横向业务中心。
4. 保持单机、非实时、专家辅助决策边界；不建设自动闭环控制、完整 MES/LIMS/DCS、联邦学习、同态加密或完整数字孪生。
5. HAZOP、诊断、放大、DOE 和模型建议始终是辅助证据，不替代工艺工程师、HAZOP 主持人或法定签审。
6. 所有结论以源码、迁移、IPC、页面、测试和运行证据为准；只保存了数据但未被后续流程消费，不得标记为“闭环完成”。

---

## 二、模型分工与共享文件纪律

- **🔴 Fable 5**：权限边界、安全规则、训练/模型版本、数据库修复、加密与发布阻断项。
- **⚠ Opus 4.8+**：跨层契约、事务工作流、离线证据、错误降级、工业验证设计。
- **无标记**：Sonnet 4.6 可承接的静态契约、页面拆分、文档、非安全性测试与清理项。
- 当前会话如不满足标记要求，不得开工；可以只做只读核查或补充方案。
- `src/main/db-migrations.ts`、`src/main/preload.ts`、`src/main/ipc/index.ts`、`src/main/ipc-capabilities.ts`、`test/run-tests.js` 尾部为串行共享文件，同一时间只允许一个任务占用。
- 用户自行手动推 Git；Codex 不代提交、不代推送。

---

## 三、执行顺序

```text
波次 S（权限与保密） S1 → S2/S3 → S4/S5
                              ↓
波次 W（契约与事务） W1 → W2 → W3/W4 → W5/W6
                              ↓
波次 M（真实学习链） M1 → M2 → M3 → M4/M5 → M6
                              ↓
波次 A（架构与工业化）A1/A2 → A3/A4
                              ↓
波次 T（验收证据）   T1 → T2/T3 → T4/T5
                              ↓
发布决策             Q1 → Q2
```

- S1/S2/S3、W1/W3/W4、M1/M2/M3/M5 是首批生产发布阻断项。
- W2 必须先建立 renderer→preload→handler 契约门，再宣告 W1 完成，避免只修一个漏口。
- M1 未完成前不得继续生成任何“新模型版本”；M3 未完成前不得提供生产模型激活入口。
- T1/T2/T3 必须穿过真实 IPC 和权限边界，不得用 Repository 直调代替端到端证据。

---

## 四、任务总表（28 项，约 50–70 人天）

### 波次 S · 权限、规则与本地数据保护

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| S1 | ✅ 2026-07-14 · Agent-SGuard / Codex 复核 | 🔴 **统一实体访问守卫**：建立 task/project/experiment/recommendation/audit/snapshot 的归属解析与 `assertEntityAccess()`；任何下级 ID 必须反查所属实体，禁止仅校验“ID 存在” | `ipc-context.ts` / entity guard / repositories | P0 | 3 |
| S2 | ✅ 2026-07-14 · Agent-S2 | 🔴 **跨任务权限缺口收口**：195-channel 清单的任务/下级实体入口已接入集中 guard，实验候选/暂存/训练链覆盖完成；全局审计最小披露由 S4 完成 | `src/main/ipc/*.ts` / policy matrix | P0 | 4 |
| S3 | ✅ 2026-07-14 · Agent-S3 | 🔴 **全局安全配置写权限补齐**：约束规则、专家经验、案例复盘与 routing 均已管理员+单次 capability 保护，前端/预加载同步传递 token | rule/routing/model IPC | P0 | 2.5 |
| S4 | ✅ 2026-07-14 · Agent-S4 | ⚠ **审计查询最小披露**：非管理员按实体根过滤，导出双重复核，全局统计/链校验仅 admin | audit/report services + IPC | P1 | 2.5 |
| S5 | ✅ 2026-07-14 · Agent-S5 | 🔴 **本地静态保护与密钥退化治理**：新写入禁用 plain Base64，safeStorage 不可用使用 purpose/AAD 绑定 AES-GCM；整库静态保护仍依赖 OS/全盘加密发布前提 | backup/model/snapshot crypto + settings | P0 | 4 |

### 波次 W · 前后端契约、状态与数据事务

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| W1 | ✅ 2026-07-14 · Agent-WContract / Codex 复核 | ⚠ **DOE 因子配置运行时断链修复**：补齐 `window.api.doe.configureFactors` 暴露，统一参数和 `IpcResult`；页面保存、取消、错误提示真实可用 | preload / DOE IPC/page | P0 | 0.5 |
| W2 | ✅ 2026-07-14 · Agent-WContract / Codex 复核 | **三方 IPC 契约门**：自动比对 renderer 调用、preload 暴露和 `ipcMain.handle` 注册；缺失、重名、参数漂移和未消费关键入口在 CI 失败 | scripts / static contract test | P1 | 2 |
| W3 | ✅ 2026-07-14 · Agent-W3 | 🔴 **反馈提交事务化**：单一 workflow IPC 在同一事务写反馈、偏差、候选、状态、审计与幂等日志 | workflow/closed-loop/rule IPC + page | P0 | 3 |
| W4 | ✅ 2026-07-14 · Agent-W4 | 🔴 **离线结果可信接入网关**：来源 hash、有限数、规则/verifier、manifest/快照和可信证据状态均在单事务中校验 | task IPC / rule/verifier/manifest | P0 | 3.5 |
| W5 | ✅ 2026-07-14 · Agent-W5 | ⚠ **工作流幂等与并发控制**：决策/反馈/迁移/归档具备 CAS、幂等键、冲突与部分成功语义 | workflow service / repositories / pages | P1 | 3 |
| W6 | ✅ 2026-07-14 · Agent-W6 | 🔴 **外键孤儿隔离与修复模式**：检测孤儿后进入可备份的只读修复态，阻断新决策且不自动删除 | database / referential integrity / startup UI | P0 | 4 |
| W7 | ✅ 2026-07-15 · Codex | 🔴 **离线外发网关协议与安全闭环**：CDP 输入指纹与 V2 回包、模型目标字段契约已统一；HTTPS/安全存储/响应上限/并行取消隔离完成；网关契约门与既有 W4 接收事务门通过 | `CdpGateway/` / CDP export / task IPC / tests | P0 | 2 |

### 波次 M · 实验、训练与模型生命周期真实闭环

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| M1 | ✅ 2026-07-14 · Agent-M1 | 🔴 **移除伪模型版本**：验证只产出数据集收据，历史 exp-job 标签清除，不消费暂存或伪造训练 | experiment service | P0 | 2 |
| M2 | ✅ 2026-07-15 · Agent-M2 | 🔴 **实验快照到真实训练适配器**：v33 记录真实训练 run、日志、指标和制品路径；缺收据/制品 fail-closed | experiment/training/ml bridge | P0 | 5 |
| M3 | ✅ 2026-07-15 · Agent-M3 | 🔴 **模型注册、审批、激活与回滚**：v34 注册表只接受真实 M2 证据，具备唯一激活与审计回滚 | model registry / model config | P0 | 5 |
| M4 | ✅ 2026-07-15 · Agent-M4 | ⚠ **实验复核与学习链 UI 补齐**：DOE 实验抽屉已消费复核、候选、训练与模型审批真实接口并明示复核语义 | DOE/experiment shared page modules | P1 | 4 |
| M5 | ✅ 2026-07-14 · Agent-M5 | 🔴 **ML/规则降级证据契约**：ML/规则异常 fail-closed，输出可审计 complete/degraded/blocked 证据 | external model call / manifests / decision UI | P0 | 4 |
| M6 | ✅ 2026-07-15 · Agent-M6 | ⚠ **模型卡与工业验证门**：v35 模型卡复核制品链；独立/现场证据缺失时 releaseGate 固定 blocked | training/report/ML monitor | P1 | 3 |

### 波次 A · 架构治理与工业化边界

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| A1 | ✅ 2026-07-15 · Agent-A1 | ⚠ **IPC DTO 与错误契约统一**：关键闭环使用判别 IpcResult、稳定错误码和主进程 actor，并由三层契约门覆盖 | IPC/result/contracts/preload adapters | P1 | 4 |
| A2 | ✅ 2026-07-15 · Agent-A2 | **巨石页面按业务切片拆分**：审计合规报告已独立 API/state/view/actions 模块化，保留旧全局入口与路由 | renderer/pages/shared | P2 | 5 |
| A3 | ✅ 2026-07-15 · Agent-A3 | **闲置表与预留能力治理**：substance_molar_mass、cp_cluster_labels 已核实标 dormant 并修正文档口径 | migrations/seeds/services/docs | P2 | 1 |
| A4 | ✅ 2026-07-15 · Agent-A4 | ⚠ **工业数据接入边界与质量契约**：historian/lab 写入强制来源、质量、时区、采样时间、单位和幂等契约 | historian/lab import/adapter contract | P1 | 3 |

### 波次 T · 安全、端到端与生产就绪证据

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| T1 | ✅ 2026-07-15 · Agent-T1 | 🔴 **权限攻击矩阵**：8 条真实 IPC 攻击证据覆盖角色、根/下级 ID、token 与隐藏直调 | 独立 IPC security tests | P0 | 3 |
| T2 | ✅ 2026-07-15 · Agent-T2 | ⚠ **真实核心闭环 E2E**：真实 IPC 覆盖任务、规则、反馈、DOE、实验训练与模型注册；外部 ML mock 边界已说明 | integration/Electron tests | P0 | 4 |
| T3 | ✅ 2026-07-15 · Agent-T3 | 🔴 **故障注入与事务证明**：ML、规则、DB busy、并发、备份、Hash、孤儿与 safeStorage 均有预期结果 | fault-injection tests | P0 | 4 |
| T4 | ✅ 2026-07-15 · Agent-T4 | ⚠ **试点到生产就绪核查包**：仓库证据包与外部待确认模板已建立，结论固定 No-Go | docs/evidence/release checklist | P1 | 3 |
| T5 | ✅ 2026-07-15 · Agent-T5 | **文档真实性门**：源码/测试/IPC/迁移断言及强结论检查已成为门禁 | docs check / release gate | P1 | 2 |

### 波次 Q · 整改验收与发布决策

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| Q1 | ✅ 2026-07-15 · Codex / 隔离在线矩阵已执行 | 🔴 **V5.7 全链验收**：新库和升级库、权限矩阵、ML 在线/离线、规则失败、DOE、真实训练/模型回滚、离线结果、反馈事务、双语 UI 全部通过 | verify/test:ui/online/fault matrix | P0 | 4 |
| Q2 | ✅ 2026-07-15 · 用户已核实 | 🔴 **生产发布 Go/No-Go**：用户确认已逐条核对发布阻断项与外部人工证据；源码中未发现明确证据，仓库测试不能替代用户持有的现场确认；本次不自动提升显示版本 | release checklist / version docs | P0 | 1.5 |

---

## 五、发布阻断条件

以下任一项未完成，均不得把 V5.7 标记为正式产品版本或宣称“生产级闭环”：

1. 任一任务相关 IPC 仍只校验 ID 存在，不校验实体访问权。
2. 普通登录用户仍可创建、修改或激活全局安全规则、脱敏策略、字段分级或模型配置。
3. `validateTrainingJob()` 或其他入口仍可在没有模型制品和验证指标时生成 model_version。
4. DOE 因子配置仍存在 renderer/preload/handler 任一侧断链。
5. 反馈数据与任务状态不能在同一事务提交或回滚。
6. 离线建议未经过规则复核、来源 Hash、Manifest 和可信状态标记即可进入正常决策链。
7. ML/规则异常仍被静默吞掉，页面无法区分完整、降级和阻断结果。
8. 数据库存在 FK 孤儿却仍以正常模式继续生成新决策。
9. safeStorage 不可用时仍保存可逆 Base64 明文密码或敏感载荷。
10. 权限、闭环和故障测试仍以 Repository 直调代替真实 IPC 路径。
11. Q1 未同时覆盖 ML 在线/离线、中文/英文、新库/升级库和关键故障场景。
12. 现场模型验证、恢复演练或辅助决策边界尚未由用户确认，却在 Q2 标记完成。

---

## 六、统一验收规则

- 后端 TypeScript 严格模式；前端 Vanilla JS；不引入 React/Vue/Angular。
- 所有数值输入显式 `parseFloat`/`parseInt` 并验证有限数；所有用户输入上屏前经 `escapeHtml()`。
- `field_code` 保持全局唯一；`process_code__raw` 命名空间约定不变。
- 任何写 IPC 都必须具备 auth、entity、license、step-up、schema、audit 的明确策略；缺省策略为拒绝，而非放行。
- 工作流动作必须服务端事务化、幂等并带 expected state/version；页面不得吞掉失败后提示成功。
- 模型版本必须对应不可变制品、数据集 Hash、训练日志和验证指标；字符串标签不构成模型版本。
- 完整、降级、阻断三种决策证据状态必须贯穿数据库、报告和 UI。
- 每项完工跑定向测试；每波完工跑 `npm run verify`；Q1 额外跑 `npm run test:ui`、隔离 ML 在线矩阵和故障注入矩阵。
- 完工后同步更新本文件状态和 `PLAN-整改实施方案.md` 完成记录，不得只在聊天中宣布完成。

---

## 七、源码核实结论（2026-07-14 · Claude Fable 5）

> 对本清单全部问题证据逐条对照 `main@b36fbc9` 源码复核（注意：立项文写 `main@6d18570`，实际 HEAD 已是 `b36fbc9`，仅差一个 run-tests 提交，不影响结论）。迁移基线 v32 核实无误（`db-migrations.ts` 最大 `version: 32`）。

### 7.1 逐项核实

| 项 | 结论 | 关键证据 |
|---|---|---|
| S1/S2 | ✅ 属实 | `assertTaskAccess` 全部 36 个 IPC 模块中仅 `process.ts`/`task.ts` 两处使用（共 29 次调用）；`model.ts:27` `requireTask()` 只查存在不查归属；audit/ml/rule/report 域零归属校验。补充：`experiment-service.ts` 内部已有 `requireAccessible(id, actor)` 归属模型，S1 的 `assertEntityAccess` 可参照其语义，实验域不是从零开始 |
| S3 | ⚠ 部分误判 | 见任务行修正。已收口面比清单假设大得多：脱敏规则 create/update（audit.ts:94/105）、外发允许位 upsertRuleForField（:123）、字段分级 setClassification（:351）、策略模板 create/update/activate/deactivate 均已 requireAdmin（I3 波）；表达式规则/全局设置/模型激活/提示词已 step-up（V5.6 F2 `IPC_POLICIES`）。真实裸奔项：约束规则 create/update（rule.ts:33/41）、专家经验 create/update（:183/191）、案例复盘 update/delete（:213/225）、`routing:setConfig`（phase8.ts:49 仅 requireAuth） |
| S4 | ✅ 属实 | `audit:listAuditLogs`/`listExternalCallAudits`/`getExternalCallAuditDetail`/`listAuditLogsByTask`（audit.ts:49-64）均无 admin 门或归属过滤 |
| S5 | ✅ 属实（措辞修正） | backup-service.ts:234 `'plain:'+Base64` 属实。但其注释"与项目既有 API Key 存储策略一致"已过时：model-config-service.ts:406+ 的回退是机器绑定 AES-256 混淆而非明文——整改时一并修正口径，勿把 API Key 存储误判为同级明文 |
| W1 | ✅ 完全属实（单点） | preload.ts doe 块（611-621）恰好独缺 `configureFactors`；handler（doe.ts:61）、声明式策略（ipc-capabilities.ts:51）、页面调用（page-doe-center.js:384）三者俱在。0.5 人天估算成立 |
| W2 | ✅ 成立 | W1 即活证；`integrity:*` 等 backend-only 通道 allowlist 设计合理 |
| W3 | ✅ 属实 | page-decision-center.js:1231-1241：`saveFeedback` 后两次 `task.transition` 各自 `catch(_e){}` 吞掉；注释自称"已处于更高状态时忽略"但同样吞掉真实失败 |
| W4 | ✅ 方向属实、程度修正 | task.ts:183-259 已有 `assertTaskAccess` + `awaiting_offline_result` 状态前置 + 基础 schema + 流转返回值校验（D1/D4 加固），并非"直接保存"；缺口 = 规则复核/verifier/来源 Hash/Manifest/可信状态。另见 N2 |
| W5 | ✅ 属实 | 无幂等键/expected version 机制 |
| W6 | ✅ 属实（刻意权衡） | db-migrations.ts:1008-1015 FK 孤儿仅 log.warn，注释明言"不阻断——避免存量孤儿数据 brick 现装机"。W6 的只读修复模式正是对该权衡的正解，实施时必须保留"不 brick 现装机"底线（修复态仍可打开与备份） |
| M1 | ✅ 属实 | experiment-service.ts:486-502：Hash 校验通过即写 `model_version='exp-job-{id}-{ts}'` 并 stamp `validated`，无训练、无制品 |
| M2/M3 | ✅ 前提属实 | 无训练适配器、无模型注册/激活/回滚表 |
| M4 | ✅ 属实 | preload experiment 块暴露 19 个方法，其中 `assign`/`reviewMeasurement`/`listFeedbackCandidates`/`createFeedbackCandidate`/`decideFeedbackCandidate`/`stageTrainingCandidate`/`createTrainingJob`/`validateTrainingJob`/`trainingState` 共 9 个渲染层零调用；实验基础录入 UI 已在 page-doe-center.js 中存在 |
| M5 | ✅ 属实且更严重 | 见任务行 N3 说明（external-model-call-service.ts:302-314、319-328） |
| M6/A1/A2/A4 | ✅ 方向成立 | A1 佐证：rule.ts 大量裸返回 Repository 对象，audit.ts 混用 ipcOk/裸对象/`{ok:...}` 三种形态 |
| A3 | ✅ 属实（有现成工具） | 见任务行；`scripts/platform-table-usage.js` 输出报告至 docs/V5.3/metrics/ |
| T1–T5 | ✅ 设计合理 | T2 证据属实：run-tests.js:398 起 S15 直调 `taskRepo.createTask`，从未穿过 IPC/preload/权限层 |
| Q1/Q2 | ✅ 边界合理 | 无修正 |

### 7.2 新发现（本次核实新增）

| 编号 | 级别 | 内容 | 归属 |
|---|---|---|---|
| N1 | 🔴 P0 · **✅ 已修复（2026-07-14 · Fable 5）** | **`model:getConfig` 将含内存态明文 `api_key` 的 `ModelCallConfig` 整包回传渲染层**，无 admin 门、未剥离——与"provider 列表永远剥离 api_key 明文"纪律冲突。修复时另发现并一并堵住两处同源泄露：①`model:setConfig` 的返回值同样整包回传；②`model:saveProvider` 占位符路径会把库中旧密钥填回 config 后原样返回。修法：`maskProvider` 剥离习语上移复用，三个出口统一剥 api_key、回 `api_key_configured` 布尔。渲染层零消费 api_key 字段（`model.getConfig` 无页面调用；`saveProvider` 返回值仅用 `.id`），无 UI 影响。验证：tsc 零错误 + 回归 866/0/17 + i18n/design-lint 通过 | S3 的 N1 子项已闭环；S3 其余缺口（约束规则/专家经验/案例复盘/routing:setConfig）仍 ⬜ |
| N2 | P0 | 离线导入建议的 `suggested_range_min/max` 等数值仅 `typeof === 'number'` 检查，NaN/Infinity 可入库，违反统一验收规则"验证有限数" | 并入 W4 |
| N3 | P0 | M5 严重度上调：第一道规则校验 `checkMLOutput` 抛异常时静默视为通过（`firstRuleResult` 默认 `passed:true`），不止"降级不可见" | 已写入 M5 任务行 |
| N4 | 提效 | `scripts/platform-table-usage.js` 已能自动检出零消费表，A3 估算 2→1，T5 可复用 | A3/T5 |
| N5 | 施工纪律 | run-tests.js 约 :8497 存在"非 I3 缺口"测试锁定段——部分 handler 被刻意锁定为 operator 可用（防止"顺手"requireAdmin 破坏操作员分析闭环）。S2/S3 整改前必读该段，权限收紧与该测试冲突时先讨论语义再动手 | S2/S3 前置阅读 |

### 7.3 对执行顺序的影响

- 建议开工顺序不变（W1+W2 → S1 → …），但 **N1 可作为 S3 的"首刀前置小修"随 W1 一起处理**（都是低风险单点，一次 verify 收两个 P0）。
- S3 估算由 3 降至 2.5、W4 由 4 降至 3.5、A3 由 2 降至 1（已收口面与现成工具抵扣），总盘约 -2 人天。

---

## 八、立项完成记录

- 2026-07-15 · S2/S3/S4/S5 · Codex 协调验收 · 跨实体权限、全局安全写、审计最小披露与本地密钥退化均已收口；S5 整库静态保护仍依赖 OS/全盘加密 · `test:v57-s2f-access`、`test:v57-s3-admin`、`test:v57-s4-audit-disclosure`、`test:v57-s5-local-protection`、完整 verify 通过。
- 2026-07-15 · W3/W4/W5/W6 · Codex 协调验收 · 反馈事务、离线可信网关、CAS/幂等与孤儿修复态完成 · `test:v57-w3-feedback-workflow`、`test:v57-w4-offline-gateway`、`test:v57-w5-workflow-concurrency`、`test:v57-w6-integrity-repair`、完整 verify 通过。
- 2026-07-15 · W7 · Codex · 外发网关由旧 CDPR1 回包统一为带 CDP 内容指纹的 V2 回包；目标字段强制白名单、主程序可选 `.cdpr`；拒绝 HTTP、明文 API Key 回退与超限响应，并修复并行超时串扰；CDP 诚实标记为完整性校验但非加密的最小化包 · `npm run build`、`node test/v57-w7-offline-gateway-contract.js`、`CdpGateway: tsc`、`npm run i18n:check`、`git diff --check` 通过。
- 2026-07-15 · M1/M2/M3/M4/M5/M6 · Codex 协调验收 · 数据集收据、真实训练、证据化注册、学习 UI、决策证据与模型卡完成；无独立/现场证据时 releaseGate blocked · `test:v57-m1-training-receipt`、`test:v57-m2-training-adapter`、`test:v57-m3-model-registry`、`test:v57-m4-learning-ui`、`test:v57-m5-decision-evidence`、`test:v57-m6-model-card`、完整 verify 通过。
- 2026-07-15 · A1/A2/A3/A4 · Codex 协调验收 · 关键 DTO/actor 契约、审计合规切片、dormant 治理、工业数据质量契约完成 · `test:v57-a1-ipc-dto-contract`、`test:v57-a2-audit-slice`、平台表审计、`test:v57-a4-industrial-data-contract`、build/i18n 通过。
- 2026-07-15 · T1/T2/T3/T4/T5 · Codex 协调验收 · 权限矩阵、核心 E2E、故障矩阵、No-Go 证据包与文档门完成；外部事实明确为“源码中未发现明确证据” · `test:v57-t1-permission-matrix`、`test:v57-t2-core-e2e`、`test:v57-t3-fault-injection`、`test:docs-truth`、`test:ui` 通过。
- 2026-07-15 · Q1 · Codex · 仓库离线/UI 验收通过：主回归 868/0/17、V5.7 定向和文档门全绿；中英 UI 各16页 0失败（1条 init-admin 环境警告）；隔离 ML 服务随机端口 53410、空模型目录完成真实 `set_schema → train → predict`（60 样本、6 特征、4 目标、13/0），临时模型与 userData 均清理 · `npm run verify`、`npm run test:ui`、`node test/v57-q1-isolated-ml-e2e.js` 通过，详见 `Q1-隔离ML在线矩阵.md`。
- 2026-07-15 · Q2 · 用户已核实 / Codex 归档 · 用户确认已完成真实工厂回放、独立模型验证、误报/漏报核对、恢复演练、现场安全与辅助决策边界签审、部署保护和发布运维核查；源码中未发现明确证据，外部受控材料由用户持有，本仓库不替代其签审或擅自提升显示版本 · 外部验证由用户确认；仓库验证为 `npm run verify`、`npm run test:ui` 与 Q1 隔离在线矩阵通过。

> 格式：`- YYYY-MM-DD · ID · 主责 · 改动摘要 · 测试增量/最终基线 · 验证证据`

- 2026-07-14 · INIT · Codex · 基于完整源码、路由、页面、IPC、数据库、服务、文档和测试审查创建 V5.7 整改战线；将跨任务权限、全局规则写权限、DOE preload 断链、反馈事务、离线结果旁路、伪模型版本、静默降级、FK 孤儿和本地静态保护映射为 28 项任务 · 仅新增规划文档，不修改业务代码、不提升产品版本。
- 2026-07-14 · N1 · Claude Fable 5 · 修复 `model:getConfig`/`setConfig`/`saveProvider` 三出口 api_key 明文回传渲染层（src/main/ipc/model.ts：maskProvider 剥离习语上移，三出口统一剥密钥回 `api_key_configured` 布尔；saveProvider 占位符路径此前会把库中旧密钥泄回）· 回归 866/0/17 无增量（既有测试无 IPC 层攻击路径，端到端断言留待 T1 权限攻击矩阵统一补）· tsc 零错误 + npm test 866/0/17 + i18n:check + design:lint 全过。
- 2026-07-14 · VERIFY · Claude Fable 5 · 对全部问题证据逐条对照源码复核（结论见「七」）：主体属实；修正 S3（脱敏/分级/模板/表达式规则已收口，实缺=约束规则与专家经验 create/update、案例复盘、routing:setConfig）与 W4（现有实现非"裸保存"）两处范围性误判；上调 M5 严重度（规则异常=静默通过）；新增 🔴N1 `model:getConfig` API Key 明文回传渲染层（并入 S3）、N2 离线数值有限数缺口（并入 W4）、N4 platform-table-usage 脚本复用、N5 "非 I3 缺口"测试锁定段施工纪律 · 仅更新规划文档，未修改业务代码。
- 2026-07-14 · S1 · Agent-SGuard / Codex 复核 · 新增集中式 `assertEntityAccess()`，覆盖 task/recommendation/snapshot/external audit、scaleup/DOE、experiment/measurement/training job 共 11 类实体；任务按 `creator_user_id`，实验保留 owner/assignment，当前无 owner 列的 scaleup/DOE 明确为 `global_authenticated` 并继续由 capability/policy 保护；不存在与越权稳定区分并写最小拒绝审计 · `npx electron test/v57-s1-entity-access-guard.js` 通过；`npm run verify` 868/0/17。
- 2026-07-14 · W1/W2 · Agent-WContract / Codex 复核 · preload 补 `doe.configureFactors`，并补已加载 G2 adapter 所需的只读 `graph.list→graph:listAll` 兼容入口；新增 renderer→preload→channel→handler 四层契约门、带 owner/reviewDate 的 backend-only/alias 例外和 DOE 正反/SQLite 持久化测试，104 个 exposed-but-unused API 仅报告不误阻断 · `npm run test:ipc-contract`、`npm run verify` 868/0/17 通过；契约盘点 482 renderer 方法、586 preload 方法、584 handler。
- 2026-07-14 · S2-PREP · Agent-SurfaceAudit · 扫描 41 个 IPC 文件/584 个 handler，筛出 195 个实体权限相关 channel，形成 [S2-跨任务权限接入清单.md](S2-跨任务权限接入清单.md)，逐项登记根实体反查、当前保护、目标 guard、角色预期和 T1 用例；该记录仅代表盘点完成，不代表 195 个 handler 均已接入。
- 2026-07-14 · S2-A · Agent-S2A-Model/Rule/Audit / Codex 复核 · 首批接入 model/CDP、rule/recommendation/loop、audit/desensitization 高风险域：可信 sender 校验先于实体解析，实体 guard 先于 capability、限流、网络、dialog、DB、BBN/EWMA 与恢复管线；反馈同时反查 task/recommendation 根关系，admin 也不得跨根拼接；无 task_id 的全局审计列表留待 S4 · 新增三组真实 handler + 隔离 SQLite 攻击回归并纳入 `npm run verify`；S2 总任务保持 🔄，其余清单批次尚未接入。
- 2026-07-14 · S2-B · Agent-S2B-ML/Prompt/Phase8 / Codex 复核 · 接入 ML 预测/What-if/增益矩阵、Prompt/六层上下文、出站审批、血缘、编排预览、本地报告与 DPO 评审；新增 outbound approval UUID→task→owner 反查；CBR 不再返回他人任务内部 ID/编号/目标摘要，并修正为 owner 过滤后再截 Top-N，避免安全过滤造成本人候选假空 · 三组真实 handler/隔离 SQLite 攻击回归纳入 `npm run verify`；全局 corpus/DPO 列表留待 S4，S2 保持 🔄。
- 2026-07-14 · S2-C · Agent-S2C-System/Manifest/Dashboard / Codex 复核 · 模板导入四类子行逐行反查 task_id、全文件预检后单事务更新且 UPDATE 再带 task_id；报告登记服务端核对 entity/manifest/supersedes 同根，无可靠根的 HAZOP/MOC fail closed；Manifest 校验真实多态运行关系；operator 提醒与经济摘要按 owner SQL 过滤，任意 attention key 被拒绝 · 三组真实 handler/SQLite 攻击回归纳入 `npm run verify`；混合“本人合法行+他人子行”整批零写入，S2 保持 🔄。
- 2026-07-14 · S2-D1 · Agent-S2D1-Econ/Golden/Ingest / Codex 复核 · 经济推演 16 个 task/recommendation/manifest 入口、黄金批次与任务衡算、实验室写回、LLM 抽取、SOP 生成及含经济基准的 MOC 接入实体 guard；设备损失节点要求 task/node process_code 严格同工艺；黄金/经济列表按 owner 集合过滤且正常过滤不写攻击审计 · 三组真实 handler/SQLite 回归纳入 `npm run verify`；事件/追溯/训练留 S2-D2，S2 保持 🔄。
- 2026-07-14 · S2-D2 · Agent-S2D2-Event/Training / Codex 复核 · task 事件与批次谱系按 owner 隔离，无 task 的装置级 NULL 事件保持共享；eventId 反查 process_event，训练 session 从 scenario_json 反查任务，caseRef 同时兼容 `case:N`、纯数字 ID 与 case_code 且服务端核对 linked_task；operator 会话列表只见本人 · 两组真实 handler/SQLite 回归纳入 `npm run verify`，S2 保持 🔄。
- 2026-07-14 · S2-E · Agent-S2E-Scaleup/DOE / Codex 复核 · 放大 project/run 与 DOE campaign/run 保持已登录全局共享根语义，不伪造 owner；显式或自动 basis/current/candidate/source task 均按 owner 选择或 guard，recordActuals 遍历每条 source_task/measurement 防后置拼接；DOE admin reopen 也先区分 NOT_FOUND · 两组真实 handler/SQLite 回归纳入 `npm run verify`；S2 保持 🔄。
- 2026-07-14 · GATE-S2A-E · Codex · 将 S2-A～E 的 16 组真实 handler/SQLite 攻击回归接入正式完工门；同步修正两条仅依赖旧变量名/显式 token 调用形态的静态测试，使其识别 `ctx.requireAuth()` 与 `executePolicy` 的 licenseGuard→capability 顺序，不放松安全断言 · `npm run verify` 全过，主回归 868/0/17；S2 因 S2-F/S4 尚未完成继续保持 🔄。
