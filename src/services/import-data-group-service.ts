/** 导入数据分组只表示同一回执的文件数据，不提供生产批次或跨批次验证证据。 */
import type Database from 'better-sqlite3';
import { isCorrectedWindow } from './rebind-downstream';
import { parseWindowStats, type SteadyWindow } from './historian-import-service';
import { isEngineAdmittedOrigin } from './ml-engine-contract';
import { STEADY_METHOD_ID } from './steady-state-detector';

export interface ImportDataGroup { id: string; kind: 'IMPORT_RECEIPT'; importReceiptId: number; processCode: string }

export function resolveImportDataGroup(db: Database.Database, window: SteadyWindow): ImportDataGroup | null {
  if (isCorrectedWindow(db, window.window_id)) return null;
  if (!window.process_code || !Number.isSafeInteger(window.batch_id) || Number(window.batch_id) <= 0) return null;
  try {
    const stats = parseWindowStats(window.stats_json);
    const meta = stats.meta;
    if (meta?.method !== STEADY_METHOD_ID || !['READY', 'DEGRADED'].includes(meta.alignment_status || '')
      || (meta.missing_required_fields?.length ?? 0) > 0) return null;
    const fields = Object.entries(stats.fields);
    if (!fields.length || !fields.some(([, value]) => (value as { r_steady?: boolean }).r_steady === true)
      || fields.some(([, value]) => (value as { r_steady?: boolean }).r_steady === false)) return null;
  } catch { return null; }
  const receipt = db.prepare(`SELECT b.data_origin FROM historian_import_batches b
    JOIN historian_import_mapping_receipts m ON m.batch_id=b.batch_id AND m.mapping_scope='SCOPED'
    WHERE b.batch_id=? AND b.status IN ('imported','processed')
      AND NOT EXISTS (SELECT 1 FROM source_mapping_revision_revocation_receipts r WHERE r.batch_id=b.batch_id)`)
    .get(window.batch_id) as { data_origin: string | null } | undefined;
  if (!receipt || !isEngineAdmittedOrigin(receipt.data_origin) || receipt.data_origin !== window.data_origin) return null;
  const span = db.prepare(`SELECT MIN(s.sampled_at) AS start, MAX(s.sampled_at) AS end, COUNT(*) AS n
    FROM historian_samples s JOIN field_dictionary f ON f.field_code=s.field_code
    WHERE s.batch_id=? AND f.process_code=? AND f.field_category='process'`).get(window.batch_id, window.process_code) as {
    start: string | null; end: string | null; n: number;
  };
  const start = Date.parse(window.win_start), end = Date.parse(window.win_end);
  if (!span.n || !span.start || !span.end || !Number.isFinite(start) || !Number.isFinite(end)
    || start < Date.parse(span.start) || end > Date.parse(span.end)) return null;
  return { id: `import-receipt:${window.batch_id}:${window.process_code}`, kind: 'IMPORT_RECEIPT',
    importReceiptId: Number(window.batch_id), processCode: window.process_code };
}
