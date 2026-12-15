import type Database from 'better-sqlite3';
import { createHmac, randomBytes, randomUUID } from 'crypto';
import { getCurrentUser } from '../main/ipc-context';
import { resolveRegisteredLabReceipt, type RegisteredLabReceiptRef } from './lab-receipt-verification-service';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { canonicalJson, semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { labReceiptFingerprint } from './lab-receipt-proof-service';
import { assertTaskInputsWritable } from '../shared/task-input-lifecycle';
import { currentCellLineageId, taskValueEntityType, type TaskValueTable } from './task-value-evidence-service';
import { historianReadingKey, readCanonicalReceiptPoint } from './historian-reading-identity';
import { wallTimeToEpochSeconds } from './historian-field-read-service';
import { resolveLabEvidenceInstant } from './lab-evidence-instant';
import { assertLabVerifierScope } from './lab-verifier-grant-service';
import { isEngineAdmittedOrigin } from './ml-engine-contract';

type Db = Database.Database;
type Row = Record<string, unknown>;
type SourceKind = 'LAB_REPORT' | 'LIMS';
const SHAPE: Record<TaskValueTable, [string, string]> = {
  task_raw_material_metric_values: ['field_code', 'value_number'],
  task_process_metric_values: ['field_code', 'actual_value'],
  task_product_result_values: ['field_code', 'actual_value_number'],
  task_stage_result_values: ['result_code', 'current_value_number'],
};
const sessions = new WeakMap<object, Buffer>();
function ticketKey(): Buffer {
  const session = getCurrentUser();
  if (!session) throw new Error('LAB_CELL_REVIEW_UNAVAILABLE');
  let key = sessions.get(session);
  if (!key) { key = randomBytes(32); sessions.set(session, key); }
  return key;
}
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const present = (x: unknown): x is string => typeof x === 'string' && !!x.trim();
const tableName = (x: unknown): x is TaskValueTable => present(x) && Object.hasOwn(SHAPE, x);
const sha = (x: unknown): x is string => present(x) && /^[a-f0-9]{64}$/.test(x);
function json(raw: unknown): Row {
  if (!present(raw)) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Row;
  } catch { /* 旧记录不能据此补证 */ }
  return {};
}

interface Capture {
  taskId: number; lineageId: string; writerUserId?: number | null;
  source: SourceKind; receiptSha256: string;
}
interface Origin {
  taskId: number; lineageId: string; writerUserId: number; source: SourceKind; receiptSha256: string;
}
interface StoredSource {
  source_version: string; source_row: number; task_id: number; lineage_id: string; lineage_version: number;
  writer_user_id: number; source_kind: SourceKind; receipt_sha256: string; source_user_id: number;
  observation_id: string; fingerprint: string; process_code: string; batch_id: string;
  cell_table: string; cell_row_id: number; field_code: string; upstream_id: string;
  receipt_id: number; model_id: number; observed_at: string; field_id: number; sampled_second: number;
}
export interface LabCellReviewItem {
  fieldCode: string; source: SourceKind; value: number; unit: string; observedAt: string; ticket: string;
}

function sameHuman(db: Db, id: number, name: unknown): boolean {
  // ID 只来自写入时主进程会话或上游写事务；姓名只做交叉核对，绝不用姓名查 ID。
  return present(name) && !!db.prepare(`SELECT 1 FROM users WHERE id=? AND account_kind='human'
    AND is_active=1 AND COALESCE(NULLIF(trim(display_name),''),trim(username))=?`).get(id, name);
}

function taskCell(db: Db, origin: Origin) {
  const l = db.prepare('SELECT * FROM data_lineage_records WHERE id=?').get(origin.lineageId) as Row | undefined;
  if (!l || !positive(l.version) || !positive(l.import_batch_id) || !present(l.field_code) ||
      !sha(l.source_file_sha256) || !sameHuman(db, origin.writerUserId, l.source_declared_by)) return;
  const loc = json(l.source_locator);
  const table = loc.target_table, rowId = loc.target_row_id;
  if (!tableName(table) || !positive(rowId) || l.entity_id !== String(rowId) ||
      l.entity_type !== taskValueEntityType(table) || loc.field_code !== l.field_code) return;
  const [key, column] = SHAPE[table];
  if (loc.value_column !== column || loc.target_column !== column) return;
  return { l, loc, table, rowId, key, column, receiptId: l.import_batch_id, field: l.field_code, version: l.version };
}

type Cell = NonNullable<ReturnType<typeof taskCell>>;
function readFacts(db: Db, origin: Origin, cell: Cell) {
  const { l, loc, table, rowId, key, column, receiptId, field, version } = cell;
  // 普通化验旧回执缺可信的批号与未归一化时点声明。保留落格人，但不猜时区、不补历史。
  if (origin.source !== 'LIMS' || loc.origin !== 'lims_import' || loc.import_batch_id !== receiptId ||
      loc.file_sha256 !== l.source_file_sha256 || origin.receiptSha256 !== l.source_file_sha256 ||
      loc.candidate_count !== 1 || loc.basis !== 'LAG_ALIGNED_TO_EVIDENCE_WINDOW' ||
      l.verification_status !== 'UNVERIFIED' || l.verified_by !== null || l.verified_at !== null ||
      l.value_kind !== 'OBSERVED' || l.acquisition_source !== 'FILE' || l.source_system !== 'LIMS_FILE_EXPORT' ||
      l.quality_grade === 'BLOCKED' || l.timestamp !== null || !present(l.unit) || !present(loc.sampled_at)) return;
  const sample = loc.sampled_at;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(sample)) return;
  let readingKey: string;
  try { readingKey = historianReadingKey(field, sample); } catch { return; }
  if (readingKey !== loc.historian_reading_key) return;
  const current = db.prepare(`SELECT ${column} AS val FROM ${table} WHERE task_id=? AND id=?
    AND ${key}=? AND data_source='lab_report' AND sampled_at=? AND unit=?`)
    .get(origin.taskId, rowId, field, sample, l.unit) as {val: number} | undefined;
  const envelope = json(l.original_value_json);
  if (!current || !Number.isFinite(current.val) || envelope.dataClass !== 'LAB_RESULT' ||
      envelope.originalValue !== current.val || l.current_value_json !== JSON.stringify(current.val) ||
      currentCellLineageId(db, table, rowId, field, column, [column]) !== origin.lineageId) return;
  const uses = db.prepare(`SELECT consumer_id,purpose FROM data_usage_links
    WHERE consumer_type='task' AND lineage_id=?`).all(origin.lineageId) as Row[];
  if (uses.length !== 1 || uses[0].consumer_id !== String(origin.taskId) ||
      uses[0].purpose !== ['lims_import',table,rowId,column].join(':')) return;

  // 只接受唯一、未上岗的同一观测；不借同文件、另一批次、同值或另一轮预测。
  const rows = db.prepare(`SELECT o.*,m.process_code,m.model_version,m.evidence_sha256,m.status,
      t.evidence_window_start,t.evidence_window_end,b.batch_no,d.metadata_version
    FROM prediction_observations o
    JOIN analysis_tasks t ON t.id=o.task_id AND t.production_batch_id=o.batch_id AND t.data_origin=o.data_origin
    JOIN production_batches b ON b.id=o.batch_id AND b.process_code=t.process_code
      AND b.status='confirmed' AND b.voided_at IS NULL AND b.superseded_by_batch_id IS NULL
    JOIN ml_model_registry m ON m.id=o.model_registry_id AND m.process_code=t.process_code
      AND m.status IN ('candidate','validated') AND m.activated_at IS NULL AND m.approved_at IS NULL AND m.retired_at IS NULL
    JOIN field_dictionary d ON d.field_code=o.target_field_code AND d.process_code=t.process_code AND d.unit=o.actual_unit
    WHERE o.actual_lineage_id=? AND o.task_id=? AND o.target_field_code=? AND o.observed_at=?
      AND o.actual_capture_method='TASK_MEASUREMENT' AND o.actual_value=? AND o.actual_unit=?
      AND t.task_type<>'scale_up_deduction' AND t.task_status IN ('draft','ready_for_review')
      AND t.is_archived=0 AND t.analysis_completed_at IS NULL`)
    .all(origin.lineageId, origin.taskId, field, sample, current.val, l.unit) as Row[];
  const o = rows[0];
  if (rows.length !== 1 || !isEngineAdmittedOrigin(o.data_origin) || !present(o.id) ||
      !positive(o.model_registry_id) || !present(o.process_code) || !present(o.batch_id) ||
      !present(o.batch_no) || !Number.isFinite(o.predicted_value)) return;
  const receipt = db.prepare(`SELECT * FROM historian_import_batches WHERE batch_id=? AND status='imported'
    AND process_code=? AND file_sha256=? AND file_name=? AND row_count>0 AND imported_by=source_declared_by`)
    .get(receiptId, o.process_code, origin.receiptSha256, loc.file_name) as Row | undefined;
  if (!receipt || !isEngineAdmittedOrigin(receipt.data_origin)) return;
  const parents = db.prepare(`SELECT a.*,x.parameters_json,x.transformation_type FROM data_transformations x
    JOIN data_lineage_records a ON a.id=x.input_lineage_id WHERE x.output_lineage_id=?`).all(origin.lineageId) as Row[];
  const a = parents[0];
  if (parents.length !== 1 || !present(a.id) || a.entity_type !== 'historian_field_reading' || a.entity_id !== readingKey ||
      a.field_code !== field || a.source_system !== 'LIMS_FILE_EXPORT' || a.acquisition_source !== 'FILE' ||
      a.value_kind !== 'OBSERVED' || a.quality_grade === 'BLOCKED' || a.import_batch_id !== receiptId ||
      a.source_file_sha256 !== origin.receiptSha256 || a.current_value_json !== l.current_value_json ||
      a.unit !== l.unit || a.timestamp !== sample || a.source_declared_by !== receipt.source_declared_by ||
      a.source_declared_at !== receipt.source_declared_at || a.transformation_type !== 'lims_lag_alignment') return;
  const params = json(a.parameters_json), win = params.evidence_window as Row | null;
  if (params.historian_reading_key !== readingKey || params.sampled_at !== sample || params.candidate_count !== 1 ||
      params.basis !== loc.basis || params.lag_minutes_min !== loc.lag_minutes_min || params.lag_minutes_max !== loc.lag_minutes_max ||
      !win || win.start !== o.evidence_window_start || win.end !== o.evidence_window_end ||
      !present(win.start) || !present(win.end) || typeof loc.lag_minutes_min !== 'number' ||
      typeof loc.lag_minutes_max !== 'number' || !Number.isFinite(loc.lag_minutes_min) ||
      !Number.isFinite(loc.lag_minutes_max) || loc.lag_minutes_min < 0 || loc.lag_minutes_max < loc.lag_minutes_min) return;
  const second = wallTimeToEpochSeconds(sample);
  try {
    const start = wallTimeToEpochSeconds(win.start), end = wallTimeToEpochSeconds(win.end);
    if (end < start || second < start + 60 * loc.lag_minutes_min || second > end + 60 * loc.lag_minutes_max) return;
  } catch { return; }

  const raw = json(a.original_value_json), meta = raw.originalValue as Row | null, proof = meta?.labEvidenceV1 as Row | null;
  if (raw.dataClass !== 'LAB_RESULT' || !meta || meta.reboundFrom != null || !proof ||
      meta.sampledAt !== sample || meta.batchNo !== o.batch_no || meta.unit !== l.unit ||
      !positive(meta.sourceRow) || a.source_locator !== receipt.file_name + '#' + meta.sourceRow ||
      proof.wallSampledAt !== sample || proof.sourceRow !== meta.sourceRow || proof.fieldCode !== field ||
      proof.readingKey !== readingKey || proof.importBatchId !== receiptId || proof.fileSha256 !== origin.receiptSha256 ||
      proof.processCode !== o.process_code || !positive(proof.sourceUserId) || !sameHuman(db, proof.sourceUserId, a.source_declared_by)) return;
  const instant = resolveLabEvidenceInstant(proof.rawSampledAt, proof.sourceTimezone ?? undefined);
  const predicted = resolveLabEvidenceInstant(o.created_at);
  const written = resolveLabEvidenceInstant(l.source_declared_at);
  const declared = resolveLabEvidenceInstant(a.source_declared_at);
  if (!instant.ok || instant.basis !== proof.basis || instant.observedAt !== proof.observedAt ||
      instant.offsetMinutes !== proof.offsetMinutes || instant.sourceTimezone !== proof.sourceTimezone ||
      (instant.basis === 'DECLARED_ZONE' && (instant.rawSampledAt.replace(' ', 'T').split('.')[0] +
        (instant.rawSampledAt.length === 16 ? ':00' : '')) !== sample) ||
      !predicted.ok || !written.ok || !declared.ok || predicted.observedAt >= instant.observedAt ||
      instant.observedAt > declared.observedAt || declared.observedAt > written.observedAt ||
      written.observedAt > new Date().toISOString()) return;
  const point = readCanonicalReceiptPoint(db, receiptId, field, sample);
  if (!point || point.value !== current.val || point.winnerReceiptId !== receiptId || point.openConflicts.length ||
      point.correctedWindows.length || point.sources.length !== 1) return;
  const address = db.prepare(`SELECT k.field_id FROM historian_field_keys k
    JOIN historian_observation_contributions c ON k.field_id=c.field_id
    WHERE k.field_code=? AND c.batch_id=? AND c.sampled_second=? AND c.candidate_value=?`)
    .get(field, receiptId, second, current.val) as {field_id: number} | undefined;
  if (!address) return;
  const fingerprint = semanticSha256Hex('lab.cell-review.v1', { origin, l, a, o, receipt, uses, current, address });
  return { observationId: o.id, modelId: o.model_registry_id, batchId: o.batch_id, processCode: o.process_code,
    sourceUserId: proof.sourceUserId, sourceRow: meta.sourceRow, upstreamId: a.id, fieldId: address.field_id, second, fingerprint,
    version, field, value: current.val, unit: l.unit, observedAt: instant.observedAt };
}

/** 只在原写事务的回填尝试之后调用。未有完整证明时只留数字出处，不允许以后补绑。 */
export function captureLabCellSource(db: Db, input: Capture): void {
  if (!db.inTransaction) throw new Error('LAB_CELL_WRITER_TRANSACTION_REQUIRED');
  if (!positive(input.writerUserId) || !sha(input.receiptSha256)) return;
  // 未登记迁移的旧副本仍可照旧导入，绝不据此开放核验。
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lab_cell_review_sources'").get()) return;
  const origin: Origin = { ...input, writerUserId: input.writerUserId };
  const cell = taskCell(db, origin);
  if (!cell) return;
  const facts = readFacts(db, origin, cell);
  db.prepare(`INSERT INTO lab_cell_review_sources
    (source_version,lineage_id,lineage_version,task_id,cell_table,cell_row_id,field_code,receipt_id,
     receipt_sha256,writer_user_id,source_kind,source_user_id,source_row,upstream_id,observation_id,model_id,
     batch_id,process_code,observed_at,field_id,sampled_second,fingerprint,invalidated)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    randomUUID(), origin.lineageId, cell.version, origin.taskId, cell.table, cell.rowId, cell.field, cell.receiptId,
    origin.receiptSha256, origin.writerUserId, origin.source, facts?.sourceUserId ?? (origin.source === 'LAB_REPORT' ? origin.writerUserId : null),
    facts?.sourceRow ?? null, facts?.upstreamId ?? null, facts?.observationId ?? null, facts?.modelId ?? null, facts?.batchId ?? null,
    facts?.processCode ?? null, facts?.observedAt ?? null, facts?.fieldId ?? null, facts?.second ?? null,
    facts?.fingerprint ?? null, facts ? 0 : 1);
}

function eligible(db: Db, s: StoredSource) {
  const origin: Origin = { taskId: s.task_id, lineageId: s.lineage_id, source: s.source_kind,
    writerUserId: s.writer_user_id, receiptSha256: s.receipt_sha256 };
  const cell = taskCell(db, origin);
  if (!cell || cell.table !== s.cell_table || cell.rowId !== s.cell_row_id || cell.receiptId !== s.receipt_id ||
      cell.version !== s.lineage_version || cell.field !== s.field_code) return;
  const facts = readFacts(db, origin, cell);
  if (!facts || facts.fingerprint !== s.fingerprint || facts.observationId !== s.observation_id ||
      facts.modelId !== s.model_id || facts.processCode !== s.process_code || facts.batchId !== s.batch_id ||
      facts.sourceUserId !== s.source_user_id || facts.sourceRow !== s.source_row || facts.upstreamId !== s.upstream_id ||
      facts.fieldId !== s.field_id || facts.second !== s.sampled_second || facts.observedAt !== s.observed_at) return;
  // 交接单在原格写入之后、外层事务提交之前生成；没有该单据也不能核验。
  const links = db.prepare(`SELECT id,actor_user_id,actor_name,request_sha256,process_code,source_kind FROM task_import_handoff_links
    WHERE batch_id=? AND task_id=?`).all(cell.receiptId, origin.taskId) as Row[];
  const link = links[0];
  if (links.length !== 1 || link.process_code !== facts.processCode || link.actor_user_id !== origin.writerUserId ||
      link.actor_name !== cell.l.source_declared_by || link.source_kind !== 'HISTORIAN_TIMESERIES' || !sha(link.request_sha256)) return;
  const auth = assertLabVerifierScope({ taskId: origin.taskId, batchId: facts.batchId,
    processCode: facts.processCode, sourceUserId: facts.sourceUserId });
  if (!positive(auth.userId) || !present(auth.grantId) || auth.userId === facts.sourceUserId ||
      auth.userId === origin.writerUserId) return;
  const ticket = createHmac('sha256',ticketKey()).update(JSON.stringify([
    s.source_version, facts.fingerprint, link.id, link.request_sha256, auth.userId, auth.grantId,
  ])).digest('hex');
  const item: LabCellReviewItem = { fieldCode: facts.field, source: origin.source, value: facts.value,
    unit: facts.unit, observedAt: facts.observedAt, ticket };
  return { item, auth, s };
}

function candidates(db: Db, taskId: number) {
  assertTaskInputsWritable(db, taskId);
  const rows = db.prepare(`SELECT s.* FROM lab_cell_review_sources s WHERE s.task_id=? AND s.invalidated=0
    AND NOT EXISTS (SELECT 1 FROM lab_cell_reviews r WHERE r.source_version=s.source_version
      OR (r.receipt_id=s.receipt_id AND r.source_row=s.source_row))
    ORDER BY s.field_code,s.cell_row_id`).all(taskId) as StoredSource[];
  return rows.flatMap(s => {
    // 未授权、证据损坏、歧义、撤权均不向列表泄漏原因或其他候选。
    try {
      const match = eligible(db, s);
      return match ? [match] : [];
    } catch { return []; }
  });
}

export function listLabCellReviews(taskId: number): LabCellReviewItem[] {
  const db = getDatabase();
  return db.transaction(() => candidates(db, taskId).map(c => c.item))();
}

export function verifyLabCellReview(taskId: number, ticket: string): { verified: true } {
  const db = getDatabase();
  return db.transaction(() => {
    const matches = candidates(db, taskId).filter(c => c.item.ticket === ticket);
    if (matches.length !== 1) throw new Error('LAB_CELL_REVIEW_UNAVAILABLE');
    const { s, auth } = matches[0];
    return issueCertificate(db, s, auth, new Date().toISOString());
  }).immediate();
}

function issueCertificate(db: Db, s: StoredSource, auth: {userId: number; grantId: string}, verifiedAt: string) {
  if (verifiedAt < s.observed_at) throw new Error('LAB_CELL_REVIEW_UNAVAILABLE');
  const changed = db.prepare(`INSERT INTO lab_cell_reviews
    (source_version,observation_id,lineage_id,verifier_user_id,grant_id,verified_at,fingerprint,receipt_id,source_row)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(s.source_version,s.observation_id,s.lineage_id,auth.userId,
    auth.grantId,verifiedAt,s.fingerprint,s.receipt_id,s.source_row);
  if (changed.changes !== 1) throw new Error('LAB_CELL_REVIEW_NOT_RECORDED');
  const audit = auditRepository.writeAuditLog({
    action_code: 'LAB_CELL_REVIEW_VERIFIED', action_target_type: 'analysis_task', action_target_id: s.task_id,
    operator_name: 'user:' + auth.userId, created_at: verifiedAt,
    detail_json: JSON.stringify({ version: s.source_version, lineage_id: s.lineage_id,
      observation_id: s.observation_id, fingerprint: s.fingerprint, grant_id: auth.grantId,
      verifier_user_id: auth.userId, writer_user_id: s.writer_user_id, source_user_id: s.source_user_id }),
  }, db);
  if (!positive(audit?.id) || audit.action_code !== 'LAB_CELL_REVIEW_VERIFIED' || !sha(audit.entry_hash)) {
    throw new Error('LAB_CELL_REVIEW_AUDIT_FAILED');
  }
  return { verified: true as const };
}

/**
 * 专用实绩格只认原回执服务在同库、同一写事务中重新解析的证据；
 * 该服务也核对“分析完成但专家尚未决定”的有限窗口。不调用普通任务输入
 * 写服务，不修改模型、分析输入、结果、原观测、原血缘状态或资格。
 */
export function recordDedicatedLabCellReview(db: Db, ref: RegisteredLabReceiptRef): { verified: true } {
  if (!db.inTransaction || db !== getDatabase()) throw new Error('LAB_CELL_REVIEW_TRANSACTION_REQUIRED');
  // 即使上级捕获异常后继续提交，其内部的格子、版本、证书、审计也必须一起回滚。
  return db.transaction(() => {
    const fact = resolveRegisteredLabReceipt(db, ref);
    const { taskId, observationId, receiptId, fieldCode, readingKey, upstreamId } = ref;
    const { processCode, batchId, sourceUserId, sourceRow, observedAt, unit, value } = fact;
    if (fact.taskId !== taskId || fact.observationId !== observationId || fact.receiptId !== receiptId ||
        fact.fieldCode !== fieldCode || fact.readingKey !== readingKey || fact.upstreamId !== upstreamId ||
        !positive(sourceUserId) || !positive(sourceRow) || !present(unit) || !Number.isFinite(value)) {
      throw new Error('LAB_CELL_REVIEW_MISMATCH');
    }
    const auth = assertLabVerifierScope({ taskId, batchId, processCode, sourceUserId });
    if (auth.userId !== fact.userId || auth.grantId !== fact.grantId || auth.userId === sourceUserId) {
      throw new Error('LAB_CELL_REVIEW_UNAVAILABLE');
    }
    // 指针、实绩空位和具体模型在落库点再核对一次。这个 ID 只用于内部绑定，绝不返回给页面。
    const obs = db.prepare(`SELECT o.*, m.model_version,m.evidence_sha256,m.status,m.process_code
      FROM prediction_observations o JOIN ml_model_registry m ON m.id=o.model_registry_id
      JOIN analysis_tasks t ON t.id=o.task_id AND t.process_code=m.process_code AND t.data_origin=o.data_origin
      WHERE o.id=? AND o.task_id=? AND o.batch_id=? AND o.target_field_code=? AND m.process_code=?
        AND m.status IN ('candidate','validated') AND m.activated_at IS NULL AND m.approved_at IS NULL
        AND m.retired_at IS NULL AND o.actual_value IS NULL AND o.actual_lineage_id IS NULL
        AND o.observed_at IS NULL AND o.actual_unit IS NULL AND o.actual_capture_method='UNKNOWN'`)
      .get(observationId,taskId,batchId,fieldCode,processCode) as Row | undefined;
    const raw = db.prepare(`SELECT l.*,k.field_id FROM data_lineage_records l
      JOIN historian_field_keys k ON k.field_code=l.field_code
      JOIN historian_import_batches r ON r.batch_id=l.import_batch_id AND r.file_sha256=l.source_file_sha256
        AND r.process_code=? AND r.status='imported'
      WHERE l.id=? AND l.entity_id=? AND l.entity_type='historian_field_reading' AND l.import_batch_id=?
        AND l.field_code=? AND l.unit=? AND l.source_system='LIMS_FILE_EXPORT'
        AND l.acquisition_source='FILE' AND l.value_kind='OBSERVED' AND l.quality_grade<>'BLOCKED'`)
      .get(processCode, upstreamId, readingKey, receiptId, fieldCode, unit) as Row | undefined;
    const meta = json(raw?.original_value_json).originalValue as Row | null;
    const proof = meta?.labEvidenceV1 as Row | null;
    const instant = resolveLabEvidenceInstant(proof?.rawSampledAt, proof?.sourceTimezone ?? undefined);
    const predicted = resolveLabEvidenceInstant(obs?.created_at);
    const verifiedAt = new Date().toISOString();
    if (!obs || !isEngineAdmittedOrigin(obs.data_origin) || !positive(obs.model_registry_id) ||
        !Number.isFinite(obs.predicted_value) || !predicted.ok || predicted.observedAt >= observedAt ||
        !raw || !positive(raw.version) || !positive(raw.field_id) || !sha(raw.source_file_sha256) ||
        !present(raw.timestamp) || historianReadingKey(fieldCode, raw.timestamp) !== readingKey ||
        raw.current_value_json !== JSON.stringify(value) || !meta || meta.batchNo !== fact.batchNo ||
        meta.sourceRow !== sourceRow || !proof || proof.sourceUserId !== sourceUserId || !instant.ok ||
        instant.observedAt !== observedAt || proof.observedAt !== observedAt || observedAt > verifiedAt) {
      throw new Error('LAB_CELL_REVIEW_MISMATCH');
    }
    const sourceVersion = randomUUID();
    const fingerprint = labReceiptFingerprint(fact,sourceVersion,verifiedAt);
    const { prediction, time, lineageVersion } = fact.alignment;
    if (prediction.modelId !== obs.model_registry_id || prediction.createdAt !== obs.created_at ||
        prediction.modelVersion !== obs.model_version || prediction.modelEvidence !== obs.evidence_sha256 ||
        prediction.purpose !== obs.purpose || lineageVersion !== raw.version || time.wall !== raw.timestamp) {
      throw new Error('LAB_CELL_REVIEW_MISMATCH');
    }
    const result = db.prepare(`INSERT INTO lab_measured_cells
      (task_id,batch_id,process_code,field_code,observation_id,upstream_id,receipt_id,source_row,reading_key,
       actual_value,unit,observed_at,source_user_id,recorded_by_user_id,recorded_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(taskId,batchId,processCode,fieldCode,observationId,
      upstreamId,receiptId,sourceRow,readingKey,value,unit,observedAt,sourceUserId,auth.userId,verifiedAt);
    if (result.changes !== 1) throw new Error('LAB_CELL_REVIEW_NOT_RECORDED');
    // 专用格没有分析输入层血缘。明确指向只读原件；落格人是真实核验人，原申报人来自原件。
    const s: StoredSource = {
      source_version: sourceVersion, task_id: taskId, cell_table: 'lab_measured_cells', cell_row_id: Number(result.lastInsertRowid),
      lineage_id: upstreamId, lineage_version: raw.version, upstream_id: upstreamId, source_kind: 'LIMS',
      writer_user_id: auth.userId, source_user_id: sourceUserId, receipt_id: receiptId, source_row: sourceRow,
      receipt_sha256: raw.source_file_sha256, field_code: fieldCode, batch_id: batchId, process_code: processCode,
      observation_id: observationId, model_id: obs.model_registry_id, observed_at: observedAt, fingerprint,
      field_id: raw.field_id, sampled_second: wallTimeToEpochSeconds(raw.timestamp),
    };
    const inserted = db.prepare(`INSERT INTO lab_cell_review_sources
      (source_version,task_id,cell_table,cell_row_id,lineage_id,lineage_version,upstream_id,source_kind,
       writer_user_id,source_user_id,receipt_id,source_row,receipt_sha256,field_code,batch_id,process_code,
       observation_id,model_id,observed_at,fingerprint,field_id,sampled_second)
      VALUES (@source_version,@task_id,@cell_table,@cell_row_id,@lineage_id,@lineage_version,@upstream_id,@source_kind,
       @writer_user_id,@source_user_id,@receipt_id,@source_row,@receipt_sha256,@field_code,@batch_id,@process_code,
       @observation_id,@model_id,@observed_at,@fingerprint,@field_id,@sampled_second)`).run(s);
    if (inserted.changes !== 1) throw new Error('LAB_CELL_REVIEW_NOT_RECORDED');
    const attached = db.prepare(`INSERT INTO lab_receipt_snapshots (source_version,fingerprint,alignment_json)
      VALUES (?,?,?)`).run(sourceVersion,fingerprint,canonicalJson(fact.alignment));
    if (attached.changes !== 1) throw new Error('LAB_RECEIPT_SNAPSHOT_MISSING');
    return issueCertificate(db, s, auth, verifiedAt);
  })();
}
