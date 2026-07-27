# ChatGPT 外部源码审查报告（批次 2：IPC / preload / capability）

> 审查日期：2026-07-27  
> 审查方式：只读；逐一核对 18 个指定文件，并沿 IPC 调用链追到实体访问守卫及对应服务层校验。  
> 口径：`P0` 可导致越权写入、正式证据污染或关键安全门失效；`P1` 为高概率数据/权限缺陷；`P2` 为防御深度或资源边界问题。

## 总体判断

统一登录门、Zod 入参校验、主要高危 capability 已接入，但 4 组任务事实 IPC 未执行任务/建议归属校验，普通登录用户可跨任务读取或写入预测实绩、建议兑现及因果证据；配置变更草稿也未绑定发起人。当前不宜把 IPC 权限层判为闭环。

## 发现清单

| 编号 | 严重级 | 文件:行 | 问题 | 触发条件 | 代码证据 | 修复建议 |
|---|---|---|---|---|---|---|
| B2-01 | P0 | `src/main/ipc/production-evidence-gate.ts:45-52`；`prediction-observation.ts:17-26`；`recommendation-effectiveness.ts:11-12`；`causal-benefit-attribution.ts:11-19` | 多个任务级事实端点只验证“已登录/持有 capability”，未校验目标任务或建议是否属于当前用户，形成水平越权读写。 | operator 登录后取得自己的对应 capability，传入他人 `task_id`、`recommendation_id` 或 observation UUID；只读端点甚至不需要 capability。 | 同批次已有正确范式：`productionEvidence:listByTask` 在 70-72 行、`predictionObservation:summaryForTask` 在 29-31 行调用 `ctx.assertEntityAccess('task', ...)`；上述端点没有同类调用。服务层只查“记录是否存在”，不检查当前 actor：`prediction-observation-service.ts:40-48,65-71,99-101`、`recommendation-effectiveness-service.ts:11-28`、`causal-benefit-attribution-service.ts:51-91`。 | 所有任务绑定端点在任何读/写前调用实体守卫。按 observation UUID 反查 task 后再鉴权；建议兑现用 `assertEntityAccess('recommendation', id, 'write')`；因果归因用 task `execute/read`；无任务归属的记录仅 admin 可读写。新增两个用户的越权回归测试。 |
| B2-02 | P1 | `src/services/production-evidence-gate-service.ts:245-253` | 生产证据快照未验证 `recommendation_id`、`batch_id` 与 `task_id` 的真实关系，可制造“任务 A + 建议/批次 B”的正式证据快照。 | 调用 `productionEvidence:snapshot` 时三个 ID 均真实存在但互不归属。 | 服务只把三个 ID直接写入 `production_evidence_snapshots`；没有查询 `recommendations.task_id` 或 `analysis_tasks.production_batch_id`。IPC 的 Zod 仅验证类型与正整数（27-33 行），不能证明业务归属。 | 在同一事务内从数据库反查关系并 fail-closed：建议必须属于任务；批次必须等于任务绑定批次（或符合明确的允许规则）；把关系断言加入快照服务单测。 |
| B2-03 | P0 | `src/main/ipc/config-change-set.ts:42-55,68-70,77-79`；`src/services/configuration-change-set-service.ts:79-103,181-200` | 配置变更集未建立草稿所有权边界：任意已登录用户可增删他人 DRAFT 明细、刷新影响面、取消他人 DRAFT；还可无 capability 否决任意待复核/已批准变更。 | 用户知道或从全局 `list/get` 获得变更集 UUID。 | `addItem` 接收 actor 却不与 `requested_by` 比较；`removeItem` 参数直接命名 `_actor`；`cancel` 仅在非 DRAFT 时才检查发起人；`reject` 不做角色、发起人或 capability 校验。全局认证门只能证明“已登录”，不能证明对该变更集有权。 | 以稳定 `requested_by_user_id/reviewed_by_user_id` 存归属，DRAFT 编辑/取消仅发起人或 admin；reject 仅 reviewer/admin 且需独立 capability 或明确的复核角色策略。列表按权限过滤，禁止以可变 display name 做身份判定。 |
| B2-04 | P1 | `src/main/ipc/data-quality.ts:99-128`；`src/services/training-admission-service.ts:412-444` | B 级正式训练批准先落业务批准，再写审计链；审计写失败被空 `catch` 吞掉，接口仍返回成功，与“批准必须审计哈希链留痕”的契约冲突。 | `auditRepository.writeAuditLog` 因数据库锁、审计表损坏或哈希链异常抛错。 | 服务在 440-441 行先更新 `reviewed_by/reviewed_at/review_note`；IPC 113-128 行随后写审计，128 行明确吞掉失败。批准事实与审计链不是一个原子操作。 | 将批准更新与审计追加置于同一事务边界，或先生成可验证审计后提交批准；任一失败均 fail-closed。至少返回稳定错误且不得把候选判为已批准。 |
| B2-05 | P1 | `src/main/ipc/lims-import.ts:40-45`；`src/main/ipc/mes-erp.ts:16-20` | 两个本地文件预览口直接接受 renderer 提供的任意绝对路径，未调用已有的 `ctx.assertSafeFilePath`，扩大了受损 renderer 的本地文件读取面。 | renderer/XSS 调用 preload API 并传入敏感本地文件路径；适配器尝试按内容解析。 | 同批次 `handoverTemplate:recognize` 在 28-33 行先调用 `ctx.assertSafeFilePath`；LIMS/MES 预览没有路径守卫，且 `mesErp` 注册函数把 `ctx` 命名为 `_ctx`。路径与文件尺寸的深层风险在批次 3 继续核查。 | 文件句柄必须来自主进程文件选择器并做一次性授权绑定；最低限度校验绝对路径、允许扩展、真实路径、普通文件、大小上限，并拒绝设备路径/符号链接绕过。 |
| B2-06 | P2 | `src/main/ipc/production-evidence-gate.ts:32`；`src/main/ipc/config-change-set.ts:20` | `z.record(z.unknown())` 只验证外层对象，没有键数、深度和序列化字节上限；内容会进入 JSON 持久化/差异计算。 | 登录用户提交超大 `refs` 或 `after` 对象。 | `productionEvidence.snapshot` 将 `refs` 原样放入 `evidence_json`；配置变更集对 `after` 做规范化、JSON 序列化和逐字段 diff。当前 schema 无 `.max()` 等资源边界。 | 建立共享的受限 JSON schema/守卫：最大字节、最大深度、最大键数、禁止危险键；在 IPC 解包后、业务计算前拒绝超限对象。 |

## 待核实假设

1. `analysis_tasks.creator_user_id` 是任务所有权的稳定事实源；本仓库的 `entity-access-guard.ts` 已按此实现，因此本报告据此判断 B2-01。
2. 配置变更若产品意图是“所有登录专家共享编辑”，也仍需明确并发/责任策略；当前 `requested_by` 与四眼约束表明它不是无主共享草稿，故 B2-03 判为缺陷。
3. LIMS/MES 预览若未来被限制为仅接受文件选择器返回的句柄，需以主进程保存的授权记录证明；当前 API 接受任意字符串路径，未见该绑定。
4. `CapabilityEntry.userId` 虽未在 `verify()` 直接比较，但 `setCurrentUser()` 会在用户 ID 变化时 `clearAll()`；本批次未把这一防御深度问题升级为缺陷。

## Handler 校验落点矩阵

统一前置事实：`src/main/ipc/index.ts` 通过 `withAuthGate` 包装注册期 handler；`src/main/ipc-auth-gate.ts:64-87` 对除认证/窗口白名单外的所有 channel 执行全局登录校验。下表的“认证”是在此前提下列出额外角色/实体校验。

| 模块 / handler | IPC 入参校验 | capability / 认证 | 服务层实际校验落点 |
|---|---|---|---|
| `runtime:getMode` | `runtime.ts:31-32` 无参 schema | 全局登录 | 运行模式服务只读 |
| `runtime:listProfiles` | `41-42` 无参 schema | `43` admin | profile 列表只读 |
| `runtime:switchMode` | `52-57` enum+token | `58-59` admin + 单次 token | runtime service 校验模式并执行切换 |
| `provenance:record` | `provenance.ts:113-114` OriginSchema | `115` 登录 + `105` reusable token | provenance service 校验实体类型、来源与哈希字段 |
| `provenance:recordTransformation` | `124-125` TransformationSchema | `126` 登录 + reusable token | service 校验父血缘、变换定义 |
| `provenance:recordConsumption` | `143-144` ConsumptionSchema | `145` 登录 + reusable token | service 校验 lineage 与消费实体 |
| `provenance:traceBack/traceForward` | `159-170` TraceSchema | 登录 | service 限深遍历 |
| `provenance:ofEntity/get` | `177-188` Entity/Get schema | 登录 | service 参数化查询；无任务归属模型 |
| `dataQuality:dashboard` | `data-quality.ts:24-28,53-62` | 登录 | `getQualityDashboard` 过滤 process/since/limit |
| `dataQuality:admission` | `30-38,68-80` | 登录 | `evaluate*Admission` 校验候选、实体等级及准入规则 |
| `dataQuality:candidates` | `40-44,84-96` | 登录 | `listTrainingCandidates` 限制状态与数量 |
| `dataQuality:approveTraining` | `46-50,99-110` | admin + 单次 token | `training-admission-service.ts:412-444` 校验 ready、仅 B、理由/actor；审计非原子，见 B2-04 |
| `batchAlignment:suggest` | `batch-alignment.ts:9-17` | 登录 | `batch-alignment-service.ts:65-72,89` 校验工艺、1..500 条、ISO 时间及时滞边界 |
| `batchLineage:list/card` | `batch-lineage.ts:15-16` | 登录 | service 参数化查询、card 不存在返回 null |
| `batchLineage:confirm` | `17` Confirm schema | reusable `graph.edit` | `batch-lineage-service.ts:45-76` 校验批次未锁、窗口/原料/产品/化验归属 |
| `batchLineage:bindQualityEvents` | `18` batch+1..500 event IDs | reusable `graph.edit` | service 校验批次存在、事件存在且未绑其他批次 |
| `reconciliation:listModels/getModel` | `reconciliation.ts:21-27` | 登录 | service 参数化查询 |
| `reconciliation:saveModel` | `29-38` ModelInput+token | reusable `graph.edit` | `reconciliation-service.ts:115-139` 校验字段唯一、系数、容差、状态 |
| `reconciliation:run` | `41-47` RunInput | 登录 | service 要求 active 模型并由协调引擎校验可观测性 |
| `reconciliation:listRuns` | `49-51` 可选 model/batch | 登录 | service 参数化查询，最多全局 500 |
| `plantCalendar:list/get` | `plant-calendar.ts:31-32` | 登录 | service 参数化查询 |
| `plantCalendar:upsert` | `33-39` Calendar schema+token | reusable `graph.edit` | `plant-calendar-service.ts:68-90` 校验时区、班次、检修窗、生效期 |
| `plantCalendar:coordinate` | `41` Coordinate schema | 登录 | service 校验时间并计算生产日/班次/周期坐标 |
| `limsImport:pickFile` | `lims-import.ts:30-37` undefined | 登录 | Electron 文件选择器 |
| `limsImport:preview` | `40-45` path+mappings、映射≤1000 | 登录 | adapter 校验格式；缺主进程路径授权，见 B2-05 |
| `limsImport:importFile` | `48-67` ImportInput、映射≤1000 | reusable `historian.import` | import service 校验字段字典、重复样本并事务写入 |
| `limsImport:listForAlignment` | `70-74` process+limit≤500 | 登录 | 参数化查询 |
| `mesErp:pickFile` | `mes-erp.ts:11-14` undefined | 登录 | Electron 文件选择器 |
| `mesErp:previewFile` | `16-20` path+4 类 exportKind | 登录 | adapter schema/map 校验；缺路径授权，见 B2-05 |
| `handoverTemplate:exportAll` | `handover-templates.ts:12-14` undefined | 显式登录 | service 生成固定命名工作簿 |
| `handoverTemplate:recognize` | `28-35` path string | 登录 + `assertSafeFilePath` | service/Excel adapter 识别模板 |
| `modelQualification:latest/listLatest` | `model-qualification.ts:38-47` ID schema | admin | service 校验安全正整数并参数化查询 |
| `modelQualification:assess` | `50-58` AssessSchema | admin + 单次 token | `model-qualification-service.ts:126-169` 校验模型存在、证据门结构并事务落资格 |
| `productionEvidence:assess` | `production-evidence-gate.ts:39-42` RawDims | 登录 | 纯函数归一化/联判 |
| `productionEvidence:snapshot` | `45-52` SnapshotSchema | reusable token；缺 task write | service 仅校验数值 ID 后直接写，见 B2-01/B2-02/B2-06 |
| `productionEvidence:get/listByTask` | `55-74` id/task+limit | 登录 + task read | service 参数化查询 |
| `predictionObservation:recordPrediction/recordActual` | `prediction-observation.ts:17-23` Prediction/Actual | reusable token；缺实体 write | service 校验存在性/数值/区间，但不校验 actor，见 B2-01 |
| `predictionObservation:get` | `25` id | 仅登录；缺实体 read | service 直接按 UUID 返回全行，见 B2-01 |
| `predictionObservation:coverage` | `26` model+field | 登录 | service 聚合全模型；若模型性能为全局公开则可接受 |
| `predictionObservation:summaryForTask` | `27-32` task | task read | service 仅返回聚合投影 |
| `recommendationEffectiveness:upsert` | `recommendation-effectiveness.ts:8-11` Write | reusable token；缺 recommendation write | service 反查建议并生成训练候选，见 B2-01 |
| `recommendationEffectiveness:list` | `12` task | 仅登录；缺 task read | service 直接按 task 查询，见 B2-01 |
| `causalAttribution:attribute` | `causal-benefit-attribution.ts:11-14` task+token | 单次 token；缺 task execute | service 计算并写正式因果报告，见 B2-01 |
| `causalAttribution:list` | `16-19` task | 仅登录；缺 task read | service 直接按 task 查询，见 B2-01 |
| `configChangeSet:list/get` | `config-change-set.ts:30-36` status/id | 登录 | 全局配置读取；当前同时泄露全部草稿 UUID |
| `configChangeSet:createDraft` | `38-40` title | 登录 | service 记录可变 actor 名称 |
| `configChangeSet:addItem/removeItem/previewImpact` | `42-55` domain/key/object/id | 登录；无归属校验 | service 校验 DRAFT/域/真相表，但不校验发起人，见 B2-03/B2-06 |
| `configChangeSet:submit/approve/apply` | `58-75` id+独立 token | 各自单次 token | service 校验状态、四眼、基线漂移及原子 apply |
| `configChangeSet:reject/cancel` | `68-79` id/note | 仅登录 | service 归属/角色约束不足，见 B2-03 |
| `configChangeSet:cloneAsDraft` | `81-83` id | 登录 | service 克隆为当前 actor 草稿 |

## 实际读取文件与行数

指定范围 18/18，合计 2182/2182 行：

| 文件 | 行数 |
|---|---:|
| `src/main/preload.ts` | 956 |
| `src/main/ipc-capabilities.ts` | 252 |
| `src/main/ipc/runtime.ts` | 72 |
| `src/main/ipc/provenance.ts` | 193 |
| `src/main/ipc/data-quality.ts` | 145 |
| `src/main/ipc/batch-alignment.ts` | 21 |
| `src/main/ipc/batch-lineage.ts` | 19 |
| `src/main/ipc/reconciliation.ts` | 53 |
| `src/main/ipc/plant-calendar.ts` | 42 |
| `src/main/ipc/lims-import.ts` | 76 |
| `src/main/ipc/mes-erp.ts` | 22 |
| `src/main/ipc/handover-templates.ts` | 38 |
| `src/main/ipc/model-qualification.ts` | 60 |
| `src/main/ipc/production-evidence-gate.ts` | 77 |
| `src/main/ipc/prediction-observation.ts` | 34 |
| `src/main/ipc/recommendation-effectiveness.ts` | 13 |
| `src/main/ipc/config-change-set.ts` | 88 |
| `src/main/ipc/causal-benefit-attribution.ts` | 21 |

调用链补充核查：`src/main/ipc/index.ts`、`ipc-auth-gate.ts`、`ipc-context.ts`、`entity-access-guard.ts`，以及上述 handler 直接调用的 15 个服务文件中相关方法。

## 未覆盖

1. 未启动 Electron UI 做恶意 renderer 的动态 IPC 攻击；结论来自可达 preload API、统一认证门和 handler/service 控制流。
2. 未对文件适配器的尺寸、设备路径、符号链接及解析炸弹做完整审查；这些属于批次 3。
3. 未修改源码、未补测试；本批次仅输出审查证据。

## 修复优先级 Top 5

1. 为 B2-01 的所有任务事实端点补齐实体归属校验及双用户越权测试。
2. 修复配置变更集草稿/复核的稳定用户 ID 归属与角色边界。
3. 将训练准入批准与审计哈希链写入改为 fail-closed 原子操作。
4. 校验生产证据快照 task/recommendation/batch 三者真实关系。
5. 收紧文件预览授权和任意 JSON 的尺寸/深度边界。

---

## 修复复验记录（2026-07-27）

本批 6 项已全部修复，状态为 **6/6 已关闭**。

| 编号 | 状态 | 修复结果 |
|---|---|---|
| B2-01 | ✅ | 任务、建议与 observation 端点统一在读写前执行实体访问校验；无任务归属记录仅管理员可访问。 |
| B2-02 | ✅ | 生产证据快照在同一事务边界核验建议归属任务、批次等于任务绑定批次。 |
| B2-03 | ✅ | 连续迁移 v56 增加稳定用户 ID；草稿编辑/取消/预览/列表按发起人或管理员过滤，否决强制异人 reviewer。 |
| B2-04 | ✅ | B 级训练批准与审计追加改为同事务，审计失败回滚批准事实。 |
| B2-05 | ✅ | LIMS/MES 预览只接受当前 renderer 经主进程选择授予的一次性真实文件，校验真实路径、普通文件、扩展名与大小。 |
| B2-06 | ✅ | 新增共享受限 JSON 守卫，限制字节、深度、键数并拒绝 `__proto__` 等危险键。 |

复验证据：`test/v60-external-review-b2.js` 覆盖双用户水平越权、跨任务关系、草稿所有权、审计回滚、文件授权和恶意 JSON；完整 `npm run verify` 退出码 0。
