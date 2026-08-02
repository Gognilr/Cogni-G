import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import type {
  CanonicalContextIR,
  CanonicalGraphEdge,
  CanonicalGraphNode,
  ProjectionEnvelope,
} from '../shared/contracts/canonical-context-ir';
import {
  ROOT_CAUSE_EVIDENCE_PATH_CONTRACT,
  ROOT_CAUSE_EVIDENCE_TYPES,
  type RootCauseAnchor,
  type RootCauseAnomalyFact,
  type RootCauseClaimLevel,
  type RootCauseEvidenceLink,
  type RootCauseEvidencePathResult,
  type RootCauseEvidenceType,
  type RootCauseEventEvidence,
  type RootCauseModelAttribution,
  type RootCausePath,
  type RootCausePathNode,
  type RootCauseProjectionSummary,
  type RootCauseRetrievalSummary,
  type RootCauseRuleEvidence,
  type RootCauseStrengthSemantic,
} from '../shared/contracts/root-cause-evidence';
import { contextRetrievalService, type GraphRetrievalResult } from './context-retrieval-service';
import { graphProjectionService } from './graph-projection-service';

type JsonRecord = Record<string, unknown>;

export interface RootCauseEvidencePathInput {
  snapshotId: string;
  processCode: string;
  batchId?: string | null;
  anchorNodeId?: string | null;
  anchorFieldCode?: string | null;
  maxDepth?: number;
  maxPaths?: number;
  budget?: {
    max_nodes?: number;
    max_edges?: number;
    max_bytes?: number;
    max_tokens?: number;
  };
  taskId?: number | null;
}

export class RootCauseEvidencePathError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message: string) {
    super(`${errorCode}: ${message}`);
    this.name = 'RootCauseEvidencePathError';
    this.errorCode = errorCode;
  }
}

interface SnapshotScopeRow {
  id: string;
  batch_id: string;
  process_code: string;
  task_id: number;
  created_at: string | null;
}

interface CausalEdgeRow {
  parent: string;
  child: string;
  p_value: number;
  sample_count: number;
  edge_type: string | null;
  field_code: string | null;
  updated_at: string | null;
}

interface CausalAssertionRow {
  revision_id: string;
  assertion_key: string;
  revision: number;
  process_code: string;
  asset_scope_json: string;
  parent_ref: string;
  child_ref: string;
  evidence_family: string;
  claim_level: string;
  lag_seconds: number | null;
  condition_codes_json: string;
  effect_json: string;
  review_json: string;
  status: string;
  degradation_code: string | null;
  assertion_json: string;
  created_at: string;
}

interface PredictionRow {
  task_id: number;
  shap_json: string | null;
  model_version: string | null;
  computed_at: string | null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function requiredText(value: unknown, label: string): string {
  const normalized = text(value);
  if (!normalized) throw new RootCauseEvidencePathError('RCA_INPUT_INVALID', `${label} 不能为空`);
  return normalized;
}

function object(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp01(value: unknown): number | null {
  const number = numberOrNull(value);
  return number == null ? null : Math.max(0, Math.min(1, number));
}

function positiveInteger(value: unknown, fallback: number, max: number): number {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Math.min(Number(value), max) : fallback;
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function evidenceType(value: unknown, fallback: RootCauseEvidenceType): RootCauseEvidenceType {
  return (typeof value === 'string' && (ROOT_CAUSE_EVIDENCE_TYPES as readonly string[]).includes(value))
    ? value as RootCauseEvidenceType : fallback;
}

function claimLevelForEvidence(type: RootCauseEvidenceType): RootCauseClaimLevel {
  if (type === 'PHYSICAL_FLOW' || type === 'CONTROL_RELATION') return 'STRUCTURAL';
  if (type === 'EVENT_OBSERVATION') return 'OBSERVED';
  if (type === 'MECHANISM_ASSERTION' || type === 'STATISTICAL_ASSOCIATION') return 'RELATED';
  if (type === 'CAUSAL_VALIDATED') return 'VALIDATED';
  return 'INFERRED';
}

function directionForShap(value: number | null): RootCauseModelAttribution['direction'] {
  if (value == null) return 'UNKNOWN';
  if (value > 0) return 'POSITIVE';
  if (value < 0) return 'NEGATIVE';
  return 'NEUTRAL';
}

function safeStatement(value: unknown, fallback: string): string {
  return text(value) ?? fallback;
}

export class RootCauseEvidencePathService {
  resolveAccessBatchIds(snapshotId: string, database?: Database.Database): string[] {
    const db = database ?? getDatabase();
    const row = db.prepare('SELECT batch_id FROM production_evidence_snapshots WHERE id=?').get(snapshotId) as { batch_id?: string } | undefined;
    return row?.batch_id ? [String(row.batch_id)] : [];
  }

  build(input: RootCauseEvidencePathInput, database?: Database.Database): RootCauseEvidencePathResult {
    const db = database ?? getDatabase();
    const snapshotId = requiredText(input.snapshotId, 'snapshotId');
    const processCode = requiredText(input.processCode, 'processCode');
    if (!text(input.anchorNodeId) && !text(input.anchorFieldCode)) {
      throw new RootCauseEvidencePathError('RCA_ANCHOR_REQUIRED', '必须提供异常节点或异常字段锚点');
    }
    const scopeRow = db.prepare(`
      SELECT id,batch_id,process_code,task_id,created_at
      FROM production_evidence_snapshots WHERE id=?
    `).get(snapshotId) as SnapshotScopeRow | undefined;
    if (!scopeRow) throw new RootCauseEvidencePathError('RCA_SNAPSHOT_NOT_FOUND', `快照不存在：${snapshotId}`);
    if (scopeRow.process_code !== processCode) {
      throw new RootCauseEvidencePathError('RCA_PROCESS_MISMATCH', `快照工艺 ${scopeRow.process_code} 与请求 ${processCode} 不一致`);
    }
    if (input.batchId != null && String(input.batchId) !== String(scopeRow.batch_id)) {
      throw new RootCauseEvidencePathError('RCA_BATCH_MISMATCH', `快照批次 ${scopeRow.batch_id} 与请求 ${input.batchId} 不一致`);
    }
    if (input.taskId != null && Number(input.taskId) !== Number(scopeRow.task_id)) {
      throw new RootCauseEvidencePathError('RCA_TASK_MISMATCH', `快照任务 ${scopeRow.task_id} 与请求 ${input.taskId} 不一致`);
    }

    const ir = graphProjectionService.buildCanonicalIR({
      snapshotId,
      processCode,
      batchId: String(scopeRow.batch_id),
    }, db);
    const maxDepth = positiveInteger(input.maxDepth, 4, 8);
    const maxPaths = positiveInteger(input.maxPaths, 24, 200);
    const graphNodes = ir.graph_revision.nodes;
    const requestedAnchorNodeId = text(input.anchorNodeId);
    const requestedAnchorFieldCode = text(input.anchorFieldCode);
    const semanticFieldCodes = new Set(ir.semantics.fields.map(field => field.field_code));
    if (requestedAnchorFieldCode && !semanticFieldCodes.has(requestedAnchorFieldCode)) {
      throw new RootCauseEvidencePathError('RCA_ANCHOR_FIELD_NOT_IN_SNAPSHOT', `字段不在快照语义集中：${requestedAnchorFieldCode}`);
    }
    const fieldAnchorNodes = requestedAnchorFieldCode
      ? graphNodes.filter(node => node.linked_field_code === requestedAnchorFieldCode
        || ir.graph_revision.field_bindings.some(binding => binding.node_id === node.node_id && binding.field_code === requestedAnchorFieldCode))
      : [];
    const anchorNode = requestedAnchorNodeId
      ? graphNodes.find(node => node.node_id === requestedAnchorNodeId)
      : fieldAnchorNodes.slice().sort((left, right) => compareText(left.node_id, right.node_id))[0];
    if (!anchorNode) throw new RootCauseEvidencePathError('RCA_ANCHOR_NOT_IN_SNAPSHOT', '异常锚点不属于该快照图谱');
    if (requestedAnchorNodeId && requestedAnchorFieldCode
      && anchorNode.linked_field_code !== requestedAnchorFieldCode
      && !ir.graph_revision.field_bindings.some(binding => binding.node_id === anchorNode.node_id && binding.field_code === requestedAnchorFieldCode)) {
      throw new RootCauseEvidencePathError('RCA_ANCHOR_FIELD_MISMATCH', '异常节点与异常字段不属于同一快照锚点');
    }

    let retrieval: GraphRetrievalResult;
    try {
      retrieval = contextRetrievalService.retrieve({
        database: db,
        processCode,
        anchorNodeId: anchorNode.node_id,
        upDepth: maxDepth,
        downDepth: maxDepth,
        budget: {
          max_nodes: positiveInteger(input.budget?.max_nodes, 300, 2000),
          max_edges: positiveInteger(input.budget?.max_edges, 600, 4000),
          max_bytes: positiveInteger(input.budget?.max_bytes, 750_000, 2_000_000),
          max_tokens: positiveInteger(input.budget?.max_tokens, 180_000, 500_000),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RootCauseEvidencePathError('RCA_RETRIEVAL_BLOCKED', message);
    }
    const selectedNodeIds = new Set(retrieval.nodes.map(node => node.node_id));
    const selectedEdgeIds = new Set(retrieval.edges.map(edge => edge.edge_id));
    if (!selectedNodeIds.has(anchorNode.node_id)) {
      throw new RootCauseEvidencePathError('RCA_ANCHOR_NOT_RETRIEVED', '异常锚点未进入 C3 作用域检索结果');
    }
    const graphEdges = ir.graph_revision.edges
      .filter(edge => selectedEdgeIds.has(edge.edge_id)
        && selectedNodeIds.has(edge.from_node)
        && selectedNodeIds.has(edge.to_node))
      .sort((left, right) => compareText(left.edge_id, right.edge_id));
    const canonicalNodes = new Map(graphNodes.map(node => [node.node_id, node]));
    const scope = {
      process_code: processCode,
      batch_id: String(scopeRow.batch_id),
      evidence_window: ir.temporal_alignment.evidence_window,
    };
    const anchor: RootCauseAnchor = {
      node_id: anchorNode.node_id,
      field_code: anchorNode.linked_field_code ?? requestedAnchorFieldCode ?? null,
      display_name: anchorNode.display_name ?? anchorNode.node_id,
      node_code: anchorNode.node_code,
    };
    const blockedReasons: RootCauseEvidencePathResult['blocked_reasons'] = [];
    for (const missingPolicy of ir.temporal_alignment.missing_policy_codes) {
      blockedReasons.push({
        code: missingPolicy,
        message: '时间对齐策略缺失，路径不推导时滞数值。',
        source_ref: ir.snapshot_ref.id,
      });
    }

    const nodeRef = (nodeId: string): RootCausePathNode => {
      const node = canonicalNodes.get(nodeId);
      return {
        ref: nodeId,
        display_name: node?.display_name ?? nodeId,
        node_code: node?.node_code ?? null,
        linked_field_code: node?.linked_field_code ?? null,
      };
    };
    const linkForGraphEdge = (edge: CanonicalGraphEdge): RootCauseEvidenceLink => {
      const type: RootCauseEvidenceType = edge.edge_type === 'signal' ? 'CONTROL_RELATION' : 'PHYSICAL_FLOW';
      return {
        link_id: `graph:${edge.edge_id}`,
        from_ref: edge.from_node,
        to_ref: edge.to_node,
        evidence_type: type,
        claim_level: 'STRUCTURAL',
        strength: 1,
        strength_semantics: 'STRUCTURAL_CONFIDENCE',
        lag_seconds: null,
        applicable_scope: { process_code: processCode, batch_id: String(scopeRow.batch_id), condition_codes: [] },
        evidence_count: 1,
        interval: null,
        last_reviewed_at: null,
        source_ref: `${ir.snapshot_ref.id}:graph:${edge.edge_id}`,
        statement: type === 'CONTROL_RELATION' ? '快照中的测量/控制信号关系，仅证明结构路径。' : '快照中的物料/能量流向，仅证明物理传播路径。',
      };
    };
    const upByNode = new Map<string, CanonicalGraphEdge[]>();
    const downByNode = new Map<string, CanonicalGraphEdge[]>();
    for (const edge of graphEdges) {
      const up = upByNode.get(edge.to_node) ?? [];
      up.push(edge); upByNode.set(edge.to_node, up);
      const down = downByNode.get(edge.from_node) ?? [];
      down.push(edge); downByNode.set(edge.from_node, down);
    }
    const paths: RootCausePath[] = [];
    const appendPath = (direction: 'UPSTREAM' | 'DOWNSTREAM', nodes: string[], links: CanonicalGraphEdge[]) => {
      if (links.length === 0 || paths.length >= maxPaths) return;
      const evidenceLinks = links.map(linkForGraphEdge);
      const pathNodes = nodes.map(nodeRef);
      const pathBase = { direction, node_ids: nodes, edge_ids: links.map(edge => edge.edge_id) };
      paths.push({
        path_id: contentSha256(pathBase),
        direction,
        root_ref: direction === 'UPSTREAM' ? nodes[0] : nodes[nodes.length - 1],
        anchor_ref: anchorNode.node_id,
        nodes: pathNodes,
        evidence_links: evidenceLinks,
        path_strength: evidenceLinks.every(link => link.strength != null) ? 1 : null,
        strength_semantics: 'STRUCTURAL_CONFIDENCE',
        claim_level: 'STRUCTURAL',
        statement: direction === 'UPSTREAM' ? '从异常锚点沿快照图谱反向追溯的结构路径。' : '从异常锚点沿快照图谱向下游展开的结构路径。',
      });
    };
    const walk = (direction: 'UPSTREAM' | 'DOWNSTREAM', nodeId: string, nodes: string[], links: CanonicalGraphEdge[], depth: number, visited: Set<string>) => {
      if (paths.length >= maxPaths) return;
      const nextEdges = (direction === 'UPSTREAM' ? upByNode.get(nodeId) : downByNode.get(nodeId)) ?? [];
      const candidates = nextEdges.slice().sort((left, right) => compareText(left.edge_id, right.edge_id));
      if (depth >= maxDepth || candidates.length === 0) {
        appendPath(direction, nodes, links);
        return;
      }
      let expanded = false;
      for (const edge of candidates) {
        const nextNode = direction === 'UPSTREAM' ? edge.from_node : edge.to_node;
        if (visited.has(nextNode)) {
          blockedReasons.push({ code: 'RCA_CYCLE_PRUNED', message: `路径遇到反馈环，已停止重复访问节点 ${nextNode}。`, source_ref: `graph:${edge.edge_id}` });
          continue;
        }
        expanded = true;
        const nextVisited = new Set(visited); nextVisited.add(nextNode);
        if (direction === 'UPSTREAM') walk(direction, nextNode, [nextNode, ...nodes], [edge, ...links], depth + 1, nextVisited);
        else walk(direction, nextNode, [...nodes, nextNode], [...links, edge], depth + 1, nextVisited);
        if (paths.length >= maxPaths) return;
      }
      if (!expanded) appendPath(direction, nodes, links);
    };
    walk('UPSTREAM', anchorNode.node_id, [anchorNode.node_id], [], 0, new Set([anchorNode.node_id]));
    walk('DOWNSTREAM', anchorNode.node_id, [anchorNode.node_id], [], 0, new Set([anchorNode.node_id]));

    const anomalyFieldCodes = new Set<string>();
    if (anchor.field_code) anomalyFieldCodes.add(anchor.field_code);
    for (const node of paths.flatMap(path => path.nodes)) if (node.linked_field_code) anomalyFieldCodes.add(node.linked_field_code);
    const anomalyFacts: RootCauseAnomalyFact[] = ir.facts
      .filter(fact => anomalyFieldCodes.has(fact.field_code))
      .map(fact => ({
        field_code: fact.field_code,
        value: fact.value,
        unit: fact.unit ?? fact.canonical_unit,
        observed_at: fact.observed_at,
        quality_code: fact.quality_code,
        quality_grade: fact.quality_grade,
        verification_status: fact.verification_status,
        lineage_id: fact.lineage_id,
        source_ref: `${ir.snapshot_ref.id}:fact:${fact.lineage_id}`,
      }));

    const events: RootCauseEventEvidence[] = ir.events.map(event => ({
      event_id: event.event_id,
      type: event.type,
      start: event.start,
      end: event.end,
      severity: event.severity,
      source: event.source,
      evidence_type: 'EVENT_OBSERVATION',
      claim_level: 'OBSERVED',
      source_ref: `${ir.snapshot_ref.id}:event:${event.event_id}`,
    }));

    const anchorLabels = new Set<string>([
      anchor.node_id,
      anchor.display_name,
      anchor.node_code ?? '',
      anchor.field_code ?? '',
    ].filter(Boolean));
    let fieldNames: Array<{ field_code: string; field_name: string | null }> = [];
    if (anomalyFieldCodes.size > 0) {
      const placeholders = [...anomalyFieldCodes].map(() => '?').join(',');
      fieldNames = db.prepare(`SELECT field_code,field_name FROM field_dictionary WHERE field_code IN (${placeholders})`)
        .all(...anomalyFieldCodes) as Array<{ field_code: string; field_name: string | null }>;
      for (const row of fieldNames) if (row.field_name) anchorLabels.add(row.field_name);
    }

    const rules: RootCauseRuleEvidence[] = ir.constraints.rules.map((rule, index) => {
      const serialized = JSON.stringify(rule);
      const ruleCode = text(rule.rule_code ?? rule.id);
      const related = [...anomalyFieldCodes].some(code => serialized.includes(code))
        || [...anchorLabels].some(label => label && serialized.includes(label));
      return {
        rule_ref: ruleCode ?? `rule-${index + 1}`,
        rule_code: ruleCode,
        description: text(rule.description ?? rule.name ?? rule.message),
        related_to_anchor: related,
        evidence_type: 'MECHANISM_ASSERTION',
        claim_level: 'RELATED',
        source_ref: `${ir.constraints.artifact_uid}:${ruleCode ?? index + 1}`,
      };
    });

    const mechanismEvidence = this.normalizeEvidenceArray(ir.mechanism_evidence, 'MECHANISM_ASSERTION', scope, ir.snapshot_ref.id, blockedReasons);
    const snapshotCausalEvidence = this.normalizeEvidenceArray(ir.causal_evidence, 'STATISTICAL_ASSOCIATION', scope, ir.snapshot_ref.id, blockedReasons);
    const causalEvidence = this.readCausalEdges(db, anomalyFieldCodes, anchorLabels, scope, ir.snapshot_ref.id);
    const causalAssertionEvidence = this.readCausalAssertions(db, anomalyFieldCodes, anchorLabels, scope, ir.snapshot_ref.id);
    const modelAttributions = this.readModelAttributions(db, Number(scopeRow.task_id), anomalyFieldCodes);
    if (paths.length === 0) blockedReasons.push({ code: 'RCA_NO_TOPOLOGY_PATH', message: '异常锚点在当前 C3 作用域中没有可展开的上下游结构路径。', source_ref: ir.snapshot_ref.id });
    if (causalEvidence.length === 0 && causalAssertionEvidence.length === 0 && snapshotCausalEvidence.length === 0) {
      blockedReasons.push({ code: 'RCA_CAUSAL_EVIDENCE_UNAVAILABLE', message: '没有带作用域的因果证据；结果不得表述为已验证因果。', source_ref: ir.snapshot_ref.id });
    }

    const projection = graphProjectionService.project(ir, 'UI_ROOT_CAUSE', {
      anchorNodeId: anchorNode.node_id,
      budget: input.budget,
    });
    const retrievalSummary: RootCauseRetrievalSummary = {
      canonical_hash: retrieval.canonical_hash,
      node_ids: retrieval.nodes.map(node => node.node_id).sort(compareText),
      edge_ids: retrieval.edges.map(edge => edge.edge_id).sort(compareText),
      excluded: retrieval.excluded.map(item => ({ kind: item.kind, id: item.id, reason: item.reason })),
    };
    const projectionSummary: RootCauseProjectionSummary = {
      canonical_hash: projection.canonical_hash,
      included: projection.included.map(item => ({ kind: item.kind, id: item.id })),
      excluded: projection.excluded.map(item => ({ kind: item.kind, id: item.id, reason: item.reason })),
    };
    const statisticalEvidence = [...snapshotCausalEvidence].sort((left, right) => compareText(left.link_id, right.link_id));
    const allCausalEvidence = [...causalEvidence, ...causalAssertionEvidence, ...snapshotCausalEvidence.filter(link => link.evidence_type === 'CAUSAL_HYPOTHESIS' || link.evidence_type === 'CAUSAL_VALIDATED')]
      .sort((left, right) => compareText(left.link_id, right.link_id));
    const status: RootCauseEvidencePathResult['status'] = paths.length === 0 ? 'BLOCKED' : blockedReasons.length > 0 ? 'PARTIAL' : 'AVAILABLE';
    const resultBase: Omit<RootCauseEvidencePathResult, 'canonical_hash'> = {
      contract: ROOT_CAUSE_EVIDENCE_PATH_CONTRACT,
      snapshot_ref: ir.snapshot_ref,
      scope,
      task_id: Number(scopeRow.task_id),
      anchor,
      anomaly_facts: anomalyFacts,
      paths,
      events,
      rules,
      mechanism_evidence: mechanismEvidence,
      model_attributions: modelAttributions,
      statistical_evidence: statisticalEvidence,
      causal_evidence: allCausalEvidence,
      blocked_reasons: blockedReasons,
      status,
      evidence_summary: {
        structural_links: paths.reduce((count, path) => count + path.evidence_links.length, 0),
        observed_events: events.length,
        related_rules: rules.filter(rule => rule.related_to_anchor).length,
        model_attributions: modelAttributions.length,
        statistical_links: statisticalEvidence.length,
        causal_hypotheses: allCausalEvidence.filter(link => link.claim_level === 'INFERRED').length,
        causal_validated: allCausalEvidence.filter(link => link.claim_level === 'VALIDATED').length,
      },
      retrieval: retrievalSummary,
      projection: projectionSummary,
    };
    return { ...resultBase, canonical_hash: contentSha256(resultBase) };
  }

  private normalizeEvidenceArray(
    values: unknown[], fallbackType: RootCauseEvidenceType,
    scope: { process_code: string; batch_id: string }, snapshotId: string,
    blockedReasons: RootCauseEvidencePathResult['blocked_reasons'],
  ): RootCauseEvidenceLink[] {
    const result: RootCauseEvidenceLink[] = [];
    values.forEach((value, index) => {
      const item = object(value);
      if (!item) return;
      const type = evidenceType(item.evidence_type, fallbackType);
      let claim = claimLevelForEvidence(type);
      const explicitValidation = type === 'CAUSAL_VALIDATED'
        && !!text(item.validation_protocol)
        && !!text(item.validated_at);
      if (type === 'CAUSAL_VALIDATED' && !explicitValidation) {
        claim = 'INFERRED';
        blockedReasons.push({ code: 'RCA_VALIDATION_PROTOCOL_MISSING', message: '因果证据缺少验证协议与验证时间，已降级为待验证假设。', source_ref: `${snapshotId}:causal:${index}` });
      }
      const fromRef = text(item.from_ref ?? item.parent ?? item.source_ref);
      const toRef = text(item.to_ref ?? item.child ?? item.target_ref);
      if (!fromRef || !toRef) return;
      const strength = clamp01(item.strength ?? item.p_value ?? item.confidence);
      result.push({
        link_id: `snapshot-evidence:${index + 1}`,
        from_ref: fromRef,
        to_ref: toRef,
        evidence_type: type,
        claim_level: claim,
        strength,
        strength_semantics: type === 'STATISTICAL_ASSOCIATION' ? 'STATISTICAL_EFFECT' : 'CONDITIONAL_PROBABILITY',
        lag_seconds: numberOrNull(item.lag_seconds),
        applicable_scope: {
          process_code: text(item.process_code) ?? scope.process_code,
          batch_id: text(item.batch_id) ?? scope.batch_id,
          condition_codes: array(item.condition_codes).filter((code): code is string => typeof code === 'string').sort(compareText),
        },
        evidence_count: Number.isSafeInteger(item.evidence_count) && Number(item.evidence_count) >= 0 ? Number(item.evidence_count) : 1,
        interval: object(item.interval) ? { low: numberOrNull(object(item.interval)!.low), high: numberOrNull(object(item.interval)!.high) } : null,
        last_reviewed_at: text(item.last_reviewed_at ?? item.validated_at),
        source_ref: text(item.source_ref) ?? `${snapshotId}:evidence:${index + 1}`,
        statement: safeStatement(item.statement, claim === 'VALIDATED' ? '存在显式验证协议的因果证据。' : '该证据只能支持关联或待验证推断。'),
      });
    });
    return result;
  }

  private readCausalEdges(
    db: Database.Database, fieldCodes: Set<string>, labels: Set<string>,
    scope: { process_code: string; batch_id: string }, snapshotId: string,
  ): RootCauseEvidenceLink[] {
    let rows: CausalEdgeRow[] = [];
    try {
      rows = db.prepare(`SELECT parent,child,p_value,sample_count,edge_type,field_code,updated_at FROM causal_edges ORDER BY parent,child`).all() as CausalEdgeRow[];
    } catch {
      return [];
    }
    return rows.filter(row => {
      if (row.field_code && fieldCodes.has(row.field_code)) return true;
      return !row.field_code && (labels.has(row.parent) || labels.has(row.child));
    }).map(row => ({
      link_id: `causal-edge:${row.parent}->${row.child}`,
      from_ref: row.parent,
      to_ref: row.child,
      evidence_type: 'CAUSAL_HYPOTHESIS' as const,
      claim_level: 'INFERRED' as const,
      strength: clamp01(row.p_value),
      strength_semantics: 'CONDITIONAL_PROBABILITY' as const,
      lag_seconds: null,
      applicable_scope: { process_code: scope.process_code, batch_id: scope.batch_id, condition_codes: [] },
      evidence_count: Math.max(0, Number(row.sample_count) || 0),
      interval: null,
      last_reviewed_at: row.updated_at ?? null,
      source_ref: `${snapshotId}:causal_edges:${row.parent}->${row.child}`,
      statement: '历史/模型因果边仅作为待验证假设；未通过独立证据协议，不得表述为已验证因果。',
    }));
  }

  private readCausalAssertions(
    db: Database.Database, fieldCodes: Set<string>, labels: Set<string>,
    scope: { process_code: string; batch_id: string }, snapshotId: string,
  ): RootCauseEvidenceLink[] {
    let rows: CausalAssertionRow[] = [];
    try {
      rows = db.prepare(`
        SELECT * FROM causal_assertion_revisions
        WHERE process_code=? ORDER BY assertion_key, revision DESC
      `).all(scope.process_code) as CausalAssertionRow[];
    } catch {
      return [];
    }
    const latest = new Map<string, CausalAssertionRow>();
    for (const row of rows) {
      const current = latest.get(row.assertion_key);
      if (!current || row.revision > current.revision) latest.set(row.assertion_key, row);
    }
    return [...latest.values()].filter(row => {
      let assetScope: JsonRecord | null = null;
      try { assetScope = object(JSON.parse(row.asset_scope_json)); } catch { assetScope = null; }
      const scopedFields = array(assetScope?.field_codes).filter((value): value is string => typeof value === 'string');
      return fieldCodes.has(row.parent_ref) || fieldCodes.has(row.child_ref)
        || labels.has(row.parent_ref) || labels.has(row.child_ref)
        || scopedFields.some(field => fieldCodes.has(field));
    }).map(row => {
      const effect = object(parseJson(row.effect_json));
      const review = object(parseJson(row.review_json));
      const assertion = object(parseJson(row.assertion_json));
      const family: RootCauseEvidenceType = row.evidence_family === 'MECHANISM' ? 'MECHANISM_ASSERTION'
        : row.evidence_family === 'OPERATIONAL_EVENT' ? 'EVENT_OBSERVATION'
          : row.evidence_family === 'STATISTICAL_ASSOCIATION' ? 'STATISTICAL_ASSOCIATION'
            : row.evidence_family === 'MODEL_ATTRIBUTION' ? 'MODEL_ATTRIBUTION'
              : row.evidence_family === 'CAUSAL_VALIDATED' && row.status === 'VALIDATED' && row.claim_level === 'VALIDATED'
                ? 'CAUSAL_VALIDATED' : 'CAUSAL_HYPOTHESIS';
      const claimLevel: RootCauseClaimLevel = family === 'CAUSAL_VALIDATED' ? 'VALIDATED'
        : family === 'EVENT_OBSERVATION' ? 'OBSERVED'
          : family === 'MECHANISM_ASSERTION' || family === 'STATISTICAL_ASSOCIATION' ? 'RELATED' : 'INFERRED';
      const estimate = clamp01(effect?.estimate);
      const interval = object(effect?.interval)
        ? { low: numberOrNull(object(effect?.interval)!.low), high: numberOrNull(object(effect?.interval)!.high) }
        : null;
      const strengthSemantics: RootCauseStrengthSemantic = family === 'STATISTICAL_ASSOCIATION'
        ? 'STATISTICAL_EFFECT' : 'CONDITIONAL_PROBABILITY';
      const conflictCodes = array(assertion?.conflict_codes).filter((value): value is string => typeof value === 'string');
      const degradation = row.degradation_code ? `，状态 ${row.status}（${row.degradation_code}）` : '';
      const conflict = conflictCodes.length > 0 ? `，冲突：${conflictCodes.join('、')}` : '';
      return {
        link_id: `causal-assertion:${row.revision_id}`,
        from_ref: row.parent_ref,
        to_ref: row.child_ref,
        evidence_type: family,
        claim_level: claimLevel,
        strength: estimate,
        strength_semantics: strengthSemantics,
        lag_seconds: numberOrNull(row.lag_seconds),
        applicable_scope: {
          process_code: row.process_code,
          batch_id: scope.batch_id,
          condition_codes: array(parseJson(row.condition_codes_json)).filter((value): value is string => typeof value === 'string').sort(compareText),
        },
        evidence_count: 1,
        interval,
        last_reviewed_at: text(review?.reviewed_at),
        source_ref: `${snapshotId}:causal_assertion:${row.revision_id}`,
        statement: `时态因果断言 ${row.assertion_key} rev${row.revision}；效应方向 ${text(effect?.direction) ?? 'UNKNOWN'}${degradation}${conflict}。${claimLevel === 'VALIDATED' ? '已满足显式验证协议。' : '仅支持关联或待验证推断，不得视为已验证因果。'}`,
      };
    }).sort((left, right) => compareText(left.link_id, right.link_id));
  }

  private readModelAttributions(db: Database.Database, taskId: number, fieldCodes: Set<string>): RootCauseModelAttribution[] {
    let row: PredictionRow | undefined;
    try {
      row = db.prepare(`SELECT task_id,shap_json,model_version,computed_at FROM ml_prediction_results WHERE task_id=? ORDER BY computed_at DESC,id DESC LIMIT 1`).get(taskId) as PredictionRow | undefined;
    } catch {
      return [];
    }
    const parsed = object(parseJson(row?.shap_json ?? null));
    const candidates = array(parsed?.shap_values ?? parsed?.top_features);
    return candidates.map((value, index) => {
      const item = object(value);
      const featureRef = text(item?.field_code ?? item?.feature);
      if (!item || !featureRef || (fieldCodes.size > 0 && !fieldCodes.has(featureRef))) return null;
      const shapValue = numberOrNull(item.shap_value ?? item.contribution);
      return {
        feature_ref: featureRef,
        feature_name: text(item.feature_name ?? item.feature_label),
        shap_value: shapValue,
        magnitude: shapValue == null ? null : Math.abs(shapValue),
        direction: directionForShap(shapValue),
        evidence_type: 'MODEL_ATTRIBUTION' as const,
        claim_level: 'INFERRED' as const,
        source_ref: `ml_prediction_results:${taskId}:shap:${index + 1}`,
        model_version: row?.model_version ?? null,
        statement: 'SHAP 是模型归因，不是统计因果或现场确认。',
      };
    }).filter((item): item is RootCauseModelAttribution => item !== null);
  }
}

export const rootCauseEvidencePathService = new RootCauseEvidencePathService();
