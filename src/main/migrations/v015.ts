/**
 * 迁移 v15：V4/V5 整改 O1：四张业务主表补业务单据号 code（PREFIX-YYYYMMDD-NNN）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 15,
  label: 'V4/V5 整改 O1：四张业务主表补业务单据号 code（PREFIX-YYYYMMDD-NNN）',
  statements: [
    // 审查报告 2.3：moc_requests/hazop_studies/sop_documents/doe_campaigns 仅有自增 id，
    // 缺可引用的业务单据号（审批/追溯/外部审计索引键）。本迁移补 code 列 + 唯一索引，
    // 存量行按 created_at 回填 PREFIX-YYYYMMDD-序号（见 run）；新建行由服务层生成器（G8）
    // 按同一 canonical 格式落号——迁移在此定义唯一格式契约，服务层须复用不得另起一套。
    // 唯一索引可与"存量先 NULL 后回填"并存：SQLite 视多个 NULL 为互异。
    `ALTER TABLE moc_requests  ADD COLUMN code TEXT`,
    `ALTER TABLE hazop_studies ADD COLUMN code TEXT`,
    `ALTER TABLE sop_documents ADD COLUMN code TEXT`,
    `ALTER TABLE doe_campaigns ADD COLUMN code TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_moc_requests_code  ON moc_requests(code)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_hazop_studies_code ON hazop_studies(code)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_sop_documents_code ON sop_documents(code)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_doe_campaigns_code ON doe_campaigns(code)`,
  ],
  run: (db) => {
    // 存量回填：PREFIX-YYYYMMDD-NNN（NNN=当日第 N 张，跨天从 001 重置）。
    // 与服务层生成器（G8）共用同一格式——两处一旦分叉即出现两套编号真相源。
    const backfill = (table: string, prefix: string): void => {
      const rows = db.prepare(
        `SELECT id, created_at FROM ${table} WHERE code IS NULL ORDER BY datetime(created_at) ASC, id ASC`
      ).all() as Array<{ id: number; created_at: string | null }>;
      const perDay: Record<string, number> = {};
      const upd = db.prepare(`UPDATE ${table} SET code = ? WHERE id = ?`);
      for (const r of rows) {
        const day = String(r.created_at || '').slice(0, 10).replace(/-/g, '') || '00000000';
        perDay[day] = (perDay[day] || 0) + 1;
        upd.run(`${prefix}-${day}-${String(perDay[day]).padStart(3, '0')}`, r.id);
      }
    };
    backfill('moc_requests', 'MOC');
    backfill('hazop_studies', 'HAZOP');
    backfill('sop_documents', 'SOP');
    backfill('doe_campaigns', 'DOE');
  },
};
