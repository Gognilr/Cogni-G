# Claude 复核整改收据（2026-10-19）

正式原结论为同级 20261019-Claude复核/复核结论.md：不能完成验收。此目录记录后续实现和验证，不替代非实现者复核。

- 原完整 verify exit 1：golden 夹具工艺未登记，原日志 verify-before-review-fixes.log 保留。质量总链后续 exit 1 停于 K9 缺真实 v114 队列结构，晚段单步续跑仍在进行，不能称完整门通过。
- 主回归 npm-test.log：1175通过、0失败、37跳过、1212总计，npm-test.exit=0。UI test-ui.log：147.0秒、失败0、警告0，test-ui.exit=0；晚段文件回放和仓储抽取在此后发生，仍须冷构建完整验证。
- Node 依赖：四个实际Node业务门 B6/B7/P7/B2 的 final 日志和 exit 均为0；新模块加载门4/4，真实子进程回退带入Electron时 exit1。原 node-load-original-red 保留。
- v117 重入：8/8 exit0；移除重入守卫准确命中 G11_MIGRATION_REENTRY_PRESERVES_EXISTING_FACTS，mutation exit1。P8/G2 夹具真实倒序反退新版schema，原断言保留。
- 经验授权优先：S3/T1 权限门exit0；移除前置认证准确命中 EXPERIENCE_AUTH_PRECEDES_SCHEMA_VALIDATION，mutation exit1。
- P1 仅升级原值夹具，保 NEEDS_ACTION 与计数，5/5 exit0。IPC旧例外门改用真实退役通道task:listArchived，缺理由/过期反例仍在，exit0。test-v57-w1-w2-ipc-contract-original 是误用不存在npm key的启动失败，不作为业务反例。
- 文件证据回放 Q-REVIEW-16：source-green 5/5 exit0；bounds-reverted-red 恢复宿主时区边界后4/5 exit1，准确红 FILE_REPLAY_CANONICAL_WALL_TIME_INDEPENDENT_OF_HOST_TZ。通过Module._compile内存编译当前源码，不改共享dist；正式冷构建另记。
- H14 旧任务无工艺而不能沉淀；登记真实工艺并绑定任务后原十组业务断言10/10 exit0。产品仍拒绝无工艺来源任务。

root-exit-manifest.json / late-root-manifest.json 为此轮日志副本SHA，不把命令输出里的文字退出码当实际进程退出码。test-v69-g8-compact-fixed 为中间变异锚点不匹配，不能当业务反例；后续compact-final-green有实际数字exit0。

其余独立Luna窄任务收据在同级 hard-exit-repair、binding-correction-error-envelope、review-12-14-j14、review-15-w2-replay-fixture-rechecks、development-seed-reader、J15-text-encoding、late-ui-fixtures、S4字段与化验清理、K9队列夹具与M1仓储抽取目录（完整日期前缀）。所有原红保留，最终统一门尚待。

最新冷构建验证见 cold-recheck/：build、file-replay、review-chain、maintainability、npm-test五步均数字exit0；主回归1175/0/37/1212。随后冻结并重跑完整verify，结果待落盘。
