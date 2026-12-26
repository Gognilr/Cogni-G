import { historianReadingKey, HISTORIAN_READING_ENTITY_TYPE, readCanonicalReceiptPoint } from './historian-reading-identity';
/**
 * V6.0 G2：表格型 LIMS 本地文件的生产导入入口。
 *
 * 该服务只接受 LimsFileAdapter 已识别的真实文件记录；不读取网络 LIMS API，也不把
 * 未映射项目、同字段同采样时刻的冲突或不完整的五项身份信息悄悄写成“成功”。
 * 化验的五项原始语义保存在逐值级 LAB_RESULT 血缘中，当前读数按显式字段/时刻定位，规范层承担
 * field_code × sampled_at × value 的既有时序契约。
 */
import * as path from 'path';
import { resolveLabEvidenceInstant } from './lab-evidence-instant';
import { getDatabase } from '../main/database';
import {
  limsFileAdapter,
  readFileWithSha,
  type LabItemMapping,
  type LabRecord,
  type LimsImportedQuality,
  type LimsMappedResult,
  type LimsSchemaValidation,
} from './file-adapters';
import { findReceiptBySha, normalizeSourceDeclaration, writeImportReceipt } from './import-receipt-service';
import { recordOrigin } from './data-provenance-service';
import { ingestObservations } from './observation-ingestion-service';
import { computeAutomaticMappingHeaderFingerprint } from './automatic-mapping-decision-service';
import { SourceProfileService } from './source-profile-service';
import { wallTimeToEpochSeconds } from './historian-field-read-service';

export class LimsImportError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'LimsImportError';
    this.errorCode = errorCode;
  }
}

export interface LimsImportPreview {
  fileName: string;
  fileSha256: string;
  validation: LimsSchemaValidation;
  mapped: LimsMappedResult;
  /** 完整但被明确选为不导入的原始记录；不进入字段值与评分。 */
  ignoredRecords: Omit<LabRecord, 'fieldCode'>[];
  quality: LimsImportedQuality;
  timeRange: { from: string | null; to: string | null };
  mappingResolution: {
    outcome: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS' | 'NEEDS_CONFIRMATION' | 'NO_PROCESS_SCOPE';
    profileId: string | null;
    profileVersion: number | null;
    mappingRevision: number | null;
    approvedMappingsApplied: number;
    sessionMappingsApplied: number;
    unresolvedItems: string[];
  };
}

export interface LimsImportInput {
  filePath: string;
  expectedFileSha256?: string;
  /** 化验项目原文到 field_code 的受控映射；不映射的项目只能留在预览中，不能静默入库。 */
  mappings: Record<string, LabItemMapping>;
  operatorName: string;
  sourceDeclaredAt?: string | null;
  processCode?: string | null;
  /**
   * V6.8 S3-5：操作员在三步导入里明确选择「不导入」的化验项目（服务端从来源档案的忽略记录读出，
   * 不接受渲染层传入）。这些项目的记录既不入库也不算「未映射」。
   */
  ignoredItems?: readonly string[];
  /** V6.8 S3-5：与回执 / 样本 / 血缘同一个事务内调用（冻结映射版本等必须同事务落库的事实）。 */
  onCommitted?: (batchId: number) => void;
  /** V6.8 S3-5：操作者数据库主键（IPC 从会话注入）。 */
  operatorUserId?: number;
  /** 仅由已核对当次预览的主进程提供，不从档案或旧回执推断。 */
  operatorEvidence?: {
    sourceTimezone?: 'Asia/Shanghai' | 'Asia/Tokyo' | 'UTC';
    expectedFileSha256: string;
    assertCurrent: () => void;
  };
}

export interface LimsImportResult {
  batchId: number;
  inserted: number;
  lineageRecorded: number;
  fileSha256: string;
  timeRange: { from: string | null; to: string | null };
  quality: LimsImportedQuality;
  /** V6.9 R40：未导入的记录（无法解析的行 + 五项信息不全的记录），逐条列出原因。 */
  excluded: { badRows: number; incompleteRecords: number; examples: string[] };
}

export interface LimsAlignmentRecord {
  id: string;
  sampled_at: string;
  tested_at: string | null;
  sample_no: string | null;
  source_record_id: string | null;
}

const asMappings = (raw: Record<string, LabItemMapping>): Map<string, LabItemMapping> => {
  const out = new Map<string, LabItemMapping>();
  for (const [itemName, mapping] of Object.entries(raw ?? {})) {
    const name = itemName.trim();
    const fieldCode = String(mapping?.field_code ?? '').trim();
    if (!name || !fieldCode) throw new LimsImportError('LIMS_MAPPING_INVALID', '化验项目映射必须同时提供项目名称和 field_code');
    const scale = mapping.scale == null ? undefined : parseFloat(String(mapping.scale));
    const offset = mapping.offset == null ? undefined : parseFloat(String(mapping.offset));
    if ((scale != null && !Number.isFinite(scale)) || (offset != null && !Number.isFinite(offset))) {
      throw new LimsImportError('LIMS_MAPPING_INVALID', `化验项目「${name}」的换算系数必须是有限数值`);
    }
    out.set(name, { field_code: fieldCode, scale, offset });
  }
  return out;
};

const metadataOf = (record: Omit<LabRecord, 'fieldCode'>): Record<string, unknown> => ({
  sampleNo: record.sampleNo,
  sampledAt: record.sampledAt,
  testedAt: record.testedAt,
  reviewStatus: record.reviewStatus,
  reviewState: record.reviewState,
  methodNo: record.methodNo,
  itemName: record.itemName,
  unit: record.unit,
  analyst: record.analyst,
  batchNo: record.batchNo,
  sourceRow: record.sourceRow,
  ...(record.sourceCol !== undefined ? { sourceCol: record.sourceCol } : {}),
  ...(record.sourceFormat !== undefined ? { sourceFormat: record.sourceFormat } : {}),
  ...(record.degradedMetadata ? { degradedMetadata: true } : {}),
  ...(record.missingMetadata?.length ? { missingMetadata: record.missingMetadata } : {}),
  value: record.rawValue,
});

const sourceLocatorOf = (fileName: string, record: Pick<LabRecord, 'sourceRow' | 'sourceCol' | 'sourceFormat'>): string =>
  record.sourceFormat === 'lims-wide' && typeof record.sourceCol === 'number'
    ? `${fileName}#R${record.sourceRow}C${record.sourceCol}`
    : `${fileName}#${record.sourceRow}`;

export class LimsImportService {
  async preview(
    filePath: string,
    mappings: Record<string, LabItemMapping>,
    processCode?: string | null,
    ignoredItems?: readonly string[],
  ): Promise<LimsImportPreview> {
    const parsed = await limsFileAdapter.parseLocalFile(filePath);
    const validation = limsFileAdapter.validateSchema(parsed);
    const itemProbe = limsFileAdapter.mapFields(parsed, new Map(), { validation });
    const rawItems = itemProbe.unmappedItemCounts.map(item => item.itemName);
    const effectiveMappings = asMappings(mappings);
    const approvedMappings = new Map<string, LabItemMapping>();
    let outcome: LimsImportPreview['mappingResolution']['outcome'] = 'NO_PROCESS_SCOPE';
    let profileId: string | null = null;
    let profileVersion: number | null = null;
    let mappingRevision: number | null = null;

    if (processCode && rawItems.length > 0) {
      const sourceProfiles = new SourceProfileService(getDatabase(), { write: () => undefined });
      const match = sourceProfiles.matchPreview({
        file_name: path.basename(filePath),
        process_code: processCode,
        adapter_kind: 'lims',
        layout: 'table',
        header_row: parsed.headerRowIndex + 1,
        header_fingerprint_sha256: computeAutomaticMappingHeaderFingerprint(parsed.header),
      });
      outcome = match.outcome;
      if (match.outcome === 'MATCHED' && match.profile) {
        const resolved = sourceProfiles.resolveExactMappings({
          profile_id: match.profile.profile_id,
          profile_version: match.profile.version,
          process_code: processCode,
          raw_tags: rawItems,
        });
        profileId = resolved.profile_id;
        profileVersion = resolved.profile_version;
        mappingRevision = resolved.mapping_revision;
        const actualByNormalized = new Map(
          rawItems.map(item => [item.normalize('NFKC').trim().toUpperCase(), item]),
        );
        for (const approved of resolved.matched) {
          const actual = actualByNormalized.get(approved.raw_tag_normalized) ?? approved.raw_tag;
          const mappedRule = {
            field_code: approved.field_code,
            scale: approved.scale_factor,
            offset: approved.offset_value,
          };
          const sessionRule = effectiveMappings.get(actual);
          if (sessionRule && (
            sessionRule.field_code !== mappedRule.field_code
            || (sessionRule.scale ?? 1) !== mappedRule.scale
            || (sessionRule.offset ?? 0) !== mappedRule.offset
          )) {
            throw new LimsImportError(
              'LIMS_APPROVED_MAPPING_CONFLICT',
              `化验项目「${actual}」的本次选择与已审批映射 revision 冲突`,
            );
          }
          approvedMappings.set(actual, mappedRule);
          effectiveMappings.set(actual, mappedRule);
        }
      }
    }

    const mappedAll = limsFileAdapter.mapFields(parsed, effectiveMappings, { validation });
    // S3-5：被操作员明确忽略的化验项目从「未映射」里剔除（既不入库，也不拖低映射覆盖率）。
    const ignored = new Set((ignoredItems ?? []).map(item => String(item).normalize('NFKC').trim().toUpperCase()));
    const isIgnored = (name: string): boolean => ignored.has(String(name).normalize('NFKC').trim().toUpperCase());
    const mapped: LimsMappedResult = ignored.size === 0 ? mappedAll : {
      ...mappedAll,
      unmapped: mappedAll.unmapped.filter(row => !isIgnored(row.itemName)),
      unmappedItemCounts: mappedAll.unmappedItemCounts.filter(item => !isIgnored(item.itemName)),
    };
    const { sha256 } = readFileWithSha(filePath);
    if (parsed.sha256 !== sha256) throw new LimsImportError('LIMS_FILE_CHANGED', '预览后化验文件已变化，请重新预览确认');
    return {
      fileName: path.basename(filePath), fileSha256: sha256, validation, mapped,
      ignoredRecords: mappedAll.unmapped.filter(row => isIgnored(row.itemName)),
      quality: limsFileAdapter.getImportedQuality(mapped), timeRange: limsFileAdapter.extractTimeRange(mapped),
      mappingResolution: {
        outcome,
        profileId,
        profileVersion,
        mappingRevision,
        approvedMappingsApplied: approvedMappings.size,
        sessionMappingsApplied: [...effectiveMappings.keys()]
          .filter(item => !approvedMappings.has(item)).length,
        unresolvedItems: mapped.unmappedItemCounts.map(item => item.itemName),
      },
    };
  }

  async importFile(input: LimsImportInput): Promise<LimsImportResult> {
    const filePath = String(input?.filePath ?? '').trim();
    if (!filePath) throw new LimsImportError('LIMS_IMPORT_INVALID', 'filePath 不能为空');
    const preview = await this.preview(filePath, input.mappings, input.processCode, input.ignoredItems);
    const evidence = input.operatorEvidence;
    evidence?.assertCurrent();
    if ((input.expectedFileSha256 && input.expectedFileSha256 !== preview.fileSha256) ||
        (evidence && evidence.expectedFileSha256 !== preview.fileSha256)) {
      throw new LimsImportError('LIMS_FILE_CHANGED', '预览后化验文件已变化，请重新预览确认');
    }
    if (!preview.validation.ok) throw new LimsImportError('LIMS_SCHEMA_INVALID', preview.validation.errors.join('；'));
    const mixed = preview.mapped.mixedUnitItems[0];
    if (mixed) throw new LimsImportError('LIMS_ITEM_MIXED_UNITS', `化验项目「${mixed.itemName}」含多个来源单位（${mixed.units.join('、')}），请按来源单位拆成不同文件后导入`);
    const acceptedRecords = preview.mapped.records;
    const excluded = {
      badRows: preview.mapped.badRows,
      incompleteRecords: preview.mapped.incompleteRecords,
      examples: [
        ...preview.mapped.badRowExamples,
        ...preview.mapped.incompleteExamples,
      ].slice(0, 50),
    };
    if (preview.mapped.unmapped.length > 0) {
      throw new LimsImportError('LIMS_UNMAPPED_ITEMS', `存在 ${preview.mapped.unmapped.length} 条未映射化验项目：${preview.mapped.unmappedItemCounts.map(x => x.itemName).join('、')}`);
    }
    if (acceptedRecords.length === 0) {
      throw new LimsImportError('LIMS_NO_RECORDS', excluded.badRows + excluded.incompleteRecords > 0
        ? `没有可导入的化验记录：${excluded.badRows} 条无法解析、${excluded.incompleteRecords} 条信息不全（${excluded.examples.slice(0, 3).join('；')}）`
        : '未得到可导入的化验记录');
    }
    const acceptedRange = acceptedRecords.reduce((range, record) => ({
      from: range.from === null || record.sampledAt < range.from ? record.sampledAt : range.from,
      to: range.to === null || record.sampledAt > range.to ? record.sampledAt : range.to,
    }), { from: null as string | null, to: null as string | null });

    const declaration = normalizeSourceDeclaration({ operatorName: input.operatorName, sourceDeclaredAt: input.sourceDeclaredAt });
    const duplicate = findReceiptBySha(preview.fileSha256);
    if (duplicate) {
      // S3-5：带上已有回执编号，三步导入据此接回那份回执的完成页（建任务 / 补进已有任务），同时序文件的 Z1 ㉑ 口径。
      throw Object.assign(
        new LimsImportError('LIMS_FILE_ALREADY_IMPORTED', `该 LIMS 文件已于 ${duplicate.imported_at} 导入（批次 ${duplicate.batch_id}）`),
        { duplicateBatchId: Number(duplicate.batch_id), duplicateImportedAt: String(duplicate.imported_at) },
      );
    }

    const db = getDatabase();
    const seen = new Set<string>();
    const evidenceField = evidence
      ? db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ? AND process_code = ?') : null;
    const fieldExists = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?');
    const sampleExists = db.prepare(`SELECT 1 FROM historian_observations o
      JOIN historian_field_keys f USING(field_id) WHERE f.field_code = ? AND o.sampled_second = ?`);
    for (const record of acceptedRecords) {
      const key = `${record.fieldCode}\u0000${record.sampledAt}`;
      if (seen.has(key)) throw new LimsImportError('LIMS_SAMPLE_CONFLICT', `文件内存在同一字段同一采样时刻的多条化验值：${record.fieldCode} @ ${record.sampledAt}`);
      seen.add(key);
      if (!fieldExists.get(record.fieldCode)) throw new LimsImportError('LIMS_FIELD_NOT_FOUND', `字段字典不存在 ${record.fieldCode}，不能接收化验值`);
      if (sampleExists.get(record.fieldCode, wallTimeToEpochSeconds(record.sampledAt))) {
        throw new LimsImportError('LIMS_SAMPLE_CONFLICT', `历史库已存在 ${record.fieldCode} @ ${record.sampledAt}；为避免覆盖或吞值，需人工处置`);
      }
    }

    // S3-5：回执、样本、逐值血缘与（可选的）映射冻结同一事务提交——要么整份文件落库、要么一行都不落。
    evidence?.assertCurrent();
    return db.transaction((): LimsImportResult => {
    const batchId = writeImportReceipt({
      fileName: preview.fileName, fileSha256: preview.fileSha256, rowCount: acceptedRecords.length,
      timeFrom: acceptedRange.from, timeTo: acceptedRange.to, status: 'imported',
      importedBy: declaration.declaredBy, processCode: input.processCode ?? null,
      sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
    }, db);
    // LIMS 原值与规范字段贡献随回执同事务写入；逐值血缘使用稳定字段/秒地址，不依赖物理行 ID。
    const inserted: Array<{ readingKey: string; record: LabRecord }> = [];
    for (const record of acceptedRecords) {
      const result = ingestObservations(db, batchId, [{ fieldCode: record.fieldCode, sampledAt: record.sampledAt, value: record.value }]);
      if (result.created !== 1) throw new LimsImportError('LIMS_SAMPLE_CONFLICT', `化验值未能落库：${record.fieldCode} @ ${record.sampledAt}`);
      inserted.push({ readingKey: historianReadingKey(record.fieldCode, record.sampledAt), record });
    }

    let lineageRecorded = 0;
    for (const row of inserted) {
      const original = metadataOf(row.record);
      const sourceUserId = input.operatorUserId;
      const processCode = input.processCode;
      if (evidence && typeof sourceUserId === 'number' && Number.isSafeInteger(sourceUserId) && sourceUserId > 0 &&
          processCode && evidenceField?.get(row.record.fieldCode, processCode)) {
        const instant = resolveLabEvidenceInstant(row.record.rawSampledAt, evidence.sourceTimezone);
        // 解析失败仍保留原来的普通导入能力，但不生成可供独立核验使用的证据。
        if (instant.ok) {
          original.labEvidenceV1 = {
            sourceUserId, processCode, importBatchId: batchId, fileSha256: preview.fileSha256,
            sourceRow: row.record.sourceRow, fieldCode: row.record.fieldCode, readingKey: row.readingKey,
            rawSampledAt: instant.rawSampledAt, sourceTimezone: instant.sourceTimezone,
            observedAt: instant.observedAt, offsetMinutes: instant.offsetMinutes, basis: instant.basis,
            wallSampledAt: row.record.sampledAt,
          };
        }
      }
      // G2 全局裁定 4：化验值必须逐值建血缘；五项语义随原始值证据保存，供 G4 对齐读取。
      recordOrigin({
        dataClass: 'LAB_RESULT', entityType: HISTORIAN_READING_ENTITY_TYPE, entityId: row.readingKey, fieldCode: row.record.fieldCode,
        valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: row.record.reviewState,
        qualityGrade: 'B', sourceSystem: 'LIMS_FILE_EXPORT', sourceRecordId: row.record.sampleNo,
        sourceFileSha256: preview.fileSha256, sourceLocator: sourceLocatorOf(preview.fileName, row.record),
        importBatchId: batchId, sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
        timestamp: row.record.sampledAt, value: row.record.value, originalValue: original, unit: row.record.unit,
      }, db);
      lineageRecorded++;
    }

    for (const record of preview.ignoredRecords.filter(record =>
      record.sourceFormat === 'lims-wide' || (record.testedAt && record.reviewStatus && record.methodNo))) {
      const entityKey = record.sourceFormat === 'lims-wide' && typeof record.sourceCol === 'number'
        ? `${batchId}:${record.sourceRow}:${record.sourceCol}`
        : `${batchId}:${record.sourceRow}`;
      recordOrigin({ dataClass: 'LAB_RESULT', entityType: 'lims_raw_record', entityId: entityKey,
        valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: record.reviewState, qualityGrade: 'B',
        sourceSystem: 'LIMS_FILE_EXPORT', sourceRecordId: record.sampleNo, sourceFileSha256: preview.fileSha256,
        sourceLocator: sourceLocatorOf(preview.fileName, record), importBatchId: batchId,
        sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
        timestamp: record.sampledAt, value: record.rawValue, originalValue: metadataOf(record), unit: record.unit }, db);
      lineageRecorded++;
    }
    if (input.onCommitted) input.onCommitted(batchId);
    if (!db.prepare('SELECT 1 FROM historian_receipt_bindings WHERE batch_id=?').get(batchId))
      db.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES(?,NULL,'IMPORT',?)").run(batchId,new Date().toISOString());
    return { batchId, inserted: inserted.length, lineageRecorded, fileSha256: preview.fileSha256, timeRange: acceptedRange, quality: preview.quality, excluded };
    })();
  }

  /** G4 的生产数据入口：返回 LIMS 文件导出与化验报告文件中的规范逐值记录，不把 DCS 时序或任务格子血缘当作化验值。 */
  listForAlignment(processCode?: string | null, limit = 500): LimsAlignmentRecord[] {
    const safeLimit = Math.min(Math.max(parseInt(String(limit), 10) || 500, 1), 500);
    const db = getDatabase();
    const page = db.prepare(`
      SELECT l.id, l.timestamp, l.field_code, l.import_batch_id, l.source_record_id, l.original_value_json, l.current_value_json
      FROM data_lineage_records l
      LEFT JOIN field_dictionary f ON f.field_code = l.field_code
      WHERE json_extract(l.original_value_json, '$.dataClass') = 'LAB_RESULT'
        AND l.source_system IN ('LIMS_FILE_EXPORT', 'LAB_REPORT_FILE')
        AND l.entity_type='historian_field_reading'
        AND l.rowid=(SELECT MAX(latest.rowid) FROM data_lineage_records latest WHERE latest.entity_type=l.entity_type AND latest.entity_id=l.entity_id AND latest.field_code=l.field_code AND latest.source_system=l.source_system AND latest.import_batch_id=l.import_batch_id)
        AND (? IS NULL OR f.process_code = ?)
        AND l.timestamp IS NOT NULL
        AND (? IS NULL OR l.timestamp < ? OR (l.timestamp = ? AND l.id < ?))
      ORDER BY l.timestamp DESC, l.id DESC
      LIMIT 500
    `);
    const result:LimsAlignmentRecord[]=[];
    let cursorAt:string|null=null, cursorId:string|null=null;
    while(result.length<safeLimit) {
      // Release the lineage query before canonical validation starts its transaction.
      const rows = page.all(processCode ?? null, processCode ?? null, cursorAt, cursorAt, cursorAt, cursorId) as Array<{
        id:string; timestamp:string; field_code:string; import_batch_id:number; source_record_id:string|null;
        original_value_json:string|null; current_value_json:string|null;
      }>;
      if (!rows.length) break;
      for(const row of rows) {
        if (!row.timestamp) continue;
        const point=readCanonicalReceiptPoint(db,row.import_batch_id,row.field_code,row.timestamp);
        if (!point) continue;
        let envelope:{value?:unknown;originalValue?:{testedAt?:unknown;sampleNo?:unknown}};
        try { envelope=JSON.parse(row.original_value_json ?? '{}'); } catch { continue; }
        let storedValue:unknown;
        try { storedValue=JSON.parse(row.current_value_json??'null'); } catch { continue; }
        if(storedValue !== point.value) continue;
        const raw=envelope.originalValue??{};
        result.push({id:row.id,sampled_at:row.timestamp,tested_at:typeof raw.testedAt==='string'?raw.testedAt:null,
          sample_no:typeof raw.sampleNo==='string'?raw.sampleNo:null,source_record_id:row.source_record_id});
        if(result.length>=safeLimit) break;
      }
      const last=rows[rows.length-1];cursorAt=last.timestamp;cursorId=last.id;
      if(rows.length<500) break;
    }
    return result;
  }
}

export const limsImportService = new LimsImportService();
