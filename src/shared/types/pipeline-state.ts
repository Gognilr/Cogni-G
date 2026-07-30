/**
 * V6.1 P1：流水线状态聚合器 DTO。
 *
 * 只读依赖（务必先读）：
 *  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.1、4.2、4.4 小节；
 *  · docs/V6.1/list.md 第三节裁定第 7 条——流水线进度必须由数据库事实实时派生，
 *    不得只保存在前端变量中冒充可恢复状态。
 *
 * 设计边界：
 *  · 状态码用稳定英文枚举；人语文案（"未开始/处理中/需处理/已完成"等）留给渲染层 i18n，
 *    本文件不写中文文案，只写可解释的英文字段名与结构化 detail。
 *  · 六个步骤固定对应 PLAN 4.2 的事实来源表，不新增第七步、不合并步骤。
 */

/** 六个固定步骤，顺序即 PLAN 4.2 表格顺序。 */
export type PipelineStepCode =
  | 'source'
  | 'template'
  | 'mapping'
  | 'quality'
  | 'steady_state'
  | 'batch_assembly';

/** 四态人语状态的稳定英文枚举。 */
export type PipelineStepStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'NEEDS_ACTION' | 'COMPLETED';

/** 单步聚合结果：状态 + 阻断计数 + 待确认计数 + 可解释 detail。 */
export interface PipelineStepState {
  step: PipelineStepCode;
  status: PipelineStepStatus;
  /** 必须人工解决才能推进的阻断项计数（如未映射位号数、未解决质量事件数）。 */
  blockedCount: number;
  /** 已就绪、等待人工确认（非阻断）的计数（如稳态候选窗数、待确认批次数）。 */
  pendingCount: number;
  /** 结构化可解释详情；键名固定，具体见各步骤实现注释，不塞入中文文案。 */
  detail: Record<string, number | string | boolean | null>;
}

/** 顶层回执摘要（PLAN 4.1 顶部回执选择器展示字段）。 */
export interface PipelineReceiptSummary {
  batchId: number;
  fileName: string;
  sourceDeclaredBy: string | null;
  sourceDeclaredAt: string | null;
  importedAt: string;
  importedBy: string | null;
  processCode: string | null;
  templateId: number | null;
  templateName: string | null;
  timeFrom: string | null;
  timeTo: string | null;
  rowCount: number;
  status: string;
  /** 未解决例外数：historian_mapping_exceptions.status='OPEN' 且 import_batch_id=该回执。 */
  unresolvedExceptionCount: number;
}

/** 关联生产批次列表条目（通过三表 JOIN 从该回执派生）。 */
export interface PipelineLinkedProductionBatch {
  id: string;
  batchNo: string;
  processCode: string;
  status: string;
  lockedAt: string | null;
}

/** `pipeline:getState` 的完整聚合结果。 */
export interface PipelineState {
  receipt: PipelineReceiptSummary;
  steps: PipelineStepState[];
  linkedProductionBatches: PipelineLinkedProductionBatch[];
}

export interface PipelineStateGetInput {
  batchId: number;
}
