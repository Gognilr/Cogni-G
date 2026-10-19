import type Database from 'better-sqlite3';

/** 删除字段时存在规范历史读数的结构化拒绝，供 IPC 映射为用户可读提示。 */
export class FieldHasHistoricalReadingsError extends Error {
  readonly errorCode = 'FIELD_HAS_HISTORICAL_READINGS';

  constructor(readonly readingCount: number) {
    super(`字段已有 ${readingCount} 条历史读数，不能删除`);
    this.name = 'FieldHasHistoricalReadingsError';
  }
}

/**
 * Canonical historian guard and empty-key cleanup for dictionary deletion.
 * The caller supplies its active connection and owns the surrounding transaction.
 */
export function assertNoCanonicalFieldHistory(db: Database.Database, fieldCode: string): void {
  const count = Number((db.prepare(`
    SELECT COUNT(*) AS n
    FROM historian_observations o
    JOIN historian_field_keys k ON k.field_id = o.field_id
    WHERE k.field_code = ?
  `).get(fieldCode) as { n: number } | undefined)?.n ?? 0);
  if (count > 0) throw new FieldHasHistoricalReadingsError(count);
}

/** v119 keys reference the dictionary; remove only an empty key in the same transaction. */
export function deleteEmptyFieldHistoryKey(db: Database.Database, fieldCode: string): void {
  db.prepare(`DELETE FROM historian_field_keys
    WHERE field_code = ? AND NOT EXISTS (
      SELECT 1 FROM historian_observations o WHERE o.field_id = historian_field_keys.field_id
    )`).run(fieldCode);
}