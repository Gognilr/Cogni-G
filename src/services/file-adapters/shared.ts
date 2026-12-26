/**
 * V6.0 G1 · 三适配器共享实现（纯函数，无数据库、无网络）
 *
 * 五签名中除 parseLocalFile 外的四项行为对三种文件完全一致（它们都已被
 * parseLocalFile 归一成 AOA），故实现放这里，由各适配器显式调用——
 * 适配器仍各自声明五个方法，接口面不靠继承隐藏。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  FileAdapterError,
  type CellValue,
  type ComparisonOperator,
  type ImportedQuality,
  type IndustrialValueCategory,
  type IndustrialValueState,
  type IndustrialValueStatus,
  type MapFieldsOptions,
  type MappedResult,
  type MappedSample,
  type ParsedFile,
  type RangeBoundDirection,
  type SchemaSpec,
  type SchemaValidation,
  type SpecialValueObservation,
  type TableLayout,
  type TagMappingEntry,
  type TimeRange,
  type UnmappedSampleRow,
} from './types';

export type {
  ComparisonOperator,
  IndustrialValueCategory,
  IndustrialValueState,
  IndustrialValueStatus,
  RangeBoundDirection,
  SpecialValueObservation,
};

/**
 * V6.9 F3：导入资源预算的唯一来源。
 *
 * 此前「25 MB」散落在 5 个文件 9 处，而且正式导入的流式读取器也按字节一刀切——
 * 一年分钟级、几十个位号的 CSV 就会超过，预览和导入都拒。现在分两类：
 *   · 流式通道（时序 CSV 正式导入）与预览：不按文件字节数拒收，只读需要的部分；
 *     约束改为数据行数、列数、单元格长度与耗时；
 *   · 整份读入内存才能解析的通道（Excel、JSON、化验、MES）：保留按字节的上限，
 *     这是内存与解压炸弹的安全边界，不是「文件太大不让导」。
 */
export const IMPORT_BUDGET: Readonly<Record<'maxWholeFileBytes' | 'previewHeadBytes' | 'recipeHeadRows' | 'maxRows' | 'maxColumns' | 'maxCellChars' | 'maxStreamMillis', number>> = Object.freeze({
  /** 整份读入内存解析的文件上限（Excel / JSON / 化验 / MES）。 */
  maxWholeFileBytes: 25 * 1024 * 1024,
  /** 预览与读法判定只读文件开头这么多字节（在最后一个换行处截断）。 */
  previewHeadBytes: 2 * 1024 * 1024,
  /** 读法判定使用的开头行数；预览与正式导入必须用同一个窗口，读法才一致。 */
  recipeHeadRows: 200,
  /** 50 万数据行 + 1 个表头；与 Historian 既有公开上限一致。 */
  maxRows: 500_001,
  maxColumns: 2_048,
  maxCellChars: 65_536,
  /** 单个文件正式导入的耗时上限（毫秒）。 */
  maxStreamMillis: 15 * 60 * 1000,
});

export const DEFAULT_IMPORT_MAX_BYTES = IMPORT_BUDGET.maxWholeFileBytes;
/** 50 万数据行 + 1 个表头；与 Historian 既有公开上限一致。 */
export const DEFAULT_IMPORT_MAX_ROWS = IMPORT_BUDGET.maxRows;
export const DEFAULT_IMPORT_MAX_COLUMNS = IMPORT_BUDGET.maxColumns;
export const DEFAULT_IMPORT_MAX_CELL_CHARS = IMPORT_BUDGET.maxCellChars;

/** 年份在后的数字日期（`06/01/2026`）的日月顺序：DMY = 日/月/年，MDY = 月/日/年。 */
export type DateOrder = 'DMY' | 'MDY';

export interface TimestampOptions {
  /** 年份在后的数字日期按此顺序读；缺省时只有能从数值本身判定（某一段 > 12）才读，否则视为有歧义。 */
  dateOrder?: DateOrder | null;
  /** 允许把数字当作 Excel 序列日期（只在读法判定该时间列整列都是序列值时打开）。 */
  excelSerial?: boolean;
}

export type TimestampClass = 'ok' | 'ambiguous' | 'unrecognized';

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
/** 时刻部分：H:mm[:ss[.fff]] [AM|PM]；也接受中文「时分秒」。小数秒截断到秒（规范口径只到秒）。 */
const TIME_PART = '(\\d{1,2})(?::|时)(\\d{1,2})(?:(?::|分)(\\d{1,2})(?:秒)?(?:[.,]\\d{1,6})?)?(?:分)?(?:\\s*([AaPp][Mm]))?';
const RE_YMD = new RegExp(`^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})(?:[ T]+${TIME_PART})?$`);
const RE_CN = new RegExp(`^(\\d{4})年(\\d{1,2})月(\\d{1,2})日?(?:\\s*${TIME_PART})?$`);
const RE_COMPACT = /^(\d{4})(\d{2})(\d{2})(?:[ T]?(\d{2})(\d{2})(\d{2})?)?$/;
const RE_DMONY = new RegExp(`^(\\d{1,2})[- ]([A-Za-z]{3,9})\\.?[- ](\\d{4}|\\d{2})(?:[ T:]+${TIME_PART})?$`);
const RE_MONDY = new RegExp(`^([A-Za-z]{3,9})\\.? (\\d{1,2}),? (\\d{4})(?:[ T]+${TIME_PART})?$`);
const RE_YEAR_LAST = new RegExp(`^(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4})(?:[ T]+${TIME_PART})?$`);
const RE_TIME_ONLY = new RegExp(`^${TIME_PART}$`);
const RE_ISO_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** 时、分、秒与 AM/PM 归一；24:00:00 记为次日 00:00:00。 */
function buildTimestamp(y: number, m: number, d: number, hs?: string, mins?: string, ss?: string, ampm?: string): string | null {
  let h = hs === undefined ? 0 : parseInt(hs, 10);
  const min = mins === undefined ? 0 : parseInt(mins, 10);
  const sec = ss === undefined ? 0 : parseInt(ss, 10);
  if (ampm) {
    if (h < 1 || h > 12) return null;
    const pm = ampm.toLowerCase() === 'pm';
    h = h % 12 + (pm ? 12 : 0);
  }
  if (h === 24 && min === 0 && sec === 0) {
    if (!isRealCalendarTime(y, m, d, 0, 0, 0)) return null;
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    return formatParts(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, 0);
  }
  if (!isRealCalendarTime(y, m, d, h, min, sec)) return null;
  return formatParts(y, m, d, h, min, sec);
}

/** Excel 序列日期（1900 系统，以 1899-12-30 为 0）→ 墙上时钟；只接受 1954–2119 年的范围，避免把普通数值误当日期。 */
function fromExcelSerial(value: number): string | null {
  if (!Number.isFinite(value) || value < 20_000 || value > 80_000) return null;
  const totalSeconds = Math.round(value * 86_400);
  const base = Date.UTC(1899, 11, 30);
  const t = new Date(base + totalSeconds * 1000);
  return formatParts(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds());
}

/**
 * 判定一个时间值属于哪一类：能读（ok）/ 年份在后且日月两段都 ≤ 12、又没有给定顺序（ambiguous）/ 认不出（unrecognized）。
 * 读法判定据此决定是否要请人选一次日月顺序；**有歧义时绝不猜**。
 */
export function classifyTimestamp(raw: unknown, options?: TimestampOptions): TimestampClass {
  if (normalizeTimestamp(raw, options) !== null) return 'ok';
  const s = String(raw ?? '').trim();
  const m = s.match(RE_YEAR_LAST);
  if (m && !options?.dateOrder) {
    const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12) {
      // 两种顺序至少有一种是合法日期才算歧义；都不合法就是认不出
      const asDmy = normalizeTimestamp(raw, { ...options, dateOrder: 'DMY' });
      const asMdy = normalizeTimestamp(raw, { ...options, dateOrder: 'MDY' });
      if (asDmy || asMdy) return 'ambiguous';
    }
  }
  return 'unrecognized';
}

/** 「HH:mm[:ss]」这类只有时刻的值（日期与时间分两列时的第二列）。 */
export function isTimeOnlyValue(raw: unknown): boolean {
  return RE_TIME_ONLY.test(String(raw ?? '').trim());
}

/** 只有日期、没有时刻的值（判断「日期与时间分两列」用）。 */
export function isDateOnlyValue(raw: unknown, options?: TimestampOptions): boolean {
  const s = String(raw ?? '').trim();
  if (!s || /[:时]/.test(s)) return false;
  return classifyTimestamp(s, options) !== 'unrecognized';
}

/**
 * 时间戳唯一 canonical wall-clock 口径：所有出口均为 `YYYY-MM-DDTHH:mm:ss`，不带 `Z` 或 offset。
 * Excel `cellDates: true` 的 Date 代表源文件显示的墙上时钟，因此使用本地 getters；
 * 带 Z/offset 的 ISO 先解析为瞬时值，再使用本地 getters；无时区字符串按原墙上时钟保存。
 * 不要在调用方引入第二种时间形状，否则同一 Excel 时刻会在 Date/文本两条路径间错位。
 *
 * V6.9 F2：补齐现场常见写法——带毫秒（截断到秒）、`2026.06.01`、中文年月日、紧凑 `20260601 000000`、
 * 英文月份（`01-Jun-2026`、`Jun 1, 2026`）、AM/PM、`24:00:00`（次日零点）、CSV 里的 Excel 序列日期（需显式允许）、
 * 年份在后的数字日期（某段 > 12 时可自判，否则必须给定 dateOrder，**不猜**）。
 */
export function normalizeTimestamp(raw: unknown, options?: TimestampOptions): string | null {
  if (raw == null) return null;
  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return null;
    return formatLocalIso(raw);
  }
  if (typeof raw === 'number') return options?.excelSerial ? fromExcelSerial(raw) : null;
  const s = String(raw).trim();
  if (!s) return null;
  let m = s.match(RE_YMD) || s.match(RE_CN);
  if (m) return buildTimestamp(+m[1], +m[2], +m[3], m[4], m[5], m[6], m[7]);
  m = s.match(RE_COMPACT);
  if (m) return buildTimestamp(+m[1], +m[2], +m[3], m[4], m[5], m[6]);
  m = s.match(RE_DMONY);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    if (!month) return null;
    const year = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
    return buildTimestamp(year, month, +m[1], m[4], m[5], m[6], m[7]);
  }
  m = s.match(RE_MONDY);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    if (!month) return null;
    return buildTimestamp(+m[3], month, +m[2], m[4], m[5], m[6], m[7]);
  }
  m = s.match(RE_YEAR_LAST);
  if (m) {
    const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    let order: DateOrder | null = options?.dateOrder ?? null;
    if (a > 12 && b <= 12) order = 'DMY';
    else if (b > 12 && a <= 12) order = 'MDY';
    else if (a > 12 && b > 12) return null;
    if (!order) return null; // 两段都 ≤ 12 且没有给定顺序：有歧义，不猜
    const [day, month] = order === 'DMY' ? [a, b] : [b, a];
    return buildTimestamp(+m[3], month, day, m[4], m[5], m[6], m[7]);
  }
  if (options?.excelSerial && /^\d{5}(?:\.\d+)?$/.test(s)) return fromExcelSerial(parseFloat(s));
  if (!RE_ISO_OFFSET.test(s)) return null;
  const parsed = new Date(s);
  return Number.isFinite(parsed.getTime()) ? formatLocalIso(parsed) : null;
}

function isRealCalendarTime(y: number, m: number, d: number, h: number, min: number, sec: number): boolean {
  if (y < 1 || m < 1 || m > 12 || d < 1 || h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return false;
  const probe = new Date(Date.UTC(y, m - 1, d, h, min, sec));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d
    && probe.getUTCHours() === h && probe.getUTCMinutes() === min && probe.getUTCSeconds() === sec;
}

function formatParts(y: number, m: number, d: number, h: number, min: number, sec: number): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${String(y).padStart(4, '0')}-${p(m)}-${p(d)}T${p(h)}:${p(min)}:${p(sec)}`;
}

export function formatLocalIso(d: Date): string {
  return formatParts(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
}

export type CsvDelimiter = ',' | ';' | '\t';

const CSV_DELIMITERS: readonly CsvDelimiter[] = [',', ';', '\t'];

export interface NumericParseDetail {
  /** 仅在明确无歧义且不含单位后缀（如 %）时返回有限数值；否则为 null。 */
  value: number | null;
  /** 显式训练门卫：仅精确有限读数为 true，半定量/未检出/坏点/超量程/带不确定度/百分比均为 false。 */
  trainable_numeric: boolean;
  /** 若原文携带量纲后缀（如 %、ppm、mg/L），保留其语义而不静默剥离。 */
  unitHint: string | null;
  /** 若存在数值但因含 % 等量纲未直接返回 value，给出剥离后缀后的参考数值供语义建模/展示。 */
  percentNumericValue?: number | null;
  format: 'plain' | 'thousands' | 'percent' | 'decimal_comma_ambiguous' | 'invalid_comma_grouping' | 'non_numeric';
  raw: string;
  /** B2-3：统一工业特殊值与半定量原值完整语义状态。 */
  industrial: IndustrialValueState;
}

const RE_PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const RE_THOUSANDS_NUMBER = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;
const RE_DECIMAL_COMMA = /^[+-]?\d+,\d{1,2}$|^[+-]?0,\d+$/;

const UNIT_SUFFIX_PATTERN = '(%|％|[a-zA-Zμµ°℃‰][a-zA-Z0-9μµ/%°℃·.\\-]{0,15})';
const NUMBER_TOKEN_PATTERN = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+|\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?)(?:[eE][+-]?\\d+)?';
const UNSIGNED_NUMBER_TOKEN_PATTERN = '\\+?(?:\\d+(?:\\.\\d*)?|\\.\\d+|\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?)(?:[eE][+-]?\\d+)?';

/** 普通空值词（不含传感器/采集坏点 --- / -- / N/A）。 */
const RE_EMPTY_TEXT = /^(?:-|\/|null|none|无|空|未测|不测)$/i;
/** 未检出（未知检出限，绝不等于 0，绝不补造检出限）。 */
const RE_NOT_DETECTED = /^(?:nd|n\.d\.|n\.d|not\s*detected|non[-\s]?detect(?:ed)?|未检出|未检|无检出|trace|痕量)$/i;
/** 无数值检出限符号（如 BDL / Below DL / 低于检出限，绝不补造检出限数值）。 */
const RE_BELOW_LOD_TEXT = /^(?:bdl|blq|below\s*(?:dl|lod|loq|mdl|detection\s*limit|quantification\s*limit)|低于检出限|检出限以下|小于检出限|低于定量限|定量限以下)$/i;
/** 带比较符号的无数值检出限（如 <LOD / ≤LOQ / <检出限）。 */
const RE_BELOW_LOD_SYMBOL = /^(<=?|＜=?|≤)\s*(?:lod|loq|dl|mdl|检出限|定量限)$/i;
/** 带明确数值的低于检出限（如 <0.01 / ≤5 / <= 0.01 mg/L / <0.01%）。 */
const RE_BELOW_LOD_NUMERIC = new RegExp(`^(<=?|＜=?|≤)\\s*(${NUMBER_TOKEN_PATTERN})(?:\\s*${UNIT_SUFFIX_PATTERN})?$`);
/** 带明确数值的超上限（如 >100 / ≥99.9 / >=99.9% / >100 ppm）。 */
const RE_OVER_RANGE_NUMERIC = new RegExp(`^(>=?|＞=?|≥)\\s*(${NUMBER_TOKEN_PATTERN})(?:\\s*${UNIT_SUFFIX_PATTERN})?$`);
/** 符号型上超量程（如 OverRange / OL / >MAX / 超量程）。 */
const RE_OVER_RANGE_SYMBOL = /^(?:(>=?|＞=?|≥)\s*(?:max|url|ul|range|limit|上限|量程)|over[\s_-]?range|over[\s_-]?flow|over[\s_-]?limit|ovr|o\.?l\.?|high[\s_-]?limit|hihi|超量程|超上限|超出量程|溢出|满量程)$/i;
/** 符号型下超量程（如 UnderRange / 欠量程 / <MIN）。 */
const RE_UNDER_RANGE_SYMBOL = /^(?:(<=?|＜=?|≤)\s*(?:min|lrl|ll|下限)|under[\s_-]?range|under[\s_-]?flow|under[\s_-]?limit|uvr|low[\s_-]?limit|lolo|欠量程|低于量程|超下限|低于下限)$/i;
/** 带不确定度读数（如 12.4±0.2 / 12.4 +/- 0.2 / 12.4 +- 0.2 / 12.4±0.2%）。 */
const RE_UNCERTAIN_READING = new RegExp(`^(${NUMBER_TOKEN_PATTERN})\\s*(?:±|\\+\\/-|\\+-)\\s*(${UNSIGNED_NUMBER_TOKEN_PATTERN})(?:\\s*${UNIT_SUFFIX_PATTERN})?$`);
/** 传感器/采集坏点（如 Bad / I/O Timeout / Comm Fail / #### / --- / -- / N/A / Excel 错误码）。 */
const RE_SENSOR_FAULT = /^(?:bad(?:\s+(?:input|quality|value|data))?|pt\s*created|i\/?o\s*(?:timeout|error|fail(?:ed)?)|timeout|comms?\s*(?:fail(?:ed)?|error|lost)|scan\s*off|configure|shutdown|equip(?:ment)?\s*fail(?:ed)?|sensor\s*(?:fail(?:ed)?|fault)|open\s*loop|short\s*circuit|calc\s*failed|no\s*good\s*data|invalid\s*(?:data|value)?|fault|err(?:or)?|#{3,}|#(?:value|ref|div\/0|num|n\/a)!?|#name\?|-{2,}|—+|n\/a|na|nan|[+-]?inf(?:inity)?|故障|坏点|传感器故障|采集失败|采集异常|通信中断|通讯中断|通信故障|通讯故障|信号丢失|断线|仪表故障|无效值|离线)$/i;

const INDUSTRIAL_CATEGORY_LABELS: Record<IndustrialValueCategory, string> = {
  exact: '精确读数',
  below_lod: '未检出/检出限',
  sensor_fault: '传感器/采集坏点',
  out_of_range: '超量程',
  uncertain_reading: '带不确定度读数',
  percent: '百分比量纲值',
  empty: '空值',
  ambiguous: '歧义数字格式',
  non_numeric: '非数值文本',
};

function normalizeUnitHint(rawUnit: string | undefined | null): string | null {
  if (!rawUnit) return null;
  const trimmed = rawUnit.trim();
  if (!trimmed) return null;
  return trimmed === '％' ? '%' : trimmed;
}

function normalizeComparisonOperator(rawOp: string | undefined | null): ComparisonOperator | null {
  if (!rawOp) return null;
  if (rawOp === '≤' || rawOp === '<=' || rawOp === '＜=') return '<=';
  if (rawOp === '<' || rawOp === '＜') return '<';
  if (rawOp === '≥' || rawOp === '>=' || rawOp === '＞=') return '>=';
  if (rawOp === '>' || rawOp === '＞') return '>';
  return null;
}

function parsePlainOrThousandsToken(token: string): { value: number; format: 'plain' | 'thousands' } | null {
  const s = token.trim();
  if (RE_PLAIN_NUMBER.test(s)) {
    const n = parseFloat(s);
    return Number.isFinite(n) ? { value: n, format: 'plain' } : null;
  }
  if (RE_THOUSANDS_NUMBER.test(s)) {
    const n = parseFloat(s.replace(/,/g, ''));
    return Number.isFinite(n) ? { value: n, format: 'thousands' } : null;
  }
  return null;
}

function roundBound(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  return Number(n.toPrecision(12));
}

function buildIndustrialState(
  raw: string,
  status: IndustrialValueStatus,
  category: IndustrialValueCategory,
  overrides: Partial<Omit<IndustrialValueState, 'raw' | 'status' | 'category'>> = {},
): IndustrialValueState {
  const isExact = status === 'exact' && typeof overrides.value === 'number' && Number.isFinite(overrides.value);
  return {
    raw,
    status,
    category,
    value: isExact ? (overrides.value as number) : null,
    trainable_numeric: isExact,
    operator: overrides.operator ?? null,
    detectionLimit: overrides.detectionLimit ?? null,
    lowerBound: overrides.lowerBound ?? null,
    upperBound: overrides.upperBound ?? null,
    boundDirection: overrides.boundDirection ?? null,
    nominalValue: overrides.nominalValue ?? null,
    uncertainty: overrides.uncertainty ?? null,
    unitHint: overrides.unitHint ?? null,
    label: overrides.label ?? INDUSTRIAL_CATEGORY_LABELS[category],
  };
}

/**
 * 统一工业特殊值与半定量原值状态建模（OPT-08 / B2-3）：
 * 区分并准确建模：
 *   1. 精确有限读数（plain / thousands，唯一 trainable_numeric: true）；
 *   2. 未检出 / 检出限（<0.01、≤5、<LOD、ND、未检出、BDL、Below DL 等；ND 绝不等于 0，未知检出限绝不补造）；
 *   3. 传感器 / 采集坏点（Bad、I/O Timeout、Comm Fail、####、---、--、N/A 等；不静默当 0 或普通空值）；
 *   4. 超量程（OverRange、UnderRange、>100、≥99.9、OL 等；保留方向与显式阈值）；
 *   5. 带不确定度读数（12.4±0.2、12.4 +/- 0.2 等；保留主读数、不确定度与上下界）；
 *   6. 百分比及其量纲语义（99.8% 等；显式记录 '%' 绝不静默剥离）；
 *   7. 空值与疑似欧式逗号小数（12,5 绝不静默改写为 125）。
 */
export function parseIndustrialValue(raw: unknown): IndustrialValueState {
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) {
      return buildIndustrialState(String(raw), 'exact', 'exact', { value: raw, label: '精确读数' });
    }
    return buildIndustrialState(String(raw), 'sensor_fault', 'sensor_fault', { label: '非有限数值坏点' });
  }

  const s = String(raw ?? '').trim();
  if (!s) {
    return buildIndustrialState('', 'empty', 'empty', { label: '空值' });
  }

  // 1. 精确有限读数（含标准千分位 "1,250.5"）
  const exactToken = parsePlainOrThousandsToken(s);
  if (exactToken) {
    return buildIndustrialState(s, 'exact', 'exact', { value: exactToken.value, label: '精确读数' });
  }

  // 2. 疑似欧式逗号小数（12,5 绝不静默改 125）与非法逗号分组（12,3456）
  if (RE_DECIMAL_COMMA.test(s)) {
    return buildIndustrialState(s, 'ambiguous_decimal_comma', 'ambiguous', { label: '疑似逗号小数（未静默改写）' });
  }
  if (/^[+-]?[\d,]+(?:\.\d+)?$/.test(s) && s.includes(',')) {
    return buildIndustrialState(s, 'invalid_comma_grouping', 'ambiguous', { label: '非标准逗号数字分组' });
  }

  // 3. 百分比及其量纲语义（如 99.8%、1,250.5%、12,5%）
  if (/[%％]$/.test(s) && !/^[<>＜＞≤≥]/.test(s) && !/(?:±|\+\/-|\+-)/.test(s)) {
    const inner = s.slice(0, -1).trim();
    const innerToken = parsePlainOrThousandsToken(inner);
    if (innerToken) {
      return buildIndustrialState(s, 'percent', 'percent', {
        nominalValue: innerToken.value,
        unitHint: '%',
        label: '百分比量纲值（保留 % 单位语义）',
      });
    }
    if (RE_DECIMAL_COMMA.test(inner)) {
      return buildIndustrialState(s, 'ambiguous_decimal_comma', 'ambiguous', {
        unitHint: '%',
        label: '疑似逗号小数百分比（未静默改写）',
      });
    }
    if (inner.includes(',') && /^[+-]?[\d,]+(?:\.\d+)?$/.test(inner)) {
      return buildIndustrialState(s, 'invalid_comma_grouping', 'ambiguous', {
        unitHint: '%',
        label: '非标准逗号分组百分比',
      });
    }
  }

  // 4. 带不确定度读数（如 12.4±0.2、12.4 +/- 0.2、12.4±0.2%）
  const uncMatch = s.match(RE_UNCERTAIN_READING);
  if (uncMatch) {
    const nominal = parsePlainOrThousandsToken(uncMatch[1]);
    const uncertainty = parsePlainOrThousandsToken(uncMatch[2]);
    if (nominal && uncertainty && uncertainty.value >= 0) {
      const unitHint = normalizeUnitHint(uncMatch[3]);
      return buildIndustrialState(s, 'uncertain_reading', 'uncertain_reading', {
        nominalValue: nominal.value,
        uncertainty: uncertainty.value,
        lowerBound: roundBound(nominal.value - uncertainty.value),
        upperBound: roundBound(nominal.value + uncertainty.value),
        unitHint,
        label: '带不确定度读数',
      });
    }
  }

  // 5. 未检出 / 检出限（<0.01、≤5、<LOD、ND、未检出、BDL、Below DL）
  const belowNumMatch = s.match(RE_BELOW_LOD_NUMERIC);
  if (belowNumMatch) {
    const op = normalizeComparisonOperator(belowNumMatch[1]);
    const limitToken = parsePlainOrThousandsToken(belowNumMatch[2]);
    if (op && limitToken) {
      const unitHint = normalizeUnitHint(belowNumMatch[3]);
      return buildIndustrialState(s, 'below_lod', 'below_lod', {
        operator: op,
        detectionLimit: limitToken.value,
        upperBound: limitToken.value,
        lowerBound: null,
        unitHint,
        label: '低于检出限',
      });
    }
  }
  const belowSymMatch = s.match(RE_BELOW_LOD_SYMBOL);
  if (belowSymMatch) {
    return buildIndustrialState(s, 'below_lod', 'below_lod', {
      operator: normalizeComparisonOperator(belowSymMatch[1]),
      detectionLimit: null,
      upperBound: null,
      lowerBound: null,
      label: '低于检出限（检出限未知）',
    });
  }
  if (RE_BELOW_LOD_TEXT.test(s)) {
    return buildIndustrialState(s, 'below_lod', 'below_lod', {
      operator: null,
      detectionLimit: null,
      upperBound: null,
      lowerBound: null,
      label: '低于检出限（检出限未知）',
    });
  }
  if (RE_NOT_DETECTED.test(s)) {
    return buildIndustrialState(s, 'not_detected', 'below_lod', {
      operator: null,
      detectionLimit: null,
      upperBound: null,
      lowerBound: null,
      label: '未检出（绝不等同于 0）',
    });
  }

  // 6. 超量程（>100、≥99.9、OverRange、UnderRange、OL 等）
  const overNumMatch = s.match(RE_OVER_RANGE_NUMERIC);
  if (overNumMatch) {
    const op = normalizeComparisonOperator(overNumMatch[1]);
    const limitToken = parsePlainOrThousandsToken(overNumMatch[2]);
    if (op && limitToken) {
      const unitHint = normalizeUnitHint(overNumMatch[3]);
      return buildIndustrialState(s, 'out_of_range', 'out_of_range', {
        operator: op,
        boundDirection: 'over',
        lowerBound: limitToken.value,
        upperBound: null,
        unitHint,
        label: '超量程（超上限）',
      });
    }
  }
  const overSymMatch = s.match(RE_OVER_RANGE_SYMBOL);
  if (overSymMatch) {
    return buildIndustrialState(s, 'out_of_range', 'out_of_range', {
      operator: normalizeComparisonOperator(overSymMatch[1]),
      boundDirection: 'over',
      lowerBound: null,
      upperBound: null,
      label: '超量程（超上限）',
    });
  }
  const underSymMatch = s.match(RE_UNDER_RANGE_SYMBOL);
  if (underSymMatch) {
    return buildIndustrialState(s, 'out_of_range', 'out_of_range', {
      operator: normalizeComparisonOperator(underSymMatch[1]),
      boundDirection: 'under',
      lowerBound: null,
      upperBound: null,
      label: '超量程（欠量程/超下限）',
    });
  }

  // 7. 传感器 / 采集坏点（Bad、I/O Timeout、Comm Fail、####、---、--、N/A 等）
  if (RE_SENSOR_FAULT.test(s)) {
    return buildIndustrialState(s, 'sensor_fault', 'sensor_fault', { label: '传感器/采集坏点' });
  }

  // 8. 普通空值词（-、/、null、none、无、空、未测）
  if (RE_EMPTY_TEXT.test(s)) {
    return buildIndustrialState(s, 'empty', 'empty', { label: '空值' });
  }

  return buildIndustrialState(s, 'non_numeric', 'non_numeric', { label: '非数值文本' });
}

/** 是否属于五类工业特殊值（未检出/检出限、传感器坏点、超量程、带不确定度读数、百分比量纲值）。 */
export function isIndustrialSpecialValue(state: IndustrialValueState): boolean {
  return state.category === 'below_lod'
    || state.category === 'sensor_fault'
    || state.category === 'out_of_range'
    || state.category === 'uncertain_reading'
    || state.category === 'percent';
}

/**
 * 统一数值语义解析（CSV / 流式导入 / LIMS / 自由汇总表共用）：
 * - 普通有限数（如 "1250.5"、"-1e-3"）→ value，trainable_numeric: true；
 * - 标准千分位（如 "1,250.5"、"1,234,567"）→ 去逗号后 parseFloat，trainable_numeric: true；
 * - 疑似欧式逗号小数（如 "12,5"、"12,50"、"0,125"）→ value: null（严禁静默改成 125）；
 * - 非标准逗号分组（如 "12,3456"）→ value: null；
 * - 含百分号（如 "99.8%"）→ value: null，保留 unitHint: '%' 量纲语义不静默剥离；
 * - 全部五类工业特殊值完整挂载在 industrial 字段且 trainable_numeric: false。
 */
export function parseNumericDetail(raw: unknown): NumericParseDetail {
  const industrial = parseIndustrialValue(raw);
  if (industrial.status === 'exact' && industrial.value !== null) {
    const format: 'plain' | 'thousands' = industrial.raw.includes(',') ? 'thousands' : 'plain';
    return {
      value: industrial.value,
      trainable_numeric: true,
      unitHint: null,
      format,
      raw: industrial.raw,
      industrial,
    };
  }
  if (industrial.status === 'percent') {
    return {
      value: null,
      trainable_numeric: false,
      unitHint: '%',
      percentNumericValue: industrial.nominalValue,
      format: 'percent',
      raw: industrial.raw,
      industrial,
    };
  }
  if (industrial.status === 'ambiguous_decimal_comma') {
    return {
      value: null,
      trainable_numeric: false,
      unitHint: industrial.unitHint,
      format: 'decimal_comma_ambiguous',
      raw: industrial.raw,
      industrial,
    };
  }
  if (industrial.status === 'invalid_comma_grouping') {
    return {
      value: null,
      trainable_numeric: false,
      unitHint: industrial.unitHint,
      format: 'invalid_comma_grouping',
      raw: industrial.raw,
      industrial,
    };
  }
  return {
    value: null,
    trainable_numeric: false,
    unitHint: industrial.unitHint,
    format: 'non_numeric',
    raw: industrial.raw,
    industrial,
  };
}

/** 严格有限数值解析：仅放行明确精确有限数值（含千分位 "1,250.5"），拒绝逗号小数、百分比与所有工业特殊值。 */
export function parseStrictFiniteNumber(raw: unknown): number | null {
  const detail = parseNumericDetail(raw);
  return detail.trainable_numeric ? detail.value : null;
}

/**
 * 带引号状态的 CSV/TSV 分隔符嗅探（`,` / `;` / `\t`）。
 * 引号内的分隔符（如 `"1,250.5"` 或 `"a;b;c"`）不参与计数，
 * 按多行间列数一致性（众数频次）与有效列数打分，避免误判。
 */
export function detectCsvDelimiter(raw: string, fallback: CsvDelimiter = ','): CsvDelimiter {
  const text = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  const maxChars = Math.min(text.length, 64 * 1024);
  const maxSampleLines = 12;
  const counts: Record<CsvDelimiter, number[]> = { ',': [], ';': [], '\t': [] };
  let lineCounts: Record<CsvDelimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let hasContent = false;
  let inQuotes = false;

  const flushLine = (): void => {
    if (hasContent) {
      for (const d of CSV_DELIMITERS) counts[d].push(lineCounts[d]);
    }
    lineCounts = { ',': 0, ';': 0, '\t': 0 };
    hasContent = false;
  };

  for (let i = 0; i < maxChars; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++;
        else inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      hasContent = true;
    } else if (ch === ',' || ch === ';' || ch === '\t') {
      lineCounts[ch]++;
      hasContent = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      flushLine();
      if (counts[','].length >= maxSampleLines) break;
    } else if (ch.trim() !== '') {
      hasContent = true;
    }
  }
  if (counts[','].length < maxSampleLines && hasContent) flushLine();

  const scoreOf = (d: CsvDelimiter): { score: number; consistentLines: number; modeCount: number; total: number } => {
    const arr = counts[d];
    const positive = arr.filter(c => c > 0);
    if (positive.length === 0) return { score: 0, consistentLines: 0, modeCount: 0, total: 0 };
    const freq = new Map<number, number>();
    for (const c of positive) freq.set(c, (freq.get(c) || 0) + 1);
    let modeCount = 0;
    let modeFreq = 0;
    for (const [val, f] of freq.entries()) {
      if (f > modeFreq || (f === modeFreq && val > modeCount)) {
        modeCount = val;
        modeFreq = f;
      }
    }
    const total = positive.reduce((a, b) => a + b, 0);
    const coverage = positive.length / Math.max(1, arr.length);
    const consistency = modeFreq / Math.max(1, positive.length);
    const score = modeFreq * 10 + coverage * 6 + consistency * 5 + Math.min(modeCount, 20) * 0.5;
    return { score, consistentLines: modeFreq, modeCount, total };
  };

  let best: CsvDelimiter = fallback;
  let bestScore = -1;
  let bestTotal = -1;
  for (const d of CSV_DELIMITERS) {
    const s = scoreOf(d);
    if (s.score <= 0) continue;
    if (s.score > bestScore || (s.score === bestScore && s.total > bestTotal)) {
      best = d;
      bestScore = s.score;
      bestTotal = s.total;
    }
  }
  return bestScore > 0 ? best : fallback;
}

/** CSV 单条记录解析；未闭合引号会阻断，避免物理行错位。 */
export function parseCsvLine(line: string, delimiter: CsvDelimiter = ','): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === delimiter) { out.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  if (inQuotes) throw new FileAdapterError('CSV_UNCLOSED_QUOTE', 'CSV 记录存在未闭合双引号');
  out.push(cur);
  return out;
}

/** RFC 风格 CSV/TSV 状态机：支持引号内 CR/LF 与带引号分隔符嗅探，并对行/列/单元格长度实施硬上限。 */
export function parseCsvText(
  text: string,
  maxRows = DEFAULT_IMPORT_MAX_ROWS,
  delimiter?: CsvDelimiter,
): { rows: CellValue[][]; truncated: boolean; delimiter: CsvDelimiter } {
  const resolvedDelimiter = delimiter ?? detectCsvDelimiter(text);
  const rows: CellValue[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let truncated = false;
  const pushCell = (): void => {
    if (cell.length > DEFAULT_IMPORT_MAX_CELL_CHARS) throw new FileAdapterError('CELL_TOO_LARGE', 'CSV 单元格超过安全长度上限');
    row.push(cell);
    cell = '';
    if (row.length > DEFAULT_IMPORT_MAX_COLUMNS) throw new FileAdapterError('TOO_MANY_COLUMNS', 'CSV 列数超过安全上限');
  };
  const pushRow = (): boolean => {
    pushCell();
    if (row.some(v => v.trim() !== '')) rows.push(row);
    row = [];
    if (rows.length >= maxRows) { truncated = true; return false; }
    return true;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') {
      if (cell.length !== 0) throw new FileAdapterError('CSV_QUOTE_INVALID', 'CSV 双引号必须位于字段起始处');
      inQuotes = true;
    } else if (ch === resolvedDelimiter) {
      pushCell();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (!pushRow()) break;
    } else {
      cell += ch;
    }
    if (cell.length > DEFAULT_IMPORT_MAX_CELL_CHARS) throw new FileAdapterError('CELL_TOO_LARGE', 'CSV 单元格超过安全长度上限');
  }
  if (inQuotes) throw new FileAdapterError('CSV_UNCLOSED_QUOTE', 'CSV 文件存在未闭合双引号');
  if (!truncated && (cell.length > 0 || row.length > 0)) pushRow();
  return { rows, truncated, delimiter: resolvedDelimiter };
}

export type XlsMagicKind =
  | 'biff8_ole2'
  | 'zip_ooxml'
  | 'html_or_xml'
  | 'plain_text'
  | 'unknown_binary';

const OLE2_MAGIC = Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
const HTML_OR_XML_HEAD_RE = /^(?:<!doctype\s+html|<html\b|<table\b|<\?xml\b|<workbook\b|<ss:workbook\b|<worksheet\b)/i;

/**
 * `.xls` 文件头魔数嗅探（纯函数，仅检查有界头部字节）：
 * - 真二进制 BIFF8 OLE2 容器（D0 CF 11 E0 A1 B1 1A E1）→ biff8_ole2
 * - ZIP/OOXML 容器改扩展名 → zip_ooxml
 * - HTML/XML 伪装报表（不引入复杂解析器）→ html_or_xml
 * - 合法 UTF-8/GBK 纯文本（TSV/CSV 改扩展名）→ plain_text
 * - 其他二进制 → unknown_binary
 */
export function sniffXlsBufferKind(head: Buffer): XlsMagicKind {
  if (!head || head.length === 0) return 'unknown_binary';
  if (head.length >= 8 && head.subarray(0, 8).equals(OLE2_MAGIC)) return 'biff8_ole2';
  if (head.length >= 4) {
    const sig4 = head.subarray(0, 4);
    if (
      sig4.equals(Buffer.from([0x50, 0x4B, 0x03, 0x04])) ||
      sig4.equals(Buffer.from([0x50, 0x4B, 0x05, 0x06])) ||
      sig4.equals(Buffer.from([0x50, 0x4B, 0x07, 0x08]))
    ) return 'zip_ooxml';
  }
  // 早期 BIFF2/3/4/5 记录头（0x09 0x00/0x02/0x04/0x08）
  if (head.length >= 2 && head[0] === 0x09 && (head[1] === 0x00 || head[1] === 0x02 || head[1] === 0x04 || head[1] === 0x08)) {
    return 'biff8_ole2';
  }
  // 含 NUL 字节或过多控制字符 → 二进制文件（避免将 UTF-16 或任意二进制误判为纯文本）
  let badControl = 0;
  for (let i = 0; i < head.length; i++) {
    const b = head[i];
    if (b === 0x00) return 'unknown_binary';
    if (b < 0x20 && b !== 0x09 && b !== 0x0A && b !== 0x0D) badControl++;
  }
  if (badControl > 0 && badControl / head.length > 0.01) return 'unknown_binary';
  const decoded = decodeTextBuffer(head);
  if (decoded.lossy) return 'unknown_binary';
  const trimmed = decoded.text.trimStart();
  if (!trimmed) return 'unknown_binary';
  if (HTML_OR_XML_HEAD_RE.test(trimmed)) return 'html_or_xml';
  return 'plain_text';
}

export function describeXlsMagicIssue(kind: Exclude<XlsMagicKind, 'plain_text'>): {
  errorCode: string;
  formatHint: 'biff8_xls' | 'zip_ooxml_xls' | 'html_xml_xls' | 'unknown_binary_xls';
  message: string;
} {
  if (kind === 'biff8_ole2') {
    return {
      errorCode: 'XLS_BINARY_UNSUPPORTED',
      formatHint: 'biff8_xls',
      message: '检测到真二进制旧版 Excel（BIFF8 .xls）文件。请用 Excel/WPS 打开后「另存为 .xlsx（改扩展名不等于转换）」，再重新导入。',
    };
  }
  if (kind === 'zip_ooxml') {
    return {
      errorCode: 'XLS_IS_ZIP_OOXML',
      formatHint: 'zip_ooxml_xls',
      message: '检测到该 .xls 文件实际是 .xlsx 工作簿容器。请用 Excel/WPS 打开后「另存为 .xlsx（改扩展名不等于转换）」，或将后缀改回 .xlsx 后再导入。',
    };
  }
  if (kind === 'html_or_xml') {
    return {
      errorCode: 'XLS_HTML_XML_UNSUPPORTED',
      formatHint: 'html_xml_xls',
      message: '检测到该 .xls 文件实为 HTML/XML 报表格式，暂不直接解析。请用 Excel/WPS 打开后「另存为 .xlsx（改扩展名不等于转换）」或另存为 CSV 后再导入。',
    };
  }
  return {
    errorCode: 'XLS_FORMAT_UNSUPPORTED',
    formatHint: 'unknown_binary_xls',
    message: '无法安全识别该 .xls 文件格式。请用 Excel/WPS 打开后「另存为 .xlsx（改扩展名不等于转换）」，再重新导入。',
  };
}

/** 读取本地文件并计算 SHA-256（唯一文件指纹入口，导入回执与血缘共用同一值）。 */
/**
 * V6.7 J15：文本编码嗅探。
 *
 * 适配器原先无条件 `buffer.toString('utf8')`。而本产品定死的导入通道是
 * 「DCS/MES 历史站人工导出 CSV → U 盘摆渡 → 导入」，**国内这类导出绝大多数是
 * GBK/GB18030**。按 UTF-8 硬解的后果不是报错，而是中文位号与表头变成乱码，
 * 于是全部匹配不上——用户看到一屏乱码位号，完全无从判断是编码问题。
 * 首客验收实测确认：坏编码文件不会被拦，一路走到映射阶段才以"未映射"的面目出现。
 *
 * 判据用 U+FFFD（替换字符）：合法 UTF-8 解码后不会出现它，出现即说明原字节不是 UTF-8。
 *
 * **不静默猜**：换用 GBK 成功时把实际编码回报给调用方，由界面明确告知，
 * 让人能核对中文是否解对。工业数据上"悄悄替你换了个编码"和"悄悄改了个单位"
 * 是同一类危险。
 */
export interface DecodedText {
  text: string;
  /** 实际采用的编码；`utf8` 表示原文就是 UTF-8。 */
  encoding: 'utf8' | 'gbk';
  /** 两种编码都解不干净时为 true：调用方应当提示用户另存为 UTF-8。 */
  lossy: boolean;
}

const REPLACEMENT_CHAR = '\uFFFD';

export function decodeTextBuffer(buffer: Buffer): DecodedText {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  if (!text.includes(REPLACEMENT_CHAR)) return { text, encoding: 'utf8', lossy: false };

  // 非合法 UTF-8：按 GB18030 再试一次（它是 GBK 的超集，能覆盖 GB2312/GBK/GB18030）。
  try {
    let gbk = new TextDecoder('gb18030').decode(buffer);
    if (gbk.charCodeAt(0) === 0xFEFF) gbk = gbk.slice(1);
    if (!gbk.includes(REPLACEMENT_CHAR)) return { text: gbk, encoding: 'gbk', lossy: false };
  } catch {
    // 运行时缺少完整 ICU 时 TextDecoder 会抛；降级为"按 UTF-8 且标记有损"。
  }
  return { text, encoding: 'utf8', lossy: true };
}
export function readFileWithSha(filePath: string, maxBytes = DEFAULT_IMPORT_MAX_BYTES): { buffer: Buffer; sha256: string; realPath: string } {
  if (!fs.existsSync(filePath)) {
    throw new FileAdapterError('FILE_NOT_FOUND', `文件不存在: ${filePath}`);
  }
  const resolved = path.resolve(filePath);
  const lst = fs.lstatSync(resolved);
  if (lst.isSymbolicLink()) throw new FileAdapterError('FILE_SYMLINK_FORBIDDEN', '不允许通过符号链接导入文件');
  const realPath = fs.realpathSync(resolved);
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) throw new FileAdapterError('FILE_TYPE_INVALID', '只允许导入普通文件');
  if (stat.size > maxBytes) throw new FileAdapterError('FILE_TOO_LARGE', `文件超过 ${maxBytes} 字节安全上限`);
  const buffer = fs.readFileSync(realPath);
  return { buffer, sha256: crypto.createHash('sha256').update(buffer).digest('hex'), realPath };
}

const cellText = (c: CellValue): string => String(c ?? '').trim();

export interface HeaderCandidate {
  rowIndex: number;
  /** 1-based 源行号（若未提供 physicalRowNumbers，则等于 rowIndex + 1）。 */
  sourceRowNumber: number;
  score: number;
  preview: string[];
  reasons: string[];
}

export interface HeaderDetectionResult {
  headerRowIndex: number;
  sourceRowNumber: number;
  confidence: 'high' | 'medium' | 'low';
  needsConfirmation: boolean;
  candidates: HeaderCandidate[];
}

function isHeaderDataCell(cell: CellValue | undefined): boolean {
  if (cell == null) return false;
  const s = cellText(cell);
  if (!s) return false;
  if (normalizeTimestamp(cell) !== null) return true;
  const state = parseIndustrialValue(cell);
  return state.trainable_numeric
    || isIndustrialSpecialValue(state)
    || state.status === 'ambiguous_decimal_comma';
}

/**
 * 小窗口候选表头分析 + 后续数据行反证：
 * - 允许真表头含有空的备注/分隔列（不再硬要求 fullyFilled）；
 * - 若候选行自身含有时间戳/数值，按数据行反证降权；
 * - 若后续行在对应列位置出现数值或时间戳，视为强正向佐证；
 * - 优先选择唯一列名更多、紧邻数据行的子表头（适配 2 层合并表头展开后的表格）；
 * - 低置信（无数据佐证、候选得分接近）时返回 needsConfirmation=true 及候选源行号。
 */
export function analyzeHeaderRow(
  rows: CellValue[][],
  scanLimit = 10,
  physicalRowNumbers?: readonly number[],
): HeaderDetectionResult {
  const limit = Math.min(scanLimit, rows.length);
  const srcRowOf = (r: number): number => physicalRowNumbers?.[r] ?? (r + 1);
  if (limit === 0) {
    return { headerRowIndex: 0, sourceRowNumber: 1, confidence: 'low', needsConfirmation: true, candidates: [] };
  }

  // 交接模板的必填列表头带 *；保持这一强语义优先，避免误把登记行当作表头。
  for (let r = 0; r < limit; r++) {
    const row = rows[r] ?? [];
    const cells = row.map(cellText);
    const nonEmpty = cells.filter(Boolean);
    const requiredMarks = nonEmpty.filter(c => /\*$/.test(c)).length;
    if (nonEmpty.length >= 2 && requiredMarks >= 2 && rows[r + 1]) {
      const winner: HeaderCandidate = {
        rowIndex: r,
        sourceRowNumber: srcRowOf(r),
        score: 100 + nonEmpty.length,
        preview: nonEmpty.slice(0, 6),
        reasons: ['命中必填列(*)标记'],
      };
      return {
        headerRowIndex: r,
        sourceRowNumber: winner.sourceRowNumber,
        confidence: 'high',
        needsConfirmation: false,
        candidates: [winner],
      };
    }
  }

  const candidates: HeaderCandidate[] = [];
  for (let r = 0; r < limit; r++) {
    const row = rows[r] ?? [];
    const cells = row.map(cellText);
    const nonEmptyCols: number[] = [];
    for (let c = 0; c < cells.length; c++) {
      if (cells[c]) nonEmptyCols.push(c);
    }
    const nonEmptyCount = nonEmptyCols.length;
    if (nonEmptyCount < 2) continue;

    let labelCount = 0;
    let numericCount = 0;
    let timeCount = 0;
    const labelSet = new Set<string>();
    for (const c of nonEmptyCols) {
      const val = row[c];
      const text = cells[c];
      if (normalizeTimestamp(val) !== null) timeCount++;
      else {
        const state = parseIndustrialValue(val);
        if (state.trainable_numeric || isIndustrialSpecialValue(state) || state.status === 'ambiguous_decimal_comma') {
          numericCount++;
        } else {
          labelCount++;
          labelSet.add(text);
        }
      }
    }
    const dataCount = numericCount + timeCount;
    const textRatio = labelCount / nonEmptyCount;
    const uniqueRatio = labelCount > 0 ? labelSet.size / labelCount : 0;

    let score = Math.min(nonEmptyCount, 12) * 2.5 + labelCount * 3 - numericCount * 3.5 - timeCount * 6;
    const reasons: string[] = [];
    if (textRatio >= 0.85) reasons.push('文本列名占比高');
    if (dataCount > 0) reasons.push(`含 ${dataCount} 个数据特征单元格`);
    if (nonEmptyCount === row.length && row.length >= 2) {
      score += 2;
      reasons.push('无空列');
    } else if (textRatio >= 0.8 && nonEmptyCount >= 2) {
      reasons.push('允许含空备注列');
    }

    // 区分 2 层合并表头父行（存在重复组名）与子表头行（列名唯一）。
    if (labelCount >= 2) {
      if (uniqueRatio >= 0.99) score += 2.5;
      else if (uniqueRatio < 0.75) {
        score -= 3.5;
        reasons.push('存在重复文本（疑似合并父表头）');
      }
    }

    // 后续数据行正向佐证 / 反证（向后看最多 4 行）
    let alignedDataRows = 0;
    let immediateDataBoost = 0;
    const lookEnd = Math.min(rows.length, r + 5);
    for (let k = r + 1; k < lookEnd; k++) {
      const next = rows[k] ?? [];
      let nextDataCols = 0;
      let alignedNonEmpty = 0;
      for (const c of nonEmptyCols) {
        const nv = next[c];
        if (cellText(nv) !== '') {
          alignedNonEmpty++;
          if (isHeaderDataCell(nv)) nextDataCols++;
        }
      }
      if (nextDataCols > 0 && alignedNonEmpty >= Math.max(2, Math.floor(nonEmptyCount * 0.5))) {
        alignedDataRows++;
        if (k === r + 1 && textRatio >= 0.75) immediateDataBoost = 4;
      }
    }
    if (alignedDataRows > 0 && textRatio >= 0.6) {
      score += Math.min(alignedDataRows, 3) * 5 + immediateDataBoost;
      reasons.push(`后续 ${alignedDataRows} 行数据对齐`);
    }

    // 反证：紧邻上一行是高文本比例行、而当前行包含数值/时间戳时，当前行极可能是数据行而非表头。
    if (r > 0 && dataCount > 0) {
      const prev = rows[r - 1] ?? [];
      const prevNonEmpty = prev.map(cellText).filter(Boolean);
      const prevData = prev.filter(isHeaderDataCell).length;
      if (prevNonEmpty.length >= 2 && prevData === 0) {
        score -= 8;
        reasons.push('上一行全文本，本行疑似数据行');
      }
    }

    candidates.push({
      rowIndex: r,
      sourceRowNumber: srcRowOf(r),
      score: Number(score.toFixed(2)),
      preview: nonEmptyCols.map(c => cells[c]).slice(0, 6),
      reasons,
    });
  }

  if (candidates.length === 0) {
    return {
      headerRowIndex: 0,
      sourceRowNumber: srcRowOf(0),
      confidence: 'low',
      needsConfirmation: true,
      candidates: [{
        rowIndex: 0,
        sourceRowNumber: srcRowOf(0),
        score: 0,
        preview: (rows[0] ?? []).map(cellText).filter(Boolean).slice(0, 6),
        reasons: ['未找到至少包含两列的候选表头行'],
      }],
    };
  }

  candidates.sort((a, b) => (b.score - a.score) || (a.rowIndex - b.rowIndex));
  const best = candidates[0];
  const second = candidates[1];
  const gap = second ? best.score - second.score : Infinity;
  const bestHasDataCounter = best.reasons.some(reason => reason.startsWith('含 '));
  const bestHasDataSupport = best.reasons.some(reason => reason.startsWith('后续 '));

  let confidence: 'high' | 'medium' | 'low' = 'medium';
  if (!bestHasDataCounter && bestHasDataSupport && gap >= 4) confidence = 'high';
  else if (!bestHasDataCounter && !second) confidence = 'high';
  else if (bestHasDataCounter || (!bestHasDataSupport && second) || gap <= 2) confidence = 'low';

  return {
    headerRowIndex: best.rowIndex,
    sourceRowNumber: best.sourceRowNumber,
    confidence,
    needsConfirmation: confidence === 'low',
    candidates: candidates.slice(0, 5),
  };
}

/**
 * 表头行定位（兼容旧签名）：委托给 analyzeHeaderRow。
 * 判据：小窗口候选表头（允许含空备注列）+ 后续数据行反证。
 */
export function detectHeaderRow(rows: CellValue[][], scanLimit = 10): number {
  return analyzeHeaderRow(rows, scanLimit).headerRowIndex;
}

/** 以表头行下标组装 ParsedFile 的表头派生字段。 */
export function buildHeaderMeta(rows: CellValue[][], headerRowIndex: number): { header: string[]; dataRowCount: number } {
  const header = (rows[headerRowIndex] ?? []).map(cellText);
  return { header, dataRowCount: Math.max(0, rows.length - headerRowIndex - 1) };
}

/** 布局推断：恰好 3 列且第 2 列非数值 → 长表（time/tag/value）；否则宽表。 */
export function inferLayout(parsed: ParsedFile): TableLayout {
  const start = parsed.headerRowIndex + 1;
  const data = parsed.rows.slice(start, start + 5);
  if (data.length === 0) return 'wide';
  const threeCol = data.every(r => r.length === 3);
  if (threeCol) {
    const tagLike = data.every(r => {
      const v = r[1];
      return typeof v === 'string' && v.trim() !== '' && parseStrictFiniteNumber(v) === null;
    });
    if (tagLike) return 'long';
  }
  return 'wide';
}

/** validateSchema 共享实现。 */
export function validateTableSchema(parsed: ParsedFile, spec?: SchemaSpec): SchemaValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const layout: TableLayout = spec?.layout ?? inferLayout(parsed);
  const tagColumns: { col: number; tag: string }[] = [];

  if (parsed.rows.length === 0) errors.push('文件为空或无法解析出任何行');
  if (parsed.dataRowCount < 1) errors.push('文件不含任何数据行');

  if (layout === 'wide') {
    // V6.9 I1：日期、时间分两列时位号从第 3 列起（读法给出 tagStartColumn）
    for (let c = parsed.tagStartColumn ?? 1; c < parsed.header.length; c++) {
      if (parsed.header[c]) tagColumns.push({ col: c, tag: parsed.header[c] });
    }
    if (parsed.dataRowCount >= 1 && tagColumns.length === 0) {
      errors.push('宽表布局下未在表头找到任何位号列（第一列应为时间戳，其余列为位号）');
    }
  } else {
    const start = parsed.headerRowIndex + 1;
    const sample = parsed.rows.slice(start, start + 5);
    if (sample.some(r => r.length < 3)) {
      errors.push('长表布局要求每行至少 3 列（时间戳 / 位号 / 数值）');
    }
  }

  if (spec?.requiredHeaders?.length) {
    const present = new Set(parsed.header.map(h => h.replace(/\*$/, '')));
    for (const req of spec.requiredHeaders) {
      const key = String(req).trim().replace(/\*$/, '');
      if (!present.has(key)) errors.push(`缺少必需列：${req}`);
    }
  }

  if (parsed.truncated) warnings.push('文件超过本次读取上限，仅解析了前若干行');

  return { ok: errors.length === 0, layout, errors, warnings, timeColumn: 0, tagColumns };
}

/** mapFields 共享实现（位号 → field_code，含线性变换 value × scale + offset）。 */
export function mapTableFields(
  parsed: ParsedFile,
  mappings: Map<string, TagMappingEntry>,
  options: MapFieldsOptions,
): MappedResult {
  const samples: MappedSample[] = [];
  const unmapped: UnmappedSampleRow[] = [];
  const specialValues: SpecialValueObservation[] = [];
  const specialValueCounts: Partial<Record<IndustrialValueCategory, number>> = {};
  const counts = new Map<string, number>();
  let badRows = 0;
  const badRowExamples: string[] = [];
  const noteBad = (rowIdx: number, reason: string): void => {
    badRows++;
    if (badRowExamples.length < 20) badRowExamples.push(`第 ${rowIdx + 1} 行: ${reason}`);
  };
  const recordSpecial = (tag: string, sampledAt: string, rowIdx: number, state: IndustrialValueState, colIdx?: number): void => {
    const m = mappings.get(tag.trim());
    specialValues.push({
      tag,
      fieldCode: m ? m.field_code : null,
      sampledAt,
      sourceRow: rowIdx + 1,
      ...(colIdx !== undefined ? { sourceCol: colIdx + 1 } : {}),
      state,
    });
    specialValueCounts[state.category] = (specialValueCounts[state.category] ?? 0) + 1;
  };
  const take = (tag: string, sampledAt: string, num: number): void => {
    const m = mappings.get(tag.trim());
    if (m) samples.push({ tag, fieldCode: m.field_code, sampledAt, value: num * m.scale + m.offset });
    else {
      unmapped.push({ tag, sampledAt, value: num });
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  };

  const rows = parsed.rows;
  if (options.layout === 'wide') {
    const validation = options.validation ?? validateTableSchema(parsed, { layout: 'wide' });
    const tagCols = validation.tagColumns;
    if (tagCols.length === 0) {
      throw new FileAdapterError('SCHEMA_INVALID', '宽表布局下未在表头找到任何位号列（第一列应为时间戳，其余列为位号）');
    }
    for (let r = parsed.headerRowIndex + 1; r < rows.length; r++) {
      const row = rows[r];
      const ts = normalizeTimestamp(row[0]);
      if (!ts) { noteBad(r, `时间戳无法解析: "${cellText(row[0]).slice(0, 30)}"`); continue; }
      for (const { col, tag } of tagCols) {
        const rawVal = row[col];
        if (rawVal == null || String(rawVal).trim() === '') continue; // 空单元格静默跳过（正常稀疏）
        const state = parseIndustrialValue(rawVal);
        if (state.trainable_numeric && state.value !== null) {
          take(tag, ts, state.value);
          continue;
        }
        if (isIndustrialSpecialValue(state)) {
          recordSpecial(tag, ts, r, state, col);
          noteBad(r, `位号 ${tag} 含${state.label}（不作为精确数值入库）: "${state.raw.slice(0, 20)}"`);
          continue;
        }
        noteBad(r, `位号 ${tag} 数值无法解析: "${String(rawVal).slice(0, 20)}"`);
      }
    }
  } else {
    // 长表：3 列 time/tag/value；表头行若时间戳不可解析则跳过
    let startRow = parsed.headerRowIndex;
    if (normalizeTimestamp(rows[startRow]?.[0]) == null) startRow += 1;
    for (let r = startRow; r < rows.length; r++) {
      const row = rows[r];
      const ts = normalizeTimestamp(row[0]);
      if (!ts) { noteBad(r, `时间戳无法解析: "${cellText(row[0]).slice(0, 30)}"`); continue; }
      const tag = cellText(row[1]);
      if (!tag) { noteBad(r, '位号列为空'); continue; }
      const state = parseIndustrialValue(row[2]);
      if (state.trainable_numeric && state.value !== null) {
        take(tag, ts, state.value);
        continue;
      }
      if (isIndustrialSpecialValue(state)) {
        recordSpecial(tag, ts, r, state, 2);
        noteBad(r, `位号 ${tag} 含${state.label}（不作为精确数值入库）: "${state.raw.slice(0, 20)}"`);
        continue;
      }
      noteBad(r, `数值无法解析: "${String(row[2] ?? '').slice(0, 20)}"`);
    }
  }

  return {
    samples,
    unmapped,
    unmappedTagCounts: [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
    badRows,
    badRowExamples,
    dataRowCount: parsed.dataRowCount,
    ...(specialValues.length > 0 ? { specialValues, specialValueCounts } : {}),
  };
}

/** extractTimeRange 共享实现：取已映射样本的最早/最晚采样时间（本地 ISO 可字典序比较）。 */
export function extractTimeRangeOf(mapped: MappedResult): TimeRange {
  let from: string | null = null;
  let to: string | null = null;
  for (const s of mapped.samples) {
    if (from === null || s.sampledAt < from) from = s.sampledAt;
    if (to === null || s.sampledAt > to) to = s.sampledAt;
  }
  return { from, to };
}

/**
 * getImportedQuality 共享实现。
 * mappingCoverage = 已映射读数占比（位号映射完整度）；
 * rowValidity     = 非坏行占比（时间戳/数值解析有效率）；两者乘积作综合质量分。
 * 注：这是**导入完整度**评分，与 H1 数据质量门（八维 A–D 评级）不同层，不互相取代。
 */
export function computeImportedQuality(mapped: MappedResult): ImportedQuality {
  const mappedReadings = mapped.samples.length;
  const totalReadings = mappedReadings + mapped.unmapped.length;
  const assessable = totalReadings > 0;
  const mappingCoverage = assessable ? mappedReadings / totalReadings : 0;
  const rowValidity = mapped.dataRowCount > 0 ? Math.max(0, 1 - mapped.badRows / mapped.dataRowCount) : 0;
  const r2 = (n: number): number => Math.round(n * 100) / 100;
  return {
    qualityScore: assessable ? r2(mappingCoverage * rowValidity) : null,
    assessable,
    mappingCoverage: r2(mappingCoverage),
    rowValidity: r2(rowValidity),
    totalReadings,
    mappedReadings,
    badRows: mapped.badRows,
  };
}
