# N3：unpacked 安装包静态核验与首次启动收据

状态：部分证据，不能将 N3 标为完成。此收据覆盖 unpacked 包内容与隔离 userData 首次启动；尚未创建人工管理员，也未完成 F0–F4 文件预览/导入、NSIS 安装态或真实许可证导入旅程。

- 包目录：`E:\CogniG-scratch\v69-fieldtest-20261019-package\win-unpacked`，可执行文件 `CogniG.exe`。
- 静态核验：`static-check-final.exit=0`。app.asar 中 1,206 个 dist 运行文件、86 个 renderer 文件与当前源码构建匹配；必需运行文件哈希已记录在 `package-verification.json`。sidecar staged/package 均为 6,396 文件，树哈希相同：`E0AF835C73E667F628ACF055A8EA6DE572B23143E62E92B2E9A31E0A320BE6CE`。
- 包内无 seed DB。ML 模型目录在包中缺失且模型文件为 0；启动代码允许可选模型源目录缺失，按空模型状态处理。staging 中的空目录存在。
- 首次启动：`first-run.exit=0`。实际 userData 与隔离目录一致：`E:\CogniG-scratch\v69-fieldtest-20261019-package\first-run-2026-10-19T00-32-58-308Z-28356\userData`，数据库也位于该目录。SQLite 以只读模式核验 runtime profile 为 `PRODUCTION`；业务回执、观测、稳态窗、分析任务均为 0。
- `users` 表的唯一行是 `account_kind=system`（固定系统数据引擎账号，非人类管理员；依据 `src/main/migrations/v109.ts`）。初始化管理员表单仍显示在首屏，本次没有提交表单。
- 全程未注入测试环境开关、许可、模型、API key，也未写业务数据库。截图为真实首屏。
- 边界：这是 unpacked 目录启动，不是 NSIS 安装包复验；未完成许可证导入或全新现场验收；随后导入旅程尚待隔离 scratch 执行。

原始日志、退出码、静态报告与截图随此收据保存。此前静态脚本迭代中的 harness 错误日志保留在 scratch，不视为产品/包失败。
