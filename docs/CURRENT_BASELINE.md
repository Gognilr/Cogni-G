# 工智策当前工程基线

> 本文件是会随源码变化的动态事实单一来源。`AGENTS.md`、`CLAUDE.md` 只引用本文件，不再复制测试数、迁移头、端口或 Electron 版本。`npm run test:docs-truth` 会把下列机器标记与源码、依赖清单逐项比对。

<!-- current-baseline:active-status=docs/V6.2/list.md -->
<!-- current-baseline:migration-head=69 -->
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
| 数据库迁移 head | `v69` | `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS` |
| ML 服务端口 | `17765` | `src/main/bootstrap.ts` 与 `ml/server.py` |
| 主应用 Electron 版本 | `43.2.0`（精确锁定） | 根 `package.json` 与 `package-lock.json` |
| CdpGateway Electron 版本 | `43.2.0`（精确锁定） | `CdpGateway/package.json` 与 `CdpGateway/package-lock.json` |
| 构建 Node / npm 前置 | `24.14.1` / `11.11.0`（精确锁定） | 两项目 `engines`、`.nvmrc`、`.npmrc` 与 lock root metadata |
| 常规完工门 | `npm run verify` | 根 `package.json` |
| 发布门 | `npm run verify:release` | 根 `package.json` |

## 最近一次完整实测

- 战线切换：2026-08-01 经项目负责人裁定启动 V6.2（承诺范围为全量 45 项，实施仍按 `docs/V6.2/list.md` §10.3 三切片顺序推进）。G0 只改文档与基线标记；G1 新增 characterization 测试与夹具，未改业务代码、数据库或迁移。
- V6.2 G0/G1 轮次实测（2026-08-01，Node `24.14.1` / npm `11.11.0`）：`npm run verify` 退出码 0；主回归 `1228/0/29`（共计 1257，与 V6.1 收口轮持平——G1 只新增独立进程的专项段，不计入主回归计数）；`npm run test:v62-g1-characterization` 通过；`npm run test:v62-g1-characterization-online` 连续两轮通过（隔离 ML 服务，子进程与临时目录已回收，不进 `verify` 链）；`test:docs-truth`、`test:doc-links`、`test-exit-code-census` 通过。本轮未改渲染层，未重复 `npm run test:ui`。verify 运行期间协调者并发编辑了 `docs/V6.2/PLAN-*.md`，运行器如实报告了 `VERIFY_SOURCE_POLLUTION`（报告-only，未 gate）；该差异是文档编辑而非测试产物污染，文档门已在最终状态下复跑通过。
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

## Electron 43 升级机器契约

- 主应用与 CdpGateway 的 Electron 均精确锁定为 `43.2.0`，`electron-builder` 均精确锁定为 `26.15.3`。
- 两项目在 `postinstall` 先执行 Electron 官方 `install.js` 并校验精确版本、`path.txt` 和可执行文件；主应用随后使用 `@electron/rebuild@4.2.0` 从源码为固定发布目标 `win32/x64` 重建 `better-sqlite3@13.0.1`。
- `npm run test:p0d-electron-runtime` 在 Electron 进程中实际加载原生模块；2026-07-28 本机结果为 Electron `43.2.0`、内置 Node `24.18.0`、ABI modules `148`、better-sqlite3 `13.0.1`。
- `npm run test:p0d-electron-policy` 机器校验两项目 package/lock 版本一致，并阻止 `sandbox`、`contextIsolation`、`nodeIntegration`、preload、CSP、新窗口和导航防护回退。
- 本节只记录可由本机命令复核的工程事实；安装、升级覆盖、卸载与 Windows 10/11 验收仍以交付整改计划的外部验收记录为准。Windows 代码签名不纳入本轮。
