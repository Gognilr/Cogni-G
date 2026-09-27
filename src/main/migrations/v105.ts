/**
 * V6.8 B3 补：操作员在映射确认时明确选择「不导入此列」的记录。
 *
 * 真实 DCS 导出常含本工艺字段字典里没有对应字段的列（如 FCC 报表的 TI-9901 / FI-9902）。
 * 没有持久化的「忽略」，这些列会在每次同格式导入时再被当作待确认或阻断项提出来。
 * 记录挂在「来源档案版本 × 映射 revision」上：映射改版时由确认服务把仍然忽略的列带到新 revision，
 * 撤销某个 revision 时它的忽略记录随之失效，与映射本身同生命周期。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'source_profile_ignored_tags';

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    process_code TEXT NOT NULL CHECK(length(trim(process_code))>0),
    raw_tag TEXT NOT NULL CHECK(length(trim(raw_tag))>0),
    raw_tag_normalized TEXT NOT NULL CHECK(length(trim(raw_tag_normalized))>0),
    ignored_by_user_id INTEGER NOT NULL CHECK(ignored_by_user_id>0),
    ignored_by_name TEXT NOT NULL CHECK(length(trim(ignored_by_name))>0),
    created_at TEXT NOT NULL,
    UNIQUE(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized),
    FOREIGN KEY(profile_id, profile_version, mapping_revision)
      REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision),
    FOREIGN KEY(process_code) REFERENCES process_defs(process_code),
    FOREIGN KEY(ignored_by_user_id) REFERENCES users(id) ON DELETE RESTRICT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_source_profile_ignored_lookup
    ON ${TABLE}(profile_id, profile_version, mapping_revision)`);
}

function verify(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE);
  if (!exists) throw new MigrationError('[v105] 映射忽略列表缺失');
  const columns = new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const name of ['id', 'profile_id', 'profile_version', 'mapping_revision', 'process_code', 'raw_tag',
    'raw_tag_normalized', 'ignored_by_user_id', 'ignored_by_name', 'created_at']) {
    if (!columns.has(name)) throw new MigrationError(`[v105] ${TABLE} 缺少列 ${name}`);
  }
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string }>;
  for (const parent of ['source_profile_mapping_revisions', 'process_defs', 'users']) {
    if (!foreignKeys.some(row => row.table === parent)) throw new MigrationError(`[v105] ${TABLE} 必须引用 ${parent}`);
  }
  const indexes = new Set((db.prepare(`PRAGMA index_list(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  if (!indexes.has('idx_source_profile_ignored_lookup')) throw new MigrationError(`[v105] ${TABLE} 缺少查找索引`);
}

export function migrateV105ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

export const V105_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_source_profile_ignored_lookup;
  DROP TABLE IF EXISTS ${TABLE};
`;

export const migration: VersionedMigration = {
  version: 105,
  label: 'V6.8 B3 补：操作员确认「不导入此列」的版本化记录',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
