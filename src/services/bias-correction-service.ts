/**
 * bias-correction-service.ts — G2 化验偏差滚动校正（EWMA）
 *
 * 算法：
 *   bias_new = λ × (actual − predicted) + (1 − λ) × bias_old
 *   corrected = raw_prediction + current_bias
 *   λ = 0.3，窗口 = 最近 5 条含 actual_values_json 的已接受反馈
 *
 * 守卫条件（n_samples ≥ 3 才激活，避免小样本误报）：
 *   |bias| > 0.5 × σ，其中 σ = (safe_range_max − safe_range_min) / 6
 *
 * 存储：pred_bias_state 表（field_code PRIMARY KEY）
 * 重训后：clearBiasForTargets() 清零所有目标字段偏差
 */

import type { Database } from 'better-sqlite3';
import { getDatabase } from '../main/database';

const EWMA_LAMBDA = 0.3;
const WINDOW_SIZE = 5;
const GUARD_SIGMA_MULTIPLIER = 0.5;
const GUARD_MIN_SAMPLES = 3;

export interface BiasEntry {
  field_code: string;
  bias_value: number;
  n_samples: number;
  updated_at: string;
}

export interface BiasGuardResult {
  field_code: string;
  bias_value: number;
  n_samples: number;
  sigma: number;
  triggered: boolean; // |bias| > GUARD_SIGMA_MULTIPLIER × sigma
}

export interface CorrectedPrediction {
  field_code: string;
  raw_value: number;
  corrected_value: number;
  bias: number;
  n_samples: number;
}

class BiasCorrectionService {
  private get db(): Database {
    return getDatabase();
  }

  /**
   * 给定已接受反馈中的 actual_values_json，重新从最近 WINDOW_SIZE 条反馈
   * 计算 EWMA 偏差并写入 pred_bias_state。
   *
   * 由反馈工作流在主进程事务内同步调用；失败必须使反馈、状态与审计整体回滚。
   */
  recomputeAndStoreBias(taskId: number, actualValuesJson: string | undefined): void {
    if (!actualValuesJson) return;

    let actualValues: Record<string, number>;
    try {
      actualValues = JSON.parse(actualValuesJson);
      if (typeof actualValues !== 'object' || actualValues === null) return;
    } catch {
      return;
    }

    // 取最近 WINDOW_SIZE 条含 actual_values_json 的反馈（按 feedback_id DESC）
    const rows = this.db.prepare<[number], {
      actual_values_json: string | null;
      task_id: number;
    }>(`
      SELECT ef.actual_values_json, ef.task_id
      FROM execution_feedbacks ef
      WHERE ef.actual_values_json IS NOT NULL
        AND ef.actual_values_json != ''
        AND ef.task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
      ORDER BY ef.id DESC
      LIMIT ?
    `).all(WINDOW_SIZE) as Array<{ actual_values_json: string | null; task_id: number }>;

    if (rows.length === 0) return;

    // 对每个 actual field_code 重新从头计算 EWMA
    // 按时间从旧到新（rows 是 DESC，反转为 ASC）
    const orderedRows = [...rows].reverse();
    const taskIds = [...new Set(orderedRows.map(r => r.task_id))];
    const predictionByTask = new Map<number, string | null>();
    if (taskIds.length > 0) {
      const placeholders = taskIds.map(() => '?').join(',');
      const predictionRows = this.db.prepare(`
        SELECT task_id, prediction_json FROM (
          SELECT task_id, prediction_json,
                 ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY computed_at DESC, id DESC) AS rn
          FROM ml_prediction_results WHERE task_id IN (${placeholders})
        ) WHERE rn = 1
      `).all(...taskIds) as Array<{ task_id: number; prediction_json: string | null }>;
      for (const row of predictionRows) predictionByTask.set(row.task_id, row.prediction_json);
    }

    // 收集每条反馈涉及的目标字段
    const fieldUpdates: Map<string, { bias: number; count: number }> = new Map();

    for (const row of orderedRows) {
      if (!row.actual_values_json) continue;
      let actual: Record<string, number>;
      try {
        actual = JSON.parse(row.actual_values_json);
      } catch { continue; }

      // 获取该任务的 ML 预测值
      const predictionJson = predictionByTask.get(row.task_id);
      if (!predictionJson) continue;

      let predictions: Array<{ field_code: string; predicted_value: number }>;
      try {
        const parsed = JSON.parse(predictionJson);
        predictions = Array.isArray(parsed?.predictions) ? parsed.predictions : [];
      } catch { continue; }

      for (const pred of predictions) {
        const fc = pred.field_code;
        if (fc === undefined || fc === null) continue;
        const actualVal = actual[fc];
        if (actualVal === undefined || actualVal === null || typeof actualVal !== 'number' || !isFinite(actualVal)) continue;
        if (typeof pred.predicted_value !== 'number' || !isFinite(pred.predicted_value)) continue;

        const error = actualVal - pred.predicted_value;
        const existing = fieldUpdates.get(fc);
        if (!existing) {
          fieldUpdates.set(fc, { bias: error, count: 1 });
        } else {
          // EWMA 更新：bias_new = λ * error + (1 - λ) * bias_old
          existing.bias = EWMA_LAMBDA * error + (1 - EWMA_LAMBDA) * existing.bias;
          existing.count++;
        }
      }
    }

    // 写入 pred_bias_state
    const upsert = this.db.prepare<[string, number, number], void>(`
      INSERT INTO pred_bias_state (field_code, bias_value, n_samples, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(field_code) DO UPDATE SET
        bias_value = excluded.bias_value,
        n_samples  = excluded.n_samples,
        updated_at = excluded.updated_at
    `);

    const upsertMany = this.db.transaction(() => {
      for (const [fc, { bias, count }] of fieldUpdates) {
        upsert.run(fc, bias, count);
      }
    });
    upsertMany();
  }

  /**
   * 读取所有目标字段的当前 EWMA 偏差状态。
   */
  getBiasState(): BiasEntry[] {
    return this.db.prepare<[], BiasEntry>(`
      SELECT field_code, bias_value, n_samples, updated_at
      FROM pred_bias_state
      ORDER BY ABS(bias_value) DESC
    `).all() as BiasEntry[];
  }

  /**
   * 对给定预测列表应用偏差校正，返回校正后数组。
   * 若某字段无偏差记录则校正值 = 原始值（bias=0）。
   */
  applyCorrection(predictions: Array<{ field_code: string; predicted_value: number }>): CorrectedPrediction[] {
    const biasMap = new Map<string, BiasEntry>();
    for (const e of this.getBiasState()) {
      biasMap.set(e.field_code, e);
    }

    return predictions.map(p => {
      const entry = biasMap.get(p.field_code);
      const bias = entry ? entry.bias_value : 0;
      const n = entry ? entry.n_samples : 0;
      return {
        field_code: p.field_code,
        raw_value: p.predicted_value,
        corrected_value: Math.round((p.predicted_value + bias) * 1e6) / 1e6,
        bias: Math.round(bias * 1e6) / 1e6,
        n_samples: n,
      };
    });
  }

  /**
   * 检查守卫条件：|bias| > GUARD_SIGMA_MULTIPLIER × σ。
   * 仅在 n_samples ≥ GUARD_MIN_SAMPLES 时激活，避免小样本误报。
   */
  checkGuards(): BiasGuardResult[] {
    const biasEntries = this.getBiasState();
    if (biasEntries.length === 0) return [];

    const results: BiasGuardResult[] = [];
    for (const entry of biasEntries) {
      if (entry.n_samples < GUARD_MIN_SAMPLES) continue;

      // 从 field_dictionary 读 safe_range 估算 σ
      const fdRow = this.db.prepare<[string], {
        safe_range_min: number | null;
        safe_range_max: number | null;
      }>(`
        SELECT safe_range_min, safe_range_max
        FROM field_dictionary
        WHERE field_code = ?
        LIMIT 1
      `).get(entry.field_code) as { safe_range_min: number | null; safe_range_max: number | null } | undefined;

      if (!fdRow || fdRow.safe_range_min === null || fdRow.safe_range_max === null) continue;
      const sigma = (fdRow.safe_range_max - fdRow.safe_range_min) / 6;
      if (sigma <= 0) continue;

      const triggered = Math.abs(entry.bias_value) > GUARD_SIGMA_MULTIPLIER * sigma;
      results.push({
        field_code: entry.field_code,
        bias_value: entry.bias_value,
        n_samples: entry.n_samples,
        sigma,
        triggered,
      });
    }

    return results;
  }

  /**
   * 重训成功后清零指定目标字段的偏差状态。
   * 若 fieldCodes 为空则清零全部（防御性）。
   */
  clearBiasForTargets(fieldCodes?: string[]): void {
    if (!fieldCodes || fieldCodes.length === 0) {
      this.db.prepare(`DELETE FROM pred_bias_state`).run();
    } else {
      const placeholders = fieldCodes.map(() => '?').join(',');
      this.db.prepare(`DELETE FROM pred_bias_state WHERE field_code IN (${placeholders})`).run(...fieldCodes);
    }
  }
}

export const biasCorrectionService = new BiasCorrectionService();
