/**
 * V6.2 C2：从 C1 不可变快照编译唯一 CanonicalContextIR，并从 IR 派生受控投影。
 *
 * 这里故意不读当前活图谱、当前字段字典或当前任务上下文：历史重放必须只依赖
 * 快照里钉住的四个根工件。旧的六层上下文包仍由旧消费者使用，C2 先提供只读双跑
 * 能力，待 C3/C4 完成后再切换外发与检索消费者。
 */

import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { GLOBAL_SCOPE_KEY, type ArtifactKind } from '../shared/contracts/artifact-version';
import {
  artifactVersionService,
} from './artifact-version-service';
import {
  canonicalJson,
  contentSha256,
} from '../shared/contracts/canonical-hash';
import {
  PRODUCTION_EVIDENCE_SNAPSHOT_CONTRACT,
  productionEvidenceSnapshotSha256,
  type ProductionEvidenceSnapshotContentV2,
  type SnapshotEventV2,
  type SnapshotFactV2,
} from '../shared/contracts/production-evidence-snapshot-v2';
import {
  CANONICAL_CONTEXT_IR_CONTRACT,
  CONTEXT_COMPILER_VERSION,
  GRAPH_PROJECTION_CONTRACT,
  CONTEXT_PROFILES,
  type CanonicalContextFact,
  type CanonicalContextIR,
  type CanonicalContextProvenance,
  type CanonicalGraphBinding,
  type CanonicalGraphEdge,
  type CanonicalGraphNode,
  type CanonicalSemanticField,
  type ContextProfile,
  type ContextProjectionBudget,
  type ProjectionExcludedItem,
  type ProjectionIncludedItem,
  type ProjectionEnvelope,
} from '../shared/contracts/canonical-context-ir';

export interface BuildCanonicalContextInput {
  snapshotId: string;
  processCode: string;
  batchId?: string | null;
}

export interface ProjectCanonicalContextOptions {
  budget?: Partial<ContextProjectionBudget>;
  anchorNodeId?: string | null;
}

export const DEFAULT_CONTEXT_PROJECTION_BUDGET: ContextProjectionBudget = {
  max_nodes: 5000,
  max_edges: 10000,
  max_fields: 10000,
  max_facts: 10000,
  max_events: 5000,
  max_bytes: 2_000_000,
  max_tokens: 500_000,
};

type JsonRecord = Record<string, unknown>;
type ArtifactContent = { row: { artifact_uid: string; kind: ArtifactKind; scope_key: string; content_sha256: string; content_json: string | null; status: string; business_ref: string | null }; content: JsonRecord };

export class GraphProjectionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'GraphProjectionError';
    this.code = code;
  }
}

function record(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GraphProjectionError('C2_JSON_OBJECT_REQUIRED', `${label} 必须是 JSON 对象`);
  }
  return value as JsonRecord;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function requiredText(value: unknown, label: string): string {
  const output = text(value);
  if (!output) throw new GraphProjectionError('C2_REQUIRED_FIELD_MISSING', `${label} 不能为空`);
  return output;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function integer(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback;
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseObject(value: unknown): JsonRecord | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as JsonRecord;
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonRecord : null;
  } catch {
    return null;
  }
}

function stableSort<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort((left, right) => compareText(key(left), key(right)));
}

export function normalizeContextProjectionBudget(input?: Partial<ContextProjectionBudget>): ContextProjectionBudget {
  const source = input ?? {};
  const result = { ...DEFAULT_CONTEXT_PROJECTION_BUDGET };
  for (const key of Object.keys(result) as Array<keyof ContextProjectionBudget>) {
    const value = source[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new GraphProjectionError('C2_BUDGET_INVALID', `${key} 必须是正安全整数`);
    }
    result[key] = value;
  }
  return result;
}

function requireHash(value: unknown, label: string): string {
  const output = text(value);
  if (!output || !/^[0-9a-f]{64}$/.test(output)) {
    throw new GraphProjectionError('C2_HASH_INVALID', `${label} 不是 64 位十六进制摘要`);
  }
  return output;
}

function readArtifact(
  db: Database.Database,
  uid: unknown,
  kind: ArtifactKind,
  expectedSha: unknown,
  label: string,
): ArtifactContent {
  const artifactUid = requiredText(uid, `${label}.artifact_uid`);
  const row = artifactVersionService.get(artifactUid, db);
  if (!row) throw new GraphProjectionError('C2_ARTIFACT_NOT_FOUND', `${label} 工件不存在：${artifactUid}`);
  if (row.kind !== kind) throw new GraphProjectionError('C2_ARTIFACT_KIND_MISMATCH', `${label} 不是 ${kind}`);
  if (row.status === 'STALE' || row.status === 'REVOKED') {
    throw new GraphProjectionError('C2_ARTIFACT_INVALID', `${label} 工件状态 ${row.status} 不可用于重放`);
  }
  const expected = requireHash(expectedSha, `${label}.sha256`);
  if (row.content_sha256 !== expected) {
    throw new GraphProjectionError('C2_ARTIFACT_HASH_MISMATCH', `${label} 行摘要与快照锚不一致`);
  }
  if (row.content_json === null) {
    throw new GraphProjectionError('C2_ARTIFACT_CONTENT_MISSING', `${label} 没有可重放的 content_json`);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(row.content_json); }
  catch { throw new GraphProjectionError('C2_ARTIFACT_CONTENT_INVALID', `${label} content_json 不是合法 JSON`); }
  if (contentSha256(parsed) !== row.content_sha256) {
    throw new GraphProjectionError('C2_ARTIFACT_CONTENT_HASH_MISMATCH', `${label} 内容与登记摘要不一致`);
  }
  return {
    row: {
      artifact_uid: row.artifact_uid,
      kind: row.kind,
      scope_key: row.scope_key,
      content_sha256: row.content_sha256,
      content_json: row.content_json,
      status: row.status,
      business_ref: row.business_ref,
    },
    content: record(parsed, `${label}.content`),
  };
}

function normalizeSnapshotFact(raw: unknown, label: string): SnapshotFactV2 {
  const source = record(raw, label);
  const value = source.value;
  if (!(value === null || typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value)))) {
    throw new GraphProjectionError('C2_FACT_INVALID', `${label}.value 不是可重放的 JSON 标量`);
  }
  return {
    field_code: requiredText(source.field_code, `${label}.field_code`),
    value: value as SnapshotFactV2['value'],
    unit: text(source.unit),
    observed_at: text(source.observed_at),
    effective_at: text(source.effective_at),
    quality_code: text(source.quality_code),
    quality_grade: requiredText(source.quality_grade, `${label}.quality_grade`),
    verification_status: requiredText(source.verification_status, `${label}.verification_status`),
    lineage_id: requiredText(source.lineage_id, `${label}.lineage_id`),
  };
}

function normalizeEvent(raw: unknown, label: string): SnapshotEventV2 {
  const source = record(raw, label);
  return {
    event_id: requiredText(source.event_id, `${label}.event_id`),
    type: requiredText(source.type, `${label}.type`),
    start: requiredText(source.start, `${label}.start`),
    end: text(source.end),
    severity: requiredText(source.severity, `${label}.severity`),
    source: requiredText(source.source, `${label}.source`),
  };
}

function normalizeSemantic(raw: unknown, label: string): CanonicalSemanticField {
  const source = record(raw, label);
  return {
    field_code: requiredText(source.field_code, `${label}.field_code`),
    semantic_id: text(source.semantic_id),
    semantic_revision: finiteNumber(source.semantic_revision),
    quantity_kind: text(source.quantity_kind),
    canonical_unit: text(source.canonical_unit) ?? text(source.unit),
    value_semantics: text(source.value_semantics),
    instrument_role: text(source.instrument_role),
    decision_role: text(source.decision_role),
    mapping_status: text(source.mapping_status),
    mapping_confidence: finiteNumber(source.mapping_confidence),
    sensitivity_level: text(source.sensitivity_level),
  };
}

function normalizeNode(raw: unknown, label: string): CanonicalGraphNode {
  const source = record(raw, label);
  return {
    node_id: requiredText(source.node_id, `${label}.node_id`),
    node_type: requiredText(source.node_type, `${label}.node_type`),
    display_name: text(source.display_name),
    node_code: text(source.node_code),
    parent_area_code: text(source.parent_area_code),
    parent_stage_code: text(source.parent_stage_code),
    unit: text(source.unit),
    linked_field_code: text(source.linked_field_code),
    physical_constraints: parseObject(source.physical_constraints_json) ?? parseObject(source.physical_constraints),
  };
}

function normalizeEdge(raw: unknown, label: string): CanonicalGraphEdge {
  const source = record(raw, label);
  return {
    edge_id: requiredText(source.edge_id, `${label}.edge_id`),
    from_node: requiredText(source.from_node, `${label}.from_node`),
    to_node: requiredText(source.to_node, `${label}.to_node`),
    edge_type: requiredText(source.edge_type, `${label}.edge_type`),
    medium: text(source.medium),
    flow_quantity: finiteNumber(source.flow_quantity),
    flow_unit: text(source.flow_unit),
    linked_flow_field_code: text(source.linked_flow_field_code),
    is_feedback_loop: bool(source.is_feedback_loop),
  };
}

function normalizeBinding(raw: unknown, label: string): CanonicalGraphBinding {
  const source = record(raw, label);
  return {
    node_id: requiredText(source.node_id, `${label}.node_id`),
    field_code: requiredText(source.field_code, `${label}.field_code`),
    sort_order: integer(source.sort_order, 0),
    is_external_send: bool(source.is_external_send),
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function aliases(profile: ContextProfile, kind: string, id: string, snapshotHash: string): string {
  if (profile !== 'OUTBOUND_LLM') return id;
  return `${kind.toLowerCase()}_${contentSha256({ id, kind, snapshot: snapshotHash }).slice(0, 12)}`;
}

function safeItem(profile: ContextProfile, item: ProjectionIncludedItem, snapshotHash: string): ProjectionIncludedItem {
  return { kind: item.kind, id: aliases(profile, item.kind, item.id, snapshotHash) };
}

function safeExcluded(profile: ContextProfile, item: ProjectionExcludedItem, snapshotHash: string): ProjectionExcludedItem {
  return { kind: item.kind, id: aliases(profile, item.kind, item.id, snapshotHash), reason: item.reason };
}

interface ProjectionDraft {
  data: JsonRecord;
  included: ProjectionIncludedItem[];
  excluded: ProjectionExcludedItem[];
  trimTargets: Array<{ key: string; kind: ProjectionIncludedItem['kind']; id: (item: unknown) => string }>;
}

function numericValue(value: SnapshotFactV2['value']): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function snapshotFactsByField(ir: CanonicalContextIR): Map<string, CanonicalContextFact[]> {
  const output = new Map<string, CanonicalContextFact[]>();
  for (const fact of ir.facts) {
    const values = output.get(fact.field_code) ?? [];
    values.push(fact);
    output.set(fact.field_code, values);
  }
  return output;
}

function projectedFact(fact: CanonicalContextFact, profile: ContextProfile, snapshotHash: string): JsonRecord {
  if (profile === 'OUTBOUND_LLM') {
    return {
      field_ref: aliases(profile, 'field', fact.field_code, snapshotHash),
      value_present: fact.value !== null,
      unit: fact.canonical_unit ?? fact.unit,
      quality_grade: fact.quality_grade,
      verification_status: fact.verification_status,
      evidence_ref: aliases(profile, 'evidence', fact.lineage_id, snapshotHash),
    };
  }
  return {
    field_code: fact.field_code,
    value: fact.value,
    unit: fact.unit,
    canonical_unit: fact.canonical_unit,
    observed_at: fact.observed_at,
    effective_at: fact.effective_at,
    quality_code: fact.quality_code,
    quality_grade: fact.quality_grade,
    verification_status: fact.verification_status,
    lineage_id: fact.lineage_id,
    semantic_revision: fact.semantic_revision,
  };
}

function projectedNode(node: CanonicalGraphNode, profile: ContextProfile, snapshotHash: string): JsonRecord {
  if (profile === 'OUTBOUND_LLM') {
    return {
      node_ref: aliases(profile, 'node', node.node_id, snapshotHash),
      node_type: node.node_type,
      unit: node.unit,
      has_display_label: Boolean(node.display_name),
    };
  }
  return { ...node };
}

function projectedEdge(edge: CanonicalGraphEdge, profile: ContextProfile, snapshotHash: string): JsonRecord {
  if (profile === 'OUTBOUND_LLM') {
    return {
      from_ref: aliases(profile, 'node', edge.from_node, snapshotHash),
      to_ref: aliases(profile, 'node', edge.to_node, snapshotHash),
      edge_type: edge.edge_type,
      is_feedback_loop: edge.is_feedback_loop,
    };
  }
  return { ...edge };
}

function projectedEvent(event: SnapshotEventV2, profile: ContextProfile, snapshotHash: string, windowStart: string): JsonRecord {
  if (profile === 'OUTBOUND_LLM') {
    const start = Date.parse(windowStart);
    const eventStart = Date.parse(event.start);
    return {
      event_ref: aliases(profile, 'event', event.event_id, snapshotHash),
      type: event.type,
      severity: event.severity,
      relative_start_s: Number.isFinite(start) && Number.isFinite(eventStart) ? Math.round((eventStart - start) / 1000) : null,
    };
  }
  return { ...event };
}

function addItems(
  draft: ProjectionDraft,
  profile: ContextProfile,
  snapshotHash: string,
  key: string,
  kind: ProjectionIncludedItem['kind'],
  items: unknown[],
  limit: number,
  id: (item: unknown) => string,
  map: (item: unknown) => unknown,
): void {
  const sorted = [...items].sort((left, right) => compareText(id(left), id(right)));
  const accepted = sorted.slice(0, limit);
  draft.data[key] = accepted.map(map);
  for (const item of accepted) draft.included.push(safeItem(profile, { kind, id: id(item) }, snapshotHash));
  for (const item of sorted.slice(limit)) {
    draft.excluded.push(safeExcluded(profile, { kind, id: id(item), reason: `BUDGET_MAX_${kind.toUpperCase()}S` }, snapshotHash));
  }
  draft.trimTargets.push({ key, kind, id });
}

function fitByteBudget(
  draft: ProjectionDraft,
  profile: ContextProfile,
  snapshotHash: string,
  budget: ContextProjectionBudget,
): { used_bytes: number; used_tokens: number } {
  const used = (): { bytes: number; tokens: number } => {
    const bytes = Buffer.byteLength(canonicalJson(draft.data), 'utf8');
    return { bytes, tokens: Math.ceil(bytes / 4) };
  };
  let current = used();
  while (current.bytes > budget.max_bytes || current.tokens > budget.max_tokens) {
    let trimmed = false;
    for (let i = draft.trimTargets.length - 1; i >= 0; i -= 1) {
      const target = draft.trimTargets[i];
      const values = draft.data[target.key];
      if (!Array.isArray(values) || values.length === 0) continue;
      const removed = values.pop() as unknown;
      draft.excluded.push(safeExcluded(profile, {
        kind: target.kind,
        id: target.id(removed),
        reason: 'BUDGET_MAX_BYTES_OR_TOKENS',
      }, snapshotHash));
      const index = draft.included.findIndex(item => item.kind === target.kind
        && item.id === aliases(profile, target.kind, target.id(removed), snapshotHash));
      if (index >= 0) draft.included.splice(index, 1);
      trimmed = true;
      break;
    }
    if (!trimmed) {
      throw new GraphProjectionError('C2_PROJECTION_BUDGET_EXCEEDED',
        `${profile} 在剔除所有可裁剪数组后仍超过 ${budget.max_bytes} bytes/${budget.max_tokens} tokens`);
    }
    current = used();
  }
  return { used_bytes: current.bytes, used_tokens: current.tokens };
}

export class GraphProjectionService {
  /** 读取并验证 C1 快照及四个锚，编译成唯一的内部 IR。 */
  buildCanonicalIR(input: BuildCanonicalContextInput, database?: Database.Database): CanonicalContextIR {
    const db = database ?? getDatabase();
    const snapshotId = requiredText(input.snapshotId, 'snapshotId');
    const processCode = requiredText(input.processCode, 'processCode');
    const row = db.prepare(`SELECT id, batch_id, process_code, snapshot_sha256, snapshot_status,
        snapshot_contract_version, artifact_uid, graph_artifact_uid, graph_sha256,
        semantic_artifact_uid, semantic_schema_sha256, unit_artifact_uid, unit_set_sha256,
        constraint_artifact_uid, constraint_set_sha256, evidence_json
      FROM production_evidence_snapshots WHERE id=?`).get(snapshotId) as JsonRecord | undefined;
    if (!row) throw new GraphProjectionError('C2_SNAPSHOT_NOT_FOUND', `快照不存在：${snapshotId}`);
    if (row.snapshot_contract_version !== 2 || row.snapshot_status !== 'VALID') {
      throw new GraphProjectionError('C2_SNAPSHOT_NOT_VALID', `快照状态/契约不可用于编译：${String(row.snapshot_status)}`);
    }
    if (row.process_code !== processCode) {
      throw new GraphProjectionError('C2_PROCESS_MISMATCH', `快照工艺 ${String(row.process_code)} 与请求 ${processCode} 不一致`);
    }
    if (input.batchId != null && row.batch_id !== input.batchId) {
      throw new GraphProjectionError('C2_BATCH_MISMATCH', `快照批次 ${String(row.batch_id)} 与请求 ${String(input.batchId)} 不一致`);
    }
    let content: ProductionEvidenceSnapshotContentV2;
    try { content = record(JSON.parse(String(row.evidence_json)), 'evidence_json') as unknown as ProductionEvidenceSnapshotContentV2; }
    catch (error) {
      if (error instanceof GraphProjectionError) throw error;
      throw new GraphProjectionError('C2_SNAPSHOT_CONTENT_INVALID', '快照 evidence_json 不可解析');
    }
    if (content.contract !== PRODUCTION_EVIDENCE_SNAPSHOT_CONTRACT
      || content.process_code !== processCode
      || content.production_batch_id !== String(row.batch_id)) {
      throw new GraphProjectionError('C2_SNAPSHOT_CONTENT_SCOPE_MISMATCH', '快照内容契约或作用域不一致');
    }
    const snapshotSha = requireHash(row.snapshot_sha256, 'snapshot_sha256');
    if (productionEvidenceSnapshotSha256(content) !== snapshotSha) {
      throw new GraphProjectionError('C2_SNAPSHOT_HASH_MISMATCH', '快照内容与 snapshot_sha256 不一致');
    }
    const snapshotArtifact = readArtifact(db, row.artifact_uid, 'EVIDENCE_SNAPSHOT', snapshotSha, 'EVIDENCE_SNAPSHOT');
    if (snapshotArtifact.row.business_ref !== undefined && snapshotArtifact.row.business_ref !== null
      && snapshotArtifact.row.business_ref !== `production_evidence_snapshots:${snapshotId}`) {
      throw new GraphProjectionError('C2_SNAPSHOT_ARTIFACT_MISMATCH', '快照工件 business_ref 不一致');
    }

    const anchorSpecs: Array<{ key: 'graph' | 'field_semantics' | 'units' | 'constraints'; kind: ArtifactKind; rowUid: unknown; rowSha: unknown }> = [
      { key: 'graph', kind: 'GRAPH_REVISION', rowUid: row.graph_artifact_uid, rowSha: row.graph_sha256 },
      { key: 'field_semantics', kind: 'FIELD_SEMANTIC_SET', rowUid: row.semantic_artifact_uid, rowSha: row.semantic_schema_sha256 },
      { key: 'units', kind: 'UNIT_SET', rowUid: row.unit_artifact_uid, rowSha: row.unit_set_sha256 },
      { key: 'constraints', kind: 'CONSTRAINT_SET', rowUid: row.constraint_artifact_uid, rowSha: row.constraint_set_sha256 },
    ];
    const anchors = record(content.anchors, 'content.anchors');
    const loaded = new Map<string, ArtifactContent>();
    for (const spec of anchorSpecs) {
      const anchor = record(anchors[spec.key], `content.anchors.${spec.key}`);
      if (anchor.artifact_uid !== spec.rowUid || anchor.sha256 !== spec.rowSha) {
        throw new GraphProjectionError('C2_SNAPSHOT_ANCHOR_MISMATCH', `${spec.key} 表列、内容和快照锚不一致`);
      }
      const artifact = readArtifact(db, anchor.artifact_uid, spec.kind, anchor.sha256, spec.key);
      const expectedScope = spec.kind === 'UNIT_SET' ? GLOBAL_SCOPE_KEY : processCode;
      if (artifact.row.scope_key !== expectedScope) {
        throw new GraphProjectionError('C2_ARTIFACT_SCOPE_MISMATCH', `${spec.key} scope_key 不属于请求作用域`);
      }
      const contentProcess = text(artifact.content.process_code);
      if (spec.kind !== 'UNIT_SET' && contentProcess !== processCode) {
        throw new GraphProjectionError('C2_ARTIFACT_SCOPE_MISMATCH', `${spec.key} 内容工艺不一致`);
      }
      loaded.set(spec.key, artifact);
    }

    const graphContent = loaded.get('graph')!.content;
    const semanticContent = loaded.get('field_semantics')!.content;
    const unitContent = loaded.get('units')!.content;
    const constraintContent = loaded.get('constraints')!.content;
    const semanticFields = stableSort(array(semanticContent.fields).map((item, index) =>
      normalizeSemantic(item, `field_semantics.fields[${index}]`)), item => item.field_code);
    const semanticByField = new Map(semanticFields.map(item => [item.field_code, item]));
    const facts = stableSort(array(content.facts).map((item, index) => {
      const fact = normalizeSnapshotFact(item, `facts[${index}]`);
      const semantic = semanticByField.get(fact.field_code);
      return {
        ...fact,
        semantic_revision: semantic?.semantic_revision ?? null,
        canonical_unit: semantic?.canonical_unit ?? null,
        sensitivity_level: semantic?.sensitivity_level ?? null,
      };
    }), item => `${item.field_code}\u0000${item.observed_at ?? ''}\u0000${item.lineage_id}`);
    const provenance: CanonicalContextProvenance[] = stableSort(facts.map(fact => ({
      field_code: fact.field_code,
      lineage_id: fact.lineage_id,
      quality_grade: fact.quality_grade,
      verification_status: fact.verification_status,
      source: 'PRODUCTION_EVIDENCE_SNAPSHOT' as const,
    })), item => `${item.field_code}\u0000${item.lineage_id}`);
    const graphNodes = stableSort(array(graphContent.nodes).map((item, index) =>
      normalizeNode(item, `graph.nodes[${index}]`)), item => item.node_id);
    const nodeIds = new Set(graphNodes.map(node => node.node_id));
    const graphEdges = stableSort(array(graphContent.edges).map((item, index) =>
      normalizeEdge(item, `graph.edges[${index}]`)), item => item.edge_id);
    if (graphEdges.some(edge => !nodeIds.has(edge.from_node) || !nodeIds.has(edge.to_node))) {
      throw new GraphProjectionError('C2_GRAPH_SCOPE_INVALID', '图谱边引用了快照图谱外节点');
    }
    const bindings = stableSort(array(graphContent.field_bindings).map((item, index) =>
      normalizeBinding(item, `graph.field_bindings[${index}]`)), item => `${item.node_id}\u0000${item.field_code}\u0000${item.sort_order}`);
    const refs = parseObject(content.consumer_refs) ?? {};
    const temporal = parseObject(refs.temporal_alignment) ?? refs;
    const lagPolicy = text(temporal.lag_policy_sha256);
    const multiRatePolicy = text(temporal.multi_rate_policy_sha256);
    const missingPolicies: string[] = [];
    if (!lagPolicy) missingPolicies.push('I4_LAG_POLICY_MISSING');
    if (!multiRatePolicy) missingPolicies.push('I4_MULTI_RATE_POLICY_MISSING');
    const mechanismEvidence = array(refs.mechanism_evidence);
    const causalEvidence = array(refs.causal_evidence);
    const constraints = stableSort(array(constraintContent.rules).map((item, index) =>
      record(item, `constraints.rules[${index}]`)), item => String(item.rule_code ?? item.id ?? ''));
    const events = stableSort(array(content.events).map((item, index) => normalizeEvent(item, `events[${index}]`)), item => item.event_id);
    return {
      contract: CANONICAL_CONTEXT_IR_CONTRACT,
      snapshot_ref: { id: snapshotId, sha256: snapshotSha, artifact_uid: requiredText(row.artifact_uid, 'snapshot artifact_uid') },
      scope: { site: text(refs.site), plant: text(refs.plant), process_code: processCode, batch_id: String(row.batch_id) },
      semantics: {
        schema_sha256: requireHash(loaded.get('field_semantics')!.row.content_sha256, 'semantic schema sha256'),
        artifact_uid: loaded.get('field_semantics')!.row.artifact_uid,
        fields: semanticFields,
      },
      temporal_alignment: {
        evidence_window: { ...content.evidence_window },
        lag_policy_sha256: lagPolicy,
        multi_rate_policy_sha256: multiRatePolicy,
        missing_policy_codes: missingPolicies,
      },
      facts,
      events,
      provenance,
      graph_revision: {
        id: loaded.get('graph')!.row.artifact_uid,
        sha256: loaded.get('graph')!.row.content_sha256,
        process_code: processCode,
        nodes: graphNodes,
        edges: graphEdges,
        field_bindings: bindings,
      },
      units: {
        artifact_uid: loaded.get('units')!.row.artifact_uid,
        sha256: loaded.get('units')!.row.content_sha256,
        content: unitContent,
      },
      mechanism_evidence: mechanismEvidence,
      causal_evidence: causalEvidence,
      constraints: {
        artifact_uid: loaded.get('constraints')!.row.artifact_uid,
        sha256: loaded.get('constraints')!.row.content_sha256,
        rules: constraints,
      },
      policy: { classification_revision: text(refs.classification_revision), route: 'INTERNAL_ONLY' },
      compiler: { version: CONTEXT_COMPILER_VERSION, profile: 'FOUR_WAY', manifest_sha256: null },
    };
  }

  /** 只从 CanonicalContextIR 派生一个投影；不触碰数据库。 */
  project(ir: CanonicalContextIR, profile: ContextProfile, options: ProjectCanonicalContextOptions = {}): ProjectionEnvelope {
    if (!CONTEXT_PROFILES.includes(profile)) throw new GraphProjectionError('C2_PROFILE_INVALID', `未知投影 profile：${profile}`);
    const budget = normalizeContextProjectionBudget(options.budget);
    const snapshotHash = ir.snapshot_ref.sha256;
    const draft: ProjectionDraft = { data: {}, included: [], excluded: [], trimTargets: [] };
    const factByField = snapshotFactsByField(ir);
    const graph = ir.graph_revision;
    if (profile === 'INTERNAL_NUMERIC') {
      const eligible = ir.facts.filter(fact => {
        if (!numericValue(fact.value)) {
          draft.excluded.push(safeExcluded(profile, { kind: 'fact', id: fact.lineage_id, reason: 'NUMERIC_VALUE_REQUIRED' }, snapshotHash));
          return false;
        }
        if (!fact.unit && !fact.canonical_unit) {
          draft.excluded.push(safeExcluded(profile, { kind: 'fact', id: fact.lineage_id, reason: 'NUMERIC_UNIT_REQUIRED' }, snapshotHash));
          return false;
        }
        return true;
      });
      const fields = ir.semantics.fields.filter(field => factByField.has(field.field_code));
      addItems(draft, profile, snapshotHash, 'fields', 'field', fields, budget.max_fields,
        item => (item as CanonicalSemanticField).field_code, item => ({ ...(item as CanonicalSemanticField) }));
      addItems(draft, profile, snapshotHash, 'facts', 'fact', eligible, budget.max_facts,
        item => (item as CanonicalContextFact).lineage_id, item => projectedFact(item as CanonicalContextFact, profile, snapshotHash));
    } else if (profile === 'INTERNAL_PHYSICS') {
      addItems(draft, profile, snapshotHash, 'nodes', 'node', graph.nodes, budget.max_nodes,
        item => (item as CanonicalGraphNode).node_id, item => projectedNode(item as CanonicalGraphNode, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'edges', 'edge', graph.edges, budget.max_edges,
        item => (item as CanonicalGraphEdge).edge_id, item => projectedEdge(item as CanonicalGraphEdge, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'facts', 'fact', ir.facts, budget.max_facts,
        item => (item as CanonicalContextFact).lineage_id, item => projectedFact(item as CanonicalContextFact, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'constraints', 'constraint', ir.constraints.rules, budget.max_fields,
        item => String((item as JsonRecord).rule_code ?? (item as JsonRecord).id ?? contentSha256(item)), item => item);
      draft.data.units = ir.units.content;
    } else if (profile === 'UI_REPLAY') {
      addItems(draft, profile, snapshotHash, 'nodes', 'node', graph.nodes, budget.max_nodes,
        item => (item as CanonicalGraphNode).node_id, item => projectedNode(item as CanonicalGraphNode, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'edges', 'edge', graph.edges, budget.max_edges,
        item => (item as CanonicalGraphEdge).edge_id, item => projectedEdge(item as CanonicalGraphEdge, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'fields', 'field', ir.semantics.fields, budget.max_fields,
        item => (item as CanonicalSemanticField).field_code, item => ({ ...(item as CanonicalSemanticField) }));
      addItems(draft, profile, snapshotHash, 'facts', 'fact', ir.facts, budget.max_facts,
        item => (item as CanonicalContextFact).lineage_id, item => projectedFact(item as CanonicalContextFact, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'events', 'event', ir.events, budget.max_events,
        item => (item as SnapshotEventV2).event_id, item => projectedEvent(item as SnapshotEventV2, profile, snapshotHash, ir.temporal_alignment.evidence_window.start));
      draft.data.field_bindings = graph.field_bindings.map(binding => ({ ...binding }));
      draft.data.evidence_refs = ir.provenance.map(item => ({ ...item }));
    } else if (profile === 'UI_ROOT_CAUSE') {
      const anchorId = text(options.anchorNodeId);
      const selected = new Set<string>();
      if (anchorId) {
        if (!graph.nodes.some(node => node.node_id === anchorId)) {
          throw new GraphProjectionError('C2_ANCHOR_NODE_NOT_FOUND', `锚节点不在快照图谱中：${anchorId}`);
        }
        selected.add(anchorId);
        let frontier = new Set([anchorId]);
        for (let depth = 0; depth < 2; depth += 1) {
          const next = new Set<string>();
          for (const edge of graph.edges) {
            if (frontier.has(edge.from_node)) next.add(edge.to_node);
            if (frontier.has(edge.to_node)) next.add(edge.from_node);
          }
          for (const nodeId of next) selected.add(nodeId);
          frontier = next;
        }
      } else {
        for (const node of graph.nodes) selected.add(node.node_id);
      }
      const nodes = graph.nodes.filter(node => selected.has(node.node_id));
      const edges = graph.edges.filter(edge => selected.has(edge.from_node) && selected.has(edge.to_node));
      const fields = ir.semantics.fields.filter(field => nodes.some(node => node.linked_field_code === field.field_code)
        || graph.field_bindings.some(binding => selected.has(binding.node_id) && binding.field_code === field.field_code));
      const facts = ir.facts.filter(fact => fields.some(field => field.field_code === fact.field_code));
      addItems(draft, profile, snapshotHash, 'nodes', 'node', nodes, budget.max_nodes,
        item => (item as CanonicalGraphNode).node_id, item => projectedNode(item as CanonicalGraphNode, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'edges', 'edge', edges, budget.max_edges,
        item => (item as CanonicalGraphEdge).edge_id, item => projectedEdge(item as CanonicalGraphEdge, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'fields', 'field', fields, budget.max_fields,
        item => (item as CanonicalSemanticField).field_code, item => ({ ...(item as CanonicalSemanticField) }));
      addItems(draft, profile, snapshotHash, 'facts', 'fact', facts, budget.max_facts,
        item => (item as CanonicalContextFact).lineage_id, item => projectedFact(item as CanonicalContextFact, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'events', 'event', ir.events, budget.max_events,
        item => (item as SnapshotEventV2).event_id, item => projectedEvent(item as SnapshotEventV2, profile, snapshotHash, ir.temporal_alignment.evidence_window.start));
      draft.data.anchor_node_ref = anchorId ? aliases(profile, 'node', anchorId, snapshotHash) : null;
      draft.data.provenance = ir.provenance.filter(item => facts.some(fact => fact.lineage_id === item.lineage_id)).map(item => ({ ...item }));
    } else {
      // OUTBOUND_LLM：所有节点/字段/证据均为快照内确定性别名；不携带原始值、路径、标签或约束表达式。
      const outboundNodes = graph.nodes;
      const outboundEdges = graph.edges;
      const outboundFields = ir.semantics.fields;
      addItems(draft, profile, snapshotHash, 'nodes', 'node', outboundNodes, budget.max_nodes,
        item => (item as CanonicalGraphNode).node_id, item => projectedNode(item as CanonicalGraphNode, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'edges', 'edge', outboundEdges, budget.max_edges,
        item => (item as CanonicalGraphEdge).edge_id, item => projectedEdge(item as CanonicalGraphEdge, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'fields', 'field', outboundFields, budget.max_fields,
        item => (item as CanonicalSemanticField).field_code, item => ({
          field_ref: aliases(profile, 'field', (item as CanonicalSemanticField).field_code, snapshotHash),
          quantity_kind: (item as CanonicalSemanticField).quantity_kind,
          canonical_unit: (item as CanonicalSemanticField).canonical_unit,
          mapping_status: (item as CanonicalSemanticField).mapping_status,
        }));
      addItems(draft, profile, snapshotHash, 'facts', 'fact', ir.facts, budget.max_facts,
        item => (item as CanonicalContextFact).lineage_id, item => projectedFact(item as CanonicalContextFact, profile, snapshotHash));
      addItems(draft, profile, snapshotHash, 'events', 'event', ir.events, budget.max_events,
        item => (item as SnapshotEventV2).event_id, item => projectedEvent(item as SnapshotEventV2, profile, snapshotHash, ir.temporal_alignment.evidence_window.start));
      draft.data.controlled_subgraph = { node_count: outboundNodes.length, edge_count: outboundEdges.length };
      draft.data.evidence_count = ir.provenance.length;
      // 约束/机理只以数量和确定性引用方式表达，原始规则码、路径、表达式和界限不出站。
      draft.data.constraint_count = ir.constraints.rules.length;
      for (const rule of ir.constraints.rules) {
        draft.excluded.push(safeExcluded(profile, {
          kind: 'constraint', id: String(rule.rule_code ?? rule.id ?? contentSha256(rule)), reason: 'OUTBOUND_RULE_BODY_REDACTED',
        }, snapshotHash));
      }
    }
    const usage = fitByteBudget(draft, profile, snapshotHash, budget);
    const projectionBudget = { ...budget, ...usage };
    const included = [...draft.included].sort((a, b) => compareText(a.kind, b.kind) || compareText(a.id, b.id));
    const excluded = [...draft.excluded].sort((a, b) => compareText(a.kind, b.kind) || compareText(a.id, b.id) || compareText(a.reason, b.reason));
    const envelopeBase = {
      contract: GRAPH_PROJECTION_CONTRACT,
      profile,
      snapshot_ref: ir.snapshot_ref,
      scope: ir.scope,
      data: draft.data,
      included,
      excluded,
      budget: projectionBudget,
    };
    return { ...envelopeBase, canonical_hash: contentSha256(envelopeBase) };
  }
}

export const graphProjectionService = new GraphProjectionService();
