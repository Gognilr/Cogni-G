# I4 生产批次冲突收据

本收据记录专项最终绿门、四个有效 mutation 反例和旧 dist 真实业务红。它不是完整 `verify` 或正式 Opus 门证据。

最终专项：`final-green.log` / `final-green.exit`，exit 0，`I4_PRODUCTION_TASK_CONFLICTS 6/6`。覆盖两回执冲突冻结、发布快照摘要、canonical 与 conflict-only 回执的 affected 查询、任务详情 banner、canonical 来源不变，以及快照在 STALE/REVOKED 生命周期元数据下保持可读。

四个有效 mutation 均 exit 1：捕获 mutation 在 `I4_PRODUCTION_TASK_CONFLICT_SNAPSHOT_FREEZES_BOTH_RECEIPTS` 转红；序列化 mutation 在同一命名断言转红；摘要 mutation 在 `I4_PRODUCTION_TASK_SUMMARY_READS_PUBLISHED_CONFLICT` 转红；affected mutation 在 `I4_PRODUCTION_TASK_MAPPING_AFFECTS_CANONICAL_AND_CONFLICT_ONLY_RECEIPTS` 转红。原始日志和退出码已复制，SHA-256 与 scratch 原件核对一致。

旧 dist 真实 create 红门：日志显示 `I4_PRODUCTION_TASK_CONFLICTS 1/5`，冻结冲突快照、发布摘要、affected receipt、STALE摘要命名断言失败，runner `.exit` 为 1。

无效证据排除：早期 `old-dist-real-create.red.log/.exit` 是 fixture setup 错误；`old-dist-real-create-business.red.log/.exit` 是 grantAccess actor 参数错误；`mutation-summary.log/.exit` 是 mutation harness SyntaxError。三者未形成有效业务反例，原 scratch 路径与理由见 `receipt.json`。

`receipt.json` 列出复制文件来源、退出码和 SHA-256。列表/基线由主代理维护。