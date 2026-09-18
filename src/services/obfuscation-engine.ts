/**
 * obfuscation-engine.ts
 * Phase 9-T1（V3.0）：图拓扑感知脱敏 — 动态密码本
 *
 * 职责：
 *   1. 节点换皮：将真实设备位号/名称（R-101 反应器）映射为无语义别名（Node_8f2a1b3c）
 *   2. 介质洗稿：将真实介质名（高压氢气）映射为 Fluid_Alpha/Beta/... 序列
 *   3. 数值无量纲化：基于 industrial_limits 表归一化，输出偏离度
 *   4. 反向还原：alias → 真实名称（供 DecryptionEngine 调用）
 *
 * 设计约束：
 *   - ObfuscationContext 与 TaskID 绑定，实例不持久化（不写数据库）
 *   - 同一 Context 内同一节点/介质输出唯一一致的别名（幂等）
 *   - 依赖 IndustrialLimitsRepository 做无量纲化（懒查询、本地缓存）
 *   - 纯内存操作，无副作用
 */

import * as crypto from 'crypto';
import { IndustrialLimitsRepository, IndustrialLimit } from '../repositories/industrial-limits-repository';

// ─── 常量 ──────────────────────────────────────────────────────────────────

/** 介质别名顺序（最多 24 种介质，超出则退化为 Fluid_XX 序号） */
const FLUID_GREEK_LABELS = [
  'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta',
  'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu',
  'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma',
  'Tau', 'Upsilon', 'Phi', 'Chi', 'Psi', 'Omega',
];

// ─── 接口 ──────────────────────────────────────────────────────────────────

export interface AliasEntry {
  alias: string;
  originalId: string;      // 原始唯一键（nodeId 或介质名）
  originalLabel: string;   // 原始显示标签（display_name / nodeCode / medium）
  type: 'node' | 'fluid';
}

export interface NormalizationResult {
  /** 归一化偏离度 (v - mid) / (max - min)，范围约 [-1, 1] */
  deviation: number;
  /** 原始极值区间（用于反向验证） */
  min_value: number;
  max_value: number;
  unit: string | null;
}

// ─── 主类 ──────────────────────────────────────────────────────────────────

/**
 * 图拓扑感知脱敏上下文。
 * 使用方式：每个分析任务创建一个新实例，分析结束后丢弃（或调用 clear()）。
 */
export class ObfuscationContext {
  private readonly taskId: number;

  /** nodeId（UUID）→ 别名，如 "uuid-xxx" → "Node_8f2a1b3c" */
  private readonly nodeForwardMap: Map<string, string> = new Map();
  /** 别名 → 原始标签（displayName 或 nodeCode 优先），用于解密 */
  private readonly nodeReverseMap: Map<string, string> = new Map();

  /** 介质名 → 别名，如 "高压氢气" → "Fluid_Alpha" */
  private readonly fluidForwardMap: Map<string, string> = new Map();
  /** 别名 → 介质名，用于解密 */
  private readonly fluidReverseMap: Map<string, string> = new Map();

  /** field_code → 别名，如 "temperature" → "F_0001"（自增，单上下文内绝对唯一） */
  private readonly fieldForwardMap: Map<string, string> = new Map();
  /** 别名 → field_code，用于解密 */
  private readonly fieldReverseMap: Map<string, string> = new Map();

  /** industrial_limits 本地缓存（按 param_code 索引） */
  private readonly limitsCache: Map<string, IndustrialLimit> = new Map();

  private readonly limitsRepo: IndustrialLimitsRepository;

  constructor(taskId: number) {
    this.taskId = taskId;
    this.limitsRepo = new IndustrialLimitsRepository();
  }

  // ── 节点换皮 ───────────────────────────────────────────────────────────────

  /**
   * 为节点生成/返回固定别名（幂等）。
   *
   * 别名格式：`Node_[8位大写十六进制]`（基于 nodeId 的 SHA-256 前 4 字节，与 taskId 混入）
   *
   * @param nodeId      图谱节点 UUID（来自 cp_graph_nodes.node_id）
   * @param displayName 节点显示名称（如 "一号反应器"）
   * @param nodeCode    仪表位号（如 "R-101"），优先作为还原标签
   */
  aliasNode(nodeId: string, displayName: string, nodeCode?: string | null): string {
    if (this.nodeForwardMap.has(nodeId)) {
      return this.nodeForwardMap.get(nodeId)!;
    }

    // 生成确定性别名：SHA-256(taskId + ":" + nodeId) → 取前 4 字节转十六进制
    const hash = crypto
      .createHash('sha256')
      .update(`${this.taskId}:node:${nodeId}`)
      .digest('hex')
      .slice(0, 8)
      .toUpperCase();
    const alias = `Node_${hash}`;

    this.nodeForwardMap.set(nodeId, alias);
    // 还原优先显示 nodeCode（如 R-101），无 nodeCode 时用 displayName
    const restoreLabel = nodeCode ? `${nodeCode}（${displayName}）` : displayName;
    this.nodeReverseMap.set(alias, restoreLabel);

    return alias;
  }

  /**
   * 返回所有已注册节点的别名映射列表（alias → restoreLabel）。
   * 供 LLM Gateway 在 YAML Prompt 中插入"节点代码表"注释（可选）。
   */
  getNodeAliasEntries(): Array<{ alias: string; restoreLabel: string }> {
    return Array.from(this.nodeReverseMap.entries()).map(([alias, restoreLabel]) => ({
      alias,
      restoreLabel,
    }));
  }

  // ── 介质洗稿 ───────────────────────────────────────────────────────────────

  /**
   * 为介质名生成/返回希腊字母序列别名（幂等）。
   * 格式：`Fluid_Alpha`、`Fluid_Beta`…（超出 24 种后为 `Fluid_F25` 等）
   *
   * @param medium 原始介质名（如 "高压氢气"、"乙醇蒸汽"）
   */
  aliasFluid(medium: string): string {
    if (!medium || medium.trim() === '') return 'Fluid_Unknown';
    const key = medium.trim();

    if (this.fluidForwardMap.has(key)) {
      return this.fluidForwardMap.get(key)!;
    }

    const idx = this.fluidForwardMap.size;
    const alias = idx < FLUID_GREEK_LABELS.length
      ? `Fluid_${FLUID_GREEK_LABELS[idx]}`
      : `Fluid_F${idx + 1}`;

    this.fluidForwardMap.set(key, alias);
    this.fluidReverseMap.set(alias, key);

    return alias;
  }

  // ── 字段代码换皮 ───────────────────────────────────────────────────────────

  /**
   * 为 field_code 生成/返回别名（幂等）。
   *
   * 采用自增序号 `F_0001`、`F_0002`…，单个上下文内**绝对唯一、无哈希碰撞可能**
   * （替代原 llm-gateway 的 DJB2 32 位哈希——后者在大量测点时存在碰撞风险，
   * 可能令大模型混淆不同工艺参数）。同时维护反向映射，支持后续还原。
   *
   * @param fieldCode 工艺/质量字段编码（如 "temperature"、"sulfur_content"）
   */
  aliasField(fieldCode: string): string {
    if (!fieldCode || fieldCode.trim() === '') return 'F_0000';
    const key = fieldCode.trim();
    if (this.fieldForwardMap.has(key)) {
      return this.fieldForwardMap.get(key)!;
    }
    const alias = 'F_' + String(this.fieldForwardMap.size + 1).padStart(4, '0');
    this.fieldForwardMap.set(key, alias);
    this.fieldReverseMap.set(alias, key);
    return alias;
  }

  /** 还原 field_code 别名（未知别名原样返回） */
  restoreField(alias: string): string {
    return this.fieldReverseMap.get(alias) ?? alias;
  }

  /**
   * 返回所有已注册字段别名的映射列表（alias → originalFieldCode）。
   * 供 external-model-call-service 在分析结束、clear() 前持久化到 task_field_mappings，
   * 确保 restore() 可反查 F_xxxx 别名到真实 field_code。
   */
  getFieldAliasEntries(): Array<{ alias: string; originalFieldCode: string }> {
    return Array.from(this.fieldReverseMap.entries()).map(([alias, code]) => ({ alias, originalFieldCode: code }));
  }

  /** 当前已注册字段别名数量 */
  get fieldAliasCount(): number { return this.fieldForwardMap.size; }

  // ── 数值无量纲化 ──────────────────────────────────────────────────────────

  /**
   * 将测量值归一化为 industrial_limits 极值区间内的偏离度。
   * 公式：deviation = (value - midpoint) / (max - min)
   *
   * 若 industrial_limits 表中找不到该 param_code，返回 null（调用方自行决策是否回退原值）。
   *
   * @param value     当前测量值
   * @param fieldCode 参数编码，对应 industrial_limits.param_code
   */
  normalizeDimension(value: number, fieldCode: string): NormalizationResult | null {
    let limit = this.limitsCache.get(fieldCode) ?? null;
    if (!limit) {
      limit = this.limitsRepo.getLimit(fieldCode);
      if (limit) this.limitsCache.set(fieldCode, limit);
    }
    if (!limit) return null;

    const range = limit.max_value - limit.min_value;
    if (range <= 0) return null;

    const mid = (limit.min_value + limit.max_value) / 2;
    const deviation = parseFloat(((value - mid) / range).toFixed(4));

    return {
      deviation,
      min_value: limit.min_value,
      max_value: limit.max_value,
      unit: limit.unit,
    };
  }

  // ── 反向还原 ──────────────────────────────────────────────────────────────

  /**
   * 将别名还原为原始标签。支持节点别名（Node_XXXXXXXX）和介质别名（Fluid_XXX）。
   * 找不到时返回 alias 本身（透传，调用方自行处理）。
   *
   * @param alias 别名字符串，如 "Node_8F2A1B3C" 或 "Fluid_Alpha"
   */
  restore(alias: string): string {
    if (this.nodeReverseMap.has(alias)) {
      return this.nodeReverseMap.get(alias)!;
    }
    if (this.fluidReverseMap.has(alias)) {
      return this.fluidReverseMap.get(alias)!;
    }
    return alias; // 透传
  }

  /**
   * 在 LLM 返回文本中批量还原所有已知别名（正则全局替换）。
   * 用于 DecryptionEngine 对 reasoning_chain 文本的粗粒度反混淆。
   *
   * @param text 含别名的文本（LLM 输出）
   */
  restoreText(text: string): string {
    let result = text;
    // 先还原节点别名（精确匹配 Node_[8位十六进制]）
    this.nodeReverseMap.forEach((label, alias) => {
      result = result.split(alias).join(label);
    });
    // 再还原介质别名
    this.fluidReverseMap.forEach((medium, alias) => {
      result = result.split(alias).join(medium);
    });
    return result;
  }

  // ── 工具方法 ──────────────────────────────────────────────────────────────

  /**
   * 清空所有内存映射（任务结束后调用，减少 GC 压力）。
   */
  /**
   * 导出别名反查表（**解密钥匙**，只落本机）。
   *
   * 离线外发（.cdp → 网关 → 回包）需要它：出境的只有别名，回包里也只有别名，
   * 还原必须在本机完成。因此导出 .cdp 时把这张表存进 `cdp_export_contexts`，
   * 导入回包时再 `loadAliasMap()` 装回来。
   * ⚠ 它绝不能随包出境——那等于把钥匙和锁一起寄出去。
   */
  exportAliasMap(): { nodes: Array<[string, string]>; fluids: Array<[string, string]>; fields: Array<[string, string]> } {
    return {
      nodes: Array.from(this.nodeReverseMap.entries()),
      fluids: Array.from(this.fluidReverseMap.entries()),
      fields: Array.from(this.fieldReverseMap.entries()),
    };
  }

  /**
   * 装回别名反查表。只填反查方向——正向表用于"再脱敏一次"，而还原路径不需要它，
   * 留空可以让"拿装回来的上下文去重新脱敏"这种误用当场暴露，而不是静默产出新别名。
   */
  loadAliasMap(map: { nodes?: Array<[string, string]>; fluids?: Array<[string, string]>; fields?: Array<[string, string]> }): void {
    for (const [alias, label] of map.nodes || []) this.nodeReverseMap.set(alias, label);
    for (const [alias, medium] of map.fluids || []) this.fluidReverseMap.set(alias, medium);
    for (const [alias, code] of map.fields || []) this.fieldReverseMap.set(alias, code);
  }

  clear(): void {
    this.nodeForwardMap.clear();
    this.nodeReverseMap.clear();
    this.fluidForwardMap.clear();
    this.fluidReverseMap.clear();
    this.limitsCache.clear();
  }

  /** 当前已注册节点数（用于日志） */
  get nodeCount(): number { return this.nodeForwardMap.size; }

  /** 当前已注册介质数 */
  get fluidCount(): number { return this.fluidForwardMap.size; }

  /** 绑定的 TaskID */
  get boundTaskId(): number { return this.taskId; }
}

// ─── 工厂函数 ─────────────────────────────────────────────────────────────

/**
 * 为指定任务创建新的 ObfuscationContext。
 * 调用方负责在任务结束时调用 ctx.clear()。
 */
export function createObfuscationContext(taskId: number): ObfuscationContext {
  return new ObfuscationContext(taskId);
}
