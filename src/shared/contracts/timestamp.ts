import { z } from 'zod';

// Zod 4 的 ISO 时间默认要求秒和带冒号的偏移。旧单据允许分钟精度和 +0800。
// 仅在校验副本上补齐格式；不重写原值，避免改变并发校验和幂等键。
function timestamp(offset: boolean) {
  const iso = z.iso.datetime({ offset });
  return z.string().refine(value => {
    const normalized = value
      .replace(/(T\d{2}:\d{2})(?=Z|[+-])/, '$1:00')
      .replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
    return iso.safeParse(normalized).success;
  }, '时间格式不合法');
}

export const TimestampWithOffset = timestamp(true);
export const UtcTimestamp = timestamp(false);
