/**
 * dxf-parser.ts
 * Phase 10-T1（V3.0）+ v1.1 B2-5（OPT-14）：CAD/P&ID DXF 图纸解析服务
 *
 * 职责：
 *   1. 读取 .dxf 文件，用 dxf-parser npm 包解析几何图元，并直接扫描 ENTITIES 段提取 INSERT 附带的 ATTRIB 属性
 *   2. 提取 INSERT 实体（图块插入点）→ 生成 cp_graph_nodes 候选；优先使用块内 ATTRIB 作为名称/位号，保留原始 block_name
 *   3. 提取独立自由 TEXT / MTEXT → 过滤标题栏/图框噪声与远距文本后，仅作为显式「待人工确认建议」suggested_texts，绝不静默覆写 display_name / node_code
 *   4. 提取 LINE/LWPOLYLINE 线段 → 通过 Bounding Box 碰撞检测生成 cp_graph_edges 候选
 *   5. 返回 {nodes, edges, unmatched_lines, layers}；本机路径不离开主进程
 *
 * 纯函数设计：不写数据库，返回候选数据供人工确认后批量写库。
 */

import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';

// ─── 类型定义 ─────────────────────────────────────────────────────────────────

export interface DxfBoundingBox {
  min_x: number;
  max_x: number;
  min_y: number;
  max_y: number;
}

/** 邻近自由文本建议（仅作人工确认参考，绝不静默覆写节点名称/位号） */
export interface DxfSuggestedText {
  text: string;
  distance: number;
  layer: string;
  entity_type: 'TEXT' | 'MTEXT';
}

/** 从 DXF 解析出的节点候选（INSERT 实体） */
export interface DxfCandidateNode {
  /** 临时 UUID（供边引用，不写库） */
  temp_id: string;
  /** 候选显示名称：优先取块内 ATTRIB，缺失时回退原始块名 */
  display_name: string;
  /** 原始图块名称（始终保留供人工核对） */
  block_name: string;
  /** 从块内 ATTRIB 提取的设备物理位号（未命中时为 null） */
  node_code: string | null;
  /** 名称来源：'attrib'（块内 ATTRIB 属性）| 'block_name'（原始块名） */
  label_source: 'attrib' | 'block_name';
  /** 块内附带的规范化 ATTRIB 键值对 */
  attributes: Record<string, string>;
  /** 邻近独立 TEXT/MTEXT 建议列表（仅作人工参考，不静默串标） */
  suggested_texts: DxfSuggestedText[];
  /** 建议的节点类型（由位号/名称与块名关键字推断） */
  node_type: string;
  /** 画布坐标（已做 Y 轴翻转）*/
  x: number;
  y: number;
  /** DXF 原始坐标 Z 高程（米，DXF 单位） */
  z: number;
  /** 包围盒（用于碰撞检测，已转换到画布坐标系） */
  bounding_box: DxfBoundingBox;
  /** 图层名称（调试用） */
  layer: string;
}

/** 从 DXF 解析出的边候选（LINE/LWPOLYLINE 实体） */
export interface DxfCandidateEdge {
  /** 起点连接的节点 temp_id */
  from_node_temp_id: string;
  /** 终点连接的节点 temp_id */
  to_node_temp_id: string;
  /** 推断的边类型 */
  edge_type: 'material' | 'energy' | 'signal';
  /** 图层名（用于判断线型） */
  layer: string;
}

export interface DxfParseResult {
  nodes: DxfCandidateNode[];
  edges: DxfCandidateEdge[];
  /** 因碰撞检测失败而丢弃的线段数量 */
  unmatched_lines: number;
  /** 解析的图层列表（调试用） */
  layers: string[];
}

// ─── 常量 ──────────────────────────────────────────────────────────────────

/** 无法从 BLOCKS 段计算包围盒时的默认半径（DXF 单位） */
const DEFAULT_HALF_SIZE = 50;

/** 画布 Y 偏置（防止负数坐标） */
const CANVAS_Y_OFFSET = 2000;

/** 邻近自由文本建议的最大默认搜索距离（画布单位） */
const DEFAULT_SUGGEST_RADIUS = 180;

/** 每个节点最多附带的邻近自由文本建议条数 */
const MAX_SUGGESTED_TEXTS = 3;

/** 块内 ATTRIB 位号标签优先级（大写匹配） */
const TAG_ATTRIB_KEYS = [
  'TAG', 'EQUIP_TAG', 'EQUIPMENT_TAG', 'ITEM_TAG', 'TAG_NO', 'TAGNO',
  'ITEM_NO', 'ITEM', 'EQ_NO', 'EQUIP_NO', 'CODE', 'NO', 'ID',
  '位号', '设备位号', '编号',
];

/** 块内 ATTRIB 名称/描述标签优先级（大写匹配） */
const NAME_ATTRIB_KEYS = [
  'NAME', 'EQUIP_NAME', 'EQUIPMENT_NAME', 'TITLE', 'DESC', 'DESCRIPTION', 'LABEL',
  '名称', '设备名称', '描述',
];

/** 标题栏/图框图层关键字（该类图层上的自由文本不进入设备建议） */
const TITLE_BLOCK_LAYER_RE = /TITLE|BORDER|FRAME|TB_|TBLOCK|SHEET|STAMP|LEGEND|NOTE_BOX|图框|标题栏|签字栏|图签/i;

/** 明显的标题栏元数据文案（过滤掉，避免串标） */
const TITLE_BLOCK_TEXT_RE = /^(?:(?:图号|图名|比例|日期|审核|校对|设计|制图|审定|版本|项目名称)(?:$|[\s:：=（(])|共\s*\d+\s*页|第\s*\d+\s*页|(?:DWG\s*NO\.?|SCALE|DATE|REV\.?|CHECKED|APPROVED|DRAWN)\b)/i;

// ─── 数值与文本清理工具 ───────────────────────────────────────────────────────

function parseFiniteFloat(raw: unknown, fallback = 0): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : fallback;
  if (typeof raw === 'string') {
    const n = parseFloat(raw.trim());
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

/** 清理 DXF TEXT/MTEXT 中的格式化控制符，输出干净单行文本 */
export function cleanDxfText(raw: string): string {
  if (!raw) return '';
  let s = String(raw);
  // 还原换行控制符 \P 与非断行空格 \~
  s = s.replace(/\\P/g, ' ').replace(/\\~/g, ' ');
  // 去掉 MTEXT 格式控制序列：\f...; \H...; \W...; \C...; \A...; \Q...; \T...; \S...^...;
  s = s.replace(/\\[fFHWCQATp][^;]*;/g, '');
  s = s.replace(/\\[LlOoKk]/g, '');
  // 去掉用于分组的花括号
  s = s.replace(/[{}]/g, '');
  // 合并空白并截断过长文本
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > 180) s = s.slice(0, 180).trim();
  return s;
}

// ─── 原始 DXF ENTITIES 段 INSERT + ATTRIB 扫描器 ──────────────────────────────

interface RawInsertAttribRecord {
  blockName: string;
  handle: string;
  x: number;
  y: number;
  attributes: Record<string, string>;
  orderedValues: string[];
}

/**
 * dxf-parser@1.1.2 会丢弃 INSERT 之后紧跟的 ATTRIB / SEQEND 实体。
 * 本扫描器严格按 DXF ASCII 组码（code/value 成对行）遍历 ENTITIES 段，
 * 将每个 INSERT 实体附带的 ATTRIB（直到 SEQEND 或下一个非 ATTRIB 实体）提取出来。
 */
function extractInsertAttribsFromDxfText(fileText: string): RawInsertAttribRecord[] {
  const lines = fileText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const records: RawInsertAttribRecord[] = [];

  let inSection = false;
  let inEntities = false;
  let currentEntity = '';
  let activeInsert: RawInsertAttribRecord | null = null;
  let expectingAttribs = false;
  let curAttribTag = '';
  let curAttribPrefix = '';
  let curAttribText = '';

  const flushAttrib = (): void => {
    if (!activeInsert) return;
    const tag = curAttribTag.trim().toUpperCase();
    const val = cleanDxfText(curAttribPrefix + curAttribText);
    if (val) {
      if (tag && !(tag in activeInsert.attributes)) {
        activeInsert.attributes[tag] = val;
      }
      activeInsert.orderedValues.push(val);
    }
    curAttribTag = '';
    curAttribPrefix = '';
    curAttribText = '';
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (!Number.isFinite(code)) continue;
    const value = lines[i + 1].trim();

    if (code === 0) {
      if (currentEntity === 'ATTRIB') {
        flushAttrib();
      }
      const upperVal = value.toUpperCase();
      if (upperVal === 'SECTION') {
        inSection = true;
        inEntities = false;
        currentEntity = '';
        activeInsert = null;
        expectingAttribs = false;
        continue;
      }
      if (upperVal === 'ENDSEC') {
        inSection = false;
        inEntities = false;
        currentEntity = '';
        activeInsert = null;
        expectingAttribs = false;
        continue;
      }
      if (!inEntities) continue;

      if (upperVal === 'INSERT') {
        activeInsert = {
          blockName: '',
          handle: '',
          x: 0,
          y: 0,
          attributes: {},
          orderedValues: [],
        };
        records.push(activeInsert);
        currentEntity = 'INSERT';
        expectingAttribs = false;
      } else if (upperVal === 'ATTRIB' && activeInsert) {
        currentEntity = 'ATTRIB';
        expectingAttribs = true;
        curAttribTag = '';
        curAttribPrefix = '';
        curAttribText = '';
      } else if (upperVal === 'SEQEND') {
        currentEntity = 'SEQEND';
        activeInsert = null;
        expectingAttribs = false;
      } else {
        currentEntity = upperVal;
        if (!expectingAttribs) activeInsert = null;
        else {
          activeInsert = null;
          expectingAttribs = false;
        }
      }
      continue;
    }

    if (inSection && !inEntities && code === 2 && value.toUpperCase() === 'ENTITIES') {
      inEntities = true;
      continue;
    }
    if (!inEntities) continue;

    if (currentEntity === 'INSERT' && activeInsert) {
      if (code === 2) activeInsert.blockName = value;
      else if (code === 5) activeInsert.handle = value;
      else if (code === 10) activeInsert.x = parseFiniteFloat(value, 0);
      else if (code === 20) activeInsert.y = parseFiniteFloat(value, 0);
      else if (code === 66) expectingAttribs = parseInt(value, 10) === 1;
    } else if (currentEntity === 'ATTRIB' && activeInsert) {
      if (code === 2) curAttribTag = value;
      else if (code === 3) curAttribPrefix += value;
      else if (code === 1) curAttribText += value;
    }
  }

  if (currentEntity === 'ATTRIB') {
    flushAttrib();
  }
  return records;
}

function resolveNodeIdentityFromAttribs(
  blockName: string,
  attribRec: RawInsertAttribRecord | undefined,
): {
  displayName: string;
  nodeCode: string | null;
  labelSource: 'attrib' | 'block_name';
  attributes: Record<string, string>;
} {
  const attrs = attribRec ? { ...attribRec.attributes } : {};
  const ordered = attribRec ? attribRec.orderedValues : [];

  if (Object.keys(attrs).length === 0 && ordered.length === 0) {
    return {
      displayName: blockName,
      nodeCode: null,
      labelSource: 'block_name',
      attributes: {},
    };
  }

  let matchedTag: string | null = null;
  for (const k of TAG_ATTRIB_KEYS) {
    if (attrs[k]) {
      matchedTag = attrs[k];
      break;
    }
  }

  let matchedName: string | null = null;
  for (const k of NAME_ATTRIB_KEYS) {
    if (attrs[k] && attrs[k] !== matchedTag) {
      matchedName = attrs[k];
      break;
    }
  }

  let displayName = blockName;
  if (matchedTag && matchedName) {
    displayName = `${matchedTag} ${matchedName}`;
  } else if (matchedTag) {
    displayName = matchedTag;
  } else if (matchedName) {
    displayName = matchedName;
  } else if (ordered.length > 0) {
    displayName = ordered[0];
  }

  if (displayName.length > 180) displayName = displayName.slice(0, 180).trim();

  return {
    displayName,
    nodeCode: matchedTag,
    labelSource: 'attrib',
    attributes: attrs,
  };
}

// ─── 节点类型推断 ─────────────────────────────────────────────────────────────

const NODE_TYPE_RULES: Array<[RegExp, string]> = [
  [/^(R-|REACT|REACTOR)/i,       'reactor'],
  [/^(P-|PUMP|CENTRIFUGAL)/i,    'pump'],
  [/(T-|TK-|TANK|VESSEL|V-\d)/i, 'tank'],
  [/(HE-|E-\d|HEAT|EXCHG|COND)/i, 'heat-exchanger'],
  [/(V-[A-Z]|VALVE|VLV|CV-|FV-)/i, 'valve'],
  [/(FT-|PT-|TT-|LT-|AT-|SENSOR|METER|XMIT)/i, 'sensor'],
];

function guessNodeType(primaryLabel: string, fallbackBlockName?: string): string {
  for (const [pattern, type] of NODE_TYPE_RULES) {
    if (pattern.test(primaryLabel)) return type;
  }
  if (fallbackBlockName && fallbackBlockName !== primaryLabel) {
    for (const [pattern, type] of NODE_TYPE_RULES) {
      if (pattern.test(fallbackBlockName)) return type;
    }
  }
  return 'unit';
}

/** 从图层名推断边类型 */
function guessEdgeType(layer: string): 'material' | 'energy' | 'signal' {
  const l = layer.toUpperCase();
  if (/INSTRUMENT|SIGNAL|CTRL|CONTROL|I\/O/.test(l)) return 'signal';
  if (/HEAT|STEAM|HOT|COOLING|UTILITY|ELECTRIC/.test(l)) return 'energy';
  return 'material'; // 默认物料管道
}

// ─── 包围盒计算与距离工具 ─────────────────────────────────────────────────────

/**
 * 从 dxf-parser 解析的 BLOCKS 段中，计算指定块的本地包围盒（相对于块基准点），
 * 然后叠加插入点得到全局包围盒（画布坐标系）。
 */
function computeBlockBoundingBox(
  blockName: string,
  insertX: number,
  insertY: number,
  blocks: Record<string, unknown>,
): DxfBoundingBox {
  try {
    const block = blocks[blockName] as {
      entities?: Array<{ type: string; vertices?: Array<{ x: number; y: number }> }>;
    } | undefined;

    if (!block || !Array.isArray(block.entities) || block.entities.length === 0) {
      throw new Error('no entities');
    }

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;

    for (const entity of block.entities) {
      const verts = entity.vertices;
      if (!Array.isArray(verts)) continue;
      for (const v of verts) {
        if (typeof v.x === 'number' && Number.isFinite(v.x)) { minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); }
        if (typeof v.y === 'number' && Number.isFinite(v.y)) { minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y); }
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) throw new Error('no valid vertices');

    // 扩展 10% padding 防止线端点刚好在边上
    const padX = Math.max((maxX - minX) * 0.1, 5);
    const padY = Math.max((maxY - minY) * 0.1, 5);

    return {
      min_x: insertX + minX - padX,
      max_x: insertX + maxX + padX,
      // Y 轴已翻转：本地 minY → 画布 maxY，本地 maxY → 画布 minY
      min_y: -insertY - maxY - padY + CANVAS_Y_OFFSET,
      max_y: -insertY - minY + padY + CANVAS_Y_OFFSET,
    };
  } catch {
    // 回退：以插入点为中心，DEFAULT_HALF_SIZE 半径
    const halfSize = DEFAULT_HALF_SIZE;
    return {
      min_x: insertX - halfSize,
      max_x: insertX + halfSize,
      min_y: -insertY - halfSize + CANVAS_Y_OFFSET,
      max_y: -insertY + halfSize + CANVAS_Y_OFFSET,
    };
  }
}

/** 检查点 (px, py) 是否在包围盒内 */
function pointInBoundingBox(
  px: number,
  py: number,
  bb: DxfBoundingBox,
): boolean {
  return px >= bb.min_x && px <= bb.max_x && py >= bb.min_y && py <= bb.max_y;
}

/** 点到包围盒边缘的最短欧氏距离（点在盒内返回 0） */
function distancePointToBoundingBox(px: number, py: number, bb: DxfBoundingBox): number {
  const dx = px < bb.min_x ? bb.min_x - px : (px > bb.max_x ? px - bb.max_x : 0);
  const dy = py < bb.min_y ? bb.min_y - py : (py > bb.max_y ? py - bb.max_y : 0);
  return Math.hypot(dx, dy);
}

interface FreeTextEntity {
  text: string;
  x: number;
  y: number;
  layer: string;
  entityType: 'TEXT' | 'MTEXT';
}

function collectFreeTextEntities(entities: Array<Record<string, unknown>>): FreeTextEntity[] {
  const list: FreeTextEntity[] = [];
  for (const ent of entities) {
    const t = ent['type'];
    if (t !== 'TEXT' && t !== 'MTEXT') continue;
    const layer = String(ent['layer'] ?? '0');
    if (TITLE_BLOCK_LAYER_RE.test(layer)) continue;

    const cleaned = cleanDxfText(String(ent['text'] ?? ''));
    if (!cleaned || TITLE_BLOCK_TEXT_RE.test(cleaned)) continue;

    const pt = (t === 'TEXT' ? (ent['startPoint'] ?? ent['position']) : (ent['position'] ?? ent['startPoint'])) as
      { x?: unknown; y?: unknown } | undefined;
    if (!pt) continue;
    const rawX = parseFiniteFloat(pt.x, NaN);
    const rawY = parseFiniteFloat(pt.y, NaN);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;

    list.push({
      text: cleaned,
      x: rawX,
      y: -rawY + CANVAS_Y_OFFSET,
      layer,
      entityType: t,
    });
  }
  return list;
}

function attachSuggestedTexts(nodes: DxfCandidateNode[], freeTexts: FreeTextEntity[]): void {
  if (nodes.length === 0 || freeTexts.length === 0) return;
  for (const node of nodes) {
    const bbW = Math.max(0, node.bounding_box.max_x - node.bounding_box.min_x);
    const bbH = Math.max(0, node.bounding_box.max_y - node.bounding_box.min_y);
    const maxRadius = Math.max(Math.max(bbW, bbH) * 1.5, DEFAULT_SUGGEST_RADIUS);
    const seen = new Set<string>();
    const matches: DxfSuggestedText[] = [];

    for (const ft of freeTexts) {
      const dist = distancePointToBoundingBox(ft.x, ft.y, node.bounding_box);
      if (dist > maxRadius) continue;
      if (seen.has(ft.text)) continue;
      seen.add(ft.text);
      matches.push({
        text: ft.text,
        distance: parseFloat(dist.toFixed(1)),
        layer: ft.layer,
        entity_type: ft.entityType,
      });
    }

    matches.sort((a, b) => a.distance - b.distance);
    node.suggested_texts = matches.slice(0, MAX_SUGGESTED_TEXTS);
  }
}

// ─── 主函数 ───────────────────────────────────────────────────────────────────

/**
 * 解析 .dxf 文件，返回节点和边候选列表。
 *
 * @param filePath  .dxf 文件的绝对路径
 * @throws Error    文件不存在、不是有效 DXF、或解析失败
 */
export function parseDxf(filePath: string): DxfParseResult {
  // 1. 读取文件
  if (!fs.existsSync(filePath)) {
    throw new Error(`文件不存在：${filePath}`);
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext !== '.dxf') {
    throw new Error(`不支持的文件格式：${ext}（仅接受 .dxf）`);
  }

  const fileText = fs.readFileSync(filePath, { encoding: 'utf-8' });
  if (!fileText || fileText.trim().length === 0) {
    throw new Error('DXF 文件内容为空');
  }

  // 2. 解析 DXF
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const DxfParser = require('dxf-parser');
  const parser = new DxfParser();
  let dxfData: {
    entities?: Array<Record<string, unknown>>;
    blocks?: Record<string, unknown>;
  };
  try {
    dxfData = parser.parseSync(fileText);
  } catch (e) {
    throw new Error(`DXF 解析失败：${(e as Error).message}`);
  }

  const entities = dxfData.entities ?? [];
  const blocks   = dxfData.blocks   ?? {};
  const rawInsertAttribs = extractInsertAttribsFromDxfText(fileText);

  // 3. 提取 INSERT 实体 → 节点候选（优先读取块内 ATTRIB，绝不静默套用邻近自由文本）
  const candidateNodes: DxfCandidateNode[] = [];
  const layerSet = new Set<string>();
  let insertOrdinal = 0;

  for (const ent of entities) {
    if (ent['type'] !== 'INSERT') continue;

    const blockName = String(ent['name'] ?? '未命名块');
    const pos = ent['position'] as { x?: unknown; y?: unknown; z?: unknown } ?? {};
    const rawX = parseFiniteFloat(pos.x, 0);
    const rawY = parseFiniteFloat(pos.y, 0);
    const rawZ = parseFiniteFloat(pos.z, 0);

    // DXF → 画布坐标：Y 轴翻转
    const canvasX = rawX;
    const canvasY = -rawY + CANVAS_Y_OFFSET;

    const layer = String(ent['layer'] ?? '0');
    layerSet.add(layer);

    const bb = computeBlockBoundingBox(blockName, rawX, rawY, blocks);

    // 按顺序对齐原始 INSERT 的 ATTRIB 记录（额外校验块名一致或坐标接近）
    let attribRec = rawInsertAttribs[insertOrdinal];
    if (attribRec && attribRec.blockName && attribRec.blockName !== blockName) {
      const matched = rawInsertAttribs.find(
        r => r.blockName === blockName && Math.abs(r.x - rawX) < 1e-3 && Math.abs(r.y - rawY) < 1e-3,
      );
      attribRec = matched ?? attribRec;
    }
    insertOrdinal += 1;

    const identity = resolveNodeIdentityFromAttribs(blockName, attribRec);

    candidateNodes.push({
      temp_id:         uuidv4(),
      display_name:    identity.displayName,
      block_name:      blockName,
      node_code:       identity.nodeCode,
      label_source:    identity.labelSource,
      attributes:      identity.attributes,
      suggested_texts: [],
      node_type:       guessNodeType(identity.nodeCode || identity.displayName, blockName),
      x:               Math.round(canvasX),
      y:               Math.round(canvasY),
      z:               parseFloat(rawZ.toFixed(2)),
      bounding_box:    bb,
      layer,
    });
  }

  // 3.5 收集独立自由 TEXT / MTEXT，仅作为显式建议列表附着（不覆写 display_name / node_code）
  const freeTexts = collectFreeTextEntities(entities);
  attachSuggestedTexts(candidateNodes, freeTexts);

  // 4. 提取 LINE/LWPOLYLINE → 线段候选，做碰撞检测
  const candidateEdges: DxfCandidateEdge[] = [];
  let unmatchedLines = 0;

  const lineEntities = entities.filter(e =>
    e['type'] === 'LINE' || e['type'] === 'LWPOLYLINE' || e['type'] === 'POLYLINE'
  );

  for (const ent of lineEntities) {
    const layer = String(ent['layer'] ?? '0');
    layerSet.add(layer);

    const vertices = ent['vertices'] as Array<{ x: unknown; y: unknown }> ?? [];
    if (vertices.length < 2) continue;

    for (let i = 0; i < vertices.length - 1; i++) {
      const v0 = vertices[i];
      const v1 = vertices[i + 1];

      const v0x = parseFiniteFloat(v0.x, NaN);
      const v0y = parseFiniteFloat(v0.y, NaN);
      const v1x = parseFiniteFloat(v1.x, NaN);
      const v1y = parseFiniteFloat(v1.y, NaN);
      if (!Number.isFinite(v0x) || !Number.isFinite(v0y) || !Number.isFinite(v1x) || !Number.isFinite(v1y)) {
        unmatchedLines++;
        continue;
      }

      const p0x = v0x, p0y = -v0y + CANVAS_Y_OFFSET;
      const p1x = v1x, p1y = -v1y + CANVAS_Y_OFFSET;

      const fromNode = candidateNodes.find(n => pointInBoundingBox(p0x, p0y, n.bounding_box));
      const toNode   = candidateNodes.find(n => pointInBoundingBox(p1x, p1y, n.bounding_box));

      if (fromNode && toNode && fromNode.temp_id !== toNode.temp_id) {
        const alreadyExists = candidateEdges.some(
          e => (e.from_node_temp_id === fromNode.temp_id && e.to_node_temp_id === toNode.temp_id) ||
               (e.from_node_temp_id === toNode.temp_id   && e.to_node_temp_id === fromNode.temp_id)
        );
        if (!alreadyExists) {
          candidateEdges.push({
            from_node_temp_id: fromNode.temp_id,
            to_node_temp_id:   toNode.temp_id,
            edge_type:         guessEdgeType(layer),
            layer,
          });
        }
      } else {
        unmatchedLines++;
      }
    }
  }

  return {
    nodes:           candidateNodes,
    edges:           candidateEdges,
    unmatched_lines: unmatchedLines,
    layers:          Array.from(layerSet).sort(),
  };
}
