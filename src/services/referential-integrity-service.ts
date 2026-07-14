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
  private lastReport: ReferentialIntegrityReport | null = null;
  private readonly relations: RelationSpec[] = [
    { relation: 'doe_runs.campaign_id → doe_campaigns.id', child: 'doe_runs', parent: 'doe_campaigns', childColumn: 'campaign_id', suggestion: '核对 DOE 轮次所属战役；确认无误后应补建战役或将轮次迁回正确战役。' },
    { relation: 'hazop_rows.study_id → hazop_studies.id', child: 'hazop_rows', parent: 'hazop_studies', childColumn: 'study_id', suggestion: '核对 HAZOP 行对应研究；不要直接删除风险记录，应恢复研究主单或人工归档该行。' },
    { relation: 'scaleup_levels.project_id → scaleup_projects.id', child: 'scaleup_levels', parent: 'scaleup_projects', childColumn: 'project_id', suggestion: '核对三级档案归属；恢复项目主单或将档案迁移到正确项目后再继续推演。' },
    { relation: 'scaleup_runs.project_id → scaleup_projects.id', child: 'scaleup_runs', parent: 'scaleup_projects', childColumn: 'project_id', suggestion: '核对放大推演归属；保留 run 及其 manifest，补建项目或人工迁移后再处理。' },
    { relation: 'experiment_records.linked_task_id → analysis_tasks.id', child: 'experiment_records', parent: 'analysis_tasks', childColumn: 'linked_task_id', suggestion: '核对实验关联任务；若任务已被错误清理，应从备份恢复或解除该错误关联并留审计说明。' },
    { relation: 'experiment_records.linked_doe_campaign_id → doe_campaigns.id', child: 'experiment_records', parent: 'doe_campaigns', childColumn: 'linked_doe_campaign_id', suggestion: '核对实验关联 DOE 战役；先确认实验记录与轮次关系后再人工纠正。' },
    { relation: 'experiment_records.linked_doe_run_id → doe_runs.id', child: 'experiment_records', parent: 'doe_runs', childColumn: 'linked_doe_run_id', suggestion: '核对实验关联 DOE 轮次；禁止删除实验事实，优先恢复或更正上游轮次。' },
    { relation: 'experiment_records.linked_scaleup_run_id → scaleup_runs.id', child: 'experiment_records', parent: 'scaleup_runs', childColumn: 'linked_scaleup_run_id', suggestion: '核对实验关联放大推演；需保持实验和推演的可追溯关系后再更正。' },
    { relation: 'experiment_samples.experiment_id → experiment_records.id', child: 'experiment_samples', parent: 'experiment_records', childColumn: 'experiment_id', suggestion: '核对样品所属实验；应恢复实验主记录或迁移样品，禁止直接删除样品谱系。' },
    { relation: 'experiment_samples.parent_sample_id → experiment_samples.id', child: 'experiment_samples', parent: 'experiment_samples', childColumn: 'parent_sample_id', suggestion: '核对样品父子谱系；补回父样品或由实验负责人更正谱系关系。' },
    { relation: 'experiment_measurements.experiment_id → experiment_records.id', child: 'experiment_measurements', parent: 'experiment_records', childColumn: 'experiment_id', suggestion: '核对测量所属实验；保留测量原始事实并恢复/迁移其所属实验。' },
    { relation: 'experiment_measurements.sample_id → experiment_samples.id', child: 'experiment_measurements', parent: 'experiment_samples', childColumn: 'sample_id', suggestion: '核对测量样品；恢复样品或由实验负责人重新关联测量。' },
    { relation: 'experiment_measurements.source_task_id → analysis_tasks.id', child: 'experiment_measurements', parent: 'analysis_tasks', childColumn: 'source_task_id', suggestion: '核对测量的任务来源；如为历史清理造成，优先恢复任务或明确断开错误来源。' },
    { relation: 'experiment_measurements.source_measurement_id → experiment_measurements.id', child: 'experiment_measurements', parent: 'experiment_measurements', childColumn: 'source_measurement_id', condition: "c.source_measurement_type = 'experiment_measurement'", suggestion: '核对派生测量的来源测量；恢复源记录或改正来源标注，避免断裂的结果追溯。' },
    { relation: 'experiment_attachments.experiment_id → experiment_records.id', child: 'experiment_attachments', parent: 'experiment_records', childColumn: 'experiment_id', suggestion: '核对附件所属实验；附件元数据与 hash 应保留，恢复实验主单或人工迁移。' },
    { relation: 'experiment_attachments.sample_id → experiment_samples.id', child: 'experiment_attachments', parent: 'experiment_samples', childColumn: 'sample_id', suggestion: '核对附件样品关联；恢复样品或由实验负责人重新绑定。' },
    { relation: 'experiment_assignments.experiment_id → experiment_records.id', child: 'experiment_assignments', parent: 'experiment_records', childColumn: 'experiment_id', suggestion: '核对实验分配记录；恢复实验主单或清理过期分配前先留审计。' },
    { relation: 'experiment_feedback_candidates.experiment_id → experiment_records.id', child: 'experiment_feedback_candidates', parent: 'experiment_records', childColumn: 'experiment_id', suggestion: '核对回流候选所属实验；不得自动确认或删除候选，应恢复实验或人工关闭候选。' },
    { relation: 'experiment_feedback_candidates.golden_batch_id → golden_batches.id', child: 'experiment_feedback_candidates', parent: 'golden_batches', childColumn: 'golden_batch_id', suggestion: '核对确认黄金候选的黄金批次；恢复黄金批次记录或重新进行受控确认。' },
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
    const maps: Array<{ type: string; table: string }> = [
      { type: 'doe_run', table: 'doe_runs' }, { type: 'scaleup_run', table: 'scaleup_runs' },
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
    this.repairModeActive = report.repair_mode.active;
    this.lastReport = report;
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
