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
  summary: {
    inputCount: number;
    outcomeCount: number;
    ignoredCount: number;
    numericCount: number;
    missingHighCount: number;
  };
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

export interface CdprAutoRouteResult {
  filePath: string;
  fileName: string;
  matchedTaskId: number | null;
  matchedTaskCode: string | null;
  matchedBy: 'payload_task_id' | 'payload_task_code' | 'filename' | 'none';
  validFormat: boolean;
  committed: boolean;
  recommendationCount: number;
  previewSummary: string;
  message: string;
}
