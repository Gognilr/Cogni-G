/**
 * V6.2 C3：过程作用域的图谱检索与最小充分子图选择。
 *
 * C2 负责「快照 → IR → 四路投影」，C3 负责旧消费者仍需读取当前图谱时的
 * 「过程授权范围 → 锚点/目标 → 确定性子图」。所有上下文消费者通过本服务拿
 * 节点和边，不再各自 listAllNodes()/listAllEdges()/getSubgraph()。
 */

import type Database from 'better-sqlite3';
import { graphRepository } from '../repositories/graph-repository';
import type { GraphEdge, GraphNode, GraphNodeMetric } from '../repositories/graph-repository';
import { contentSha256, canonicalJson } from '../shared/contracts/canonical-hash';
import { GraphProjectionError } from './graph-projection-service';

export interface ScopedGraph {
  process_code: string | null;
  scope_mode: 'PROCESS' | 'CONFIGURATION_PREVIEW';
  nodes: GraphNode[];
  edges: GraphEdge[];
  metrics_by_node: Map<string, GraphNodeMetric[]>;
}

export interface GraphRetrievalBudget {
  max_nodes: number;
  max_edges: number;
  max_bytes: number;
  max_tokens: number;
}

export interface GraphRetrievalRequest {
  /** 测试/多库场景显式句柄；生产调用仍走主库单例。 */
  database?: Database.Database;
  processCode?: string | null;
  anchorNodeId?: string | null;
  targetFieldCodes?: string[];
  upDepth?: number;
  downDepth?: number;
  budget?: Partial<GraphRetrievalBudget>;
  /** 仅供 graph:validatePhysics 这类明确的组态预览，不得用于上下文/外发。 */
  allowConfigurationPreview?: boolean;
}

export interface RetrievalSelectionItem {
  kind: 'node' | 'edge';
  id: string;
  score: number;
  reason: string;
  distance: number | null;
  evidence_level: 'DIRECT_ANCHOR' | 'TARGET_FIELD' | 'TOPOLOGY_NEIGHBOR' | 'SCOPED_GRAPH';
  lag_seconds: number | null;
  token_cost: number;
}

export interface RetrievalExcludedItem {
  kind: 'node' | 'edge';
  id: string;
  reason: string;
}

export interface GraphRetrievalResult extends ScopedGraph {
  anchor_node_id: string | null;
  target_field_codes: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  metrics_by_node: Map<string, GraphNodeMetric[]>;
  included: RetrievalSelectionItem[];
  excluded: RetrievalExcludedItem[];
  budget: GraphRetrievalBudget & { used_bytes: number; used_tokens: number };
  canonical_hash: string;
}

const DEFAULT_BUDGET: GraphRetrievalBudget = {
  max_nodes: 500,
  max_edges: 1000,
  max_bytes: 750_000,
  max_tokens: 180_000,
};

function clean(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeBudget(input?: Partial<GraphRetrievalBudget>): GraphRetrievalBudget {
  const result = { ...DEFAULT_BUDGET };
  for (const key of Object.keys(result) as Array<keyof GraphRetrievalBudget>) {
    const value = input?.[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new GraphProjectionError('C3_BUDGET_INVALID', `${key} 必须是正安全整数`);
    }
    result[key] = value;
  }
  return result;
}

function graphData(nodes: GraphNode[], edges: GraphEdge[], processCode: string | null, anchor: string | null): Record<string, unknown> {
  return {
    process_code: processCode,
    anchor_node_id: anchor,
    nodes: nodes.map(node => ({
      node_id: node.node_id,
      node_type: node.node_type,
      node_code: node.node_code,
      linked_field_code: node.linked_field_code,
    })),
    edges: edges.map(edge => ({
      edge_id: edge.edge_id,
      from_node: edge.from_node,
      to_node: edge.to_node,
      edge_type: edge.edge_type,
      linked_flow_field_code: edge.linked_flow_field_code,
    })),
  };
}

function tokenCost(value: unknown): number {
  return Math.ceil(Buffer.byteLength(canonicalJson(value), 'utf8') / 4);
}

export class ContextRetrievalService {
  /** 读取一个明确过程作用域的当前图；全局只允许显式组态预览。 */
  loadScopedGraph(input: { database?: Database.Database; processCode?: string | null; allowConfigurationPreview?: boolean } = {}): ScopedGraph {
    const processCode = clean(input.processCode);
    if (!processCode && !input.allowConfigurationPreview) {
      throw new GraphProjectionError('C3_PROCESS_SCOPE_REQUIRED', '上下文图谱检索必须提供 process_code');
    }
    const nodes = input.database
      ? (processCode
        ? input.database.prepare('SELECT * FROM cp_graph_nodes WHERE is_active = 1 AND process_code = ? ORDER BY node_id').all(processCode)
        : input.database.prepare('SELECT * FROM cp_graph_nodes WHERE is_active = 1 ORDER BY node_id').all()) as GraphNode[]
      : processCode
        ? graphRepository.listAllNodes(processCode)
        : graphRepository.listAllNodes();
    const nodeIds = new Set(nodes.map(node => node.node_id));
    const allEdges = input.database
      ? input.database.prepare('SELECT * FROM cp_graph_edges WHERE is_active = 1 ORDER BY edge_id').all() as GraphEdge[]
      : graphRepository.listAllEdges();
    const edges = allEdges
      .filter(edge => nodeIds.has(edge.from_node) && nodeIds.has(edge.to_node));
    const metricsByNode = new Map<string, GraphNodeMetric[]>();
    for (const node of nodes) {
      if (!input.database) {
        metricsByNode.set(node.node_id, graphRepository.listNodeMetrics(node.node_id));
      } else {
        metricsByNode.set(node.node_id, input.database.prepare(`
          SELECT
            m.id, m.node_id, m.field_code, m.sort_order, m.is_external_send, m.calibration_date, m.created_at,
            d.field_name, d.unit, d.data_type, d.standard_field_type,
            d.sensitivity_level, d.safe_range_min, d.safe_range_max,
            d.variable_type, d.variable_role, d.is_manipulable, d.can_ml_input, d.can_econ_input,
            d.normal_range_min, d.normal_range_max, d.max_step_change,
            d.process_code, d.semantic_id, d.quantity_kind, d.canonical_unit,
            d.value_semantics, d.instrument_role, d.decision_role, d.sampling_period_s,
            d.installation_position, d.instrument_range_min, d.instrument_range_max,
            d.calibration_valid_from, d.calibration_valid_until, d.measurement_status,
            d.mapping_status, d.mapping_confidence
          FROM cp_graph_node_metrics m JOIN field_dictionary d ON d.field_code = m.field_code
          WHERE m.node_id = ? ORDER BY m.sort_order, m.id
        `).all(node.node_id) as GraphNodeMetric[]);
      }
    }
    return {
      process_code: processCode,
      scope_mode: processCode ? 'PROCESS' : 'CONFIGURATION_PREVIEW',
      nodes: [...nodes].sort((a, b) => compareText(a.node_id, b.node_id)),
      edges: [...edges].sort((a, b) => compareText(a.edge_id, b.edge_id)),
      metrics_by_node: metricsByNode,
    };
  }

  /** 从锚节点反查过程后再加载过程图，避免锚点请求退化成全库查询。 */
  loadGraphForAnchor(anchorNodeId: string, input: Omit<GraphRetrievalRequest, 'processCode' | 'anchorNodeId'> = {}): ScopedGraph {
    const anchor = clean(anchorNodeId);
    if (!anchor) throw new GraphProjectionError('C3_ANCHOR_REQUIRED', 'anchorNodeId 不能为空');
    const node = input.database
      ? input.database.prepare('SELECT * FROM cp_graph_nodes WHERE node_id = ? AND is_active = 1').get(anchor) as GraphNode | undefined
      : graphRepository.getNode(anchor);
    const processCode = clean(node?.process_code);
    if (!processCode) throw new GraphProjectionError('C3_ANCHOR_PROCESS_MISSING', '锚节点没有可授权的 process_code');
    return this.loadScopedGraph({ database: input.database, processCode, allowConfigurationPreview: false });
  }

  /**
   * 在已作用域的图上确定性选择子图。排序优先级：锚点、目标字段、拓扑距离、边类型、稳定 ID。
   * 所有因预算或作用域被排除的对象都写入 excluded，且最终 bytes/tokens 重新计算。
   */
  selectGraph(scoped: ScopedGraph, request: GraphRetrievalRequest = {}): GraphRetrievalResult {
    const budget = normalizeBudget(request.budget);
    const anchor = clean(request.anchorNodeId);
    const targetFields = Array.from(new Set((request.targetFieldCodes ?? []).map(value => clean(value)).filter((value): value is string => value !== null)))
      .sort(compareText);
    const nodeMap = new Map(scoped.nodes.map(node => [node.node_id, node]));
    if (anchor && !nodeMap.has(anchor)) {
      throw new GraphProjectionError('C3_ANCHOR_NOT_IN_SCOPE', `锚节点不属于 ${scoped.process_code ?? '配置预览'} 作用域：${anchor}`);
    }
    const upDepth = Number.isSafeInteger(request.upDepth) && (request.upDepth as number) >= 0 ? request.upDepth as number : 2;
    const downDepth = Number.isSafeInteger(request.downDepth) && (request.downDepth as number) >= 0 ? request.downDepth as number : 1;
    const adjacent = (nodeId: string, direction: 'up' | 'down'): string[] => scoped.edges
      .filter(edge => direction === 'up' ? edge.to_node === nodeId : edge.from_node === nodeId)
      .map(edge => direction === 'up' ? edge.from_node : edge.to_node)
      .sort(compareText);
    const distances = new Map<string, number>();
    const evidence = new Map<string, RetrievalSelectionItem['evidence_level']>();
    if (anchor) {
      distances.set(anchor, 0);
      evidence.set(anchor, 'DIRECT_ANCHOR');
      let frontier = [anchor];
      for (let depth = 1; depth <= Math.max(upDepth, downDepth); depth += 1) {
        const next: string[] = [];
        for (const nodeId of frontier) {
          if (depth <= upDepth) next.push(...adjacent(nodeId, 'up'));
          if (depth <= downDepth) next.push(...adjacent(nodeId, 'down'));
        }
        for (const nodeId of next.sort(compareText)) {
          if (distances.has(nodeId)) continue;
          distances.set(nodeId, depth);
          evidence.set(nodeId, 'TOPOLOGY_NEIGHBOR');
        }
        frontier = Array.from(new Set(next)).sort(compareText);
      }
    } else if (targetFields.length > 0) {
      for (const node of scoped.nodes) {
        if (node.linked_field_code && targetFields.includes(node.linked_field_code)) {
          distances.set(node.node_id, 0);
          evidence.set(node.node_id, 'TARGET_FIELD');
        }
      }
      const targets = Array.from(distances.keys()).sort(compareText);
      for (const nodeId of targets) {
        for (const neighbor of [...adjacent(nodeId, 'up'), ...adjacent(nodeId, 'down')]) {
          if (!distances.has(neighbor)) {
            distances.set(neighbor, 1);
            evidence.set(neighbor, 'TOPOLOGY_NEIGHBOR');
          }
        }
      }
    } else {
      for (const node of scoped.nodes) {
        distances.set(node.node_id, null as unknown as number);
        evidence.set(node.node_id, 'SCOPED_GRAPH');
      }
    }
    const candidateNodes = scoped.nodes.filter(node => distances.has(node.node_id));
    const scoreNode = (node: GraphNode): number => {
      if (node.node_id === anchor) return 1_000_000;
      if (evidence.get(node.node_id) === 'TARGET_FIELD') return 500_000;
      const distance = distances.get(node.node_id);
      if (distance !== null && distance !== undefined) return 100_000 - distance * 1_000;
      return 10_000;
    };
    const nodeOrder = [...candidateNodes].sort((left, right) => scoreNode(right) - scoreNode(left) || compareText(left.node_id, right.node_id));
    const excluded: RetrievalExcludedItem[] = [];
    const acceptedNodes = nodeOrder.slice(0, budget.max_nodes);
    for (const node of nodeOrder.slice(budget.max_nodes)) {
      excluded.push({ kind: 'node', id: node.node_id, reason: 'BUDGET_MAX_NODES' });
    }
    const acceptedNodeIds = new Set(acceptedNodes.map(node => node.node_id));
    const edgeCandidates = scoped.edges.filter(edge => acceptedNodeIds.has(edge.from_node) && acceptedNodeIds.has(edge.to_node));
    const scoreEdge = (edge: GraphEdge): number => {
      const typeScore = edge.edge_type === 'material' ? 300 : edge.edge_type === 'energy' ? 200 : 100;
      return typeScore + scoreNode(nodeMap.get(edge.from_node)!) / 10 + scoreNode(nodeMap.get(edge.to_node)!) / 10;
    };
    const edgeOrder = [...edgeCandidates].sort((left, right) => scoreEdge(right) - scoreEdge(left) || compareText(left.edge_id, right.edge_id));
    const acceptedEdges = edgeOrder.slice(0, budget.max_edges);
    for (const edge of edgeOrder.slice(budget.max_edges)) {
      excluded.push({ kind: 'edge', id: edge.edge_id, reason: 'BUDGET_MAX_EDGES' });
    }
    const included = (): RetrievalSelectionItem[] => [
      ...acceptedNodes.map(node => ({
        kind: 'node' as const, id: node.node_id, score: scoreNode(node), reason: evidence.get(node.node_id) === 'DIRECT_ANCHOR'
          ? 'ANCHOR_NODE' : evidence.get(node.node_id) === 'TARGET_FIELD' ? 'TARGET_FIELD_MATCH' : 'SCOPED_TOPOLOGY',
        distance: distances.get(node.node_id) ?? null, evidence_level: evidence.get(node.node_id)!, lag_seconds: null,
        token_cost: tokenCost(node),
      })),
      ...acceptedEdges.map(edge => ({
        kind: 'edge' as const, id: edge.edge_id, score: scoreEdge(edge), reason: 'CONNECTS_SELECTED_NODES',
        distance: null, evidence_level: 'TOPOLOGY_NEIGHBOR' as const, lag_seconds: null, token_cost: tokenCost(edge),
      })),
    ];
    const trimForBudget = (): { used_bytes: number; used_tokens: number } => {
      let current = { bytes: 0, tokens: 0 };
      const recalc = () => {
        const data = graphData(acceptedNodes, acceptedEdges, scoped.process_code, anchor);
        current = { bytes: Buffer.byteLength(canonicalJson(data), 'utf8'), tokens: tokenCost(data) };
      };
      recalc();
      while (current.bytes > budget.max_bytes || current.tokens > budget.max_tokens) {
        let trimmed = false;
        if (acceptedEdges.length > 0) {
          acceptedEdges.sort((left, right) => scoreEdge(left) - scoreEdge(right) || compareText(left.edge_id, right.edge_id));
          const removed = acceptedEdges.shift()!;
          excluded.push({ kind: 'edge', id: removed.edge_id, reason: 'BUDGET_MAX_BYTES_OR_TOKENS' });
          trimmed = true;
        } else if (acceptedNodes.length > 0) {
          acceptedNodes.sort((left, right) => scoreNode(left) - scoreNode(right) || compareText(left.node_id, right.node_id));
          const removed = acceptedNodes.shift()!;
          excluded.push({ kind: 'node', id: removed.node_id, reason: 'BUDGET_MAX_BYTES_OR_TOKENS' });
          for (let i = acceptedEdges.length - 1; i >= 0; i -= 1) {
            const edge = acceptedEdges[i];
            if (edge.from_node === removed.node_id || edge.to_node === removed.node_id) {
              acceptedEdges.splice(i, 1);
              excluded.push({ kind: 'edge', id: edge.edge_id, reason: 'OUTSIDE_SELECTED_NODE_SET' });
            }
          }
          trimmed = true;
        }
        if (!trimmed) throw new GraphProjectionError('C3_RETRIEVAL_BUDGET_EXCEEDED', '剔除所有候选后仍超过图谱检索预算');
        recalc();
      }
      return { used_bytes: current.bytes, used_tokens: current.tokens };
    };
    const usage = trimForBudget();
    const finalIncluded = included().sort((left, right) => compareText(left.kind, right.kind) || compareText(left.id, right.id));
    const finalExcluded = excluded.sort((left, right) => compareText(left.kind, right.kind) || compareText(left.id, right.id) || compareText(left.reason, right.reason));
    const resultBase = {
      process_code: scoped.process_code,
      scope_mode: scoped.scope_mode,
      anchor_node_id: anchor,
      target_field_codes: targetFields,
      nodes: [...acceptedNodes].sort((a, b) => compareText(a.node_id, b.node_id)),
      edges: [...acceptedEdges].sort((a, b) => compareText(a.edge_id, b.edge_id)),
      metrics_by_node: new Map(acceptedNodes.map(node => [node.node_id, scoped.metrics_by_node.get(node.node_id) ?? []])),
      included: finalIncluded,
      excluded: finalExcluded,
      budget: { ...budget, ...usage },
    };
    const hashBase = { ...resultBase, metrics_by_node: undefined };
    return { ...resultBase, canonical_hash: contentSha256(hashBase) };
  }

  /** 当前图谱一次性加载 + 选择的便捷入口，供旧消费者调用。 */
  retrieve(request: GraphRetrievalRequest = {}): GraphRetrievalResult {
    const scoped = this.loadScopedGraph(request);
    return this.selectGraph(scoped, request);
  }

  /** 锚点 IPC 没有显式 process_code 时，先解析锚点归属再检索。 */
  retrieveForAnchor(anchorNodeId: string, request: Omit<GraphRetrievalRequest, 'processCode' | 'anchorNodeId'> = {}): GraphRetrievalResult {
    const scoped = this.loadGraphForAnchor(anchorNodeId, request);
    return this.selectGraph(scoped, { ...request, anchorNodeId });
  }
}

export const contextRetrievalService = new ContextRetrievalService();
