/**
 * V6.0 G2：表格型 LIMS 本地文件的生产导入入口。
 *
 * 该服务只接受 LimsFileAdapter 已识别的真实文件记录；不读取网络 LIMS API，也不把
 * 未映射项目、同字段同采样时刻的冲突或不完整的五项身份信息悄悄写成“成功”。
 * 化验的五项原始语义保存在逐值级 LAB_RESULT 血缘中，historian_samples 继续只承担
 * field_code × sampled_at × value 的既有时序契约。
 */
import * as path from 'path';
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
  value: record.rawValue,
});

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
    if (!preview.validation.ok) throw new LimsImportError('LIMS_SCHEMA_INVALID', preview.validation.errors.join('；'));
    if (!preview.quality.assessable || preview.quality.qualityScore === null) {
      throw new LimsImportError('LIMS_QUALITY_UNASSESSABLE', '文件没有任何可评分的有效化验读数，已阻断正式导入');
    }
    // V6.9 R40：部分接收。无法解析的行（适配器已排除）与五项信息不全的记录不导入、逐条列出原因，
    // 其余有效记录照常导入（仍同一事务）。此前任何一条不全即整份拒收，使用者只能回去改源文件。
    const missingOf = (record: LabRecord): string[] => [
      record.testedAt ? '' : '化验完成时间',
      record.reviewStatus ? '' : '审核状态',
      record.methodNo ? '' : '检测方法标准号',
    ].filter(Boolean);
    const acceptedRecords = preview.mapped.records.filter(record => missingOf(record).length === 0);
    const incompleteList = preview.mapped.records.filter(record => missingOf(record).length > 0);
    const excluded = {
      badRows: preview.mapped.badRows,
      incompleteRecords: incompleteList.length,
      examples: [
        ...preview.mapped.badRowExamples,
        ...incompleteList.map(record => `第 ${record.sourceRow} 行（${record.itemName}）：缺${missingOf(record).join('、')}`),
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
    const fieldExists = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?');
    const sampleExists = db.prepare('SELECT id FROM historian_samples WHERE field_code = ? AND sampled_at = ?');
    for (const record of acceptedRecords) {
      const key = `${record.fieldCode}\u0000${record.sampledAt}`;
      if (seen.has(key)) throw new LimsImportError('LIMS_SAMPLE_CONFLICT', `文件内存在同一字段同一采样时刻的多条化验值：${record.fieldCode} @ ${record.sampledAt}`);
      seen.add(key);
      if (!fieldExists.get(record.fieldCode)) throw new LimsImportError('LIMS_FIELD_NOT_FOUND', `字段字典不存在 ${record.fieldCode}，不能接收化验值`);
      if (sampleExists.get(record.fieldCode, record.sampledAt)) {
        throw new LimsImportError('LIMS_SAMPLE_CONFLICT', `历史库已存在 ${record.fieldCode} @ ${record.sampledAt}；为避免覆盖或吞值，需人工处置`);
      }
    }

    // S3-5：回执、样本、逐值血缘与（可选的）映射冻结同一事务提交——要么整份文件落库、要么一行都不落。
    return db.transaction((): LimsImportResult => {
    const batchId = writeImportReceipt({
      fileName: preview.fileName, fileSha256: preview.fileSha256, rowCount: acceptedRecords.length,
      timeFrom: acceptedRange.from, timeTo: acceptedRange.to, status: 'imported',
      importedBy: declaration.declaredBy, processCode: input.processCode ?? null,
      sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
    }, db);
    // V6.8 H1：样本投影继承回执来源，避免已声明的文件导入落到 LEGACY_EXISTING 默认值。
    const inserted: Array<{ id: number; record: LabRecord }> = [];
    for (const record of acceptedRecords) {
      const result = ingestObservations(db, batchId, [{ fieldCode: record.fieldCode, sampledAt: record.sampledAt, value: record.value }]);
      if (result.created !== 1) throw new LimsImportError('LIMS_SAMPLE_CONFLICT', `化验值未能落库：${record.fieldCode} @ ${record.sampledAt}`);
      const sample = sampleExists.get(record.fieldCode, record.sampledAt) as { id: number };
      inserted.push({ id: sample.id, record });
    }

    let lineageRecorded = 0;
    for (const row of inserted) {
      // G2 全局裁定 4：化验值必须逐值建血缘；五项语义随原始值证据保存，供 G4 对齐读取。
      recordOrigin({
        dataClass: 'LAB_RESULT', entityType: 'historian_sample', entityId: String(row.id), fieldCode: row.record.fieldCode,
        valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: row.record.reviewState,
        qualityGrade: 'B', sourceSystem: 'LIMS_FILE_EXPORT', sourceRecordId: row.record.sampleNo,
        sourceFileSha256: preview.fileSha256, sourceLocator: `${preview.fileName}#${row.record.sourceRow}`,
        importBatchId: batchId, sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
        timestamp: row.record.sampledAt, value: row.record.value, originalValue: metadataOf(row.record), unit: row.record.unit,
      }, db);
      lineageRecorded++;
    }

    for (const record of preview.ignoredRecords.filter(record => record.testedAt && record.reviewStatus && record.methodNo)) {
      recordOrigin({ dataClass: 'LAB_RESULT', entityType: 'lims_raw_record', entityId: `${batchId}:${record.sourceRow}`,
        valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: record.reviewState, qualityGrade: 'B',
        sourceSystem: 'LIMS_FILE_EXPORT', sourceRecordId: record.sampleNo, sourceFileSha256: preview.fileSha256,
        sourceLocator: `${preview.fileName}#${record.sourceRow}`, importBatchId: batchId,
        sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
        timestamp: record.sampledAt, value: record.rawValue, originalValue: metadataOf(record), unit: record.unit }, db);
      lineageRecorded++;
    }
    if (input.onCommitted) input.onCommitted(batchId);
    return { batchId, inserted: inserted.length, lineageRecorded, fileSha256: preview.fileSha256, timeRange: acceptedRange, quality: preview.quality, excluded };
    })();
  }

  /** G4 的生产数据入口：只返回来自 LIMS_FILE_EXPORT 的逐值记录，绝不把 DCS 时序误当化验值。 */
  listForAlignment(processCode?: string | null, limit = 500): LimsAlignmentRecord[] {
    const safeLimit = Math.min(Math.max(parseInt(String(limit), 10) || 500, 1), 500);
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT l.id, l.timestamp, l.source_record_id, l.original_value_json
      FROM data_lineage_records l
      LEFT JOIN field_dictionary f ON f.field_code = l.field_code
      WHERE json_extract(l.original_value_json, '$.dataClass') = 'LAB_RESULT'
        AND l.source_system = 'LIMS_FILE_EXPORT'
        AND l.entity_type='historian_sample'
        AND EXISTS (SELECT 1 FROM historian_samples s WHERE CAST(s.id AS TEXT)=l.entity_id AND s.field_code=l.field_code AND s.sampled_at=l.timestamp)
        AND l.rowid=(SELECT MAX(latest.rowid) FROM data_lineage_records latest WHERE latest.entity_type=l.entity_type AND latest.entity_id=l.entity_id AND latest.field_code=l.field_code AND latest.source_system=l.source_system)
        AND (? IS NULL OR f.process_code = ?)
      ORDER BY l.timestamp DESC, l.id DESC LIMIT ?
    `).all(processCode ?? null, processCode ?? null, safeLimit) as Array<{ id: string; timestamp: string | null; source_record_id: string | null; original_value_json: string | null }>;
    return rows.flatMap(row => {
      if (!row.timestamp) return [];
      try {
        const envelope = JSON.parse(row.original_value_json ?? '{}') as { originalValue?: { testedAt?: unknown; sampleNo?: unknown } };
        const raw = envelope.originalValue ?? {};
        return [{ id: row.id, sampled_at: row.timestamp, tested_at: typeof raw.testedAt === 'string' ? raw.testedAt : null,
          sample_no: typeof raw.sampleNo === 'string' ? raw.sampleNo : null, source_record_id: row.source_record_id }];
      } catch { return []; }
    });
  }
}

export const limsImportService = new LimsImportService();
