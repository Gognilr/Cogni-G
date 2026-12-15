import { getDatabase } from '../main/database';
import {
  DeviceAreaTemplate, ProcessStageTemplate, ProcessUnitTemplate,
  ProcessMetricDefinition, StageResultDefinition, ProductQualityMetricDefinition,
  DeviceArea, ProcessStage, ProcessUnit, ProcessMetricValue,
  StageResultValue, ProductMetricValue, RawMaterialCondition, RawMaterialMetricValue,
  TaskDetail, ProcessEvent, DataQualityFlag, QualityLagConfig, MLPredictionResult
} from '../shared/types';
import { taskRepository } from './task-repository';
import { batchTraceService } from '../services/batch-trace-service';
import { predictionObservationService } from '../services/prediction-observation-service';
import { inspectTaskValueEvidence } from '../services/task-value-evidence-service';
import { assertTaskValuesWritable, assertValueRowWritable } from '../shared/scaleup-deduction-exclusion';
import { assertTaskInputsWritable } from '../shared/task-input-lifecycle';
import { createProcessHistorianReader } from '../services/authorized-historian-reader';
import { wallTimeToEpochSeconds } from '../services/historian-field-read-service';

/**
 * V6.7 J53：预测台账自动登记的记账人。
 * 它确实不是某个人——这一步由预测落库触发，没有操作者点过按钮。
 * 写一个具体人名在这里就是拿别人顶替真实来源（身份回退会换掉判据的主语）。
 */
const ML_PREDICTION_LEDGER_ACTOR = 'system_ml_predict';

// E-3 安全修复：4 个 value 表的可更新列白名单（防动态列名 SQL 注入）。
// 主键 id / task_id / 各外键 不在白名单内，杜绝注入与误更关键列。
// 列清单严格对齐 database.ts 各表 schema（排除主键 id 与外键 task_id/*_id）
const UPDATABLE_COLS: Record<string, Set<string>> = {
  task_raw_material_metric_values: new Set([
    'field_code', 'field_name', 'value_number', 'value_text', 'unit', 'is_external_send', 'expert_comment',
  ]),
  task_process_metric_values: new Set([
    'field_code', 'field_name', 'setpoint_value', 'actual_value', 'average_value', 'max_value', 'min_value',
    'fluctuation_value', 'unit', 'is_external_send', 'expert_comment', 'cpk', 'exceed_duration_minutes',
    'process_state', 'current_value', 'value_t_minus_1', 'value_t_minus_2', 'sample_interval_mins',
  ]),
  task_stage_result_values: new Set([
    'result_code', 'result_name', 'current_value_number', 'current_value_text',
    'target_value_number', 'target_value_text', 'deviation_value', 'conclusion_flag', 'unit',
    'sample_process_state', 'sample_time_minutes',
  ]),
  task_product_result_values: new Set([
    'field_code', 'field_name', 'current_value_number', 'target_value_number', 'actual_value_number',
    'current_value_text', 'target_value_text', 'actual_value_text',
    'deviation_value', 'grade_result', 'conclusion_flag', 'unit',
  ]),
  quality_lag_configs: new Set([
    'quality_field_code', 'process_field_code', 'lag_minutes_min', 'lag_minutes_max', 'aggregation', 'note', 'enabled',
  ]),
  raw_material_catalog: new Set([
    'material_code', 'material_name', 'material_category', 'default_unit', 'description', 'is_active', 'sort_order',
  ]),
  raw_material_catalog_metrics: new Set([
    'field_code', 'field_name', 'unit', 'data_type', 'sort_order', 'enabled', 'description',
  ]),
};

/**
 * 构建 SET 子句，仅保留白名单内的合法列名，过滤注入/非法 key。
 * @returns { fields, values } 或 null（无合法字段时）
 */
function buildSafeUpdate(table: string, data: Record<string, unknown>): { fields: string[]; values: unknown[] } | null {
  const allowed = UPDATABLE_COLS[table];
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (!allowed || !allowed.has(key)) continue; // 非白名单列直接跳过
    fields.push(`${key} = ?`);
    // SQLite 不接受 boolean，统一归一化为 0/1
    values.push(typeof val === 'boolean' ? (val ? 1 : 0) : val);
  }
  return fields.length > 0 ? { fields, values } : null;
}

export class ProcessRepository {
  getTaskDetail(taskId: number): TaskDetail | null {
    const task = taskRepository.getTaskById(taskId);
    if (!task) return null;

    const rawMaterialMetrics = this.getTaskRawMaterialMetrics(taskId);
    const processMetricValues = this.getTaskProcessMetricValues(taskId);
    const stageResultValues = this.getTaskStageResultValues(taskId);
    const productResultValues = this.getTaskProductResultValues(taskId);
    const valueEvidence = inspectTaskValueEvidence(taskId, task.production_batch_id ?? null);
    const { byEntity, ...basis } = valueEvidence;

    return {
      task: { ...task, value_evidence_basis: basis },
      raw_materials: this.getTaskRawMaterials(taskId),
      raw_material_metrics: rawMaterialMetrics.map(row => ({ ...row, evidence_state: byEntity[`task_raw_material_metric_value:${row.id}`] })),
      device_areas: this.getTaskDeviceAreas(taskId),
      process_stages: this.getTaskProcessStages(taskId),
      process_units: this.getTaskProcessUnits(taskId),
      process_metric_values: processMetricValues.map(row => ({ ...row, evidence_state: byEntity[`task_process_metric_value:${row.id}`] })),
      stage_result_values: stageResultValues.map(row => ({ ...row, evidence_state: byEntity[`task_stage_result_value:${row.id}`] })),
      product_result_values: productResultValues.map(row => ({ ...row, evidence_state: byEntity[`task_product_result_value:${row.id}`] })),
    };
  }

  saveTaskRawMaterial(taskId: number, material: Omit<RawMaterialCondition, 'id' | 'task_id'>): RawMaterialCondition {
    const db = getDatabase();
    assertTaskInputsWritable(db, taskId);
    const stmt = db.prepare(`
      INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code,
        supplier_code, source_note, is_replaceable, procurement_constraint, raw_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      taskId, material.material_type_code, material.material_type_name,
      material.material_batch_code || null, material.supplier_code || null,
      material.source_note || null, material.is_replaceable ? 1 : 0,
      material.procurement_constraint || null, material.raw_note || null
    );
    const saved = this.getTaskRawMaterialById(result.lastInsertRowid as number)!;
    batchTraceService.ensureTaskBatchTrace(taskId);
    return saved;
  }

  getTaskRawMaterials(taskId: number): RawMaterialCondition[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_raw_materials WHERE task_id = ?').all(taskId) as RawMaterialCondition[];
  }

  getTaskRawMaterialById(id: number): RawMaterialCondition | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM task_raw_materials WHERE id = ?').get(id) as RawMaterialCondition) || null;
  }

  saveTaskRawMaterialMetrics(taskId: number, rawMaterialId: number, metrics: Omit<RawMaterialMetricValue, 'id' | 'task_id' | 'task_raw_material_id'>[]): void {
    const db = getDatabase();
    assertTaskValuesWritable(db, taskId); // S4-2c：放大推演任务的值行只读
    if (!Number.isSafeInteger(rawMaterialId) || rawMaterialId <= 0 ||
        !db.prepare('SELECT 1 FROM task_raw_materials WHERE id=? AND task_id=?').get(rawMaterialId, taskId)) {
      throw Object.assign(new Error('原料记录不可用或与当前任务不符'), { errorCode: 'INVALID_MATERIAL_PARENT' });
    }
    const stmt = db.prepare(`
      INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name,
        value_number, value_text, unit, is_external_send, expert_comment)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof metrics) => {
      for (const m of items) {
        stmt.run(taskId, rawMaterialId, m.field_code, m.field_name,
          m.value_number ?? null, m.value_text ?? null, m.unit ?? null,
          m.is_external_send ? 1 : 0, m.expert_comment ?? null);
      }
    });
    insertMany(metrics);
  }

  getTaskRawMaterialMetrics(taskId: number): RawMaterialMetricValue[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_raw_material_metric_values WHERE task_id = ?').all(taskId) as RawMaterialMetricValue[];
  }

  updateTaskRawMaterialMetricValue(id: number, data: Partial<RawMaterialMetricValue>): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_raw_material_metric_values', id, data as Record<string, unknown>);
    const safe = buildSafeUpdate('task_raw_material_metric_values', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE task_raw_material_metric_values SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  deleteTaskRawMaterialMetricValue(id: number): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_raw_material_metric_values', id);
    db.prepare('DELETE FROM task_raw_material_metric_values WHERE id = ?').run(id);
  }

  deleteTaskRawMaterial(id: number): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_raw_materials', id);
    db.prepare('DELETE FROM task_raw_material_metric_values WHERE task_raw_material_id = ?').run(id);
    db.prepare('DELETE FROM task_raw_materials WHERE id = ?').run(id);
  }

  saveTaskDeviceAreas(taskId: number, areas: Omit<DeviceArea, 'id' | 'task_id'>[]): void {
    const db = getDatabase();
    assertTaskInputsWritable(db, taskId);
    const stmt = db.prepare(`
      INSERT INTO task_device_areas (task_id, area_code, area_name, area_index, constraint_summary, expert_note)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof areas) => {
      for (const a of items) {
        stmt.run(taskId, a.area_code, a.area_name, a.area_index, a.constraint_summary ?? null, a.expert_note ?? null);
      }
    });
    insertMany(areas);
  }

  getTaskDeviceAreas(taskId: number): DeviceArea[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_device_areas WHERE task_id = ? ORDER BY area_index').all(taskId) as DeviceArea[];
  }

  deleteTaskDeviceArea(id: number): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_device_areas', id);
    db.transaction((areaId: number) => {
      const stages = db.prepare('SELECT id FROM task_process_stages WHERE task_device_area_id = ?').all(areaId) as { id: number }[];
      for (const stage of stages) {
        const units = db.prepare('SELECT id FROM task_process_units WHERE task_process_stage_id = ?').all(stage.id) as { id: number }[];
        for (const unit of units) {
          db.prepare('DELETE FROM task_process_metric_values WHERE task_process_unit_id = ?').run(unit.id);
        }
        db.prepare('DELETE FROM task_process_units WHERE task_process_stage_id = ?').run(stage.id);
        db.prepare('DELETE FROM task_stage_result_values WHERE task_process_stage_id = ?').run(stage.id);
      }
      db.prepare('DELETE FROM task_process_stages WHERE task_device_area_id = ?').run(areaId);
      db.prepare('DELETE FROM task_device_areas WHERE id = ?').run(areaId);
    })(id);
  }

  /**
   * #14②：区级删除——清空某任务下指定区块的全部录入数据（原料 / 中间产物 / 产品质量）。
   * 与 deleteTaskDeviceArea（装置区域）对应，供任务数据编辑页三区删除按钮调用。
   */
  clearTaskSection(taskId: number, section: 'raw' | 'stage' | 'product'): void {
    const db = getDatabase();
    assertTaskValuesWritable(db, taskId);
    if (section === 'raw') {
      db.transaction(() => {
        db.prepare('DELETE FROM task_raw_material_metric_values WHERE task_id = ?').run(taskId);
        db.prepare('DELETE FROM task_raw_materials WHERE task_id = ?').run(taskId);
      })();
    } else if (section === 'stage') {
      db.prepare('DELETE FROM task_stage_result_values WHERE task_id = ?').run(taskId);
    } else if (section === 'product') {
      db.prepare('DELETE FROM task_product_result_values WHERE task_id = ?').run(taskId);
    } else {
      throw new Error(`未知区块: ${section}`);
    }
  }

  saveTaskProcessStages(taskId: number, deviceAreaId: number, stages: Omit<ProcessStage, 'id' | 'task_id' | 'task_device_area_id'>[]): void {
    const db = getDatabase();
    assertTaskInputsWritable(db, taskId);
    const stmt = db.prepare(`
      INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index, stage_goal, stage_constraint, stage_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof stages) => {
      for (const s of items) {
        stmt.run(taskId, deviceAreaId, s.stage_code, s.stage_name, s.stage_index,
          s.stage_goal ?? null, s.stage_constraint ?? null, s.stage_note ?? null);
      }
    });
    insertMany(stages);
  }

  getTaskProcessStages(taskId: number): ProcessStage[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_process_stages WHERE task_id = ? ORDER BY stage_index').all(taskId) as ProcessStage[];
  }

  saveTaskProcessUnits(taskId: number, stageId: number, units: Omit<ProcessUnit, 'id' | 'task_id' | 'task_process_stage_id'>[]): void {
    const db = getDatabase();
    assertTaskInputsWritable(db, taskId);
    const stmt = db.prepare(`
      INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit, constraint_summary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof units) => {
      for (const u of items) {
        stmt.run(taskId, stageId, u.unit_code, u.unit_name, u.unit_type, u.unit_index,
          u.is_key_unit ? 1 : 0, u.constraint_summary ?? null);
      }
    });
    insertMany(units);
  }

  getTaskProcessUnits(taskId: number): ProcessUnit[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_process_units WHERE task_id = ? ORDER BY unit_index').all(taskId) as ProcessUnit[];
  }

  saveTaskProcessMetricValues(taskId: number, stageId: number, unitId: number, metrics: Omit<ProcessMetricValue, 'id' | 'task_id' | 'task_process_stage_id' | 'task_process_unit_id'>[]): void {
    const db = getDatabase();
    assertTaskValuesWritable(db, taskId);
    const stmt = db.prepare(`
      INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name,
        setpoint_value, actual_value, average_value, max_value, min_value, fluctuation_value, unit, is_external_send, expert_comment)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof metrics) => {
      for (const m of items) {
        stmt.run(taskId, stageId, unitId, m.field_code, m.field_name,
          m.setpoint_value ?? null, m.actual_value ?? null, m.average_value ?? null,
          m.max_value ?? null, m.min_value ?? null, m.fluctuation_value ?? null,
          m.unit ?? null, m.is_external_send ? 1 : 0, m.expert_comment ?? null);
      }
    });
    insertMany(metrics);
  }

  getTaskProcessMetricValues(taskId: number): ProcessMetricValue[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_process_metric_values WHERE task_id = ?').all(taskId) as ProcessMetricValue[];
  }

  updateTaskProcessMetricValue(id: number, data: Partial<ProcessMetricValue>): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_process_metric_values', id, data as Record<string, unknown>);
    const safe = buildSafeUpdate('task_process_metric_values', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE task_process_metric_values SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  saveTaskStageResultValues(taskId: number, stageId: number, results: Omit<StageResultValue, 'id' | 'task_id' | 'task_process_stage_id'>[]): void {
    const db = getDatabase();
    assertTaskValuesWritable(db, taskId);
    const stmt = db.prepare(`
      INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name,
        current_value_number, current_value_text, target_value_number, target_value_text, deviation_value, conclusion_flag, unit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof results) => {
      for (const r of items) {
        stmt.run(taskId, stageId, r.result_code, r.result_name,
          r.current_value_number ?? null, r.current_value_text ?? null,
          r.target_value_number ?? null, r.target_value_text ?? null,
          r.deviation_value ?? null, r.conclusion_flag ?? null, r.unit ?? null);
      }
    });
    insertMany(results);
  }

  getTaskStageResultValues(taskId: number): StageResultValue[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_stage_result_values WHERE task_id = ?').all(taskId) as StageResultValue[];
  }

  updateTaskStageResultValue(id: number, data: Partial<StageResultValue>): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_stage_result_values', id, data as Record<string, unknown>);
    const safe = buildSafeUpdate('task_stage_result_values', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE task_stage_result_values SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  saveTaskProductResultValues(taskId: number, products: Omit<ProductMetricValue, 'id' | 'task_id'>[]): void {
    const db = getDatabase();
    assertTaskValuesWritable(db, taskId);
    const stmt = db.prepare(`
      INSERT INTO task_product_result_values (task_id, field_code, field_name,
        current_value_number, target_value_number, actual_value_number,
        current_value_text, target_value_text, actual_value_text,
        deviation_value, grade_result, conclusion_flag, unit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof products) => {
      for (const p of items) {
        stmt.run(taskId, p.field_code, p.field_name,
          p.current_value_number ?? null, p.target_value_number ?? null, p.actual_value_number ?? null,
          p.current_value_text ?? null, p.target_value_text ?? null, p.actual_value_text ?? null,
          p.deviation_value ?? null, p.grade_result ?? null, p.conclusion_flag ?? null, p.unit ?? null);
      }
    });
    insertMany(products);
    batchTraceService.ensureTaskBatchTrace(taskId);
  }

  getTaskProductResultValues(taskId: number): ProductMetricValue[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_product_result_values WHERE task_id = ?').all(taskId) as ProductMetricValue[];
  }

  deleteTaskProductResultValue(id: number): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_product_result_values', id);
    db.prepare('DELETE FROM task_product_result_values WHERE id = ?').run(id);
  }

  updateTaskProductResultValue(id: number, data: Partial<ProductMetricValue>): void {
    const db = getDatabase();
    assertValueRowWritable(db, 'task_product_result_values', id, data as Record<string, unknown>);
    const safe = buildSafeUpdate('task_product_result_values', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE task_product_result_values SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  // ─── Phase 5 clean-cut：四层模板 CRUD 方法已删除 ───────────────────────────
  // device_area_templates / process_stage_templates / process_unit_templates /
  // process_metric_definitions / stage_result_definitions / product_quality_metric_definitions
  // 六张表已在 database.ts Phase 5 迁移中 DROP；相关 IPC handler 和 preload 条目同步清理。
  // 任务实例表（task_device_areas / task_process_* / task_raw_materials 等）永久保留。

  // TOMBSTONE stubs —四层模板方法已删除，保留签名避免现存旧引用编译报错
  listDeviceAreaTemplates(): never[] { return []; }
  updateDeviceAreaTemplate(_id: number, _d: unknown): null { return null; }
  listProcessStageTemplates(_id: number): never[] { return []; }
  createProcessStageTemplate(_d: unknown): never { throw new Error('已删除'); }
  updateProcessStageTemplate(_id: number, _d: unknown): null { return null; }
  listProcessUnitTemplates(_id: number): never[] { return []; }
  createProcessUnitTemplate(_d: unknown): never { throw new Error('已删除'); }
  updateProcessUnitTemplate(_id: number, _d: unknown): null { return null; }
  listMetricDefinitions(_id: number): never[] { return []; }
  createProcessMetricDefinition(_d: unknown): never { throw new Error('已删除'); }
  updateProcessMetricDefinition(_id: number, _d: unknown): null { return null; }
  listStageResultDefinitions(_id: number): never[] { return []; }
  createStageResultDefinition(_d: unknown): never { throw new Error('已删除'); }
  updateStageResultDefinition(_id: number, _d: unknown): null { return null; }
  listProductMetricDefinitions(): never[] { return []; }
  createProductMetricDefinition(_d: unknown): never { throw new Error('已删除'); }
  deleteProductMetricDefinition(_id: number): void {}
  updateProductMetricDefinition(_id: number, _d: unknown): null { return null; }
  listAllProcessMetricDefinitions(): never[] { return []; }

  /** 读取标准字段模板库（供前端快速填充字段属性） */
  listFieldTemplates(): Array<{
    id: number; template_name: string; standard_field_type: string;
    sensitivity_level: string; default_unit: string | null;
    description: string | null; typical_range_min: number | null; typical_range_max: number | null;
  }> {
    const db = getDatabase();
    return db.prepare('SELECT * FROM standard_field_templates ORDER BY id').all() as any[];
  }

  /** 统一读取全部字段脱敏元数据（供脱敏管道5级匹配使用）。
   *  Phase 5 clean-cut：四层定义表已 DROP，仅保留：
   *    - raw_material_metric_definitions（原料目录检验字段，未删）
   *    - field_dictionary（字段字典，Phase 3 §2 换源后的唯一元数据源）
   */
  listAllFieldMetadata(): Array<{ category: string; field_code: string; standard_field_type: string | null; sensitivity_level: string | null }> {
    const db = getDatabase();
    return db.prepare(`
      SELECT 'raw_material' AS category, field_code,
             standard_field_type, sensitivity_level
      FROM raw_material_metric_definitions WHERE enabled = 1
      UNION ALL
      SELECT CASE field_category
               WHEN 'process'      THEN 'metric'
               WHEN 'intermediate' THEN 'result'
               WHEN 'raw_material' THEN 'raw_material'
               WHEN 'product'      THEN 'product'
               ELSE COALESCE(field_category, 'metric')
             END AS category,
             field_code, standard_field_type, sensitivity_level
      FROM field_dictionary
    `).all() as Array<{ category: string; field_code: string; standard_field_type: string | null; sensitivity_level: string | null }>;
  }

  saveProcessEvent(taskId: number, event: Partial<Omit<ProcessEvent, 'id'>>): ProcessEvent {
    const db = getDatabase();
    const result = db.prepare(`
      INSERT INTO task_process_events (task_id, event_type, event_description, relative_time_minutes, duration_minutes, severity, is_external_send)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(taskId, event.event_type, event.event_description ?? null,
      event.relative_time_minutes ?? null, event.duration_minutes ?? null,
      event.severity ?? 'medium', event.is_external_send ? 1 : 0);
    return db.prepare('SELECT * FROM task_process_events WHERE id = ?').get(result.lastInsertRowid) as ProcessEvent;
  }

  listProcessEvents(taskId: number): ProcessEvent[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_process_events WHERE task_id = ? ORDER BY relative_time_minutes').all(taskId) as ProcessEvent[];
  }

  deleteProcessEvent(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM task_process_events WHERE id = ?').run(id);
  }

  saveDataQualityFlag(taskId: number, flag: Partial<Omit<DataQualityFlag, 'id' | 'task_id'>>): DataQualityFlag {
    const db = getDatabase();
    assertTaskInputsWritable(db, taskId);
    const result = db.prepare(`
      INSERT INTO task_data_quality_flags (task_id, field_code, quality_type, quality_note, affected_duration_minutes)
      VALUES (?, ?, ?, ?, ?)
    `).run(taskId, flag.field_code, flag.quality_type, flag.quality_note ?? null, flag.affected_duration_minutes ?? null);
    return db.prepare('SELECT * FROM task_data_quality_flags WHERE id = ?').get(result.lastInsertRowid) as DataQualityFlag;
  }

  hasQualityFlagField(taskId: number, fieldCode: string): boolean {
    return !!getDatabase().prepare(`SELECT 1 FROM task_raw_material_metric_values WHERE task_id=@taskId AND field_code=@fieldCode
      UNION ALL SELECT 1 FROM task_process_metric_values WHERE task_id=@taskId AND field_code=@fieldCode
      UNION ALL SELECT 1 FROM task_stage_result_values WHERE task_id=@taskId AND result_code=@fieldCode
      UNION ALL SELECT 1 FROM task_product_result_values WHERE task_id=@taskId AND field_code=@fieldCode LIMIT 1`)
      .get({ taskId, fieldCode });
  }

  /** Only invoked with an exact, session-verified manual row by the owning IPC transaction. */
  removeManualFlag(taskId: number, flagId: number): void {
    const db = getDatabase();
    if (!db.inTransaction) throw new Error('撤销标记需要审计事务');
    assertTaskValuesWritable(db, taskId);
    const changed = db.prepare('DELETE FROM task_data_quality_flags WHERE task_id=? AND id=?').run(taskId, flagId);
    if (changed.changes !== 1) throw new Error('标记不存在或已变化');
  }

  listDataQualityFlags(taskId: number): DataQualityFlag[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM task_data_quality_flags WHERE task_id = ?').all(taskId) as DataQualityFlag[];
  }

  listLagConfigs(): QualityLagConfig[] {
    const db = getDatabase();
    // 返回全部（含禁用），前端自行区分展示
    return db.prepare('SELECT * FROM quality_lag_configs ORDER BY id').all() as QualityLagConfig[];
  }

  updateLagConfig(id: number, data: Partial<QualityLagConfig>): void {
    const db = getDatabase();
    const safe = buildSafeUpdate('quality_lag_configs', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE quality_lag_configs SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  deleteLagConfig(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM quality_lag_configs WHERE id = ?').run(id);
  }

  saveLagConfig(config: Partial<Omit<QualityLagConfig, 'id'>>): QualityLagConfig {
    const db = getDatabase();
    const result = db.prepare(`
      INSERT INTO quality_lag_configs (quality_field_code, process_field_code, lag_minutes_min, lag_minutes_max, aggregation, note, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(config.quality_field_code, config.process_field_code,
      config.lag_minutes_min ?? 0, config.lag_minutes_max ?? 0,
      config.aggregation ?? 'mean', config.note ?? null, config.enabled ? 1 : 0);
    return db.prepare('SELECT * FROM quality_lag_configs WHERE id = ?').get(result.lastInsertRowid) as QualityLagConfig;
  }

  /**
   * G2: 物理边界沙箱 — 查询 process_metric_definitions 中的安全阈值。
   * 同时搜索 raw_material_metric_definitions / product_quality_metric_definitions，
   * 以覆盖原料与产品字段。
   */
  getFieldSafeRange(fieldCode: string): { safe_range_min: number | null; safe_range_max: number | null } {
    const db = getDatabase();
    type RangeRow = { safe_range_min: number | null; safe_range_max: number | null } | undefined;
    // CogniGraph Phase 3（§2 换源）：字段字典为安全区间的首要数据源。
    // 迁移脚本已把四层定义表的 safe_range 灌入 field_dictionary，后续删四层表后此处仍可用。
    // 字典未命中时回退到下方四层定义表 / industrial_limits（过渡期安全，Phase 5 删表后回退分支自然失效）。
    try {
      const r0 = db.prepare(
        'SELECT safe_range_min, safe_range_max FROM field_dictionary WHERE field_code = ? LIMIT 1'
      ).get(fieldCode) as RangeRow;
      if (r0 && (r0.safe_range_min !== null || r0.safe_range_max !== null)) {
        return { safe_range_min: r0.safe_range_min ?? null, safe_range_max: r0.safe_range_max ?? null };
      }
    } catch { /* field_dictionary 不存在（旧库未迁移），跳过 */ }
    // Phase 5 clean-cut：process_metric_definitions / product_quality_metric_definitions 已 DROP，
    // 回退到 raw_material_metric_definitions（保留）和 industrial_limits（最终兜底）。
    try {
      const r2 = db.prepare(
        'SELECT safe_range_min, safe_range_max FROM raw_material_metric_definitions WHERE field_code = ? LIMIT 1'
      ).get(fieldCode) as RangeRow;
      if (r2 && (r2.safe_range_min !== null || r2.safe_range_max !== null)) {
        return { safe_range_min: r2.safe_range_min ?? null, safe_range_max: r2.safe_range_max ?? null };
      }
    } catch { /* 跳过 */ }
    // 最终兜底：industrial_limits（工业物理极值表，无 FK 约束，针状焦字段均已写入）
    try {
      const r4 = db.prepare(
        'SELECT min_value AS safe_range_min, max_value AS safe_range_max FROM industrial_limits WHERE param_code = ? LIMIT 1'
      ).get(fieldCode) as RangeRow;
      if (r4 && (r4.safe_range_min !== null || r4.safe_range_max !== null)) {
        return { safe_range_min: r4.safe_range_min ?? null, safe_range_max: r4.safe_range_max ?? null };
      }
    } catch { /* 跳过 */ }
    return { safe_range_min: null, safe_range_max: null };
  }

  getHistoricalParamStats(fieldCode: string): { mean: number; std: number; min: number; max: number; count: number } | null {
    const db = getDatabase();
    const row = db.prepare(`
      SELECT AVG(actual_value) as mean_val, 
             COUNT(*) as cnt,
             MIN(actual_value) as min_val,
             MAX(actual_value) as max_val
      FROM task_process_metric_values 
      WHERE field_code = ? 
        AND actual_value IS NOT NULL
        AND task_id IN (SELECT id FROM analysis_tasks WHERE task_status = 'archived' AND task_type <> 'scale_up_deduction')
    `).get(fieldCode) as { mean_val: number | null; cnt: number; min_val: number | null; max_val: number | null };
    if (!row || row.cnt === 0) return null;
    const rows = db.prepare(`
      SELECT actual_value FROM task_process_metric_values 
      WHERE field_code = ? 
        AND actual_value IS NOT NULL
        AND task_id IN (SELECT id FROM analysis_tasks WHERE task_status = 'archived' AND task_type <> 'scale_up_deduction')
    `).all(fieldCode) as { actual_value: number }[];
    if (rows.length === 0) return null;
    const values = rows.map(r => r.actual_value);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length;
    const std = Math.sqrt(variance);
    return { mean, std, min: Math.min(...values), max: Math.max(...values), count: values.length };
  }

  /**
   * P1-1：字段历史分位数包（P10/P25/P50/P75/P90 + recent_mean）。
   *
   * 数据源优先级：规范时序读数（该 field ≥100 点）> 归档/历史任务实例值（≥10 条，
   * 跨三张指标表 UNION）。样本不足返回 null——宁缺毋滥，样本不足的分位数是噪声（验收①）。
   *
   * 分位数口径：排序后取第 ⌈N×p⌉ 行（1-indexed → idx=⌈N×p⌉−1，边界 clamp）。
   * recent_mean = 最近 10 条均值（规范时序按 sampled_at DESC；任务实例按 task_id DESC 近似时序）。
   *
   * p25/p75 供 P1-3 黄金批次对照的 IQR 归一化使用（IQR=p75−p25）。
   *
   * M10 `asOf`（可选，任务证据窗末）：把 historian 侧的统计截止到该时刻。
   *   证据窗在数周前的历史任务，「最近 10 条」若按当下解释，取的是这批数据**之后**才产生的值——
   *   用未来解释过去。传入 asOf 后 recent 与分位数都只看窗末之前的历史。
   *   截断后样本不足 10 条同样返回 null（不放宽阈值凑数）。
   *   任务实例值那条退路按 task_id 近似时序，没有可靠时间列，故不做时间截断——
   *   它本就是「样本不足时的近似口径」，此处如实保持，不假装它也按时间对齐。
   */
  getFieldHistoricalPercentiles(fieldCode: string, asOf?: string | null): {
    p10: number; p25: number; p50: number; p75: number; p90: number; recent_mean: number; n: number;
  } | null {
    const db = getDatabase();
    const isFin = (v: unknown): v is number => typeof v === 'number' && isFinite(v);
    const pct = (sorted: number[], p: number): number => {
      const N = sorted.length;
      const idx = Math.min(N - 1, Math.max(0, Math.ceil(N * p) - 1));
      return sorted[idx];
    };

    // Read the newest unique canonical keys in bounded descending pages. A fixed
    // top-K buffer prevents scanning/materializing the full history.
    const histValues = this.readRecentCanonicalFieldValues(db, fieldCode, 5000, asOf);

    let ordered: number[]; // recency DESC
    if (histValues.length >= 100) {
      ordered = histValues.filter(isFin);
    } else {
      const taskRows = db.prepare(`
        SELECT v FROM (
          SELECT actual_value AS v, task_id AS tid FROM task_process_metric_values
            WHERE field_code = ? AND actual_value IS NOT NULL
            AND task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
          UNION ALL
          SELECT value_number AS v, task_id AS tid FROM task_raw_material_metric_values
            WHERE field_code = ? AND value_number IS NOT NULL
            AND task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
          UNION ALL
          SELECT actual_value_number AS v, task_id AS tid FROM task_product_result_values
            WHERE field_code = ? AND actual_value_number IS NOT NULL
            AND task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
        ) ORDER BY tid DESC
      `).all(fieldCode, fieldCode, fieldCode) as { v: number }[];
      ordered = taskRows.map(r => r.v).filter(isFin);
    }

    if (ordered.length < 10) return null;

    const recentVals = ordered.slice(0, 10);
    const recent_mean = Math.round((recentVals.reduce((a, b) => a + b, 0) / recentVals.length) * 10000) / 10000;
    const sorted = [...ordered].sort((a, b) => a - b);
    const r4 = (x: number) => Math.round(x * 10000) / 10000;
    return {
      p10: r4(pct(sorted, 0.10)),
      p25: r4(pct(sorted, 0.25)),
      p50: r4(pct(sorted, 0.50)),
      p75: r4(pct(sorted, 0.75)),
      p90: r4(pct(sorted, 0.90)),
      recent_mean,
      n: sorted.length,
    };
  }

  /** Resolve only explicitly applicable processes and retain a bounded newest-first unique key set. */
  private readRecentCanonicalFieldValues(db: ReturnType<typeof getDatabase>, fieldCode: string, limit: number, asOf?: string | null): number[] {
    return db.transaction(() => this.readRecentCanonicalFieldValuesSnapshot(db, fieldCode, limit, asOf))();
  }

  private readRecentCanonicalFieldValuesSnapshot(db: ReturnType<typeof getDatabase>, fieldCode: string, limit: number, asOf?: string | null): number[] {
    let end: string | undefined;
    if (typeof asOf === 'string' && asOf.trim()) {
      const match = asOf.trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?Z?$/);
      if (!match) return [];
      end = `${match[1]}T${match[2]}`;
      try { wallTimeToEpochSeconds(end); } catch { return []; }
    }
    const definition = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get(fieldCode) as
      { process_code: string | null } | undefined;
    if (!definition) return [];
    let processCodes: string[];
    if (definition.process_code) {
      processCodes = db.prepare('SELECT process_code FROM process_defs WHERE process_code=?').get(definition.process_code)
        ? [definition.process_code] : [];
    } else {
      processCodes = (db.prepare(`SELECT DISTINCT n.process_code AS processCode
        FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id
        JOIN process_defs p ON p.process_code=n.process_code
        WHERE m.field_code=? AND n.process_code IS NOT NULL ORDER BY n.process_code`).all(fieldCode) as Array<{ processCode: string }>)
        .map(row => row.processCode);
    }
    if (!processCodes.length) return [];

    const retained: Array<{ sampledAt: string; value: number }> = [];
    const retainedKeys = new Set<string>();
    for (const processCode of processCodes) {
      const reader = createProcessHistorianReader(db, { processCode, purpose: 'preview' });
      let cursor: string | undefined;
      let stopThisProcess = false;
      while (!stopThisProcess) {
        const page = reader.readFieldSeries({ fieldCode, ...(end ? { end } : {}), pageSize: Math.min(limit, 500),
          order: 'desc', ...(cursor ? { cursor } : {}) });
        for (const point of page.points) {
          const key = `${point.fieldCode}\u0000${point.sampledAt}`;
          if (retainedKeys.has(key)) continue;
          if (retained.length >= limit && point.sampledAt <= retained[retained.length - 1].sampledAt) {
            stopThisProcess = true;
            break;
          }
          let low = 0, high = retained.length;
          while (low < high) {
            const mid = (low + high) >>> 1;
            if (retained[mid].sampledAt > point.sampledAt) low = mid + 1;
            else high = mid;
          }
          retained.splice(low, 0, { sampledAt: point.sampledAt, value: point.value });
          retainedKeys.add(key);
          if (retained.length > limit) {
            const removed = retained.pop()!;
            retainedKeys.delete(`${fieldCode}\u0000${removed.sampledAt}`);
          }
        }
        if (stopThisProcess || !page.hasMore) break;
        cursor = page.nextCursor ?? undefined;
        if (!cursor) break;
      }
    }
    return retained.map(point => point.value);
  }

  /** Q137: bind the instance to the actual-value slot. Never take a process,
   * stage or equipment name from the renderer as historical read authority. */
  taskActualScope(taskId:number, rowId:number, fieldCode:string, unit:string) {
    const row = getDatabase().prepare(`
      SELECT t.id AS taskId,t.process_code AS process,t.data_origin AS origin,t.created_at AS started,
        a.id AS areaId,s.id AS stageId,u.id AS equipmentId,
        a.area_code AS area,s.stage_code AS stage,u.unit_code AS equipment,m.field_code AS field,m.unit AS unit
      FROM task_process_metric_values m JOIN analysis_tasks t ON t.id=m.task_id
      JOIN task_process_stages s ON s.task_id=t.id AND s.id=m.task_process_stage_id
      JOIN task_process_units u ON u.task_id=t.id AND u.id=m.task_process_unit_id AND u.task_process_stage_id=s.id
      JOIN task_device_areas a ON a.task_id=t.id AND a.id=s.task_device_area_id
      WHERE t.id=? AND m.id=? AND m.field_code=? AND m.unit=? AND t.pack_id IS NULL
        AND t.task_type<>'scale_up_deduction' AND COALESCE(t.task_source,'')<>'system_demo_seed'
        AND t.data_origin IN ('IMPORTED','REAL_PRODUCTION','TEST_MANUAL') AND julianday(t.created_at) IS NOT NULL
    `).get(taskId,rowId,fieldCode,unit) as {
      taskId:number; process:string; origin:string; started:string; areaId:number; stageId:number; equipmentId:number;
      area:string; stage:string;
      equipment:string; field:string; unit:string;
    } | undefined;
    if (!row || row.taskId!==taskId || row.field!==fieldCode || row.unit!==unit ||
        ![row.process,row.area,row.stage,row.equipment,row.field,row.unit,row.started].every(
          x=>typeof x==='string' && !!x && x===x.trim())) return null;
    return row;
  }

  /** A read-only reference, not model evidence. Restrict even admins to
   * actually assigned history; no implicit global access or time-series fallback. */
  taskActualSanity(scope:NonNullable<ReturnType<ProcessRepository['taskActualScope']>>, actorId:number, value:number) {
    if (!Number.isSafeInteger(actorId) || actorId<=0 || !Number.isFinite(value)) throw new Error('INVALID_PARAMS');
    const rows=getDatabase().prepare(`
      SELECT MIN(m.actual_value) AS v
      FROM task_process_metric_values m JOIN analysis_tasks t ON t.id=m.task_id
      JOIN task_process_stages s ON s.task_id=t.id AND s.id=m.task_process_stage_id
      JOIN task_process_units u ON u.task_id=t.id AND u.id=m.task_process_unit_id AND u.task_process_stage_id=s.id
      JOIN task_device_areas a ON a.task_id=t.id AND a.id=s.task_device_area_id
      WHERE t.id<>@taskId AND t.process_code=@process AND t.data_origin=@origin
        AND t.task_type<>'scale_up_deduction' AND t.pack_id IS NULL AND COALESCE(t.task_source,'')<>'system_demo_seed'
        AND @actorId IN (t.creator_user_id,t.responsible_user_id,t.executor_user_id)
        AND julianday(t.analysis_completed_at)<julianday(@started)
        AND julianday(t.created_at)<=julianday(t.analysis_completed_at)
        AND a.area_code=@area AND s.stage_code=@stage AND u.unit_code=@equipment
        AND m.field_code=@field AND m.unit=@unit
      GROUP BY t.id HAVING COUNT(*)=1 AND COUNT(m.actual_value)=1
    `).all({...scope,actorId}) as {v:unknown}[];
    const values=rows.map(row=>row.v).filter((v):v is number=>typeof v==='number' && Number.isFinite(v));
    return this.judgeSanityValues(scope.field,value,values,scope.unit);
  }

  /**
   * Legacy aggregate for non-editor consumers only. P6-9 MAD 罕见值拦截 + 数字换位检测。
   * 只提示，不阻断——罕见值可能是真实异常工况记录。
   */
  valueSanityCheck(fieldCode: string, value: number): {
    level: 'ok' | 'rare' | 'suspect_transposition' | 'not_evaluated';
    reason?: 'INSUFFICIENT_HISTORY' | 'DEGENERATE_HISTORY' | 'PHYSICAL_LIMIT_HANDLED_ELSEWHERE';
    detail: { median: number; mad: number; k: number; candidate?: number } | null;
  } {
    const db = getDatabase();

    // 收集历史值：任务实例值 ∪ 规范时序最近 1000 个唯一字段时间键
    const taskRows = db.prepare(`
      SELECT actual_value AS v FROM task_process_metric_values
        WHERE field_code = ? AND actual_value IS NOT NULL
        AND task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
      UNION ALL
      SELECT value_number AS v FROM task_raw_material_metric_values
        WHERE field_code = ? AND value_number IS NOT NULL
        AND task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
      UNION ALL
      SELECT actual_value_number AS v FROM task_product_result_values
        WHERE field_code = ? AND actual_value_number IS NOT NULL
        AND task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
    `).all(fieldCode, fieldCode, fieldCode) as { v: number }[];

    const histValues = this.readRecentCanonicalFieldValues(db, fieldCode, 1000);
    const values = [...taskRows.map(row => row.v), ...histValues]
      .filter((v): v is number => typeof v === 'number' && isFinite(v));

    return this.judgeSanityValues(fieldCode,value,values);
  }

  private judgeSanityValues(fieldCode:string,value:number,values:number[],unit?:string): {
    level: 'ok' | 'rare' | 'suspect_transposition' | 'not_evaluated';
    reason?: 'INSUFFICIENT_HISTORY' | 'DEGENERATE_HISTORY' | 'PHYSICAL_LIMIT_HANDLED_ELSEWHERE';
    detail: { median: number; mad: number; k: number; candidate?: number } | null;
  } {
    const db = getDatabase();
    // 读取 k 倍数（默认 5）
    const kRow = db.prepare("SELECT setting_value FROM app_settings WHERE setting_key = 'mad_sanity_k'").get() as { setting_value: string } | undefined;
    const configuredK = kRow ? Number.parseFloat(kRow.setting_value) : 5;
    const k = Number.isFinite(configuredK) && configuredK > 0 ? configuredK : 5;

    if (values.length < 20) return { level: 'not_evaluated', reason: 'INSUFFICIENT_HISTORY', detail: null };

    // 若值超出物理极限（已有其他警告），不在此处重复标记
    const limitRow = db.prepare(
      // V6.8 S4-2a 顺带修复：industrial_limits 的主键列叫 param_code，此前这里写成不存在的 field_code，
      // 历史值凑够 20 个之后每次调用都抛 no such column（只在样本量够大的现场才会暴露）。
      "SELECT min_value, max_value, unit FROM industrial_limits WHERE param_code = ? AND enabled = 1"
    ).get(fieldCode) as { min_value: number | null; max_value: number | null; unit?:string } | undefined;
    if (limitRow && (unit===undefined || limitRow.unit===unit)) {
      const outside =
        (limitRow.min_value !== null && value < limitRow.min_value) ||
        (limitRow.max_value !== null && value > limitRow.max_value);
      if (outside) return { level: 'not_evaluated', reason: 'PHYSICAL_LIMIT_HANDLED_ELSEWHERE', detail: null };
    }

    // 计算中位数
    const sorted = [...values].sort((a, b) => a - b);
    const n = sorted.length;
    const median = n % 2 === 0
      ? (sorted[n / 2 - 1] + sorted[n / 2]) / 2
      : sorted[Math.floor(n / 2)];

    // 计算 MAD（Median Absolute Deviation）
    const absDevs = sorted.map(v => Math.abs(v - median)).sort((a, b) => a - b);
    const mad = n % 2 === 0
      ? (absDevs[n / 2 - 1] + absDevs[n / 2]) / 2
      : absDevs[Math.floor(n / 2)];

    if (!Number.isFinite(mad) || mad === 0) return { level: 'not_evaluated', reason: 'DEGENERATE_HISTORY', detail: null };
    if (Math.abs(value - median) <= k * mad) return { level: 'ok', detail: null };

    // 值属于统计罕见，检查是否为数字换位错误
    const p25 = sorted[Math.max(0, Math.floor(n * 0.25))];
    const p75 = sorted[Math.min(n - 1, Math.floor(n * 0.75))];

    // 仅交换相邻的两个数字，不移动正负号、小数点，不对科学计数法猜测。
    const valStr = String(value);
    if (!/^-?\d+(?:\.\d+)?$/.test(valStr)) return { level: 'rare', detail: { median, mad, k } };
    let suspectCandidate: number | undefined;
    for (let i = 0; i < valStr.length - 1; i++) {
      if (valStr[i] !== valStr[i + 1] && /[0-9]/.test(valStr[i]) && /[0-9]/.test(valStr[i + 1])) {
        const swapped = valStr.slice(0, i) + valStr[i + 1] + valStr[i] + valStr.slice(i + 2);
        const cand = parseFloat(swapped);
        if (!isNaN(cand) && isFinite(cand) && cand !== value && cand >= p25 && cand <= p75) {
          suspectCandidate = cand;
          break;
        }
      }
    }

    if (suspectCandidate !== undefined) {
      return { level: 'suspect_transposition', detail: { median, mad, k, candidate: suspectCandidate } };
    }
    return { level: 'rare', detail: { median, mad, k } };
  }

  /**
   * V6.7 J53：预测落库的同时**自动登记预测台账**（同一事务）。
   *
   * 为什么要同事务：台账是这次预测的随附证据，"预测存下来了但台账没记"会让 M8 的
   * 已核验标签永远数不到——而这正是装机现场跑完两轮全链、台账仍只有 2 行的原因。
   *
   * ⚠ 两张表的写入语义**不同**，别照抄：
   *  · `ml_prediction_results` 是 `INSERT OR REPLACE`——同一任务只留最新一次预测结果。
   *  · `prediction_observations` 是**追加式**——每次预测各留一行，绝不能跟着被覆盖。
   * 幂等由台账那边按 `(task_id, target, computed_at)` 判，所以 `computed_at` 要传下去，
   * 不能让台账自己再取一次"现在"（那样同一次预测重复触发就判不出来了）。
   */
  saveMLPrediction(taskId: number, result: Omit<MLPredictionResult, 'id' | 'computed_at'>): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`
        INSERT OR REPLACE INTO ml_prediction_results (task_id, prediction_json, shap_json, anomaly_flags_json, model_version, computed_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(taskId, result.prediction_json, result.shap_json ?? null,
        result.anomaly_flags_json ?? null, result.model_version ?? null, now);
      predictionObservationService.autoRegisterTaskPrediction(
        { task_id: taskId, computed_at: now, prediction_json: result.prediction_json },
        ML_PREDICTION_LEDGER_ACTOR,
      );
    })();
  }

  getMLPrediction(taskId: number): MLPredictionResult | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM ml_prediction_results WHERE task_id = ?').get(taskId) as MLPredictionResult) || null;
  }

  /*
   * ⚠ 已于 2026-07-19 删除 saveTaskDataAtomic（连同 process:saveTaskDataAtomic IPC 与 preload 暴露）。
   *
   * 它是 V2.0「2.8 saveTaskData 缺事务保护」修复的产物，但**前端从未接续**，
   * 三年间零调用。删除前核实：任务数据树（area→stage→unit→metric）在生产上
   * 只由两条路径物化，且**两条都已在事务内**，事务保护并不缺失：
   *   ① 图谱子图导入 process:importSubgraph（src/main/ipc/process.ts，db.transaction 包裹）
   *   ② 历史库稳态窗口回填 historian-import-service.ts 的 fillTaskFromWindowStats（同样事务包裹）
   * 编辑器的 updateMetricValue 只按行 id 改单值，单行 UPDATE 本身即原子，不存在半棵树。
   *
   * 而被删的实现语义**更差**：纯 INSERT 累加（重复调用重复建树，无幂等），
   * 且靠 `SELECT id … ORDER BY id DESC LIMIT 1` 反查刚插入的行（生产路径用的是 lastInsertRowid）。
   * 接它 = 用非幂等路换掉幂等路，属净倒退。
   *
   * 若将来确需「整树批量写入」API，**请扩展 importSubgraph 的幂等逻辑，不要复活本方法**。
   */

  // ── 原料目录（全局原料库）CRUD ──────────────────────────────────────────

  listRawMaterialCatalog(onlyActive = false): any[] {
    const db = getDatabase();
    const sql = onlyActive
      ? 'SELECT * FROM raw_material_catalog WHERE is_active = 1 ORDER BY sort_order, material_name'
      : 'SELECT * FROM raw_material_catalog ORDER BY sort_order, material_name';
    return db.prepare(sql).all();
  }

  createRawMaterialCatalog(data: {
    material_code: string;
    material_name: string;
    material_category?: string;
    default_unit?: string;
    description?: string;
    sort_order?: number;
  }): any {
    const db = getDatabase();
    const result = db.prepare(`
      INSERT INTO raw_material_catalog (material_code, material_name, material_category, default_unit, description, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      data.material_code,
      data.material_name,
      data.material_category ?? null,
      data.default_unit ?? null,
      data.description ?? null,
      data.sort_order ?? 0
    );
    return db.prepare('SELECT * FROM raw_material_catalog WHERE id = ?').get(result.lastInsertRowid);
  }

  updateRawMaterialCatalog(id: number, data: Partial<{
    material_code: string;
    material_name: string;
    material_category: string;
    default_unit: string;
    description: string;
    is_active: number;
    sort_order: number;
  }>): void {
    const db = getDatabase();
    const safe = buildSafeUpdate('raw_material_catalog', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE raw_material_catalog SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  deleteRawMaterialCatalog(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM raw_material_catalog_metrics WHERE catalog_id = ?').run(id);
    db.prepare('DELETE FROM raw_material_catalog WHERE id = ?').run(id);
  }

  // ── 原料目录指标定义 CRUD ──────────────────────────────────────────────────

  listCatalogMetrics(catalogId: number, enabledOnly = true): any[] {
    const db = getDatabase();
    const sql = enabledOnly
      ? 'SELECT * FROM raw_material_catalog_metrics WHERE catalog_id = ? AND (enabled IS NULL OR enabled = 1) ORDER BY sort_order, id'
      : 'SELECT * FROM raw_material_catalog_metrics WHERE catalog_id = ? ORDER BY sort_order, id';
    return db.prepare(sql).all(catalogId);
  }

  createCatalogMetric(data: {
    catalog_id: number;
    field_code: string;
    field_name: string;
    unit?: string;
    data_type?: string;
    sort_order?: number;
  }): any {
    const db = getDatabase();
    const result = db.prepare(`
      INSERT INTO raw_material_catalog_metrics (catalog_id, field_code, field_name, unit, data_type, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      data.catalog_id,
      data.field_code,
      data.field_name,
      data.unit ?? null,
      data.data_type ?? 'number',
      data.sort_order ?? 0
    );
    return db.prepare('SELECT * FROM raw_material_catalog_metrics WHERE id = ?').get(result.lastInsertRowid);
  }

  /** F10②：更新原料目录字段定义（支持启用/禁用、改名、改单位、改说明） */
  updateCatalogMetric(id: number, data: Partial<{
    field_name: string;
    unit: string | null;
    description: string | null;
    enabled: number;
    sort_order: number;
  }>): any {
    const db = getDatabase();
    const safe = buildSafeUpdate('raw_material_catalog_metrics', data as Record<string, unknown>);
    if (!safe) return null;
    safe.values.push(id);
    db.prepare(`UPDATE raw_material_catalog_metrics SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
    return db.prepare('SELECT * FROM raw_material_catalog_metrics WHERE id = ?').get(id);
  }

  deleteCatalogMetric(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM raw_material_catalog_metrics WHERE id = ?').run(id);
  }
}

export const processRepository = new ProcessRepository();
