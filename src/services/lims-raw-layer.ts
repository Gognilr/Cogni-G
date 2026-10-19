/** 化验原值来自逐值血缘；重推结果另记血缘，不把派生值当下一次重推的原值。 */
import type Database from 'better-sqlite3';
import { historianReadingKey, HISTORIAN_READING_ENTITY_TYPE, readCanonicalReceiptPoint } from './historian-reading-identity';
import type { RecordOriginInput } from './data-provenance-service';

const norm = (tag: string): string => tag.normalize('NFKC').trim().toUpperCase();
export function readLabRawRecords(db: Database.Database, batchId: number) {
  const rows = db.prepare(`SELECT * FROM data_lineage_records WHERE import_batch_id=? AND source_system='LIMS_FILE_EXPORT'
    AND entity_type IN ('historian_sample','historian_field_reading','lims_raw_record') AND json_extract(original_value_json,'$.dataClass')='LAB_RESULT'
    AND json_extract(original_value_json,'$.originalValue.reboundFrom') IS NULL ORDER BY rowid`).all(batchId) as Array<{
      id: string; original_value_json: string; source_file_sha256: string; source_locator: string;
      source_declared_by: string; source_declared_at: string; verification_status: RecordOriginInput['verificationStatus']; quality_grade: RecordOriginInput['qualityGrade'];
    }>;
  return rows.map(row => {
    const original = JSON.parse(row.original_value_json).originalValue as { itemName: string; value: number; sampledAt: string; sourceRow: number;
      sampleNo: string; testedAt: string; reviewStatus: string; methodNo: string; unit: string | null };
    if (!original || typeof original.itemName !== 'string' || !Number.isFinite(original.value)
      || !original.sampledAt || !original.sampleNo || !original.testedAt || !original.reviewStatus || !original.methodNo) throw new Error('化验血缘原始记录不完整，不能重算');
    return { ...row, original, tag: original.itemName, tagNormalized: norm(original.itemName),
      sampledAt: original.sampledAt, value: original.value, columnIndex: original.sourceRow };
  });
}

export function readLabRawColumns(db: Database.Database, batchId: number) {
  return [...new Map(readLabRawRecords(db, batchId).map(row => [row.tagNormalized, {
    raw_tag: row.tag, raw_tag_normalized: row.tagNormalized, column_index: row.columnIndex,
    declared_unit: row.original.unit, description: null as string | null,
  }])).values()];
}

export function recordReboundLabLineage(db: Database.Database, batchId: number, binding: { byTag: Map<string, { field_code: string; scale: number; offset: number }> }, fields: Set<string>): void {
  const { recordOrigin, recordTransformation } = require('./data-provenance-service') as typeof import('./data-provenance-service');
  for (const row of readLabRawRecords(db, batchId)) {
    const entry = binding.byTag.get(row.tagNormalized);
    if (!entry || !fields.has(entry.field_code)) continue;
    const sample = readCanonicalReceiptPoint(db,batchId,entry.field_code,row.sampledAt);
    const value = row.value * entry.scale + entry.offset;
    if (!sample || sample.value !== value) continue; // 冲突记录留在冲突队列，不冒充已采用的化验值。
    const output = recordOrigin({ dataClass: 'LAB_RESULT', entityType: HISTORIAN_READING_ENTITY_TYPE, entityId: historianReadingKey(entry.field_code,row.sampledAt), fieldCode: entry.field_code,
      valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: row.verification_status, qualityGrade: row.quality_grade,
      sourceSystem: 'LIMS_FILE_EXPORT', sourceRecordId: row.original.sampleNo, sourceFileSha256: row.source_file_sha256,
      sourceLocator: row.source_locator, importBatchId: batchId, sourceDeclaredBy: row.source_declared_by, sourceDeclaredAt: row.source_declared_at,
      timestamp: row.sampledAt, value, originalValue: { ...row.original, reboundFrom: row.id },
      unit: (db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(entry.field_code) as { unit: string | null }).unit }, db);
    recordTransformation({ inputLineageIds: [row.id], outputLineageId: output.id, transformationType: 'mapping_correction',
      parameters: { scale: entry.scale, offset: entry.offset }, performedBy: row.source_declared_by }, db);
  }
}
