# T7 调试入口（2026-10-23）

## 专项及反例索引

实现文件：两程序 main/index.ts、packaged-debug-guard.ts、packaged-debug-policy.ts、package.json；打包/变体/原生探针脚本。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t7.log`（原始日志未随此快照入库；[退出码回执](green-t7.exit)），数字exit0。
- 回退 `red-t7.log`（原始日志未随此快照入库；[退出码回执](red-t7.exit)），数字exit1；必须命中：`T7_PACKAGED_DEBUG_REJECTED`。

正式主程序与网关均以隔离userData进行原生弹窗、正常启动及9333无监听检查；不以取证变体冒充正式包。包内fuse及逐文件差异见 ../20261023-T组出包/。负责人已允许取证常量及inspect fuse两处差异。

每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
