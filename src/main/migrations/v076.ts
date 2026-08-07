/**
 * 迁移 v76：V6.2 I4：稳态/产品/工况必需字段与对齐策略
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireIndex } from './helpers';

/**
 * v76 · V6.2 I4。
 *
 * 稳态必需字段不能继续只靠全局 is_steady_required 表达：同一工艺的不同产品
 * 和运行工况可能需要不同的判稳字段，同时多速率/标签时滞也必须冻结为配置事实。
 * 不在迁移中猜任何现场值；空表表示尚未配置，服务端会显式降级或阻断。
 */
function migrateV76SteadyAlignment(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS steady_state_requirement_profiles (
    profile_id              TEXT PRIMARY KEY,
    process_code            TEXT NOT NULL,
    product_field_code      TEXT NOT NULL DEFAULT '',
    operating_condition_key TEXT NOT NULL DEFAULT 'DEFAULT',
    required_fields_json    TEXT NOT NULL,
    multi_rate_policy_json  TEXT NOT NULL DEFAULT '{}',
    lag_policy_json         TEXT NOT NULL DEFAULT '{}',
    feature_schema_hash     TEXT NOT NULL,
    policy_sha256           TEXT NOT NULL,
    enabled                 INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    created_at              TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(process_code, product_field_code, operating_condition_key)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_steady_requirement_process ON steady_state_requirement_profiles(process_code, enabled)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_steady_requirement_product ON steady_state_requirement_profiles(product_field_code, operating_condition_key, enabled)');
  verifyV76SteadyAlignment(db);
}

export function verifyV76SteadyAlignment(db: Database.Database): void {
  const context = '[v76]';
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='steady_state_requirement_profiles'").get();
  if (!table) throw new MigrationError(`${context} steady_state_requirement_profiles 缺失`);
  const columns = new Set((db.prepare('PRAGMA table_info(steady_state_requirement_profiles)').all() as Array<{ name: string }>).map(row => row.name));
  for (const column of [
    'profile_id', 'process_code', 'product_field_code', 'operating_condition_key',
    'required_fields_json', 'multi_rate_policy_json', 'lag_policy_json',
    'feature_schema_hash', 'policy_sha256', 'enabled', 'created_at', 'updated_at',
  ]) {
    if (!columns.has(column)) throw new MigrationError(`${context} steady_state_requirement_profiles 缺列 ${column}`);
  }
  requireIndex(db, context, 'steady_state_requirement_profiles', 'idx_steady_requirement_process');
  requireIndex(db, context, 'steady_state_requirement_profiles', 'idx_steady_requirement_product');
  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM steady_state_requirement_profiles
    WHERE trim(profile_id)='' OR trim(process_code)='' OR trim(required_fields_json)=''
       OR length(policy_sha256) <> 64`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError(`${context} 存在空 profile 或非法 policy_sha256`);
}

/** 供 I4 专项验证最小结构、自足迁移与反向重迁。 */
export function migrateV76ForTest(db: Database.Database): void {
  migrateV76SteadyAlignment(db);
}

export const V76_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_steady_requirement_product;
  DROP INDEX IF EXISTS idx_steady_requirement_process;
  DROP TABLE IF EXISTS steady_state_requirement_profiles;
`;

export const migration: VersionedMigration = {
  version: 76,
  label: 'V6.2 I4：稳态/产品/工况必需字段与对齐策略',
  statements: [],
  run: migrateV76SteadyAlignment,
};
