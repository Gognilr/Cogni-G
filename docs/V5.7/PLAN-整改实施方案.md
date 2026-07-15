# V5.7 · 上线阻断整改与真实闭环修复 — 详细实施方案

> 对应唯一状态源：[list.md](list.md)。
> 立项基线：2026-07-14，`main@6d18570`，数据库 v32，离线门禁 866/0/17，双语 UI 各 16 页通过。
> 本方案只定义整改目标、代码落点、契约、迁移和验收证据；任务状态只能在 `list.md` 更新。

---

## 0. 目标、非目标与完成定义

### 0.1 目标

1. 将“已登录”升级为服务端可证明的实体级访问控制，消除跨任务、跨实验和下级 ID 越权。
2. 将全局规则、脱敏、字段分级、路由、模型和提示词激活纳入统一高风险策略。
3. 修复 renderer→preload→IPC 契约断链，并建立自动化契约门防止复发。
4. 将反馈、状态、审计、候选沉淀改成原子工作流，消除保存成功但状态失败的假闭环。
5. 让离线建议进入与在线建议同等级的来源、规则、快照和可信状态治理。
6. 删除“验证快照即生成模型版本”的错误语义，接通真实训练、验证、注册、批准、激活和回滚。
7. 将 ML/规则异常从静默降级改为可追溯的 `complete/degraded/blocked` 证据状态。
8. 对 FK 孤儿、敏感本地数据、密钥退化和恢复演练建立生产发布硬门。
9. 用真实 IPC/Electron 路径证明闭环，而不是用 Repository 直调或静态字符串断言替代。

### 0.2 非目标

- 不新增业务中心，不更换前端框架，不迁移到 Web/SaaS。
- 不建设完整 MES、LIMS、DCS、SIS、实时自动控制或复杂多租户组织架构。
- 不以 V5.7 名义引入联邦学习、同态加密或完整数字孪生。
- 不把 HAZOP、诊断、DOE、放大或模型建议包装为法定签审或自动控制指令。
- 不在 Q2 前修改用户可见版本，不因测试全绿自动宣告生产发布。

### 0.3 “完成”的证据定义

一个整改项只有同时满足以下条件才能标记 ✅：

1. 源码调用链完整，页面、preload、IPC、服务、Repository/数据库均有必要落点。
2. 安全边界由主进程强制，不能依赖按钮隐藏、前端角色判断或 renderer 传入操作者。
3. 成功和失败路径都有稳定 DTO、错误码、审计与用户可见结果。
4. 有至少一个正例、一个反例和一个异常/并发例的自动测试。
5. 定向测试通过；所属波次收口时 `npm run verify` 通过。
6. `list.md` 状态和本文完成记录同步更新。

---

## 1. 当前源码事实与问题证据

| 问题 | 当前证据 | 直接后果 | 映射任务 |
|---|---|---|---|
| 全局认证不等于实体授权 | `src/main/ipc-auth-gate.ts` 明确要求各 handler 自行 `assertTaskAccess` | 漏写一个 handler 即可能跨任务访问 | S1、S2、T1 |
| 模型入口只校验任务存在 | `src/main/ipc/model.ts` 的 `requireTask()` 未校验 owner | 可对其他用户任务调用/排队模型 | S1、S2 |
| 审计入口只校验任务存在或直接按 ID 查询 | `src/main/ipc/audit.ts` | 任务审计、外发详情和快照存在越权面 | S2、S4 |
| 约束规则/专家经验创建修改、routing:setConfig 仅登录闸 | `rule.ts:33/41/183/191/213/225`、`phase8.ts:49`（核实修正：脱敏规则/字段分级/策略模板已 requireAdmin，表达式规则/模型激活/提示词已 step-up，勿重复施工） | 普通登录用户可改约束规则与专家经验，间接改变决策安全边界 | S3、T1 |
| ~~`model:getConfig` 整包回传含 api_key 明文（核实新发现 N1）~~ **✅ 已修复 2026-07-14**：getConfig/setConfig 返回/saveProvider 返回三出口统一 maskProvider 剥离 | `src/main/ipc/model.ts` | ~~任何已登录 operator / 被 XSS 注入的渲染进程可读走云端 API Key~~ 已封堵 | S3（N1 子项闭环） |
| DOE 页面调用未经过 preload 暴露 | `page-doe-center.js` 调用 `configureFactors`，`preload.ts` 缺失 | 因子保存运行时 `is not a function` | W1、W2 |
| 反馈保存和状态推进分离 | `page-decision-center.js` 连续调用并吞掉 transition 异常 | 数据已保存、状态卡住但页面报成功 | W3、W5 |
| 离线结果未经规则复核/verifier/Manifest 即保存推荐（核实修正：已有任务归属、状态前置、基础 schema 与流转返回值校验，非"裸保存"；另数值仅 typeof 检查，NaN/Infinity 可入库） | `src/main/ipc/task.ts:183-259` | 绕过在线规则、verifier、Manifest 和可信证据；非有限数可入库 | W4 |
| FK 孤儿只告警 | `src/main/db-migrations.ts` 的迁移后检查 | 带断链数据继续生成新业务事实 | W6、T3 |
| 验证训练作业生成版本字符串 | `experiment-service.ts:validateTrainingJob()` | 没有模型制品却出现 model_version | M1、M2、M3 |
| 实验学习入口缺少稳定 UI 消费 | preload 暴露多个 review/candidate/training 方法，但 renderer 无明确调用链 | 后端有表和 API，用户无法完成闭环 | M4 |
| ML/规则异常被吞掉（核实上调严重度：`checkMLOutput` 与 ML 预测同一 catch，规则校验抛异常时 `firstRuleResult` 保持默认 `passed:true`，即**规则异常=静默通过**；全局规则 :319-328 同样吞掉） | `external-model-call-service.ts:302-314/319-328` | 第一道规则拦截失效仍按"通过"继续；降级结果可能被误认为完整验证结果 | M5、T3 |
| safeStorage 不可用时保存 `plain:` Base64 | `src/services/backup-service.ts` | 密码可逆，和“加密存储”口径冲突 | S5 |
| S15 闭环测试直调 Repository | `test/run-tests.js` | 无法发现 preload、权限和事务断链 | T2 |
| 预留表无明确消费者 | `substance_molar_mass`、`cp_cluster_labels`（核实属实；`scripts/platform-table-usage.js` 已可自动检出，2026-07-14 实测输出"零消费表：substance_molar_mass"） | 数据模型和产品宣称可能漂移 | A3、T5 |

### 1.1 源码核实与勘误（2026-07-14 · Claude Fable 5）

上表全部证据已逐条对照 `main@b36fbc9`（立项文写 `6d18570`，实际 HEAD 多一个 run-tests 提交，不影响结论）复核，迁移基线 v32 无误。逐项结论与新发现的完整表格见 [list.md「七、源码核实结论」](list.md)，此处只列影响施工的勘误：

1. **S3 范围收窄**：I3 波已把脱敏规则 create/update、外发允许位、字段分级、策略模板全链 requireAdmin；V5.6 F2 已把表达式规则、全局设置、模型激活、提示词、物理极值纳入 step-up。S3 真实缺口只剩约束规则 create/update、专家经验 create/update、案例复盘 update/delete、`routing:setConfig`，外加新发现 N1。
2. **N1（🔴 新发现）**：`model:getConfig` 把含 `api_key` 明文的 `ModelCallConfig` 整包回传渲染层（model.ts:39-41），与 model.ts:90 "provider 列表永远剥离 api_key"纪律冲突。改动一行级，建议随 W1 首刀一起修。
3. **W4 程度修正**：`receiveOfflineResult` 已有归属/状态/schema/流转四重校验，整改是"补规则复核+来源证据"而非重写；同时补 `Number.isFinite` 数值门（N2）。
4. **M5 严重度上调**：规则校验异常=静默通过（见上表），fail-closed 改造属安全红线级。
5. **框架已存在**：§2.2 设想的声明式 policy 并非从零建设——`IPC_POLICIES` + `executePolicy`（含 entityGuard/licenseGuard hook、Zod schema、step-up）已于 V5.6 F2/G1 落地并被 doe/scaleup 域使用，S1–S3 是**扩展接入面**，不是新建框架；`ADMIN_ONLY_CAPABILITY_OPS`（auth.ts:20）已提供 op 级 admin 限定。
6. **施工纪律（N5）**：`test/run-tests.js` 约 :8497 有"非 I3 缺口"锁定段，刻意保证部分 handler 对 operator 开放（保护操作员分析闭环）。S2/S3 收权限前必读，与该测试冲突时先议语义再动手。
7. **W6 权衡背景**：FK 孤儿仅告警是记录在案的刻意决策（"避免 brick 现装机"，db-migrations.ts:1013）。只读修复模式是正解，但修复态必须保证库仍可打开、可备份，不得违背原底线。
8. **正面参照**：`experiment-service.ts` 的 `requireAccessible(id, actor)` 已实现"下级 ID 反查归属"语义，S1 的 `assertEntityAccess` 可直接参照，实验域接入成本低。

---

## 2. 目标架构与五条公共契约

### 2.1 实体访问契约：由下级 ID 反查根实体

新增集中式实体访问层，建议落在 `src/main/entity-access-guard.ts`，并由 `IpcContext` 暴露：

```ts
type EntityKind =
  | 'task'
  | 'recommendation'
  | 'decision_snapshot'
  | 'external_call_audit'
  | 'project'
  | 'scaleup_run'
  | 'doe_campaign'
  | 'doe_run'
  | 'experiment'
  | 'measurement'
  | 'training_job';

type EntityAction = 'read' | 'write' | 'execute' | 'delete' | 'export';

interface EntityAccessResult {
  root_kind: 'task' | 'project' | 'experiment' | 'system';
  root_id: number;
  owner_user_id: number | null;
  allowed: boolean;
  reason: string;
}

ctx.assertEntityAccess(kind, id, action): EntityAccessResult;
```

规则：

- 不接受 renderer 传入的 owner、operatorName 或 root task ID 作为权威关联。
- recommendation/snapshot/audit 等下级 ID 必须在数据库反查其 task。
- admin 是否允许跨实体访问由单一策略决定；普通 operator 默认仅本人任务。
- 找不到实体返回 `ENTITY_NOT_FOUND`；存在但无权返回 `ENTITY_ACCESS_DENIED`，不得混成普通业务异常。
- 权限拒绝必须写最小化审计，不在错误信息泄露目标实体内容。

### 2.2 IPC 默认拒绝契约

> 核实注（2026-07-14）：`IPC_POLICIES` + `executePolicy`（ipc-policy.ts，含 Zod schema、step-up、entityGuard/licenseGuard hook）已于 V5.6 F2/G1 存在并被 doe/scaleup 域使用；本节是把既有框架的覆盖面扩展到核心写操作 + 把 `entity` 字段从"注释性"升级为强制 guard，不是新建框架。

`IPC_POLICIES` 从少量高风险白名单扩展为核心域声明：

```ts
interface IpcPolicy {
  auth: 'login';
  roles?: Array<'admin' | 'operator'>;
  stepUp?: 'session' | 'single_use';
  capabilityOp?: string;
  entity?: { kind: EntityKind; idArg: number; action: EntityAction };
  license?: string;
  schema?: ZodSchema;
  audit?: string;
}
```

- 关键写操作没有 policy 时注册失败或测试失败。
- renderer 显隐只负责体验，不计入安全证明。
- 新增 handler 必须同时被 contract test 看见；preload 和 handler 参数顺序由共享定义或生成器约束。

### 2.3 原子工作流契约

页面不再自行拼装“保存→迁移→审计”多次调用。主进程提供原子命令：

```ts
interface WorkflowCommand<T> {
  entity_id: number;
  expected_state: string;
  expected_version: number;
  idempotency_key: string;
  payload: T;
}

interface WorkflowCommandResult<T> {
  entity_id: number;
  previous_state: string;
  current_state: string;
  version: number;
  replayed: boolean;
  data: T;
}
```

- 业务写入、状态变更、审计、候选生成在同一 SQLite transaction。
- 并发冲突返回 `STATE_CONFLICT`，页面刷新真实状态，不得忽略。
- 相同幂等键重复提交返回原结果，不重复产生反馈、推荐或训练作业。

### 2.4 决策证据契约

所有在线、离线和降级结果统一输出：

```ts
type VerificationState = 'complete' | 'degraded' | 'blocked';

interface DecisionEvidenceStatus {
  state: VerificationState;
  source_mode: 'online_local' | 'online_cloud' | 'hybrid' | 'offline_import';
  ml_status: 'passed' | 'failed' | 'skipped' | 'unavailable';
  rule_status: 'passed' | 'violated' | 'failed' | 'skipped';
  verifier_status: 'passed' | 'failed' | 'skipped';
  missing_evidence: string[];
  decision_allowed: boolean;
  reason_codes: string[];
}
```

- 安全红线规则失败或无法执行时为 `blocked`。
- 非安全性 ML 不可用可以是 `degraded`，但页面、报告和快照必须醒目标记。
- `complete` 只能由全部强制证据通过后产生，不能由默认值或 catch 分支产生。

### 2.5 真实模型版本契约

模型版本必须同时具备：

```ts
interface RegisteredModelVersion {
  version: string;
  process_code: string;
  artifact_path: string;
  artifact_sha256: string;
  dataset_sha256: string;
  training_job_id: number;
  metrics_json: string;
  model_card_json: string;
  status: 'candidate' | 'validated' | 'approved' | 'active' | 'retired' | 'failed';
}
```

硬规则：

- 没有制品文件及 SHA-256，不得创建 model version。
- 数据集验证和模型验证是两个不同阶段。
- 同一 `process_code` 只能有一个 active 版本；切换和回滚必须事务化并写审计。
- 训练失败保留日志和失败状态，不产生可激活版本。

---

## 3. 数据库迁移规划

当前最新迁移为 v32。开工前必须再次读取 `VERSIONED_MIGRATIONS`，以下仅为预案；现有字段可复用时不得重复建表。

### v33：训练作业语义与工作流并发

建议内容：

- `experiment_training_jobs` 墯补 `dataset_validation_status`、`training_status`、`failure_code`、`failure_detail`、`artifact_sha256`、`metrics_json`；清理“validated 即 model_version”的错误语义。
- 核心工作流实体增加 `row_version` 或等价并发版本字段。
- 既有 `exp-job-*` 记录迁移为 `legacy_validation_receipt`，不得自动视为可用模型。

### v34：模型注册与激活历史

如现有模型配置表无法表达不可变制品，新增或扩展：

- `model_versions`：版本、工艺、制品、数据集、指标、模型卡、状态。
- `model_activation_history`：原版本、新版本、操作者、原因、时间、回滚来源。
- 唯一约束保证每个工艺至多一个 active 版本；SQLite 可用受控事务或部分索引实现。

### v35：离线证据与数据修复状态

优先复用 `decision_run_manifests`、`decision_run_snapshots` 和审计表；不足时再增加：

- 离线导入批次：文件 Hash、来源、导入人、schema 版本、模型标识、可信状态。
- 数据库健康状态/修复报告：扫描时间、孤儿计数、受影响表、处置状态、报告 Hash。

### 迁移验收

- 新库 v1→最新、v32→最新、每一中间版本→最新均测试。
- 任一迁移失败整包回滚，不 stamp 新 user_version。
- legacy 错误 model_version 不删除历史，只降级标记并禁止激活。
- FK 孤儿库进入修复模式；健康库正常启动；未知更高版本继续 fail-closed。

---

## 4. 波次 S：权限、规则与本地保护

### S1 统一实体访问守卫

**实施**：

- 盘点所有接收 task/project/experiment 及下级 ID 的 handler，建立实体关系注册表。
- `IpcContext` 只提供统一 guard；删除各 IPC 内“只查存在”的重复 `requireTask()`。
- recommendation、snapshot、audit、measurement、training job 等都从自身 ID 反查根实体。

**验收**：本人读写成功；他人直接 task ID 和下级 ID 均拒绝；不存在和无权错误码不同；admin 行为与产品单机角色规则一致。

### S2 跨任务权限缺口收口

施工前先读 [S2-跨任务权限接入清单.md](S2-跨任务权限接入清单.md)。该清单已扫描 41 个 IPC 文件/584 个 handler，筛出 195 个 task/project/DOE/experiment 及下级实体相关 channel，并给出 S2-A～S2-F 串行批次；清单完成不等于 handler 整改完成。

优先顺序：`model.ts` → `rule.ts`/recommendation → `audit.ts` → `ml.ts` → report/context/attention。每个域完成后运行定向 IPC 攻击测试，最终由 T1 做全量矩阵。

特别检查：

- 模型调用和队列不能只依赖 capability token；token 证明二次确认，不证明目标任务所有权。
- recommendationId、auditId、snapshotId 不能由 renderer 同时传 taskId 来“证明”归属。
- 导出操作在打开保存对话框前完成访问检查。

### S3 全局安全配置写权限

**核实后实际施工面**（2026-07-14 勘误，详见 §1.1）：

- 🔴 **N1 首刀 ✅ 已完成（2026-07-14）**：`model:getConfig`/`setConfig` 返回/`saveProvider` 返回三出口统一 `maskProvider` 剥离 api_key（saveProvider 占位符路径此前会把库中旧密钥泄回渲染层）；T1 攻击矩阵落地时补 IPC 层端到端断言；
- 约束规则 `rule:createConstraintRule` / `rule:updateConstraintRule`（delete 已有 token，create/update 裸奔——创建、修改、启用与删除对规则引擎影响相同，不能只给 delete 加二次确认）；
- 专家经验 `rule:createExpertExperience` / `rule:updateExpertExperience`、案例复盘 `rule:updateCaseReview` / `rule:deleteCaseReview`；
- `routing:setConfig`（三模式路由决定数据是否出境，现仅 requireAuth）。

**已收口、勿重复施工**：脱敏规则 create/update、外发允许位、字段分级、策略模板及其激活（I3 波 requireAdmin）；表达式规则、全局设置、模型默认 Provider、提示词激活、物理极限、单位、行业包导入（V5.6 F2 `IPC_POLICIES` step-up / `ADMIN_ONLY_CAPABILITY_OPS`）。

**前置阅读（N5）**：`test/run-tests.js` 约 :8497 "非 I3 缺口"锁定段——部分 handler 被测试刻意锁定为 operator 可用，收权限与该测试冲突时先议语义。普通业务录入继续保持轻量，不滥用 step-up。

### S4 审计最小披露

- 全局日志、合规统计和全部外发调用列表仅 admin。
- operator 只能查询自己有权访问任务的相关记录。
- 外发详情中的原始/恢复内容按字段分级再次脱敏；导出报告继承同样范围。
- 权限拒绝日志只记 actor、operation、target type/id 和 reason，不写敏感内容。

### S5 本地静态保护

分两层落地：

1. **代码硬门**：safeStorage 不可用时不保存统一备份密码；自动备份明确停用并提示用户，禁止 `plain:` 新写入。历史 `plain:` 记录只允许一次迁移或要求重新输入。
2. **敏感载荷加密**：复用 AES-256-GCM envelope，主密钥由 safeStorage 保护；C 类字段、恢复映射、运行快照敏感片段、模型凭据统一版本化密文格式。

发布文档必须声明剩余非敏感 SQLite 数据依赖操作系统全盘加密和账户保护；若客户要求整库加密，单独评估 SQLCipher 构建、迁移和性能，不在没有验证时宣称已整库加密。

---

## 5. 波次 W：契约、状态与数据事务

### W1 DOE 因子配置断链

补齐：

```ts
doe: {
  configureFactors: (campaignId: number, factors: unknown[], token?: string) =>
    ipcRenderer.invoke('doe:configureFactors', campaignId, factors, token)
}
```

同时核对 handler 返回 `IpcResult` 与页面消费逻辑，真实执行一次创建战役→配置因子→重开详情→数据仍在。不得只用正则断言页面包含方法名。

### W2 三方 IPC 契约门

新增脚本扫描：

- `window.api.<namespace>.<method>` 调用；
- `contextBridge.exposeInMainWorld` 中的暴露；
- `ipcRenderer.invoke(channel)` 与 `ipcMain.handle(channel)`；
- 关键参数数量、名称映射和返回模式。

输出四类结果：缺 preload、缺 handler、无人消费的关键闭环入口、重复/多重暴露。`integrity:*` 等明确 backend-only 通道可进入有原因的 allowlist，allowlist 必须包含 owner 和到期复核日期。

### W3 反馈提交事务化

新增单一 IPC，例如 `workflow:submitExecutionFeedback`：

```text
校验 task access / 当前状态 / row_version
  → 校验反馈和实际值
  → INSERT execution_feedbacks
  → 更新 recommendation / bias state
  → 生成经验候选
  → task transition 到 feedback_completed
  → INSERT workflow_action_logs / audit_logs
  → COMMIT
```

任一步失败全部回滚。页面只调用一次并按结果刷新，不再 catch 后忽略 transition 异常。

### W4 离线结果可信接入

离线文件契约至少包含：

```json
{
  "schema_version": 2,
  "source": "offline_gateway",
  "model_name": "...",
  "model_version": "...",
  "process_code": "...",
  "input_manifest_sha256": "...",
  "generated_at": "...",
  "recommendations": []
}
```

> 核实注（2026-07-14）：现有 `receiveOfflineResult` 已有 `assertTaskAccess` + `awaiting_offline_result` 状态前置 + 基础 schema + 流转返回值校验（task.ts:183-259），本任务是**补规则复核与来源证据链**，不是重写。N2：现数值字段仅 `typeof === 'number'`，NaN/Infinity 可入库——步骤 1 的"有限数"校验须用 `Number.isFinite` 落实。

接入步骤：

1. 文件大小、JSON schema、有限数（`Number.isFinite`）、field_code、process_code 和 task 关联校验。
2. 计算原文件 Hash，保存导入批次和来源。
3. 对推荐执行本地规则、物理极限和 recommendation verifier。
4. 创建只读 Manifest/快照，记录无法证明的模型/输入证据。
5. 生成 `complete/degraded/blocked`；没有签名/可信模型注册时至少为 `degraded`，不可伪装在线完整结果。

### W5 幂等与并发

- 专家单条/批量决策、反馈、DOE 回录、实验测量复核、训练作业创建均携带 expected state/version。
- 批量操作返回逐项结果；有失败时不得用一个成功 Toast 掩盖部分失败。
- 状态迁移失败不允许先落不可逆业务数据；确需补偿时必须记录 compensation action。

### W6 FK 修复模式

启动流程：

```text
integrity_check
  → foreign_key_check
  → 0 个孤儿：正常业务模式
  → >0 个孤儿：只读修复模式 + 报告 + 备份/恢复入口
```

修复策略必须逐表声明：可重建、可置空、需人工映射、只能归档。禁止通用 `DELETE orphan`。修复完成后重跑 integrity/FK/业务唯一性检查，再切回正常模式。

---

## 6. 波次 M：真实学习链与模型治理

### M1 移除伪模型版本

- `validateTrainingJob()` 重命名或改为 `validateTrainingDataset()`，只输出数据集验证收据。
- 移除 `exp-job-*` 作为 model_version 的新写入。
- legacy 记录保留但标记 `legacy_validation_receipt`、`activatable=false`。
- UI 不再把数据集验证成功展示为“新模型已生成”。

### M2 接入真实训练

实现适配器：

```text
training_staging_items.dataset_snapshot_json
  → 校验 process_code / field_code / measurement review
  → 生成 ML 训练输入和临时数据集目录
  → mlBridgeService 真实训练入口
  → 收集 stdout/error/metrics/artifact
  → 校验 artifact 文件和 SHA-256
  → 写 training job 结果
```

训练过程不得阻塞 renderer；使用已有本地服务或主进程任务队列。临时数据和模型目录必须位于 userData/受控临时目录，测试使用隔离目录，不污染 `ml/models`。

### M3 模型注册、批准与回滚

状态机：

```text
candidate → validated → approved → active → retired
    └──────────────→ failed
```

- `validated`：指标门通过，但尚未人工批准。
- `approved`：当前专家明确批准，可等待激活。
- `active`：该工艺当前推理版本。
- 激活时固化原 active 版本并写 activation history；回滚也是一次新的激活动作。
- 预测结果必须记录实际加载的 artifact Hash，不只记录可变名称。

### M4 学习链 UI

在现有 DOE/实验工作台中提供分层 Drawer，不新增中心：

1. 测量列表和复核状态；
2. 校准候选及确认/拒绝理由；
3. staging 数据集摘要、字段、样本数、Hash；
4. 训练作业状态、日志摘要、指标和失败原因；
5. 模型卡、批准、激活和回滚入口。

任何动态测量值、备注和日志上屏都要 escape；数值显式 parse；角色和 capability 由主进程再次强制。

### M5 ML/规则降级证据

> 核实注（2026-07-14，N3）：现状比"降级不可见"更严重——external-model-call-service.ts:302-314 中 ML 预测与第一道规则校验 `checkMLOutput` 共用一个 catch，规则校验抛异常时 `firstRuleResult` 保持初始 `passed: true`，**规则引擎故障 = 静默按通过处理**；:319-328 全局元规则异常同样吞掉。整改时该 catch 必须拆分：ML 失败可 degraded，规则执行失败必须 fail-closed。

按严重性分层：

- 安全红线规则执行失败：`blocked`，不得进入正常专家决定。
- 通用建议规则失败：至少 `degraded`，显示缺失规则组。
- ML 不可用但允许纯规则/LLM 辅助：`degraded`，不得展示 ML 置信度或 SHAP。
- recommendation verifier 失败：对应建议 blocked 或整次 run degraded，按规则级别明确。

所有 catch 分支必须：记录结构化 reason code、审计、Manifest 和 UI 状态；禁止空 catch。

### M6 模型卡与验证

模型卡最小字段：

- 工艺、目标、特征、训练/验证时间范围、样本量；
- MAE/RMSE/R² 或分类指标及置信区间；
- OOD 覆盖、缺失值策略、适用温压/原料范围；
- 数据质量、已知限制、禁止用途；
- 数据集 Hash、制品 Hash、训练代码版本、批准人和日期。

线上功能回归 888/0/0 只证明接口行为，不等于模型有效性；Q2 必须有独立验证集或真实回放证据。

---

## 7. 波次 A：架构与工业化边界

### A1 IPC DTO 与错误统一

逐域迁移，不做一次性大爆炸：DOE/experiment → workflow/recommendation → model/ml → audit/report → 其他。每域提供 renderer adapter 保持页面兼容，最终移除对裸对象、`success`、`ok` 多种判断的猜测。

标准错误至少包括：

```text
UNAUTHORIZED
ENTITY_NOT_FOUND
ENTITY_ACCESS_DENIED
CAPABILITY_REQUIRED
CAPABILITY_EXPIRED
STATE_CONFLICT
SCHEMA_VALIDATION_FAILED
DEPENDENCY_UNAVAILABLE
EVIDENCE_INCOMPLETE
INTEGRITY_REPAIR_REQUIRED
```

### A2 巨石页面拆分

按依赖和风险排序：

```text
page-process-graph.js
  → process-graph-api/state/view/actions/runtime

page-ml-monitor.js
  → ml-monitor-api/state/view/charts/actions

page-task-data-editor.js
  → task-data-api/state/sections/validation/actions

page-audit-center.js
  → audit-api/state/tabs/export/actions
```

纯 view-builder 可在 Node 环境测试；X6 生命周期仍需真实 UI 冒烟。保持 Vanilla JS、现有路由和全局兼容入口。

### A3 闲置表治理

> 核实注（2026-07-14，N4）：`scripts/platform-table-usage.js` 已存在并可自动检出零消费表（实测输出"零消费表：substance_molar_mass"，报告落 docs/V5.3/metrics/）；`cp_cluster_labels` 仅出现在迁移与 `scripts/gen-data-dictionary.py`。A3 以该脚本为底座扩展，估算 2→1 人天；T5 文档真实性门可直接复用同一脚本。

对每张疑似 dormant 表形成一行事实：建表版本、种子、写入者、读取者、页面、报告、测试、公开宣称。三种处理：

- `active`：补齐真实消费者和端到端测试；
- `reserved`：明确未启用，不进入产品能力清单；
- `deprecated`：停止新写，制定兼容迁移，不直接删除历史。

### A4 工业数据质量契约

所有导入样本至少携带：source system/file、source record、event time、ingest time、timezone、quality code、unit、mapping version、batch/cycle link。重复导入通过来源键和 Hash 幂等；时区或单位不明的数据只能进入待映射/待确认区，不能直接成为模型训练样本。

只规划只读/文件适配器和扩展接口，不建设自动写回 DCS/SIS。

---

## 8. 波次 T：测试与生产就绪证据

### T1 权限攻击矩阵

| 角色/场景 | 本人根 ID | 他人根 ID | 他人下级 ID | 不存在 ID | 过期/换人 token |
|---|---|---|---|---|---|
| operator read | 允许 | 拒绝 | 拒绝 | NOT_FOUND | 拒绝 |
| operator write/execute | 按 policy | 拒绝 | 拒绝 | NOT_FOUND | 拒绝 |
| admin read | 按单机策略 | 明确允许或拒绝 | 与根 ID 一致 | NOT_FOUND | 拒绝 |
| admin high-risk write | step-up | step-up + entity | step-up + entity | NOT_FOUND | 拒绝 |

必须测试 renderer 隐藏按钮后直接 `ipcRenderer.invoke` 的攻击路径。

### T2 真实闭环 E2E

至少覆盖：

1. 创建任务→录入数据→ready→模型/规则→推荐→专家决定→反馈完成→经验候选。
2. DOE 战役→配置因子→生成轮次→实验→测量复核→候选→真实训练→模型注册→批准→激活→新预测记录新 artifact Hash。
3. 离线文件→导入批次→规则/verifier→degraded/blocked→专家界面明确状态。
4. 他人任务在模型、审计、推荐、报告、快照各入口均拒绝。

测试应通过 preload 或等价 Electron IPC 客户端，不得直接调用 Repository 后手工改状态。

### T3 故障注入

| 故障 | 预期 |
|---|---|
| ML 服务离线 | run degraded/blocked 取决于任务策略；不展示伪 SHAP/置信度 |
| 安全规则异常 | blocked，状态和证据写入，不保存正常可执行建议 |
| DB busy/事务中断 | 整个 workflow 回滚；相同幂等键可安全重试 |
| 并发状态修改 | `STATE_CONFLICT`；页面刷新，不提示成功 |
| 离线文件 Hash/Schema 篡改 | 导入拒绝并审计 |
| 模型 artifact 缺失/Hash 不符 | 不注册、不激活 |
| FK 孤儿 | 只读修复模式 |
| safeStorage 不可用 | 不保存密码；自动备份停用并明确告警 |
| archive/ML 恢复失败 | 整套恢复回滚，现有数据库仍可打开 |

### T4 生产就绪核查包

仓库可验证：源码、测试、迁移、SBOM/依赖、备份恢复脚本、操作手册、错误码、模型卡模板、辅助决策边界。

必须由用户/现场责任人确认：

- 真实工厂回放数据和指标；
- 误报/漏报可接受阈值；
- 工艺、HAZOP、信息安全签审；
- 安装环境磁盘加密、账户和备份介质管理；
- 恢复时间、恢复点和演练记录；
- 许可证、签名、分发和现场升级流程。

这些外部证据未确认时，Q2 只能标记等待，不得由 Codex 推断完成。

### T5 文档真实性门

- 从源码自动生成或校验页面、preload namespace、IPC handler、迁移版本、测试基线和产品版本事实。
- `list.md`、PLAN、架构书和发布清单引用的方法、表、字段不存在时门禁失败。
- “已完成”“全链”“生产级”“新模型版本”等强结论必须绑定相应端到端测试或现场证据；只有页面、表、静态字符串时不得通过。
- 疑似闲置或无法证明的能力统一标注“源码中未发现明确证据”，直到补齐真实消费者。

---

## 9. 门禁与执行纪律

### 9.1 每项定向门

- TypeScript/主进程：`npm run build` 或定向 `tsc`。
- Renderer：`node --check`、i18n、design lint、对应 view/contract test。
- Migration：新库、升级库、失败回滚和 artifact registry。
- Python：`py_compile` 加相关端点/引擎定向测试。
- 文档：`git diff --check`，状态和完成记录一致。

### 9.2 每波完整门

```powershell
npm run verify
```

不得因定向测试通过就跳过波次门。

### Q1 V5.7 全链终门

```powershell
npm run verify
npm run test:ui
```

另启动隔离目录 ML 服务执行在线矩阵和 T3 故障矩阵。临时服务、模型和数据库不得污染仓库或用户正式数据。

### Q2 生产发布 Go/No-Go

- 汇总 S/W/M/A/T 全部状态、门禁日志、模型卡、恢复演练和现场签审证据。
- 任一发布阻断项未完成则结论固定为 No-Go，不修改用户可见版本。
- 仓库内可验证项由执行者记录；真实工厂验证、签名分发和现场运维证据必须等待用户或责任人明确确认。
- Go 结论通过后另行创建发布清单和版本变更任务，不在 Q2 中顺手修改版本。

### 9.4 共享文件串行规则

- 迁移任务 M1/M3/W6 串行占用 `db-migrations.ts`。
- W1/W2/M4/A1 串行占用 `preload.ts`。
- S3 和其他 capability 任务串行占用 `ipc-capabilities.ts`。
- 每个任务的独立测试优先新建文件；确需修改 `test/run-tests.js` 时先确认当前工作区状态并保留其他任务改动。

---

## 10. 建议开工顺序

第一阶段按最小闭环依次执行：

1. **W1 + W2**：先修确定性 DOE 断链并建立契约门，范围小、反馈快。
2. **S1**：建立集中实体 guard；这是后续所有权限修复的公共底座。
3. **S2 + T1 首批**：先覆盖 model、recommendation、audit 三个已确认缺口。
4. **S3**：封闭全局安全规则和配置写权限。
5. **W3**：反馈和状态事务化，修复主闭环假成功。
6. **M1**：立即停止伪 model_version 新写，再进入 M2/M3 真实训练链。
7. **M5 + W4**：统一完整/降级/阻断证据并治理离线旁路。
8. **W6/S5**：数据完整性和本地静态保护。
9. 最后进入 A/T/Q 的架构收口与正式验收。

每次只领取一个可独立验收的小闭环；不得同时启动多个迁移或共享 preload/test-tail 修改。

---

## 11. 完成记录

- 2026-07-15 · S2/S3/S4/S5 · Codex 协调验收 · 跨实体权限、全局安全写、审计最小披露与本地密钥退化均已收口；S5 整库静态保护仍依赖 OS/全盘加密 · `test:v57-s2f-access`、`test:v57-s3-admin`、`test:v57-s4-audit-disclosure`、`test:v57-s5-local-protection`、完整 verify 通过。
- 2026-07-15 · W3/W4/W5/W6 · Codex 协调验收 · 反馈事务、离线可信网关、CAS/幂等与孤儿修复态完成 · `test:v57-w3-feedback-workflow`、`test:v57-w4-offline-gateway`、`test:v57-w5-workflow-concurrency`、`test:v57-w6-integrity-repair`、完整 verify 通过。
- 2026-07-15 · M1/M2/M3/M4/M5/M6 · Codex 协调验收 · 数据集收据、真实训练、证据化注册、学习 UI、决策证据与模型卡完成；无独立/现场证据时 releaseGate blocked · `test:v57-m1-training-receipt`、`test:v57-m2-training-adapter`、`test:v57-m3-model-registry`、`test:v57-m4-learning-ui`、`test:v57-m5-decision-evidence`、`test:v57-m6-model-card`、完整 verify 通过。
- 2026-07-15 · A1/A2/A3/A4 · Codex 协调验收 · 关键 DTO/actor 契约、审计合规切片、dormant 治理、工业数据质量契约完成 · `test:v57-a1-ipc-dto-contract`、`test:v57-a2-audit-slice`、平台表审计、`test:v57-a4-industrial-data-contract`、build/i18n 通过。
- 2026-07-15 · T1/T2/T3/T4/T5 · Codex 协调验收 · 权限矩阵、核心 E2E、故障矩阵、No-Go 证据包与文档门完成；外部事实明确为“源码中未发现明确证据” · `test:v57-t1-permission-matrix`、`test:v57-t2-core-e2e`、`test:v57-t3-fault-injection`、`test:docs-truth`、`test:ui` 通过。
- 2026-07-15 · Q1 · Codex · 历史阶段记录：仓库离线/UI 验收通过；当时隔离 ML 在线矩阵尚未执行，故 Q1 保持 🔄。该状态已由下方 2026-07-15 隔离在线矩阵执行记录替代。
- 2026-07-15 · Q1 · Codex · 隔离 ML 在线矩阵使用随机端口 53410 和临时模型目录，完成真实 `set_schema → train → predict`（60 样本、6 特征、4 目标、13/0），并复核清理临时模型与 Electron userData；不连接、不停止、不清理常驻 17765 服务 · `npm run build`、`node test/v57-q1-isolated-ml-e2e.js`、`npm run verify`、`npm run test:ui` 通过。
- 2026-07-15 · Q2 · 用户已核实 / Codex 归档 · 用户确认真实工厂回放、独立模型验证、误报/漏报核对、恢复演练、现场安全与辅助决策边界签审、部署保护和发布运维核查均已完成；源码中未发现明确证据，外部受控材料由用户持有，本仓库不替代该签审且不自动提升显示版本 · 外部验证由用户确认；仓库验证为 `npm run verify`、`npm run test:ui` 与 Q1 隔离在线矩阵通过。

> 格式：`- YYYY-MM-DD · ID · 主责 · 改动摘要 · 测试增量/最终基线 · 验证证据`

- 2026-07-14 · INIT · Codex · 创建 V5.7 详细整改方案；定义实体访问、IPC 默认拒绝、事务工作流、决策证据和真实模型版本五条公共契约，规划 v33–v35 迁移、权限攻击矩阵、真实闭环 E2E、故障注入及生产 Go/No-Go 边界 · 仅新增规划文档，未修改业务代码或产品版本。
- 2026-07-14 · N1 · Claude Fable 5 · 修复 model.ts 三出口 api_key 明文回传（getConfig 无门整包回传 / setConfig 返回 / saveProvider 占位符回填后原样返回）：maskProvider 上移统一剥离，回 `api_key_configured` 布尔；渲染层零消费该字段，无 UI 影响 · tsc 零错误 + 回归 866/0/17 + i18n:check + design:lint 全过 · S3 其余缺口不变。
- 2026-07-14 · VERIFY · Claude Fable 5 · 逐条对照源码复核 §1 全部证据并新增 §1.1 勘误：S3 施工面收窄（I3/V5.6 F2 已收口面剔除，实缺=约束规则/专家经验/案例复盘/routing:setConfig）、W4 程度修正（现有四重校验非"裸保存"）、M5 严重度上调（规则异常=静默通过，fail-closed 红线）、§2.2 标注 IPC_POLICIES/executePolicy 框架已存在；新增 🔴N1 `model:getConfig` API Key 明文回传（并入 S3 首刀）、N2 离线数值 Number.isFinite 缺口（并入 W4）、N4 platform-table-usage 脚本复用（A3 估算 2→1）、N5 "非 I3 缺口"测试锁定段前置阅读纪律 · 仅更新规划文档，未修改业务代码。
- 2026-07-14 · S1 · Agent-SGuard / Codex 复核 · 新增 `entity-access-guard.ts` 与 `IpcContext.assertEntityAccess()`，用数据库真实关系解析 11 类实体；任务 owner、实验 owner/assignment、scaleup/DOE global_authenticated 语义分离，不把 owner null 误判成 admin-only；稳定输出 `ENTITY_NOT_FOUND/ENTITY_ACCESS_DENIED` 并记录最小拒绝审计 · S1 独立 Electron/SQLite 正反测试、build、完整 verify 868/0/17 通过。
- 2026-07-14 · W1/W2 · Agent-WContract / Codex 复核 · 补齐 DOE 因子配置 preload 断链和 G2 graph.list 兼容只读别名；新增 TypeScript AST 四层 IPC 契约门，缺 preload/handler、重复、参数转发、关键 IpcResult 消费及带期限例外均可阻断，exposed-but-unused 保持报告模式；新增历史缺口/例外缺失/例外过期负例和隔离数据库因子持久化测试 · `npm run test:ipc-contract`、完整 verify 868/0/17 通过。
- 2026-07-14 · S2-PREP · Agent-SurfaceAudit · 新增 195-channel 权限接入施工图，列出根实体、下级 ID 同根校验、现有保护、目标 guard、operator/admin 语义和 T1 正反断言；识别 recommendation/model/audit/template import/outbound/experiment/ML/attention/report 十类最高风险面 · 只读盘点，不代表 S2 业务接入完成。
- 2026-07-14 · S2-A · Agent-S2A-Model/Rule/Audit / Codex 复核 · model/CDP、rule/recommendation/loop、audit/desensitization 首批高风险 handler 接入集中实体 guard；锁定 sender→entity→capability/限流→副作用次序，feedback 以数据库反查 root_id 阻断 operator/admin 跨任务拼接，权限错误不再被重识别风险降级 catch 吞没；全局审计查询明确留给 S4 · `test:v57-s2a-access` 三组真实 handler/隔离 SQLite 攻击回归通过并进入 verify；S2 仍为进行中，后续按 195-channel 清单继续分批。
- 2026-07-14 · S2-B · Agent-S2B-ML/Prompt/Phase8 / Codex 复核 · ML、Prompt/Context 与 Phase8 出站链接入实体 guard；outbound approval 以 UUID 反查 task owner，非法 sender 先于实体解析；localReport/DPO 授权只认数据库 task_id，不信 renderer context；CBR 对 operator 先 owner 过滤再 Top-N，杜绝跨用户任务元数据泄露且不丢本人候选 · `test:v57-s2b-access` 三组攻击回归与 S1 回归通过并进入 verify；corpus/dpo 全局集合留 S4，S2 继续进行。
- 2026-07-14 · S2-C · Agent-S2C-System/Manifest/Dashboard / Codex 复核 · 模板导入先验证 task 与四类子行同根，再以单事务和 `WHERE id=? AND task_id=?` 双保险更新；报告 entity/manifest/supersedes 从数据库反查同根，无法证明根的 HAZOP/MOC 阻断；Manifest 多态孤儿/关系矛盾 fail closed；attention/econ 聚合按 owner 过滤且 ack key 严格限定 recommendation · `test:v57-s2c-access` 三组攻击回归进入 verify；S2 继续进行。
- 2026-07-14 · S2-D1 · Agent-S2D1-Econ/Golden/Ingest / Codex 复核 · 经济推演、黄金批次/图谱衡算、实验室写回、LLM/SOP/MOC 接入 owner/root 校验；manifest 重放走多态 resolver，task+graph node 必须同 process，黄金共享列表以一次 owner 集合过滤避免 N+1 与虚假拒绝审计；拒绝路径均早于 token、文件、模型、计算和写库 · `test:v57-s2d1-access` 三组攻击回归进入 verify；事件/追溯/训练作为 S2-D2 串行继续。
- 2026-07-14 · S2-D2 · Agent-S2D2-Event/Training / Codex 复核 · 新增 process_event/training_session 根解析；事件与谱系无 task 时仅共享装置级 NULL 数据，task 数据按 owner；训练 start 从 case_reviews 反查 linked_task 并与显式 taskId 核对，action/finish 从 session scenario 反查任务，operator 会话列表 SQL owner 过滤 · `test:v57-s2d2-access` 两组攻击回归进入 verify；S2 继续进行。
- 2026-07-14 · S2-E · Agent-S2E-Scaleup/DOE / Codex 复核 · 保留 project/campaign 的 global_authenticated 设计，同时对放大流程中显式/自动 basis/current/candidate/source task 做 owner 过滤与同根校验，source measurement 反查实验根；DOE 子运行和 campaign 写入均先做实体存在/关系校验再进入 token/service · `test:v57-s2e-access` 进入 verify；S2 继续进行。
- 2026-07-14 · GATE-S2A-E · Codex · S2-A～E 攻击回归全部纳入 `npm run verify`；既有 C3/SMT4 静态门从脆弱的 `_ctx` 变量名和“必须显式调用 token helper”升级为验证 `ctx.requireAuth()` 与 `executePolicy` 内 licenseGuard 先于 capability verify 的真实契约 · 完整 verify 通过，主回归 868/0/17；S2-F/S4 仍是后续阻断项。
- 2026-07-15 · W7 · Codex · 外发网关统一输出带 CDP 内容指纹的 V2 回包，并以任务的允许回写字段白名单约束模型；主程序接收 `.cdpr`。网关拒绝 HTTP、未受保护的 API Key 落盘和超过 2 MiB 的响应，且每个并行模型使用自己的超时取消器；CDP 明示为完整性校验、非加密的最小化包 · 主程序 build、网关 tsc、`test/v57-w7-offline-gateway-contract.js`、i18n 与 diff 检查通过。
