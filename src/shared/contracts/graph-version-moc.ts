/**
 * V6.2 W6 · 图谱版本差异、MOC 复核与替代契约。
 *
 * 这是纯契约/纯函数层：不读库、不写库、不恢复已退役的 graph_snapshots/moc_requests
 * 中心。真实版本锚由 G3 的 GRAPH_REVISION 工件提供，配置变更集负责草稿、影响预览、
 * 四眼复核和原子发布；本文件只冻结差异和发布判定的确定性语义。
 */
import { canonicalJson, contentSha256 } from './canonical-hash';

export const GRAPH_VERSION_MOC_CONTRACT = 'graph_version_moc.v1' as const;
export const GRAPH_REVISION_CONTENT_CONTRACT = 'graph_revision.v1' as const;

export type GraphMocPhase = 'DRAFT' | 'REVIEW' | 'SHADOW' | 'PUBLISH';
export type GraphMocStatus = 'DRAFT' | 'REVIEW_REQUIRED' | 'SHADOW_ONLY' | 'PUBLISHABLE' | 'BLOCKED';
export type GraphMocGateState = 'PASS' | 'FAIL' | 'NOT_RUN';
export type ExternalMocStatus = 'NOT_REQUIRED' | 'PENDING' | 'APPROVED' | 'REJECTED';
export type GraphChangeStatus = 'ADDED' | 'REMOVED' | 'CHANGED';

export interface GraphRevisionNode {
  node_id: string;
  node_type: string;
  node_code: string | null;
  display_name: string;
  unit: string | null;
  linked_field_code: string | null;
  equipment_class: string | null;
  parent_area_code: string | null;
  physical_constraints_json: string | null;
  class_attrs_json: string | null;
}

export interface GraphRevisionEdge {
  edge_id: string;
  from_node: string;
  to_node: string;
  edge_type: string;
  from_port: string | null;
  to_port: string | null;
  medium: string | null;
  flow_quantity: number | null;
  flow_unit: string | null;
  linked_flow_field_code: string | null;
  is_feedback_loop: number;
}

export interface GraphRevisionFieldBinding {
  node_id: string;
  field_code: string;
  sort_order: number;
  is_external_send: number;
}

export interface GraphRevisionDefinition {
  process_code: string;
  nodes: readonly GraphRevisionNode[];
  edges: readonly GraphRevisionEdge[];
  field_bindings: readonly GraphRevisionFieldBinding[];
}

export interface GraphRevisionVersion extends GraphRevisionDefinition {
  revision_id: string;
  graph_sha256: string;
  author_user_id: number;
}

export interface GraphChange<T> {
  key: string;
  status: GraphChangeStatus;
  before: T | null;
  after: T | null;
}

export interface GraphVersionDiff {
  contract: typeof GRAPH_VERSION_MOC_CONTRACT;
  base_revision_id: string;
  candidate_revision_id: string;
  process_code: string;
  nodes: GraphChange<GraphRevisionNode>[];
  edges: GraphChange<GraphRevisionEdge>[];
  field_bindings: GraphChange<GraphRevisionFieldBinding>[];
  summary: {
    node_added: number;
    node_removed: number;
    node_changed: number;
    edge_added: number;
    edge_removed: number;
    edge_changed: number;
    field_binding_added: number;
    field_binding_removed: number;
    field_binding_changed: number;
  };
  diff_sha256: string;
}

export interface GraphVersionMocReviewInput {
  base: GraphRevisionVersion;
  candidate: GraphRevisionVersion;
  phase: GraphMocPhase;
  physical_recheck: GraphMocGateState;
  rule_recheck: GraphMocGateState;
  model_recheck: GraphMocGateState;
  independent_review: GraphMocGateState;
  author_user_id: number;
  reviewer_user_id: number | null;
  external_moc_status: ExternalMocStatus;
  external_moc_ref: string | null;
  historical_task_reference: string | null;
}

export interface GraphVersionMocBlocker {
  code:
    | 'PROCESS_SCOPE_MISMATCH'
    | 'REVISION_ID_NOT_DISTINCT'
    | 'GRAPH_HASH_INVALID'
    | 'PHYSICAL_RECHECK_FAILED'
    | 'RULE_RECHECK_FAILED'
    | 'MODEL_RECHECK_FAILED'
    | 'INDEPENDENT_REVIEW_FAILED'
    | 'INDEPENDENT_REVIEW_REQUIRED'
    | 'REVIEWER_EQUALS_AUTHOR'
    | 'REVIEWER_REQUIRED'
    | 'EXTERNAL_MOC_REJECTED'
    | 'EXTERNAL_MOC_REFERENCE_REQUIRED'
    | 'EXTERNAL_MOC_PENDING_PUBLISH_BLOCKED'
    | 'PHYSICAL_RECHECK_REQUIRED'
    | 'RULE_RECHECK_REQUIRED'
    | 'MODEL_RECHECK_REQUIRED';
  message: string;
}

export interface GraphVersionMocDecision {
  contract: typeof GRAPH_VERSION_MOC_CONTRACT;
  status: GraphMocStatus;
  publish_allowed: boolean;
  shadow_allowed: boolean;
  blockers: GraphVersionMocBlocker[];
  diff: GraphVersionDiff;
  historical_task_reference: string;
  supersedes_revision_id: string | null;
  decision_sha256: string;
}

export interface GraphVersionSupersedeDecision {
  contract: typeof GRAPH_VERSION_MOC_CONTRACT;
  status: 'PUBLISHABLE';
  candidate_revision_id: string;
  supersedes_revision_id: string;
  historical_task_reference: string;
  decision_sha256: string;
}

export class GraphVersionMocError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'GraphVersionMocError';
    this.code = code;
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new GraphVersionMocError('W6_INVALID_REVISION', `${label} 不能为空`);
  return value.trim();
}

function nullableText(value: unknown): string | null {
  return value == null || value === '' ? null : String(value);
}

function finiteOrNull(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new GraphVersionMocError('W6_INVALID_REVISION', '图谱版本包含非有限数值');
  return n;
}

function int(value: unknown, label: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new GraphVersionMocError('W6_INVALID_REVISION', `${label} 必须是非负整数`);
  return n;
}

function hash(value: unknown, label: string): string {
  const v = text(value, label).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(v)) throw new GraphVersionMocError('GRAPH_HASH_INVALID', `${label} 必须是 64 位 sha256 十六进制摘要`);
  return v;
}

function normalizeNode(value: GraphRevisionNode): GraphRevisionNode {
  return {
    node_id: text(value?.node_id, 'node_id'),
    node_type: text(value?.node_type, 'node_type'),
    node_code: nullableText(value?.node_code),
    display_name: text(value?.display_name, 'display_name'),
    unit: nullableText(value?.unit),
    linked_field_code: nullableText(value?.linked_field_code),
    equipment_class: nullableText(value?.equipment_class),
    parent_area_code: nullableText(value?.parent_area_code),
    physical_constraints_json: nullableText(value?.physical_constraints_json),
    class_attrs_json: nullableText(value?.class_attrs_json),
  };
}

function normalizeEdge(value: GraphRevisionEdge): GraphRevisionEdge {
  return {
    edge_id: text(value?.edge_id, 'edge_id'),
    from_node: text(value?.from_node, 'from_node'),
    to_node: text(value?.to_node, 'to_node'),
    edge_type: text(value?.edge_type, 'edge_type'),
    from_port: nullableText(value?.from_port),
    to_port: nullableText(value?.to_port),
    medium: nullableText(value?.medium),
    flow_quantity: finiteOrNull(value?.flow_quantity),
    flow_unit: nullableText(value?.flow_unit),
    linked_flow_field_code: nullableText(value?.linked_flow_field_code),
    is_feedback_loop: int(value?.is_feedback_loop, 'is_feedback_loop'),
  };
}

function normalizeBinding(value: GraphRevisionFieldBinding): GraphRevisionFieldBinding {
  return {
    node_id: text(value?.node_id, 'binding.node_id'),
    field_code: text(value?.field_code, 'binding.field_code'),
    sort_order: int(value?.sort_order, 'binding.sort_order'),
    is_external_send: int(value?.is_external_send, 'binding.is_external_send'),
  };
}

function sortedUnique<T>(rows: readonly T[], keyOf: (value: T) => string, label: string): T[] {
  const out = rows.map(value => value);
  const keys = new Set<string>();
  for (const value of out) {
    const key = keyOf(value);
    if (keys.has(key)) throw new GraphVersionMocError('W6_DUPLICATE_KEY', `${label} 存在重复键 ${key}`);
    keys.add(key);
  }
  return out.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

export function canonicalGraphRevisionContent(definition: GraphRevisionDefinition): Record<string, unknown> {
  const processCode = text(definition?.process_code, 'process_code');
  const nodes = sortedUnique((definition.nodes ?? []).map(normalizeNode), value => value.node_id, 'nodes');
  const edges = sortedUnique((definition.edges ?? []).map(normalizeEdge), value => value.edge_id, 'edges');
  const fieldBindings = [...(definition.field_bindings ?? [])].map(normalizeBinding)
    .sort((a, b) => `${a.node_id}|${a.field_code}|${a.sort_order}`.localeCompare(`${b.node_id}|${b.field_code}|${b.sort_order}`));
  const bindingKeys = new Set<string>();
  for (const binding of fieldBindings) {
    const key = `${binding.node_id}|${binding.field_code}|${binding.sort_order}`;
    if (bindingKeys.has(key)) throw new GraphVersionMocError('W6_DUPLICATE_KEY', `field_bindings 存在重复键 ${key}`);
    bindingKeys.add(key);
  }
  return {
    contract: GRAPH_REVISION_CONTENT_CONTRACT,
    process_code: processCode,
    nodes,
    edges,
    field_bindings: fieldBindings,
  };
}

export function graphRevisionSha256(definition: GraphRevisionDefinition): string {
  return contentSha256(canonicalGraphRevisionContent(definition));
}

function normalizeVersion(value: GraphRevisionVersion): GraphRevisionVersion {
  const content = canonicalGraphRevisionContent(value);
  const graphSha = hash(value?.graph_sha256, 'graph_sha256');
  const computed = contentSha256(content);
  if (graphSha !== computed) throw new GraphVersionMocError('GRAPH_HASH_INVALID', 'graph_sha256 与图谱规范化内容不一致');
  return {
    revision_id: text(value?.revision_id, 'revision_id'),
    process_code: String(content.process_code),
    graph_sha256: graphSha,
    author_user_id: int(value?.author_user_id, 'author_user_id'),
    nodes: content.nodes as GraphRevisionNode[],
    edges: content.edges as GraphRevisionEdge[],
    field_bindings: content.field_bindings as GraphRevisionFieldBinding[],
  };
}

function changes<T>(base: readonly T[], candidate: readonly T[], keyOf: (value: T) => string): GraphChange<T>[] {
  const a = new Map(base.map(value => [keyOf(value), value]));
  const b = new Map(candidate.map(value => [keyOf(value), value]));
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x.localeCompare(y));
  const out: GraphChange<T>[] = [];
  for (const key of keys) {
    const before = a.get(key) ?? null;
    const after = b.get(key) ?? null;
    if (!before) { out.push({ key, status: 'ADDED', before: null, after }); continue; }
    if (!after) { out.push({ key, status: 'REMOVED', before, after: null }); continue; }
    if (canonicalJson(before) !== canonicalJson(after)) out.push({ key, status: 'CHANGED', before, after });
  }
  return out;
}

export function diffGraphVersions(baseInput: GraphRevisionVersion, candidateInput: GraphRevisionVersion): GraphVersionDiff {
  const base = normalizeVersion(baseInput);
  const candidate = normalizeVersion(candidateInput);
  if (base.process_code !== candidate.process_code) {
    throw new GraphVersionMocError('PROCESS_SCOPE_MISMATCH', 'base 与 candidate 不属于同一工艺作用域');
  }
  const nodes = changes(base.nodes, candidate.nodes, value => value.node_id);
  const edges = changes(base.edges, candidate.edges, value => value.edge_id);
  const fieldBindings = changes(base.field_bindings, candidate.field_bindings, value => `${value.node_id}|${value.field_code}|${value.sort_order}`);
  const summary = {
    node_added: nodes.filter(item => item.status === 'ADDED').length,
    node_removed: nodes.filter(item => item.status === 'REMOVED').length,
    node_changed: nodes.filter(item => item.status === 'CHANGED').length,
    edge_added: edges.filter(item => item.status === 'ADDED').length,
    edge_removed: edges.filter(item => item.status === 'REMOVED').length,
    edge_changed: edges.filter(item => item.status === 'CHANGED').length,
    field_binding_added: fieldBindings.filter(item => item.status === 'ADDED').length,
    field_binding_removed: fieldBindings.filter(item => item.status === 'REMOVED').length,
    field_binding_changed: fieldBindings.filter(item => item.status === 'CHANGED').length,
  };
  const payload = { contract: GRAPH_VERSION_MOC_CONTRACT, base_revision_id: base.revision_id, candidate_revision_id: candidate.revision_id, process_code: base.process_code, nodes, edges, field_bindings: fieldBindings, summary };
  return { ...payload, diff_sha256: contentSha256(payload) };
}

function emptyDiff(base: GraphRevisionVersion, candidate: GraphRevisionVersion): GraphVersionDiff {
  const payload = {
    contract: GRAPH_VERSION_MOC_CONTRACT as typeof GRAPH_VERSION_MOC_CONTRACT,
    base_revision_id: base.revision_id,
    candidate_revision_id: candidate.revision_id,
    process_code: base.process_code,
    nodes: [] as GraphChange<GraphRevisionNode>[],
    edges: [] as GraphChange<GraphRevisionEdge>[],
    field_bindings: [] as GraphChange<GraphRevisionFieldBinding>[],
    summary: {
      node_added: 0, node_removed: 0, node_changed: 0,
      edge_added: 0, edge_removed: 0, edge_changed: 0,
      field_binding_added: 0, field_binding_removed: 0, field_binding_changed: 0,
    },
  };
  return { ...payload, diff_sha256: contentSha256(payload) };
}

function blocker(code: GraphVersionMocBlocker['code'], message: string): GraphVersionMocBlocker {
  return { code, message };
}

export function evaluateGraphVersionMoc(input: GraphVersionMocReviewInput): GraphVersionMocDecision {
  const base = normalizeVersion(input.base);
  const candidate = normalizeVersion(input.candidate);
  let diff: GraphVersionDiff;
  try {
    diff = diffGraphVersions(base, candidate);
  } catch (error) {
    if ((error as GraphVersionMocError).code !== 'PROCESS_SCOPE_MISMATCH') throw error;
    diff = emptyDiff(base, candidate);
  }
  const blockers: GraphVersionMocBlocker[] = [];
  if (base.process_code !== candidate.process_code) blockers.push(blocker('PROCESS_SCOPE_MISMATCH', '候选版本不得跨工艺替代基线版本'));
  if (base.revision_id === candidate.revision_id) blockers.push(blocker('REVISION_ID_NOT_DISTINCT', '候选版本必须拥有不同 revision_id'));
  if (input.external_moc_status !== 'NOT_REQUIRED'
    && (typeof input.external_moc_ref !== 'string' || !input.external_moc_ref.trim())) {
    blockers.push(blocker('EXTERNAL_MOC_REFERENCE_REQUIRED', '外部 MOC 状态必须绑定外部复核引用'));
  }
  if (input.external_moc_status === 'REJECTED') blockers.push(blocker('EXTERNAL_MOC_REJECTED', '外部 MOC 已否决，禁止发布'));

  const checks: Array<[GraphMocGateState, GraphVersionMocBlocker['code'], GraphVersionMocBlocker['code'], string]> = [
    [input.physical_recheck, 'PHYSICAL_RECHECK_FAILED', 'PHYSICAL_RECHECK_REQUIRED', '物理/量纲重检'],
    [input.rule_recheck, 'RULE_RECHECK_FAILED', 'RULE_RECHECK_REQUIRED', '规则重检'],
    [input.model_recheck, 'MODEL_RECHECK_FAILED', 'MODEL_RECHECK_REQUIRED', '模型影响重检'],
  ];
  for (const [state, failed, missing, label] of checks) {
    if (state === 'FAIL') blockers.push(blocker(failed, `${label}失败`));
    if (state === 'NOT_RUN') blockers.push(blocker(missing, `${label}尚未完成`));
  }
  if (input.independent_review === 'FAIL') blockers.push(blocker('INDEPENDENT_REVIEW_FAILED', '独立复核失败'));
  if (input.phase !== 'DRAFT' && input.independent_review === 'NOT_RUN') blockers.push(blocker('INDEPENDENT_REVIEW_REQUIRED', '发布前必须有独立复核'));
  if (input.phase === 'PUBLISH' && input.reviewer_user_id == null) blockers.push(blocker('REVIEWER_REQUIRED', '发布必须指定独立复核人'));
  if (input.reviewer_user_id != null && input.reviewer_user_id === input.author_user_id) blockers.push(blocker('REVIEWER_EQUALS_AUTHOR', '作者不得兼任独立复核人'));
  if (input.external_moc_status === 'PENDING' && input.phase === 'PUBLISH') blockers.push(blocker('EXTERNAL_MOC_PENDING_PUBLISH_BLOCKED', '外部 MOC 待定时只能离线/影子运行，不得发布'));

  const structural = blockers.some(item => ['PROCESS_SCOPE_MISMATCH', 'REVISION_ID_NOT_DISTINCT', 'GRAPH_HASH_INVALID', 'EXTERNAL_MOC_REJECTED', 'REVIEWER_EQUALS_AUTHOR'].includes(item.code));
  const technicalPass = input.physical_recheck === 'PASS' && input.rule_recheck === 'PASS' && input.model_recheck === 'PASS';
  const reviewPass = input.independent_review === 'PASS' && input.reviewer_user_id != null && input.reviewer_user_id !== input.author_user_id;
  const externalPublishPass = input.external_moc_status === 'NOT_REQUIRED' || input.external_moc_status === 'APPROVED';
  let status: GraphMocStatus = 'REVIEW_REQUIRED';
  let shadowAllowed = false;
  let publishAllowed = false;
  if (structural) status = 'BLOCKED';
  else if (input.phase === 'DRAFT') status = 'DRAFT';
  else if (!technicalPass) status = blockers.some(item => item.code.endsWith('_FAILED')) ? 'BLOCKED' : 'REVIEW_REQUIRED';
  else if (input.external_moc_status === 'PENDING') { status = 'SHADOW_ONLY'; shadowAllowed = true; }
  else if (input.phase === 'SHADOW' && !reviewPass) { status = 'SHADOW_ONLY'; shadowAllowed = true; }
  else if (!reviewPass || !externalPublishPass) status = blockers.some(item => item.code.endsWith('_FAILED')) ? 'BLOCKED' : 'REVIEW_REQUIRED';
  else { status = 'PUBLISHABLE'; publishAllowed = true; }

  if (status === 'SHADOW_ONLY' && !technicalPass) { status = 'REVIEW_REQUIRED'; shadowAllowed = false; }
  const historical = typeof input.historical_task_reference === 'string' && input.historical_task_reference.trim()
    ? input.historical_task_reference.trim()
    : `original_graph_revision:${base.revision_id}`;
  const decisionPayload = { contract: GRAPH_VERSION_MOC_CONTRACT, status, publish_allowed: publishAllowed, shadow_allowed: shadowAllowed, blockers, diff, historical_task_reference: historical, supersedes_revision_id: publishAllowed ? base.revision_id : null };
  return { ...decisionPayload, decision_sha256: contentSha256(decisionPayload) };
}

export function buildGraphVersionSupersedeDecision(decision: GraphVersionMocDecision): GraphVersionSupersedeDecision {
  if (!decision.publish_allowed || decision.status !== 'PUBLISHABLE' || !decision.supersedes_revision_id) {
    throw new GraphVersionMocError('W6_PUBLISH_BLOCKED', '当前 MOC 复核结果不可发布或替代旧版本');
  }
  const payload = {
    contract: GRAPH_VERSION_MOC_CONTRACT,
    status: 'PUBLISHABLE' as const,
    candidate_revision_id: decision.diff.candidate_revision_id,
    supersedes_revision_id: decision.supersedes_revision_id,
    historical_task_reference: decision.historical_task_reference,
  };
  return { ...payload, decision_sha256: contentSha256(payload) };
}
