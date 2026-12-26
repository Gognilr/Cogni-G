/**
 * Batch 1（P0）：一拖即喂分诊 + 自由历史汇总表五段式剖析契约。
 * 供 main/services、main/ipc、renderer 外挂面板与单测共享。
 */

export type DropFileCategory =
  | 'cdpr_result'
  | 'summary_table'
  | 'timeseries_historian'
  | 'lab_report'
  | 'unknown';

export type DropSuggestedAction =
  | 'auto_route_cdpr'
  | 'profile_summary_table'
  | 'historian_pipeline'
  | 'lab_pipeline'
  | 'manual_pick';

export interface FileTriageResult {
  filePath: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  category: DropFileCategory;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  suggestedAction: DropSuggestedAction;
  matchedTaskId?: number | null;
  matchedTaskCode?: string | null;
  sheetNames?: string[];
  previewHeaders?: string[];
  rowCountEstimate?: number;
  /** B1-2：.xls 魔数嗅探结果（区分纯文本伪 .xls 与真二进制旧版 .xls）。 */
  formatHint?: 'pseudo_text_xls' | 'biff8_xls' | 'html_xml_xls' | 'zip_ooxml_xls' | 'unknown_binary_xls';
  /** B1-2：文本类表格带引号状态嗅探到的分隔符。 */
  detectedDelimiter?: ',' | ';' | '\t';
  /** B1-2：纯文本伪 .xls 需提示用户确认解析结果。 */
  requiresFormatConfirmation?: boolean;
}

/** 三区一键确认：输入条件 / 结果指标 / 无关列（默认暂存） */
export type SummaryColumnZone = 'input' | 'outcome' | 'ignored';

export type SummaryColumnRole =
  | 'time'
  | 'batch_id'
  | 'condition'
  | 'material'
  | 'control'
  | 'yield_or_quality'
  | 'energy_or_cost'
  | 'note'
  | 'unknown';

export type SummarySpecialValueCategory =
  | 'below_lod'
  | 'sensor_fault'
  | 'out_of_range'
  | 'uncertain_reading'
  | 'percent';

export interface SummaryColumnProfile {
  index: number;
  header: string;
  sampleValues: string[];
  dataType: 'number' | 'date' | 'string' | 'mixed' | 'empty';
  missingRate: number;
  uniqueCount: number;
  min?: number | null;
  max?: number | null;
  mean?: number | null;
  std?: number | null;
  unitGuess?: string | null;
  /** B2-3：按工业五类特殊值统计该列非精确状态值计数（不与普通空值混淆，不计入精确均值）。 */
  specialValueCounts?: Partial<Record<SummarySpecialValueCategory, number>>;
  /** B2-3：该列检测到的工业特殊值代表样例（保留原文）。 */
  specialValueExamples?: string[];
  role: SummaryColumnRole;
  zone: SummaryColumnZone;
  confidence: number;
  reason: string;
}

/** 五段式结构剖析：表头 / 数据体 / 汇总尾行 / 备注行 / 空行 */
export type SummarySectionKind =
  | 'header'
  | 'body'
  | 'summary_footer'
  | 'note'
  | 'blank';

export interface SummaryTableSection {
  kind: SummarySectionKind;
  startRow: number;
  endRow: number;
  rowCount: number;
  sample?: string;
}

export interface SummaryTableProfile {
  filePath: string;
  fileName: string;
  sheetName: string;
  availableSheets: string[];
  headerRowIndex: number;
  totalRows: number;
  dataRowCount: number;
  sections: SummaryTableSection[];
  columns: SummaryColumnProfile[];
  qualityWarnings: string[];
  /** B1-2：文本类表格嗅探到的分隔符。 */
  detectedDelimiter?: ',' | ';' | '\t';
  /** B1-2：纯文本伪 .xls 标记（供界面提示确认）。 */
  formatHint?: 'pseudo_text_xls';
  /** B1-2：表头置信度与低置信候选行（含 1-based 源行号）。 */
  headerConfidence?: 'high' | 'medium' | 'low';
  headerNeedsConfirmation?: boolean;
  headerCandidates?: Array<{ rowIndex: number; sourceRowNumber: number; preview: string[] }>;
  /** B1-4：数据区抽样行（最多 50 行，含 1-based 源行号），供显式选行转正式任务草稿弹窗展示。 */
  sampleRows?: Array<{ sourceRowNumber: number; cells: string[] }>;
  /** B2-3：全表汇总的工业五类特殊值计数（全部不可作为精确训练数值）。 */
  specialValueCounts?: Partial<Record<SummarySpecialValueCategory, number>>;
  summary: {
    inputCount: number;
    outcomeCount: number;
    ignoredCount: number;
    numericCount: number;
    missingHighCount: number;
  };
}

export interface SummaryDraftColumnSelection {
  index: number;
  header: string;
  zone: 'input' | 'outcome';
  unit: string;
  fieldCode?: string | null;
}

export interface SummaryDraftTaskInput {
  filePath: string;
  sheetName?: string;
  headerRowIndex?: number;
  /** 1-based 源行号，必须显式传入；禁止缺省或静默取最后一行。 */
  selectedRowNumber: number;
  processCode: string;
  sampleTime: string;
  sourceLabel: string;
  taskName?: string;
  objective?: string;
  selectedColumns: SummaryDraftColumnSelection[];
}

export interface SummaryDraftTaskResult {
  taskId: number;
  taskCode: string;
  taskName: string;
  taskStatus: 'draft';
  selectedRowNumber: number;
  processCode: string;
  sampleTime: string;
  sourceLabel: string;
  inputCount: number;
  outcomeCount: number;
  skippedNonNumeric: Array<{ header: string; rawValue: string; reason: string }>;
  unmappedColumns: string[];
}

export interface SummaryTableColumnDecision {
  index: number;
  header: string;
  zone: SummaryColumnZone;
  role?: SummaryColumnRole;
  unit?: string | null;
  fieldCode?: string | null;
}

export interface SummaryTableImportConfirmInput {
  filePath: string;
  sheetName?: string;
  headerRowIndex?: number;
  processCode?: string;
  batchName?: string;
  columns: SummaryTableColumnDecision[];
}

export interface SummaryTableImportResult {
  batchId: string;
  processCode: string | null;
  importedRows: number;
  inputColumns: number;
  outcomeColumns: number;
  ignoredColumns: number;
  warnings: string[];
  createdAt: string;
}

export type CdprSignatureStatus =
  | 'verified_envelope'
  | 'unsigned_or_legacy'
  | 'hash_mismatch'
  | 'context_missing'
  | 'task_not_found'
  | 'invalid_state'
  | 'invalid_format';

export interface CdprAutoRouteResult {
  filePath: string;
  fileName: string;
  matchedTaskId: number | null;
  matchedTaskCode: string | null;
  matchedBy: 'payload_task_id' | 'payload_task_code' | 'filename' | 'none';
  validFormat: boolean;
  committed: boolean;
  /** B1-4：是否已通过 receiveOfflineResult 同源事务真正入账正式建议表与任务状态。 */
  committedToTask?: boolean;
  mode?: 'preview' | 'routed_receipt_only' | 'committed_offline_result' | 'rejected';
  signatureStatus?: CdprSignatureStatus;
  verificationSummary?: string;
  canCommitInPlace?: boolean;
  taskStatus?: string | null;
  inputManifestSha256?: string | null;
  recCount?: number;
  manifestId?: number;
  errorCode?: string;
  recommendationCount: number;
  previewSummary: string;
  message: string;
}
