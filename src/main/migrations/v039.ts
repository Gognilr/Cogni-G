/**
 * 迁移 v39：V5.8 R13 审计日志查询索引
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  version: 39,
  label: 'V5.8 R13 审计日志查询索引',
  statements: [],
  run: (db) => {
    // 少数早期/裁剪 fixture 的 audit_logs 尚不含完整审计目标列；不能让纯索引升级
    // 反向 brick 这些库。完整表在建表阶段会补齐，后续启动仍可安全重试建索引。
    const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('audit_logs')").all() as Array<{ name: string }>).map(r => r.name));
    if (columns.has('action_target_type') && columns.has('action_target_id') && columns.has('created_at')) {
      db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_target_time ON audit_logs(action_target_type, action_target_id, created_at)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON audit_logs(created_at)`);
    } else {
      log.warn('[DB Migration v39] audit_logs 为历史裁剪结构，跳过索引；完整 schema 初始化后会补齐');
    }
  },
};
