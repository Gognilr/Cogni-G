import { getDatabase } from '../main/database';

export interface OrphanRelationResult {
  relation: string;
  child_table: string;
  parent_table: string;
  child_column: string;
  parent_column: string;
  count: number;
  rows: Array<{ child_id: number; parent_id: number | string | null; context?: string | null }>;
  repair_suggestion: string;
  skipped?: boolean;
}

export interface ReferentialIntegrityReport {
  scanned_at: string;
  max_rows_per_relation: number;
  total_orphans: number;
  affected_relations: number;
  relations: OrphanRelationResult[];
  sqlite_foreign_key_check: Array<Record<string, unknown>>;
  readonly: true;
  repair_mode: {
    active: boolean;
    new_decisions_blocked: boolean;
    safe_automatic_repairs: string[];
    manual_actions: string[];
  };
}

interface RelationSpec {
  relation: string;
  child: string;
  parent: string;
  childColumn: string;
  parentColumn?: string;
  condition?: string;
  contextColumn?: string;
  suggestion: string;
}

/**
 * G1：业务逻辑引用完整性只读扫描。
 * 许多历史业务表未声明 SQLite FK；因此不能只依赖 foreign_key_check，必须显式扫描关系。
 * 表名/列名完全固定在本文件，调用者不能传入 SQL；全程仅 SELECT/PRAGMA，不提供删除或自动修复。
 */
export class ReferentialIntegrityService {
  private repairModeActive = false;
  private repairModeEntry = new AbortController();

  /** 仅实际进入修复模式才退役正常模式资源；单独 scan 不改变状态。 */
  getRepairModeEntrySignal(): AbortSignal { return this.repairModeEntry.signal; }

  private lastReport: ReferentialIntegrityReport | null = null;
  private readonly relations: RelationSpec[] = [
    // Q3（V6.0 退役）：hazop_rows → hazop_studies 关系声明已随 HAZOP 中心退役摘除
    // （表将在 Q4/v43 删除，此处不得再声明将报错的关系）。
    { relation: 'scaleup_levels.project_id → scaleup_projects.id', child: 'scaleup_levels', parent: 'scaleup_projects', childColumn: 'project_id', suggestion: '核对三级档案归属；恢复项目主单或将档案迁移到正确项目后再继续推演。' },
    { relation: 'scaleup_runs.project_id → scaleup_projects.id', child: 'scaleup_runs', parent: 'scaleup_projects', childColumn: 'project_id', suggestion: '核对放大推演归属；保留 run 及其 manifest，补建项目或人工迁移后再处理。' },
    // Q2（V6.0 解耦）：experiment_records/experiment_samples/experiment_measurements/experiment_attachments/
    // experiment_assignments/experiment_feedback_candidates 及 doe_runs 相关关系声明已随实验/DOE 系表退役计划摘除
    // （表将在 Q4/v43 删除，此处不得再声明将报错的关系；参见 docs/V6.0/list.md Q2/Q3/Q4）。
    { relation: 'decision_run_manifests.task_id → analysis_tasks.id', child: 'decision_run_manifests', parent: 'analysis_tasks', childColumn: 'task_id', suggestion: 'manifest 是复现证据；应恢复关联任务或保留证据并由管理员受控归档，禁止自动删除。' },
    { relation: 'decision_run_manifests.graph_snapshot_id → graph_snapshots.id', child: 'decision_run_manifests', parent: 'graph_snapshots', childColumn: 'graph_snapshot_id', suggestion: '核对图谱快照证据；优先从备份恢复快照，避免无法解释历史推演。' },
    { relation: 'decision_run_manifests.source_manifest_id → decision_run_manifests.id', child: 'decision_run_manifests', parent: 'decision_run_manifests', childColumn: 'source_manifest_id', suggestion: '核对复现来源 manifest；恢复来源证据或在受控流程中断开错误谱系。' },
  ];

  private tableExists(table: string): boolean {
    return !!getDatabase().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  }

  private scanRelation(spec: RelationSpec, limit: number): OrphanRelationResult {
    if (!this.tableExists(spec.child) || !this.tableExists(spec.parent)) {
      return { relation: spec.relation, child_table: spec.child, parent_table: spec.parent, child_column: spec.childColumn,
        parent_column: spec.parentColumn || 'id', count: 0, rows: [], repair_suggestion: spec.suggestion, skipped: true };
    }
    const parentColumn = spec.parentColumn || 'id';
    const where = [`c.${spec.childColumn} IS NOT NULL`, `p.${parentColumn} IS NULL`];
    if (spec.condition) where.push(spec.condition);
    const context = spec.contextColumn ? `, CAST(c.${spec.contextColumn} AS TEXT) AS context` : '';
    const countRow = getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${spec.child} c LEFT JOIN ${spec.parent} p
      ON p.${parentColumn}=c.${spec.childColumn} WHERE ${where.join(' AND ')}`).get() as { n: number };
    const rows = getDatabase().prepare(`SELECT c.id AS child_id, c.${spec.childColumn} AS parent_id${context}
      FROM ${spec.child} c LEFT JOIN ${spec.parent} p ON p.${parentColumn}=c.${spec.childColumn}
      WHERE ${where.join(' AND ')} ORDER BY c.id LIMIT ?`).all(limit) as OrphanRelationResult['rows'];
    return { relation: spec.relation, child_table: spec.child, parent_table: spec.parent, child_column: spec.childColumn,
      parent_column: parentColumn, count: Number(countRow.n), rows, repair_suggestion: spec.suggestion };
  }

  private scanManifests(limit: number): OrphanRelationResult[] {
    // Q2（V6.0 解耦）：doe_run 映射已随 DOE 系表退役计划摘除（见上方声明区注释）。
    const maps: Array<{ type: string; table: string }> = [
      { type: 'scaleup_run', table: 'scaleup_runs' },
      { type: 'whatif_snapshot', table: 'whatif_runs' },
      { type: 'offline_import', table: 'analysis_tasks' },
    ];
    if (!this.tableExists('decision_run_manifests')) return [];
    return maps.map((map) => {
      if (!this.tableExists(map.table)) return { relation: `decision_run_manifests.${map.type} → ${map.table}.id`, child_table: 'decision_run_manifests', parent_table: map.table, child_column: 'entity_id', parent_column: 'id', count: 0, rows: [], repair_suggestion: '目标实体表不存在；先核对迁移版本后再处理。', skipped: true };
      const relation = `decision_run_manifests(entity_type=${map.type}).entity_id → ${map.table}.id`;
      const count = getDatabase().prepare(`SELECT COUNT(*) AS n FROM decision_run_manifests m LEFT JOIN ${map.table} p ON p.id=m.entity_id WHERE m.entity_type=? AND p.id IS NULL`).get(map.type) as { n: number };
      const rows = getDatabase().prepare(`SELECT m.id AS child_id, m.entity_id AS parent_id FROM decision_run_manifests m LEFT JOIN ${map.table} p ON p.id=m.entity_id WHERE m.entity_type=? AND p.id IS NULL ORDER BY m.id LIMIT ?`).all(map.type, limit) as OrphanRelationResult['rows'];
      return { relation, child_table: 'decision_run_manifests', parent_table: map.table, child_column: 'entity_id', parent_column: 'id', count: Number(count.n), rows, repair_suggestion: 'manifest 是复现证据，不应删除；请恢复目标实体或将孤儿证据导出并由管理员受控归档。' };
    });
  }

  scan(maxRowsRaw?: unknown): ReferentialIntegrityReport {
    const parsed = parseInt(String(maxRowsRaw ?? 50), 10);
    const limit = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 500) : 50;
    const relations = [...this.relations.map((spec) => this.scanRelation(spec, limit)), ...this.scanManifests(limit)];
    let fk: Array<Record<string, unknown>> = [];
    try { fk = getDatabase().prepare('PRAGMA foreign_key_check').all() as Array<Record<string, unknown>>; } catch { /* 极简/损坏夹具不阻断逻辑扫描。 */ }
    const total = relations.reduce((sum, relation) => sum + relation.count, 0);
    const active = total > 0 || fk.length > 0;
    return { scanned_at: new Date().toISOString(), max_rows_per_relation: limit, total_orphans: total,
      affected_relations: relations.filter((relation) => relation.count > 0).length, relations, sqlite_foreign_key_check: fk, readonly: true,
      repair_mode: {
        active, new_decisions_blocked: active,
        // 当前关系均承载业务事实/追溯证据，没有可证明无损的通用自动修复项。
        safe_automatic_repairs: [],
        manual_actions: active ? [
          '先创建整库备份并保存本报告',
          '按每条 relation 的建议从备份恢复父记录或由业务负责人提供人工映射',
          '禁止直接 DELETE 孤儿；完成修复后调用 integrity:refreshRepairMode 复检',
        ] : [],
      } };
  }

  /** 启动/人工修复后调用：只有完整复检为 0 才解除只读修复态。 */
  refreshRepairMode(maxRowsRaw?: unknown): ReferentialIntegrityReport {
    const report = this.scan(maxRowsRaw);
    const wasActive = this.repairModeActive;
    this.repairModeActive = report.repair_mode.active;
    this.lastReport = report;
    if (!wasActive && this.repairModeActive) this.repairModeEntry.abort();
    if (wasActive && !this.repairModeActive) this.repairModeEntry = new AbortController();
    return report;
  }

  getRepairModeStatus(): { active: boolean; report: ReferentialIntegrityReport | null } {
    return { active: this.repairModeActive, report: this.lastReport };
  }

  toMarkdown(report: ReferentialIntegrityReport): string {
    const lines = [`# 引用完整性只读扫描`, '', `- 扫描时间：${report.scanned_at}`, `- 修复模式：${report.repair_mode.active ? '已启用（新决策与高风险写已阻断）' : '未启用'}`, `- 逻辑孤儿总数：${report.total_orphans}`, `- 受影响关系：${report.affected_relations}`, `- SQLite FK 检查项：${report.sqlite_foreign_key_check.length}`, ''];
    for (const relation of report.relations.filter((item) => item.count > 0 || item.skipped)) {
      lines.push(`## ${relation.relation}`, '', `- 状态：${relation.skipped ? '跳过（相关表不存在）' : `发现 ${relation.count} 条孤儿`}`, `- 建议：${relation.repair_suggestion}`);
      if (relation.rows.length) lines.push(`- 示例 child_id：${relation.rows.map((row) => `${row.child_id}→${row.parent_id}`).join('，')}`);
      lines.push('');
    }
    if (report.sqlite_foreign_key_check.length) {
      lines.push('## SQLite foreign_key_check', '', ...report.sqlite_foreign_key_check.map((row) => `- ${JSON.stringify(row)}`), '');
    }
    if (report.repair_mode.manual_actions.length) {
      lines.push('## 安全处置步骤', '', ...report.repair_mode.manual_actions.map((item, index) => `${index + 1}. ${item}`), '');
    }
    lines.push('> 本报告严格只读；没有可证明无损的自动修复项，默认不删除任何业务事实。');
    return lines.join('\n');
  }
}

export const referentialIntegrityService = new ReferentialIntegrityService();
