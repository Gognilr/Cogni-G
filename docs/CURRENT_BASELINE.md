# 工智策当前工程基线

> 本文件是会随源码变化的动态事实单一来源。`AGENTS.md`、`CLAUDE.md` 只引用本文件，不再复制测试数、迁移头、端口或 Electron 版本。`npm run test:docs-truth` 会把下列机器标记与源码、依赖清单逐项比对。

<!-- current-baseline:active-status=docs/V6.1/list.md -->
<!-- current-baseline:migration-head=68 -->
<!-- current-baseline:ml-port=17765 -->
<!-- current-baseline:root-electron=43.2.0 -->
<!-- current-baseline:gateway-electron=43.2.0 -->
<!-- current-baseline:build-node=24.14.1 -->
<!-- current-baseline:build-npm=11.11.0 -->

## 当前事实

| 事实 | 当前值 | 权威来源 |
|---|---|---|
| 唯一活跃任务状态源 | `docs/V6.1/list.md` | 任务领项、完成状态与完成记录 |
| 数据库迁移 head | `v68` | `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS` |
| ML 服务端口 | `17765` | `src/main/bootstrap.ts` 与 `ml/server.py` |
| 主应用 Electron 版本 | `43.2.0`（精确锁定） | 根 `package.json` 与 `package-lock.json` |
| CdpGateway Electron 版本 | `43.2.0`（精确锁定） | `CdpGateway/package.json` 与 `CdpGateway/package-lock.json` |
| 构建 Node / npm 前置 | `24.14.1` / `11.11.0`（精确锁定） | 两项目 `engines`、`.nvmrc`、`.npmrc` 与 lock root metadata |
| 常规完工门 | `npm run verify` | 根 `package.json` |
| 发布门 | `npm run verify:release` | 根 `package.json` |

## 最近一次完整实测

- 源码基点：`main@e130eb7`（M10 已提交）加 V6.1 M9 收口工作树（稳态窗特征契约 `winfeat.v1` 双端镜像、注册表迁移 v68、三侧特征对齐，以及协调者复核修复的契约漂移边界 fail-closed）；协调者未执行 commit/push。
- 锁定工具链：Node `24.14.1` / npm `11.11.0`。
- `npm run verify`：主回归 `1228/0/29`，退出码 0（2026-07-31）；v68 正反迁移、M9 特征契约专项（TC61-WINFEAT-001～013 JS 侧 + 009～012 Python 运行时，独立进程不计入主回归计数）、M10 证据时间轴专项及既有 V6.1 专项、i18n、design lint、IPC 新 handler 门、退出码普查、preload 治理、docs-truth、网关和供应链专项全绿。
- `npm run test:ui`：`166.6s`，0 失败、0 警告（2026-07-30）。M9/M10 两轮均零渲染层改动，按分级验证未重复长跑。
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
