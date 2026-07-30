/**
 * V6.1 M7：生产批次「受控范围最差质量等级」的唯一聚合口径。
 *
 * 三个读路径（批次组装缺失项、批次确认抄录、批次卡展示）此前各写各的 SQL，
 * M7 首轮把同一段内联 SQL 复制了两份、测试里又抄了第三份——测试因此无法证伪服务层。
 * 本模块是该口径的单一实现，服务层与专项测试都必须经此函数。
 *
 * 「受控范围」= 该生产批次自身的质量评估 ∪ 其工艺窗所溯源的导入回执上的逐字段评估。
 *   生产批次 ← batch_process_windows ← steady_state_windows.batch_id（导入回执 ID）。
 *   导入时还不存在生产批次，故导入链的评估只能挂在回执上，必须经此血缘join 才能纳入批次口径。
 *
 * 「最差」只在**每个实体的当前评估**之间取：同一实体（回执某字段 / 批次某次评估）多次评估时
 * 只取最新一条。否则一次 D 级评估会被永久保留在聚合里，整改后重评为 A 也解除不了阻断。
 */
import type Database from 'better-sqlite3';

/** A 最好、D 最差；未识别等级按比 D 更差处理，但如实回报原值，不伪装成「未评估」。 */
const GRADE_RANK: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };
const UNKNOWN_GRADE_RANK = 4;

export const UNASSESSED = 'UNASSESSED';

export interface BatchQualitySummary {
  /** 受控范围内「当前有效」的评估条数（同实体多次评估只计最新一条）。 */
  assessmentCount: number;
  /** 受控范围最差等级；无任何评估时为 `UNASSESSED`。 */
  worstGrade: string;
  /** 最差等级那条评估的门结论；无评估时为 null。 */
  worstGateStatus: string | null;
  /** 受控范围内是否存在当前评估为 BLOCKED 的门。 */
  hasBlockedGate: boolean;
  /** 该生产批次未解决的 critical 质量事件数。 */
  unresolvedCriticalEvents: number;
  /** 参与聚合的导入回执 ID（证据可解释性：让界面/日志能说清"最差等级来自哪些回执"）。 */
  scopeReceiptIds: number[];
}

/** 该生产批次工艺窗所溯源的导入回执集合。 */
export function resolveScopeReceiptIds(db: Database.Database, productionBatchId: string): number[] {
  const rows = db.prepare(
    `SELECT DISTINCT ssw.batch_id AS receipt_id
       FROM batch_process_windows bpw
       JOIN steady_state_windows ssw ON ssw.window_id = bpw.steady_state_window_id
      WHERE bpw.batch_id = ? AND ssw.batch_id IS NOT NULL`
  ).all(productionBatchId) as Array<{ receipt_id: number }>;
  return rows.map(r => r.receipt_id);
}

export function computeBatchQualitySummary(
  db: Database.Database,
  productionBatchId: string,
): BatchQualitySummary {
  const scopeReceiptIds = resolveScopeReceiptIds(db, productionBatchId);

  // 逐字段评估的 entity_id 形如 `<回执ID>#<字段码>`；按 '#' 前缀归属回执。
  const receiptClause = scopeReceiptIds.length > 0
    ? ` OR (a.entity_type = 'import_receipt_field'
            AND instr(a.entity_id, '#') > 0
            AND substr(a.entity_id, 1, instr(a.entity_id, '#') - 1) IN (${scopeReceiptIds.map(() => '?').join(',')}))`
    : '';

  // 每个实体只保留最新一条评估，再在这些当前评估之间取最差。
  const current = db.prepare(
    `SELECT grade, gate_status FROM (
       SELECT a.grade AS grade, a.gate_status AS gate_status,
              ROW_NUMBER() OVER (
                PARTITION BY a.entity_type, a.entity_id
                ORDER BY a.assessed_at DESC, a.id DESC
              ) AS rn
         FROM data_quality_assessments a
        WHERE a.batch_id = ?${receiptClause}
     ) WHERE rn = 1`
  ).all(productionBatchId, ...scopeReceiptIds.map(String)) as Array<{ grade: string; gate_status: string }>;

  let worstGrade = UNASSESSED;
  let worstGateStatus: string | null = null;
  let worstRank = -1;
  let hasBlockedGate = false;
  for (const row of current) {
    const rank = GRADE_RANK[row.grade] ?? UNKNOWN_GRADE_RANK;
    if (rank > worstRank) { worstRank = rank; worstGrade = row.grade; worstGateStatus = row.gate_status ?? null; }
    if (row.gate_status === 'BLOCKED') hasBlockedGate = true;
  }

  const unresolvedCriticalEvents = (db.prepare(
    `SELECT COUNT(*) AS n FROM data_quality_events
      WHERE batch_id = ? AND severity = 'critical' AND resolved = 0`
  ).get(productionBatchId) as { n: number }).n;

  return {
    assessmentCount: current.length,
    worstGrade,
    worstGateStatus,
    hasBlockedGate,
    unresolvedCriticalEvents,
    scopeReceiptIds,
  };
}

/** 等级是否达到阻断确认的程度（D 或未识别等级）。 */
export function isBlockingGrade(grade: string): boolean {
  return grade !== UNASSESSED && (GRADE_RANK[grade] ?? UNKNOWN_GRADE_RANK) >= GRADE_RANK.D;
}

/** 可抄录到 `production_batches.data_quality_grade` 的等级；未评估或未识别等级返回 null。 */
export function persistableGrade(grade: string): string | null {
  return GRADE_RANK[grade] !== undefined ? grade : null;
}
