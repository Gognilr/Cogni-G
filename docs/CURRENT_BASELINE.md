# 工智策当前工程基线

> 本文件是会随源码变化的动态事实单一来源。`AGENTS.md`、`CLAUDE.md` 只引用本文件，不再复制测试数、迁移头、端口或 Electron 版本。`npm run test:docs-truth` 会把下列机器标记与源码、依赖清单逐项比对。

<!-- current-baseline:active-status=docs/V6.2/list.md -->
<!-- current-baseline:migration-head=74 -->
<!-- current-baseline:ml-port=17765 -->
<!-- current-baseline:root-electron=43.2.0 -->
<!-- current-baseline:gateway-electron=43.2.0 -->
<!-- current-baseline:build-node=24.14.1 -->
<!-- current-baseline:build-npm=11.11.0 -->

## 当前事实

| 事实 | 当前值 | 权威来源 |
|---|---|---|
| 唯一活跃任务状态源 | `docs/V6.2/list.md` | 任务领项、完成状态与完成记录 |
| 上一战线 | `docs/V6.1/list.md`（42/42 ✅，2026-08-01 归档） | 只作前置事实与遗留人工确认项来源，不再领项 |
| 数据库迁移 head | `v74` | `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS` |
| ML 服务端口 | `17765` | `src/main/bootstrap.ts` 与 `ml/server.py` |
| 主应用 Electron 版本 | `43.2.0`（精确锁定） | 根 `package.json` 与 `package-lock.json` |
| CdpGateway Electron 版本 | `43.2.0`（精确锁定） | `CdpGateway/package.json` 与 `CdpGateway/package-lock.json` |
| 构建 Node / npm 前置 | `24.14.1` / `11.11.0`（精确锁定） | 两项目 `engines`、`.nvmrc`、`.npmrc` 与 lock root metadata |
| 常规完工门 | `npm run verify` | 根 `package.json` |
| 发布门 | `npm run verify:release` | 根 `package.json` |

## 最近一次完整实测

- 战线切换：2026-08-01 经项目负责人裁定启动 V6.2（承诺范围为全量 45 项，实施仍按 `docs/V6.2/list.md` §10.3 三切片顺序推进）。G0 只改文档与基线标记；G1 新增 characterization 测试与夹具，未改业务代码、数据库或迁移；G2 新增迁移 v70（字段语义身份层），未改任何既有消费者；G3 新增迁移 v71（工件版本登记与失效传播），并把 `decision_run_manifests` 此前恒为 NULL 的 `graph_sha256`/`rule_set_sha256`/`unit_set_sha256` 三列接上真实版本锚（**历史行不回填**）。
- V6.2 G0～G3 轮次实测（2026-08-01，Node `24.14.1` / npm `11.11.0`）：`npm run verify` 退出码 0；主回归 `1228/0/29`（共计 1257，与 V6.1 收口轮持平——G1/G2/G3 新增的都是独立进程的专项段，不计入主回归计数）；`npm run test:v62-g1-characterization` 通过；`npm run test:v62-g2-semantics` 29 项通过；`npm run test:v62-g3-version` 40 项通过；`npm run test:v62-g1-characterization-online` 连续两轮通过（隔离 ML 服务，子进程与临时目录已回收，**不进** `verify` 链）；v70/v71 正反迁移、v1 fixture 整链升级与最小/空结构库自足性均通过；`test:docs-truth` 通过（34 项任务状态、19 条源码断言，DDL 事实源 `188 表 / 2092 列`）；`test:doc-links` 活跃范围零断链；`test-exit-code-census` 通过。本轮未改渲染层，未重复 `npm run test:ui`。
- V6.2 G4 轮次实测（2026-08-01）：迁移 head 推进到 v72；门 `TC62-GOV` **11/11**、`npm run build`、主回归 `1228/0/29` 及受影响的模型、批次 ACL、配置治理、runtime、remediation、文档、发布供应链和质量专项均 exit 0。最后一次聚合 `npm run verify` 在执行器 `1804.1s` 上限处超时且未取得退出码，故这里**不登记完整门通过**；超时后无本轮 Node 子进程残留。项目负责人已裁定后续普通任务不逐项重复完整门，改为专项+受影响回归+build，完整门集中到高风险切片/发布收口执行；发布 Go/No-Go 仍未满足。
- V6.2 I1 轮次实测（2026-08-01）：图谱叠加改为显式、已授权 `SERVER_DB_FACTS` 快照与逐字段主指标槽，不再按批次猜最新任务/黄金或生成跨量纲节点均值；NULL 工艺节点 fail-closed 排除。门 `TC62-OVERLAY` 后端 **25/25** + UI **8/8**、E5A、G1 characterization v3、R3 ACL、build、i18n、IPC 新通道门、docs-truth、diff check 均 exit 0。按项目负责人裁定未逐项重复完整 `verify`/`test:ui`；完整发布门仍未证明。
- V6.2 I2 轮次实测（2026-08-01）：迁移 head 推进到 v73；`ReconciliationService` 成为正式物料/能量衡算 v2 真源，GraphRAG 只输出 `CONFIGURATION_ADVISORY/NOT_CHECKED`。正式模型使用同表追加 revision、完整定义/哈希重放、独立 `RECONCILIATION_MODEL` ACL 与双人批准；run/审计原子提交，主测点/密度/组成精度按字典单位域传播。门 `TC62-BAL` **18/18**、G4 **11/11**、V6.0 I2 真实引擎回归、`tsc`、build、scoped diff check 均 exit 0；独立 Codex Auto Review 复核的四项阻塞均 CLOSED。按项目负责人裁定未重复完整 `verify`；完整发布门仍未证明。
- 门禁纪律记录（供后续复核者参考）：①G2 首轮门禁用 `npm run verify > log 2>&1; echo "EXIT=$?"` 起后台，回报的 exit 0 实为 `echo` 的退出码，实际主回归为 `1226/2/29`——门禁命令尾部一律不得追加任何命令；②协调者曾在 verify 运行期间并发编辑文档，触发 `VERIFY_SOURCE_POLLUTION`（首次为报告-only，第二次以退出码 `74` 硬失败）；③G3 首轮完整门禁以 `exit=1` 停在 G2 段，根因是 G2 的 `TC62-SEM-026` 把回拨重迁后的期望版本**写死为 70**，v71 落地即红（主回归本身当轮已是 `1228/0/29`）——**回拨 `user_version` 重迁类用例一律不得写死版本号**，改为断言推进到 `LATEST_MIGRATION_VERSION` 并另验目标包产物是否装回。上表登记的 exit 0 来自**全程不修改工作区**的重跑。
- 上一轮源码基点：`main@e130eb7`（M10 已提交）加 V6.1 M9 / M6 / M8 / M11 / R5 / X4 / Q2 / Q3 / Q4 收口工作树；迁移新增 v68（M9 特征契约注册表）与 v69（R5 批次生命周期与交付报告）；协调者未执行 commit/push。
- 锁定工具链：Node `24.14.1` / npm `11.11.0`。
- `npm run verify`：主回归 `1228/0/29`，退出码 0（2026-07-31）；v68/v69 正反迁移，以及 M9（TC61-WINFEAT-001～013 + Python 009～012）、M6（TC61-MLADMIT-001～010）、M8（TC61-OUTBOUND-001～012）、M11（TC61-ACCURACY-001～010）、R5（TC61-BLIFE-001～007）、X4（TC61-DXF-016～022）、Q3 全链 E2E（TC61-E2E-001～008 + 七类反例注入）、M10 各专项（均为独立进程，不计入主回归计数）及既有 V6.1 专项、i18n、design lint、IPC 新 handler 门、退出码普查、preload 治理、docs-truth、文档链接检查（活跃范围零断链）、网关和供应链专项全绿。
- `npm run test:ui`：`168.8s`，**0 失败、0 警告**（2026-07-31，Q2 轮次重跑）；含 Q2 新增的键盘可触发、三档响应式无横向溢出与亮暗主题可读性真实 DOM 断言。M6/M8/M9/M10/M11/R5、X4 与 Q3/Q4 均无渲染层行为改动（X4 的 TC61-DXF-022 只对渲染层源码加断言，未改代码），未重复长跑。
- `npm run test:p0-c-ml-cold-start`：4 项通过。
- `npm run test:v57-q1-online`：冷启动 3/3，隔离在线全链路 `13/0`，测试服务和临时目录已回收。
- `npm run coverage:gate`：整体函数覆盖 `58.09%`，最低线 `50%`，通过。
- `npm run performance:gate`：`100002` 行、10 条查询，最慢 `14.995ms`，通过。
- 本地源码整改门：`Go`。正式生产结论仍取决于产品/现场证据和提交后的源码包一致性检查；Windows 代码签名按项目负责人指示不纳入本轮。

测试计数属于一次门禁的证据，不是源码可静态推导的事实。每次完整门禁后更新本节的命令、计数、退出码与 commit；机器标记由 docs-truth 强制防漂移。

## V6.2 C1 轮次实测（2026-08-01）

- 迁移 head 推进到 `v74`，落地 `production_evidence_snapshots` v2 权威生产证据快照、不可变替代链、四路工件锚、状态/失效传播与审计原子性；`graph_snapshots` 继续保持死表。
- `TC62-SNAPSHOT`、G2 `29/29`、G3 `40/40`、G4 `11/11`、I1 后端 `25/25` + UI `8/8`、I2 `18/18`、主回归 `1228/0/29`、build、IPC contract、exit-code census、docs-truth、doc-links、diff-check 均通过；最终 `npm run verify` exit 0（约 312s）。
- `reconciliation.approveModel` 为主进程批准入口，当前无 renderer 消费者，已由 IPC/服务契约与状态文档覆盖；这不构成 UI 验收。C2 及后续任务仍按 `docs/V6.2/list.md` 依赖顺序推进，发布 Go/No-Go 不因 C1 通过自动成立。

## Electron 43 升级机器契约

- 主应用与 CdpGateway 的 Electron 均精确锁定为 `43.2.0`，`electron-builder` 均精确锁定为 `26.15.3`。
- 两项目在 `postinstall` 先执行 Electron 官方 `install.js` 并校验精确版本、`path.txt` 和可执行文件；主应用随后使用 `@electron/rebuild@4.2.0` 从源码为固定发布目标 `win32/x64` 重建 `better-sqlite3@13.0.1`。
- `npm run test:p0d-electron-runtime` 在 Electron 进程中实际加载原生模块；2026-07-28 本机结果为 Electron `43.2.0`、内置 Node `24.18.0`、ABI modules `148`、better-sqlite3 `13.0.1`。
- `npm run test:p0d-electron-policy` 机器校验两项目 package/lock 版本一致，并阻止 `sandbox`、`contextIsolation`、`nodeIntegration`、preload、CSP、新窗口和导航防护回退。
- 本节只记录可由本机命令复核的工程事实；安装、升级覆盖、卸载与 Windows 10/11 验收仍以交付整改计划的外部验收记录为准。Windows 代码签名不纳入本轮。
