import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';

export interface PredictionInput {
  model_registry_id: number; task_id?: number | null; batch_id?: string | null; target_field_code: string;
  predicted_value?: number | null; predicted_lower?: number | null; predicted_upper?: number | null;
}
export interface ObservationInput { actual_value: number; actual_unit?: string | null; actual_lineage_id?: string | null; observed_at?: string | null; }
export interface PredictionObservation {
  id: string; model_registry_id: number; task_id: number | null; batch_id: string | null; target_field_code: string;
  predicted_value: number | null; predicted_lower: number | null; predicted_upper: number | null; actual_value: number | null;
  actual_unit: string | null; actual_lineage_id: string | null; error_value: number | null; error_percent: number | null; observed_at: string | null; created_at: string;
}
export interface IntervalCoverage { total: number; with_interval: number; covered: number; coverage: number | null; }
export interface TaskPredictionSummary { observations: number; error_percent: number | null; coverage: number | null; with_interval: number; }

const finiteOrNull = (value: unknown, label: string): number | null => {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}必须是有限数值`);
  return value;
};
const positiveInt = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`${label}必须是正整数`);
  return value;
};
const text = (value: unknown, label: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error(`${label}不能为空或过长`);
  return value.trim();
};

export class PredictionObservationService {
  recordPrediction(raw: PredictionInput, actor: string): PredictionObservation {
    const db = getDatabase();
    const modelId = positiveInt(raw.model_registry_id, 'model_registry_id');
    const target = text(raw.target_field_code, 'target_field_code', 128);
    const predicted = finiteOrNull(raw.predicted_value, 'predicted_value');
    const lower = finiteOrNull(raw.predicted_lower, 'predicted_lower'); const upper = finiteOrNull(raw.predicted_upper, 'predicted_upper');
    if (lower != null && upper != null && lower > upper) throw new Error('预测区间下界不能大于上界');
    if (!db.prepare('SELECT 1 FROM ml_model_registry WHERE id=?').get(modelId)) throw new Error('模型注册记录不存在');
    const taskId = raw.task_id == null ? null : positiveInt(raw.task_id, 'task_id');
    const batchId = raw.batch_id == null ? null : text(raw.batch_id, 'batch_id', 128);
    if (taskId != null && !db.prepare('SELECT 1 FROM analysis_tasks WHERE id=?').get(taskId)) throw new Error('分析任务不存在');
    if (batchId != null && !db.prepare('SELECT 1 FROM production_batches WHERE id=?').get(batchId)) throw new Error('生产批次不存在');
    if (!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(target)) throw new Error('目标字段不存在于字段字典');
    if (taskId != null && batchId != null) {
      const bound = db.prepare('SELECT production_batch_id FROM analysis_tasks WHERE id=?').get(taskId) as { production_batch_id: string | null } | undefined;
      if (bound?.production_batch_id != null && bound.production_batch_id !== batchId) throw new Error('预测批次必须与任务绑定的生产批次一致');
    }
    const id = randomUUID(); const now = new Date().toISOString();
    db.prepare(`INSERT INTO prediction_observations (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,predicted_lower,predicted_upper,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, modelId, taskId, batchId, target, predicted, lower, upper, now);
    auditRepository.writeAuditLog({ action_code: 'PREDICTION_OBSERVATION_RECORDED', action_target_type: 'prediction_observation', action_target_uuid: id, operator_name: actor,
      detail_json: JSON.stringify({ model_registry_id: modelId, task_id: taskId, batch_id: batchId, target_field_code: target }) });
    return this.get(id)!;
  }

  recordActual(idRaw: unknown, raw: ObservationInput, actor: string): PredictionObservation {
    const id = text(idRaw, 'id', 128); const actual = finiteOrNull(raw.actual_value, 'actual_value');
    if (actual == null) throw new Error('actual_value不能为空');
    const unit = raw.actual_unit == null ? null : text(raw.actual_unit, 'actual_unit', 64);
    const lineage = raw.actual_lineage_id == null ? null : text(raw.actual_lineage_id, 'actual_lineage_id', 128);
    const observedAt = raw.observed_at == null ? new Date().toISOString() : text(raw.observed_at, 'observed_at', 64);
    if (!Number.isFinite(Date.parse(observedAt))) throw new Error('observed_at必须是有效 ISO 时间');
    const db = getDatabase(); const row = this.get(id);
    if (!row) throw new Error('预测观察记录不存在'); if (row.actual_value != null) throw new Error('实际值已回录，不允许静默覆盖');
    if (lineage != null && !db.prepare('SELECT 1 FROM data_lineage_records WHERE id=?').get(lineage)) throw new Error('实际值血缘记录不存在');
    const error = row.predicted_value == null ? null : actual - row.predicted_value;
    const errorPercent = error == null || row.predicted_value == null || row.predicted_value === 0 ? null : error / Math.abs(row.predicted_value) * 100;
    db.prepare(`UPDATE prediction_observations SET actual_value=?,actual_unit=?,actual_lineage_id=?,error_value=?,error_percent=?,observed_at=? WHERE id=?`)
      .run(actual, unit, lineage, error, errorPercent, observedAt, id);
    auditRepository.writeAuditLog({ action_code: 'PREDICTION_OBSERVATION_ACTUAL_RECORDED', action_target_type: 'prediction_observation', action_target_uuid: id, operator_name: actor,
      detail_json: JSON.stringify({ actual_lineage_id: lineage, observed_at: observedAt }) });
    return this.get(id)!;
  }

  coverage(modelIdRaw: unknown, targetRaw?: unknown): IntervalCoverage {
    const modelId = positiveInt(modelIdRaw, 'model_registry_id'); const db = getDatabase();
    const target = targetRaw == null ? null : text(targetRaw, 'target_field_code', 128);
    const row = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN actual_value IS NOT NULL AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL THEN 1 ELSE 0 END) AS with_interval,
      SUM(CASE WHEN actual_value IS NOT NULL AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL AND actual_value BETWEEN predicted_lower AND predicted_upper THEN 1 ELSE 0 END) AS covered
      FROM prediction_observations WHERE model_registry_id=? AND (? IS NULL OR target_field_code=?)`).get(modelId, target, target) as { total: number; with_interval: number | null; covered: number | null };
    const withInterval = Number(row.with_interval || 0); const covered = Number(row.covered || 0);
    return { total: Number(row.total || 0), with_interval: withInterval, covered, coverage: withInterval ? covered / withInterval : null };
  }

  /** N2 管理摘要的最小只读投影：只返回聚合误差百分比与区间覆盖率，绝不返回预测/实绩原始值。 */
  summaryForTask(taskIdRaw: unknown): TaskPredictionSummary {
    const taskId = positiveInt(taskIdRaw, 'task_id'); const db = getDatabase();
    const row = db.prepare(`SELECT COUNT(*) AS observations,
      AVG(CASE WHEN error_percent IS NOT NULL THEN ABS(error_percent) END) AS error_percent,
      SUM(CASE WHEN actual_value IS NOT NULL AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL THEN 1 ELSE 0 END) AS with_interval,
      SUM(CASE WHEN actual_value IS NOT NULL AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL AND actual_value BETWEEN predicted_lower AND predicted_upper THEN 1 ELSE 0 END) AS covered
      FROM prediction_observations WHERE task_id=?`).get(taskId) as { observations: number; error_percent: number | null; with_interval: number | null; covered: number | null };
    const withInterval = Number(row.with_interval || 0); const covered = Number(row.covered || 0);
    return { observations: Number(row.observations || 0), error_percent: row.error_percent == null ? null : Number(row.error_percent), with_interval: withInterval, coverage: withInterval ? covered / withInterval : null };
  }

  /**
   * V6.7 J41：按模型列出预测台账。
   *
   * 台账此前只能按 id 单条读（`get`）或按任务出汇总，界面因此**列不出来**——
   * 而"哪几条还没回填实绩"正是操作员每天要看的东西。模型资格的
   * 「每目标已核验标签」数的也是这张表里 actual_value 非空的行。
   */
  listByModel(modelIdRaw: unknown, limitRaw?: unknown): PredictionObservation[] {
    const modelId = positiveInt(modelIdRaw, 'model_registry_id');
    const requested = Number(limitRaw);
    const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 200) : 50;
    return getDatabase().prepare(`SELECT * FROM prediction_observations
      WHERE model_registry_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(modelId, limit) as PredictionObservation[];
  }

  get(idRaw: unknown): PredictionObservation | null {
    const id = text(idRaw, 'id', 128); const row = getDatabase().prepare('SELECT * FROM prediction_observations WHERE id=?').get(id) as PredictionObservation | undefined;
    return row || null;
  }
}

export const predictionObservationService = new PredictionObservationService();
