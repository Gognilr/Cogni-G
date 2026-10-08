/** V6.8 B4：文件来源任务建成后，用已确认生产周期窗作确定性批次对齐。 */
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { findContainingProductionBatch, linkSteadyWindowToProductionBatch } from './steady-window-batch-link-service';

const ALIGNMENT_METHOD = 'PROCESS_AND_UNIQUE_CONFIRMED_FULL_CONTAINMENT_V1';

/**
 * V6.8 S3-3（R22 / R28）：批次对齐有歧义（多个候选 / 原料批号冲突 / 既有链接冲突 / 候选变化）时，
 * 不再进数据工程待办（旧的 PENDING_REVIEW），也**不自动选最近一个**：结果记为 AMBIGUOUS、写审计
 * TASK_BATCH_ALIGNMENT_AMBIGUOUS，该任务的样本不进训练（见 isTaskExcludedFromTrainingByBatchAmbiguity）。
 * 'PENDING_REVIEW' 保留在类型里只因为库里已有的旧行（只读保留，不迁移、不删除）。
 */
export type FileTaskBatchAlignmentStatus = 'LINKED' | 'PENDING_REVIEW' | 'NO_MATCH' | 'ALREADY_LINKED' | 'AMBIGUOUS';

/**
 * 歧义类原因码——与「无候选」（NO_CONFIRMED_CONTAINING_BATCH）区分开：前者说明有事实但无法唯一确定，
 * 样本归属不明因此不入训练；后者只是还没有可对的批次，样本仍可作无批次样本（时间滚动留出）使用。
 */
export const BATCH_ALIGNMENT_AMBIGUITY_REASON_CODES: readonly string[] = Object.freeze([
  'EXISTING_STEADY_LINK_CONFLICT',
  'MATERIAL_BATCH_NOT_LINKED_TO_TIME_CANDIDATES',
  'MULTIPLE_CONFIRMED_MATERIAL_MATCHES',
  'MULTIPLE_CONFIRMED_CONTAINING_BATCHES',
  'CANDIDATE_CHANGED_DURING_ALIGNMENT',
  'STEADY_WINDOW_LINK_NOT_UNIQUE',
]);

/**
 * 该任务是否因批次对齐歧义而不得进入训练：存在歧义类对齐记录（新：NO_MATCH + 歧义原因码；旧：PENDING_REVIEW 行）。
 * 一旦同一 (任务, 稳态窗) 后来对齐成功（LINKED），该行被覆盖为 LINKED，排除自然解除。
 */
export function isTaskExcludedFromTrainingByBatchAmbiguity(db: Database.Database, taskId: number): boolean {
  const marks = BATCH_ALIGNMENT_AMBIGUITY_REASON_CODES.map(() => '?').join(',');
  const row = db.prepare(`SELECT 1 FROM task_batch_alignment_reviews
    WHERE task_id=? AND (status='PENDING_REVIEW' OR (status='NO_MATCH' AND reason_code IN (${marks}))) LIMIT 1`)
    .get(taskId, ...BATCH_ALIGNMENT_AMBIGUITY_REASON_CODES);
  return !!row;
}

export interface FileTaskBatchAlignmentResult {
  task_id: number;
  window_id: number;
  status: FileTaskBatchAlignmentStatus;
  production_batch_id: string | null;
  candidate_batch_ids: string[];
  reason_code: string | null;
}

export interface PendingTaskBatchAlignment {
  review_id: string;
  task_id: number;
  task_code: string;
  task_name: string;
  process_code: string;
  window_start: string;
  window_end: string;
  candidate_batch_ids: string[];
  reason_code: string | null;
  updated_at: string;
}

interface TaskWindowRow {
  task_id: number;
  task_code: string;
  task_name: string;
  evidence_status: string | null;
  production_batch_id: string | null;
  process_code: string | null;
  data_quality_grade: string | null;
  window_id: number;
  window_start: string;
  window_end: string;
  window_process_code: string | null;
  window_status: string;
  linked_window_id: string;
  linked_batch_id: string;
}

function stableId(taskId: number, windowId: number): string {
  return crypto.createHash('sha256').update(`v68-b4:${taskId}:${windowId}`).digest('hex');
}

function parseCandidateIds(json: string | null | undefined): string[] {
  try {
    const value = JSON.parse(json || '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

function normalizedMaterialCode(value: unknown): string {
  return String(value ?? '').trim().toLocaleUpperCase('en-US');
}

function persistReview(
  db: Database.Database,
  result: FileTaskBatchAlignmentResult,
  processCode: string,
  confidenceBasis: string,
  operator: string,
): void {
  const now = new Date().toISOString();
  const ambiguous = result.status === 'AMBIGUOUS';
  // 库里 status 列的取值域（v103 CHECK）没有 AMBIGUOUS：歧义记为 NO_MATCH + 歧义原因码（不进待办，仍可被排除训练的判定读到）。
  const storedStatus = ambiguous ? 'NO_MATCH' : result.status;
  const candidatesJson = JSON.stringify([...result.candidate_batch_ids].sort());
  const existing = db.prepare(`SELECT review_id,status,production_batch_id,candidate_batch_ids_json,
      alignment_method,confidence_basis,reason_code
    FROM task_batch_alignment_reviews WHERE task_id=? AND window_id=?`)
    .get(result.task_id, result.window_id) as {
      review_id: string; status: string; production_batch_id: string | null; candidate_batch_ids_json: string;
      alignment_method: string; confidence_basis: string; reason_code: string | null;
    } | undefined;
  const unchanged = existing
    && existing.status === storedStatus
    && existing.production_batch_id === result.production_batch_id
    && existing.candidate_batch_ids_json === candidatesJson
    && existing.alignment_method === ALIGNMENT_METHOD
    && existing.confidence_basis === confidenceBasis
    && existing.reason_code === result.reason_code;
  if (unchanged) return;
  // 旧的 PENDING_REVIEW 行保留只读：歧义结果不得把它改写成别的状态（只有后来对齐成功才允许覆盖为 LINKED）。
  const keepLegacyPendingRow = ambiguous && existing?.status === 'PENDING_REVIEW';

  const reviewId = existing?.review_id || stableId(result.task_id, result.window_id);
  if (!keepLegacyPendingRow) db.prepare(`INSERT INTO task_batch_alignment_reviews
      (review_id,task_id,window_id,process_code,status,production_batch_id,candidate_batch_ids_json,
       alignment_method,confidence_basis,reason_code,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(task_id,window_id) DO UPDATE SET
      process_code=excluded.process_code,status=excluded.status,
      production_batch_id=excluded.production_batch_id,
      candidate_batch_ids_json=excluded.candidate_batch_ids_json,
      alignment_method=excluded.alignment_method,confidence_basis=excluded.confidence_basis,
      reason_code=excluded.reason_code,updated_at=excluded.updated_at`)
    .run(reviewId, result.task_id, result.window_id, processCode, storedStatus,
      result.production_batch_id, candidatesJson, ALIGNMENT_METHOD, confidenceBasis,
      result.reason_code, now, now);

  auditRepository.writeAuditLog({
    action_code: ambiguous ? 'TASK_BATCH_ALIGNMENT_AMBIGUOUS' : 'FILE_TASK_BATCH_ALIGNMENT_RECORDED',
    action_target_type: 'analysis_task',
    action_target_id: result.task_id,
    operator_name: operator,
    detail_json: JSON.stringify({
      review_id: reviewId,
      window_id: result.window_id,
      process_code: processCode,
      status: result.status,
      production_batch_id: result.production_batch_id,
      candidate_batch_ids: [...result.candidate_batch_ids].sort(),
      confidence_basis: confidenceBasis,
      alignment_method: ALIGNMENT_METHOD,
      reason_code: result.reason_code,
    }),
  }, db);
}

function readTaskWindow(db: Database.Database, taskId: number, windowId: number): TaskWindowRow | undefined {
  return db.prepare(`SELECT t.id AS task_id,t.task_code,t.task_name,t.evidence_status,t.production_batch_id,
      t.process_code,t.data_quality_grade,s.window_id,s.win_start AS window_start,s.win_end AS window_end,
      s.process_code AS window_process_code,s.status AS window_status,
      ('steady-link:' || s.window_id) AS linked_window_id,
      existing.batch_id AS linked_batch_id
    FROM analysis_tasks t
    JOIN steady_state_windows s ON s.window_id=? AND s.task_id=t.id
    LEFT JOIN batch_process_windows existing ON existing.id=('steady-link:' || s.window_id)
    WHERE t.id=? AND t.task_type <> 'scale_up_deduction'`).get(windowId, taskId) as TaskWindowRow | undefined;
}

function alignFileTaskWithDatabase(
  db: Database.Database,
  taskId: number,
  windowId: number,
  operator: string,
): FileTaskBatchAlignmentResult {
  const row = readTaskWindow(db, taskId, windowId);
  if (!row || row.window_status !== 'confirmed') throw new Error('批次对齐只接受已确认且归属该任务的稳态窗');
  const processCode = String(row.process_code || '').trim();
  if (!processCode || processCode !== String(row.window_process_code || '').trim()) {
    throw new Error('任务工艺与稳态窗工艺不一致，不能自动关联');
  }

  if (row.production_batch_id) {
    const already = row.evidence_status === 'batch_confirmed';
    if (!already) throw new Error('任务已有生产批次，但证据依据尚未确认；拒绝覆盖');
    return {
      task_id: taskId, window_id: windowId, status: 'ALREADY_LINKED',
      production_batch_id: row.production_batch_id, candidate_batch_ids: [], reason_code: null,
    };
  }
  if (row.evidence_status !== 'file_source') {
    // B1 明确规定 DEVELOPMENT 任务不新增 evidence_status 来源标记；
    // 这类任务继续使用原有路径，不伪造 file_source / batch_confirmed 证据等级。
    if (row.evidence_status == null) {
      return {
        task_id: taskId, window_id: windowId, status: 'NO_MATCH',
        production_batch_id: null, candidate_batch_ids: [], reason_code: 'NON_PRODUCTION_TASK_UNMARKED',
      };
    }
    throw new Error('仅允许对文件来源任务执行事后批次关联');
  }

  const containment = findContainingProductionBatch(db, {
    win_start: row.window_start,
    win_end: row.window_end,
    process_code: processCode,
  }, { confirmedOnly: true });
  const timeCandidates = containment.ambiguous
    ? containment.candidateBatchIds
    : (containment.batchId ? [containment.batchId] : []);

  if (row.linked_batch_id && !timeCandidates.includes(row.linked_batch_id)) {
    const candidates = [...new Set([row.linked_batch_id, ...timeCandidates])].sort();
    const result: FileTaskBatchAlignmentResult = {
      task_id: taskId, window_id: windowId, status: 'AMBIGUOUS',
      production_batch_id: null, candidate_batch_ids: candidates, reason_code: 'EXISTING_STEADY_LINK_CONFLICT',
    };
    persistReview(db, result, processCode, 'EXISTING_LINK_CONFLICT', operator);
    return result;
  }

  if (timeCandidates.length === 0) {
    const result: FileTaskBatchAlignmentResult = {
      task_id: taskId, window_id: windowId, status: 'NO_MATCH',
      production_batch_id: null, candidate_batch_ids: [], reason_code: 'NO_CONFIRMED_CONTAINING_BATCH',
    };
    persistReview(db, result, processCode, 'NO_CONFIRMED_FULL_CONTAINMENT', operator);
    return result;
  }

  const materialCodes = (db.prepare(`SELECT DISTINCT TRIM(material_batch_code) AS code FROM task_raw_materials
    WHERE task_id=? AND material_batch_code IS NOT NULL AND TRIM(material_batch_code)<>''`)
    .all(taskId) as Array<{ code: string }>).map(item => item.code);
  let eligibleCandidates = timeCandidates;
  let materialMatchApplied = false;
  if (materialCodes.length > 0) {
    const expectedCodes = materialCodes.map(normalizedMaterialCode);
    const materialLots = db.prepare(`SELECT l.id,l.supplier_lot_no FROM batch_material_links x
      JOIN material_lots l ON l.id=x.material_lot_id WHERE x.batch_id=?`);
    eligibleCandidates = timeCandidates.filter(candidateBatchId => {
      const rows = materialLots.all(candidateBatchId) as Array<{ id: string; supplier_lot_no: string | null }>;
      const known = new Set(rows.flatMap(item => [normalizedMaterialCode(item.id), normalizedMaterialCode(item.supplier_lot_no)]).filter(Boolean));
      return expectedCodes.every(code => known.has(code));
    });
    materialMatchApplied = eligibleCandidates.length > 0;
    if (eligibleCandidates.length === 0) {
      const result: FileTaskBatchAlignmentResult = {
        task_id: taskId, window_id: windowId, status: 'AMBIGUOUS',
        production_batch_id: null, candidate_batch_ids: timeCandidates,
        reason_code: 'MATERIAL_BATCH_NOT_LINKED_TO_TIME_CANDIDATES',
      };
      persistReview(db, result, processCode, 'TIME_MATCH_WITH_MATERIAL_CONFLICT', operator);
      return result;
    }
  }

  if (row.linked_batch_id && !eligibleCandidates.includes(row.linked_batch_id)) {
    const candidates = [...new Set([row.linked_batch_id, ...eligibleCandidates])].sort();
    const result: FileTaskBatchAlignmentResult = {
      task_id: taskId, window_id: windowId, status: 'AMBIGUOUS',
      production_batch_id: null, candidate_batch_ids: candidates, reason_code: 'EXISTING_STEADY_LINK_CONFLICT',
    };
    persistReview(db, result, processCode, 'EXISTING_LINK_CONFLICT', operator);
    return result;
  }

  if (eligibleCandidates.length > 1) {
    const result: FileTaskBatchAlignmentResult = {
      task_id: taskId, window_id: windowId, status: 'AMBIGUOUS',
      production_batch_id: null, candidate_batch_ids: eligibleCandidates,
      reason_code: materialMatchApplied ? 'MULTIPLE_CONFIRMED_MATERIAL_MATCHES' : 'MULTIPLE_CONFIRMED_CONTAINING_BATCHES',
    };
    persistReview(db, result, processCode,
      materialMatchApplied ? 'MULTIPLE_CONFIRMED_FULL_CONTAINMENTS_AND_MATERIAL_MATCHES' : 'MULTIPLE_CONFIRMED_FULL_CONTAINMENTS', operator);
    return result;
  }
  const selectedBatchId = eligibleCandidates[0];

  const batch = db.prepare(`SELECT id,process_code,status,data_quality_grade FROM production_batches WHERE id=?`)
    .get(selectedBatchId) as { id: string; process_code: string; status: string; data_quality_grade: string | null } | undefined;
  if (!batch || batch.status !== 'confirmed' || batch.process_code !== processCode) {
    const result: FileTaskBatchAlignmentResult = {
      task_id: taskId, window_id: windowId, status: 'AMBIGUOUS', production_batch_id: null,
      candidate_batch_ids: [selectedBatchId], reason_code: 'CANDIDATE_CHANGED_DURING_ALIGNMENT',
    };
    persistReview(db, result, processCode, 'CANDIDATE_REVALIDATION_FAILED', operator);
    return result;
  }

  const link = linkSteadyWindowToProductionBatch(db, windowId, {
    confirmedOnly: true,
    preferredBatchId: batch.id,
  });
  if ((link.status !== 'LINKED' && link.status !== 'ALREADY_LINKED') || link.productionBatchId !== batch.id) {
    const result: FileTaskBatchAlignmentResult = {
      task_id: taskId, window_id: windowId, status: 'AMBIGUOUS', production_batch_id: null,
      candidate_batch_ids: link.candidateBatchIds.length ? link.candidateBatchIds : [batch.id],
      reason_code: 'STEADY_WINDOW_LINK_NOT_UNIQUE',
    };
    persistReview(db, result, processCode, 'STEADY_WINDOW_LINK_NOT_UNIQUE', operator);
    return result;
  }

  const changed = db.prepare(`UPDATE analysis_tasks
      SET production_batch_id=?,evidence_status='batch_confirmed',data_quality_grade=?,
          target_summary=REPLACE(target_summary,'尚未关联确认生产批次','已按唯一确认生产周期窗关联批次'),
          updated_at=?
    WHERE id=? AND production_batch_id IS NULL AND evidence_status='file_source' AND process_code=?`)
    .run(batch.id, batch.data_quality_grade, new Date().toISOString(), taskId, processCode);
  if (Number(changed.changes) !== 1) throw new Error('任务状态发生并发变化，批次关联已回滚');

  const result: FileTaskBatchAlignmentResult = {
    task_id: taskId, window_id: windowId, status: 'LINKED',
    production_batch_id: batch.id, candidate_batch_ids: [], reason_code: null,
  };
  persistReview(db, result, processCode,
    materialMatchApplied ? 'UNIQUE_CONFIRMED_FULL_CONTAINMENT_AND_MATERIAL_MATCH' : 'UNIQUE_CONFIRMED_FULL_CONTAINMENT', operator);
  return result;
}

class TaskBatchAlignmentService {
  alignFileTask(taskId: number, windowId: number, operator = '系统批次对齐', database: Database.Database = getDatabase()): FileTaskBatchAlignmentResult {
    if (!Number.isSafeInteger(taskId) || taskId <= 0 || !Number.isSafeInteger(windowId) || windowId <= 0) {
      throw new Error('任务或稳态窗 ID 无效');
    }
    return database.transaction(() => alignFileTaskWithDatabase(database, taskId, windowId, operator))();
  }

  /** 新批次确认后，重新评估完整落在该批次生产周期内的文件来源任务。 */
  alignTasksForConfirmedBatch(batchId: string, operator = '系统批次对齐', database: Database.Database = getDatabase()): FileTaskBatchAlignmentResult[] {
    const batch = database.prepare('SELECT status FROM production_batches WHERE id=?').get(batchId) as { status: string } | undefined;
    if (!batch || batch.status !== 'confirmed') return [];
    const cycles = database.prepare(`SELECT process_code,window_start,window_end FROM batch_process_windows
      WHERE batch_id=? AND window_type='production_cycle'`).all(batchId) as Array<{
        process_code: string; window_start: string; window_end: string;
      }>;
    const windows = new Map<number, number>();
    for (const cycle of cycles) {
      const rows = database.prepare(`SELECT s.window_id,s.task_id
        FROM steady_state_windows s JOIN analysis_tasks t ON t.id=s.task_id
        WHERE s.status='confirmed' AND s.process_code=? AND t.process_code=s.process_code
          AND t.evidence_status='file_source' AND t.production_batch_id IS NULL
          AND t.task_type <> 'scale_up_deduction'
          AND s.win_start>=? AND s.win_end<=? AND s.task_id IS NOT NULL`)
        .all(cycle.process_code, cycle.window_start, cycle.window_end) as Array<{ window_id: number; task_id: number }>;
      for (const row of rows) windows.set(Number(row.window_id), Number(row.task_id));
    }
    return database.transaction(() => [...windows.entries()].map(([windowId, taskId]) =>
      alignFileTaskWithDatabase(database, taskId, windowId, operator)))();
  }

  listPending(processCode?: string, limit = 200, database: Database.Database = getDatabase()): PendingTaskBatchAlignment[] {
    const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 200;
    const rows = processCode
      ? database.prepare(`SELECT r.review_id,r.task_id,t.task_code,t.task_name,r.process_code,
          s.win_start AS window_start,s.win_end AS window_end,r.candidate_batch_ids_json,r.reason_code,r.updated_at
        FROM task_batch_alignment_reviews r JOIN analysis_tasks t ON t.id=r.task_id
        JOIN steady_state_windows s ON s.window_id=r.window_id
        WHERE r.status='PENDING_REVIEW' AND r.process_code=? AND t.evidence_status='file_source'
        ORDER BY r.updated_at DESC,r.review_id LIMIT ?`).all(processCode, cap)
      : database.prepare(`SELECT r.review_id,r.task_id,t.task_code,t.task_name,r.process_code,
          s.win_start AS window_start,s.win_end AS window_end,r.candidate_batch_ids_json,r.reason_code,r.updated_at
        FROM task_batch_alignment_reviews r JOIN analysis_tasks t ON t.id=r.task_id
        JOIN steady_state_windows s ON s.window_id=r.window_id
        WHERE r.status='PENDING_REVIEW' AND t.evidence_status='file_source'
        ORDER BY r.updated_at DESC,r.review_id LIMIT ?`).all(cap);
    return (rows as Array<Omit<PendingTaskBatchAlignment, 'candidate_batch_ids'> & { candidate_batch_ids_json: string }>).map(row => ({
      review_id: row.review_id,
      task_id: Number(row.task_id),
      task_code: row.task_code,
      task_name: row.task_name,
      process_code: row.process_code,
      window_start: row.window_start,
      window_end: row.window_end,
      candidate_batch_ids: parseCandidateIds(row.candidate_batch_ids_json),
      reason_code: row.reason_code,
      updated_at: row.updated_at,
    }));
  }
}

export const taskBatchAlignmentService = new TaskBatchAlignmentService();
