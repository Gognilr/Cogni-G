import crypto from 'crypto';
import path from 'path';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import type Database from 'better-sqlite3';
import {
  computeHandoverHeaderSignature,
  HANDOVER_TEMPLATE_DEFINITIONS,
  type HandoverTemplateDefinition,
} from './handover-template-service';
import { excelFileAdapter } from './file-adapters/excel-adapter';
import { normalizeTimestamp, parseStrictFiniteNumber } from './file-adapters/shared';
import type { CellValue, ParsedFile } from './file-adapters/types';
import { normalizeSourceDeclaration } from './import-receipt-service';
import {
  HandoverBatchIngestionRepository,
  HandoverFactRepositoryError,
  stableMaterialLotId,
  stableProcessWindowId,
  stableProductionBatchId,
} from '../repositories/handover-batch-ingestion-repository';
import type {
  BatchLinkFact,
  CommitControlledFactsInput,
  ControlledFactAuditSink,
  ControlledFactCommitResult,
  ControlledDraftCorrection,
  ControlledFactIssue,
  ControlledFactPlannedRow,
  ControlledFactPreview,
  ControlledFactRow,
  ControlledFactSourceDeclaration,
  ControlledFactTemplateId,
  MaterialLotFact,
  OperationCycleFact,
  PreviewControlledFactsInput,
} from './handover-batch-ingestion-types';

const CONTROLLED_TEMPLATE_NUMBERS: Record<ControlledFactTemplateId, 2 | 5 | 6> = {
  'material-lots': 2,
  'operation-cycles': 5,
  'batch-links': 6,
};
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const NETWORK_ADDRESS_HINT = /(?:https?|ftp):\/\/|(?:\d{1,3}\.){3}\d{1,3}|localhost|\\\\/i;
const MAX_FACT_ROWS = 50_000;

export class HandoverBatchIngestionError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'HandoverBatchIngestionError';
  }
}

interface ParseContext {
  parsed: ParsedFile;
  definition: HandoverTemplateDefinition | null;
  templateId: ControlledFactTemplateId | null;
  headerSignature: string;
  headerIndexes: Map<string, number>;
  source: ControlledFactSourceDeclaration;
  processCode: string | null;
  embeddedOrganizer: string | null;
}

export class HandoverBatchIngestionService {
  private readonly repository: HandoverBatchIngestionRepository;

  constructor(
    database: Database.Database,
    private readonly auditSink: ControlledFactAuditSink,
  ) {
    if (!database) throw new HandoverBatchIngestionError('FACT_SCHEMA_NOT_READY', '未提供数据库连接');
    if (!auditSink || typeof auditSink.write !== 'function') {
      throw new HandoverBatchIngestionError('FACT_AUDIT_REQUIRED', '受控事实写入必须配置同步审计写入器');
    }
    this.repository = new HandoverBatchIngestionRepository(database);
  }

  async preview(input: PreviewControlledFactsInput): Promise<ControlledFactPreview> {
    const context = await this.parseContext(input);
    const corrections = normalizeDraftCorrections(input.draftCorrections);
    const correctionByKey = new Map(corrections.map(item => [item.businessKey, item]));
    const issues: ControlledFactIssue[] = [];
    const warnings: ControlledFactIssue[] = [];
    const skippedExampleRows: number[] = [];
    const normalizedRows: ControlledFactRow[] = [];

    if (!context.definition || !context.templateId) {
      issues.push(issue(null, null, 'FACT_TEMPLATE_UNSUPPORTED', '仅支持严格识别的模板02、05、06受控事实导入'));
    } else if (context.parsed.truncated) {
      issues.push(issue(null, null, 'FACT_FILE_TRUNCATED', '文件超过受控读取上限，禁止以截断内容形成批次事实'));
    } else {
      const seenKeys = new Map<string, number>();
      const start = context.parsed.headerRowIndex + 1;
      let nonEmptyRows = 0;
      for (let index = start; index < context.parsed.rows.length; index++) {
        const row = context.parsed.rows[index];
        if (row.every(cell => text(cell) === '')) continue;
        const rowNumber = index + 1;
        if (isExampleRow(row, context.definition, context.headerIndexes)) {
          skippedExampleRows.push(rowNumber);
          continue;
        }
        nonEmptyRows++;
        if (nonEmptyRows > MAX_FACT_ROWS) {
          issues.push(issue(rowNumber, null, 'FACT_TOO_MANY_ROWS', `受控事实文件最多允许 ${MAX_FACT_ROWS} 行正式数据`));
          break;
        }
        const parsedRow = this.parseRow(context, row, rowNumber);
        if (parsedRow.issues.length > 0 || !parsedRow.fact) {
          issues.push(...parsedRow.issues);
          continue;
        }
        const prior = seenKeys.get(parsedRow.fact.businessKey);
        if (prior !== undefined) {
          issues.push(issue(
            rowNumber,
            null,
            'FACT_DUPLICATE_BUSINESS_KEY',
            `业务键 ${parsedRow.fact.businessKey} 在第 ${prior} 行和第 ${rowNumber} 行重复`,
          ));
          continue;
        }
        seenKeys.set(parsedRow.fact.businessKey, rowNumber);
        normalizedRows.push(parsedRow.fact);
      }
    }

    if (context.definition && normalizedRows.length === 0 && issues.length === 0) {
      issues.push(issue(null, null, 'FACT_NO_DATA_ROWS', '文件不含可导入的正式数据行；模板示例行不会作为生产事实入库'));
    }

    const existingReceipt = this.repository.findReceipt(context.parsed.sha256);
    const rows: ControlledFactPlannedRow[] = [];
    if (issues.length === 0) {
      for (const fact of normalizedRows) {
        if (existingReceipt) {
          rows.push({
            rowNumber: fact.rowNumber,
            businessKey: fact.businessKey,
            action: 'REUSE',
            entityIds: [],
            fact,
          });
          continue;
        }
        try {
          rows.push(this.planFact(fact, context.source, correctionByKey.get(fact.businessKey)));
        } catch (error) {
          const known = asServiceError(error);
          issues.push(issue(fact.rowNumber, null, known.errorCode, known.message));
        }
      }
    }

    const actionCounts = rows.reduce((acc, row) => {
      if (row.action === 'CREATE') acc.creates++;
      if (row.action === 'REUSE') acc.reuses++;
      if (row.action === 'UPDATE_DRAFT') acc.updates++;
      return acc;
    }, { creates: 0, reuses: 0, updates: 0 });
    const acceptedRows = normalizedRows.map(row => row.rowNumber).sort((a, b) => a - b);
    const computedPlanHash = sha256('handover.ingestion-plan', {
      fileSha256: context.parsed.sha256,
      templateId: context.templateId,
      processCode: context.processCode,
      source: context.source,
      acceptedRows,
      draftCorrections: corrections,
      rows: rows.map(row => ({
        rowNumber: row.rowNumber,
        businessKey: row.businessKey,
        action: row.action,
        entityIds: row.entityIds,
        fact: row.fact,
      })),
    });
    const planHash = existingReceipt
      ? this.repository.findReceiptPlanHash(existingReceipt.batch_id) ?? computedPlanHash
      : computedPlanHash;
    return {
      templateId: context.templateId,
      templateNumber: context.templateId ? CONTROLLED_TEMPLATE_NUMBERS[context.templateId] : null,
      templateName: context.definition?.title ?? null,
      recognized: context.templateId !== null,
      fileName: context.parsed.fileName,
      fileSha256: context.parsed.sha256,
      sheetName: context.parsed.sheetName,
      headerSignature: context.headerSignature,
      processCode: context.processCode,
      sourceDeclaration: context.source,
      embeddedOrganizer: context.embeddedOrganizer,
      existingReceiptId: existingReceipt?.batch_id ?? null,
      idempotent: existingReceipt !== null,
      rows,
      skippedExampleRows,
      issues,
      warnings,
      summary: {
        dataRows: normalizedRows.length,
        validRows: rows.length,
        creates: actionCounts.creates,
        reuses: actionCounts.reuses,
        updates: actionCounts.updates,
        conflicts: issues.length,
      },
      acceptedRows,
      planHash,
      canCommit: context.templateId !== null && normalizedRows.length > 0 && issues.length === 0,
    };
  }

  async commit(input: CommitControlledFactsInput): Promise<ControlledFactCommitResult> {
    const expectedSha256 = String(input.expectedSha256 ?? '').trim().toLowerCase();
    if (!SHA256.test(expectedSha256)) {
      throw new HandoverBatchIngestionError('FACT_EXPECTED_SHA_INVALID', 'expectedSha256 必须是合法 SHA-256');
    }
    const expectedPlanHash = String(input.expectedPlanHash ?? '').trim().toLowerCase();
    if (!SHA256.test(expectedPlanHash)) {
      throw new HandoverBatchIngestionError('FACT_PLAN_HASH_INVALID', 'expectedPlanHash 必须是合法 SHA-256');
    }
    const operatorName = boundedText(input.operatorName, 'operatorName', 128);
    const accepted = normalizeAcceptedRows(input.acceptedRows);
    const corrections = normalizeDraftCorrections(input.draftCorrections);
    if (!text(input.sourceDeclaredAt)) {
      throw new HandoverBatchIngestionError(
        'FACT_SOURCE_DECLARATION_AT_REQUIRED',
        '提交必须回传预览结果中的来源声明时间',
      );
    }
    const preview = await this.preview({ ...input, operatorName });
    if (preview.fileSha256 !== expectedSha256) {
      throw new HandoverBatchIngestionError('FACT_FILE_CHANGED', '文件 SHA 与预览不一致，请重新预览后再确认');
    }
    if (JSON.stringify(accepted) !== JSON.stringify(preview.acceptedRows)) {
      throw new HandoverBatchIngestionError(
        'FACT_ACCEPTED_ROWS_MISMATCH',
        '受控事实文件必须整包确认全部有效行，不允许跳过部分行形成不完整批次',
      );
    }
    const commitmentHash = sha256('handover.ingestion-commitment', {
      fileSha256: preview.fileSha256,
      expectedPlanHash,
      acceptedRows: accepted,
      templateId: preview.templateId,
      processCode: preview.processCode,
      source: preview.sourceDeclaration,
      operatorName,
      draftCorrections: corrections,
    });
    if (preview.idempotent && preview.existingReceiptId && preview.templateId) {
      this.assertReplayCommitment(preview.existingReceiptId, commitmentHash);
      return {
        receiptId: preview.existingReceiptId,
        fileSha256: preview.fileSha256,
        templateId: preview.templateId,
        idempotent: true,
        created: 0,
        reused: preview.rows.length,
        updated: 0,
        lineageRecords: 0,
        auditRecorded: false,
        entityIds: [],
      };
    }
    if (preview.planHash !== expectedPlanHash) {
      throw new HandoverBatchIngestionError('FACT_PLAN_STALE', '导入计划已变化，请重新预览并确认新增、复用与更新计划');
    }
    if (!preview.canCommit || !preview.templateId || !preview.templateNumber || !preview.templateName) {
      throw new HandoverBatchIngestionError(
        'FACT_VALIDATION_FAILED',
        `文件存在 ${preview.issues.length} 项阻断问题，整文件未写入`,
      );
    }
    const transaction = this.repository.database.transaction((): ControlledFactCommitResult => {
      const duplicate = this.repository.findReceipt(preview.fileSha256);
      if (duplicate) {
        this.assertReplayCommitment(duplicate.batch_id, commitmentHash);
        return {
          receiptId: duplicate.batch_id,
          fileSha256: preview.fileSha256,
          templateId: preview.templateId!,
          idempotent: true,
          created: 0,
          reused: preview.rows.length,
          updated: 0,
          lineageRecords: 0,
          auditRecorded: false,
          entityIds: [],
        };
      }
      const range = factTimeRange(preview.rows.map(row => row.fact));
      const receiptId = this.repository.writeReceipt({
        fileName: preview.fileName,
        fileSha256: preview.fileSha256,
        rowCount: preview.rows.length,
        timeFrom: range.from,
        timeTo: range.to,
        operatorName,
        processCode: preview.processCode,
        templateNumber: preview.templateNumber!,
        templateName: preview.templateName!,
        source: preview.sourceDeclaration,
      });
      const counts = { created: 0, reused: 0, updated: 0 };
      const entityIds = new Set<string>();
      let lineageRecords = 0;
      const now = new Date().toISOString();
      for (const planned of preview.rows) {
        const correction = corrections.find(item => item.businessKey === planned.businessKey);
        const actualAction = this.applyFact(planned.fact, preview.sourceDeclaration, now, receiptId, correction);
        if (actualAction !== planned.action) {
          throw new HandoverBatchIngestionError(
            'FACT_PLAN_STALE',
            `第 ${planned.rowNumber} 行的数据库事实已变化，请重新预览`,
          );
        }
        if (actualAction === 'CREATE') counts.created++;
        if (actualAction === 'REUSE') counts.reused++;
        if (actualAction === 'UPDATE_DRAFT') counts.updated++;
        for (const entityId of planned.entityIds) entityIds.add(entityId);
        lineageRecords += this.recordFactLineage({
          receiptId,
          fileName: preview.fileName,
          fileSha256: preview.fileSha256,
          source: preview.sourceDeclaration,
          fact: planned.fact,
          entityIds: planned.entityIds,
          commitmentHash,
          planHash: preview.planHash,
        });
      }
      this.auditSink.write({
        actionCode: 'HANDOVER_FACTS_IMPORTED',
        targetType: 'historian_import_receipt',
        targetId: receiptId,
        operatorName,
        detail: {
          template_id: preview.templateId,
          template_number: preview.templateNumber,
          file_sha256: preview.fileSha256,
          process_code: preview.processCode,
          row_count: preview.rows.length,
          created: counts.created,
          reused: counts.reused,
          updated: counts.updated,
          lineage_records: lineageRecords,
          entity_ids: [...entityIds],
          source_system: preview.sourceDeclaration.sourceSystem,
          source_declared_by: preview.sourceDeclaration.declaredBy,
          source_declared_at: preview.sourceDeclaration.declaredAt,
          plan_hash: preview.planHash,
          confirmation_commitment: commitmentHash,
          draft_corrections: corrections.map(item => ({
            business_key: item.businessKey,
            expected_updated_at: item.expectedUpdatedAt,
            reason: item.reason,
          })),
        },
      });
      return {
        receiptId,
        fileSha256: preview.fileSha256,
        templateId: preview.templateId!,
        idempotent: false,
        ...counts,
        lineageRecords,
        auditRecorded: true,
        entityIds: [...entityIds],
      };
    });
    try {
      return transaction();
    } catch (error) {
      throw asServiceError(error);
    }
  }

  private async parseContext(input: PreviewControlledFactsInput): Promise<ParseContext> {
    const filePath = String(input?.filePath ?? '').trim();
    if (!filePath) throw new HandoverBatchIngestionError('FACT_FILE_REQUIRED', '请选择本地 Excel 文件');
    if (path.extname(filePath).toLowerCase() !== '.xlsx') {
      throw new HandoverBatchIngestionError('FACT_FILE_TYPE_INVALID', '受控事实导入仅接受系统模板生成的 .xlsx 文件');
    }
    const parsed = await excelFileAdapter.parseLocalFile(filePath, { maxRows: MAX_FACT_ROWS + 10 });
    const headerSignature = computeHandoverHeaderSignature(parsed.header);
    const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(
      item => computeHandoverHeaderSignature(item.headers) === headerSignature,
    ) ?? null;
    const templateId = definition && isControlledTemplate(definition.id) ? definition.id : null;
    const headerIndexes = buildHeaderIndexes(parsed.header);
    const embeddedOrganizer = text(parsed.rows[parsed.headerRowIndex - 2]?.[1]) || null;
    const declaration = normalizeSourceDeclaration({
      sourceDeclaredBy: input.sourceDeclaredBy ?? embeddedOrganizer,
      sourceDeclaredAt: input.sourceDeclaredAt,
      operatorName: input.operatorName,
    });
    const sourceSystem = String(input.sourceSystem ?? '').trim();
    if (!IDENTIFIER.test(sourceSystem) || NETWORK_ADDRESS_HINT.test(sourceSystem)) {
      throw new HandoverBatchIngestionError(
        'FACT_SOURCE_SYSTEM_INVALID',
        'sourceSystem 必须是 1～128 位受控业务系统编码，不能填写 URL、IP、localhost 或共享路径',
      );
    }
    const processCodeRaw = String(input.processCode ?? '').trim();
    if (processCodeRaw && !IDENTIFIER.test(processCodeRaw)) {
      throw new HandoverBatchIngestionError('FACT_PROCESS_INVALID', 'processCode 格式无效');
    }
    if (templateId !== 'material-lots' && templateId !== null && !processCodeRaw) {
      throw new HandoverBatchIngestionError('FACT_PROCESS_REQUIRED', '模板05/06必须明确声明目标工艺');
    }
    if (templateId !== 'material-lots' && templateId !== null
        && processCodeRaw && !this.repository.processExists(processCodeRaw)) {
      throw new HandoverBatchIngestionError('FACT_PROCESS_NOT_FOUND', `目标工艺 ${processCodeRaw} 不存在`);
    }
    if (definition) {
      // V6.7 J19：**末尾的空列不算列**。Excel 的用域会被任何一次编辑撑大——客户在登记行
      // 最后一格填个日期、或在表右边点一下，表头行就多出若干个空单元格，
      // 原判据（`normalizedActual.size !== parsed.header.length`）会把这份文件整体拒掉，
      // 报「模板表头存在重复列或列数异常」——而用户的表头一个字都没动过，提示指不到任何可改之处。
      // 真正要挡的是**重复列名**和**列数不符**，两者都与右侧的空列无关。
      const actualHeader = trimTrailingEmptyColumns(parsed.header);
      const normalizedActual = new Set(actualHeader.map(normalizeHeader));
      const normalizedExpected = new Set(definition.headers.map(normalizeHeader));
      if (normalizedActual.size !== actualHeader.length || normalizedExpected.size !== normalizedActual.size) {
        throw new HandoverBatchIngestionError('FACT_HEADER_INVALID', '模板表头存在重复列或列数异常');
      }
    }
    return {
      parsed,
      definition,
      templateId,
      headerSignature,
      headerIndexes,
      source: {
        sourceSystem,
        declaredBy: declaration.declaredBy,
        declaredAt: declaration.declaredAt,
      },
      processCode: processCodeRaw || null,
      embeddedOrganizer,
    };
  }

  private parseRow(
    context: ParseContext,
    row: CellValue[],
    rowNumber: number,
  ): { fact: ControlledFactRow | null; issues: ControlledFactIssue[] } {
    if (context.templateId === 'material-lots') return parseMaterialRow(context, row, rowNumber);
    if (context.templateId === 'operation-cycles') return parseCycleRow(context, row, rowNumber);
    if (context.templateId === 'batch-links') return parseBatchLinkRow(context, row, rowNumber);
    return { fact: null, issues: [issue(rowNumber, null, 'FACT_TEMPLATE_UNSUPPORTED', '模板不属于受控事实文件')] };
  }

  private planFact(
    fact: ControlledFactRow,
    source: ControlledFactSourceDeclaration,
    correction?: ControlledDraftCorrection,
  ): ControlledFactPlannedRow {
    if (fact.kind === 'material_lot') return this.repository.planMaterial(fact, source);
    if (fact.kind === 'operation_cycle') return this.repository.planCycle(fact, source, correction);
    return this.repository.planBatchLink(fact, source, correction);
  }

  private applyFact(
    fact: ControlledFactRow,
    source: ControlledFactSourceDeclaration,
    now: string,
    /** V6.7 J26：受控事实的血缘来源从**它所属的导入回执**继承（与 J14 同一口径）。 */
    receiptId: number,
    correction?: ControlledDraftCorrection,
  ): 'CREATE' | 'REUSE' | 'UPDATE_DRAFT' {
    if (fact.kind === 'material_lot') return this.repository.applyMaterial(fact, source, now, receiptId);
    if (fact.kind === 'operation_cycle') return this.repository.applyCycle(fact, source, now, receiptId, correction);
    return this.repository.applyBatchLink(fact, source, now, receiptId, correction);
  }

  private recordFactLineage(input: {
    receiptId: number;
    fileName: string;
    fileSha256: string;
    source: ControlledFactSourceDeclaration;
    fact: ControlledFactRow;
    entityIds: string[];
    commitmentHash: string;
    planHash: string;
  }): number {
    if (input.fact.kind === 'material_lot') {
      this.repository.recordLineage({ ...input, entityType: 'material_lot', entityId: input.entityIds[0] });
      return 1;
    }
    if (input.fact.kind === 'operation_cycle') {
      this.repository.recordLineage({
        ...input,
        entityType: 'production_batch',
        entityId: input.entityIds[0],
        batchId: input.entityIds[0],
      });
      this.repository.recordLineage({
        ...input,
        entityType: 'batch_process_window',
        entityId: input.entityIds[1],
        batchId: input.entityIds[0],
      });
      return 2;
    }
    for (const entityId of input.entityIds) {
      this.repository.recordLineage({
        ...input,
        entityType: 'production_batch',
        entityId,
        batchId: entityId,
      });
    }
    return input.entityIds.length;
  }

  private assertReplayCommitment(receiptId: number, expected: string): void {
    const actual = this.repository.findReceiptCommitment(receiptId);
    if (!actual) {
      throw new HandoverBatchIngestionError(
        'FACT_REPLAY_EVIDENCE_MISSING',
        `导入回执 ${receiptId} 缺少原确认指纹，禁止把当前请求当作安全重放`,
      );
    }
    if (actual !== expected) {
      throw new HandoverBatchIngestionError(
        'FACT_REPLAY_CONFIRMATION_CONFLICT',
        '文件 SHA 已存在，但本次确认内容与原请求不一致；请沿用原回执或发起受控补正',
      );
    }
  }
}

function parseMaterialRow(
  context: ParseContext,
  row: CellValue[],
  rowNumber: number,
): { fact: MaterialLotFact | null; issues: ControlledFactIssue[] } {
  const issues: ControlledFactIssue[] = [];
  const get = getter(context, row);
  const purchaseBatchNo = requiredText(get('采购批次号'), rowNumber, '采购批次号', 128, issues);
  const materialName = requiredText(get('原料名称'), rowNumber, '原料名称', 256, issues);
  const supplierCode = requiredText(get('供应商编码'), rowNumber, '供应商编码', 128, issues);
  const receivedAt = requiredTimestamp(get('到货日期'), rowNumber, '到货日期', issues);
  const quantity = requiredPositiveNumber(get('数量'), rowNumber, '数量', issues);
  const quantityUnit = requiredText(get('数量单位'), rowNumber, '数量单位', 64, issues);
  const storageLocation = requiredText(get('进罐号'), rowNumber, '进罐号', 128, issues);
  const qualityDocumentNo = optionalText(get('随行质检单号'), rowNumber, '随行质检单号', 128, issues);
  const note = optionalText(get('备注'), rowNumber, '备注', 1_000, issues);
  if (issues.length || !purchaseBatchNo || !materialName || !supplierCode || !receivedAt
      || quantity === null || !quantityUnit || !storageLocation) return { fact: null, issues };
  return {
    fact: {
      kind: 'material_lot',
      rowNumber,
      businessKey: purchaseBatchNo,
      materialLotId: stableMaterialLotId(context.source.sourceSystem, purchaseBatchNo),
      purchaseBatchNo,
      materialName,
      supplierCode,
      receivedAt,
      quantity,
      quantityUnit,
      storageLocation,
      qualityDocumentNo,
      note,
    },
    issues,
  };
}

function parseCycleRow(
  context: ParseContext,
  row: CellValue[],
  rowNumber: number,
): { fact: OperationCycleFact | null; issues: ControlledFactIssue[] } {
  const issues: ControlledFactIssue[] = [];
  const get = getter(context, row);
  const processCode = context.processCode!;
  const towerCode = requiredText(get('塔号'), rowNumber, '塔号', 64, issues);
  const cycleSequence = requiredPositiveInteger(get('周期序号'), rowNumber, '周期序号', issues);
  const cycleType = requiredText(get('周期类型'), rowNumber, '周期类型', 128, issues);
  const startTime = requiredTimestamp(get('开始时间'), rowNumber, '开始时间', issues);
  const endTime = requiredTimestamp(get('结束时间'), rowNumber, '结束时间', issues);
  const blendingBatchNo = optionalText(get('对应掺混批次号'), rowNumber, '对应掺混批次号', 128, issues);
  const note = optionalText(get('备注'), rowNumber, '备注', 1_000, issues);
  if (startTime && endTime && compareTimestamp(startTime, endTime) >= 0) {
    issues.push(issue(rowNumber, '结束时间', 'FACT_TIME_RANGE_INVALID', '结束时间必须晚于开始时间'));
  }
  if (issues.length || !towerCode || cycleSequence === null || !cycleType || !startTime || !endTime) {
    return { fact: null, issues };
  }
  const businessKey = `${towerCode}:${cycleSequence}`;
  const placeholderBatchNo = `__cycle__:${crypto.createHash('sha256')
    .update(`${processCode}\u0000${businessKey}`, 'utf8').digest('hex').slice(0, 32)}`;
  return {
    fact: {
      kind: 'operation_cycle',
      rowNumber,
      businessKey,
      productionBatchId: stableProductionBatchId(processCode, placeholderBatchNo),
      placeholderBatchNo,
      processCode,
      towerCode,
      cycleSequence,
      cycleType,
      startTime,
      endTime,
      blendingBatchNo,
      note,
      processWindowId: stableProcessWindowId(processCode, businessKey),
    },
    issues,
  };
}

function parseBatchLinkRow(
  context: ParseContext,
  row: CellValue[],
  rowNumber: number,
): { fact: BatchLinkFact | null; issues: ControlledFactIssue[] } {
  const issues: ControlledFactIssue[] = [];
  const get = getter(context, row);
  const greenBatchNo = requiredText(get('生焦批号'), rowNumber, '生焦批号', 128, issues);
  const towerCode = requiredText(get('塔号'), rowNumber, '塔号', 64, issues);
  const cycleSequence = requiredPositiveInteger(get('周期序号'), rowNumber, '周期序号', issues);
  const calcinedBatchNo = optionalText(get('煅烧批号'), rowNumber, '煅烧批号', 128, issues);
  const calcinerCode = optionalText(get('煅烧炉号'), rowNumber, '煅烧炉号', 128, issues);
  const calcinationStartTime = optionalTimestamp(get('煅烧开始时间'), rowNumber, '煅烧开始时间', issues);
  const calcinationEndTime = optionalTimestamp(get('煅烧结束时间'), rowNumber, '煅烧结束时间', issues);
  const productBatchNo = optionalText(get('最终产品批号'), rowNumber, '最终产品批号', 128, issues);
  const productCode = optionalText(get('产品牌号'), rowNumber, '产品牌号', 128, issues);
  const confirmedBy = requiredText(get('对应关系确认人'), rowNumber, '对应关系确认人', 128, issues);
  const note = optionalText(get('备注'), rowNumber, '备注', 1_000, issues);
  const hasCalcinationDetail = Boolean(calcinedBatchNo || calcinerCode || calcinationStartTime || calcinationEndTime);
  if (hasCalcinationDetail && !calcinedBatchNo) {
    issues.push(issue(rowNumber, '煅烧批号', 'FACT_CALCINATION_INCOMPLETE', '填写煅烧事实时必须提供煅烧批号'));
  }
  if (hasCalcinationDetail && (!calcinationStartTime || !calcinationEndTime)) {
    issues.push(issue(rowNumber, '煅烧时间', 'FACT_CALCINATION_INCOMPLETE', '填写煅烧事实时必须同时提供开始和结束时间'));
  }
  if (calcinationStartTime && calcinationEndTime && compareTimestamp(calcinationStartTime, calcinationEndTime) >= 0) {
    issues.push(issue(rowNumber, '煅烧结束时间', 'FACT_TIME_RANGE_INVALID', '煅烧结束时间必须晚于开始时间'));
  }
  if (productCode && !productBatchNo) {
    issues.push(issue(rowNumber, '最终产品批号', 'FACT_PRODUCT_INCOMPLETE', '填写产品牌号时必须提供最终产品批号'));
  }
  if (issues.length || !greenBatchNo || !towerCode || cycleSequence === null || !confirmedBy) {
    return { fact: null, issues };
  }
  return {
    fact: {
      kind: 'batch_link',
      rowNumber,
      businessKey: greenBatchNo,
      processCode: context.processCode!,
      greenBatchNo,
      towerCode,
      cycleSequence,
      calcinedBatchNo,
      calcinerCode,
      calcinationStartTime,
      calcinationEndTime,
      productBatchNo,
      productCode,
      confirmedBy,
      note,
    },
    issues,
  };
}

function getter(context: ParseContext, row: CellValue[]): (header: string) => CellValue {
  return header => row[context.headerIndexes.get(normalizeHeader(header)) ?? -1] ?? null;
}

function buildHeaderIndexes(headers: readonly string[]): Map<string, number> {
  const result = new Map<string, number>();
  headers.forEach((header, index) => result.set(normalizeHeader(header), index));
  return result;
}

function normalizeHeader(value: unknown): string {
  return text(value).replace(/\*$/, '').replace(/\s+/g, ' ').toLowerCase();
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function boundedText(value: unknown, field: string, max: number): string {
  const valueText = text(value);
  if (!valueText) throw new HandoverBatchIngestionError('FACT_INPUT_INVALID', `${field} 不能为空`);
  if (valueText.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valueText)) {
    throw new HandoverBatchIngestionError('FACT_INPUT_INVALID', `${field} 超过长度上限或包含控制字符`);
  }
  return valueText;
}

function requiredText(
  value: unknown,
  rowNumber: number,
  field: string,
  max: number,
  issues: ControlledFactIssue[],
): string | null {
  const valueText = text(value);
  if (!valueText) {
    issues.push(issue(rowNumber, field, 'FACT_REQUIRED', `${field} 为必填项`));
    return null;
  }
  if (valueText.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valueText)) {
    issues.push(issue(rowNumber, field, 'FACT_TEXT_INVALID', `${field} 超过 ${max} 字或包含控制字符`));
    return null;
  }
  return valueText;
}

function optionalText(
  value: unknown,
  rowNumber: number,
  field: string,
  max: number,
  issues: ControlledFactIssue[],
): string | null {
  const valueText = text(value);
  if (!valueText) return null;
  if (valueText.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valueText)) {
    issues.push(issue(rowNumber, field, 'FACT_TEXT_INVALID', `${field} 超过 ${max} 字或包含控制字符`));
    return null;
  }
  return valueText;
}

function requiredTimestamp(
  value: unknown,
  rowNumber: number,
  field: string,
  issues: ControlledFactIssue[],
): string | null {
  const result = normalizeTimestamp(value);
  if (!result) issues.push(issue(rowNumber, field, 'FACT_TIMESTAMP_INVALID', `${field} 必须是合法日期或日期时间`));
  return result;
}

function optionalTimestamp(
  value: unknown,
  rowNumber: number,
  field: string,
  issues: ControlledFactIssue[],
): string | null {
  if (!text(value)) return null;
  return requiredTimestamp(value, rowNumber, field, issues);
}

function requiredPositiveNumber(
  value: unknown,
  rowNumber: number,
  field: string,
  issues: ControlledFactIssue[],
): number | null {
  const result = parseStrictFiniteNumber(value);
  if (result === null || result <= 0) {
    issues.push(issue(rowNumber, field, 'FACT_NUMBER_INVALID', `${field} 必须是大于 0 的有限数值`));
    return null;
  }
  return result;
}

function requiredPositiveInteger(
  value: unknown,
  rowNumber: number,
  field: string,
  issues: ControlledFactIssue[],
): number | null {
  const numeric = parseStrictFiniteNumber(value);
  if (numeric === null || !Number.isInteger(numeric) || numeric <= 0 || numeric > Number.MAX_SAFE_INTEGER) {
    issues.push(issue(rowNumber, field, 'FACT_INTEGER_INVALID', `${field} 必须是大于 0 的整数`));
    return null;
  }
  return parseInt(String(numeric), 10);
}

function compareTimestamp(left: string, right: string): number {
  const leftTime = new Date(left.endsWith('Z') ? left : `${left}Z`).getTime();
  const rightTime = new Date(right.endsWith('Z') ? right : `${right}Z`).getTime();
  return leftTime - rightTime;
}

/** 去掉表头右侧的空列（Excel 用域被撑大留下的尾巴，不是业务列）。 */
function trimTrailingEmptyColumns(header: readonly CellValue[]): CellValue[] {
  const out = [...header];
  while (out.length > 0 && text(out[out.length - 1]) === '') out.pop();
  return out;
}

function isExampleRow(
  row: readonly CellValue[],
  definition: HandoverTemplateDefinition,
  indexes: Map<string, number>,
): boolean {
  return definition.headers.every((header, index) => {
    const actual = row[indexes.get(normalizeHeader(header)) ?? -1];
    return text(actual) === text(definition.example[index]);
  });
}

function issue(
  rowNumber: number | null,
  field: string | null,
  code: string,
  message: string,
): ControlledFactIssue {
  return { rowNumber, field, code, message };
}

function isControlledTemplate(value: string): value is ControlledFactTemplateId {
  return value === 'material-lots' || value === 'operation-cycles' || value === 'batch-links';
}

function normalizeAcceptedRows(value: unknown): number[] {
  if (!Array.isArray(value)) throw new HandoverBatchIngestionError('FACT_ACCEPTED_ROWS_INVALID', 'acceptedRows 必须是行号数组');
  const parsedRows = value.map(item => {
    if (typeof item === 'number') return Number.isInteger(item) ? item : NaN;
    const raw = String(item ?? '').trim();
    return /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
  });
  const rows = [...new Set(parsedRows)].sort((a, b) => a - b);
  if (rows.some(item => !Number.isInteger(item) || item <= 0)) {
    throw new HandoverBatchIngestionError('FACT_ACCEPTED_ROWS_INVALID', 'acceptedRows 包含非法行号');
  }
  return rows;
}

function normalizeDraftCorrections(value: unknown): ControlledDraftCorrection[] {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new HandoverBatchIngestionError('FACT_DRAFT_CORRECTION_INVALID', 'draftCorrections 必须是草稿补正数组');
  }
  if (value.length > MAX_FACT_ROWS) {
    throw new HandoverBatchIngestionError('FACT_DRAFT_CORRECTION_INVALID', '草稿补正数量超过受控行上限');
  }
  const seen = new Set<string>();
  const result = value.map(item => {
    if (!item || typeof item !== 'object') {
      throw new HandoverBatchIngestionError('FACT_DRAFT_CORRECTION_INVALID', '草稿补正项格式无效');
    }
    const candidate = item as Record<string, unknown>;
    const businessKey = boundedText(candidate.businessKey, 'draftCorrections.businessKey', 256);
    const expectedUpdatedAt = boundedText(candidate.expectedUpdatedAt, 'draftCorrections.expectedUpdatedAt', 64);
    if (Number.isNaN(Date.parse(expectedUpdatedAt))) {
      throw new HandoverBatchIngestionError(
        'FACT_DRAFT_CORRECTION_INVALID',
        'draftCorrections.expectedUpdatedAt 必须是合法时间戳',
      );
    }
    const reason = boundedText(candidate.reason, 'draftCorrections.reason', 500);
    if (seen.has(businessKey)) {
      throw new HandoverBatchIngestionError(
        'FACT_DRAFT_CORRECTION_INVALID',
        `业务键 ${businessKey} 存在重复草稿补正声明`,
      );
    }
    seen.add(businessKey);
    return { businessKey, expectedUpdatedAt, reason };
  });
  return result.sort((left, right) => left.businessKey.localeCompare(right.businessKey));
}

function factTimeRange(facts: ControlledFactRow[]): { from: string | null; to: string | null } {
  const timestamps: string[] = [];
  for (const fact of facts) {
    if (fact.kind === 'material_lot') timestamps.push(fact.receivedAt);
    if (fact.kind === 'operation_cycle') timestamps.push(fact.startTime, fact.endTime);
    if (fact.kind === 'batch_link') {
      if (fact.calcinationStartTime) timestamps.push(fact.calcinationStartTime);
      if (fact.calcinationEndTime) timestamps.push(fact.calcinationEndTime);
    }
  }
  timestamps.sort(compareTimestamp);
  return { from: timestamps[0] ?? null, to: timestamps[timestamps.length - 1] ?? null };
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}

// 裸摘要而非完整语义引用：`expectedPlanHash` 要过第 216 行的 `SHA256.test()`，
// 带前缀的引用串会被判成"非法 SHA-256"直接抛错。域分隔仍在预映射里生效，
// 计划哈希与承诺哈希因此不会因载荷偶然相同而互相冒充。
function sha256(domain: string, value: unknown): string {
  return semanticSha256Hex(domain, stableValue(value));
}

function asServiceError(error: unknown): HandoverBatchIngestionError {
  if (error instanceof HandoverBatchIngestionError) return error;
  if (error instanceof HandoverFactRepositoryError) {
    return new HandoverBatchIngestionError(error.errorCode, error.message);
  }
  const candidate = error as { errorCode?: unknown; message?: unknown };
  if (typeof candidate?.errorCode === 'string' && typeof candidate?.message === 'string') {
    return new HandoverBatchIngestionError(candidate.errorCode, candidate.message);
  }
  return new HandoverBatchIngestionError(
    'FACT_IMPORT_FAILED',
    error instanceof Error ? error.message : '受控事实导入失败',
  );
}
