/**
 * V6.1 M6 · 统一正式训练准入。
 *
 * 被测缺陷（读源码实测确认，非文档转述）：四条训练入口里只有反馈闭环
 * （recommendation-effectiveness-service）会生成 `model_training_candidates`；
 * 任务归档训练（ipc/ml.ts trainFromArchived）、Excel 训练（ipc/ml-training.ts
 * trainFromExcel）、稳态窗入池与化验配对（historian-import-service）三条都是
 * **直接调 ML**——不冻结数据集、不过 `evaluateCandidateAdmission`、不写
 * `model_training_runs` 收据。而 `model_training_runs` 在运行期**全仓无人写入**
 * （只有 v42 迁移回填过），model-registry-service 却拿它当"训练证据"发模型资格：
 * 于是"有训练证据"这件事在新数据上根本不成立。
 *
 * 本模块是四条入口共用的唯一正式训练闸门，顺序不可换：
 *   ① 冻结 candidate（数据集快照 + sha256 定版）
 *   ② evaluateCandidateAdmission(purpose) —— C/D/未评估、未批准 B 级一律阻断
 *   ③ 数据集哈希漂移校验 —— 快照被改而 sha 没变（或反之）即阻断
 *   ④ 原子消费 candidate（`WHERE status='ready'` 单语句，重复点击只可能成功一次）
 *   ⑤ 写 `model_training_runs` 收据 + 审计（与 ①～④ 同一事务）
 *   ⑥ 事务提交后才调 ML —— 跨进程调用不能进事务，收据先落地才谈得上可追溯
 *
 * 研发/实验训练（RESEARCH）明确隔离：**不消费** candidate（同一数据集可反复试跑），
 * 收据永远停在 `status='candidate'` 且 `training_config_json.purpose='RESEARCH'`，
 * 因此 model-registry-service 的 `status='validated'` 前置永远不成立——
 * 实验训练产不出可晋级模型，这正是"实验训练明确隔离"的机器含义。
 */
import { createHash } from 'crypto';
import type Database from 'better-sqlite3';
import { auditRepository } from '../repositories/audit-repository';
import { AuditActionCode } from '../shared/enums/audit';
import { classifyWindowFeatureKey } from '../shared/ml/window-feature-schema';
import {
  evaluateCandidateAdmission,
  type AdmissionResult,
  type EntityRef,
  type TrainingPurpose,
} from './training-admission-service';

/** 数据集来源种类。库内 `source_type` 只有三档枚举，精确来源记在此键与 `source_reference`。 */
export type TrainingSourceKind =
  | 'task_archive'       // 已归档任务特征（ipc/ml.ts trainFromArchived）
  | 'excel_dataset'      // 外部 Excel 训练集（ipc/ml-training.ts trainFromExcel）
  | 'steady_window'      // 稳态窗入池（historian confirmWindows('ml_pool')）
  | 'label_pairing';     // 化验标签配对（historian pairLabelsWithFeatures(commit)）

/** 库内 `model_training_candidates.source_type` CHECK 只认这三档，不为 M6 改表。 */
const SOURCE_TYPE_BY_KIND: Record<TrainingSourceKind, 'FEEDBACK' | 'IMPORTED_DATASET' | 'MANUAL_SELECTION'> = {
  task_archive: 'MANUAL_SELECTION',
  excel_dataset: 'IMPORTED_DATASET',
  steady_window: 'MANUAL_SELECTION',
  label_pairing: 'MANUAL_SELECTION',
};

/**
 * 训练台账的来源标记不是质量等级：`IMPORTED` 仍需经过 H1/准入，
 * `LEGACY_EXISTING` 也不能被误当成合成数据。这里统一做最小规范化，
 * 避免新的训练入口因漏传来源而静默落成空值或使用不一致的默认值。
 */
export const LEGACY_TRAINING_DATA_ORIGIN = 'LEGACY_EXISTING';

export function normalizeTrainingDataOrigin(value: unknown): string {
  const origin = String(value ?? '').trim();
  return origin || LEGACY_TRAINING_DATA_ORIGIN;
}

/** 合并一批样本/窗口的来源；混合来源如实标为 MIXED，不猜单一来源。 */
export function mergeTrainingDataOrigins(values: ReadonlyArray<unknown>): string {
  const origins = [...new Set(values
    .map(value => String(value ?? '').trim())
    .filter(Boolean))];
  if (origins.length === 0) return LEGACY_TRAINING_DATA_ORIGIN;
  return origins.length === 1 ? origins[0] : 'MIXED';
}

/**
 * Z1 D1 装机实测（2026-09-29）：任务的来源导入回执 = 生产批次血缘推出的回执 ∪ 导入交接关联的回执。
 *
 * 训练样本原先只从「生产批次 → data_usage_links(production_batch_task_context) → 血缘 → 回执」推回执，
 * 要求任务绑定生产批次。V6.8 R2 已拍板导入改为批次事后关联：从文件导入建 / 挂的任务
 * **不带 production_batch_id**，回执关联记在 B5 的 `task_import_handoff_links`。
 * 样本于是没有回执 → 准入实体退回 `field_series` → 等级恒「未评估」→
 * V6.8 主推的「文件导入 → 建任务 → 反馈 → 正式训练」永远过不了准入
 * （装机提示：「数据尚未过质量门（无评估记录）」——而该回执的 29 个字段早已逐条评估）。
 * 质量评估实体是 `<回执号>#<字段>`，回执号即交接关联的 batch_id，口径一致。
 */
export function importReceiptIdsForTask(db: Database.Database, taskId: number, fromBatchLineage: ReadonlyArray<number>): number[] {
  const ids = new Set<number>(fromBatchLineage.filter(id => Number.isSafeInteger(id) && id > 0));
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_import_handoff_links'").get();
  if (hasTable) {
    const rows = db.prepare('SELECT DISTINCT batch_id FROM task_import_handoff_links WHERE task_id=?').all(taskId) as Array<{ batch_id: number }>;
    for (const row of rows) if (Number.isSafeInteger(Number(row.batch_id)) && Number(row.batch_id) > 0) ids.add(Number(row.batch_id));
  }
  return [...ids].sort((a, b) => a - b);
}

/**
 * 把训练特征列名归约成"可被质量门评估的实体清单"。
 *
 * 必须做这一步：训练特征里混着派生列（`__std`/`__rate`/`__cyc_*`）和标量上下文键
 * （`dq_flag_count` 等），它们**不是测点序列**，H1 从不为它们出质量评估。
 * 直接把特征列名当实体喂给准入门，等级会恒为"未评估"——**所有正式训练都被挡死**，
 * 而表面看只是"数据没过质量门"，极难归因。这里按 M9 的 winfeat 注册表还原基字段，
 * 去重排序；标量字面键归约为 null，如实丢弃。
 */
export function assessableEntitiesForFeatureKeys(
  db: Database.Database,
  keys: string[],
  /**
   * V6.7 J21：本数据集实际来自哪些导入回执。给了就按「回执 × 字段」找质量评估，
   * 因为 H1 在生产链上就是按这个粒度落库的（`import_receipt_field` / `<回执>#<字段>`）。
   */
  importReceiptIds?: ReadonlyArray<number | string | null | undefined>,
): EntityRef[] {
  const base = new Set<string>();
  for (const key of keys) {
    if (typeof key !== 'string' || !key.trim() || key.startsWith('_')) continue;
    const { field } = classifyWindowFeatureKey(key.trim());
    if (field) base.add(field);
  }
  if (base.size === 0) return [];
  // 必须再过一遍字段字典：训练样本里还混着 `regime_index` 这类分层元数据键，
  // 它们既不是注册后缀也不是标量字面键，归类会落到"基字段"上，从而变成
  // 一个字典里根本不存在的幻影测点——等级恒为未评估，正式训练被永久挡死。
  // 只有真实存在的 field_code 才是质量门评估过的实体。
  const rows = db.prepare(
    `SELECT field_code FROM field_dictionary WHERE field_code IN (${[...base].map(() => '?').join(',')})`
  ).all(...base) as Array<{ field_code: string }>;
  const fields = rows.map(r => r.field_code).sort();

  // ── V6.7 J21：实体身份必须和质量门落库时用的那一个对上 ──────────────────────
  //
  // 生产导入链（historian-import-service）为每个回执的每个字段写一条 H1 评估，
  // 实体是 `import_receipt_field` / `<batch_id>#<field_code>`。而这里原先**无条件**
  // 返回 `field_series/<field_code>` —— 全仓库没有任何生产路径写过这种实体，
  // 唯一写它的是合成语料生成器（seed-factory 的 `ensureTrainingQualityAssessments`，
  // 注释里写得很清楚："H2 正式训练准入读取 field_series 实体；导入服务本身按回执字段保存"）。
  //
  // 于是随包语料的库里门是喂饱的，而**真实客户的库里等级恒为"未评估"**：
  // 首客真机点「确认为训练样本」，拿到的是
  //   「数据尚未过质量门（无评估记录），正式训练前须先完成数据质量评估」
  // ——而质量门早就跑完了，145 个实体逐条有等级。提示让用户去做他已经做过的事，
  // 且界面上没有任何能产出 field_series 评估的入口。
  //
  // 修法不是在导入时多写一份 field_series 快照（那就是"同一事实两处各写一份，
  // 迟早分家"，K12/J14 都栽在这上面），而是**让准入按数据集真正的来源回执去查**：
  // 训练用的是哪几份回执的数据，就看那几份回执的评估。
  // 查不到评估的字段仍退回 `field_series`（保持 UNASSESSED、fail-closed），
  // 不因为"找不到"就放行。
  const receipts = Array.from(new Set((importReceiptIds || [])
    .map(id => (id === null || id === undefined ? '' : String(id).trim()))
    .filter(id => id !== '')));
  if (receipts.length === 0) {
    return fields.map(fc => ({ entityType: 'field_series', entityId: fc }));
  }
  const ids = fields.flatMap(fc => receipts.map(receipt => `${receipt}#${fc}`));
  const existing = new Set<string>();
  const CHUNK = 400;   // 远低于 SQLite 的 32766 变量上限，回执 × 字段再多也不会撞墙
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const slice = ids.slice(offset, offset + CHUNK);
    const found = db.prepare(
      `SELECT DISTINCT entity_id FROM data_quality_assessments
        WHERE entity_type='import_receipt_field' AND entity_id IN (${slice.map(() => '?').join(',')})`
    ).all(...slice) as Array<{ entity_id: string }>;
    for (const row of found) existing.add(row.entity_id);
  }
  const out: EntityRef[] = [];
  for (const fc of fields) {
    const hits = receipts.map(receipt => `${receipt}#${fc}`).filter(id => existing.has(id));
    if (hits.length === 0) {
      out.push({ entityType: 'field_series', entityId: fc });   // 没评过就是没评过
      continue;
    }
    for (const id of hits) out.push({ entityType: 'import_receipt_field', entityId: id });
  }
  return out;
}

export interface FreezeCandidateInput {
  processCode: string;
  sourceKind: TrainingSourceKind;
  /** 人可读的来源定位（如 `excel:<文件sha256>`、`steady_window:12,13`）。 */
  sourceReference: string;
  /** 参与质量准入判定的实体清单（H1 落库口径，如 field_series/<field_code>）。 */
  entities: EntityRef[];
  /** 数据集规模与身份证据（样本数、特征/标签列、窗口/批次 ID 等），进快照并参与哈希。 */
  facts: Record<string, unknown>;
  createdBy: string;
  /** 数据集实际来源；不传表示存量来源不明，明确落 LEGACY_EXISTING。 */
  dataOrigin?: string | null;
}

export interface FrozenCandidate {
  candidateId: number;
  datasetSha256: string;
  snapshotJson: string;
  /** true = 同一工艺同一数据集此前已冻结过，复用既有候选（不重复建版）。 */
  reused: boolean;
  status: string;
}

export class TrainingAdmissionBlockedError extends Error {
  readonly code = 'TRAINING_ADMISSION_BLOCKED';
  readonly decision: string;
  readonly grade: string;
  readonly candidateId: number;
  constructor(message: string, candidateId: number, decision: string, grade: string) {
    super(message);
    this.name = 'TrainingAdmissionBlockedError';
    this.candidateId = candidateId;
    this.decision = decision;
    this.grade = grade;
  }
}

/** 判定任意异常是否为训练准入阻断（跨模块不依赖 instanceof）。 */
export function isTrainingAdmissionBlocked(error: unknown): boolean {
  return !!error && typeof error === 'object'
    && (error as { code?: string }).code === 'TRAINING_ADMISSION_BLOCKED';
}

// ─── 快照规范化与哈希 ─────────────────────────────────────────────────────────

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

function sortKeysDeep(v: JsonValue): JsonValue {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v !== null && typeof v === 'object') {
    const out: { [k: string]: JsonValue } = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeysDeep((v as { [k: string]: JsonValue })[k]);
    return out;
  }
  return v;
}

/**
 * 数据集快照规范化：对象键递归字典序、数组保序。
 * 数组保序是有意的——特征列顺序、窗口 ID 顺序本身就是数据集身份的一部分，
 * 调用方若希望顺序无关必须自己先排序，本模块不替它决定什么算"同一数据集"。
 */
export function canonicalizeDatasetSnapshot(snapshot: Record<string, unknown>): string {
  return JSON.stringify(sortKeysDeep(snapshot as JsonValue));
}

export function datasetSha256(canonicalJson: string): string {
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

// ─── ① 冻结候选 ──────────────────────────────────────────────────────────────

/**
 * 冻结数据集为不可变 candidate。同工艺同哈希已存在时**复用**既有行
 * （`UNIQUE(process_code, dataset_sha256)`），不重复建版也不改既有行的快照——
 * 快照一旦定版就不许原地改，那正是哈希漂移的来源。
 */
export function freezeTrainingCandidate(
  db: Database.Database,
  input: FreezeCandidateInput,
): FrozenCandidate {
  const processCode = (input.processCode || '').trim();
  if (!processCode) throw new Error('冻结训练候选必须指定工艺');
  const createdBy = (input.createdBy || '').trim();
  if (!createdBy) throw new Error('冻结训练候选必须带操作者身份');
  const dataOrigin = normalizeTrainingDataOrigin(input.dataOrigin);

  const snapshot: Record<string, unknown> = {
    source_kind: input.sourceKind,
    source_reference: input.sourceReference,
    process_code: processCode,
    entities: (input.entities || []).map(e => ({ entityType: e.entityType, entityId: e.entityId })),
    facts: input.facts || {},
    data_origin: dataOrigin,
  };
  const snapshotJson = canonicalizeDatasetSnapshot(snapshot);
  const sha = datasetSha256(snapshotJson);

  return db.transaction(() => {
    const existing = db.prepare(
      'SELECT id, status FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?'
    ).get(processCode, sha) as { id: number; status: string } | undefined;
    if (existing) {
      return { candidateId: existing.id, datasetSha256: sha, snapshotJson, reused: true, status: existing.status };
    }
    const now = new Date().toISOString();
    const id = Number(db.prepare(`INSERT INTO model_training_candidates
      (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256,
       status, created_by_name, created_at, data_origin)
      VALUES (?,?,?,?,?,'ready',?,?,?)`).run(
      processCode, SOURCE_TYPE_BY_KIND[input.sourceKind], input.sourceReference,
      snapshotJson, sha, createdBy, now, dataOrigin,
    ).lastInsertRowid);
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.TRAINING_CANDIDATE_FROZEN,
      action_target_type: 'model_training_candidate',
      action_target_id: id,
      operator_name: createdBy,
      detail_json: JSON.stringify({
        process_code: processCode, source_kind: input.sourceKind,
        source_reference: input.sourceReference, dataset_sha256: sha,
        entity_count: (input.entities || []).length, data_origin: dataOrigin,
      }),
    });
    return { candidateId: id, datasetSha256: sha, snapshotJson, reused: false, status: 'ready' };
  })();
}

// ─── ②～⑤ 准入 → 消费 → 收据 ────────────────────────────────────────────────

export interface StartRunInput {
  candidateId: number;
  purpose: TrainingPurpose;
  actorName: string;
  actorUserId?: number | null;
  /** 训练配置（特征/标签列、验证策略等），落 `training_config_json` 供复现。 */
  trainingConfig?: Record<string, unknown>;
}

export interface StartedTrainingRun {
  runId: number;
  /** 贯穿 ML 调用、审计与后续注册的同一 ID。 */
  trainingRunId: string;
  candidateId: number;
  purpose: TrainingPurpose;
  processCode: string;
  datasetSha256: string;
  admission: AdmissionResult;
  /** FORMAL 才消费候选；RESEARCH 不消费（同一数据集可反复试跑）。 */
  candidateConsumed: boolean;
}

function newTrainingRunId(): string {
  return `run-${Date.now().toString(36)}-${createHash('sha256')
    .update(`${process.pid}:${Math.random()}:${Date.now()}`).digest('hex').slice(0, 12)}`;
}

/**
 * 正式/研发训练闸门。整段在一个事务里：准入不过、哈希漂移或候选被并发消费时
 * 什么都不留（除阻断审计另起事务写）；通过时候选消费与收据同生共死。
 *
 * ⚠ 本函数**不调 ML**。跨进程调用不能进事务；调用方必须在本函数返回后再调，
 * 并在结束时调 `finishTrainingRun` 写回结果。
 */
export function startTrainingRun(
  db: Database.Database,
  input: StartRunInput,
): StartedTrainingRun {
  const actorName = (input.actorName || '').trim();
  if (!actorName) throw new Error('训练运行必须带操作者身份');
  const purpose: TrainingPurpose = input.purpose === 'RESEARCH' ? 'RESEARCH' : 'FORMAL';

  const blockAndThrow = (candidateId: number, decision: string, grade: string, reason: string): never => {
    // 阻断审计独立于主事务：主事务要整体回滚，但"有人试图在不合格数据上训练"
    // 这件事必须留下来——否则阻断本身不可审计。
    try {
      auditRepository.writeAuditLog({
        action_code: AuditActionCode.TRAINING_RUN_BLOCKED,
        action_target_type: 'model_training_candidate',
        action_target_id: candidateId,
        operator_name: actorName,
        detail_json: JSON.stringify({ purpose, decision, grade, reason }),
      });
    } catch { /* 审计失败不得掩盖阻断本身 */ }
    throw new TrainingAdmissionBlockedError(reason, candidateId, decision, grade);
  };

  let blocked: { candidateId: number; decision: string; grade: string; reason: string } | null = null;
  const started = db.transaction((): StartedTrainingRun | null => {
    const cand = db.prepare(`SELECT id, process_code, dataset_snapshot_json, dataset_sha256, status, data_origin
      FROM model_training_candidates WHERE id=?`).get(input.candidateId) as {
        id: number; process_code: string; dataset_snapshot_json: string; dataset_sha256: string; status: string;
        data_origin: string | null;
      } | undefined;
    if (!cand) throw new Error(`训练候选 #${input.candidateId} 不存在`);

    // ③ 哈希漂移：快照被原地改过（或哈希被改过）→ 这份"证据"已不可信，阻断。
    const recomputed = datasetSha256(cand.dataset_snapshot_json);
    if (recomputed !== cand.dataset_sha256) {
      blocked = { candidateId: cand.id, decision: 'BLOCKED', grade: 'UNKNOWN',
        reason: `训练候选 #${cand.id} 数据集哈希漂移（库内 ${cand.dataset_sha256}，重算 ${recomputed}）：快照定版后被改动，不得据此训练` };
      return null;
    }

    // ② 质量准入
    const admission = evaluateCandidateAdmission(db, input.candidateId, purpose);
    if (!admission.allowed) {
      blocked = { candidateId: cand.id, decision: admission.decision, grade: admission.grade, reason: admission.reason };
      return null;
    }

    // ④ 原子消费（仅 FORMAL）。单语句带 status 前置条件，重复点击只可能成功一次。
    // Z1 D1 装机实测：同一数据集正式训练成功一次后即永久不可再训——上一份收据若因缺陷注册不了
    // （如漏声明特征 / 目标列），缺陷修好后也只能换数据，等于把绕过步骤交给用户。
    // 现允许「有意重训」：候选已消费、已有一次成功完成（validated）的运行、且**没有进行中的运行**
    // （status='candidate' 且未 finished）时可再次开跑。双击仍只成功一次——第一次点击在同一事务里
    // 已插入进行中的收据，第二次看见它照样被拒；已驳回的候选一律不放。
    const retrain = purpose === 'FORMAL' && cand.status === 'consumed';
    let consumed = false;
    if (purpose === 'FORMAL') {
      const res = db.prepare(`UPDATE model_training_candidates SET status='consumed' WHERE id=? AND (status='ready' OR (
          status='consumed'
          AND NOT EXISTS (SELECT 1 FROM model_training_runs WHERE candidate_id=? AND status='candidate' AND finished_at IS NULL)
          AND EXISTS (SELECT 1 FROM model_training_runs WHERE candidate_id=? AND status='validated')))`)
        .run(input.candidateId, input.candidateId, input.candidateId);
      if (res.changes !== 1) {
        blocked = { candidateId: cand.id, decision: 'CANDIDATE_NOT_READY', grade: admission.grade,
          reason: `训练候选 #${cand.id} 状态为 ${cand.status}，不可用于正式训练（已被消费或已驳回）` };
        return null;
      }
      consumed = true;
    } else if (cand.status !== 'ready') {
      blocked = { candidateId: cand.id, decision: 'CANDIDATE_NOT_READY', grade: admission.grade,
        reason: `训练候选 #${cand.id} 状态为 ${cand.status}，不可再用于训练` };
      return null;
    }

    // ⑤ 收据 + 审计
    const trainingRunId = newTrainingRunId();
    const now = new Date().toISOString();
    const config = { ...(input.trainingConfig || {}), purpose, admission_rule_version: admission.ruleVersion,
      admission_grade: admission.grade, admission_decision: admission.decision };
    const runId = Number(db.prepare(`INSERT INTO model_training_runs
      (candidate_id, process_code, source_type, source_reference, training_run_id, training_config_json,
       dataset_snapshot_json, dataset_sha256, training_metrics_json, validation_json, artifact_paths_json,
       status, created_by_user_id, created_by_name, created_at, started_at, data_origin)
      VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,'{}','{}','[]','candidate',?,?,?,?,?)`).run(
      input.candidateId, cand.process_code, `candidate:${input.candidateId}`, trainingRunId,
      JSON.stringify(config), cand.dataset_snapshot_json, cand.dataset_sha256,
      input.actorUserId ?? null, actorName, now, now, normalizeTrainingDataOrigin(cand.data_origin),
    ).lastInsertRowid);
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.TRAINING_RUN_STARTED,
      action_target_type: 'model_training_run',
      action_target_id: runId,
      operator_name: actorName,
      detail_json: JSON.stringify({
        training_run_id: trainingRunId, candidate_id: input.candidateId, purpose,
        process_code: cand.process_code, dataset_sha256: cand.dataset_sha256,
        data_origin: normalizeTrainingDataOrigin(cand.data_origin),
        admission_grade: admission.grade, admission_decision: admission.decision,
        candidate_consumed: consumed,
        retrain_of_consumed_candidate: retrain,
      }),
    });
    return { runId, trainingRunId, candidateId: input.candidateId, purpose,
      processCode: cand.process_code, datasetSha256: cand.dataset_sha256, admission, candidateConsumed: consumed };
  })();

  if (!started) {
    const b = blocked as unknown as { candidateId: number; decision: string; grade: string; reason: string };
    return blockAndThrow(b.candidateId, b.decision, b.grade, b.reason);
  }
  return started;
}

// ─── ⑥ 收尾 ──────────────────────────────────────────────────────────────────

export interface FinishRunInput {
  runId: number;
  ok: boolean;
  metrics?: Record<string, unknown>;
  validation?: Record<string, unknown>;
  /**
   * 训练制品清单。历史上落的是**字符串数组**，而模型注册读的是带 snapshot_path /
   * artifact_paths 的**对象**（V6.7 J36 实测：形状对不上，注册永远断在制品收据）。
   * 两种都允许写入，注册闸只认对象形状——旧数组不会被误判成合规证据。
   */
  artifactPaths?: string[] | Record<string, unknown>;
  failureReason?: string | null;
  actorName: string;
}

export interface FinishedTrainingRun {
  runId: number;
  status: 'validated' | 'failed' | 'candidate';
  /** 失败时候选是否已释放回 ready（否则同一数据集因 UNIQUE 约束将永久不可重训）。 */
  candidateReleased: boolean;
}

/**
 * 写回训练结果。
 *
 * 两条不显然但必须的规则：
 *  · **RESEARCH 永不 validated**：收据停在 `candidate`，model-registry-service 的
 *    `status='validated'` 前置因此永远不成立——实验训练产不出可晋级模型。
 *  · **FORMAL 失败必须把候选放回 ready**：候选表是 `UNIQUE(process_code, dataset_sha256)`，
 *    同一数据集重新冻结只会拿回这一行；若失败后仍停在 consumed，这份数据集将
 *    **永久不可重训**。消费是为了防同一份数据被重复训练，不是为了惩罚一次失败。
 */
/**
 * V6.7 J35：把**已经做过的数据集验证**如实写成收据。
 *
 * 模型注册要求 `validation_json.passed === true` 且其 `dataset_sha256` 与收据上的一致
 * ——即"验过，而且验的就是这一份数据"。可这个形状在 `src/` 下**一次都没产出过**：
 * 数据接入链写 `{}`，归档训练写 `{ mode }`，只有测试夹具手工造过它。
 * 于是注册门一直绿（夹具喂饱了它），而**三条真实训练入口没有一条能注册成功**。
 *
 * 这里不替任何人签字：`passed` 的依据是**这份数据集真的过了训练准入闸**
 * （等级 + 决策 + 必要时的专家批准，全部有审计），依据本身一并写进收据。
 * `dataset_sha256` **从收据行里读**而不是让调用方另算一个——两处各算各的迟早分家，
 * 而注册闸比的就是这两个值相等。
 */
/**
 * V6.7 J36：把训练结果摆成**模型注册要的那个形状**。
 *
 * 注册闸读的是 `metrics.status[目标]`（逐目标指标）与 `metrics.version`（版本收据 + 工件路径）。
 * 可产品三条入口写的都是**平铺** metrics（侧车返回什么就落什么），
 * `src/` 下没有任何地方产出过 status/version 这两层 —— 于是注册永远断在
 * 「训练收据缺少可验证的目标指标」。这个形状此前**只有测试夹具造过**（同 J35）。
 *
 * Q209：/train_status 只表示工艺当前状态，可能已被下一轮覆盖。它可用于发现
 * 口径冲突，但不能给正式回执提供任何目标值。双证、目标声明与工件仅采纳
 * trainingVersionFor 对本轮返回的同一份归档。缺证时只留非指标型诊断信息。
 */
export function registrableMetrics(input: {
  targetMetrics: Record<string, unknown>;
  version?: Awaited<ReturnType<import('./ml-bridge-service').MLBridgeService['trainingVersionFor']>>;
  trainingRunId: string;
  sampleCount: number;
}): { metrics: Record<string, unknown>; artifactPaths: Record<string, unknown> | null } {
  const ver = input.version;
  const diagnostics: Record<string, unknown> = {};
  const present = (s: unknown): s is string => typeof s === 'string' && !!s && s.trim() === s;
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const own = (v: object, key: string) => Object.prototype.hasOwnProperty.call(v, key);
  const flat = input.targetMetrics || {};
  for (const key of ['added', 'total', 'sample_count']) {
    if (flat[key] === null || count(flat[key])) diagnostics[key] = flat[key];
  }
  if (present(flat.snapshot_id)) diagnostics.snapshot_id = flat.snapshot_id;
  const refused = { metrics: diagnostics, artifactPaths: null };
  if (!ver || !present(input.trainingRunId) || ver.training_run_id !== input.trainingRunId
      || !count(ver.version_id) || !ver.version_id || !count(ver.sample_count) || !ver.sample_count
      || !count(ver.target_count) || !ver.target_count || !present(ver.process_code)) return refused;

  const { model_generation: generation, metrics, interval_calibration: intervals,
    validation_mode: mode, artifacts: art } = ver;
  if (!generation || generation.contract_version !== 2 || generation.generation_id !== input.trainingRunId
      || generation.process_code !== ver.process_code || !count(generation.schema_revision)
      || !present(generation.schema_hash) || !/^[a-f0-9]{64}$/.test(generation.schema_hash)
      || !['random_kfold', 'group_batch', 'time_rolling', 'time_rolling_batch'].includes(mode)
      || !art || !present(art.snapshot_path) || !present(art.model_meta) || !present(art.scaler)
      || !Array.isArray(art.models) || art.models.length !== ver.target_count || !Array.from(art.models).every(present)
      || !record(metrics) || !record(intervals) || Object.keys(metrics).length !== ver.target_count
      || Object.keys(intervals).length !== ver.target_count) return refused;

  // Preserve the old count, reserved-key and split conflict guards. Never copy these unbound values.
  const reported = Object.entries(flat).filter(([, value]) => record(value) && own(value, 'r2'));
  if (reported.length !== ver.target_count || reported.some(([key, value]) => !own(metrics, key)
      || !record(value) || !Number.isFinite(value.r2)
      || (value.validation_mode !== undefined && value.validation_mode !== mode))) return refused;
  for (const [key, metric] of Object.entries(metrics)) {
    const interval = intervals[key];
    if (!present(key) || ['status', 'version', '__proto__'].includes(key)
        || !record(metric) || !Number.isFinite(metric.r2) || metric.validation_mode !== mode
        || !own(intervals, key) || !record(interval) || interval.split_mode !== mode
        || !count(interval.calibration_n) || !count(interval.evaluation_n)) return refused;
    const coverage = interval.empirical_coverage;
    if (interval.calibrated === true) {
      if (interval.status !== 'available' || typeof coverage !== 'number' || !Number.isFinite(coverage)
          || coverage < 0 || coverage > 1) return refused;
    } else if (interval.calibrated !== false || interval.status !== 'unavailable' || coverage !== null) {
      return refused;
    }
  }

  const artifactPaths = { snapshot_path: art.snapshot_path,
    artifact_paths: { model_meta: art.model_meta, scaler: art.scaler, models: art.models } };
  return {
    metrics: {
      ...diagnostics, ...metrics, status: metrics,
      version: {
        version_id: ver.version_id, training_run_id: ver.training_run_id, process_code: ver.process_code,
        validation_mode: mode, sample_count: ver.sample_count, target_count: ver.target_count,
        model_generation: generation, interval_calibration: intervals, ...artifactPaths,
      },
    },
    artifactPaths,
  };
}
export function datasetValidationReceipt(
  db: Database.Database,
  runId: number,
  admission?: { grade?: string | null; decision?: string | null } | null,
): Record<string, unknown> {
  const row = db.prepare('SELECT dataset_sha256, candidate_id FROM model_training_runs WHERE id = ?')
    .get(runId) as { dataset_sha256: string | null; candidate_id: number | null } | undefined;
  const sha = row && typeof row.dataset_sha256 === "string" ? row.dataset_sha256.trim() : "";
  // 哈希取不到就如实交白卷：注册闸会据此阻断，好过写一个对不上的收据把它蒙混过去。
  if (!sha) {
    return { receipt_type: 'dataset_validation', passed: false,
      reason: '训练收据上没有数据集哈希，无法出具数据集验证收据' };
  }
  return {
    receipt_type: 'dataset_validation',
    passed: true,
    dataset_sha256: sha,
    // 依据写清楚：它不是一句空口的 passed，而是"过了训练准入闸"这件有审计的事。
    basis: 'training_admission',
    candidate_id: row?.candidate_id ?? null,
    admission_grade: admission?.grade ?? null,
    admission_decision: admission?.decision ?? null,
    verified_at: new Date().toISOString(),
  };
}
export function finishTrainingRun(
  db: Database.Database,
  input: FinishRunInput,
): FinishedTrainingRun {
  return db.transaction((): FinishedTrainingRun => {
    const run = db.prepare(`SELECT id, candidate_id, training_run_id, training_config_json, status
      FROM model_training_runs WHERE id=?`).get(input.runId) as {
        id: number; candidate_id: number | null; training_run_id: string;
        training_config_json: string | null; status: string;
      } | undefined;
    if (!run) throw new Error(`训练运行 #${input.runId} 不存在`);
    let purpose: TrainingPurpose = 'FORMAL';
    try {
      const cfg = JSON.parse(run.training_config_json || '{}') as { purpose?: string };
      if (cfg.purpose === 'RESEARCH') purpose = 'RESEARCH';
    } catch { /* 配置不可解析时按 FORMAL 从严处理 */ }

    const status: FinishedTrainingRun['status'] = input.ok
      ? (purpose === 'FORMAL' ? 'validated' : 'candidate')
      : 'failed';
    const now = new Date().toISOString();
    db.prepare(`UPDATE model_training_runs
      SET status=?, training_metrics_json=?, validation_json=?, artifact_paths_json=?,
          failure_reason=?, finished_at=?
      WHERE id=?`).run(
      status,
      JSON.stringify(input.metrics || {}),
      JSON.stringify(input.validation || {}),
      JSON.stringify(input.artifactPaths ?? []),
      input.ok ? null : ((input.failureReason || '训练失败').slice(0, 2000)),
      now, input.runId,
    );
    let candidateReleased = false;
    if (!input.ok && purpose === 'FORMAL' && run.candidate_id) {
      const res = db.prepare("UPDATE model_training_candidates SET status='ready' WHERE id=? AND status='consumed'")
        .run(run.candidate_id);
      candidateReleased = res.changes === 1;
    }
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.TRAINING_RUN_FINISHED,
      action_target_type: 'model_training_run',
      action_target_id: input.runId,
      operator_name: (input.actorName || '').trim() || '系统',
      detail_json: JSON.stringify({
        training_run_id: run.training_run_id, purpose, status,
        failure_reason: input.ok ? null : (input.failureReason || '训练失败'),
        candidate_released: candidateReleased,
      }),
    });
    return { runId: input.runId, status, candidateReleased };
  })();
}

// ─── 组合用法：一次训练的完整闸门 ────────────────────────────────────────────

export interface GatedTrainingInput extends FreezeCandidateInput {
  purpose: TrainingPurpose;
  actorUserId?: number | null;
  trainingConfig?: Record<string, unknown>;
}

/**
 * 四条入口的统一用法：冻结 → 准入 → 消费 → 收据 → （调用方执行 ML）→ 写回。
 * 返回已开跑的收据；调用方拿 `trainingRunId` 调 ML，无论成败都必须调 `finishTrainingRun`。
 */
export function openGatedTrainingRun(
  db: Database.Database,
  input: GatedTrainingInput,
): { candidate: FrozenCandidate; run: StartedTrainingRun } {
  const candidate = freezeTrainingCandidate(db, input);
  const run = startTrainingRun(db, {
    candidateId: candidate.candidateId,
    purpose: input.purpose,
    actorName: input.createdBy,
    actorUserId: input.actorUserId ?? null,
    trainingConfig: input.trainingConfig,
  });
  return { candidate, run };
}
