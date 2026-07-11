# SQLite 慢查询采样（V5.2 P2）· 2026-07-11

> 由 `electron scripts/slow-query-sample.js` 生成。median-of-K 计时 + EXPLAIN QUERY PLAN 判定，报告模式不阻断。SQL 镜像真实仓储热路径。
> 样本规模：task_process_metric_values ≈ **1,000,002** 行；机器：13th Gen Intel(R) Core(TM) i5-13400 / 32GB / node v18.18.2。

## 行数快照

| 表 | 行数 |
| --- | ---: |
| field_dictionary | 230 |
| analysis_tasks | 100,001 |
| cp_graph_nodes | 20,018 |
| cp_graph_edges | 60,023 |
| task_process_metric_values | 1,000,002 |

## 采样结果（按 median 耗时降序）

| # | 查询 | median(ms) | min/max | 返回行 | 计划 | 判定 |
| ---: | --- | ---: | --- | ---: | --- | :--: |
| 1 | 工艺图谱·子图 BFS CTE（up4/down4 深遍历） | **308.426** | 291.568/322.804 | 1 | `CO-ROUTINE all_node_ids ¦ COMPOUND QUERY ¦ LEFT-MOST SUBQUERY ¦ SCAN CONSTANT ROW ¦ UNION ` | INDEX |
| 2 | 工艺图谱·全量活跃节点加载 | **157.509** | 153.131/166.334 | 20018 | `SEARCH cp_graph_nodes USING INDEX idx_cp_graph_nodes_active (is_active=?)` | INDEX |
| 3 | 经济核算·GROUP BY field_code 聚合（全表 rollup） | **96.319** | 95.727/98.919 | 202 | `SCAN task_process_metric_values USING COVERING INDEX idx_task_metric_values_field_value` | INDEX |
| 4 | 工艺图谱·子图 BFS CTE（up2/down1） | **64.561** | 63.849/65.696 | 1 | `CO-ROUTINE all_node_ids ¦ COMPOUND QUERY ¦ LEFT-MOST SUBQUERY ¦ SCAN CONSTANT ROW ¦ UNION ` | INDEX |
| 5 | 任务列表·深翻页（OFFSET 99951） | **23.932** | 23.415/24.985 | 0 | `SCAN analysis_tasks USING INDEX idx_analysis_tasks_created_at` | INDEX |
| 6 | 任务列表·COUNT（过滤未归档） | **9.947** | 9.825/10.822 | 1 | `SCAN analysis_tasks` | SCAN |
| 7 | 任务列表·多条件过滤（creator+status） | **5.563** | 5.315/5.952 | 50 | `SEARCH analysis_tasks USING INDEX idx_analysis_tasks_creator_uid (creator_user_id=?) ¦ USE` | INDEX |
| 8 | 任务列表·首页 50（ORDER created_at DESC LIMIT 50 OFFSET 0） | **0.515** | 0.508/0.545 | 50 | `SCAN analysis_tasks USING INDEX idx_analysis_tasks_created_at` | INDEX |
| 9 | 任务数据·按 task_id 取全部测点 | **0.095** | 0.094/0.105 | 12 | `SEARCH task_process_metric_values USING INDEX idx_task_metric_values_task_id (task_id=?)` | INDEX |
| 10 | 字段元数据·测点×字典 LEFT JOIN（按 task_id） | **0.03** | 0.029/0.039 | 12 | `SEARCH v USING INDEX idx_task_metric_values_task_id (task_id=?) ¦ SEARCH d USING INDEX sql` | INDEX |

## 判定说明

- **INDEX**：EXPLAIN 命中 SEARCH/USING INDEX，点查/过滤走索引，成本近似 O(log N)。
- **SCAN**：大表全表扫描，成本随行数线性增长，是随规模退化的热点。
- **MIXED**：既有索引段又有扫描/临时表（常见于 GROUP BY / ORDER BY 排序）。

## 结论与建议（先报告不阻断）

- 扫描/排序热点（随规模退化，优先关注）：
  - **任务列表·COUNT（过滤未归档）**（9.947ms，SCAN）
- 通用建议：①任务列表深翻页（大 OFFSET）用 keyset/游标分页替代 OFFSET；②经济核算全表 GROUP BY 若成热点，可加 `(field_code)` 覆盖索引或增量物化；③子图 BFS 深度已由 IPC 层限 [0,5]，from_node/to_node/is_active 索引齐全，主要成本在高扇出图；④listAllNodes 全量返回随节点数增长，前端可分页/按工艺过滤。
- 索引现状：`analysis_tasks`（created_at/task_status/creator_user_id/task_type 均有索引）、`task_process_metric_values`（task_id/stage_id/unit_id/field_code 均有索引）、`cp_graph_edges`（from_node/to_node/is_active）、`cp_graph_nodes`（is_active/process_code）——**点查路径索引覆盖良好，残余成本主要是扫描型聚合与深翻页，非缺索引**。

JSON 原始数据：`docs/V5.2/metrics/perf-slowquery-2026-07-11.json`