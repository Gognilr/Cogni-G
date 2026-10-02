/**
 * 任务六层值表的「字段 → 目标层 + 确保父行存在」唯一实现。
 *
 * 时序窗口聚合写任务（historian-import-service.fillTaskFromWindowStats）与化验文件交接
 * （lims-lab-handoff）共用本模块：同一个字段无论经哪条路径落任务，都落在同一张表。
 * 分层规则（按字段绑定的图谱节点类型）：
 *   source → 原料层（task_raw_materials + task_raw_material_metric_values）
 *   sink   → 产品层（task_product_result_values）
 *   sample → 中间产物层（task_stage_result_values，键列 result_code）
 *   其余设备 / 未绑定 → 工艺层（task_process_metric_values；未绑定归「历史导入」兜底装置区域）
 * 父行（装置区 / 工段 / 装置 / 原料 / 采样点工段）也只在这里创建。
 */
import type Database from 'better-sqlite3';

export interface BoundInfo {
  node_id: string;
  node_type: string;
  display_name: string;
  node_code: string | null;
  parent_area_code: string | null;
  parent_stage_code: string | null;
  field_name: string;
  unit: string | null;
  is_external_send: number;
}

export type TaskValueLayer = 'process' | 'raw_material' | 'product' | 'stage_result';

/** 字段 → 绑定的图谱节点（未绑定返回 undefined）。 */
export function lookupFieldBinding(db: Database.Database, fieldCode: string): BoundInfo | undefined {
  return db.prepare(`
    SELECT n.node_id, n.node_type, n.display_name, n.node_code, n.parent_area_code, n.parent_stage_code,
           fd.field_name, fd.unit, m.is_external_send
    FROM cp_graph_node_metrics m
    JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
    JOIN field_dictionary fd ON fd.field_code = m.field_code
    WHERE m.field_code = ?
  `).get(fieldCode) as BoundInfo | undefined;
}

/** 分层规则的唯一实现。 */
export function layerForBinding(bind: BoundInfo | undefined): TaskValueLayer {
  if (bind && bind.node_type === 'source') return 'raw_material';
  if (bind && bind.node_type === 'sink') return 'product';
  if (bind && bind.node_type === 'sample') return 'stage_result';
  return 'process';
}

/** 一次写任务事务内的父行缓存：同一节点 / 区域只建一次。 */
export class TaskLayerPlacement {
  private readonly areaIds = new Map<string, number>();
  private readonly stageIds = new Map<string, number>();
  private readonly unitByKey = new Map<string, { stageId: number; unitId: number }>();
  private readonly matIds = new Map<string, number>();
  private areaIdx = 0;
  private stageIdx = 0;
  private unitIdx = 0;

  constructor(private readonly db: Database.Database, private readonly taskId: number) {}

  /** 工艺层字段的父行（区域 → 工段 → 装置）；bind 为空 = 兜底「历史导入」装置区域。 */
  processParents(bind: BoundInfo | null): { stageId: number; unitId: number } {
    const key = bind ? bind.node_id : '__fallback__';
    const cached = this.unitByKey.get(key);
    if (cached) return cached;
    const areaCode = bind ? (bind.parent_area_code || '装置区') : '历史导入';
    const stageCode = bind ? (bind.parent_stage_code || '主工段') : '未绑定测点';
    let areaId = this.areaIds.get(areaCode);
    if (areaId === undefined) {
      areaId = this.db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, ?)')
        .run(this.taskId, areaCode, areaCode, this.areaIdx++).lastInsertRowid as number;
      this.areaIds.set(areaCode, areaId);
    }
    const stageKey = `${areaCode}::${stageCode}`;
    let stageId = this.stageIds.get(stageKey);
    if (stageId === undefined) {
      stageId = this.db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, ?)')
        .run(this.taskId, areaId, stageCode, stageCode, this.stageIdx++).lastInsertRowid as number;
      this.stageIds.set(stageKey, stageId);
    }
    const unitCode = bind ? (bind.node_code || bind.node_id.slice(-8)) : 'HIST_IMPORT';
    const unitName = bind ? bind.display_name : '历史导入（未绑定测点）';
    const unitId = this.db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit) VALUES (?, ?, ?, ?, ?, ?, 0)')
      .run(this.taskId, stageId, unitCode, unitName, bind?.node_type ?? 'unit', this.unitIdx++).lastInsertRowid as number;
    const result = { stageId, unitId };
    this.unitByKey.set(key, result);
    return result;
  }

  /** 原料层字段的父行（按绑定节点分组的原料）。 */
  rawMaterial(node: BoundInfo, materialBatchCode: string, sourceNote: string): number {
    let matId = this.matIds.get(node.node_id);
    if (matId === undefined) {
      matId = this.db.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, source_note, is_replaceable) VALUES (?, ?, ?, ?, ?, 1)')
        .run(this.taskId, node.node_code || node.node_id.slice(-8), node.display_name, materialBatchCode, sourceNote).lastInsertRowid as number;
      this.matIds.set(node.node_id, matId);
    }
    return matId;
  }

  /** 中间产物层字段挂的工段：取已建任一工段，没有则建「采样点」兜底工段。 */
  sampleStage(): number {
    const existing = (this.db.prepare('SELECT id FROM task_process_stages WHERE task_id = ? LIMIT 1').get(this.taskId) as { id: number } | undefined)?.id;
    if (existing !== undefined) return existing;
    const areaId = this.db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 0)')
      .run(this.taskId, '历史导入', '历史导入').lastInsertRowid as number;
    return this.db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 0)')
      .run(this.taskId, areaId, '采样点', '采样点').lastInsertRowid as number;
  }
}
