import Database from 'better-sqlite3';
import { computeAuditEntryHash, getArchiveDatabasePath, getDatabase, latestAuditArchiveAnchor } from '../main/database';
import { getCurrentUser, getIsAuthenticated, getSessionEndSignal } from '../main/ipc-context';
import { canonicalJson, semanticSha256Hex } from '../shared/contracts/canonical-hash';
import type { AuditLog } from '../shared/types/audit';
import { recheckSignedLabReceiptInputs, type ResolvedLabReceipt } from './lab-receipt-verification-service';

type Db = Database.Database;
export interface LabReceiptProofRef {
  taskId: number; observationId: string; modelId: number;
  fieldCode: string; processCode: string; batchId: string;
}
export interface VerifiedLabReceiptProof extends LabReceiptProofRef {
  sourceVersion: string; fingerprint: string; receiptId: number; sourceRow: number;
  observedAt: string; value: number; unit: string;
}

const text = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v && !v.includes('\0');
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const hash = (v: unknown): v is string => text(v) && /^[0-9a-f]{64}$/.test(v);

// 仅用于同事务签发和复核。版本、核验人及职责、独立实绩、时窗和原回执一同绑定。
export function labReceiptFingerprint(fact: ResolvedLabReceipt, sourceVersion: string, verifiedAt: string): string {
  const a = fact.alignment;
  if (!a || a.format !== 2 || a.prediction.id !== fact.observationId || a.time.utc !== fact.observedAt ||
      !positive(a.prediction.modelId) || !positive(a.lineageVersion) || !hash(a.inputHash)) {
    throw new Error('LAB_RECEIPT_SNAPSHOT_MISSING');
  }
  return semanticSha256Hex('lab.dedicated-measurement.v2',{sourceVersion,verifiedAt,fact});
}

type Signed = { sourceVersion:string; fingerprint:string; verifiedAt:string; alignmentJson:string };

function hasIssueAudit(db: Db, fact: ResolvedLabReceipt, signed: Signed): boolean {
  // 只读到本次主库快照已经确认的冷库前缀；不为一次复核初始化或迁移归档库。
  const filter = `action_target_type='analysis_task' AND action_target_id=? AND action_code='LAB_CELL_REVIEW_VERIFIED'
    AND CASE WHEN json_valid(detail_json) THEN json_extract(detail_json,'$.version') END=?`;
  const anchor = latestAuditArchiveAnchor(db);
  const matches = db.prepare('SELECT * FROM audit_logs WHERE '+filter+' LIMIT 2')
    .all(fact.taskId,signed.sourceVersion) as AuditLog[];
  if (anchor) {
    if (!positive(anchor.archive_last_id) || !hash(anchor.archive_last_hash)) return false;
    const cold = new Database(getArchiveDatabasePath(), {readonly:true,fileMustExist:true});
    try {
      const archived = cold.transaction(() => {
        if (!cold.prepare('SELECT 1 FROM archived_audit_logs WHERE id=? AND entry_hash=?')
          .get(anchor.archive_last_id,anchor.archive_last_hash)) return null;
        return cold.prepare('SELECT * FROM archived_audit_logs WHERE '+filter+' AND id<=? LIMIT 2')
          .all(fact.taskId,signed.sourceVersion,anchor.archive_last_id) as AuditLog[];
      })();
      if (!archived) return false;
      matches.push(...archived);
    } finally { cold.close(); }
  }
  if (matches.length !== 1) return false;
  const a = matches[0];
  if (!a.detail_json || !positive(a.id) || !hash(a.prev_hash) || !hash(a.entry_hash) ||
      a.action_target_type !== 'analysis_task' || a.action_target_id !== fact.taskId || a.action_target_uuid !== null ||
      a.created_at !== signed.verifiedAt || a.operator_name !== 'user:'+fact.userId ||
      computeAuditEntryHash(a.prev_hash,a.id,a.action_code,a.action_target_type,a.action_target_id,
        a.action_target_uuid,a.operator_name,a.detail_json,a.created_at) !== a.entry_hash) return false;
  const d = JSON.parse(a.detail_json);
  return d.fingerprint === signed.fingerprint && d.lineage_id === fact.upstreamId &&
    d.observation_id === fact.observationId && d.grant_id === fact.grantId &&
    d.verifier_user_id === fact.userId && d.writer_user_id === fact.userId && d.source_user_id === fact.sourceUserId;
}

function readBound(db: Db, ref: LabReceiptProofRef): VerifiedLabReceiptProof | null {
  const user = getCurrentUser(), signal = getSessionEndSignal();
  if (db !== getDatabase() || !user || !getIsAuthenticated() || signal.aborted ||
      !positive(ref?.taskId) || !positive(ref.modelId) || !text(ref.observationId) ||
      !text(ref.fieldCode) || !text(ref.processCode) || !text(ref.batchId)) return null;
  const signed = db.prepare(`SELECT x.source_version AS sourceVersion,x.alignment_json AS alignmentJson,
      x.fingerprint,c.verified_at AS verifiedAt FROM lab_receipt_snapshots x
    JOIN lab_cell_reviews c ON x.source_version=c.source_version AND c.fingerprint=x.fingerprint
    JOIN lab_cell_review_sources s ON s.source_version=c.source_version AND s.fingerprint=x.fingerprint
      AND s.invalidated=0 AND s.source_kind='LIMS' AND s.cell_table='lab_measured_cells'
      AND s.lineage_id=s.upstream_id AND s.lineage_id=c.lineage_id AND s.observation_id=c.observation_id
      AND s.receipt_id=c.receipt_id AND s.source_row=c.source_row AND s.writer_user_id=c.verifier_user_id
    JOIN lab_measured_cells d ON d.id=s.cell_row_id AND d.upstream_id=s.upstream_id
      AND d.task_id=s.task_id AND d.field_code=s.field_code AND d.batch_id=s.batch_id AND d.process_code=s.process_code
      AND d.observation_id=s.observation_id AND d.receipt_id=s.receipt_id AND d.source_row=s.source_row
      AND d.recorded_by_user_id=c.verifier_user_id AND d.source_user_id=s.source_user_id
      AND d.source_user_id<>c.verifier_user_id AND d.recorded_at=c.verified_at AND d.observed_at=s.observed_at
    JOIN data_lineage_records l ON l.id=s.upstream_id AND l.version=s.lineage_version
      AND l.source_file_sha256=s.receipt_sha256 AND l.entity_id=d.reading_key AND l.unit=d.unit
    JOIN historian_field_keys k ON k.field_code=d.field_code AND k.field_id=s.field_id
    WHERE s.task_id=? AND s.observation_id=? AND s.model_id=? AND s.field_code=? AND s.process_code=? AND s.batch_id=?
      AND c.verifier_user_id=?`).get(ref.taskId,ref.observationId,ref.modelId,ref.fieldCode,ref.processCode,ref.batchId,
      user.id) as Signed | undefined;
  if (!signed || !text(signed.sourceVersion) || !hash(signed.fingerprint) || !text(signed.verifiedAt) ||
      signed.verifiedAt > new Date().toISOString()) return null;

  // 复用签发时的实权和证据来源校验，决不使用“当前看起来符合”代替签发时冻结的内容。
  const f = recheckSignedLabReceiptInputs(db,signed.sourceVersion);
  if (f.taskId !== ref.taskId || f.observationId !== ref.observationId || f.alignment.prediction.modelId !== ref.modelId ||
      f.fieldCode !== ref.fieldCode || f.processCode !== ref.processCode || f.batchId !== ref.batchId ||
      f.observedAt > signed.verifiedAt || signed.alignmentJson !== canonicalJson(f.alignment) ||
      signed.fingerprint !== labReceiptFingerprint(f,signed.sourceVersion,signed.verifiedAt) ||
      !db.prepare(`SELECT 1 FROM lab_measured_cells d JOIN lab_cell_review_sources s ON s.cell_row_id=d.id
        WHERE s.source_version=? AND d.reading_key=? AND d.upstream_id=? AND d.receipt_id=? AND d.source_row=?
          AND d.actual_value=? AND d.unit=? AND d.observed_at=? AND d.source_user_id=? AND s.sampled_second=?`)
        .get(signed.sourceVersion,f.readingKey,f.upstreamId,f.receiptId,f.sourceRow,f.value,f.unit,
          f.observedAt,f.sourceUserId,Math.floor(Date.parse(f.observedAt)/1000)+f.alignment.time.wallOffsetSeconds) ||
      !hasIssueAudit(db,f,signed) || signal.aborted || signal !== getSessionEndSignal() ||
      user !== getCurrentUser() || !getIsAuthenticated() || db !== getDatabase()) return null;
  return {taskId:f.taskId,observationId:f.observationId,modelId:ref.modelId,fieldCode:f.fieldCode,
    processCode:f.processCode,batchId:f.batchId,sourceVersion:signed.sourceVersion,fingerprint:signed.fingerprint,
    receiptId:f.receiptId,sourceRow:f.sourceRow,observedAt:f.observedAt,value:f.value,unit:f.unit};
}

/**
 * 主进程内部、只读、按精确观测复核。旧证、无权限、来源变动、孤证和读错误均不得作为证据。
 * 只证明这份新证当前仍与对应原件相符；不推定从未发生配置变更，不授予资格或模型使用权。
 */
export function readVerifiedLabReceiptProof(db: Db, ref: LabReceiptProofRef): VerifiedLabReceiptProof | null {
  try { return db.inTransaction ? readBound(db,ref) : db.transaction(() => readBound(db,ref))(); }
  catch { return null; }
}
