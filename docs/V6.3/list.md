# V6.3 · 全项目安全与产品闭环整改候选清单

> 文档状态：**规划态，尚未激活。**
>
> 当前唯一任务状态源仍是 [`../V6.2/list.md`](../V6.2/list.md)。本文件只有在项目负责人明确切线、A0 通过，并同步更新 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 和仓库入口文档后，才升级为 V6.3 唯一状态源。
>
> 审核事实来源：[`工智策全项目审核报告-源码复核版-2026-08-02.md`](工智策全项目审核报告-源码复核版-2026-08-02.md)。
>
> 本清单不预占迁移号、不虚构测试数量、不自动提交或推送。实施时继续遵守 [`../AI_ENGINEERING_CONTRACT.md`](../AI_ENGINEERING_CONTRACT.md)。

---

## 1. 为什么需要 V6.3

V6.2 已完成仓库测试闭环，但全项目审核确认：

1. `setting:*` 可读取/写入敏感控制面，形成直接权限和密钥边界缺口。
2. 备份恢复允许非 admin，且未验证 ML 工件会进入 `joblib.load`。
3. O2 候选准入未落实 `DECISION_CANDIDATE CREATE` 治理。
4. O1/O2 没有 renderer 消费者，O3/O4/O5/C6 没有唯一运行编排链。
5. 更新包、IPC 生命周期、canonical hash、CI、文档真值、SBOM 和可维护性仍需系统收口。

因此 V6.3 的主题不是再增加孤立算法，而是：**先封住全局安全控制面，再把 V6.2 制品接成可授权、可恢复、可审计、用户可达的产品闭环。**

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

| 轴 | 2026-08-02 状态 |
|---|---|
| 仓库实现/测试 | V6.2 当前门禁通过 |
| 运行时可达 | O1→O2→O3→O4→O5→C6 未闭环，No-Go |
| 现场验收 | `NO_FIELD_CONCLUSION` |
| 发布批准 | P0 未修复，No-Go |

激活后的任务状态标记沿用：`⬜` 未开始、`🔄` 实施中、`✅` 该任务声明的仓库门通过、`⏸` 仓外依赖待证、`🚫` 明确禁止。`✅` 不自动改变其他三个状态轴。

---

## 3. 候选任务总表

| ID | 规划状态 | 优先级 | 任务 | 依赖 | 完成门 |
|---|---|---:|---|---|---|
| A0 | 规划 | P0 | V6.3 激活门与四轴状态源 | 项目负责人明确切线 | TC63-GATE |
| S1 | 规划 | P0 | 设置控制面分区、秘密迁移与密钥轮换 | A0 | TC63-SETTINGS |
| S2 | 规划 | P0 | 备份恢复授权、签名信任链与安全 ML 工件 | A0 | TC63-BACKUP-TRUST |
| S3 | 规划 | P0 | 候选准入治理、权限与审计原子性 | A0 | TC63-CANDIDATE-GOV |
| R1 | 规划 | P0 | 唯一 DecisionPipelineOrchestrator | S3 | TC63-PIPELINE |
| R2 | 规划 | P0 | 决策旅程 UI、IPC 可达性与 preload 收缩 | R1、S1 | TC63-REACHABILITY |
| U1 | 规划 | P1 | 离线更新签名协议或正式退役 | A0、S1 | TC63-UPDATE |
| H1 | 规划 | P1 | 结构化语义哈希收敛与版本化兼容 | A0 | TC63-HASH |
| C1 | 规划 | P1 | 分层 CI 与去重发布证据链 | A0 | TC63-CI |
| D1 | 规划 | P1 | 文档真值、退役事实与四轴状态门 | A0 | TC63-DOCS-TRUTH |
| Q1 | 规划 | P1 | 安全反例、关键覆盖率和 Windows reparse 门 | S1、S2、S3 | TC63-SEC-TEST |
| B1 | 规划 | P1 | root/gateway/ML SBOM、许可证与 provenance | A0 | TC63-SBOM |
| M1 | 规划 | P2 | critical 热点增量拆分与不恶化门 | R1、R2 | TC63-MAINT |
| F1 | 外部待证 | P0/EXT | 真实现场、签名发布与最终 Go/No-Go | 全部必需仓库门 | TC63-RELEASE + FAT/SAT |

说明：

- `规划` 不是 `⬜`；它表示 V6.3 尚未激活，不占用实施状态。
- U1 若裁定正式退役，其完成门应证明入口、文案、preload/handler 和历史误导均已清除，不要求建设自动安装器。
- F1 的现场部分必须保持 `⏸`，直到仓外证据真实到位；不得用测试种子改成 `✅`。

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
- 逐项分类 137 个 preload-only API：`product_ui`、`backend_only`、`tooling`、`deprecated`。
- backend-only 移出 preload；product UI 项登记 owner/review date/页面旅程；到期无消费者硬失败。
- 扩展 critical renderer contract，覆盖 V6.2/V6.3 决策关键路径。

TC63-REACHABILITY 完成条件：核心旅程 UI 实点通过；O1/O2/O3/O4/O5/C6 不再依赖测试直调证明可达；无未分类/过期 preload 暴露。

### U1 · 离线更新签名协议或正式退役

先做 Go/No-Go 决策：

- **建设**：admin + capability、签名 manifest、公钥/发布者、完整 hash、版本单调、通道/架构、安装器 Authenticode、temp TTL、审计和失败清理。
- **退役**：删除/封闭 update apply/rollback preload 与 handler，清理“有效升级包”文案，只保留经批准的人工签名安装流程。

反例门：无签名、错发布者、篡改、文件名伪版本、降级、跨架构、Zip Slip/Bomb、operator 调用、残留暂存。

TC63-UPDATE 完成条件：产品不能把任意 Zip 称为有效升级；若建设，只有可信签名和允许版本路径可进入安装阶段。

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

- 把 S1/S2/S3/U1 的主进程模块纳入关键函数覆盖率。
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

仓库内前置：S1～S3、R1～R2、U1、C1、D1、Q1、B1 的必需门通过；完整 `npm run verify`、coverage、performance、UI、ML/gateway、release packaging exit 0。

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
  ├─ S1 设置控制面 ─┐
  ├─ S2 备份信任链 ├─ Q1 安全反例
  └─ S3 候选治理 ──┘
           └─ R1 决策编排 ── R2 UI/IPC 可达
A0 ─ U1 更新 / H1 哈希 / C1 CI / B1 SBOM
R1+R2 ─ M1 增量拆分
全部必需仓库门 + 真实现场证据 ─ F1 最终 Go/No-Go
```

S1、S2、S3 可在文件所有权无冲突时并行设计，但共享 `system.ts`、auth/capability、preload、测试入口和状态文档必须由协调者串行集成并独立跑完整门。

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

---

## 8. 激活前裁定

- V6.3 方案：**可立项。**
- 当前任务状态：**全部仍为规划态，未开工。**
- 当前正式发布：**No-Go。**
- 当前真实现场结论：**`NO_FIELD_CONCLUSION`。**
- 当前 O7 生产交付：**`FORBIDDEN`。**

项目负责人明确切线后，从 A0 开始；不得跳过 S1/S2/S3 直接做 UI 或新算法。
