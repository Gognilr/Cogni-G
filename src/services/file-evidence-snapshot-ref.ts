/**
 * Z1 ㊹：图谱叠加 / 时间轴回放 / 子图建任务对「文件来源证据快照」的统一入口。
 *
 * 背景：这三项此前只认按生产批次冻结的权威快照（production_evidence_snapshots）。V6.8 主路径
 * （历史库回填建任务、批次事后关联 R2）建出的任务没有已确认生产批次，也就永远没有权威快照——
 * 这组图谱分析功能在主路径上对客户不可达。文件来源快照（task_file_evidence_snapshots）早已由
 * 文件导入建任务、以及 ㊹ 起的历史库回填同事务冻结，但恒为 BLOCKED（未关联确认生产批次）。
 *
 * 这里**不**放宽权威判定：文件来源快照以 `file:` 前缀的独立引用出现，读取时明确标注
 * evidence_kind=FILE_SOURCE，批次相关的附加比对（黄金批次 / 物料平衡校正）一律「不适用」。
 * 权威快照的全部拒绝路径保持原样。
 */
import type Database from 'better-sqlite3';

export const FILE_EVIDENCE_REF_PREFIX = 'file:';
export const FILE_EVIDENCE_KIND = 'FILE_SOURCE' as const;
export const FILE_EVIDENCE_LABEL = '文件来源证据 · 未关联确认生产批次';

export function isFileEvidenceRef(snapshotRef: unknown): boolean {
  return typeof snapshotRef === 'string' && snapshotRef.trim().startsWith(FILE_EVIDENCE_REF_PREFIX);
}

export function fileEvidenceRef(fileSnapshotId: string): string {
  return FILE_EVIDENCE_REF_PREFIX + fileSnapshotId;
}

export interface FileEvidenceAuthority {
  snapshot_ref: string;
  file_snapshot_id: string;
  task_id: number;
  task_code: string | null;
  process_code: string;
  evidence_status: 'BLOCKED';
  evidence_window_start: string | null;
  evidence_window_end: string | null;
  source_kind: string;
  source_file_name: string;
  published_at: string;
  fact_count: number;
}

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { errorCode: code, code });
}

/** 加载并校验文件来源证据；任何不一致 fail-closed。 */
export function loadFileEvidenceAuthority(db: Database.Database, snapshotRef: string): FileEvidenceAuthority {
  const ref = typeof snapshotRef === 'string' ? snapshotRef.trim() : '';
  if (!isFileEvidenceRef(ref)) fail('FILE_EVIDENCE_REF_INVALID', '不是文件来源证据引用');
  const id = ref.slice(FILE_EVIDENCE_REF_PREFIX.length);
  if (!id) fail('FILE_EVIDENCE_REF_INVALID', '文件来源证据引用为空');
  const row = db.prepare(`SELECT s.id, s.task_id, s.process_code, s.evidence_status, s.evidence_window_start,
      s.evidence_window_end, s.source_kind, s.source_file_name, s.published_at, s.fact_count,
      t.process_code AS task_process_code, t.production_batch_id AS task_batch_id, t.task_code
    FROM task_file_evidence_snapshots s JOIN analysis_tasks t ON t.id=s.task_id
    WHERE s.id=?`).get(id) as Record<string, unknown> | undefined;
  if (!row) fail('FILE_EVIDENCE_NOT_FOUND', '文件来源证据快照不存在或所属任务已删除');
  if (row.evidence_status !== 'BLOCKED') fail('FILE_EVIDENCE_STATUS_INVALID', '文件来源证据状态异常');
  if (!row.task_process_code || row.task_process_code !== row.process_code) {
    fail('FILE_EVIDENCE_PROCESS_MISMATCH', '文件来源证据与任务的工艺不一致');
  }
  // 任务一旦关联确认生产批次，就应使用批次的权威证据，文件证据不得再被当作该任务的叠加依据
  if (row.task_batch_id) {
    fail('FILE_EVIDENCE_SUPERSEDED_BY_BATCH', '该任务已关联确认生产批次，请改用批次的权威证据快照');
  }
  return {
    snapshot_ref: ref,
    file_snapshot_id: id,
    task_id: Number(row.task_id),
    task_code: typeof row.task_code === 'string' ? row.task_code : null,
    process_code: String(row.process_code),
    evidence_status: 'BLOCKED',
    evidence_window_start: typeof row.evidence_window_start === 'string' ? row.evidence_window_start : null,
    evidence_window_end: typeof row.evidence_window_end === 'string' ? row.evidence_window_end : null,
    source_kind: String(row.source_kind),
    source_file_name: String(row.source_file_name),
    published_at: String(row.published_at),
    fact_count: Number(row.fact_count),
  };
}

/** 候选：每个未关联批次的任务取最新一份文件来源快照。权限过滤由调用方（IPC）逐任务做。 */
export function listFileEvidenceCandidates(
  db: Database.Database,
  processCode: string | null,
  limit = 100,
): Array<Record<string, unknown>> {
  const bounded = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
  const rows = db.prepare(`SELECT s.id, s.task_id, t.task_code, t.task_name, s.process_code,
      s.evidence_window_start, s.evidence_window_end, s.source_file_name, s.published_at, s.fact_count
    FROM task_file_evidence_snapshots s JOIN analysis_tasks t ON t.id=s.task_id
    WHERE s.evidence_status='BLOCKED' AND t.production_batch_id IS NULL AND t.process_code=s.process_code
      AND (? IS NULL OR s.process_code=?)
      AND COALESCE(t.is_archived,0)=0
      AND s.published_at = (SELECT MAX(s2.published_at) FROM task_file_evidence_snapshots s2 WHERE s2.task_id=s.task_id)
    ORDER BY s.published_at DESC, s.id
    LIMIT ?`).all(processCode, processCode, bounded) as Array<Record<string, unknown>>;
  return rows.map(row => ({
    snapshot_id: fileEvidenceRef(String(row.id)),
    evidence_kind: FILE_EVIDENCE_KIND,
    evidence_label: FILE_EVIDENCE_LABEL,
    task_id: Number(row.task_id),
    task_code: row.task_code ?? null,
    task_name: row.task_name ?? null,
    process_code: row.process_code,
    batch_id: null,
    batch_no: null,
    evidence_status: 'BLOCKED',
    evidence_window_start: row.evidence_window_start ?? null,
    evidence_window_end: row.evidence_window_end ?? null,
    source_file_name: row.source_file_name,
    fact_count: Number(row.fact_count),
    snapshot_created_at: row.published_at,
  }));
}
