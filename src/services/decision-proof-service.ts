/**
 * V6.2 C6：携证据决策收据。
 *
 * 该服务只消费既有运行清单和生产证据快照，不重新快照、不从 renderer 接受
 * “已通过”自报。收据正文使用 C6 规范化哈希，数据库只允许追加以及受约束的
 * superseded_by 指针更新；人工决策变化通过新收据替代旧收据完成。
 */

import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import {
  canonicalJson,
  contentSha256,
  semanticHashRef,
} from '../shared/contracts/canonical-hash';
import {
  DECISION_RECEIPT_CONTRACT,
  DECISION_RECEIPT_SCHEMA_SHA256,
  DECISION_RECEIPT_SCHEMA_VERSION,
} from '../shared/contracts/decision-proof';
import type {
  DecisionProofStatus,
  DecisionReceiptBody,
  HumanDecisionStatus,
} from '../shared/contracts/decision-proof';

export class DecisionProofError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'DecisionProofError';
    this.code = code;
  }
}

export interface DecisionProofActor {
  userId?: number | null;
  name: string;
}

export interface DecisionProofHumanDecision {
  status: HumanDecisionStatus;
  actor_user_id?: number | null;
  actor_name?: string | null;
  decided_at?: string | null;
  note?: string | null;
}

export interface DecisionProofInput {
  manifest_id: unknown;
  evidence_snapshot_id?: string | null;
  compiler: Record<string, unknown>;
  trimming: Record<string, unknown>;
  constraints: Record<string, unknown>;
  uncertainty: Record<string, unknown>;
  candidates: {
    considered_count: number;
    rejected: unknown[];
  };
  human_decision?: DecisionProofHumanDecision;
  supersedes_receipt_id?: string | null;
  receipt_id?: string | null;
  actor: DecisionProofActor;
}

export interface DecisionProofReceipt {
  receipt_id: string;
  manifest_id: number;
  evidence_snapshot_id: string;
  task_id: number;
  process_code: string;
  proof_status: DecisionProofStatus;
  human_decision_status: HumanDecisionStatus;
  supersedes_receipt_id: string | null;
  superseded_by_receipt_id: string | null;
  receipt_sha256: string;
  /** H1 versioned/domain-separated identity; legacy receipt_sha256 remains immutable. */
  receipt_semantic_hash: string;
  receipt: DecisionReceiptBody;
  created_by_user_id: number | null;
  created_by_name: string;
  created_at: string;
  idempotent?: boolean;
}

export interface DecisionProofVerification {
  ok: boolean;
  active: boolean;
  reasons: string[];
  receipt: DecisionProofReceipt | null;
}

interface ManifestRow {
  id: number;
  task_id: number | null;
  input_snapshot_sha256: string | null;
  model_version: string | null;
  model_pool_sha256: string | null;
  graph_sha256: string | null;
  rule_set_sha256: string | null;
  unit_set_sha256: string | null;
  algorithm_version: string | null;
  manifest_sha256: string | null;
  compiler_artifact_uid: string | null;
  evidence_snapshot_id: string | null;
  evidence_snapshot_artifact_uid: string | null;
}

interface TaskRow {
  id: number;
  process_code: string | null;
}

interface SnapshotRow {
  id: string;
  task_id: number;
  process_code: string | null;
  evidence_window_start: string | null;
  evidence_window_end: string | null;
  evidence_timezone: string | null;
  snapshot_sha256: string | null;
  snapshot_status: string | null;
  artifact_uid: string | null;
  evidence_status: string | null;
}

interface ReceiptRow {
  receipt_id: string;
  manifest_id: number;
  evidence_snapshot_id: string;
  task_id: number;
  process_code: string;
  proof_status: DecisionProofStatus;
  human_decision_status: HumanDecisionStatus;
  supersedes_receipt_id: string | null;
  superseded_by_receipt_id: string | null;
  receipt_json: string;
  receipt_sha256: string;
  created_by_user_id: number | null;
  created_by_name: string;
  created_at: string;
}

const HASH64 = /^[0-9a-f]{64}$/;
const RECEIPT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const PROOF_STATUSES = new Set<DecisionProofStatus>(['QUALIFIED', 'CONDITIONAL', 'EXPERIMENTAL', 'BLOCKED']);
const HUMAN_STATUSES = new Set<HumanDecisionStatus>(['PENDING', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED', 'NOT_APPLICABLE']);

function positiveInt(value: unknown, label: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new DecisionProofError('INVALID_PARAM', `${label} 必须是正整数`);
  return id;
}

function text(value: unknown, label: string, required = true): string {
  const result = typeof value === 'string' ? value.trim() : '';
  if (required && !result) throw new DecisionProofError('INVALID_PARAM', `${label} 不能为空`);
  return result;
}

function hash(value: unknown, label: string): string {
  const result = text(value, label).toLowerCase();
  if (!HASH64.test(result)) throw new DecisionProofError('INVALID_HASH', `${label} 必须是 64 位小写 sha256`);
  return result;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DecisionProofError('INVALID_SECTION', `${label} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function asJsonArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new DecisionProofError('INVALID_SECTION', `${label} 必须是数组`);
  return value;
}

function normalizeProofStatus(raw: unknown): DecisionProofStatus {
  const value = text(raw, 'production evidence status').toUpperCase() as DecisionProofStatus;
  if (!PROOF_STATUSES.has(value)) throw new DecisionProofError('EVIDENCE_STATUS_INVALID', `不支持的证据状态 ${value}`);
  return value;
}

function normalizeHumanDecision(input: DecisionProofHumanDecision | undefined, actor: DecisionProofActor): DecisionReceiptBody['human_decision'] {
  const source = input || { status: 'PENDING' as const };
  const status = text(source.status, 'human_decision.status').toUpperCase() as HumanDecisionStatus;
  if (!HUMAN_STATUSES.has(status)) throw new DecisionProofError('HUMAN_DECISION_INVALID', `不支持的人工决策状态 ${status}`);
  const actorName = text(source.actor_name || actor.name, 'human_decision.actor_name');
  const actorUserId = source.actor_user_id == null ? (actor.userId == null ? null : positiveInt(actor.userId, 'actor.user_id')) : positiveInt(source.actor_user_id, 'human_decision.actor_user_id');
  const decidedAt = source.decided_at == null || source.decided_at === '' ? null : text(source.decided_at, 'human_decision.decided_at');
  if (status !== 'PENDING' && !decidedAt) throw new DecisionProofError('HUMAN_DECISION_TIMESTAMP_REQUIRED', '非 PENDING 决策必须记录 decided_at');
  if (decidedAt && !Number.isFinite(Date.parse(decidedAt))) throw new DecisionProofError('HUMAN_DECISION_TIMESTAMP_INVALID', 'decided_at 不是合法时间');
  if (status === 'PENDING' && decidedAt) throw new DecisionProofError('HUMAN_DECISION_PENDING_TIMESTAMP', 'PENDING 决策不得带 decided_at');
  const note = source.note == null || source.note === '' ? null : text(source.note, 'human_decision.note');
  if (note && note.length > 4000) throw new DecisionProofError('HUMAN_DECISION_NOTE_TOO_LONG', '人工决策备注超过 4000 字符');
  return { status, actor_user_id: actorUserId, actor_name: actorName, decided_at: decidedAt, note };
}

function receiptFromRow(row: ReceiptRow): DecisionProofReceipt {
  let parsed: DecisionReceiptBody;
  try { parsed = JSON.parse(row.receipt_json) as DecisionReceiptBody; } catch { throw new DecisionProofError('RECEIPT_JSON_INVALID', `收据 ${row.receipt_id} JSON 不可解析`); }
  return {
    receipt_id: row.receipt_id,
    manifest_id: row.manifest_id,
    evidence_snapshot_id: row.evidence_snapshot_id,
    task_id: row.task_id,
    process_code: row.process_code,
    proof_status: row.proof_status,
    human_decision_status: row.human_decision_status,
    supersedes_receipt_id: row.supersedes_receipt_id,
    superseded_by_receipt_id: row.superseded_by_receipt_id,
    receipt_sha256: row.receipt_sha256,
    receipt_semantic_hash: semanticHashRef('decision.receipt', parsed),
    receipt: parsed,
    created_by_user_id: row.created_by_user_id,
    created_by_name: row.created_by_name,
    created_at: row.created_at,
  };
}

export class DecisionProofService {
  constructor(private readonly database?: Database.Database) {}

  private db(): Database.Database { return this.database ?? getDatabase(); }

  /** 封签一份携证据收据；同一输入幂等，不同内容必须显式替代当前收据。 */
  seal(input: DecisionProofInput): DecisionProofReceipt {
    const db = this.db();
    const manifestId = positiveInt(input.manifest_id, 'manifest_id');
    const actorName = text(input.actor?.name, 'actor.name');
    const actorUserId = input.actor?.userId == null ? null : positiveInt(input.actor.userId, 'actor.userId');
    const compiler = record(input.compiler, 'compiler');
    const trimming = record(input.trimming, 'trimming');
    const constraints = record(input.constraints, 'constraints');
    const uncertainty = record(input.uncertainty, 'uncertainty');
    const candidates = input.candidates;
    if (!candidates || !Number.isSafeInteger(candidates.considered_count) || candidates.considered_count < 0) {
      throw new DecisionProofError('INVALID_CANDIDATES', 'candidates.considered_count 必须是非负整数');
    }
    const rejectedCandidates = asJsonArray(candidates.rejected, 'candidates.rejected');
    const humanDecision = normalizeHumanDecision(input.human_decision, input.actor);
    const manifest = db.prepare(`
      SELECT id,task_id,input_snapshot_sha256,model_version,model_pool_sha256,graph_sha256,
             rule_set_sha256,unit_set_sha256,algorithm_version,manifest_sha256,compiler_artifact_uid,
             evidence_snapshot_id,evidence_snapshot_artifact_uid
      FROM decision_run_manifests WHERE id=?
    `).get(manifestId) as ManifestRow | undefined;
    if (!manifest) throw new DecisionProofError('MANIFEST_NOT_FOUND', `运行清单 ${manifestId} 不存在`);
    if (manifest.task_id == null) throw new DecisionProofError('MANIFEST_TASK_REQUIRED', '决策收据必须绑定 task_id');
    const task = db.prepare('SELECT id,process_code FROM analysis_tasks WHERE id=?').get(manifest.task_id) as TaskRow | undefined;
    if (!task || !text(task.process_code, 'task.process_code', false)) throw new DecisionProofError('TASK_SCOPE_REQUIRED', '运行清单任务缺少 process_code');
    const evidenceSnapshotId = text(input.evidence_snapshot_id || manifest.evidence_snapshot_id, 'evidence_snapshot_id');
    if (manifest.evidence_snapshot_id !== evidenceSnapshotId) throw new DecisionProofError('MANIFEST_EVIDENCE_MISMATCH', 'manifest 与输入 evidence_snapshot_id 不一致');
    const snapshot = db.prepare(`
      SELECT id,task_id,process_code,evidence_window_start,evidence_window_end,evidence_timezone,
             snapshot_sha256,snapshot_status,artifact_uid,evidence_status
      FROM production_evidence_snapshots WHERE id=?
    `).get(evidenceSnapshotId) as SnapshotRow | undefined;
    if (!snapshot) throw new DecisionProofError('EVIDENCE_SNAPSHOT_NOT_FOUND', `证据快照 ${evidenceSnapshotId} 不存在`);
    if (snapshot.snapshot_status !== 'VALID') throw new DecisionProofError('EVIDENCE_SNAPSHOT_NOT_VALID', `证据快照状态为 ${snapshot.snapshot_status || '<empty>'}`);
    if (snapshot.task_id !== manifest.task_id || snapshot.process_code !== task.process_code) throw new DecisionProofError('EVIDENCE_SCOPE_MISMATCH', '证据快照与任务/工艺作用域不一致');
    const snapshotSha = hash(snapshot.snapshot_sha256, 'snapshot.snapshot_sha256');
    const manifestHashes = {
      input_snapshot_sha256: hash(manifest.input_snapshot_sha256, 'manifest.input_snapshot_sha256'),
      graph_sha256: hash(manifest.graph_sha256, 'manifest.graph_sha256'),
      rule_set_sha256: hash(manifest.rule_set_sha256, 'manifest.rule_set_sha256'),
      unit_set_sha256: hash(manifest.unit_set_sha256, 'manifest.unit_set_sha256'),
      model_version: manifest.model_version || null,
      model_pool_sha256: manifest.model_pool_sha256 == null ? null : hash(manifest.model_pool_sha256, 'manifest.model_pool_sha256'),
      algorithm_version: text(manifest.algorithm_version, 'manifest.algorithm_version'),
      manifest_sha256: hash(manifest.manifest_sha256, 'manifest.manifest_sha256'),
      compiler_artifact_uid: manifest.compiler_artifact_uid || null,
      compiler_context_hash: typeof compiler.canonical_context_hash === 'string'
        ? hash(compiler.canonical_context_hash, 'compiler.canonical_context_hash')
        : (typeof compiler.context_hash === 'string' ? hash(compiler.context_hash, 'compiler.context_hash') : null),
    };
    const proofStatus = normalizeProofStatus(snapshot.evidence_status);
    const supersedesReceiptId = input.supersedes_receipt_id == null || input.supersedes_receipt_id === ''
      ? null : text(input.supersedes_receipt_id, 'supersedes_receipt_id');
    if (supersedesReceiptId && !RECEIPT_ID.test(supersedesReceiptId)) throw new DecisionProofError('INVALID_RECEIPT_ID', 'supersedes_receipt_id 格式不合法');
    const identity = {
      contract: DECISION_RECEIPT_CONTRACT,
      schema_version: DECISION_RECEIPT_SCHEMA_VERSION,
      schema_sha256: DECISION_RECEIPT_SCHEMA_SHA256,
      manifest_id: manifestId,
      evidence_snapshot_id: evidenceSnapshotId,
      task_id: manifest.task_id,
      process_code: task.process_code,
      proof_status: proofStatus,
      input: {
        evidence: {
          snapshot_sha256: snapshotSha,
          artifact_uid: snapshot.artifact_uid || null,
          evidence_status: String(snapshot.evidence_status),
          evidence_window: {
            start: snapshot.evidence_window_start || null,
            end: snapshot.evidence_window_end || null,
            timezone: snapshot.evidence_timezone || null,
          },
        },
        versions: manifestHashes,
      },
      compiler,
      trimming,
      constraints,
      uncertainty,
      candidates: { considered_count: candidates.considered_count, rejected: rejectedCandidates },
      human_decision: humanDecision,
      supersedes_receipt_id: supersedesReceiptId,
    };
    const suppliedReceiptId = input.receipt_id == null || input.receipt_id === '' ? null : text(input.receipt_id, 'receipt_id');
    if (suppliedReceiptId && !RECEIPT_ID.test(suppliedReceiptId)) throw new DecisionProofError('INVALID_RECEIPT_ID', 'receipt_id 格式不合法');
    const identityId = contentSha256({ ...identity, receipt_id: null }).slice(0, 32);
    const receiptId = suppliedReceiptId || `dr-${identityId}`;
    const body = { ...identity, receipt_id: receiptId } as DecisionReceiptBody;
    const receiptJson = canonicalJson(body);
    const receiptSha = contentSha256(body);

    return db.transaction(() => {
      const sameId = db.prepare('SELECT * FROM decision_proof_receipts WHERE receipt_id=?').get(receiptId) as ReceiptRow | undefined;
      if (sameId) {
        if (sameId.receipt_sha256 !== receiptSha) throw new DecisionProofError('RECEIPT_ID_REUSE', `收据 ID ${receiptId} 已绑定其他内容`);
        return { ...receiptFromRow(sameId), idempotent: true };
      }
      const active = db.prepare(`
        SELECT * FROM decision_proof_receipts
        WHERE manifest_id=? AND superseded_by_receipt_id IS NULL
        ORDER BY created_at DESC, receipt_id DESC LIMIT 1
      `).get(manifestId) as ReceiptRow | undefined;
      if (active && supersedesReceiptId !== active.receipt_id) {
        throw new DecisionProofError('ACTIVE_RECEIPT_EXISTS', '当前 manifest 已有活动收据，替代时必须显式提供其 receipt_id');
      }
      if (supersedesReceiptId) {
        const predecessor = db.prepare('SELECT * FROM decision_proof_receipts WHERE receipt_id=?').get(supersedesReceiptId) as ReceiptRow | undefined;
        if (!predecessor || predecessor.manifest_id !== manifestId || predecessor.superseded_by_receipt_id !== null) {
          throw new DecisionProofError('SUPERSEDE_TARGET_INVALID', 'supersedes_receipt_id 不是同一 manifest 的活动收据');
        }
      }
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO decision_proof_receipts
          (receipt_id,manifest_id,evidence_snapshot_id,task_id,process_code,proof_status,
           human_decision_status,supersedes_receipt_id,receipt_json,receipt_sha256,
           created_by_user_id,created_by_name,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        receiptId, manifestId, evidenceSnapshotId, manifest.task_id, task.process_code, proofStatus,
        humanDecision.status, supersedesReceiptId, receiptJson, receiptSha, actorUserId, actorName, now,
      );
      if (supersedesReceiptId) {
        const updated = db.prepare(`
          UPDATE decision_proof_receipts SET superseded_by_receipt_id=?
          WHERE receipt_id=? AND superseded_by_receipt_id IS NULL
        `).run(receiptId, supersedesReceiptId);
        if (updated.changes !== 1) throw new DecisionProofError('SUPERSEDE_RACE', '替代目标在签封期间已变化');
      }
      auditRepository.writeAuditLog({
        action_code: 'DECISION_RECEIPT_SEALED',
        action_target_type: 'decision_proof_receipt',
        action_target_uuid: receiptId,
        operator_name: actorName,
        detail_json: canonicalJson({
          manifest_id: manifestId,
          evidence_snapshot_id: evidenceSnapshotId,
          proof_status: proofStatus,
          human_decision_status: humanDecision.status,
          receipt_sha256: receiptSha,
          receipt_semantic_hash: semanticHashRef('decision.receipt', body),
          supersedes_receipt_id: supersedesReceiptId,
        }),
      }, db);
      const row = db.prepare('SELECT * FROM decision_proof_receipts WHERE receipt_id=?').get(receiptId) as ReceiptRow;
      return receiptFromRow(row);
    })();
  }

  get(receiptId: unknown): DecisionProofReceipt | null {
    const id = text(receiptId, 'receipt_id');
    if (!RECEIPT_ID.test(id)) throw new DecisionProofError('INVALID_RECEIPT_ID', 'receipt_id 格式不合法');
    const row = this.db().prepare('SELECT * FROM decision_proof_receipts WHERE receipt_id=?').get(id) as ReceiptRow | undefined;
    return row ? receiptFromRow(row) : null;
  }

  listByManifest(manifestId: unknown): DecisionProofReceipt[] {
    const id = positiveInt(manifestId, 'manifest_id');
    return (this.db().prepare(`SELECT * FROM decision_proof_receipts WHERE manifest_id=? ORDER BY created_at ASC, receipt_id ASC`).all(id) as ReceiptRow[]).map(receiptFromRow);
  }

  /** 复演正文哈希、引用作用域和当前快照状态；不修改历史收据。 */
  verify(receiptId: unknown): DecisionProofVerification {
    const receipt = this.get(receiptId);
    if (!receipt) return { ok: false, active: false, reasons: ['RECEIPT_NOT_FOUND'], receipt: null };
    const reasons: string[] = [];
    if (contentSha256(receipt.receipt) !== receipt.receipt_sha256) reasons.push('RECEIPT_HASH_MISMATCH');
    if (receipt.receipt.receipt_id !== receipt.receipt_id) reasons.push('RECEIPT_ID_MISMATCH');
    if (receipt.receipt.manifest_id !== receipt.manifest_id || receipt.receipt.evidence_snapshot_id !== receipt.evidence_snapshot_id) reasons.push('RECEIPT_REFERENCE_MISMATCH');
    const db = this.db();
    const snapshot = db.prepare('SELECT snapshot_status,task_id,process_code,snapshot_sha256 FROM production_evidence_snapshots WHERE id=?').get(receipt.evidence_snapshot_id) as { snapshot_status: string; task_id: number; process_code: string; snapshot_sha256: string } | undefined;
    if (!snapshot) reasons.push('EVIDENCE_SNAPSHOT_NOT_FOUND');
    else {
      if (snapshot.snapshot_status !== 'VALID') reasons.push(`EVIDENCE_SNAPSHOT_${snapshot.snapshot_status || 'UNKNOWN'}`);
      if (snapshot.task_id !== receipt.task_id || snapshot.process_code !== receipt.process_code) reasons.push('EVIDENCE_SCOPE_MISMATCH');
      if (snapshot.snapshot_sha256 !== receipt.receipt.input.evidence.snapshot_sha256) reasons.push('EVIDENCE_HASH_MISMATCH');
    }
    return { ok: reasons.length === 0, active: receipt.superseded_by_receipt_id === null, reasons, receipt };
  }

  /** 人工决策是新事实：创建替代收据，旧收据保持不可变并留下 supersede 链。 */
  recordHumanDecision(receiptId: unknown, decision: DecisionProofHumanDecision, actor: DecisionProofActor): DecisionProofReceipt {
    const current = this.get(receiptId);
    if (!current) throw new DecisionProofError('RECEIPT_NOT_FOUND', '待决策收据不存在');
    if (current.superseded_by_receipt_id) throw new DecisionProofError('RECEIPT_NOT_ACTIVE', '只能在活动收据上记录人工决策');
    const verified = this.verify(current.receipt_id);
    if (!verified.ok) throw new DecisionProofError('RECEIPT_NOT_REPLAYABLE', `收据当前不可复演：${verified.reasons.join(',')}`);
    return this.seal({
      manifest_id: current.manifest_id,
      evidence_snapshot_id: current.evidence_snapshot_id,
      compiler: current.receipt.compiler,
      trimming: current.receipt.trimming,
      constraints: current.receipt.constraints,
      uncertainty: current.receipt.uncertainty,
      candidates: current.receipt.candidates,
      human_decision: decision,
      supersedes_receipt_id: current.receipt_id,
      actor,
    });
  }
}

export const decisionProofService = new DecisionProofService();
