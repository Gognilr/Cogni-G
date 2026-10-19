import { wallTimeToEpochSeconds } from './historian-field-read-service';
import type Database from 'better-sqlite3';
import { createProcessHistorianReader } from './authorized-historian-reader';

export const HISTORIAN_READING_ENTITY_TYPE = 'historian_field_reading';

/** Current field/time address, never a row identity and never used to reinterpret an old snapshot. */
export function historianReadingKey(fieldCode: string, sampledAt: string): string {
  if (!fieldCode.trim()) throw new Error('HISTORIAN_READING_FIELD_REQUIRED');
  wallTimeToEpochSeconds(sampledAt);
  return JSON.stringify(['historian_field_reading.v1', fieldCode, sampledAt]);
}

/** A current receipt proof must back the current value, rather than merely contain a conflicting candidate. */
export function readCanonicalReceiptPoint(db: Database.Database, batchId: number, fieldCode: string, sampledAt: string) {
  const receipt = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as
    { process_code: string | null } | undefined;
  if (!receipt?.process_code) return null;
  const reader = createProcessHistorianReader(db, { processCode: receipt.process_code, purpose: 'receipt' });
  const point = reader.readFieldSeries({ fieldCode, start: sampledAt, end: sampledAt, pageSize: 1 }).points[0];
  return point?.sources.some(source => source.receiptId === batchId) ? point : null;
}
