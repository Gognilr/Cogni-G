# 工智策（Cogni-G）当前工程基线

> 本文件是随源码变化的动态事实单一来源。`AGENTS.md`、`CLAUDE.md` 与 `README.md` 只引用本文件，不重复复制版本号、迁移头、端口或 Electron 版本。`npm run test:docs-truth` 会把下列机器标记与源码、依赖清单逐项比对。

<!-- current-baseline:active-status=docs/ROADMAP.md -->
<!-- current-baseline:migration-head=131 -->
<!-- current-baseline:ml-port=17765 -->
<!-- current-baseline:root-electron=43.2.0 -->
<!-- current-baseline:gateway-electron=43.2.0 -->
<!-- current-baseline:build-node=24.14.1 -->
<!-- current-baseline:build-npm=11.11.0 -->

---

## 当前事实

| 事实 | 当前值 | 权威来源 |
|---|---|---|
| 产品版本 | `1.0.0`（对外展示 `V1.0.0`，主程序与 `CdpGateway` 统一） | `package.json`、`CdpGateway/package.json`、`src/shared/product-version.ts` |
| 唯一活跃任务状态源 | `docs/ROADMAP.md`（历史开发阶段已归档至 Git 标签 `archive/pre-v1.0.0`） | `docs/ROADMAP.md` 与 `docs/DECISIONS.md` |
| 数据库迁移 head | `v131`（SQLite Schema 内部版本，平滑从 `v1` 增量升级，不归零） | `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS` |
| ML 侧车服务端口 | `17765` | `src/main/bootstrap.ts` 与 `ml/server.py` |
| 主应用 Electron 版本 | `43.2.0`（精确锁定） | 根 `package.json` 与 `package-lock.json` |
| CdpGateway Electron 版本 | `43.2.0`（精确锁定） | `CdpGateway/package.json` 与 `CdpGateway/package-lock.json` |
| 构建 Node / npm 前置 | `24.14.1` / `11.11.0`（精确锁定） | 两项目 `engines`、`.nvmrc`、`.npmrc` |
| ML 侧车构建工具链 | Python `3.11.9` x64 / PyInstaller `6.21.0` | `ml/release-toolchain.json` 与 `ml/requirements.lock` |
| 日常提交门 | `npm run verify`（约 3–4 分钟核心防线） | 根 `package.json` |
| 发版前门禁 | `npm run test:ui`、`npm run verify:release` | 根 `package.json` |

---

## `v1.0.0` 候选基线验证收据（2026-12-21）

- **门禁瘦身与全量复验**：完成仓库历史包袱清理与两级门禁重构（`package.json` 脚本 593 → 58，清理历史退役门禁与 24 个旧阶段文档目录，历史完整备份至 Git 标签 `archive/pre-v1.0.0`）。
- **核心门禁数字退出码**：
  - `npm run verify`：**`exit 0`**（涵盖编译、渲染器检查、静态安全、IPC 契约、规则治理、安全 XLSX、外发防泄漏、卸载保护、ML 产物清单、`test:audit-v70`、1,180 主回归、`CdpGateway test`、文档门与运行器自检）；
  - `npm run ci:pr`：**`exit 0`**；
  - `npm run test:ui`：**`exit 0`**；
  - `npm run source:package`、`npm run test:p1-source-package`、`npm run test:v63-q1-windows-reparse-gate`：**均 `exit 0`**。
- **冻结 ML 侧车与隔离冷启**：使用 Python `3.11.9` / PyInstaller `6.21.0` 重编 `ml_server.exe`，经 `scripts/probe-ml-artifact.py` 探针验证通过（`sklearn=true`, `xgboost=true`，无随包模型符合 R14）；打包态 `CogniG.exe` 隔离 `--user-data-dir` 首次冷启自动建库迁移至 `v131`（209 张表），零致命错误。
- **四轴边界**：仓库第一轴已通过；新机器实机装机测试（`REL-3 / REL-4`）、正式签名与 clean-repo `verify:release`（`REL-5`）独立待证；现场验收轴维持 **`NO_FIELD_CONCLUSION`**，发布批准轴维持 **`No-Go`**。
