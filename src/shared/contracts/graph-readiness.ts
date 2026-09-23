/**
 * V6.2 W4 · 图谱工业就绪度体检契约。
 *
 * 就绪度是逐项事实清单，不把不同物理意义的拓扑、计量、模型和外发安全
 * 压成一个分数。每一项必须能回到数据库事实，并给出可执行的责任角色与入口。
 */

export const GRAPH_READINESS_CONTRACT = 'graph_readiness.v1' as const;

export const GRAPH_READINESS_STATUSES = [
  'READY',
  'WARNING',
  'BLOCKED',
  'NOT_APPLICABLE',
] as const;
export type GraphReadinessStatus = typeof GRAPH_READINESS_STATUSES[number];

export const GRAPH_READINESS_CHECK_KEYS = [
  'TOPOLOGY_SCOPE',
  'EDGE_CLASSIFICATION',
  'MEASUREMENT_BINDING',
  'MEASUREMENT_QUALITY',
  'BALANCE_AND_CONSTRAINTS',
  'EXTERNAL_GOVERNANCE',
  'MODEL_COVERAGE',
  'REVISION_HISTORY',
] as const;
export type GraphReadinessCheckKey = typeof GRAPH_READINESS_CHECK_KEYS[number];

export const GRAPH_READINESS_BASE_CHECK_KEYS = [
  'TOPOLOGY_SCOPE',
  'EDGE_CLASSIFICATION',
  'MEASUREMENT_BINDING',
  'MEASUREMENT_QUALITY',
  'EXTERNAL_GOVERNANCE',
] as const satisfies readonly GraphReadinessCheckKey[];

export const GRAPH_READINESS_ADVANCED_MATURITY_CHECK_KEYS = [
  'BALANCE_AND_CONSTRAINTS',
  'MODEL_COVERAGE',
  'REVISION_HISTORY',
] as const satisfies readonly GraphReadinessCheckKey[];

export interface GraphReadinessRemediation {
  action: string;
  owner_role: string;
  entrypoint: string | null;
}

export interface GraphReadinessCheck {
  key: GraphReadinessCheckKey;
  label: string;
  status: GraphReadinessStatus;
  evidence: Record<string, unknown>;
  impact: string;
  remediation: GraphReadinessRemediation;
}

export interface GraphReadinessSummary {
  total: number;
  ready: number;
  warning: number;
  blocked: number;
  not_applicable: number;
}

export interface GraphReadinessReport {
  contract: typeof GRAPH_READINESS_CONTRACT;
  process_code: string;
  generated_at: string;
  /** 基础就绪只由拓扑、边分类、测点、计量质量和外发治理检查决定。 */
  base_readiness_status: GraphReadinessStatus;
  base_summary: GraphReadinessSummary;
  /** 高级成熟度聚合衡算、模型覆盖和版本历史，不改变基础就绪状态。 */
  advanced_maturity_status: GraphReadinessStatus;
  advanced_summary: GraphReadinessSummary;
  /** 兼容字段：所有检查项中的最弱状态；界面不得将其作为基础就绪门槛。 */
  overall_status: GraphReadinessStatus;
  /** 兼容字段：全部检查项的状态计数。 */
  summary: GraphReadinessSummary;
  checks: GraphReadinessCheck[];
  /** 对稳定内容（不含 generated_at）计算，便于 UI/审计复核同一事实集。 */
  report_sha256: string;
}

export const GRAPH_READINESS_LABELS: Record<GraphReadinessCheckKey, string> = {
  TOPOLOGY_SCOPE: '拓扑与工艺归属',
  EDGE_CLASSIFICATION: '物料/能量/信号/控制边分类',
  MEASUREMENT_BINDING: '测点绑定、单位、量纲和变量角色',
  MEASUREMENT_QUALITY: '计量质量、标定和数据新鲜度',
  BALANCE_AND_CONSTRAINTS: '关键流股、库存项、衡算模型和约束',
  EXTERNAL_GOVERNANCE: '外发分级和脱敏策略',
  MODEL_COVERAGE: '模型覆盖、特征 schema 和 OOD 支撑',
  REVISION_HISTORY: '图谱 revision、变更和历史任务引用',
};

export function readinessStatusSeverity(status: GraphReadinessStatus): number {
  switch (status) {
    case 'BLOCKED': return 3;
    case 'WARNING': return 2;
    case 'READY': return 1;
    case 'NOT_APPLICABLE': return 0;
    default: return -1;
  }
}

export function deriveReadinessOverallStatus(checks: readonly GraphReadinessCheck[]): GraphReadinessStatus {
  if (checks.length === 0) return 'NOT_APPLICABLE';
  return checks.reduce<GraphReadinessStatus>((worst, check) =>
    readinessStatusSeverity(check.status) > readinessStatusSeverity(worst) ? check.status : worst,
  'NOT_APPLICABLE');
}

export function summarizeReadiness(checks: readonly GraphReadinessCheck[]): GraphReadinessSummary {
  const summary: GraphReadinessSummary = {
    total: checks.length,
    ready: 0,
    warning: 0,
    blocked: 0,
    not_applicable: 0,
  };
  for (const check of checks) {
    if (check.status === 'READY') summary.ready += 1;
    else if (check.status === 'WARNING') summary.warning += 1;
    else if (check.status === 'BLOCKED') summary.blocked += 1;
    else summary.not_applicable += 1;
  }
  return summary;
}
