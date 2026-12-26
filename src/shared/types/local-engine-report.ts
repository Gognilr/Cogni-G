/**
 * Batch 1（P0）：无大模型本地确定性 6 章报告契约。
 * 保证离线、零外发、零 LLM 依赖、可追溯。
 */

export type LocalEngineReportChapterKey =
  | 'overview'
  | 'data_readiness'
  | 'boundary_safety'
  | 'historical_comparison'
  | 'action_checklist'
  | 'provenance_limits';

export type LocalEngineReportStatus = 'ok' | 'warning' | 'missing' | 'blocked';

export interface LocalEngineReportMetric {
  label: string;
  value: string;
  status?: LocalEngineReportStatus;
}

export interface LocalEngineReportChapter {
  index: 1 | 2 | 3 | 4 | 5 | 6;
  key: LocalEngineReportChapterKey;
  title: string;
  status: LocalEngineReportStatus;
  summary: string;
  bullets: string[];
  metrics?: LocalEngineReportMetric[];
}

export type LocalEngineReportChartKind = 'target_vs_actual' | 'safety_range_bullet';

export interface LocalEngineReportChart {
  kind: LocalEngineReportChartKind;
  title: string;
  svg: string;
  itemCount: number;
}

export interface LocalEngineReportSkippedChart {
  kind: LocalEngineReportChartKind | 'shap_waterfall' | 'confidence_band';
  reason: string;
}

export interface LocalEngineReport {
  taskId: number;
  taskTitle: string;
  taskStatus: string;
  processCode: string | null;
  generatedAt: string;
  engineVersion: string;
  mode: 'local_deterministic';
  llmUsed: false;
  headline: string;
  overallStatus: LocalEngineReportStatus;
  chapters: LocalEngineReportChapter[];
  charts?: LocalEngineReportChart[];
  skippedCharts?: LocalEngineReportSkippedChart[];
  disclaimer: string;
}
