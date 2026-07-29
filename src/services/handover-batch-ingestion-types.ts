export const CONTROLLED_FACT_TEMPLATE_IDS = ['material-lots', 'operation-cycles', 'batch-links'] as const;

export type ControlledFactTemplateId = (typeof CONTROLLED_FACT_TEMPLATE_IDS)[number];
export type ControlledFactPlanAction = 'CREATE' | 'REUSE' | 'UPDATE_DRAFT';

export interface ControlledDraftCorrection {
  /** 模板行的受控业务键；只授权这一行对应的草稿补正。 */
  businessKey: string;
  /** preview 返回时 production_batches.updated_at 的值，用于阻断并发静默覆盖。 */
  expectedUpdatedAt: string;
  /** 人工补正原因；会进入计划指纹和同步审计。 */
  reason: string;
}

export interface ControlledFactSourceDeclaration {
  sourceSystem: string;
  declaredBy: string;
  declaredAt: string;
}

export interface ControlledFactIssue {
  rowNumber: number | null;
  field: string | null;
  code: string;
  message: string;
}

export interface MaterialLotFact {
  kind: 'material_lot';
  rowNumber: number;
  businessKey: string;
  materialLotId: string;
  purchaseBatchNo: string;
  materialName: string;
  supplierCode: string;
  receivedAt: string;
  quantity: number;
  quantityUnit: string;
  storageLocation: string;
  qualityDocumentNo: string | null;
  note: string | null;
}

export interface OperationCycleFact {
  kind: 'operation_cycle';
  rowNumber: number;
  businessKey: string;
  productionBatchId: string;
  placeholderBatchNo: string;
  processCode: string;
  towerCode: string;
  cycleSequence: number;
  cycleType: string;
  startTime: string;
  endTime: string;
  blendingBatchNo: string | null;
  note: string | null;
  processWindowId: string;
}

export interface BatchLinkFact {
  kind: 'batch_link';
  rowNumber: number;
  businessKey: string;
  processCode: string;
  greenBatchNo: string;
  towerCode: string;
  cycleSequence: number;
  calcinedBatchNo: string | null;
  calcinerCode: string | null;
  calcinationStartTime: string | null;
  calcinationEndTime: string | null;
  productBatchNo: string | null;
  productCode: string | null;
  confirmedBy: string;
  note: string | null;
}

export type ControlledFactRow = MaterialLotFact | OperationCycleFact | BatchLinkFact;

export interface ControlledFactPlannedRow {
  rowNumber: number;
  businessKey: string;
  action: ControlledFactPlanAction;
  entityIds: string[];
  fact: ControlledFactRow;
}

export interface ControlledFactPreview {
  templateId: ControlledFactTemplateId | null;
  templateNumber: 2 | 5 | 6 | null;
  templateName: string | null;
  recognized: boolean;
  fileName: string;
  fileSha256: string;
  sheetName: string | null;
  headerSignature: string;
  processCode: string | null;
  sourceDeclaration: ControlledFactSourceDeclaration;
  embeddedOrganizer: string | null;
  existingReceiptId: number | null;
  idempotent: boolean;
  rows: ControlledFactPlannedRow[];
  skippedExampleRows: number[];
  issues: ControlledFactIssue[];
  warnings: ControlledFactIssue[];
  summary: {
    dataRows: number;
    validRows: number;
    creates: number;
    reuses: number;
    updates: number;
    conflicts: number;
  };
  acceptedRows: number[];
  planHash: string;
  canCommit: boolean;
}

export interface PreviewControlledFactsInput {
  filePath: string;
  processCode?: string | null;
  sourceSystem: string;
  sourceDeclaredBy?: string | null;
  sourceDeclaredAt?: string | null;
  operatorName?: string | null;
  draftCorrections?: ControlledDraftCorrection[] | null;
}

export interface CommitControlledFactsInput extends PreviewControlledFactsInput {
  expectedSha256: string;
  expectedPlanHash: string;
  acceptedRows: number[];
  operatorName: string;
  /** 必须回传 preview.sourceDeclaration.declaredAt，保证预览与提交使用同一来源声明。 */
  sourceDeclaredAt: string;
}

export interface ControlledFactCommitResult {
  receiptId: number;
  fileSha256: string;
  templateId: ControlledFactTemplateId;
  idempotent: boolean;
  created: number;
  reused: number;
  updated: number;
  lineageRecords: number;
  auditRecorded: boolean;
  entityIds: string[];
}

export interface ControlledFactAuditEvent {
  actionCode: 'HANDOVER_FACTS_IMPORTED';
  targetType: 'historian_import_receipt';
  targetId: number;
  operatorName: string;
  detail: Record<string, unknown>;
}

export interface ControlledFactAuditSink {
  /** 必须同步写入同一 SQLite 连接；抛错时由外层事务回滚业务事实。 */
  write(event: ControlledFactAuditEvent): void;
}
