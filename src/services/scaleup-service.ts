/**
 * V4.0 B2 放大推演引擎（TS 编排路线，定稿 §4.2：零新 Python 端点）
 *
 * 路线：用 from_level 工艺的**已训模型**做预测——构造该工艺最近任务的原始六层包、
 *   把工况点覆盖进嵌套 layer3 路径、调 predictEphemeral（不落库）；
 *   不确定性放大在 TS 侧：ci_width = base_width × (1 + k·ln(scale_ratio))。
 *
 * ⚠️ 红线二（模块可信度命门，不可违反）：
 *   任何放大预测强制输出置信区间 + OOD/外推警示，predict_json 持久化 {col:{mean,ci_low,ci_high}}，
 *   禁止点估计当真值；UI 消费方绝不允许只显示 mean。
 *
 * ML 契约（§0-E，防 B3-4 同类坑）：
 *   - 覆盖必须改嵌套 layer3_process_dynamic[].stages[].units[].metrics[].actual_value，
 *     改扁平数组 = 静默空转；
 *   - 临时预测一律 predictEphemeral（predict() 会覆盖任务基线预测）；
 *   - OOD 判定走顶层 out.ood_status !== 'in_dist'；
 *   - process_code 为空 → P1-01 安全门：不调 ML、返回错误，不静默落默认工艺。
 *
 * 可调设置键（settings）：
 *   scaleup_ci_k                 CI 放大系数 k（默认 0.5）
 *   scaleup_extrapolation_ratio  可信外推放大倍数上限（默认 10，超出强制 OOD 警示）
 *   scaleup_ood_weight           风险筛查指数合成 OOD 分量权重（默认 0.3，历史键名保持兼容）
 *   scaleup_ci_weight            风险筛查指数合成 CI 宽度分量半权系数（默认 0.5）
 *   scaleup_verdict_caution_fp   风险筛查阈值·caution（默认 0.1，历史键名保持兼容）
 *   scaleup_verdict_hold_fp      风险筛查阈值·hold（默认 0.3，历史键名保持兼容）
 */
import { builtinMechanismSlotUnit } from '../main/db-seeds-mechanism';
import { getDatabase } from '../main/database';
import { recordLocalFeatureOverrides } from './ml-task-feature-context';
import { mlBridgeService } from './ml-bridge-service';
import { processRepository } from '../repositories/process-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { taskContextBuilder } from './task-context-builder';
import { economicCalcService, EconCalcResult } from './economic-calc-service';
import { isEconomicsEnabled } from '../shared/economics-flag';
import { graphRepository, GraphNode, GraphEdge } from '../repositories/graph-repository';
import { expressionRuleService } from './expression-rule-service';
import { assertScaleupResultJson } from './schemas/scaleup-json-schemas';
import { MechanismEvaluation, MechanismValue, mechanismCorrelationService } from './mechanism-correlation-service';
import { runManifestService } from './run-manifest-service';
import { workflowService, WorkflowActor } from './workflow-service';
import { EvidenceEnvelope, heuristicEvidence, insufficientEvidence } from './evidence-contract';
import { ServiceMessageItem, createWarnCollector, interpolateMessage } from './service-messages';
import { scaleupFieldMappingService, ResolvedFieldMapping } from './scaleup-field-mapping-service';
import { semanticHashRef } from '../shared/contracts/canonical-hash';

export type ScaleupLevelName = 'lab' | 'pilot' | 'prod';
export type ScaleupProjectStatus = 'active' | 'completed' | 'archived';
export type ScaleupProjectLifecycleAction = 'complete' | 'archive';

export interface ScaleupProject {
  id: number;
  name: string;
  description: string | null;
  status: ScaleupProjectStatus;
  created_at: string;
  completed_at?: string | null;
  completed_by_user_id?: number | null;
  completed_by_name?: string | null;
  archived_at?: string | null;
  archived_by_user_id?: number | null;
  archived_by_name?: string | null;
  level_count?: number;
  last_run_at?: string | null;
}

export interface ScaleupLevel {
  id: number;
  project_id: number;
  level: ScaleupLevelName;
  process_code: string | null;
  process_name?: string | null;
  scale_basis_json: string | null;
  dataset_note: string | null;
  created_at: string;
}

export interface ScaleupProjectDetail extends ScaleupProject {
  levels: Record<ScaleupLevelName, ScaleupLevel | null>;
}

export interface ScaleupProjectDeletionDisposition {
  action: 'delete' | 'archive' | 'none';
  evidence: { runs: number; manifests: number; verified_runs: number; workflow_logs: number; deduction_tasks: number };
}

export interface ScaleupProjectSummaryLevel {
  level: ScaleupLevelName;
  bound: boolean;
  process_code: string | null;
  has_scale_basis: boolean;
  completion_pct: number;
}

export interface ScaleupProjectSummary {
  project: ScaleupProjectDetail;
  level_completion: Record<ScaleupLevelName, ScaleupProjectSummaryLevel>;
  latest_run: null | {
    id: number;
    from_level: string;
    to_level: string;
    scale_ratio: number | null;
    ood: boolean;
    created_at: string | null;
    predictions: Record<string, unknown> | null;
    risk: Record<string, unknown> | null;
    econ: Record<string, unknown> | null;
  };
  pi_similarity: PiSimilarityReport | null;
  sensitivity_top3: Array<Record<string, unknown>>;
  verdict_thresholds: { caution: number; hold: number };
  hit_rate: Record<string, unknown>;
  available: true;
}

export interface ScaleupCurrentField {
  field_code: string;
  field_name: string;
  value: number;
  unit: string | null;
  min_value: number | null;
  max_value: number | null;
  source: 'process' | 'raw_material' | 'product';
}

export interface ScaleupPrediction {
  mean: number;
  ci_low: number;
  ci_high: number;
  /** 模型原生分位区间（q90−q10）；null = 模型无分位区间，CI 用默认相对宽度估计 */
  base_q10: number | null;
  base_q90: number | null;
}

/**
 * V6.4 Q1-A/B/C′：一次推演的**跨装置口径披露**。
 *
 * 三件事装在一起，因为它们回答的是同一个问题——"这次推演到底算的是哪个装置的哪些量"：
 *   · `disclosure`：如实说明作用域（`to` 级工艺未参与计算）；
 *   · `field_mapping`：逐字段给出两级口径，未建映射的**标为无映射而不省略**；
 *   · `feasibility`：把 `to` 级的字段范围 / 表达式约束 / 设备能力当作**可行性边界**来判定。
 *
 * 整块内容经 `semanticHashRef` 得到 `content_hash`，与正文**分列存放**（见迁移 v90）。
 */
export interface ScaleupCrossScope {
  schema_version: 1;
  from_level: string;
  to_level: string;
  from_process_code: string;
  to_process_code: string | null;
  /** 两级绑定的工艺是否不同。 */
  cross_process: boolean;
  /** 计算实际发生的字段空间。恒为 from 级——这是本功能的设计事实，不是缺陷。 */
  computation_scope: 'FROM_LEVEL_FIELD_SPACE';
  /**
   * `to` 级工艺是否参与了数值计算。恒 `false`：C 方案（用 `to` 级自己的模型做预测）
   * 已被剔除，理由是命题自相矛盾——需要放大推演正是因为 `to` 级还没有数据可训模型。
   * `to` 级在本功能里的角色是提供**可行性边界**，不是提供模型。
   */
  to_process_participated_in_computation: false;
  /** 面向用户的如实标注句。纳入内容哈希，篡改任一句都会使校验失败。 */
  disclosure: string[];
  field_mapping: {
    mapping_table_available: boolean;
    confirmed_count: number;
    /** 建议态计数只作提示：建议**绝不参与计算**。 */
    suggested_pending_count: number;
    unmapped_count: number;
    entries: Array<{
      from_field_code: string;
      from_value: number | null;
      value_origin: 'operating_point' | 'prediction_mean';
      to_field_code: string | null;
      to_field_name: string | null;
      to_unit: string | null;
      /** `IDENTITY` = 两级同工艺，字段天然对齐，不需要也不存在映射行。 */
      mapping_status: 'IDENTITY' | 'CONFIRMED' | 'UNMAPPED';
      unit_conversion_required: boolean;
      note: string | null;
    }>;
  };
  feasibility: {
    verdict: 'FEASIBLE' | 'INFEASIBLE' | 'NOT_ASSESSED';
    assessed_field_count: number;
    reasons: string[];
    violations: Array<{
      kind: string;
      to_field_code: string | null;
      value: number | null;
      bound: string;
      severity: 'critical' | 'warn';
      note: string;
    }>;
  };
  content_hash: string;
}

export interface ScaleupRunResult {
  ok: boolean;
  run_id?: number;
  project_id?: number;
  from_level?: string;
  to_level?: string;
  scale_ratio?: number | null;
  /** {field_code: {mean, ci_low, ci_high, ...}}，强制含 CI */
  predictions?: Record<string, ScaleupPrediction>;
  ood?: boolean;
  ood_status?: string;
  confidence?: number | null;
  /** V6.4 Q1：跨装置口径披露（同工艺时同样返回，只是 cross_process=false）。 */
  cross_scope?: ScaleupCrossScope;
  warnings?: string[];
  warning_items?: ServiceMessageItem[];
  error?: string;
}

export interface ScaleupFamilyHitRatePoint {
  run_id: number;
  created_at: string;
  samples: number;
  hits: number;
  rate: number | null;
}

export interface ScaleupFamilyDeviation {
  field_code: string;
  field_name: string;
  actual: number;
  predict: number;
  deviation_rate: number;
}

export interface ScaleupFamilySummary {
  family_key: string;
  project_id: number;
  from_level: string;
  to_level: string;
  family_tag: string | null;
  run_count: number;
  hit_rate_series: ScaleupFamilyHitRatePoint[];
  ci_width_ratio: number | null;
  first_ci_width: number | null;
  last_ci_width: number | null;
  latest_actual_run_id: number | null;
  latest_actual_at: string | null;
  deviation_top3: ScaleupFamilyDeviation[];
}

export interface ScaleupEconAssessment {
  run_id: number;
  project_id: number;
  book_id: number | null;
  basis_task_id: number;
  basis_process_code: string | null;
  override_fields: Record<string, number>;
  calc: EconCalcResult;
  current_margin: number | null;
  current_task_id: number | null;
  vsCurrentMargin: number | null;
  investment_cny: number | null;
  annual_factor: number;
  annualized_margin_delta: number | null;
  roi: number | null;
  paybackHint: string;
  /** V5.9-U5：paybackHint 的结构化版本（渲染层翻译用）；两者由同一 paybackHintItem() 产出，逐字等价。 */
  payback_hint_item?: ServiceMessageItem;
  /** GX-4：放大级经济核算正式性。draft_incomplete 时对照差额/ROI/回收期一律 null，不得作正式依据。 */
  formal_status: 'complete' | 'draft_incomplete';
  warnings: string[];
  /** V5.9-U5：结构化提示，渲染层优先消费以支持英文。 */
  warning_items?: ServiceMessageItem[];
}

interface LevelRow { level: string; process_code: string | null; scale_basis_json: string | null }
type ScaleupWarn = (tpl: string, params?: Record<string, string | number>) => void;
type ScaleupWarnTarget = ScaleupWarn | string[];

/** 兼容既有内部测试/扩展点仍传 string[] 的调用方式。 */
function asScaleupWarn(target: ScaleupWarnTarget): ScaleupWarn {
  if (typeof target === 'function') return target;
  return (tpl, params) => target.push(interpolateMessage(tpl, params));
}
interface ScaleupRunRow {
  id: number;
  project_id: number;
  from_level: string;
  to_level: string;
  scale_ratio: number | null;
  predict_json: string | null;
  econ_json: string | null;
  operating_point_json: string | null;
  ood: number;
  // V5.3 T1 推演溯源列（v17 迁移新增；旧库未迁移时可能 undefined）
  basis_task_id?: number | null;
  model_version?: string | null;
  ci_k_used?: number | null;
  extrapolation_limit_used?: number | null;
  risk_json?: string | null;
  actual_json?: string | null;
  mechanism_json?: string | null;
  verified_at?: string | null;
  created_at?: string | null;
  /** P3：创建时冻结的档案/图谱/规则/机理上下文；旧 run 为 null，报告不得回读当前状态替代。 */
  run_snapshot_json?: string | null;
}

// ── B3 放大风险量化评估类型 ────────────────────────────────────────────────
export interface TargetBoundaryRisk {
  field_code: string;
  mean: number;
  ci_low: number;
  ci_high: number;
  limit_min: number | null;
  limit_max: number | null;
  /** P(预测落于物理极值之外)，0–1（正态近似，σ≈CI 宽/2.5631） */
  tail_prob: number;
  /** 均值本身已越限 */
  exceeded: boolean;
}
export interface SensitivityEntry {
  field_code: string;
  base_value: number;
  /** ±5% 扰动引起的目标均值最大相对摆幅（0–1+） */
  swing: number;
  rank: number;
}
/** O3#2②：Morris 全局敏感度单字段结果（mu*=全局重要度，sigma=非线性/交互指示）。 */
export interface GlobalSensitivityEntry {
  field_code: string;
  base_value: number;
  mu_star: number;   // 基本效应绝对值均值（越大越重要）——Morris 专用，Sobol 下为 0
  sigma: number;     // 基本效应标准差（大 ⇒ 非线性或与其他因子交互）——Morris 专用，Sobol 下为 0
  s1?: number;       // V5.3 W2：Sobol 一阶指数（截断到 [0,1]），仅 method='sobol' 填充
  rank: number;
}
function rankSensitivity(rows: GlobalSensitivityEntry[], key: 'mu_star' | 's1') {
  rows.sort((a, b) => b[key]! - a[key]!);
  rows.forEach((row, i) => { row.rank = i + 1; });
  return rows;
}

function strongestSensitivity(fields: string[], byTarget: Record<string, GlobalSensitivityEntry[]>, key: 'mu_star' | 's1') {
  const best = new Map<string, GlobalSensitivityEntry>();
  for (const rows of Object.values(byTarget)) for (const row of rows) {
    const prev = best.get(row.field_code);
    if (!prev || row[key]! > prev[key]!) best.set(row.field_code, row);
  }
  return rankSensitivity(fields.map(fc => ({ ...best.get(fc)! })), key);
}

export interface GlobalSensitivityReport {
  run_id: number;
  method: 'morris' | 'sobol'; // 全局筛查默认 Morris 基本效应；V5.3 W2 增 Sobol 一阶指数受限模式（≤4 字段、≤300 调用）
  fields: string[];
  trajectories: number;      // Morris：轨迹数 r；Sobol：Saltelli 基样本量 N
  step_fraction: number;     // 每步相对扰动比例 Δ
  model_calls: number;       // 实际 predictEphemeral 调用次数（Morris = 1+r×(k+1)；Sobol = N×(k+2)）
  /** 每一目标独立计算和排序；entries 按每个字段最显著的目标汇总，不对有符号响应求和。 */
  by_target?: Record<string, GlobalSensitivityEntry[]>;
  entries: GlobalSensitivityEntry[];
  available: boolean;        // ML 离线/无任务数据时 false（不崩）
  warnings: string[];
  warning_items?: ServiceMessageItem[];
  sample_size?: number;      // V5.3 W2：Sobol Saltelli 基样本量 N（Morris 下省略）
  estimate_noise?: boolean;  // V5.3 W2：Sobol S1 出现负值（估计噪声）已归零展示的标记
  evidence: EvidenceEnvelope;
}
export interface EquipmentRiskFlag {
  kind: 'edge_pressure' | 'edge_temperature' | 'node_temp_constraint' | 'substance_autoignition' | 'substance_flash' | 'expression_rule';
  field_code: string;
  operating_value: number;
  design_value: number;
  /** 越限所在的边介质 / 节点名 */
  ref: string;
  medium: string | null;
  severity: 'warn' | 'critical';
  /** T3：字段是否定位到所属设备；未绑定时保留全图最保守包络。 */
  match?: 'node_bound' | 'global_min';
  /** T3：候选值与设计约定值已经 unit_conversions 归一到 base 单位。 */
  unit_normalized?: boolean;
  note: string;
  /** 英文界面优先消费；字段名和规则名仍保留用户录入原文。 */
  note_en?: string;
}
// ── B5 三级图谱拓扑差异对比类型 ────────────────────────────────────────────
export interface TopoFieldChange { field: string; from: unknown; to: unknown }
export interface TopoNodeBrief { node_type: string; equipment_class: string | null; display_name: string }
export interface TopoNodeDiff {
  node_code: string;
  status: 'added' | 'removed' | 'changed';
  changes: TopoFieldChange[];
  a: TopoNodeBrief | null;
  b: TopoNodeBrief | null;
}
export interface TopoEdgeDiff {
  from_code: string;
  to_code: string;
  medium: string | null;
  status: 'added' | 'removed' | 'changed';
  changes: TopoFieldChange[];
}
export interface TopologyDiffResult {
  project_id: number;
  level_a: string;
  level_b: string;
  process_a: string | null;
  process_b: string | null;
  nodes: TopoNodeDiff[];
  edges: TopoEdgeDiff[];
  summary: {
    node_added: number; node_removed: number; node_changed: number;
    edge_added: number; edge_removed: number; edge_changed: number;
  };
  warnings: string[];
  warning_items?: ServiceMessageItem[];
}

export interface PiSimilarityEntry {
  basis_key: string;
  dimension_key: string;
  from_value: number;
  to_value: number;
  ratio: number;
  conserved: boolean;
  /** true=无量纲，参与 π 守恒判定；false=有量纲规模基准，仅展示放大比率，不计入守恒统计 */
  judged: boolean;
}
export interface PiSimilarityReport {
  project_id: number;
  from_level: string;
  to_level: string;
  tolerance: number;
  entries: PiSimilarityEntry[];
  conserved_count: number;
  violated_count: number;
  conclusion: 'pass' | 'warn' | 'insufficient';
  warnings: string[];
  /** V5.9-U5：结构化提示，渲染层优先消费以支持英文（见 service-messages.ts）。 */
  warning_items?: ServiceMessageItem[];
}

// ── 纯函数 diff 核心（V5-2 抽取，B5 与 MOC 共用）─────────────────────────────
// setA/setB = 两份已组装的图谱集合（按 node_code 索引的节点 + 按 from→to|medium 索引的边），
// 不读库、不依赖 this，供 scaleup 的 diffTopology（跨工艺级别）与 MOC 的跨快照对比复用。
export interface DiffEdgeEntry { fromCode: string; toCode: string; medium: string | null; edge: GraphEdge }
export interface GraphDiffSet {
  nodesByCode: Map<string, GraphNode>;
  edgeMap: Map<string, DiffEdgeEntry>;
}
export interface GraphSetsDiff {
  nodes: TopoNodeDiff[];
  edges: TopoEdgeDiff[];
  summary: {
    node_added: number; node_removed: number; node_changed: number;
    edge_added: number; edge_removed: number; edge_changed: number;
  };
}

/** 规范化 JSON 字符串（键排序）用于稳定比对；解析失败退回原文。 */
function diffCanonicalJson(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return '';
  try { return JSON.stringify(diffSortKeys(JSON.parse(raw))); } catch { return String(raw); }
}
function diffSortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => diffSortKeys(x));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = diffSortKeys((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}
function diffNodeBrief(n: GraphNode): TopoNodeBrief {
  return { node_type: n.node_type, equipment_class: n.equipment_class ?? null, display_name: n.display_name };
}
function diffNodeChanges(a: GraphNode, b: GraphNode): TopoFieldChange[] {
  const ch: TopoFieldChange[] = [];
  if ((a.node_type || '') !== (b.node_type || '')) ch.push({ field: 'node_type', from: a.node_type, to: b.node_type });
  if ((a.equipment_class || '') !== (b.equipment_class || '')) ch.push({ field: 'equipment_class', from: a.equipment_class ?? null, to: b.equipment_class ?? null });
  if (diffCanonicalJson(a.physical_constraints_json) !== diffCanonicalJson(b.physical_constraints_json)) ch.push({ field: 'physical_constraints_json', from: a.physical_constraints_json, to: b.physical_constraints_json });
  if (diffCanonicalJson(a.class_attrs_json ?? null) !== diffCanonicalJson(b.class_attrs_json ?? null)) ch.push({ field: 'class_attrs_json', from: a.class_attrs_json ?? null, to: b.class_attrs_json ?? null });
  return ch;
}
function diffEdgeChanges(a: GraphEdge, b: GraphEdge): TopoFieldChange[] {
  const ch: TopoFieldChange[] = [];
  for (const f of ['design_pressure', 'design_temperature', 'flow_quantity'] as const) {
    if ((a[f] ?? null) !== (b[f] ?? null)) ch.push({ field: f, from: a[f] ?? null, to: b[f] ?? null });
  }
  return ch;
}

/**
 * V5-2：图谱集合差异纯函数。节点按 node_code 集合差（added/removed/changed），
 * 边按 (from_code→to_code|medium) 集合差。无副作用、不读库。
 */
export function diffGraphSets(setA: GraphDiffSet, setB: GraphDiffSet): GraphSetsDiff {
  // ── 节点差集（按 node_code）───────────────────────────────────────────────
  const nodeDiffs: TopoNodeDiff[] = [];
  let nAdded = 0, nRemoved = 0, nChanged = 0;
  const allCodes = new Set<string>([...setA.nodesByCode.keys(), ...setB.nodesByCode.keys()]);
  for (const code of allCodes) {
    const a = setA.nodesByCode.get(code);
    const b = setB.nodesByCode.get(code);
    if (a && !b) { nodeDiffs.push({ node_code: code, status: 'removed', changes: [], a: diffNodeBrief(a), b: null }); nRemoved++; }
    else if (!a && b) { nodeDiffs.push({ node_code: code, status: 'added', changes: [], a: null, b: diffNodeBrief(b) }); nAdded++; }
    else if (a && b) {
      const changes = diffNodeChanges(a, b);
      if (changes.length) { nodeDiffs.push({ node_code: code, status: 'changed', changes, a: diffNodeBrief(a), b: diffNodeBrief(b) }); nChanged++; }
    }
  }

  // ── 边差集（按 from_code→to_code|medium）─────────────────────────────────
  const edgeDiffs: TopoEdgeDiff[] = [];
  let eAdded = 0, eRemoved = 0, eChanged = 0;
  const allEdgeKeys = new Set<string>([...setA.edgeMap.keys(), ...setB.edgeMap.keys()]);
  for (const key of allEdgeKeys) {
    const a = setA.edgeMap.get(key);
    const b = setB.edgeMap.get(key);
    if (a && !b) { edgeDiffs.push({ from_code: a.fromCode, to_code: a.toCode, medium: a.medium, status: 'removed', changes: [] }); eRemoved++; }
    else if (!a && b) { edgeDiffs.push({ from_code: b.fromCode, to_code: b.toCode, medium: b.medium, status: 'added', changes: [] }); eAdded++; }
    else if (a && b) {
      const changes = diffEdgeChanges(a.edge, b.edge);
      if (changes.length) { edgeDiffs.push({ from_code: a.fromCode, to_code: a.toCode, medium: a.medium, status: 'changed', changes }); eChanged++; }
    }
  }

  return {
    nodes: nodeDiffs,
    edges: edgeDiffs,
    summary: { node_added: nAdded, node_removed: nRemoved, node_changed: nChanged, edge_added: eAdded, edge_removed: eRemoved, edge_changed: eChanged },
  };
}

export interface ScaleupRiskReport {
  run_id: number;
  project_id: number;
  from_level: string;
  to_level: string;
  scale_ratio: number | null;
  ml_ood: boolean;
  /** 未校准风险筛查指数 0–1（CI 宽度 + OOD + 关键目标越界尾部指标合成），不得解释为事件概率。 */
  risk_screening_index: number;
  risk_screening_method: 'heuristic_v1';
  calibrated: false;
  risk_basis: string[];
  target_boundary_risks: TargetBoundaryRisk[];
  sensitivity: SensitivityEntry[];
  sensitivity_available: boolean;
  /** 若触发敏感度：预计 predictEphemeral 调用次数（2N） */
  sensitivity_estimated_calls: number;
  equipment_risks: EquipmentRiskFlag[];
  trial_cost_cny: number | null;
  warnings: string[];
  warning_items?: ServiceMessageItem[];
  evidence: EvidenceEnvelope;
}
interface SubstanceSafety { fluid: string; aliases: string[]; flash_point_c: number | null; autoignition_c: number | null }

// ── V5.3 T2 推演→实测→对比→校准闭环类型 ─────────────────────────────────────
/** 单字段规范化实测记录（写入 actual_json 的值形态） */
export interface ScaleupActualEntry {
  value: number;
  measured_at: string | null;
  source_task_id: number | null;
  // V6.0 Q4（实验中心退役）：实测回录来源仅保留 manual_entry（手工录入，需原因）
  // 与 task 产品结果口径（getActualCandidates 带出 → source_task_id 溯源）；
  // 原 experiment_measurement + source_measurement_id 分支随 experiment_* 表退役一并摘除。
  source_type?: 'manual_entry';
  source_reason?: string | null;
}
export interface ScaleupRecordActualsResult {
  run_id: number;
  verified_at: string;
  actuals: Record<string, ScaleupActualEntry>;
}
export interface ScaleupActualCandidates {
  run_id: number;
  process_code: string;
  task: { id: number; task_code: string; task_name: string };
  candidates: Record<string, number>;
}

/** V5.3 T4：供既有 PDF/Word 导出链路消费的放大可行性报告数据。 */
export interface ScaleupFeasibilityReport {
  report_type: 'scaleup_feasibility';
  title: string;
  language: 'zh' | 'en';
  file_name: string;
  sections: {
    basic_information_and_provenance: Record<string, unknown>;
    prediction_results: Record<string, unknown>;
    equipment_risks: Record<string, unknown>;
    economic_estimate: Record<string, unknown>;
    pi_similarity_and_topology_difference: Record<string, unknown>;
    actual_comparison: Record<string, unknown>;
    mechanism_check: Record<string, unknown>;
    /** V6.4 Q1：跨装置作用域披露、两级字段口径与 to 级可实现性判定。 */
    cross_process_scope_and_feasibility: Record<string, unknown>;
    conclusion_and_limitations: Record<string, unknown>;
  };
  disclaimer: string;
  html: string;
}

const SCALEUP_LEVELS: ScaleupLevelName[] = ['lab', 'pilot', 'prod'];

function normalizeLevel(level: string): ScaleupLevelName {
  const lv = (level || '').trim() as ScaleupLevelName;
  if (!SCALEUP_LEVELS.includes(lv)) throw new Error('level 必须是 lab / pilot / prod');
  return lv;
}

function strictBasisNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())
    ? parseFloat(value) : NaN;
}

function normalizeScaleBasis(input: unknown): string | null {
  if (input === undefined || input === null || input === '') return null;
  let obj: Record<string, unknown>;
  if (typeof input === 'string') {
    obj = JSON.parse(input) as Record<string, unknown>;
  } else if (typeof input === 'object') {
    obj = input as Record<string, unknown>;
  } else {
    throw new Error('scale_basis 必须是对象或 JSON 字符串');
  }
  if (!obj || Array.isArray(obj)) throw new Error('scale_basis 必须是 JSON 对象');
  // V5.9-U10：历史演示档案使用 L / batch_kg 旧键；保存时统一迁移到当前契约。
  if (obj.reactor_volume_l != null && obj.reactor_volume_l !== '') {
    const liters = strictBasisNumber(obj.reactor_volume_l);
    if (!Number.isFinite(liters) || liters <= 0 || !(liters / 1000 > 0)) throw new Error('reactor_volume_l 必须是正数');
    if (obj.volume_m3 != null && strictBasisNumber(obj.volume_m3) !== liters / 1000) throw new Error('容积的升值与立方米值不一致');
    obj = { ...obj, volume_m3: liters / 1000 };
  }
  if (obj.batch_size_kg == null && obj.batch_kg != null) obj = { ...obj, batch_size_kg: obj.batch_kg };
  const out: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null || value === '') continue;
    if (key === 'reactor_volume_l' || key === 'batch_kg' || key === 'heat_flux_kw_m2' || key === 'residence_h') continue;
    if (key === 'volume_m3' || key === 'throughput_tph' || key === 'geom_ratio' || key === 'batch_size_kg') {
      const n = strictBasisNumber(value);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`${key} 必须是正数`);
      out[key] = n;
    } else if (typeof value === 'string' || typeof value === 'number') {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

/** 规模基准的现行契约键与其单位；缺失时的报错要能直接告诉用户填哪一个。 */
export const SCALE_BASIS_REQUIRED_KEYS: Array<{ key: string; unit: string; label: string }> = [
  { key: 'volume_m3', unit: 'm³', label: '容积' },
  { key: 'throughput_tph', unit: 't/h', label: '处理量' },
];

/** 同一物理量才能相除。旧升值显式转为 m³，冲突体积不猜值；处理量独立。 */
function scaleBases(raw: string | null): { volume: number | null; throughput: number | null } {
  const absent = { volume: null, throughput: null };
  if (!raw) return absent;
  let obj: Record<string, unknown>;
  try { obj = JSON.parse(raw); } catch { return absent; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return absent;
  const positive = (value: unknown) => {
    const n = strictBasisNumber(value);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const m3 = positive(obj.volume_m3);
  const litres = positive(obj.reactor_volume_l);
  const legacyM3 = litres === null ? null : positive(litres / 1000);
  const volume = obj.volume_m3 == null ? legacyM3
    : obj.reactor_volume_l == null || m3 === legacyM3 ? m3 : null;
  return { volume, throughput: positive(obj.throughput_tph) };
}

/** 单级兼容读口，不可用两次单级读取求比。 */
export function scaleBasis(json: string | null): number | null {
  const b = scaleBases(json);
  return b.volume ?? b.throughput;
}

export function compareScaleBases(from: string | null, to: string | null, fromLabel: string, toLabel: string) {
  const a = scaleBases(from), b = scaleBases(to);
  const missing: string[] = [];
  if (a.volume === null && a.throughput === null) missing.push(scaleBasisMissingError(fromLabel));
  if (b.volume === null && b.throughput === null) missing.push(scaleBasisMissingError(toLabel));
  if (missing.length) return { ratio: null, missing, incompatible: null };
  const ratio = a.volume !== null && b.volume !== null ? b.volume / a.volume
    : a.throughput !== null && b.throughput !== null ? b.throughput / a.throughput : null;
  if (ratio === null) {
    const incompatible = toLabel + '级缺少可与起始级比较的' + (a.volume !== null ? '容积' : '处理量') + '，请为两级都填写容积或都填写处理量';
    return { ratio, missing, incompatible };
  }
  if (!Number.isFinite(ratio) || ratio <= 0) {
    missing.push(fromLabel + '级到' + toLabel + '级的放大倍数算不出有限的正数，请检查两级的放大依据');
    return { ratio: null, missing, incompatible: null };
  }
  return { ratio, missing, incompatible: null };
}

/** 规模基准缺失时的统一错误文案（服务层与 UI 共用同一句，避免两处各写一套指引）。 */
export function scaleBasisMissingError(level: string): string {
  const keys = SCALE_BASIS_REQUIRED_KEYS.map((k) => `${k.label} ${k.key}（${k.unit}）`).join(' 或 ');
  return `${level} 级规模基准缺失：请在三级档案中至少填写 ${keys}`
    + `（旧键 reactor_volume_l 亦可识别）。放大倍数无从计算，推演已阻断——不按 1 倍静默估算。`;
}

function settingNum(key: string, dflt: number): number {
  try {
    const raw = settingsRepository.get(key);
    const v = raw === null ? NaN : parseFloat(String(raw));
    return isFinite(v) && v > 0 ? v : dflt;
  } catch { return dflt; }
}

function scaleupReportLanguage(): 'zh' | 'en' {
  try { return settingsRepository.get('ui_language') === 'en' ? 'en' : 'zh'; }
  catch { return 'zh'; }
}

function escapeReportHtml(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export class ScaleupService {
  createProject(params: { name?: string; description?: string | null; status?: string }): ScaleupProject {
    const db = getDatabase();
    const name = (params.name || '').trim();
    if (!name) throw new Error('项目名称不能为空');
    const description = params.description && String(params.description).trim() ? String(params.description).trim() : null;
    const requestedStatus = params.status && String(params.status).trim() ? String(params.status).trim() : 'active';
    // 项目必须从 active 起步；completed/archived 是经过完整性校验的工作流状态，禁止借创建接口绕过。
    if (requestedStatus !== 'active') throw new Error('新建放大项目状态必须为 active');
    const status: ScaleupProjectStatus = 'active';
    const r = db.prepare(`
      INSERT INTO scaleup_projects (name, description, status)
      VALUES (?, ?, ?)
    `).run(name, description, status);
    return this.getProject(Number(r.lastInsertRowid)) as ScaleupProjectDetail;
  }

  listProjects(): ScaleupProject[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT p.*,
             COUNT(DISTINCT l.id) AS level_count,
             MAX(r.created_at) AS last_run_at
        FROM scaleup_projects p
   LEFT JOIN scaleup_levels l ON l.project_id = p.id
   LEFT JOIN scaleup_runs r ON r.project_id = p.id
    GROUP BY p.id
    ORDER BY p.created_at DESC, p.id DESC
    `).all() as ScaleupProject[];
  }

  getProject(id: number): ScaleupProjectDetail | null {
    const db = getDatabase();
    const project = db.prepare('SELECT * FROM scaleup_projects WHERE id = ?').get(id) as ScaleupProject | undefined;
    if (!project) return null;
    const rows = db.prepare(`
      SELECT l.*, pd.process_name
        FROM scaleup_levels l
   LEFT JOIN process_defs pd ON pd.process_code = l.process_code
       WHERE l.project_id = ?
    ORDER BY CASE l.level WHEN 'lab' THEN 1 WHEN 'pilot' THEN 2 WHEN 'prod' THEN 3 ELSE 9 END
    `).all(id) as ScaleupLevel[];
    const levels: Record<ScaleupLevelName, ScaleupLevel | null> = { lab: null, pilot: null, prod: null };
    for (const row of rows) {
      if (SCALEUP_LEVELS.includes(row.level)) levels[row.level] = row;
    }
    return { ...project, levels };
  }

  upsertLevel(params: {
    project_id?: number;
    level?: string;
    process_code?: string | null;
    scale_basis?: unknown;
    scale_basis_json?: unknown;
    dataset_note?: string | null;
  }): ScaleupLevel {
    const db = getDatabase();
    const projectId = parseInt(String(params.project_id), 10);
    if (!isFinite(projectId)) throw new Error('project_id 不合法');
    const project = db.prepare('SELECT id, status FROM scaleup_projects WHERE id = ?').get(projectId) as { status: ScaleupProjectStatus } | undefined;
    if (!project) throw new Error(`放大项目 ${projectId} 不存在`);
    if (project.status === 'archived') throw new Error('放大项目已归档，无法修改三级档案');
    const level = normalizeLevel(String(params.level || ''));
    const processCode = params.process_code && String(params.process_code).trim() ? String(params.process_code).trim() : null;
    if (processCode) {
      const proc = db.prepare('SELECT process_code FROM process_defs WHERE process_code = ?').get(processCode);
      if (!proc) throw new Error(`工艺 ${processCode} 不存在`);
    }
    const basis = normalizeScaleBasis(params.scale_basis_json !== undefined ? params.scale_basis_json : params.scale_basis);
    const note = params.dataset_note && String(params.dataset_note).trim() ? String(params.dataset_note).trim() : null;
    db.prepare(`
      INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json, dataset_note)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, level) DO UPDATE SET
        process_code = excluded.process_code,
        scale_basis_json = excluded.scale_basis_json,
        dataset_note = excluded.dataset_note
    `).run(projectId, level, processCode, basis, note);
    return db.prepare('SELECT * FROM scaleup_levels WHERE project_id = ? AND level = ?').get(projectId, level) as ScaleupLevel;
  }

  /** 供 UI 预先显示准确的生命周期动作；执行时仍由 deleteProject 再次判定，防止并发窗口误删。 */
  getDeletionDisposition(id: number): ScaleupProjectDeletionDisposition {
    const db = getDatabase();
    const pid = parseInt(String(id), 10);
    if (!Number.isFinite(pid) || pid <= 0) throw new Error('projectId 不合法');
    const project = this.getProject(pid);
    if (!project) throw new Error(`放大项目 ${pid} 不存在`);
    const evidence = {
      runs: Number((db.prepare('SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id = ?').get(pid) as { n: number }).n),
      manifests: Number((db.prepare(`SELECT COUNT(*) AS n FROM decision_run_manifests WHERE entity_type = 'scaleup_run' AND entity_id IN (SELECT id FROM scaleup_runs WHERE project_id = ?)`).get(pid) as { n: number }).n),
      // Q2（V6.0 解耦）：原按 experiment_records（即将退役）计数是否存在关联实验，
      // 改为放大自身的实测回录口径——scaleup_runs.actual_json 有值即代表该推演已获得真实世界验证，
      // 与原「有事实证据不可物理删除」的语义等价（且不再依赖将被删除的实验系表）。
      verified_runs: Number((db.prepare("SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id = ? AND actual_json IS NOT NULL AND TRIM(actual_json) != ''").get(pid) as { n: number }).n),
      workflow_logs: Number((db.prepare("SELECT COUNT(*) AS n FROM workflow_action_logs WHERE entity_type = 'scaleup_project' AND entity_id = ?").get(pid) as { n: number }).n),
      // V6.8 S4-2a：已建的放大推演任务（及其放大档案）也是事实证据——有则删除请求转归档，不物理删项目。
      deduction_tasks: (() => {
        try { return Number((db.prepare('SELECT COUNT(*) AS n FROM scaleup_deduction_tasks WHERE project_id = ?').get(pid) as { n: number }).n); }
        catch { return 0; }   // 老库尚未迁到 v111：没有这类任务
      })(),
    };
    const hasEvidence = Object.values(evidence).some((n) => n > 0);
    return { action: project.status === 'archived' ? 'none' : (hasEvidence ? 'archive' : 'delete'), evidence };
  }

  /** F7：仅没有任何事实记录的 active 草稿可物理删除；其余删除请求转为不可逆归档留证。 */
  deleteProject(id: number, actor?: WorkflowActor): { id: number; deleted: true } | { id: number; archived: true; evidence: Record<string, number> } {
    const db = getDatabase();
    const pid = parseInt(String(id), 10);
    if (!Number.isFinite(pid) || pid <= 0) throw new Error('projectId 不合法');
    const project = this.getProject(pid);
    if (!project) throw new Error(`放大项目 ${pid} 不存在`);
    const evidence = this.getDeletionDisposition(pid).evidence;
    const hasEvidence = Object.values(evidence).some((n) => n > 0);
    if (hasEvidence) {
      if (project.status === 'archived') return { id: pid, archived: true, evidence };
      const actualActor = actor || { name: 'system', role: 'system' };
      workflowService.transition({
        entityType: 'scaleup_project', entityId: pid, action: 'archive_evidence_preserved',
        fromStatus: project.status, toStatus: 'archived', actor: actualActor,
        note: '删除请求已转换为归档，保留运行、实验、manifest 与工作流证据',
        content: { id: project.id, name: project.name, evidence },
        update: (tx) => {
          const r = tx.prepare(`UPDATE scaleup_projects SET status='archived', archived_at=datetime('now'), archived_by_user_id=?, archived_by_name=? WHERE id=? AND status=?`)
            .run(actualActor.userId == null ? null : actualActor.userId, actualActor.name, pid, project.status);
          if (r.changes !== 1) throw new Error('放大项目状态已被并发修改');
        },
      });
      return { id: pid, archived: true, evidence };
    }
    if (project.status !== 'active') throw new Error('非 active 项目已有生命周期事实，不允许物理删除');
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM scaleup_runs WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM scaleup_levels WHERE project_id = ?').run(pid);
      return db.prepare('DELETE FROM scaleup_projects WHERE id = ?').run(pid);
    });
    const r = tx();
    if (r.changes === 0) throw new Error(`放大项目 ${pid} 不存在`);
    return { id: pid, deleted: true };
  }

  /**
   * 放大项目生命周期：active → completed → archived。
   * 完成前必须所有 run 都已回录实测且完成风险评估；归档项目不可再运行新推演。
   * 状态更新与 workflow_action_logs 在同一事务中完成，避免“页面显示完成、审计不存在”。
   */
  transitionProjectLifecycle(
    projectIdRaw: unknown,
    action: ScaleupProjectLifecycleAction,
    actor?: WorkflowActor,
  ): ScaleupProjectDetail {
    const projectId = parseInt(String(projectIdRaw), 10);
    if (!Number.isFinite(projectId) || projectId <= 0) throw new Error('projectId 不合法');
    const project = this.getProject(projectId);
    if (!project) throw new Error(`放大项目 ${projectId} 不存在`);
    const legal = (action === 'complete' && project.status === 'active')
      || (action === 'archive' && project.status === 'completed');
    if (!legal) {
      const err = new Error(`非法项目状态跳转：${project.status} → ${action}`) as Error & { code?: string };
      err.code = 'BAD_PROJECT_STATE';
      throw err;
    }
    const db = getDatabase();
    if (action === 'complete') {
      const runCount = (db.prepare('SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id = ?').get(projectId) as { n: number }).n;
      if (runCount <= 0) {
        const err = new Error('项目尚无放大推演记录，不能标记完成') as Error & { code?: string };
        err.code = 'RUNS_MISSING';
        throw err;
      }
      const unrecorded = (db.prepare(`
        SELECT COUNT(*) AS n FROM scaleup_runs
         WHERE project_id = ? AND (actual_json IS NULL OR TRIM(actual_json) = '')
      `).get(projectId) as { n: number }).n;
      if (unrecorded > 0) {
        const err = new Error(`仍有 ${unrecorded} 条放大推演未回录实测，不能标记完成`) as Error & { code?: string };
        err.code = 'ACTUALS_INCOMPLETE';
        throw err;
      }
      const riskIncomplete = (db.prepare(`
        SELECT COUNT(*) AS n FROM scaleup_runs
         WHERE project_id = ? AND (risk_json IS NULL OR TRIM(risk_json) = '')
      `).get(projectId) as { n: number }).n;
      if (riskIncomplete > 0) {
        const err = new Error(`仍有 ${riskIncomplete} 条放大推演未完成风险评估，不能标记完成`) as Error & { code?: string };
        err.code = 'RISK_INCOMPLETE';
        throw err;
      }
    }
    const actualActor = actor || { name: 'system', role: 'system' };
    const nextStatus: ScaleupProjectStatus = action === 'complete' ? 'completed' : 'archived';
    workflowService.transition({
      entityType: 'scaleup_project', entityId: projectId, action,
      fromStatus: project.status, toStatus: nextStatus, actor: actualActor,
      content: {
        id: project.id, name: project.name, status: project.status,
        level_count: Object.values(project.levels).filter(Boolean).length,
      },
      update: (tx) => {
        const result = action === 'complete'
          ? tx.prepare(`
              UPDATE scaleup_projects
                 SET status = 'completed', completed_at = datetime('now'),
                     completed_by_user_id = ?, completed_by_name = ?
               WHERE id = ? AND status = 'active'
            `).run(actualActor.userId == null ? null : actualActor.userId, actualActor.name, projectId)
          : tx.prepare(`
              UPDATE scaleup_projects
                 SET status = 'archived', archived_at = datetime('now'),
                     archived_by_user_id = ?, archived_by_name = ?
               WHERE id = ? AND status = 'completed'
            `).run(actualActor.userId == null ? null : actualActor.userId, actualActor.name, projectId);
        if (result.changes !== 1) throw new Error('放大项目状态已被并发修改');
      },
    });
    return this.getProject(projectId)!;
  }

  completeProject(projectId: unknown, actor?: WorkflowActor): ScaleupProjectDetail {
    return this.transitionProjectLifecycle(projectId, 'complete', actor);
  }

  archiveProject(projectId: unknown, actor?: WorkflowActor): ScaleupProjectDetail {
    return this.transitionProjectLifecycle(projectId, 'archive', actor);
  }

  /**
   * 执行一次放大推演：from_level 已训模型预测 + TS 侧 CI 放大 + OOD/外推判定 → 落 scaleup_runs。
   * @param operatingPoint 目标工况点 {field_code: value}（键 = 真实 field_code）
   */
  async runScaleup(
    projectId: number,
    fromLevel: string,
    toLevel: string,
    operatingPoint: Record<string, number>,
    basisTaskId?: number,
  ): Promise<ScaleupRunResult> {
    const db = getDatabase();
    const warnings: string[] = [];
    const warningItems: ServiceMessageItem[] = [];
    const warn = createWarnCollector(warnings, warningItems);
    const project = db.prepare('SELECT id, status FROM scaleup_projects WHERE id = ?').get(projectId) as { id: number; status: string } | undefined;
    if (!project) return { ok: false, error: `放大项目 ${projectId} 不存在` };
    if (project.status !== 'active') {
      return { ok: false, error: `放大项目当前为 ${project.status}，仅 active 项目允许发起新推演` };
    }

    // 1. 取两级档案
    const levels = db.prepare(
      'SELECT level, process_code, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)'
    ).all(projectId, fromLevel, toLevel) as LevelRow[];
    const from = levels.find((l) => l.level === fromLevel);
    const to = levels.find((l) => l.level === toLevel);
    if (!from || !to) return { ok: false, error: `放大项目缺少 ${!from ? fromLevel : toLevel} 级档案，请先在三级数据管理中补全` };
    if (!from.process_code || !from.process_code.trim()) {
      return { ok: false, error: `${fromLevel} 级未绑定工艺图谱，推演已阻断（不调用 ML、不落默认工艺）` };
    }

    // 2. scale_ratio（to/from 规模基准比）
    //    V6.4 Q1：基准缺失**不再降级按 1 计**。按 1 计会让 CI 不放大、外推域判定恒不触发，
    //    而结果与真做了放大的推演在界面上无从分辨——那是"没放大也照算"的假结果。
    const bases = compareScaleBases(from.scale_basis_json, to.scale_basis_json, fromLevel, toLevel);
    if (bases.ratio === null) return { ok: false, error: bases.incompatible ?? bases.missing.join('；') };
    const scaleRatio = bases.ratio;

    // 3. 取特征载体任务：只允许同工艺、已达到可分析状态、且含有效关键层数值的任务。
    //    未传时也只从合格候选中按最近完成时间选取，绝不以最大 id 静默兜底。
    const fromPc = from.process_code.trim();
    let taskRow: { id: number } | undefined;
    if (basisTaskId !== undefined && basisTaskId !== null && isFinite(Number(basisTaskId))) {
      const bt = db.prepare(
        'SELECT id, process_code, task_status FROM analysis_tasks WHERE id = ?'
      ).get(Number(basisTaskId)) as { id: number; process_code: string | null; task_status: string | null } | undefined;
      if (!bt) return { ok: false, error: `指定基准任务 #${basisTaskId} 不存在，推演已阻断` };
      const btPc = (bt.process_code || '').trim();
      if (btPc !== fromPc) {
        return { ok: false, error: `指定基准任务 #${basisTaskId} 所属工艺（${btPc || '空'}）与 ${fromLevel} 级绑定工艺（${fromPc}）不一致，推演已阻断` };
      }
      const qualification = this.basisTaskQualification(bt.id, bt.task_status);
      if (!qualification.ok) return { ok: false, error: `指定基准任务 #${basisTaskId}${qualification.reason}，推演已阻断` };
      taskRow = { id: bt.id };
    } else {
      taskRow = this.listQualifiedBasisTasks(fromPc, 1).map((task) => ({ id: task.id }))[0];
    }
    if (!taskRow) {
      return { ok: false, error: `工艺 ${from.process_code} 尚无任务数据，无法构造推演上下文。请先为该工艺创建并导入一个任务` };
    }

    // 4–7. 工况点预测 + CI 放大 + OOD / 外推判定。
    //      V6.8 S4-2b 起抽成 predictAtOperatingPoint（只移动、不改行为）；放大推演的 ML 先验证据复用同一实现。
    const prediction = await this.predictAtOperatingPoint({
      basisTaskId: taskRow.id, operatingPoint, scaleRatio, fromProcessCode: from.process_code, warn,
    });
    if (!prediction.ok) return { ok: false, error: prediction.error };
    const { out, predictions, ood, maxRatio, k } = prediction;

    // 8. 起始级预测不是目标装置实测。目标只认同工艺明确给定的工况点和内置体积槽所绑定的档案值。
    const basisValues = this.taskValuesWithUnits(taskRow.id);
    const sameProcess = (to.process_code || '').trim() === fromPc;
    const targetVolume = scaleBases(to.scale_basis_json).volume;
    const mechanismResults = mechanismCorrelationService.list(fromPc)
      .filter(row => row.enabled === 1)
      .map(row => {
        const target: Record<string, MechanismValue> = Object.create(null);
        if (sameProcess) {
          for (const [code, value] of Object.entries(operatingPoint)) {
            if (Number.isFinite(value)) target[code] = value; // 工况点依字段字典；不能套用原任务录入单位。
          }
          if (row.builtin && row.pack_id === 'builtin' && builtinMechanismSlotUnit(row.name, '$volume') === 'm³') {
            let field: unknown;
            try { field = JSON.parse(row.binding_json || '{}')?.$volume; } catch { /* 按原求值器判缺绑定 */ }
            if (typeof field === 'string' && field.trim()) {
              if (targetVolume !== null) target[field.trim()] = { value: targetVolume, unit: 'm³' };
              else delete target[field.trim()];
            }
          }
        }
        const result = mechanismCorrelationService.evaluateCorrelation(row, basisValues, target);
        return {
          name: row.name, ...result,
          ...(result.skipped ? { warning: '关联式未能比对起始级与目标级：' + result.warning } : {}),
          limit_pct: row.deviation_pct, range_lo: row.range_lo, range_hi: row.range_hi,
        };
      });
    assertScaleupResultJson('mechanism_json', mechanismResults);

    // 8b. V6.4 Q1：跨装置口径披露 + to 级可行性边界判定。
    //     两级工艺不同时这里是**唯一**会说实话的地方——此前既不报错、结果也看着正常。
    const crossScope = this.buildCrossProcessScope({
      fromLevel, toLevel, fromProcessCode: fromPc, toProcessCode: (to.process_code || '').trim() || null,
      operatingPoint, predictions, warn,
    });

    // 9. 落库（predict_json 强制含 CI；operating_point 随 run 落库供 B3 敏感度复算；
    //    V5.3 T1：落基准任务/模型版本/本次 CI k 值/外推上限，令推演依据事后可还原）
    const modelVersion = out.model_version ?? null;
    assertScaleupResultJson('predict_json', predictions);
    let runId = 0;
    const runSnapshot = this.buildRunSnapshot(projectId, fromLevel, toLevel, fromPc, mechanismResults);
    db.transaction(() => {
      const ins = db.prepare(`
        INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json,
                                  basis_task_id, model_version, ci_k_used, extrapolation_limit_used, mechanism_json, run_snapshot_json,
                                  cross_scope_json, cross_scope_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(projectId, fromLevel, toLevel, scaleRatio, JSON.stringify(predictions), ood ? 1 : 0, JSON.stringify(operatingPoint),
             taskRow.id, modelVersion, k, maxRatio, JSON.stringify(mechanismResults), JSON.stringify(runSnapshot),
             JSON.stringify(crossScope), crossScope.content_hash);
      runId = Number(ins.lastInsertRowid);
      // R2：业务 run 和 manifest 必须同一事务提交，不能留下“有推演、无复现证据”的半成品。
      runManifestService.createOn(db, {
        entityType: 'scaleup_run', entityId: runId, taskId: taskRow.id,
        // Q1：跨装置作用域披露一并进入清单输入快照——它是"这次算的是什么"的一部分，
        // 而清单的 input_snapshot_sha256 给了它一个独立于 scaleup_runs 行的锚。
        inputSnapshot: { project_id: projectId, from_level: fromLevel, to_level: toLevel, scale_ratio: scaleRatio, operating_point: operatingPoint, basis_task_id: taskRow.id, cross_scope_hash: crossScope.content_hash },
        // G3：工艺显式传入，让清单钉住当时的图谱/语义/单位/约束版本。
        // 此前这里写死 graphSha256: null，等于宣告"本次运行不知道自己依据了哪版图谱"。
        modelVersion, modelPool: { process_code: fromPc }, processCode: fromPc,
        settings: { ci_k: k, extrapolation_limit: maxRatio }, algorithmVersion: 'v5.5-scaleup-v1',
      });
    })();

    return {
      ok: true,
      run_id: runId,
      project_id: projectId,
      from_level: fromLevel,
      to_level: toLevel,
      scale_ratio: scaleRatio,
      predictions,
      ood,
      ood_status: out.ood_status || 'unknown',
      confidence: typeof out.confidence_score === 'number' ? out.confidence_score : null,
      cross_scope: crossScope,
      warnings,
      warning_items: warningItems,
    };
  }

  /**
   * 在给定工况点上做一次临时预测（不落库）、按放大倍数放宽区间、判定 OOD / 外推。
   *
   * V6.8 S4-2b：从 runScaleup 的第 4–7 步原样抽出（只移动、不改行为；错误文案与警示顺序逐字保持）。
   * 它只调 predictEphemeral——不写 ml_prediction_results、不碰基准任务自己的基线预测；
   * 资格（生产模式须已上岗模型、H10 按上岗版本加载）由 mlBridgeService 内部把关，不在此放宽。
   */
  async predictAtOperatingPoint(args: {
    basisTaskId: number;
    operatingPoint: Record<string, number>;
    scaleRatio: number;
    fromProcessCode: string;
    warn: ReturnType<typeof createWarnCollector>;
  }): Promise<
    { ok: false; error: string }
    | {
      ok: true;
      out: Awaited<ReturnType<typeof mlBridgeService.predictEphemeral>>;
      predictions: Record<string, ScaleupPrediction>;
      ood: boolean; mlOod: boolean; extrapolated: boolean; maxRatio: number; k: number;
    }
  > {
    const { basisTaskId, operatingPoint, scaleRatio, fromProcessCode, warn } = args;
    // 4. 原始六层包 + 工况点嵌套覆盖（§0-E.2）
    let contextPkg: Record<string, unknown>;
    try {
      const taskDetail = processRepository.getTaskDetail(basisTaskId);
      if (!taskDetail) return { ok: false, error: `任务 #${basisTaskId} 详情读取失败，无法构造推演上下文` };
      contextPkg = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>;
    } catch (e) {
      return { ok: false, error: `构造六层数据包失败：${(e as Error).message}` };
    }
    const modCtx = JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>;
    const unmatched = this.applyOverrides(modCtx, operatingPoint, basisTaskId);
    for (const fc of unmatched) warn('工况点字段 {field} 未命中任务上下文，未生效', { field: fc });

    // 5. 临时预测（不落库）
    let out;
    try {
      out = await mlBridgeService.predictEphemeral({ task_id: basisTaskId, context_json: modCtx });
    } catch (e) {
      return { ok: false, error: `ML 预测失败：${(e as Error).message}。请确认 ML 服务在线且该工艺已训练模型` };
    }

    // 公式回退（该工艺无已训模型）不是可信的放大依据 → 明确拒绝而非给假 CI
    let predRoot: Record<string, unknown> = {};
    try { predRoot = JSON.parse(out.prediction_json) as Record<string, unknown>; } catch { /* 下方按空处理 */ }
    if (predRoot['source'] === 'formula') {
      return { ok: false, error: `工艺 ${fromProcessCode} 尚未训练 ML 模型（预测走公式回退），放大推演不可用。请先训练模型` };
    }

    // 6. CI 放大：ci_width = base_width × (1 + k·ln(max(ratio,1)))
    const k = settingNum('scaleup_ci_k', 0.5);
    const ratioForCI = Math.max(scaleRatio, 1);
    const amplify = 1 + k * Math.log(ratioForCI);

    const predictions: Record<string, ScaleupPrediction> = {};
    const predList = Array.isArray(predRoot['predictions']) ? (predRoot['predictions'] as Array<Record<string, unknown>>) : [];
    for (const p of predList) {
      const fc = p['field_code'] as string | undefined;
      const mean = typeof p['predicted_value'] === 'number' ? (p['predicted_value'] as number) : null;
      if (!fc || mean === null || !isFinite(mean)) continue;
      const q10 = typeof p['q10'] === 'number' ? (p['q10'] as number) : null;
      const q90 = typeof p['q90'] === 'number' ? (p['q90'] as number) : null;
      let baseWidth: number;
      if (q10 !== null && q90 !== null && isFinite(q10) && isFinite(q90)) {
        baseWidth = Math.abs(q90 - q10);
      } else {
        baseWidth = Math.abs(mean) * 0.2;   // 无分位模型时的保守缺省宽度
        warn('目标 {field} 无模型分位区间，CI 按 ±10% 缺省宽度估计', { field: fc });
      }
      const width = baseWidth * amplify;
      predictions[fc] = {
        mean: Math.round(mean * 10000) / 10000,
        ci_low: Math.round((mean - width / 2) * 10000) / 10000,
        ci_high: Math.round((mean + width / 2) * 10000) / 10000,
        base_q10: q10, base_q90: q90,
      };
    }
    if (Object.keys(predictions).length === 0) {
      return { ok: false, error: '模型未产出任何数值目标，无法推演。请确认该工艺模型已训练并配置了目标字段' };
    }

    // 7. OOD/外推判定（红线二）：ML OOD 或放大倍数超可信外推域，二者任一即警示
    const mlOod = out.ood_status !== 'in_dist';   // near_boundary/out_of_dist/unknown 均按 OOD 保守处理
    const maxRatio = settingNum('scaleup_extrapolation_ratio', 10);
    const extrapolated = scaleRatio > maxRatio;
    if (extrapolated) warn('放大倍数 {ratio}× 超出可信外推域（上限 {maxRatio}×），结果仅供参考', { ratio: scaleRatio.toFixed(1), maxRatio });
    if (mlOod) warn('工况点超出模型训练域（OOD），推演结果仅供参考');
    const ood = mlOod || extrapolated;
    return { ok: true, out, predictions, ood, mlOod, extrapolated, maxRatio, k };
  }

  /**
   * V6.8 S4-2b：机理校核结论（只给关联式名称与通过 / 偏差，不含数值），供放大推演的 ML 先验证据。
   * 判据与 runScaleup 第 8 步同一个（基准任务实测值 vs 基准值被预测值覆盖后的目标值），只是不落库、不带数值。
   */
  mechanismVerdicts(
    basisTaskId: number,
    fromProcessCode: string,
    predictions: Record<string, ScaleupPrediction>,
  ): Array<{ name: string; passed: boolean | null }> {
    const basisValues = this.taskValuesWithUnits(basisTaskId);
    const targetValues: Record<string, MechanismValue> = { ...basisValues };
    for (const [fieldCode, value] of Object.entries(predictions)) {
      const basis = basisValues[fieldCode];
      targetValues[fieldCode] = typeof basis === 'object' ? { value: value.mean, unit: basis.unit } : value.mean;
    }
    return mechanismCorrelationService.list(fromProcessCode)
      .filter((row) => row.enabled === 1)
      .map((row) => {
        const evaluation = mechanismCorrelationService.evaluateCorrelation(row, basisValues, targetValues);
        return { name: row.name, passed: evaluation.passed === true ? true : evaluation.passed === false ? false : null };
      });
  }

  /** 推演记录回看（predict_json/risk_json/econ_json 原样返回，由前端 JSON.parse） */
  listRuns(projectId: number): Array<Record<string, unknown>> {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM scaleup_runs WHERE project_id = ? ORDER BY created_at DESC, id DESC'
    ).all(projectId) as Array<Record<string, unknown>>;
  }

  /** V5.4 D1：写入人工族标签；空白标签统一还原为 NULL。 */
  setFamilyTag(runIdRaw: unknown, tagRaw: unknown): { run_id: number; family_tag: string | null } {
    const runId = parseInt(String(runIdRaw), 10);
    if (!isFinite(runId) || runId <= 0) throw new Error('run_id 不合法');
    const familyTag = tagRaw === null || tagRaw === undefined ? null : String(tagRaw).trim() || null;
    const db = getDatabase();
    const result = db.prepare('UPDATE scaleup_runs SET family_tag=? WHERE id=?').run(familyTag, runId);
    if (result.changes === 0) throw new Error(`推演记录 ${runId} 不存在`);
    return { run_id: runId, family_tag: familyTag };
  }

  /** V5.4 D1：列出已有非空族标签，供 UI 下拉复用。 */
  listFamilyTags(projectIdRaw?: unknown): string[] {
    let projectId: number | undefined;
    if (projectIdRaw !== undefined && projectIdRaw !== null && String(projectIdRaw).trim() !== '') {
      projectId = parseInt(String(projectIdRaw), 10);
      if (!isFinite(projectId) || projectId <= 0) throw new Error('projectId 不合法');
    }
    const db = getDatabase();
    const where = projectId === undefined ? '' : 'WHERE project_id=?';
    const rows = db.prepare(`
      SELECT DISTINCT TRIM(family_tag) AS family_tag FROM scaleup_runs
      ${where}${where ? ' AND' : ' WHERE'} family_tag IS NOT NULL AND TRIM(family_tag) != ''
      ORDER BY family_tag COLLATE NOCASE
    `).all(...(projectId === undefined ? [] : [projectId])) as Array<{ family_tag: string }>;
    return rows.map(row => row.family_tag);
  }

  /**
   * V5.4 D1：一次拉取推演记录后在内存按族分组，不为每个族额外查询。
   * family_key 保持稳定、可展示：project_id + from_level + '→' + (family_tag ?? '')。
   */
  getFamilySummary(projectIdRaw?: unknown): ScaleupFamilySummary[] {
    let projectId: number | undefined;
    if (projectIdRaw !== undefined && projectIdRaw !== null && String(projectIdRaw).trim() !== '') {
      projectId = parseInt(String(projectIdRaw), 10);
      if (!isFinite(projectId) || projectId <= 0) throw new Error('projectId 不合法');
    }
    type FamilyRun = { id: number; project_id: number; from_level: string; to_level: string; family_tag: string | null; predict_json: string | null; actual_json: string | null; created_at: string };
    const db = getDatabase();
    const runs = db.prepare(`SELECT id, project_id, from_level, to_level, family_tag, predict_json, actual_json, created_at FROM scaleup_runs ${projectId === undefined ? '' : 'WHERE project_id=?'} ORDER BY created_at ASC, id ASC`)
      .all(...(projectId === undefined ? [] : [projectId])) as FamilyRun[];
    const groups = new Map<string, FamilyRun[]>();
    for (const run of runs) {
      const tag = run.family_tag && run.family_tag.trim() ? run.family_tag.trim() : null;
      const key = `${run.project_id}|${run.from_level}→${run.to_level}|${tag || ''}`;
      const group = groups.get(key) || []; group.push({ ...run, family_tag: tag }); groups.set(key, group);
    }
    const summaries: ScaleupFamilySummary[] = [];
    type FamilyPrediction = { mean: number; ci_low: number; ci_high: number };
    const latestActuals = new Map<string, { run: FamilyRun; actuals: Record<string, unknown>; predictions: Record<string, FamilyPrediction> }>();
    const wantedFields = new Set<string>();
    for (const [familyKey, group] of groups) {
      const ciRuns = group.map(run => ({ run, width: this.averageCiWidth(run.predict_json) })).filter(item => item.width !== null) as Array<{ run: FamilyRun; width: number }>;
      let latest: { run: FamilyRun; actuals: Record<string, unknown>; predictions: Record<string, FamilyPrediction> } | null = null;
      for (const run of group) {
        const actuals = this.parseActuals(run.actual_json);
        if (actuals) latest = { run, actuals, predictions: this.parsePredictions(run.predict_json) };
      }
      if (latest) {
        latestActuals.set(familyKey, latest);
        Object.keys(latest.actuals).forEach(fieldCode => wantedFields.add(fieldCode));
      }
      const first = ciRuns.length >= 2 ? ciRuns[0] : null; const last = ciRuns.length >= 2 ? ciRuns[ciRuns.length - 1] : null;
      summaries.push({
        family_key: familyKey, project_id: group[0].project_id, from_level: group[0].from_level, to_level: group[0].to_level, family_tag: group[0].family_tag,
        run_count: group.length,
        hit_rate_series: group.filter(run => this.parseActuals(run.actual_json) !== null).map(run => ({ run_id: run.id, created_at: run.created_at, ...this.computeRunHitRate(run.predict_json, run.actual_json) })),
        ci_width_ratio: first && last && Math.abs(first.width) > 1e-12 ? last.width / first.width : null,
        first_ci_width: first?.width ?? null, last_ci_width: last?.width ?? null,
        latest_actual_run_id: latest?.run.id ?? null, latest_actual_at: latest?.run.created_at ?? null, deviation_top3: [],
      });
    }
    const fieldNames = new Map<string, string>();
    if (wantedFields.size) {
      const fields = [...wantedFields]; const placeholders = fields.map(() => '?').join(',');
      const rows = db.prepare(`SELECT field_code, field_name FROM field_dictionary WHERE field_code IN (${placeholders})`).all(...fields) as Array<{ field_code: string; field_name: string | null }>;
      rows.forEach(row => fieldNames.set(row.field_code, row.field_name || row.field_code));
    }
    for (const summary of summaries) {
      const latest = latestActuals.get(summary.family_key); if (!latest) continue;
      const deviations: ScaleupFamilyDeviation[] = [];
      for (const [fieldCode, entry] of Object.entries(latest.actuals)) {
        if (!entry || typeof entry !== 'object') continue;
        const actual = parseFloat(String((entry as Record<string, unknown>).value));
        const predict = latest.predictions[fieldCode]?.mean;
        if (!isFinite(actual) || !isFinite(predict) || Math.abs(predict) <= 1e-12) continue;
        deviations.push({ field_code: fieldCode, field_name: fieldNames.get(fieldCode) || fieldCode, actual, predict, deviation_rate: Math.abs(actual - predict) / Math.abs(predict) });
      }
      summary.deviation_top3 = deviations.sort((a, b) => b.deviation_rate - a.deviation_rate).slice(0, 3);
    }
    return summaries;
  }

  /** M4：三张任务值表统一为机理服务可消费的带单位值映射。 */
  private taskValuesWithUnits(taskId: number): Record<string, MechanismValue> {
    const db = getDatabase();
    const rows = db.prepare(`
      WITH task_values AS (
        SELECT field_code, actual_value AS value FROM task_process_metric_values WHERE task_id = ? AND actual_value IS NOT NULL
        UNION ALL SELECT field_code, value_number AS value FROM task_raw_material_metric_values WHERE task_id = ? AND value_number IS NOT NULL
        UNION ALL SELECT field_code, actual_value_number AS value FROM task_product_result_values WHERE task_id = ? AND actual_value_number IS NOT NULL
      )
      SELECT v.field_code, v.value, fd.unit
        FROM task_values v LEFT JOIN field_dictionary fd ON fd.field_code = v.field_code
    `).all(taskId, taskId, taskId) as Array<{ field_code: string; value: number; unit: string | null }>;
    const values: Record<string, MechanismValue> = {};
    for (const row of rows) {
      if (typeof row.value === 'number' && isFinite(row.value)) values[row.field_code] = { value: row.value, unit: row.unit };
    }
    return values;
  }

  private parseMechanismResults(raw: string | null | undefined): Array<MechanismEvaluation & Record<string, unknown>> {
    try {
      const value = JSON.parse(raw || '[]');
      return Array.isArray(value) ? value.filter((item): item is MechanismEvaluation & Record<string, unknown> => !!item && typeof item === 'object') : [];
    } catch { return []; }
  }

  /**
   * V5.3 T4：组装单次放大推演的可行性报告。
   *
   * 此处只生成结构化数据和安全 HTML；落盘仍由既有 report:exportPdf /
   * report:exportDoc 通道完成，避免形成第二套 PDF/Word 导出栈。
   */
  buildFeasibilityReport(runIdRaw: number): ScaleupFeasibilityReport {
    const runId = parseInt(String(runIdRaw), 10);
    if (!isFinite(runId)) throw new Error('runId 不合法');
    const db = getDatabase();
    const run = db.prepare('SELECT * FROM scaleup_runs WHERE id = ?').get(runId) as ScaleupRunRow | undefined;
    if (!run) throw new Error(`放大推演记录 ${runId} 不存在`);
    const project = db.prepare('SELECT name FROM scaleup_projects WHERE id = ?').get(run.project_id) as { name: string } | undefined;
    if (!project) throw new Error(`放大项目 ${run.project_id} 不存在`);

    const lang = scaleupReportLanguage();
    const L = (zh: string, en: string) => lang === 'en' ? en : zh;
    const title = L('放大可行性评估报告', 'Scale-up Feasibility Assessment Report');
    const disclaimer = L('本报告基于模型推演生成，不替代财务核算与工程评估', 'This report is generated from model simulation and does not replace financial accounting or engineering assessment.');
    const predictions = this.parsePredictions(run.predict_json);
    const parseObject = (raw: string | null | undefined): Record<string, unknown> | null => {
      try {
        const value = JSON.parse(raw || '');
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
      } catch { return null; }
    };
    const runSnapshot = parseObject(run.run_snapshot_json);
    const snapshotProject = runSnapshot?.project as Record<string, unknown> | undefined;
    const projectName = typeof snapshotProject?.name === 'string' ? snapshotProject.name : project.name;
    const risk = parseObject(run.risk_json);
    const econ = isEconomicsEnabled() ? parseObject(run.econ_json) : null;
    const actuals = parseObject(run.actual_json) || {};
    const mechanismResults = this.parseMechanismResults(run.mechanism_json);
    // P3：历史报告只消费 run 创建瞬间的固化上下文，绝不能把当前档案/图谱/规则倒灌进历史结论。
    // 旧 run 没有快照时宁可明确标为不可完整复现，也不伪造“当前即历史”。
    const snapshotComparison = runSnapshot?.comparison as Record<string, unknown> | undefined;
    const pi = (snapshotComparison?.pi_similarity || null) as PiSimilarityReport | null;
    const topology = (snapshotComparison?.topology_difference || null) as TopologyDiffResult | null;
    const comparisonWarnings: string[] = runSnapshot
      ? []
      : [L('该历史推演未固化档案/图谱/规则快照，仅可查看已持久化结果，不可完整复现。', 'This legacy run has no frozen profile/graph/rule snapshot; only persisted results can be viewed.')];

    const predictionEntries = Object.entries(predictions).map(([field_code, p]) => ({ field_code, mean: p.mean, ci_low: p.ci_low, ci_high: p.ci_high }));
    const actualComparison = predictionEntries.map((p) => {
      const raw = actuals[p.field_code];
      const value = raw && typeof raw === 'object' ? parseFloat(String((raw as Record<string, unknown>).value)) : NaN;
      return {
        field_code: p.field_code, prediction_mean: p.mean, ci_low: p.ci_low, ci_high: p.ci_high,
        actual: isFinite(value) ? value : null,
        ci_hit: isFinite(value) ? value >= p.ci_low && value <= p.ci_high : null,
      };
    });
    const equipmentRisks = Array.isArray(risk?.equipment_risks) ? risk!.equipment_risks : [];
    // Q1-A：披露句直接取 run 上固化的那一份并做哈希校验，**不在报告里重算一遍**——
    // 报告重算等于允许"报告说的"和"当时记的"不一致。校验不通过时如实写进限制条款。
    const crossScope = this.getCrossScope(run.id);
    const crossScopeVerify = this.verifyCrossScopeHash(run.id);
    const crossScopeLimitations: string[] = [];
    if (!crossScope) {
      crossScopeLimitations.push(L(
        '该次推演未固化跨装置口径披露（在该能力落地之前执行），不得据此认为两级字段口径已核对。',
        'This run has no frozen cross-device scope disclosure (executed before this capability landed); do not assume field alignment was verified.',
      ));
    } else {
      if (!crossScopeVerify.matches) {
        crossScopeLimitations.push(L(
          '跨装置口径披露的内容哈希校验未通过，该段披露可能已被改动，不可作为证据。',
          'The cross-device scope disclosure failed content-hash verification and cannot be used as evidence.',
        ));
      }
      if (crossScope.cross_process) crossScopeLimitations.push(...crossScope.disclosure);
      if (crossScope.feasibility.verdict === 'INFEASIBLE') {
        crossScopeLimitations.push(L(
          '可实现性判定为「在目标装置上不可实现」：推演结果落在 to 级装置的硬边界之外。',
          'Feasibility verdict is NOT ACHIEVABLE on the target unit: results fall outside the to-level hard boundaries.',
        ));
      }
    }
    const limitations = [
      L('预测结果含置信区间，应结合试验与工程复核后使用。', 'Predictions include confidence intervals and must be used with experimental and engineering review.'),
      run.ood === 1 ? L('本次推演触发 OOD/外推提示，结论仅供参考。', 'This run triggered an OOD/extrapolation warning; conclusions are for reference only.') : null,
      equipmentRisks.length > 0 ? L('设备风险为筛查提示，不构成设备设计校核结论。', 'Equipment risks are screening prompts, not equipment design-verification conclusions.') : null,
      ...crossScopeLimitations,
      ...comparisonWarnings,
    ].filter((x): x is string => !!x);
    const verdict = crossScope?.feasibility.verdict === 'INFEASIBLE'
      ? L('不建议推进：可实现性判定为在目标装置上不可实现。', 'Not recommended: feasibility verdict is NOT ACHIEVABLE on the target unit.')
      : run.ood === 1 || equipmentRisks.some((x: unknown) => (x as { severity?: string }).severity === 'critical')
      ? L('建议谨慎推进：需先完成风险与工程复核。', 'Proceed with caution: complete risk and engineering review first.')
      : L('具备进一步评估基础：仍需结合实测与工程复核。', 'Suitable for further evaluation: measurement and engineering review are still required.');

    const sections = {
      basic_information_and_provenance: {
        project_name: projectName, run_id: run.id, created_at: run.created_at || null,
        from_level: run.from_level, to_level: run.to_level, scale_ratio: run.scale_ratio ?? null,
        basis_task_id: run.basis_task_id ?? null, model_version: run.model_version ?? null,
        ci_k_used: run.ci_k_used ?? null, extrapolation_limit_used: run.extrapolation_limit_used ?? null,
      },
      prediction_results: { entries: predictionEntries, ood: run.ood === 1 },
      equipment_risks: { items: equipmentRisks, warnings: Array.isArray(risk?.warnings) ? risk!.warnings : [] },
      economic_estimate: { available: !!econ, assessment: econ },
      pi_similarity_and_topology_difference: { pi_similarity: pi, topology_summary: topology?.summary ?? null, warnings: comparisonWarnings },
      actual_comparison: { verified_at: run.verified_at ?? null, entries: actualComparison, available: Object.keys(actuals).length > 0 },
      mechanism_check: {
        available: mechanismResults.length > 0, entries: mechanismResults,
        evidence: mechanismResults.length
          ? heuristicEvidence('仅适用于当前 run 已绑定的机理关联式、字段映射和判据；用于一致性提示，不构成设计校核或人工结论。', mechanismResults.length)
          : insufficientEvidence('未配置或未命中机理关联式，不能作机理一致性结论。', 0),
      },
      cross_process_scope_and_feasibility: {
        available: !!crossScope,
        content_hash: crossScope?.content_hash ?? null,
        content_hash_verified: crossScopeVerify.matches,
        content_hash_reason: crossScopeVerify.reason,
        cross_process: crossScope?.cross_process ?? null,
        to_process_participated_in_computation: crossScope ? crossScope.to_process_participated_in_computation : null,
        disclosure: crossScope?.disclosure ?? [],
        field_mapping: crossScope?.field_mapping ?? null,
        feasibility: crossScope?.feasibility ?? null,
      },
      conclusion_and_limitations: { verdict, limitations },
    };
    const yesNo = (v: boolean) => v ? L('是', 'Yes') : L('否', 'No');
    const val = (v: unknown) => v === null || v === undefined || v === '' ? L('未提供', 'Not provided') : String(v);
    const table = (headers: string[], rows: Array<Array<unknown>>) => `<table><thead><tr>${headers.map((h) => `<th>${escapeReportHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeReportHtml(cell)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}">${escapeReportHtml(L('暂无数据', 'No data available'))}</td></tr>`}</tbody></table>`;
    const section = (heading: string, body: string) => `<section><h2>${escapeReportHtml(heading)}</h2>${body}</section>`;
    const riskRows = equipmentRisks.map((item: unknown) => {
      const r = item as Record<string, unknown>;
      return [r.field_code, r.kind, r.severity, r.ref, r.match || L('未标注', 'Not specified'), r.unit_normalized === true ? L('已归一', 'Normalized') : L('未归一', 'Not normalized'), r.note];
    });
    const econRows = econ ? Object.entries(econ).filter(([key]) => ['current_margin', 'annualized_margin_delta', 'roi', 'paybackHint', 'warnings'].includes(key)).map(([key, value]) => [key, Array.isArray(value) ? value.join('；') : val(value)]) : [];
    const econSectionHtml = isEconomicsEnabled() ? section(L('④ 经济估算', '4. Economic Estimate'), table([L('项目', 'Item'), L('数值', 'Value')], econRows)) : '';
    const piRows = pi?.entries.map((entry) => [entry.basis_key, entry.dimension_key, entry.from_value, entry.to_value, entry.ratio, yesNo(entry.conserved)]) || [];
    const mechanismRows = mechanismResults.map((entry) => {
      const number = (value: unknown) => typeof value === 'number' && isFinite(value) ? Number(value.toFixed(4)).toString() : L('未提供', 'Not provided');
      const criterion = entry.criterion === 'ratio'
        ? `${L('偏差不超过', 'Deviation within ')} ±${number(entry.limit_pct)}%`
        : entry.criterion === 'range'
          ? `${L('目标值范围', 'Target range')} ${number(entry.range_lo)} ~ ${number(entry.range_hi)}`
          : L('目标布尔结果为真', 'Target boolean result is true');
      const conclusion = entry.passed === null
        ? `${L('跳过：', 'Skipped: ')}${entry.warning || L('无可用值', 'no usable value')}`
        : entry.passed
          ? L('通过✔', 'Pass ✔')
          : `${L('超限⚠', 'Exceeded ⚠')} (${entry.severity === 'hard' ? L('硬约束', 'Hard') : L('软约束', 'Soft')})`;
      return [entry.name, number(entry.basis_value), number(entry.target_value), entry.deviation_pct === undefined ? L('不适用', 'N/A') : `${number(entry.deviation_pct)}%`, criterion, conclusion];
    });
    const feasibilityVerdictLabel = !crossScope ? L('未提供', 'Not provided')
      : crossScope.feasibility.verdict === 'INFEASIBLE' ? L('在目标装置上不可实现', 'Not achievable on target unit')
        : crossScope.feasibility.verdict === 'FEASIBLE' ? L('在已判定范围内可实现', 'Achievable within assessed scope')
          : L('未判定', 'Not assessed');
    const mappingStatusLabel = (status: string) => status === 'CONFIRMED' ? L('已确认映射', 'Confirmed')
      : status === 'IDENTITY' ? L('同工艺，天然对齐', 'Same process, aligned')
        : L('无映射', 'No mapping');
    const mappingRows = (crossScope?.field_mapping.entries || []).map((entry) => [
      entry.from_field_code, entry.from_value, entry.to_field_code || L('无映射', 'No mapping'),
      mappingStatusLabel(entry.mapping_status), entry.note || '',
    ]);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:SimSun,"Segoe UI",sans-serif;color:#1a2332;line-height:1.55;padding:0 4mm 22mm;}h1,h2{font-family:SimHei,"Segoe UI",sans-serif;}h1{font-size:22px;text-align:center;}h2{font-size:16px;border-bottom:1px solid #c8d0db;padding-bottom:4px;margin-top:22px;}table{border-collapse:collapse;width:100%;margin:8px 0 14px;}th,td{border:1px solid #d7dee8;padding:5px 7px;font-size:11px;text-align:left;vertical-align:top;}th{background:#f2f5f9;}ul{padding-left:20px;}.report-disclaimer{position:fixed;bottom:0;left:0;right:0;padding:6px 14mm;background:#f7f8fa;border-top:1px solid #d7dee8;color:#5c6573;font-size:9px;text-align:center;}</style></head><body>
<h1>${escapeReportHtml(title)}</h1><p>${escapeReportHtml(projectName)} · Run #${run.id}</p>
${section(L('① 基本信息与溯源', '1. Basic Information and Provenance'), table([L('项目', 'Project'), L('推演编号', 'Run ID'), L('层级', 'Levels'), L('放大倍数', 'Scale Ratio'), L('基准任务', 'Basis Task'), L('模型版本', 'Model Version'), L('CI 系数', 'CI Coefficient'), L('外推上限', 'Extrapolation Limit')], [[projectName, run.id, `${run.from_level} → ${run.to_level}`, val(run.scale_ratio), val(run.basis_task_id), val(run.model_version), val(run.ci_k_used), val(run.extrapolation_limit_used)]]))}
${section(L('② 预测结果', '2. Prediction Results'), `<p>${escapeReportHtml(L('OOD 提示：', 'OOD warning: '))}${escapeReportHtml(yesNo(run.ood === 1))}</p>${table([L('字段', 'Field'), L('预测均值', 'Predicted Mean'), L('CI 下限', 'CI Low'), L('CI 上限', 'CI High')], predictionEntries.map((p) => [p.field_code, p.mean, p.ci_low, p.ci_high]))}`)}
${section(L('③ 设备风险清单', '3. Equipment Risk List'), table([L('字段', 'Field'), L('类别', 'Type'), L('严重度', 'Severity'), L('定位', 'Reference'), L('匹配方式', 'Match'), L('单位', 'Unit'), L('定位说明', 'Location Note')], riskRows))}
${econSectionHtml}
${section(L('⑤ π 相似性与拓扑差异', '5. Pi Similarity and Topology Difference'), `<p>${escapeReportHtml(L('π 判定：', 'Pi conclusion: '))}${escapeReportHtml(pi?.conclusion || L('未提供', 'Not provided'))}</p>${table([L('基准', 'Basis'), L('量纲', 'Dimension'), L('从级值', 'From'), L('至级值', 'To'), L('比值', 'Ratio'), L('守恒', 'Conserved')], piRows)}<p>${escapeReportHtml(L('拓扑摘要：', 'Topology summary: '))}${escapeReportHtml(topology ? JSON.stringify(topology.summary) : L('未提供', 'Not provided'))}</p>`)}
${section(L('⑥ 实测对比', '6. Actual Comparison'), `<p>${escapeReportHtml(L('回录时间：', 'Verified at: '))}${escapeReportHtml(val(run.verified_at))}</p>${table([L('字段', 'Field'), L('预测均值', 'Predicted Mean'), L('CI 区间', 'CI Interval'), L('实测值', 'Actual'), L('命中 CI', 'Within CI')], actualComparison.map((x) => [x.field_code, x.prediction_mean, `${x.ci_low} ~ ${x.ci_high}`, val(x.actual), x.ci_hit === null ? L('未回录', 'Not recorded') : yesNo(x.ci_hit)]))}`)}
${section(L('⑦ 结论与限制', '7. Conclusion and Limitations'), `<p>${escapeReportHtml(verdict)}</p><ul>${limitations.map((x) => `<li>${escapeReportHtml(x)}</li>`).join('')}</ul>`)}
${section(L('⑧ 机理校核', '8. Mechanism Check'), mechanismRows.length ? table([L('关联式', 'Correlation'), L('基准值', 'Basis'), L('目标值', 'Target'), L('偏差%', 'Deviation %'), L('判据', 'Criterion'), L('结论', 'Conclusion')], mechanismRows) : `<p>${escapeReportHtml(L('未启用机理关联式', 'No mechanism correlations enabled'))}</p>`)}
${section(L('⑨ 跨装置口径与可实现性', '9. Cross-device Scope and Achievability'), crossScope
    ? `<ul>${crossScope.disclosure.map((line) => `<li>${escapeReportHtml(line)}</li>`).join('')}</ul>`
      + `<p>${escapeReportHtml(L('可实现性判定：', 'Feasibility verdict: '))}${escapeReportHtml(feasibilityVerdictLabel)}`
      + `　${escapeReportHtml(L('披露内容哈希校验：', 'Disclosure hash check: '))}${escapeReportHtml(crossScopeVerify.matches ? L('通过', 'Passed') : crossScopeVerify.reason)}</p>`
      + table([L('from 级字段', 'From Field'), L('取值', 'Value'), L('to 级字段', 'To Field'), L('映射状态', 'Mapping'), L('说明', 'Note')], mappingRows)
      + (crossScope.feasibility.violations.length
        ? table([L('类别', 'Type'), L('to 级字段', 'To Field'), L('数值', 'Value'), L('边界', 'Boundary'), L('严重度', 'Severity'), L('说明', 'Note')],
          crossScope.feasibility.violations.map((v) => [v.kind, v.to_field_code, v.value, v.bound, v.severity, v.note]))
        : `<p>${escapeReportHtml(L('未发现越界项', 'No boundary violations found'))}</p>`)
      + `<ul>${crossScope.feasibility.reasons.map((line) => `<li>${escapeReportHtml(line)}</li>`).join('')}</ul>`
    : `<p>${escapeReportHtml(L('该次推演未固化跨装置口径披露', 'This run has no frozen cross-device scope disclosure'))}</p>`)}
<footer class="report-disclaimer">${escapeReportHtml(disclaimer)}</footer></body></html>`;
    return { report_type: 'scaleup_feasibility', title, language: lang, file_name: `scaleup_feasibility_run_${run.id}`, sections, disclaimer, html };
  }

  /**
   * V5.1 S3：from 级绑定工艺任务的三层实际值，统一为字段化只读返回体。
   * V5.3 T1：传入 taskId 时按归属校验后用该任务取值（供 UI 按所选基准任务填充当前值），
   *          未传维持"最近任务"现状。
   */
  getLevelCurrentValues(projectIdRaw: number, fromLevelRaw: string, taskIdRaw?: number): {
    project_id: number;
    from_level: ScaleupLevelName;
    process_code: string;
    task: { id: number; task_code: string; task_name: string; created_at: string };
    fields: ScaleupCurrentField[];
  } {
    const projectId = parseInt(String(projectIdRaw), 10);
    if (!isFinite(projectId)) throw new Error('projectId 不合法');
    const fromLevel = normalizeLevel(fromLevelRaw);
    const db = getDatabase();
    const level = db.prepare(
      'SELECT process_code FROM scaleup_levels WHERE project_id = ? AND level = ?'
    ).get(projectId, fromLevel) as { process_code: string | null } | undefined;
    const processCode = level?.process_code?.trim() || '';
    if (!processCode) throw new Error(`${fromLevel} 级未绑定工艺`);
    let task: { id: number; task_code: string; task_name: string; created_at: string } | undefined;
    if (taskIdRaw !== undefined && taskIdRaw !== null && isFinite(Number(taskIdRaw))) {
      const picked = db.prepare(`
        SELECT id, task_code, task_name, created_at, process_code
          FROM analysis_tasks WHERE id = ?
      `).get(Number(taskIdRaw)) as { id: number; task_code: string; task_name: string; created_at: string; process_code: string | null } | undefined;
      if (!picked) throw new Error(`基准任务 #${taskIdRaw} 不存在`);
      if ((picked.process_code || '').trim() !== processCode) {
        throw new Error(`基准任务 #${taskIdRaw} 所属工艺与 ${fromLevel} 级绑定工艺（${processCode}）不一致`);
      }
      task = { id: picked.id, task_code: picked.task_code, task_name: picked.task_name, created_at: picked.created_at };
    } else {
      task = db.prepare(`
        SELECT id, task_code, task_name, created_at
          FROM analysis_tasks
         WHERE process_code = ?
           AND (
             EXISTS (SELECT 1 FROM task_process_metric_values WHERE task_id = analysis_tasks.id AND actual_value IS NOT NULL)
             OR EXISTS (SELECT 1 FROM task_raw_material_metric_values WHERE task_id = analysis_tasks.id AND value_number IS NOT NULL)
             OR EXISTS (SELECT 1 FROM task_product_result_values WHERE task_id = analysis_tasks.id AND actual_value_number IS NOT NULL)
           )
      ORDER BY created_at DESC, id DESC LIMIT 1
      `).get(processCode) as { id: number; task_code: string; task_name: string; created_at: string } | undefined;
    }
    if (!task) throw new Error(`工艺 ${processCode} 无任务数据`);
    const fields = db.prepare(`
      WITH task_values AS (
        SELECT field_code, actual_value AS value, 'process' AS source
          FROM task_process_metric_values WHERE task_id = ? AND actual_value IS NOT NULL
        UNION ALL
        SELECT field_code, value_number AS value, 'raw_material' AS source
          FROM task_raw_material_metric_values WHERE task_id = ? AND value_number IS NOT NULL
        UNION ALL
        SELECT field_code, actual_value_number AS value, 'product' AS source
          FROM task_product_result_values WHERE task_id = ? AND actual_value_number IS NOT NULL
      )
      SELECT v.field_code, COALESCE(fd.field_name, v.field_code) AS field_name,
             v.value, fd.unit, il.min_value, il.max_value, v.source
        FROM task_values v
   LEFT JOIN field_dictionary fd ON fd.field_code = v.field_code
   LEFT JOIN industrial_limits il ON il.param_code = v.field_code AND il.enabled = 1
    ORDER BY CASE v.source WHEN 'process' THEN 1 WHEN 'raw_material' THEN 2 ELSE 3 END,
             v.field_code
    `).all(task.id, task.id, task.id) as ScaleupCurrentField[];
    return { project_id: projectId, from_level: fromLevel, process_code: processCode, task, fields };
  }

  /**
   * V5.3 T1：列出 from 级绑定工艺最近 20 个任务（供 UI 选择推演基准批次）。
   * 未绑定工艺时抛错。只读。
   */
  listBasisTasks(projectIdRaw: number, fromLevelRaw: string): Array<{ id: number; task_code: string; task_name: string; created_at: string }> {
    const projectId = parseInt(String(projectIdRaw), 10);
    if (!isFinite(projectId)) throw new Error('projectId 不合法');
    const fromLevel = normalizeLevel(fromLevelRaw);
    const db = getDatabase();
    const level = db.prepare(
      'SELECT process_code FROM scaleup_levels WHERE project_id = ? AND level = ?'
    ).get(projectId, fromLevel) as { process_code: string | null } | undefined;
    const processCode = level?.process_code?.trim() || '';
    if (!processCode) throw new Error(`${fromLevel} 级未绑定工艺`);
    return this.listQualifiedBasisTasks(processCode, 20);
  }

  /** P3：基准任务的最低可分析口径。任务已完成模型分析，且至少有一层有效数值；不把草稿或空壳任务交给 ML。 */
  private basisTaskQualification(taskId: number, taskStatus: string | null): { ok: boolean; reason: string } {
    const analyzable = new Set(['result_generated', 'awaiting_expert_decision', 'decision_finalized', 'awaiting_feedback', 'feedback_completed', 'reviewing', 'review_completed', 'archived']);
    if (!taskStatus || !analyzable.has(taskStatus)) return { ok: false, reason: `状态为 ${taskStatus || '空'}，尚未达到可分析状态` };
    const db = getDatabase();
    const numeric = db.prepare(`
      SELECT (
        (SELECT COUNT(*) FROM task_process_metric_values WHERE task_id=? AND actual_value IS NOT NULL) +
        (SELECT COUNT(*) FROM task_raw_material_metric_values WHERE task_id=? AND value_number IS NOT NULL) +
        (SELECT COUNT(*) FROM task_product_result_values WHERE task_id=? AND actual_value_number IS NOT NULL)
      ) AS count
    `).get(taskId, taskId, taskId) as { count: number };
    return numeric.count > 0
      ? { ok: true, reason: '' }
      : { ok: false, reason: '缺少关键层有效数值数据' };
  }

  /** 按真正的分析完成时间排序；没有该时间的兼容旧数据退回 updated/created 时间。 */
  private listQualifiedBasisTasks(processCode: string, limit: number): Array<{ id: number; task_code: string; task_name: string; created_at: string }> {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT id, task_code, task_name, created_at, task_status
        FROM analysis_tasks
       WHERE process_code = ?
         AND task_status IN ('result_generated','awaiting_expert_decision','decision_finalized','awaiting_feedback','feedback_completed','reviewing','review_completed','archived')
    ORDER BY COALESCE(analysis_completed_at, updated_at, created_at) DESC, id DESC
    `).all(processCode) as Array<{ id: number; task_code: string; task_name: string; created_at: string; task_status: string | null }>;
    return rows.filter((row) => this.basisTaskQualification(row.id, row.task_status).ok)
      .slice(0, Math.max(1, limit))
      .map(({ id, task_code, task_name, created_at }) => ({ id, task_code, task_name, created_at }));
  }

  /** P3：把报告依赖的可变上下文与 run 一同冻结；敏感原始任务值仍留在既有本地任务/manifest 链路，不能扩散进报告快照。 */
  /** Q1 内容哈希的唯一域名。域写错以前查不出来，故域名与结构一起被门锁住。 */
  private static readonly CROSS_SCOPE_HASH_DOMAIN = 'scaleup-cross-process-scope';

  /**
   * V6.4 Q1-A/B/C′：构造一次推演的跨装置口径披露。
   *
   * 三条纪律写在这里，别处不得绕过：
   *   1. **如实披露优先于好看**：`to` 级工艺没参与计算就明说，不用"已考虑放大效应"之类
   *      模糊话术把它盖住。
   *   2. **只有 CONFIRMED 映射进入口径换算**：`SUGGESTED` 一条都不取（见字段映射服务）。
   *   3. **未建映射的字段标为无映射，不省略**：省略会让报告看起来"每个字段都有 to 级口径"。
   */
  private buildCrossProcessScope(input: {
    fromLevel: string;
    toLevel: string;
    fromProcessCode: string;
    toProcessCode: string | null;
    operatingPoint: Record<string, number>;
    predictions: Record<string, ScaleupPrediction>;
    warn: ScaleupWarn;
  }): ScaleupCrossScope {
    const { fromLevel, toLevel, fromProcessCode, toProcessCode, operatingPoint, predictions, warn } = input;
    const crossProcess = !!toProcessCode && toProcessCode !== fromProcessCode;
    const disclosure: string[] = [];
    const reasons: string[] = [];
    // 可行性判定过程中产生的说明只进 reasons，不灌进 run 的 warnings——
    // 那里是给用户看"这次推演有什么风险"的，塞满判定细节会把真正的警示挤没。
    const localWarnings: string[] = [];

    const mappings: Map<string, ResolvedFieldMapping> = crossProcess && toProcessCode
      ? scaleupFieldMappingService.resolveConfirmedMappings(fromProcessCode, toProcessCode)
      : new Map<string, ResolvedFieldMapping>();
    const counts = crossProcess && toProcessCode
      ? scaleupFieldMappingService.countByStatus(fromProcessCode, toProcessCode)
      : { SUGGESTED: 0, CONFIRMED: 0, REJECTED: 0 };
    let mappingTableAvailable = false;
    try {
      mappingTableAvailable = !!getDatabase()
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_field_mappings'").get();
    } catch { mappingTableAvailable = false; }

    // 逐字段口径：工况点字段 + 预测目标字段，一个不落。
    const entries: ScaleupCrossScope['field_mapping']['entries'] = [];
    const seen = new Set<string>();
    const pushEntry = (fieldCode: string, value: number | null, origin: 'operating_point' | 'prediction_mean') => {
      if (seen.has(fieldCode)) return;
      seen.add(fieldCode);
      if (!crossProcess) {
        entries.push({
          from_field_code: fieldCode, from_value: value, value_origin: origin,
          to_field_code: fieldCode, to_field_name: null, to_unit: null,
          mapping_status: 'IDENTITY', unit_conversion_required: false,
          note: '两级绑定同一工艺，字段天然对齐，无需映射',
        });
        return;
      }
      const mapped = mappings.get(fieldCode);
      if (!mapped) {
        entries.push({
          from_field_code: fieldCode, from_value: value, value_origin: origin,
          to_field_code: null, to_field_name: null, to_unit: null,
          mapping_status: 'UNMAPPED', unit_conversion_required: false,
          note: '无映射：该字段尚未建立经人工确认的 to 级对应字段，其 to 级口径未知',
        });
        return;
      }
      entries.push({
        from_field_code: fieldCode, from_value: value, value_origin: origin,
        to_field_code: mapped.to_field_code, to_field_name: mapped.to_field_name, to_unit: mapped.to_unit,
        mapping_status: 'CONFIRMED', unit_conversion_required: mapped.unit_conversion_required,
        note: mapped.unit_conversion_note,
      });
    };
    for (const [fieldCode, value] of Object.entries(operatingPoint)) pushEntry(fieldCode, value, 'operating_point');
    for (const [fieldCode, prediction] of Object.entries(predictions)) pushEntry(fieldCode, prediction.mean, 'prediction_mean');

    const unmappedCount = entries.filter((e) => e.mapping_status === 'UNMAPPED').length;

    // ── A：如实披露 ────────────────────────────────────────────────────────
    if (crossProcess) {
      disclosure.push(`跨装置推演：${fromLevel} 级绑定工艺 ${fromProcessCode}，${toLevel} 级绑定工艺 ${toProcessCode}，两者不同。`);
      disclosure.push(`本次预测全程在 ${fromLevel} 级工艺（${fromProcessCode}）的字段空间内完成，${toLevel} 级工艺未参与任何数值计算。`);
      disclosure.push(`${toLevel} 级档案的唯一计算作用是提供规模基准，用于按放大倍数放宽置信区间；它不提供模型、不改变预测均值。`);
      if (unmappedCount > 0) {
        disclosure.push(`共 ${unmappedCount} 个字段未做字段映射，其 ${toLevel} 级口径未知，不得按同名或位置对应解读。`);
      }
      if (counts.SUGGESTED > 0) {
        disclosure.push(`另有 ${counts.SUGGESTED} 条系统建议映射尚未经人工确认，建议不参与本次任何计算。`);
      }
      warn('跨装置推演：{toLevel} 级工艺未参与计算，{unmapped} 个字段无 to 级口径映射，结论只在 {fromLevel} 级字段空间内成立', {
        toLevel, fromLevel, unmapped: unmappedCount,
      });
    } else {
      disclosure.push(`${fromLevel} 级与 ${toLevel} 级绑定同一工艺（${fromProcessCode}），字段口径天然对齐，无需跨装置字段映射。`);
      disclosure.push(`预测仍在该工艺的字段空间内完成；${toLevel} 级档案提供规模基准用于放宽置信区间。`);
    }

    // ── C′：to 级可行性边界 ───────────────────────────────────────────────
    const feasibility = this.assessToLevelFeasibility({
      toProcessCode, entries, reasons, localWarnings,
    });
    if (feasibility.verdict === 'INFEASIBLE') {
      warn('可实现性判定：推演结果落在 {toLevel} 级装置的边界之外（{n} 项越界），该工况在目标装置上不可实现', {
        toLevel, n: feasibility.violations.filter((v) => v.severity === 'critical').length,
      });
    }

    const payload = {
      schema_version: 1 as const,
      from_level: fromLevel,
      to_level: toLevel,
      from_process_code: fromProcessCode,
      to_process_code: toProcessCode,
      cross_process: crossProcess,
      computation_scope: 'FROM_LEVEL_FIELD_SPACE' as const,
      to_process_participated_in_computation: false as const,
      disclosure,
      field_mapping: {
        mapping_table_available: mappingTableAvailable,
        confirmed_count: entries.filter((e) => e.mapping_status === 'CONFIRMED').length,
        suggested_pending_count: counts.SUGGESTED,
        unmapped_count: unmappedCount,
        entries,
      },
      feasibility,
    };
    return { ...payload, content_hash: semanticHashRef(ScaleupService.CROSS_SCOPE_HASH_DOMAIN, payload) };
  }

  /**
   * C′：把 `to` 级工艺的**字段范围 / 表达式约束 / 设备能力**当作可行性边界来判定。
   *
   * 这才是 `to` 级工艺在放大推演里的正确角色。C 方案（用 `to` 级自己的模型做预测）已被
   * 剔除，理由是命题自相矛盾——需要放大推演正是因为 `to` 级还没有数据可训模型。
   *
   * 单位不同的字段**不判**：本系统不自动换算，凭原值去比 to 级边界会给出错误结论。
   * 不判就如实登记为未判定，而不是当作"没问题"。
   */
  private assessToLevelFeasibility(input: {
    toProcessCode: string | null;
    entries: ScaleupCrossScope['field_mapping']['entries'];
    reasons: string[];
    localWarnings: string[];
  }): ScaleupCrossScope['feasibility'] {
    const { toProcessCode, entries, reasons, localWarnings } = input;
    const violations: ScaleupCrossScope['feasibility']['violations'] = [];
    if (!toProcessCode) {
      reasons.push('to 级未绑定工艺，无可用可行性边界，未做判定。');
      return { verdict: 'NOT_ASSESSED', assessed_field_count: 0, reasons, violations };
    }
    const db = getDatabase();
    const assessable: Array<{ toField: string; value: number; origin: 'operating_point' | 'prediction_mean' }> = [];
    for (const entry of entries) {
      if (!entry.to_field_code || entry.from_value === null || !Number.isFinite(entry.from_value)) continue;
      if (entry.mapping_status === 'UNMAPPED') continue;
      if (entry.unit_conversion_required) {
        reasons.push(`字段 ${entry.from_field_code} → ${entry.to_field_code} 两级规范单位不同，未做换算故未判定可实现性。`);
        continue;
      }
      assessable.push({ toField: entry.to_field_code, value: entry.from_value, origin: entry.value_origin });
    }
    if (assessable.length === 0) {
      reasons.push('没有可判定的字段（无已确认映射或值不可用），未做判定。');
      return { verdict: 'NOT_ASSESSED', assessed_field_count: 0, reasons, violations };
    }

    // ① 字段范围：字典安全范围（soft/hard）+ 工业极值表（硬物理极限）
    const dictStmt = db.prepare('SELECT safe_range_min, safe_range_max, constraint_type, unit FROM field_dictionary WHERE field_code = ?');
    const limitStmt = db.prepare('SELECT min_value, max_value, unit FROM industrial_limits WHERE param_code = ? AND enabled = 1');
    for (const item of assessable) {
      const dict = dictStmt.get(item.toField) as { safe_range_min: number | null; safe_range_max: number | null; constraint_type: string | null; unit: string | null } | undefined;
      if (dict) {
        const hard = (dict.constraint_type || 'soft') === 'hard';
        if (typeof dict.safe_range_max === 'number' && item.value > dict.safe_range_max) {
          violations.push({
            kind: 'to_field_range', to_field_code: item.toField, value: item.value,
            bound: `≤ ${dict.safe_range_max}${dict.unit ? ` ${dict.unit}` : ''}`,
            severity: hard ? 'critical' : 'warn',
            note: `to 级字段 ${item.toField} 上限 ${dict.safe_range_max}，本次${item.origin === 'prediction_mean' ? '预测均值' : '工况值'} ${item.value} 越界（${hard ? '硬' : '软'}约束）`,
          });
        }
        if (typeof dict.safe_range_min === 'number' && item.value < dict.safe_range_min) {
          violations.push({
            kind: 'to_field_range', to_field_code: item.toField, value: item.value,
            bound: `≥ ${dict.safe_range_min}${dict.unit ? ` ${dict.unit}` : ''}`,
            severity: hard ? 'critical' : 'warn',
            note: `to 级字段 ${item.toField} 下限 ${dict.safe_range_min}，本次${item.origin === 'prediction_mean' ? '预测均值' : '工况值'} ${item.value} 越界（${hard ? '硬' : '软'}约束）`,
          });
        }
      }
      const limit = limitStmt.get(item.toField) as { min_value: number | null; max_value: number | null; unit: string | null } | undefined;
      if (limit) {
        if (typeof limit.max_value === 'number' && item.value > limit.max_value) {
          violations.push({
            kind: 'to_field_physical_limit', to_field_code: item.toField, value: item.value,
            bound: `≤ ${limit.max_value}${limit.unit ? ` ${limit.unit}` : ''}`, severity: 'critical',
            note: `to 级字段 ${item.toField} 物理极值上限 ${limit.max_value}，本次值 ${item.value} 越界`,
          });
        }
        if (typeof limit.min_value === 'number' && item.value < limit.min_value) {
          violations.push({
            kind: 'to_field_physical_limit', to_field_code: item.toField, value: item.value,
            bound: `≥ ${limit.min_value}${limit.unit ? ` ${limit.unit}` : ''}`, severity: 'critical',
            note: `to 级字段 ${item.toField} 物理极值下限 ${limit.min_value}，本次值 ${item.value} 越界`,
          });
        }
      }
    }

    // ② to 级表达式约束 ③ to 级设备能力：直接复用既有判定器，只是把工艺换成 to 级、值换成
    //    映射后的 to 级字段。不另写一套判据——两套判据迟早给出不同结论。
    const toOperating: Record<string, number> = {};
    const toPredictions: Record<string, { mean: number }> = {};
    for (const item of assessable) {
      if (item.origin === 'operating_point') toOperating[item.toField] = item.value;
      else toPredictions[item.toField] = { mean: item.value };
    }
    for (const flag of this.assessExpressionRisk(toProcessCode, toOperating, toPredictions, localWarnings)) {
      violations.push({
        kind: 'to_expression_rule', to_field_code: flag.field_code, value: flag.operating_value,
        bound: String(flag.ref), severity: flag.severity === 'critical' ? 'critical' : 'warn', note: flag.note,
      });
    }
    for (const flag of this.assessEquipmentRisk(toProcessCode, toOperating, toPredictions, localWarnings)) {
      violations.push({
        kind: `to_${flag.kind}`, to_field_code: flag.field_code, value: flag.operating_value,
        bound: String(flag.design_value), severity: flag.severity === 'critical' ? 'critical' : 'warn', note: flag.note,
      });
    }
    if (localWarnings.length) reasons.push(...localWarnings.map((w) => `边界判定提示：${w}`));

    const critical = violations.filter((v) => v.severity === 'critical').length;
    if (critical > 0) {
      reasons.push(`共 ${critical} 项落在 to 级装置的硬边界之外，判定为在目标装置上不可实现。`);
      return { verdict: 'INFEASIBLE', assessed_field_count: assessable.length, reasons, violations };
    }
    reasons.push(`已按 to 级字段范围、表达式约束与设备能力判定 ${assessable.length} 个字段，未发现越界。`);
    return { verdict: 'FEASIBLE', assessed_field_count: assessable.length, reasons, violations };
  }

  /** 读取某次推演的跨装置口径披露；无该列或未写入时返回 null（不伪造）。 */
  getCrossScope(runIdRaw: unknown): ScaleupCrossScope | null {
    const runId = parseInt(String(runIdRaw), 10);
    if (!Number.isFinite(runId)) throw new Error('runId 不合法');
    const db = getDatabase();
    let row: { cross_scope_json: string | null } | undefined;
    try {
      row = db.prepare('SELECT cross_scope_json FROM scaleup_runs WHERE id = ?').get(runId) as typeof row;
    } catch { return null; }
    if (!row || !row.cross_scope_json) return null;
    try { return JSON.parse(row.cross_scope_json) as ScaleupCrossScope; } catch { return null; }
  }

  /**
   * 校验跨装置口径披露的内容哈希。
   *
   * 判据是**独立复算**：把正文里的 `content_hash` 摘掉后按同一域重新算，与列上存的摘要比对。
   * 篡改披露正文（哪怕只改一个字）都会使 `matches` 为 false——这正是完成门 ① 要的反例。
   */
  verifyCrossScopeHash(runIdRaw: unknown): {
    run_id: number;
    available: boolean;
    matches: boolean;
    stored_hash: string | null;
    recomputed_hash: string | null;
    embedded_hash: string | null;
    reason: string;
  } {
    const runId = parseInt(String(runIdRaw), 10);
    if (!Number.isFinite(runId)) throw new Error('runId 不合法');
    const db = getDatabase();
    let row: { cross_scope_json: string | null; cross_scope_hash: string | null } | undefined;
    try {
      row = db.prepare('SELECT cross_scope_json, cross_scope_hash FROM scaleup_runs WHERE id = ?').get(runId) as typeof row;
    } catch {
      return { run_id: runId, available: false, matches: false, stored_hash: null, recomputed_hash: null, embedded_hash: null, reason: 'CROSS_SCOPE_COLUMNS_MISSING' };
    }
    if (!row) throw new Error(`放大推演记录 ${runId} 不存在`);
    if (!row.cross_scope_json || !row.cross_scope_hash) {
      return { run_id: runId, available: false, matches: false, stored_hash: row.cross_scope_hash ?? null, recomputed_hash: null, embedded_hash: null, reason: 'CROSS_SCOPE_NOT_RECORDED' };
    }
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(row.cross_scope_json) as Record<string, unknown>; }
    catch {
      return { run_id: runId, available: true, matches: false, stored_hash: row.cross_scope_hash, recomputed_hash: null, embedded_hash: null, reason: 'CROSS_SCOPE_JSON_UNPARSABLE' };
    }
    const embedded = typeof parsed.content_hash === 'string' ? parsed.content_hash : null;
    const { content_hash: _omit, ...rest } = parsed as { content_hash?: unknown } & Record<string, unknown>;
    void _omit;
    const recomputed = semanticHashRef(ScaleupService.CROSS_SCOPE_HASH_DOMAIN, rest);
    const matches = recomputed === row.cross_scope_hash && recomputed === embedded;
    return {
      run_id: runId, available: true, matches,
      stored_hash: row.cross_scope_hash, recomputed_hash: recomputed, embedded_hash: embedded,
      reason: matches ? 'CROSS_SCOPE_HASH_VERIFIED' : 'CROSS_SCOPE_HASH_MISMATCH',
    };
  }

  private buildRunSnapshot(
    projectId: number,
    fromLevel: string,
    toLevel: string,
    processCode: string,
    mechanismResults: Array<Record<string, unknown>>,
  ): Record<string, unknown> {
    const db = getDatabase();
    const project = db.prepare('SELECT id, name, description, status FROM scaleup_projects WHERE id=?').get(projectId) as Record<string, unknown> | undefined;
    const levels = db.prepare('SELECT level, process_code, scale_basis_json, dataset_note FROM scaleup_levels WHERE project_id=? ORDER BY level').all(projectId);
    const nodes = db.prepare('SELECT node_id, display_name, node_type, equipment_class, physical_constraints_json FROM cp_graph_nodes WHERE process_code=? AND is_active=1 ORDER BY node_id').all(processCode) as Array<{ node_id: string } & Record<string, unknown>>;
    const nodeIds = new Set(nodes.map((node) => node.node_id));
    const edges = (db.prepare('SELECT edge_id, from_node, to_node, edge_type, medium, design_pressure, design_temperature, design_params_json, is_feedback_loop FROM cp_graph_edges WHERE is_active=1 ORDER BY edge_id').all() as Array<Record<string, unknown>>)
      .filter((edge) => nodeIds.has(String(edge.from_node)) || nodeIds.has(String(edge.to_node)));
    const limits = db.prepare(`SELECT param_code, min_value, max_value, unit, enabled FROM industrial_limits WHERE enabled=1 ORDER BY param_code`).all();
    let pi: PiSimilarityReport | null = null;
    let topology: TopologyDiffResult | null = null;
    try { pi = this.assessPiSimilarity(projectId, fromLevel, toLevel); } catch { /* 快照应保留“不可用”，而非阻断已有推演。 */ }
    try { topology = this.diffTopology(projectId, fromLevel, toLevel); } catch { /* 同上 */ }
    return {
      schema_version: 1,
      captured_at: new Date().toISOString(),
      project: project || { id: projectId },
      levels,
      graph: { process_code: processCode, nodes, edges },
      rules: { expression_rules: expressionRuleService.list(processCode), industrial_limits: limits },
      mechanism: mechanismResults,
      comparison: { pi_similarity: pi, topology_difference: topology },
    };
  }

  /**
   * V5.3 T2：回录某次推演的实测值（推演→实测→对比→校准闭环第二步）。
   * actuals = {field_code: {value, measured_at?, source_task_id?}}：
   *   - value 必须有限数；measured_at 可空字符串→null；source_task_id 可空→null；
   *   - 字段码必须 ⊆ 该 run predict_json 的目标键集，含未知键 → 整体拒绝（阻断，不静默剔除）并列出有效目标；
   *   - 至少 1 个有效字段。
   * 写 actual_json（规范化后的 JSON）+ verified_at = datetime('now')。
   * 重复回录 = 整体覆盖（简单语义：每次以本次提交为准，不做逐字段合并）。
   * 返回落库后的规范化对象。
   */
  recordActuals(params: { run_id?: unknown; actuals?: unknown }): ScaleupRecordActualsResult {
    const db = getDatabase();
    const runId = parseInt(String(params.run_id), 10);
    if (!isFinite(runId)) throw new Error('run_id 不合法');
    const run = db.prepare('SELECT id, predict_json FROM scaleup_runs WHERE id = ?')
      .get(runId) as { id: number; predict_json: string | null } | undefined;
    if (!run) throw new Error(`放大推演记录 ${runId} 不存在`);

    const targets = this.parsePredictions(run.predict_json);
    const targetKeys = Object.keys(targets);
    if (targetKeys.length === 0) throw new Error('该推演记录无预测目标，无法回录实测值');

    const raw = params.actuals;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('actuals 必须是 {字段码: {value, measured_at?, source_task_id?}} 对象');
    }

    const normalized: Record<string, ScaleupActualEntry> = {};
    const unknownKeys: string[] = [];
    for (const [fc, v] of Object.entries(raw as Record<string, unknown>)) {
      const code = String(fc || '').trim();
      if (!code) continue;
      // 未知目标键 → 收集后整体拒绝（阻断式，不静默剔除）
      if (!Object.prototype.hasOwnProperty.call(targets, code)) { unknownKeys.push(code); continue; }
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        throw new Error(`字段 ${code} 的实测值必须是 {value, measured_at?, source_task_id?} 对象`);
      }
      const o = v as Record<string, unknown>;
      const value = parseFloat(String(o['value']));
      if (!isFinite(value)) throw new Error(`字段 ${code} 的实测值 value 必须是有限数`);
      const rawMeasured = o['measured_at'];
      const measured_at = rawMeasured === undefined || rawMeasured === null || String(rawMeasured).trim() === ''
        ? null : String(rawMeasured).trim();
      const rawSrc = o['source_task_id'];
      let source_task_id: number | null = null;
      if (!(rawSrc === undefined || rawSrc === null || String(rawSrc).trim() === '')) {
        const n = parseInt(String(rawSrc), 10);
        source_task_id = isFinite(n) ? n : null;
      }
      // V6.0 Q4：实验中心退役后仅支持 manual_entry（手工录入，需原因）；
      // task 产品结果候选（getActualCandidates）带出的值同样按 manual_entry 落库，source_task_id 保留溯源。
      const source_type = String(o['source_type'] || 'manual_entry').trim();
      const source_reason = o['source_reason'] == null ? null : String(o['source_reason']).trim() || null;
      if (source_type !== 'manual_entry') throw new Error(`字段 ${code} 回录来源仅支持手工录入（manual_entry）`);
      if (!source_reason) throw new Error(`字段 ${code} 手工录入必须填写原因`);
      normalized[code] = { value: Math.round(value * 10000) / 10000, measured_at, source_task_id, source_type: 'manual_entry', source_reason };
    }

    if (unknownKeys.length > 0) {
      throw new Error(`实测字段 ${unknownKeys.join('、')} 不在本次推演目标内，已阻断。有效目标：${targetKeys.join('、')}`);
    }
    if (Object.keys(normalized).length === 0) throw new Error('至少需回录 1 个有效目标字段的实测值');

    assertScaleupResultJson('actual_json', normalized);
    const info = db.prepare(
      "UPDATE scaleup_runs SET actual_json = ?, verified_at = datetime('now') WHERE id = ?"
    ).run(JSON.stringify(normalized), runId);
    if (info.changes === 0) throw new Error(`放大推演记录 ${runId} 落库失败`);
    const verifiedAt = (db.prepare('SELECT verified_at FROM scaleup_runs WHERE id = ?')
      .get(runId) as { verified_at: string | null }).verified_at || '';
    return { run_id: runId, verified_at: verifiedAt, actuals: normalized };
  }

  /**
   * V5.3 T2：从 to 级绑定工艺的任务产品结果值中，取本次推演目标字段的候选实测值
   * （供 UI 一键带入实测回录，人工确认后再走 recordActuals）。
   * 定位 run → to 级绑定工艺 →（指定 taskId 时校验该任务属于该工艺，否则取该工艺最近任务）
   * → 读 task_product_result_values.actual_value_number，只保留 predict_json 目标键集内字段。
   * to 级未绑定工艺 / 无任务 → 抛中文错误。只读。
   */
  getActualCandidates(runIdRaw: number, taskIdRaw?: number): ScaleupActualCandidates {
    const db = getDatabase();
    const runId = parseInt(String(runIdRaw), 10);
    if (!isFinite(runId)) throw new Error('run_id 不合法');
    const run = db.prepare('SELECT id, project_id, to_level, predict_json FROM scaleup_runs WHERE id = ?')
      .get(runId) as { id: number; project_id: number; to_level: string; predict_json: string | null } | undefined;
    if (!run) throw new Error(`放大推演记录 ${runId} 不存在`);

    const targets = this.parsePredictions(run.predict_json);
    if (Object.keys(targets).length === 0) throw new Error('该推演记录无预测目标，无候选实测字段');

    const level = db.prepare(
      'SELECT process_code FROM scaleup_levels WHERE project_id = ? AND level = ?'
    ).get(run.project_id, run.to_level) as { process_code: string | null } | undefined;
    const processCode = level?.process_code?.trim() || '';
    if (!processCode) throw new Error(`${run.to_level} 级未绑定工艺，无法获取候选实测值`);

    let task: { id: number; task_code: string; task_name: string } | undefined;
    if (taskIdRaw !== undefined && taskIdRaw !== null && isFinite(Number(taskIdRaw))) {
      const picked = db.prepare(
        'SELECT id, task_code, task_name, process_code FROM analysis_tasks WHERE id = ?'
      ).get(Number(taskIdRaw)) as { id: number; task_code: string; task_name: string; process_code: string | null } | undefined;
      if (!picked) throw new Error(`任务 #${taskIdRaw} 不存在`);
      if ((picked.process_code || '').trim() !== processCode) {
        throw new Error(`任务 #${taskIdRaw} 所属工艺与 ${run.to_level} 级绑定工艺（${processCode}）不一致`);
      }
      task = { id: picked.id, task_code: picked.task_code, task_name: picked.task_name };
    } else {
      task = db.prepare(`
        SELECT id, task_code, task_name FROM analysis_tasks
         WHERE process_code = ?
      ORDER BY created_at DESC, id DESC LIMIT 1
      `).get(processCode) as { id: number; task_code: string; task_name: string } | undefined;
    }
    if (!task) throw new Error(`工艺 ${processCode} 无任务数据，无法获取候选实测值`);

    const rows = db.prepare(
      'SELECT field_code, actual_value_number FROM task_product_result_values WHERE task_id = ? AND actual_value_number IS NOT NULL'
    ).all(task.id) as Array<{ field_code: string; actual_value_number: number }>;
    const candidates: Record<string, number> = {};
    for (const row of rows) {
      const fc = String(row.field_code || '').trim();
      // 只保留 predict_json 目标键集内的字段
      if (fc && Object.prototype.hasOwnProperty.call(targets, fc) && typeof row.actual_value_number === 'number' && isFinite(row.actual_value_number)) {
        candidates[fc] = row.actual_value_number;
      }
    }
    return { run_id: runId, process_code: processCode, task, candidates };
  }

  /** V5.1 S1：三级档案、最近推演及已落库风险/经济摘要的纯只读聚合。 */
  getProjectSummary(projectIdRaw: number): ScaleupProjectSummary | null {
    const projectId = parseInt(String(projectIdRaw), 10);
    if (!isFinite(projectId)) throw new Error('projectId 不合法');
    const project = this.getProject(projectId);
    if (!project) return null;
    const db = getDatabase();
    const latestRun = db.prepare(
      'SELECT * FROM scaleup_runs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1'
    ).get(projectId) as (ScaleupRunRow & { risk_json?: string | null; created_at?: string }) | undefined;
    const parseObject = (raw: string | null | undefined): Record<string, unknown> | null => {
      if (!raw) return null;
      try {
        const value = JSON.parse(raw) as unknown;
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
      } catch { return null; }
    };
    const risk = parseObject(latestRun?.risk_json);
    const econ = isEconomicsEnabled() ? parseObject(latestRun?.econ_json) : null;
    let pi: PiSimilarityReport | null = null;
    const bound = SCALEUP_LEVELS.filter(level => project.levels[level]?.process_code);
    if (bound.length >= 2) {
      try { pi = this.assessPiSimilarity(projectId, bound[0], bound[bound.length - 1]); } catch { /* 降级 null */ }
    }
    const sensitivity = Array.isArray(risk?.['sensitivity'])
      ? (risk!['sensitivity'] as Array<Record<string, unknown>>).slice(0, 3)
      : [];
    let vCaution = settingNum('scaleup_verdict_caution_fp', 0.1);
    let vHold = settingNum('scaleup_verdict_hold_fp', 0.3);
    if (!(vCaution < vHold)) { vCaution = 0.1; vHold = 0.3; }
    const hitRate = this.computeHitRate(projectId);
    const levelCompletion = {} as Record<ScaleupLevelName, ScaleupProjectSummaryLevel>;
    for (const level of SCALEUP_LEVELS) {
      const row = project.levels[level];
      const bound = !!row?.process_code;
      const hasScaleBasis = !!row?.scale_basis_json;
      levelCompletion[level] = {
        level,
        bound,
        process_code: row?.process_code || null,
        has_scale_basis: hasScaleBasis,
        completion_pct: bound ? (hasScaleBasis ? 100 : 50) : 0,
      };
    }
    return {
      project,
      level_completion: levelCompletion,
      latest_run: latestRun ? {
        id: latestRun.id,
        from_level: latestRun.from_level,
        to_level: latestRun.to_level,
        scale_ratio: latestRun.scale_ratio,
        ood: latestRun.ood === 1,
        created_at: latestRun.created_at || null,
        predictions: parseObject(latestRun.predict_json),
        risk,
        econ,
      } : null,
      pi_similarity: pi,
      sensitivity_top3: sensitivity,
      verdict_thresholds: { caution: vCaution, hold: vHold },
      hit_rate: hitRate,
      available: true,
    };
  }

  /**
   * V5.3 T2：CI 命中率聚合。遍历本项目所有含 actual_json 的 run，逐 (run,field) 对：
   *   实测值与该字段 predict 的 ci_low/ci_high 均有限 → 计 1 样本；ci_low ≤ actual ≤ ci_high → 命中。
   * samples<3 时 rate=null（UI 显示"数据不足"）；
   * ci_k_hint 仅在 rate 非 null 时给建议——rate<0.8（区间偏窄，名义覆盖≥80% 却命中不足）→ 建议调大 scaleup_ci_k；
   *   rate>0.95（区间偏保守）→ 可考虑调小；其余 null。只提示不自动改设置。
   */
  private parseActuals(raw: string | null | undefined): Record<string, unknown> | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch { return null; }
  }

  /** 与 T2 项目命中率严格同口径的单 run 计算，供 D1 时间序列复用。 */
  private computeRunHitRate(predictJson: string | null, actualJson: string | null): { samples: number; hits: number; rate: number | null } {
    const preds = this.parsePredictions(predictJson);
    const actuals = this.parseActuals(actualJson) || {};
    let samples = 0, hits = 0;
    for (const [fc, entry] of Object.entries(actuals)) {
      const pred = preds[fc];
      if (!pred || !entry || typeof entry !== 'object') continue;
      const actual = parseFloat(String((entry as Record<string, unknown>)['value']));
      if (!isFinite(actual) || !isFinite(pred.ci_low) || !isFinite(pred.ci_high)) continue;
      samples++;
      if (actual >= pred.ci_low && actual <= pred.ci_high) hits++;
    }
    return { samples, hits, rate: samples >= 3 ? Math.round((hits / samples) * 10000) / 10000 : null };
  }

  /** 返回一个 run 的各字段 CI 宽度均值；无合法 CI 时返回 null。 */
  private averageCiWidth(predictJson: string | null): number | null {
    const widths = Object.values(this.parsePredictions(predictJson))
      .map(pred => pred.ci_high - pred.ci_low)
      .filter(width => isFinite(width));
    return widths.length ? widths.reduce((sum, width) => sum + width, 0) / widths.length : null;
  }

  private computeHitRate(projectId: number): { samples: number; hits: number; rate: number | null; ci_k_hint: string | null; ci_k_hint_item: ServiceMessageItem | null } {
    const db = getDatabase();
    const runs = db.prepare(
      "SELECT predict_json, actual_json FROM scaleup_runs WHERE project_id = ? AND actual_json IS NOT NULL AND actual_json != ''"
    ).all(projectId) as Array<{ predict_json: string | null; actual_json: string | null }>;
    let samples = 0, hits = 0;
    for (const run of runs) { const one = this.computeRunHitRate(run.predict_json, run.actual_json); samples += one.samples; hits += one.hits; }
    const rate = samples >= 3 ? Math.round((hits / samples) * 10000) / 10000 : null;
    let ci_k_hint: string | null = null;
    let ci_k_hint_item: ServiceMessageItem | null = null;
    if (rate !== null) {
      const ratePct = (rate * 100).toFixed(1);
      if (rate < 0.8) {
        const tpl = 'CI 名义覆盖≥80% 而实测命中率仅 {rate}%，区间偏窄，建议调大 scaleup_ci_k';
        ci_k_hint_item = { tpl, params: { rate: ratePct } };
        ci_k_hint = interpolateMessage(tpl, ci_k_hint_item.params);
      } else if (rate > 0.95) {
        const tpl = '实测命中率 {rate}% 偏高，区间偏保守，可考虑调小 scaleup_ci_k';
        ci_k_hint_item = { tpl, params: { rate: ratePct } };
        ci_k_hint = interpolateMessage(tpl, ci_k_hint_item.params);
      }
    }
    return { samples, hits, rate, ci_k_hint, ci_k_hint_item };
  }

  /**
   * G10：Buckingham π 无量纲相似准则校核。
   * 不做新的 ML 计算，只复用 scaleup_levels.scale_basis_json 与 field_type_dimensions。
   * 对 from/to 两级共有的正数规模基准逐项求相似比，按量纲分组判断是否守恒。
   */
  assessPiSimilarity(projectId: number, fromLevelRaw: string, toLevelRaw: string, toleranceRaw: unknown = 0.1): PiSimilarityReport {
    const fromLevel = normalizeLevel(fromLevelRaw);
    const toLevel = normalizeLevel(toLevelRaw);
    if (fromLevel === toLevel) throw new Error('from/to level 不能相同');
    const tolerance = Math.max(0.001, Math.min(1, parseFloat(String(toleranceRaw)) || 0.1));
    const db = getDatabase();
    const rows = db.prepare(
      'SELECT level, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)'
    ).all(projectId, fromLevel, toLevel) as Array<{ level: string; scale_basis_json: string | null }>;
    const from = rows.find(r => r.level === fromLevel);
    const to = rows.find(r => r.level === toLevel);
    if (!from || !to) throw new Error('放大项目缺少待比较级别档案');
    const a = this.parseScaleBasisObject(from.scale_basis_json);
    const b = this.parseScaleBasisObject(to.scale_basis_json);
    const entries: PiSimilarityEntry[] = [];
    const warnings: string[] = [];
    const warningItems: ServiceMessageItem[] = [];
    const warn = createWarnCollector(warnings, warningItems);
    for (const key of Object.keys(a).sort()) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) continue;
      const av = a[key];
      const bv = b[key];
      if (!isFinite(av) || !isFinite(bv) || av <= 0 || bv <= 0) continue;
      const dim = this.dimensionKeyForBasis(key);
      if (!dim) {
        warn('字段 {field} 未登记量纲，未参与 π 相似校核', { field: key });
        continue;
      }
      const ratio = this.roundRatio(bv / av);
      // 工程上只有无量纲准数才谈"守恒"；有量纲规模基准（如容积/处理量）放大时比值必然远离 1，
      // 不应参与守恒判定，仅作展示用途。
      const judged = dim === 'dimensionless';
      const conserved = judged ? (Math.abs(Math.log(ratio)) <= Math.log(1 + tolerance)) : false;
      entries.push({ basis_key: key, dimension_key: dim, from_value: av, to_value: bv, ratio, conserved, judged });
    }
    if (entries.some(e => !e.judged)) {
      warn('有量纲规模基准仅展示放大比率，不参与 π 守恒判定');
    }
    const judgedEntries = entries.filter(e => e.judged);
    const conservedCount = judgedEntries.filter(e => e.conserved).length;
    const violatedCount = judgedEntries.length - conservedCount;
    return {
      project_id: projectId,
      from_level: fromLevel,
      to_level: toLevel,
      tolerance,
      entries,
      conserved_count: conservedCount,
      violated_count: violatedCount,
      conclusion: judgedEntries.length === 0 ? 'insufficient' : (violatedCount === 0 ? 'pass' : 'warn'),
      warnings,
      warning_items: warningItems,
    };
  }

  /**
   * B4：放大经济性评估。
   * 用 B2 predict_json 的 mean 作为字段覆盖，复用 economic-calc 绝对模型重算放大级毛利；
   * 与同工艺黄金批次当前毛利对照，投资与 ROI 只在本地 econ_json 留痕。
   *
   * V5.3 T1 范围界定（刻意不改）：本方法的 to 级基准任务仍取"目标工艺最近任务"
   * （见下方 ORDER BY id DESC LIMIT 1），返回体已含 basis_task_id 供事后追溯；
   * T1 的基准可选仅覆盖 runScaleup 的 from 级特征载体，经济核算的 to 级基准语义保持现状。
   */
  assessEcon(params: {
    run_id?: number;
    book_id?: unknown;
    investment_cny?: unknown;
    annual_factor?: unknown;
  }): ScaleupEconAssessment {
    if (!isEconomicsEnabled()) throw new Error('经济模块已下线：assessEcon 不可用');
    const db = getDatabase();
    const runId = parseInt(String(params.run_id), 10);
    if (!isFinite(runId)) throw new Error('run_id 不合法');
    const run = db.prepare('SELECT * FROM scaleup_runs WHERE id = ?').get(runId) as ScaleupRunRow | undefined;
    if (!run) throw new Error(`放大推演记录 ${runId} 不存在`);

    const levels = db.prepare(
      'SELECT level, process_code, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)'
    ).all(run.project_id, run.from_level, run.to_level) as LevelRow[];
    const from = levels.find((l) => l.level === run.from_level);
    const to = levels.find((l) => l.level === run.to_level);
    const preferredProcess = (to && to.process_code) ? to.process_code : ((from && from.process_code) ? from.process_code : null);
    if (!preferredProcess) throw new Error('放大记录缺少可用于经济核算的目标工艺');

    const basisTask = db.prepare(
      'SELECT id FROM analysis_tasks WHERE process_code = ? ORDER BY id DESC LIMIT 1'
    ).get(preferredProcess) as { id: number } | undefined;
    if (!basisTask) throw new Error(`工艺 ${preferredProcess} 尚无任务数据，无法进行放大经济核算`);

    const overrides = this.extractPredictionMeans(run.predict_json);
    if (Object.keys(overrides).length === 0) throw new Error('推演记录缺少可核算的预测均值');

    const bookId = params.book_id === undefined || params.book_id === null || params.book_id === ''
      ? undefined
      : parseInt(String(params.book_id), 10);
    if (bookId !== undefined && !isFinite(bookId)) throw new Error('book_id 不合法');
    const calc = economicCalcService.calcWithOverrides(basisTask.id, overrides, bookId);
    const warnings = [...calc.warnings];
    const warningItems: ServiceMessageItem[] = [...(calc.warning_items || [])];
    const warn = createWarnCollector(warnings, warningItems);

    // GX-4：放大级经济输入不完整（缺价/单位无法换算/缺必填数量）时，本次为草稿估算——
    //   对照差额/年化增量/ROI/回收期一律不产出，避免草稿毛利推出绿色「经济性良好」+ROI 误导。
    const formalEligible = calc.status === 'complete';
    if (!formalEligible) {
      warn('放大级经济输入不完整：本次仅为草稿估算，不能作为正式毛利、对照差额、ROI 或回收期依据');
    }

    // 现产对照只取「正式核算完整」的黄金批次（与 C4 goldenEconRows 的正式性纪律一致）。
    const current = formalEligible ? this.findCurrentMargin(preferredProcess, bookId) : null;
    if (formalEligible && !current) warn('工艺 {process} 暂无「经济核算完整」的启用黄金批次，无法计算现产对照差额', { process: preferredProcess });
    const vsCurrentMargin = (formalEligible && current) ? this.roundMoney(calc.gross_margin - current.gross_margin) : null;

    const investment = params.investment_cny === undefined || params.investment_cny === null || params.investment_cny === ''
      ? null
      : parseFloat(String(params.investment_cny));
    if (investment !== null && (!isFinite(investment) || investment < 0)) throw new Error('investment_cny 必须是非负数字');
    const annualFactorRaw = params.annual_factor === undefined || params.annual_factor === null || params.annual_factor === ''
      ? 1
      : parseFloat(String(params.annual_factor));
    if (!isFinite(annualFactorRaw) || annualFactorRaw <= 0) throw new Error('annual_factor 必须是正数');
    const annualFactor = this.roundQty(annualFactorRaw);
    const annualizedDelta = vsCurrentMargin === null ? null : this.roundMoney(vsCurrentMargin * annualFactor);
    const roi = investment && investment > 0 && annualizedDelta !== null
      ? this.roundRatio(annualizedDelta / investment)
      : null;
    const paybackHintItem: ServiceMessageItem = formalEligible
      ? this.paybackHintItem(annualizedDelta, investment, annualFactor)
      : { tpl: '经济输入不完整，回收期不可计算（请先补齐价格/单位换算/必填数量）', params: {} };
    const paybackHint = interpolateMessage(paybackHintItem.tpl, paybackHintItem.params);

    const assessment: ScaleupEconAssessment = {
      run_id: run.id,
      project_id: run.project_id,
      book_id: calc.book_id,
      basis_task_id: basisTask.id,
      basis_process_code: preferredProcess,
      override_fields: overrides,
      calc,
      current_margin: current ? current.gross_margin : null,
      current_task_id: current ? current.task_id : null,
      vsCurrentMargin,
      investment_cny: investment,
      annual_factor: annualFactor,
      annualized_margin_delta: annualizedDelta,
      roi,
      paybackHint,
      payback_hint_item: paybackHintItem,
      formal_status: calc.status,
      warnings,
      warning_items: warningItems,
    };
    assertScaleupResultJson('econ_json', assessment);
    db.prepare('UPDATE scaleup_runs SET econ_json = ? WHERE id = ?').run(JSON.stringify(assessment), run.id);
    return assessment;
  }

  /**
   * B3：放大风险量化评估。四段：
   *   ① 未校准风险筛查指数（CI 宽度 + OOD + 关键目标越界尾部指标合成）
   *   ② 参数敏感度（±5% 扰动，需 ML 在线且显式勾选 ≤20 个工况点字段限流）
   *   ③ 设备越限（读边 design_pressure/temperature + 节点约束 + 边介质物质安全，读边不读节点作管线越限）
   *   ④ 单次试验成本仅作事实记录，不从未校准指数推导货币损失。
   * 红线二：越限为筛查提示、非确定判定；不确定性来源全程显式。结果写回 scaleup_runs.risk_json。
   * @param params.sensitivity_fields 需做敏感度的工况点字段子集（≤20），不传则跳过（避免打爆本地 ML）
   */
  async assessRisk(params: {
    run_id?: number;
    trial_cost_cny?: unknown;
    sensitivity_fields?: unknown;
  }): Promise<ScaleupRiskReport> {
    const db = getDatabase();
    const runId = parseInt(String(params.run_id), 10);
    if (!isFinite(runId)) throw new Error('run_id 不合法');
    const run = db.prepare('SELECT * FROM scaleup_runs WHERE id = ?').get(runId) as ScaleupRunRow | undefined;
    if (!run) throw new Error(`放大推演记录 ${runId} 不存在`);

    const warnings: string[] = [];
    const warningItems: ServiceMessageItem[] = [];
    const warn = createWarnCollector(warnings, warningItems);
    const riskBasis: string[] = [];

    const predictions = this.parsePredictions(run.predict_json);
    if (Object.keys(predictions).length === 0) throw new Error('推演记录缺少可评估的预测目标');

    // ── 段① 风险筛查指数：越界尾部指标 ⊕ CI 宽度分量 ⊕ OOD 分量 ─────────────
    const mlOod = run.ood === 1;
    const boundaryRisks: TargetBoundaryRisk[] = [];
    let maxTail = 0;
    let relWidthSum = 0, relWidthN = 0, anyLimit = false;
    for (const [fc, p] of Object.entries(predictions)) {
      const width = Math.abs(p.ci_high - p.ci_low);
      if (isFinite(p.mean) && Math.abs(p.mean) > 1e-9) { relWidthSum += width / Math.abs(p.mean); relWidthN++; }
      const lim = db.prepare(
        'SELECT min_value, max_value FROM industrial_limits WHERE param_code = ? AND (enabled IS NULL OR enabled = 1)'
      ).get(fc) as { min_value: number | null; max_value: number | null } | undefined;
      const limMin = lim?.min_value ?? null;
      const limMax = lim?.max_value ?? null;
      let tail = 0, exceeded = false;
      if (limMin !== null || limMax !== null) {
        anyLimit = true;
        const sigma = width > 0 ? width / (2 * 1.2816) : 0;
        exceeded = (limMin !== null && p.mean < limMin) || (limMax !== null && p.mean > limMax);
        tail = sigma > 0
          ? (limMin === null ? 0 : this.normCdf((limMin - p.mean) / sigma))
            + (limMax === null ? 0 : this.normCdf((p.mean - limMax) / sigma))
          : (exceeded ? 1 : 0);
        tail = Math.min(1, Math.max(0, tail));
        maxTail = Math.max(maxTail, tail);
      }
      boundaryRisks.push({
        field_code: fc, mean: p.mean, ci_low: p.ci_low, ci_high: p.ci_high,
        limit_min: limMin, limit_max: limMax, tail_prob: Math.round(tail * 10000) / 10000, exceeded,
      });
    }
    if (!anyLimit) warn('目标字段均未配置 industrial_limits 物理极值，越界尾部指标按 0 计（风险筛查指数仅由 CI 宽度/OOD 估计）');

    const avgRelWidth = relWidthN > 0 ? relWidthSum / relWidthN : 0;
    const ciComponent = Math.min(1, avgRelWidth);
    const ciWeight = Math.min(1, settingNum('scaleup_ci_weight', 0.5));
    const oodComponent = mlOod ? Math.min(1, settingNum('scaleup_ood_weight', 0.3)) : 0;
    // 启发式合成：任一因素抬升筛查指数；CI 宽度表示不确定性，不代表事件概率。
    const riskScreeningIndex = Math.round(Math.min(1, Math.max(0,
      1 - (1 - maxTail) * (1 - ciWeight * ciComponent) * (1 - oodComponent)
    )) * 10000) / 10000;
    if (maxTail > 0) riskBasis.push(`关键目标越界尾部指标 ${(maxTail * 100).toFixed(1)}%`);
    if (ciComponent > 0) riskBasis.push(`平均相对 CI 宽度 ${(avgRelWidth * 100).toFixed(1)}%`);
    if (mlOod) riskBasis.push('推演处于 OOD/外推域，筛查指数抬升');

    // ── 段③ 设备越限（工况点 ∪ 目标均值 对照工艺图谱设计包络）───────────────
    const operatingPoint = this.parseOperatingPoint(run.operating_point_json);
    const targetProcess = this.riskTargetProcess(run);
    const equipmentRisks = [
      ...this.assessEquipmentRisk(targetProcess, operatingPoint, predictions, warn),
      ...this.assessExpressionRisk(targetProcess, operatingPoint, predictions, warn),
    ];

    // ── 段② 参数敏感度（±5% 扰动，需 ML 在线 + 显式勾选子集限流）───────────
    let sensitivity: SensitivityEntry[] = [];
    let sensitivityAvailable = false, estimatedCalls = 0;
    const reqFields = this.normalizeSensitivityFields(params.sensitivity_fields, operatingPoint);
    if (reqFields.length > 0) {
      if (reqFields.length > 20) throw new Error('敏感度字段过多（>20），请勾选 ≤20 个工况点字段以限流');
      estimatedCalls = reqFields.length * 2;
      try {
        sensitivity = await this.runSensitivity(run, operatingPoint, reqFields, warn);
        sensitivityAvailable = true;
      } catch (e) {
        warn('参数敏感度未完成：{message}', { message: (e as Error).message });
      }
    } else {
      warn('未勾选敏感度字段：参数敏感度需在 UI 勾选工况点字段子集后单独触发（避免打爆本地 ML）');
    }

    // ── 段④ 单次试验成本：仅记录事实，不从未校准风险指数推导预期货币损失 ─────
    const trialCost = params.trial_cost_cny === undefined || params.trial_cost_cny === null || params.trial_cost_cny === ''
      ? null : parseFloat(String(params.trial_cost_cny));
    if (trialCost !== null && (!isFinite(trialCost) || trialCost < 0)) throw new Error('trial_cost_cny 必须是非负数字');
    if (trialCost === null) warn('未输入单次放大试验成本；风险筛查不会推导预期货币损失');

    const report: ScaleupRiskReport = {
      run_id: run.id,
      project_id: run.project_id,
      from_level: run.from_level,
      to_level: run.to_level,
      scale_ratio: run.scale_ratio ?? null,
      ml_ood: mlOod,
      risk_screening_index: riskScreeningIndex,
      risk_screening_method: 'heuristic_v1',
      calibrated: false,
      risk_basis: riskBasis,
      target_boundary_risks: boundaryRisks,
      sensitivity,
      sensitivity_available: sensitivityAvailable,
      sensitivity_estimated_calls: estimatedCalls,
      equipment_risks: equipmentRisks,
      trial_cost_cny: trialCost,
      warnings,
      warning_items: warningItems,
      evidence: heuristicEvidence('仅适用于本次放大 run 的预测、工况点、物理极值与图谱设计包络的风险筛查；不构成设备设计校核或放行结论。', Object.keys(predictions).length),
    };
    assertScaleupResultJson('risk_json', report);
    db.prepare('UPDATE scaleup_runs SET risk_json = ? WHERE id = ?').run(JSON.stringify(report), run.id);
    return report;
  }

  /**
   * B5：三级图谱拓扑差异对比（只读，不落库）。
   * 节点按 node_code 集合差（跨工艺 node_id 不同，位号才是稳定标识），changed 比
   *   node_type / equipment_class / physical_constraints_json / class_attrs_json；
   * 边按 (from_code, to_code, medium) 集合差，changed 比 design_pressure/design_temperature/flow_quantity。
   * 无位号节点不参与对比（loud warn）。
   */
  diffTopology(projectId: number, levelARaw: string, levelBRaw: string): TopologyDiffResult {
    const db = getDatabase();
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) throw new Error('projectId 不合法');
    const levelA = normalizeLevel(levelARaw);
    const levelB = normalizeLevel(levelBRaw);
    if (levelA === levelB) throw new Error('对比的两个级别不能相同');

    const rows = db.prepare(
      'SELECT level, process_code FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)'
    ).all(pid, levelA, levelB) as Array<{ level: string; process_code: string | null }>;
    const pcA = rows.find((r) => r.level === levelA)?.process_code || null;
    const pcB = rows.find((r) => r.level === levelB)?.process_code || null;
    const warnings: string[] = [];
    const warningItems: ServiceMessageItem[] = [];
    const warn = createWarnCollector(warnings, warningItems);
    if (!pcA) warn('{level} 级未绑定工艺，按空图谱对比', { level: levelA });
    if (!pcB) warn('{level} 级未绑定工艺，按空图谱对比', { level: levelB });

    const gA = this.loadGraphByCode(pcA, warn, levelA);
    const gB = this.loadGraphByCode(pcB, warn, levelB);

    // 组装两份 diff 集合后调纯函数（V5-2：diff 核心已抽为 diffGraphSets 供 MOC 共用）
    const diff = diffGraphSets(
      { nodesByCode: gA.nodesByCode, edgeMap: this.buildEdgeMap(gA) },
      { nodesByCode: gB.nodesByCode, edgeMap: this.buildEdgeMap(gB) },
    );

    return {
      project_id: pid,
      level_a: levelA,
      level_b: levelB,
      process_a: pcA,
      process_b: pcB,
      nodes: diff.nodes,
      edges: diff.edges,
      summary: diff.summary,
      warnings,
      warning_items: warningItems,
    };
  }

  /**
   * 工况点覆盖：打进嵌套 layer3 路径（特征抽取唯一依据）+ 同步扁平数组（兼容读取路径）。
   * 返回未命中的 field_code 列表。
   */
  private applyOverrides(modCtx: Record<string, unknown>, overrides: Record<string, number>, taskId: number, nestedOnly = false): string[] {
    const hit = new Set<string>();
    const layer3 = modCtx['layer3_process_dynamic'];
    if (Array.isArray(layer3)) {
      for (const area of layer3 as Array<Record<string, unknown>>) {
        const stages = Array.isArray(area['stages']) ? (area['stages'] as Array<Record<string, unknown>>) : [];
        for (const stage of stages) {
          const units = Array.isArray(stage['units']) ? (stage['units'] as Array<Record<string, unknown>>) : [];
          for (const unit of units) {
            const metrics = Array.isArray(unit['metrics']) ? (unit['metrics'] as Array<Record<string, unknown>>) : [];
            for (const metric of metrics) {
              const fc = metric['field_code'] as string | undefined;
              if (fc && Object.prototype.hasOwnProperty.call(overrides, fc)) {
                const v = parseFloat(String(overrides[fc]));
                if (isFinite(v)) {
                  metric['actual_value'] = v;
                  metric['current_value'] = v;
                  hit.add(fc);
                }
              }
            }
          }
        }
      }
    }
    recordLocalFeatureOverrides(modCtx, taskId,
      Object.fromEntries([...hit].map(field => [field, parseFloat(String(overrides[field]))])));
    if (Array.isArray(modCtx['process_metric_values'])) {
      for (const m of modCtx['process_metric_values'] as Array<Record<string, unknown>>) {
        const fc = m['field_code'] as string | undefined;
        if (fc && Object.prototype.hasOwnProperty.call(overrides, fc)) {
          const v = parseFloat(String(overrides[fc]));
          if (isFinite(v)) { m['actual_value'] = v; m['current_value'] = v; if (!nestedOnly) hit.add(fc); }
        }
      }
    }
    return Object.keys(overrides).filter((fc) => !hit.has(fc));
  }

  private extractPredictionMeans(json: string | null): Record<string, number> {
    const out: Record<string, number> = {};
    if (!json) return out;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(json) as Record<string, unknown>; } catch { return out; }
    for (const [fieldCode, value] of Object.entries(parsed)) {
      if (!fieldCode || !value || typeof value !== 'object') continue;
      const mean = parseFloat(String((value as Record<string, unknown>)['mean']));
      if (isFinite(mean)) out[fieldCode] = mean;
    }
    return out;
  }

  private findCurrentMargin(processCode: string, bookId?: number): { task_id: number; gross_margin: number } | null {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT gb.task_id
        FROM golden_batches gb
        JOIN analysis_tasks t ON t.id = gb.task_id
       WHERE gb.is_active = 1
         AND t.process_code = ?
    ORDER BY gb.pinned_at DESC
    `).all(processCode) as Array<{ task_id: number }>;
    let best: { task_id: number; gross_margin: number } | null = null;
    for (const row of rows) {
      const calc = economicCalcService.calcForTask(row.task_id, bookId);
      // GX-4：只有经济核算完整的黄金批次才可作现产对照基准，草稿毛利不得参与比较。
      if (calc.status !== 'complete') continue;
      if (!best || calc.gross_margin > best.gross_margin) {
        best = { task_id: row.task_id, gross_margin: calc.gross_margin };
      }
    }
    return best;
  }

  /** V5.9-U5：回收期提示的结构化版本；paybackHint() 由它插值得到中文串，两者逐字等价。 */
  private paybackHintItem(annualizedDelta: number | null, investment: number | null, annualFactor: number): ServiceMessageItem {
    if (annualizedDelta === null) return { tpl: '缺少现产对照，无法计算回收期', params: {} };
    if (!investment || investment <= 0) return { tpl: '未输入改造投资，ROI/回收期未计算', params: {} };
    if (annualizedDelta <= 0) return { tpl: '年化毛利增量不为正，暂无可回收期', params: {} };
    const years = this.roundRatio(investment / annualizedDelta);
    return { tpl: '约 {years} 年回收（按年化系数 {factor} 估算）', params: { years, factor: annualFactor } };
  }

  private roundMoney(v: number): number {
    return Math.round(v * 100) / 100;
  }

  private roundQty(v: number): number {
    return Math.round(v * 10000) / 10000;
  }

  private roundRatio(v: number): number {
    return Math.round(v * 10000) / 10000;
  }

  // ── B3 风险量化私有助手 ──────────────────────────────────────────────────
  private parsePredictions(json: string | null): Record<string, { mean: number; ci_low: number; ci_high: number }> {
    const out: Record<string, { mean: number; ci_low: number; ci_high: number }> = {};
    if (!json) return out;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(json) as Record<string, unknown>; } catch { return out; }
    for (const [fc, v] of Object.entries(parsed)) {
      if (!fc || !v || typeof v !== 'object') continue;
      const o = v as Record<string, unknown>;
      const mean = parseFloat(String(o['mean']));
      const lo = parseFloat(String(o['ci_low']));
      const hi = parseFloat(String(o['ci_high']));
      if (isFinite(mean)) out[fc] = { mean, ci_low: isFinite(lo) ? lo : mean, ci_high: isFinite(hi) ? hi : mean };
    }
    return out;
  }

  private parseOperatingPoint(json: string | null): Record<string, number> {
    const out: Record<string, number> = {};
    if (!json) return out;
    try {
      const o = JSON.parse(json) as Record<string, unknown>;
      for (const [fc, v] of Object.entries(o)) {
        const n = parseFloat(String(v));
        if (fc && isFinite(n)) out[fc] = n;
      }
    } catch { /* 空 */ }
    return out;
  }

  private parseScaleBasisObject(json: string | null): Record<string, number> {
    const out: Record<string, number> = {};
    if (!json) return out;
    try {
      const o = JSON.parse(json) as Record<string, unknown>;
      for (const [k, v] of Object.entries(o)) {
        const n = parseFloat(String(v));
        if (k && isFinite(n)) out[k] = n;
      }
      if (out.volume_m3 == null && isFinite(out.reactor_volume_l)) out.volume_m3 = out.reactor_volume_l / 1000;
      if (out.batch_size_kg == null && isFinite(out.batch_kg)) out.batch_size_kg = out.batch_kg;
      delete out.reactor_volume_l;
      delete out.batch_kg;
      delete out.heat_flux_kw_m2;
      delete out.residence_h;
    } catch { /* 空 */ }
    return out;
  }

  private dimensionKeyForBasis(key: string): string | null {
    const db = getDatabase();
    const dict = db.prepare('SELECT standard_field_type FROM field_dictionary WHERE field_code = ?')
      .get(key) as { standard_field_type: string | null } | undefined;
    const candidates = [dict?.standard_field_type, key, this.inferStandardTypeFromBasisKey(key)].filter(Boolean) as string[];
    for (const c of candidates) {
      const dim = db.prepare(`
        SELECT m_exp, l_exp, t_exp, theta_exp, dimensionless
          FROM field_type_dimensions
         WHERE standard_field_type = ? AND COALESCE(pack_id, 'builtin') = 'builtin'
         LIMIT 1
      `).get(c) as { m_exp: number; l_exp: number; t_exp: number; theta_exp: number; dimensionless: number } | undefined;
      if (dim) return dim.dimensionless ? 'dimensionless' : `M${dim.m_exp}|L${dim.l_exp}|T${dim.t_exp}|Th${dim.theta_exp}`;
    }
    return null;
  }

  private inferStandardTypeFromBasisKey(key: string): string | null {
    const k = key.toLowerCase();
    if (k.includes('volume')) return 'volume';
    if (k.includes('diameter') || k.includes('length') || k.includes('height')) return 'length';
    if (k.includes('area')) return 'area';
    if (k.includes('throughput') || k.includes('flow')) return 'flow';
    if (k.includes('temp')) return 'temperature';
    if (k.includes('pressure')) return 'pressure';
    if (k.includes('time') || k.includes('residence')) return 'time';
    if (k.includes('ratio') || k.includes('yield')) return 'ratio';
    return null;
  }

  private riskTargetProcess(run: ScaleupRunRow): string | null {
    const db = getDatabase();
    const levels = db.prepare(
      'SELECT level, process_code, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)'
    ).all(run.project_id, run.from_level, run.to_level) as LevelRow[];
    const to = levels.find((l) => l.level === run.to_level);
    const from = levels.find((l) => l.level === run.from_level);
    if (to && to.process_code) return to.process_code;
    if (from && from.process_code) return from.process_code;
    return null;
  }

  /** 正态分布 CDF（Abramowitz-Stegun 7.1.26 erf 近似，绝对误差 <1.5e-7） */
  private normCdf(z: number): number {
    return 0.5 * (1 + this.erf(z / Math.SQRT2));
  }
  private erf(x: number): number {
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * ax);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return sign * y;
  }

  /** 字段量纲判定：优先 field_dictionary.standard_field_type，回退 unit */
  private fieldKind(fieldCode: string): 'pressure' | 'temperature' | null {
    const db = getDatabase();
    const row = db.prepare(
      'SELECT standard_field_type, unit FROM field_dictionary WHERE field_code = ?'
    ).get(fieldCode) as { standard_field_type: string | null; unit: string | null } | undefined;
    const st = (row?.standard_field_type || '').toLowerCase();
    const unit = (row?.unit || '').trim().toLowerCase();
    const pressureUnits = new Set(['mpa', 'kpa', 'bar', 'pa', 'psi', 'atm', 'barg', 'kg/cm2']);
    const tempUnits = new Set(['℃', '°c', 'c', 'k', '℉', 'degc', '摄氏度']);
    if (st.includes('pressure') || pressureUnits.has(unit)) return 'pressure';
    if (st.includes('temp') || tempUnits.has(unit)) return 'temperature';
    return null;
  }

  private nodeMaxTemp(json: string | null): number | null {
    if (!json) return null;
    try {
      const o = JSON.parse(json) as Record<string, unknown>;
      for (const key of ['max_temp', 'max_temperature', 'maxTemp', 'temp_max']) {
        const v = parseFloat(String(o[key]));
        if (isFinite(v)) return v;
      }
    } catch { /* 空 */ }
    return null;
  }

  private loadSubstances(): SubstanceSafety[] {
    const db = getDatabase();
    let rows: Array<{ fluid: string; aliases_json: string | null; flash_point_c: number | null; autoignition_c: number | null }> = [];
    try {
      rows = db.prepare(
        'SELECT fluid, aliases_json, flash_point_c, autoignition_c FROM substance_safety_props WHERE enabled IS NULL OR enabled = 1'
      ).all() as typeof rows;
    } catch { return []; }
    return rows.map((r) => {
      let aliases: string[] = [];
      if (r.aliases_json) { try { const a = JSON.parse(r.aliases_json); if (Array.isArray(a)) aliases = a.map((x) => String(x)); } catch { /* 空 */ } }
      return { fluid: r.fluid, aliases, flash_point_c: r.flash_point_c, autoignition_c: r.autoignition_c };
    });
  }

  private matchSubstance(list: SubstanceSafety[], medium: string): SubstanceSafety | null {
    const m = medium.trim().toLowerCase();
    if (!m) return null;
    for (const s of list) {
      if (s.fluid.trim().toLowerCase() === m) return s;
      if (s.aliases.some((a) => a.trim().toLowerCase() === m)) return s;
    }
    return null;
  }

  /**
   * 段③ 设备越限筛查：候选工况 = 工况点 ∪ 目标预测均值；对照 to 级工艺图谱设计包络。
   * 管线/流体越限读 cp_graph_edges（边），设备本体约束读 cp_graph_nodes（节点），物质安全按边介质匹配。
   */
  private assessEquipmentRisk(
    processCode: string | null,
    operatingPoint: Record<string, number>,
    predictions: Record<string, { mean: number }>,
    warnTarget: ScaleupWarnTarget,
  ): EquipmentRiskFlag[] {
    const warn = asScaleupWarn(warnTarget);
    if (!processCode) return [];
    let nodes, edges;
    try {
      nodes = graphRepository.listAllNodes(processCode);
      const nodeIds = new Set(nodes.map((n) => n.node_id));
      edges = graphRepository.listAllEdges().filter((e) => nodeIds.has(e.from_node) || nodeIds.has(e.to_node));
    } catch { return []; }
    if (nodes.length === 0) return [];

    const makeEnvelope = (scopeNodes: GraphNode[], scopeEdges: GraphEdge[]) => {
      let minDesignP: { v: number; medium: string | null } | null = null;
      let minDesignT: { v: number; medium: string | null } | null = null;
      let minNodeMaxTemp: { v: number; name: string } | null = null;
      for (const e of scopeEdges) {
        if (typeof e.design_pressure === 'number' && isFinite(e.design_pressure) && (!minDesignP || e.design_pressure < minDesignP.v)) minDesignP = { v: e.design_pressure, medium: e.medium };
        if (typeof e.design_temperature === 'number' && isFinite(e.design_temperature) && (!minDesignT || e.design_temperature < minDesignT.v)) minDesignT = { v: e.design_temperature, medium: e.medium };
      }
      for (const n of scopeNodes) {
        const mt = this.nodeMaxTemp(n.physical_constraints_json);
        if (mt !== null && (!minNodeMaxTemp || mt < minNodeMaxTemp.v)) minNodeMaxTemp = { v: mt, name: n.display_name || n.node_code || n.node_id };
      }
      return { minDesignP, minDesignT, minNodeMaxTemp };
    };
    const globalEnvelope = makeEnvelope(nodes, edges);
    const nodeById = new Map(nodes.map((n) => [n.node_id, n]));
    const db = getDatabase();
    const boundNodeStmt = db.prepare(`
      SELECT n.node_id
        FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
       WHERE m.field_code = ? AND n.process_code = ?
       LIMIT 1
    `);
    const fieldUnitStmt = db.prepare('SELECT unit FROM field_dictionary WHERE field_code = ?');
    const conversionStmt = db.prepare(
      `SELECT factor, offset, dimension FROM unit_conversions WHERE from_unit = ? ORDER BY (pack_id='builtin') DESC LIMIT 1`
    );
    const normUnit = (unit: string) => unit.trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '');
    const normalizeCandidate = (fieldCode: string, value: number, kind: 'pressure' | 'temperature'): { value: number; unit: string; normalized: boolean } | null => {
      const rawUnit = (fieldUnitStmt.get(fieldCode) as { unit: string | null } | undefined)?.unit;
      const unit = rawUnit ? normUnit(rawUnit) : '';
      if (!unit) {
        warn('设备越限字段「{field}」未登记单位，按设计口径直接比较，请人工复核', { field: fieldCode });
        return { value, unit: rawUnit || '', normalized: false };
      }
      const candidate = conversionStmt.get(unit) as { factor: number; offset: number; dimension: string } | undefined;
      const design = conversionStmt.get(kind === 'pressure' ? 'mpa' : 'c') as { factor: number; offset: number; dimension: string } | undefined;
      if (!candidate || !design) {
        warn('设备越限字段「{field}」单位「{unit}」未登记换算，按设计口径直接比较，请人工复核', { field: fieldCode, unit: rawUnit || '' });
        return { value, unit: rawUnit || '', normalized: false };
      }
      if (candidate.dimension !== design.dimension) {
        warn('设备越限字段「{field}」单位「{unit}」与{dimension}量纲不一致，已跳过该字段', {
          field: fieldCode, unit: rawUnit || '', dimension: kind === 'pressure' ? '压力' : '温度',
        });
        return null;
      }
      return { value: value * candidate.factor + candidate.offset, unit: rawUnit || '', normalized: true };
    };

    // 物质安全只从字段所属设备的相邻边取介质；未绑定设备时不拿全流程介质做无关报警。
    const substances = this.loadSubstances();
    const mediaSafetyForNode = (nodeId: string | null): Array<{ medium: string; s: SubstanceSafety }> => {
      if (!nodeId) return [];
      const out: Array<{ medium: string; s: SubstanceSafety }> = [];
      const seenMedia = new Set<string>();
      for (const edge of edges) {
        if (edge.from_node !== nodeId && edge.to_node !== nodeId) continue;
        if (!edge.medium) continue;
        const key = edge.medium.trim().toLowerCase();
        if (seenMedia.has(key)) continue;
        const substance = this.matchSubstance(substances, edge.medium);
        if (substance) { out.push({ medium: edge.medium, s: substance }); seenMedia.add(key); }
      }
      return out;
    };

    // 候选工况：工况点优先，目标均值补充
    const candidates: Record<string, number> = {};
    for (const [fc, v] of Object.entries(operatingPoint)) candidates[fc] = v;
    for (const [fc, p] of Object.entries(predictions)) if (!(fc in candidates)) candidates[fc] = p.mean;

    const flags: EquipmentRiskFlag[] = [];
    for (const [fc, val] of Object.entries(candidates)) {
      const kind = this.fieldKind(fc);
      if (!kind) continue;
      const bound = boundNodeStmt.get(fc, processCode) as { node_id: string } | undefined;
      const node = bound ? nodeById.get(bound.node_id) : undefined;
      const match: 'node_bound' | 'global_min' = node ? 'node_bound' : 'global_min';
      const scope = node
        ? makeEnvelope([node], edges.filter((e) => e.from_node === node.node_id || e.to_node === node.node_id))
        : globalEnvelope;
      const locationNote = node ? `按字段所属设备 ${node.display_name || node.node_code || node.node_id} 定位` : '未绑定设备，按全图最保守包络';
      const normalized = normalizeCandidate(fc, val, kind);
      if (!normalized) continue;
      if (kind === 'pressure' && scope.minDesignP && normalized.value > (normalized.normalized ? scope.minDesignP.v * 1e6 : scope.minDesignP.v)) {
        flags.push({ kind: 'edge_pressure', field_code: fc, operating_value: val, design_value: scope.minDesignP.v, ref: scope.minDesignP.medium || '管线', medium: scope.minDesignP.medium, severity: 'critical', match, unit_normalized: normalized.normalized, note: `工况压力 ${val}${normalized.unit ? ` ${normalized.unit}` : ''} 超管线设计压力 ${scope.minDesignP.v} MPa；${locationNote}` });
      }
      if (kind === 'temperature') {
        if (scope.minDesignT && normalized.value > scope.minDesignT.v) {
          flags.push({ kind: 'edge_temperature', field_code: fc, operating_value: val, design_value: scope.minDesignT.v, ref: scope.minDesignT.medium || '管线', medium: scope.minDesignT.medium, severity: 'critical', match, unit_normalized: normalized.normalized, note: `工况温度 ${val}${normalized.unit ? ` ${normalized.unit}` : ''} 超管线设计温度 ${scope.minDesignT.v} °C；${locationNote}` });
        }
        if (scope.minNodeMaxTemp && normalized.value > scope.minNodeMaxTemp.v) {
          flags.push({ kind: 'node_temp_constraint', field_code: fc, operating_value: val, design_value: scope.minNodeMaxTemp.v, ref: scope.minNodeMaxTemp.name, medium: null, severity: 'critical', match, unit_normalized: normalized.normalized, note: `工况温度 ${val}${normalized.unit ? ` ${normalized.unit}` : ''} 超设备 ${scope.minNodeMaxTemp.name} 约束上限 ${scope.minNodeMaxTemp.v} °C；${locationNote}` });
        }
        for (const ms of mediaSafetyForNode(node ? node.node_id : null)) {
          if (typeof ms.s.autoignition_c === 'number' && normalized.value >= ms.s.autoignition_c) {
            flags.push({ kind: 'substance_autoignition', field_code: fc, operating_value: val, design_value: ms.s.autoignition_c, ref: ms.medium, medium: ms.medium, severity: 'critical', match, unit_normalized: normalized.normalized, note: `工况温度 ${val}${normalized.unit ? ` ${normalized.unit}` : ''}（${normalized.value.toFixed(2)} °C）≥ 介质 ${ms.medium} 自燃点 ${ms.s.autoignition_c} °C；${locationNote}` });
          } else if (typeof ms.s.flash_point_c === 'number' && normalized.value >= ms.s.flash_point_c) {
            flags.push({ kind: 'substance_flash', field_code: fc, operating_value: val, design_value: ms.s.flash_point_c, ref: ms.medium, medium: ms.medium, severity: 'warn', match, unit_normalized: normalized.normalized, note: `工况温度 ${val}${normalized.unit ? ` ${normalized.unit}` : ''}（${normalized.value.toFixed(2)} °C）≥ 介质 ${ms.medium} 闪点 ${ms.s.flash_point_c} °C；${locationNote}` });
          }
        }
      }
    }
    return flags;
  }

  /**
   * E3：放大风险使用目标级工况点并由预测均值覆盖同名字段，直接复用表达式规则服务。
   * 违规归一为既有 equipment_risks，风险 Tab 无需新增消费分支；缺字段等 loud 警示进入 warnings。
   */
  private assessExpressionRisk(
    processCode: string | null,
    operatingPoint: Record<string, number>,
    predictions: Record<string, { mean: number }>,
    warnTarget: ScaleupWarnTarget,
  ): EquipmentRiskFlag[] {
    const warn = asScaleupWarn(warnTarget);
    if (!processCode) return [];
    const valuesMap: Record<string, number> = { ...operatingPoint };
    for (const [fieldCode, prediction] of Object.entries(predictions)) {
      if (typeof prediction.mean === 'number' && Number.isFinite(prediction.mean)) valuesMap[fieldCode] = prediction.mean;
    }
    const checked = expressionRuleService.checkExpressionRules(valuesMap, processCode);
    checked.warnings.forEach((message) => warn('{message}', { message }));
    return checked.violations.map((violation) => {
      const firstField = violation.fields[0] ?? 'expression';
      const actual = violation.field_values[firstField] ?? 0;
      const snapshot = Object.entries(violation.field_values).map(([key, value]) => `${key}=${value}`).join('、');
      const snapshotEn = Object.entries(violation.field_values).map(([key, value]) => `${key}=${value}`).join(', ');
      return {
        kind: 'expression_rule',
        field_code: firstField,
        operating_value: actual,
        design_value: 0,
        ref: violation.rule_name,
        medium: null,
        severity: violation.severity === 'hard' ? 'critical' : 'warn',
        note: `[表达式约束] ${violation.rule_name}：${violation.description}${snapshot ? `（实际：${snapshot}）` : ''}`,
        note_en: `[Expression constraint] ${violation.rule_name}: ${violation.description_en}${snapshotEn ? ` (actual: ${snapshotEn})` : ''}`,
      };
    });
  }

  private normalizeSensitivityFields(input: unknown, operatingPoint: Record<string, number>): string[] {
    if (!Array.isArray(input)) return [];
    const set = new Set<string>();
    for (const raw of input) {
      const fc = String(raw || '').trim();
      // 限流红线：只允许工况点内字段（非全特征集）
      if (fc && Object.prototype.hasOwnProperty.call(operatingPoint, fc)) set.add(fc);
    }
    return Array.from(set);
  }

  /**
   * 段② 敏感度：from 级最近任务六层包 + 工况点基线 → 逐字段 ±5% 扰动复算，
   * 取目标均值最大相对摆幅排序。2N 次 predictEphemeral（N=勾选字段数，已限流 ≤20）。
   */
  private async runSensitivity(run: ScaleupRunRow, operatingPoint: Record<string, number>, fields: string[], warn?: ScaleupWarn): Promise<SensitivityEntry[]> {
    const db = getDatabase();
    const fromLevel = db.prepare(
      'SELECT process_code FROM scaleup_levels WHERE project_id = ? AND level = ?'
    ).get(run.project_id, run.from_level) as { process_code: string | null } | undefined;
    const processCode = fromLevel && fromLevel.process_code ? fromLevel.process_code.trim() : '';
    if (!processCode) throw new Error(`${run.from_level} 级未绑定工艺，无法做敏感度`);
    // V5.3 T1：优先复用推演落库的基准任务，回退最近任务（loud）。
    const basisId = this.resolveBasisTaskId(db, run, processCode, warn);
    const taskRow = { id: basisId };
    const taskDetail = processRepository.getTaskDetail(taskRow.id);
    if (!taskDetail) throw new Error(`任务 #${taskRow.id} 详情读取失败`);
    const baseCtx = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>;

    const predictMeans = async (overrides: Record<string, number>): Promise<Record<string, number>> => {
      const ctx = JSON.parse(JSON.stringify(baseCtx)) as Record<string, unknown>;
      this.applyOverrides(ctx, overrides, taskRow.id);
      const out = await mlBridgeService.predictEphemeral({ task_id: taskRow.id, context_json: ctx });
      let root: Record<string, unknown> = {};
      try { root = JSON.parse(out.prediction_json) as Record<string, unknown>; } catch { /* 空 */ }
      const list = Array.isArray(root['predictions']) ? (root['predictions'] as Array<Record<string, unknown>>) : [];
      const means: Record<string, number> = {};
      for (const p of list) {
        const fc = p['field_code'] as string | undefined;
        const mean = typeof p['predicted_value'] === 'number' ? (p['predicted_value'] as number) : NaN;
        if (fc && isFinite(mean)) means[fc] = mean;
      }
      return means;
    };

    const baseMeans = await predictMeans(operatingPoint);
    const entries: SensitivityEntry[] = [];
    for (const fc of fields) {
      const baseVal = operatingPoint[fc];
      if (typeof baseVal !== 'number' || !isFinite(baseVal) || baseVal === 0) continue;
      const up = await predictMeans({ ...operatingPoint, [fc]: baseVal * 1.05 });
      const down = await predictMeans({ ...operatingPoint, [fc]: baseVal * 0.95 });
      let swing = 0;
      for (const tk of Object.keys(baseMeans)) {
        const b = baseMeans[tk];
        if (!isFinite(b) || Math.abs(b) < 1e-9) continue;
        const su = Math.abs((up[tk] ?? b) - b) / Math.abs(b);
        const sd = Math.abs((down[tk] ?? b) - b) / Math.abs(b);
        swing = Math.max(swing, su, sd);
      }
      entries.push({ field_code: fc, base_value: baseVal, swing: Math.round(swing * 10000) / 10000, rank: 0 });
    }
    entries.sort((a, b) => b.swing - a.swing);
    entries.forEach((e, i) => { e.rank = i + 1; });
    return entries;
  }

  /**
   * O3#2②：Morris 全局敏感度筛查（比 ±5% 单点扰动更能反映交互/非线性）。
   * 沿 r 条随机轨迹做 OAT（one-at-a-time）步进，对每个字段收集基本效应
   *   EE_i = [g(x + Δ·e_i) − g(x)] / Δ，g = 归一化目标响应（各目标独立对基线归一化）。
   * mu* = mean(|EE|) 为全局重要度，sigma = std(EE) 指示非线性/交互。
   * 限流红线：字段 ≤8、model_calls = 1+r×(k+1) ≤ 200；ML 离线/无任务数据 → available=false 不崩。
   * Sobol 需每样本 2N+2 次评估，本地 ML 预算下不划算，故选等价用途、更省评估的 Morris。
   */
  async assessGlobalSensitivity(params: {
    run_id?: number;
    fields?: unknown;
    trajectories?: unknown;
    step_fraction?: unknown;
    seed?: unknown;
    method?: unknown;
  }): Promise<GlobalSensitivityReport> {
    const db = getDatabase();
    const runId = parseInt(String(params.run_id), 10);
    if (!isFinite(runId)) throw new Error('run_id 不合法');
    const run = db.prepare('SELECT * FROM scaleup_runs WHERE id = ?').get(runId) as ScaleupRunRow | undefined;
    if (!run) throw new Error(`放大推演记录 ${runId} 不存在`);

    const operatingPoint = this.parseOperatingPoint(run.operating_point_json);
    const fields = this.normalizeSensitivityFields(params.fields, operatingPoint)
      .filter(fc => { const bv = operatingPoint[fc]; return typeof bv === 'number' && isFinite(bv) && bv !== 0; });
    if (fields.length === 0) throw new Error('未勾选可扰动的工况点字段（须为工况点内、非零数值字段）');
    const k = fields.length;

    // V5.3 W2：方法路由——默认/未知一律 Morris（向后兼容，行为零变化）；显式 'sobol' 走受限 Saltelli 路径。
    const method = String(params.method ?? 'morris').toLowerCase() === 'sobol' ? 'sobol' : 'morris';
    if (method === 'sobol') {
      // 硬预算 cap（红线）在 deriveSobolSampleSize 内校验：字段>4 或超 300 调用直接抛中文错误引导 Morris，不静默降级。
      return await this.assessGlobalSensitivitySobol(run, operatingPoint, fields, params);
    }

    if (k > 8) throw new Error('全局敏感度字段过多（>8）：Morris 采样成本 = 轨迹数×(字段数+1)，请 ≤8 个字段以限流');

    const MAX_CALLS = 200;
    let r = Math.max(2, Math.min(20, Math.floor(this.firstFiniteNum(params.trajectories, 5))));
    while (r * (k + 1) > MAX_CALLS && r > 2) r--;
    if (r * (k + 1) > MAX_CALLS) throw new Error(`采样预算超上限（${r * (k + 1)} > ${MAX_CALLS} 次 ML 调用），请减少字段或轨迹数`);
    const stepFrac = Math.max(0.02, Math.min(0.5, this.firstFiniteNum(params.step_fraction, 0.1)));

    const warnings: string[] = [];
    const warningItems: ServiceMessageItem[] = [];
    const warn = createWarnCollector(warnings, warningItems);
    let predictMeans: (o: Record<string, number>) => Promise<Record<string, number>>;
    try {
      predictMeans = await this.makePredictMeans(run, warn);
    } catch (e) {
      warn('全局敏感度未完成：{message}', { message: (e as Error).message });
      return {
        run_id: run.id, method: 'morris', fields, trajectories: r, step_fraction: stepFrac,
        model_calls: 0, entries: [], available: false, warnings, warning_items: warningItems, evidence: insufficientEvidence('本次 Morris 筛查未取得可用 ML 预测，不能作参数影响结论。', 0),
      };
    }

    return { run_id: run.id, ...await this.sampleMorris(
      operatingPoint, fields, Object.keys(this.parsePredictions(run.predict_json)), predictMeans, r, stepFrac,
      (this.firstFiniteNum(params.seed, 0) >>> 0) || 0x1234abcd, warnings, warningItems, warn,
    ) };
  }

  /** 新推演仅凭主进程冻结的基准、实际命中测点及逐次复核的本地模型结果计算；不查最近任务。 */
  async sampleDeductionMorris(
    basisId: number, operatingPoint: Record<string, number>, targets: string[],
    expected: { processCode: string; trainingRunId: string; confirm(): void },
    means: (output: Awaited<ReturnType<typeof mlBridgeService.predictEphemeral>>) => Record<string, number>,
  ): Promise<Omit<GlobalSensitivityReport, 'run_id'> | null> {
    expected.confirm();
    const fields = Object.keys(operatingPoint);
    if (!fields.length || fields.length > 8 || !targets.length ||
        fields.some(fc => !Number.isFinite(operatingPoint[fc]) || operatingPoint[fc] === 0)) return null;
    const task = processRepository.getTaskDetail(basisId);
    if (!task) return null;
    const original = JSON.stringify(taskContextBuilder.build(task));
    const predict = async (overrides: Record<string, number>) => {
      const ctx = JSON.parse(original) as Record<string, unknown>;
      if (this.applyOverrides(ctx, overrides, basisId, true).length) throw new Error('放大推演基准不可用');
      const out = await mlBridgeService.predictEphemeral({ task_id: basisId, context_json: ctx }, expected);
      return means(out);
    };
    const warnings: string[] = [], items: ServiceMessageItem[] = [];
    // 沿用本机筛查预算，最多 1+5×(8+1) 次，不扩大旧通道调用额度。
    return this.sampleMorris(operatingPoint, fields, targets, predict, 5, 0.1, 0x1234abcd,
      warnings, items, createWarnCollector(warnings, items));
  }

  private async sampleMorris(
    operatingPoint: Record<string, number>, fields: string[], targetKeys: string[],
    predictMeans: (point: Record<string, number>) => Promise<Record<string, number>>,
    r: number, stepFrac: number, seed: number, warnings: string[], warningItems: ServiceMessageItem[], warn: ScaleupWarn,
  ): Promise<Omit<GlobalSensitivityReport, 'run_id'>> {
    const rnd = this.mulberry32(seed);
    let calls = 0;
    try {
      // 目标基线（归一化分母）：工况点处各目标预测均值
      const baseMeans = await predictMeans(operatingPoint); calls++;
      if (!targetKeys.length || targetKeys.some(tk => !Number.isFinite(baseMeans[tk]) || Math.abs(baseMeans[tk]) <= 1e-9)) {
        warn('无有效目标预测均值，无法归一化，全局敏感度不可用');
        return { method: 'morris', fields, trajectories: r, step_fraction: stepFrac, model_calls: calls, entries: [], available: false, warnings, warning_items: warningItems, evidence: insufficientEvidence('缺少有效预测目标，Morris 筛查不可用于参数结论。', calls) };
      }
      const effects = new Map(targetKeys.map(tk => [tk, new Map(fields.map(fc => [fc, [] as number[]]))]));

      for (let traj = 0; traj < r; traj++) {
        // 轨迹随机起点：在工况点邻域小幅抖动（保证 +步长仍在合理带内）
        const start: Record<string, number> = { ...operatingPoint };
        for (const fc of fields) {
          const bv = operatingPoint[fc];
          start[fc] = bv + (rnd() * 2 - 1) * stepFrac * Math.abs(bv) * 0.5;
        }
        let cur = { ...start };
        let previous = await predictMeans(cur); calls++;
        // 随机字段顺序做 OAT 步进
        const order = this.shuffle(fields.slice(), rnd);
        for (const fc of order) {
          const bv = operatingPoint[fc];
          const delta = stepFrac * Math.abs(bv);
          const dir = rnd() < 0.5 ? -1 : 1;
          const next = { ...cur, [fc]: cur[fc] + dir * delta };
          const nextMeans = await predictMeans(next); calls++;
          for (const tk of targetKeys) {
            if (!Number.isFinite(nextMeans[tk]) || !Number.isFinite(previous[tk])) throw new Error('目标预测不完整');
            const effect = ((nextMeans[tk] - previous[tk]) / baseMeans[tk]) / (dir * stepFrac);
            if (!Number.isFinite(effect)) throw new Error('目标预测不完整');
            effects.get(tk)!.get(fc)!.push(effect);
          }
          cur = next; previous = nextMeans;
        }
      }

      const by_target: Record<string, GlobalSensitivityEntry[]> = Object.create(null);
      for (const tk of targetKeys) {
        const rows = fields.map(fc => {
          const arr = effects.get(tk)!.get(fc)!;
          const muStar = arr.reduce((s, v) => s + Math.abs(v), 0) / arr.length;
          const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
          const sigma = Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length);
          return { field_code: fc, base_value: operatingPoint[fc], mu_star: Math.round(muStar * 10000) / 10000, sigma: Math.round(sigma * 10000) / 10000, rank: 0 };
        });
        by_target[tk] = rankSensitivity(rows, 'mu_star');
      }
      const entries = strongestSensitivity(fields, by_target, 'mu_star');
      return { method: 'morris', fields, trajectories: r, step_fraction: stepFrac, model_calls: calls, entries, by_target, available: true, warnings, warning_items: warningItems, evidence: heuristicEvidence('仅适用于本次 run、选定字段及相对扰动邻域内的 Morris 全局筛查；结果用于排序，不可替代工艺试验或人工结论。', calls) };
    } catch (e) {
      warn('全局敏感度未完成：{message}', { message: (e as Error).message });
      return { method: 'morris', fields, trajectories: r, step_fraction: stepFrac, model_calls: calls, entries: [], available: false, warnings, warning_items: warningItems, evidence: insufficientEvidence('Morris 筛查未完成，不能作参数影响结论。', calls) };
    }
  }

  /**
   * V5.3 W2：Sobol 一阶指数受限模式（Saltelli A/B/AB_i 采样，零新 Python 端点）。
   * 与 Morris 共用 predictEphemeral 预测通道，每个目标独立估计；S1 对线性缩放不变。
   * 硬预算 cap：字段 k≤4、总调用 = N×(k+2)≤300（deriveSobolSampleSize 反推 N，超限抛错引导 Morris）。
   * 一阶指数 S1_i =（V − mean[(g(B)−g(AB_i))²]/2）/ V，截断 [0,1]（负小值归零 + 噪声标记）。
   * ML 离线/无任务/无有效目标 → available=false 不崩（与 Morris 一致）。
   */
  private async assessGlobalSensitivitySobol(
    run: ScaleupRunRow,
    operatingPoint: Record<string, number>,
    fields: string[],
    params: { step_fraction?: unknown; seed?: unknown },
  ): Promise<GlobalSensitivityReport> {
    const k = fields.length;
    // 预算校验（同步抛错，IPC 层转 SENSITIVITY_FAILED + 中文 message）
    const { N } = deriveSobolSampleSize(k);
    const stepFrac = Math.max(0.02, Math.min(0.5, this.firstFiniteNum(params.step_fraction, 0.1)));
    const warnings: string[] = [];
    const warningItems: ServiceMessageItem[] = [];
    const warn = createWarnCollector(warnings, warningItems);

    let predictMeans: (o: Record<string, number>) => Promise<Record<string, number>>;
    try {
      predictMeans = await this.makePredictMeans(run, warn);
    } catch (e) {
      warn('Sobol 全局敏感度未完成：{message}', { message: (e as Error).message });
      return {
        run_id: run.id, method: 'sobol', fields, trajectories: N, step_fraction: stepFrac,
        model_calls: 0, entries: [], available: false, warnings, warning_items: warningItems, sample_size: N, evidence: insufficientEvidence('本次 Sobol 估计未取得可用 ML 预测，不能作主效应结论。', 0),
      };
    }

    const rnd = this.mulberry32((this.firstFiniteNum(params.seed, 0) >>> 0) || 0x50b01d5);
    let calls = 0;
    try {
      // Saltelli 采样：A/B 两组 N 行，各字段在工况点 ±stepFrac 相对邻域独立均匀采样。
      const sampleRow = (): Record<string, number> => {
        const row: Record<string, number> = { ...operatingPoint };
        for (const fc of fields) { const bv = operatingPoint[fc]; row[fc] = bv + (rnd() * 2 - 1) * stepFrac * Math.abs(bv); }
        return row;
      };
      const A: Record<string, number>[] = [];
      const B: Record<string, number>[] = [];
      for (let j = 0; j < N; j++) { A.push(sampleRow()); B.push(sampleRow()); }

      // 逐行原始预测（保留各目标向量），总调用 = N×(k+2)，不额外发基线调用。
      const rawA: Record<string, number>[] = [];
      const rawB: Record<string, number>[] = [];
      for (let j = 0; j < N; j++) { rawA.push(await predictMeans(A[j])); calls++; }
      for (let j = 0; j < N; j++) { rawB.push(await predictMeans(B[j])); calls++; }
      const rawABi: Record<string, number>[][] = [];
      for (let i = 0; i < k; i++) {
        const fc = fields[i];
        const col: Record<string, number>[] = [];
        for (let j = 0; j < N; j++) {
          // Jansen 一阶：AB_i = A 行仅第 i 列换成 B 的同列；配合估计式 g(B)−g(AB_i) 得一阶主效应
          const row = { ...A[j], [fc]: B[j][fc] };
          col.push(await predictMeans(row)); calls++;
        }
        rawABi.push(col);
      }

      const targetKeys = Object.keys(this.parsePredictions(run.predict_json));
      if (!targetKeys.length) throw new Error('缺少有效预测目标');
      const by_target: Record<string, GlobalSensitivityEntry[]> = Object.create(null);
      let noise = false;
      for (const tk of targetKeys) {
        const response = (m: Record<string, number>) => {
          if (!Number.isFinite(m[tk])) throw new Error('目标预测不完整');
          return m[tk];
        };
        const scale = Math.max(...rawA.map(m => Math.abs(response(m))), ...rawB.map(m => Math.abs(response(m)))) || 1;
        const normalized = (m: Record<string, number>) => response(m) / scale;
        const est = estimateSobolS1(rawA.map(normalized), rawB.map(normalized), rawABi.map(col => col.map(normalized)));
        noise ||= est.noise;
        by_target[tk] = rankSensitivity(fields.map((fc, i) => ({
          field_code: fc, base_value: operatingPoint[fc], mu_star: 0, sigma: 0,
          s1: Math.round(est.s1[i] * 10000) / 10000, rank: 0,
        })), 's1');
      }
      if (noise) warn('部分一阶指数 S1 估计为负（估计噪声），已归零展示；如需更稳可改用 Morris 或增大采样预算');
      const entries = strongestSensitivity(fields, by_target, 's1');
      return {
        run_id: run.id, method: 'sobol', fields, trajectories: N, step_fraction: stepFrac,
        model_calls: calls, entries, by_target, available: true, warnings, warning_items: warningItems, sample_size: N, estimate_noise: noise, evidence: heuristicEvidence('仅适用于本次 run、最多四个字段及 Saltelli 相对扰动邻域的 Sobol 一阶估计；不含交互效应，不可替代试验与人工结论。', calls),
      };
    } catch (e) {
      warn('Sobol 全局敏感度未完成：{message}', { message: (e as Error).message });
      return { run_id: run.id, method: 'sobol', fields, trajectories: N, step_fraction: stepFrac, model_calls: calls, entries: [], available: false, warnings, warning_items: warningItems, sample_size: N, evidence: insufficientEvidence('Sobol 估计未完成，不能作主效应结论。', calls) };
    }
  }

  /** 从 from 级最近任务构建 predictEphemeral 均值函数（B3 敏感度与 O3 全局敏感度共用）。 */
  private async makePredictMeans(run: ScaleupRunRow, warn?: ScaleupWarn): Promise<(overrides: Record<string, number>) => Promise<Record<string, number>>> {
    const db = getDatabase();
    const fromLevel = db.prepare(
      'SELECT process_code FROM scaleup_levels WHERE project_id = ? AND level = ?'
    ).get(run.project_id, run.from_level) as { process_code: string | null } | undefined;
    const processCode = fromLevel && fromLevel.process_code ? fromLevel.process_code.trim() : '';
    if (!processCode) throw new Error(`${run.from_level} 级未绑定工艺，无法做敏感度`);
    // V5.3 T1：优先复用推演落库的基准任务，回退最近任务（loud）。
    const basisId = this.resolveBasisTaskId(db, run, processCode, warn);
    const taskRow = { id: basisId };
    const taskDetail = processRepository.getTaskDetail(taskRow.id);
    if (!taskDetail) throw new Error(`任务 #${taskRow.id} 详情读取失败`);
    const baseCtx = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>;
    return async (overrides: Record<string, number>): Promise<Record<string, number>> => {
      const ctx = JSON.parse(JSON.stringify(baseCtx)) as Record<string, unknown>;
      this.applyOverrides(ctx, overrides, taskRow.id);
      const out = await mlBridgeService.predictEphemeral({ task_id: taskRow.id, context_json: ctx });
      let root: Record<string, unknown> = {};
      try { root = JSON.parse(out.prediction_json) as Record<string, unknown>; } catch { /* 空 */ }
      const list = Array.isArray(root['predictions']) ? (root['predictions'] as Array<Record<string, unknown>>) : [];
      const means: Record<string, number> = {};
      for (const p of list) {
        const fc = p['field_code'] as string | undefined;
        const mean = typeof p['predicted_value'] === 'number' ? (p['predicted_value'] as number) : NaN;
        if (fc && isFinite(mean)) means[fc] = mean;
      }
      return means;
    };
  }

  private firstFiniteNum(v: unknown, fallback: number): number {
    const n = parseFloat(String(v));
    return isFinite(n) ? n : fallback;
  }

  /**
   * V5.3 T1：解析推演记录的特征载体任务 id。优先用落库的 run.basis_task_id
   * （列存在、非空、任务仍在且工艺相符）；否则回退"该工艺最近任务"，并在 warnings 说明（loud）。
   * 无任何任务时抛错。
   */
  private resolveBasisTaskId(
    db: ReturnType<typeof getDatabase>,
    run: ScaleupRunRow,
    processCode: string,
    warn?: ScaleupWarn,
  ): number {
    const raw = run.basis_task_id;
    if (raw != null && isFinite(Number(raw))) {
      const bt = db.prepare(
        'SELECT id, process_code FROM analysis_tasks WHERE id = ?'
      ).get(Number(raw)) as { id: number; process_code: string | null } | undefined;
      if (bt && (bt.process_code || '').trim() === processCode) return bt.id;
      warn?.('推演记录登记的基准任务 #{taskId} 已失效或工艺不符，改用工艺 {process} 最近任务复算', {
        taskId: Number(raw), process: processCode,
      });
    }
    const taskRow = db.prepare(
      'SELECT id FROM analysis_tasks WHERE process_code = ? ORDER BY id DESC LIMIT 1'
    ).get(processCode) as { id: number } | undefined;
    if (!taskRow) throw new Error(`工艺 ${processCode} 无任务数据`);
    return taskRow.id;
  }

  /** Fisher–Yates 洗牌（用注入的 PRNG，保证可复现）。 */
  private shuffle<T>(arr: T[], rnd: () => number): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /** mulberry32 确定性 PRNG（固定种子 → Morris 轨迹可复现）。 */
  private mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ── B5 拓扑差异私有助手 ──────────────────────────────────────────────────
  private loadGraphByCode(pc: string | null, warn: ScaleupWarn, levelLabel: string): {
    nodesByCode: Map<string, GraphNode>;
    codeById: Map<string, string>;
    edges: GraphEdge[];
  } {
    const nodesByCode = new Map<string, GraphNode>();
    const codeById = new Map<string, string>();
    let edges: GraphEdge[] = [];
    if (!pc) return { nodesByCode, codeById, edges };
    let nodes: GraphNode[] = [];
    try { nodes = graphRepository.listAllNodes(pc); } catch { return { nodesByCode, codeById, edges }; }
    let noCode = 0;
    for (const n of nodes) {
      const code = (n.node_code || '').trim();
      if (!code) { noCode++; continue; }
      codeById.set(n.node_id, code);
      if (!nodesByCode.has(code)) nodesByCode.set(code, n);   // 同码取首个（铁律#8 位号本应唯一）
    }
    if (noCode > 0) warn('{level} 级有 {count} 个节点无位号（node_code），未参与拓扑对比', { level: levelLabel, count: noCode });
    const nodeIds = new Set(nodes.map((n) => n.node_id));
    try { edges = graphRepository.listAllEdges().filter((e) => nodeIds.has(e.from_node) || nodeIds.has(e.to_node)); } catch { edges = []; }
    return { nodesByCode, codeById, edges };
  }

  private buildEdgeMap(g: { codeById: Map<string, string>; edges: GraphEdge[] }): Map<string, DiffEdgeEntry> {
    const map = new Map<string, DiffEdgeEntry>();
    for (const e of g.edges) {
      const fromCode = g.codeById.get(e.from_node);
      const toCode = g.codeById.get(e.to_node);
      if (!fromCode || !toCode) continue;   // 端点无位号 → 跨工艺不可对比，跳过
      const medium = (e.medium || '').trim();
      const key = `${fromCode}${toCode}${medium}`;
      if (!map.has(key)) map.set(key, { fromCode, toCode, medium: e.medium, edge: e });
    }
    return map;
  }

}

export const scaleupService = new ScaleupService();

// ── V5.3 W2：Sobol 一阶指数受限模式纯函数（服务与离线单测共用，无 I/O 副作用） ────────
/** Sobol 一阶法硬预算红线：参与字段上限。 */
export const SOBOL_MAX_FIELDS = 4;
/** Sobol 一阶法硬预算红线：Saltelli 总 predictEphemeral 调用上限（= N×(k+2)）。 */
export const SOBOL_MAX_CALLS = 300;
/** Saltelli 基样本量下限（低于此估计噪声过大，宁可报错引导 Morris）。 */
export const SOBOL_MIN_SAMPLES = 8;

/**
 * 反推 Saltelli 基样本量 N，使总评估 N×(k+2) 不超预算。
 * 字段数 k>SOBOL_MAX_FIELDS，或即便取满预算 N<SOBOL_MIN_SAMPLES（预算不足）→ 抛中文错误并引导改用 Morris。
 * 纯函数，无副作用；k=2/3/4 时 N=75/60/50（总调用恰 300）。
 */
export function deriveSobolSampleSize(
  k: number,
  maxCalls: number = SOBOL_MAX_CALLS,
  maxFields: number = SOBOL_MAX_FIELDS,
): { N: number; totalCalls: number } {
  if (!Number.isFinite(k) || k < 1) {
    throw new Error('Sobol 一阶敏感度至少需要 1 个可扰动工况点字段');
  }
  if (k > maxFields) {
    throw new Error(
      `全局敏感度 Sobol 一阶法字段过多（${k} > ${maxFields}）：字段过多或预算不足，请改用 Morris 法（基础效应筛查，支持更多字段）`,
    );
  }
  const N = Math.floor(maxCalls / (k + 2));
  const totalCalls = N * (k + 2);
  if (N < SOBOL_MIN_SAMPLES || totalCalls > maxCalls) {
    throw new Error(
      `Sobol 采样预算不足（k=${k} 时基样本量 ${N} < ${SOBOL_MIN_SAMPLES}，总调用超 ${maxCalls} 次 ML）：字段过多或预算不足，请改用 Morris 法`,
    );
  }
  return { N, totalCalls };
}

/**
 * Saltelli / Jansen 一阶 Sobol 指数估计（任务给定估计式）。
 *   V    = 全样本（yA ∪ yB，2N 点）方差；
 *   S1_i =（V − mean[(yB − yAB_i)²]/2）/ V，截断到 [0,1]（负小值归零并置噪声标记）。
 *   yABi[i] = 对 A 样本仅替换第 i 列为 B 同列后的响应向量（Jansen 一阶约定）。纯函数。
 */
export function estimateSobolS1(
  yA: number[],
  yB: number[],
  yABi: number[][],
): { s1: number[]; s1_raw: number[]; var_total: number; noise: boolean } {
  const n = Math.min(yA.length, yB.length);
  if (n < 2) throw new Error('Sobol 估计样本量不足（<2）');
  const all: number[] = [];
  for (let j = 0; j < n; j++) { all.push(yA[j], yB[j]); }
  const mean = all.reduce((s, v) => s + v, 0) / all.length;
  const varTotal = all.reduce((s, v) => s + (v - mean) * (v - mean), 0) / all.length;
  const s1Raw: number[] = [];
  const s1: number[] = [];
  let noise = false;
  for (let i = 0; i < yABi.length; i++) {
    const abi = yABi[i];
    let acc = 0, m = 0;
    for (let j = 0; j < n; j++) {
      const d = yB[j] - abi[j];
      if (isFinite(d)) { acc += d * d; m++; }
    }
    const meanSq = m > 0 ? acc / m : 0;
    const vi = varTotal - meanSq / 2;
    const raw = varTotal > 1e-12 ? vi / varTotal : 0;
    s1Raw.push(raw);
    let clamped = raw;
    if (clamped < 0) { clamped = 0; noise = true; }
    if (clamped > 1) clamped = 1;
    s1.push(clamped);
  }
  return { s1, s1_raw: s1Raw, var_total: varTotal, noise };
}
