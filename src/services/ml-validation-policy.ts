/**
 * ML 训练的验证口径与样本时间（V6.8 Z1 D1 第六堵墙，负责人裁定：放宽数据收录门槛，不卡死按生产批次）。
 *
 * 冲突：该工艺默认验证口径是 group_batch（按 `_production_batch_id` 留出，须 ≥2 个非空批次、
 * 不回退随机）；而 V6.8 R2 已拍板文件导入任务**不绑生产批次**（批次事后关联）。于是文件导入这条主路
 * 训出的模型永远拿不到交叉验证指标，R55 注册闸永不放行——与样本多少无关。
 *
 * 裁定后的口径：
 *   - 样本都带生产批次 ⇒ 照旧按批次留出（配置不变）；
 *   - 有样本不带生产批次 ⇒ 本次训练改用**时间滚动留出**（训练在前、验证在后，与 R6「本厂回测」同一思路），
 *     时间字段 `_sampled_at`；改用的原因写进收据，不静默；
 *   - 样本时间按可信度取：生产批次过程窗结束 → 文件导入任务的证据时间窗结束（`file_import_range`）→ 任务创建时间，
 *     来源写进 `_sampled_at_source`；
 *   - 判据本身不放宽：交叉验证仍要 ≥10 条有效样本，注册仍要验证出来的 R² 与技能分（R55）。
 */
import type Database from 'better-sqlite3';

export type MlValidationMode = 'random_kfold' | 'group_batch' | 'time_rolling' | 'time_rolling_batch';
export interface MlValidationConfigLike {
  mode?: MlValidationMode;
  groupField?: string;
  timeField?: string;
  folds?: number;
}
export interface EffectiveValidation extends MlValidationConfigLike {
  /** 与配置不同时的原因（写进训练收据）；与配置相同时为 null。 */
  fallback_reason: string | null;
  configured_mode: MlValidationMode | null;
}

export const SAMPLE_TIME_FIELD = '_sampled_at';

export type SampleTimeSource = 'batch_process_window' | 'file_import_range' | 'task_created_at' | null;

/** 样本时间：生产批次过程窗 → 任务证据时间窗 → 任务创建时间。 */
export function sampleTimeForTask(
  db: Database.Database,
  taskId: number,
  batchWindow?: { window_start?: string | null; window_end?: string | null } | null,
): { start: string | null; end: string | null; source: SampleTimeSource } {
  if (batchWindow && batchWindow.window_end) {
    return { start: batchWindow.window_start ?? null, end: batchWindow.window_end, source: 'batch_process_window' };
  }
  const row = db.prepare('SELECT evidence_window_start AS s, evidence_window_end AS e, created_at AS c FROM analysis_tasks WHERE id=?')
    .get(taskId) as { s?: string | null; e?: string | null; c?: string | null } | undefined;
  if (row && row.e) return { start: row.s ?? null, end: row.e, source: 'file_import_range' };
  if (row && row.c) return { start: null, end: row.c, source: 'task_created_at' };
  return { start: null, end: null, source: null };
}

const hasBatch = (sample: Record<string, unknown>): boolean => {
  const v = sample._production_batch_id;
  return v !== null && v !== undefined && String(v).trim() !== '';
};

/** 写进训练收据 validation 段的口径字段（无口径时为空对象）。 */
export function validationReceiptFields(v: EffectiveValidation | null | undefined): Record<string, unknown> {
  if (!v) return {};
  return { mode: v.mode ?? null, configured_mode: v.configured_mode, validation_fallback_reason: v.fallback_reason };
}

/** 本次训练实际采用的验证口径：按批次留出的配置遇到无批次样本时，改用时间滚动留出。 */
export function effectiveValidationForSamples(
  configured: MlValidationConfigLike | undefined,
  samples: ReadonlyArray<Record<string, unknown>>,
): EffectiveValidation {
  const base: MlValidationConfigLike = { ...(configured || {}) };
  const configuredMode = base.mode ?? null;
  const needsBatch = configuredMode === 'group_batch' || configuredMode === 'time_rolling_batch';
  const missing = samples.filter(s => !hasBatch(s)).length;
  if (!needsBatch || missing === 0) return { ...base, fallback_reason: null, configured_mode: configuredMode };
  return {
    mode: 'time_rolling',
    timeField: SAMPLE_TIME_FIELD,
    folds: base.folds ?? 5,
    fallback_reason: `${missing}/${samples.length} 条样本未关联生产批次（文件导入任务按 V6.8 R2 事后关联批次），`
      + `按批次留出无法验证，本次改用时间滚动留出（训练在前、验证在后）`,
    configured_mode: configuredMode,
  };
}
