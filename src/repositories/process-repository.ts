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

    return {
      task,
      raw_materials: this.getTaskRawMaterials(taskId),
      raw_material_metrics: this.getTaskRawMaterialMetrics(taskId),
      device_areas: this.getTaskDeviceAreas(taskId),
      process_stages: this.getTaskProcessStages(taskId),
      process_units: this.getTaskProcessUnits(taskId),
      process_metric_values: this.getTaskProcessMetricValues(taskId),
      stage_result_values: this.getTaskStageResultValues(taskId),
      product_result_values: this.getTaskProductResultValues(taskId),
    };
  }

  saveTaskRawMaterial(taskId: number, material: Omit<RawMaterialCondition, 'id' | 'task_id'>): RawMaterialCondition {
    const db = getDatabase();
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
    const safe = buildSafeUpdate('task_raw_material_metric_values', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE task_raw_material_metric_values SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  deleteTaskRawMaterialMetricValue(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM task_raw_material_metric_values WHERE id = ?').run(id);
  }

  deleteTaskRawMaterial(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM task_raw_material_metric_values WHERE task_raw_material_id = ?').run(id);
    db.prepare('DELETE FROM task_raw_materials WHERE id = ?').run(id);
  }

  saveTaskDeviceAreas(taskId: number, areas: Omit<DeviceArea, 'id' | 'task_id'>[]): void {
    const db = getDatabase();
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
    const safe = buildSafeUpdate('task_process_metric_values', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE task_process_metric_values SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  saveTaskStageResultValues(taskId: number, stageId: number, results: Omit<StageResultValue, 'id' | 'task_id' | 'task_process_stage_id'>[]): void {
    const db = getDatabase();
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
    const safe = buildSafeUpdate('task_stage_result_values', data as Record<string, unknown>);
    if (!safe) return;
    safe.values.push(id);
    db.prepare(`UPDATE task_stage_result_values SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
  }

  saveTaskProductResultValues(taskId: number, products: Omit<ProductMetricValue, 'id' | 'task_id'>[]): void {
    const db = getDatabase();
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
    db.prepare('DELETE FROM task_product_result_values WHERE id = ?').run(id);
  }

  updateTaskProductResultValue(id: number, data: Partial<ProductMetricValue>): void {
    const db = getDatabase();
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
    const result = db.prepare(`
      INSERT INTO task_data_quality_flags (task_id, field_code, quality_type, quality_note, affected_duration_minutes)
      VALUES (?, ?, ?, ?, ?)
    `).run(taskId, flag.field_code, flag.quality_type, flag.quality_note ?? null, flag.affected_duration_minutes ?? null);
    return db.prepare('SELECT * FROM task_data_quality_flags WHERE id = ?').get(result.lastInsertRowid) as DataQualityFlag;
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
        AND task_id IN (SELECT id FROM analysis_tasks WHERE task_status = 'archived')
    `).get(fieldCode) as { mean_val: number | null; cnt: number; min_val: number | null; max_val: number | null };
    if (!row || row.cnt === 0) return null;
    const rows = db.prepare(`
      SELECT actual_value FROM task_process_metric_values 
      WHERE field_code = ? 
        AND actual_value IS NOT NULL
        AND task_id IN (SELECT id FROM analysis_tasks WHERE task_status = 'archived')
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
   * 数据源优先级：historian_samples（该 field ≥100 点）> 归档/历史任务实例值（≥10 条，
   * 跨三张指标表 UNION）。样本不足返回 null——宁缺毋滥，样本不足的分位数是噪声（验收①）。
   *
   * 分位数口径：排序后取第 ⌈N×p⌉ 行（1-indexed → idx=⌈N×p⌉−1，边界 clamp）。
   * recent_mean = 最近 10 条均值（historian 按 sampled_at DESC；任务实例按 task_id DESC 近似时序）。
   *
   * p25/p75 供 P1-3 黄金批次对照的 IQR 归一化使用（IQR=p75−p25）。
   */
  getFieldHistoricalPercentiles(fieldCode: string): {
    p10: number; p25: number; p50: number; p75: number; p90: number; recent_mean: number; n: number;
  } | null {
    const db = getDatabase();
    const isFin = (v: unknown): v is number => typeof v === 'number' && isFinite(v);
    const pct = (sorted: number[], p: number): number => {
      const N = sorted.length;
      const idx = Math.min(N - 1, Math.max(0, Math.ceil(N * p) - 1));
      return sorted[idx];
    };

    // 优先 historian_samples（DESC 便于取 recent，上限 5000 防超大表全表排序）
    const histRows = db.prepare(
      'SELECT value AS v FROM historian_samples WHERE field_code = ? AND value IS NOT NULL ORDER BY sampled_at DESC LIMIT 5000'
    ).all(fieldCode) as { v: number }[];

    let ordered: number[]; // recency DESC
    if (histRows.length >= 100) {
      ordered = histRows.map(r => r.v).filter(isFin);
    } else {
      const taskRows = db.prepare(`
        SELECT v FROM (
          SELECT actual_value AS v, task_id AS tid FROM task_process_metric_values
            WHERE field_code = ? AND actual_value IS NOT NULL
          UNION ALL
          SELECT value_number AS v, task_id AS tid FROM task_raw_material_metric_values
            WHERE field_code = ? AND value_number IS NOT NULL
          UNION ALL
          SELECT actual_value_number AS v, task_id AS tid FROM task_product_result_values
            WHERE field_code = ? AND actual_value_number IS NOT NULL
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

  /**
   * P6-9 MAD 罕见值拦截 + 数字换位检测。
   * 只提示，不阻断——罕见值可能是真实异常工况记录。
   */
  valueSanityCheck(fieldCode: string, value: number): {
    level: 'ok' | 'rare' | 'suspect_transposition';
    detail: { median: number; mad: number; k: number; candidate?: number } | null;
  } {
    const db = getDatabase();

    // 读取 k 倍数（默认 5）
    const kRow = db.prepare("SELECT setting_value FROM app_settings WHERE setting_key = 'mad_sanity_k'").get() as { setting_value: string } | undefined;
    const k = kRow ? (parseFloat(kRow.setting_value) || 5) : 5;

    // 收集历史值：任务实例值 ∪ historian_samples 最近 1000 点
    const taskRows = db.prepare(`
      SELECT actual_value AS v FROM task_process_metric_values
        WHERE field_code = ? AND actual_value IS NOT NULL
      UNION ALL
      SELECT value_number AS v FROM task_raw_material_metric_values
        WHERE field_code = ? AND value_number IS NOT NULL
      UNION ALL
      SELECT actual_value_number AS v FROM task_product_result_values
        WHERE field_code = ? AND actual_value_number IS NOT NULL
    `).all(fieldCode, fieldCode, fieldCode) as { v: number }[];

    const histRows = db.prepare(
      'SELECT value AS v FROM historian_samples WHERE field_code = ? ORDER BY sampled_at DESC LIMIT 1000'
    ).all(fieldCode) as { v: number }[];

    const values = [...taskRows, ...histRows]
      .map(r => r.v)
      .filter((v): v is number => typeof v === 'number' && isFinite(v));

    if (values.length < 20) return { level: 'ok', detail: null };

    // 若值超出物理极限（已有其他警告），不在此处重复标记
    const limitRow = db.prepare(
      "SELECT min_value, max_value FROM industrial_limits WHERE field_code = ? AND enabled = 1"
    ).get(fieldCode) as { min_value: number | null; max_value: number | null } | undefined;
    if (limitRow) {
      const outside =
        (limitRow.min_value !== null && value < limitRow.min_value) ||
        (limitRow.max_value !== null && value > limitRow.max_value);
      if (outside) return { level: 'ok', detail: null };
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

    if (mad === 0) return { level: 'ok', detail: null };
    if (Math.abs(value - median) <= k * mad) return { level: 'ok', detail: null };

    // 值属于统计罕见，检查是否为数字换位错误
    const p25 = sorted[Math.max(0, Math.floor(n * 0.25))];
    const p75 = sorted[Math.min(n - 1, Math.floor(n * 0.75))];

    // 相邻位两两交换生成候选
    const valStr = String(value);
    let suspectCandidate: number | undefined;
    for (let i = 0; i < valStr.length - 1; i++) {
      if (valStr[i] !== valStr[i + 1]) {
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

  saveMLPrediction(taskId: number, result: Omit<MLPredictionResult, 'id' | 'computed_at'>): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT OR REPLACE INTO ml_prediction_results (task_id, prediction_json, shap_json, anomaly_flags_json, model_version, computed_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(taskId, result.prediction_json, result.shap_json ?? null,
      result.anomaly_flags_json ?? null, result.model_version ?? null, now);
  }

  getMLPrediction(taskId: number): MLPredictionResult | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM ml_prediction_results WHERE task_id = ?').get(taskId) as MLPredictionResult) || null;
  }

  /**
   * 高优先级2.8修复：原子保存任务全部数据
   * 在单个事务中保存原料/工艺参数/阶段结果/产品质量，中途失败整体回滚
   */
  saveTaskDataAtomic(taskId: number, payload: {
    raw_materials?: Array<{
      material: Omit<RawMaterialCondition, 'id' | 'task_id'>;
      metrics?: Omit<RawMaterialMetricValue, 'id' | 'task_id' | 'task_raw_material_id'>[];
    }>;
    device_areas?: Array<{
      area: Omit<DeviceArea, 'id' | 'task_id'>;
      stages?: Array<{
        stage: Omit<ProcessStage, 'id' | 'task_id' | 'task_device_area_id'>;
        units?: Array<{
          unit: Omit<ProcessUnit, 'id' | 'task_id' | 'task_process_stage_id'>;
          metrics?: Omit<ProcessMetricValue, 'id' | 'task_id' | 'task_process_stage_id' | 'task_process_unit_id'>[];
          stage_results?: Omit<StageResultValue, 'id' | 'task_id' | 'task_process_stage_id'>[];
        }>;
      }>;
    }>;
    product_results?: Omit<ProductMetricValue, 'id' | 'task_id'>[];
  }): { success: boolean; counts: { raw: number; areas: number; stages: number; units: number; metrics: number; stage_results: number; products: number } } {
    const db = getDatabase();
    const counts = { raw: 0, areas: 0, stages: 0, units: 0, metrics: 0, stage_results: 0, products: 0 };

    const atomicSave = db.transaction(() => {
      // 1. 原料及其指标
      if (payload.raw_materials) {
        for (const rm of payload.raw_materials) {
          const saved = this.saveTaskRawMaterial(taskId, rm.material);
          counts.raw++;
          if (rm.metrics && rm.metrics.length > 0) {
            this.saveTaskRawMaterialMetrics(taskId, saved.id, rm.metrics);
          }
        }
      }
      // 2. 装置区域 → 阶段 → 单元 → 参数/中间结果
      if (payload.device_areas) {
        for (const area of payload.device_areas) {
          this.saveTaskDeviceAreas(taskId, [area.area]);
          const saved = db.prepare('SELECT id FROM task_device_areas WHERE task_id=? ORDER BY id DESC LIMIT 1').get(taskId) as { id: number };
          counts.areas++;
          if (area.stages) {
            for (const stage of area.stages) {
              this.saveTaskProcessStages(taskId, saved.id, [stage.stage]);
              const savedStage = db.prepare('SELECT id FROM task_process_stages WHERE task_id=? ORDER BY id DESC LIMIT 1').get(taskId) as { id: number };
              counts.stages++;
              if (stage.units) {
                for (const unit of stage.units) {
                  this.saveTaskProcessUnits(taskId, savedStage.id, [unit.unit]);
                  const savedUnit = db.prepare('SELECT id FROM task_process_units WHERE task_id=? ORDER BY id DESC LIMIT 1').get(taskId) as { id: number };
                  counts.units++;
                  if (unit.metrics && unit.metrics.length > 0) {
                    this.saveTaskProcessMetricValues(taskId, savedStage.id, savedUnit.id, unit.metrics);
                    counts.metrics += unit.metrics.length;
                  }
                  if (unit.stage_results && unit.stage_results.length > 0) {
                    this.saveTaskStageResultValues(taskId, savedStage.id, unit.stage_results);
                    counts.stage_results += unit.stage_results.length;
                  }
                }
              }
            }
          }
        }
      }
      // 3. 产品质量
      if (payload.product_results && payload.product_results.length > 0) {
        this.saveTaskProductResultValues(taskId, payload.product_results);
        counts.products = payload.product_results.length;
      }
    });

    try {
      atomicSave();
      return { success: true, counts };
    } catch (err) {
      console.error('[saveTaskDataAtomic] 事务失败已回滚:', err);
      throw err;
    }
  }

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
