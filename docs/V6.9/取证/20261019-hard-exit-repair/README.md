# 三条测试门 hard-exit 修复取证（2026-10-19）

依据 Claude 复核结论 #6 / J71 E1c，本批只改三条测试门的退出路径；未改产品源码、package、清单或 dist。原业务断言均保留。

| 门 | 正常运行 | 具名场景 | 失败验证 | 失败断言 |
|---|---:|---:|---:|---|
| G8 task/training readers | exit 0；静态 5/5、动态 3/3 | `G8_TASK_CANONICAL_FACTS_AND_FIELD_SCOPED_SOURCES`、`G8_TRAINING_READER_CORRECTED_SOURCE_EXCLUSION`、`G8_READINESS_CANONICAL_SOURCE_AWARE_COUNT` | exit 1 | scratch runner 将 task purpose 改为 `broken`，在 `G8_TASK_READS_CANONICAL_WINDOW` 失败 |
| I4 production conflicts | exit 0；6/6 | 含冲突双回执冻结、冲突摘要、affected-task 映射、detail banner、快照不变及生命周期摘要 | exit 1 | `I4_PRODUCTION_CONFLICT_MUTATION=serialization`，在 hash-valid frozen conflict 的 STALE 摘要断言失败 |
| U3 scaleup E2E | exit 0 | 7 个具名 UI/IPC/DB 断言通过；本地合成 HTTP endpoint 收到 1 次请求 | exit 1 | scratch Module._compile runner 让 `assertNamed` 抛出 `U3_HARD_EXIT_NEGATIVE_ASSERTION`，由主流程 catch 硬退出 |

失败场景是实际子进程退出码，不是静态扫描结果。U3 只证明测试断言异常路径能以 exit 1 收尾；本地合成 endpoint 不代表真实模型/供应商证据。TEMP/TMP 均指向 `E:\CogniG-scratch\20261019-hard-exit-repair\` 下本批目录；U3 原门还将其结果/截图输出至既有 scratch 路径，原运行前已把旧结果复制到 scratch 的 `u3-prior-artifacts`，本目录保存的是本次运行结果。

未运行 npm、build 或 npm test。完整 verify 由主代理统一执行。