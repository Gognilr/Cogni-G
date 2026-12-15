import { verifiedCaptureSql } from '../shared/contracts/evidence-rule-scope';
import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { ENGINE_ADMITTED_DATA_ORIGINS } from './ml-engine-contract';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';

const ORIGIN_PARAMS = ENGINE_ADMITTED_DATA_ORIGINS.map(() => '?').join(',');
// Do not use a task's current batch to complete a historical prediction. An
// unbound attempt is retained for diagnostics, not counted as a measured case.
const PINNED_SHADOW = `EXISTS (
  SELECT 1 FROM analysis_tasks t
  JOIN ml_model_registry m ON m.id=o.model_registry_id AND m.process_code=t.process_code
  JOIN production_batches b ON b.id=o.batch_id AND b.process_code=t.process_code AND b.status='confirmed'
  WHERE t.id=o.task_id AND t.production_batch_id=o.batch_id AND t.data_origin=o.data_origin
)`;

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
  data_origin: string; purpose: ObservationPurpose;
  actual_capture_method: 'UNKNOWN' | 'MANUAL_NOTE' | 'TASK_MEASUREMENT';
  actual_unit: string | null; actual_lineage_id: string | null; error_value: number | null; error_percent: number | null; observed_at: string | null; created_at: string;
}
export interface IntervalCoverage { total: number; with_interval: number; covered: number; coverage: number | null; }
/**
 * V6.8 S3-2（S3-c，迁移 v110）：台账行用途。
 *  · ANALYSIS：任务分析实际用到的预测（J53 自动登记 / 手工登记）——现有全部读取口径只认它；
 *  · SHADOW：数据引擎对候选模型的影子预测，只写本台账，不写 ml_prediction_results、不进分析上下文、不进外发包。
 */
export type ObservationPurpose = 'ANALYSIS' | 'SHADOW';
/** 影子预测写台账的输入（仅数据引擎内部使用，不经 IPC）。predicted_value 为空 = 这次影子预测失败（计入失败率）。 */
export interface ShadowPredictionInput {
  model_registry_id: number; task_id: number; batch_id?: string | null; target_field_code: string;
  predicted_value: number | null; predicted_lower?: number | null; predicted_upper?: number | null;
  /** 检测器是否判「超出应用域」；取不到传 null。 */
  ood_flag: boolean | null;
  created_at?: string | null;
}
/** 影子期逐目标的统计（服务端现算）。 */
export interface ShadowTargetStats {
  target_field_code: string;
  /** 已登记的影子预测行数（含失败行）。 */
  attempts: number;
  /** 预测失败（无预测值）的行数。 */
  failed: number;
  /** 已回填实绩且有预测值的行数（= 影子观测数）。 */
  observed: number;
  /** 其中同时有区间的行数 / 实绩落在区间内的行数。 */
  with_interval: number; covered: number; coverage: number | null;
  /** 影子观测的平均绝对误差；无观测为 null。 */
  mae: number | null;
  /** 观测所属的互异批次数（行上的 batch_id，缺则取任务绑定的生产批次；都没有不计）。 */
  batches: number;
  /** 影子预测中检测器判超出应用域的行数 / 有 OOD 判定的行数。 */
  ood_flagged: number; ood_judged: number;
}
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
  /** Internal task writer only. A pointer to a recorded cell, NOT a certification. */
  task_cell_lineage_id?: string;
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

/** v124: corroborate one task cell as written inside the current transaction.
 * File receipts are NOT production batches. Neither this pointer nor a sample
 * timestamp proves availability at forecast time, verification or qualification.
 */
function sourceForCell(input: ActualBackfillInput, actor: string): { id: string; digest: string; unit: string | null } | null {
  const db = getDatabase();
  if (!db.inTransaction || !input.task_cell_lineage_id || !input.observed_at) return null;
  const rows = db.prepare(`SELECT l.id,l.entity_id,l.unit,l.current_value_json,l.original_value_json,l.source_locator,
    l.source_file_sha256,l.import_batch_id,u.purpose
    FROM data_lineage_records l
    JOIN data_usage_links u ON u.lineage_id=l.id
    JOIN historian_import_batches b ON b.batch_id=l.import_batch_id
    WHERE l.id=? AND l.field_code=? AND l.source_declared_by=? AND l.acquisition_source='FILE'
    AND l.value_kind='OBSERVED' AND l.source_system='LIMS_FILE_EXPORT'
    AND u.consumer_type='task' AND u.consumer_id=?`).all(
    input.task_cell_lineage_id, input.field_code, actor, String(input.task_id),
  ) as Array<{ id: string; entity_id: string; unit: string | null; current_value_json: string;
    original_value_json: string; source_locator: string; source_file_sha256: string;
    import_batch_id: number; purpose: string }>;
  if (rows.length !== 1) return null;
  const row = rows[0];
  const loc = JSON.parse(row.source_locator);
  const original = JSON.parse(row.original_value_json);
  const origin = loc.origin === 'lims_import' ? 'lims_import' : 'lab_report_task';
  if (!/^[a-f0-9]{64}$/i.test(row.source_file_sha256) || loc.file_sha256 !== row.source_file_sha256 ||
      loc.field_code !== input.field_code || String(loc.target_row_id) !== row.entity_id ||
      loc.sampled_at !== input.observed_at || loc.value_column !== loc.target_column ||
      row.purpose !== [origin, loc.target_table, row.entity_id, loc.value_column].join(':') ||
      original.dataClass !== 'LAB_RESULT' || original.originalValue !== input.actual_value ||
      JSON.parse(row.current_value_json) !== input.actual_value) return null;
  if (origin === 'lims_import' && (loc.import_batch_id !== row.import_batch_id ||
      loc.candidate_count !== 1 || loc.basis !== 'LAG_ALIGNED_TO_EVIDENCE_WINDOW')) return null;
  return { id: row.id, digest: row.source_file_sha256, unit: row.unit };
}

export interface ParsedPredictionTarget {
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
export function parsePredictionTargets(rawJson: string | null | undefined): ParsedPredictionTarget[] {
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
    return this.persistPrediction(raw, actor, 'TEST_MANUAL');
  }

  private persistPrediction(raw: PredictionInput, actor: string, origin: string): PredictionObservation {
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
    // V6.8 S4-2a（§3.6）：放大推演任务不进预测—实绩台账（它的预测没有独立的实测可比，登记只会污染模型资格证据）。
    if (taskId != null && isScaleupDeductionTask(db, taskId)) throw new Error('放大推演任务不进预测台账');
    if (batchId != null && !db.prepare('SELECT 1 FROM production_batches WHERE id=?').get(batchId)) throw new Error('生产批次不存在');
    if (!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(target)) throw new Error('目标字段不存在于字段字典');
    if (taskId != null && batchId != null) {
      const bound = db.prepare('SELECT production_batch_id FROM analysis_tasks WHERE id=?').get(taskId) as { production_batch_id: string | null } | undefined;
      if (bound?.production_batch_id != null && bound.production_batch_id !== batchId) throw new Error('预测批次必须与任务绑定的生产批次一致');
    }
    const id = randomUUID();
    const now = raw.created_at == null ? new Date().toISOString() : text(raw.created_at, 'created_at', 64);
    if (!Number.isFinite(Date.parse(now))) throw new Error('created_at必须是有效 ISO 时间');
    db.prepare(`INSERT INTO prediction_observations (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,predicted_lower,predicted_upper,created_at,data_origin)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, modelId, taskId, batchId, target, predicted, lower, upper, now, origin);
    auditRepository.writeAuditLog({ action_code: 'PREDICTION_OBSERVATION_RECORDED', action_target_type: 'prediction_observation', action_target_uuid: id, operator_name: actor,
      detail_json: JSON.stringify({ model_registry_id: modelId, task_id: taskId, batch_id: batchId, target_field_code: target }) });
    return this.get(id)!;
  }

  recordActual(idRaw: unknown, raw: ObservationInput, actor: string): PredictionObservation {
    const row = this.get(idRaw);
    if (!row) throw new Error('预测观察记录不存在');
    if (row.purpose !== 'ANALYSIS' || row.data_origin !== 'TEST_MANUAL') {
      throw new Error('自动预测或来源未确认的台账不可手工回录实绩，请从任务化验回录；手工备忘可另行登记。');
    }
    return this.saveActual(row.id, raw, actor, 'MANUAL_NOTE');
  }

  private saveActual(idRaw: unknown, raw: ObservationInput, actor: string, method: PredictionObservation['actual_capture_method']): PredictionObservation {
    const id = text(idRaw, 'id', 128); const actual = finiteOrNull(raw.actual_value, 'actual_value');
    if (actual == null) throw new Error('actual_value不能为空');
    const unit = raw.actual_unit == null ? null : text(raw.actual_unit, 'actual_unit', 64);
    const lineage = raw.actual_lineage_id == null ? null : text(raw.actual_lineage_id, 'actual_lineage_id', 128);
    const observedAt = raw.observed_at == null ? new Date().toISOString() : text(raw.observed_at, 'observed_at', 64);
    if (!Number.isFinite(Date.parse(observedAt))) throw new Error('observed_at必须是有效 ISO 时间');
    const db = getDatabase();
    return db.transaction(() => {
      const row = this.get(id);
      if (!row) throw new Error('预测观察记录不存在'); if (row.actual_value != null) throw new Error('实际值已回录，不允许静默覆盖');
      if (lineage != null && !db.prepare('SELECT 1 FROM data_lineage_records WHERE id=?').get(lineage)) throw new Error('实际值血缘记录不存在');
      const error = row.predicted_value == null ? null : actual - row.predicted_value;
      const errorPercent = error == null || row.predicted_value == null || row.predicted_value === 0 ? null : error / Math.abs(row.predicted_value) * 100;
      const changed = db.prepare(`UPDATE prediction_observations SET actual_value=?,actual_unit=?,actual_lineage_id=?,error_value=?,error_percent=?,observed_at=?,actual_capture_method=? WHERE id=? AND actual_value IS NULL`)
        .run(actual, unit, lineage, error, errorPercent, observedAt, method, id);
      if (changed.changes !== 1) throw new Error('实际值已回录，或预测记录不再可写');
      auditRepository.writeAuditLog({ action_code: 'PREDICTION_OBSERVATION_ACTUAL_RECORDED', action_target_type: 'prediction_observation', action_target_uuid: id, operator_name: actor,
        detail_json: JSON.stringify({ actual_lineage_id: lineage, observed_at: observedAt, actual_capture_method: method }) });
      return this.get(id)!;
    })();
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

    const task = db.prepare('SELECT process_code,production_batch_id,data_origin FROM analysis_tasks WHERE id=?').get(taskId) as
      { process_code: string | null; production_batch_id: string | null; data_origin: string | null } | undefined;
    if (!task) return empty('TASK_NOT_FOUND');
    // v124 无独立的制单方式列。TEST_MANUAL 专供手工备忘，不写入与它无法区分的自动分析行。
    if (task.data_origin === 'TEST_MANUAL') return empty('MANUAL_TASK_NOT_AUTOMATIC');
    if (isScaleupDeductionTask(db, taskId)) return empty('SCALEUP_DEDUCTION_TASK');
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
    const dedupe = db.prepare("SELECT 1 FROM prediction_observations WHERE task_id=? AND target_field_code=? AND created_at=? AND purpose='ANALYSIS' AND model_registry_id=? AND data_origin=?");
    for (const target of targets) {
      if (target.predicted_value == null) { result.skipped.push({ field_code: target.field_code, reason: 'NO_PREDICTED_VALUE' }); continue; }
      if (!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(target.field_code)) {
        result.skipped.push({ field_code: target.field_code, reason: 'FIELD_NOT_IN_DICTIONARY' }); continue;
      }
      if (dedupe.get(taskId, target.field_code, createdAt, model.id, task.data_origin || 'LEGACY_EXISTING')) { result.duplicated.push(target.field_code); continue; }
      try {
        this.persistPrediction({
          model_registry_id: model.id, task_id: taskId, batch_id: batchId,
          target_field_code: target.field_code, predicted_value: target.predicted_value,
          predicted_lower: target.predicted_lower, predicted_upper: target.predicted_upper,
          created_at: createdAt,
        }, actor, task.data_origin || 'LEGACY_EXISTING');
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
    // V6.8 S4-2a（§3.6）：放大推演任务不回填台账实绩。
    if (isScaleupDeductionTask(getDatabase(), taskId)) return skip('SCALEUP_DEDUCTION_TASK');
    // V6.8 S3-c：分析行与影子行是两条独立的台账线——实绩（化验值）对两者都是事实，各回填最近一条未回填的行。
    // 若只取「最近一条」，晚于分析预测落下的影子行会把分析行永远挡在回填之外。返回值仍是分析行的结果（沿用既有语义）；
    // 没有分析行时返回影子行的结果。
    const openRows = getDatabase().prepare(`SELECT id,purpose FROM prediction_observations
      WHERE task_id=? AND target_field_code=? AND actual_value IS NULL AND data_origin <> 'TEST_MANUAL'
      ORDER BY created_at DESC,rowid DESC`).all(taskId, field) as Array<{ id: string; purpose: string }>;
    const latest = new Map<string, string>();
    for (const open of openRows) if (!latest.has(open.purpose)) latest.set(open.purpose, open.id);
    if (latest.size === 0) return skip('NO_OPEN_OBSERVATION');
    let source: ReturnType<typeof sourceForCell> = null;
    if (input.task_cell_lineage_id !== undefined) {
      try { source = sourceForCell(input, actor.trim()); }
      catch { return skip('TASK_CELL_SOURCE_UNAVAILABLE'); }
      if (!source) return skip('TASK_CELL_SOURCE_UNVERIFIED');
      if (latest.size !== openRows.length) return skip('TASK_CELL_AMBIGUOUS_PREDICTION');
      // Don't let an old or reassigned prediction absorb a new source. A
      // second import creates a new lineage UUID, so compare file identity.
      const db = getDatabase();
      for (const [purpose, id] of latest) {
        if (!db.prepare(`SELECT 1 FROM prediction_observations o WHERE o.id=?
            AND o.data_origin IN (${ORIGIN_PARAMS}) AND ${PINNED_SHADOW}`).get(id, ...ENGINE_ADMITTED_DATA_ORIGINS)) {
          return skip('TASK_CELL_SCOPE_UNVERIFIED');
        }
        if (db.prepare(`SELECT 1 FROM prediction_observations o
            JOIN data_lineage_records l ON l.id=o.actual_lineage_id
            WHERE o.task_id=? AND o.target_field_code=? AND o.purpose=?
            AND o.data_origin IN (${ORIGIN_PARAMS}) AND l.source_file_sha256=? AND o.observed_at=?`)
            .get(taskId, field, purpose, ...ENGINE_ADMITTED_DATA_ORIGINS, source.digest, input.observed_at)) {
          return skip('TASK_CELL_ALREADY_USED');
        }
      }
    }
    const outcomes: ActualBackfillOutcome[] = [];
    for (const purpose of ['ANALYSIS', 'SHADOW']) {
      const id = latest.get(purpose);
      if (!id) continue;
      try {
        this.saveActual(id, {
          actual_value: input.actual_value,
          actual_unit: source ? source.unit : input.actual_unit ?? null,
          actual_lineage_id: source?.id ?? null,
          observed_at: input.observed_at ?? null,
        }, actor.trim(), source ? 'TASK_MEASUREMENT' : 'UNKNOWN');
        outcomes.push({ field_code: field, filled: true, observation_id: id, reason: null });
      } catch (e) {
        outcomes.push({ field_code: field, filled: false, observation_id: id, reason: `RECORD_ACTUAL_FAILED:${(e as Error).message}` });
      }
    }
    return outcomes.find(outcome => outcome.filled) ?? outcomes[0];
  }

  /**
   * V6.8 S3-c：影子预测写台账（purpose='SHADOW'）。**只写 prediction_observations**——不写 ml_prediction_results、
   * 不进分析上下文、不进外发包。只接受候选 / 已验证（未批准）的模型：已上岗的模型走分析台账，退役 / 已批准的模型不再观测。
   * 同一 (模型, 任务, 目标) 只留一行（影子期按「独立任务」计观测数，重复触发幂等）。返回新行 id；重复返回 null。
   */
  recordShadowPrediction(raw: ShadowPredictionInput, actor: string): string | null {
    const db = getDatabase();
    const modelId = positiveInt(raw.model_registry_id, 'model_registry_id');
    const taskId = positiveInt(raw.task_id, 'task_id');
    const target = text(raw.target_field_code, 'target_field_code', 128);
    const predicted = finiteOrNull(raw.predicted_value, 'predicted_value');
    const lower = finiteOrNull(raw.predicted_lower, 'predicted_lower'); const upper = finiteOrNull(raw.predicted_upper, 'predicted_upper');
    if ((lower == null) !== (upper == null)) throw new Error('预测区间必须同时给出上下界');
    if (lower != null && upper != null && lower > upper) throw new Error('预测区间下界不能大于上界');
    if (predicted == null && (lower != null || upper != null)) throw new Error('没有预测值时不能带区间');
    const model = db.prepare('SELECT status,process_code FROM ml_model_registry WHERE id=?').get(modelId) as { status: string; process_code: string } | undefined;
    if (!model) throw new Error('模型注册记录不存在');
    if (model.status !== 'candidate' && model.status !== 'validated') {
      throw new Error(`影子预测只接受候选或已验证（未批准）的模型，当前状态为 ${model.status}`);
    }
    const task = db.prepare('SELECT process_code, production_batch_id, data_origin FROM analysis_tasks WHERE id=?').get(taskId) as
      { process_code: string; production_batch_id: string | null; data_origin: string | null } | undefined;
    if (!task) throw new Error('分析任务不存在');
    if (task.process_code !== model.process_code || (raw.batch_id != null && raw.batch_id !== task.production_batch_id)) throw new Error('影子预测的模型、任务和批次必须属于同一工艺和任务');
    if (isScaleupDeductionTask(db, taskId)) throw new Error('放大推演任务不进预测台账');
    if (!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(target)) throw new Error('目标字段不存在于字典');
    if (db.prepare("SELECT 1 FROM prediction_observations WHERE model_registry_id=? AND task_id=? AND target_field_code=? AND purpose='SHADOW'")
      .get(modelId, taskId, target)) return null;
    const batchCandidate = raw.batch_id ?? task.production_batch_id;
    if (batchCandidate && !db.prepare('SELECT 1 FROM production_batches WHERE id=? AND process_code=? AND status=\'confirmed\'').get(batchCandidate, model.process_code)) {
      throw new Error('影子观测所属批次须已确认，与该模型、任务的工艺必须一致');
    }
    const batchId = batchCandidate ? String(batchCandidate) : null;
    const createdAt = raw.created_at == null ? new Date().toISOString() : text(raw.created_at, 'created_at', 64);
    if (!Number.isFinite(Date.parse(createdAt))) throw new Error('created_at必须是有效 ISO 时间');
    const id = randomUUID();
    // 实绩的来源口径随任务走：演示 / 回环 / 手工来源的任务不会被观测（见编排器），这里仍把任务来源带上，让资格评估的同口径排除可见。
    db.prepare(`INSERT INTO prediction_observations
      (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,predicted_lower,predicted_upper,created_at,purpose,ood_flag,data_origin)
      VALUES (?,?,?,?,?,?,?,?,?,'SHADOW',?,?)`).run(id, modelId, taskId, batchId, target, predicted, lower, upper, createdAt,
      raw.ood_flag == null ? null : (raw.ood_flag ? 1 : 0), task.data_origin || 'LEGACY_EXISTING');
    auditRepository.writeAuditLog({ action_code: 'PREDICTION_OBSERVATION_RECORDED', action_target_type: 'prediction_observation', action_target_uuid: id, operator_name: actor,
      detail_json: JSON.stringify({ purpose: 'SHADOW', model_registry_id: modelId, task_id: taskId, target_field_code: target, failed: predicted == null }) });
    return id;
  }

  /** 影子期逐目标统计（服务端现算，影子评估的唯一数据来源）。 */
  shadowStats(modelIdRaw: unknown, targets: readonly string[]): ShadowTargetStats[] {
    const modelId = positiveInt(modelIdRaw, 'model_registry_id'); const db = getDatabase();
    const one = db.prepare(`WITH scoped AS (
        SELECT o.*, ${PINNED_SHADOW} AS pinned, ${verifiedCaptureSql()} AS verified FROM prediction_observations o
        JOIN ml_model_registry model ON model.id=o.model_registry_id
        JOIN analysis_tasks task ON task.id=o.task_id AND task.process_code=model.process_code
        WHERE o.model_registry_id=? AND o.purpose='SHADOW' AND o.target_field_code=?
          AND o.data_origin IN (${ORIGIN_PARAMS}) AND task.data_origin=o.data_origin
      ), marked AS (
        SELECT *, (pinned AND verified AND predicted_value IS NOT NULL AND actual_value IS NOT NULL) AS measured
        FROM scoped
      ) SELECT COUNT(*) AS attempts,
        SUM(CASE WHEN predicted_value IS NULL THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN measured THEN 1 ELSE 0 END) AS observed,
        SUM(CASE WHEN measured AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL THEN 1 ELSE 0 END) AS with_interval,
        SUM(CASE WHEN measured AND actual_value BETWEEN predicted_lower AND predicted_upper THEN 1 ELSE 0 END) AS covered,
        AVG(CASE WHEN measured THEN ABS(actual_value - predicted_value) END) AS mae,
        COUNT(DISTINCT CASE WHEN measured THEN batch_id END) AS batches,
        SUM(CASE WHEN pinned AND ood_flag=1 THEN 1 ELSE 0 END) AS ood_flagged,
        SUM(CASE WHEN pinned AND ood_flag IS NOT NULL THEN 1 ELSE 0 END) AS ood_judged
      FROM marked`);
    return Array.from(new Set(targets.map(String))).sort().map(target => {
      const row = one.get(modelId, target, ...ENGINE_ADMITTED_DATA_ORIGINS) as Record<string, number | null>;
      const withInterval = Number(row.with_interval || 0); const covered = Number(row.covered || 0);
      return {
        target_field_code: target, attempts: Number(row.attempts || 0), failed: Number(row.failed || 0),
        observed: Number(row.observed || 0), with_interval: withInterval, covered,
        coverage: withInterval ? covered / withInterval : null,
        mae: row.mae == null ? null : Number(row.mae), batches: Number(row.batches || 0),
        ood_flagged: Number(row.ood_flagged || 0), ood_judged: Number(row.ood_judged || 0),
      };
    });
  }

  /**
   * V6.8 S3-c：某模型**最近 N 条**已回填实绩且有区间的观测的区间覆盖率（自动退回的判据，R28-Q4）。
   * 分析与影子两种用途一起看（都是这个模型对真实化验值的预测）；不足 N 条返回 null（证据不足不退回）。
   */
  recentCoverage(modelIdRaw: unknown, limit: number): { n: number; covered: number; coverage: number | null } {
    const modelId = positiveInt(modelIdRaw, 'model_registry_id');
    const rows = getDatabase().prepare(`SELECT actual_value, predicted_lower, predicted_upper FROM prediction_observations o
      WHERE model_registry_id=? AND actual_value IS NOT NULL AND predicted_value IS NOT NULL
        AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL
        AND data_origin IN (${ORIGIN_PARAMS}) AND ${verifiedCaptureSql()}
      ORDER BY COALESCE(observed_at, created_at) DESC, o.rowid DESC LIMIT ?`).all(modelId, ...ENGINE_ADMITTED_DATA_ORIGINS, limit) as
      Array<{ actual_value: number; predicted_lower: number; predicted_upper: number }>;
    const covered = rows.filter(row => row.actual_value >= row.predicted_lower && row.actual_value <= row.predicted_upper).length;
    return { n: rows.length, covered, coverage: rows.length >= limit ? covered / rows.length : null };
  }

  /** 区间覆盖率。缺省只数分析台账（现有口径不变）；影子期评估传 'SHADOW'，两者合看传 'ALL'。 */
  coverage(modelIdRaw: unknown, targetRaw?: unknown, purposeRaw: ObservationPurpose | 'ALL' = 'ANALYSIS'): IntervalCoverage {
    const modelId = positiveInt(modelIdRaw, 'model_registry_id'); const db = getDatabase();
    const target = targetRaw == null ? null : text(targetRaw, 'target_field_code', 128);
    const purpose = purposeRaw === 'ALL' ? null : purposeRaw === 'SHADOW' ? 'SHADOW' : 'ANALYSIS';
    const row = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN actual_value IS NOT NULL AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL THEN 1 ELSE 0 END) AS with_interval,
      SUM(CASE WHEN actual_value IS NOT NULL AND predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL AND actual_value BETWEEN predicted_lower AND predicted_upper THEN 1 ELSE 0 END) AS covered
      FROM prediction_observations o WHERE model_registry_id=? AND (? IS NULL OR target_field_code=?) AND (? IS NULL OR purpose=?)
        AND data_origin IN (${ORIGIN_PARAMS}) AND ${verifiedCaptureSql()}`).get(modelId, target, target, purpose, purpose, ...ENGINE_ADMITTED_DATA_ORIGINS) as { total: number; with_interval: number | null; covered: number | null };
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
      FROM prediction_observations o WHERE task_id=? AND purpose='ANALYSIS' AND data_origin IN (${ORIGIN_PARAMS}) AND ${verifiedCaptureSql()}`).get(taskId, ...ENGINE_ADMITTED_DATA_ORIGINS) as { observations: number; error_percent: number | null; with_interval: number | null; covered: number | null };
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
  listByModel(modelIdRaw: unknown, limitRaw?: unknown, purposeRaw: ObservationPurpose | 'ALL' = 'ANALYSIS'): PredictionObservation[] {
    const modelId = positiveInt(modelIdRaw, 'model_registry_id');
    const requested = Number(limitRaw);
    const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 200) : 50;
    const purpose = purposeRaw === 'ALL' ? null : purposeRaw === 'SHADOW' ? 'SHADOW' : 'ANALYSIS';
    return getDatabase().prepare(`SELECT * FROM prediction_observations
      WHERE model_registry_id=? AND (? IS NULL OR purpose=?) ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(modelId, purpose, purpose, limit) as PredictionObservation[];
  }

  get(idRaw: unknown): PredictionObservation | null {
    const id = text(idRaw, 'id', 128); const row = getDatabase().prepare('SELECT * FROM prediction_observations WHERE id=?').get(id) as PredictionObservation | undefined;
    return row || null;
  }
}

export const predictionObservationService = new PredictionObservationService();
