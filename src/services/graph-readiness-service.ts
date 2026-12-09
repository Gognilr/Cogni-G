/**
 * V6.2 W4 · 图谱工业就绪度体检。
 *
 * 本服务是只读聚合器：它不写入评分、不创建快照，也不从 renderer 接受任何
 * "已就绪" 自报。每一项结果都由当前工艺作用域内的图谱、I2/I3/G3/C1
 * 事实计算，并保留稳定的证据计数、引用和修复责任。
 */

import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  canonicalJson,
  contentSha256,
} from '../shared/contracts/canonical-hash';
import {
  deriveReadinessOverallStatus,
  GRAPH_READINESS_ADVANCED_MATURITY_CHECK_KEYS,
  GRAPH_READINESS_BASE_CHECK_KEYS,
  GRAPH_READINESS_CONTRACT,
  GRAPH_READINESS_LABELS,
  summarizeReadiness,
  type GraphReadinessCheck,
  type GraphReadinessCheckKey,
  type GraphReadinessReport,
  type GraphReadinessStatus,
} from '../shared/contracts/graph-readiness';
import {
  computeGraphRevisionContent,
} from './artifact-version-service';
import {
  validateReconciliationV2Definition,
  type ReconciliationV2Definition,
} from '../shared/contracts/reconciliation-v2';
import { industrialQuantityService } from './industrial-quantity-service';
import { MEASUREMENT_GATE_CODES } from '../shared/types/measurement-state';
import {
  measurementStateService,
  reasonsForOfflineGraph,
  type MeasurementBindingGate,
  type MeasurementSelection,
} from './measurement-state-service';

type DatabaseRow = Record<string, unknown>;

export interface GraphReadinessMeasurementPort {
  evaluateBinding(
    fieldCode: string,
    processCode: string,
    at?: string,
  ): MeasurementBindingGate;
  selectBestObservation(
    fieldCode: string,
    processCode: string,
    options?: { at?: string; offline_file_mode?: boolean },
  ): MeasurementSelection;
}

export class GraphReadinessError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'GraphReadinessError';
    this.code = code;
  }
}

interface GraphFacts {
  processExists: boolean;
  nodes: DatabaseRow[];
  connectedEdges: DatabaseRow[];
  scopedEdges: DatabaseRow[];
  metricRows: DatabaseRow[];
  processFields: DatabaseRow[];
  fieldsByCode: Map<string, DatabaseRow>;
  bindingCodes: string[];
  requiredNodeIds: string[];
}

interface BindingFacts {
  results: Map<string, MeasurementBindingGate>;
  missingNodeIds: string[];
  missingFieldCodes: string[];
  unitMissingCodes: string[];
  dimensionMissingCodes: string[];
  variableRoleMissingCodes: string[];
  instrumentRoleMissingCodes: string[];
  blockedCodes: string[];
}

interface QualityFacts {
  selections: Map<string, MeasurementSelection>;
  staticBlockedCodes: string[];
  validCodes: string[];
  staleOrAbsentCodes: string[];
  noObservationCodes: string[];
  unsafeCodes: string[];
  queryErrorCodes: string[];
  reasonCounts: Record<string, number>;
}

const REQUIRED_MEASUREMENT_NODE_TYPES = new Set(['sensor', 'sample', 'source', 'sink']);
const HARD_QUALITY_REASON = /CONFLICT|QUALITY_BAD|VALUE_INVALID|VALUE_OUT_OF_RANGE|STATUS_NOT_ACTIVE|CALIBRATION_|RANGE_/;

function clean(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function numberOrNull(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function uniqueSorted(values: readonly string[]): string[] {
  return Array.from(new Set(values.map(value => String(value).trim()).filter(Boolean))).sort();
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trim()) return null;
  try { return JSON.parse(value); } catch { return null; }
}

function hasTable(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  if (!hasTable(db, table)) return false;
  return !!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
}

function rowText(row: DatabaseRow, key: string): string | null {
  return clean(row[key]);
}

function lower(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function statusImpact(status: GraphReadinessStatus, ready: string, warning: string, blocked: string, notApplicable: string): string {
  if (status === 'READY') return ready;
  if (status === 'WARNING') return warning;
  if (status === 'BLOCKED') return blocked;
  return notApplicable;
}

function objectHasTrueFlag(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(item => objectHasTrueFlag(item));
  const object = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(object)) {
    if (/^(pass|passed|ood_pass|ood_supported|support)$/i.test(key) && (item === true || item === 1 || item === 'true')) return true;
    if (item && typeof item === 'object' && objectHasTrueFlag(item)) return true;
  }
  return false;
}

function findStringByKey(value: unknown, keys: Set<string>): string | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findStringByKey(item, keys);
      if (found) return found;
    }
    return null;
  }
  const object = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(object)) {
    if (keys.has(key.toLowerCase()) && typeof item === 'string' && item.trim()) return item.trim();
    const found = findStringByKey(item, keys);
    if (found) return found;
  }
  return null;
}

export class GraphReadinessService {
  constructor(
    private readonly database?: Database.Database,
    private readonly measurementPort: GraphReadinessMeasurementPort = measurementStateService,
  ) {}

  private db(): Database.Database {
    return this.database ?? getDatabase();
  }

  private loadFacts(processCode: string): GraphFacts {
    const db = this.db();
    const processExists = hasTable(db, 'process_defs')
      && !!db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode);

    const nodes = hasTable(db, 'cp_graph_nodes')
      ? db.prepare(`SELECT * FROM cp_graph_nodes
          WHERE ${hasColumn(db, 'cp_graph_nodes', 'is_active') ? 'is_active=1 AND ' : ''} process_code=?
          ORDER BY node_id`).all(processCode) as DatabaseRow[]
      : [];
    const nodeById = new Map(nodes.map(row => [String(row.node_id), row]));

    let connectedEdges: DatabaseRow[] = [];
    if (hasTable(db, 'cp_graph_edges') && hasTable(db, 'cp_graph_nodes')) {
      connectedEdges = db.prepare(`SELECT e.*, f.node_id AS from_node_exists, t.node_id AS to_node_exists,
          f.process_code AS from_process_code, t.process_code AS to_process_code
        FROM cp_graph_edges e
        LEFT JOIN cp_graph_nodes f ON f.node_id=e.from_node
        LEFT JOIN cp_graph_nodes t ON t.node_id=e.to_node
        WHERE ${hasColumn(db, 'cp_graph_edges', 'is_active') ? 'e.is_active=1 AND ' : ''}
          (f.process_code=? OR t.process_code=?)
        ORDER BY e.edge_id`).all(processCode, processCode) as DatabaseRow[];
    }
    const scopedEdges = connectedEdges.filter(row =>
      rowText(row, 'from_process_code') === processCode && rowText(row, 'to_process_code') === processCode);

    let metricRows: DatabaseRow[] = [];
    if (hasTable(db, 'cp_graph_node_metrics') && nodes.length > 0) {
      const nodeIds = nodes.map(row => String(row.node_id));
      const placeholders = nodeIds.map(() => '?').join(',');
      metricRows = db.prepare(`SELECT m.*, n.node_type, n.linked_field_code AS node_linked_field_code
        FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id
        WHERE m.node_id IN (${placeholders})
        ORDER BY m.node_id, m.field_code`).all(...nodeIds) as DatabaseRow[];
    }

    const processFields = hasTable(db, 'field_dictionary')
      ? db.prepare('SELECT * FROM field_dictionary WHERE process_code=? ORDER BY field_code').all(processCode) as DatabaseRow[]
      : [];
    const neededCodes = new Set<string>(processFields.map(row => String(row.field_code)));
    for (const row of metricRows) {
      const code = rowText(row, 'field_code');
      if (code) neededCodes.add(code);
    }
    for (const row of nodes) {
      const code = rowText(row, 'linked_field_code');
      if (code) neededCodes.add(code);
    }
    for (const row of scopedEdges) {
      const code = rowText(row, 'linked_flow_field_code');
      if (code) neededCodes.add(code);
    }
    const extraFields: DatabaseRow[] = [];
    const missingProcessFields = Array.from(neededCodes).filter(code => !processFields.some(row => String(row.field_code) === code));
    if (hasTable(db, 'field_dictionary') && missingProcessFields.length > 0) {
      const placeholders = missingProcessFields.map(() => '?').join(',');
      extraFields.push(...db.prepare(`SELECT * FROM field_dictionary WHERE field_code IN (${placeholders})`)
        .all(...missingProcessFields) as DatabaseRow[]);
    }
    const fieldsByCode = new Map<string, DatabaseRow>();
    for (const row of [...processFields, ...extraFields]) fieldsByCode.set(String(row.field_code), row);

    const bindingCodes = uniqueSorted([
      ...metricRows.map(row => rowText(row, 'field_code')).filter((value): value is string => !!value),
      ...nodes.map(row => rowText(row, 'linked_field_code')).filter((value): value is string => !!value),
      ...scopedEdges.map(row => rowText(row, 'linked_flow_field_code')).filter((value): value is string => !!value),
    ]);
    const requiredNodeIds = nodes
      .filter(row => REQUIRED_MEASUREMENT_NODE_TYPES.has(lower(row.node_type)) || !!rowText(row, 'linked_field_code'))
      .map(row => String(row.node_id))
      .sort();

    return {
      processExists,
      nodes,
      connectedEdges,
      scopedEdges,
      metricRows,
      processFields,
      fieldsByCode,
      bindingCodes,
      requiredNodeIds,
    };
  }

  private evaluateBindings(processCode: string, facts: GraphFacts, at: string): BindingFacts {
    const metricNodeIds = new Set(facts.metricRows.map(row => String(row.node_id)));
    const missingNodeIds = facts.requiredNodeIds.filter(nodeId => {
      const node = facts.nodes.find(row => String(row.node_id) === nodeId);
      return !metricNodeIds.has(nodeId) && !rowText(node ?? {}, 'linked_field_code');
    });
    const results = new Map<string, MeasurementBindingGate>();
    const missingFieldCodes: string[] = [];
    const unitMissingCodes: string[] = [];
    const dimensionMissingCodes: string[] = [];
    const variableRoleMissingCodes: string[] = [];
    const instrumentRoleMissingCodes: string[] = [];
    const blockedCodes: string[] = [];

    for (const fieldCode of facts.bindingCodes) {
      const field = facts.fieldsByCode.get(fieldCode);
      if (!field) {
        missingFieldCodes.push(fieldCode);
        blockedCodes.push(fieldCode);
        continue;
      }
      // 无量纲量（比值、pH、辛烷值等）本来就没有单位：量类声明为 DIMENSIONLESS / RATIO 即视为单位已声明
      const kindUpper = String(field.quantity_kind ?? '').toUpperCase();
      if (!clean(field.unit) && kindUpper !== 'DIMENSIONLESS' && kindUpper !== 'RATIO') unitMissingCodes.push(fieldCode);
      const claimsRatio = kindUpper === 'DIMENSIONLESS' || kindUpper === 'RATIO';
      const unprovenRatio = claimsRatio && !industrialQuantityService.provesDimensionlessPair(
        rowText(field, 'unit'), rowText(field, 'canonical_unit'), this.db());
      if (!clean(field.canonical_unit) || !clean(field.quantity_kind) || kindUpper === 'UNKNOWN' || unprovenRatio) {
        dimensionMissingCodes.push(fieldCode);
      }
      if (!clean(field.decision_role) || String(field.decision_role).toUpperCase() === 'UNKNOWN') {
        variableRoleMissingCodes.push(fieldCode);
      }
      if (!clean(field.instrument_role) || String(field.instrument_role).toUpperCase() === 'NONE') {
        instrumentRoleMissingCodes.push(fieldCode);
      }
      try {
        const gate = this.measurementPort.evaluateBinding(fieldCode, processCode, at);
        // R50：基础就绪门按离线文件导入口径，实时仪表级事实缺项不计阻断（任务级严格门不变）
        const effectiveReasons = reasonsForOfflineGraph(gate);
        const relaxed: MeasurementBindingGate = { ...gate, allowed: effectiveReasons.length === 0, reasons: effectiveReasons as MeasurementBindingGate['reasons'] };
        results.set(fieldCode, relaxed);
        if (!relaxed.allowed) blockedCodes.push(fieldCode);
      } catch {
        blockedCodes.push(fieldCode);
      }
    }

    return {
      results,
      missingNodeIds: uniqueSorted(missingNodeIds),
      missingFieldCodes: uniqueSorted(missingFieldCodes),
      unitMissingCodes: uniqueSorted(unitMissingCodes),
      dimensionMissingCodes: uniqueSorted(dimensionMissingCodes),
      variableRoleMissingCodes: uniqueSorted(variableRoleMissingCodes),
      instrumentRoleMissingCodes: uniqueSorted(instrumentRoleMissingCodes),
      blockedCodes: uniqueSorted(blockedCodes),
    };
  }

  private evaluateQuality(processCode: string, facts: GraphFacts, binding: BindingFacts, at: string): QualityFacts {
    const selections = new Map<string, MeasurementSelection>();
    const staticBlockedCodes: string[] = [];
    const validCodes: string[] = [];
    const staleOrAbsentCodes: string[] = [];
    const unsafeCodes: string[] = [];
    const queryErrorCodes: string[] = [];
    const reasonCounts: Record<string, number> = {};
    const noObservationCodes: string[] = [];
    // R50：产品数据来源是离线历史文件，新鲜度以「最近一次导入的数据窗口末端」为准，
    // 不再拿打开页面的此刻与观测时间比（那是实时流场景的双倍采样周期判据）。
    const firstPass = new Map<string, MeasurementSelection>();
    let importWindowEndMs = Number.NEGATIVE_INFINITY;
    const atMs = Date.parse(at);
    for (const fieldCode of facts.bindingCodes) {
      try {
        const offline = binding.results.get(fieldCode)?.source_mode === 'OFFLINE_FILE';
        const selection = this.measurementPort.selectBestObservation(fieldCode, processCode, { at, offline_file_mode: offline });
        firstPass.set(fieldCode, selection);
        if (!offline) continue;
        for (const candidate of selection.candidates ?? []) {
          const ms = Date.parse(String(candidate.sampled_at));
          if (Number.isFinite(ms) && ms <= atMs && ms > importWindowEndMs) importWindowEndMs = ms;
        }
        if (selection.state === 'VALID' && selection.sampled_at) {
          const ms = Date.parse(String(selection.sampled_at));
          if (Number.isFinite(ms) && ms <= atMs && ms > importWindowEndMs) importWindowEndMs = ms;
        }
      } catch { /* 逐字段再按查询错误记 */ }
    }
    const windowAt = Number.isFinite(importWindowEndMs) ? new Date(importWindowEndMs).toISOString() : at;
    for (const fieldCode of facts.bindingCodes) {
      const gate = binding.results.get(fieldCode);
      if (!gate || !gate.allowed) staticBlockedCodes.push(fieldCode);
      try {
        let selection = firstPass.get(fieldCode);
        if (!selection) throw new Error('selection_unavailable');
        const nonFreshness = selection.reasons.filter(reason => reason !== MEASUREMENT_GATE_CODES.STALE && reason !== MEASUREMENT_GATE_CODES.ABSENT);
        const staleOnly = selection.state !== 'VALID' && (selection.candidates?.length ?? 0) > 0
          && nonFreshness.length === 0 && selection.reasons.includes(MEASUREMENT_GATE_CODES.STALE);
        if (gate?.source_mode === 'OFFLINE_FILE' && staleOnly && windowAt !== at) {
          selection = this.measurementPort.selectBestObservation(fieldCode, processCode, { at: windowAt, offline_file_mode: true });
        }
        selections.set(fieldCode, selection);
        if (selection.state === 'VALID') validCodes.push(fieldCode);
        else if (selection.reasons.some(reason => HARD_QUALITY_REASON.test(String(reason)))) unsafeCodes.push(fieldCode);
        else if ((selection.candidates?.length ?? 0) === 0 && gate?.allowed) noObservationCodes.push(fieldCode);
        else staleOrAbsentCodes.push(fieldCode);
        for (const reason of selection.reasons) reasonCounts[String(reason)] = (reasonCounts[String(reason)] || 0) + 1;
      } catch {
        queryErrorCodes.push(fieldCode);
      }
    }
    return {
      selections,
      staticBlockedCodes: uniqueSorted(staticBlockedCodes),
      validCodes: uniqueSorted(validCodes),
      staleOrAbsentCodes: uniqueSorted(staleOrAbsentCodes),
      noObservationCodes: uniqueSorted(noObservationCodes),
      unsafeCodes: uniqueSorted(unsafeCodes),
      queryErrorCodes: uniqueSorted(queryErrorCodes),
      reasonCounts: Object.fromEntries(Object.entries(reasonCounts).sort(([a], [b]) => a.localeCompare(b))),
    };
  }

  private checkTopology(processCode: string, facts: GraphFacts): GraphReadinessCheck {
    const db = this.db();
    const crossScopeEdges = facts.connectedEdges.filter(row => {
      const from = rowText(row, 'from_process_code');
      const to = rowText(row, 'to_process_code');
      return (from === processCode && to !== processCode && !!to) || (to === processCode && from !== processCode && !!from);
    });
    const orphanEdges = facts.connectedEdges.filter(row => !row.from_node_exists || !row.to_node_exists);
    const areaAvailable = hasColumn(db, 'cp_graph_nodes', 'parent_area_code');
    const stageAvailable = hasColumn(db, 'cp_graph_nodes', 'parent_stage_code');
    const nodesWithoutArea = areaAvailable ? facts.nodes.filter(row => !rowText(row, 'parent_area_code')).length : 0;
    const nodesWithoutStage = stageAvailable ? facts.nodes.filter(row => !rowText(row, 'parent_stage_code')).length : 0;
    const status: GraphReadinessStatus = !facts.processExists || facts.nodes.length === 0 || crossScopeEdges.length > 0 || orphanEdges.length > 0
      ? 'BLOCKED'
      : (nodesWithoutArea > 0 || nodesWithoutStage > 0 || (!areaAvailable && facts.nodes.length > 0) || (!stageAvailable && facts.nodes.length > 0)
        ? 'WARNING' : 'READY');
    return this.makeCheck('TOPOLOGY_SCOPE', status, {
      counts: {
        process_exists: facts.processExists ? 1 : 0,
        active_nodes: facts.nodes.length,
        scoped_edges: facts.scopedEdges.length,
        cross_scope_edges: crossScopeEdges.length,
        orphan_edges: orphanEdges.length,
        nodes_without_area: nodesWithoutArea,
        nodes_without_stage: nodesWithoutStage,
      },
      area_stage_columns_available: areaAvailable && stageAvailable,
      cross_scope_edge_ids: uniqueSorted(crossScopeEdges.map(row => String(row.edge_id))),
      orphan_edge_ids: uniqueSorted(orphanEdges.map(row => String(row.edge_id))),
    },
      statusImpact(status,
        '工艺、节点和边均在同一作用域内，拓扑归属可追溯。',
        '拓扑作用域可读，但仍有节点缺少区域/工段归属或当前库未提供归属列。',
        '工艺未注册、图谱为空，或存在跨工艺/孤儿边；下游分析不能安全确定作用域。',
        '当前没有可检查的图谱拓扑。'),
      { action: '补齐工艺注册、节点归属并清理跨工艺/孤儿边。', owner_role: '工艺工程师', entrypoint: '工艺图谱' });
  }

  private checkEdges(facts: GraphFacts): GraphReadinessCheck {
    const allowed = new Set(['material', 'energy', 'signal', 'control']);
    const unknown = facts.scopedEdges.filter(row => !allowed.has(lower(row.edge_type)));
    const materialEdges = facts.scopedEdges.filter(row => lower(row.edge_type) === 'material');
    const materialWithoutFlow = materialEdges.filter(row => !rowText(row, 'linked_flow_field_code'));
    const status: GraphReadinessStatus = facts.scopedEdges.length === 0
      ? 'NOT_APPLICABLE'
      : (unknown.length > 0 ? 'BLOCKED' : (materialWithoutFlow.length > 0 ? 'WARNING' : 'READY'));
    return this.makeCheck('EDGE_CLASSIFICATION', status, {
      counts: {
        scoped_edges: facts.scopedEdges.length,
        material_edges: materialEdges.length,
        energy_edges: facts.scopedEdges.filter(row => lower(row.edge_type) === 'energy').length,
        signal_edges: facts.scopedEdges.filter(row => lower(row.edge_type) === 'signal').length,
        control_edges: facts.scopedEdges.filter(row => lower(row.edge_type) === 'control').length,
        unknown_edges: unknown.length,
        material_without_flow_binding: materialWithoutFlow.length,
      },
      unknown_edge_ids: uniqueSorted(unknown.map(row => String(row.edge_id))),
      material_without_flow_edge_ids: uniqueSorted(materialWithoutFlow.map(row => String(row.edge_id))),
    },
      statusImpact(status,
        '全部作用域内边均有可识别的物料、能量、信号或控制分类。',
        '边分类可识别，但仍有物料边未绑定流量字段；衡算覆盖需继续检查。',
        '存在未知边类型，无法安全解释图谱中的传递关系。',
        '当前作用域没有可检查的边。'),
      { action: '补齐边类型，并为需要衡算的物料边绑定流量字段。', owner_role: '工艺工程师', entrypoint: '工艺图谱/连接节点' });
  }

  private checkMeasurementBinding(facts: GraphFacts, binding: BindingFacts): GraphReadinessCheck {
    const blocked = facts.bindingCodes.length === 0
      || binding.missingNodeIds.length > 0
      || binding.missingFieldCodes.length > 0
      || binding.unitMissingCodes.length > 0
      || binding.dimensionMissingCodes.length > 0
      || binding.variableRoleMissingCodes.length > 0
      || binding.instrumentRoleMissingCodes.length > 0
      || binding.blockedCodes.length > 0;
    const status: GraphReadinessStatus = blocked ? 'BLOCKED' : 'READY';
    return this.makeCheck('MEASUREMENT_BINDING', status, {
      counts: {
        binding_fields: facts.bindingCodes.length,
        nodes_requiring_measurement: facts.requiredNodeIds.length,
        nodes_without_measurement: binding.missingNodeIds.length,
        missing_fields: binding.missingFieldCodes.length,
        unit_missing: binding.unitMissingCodes.length,
        dimension_missing: binding.dimensionMissingCodes.length,
        variable_role_missing: binding.variableRoleMissingCodes.length,
        instrument_role_missing: binding.instrumentRoleMissingCodes.length,
        measurement_gate_blocked: binding.blockedCodes.length,
      },
      field_codes: facts.bindingCodes,
      missing_node_ids: binding.missingNodeIds,
      missing_field_codes: binding.missingFieldCodes,
      unit_missing_codes: binding.unitMissingCodes,
      dimension_missing_codes: binding.dimensionMissingCodes,
      variable_role_missing_codes: binding.variableRoleMissingCodes,
      instrument_role_missing_codes: binding.instrumentRoleMissingCodes,
      measurement_gate_blocked_codes: binding.blockedCodes,
    },
      statusImpact(status,
        '图谱测点绑定、单位/量纲、变量角色和测点绑定检查均已通过。',
        '测点绑定可以读取，但仍有部分静态语义事实未完成。',
        '存在无测点节点、字段缺失、单位/量纲/角色缺失，或测点绑定检查未通过；这些图谱值暂不能当作可用数据。',
        '当前没有可检查的测点绑定。'),
      { action: '在图谱和测点语义维护入口补齐字段绑定、单位量纲、角色、安装/量程/采样/标定及来源策略。', owner_role: '仪表与工艺数据管理员', entrypoint: '工艺图谱/测点语义' });
  }

  private checkMeasurementQuality(processCode: string, facts: GraphFacts, binding: BindingFacts, quality: QualityFacts): GraphReadinessCheck {
    if (facts.bindingCodes.length === 0) {
      return this.makeCheck('MEASUREMENT_QUALITY', 'NOT_APPLICABLE', {
        counts: { binding_fields: 0, valid_observations: 0, stale_or_absent: 0, unsafe: 0 },
      }, '当前没有测点绑定，无法评价质量与新鲜度。', { action: '先完成测点绑定，再检查计量质量和新鲜度。', owner_role: '仪表与工艺数据管理员', entrypoint: '工艺图谱/测点语义' });
    }
    const status: GraphReadinessStatus = quality.staticBlockedCodes.length > 0 || quality.unsafeCodes.length > 0 || quality.queryErrorCodes.length > 0
      ? 'BLOCKED'
      : (quality.staleOrAbsentCodes.length > 0 || quality.validCodes.length === 0 ? 'WARNING' : 'READY');
    return this.makeCheck('MEASUREMENT_QUALITY', status, {
      counts: {
        binding_fields: facts.bindingCodes.length,
        valid_observations: quality.validCodes.length,
        stale_or_absent: quality.staleOrAbsentCodes.length,
        no_observation: quality.noObservationCodes.length,
        unsafe_observations: quality.unsafeCodes.length,
        static_gate_blocked: quality.staticBlockedCodes.length,
        query_errors: quality.queryErrorCodes.length,
      },
      valid_field_codes: quality.validCodes,
      stale_or_absent_field_codes: quality.staleOrAbsentCodes,
      no_observation_field_codes: quality.noObservationCodes,
      unsafe_field_codes: quality.unsafeCodes,
      static_gate_blocked_field_codes: quality.staticBlockedCodes,
      query_error_field_codes: quality.queryErrorCodes,
      reason_counts: quality.reasonCounts,
    },
      statusImpact(status,
        '当前绑定测点均有可消费的有效观测，质量、标定和新鲜度门通过。',
        '静态计量门可读，但部分字段没有新鲜可消费观测；运行级结果应降级处理。',
        '存在质量/冲突/越限/标定或查询错误，不能把这些测点用于可信决策。',
        '当前没有测点质量可评估内容。'),
      { action: '处理质量码、冲突、过期观测和标定缺口，并重新导入/核验来源事实。', owner_role: '仪表与数据质量管理员', entrypoint: '数据质量/历史数据导入' });
  }

  private checkBalanceAndConstraints(processCode: string, facts: GraphFacts): GraphReadinessCheck {
    const materialEdges = facts.scopedEdges.filter(row => lower(row.edge_type) === 'material');
    if (materialEdges.length === 0) {
      return this.makeCheck('BALANCE_AND_CONSTRAINTS', 'NOT_APPLICABLE', {
        counts: { material_edges: 0, active_v2_models: 0, valid_v2_models: 0, constraint_rules: 0 },
      }, '当前作用域没有物料流边，暂不适用物料流股/衡算覆盖检查。', { action: '若该工艺需要衡算，请先建立物料流边和边上的流量字段。', owner_role: '工艺工程师', entrypoint: '工艺图谱/连接节点' });
    }
    const db = this.db();
    const flowMissing = materialEdges.filter(row => !rowText(row, 'linked_flow_field_code'));
    const invalidFlowCodes: string[] = [];
    for (const row of materialEdges) {
      const code = rowText(row, 'linked_flow_field_code');
      if (!code) continue;
      const field = facts.fieldsByCode.get(code);
      if (!field || rowText(field, 'process_code') !== processCode || !clean(field.canonical_unit) || !clean(field.quantity_kind)) invalidFlowCodes.push(code);
    }

    const activeModels = hasTable(db, 'reconciliation_models')
      ? db.prepare('SELECT * FROM reconciliation_models WHERE process_code=? AND lower(status)=\'active\' ORDER BY version DESC, id DESC').all(processCode) as DatabaseRow[]
      : [];
    const v2Models = activeModels.filter(row => Number(row.contract_version) === 2);
    const validModels: DatabaseRow[] = [];
    const invalidModelIds: string[] = [];
    let inventoryTermCount = 0;
    for (const model of v2Models) {
      const parsed = parseJson(model.definition_v2_json);
      const definition = parsed && typeof parsed === 'object' ? parsed as ReconciliationV2Definition : null;
      let valid = !!definition;
      if (definition) {
        try { valid = validateReconciliationV2Definition(definition).length === 0; } catch { valid = false; }
        if (!model.definition_sha256 || contentSha256(definition) !== String(model.definition_sha256)) valid = false;
        const terms = Array.isArray(definition.terms) ? definition.terms : [];
        inventoryTermCount += terms.filter(term => term.boundary_role === 'INVENTORY_ACCUMULATION').length;
        if (terms.length === 0 || terms.some(term => !facts.fieldsByCode.has(term.field_code)
          || rowText(facts.fieldsByCode.get(term.field_code) ?? {}, 'process_code') !== processCode)) valid = false;
      }
      if (valid) validModels.push(model);
      else invalidModelIds.push(String(model.id));
    }

    let constraintRows: DatabaseRow[] = [];
    if (hasTable(db, 'constraint_rules')) {
      const targetCodes = new Set<string>([processCode, '*', ...facts.bindingCodes, ...facts.nodes.map(row => String(row.node_id)),
        ...facts.nodes.map(row => rowText(row, 'node_code')).filter((value): value is string => !!value)]);
      constraintRows = (db.prepare('SELECT * FROM constraint_rules').all() as DatabaseRow[]).filter(row =>
        Number(row.enabled ?? 1) === 1 && targetCodes.has(String(row.target_scope_code ?? '')));
    }
    // R14（2026-09-29 负责人裁定）：正式衡算模型是**休眠后端**——6 个 IPC 通道从未桥接到界面，用户建不出来。
    // 此前本项把「没有有效正式衡算模型」判 BLOCKED、把「没有库存项」（只能来自正式模型定义）判 WARNING，
    // 并指向不存在的「衡算模型」入口——照着提示永远补不上。改为只看用户能做到的事：
    // 物料边的流量字段绑定（任务数据编辑页的「衡算检查」就靠它）与作用域约束（规则与约束页）。
    // 正式模型若真存在（后端 / 行业包写入），定义失效仍如实判 BLOCKED；其条数与库存项只作信息计数。
    const status: GraphReadinessStatus = flowMissing.length > 0 || invalidFlowCodes.length > 0 || invalidModelIds.length > 0
      ? 'BLOCKED'
      : (constraintRows.length === 0 ? 'WARNING' : 'READY');
    return this.makeCheck('BALANCE_AND_CONSTRAINTS', status, {
      counts: {
        material_edges: materialEdges.length,
        flow_binding_missing: flowMissing.length,
        invalid_flow_fields: uniqueSorted(invalidFlowCodes).length,
        active_models: activeModels.length,
        active_v2_models: v2Models.length,
        valid_v2_models: validModels.length,
        invalid_v2_models: invalidModelIds.length,
        inventory_terms: inventoryTermCount,
        constraint_rules: constraintRows.length,
      },
      flow_missing_edge_ids: uniqueSorted(flowMissing.map(row => String(row.edge_id))),
      invalid_flow_field_codes: uniqueSorted(invalidFlowCodes),
      invalid_model_ids: uniqueSorted(invalidModelIds),
      active_model_ids: uniqueSorted(v2Models.map(row => String(row.id))),
    },
      statusImpact(status,
        '物料流边均已绑定有效的流量字段，作用域约束已登记；可在任务数据编辑页用「衡算检查」校核物料平衡。',
        '物料流边均已绑定有效的流量字段，但该工艺尚未登记作用域约束。',
        '有物料流边未绑定流量字段、流量字段缺单位或量纲，或已启用的正式衡算模型定义失效，不能可信地做衡算检查。',
        '当前没有物料流边，暂不适用该检查。'),
      { action: '为每条物料边绑定本工艺的流量字段（须有规范单位与量纲），并在「规则与约束」里登记工艺 / 节点 / 字段约束。', owner_role: '工艺工程师', entrypoint: '工艺图谱/连接节点、规则与约束' });
  }

  private checkExternalGovernance(facts: GraphFacts): GraphReadinessCheck {
    if (facts.processFields.length === 0) {
      return this.makeCheck('EXTERNAL_GOVERNANCE', 'NOT_APPLICABLE', { counts: { process_fields: 0 } },
        '当前工艺没有字段字典事实，暂不适用外发分级检查。', { action: '先登记工艺字段，再为每个字段配置外发分级和脱敏策略。', owner_role: '数据治理管理员', entrypoint: '字段分级/外发策略' });
    }
    const db = this.db();
    const codes = facts.processFields.map(row => String(row.field_code)).sort();
    const classificationRows = hasTable(db, 'field_classification')
      ? db.prepare(`SELECT * FROM field_classification WHERE field_code IN (${codes.map(() => '?').join(',')})`).all(...codes) as DatabaseRow[]
      : [];
    const byCode = new Map(classificationRows.map(row => [String(row.field_code), row]));
    const missing = codes.filter(code => !byCode.has(code));
    const invalid = codes.filter(code => {
      const row = byCode.get(code);
      return !!row && !new Set(['A', 'B', 'C']).has(String(row.classification).toUpperCase());
    });
    const disabled = codes.filter(code => {
      const row = byCode.get(code);
      return !!row && hasColumn(db, 'field_classification', 'enabled') && Number(row.enabled) !== 1;
    });
    const cExternalLeak = codes.filter(code => {
      const row = byCode.get(code);
      return !!row && String(row.classification).toUpperCase() === 'C' && Number(row.external_send_allowed) !== 0;
    });
    const status: GraphReadinessStatus = missing.length > 0 || invalid.length > 0 || disabled.length > 0 || cExternalLeak.length > 0
      ? 'BLOCKED' : 'READY';
    return this.makeCheck('EXTERNAL_GOVERNANCE', status, {
      counts: {
        process_fields: codes.length,
        classified_fields: classificationRows.length,
        missing_classification: missing.length,
        invalid_classification: invalid.length,
        disabled_classification: disabled.length,
        c_external_leaks: cExternalLeak.length,
        class_a: classificationRows.filter(row => String(row.classification).toUpperCase() === 'A').length,
        class_b: classificationRows.filter(row => String(row.classification).toUpperCase() === 'B').length,
        class_c: classificationRows.filter(row => String(row.classification).toUpperCase() === 'C').length,
      },
      missing_field_codes: uniqueSorted(missing),
      invalid_field_codes: uniqueSorted(invalid),
      disabled_field_codes: uniqueSorted(disabled),
      c_external_leak_field_codes: uniqueSorted(cExternalLeak),
    },
      statusImpact(status,
        '工艺字段均有有效分级，C 类外发开关保持关闭。',
        '外发分级可读，但仍存在需要治理的边界事实。',
        '存在缺失/禁用/非法分级或 C 类外发泄漏风险，云端外发必须阻断。',
        '当前没有工艺字段可检查。'),
      { action: '为每个工艺字段补齐 A/B/C 分级，关闭 C 类外发并确认脱敏策略。', owner_role: '数据治理与安全管理员', entrypoint: '字段分级/外发策略' });
  }

  private checkModelCoverage(processCode: string): GraphReadinessCheck {
    const db = this.db();
    if (!hasTable(db, 'ml_model_registry')) {
      return this.makeCheck('MODEL_COVERAGE', 'BLOCKED', { counts: { active_models: 0, qualified_models: 0, feature_schemas: 0, ood_passed: 0 } },
        '模型注册表不可用，无法证明模型覆盖。', { action: '建立模型注册、资格、特征定义和适用范围验证记录。', owner_role: '模型治理管理员', entrypoint: '模型注册与资格' });
    }
    const activeModels = db.prepare("SELECT * FROM ml_model_registry WHERE process_code=? AND lower(status)='active' ORDER BY id DESC").all(processCode) as DatabaseRow[];
    const schemas = hasTable(db, 'ml_window_feature_schemas')
      ? db.prepare('SELECT version, schema_hash FROM ml_window_feature_schemas WHERE deprecated_at IS NULL ORDER BY version').all() as DatabaseRow[]
      : [];
    let qualifiedModels = 0;
    let schemaLinked = 0;
    let oodPassed = 0;
    const modelEvidence: Array<Record<string, unknown>> = [];
    for (const model of activeModels) {
      const modelId = numberOrNull(model.id);
      const qualification = modelId != null && hasTable(db, 'model_qualifications')
        ? db.prepare(`SELECT * FROM model_qualifications WHERE model_registry_id=? ORDER BY updated_at DESC, id DESC LIMIT 1`).get(modelId) as DatabaseRow | undefined
        : undefined;
      const qualified = !!qualification && String(qualification.qualification_status).toUpperCase() === 'QUALIFIED'
        && Number(qualification.engineering_complete) === 1 && Number(qualification.evidence_complete) === 1;
      if (qualified) qualifiedModels += 1;
      const schemaKeys = new Set(['window_feature_schema_hash', 'feature_schema_hash', 'schema_hash']);
      const linkedHash = findStringByKey(parseJson(model.training_metrics_json), schemaKeys)
        || findStringByKey(parseJson(model.validation_json), schemaKeys)
        || findStringByKey(parseJson(qualification?.validation_metrics_json), schemaKeys);
      const linked = !!linkedHash && schemas.some(schema => String(schema.schema_hash) === linkedHash);
      if (linked) schemaLinked += 1;
      const validationOod = modelId != null && hasTable(db, 'model_validation_runs')
        ? db.prepare(`SELECT pass FROM model_validation_runs WHERE model_registry_id=? AND validation_type='OOD'
            ORDER BY executed_at DESC, id DESC LIMIT 1`).get(modelId) as { pass?: number } | undefined
        : undefined;
      const ood = Number(validationOod?.pass) === 1 || objectHasTrueFlag(parseJson(qualification?.ood_metrics_json));
      if (ood) oodPassed += 1;
      modelEvidence.push({ model_id: modelId, qualified, schema_linked: linked, ood_passed: ood });
    }
    const status: GraphReadinessStatus = activeModels.length === 0 || qualifiedModels === 0
      ? 'BLOCKED'
      : (schemaLinked < qualifiedModels || oodPassed < qualifiedModels ? 'WARNING' : 'READY');
    return this.makeCheck('MODEL_COVERAGE', status, {
      counts: {
        active_models: activeModels.length,
        qualified_models: qualifiedModels,
        feature_schemas: schemas.length,
        schema_linked_models: schemaLinked,
        ood_passed_models: oodPassed,
      },
      models: modelEvidence,
    },
      statusImpact(status,
        '当前工艺有已激活且已资格化模型，特征定义与适用范围验证均可追溯。',
        '模型已资格化，但特征定义关联或适用范围验证仍有缺口；不得宣称生产级覆盖。',
        '没有已激活/已资格化模型，无法证明该工艺具备可用模型覆盖。',
        '当前没有模型覆盖事实。'),
      { action: '完成模型注册、双人资格、特征定义绑定和适用范围验证后再激活。', owner_role: '模型治理与算法工程师', entrypoint: '模型注册与资格' });
  }

  private checkRevisionHistory(processCode: string, facts: GraphFacts): GraphReadinessCheck {
    const db = this.db();
    if (!hasTable(db, 'artifact_versions')) {
      return this.makeCheck('REVISION_HISTORY', 'BLOCKED', { counts: { active_graph_revisions: 0, historical_manifests: 0, invalid_references: 0 } },
        '图谱版本记录不可用，无法锚定历史引用。', { action: '建立当前图谱版本，并让历史任务引用可复核的版本。', owner_role: '版本治理管理员', entrypoint: '版本与运行清单' });
    }
    let expectedHash: string | null = null;
    try { expectedHash = contentSha256(computeGraphRevisionContent(db, processCode)); } catch { expectedHash = null; }
    const active = db.prepare(`SELECT artifact_uid, content_sha256, status FROM artifact_versions
      WHERE kind='GRAPH_REVISION' AND scope_key=? AND status='ACTIVE' ORDER BY created_at DESC, artifact_uid DESC LIMIT 1`).get(processCode) as DatabaseRow | undefined;
    const activeMismatch = !!active && (!expectedHash || String(active.content_sha256) !== expectedHash);

    let manifests: DatabaseRow[] = [];
    if (hasTable(db, 'decision_run_manifests') && hasTable(db, 'analysis_tasks')) {
      manifests = db.prepare(`SELECT m.id, m.graph_sha256, m.task_id
        FROM decision_run_manifests m JOIN analysis_tasks t ON t.id=m.task_id
        WHERE t.process_code=? ORDER BY m.id`).all(processCode) as DatabaseRow[];
    }
    const invalidReferences: string[] = [];
    const revokedReferences: string[] = [];
    for (const manifest of manifests) {
      const graphHash = clean(manifest.graph_sha256);
      if (!graphHash) {
        invalidReferences.push(String(manifest.id));
        continue;
      }
      const artifact = db.prepare(`SELECT status FROM artifact_versions
        WHERE kind='GRAPH_REVISION' AND scope_key=? AND content_sha256=? ORDER BY created_at DESC LIMIT 1`).get(processCode, graphHash) as { status?: string } | undefined;
      if (!artifact) invalidReferences.push(String(manifest.id));
      else if (String(artifact.status).toUpperCase() === 'REVOKED') revokedReferences.push(String(manifest.id));
    }
    const hasChangeTable = hasTable(db, 'configuration_change_sets');
    const changeCount = hasChangeTable && hasColumn(db, 'configuration_change_sets', 'process_code')
      ? Number((db.prepare('SELECT COUNT(*) AS n FROM configuration_change_sets WHERE process_code=?').get(processCode) as { n?: number }).n || 0)
      : 0;
    const status: GraphReadinessStatus = !active || activeMismatch || invalidReferences.length > 0 || revokedReferences.length > 0
      ? 'BLOCKED' : (!hasChangeTable ? 'WARNING' : 'READY');
    return this.makeCheck('REVISION_HISTORY', status, {
      counts: {
        active_graph_revisions: active ? 1 : 0,
        historical_manifests: manifests.length,
        invalid_references: invalidReferences.length,
        revoked_references: revokedReferences.length,
        configuration_changes: changeCount,
      },
      active_graph_revision_uid: active?.artifact_uid ?? null,
      current_graph_hash: expectedHash,
      active_revision_matches_current: !!active && !activeMismatch,
      invalid_manifest_ids: uniqueSorted(invalidReferences),
      revoked_manifest_ids: uniqueSorted(revokedReferences),
    },
      statusImpact(status,
        '当前图谱与已登记的图谱版本一致，历史任务均能找到对应版本。',
        '图谱版本可锚定，但变更记录表不可用；后续 MOC/变更影响范围需人工补证。',
        '缺少当前图谱版本、图谱与登记版本不一致，或历史任务引用的版本找不到；历史结论不可安全复现。',
        '当前没有可检查的图谱版本事实。'),
      { action: '登记当前图谱版本，修复历史任务的图谱引用并补齐变更记录。', owner_role: '版本与变更治理管理员', entrypoint: '版本与运行清单' });
  }

  private makeCheck(
    key: GraphReadinessCheckKey,
    status: GraphReadinessStatus,
    evidence: Record<string, unknown>,
    impact: string,
    remediation: GraphReadinessCheck['remediation'],
  ): GraphReadinessCheck {
    return { key, label: GRAPH_READINESS_LABELS[key], status, evidence, impact, remediation };
  }

  get(processCode: unknown, at = new Date().toISOString()): GraphReadinessReport {
    const pc = clean(processCode);
    if (!pc) throw new GraphReadinessError('PROCESS_CODE_REQUIRED', 'process_code 不能为空');
    if (!Number.isFinite(Date.parse(at))) throw new GraphReadinessError('AT_INVALID', 'at 必须是可解析的 ISO-8601 时间');
    const facts = this.loadFacts(pc);
    const binding = this.evaluateBindings(pc, facts, at);
    const quality = this.evaluateQuality(pc, facts, binding, at);
    const checks = [
      this.checkTopology(pc, facts),
      this.checkEdges(facts),
      this.checkMeasurementBinding(facts, binding),
      this.checkMeasurementQuality(pc, facts, binding, quality),
      this.checkBalanceAndConstraints(pc, facts),
      this.checkExternalGovernance(facts),
      this.checkModelCoverage(pc),
      this.checkRevisionHistory(pc, facts),
    ];
    const baseCheckKeys = new Set<string>(GRAPH_READINESS_BASE_CHECK_KEYS);
    const advancedCheckKeys = new Set<string>(GRAPH_READINESS_ADVANCED_MATURITY_CHECK_KEYS);
    const baseChecks = checks.filter(check => baseCheckKeys.has(check.key));
    const advancedChecks = checks.filter(check => advancedCheckKeys.has(check.key));
    const baseReadinessStatus = deriveReadinessOverallStatus(baseChecks);
    const advancedMaturityStatus = deriveReadinessOverallStatus(advancedChecks);
    const baseSummary = summarizeReadiness(baseChecks);
    const advancedSummary = summarizeReadiness(advancedChecks);
    const summary = summarizeReadiness(checks);
    const overallStatus = deriveReadinessOverallStatus(checks);
    const stableContent = {
      contract: GRAPH_READINESS_CONTRACT,
      process_code: pc,
      base_readiness_status: baseReadinessStatus,
      base_summary: baseSummary,
      advanced_maturity_status: advancedMaturityStatus,
      advanced_summary: advancedSummary,
      overall_status: overallStatus,
      summary,
      checks,
    };
    return {
      contract: GRAPH_READINESS_CONTRACT,
      process_code: pc,
      generated_at: at,
      base_readiness_status: baseReadinessStatus,
      base_summary: baseSummary,
      advanced_maturity_status: advancedMaturityStatus,
      advanced_summary: advancedSummary,
      overall_status: overallStatus,
      summary,
      checks,
      report_sha256: contentSha256(JSON.parse(canonicalJson(stableContent))),
    };
  }
}

export const graphReadinessService = new GraphReadinessService();
