/** 专用的独立实绩核验。这里没有通用导入、任务输入写入或预测回填能力。 */
import type Database from 'better-sqlite3';
import { randomBytes, randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { computeAuditEntryHash, getDatabase, getArchiveDatabasePath } from '../main/database';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { getCurrentUser, getIsAuthenticated, getSessionEndSignal, type CurrentUser } from '../main/ipc-context';
import { assertEntityAccess, canProjectTaskName } from '../main/entity-access-guard';
import { auditRepository } from '../repositories/audit-repository';
import { MappingRevisionRepository, mappingSha256, normalizeMappingRawTag } from '../repositories/mapping-revision-repository';
import { canonicalJson, semanticSha256Hex } from '../shared/contracts/canonical-hash';
import type { AutomaticMappingPlan } from '../shared/types/automatic-mapping';
import type { AuditLog } from '../shared/types/audit';
import { assertTaskInputsWritable } from '../shared/task-input-lifecycle';
import { isEngineAdmittedOrigin } from './ml-engine-contract';
import { historianReadingKey } from './historian-reading-identity';
import { wallTimeToEpochSeconds } from './historian-field-read-service';
import { createAuthorizedHistorianReader } from './authorized-historian-reader';
import { resolveLabEvidenceInstant } from './lab-evidence-instant';
import { assertLabVerifierScope } from './lab-verifier-grant-service';

type Db = Database.Database;
type Row = Record<string, unknown>;

/** B1-5：单机专家档同人自核专用标识（绝不伪称为独立异人核验的 UUID 授权编号）。 */
export const SINGLE_USER_SELF_VERIFY_GRANT_ID = 'single_user:self-verified';
export const LAB_RECEIPT_SELF_VERIFIED_ACTION = 'LAB_RECEIPT_SELF_VERIFIED';

export type LabReceiptVerificationStatus = 'INDEPENDENT_VERIFIED' | 'SELF_VERIFIED';

export interface RegisteredLabReceiptRef {
  taskId: number; observationId: string; receiptId: number;
  fieldCode: string; readingKey: string; upstreamId: string;
}
export interface ResolvedLabReceipt extends RegisteredLabReceiptRef {
  batchId: string; batchNo: string; processCode: string; sourceUserId: number; sourceRow: number;
  value: number; unit: string; observedAt: string; userId: number; grantId: string;
  verificationStatus: LabReceiptVerificationStatus;
  selfVerified: boolean;
  alignment: ReturnType<typeof alignmentSnapshot>;
}
export interface RegisteredLabReceiptItem {
  receiptId: number; batchNo: string; fieldCode: string; value: number; unit: string;
  sampledAtUtc: string; sourceRow: number; ticket: string;
  verificationStatus: LabReceiptVerificationStatus;
}
export interface LabReceiptVerifyResult {
  verified: true;
  verificationStatus: LabReceiptVerificationStatus;
  selfVerified: boolean;
  independentVerification: boolean;
  sourceVersion?: string;
  auditId?: number;
}
export interface SelfVerifiedLabReceiptRecord {
  auditId: number;
  sourceVersion: string;
  fingerprint: string;
  verificationStatus: 'SELF_VERIFIED';
  independentVerification: false;
  securityProfile: 'single_user';
  taskId: number;
  batchId: string;
  batchNo: string;
  processCode: string;
  fieldCode: string;
  observationId: string;
  upstreamId: string;
  receiptId: number;
  sourceRow: number;
  readingKey: string;
  value: number;
  unit: string;
  observedAt: string;
  verifiedAt: string;
  verifierUserId: number;
  sourceUserId: number;
  grantId: string;
}
type Writer = (db: Db, ref: RegisteredLabReceiptRef) => { verified: true };

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const text = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v && !v.includes('\0');
const hex = (v: unknown): v is string => text(v) && /^[a-f0-9]{64}$/.test(v);
const object = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
class Unavailable extends Error {
  readonly errorCode = 'LAB_RECEIPT_UNAVAILABLE';
  constructor() { super('当前回执不符合独立核验条件或已变化，请刷新后核对。'); }
}
function check(valid: unknown): asserts valid { if (!valid) throw new Unavailable(); }
function json(raw: unknown): Row {
  check(text(raw));
  let obj: unknown;
  try { obj = JSON.parse(raw); } catch { throw new Unavailable(); }
  check(object(obj));
  return obj;
}
function actor(db: Db): CurrentUser {
  const user = getCurrentUser();
  check(db === getDatabase() && getIsAuthenticated() && user && positive(user.id) && !getSessionEndSignal().aborted);
  return user;
}

/** 仅此实绩账本使用。专家决定、结案、复活不可借改回待审状态而重新开放。 */
export function assertRegisteredLabReceiptWindow(db: Db, taskId: number): void {
  check(positive(taskId) && db === getDatabase());
  const t = db.prepare(`SELECT task_status, analysis_completed_at FROM analysis_tasks t
    WHERE t.id=? AND t.task_type<>'scale_up_deduction' AND t.is_archived=0 AND t.archived_at IS NULL
      AND t.pre_archive_status IS NULL AND t.review_status IS NULL AND t.feedback_status IS NULL
      AND NOT EXISTS (SELECT 1 FROM analysis_tasks_archive WHERE original_task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM execution_feedbacks WHERE task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM recommendation_effectiveness WHERE task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM case_reviews WHERE linked_task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM decision_proof_receipts WHERE task_id=t.id AND human_decision_status IS NOT 'PENDING')
      AND NOT EXISTS (SELECT 1 FROM workflow_action_logs w WHERE w.entity_type='task' AND w.entity_id=t.id AND
        (w.action='submit_execution_feedback' OR w.from_status IN ('decision_finalized','awaiting_feedback','feedback_completed','reviewing','review_completed','archived')
          OR w.to_status IN ('decision_finalized','awaiting_feedback','feedback_completed','reviewing','review_completed','archived')))
      AND NOT EXISTS (SELECT 1 FROM recommendations r WHERE r.task_id=t.id AND (
        r.expert_decision_status IS NOT 'pending' OR r.final_execution_value IS NOT NULL OR
        r.expert_feedback_note IS NOT NULL OR r.rejection_tags_json IS NOT NULL OR
        r.action_package_json IS NOT NULL OR r.action_package_sha256 IS NOT NULL OR
        EXISTS (SELECT 1 FROM workflow_action_logs w WHERE w.entity_type='recommendation'
          AND w.entity_id=r.id AND w.action='expert_decision')))`).get(taskId) as Row | undefined;
  check(t);
  // 已归档审计另库；从未建过冷库的读请求不触发惰性建库。
  const logs = existsSync(getArchiveDatabasePath()) ? auditRepository.listAuditLogsByTask(taskId)
    : db.prepare("SELECT id,action_code,detail_json FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=?")
      .all(taskId) as { id:number; action_code: string; detail_json: string | null }[];
  const terminal = new Set(['decision_finalized','awaiting_feedback','feedback_completed','reviewing','review_completed','archived']);
  let completed: string | null = null;
  for (const log of logs.sort((a,b) => a.id - b.id)) {
    check(!['EXECUTION_VALUE_CONFIRMED','FEEDBACK_COMPLETED','REVIEW_STARTED','REVIEW_COMPLETED','TASK_ARCHIVED'].includes(log.action_code));
    if (log.action_code !== 'TASK_STATUS_CHANGED') continue;
    const { from, to } = json(log.detail_json);
    check(text(from) && text(to) && !terminal.has(from) && !terminal.has(to));
    if (to === 'result_generated' || to === 'awaiting_expert_decision') {
      check((from === 'calling_model' && to === 'result_generated') ||
        (to === 'awaiting_expert_decision' && (from === 'result_generated' || from === 'awaiting_offline_result')));
      check(completed === null || (completed === 'result_generated' && from === completed));
      completed = to;
    } else check(!completed);
  }
  const result = db.prepare(`SELECT 1 FROM recommendations WHERE task_id=?
    UNION ALL SELECT 1 FROM decision_snapshots WHERE task_id=? LIMIT 1`).get(taskId,taskId);
  if (t.task_status === 'draft' || t.task_status === 'ready_for_review') {
    assertTaskInputsWritable(db,taskId);
    check(!completed && !result);
    return;
  }
  const when = resolveLabEvidenceInstant(t.analysis_completed_at);
  check((t.task_status === 'result_generated' || t.task_status === 'awaiting_expert_decision') &&
    when.ok && when.observedAt <= new Date().toISOString() && completed === t.task_status && result);
}

function taskWindow(db: Db, taskId: number, purpose: 'issue' | 'recheck' = 'issue') {
  const user = actor(db);
  check(positive(taskId));
  assertEntityAccess(user,'task',taskId,'read');
  // 已签附件可随任务只读复核。此分支不签发票据，也不能被写入口选择。
  if (purpose === 'issue') assertRegisteredLabReceiptWindow(db,taskId);
  const t = db.prepare(`SELECT t.process_code,t.production_batch_id,t.data_origin,t.evidence_window_start,
      t.evidence_window_end,t.evidence_window_source,t.evidence_status,t.task_status,t.analysis_completed_at,b.batch_no,b.data_origin AS batch_origin
    FROM analysis_tasks t JOIN production_batches b ON b.id=t.production_batch_id AND b.process_code=t.process_code
    WHERE t.id=? AND t.evidence_window_source IN ('steady_window','batch_process_window','file_import_range','historian_backfill')
      AND t.evidence_status='batch_confirmed' AND b.status='confirmed'
      AND b.voided_at IS NULL AND b.superseded_by_batch_id IS NULL`).get(taskId) as Row | undefined;
  check(t && text(t.production_batch_id) && text(t.process_code) && text(t.batch_no) && isEngineAdmittedOrigin(t.data_origin) &&
    isEngineAdmittedOrigin(t.batch_origin) && text(t.evidence_window_start) && text(t.evidence_window_end));
  const batchId = t.production_batch_id, processCode = t.process_code, batchNo = t.batch_no;
  assertEntityAccess(user,'production_batch',batchId,'read');
  const windows = db.prepare(`SELECT s.window_id,s.win_start,s.win_end,s.process_code,s.data_origin,
      w.id,w.batch_id,w.process_code AS linked_process,w.window_type,w.window_start,w.window_end,w.data_origin AS link_origin
    FROM steady_state_windows s LEFT JOIN batch_process_windows w ON w.steady_state_window_id=s.window_id
    WHERE s.task_id=? AND s.status='confirmed' LIMIT 2`).all(taskId) as Row[];
  const w = windows[0];
  check(windows.length === 1 && positive(w.window_id) && w.process_code === processCode && w.linked_process === processCode &&
    w.batch_id === batchId && w.window_type === 'steady' && w.id === 'steady-link:'+w.window_id &&
    w.win_start === t.evidence_window_start && w.win_end === t.evidence_window_end &&
    w.window_start === w.win_start && w.window_end === w.win_end && isEngineAdmittedOrigin(w.data_origin) &&
    w.data_origin === w.link_origin && !db.prepare('SELECT 1 FROM historian_corrected_windows WHERE window_id=?').get(w.window_id));
  const start = wallTimeToEpochSeconds(t.evidence_window_start), end = wallTimeToEpochSeconds(t.evidence_window_end);
  check(start <= end);
  return { taskId,batchId,processCode,batchNo,user,start,end,t,w };
}
type Window = ReturnType<typeof taskWindow>;

// 复用普通化验交接的工艺内时滞规则，但绝不选最近一条、绝不回退到最新样本。
function lagBounds(db: Db, w: Window, field: string, legacy: unknown) {
  // 同上下限可以来自多条规则：冻结每条规则的身份，不把字典的明确零值等同于缺证。
  const rules = db.prepare(`SELECT q.id,q.process_field_code AS processField,q.lag_minutes_min AS lo,q.lag_minutes_max AS hi
    FROM quality_lag_configs q JOIN field_dictionary d ON d.field_code=q.process_field_code AND d.process_code=?
    WHERE q.quality_field_code=? AND q.enabled=1 ORDER BY q.id`).all(w.processCode,field) as Row[];
  const { lo,hi } = rules[0] ?? {lo:legacy,hi:legacy};
  check(typeof lo === 'number' && typeof hi === 'number' && Number.isFinite(lo) && Number.isFinite(hi) && lo >= 0 && hi >= lo &&
    rules.every(rule => positive(rule.id) && text(rule.processField) && rule.lo === lo && rule.hi === hi));
  return { basis: rules.length ? 'QUALITY_LAG_CONFIGS' : 'FIELD_DICTIONARY', lo,hi,rules };
}

/** 回执冻结计划、绑定历史与当前有效来源档案、版本快照三方核对；不接收重推/撤销。 */
function checkMapping(db: Db, w: Window, l: Row, sourceUserId: number, item: string, unit: string) {
  check(positive(l.import_batch_id) && text(l.source_file_sha256));
  const repo = new MappingRevisionRepository(db);
  const r = repo.getFrozenReceipt(l.import_batch_id);
  check(r && r.mapping_scope === 'SCOPED' && text(r.profile_id) && positive(r.profile_version) && positive(r.mapping_revision) &&
    r.operator_user_id === sourceUserId && r.operator_name === l.source_declared_by &&
    r.idempotency_key === 'import-batch-'+l.source_file_sha256 && r.blocked_count === 0 && r.needs_confirmation_count === 0 &&
    r.request_sha256 === mappingSha256({operation:'FREEZE_MAPPING_RECEIPT',batch_id:r.batch_id,mapping_plan_sha256:r.mapping_plan_sha256}));
  const bindings = db.prepare('SELECT * FROM historian_receipt_bindings WHERE batch_id=? LIMIT 2').all(r.batch_id) as Row[];
  const b = bindings[0];
  check(bindings.length === 1 && b.reason === 'IMPORT' && b.profile_id === r.profile_id && b.profile_version === r.profile_version &&
    b.mapping_revision === r.mapping_revision && b.actor_name === r.operator_name && b.job_id === null);
  const plan = repo.frozenReceiptView(r,false).mapping_plan as AutomaticMappingPlan;
  const p = plan.source_profile;
  check(p && p.profile_id === r.profile_id && p.version === r.profile_version && p.current_mapping_revision === r.mapping_revision &&
    p.process_code === w.processCode && db.prepare(`SELECT 1 FROM source_profiles WHERE profile_id=? AND version=?
      AND status='approved' AND adapter_kind='lims' AND process_code=? AND current_mapping_revision=?`)
      .get(r.profile_id,r.profile_version,w.processCode,r.mapping_revision));
  const snapshot = repo.readRevisionSnapshot(r.profile_id,r.profile_version,r.mapping_revision);
  check(snapshot && snapshot.is_current && snapshot.governance && snapshot.status === 'approved' &&
    snapshot.process_code === w.processCode && snapshot.snapshot_sha256 === r.mapping_snapshot_sha256);
  const tag = normalizeMappingRawTag(item);
  const rules = snapshot.mappings.filter(m => normalizeMappingRawTag(m.raw_tag) === tag);
  const decisions = plan.decisions.filter(d => normalizeMappingRawTag(d.raw_tag) === tag || d.applied_mapping?.field_code === l.field_code);
  const m = decisions[0]?.applied_mapping;
  check(rules.length === 1 && decisions.length === 1 && decisions[0].disposition === 'AUTO_APPLY' &&
    normalizeMappingRawTag(decisions[0].raw_tag) === tag && decisions[0].source_unit === unit && m &&
    m.mapping_revision === r.mapping_revision && m.profile_id === r.profile_id && m.profile_version === r.profile_version);
  // 原值与实绩使用同一单位。未获授权在核验通道重新换算或把换算值当作原值。
  for (const rule of [m,rules[0]]) check(rule.field_code === l.field_code && rule.source_unit === unit &&
    rule.target_unit === unit && rule.scale_factor === 1 && rule.offset_value === 0);
  check(db.prepare(`SELECT 1 FROM source_profile_mappings WHERE profile_id=? AND profile_version=?
    AND mapping_revision=? AND raw_tag_normalized=? AND process_code=? AND field_code=?`)
    .get(r.profile_id,r.profile_version,r.mapping_revision,tag,w.processCode,l.field_code));
  check(positive(b.id) && hex(r.mapping_plan_sha256) && hex(r.mapping_snapshot_sha256));
  return { profileId:r.profile_id,profileVersion:r.profile_version,revision:r.mapping_revision,
    plan:r.mapping_plan_sha256,snapshot:r.mapping_snapshot_sha256,binding:b.id };
}

// 时间窗是历史库墙钟秒坐标，不是 UTC。把原始时点、显式时区依据、墙钟地址和
// UTC 偏移分别冻结；绝不以复核机器的时区反推曾经的规则或覆盖历史地址。
function alignmentSnapshot(w: Window, o: Row, instant: Extract<ReturnType<typeof resolveLabEvidenceInstant>, {ok:true}>,
  wall: string, wallOffsetSeconds: number, lag: ReturnType<typeof lagBounds>, mapping: ReturnType<typeof checkMapping>,
  l: Row, receipt: Row) {
  const start = w.start + 60*lag.lo, end = w.end + 60*lag.hi;
  check(positive(w.w.window_id) && positive(o.metadata_version) && positive(o.model_registry_id) &&
    text(o.model_version) && hex(o.evidence_sha256) && text(o.created_at) && positive(l.version) &&
    Math.abs(start) <= Number.MAX_SAFE_INTEGER && Math.abs(end) <= Number.MAX_SAFE_INTEGER);
  return {
    format: 2 as const,
    window: { source:w.t.evidence_window_source,status:w.t.evidence_status,start:w.t.evidence_window_start,
      end:w.t.evidence_window_end,steadyId:w.w.window_id,linkId:w.w.id,origin:w.w.data_origin,
      effectiveStartWallSecond:start,effectiveEndWallSecond:end },
    time: { raw:instant.rawSampledAt,zone:instant.sourceTimezone,basis:instant.basis,offsetMinutes:instant.offsetMinutes,
      utc:instant.observedAt,wall,wallOffsetSeconds },
    lag:{ ...lag,metadataVersion:o.metadata_version },mapping,
    prediction:{ id:o.id,createdAt:o.created_at,purpose:o.purpose,modelId:o.model_registry_id,
      modelVersion:o.model_version,modelEvidence:o.evidence_sha256 },
    lineageVersion:l.version,
    // 声明、原件、预测本体只存摘要，不复制文件内容或人员明文到审计。
    inputHash:semanticSha256Hex('lab.receipt-inputs.v2',{o,l,receipt,window:w.w,
      taskOrigin:w.t.data_origin,batchOrigin:w.t.batch_origin}),
  };
}

function openPrediction(db: Db, w: Window, fieldCode: string) {
  // 先判同任务同字段只有一条，再核这条。不能按用途或按最新值绕过歧义。
  const rows = db.prepare(`SELECT o.*,m.process_code,m.model_version,m.evidence_sha256,m.status,
      m.activated_at,m.approved_at,m.retired_at,d.unit,d.metadata_version,d.lag_minutes,d.process_code AS field_process
    FROM prediction_observations o LEFT JOIN ml_model_registry m ON m.id=o.model_registry_id
    LEFT JOIN field_dictionary d ON d.field_code=o.target_field_code
    WHERE o.task_id=? AND o.target_field_code=? LIMIT 2`).all(w.taskId,fieldCode) as Row[];
  const o = rows[0];
  check(rows.length === 1 && text(o.id) && o.process_code === w.processCode && o.field_process === w.processCode &&
    o.batch_id === w.batchId && o.data_origin === w.t.data_origin && positive(o.model_registry_id) &&
    (o.status === 'candidate' || o.status === 'validated') && o.activated_at === null && o.approved_at === null &&
    o.retired_at === null && (o.purpose === 'SHADOW' || o.purpose === 'ANALYSIS') && Number.isFinite(o.predicted_value) &&
    o.actual_value === null && o.actual_lineage_id === null && o.observed_at === null && o.actual_unit === null &&
    o.error_value === null && o.error_percent === null && o.actual_capture_method === 'UNKNOWN' && text(o.unit));
  // 原回执不含内部任务号，同一批同一目标若有第二个任务等待同一实绩，不靠页面选择消歧。
  check(!db.prepare(`SELECT 1 FROM prediction_observations WHERE batch_id=? AND target_field_code=?
    AND task_id IS NOT ? AND predicted_value IS NOT NULL AND data_origin IN ('IMPORTED','REAL_PRODUCTION')`)
    .get(w.batchId,fieldCode,w.taskId));
  return { o,observationId:o.id,unit:o.unit };
}

function findReceipt(
  db: Db,
  w: Window,
  fieldCode: string,
  signedVersion?: string,
  options?: { allowSingleUserSelfVerify?: boolean },
) {
  const { taskId,batchId,batchNo,processCode,user } = w;
  const { o,observationId,unit } = openPrediction(db,w,fieldCode);
  // 先查指针和数字申报者。不给页面枚举入口，不允许用第二个文件、另一行或同值顶替。
  const pointers = db.prepare(`SELECT l.id,l.import_batch_id,
      json_extract(l.original_value_json,'$.originalValue.labEvidenceV1.sourceUserId') AS source_user
    FROM data_lineage_records l JOIN historian_import_batches r ON r.batch_id=l.import_batch_id
    WHERE r.process_code=? AND l.field_code=? AND l.source_system='LIMS_FILE_EXPORT'
      AND l.entity_type='historian_field_reading'
      AND CASE WHEN json_valid(l.original_value_json) THEN json_extract(l.original_value_json,'$.originalValue.batchNo') END=?
    LIMIT 2`).all(processCode,fieldCode,batchNo) as Row[];
  const ptr = pointers[0];
  check(pointers.length === 1 && text(ptr.id) && positive(ptr.import_batch_id) && positive(ptr.source_user));
  const sourceUserId = ptr.source_user, receiptId = ptr.import_batch_id, upstreamId = ptr.id;
  const selfVerify = !signedVersion
    && options?.allowSingleUserSelfVerify === true
    && user.id === sourceUserId
    && securityProfileForAuthorization() === 'single_user';
  let auth: { userId: number; grantId: string };
  if (selfVerify) {
    // 单机专家档单人自核：仅允许当前活跃人类账号在具备任务/批次读权限的前提下进行诚实自核，
    // 绝不绕过原件完整性核查，也绝不伪称为独立异人核验。
    check(db.prepare(`SELECT 1 FROM users WHERE id=? AND account_kind='human' AND is_active=1
      AND username=? AND role=?`).get(user.id, user.username, user.role));
    assertEntityAccess(user, 'task', taskId, 'read');
    assertEntityAccess(user, 'production_batch', batchId, 'read');
    auth = { userId: user.id, grantId: SINGLE_USER_SELF_VERIFY_GRANT_ID };
  } else {
    auth = assertLabVerifierScope({taskId,batchId,processCode,sourceUserId});
    check(auth.userId === user.id && user.id !== sourceUserId && text(auth.grantId));
  }
  const reader = createAuthorizedHistorianReader(db,{actorUserId:user.id,processCode,purpose:'task'});
  check(reader.allowedBatchIds.includes(receiptId));
  const receipt = db.prepare(`SELECT r.* FROM historian_import_batches r
    JOIN users u ON u.id=? AND u.account_kind='human' AND u.is_active=1
      AND coalesce(nullif(trim(u.display_name),''),trim(u.username))=r.source_declared_by
    WHERE r.batch_id=? AND r.process_code=? AND r.status='imported' AND r.imported_by=r.source_declared_by
    AND NOT EXISTS(SELECT 1 FROM historian_import_batches x WHERE x.file_sha256=r.file_sha256 AND x.batch_id<>r.batch_id)`)
    .get(sourceUserId,receiptId,processCode) as Row | undefined;
  check(receipt && text(receipt.file_name) && hex(receipt.file_sha256) && positive(receipt.row_count) &&
    isEngineAdmittedOrigin(receipt.data_origin) && text(receipt.source_declared_by));
  const l = db.prepare('SELECT * FROM data_lineage_records WHERE id=?').get(upstreamId) as Row;
  check(l.version === 1 && l.value_kind === 'OBSERVED' && l.acquisition_source === 'FILE' &&
    l.quality_grade !== 'BLOCKED' && l.source_file_sha256 === receipt.file_sha256 && l.unit === unit &&
    l.source_declared_by === receipt.source_declared_by && l.source_declared_at === receipt.source_declared_at &&
    l.verified_by === null && l.verified_at === null && text(l.timestamp) && text(l.source_record_id));
  const envelope = json(l.original_value_json), raw = envelope.originalValue;
  check(envelope.dataClass === 'LAB_RESULT' && envelope.granularity === 'PER_VALUE' && envelope.pointCount === 1 &&
    Array.isArray(envelope.transformationHistory) && envelope.transformationHistory.length === 0 && object(raw) &&
    !Object.hasOwn(raw,'reboundFrom') && raw.sampledAt === l.timestamp && raw.sampleNo === l.source_record_id &&
    raw.unit === unit && raw.batchNo === batchNo && text(raw.itemName) && text(raw.methodNo) && text(raw.testedAt) &&
    raw.reviewState === l.verification_status && text(raw.reviewStatus) && positive(raw.sourceRow) &&
    typeof raw.value === 'number' && Number.isFinite(raw.value) && JSON.stringify(raw.value) === l.current_value_json);
  // 普通导入兼容模糊文案；此处必须是明确肯定原文，不能把“不合格”“unapproved”当作通过。
  check((raw.reviewState === 'APPROVED' && /^(已批准|已发布|已放行|批准|approved|released)$/i.test(raw.reviewStatus)) ||
    (raw.reviewState === 'VERIFIED' && /^(已审核|审核通过|已复核|合格|通过|reviewed|verified|passed)$/i.test(raw.reviewStatus)));
  const value = raw.value, sourceRow = raw.sourceRow, proof = raw.labEvidenceV1;
  const readingKey = historianReadingKey(fieldCode,l.timestamp);
  const expectedLocator = raw.sourceFormat === 'lims-wide' && positive(raw.sourceCol)
    ? `${receipt.file_name}#R${sourceRow}C${raw.sourceCol}`
    : `${receipt.file_name}#${sourceRow}`;
  check(sourceRow >= 2 && l.source_locator === expectedLocator && l.entity_id === readingKey &&
    object(proof) && Object.keys(proof).length === 13 && proof.sourceRow === sourceRow && proof.sourceUserId === sourceUserId &&
    proof.processCode === processCode && proof.importBatchId === receiptId && proof.fileSha256 === receipt.file_sha256 &&
    proof.fieldCode === fieldCode && proof.readingKey === readingKey && proof.wallSampledAt === l.timestamp);
  const duplicateRowFilter = raw.sourceFormat === 'lims-wide' && positive(raw.sourceCol)
    ? '(source_locator=? OR entity_id=?)'
    : `(source_locator=? OR entity_id=? OR CASE WHEN json_valid(original_value_json)
      THEN json_extract(original_value_json,'$.originalValue.sourceRow') END=?)`;
  const duplicateRowArgs = raw.sourceFormat === 'lims-wide' && positive(raw.sourceCol)
    ? [receiptId,upstreamId,l.source_locator,readingKey]
    : [receiptId,upstreamId,l.source_locator,readingKey,sourceRow];
  check(!db.prepare(`SELECT 1 FROM data_lineage_records WHERE import_batch_id=? AND id<>? AND source_system='LIMS_FILE_EXPORT'
    AND ${duplicateRowFilter}`).get(...duplicateRowArgs));
  const instant = resolveLabEvidenceInstant(proof.rawSampledAt, proof.sourceTimezone ?? undefined);
  const predicted = resolveLabEvidenceInstant(o.created_at), declared = resolveLabEvidenceInstant(l.source_declared_at);
  const written = resolveLabEvidenceInstant(l.created_at);
  check(instant.ok && instant.observedAt === proof.observedAt && instant.offsetMinutes === proof.offsetMinutes &&
    instant.sourceTimezone === proof.sourceTimezone && instant.basis === proof.basis &&
    predicted.ok && declared.ok && written.ok && predicted.observedAt < instant.observedAt &&
    instant.observedAt <= declared.observedAt && declared.observedAt <= written.observedAt &&
    written.observedAt <= new Date().toISOString());
  // 秒键是历史库冻结地址，不依赖当前机器时区重建；UTC 时点只用原时间和明确声明计算。
  const at = wallTimeToEpochSeconds(l.timestamp);
  const frozenOffset = at - Math.floor(Date.parse(instant.observedAt)/1000);
  check(instant.basis === 'DECLARED_ZONE' ? frozenOffset === instant.offsetMinutes*60
    : Math.abs(frozenOffset) <= 14*3600 && frozenOffset % 60 === 0);
  const lag = lagBounds(db,w,fieldCode,o.lag_minutes);
  check(at >= w.start + lag.lo*60 && at <= w.end + lag.hi*60);
  const mapping = checkMapping(db,w,l,sourceUserId,raw.itemName,unit);
  const points = reader.readFieldSeries({fieldCode,start:l.timestamp,end:l.timestamp,pageSize:2}).points;
  const point = points[0];
  check(points.length === 1 && point.fieldCode === fieldCode && point.sampledAt === l.timestamp &&
    point.value === value && point.winnerReceiptId === receiptId && point.sources.length === 1 &&
    point.sources[0].receiptId === receiptId && point.sources[0].currentBindingRevision === mapping.revision &&
    !point.openConflicts.length && !point.correctedWindows.length);
  // 未签时不能已有任何占用；复核只排除本证的唯一格/版本，不能借旁证顶替。
  check(!db.prepare(`SELECT 1 FROM lab_measured_cells WHERE id IS NOT (
        SELECT cell_row_id FROM lab_cell_review_sources WHERE source_version=@signedVersion AND cell_table='lab_measured_cells')
      AND ((task_id=@taskId AND field_code=@fieldCode) OR upstream_id=@upstreamId
        OR observation_id=@observationId OR (receipt_id=@receiptId AND source_row=@sourceRow))
    UNION ALL SELECT 1 FROM lab_cell_reviews WHERE source_version IS NOT @signedVersion
      AND (observation_id=@observationId OR (receipt_id=@receiptId AND source_row=@sourceRow))
    UNION ALL SELECT 1 FROM lab_cell_review_sources WHERE source_version IS NOT @signedVersion
      AND (upstream_id=@upstreamId OR observation_id=@observationId OR (receipt_id=@receiptId AND source_row=@sourceRow))
    UNION ALL SELECT 1 FROM data_usage_links WHERE lineage_id=@upstreamId AND consumer_type='task'
    UNION ALL SELECT 1 FROM data_transformations WHERE input_lineage_id=@upstreamId OR output_lineage_id=@upstreamId
    UNION ALL SELECT 1 FROM prediction_observations WHERE actual_lineage_id=@upstreamId LIMIT 1`)
    .get({taskId,fieldCode,receiptId,sourceRow,upstreamId,observationId,signedVersion:signedVersion ?? null}));
  // 防止同一观测或同一回执来源行重复执行单机自核
  if (!signedVersion) {
    check(!db.prepare(`SELECT 1 FROM audit_logs
      WHERE action_code=? AND json_valid(detail_json)
        AND (json_extract(detail_json,'$.observation_id')=?
          OR (json_extract(detail_json,'$.task_id')=? AND json_extract(detail_json,'$.field_code')=?)
          OR (json_extract(detail_json,'$.receipt_id')=? AND json_extract(detail_json,'$.source_row')=? AND json_extract(detail_json,'$.field_code')=?))
      LIMIT 1`).get(LAB_RECEIPT_SELF_VERIFIED_ACTION, observationId, taskId, fieldCode, receiptId, sourceRow, fieldCode));
  }
  const ref: RegisteredLabReceiptRef = {taskId,observationId,receiptId,fieldCode,readingKey,upstreamId};
  const verificationStatus: LabReceiptVerificationStatus = selfVerify ? 'SELF_VERIFIED' : 'INDEPENDENT_VERIFIED';
  const fact: ResolvedLabReceipt = {...ref,batchId,batchNo,processCode,sourceUserId,sourceRow,value,unit,
    observedAt:instant.observedAt,userId:auth.userId,grantId:auth.grantId,
    verificationStatus,selfVerified:selfVerify,
    alignment:alignmentSnapshot(w,o,instant,l.timestamp,frozenOffset,lag,mapping,l,receipt)};
  const fingerprint = semanticSha256Hex('lab.receipt-review.v2',{fact,task:w.t});
  return { ref,fact,fingerprint };
}

export function resolveRegisteredLabReceipt(db: Db, ref: RegisteredLabReceiptRef): ResolvedLabReceipt {
  check(db.inTransaction && ref && text(ref.fieldCode));
  const { fact } = findReceipt(db,taskWindow(db,ref.taskId),ref.fieldCode,undefined,{allowSingleUserSelfVerify:false});
  check(fact.observationId === ref.observationId && fact.receiptId === ref.receiptId &&
    fact.readingKey === ref.readingKey && fact.upstreamId === ref.upstreamId &&
    fact.verificationStatus === 'INDEPENDENT_VERIFIED');
  return fact;
}

/** 内部只读重建：由已签版本定位，绝非提交入口或签发后补快照。 */
export function recheckSignedLabReceiptInputs(db: Db, sourceVersion: string): ResolvedLabReceipt {
  const user = actor(db);
  check(db.inTransaction && text(sourceVersion));
  // 非交互的复核不触发管理员直通或拒绝审计；先检查原有显式访问，再走同一组实权校验。
  const signed = db.prepare(`SELECT s.task_id,s.field_code,s.batch_id,s.process_code,s.observation_id,
      c.verifier_user_id,c.grant_id FROM lab_receipt_snapshots x
    JOIN lab_cell_reviews c ON c.source_version=x.source_version AND c.fingerprint=x.fingerprint
    JOIN lab_cell_review_sources s ON s.source_version=c.source_version AND s.invalidated=0
      AND s.fingerprint=c.fingerprint AND s.cell_table='lab_measured_cells'
    JOIN production_batches b ON b.id=s.batch_id AND b.process_code=s.process_code
    WHERE x.source_version=? AND c.verifier_user_id=?
      AND (b.created_by_user_id=c.verifier_user_id OR EXISTS (
        SELECT 1 FROM user_access_scopes p WHERE p.user_id=c.verifier_user_id
          AND (p.plant_code IS NULL OR p.plant_code=nullif(trim(b.plant_code),''))
          AND (p.unit_code IS NULL OR p.unit_code=nullif(trim(b.unit_code),''))
          AND (p.process_code IS NULL OR p.process_code=b.process_code)))`).get(sourceVersion,user.id) as Row | undefined;
  check(signed && positive(signed.task_id) && text(signed.field_code) && canProjectTaskName(user,signed.task_id));
  const w = taskWindow(db,signed.task_id,'recheck');
  check(w.batchId === signed.batch_id && w.processCode === signed.process_code);
  const { fact } = findReceipt(db,w,signed.field_code,sourceVersion,{allowSingleUserSelfVerify:false});
  check(fact.observationId === signed.observation_id && fact.grantId === signed.grant_id &&
    fact.verificationStatus === 'INDEPENDENT_VERIFIED' && actor(db) === user);
  return fact;
}

// 票不编码观测或模型，不跨库、账号、重登或写操作。保守使用同连接计数和外连接数据版本，
// 包括改回原值的 ABA；与此无关的并发写也只会要求刷新，不会让旧票获得权限。
interface Ticket {
  db: Db; user: CurrentUser; expires: number; revision: string;
  ref: RegisteredLabReceiptRef; fingerprint: string;
  verificationStatus: LabReceiptVerificationStatus;
}
const sessions = new WeakMap<AbortSignal,Map<string,Ticket>>();
function revision(db: Db): string {
  const { writes } = db.prepare('SELECT total_changes() AS writes').get() as {writes:number};
  return writes+':'+db.pragma('data_version',{simple:true});
}

export function listRegisteredLabReceipts(db: Db, input: { taskId: number }): RegisteredLabReceiptItem[] {
  check(object(input) && Object.keys(input).length === 1 && positive(input.taskId));
  try {
    return db.transaction(() => {
      const w = taskWindow(db,input.taskId);
      const fields = db.prepare('SELECT DISTINCT target_field_code FROM prediction_observations WHERE task_id=? ORDER BY target_field_code')
        .all(w.taskId) as {target_field_code:string}[];
      const approved: ReturnType<typeof findReceipt>[] = [];
      for (const {target_field_code:field} of fields) {
        if (!text(field)) continue;
        try { approved.push(findReceipt(db,w,field,undefined,{allowSingleUserSelfVerify:true})); }
        catch (err) {
          if (!(err instanceof Unavailable) && (err as {errorCode?:string}).errorCode !== 'UNAUTHORIZED') throw err;
        }
      }
      const signal = getSessionEndSignal();
      check(w.user === actor(db));
      const tickets = sessions.get(signal) ?? new Map<string,Ticket>();
      const now = Date.now(), stamp = revision(db);
      for (const [key,t] of tickets) if (t.expires<=now || t.ref.taskId===w.taskId) tickets.delete(key);
      sessions.set(signal,tickets);
      return approved.map(({ref,fact,fingerprint}) => {
        const ticket = randomBytes(32).toString('hex');
        check(!tickets.has(ticket));
        tickets.set(ticket,{ref,fingerprint,db,user:w.user,revision:stamp,expires:now+300_000,verificationStatus:fact.verificationStatus});
        return {receiptId:fact.receiptId,batchNo:fact.batchNo,fieldCode:fact.fieldCode,value:fact.value,
          unit:fact.unit,sampledAtUtc:fact.observedAt,sourceRow:fact.sourceRow,ticket,
          verificationStatus:fact.verificationStatus};
      });
    })();
  } catch (err) {
    if (err instanceof Unavailable || ['ENTITY_ACCESS_DENIED','ENTITY_NOT_FOUND','TASK_INPUTS_FROZEN','UNAUTHORIZED'].includes((err as {errorCode?:string}).errorCode ?? '')) return [];
    throw err;
  }
}

export function verifyRegisteredLabReceipt(db: Db, input: { taskId: number; ticket: string }, write: Writer): LabReceiptVerifyResult {
  check(!db.inTransaction && object(input) && Object.keys(input).length === 2 && positive(input.taskId) && hex(input.ticket));
  const signal = getSessionEndSignal(), tickets = sessions.get(signal), t = tickets?.get(input.ticket);
  check(tickets && t && t.db === db && t.user === actor(db) && t.ref.taskId === input.taskId && t.expires > Date.now());
  tickets.delete(input.ticket);
  return db.transaction(() => {
    check(t.revision === revision(db));
    const {ref,fact,fingerprint} = findReceipt(db,taskWindow(db,input.taskId),t.ref.fieldCode,undefined,{allowSingleUserSelfVerify:true});
    check(t.fingerprint === fingerprint && t.verificationStatus === fact.verificationStatus &&
      t.user === actor(db) && !signal.aborted);

    if (fact.verificationStatus === 'SELF_VERIFIED') {
      // B1-5 单机专家档单人自核：严守与受控档异人核验的物理和语义隔离。
      // 只记录带哈希链的 LAB_RECEIPT_SELF_VERIFIED 审计，绝不写入 lab_measured_cells / lab_cell_reviews 冒充独立核验。
      check(securityProfileForAuthorization() === 'single_user'
        && fact.userId === fact.sourceUserId
        && fact.grantId === SINGLE_USER_SELF_VERIFY_GRANT_ID);
      const verifiedAt = new Date().toISOString();
      check(fact.observedAt <= verifiedAt);
      const sourceVersion = randomUUID();
      const selfVerifyFingerprint = semanticSha256Hex('lab.receipt-self-verify.v1', {
        sourceVersion,
        verifiedAt,
        fact,
      });
      const detail = {
        verification_status: 'SELF_VERIFIED',
        independent_verification: false,
        security_profile: 'single_user',
        version: sourceVersion,
        fingerprint: selfVerifyFingerprint,
        grant_id: SINGLE_USER_SELF_VERIFY_GRANT_ID,
        verifier_user_id: fact.userId,
        source_user_id: fact.sourceUserId,
        task_id: fact.taskId,
        batch_id: fact.batchId,
        batch_no: fact.batchNo,
        process_code: fact.processCode,
        field_code: fact.fieldCode,
        observation_id: fact.observationId,
        lineage_id: fact.upstreamId,
        receipt_id: fact.receiptId,
        source_row: fact.sourceRow,
        reading_key: fact.readingKey,
        actual_value: fact.value,
        unit: fact.unit,
        observed_at: fact.observedAt,
        alignment_hash: fact.alignment.inputHash,
      };
      const audit = auditRepository.writeAuditLog({
        action_code: LAB_RECEIPT_SELF_VERIFIED_ACTION,
        action_target_type: 'analysis_task',
        action_target_id: fact.taskId,
        operator_name: 'user:' + fact.userId,
        created_at: verifiedAt,
        detail_json: JSON.stringify(detail),
      }, db);
      check(positive(audit?.id) && audit.action_code === LAB_RECEIPT_SELF_VERIFIED_ACTION && hex(audit.entry_hash));
      assertRegisteredLabReceiptWindow(db, input.taskId);
      // 原子回读确认：自核审计已落盘、原观测仍未回填、且未向独立异人核验表写入任何伪记录。
      check(db.prepare(`SELECT 1 FROM audit_logs a
        JOIN prediction_observations o ON o.id=@observationId AND o.actual_value IS NULL AND o.actual_lineage_id IS NULL
        WHERE a.id=@auditId AND a.action_code=@actionCode AND a.action_target_type='analysis_task'
          AND a.action_target_id=@taskId AND length(a.entry_hash)=64
          AND json_valid(a.detail_json)
          AND json_extract(a.detail_json,'$.verification_status')='SELF_VERIFIED'
          AND json_extract(a.detail_json,'$.independent_verification')=0
          AND json_extract(a.detail_json,'$.version')=@sourceVersion
          AND json_extract(a.detail_json,'$.verifier_user_id')=@userId
          AND json_extract(a.detail_json,'$.source_user_id')=@sourceUserId
          AND NOT EXISTS (SELECT 1 FROM lab_measured_cells WHERE observation_id=@observationId)
          AND NOT EXISTS (SELECT 1 FROM lab_cell_reviews WHERE observation_id=@observationId)`)
        .get({
          auditId: audit.id,
          actionCode: LAB_RECEIPT_SELF_VERIFIED_ACTION,
          taskId: fact.taskId,
          observationId: fact.observationId,
          sourceVersion,
          userId: fact.userId,
          sourceUserId: fact.sourceUserId,
        }));
      return {
        verified: true as const,
        verificationStatus: 'SELF_VERIFIED' as const,
        selfVerified: true as const,
        independentVerification: false as const,
        sourceVersion,
        auditId: audit.id,
      };
    }

    const result = write(db,ref);
    check(result?.verified === true && !signal.aborted && t.user === actor(db));
    assertRegisteredLabReceiptWindow(db,input.taskId);
    // 不信任单独的回调返回值。只有原子落格、原观测仍未回填且该格证书可回读才成功。
    check(db.prepare(`SELECT 1 FROM lab_measured_cells d
      JOIN lab_cell_reviews c ON c.observation_id=d.observation_id AND c.receipt_id=d.receipt_id AND c.source_row=d.source_row
      JOIN lab_cell_review_sources s ON s.source_version=c.source_version AND s.invalidated=0
        AND s.cell_table='lab_measured_cells' AND s.cell_row_id=d.id AND s.upstream_id=d.upstream_id AND s.fingerprint=c.fingerprint
      JOIN lab_receipt_snapshots x ON x.source_version=c.source_version AND x.fingerprint=c.fingerprint
        AND x.alignment_json=@alignmentJson
      JOIN prediction_observations o ON o.id=d.observation_id AND o.actual_value IS NULL AND o.actual_lineage_id IS NULL
      WHERE d.task_id=@taskId AND d.batch_id=@batchId AND d.process_code=@processCode AND d.field_code=@fieldCode
        AND d.observation_id=@observationId AND d.upstream_id=@upstreamId AND d.receipt_id=@receiptId
        AND d.source_row=@sourceRow AND d.reading_key=@readingKey AND d.actual_value=@value AND d.unit=@unit
        AND d.observed_at=@observedAt AND d.source_user_id=@sourceUserId AND d.recorded_by_user_id=@userId
        AND c.verifier_user_id=@userId AND c.grant_id=@grantId
        AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.action_code='LAB_CELL_REVIEW_VERIFIED'
          AND a.action_target_type='analysis_task' AND a.action_target_id=d.task_id
          AND length(a.entry_hash)=64 AND CASE WHEN json_valid(a.detail_json)
            THEN json_extract(a.detail_json,'$.version') END=c.source_version)`).get({...ref,batchId:fact.batchId,processCode:fact.processCode,
            sourceRow:fact.sourceRow,value:fact.value,unit:fact.unit,observedAt:fact.observedAt,
            sourceUserId:fact.sourceUserId,userId:fact.userId,grantId:fact.grantId,alignmentJson:canonicalJson(fact.alignment)}));
    return {
      verified: true as const,
      verificationStatus: 'INDEPENDENT_VERIFIED' as const,
      selfVerified: false as const,
      independentVerification: true as const,
    };
  }).immediate();
}

/** 只读回查某任务在单机档下已记录的单人自核（SELF_VERIFIED）审计凭证；绝不与独立异人核验混同。 */
export function listSelfVerifiedLabReceipts(db: Db, taskId: number): SelfVerifiedLabReceiptRecord[] {
  check(positive(taskId) && db === getDatabase());
  const rows = db.prepare(`SELECT * FROM audit_logs
    WHERE action_code=? AND action_target_type='analysis_task' AND action_target_id=?
    ORDER BY id ASC`).all(LAB_RECEIPT_SELF_VERIFIED_ACTION, taskId) as AuditLog[];
  const out: SelfVerifiedLabReceiptRecord[] = [];
  for (const row of rows) {
    if (!row.detail_json || !positive(row.id) || !hex(row.prev_hash) || !hex(row.entry_hash)) continue;
    const expectedHash = computeAuditEntryHash(
      row.prev_hash, row.id, row.action_code, row.action_target_type, row.action_target_id,
      row.action_target_uuid, row.operator_name, row.detail_json, row.created_at,
    );
    if (expectedHash !== row.entry_hash) continue;
    let d: Row;
    try { d = json(row.detail_json); } catch { continue; }
    if (d.verification_status !== 'SELF_VERIFIED' || d.independent_verification !== false ||
        d.security_profile !== 'single_user' || !text(d.version) || !hex(d.fingerprint) ||
        !positive(d.verifier_user_id) || !positive(d.source_user_id) ||
        d.verifier_user_id !== d.source_user_id || d.grant_id !== SINGLE_USER_SELF_VERIFY_GRANT_ID ||
        !positive(d.receipt_id) || !positive(d.source_row) || !text(d.batch_id) || !text(d.batch_no) ||
        !text(d.process_code) || !text(d.field_code) || !text(d.observation_id) || !text(d.lineage_id) ||
        !text(d.reading_key) || typeof d.actual_value !== 'number' || !Number.isFinite(d.actual_value) ||
        !text(d.unit) || !text(d.observed_at)) continue;
    out.push({
      auditId: row.id,
      sourceVersion: d.version,
      fingerprint: d.fingerprint,
      verificationStatus: 'SELF_VERIFIED',
      independentVerification: false,
      securityProfile: 'single_user',
      taskId,
      batchId: d.batch_id,
      batchNo: d.batch_no,
      processCode: d.process_code,
      fieldCode: d.field_code,
      observationId: d.observation_id,
      upstreamId: d.lineage_id,
      receiptId: d.receipt_id,
      sourceRow: d.source_row,
      readingKey: d.reading_key,
      value: d.actual_value,
      unit: d.unit,
      observedAt: d.observed_at,
      verifiedAt: row.created_at,
      verifierUserId: d.verifier_user_id,
      sourceUserId: d.source_user_id,
      grantId: d.grant_id,
    });
  }
  return out;
}
