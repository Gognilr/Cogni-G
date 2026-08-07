/**
 * 迁移 v61：V6.1 B8 修正：导入冻结回执 operator_user_id 放开为可空（身份底线由 operator_name 承担）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys, requireIndex } from './helpers';

/**
 * v61：把 `historian_import_mapping_receipts.operator_user_id` 放开为可空。
 *
 * 为什么必须改：v60 把该列定为 `NOT NULL`，而 B8 接线又让 `importFile()` 无条件冻结，
 * 于是"导入必须先有登录用户主键"成了硬前置。本仓一直以 `operator_name` 追踪导入人
 * （`data_lineage_records.creator_user_id` 同样可空，注释明写"IPC 层从 currentUser 注入"），
 * v60 凭空把它升为必填，直接打穿 10 余项早于 B8 的核心导入回归，
 * 连真实界面导入也会当场抛错（`ipc/historian.ts` 从未透传用户 id）。
 * 身份仍然可追溯：`operator_name` 保持 NOT NULL，IPC 层注入真实 userId，
 * 服务层直连调用（脚本/回归）记 NULL，不再用 0 / -1 这类含义不明的哨兵冒充用户。
 *
 * 为什么用 DROP + CREATE 而不是建表重建法搬数据：该表由 v60 引入，尚未有任何
 * 生产写入。但"我认为它是空的"不能作为删表依据 —— 因此先断言 `COUNT(*)=0`，
 * 非空即 loud 失败，绝不静默丢数据。
 */
function verifyV61ReceiptOperatorNullable(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info(historian_import_mapping_receipts)")
    .all() as Array<{ name: string; notnull: number }>;
  const operator = cols.find(c => c.name === 'operator_user_id');
  if (!operator) {
    throw new MigrationError('[v61] historian_import_mapping_receipts 缺少 operator_user_id 列');
  }
  if (operator.notnull !== 0) {
    throw new MigrationError('[v61] operator_user_id 仍为 NOT NULL，放开失败');
  }
  const name = cols.find(c => c.name === 'operator_name');
  if (!name || name.notnull !== 1) {
    throw new MigrationError('[v61] operator_name 必须保持 NOT NULL（身份可追溯的底线）');
  }
  requireExactColumns(db, '[v61]', 'historian_import_mapping_receipts', [
    'batch_id', 'idempotency_key', 'request_sha256', 'mapping_scope', 'profile_id',
    'profile_version', 'mapping_revision', 'mapping_snapshot_sha256', 'template_id',
    'template_version', 'mapping_plan_json', 'mapping_plan_sha256', 'auto_apply_count',
    'needs_confirmation_count', 'blocked_count', 'rule_approved_by_user_id',
    'rule_approved_by_name', 'operator_user_id', 'operator_name', 'frozen_at',
  ]);
  requireIndex(db, '[v61]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_revision');
  requireIndex(db, '[v61]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_scope');
  requireForeignKeys(db, '[v61]', 'historian_import_mapping_receipts', [
    { parent: 'historian_import_batches', from: 'batch_id' },
  ]);
  const ddl = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='historian_import_mapping_receipts'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/mapping_scope\s*IN\s*\(\s*'SCOPED'\s*,\s*'LEGACY_UNSCOPED'\s*\)/i.test(ddl)) {
    throw new MigrationError('[v61] 重建后丢失 mapping_scope 枚举约束');
  }
  if (!/LEGACY_UNSCOPED'[\s\S]*profile_id\s+IS\s+NULL/i.test(ddl)) {
    throw new MigrationError('[v61] 重建后丢失作用域守恒 CHECK');
  }
  const orphans = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
  if (orphans.length > 0) {
    throw new MigrationError(`[v61] 重建后 foreign_key_check 命中 ${orphans.length} 条`);
  }
}

function migrateV61ReceiptOperatorNullable(db: Database.Database): void {
  const existing = db.prepare(
    'SELECT COUNT(*) AS n FROM historian_import_mapping_receipts'
  ).get() as { n: number };
  if (existing.n > 0) {
    throw new MigrationError(
      `[v61] historian_import_mapping_receipts 已有 ${existing.n} 行冻结事实，` +
      '不得用 DROP + CREATE 重建；需改用建表重建法搬运后再放开约束'
    );
  }
  db.exec(`
    DROP INDEX IF EXISTS idx_hist_mapping_receipts_revision;
    DROP INDEX IF EXISTS idx_hist_mapping_receipts_scope;
    DROP TABLE historian_import_mapping_receipts;

    CREATE TABLE historian_import_mapping_receipts (
      batch_id INTEGER PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_sha256 TEXT NOT NULL,
      mapping_scope TEXT NOT NULL CHECK(mapping_scope IN ('SCOPED','LEGACY_UNSCOPED')),
      profile_id TEXT,
      profile_version INTEGER,
      mapping_revision INTEGER,
      mapping_snapshot_sha256 TEXT,
      template_id TEXT,
      template_version INTEGER,
      mapping_plan_json TEXT NOT NULL,
      mapping_plan_sha256 TEXT NOT NULL,
      auto_apply_count INTEGER NOT NULL,
      needs_confirmation_count INTEGER NOT NULL,
      blocked_count INTEGER NOT NULL,
      rule_approved_by_user_id INTEGER,
      rule_approved_by_name TEXT,
      -- v61：可空。身份底线由 operator_name 承担；IPC 层注入真实 userId。
      operator_user_id INTEGER,
      operator_name TEXT NOT NULL,
      frozen_at TEXT NOT NULL,
      CHECK(
        (mapping_scope='SCOPED'
          AND profile_id IS NOT NULL AND profile_version IS NOT NULL AND mapping_revision IS NOT NULL)
        OR
        (mapping_scope='LEGACY_UNSCOPED'
          AND profile_id IS NULL AND profile_version IS NULL AND mapping_revision IS NULL)
      ),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_hist_mapping_receipts_revision
      ON historian_import_mapping_receipts(profile_id, profile_version, mapping_revision);
    CREATE INDEX idx_hist_mapping_receipts_scope
      ON historian_import_mapping_receipts(mapping_scope, frozen_at DESC);
  `);
  verifyV61ReceiptOperatorNullable(db);
}

/** v61 反向演练：把回执表还原成 v60 的 `operator_user_id NOT NULL` 形态（同样要求空表）。 */
export const V61_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_hist_mapping_receipts_revision;
  DROP INDEX IF EXISTS idx_hist_mapping_receipts_scope;
  DROP TABLE IF EXISTS historian_import_mapping_receipts;
  CREATE TABLE historian_import_mapping_receipts (
    batch_id INTEGER PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_sha256 TEXT NOT NULL,
    mapping_scope TEXT NOT NULL CHECK(mapping_scope IN ('SCOPED','LEGACY_UNSCOPED')),
    profile_id TEXT,
    profile_version INTEGER,
    mapping_revision INTEGER,
    mapping_snapshot_sha256 TEXT,
    template_id TEXT,
    template_version INTEGER,
    mapping_plan_json TEXT NOT NULL,
    mapping_plan_sha256 TEXT NOT NULL,
    auto_apply_count INTEGER NOT NULL,
    needs_confirmation_count INTEGER NOT NULL,
    blocked_count INTEGER NOT NULL,
    rule_approved_by_user_id INTEGER,
    rule_approved_by_name TEXT,
    operator_user_id INTEGER NOT NULL,
    operator_name TEXT NOT NULL,
    frozen_at TEXT NOT NULL,
    CHECK(
      (mapping_scope='SCOPED'
        AND profile_id IS NOT NULL AND profile_version IS NOT NULL AND mapping_revision IS NOT NULL)
      OR
      (mapping_scope='LEGACY_UNSCOPED'
        AND profile_id IS NULL AND profile_version IS NULL AND mapping_revision IS NULL)
    ),
    FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
  );
  CREATE INDEX idx_hist_mapping_receipts_revision
    ON historian_import_mapping_receipts(profile_id, profile_version, mapping_revision);
  CREATE INDEX idx_hist_mapping_receipts_scope
    ON historian_import_mapping_receipts(mapping_scope, frozen_at DESC);
`;

export const migration: VersionedMigration = {
  version: 61,
  label: 'V6.1 B8 修正：导入冻结回执 operator_user_id 放开为可空（身份底线由 operator_name 承担）',
  statements: [],
  run: migrateV61ReceiptOperatorNullable,
};
