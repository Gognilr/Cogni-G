/**
 * 新化验观测的时间证据，独立于历史库/幂等键使用的墙钟。
 * 只传未归一的原采样文本和可追溯到本条来源的明确时区声明。
 * 不接收已丢偏移的旧回执、宿主默认时区或表单预选项作为声明。
 * 此函数只证明时点可解析，不能证明来源、核验人或模型资格。
 */
type SourceZone = 'Asia/Shanghai' | 'Asia/Tokyo' | 'UTC';
type Failure = 'MISSING_TIME' | 'INVALID_TIME' | 'INVALID_OFFSET' | 'MISSING_ZONE'
  | 'UNSUPPORTED_ZONE' | 'ZONE_RULES_UNAVAILABLE' | 'NONEXISTENT_TIME'
  | 'AMBIGUOUS_TIME' | 'OFFSET_CONFLICT' | 'OUT_OF_RANGE';

export type LabEvidenceInstant =
  | { ok: false; reason: Failure }
  | { ok: true; observedAt: string; offsetMinutes: number; sourceTimezone: SourceZone | null;
      rawSampledAt: string; basis: 'OFFSET' | 'DECLARED_ZONE' | 'OFFSET_AND_ZONE' };

// 严格子集：年在前、至少精确到分钟；不截断超过毫秒的证据，不把日期补成零点。
const STAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/;
const MINUTE = 60_000;
const DAY = 86_400_000;

function explicitOffset(s: string): number | null {
  if (s === 'Z') return 0;
  const hours = Number(s.slice(1, 3));
  const minutes = Number(s.slice(-2));
  // -00:00 可能表示来源偏移未知，不当作明示 UTC。
  if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0) ||
      (s[0] === '-' && hours === 0 && minutes === 0)) return null;
  return (s[0] === '-' ? -1 : 1) * (hours * 60 + minutes);
}

function wallOffsets(wall: number, zone: SourceZone): number[] | null {
  if (zone === 'UTC') return [0];
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, timeZoneName: 'longOffset', hour: '2-digit', hourCycle: 'h23',
    });
    if (fmt.resolvedOptions().timeZone !== zone) return null;
    const read = (at: number): number | null => {
      const part = fmt.formatToParts(at).find(p => p.type === 'timeZoneName')?.value;
      // 历史秒级偏移、缺失 ICU 时区数据等不得四舍五入或改用本机偏移。
      return part && /^GMT[+-]\d{2}:\d{2}$/.test(part) ? explicitOffset(part.slice(3)) : null;
    };
    // 仅限沪、东京：相邻两天内至多一次换挡。采集切换两侧的实际偏移，
    // 再按每个候选 UTC 时点反查。零解为跳时，两解为重叠，不替调用者择一。
    const candidates = new Set<number>();
    for (const at of [wall - DAY, wall, wall + DAY]) {
      const offset = read(at);
      if (offset === null) return null;
      candidates.add(offset);
    }
    const matches: number[] = [];
    for (const offset of candidates) {
      const actual = read(wall - offset * MINUTE);
      if (actual === null) return null;
      if (actual === offset) matches.push(offset);
    }
    return matches;
  } catch {
    return null;
  }
}

export function resolveLabEvidenceInstant(rawSampledAt: unknown, sourceTimezone?: unknown): LabEvidenceInstant {
  if (rawSampledAt == null || rawSampledAt === '') return { ok: false, reason: 'MISSING_TIME' };
  if (typeof rawSampledAt !== 'string' || rawSampledAt.length > 29) return { ok: false, reason: 'INVALID_TIME' };
  const m = STAMP.exec(rawSampledAt);
  if (!m || m[1].startsWith('0000-')) return { ok: false, reason: 'INVALID_TIME' };
  // 墙钟字段临时置于 UTC 坐标做日历校验；这个值本身不是采样时点。
  const text = m[1] + 'T' + m[2] + ':' + (m[3] ?? '00') + '.' + (m[4] ?? '').padEnd(3, '0') + 'Z';
  const wall = Date.parse(text);
  if (!Number.isFinite(wall) || new Date(wall).toISOString() !== text) return { ok: false, reason: 'INVALID_TIME' };

  const suffix = m[5];
  let offset = suffix ? explicitOffset(suffix) : null;
  if (suffix && offset === null) return { ok: false, reason: 'INVALID_OFFSET' };
  let zone: SourceZone | null = null;
  if (sourceTimezone !== undefined) {
    if (sourceTimezone !== 'UTC' && sourceTimezone !== 'Asia/Shanghai' && sourceTimezone !== 'Asia/Tokyo') {
      return { ok: false, reason: 'UNSUPPORTED_ZONE' };
    }
    zone = sourceTimezone;
    const offsets = wallOffsets(wall, zone);
    if (!offsets) return { ok: false, reason: 'ZONE_RULES_UNAVAILABLE' };
    if (!offsets.length) return { ok: false, reason: 'NONEXISTENT_TIME' };
    if (offsets.length !== 1) return { ok: false, reason: 'AMBIGUOUS_TIME' };
    if (suffix && offset !== offsets[0]) return { ok: false, reason: 'OFFSET_CONFLICT' };
    offset = offsets[0];
  }
  if (offset === null) return { ok: false, reason: 'MISSING_ZONE' };
  const utc = new Date(wall - offset * MINUTE);
  if (utc.getUTCFullYear() < 1 || utc.getUTCFullYear() > 9999) return { ok: false, reason: 'OUT_OF_RANGE' };
  return { ok: true, observedAt: utc.toISOString(), offsetMinutes: offset, rawSampledAt, sourceTimezone: zone,
    basis: !suffix ? 'DECLARED_ZONE' : zone ? 'OFFSET_AND_ZONE' : 'OFFSET' };
}
