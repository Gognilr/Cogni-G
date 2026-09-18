/**
 * 应答形态 → 人话归因。
 *
 * 为什么单独一个文件：正文为空有好几种成因，而它们在"聚合后的字符串"上**完全同形**
 * （都是空串）。把成因判断和话术留在调用链内联，就只能守实现、守不住能力；
 * 抽出来之后，门可以直接问："给这种形态，产品会说什么？"
 *
 * 2026-09-18 首客实测的那次：`max_tokens=4096` 的 deepseek-v4-pro 推理了 122.9 秒，
 * completion 预算全被思维链吃掉，`finish_reason='length'`、正文 0 字，
 * 产品却报"内容未能解析出任何可用的结构化建议……请检查 Prompt 模板格式要求或更换模型"，
 * 把人引向了完全无关的方向，还自动用**更小**的预算重试了两次。
 */
import type { CompletionShape } from './http-transport';

/** 推理型模型的思维链动辄数千 token，建议值不低于这个数。 */
export const MIN_REASONING_OUTPUT_BUDGET = 16384;

/**
 * 正文为空时给出具体归因；正文非空（或形态判不出来）时返回 null，
 * 由调用方落回原本的通用话术。
 */
export function diagnoseEmptyCompletion(shape: CompletionShape, apiMaxTokens: number): string | null {
  if (!shape || shape.contentChars > 0) return null;

  const usage = shape.usage || {};
  const used = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : null;
  const details = (usage.completion_tokens_details && typeof usage.completion_tokens_details === 'object')
    ? usage.completion_tokens_details as Record<string, unknown>
    : null;
  const reasoningTokens = details && typeof details.reasoning_tokens === 'number'
    ? details.reasoning_tokens
    : null;

  if (shape.finishReason === 'length') {
    const suggest = Math.max(MIN_REASONING_OUTPUT_BUDGET, apiMaxTokens * 2);
    return '本次输出预算被耗尽，模型一个字的正文都没来得及产出'
      + `（最大输出 Token = ${apiMaxTokens}`
      + (used == null ? '' : `，实际用掉 ${used}`)
      + (reasoningTokens == null ? '' : `，其中思维链 ${reasoningTokens}`)
      + '）。这不是 Prompt 格式问题，也不是模型不肯答——'
      + '推理型模型（如 DeepSeek-V4-Pro、deepseek-reasoner）会先把预算花在思维链上。'
      + `请到「系统设置 → 模型配置」把该模型的「最大输出 Token」调到 ${suggest} 以上，`
      + '或改用非推理型模型后重试。';
  }

  if (shape.reasoningChars > 0) {
    return `模型只产出了思维链（${shape.reasoningChars} 字），正文为空`
      + `（finish_reason=${shape.finishReason || '未知'}）。`
      + '请重试；若反复出现，说明该模型在本任务的提示词下不肯给出正文，建议更换模型。';
  }

  return null;
}

/** 预算耗尽时**不该**再发纠正重试：重试的预算只会更小或相同，必然再次耗尽，白烧时间和钱。 */
export function isBudgetExhausted(shape: CompletionShape): boolean {
  return !!shape && shape.finishReason === 'length' && shape.contentChars === 0;
}
