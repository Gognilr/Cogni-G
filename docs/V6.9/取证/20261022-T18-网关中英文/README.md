# T18 网关中英文（2026-10-23）

## 专项及反例索引

实现文件：CdpGateway/src/renderer/i18n.js、locales/en.json、main/gateway-locale.ts、main/index.ts/preload.ts、renderer/index.html/app.js。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t6-t15-t16-t18-t19.log`（原始日志未随此快照入库；[退出码回执](green-t6-t15-t16-t18-t19.exit)），数字exit0。
- 回退 `red-t18.log`（原始日志未随此快照入库；[退出码回执](red-t18.exit)），数字exit1；必须命中：`T18_ENGLISH_VISIBLE_TEXT_NO_CHINESE`。



每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
