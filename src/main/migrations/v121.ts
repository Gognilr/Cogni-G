import type Database from 'better-sqlite3';
import { MigrationError, type VersionedMigration } from './types';

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  return !!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, column);
}

export function verifyV121CompletionEvidence(db: Database.Database): void {
  if (!hasColumn(db, 'recommendations', 'completion_truncated') || !hasColumn(db, 'decision_snapshots', 'completion_json')) {
    throw new MigrationError('[v121] 缺少模型截断证据列');
  }
}

export const migration: VersionedMigration = {
  version: 121,
  label: 'V7.0：在建议和分析快照保存模型截断证据',
  statements: [],
  run: db => {
    if (!hasColumn(db, 'recommendations', 'completion_truncated')) {
      db.exec('ALTER TABLE recommendations ADD COLUMN completion_truncated INTEGER CHECK(completion_truncated IN (0, 1))');
    }
    if (!hasColumn(db, 'decision_snapshots', 'completion_json')) {
      db.exec('ALTER TABLE decision_snapshots ADD COLUMN completion_json TEXT');
    }
    verifyV121CompletionEvidence(db);
  },
};

export const V121_REVERSE_SQL = 'ALTER TABLE decision_snapshots DROP COLUMN completion_json; ALTER TABLE recommendations DROP COLUMN completion_truncated;';
