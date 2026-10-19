import type Database from 'better-sqlite3';
import { MigrationError, type VersionedMigration } from './types';

/** G3: add an explicit applicability scope. Existing rows intentionally remain unscoped. */
export function migrateV118ExperienceScope(db: Database.Database): void {
  const columns = new Set((db.prepare('PRAGMA table_info(expert_experiences)').all() as Array<{ name: string }>).map(row => row.name));
  if (!columns.has('applicability_scope')) db.exec('ALTER TABLE expert_experiences ADD COLUMN applicability_scope TEXT');
  if (!columns.has('applicable_process_code')) db.exec('ALTER TABLE expert_experiences ADD COLUMN applicable_process_code TEXT');
  verifyV118ExperienceScope(db);
}

export function verifyV118ExperienceScope(db: Database.Database): void {
  const columns = new Set((db.prepare('PRAGMA table_info(expert_experiences)').all() as Array<{ name: string }>).map(row => row.name));
  if (!columns.has('applicability_scope') || !columns.has('applicable_process_code'))
    throw new MigrationError('[v118] applicability scope columns are missing');
  const invalid = db.prepare(`SELECT id FROM expert_experiences WHERE
    (applicability_scope IS NULL AND applicable_process_code IS NOT NULL) OR
    (applicability_scope='PROCESS' AND (applicable_process_code IS NULL OR NOT EXISTS
      (SELECT 1 FROM process_defs p WHERE p.process_code=expert_experiences.applicable_process_code))) OR
    (applicability_scope='ALL' AND applicable_process_code IS NOT NULL) OR
    (applicability_scope IS NOT NULL AND applicability_scope NOT IN ('PROCESS','ALL')) LIMIT 1`).get();
  if (invalid) throw new MigrationError('[v118] invalid explicit experience scope');
}

export function reverseV118ForTest(db: Database.Database): void {
  db.transaction(() => {
    const scoped = (db.prepare('SELECT COUNT(*) n FROM expert_experiences WHERE applicability_scope IS NOT NULL OR applicable_process_code IS NOT NULL').get() as { n: number }).n;
    if (scoped) throw new MigrationError('[v118 reverse] explicit experience scope exists; refusing data loss');
    db.exec('ALTER TABLE expert_experiences DROP COLUMN applicable_process_code; ALTER TABLE expert_experiences DROP COLUMN applicability_scope;');
  })();
}

export const migration: VersionedMigration = {
  version: 118,
  label: 'V6.9 G3：专家经验显式适用范围（不回填存量）',
  statements: [],
  run: db => db.transaction(() => migrateV118ExperienceScope(db))(),
};
