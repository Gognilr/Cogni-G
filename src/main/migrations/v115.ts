/** V6.9 I3 独立复核 Q-I3-02：显式列选择随映射版本保存，避免冻结模板重新覆盖操作员更正。 */
import type Database from 'better-sqlite3';
import { type VersionedMigration, MigrationError } from './types';

const TABLE = 'source_profile_column_choices';
function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    raw_tag_normalized TEXT NOT NULL CHECK(length(trim(raw_tag_normalized))>0),
    choice TEXT NOT NULL CHECK(choice IN ('MAPPED','IGNORED','DEFERRED')),
    PRIMARY KEY(profile_id,profile_version,mapping_revision,raw_tag_normalized),
    FOREIGN KEY(profile_id,profile_version,mapping_revision)
      REFERENCES source_profile_mapping_revisions(profile_id,profile_version,mapping_revision)
  )`);
}
function verify(db: Database.Database): void {
  const columns = db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>;
  if (!['profile_id', 'profile_version', 'mapping_revision', 'raw_tag_normalized', 'choice']
    .every(name => columns.some(column => column.name === name))) throw new MigrationError('[v115] 列选择记录结构不完整');
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string; from: string }>;
  if (!['profile_id', 'profile_version', 'mapping_revision'].every(name => foreignKeys.some(key =>
    key.table === 'source_profile_mapping_revisions' && key.from === name))) throw new MigrationError('[v115] 列选择必须引用映射版本');
}
export const V115_REVERSE_SQL = `DROP TABLE IF EXISTS ${TABLE};`;
export function migrateV115ForTest(db: Database.Database): void { install(db); verify(db); }
export const migration: VersionedMigration = {
  version: 115,
  label: 'V6.9 I3 复核修正：映射版本的显式列选择',
  statements: [],
  run: db => db.transaction(() => { install(db); verify(db); })(),
};
