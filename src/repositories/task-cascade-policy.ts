/**
 * V6.7 J76 —— 分析任务级联删除的**从 schema 派生**的计划器。
 *
 * ## 为什么不能是一张手写清单
 *
 * 阶段 8 实测：任务中心「彻底删除」toast 原文是
 * `删除失败：Error invoking remote method 'task:deleteWithCascade': SqliteError: FOREIGN KEY constraint failed`。
 * 裸 `SqliteError` 上屏只是表症。挖下去真因是**清单漂移**：
 *
 * - `taskRepository` 里原本是一张**硬编码 36 项**的平铺表；
 * - 而实机库里引用 `analysis_tasks` 的表有 **32 张**，其中 **9 张不在清单里**
 *   （`prediction_observations` 11 行预测台账、`production_evidence_snapshots` 5 行准入证据快照、
 *   `decision_run_manifests` 1 行，以及 6 张当前为空的表）；
 * - 更深一层：这些表**自己还有孙子表**（`decision_run_snapshots` / `report_registry` /
 *   `economic_calculation_lines` / `batch_economic_results` / `decision_candidate_admissions`），
 *   而 `constraint_rule_rejection_sources` 更是直接挂在**清单里本来就有的** `recommendations` 底下
 *   ——也就是说，这条链在写下那天起就已经会炸，只是要凑齐数据才看得见。
 *
 * 平铺清单**在结构上就不可能保持正确**：建表的人补了外键，没有任何东西提醒他去补清单。
 * 所以这里改成从 schema 现算。
 *
 * ## 判据从哪来（关键：不是我分类的，是 schema 自己说的）
 *
 * 对每一条指向被删行的外键边：
 *
 * | FK 列 | 这条边怎么处置 | 为什么 |
 * |---|---|---|
 * | `NOT NULL` | **删掉引用行**（delete） | 父行没了，这一行在 schema 上就不可能合法存在——没有第二种选择 |
 * | 可空 | **把该列置 NULL**（detach） | 建表的人把它设成可空，就是在说"这一行可以脱离父行独立存在" |
 *
 * 这正是 SQLite 自己的 `ON DELETE CASCADE` / `ON DELETE SET NULL` 语义
 * （本库全部外键写的是 `NO ACTION`，所以必须由应用层代劳）。
 * 好处是**证据类的行被自动保住**：`prediction_observations.task_id`（预测台账）与
 * `batch_lineage_events.task_id` 都是可空的 ⇒ 任务删掉，台账行**留着**、只是不再挂在那个任务上。
 *
 * ⚠ 反过来，`production_evidence_snapshots.task_id` 是 `NOT NULL` ⇒ 它必然跟着走。
 * 这不是"我决定删证据"，是 schema 说它离开任务无法存在。**所以必须在删除前把话说清楚**
 * ——`previewTaskCascadeImpact()` 就是给确认弹层用的，用户看到「将连带永久删除：N 行…」再按。
 *
 * ## 遇到没见过的表怎么办
 *
 * **fail-closed**：闭包里出现没有人语名的表 ⇒ 拒绝删除并指名是哪张表，不静默放过、
 * 也不"反正删了吧"。门在 CI 阶段就会先红，轮不到用户撞。
 */

import type { Database as BetterSqlite3Database } from 'better-sqlite3';
import { ReasonedError } from '../main/ipc-failure-reason';

/** 计划里一步操作。`delete` 删行，`detach` 把外键列置 NULL。 */
export type CascadeOpKind = 'delete' | 'detach';

export interface CascadeOp {
  kind: CascadeOpKind;
  /** 被操作的表。 */
  table: string;
  /** 外键列。`delete` 用它选行，`detach` 把它置 NULL。 */
  column: string;
  /** 这条边指向的父表（`analysis_tasks` 或某张中间表）。 */
  parentTable: string;
  /** 距 `analysis_tasks` 的层数，1 为直接引用。删除按层数倒序执行。 */
  depth: number;
  /** 这条边是由 `DECLARED_TASK_COLUMNS` 补的（该表没有声明外键）。 */
  declared: boolean;
  /** 完整 SQL（含单个 `?` 占位符 = taskId）。 */
  sql: string;
  /** 与 `sql` 同选择条件的计数 SQL。 */
  countSql: string;
  /** 人语表名，用于「将连带永久删除：…」清单。 */
  label: string;
}

export interface CascadePlan {
  ops: CascadeOp[];
  /** 闭包里出现、但没有人语名的表（fail-closed 用）。 */
  unlabeled: string[];
  /** 闭包里被删除行的表（不含 `analysis_tasks` 自身），供门做覆盖面断言。 */
  deletedTables: string[];
}

/**
 * 人语表名。**这张表不决定"删不删"**（那由 schema 的 NOT NULL 决定），
 * 只决定"删的时候怎么跟人说"。少一个名字就 fail-closed，因为
 * 「还有 3 行 `decision_candidate_admissions` 挂着」不是人话。
 *
 * ⚠ 不要把它当成 J76 之前那张清单的替代品——它**不是事实源**，
 * schema 才是。它只是给闭包里的表配中文名。
 */
export const TASK_RELATION_LABELS: Record<string, string> = {
  // ── 任务自身的结构与取值 ──
  task_raw_materials: '任务原料',
  task_raw_material_metric_values: '原料指标实测值',
  task_device_areas: '任务装置区域',
  task_process_stages: '任务工段',
  task_process_units: '任务装置',
  task_process_metric_values: '过程指标实测值',
  task_stage_result_values: '工段结果值',
  task_product_result_values: '产品结果值',
  task_file_evidence_snapshots: '文件来源任务证据快照',
  task_batch_alignment_reviews: '任务批次对齐待复核记录',
  task_import_handoff_links: '导入回执任务关联记录',
  task_field_mappings: '任务字段映射',
  task_data_quality_flags: '数据质量标记',
  task_process_events: '任务工艺事件',
  process_events: '工艺事件',
  task_similarity_cache: '相似任务缓存',
  analysis_tasks_archive: '任务结案归档记录',
  // ── 分析与决策 ──
  recommendations: '决策建议',
  execution_feedbacks: '执行反馈',
  constraint_rule_rejection_sources: '约束规则驳回来源',
  rule_check_logs: '规则校验日志',
  decision_snapshots: '决策快照',
  decision_run_manifests: '决策运行清单',
  decision_run_snapshots: '决策运行快照',
  decision_proof_receipts: '决策证明收据',
  decision_candidate_admissions: '候选准入记录',
  causal_attribution_reports: '因果归因报告',
  recommendation_effectiveness: '建议有效性评估',
  case_reviews: '案例复盘',
  whatif_runs: 'What-if 推演记录',
  report_registry: '报告登记',
  // ── 模型与预测 ──
  ml_prediction_results: 'ML 预测结果',
  task_model_results: '模型结果',
  task_model_arbitration: '模型仲裁记录',
  prediction_observations: '预测台账',
  task_knowledge_notes: '任务专属知识笔记',
  lab_receipt_snapshots: '化验回执核验依据快照',
  lab_measured_cells: '独立化验实测格',
  lab_cell_review_sources: '化验核验来源',
  lab_cell_reviews: '化验核验证明',
  production_evidence_snapshots: '准入证据快照',
  ai_inference_lineage: 'AI 推理血缘',
  distillation_corpus: '精炼语料',
  golden_batches: '黄金批次标记',
  // 放大推演任务的来源档案（任务级联删除时随任务一起走）
  scaleup_morris_runs: '放大推演敏感度',
  scaleup_deduction_tasks: '放大推演档案',
  scaleup_runs: '历史放大推演记录',
  // V6.8 H14：待确认经验草稿台账（来源任务删除时随任务一起走）
  experience_drafts: '待确认经验草稿',
  // V6.9 I3：数据对应关系更正标注（任务删除时随任务一起走；回执与重算作业不受影响）
  task_binding_corrections: '数据对应更正标注',
  // V7.0 W3-4：后台增强证据台账（任务删除时随任务一起走）
  task_analysis_enrichments: '后台增强证据',
  // ── 外发与审计 ──
  external_call_audits: '外发调用审计',
  outbound_security_audits: '外发安全审计',
  task_export_logs: '导出台账',
  cdp_export_contexts: '离线外发上下文',
  prompt_template_usages: '提示词模板使用记录',
  restore_audit_logs: '恢复审计记录',
  // ── 经济与批次 ──
  economic_calculation_runs: '经济核算运行',
  economic_calculation_lines: '经济核算明细',
  batch_economic_results: '批次经济结果',
  econ_calc_snapshots: '经济核算快照',
  batch_genealogy: '批次谱系',
  batch_lineage_events: '批次血缘事件',
  dimensionless_refs: '无量纲参照',
  // ── 独立知识资产（仅解除关联，不删）──
  expert_experiences: '专家经验',
  sop_documents: 'SOP 文档',
  steady_state_windows: '稳态窗口',
};

/**
 * 没有声明外键、但确实带任务列的表。
 *
 * ⚠ 这些**不在 schema 闭包里**（没有 FK 就算不出来），所以必须显式声明，
 * 否则删任务会留下指向不存在任务的孤儿行。它们是 J76 之前那张清单里
 * **本来就对的那一部分**，原样保留。
 *
 * 判据：`action` 只能是 `delete`（任务私有派生数据）或 `detach`（独立知识资产，
 * 解除关联后仍有价值）。有声明外键的表写在这里会被自动跳过——schema 派生的结果优先，
 * 避免同一张表被两条路各发一次语句。
 */
export const DECLARED_TASK_COLUMNS: Array<{ table: string; column: string; action: CascadeOpKind }> = [
  { table: 'process_events', column: 'task_id', action: 'delete' },
  { table: 'task_model_arbitration', column: 'task_id', action: 'delete' },
  { table: 'outbound_security_audits', column: 'task_id', action: 'delete' },
  { table: 'restore_audit_logs', column: 'task_id', action: 'delete' },
  { table: 'dimensionless_refs', column: 'task_id', action: 'delete' },
  { table: 'ai_inference_lineage', column: 'task_id', action: 'delete' },
  { table: 'distillation_corpus', column: 'task_id', action: 'delete' },
  { table: 'econ_calc_snapshots', column: 'task_id', action: 'delete' },
  { table: 'golden_batches', column: 'task_id', action: 'delete' },
  { table: 'batch_genealogy', column: 'task_id', action: 'delete' },
  { table: 'analysis_tasks_archive', column: 'original_task_id', action: 'delete' },
  { table: 'cdp_export_contexts', column: 'task_id', action: 'delete' },
  // 独立知识资产：任务没了，经验/SOP/稳态窗口仍然成立，只是不再指向那个任务。
  { table: 'expert_experiences', column: 'source_task_id', action: 'detach' },
  { table: 'sop_documents', column: 'golden_task_id', action: 'detach' },
  { table: 'steady_state_windows', column: 'task_id', action: 'detach' },
  { table: 'scaleup_runs', column: 'basis_task_id', action: 'detach' },
  { table: 'task_binding_corrections', column: 'reanalysis_task_id', action: 'detach' },
];

const ROOT_TABLE = 'analysis_tasks';
const ROOT_KEY = 'id';
/** 闭包深度上限。实测第 3 层已收敛（0 张新表），给到 8 是留余量，不是无限递归。 */
const MAX_DEPTH = 8;

interface ForeignKeyRow { table: string; from: string; to: string | null }
interface TableInfoRow { name: string; notnull: number }

/** SQLite 标识符转义：本库表名全是 [A-Za-z0-9_]，仍做一次硬校验，绝不拼接未校验的名字。 */
function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new ReasonedError('CASCADE_PLAN_INVALID', `表或列名不是合法标识符: ${name}`);
  return `"${name}"`;
}

/**
 * 从 schema 现算一次级联删除计划。
 *
 * 计划里每条 SQL 都只带**一个** `?` 占位符（= taskId）；深层表通过嵌套子查询
 * 回到根条件，**不**把 id 列表展开成 IN 参数——那会撞 SQLite 的 32766 变量上限
 * （「IN 子句两条硬上限」）。
 */
export function resolveTaskCascadePlan(
  db: BetterSqlite3Database,
  options: { includeDeclared?: boolean; allTasks?: boolean } = {},
): CascadePlan {
  const includeDeclared = options.includeDeclared !== false;
  const taskPredicate = options.allTasks ? 'IN (SELECT id FROM analysis_tasks)' : '= ?';
  const existing = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => (r as { name: string }).name),
  );

  const fkCache = new Map<string, ForeignKeyRow[]>();
  const nullableCache = new Map<string, Map<string, boolean>>();
  const fkOf = (table: string): ForeignKeyRow[] => {
    if (!fkCache.has(table)) {
      const rows = db.prepare(`PRAGMA foreign_key_list(${quoteIdent(table)})`).all() as Array<{ table: string; from: string; to: string | null }>;
      fkCache.set(table, rows.map((r) => ({ table: String(r.table), from: String(r.from), to: r.to == null ? null : String(r.to) })));
    }
    return fkCache.get(table)!;
  };
  const columnsOf = (table: string): Map<string, boolean> => {
    if (!nullableCache.has(table)) {
      const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as TableInfoRow[];
      nullableCache.set(table, new Map(cols.map((c) => [String(c.name), Number(c.notnull) !== 1])));
    }
    return nullableCache.get(table)!;
  };

  /** parent 表 → 指向它的边。 */
  const incoming = new Map<string, Array<{ child: string; from: string; to: string }>>();
  for (const table of existing) {
    for (const fk of fkOf(table)) {
      const parent = fk.table;
      if (!existing.has(parent)) continue;
      // `to` 为 null 表示引用父表的隐式主键；本库根表主键就是 id。
      const to = fk.to ?? (parent === ROOT_TABLE ? ROOT_KEY : null);
      if (!to) continue;
      if (!incoming.has(parent)) incoming.set(parent, []);
      incoming.get(parent)!.push({ child: table, from: fk.from, to });
    }
  }

  const ops: CascadeOp[] = [];
  const unlabeled = new Set<string>();
  const noteLabel = (table: string) => { if (!TASK_RELATION_LABELS[table]) unlabeled.add(table); };

  /** 表 → 选中"该表正在被删除的行"的 WHERE 谓词（带一个 `?`）。只有被删的表才有。 */
  const deleteWhere = new Map<string, string>();
  const deletedTables = new Set<string>();

  let frontier: string[] = [ROOT_TABLE];
  const visitedAsParent = new Set<string>();

  for (let depth = 1; depth <= MAX_DEPTH && frontier.length > 0; depth++) {
    const nextFrontier: string[] = [];
    for (const parent of frontier) {
      if (visitedAsParent.has(parent)) continue;
      visitedAsParent.add(parent);
      for (const edge of incoming.get(parent) ?? []) {
        // 自引用边：本表的行整体消失时这条边自然消失，单独发语句只会自己撞自己。
        if (edge.child === parent) continue;
        if (!existing.has(edge.child)) continue;
        noteLabel(edge.child);

        const childIdent = quoteIdent(edge.child);
        const colIdent = quoteIdent(edge.from);
        const where = parent === ROOT_TABLE
          ? `${colIdent} ${taskPredicate}`
          : `${colIdent} IN (SELECT ${quoteIdent(edge.to)} FROM ${quoteIdent(parent)} WHERE ${deleteWhere.get(parent)})`;

        const nullable = columnsOf(edge.child).get(edge.from) === true;
        if (nullable) {
          // 可空 ⇒ 这一行可以脱离父行独立存在 ⇒ 只解除关联，且**不再向下传播**。
          ops.push({
            kind: 'detach', table: edge.child, column: edge.from, parentTable: parent, depth, declared: false,
            sql: `UPDATE ${childIdent} SET ${colIdent} = NULL WHERE ${where}`,
            countSql: `SELECT COUNT(*) AS c FROM ${childIdent} WHERE ${where}`,
            label: TASK_RELATION_LABELS[edge.child] ?? edge.child,
          });
          continue;
        }

        ops.push({
          kind: 'delete', table: edge.child, column: edge.from, parentTable: parent, depth, declared: false,
          sql: `DELETE FROM ${childIdent} WHERE ${where}`,
          countSql: `SELECT COUNT(*) AS c FROM ${childIdent} WHERE ${where}`,
          label: TASK_RELATION_LABELS[edge.child] ?? edge.child,
        });
        if (!deletedTables.has(edge.child)) {
          deletedTables.add(edge.child);
          deleteWhere.set(edge.child, where);
          nextFrontier.push(edge.child);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (includeDeclared) {
    for (const entry of DECLARED_TASK_COLUMNS) {
      if (!existing.has(entry.table)) continue;                                  // 老库缺表：跳过而不是炸（沿用原 runIfExists 语义）
      if (fkOf(entry.table).some((fk) => fk.table === ROOT_TABLE && fk.from === entry.column)) continue;
      if (!columnsOf(entry.table).has(entry.column)) continue;                    // 列已不存在：同上
      noteLabel(entry.table);
      const childIdent = quoteIdent(entry.table);
      const colIdent = quoteIdent(entry.column);
      const where = `${colIdent} ${taskPredicate}`;
      ops.push({
        kind: entry.action, table: entry.table, column: entry.column, parentTable: ROOT_TABLE, depth: 1, declared: true,
        sql: entry.action === 'delete' ? `DELETE FROM ${childIdent} WHERE ${where}` : `UPDATE ${childIdent} SET ${colIdent} = NULL WHERE ${where}`,
        countSql: `SELECT COUNT(*) AS c FROM ${childIdent} WHERE ${where}`,
        label: TASK_RELATION_LABELS[entry.table] ?? entry.table,
      });
      if (entry.action === 'delete') deletedTables.add(entry.table);
    }
  }

  // ── 执行顺序 ───────────────────────────────────────────────────────────────
  //
  // ⚠ **层数不是合法的拓扑序**，这一条我实测踩到了：`task_process_units` 既在第 1 层
  // （`task_id → analysis_tasks`）又在第 2 层（`task_process_stage_id → task_process_stages`），
  // 而 `task_process_stages` 也在第 1 层。按层数排序时两者同级、顺序不定，
  // 于是先删了工段、再删装置 ⇒ `FOREIGN KEY constraint failed`——
  // **和 J76 本来那个报错一模一样**，只是换了个地方。
  //
  // 正解是对"要被删的表"做真正的拓扑排序：引用方先走，被引用方后走。
  const deletedSet = new Set(deletedTables);
  const childrenOfDeleted = new Map<string, string[]>();
  for (const parent of deletedSet) {
    const kids = (incoming.get(parent) ?? [])
      .filter((e) => e.child !== parent && deletedSet.has(e.child))
      .map((e) => e.child);
    childrenOfDeleted.set(parent, [...new Set(kids)]);
  }
  const tableOrder = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (table: string): void => {
    if (tableOrder.has(table) || visiting.has(table)) return;   // 已排好 / 环：就地断开，不死循环
    visiting.add(table);
    for (const child of childrenOfDeleted.get(table) ?? []) visit(child);
    visiting.delete(table);
    tableOrder.set(table, tableOrder.size);                     // 后序 ⇒ 子表排在父表前面
  };
  for (const table of deletedTables) visit(table);

  // ① 所有 detach 先做掉（只置 NULL，不改变行的存在性，任何时候做都安全）；
  // ② 再按拓扑序删除。
  ops.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'detach' ? -1 : 1;
    if (a.kind === 'detach') return a.depth - b.depth;
    return (tableOrder.get(a.table) ?? Number.MAX_SAFE_INTEGER) - (tableOrder.get(b.table) ?? Number.MAX_SAFE_INTEGER);
  });

  return { ops, unlabeled: [...unlabeled].sort(), deletedTables: [...deletedTables].sort() };
}

/**
 * 库里声明了「禁止删除」的表——`BEFORE DELETE … RAISE(ABORT, …)` 触发器。
 *
 * ⚠ 实测有 **8 张**（`audit_logs` / `production_evidence_snapshots` /
 * `decision_proof_receipts` / `decision_candidate_admissions` / …），
 * 其中 **3 张落在任务的删除闭包里**。也就是说：**挂着准入证据快照的任务在结构上就删不掉**，
 * 这不是我拍的板，是产品早就立好的不可篡改规则。
 *
 * 所以 J76 的正确行为不是"连带删掉证据"，而是**指名阻止 + 给下一步**。
 * 这里按**形态**扫（触发器的动作形状），不硬编码表名——将来谁再给一张表加不可篡改触发器，
 * 这里自动认得，不需要有人记得来改清单。
 *
 * `unconditional` 表示触发器没有 `WHEN` 子句 ⇒ 整表每一行都删不掉，可以把话说死；
 * 有 `WHEN` 时只能说"可能被拒绝"——不把没把握的事说成确定的。
 */
export function listDeleteProtectedTables(db: BetterSqlite3Database): Map<string, { unconditional: boolean }> {
  const rows = db.prepare(
    "SELECT tbl_name AS tbl, sql FROM sqlite_master WHERE type='trigger' AND sql IS NOT NULL",
  ).all() as Array<{ tbl: string; sql: string }>;
  const out = new Map<string, { unconditional: boolean }>();
  for (const row of rows) {
    const sql = String(row.sql);
    if (!/BEFORE\s+DELETE\s+ON/i.test(sql)) continue;
    if (!/RAISE\s*\(\s*ABORT/i.test(sql)) continue;
    const unconditional = !/\bWHEN\b/i.test(sql.split(/BEGIN/i)[0] ?? sql);
    const prev = out.get(row.tbl);
    // 同一张表多个触发器：只要有一个是无条件的，整表就是删不掉的。
    out.set(row.tbl, { unconditional: (prev?.unconditional ?? false) || unconditional });
  }
  return out;
}

export interface CascadeImpactRow { table: string; label: string; kind: CascadeOpKind; count: number }
/** 因不可篡改规则而挡住删除的行。 */
export interface CascadeBlockRow extends CascadeImpactRow { certain: boolean }

/** 放大档案的基准任务是必填的冻结来源。删除单个基准时保留档案及任务的关联。 */
function countScaleupBasisReferences(db: BetterSqlite3Database, taskId: number): number {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_deduction_tasks'").get();
  if (!exists) return 0;
  return (db.prepare('SELECT COUNT(*) AS c FROM scaleup_deduction_tasks WHERE base_task_id = ? AND task_id <> ?')
    .get(taskId, taskId) as { c: number }).c;
}

/**
 * 预检：这次删除会连带动到什么。给确认弹层用。
 *
 * ⚠ 这是 J76「不给下一步」那一半的修法——真正的下一步不是删失败之后再说，
 * 而是**按下按钮之前就把连带范围摆出来**，而同一个弹层里就有「改为移入回收站」。
 */
export function previewTaskCascadeImpact(db: BetterSqlite3Database, taskId: number): {
  deletes: CascadeImpactRow[];
  detaches: CascadeImpactRow[];
  blocked: CascadeBlockRow[];
  unlabeled: string[];
} {
  const plan = resolveTaskCascadePlan(db);
  const protectedTables = listDeleteProtectedTables(db);
  const merge = <T extends CascadeImpactRow>(rows: T[], row: T) => {
    const hit = rows.find((r) => r.table === row.table);
    if (hit) hit.count += row.count; else rows.push(row);
  };
  const deletes: CascadeImpactRow[] = [];
  const detaches: CascadeImpactRow[] = [];
  const blocked: CascadeBlockRow[] = [];
  for (const op of plan.ops) {
    let count = 0;
    // 预检失败不得阻断界面渲染（弹层还是要打开）；真删时 executeTaskCascade 仍会 fail-closed。
    try { count = Number((db.prepare(op.countSql).get(taskId) as { c: number } | undefined)?.c ?? 0); }
    catch { count = 0; }
    if (count <= 0) continue;
    const guard = op.kind === 'delete' ? protectedTables.get(op.table) : undefined;
    if (guard) {
      merge(blocked, { table: op.table, label: op.label, kind: op.kind, count, certain: guard.unconditional });
      continue;
    }
    merge(op.kind === 'delete' ? deletes : detaches, { table: op.table, label: op.label, kind: op.kind, count });
  }
  const basisReferences = countScaleupBasisReferences(db, taskId);
  if (basisReferences) {
    blocked.push({
      table: 'scaleup_deduction_tasks', label: '引用该基准任务的放大推演档案',
      kind: 'delete', count: basisReferences, certain: true,
    });
  }
  deletes.sort((a, b) => b.count - a.count);
  detaches.sort((a, b) => b.count - a.count);
  blocked.sort((a, b) => b.count - a.count);
  return { deletes, detaches, blocked, unlabeled: plan.unlabeled };
}

/**
 * 按计划执行级联清理。**调用方负责把它包在事务里**（本函数不自己开事务，
 * 因为删主表那一句必须与这些清理同属一个事务）。
 *
 * 闭包里出现没有人语名的表时 **fail-closed**：宁可拒绝删除并指名是哪张表，
 * 也不静默留下孤儿行或者删掉一张没人知道是什么的表。
 */
export function executeTaskCascade(db: BetterSqlite3Database, taskId?: number): string[] {
  const allTasks = taskId === undefined;
  const plan = resolveTaskCascadePlan(db, { allTasks });
  const taskParams = allTasks ? [] : [taskId];
  if (plan.unlabeled.length > 0) {
    throw new ReasonedError(
      'CASCADE_POLICY_MISSING',
      `这些关联数据表还没有登记人语名称，无法安全删除：${plan.unlabeled.join('、')}`,
      { tables: plan.unlabeled },
    );
  }
  // 先把"因不可篡改规则而必然删不掉"的情况说清楚，而不是让它在第 N 步炸出一个
  // 触发器代号。⚠ 这是**阻断原因必须指名真因**：报「还有 1 份准入证据快照挂着」
  // 才能照着做事，报 `C1_SNAPSHOT_IMMUTABLE` 不能。
  const protectedTables = listDeleteProtectedTables(db);
  const blockers: string[] = [];
  if (!allTasks) {
    const count = countScaleupBasisReferences(db, taskId);
    if (count) blockers.push(`依赖该基准任务的放大推演档案 ${count} 条`);
  }
  for (const op of plan.ops) {
    const guard = protectedTables.get(op.table);
    // 批量清理时由条件触发器判断演示数据是否可删，正式证据仍受原规则保护。
    if (op.kind !== 'delete' || !guard || (allTasks && !guard.unconditional)) continue;
    let count = 0;
    try { count = Number((db.prepare(op.countSql).get(...taskParams) as { c: number } | undefined)?.c ?? 0); }
    catch { count = 0; }
    if (count > 0 && !blockers.some((b) => b.startsWith(op.label))) blockers.push(`${op.label} ${count} 条`);
  }
  if (blockers.length > 0) {
    throw new ReasonedError(
      'TASK_DELETE_BLOCKED_IMMUTABLE',
      `这个任务挂着${blockers.join('、')}，它们按不可篡改规则不允许删除`,
      { blockers },
    );
  }

  const cleared = new Set<string>();
  for (const op of plan.ops) {
    try {
      if (db.prepare(op.sql).run(...taskParams).changes > 0) cleared.add(op.table);
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_TRIGGER' && protectedTables.has(op.table)) {
        throw new ReasonedError('TASK_DELETE_BLOCKED_IMMUTABLE', `「${op.label}」中的记录按不可篡改规则不允许删除`);
      }
      throw new ReasonedError(
        'CASCADE_STEP_FAILED',
        `清理「${op.label}」时失败：${(error as Error).message}`,
        { table: op.table, column: op.column, kind: op.kind, label: op.label, sql: op.sql },
      );
    }
  }
  return [...cleared];
}
