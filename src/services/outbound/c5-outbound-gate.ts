/**
 * V6.2 C5：最终外发上下文与 HTTP body 门。
 *
 * C5 不是另一个上下文 builder。它只接受已经由 C2/C3/C4/M8 生成的对象，
 * 做最后一次可解释的字段投影、预算复验和响应证据校验。这样“上下文包
 * 看起来合规、但拼上 prompt 后超限”以及“模型自造 evidence id”都会在
 * 真实 HTTP body 出境前被阻断。
 */
import crypto from 'crypto';
import { estimateTokens } from './http-transport';

export const C5_OUTBOUND_CONTRACT = 'outbound_context.v6.2' as const;
export const C5_OUTBOUND_SCHEMA_VERSION = 'v6.2-c5.1' as const;
export const C5_RESPONSE_SCHEMA_VERSION = 'v6.2-c5-response.v1' as const;
export const C5_CANONICAL_GRAPH_BLOCK_MARKER = '[Section 2: Spatial Topology Network]';

export type C5FieldClassification = 'A' | 'B' | 'C' | 'UNKNOWN';
export type C5EvidenceRefType = 'DERIVED_CONTEXT' | 'FIELD_CODE' | 'TEMPORAL_SUMMARY' | 'GRAPH_PROJECTION';
export type C5EvidenceRefStatus = 'REGISTERED' | 'DERIVED';

export interface C5EvidenceReference {
  ref_id: string;
  ref_type: C5EvidenceRefType;
  sha256: string;
  status: C5EvidenceRefStatus;
  field_code?: string;
}

export interface C5FieldInventoryItem {
  field_code: string;
  classification: C5FieldClassification;
  included: boolean;
  priority: number;
  occurrences: number;
  reason?: string;
}

export interface C5DropReason {
  path: string;
  reason_code: string;
  priority: number;
  field_code?: string;
}

export interface C5OutboundBudgetReport {
  allowed: boolean;
  blocked_reasons: string[];
  token_estimate: number;
  byte_size: number;
  max_tokens: number;
  max_bytes: number;
  cost_estimate: number | null;
  cost_per_kilo_token: number | null;
  max_cost: number | null;
  cost_status: 'CONFIGURED' | 'NOT_CONFIGURED' | 'NOT_APPLICABLE' | 'EXCEEDED';
  payload_sha256: string;
  final_body_sha256?: string;
  final_body_bytes?: number;
  final_body_tokens?: number;
  session_used_tokens?: number;
  session_remaining_tokens?: number;
  graph_block_count: number;
  expected_graph_block_count: number;
  drops: C5DropReason[];
}

export interface C5OutboundContextResult {
  contract: typeof C5_OUTBOUND_CONTRACT;
  schema_version: typeof C5_OUTBOUND_SCHEMA_VERSION;
  payload: Record<string, unknown>;
  field_inventory: C5FieldInventoryItem[];
  evidence_references: C5EvidenceReference[];
  allowed_evidence_field_codes: string[];
  response_instruction: string;
  report: C5OutboundBudgetReport;
  canonical_hash: string;
}

export interface C5OutboundContextInput {
  payload: Record<string, unknown>;
  is_cloud: boolean;
  token_budget: number;
  max_request_bytes: number;
  cost_per_kilo_token?: number;
  max_cost?: number;
  field_classifications?: Record<string, C5FieldClassification | string>;
  evidence_references?: C5EvidenceReference[];
  derived_context_ref?: { ref_id: string; sha256: string };
  expected_graph_block_count?: number;
}

export interface C5FinalBodyInput {
  body: string;
  messages: Array<{ role: string; content: string }>;
  is_cloud: boolean;
  token_budget: number;
  max_request_bytes: number;
  session_used_tokens?: number;
  reserved_output_tokens?: number;
  cost_per_kilo_token?: number;
  max_cost?: number;
  expected_graph_block_count: number;
}

export interface C5FinalBodyResult {
  allowed: boolean;
  report: C5OutboundBudgetReport;
}

export interface C5ResponseValidationResult {
  valid: boolean;
  schema_valid: boolean;
  invalid_evidence_refs: string[];
  missing_evidence_count: number;
  errors: string[];
}

const RAW_HISTORIAN_KEYS = new Set([
  'observations', 'historian_points', 'raw_points', 'raw_series', 'time_series',
  'samples', 'sample_points', 'sampled_at', 'timestamp', 'timestamps',
]);

const FORBIDDEN_PROVENANCE_KEYS = new Set([
  'source_system', 'source_tag', 'lineage_id', 'transformation_history',
  'file_path', 'absolute_path', 'filesystem_path', 'path',
]);

const STRUCTURAL_IDENTIFIER_KEYS = new Set([
  'plant_code', 'node_id', 'node_code', 'display_name', 'unit_name',
  'area_name', 'stage_name', 'material_batch_code', 'supplier_code',
]);

const PRIORITY_BY_KEY: Record<string, number> = {
  task_summary: 100,
  layer6_constraint_boundary: 96,
  data_quality: 94,
  lag_config: 92,
  temporal_summary: 90,
  evidence_registry: 90,
  event_timeline: 84,
  semantic_summary: 82,
  causal_evidence: 80,
  causal_topology: 78,
  layer5_product_quality: 76,
  layer3_process_dynamic: 72,
  layer2_raw_material: 70,
  layer4_intermediate: 66,
  layer1_static: 60,
  cycle_context: 58,
  computed_fields: 52,
  golden_batch_deltas: 45,
  negative_experience_summary: 40,
};

const LOW_PRIORITY_TOP_LEVEL_KEYS = [
  'negative_experience_summary',
  'golden_batch_deltas',
  'computed_fields',
  'cycle_context',
  'layer1_static',
  'layer4_intermediate',
  'causal_evidence',
  'causal_topology',
  'semantic_summary',
  'event_timeline',
  'layer2_raw_material',
  'layer3_process_dynamic',
  'layer5_product_quality',
] as const;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map(key => [key, stableValue(record[key])]));
}

function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

function classificationOf(
  fieldCode: string,
  value: Record<string, unknown>,
  classifications: Record<string, C5FieldClassification | string>,
): C5FieldClassification {
  const configured = String(classifications[fieldCode] ?? '').toUpperCase();
  if (configured === 'A' || configured === 'B' || configured === 'C') return configured;
  if (value.is_external_send === false || value.is_external_send === 0) return 'C';
  return 'UNKNOWN';
}

function keyPriority(key: string, parentPriority: number): number {
  return PRIORITY_BY_KEY[key] ?? parentPriority;
}

function pathToString(path: string[]): string {
  return path.length === 0 ? '$' : '$.' + path.join('.');
}

function collectFieldInventory(
  value: unknown,
  classifications: Record<string, C5FieldClassification | string>,
  out: Map<string, C5FieldInventoryItem>,
  path: string[] = [],
  inheritedPriority = 50,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectFieldInventory(item, classifications, out, [...path, String(index)], inheritedPriority));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  const priority = keyPriority(path[path.length - 1] ?? '', inheritedPriority);
  if (typeof record.field_code === 'string' && record.field_code.trim()) {
    const fieldCode = record.field_code.trim();
    const classification = classificationOf(fieldCode, record, classifications);
    const existing = out.get(fieldCode);
    if (existing) {
      existing.occurrences += 1;
      existing.priority = Math.max(existing.priority, priority);
      if (classification === 'C') existing.classification = classification;
      if (classification === 'C') existing.included = false;
    } else {
      out.set(fieldCode, {
        field_code: fieldCode,
        classification,
        included: classification !== 'C',
        priority,
        occurrences: 1,
        ...(classification === 'C' ? { reason: 'C5_CLASS_C_BLOCKED' } : {}),
      });
    }
  }
  for (const [key, child] of Object.entries(record)) {
    collectFieldInventory(child, classifications, out, [...path, key], keyPriority(key, priority));
  }
}

function projectValue(
  value: unknown,
  options: {
    isCloud: boolean;
    classifications: Record<string, C5FieldClassification | string>;
    drops: C5DropReason[];
  },
  path: string[] = [],
  inheritedPriority = 50,
): unknown {
  if (Array.isArray(value)) {
    const projected: unknown[] = [];
    value.forEach((item, index) => {
      const itemPath = [...path, String(index)];
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.field_code === 'string' && rec.field_code.trim()) {
          const cls = classificationOf(rec.field_code.trim(), rec, options.classifications);
          if (options.isCloud && cls === 'C') {
            options.drops.push({ path: pathToString(itemPath), reason_code: 'C5_CLASS_C_BLOCKED', priority: inheritedPriority, field_code: rec.field_code.trim() });
            return;
          }
          if (options.isCloud && (rec.is_external_send === false || rec.is_external_send === 0)) {
            options.drops.push({ path: pathToString(itemPath), reason_code: 'C5_NOT_AUTHORIZED_FOR_EXTERNAL_SEND', priority: inheritedPriority, field_code: rec.field_code.trim() });
            return;
          }
        }
      }
      const child = projectValue(item, options, itemPath, inheritedPriority);
      if (child !== undefined) projected.push(child);
    });
    return projected.length > 0 ? projected : undefined;
  }
  if (!value || typeof value !== 'object') return value;

  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const orderedKeys = Object.keys(record).sort((left, right) => {
    const p = keyPriority(right, inheritedPriority) - keyPriority(left, inheritedPriority);
    return p || left.localeCompare(right);
  });

  for (const key of orderedKeys) {
    const childPath = [...path, key];
    const priority = keyPriority(key, inheritedPriority);
    if (RAW_HISTORIAN_KEYS.has(key)) {
      options.drops.push({ path: pathToString(childPath), reason_code: 'C5_RAW_HISTORIAN_SERIES_BLOCKED', priority });
      continue;
    }
    if (FORBIDDEN_PROVENANCE_KEYS.has(key)) {
      options.drops.push({ path: pathToString(childPath), reason_code: 'C5_PROVENANCE_IDENTIFIER_BLOCKED', priority });
      continue;
    }
    if (options.isCloud && STRUCTURAL_IDENTIFIER_KEYS.has(key)) {
      options.drops.push({ path: pathToString(childPath), reason_code: 'C5_STRUCTURAL_IDENTIFIER_BLOCKED', priority });
      continue;
    }
    if (key === 'is_external_send') continue;
    const child = projectValue(record[key], options, childPath, priority);
    if (child !== undefined) out[key] = child;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function validEvidenceReference(ref: C5EvidenceReference): boolean {
  return !!ref && typeof ref.ref_id === 'string' && ref.ref_id.length > 0
    && ['DERIVED_CONTEXT', 'FIELD_CODE', 'TEMPORAL_SUMMARY', 'GRAPH_PROJECTION'].includes(ref.ref_type)
    && ['REGISTERED', 'DERIVED'].includes(ref.status)
    && isSha256(ref.sha256)
    && (ref.field_code === undefined || (typeof ref.field_code === 'string' && ref.field_code.length > 0));
}

function uniqueEvidenceReferences(input: C5OutboundContextInput, fieldCodes: string[]): C5EvidenceReference[] {
  const refs: C5EvidenceReference[] = [];
  for (const ref of input.evidence_references ?? []) {
    if (validEvidenceReference(ref)) refs.push({ ...ref });
  }
  if (input.derived_context_ref && isSha256(input.derived_context_ref.sha256)) {
    refs.push({
      ref_id: input.derived_context_ref.ref_id,
      ref_type: 'DERIVED_CONTEXT',
      sha256: input.derived_context_ref.sha256,
      status: 'DERIVED',
    });
  }
  for (const fieldCode of fieldCodes) {
    refs.push({ ref_id: `field:${fieldCode}`, ref_type: 'FIELD_CODE', sha256: sha256(fieldCode), status: 'REGISTERED', field_code: fieldCode });
  }
  const seen = new Set<string>();
  return refs.filter(ref => {
    const key = `${ref.ref_type}:${ref.ref_id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => `${a.ref_type}:${a.ref_id}`.localeCompare(`${b.ref_type}:${b.ref_id}`));
}

function addDrop(drops: C5DropReason[], path: string, reasonCode: string, priority: number): void {
  drops.push({ path, reason_code: reasonCode, priority });
}

function trimPayloadToBudget(
  payload: Record<string, unknown>,
  tokenBudget: number,
  maxBytes: number,
  drops: C5DropReason[],
): { payload: Record<string, unknown>; tokenEstimate: number; byteSize: number } {
  const measure = (candidate: Record<string, unknown>) => {
    const json = JSON.stringify(candidate);
    return { tokenEstimate: estimateTokens(json), byteSize: Buffer.byteLength(json, 'utf8') };
  };
  let current = { ...payload };
  let measured = measure(current);
  if (measured.tokenEstimate <= tokenBudget && measured.byteSize <= maxBytes) return { payload: current, ...measured };

  for (const key of LOW_PRIORITY_TOP_LEVEL_KEYS) {
    if (!(key in current)) continue;
    delete current[key];
    addDrop(drops, `$.${key}`, 'C5_BUDGET_LOW_PRIORITY_DROP', PRIORITY_BY_KEY[key] ?? 0);
    measured = measure(current);
    if (measured.tokenEstimate <= tokenBudget && measured.byteSize <= maxBytes) return { payload: current, ...measured };
  }

  // 仍超限时只从非保护层数组尾部删条目。数组顺序由 C2/C3 保证稳定，
  // 因而同一输入每次都会删除同一批低优先级尾项。
  const arrayKeys = ['layer1_static', 'layer4_intermediate', 'layer2_raw_material', 'layer3_process_dynamic', 'layer5_product_quality'];
  for (const key of arrayKeys) {
    const arr = current[key];
    if (!Array.isArray(arr)) continue;
    while (arr.length > 0) {
      arr.pop();
      addDrop(drops, `$.${key}[]`, 'C5_BUDGET_ARRAY_ITEM_DROP', PRIORITY_BY_KEY[key] ?? 0);
      measured = measure(current);
      if (measured.tokenEstimate <= tokenBudget && measured.byteSize <= maxBytes) return { payload: current, ...measured };
    }
  }
  return { payload: current, ...measured };
}

function makeResponseInstruction(fieldCodes: string[]): string {
  const codes = fieldCodes.slice(0, 200).join(', ') || '无已登记字段';
  return [
    `【C5 结构化响应契约 ${C5_RESPONSE_SCHEMA_VERSION}】`,
    '根对象必须包含 schema_version、result_summary、recommendations、predicted_results、risk_analysis、explanations、diagnostic_findings。',
    'recommendations[].suggestion_five_part.evidence_fields[].field_code 只能引用已登记字段；不得创建 evidence_id、字段或数值作为事实。',
    `已登记 evidence field_code：${codes}`,
    '缺少证据时填 evidence_fields: [] 并说明 evidence_missing，不得用自然语言伪造证据引用。',
  ].join('\n');
}

export function buildC5OutboundContext(input: C5OutboundContextInput): C5OutboundContextResult {
  const tokenBudget = Number.isFinite(input.token_budget) ? Math.floor(input.token_budget) : 0;
  const maxBytes = Number.isFinite(input.max_request_bytes) ? Math.floor(input.max_request_bytes) : 0;
  const classifications = input.field_classifications ?? {};
  const inventoryMap = new Map<string, C5FieldInventoryItem>();
  collectFieldInventory(input.payload, classifications, inventoryMap);
  const inventory = [...inventoryMap.values()].sort((a, b) => b.priority - a.priority || a.field_code.localeCompare(b.field_code));
  const allowedFieldCodes = inventory.filter(item => item.included).map(item => item.field_code).sort();
  const drops: C5DropReason[] = [];
  const projected = projectValue(input.payload, {
    isCloud: input.is_cloud,
    classifications,
    drops,
  }) as Record<string, unknown> | undefined;
  let basePayload: Record<string, unknown> = projected && typeof projected === 'object' ? projected : {};
  const refs = uniqueEvidenceReferences(input, allowedFieldCodes);
  const evidenceRegistry = refs.map(ref => ({
    ref_id: ref.ref_id,
    ref_type: ref.ref_type,
    status: ref.status,
    ...(ref.field_code ? { field_code: ref.field_code } : {}),
  }));
  basePayload = {
    ...basePayload,
    evidence_registry: evidenceRegistry,
    response_schema: C5_RESPONSE_SCHEMA_VERSION,
  };
  const trimmed = trimPayloadToBudget(basePayload, tokenBudget, maxBytes, drops);
  const payloadJson = JSON.stringify(trimmed.payload);
  const tokenEstimate = trimmed.tokenEstimate;
  const byteSize = trimmed.byteSize;
  const costPerK = typeof input.cost_per_kilo_token === 'number' && Number.isFinite(input.cost_per_kilo_token) && input.cost_per_kilo_token >= 0
    ? input.cost_per_kilo_token : null;
  const costEstimate = costPerK === null ? null : Number(((tokenEstimate / 1000) * costPerK).toFixed(6));
  const costStatus: C5OutboundBudgetReport['cost_status'] = !input.is_cloud
    ? 'NOT_APPLICABLE'
    : costPerK === null
      ? 'NOT_CONFIGURED'
      : (typeof input.max_cost === 'number' && costEstimate !== null && costEstimate > input.max_cost ? 'EXCEEDED' : 'CONFIGURED');
  const blockedReasons: string[] = [];
  if (tokenBudget <= 0 || tokenEstimate > tokenBudget) blockedReasons.push('C5_CONTEXT_TOKEN_BUDGET_EXCEEDED');
  if (maxBytes <= 0 || byteSize > maxBytes) blockedReasons.push('C5_CONTEXT_BYTE_BUDGET_EXCEEDED');
  if (input.is_cloud && costStatus === 'NOT_CONFIGURED') blockedReasons.push('C5_COST_PRICE_NOT_CONFIGURED');
  if (costStatus === 'EXCEEDED') blockedReasons.push('C5_COST_LIMIT_EXCEEDED');
  if ((input.expected_graph_block_count ?? 0) > 1) blockedReasons.push('C5_MULTIPLE_GRAPH_BLOCKS_REQUESTED');
  if ((input.evidence_references ?? []).some(ref => !validEvidenceReference(ref))) blockedReasons.push('C5_INVALID_REGISTERED_EVIDENCE_REFERENCE');
  const report: C5OutboundBudgetReport = {
    allowed: blockedReasons.length === 0,
    blocked_reasons: blockedReasons,
    token_estimate: tokenEstimate,
    byte_size: byteSize,
    max_tokens: tokenBudget,
    max_bytes: maxBytes,
    cost_estimate: costEstimate,
    cost_per_kilo_token: costPerK,
    max_cost: typeof input.max_cost === 'number' ? input.max_cost : null,
    cost_status: costStatus,
    payload_sha256: sha256(payloadJson),
    graph_block_count: input.expected_graph_block_count ?? 0,
    expected_graph_block_count: input.expected_graph_block_count ?? 0,
    drops,
  };
  const resultBase = {
    contract: C5_OUTBOUND_CONTRACT,
    schema_version: C5_OUTBOUND_SCHEMA_VERSION,
    payload: trimmed.payload,
    field_inventory: inventory,
    evidence_references: refs,
    allowed_evidence_field_codes: allowedFieldCodes,
    response_instruction: makeResponseInstruction(allowedFieldCodes),
    report,
  };
  return { ...resultBase, canonical_hash: sha256(stableJson(resultBase)) };
}

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while (true) {
    const index = text.indexOf(needle, offset);
    if (index < 0) return count;
    count += 1;
    offset = index + needle.length;
  }
}

export function countC5CanonicalGraphBlocks(body: string): number {
  const sectionCount = countOccurrences(body, C5_CANONICAL_GRAPH_BLOCK_MARKER);
  const explicitContractCount = countOccurrences(body, 'canonical_graph_block.v1');
  return sectionCount + explicitContractCount;
}

export function validateC5FinalOutboundBody(input: C5FinalBodyInput): C5FinalBodyResult {
  const bodyBytes = Buffer.byteLength(input.body, 'utf8');
  const messageText = input.messages.map(message => message.content).join('\n');
  const bodyTokens = estimateTokens(messageText);
  const graphBlockCount = countC5CanonicalGraphBlocks(input.body);
  const expectedGraphBlockCount = Math.max(0, Math.floor(input.expected_graph_block_count));
  const sessionUsed = Number.isFinite(input.session_used_tokens) ? Math.max(0, Math.floor(input.session_used_tokens as number)) : 0;
  const reservedOutput = Number.isFinite(input.reserved_output_tokens) ? Math.max(0, Math.floor(input.reserved_output_tokens as number)) : 0;
  const sessionRemaining = input.token_budget - sessionUsed;
  const costPerK = typeof input.cost_per_kilo_token === 'number' && Number.isFinite(input.cost_per_kilo_token) && input.cost_per_kilo_token >= 0
    ? input.cost_per_kilo_token : null;
  const costEstimate = costPerK === null ? null : Number(((bodyTokens / 1000) * costPerK).toFixed(6));
  const costStatus: C5OutboundBudgetReport['cost_status'] = !input.is_cloud
    ? 'NOT_APPLICABLE'
    : costPerK === null
      ? 'NOT_CONFIGURED'
      : (typeof input.max_cost === 'number' && costEstimate !== null && costEstimate > input.max_cost ? 'EXCEEDED' : 'CONFIGURED');
  const blockedReasons: string[] = [];
  if (bodyBytes > input.max_request_bytes) blockedReasons.push('C5_FINAL_BODY_BYTES_EXCEEDED');
  if (bodyTokens + reservedOutput > sessionRemaining) blockedReasons.push('C5_FINAL_BODY_TOKEN_BUDGET_EXCEEDED');
  if (graphBlockCount !== expectedGraphBlockCount) blockedReasons.push('C5_CANONICAL_GRAPH_BLOCK_COUNT_MISMATCH');
  if (input.is_cloud && costStatus === 'NOT_CONFIGURED') blockedReasons.push('C5_COST_PRICE_NOT_CONFIGURED');
  if (costStatus === 'EXCEEDED') blockedReasons.push('C5_COST_LIMIT_EXCEEDED');
  let bodyJson: unknown = null;
  try { bodyJson = JSON.parse(input.body); } catch { blockedReasons.push('C5_FINAL_BODY_NOT_JSON'); }
  if (!bodyJson || typeof bodyJson !== 'object') blockedReasons.push('C5_FINAL_BODY_SCHEMA_INVALID');
  const report: C5OutboundBudgetReport = {
    allowed: blockedReasons.length === 0,
    blocked_reasons: blockedReasons,
    token_estimate: bodyTokens,
    byte_size: bodyBytes,
    max_tokens: Math.max(0, sessionRemaining - reservedOutput),
    max_bytes: input.max_request_bytes,
    cost_estimate: costEstimate,
    cost_per_kilo_token: costPerK,
    max_cost: typeof input.max_cost === 'number' ? input.max_cost : null,
    cost_status: costStatus,
    payload_sha256: sha256(input.body),
    final_body_sha256: sha256(input.body),
    final_body_bytes: bodyBytes,
    final_body_tokens: bodyTokens,
    session_used_tokens: sessionUsed,
    session_remaining_tokens: sessionRemaining,
    graph_block_count: graphBlockCount,
    expected_graph_block_count: expectedGraphBlockCount,
    drops: [],
  };
  return { allowed: report.allowed, report };
}

function collectEvidenceValues(value: unknown, fieldCodes: Set<string>, refIds: Set<string>, invalid: string[], missing: { count: number }): void {
  if (Array.isArray(value)) {
    value.forEach(item => collectEvidenceValues(item, fieldCodes, refIds, invalid, missing));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.evidence_fields)) {
    if (record.evidence_fields.length === 0) missing.count += 1;
    for (const item of record.evidence_fields) {
      if (!item || typeof item !== 'object') {
        invalid.push('evidence_fields:<non-object>');
        continue;
      }
      const code = String((item as Record<string, unknown>).field_code ?? '');
      if (!code || !fieldCodes.has(code)) invalid.push(code || 'evidence_fields:<missing-field-code>');
    }
  }
  for (const key of ['evidence_refs', 'evidence_references']) {
    if (!Array.isArray(record[key])) continue;
    for (const item of record[key] as unknown[]) {
      const refId = item && typeof item === 'object'
        ? String((item as Record<string, unknown>).ref_id ?? (item as Record<string, unknown>).evidence_id ?? '')
        : '';
      if (!refId || !refIds.has(refId)) invalid.push(refId || `${key}:<missing-ref-id>`);
    }
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === 'evidence_fields' || key === 'evidence_refs' || key === 'evidence_references') continue;
    collectEvidenceValues(child, fieldCodes, refIds, invalid, missing);
  }
}

export function validateC5StructuredResponse(
  response: unknown,
  allowedEvidenceFieldCodes: string[],
  evidenceReferences: C5EvidenceReference[] = [],
): C5ResponseValidationResult {
  const errors: string[] = [];
  const invalidEvidenceRefs: string[] = [];
  const missing = { count: 0 };
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return { valid: false, schema_valid: false, invalid_evidence_refs: [], missing_evidence_count: 0, errors: ['C5_RESPONSE_ROOT_NOT_OBJECT'] };
  }
  const root = response as Record<string, unknown>;
  const schemaVersion = String(root.schema_version ?? '');
  if (schemaVersion && schemaVersion !== 'v2' && schemaVersion !== C5_RESPONSE_SCHEMA_VERSION) {
    errors.push('C5_RESPONSE_SCHEMA_VERSION_UNSUPPORTED');
  }
  if (root.recommendations !== undefined && !Array.isArray(root.recommendations)) errors.push('C5_RESPONSE_RECOMMENDATIONS_NOT_ARRAY');
  if (root.predicted_results !== undefined && !Array.isArray(root.predicted_results)) errors.push('C5_RESPONSE_PREDICTED_RESULTS_NOT_ARRAY');
  if (root.diagnostic_findings !== undefined && !Array.isArray(root.diagnostic_findings)) errors.push('C5_RESPONSE_DIAGNOSTIC_FINDINGS_NOT_ARRAY');
  const fieldCodes = new Set(allowedEvidenceFieldCodes);
  const refIds = new Set(evidenceReferences.filter(validEvidenceReference).map(ref => ref.ref_id));
  for (const ref of evidenceReferences.filter(validEvidenceReference)) {
    if (ref.field_code) fieldCodes.add(ref.field_code);
  }
  collectEvidenceValues(root, fieldCodes, refIds, invalidEvidenceRefs, missing);
  if (invalidEvidenceRefs.length > 0) errors.push('C5_RESPONSE_EVIDENCE_REFERENCE_NOT_REGISTERED');
  return {
    valid: errors.length === 0,
    schema_valid: errors.every(error => !error.startsWith('C5_RESPONSE_EVIDENCE')),
    invalid_evidence_refs: [...new Set(invalidEvidenceRefs)],
    missing_evidence_count: missing.count,
    errors,
  };
}

