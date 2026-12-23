/**
 * P4-7 · 按参数/设备台账一键自动排版生成新流程图服务
 *
 * - 优先按 `upstream_tag` 构建有向图执行 Kahn 拓扑分层；
 * - 无显式上游关系时按化工标准工艺流（进料/原料 → 输送/调节 → 反应/核心设备 → 换热/分离 → 储罐/出料）自动分层；
 * - 生成确定性、严格无重叠的 `(x, y)` 坐标；
 * - 单事务落库 `process_defs`、`field_dictionary`、`cp_graph_nodes`、`cp_graph_edges`、`cp_graph_node_metrics`，
 *   遵守 `field_code` 全局唯一与审计留痕规范。
 */
import type { NodeType } from '../repositories/graph-repository';
import { normalizeNodeType } from './dict-excel-import-service';

export interface LedgerAutoLayoutItem {
  field_code: string;
  field_name: string;
  unit?: string | null;
  safe_range_min?: number | null;
  safe_range_max?: number | null;
  repeatability_r?: number | null;
  test_method?: string | null;
  equipment_tag?: string | null;
  node_type?: string | null;
  upstream_tag?: string | null;
}

export interface AutoLayoutPlannedNode {
  equipment_tag: string;
  display_name: string;
  node_type: NodeType;
  layer: number;
  x: number;
  y: number;
  metrics: string[];
}

export interface AutoLayoutPlannedEdge {
  from_tag: string;
  to_tag: string;
  edge_type: 'material';
  inferred: boolean;
}

export interface AutoLayoutPlan {
  nodes: AutoLayoutPlannedNode[];
  edges: AutoLayoutPlannedEdge[];
  layer_count: number;
  used_topology_sort: boolean;
  warnings: string[];
}

export interface AutoGenerateGraphInput {
  process_code: string;
  process_name?: string | null;
  mode: 'append' | 'new_process';
  items: LedgerAutoLayoutItem[];
  operator_name?: string;
}

export interface AutoGenerateGraphResult {
  process_code: string;
  process_name: string;
  mode: 'append' | 'new_process';
  created_nodes: number;
  reused_nodes: number;
  created_edges: number;
  saved_fields: number;
  bound_metrics: number;
  skipped_bindings: string[];
  warnings: string[];
  plan: AutoLayoutPlan;
}

export const AUTO_LAYOUT_GEOMETRY = Object.freeze({
  NODE_WIDTH: 180,
  NODE_HEIGHT: 76,
  START_X: 80,
  START_Y: 80,
  COL_GAP: 280,
  ROW_GAP: 140,
});

function defaultStageLayerForType(nodeType: NodeType): number {
  switch (nodeType) {
    case 'source':
      return 0;
    case 'pump':
    case 'valve':
      return 1;
    case 'reactor':
    case 'unit':
      return 2;
    case 'heat-exchanger':
    case 'sample':
      return 3;
    case 'tank':
    case 'sink':
    case 'sensor':
    default:
      return 4;
  }
}

function defaultEquipmentTagForType(nodeType: NodeType): string {
  switch (nodeType) {
    case 'source':
      return '原料进料单元';
    case 'pump':
      return '输送泵组';
    case 'valve':
      return '调节阀组';
    case 'reactor':
      return '反应核心单元';
    case 'heat-exchanger':
      return '换热分离单元';
    case 'sample':
      return '中间采样点';
    case 'tank':
      return '储罐单元';
    case 'sink':
      return '产品出料单元';
    case 'sensor':
      return '在线监测单元';
    case 'unit':
    default:
      return '综合工艺单元';
  }
}

function splitUpstreamTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return String(raw)
    .split(/[,，;；、]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * 纯函数：根据台账计算拓扑分层方案与严格无重叠的确定性 (x, y) 坐标。
 */
export function computeAutoLayoutPlan(items: readonly LedgerAutoLayoutItem[]): AutoLayoutPlan {
  const warnings: string[] = [];
  const nodeMap = new Map<string, {
    equipment_tag: string;
    node_type: NodeType;
    metrics: string[];
    upstreams: Set<string>;
  }>();

  for (const raw of items) {
    const fieldCode = String(raw.field_code || '').trim();
    if (!fieldCode) continue;
    const nodeType = normalizeNodeType(raw.node_type, raw.equipment_tag || raw.field_name);
    const eqTag = String(raw.equipment_tag || '').trim() || defaultEquipmentTagForType(nodeType);

    let entry = nodeMap.get(eqTag);
    if (!entry) {
      entry = {
        equipment_tag: eqTag,
        node_type: nodeType,
        metrics: [],
        upstreams: new Set<string>(),
      };
      nodeMap.set(eqTag, entry);
    } else if (entry.node_type === 'unit' && nodeType !== 'unit') {
      entry.node_type = nodeType;
    }

    if (!entry.metrics.includes(fieldCode)) {
      entry.metrics.push(fieldCode);
    }
    for (const up of splitUpstreamTags(raw.upstream_tag)) {
      if (up !== eqTag) {
        entry.upstreams.add(up);
      }
    }
  }

  // 若 upstream_tag 引用了台账未独立出现的设备，自动补建上游节点
  const missingUpstreams: string[] = [];
  for (const entry of nodeMap.values()) {
    for (const up of entry.upstreams) {
      if (!nodeMap.has(up)) missingUpstreams.push(up);
    }
  }
  for (const up of missingUpstreams) {
    if (!nodeMap.has(up)) {
      nodeMap.set(up, {
        equipment_tag: up,
        node_type: normalizeNodeType(undefined, up),
        metrics: [],
        upstreams: new Set<string>(),
      });
    }
  }

  const tags = Array.from(nodeMap.keys()).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  if (tags.length === 0) {
    return { nodes: [], edges: [], layer_count: 0, used_topology_sort: false, warnings };
  }

  // 收集显式有向边
  const explicitEdges: AutoLayoutPlannedEdge[] = [];
  const outAdj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const tag of tags) {
    outAdj.set(tag, []);
    inDegree.set(tag, 0);
  }
  for (const tag of tags) {
    const entry = nodeMap.get(tag)!;
    const sortedUps = Array.from(entry.upstreams).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    for (const up of sortedUps) {
      if (!nodeMap.has(up)) continue;
      explicitEdges.push({ from_tag: up, to_tag: tag, edge_type: 'material', inferred: false });
      outAdj.get(up)!.push(tag);
      inDegree.set(tag, (inDegree.get(tag) ?? 0) + 1);
    }
  }

  const layerByTag = new Map<string, number>();
  let usedTopologySort = false;
  let finalEdges: AutoLayoutPlannedEdge[] = [];

  if (explicitEdges.length > 0) {
    // Kahn 拓扑分层
    usedTopologySort = true;
    const queue: string[] = [];
    for (const tag of tags) {
      if ((inDegree.get(tag) ?? 0) === 0) {
        queue.push(tag);
        layerByTag.set(tag, 0);
      }
    }
    const visited = new Set<string>();
    while (queue.length > 0) {
      const u = queue.shift()!;
      visited.add(u);
      const uLayer = layerByTag.get(u) ?? 0;
      for (const v of outAdj.get(u) || []) {
        const nextLayer = Math.max(layerByTag.get(v) ?? 0, uLayer + 1);
        layerByTag.set(v, nextLayer);
        const rem = (inDegree.get(v) ?? 1) - 1;
        inDegree.set(v, rem);
        if (rem === 0) {
          queue.push(v);
        }
      }
    }
    // 环路兜底：若有节点未进入拓扑序，按设备标准流阶段回退分配层号
    if (visited.size < tags.length) {
      warnings.push('检测到上游关系存在环路，已对环内节点自动回退按标准工艺流分层');
      for (const tag of tags) {
        if (!visited.has(tag)) {
          const entry = nodeMap.get(tag)!;
          layerByTag.set(tag, defaultStageLayerForType(entry.node_type));
        }
      }
    }
    finalEdges = explicitEdges;
  } else {
    // 无显式上游：按化工标准工艺流自动分层
    for (const tag of tags) {
      const entry = nodeMap.get(tag)!;
      layerByTag.set(tag, defaultStageLayerForType(entry.node_type));
    }
  }

  // 压缩空层使层号连续（0, 1, 2, ...）
  const distinctLayers = Array.from(new Set(Array.from(layerByTag.values()))).sort((a, b) => a - b);
  const compactMap = new Map<number, number>();
  distinctLayers.forEach((rawLayer, idx) => compactMap.set(rawLayer, idx));

  const layers: string[][] = distinctLayers.map(() => []);
  for (const tag of tags) {
    const compacted = compactMap.get(layerByTag.get(tag) ?? 0) ?? 0;
    layerByTag.set(tag, compacted);
    layers[compacted].push(tag);
  }

  // 无显式上游时，在相邻层间生成主工艺流连线（避免节点散落孤立）
  if (!usedTopologySort && layers.length > 1) {
    for (let li = 0; li < layers.length - 1; li++) {
      const curr = layers[li];
      const next = layers[li + 1];
      if (curr.length === 1) {
        for (const dst of next) {
          finalEdges.push({ from_tag: curr[0], to_tag: dst, edge_type: 'material', inferred: true });
        }
      } else if (next.length === 1) {
        for (const src of curr) {
          finalEdges.push({ from_tag: src, to_tag: next[0], edge_type: 'material', inferred: true });
        }
      } else {
        const pairs = Math.max(curr.length, next.length);
        for (let i = 0; i < pairs; i++) {
          const src = curr[Math.min(i, curr.length - 1)];
          const dst = next[Math.min(i, next.length - 1)];
          if (!finalEdges.some(e => e.from_tag === src && e.to_tag === dst)) {
            finalEdges.push({ from_tag: src, to_tag: dst, edge_type: 'material', inferred: true });
          }
        }
      }
    }
  }

  // 计算确定性无重叠坐标（垂直居中对齐）
  const maxRowsInAnyLayer = Math.max(...layers.map(l => l.length), 1);
  const totalCanvasHeight = (maxRowsInAnyLayer - 1) * AUTO_LAYOUT_GEOMETRY.ROW_GAP;

  const plannedNodes: AutoLayoutPlannedNode[] = [];
  for (let col = 0; col < layers.length; col++) {
    const colTags = layers[col];
    const colHeight = (colTags.length - 1) * AUTO_LAYOUT_GEOMETRY.ROW_GAP;
    const yOffset = Math.round((totalCanvasHeight - colHeight) / 2);
    const x = AUTO_LAYOUT_GEOMETRY.START_X + col * AUTO_LAYOUT_GEOMETRY.COL_GAP;

    for (let row = 0; row < colTags.length; row++) {
      const tag = colTags[row];
      const entry = nodeMap.get(tag)!;
      const y = AUTO_LAYOUT_GEOMETRY.START_Y + yOffset + row * AUTO_LAYOUT_GEOMETRY.ROW_GAP;
      plannedNodes.push({
        equipment_tag: tag,
        display_name: tag,
        node_type: entry.node_type,
        layer: col,
        x,
        y,
        metrics: [...entry.metrics],
      });
    }
  }

  return {
    nodes: plannedNodes,
    edges: finalEdges,
    layer_count: layers.length,
    used_topology_sort: usedTopologySort,
    warnings,
  };
}

/**
 * 事务落库：按台账自动排版生成/追加工艺流程图、字段字典与节点测点绑定。
 */
export function autoGenerateGraphFromLedger(input: AutoGenerateGraphInput): AutoGenerateGraphResult {
  const processCode = String(input.process_code || '').trim();
  if (!processCode) {
    throw new Error('工艺编码不能为空');
  }
  const processName = String(input.process_name || '').trim() || processCode;
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('台账条目不能为空');
  }

  const plan = computeAutoLayoutPlan(input.items);
  if (plan.nodes.length === 0) {
    throw new Error('未解析出任何有效设备节点');
  }

  const { getDatabase } = require('../main/database') as typeof import('../main/database');
  const { graphRepository } = require('../repositories/graph-repository') as typeof import('../repositories/graph-repository');
  const { auditRepository } = require('../repositories/audit-repository') as typeof import('../repositories/audit-repository');
  const { industrialQuantityService } = require('./industrial-quantity-service') as typeof import('./industrial-quantity-service');

  const db = getDatabase();
  const warnings = [...plan.warnings];
  const skippedBindings: string[] = [];

  const txResult = db.transaction(() => {
    // 1. 确保 process_defs 存在目标工艺
    db.prepare(`
      INSERT OR IGNORE INTO process_defs
        (process_code, process_name, industry, is_builtin, sort_order)
      VALUES (?, ?, 'custom', 0, 50)
    `).run(processCode, processName);

    // 2. 批量 upsert 字段字典（记录跨工艺命名空间后的真实 field_code）
    const resolvedFieldCodeByRaw = new Map<string, string>();
    let savedFields = 0;
    for (const item of input.items) {
      const rawCode = String(item.field_code || '').trim();
      if (!rawCode) continue;
      if (item.safe_range_min != null && item.safe_range_max != null && item.safe_range_min > item.safe_range_max) {
        throw new Error(`字段 ${rawCode} 区间不合法：下限不能大于上限`);
      }
      const saved = graphRepository.upsertField({
        field_code: rawCode,
        field_name: String(item.field_name || rawCode).trim() || rawCode,
        unit: item.unit ?? null,
        safe_range_min: item.safe_range_min ?? null,
        safe_range_max: item.safe_range_max ?? null,
        repeatability_r: item.repeatability_r ?? null,
        test_method: item.test_method ?? null,
        process_code: processCode,
      });
      resolvedFieldCodeByRaw.set(rawCode, saved.field_code);
      savedFields++;
    }

    // 3. 写入或复用节点
    const existingNodes = graphRepository.listAllNodes(processCode);
    const existingByCode = new Map<string, string>();
    let maxExistingY = 0;
    for (const n of existingNodes) {
      if (n.node_code) existingByCode.set(n.node_code, n.node_id);
      if (n.display_name && !existingByCode.has(n.display_name)) existingByCode.set(n.display_name, n.node_id);
      if (Number.isFinite(n.y) && n.y > maxExistingY) maxExistingY = n.y;
    }
    const appendYOffset = (input.mode === 'append' && existingNodes.length > 0)
      ? Math.round(maxExistingY + AUTO_LAYOUT_GEOMETRY.ROW_GAP * 1.5)
      : 0;

    const nodeIdByTag = new Map<string, string>();
    let createdNodes = 0;
    let reusedNodes = 0;
    for (const pn of plan.nodes) {
      const existingId = input.mode === 'append' ? existingByCode.get(pn.equipment_tag) : undefined;
      if (existingId) {
        nodeIdByTag.set(pn.equipment_tag, existingId);
        reusedNodes++;
      } else {
        const created = graphRepository.addNode({
          nodeType: pn.node_type,
          displayName: pn.display_name,
          nodeCode: pn.equipment_tag,
          x: pn.x,
          y: pn.y + appendYOffset,
          z: 0,
          processCode,
        });
        nodeIdByTag.set(pn.equipment_tag, created.node_id);
        createdNodes++;
      }
    }

    // 4. 写入连线（跳过已存在同向同类型边）
    let createdEdges = 0;
    for (const pe of plan.edges) {
      const fromId = nodeIdByTag.get(pe.from_tag);
      const toId = nodeIdByTag.get(pe.to_tag);
      if (!fromId || !toId || fromId === toId) continue;
      if (graphRepository.findActiveEdge(fromId, toId, pe.edge_type)) continue;
      graphRepository.addEdge({
        fromNode: fromId,
        toNode: toId,
        edgeType: pe.edge_type,
      });
      createdEdges++;
    }

    // 5. 绑定测点（严守 field_code 全局唯一）
    let boundMetrics = 0;
    for (const pn of plan.nodes) {
      const nodeId = nodeIdByTag.get(pn.equipment_tag);
      if (!nodeId) continue;
      let sortOrder = 0;
      for (const rawCode of pn.metrics) {
        const resolvedCode = resolvedFieldCodeByRaw.get(rawCode) || rawCode;
        const boundNodes = graphRepository.listNodesByField(resolvedCode);
        const otherNodes = boundNodes.filter(id => id !== nodeId);
        if (otherNodes.length > 0) {
          skippedBindings.push(resolvedCode);
          warnings.push(`字段 ${resolvedCode} 已绑定到其他节点，已跳过重复绑定`);
          continue;
        }
        graphRepository.bindMetric({
          node_id: nodeId,
          field_code: resolvedCode,
          sort_order: sortOrder++,
        });
        boundMetrics++;
      }
    }

    auditRepository.writeAuditLog({
      action_code: 'GRAPH_AUTO_GENERATED_FROM_LEDGER',
      action_target_type: 'process',
      action_target_uuid: processCode,
      operator_name: input.operator_name || '系统',
      detail_json: JSON.stringify({
        process_code: processCode,
        process_name: processName,
        mode: input.mode,
        created_nodes: createdNodes,
        reused_nodes: reusedNodes,
        created_edges: createdEdges,
        saved_fields: savedFields,
        bound_metrics: boundMetrics,
      }),
    });

    return { createdNodes, reusedNodes, createdEdges, savedFields, boundMetrics };
  })();

  industrialQuantityService.clearCache();

  return {
    process_code: processCode,
    process_name: processName,
    mode: input.mode,
    created_nodes: txResult.createdNodes,
    reused_nodes: txResult.reusedNodes,
    created_edges: txResult.createdEdges,
    saved_fields: txResult.savedFields,
    bound_metrics: txResult.boundMetrics,
    skipped_bindings: skippedBindings,
    warnings,
    plan,
  };
}
