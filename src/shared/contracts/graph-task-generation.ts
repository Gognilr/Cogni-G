import { contentSha256 } from './canonical-hash';

/** V6.2 W5：从图谱选子图生成任务的主进程契约。 */
export const GRAPH_TASK_GENERATION_CONTRACT = 'graph_task_generation.v1' as const;

export type GraphTaskGenerationStatus = 'READY' | 'BLOCKED';
export type GraphTaskGenerationClassification = 'A' | 'B' | 'C' | 'UNKNOWN';

export type GraphTaskGenerationBlockerCode =
  | 'TARGET_REQUIRED'
  | 'FILE_EVIDENCE_BATCH_CONFLICT'
  | 'ANCHOR_REQUIRED'
  | 'ANCHOR_NOT_SELECTED'
  | 'NODE_SELECTION_REQUIRED'
  | 'NODE_NOT_FOUND'
  | 'PROCESS_SCOPE_REQUIRED'
  | 'CROSS_PROCESS_SELECTION'
  | 'EVIDENCE_NOT_AUTHORIZED'
  | 'EVIDENCE_SNAPSHOT_INVALID'
  | 'EVIDENCE_PROCESS_MISMATCH'
  | 'EVIDENCE_BATCH_MISSING'
  | 'EVIDENCE_WINDOW_REQUIRED'
  | 'EVIDENCE_WINDOW_INVALID'
  | 'NO_BOUND_FIELDS'
  | 'NO_QUALIFIED_FIELDS'
  | 'REQUIRED_FIELD_NOT_QUALIFIED';

export interface GraphTaskGenerationNodeInput {
  node_id: string;
  node_type: string;
  display_name: string;
  process_code: string | null;
  linked_field_code: string | null;
}

export interface GraphTaskGenerationFieldInput {
  field_code: string;
  field_name: string;
  node_id: string;
  role: string | null;
  mapping_status: string | null;
  mapping_confidence: number | null;
  measurement_status: string | null;
  value_status: string | null;
  classification: GraphTaskGenerationClassification;
  classification_enabled: boolean;
  external_send_allowed: boolean;
  local_model_allowed: boolean;
}

export interface GraphTaskGenerationEvidenceInput {
  snapshot_id: string;
  /** Z1 ㊹：FILE_SOURCE＝文件来源证据（未关联确认生产批次），此时 production_batch_id 为空、快照状态为 BLOCKED */
  evidence_kind?: 'AUTHORITATIVE' | 'FILE_SOURCE';
  production_batch_id: string | null;
  process_code: string;
  snapshot_status: string;
  authorized: boolean;
  window_start: string;
  window_end: string;
  timezone: string;
  quality_grade: string | null;
}

export interface GraphTaskGenerationInput {
  node_ids: string[];
  anchor_node_id: string | null;
  target_summary: string;
  required_field_codes?: string[];
  nodes: GraphTaskGenerationNodeInput[];
  fields: GraphTaskGenerationFieldInput[];
  evidence: GraphTaskGenerationEvidenceInput;
}

export interface GraphTaskGenerationBlocker {
  code: GraphTaskGenerationBlockerCode;
  detail: string;
  field_codes?: string[];
  node_ids?: string[];
}

export interface GraphTaskGenerationFunnel {
  source_fields: number;
  authorized_fields: number;
  qualified_fields: number;
  task_fields: number;
  local_model_fields: number;
  cloud_included_fields: number;
  blocked_fields: number;
}

export interface GraphTaskGenerationQualityFunnel {
  observed_fields: number;
  mapped_fields: number;
  measurement_ready_fields: number;
  missing_or_degraded_fields: number;
}

export interface GraphTaskGenerationField {
  field_code: string;
  field_name: string;
  node_ids: string[];
  role: string | null;
  classification: GraphTaskGenerationClassification;
  classification_enabled: boolean;
  qualified: boolean;
  local_model_allowed: boolean;
  external_allowed: boolean;
  mapping_status: string | null;
  mapping_confidence: number | null;
  measurement_status: string | null;
  value_status: string | null;
  blocked_reason: string | null;
}

export interface GraphTaskGenerationPreview {
  contract: typeof GRAPH_TASK_GENERATION_CONTRACT;
  status: GraphTaskGenerationStatus;
  allowed: boolean;
  process_code: string | null;
  selected_node_ids: string[];
  anchor_node_id: string | null;
  evidence: GraphTaskGenerationEvidenceInput;
  target_summary: string;
  field_funnel: GraphTaskGenerationFunnel;
  quality_funnel: GraphTaskGenerationQualityFunnel;
  fields: GraphTaskGenerationField[];
  blockers: GraphTaskGenerationBlocker[];
  preview_sha256: string;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values.map(clean).filter(Boolean))].sort();
}

function addBlocker(
  blockers: GraphTaskGenerationBlocker[],
  code: GraphTaskGenerationBlockerCode,
  detail: string,
  extra: Partial<GraphTaskGenerationBlocker> = {},
): void {
  if (blockers.some(blocker => blocker.code === code && blocker.detail === detail)) return;
  blockers.push({ code, detail, ...extra });
}

function isMappingReady(value: string | null): boolean {
  return ['APPROVED', 'VALIDATED', 'VERIFIED', 'READY'].includes(clean(value).toUpperCase());
}

function isMeasurementReady(value: string | null): boolean {
  const normalized = clean(value).toUpperCase();
  return !normalized || ['ACTIVE', 'VALID', 'GOOD', 'READY', 'MEASURED'].includes(normalized);
}

function isValueReady(value: string | null): boolean {
  const normalized = clean(value).toUpperCase();
  return ['OBSERVED', 'SELECTED_BY_SOURCE_PRECEDENCE', 'VALID', 'MEASURED', 'AVAILABLE'].includes(normalized);
}

function normalizeInput(input: GraphTaskGenerationInput): {
  nodeIds: string[];
  nodes: GraphTaskGenerationNodeInput[];
  fields: GraphTaskGenerationFieldInput[];
  requiredFieldCodes: string[];
  target: string;
} {
  const nodeIds = uniqueSorted(input.node_ids);
  const nodes = [...input.nodes]
    .map(node => ({
      ...node,
      node_id: clean(node.node_id),
      process_code: clean(node.process_code) || null,
      linked_field_code: clean(node.linked_field_code) || null,
    }))
    .sort((a, b) => a.node_id.localeCompare(b.node_id));
  const fields = [...input.fields]
    .map(field => ({
      ...field,
      field_code: clean(field.field_code),
      field_name: clean(field.field_name) || clean(field.field_code),
      node_id: clean(field.node_id),
      role: clean(field.role) || null,
      mapping_status: clean(field.mapping_status) || null,
      measurement_status: clean(field.measurement_status) || null,
      value_status: clean(field.value_status) || null,
      mapping_confidence: finiteOrNull(field.mapping_confidence),
    }))
    .sort((a, b) => `${a.field_code}\u0000${a.node_id}`.localeCompare(`${b.field_code}\u0000${b.node_id}`));
  return {
    nodeIds,
    nodes,
    fields,
    requiredFieldCodes: uniqueSorted(input.required_field_codes ?? []),
    target: clean(input.target_summary),
  };
}

/** 纯函数：主进程预览和创建共用，输入顺序变化不影响结果哈希。 */
export function buildGraphTaskGenerationPreview(input: GraphTaskGenerationInput): GraphTaskGenerationPreview {
  const normalized = normalizeInput(input);
  const blockers: GraphTaskGenerationBlocker[] = [];
  const nodeById = new Map(normalized.nodes.map(node => [node.node_id, node]));
  const selectedNodes = normalized.nodeIds.map(nodeId => nodeById.get(nodeId)).filter((node): node is GraphTaskGenerationNodeInput => Boolean(node));

  if (!normalized.target) addBlocker(blockers, 'TARGET_REQUIRED', '必须填写任务目标');
  if (normalized.nodeIds.length === 0) addBlocker(blockers, 'NODE_SELECTION_REQUIRED', '至少选择一个图谱节点');
  if (!clean(input.anchor_node_id)) addBlocker(blockers, 'ANCHOR_REQUIRED', '必须指定问题锚点');
  else if (!normalized.nodeIds.includes(clean(input.anchor_node_id))) addBlocker(blockers, 'ANCHOR_NOT_SELECTED', '问题锚点必须属于所选子图', { node_ids: [clean(input.anchor_node_id)] });
  if (selectedNodes.length !== normalized.nodeIds.length) {
    addBlocker(blockers, 'NODE_NOT_FOUND', '所选节点存在缺失或重复，拒绝按部分节点生成任务', {
      node_ids: normalized.nodeIds.filter(nodeId => !nodeById.has(nodeId)),
    });
  }

  const selectedProcessCodes = uniqueSorted(selectedNodes.map(node => node.process_code ?? ''));
  if (selectedProcessCodes.length === 0) addBlocker(blockers, 'PROCESS_SCOPE_REQUIRED', '所选节点没有确定的工艺作用域');
  if (selectedProcessCodes.length > 1) addBlocker(blockers, 'CROSS_PROCESS_SELECTION', '所选子图跨越多个工艺，不能装配到一个任务', { node_ids: selectedNodes.map(node => node.node_id) });
  const processCode = selectedProcessCodes.length === 1 ? selectedProcessCodes[0] : null;

  const evidence = {
    ...input.evidence,
    snapshot_id: clean(input.evidence?.snapshot_id),
    production_batch_id: clean(input.evidence?.production_batch_id),
    process_code: clean(input.evidence?.process_code),
    snapshot_status: clean(input.evidence?.snapshot_status).toUpperCase(),
    window_start: clean(input.evidence?.window_start),
    window_end: clean(input.evidence?.window_end),
    timezone: clean(input.evidence?.timezone) || 'UTC',
    quality_grade: clean(input.evidence?.quality_grade) || null,
  };
  const fileEvidence = input.evidence?.evidence_kind === 'FILE_SOURCE';
  if (!evidence.authorized) addBlocker(blockers, 'EVIDENCE_NOT_AUTHORIZED', fileEvidence ? '当前账号没有该任务证据的读取授权' : '当前账号没有该生产批次的读取/执行授权');
  if (fileEvidence) {
    // 文件来源证据：恒 BLOCKED（未关联确认生产批次），不得带批次；新任务按所选窗从历史库回填并冻结自己的文件来源快照
    if (!evidence.snapshot_id || evidence.snapshot_status !== 'BLOCKED') addBlocker(blockers, 'EVIDENCE_SNAPSHOT_INVALID', '文件来源证据快照缺失或状态异常');
    if (evidence.production_batch_id) addBlocker(blockers, 'FILE_EVIDENCE_BATCH_CONFLICT', '文件来源证据不得携带生产批次');
  } else {
    if (!evidence.snapshot_id || evidence.snapshot_status !== 'VALID') addBlocker(blockers, 'EVIDENCE_SNAPSHOT_INVALID', '权威证据快照缺失、未发布或已失效');
    if (!evidence.production_batch_id) addBlocker(blockers, 'EVIDENCE_BATCH_MISSING', '权威证据快照没有绑定生产批次');
  }
  if (processCode && evidence.process_code !== processCode) addBlocker(blockers, 'EVIDENCE_PROCESS_MISMATCH', '子图工艺与证据快照工艺不一致');
  if (!evidence.window_start || !evidence.window_end) addBlocker(blockers, 'EVIDENCE_WINDOW_REQUIRED', '必须选择证据时间窗');
  const start = Date.parse(evidence.window_start);
  const end = Date.parse(evidence.window_end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) addBlocker(blockers, 'EVIDENCE_WINDOW_INVALID', '证据时间窗不是有效的正向区间');

  const fieldByCode = new Map<string, GraphTaskGenerationFieldInput[]>();
  for (const field of normalized.fields) {
    if (!normalized.nodeIds.includes(field.node_id) || !field.field_code) continue;
    const list = fieldByCode.get(field.field_code) ?? [];
    list.push(field);
    fieldByCode.set(field.field_code, list);
  }
  if (fieldByCode.size === 0) addBlocker(blockers, 'NO_BOUND_FIELDS', '所选子图没有绑定测点字段');

  const fields: GraphTaskGenerationField[] = [...fieldByCode.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([fieldCode, rows]) => {
    const preferred = [...rows].sort((a, b) => Number(b.local_model_allowed) - Number(a.local_model_allowed) || a.node_id.localeCompare(b.node_id))[0];
    const qualified = preferred.classification_enabled
      && preferred.classification !== 'UNKNOWN'
      && isMappingReady(preferred.mapping_status)
      && isMeasurementReady(preferred.measurement_status)
      && isValueReady(preferred.value_status);
    const externalAllowed = qualified && preferred.external_send_allowed && preferred.classification !== 'C';
    return {
      field_code: fieldCode,
      field_name: preferred.field_name,
      node_ids: uniqueSorted(rows.map(row => row.node_id)),
      role: preferred.role,
      classification: preferred.classification,
      classification_enabled: preferred.classification_enabled,
      qualified,
      local_model_allowed: qualified && preferred.local_model_allowed,
      external_allowed: externalAllowed,
      mapping_status: preferred.mapping_status,
      mapping_confidence: preferred.mapping_confidence,
      measurement_status: preferred.measurement_status,
      value_status: preferred.value_status,
      blocked_reason: qualified ? null : (!preferred.classification_enabled ? 'CLASSIFICATION_DISABLED' : preferred.classification === 'UNKNOWN' ? 'CLASSIFICATION_MISSING' : !isMappingReady(preferred.mapping_status) ? 'MAPPING_NOT_READY' : !isValueReady(preferred.value_status) ? 'VALUE_NOT_OBSERVED' : 'MEASUREMENT_NOT_READY'),
    };
  });
  const qualified = fields.filter(field => field.qualified);
  if (fieldByCode.size > 0 && qualified.length === 0) addBlocker(blockers, 'NO_QUALIFIED_FIELDS', '所选字段没有同时通过分级、映射、计量和观测质量门');
  const missingRequired = normalized.requiredFieldCodes.filter(code => !fields.some(field => field.field_code === code && field.qualified));
  if (missingRequired.length > 0) addBlocker(blockers, 'REQUIRED_FIELD_NOT_QUALIFIED', '关键字段未通过质量门，拒绝生成不完整任务', { field_codes: missingRequired });

  const fieldFunnel: GraphTaskGenerationFunnel = {
    source_fields: fields.length,
    authorized_fields: fields.filter(field => field.classification !== 'UNKNOWN' && field.classification_enabled).length,
    qualified_fields: qualified.length,
    task_fields: qualified.length,
    local_model_fields: qualified.filter(field => field.local_model_allowed).length,
    cloud_included_fields: qualified.filter(field => field.external_allowed).length,
    blocked_fields: fields.filter(field => !field.qualified).length,
  };
  const qualityFunnel: GraphTaskGenerationQualityFunnel = {
    observed_fields: fields.filter(field => isValueReady(field.value_status)).length,
    mapped_fields: fields.filter(field => isMappingReady(field.mapping_status)).length,
    measurement_ready_fields: fields.filter(field => isMeasurementReady(field.measurement_status)).length,
    missing_or_degraded_fields: fields.filter(field => !field.qualified).length,
  };
  const status: GraphTaskGenerationStatus = blockers.length === 0 ? 'READY' : 'BLOCKED';
  const base = {
    contract: GRAPH_TASK_GENERATION_CONTRACT,
    status,
    allowed: status === 'READY',
    process_code: processCode,
    selected_node_ids: normalized.nodeIds,
    anchor_node_id: clean(input.anchor_node_id) || null,
    evidence,
    target_summary: normalized.target,
    field_funnel: fieldFunnel,
    quality_funnel: qualityFunnel,
    fields,
    blockers,
  } satisfies Omit<GraphTaskGenerationPreview, 'preview_sha256'>;
  return { ...base, preview_sha256: contentSha256(base) };
}

export function graphTaskGenerationSha256(preview: GraphTaskGenerationPreview): string {
  return contentSha256({ ...preview, preview_sha256: undefined });
}
