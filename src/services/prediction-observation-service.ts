import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';

export interface PredictionInput {
  model_registry_id: number; task_id?: number | null; batch_id?: string | null; target_field_code: string;
  predicted_value?: number | null; predicted_lower?: number | null; predicted_upper?: number | null;
  /**
   * V6.7 J53：**预测发生的时刻**，不是写台账的时刻。
   * 自动登记要把台账行钉在 `ml_prediction_results.computed_at` 上（同一次预测事件的身份），
   * 否则「同一次预测重复触发」就无从判别。手工登记不传，默认取当前时刻。
   */
  created_at?: string | null;
}
export interface ObservationInput { actual_value: number; actual_unit?: string | null; actual_lineage_id?: string | null; observed_at?: string | null; }
export interface PredictionObservation {
  id: string; model_registry_id: number; task_id: number | null; batch_id: string | null; target_field_code: string;
  predicted_value: number | null; predicted_lower: number | null; predicted_upper: number | null; actual_value: number | null;
  actual_unit: string | null; actual_lineage_id: string | null; error_value: number | null; error_percent: number | null; observed_at: string | null; created_at: string;
}
export interface IntervalCoverage { total: number; with_interval: number; covered: number; coverage: number | null; }
/** V6.7 J53：一次任务预测落库要自动登记的台账输入（预测侧）。 */
export interface PredictionAutoRegisterInput {
  task_id: number;
  /** 这次预测的 `ml_prediction_results.computed_at`，同时充当台账行的身份与幂等键。 */
  computed_at: string;
  prediction_json: string | null | undefined;
}
export interface PredictionAutoRegisterResult {
  model_registry_id: number | null; batch_id: string | null;
  registered: string[]; duplicated: string[];
  skipped: Array<{ field_code: string; reason: string }>;
  blocked_reason: string | null;
}
/** V6.7 J53：化验/计量回录时自动回填实绩的输入（实绩侧）。 */
export interface ActualBackfillInput {
  task_id: number; field_code: string; actual_value: number;
  actual_unit?: string | null; observed_at?: string | null;
}
export interface ActualBackfillOutcome {
  field_code: string; filled: boolean; observation_id: string | null; reason: string | null;
}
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

interface ParsedPredictionTarget {
  field_code: string; predicted_value: number | null;
  predicted_lower: number | null; predicted_upper: number | null;
}

/**
 * V6.7 J53：从侧车落库的 `prediction_json` 里取出「目标 + 预测值 + 保形区间」。
 *
 * ⚠ 区间的键名是 **`conf_lo` / `conf_hi`**（保形，`cqr_mondrian_oof`），
 * 另有 `q10`/`q90` 是分位输出。绝不是 `lower_bound` / `ci_low` / `prediction_interval`——
 * 猜错口径会让"拿到了预测"看起来像"没有区间"，台账于是全是无区间行，
 * 区间覆盖率永远算不出来。取不到保形区间时退到分位对，两者都没有才留空。
 */
function parsePredictionTargets(rawJson: string | null | undefined): ParsedPredictionTarget[] {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(rawJson); } catch { return []; }
  const list = (parsed as { predictions?: unknown })?.predictions;
  if (!Array.isArray(list)) return [];
  const num = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const out: ParsedPredictionTarget[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const field = typeof row.field_code === 'string' ? row.field_code.trim() : '';
    if (!field || seen.has(field)) continue;
    seen.add(field);
    let lower = num(row.conf_lo); let upper = num(row.conf_hi);
    if (lower == null || upper == null) { lower = num(row.q10); upper = num(row.q90); }
    if (lower != null && upper != null && lower > upper) { const swap = lower; lower = upper; upper = swap; }
    out.push({
      field_code: field, predicted_value: num(row.predicted_value),
      predicted_lower: lower == null || upper == null ? null : lower,
      predicted_upper: lower == null || upper == null ? null : upper,
    });
  }
  return out;
}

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
    const id = randomUUID();
    const now = raw.created_at == null ? new Date().toISOString() : text(raw.created_at, 'created_at', 64);
    if (!Number.isFinite(Date.parse(now))) throw new Error('created_at必须是有效 ISO 时间');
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

  /**
   * V6.7 J53：任务预测落库时**自动登记台账**（预测侧）。
   *
   * 为什么必须自动：M8 的 QUALIFIED 数的是台账里 `actual_value` 非空的行
   * （每目标 ≥ 30 × 11 个目标 = 330 条）。靠人在模型门里一条条手敲不是产品路径——
   * J41 把手工入口补齐之后，装机现场两轮全链跑完台账仍然只有 2 行，就是这个原因。
   *
   * 两条边界写死在这里，别再重新讨论：
   *  · **台账是追加式的**。`ml_prediction_results` 是 `INSERT OR REPLACE`（同一任务重跑会覆盖），
   *    台账绝不能跟着被覆盖——每一次预测都是一件已经发生的事，要各留一行。
   *  · **同一次预测事件只留一行**。身份取 `(task_id, target_field_code, created_at)`，
   *    其中 `created_at` 就是这次预测的 `computed_at`（由调用方传入，不是写库时刻）。
   *    重复触发同一次落库（重试、双发）因此幂等；重新预测则是**新的** computed_at，照常追加。
   *    单进程同步写（Electron 主进程 + better-sqlite3），本方法整体在调用方事务内，
   *    "先查后插"没有并发窗口，无需再加唯一索引。
   *
   * 绝不静默：一条都登记不上时按真因写一条审计（`PREDICTION_OBSERVATION_AUTO_SKIPPED`），
   * 原因码指名到底是"没有生效模型"还是"字段不在字典"——`some(...)` 式的笼统理由等于没报。
   * 预测本身**不因台账登记失败而失败**：预测是主产物，台账是随附证据。
   */
  autoRegisterTaskPrediction(input: PredictionAutoRegisterInput, actor: string): PredictionAutoRegisterResult {
    const db = getDatabase();
    const empty = (reason: string): PredictionAutoRegisterResult => {
      auditRepository.writeAuditLog({
        action_code: 'PREDICTION_OBSERVATION_AUTO_SKIPPED', action_target_type: 'analysis_task',
        action_target_id: Number.isSafeInteger(input.task_id) ? Number(input.task_id) : undefined,
        operator_name: actor, detail_json: JSON.stringify({ blocked_reason: reason, computed_at: input.computed_at }),
      });
      return { model_registry_id: null, batch_id: null, registered: [], duplicated: [], skipped: [], blocked_reason: reason };
    };

    let taskId: number;
    let createdAt: string;
    try {
      taskId = positiveInt(input.task_id, 'task_id');
      createdAt = text(input.computed_at, 'computed_at', 64);
      if (!Number.isFinite(Date.parse(createdAt))) throw new Error('computed_at必须是有效 ISO 时间');
    } catch (e) { return empty(`INVALID_INPUT:${(e as Error).message}`); }

    const targets = parsePredictionTargets(input.prediction_json);
    if (!targets.length) return empty('PREDICTION_JSON_HAS_NO_TARGETS');

    const task = db.prepare('SELECT process_code,production_batch_id FROM analysis_tasks WHERE id=?').get(taskId) as
      { process_code: string | null; production_batch_id: string | null } | undefined;
    if (!task) return empty('TASK_NOT_FOUND');
    if (!task.process_code) return empty('TASK_HAS_NO_PROCESS_CODE');

    // 只认**当前正式版本**：把标签记到候选/退役模型头上，等于让 M8 的证据落在错的主语上。
    const model = db.prepare(`SELECT id FROM ml_model_registry
      WHERE process_code=? AND status='active' ORDER BY activated_at DESC,id DESC LIMIT 1`)
      .get(task.process_code) as { id: number } | undefined;
    if (!model) return empty('NO_ACTIVE_MODEL_FOR_PROCESS');

    // 批次要真的在册才绑：绑一个不存在的批次会被 recordPrediction 逐条拒掉，
    // 表现成"11 个目标一个都没登记"，真因却在别处。
    const batchId = task.production_batch_id
      && db.prepare('SELECT 1 FROM production_batches WHERE id=?').get(task.production_batch_id)
      ? task.production_batch_id : null;

    const result: PredictionAutoRegisterResult = {
      model_registry_id: model.id, batch_id: batchId,
      registered: [], duplicated: [], skipped: [], blocked_reason: null,
    };
    const dedupe = db.prepare('SELECT 1 FROM prediction_observations WHERE task_id=? AND target_field_code=? AND created_at=?');
    for (const target of targets) {
      if (target.predicted_value == null) { result.skipped.push({ field_code: target.field_code, reason: 'NO_PREDICTED_VALUE' }); continue; }
      if (!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(target.field_code)) {
        result.skipped.push({ field_code: target.field_code, reason: 'FIELD_NOT_IN_DICTIONARY' }); continue;
      }
      if (dedupe.get(taskId, target.field_code, createdAt)) { result.duplicated.push(target.field_code); continue; }
      try {
        this.recordPrediction({
          model_registry_id: model.id, task_id: taskId, batch_id: batchId,
          target_field_code: target.field_code, predicted_value: target.predicted_value,
          predicted_lower: target.predicted_lower, predicted_upper: target.predicted_upper,
          created_at: createdAt,
        }, actor);
        result.registered.push(target.field_code);
      } catch (e) {
        result.skipped.push({ field_code: target.field_code, reason: `RECORD_FAILED:${(e as Error).message}` });
      }
    }
    if (result.skipped.length || !result.registered.length) {
      auditRepository.writeAuditLog({
        action_code: 'PREDICTION_OBSERVATION_AUTO_SKIPPED', action_target_type: 'analysis_task', action_target_id: taskId,
        operator_name: actor, detail_json: JSON.stringify({
          model_registry_id: model.id, computed_at: createdAt,
          registered: result.registered.length, duplicated: result.duplicated.length, skipped: result.skipped,
        }),
      });
    }
    return result;
  }

  /**
   * V6.7 J53：化验回录时**自动回填实绩**（实绩侧）。
   *
   * 匹配口径：同一任务、同一字段、**最近一条尚未回填**的台账行。
   * 取最近而不是最早——化验值是对"当前这次预测"的检验；同一任务重跑留下的旧预测行
   * 确实没有被这份化验单检验过，留空是事实，不是缺口。
   *
   * 误差、误差百分比与区间覆盖一律由 `recordActual` 服务端现算（J41 的规矩）。
   * 取不到具名回录人时**不回填**（宁可不记，也不拿别人顶替回录人的身份）。
   */
  backfillActualFromTask(input: ActualBackfillInput, actor: string | null | undefined): ActualBackfillOutcome {
    const skip = (reason: string): ActualBackfillOutcome => ({ field_code: String(input.field_code || ''), filled: false, observation_id: null, reason });
    if (typeof actor !== 'string' || !actor.trim()) return skip('ACTOR_UNKNOWN');
    let taskId: number; let field: string;
    try {
      taskId = positiveInt(input.task_id, 'task_id');
      field = text(input.field_code, 'field_code', 128);
    } catch (e) { return skip(`INVALID_INPUT:${(e as Error).message}`); }
    if (typeof input.actual_value !== 'number' || !Number.isFinite(input.actual_value)) return skip('ACTUAL_NOT_FINITE');
    const row = getDatabase().prepare(`SELECT id FROM prediction_observations
      WHERE task_id=? AND target_field_code=? AND actual_value IS NULL
      ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(taskId, field) as { id: string } | undefined;
    if (!row) return skip('NO_OPEN_OBSERVATION');
    try {
      this.recordActual(row.id, {
        actual_value: input.actual_value,
        actual_unit: input.actual_unit ?? null,
        observed_at: input.observed_at ?? null,
      }, actor.trim());
      return { field_code: field, filled: true, observation_id: row.id, reason: null };
    } catch (e) {
      return { field_code: field, filled: false, observation_id: row.id, reason: `RECORD_ACTUAL_FAILED:${(e as Error).message}` };
    }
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
