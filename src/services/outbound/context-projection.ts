import { finite, record, KINDS, validReceipt, type Kind } from '../background-evidence/contracts';
import type { TaskContextPackage } from '../../shared/types';
import { ENRICHMENT_BLOCK_KEYS } from '../analysis-enrichment-kinds';

type ContextRecord = Record<string, unknown>;

const METRIC_KEYS = [
  'field_code', 'field_name', 'unit', 'is_external_send', 'actual_value',
  'current_value', 't_minus_1', 't_minus_2', 'sample_interval_mins', 'fluctuation_value', 'hist',
];
const RESULT_KEYS = ['result_code', 'result_name', 'unit', 'current_value'];
const PRODUCT_KEYS = ['field_code', 'field_name', 'unit', 'current_value'];

function project(record: ContextRecord, keys: readonly string[]): ContextRecord {
  return Object.fromEntries(keys.filter(key => Object.prototype.hasOwnProperty.call(record, key)).map(key => [key, record[key]]));
}

function rows(value: unknown): ContextRecord[] {
  return Array.isArray(value)
    ? value.filter((row): row is ContextRecord => row !== null && typeof row === 'object' && !Array.isArray(row))
    : [];
}

/** Preserve the approved topology and transformed values after the layer strategies run. */
export function projectOutboundContextLayers(context: TaskContextPackage): void {
  if (Array.isArray(context.layer3_process_dynamic)) {
    context.layer3_process_dynamic = rows(context.layer3_process_dynamic).map(area => ({
      ...project(area, ['area_code', 'area_name']),
      stages: rows(area.stages).map(stage => ({
        ...project(stage, ['stage_code', 'stage_name']),
        units: rows(stage.units).map(unit => ({
          ...project(unit, ['unit_code', 'unit_name', 'unit_type', 'is_key_unit', 'node_id']),
          metrics: rows(unit.metrics).map(metric => project(metric, METRIC_KEYS)),
        })),
      })),
    }));
  }
  if (Array.isArray(context.layer4_intermediate)) {
    context.layer4_intermediate = rows(context.layer4_intermediate).map(row => project(row, RESULT_KEYS));
  }
  if (Array.isArray(context.layer5_product_quality)) {
    context.layer5_product_quality = rows(context.layer5_product_quality).map(row => project(row, PRODUCT_KEYS));
  }
}

interface FieldTransform {
  strategy?: string;
  map(value: number): number;
  mapDelta(value: number): number;
}

/** Derived values share the field's approved primary transform. */
export function projectOutboundDerivedContext(
  context: TaskContextPackage,
  transformField: (fieldCode: string) => FieldTransform | null,
): void {
  const payload = context as unknown as ContextRecord;
  const computed = rows(payload.computed_fields).flatMap(row => {
    if (typeof row.field_code !== 'string' || typeof row.value !== 'number') return [];
    const value = transformField(row.field_code)?.map(row.value);
    return value !== undefined && Number.isFinite(value) ? [{ field_code: row.field_code, value }] : [];
  });
  delete payload.computed_fields;
  if (computed.length) payload.computed_fields = computed;

  const cycle = payload.cycle_context;
  delete payload.cycle_context;
  if (!cycle || typeof cycle !== 'object' || Array.isArray(cycle)) return;
  const projection: ContextRecord = {};
  const features: ContextRecord[] = [];
  for (const [key, value] of Object.entries(cycle)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (key === 'cycle_phase_hours' || key === 'run_length_days') {
      projection[key] = value;
      continue;
    }
    const feature = /^(.+)__cyc_(min|max|mean|rise_rate)$/.exec(key);
    if (!feature) continue;
    const [, fieldCode, statistic] = feature;
    const transform = transformField(fieldCode);
    if (!transform) continue;
    const mapped = statistic === 'rise_rate' ? transform.mapDelta(value) : transform.map(value);
    if (Number.isFinite(mapped)) features.push({ field_code: fieldCode, statistic, value: mapped });
  }
  if (features.length) projection.features = features;
  if (Object.keys(projection).length) payload.cycle_context = projection;
}

// ═══════════════════════════════════════════════════════════════════════════
// V7.0 W3-4 / R54 ②：后台增强证据块的出境投影注册表
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 增强块投影函数：输入本地原始块（task_analysis_enrichments.payload_json 原样），
 * 返回出境形态；返回 null / undefined 表示整块不出境。
 * 数值口径（R54 ② / R57）：带量纲的绝对值必须经 `transformField(code).map`，取不到变换整条丢弃；
 * 灵敏度、不平衡率一律转无量纲量或定性等级。宁可丢证据，也不漏真值。
 */
export type OutboundEnrichmentProjector = (
  block: unknown,
  transformField: (fieldCode: string) => FieldTransform | null,
  fieldAlias?: (fieldCode: string) => string | null,
) => unknown;

const ENRICHMENT_PROJECTORS = new Map<string, OutboundEnrichmentProjector>();

/**
 * 为某个增强块登记出境投影函数（块名须在 ENRICHMENT_BLOCK_KEYS 里）。没有登记的块出境前一律删除。
 * 返回注销函数，供测试复位到上一次登记的投影函数。
 */
export function registerOutboundEnrichmentProjection(blockKey: string, projector: OutboundEnrichmentProjector): () => void {
  if (!Object.values(ENRICHMENT_BLOCK_KEYS).includes(blockKey)) {
    throw new Error(`未登记的增强块：${blockKey}（先在 ENRICHMENT_BLOCK_KEYS 登记）`);
  }
  const previous = ENRICHMENT_PROJECTORS.get(blockKey);
  ENRICHMENT_PROJECTORS.set(blockKey, projector);
  return () => {
    if (ENRICHMENT_PROJECTORS.get(blockKey) !== projector) return;
    if (previous) ENRICHMENT_PROJECTORS.set(blockKey, previous);
    else ENRICHMENT_PROJECTORS.delete(blockKey);
  };
}

export function hasOutboundEnrichmentProjection(blockKey: string): boolean {
  return ENRICHMENT_PROJECTORS.has(blockKey);
}

/** Local evidence is untrusted here. Only a closed categorical vocabulary, a bounded
 * dimensionless percentage and positively authorized task-scoped pseudonyms may cross. */
export function projectMaterialBalanceEvidence(
  block: unknown, transformField: (fieldCode: string) => FieldTransform | null,
  fieldAlias?: (fieldCode: string) => string | null,
): unknown {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return null;
  const raw = block as ContextRecord;
  if (raw.contract !== 'graph_balance_result.v1'
    || !['PASSED','INSTRUMENT_SUSPECT','PROCESS_IMBALANCE','NOT_OBSERVABLE'].includes(String(raw.conclusion))
    || !['DECLARED','DEFAULT_ADVISORY'].includes(String(raw.precision_basis))) return null;
  const suspect_points: string[] = [];
  if (fieldAlias && Array.isArray(raw.suspect_fields)) {
    for (const code of raw.suspect_fields) {
      if (typeof code !== 'string' || !transformField(code)) continue;
      const alias = fieldAlias(code);
      if (alias && alias !== code && /^F_[0-9A-F]{20}$/i.test(alias) && !suspect_points.includes(alias)) suspect_points.push(alias);
    }
  }
  const out: ContextRecord = { conclusion: raw.conclusion, precision_basis: raw.precision_basis, suspect_points };
  const pct = raw.imbalance_ratio_pct;
  if (typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100) {
    out.imbalance_ratio_pct = Math.round(pct * 100) / 100;
  }
  return out;
}
registerOutboundEnrichmentProjection(ENRICHMENT_BLOCK_KEYS.material_balance, projectMaterialBalanceEvidence);


// R57 never spreads a local object into the prompt. These DTOs deliberately
// omit task/run/process identifiers, cluster data, cohort rows and raw gains.
function permitted(code:string, transformField:Parameters<OutboundEnrichmentProjector>[1],
    fieldAlias?:Parameters<OutboundEnrichmentProjector>[2]) {
  const transform=transformField(code);
  if (!transform || !fieldAlias) return null;
  const alias=fieldAlias(code);
  return alias && alias!==code && /^F_[0-9A-F]{20}$/i.test(alias) ? {alias,transform} : null;
}

export function projectAnalysisEvidence(kind:Kind, block:unknown,
    transformField:Parameters<OutboundEnrichmentProjector>[1],
    fieldAlias?:Parameters<OutboundEnrichmentProjector>[2]) {
  if (!validReceipt(block,kind)) return null;
  const out:ContextRecord[]=[];
  for (const row of block.rows) {
    if ('count' in row) {
      if (kind==='similar_batches') out.push({count:row.count});
      continue;
    }
    const first=permitted(row.field,transformField,fieldAlias);
    if (!first) continue;
    const field=first.alias;
    if (kind==='reverse_range' && 'low' in row) {
      const tr=first.transform;
      if (!tr.strategy||!['P2_AFFINE','DIMENSIONLESS','BUCKINGHAM_PI'].includes(tr.strategy)) continue;
      const a=tr.map(row.low), b=tr.map(row.high);
      if (![a,b].every(finite)||a===row.low||a===row.high||b===row.low||b===row.high||a===b&&row.low!==row.high) continue;
      out.push({field,low:Math.min(a,b),high:Math.max(a,b),status:'REACHABLE'});
    } else if (kind==='local_gain' && 'target' in row) {
      const target=permitted(row.target,transformField,fieldAlias)?.alias;
      if (target&&target!==field) out.push({field,target,direction:row.direction,level:row.level});
    } else if (kind==='sampling_gap' && 'band' in row) {
      out.push({field,summary:row.band==='HIGH'?'高端工况样本稀疏':'低端工况样本稀疏'});
    } else if (kind==='root_cause' && 'symptom' in row) {
      const symptom=permitted(row.symptom,transformField,fieldAlias)?.alias;
      if(symptom&&symptom!==field) out.push({field,symptom,weak:row.weak,claim:'HYPOTHESIS'});
    }
  }
  // Never turn one jointly feasible point into an isolated instruction.
  if(kind==='reverse_range' && out.length!==block.rows.length) return null;
  return out.length?out:null;
}
for (const kind of KINDS) registerOutboundEnrichmentProjection(ENRICHMENT_BLOCK_KEYS[kind],
  (block,transform,alias)=>projectAnalysisEvidence(kind,block,transform,alias));

function projectCausalEdges(payload:ContextRecord,transform:Parameters<OutboundEnrichmentProjector>[1],
    alias?:Parameters<OutboundEnrichmentProjector>[2]) {
  const topology=record(payload.causal_topology)?payload.causal_topology:null;
  const causal=payload.causal_evidence, inferred=topology?.inferred_edges;
  delete payload.causal_evidence;
  if (topology) {
    delete topology.inferred_edges;
    if(topology.source==='merged') topology.source='graph';
  }
  function edges(raw:unknown) {
    const safe:ContextRecord[]=[];
    for(const row of rows(raw)) {
      if(typeof row.from_field!=='string'||typeof row.to_field!=='string') continue;
      const from=permitted(row.from_field,transform,alias)?.alias, to=permitted(row.to_field,transform,alias)?.alias;
      if(from&&to&&from!==to) safe.push({from_field:from,to_field:to,source:'data_inferred'});
    }
    return safe.slice(0,15);
  }
  const first=edges(causal),second=edges(inferred);
  if(first.length) payload.causal_evidence=first;
  if(topology&&second.length) { topology.inferred_edges=second; topology.source='merged'; }
}

/** 逐块投影：有投影函数的块替换为投影结果（null 则删），没有投影函数的块整键删除。投影抛错同样整块删除。 */
export function projectOutboundEnrichmentBlocks(
  context: TaskContextPackage,
  transformField: (fieldCode: string) => FieldTransform | null,
  fieldAlias?: (fieldCode: string) => string | null,
): void {
  const payload = context as unknown as ContextRecord;
  projectCausalEdges(payload,transformField,fieldAlias);
  for (const blockKey of Object.values(ENRICHMENT_BLOCK_KEYS)) {
    if (!Object.prototype.hasOwnProperty.call(payload, blockKey)) continue;
    const block = payload[blockKey];
    delete payload[blockKey];
    const projector = ENRICHMENT_PROJECTORS.get(blockKey);
    if (!projector) continue;
    let projected: unknown;
    try { projected = projector(block, transformField, fieldAlias); } catch { projected = null; }
    if (projected !== null && projected !== undefined) payload[blockKey] = projected;
  }
}

/**
 * 出境顶层键白名单：脱敏深拷贝曾把任何不认识的顶层键原样直穿出境。
 * 这里列出现有 build() 与脱敏管线产出的全部顶层块（行为不变）；后台增强块只在注册了投影函数时放行
 * （其内容已由 projectOutboundEnrichmentBlocks 投影过）。列表外的顶层键整键删除。
 */
export const OUTBOUND_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'task_summary',
  'layer1_static', 'layer2_raw_material', 'layer3_process_dynamic',
  'layer4_intermediate', 'layer5_product_quality', 'layer6_constraint_boundary',
  'events', 'event_timeline', 'data_quality', 'lag_config', 'semantic_summary',
  'causal_topology', 'causal_evidence', 'ml_prediction', 'shap_explanation', 'rule_check_first_pass',
  'desensitization_note', 'diagnosis_context', 'scaleup_context', 'cycle_context',
  'negative_experience_summary', 'golden_batch_deltas', 'computed_fields', 'provenance_summary',
]);

/** 返回被删除的顶层键（供调用方记日志 / 测试断言）。 */
export function enforceOutboundTopLevelKeys(context: TaskContextPackage): string[] {
  const payload = context as unknown as ContextRecord;
  const removed: string[] = [];
  for (const key of Object.keys(payload)) {
    if (OUTBOUND_TOP_LEVEL_KEYS.has(key)) continue;
    if (Object.values(ENRICHMENT_BLOCK_KEYS).includes(key) && ENRICHMENT_PROJECTORS.has(key)) continue;
    delete payload[key];
    removed.push(key);
  }
  return removed;
}
