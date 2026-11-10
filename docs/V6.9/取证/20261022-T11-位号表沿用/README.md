# T11 位号表沿用（2026-10-23）

## 专项及反例索引

实现文件：automatic-mapping-decision-service.ts、automatic-mapping.ts、operator-import-panel.js。各专项文件与真实命名断言见以下日志。

- 恢复后专项 [t11-t12-t21](green-t11-t12-t21.log)，数字exit0。
- 回退 [t11](red-t11.log)，数字exit1；必须命中：`T11_SECOND_FILE_ZERO_REQUIRED_CHOICES`。



每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
