/**
 * 迁移 v27：V1.1.5.6 P3 放大运行固化快照
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 27,
  label: 'V1.1.5.6 P3 放大运行固化快照',
  statements: [],
  run: (db) => {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_runs'").get();
    if (!table) return;
    const column = db.prepare("SELECT 1 FROM pragma_table_info('scaleup_runs') WHERE name='run_snapshot_json'").get();
    if (!column) db.exec('ALTER TABLE scaleup_runs ADD COLUMN run_snapshot_json TEXT');
  },
};
