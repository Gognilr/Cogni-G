/**
 * 迁移 v60：V6.1 B8：映射版本治理四表（回执冻结、影响审批、安全回灌、例外事实）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys, requireIndex } from './helpers';

/**
 * v60 校验：B8 映射治理四表结构锁定。
 *
 * 列定义与 `test/v61-b8-mapping-revision.js` 的 DDL 逐列一致 —— 该 DDL 是
 * `MappingRevisionService` 已通过 TC61-MAPREV-001~009 验证的语义契约。
 * 本迁移刻意不新增 CHECK 约束：服务层未针对更严格的约束验证过，
 * 迁移期凭空加约束会把"未验证的假设"变成运行期写失败。
 */
function verifyV60MappingGovernance(db: Database.Database): void {
  for (const table of [
    'source_mapping_revision_governance',
    'historian_import_mapping_receipts',
    'historian_mapping_backfill_operations',
    'historian_mapping_exceptions',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      throw new MigrationError(`[v60] 映射治理表缺失：${table}`);
    }
  }
  requireExactColumns(db, '[v60]', 'source_mapping_revision_governance', [
    'profile_id', 'profile_version', 'mapping_revision', 'base_mapping_revision',
    'governance_origin', 'change_summary', 'approval_reason', 'impact_scope_json',
    'impact_scope_sha256', 'approved_by_user_id', 'approved_by_name', 'approved_at',
  ]);
  requireExactColumns(db, '[v60]', 'historian_import_mapping_receipts', [
    'batch_id', 'idempotency_key', 'request_sha256', 'mapping_scope', 'profile_id',
    'profile_version', 'mapping_revision', 'mapping_snapshot_sha256', 'template_id',
    'template_version', 'mapping_plan_json', 'mapping_plan_sha256', 'auto_apply_count',
    'needs_confirmation_count', 'blocked_count', 'rule_approved_by_user_id',
    'rule_approved_by_name', 'operator_user_id', 'operator_name', 'frozen_at',
  ]);
  // 作用域守恒 CHECK 必须真实存在：它是"每次导入都留下可查询冻结事实"的唯一硬保证。
  const receiptsDdl = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='historian_import_mapping_receipts'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/mapping_scope\s*IN\s*\(\s*'SCOPED'\s*,\s*'LEGACY_UNSCOPED'\s*\)/i.test(receiptsDdl)) {
    throw new MigrationError('[v60] historian_import_mapping_receipts 缺少 mapping_scope 枚举约束');
  }
  if (!/LEGACY_UNSCOPED'[\s\S]*profile_id\s+IS\s+NULL/i.test(receiptsDdl)) {
    throw new MigrationError('[v60] historian_import_mapping_receipts 缺少作用域守恒 CHECK');
  }
  requireExactColumns(db, '[v60]', 'historian_mapping_backfill_operations', [
    'operation_id', 'idempotency_key', 'request_sha256', 'profile_id', 'profile_version',
    'mapping_revision', 'mapping_snapshot_sha256', 'selected_receipt_ids_json',
    'selected_receipts_sha256', 'actor_user_id', 'actor_name', 'result_json',
    'result_sha256', 'completed_at',
  ]);
  requireExactColumns(db, '[v60]', 'historian_mapping_exceptions', [
    'exception_id', 'operation_id', 'import_batch_id', 'unmapped_row_id', 'exception_type',
    'conflict_kind', 'raw_tag', 'raw_tag_normalized', 'field_code', 'sampled_at',
    'candidate_value', 'existing_sample_id', 'existing_value', 'source_unit', 'target_unit',
    'evidence_json', 'evidence_sha256', 'status', 'created_by_user_id', 'created_by_name',
    'created_at',
  ]);
  requireForeignKeys(db, '[v60]', 'source_mapping_revision_governance', [
    { parent: 'source_profile_mapping_revisions', from: 'profile_id' },
    { parent: 'source_profile_mapping_revisions', from: 'profile_version' },
    { parent: 'source_profile_mapping_revisions', from: 'mapping_revision' },
  ]);
  requireForeignKeys(db, '[v60]', 'historian_import_mapping_receipts', [
    { parent: 'historian_import_batches', from: 'batch_id' },
  ]);
  requireForeignKeys(db, '[v60]', 'historian_mapping_exceptions', [
    { parent: 'historian_mapping_backfill_operations', from: 'operation_id' },
  ]);
  requireIndex(db, '[v60]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_revision');
  requireIndex(db, '[v60]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_scope');
  requireIndex(db, '[v60]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_batch');
  requireIndex(db, '[v60]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_status');
  const orphans = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
  if (orphans.length > 0) {
    throw new MigrationError(`[v60] 映射治理表建立后 foreign_key_check 命中 ${orphans.length} 条`);
  }
}

/**
 * v60：V6.1 B8 映射版本治理四表。
 *
 * 背景：B8 的 `MappingRevisionService` / `MappingRevisionRepository` 在 v59 期已交付并通过
 * TC61-MAPREV-001~009，但这四张表从未进入迁移链 —— 仓库里
 * `MAPREV_SCHEMA_NOT_READY` 的报错文案本身就写着"v60 映射治理 schema 未就绪"。
 * 结果是专项测试在自建内存库里全绿，真实库里整层治理能力不可用（假绿）。本迁移清偿该欠账。
 *
 * 刻意不加 FK 的两处：
 *  · `historian_mapping_exceptions.unmapped_row_id` —— 回灌成功后暂存行会被删除，
 *    加 FK 会让"保留冲突证据"与"清理已消费暂存行"互相打死；
 *  · `historian_mapping_exceptions.import_batch_id` —— 例外事实需要在回执被撤销后仍可追溯。
 * 两处均与已验证的服务语义一致，不是遗漏。
 */
function migrateV60MappingGovernance(db: Database.Database): void {
  db.exec(`
    CREATE TABLE source_mapping_revision_governance (
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      base_mapping_revision INTEGER NOT NULL,
      governance_origin TEXT NOT NULL,
      change_summary TEXT NOT NULL,
      approval_reason TEXT,
      impact_scope_json TEXT NOT NULL,
      impact_scope_sha256 TEXT NOT NULL,
      approved_by_user_id INTEGER NOT NULL,
      approved_by_name TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      PRIMARY KEY(profile_id, profile_version, mapping_revision),
      FOREIGN KEY(profile_id, profile_version, mapping_revision)
        REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision)
    );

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
      -- 作用域守恒由数据库自己保证，不靠调用方约定：
      -- SCOPED 必须带齐来源档案三元组；LEGACY_UNSCOPED 必须三者皆空。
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

    CREATE TABLE historian_mapping_backfill_operations (
      operation_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_sha256 TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      mapping_snapshot_sha256 TEXT NOT NULL,
      selected_receipt_ids_json TEXT NOT NULL,
      selected_receipts_sha256 TEXT NOT NULL,
      actor_user_id INTEGER NOT NULL,
      actor_name TEXT NOT NULL,
      result_json TEXT NOT NULL,
      result_sha256 TEXT NOT NULL,
      completed_at TEXT NOT NULL
    );

    CREATE TABLE historian_mapping_exceptions (
      exception_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL,
      import_batch_id INTEGER NOT NULL,
      unmapped_row_id INTEGER NOT NULL,
      exception_type TEXT NOT NULL,
      conflict_kind TEXT NOT NULL,
      raw_tag TEXT NOT NULL,
      raw_tag_normalized TEXT NOT NULL,
      field_code TEXT,
      sampled_at TEXT NOT NULL,
      candidate_value REAL NOT NULL,
      existing_sample_id INTEGER,
      existing_value REAL,
      source_unit TEXT,
      target_unit TEXT,
      evidence_json TEXT NOT NULL,
      evidence_sha256 TEXT NOT NULL,
      status TEXT NOT NULL,
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(operation_id, unmapped_row_id, exception_type, conflict_kind),
      FOREIGN KEY(operation_id) REFERENCES historian_mapping_backfill_operations(operation_id)
        DEFERRABLE INITIALLY DEFERRED
    );
    CREATE INDEX idx_hist_mapping_exceptions_batch
      ON historian_mapping_exceptions(import_batch_id, exception_type, status);
    CREATE INDEX idx_hist_mapping_exceptions_status
      ON historian_mapping_exceptions(status, created_at DESC);
  `);
  verifyV60MappingGovernance(db);
}

/** v60 反向演练：按 子表→父表 序摘除映射治理四表，不触碰 v59 来源档案底座。 */
export const V60_REVERSE_SQL = `
  DROP TABLE IF EXISTS historian_mapping_exceptions;
  DROP TABLE IF EXISTS historian_mapping_backfill_operations;
  DROP TABLE IF EXISTS historian_import_mapping_receipts;
  DROP TABLE IF EXISTS source_mapping_revision_governance;
`;

export const migration: VersionedMigration = {
  version: 60,
  label: 'V6.1 B8：映射版本治理四表（回执冻结、影响审批、安全回灌、例外事实）',
  statements: [],
  run: migrateV60MappingGovernance,
};
