/**
 * V6.1 B4：批次组装草稿的输入/输出契约。
 *
 * 设计边界（务必先读 docs/V6.1/PLAN-导入流水线与生产批次闭环.md 第六章）：
 *  · `production_batches.status` 只有 draft / ready_for_confirmation / confirmed 三态，
 *    本模块不新增平行状态表、不新增迁移；草稿的“事实”全部落在既有表
 *    （batch_material_links / batch_process_windows.confidence·alignment_method /
 *    data_lineage_records.batch_id / production_batches.parent_batch_id）。
 *  · 确认动作最终必须交给既有 `batchLineageService.confirm()`，本模块只负责
 *    “确认前必要事实是否齐全”的结构化校验与草稿补正，不重写确认算法。
 */

export interface BatchAssemblyMaterialLink {
  materialLotId: string;
  relationType?: string;
  quantity?: number | null;
  unit?: string | null;
  ratio?: number | null;
}

/** 来自 G4 对齐建议（或管理员受控表单）的批次草稿事实。 */
export interface BatchAssemblyDraftFacts {
  processCode: string;
  plantCode?: string | null;
  unitCode?: string | null;
  /** 业务批号；生产批次的自然键，唯一定位草稿是否已存在。 */
  batchNo: string;
  batchType?: string;
  startTime?: string | null;
  endTime?: string | null;
  /** 必须是已存在、且 batch_id 归属该批次的过程时间窗。 */
  processWindowId: string;
  materialLots: BatchAssemblyMaterialLink[];
  labLineageIds?: string[];
  productBatchId?: string | null;
  /** 写入 batch_process_windows.confidence，即 6.3 “对齐置信度和方法”事实。 */
  confidence: number;
  /** 写入 batch_process_windows.alignment_method。 */
  alignmentMethod: string;
  note?: string | null;
}

export interface CreateDraftInput {
  suggestion: BatchAssemblyDraftFacts;
  /** 供审计追溯的幂等标识；真正的幂等保证来自 batch_no 自然键 + 写前查重，不靠此字段去重。 */
  idempotencyKey: string;
}

export interface CreateDraftResult {
  batchId: string;
  created: boolean;
  status: string;
  materialLinksAdded: number;
  labLineageBound: number;
  productBound: boolean;
}

export interface UpdateDraftPatch {
  addMaterialLots?: BatchAssemblyMaterialLink[];
  removeMaterialLotIds?: string[];
  processWindowId?: string;
  confidence?: number;
  alignmentMethod?: string;
  labLineageIds?: string[];
  productBatchId?: string | null;
  note?: string | null;
}

export interface UpdateDraftInput {
  batchId: string;
  /** 乐观锁：必须回传 production_batches.updated_at，防止并发覆盖。 */
  expectedUpdatedAt: string;
  patch: UpdateDraftPatch;
}

export interface UpdateDraftResult {
  batchId: string;
  status: string;
  materialLinksAdded: number;
  materialLinksRemoved: number;
  labLineageBound: number;
  productBound: boolean;
}

export interface ConfirmMissingItem {
  field: string;
  reason: string;
  action: string;
}

export interface PreflightResult {
  batchId: string;
  ok: boolean;
  missing: ConfirmMissingItem[];
}

export interface ConfirmBatchAssemblyInput {
  batchId: string;
  processWindowId: string;
  materialLotIds: string[];
  labLineageIds?: string[];
  productBatchId?: string | null;
  confidence: number;
  note?: string | null;
}
