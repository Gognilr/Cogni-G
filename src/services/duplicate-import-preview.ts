import type Database from 'better-sqlite3';

export interface DuplicateImportPreview {
  batchId: number;
  importedAt: string;
  insertedSamples: number | null;
  unmappedTagCount: number | null;
}

/** 已确认工艺范围内的原回执；计数取原导入审计，不用当前重新映射结果伪装原回执。 */
export function duplicateImportPreview(db: Database.Database, sha: string, processCode: string): DuplicateImportPreview | null {
  if (!processCode) return null;
  const row = db.prepare(`SELECT batch_id, imported_at FROM historian_import_batches WHERE file_sha256=? AND process_code=?`)
    .get(sha, processCode) as { batch_id: number; imported_at: string } | undefined;
  if (!row) return null;
  const event = db.prepare(`SELECT detail_json FROM audit_logs WHERE action_target_id=? AND action_target_type='historian_batch'
    AND action_code IN ('HISTORIAN_IMPORT','LIMS_FILE_IMPORT') ORDER BY id ASC LIMIT 1`).get(row.batch_id) as { detail_json: string } | undefined;
  let detail: Record<string, unknown> = {};
  try { detail = JSON.parse(event?.detail_json || '{}'); } catch { /* 历史缺证据时保持未知，不伪造零。 */ }
  return { batchId: row.batch_id, importedAt: row.imported_at,
    insertedSamples: typeof detail.inserted === 'number' ? detail.inserted : null,
    unmappedTagCount: typeof detail.unmapped_tags === 'number' ? detail.unmapped_tags : null };
}
