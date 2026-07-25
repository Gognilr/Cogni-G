/**
 * V6.0 G4：离线批次对齐。
 *
 * 此服务只解释已入库的批次最小事实集，不落“建议批次”或例外副本表：确认成批
 * 由 F2 负责。时间一律保留原始 ISO 时间，同时借 G2t 工厂日历取得生产日坐标。
 * 没有唯一候选时宁可输出例外，绝不把化验结果强配到某个批次。
 */
import { getDatabase } from '../main/database';
import { plantCalendarService } from './plant-calendar-service';

export interface BatchAlignmentLabResult {
  id: string;
  sampled_at: string;
  tested_at?: string | null;
  sample_no?: string | null;
  source_record_id?: string | null;
}
export interface BatchAlignmentInput {
  process_code: string;
  lab_results: BatchAlignmentLabResult[];
  /** 化验取样相对过程窗结束的期望时滞；默认 6 小时（TC-TIME-001）。 */
  sample_lag_hours?: number;
  /** 取样允许搜索范围；默认 24 小时，超出即进例外而不是扩大猜测。 */
  max_sample_lag_hours?: number;
  /** 两个候选的置信度差不超过该值即视为歧义；默认 0.08。 */
  ambiguity_margin?: number;
  product_batch_ids?: string[];
}
export interface BatchAlignmentException {
  code: 'INVALID_LAB_TIMING' | 'NO_PROCESS_WINDOW' | 'MAINTENANCE_OVERLAP' | 'AMBIGUOUS_TIME_MATCH' | 'PRODUCT_BATCH_AMBIGUOUS';
  lab_result_id: string;
  message: string;
  candidate_batch_ids: string[];
}
export interface BatchAlignmentSuggestion {
  lab_result_id: string;
  production_batch_id: string;
  process_window_id: string;
  product_batch_id: string | null;
  material_lot_ids: string[];
  confidence: number;
  confidence_breakdown: { time: number; material: number; product: number; calendar: number };
  alignment_method: 'production_day_and_lag_window';
  coordinates: { process_window_end: Record<string, unknown>; sampled_at: Record<string, unknown> };
}
export interface BatchAlignmentResult {
  suggestions: BatchAlignmentSuggestion[];
  exceptions: BatchAlignmentException[];
  evaluated_at: string;
}

interface ProcessWindowRow { id: string; batch_id: string; window_start: string; window_end: string; confidence: number | null; }
interface Candidate { row: ProcessWindowRow; time: number; material: number; calendar: number; score: number; materialLotIds: string[]; endCoordinate: Record<string, unknown>; sampleCoordinate: Record<string, unknown>; }

const HOUR = 3600000;
const clamp = (value: number): number => Math.max(0, Math.min(1, value));
const validIso = (value: string, label: string): number => {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} 必须为有效 ISO 时间`);
  return parsed;
};
const unique = <T>(items: T[]): T[] => [...new Set(items)];

class BatchAlignmentService {
  align(raw: BatchAlignmentInput): BatchAlignmentResult {
    if (!raw || typeof raw.process_code !== 'string' || !raw.process_code.trim()) throw new Error('process_code 不能为空');
    if (!Array.isArray(raw.lab_results) || raw.lab_results.length === 0) throw new Error('至少需要一条化验结果');
    if (raw.lab_results.length > 500) throw new Error('单次最多对齐 500 条化验结果');
    const expectedLag = raw.sample_lag_hours ?? 6;
    const maxLag = raw.max_sample_lag_hours ?? 24;
    const margin = raw.ambiguity_margin ?? 0.08;
    if (![expectedLag, maxLag, margin].every(Number.isFinite) || expectedLag < 0 || maxLag <= 0 || expectedLag > maxLag || margin < 0 || margin > 1) throw new Error('对齐时滞或歧义阈值无效');
    const processCode = raw.process_code.trim();
    const db = getDatabase();
    const windows = db.prepare(`SELECT w.id,w.batch_id,w.window_start,w.window_end,w.confidence
      FROM batch_process_windows w JOIN production_batches b ON b.id=w.batch_id
      WHERE w.process_code=? AND b.process_code=? AND w.window_end>=w.window_start
      ORDER BY w.window_end ASC,w.id ASC`).all(processCode, processCode) as ProcessWindowRow[];
    const lotsForBatch = db.prepare(`SELECT DISTINCT l.id FROM batch_material_links x
      JOIN material_lots l ON l.id=x.material_lot_id WHERE x.batch_id=? ORDER BY l.id`);
    const productFilter = raw.product_batch_ids?.length ? unique(raw.product_batch_ids) : null;
    const productRows = db.prepare(`SELECT id,start_time,end_time FROM production_batches
      WHERE process_code=? AND batch_type IN ('product','PRODUCT','output','OUTPUT') AND start_time IS NOT NULL
      ORDER BY start_time ASC,id ASC`).all(processCode) as Array<{ id: string; start_time: string; end_time: string | null }>;
    const productCandidates = productFilter ? productRows.filter(row => productFilter.includes(row.id)) : productRows;
    const suggestions: BatchAlignmentSuggestion[] = []; const exceptions: BatchAlignmentException[] = [];

    for (const lab of raw.lab_results) {
      if (!lab || typeof lab.id !== 'string' || !lab.id.trim() || typeof lab.sampled_at !== 'string') throw new Error('化验结果必须有 id 和 sampled_at');
      const sampled = validIso(lab.sampled_at, '采样时间');
      if (lab.tested_at != null && validIso(lab.tested_at, '检测时间') < sampled) {
        exceptions.push({ code: 'INVALID_LAB_TIMING', lab_result_id: lab.id, message: '检测时间早于采样时间，拒绝自动对齐', candidate_batch_ids: [] });
        continue;
      }
      // 历史对齐必须按事件发生时刻选取当时生效的日历版本；不能用“当前”日历
      // 回读旧批次，否则生产日边界或班次制度修订后会静默改写历史语义。
      const sampleCalendar = plantCalendarService.resolve(processCode, lab.sampled_at);
      const sampleCoordinate = plantCalendarService.coordinate(sampleCalendar, lab.sampled_at);
      const candidates: Candidate[] = windows.flatMap(row => {
        const end = validIso(row.window_end, '过程窗结束时间'); const lag = (sampled - end) / HOUR;
        if (lag < 0 || lag > maxLag) return [];
        const endCalendar = plantCalendarService.resolve(processCode, row.window_end);
        const endCoordinate = plantCalendarService.coordinate(endCalendar, row.window_end);
        if (endCoordinate.in_maintenance === true || sampleCoordinate.in_maintenance === true) return [];
        const lots = (lotsForBatch.all(row.batch_id) as Array<{ id: string }>).map(x => x.id);
        // 时滞命中为主证据；已有过程窗置信度和原料链接只是加权证据，不能覆盖时间歧义。
        const time = clamp(1 - Math.abs(lag - expectedLag) / Math.max(expectedLag || 1, 1));
        const material = lots.length ? 1 : 0;
        const calendarScore = endCoordinate.production_day === sampleCoordinate.production_day ? 1 : 0.7;
        const process = row.confidence == null ? 0.7 : clamp(row.confidence);
        return [{ row, time, material, calendar: calendarScore, score: 0.55 * time + 0.2 * material + 0.15 * calendarScore + 0.1 * process, materialLotIds: lots, endCoordinate, sampleCoordinate }];
      }).sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id));
      if (!candidates.length) {
        const maintenance = windows.some(row => {
          const end = validIso(row.window_end, '过程窗结束时间'); const lag = (sampled - end) / HOUR;
          return lag >= 0 && lag <= maxLag && (plantCalendarService.coordinate(plantCalendarService.resolve(processCode, row.window_end), row.window_end).in_maintenance === true || sampleCoordinate.in_maintenance === true);
        });
        exceptions.push({ code: maintenance ? 'MAINTENANCE_OVERLAP' : 'NO_PROCESS_WINDOW', lab_result_id: lab.id, message: maintenance ? '采样或候选过程窗位于检修期，拒绝自动对齐' : '在允许化验时滞内没有过程时间窗，要求人工确认', candidate_batch_ids: [] });
        continue;
      }
      // 原料链接是否已录入不能替代“这个化验属于哪个时间窗”的证据。故歧义仅按
      // 时间坐标判定，而不让某候选恰好多一条物料链接把并列时间窗强行裁决掉。
      const bestTime = Math.max(...candidates.map(x => x.time));
      const timeTied = candidates.filter(x => bestTime - x.time <= margin);
      if (timeTied.length > 1) {
        exceptions.push({ code: 'AMBIGUOUS_TIME_MATCH', lab_result_id: lab.id, message: '多个过程时间窗的时间置信度接近，拒绝强行匹配', candidate_batch_ids: timeTied.map(x => x.row.batch_id) });
        continue;
      }
      const selected = candidates[0];
      const end = validIso(selected.row.window_end, '过程窗结束时间');
      const eligibleProducts = productCandidates.filter(p => {
        const start = validIso(p.start_time, '产品批开始时间');
        return start >= end && start <= sampled + maxLag * HOUR;
      });
      if (eligibleProducts.length > 1) {
        exceptions.push({ code: 'PRODUCT_BATCH_AMBIGUOUS', lab_result_id: lab.id, message: '多个产品批次可接收该过程窗，要求人工确认', candidate_batch_ids: eligibleProducts.map(x => x.id) });
        continue;
      }
      const product = eligibleProducts[0] ?? null;
      const productScore = product ? 1 : 0.5; // 无产品记录是“不完整建议”，不是伪造输出批。
      const confidence = Math.round(clamp(selected.score * 0.85 + productScore * 0.15) * 10000) / 10000;
      suggestions.push({ lab_result_id: lab.id, production_batch_id: selected.row.batch_id, process_window_id: selected.row.id, product_batch_id: product?.id ?? null, material_lot_ids: selected.materialLotIds, confidence, confidence_breakdown: { time: selected.time, material: selected.material, product: productScore, calendar: selected.calendar }, alignment_method: 'production_day_and_lag_window', coordinates: { process_window_end: selected.endCoordinate, sampled_at: selected.sampleCoordinate } });
    }
    return { suggestions, exceptions, evaluated_at: new Date().toISOString() };
  }
}

export const batchAlignmentService = new BatchAlignmentService();
