# Q-G8-09 Field-test seed validator

- 仅修改 `scripts/validate-fieldtest-seed-db.cjs` 与 `test/v67-j84-fieldtest-seed-provenance.js`；未改产品 `src`、注册链、package 或 V6.9 状态文档。
- Validator 不再要求已退役 `historian_samples`，要求 schema 至少 v119，并按 canonical observation/source/contribution、回执 origin/pack、窗口工艺/pack/source、完整采用来源与贡献证明校验。
- 工艺校验 fail-closed：窗口两边 process_code 为 NULL/空或不匹配均失败；canonical source/contribution 必须引用非空 process 的登记回执，字段若声明工艺则必须匹配回执。实际 schema 的 FK 只证明字段键存在及回执存在，不约束字段字典 process_code 与导入回执 process_code 的业务一致性，因此 validator 增加该检查。
- `TC67-J84-FIELDTEST-SEED-PROVENANCE`：13 项通过，exit 0。内存编译回退移除窗口 NULL/空工艺校验后，exit 1 且命中 `FIELDTEST_WINDOW_NULL_PROCESS_FAIL_CLOSED`；恢复运行 exit 0。另保留旧 validator 对真实 v119 seed DB 因要求 `historian_samples` 而失败的证据。
- 真实正证来自 `TC65-SEED-ENTRY`：exit 0。由 `initDatabase` 初始化 v119 库后真实执行 seed factory；留存库为 v119、24 raw blocks、6 bindings、600 observations/sources/contributions、6 个 `SYNTHETIC_DEMO` 回执，没有 `historian_samples`。validator 对该库原件仍按设计拒绝活动 runtime profile 和首启审计；在 scratch 克隆中只移除这两项运行态事实后，validator exit 0，规范层证明计数全通过。原 seed 数据库只读检查、未修改。
- 所有归档日志与退出码的 SHA256、两份源码 SHA256、真实 seed DB SHA256 均列于 `receipt.json`。未运行 build、npm test 或完整门。
