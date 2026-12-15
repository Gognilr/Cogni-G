/**
 * V6.8 H16：节点物理约束与连线设计参数的结构化编辑（服务端校验 + 同事务留痕）。
 *
 * 背景：参数边界卡的「节点物理约束」「连线设计参数」两类边界原先只能经行业包导入或裸通道写入，
 * 界面上没有编辑器，也没有任何服务端校验（上下限颠倒、单位不符、非数值都能直接落库）。
 *
 * 做法（不另开写路径）：
 *  - 写入仍走既有 graph:updateNode / graph:updateEdge 两条通道，由通道在命中边界字段时转入本服务；
 *    本服务只负责：校验 → 经 graphRepository 原样落库 → 同事务补记「配置修改记录」（GRAPH_REVISION 域）
 *    与审计，任何一步失败整体回滚。
 *  - 校验在服务端做（renderer 的校验只是体验），非法值一律拒绝并给出人话原因 + 机读原因码。
 *  - 只校验「本次改动涉及的项」：库里原有的、本次未触碰的老数据不会让无关保存被拦住。
 *
 * 读取方（约束编译器、参数边界卡、矛盾检查、规则引擎）读的是同一张表同一列，
 * 写入落库后即可见新值，本文件不改任何读取方。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { graphRepository } from '../repositories/graph-repository';
import type { UpdateEdgeParams, UpdateNodeParams } from '../repositories/graph-repository';
import { configurationChangeSetService } from './configuration-change-set-service';
import { normalizeUnitCode } from './industrial-quantity-service';

type DB = Database.Database;

export type BoundaryEditErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_JSON'
  | 'NOT_AN_OBJECT'
  | 'FIELD_UNKNOWN'
  | 'NOT_A_NUMBER'
  | 'BOUNDS_INVERTED'
  | 'UNIT_UNKNOWN'
  | 'UNIT_MISMATCH'
  | 'UNIT_REQUIRED'
  | 'OUT_OF_RANGE'
  | 'TEXT_TOO_LONG';

export class BoundaryEditError extends Error {
  constructor(readonly code: BoundaryEditErrorCode, message: string) {
    super(message);
    this.name = 'BoundaryEditError';
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 一个条目是否长得像「上下限」：含 min / max / lower / upper / safe_range_* 任一键。 */
const RANGE_KEYS = ['min', 'max', 'lower', 'upper', 'safe_range_min', 'safe_range_max'] as const;
const looksLikeRange = (v: unknown): v is Record<string, unknown> =>
  isPlainObject(v) && RANGE_KEYS.some(k => Object.prototype.hasOwnProperty.call(v, k));

function readBounds(range: Record<string, unknown>): { lo: unknown; hi: unknown } {
  return {
    lo: range.min ?? range.lower ?? range.safe_range_min,
    hi: range.max ?? range.upper ?? range.safe_range_max,
  };
}

function tableExists(db: DB, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}
function hasColumn(db: DB, table: string, column: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column));
}

interface FieldInfo { field_code: string; field_name: string | null; unit: string | null; canonical_unit: string | null }

function readField(db: DB, fieldCode: string): FieldInfo | null {
  if (!tableExists(db, 'field_dictionary')) return null;
  const canonical = hasColumn(db, 'field_dictionary', 'canonical_unit') ? 'canonical_unit' : 'NULL AS canonical_unit';
  return (db.prepare(`SELECT field_code, field_name, unit, ${canonical} FROM field_dictionary WHERE field_code = ? LIMIT 1`).get(fieldCode) as FieldInfo | undefined) ?? null;
}

const fieldLabel = (f: FieldInfo | null, code: string): string => (f?.field_name && String(f.field_name).trim()) || code;
const referenceUnit = (f: FieldInfo | null): string | null => {
  const u = (f?.canonical_unit && String(f.canonical_unit).trim()) || (f?.unit && String(f.unit).trim()) || '';
  return u || null;
};

/** 单位是否在单位字典里（或恰好等于该字段自己登记的单位——字典里没有的自定义单位不因此被冤拦）。 */
function unitKnown(db: DB, unit: string, field: FieldInfo | null): boolean {
  const norm = normalizeUnitCode(unit);
  if (!norm) return false;
  const ref = referenceUnit(field);
  if (ref && normalizeUnitCode(ref) === norm) return true;
  if (!tableExists(db, 'units')) return false;
  const rows = db.prepare('SELECT unit_code FROM units').all() as Array<{ unit_code: string }>;
  return rows.some(r => normalizeUnitCode(r.unit_code) === norm);
}

function parseObjectJson(text: unknown, what: string): Record<string, unknown> | null {
  if (text === null || text === undefined) return null;
  if (typeof text !== 'string') throw new BoundaryEditError('INVALID_JSON', `${what}必须是文本形式的结构`);
  const trimmed = text.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { throw new BoundaryEditError('INVALID_JSON', `${what}不是合法的结构，无法保存`); }
  if (!isPlainObject(parsed)) throw new BoundaryEditError('NOT_AN_OBJECT', `${what}必须是「名称 → 内容」的结构`);
  return parsed;
}

function safeParse(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : {};
  } catch { return {}; }
}

/**
 * 校验一份节点物理约束。只校验相对 `previous` 有变化的项；返回规范化后的文本（空对象 → null）。
 * - 上下限项：两端都必须是有限数值，且下限严格小于上限；
 * - 字段必须是字段字典里的参数（编辑器里是下拉选择，不是手输）；
 * - 单位若填写，必须在单位字典里，且与该字段的规范单位一致。
 */
export function validateNodeConstraints(db: DB, nextText: unknown, previousText: unknown): string | null {
  const next = parseObjectJson(nextText, '设备物理约束');
  if (!next || Object.keys(next).length === 0) return null;
  const previous = safeParse(previousText);
  for (const [key, value] of Object.entries(next)) {
    const changed = JSON.stringify(value) !== JSON.stringify(previous[key]);
    if (!changed) continue;
    if (looksLikeRange(value)) {
      const field = readField(db, key);
      // 顶层的 lower / upper 等是节点自身绑定字段的范围，不是「字段名 → 范围」，不要求键是字段
      const isTopLevelRangeKey = (RANGE_KEYS as readonly string[]).includes(key);
      if (!field && !isTopLevelRangeKey) throw new BoundaryEditError('FIELD_UNKNOWN', `「${key}」不是字段字典里的参数，请从列表里选择`);
      const label = fieldLabel(field, key);
      const { lo, hi } = readBounds(value);
      // Q-186：允许只填一端（如只填最高设计温度）；填了的一端必须是数值，两端都填时下限须小于上限
      const loSet = lo !== undefined && lo !== null && lo !== '';
      const hiSet = hi !== undefined && hi !== null && hi !== '';
      if (!loSet && !hiSet) throw new BoundaryEditError('NOT_A_NUMBER', `「${label}」的上下限至少要填一端`);
      if ((loSet && !isFiniteNumber(lo)) || (hiSet && !isFiniteNumber(hi))) throw new BoundaryEditError('NOT_A_NUMBER', `「${label}」的上下限必须是数值`);
      if (loSet && hiSet && (lo as number) >= (hi as number)) throw new BoundaryEditError('BOUNDS_INVERTED', `「${label}」的下限必须小于上限`);
      const unit = value.unit;
      if (unit !== undefined && unit !== null && unit !== '') {
        if (typeof unit !== 'string') throw new BoundaryEditError('UNIT_UNKNOWN', `「${label}」的单位不是有效的单位`);
        if (!unitKnown(db, unit, field)) throw new BoundaryEditError('UNIT_UNKNOWN', `「${label}」的单位「${unit}」不在单位字典里，请从列表里选择`);
        const ref = referenceUnit(field);
        if (ref && normalizeUnitCode(ref) !== normalizeUnitCode(unit)) {
          throw new BoundaryEditError('UNIT_MISMATCH', `「${label}」的单位应为「${ref}」，与字段字典保持一致，当前是「${unit}」`);
        }
      }
    } else if (isRangeKeyAlone(key, value)) {
      // 顶层 lower/upper/min/max 单独出现（数值）：必须是数值
      if (!isFiniteNumber(value)) throw new BoundaryEditError('NOT_A_NUMBER', `「${key}」必须是数值`);
    }
  }
  // 顶层成对出现的 lower/upper（或 min/max）：下限必须小于上限
  const loTop = next.lower ?? next.min ?? next.safe_range_min;
  const hiTop = next.upper ?? next.max ?? next.safe_range_max;
  if (isFiniteNumber(loTop) && isFiniteNumber(hiTop) && loTop >= hiTop) {
    throw new BoundaryEditError('BOUNDS_INVERTED', '设备自身的下限必须小于上限');
  }
  return JSON.stringify(next);
}

function isRangeKeyAlone(key: string, _value: unknown): boolean {
  return (RANGE_KEYS as readonly string[]).includes(key);
}

interface EdgeRow {
  edge_id: string; from_node: string; to_node: string; medium: string | null;
  flow_quantity: number | null; flow_unit: string | null; design_pressure: number | null; design_temperature: number | null;
  design_params_json: string | null; linked_flow_field_code: string | null; is_active: number;
}

/** 连线设计参数相关的更新键；只有出现其中任一个才进入本服务的校验与留痕。 */
export const EDGE_DESIGN_KEYS = ['medium', 'designPressure', 'designTemperature', 'flowQuantity', 'flowUnit', 'designParamsJson'] as const;
export const hasEdgeDesignChange = (p: UpdateEdgeParams | undefined | null): boolean =>
  !!p && EDGE_DESIGN_KEYS.some(k => (p as Record<string, unknown>)[k] !== undefined);
export const hasNodeConstraintChange = (p: UpdateNodeParams | undefined | null): boolean =>
  !!p && p.physicalConstraintsJson !== undefined;

function numberOrNull(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (!isFiniteNumber(value)) throw new BoundaryEditError('NOT_A_NUMBER', `${label}必须是数值`);
  return value;
}

/** 校验连线设计参数（合并现状后判定）；返回规范化后的更新参数。 */
export function validateEdgeDesign(db: DB, current: EdgeRow, params: UpdateEdgeParams): UpdateEdgeParams {
  const out: UpdateEdgeParams = { ...params };
  if (params.medium !== undefined) {
    if (params.medium !== null && typeof params.medium !== 'string') throw new BoundaryEditError('TEXT_TOO_LONG', '介质名称必须是文字');
    const m = params.medium === null ? null : params.medium.trim();
    if (m && m.length > 64) throw new BoundaryEditError('TEXT_TOO_LONG', '介质名称不能超过 64 个字');
    out.medium = m || null;
  }
  if (params.designPressure !== undefined) {
    const v = numberOrNull(params.designPressure, '设计压力');
    if (v !== null && v < 0) throw new BoundaryEditError('OUT_OF_RANGE', '设计压力不能为负数');
    out.designPressure = v;
  }
  if (params.designTemperature !== undefined) {
    const v = numberOrNull(params.designTemperature, '设计温度');
    if (v !== null && v < -273.15) throw new BoundaryEditError('OUT_OF_RANGE', '设计温度不能低于绝对零度');
    out.designTemperature = v;
  }
  if (params.flowQuantity !== undefined) {
    const v = numberOrNull(params.flowQuantity, '设计流量');
    if (v !== null && v < 0) throw new BoundaryEditError('OUT_OF_RANGE', '设计流量不能为负数');
    out.flowQuantity = v;
  }
  if (params.flowUnit !== undefined) {
    if (params.flowUnit !== null && typeof params.flowUnit !== 'string') throw new BoundaryEditError('UNIT_UNKNOWN', '流量单位不是有效的单位');
    out.flowUnit = params.flowUnit === null ? null : (params.flowUnit.trim() || null);
  }
  if (params.designParamsJson !== undefined) {
    const parsed = parseObjectJson(params.designParamsJson, '其它设计参数');
    out.designParamsJson = parsed && Object.keys(parsed).length > 0 ? JSON.stringify(parsed) : null;
  }

  // 流量与单位：有流量就必须有单位；单位在字典里；与绑定的流量字段规范单位一致
  const quantity = out.flowQuantity !== undefined ? out.flowQuantity : current.flow_quantity;
  const unit = out.flowUnit !== undefined ? out.flowUnit : current.flow_unit;
  const touchesFlow = params.flowQuantity !== undefined || params.flowUnit !== undefined;
  if (touchesFlow) {
    if (quantity !== null && quantity !== undefined && !unit) throw new BoundaryEditError('UNIT_REQUIRED', '填写了设计流量，请同时选择流量单位');
    if (unit) {
      const boundCode = (params.linkedFlowFieldCode !== undefined ? params.linkedFlowFieldCode : current.linked_flow_field_code) || null;
      const field = boundCode ? readField(db, boundCode) : null;
      if (!unitKnown(db, unit, field)) throw new BoundaryEditError('UNIT_UNKNOWN', `流量单位「${unit}」不在单位字典里，请从列表里选择`);
      const ref = referenceUnit(field);
      if (ref && normalizeUnitCode(ref) !== normalizeUnitCode(unit)) {
        throw new BoundaryEditError('UNIT_MISMATCH', `流量单位应为「${ref}」，与绑定的流量字段「${fieldLabel(field, boundCode ?? '')}」保持一致，当前是「${unit}」`);
      }
    }
  }
  return out;
}

class GraphBoundaryEditService {
  /** 节点更新：命中物理约束时校验 + 同事务补记修改记录与审计；否则等同直接调用仓库。 */
  updateNode(nodeId: string, params: UpdateNodeParams, actor: string, dbOverride?: DB): boolean {
    const db = dbOverride ?? getDatabase();
    return db.transaction(() => {
      const row = db.prepare('SELECT node_id, display_name, process_code, physical_constraints_json FROM cp_graph_nodes WHERE node_id = ? AND is_active = 1').get(nodeId) as
        { node_id: string; display_name: string | null; process_code: string | null; physical_constraints_json: string | null } | undefined;
      if (!row) return false;
      const touched = hasNodeConstraintChange(params);
      const next: UpdateNodeParams = { ...params };
      if (touched) next.physicalConstraintsJson = validateNodeConstraints(db, params.physicalConstraintsJson, row.physical_constraints_json);
      const ok = graphRepository.updateNode(nodeId, next);
      if (!ok) return false;
      if (touched) {
        const before = row.physical_constraints_json ?? null;
        const after = next.physicalConstraintsJson ?? null;
        if (before !== after) {
          configurationChangeSetService.registerAutoApplied(
            'GRAPH_REVISION', `graph_node|${nodeId}|physical_constraints`,
            { physical_constraints_json: before }, { physical_constraints_json: after }, actor,
          );
          auditRepository.writeAuditLog({
            action_code: 'GRAPH_NODE_CONSTRAINTS_UPDATED', action_target_type: 'graph_node', action_target_uuid: nodeId,
            operator_name: actor,
            detail_json: JSON.stringify({ node_id: nodeId, display_name: row.display_name, process_code: row.process_code, before, after }),
          }, db);
        }
      }
      return true;
    })();
  }

  /** 连线更新：命中设计参数时校验 + 同事务补记修改记录与审计；否则等同直接调用仓库。 */
  updateEdge(edgeId: string, params: UpdateEdgeParams, actor: string, dbOverride?: DB): boolean {
    const db = dbOverride ?? getDatabase();
    return db.transaction(() => {
      const row = db.prepare('SELECT * FROM cp_graph_edges WHERE edge_id = ? AND is_active = 1').get(edgeId) as EdgeRow | undefined;
      if (!row) return false;
      const touched = hasEdgeDesignChange(params);
      const next = touched ? validateEdgeDesign(db, row, params) : params;
      const ok = graphRepository.updateEdge(edgeId, next);
      if (!ok) return false;
      if (touched) {
        const snap = (r: Pick<EdgeRow, 'medium' | 'flow_quantity' | 'flow_unit' | 'design_pressure' | 'design_temperature' | 'design_params_json'>) => ({
          medium: r.medium ?? null, flow_quantity: r.flow_quantity ?? null, flow_unit: r.flow_unit ?? null,
          design_pressure: r.design_pressure ?? null, design_temperature: r.design_temperature ?? null, design_params_json: r.design_params_json ?? null,
        });
        const after = db.prepare('SELECT * FROM cp_graph_edges WHERE edge_id = ?').get(edgeId) as EdgeRow;
        const b = snap(row); const a = snap(after);
        if (JSON.stringify(b) !== JSON.stringify(a)) {
          configurationChangeSetService.registerAutoApplied('GRAPH_REVISION', `graph_edge|${edgeId}|design_params`, b, a, actor);
          auditRepository.writeAuditLog({
            action_code: 'GRAPH_EDGE_DESIGN_UPDATED', action_target_type: 'graph_edge', action_target_uuid: edgeId,
            operator_name: actor,
            detail_json: JSON.stringify({ edge_id: edgeId, from: row.from_node, to: row.to_node, before: b, after: a }),
          }, db);
        }
      }
      return true;
    })();
  }
}

export const graphBoundaryEditService = new GraphBoundaryEditService();
