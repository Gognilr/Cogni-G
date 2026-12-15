# T20 回执时间（2026-10-23）

## 专项及反例索引

实现文件：renderer/app.js 和 UTC 展示普查中列明的 renderer 页面，见 utc-display-survey.json。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t14-t17-t20-t23.log`（原始日志未随此快照入库；[退出码回执](green-t14-t17-t20-t23.exit)），数字exit0。
- 恢复后专项 `green-t20-census.log`（原始日志未随此快照入库；[退出码回执](green-t20-census.exit)），数字exit0。
- 回退 `red-t20.log`（原始日志未随此快照入库；[退出码回执](red-t20.exit)），数字exit1；必须命中：`T20_SQLITE_UTC_EXPLICIT_ZONE`。

SQLite系统元数据入口显式补UTC的Z，再复用本地日期偏好；业务采样wall-clock不改。额外17个既有formatDate元数据出口按AST只替换函数名；见utc-display-survey.json。预测台账真实行函数及完整按钮普查覆盖此前拼接笔误。

每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
