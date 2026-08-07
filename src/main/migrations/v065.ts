/**
 * 迁移 v65：V6.1 B5：historian 大批次按时间窗/回执的覆盖索引
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration } from './types';
import { requireIndex } from './helpers';

/**
 * v65（V6.1 B5）：historian 大批次查询索引补位。
 *
 * 基线只有 `idx_hist_field_time(field_code, sampled_at)`。用百万测点实测查询计划后，
 * F-40 的原始判断需要修正——**带 `field_dictionary` JOIN 的时间窗聚合并不退化**：
 * 无统计信息时 SQLite 以 `idx_field_process` 驱动外层，再对每个字段走
 * `idx_hist_field_time` 的范围定位，已是最优形态，不需要再补覆盖索引。
 *
 * 真正没有可用索引的是另外两类（均已实测为全表扫描）：
 *  · 不带字段 JOIN 的纯时间窗探测（如批次组装的过程窗有无样本判定）→ 补 `(sampled_at)`。
 *  · 全部按 `batch_id` 的回执维度查询（计数、导出、删除）→ 补 `(batch_id, sampled_at)`。
 *    `historian_samples.batch_id` 此前只有外键、没有索引。
 *
 * 只补真实缺口、不铺宽覆盖索引：historian_samples 是全库最大表，多余的宽索引等于
 * 复制一份表数据，写入放大和体积代价直接落在大批次导入上。
 *
 * 纯索引迁移：不改表结构、不动任何一行数据，对存量库无损，反向也只是摘索引。
 */
function migrateV65HistorianScaleIndexes(db: Database.Database): void {
  // historian_samples 由 legacy 基线（runLegacyBaseline）建，而基线只在 user_version < v1 时执行。
  // 从最小 v1/v2 存量夹具升级的库根本没有这张表，此时无索引可建，直接 no-op——
  // 不能 loud 失败把整包顶掉。真正跑过基线的库（全新安装与所有现场库）一定有该表，
  // 且基线自身也已带上同名索引，两条路径互为兜底。
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_samples'").get()) {
    return;
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_hist_time ON historian_samples(sampled_at);
    CREATE INDEX IF NOT EXISTS idx_hist_batch_time ON historian_samples(batch_id, sampled_at);
  `);
  verifyV65HistorianScaleIndexes(db);
}

function verifyV65HistorianScaleIndexes(db: Database.Database): void {
  requireIndex(db, '[v65]', 'historian_samples', 'idx_hist_time');
  requireIndex(db, '[v65]', 'historian_samples', 'idx_hist_batch_time');
  // 基线索引必须仍在：B5 只补前导列不同的第二/第三条路径，不替换按字段取序列的既有路径。
  requireIndex(db, '[v65]', 'historian_samples', 'idx_hist_field_time');
}

/** v65 是纯索引包，反向即摘除两条新索引（基线 idx_hist_field_time 保留）。 */
export const V65_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_hist_time;
  DROP INDEX IF EXISTS idx_hist_batch_time;
`;

// ─── v66：观测与回执解耦 + 按工艺必需稳态键 + 批次质量聚合 ────────────────────
//
// 设计（对应 PLAN §8.3-13 与裁定 19）：
//   historian_samples 从「回执拥有观测」改为「canonical observation + 多来源关系 + 冲突版本」。
//   - historian_observations：(field_code, sampled_at) 唯一，承载 canonical 值（首达观测）。
//   - historian_observation_sources：observation_id ↔ batch_id 多来源；同键同值复用并追加来源。
//   - historian_observation_conflicts：同键异值进入冲突队列，人工裁决，禁止 INSERT OR IGNORE 静默吞修订。
//   - field_dictionary.is_steady_required：按工艺必需稳态键（复用既有真相表，不建平行表）。
//
// 批次质量的「受控范围最差等级」**不建视图**：视图依赖的表在反向演练里会被摘除，视图随即变孤儿
//   把迁移链顶掉。该口径的唯一实现在 src/services/batch-quality-summary.ts，服务层与专项共用。
//
// 存量回填：historian_samples 现有行按 (field_code, sampled_at) 去重为 canonical observation，
//   每行生成一条来源关系（batch_id 即原回执）。historian_samples 继续作为「canonical 值 × 首个回执」
//   的兼容投影表（不是视图）由 observation-ingestion-service 同步维护。

export const migration: VersionedMigration = {
  version: 65,
  label: 'V6.1 B5：historian 大批次按时间窗/回执的覆盖索引',
  statements: [],
  run: migrateV65HistorianScaleIndexes,
};
