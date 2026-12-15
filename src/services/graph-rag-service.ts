import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/service');
/**
 * Phase 5.4 GraphRAG Service
 *
 * 职责：
 * 1. extractSubgraph()   — BFS 抽取子图并序列化为 YAML（供 {{process_graph}} 占位符注入）
 * 2. validateMassBalance() — 图谱流量配置的显著异常提示（不构成正式衡算）
 * 3. validateHydraulicHead() — 液压头单调性验证（非反馈边 z_from ≥ z_to）
 * 4. buildProcessGraphContext() — 主入口，合并以上逻辑并写入审计日志
 * 5. runValidationPreview() — 纯计算版验证（不写审计日志），供 UI 展示使用
 */

import type { GraphNode, GraphEdge } from '../repositories/graph-repository';
import { auditRepository } from '../repositories/audit-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { getDatabase } from '../main/database';
import { contextRetrievalService } from './context-retrieval-service';
import { normalizeUnitCode } from './industrial-quantity-service';

// ─── 类型定义 ─────────────────────────────────────────────────────────────────

export interface MassBalanceViolation {
  node_id: string;
  display_name: string;
  f_in: number;
  f_out: number;
  /** 失衡比率 0~1，0.05 为 5% */
  imbalance_ratio: number;
  /** GraphRAG 只做配置建议；不得映射为正式衡算 PASS 或训练事实。 */
  advisory_only: true;
  formal_balance_status: 'NOT_CHECKED';
}

export interface HydraulicHeadWarning {
  from_node_id: string;
  from_node_name: string;
  to_node_id: string;
  to_node_name: string;
  from_z: number;
  to_z: number;
}

export interface PhysicsValidationResult {
  scope: 'CONFIGURATION_ADVISORY';
  formal_balance_status: 'NOT_CHECKED';
  diagnostic_codes: ['BAL_GRAPH_ADVISORY_ONLY'];
  mass_violations: MassBalanceViolation[];
  head_warnings: HydraulicHeadWarning[];
  /** Q-148：实际参与守恒判断的中间节点数（有物料入边+出边、均带流量且单位一致）；为 0 表示「没有可检查的节点」，不是通过。 */
  mass_checked_nodes: number;
  /** Q-148：入出边流量单位不一致、无法比较的节点（不得相加）。 */
  mass_incomparable_nodes: Array<{ node_id: string; display_name: string; units: string[] }>;
  /** 当前检查所用的工艺；null 表示全库预览。 */
  process_code: string | null;
}

// ─── P0-D4 DVR 衡算校正（逐样本任务数据校验）──────────────────────────────────

/** 参与某节点衡算的流量字段引用 */
export interface BalanceFieldRef {
  field_code: string;
  field_name: string;
  value: number;
  direction: 'in' | 'out';
}

/** 单个衡算节点的物料不平衡违规 */
export interface TaskBalanceViolation {
  node_id: string;
  display_name: string;
  /** Σ入流（任务实际值） */
  f_in: number;
  /** Σ出流（任务实际值） */
  f_out: number;
  /** 残差 = |f_in − f_out| / max(f_in, ε)，0~1 */
  residual: number;
  /** 参与衡算的流量字段（入/出方向） */
  fields: BalanceFieldRef[];
}

export interface TaskBalanceResult {
  /** 仅基于图节点/边与任务流量的明显异常提示，不是正式物料衡算。 */
  scope: 'CONFIGURATION_ADVISORY';
  formal_balance_status: 'NOT_CHECKED';
  diagnostic_codes: ['BAL_GRAPH_ADVISORY_ONLY'];
  /** 实际使用的残差阈值（0~1，与 G4 同源） */
  tol: number;
  /** 实际参与衡算的中间节点数（有进有出且流量数据齐备、非周期设备） */
  checked_nodes: number;
  /** 周期设备豁免列表（accumulation 项无法闭合，标"不适用"而非误报） */
  skipped_cyclic: Array<{ node_id: string; display_name: string }>;
  violations: TaskBalanceViolation[];
}

// ─── GraphRagService ──────────────────────────────────────────────────────────

export class GraphRagService {

  // ── YAML 序列化 ────────────────────────────────────────────────────────────

  /**
   * 将节点列表 + 边列表序列化为 YAML 文本，用于注入 LLM System Prompt。
   * @param anchorNodeId 若指定，则在 YAML 中标注锚点节点（通常为异常节点）
   */
  private serializeToYaml(
    nodes: GraphNode[],
    edges: GraphEdge[],
    anchorNodeId?: string,
  ): string {
    if (nodes.length === 0) {
      return '（工艺图谱为空，尚未在"工艺图谱"页面配置节点）';
    }

    const lines: string[] = [
      '# BAL_GRAPH_ADVISORY_ONLY: 图谱边流量只用于配置建议，不能形成正式衡算 PASS 或训练事实',
      'process_graph:',
      '  validation_scope: "CONFIGURATION_ADVISORY"',
      '  formal_balance_status: "NOT_CHECKED"',
    ];

    if (anchorNodeId) {
      const anchor = nodes.find(n => n.node_id === anchorNodeId);
      lines.push(`  anchor_node: "${anchor?.display_name ?? anchorNodeId}"`);
    }

    // ── 节点列表 ──
    lines.push('  nodes:');
    for (const n of nodes) {
      lines.push(`    - id: "${n.node_id}"`);
      lines.push(`      name: "${n.display_name}"`);
      lines.push(`      type: "${n.node_type}"`);
      lines.push(`      z_level: ${n.z}`);
      if (n.unit) {
        lines.push(`      unit: "${n.unit}"`);
      }
      if (n.linked_field_code) {
        lines.push(`      linked_field: "${n.linked_field_code}"`);
      }
      if (n.physical_constraints_json) {
        try {
          const pc = JSON.parse(n.physical_constraints_json) as Record<string, unknown>;
          const keys = Object.keys(pc).slice(0, 4); // 最多展示 4 条约束
          if (keys.length > 0) {
            lines.push('      constraints:');
            for (const k of keys) {
              lines.push(`        ${k}: ${JSON.stringify(pc[k])}`);
            }
          }
        } catch { /* 忽略格式错误的 JSON */ }
      }
    }

    // ── 边列表 ──
    lines.push('  edges:');
    const nodeMap = new Map(nodes.map(n => [n.node_id, n]));
    for (const e of edges) {
      const fromName = nodeMap.get(e.from_node)?.display_name ?? e.from_node;
      const toName   = nodeMap.get(e.to_node)?.display_name ?? e.to_node;
      lines.push(`    - from: "${fromName}"`);
      lines.push(`      to: "${toName}"`);
      lines.push(`      type: "${e.edge_type}"`);
      if (e.flow_quantity !== null && e.flow_quantity !== undefined) {
        const unitSuffix = e.flow_unit ? ` ${e.flow_unit}` : '';
        lines.push(`      flow: "${e.flow_quantity}${unitSuffix}"`);
      }
      if (e.is_feedback_loop) {
        lines.push('      feedback_loop: true');
      }
    }

    return lines.join('\n');
  }

  // ── 质量守恒验证器 ─────────────────────────────────────────────────────────

  /**
   * 对图中每个"中间节点"（同时有入边和出边，且 flow_quantity 已填）做显著异常提示。
   * 图边没有正式语义、基准、时间窗与证据，因此这个结果只能是配置建议，绝不产生 PASS。
   *
   * 端点节点（纯源头或纯终点）跳过校验，避免误报。
   */
  validateMassBalance(nodes: GraphNode[], edges: GraphEdge[]): MassBalanceViolation[] {
    return this.analyzeMassBalance(nodes, edges).violations;
  }

  /**
   * Q-148：只对「物料边、非反馈回路、同单位」求和；入出边单位不一致的节点单列为无法比较；
   * 同时返回实际检查的节点数，调用方据此区分「全部守恒」与「没有可检查的节点」。
   */
  analyzeMassBalance(nodes: GraphNode[], edges: GraphEdge[]): {
    violations: MassBalanceViolation[];
    checked: number;
    incomparable: Array<{ node_id: string; display_name: string; units: string[] }>;
  } {
    const violations: MassBalanceViolation[] = [];
    const incomparable: Array<{ node_id: string; display_name: string; units: string[] }> = [];
    let checked = 0;
    const usable = (e: GraphEdge): boolean =>
      e.flow_quantity !== null && Number.isFinite(e.flow_quantity)
      && (!e.edge_type || String(e.edge_type).toLowerCase() === 'material') && !e.is_feedback_loop;
    const unitOf = (e: GraphEdge): string => normalizeUnitCode(e.flow_unit);

    for (const node of nodes) {
      const inEdges  = edges.filter(e => e.to_node   === node.node_id && usable(e));
      const outEdges = edges.filter(e => e.from_node  === node.node_id && usable(e));

      // 只验证有完整入/出流量数据的中间节点
      if (inEdges.length === 0 || outEdges.length === 0) continue;

      const units = Array.from(new Set([...inEdges, ...outEdges].map(unitOf)));
      if (units.length !== 1) {
        incomparable.push({ node_id: node.node_id, display_name: node.display_name, units: units.filter(Boolean) });
        continue;
      }

      const fIn  = inEdges.reduce((s, e)  => s + (e.flow_quantity as number), 0);
      const fOut = outEdges.reduce((s, e) => s + (e.flow_quantity as number), 0);

      if (fIn <= 0) continue; // 分母为零，跳过
      checked++;

      const imbalanceRatio = Math.abs(fIn - fOut) / fIn;
      if (imbalanceRatio > 0.05) {
        violations.push({
          node_id: node.node_id,
          display_name: node.display_name,
          f_in: fIn,
          f_out: fOut,
          imbalance_ratio: imbalanceRatio,
          advisory_only: true,
          formal_balance_status: 'NOT_CHECKED',
        });
      }
    }

    return { violations, checked, incomparable };
  }

  // ── 液压头单调性验证器 ────────────────────────────────────────────────────

  /**
   * 检查每条非反馈有向边：若 from_node.z < to_node.z（流体逆重力流动），
   * 且 from_node.node_type ≠ 'pump'，则记录警告。
   *
   * 合理的逆重力流通常由泵（pump）驱动，若发现非泵节点驱动的逆流则可能是设计错误。
   */
  validateHydraulicHead(nodes: GraphNode[], edges: GraphEdge[]): HydraulicHeadWarning[] {
    const warnings: HydraulicHeadWarning[] = [];
    const nodeMap = new Map(nodes.map(n => [n.node_id, n]));

    for (const edge of edges) {
      if (edge.is_feedback_loop) continue; // 反馈回路不检查液压头

      const fromNode = nodeMap.get(edge.from_node);
      const toNode   = nodeMap.get(edge.to_node);
      if (!fromNode || !toNode) continue;

      // 非泵节点驱动的逆液压头流动
      if (fromNode.node_type !== 'pump' && fromNode.z < toNode.z) {
        warnings.push({
          from_node_id:   edge.from_node,
          from_node_name: fromNode.display_name,
          to_node_id:     edge.to_node,
          to_node_name:   toNode.display_name,
          from_z: fromNode.z,
          to_z:   toNode.z,
        });
      }
    }

    return warnings;
  }

  // ── P0-D4 DVR 衡算校正（逐样本任务数据校验）─────────────────────────────────

  /**
   * P0-D4：残差阈值——与 G4 全局元规则（GLOBAL-MASS-BALANCE）同源，避免"两张皮"。
   * 优先级：①启用的 G4 规则 upper_bound（百分数，如 5 → 0.05）→ ②app_settings
   * `dvr_residual_tol`（小数）→ ③默认 0.05。
   */
  private getDvrResidualTol(): number {
    const db = getDatabase();
    try {
      const g4 = db.prepare(
        "SELECT upper_bound FROM constraint_rules WHERE rule_code = 'GLOBAL-MASS-BALANCE' AND enabled = 1"
      ).get() as { upper_bound: number | null } | undefined;
      if (g4 && typeof g4.upper_bound === 'number' && isFinite(g4.upper_bound) && g4.upper_bound > 0) {
        return g4.upper_bound / 100;
      }
    } catch { /* 规则表/列缺失 → 回退 */ }
    try {
      const s = settingsRepository.get('dvr_residual_tol');
      const v = s != null ? parseFloat(s) : NaN;
      if (isFinite(v) && v > 0) return v;
    } catch { /* 设置缺失 → 默认 */ }
    return 0.05;
  }

  /**
   * P0-D4：对任务实际数据做逐节点物料衡算校正（DVR gross error 检测）。
   *
   * 衡算节点判定：①有 ≥1 入边、≥1 出边；②入/出边均**绑定了流量字段**
   * （edge.linked_flow_field_code）且该字段在本任务有实际值（actual_value）。
   * 残差 `= |Σ入流 − Σ出流| / max(Σ入流, ε)`，超阈值 → 违规并定位参与字段。
   *
   * **周期设备豁免**：节点 equipment_class ∈ cycle_type_defs.applies_to_class 集合
   * （如焦炭塔——周期内有累积/排放，accumulation 项无法闭合）→ 标"不适用"而非误报。
   *
   * **只警告不阻断**（与 G4 hit_action='warn' 口径一致）。writeFlags=true 时把违规
   * 字段写入 task_data_quality_flags（quality_type='gross_error_balance'，先清旧再写）。
   * 任何异常退化为空结果，绝不阻断主管线。
   */
  validateTaskBalance(taskId: number, options?: { writeFlags?: boolean }): TaskBalanceResult {
    const result: TaskBalanceResult = {
      scope: 'CONFIGURATION_ADVISORY',
      formal_balance_status: 'NOT_CHECKED',
      diagnostic_codes: ['BAL_GRAPH_ADVISORY_ONLY'],
      tol: 0.05,
      checked_nodes: 0,
      skipped_cyclic: [],
      violations: [],
    };
    try {
      const db = getDatabase();
      const tol = this.getDvrResidualTol();
      result.tol = tol;

      const scoped = contextRetrievalService.retrieve({ allowConfigurationPreview: true });
      const nodes = scoped.nodes;
      const edges = scoped.edges;

      // 周期设备类目集合（行业包可配置；NULL 的通用周期类型不限定类目，不计入）
      const cyclicClasses = new Set<string>();
      try {
        const rows = db.prepare(
          "SELECT DISTINCT applies_to_class AS c FROM cycle_type_defs WHERE applies_to_class IS NOT NULL AND is_active = 1"
        ).all() as { c: string | null }[];
        for (const r of rows) if (r.c) cyclicClasses.add(r.c);
      } catch { /* 表缺失 → 无豁免 */ }

      // 任务实际流量值映射：field_code → { value, name }（仅有限数）
      const flowVals = new Map<string, { value: number; name: string }>();
      try {
        const rows = db.prepare(
          'SELECT field_code, field_name, actual_value FROM task_process_metric_values WHERE task_id = ? AND actual_value IS NOT NULL'
        ).all(taskId) as { field_code: string; field_name: string | null; actual_value: number }[];
        for (const r of rows) {
          if (typeof r.actual_value === 'number' && isFinite(r.actual_value)) {
            flowVals.set(r.field_code, { value: r.actual_value, name: r.field_name || r.field_code });
          }
        }
      } catch { /* 无任务流量数据 → 空衡算 */ }

      const hasFlow = (e: GraphEdge): boolean =>
        !!e.linked_flow_field_code && flowVals.has(e.linked_flow_field_code);

      for (const node of nodes) {
        const inEdges = edges.filter(e => e.to_node === node.node_id && hasFlow(e));
        const outEdges = edges.filter(e => e.from_node === node.node_id && hasFlow(e));
        // 端点节点（纯源/纯汇）或缺流量数据 → 跳过，避免误报
        if (inEdges.length === 0 || outEdges.length === 0) continue;

        // 周期设备豁免
        if (node.equipment_class && cyclicClasses.has(node.equipment_class)) {
          result.skipped_cyclic.push({ node_id: node.node_id, display_name: node.display_name });
          continue;
        }

        const fIn = inEdges.reduce((s, e) => s + flowVals.get(e.linked_flow_field_code!)!.value, 0);
        const fOut = outEdges.reduce((s, e) => s + flowVals.get(e.linked_flow_field_code!)!.value, 0);
        if (fIn <= 0) continue; // 分母保护

        result.checked_nodes++;
        const residual = Math.abs(fIn - fOut) / Math.max(fIn, 1e-9);
        if (residual > tol) {
          const fields: BalanceFieldRef[] = [];
          const pushField = (e: GraphEdge, direction: 'in' | 'out') => {
            const fv = flowVals.get(e.linked_flow_field_code!)!;
            fields.push({ field_code: e.linked_flow_field_code!, field_name: fv.name, value: fv.value, direction });
          };
          for (const e of inEdges) pushField(e, 'in');
          for (const e of outEdges) pushField(e, 'out');
          result.violations.push({
            node_id: node.node_id, display_name: node.display_name,
            f_in: Math.round(fIn * 10000) / 10000, f_out: Math.round(fOut * 10000) / 10000,
            residual: Math.round(residual * 10000) / 10000, fields,
          });
        }
      }

      // 副作用：写 gross_error_balance 数据质量标记（先清旧再写，幂等）
      if (options?.writeFlags) {
        try {
          db.prepare("DELETE FROM task_data_quality_flags WHERE task_id = ? AND quality_type = 'gross_error_balance'").run(taskId);
          const ins = db.prepare(
            "INSERT INTO task_data_quality_flags (task_id, field_code, quality_type, quality_note) VALUES (?, ?, 'gross_error_balance', ?)"
          );
          const seen = new Set<string>();
          for (const v of result.violations) {
            const note = `节点「${v.display_name}」物料不平衡 ${(v.residual * 100).toFixed(1)}%（进 ${v.f_in} / 出 ${v.f_out}，阈值 ${(result.tol * 100).toFixed(0)}%）`;
            for (const f of v.fields) {
              const key = `${f.field_code}`;
              if (seen.has(key)) continue;
              seen.add(key);
              ins.run(taskId, f.field_code, note);
            }
          }
        } catch (e) {
          log.warn(`[validateTaskBalance] 写 gross_error_balance flag 失败（不阻断）: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      log.warn(`[validateTaskBalance] 衡算校正异常（退化为空结果）: ${(e as Error).message}`);
    }
    return result;
  }

  // ── 主入口：构建 {{process_graph}} 文本 ──────────────────────────────────

  /**
   * 为 LLM Prompt 构建工艺图谱上下文。
   *
   * 执行顺序：
   * 1. 加载全图（所有活跃节点 + 边）
   * 2. 运行质量守恒验证 → 违规写 MASS_BALANCE_VIOLATION 审计日志
   * 3. 运行液压头验证 → 警告写 HYDRAULIC_HEAD_WARNING 审计日志
   * 4. 若有质量违规节点 → 提取以第一个违规节点为锚点的子图；否则使用全图
   * 5. 序列化为 YAML 并追加物理验证摘要注释
   *
   * @param taskId 关联任务 ID，用于审计日志写入
   */
  buildProcessGraphContext(taskId: number): string {
    // 1. 先解析任务工艺，再由 C3 检索器加载唯一作用域图；缺工艺不退化成全库图。
    const task = getDatabase().prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(taskId) as { process_code?: string | null } | undefined;
    const processCode = typeof task?.process_code === 'string' && task.process_code.trim() ? task.process_code.trim() : null;
    if (!processCode) return '（任务缺少 process_code，已阻断无作用域图谱外发）';
    const scoped = contextRetrievalService.retrieve({
      processCode,
      budget: { max_nodes: 5000, max_edges: 10000 },
    });
    const nodes = scoped.nodes;
    const edges = scoped.edges;

    if (nodes.length === 0) {
      return '（工艺图谱为空，尚未在"工艺图谱"页面配置节点）';
    }

    // Phase 5.5：记录 GraphRAG 调用次数（图谱非空时才计数，供退役条件检查）
    try {
      const prevCount = parseInt(settingsRepository.get('graph_rag_call_count') ?? '0', 10);
      settingsRepository.set('graph_rag_call_count', String((isNaN(prevCount) ? 0 : prevCount) + 1));
    } catch { /* 计数失败不阻断主流程 */ }

    // 2. 质量守恒验证
    const massViolations = this.validateMassBalance(nodes, edges);
    for (const v of massViolations) {
      try {
        auditRepository.writeAuditLog({
          action_code: 'MASS_BALANCE_VIOLATION',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: 'graph-rag-service',
          detail_json: JSON.stringify({
            node_id:         v.node_id,
            display_name:    v.display_name,
            f_in:            parseFloat(v.f_in.toFixed(4)),
            f_out:           parseFloat(v.f_out.toFixed(4)),
            imbalance_ratio: `${(v.imbalance_ratio * 100).toFixed(2)}%`,
            severity:        'WARNING',
            advisory_only:   true,
            formal_balance_status: 'NOT_CHECKED',
            diagnostic_code: 'BAL_GRAPH_ADVISORY_ONLY',
          }),
        });
      } catch { /* 审计写入失败不阻断主流程 */ }
    }

    // 3. 液压头验证
    const headWarnings = this.validateHydraulicHead(nodes, edges);
    for (const w of headWarnings) {
      try {
        auditRepository.writeAuditLog({
          action_code: 'HYDRAULIC_HEAD_WARNING',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: 'graph-rag-service',
          detail_json: JSON.stringify({
            from_node: w.from_node_name,
            to_node:   w.to_node_name,
            from_z:    w.from_z,
            to_z:      w.to_z,
            description: `非泵节点逆液压头流动：${w.from_node_name}(z=${w.from_z}) → ${w.to_node_name}(z=${w.to_z})，请检查管路设计或添加泵节点`,
            severity: 'WARNING',
          }),
        });
      } catch { /* 审计写入失败不阻断主流程 */ }
    }

    // 4. 确定子图范围
    let subgraphNodes = nodes;
    let subgraphEdges = edges;
    let anchorNodeId: string | undefined;

    if (massViolations.length > 0) {
      anchorNodeId = massViolations[0].node_id;
      try {
        const sub = contextRetrievalService.selectGraph(scoped, {
          processCode,
          anchorNodeId,
          upDepth: 2,
          downDepth: 1,
          budget: { max_nodes: 5000, max_edges: 10000 },
        });
        // 子图节点数合理时才使用（不要用只有 1 个节点的退化子图）
        if (sub.nodes.length > 1) {
          subgraphNodes = sub.nodes;
          subgraphEdges = sub.edges;
        }
      } catch { /* 回退到全图 */ }
    }

    // 5. 序列化 YAML
    let yaml = this.serializeToYaml(subgraphNodes, subgraphEdges, anchorNodeId);

    // 追加配置异常摘要（以 YAML 注释形式）；无论是否命中都已在 YAML 头声明不得当作正式衡算。
    const hasIssues = massViolations.length > 0 || headWarnings.length > 0;
    if (hasIssues) {
      yaml += '\n\n# ─── 图谱配置异常建议（非正式衡算，请在推荐建议中关注）───';
      for (const v of massViolations) {
        yaml += `\n# [质量不平衡] 节点「${v.display_name}」: 入流=${v.f_in.toFixed(2)}, 出流=${v.f_out.toFixed(2)}, 失衡率=${(v.imbalance_ratio * 100).toFixed(1)}%`;
      }
      for (const w of headWarnings) {
        yaml += `\n# [液压头逆流] 「${w.from_node_name}」(z=${w.from_z}) → 「${w.to_node_name}」(z=${w.to_z})，非泵驱动的逆重力流动`;
      }
    }

    return yaml;
  }

  // ── 纯预览验证（不写审计日志）─────────────────────────────────────────────

  /**
   * 纯计算版验证，返回结果供 UI 展示使用，不写审计日志。
   * 供 IPC graph:validatePhysics 调用。
   */
  runValidationPreview(processCode?: string | null): PhysicsValidationResult {
    // 组态预览：带当前工艺时只取该工艺；不带时才是全库预览。上下文/外发路径不允许走此分支。
    const pc = typeof processCode === 'string' && processCode.trim() ? processCode.trim() : null;
    const scoped = contextRetrievalService.retrieve({ allowConfigurationPreview: true, ...(pc ? { processCode: pc } : {}) });
    const nodes = scoped.nodes;
    const edges = scoped.edges;
    const mass = this.analyzeMassBalance(nodes, edges);
    return {
      scope: 'CONFIGURATION_ADVISORY',
      formal_balance_status: 'NOT_CHECKED',
      diagnostic_codes: ['BAL_GRAPH_ADVISORY_ONLY'],
      mass_violations: mass.violations,
      head_warnings:   this.validateHydraulicHead(nodes, edges),
      mass_checked_nodes: mass.checked,
      mass_incomparable_nodes: mass.incomparable,
      process_code: pc,
    };
  }

  // ── 子图提取（供外部调用）─────────────────────────────────────────────────

  /**
   * 提取指定节点为锚点的子图并序列化为 YAML。
   * 供未来 GraphRAG 精确检索（Phase 5.5+）使用。
   */
  extractSubgraph(anchorNodeId: string, upDepth = 2, downDepth = 1): string {
    const sub = contextRetrievalService.retrieveForAnchor(anchorNodeId, {
      upDepth,
      downDepth,
      budget: { max_nodes: 5000, max_edges: 10000 },
    });
    return this.serializeToYaml(sub.nodes, sub.edges, anchorNodeId);
  }
}

export const graphRagService = new GraphRagService();
