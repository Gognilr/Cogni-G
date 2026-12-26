/**
 * V6.9 I1 · 读法（read recipe）：预览与正式导入共用的「这份文件怎么读」。
 *
 * 此前预览（file-adapters）和正式导入（historian-stream-worker）各写一套读文件规则：
 * GBK 识别只修在预览、表头行两边都写死第 0 行、时间格式两边都只认一种写法——
 * 于是出现「预览全对、导入整份失败」（F1）。本模块把读法判定收成一个纯函数：
 *   ① 文本编码：只读文件开头（在最后一个换行处截断），UTF-8 / GBK 判定与预览同一份；
 *   ② 表头块：位号行、其下的描述行 / 单位行、第一行数据；
 *   ③ 时间：哪一列（或日期、时间分两列）、什么写法、年份在后的数字日期按什么日月顺序。
 * 预览与正式导入都对**同一个开头窗口**（IMPORT_BUDGET.recipeHeadRows 行）调用 sniffTimeSeriesRecipe，
 * 读法因此逐项一致；对照门 test:v69-i1-read-recipe 撤掉统一即转红。
 *
 * 该拒的仍然拒：编码两种都解不干净、找不到能读的时间、年份在后的日期日月顺序无法从数据判定且没人选过——
 * 都如实报出（带示例值），不猜。
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { FileAdapterError, type CellValue } from './types';
import {
  IMPORT_BUDGET,
  analyzeHeaderRow,
  classifyTimestamp,
  decodeTextBuffer,
  detectHeaderRow,
  isDateOnlyValue,
  isTimeOnlyValue,
  normalizeTimestamp,
  parseStrictFiniteNumber,
  type CsvDelimiter,
  type DateOrder,
  type HeaderDetectionResult,
} from './shared';

export { analyzeHeaderRow, type HeaderDetectionResult };

export interface HeadText {
  text: string;
  encoding: 'utf8' | 'gbk';
  lossy: boolean;
  /** 开头窗口是否已覆盖整份文件。 */
  complete: boolean;
  fileBytes: number;
}

function safeRegularFile(filePath: string): { realPath: string; size: number } {
  if (!fs.existsSync(filePath)) throw new FileAdapterError('FILE_NOT_FOUND', `文件不存在: ${filePath}`);
  const resolved = path.resolve(filePath);
  if (fs.lstatSync(resolved).isSymbolicLink()) throw new FileAdapterError('FILE_SYMLINK_FORBIDDEN', '不允许通过符号链接导入文件');
  const realPath = fs.realpathSync(resolved);
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) throw new FileAdapterError('FILE_TYPE_INVALID', '只允许导入普通文件');
  if (stat.size <= 0) throw new FileAdapterError('IMPORT_EMPTY', '文件为空');
  return { realPath, size: stat.size };
}

/**
 * 只读文件开头 headBytes 字节（不足则整份），在最后一个换行处截断后判定编码。
 * 换行字节 0x0A 在 UTF-8 与 GBK 里都不会出现在多字节字符内部，截在这里不会切坏一个汉字。
 */
export function readHeadText(filePath: string, headBytes: number = IMPORT_BUDGET.previewHeadBytes): HeadText & { realPath: string } {
  const { realPath, size } = safeRegularFile(filePath);
  const length = Math.min(size, headBytes);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(realPath, 'r');
  try { fs.readSync(fd, buffer, 0, length, 0); } finally { fs.closeSync(fd); }
  let head = buffer;
  const complete = size <= headBytes;
  if (!complete) {
    const lastNewline = buffer.lastIndexOf(0x0a);
    if (lastNewline <= 0) throw new FileAdapterError('CELL_TOO_LARGE', '文件开头 2 MB 内没有换行，无法按表格读取');
    head = buffer.subarray(0, lastNewline + 1);
  }
  const decoded = decodeTextBuffer(head);
  return { text: decoded.text, encoding: decoded.encoding, lossy: decoded.lossy, complete, fileBytes: size, realPath };
}

/** 流式计算整份文件 SHA-256（不把文件整份读进内存，也不按大小拒收）。 */
export function sha256OfFile(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const chunk = Buffer.alloc(1024 * 1024);
  try {
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (n <= 0) break;
      hash.update(chunk.subarray(0, n));
    }
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

const cellText = (value: CellValue | undefined): string => String(value ?? '').trim();

/**
 * 表头行定位（CSV 与 Excel 共用）。第 0 行本身像表头（至少两格、八成以上非空）时直接用它，
 * 不让后面某一行完整的数据行抢走表头；否则跳过标题 / 导出时间 / 说明这类前缀行（detectHeaderRow）。
 */
export function locateHeaderRow(rows: CellValue[][]): number {
  const first = rows[0] ?? [];
  const labels = first.filter(cell => cellText(cell) !== '');
  const nonEmpty = labels.length;
  if (first.length >= 2 && nonEmpty >= 2 && nonEmpty / first.length >= 0.8) return 0;
  const next = rows[1] ?? [];
  const isData = (cell: CellValue): boolean => parseStrictFiniteNumber(cell) !== null || normalizeTimestamp(cell) !== null;
  if (nonEmpty >= 2 && labels.every(cell => typeof cell === 'string' && !isData(cell))
    && next.filter(cell => cellText(cell) !== '').length >= nonEmpty && next.some(isData)) return 0;
  return detectHeaderRow(rows);
}

const UNIT_RE = /^[([（【]?\s*(?:%|‰|℃|°C|°F|K|[kMG]?Pa|bar|atm|psi|mmH2O|kPa\(g\)|MPa\(g\)|[kM]?W|kWh|MWh|kg|t|g|mg|μg|ug|t\/[hd]|kg\/[hds]|g\/[hs]|N?m[3³](?:\/[hd])?|L\/[hm]|m[3³]\/h|ppm|ppb|ppmw|ppmv|mg\/[Lm3³]+|g\/cm[3³]|g\/L|μg\/g|ug\/g|mg\/kg|mm|cm|m|rpm|r\/min|A|mA|V|kV|Hz|s|min|h|d|pH|mol\/[Lm3³]+|cP|mPa·s|mm2\/s|mm²\/s|%\s*\(?[vmw]\/?[vmw]?\)?|vol%|wt%|mol%)\s*[)\]）】]?$/i;

function looksLikeUnit(text: string): boolean {
  return text.length > 0 && text.length <= 16 && UNIT_RE.test(text);
}

export interface TimeSeriesRecipeTime {
  /** 年份在后的数字日期的日月顺序；null = 不涉及或尚未确定。 */
  dateOrder: DateOrder | null;
  /** data = 从数据本身判定（某段 > 12）；chosen = 操作员选择或按来源档案记住的选择。 */
  dateOrderSource: 'data' | 'chosen' | null;
  /** 日月顺序有歧义且没人选过：正式导入前必须选一次。 */
  ambiguous: boolean;
  /** 时间列是 Excel 序列日期数字。 */
  excelSerial: boolean;
  /** 认不出的时间写法示例；非空即正式导入会被拦下。 */
  unrecognizedExample: string | null;
  /** 第一行数据的规范时间（对照门与界面显示用）。 */
  firstTimestamp: string | null;
}

export interface TimeSeriesRecipe {
  headerRowIndex: number;
  descriptionRowIndex: number | null;
  unitRowIndex: number | null;
  dataStartIndex: number;
  /** [0] 或日期、时间分两列时的 [0, 1]。 */
  timeColumns: number[];
  tagStartColumn: number;
  time: TimeSeriesRecipeTime;
  /** 文本类文件嗅探到的分隔符（预览与流式导入共用）。 */
  delimiter?: CsvDelimiter;
  /** 表头行检测详情（低置信时附带候选行与源行号供人工确认）。 */
  headerDetection?: HeaderDetectionResult;
  /** 位号列及其描述 / 单位（来自表头块），交给 I2 位号表识别使用。 */
  columns: Array<{ col: number; rawTag: string; description: string | null; unit: string | null }>;
}

export interface SniffOptions {
  /** 操作员选择或来源档案记住的日月顺序；只在数据本身无法判定时使用。 */
  dateOrder?: DateOrder | null;
  /** 文本类文件嗅探到的分隔符（与预览/流式解析保持一致）。 */
  delimiter?: CsvDelimiter;
}

const EXCEL_SERIAL_RE = /^\d{5}(?:\.\d+)?$/;

/** 取一行的时间原值（日期、时间分两列时拼成一个值）。 */
function rawTimeOf(row: CellValue[] | undefined, timeColumns: number[]): CellValue {
  if (!row) return null;
  if (timeColumns.length === 2) return `${cellText(row[timeColumns[0]])} ${cellText(row[timeColumns[1]])}`.trim();
  return row[timeColumns[0]] ?? null;
}

/** 按读法取一行的规范时间；读不出返回 null。 */
export function rowTimestamp(row: CellValue[] | undefined, recipe: Pick<TimeSeriesRecipe, 'timeColumns' | 'time'>): string | null {
  return normalizeTimestamp(rawTimeOf(row, recipe.timeColumns), {
    dateOrder: recipe.time.dateOrder,
    excelSerial: recipe.time.excelSerial,
  });
}

/**
 * 时序宽表读法判定。rows 必须是同一个开头窗口（最多 IMPORT_BUDGET.recipeHeadRows 行非空行），
 * headerRowIndex 由 locateHeaderRow 给出。纯函数：同样的输入永远给同样的读法。
 */
export function sniffTimeSeriesRecipe(allRows: CellValue[][], headerRowIndex: number, options: SniffOptions = {}): TimeSeriesRecipe {
  const rows = allRows.slice(0, IMPORT_BUDGET.recipeHeadRows);
  const header = rows[headerRowIndex] ?? [];
  let dataStartIndex = headerRowIndex + 1;
  let timeColumns = [0];
  let excelSerial = false;
  let found = false;
  for (let r = headerRowIndex + 1; r < Math.min(rows.length, headerRowIndex + 6); r++) {
    const v0 = rows[r]?.[0];
    if (isDateOnlyValue(v0) && isTimeOnlyValue(rows[r]?.[1])) {
      timeColumns = [0, 1]; dataStartIndex = r; found = true; break;
    }
    if (classifyTimestamp(v0) !== 'unrecognized') { dataStartIndex = r; found = true; break; }
    if ((typeof v0 === 'number' || EXCEL_SERIAL_RE.test(cellText(v0)))
      && normalizeTimestamp(typeof v0 === 'number' ? v0 : cellText(v0), { excelSerial: true })) {
      excelSerial = true; dataStartIndex = r; found = true; break;
    }
  }

  // 位号行与第一行数据之间的行：单位行或描述行（最多各取一行）
  let descriptionRowIndex: number | null = null;
  let unitRowIndex: number | null = null;
  const tagStartColumn = timeColumns.length;
  if (found) {
    for (let r = headerRowIndex + 1; r < dataStartIndex; r++) {
      const cells = (rows[r] ?? []).slice(tagStartColumn).map(cellText).filter(Boolean);
      if (cells.length === 0) continue;
      const unitLike = cells.filter(looksLikeUnit).length / cells.length;
      if (unitLike >= 0.6 && unitRowIndex === null) unitRowIndex = r;
      else if (descriptionRowIndex === null) descriptionRowIndex = r;
    }
  }

  // 时间写法：在窗口内全部数据行上统计
  let dmyEvidence = false;
  let mdyEvidence = false;
  let ambiguousSeen = false;
  let unrecognized = 0;
  let total = 0;
  let firstBad: string | null = null;
  for (let r = dataStartIndex; r < rows.length; r++) {
    const raw = rawTimeOf(rows[r], timeColumns);
    const text = cellText(raw);
    if (!text) continue;
    total += 1;
    const yl = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{4}/);
    if (yl) {
      const a = parseInt(yl[1], 10), b = parseInt(yl[2], 10);
      if (a > 12 && b <= 12) dmyEvidence = true;
      if (b > 12 && a <= 12) mdyEvidence = true;
    }
    const kind = classifyTimestamp(typeof raw === 'number' ? raw : text, { excelSerial });
    if (kind === 'ambiguous') ambiguousSeen = true;
    else if (kind === 'unrecognized') {
      unrecognized += 1;
      if (firstBad === null) firstBad = text.slice(0, 40);
    }
  }

  let dateOrder: DateOrder | null = null;
  let dateOrderSource: TimeSeriesRecipeTime['dateOrderSource'] = null;
  let ambiguous = false;
  let unrecognizedExample: string | null = null;
  if (!found) {
    unrecognizedExample = cellText(rows[headerRowIndex + 1]?.[0]).slice(0, 40) || '（空）';
  } else if (dmyEvidence && mdyEvidence) {
    unrecognizedExample = '同一列里日月顺序前后矛盾';
  } else if (dmyEvidence || mdyEvidence) {
    dateOrder = dmyEvidence ? 'DMY' : 'MDY';
    dateOrderSource = 'data';
  } else if (ambiguousSeen) {
    if (options.dateOrder) { dateOrder = options.dateOrder; dateOrderSource = 'chosen'; }
    else ambiguous = true;
  }
  // 年份在后的日期两段都 ≤ 12 的行在判定顺序前会被计成「认不出」，顺序确定后重算一次
  if (found && dateOrder) {
    unrecognized = 0; firstBad = null;
    for (let r = dataStartIndex; r < rows.length; r++) {
      const raw = rawTimeOf(rows[r], timeColumns);
      const text = cellText(raw);
      if (!text) continue;
      if (!normalizeTimestamp(typeof raw === 'number' ? raw : text, { dateOrder, excelSerial })) {
        unrecognized += 1;
        if (firstBad === null) firstBad = text.slice(0, 40);
      }
    }
  }
  // 少量坏行（汇总行、状态字）照常跳过；大半读不出才算这一列的写法认不出
  if (found && !unrecognizedExample && !ambiguous && total > 0 && unrecognized * 2 > total) unrecognizedExample = firstBad;

  const time: TimeSeriesRecipeTime = {
    dateOrder, dateOrderSource, ambiguous, excelSerial, unrecognizedExample, firstTimestamp: null,
  };
  const headerDetection = analyzeHeaderRow(rows);
  const recipe: TimeSeriesRecipe = {
    headerRowIndex,
    descriptionRowIndex,
    unitRowIndex,
    dataStartIndex,
    timeColumns,
    tagStartColumn,
    time,
    ...(options.delimiter ? { delimiter: options.delimiter } : {}),
    headerDetection,
    columns: header.slice(tagStartColumn).map((tag, index) => {
      const col = index + tagStartColumn;
      return {
        col,
        rawTag: cellText(tag),
        description: descriptionRowIndex === null ? null : (cellText(rows[descriptionRowIndex]?.[col]) || null),
        unit: unitRowIndex === null ? null : (cellText(rows[unitRowIndex]?.[col]) || null),
      };
    }).filter(column => column.rawTag !== ''),
  };
  time.firstTimestamp = found && !ambiguous ? rowTimestamp(rows[dataStartIndex], recipe) : null;
  return recipe;
}

/** 读法的人话摘要（界面一行显示）。 */
export function describeRecipe(recipe: TimeSeriesRecipe, encoding: 'utf8' | 'gbk' | null): string {
  const parts: string[] = [];
  if (encoding) parts.push(encoding === 'gbk' ? 'GBK 编码' : 'UTF-8 编码');
  parts.push(`第 ${recipe.headerRowIndex + 1} 行是位号`);
  if (recipe.descriptionRowIndex !== null) parts.push(`第 ${recipe.descriptionRowIndex + 1} 行是描述`);
  if (recipe.unitRowIndex !== null) parts.push(`第 ${recipe.unitRowIndex + 1} 行是单位`);
  parts.push(recipe.timeColumns.length === 2 ? '日期与时间分两列' : '第 1 列是时间');
  if (recipe.time.excelSerial) parts.push('时间是 Excel 序列日期');
  if (recipe.time.dateOrder) parts.push(recipe.time.dateOrder === 'DMY' ? '日期按 日/月/年 读' : '日期按 月/日/年 读');
  if (recipe.time.firstTimestamp) parts.push(`第一行时间 ${recipe.time.firstTimestamp.replace('T', ' ')}`);
  return parts.join(' · ');
}

/** 读法上会拦下正式导入的问题（人话）；没有问题返回 null。 */
export function recipeProblem(recipe: TimeSeriesRecipe): { code: string; message: string } | null {
  if (recipe.time.unrecognizedExample) {
    return {
      code: 'IMPORT_TIME_FORMAT_UNRECOGNIZED',
      message: `第一列的时间写法认不出（示例：${recipe.time.unrecognizedExample}）。请确认第一列是时间，或另存为「2026-06-01 08:00:00」这类写法后重试`,
    };
  }
  if (recipe.time.ambiguous) {
    return {
      code: 'IMPORT_DATE_ORDER_AMBIGUOUS',
      message: '日期写法有歧义（如 06/01/2026 既可能是 6 月 1 日也可能是 1 月 6 日）。请在预览里选一次日期写法，同一来源以后会记住',
    };
  }
  return null;
}
