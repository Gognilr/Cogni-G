import type Database from 'better-sqlite3';
import { getRunLengthDays } from './equipment-health';

export const TASK_FEATURE_CONTEXT_VERSION = 2;
type NumberRow = { [key: string]: number };
type TaskGrade = 'A' | 'B' | 'C' | 'D';
type MlQuality = { grade: TaskGrade | null; score: number | null };
type Metric = {
  field_code: string; actual_value: number | null; current_value: number | null; setpoint_value: number | null;
  value_t_minus_1: number | null; value_t_minus_2: number | null; sample_interval_mins: number | null; fluctuation_value: number | null;
};

export interface TaskFeatureContext {
  contract_version: number;
  process_code: string;
  features: NumberRow;
  labels: NumberRow;
  dq_flag_count: number;
  data_quality: MlQuality;
}

const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function setFinite(row: NumberRow, key: string, value: unknown): void {
  if (key && finiteNumber(value) !== null) row[key] = value as number;
}

const scopedOverrides = new WeakMap<object, { taskId: number; values: NumberRow }>();
/** 仅记录进程内已经实际覆盖成功的测点。接收的六层包的 feature_row 不可信。 */
export function recordLocalFeatureOverrides(context: object, taskId: number, changes: NumberRow): void {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) return;
  scopedOverrides.set(context, { taskId,
    values: Object.fromEntries(Object.entries(changes).filter(([, value]) => Number.isFinite(value))),
  });
}

/**
 * P6-1 时序导数特征（特征契约·训练侧）。
 *
 * 本地训练和推理共用以下派生：
 *   {fc}__rate  = (t0 - t1) / dt
 *   {fc}__accel = (t0 - 2*t1 + t2) / dt^2
 *   {fc}__dev   = setpoint - actual            （有设定值与实测值时）
 * 其中：
 *   t0 = current_value（缺失回退 actual_value）；t1/t2 = T-1/T-2 历史切片；
 *   dt = sample_interval_mins（缺失/非正回退 120 分钟，与 DB 列默认一致）。
 * 任一输入缺失/非有限则不产出对应列——由 schema 对齐时中位数填充（新旧模型混用守卫已覆盖）。
 */
export function computeProcessDerivativeFeatures(r: {
  field_code: string;
  actual_value: number | null;
  current_value: number | null;
  value_t_minus_1: number | null;
  value_t_minus_2: number | null;
  setpoint_value: number | null;
  sample_interval_mins: number | null;
}): Record<string, number> {
  const out: Record<string, number> = {};
  const cur = finiteNumber(r.current_value);
  const av = finiteNumber(r.actual_value);
  const t0 = cur !== null ? cur : av;
  const t1 = finiteNumber(r.value_t_minus_1);
  const t2 = finiteNumber(r.value_t_minus_2);
  const sp = finiteNumber(r.setpoint_value);
  let dt = finiteNumber(r.sample_interval_mins);
  if (dt === null || dt <= 0) dt = 120;
  if (t0 !== null && t1 !== null) {
    out[`${r.field_code}__rate`] = (t0 - t1) / dt;
    if (t2 !== null) out[`${r.field_code}__accel`] = (t0 - 2 * t1 + t2) / (dt * dt);
  }
  if (sp !== null && av !== null) {
    out[`${r.field_code}__dev`] = sp - av;
  }
  return out;
}


/**
 * 只读本地 SQLite 的真实四层特征、周期轨迹和质量事实。
 * 产品当前/实际值仅作为训练标签；已存的产品波动可作为独立列，
 * 缺值不填 0，不能用前一次预测自动衍生的告警或输入替代原事实。
 */
export function buildFeatureContext(
  db: Database.Database,
  taskId: number,
  overlay?: Readonly<NumberRow>,
): TaskFeatureContext | null {
  const task = db.prepare("SELECT t.task_type,t.process_code,t.cycle_id,t.cycle_phase_hours,t.data_quality_grade,"
    + "b.data_quality_grade AS batch_grade FROM analysis_tasks t "
    + "LEFT JOIN production_batches b ON b.id=t.production_batch_id AND b.process_code=t.process_code WHERE t.id=?")
    .get(taskId) as {
      task_type: string; process_code: string | null; cycle_id: number | null; cycle_phase_hours: number | null;
      data_quality_grade: string | null; batch_grade: string | null;
    } | undefined;
  if (!task?.process_code || task.task_type === 'scale_up_deduction') return null;

  const features: NumberRow = Object.create(null);
  const labels: NumberRow = Object.create(null);
  const metrics = db.prepare('SELECT field_code,actual_value,current_value,setpoint_value,value_t_minus_1,value_t_minus_2,'
    + 'sample_interval_mins,fluctuation_value FROM task_process_metric_values WHERE task_id=? ORDER BY id')
    .all(taskId) as Metric[];
  for (const m of metrics) {
    const code = m.field_code;
    if (!code) continue;
    const override = overlay && Object.prototype.hasOwnProperty.call(overlay, code) ? finiteNumber(overlay[code]) : null;
    const r = override === null ? m : { ...m, actual_value: override, current_value: override };
    setFinite(features, code, r.actual_value);
    setFinite(features, code + '__std', r.fluctuation_value);
    for (const [key, value] of Object.entries(computeProcessDerivativeFeatures(r))) setFinite(features, key, value);
  }

  const raw = db.prepare('SELECT field_code,value_number,fluctuation_value FROM task_raw_material_metric_values WHERE task_id=? ORDER BY id')
    .all(taskId) as Array<{ field_code: string; value_number: number | null; fluctuation_value: number | null }>;
  for (const r of raw) {
    if (!r.field_code) continue;
    setFinite(features, r.field_code, r.value_number);
    setFinite(features, r.field_code + '__std', r.fluctuation_value);
  }

  const stage = db.prepare('SELECT result_code,current_value_number,fluctuation_value FROM task_stage_result_values WHERE task_id=? ORDER BY id')
    .all(taskId) as Array<{ result_code: string; current_value_number: number | null; fluctuation_value: number | null }>;
  for (const r of stage) {
    if (!r.result_code) continue;
    setFinite(features, r.result_code, r.current_value_number);
    setFinite(features, r.result_code + '__std', r.fluctuation_value);
  }

  const products = db.prepare('SELECT v.field_code,v.actual_value_number,v.current_value_number,v.fluctuation_value,d.field_category '
    + 'FROM task_product_result_values v LEFT JOIN field_dictionary d ON d.field_code=v.field_code '
    + 'AND (d.process_code=? OR d.process_code IS NULL) WHERE v.task_id=? ORDER BY v.id')
    .all(task.process_code, taskId) as Array<{
      field_code: string; actual_value_number: number | null; current_value_number: number | null;
      fluctuation_value: number | null; field_category: string | null;
    }>;
  for (const r of products) {
    if (!r.field_code) continue;
    setFinite(features, r.field_code + '__std', r.fluctuation_value);
    if (r.field_category === 'product') {
      delete features[r.field_code]; // 同一编码不能把本次目标实测值送给模型当输入。
      setFinite(labels, r.field_code, finiteNumber(r.actual_value_number) ?? r.current_value_number);
    }
  }

  setFinite(features, 'cycle_phase_hours', task.cycle_phase_hours);
  if (task.cycle_id != null) {
    const cycle = db.prepare('SELECT c.started_at,n.health_baseline_at FROM operation_cycles c JOIN cp_graph_nodes n '
      + 'ON n.node_id=c.node_id AND n.process_code=? WHERE c.cycle_id=?')
      .get(task.process_code, task.cycle_id) as { started_at: string; health_baseline_at: string | null } | undefined;
    if (cycle) {
      setFinite(features, 'run_length_days', getRunLengthDays(cycle.health_baseline_at, cycle.started_at));
      const trail = db.prepare('SELECT field_code,features_json FROM cycle_features WHERE cycle_id=? ORDER BY field_code')
        .all(task.cycle_id) as Array<{ field_code: string; features_json: string }>;
      for (const { field_code: code, features_json } of trail) {
        if (!code || !features_json) continue;
        try {
          const data = JSON.parse(features_json) as Record<string, unknown>;
          if (!data || typeof data !== 'object') continue;
          for (const key of ['max', 'min', 'mean', 'rise_rate', 'integral']) {
            setFinite(features, code + '__cyc_' + key, data[key]);
          }
        } catch { /* 旧轨迹片段读取失败只表示该段无值。 */ }
      }
    }
  }

  const quality = db.prepare("SELECT COUNT(*) AS flags, COUNT(CASE WHEN quality_type IN ('sensor_anomaly','missing') THEN 1 END) AS anomalies "
    + "FROM task_data_quality_flags WHERE task_id=?").get(taskId) as { flags: number; anomalies: number };
  const grades = ['A', 'B', 'C', 'D'] as const;
  const severity = (rawGrade: string | null): number =>
    (grades as readonly string[]).indexOf(String(rawGrade ?? '').trim().toUpperCase());
  const grade = grades[Math.max(severity(task.data_quality_grade), severity(task.batch_grade))] ?? null;
  const score = quality.flags > 0 ? Math.round((1 - 0.3 * quality.anomalies / quality.flags) * 100) / 100 : null;
  features.dq_flag_count = quality.flags;
  return {
    process_code: task.process_code, contract_version: TASK_FEATURE_CONTEXT_VERSION, features, labels,
    dq_flag_count: quality.flags, data_quality: { grade, score },
  };
}

function assertNoUnregisteredOverlay(raw: Record<string, unknown>, facts: NumberRow): void {
  const layer3 = raw.layer3_process_dynamic;
  if (!Array.isArray(layer3)) return;
  for (const area of layer3) for (const stage of (Array.isArray(area?.stages) ? area.stages : [])) {
    for (const unit of (Array.isArray(stage?.units) ? stage.units : [])) {
      for (const metric of (Array.isArray(unit?.metrics) ? unit.metrics : [])) {
        if (typeof metric?.field_code !== 'string' || !Number.isFinite(metric.actual_value)) continue;
        if (facts[metric.field_code] !== metric.actual_value) {
          throw new Error('反事实覆盖未经过本次任务的测点校验，已停止预测。');
        }
      }
    }
  }
}

export function predictionContextForTask(
  db: Database.Database,
  taskId: number,
  rawContext: Record<string, unknown>,
  expectedProcess: string | undefined,
  allowEphemeralOverlay = false,
): Record<string, unknown> {
  const entry = scopedOverrides.get(rawContext);
  scopedOverrides.delete(rawContext); // 临时包只消费一次，不得让后一次预测默默继承覆盖。
  if (allowEphemeralOverlay && entry && entry.taskId !== taskId) {
    throw new Error('反事实覆盖与当前任务不匹配，已停止预测。');
  }
  const validOverlay = allowEphemeralOverlay ? entry?.values : undefined;
  const local = buildFeatureContext(db, taskId, validOverlay);
  if (!local || !expectedProcess || local.process_code !== expectedProcess) {
    throw new Error('任务没有可用的本地特征事实或工艺已改变，已停止模型预测。');
  }
  if (allowEphemeralOverlay) assertNoUnregisteredOverlay(rawContext, local.features);
  // 不把流水线上次预测生成的质量旗标送回推理，质量 DTO 只由本地事实生成。
  const { data_grade: _dataGrade, quality_grade: _qualityGrade, quality_score: _qualityScore, ...context } = rawContext;
  return { ...context, feature_row: local.features, data_quality: local.data_quality };
}
