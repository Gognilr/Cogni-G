/**
 * decryption-engine.ts
 * Phase 9-T3（V3.0）：LLM 输出 Zod 强制校验 + 图拓扑别名解密引擎
 *
 * 职责：
 *   1. 将大模型原始输出文本解析为 JSON
 *   2. 用 Zod Schema 校验结构（不通过则抛出 DecryptionError，由调用方决策是否重试）
 *   3. 将输出中的节点别名（Node_XXXXXXXX）/ 介质别名（Fluid_XXXX）还原为真实标签
 *   4. 将混淆字段代码（F_XXXXXXXX）还原为原始 field_code（通过 fieldCodeReverseMap）
 *
 * 重试策略（由调用方 external-model-call-service.ts 实现）：
 *   - 最多重试 2 次（共 3 次调用），第 3 次失败后退化为宽松解析
 *   - 宽松解析：只要求 target_node/action_type 字段合法，其余字段默认填充
 *
 * 依赖：
 *   - zod@3（需先 npm install zod）
 *   - ObfuscationContext（obfuscation-engine.ts）
 *
 * ⚠️ 安装提示：如果 zod 未安装，请运行 `npm install zod`（已加入 package.json）
 */

import { z, ZodError } from 'zod';
import type { ObfuscationContext } from './obfuscation-engine';

// ─── Zod Schema 定义 ──────────────────────────────────────────────────────────

/** 大模型必须返回的结构化动作 */
export const ActionSchema = z.object({
  /** 目标节点别名（Node_XXXXXXXX 格式） */
  target_node: z.string().min(1).describe('Node_XXXXXXXX 格式的节点代号'),
  /** 调控方向 */
  action_type: z.enum(['INCREASE', 'DECREASE', 'HOLD']).describe('调控方向：增大/减小/保持'),
  /** 目标指标代号（F_XXXXXXXX 混淆格式，或原始 field_code） */
  target_metric: z.string().min(1).describe('目标指标代号'),
  /** 推理链（至少包含传播路径、物理机制、定量依据三要素） */
  reasoning_chain: z.string().min(10).describe('完整推理链文本'),
});

export type ActionPayload = z.infer<typeof ActionSchema>;

// ─── 宽松模式 Schema（第 3 次重试失败后的兜底） ────────────────────────────────

const ActionSchemaLoose = z.object({
  target_node:     z.string().default('UNKNOWN'),
  action_type:     z.enum(['INCREASE', 'DECREASE', 'HOLD']).default('HOLD'),
  target_metric:   z.string().default('UNKNOWN'),
  reasoning_chain: z.string().default('（模型输出格式异常，推理链不可用）'),
});

// ─── 解密结果类型 ─────────────────────────────────────────────────────────────

export interface DecryptedAction {
  /** 还原后的目标节点标签（如 "R-101（一号反应器）"），还原失败时保留别名 */
  target_node_restored: string;
  /** 调控方向（原始，不需要解密） */
  action_type: 'INCREASE' | 'DECREASE' | 'HOLD';
  /** 还原后的字段代码（如 "TEMP_REACT_01"），还原失败时保留混淆代码 */
  target_metric_restored: string;
  /** 推理链（已对别名执行全文替换还原） */
  reasoning_chain_restored: string;
  /** 原始解析 payload（调试用） */
  raw_payload: ActionPayload;
  /** 是否经过宽松解析（true=第3次失败后的兜底模式） */
  is_loose_parse: boolean;
}

// ─── 错误类型 ─────────────────────────────────────────────────────────────────

export class DecryptionError extends Error {
  public readonly zodError: ZodError | null;
  public readonly rawText: string;

  constructor(message: string, rawText: string, zodError?: ZodError) {
    super(message);
    this.name = 'DecryptionError';
    this.rawText = rawText;
    this.zodError = zodError ?? null;
  }
}

// ─── 主类 ─────────────────────────────────────────────────────────────────────

export class DecryptionEngine {
  /**
   * 字段代号反查表：混淆代码 → 原始 field_code。
   * 由调用方在调用前填充（从 obfuscationCtx 中无法直接获取，因为
   * field_code 混淆在 llm-gateway.ts 的 _obfuscateFieldCode 中完成，
   * 是确定性哈希，可在此重建）。
   *
   * 如为空则保留混淆代码原样返回。
   */
  private readonly fieldReverseMap: Map<string, string>;

  constructor(fieldReverseMap?: Map<string, string>) {
    this.fieldReverseMap = fieldReverseMap ?? new Map();
  }

  // ── 解析与校验 ─────────────────────────────────────────────────────────────

  /**
   * 解析大模型原始输出文本，提取 JSON 并用 Zod 严格校验。
   *
   * @param rawText 大模型原始返回文本（可能含前缀/后缀干扰文字）
   * @returns 校验通过的 ActionPayload
   * @throws DecryptionError 校验失败时抛出，调用方可捕获后重试
   */
  parse(rawText: string): ActionPayload {
    const jsonObj = this._extractJson(rawText);
    if (!jsonObj) {
      throw new DecryptionError(
        'LLM 输出中未找到合法 JSON 对象',
        rawText,
      );
    }

    const result = ActionSchema.safeParse(jsonObj);
    if (!result.success) {
      throw new DecryptionError(
        `Zod 校验失败：${result.error.issues.map(i => i.message).join('; ')}`,
        rawText,
        result.error,
      );
    }

    return result.data;
  }

  /**
   * 宽松解析（兜底模式）：不抛出异常，尽量提取有效信息。
   * 用于连续重试 3 次均失败后的降级处理。
   */
  parseLoose(rawText: string): ActionPayload {
    let jsonObj: unknown = null;
    try { jsonObj = this._extractJson(rawText); } catch { /* 忽略 */ }

    const result = ActionSchemaLoose.safeParse(jsonObj ?? {});
    // ActionSchemaLoose 有 default 值，safeParse 不应失败
    return result.success ? result.data : {
      target_node:     'UNKNOWN',
      action_type:     'HOLD' as const,
      target_metric:   'UNKNOWN',
      reasoning_chain: '（宽松解析失败，请检查模型输出格式）',
    };
  }

  // ── 解密还原 ───────────────────────────────────────────────────────────────

  /**
   * 将 ActionPayload 中的节点别名、介质别名还原为真实标签。
   *
   * @param payload       Zod 校验通过的 ActionPayload
   * @param ctx           ObfuscationContext（含 nodeReverseMap 和 fluidReverseMap）
   * @param isLooseParse  是否宽松模式（影响输出标记）
   */
  restore(
    payload: ActionPayload,
    ctx: ObfuscationContext,
    isLooseParse = false,
  ): DecryptedAction {
    // 还原 target_node
    const targetNodeRestored = ctx.restore(payload.target_node);

    // 还原 target_metric（先查字段反查表，再透传）
    const contextMetric = ctx.restoreField(payload.target_metric);
    const targetMetricRestored = contextMetric !== payload.target_metric
      ? contextMetric
      : (this.fieldReverseMap.get(payload.target_metric) ?? payload.target_metric);

    // 还原 reasoning_chain（全文替换所有已知别名）
    const reasoningChainRestored = ctx.restoreText(payload.reasoning_chain);

    return {
      target_node_restored:     targetNodeRestored,
      action_type:              payload.action_type,
      target_metric_restored:   targetMetricRestored,
      reasoning_chain_restored: reasoningChainRestored,
      raw_payload:              payload,
      is_loose_parse:           isLooseParse,
    };
  }

  /**
   * 完整流程：解析 → 校验 → 还原，最多重试 maxRetries 次。
   * 超过重试次数后自动切换宽松模式。
   *
   * 调用方负责在 retryFn 中重新调用 LLM，本方法不直接调用 LLM。
   *
   * @param rawTexts    按尝试顺序排列的大模型返回文本数组（已准备好的重试结果）
   * @param ctx         ObfuscationContext
   * @param maxRetries  最大重试次数（默认 2，即最多 3 次调用）
   */
  parseAndRestoreWithRetry(
    rawTexts: string[],
    ctx: ObfuscationContext,
    maxRetries = 2,
  ): DecryptedAction {
    for (let i = 0; i < rawTexts.length && i <= maxRetries; i++) {
      try {
        const payload = this.parse(rawTexts[i]);
        return this.restore(payload, ctx, false);
      } catch (e) {
        if (i === Math.min(maxRetries, rawTexts.length - 1)) {
          // 最后一次，切宽松模式
          const loosePayload = this.parseLoose(rawTexts[i]);
          return this.restore(loosePayload, ctx, true);
        }
        // 继续下一次
      }
    }
    // rawTexts 为空时的兜底
    const loosePayload = this.parseLoose('');
    return this.restore(loosePayload, ctx, true);
  }

  // ── 私有工具 ───────────────────────────────────────────────────────────────

  /**
   * 从文本中提取第一个合法 JSON 对象。
   * 支持：
   *  - 纯 JSON 响应
   *  - JSON 包裹在 ```json ... ``` markdown 代码块中
   *  - JSON 混在普通文字中（使用 `{` `}` 定位）
   */
  private _extractJson(text: string): unknown | null {
    if (!text || text.trim() === '') return null;

    // 尝试 1：直接解析
    try { return JSON.parse(text.trim()); } catch { /* 继续 */ }

    // 尝试 2：提取 ```json ... ``` 代码块
    const mdMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (mdMatch) {
      try { return JSON.parse(mdMatch[1].trim()); } catch { /* 继续 */ }
    }

    // 尝试 3：提取第一个 { ... } 块（贪婪匹配最外层大括号）
    const start = text.indexOf('{');
    const end   = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)); } catch { /* 继续 */ }
    }

    return null;
  }
}

// ─── 工厂函数 ─────────────────────────────────────────────────────────────────

/**
 * 创建 DecryptionEngine 实例。
 *
 * @param fieldCodes  原始 field_code 数组（来自 task_process_metric_values），
 *                    引擎内部重建混淆代码 → 原始代码反查表。
 */
export function createDecryptionEngine(fieldCodes: string[]): DecryptionEngine {
  // 重建反查表：与 llm-gateway.ts 中 _obfuscateFieldCode 算法相同（DJB2）
  const reverseMap = new Map<string, string>();
  for (const code of fieldCodes) {
    let hash = 5381;
    for (let i = 0; i < code.length; i++) {
      hash = ((hash << 5) + hash) + code.charCodeAt(i);
      hash = hash & 0xFFFFFFFF;
    }
    const unsigned = hash >>> 0;
    const obfuscated = 'F_' + unsigned.toString(16).toUpperCase().padStart(8, '0');
    reverseMap.set(obfuscated, code);
  }
  return new DecryptionEngine(reverseMap);
}
