/**
 * 迁移 v59：V6.1 B6：版本化来源档案与作用域精确映射
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys, requireIndex } from './helpers';

export function verifyV59SourceProfiles(db: Database.Database): void {
  for (const table of [
    'source_profiles',
    'source_profile_operations',
    'source_profile_mapping_revisions',
    'source_profile_mappings',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      throw new MigrationError(`[v59] 来源档案表缺失：${table}`);
    }
  }
  requireIndex(db, '[v59]', 'source_profiles', 'ux_source_profiles_one_approved');
  requireIndex(db, '[v59]', 'source_profiles', 'idx_source_profiles_match');
  requireIndex(db, '[v59]', 'source_profiles', 'idx_source_profiles_source');
  requireIndex(db, '[v59]', 'source_profile_mapping_revisions', 'idx_source_mapping_revisions_status');
  requireIndex(db, '[v59]', 'source_profile_mappings', 'idx_source_mappings_exact');
  requireIndex(db, '[v59]', 'source_profile_mappings', 'idx_source_mappings_legacy_assignment');
  requireExactColumns(db, '[v59]', 'source_profile_operations', [
    'idempotency_key', 'operation', 'request_sha256', 'actor_user_id', 'profile_id',
    'profile_version', 'result_revision', 'result_json', 'created_at',
  ]);
  const sourceMappingColumns = (db.prepare('PRAGMA table_info(source_profile_mappings)').all() as Array<{ name: string }>)
    .map(row => row.name);
  const expectedMappingColumns = [
    'mapping_id', 'profile_id', 'profile_version', 'mapping_revision', 'process_code',
    'raw_tag', 'raw_tag_normalized', 'field_code', 'scale_factor', 'offset_value',
    'source_unit', 'target_unit', 'legacy_mapping_id', 'created_at',
  ];
  // v75 在既有 v59 映射行上追加测量来源政策。v59 自己执行时仍要求旧结构，
  // 迁移后终检则要求完整结构；这样老库能逐包前进，也不会把新列当成漂移。
  const hasMeasurementPolicyColumns = sourceMappingColumns.includes('authority_rank')
    && sourceMappingColumns.includes('substitution_order');
  if (hasMeasurementPolicyColumns) expectedMappingColumns.push('authority_rank', 'substitution_order');
  if (sourceMappingColumns.includes('authority_rank') !== sourceMappingColumns.includes('substitution_order')) {
    throw new MigrationError('[v59] source_profile_mappings 权威/替代列未成对出现');
  }
  requireExactColumns(db, '[v59]', 'source_profile_mappings', expectedMappingColumns);
  requireForeignKeys(db, '[v59]', 'source_profile_mappings', [
    { parent: 'source_profile_mapping_revisions', from: 'profile_id' },
    { parent: 'source_profile_mapping_revisions', from: 'profile_version' },
    { parent: 'source_profile_mapping_revisions', from: 'mapping_revision' },
    { parent: 'process_defs', from: 'process_code' },
    { parent: 'field_dictionary', from: 'field_code' },
    { parent: 'historian_tag_mappings', from: 'legacy_mapping_id' },
  ]);
  const approvedIndex = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND name='ux_source_profiles_one_approved'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/UNIQUE[\s\S]+WHERE\s+status\s*=\s*'approved'/i.test(approvedIndex)) {
    throw new MigrationError('[v59] 每个来源档案仅一个 approved 版本的部分唯一索引漂移');
  }
}

function migrateV59SourceProfiles(db: Database.Database): void {
  db.exec(`
    CREATE TABLE source_profiles (
      profile_id TEXT NOT NULL,
      version INTEGER NOT NULL CHECK(version>=1),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
      source_system_code TEXT NOT NULL,
      source_system_name TEXT NOT NULL,
      plant_code TEXT,
      unit_code TEXT,
      process_code TEXT NOT NULL,
      equipment_report_id TEXT,
      file_name_regex TEXT NOT NULL,
      sheet_name TEXT,
      adapter_kind TEXT NOT NULL CHECK(adapter_kind IN ('csv','excel','json','lims')),
      layout TEXT NOT NULL CHECK(layout IN ('wide','long','table')),
      header_row INTEGER NOT NULL CHECK(header_row>=1),
      unit_row INTEGER CHECK(unit_row IS NULL OR (unit_row>=1 AND unit_row<>header_row)),
      header_fingerprint_sha256 TEXT CHECK(
        header_fingerprint_sha256 IS NULL
        OR (length(header_fingerprint_sha256)=64 AND header_fingerprint_sha256 NOT GLOB '*[^0-9a-f]*')
      ),
      default_timezone TEXT NOT NULL,
      quality_code_json TEXT NOT NULL DEFAULT '{}',
      unit_convention_json TEXT NOT NULL DEFAULT '{}',
      applicable_scope TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','disabled')),
      current_mapping_revision INTEGER NOT NULL DEFAULT 0 CHECK(current_mapping_revision>=0),
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      approved_by_user_id INTEGER,
      approved_by_name TEXT,
      approved_at TEXT,
      disabled_by_user_id INTEGER,
      disabled_by_name TEXT,
      disabled_at TEXT,
      first_used_at TEXT,
      last_used_at TEXT,
      hit_count INTEGER NOT NULL DEFAULT 0 CHECK(hit_count>=0),
      last_failure_code TEXT,
      last_failure_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(profile_id, version),
      FOREIGN KEY(process_code) REFERENCES process_defs(process_code)
    );
    CREATE UNIQUE INDEX ux_source_profiles_one_approved
      ON source_profiles(profile_id) WHERE status='approved';
    CREATE INDEX idx_source_profiles_match
      ON source_profiles(status, process_code, adapter_kind, layout);
    CREATE INDEX idx_source_profiles_source
      ON source_profiles(source_system_code, plant_code, unit_code, process_code);

    CREATE TABLE source_profile_operations (
      idempotency_key TEXT PRIMARY KEY,
      operation TEXT NOT NULL CHECK(operation IN ('SAVE_DRAFT','PUBLISH','DISABLE','PUBLISH_MAPPING')),
      request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
      actor_user_id INTEGER NOT NULL,
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      result_revision INTEGER NOT NULL CHECK(result_revision>=1),
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version)
    );

    CREATE TABLE source_profile_mapping_revisions (
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL CHECK(mapping_revision>=1),
      status TEXT NOT NULL CHECK(status IN ('approved','disabled')),
      snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),
      mapping_count INTEGER NOT NULL CHECK(mapping_count>=1),
      approved_by_user_id INTEGER NOT NULL,
      approved_by_name TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(profile_id, profile_version, mapping_revision),
      FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version)
    );
    CREATE INDEX idx_source_mapping_revisions_status
      ON source_profile_mapping_revisions(profile_id, profile_version, status, mapping_revision DESC);

    CREATE TABLE source_profile_mappings (
      mapping_id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      process_code TEXT NOT NULL,
      raw_tag TEXT NOT NULL,
      raw_tag_normalized TEXT NOT NULL,
      field_code TEXT NOT NULL,
      scale_factor REAL NOT NULL DEFAULT 1,
      offset_value REAL NOT NULL DEFAULT 0,
      source_unit TEXT,
      target_unit TEXT,
      legacy_mapping_id INTEGER,
      created_at TEXT NOT NULL,
      UNIQUE(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized),
      FOREIGN KEY(profile_id, profile_version, mapping_revision)
        REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision),
      FOREIGN KEY(process_code) REFERENCES process_defs(process_code),
      FOREIGN KEY(field_code) REFERENCES field_dictionary(field_code),
      FOREIGN KEY(legacy_mapping_id) REFERENCES historian_tag_mappings(id)
    );
    CREATE INDEX idx_source_mappings_exact
      ON source_profile_mappings(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized);
    CREATE INDEX idx_source_mappings_legacy_assignment
      ON source_profile_mappings(legacy_mapping_id) WHERE legacy_mapping_id IS NOT NULL;
  `);
  verifyV59SourceProfiles(db);
}

/** v59 反向演练：仅摘除来源档案底座，不改写既有全局 exact 映射。 */
export const V59_REVERSE_SQL = `
  DROP TABLE IF EXISTS source_profile_mappings;
  DROP TABLE IF EXISTS source_profile_mapping_revisions;
  DROP TABLE IF EXISTS source_profile_operations;
  DROP TABLE IF EXISTS source_profiles;
`;

export const migration: VersionedMigration = {
  version: 59,
  label: 'V6.1 B6：版本化来源档案与作用域精确映射',
  statements: [],
  run: migrateV59SourceProfiles,
};
