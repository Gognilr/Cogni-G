/**
 * 迁移 v21：V5.3 X1 诊断症状关联字段
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 21,
  label: 'V5.3 X1 诊断症状关联字段',
  statements: [],
  run: (db) => {
    // M4 的极简 v1/v2 演练夹具不含该历史表，跳过即可；真实库若有表但 ALTER 失败仍整包回滚硬停。
    const hasCausalEdges = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='causal_edges'"
    ).get();
    if (hasCausalEdges) {
      // 旧边仅有自由文本标签；保持可空以兼容历史数据，由只读对齐建议辅助人工补齐。
      db.exec('ALTER TABLE causal_edges ADD COLUMN field_code TEXT');
    }
  },
};
