# T3 别名（2026-10-23）

## 专项及反例索引

实现文件：outbound-identity-projection.ts、outbound-scrub.ts、legacy-material-aliases.ts、experience-draft-service.ts、closed-loop-service.ts。各专项文件与真实命名断言见以下日志。

- 恢复后专项 [t3](green-t3.log)，数字exit0。
- 回退 [t3goal](red-t3goal.log)，数字exit1；必须命中：`T3_GOAL_TEXT_RESTORED`。
- 回退 [t3draft](red-t3draft.log)，数字exit1；必须命中：`T3_EXPERIENCE_DRAFT_ZERO_ALIASES`。

活动库只读普查：108条经验与4条草稿均零别名；停用N1缺陷存档各保留1条旧污染记录，未修写历史证据。见 readonly-census.json。

每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
