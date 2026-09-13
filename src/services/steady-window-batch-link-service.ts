/**
 * V6.1 Q3 · 稳态窗 → 生产批次的落库链接（全链 E2E 暴露的断链修复）。
 *
 * 背景（源码实测，不是推测）：`batch_process_windows.steady_state_window_id` 在本仓库里
 * 此前**只有一个写入点**——受控模板 05 的 `handover-batch-ingestion-repository`，而那里
 * 该列被硬编码写 NULL。全仓没有任何 UPDATE 把它改成非空。于是下游四个消费者
 * 全部恒空：
 *   · `historian-import-service.pairLabelsWithFeatures`（`production_batch_count` 恒为 0
 *     → 每条化验标签都落 unpaired，"化验时滞配对入池"在生产上从未成功过）；
 *   · `pipeline-state-service`（三表 JOIN 取不到关联生产批次，第六步永远不完成）；
 *   · `batch-quality-summary.resolveScopeReceiptIds`（批次质量摘要溯不到回执）；
 *   · `ml-readiness-service`（窗证据恒空，就绪度被系统性低估）。
 *
 * 本模块补上那个写入点，规则**只用包含关系，不猜**：
 *   稳态窗 [s,e] 与同工艺生产批次的 `production_cycle` 窗 [S,E] 满足 S ≤ s 且 e ≤ E 才算归属。
 *   仅重叠不算——横跨两个生产周期的窗不属于其中任何一个，把它记到某一批上就是编造归属。
 * 命中 0 个 → `NO_MATCH`；命中 ≥2 个不同批次 → `AMBIGUOUS`，两者都**不写库**。
 * 这正是下游 `production_batch_count !== 1` 已经在防的批次泄漏，在源头同口径 fail-closed。
 *
 * 幂等：链接行 id 由窗 ID 派生（`steady-link:<window_id>`），重复调用复用同一行。
 */
import type Database from 'better-sqlite3';

export type SteadyWindowLinkStatus = 'LINKED' | 'NO_MATCH' | 'AMBIGUOUS' | 'ALREADY_LINKED';

export interface SteadyWindowLinkResult {
  windowId: number;
  status: SteadyWindowLinkStatus;
  /** 仅 LINKED/ALREADY_LINKED 有值。 */
  productionBatchId: string | null;
  /** 仅 LINKED/ALREADY_LINKED 有值：写入的 `batch_process_windows.id`。 */
  processWindowId: string | null;
  /** 仅 AMBIGUOUS 有值：命中的候选批次（供操作员消歧，不做自动选择）。 */
  candidateBatchIds: string[];
}

export const STEADY_LINK_METHOD = 'STEADY_WINDOW_CONTAINMENT';

/** 链接行主键：由窗 ID 派生，保证同一个稳态窗最多一行，重复确认不重复建行。 */
export function steadyLinkWindowId(windowId: number): string {
  return `steady-link:${windowId}`;
}

interface SteadyWindowRow {
  window_id: number;
  win_start: string;
  win_end: string;
  process_code: string | null;
}

interface CycleWindowRow {
  batch_id: string;
  window_start: string;
  window_end: string;
}

/**
 * 把一个稳态窗链接到唯一包含它的生产批次工艺窗。
 *
 * 调用方应在确认稳态窗的同一事务内调用，保证"确认成功但链接丢失"不可能发生。
 * 本函数不抛业务异常（歧义/无匹配都是正常的操作员待办），只在入参非法时抛。
 */
export function linkSteadyWindowToProductionBatch(
  db: Database.Database,
  windowId: number,
): SteadyWindowLinkResult {
  if (!Number.isSafeInteger(windowId) || windowId <= 0) {
    throw new Error(`稳态窗 ID 非法：${String(windowId)}`);
  }
  const empty: SteadyWindowLinkResult = {
    windowId, status: 'NO_MATCH', productionBatchId: null, processWindowId: null, candidateBatchIds: [],
  };

  const linkId = steadyLinkWindowId(windowId);
  const existing = db.prepare('SELECT id,batch_id FROM batch_process_windows WHERE id=?')
    .get(linkId) as { id: string; batch_id: string } | undefined;
  if (existing) {
    return { ...empty, status: 'ALREADY_LINKED', productionBatchId: existing.batch_id, processWindowId: existing.id };
  }

  const win = db.prepare('SELECT window_id,win_start,win_end,process_code FROM steady_state_windows WHERE window_id=?')
    .get(windowId) as SteadyWindowRow | undefined;
  if (!win || !win.process_code) return empty;    // 未分类工艺的窗不参与批次归属，不猜

  const s = Date.parse(win.win_start);
  const e = Date.parse(win.win_end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return empty;

  // 只看同工艺的生产周期窗；'steady' 类型的链接行本身不能再当容器（否则会自我嵌套）。
  const cycles = db.prepare(
    `SELECT bpw.batch_id, bpw.window_start, bpw.window_end
       FROM batch_process_windows bpw
       JOIN production_batches pb ON pb.id = bpw.batch_id
      WHERE bpw.process_code = ? AND bpw.window_type = 'production_cycle'`
  ).all(win.process_code) as CycleWindowRow[];

  const hits = new Set<string>();
  for (const c of cycles) {
    const cs = Date.parse(c.window_start);
    const ce = Date.parse(c.window_end);
    if (!Number.isFinite(cs) || !Number.isFinite(ce)) continue;
    if (cs <= s && e <= ce) hits.add(c.batch_id);
  }
  if (hits.size === 0) return empty;
  if (hits.size > 1) {
    return { ...empty, status: 'AMBIGUOUS', candidateBatchIds: [...hits].sort() };
  }

  const batchId = [...hits][0];
  // V6.7 J26：链接行的血缘随**它链接的那个稳态窗**走（窗自己已从导入回执继承）。
  // 不写就又是一条 LEGACY_EXISTING「来源不明」——而这一行恰恰是训练样本能证明
  // 批次隔离的唯一凭据，是证据链上最不该来路不明的那一行。
  const hasColumn = (table: string): boolean =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .some(column => column.name === 'data_origin');
  const inheritOrigin = hasColumn('batch_process_windows') && hasColumn('steady_state_windows');
  db.prepare(`INSERT INTO batch_process_windows
    (id,batch_id,process_code,equipment_node_id,window_start,window_end,window_type,
     steady_state_window_id,confidence,alignment_method,created_at${inheritOrigin ? ',data_origin' : ''})
    VALUES (?,?,?,NULL,?,?,'steady',?,1,?,?${inheritOrigin
      ? ",COALESCE((SELECT data_origin FROM steady_state_windows WHERE window_id=?), 'LEGACY_EXISTING')"
      : ''})`)
    .run(linkId, batchId, win.process_code, win.win_start, win.win_end, windowId,
      STEADY_LINK_METHOD, new Date().toISOString(), ...(inheritOrigin ? [windowId] : []));
  return { ...empty, status: 'LINKED', productionBatchId: batchId, processWindowId: linkId };
}

/** 批量链接；返回逐窗结果，供调用方汇总成操作员可读的待办。 */
export function linkSteadyWindows(
  db: Database.Database,
  windowIds: readonly number[],
): SteadyWindowLinkResult[] {
  return windowIds.map(id => linkSteadyWindowToProductionBatch(db, id));
}
