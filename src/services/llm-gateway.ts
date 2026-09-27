/**
 * llm-gateway.ts
 * Phase 9-T2（V3.0）：图拓扑感知脱敏网关 — YAML Prompt 蜕变范式
 *
 * 职责：
 *   将 GraphRAG 子图 + 时序动态数据 + ObfuscationContext 组合为四段结构化 YAML 指令，
 *   作为大模型的 System Prompt 注入，替代现有的 JSON+文本混合 process_graph 占位符。
 *
 * 四段 YAML 结构（来源：V5.1 §3.2）：
 *   1. [Role Definition & Directives]     — 铁律：只用代号，强制 JSON 输出
 *   2. [Spatial Topology Network]         — 脱敏后的边拓扑 + 极值约束归一化
 *   3. [Spatio-Temporal Dynamics]         — 各节点偏离度 + 微积分自然语言描述
 *   4. [Inference Task]                   — 锚点异常描述 + 输出格式约束
 *
 * 使用场景：
 *   当 task_context.graph_subgraph 非空时，由 external-model-call-service.ts 调用；
 *   图谱为空时回退到现有 JSON Prompt 路径（零回归风险）。
 *
 * 纯函数设计：无副作用，不写数据库，不调 IPC。
 */

import type { GraphNode, GraphEdge } from '../repositories/graph-repository';
import type { ProcessMetricValue } from '../shared/types/process';
import { ObfuscationContext } from './obfuscation-engine';
import {
  computeTemporalDerivatives,
  computeNormalizedDeviation,
  trendTagToLabel,
  isValidTrendTag,
  type TrendTag,
} from './temporal-calculator';

// ─── 输入类型 ─────────────────────────────────────────────────────────────────

export interface SubgraphContext {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** 异常锚点节点 ID（通常为质量守恒违规最严重的节点） */
  anchorNodeId?: string | null;
}

/**
 * 单个指标的时序快照（来自 task_process_metric_values）。
 * 只传 is_external_send=1 的字段（过滤保密字段）。
 */
export interface TemporalMetricSnapshot {
  field_code: string;
  field_name: string;
  /** 关联的图谱节点 ID（通过 linked_field_code 反查） */
  linked_node_id?: string | null;
  current_value: number | null;     // T₀
  value_t_minus_1: number | null;   // T-1
  value_t_minus_2: number | null;   // T-2
  sample_interval_mins: number | null;
  operator_trend_tag: string | null;
  min_value: number | null;
  max_value: number | null;
  unit: string | null;
}

export interface LlmGatewayInput {
  taskId: number;
  /** 任务目标描述（用于 Inference Task 段） */
  taskObjective: string;
  subgraph: SubgraphContext;
  temporalMetrics: TemporalMetricSnapshot[];
  obfuscationCtx: ObfuscationContext;
}

// ─── 输出类型 ─────────────────────────────────────────────────────────────────

export interface LlmGatewayOutput {
  /** 完整 System Prompt（YAML 格式，四段合并） */
  systemPrompt: string;
  /** 是否启用了图拓扑感知路径（false = 图谱为空，已回退） */
  graphMode: boolean;
  /** 注册的节点数（调试用） */
  nodeCount: number;
  /** 注册的介质数（调试用） */
  fluidCount: number;
}

// ─── 主函数 ───────────────────────────────────────────────────────────────────

/**
 * 构建四段结构化 YAML Prompt（YAML 蜕变范式主入口）。
 *
 * @param input 包含子图、时序快照、混淆上下文的输入包
 * @returns 含 systemPrompt 的输出对象
 */
export function buildStructuredPrompt(input: LlmGatewayInput): LlmGatewayOutput {
  const { taskId, taskObjective, subgraph, temporalMetrics, obfuscationCtx } = input;

  if (!subgraph.nodes || subgraph.nodes.length === 0) {
    return {
      systemPrompt: '',
      graphMode: false,
      nodeCount: 0,
      fluidCount: 0,
    };
  }

  // ── 第一步：为所有节点注册别名 ──────────────────────────────────────────────
  const nodeAliasMap = new Map<string, string>(); // nodeId → alias
  for (const node of subgraph.nodes) {
    const alias = obfuscationCtx.aliasNode(node.node_id, node.display_name, node.node_code);
    nodeAliasMap.set(node.node_id, alias);
  }

  // 边中出现的介质也需要注册
  for (const edge of subgraph.edges) {
    if (edge.medium) {
      obfuscationCtx.aliasFluid(edge.medium);
    }
  }

  // 锚点别名
  const anchorAlias = subgraph.anchorNodeId
    ? (nodeAliasMap.get(subgraph.anchorNodeId) ?? null)
    : null;

  // ── 第二步：构建 Section 1 — Role Definition & Directives ──────────────────
  const section1 = buildSection1();

  // ── 第三步：构建 Section 2 — Spatial Topology Network ─────────────────────
  const section2 = buildSection2(subgraph, nodeAliasMap, obfuscationCtx, anchorAlias);

  // ── 第四步：构建 Section 3 — Spatio-Temporal Dynamics ─────────────────────
  const section3 = buildSection3(subgraph.nodes, temporalMetrics, nodeAliasMap, obfuscationCtx);

  // ── 第五步：构建 Section 4 — Inference Task ───────────────────────────────
  const section4 = buildSection4(taskObjective, anchorAlias, temporalMetrics, nodeAliasMap, obfuscationCtx);

  const systemPrompt = [section1, section2, section3, section4].join('\n\n');

  return {
    systemPrompt,
    graphMode: true,
    nodeCount: obfuscationCtx.nodeCount,
    fluidCount: obfuscationCtx.fluidCount,
  };
}

// ─── Section 1: Role Definition & Directives ─────────────────────────────────

function buildSection1(): string {
  return [
    '# [Section 1: Role Definition & Directives]',
    'role_definition:',
    '  system: "化工过程优化专家，具备精炼/聚合/传热工艺的第一原理推理与逆向溯因能力"',
    '  iron_rules:',
    '    - "在所有分析和输出中，只使用 Node_XXXXXXXX 格式的节点代号和 Fluid_XXXX 格式的介质代号"',
    '    - "禁止猜测或输出任何真实设备位号（如 R-101）、介质名称或供应商信息"',
    '    - "数值偏离度定义：(当前值 - 区间中点) / (最大值 - 最小值)，正值=偏高，负值=偏低"',
    '    - "必须严格输出 JSON 格式，结构为 {target_node, action_type, target_metric, reasoning_chain}"',
    '    - "action_type 只能是 INCREASE / DECREASE / HOLD 三选一"',
    '    - "reasoning_chain 必须覆盖：①异常传播路径 ②物理机制解释 ③调控建议的定量依据"',
  ].join('\n');
}

// ─── Section 2: Spatial Topology Network ─────────────────────────────────────

function buildSection2(
  subgraph: SubgraphContext,
  nodeAliasMap: Map<string, string>,
  ctx: ObfuscationContext,
  anchorAlias: string | null,
): string {
  const lines: string[] = [
    '# [Section 2: Spatial Topology Network]',
    'spatial_topology:',
  ];

  if (anchorAlias) {
    lines.push(`  anchor_node: "${anchorAlias}"  # 当前异常锚点`);
  }

  // 节点列表（脱敏后）
  lines.push('  nodes:');
  for (const node of subgraph.nodes) {
    const alias = nodeAliasMap.get(node.node_id) ?? node.node_id;
    lines.push(`    - code: "${alias}"`);
    lines.push(`      type: "${node.node_type}"`);
    lines.push(`      z_level: ${node.z != null ? node.z.toFixed(1) : '0.0'}`);

    // 物理约束（归一化后的极值区间，不包含原始量纲）
    if (node.physical_constraints_json) {
      try {
        const pc = JSON.parse(node.physical_constraints_json) as Record<string, unknown>;
        const keys = Object.keys(pc).slice(0, 3);
        if (keys.length > 0) {
          lines.push('      limit_constraints:');
          for (const k of keys) {
            // 只输出极值区间宽度（不含原始中点值，避免反推真实量纲）
            lines.push(`        ${_safeKey(k)}: "see industrial_limits"`);
          }
        }
      } catch { /* 忽略格式错误 */ }
    }
  }

  // 边列表（脱敏后）
  lines.push('  edges:');
  for (const edge of subgraph.edges) {
    const fromAlias = nodeAliasMap.get(edge.from_node) ?? edge.from_node;
    const toAlias   = nodeAliasMap.get(edge.to_node)   ?? edge.to_node;
    lines.push(`    - from: "${fromAlias}"`);
    lines.push(`      to: "${toAlias}"`);
    lines.push(`      type: "${edge.edge_type}"`);

    // 介质洗稿
    if (edge.medium) {
      const fluidAlias = ctx.aliasFluid(edge.medium);
      lines.push(`      medium: "${fluidAlias}"`);
    }

    // 设计参数 — 通过 industrial_limits 归一化偏离度后输出；无极值记录时省略，防止原始工程参数泄露
    if (edge.design_pressure != null) {
      const normP = ctx.normalizeDimension(edge.design_pressure, 'design_pressure');
      if (normP !== null) {
        lines.push(`      design_pressure_norm: ${normP.deviation.toFixed(4)}`);
      }
    }
    if (edge.design_temperature != null) {
      const normT = ctx.normalizeDimension(edge.design_temperature, 'design_temperature');
      if (normT !== null) {
        lines.push(`      design_temperature_norm: ${normT.deviation.toFixed(4)}`);
      }
    }

    // 流量：与设计参数同一口径——能按 industrial_limits 归一化才输出，否则省略。
    // V6.8 Z1：此前「归一化或原值」直接输出原始工程流量，名字却叫 flow_normalized。
    if (edge.flow_quantity != null) {
      const normF = ctx.normalizeDimension(edge.flow_quantity, 'flow_quantity');
      if (normF !== null) {
        lines.push(`      flow_normalized: ${normF.deviation.toFixed(4)}`);
      }
    }

    if (edge.is_feedback_loop) {
      lines.push('      feedback_loop: true');
    }
  }

  return lines.join('\n');
}

// ─── Section 3: Spatio-Temporal Dynamics ──────────────────────────────────────

function buildSection3(
  nodes: GraphNode[],
  temporalMetrics: TemporalMetricSnapshot[],
  nodeAliasMap: Map<string, string>,
  ctx: ObfuscationContext,
): string {
  const lines: string[] = [
    '# [Section 3: Spatio-Temporal Dynamics]',
    'spatio_temporal_dynamics:',
    '  observation_interval: "T-2 → T-1 → T₀（最早 → 最近）"',
    '  metrics:',
  ];

  // 为每个有时序数据的指标生成时空动态描述
  let metricsAdded = 0;
  for (const m of temporalMetrics) {
    // 至少需要 T₀ 当前值
    if (m.current_value == null) continue;

    // 混淆字段代码：用 ObfuscationContext 自增别名（单上下文唯一、无碰撞、可还原）
    const fieldAlias = ctx.aliasField(m.field_code);

    // 计算微积分导数
    const intervalMins = m.sample_interval_mins ?? 120;
    const derivs = computeTemporalDerivatives(
      m.current_value,
      m.value_t_minus_1,
      m.value_t_minus_2,
      intervalMins,
      '', // 单位不透传给 LLM（防止量纲泄露）
    );

    // 计算各时刻归一化偏离度
    const dev0 = computeNormalizedDeviation(m.current_value, m.min_value, m.max_value);
    const dev1 = m.value_t_minus_1 != null
      ? computeNormalizedDeviation(m.value_t_minus_1, m.min_value, m.max_value)
      : null;
    const dev2 = m.value_t_minus_2 != null
      ? computeNormalizedDeviation(m.value_t_minus_2, m.min_value, m.max_value)
      : null;

    // 找关联节点别名
    const linkedNodeAlias = m.linked_node_id
      ? (nodeAliasMap.get(m.linked_node_id) ?? null)
      : _findLinkedNodeAlias(m.field_code, nodes, nodeAliasMap);

    lines.push(`    - field_code: "${fieldAlias}"`);
    if (linkedNodeAlias) {
      lines.push(`      node: "${linkedNodeAlias}"`);
    }
    if (dev0 !== null) {
      lines.push(`      deviation_t0: ${_fmtDev(dev0)}`);
    }
    if (dev1 !== null) {
      lines.push(`      deviation_t1: ${_fmtDev(dev1)}`);
    }
    if (dev2 !== null) {
      lines.push(`      deviation_t2: ${_fmtDev(dev2)}`);
    }
    // V6.8 Z1 ⑨：本段只允许无量纲量出境。此前 rate/accel 是原单位下的每小时变化量（名字叫
    // dimensionless 其实不是），temporal_description 直接拼了原值（「当前值 504.92，无历史时序」）——
    // 同一字段在字段映射里走仿射变换，这里却把明文交了出去（装机外发预览实测）。
    // 速率/加速度按该字段安全范围宽度归一化（与 deviation_t* 同一尺度），取不到范围就不写；
    // 描述只保留趋势与发散状态，不含任何数值。
    const range = (m.max_value != null && m.min_value != null) ? m.max_value - m.min_value : null;
    const perRange = (v: number): string => {
      const x = Math.round((v / (range as number)) * 1e4) / 1e4;
      return `${x >= 0 ? '+' : ''}${x}`;
    };
    if (derivs.rate_per_hour !== null && range !== null && range > 0) {
      lines.push(`      rate_dimensionless: ${perRange(derivs.rate_per_hour)}  # 每小时变化量 / 安全范围宽度`);
    }
    if (derivs.acceleration !== null && range !== null && range > 0) {
      lines.push(`      accel_dimensionless: ${perRange(derivs.acceleration)}`);
    }
    lines.push(`      divergence_status: "${derivs.divergence}"`);
    lines.push(`      temporal_description: "${outboundTemporalDescription(derivs.rate_per_hour, derivs.divergence)}"`);

    // 操作员趋势标签
    if (m.operator_trend_tag && isValidTrendTag(m.operator_trend_tag)) {
      const trendLabel = trendTagToLabel(m.operator_trend_tag as TrendTag);
      lines.push(`      operator_trend: "${m.operator_trend_tag}"  # ${trendLabel}`);
    }

    metricsAdded++;
    if (metricsAdded >= 20) break; // 上限 20 个指标，避免 token 溢出
  }

  if (metricsAdded === 0) {
    lines.push('    []  # 暂无时序数据（可在"任务数据编辑"页录入 T-2/T-1/T₀ 快照）');
  }

  return lines.join('\n');
}

// ─── Section 4: Inference Task ────────────────────────────────────────────────

function buildSection4(
  taskObjective: string,
  anchorAlias: string | null,
  temporalMetrics: TemporalMetricSnapshot[],
  nodeAliasMap: Map<string, string>,
  obfuscationCtx: ObfuscationContext,
): string {
  // 找偏离度最大的指标作为异常摘要
  let worstFieldAlias = '';
  let worstDev = 0;
  for (const m of temporalMetrics) {
    if (m.current_value == null) continue;
    const dev = computeNormalizedDeviation(m.current_value, m.min_value, m.max_value);
    if (dev !== null && Math.abs(dev) > Math.abs(worstDev)) {
      worstDev = dev;
      worstFieldAlias = obfuscationCtx.aliasField(m.field_code);
    }
  }

  const anchorLine = anchorAlias
    ? `  anchor_anomaly: "${anchorAlias} 节点关键指标偏离度 ${_fmtDev(worstDev)}，超出安全范围"`
    : '  anchor_anomaly: "（无指定锚点，请综合全图进行溯因分析）"';

  const objectiveSafe = taskObjective
    ? taskObjective.replace(/\"/g, "'").slice(0, 200)
    : '优化工艺运行参数，消除异常偏差';

  const lines: string[] = [
    '# [Section 4: Inference Task]',
    'inference_task:',
    anchorLine,
    `  objective: "${objectiveSafe}"`,
    '  analysis_requirements:',
    '    - "逆向溯因：识别导致锚点异常的上游关键参数及其传播路径"',
    '    - "给出具体调控建议：哪个节点（Node_XXXXXXXX）的哪个指标（field_code代号），调整方向 INCREASE/DECREASE/HOLD"',
    '    - "推理链不少于 3 步，覆盖物理机制和数量级判断"',
    '  output_format:',
    '    type: "strict_json"',
    '    schema:',
    '      target_node: "string  # Node_XXXXXXXX 格式"',
    '      action_type: "string  # INCREASE | DECREASE | HOLD"',
    '      target_metric: "string  # 字段代号（混淆格式）"',
    '      reasoning_chain: "string  # 完整推理链（至少覆盖异常传播路径、物理机制、定量依据三要素）"',
  ];

  if (worstFieldAlias) {
    lines.push(`  anomaly_field_hint: "${worstFieldAlias}"  # 偏离度 ${_fmtDev(worstDev)}`);
  }

  return lines.join('\n');
}

// ─── 私有工具函数 ──────────────────────────────────────────────────────────────

/** V6.8 Z1 ⑨：出境用的时序描述——只含趋势与发散状态，不含任何数值（原值、速率均不出现）。 */
export function outboundTemporalDescription(ratePerHour: number | null, divergence: string): string {
  if (ratePerHour === null) return '无历史时序，趋势未知';
  const direction = ratePerHour > 0 ? '上升' : ratePerHour < 0 ? '下降' : '持平';
  const state: Record<string, string> = {
    DIVERGING: '呈【加速发散】状态',
    CONVERGING: '正在【趋于收敛】',
    OSCILLATING: '存在【振荡】迹象',
    STABLE: '处于【平稳】状态',
  };
  return `近期${direction}${state[divergence] ? '，' + state[divergence] : ''}`;
}

/** 格式化偏离度：正数加 +，保留 3 位小数 */
function _fmtDev(dev: number): string {
  return (dev >= 0 ? '+' : '') + dev.toFixed(3);
}

/** 通过 linked_field_code 反查节点别名（兜底逻辑） */
function _findLinkedNodeAlias(
  fieldCode: string,
  nodes: GraphNode[],
  nodeAliasMap: Map<string, string>,
): string | null {
  const node = nodes.find(n => n.linked_field_code === fieldCode);
  if (!node) return null;
  return nodeAliasMap.get(node.node_id) ?? null;
}

/** YAML key 安全化（去掉特殊字符） */
function _safeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
}

// ─── 辅助：从 ProcessMetricValue 构建 TemporalMetricSnapshot ──────────────────

/**
 * 将任务的 process_metric_values 数组转换为 LLM Gateway 所需的 TemporalMetricSnapshot[]。
 * 只包含 is_external_send=1 的字段（过滤保密字段）。
 *
 * @param metricValues  task_process_metric_values 全量（来自 processRepository.getTaskDetail）
 * @param nodes         图谱节点列表（用于 linked_node_id 反查）
 */
export function buildTemporalSnapshots(
  metricValues: ProcessMetricValue[],
  nodes: GraphNode[],
): TemporalMetricSnapshot[] {
  // 构建 linked_field_code → node_id 反查 Map
  const fieldToNodeMap = new Map<string, string>();
  for (const node of nodes) {
    if (node.linked_field_code) {
      fieldToNodeMap.set(node.linked_field_code, node.node_id);
    }
  }

  return metricValues
    .filter(m => m.is_external_send)
    .map(m => ({
      field_code: m.field_code,
      field_name: m.field_name,
      linked_node_id: fieldToNodeMap.get(m.field_code) ?? null,
      current_value: m.current_value ?? m.actual_value ?? null, // T₀ 优先用新列，否则回退 actual_value
      value_t_minus_1: m.value_t_minus_1 ?? null,
      value_t_minus_2: m.value_t_minus_2 ?? null,
      sample_interval_mins: m.sample_interval_mins ?? null,
      operator_trend_tag: m.operator_trend_tag ?? null,
      min_value: m.min_value ?? null,
      max_value: m.max_value ?? null,
      unit: m.unit ?? null,
    }));
}
