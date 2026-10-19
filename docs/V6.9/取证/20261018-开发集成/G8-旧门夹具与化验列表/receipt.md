# G8 旧门夹具与化验列表复核收据

日期：2026-10-19

本收据保存已存在的 V119 测试运行日志、数字 exit 文件，以及 G2 LIMS 列表迭代回退反例。未在本次任务中重跑测试或 build。

| 门 | 日志结果 | exit |
|---|---:|---:|
| v57-a4-industrial-data-contract | regression passed | 0 |
| v60-g2-lims-production | regression passed | 0 |
| v61-b4-batch-assembly | 7/7 | 0 |
| v61-m6-training-admission | TC61-MLADMIT-001～010，10/10 | 0 |
| v61-p8-lims-rule-reuse | 3/3 | 0 |
| v61-q1-recovery | TC61-RECOVER-001～006，6/6 | 0 |
| v61-q3-full-chain-e2e | 9 条链路 + 7 类反例 | 0 |

G2 的 `listForAlignment` 分页回退反例 exit=1，命名断言为 `LIMS_ALIGNMENT_LIST_SUPPORTS_CANONICAL_NESTED_READ`；对应修复后的 build exit=0，见随附 build 日志/exit。修复后 G2 专项最终日志含 `V6.0 G2 LIMS production entry regression passed`，数字 exit=0。

测试原始日志来自 `E:/CogniG-scratch/v69-v119-test-migrations-20261019/`；build 原始日志来自 `E:/CogniG-scratch/v69-final-20261019/`。`receipt.json` 列出本目录每个证据文件的 SHA-256 与字节数。
