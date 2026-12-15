/**
 * W3-4：只读工艺拓扑派生。此层不读现场观测、不批准模型，也不求解 WLS。
 * Edge ID uniquely identifies a stream; an unbound stream is a latent column, never a zero reading.
 */
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { dimensionKey } from './industrial-quantity';
import { MAPPING_CONFIDENCE_FLOOR } from '../shared/types/industrial-semantics';

export const GRAPH_MASS_FLOW_DIMENSION = dimensionKey({ m: 1, t: -1 });
export const GRAPH_MASS_FLOW_BASE_UNIT = 'kg/h';

export interface GraphBalanceNode {
  node_id: string;
  process_code: string | null;
  is_active: number;
  node_type?: string | null;
  equipment_class?: string | null;
  has_level_measurement?: boolean;
}

export interface GraphBalanceEdge {
  edge_id: string;
  from_node: string;
  to_node: string;
  edge_type: string;
  is_active: number;
  linked_flow_field_code?: string | null;
}

export interface GraphBalanceField {
  field_code: string;
  process_code: string | null;
  canonical_unit: string | null;
  quantity_kind: string;
  mapping_status: string;
  mapping_confidence: number | null;
  basis_mass_or_molar: string | null;
  value_semantics: string | null;
  basis_dry_or_wet?: string | null;
  dimension: string | null;
  base_unit: string | null;
  /** Absolute configured precision, already converted to base_unit. Null means no usable declared precision. */
  precision_abs: number | null;
  default_precision_relative: number | null;
}

export interface GraphBalanceVariable {
  term_id: string;
  edge_id: string;
  field_code: string | null;
  canonical_unit: string | null;
  base_unit: string;
  basis_dry_or_wet: string | null;
  precision_abs: number | null;
  /** Provisionally usable for hints only; never evidence of physical calibration. */
  default_precision_relative: number | null;
}

export interface GraphBalanceTerm {
  term_id: string;
  field_code: string | null;
  coefficient: 1 | -1;
}

export interface GraphBalanceDefinition {
  process_code: string;
  base_unit: string;
  variables: GraphBalanceVariable[];
  equations: Array<{ node_id: string; terms: GraphBalanceTerm[] }>;
}

export type GraphBalanceDiagnosticCode =
  | 'EDGE_OUTSIDE_ACTIVE_PROCESS' | 'SELF_LOOP_EXCLUDED' | 'AMBIGUOUS_GRAPH_ID'
  | 'FLOW_FIELD_REUSED' | 'FLOW_FIELD_NOT_IN_PROCESS' | 'FLOW_FIELD_NOT_CONFIRMED'
  | 'FLOW_MASS_BASIS_UNCONFIRMED' | 'FLOW_DRY_WET_BASIS_UNCONFIRMED'
  | 'FLOW_CANONICAL_UNIT_MISSING' | 'FLOW_DIMENSION_INCOMPATIBLE' | 'FLOW_SEMANTICS_INCOMPATIBLE' | 'UNBOUND_FLOW'
  | 'STORAGE_EXCLUDED' | 'EQUATION_BASIS_MISMATCH' | 'LATENT_BASIS_MISMATCH' | 'EQUATION_INCOMPLETE' | 'NODE_MISSING_DIRECTION' | 'NO_VALID_EQUATION';

export interface GraphBalanceDiagnostic {
  code: GraphBalanceDiagnosticCode;
  node_id?: string;
  edge_id?: string;
  field_code?: string;
}

export interface GraphBalanceInput {
  process_code: string;
  nodes: readonly GraphBalanceNode[];
  edges: readonly GraphBalanceEdge[];
  fields: readonly GraphBalanceField[];
}

export interface GraphBalanceDerivation {
  process_code: string;
  definition: GraphBalanceDefinition | null;
  diagnostics: GraphBalanceDiagnostic[];
  fingerprint: string;
}

const compareId = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const BOUNDARY_TYPES = new Set(['source', 'sink', 'sample', 'sensor', 'utility', 'input', 'output']);
const STORAGE_TYPE = /(?:^|[_-])(?:tank|silo|storage|hopper)(?:$|[_-])/i;

function indexUnique<T>(rows: readonly T[], idOf: (row: T) => string): { byId: Map<string, T>; duplicate: Set<string> } {
  const byId = new Map<string, T>();
  const duplicate = new Set<string>();
  for (const row of rows) {
    const id = idOf(row);
    if (byId.has(id)) duplicate.add(id);
    byId.set(id, row);
  }
  return { byId, duplicate };
}

function positive(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

export function deriveGraphBalance(input: GraphBalanceInput): GraphBalanceDerivation {
  const { process_code } = input;
  const diagnostics: GraphBalanceDiagnostic[] = [];
  const nodeIndex = indexUnique(input.nodes.filter(n => n.is_active === 1 && n.process_code === process_code), n => n.node_id);
  const material = input.edges.filter(e => e.is_active === 1 && e.edge_type === 'material'
    && (nodeIndex.byId.has(e.from_node) || nodeIndex.byId.has(e.to_node)));
  const edgeIndex = indexUnique(material, e => e.edge_id);
  const fieldIndex = indexUnique(input.fields.filter(f => f.process_code === process_code), f => f.field_code);
  const variableById = new Map<string, GraphBalanceVariable>();
  const incidentByNode = new Map<string, GraphBalanceTerm[]>();
  const incompleteNodes = new Set<string>(nodeIndex.duplicate);
  const bindings = new Map<string, Set<string>>();

  for (const e of material) {
    const field = e.linked_flow_field_code?.trim();
    if (!field || e.from_node === e.to_node || !nodeIndex.byId.has(e.from_node) || !nodeIndex.byId.has(e.to_node)) continue;
    const ids = bindings.get(field) ?? new Set<string>();
    ids.add(e.edge_id);
    bindings.set(field, ids);
  }
  for (const node of [...nodeIndex.duplicate].sort(compareId)) diagnostics.push({ code: 'AMBIGUOUS_GRAPH_ID', node_id: node });

  const invalid = (e: GraphBalanceEdge, code: GraphBalanceDiagnosticCode, field_code?: string) => {
    diagnostics.push({ code, edge_id: e.edge_id, ...(field_code ? { field_code } : {}) });
    incompleteNodes.add(e.from_node);
    incompleteNodes.add(e.to_node);
  };
  const append = (nodeId: string, term: GraphBalanceTerm) => {
    const list = incidentByNode.get(nodeId) ?? [];
    list.push(term);
    incidentByNode.set(nodeId, list);
  };

  for (const edgeId of [...edgeIndex.byId.keys()].sort(compareId)) {
    const e = edgeIndex.byId.get(edgeId)!;
    if (edgeIndex.duplicate.has(edgeId)) {
      // Every occurrence is suspect, including endpoints of the non-selected duplicates.
      for (const candidate of material) if (candidate.edge_id === edgeId) {
        incompleteNodes.add(candidate.from_node);
        incompleteNodes.add(candidate.to_node);
      }
      diagnostics.push({ code: 'AMBIGUOUS_GRAPH_ID', edge_id: edgeId });
      continue;
    }
    if (!nodeIndex.byId.has(e.from_node) || !nodeIndex.byId.has(e.to_node)) {
      invalid(e, 'EDGE_OUTSIDE_ACTIVE_PROCESS');
      continue;
    }
    if (e.from_node === e.to_node) {
      diagnostics.push({ code: 'SELF_LOOP_EXCLUDED', edge_id: edgeId, node_id: e.from_node });
      continue;
    }

    const fieldCode = e.linked_flow_field_code?.trim() || null;
    let field: GraphBalanceField | null = null;
    if (fieldCode) {
      if ((bindings.get(fieldCode)?.size ?? 0) > 1) { invalid(e, 'FLOW_FIELD_REUSED', fieldCode); continue; }
      if (fieldIndex.duplicate.has(fieldCode)) { invalid(e, 'AMBIGUOUS_GRAPH_ID', fieldCode); continue; }
      field = fieldIndex.byId.get(fieldCode) ?? null;
      if (!field) { invalid(e, 'FLOW_FIELD_NOT_IN_PROCESS', fieldCode); continue; }
      if (!field.canonical_unit?.trim()) { invalid(e, 'FLOW_CANONICAL_UNIT_MISSING', fieldCode); continue; }
      if (field.mapping_status !== 'APPROVED' || field.mapping_confidence == null || !Number.isFinite(field.mapping_confidence)
        || field.mapping_confidence < MAPPING_CONFIDENCE_FLOOR || field.mapping_confidence > 1) {
        invalid(e,'FLOW_FIELD_NOT_CONFIRMED',fieldCode); continue;
      }
      if (field.value_semantics !== 'RATE' && field.value_semantics !== 'INSTANT') {
        invalid(e, 'FLOW_SEMANTICS_INCOMPATIBLE', fieldCode);
        continue;
      }
      if (field.quantity_kind !== 'MASS_FLOW' || field.dimension !== GRAPH_MASS_FLOW_DIMENSION
          || field.base_unit !== GRAPH_MASS_FLOW_BASE_UNIT) {
        invalid(e, 'FLOW_DIMENSION_INCOMPATIBLE', fieldCode);
        continue;
      }
      // A kg/h label proves neither an approved mass basis nor comparable wet/dry observations.
      // No fallback to the pack's unit or instrument precision may repair missing field semantics.
      if (field.basis_mass_or_molar !== 'MASS') { invalid(e,'FLOW_MASS_BASIS_UNCONFIRMED',fieldCode); continue; }
      if (field.basis_dry_or_wet !== 'WET' && field.basis_dry_or_wet !== 'DRY') {
        invalid(e,'FLOW_DRY_WET_BASIS_UNCONFIRMED',fieldCode); continue;
      }
    } else {
      diagnostics.push({ code: 'UNBOUND_FLOW', edge_id: edgeId });
    }

    const precisionAbs = field && positive(field.precision_abs) ? field.precision_abs : null;
    const fallback = field?.default_precision_relative ?? null;
    variableById.set(edgeId, {
      term_id: edgeId, edge_id: edgeId, field_code: fieldCode, canonical_unit: field?.canonical_unit ?? null,
      base_unit: GRAPH_MASS_FLOW_BASE_UNIT, basis_dry_or_wet: field?.basis_dry_or_wet ?? null, precision_abs: precisionAbs,
      default_precision_relative: precisionAbs === null && positive(fallback) && fallback <= 1 ? fallback : null,
    });
    append(e.from_node, { term_id: edgeId, field_code: fieldCode, coefficient: -1 });
    append(e.to_node, { term_id: edgeId, field_code: fieldCode, coefficient: 1 });
  }

  const equations: GraphBalanceDefinition['equations'] = [];
  const rowBasis = new Map<string, string | null>();
  for (const nodeId of [...nodeIndex.byId.keys()].sort(compareId)) {
    const n = nodeIndex.byId.get(nodeId)!;
    if (nodeIndex.duplicate.has(nodeId)) continue;
    if (n.has_level_measurement || STORAGE_TYPE.test(n.node_type ?? '') || STORAGE_TYPE.test(n.equipment_class ?? '')) {
      diagnostics.push({ code: 'STORAGE_EXCLUDED', node_id: nodeId });
      continue;
    }
    if (BOUNDARY_TYPES.has((n.node_type ?? '').toLowerCase())) continue;
    if (incompleteNodes.has(nodeId)) {
      // Missing an invalid physical term is not the same as a latent term; never balance a partial node.
      diagnostics.push({ code: 'EQUATION_INCOMPLETE', node_id: nodeId });
      continue;
    }
    const terms = incidentByNode.get(nodeId) ?? [];
    if (!terms.length) continue;
    if (!terms.some(t => t.coefficient === 1) || !terms.some(t => t.coefficient === -1)) {
      diagnostics.push({ code: 'NODE_MISSING_DIRECTION', node_id: nodeId });
      continue;
    }
    // Equal dimensions do not make wet and dry mass interchangeable. Unbound columns
    // inherit the equation's basis; a real mapped field with unknown basis does not.
    const bases = new Set(terms.filter(t => t.field_code !== null)
      .map(t => variableById.get(t.term_id)!.basis_dry_or_wet));
    if (bases.size > 1) {
      diagnostics.push({ code: 'EQUATION_BASIS_MISMATCH', node_id: nodeId });
      continue;
    }
    rowBasis.set(nodeId, bases.values().next().value ?? null);
    equations.push({ node_id: nodeId, terms });
  }

  const latentBases = new Map<string, Set<string | null>>();
  for (const row of equations) for (const term of row.terms) {
    if (term.field_code !== null) continue;
    const bases = latentBases.get(term.term_id) ?? new Set<string | null>();
    bases.add(rowBasis.get(row.node_id) ?? null);
    latentBases.set(term.term_id, bases);
  }
  const consistent = equations.filter(row => {
    const conflict = row.terms.find(t => (latentBases.get(t.term_id)?.size ?? 0) > 1);
    if (conflict) diagnostics.push({ code: 'LATENT_BASIS_MISMATCH', node_id: row.node_id, edge_id: conflict.term_id });
    return !conflict;
  });
  const used = new Set(consistent.flatMap(row => row.terms.map(t => t.term_id)));
  const variables = [...used].sort(compareId).map(id => variableById.get(id)!);
  const definition = consistent.length && variables.some(v => v.field_code !== null)
    ? { process_code, base_unit: GRAPH_MASS_FLOW_BASE_UNIT, variables, equations: consistent } : null;
  if (!definition) diagnostics.push({ code: 'NO_VALID_EQUATION' });
  return { process_code, definition, diagnostics, fingerprint: contentSha256({ process_code, definition }) };
}
