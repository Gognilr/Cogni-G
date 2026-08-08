# V6.3 · 全项目安全与产品闭环整改任务清单（唯一状态源）

> 文档状态：**已归档**（2026-08-07 随 V6.4 A0 切线归档；此前为 2026-08-03 起的已激活状态，A0 门 TC63-GATE 已通过）。
>
> **当前唯一任务状态源已切换到 [`../V6.4/list.md`](../V6.4/list.md)**（见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的 `active-status` 机器标记）。本文件仅作历史实现与外部待证边界来源，**不再领项**；其中 `F1` 仍为 `⏸`，§10 表下「收口后仍然成立的边界」六条继续有效，不得被 V6.4 的任何 exit 0 外推为已闭合。
>
> 以下为归档前原文（记录当时语义，不做追溯改写）：本文件曾是 V6.3 唯一任务状态源。V6.2 的 46 项仓库测试闭环已完成并归档；[`../V6.2/list.md`](../V6.2/list.md) 仅作历史实现与外部待证边界来源，不再领项。
>
> 审核事实来源：[`工智策全项目审核报告-源码复核版-2026-08-02.md`](工智策全项目审核报告-源码复核版-2026-08-02.md)；独立复核与增补事实见 [`审核复核-Claude-2026-08-02.md`](审核复核-Claude-2026-08-02.md)（该复核证实原报告 11 条完全属实、2 条细节需修正，并新增 S4～S6 三条存量功能断链）。
>
> 本清单不预占迁移号、不虚构测试数量、不自动提交或推送。实施时继续遵守 [`../AI_ENGINEERING_CONTRACT.md`](../AI_ENGINEERING_CONTRACT.md)。
>
> 动态版本、迁移 head、门禁计数和耗时的当前值只维护在 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md)；本清单下方历史完成记录中的数值是不可变证据摘录，不是当前基线，也不得被复制为新的状态事实。

---

## 1. 为什么需要 V6.3

V6.2 已完成仓库测试闭环，但全项目审核确认：

1. `setting:*` 可读取/写入敏感控制面，形成直接权限和密钥边界缺口。
2. 备份恢复允许非 admin，且未验证 ML 工件会进入 `joblib.load`。
3. O2 候选准入未落实 `DECISION_CANDIDATE CREATE` 治理。
4. O1/O2 没有 renderer 消费者，O3/O4/O5/C6 没有唯一运行编排链。
5. 更新包、IPC 生命周期、canonical hash、CI、文档真值、SBOM 和可维护性仍需系统收口。
6. 独立复核另确认三条**存量承诺功能在产品中不可用**：`user_access_scopes` 无写入路径使非 admin 被锁在生产批次闭环外；`model_validation_runs` 无写入路径使模型晋级门恒不可通过；外发人工审批闸自动预批准且 `require_outbound_approval` 从未被读取。

因此 V6.3 的主题不是再增加孤立算法，而是：**先封住全局安全控制面、修复已承诺但实际不可用的存量功能，再把 V6.2 制品接成可授权、可恢复、可审计、用户可达的产品闭环。**

---

## 2. 四轴状态规则

V6.3 激活后，每项任务必须同时区分以下状态，不再用一个 `✅` 代表全部完成：

| 状态轴 | 含义 | 可用证据 | 不可替代它的证据 |
|---|---|---|---|
| 仓库实现/测试 | 源码、迁移、测试、文档门通过 | exit 0、源码 diff、测试收据 | 方案文字、service 存在、测试夹具字段名 |
| 运行时可达 | Electron 主进程真实编排且页面可完成旅程 | IPC E2E、renderer 实点、崩溃恢复 | preload 暴露、直接 require service |
| 现场验收 | 真实生产环境、真实批次、FAT/SAT 和独立签字 | 现场证据、负责人签字、回退记录 | SYNTHETIC/DEMO/TEST_SEED |
| 发布批准 | 签名产物、SBOM/provenance、完整发布门和批准 | release evidence、Authenticode、批准记录 | 本地 build、未签名包、仓库 test closure |

全局审计快照：

| 轴 | 2026-08-06 状态 |
|---|---|
| 仓库实现/测试 | V6.3 S1、S2、S3、S4、S5、S6、B1、H1、C1、D1、R1、R2、Q1、U1、M1 已取得各自仓库完成门；F1 按下表保持待证 |
| 运行时可达 | R1 主进程 IPC 与反例门、R2 授权任务/批次选择及真实窗口启动/刷新/取消/重试点击旅程已取得证据；preload 分类已收口为 `current=0/ledger=136/active=0/retired=136`，但逐场景独立重算执行器与真实杀进程恢复仍未闭环，No-Go |
| 现场验收 | `NO_FIELD_CONCLUSION` |
| 发布批准 | F1 等发布前置与仓外证据未闭合，No-Go；U1/M1 仅完成仓库门，不构成签名发布批准 |

激活后的任务状态标记沿用：`⬜` 未开始、`🔄` 实施中、`✅` 该任务声明的仓库门通过、`⏸` 仓外依赖待证、`🚫` 明确禁止。`✅` 不自动改变其他三个状态轴。

---

## 3. 任务总表

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 |
|---|---|---:|---|---|---|
| A0 | ✅ | P0 | V6.3 激活门与四轴状态源 | 项目负责人明确切线 | TC63-GATE |
| S1 | ✅ | P0 | 设置控制面分区、秘密迁移与密钥轮换 | A0 | TC63-SETTINGS |
| S2 | ✅ | P0 | 备份恢复授权、签名信任链与安全 ML 工件 | A0 | TC63-BACKUP-TRUST |
| S3 | ✅ | P0 | 候选准入治理、权限与审计原子性 | A0 | TC63-CANDIDATE-GOV |
| S4 | ✅ | P0 | 资源作用域授权面：`user_access_scopes` 可授予、可回收、可审计 | A0 | TC63-SCOPE-GRANT |
| S5 | ✅ | P0 | 模型验证记录写入路径与晋级门可通过性 | A0 | TC63-VALIDATION-RUN |
| S6 | ✅ | P0 | 外发人工审批闸生效、配置项接线与审批审计原子性 | A0 | TC63-OUTBOUND-GATE |
| R1 | ✅ | P0 | 唯一 DecisionPipelineOrchestrator | S3 | TC63-PIPELINE |
| R2 | ✅ | P0 | 决策旅程 UI、IPC 可达性与 preload 收缩 | R1、S1 | TC63-REACHABILITY |
| U1 | ✅ | P1 | 离线更新签名协议或正式退役 | A0、S1 | TC63-UPDATE |
| H1 | ✅ | P1 | 结构化语义哈希收敛与版本化兼容 | A0 | TC63-HASH |
| C1 | ✅ | P1 | 分层 CI 与去重发布证据链 | A0 | TC63-CI |
| D1 | ✅ | P1 | 文档真值、退役事实与四轴状态门 | A0 | TC63-DOCS-TRUTH |
| Q1 | ✅ | P1 | 安全反例、关键覆盖率和 Windows reparse 门 | S1～S6 | TC63-SEC-TEST |
| B1 | ✅ | P1 | root/gateway/ML SBOM、许可证与 provenance | A0 | TC63-SBOM |
| M1 | ✅ | P2 | critical 热点增量拆分与不恶化门 | R1、R2 | TC63-MAINT |
| F1 | ⏸ | P0/EXT | 真实现场、签名发布与最终 Go/No-Go | 全部必需仓库门 | TC63-RELEASE + FAT/SAT |

说明：

- V6.3 已激活；`⬜` 只表示依赖已经满足、当前可领，不表示已经开工。
- U1 已裁定正式退役；完成门证明入口、文案、preload/handler 和历史误导均已清除，只保留经批准的人工签名安装流程，不建设自动安装器。
- F1 的现场部分必须保持 `⏸`，直到仓外证据真实到位；不得用测试种子改成 `✅`。
- S4、S5、S6 与 S1～S3 同为 P0，但性质不同：S1～S3 是**收紧过宽的权限面**，S4～S6 是**修复已承诺却在产品中不可用的存量功能**。它们的测试之所以长期为绿，是因为夹具直接写库或直接调 service，绕过了产品中并不存在的写入路径；因此这三项的完成门一律要求"**先证明缺陷（红），再证明修复（绿）**"，且负向用例必须从真实 IPC 发起。
- S4、S5、S6 之间无共享文件冲突，可并行；但三者都触及 `test/` 入口与关键覆盖率清单，集成由协调者串行完成。

---

## 4. 任务规格

### A0 · V6.3 激活门与四轴状态源

范围：

1. 项目负责人明确从 V6.2 切换到 V6.3。
2. 重新读取当时源码、迁移 head、Node/npm/Electron/Python、完整门禁和工作区状态。
3. 更新 `AGENTS.md`、`CLAUDE.md`、`docs/CURRENT_BASELINE.md` 的当前战线与唯一状态源。
4. 把本表 `规划` 转为真实 `⬜/⏸/🚫`；不因为本次审计自动占位。
5. 固定四轴状态，补 docs-truth。

完成门 TC63-GATE：入口文档、动态基线、本清单和当前源码一致；`npm run test:docs-truth`、`npm run test:doc-links`、`git diff --check` exit 0。

### S1 · 设置控制面分区、秘密迁移与密钥轮换

必须实现：

- 移除 renderer 通用 `setting:getAll`；普通偏好采用严格 allowlist、类型 schema 和合理长度/枚举。
- `collab_machine_signing_key_v1`、`desens_hmac_key`、备份密码材料、超级密码哈希和模型密钥不得通过 preload 返回。
- 受控系统参数走具名 IPC，落实 role/governance/capability、服务端 actor 和审计原子性。
- Ed25519 私钥与 HMAC 密钥迁入受保护存储；定义 key version、轮换、旧签名/旧伪名验证和失败回退。
- 通用单键写不得绕过 DP 预算、配置变更集或 admin handler。

反例门：operator 读取秘密、未知键写入、单键等价批量绕过、超范围 DP 预算、伪 actor、审计写失败、迁移中断、旧 key 验证。

TC63-SETTINGS 完成条件：renderer 无法获得秘密材料；所有公开偏好均在 allowlist；危险键只经具名策略写入；迁移/轮换可回放且审计失败时无状态残留。

### S2 · 备份恢复授权、签名信任链与安全 ML 工件

必须实现：

- 全量备份、备份密码变更、恢复全部 admin-only + single-use step-up。
- actor 只从主进程会话派生；所有三件套绑定同一 backup ID、format version、publisher 和 manifest hash。
- 主库、归档库及每个 ML 文件有完整 SHA-256 和签名；验证产品版本、迁移兼容区间、文件类型和数量/体积。
- 恢复先进入 quarantine；签名、SQLite、schema、ML dry-run、审计均通过后才切换。
- 禁止从恢复包直接装载任意 pickle/joblib；迁移到安全格式或低权限隔离+类型 allowlist。
- 切换、回滚、清理和重启恢复均为幂等状态机。

反例门：operator 申请 restore token、伪三件套、改一字节、重复路径、未知扩展、恶意 pickle、跨版本降级、审计故障、切换中崩溃、回滚失败。

TC63-BACKUP-TRUST 完成条件：未受信文件在任何数据库 swap 或模型反序列化前被拒绝；失败后原三资产可继续运行；正式日志不接受 renderer operatorName。

### S3 · 候选准入治理、权限与审计原子性

必须实现：

- `ml:admitCandidates` 执行 `DECISION_CANDIDATE CREATE` 治理和 manifest/task execute 权限。
- governance scope 从 manifest、task、production snapshot 派生；renderer 只传候选输入。
- admission 与审计同事务；写失败/审计失败均不占 candidate ID。
- 明确 admin、ANALYST、PROCESS_ENGINEER、普通 operator 的策略矩阵。
- 真实 IPC 测试替代只直调 service 的权限证明。

反例门：只有 read、无 duty、跨 process/site、伪 actor、candidate ID 抢占、重复请求、审计故障、会话切换。

TC63-CANDIDATE-GOV 完成条件：读取权限不能创建候选；所有允许/拒绝都有服务端 actor、scope 和原子审计证据。

### S4 · 资源作用域授权面：`user_access_scopes` 可授予、可回收、可审计

现状事实（[复核 §4.1](审核复核-Claude-2026-08-02.md)）：`src/main/entity-access-guard.ts` 的 `userHasProductionScope()` 为 fail-closed，而 `INSERT INTO user_access_scopes` 在 `src/` 与 `scripts/` 中为 0 处，迁移无种子，仅测试直插。结果是每一个非 admin 用户在生产批次的创建、列表、责任人指派和血缘确认上恒被拒绝，且产品内无任何授权入口。

必须实现：

- 具名 admin IPC 完成 scope 的授予、回收与查询；不得复用通用 `setting:*` 或任何单键写路径。
- 授权对象、厂区/装置/工艺范围一律用下拉与字典带出，不要求业务用户手打编码；不暴露裸 JSON 输入框。
- 授予/回收与审计同事务；审计写失败不得留下授权记录。
- 明确 admin 与非 admin 的策略矩阵，以及"admin 全域直通"这一既有短路是否保留、是否需要显式记账。
- 决定并写明历史库的迁移策略：既有非 admin 用户是补默认 scope 还是保持无权，二者都必须可回放且有反向脚本。
- 在用户管理界面暴露该能力，使"新建用户 → 授予范围 → 该用户可进入批次闭环"成为可完成的旅程。

反例门：无 scope 的非 admin 创建/列出批次、越范围写入、伪 actor、授权后回收即时生效、审计故障、迁移中断、admin 直通路径的记账缺失。

TC63-SCOPE-GRANT 完成条件：先以真实 IPC 复现"非 admin 恒被拒绝且无授权入口"（红），再证明授权后该用户可完成批次旅程、回收后立即失效，且全部允许/拒绝均有服务端 actor 与原子审计。

### S5 · 模型验证记录写入路径与晋级门可通过性

现状事实（[复核 §4.2](审核复核-Claude-2026-08-02.md)）：`model_validation_runs` 有四个读方（champion/challenger 晋级门、图谱就绪度、ML 就绪度、模型资格），但 `src/` 与 `scripts/` 中零写入；`modelRegistry:recordIndustrialValidation` 写的是 `ml_model_cards.industrial_validation_json`，不是该表。晋级门 `factGate` 在无记录时 fail-closed，因此在真实部署中恒不可通过；测试为绿仅因夹具直插。

必须实现：

- 先裁定架构方向：**建立正式写入路径**，或**改判该表为 legacy 并把四个读方迁到真实事实源**。两者择一，不允许同时保留两套语义。
- 若建立写入路径：具名 IPC + 职责分离（执行验证者不得是训练者，沿用既有 `VALIDATION_ACTOR_NOT_INDEPENDENT` 语义）、数据集快照绑定、metrics 结构校验、追加式不可变、与审计同事务。
- 若判为 legacy：四个读方必须改读明确的当前事实源，并在文档中登记退役事实，禁止留下"读一张永远为空的表"的静默降级。
- 与 H6 Champion/Challenger、K2 模型资格的既有完成门重新对齐；这两项的历史 `✅` 需在四轴状态中标明其"运行时可达"轴未闭合。
- 用户可见入口：验证记录的登记与查看必须有页面旅程，否则按 R2 的 preload 分类规则处置。

反例门：训练者自验、缺数据集快照、metrics 结构非法、重复登记、审计故障、跨工艺引用、晋级门在无记录时被误判为通过。

TC63-VALIDATION-RUN 完成条件：先证明"当前部署下晋级门恒不可通过"（红），再证明合规验证记录可写入且晋级门可通过、非法记录被拒；四个读方与最终事实源一致，无残留空表读取。

### S6 · 外发人工审批闸生效、配置项接线与审批审计原子性

现状事实（[复核 §4.3](审核复核-Claude-2026-08-02.md)）：`src/services/external-model-call-service.ts` 在每次云端调用中自建审批、立即自批准、立即消费，理由硬编码为 `Stage1 automatic pre-approval`、`escalation_reason` 硬编码为 `manual_override`；`require_outbound_approval` 从未被读取用于判断，用户打开该开关没有任何效果；整段包在 `catch {}` 内，审批记录写失败时数据照常外发；`outbound.getPending/approve/reject/listAudits` 四个 IPC 的 renderer 消费为 0。

必须实现：

- `require_outbound_approval` 真正接线：为真时，云端调用必须在取得**人工**批准前阻塞或拒绝，不得自批准。
- 自动预批准路径若仍需保留，必须以显式、可审计、可关闭的策略表达，且 `escalation_reason` 如实反映真实来源，不得硬编码 `manual_override`。
- 审批记录写入失败必须阻断外发（fail-closed），移除吞异常的 `catch {}`；审批与外发落账原子。
- 审批人不得是发起人；审批 actor 只从主进程会话派生，拒绝 renderer 自报。
- 建设待批队列与审批界面，使"发起 → 待批 → 批准/拒绝 → 外发或终止"成为用户可完成的旅程；四个 outbound IPC 要么接入该旅程，要么按 R2 规则移出 preload。
- 与 C5 外发信封、DP 预算和脱敏链的既有边界保持一致，不新建平行的外发真相。

反例门：开关为真时仍自动放行、发起人自批、审批写失败仍外发、伪 actor、过期审批被复用、重复消费同一 approval、拒绝后仍发出、审计故障。

TC63-OUTBOUND-GATE 完成条件：先证明"开关为真时仍然外发"（红），再证明开关生效、人工审批可完成、审批失败与写入失败均 fail-closed，且全链有原子审计与用户可达界面。

### R1 · 唯一 DecisionPipelineOrchestrator

必须实现：

- 建立 O1 约束→O2 准入→O3 稳健筛选→O4 压力测试→O5 安全盾→C6 决策收据的唯一主进程编排。
- 输入只接受资源 ID、用户意图和合法候选载荷；版本、证据、actor、权限、安全结论均在主进程重算。
- 使用显式 pipeline state、idempotency key、step receipt、失败码、cancel/retry/supersede。
- ML/外部计算不包在长 SQLite 事务内；每步落账与审计原子。
- 禁止任何状态直接写 DCS/MES/PLC；O5 仍只决定显示/复核等级。

反例门：无可行候选、OOD/区间过宽、压力场景放弃、规则/机理冲突、审计失败、中途崩溃、重复提交、旧版本重放、renderer 伪造 gate。

TC63-PIPELINE 完成条件：通过真实 Electron IPC E2E 生成可重放 C6 收据；每一步来源、hash、拒绝原因和恢复行为一致。

### R2 · 决策旅程 UI、IPC 可达性与 preload 收缩

必须实现：

- 在现有中心内接入 R1，不新建平行决策中心。
- 用户可选择授权任务/批次、查看候选漏斗、压力结论、安全盾、拒绝原因、动作包和收据。
- 按当前 IPC contract 动态集合逐项分类 preload-only API（本轮为 136 项）：`product_ui`、`backend_only`、`tooling`、`deprecated`。
- backend-only 移出 preload；product UI 项登记 owner/review date/页面旅程；到期无消费者硬失败。
- 扩展 critical renderer contract，覆盖 V6.2/V6.3 决策关键路径。

TC63-REACHABILITY 完成条件：核心旅程 UI 实点通过；O1/O2/O3/O4/O5/C6 不再依赖测试直调证明可达；无未分类/过期 preload 暴露。

### U1 · 离线更新签名协议或正式退役

先做 Go/No-Go 决策：

- **建设**：admin + capability、签名 manifest、公钥/发布者、完整 hash、版本单调、通道/架构、安装器 Authenticode、temp TTL、审计和失败清理。
- **退役**：删除/封闭 update apply/rollback preload 与 handler，清理“有效升级包”文案，只保留经批准的人工签名安装流程。

反例门：无签名、错发布者、篡改、文件名伪版本、降级、跨架构、Zip Slip/Bomb、operator 调用、残留暂存。

TC63-UPDATE 完成条件：建设路径必须证明产品不能把任意 Zip 称为有效升级，且只有可信签名和允许版本路径可进入安装阶段；退役路径必须证明 update apply/rollback 的 handler、preload、UI 控制器和运行时更新日志读写均已移除或封闭，只保留经批准的人工签名安装流程。本轮采用退役路径。

### H1 · 结构化语义哈希收敛与版本化兼容

必须实现：

- 对当前 81 处 SHA 调用分类：byte/file、password/key、audit chain、protocol compatibility、semantic identity/receipt。
- 只迁移 semantic identity/receipt；统一 canonical JSON、hash version 和 domain separator。
- 历史 hash 采用 dual verify/backfill/supersede，禁止无版本覆盖。
- 新增静态门阻止新增结构化 `JSON.stringify` 直哈希。
- 对对象键序、数组语义、数值/时间/Unicode 归一化写明确反例。

TC63-HASH 完成条件：所有新语义身份只有一个 canonical entrypoint；历史收据仍可验证；文件/审计/协议 hash 不被误迁。

### C1 · 分层 CI 与去重发布证据链

必须实现：

- PR/push 快门：build、docs truth、IPC/security 静态门和关键单测。
- schedule/nightly：完整 verify、coverage、performance、UI、ML、CdpGateway。
- release：在同一已验证 commit 上执行发布特有门、签名、SBOM/provenance 和打包。
- 消除 workflow 先 verify、`verify:release` 再 verify 的重复。
- 保存 exit code、耗时、结构化 JSON、失败日志和 artifact hash。

TC63-CI 完成条件：三层触发和职责清晰；release 不重复完整门；所有 action 固定 SHA；未通过门不能生成正式 artifact。

### D1 · 文档真值、退役事实与四轴状态门

必须实现：

- 修正 V6.2 方案顶部已激活与结尾未激活的矛盾。
- 把 `graph_snapshots` 标记为 legacy/dead compatibility，不再作为 GRAPH_REVISION 当前事实源。
- V6.3 `list.md` 使用四轴状态；测试闭环不得自动改变现场/发布轴。
- docs-truth 检查激活状态自相矛盾、退役表复用、迁移 head 写死和 field closure 冒充。
- 动态版本/迁移/门禁计数仍只维护在 `CURRENT_BASELINE.md`。

TC63-DOCS-TRUTH 完成条件：入口、baseline、V6.2 归档说明、V6.3 状态和当前源码同义；链接与机器检查 exit 0。

### Q1 · 安全反例、关键覆盖率和 Windows reparse 门

必须实现：

- 把 S1～S6/U1 的主进程模块纳入关键函数覆盖率，至少包含 `entity-access-guard.ts`、`champion-challenger-service.ts` 与 `external-model-call-service.ts` 的外发段。
- 解决完整 verify 中 `ml_server` 离线导致的 19 处端到端跳过：nightly 全门必须真实拉起 ML 服务，跳过只能以明确 gate 状态表达，不得继续用普通 warning。
- 所有权限缺陷至少有 IPC 级负向用例和审计故障注入。
- 把 `test/run-tests.js` 按领域拆分，保持现有总门和 exit 语义。
- 在允许创建 symlink/junction 的 Windows runner 强制执行 reparse 动态夹具；不能执行时 release gate 明确 No-Go 或使用等价受控 fixture。
- 扩展性能门到 renderer 长时序、主线程冻结、ML 并发/取消和恢复。

TC63-SEC-TEST 完成条件：P0 反例先红后绿；安全动态夹具不再静默 warning；覆盖率报告明确范围且关键边界全部登记。

### B1 · root/gateway/ML SBOM、许可证与 provenance

必须实现：

- 从 root/CdpGateway lockfile 和 ML wheelhouse/制品生成 CycloneDX 或 SPDX。
- 包含直接/传递依赖、版本、hash、license、来源和构建工具链。
- 保存 npm audit JSON、Python 依赖校验、许可证全文/notice 和 git/artifact provenance。
- 修复或替换 `scripts/gen-sbom.py` 的乱码输出、手工版本和未接入状态。
- 正式 release 上传并验证客户端、网关、ML 三套证据。

TC63-SBOM 完成条件：SBOM 可从正式产物重现，三套制品与 commit/hash 一一绑定，缺文件或未知高风险许可证时 fail-closed。

### M1 · critical 热点增量拆分与不恶化门

先加增量门，再按优先级拆分：

1. `system/ml/graph IPC` 按资源与权限域拆 registrar。
2. `callExternalModel` 拆出路由、预算、外发 envelope、transport、响应验证和 receipt。
3. `test/run-tests.js`、`db-migrations.ts` 按版本/领域拆文件但保持单入口。
4. `page-process-graph`、`page-ml-monitor`、`page-task-data-editor` 拆 view model、DOM renderer 和 event controller。
5. repository 拆 read model/write model，避免跨域 SQL 聚合。

TC63-MAINT 完成条件：不新增 critical；inline event 新增为 0；具名热点指标下降且行为/性能/UI 回归不退化。不得以一次大改追求评分。

### F1 · 真实现场、签名发布与最终 Go/No-Go

仓库内前置：S1～S6、R1～R2、U1、H1、C1、D1、Q1、B1、M1 的必需门通过；完整 `npm run verify`、coverage、performance、UI、ML/gateway、release packaging exit 0。

仓外前置：

- 至少三类真实生产问题和真实 production batch；
- FAT 与 SAT 均有执行记录；
- 项目负责人和工艺负责人独立签字；
- 约束、采纳、回退、人工负担、收益来源和财务确认分层；
- 正式 Windows 客户端与 CdpGateway Authenticode 有效；
- 完整 SBOM/provenance/audit/release evidence。

TC63-RELEASE + FAT/SAT 完成条件：四轴分别给出明确证据；任何现场缺项继续 `NO_FIELD_CONCLUSION`，任何签名/安全门缺项继续发布 No-Go。

---

## 5. 推荐波次与依赖

```text
A0 激活 + D1 状态真值
  ├─ 权限面收紧 ─┬─ S1 设置控制面 ─┐
  │              ├─ S2 备份信任链 │
  │              └─ S3 候选治理 ──┤
  ├─ 存量断链修复 ┬─ S4 作用域授权 ├─ Q1 安全反例
  │               ├─ S5 验证记录   │
  │               └─ S6 外发审批闸 ┘
  └─ S3 ── R1 决策编排 ── R2 UI/IPC 可达
A0 ─ U1 更新 / H1 哈希 / C1 CI / B1 SBOM
R1+R2 ─ M1 增量拆分
全部必需仓库门 + 真实现场证据 ─ F1 最终 Go/No-Go
```

S1～S6 可在文件所有权无冲突时并行设计，但共享 `system.ts`、`entity-access-guard.ts`、auth/capability、preload、测试入口和状态文档必须由协调者串行集成并独立跑完整门。

建议起手顺序：**S6 → S4 → S5 → S1 → S2 → S3**。S6 单点改动最集中却同时覆盖数据出境管控失效、配置项无效与审计静默丢失三个面；S4 是 V6.1/V6.2 全部批次相关旅程的前置；S1～S3 涉及秘密迁移、信任链与治理矩阵，改动面更大。该顺序为建议，不改变依赖列。

---

## 6. 状态更新纪律

1. 开工先把唯一任务从 `⬜` 改为 `🔄`，登记文件所有权、直接规格和计划门。
2. 只有具名完成门取得真实 exit 0，且源码/测试/文档证据齐全，仓库轴才能改 `✅`。
3. runtime、field、release 三轴分别更新；不得由仓库轴自动推导。
4. 超时、无输出、测试被 skip、后台命令尾接其他命令都不等于门通过。
5. 安全、数据库、鉴权、跨模块、发布收口必须跑完整门；普通文档记录不机械重复完整 verify。
6. 不清理、不覆盖用户或其他执行者差异；不自动 commit/push。
7. 迁移号只在任务实际开工时取当前 head + 1，并同时补 fresh/upgrade/malformed/replay 反例。
8. 所有完成记录写清：源码文件、行为变化、负向用例、命令、exit code、耗时、未验证边界。

---

## 7. 禁止的假完成

- 只给 `setting:getAll` 加敏感 denylist，不做公开偏好 allowlist。
- 只把 backup restore 改成 admin，不处理未验证 pickle/joblib。
- 只给 O2 service 加测试，不从真实 IPC 验治理权限。
- 只新增 orchestrator 文件，但页面仍不可达或每步没有幂等/恢复收据。
- 因测试/文档引用就长期保留 preload API。
- 把所有 SHA 调用机械替换成 canonical hash，破坏文件/协议/历史兼容。
- 用本地 `npm audit=0` 代替 SBOM、签名、provenance 和发布证据。
- 用 `TEST_CLOSURE_COMPLETE`、SYNTHETIC、DEMO 或 TEST_SEED 替代 FAT/SAT、收益或发布批准。
- 为追求 100 分一次性重写 critical 大文件。
- 用测试夹具直插数据库来"证明"S4/S5 已修：夹具能写不等于产品能写，负向用例必须从真实 IPC 发起。
- 只给 `user_access_scopes` 加写入 API，却不在用户管理界面暴露，使授权旅程仍不可完成。
- 只把 `model_validation_runs` 补一个写入口，却不同步修正 H6/K2 的历史 `✅` 与四轴状态。
- 只读一次 `require_outbound_approval` 就宣称外发闸生效，而自动预批准分支仍无条件执行。
- 保留吞异常的 `catch {}` 却声称审批/审计已原子。

---

## 8. 激活与当前裁定

- V6.3 方案：**已立项并激活。**
- 当前任务状态：**A0、S1、S2、S3、S4、S5、S6、B1、H1、C1、D1、R1、R2、Q1、U1、M1 的仓库轴已取得各自完成门；逐场景独立重算执行器与真实杀进程恢复仍未闭合，F1 按依赖与仓外证据继续保持 `⏸`。**
- 当前正式发布：**No-Go。**
- 当前真实现场结论：**`NO_FIELD_CONCLUSION`。**
- 当前 O7 生产交付：**`FORBIDDEN`。**

补充裁定（据 [`审核复核-Claude-2026-08-02.md`](审核复核-Claude-2026-08-02.md)）：

- 发布阻断项由 4 条 P0 增至 **7 条**（新增 S4、S5、S6 对应的存量功能断链）。S4、S5、S6 已于 2026-08-03、S2 已于 2026-08-05 取得各自仓库轴完成门；本轮 S1、S3、R1 已通过真实 IPC/反例专项门，R2 已接入现有决策中心但尚未取得完整可达门，**剩余 P0 阻断项为 R2 与 F1**。2026-08-05 的 `npm run test:ui` 已覆盖备份页、设置/治理旅程及决策中心页面渲染并取得 0 失败/0 警告，但这不外推为 R1/R2 决策全旅程、真实启动/取消/重试点击、授权任务/批次选择、逐场景独立重算、真实杀进程恢复、真实现场或正式发布已闭合；整体发布继续 No-Go。
- 原报告两处细节需按复核修正：`scripts/gen-sbom.py` 的输出路径**不是乱码**，真实缺陷是指向不存在的仓库根级 `交付文档/`；`page-ml-monitor.js` 的"5 个 inline event"是评分器把注释计入的**误报**，内联事件实际为 0，该误报本身按 P2 登记在 M1 的工具修正范围内。

A0 取得具名文档门 exit 0 后，按依赖和风险顺序推进；不得跳过 S1～S6 直接做 R1/R2 UI 或新算法。

各任务仓库轴完成后仍然存在的显式开放项，统一登记在下方 [§10 遗留开放项](#10-v63-收口后的遗留开放项)；仓库轴 `✅` 不代表这些项已消失。

---

## 9. 实施记录

### 2026-08-03 · A0 V6.3 激活门开工占位

- 项目负责人已通过“继续完成 6.3”明确授权从 V6.2 切换到 V6.3；A0 由规划态改为 `🔄`，其余任务按依赖转换为真实 `⬜/⏸`。
- 执行模型：Codex（GPT-5，高推理）；当前协调者单写入口文档、动态基线、本状态源与 docs-truth 适配，不使用子代理。
- 文件所有权：`AGENTS.md`、`CLAUDE.md`、`docs/CURRENT_BASELINE.md`、`docs/V6.3/list.md` 及直接相关 docs-truth 测试；保留 `docs/V6.3/审核复核-Claude-2026-08-02.md` 与本文件已有独立复核增补，不覆盖、不清理其他差异。
- 切线前事实：V6.2 46 项仓库测试闭环已完成；O6/O7/V7/V8 的 `✅` 仍只表示隔离 `TEST_CLOSURE_COMPLETE`，真实现场继续 `NO_FIELD_CONCLUSION`，O7 生产交付继续 `FORBIDDEN`。
- 完成事实：切线基点 `bc4d03e`；迁移 head `v82`；Node `24.14.1`、npm `11.11.0`、Electron `43.2.0`、Python `3.11.9`。切线前无未提交业务源码或迁移差异，已有独立复核文档与清单增补作为受保护输入完整保留。
- 状态切换：`AGENTS.md`、`CLAUDE.md`、`docs/CURRENT_BASELINE.md` 与本状态源已统一指向 V6.3；V6.2 改为历史实现/外部待证边界来源，不再领项。任务表已按依赖转换为真实 `⬜/⏸`，四轴状态继续保持运行时 No-Go、现场 `NO_FIELD_CONCLUSION`、发布 No-Go。
- docs-truth 补强：动态读取 `active-status` 指向的文档，强制其头部声明“唯一任务状态源”，并拒绝活跃文档仍自称规划态/尚未激活。
- 门 TC63-GATE：`npm run test:docs-truth` exit 0（动态基线与 `196 表 / 2195 列` DDL 事实核验通过）；`npm run test:doc-links` exit 0（扫描 256 份 Markdown、校验 771 条相对链接、活跃范围 0 断链）；`git diff --check` exit 0。A0 为文档/基线切换，无业务代码、迁移或 UI 行为变化，按分级规则未机械重跑完整 `verify`。

### 2026-08-03 · S6 外发人工审批闸开工占位

- 状态/依赖：A0 已 `✅`，S6 由 `⬜` 改为 `🔄`；优先修复“配置要求审批但实际自动预批准、审批落账失败仍外发、页面无待批旅程”三条同链 P0。
- 执行模型：Codex（GPT-5，高推理），当前协调者单写实现、测试、共享 preload/renderer 与状态源，不使用子代理。
- 文件所有权：`src/services/external-model-call-service.ts`、既有 outbound approval service/repository、routing policy 读取链、对应主进程 IPC/preload、现有模型/外发配置页面与 i18n、`test/v63-s6-*` 及直接受影响测试；不清理 A0 与独立复核文档差异。
- 实现边界：先以真实 IPC/服务调用固定“开关为真仍自动放行”的红色 characterization，再接线人工待批状态机；actor 只取主进程会话、发起人不得自批、审批/审计失败 fail-closed，不新建平行外发事实源，不放宽 C5 脱敏/预算/证据门。
- 计划门：TC63-OUTBOUND-GATE 动态反例与真实 IPC 负向用例、build、IPC contract/new-handler、i18n/可访问性、C5/M8/既有 outbound 回归、docs-truth/diff-check；该任务涉及数据出境、安全、鉴权与跨模块，完成前必须取得完整 `npm run verify` exit 0，UI 旅程还须取得 `npm run test:ui` exit 0。
- 接手交接（2026-08-03，Claude Code）：Codex 仅落 `test/v63-s6-outbound-gate.js` 一个文本级 characterization，源码零改动，红色证据强度不足（文本 grep 不等于真实 IPC 负向用例）。S6 保持 `🔄`，由 Claude 协调线继续，红色证据须升级为服务/IPC 级动态反例。

### 2026-08-03 · S4/S5/B1 开工占位与 S6 续作（Claude 协调线）

- 协调者：Claude Opus 5，负责任务拆分、共享文件冲突裁决、集成与门禁复核；实现委派给 Sonnet 子代理，每个子代理只承担一个边界明确的任务。
- 状态切换：S4、S5、B1 由 `⬜` 改为 `🔄`；S6 沿用既有 `🔄` 并换执行线。S1、S2、S3、H1、C1、D1 本波不领，保持 `⬜`。
- 文件所有权（并行期硬边界，越界即判无效）：
  - S6 → `src/services/external-model-call-service.ts`、outbound approval service/repository、`src/main/ipc/` 中 outbound 相关注册器、外发相关页面与 i18n、`test/v63-s6-*`。
  - S4 → `src/main/entity-access-guard.ts`、用户/权限 repository 与 service、用户管理页面与 i18n、`test/v63-s4-*`。
  - S5 → `src/services/champion-challenger-service.ts`、`src/services/model-card-service.ts`、模型验证相关 repository、模型页面与 i18n、`test/v63-s5-*`。
  - B1 → `scripts/gen-sbom.py` 及 SBOM/provenance 相关脚本与 CI 片段，不触碰 `src/`。
- 协调者独占（子代理一律不得改）：`src/main/db-migrations.ts`、`docs/V6.3/list.md`、`docs/CURRENT_BASELINE.md`、`AGENTS.md`、`CLAUDE.md`。需要迁移或状态变更时由子代理上报，协调者统一落盘并统一取迁移号（当前 head `v82`）。
- 共享受控文件（`src/main/preload.ts`、`test/run-tests.js`）：允许子代理只做本任务相关的最小追加，禁止重排、禁止改动他人条目；协调者在集成阶段逐条复核并解冲突。
- 计划门：四项各自的具名完成门先由子代理自证，协调者再统一跑一次完整 `npm run verify`；未取得 exit 0 前，任何一项都不得改 `✅`。

### 2026-08-05 · R1 唯一决策编排器仓库轴完成（Codex 协调线）

- 新增 `src/services/decision-pipeline-orchestrator.ts` 作为唯一主进程编排入口，按 `O1_CONSTRAINTS → O2_ADMISSION → O3_ROBUST → O4_STRESS → O5_SHIELD → C6_RECEIPT` 顺序执行。输入只接受 manifest/意图/候选/目标方向；manifest、task、process、VALID 生产证据快照、版本指纹、actor、治理 scope 和安全结论均由主进程重算。
- 新增 `decisionPipeline:start/get/cancel/retry` 真实 Electron IPC 与最小 preload 控制面；每步通过既有追加式审计链落 `RUNNING`、step receipt、失败码、`COMPLETED/CANCELLED/SUPERSEDED`，幂等键冲突、取消、retry/supersede、旧版本重放和会话切换均 fail-closed。`predictEphemeral` 在 SQLite 事务外完成，候选与审计仅在预测返回后进入短事务；O5 固定 `direct_control_allowed=false`、空控制写通道。
- 负向与正向覆盖：renderer 伪造 process/snapshot/constraint hash 被权威事实覆盖；同键异请求、ML 等待中取消且无半落账、retry/supersede、版本漂移、DCS/MES/PLC 直控、registry 作用域/权威状态、O2 审计写失败、失败尾审计故障、规则/机理冲突、无可行候选和 OOD/缺区间均由 `test/v63-r1-pipeline.js` 的真实 Electron IPC/服务动态用例验证。O4 明确声明 `CONSERVATIVE_O3_INTERVAL_REUSE`、`independent_ml_recalculation=false` 与 `INDEPENDENT_STRESS_EXECUTOR_UNAVAILABLE`，并把边界元数据纳入最终内容哈希；没有把保守复用伪装成独立逐场景重算。
- 门禁（仓库轴完成证据）：`npm run test:v63-r1-pipeline` exit 0；`npm run ipc:contract` exit 0（preload 716、handlers 719）；`node scripts/ipc-new-handler-gate.js` exit 0；`node test/rc-preload-governance.js` 在审计新增四个 preload 方法后更新精确计数 136→140 并 exit 0；`npm run test:quality-gates` exit 0（70.2s）；最新 `npm run verify` exit 0（426.2s），主回归 `1229/0/29`（共 1258）。本轮无新增迁移，head 保持 `v82`，未执行 Git commit/push。
- 四轴边界：R1 现标记 `✅` 仅表示 TC63-PIPELINE 的仓库实现/测试轴通过；O4 仍等待未来统一逐场景机理/ML 扰动执行器，专项没有真实杀进程后的生产重启恢复和页面旅程证据，故运行时可达轴继续由 R2 收口，现场验收、签名发布和最终 Go/No-Go 不联动，整体发布继续 No-Go。

### 2026-08-05 · R2 决策中心 UI 窄切片（Codex 协调线，🔄）

- 在现有 `src/renderer/pages/page-decision-center.js` 任务详情内嵌 R1 流水线，不创建平行中心；通过现有 `gwAction`/`gwRegisterActions` 接入 `decisionPipeline.start/get/cancel/retry`，以结构化字段提交候选载荷，明确 renderer 输入不构成授权边界。
- 页面固定渲染 `O1_CONSTRAINTS`、`O2_ADMISSION`、`O3_ROBUST`、`O4_STRESS`、`O5_SHIELD`、`C6_RECEIPT` 六步状态，展示候选漏斗、稳健筛选、O4 保守区间复用边界、安全盾/禁止直控、拒绝原因、步骤 hash 与 C6 收据；API 失败统一 fail-closed 为“流水线已安全阻断”，动态错误和拒绝原因均 `escapeHtml`。
- 新增 `test/v63-r2-decision-ui.js`，并将 `test:v63-r2-decision-ui` 纳入 `test:quality-gates`；该 contract 以 VM 验证四个真实 API、action registry、六步渲染、摘要字段与 XSS/fail-closed 行为。`npm run test:quality-gates` exit 0（75.7s，含 R2 UI、preload 分类、Q1 在线 ML 契约与 Windows reparse 动态门）；`npm run test:ui` exit 0（170.3s，中文/英文各 14 页，0 失败/0 警告）；纳入分类门禁后的完整 `npm run verify` exit 0（505.6s，主回归 1229/0/29）；`npm run ipc:contract` exit 0（renderer 580 methods/922 calls，preload 716，handlers 719，preload-only 136）；`node scripts/r2-preload-classification-gate.js --json`、`node test/v63-r2-preload-classification.js`、`node test/rc-preload-governance.js`、`node scripts/ipc-new-handler-gate.js`、`npm run i18n:check`、`npm run design:lint`、`npm run build` 均 exit 0。
- 新增 `scripts/r2-preload-classifications.json`、`scripts/r2-preload-classification-gate.js` 与 `test/v63-r2-preload-classification.js`，按当前 `analyzeProject()` 精确覆盖 136 项；每项都有 category、owner、reviewDate、证据和处置。分类统计为 `backend_only=129`、`deprecated=7`、`product_ui=0`、`tooling=0`。所有 backend-only 明确标记 `removeFromPreload=true` 但仍为 `needs-review-before-removal`，测试/文档/脚本引用只作 reference-only 证据，不能冒充页面消费者；14 assertions 与 gate 均 exit 0。
- 尚未满足 TC63-REACHABILITY：冒烟仅证明页面加载/遍历，不证明真实窗口内启动、刷新、取消、失败重试的点击旅程；当前表单仍手填 manifest/model ID，未提供授权任务/批次选择器；136 项已完成机器可校验归档（`backend_only=129`、`deprecated=7`、`product_ui=0`、`tooling=0`），但 129 个 backend-only 尚未移出 preload、7 个 deprecated 尚未实际退役。因此 R2 保持 `🔄`，运行时可达轴 No-Go，现场验收、签名发布和最终 Go/No-Go 不联动。

### 2026-08-05 · Q1 Windows reparse 动态门窄切片（Codex 协调线，🔄）

- 修改 `test/p0b-safe-xlsx.js`，将文件 symlink/目录 junction 的夹具创建与真实服务验证分离；创建能力不足只输出结构化 `status=BLOCKED decision=NO-GO`，服务安全断言失败仍保持普通失败，不得伪装成 runner 能力不足。
- 新增 `scripts/windows-reparse-gate.js` 与 `test/v63-q1-windows-reparse-gate.js`；严格模式要求真实 directory-junction 夹具，能力不足 exit 2/No-Go，安全实现失败 exit 1。`node test/v63-q1-windows-reparse-gate.js`、`node test/p0b-safe-xlsx.js`、`node scripts/windows-reparse-gate.js` 均 exit 0；当前 runner 文件 symlink 为 EPERM（明确 BLOCKED），目录 junction 真实执行并被 `safeXlsxIngestionService` 拒绝，最终 `WINDOWS_REPARSE_GATE status=GO`。
- 已将 `test:v63-q1-windows-reparse-gate` 接入 `test:quality-gates` 与 `verify:release`；更新后的 `npm run test:quality-gates` exit 0（75.7s）。这只闭合 Q1 的 Windows reparse 窄切片；关键函数覆盖率、权限反例全量审计、run-tests 拆分和 renderer/主线程/ML 长时序性能仍未闭合，Q1 保持 `🔄`。
- 新增 `COGNIG_REQUIRE_ONLINE_ML=1` 严格语义：默认 `npm test` 仍为 `1229/0/29`，离线显式严格运行得到 `1229/19/10`，原 19 个 `ml_server 离线` skip 全部转为 `ML_REQUIRED_BUT_OFFLINE`；`test/v63-q1-online-ml-gate.js` 对缺 Python 启动故障注入生成 `cognig-online-ml-gate-v1` 的 `BLOCKED/NO_GO` 证据并 exit 0（契约通过）。`v57-q1-isolated-ml-e2e.js` 已接入三次冷启、隔离 `ml-e2e` 与严格主回归，nightly workflow 将在线证据纳入 artifact inventory；真实在线全门尚未重跑，故不能外推 Q1 或在线 ML 全链已闭合。

### 2026-08-05 · Q1 关键覆盖率、严格在线 ML 与性能边界收口（Codex 协调线，🔄）

- 关键函数覆盖率门已从默认主回归扩展到 `entity-access-guard`、`champion-challenger` 与 `external-model-call` 外发段；`npm run coverage:gate` exit 0，实际整体 `65.71% (138/210)`，各新增范围分别为 `68.57% / 83.78% / 50%`，外发审批创建、人工等待、自动策略批准、审批消费四个 required range 全部 `covered`。契约检查 `node test/coverage-performance-gates.js` exit 0；原有阈值未下调。
- 严格在线 ML 全门已真实重跑：`npm run test:v57-q1-online` exit 0，`.ci-evidence/q1-final.evidence.json` 为 `cognig-online-ml-gate-v1 / PASSED / GO / ONLINE_ML_VERIFIED`，三次冷启动、隔离在线 `ml-e2e`、严格主回归均完成；隔离规模组 `S76-4/S81-1/S81-2/S81-3/SMT1-4` 全部 PASS，主回归 `1253 passed / 0 failed / 10 skipped / 1263 total`，证据见 `.ci-evidence/q1-scaleup-focused.summary.txt`。
- 性能边界已从静态门扩展为真实动态门：`npm run test:v63-q1-performance-boundary` exit 0，`.ci-evidence/q1-performance-boundary.json` 为 `PASSED / GO`；renderer 真实加载生产 `index.html` 测量 100,000 行虚拟列表、200 次滚动、heartbeat 且 `pageErrors=[]`，主线程 worker heartbeat/snapshot/timeout/recycle exit 0，生产 `ReverseInferenceEngine` 验证并发拒绝 `REVERSE_BUSY`、取消 `cancelled`、取消后恢复 `done`，ML 服务完成 24 路并发健康探测及同端口重启恢复。
- 所有权限反例仍由现有真实 Electron/IPC 专项覆盖：S1/S3/S4/S5/S6 的负向与审计故障注入均保留并纳入 `test:quality-gates`；此前批次 `npm run test:quality-gates` exit 0（78.4s），质量门尾部重新执行了在线 ML 契约、Windows reparse 和性能边界；本轮新增 domain 后只执行对应 contract，未机械重跑完整质量门。
- 已把 `test/run-tests.js` 的连续 S0～S13 基础域抽取为 `test/domains/core-foundation.js` 的 `run(ctx)`，连续 S14～S19 任务生命周期域抽取为 `test/domains/task-lifecycle.js` 的 `run(ctx)`，连续 S20～S24 上下文与安全回归域抽取为 `test/domains/context-security.js` 的 `run(ctx)`，连续 S25～S27（含 Phase 8 全链路收尾）抽取为 `test/domains/phase8-regression.js` 的 `run(ctx)`，连续 S28～S30 图谱构建/导入域抽取为 `test/domains/graph-builder.js` 的 `run(ctx)`，连续 S33/S35/S54 历史导入、出境金丝雀与结构性标识脱敏域抽取为 `test/domains/historian-outbound.js` 的 `run(ctx)`，连续 S36～S39 字段历史、约束披露、ML 裁判与因果证据域抽取为 `test/domains/derived-evidence.js` 的 `run(ctx)`，S40 行业包/导入导出/幂等域抽取为 `test/domains/industry-pack.js` 的 `run(ctx)`，S41/S42 两段式调用与无量纲化脱敏域抽取为 `test/domains/two-stage-dimensionless.js` 的 `run(ctx)` 并显式回传主库 `db`，连续 S43～S46 DVR 衡算、多速率标签、物性关联式与 LLM 工具域抽取为 `test/domains/dvr-props-tools.js` 的 `run(ctx)`，连续 S47～S50 C 类外发阻断、任务归属和多工艺隔离域抽取为 `test/domains/ownership-process-isolation.js` 的 `run(ctx)`，连续 S51～S53 样板包拓扑往返、预制包导入与内置图谱重置域抽取为 `test/domains/process-pack-roundtrip.js` 的 `run(ctx)`，连续 S55～S57 ML 多工艺池、字段命名空间与 capability 注册域抽取为 `test/domains/ml-namespace-capability.js` 的 `run(ctx)`，S58～S59 平台安全网/物性、量纲与本地安全参考域抽取为 `test/domains/platform-safety-net.js` 的 `run(ctx)`，S60～S63 单位主表、多模型仲裁、工艺隔离与审查回归域抽取为 `test/domains/units-arbitration-historian.js` 的 `run(ctx)`，S64 严格在线 ML 端到端域抽取为 `test/domains/s64-online-ml.js` 的 `run(ctx)`，S65～S66 LLM 桩/黄金批次列名回归域抽取为 `test/domains/s65-s66-llm-golden-batch.js` 的 `run(ctx)`，S70～S75 经济账套/核算/脱敏/建议影响域抽取为 `test/domains/economic-foundations.js` 的 `run(ctx)`，S76/S77/S85/S78/S79 What-if/替代/寻优/碳排域抽取为 `test/domains/whatif-economic-scale.js` 的 `run(ctx)`，S80/S81/S83/S82/S84 放大三级/推演/风险/拓扑域抽取为 `test/domains/scaleup-risk-topology.js` 的 `run(ctx)`，S86/S88/S87 设备健康/行业包/沙盘域抽取为 `test/domains/health-industry-sandbox.js` 的 `run(ctx)`，S89/S90/S91/S93 任务重调/出境合规/映射模板/批次谱系域抽取为 `test/domains/trace-compliance.js` 的 `run(ctx)`，S96/S97 SOP/诊断域、S98～S100 协作 CSV/积压域、S101～S110 预制种子/谱系域、S113～S120 演示/治理/许可证域、S115/S117 产品化聚合/快速账套域和 SM2～SQ4 迁移可靠性域分别抽取为独立 `run(ctx)`；主运行器保持注入原有断言/计数器，73 个 `test/domains/*.js` 领域文件均已接入主运行器，新增/迁移对应 contract 逐域 exit 0 且已登记 `test:quality-gates`；S5 保持独立静态/动态 gate。主运行器已无内联 `section(...)` 调用，不能把该窄切片外推为 Q1 `✅`。
- 因此 Q1 继续保持 `🔄`，不是 `✅`。当前用户要求“不要做完一项就跑完整门”，本轮只记录定向门和已有批次质量门证据；被中止的当前工作区 `npm run verify` 没有取得 exit 码，不登记为通过。
### 2026-08-05 · Q1 `run-tests` 领域拆分继续收口（Codex 协调线，🔄）

- 主运行器中除 S5 独立静态/动态 gate 外，原有内联 `section(...)` 已迁出 73 个 `test/domains/*.js` 领域文件；每个领域均有 `run(ctx)`、对应定向 contract 与质量门登记。
- 本轮新增领域 contract 均逐域 exit 0。另做一次 84 个合同的批次检查，4 个旧版直接 Node 合同仍有既有失败：`v57-a4-industrial-data-contract.js`、`v61-m9-window-feature-contract.js`、`v62-g3-version-contract.js` 的 Electron `app` 依赖，以及 `v57-w7-offline-gateway-contract.js` 的 offline gateway 来源断言；未将其归因于本轮拆分。
- 依据“不要做完一项就跑完整门”，本轮没有重新跑完整 `npm run verify`/`npm run test:quality-gates`；Q1 继续 `🔄`，R2 继续 `🔄`，U1/M1/F1 继续 `⏸`。
### 2026-08-06 · Q1 T3 故障注入门禁接线修复（Codex 协调线，🔄）

- 原 T3 故障注入门的两处已登记问题已完成本地收口：夹具的任务 `process_code` 与图谱节点 `processCode` 均为 `T3_PROCESS`，真实 IPC 入口可达；`npm run test:v57-t3-fault-injection` exit 0，ML 离线 fail-closed、`SQLITE_BUSY` 反馈事务回滚、备份中断阻断均通过。
- `package.json` 已将 `npm run test:v57-t3-fault-injection` 直接接入 `verify:body`；`test/coverage-performance-gates.js` 不再硬编码旧版短质量门链，改为检查必需门存在及 online-ML 在 performance-boundary 之前的顺序，并增加 T3 直接接线断言。
- 定向 `node test/coverage-performance-gates.js`、`node scripts/test-exit-code-census.js`、`node --check test/run-tests.js` 与 `git diff --check` 通过；按“不要做完一项就跑完整门”，本轮没有重新运行完整 `npm run verify`/`npm run test:quality-gates`，Q1 继续 `🔄`。
- `ipc-new-handler-gate` 与 `ipc-contract-check` 的 arity 规则冲突已按唯一兼容写法完成定向验证：无参新 handler 使用 `(_event, input?: unknown)` 并调用 `parseIpcInput(z.undefined(), input)`；当前 `node scripts/ipc-new-handler-gate.js` 与 `npm run ipc:contract` 均 exit 0。存量 handler 的基线豁免仍是既定零回归边界，不将其外推为存量全量重构。

### 2026-08-05 · R2 授权任务/批次选择器窄切片（Codex 协调线，🔄）

- 在现有 `page-decision-center` 中新增 `decisionTaskSelector`，选项直接来自主进程 `task:list` 已按当前会话裁剪的授权集合；任务选项同时展示服务端绑定的 `production_batch_id/linked_batch_code`，不接受 renderer 自报或跨任务拼接。选择后仍复用既有 `viewDecisionDetail` 与 R1 流水线，不创建平行中心。
- 新增只读 `decisionPipeline:options` IPC 与 preload 方法：主进程先认证并检查任务权限，再只返回任务绑定、`production_evidence_snapshots.snapshot_status='VALID'`、实体 `execute`、`DECISION_CANDIDATE CREATE` 治理预检通过的运行清单，以及同工艺/版本且 `active/approved` 的模型；未知/越权任务统一 fail-closed，页面将 manifest/model 手填框改为禁用可审计下拉，空选项不允许启动。
- `test/v63-r2-decision-ui.js` 已补授权选择器、options handler/preload、VALID/execute/治理/模型状态及 fail-closed contract；`node test/v63-r2-decision-ui.js`、`npm run ipc:contract` exit 0（renderer `581 methods/923 calls`、preload `717`、handlers `720`、preload-only `136`）；`node scripts/r2-preload-classification-gate.js --json`、`node scripts/ipc-new-handler-gate.js`、`npm run i18n:check`、`npm run build`、受影响 `npm run test:ui` 均 exit 0（中英文各 14 页，0 失败/0 警告）。
- 该窄切片仍只证明主进程选项过滤、控件渲染和页面回归，不等同于 TC63-REACHABILITY 完成：真实窗口内启动/刷新/取消/失败重试的连续点击旅程、真实生产数据下清单/模型选择成功、O1～O5/C6 的页面实点证据，以及 129 个 backend-only preload API 实际收缩仍待后续批次；R2 继续保持 `🔄`。

### 2026-08-06 · R2 TC63-REACHABILITY 真实窗口旅程窄切片（Codex 协调线，🔄）

- `decisionPipeline:options` 现在由主进程在同一授权过滤后附带 `latest_runs/active_run`，复用编排器审计重放恢复 `RUNNING/FAILED/CANCELLED` 状态；页面进入或重新选择任务时不自行拼接 `run_id`，可继续刷新、取消或重试。
- 修复真实点击暴露的页面缺陷：决策流水线候选单位改由 `resolveField()` 安全解析并离线回退，不再调用不存在的 `fieldUnit` 全局函数。选项夹具补齐 `whatif_snapshot` 实体关系及 O1 所需 MV 白名单/量纲/安全范围，测试仍经真实主进程授权与编排链执行。
- 新增 `test/v63-r2-reachability.js`：隔离 Electron 窗口中完成管理员初始化、授权任务选择、manifest/model 下拉校验，真实点击启动→刷新→后台 RUNNING 后重新进入→取消→重试；页面呈现 O1～O5/C6 与收据，审计链包含 `DECISION_PIPELINE_STARTED/CANCELLED/COMPLETED`，`pageErrors=[]`。该门证明 TC63-REACHABILITY 的仓库运行时点击轴，但不外推现场数据或真实杀进程恢复。
- 定向门：`node test/v63-r2-reachability.js`、`node test/v63-r2-decision-ui.js`、`npm run build`、`npm run ipc:contract`、`node scripts/ipc-new-handler-gate.js`、`npm run test:docs-truth`、`npm run test:doc-links` 均在本轮 exit 0；另有语法检查与 `git diff --check` 通过（仅有换行符提示）。按用户“不要做完一项就跑完整门”要求，本轮不重新运行完整 `npm run verify`/`npm run test:quality-gates`。
- 当时的 136 项分类中 129 个 `backend_only` 与 7 个 `deprecated` 尚未收缩/退役；该历史窄切片已由下方两批退役更新。当前 live preload-only 已降至 66 项，另有 70 项历史记录已移出 preload；R2 仍因剩余 66 项及运行时/现场边界保持 `🔄`，发布、现场验收与最终 Go/No-Go 仍保持 No-Go。

### 2026-08-06 · R2 过期 preload 暴露退役窄切片（Codex 协调线，🔄）

- 将 7 个已确认无 renderer 直接消费者的过期桥接移出 `src/main/preload.ts`：`task.delete`、`desensitization.preview`、`recommendation.saveFeedback`、`ml.reverseInfer`、`auth.hasPassword`、`modelRegistry.recordIndustrialValidation`、`orchestrator.applyDecision`。现有后端 handler 暂保留并纳入有 owner/reviewDate 的兼容例外，未把测试直调误当作页面消费者。
- `scripts/r2-preload-classifications.json` 保留 136 条历史分类，新增 `retiredFromPreload`；当前 live preload-only 为 129 条（全部 `backend_only`），7 条 deprecated 已从暴露面退役。`scripts/r2-preload-classification-gate.js`、`test/v63-r2-preload-classification.js`、`test/rc-preload-governance.js` 已改为校验“129 live + 7 retired”而非静默抬高基线。
- 受影响的 `workflow.submitExecutionFeedback` UI 冒烟契约已替代旧 `recommendation.saveFeedback` 存在性检查；`npm run build`、`npm run ipc:contract`（preload 710，handlers 720，live preload-only 129）、分类门、R-C、`npm run test:ui`（中英文各 14 页，0 失败/0 警告）均 exit 0。
- 本批只收缩 preload 暴露，未删除仍被专项测试直接调用的后端兼容 handler；剩余 129 个 backend-only 仍需按 owner/兼容性审查分批移除或正式退役，因此 R2 继续 `🔄`，发布/现场/最终 Go-No-Go 仍 No-Go。

### 2026-08-06 · R2 backend-only 无页面消费者 preload 第二批收缩（Codex 协调线，🔄）

- 依据分类账中仅有 `preload_exposure` 与 `documented_contract_reference_only`、没有 renderer 页面消费者证据的条目，第二批将 63 个 backend-only bridge 移出 `src/main/preload.ts`（含补齐的 `ml.updateBbn`）；后端 handler 暂保留为有 owner/reviewDate 的主进程/专项兼容例外，不把测试直调当作页面消费者。
- 该批覆盖任务、工艺过程、图谱、模型、reconciliation、批次谱系、CDP、经济/放大、模型注册、证据、RAG/few-shot、诊断、追踪、SOP 与旧 BBN 手动更新入口；完整逐项证据仍保留在 `scripts/r2-preload-classifications.json`，并以 `retiredFromPreload` 记录退役历史。
- 当前 IPC 定向事实：`npm run ipc:contract` exit 0（renderer `581 methods/923 calls`、preload `647`、handlers `720`、backend-only exceptions `76`、live preload-only `66`）；分类门 `current=66/ledger=136/active=66/retired=70`、R-C preload 治理均 exit 0，说明 63 个本批 bridge 与此前 7 个 deprecated bridge 均已不再暴露。`npm run build` 与受影响的 `npm run test:ui` 也 exit 0（中英文各 14 页，0 失败/0 警告，约 170.5s；UI 在本批 63 项收缩前已完成，补齐的 `ml.updateBbn` 无页面/测试消费者）。
- 本批已跑分类门、R-C、IPC contract；尚未重新跑完整 `npm run verify`/`npm run test:quality-gates`，也未删除仍被专项测试直接调用的 handler。R2 继续 `🔄`：剩余 66 个 live backend-only 仍需 owner/兼容性审查，运行时完整恢复、现场验收、签名发布和最终 Go/No-Go 不由本批推出。

### 2026-08-03 · S4/S5/S6 仓库轴完成、B1 未完成（Claude 协调线）

完整门：`npm run verify` **exit 0**，主回归 `1229/0/29`；三个新门已挂入 `verify:body` 并在链内取得 exit 0。迁移 head 保持 `v82`，本轮未新增迁移。详细计数与门禁纪律见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的「V6.3 S4/S5/S6/B1 轮次实测」。

**S4（TC63-SCOPE-GRANT）✅ 仓库轴**

- 新增 `src/repositories/access-scope-repository.ts` 作为 `user_access_scopes` 唯一写路径；`src/main/ipc/access-scope.ts` 提供 `listDictionary`/`listForUser`/`grant`/`revoke`，全部 `requireAdmin()`，授予/回收与审计同事务，审计失败整体回滚。
- 厂区/装置/工艺一律服务端字典校验，手打编码即使绕过 UI 也被 `INVALID_PARAM` 拒绝。用户管理页新增「生产范围授权」抽屉，打通「新建用户 → 授予范围 → 进入批次闭环」。
- `entity-access-guard.ts` 保留 admin 全域直通短路，但补 `production_batch_scope_admin_bypass` 审计记账；该记账**只覆盖生产批次一处**，`assertEntityAccess` 通用 admin 分支的记账缺口未处理，转 D1 登记。
- **迁移裁定：不迁移**。历史非 admin 用户保持无权，由管理员显式授予。原因有二：一是静默补 scope 属于无人复核的授权扩张；二是子代理给出的 backfill 方案因 `CHECK(plant_code IS NOT NULL OR unit_code IS NOT NULL OR process_code IS NOT NULL)` 约束**正向即不可执行**，不满足本清单「可回放且有反向脚本」的门槛。
- 集成期协调者修正：`accessScope:listAll` 全仓零消费者，连同 handler 与 preload 条目一并删除（R2 `UNCLASSIFIED_PRELOAD_EXPOSURE`）；`listDictionary` 的入参校验与 arity 冲突按 `(_event, input?: unknown)` + `parseIpcInput` 解决。

**S5（TC63-VALIDATION-RUN）✅ 仓库轴**

- 架构裁定：**建立正式写入路径**，不判 legacy。理由是表结构本就为四个读方设计，判 legacy 需重写四处读方并丢弃既有 `VALIDATION_ACTOR_NOT_INDEPENDENT` 独立性语义，代价与风险都更高。四个读方**零改动**。
- 新增 `model-validation-run-repository.ts`（无 update/delete，追加式）与 `championChallengerService.recordValidationRun()`；校验链为 模型存在 → 工艺一致 → 类型合法 → 快照 ID 格式 → metrics 结构 → `pass` 布尔 → 训练者/验证者独立 → governance ACL → 查重 → 写入与审计同事务。
- 红色证据：空表时 `champion.evaluate()` 非 `PROMOTE_ELIGIBLE`、`champion.promote()` 抛 `CHAMPION_PROMOTION_BLOCKED`，坐实"真实部署下晋级门恒不可通过"。
- **未闭合边界（不得视为已完成）**：`dataset_snapshot_id` 仅校验"64 位十六进制"，未与真实数据字节做二次核验，故规格中的"数据集快照绑定"目前是**名义绑定**——手打 64 个十六进制字符即可通过。做实需新增快照登记表与迁移，转 R1/后续任务处理。
- H6、K2 的历史 `✅` 现已具备真实写入口，但仅证到 service 层；其"运行时可达"轴仍未闭合，按 R2 规则登记，转 D1 一并修正四轴标注。

**S6（TC63-OUTBOUND-GATE）✅ 仓库轴**

- `require_outbound_approval` 真正接线并 fail-closed（读取异常时视为需要审批）；为真时阻塞等待真人 `outbound:approve`/`reject`，超时自动拒绝并终止外发。
- `escalation_reason` 不再硬编码 `manual_override`，改为真实 GD-3 来源或显式 `policy_direct_cloud`；自动放行路径 actor 为 `system:auto-policy`，不再冒充人工审批。
- 审批创建/消费与审计同事务，吞异常的 `catch {}` 已移除；审批人不得是发起人（比对 `escalation_detail_json.requested_by`，服务端派生）。
- 四个 outbound IPC 全部接入旅程：`approve`/`reject` 接审批卡，收尾轮把 `getPending` 接入审批单详情弹窗、`listAudits` 接入任务审批轨迹弹窗。悬空 preload 计数由 `137` → `133`。
- 交接修正：前一执行线只留下文本 grep 级 characterization，已整体重写为服务/IPC 级动态反例。

**B1（TC63-SBOM）✅ 已完成仓库轴**

- 已完成：`scripts/gen-sbom.py` 支持受控 wheelhouse、PEP 639 license 元数据、精确 Name/Version/license 解析、lock hash 校验、路径/reparse 防护和完整许可证文本输出；`scripts/ml-release-build.js` 为 wheelhouse 下载与隔离安装固定 UTF-8 环境。真实 wheelhouse 生成三套 CycloneDX 1.5 产物（client 410 / gateway 538 / ml 27 组件），无缺失文件或未知高风险许可证；`test:v63-b1-sbom` 与 `test:p0-e-release` 均 exit 0，后者校验 6 个发布文件/27 个哈希依赖。
- `test:quality-gates` 已接入 B1/S1/S3/C1/H1 专项回归；`npm audit` 在本机注册表不提供 audit API，仍记录为 `available: false`，不被解释为零风险。正式 release 上传、签名发布包和现场/最终 Go-No-Go 仍属于 F1 仓外边界。

**Q1 门禁工具缺陷登记与修复状态**

- `test/v57-t3-fault-injection.js` 原先只挂在 `test:quality-gates` 的嵌套链中，且历史记录指出任务/图谱作用域不自洽；当前夹具已使用一致的 `T3_PROCESS` 作用域，定向 `npm run test:v57-t3-fault-injection` exit 0，并已直接接入 `verify:body`，同时由 `test/coverage-performance-gates.js` 防回归。
- `ipc-new-handler-gate` 与 `ipc-contract-check` 的 arity 规则冲突已按唯一兼容写法完成定向验证：无参新 handler 使用 `(_event, input?: unknown)` 并调用 `parseIpcInput(z.undefined(), input)`；当前 `node scripts/ipc-new-handler-gate.js` 与 `npm run ipc:contract` 均 exit 0。存量 handler 的基线豁免仍是既定零回归边界，不将其外推为存量全量重构。

### 2026-08-04 · S2 备份信任链与安全 ML 工件开工占位

- 状态/依赖：A0 已 `✅`，S2 由 `⬜` 改为 `🔄`；S1/S3 本轮不占位，不与 S2 并行改动共享安全入口。
- 执行模型：Codex（GPT-5，高推理），协调者单写 S2 实现、测试、共享 IPC/Capability/preload 集成与状态记录，不使用子代理。
- 文件所有权：S2 负责 `src/services/backup-service.ts`、`ml/engines/training.py` 的安全加载边界及 `test/v63-s2-*`；`src/main/ipc/system.ts` 仅限现有 `backup:*` 注册区；共享的 `src/main/ipc/auth.ts`、`src/main/ipc-capabilities.ts`、`src/main/ipc-auth-gate.ts`、`src/main/preload.ts`、`package.json`/`verify:body`、`test/run-tests.js`、`src/main/db-migrations.ts` 和本状态文档由协调者独占集成。
- 直接规格：全量备份、备份密码变更、恢复均 admin-only + single-use step-up；actor 只取主进程会话；主库/归档库/ML 文件绑定同一 backup ID、format version、publisher 与 manifest hash；逐文件 SHA-256 与签名；quarantine 后完成签名、SQLite/schema、ML dry-run 和审计校验才切换；禁止未受信 pickle/joblib 进入受信加载路径；切换、回滚、清理和重启恢复保持幂等。
- 计划门：先以真实 IPC/服务动态用例固定 operator 恢复、伪三件套、篡改、未知扩展、恶意 pickle、跨版本和审计失败等红色反例，再接入修复；随后运行 build、IPC contract/new-handler、既有备份/本地秘密回归、S2 专项门及完整 `npm run verify`。preload 或页面行为变化时追加 `npm run test:ui`。未分配迁移号；当前 head 为 `v82`，若实现确需迁移只在实际开工时取 `v83` 并补 fresh/upgrade/malformed/replay 反例。

### 2026-08-05 · S2 仓库轴与备份页运行时旅程完成（Codex 接替协调线）

- 接替与协作：在 Claude 已完成部分实现后由 Codex 接替集成；按项目负责人要求，三个边界任务分别交给 GPT-5.6 子代理并统一使用**中等推理**，协调者复核共享文件、补齐恢复状态机/发布信任清单/i18n/主回归契约并独立执行最终门禁。未启动 S1、S3 或其他新任务。
- 授权与 actor：`backup:create`、`backup:createWithStored`、`backup:setPassword`、`backup:restore` 全部收敛为 admin-only + `auth:requestCapability` 单次 step-up；actor 仅由主进程会话派生，preload/renderer 不再提交 `operatorName`。
- 三资产信任链：主库、归档库和 ML 资产绑定同一 `backupId`、版本、publisher、canonical manifest/hash 与 Ed25519 签名；恢复在 swap/反序列化前验证路径、重复项、扩展名、数量、体积、SHA-256、产品/迁移兼容性及三件套一致性。备份 trust anchor 已移出可被恢复替换的主库，使用 `safeStorage`/本机秘密封装并以 fsync + 原子改名持久化；既有库设置只允许单向迁移，损坏时 fail-closed。
- 恢复状态机：新增具名 journal，切换前先持久化 intent；覆盖 `PREPARED`、原件移动、stage 切换、回滚及 `ROLLBACK_FAILED` 重试等阶段。只有明确 `COMMITTED` 才清理 rollback；所有非提交启动路径恢复三资产。专项动态覆盖主库切换中崩溃、三资产已切换但最终审计前崩溃、回滚失败后下次启动重试、无原件资产、重复恢复、journal 路径篡改与 `.next` 中断恢复。
- 安全 ML 工件：`ml/engines/safe_artifact_loader.py` 对 manifest schema/version、canonical POSIX 相对路径、重复/穿越、数量、单文件/总量、hash/size 和 Windows reparse/junction 做 fail-closed 校验；以同一打开句柄在受限 `NumpyUnpickler` 前再次校验，并按工件类型限制精确 `(module, name)` global 与顶层对象类型。实际仓库 StandardScaler、IsolationForest 和 XGBoost Booster 兼容性已动态证明；备份快照在读取前完成 reparse/体积预检。
- 发布来源：新增确定性的 `scripts/generate-ml-trust-manifests.js`，只从 Git 跟踪且已校验 HEAD blob 的 release staging 生成 canonical trust manifest；已有 staging 只校验、不自签，运行期 `userData` 不生成信任根。生成器已纳入 `scripts/ml-artifact-manifest.js` 的 provenance 输入，P0-E fixture 同步证明 6 个发布文件和 27 个哈希依赖。
- 完成门：`npm run build` exit 0；`test:v63-s2-backup-trust` exit 0（48.2s）；`test:v63-s2-safe-artifact-loader` exit 0（1.8s）；`test:v63-s2-release-model-trust` **8/8**、exit 0（16.2s）；`test:p0-e-release` exit 0（15.6s，6 文件/27 哈希）；`test:p0-c-ml-cold-start`、`test:v57-s5-local-protection`、`test:p1-state-auth-audit`、`test:remediation-auth-a11y`、`test:remediation-main-thread`、IPC contract/new-handler 与 i18n 均 exit 0。最终 `npm run verify` exit 0（472s），主回归 **1229 passed / 0 failed / 29 skipped**（共 1258）；最终 `npm run test:ui` exit 0（170.6s），中英文各 14 页及备份页旅程 **0 失败 / 0 警告**。本轮无迁移，head 保持 `v82`。
- 诚实边界：没有 journal 的历史 restore 残留无法安全自动判定，继续 fail-closed 并要求人工取证；当前环境未安装可选 LightGBM，已登记 loader allowlist 但未取得其动态兼容证据。仓库门与本机 UI 门不构成真实现场、Authenticode、签名发布包或最终 Go/No-Go 证据，F1 继续 `⏸`。

### 2026-08-05 · S1/S3/B1 仓库轴与共享控制面集成完成（Codex 协调线）

- S1 已将 renderer 通用 `setting:get/getAll/set/setMultiple` 收缩为严格 allowlist 的 `settingsControl:*` 控制面；秘密迁移/Ed25519-HMAC 轮换、具名备份/DP/金丝雀/质量权重/DAG/位号策略写入均经主进程 actor、admin capability 与事务审计。普通设置与危险设置不再共用旁路。
- S3 已将 `ml:admitCandidates` 接入 `DECISION_CANDIDATE CREATE` 治理、manifest→task→VALID production snapshot→batch 的服务端作用域推导、会话 actor 冻结、候选/审计同事务、幂等与 ID 复用阻断。
- B1 已完成受控 wheelhouse SBOM、PEP 639/许可证/hash 校验和 provenance 接线；三套 SBOM 组件数为 client 410、gateway 538、ML 27，`test:v63-b1-sbom` 与 `test:p0-e-release` 均 exit 0。`npm audit` 因本机注册表不提供 audit API 保持 `available:false`，不外推为零风险。
- 本轮已通过：`npm run build`、`npm run ipc:contract`、`node scripts/ipc-new-handler-gate.js`、`node scripts/test-exit-code-census.js`、`npm run test:quality-gates`、`npm run test:v63-s1-settings-control`（21 assertions）、`npm run test:v63-s3-candidate-governance`、`npm run test:v62-o2-admission`、`npm run test:v62-g4-governance`、`npm run test:v63-b1-sbom`、`npm run test:p0-e-release`，以及最新 `npm run test:ui`（170.1s，中英文各 14 页及备份页，0 失败/0 警告）。`rc-preload-governance` 当前精确计数为 136，新增的 3 个仅由测试/源码契约引用的 S1 管理操作已纳入精确断言。最终 `npm run verify` 已 exit 0（403.9s），主回归 `1229 passed / 0 failed / 29 skipped`（共 1258）。
- 无新增迁移，head 保持 `v82`；未执行 Git commit/push。仓库门不构成现场验收、签名发布或最终 Go/No-Go 证据，F1 继续 `⏸`。

### 2026-08-05 · H1/C1/D1 仓库轴收口（Codex 协调线）

**H1（TC63-HASH）✅ 仓库轴**

- `src/shared/contracts/canonical-hash.ts` 新增唯一版本化语义哈希入口 `semanticHashRef(domain, value, version)`，使用显式 domain separator、版本号和 NUL 边界；`parseSemanticHashRef` 与 `verifySemanticHash` 支持显式 legacy dual-verify，并以 `BACKFILL_CURRENT` 要求追加回填/supersede，禁止覆盖历史收据。
- workflow/run manifest 的重复 canonicalize 已收敛到共享实现；决策收据保留不可变 `receipt_sha256`，并派生 `receipt_semantic_hash`，历史行读取时可验证而不原地改写。对象键序、数组顺序、数值/Date/Unicode 规则与反例均写入专项测试。
- `scripts/semantic-hash-gate.js` 盘点生产 `createHash` 调用并冻结现有 17 处直接结构化 SHA；新增同类 `JSON.stringify` 直哈希 fail-closed。剩余 41 处分类为存量语义/收据调用，未做机械迁移，避免误改文件、密钥、审计链和协议兼容哈希；后续迁移必须携显式双轨计划。
- 门禁：`npm run test:v63-h1-semantic-hash` exit 0（11 assertions，含真实红色静态夹具）；`npm run test:v62-g3-version`、`npm run test:v62-c6-proof`、`npm run test:v57-w3-feedback-workflow`、`npm run test:v57-w5-workflow-concurrency`、`npm run build` 和 `git diff --check` 均 exit 0。

**C1（TC63-CI）✅ 仓库轴**

- 新增 PR/push 快门、nightly 全门和 release-only workflow；所有 action 固定完整 SHA。release 在同一 commit 上只执行一次 `verify:nightly`，由 `verify-ci-evidence.js` 校验 commit/layer/exit/log hash 后才进入 ML staging、签名和 artifact inventory。
- `scripts/ci-evidence-runner.js` 原样透传失败码并保存耗时、结构化 JSON、日志和 SHA-256；`ci-artifact-inventory.js` 拒绝符号链接并逐文件哈希。`verify:release` 不再重复完整 verify/coverage/performance/UI/ML/gateway。
- 门禁：`npm run test:v63-c1-ci` exit 0；`npm run ci:pr` exit 0（本地 23.9s，build/docs truth/doc-links/IPC/security/P0-D/P0-E 全通过）；未触发 GitHub Actions、nightly runner、真实 Windows 签名或 Authenticode，发布轴继续 No-Go。

**D1（TC63-DOCS-TRUTH）✅ 仓库轴**

- V6.2 方案交付边界已改为“已激活实施后的历史方案与完成边界记录”，明确不重新激活 V6.2，后续新增工作转入 V6.3；`graph_snapshots` 明确为 legacy/dead compatibility，当前图谱版本事实改由活图谱 `GRAPH_REVISION` 工件承载。
- docs-truth 增加 V6.3 D1 机器检查：激活语义冲突、退役表业务读写、四轴状态与 `✅` 不联动现场/发布、当前状态区迁移 head/门禁数字写死、`NO_FIELD_CONCLUSION`/发布 No-Go 伪完成及负向自检夹具。
- 门禁：`npm run test:docs-truth` exit 0（含 D1 自检、34 项状态、19 条源码断言、DDL 196 表/2195 列）；`npm run test:doc-links` exit 0（活跃范围 0 断链）；`git diff --check` exit 0。动态版本、迁移 head、门禁计数和耗时仍只维护在 `docs/CURRENT_BASELINE.md`。
- H1/C1/D1 均只闭合仓库实现/测试轴；运行时可达、现场验收和发布批准轴不因本轮自动改变。未执行 Git commit/push。

### 2026-08-06 · R2 preload 全量收缩与 Q1 集中门收口（Codex 协调线）

- R2 已完成仓库轴：在现有决策中心中，真实 Electron 窗口完成管理员初始化、授权任务/批次选择、manifest/model 过滤、启动、刷新、后台 RUNNING 后重入、取消、重试，以及 O1～O5/C6、收据和审计动作检查；`pageErrors=[]`。`TC63-REACHABILITY` 不依赖测试直调证明页面旅程。
- R2 preload 治理已收口：136 条历史分类全部以 `retiredFromPreload` 记录，当前 `current=0/ledger=136/active=0/retired=136`，无未分类或过期 preload 暴露；后端 handler 暂保留为有 owner/reviewDate 的主进程/兼容测试例外，不把测试引用当作 renderer 消费者。
- 当前 IPC 定向事实：`npm run ipc:contract` exit 0（renderer `581 methods/923 calls`、preload `581`、handlers `720`、backend-only exceptions `142`、preload-only classified `0`）；`node scripts/r2-preload-classification-gate.js --json`、`node test/v63-r2-preload-classification.js`、`node test/rc-preload-governance.js`、`node scripts/ipc-new-handler-gate.js`、`npm run build` 均 exit 0。
- Q1 集中门已完成仓库轴：全部 Q1 domain contract 脚本、关键权限反例、Windows directory-junction/reparse、在线 ML 结构化阻断语义和性能边界均通过；`npm run test:quality-gates` exit 0（136.7s）。既有严格在线 ML 证据 `.ci-evidence/q1-final.evidence.json` 为 `PASSED/GO/ONLINE_ML_VERIFIED`；本次默认完整门中的离线 ML 跳过仍为显式结构化 skip，不伪装为通过。
- 最终集中 `npm run verify` exit 0（565.6s），主回归 `1223 passed / 0 failed / 33 skipped`（共 1256）；跳过项仍受显式离线/能力边界记录约束。`U1`、`M1` 已取得各自仓库完成门，`F1` 继续 `⏸`；逐场景独立重算执行器、真实杀进程恢复、现场验收、签名发布与最终 Go/No-Go 不由本轮仓库门推出。未执行 Git commit/push。

### 2026-08-06 · U1 自动更新正式退役（Codex 协调线）

- 已按项目负责人裁定选择 U1 的**正式退役**路径：删除 `src/services/offline-update-service.ts` 及其服务索引出口，移除 `update:getVersion`、`update:getDisplayVersion`、`update:verify`、`update:apply`、`update:rollback`、`update:listHistory` 的主进程 handler 与 preload 暴露；版本展示迁移为独立的 `app:getDisplayVersion`，不再把版本信息与更新能力混在 `update` 命名空间。
- 设置页已删除文件选择、包验证、应用升级、自动回滚和升级历史操作，改为“版本与安装”只读说明：自动更新正式退役；生产只接受项目负责人批准的 Windows 签名安装包，由部署人员按发布清单执行；应用不下载、校验、解压、应用或自动回滚更新包。历史 `app_update_logs` 表保留为旧数据结构，但运行时不再有写入/读取 API。
- 新增具名门 `test:v63-u1-update-retirement`，并挂入 `test:v63-q1-backup-release-governance` 的质量门；同时更新产品版本静态契约、备份/发布治理领域、报告生成器和通用压缩包反例，防止 update handler、preload、UI 控制器、误导性发布文案或自动更新日志写入回归。
- 定向验证：`npm run build`、`npm run i18n:check`、`npm run ipc:contract`（renderer `577 methods/919 calls`、preload `577`、handlers `715`、backend-only exceptions `141`）、`npm run ipc:reference`（新轨 `528` / 旧轨 `187`）、`node scripts/ipc-new-handler-gate.js`、`node scripts/r2-preload-classification-gate.js`、`node test/v63-r2-preload-classification.js`、`node test/rc-preload-governance.js`、`npm run design:lint`、`npm run test:docs-truth`、`npm run test:doc-links`、`npm run test:ui`（197.2s，14 页中英文，0 失败/0 警告）、`node test/v55-g4-product-version-static.js`、`node test/v63-u1-update-retirement.js`、`node test/v63-q1-backup-release-governance-contract.js` 和 `git diff --check` 均 exit 0；完整 `npm run verify`/`npm run test:quality-gates` 未在本项后重复运行，待与后续 M1 或发布收口集中执行。U1 仅闭合仓库实现/测试轴，不改变运行时独立重算、真实杀进程恢复、现场验收、签名发布和最终 Go/No-Go 边界；未执行 Git commit/push。

### 2026-08-06 · M1 critical 热点增量拆分与不恶化门完成（Codex 协调线）

- 开工先建立 `scripts/m1-maintainability-baseline.json` 和 `npm run test:v63-m1-maintainability` 增量门：fileLines、IPC handlers、Repository prepare 禁止新增或恶化 critical；报告型函数/圈复杂度/页面 DOM/最长 SQL 最差值不得上升；真实 `inline-handler-census` 的 handlers/scripts 必须保持 0。
- 首个具名热点按资源与权限域拆分：新增 `src/main/ipc/graph-catalog.ts`，由三个 registrar 分别承载区域/工段、产品定义/指标、设备类目，继续接收 `graph.edit` 主进程 capability 回调；`src/main/ipc/graph.ts` 的 graph handler 由 **59 降至 44**，15 个既有 channel 名称、参数与鉴权行为保持不变。评分总分仍为 40/E，仅登记存量 debt，不以清零存量冒充完成。
- 完成门：`npm run test:v63-m1-graph-registrar`、`npm run test:v63-m1-maintainability`、`npm run build`、`npm run ipc:contract`、`node scripts/ipc-new-handler-gate.js`、`npm run test:v63-q1-graph-builder`、`npm run test:v62-i1-overlay`、`npm run test:v62-w5-graph-task`、`npm run test:v57-s2d1-access`、`npm run test:ui`（170.6s，中英文各 14 页，0 失败/0 警告）均取得 exit 0；`git diff --check`、docs truth/link 与设计门随后复核通过。完整 `npm run verify`/`npm run test:quality-gates` 未在本项后机械重跑，遵循项目负责人“不做完一项就跑完整门”的裁定。F1 现场、签名发布和最终 Go-No-Go 仍保持 No-Go/待证；未执行 Git commit/push。

### 2026-08-06 · V6.3 独立复核与收口整改（Claude Opus 5 审核线）

项目负责人要求对 V6.3 全量交付做独立审核。本轮为**只读复核 + 三项定向整改**，不领新任务、不改动任何任务的四轴状态。复核范围为 `bc4d03e..HEAD` 的全部差异，逐项核对源码事实与既有完成记录，而非复述完成记录。

**复核结论：实现是实的，收口不完整。** S1 的公开偏好正向 allowlist、S2 的精确 `(module, name)` 反序列化白名单与全部模型恢复路径改走 `safe_joblib_load`、S6 的开关接线/去除吞异常/发起人不得自批/主进程 actor、S4 的服务端字典强校验与授予回收同事务、S5 的训练者自验阻断与查重、R2 页面全部动态插值经 `escapeHtml` 与真实窗口点击旅程、H1/C1/D1 的门均为实质检查而非橡皮图章、覆盖率门只升不降并新增 marker 定位的必覆盖点——这些均逐行核到源码，不属于假完成。

**阻断级问题（本轮已修）**：`.ci-evidence/*.json` 被提交入库，而 `test:v63-q1-performance-boundary` 等门在每次运行时重写其中的运行期字段。于是完整门每跑一次就改动被跟踪文件，被 `scripts/verify-runner.js` 判为 `VERIFY_SOURCE_POLLUTION` 并以退出码 74 硬失败——链内所有门实际都通过，退出码仍不是 0。这意味着此前登记的“最终 `npm run verify` exit 0”在这些证据文件入库后的 commit 上不可复现。

本轮整改（不扩范围，只修上述三项）：

1. **完整门自污染**：`.ci-evidence/` 移出 git 跟踪并加入 `.gitignore`（与既有 `sbom-out/` 同一处理）。正式证据继续由 CI workflow 以 artifact 上传、由 `scripts/ci-artifact-inventory.js` 逐文件哈希，不依赖仓库内副本。
2. **M1 门未通电**：`test:v63-m1-graph-registrar` 与 `test:v63-m1-maintainability` 此前不被任何其他 script 引用，既不在 `verify:body`、`test:quality-gates`，也不在 `verify:nightly`、`ci:pr`——增量门存在但永不自动运行，挡不住任何回归。本轮已接入 `test:quality-gates` 尾部，经 `verify:body` 生效。
3. **O5 影子运行证据未如实标注**：`decision-pipeline-orchestrator.ts` 向 `safetyShieldService.runShadow()` 传入的 `completed=true`、空写通道、零写次数是编排器的结构性静态断言（链路确无 DCS/MES/PLC 写入口），并非任何执行器真实跑完一轮的观测；此前无任何标注，C6 收据据此签封了一次从未发生的 COMPLETED 影子运行。本轮按 O4 既有纪律处理：结论照常给出，来源如实标注为 `shadow_evidence_mode=ORCHESTRATOR_STATIC_ASSERTION`、`independent_shadow_execution=false`、`shadow_evidence_warnings=[INDEPENDENT_SHADOW_EXECUTOR_UNAVAILABLE]`，并纳入 O5 最终内容哈希；`test/v63-r1-pipeline.js` 同步新增四条断言防回归，不让该标注再次成为无门保护的口头承诺。

未纳入本轮范围、改为显式登记的项见 [§10 遗留开放项](#10-v63-收口后的遗留开放项)。本轮不改变 R1～M1 任何任务的仓库轴结论，也不改变运行时可达、现场验收与发布批准三轴；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go，`F1` 继续 `⏸`。未执行 Git commit/push。

---

### 2026-08-06 · O 系列遗留开放项收口（Claude Opus 5 审核线，第二轮）

项目负责人要求把 §10 登记的 O-1～O-6 全部解决。六项均已落地，每项都带反例门，不接受"改了但没门保护"的收口方式。

**O-1 · H6/K2 四轴标注**（文档）
- `docs/V6.2/list.md` 的 H6 与 `docs/V6.0/list.md` 的 K2 已就地补注：两处历史 `✅` 只覆盖仓库实现/测试轴，运行时可达轴未闭合，现场验收与发布批准轴不联动。这正是本清单 §7 列为禁止假完成的那一条，此前一直未落地。

**O-2 · `assertEntityAccess` 通用 admin 直通记账**（`src/main/entity-access-guard.ts`）
- 行为不变：admin 仍然全域直通（收紧它是系统级授权架构变更，不在本项范围）。补的是"直通不留痕"：新增 `nonAdminGrantReason()` 复算"同一 actor 若不是 admin 本次是否仍会放行"，仅在**本来不会放行**时写 `entity_access_admin_bypass`。判据与 S4 的 `assertProductionBatchScopeAccess` 完全一致。
- `assertEntityAccess` 挂在大量只读 IPC 上，逐次写审计会把哈希链审计表变成读放大来源，故同一 `(actor, kind, id, action)` 设 60s 抑制窗口。这是**有损**记账：一条记录代表"该窗口内至少一次"，窗口值写进 `detail_json` 的 `suppressed_repeat_window_ms`，读账人从记录本身即可看出，不靠事后猜。
- 反例进 `test/v63-s4-scope-grant.js`：他人任务上的直通必须留痕并披露窗口、窗口内去重、同实体不同动作各记一笔、`global_authenticated` 与 admin 自有任务不记（不制造噪声）、注入记账失败时直通不得被削弱。

**O-3 · `dataset_snapshot_id` 做实绑定**（`src/services/champion-challenger-service.ts`）
- 新增 `assertDatasetSnapshotBound()`：该哈希必须是**同工艺下已冻结的**数据集快照，即 `model_training_candidates.dataset_sha256`——由 `freezeTrainingCandidate()` 从真实数据集内容算出，调用方无法自选；再按 `startFormalTrainingRun()` 同一纪律重算一次，正文被原地改过即判 `DATASET_SNAPSHOT_HASH_DRIFT` 阻断。
- **对 O-3 登记时判断的更正**：登记时写的"需新增快照登记表与对应迁移"不成立。`model_training_candidates` 本就是全仓数据集冻结的权威入口（`UNIQUE(process_code, dataset_sha256)`、正文不可原地改），另起一张表只会制造第二个事实源。本项因此**未新增迁移**。
- 反例进 `test/v63-s5-validation-run.js`：格式合法但从未冻结的哈希（即 S5 当轮的原漏洞）、冻结在别的工艺下的快照、正文被改过的快照，三者全部被拒；全部绿路径改为经真实 `freezeTrainingCandidate()` 取得快照，不再手造 `sha(seed)`。

**O-4 · 流水线状态迁出可归档审计表**（迁移 `v83` + `src/services/decision-pipeline-orchestrator.ts`）
- 新增 `decision_pipeline_run_events` 追加式台账（不可改、不可删触发器 + 双索引），**不参与归档**；编排器的 `rows()` 改为只读本表，`write()` 把审计行与台账行放进**同一事务**——只写台账会让审计链缺一环，只写审计会让状态在归档后消失，任一半写都是把缺陷换个形式留下。
- 存量库回填：把 `audit_logs` 中既有的流水线事件按序搬入台账，否则本迁移等于一次性作废历史 run。`action_target_uuid` 是后期 ALTER 追加的可选列，按仓库纪律先 `PRAGMA table_info` 探列，缺列则跳过回填，不让迁移在老库上整包回滚。
- `audit_logs` 那一份保持不变，审计链完整性与 90 天冷热分离都不受影响。`archive-maintenance-service.ts` 顶部补了警示：新增功能若要把状态写进 `audit_logs`，必须同时在别处保存一份不参与归档的权威状态——不给归档开豁免口子，一开豁免哈希链的连续前缀语义就没了。
- 反例进 `test/v63-r1-pipeline.js`：跑**真实**的 `archiveOldAuditLogs()`（只在夹具里模拟"过了 200 天"，被测行为没有替身），先断言流水线审计行确已被移出主库（缺陷触发条件成立），再断言状态/收据引用/step receipt 原样可读、幂等键仍命中原 run、`SUPERSEDE_REQUIRED` 保护仍成立、台账本身不可改不可删。

**O-5 · 可维护性评分器内联事件误报**（`scripts/maintainability-score.js`）
- 评分器此前直接在原文匹配 `onclick="`，把注释与文档示例一并计入，报告维度会因为改注释措辞而变化。现改为与权威 `inline-handler-census.js` 同一语义：先剥注释，再用 `(?<![.\w$])` 排除 `el.onchange = fn` 这类 JS 属性赋值。
- 实测：旧写法在 7 个渲染层文件上误报 16 处，修正后为 0，与 census 的权威计数一致。

**O-6 · 语义哈希门可绕过写法**（`scripts/semantic-hash-gate.js`）
- 补一条轻量数据流检测：收集同文件内由 `JSON.stringify` 直接赋值的绑定名，再看 sha256 摘要是否 `update()` 了它们——即 `const body = JSON.stringify(v); createHash('sha256').update(body)` 这一与内联写法语义相同、却不被相邻正则命中的绕过路径。
- **覆盖边界如实声明**（门内注释与运行输出都会打印）：只跟踪**同文件内的直接赋值**，不做跨函数、跨模块、经参数或经成员的传播分析。正确表述是"相邻写法与同文件一次赋值间接写法已被拦截"，不得说成"任意间接写法都已被阻止"。
- 检测扩展后**新暴露 6 处存量站点**，此前不被本门看见。反例已实测：在门外目录构造一处新的间接写法，门 exit 1。
- **首次处置被负责人否决并已重做**：我最初把这 6 处按存量冻结进基线、不改算法，理由是"摘要已写入 `decision_snapshots.raw_input_hash`、外发请求哈希、公式 `ast_sha256` 等已落库/已外发的数据，换算法会让历史行整体失配，必须走显式双验证迁移计划"。项目负责人当场指出该理由不成立——**系统尚未进入生产环境，库里全是种子数据，没有需要保护的历史行**。"必须走双验证迁移计划"在当前阶段是自造门槛。
- 重做结果：7 处摘要全部迁到 `semanticHashRef(domain, value)`，冻结条目随之从基线移除，间接站点计数由 6 归 **0**，总存量由 23 降到 **15**。域与载荷选择如下——载荷是"落库/外发的那串字节"时以该字符串为语义载荷（摘要要对准实际发生的事），无序列化形态时直接交对象走 `canonicalJson`：
  - `outbound.approval-system-sign`（对象）、`econ.calc-snapshot`（`breakdown_json` 字节）、`econ.conversion-formula-ast`（`expression` 字节）、`econ.conversion-formula-input`（有序 `[code,value]` 对）、`outbound.request-payload`（实际发出的字节）、`outbound.decision-raw-input`（实际外发的 `contextJson`）、`outbound.context-envelope-payload`（实际外发的 `json`）、`outbound.c5-derived-context`（裁剪后的包对象）。
  - 顺带修正两处实现缺陷：`requestPayloadHash` 原先截断到 16 位十六进制，截断只为日志好看却让摘要既无法比对也谈不上防篡改，已改为完整引用；`c5PayloadHash` 送进 C5 证据引用契约时必须是裸 64 位十六进制（`isSha256` 不匹配就**静默丢弃**这条派生上下文证据），故取语义引用中的摘要部分喂给它，域分隔仍保留在预映射里。
- 测试同步改为**用同一入口独立复算**而不是照抄实现表达式（照抄只能证明代码等于自己）：`v61-m8-outbound-envelope`（006/012）、`v60-j5-economic-golden`、`v60-j3-economic-traceability` 三处断言更新，均取得 exit 0。
- **剩余 15 处存量已于同日第三轮一并清完**（负责人指示"一块清理掉"）。14 个文件 15 处全部迁移，`LEGACY_DIRECT_BASELINE` **清空为 `{}`**，生产 `createHash` 调用总数由 74 降至 **59**；门 exit 0 且直哈希站点计数为 0。基线为空的含义写入门头注释：不是"全仓不可能再出现直哈希"，而是**没有既存条目可供新写法搭便车**，要新增只能显式加回并写明理由。
  - 承载位置自由 → 存**完整语义引用串**：`task.offline-import-recommendations`、`causal.benefit-evidence`、`reconciliation.evidence-ledger`、`econ.batch-source-evidence`、`econ.batch-price-snapshot`、`handover.template-header-signature`、`historian.mapping-header-signature`、`pack.scaleup-template`、`pack.content`。
  - 承载位置**硬校验裸 64 位十六进制**，或摘要要拼进固定形状的标识 → 新增 `semanticSha256Hex(domain, value)`，取同一预映射的裸摘要：`mapping.header-fingerprint`（列 CHECK `length=64` + 非十六进制字符禁入）、`dxf.commit-payload`（`normalizeSha256()` 抛 `DXF_HANDLE_MISMATCH`）、`handover.ingestion-plan` / `handover.ingestion-commitment`（`SHA256.test()` 判 `FACT_PLAN_HASH_INVALID`）、`econ.result-run-id`（主键形状 `i7-<32hex>`）、`ml.readiness-evidence-snapshot`（ID 形状 `m3:<hex>`）、`cdp.verify-display-fingerprint`（界面短指纹）。该函数的注释明确它**不是绕过语义引用的口子**，只列这三类承载约束。
  - `semanticHashRef` 与 `semanticSha256Hex` 现共用唯一的 `semanticPreimage()`，两者不可能算出不同摘要；O-6 第二轮在 `external-model-call-service` 里那个 `parseSemanticHashRef(semanticHashRef(...))` 的局部绕行也一并收敛到该入口。
  - **两个共用助手按语义拆域**：`batch-economic-accounting` 的 `sha()` 同时算"证据谱系"与"价格快照选型"，`handover-batch-ingestion` 的 `sha256()` 同时算"计划哈希"与"承诺哈希"。无域共用时两者只要载荷字节偶然相同就会撞出同一摘要，现改为域由调用方显式给出。
  - **`recommendation-effectiveness` 是唯一不该用语义引用的一处**：`model_training_candidates.dataset_sha256` 与 `formal-training-run-service` 共用，对方（含 O-3 的 `assertDatasetSnapshotBound`）按 `datasetSha256(dataset_snapshot_json)` 重算比对。写成带前缀的引用串会让重算恒不相等，**直接把本行判成 `DATASET_SNAPSHOT_HASH_DRIFT`**。已改为走同一套 `canonicalizeDatasetSnapshot` + `datasetSha256`，并把落库的 `dataset_snapshot_json` 同步换成规范化 JSON——顺带修掉旧写法的键序依赖（裸 `JSON.stringify` 的键顺序即对象字面量书写顺序）。
  - **`pack.content` 是磁盘交换格式，本轮是有意的破坏性变更**：摘要写在 `.cgpack` 文件里、由 `parsePackFile` 做防篡改校验。19 个随包资源已用 `scripts/build-industry-packs.js`（18 个）与 `npx electron scripts/build-needle-coke-demo-pack.js`（针状焦演示包，需 Electron 从库导出）重新生成并逐个复验通过。**用户自己手上导出的旧 `.cgpack` 会在导入时被判"内容散列不匹配"**——这是明确取舍：旧包响亮失败，不会被静默当成有效包收下。
  - `test/domains/demo-governance-license.js` 的 S113-2 原名为"往返 sha256 校验通过"，实测只断言了摘要形状——**形状对不证明校验有效**。已补真反例：篡改 `payload.graph_nodes` 后 `parsePackFile` 必须抛错，不抛则判失败。

**本轮被动暴露的门设计张力（登记为 O-7，已于同日第四轮根治）**
- O-4 新增迁移使 `src/main/db-migrations.ts` 从 8508 行增至 8601 行，触发 M1 增量门的 `fileLines` critical 恶化断言。该文件是**追加式迁移登记表**，新迁移只能追加进 `VERSIONED_MIGRATIONS`，行数随每个迁移包结构性增长——把它按普通 critical 文件冻结，等于冻结此后所有迁移。
- 首轮处理是权宜：加 `appendOnlyRegistryNote` 允许该条目随落地的迁移包同步上调。**它把判断责任交给了人**——门每次仍会红，靠复核者判断"这次上调是不是迁移引起的"，而这正是最容易被走过场的环节。
- **根治**（O-7 收口）：该文件移出 `critical.fileLines`，改由新的 `appendOnlyRegistries` 段按 **`行数 ÷ 登记项数`** 度量（登记项由 `entryPattern` 从源码实际数出，当前 `8601 行 / 82 项 = 104.9`，基线 `105`）。结构性增长同时抬高分子分母、比值持平；单包臃肿或往文件里塞非迁移内容只抬分子、比值上升即判红。该比值与其余 critical 条目一样**严格只降不升**，不再需要任何人工判断。
- 同时堵掉新口径自身的两个口子：`entryPattern` 匹配不到任何登记项时**响亮失败**（否则"登记成追加式登记表 + 写错正则"就成了绕过整条 `fileLines` 判定的静默通道）；声明的文件不存在时同样判红。
- **反例门** `test/v63-m1-maintainability-metric.js`（7/7，已接入 `test:quality-gates`）用合成登记表驱动真实门脚本，证明四件事：结构性增长不红、单包臃肿必红、非迁移内容膨胀必红、正则写错必红。为此给门加了 `M1_GATE_BASELINE` / `M1_GATE_REGISTRY_ROOT` 两个仅测试用的覆盖点——没有它们就只能靠临时改真实基线来验证门会不会红，而那正是最容易把门改瘫还没人发现的做法。
- **残余边界（如实记录，不得表述为"本度量不可能被规避"）**：追加一个极小的迁移包会小幅拉低比值，等于预存额度。这需要一个带测试的真实迁移包，代价高、收益约一个平均包的行数，故接受。

**O-7 的另一条路也已走完：`db-migrations.ts` 按版本拆模块**（同日第五轮，负责人指示）

- 收口 O-7 时明确记过"本项只改度量口径，该文件仍是 8601 行单文件，按版本拆模块未做"。现已补做：**8601 行 → 285 行**（运行器），迁移内容拆到 `src/main/migrations/` 下 88 个模块。
- 结构：`vNNN.ts`（一个版本一个模块，含该版本 DDL、条件逻辑、校验器与反向 SQL，82 个）· `registry.ts`（唯一汇总入口）· `types.ts`（跨版本类型与 `MigrationError`）· `helpers.ts`（被两个及以上版本用到的结构校验助手）· `settings.ts`（v3 与运行器共用的 advisory 标记）· `legacy-baseline.ts`（已冻结的 v0→v1 基线）· `retired-noncore.ts`（v43 退役表工具）。
- **`registry.ts` 加载时断言版本连续递增**：新建了 `vNNN.ts` 却忘了登记，或版本缺号/重复/乱序，都会在模块加载时当场抛错，而不是等到升级用户库时才暴露。
- `settings.ts` 是为**打破环**而拆的：v3 迁移写 advisory 标记、运行器的迁移后校验读同一标记，若留在运行器里就形成"运行器 → registry → vNNN → 运行器"的循环依赖，而这个环恰好会让 `LATEST_MIGRATION_VERSION` 在特定加载顺序下变成 `undefined`——属于只在打包态才炸的那类问题。
- 拆分前后**跨版本依赖只有一处**（v55 复用 v53/v54 的结构校验器），拆开后它从"藏在同文件里的隐式耦合"变成文件头的显式 import。各模块头注已同步改写，不再声称"不得引用其他版本"。
- **等价性证明不止于"测试都过了"**：拆分前后分别从空库跑到 head，`sqlite_master` 全量 DDL 规范化后取哈希，两次完全相同（`ec4e267d…9516e9`，598 个对象，`user_version=83`）。这证明的是**结果结构逐字节一致**，而不只是"没触发已有断言"。另 `test:v62-v1-db` 7/7（含 v82/v83 正反迁移）。
- **三处门禁脚本按单文件名读迁移源，必须同步改为目录感知**，否则拆分会静默削弱它们：`docs-truth-check.js` 的 DDL 事实源（漏掉即表/列大幅缩水，报错方向指反；改后仍为 **197 表 / 2202 列**，与拆分前一字不差）与 `migrationVersions()`（漏掉即所有 `docs-truth:migration=N` 断言恒失败）、退役表 `graph_snapshots` 的迁移豁免；`user-facing-task-code-check.js` 扫描的迁移抛错文案。
- M1 基线的追加式登记表口径随之改指 `registry.ts`（`189 行 / 82 项 = 2.3`，基线 `3`）——正好守住"registry 只做汇总"这条边界：追加迁移比值持平，任何人把迁移体写回 registry 都会让比值立刻飙升。`db-migrations.ts` 就此**完全退出 critical 文件清单**，critical 文件由 4 个降到 3 个。反例门相应加固为 8/8（新增：真实基线里追加式登记表不得同时出现在 `critical.fileLines`；声明的 `entryPattern` 必须能在真实源码上数出与基线相当的登记项，正则与实现不得脱节）。
- **残余**：`migrations/` 目录合计 9352 行，比原先的 8600 行多约 750 行，全部是 88 个文件各自的模块头注与 import。这是拆分的固有成本，不是新增逻辑。

本轮迁移 head 由 `v82` 升至 `v83`。同样不改变任何任务的运行时可达、现场验收与发布批准轴：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go，`F1` 继续 `⏸`。未执行 Git commit/push。

---

## 10. V6.3 收口后的遗留开放项

由独立复核登记（2026-08-06，Claude Opus 5），O-1～O-6 已于同日第二轮全部收口，O-6 的存量清零于第三轮完成；O-7 为收口过程中新暴露，已于第四轮根治（记录见 §9「O 系列遗留开放项收口」）。**本节现已无开放项**——但见表下「收口后仍然成立的边界」，那些是必须继续如实表述的事实，不是已解决的问题。本节保留原始事实与处置，供后续复核对照——**不删除历史条目**，只标注处置结果。

| 编号 | 来源 | 事实 | 处置 | 状态 |
|---|---|---|---|---|
| O-1 | §4 S5、§7 | H6、K2 的历史 `✅` 四轴标注始终未修正，`docs/V6.2/list.md` 在 V6.3 全程未被修改。§7 已把“只补 `model_validation_runs` 写入口却不同步修正 H6/K2 历史 `✅` 与四轴状态”列为禁止的假完成，当时正处于该状态 | 在 V6.2/V6.0 归档清单中为 H6、K2 补“运行时可达轴未闭合”标注 | ✅ 已修（2026-08-06，两处就地补注） |
| O-2 | §9 S4 完成记录 | `src/main/entity-access-guard.ts` 的 `assertEntityAccess` 通用 admin 早退分支无记账；S4 只覆盖了 `assertProductionBatchScopeAccess` 一处，其余实体种类的 admin 直通不留痕 | 按 S4 同一模式补记账，或显式裁定不记并写明理由 | ✅ 已修（`entity_access_admin_bypass`，判据与 S4 一致，60s 抑制窗口在记录中显式披露；反例在 `test/v63-s4-scope-grant.js`） |
| O-3 | §9 S5 完成记录 | `dataset_snapshot_id` 是名义绑定：只校验 64 位十六进制格式，未与真实数据集字节二次核验，手打即可通过 | 原判“需新增快照登记表与对应迁移”**已更正**：`model_training_candidates` 即既有权威登记表，不新建第二事实源 | ✅ 已修（绑定到已冻结候选 + 重算哈希漂移阻断；反例在 `test/v63-s5-validation-run.js`，本项未新增迁移） |
| O-4 | 独立复核新发现 | `DecisionPipelineOrchestrator` 的运行状态、幂等台账与 step receipt 唯一存放在主库 `audit_logs`，且编排器只读主库；`archive-maintenance-service.archiveOldAuditLogs()` 会把 90 天前的审计行搬入 `archive.db` 并从主库删除。归档后同一 manifest 与幂等键会被判为全新请求，`SUPERSEDE_REQUIRED` 保护与历史 run 读取一并失效。C6 收据存放于 `decision_proof_receipts` 真表，不受影响 | 把流水线状态迁出可归档的审计表（不给归档开豁免口子） | ✅ 已修（迁移 `v83` 新增追加式 `decision_pipeline_run_events`，审计与台账同事务写入、含存量回填；反例跑真实归档服务，在 `test/v63-r1-pipeline.js`） |
| O-5 | §8 补充裁定 | 可维护性评分器把注释计入 inline event 的误报未修正。`npm run test:v63-m1-maintainability` 以真实 `inline-handler-census` 计数规避了该误报，故门可信，但评分器报告本身会误报 | 按原定 P2 修正评分器，或在报告中标注该维度不可作为事实 | ✅ 已修（复用 census 的剥注释 + 属性赋值排除语义；实测误报 16→0，与 census 一致） |
| O-6 | 独立复核新发现 | `scripts/semantic-hash-gate.js` 的直哈希检测要求 `createHash('sha256')` 与 `.update(JSON.stringify(` 在有限字符距离内相邻；先把 `JSON.stringify` 结果存入变量再哈希即可绕过 | 扩展检测；扩展前不得把它表述为“新增结构化直哈希已被完全阻止” | ✅ 已修（补同文件一次赋值间接写法；**存量直哈希已全部清零**：第二轮迁 7 处使间接站点 6→0、总量 23→15，第三轮按负责人指示"一块清理掉"迁完剩余 15 处，基线清空为 `{}`，生产 `createHash` 74→59。**覆盖边界仍有限**：跨函数/跨模块传播未分析，门内注释与输出如实打印） |
| O-7 | 本轮 O-4 落地时暴露 | M1 增量门把 `src/main/db-migrations.ts` 当作普通 critical 文件冻结行数，而它是追加式迁移登记表，每个迁移包都会使其结构性增长；门因此会在**每次新增迁移时**报 critical 恶化 | 需要区分「追加式登记表的结构性增长」与「真实可维护性恶化」，例如按登记表条目数而非文件行数度量，或把迁移包拆成按版本的独立模块 | ✅ 已修（改按**行数 ÷ 登记项数**摊薄度量，比值与其余 critical 条目同样只降不升，取消人工判断环节；反例门 `test:v63-m1-maintainability-metric` 7/7 已接入 `test:quality-gates`） |

**收口后仍然成立的边界**（不是开放项，是必须继续如实表述的事实）：

- O-6 的门只覆盖相邻写法与同文件一次赋值间接写法。要做实任意间接写法需 AST + 作用域分析，属独立任务；在此之前不得表述为“任意绕过已被阻止”。
- 存量直哈希已清零（`LEGACY_DIRECT_BASELINE = {}`），但这**只等于"没有既存条目可搭便车"**，不等于全仓不可能再出现直哈希——本门的检测覆盖边界（上一条）没有因此扩大。
- `semanticSha256Hex` 取裸摘要的 9 处，其域分隔只存在于哈希预映射里、**不出现在取值形态上**。这些字段单看是一串普通十六进制，读值的人无法自证它算的是什么；能自证的只有存完整引用串的那 9 处。
- `.cgpack` 是磁盘交换格式，`pack.content` 换算法即**破坏格式兼容**。随包 19 个资源已重新生成，但用户此前自行导出的旧包会在导入时失败。这是有意取舍，不是遗漏。
- O-2 的记账带 60s 抑制窗口，是有损记账；一条记录代表“该窗口内至少一次”，不代表精确次数。
- O-1 补注的是四轴标注，H6/K2 的运行时可达轴本身**仍未闭合**——标注属实不等于问题已解决。
- O-7 的摊薄度量可被"追加一个极小迁移包"小幅预存额度，只是代价高于收益，不是不可能。
- ~~O-7 只解决了度量口径，按版本拆模块没走~~ → 已于同日第五轮补做（见 §9）。现存事实：`db-migrations.ts` 285 行，迁移在 `src/main/migrations/` 88 个模块中，`migrations/` 合计 9352 行，比拆分前多约 750 行的模块头注与 import。
- 拆分只改变了**代码组织**，没有改变任何一条 SQL 或迁移逻辑——DDL 结果指纹逐字节相同。"文件好读了"不等于"迁移更正确了"。

登记纪律：本节各项只能由实际修复或项目负责人的显式裁定移除，不得因某一任务标记 `✅` 而自动清除。
