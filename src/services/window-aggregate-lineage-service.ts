/**
 * V6.4 O64-1 / O64-3：**窗口聚合事实的派生血缘**。
 *
 * 问题（登记原文）：`fillTaskFromWindowStats()` 把过程窗内的**均值**写进任务事实，
 * `sampled_at` 取窗口起点；而 `collectValidatedSnapshotReferencesV2()` 要求每条任务事实
 * 都能找到一条**值、单位、时刻全等**的血缘。只有"窗内恰好一个样本"时均值等于样本值，
 * 两者才自然对得上——而多样本才是现场常态。于是「由已确认批次建任务」在常态下 100% 失败。
 *
 * 处置路线（两条互斥路线中选定的一条）：**给聚合值生成自己的派生血缘**，
 * 而不是放弃 D1「任务已建即证据已冻结」的不变量。理由：放开中间态并不解决问题，
 * 多样本窗口照样永远拿不到有效快照，只是把失败推后；而聚合值去冒充某一条原始观测，
 * 才是"证据"这个词失效的地方。
 *
 * 本模块只做一件事：为已经落库的窗口聚合事实补上一条 `value_kind='CALCULATED'` 的血缘节点，
 * 并用 `data_transformations` 把它连回参与聚合的上游血缘。三条纪律：
 *
 *  ① **不逐点建行**。全局裁定 4 规定时序血缘只到 `import_batch × field_code` 聚合级，
 *    因此上游指向的是导入回执的聚合行，参与聚合的样本数、统计量与窗口边界写在变换的
 *    `parameters_json` 里。O64-1 原文写"上游指向参与聚合的原始样本"，逐样本建行会直接
 *    违反裁定 4，故取"上游=回执聚合行 + 参数记清样本数与窗口"这一等价表达。
 *
 *  ② **不伪造来源**。上游一条都找不到（例如样本是直接写库进来的、从未走过导入回执）时，
 *    派生行照样落库（任务事实客观存在），但核验状态一律 `UNVERIFIED`、不建变换边，
 *    并在返回值里如实报出原因。它随后会被 C1 的 `C1_LINEAGE_UNVERIFIED` 挡住——
 *    这正是应有结果，不是本模块的缺陷。
 *
 *  ③ **核验状态不凭空提升**。原始样本没人逐条核验过，上游行仍是 `UNVERIFIED`，本模块
 *    一个字节都不改它们。派生行能称 `VERIFIED`，凭据是**另一件事**：该生产批次已由具名
 *    操作者在质量门通过后确认锁定（`status='confirmed'` + `locked_by` + `locked_at`），
 *    而这条聚合值就落在那次确认所覆盖的过程窗内。凭据不齐（无批次、未确认、无锁定人、
 *    等级不在 A/B/C）时一律写 `UNVERIFIED`，fail-closed。
 */
import type Database from 'better-sqlite3';
import {
  recordOrigin,
  recordTransformation,
  recordConsumption,
  ProvenanceError,
  WINDOW_AGGREGATE_ENTITY_TYPE,
} from './data-provenance-service';
import type { QualityGrade, VerificationStatus } from './industrial-data-point';

/**
 * 派生血缘节点的实体类型（固定值，供按实体反查）。
 *
 * ⚠ V6.7 J66：真正的定义已移到 `data-provenance-service`——因为那边的
 * `resolveDrilldownEntity` 必须用同一个值把下钻用的合成键（`task_field` 等）解析过来，
 * 而本文件已经依赖 `data-provenance-service`，反向再 import 会成环。
 * 这里只做转出，保持既有调用方（如 `production-evidence-gate-service`）的导入路径不变；
 * **不得**在此另写一份字面量，那正是"53 处各写各的"那类问题的起点。
 */
export { WINDOW_AGGREGATE_ENTITY_TYPE };
/** 变换类型：窗口聚合。 */
export const WINDOW_AGGREGATE_TRANSFORMATION = 'window_aggregate';
/** 消费用途：任务事实的口径来源。 */
export const WINDOW_AGGREGATE_PURPOSE = 'window_aggregate_fact';

/** 任务值表来源（与 C1 的 `readTaskFactCandidates` 的 `source_kind` 同名，便于对照排查）。 */
export type WindowAggregateSourceKind = 'PROCESS' | 'RAW_MATERIAL' | 'PRODUCT_RESULT' | 'STAGE_RESULT';

export interface WindowAggregateFactInput {
  field_code: string;
  unit: string | null;
  /** 落进任务事实的那个值（当前口径为窗口均值）。 */
  value: number;
  /** 落进任务事实的 `sampled_at`；为 null 时用窗口起点（STAGE_RESULT 表没有该列）。 */
  sampled_at: string | null;
  /** 参与聚合的样本数（来自 FieldWindowStats.n）。 */
  sample_count: number;
  source_kind: WindowAggregateSourceKind;
}

export interface WindowAggregateLineageInput {
  taskId: number;
  /** 生产批次 id；historian 自助建任务路径没有批次，传 null。 */
  productionBatchId: string | null;
  window: { start: string; end: string; windowId: number | null };
  /** 上游导入回执 id；为空数组时按字段在全库找回执聚合行。 */
  upstreamImportBatchIds: number[];
  /** Canonical backing receipts per field; conflict-only receipts cannot back an adopted value. */
  upstreamImportBatchIdsByField?: Record<string, number[]>;
  /** 统计量名（当前唯一口径 mean，显式写进变换参数，避免日后换口径无人可查）。 */
  statistic: 'mean';
  performedBy: string | null;
}

export interface WindowAggregateLineageResult {
  recorded: Array<{ field_code: string; lineage_id: string; verification_status: VerificationStatus; upstream: number }>;
  skipped: Array<{ field_code: string; reason: string }>;
}

interface UpstreamRow { id: string; verification_status: string; quality_grade: string; quality_code: string | null }

const GRADE_RANK: Record<string, number> = { A: 0, B: 1, C: 2, BLOCKED: 3 };

function hasTable(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

/**
 * 批次确认凭据：只有"已确认 + 有锁定人 + 有锁定时刻 + 等级可用"四项齐备，
 * 派生聚合值才允许自称 VERIFIED，并把凭据写进 verified_by / verified_at / verification_note。
 */
function resolveBatchAttestation(db: Database.Database, batchId: string | null): {
  status: VerificationStatus;
  grade: QualityGrade | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  note: string | null;
  reason: string | null;
} {
  if (!batchId) {
    return { status: 'UNVERIFIED', grade: null, verifiedBy: null, verifiedAt: null, note: null,
      reason: '本次落表不属于任何生产批次（无确认锁定行为可作为核验凭据）' };
  }
  const row = db.prepare(
    'SELECT id,status,locked_at,locked_by,data_quality_grade FROM production_batches WHERE id=?',
  ).get(batchId) as { id: string; status: string | null; locked_at: string | null; locked_by: string | null; data_quality_grade: string | null } | undefined;
  if (!row) {
    return { status: 'UNVERIFIED', grade: null, verifiedBy: null, verifiedAt: null, note: null,
      reason: `生产批次 ${batchId} 不存在` };
  }
  const confirmed = String(row.status || '').toLowerCase() === 'confirmed';
  const grade = row.data_quality_grade && GRADE_RANK[row.data_quality_grade] !== undefined
    ? (row.data_quality_grade as QualityGrade) : null;
  if (!confirmed || !row.locked_at || !row.locked_by) {
    return { status: 'UNVERIFIED', grade, verifiedBy: null, verifiedAt: null, note: null,
      reason: `生产批次 ${batchId} 未确认锁定（status=${row.status ?? '-'}、locked_by=${row.locked_by ?? '-'}）` };
  }
  if (!grade || grade === 'BLOCKED') {
    return { status: 'UNVERIFIED', grade: grade ?? null, verifiedBy: null, verifiedAt: null, note: null,
      reason: `生产批次 ${batchId} 的质量等级为 ${row.data_quality_grade ?? '未评估'}，不足以作为核验凭据` };
  }
  return {
    status: 'VERIFIED', grade, verifiedBy: row.locked_by, verifiedAt: row.locked_at,
    note: `生产批次 ${batchId} 已于 ${row.locked_at} 由 ${row.locked_by} 在质量门通过后确认锁定；`
      + '本行为该批次过程窗内的聚合值，核验凭据是这次批次确认，不代表逐条原始样本被人工核验过。',
    reason: null,
  };
}

/**
 * 上游 = 「该窗内这个字段已登记的全部来源」，两类各按自己的粒度取，取并集：
 *   · 时序数据走**导入回执聚合行**（`entity_type='import_batch'`）——全局裁定 4 规定的粒度，不逐点找；
 *   · 化验值等**逐值级**来源（LIMS / 化验单，裁定 4 明确为 PER_VALUE）走落在窗内的逐值行。
 * 只认回执行会让化验字段永远"无上游"→ 恒 UNVERIFIED → 快照恒阻断（`test:v61-q3-full-chain`
 * 正是在 `q3_yield` 上踩到这一点）。派生行自身一律排除，否则会把上一次聚合当成这次的上游。
 */
function findUpstream(
  db: Database.Database,
  fieldCode: string,
  importBatchIds: number[],
  window: { start: string; end: string },
  strictReceipts = false,
): UpstreamRow[] {
  if (strictReceipts && !importBatchIds.length) return [];
  const rows: UpstreamRow[] = [];
  const seen = new Set<string>();
  const push = (list: UpstreamRow[]) => {
    for (const row of list) if (!seen.has(row.id)) { seen.add(row.id); rows.push(row); }
  };
  if (importBatchIds.length > 0) {
    const marks = importBatchIds.map(() => '?').join(',');
    push(db.prepare(
      `SELECT id,verification_status,quality_grade,quality_code FROM data_lineage_records
        WHERE field_code=? AND entity_type='import_batch' AND import_batch_id IN (${marks})
        ORDER BY created_at,id`,
    ).all(fieldCode, ...importBatchIds) as UpstreamRow[]);
  } else {
    push(db.prepare(
      `SELECT id,verification_status,quality_grade,quality_code FROM data_lineage_records
        WHERE field_code=? AND entity_type='import_batch' ORDER BY created_at,id`,
    ).all(fieldCode) as UpstreamRow[]);
  }
  push(db.prepare(
    `SELECT id,verification_status,quality_grade,quality_code FROM data_lineage_records
      WHERE field_code=? AND entity_type NOT IN ('import_batch', ?)
        AND timestamp IS NOT NULL AND timestamp >= ? AND timestamp <= ?
        ${strictReceipts ? `AND import_batch_id IN (${importBatchIds.map(() => '?').join(',')})` : ''}
      ORDER BY created_at,id`,
  ).all(fieldCode, WINDOW_AGGREGATE_ENTITY_TYPE, window.start, window.end, ...(strictReceipts ? importBatchIds : [])) as UpstreamRow[]);
  return rows;
}

/** 派生行等级取「批次等级」与「上游最差等级」中更差的那个：聚合不会让数据变得更可信。 */
function worstGrade(batchGrade: QualityGrade | null, upstream: UpstreamRow[]): QualityGrade {
  const candidates: string[] = [];
  if (batchGrade) candidates.push(batchGrade);
  for (const row of upstream) if (GRADE_RANK[row.quality_grade] !== undefined) candidates.push(row.quality_grade);
  if (candidates.length === 0) return 'BLOCKED';
  candidates.sort((a, b) => (GRADE_RANK[b] ?? 99) - (GRADE_RANK[a] ?? 99));
  return candidates[0] as QualityGrade;
}

/**
 * 为一批窗口聚合事实补派生血缘。**必须在写任务事实的同一个事务里调用**——
 * 事实已落库而血缘没落库，就是 D1 明令禁止的那种中间态，只不过换了个位置。
 */
export function recordWindowAggregateLineage(
  db: Database.Database,
  facts: WindowAggregateFactInput[],
  input: WindowAggregateLineageInput,
): WindowAggregateLineageResult {
  const result: WindowAggregateLineageResult = { recorded: [], skipped: [] };
  if (facts.length === 0) return result;
  // 血缘三张表任缺其一就整体跳过并如实回报：老库升级链上可能还没走到 v46。
  for (const table of ['data_lineage_records', 'data_transformations', 'data_usage_links']) {
    if (!hasTable(db, table)) {
      for (const fact of facts) result.skipped.push({ field_code: fact.field_code, reason: `本库尚未建 ${table}` });
      return result;
    }
  }
  const dictHit = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?');
  const attestation = resolveBatchAttestation(db, input.productionBatchId);
  const existingStmt = db.prepare(
    'SELECT id FROM data_lineage_records WHERE entity_type=? AND entity_id=?',
  );

  for (const fact of facts) {
    const fieldCode = String(fact.field_code || '').trim();
    if (!fieldCode) { result.skipped.push({ field_code: String(fact.field_code), reason: 'field_code 为空' }); continue; }
    if (!dictHit.get(fieldCode)) {
      // 字典外没有这个码时血缘写入必被 FK 拒绝，提前给人话原因（与导入侧同口径）。
      result.skipped.push({ field_code: fieldCode, reason: '字段字典中不存在该 field_code，血缘无法挂靠' });
      continue;
    }
    if (!Number.isFinite(fact.value)) {
      result.skipped.push({ field_code: fieldCode, reason: '聚合值不是有限数，拒绝为其编造血缘' });
      continue;
    }
    const entityId = `${input.taskId}:${fact.source_kind}:${fieldCode}`;
    if (existingStmt.get(WINDOW_AGGREGATE_ENTITY_TYPE, entityId)) {
      // 同一任务同一来源同一字段只有一条派生行；重复调用不再叠加，避免 C1_LINEAGE_AMBIGUOUS。
      result.skipped.push({ field_code: fieldCode, reason: '该任务该字段的派生血缘已存在，未重复登记' });
      continue;
    }
    const receiptIds = input.upstreamImportBatchIdsByField?.[fieldCode] ?? input.upstreamImportBatchIds;
    const upstream = findUpstream(db, fieldCode, receiptIds, input.window, input.upstreamImportBatchIdsByField !== undefined);
    // 上游一条都没有 ⇒ 这份数据从未走过导入回执，没有可追溯来源，不许自称已核验。
    // 注意：上游行本身是否 VERIFIED **不参与**这里的判定——全仓库没有任何路径会把导入回执行
    // 从 UNVERIFIED 提升上来（逐条原始样本确实没人核验过），若要求上游已核验，等于把这条
    // 产品主路径重新钉死成不可达。派生行的凭据是批次确认这件事，见文件头纪律 ③。
    const status: VerificationStatus = upstream.length === 0 ? 'UNVERIFIED' : attestation.status;
    const timestamp = fact.sampled_at || input.window.start;
    const qualityCodes = new Set(upstream.map(row => row.quality_code || '').filter(Boolean));
    try {
      const record = recordOrigin({
        dataClass: 'DERIVED',
        entityType: WINDOW_AGGREGATE_ENTITY_TYPE,
        entityId,
        fieldCode,
        valueKind: 'CALCULATED',
        acquisitionSource: 'INTERNAL',
        verificationStatus: status,
        qualityGrade: worstGrade(attestation.grade, upstream),
        qualityCode: qualityCodes.size === 1 ? [...qualityCodes][0] : null,
        value: fact.value,
        unit: fact.unit,
        timestamp,
        batchId: input.productionBatchId,
        verifiedBy: status === 'VERIFIED' ? attestation.verifiedBy : null,
        verifiedAt: status === 'VERIFIED' ? attestation.verifiedAt : null,
        verificationNote: status === 'VERIFIED' ? attestation.note : null,
        sourceSystem: 'WINDOW_AGGREGATE',
      }, db);

      if (upstream.length > 0) {
        recordTransformation({
          inputLineageIds: upstream.map(row => row.id),
          outputLineageId: record.id,
          transformationType: WINDOW_AGGREGATE_TRANSFORMATION,
          parameters: {
            statistic: input.statistic,
            sample_count: fact.sample_count,
            window_start: input.window.start,
            window_end: input.window.end,
            steady_window_id: input.window.windowId,
            source_table: 'historian_field_readings',
            source_receipt_ids: receiptIds,
            // 逐样本不建血缘行是全局裁定 4 的要求；样本数与窗口边界在此留痕，
            // 需要逐点复核时按 (field_code, window) 经统一字段读口即可复算。
            granularity_note: 'upstream=import_batch×field_code aggregate rows (global ruling 4)',
          },
          performedBy: input.performedBy,
        }, db);
      }
      recordConsumption({
        lineageIds: [record.id],
        consumerType: 'task',
        consumerId: String(input.taskId),
        purpose: WINDOW_AGGREGATE_PURPOSE,
      }, db);

      result.recorded.push({ field_code: fieldCode, lineage_id: record.id, verification_status: status, upstream: upstream.length });
      if (status !== 'VERIFIED') {
        result.skipped.push({
          field_code: fieldCode,
          reason: upstream.length === 0
            ? '该字段没有导入回执血缘（样本可能是直接写库的），派生行按 UNVERIFIED 落库'
            : `${attestation.reason || '批次确认凭据不足'}，派生行按 UNVERIFIED 落库`,
        });
      }
    } catch (error) {
      const message = error instanceof ProvenanceError ? error.message : String((error as Error).message || error);
      result.skipped.push({ field_code: fieldCode, reason: message });
    }
  }
  return result;
}

/** 仅测试与排查用：确认某任务某字段的派生血缘存在且能连回上游。 */
export function describeWindowAggregateLineage(
  db: Database.Database,
  taskId: number,
  fieldCode: string,
): Array<{ lineage_id: string; value_kind: string; verification_status: string; timestamp: string | null; unit: string | null; batch_id: string | null; upstream_ids: string[] }> {
  const rows = db.prepare(
    `SELECT id,value_kind,verification_status,timestamp,unit,batch_id FROM data_lineage_records
      WHERE entity_type=? AND field_code=? AND entity_id LIKE ? ORDER BY created_at,id`,
  ).all(WINDOW_AGGREGATE_ENTITY_TYPE, fieldCode, `${taskId}:%`) as Array<{
    id: string; value_kind: string; verification_status: string; timestamp: string | null; unit: string | null; batch_id: string | null;
  }>;
  return rows.map(({ id, ...row }) => ({
    lineage_id: id,
    ...row,
    upstream_ids: (db.prepare('SELECT input_lineage_id FROM data_transformations WHERE output_lineage_id=? ORDER BY id')
      .all(id) as Array<{ input_lineage_id: string }>).map(edge => edge.input_lineage_id),
  }));
}
