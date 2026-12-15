/**
 * Q027：旧状态仅按 field_code 聚合，没有任务、工艺和版本身份，保留历史查阅，
 * 不再写新值、触发告警、替换预测或用于生产建议。新实绩比较见 task-prediction-detail。
 */
import type { Database } from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { pinTaskPrediction } from './task-prediction-detail';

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

  // 兼容原反馈事务和离线工具的调用约定。只有工作流把服务端摘要放入本次审计，外部传值不能造出绑定。
  recomputeAndStoreBias(taskId: number, _actualValuesJson: string | undefined): string | null {
    if (!this.db.inTransaction) return null;
    return pinTaskPrediction(this.db, taskId);
  }

  getBiasState(): BiasEntry[] {
    return this.db.prepare<[], BiasEntry>(`
      SELECT field_code, bias_value, n_samples, updated_at
      FROM pred_bias_state
      ORDER BY ABS(bias_value) DESC
    `).all() as BiasEntry[];
  }

  /** 旧 API 没有足够的身份，必须逐位保留原预测（包括小数和零）。 */
  applyCorrection(predictions: Array<{field_code:string;predicted_value:number}>): CorrectedPrediction[] {
    return predictions.map(p=>({field_code:p.field_code,raw_value:p.predicted_value,
      corrected_value:p.predicted_value,bias:0,n_samples:0}));
  }

  checkGuards(): BiasGuardResult[] { return []; }

  /** 仅保留已有显式清理入口。 */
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
