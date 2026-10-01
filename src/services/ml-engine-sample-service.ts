/**
 * V6.8 S3-3（R22 / R28）：训练样本自动配对——稳态窗「唯一且置信」才确认入池，歧义一律不确认、不入池、不进待办。
 *
 * 判据（逐窗，纯 DB 事实，不选「最近一个」）：
 *   · 来源：窗的 data_origin 必须是本厂真实来源（ml-engine-contract 白名单）；
 *   · 置信：窗里有字段，且没有任何字段的 R 统计判稳结论为否（r_steady===false）；
 *   · 唯一（时间）：与同工艺其它未被拒绝的窗不重叠——两窗重叠说明稳态划分有歧义，两个都不确认；
 *   · 唯一（批次）：恰被一个生产批次的生产周期窗包含——两个候选批次 = 歧义，零个 = 无法归属（配不了对，也不确认）。
 * 不满足的窗不改状态、不写待办，原因只进 ml_engine_runs.reason（由编排器汇总）。
 * 确认本身仍走既有 historian.confirmWindows('ml_pool')，B 级经系统自动准入（备注 R22），C / D 照旧被闸门拒。
 */
import { getDatabase } from '../main/database';
import { historianImportService, parseWindowStats, type SteadyWindow } from './historian-import-service';
import { findContainingProductionBatch } from './steady-window-batch-link-service';
import { isEngineAdmittedOrigin } from './ml-engine-contract';

export type WindowVerdictCode =
  | 'ELIGIBLE' | 'ORIGIN_NOT_ADMITTED' | 'NO_FIELDS' | 'NOT_STEADY'
  | 'WINDOWS_OVERLAP' | 'AMBIGUOUS_BATCH' | 'NO_CONTAINING_BATCH' | 'BAD_TIME_RANGE';

export interface WindowVerdict { window_id: number; code: WindowVerdictCode; detail: string }

export interface WindowClassification {
  eligible: number[];
  /** 歧义（重叠 / 两个候选批次）：不确认、不入池、不生成待办。 */
  ambiguous: WindowVerdict[];
  /** 其它不确认的原因（来源 / 不稳 / 无批次…）。 */
  rejected: WindowVerdict[];
}

interface Row extends SteadyWindow { startMs: number; endMs: number }

export function classifyCandidateWindows(processCode: string): WindowClassification {
  const db = getDatabase();
  const all = (db.prepare("SELECT * FROM steady_state_windows WHERE process_code=? AND status IN ('candidate','confirmed')")
    .all(processCode) as SteadyWindow[]).map(w => ({ ...w, startMs: Date.parse(w.win_start), endMs: Date.parse(w.win_end) })) as Row[];
  const out: WindowClassification = { eligible: [], ambiguous: [], rejected: [] };
  for (const w of all) {
    if (w.status !== 'candidate') continue;
    if (!Number.isFinite(w.startMs) || !Number.isFinite(w.endMs) || w.endMs < w.startMs) {
      out.rejected.push({ window_id: w.window_id, code: 'BAD_TIME_RANGE', detail: '稳态窗时间范围无效' }); continue;
    }
    if (!isEngineAdmittedOrigin(w.data_origin)) {
      out.rejected.push({ window_id: w.window_id, code: 'ORIGIN_NOT_ADMITTED', detail: `数据来源「${w.data_origin ?? '未知'}」不是本厂真实来源` }); continue;
    }
    const { fields } = parseWindowStats(w.stats_json);
    const names = Object.keys(fields);
    if (names.length === 0) { out.rejected.push({ window_id: w.window_id, code: 'NO_FIELDS', detail: '稳态窗没有字段统计' }); continue; }
    const unsteady = names.filter(n => fields[n].r_steady === false);
    if (unsteady.length > 0) {
      out.rejected.push({ window_id: w.window_id, code: 'NOT_STEADY', detail: `字段 ${unsteady.join('、')} 的 R 统计未判稳` }); continue;
    }
    const overlapped = all.filter(o => o.window_id !== w.window_id && Number.isFinite(o.startMs) && Number.isFinite(o.endMs)
      && o.startMs <= w.endMs && w.startMs <= o.endMs);
    if (overlapped.length > 0) {
      out.ambiguous.push({ window_id: w.window_id, code: 'WINDOWS_OVERLAP', detail: `与稳态窗 ${overlapped.map(o => '#' + o.window_id).join('、')} 时间重叠，无法唯一确定` }); continue;
    }
    const containing = findContainingProductionBatch(db, w);
    if (containing.ambiguous) {
      out.ambiguous.push({ window_id: w.window_id, code: 'AMBIGUOUS_BATCH', detail: `同时落在多个生产批次内（${containing.candidateBatchIds.join('、')}），不自动选一个` }); continue;
    }
    if (!containing.batchId) {
      out.rejected.push({ window_id: w.window_id, code: 'NO_CONTAINING_BATCH', detail: '没有唯一包含它的生产批次，无法配对' }); continue;
    }
    out.eligible.push(w.window_id);
  }
  return out;
}

/** 确认唯一且置信的窗（系统身份由调用方传入 actor；不需要执行凭据）。 */
export async function confirmEligibleWindows(
  eligible: number[], actor: { name: string; userId: number }, approvalNote: string,
): Promise<{ confirmed: number; error: string | null }> {
  if (eligible.length === 0) return { confirmed: 0, error: null };
  try {
    const res = await historianImportService.confirmWindows(eligible, 'ml_pool', {
      operatorName: actor.name, operatorUserId: actor.userId,
      trainingApproval: { approvedBy: actor.name, note: approvalNote },
    });
    return { confirmed: res.confirmed, error: null };
  } catch (error) {
    return { confirmed: 0, error: (error as Error).message };
  }
}
