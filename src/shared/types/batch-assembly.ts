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
  /** B1-5：单机档无原料批轻量成批标记，明确提示原料血缘缺失。 */
  materialLineageMissing?: boolean;
  /** B1-5：诚实血缘状态标签（如 ['material_lineage_missing']）。 */
  lineageFlags?: string[];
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
  /** B1-5：非阻断提示（如单机档轻量成批未关联原料批）。 */
  warnings?: string[];
  /** B1-5：诚实血缘状态标签（如 ['material_lineage_missing']）。 */
  lineageFlags?: string[];
  /** B1-5：当前批次是否缺失原料批血缘关联。 */
  materialLineageMissing?: boolean;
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

/**
 * V6.7 J43：组装向导三处绑定入口的**服务端候选**。
 *
 * 为什么必须由服务端算：原料批 / 化验血缘 / 产品批的主键分别是
 * `mlot_<32hex>`、UUID、`pb_<32hex>`——首客真机上一条都不可能被人记住或猜出来
 * （实测 `mlot_09e71b33f57a41a204e793d9cc7bee4e`）。候选口径必须与
 * `bindMaterialLots` / `bindLabLineage` / `bindProductBatch` 的受理条件逐条同源，
 * 否则界面会把注定被拒的项摆上来让人白选。
 */
export interface AssemblyMaterialCandidate {
  id: string;
  materialCode: string;
  materialName: string | null;
  supplierId: string | null;
  receivedAt: string | null;
  quantity: number | null;
  quantityUnit: string | null;
}

export interface AssemblyLabCandidate {
  id: string;
  fieldCode: string | null;
  fieldName: string | null;
  qualityGrade: string | null;
  verificationStatus: string | null;
  timestamp: string | null;
}

export interface AssemblyProductCandidate {
  id: string;
  batchNo: string;
  productCode: string | null;
  batchType: string;
  alreadyLinked: boolean;
}

export interface AssemblyCandidates {
  batchId: string;
  processCode: string;
  /** 候选化验血缘的取值时间范围（批次过程窗的并集）；为 null 表示不限时段。 */
  labScope: { from: string | null; to: string | null };
  materialLots: AssemblyMaterialCandidate[];
  labLineage: AssemblyLabCandidate[];
  productBatches: AssemblyProductCandidate[];
  /** 各类候选是否被上限截断，界面据此提示「还有更多，请先缩小范围」。 */
  truncated: { materialLots: boolean; labLineage: boolean; productBatches: boolean };
}
