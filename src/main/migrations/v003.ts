/**
 * 迁移 v3：W3-7 field_code 全局唯一 DB 约束（cp_graph_node_metrics backstop）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { _setMigrationSetting, PENDING_UNIQUE_INDEX_SETTING } from './settings';

export const migration: VersionedMigration = {
  version: 3,
  label: 'W3-7 field_code 全局唯一 DB 约束（cp_graph_node_metrics backstop）',
  statements: [],
  run: (db) => {
    // 铁律#8：field_code 在 cp_graph_node_metrics 中全系统全局唯一（一字段仅绑一节点，
    // 跨工艺同名由 pc__ 命名空间前缀解决）。原表仅 UNIQUE(node_id, field_code)（每节点级）+
    // 非唯一 idx_node_metrics_field，全局唯一此前只靠应用层 graph:bindMetric 阻断式校验。
    // 本迁移把它固化为 DB 层唯一索引 backstop（替换同名非唯一索引，兼顾唯一约束 + field_code 查找）。
    //
    // 存量库若存在历史跨节点重复，必须阻断且整包回滚；不能在唯一约束未成立时推进 user_version。
    const dups = db.prepare(
      `SELECT field_code, COUNT(DISTINCT node_id) AS nodes
       FROM cp_graph_node_metrics
       GROUP BY field_code HAVING COUNT(DISTINCT node_id) > 1`
    ).all() as Array<{ field_code: string; nodes: number }>;
    if (dups.length > 0) {
      throw new MigrationError(
        `[DB Migration v3] field_code 全局唯一性不成立，检测到 ${dups.length} 个跨节点重复：`
        + dups.map(d => `${d.field_code}(${d.nodes} 节点)`).join('、')
        + '。请先解绑重复绑定后重试迁移。'
      );
    }
    db.exec('DROP INDEX IF EXISTS idx_node_metrics_field');
    db.exec('CREATE UNIQUE INDEX idx_node_metrics_field ON cp_graph_node_metrics(field_code)');
    _setMigrationSetting(db, PENDING_UNIQUE_INDEX_SETTING, null); // 索引已建，清除待办标记
  },
};
