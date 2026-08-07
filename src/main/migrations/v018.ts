/**
 * 迁移 v18：V5.3 X2 经济全表聚合覆盖索引
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 18,
  label: 'V5.3 X2 经济全表聚合覆盖索引',
  statements: [],
  run: (db) => {
    // P2 慢查询的全表 rollup：GROUP BY field_code + AVG(actual_value)。既有 field_code
    // 单列索引仍需回表取得 actual_value；复合索引令该只读聚合走覆盖扫描，SQL/经济口径不变。
    // M4 的最小 v1 夹具不含任务测点表，故仅在真实表已存在时建索引；正常库缺索引仍会抛错回滚。
    const hasMetricValues = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_process_metric_values'"
    ).get();
    if (hasMetricValues) db.exec('CREATE INDEX IF NOT EXISTS idx_task_metric_values_field_value ON task_process_metric_values(field_code, actual_value)');
  },
};
