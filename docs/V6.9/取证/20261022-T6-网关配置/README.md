# T6 网关配置（2026-10-23）

## 专项及反例索引

实现文件：CdpGateway/src/renderer/app.js、inline-handler-census.js。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t6-t15-t16-t18-t19.log`（原始日志未随此快照入库；[退出码回执](green-t6-t15-t16-t18-t19.exit)），数字exit0。
- 恢复后专项 `green-inline-census.log`（原始日志未随此快照入库；[退出码回执](green-inline-census.exit)），数字exit0。
- 回退 `red-t6-delete.log`（原始日志未随此快照入库；[退出码回执](red-t6-delete.exit)），数字exit1；必须命中：`T6_DELETE_LEAVES_ONE_MODEL`。
- 回退 `red-t6-duplicate.log`（原始日志未随此快照入库；[退出码回执](red-t6-duplicate.exit)），数字exit1；必须命中：`T6_DUPLICATE_SAVE_UPDATES_EXISTING`。
- 回退 `red-t6census.log`（原始日志未随此快照入库；[退出码回执](red-t6census.exit)），数字exit1；必须命中：`CdpGateway/src/renderer/index.html`、`内联处理器回潮`。



每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
