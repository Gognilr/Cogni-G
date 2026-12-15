import { z } from 'zod';

export interface JsonLimitOptions {
  maxBytes: number;
  maxDepth: number;
  maxKeys: number;
  maxArrayItems: number;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function inspectJson(
  value: unknown,
  options: JsonLimitOptions,
  depth: number,
  state: { keys: number },
): string | null {
  if (depth > options.maxDepth) return `JSON 嵌套深度不得超过 ${options.maxDepth}`;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : 'JSON 数值必须为有限数';
  if (Array.isArray(value)) {
    if (value.length > options.maxArrayItems) return `JSON 单个数组最多 ${options.maxArrayItems} 项`;
    for (const item of value) {
      const issue = inspectJson(item, options, depth + 1, state);
      if (issue) return issue;
    }
    return null;
  }
  if (typeof value !== 'object') return 'JSON 仅允许对象、数组及基础值';
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) return `JSON 禁止危险键 ${key}`;
    state.keys++;
    if (state.keys > options.maxKeys) return `JSON 键总数不得超过 ${options.maxKeys}`;
    const issue = inspectJson(child, options, depth + 1, state);
    if (issue) return issue;
  }
  return null;
}

/** IPC 用受限 JSON 对象：在业务序列化、diff 或持久化之前拒绝资源炸弹与危险键。 */
export function boundedJsonRecord(options: JsonLimitOptions): z.ZodType<Record<string, unknown>> {
  return z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
    const issue = inspectJson(value, options, 1, { keys: 0 });
    if (issue) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
      return;
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(value);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'JSON 无法序列化' });
      return;
    }
    if (Buffer.byteLength(serialized, 'utf8') > options.maxBytes) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `JSON 序列化后不得超过 ${options.maxBytes} 字节` });
    }
  });
}
