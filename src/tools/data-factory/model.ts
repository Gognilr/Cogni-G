/**
 * 数据工厂 · 领域模型与场景契约（V6.0 DF1）
 *
 * 本文件定义：①场景配置 scenario.json 的 TS 契约；②拓扑模型（TopologyModel，
 * 流水线 stage ① 产物）；③从 .cgpack 或内联 JSON 解析拓扑的纯函数。
 *
 * 「工厂对拓扑零假设」（架构 §3.1）：不识别「焦炭塔」这类语义，只认结构角色
 * （source/transform/buffer/sink）。角色由场景声明或按边方向推断。**禁写死针状焦拓扑**。
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ExprNode } from '../../services/expression-ast';

export const FACTORY_VERSION = 'df-1.0.0';

// ─── 拓扑模型（stage ① 产物） ───────────────────────────────────────────────

export type NodeRole = 'source' | 'transform' | 'buffer' | 'sink' | 'passthrough';

export interface FactoryField {
  field_code: string;
  field_name: string;
  unit: string | null;
  standard_field_type: string | null;
  field_category: string | null; // raw_material/process/intermediate/product
  precision_abs: number | null;  // 仪表精度/方法再现性；缺失走场景 field_precision 覆盖
}

export interface FactoryNode {
  node_id: string;
  node_code: string;
  display_name: string;
  role: NodeRole;
}

export interface FactoryEdge {
  edge_id: string;
  from_node: string;
  to_node: string;
  medium: string | null;
}

export interface TopologyModel {
  nodes: FactoryNode[];
  edges: FactoryEdge[];
  fields: Map<string, FactoryField>;
  /** node_id → 绑定该节点的 field_code 列表（来自 node_metrics） */
  nodeFields: Map<string, string[]>;
  /** 机理传播序（拓扑排序后的 node_id；含环时回退声明序并置 warning） */
  order: string[];
  warnings: string[];
}

// ─── 场景契约 scenario.json ─────────────────────────────────────────────────

export interface SetpointDist { mean: number; sd?: number; min?: number; max?: number; }

export interface RegimeCfg {
  name: string;
  weight: number;
  /** field_code → 设定点分布（进入机理上下文的工况参数） */
  setpoints: Record<string, SetpointDist>;
}

export interface TransformOutputCfg {
  name: string;
  /** 收率关联式（数值 AST，求值 ∈[0,1] 视作质量分率）；closing 输出不需要 */
  yield_expr?: ExprNode;
  /** 闭合流股：吸收守恒残差 = 1 - Σ其余收率（每个 transform 恰好一个） */
  closing?: boolean;
  /** 是否为对外产品（进产量/化验/经济）；否则为损耗/循环等未测流股 */
  is_product?: boolean;
  /** 产品化验批号类型标签（生焦/煅后焦/…），仅 is_product 用 */
  batch_type?: string;
}

export interface QualityCfg { field_code: string; expr: ExprNode; }

export interface TransformCfg {
  node_id: string;
  outputs: TransformOutputCfg[];
  qualities?: QualityCfg[];
}

export interface DcsTagCfg {
  field_code: string;
  tag: string;
  /** setpoint=取该字段的 regime 设定点为基准；constant=常量基准 */
  source: { kind: 'setpoint' } | { kind: 'constant'; mean: number; sd?: number };
  /** 一阶惯性时间常数（分钟），控制向基准逼近的速度；默认 30 */
  tau_min?: number;
  /** 过程波动标准差（工程量纲）；默认 0 */
  process_sd?: number;
}

export interface MaterialCfg {
  suppliers: string[];
  grade: string;
  material_name: string;
  /** 化验项分布：field_code → 分布（每采购批一次真值） */
  assay_fields: Record<string, SetpointDist>;
  arrival_every_days: number;
  lot_size_t: number;
  /** 每生产周期进料质量分布（t）——机理层守恒的物料基准 M_in */
  feed_mass_per_cycle_t: SetpointDist;
  /** 掺混：在此缓冲节点把最近若干采购批按等比混合成进料批 */
  blend: { tank_node: string; lots_per_blend: number };
}

export interface LabMethodCfg { method_no: string; precision?: number; }

export interface LabCfg {
  methods: Record<string, LabMethodCfg>;
  sampling_lag_hours: { mean: number; sd?: number };
}

export interface PriceCfg {
  name: string; category: string; unit: string; price: number; kind: string;
  from_day: number; to_day: number; note?: string;
}

export interface CalendarCfg {
  cycle_hours: number;
  sample_interval_min: number;
  shifts?: string[];
  /** 检修窗（生产日序，含端点跳过，不产周期） */
  maintenance_windows?: { start_day: number; end_day: number }[];
}

export interface ScenarioTopologyInline {
  fields: FactoryField[];
  nodes: { node_id: string; node_code: string; display_name: string }[];
  edges: FactoryEdge[];
  node_metrics: { node_id: string; field_code: string }[];
}

export interface Scenario {
  dataset_id: string;
  seed: number;
  epoch: string;          // ISO；工厂内所有时间由此推导
  span_days: number;
  /** 拓扑来源：pack=.cgpack 路径（相对场景文件）；inline=内联组态导出 JSON */
  pack?: string;
  inline?: ScenarioTopologyInline;
  roles?: Record<string, NodeRole>;
  /** 覆盖/补齐字段 precision_abs（.cgpack 常为 null） */
  field_precision?: Record<string, number>;
  regimes: RegimeCfg[];
  transforms: TransformCfg[];
  calendar: CalendarCfg;
  materials: MaterialCfg;
  dcs: { tags: DcsTagCfg[]; feed_mass_field?: string };
  lab: LabCfg;
  economics: { prices: PriceCfg[] };
  defects: unknown[];     // DF2 填充；DF1 期必须为空数组
}

// ─── .cgpack / 内联 → TopologyModel ─────────────────────────────────────────

interface CgpackNode { node_id: string; node_code: string; display_name: string; node_type?: string; }
interface CgpackEdge { edge_id: string; from_node: string; to_node: string; medium?: string | null; }
interface CgpackMetric { node_id: string; field_code: string; }
interface CgpackField {
  field_code: string; field_name: string; unit?: string | null;
  standard_field_type?: string | null; field_category?: string | null; precision_abs?: number | null;
}

/** 读取 .cgpack（JSON 明文，payload.* 为图谱数据）并归一为拓扑原料。 */
function loadPackPayload(packPath: string): {
  nodes: CgpackNode[]; edges: CgpackEdge[]; metrics: CgpackMetric[]; fields: CgpackField[];
} {
  const raw = JSON.parse(fs.readFileSync(packPath, 'utf8')) as { payload?: Record<string, unknown> };
  const p = raw.payload;
  if (!p) throw new Error(`cgpack 缺少 payload：${packPath}`);
  return {
    nodes: (p.graph_nodes as CgpackNode[]) ?? [],
    edges: (p.graph_edges as CgpackEdge[]) ?? [],
    metrics: (p.node_metrics as CgpackMetric[]) ?? [],
    fields: (p.field_dictionary as CgpackField[]) ?? [],
  };
}

/** 按边方向推断结构角色（无入边=source，无出边=sink，否则 transform）。声明优先。 */
function inferRoles(
  nodes: { node_id: string }[],
  edges: FactoryEdge[],
  declared: Record<string, NodeRole> | undefined,
): Map<string, NodeRole> {
  const indeg = new Map<string, number>();
  const outdeg = new Map<string, number>();
  for (const n of nodes) { indeg.set(n.node_id, 0); outdeg.set(n.node_id, 0); }
  for (const e of edges) {
    outdeg.set(e.from_node, (outdeg.get(e.from_node) ?? 0) + 1);
    indeg.set(e.to_node, (indeg.get(e.to_node) ?? 0) + 1);
  }
  const roles = new Map<string, NodeRole>();
  for (const n of nodes) {
    if (declared && declared[n.node_id]) { roles.set(n.node_id, declared[n.node_id]); continue; }
    const i = indeg.get(n.node_id) ?? 0;
    const o = outdeg.get(n.node_id) ?? 0;
    if (i === 0 && o > 0) roles.set(n.node_id, 'source');
    else if (o === 0 && i > 0) roles.set(n.node_id, 'sink');
    else roles.set(n.node_id, 'passthrough');
  }
  return roles;
}

/** Kahn 拓扑排序；含环时回退声明序并 warning（机理传播仍可跑，只是无严格序保证）。 */
function topoOrder(nodeIds: string[], edges: FactoryEdge[], warnings: string[]): string[] {
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) { indeg.set(id, 0); adj.set(id, []); }
  for (const e of edges) {
    if (!indeg.has(e.from_node) || !indeg.has(e.to_node)) continue;
    adj.get(e.from_node)!.push(e.to_node);
    indeg.set(e.to_node, (indeg.get(e.to_node) ?? 0) + 1);
  }
  const queue = nodeIds.filter((id) => (indeg.get(id) ?? 0) === 0);
  const out: string[] = [];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    for (const nxt of adj.get(id) ?? []) {
      indeg.set(nxt, (indeg.get(nxt) ?? 0) - 1);
      if ((indeg.get(nxt) ?? 0) === 0) queue.push(nxt);
    }
  }
  if (out.length !== nodeIds.length) {
    warnings.push(`拓扑存在环或反馈回路，${nodeIds.length - out.length} 个节点未进入严格拓扑序，回退声明序`);
    for (const id of nodeIds) if (!seen.has(id)) out.push(id);
  }
  return out;
}

/** 场景 → 拓扑模型（stage ①）。校验 transform/quality/setpoint 引用的 field_code 均存在。 */
export function buildTopology(scenario: Scenario, packDir: string): TopologyModel {
  const warnings: string[] = [];
  let rawNodes: CgpackNode[];
  let rawEdges: FactoryEdge[];
  let rawMetrics: CgpackMetric[];
  let rawFields: CgpackField[];

  if (scenario.inline) {
    rawNodes = scenario.inline.nodes;
    rawEdges = scenario.inline.edges;
    rawMetrics = scenario.inline.node_metrics;
    rawFields = scenario.inline.fields;
  } else if (scenario.pack) {
    const packPath = path.resolve(packDir, scenario.pack);
    const loaded = loadPackPayload(packPath);
    rawNodes = loaded.nodes;
    rawEdges = loaded.edges.map((e) => ({ edge_id: e.edge_id, from_node: e.from_node, to_node: e.to_node, medium: e.medium ?? null }));
    rawMetrics = loaded.metrics;
    rawFields = loaded.fields;
  } else {
    throw new Error('场景必须提供 pack 或 inline 之一作为拓扑来源');
  }

  // 字段字典（应用 field_precision 覆盖）
  const fields = new Map<string, FactoryField>();
  for (const f of rawFields) {
    const override = scenario.field_precision?.[f.field_code];
    fields.set(f.field_code, {
      field_code: f.field_code,
      field_name: f.field_name,
      unit: f.unit ?? null,
      standard_field_type: f.standard_field_type ?? null,
      field_category: f.field_category ?? null,
      precision_abs: override !== undefined ? override : (f.precision_abs ?? null),
    });
  }

  const roles = inferRoles(rawNodes, rawEdges, scenario.roles);
  const nodes: FactoryNode[] = rawNodes.map((n) => ({
    node_id: n.node_id,
    node_code: n.node_code,
    display_name: n.display_name,
    role: roles.get(n.node_id) ?? 'passthrough',
  }));

  // transform 声明的节点强制角色 transform（覆盖推断），并校验存在
  const nodeById = new Map(nodes.map((n) => [n.node_id, n]));
  for (const tr of scenario.transforms) {
    const node = nodeById.get(tr.node_id);
    if (!node) throw new Error(`transforms 引用了不存在的节点：${tr.node_id}`);
    node.role = 'transform';
  }

  const nodeFields = new Map<string, string[]>();
  for (const m of rawMetrics) {
    if (!nodeFields.has(m.node_id)) nodeFields.set(m.node_id, []);
    nodeFields.get(m.node_id)!.push(m.field_code);
  }

  const order = topoOrder(nodes.map((n) => n.node_id), rawEdges, warnings);
  return { nodes, edges: rawEdges, fields, nodeFields, order, warnings };
}
