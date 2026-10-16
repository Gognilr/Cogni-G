import type Database from 'better-sqlite3';

export type ColumnMappingChoice = 'MAPPED' | 'IGNORED' | 'DEFERRED';

/** 不回填旧版本。没有显式选择的列继续遵从已批准映射或冻结模板。 */
export function readColumnMappingChoices(db: Database.Database, profileId: string, version: number, revision: number): Map<string, ColumnMappingChoice> {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_profile_column_choices'").get()) return new Map();
  const rows = db.prepare(`SELECT raw_tag_normalized, choice FROM source_profile_column_choices
    WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).all(profileId, version, revision) as Array<{ raw_tag_normalized: string; choice: ColumnMappingChoice }>;
  return new Map(rows.map(row => [row.raw_tag_normalized, row.choice]));
}

export function writeColumnMappingChoice(db: Database.Database, profileId: string, version: number, revision: number, tag: string, choice: ColumnMappingChoice): void {
  db.prepare(`INSERT INTO source_profile_column_choices(profile_id,profile_version,mapping_revision,raw_tag_normalized,choice)
    VALUES(?,?,?,?,?) ON CONFLICT(profile_id,profile_version,mapping_revision,raw_tag_normalized) DO UPDATE SET choice=excluded.choice`)
    .run(profileId, version, revision, tag, choice);
}

export function copyColumnMappingChoices(db: Database.Database, profileId: string, version: number, from: number, to: number): void {
  for (const [tag, choice] of readColumnMappingChoices(db, profileId, version, from)) writeColumnMappingChoice(db, profileId, version, to, tag, choice);
}
