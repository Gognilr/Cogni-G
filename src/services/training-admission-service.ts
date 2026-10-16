/**
 * V6.0 Wave 1 · H2「训练准入 + 数据质量看板」（开发任务清单 §九 H-03 / H-04）。
 *
 * 两件事，都建在 H1（data-quality-gate-service）已落库的 `data_quality_assessments` /
 * `data_quality_events` 之上，**不重算质量、不新建平行真相源**（全局裁定 5）：
 *   ① H-03 训练准入门：按数据等级判定该数据集能否进训练——
 *        A → 放行；B → 专家批准后放行（批准留痕）；C → 禁正式训练（研发训练可）；D → 全禁。
 *   ② H-04 数据质量看板聚合：完整率 / 异常点 / 失效仪表 / 缺失化验 / 批次等级分布。
 *
 * ── 设计红线 ──────────────────────────────────────────────────────────────────
 *  · **不编造等级**：某实体没有任何评估记录 = `UNASSESSED`（"未评估"），不按 A 也不按 D 猜；
 *    正式训练一律先过质量门（工程账≠证据账，全局裁定 1）。
 *  · **批准必须留痕且必须落在既有表**：留痕写 `model_training_candidates.reviewed_by/at/note`
 *    （v42 建表时即为此预留）＋ `audit_logs` 哈希链一条（QW1 仅追加链）。**不新建审批表**
 *    （Wave 1 迁移包 v46 已封板，迁移纪律=每 Wave 一包）。
 *  · **只有 B 可批准**：A 无需批准（批准即噪声）、C/D 不可用批准绕过（否则准入门形同虚设）。
 *  · 纯判定函数 `decideAdmission` 不查库、不取时钟——确定性、可单测。
 *  · 本服务**不训练模型**、不碰 ML 桥；它只回答"这批数据能不能进训练"。
 *
 * ── 批次等级分布的现状说明（非缺陷）─────────────────────────────────────────
 *  `production_batches` 属 Wave 2（迁移 v47/F1）。v46 的质量两表已有可空 `batch_id` 列，
 *  故本服务按 `batch_id` 分组给出分布，未绑定批次的评估归入 `null` 桶（UI 显示"未绑定批次"）。
 *  Wave 2 批次主线落地后本聚合无需改造，只是 batch_id 会开始有值。
 */
import type Database from 'better-sqlite3';
import { correctedWindowsForAdmission } from './rebind-downstream';
import { auditRepository } from '../repositories/audit-repository';

// ─── 准入判定（H-03） ─────────────────────────────────────────────────────────

/** 训练用途：FORMAL=正式训练（产出可晋级模型）；RESEARCH=研发/试验训练（不得晋级）。 */
export type TrainingPurpose = 'FORMAL' | 'RESEARCH';

/** 数据等级：A/B/C/D 来自 H1 评级；UNASSESSED=尚无质量评估记录（不猜等级）。 */
export type AdmissionGrade = 'A' | 'B' | 'C' | 'D' | 'UNASSESSED';

/**
 * 准入结论：
 *  · ALLOWED           —— 放行（本用途可直接训练）
 *  · PENDING_APPROVAL  —— 需专家批准后放行（仅 B + FORMAL）
 *  · RESEARCH_ONLY     —— 只允许研发训练，禁正式训练（C 或 UNASSESSED + FORMAL 请求时的定性）
 *  · BLOCKED           —— 全禁（D）
 */
export type AdmissionDecision = 'ALLOWED' | 'PENDING_APPROVAL' | 'RESEARCH_ONLY' | 'BLOCKED';

export const TRAINING_ADMISSION_RULE_VERSION = 'H2-v1';

export interface AdmissionRuleResult {
  decision: AdmissionDecision;
  /** 是否允许在本用途下真正开跑训练（UI 的按钮可用性只看这一位）。 */
  allowed: boolean;
  /** 一句话结论（三层披露 L1，可直接上屏）。 */
  reason: string;
}

/**
 * 纯判定：给定等级 / 用途 / 是否已获专家批准 → 准入结论。
 *
 * 规则表（H-03 默认规则，逐条对应任务书）：
 * | 等级 | FORMAL 正式训练 | RESEARCH 研发训练 |
 * |------|-----------------|-------------------|
 * | A    | 放行            | 放行              |
 * | B    | 专家批准后放行  | 放行              |
 * | C    | 禁止            | 放行（只作研发）  |
 * | D    | 禁止            | 禁止（全禁）      |
 * | 未评估 | 禁止（先过质量门）| 放行（只作研发）|
 */
export function decideAdmission(
  grade: AdmissionGrade,
  purpose: TrainingPurpose,
  approved: boolean,
): AdmissionRuleResult {
  if (grade === 'D') {
    return { decision: 'BLOCKED', allowed: false, reason: 'D 级数据全面禁止用于训练（存在阻断级质量缺陷）' };
  }
  if (grade === 'A') {
    return { decision: 'ALLOWED', allowed: true, reason: 'A 级数据，准入放行' };
  }
  if (grade === 'B') {
    if (purpose === 'RESEARCH') {
      return { decision: 'ALLOWED', allowed: true, reason: 'B 级数据，研发训练放行（正式训练需专家批准）' };
    }
    return approved
      ? { decision: 'ALLOWED', allowed: true, reason: 'B 级数据已获专家批准，正式训练放行' }
      : { decision: 'PENDING_APPROVAL', allowed: false, reason: 'B 级数据须经专家批准后才能用于正式训练' };
  }
  if (grade === 'C') {
    return purpose === 'RESEARCH'
      ? { decision: 'ALLOWED', allowed: true, reason: 'C 级数据仅可用于研发训练，禁止正式训练' }
      : { decision: 'RESEARCH_ONLY', allowed: false, reason: 'C 级数据禁止用于正式训练（可作研发训练）' };
  }
  // UNASSESSED
  return purpose === 'RESEARCH'
    ? { decision: 'ALLOWED', allowed: true, reason: '数据尚未做质量评估，仅可用于研发训练' }
    : { decision: 'RESEARCH_ONLY', allowed: false, reason: '数据尚未过质量门（无评估记录），正式训练前须先完成数据质量评估' };
}

/** 等级严重度序（取最差用）：A 最好，D 最差；UNASSESSED 介于 C 与 D 之间（未知不等于最坏，但不得优于 C）。 */
const GRADE_RANK: Record<AdmissionGrade, number> = { A: 0, B: 1, C: 2, UNASSESSED: 3, D: 4 };

/** 取一组等级里最差者（空集合 → UNASSESSED）。 */
export function worstGrade(grades: AdmissionGrade[]): AdmissionGrade {
  let worst: AdmissionGrade = 'UNASSESSED';
  let rank = -1;
  for (const g of grades) {
    const r = GRADE_RANK[g] ?? GRADE_RANK.UNASSESSED;
    if (r > rank) { rank = r; worst = g; }
  }
  return worst;
}

// ─── 数据读取（复用 H1 落库结果） ─────────────────────────────────────────────

export interface EntityRef {
  entityType: string;
  entityId: string;
}

export interface EntityGradeRow extends EntityRef {
  /** 生效等级：按**未解决**质量例外重算（V6.7 J22）。 */
  grade: AdmissionGrade;
  /** 评估当时冻结的等级（含已处理例外），留作对照与审计。 */
  storedGrade?: AdmissionGrade;
  gateStatus: string | null;
  overallScore: number | null;
  assessmentId: string | null;
  assessedAt: string | null;
  /** 该评估下未解决的 major/critical 事件数（阻断原因清单的规模）。 */
  blockingEvents: number;
}

function normalizeGrade(raw: unknown): AdmissionGrade {
  const g = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return g === 'A' || g === 'B' || g === 'C' || g === 'D' ? g : 'UNASSESSED';
}

/**
 * V6.7 J22：**等级要按"还没处理掉的例外"算，而不是按评估当时冻结的那个字符串。**
 *
 * H1 的定级函数就是「有 critical→D／有 major→C／有 minor→B／都没有→A」，
 * 而 `data_quality_events` 自带 `resolved / resolved_by / resolved_at` 三列，
 * 批次卡与数据质量域都有「标记已处理」入口（带操作者与审计）。可原先准入只读
 * `data_quality_assessments.grade` 这个快照，于是：
 *   · 真实 DCS 数据必然有 MAD 突跳（工况切换、开停车），必然 major ⇒ 必然 C；
 *   · C 既不能正式训练，也**不在**可专家批准之列（只有 B 可批准）；
 *   · 而把例外逐条处理掉**对准入零影响**——全仓没有任何重评入口。
 * 结果就是首客现场的实况：数据全部导入、质量门全部跑过、例外全部可见，
 * **正式训练依然永久不可达，且没有任何一条路能走出去。**
 *
 * 本函数因此用同一套定级规则、按**未解决**事件重算一遍等级。fail-closed 不变：
 * 没人处理就还是 C/D；处理过的事件本身带处理人与时刻，是可审计的人工判断，
 * 不是系统自己把门放宽。等级只会因"有人处理了例外"变好，绝不会凭空变差。
 */
function gradeFromCounts(counts: { critical: number; major: number; minor: number }): AdmissionGrade {
  if (counts.critical > 0) return 'D';
  if (counts.major > 0) return 'C';
  if (counts.minor > 0) return 'B';
  return 'A';
}

/**
 * 取某实体最新一次质量评估（按 assessed_at 降序，同刻以 rowid 兜底保证确定性）。
 * 无记录返回 null（调用方按 UNASSESSED 处理，不猜等级）。
 */
export function getLatestAssessment(
  database: Database.Database,
  ref: EntityRef,
): EntityGradeRow | null {
  const row = database.prepare(`
    SELECT id, grade, gate_status, overall_score, assessed_at
      FROM data_quality_assessments
     WHERE entity_type = ? AND entity_id = ?
     ORDER BY assessed_at DESC, rowid DESC
     LIMIT 1
  `).get(ref.entityType, ref.entityId) as
    | { id: string; grade: string; gate_status: string | null; overall_score: number | null; assessed_at: string }
    | undefined;
  if (!row) return null;
  const severities = database.prepare(`
    SELECT severity, COUNT(*) AS c FROM data_quality_events
     WHERE assessment_id = ? AND resolved = 0
     GROUP BY severity
  `).all(row.id) as Array<{ severity: string; c: number }>;
  const counts = { critical: 0, major: 0, minor: 0 };
  for (const item of severities) {
    const key = String(item.severity || '').trim().toLowerCase();
    if (key === 'critical' || key === 'major' || key === 'minor') counts[key] += Number(item.c || 0);
  }
  const storedGrade = normalizeGrade(row.grade);
  const unresolvedGrade = gradeFromCounts(counts);
  // 这份评估**总共**有没有例外行（含已处理）。没有就没有可重算的东西：
  // 快照里的等级是按本函数看不见的判据打的（完整率、时标连续性…），
  // 此时把"没有未解决事件"当成 A 等于**凭空放宽**——B 级数据会绕过专家批准直接进正式训练。
  // 这是本函数第一版的真实缺陷：注释写着"不允许把等级变差"，代码却在没有任何事件时把等级变好。
  const totalEvents = Number((database.prepare(
    'SELECT COUNT(*) AS c FROM data_quality_events WHERE assessment_id = ?',
  ).get(row.id) as { c: number }).c || 0);
  // 只允许"处理例外"把等级变好，且只在**确有例外可处理**时才重算：
  //   · 有事件行 → 按未解决的重算；处理过的事件带处理人与时刻，是可审计的人工判断。
  //   · 无事件行 → 原样采信快照，绝不代它判 A。
  // 两种情况下本函数都不会把等级变差（那是 H1 定级的职责，不是准入的）。
  const grade = totalEvents === 0
    ? storedGrade
    : (GRADE_RANK[unresolvedGrade] < GRADE_RANK[storedGrade] ? unresolvedGrade : storedGrade);
  return {
    entityType: ref.entityType,
    entityId: ref.entityId,
    grade,
    storedGrade,
    gateStatus: row.gate_status,
    overallScore: row.overall_score,
    assessmentId: row.id,
    assessedAt: row.assessed_at,
    blockingEvents: counts.critical + counts.major,
  };
}

// ─── 准入评估（库层） ─────────────────────────────────────────────────────────

export interface AdmissionInput {
  /** 工艺码（仅作结果标注与审计上下文；等级只由评估记录决定）。 */
  processCode?: string | null;
  purpose: TrainingPurpose;
  /** 待入训练的实体清单（H1 落库时的 entity_type/entity_id，如 field_series/<field_code>）。 */
  entities: EntityRef[];
  /** 可选：绑定的训练候选行（有则读其批准留痕，B 级凭此放行）。 */
  candidateId?: number | null;
}

export interface AdmissionApprovalInfo {
  candidateId: number | null;
  approved: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  note: string | null;
}

export interface AdmissionResult extends AdmissionRuleResult {
  ruleVersion: string;
  purpose: TrainingPurpose;
  processCode: string | null;
  /** 全数据集判定用的最差等级。 */
  grade: AdmissionGrade;
  /** 逐实体等级明细（三层披露 L3 抽屉的数据源）。 */
  entities: EntityGradeRow[];
  /** 拖低等级的实体（等级 = 最差等级者），UI 直接指名道姓。 */
  worstEntities: EntityGradeRow[];
  /** 未评估实体数（提示"先过质量门"）。 */
  unassessedCount: number;
  approval: AdmissionApprovalInfo;
  /** 阻断原因清单（等级 C/D/未评估的 major/critical 事件摘要，最多 20 条）。 */
  blockers: Array<{ entityId: string; fieldCode: string | null; eventType: string; severity: string; message: string }>;
}

function readApproval(database: Database.Database, candidateId?: number | null): AdmissionApprovalInfo {
  const empty: AdmissionApprovalInfo = { candidateId: candidateId ?? null, approved: false, approvedBy: null, approvedAt: null, note: null };
  if (!candidateId) return empty;
  const row = database.prepare(
    'SELECT reviewed_by, reviewed_at, review_note, status FROM model_training_candidates WHERE id = ?'
  ).get(candidateId) as { reviewed_by: string | null; reviewed_at: string | null; review_note: string | null; status: string } | undefined;
  if (!row) return empty;
  return {
    candidateId,
    // 被驳回的候选不算批准（rejected 明确表达"不放行"）。
    approved: row.status !== 'rejected' && !!row.reviewed_by && !!row.reviewed_at,
    approvedBy: row.reviewed_by,
    approvedAt: row.reviewed_at,
    note: row.review_note,
  };
}

/** 评估一个数据集的训练准入（读库 → 最差等级 → decideAdmission → 原因清单）。 */
export function evaluateTrainingAdmission(
  database: Database.Database,
  input: AdmissionInput,
): AdmissionResult {
  const refs = Array.isArray(input.entities) ? input.entities : [];
  const rows: EntityGradeRow[] = refs.map((ref) => getLatestAssessment(database, ref) ?? {
    entityType: ref.entityType,
    entityId: ref.entityId,
    grade: 'UNASSESSED' as AdmissionGrade,
    storedGrade: 'UNASSESSED' as AdmissionGrade,
    gateStatus: null,
    overallScore: null,
    assessmentId: null,
    assessedAt: null,
    blockingEvents: 0,
  });

  const grade = worstGrade(rows.map((r) => r.grade));
  const approval = readApproval(database, input.candidateId);
  const corrected = correctedWindowsForAdmission(database, refs, input.candidateId);
  const rule = corrected.length
    ? { decision: 'BLOCKED' as AdmissionDecision, allowed: false, reason: '所依据的对应关系已更正，稳态窗须按新数据重新确认后才能训练' }
    : decideAdmission(grade, input.purpose, approval.approved);

  const worstEntities = rows.filter((r) => r.grade === grade);
  const blockers: AdmissionResult['blockers'] = [];
  const evtStmt = database.prepare(`
    SELECT field_code, event_type, severity, message FROM data_quality_events
     WHERE assessment_id = ? AND resolved = 0 AND severity IN ('major','critical')
     ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, rowid
     LIMIT 20
  `);
  for (const r of worstEntities) {
    if (!r.assessmentId || blockers.length >= 20) continue;
    const evts = evtStmt.all(r.assessmentId) as Array<{ field_code: string | null; event_type: string; severity: string; message: string }>;
    for (const e of evts) {
      if (blockers.length >= 20) break;
      blockers.push({ entityId: r.entityId, fieldCode: e.field_code, eventType: e.event_type, severity: e.severity, message: e.message });
    }
  }

  return {
    ...rule,
    ruleVersion: TRAINING_ADMISSION_RULE_VERSION,
    purpose: input.purpose,
    processCode: input.processCode ?? null,
    grade,
    entities: rows,
    worstEntities,
    unassessedCount: rows.filter((r) => r.grade === 'UNASSESSED').length,
    approval,
    blockers,
  };
}

/**
 * 从训练候选行解析待评估实体清单。
 *
 * 约定：`dataset_snapshot_json` 内可带 `entities: [{entityType, entityId}]`（新写入方按此填）；
 * 也兼容 `field_codes: string[]`（按 entity_type='field_series' 展开）。两者都没有 → 空清单，
 * 准入判定得 UNASSESSED（正式训练被拦），**不猜数据**。
 */
export function resolveCandidateEntities(
  database: Database.Database,
  candidateId: number,
): { processCode: string | null; entities: EntityRef[] } {
  const row = database.prepare(
    'SELECT process_code, dataset_snapshot_json FROM model_training_candidates WHERE id = ?'
  ).get(candidateId) as { process_code: string; dataset_snapshot_json: string } | undefined;
  if (!row) throw new Error(`训练候选 #${candidateId} 不存在`);
  let snapshot: unknown = null;
  try { snapshot = JSON.parse(row.dataset_snapshot_json); } catch { snapshot = null; }
  const entities: EntityRef[] = [];
  if (snapshot && typeof snapshot === 'object') {
    const obj = snapshot as Record<string, unknown>;
    if (Array.isArray(obj.entities)) {
      for (const raw of obj.entities) {
        if (!raw || typeof raw !== 'object') continue;
        const e = raw as Record<string, unknown>;
        const type = typeof e.entityType === 'string' ? e.entityType : (typeof e.entity_type === 'string' ? e.entity_type : null);
        const id = typeof e.entityId === 'string' ? e.entityId : (typeof e.entity_id === 'string' ? e.entity_id : null);
        if (type && id) entities.push({ entityType: type, entityId: id });
      }
    }
    if (entities.length === 0 && Array.isArray(obj.field_codes)) {
      for (const fc of obj.field_codes) {
        if (typeof fc === 'string' && fc.trim()) entities.push({ entityType: 'field_series', entityId: fc.trim() });
      }
    }
  }
  return { processCode: row.process_code ?? null, entities };
}

/** 候选口径的准入评估（UI/训练入口的主用法）。 */
export function evaluateCandidateAdmission(
  database: Database.Database,
  candidateId: number,
  purpose: TrainingPurpose,
): AdmissionResult {
  const { processCode, entities } = resolveCandidateEntities(database, candidateId);
  return evaluateTrainingAdmission(database, { processCode, purpose, entities, candidateId });
}

// ─── 训练候选清单（供 UI「选择不输入」下拉，规则 #14②） ───────────────────────

export interface TrainingCandidateRow {
  id: number;
  processCode: string;
  sourceType: string;
  sourceReference: string | null;
  status: string;
  datasetSha256: string;
  createdBy: string;
  createdAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

/** 列出训练候选（默认只列 ready，按创建时间倒序）。 */
export function listTrainingCandidates(
  database: Database.Database,
  opts: { processCode?: string | null; status?: string | null; limit?: number } = {},
): TrainingCandidateRow[] {
  const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
  const status = opts.status === undefined ? 'ready' : opts.status;
  const where: string[] = [];
  const params: Record<string, unknown> = { limit };
  if (opts.processCode && opts.processCode.trim()) { where.push('process_code = @process'); params.process = opts.processCode.trim(); }
  if (status) { where.push('status = @status'); params.status = status; }
  const rows = database.prepare(`
    SELECT id, process_code, source_type, source_reference, status, dataset_sha256,
           created_by_name, created_at, reviewed_by, reviewed_at, review_note
      FROM model_training_candidates
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY created_at DESC, id DESC
     LIMIT @limit
  `).all(params) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    processCode: String(r.process_code ?? ''),
    sourceType: String(r.source_type ?? ''),
    sourceReference: (r.source_reference as string | null) ?? null,
    status: String(r.status ?? ''),
    datasetSha256: String(r.dataset_sha256 ?? ''),
    createdBy: String(r.created_by_name ?? ''),
    createdAt: String(r.created_at ?? ''),
    reviewedBy: (r.reviewed_by as string | null) ?? null,
    reviewedAt: (r.reviewed_at as string | null) ?? null,
    reviewNote: (r.review_note as string | null) ?? null,
  }));
}

// ─── 专家批准（留痕） ─────────────────────────────────────────────────────────

export class AdmissionApprovalError extends Error {
  readonly errorCode: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AdmissionApprovalError';
    this.errorCode = code;
  }
}

export interface ApproveInput {
  candidateId: number;
  /** 批准人（主进程会话身份，绝不取渲染层传参）。 */
  approvedBy: string;
  /** 批准理由（强制：留痕不能只有一个名字）。 */
  note: string;
  /** 落痕时间（ISO）；不传取 new Date()（唯一时钟边界，便于测试注入）。 */
  approvedAt?: string;
}

export interface ApproveResult {
  candidateId: number;
  grade: AdmissionGrade;
  approvedBy: string;
  approvedAt: string;
  note: string;
  /** 批准后重算的准入结论（应为 ALLOWED）。 */
  admission: AdmissionResult;
}

/**
 * 专家批准一个 B 级训练候选用于正式训练。
 *
 * 硬规则（绕不过）：
 *  · 候选必须存在且 status='ready'（已消费/已驳回的不可再批）；
 *  · 重算等级必须恰为 **B**——A 无需批准、C/D/未评估**不可**用批准放行；
 *  · note 必填，写 `model_training_candidates.reviewed_*` 留痕。
 *
 * 单独调用本函数只更新批准事实；正式 IPC 必须走下方
 * `approveTrainingCandidateWithAudit`，把批准与审计哈希链置于同一事务。
 */
export function approveTrainingCandidate(
  database: Database.Database,
  input: ApproveInput,
): ApproveResult {
  const note = (input.note || '').trim();
  if (!note) throw new AdmissionApprovalError('APPROVAL_NOTE_REQUIRED', '批准必须填写理由（留痕要求）');
  const approvedBy = (input.approvedBy || '').trim();
  if (!approvedBy) throw new AdmissionApprovalError('APPROVAL_ACTOR_REQUIRED', '缺少批准人身份');

  const cand = database.prepare(
    'SELECT id, status FROM model_training_candidates WHERE id = ?'
  ).get(input.candidateId) as { id: number; status: string } | undefined;
  if (!cand) throw new AdmissionApprovalError('CANDIDATE_NOT_FOUND', `训练候选 #${input.candidateId} 不存在`);
  if (cand.status !== 'ready') {
    throw new AdmissionApprovalError('CANDIDATE_NOT_READY', `训练候选 #${input.candidateId} 状态为 ${cand.status}，不可批准（仅 ready 可批）`);
  }

  const before = evaluateCandidateAdmission(database, input.candidateId, 'FORMAL');
  if (before.grade === 'A') {
    throw new AdmissionApprovalError('APPROVAL_NOT_NEEDED', 'A 级数据无需专家批准即可正式训练');
  }
  if (before.grade !== 'B') {
    throw new AdmissionApprovalError('APPROVAL_NOT_ALLOWED',
      `数据等级 ${before.grade === 'UNASSESSED' ? '未评估' : before.grade} 不可通过批准放行正式训练（仅 B 级可批准；C/D 与未评估须先修复数据或改走研发训练）`);
  }

  const approvedAt = input.approvedAt ?? new Date().toISOString();
  database.prepare(
    'UPDATE model_training_candidates SET reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?'
  ).run(approvedBy, approvedAt, note, input.candidateId);

  const after = evaluateCandidateAdmission(database, input.candidateId, 'FORMAL');
  return { candidateId: input.candidateId, grade: after.grade, approvedBy, approvedAt, note, admission: after };
}

/** B2-04：批准事实与哈希链审计同一事务提交；审计失败时 reviewed_* 必须回滚。 */
export function approveTrainingCandidateWithAudit(
  database: Database.Database,
  input: ApproveInput,
): { result: ApproveResult; auditId: number } {
  return database.transaction(() => {
    const result = approveTrainingCandidate(database, input);
    const log = auditRepository.writeAuditLog({
      action_code: 'TRAINING_ADMISSION_APPROVED',
      action_target_type: 'model_training_candidate',
      action_target_id: result.candidateId,
      operator_name: result.approvedBy,
      detail_json: JSON.stringify({
        grade: result.grade,
        decision: result.admission.decision,
        rule_version: result.admission.ruleVersion,
        note: result.note,
        approved_at: result.approvedAt,
        entities: result.admission.entities.map((x) => ({
          type: x.entityType, id: x.entityId, grade: x.grade,
        })),
      }),
    });
    return { result, auditId: log.id };
  })();
}

// ─── H-04 数据质量看板聚合 ────────────────────────────────────────────────────

export interface DashboardOptions {
  /** 限定工艺（按 entity_id 命中 field_dictionary.process_code 过滤；不传=全部）。 */
  processCode?: string | null;
  /** 只看该时刻之后的评估（ISO；不传=全部历史）。 */
  since?: string | null;
  /** 明细清单条数上限（失效仪表/缺失化验/异常类型），默认 20。 */
  limit?: number;
}

export interface QualityDashboard {
  /** 参与统计的最新评估条数（每实体只取最新一次）。 */
  assessedEntities: number;
  /** 完整率：最新评估的 completeness_score 均值（0..1；无数据=null，不显示 0 冒充）。 */
  completenessRate: number | null;
  /** 综合分均值（0..1；解释性）。 */
  overallScore: number | null;
  /** 等级分布（含 A/B/C/D，缺席等级为 0）。 */
  gradeDistribution: Record<'A' | 'B' | 'C' | 'D', number>;
  /** 异常点：未解决事件按严重度计数 + 高频类型 Top N。 */
  anomalies: {
    critical: number;
    major: number;
    minor: number;
    info: number;
    topEventTypes: Array<{ eventType: string; count: number; severity: string }>;
  };
  /** 失效仪表：出现卡死/质量码 bad/校准过期/量化异常的字段（人语优先带 field_name）。 */
  failingInstruments: Array<{ fieldCode: string; fieldName: string | null; reasons: string[]; events: number; lastSeenAt: string | null }>;
  /** 缺失化验：化验类字段（有 test_method 的字段）的缺口情况。 */
  missingLab: {
    labFieldsTotal: number;
    /** 从未有过质量评估的化验字段数（＝没上传过化验或未过质量门）。 */
    neverAssessed: number;
    /** 有缺失事件（completeness_*）的化验字段。 */
    withGaps: Array<{ fieldCode: string; fieldName: string | null; events: number }>;
  };
  /** 批次等级分布（batch_id 为 null = 未绑定批次；production_batches 属 Wave 2）。 */
  batchGradeDistribution: Array<{ batchId: string | null; A: number; B: number; C: number; D: number; worstGrade: AdmissionGrade }>;
  /**
   * 本范围内参与统计的实体引用（最多 500 条），供调用方直接喂 evaluateTrainingAdmission
   * 做"本范围数据能不能进训练"的自查；超过 500 时 scopeEntitiesTruncated=true（如实披露，
   * 不静默截断后假装完整）。
   */
  scopeEntities: EntityRef[];
  scopeEntitiesTruncated: boolean;
}

/**
 * V6.7 J27：**质量评估实体 id → field_code 的唯一解析口径**。
 *
 * 同一个"某字段的质量评估"在库里有两种实体形态：
 *   · `field_series` / `<field_code>`                （合成语料生成器写的）
 *   · `import_receipt_field` / `<回执号>#<field_code>`（**生产导入链**写的；首客库 145 条全是这种）
 * 原先看板与缺化验统计都按 `entity_id = field_code` 直接连字典，于是**只要带上工艺范围**，
 * 生产链写的那一整类评估全部落空——首客真机上表现为「数据质量看板一片空白、
 * 判定依据 0 个实体」，而库里 145 条评估好端端地在那儿。
 * （J20 把单工艺现场的工艺范围补上之后这条立刻显形；在那之前工艺范围恒空、从不过滤，所以一直藏着。）
 */
function entityFieldCodeSql(column: string): string {
  return `CASE WHEN instr(${column}, '#') > 0 THEN substr(${column}, instr(${column}, '#') + 1) ELSE ${column} END`;
}
/** 失效仪表判据事件类型 → 人语原因。 */
const INSTRUMENT_FAILURE_REASONS: Record<string, string> = {
  detector_flatline: '信号卡死（连续等值）',
  quality_code_bad: '仪表质量码 bad',
  calibration_expired: '校准已过期',
  detector_quantization_integer: '分辨率不足（整数化）',
  detector_quantization_levels: '分辨率不足（档位过少）',
  unit_mismatch: '单位不一致',
};

/**
 * 看板聚合（H-04）。
 *
 * 「最新评估」= 每个 (entity_type, entity_id) 按 assessed_at 降序取第一条（同刻以 rowid 兜底），
 * 避免历史多次评估重复计数。工艺过滤按 `entity_id` 命中 `field_dictionary.field_code` 解析——
 * 非字段口径的评估（如整任务级）在指定工艺时不计入（此为已知口径，非漏算）。
 */
export function getQualityDashboard(
  database: Database.Database,
  opts: DashboardOptions = {},
): QualityDashboard {
  const limit = Math.max(1, Math.min(200, opts.limit ?? 20));
  const processCode = opts.processCode && opts.processCode.trim() ? opts.processCode.trim() : null;
  const since = opts.since && opts.since.trim() ? opts.since.trim() : null;

  // 最新评估视图（CTE）：ROW_NUMBER 分区取最新一条。
  const latestCte = `
    WITH ranked AS (
      SELECT a.*, ROW_NUMBER() OVER (
               PARTITION BY a.entity_type, a.entity_id
               ORDER BY a.assessed_at DESC, a.rowid DESC
             ) AS rn
        FROM data_quality_assessments a
       WHERE (@since IS NULL OR a.assessed_at >= @since)
    ),
    latest AS (
      SELECT r.* FROM ranked r
       LEFT JOIN field_dictionary fd ON fd.field_code = ${entityFieldCodeSql('r.entity_id')}
       WHERE r.rn = 1
         AND (@process IS NULL OR fd.process_code = @process)
    )`;
  const params = { since, process: processCode };

  const agg = database.prepare(`${latestCte}
    SELECT COUNT(*) AS n,
           AVG(completeness_score) AS completeness,
           AVG(overall_score) AS overall
      FROM latest`).get(params) as { n: number; completeness: number | null; overall: number | null };

  const gradeRows = database.prepare(`${latestCte}
    SELECT grade, COUNT(*) AS c FROM latest GROUP BY grade`).all(params) as Array<{ grade: string; c: number }>;
  const gradeDistribution: Record<'A' | 'B' | 'C' | 'D', number> = { A: 0, B: 0, C: 0, D: 0 };
  for (const r of gradeRows) {
    const g = normalizeGrade(r.grade);
    if (g !== 'UNASSESSED') gradeDistribution[g] += Number(r.c || 0);
  }

  // 异常点：只统计"最新评估"下的未解决事件（历史评估的事件不重复计数）。
  const sevRows = database.prepare(`${latestCte}
    SELECT e.severity, COUNT(*) AS c
      FROM data_quality_events e JOIN latest l ON l.id = e.assessment_id
     WHERE e.resolved = 0
     GROUP BY e.severity`).all(params) as Array<{ severity: string; c: number }>;
  const anomalies: QualityDashboard['anomalies'] = { critical: 0, major: 0, minor: 0, info: 0, topEventTypes: [] };
  for (const r of sevRows) {
    const s = String(r.severity || '').toLowerCase();
    if (s === 'critical' || s === 'major' || s === 'minor' || s === 'info') anomalies[s] += Number(r.c || 0);
  }
  anomalies.topEventTypes = (database.prepare(`${latestCte}
    SELECT e.event_type AS eventType, COUNT(*) AS count,
           MIN(CASE e.severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 WHEN 'minor' THEN 2 ELSE 3 END) AS sevRank
      FROM data_quality_events e JOIN latest l ON l.id = e.assessment_id
     WHERE e.resolved = 0 AND e.severity <> 'info'
     GROUP BY e.event_type
     ORDER BY count DESC, e.event_type
     LIMIT @limit`).all({ ...params, limit }) as Array<{ eventType: string; count: number; sevRank: number }>)
    .map((r) => ({
      eventType: r.eventType,
      count: Number(r.count || 0),
      severity: ['critical', 'major', 'minor', 'info'][Math.max(0, Math.min(3, Number(r.sevRank)))],
    }));

  // 失效仪表：按字段聚合判据事件。
  // 判据类型用命名参数展开（better-sqlite3 禁止命名参数与 ? 位置参数混用）。
  const failTypes = Object.keys(INSTRUMENT_FAILURE_REASONS);
  const failNames = failTypes.map((_, i) => `@ft${i}`).join(',');
  const failParams: Record<string, unknown> = { ...params, limit };
  failTypes.forEach((tp, i) => { failParams[`ft${i}`] = tp; });
  const failRows = database.prepare(`${latestCte}
    SELECT e.field_code AS fieldCode, fd.field_name AS fieldName,
           GROUP_CONCAT(DISTINCT e.event_type) AS types,
           COUNT(*) AS events, MAX(e.created_at) AS lastSeenAt
      FROM data_quality_events e
      JOIN latest l ON l.id = e.assessment_id
      LEFT JOIN field_dictionary fd ON fd.field_code = e.field_code
     WHERE e.resolved = 0 AND e.field_code IS NOT NULL
       AND e.event_type IN (${failNames})
     GROUP BY e.field_code
     ORDER BY events DESC, e.field_code
     LIMIT @limit`).all(failParams) as Array<{
      fieldCode: string; fieldName: string | null; types: string; events: number; lastSeenAt: string | null;
    }>;
  const failingInstruments = failRows.map((r) => ({
    fieldCode: r.fieldCode,
    fieldName: r.fieldName,
    reasons: String(r.types || '').split(',').filter(Boolean).map((tp) => INSTRUMENT_FAILURE_REASONS[tp] || tp),
    events: Number(r.events || 0),
    lastSeenAt: r.lastSeenAt,
  }));

  // 缺失化验：化验类字段 = field_dictionary.test_method 非空（检测标准号已台账化者）。
  // 注意：better-sqlite3 对命名参数要求"SQL 里用到的键必须全给、给了的键必须用到"，
  // 故这两条不含 @since 的语句用独立参数对象，不复用上面的 params。
  const labWhere = processCode ? 'AND fd.process_code = @process' : '';
  const labParams: Record<string, unknown> = processCode ? { process: processCode } : {};
  const labTotal = database.prepare(
    `SELECT COUNT(*) AS c FROM field_dictionary fd WHERE fd.test_method IS NOT NULL AND TRIM(fd.test_method) <> '' ${labWhere}`
  ).get(labParams) as { c: number };
  const labNever = database.prepare(
    `SELECT COUNT(*) AS c FROM field_dictionary fd
      WHERE fd.test_method IS NOT NULL AND TRIM(fd.test_method) <> '' ${labWhere}
        AND NOT EXISTS (SELECT 1 FROM data_quality_assessments a
              WHERE ${entityFieldCodeSql('a.entity_id')} = fd.field_code)`
  ).get(labParams) as { c: number };
  const labGaps = database.prepare(`${latestCte}
    SELECT e.field_code AS fieldCode, fd.field_name AS fieldName, COUNT(*) AS events
      FROM data_quality_events e
      JOIN latest l ON l.id = e.assessment_id
      JOIN field_dictionary fd ON fd.field_code = e.field_code
     WHERE e.resolved = 0
       AND fd.test_method IS NOT NULL AND TRIM(fd.test_method) <> ''
       AND e.event_type LIKE 'completeness%'
     GROUP BY e.field_code
     ORDER BY events DESC, e.field_code
     LIMIT @limit`).all({ ...params, limit }) as Array<{ fieldCode: string; fieldName: string | null; events: number }>;

  // 批次等级分布（batch_id 分组；null = 未绑定批次）。
  const batchRows = database.prepare(`${latestCte}
    SELECT batch_id AS batchId, grade, COUNT(*) AS c FROM latest GROUP BY batch_id, grade`)
    .all(params) as Array<{ batchId: string | null; grade: string; c: number }>;
  const batchMap = new Map<string, { batchId: string | null; A: number; B: number; C: number; D: number }>();
  for (const r of batchRows) {
    const key = r.batchId ?? '\u0000null';
    let row = batchMap.get(key);
    if (!row) { row = { batchId: r.batchId ?? null, A: 0, B: 0, C: 0, D: 0 }; batchMap.set(key, row); }
    const g = normalizeGrade(r.grade);
    if (g !== 'UNASSESSED') row[g] += Number(r.c || 0);
  }
  const batchGradeDistribution = [...batchMap.values()].map((r) => {
    const grades: AdmissionGrade[] = [];
    (['A', 'B', 'C', 'D'] as const).forEach((g) => { if (r[g] > 0) grades.push(g); });
    return { ...r, worstGrade: worstGrade(grades) };
  }).sort((a, b) => {
    if (a.batchId === null) return 1;
    if (b.batchId === null) return -1;
    return a.batchId.localeCompare(b.batchId);
  });

  // 范围内实体引用（供准入自查复用同一口径，避免前端另造一套范围定义）。
  const SCOPE_CAP = 500;
  const scopeRows = database.prepare(`${latestCte}
    SELECT entity_type AS entityType, entity_id AS entityId FROM latest
     ORDER BY entity_type, entity_id
     LIMIT @cap`).all({ ...params, cap: SCOPE_CAP + 1 }) as Array<{ entityType: string; entityId: string }>;
  const scopeEntitiesTruncated = scopeRows.length > SCOPE_CAP;

  return {
    scopeEntities: scopeRows.slice(0, SCOPE_CAP).map((r) => ({ entityType: r.entityType, entityId: r.entityId })),
    scopeEntitiesTruncated,
    assessedEntities: Number(agg.n || 0),
    completenessRate: agg.completeness === null ? null : Number(agg.completeness),
    overallScore: agg.overall === null ? null : Number(agg.overall),
    gradeDistribution,
    anomalies,
    failingInstruments,
    missingLab: {
      labFieldsTotal: Number(labTotal.c || 0),
      neverAssessed: Number(labNever.c || 0),
      withGaps: labGaps.map((r) => ({ fieldCode: r.fieldCode, fieldName: r.fieldName, events: Number(r.events || 0) })),
    },
    batchGradeDistribution,
  };
}
