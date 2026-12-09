# T12 重复导入（2026-10-23）

## 专项及反例索引

实现文件：duplicate-import-preview.ts、historian-import-service.ts、lims-operator-import-service.ts、operator-import-panel.js。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t11-t12-t21.log`（原始日志未随此快照入库；[退出码回执](green-t11-t12-t21.exit)），数字exit0。
- 恢复后专项 `green-t12-lims.log`（原始日志未随此快照入库；[退出码回执](green-t12-lims.exit)），数字exit0。
- 回退 `red-t12.log`（原始日志未随此快照入库；[退出码回执](red-t12.exit)），数字exit1；必须命中：`T12_DUPLICATE_DETECTED_DURING_PREVIEW`。

完整门揭露重复预览曾绕过服务的databaseProvider，已改为同一提供者。v61-b7-historian-runtime-preview 真实SQLite门新增原回执/原计数返回与不同数据库不串回执断言；该门与真实IPC重复导入门一起验证。初次完整门红态保留在 verify-final.log。

每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
