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
  type ImportedQuality,
  type MapFieldsOptions,
  type MappedResult,
  type MappedSample,
  type ParsedFile,
  type SchemaSpec,
  type SchemaValidation,
  type TableLayout,
  type TagMappingEntry,
  type TimeRange,
  type UnmappedSampleRow,
} from './types';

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

/** 严格有限数值解析：仍使用 parseFloat，但必须先消费完整数值词法。 */
export function parseStrictFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw ?? '').trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return null;
  const value = parseFloat(s);
  return Number.isFinite(value) ? value : null;
}

/** CSV 单条记录解析；未闭合引号会阻断，避免物理行错位。 */
export function parseCsvLine(line: string): string[] {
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
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  if (inQuotes) throw new FileAdapterError('CSV_UNCLOSED_QUOTE', 'CSV 记录存在未闭合双引号');
  out.push(cur);
  return out;
}

/** RFC 风格 CSV 状态机：支持引号内 CR/LF，并对行/列/单元格长度实施硬上限。 */
export function parseCsvText(text: string, maxRows = DEFAULT_IMPORT_MAX_ROWS): { rows: CellValue[][]; truncated: boolean } {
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
    } else if (ch === ',') {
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
  return { rows, truncated };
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

/**
 * 表头行定位：交接模板包/化验导出常有"标题行 + 登记行 + 说明行"前缀。
 * 判据一（强）：本行单元格全非空且下一行列数与之相等 → 本行是表头。
 * 判据二（弱）：本行全非空且其后仍有行。
 * 都不满足则回退第 0 行（普通机器导出）。
 */
export function detectHeaderRow(rows: CellValue[][], scanLimit = 10): number {
  const limit = Math.min(scanLimit, rows.length);
  // 交接模板的必填列表头带 *；先识别这一强语义，避免把“整理人/覆盖期”登记行误作表头。
  for (let r = 0; r < limit; r++) {
    const cells = rows[r].map(cellText);
    const nonEmpty = cells.filter(Boolean);
    const requiredMarks = nonEmpty.filter(c => /\*$/.test(c)).length;
    if (nonEmpty.length >= 2 && requiredMarks >= 2 && rows[r + 1]) return r;
  }
  const fullyFilled = (r: number): boolean =>
    rows[r].length >= 2 && rows[r].every(c => cellText(c) !== '');
  for (let r = 0; r < limit; r++) {
    if (fullyFilled(r) && rows[r + 1] && rows[r + 1].length === rows[r].length) return r;
  }
  for (let r = 0; r < limit; r++) {
    if (fullyFilled(r) && rows[r + 1]) return r;
  }
  return 0;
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
  const counts = new Map<string, number>();
  let badRows = 0;
  const badRowExamples: string[] = [];
  const noteBad = (rowIdx: number, reason: string): void => {
    badRows++;
    if (badRowExamples.length < 20) badRowExamples.push(`第 ${rowIdx + 1} 行: ${reason}`);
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
        const num = parseStrictFiniteNumber(rawVal);
        if (num === null) { noteBad(r, `位号 ${tag} 数值无法解析: "${String(rawVal).slice(0, 20)}"`); continue; }
        take(tag, ts, num);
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
      const num = parseStrictFiniteNumber(row[2]);
      if (num === null) { noteBad(r, `数值无法解析: "${String(row[2] ?? '').slice(0, 20)}"`); continue; }
      take(tag, ts, num);
    }
  }

  return {
    samples,
    unmapped,
    unmappedTagCounts: [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
    badRows,
    badRowExamples,
    dataRowCount: parsed.dataRowCount,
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
