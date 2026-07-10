import { makeLogger } from '../main/logger';
import { goldenBatchRepository } from '../repositories/golden-batch-repository';
import { processRepository } from '../repositories/process-repository';

const log = makeLogger('Svc/golden-batch-comparison');

export interface GoldenDeltaBlock {
  batch_label: string;
  deltas: string[];
  /** P4-1：绝对值元数据，仅供脱敏管线同坐标系重写后删除，绝不直接外发 */
  _delta_meta?: Array<{ field_code: string; name: string; cur: number; gold: number; delta: number; iqrN: number | null }>;
}

export class GoldenBatchComparisonService {
  /**
   * 构建黄金批次对照块。Repository 只负责取数，本服务负责差值、IQR 归一、
   * 排序、展示文本和脱敏前元数据派生。
   */
  buildDeltaBlock(taskId: number): GoldenDeltaBlock[] {
    try {
      const batches = goldenBatchRepository.listActive().slice(0, 3).filter(b => b.task_id !== taskId);
      if (batches.length === 0) return [];
      const currentValues = goldenBatchRepository.getFieldValues(taskId);
      if (currentValues.size === 0) return [];

      const iqrCache = new Map<string, number | null>();
      const getIqr = (fieldCode: string): number | null => {
        if (iqrCache.has(fieldCode)) return iqrCache.get(fieldCode)!;
        let iqr: number | null = null;
        try {
          const stats = processRepository.getFieldHistoricalPercentiles(fieldCode);
          if (stats && isFinite(stats.p75 - stats.p25) && stats.p75 - stats.p25 > 1e-9) {
            iqr = stats.p75 - stats.p25;
          }
        } catch { /* ignore */ }
        iqrCache.set(fieldCode, iqr);
        return iqr;
      };

      const result: GoldenDeltaBlock[] = [];
      for (const batch of batches) {
        const goldenValues = goldenBatchRepository.getFieldValues(batch.task_id);
        if (goldenValues.size === 0) continue;

        const diffs: Array<{ field_code: string; cur: number; gold: number; delta: number; ratio: number; iqrN: number | null }> = [];
        for (const [fieldCode, curVal] of currentValues) {
          const goldVal = goldenValues.get(fieldCode);
          if (goldVal === undefined) continue;
          const delta = Math.round((curVal - goldVal) * 10000) / 10000;
          if (delta === 0) continue;
          const iqr = getIqr(fieldCode);
          const iqrN = iqr ? Math.abs(delta) / iqr : null;
          const ratio = iqrN != null ? iqrN
            : (Math.abs(goldVal) > 1e-9 ? Math.abs(delta) / Math.abs(goldVal) : Math.abs(delta));
          diffs.push({ field_code: fieldCode, cur: curVal, gold: goldVal, delta, ratio, iqrN });
        }
        if (diffs.length === 0) continue;

        diffs.sort((a, b) => b.ratio - a.ratio);
        const top10 = diffs.slice(0, 10);
        const fieldNames = goldenBatchRepository.getFieldNames(top10.map(d => d.field_code));

        const deltas = top10.map(d => {
          const name = fieldNames.get(d.field_code) || d.field_code;
          const sign = d.delta > 0 ? '+' : '';
          const devStr = d.iqrN != null
            ? `偏离${Math.round(d.iqrN * 10) / 10}×IQR`
            : `偏离${Math.round(d.ratio * 1000) / 10}%`;
          return `${name}: 当前${d.cur} vs 黄金${d.gold}（Δ${sign}${d.delta}, ${devStr}）`;
        });

        const label = batch.label || batch.task_code || `任务#${batch.task_id}`;
        const _delta_meta = top10.map(d => ({
          field_code: d.field_code,
          name: fieldNames.get(d.field_code) || d.field_code,
          cur: d.cur,
          gold: d.gold,
          delta: d.delta,
          iqrN: d.iqrN,
        }));
        result.push({ batch_label: label, deltas, _delta_meta });
      }
      return result;
    } catch (e) {
      log.warn(`[buildDeltaBlock] 黄金批次对照构建失败（不阻断）:: ${e}`);
      return [];
    }
  }
}

export const goldenBatchComparisonService = new GoldenBatchComparisonService();
