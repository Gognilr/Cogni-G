/**
 * dxf-parser.ts
 * Phase 10-T1（V3.0）：CAD/P&ID DXF 图纸解析服务
 *
 * 职责：
 *   1. 读取 .dxf 文件，用 dxf-parser npm 包解析
 *   2. 提取 INSERT 实体（图块插入点）→ 生成 cp_graph_nodes 候选
 *   3. 提取 LINE/LWPOLYLINE 线段 → 通过 Bounding Box 碰撞检测生成 cp_graph_edges 候选
 *   4. 返回 {nodes, edges, unmatchedLines, rawFilePath}
 *
 * 算法：
 *   - Bounding Box（AABB）：以插入点为中心，优先从 BLOCKS 段读取块图元计算实际包围盒；
 *     若 BLOCKS 段缺失则用默认半径 DEFAULT_HALF_SIZE = 50 单位
 *   - 节点类型推断：从 block name 中检测关键字（R-/REACT/PUMP/TANK/HEAT/VALVE/SENSOR...）
 *   - Y 轴翻转：DXF 坐标系 Y 向上，AntV X6 画布 Y 向下，解析时对 Y 取负并平移偏置
 *
 * 依赖：
 *   - dxf-parser@1.1.2（npm install dxf-parser，已安装）
 *   - uuid（已存在于 dependencies）
 *   - fs（Node.js built-in）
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

/** 从 DXF 解析出的节点候选（INSERT 实体） */
export interface DxfCandidateNode {
  /** 临时 UUID（供边引用，不写库） */
  temp_id: string;
  /** 块名称（如 "R-101"、"PUMP_A"）→ 作为默认 display_name */
  display_name: string;
  /** 建议的节点类型（由块名关键字推断） */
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
  /** 解析的原始文件路径 */
  raw_file_path: string;
  /** 解析的图层列表（调试用） */
  layers: string[];
}

// ─── 常量 ──────────────────────────────────────────────────────────────────

/** 无法从 BLOCKS 段计算包围盒时的默认半径（DXF 单位） */
const DEFAULT_HALF_SIZE = 50;

/** 画布 Y 偏置（防止负数坐标） */
const CANVAS_Y_OFFSET = 2000;

// ─── 节点类型推断 ─────────────────────────────────────────────────────────────

const NODE_TYPE_RULES: Array<[RegExp, string]> = [
  [/^(R-|REACT|REACTOR)/i,       'reactor'],
  [/^(P-|PUMP|CENTRIFUGAL)/i,    'pump'],
  [/(T-|TK-|TANK|VESSEL|V-\d)/i, 'tank'],
  [/(HE-|E-\d|HEAT|EXCHG|COND)/i, 'heat-exchanger'],
  [/(V-[A-Z]|VALVE|VLV|CV-|FV-)/i, 'valve'],
  [/(FT-|PT-|TT-|LT-|AT-|SENSOR|METER|XMIT)/i, 'sensor'],
];

function guessNodeType(blockName: string): string {
  for (const [pattern, type] of NODE_TYPE_RULES) {
    if (pattern.test(blockName)) return type;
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

// ─── 包围盒计算 ──────────────────────────────────────────────────────────────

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
        if (typeof v.x === 'number') { minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); }
        if (typeof v.y === 'number') { minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y); }
      }
    }

    if (!isFinite(minX)) throw new Error('no valid vertices');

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
  // 使用 require（避免 ESM/CJS 混用问题）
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

  // 3. 提取 INSERT 实体 → 节点候选
  const candidateNodes: DxfCandidateNode[] = [];
  const layerSet = new Set<string>();

  for (const ent of entities) {
    if (ent['type'] !== 'INSERT') continue;

    const blockName = String(ent['name'] ?? '未命名块');
    const pos = ent['position'] as { x?: number; y?: number; z?: number } ?? {};
    const rawX = typeof pos.x === 'number' ? pos.x : 0;
    const rawY = typeof pos.y === 'number' ? pos.y : 0;
    const rawZ = typeof pos.z === 'number' ? pos.z : 0;

    // DXF → 画布坐标：Y 轴翻转
    const canvasX = rawX;
    const canvasY = -rawY + CANVAS_Y_OFFSET;

    const layer = String(ent['layer'] ?? '0');
    layerSet.add(layer);

    const bb = computeBlockBoundingBox(blockName, canvasX, canvasY, blocks);

    candidateNodes.push({
      temp_id:      uuidv4(),
      display_name: blockName,
      node_type:    guessNodeType(blockName),
      x:            Math.round(canvasX),
      y:            Math.round(canvasY),
      z:            parseFloat(rawZ.toFixed(2)),
      bounding_box: bb,
      layer,
    });
  }

  // 4. 提取 LINE/LWPOLYLINE → 线段候选，做碰撞检测
  const candidateEdges: DxfCandidateEdge[] = [];
  let unmatchedLines = 0;

  const lineEntities = entities.filter(e =>
    e['type'] === 'LINE' || e['type'] === 'LWPOLYLINE' || e['type'] === 'POLYLINE'
  );

  for (const ent of lineEntities) {
    const layer = String(ent['layer'] ?? '0');
    layerSet.add(layer);

    // 提取端点列表（LINE 有 vertices[0] 和 vertices[1]；LWPOLYLINE/POLYLINE 可能有多段）
    const vertices = ent['vertices'] as Array<{ x: number; y: number }> ?? [];
    if (vertices.length < 2) continue;

    // 对相邻顶点对进行碰撞检测（支持多段线的每一段）
    for (let i = 0; i < vertices.length - 1; i++) {
      const v0 = vertices[i];
      const v1 = vertices[i + 1];

      const p0x = v0.x, p0y = -v0.y + CANVAS_Y_OFFSET;
      const p1x = v1.x, p1y = -v1.y + CANVAS_Y_OFFSET;

      // 找包含 p0 的节点
      const fromNode = candidateNodes.find(n => pointInBoundingBox(p0x, p0y, n.bounding_box));
      // 找包含 p1 的节点
      const toNode   = candidateNodes.find(n => pointInBoundingBox(p1x, p1y, n.bounding_box));

      if (fromNode && toNode && fromNode.temp_id !== toNode.temp_id) {
        // 避免同一对节点重复添加边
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
    raw_file_path:   filePath,
    layers:          Array.from(layerSet).sort(),
  };
}
