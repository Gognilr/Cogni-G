# 工智策当前工程基线

> 本文件是会随源码变化的动态事实单一来源。`AGENTS.md`、`CLAUDE.md` 只引用本文件，不再复制测试数、迁移头、端口或 Electron 版本。`npm run test:docs-truth` 会把下列机器标记与源码、依赖清单逐项比对。

<!-- current-baseline:active-status=docs/V6.1/list.md -->
<!-- current-baseline:migration-head=65 -->
<!-- current-baseline:ml-port=17765 -->
<!-- current-baseline:root-electron=43.2.0 -->
<!-- current-baseline:gateway-electron=43.2.0 -->
<!-- current-baseline:build-node=24.14.1 -->
<!-- current-baseline:build-npm=11.11.0 -->

## 当前事实

| 事实 | 当前值 | 权威来源 |
|---|---|---|
| 唯一活跃任务状态源 | `docs/V6.1/list.md` | 任务领项、完成状态与完成记录 |
| 数据库迁移 head | `v65` | `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS` |
| ML 服务端口 | `17765` | `src/main/bootstrap.ts` 与 `ml/server.py` |
| 主应用 Electron 版本 | `43.2.0`（精确锁定） | 根 `package.json` 与 `package-lock.json` |
| CdpGateway Electron 版本 | `43.2.0`（精确锁定） | `CdpGateway/package.json` 与 `CdpGateway/package-lock.json` |
| 构建 Node / npm 前置 | `24.14.1` / `11.11.0`（精确锁定） | 两项目 `engines`、`.nvmrc`、`.npmrc` 与 lock root metadata |
| 常规完工门 | `npm run verify` | 根 `package.json` |
| 发布门 | `npm run verify:release` | 根 `package.json` |

## 最近一次完整实测

- 源码基点：`main@f9b7ad3` 加 V6.1 P7/P8/T1/T2/R1～R4/M1～M4/UX1 收口工作树（管理员来源治理、DCS/LIMS 统一例外与规则复用、任务模式分流、生产批次 ACL/责任分派、角色闭锁、批次感知训练身份、多维生产就绪与派生指标去重、术语/布局收口）；协调者未执行 commit/push。
- 锁定工具链：Node `24.14.1` / npm `11.11.0`。
- `npm run verify`：主回归 `1228/0/29`，整链 `215.3s`、退出码 0（2026-07-30）；v63 正反迁移、P8/T1/T2/R3/R4/M1/M2/M3/M4 专项、i18n、design lint、IPC 新 handler 门、退出码普查、preload 治理、docs-truth、网关和供应链专项全绿。
- `npm run test:ui`：`167.1s`（冒烟内部计时 `166.3s`），0 失败、0 警告。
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
