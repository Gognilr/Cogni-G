/**
 * V6.8 S3-3（R22 / R28）：训练样本自动配对——稳态窗「唯一且置信」才确认入池，歧义一律不确认、不入池、不进待办。
 *
 * 判据（逐窗，纯 DB 事实，不选「最近一个」）：
 *   · 来源：窗的 data_origin 必须是本厂真实来源（ml-engine-contract 白名单）；
 *   · 置信：窗里有字段，且没有任何字段的 R 统计判稳结论为否（r_steady===false）；
 *   · 唯一（时间）：与同工艺其它未被拒绝的窗不重叠——两窗重叠说明稳态划分有歧义，两个都不确认；
 *   · 唯一（归属）：默认只认一个包含它的生产批次；引擎可显式使用负责人批准的独立导入回执分组。
 *     两个生产批次仍是歧义，不退回文件分组；回执分组不写生产批次，也不提供跨批次资格证据。
 * 不满足的窗不改状态、不写待办，原因只进 ml_engine_runs.reason（由编排器汇总）。
 * 旧调用仍走 historian.confirmWindows('ml_pool')；引擎只确认稳态事实，随后按化验时滞装配并走原训练准入门。
 */
import { getDatabase } from '../main/database';
import { isCorrectedWindow } from './rebind-downstream';
import { historianImportService, MIN_WINDOW_POINTS, parseWindowStats, type SteadyWindow } from './historian-import-service';
import { findContainingProductionBatch, linkSteadyWindowToProductionBatch } from './steady-window-batch-link-service';
import { isEngineAdmittedOrigin } from './ml-engine-contract';
import { resolveImportDataGroup } from './import-data-group-service';
import { auditRepository } from '../repositories/audit-repository';
import { SteadyAlignmentService } from './steady-alignment-service';
import { createProcessHistorianReader } from './authorized-historian-reader';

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

export function classifyCandidateWindows(processCode: string, options: { allowImportReceiptGroups?: boolean } = {}): WindowClassification {
  const db = getDatabase();
  const all = (db.prepare("SELECT * FROM steady_state_windows WHERE process_code=? AND status IN ('candidate','confirmed')")
    .all(processCode) as SteadyWindow[]).filter(w => !isCorrectedWindow(db, w.window_id)).map(w => ({ ...w, startMs: Date.parse(w.win_start), endMs: Date.parse(w.win_end) })) as Row[];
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
    if (!containing.batchId && !(options.allowImportReceiptGroups && resolveImportDataGroup(db, w))) {
      out.rejected.push({ window_id: w.window_id, code: 'NO_CONTAINING_BATCH', detail: '没有唯一包含它的生产批次，无法配对' }); continue;
    }
    out.eligible.push(w.window_id);
  }
  return out;
}

/** 确认唯一且置信的窗（系统身份由调用方传入 actor；不需要执行凭据）。 */
export async function confirmEligibleWindows(
  eligible: number[], actor: { name: string; userId: number }, approvalNote: string,
  options: { allowImportReceiptGroups?: boolean } = {},
): Promise<{ confirmed: number; error: string | null }> {
  if (eligible.length === 0) return { confirmed: 0, error: null };
  try {
    if (options.allowImportReceiptGroups) {
      // 引擎先确认判稳事实，后续按化验时滞装配样本；这里绝不以整窗均值训练。
      const db = getDatabase();
      let confirmed = 0;
      db.transaction(() => {
        for (const id of eligible) {
          const win = db.prepare("SELECT * FROM steady_state_windows WHERE window_id=? AND status='candidate'").get(id) as SteadyWindow | undefined;
          if (!win?.process_code) continue;
          const fresh = classifyCandidateWindows(win.process_code, options);
          if (!fresh.eligible.includes(id)) continue;
          const containment = findContainingProductionBatch(db, win);
          const group = containment.batchId ? null : resolveImportDataGroup(db, win);
          if (group) {
            const parsed = parseWindowStats(win.stats_json);
            const stats = { ...parsed.fields, __meta: parsed.meta, __import_data_group: group };
            db.prepare('UPDATE steady_state_windows SET stats_json=? WHERE window_id=?').run(JSON.stringify(stats), id);
          }
          db.prepare("UPDATE steady_state_windows SET status='confirmed' WHERE window_id=? AND status='candidate'").run(id);
          if (containment.batchId) {
            // 生产批次链接仍走唯一包含关系，不把回执分组写到生产表。
            linkSteadyWindowToProductionBatch(db, id);
          }
          auditRepository.writeAuditLog({ action_code: 'ENGINE_STEADY_WINDOW_CONFIRMED', action_target_type: 'steady_window',
            action_target_id: id, operator_name: actor.name, detail_json: JSON.stringify({ import_data_group: group,
              production_batch_id: containment.batchId, training_started: false, approval_note: approvalNote }) });
          confirmed++;
        }
      })();
      return { confirmed, error: null };
    }
    const res = await historianImportService.confirmWindows(eligible, 'ml_pool', {
      operatorName: actor.name, operatorUserId: actor.userId,
      trainingApproval: { approvedBy: actor.name, note: approvalNote },
    });
    return { confirmed: res.confirmed, error: null };
  } catch (error) {
    return { confirmed: 0, error: (error as Error).message };
  }
}

/** 导入触发时检测同工艺的回执，稀疏采样按统一最少点数扩大观察窗。 */
export async function detectPendingEngineWindows(processCode: string): Promise<string[]> {
  const db = getDatabase();
  const notes: string[] = [];
  const receipts = db.prepare(`SELECT b.batch_id FROM historian_import_batches b
    WHERE b.process_code=? AND b.status IN ('imported','processed')
      AND NOT EXISTS (SELECT 1 FROM steady_state_windows w WHERE w.batch_id=b.batch_id AND w.process_code=? AND w.status='confirmed' AND NOT EXISTS (SELECT 1 FROM historian_corrected_windows c WHERE c.window_id=w.window_id))`)
    .all(processCode, processCode) as Array<{ batch_id: number }>;
  const reader = createProcessHistorianReader(db, { processCode, purpose: 'receipt' });
  const processFields = new Set((db.prepare(`SELECT field_code FROM field_dictionary
    WHERE process_code=? AND field_category='process'`).all(processCode) as Array<{ field_code: string }>).map(row => row.field_code));
  const keyFields = new Set((db.prepare(`SELECT field_code FROM field_dictionary
    WHERE (process_code=? OR process_code IS NULL) AND (is_steady_key=1 OR is_steady_required=1)`)
    .all(processCode) as Array<{ field_code: string }>).map(row => row.field_code));
  const profileKeys = new SteadyAlignmentService(db).resolveRequirement(processCode, null, 'DEFAULT').required_fields;
  for (const fieldCode of profileKeys) keyFields.add(fieldCode);
  const configuredHours = historianImportService.getConfiguredSteadyWindowHours();
  for (const receipt of receipts) {
    try {
      const points: Array<{ field_code: string; sampled_at: string }> = [];
      let cursor: string | undefined;
      let hasProcessField = false;
      do {
        const page = reader.readReceiptContribution({ batchId: Number(receipt.batch_id), pageSize: 500, cursor });
        for (const point of page.points) {
          if (point.receiptContributions?.some(row => row.receiptId === Number(receipt.batch_id))) {
            if (processFields.has(point.fieldCode)) hasProcessField = true;
            if (keyFields.has(point.fieldCode)) points.push({ field_code: point.fieldCode, sampled_at: point.sampledAt });
          }
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      // Preserve the former requirement that a candidate receipt contains at least
      // one process-category point; this is now proved from canonical contributions.
      if (!hasProcessField) continue;
      const gaps = new Map<string, number[]>();
      const previous = new Map<string, number>();
      for (const point of points) {
        const time = Date.parse(point.sampled_at), prev = previous.get(point.field_code);
        if (!Number.isFinite(time)) continue;
        if (prev !== undefined && time > prev) {
          const list = gaps.get(point.field_code) ?? []; list.push(time - prev); gaps.set(point.field_code, list);
        }
        previous.set(point.field_code, time);
      }
      let actualHours = configuredHours;
      for (const list of gaps.values()) {
        list.sort((a, b) => a - b);
        // 中位间隔只决定观察时长；缺测/波动/事件仍由完整判稳器拒绝。
        const interval = list[Math.floor(list.length / 2)];
        actualHours = Math.max(actualHours, interval * MIN_WINDOW_POINTS / 3_600_000);
      }
      const result = await historianImportService.detectSteadyWindowsInBackground(receipt.batch_id, { windowHours: actualHours }, processCode);
      auditRepository.writeAuditLog({ action_code: 'ENGINE_STEADY_WINDOW_DETECTED', action_target_type: 'historian_batch',
        action_target_id: receipt.batch_id, operator_name: '数据引擎', detail_json: JSON.stringify({ process_code: processCode,
          configured_window_hours: configuredHours, actual_window_hours: actualHours, min_window_points: MIN_WINDOW_POINTS,
          windows: result.windows.length, diagnostics: result.diagnostics }) });
      if (!result.windows.length) notes.push(`导入回执 #${receipt.batch_id} 尚无通过完整判据的稳态窗`);
    } catch (error) { notes.push(`导入回执 #${receipt.batch_id} 稳态检测未完成：${(error as Error).message}`); }
  }
  return notes;
}
