# V5.2 M4 · 存量库升级演练（2026-08-01）

> 由 `electron scripts/migration-drill.js` 生成。fixture 为运行时最小化 SQLite 库，不提交二进制数据库；需要保留库文件时可加 `--keep --out=test/fixtures/migration-drill/generated`。

- 最新迁移版本：v82
- 工作目录：`C:/Users/ADMINI~1/AppData/Local/Temp/cogni-g-migration-drill-dxQoms`
- 总体结果：通过

| 场景 | 结果 | 迁移前版本 | 迁移后版本 | 关键断言 |
|------|:--:|-----------:|-----------:|----------|
| `clean-v1-to-current` | ✅ | 1 | 82 | v1→current；MOC/DOE 哨兵表、graph_snapshots.prev_sha256、唯一索引均落地 |
| `missing-index-v2` | ✅ | 2 | 82 | v2 缺 idx_node_metrics_field；v3 自动补唯一索引 |
| `duplicate-field-code-v2` | ✅ | 2 | 2 | 重复 field_code 阻断 v3；保留原数据且 user_version 停在 v2 |
| `dry-run-plan` | ✅ | 2 | 2 | getMigrationPlan 仅预览 v3→latest，不改 user_version |

## 后续使用

1. M2/M3 改动迁移执行器后，先跑 `npm run build`。
2. 再跑 `electron scripts/migration-drill.js`，确认四类 fixture 演练仍通过。
3. 若需要人工查看库内容，使用 `--keep --out=test/fixtures/migration-drill/generated` 保留生成库。

JSON 原始结果：`docs/V5.2/metrics/migration-drill-2026-08-01.json`
