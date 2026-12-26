/**
 * Batch 1（P0）：一拖即喂智能分诊 + 自由历史汇总表五段式剖析器 + .cdpr 自动归位辅助。
 *
 * 安全设计：
 * - 仅接受存在的本机绝对路径常规文件（拒绝空路径、目录与超大文件）；
 * - .xlsx / .xls 复用 SafeXlsxIngestionService（worker 隔离 + ZIP 炸弹与单元格配额限制）；
 * - CSV / TSV 使用无依赖稳健解析器，支持 UTF-8 BOM、CRLF 与双引号转义；
 * - 持久化全部走参数化查询与事务原子提交，无关列默认归为 ignored，不进入建模。
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { safeXlsxIngestionService } from './safe-xlsx-ingestion-service';
import {
  analyzeHeaderRow,
  decodeTextBuffer,
  describeXlsMagicIssue,
  detectCsvDelimiter,
  isIndustrialSpecialValue,
  parseIndustrialValue,
  parseNumericDetail,
  parseStrictFiniteNumber,
  sniffXlsBufferKind,
  type CsvDelimiter,
  type HeaderDetectionResult,
  type IndustrialValueState,
} from './file-adapters/shared';
import type {
  CdprAutoRouteResult,
  CdprSignatureStatus,
  DropFileCategory,
  DropSuggestedAction,
  FileTriageResult,
  SummaryColumnProfile,
  SummaryColumnRole,
  SummaryColumnZone,
  SummaryDraftTaskInput,
  SummaryDraftTaskResult,
  SummarySectionKind,
  SummarySpecialValueCategory,
  SummaryTableImportConfirmInput,
  SummaryTableImportResult,
  SummaryTableProfile,
  SummaryTableSection,
} from '../shared/types/summary-table';

const MAX_TEXT_FILE_BYTES = 20 * 1024 * 1024;
const MAX_CDPR_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PREVIEW_ROWS = 5000;
const MAX_SAMPLE_VALUES = 4;

interface ParsedSheet {
  sheetName: string;
  availableSheets: string[];
  rows: string[][];
  detectedDelimiter?: CsvDelimiter;
  pseudoTextXls?: boolean;
}

class XlsFormatError extends Error {
  constructor(
    readonly errorCode: string,
    readonly formatHint: 'biff8_xls' | 'zip_ooxml_xls' | 'html_xml_xls' | 'unknown_binary_xls',
    message: string,
  ) {
    super(message);
    this.name = 'XlsFormatError';
  }
}

function delimiterDisplayLabel(delimiter: CsvDelimiter): string {
  if (delimiter === '\t') return '制表符（Tab）';
  if (delimiter === ';') return '分号（;）';
  return '逗号（,）';
}

function readBoundedHead(filePath: string, maxHeadBytes = 8192): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const len = Math.min(stat.size, maxHeadBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

export interface ProfilerDeps {
  db?: Database.Database;
}

function loadDefaultDb(): Database.Database {
  // 延迟加载，避免纯 Node 单测注入 db 时静态触发 Electron app 初始化。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../main/database') as { getDatabase: () => Database.Database };
  return mod.getDatabase();
}

function resolveDb(deps?: ProfilerDeps): Database.Database {
  return deps?.db ?? loadDefaultDb();
}

function assertLocalRegularFile(filePath: string, maxBytes: number): { realPath: string; sizeBytes: number } {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('文件路径不能为空');
  }
  const trimmed = filePath.trim();
  if (/^[\\/]{2}/.test(trimmed)) {
    throw new Error('不允许读取网络共享（UNC）路径文件');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('仅支持本机绝对文件路径');
  }
  if (!fs.existsSync(trimmed)) {
    throw new Error(`文件不存在：${path.basename(trimmed)}`);
  }
  const lstat = fs.lstatSync(trimmed);
  if (lstat.isSymbolicLink()) {
    throw new Error('不允许读取符号链接文件');
  }
  if (!lstat.isFile()) {
    throw new Error('目标路径不是常规文件');
  }
  if (lstat.size > maxBytes) {
    throw new Error(`文件超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）`);
  }
  return { realPath: trimmed, sizeBytes: lstat.size };
}

/** 轻量稳健 CSV/TSV 解析器（支持 BOM、CRLF、双引号包裹、"" 转义与带引号分隔符嗅探）。 */
export function parseDelimitedText(raw: string, delimiter?: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
  const resolvedDelimiter = delimiter ?? detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === resolvedDelimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
    if (rows.length >= MAX_PREVIEW_ROWS) break;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows;
}

function cellToString(val: unknown): string {
  if (val == null) return '';
  if (val instanceof Date) return Number.isFinite(val.getTime()) ? val.toISOString() : '';
  return String(val).trim();
}

async function readTabularFile(filePath: string, sheetName?: string): Promise<ParsedSheet> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') {
    const { realPath } = assertLocalRegularFile(filePath, MAX_TEXT_FILE_BYTES);
    // 复用 file-adapters/shared 的编码与带引号分隔符识别，兼容 UTF-8/GBK 与 , ; \t
    const content = decodeTextBuffer(fs.readFileSync(realPath)).text;
    const delimiter = detectCsvDelimiter(content, ext === '.tsv' ? '\t' : ',');
    const rows = parseDelimitedText(content, delimiter);
    return {
      sheetName: path.basename(realPath, ext),
      availableSheets: [path.basename(realPath, ext)],
      rows,
      detectedDelimiter: delimiter,
    };
  }
  if (ext === '.xls') {
    const { realPath } = assertLocalRegularFile(filePath, MAX_TEXT_FILE_BYTES);
    const head = readBoundedHead(realPath, 8192);
    const magicKind = sniffXlsBufferKind(head);
    if (magicKind !== 'plain_text') {
      const issue = describeXlsMagicIssue(magicKind);
      throw new XlsFormatError(issue.errorCode, issue.formatHint, issue.message);
    }
    const content = decodeTextBuffer(fs.readFileSync(realPath)).text;
    const delimiter = detectCsvDelimiter(content, '\t');
    const rows = parseDelimitedText(content, delimiter);
    return {
      sheetName: path.basename(realPath, ext),
      availableSheets: [path.basename(realPath, ext)],
      rows,
      detectedDelimiter: delimiter,
      pseudoTextXls: true,
    };
  }
  if (ext === '.xlsx') {
    assertLocalRegularFile(filePath, MAX_TEXT_FILE_BYTES);
    const parsed = await safeXlsxIngestionService.parseFile(filePath, {
      sheet: sheetName ? sheetName : 0,
      maxRows: MAX_PREVIEW_ROWS,
    });
    const allNames = parsed.allSheetNames?.length
      ? parsed.allSheetNames
      : parsed.sheets.map(s => s.name);
    const active = (sheetName ? parsed.sheets.find(s => s.name === sheetName) : null) ?? parsed.sheets[0];
    if (!active) {
      return { sheetName: sheetName || 'Sheet1', availableSheets: allNames, rows: [] };
    }
    const rows = active.rows.map(r => r.map(cellToString));
    return { sheetName: active.name, availableSheets: allNames.length ? allNames : [active.name], rows };
  }
  throw new Error(`暂不支持的表格扩展名：${ext || '(无)'}`);
}

function isBlankRow(row: string[]): boolean {
  return row.every(c => !c || !c.trim());
}

const SUMMARY_FOOTER_RE = /^(合计|总计|小计|平均|均值|最大|最小|中位|标准差|汇总)(?:$|[\s：:，,（(]|值|行)|^(total|sum|avg|average|mean|min|max|subtotal|summary)\b/i;
const NOTE_ROW_RE = /^(备注|说明|注释|注：|注:|来源|制表|填表|审核|负责人|单位说明)|^(note|remark|source|prepared by)\b/i;
const TIME_HEADER_RE = /^(时间|日期|采样时间|记录时间|时间戳|timestamp|datetime|date|time|ts|t_?stamp|sampled_at)$/i;
const LAB_KEYWORD_RE = /(化验|质检|检样|分析单|化验单|检测结果|检验|lims|assay|lab_?id|sample_?id|purity_?lab)/i;
const OUTCOME_RE = /(收率|产量|产率|纯度|合格率|转化率|选择性|得率|能耗|电耗|汽耗|单耗|成本|损耗|废品率|不良率|指标|结果|目标|yield|purity|conversion|selectivity|energy|cost|quality|output|loss|spec)/i;
const INPUT_RE = /(温度|压力|流量|液位|配比|比例|进料|加料|投料|原料|催化剂|转速|搅拌|反应时间|停留时间|时长|开度|阀|设定|电流|电压|ph|浓度|湿度|风量|炉温|回流比|temp|temperature|pressure|flow|level|ratio|feed|catalyst|rpm|speed|duration|valve|current|voltage|conc|reflux)/i;
const IGNORED_RE = /(备注|说明|注释|序号|编号|操作员|操作人|班次|班组|负责人|审核人|记录人|姓名|车间|日期|时间|批号|批次|炉号|锅号|釜号|remark|note|comment|operator|shift|batch|lot|index|no\.?|id|date|time|timestamp|created|updated)/i;

/** 统一数值解析：严禁全局删逗号或静默剥离 %；仅放行普通有限数与标准千分位 "1,250.5"。 */
function parseFiniteNumber(s: string): number | null {
  return parseStrictFiniteNumber(s);
}

function isDateLike(s: string): boolean {
  if (!s) return false;
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}([ T]\d{1,2}:\d{2}(:\d{2})?)?$/.test(s)) return true;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) return true;
  return false;
}

function guessUnit(header: string): string | null {
  const m = header.match(/[（(\[]([^）)\]]{1,12})[）)\]]/);
  if (m) return m[1].trim();
  if (/%|％/.test(header)) return '%';
  return null;
}

function resolveHeaderDetection(rows: string[][], explicitIndex?: number): HeaderDetectionResult {
  if (typeof explicitIndex === 'number' && Number.isInteger(explicitIndex) && explicitIndex >= 0 && explicitIndex < rows.length) {
    return {
      headerRowIndex: explicitIndex,
      sourceRowNumber: explicitIndex + 1,
      confidence: 'high',
      needsConfirmation: false,
      candidates: [{
        rowIndex: explicitIndex,
        sourceRowNumber: explicitIndex + 1,
        score: 100,
        preview: (rows[explicitIndex] || []).map(c => c.trim()).filter(Boolean).slice(0, 6),
        reasons: ['用户显式指定表头行'],
      }],
    };
  }
  return analyzeHeaderRow(rows, 20);
}

function detectHeaderRow(rows: string[][], explicitIndex?: number): number {
  return resolveHeaderDetection(rows, explicitIndex).headerRowIndex;
}

function classifyFooterOrNote(row: string[], colCount: number): 'summary_footer' | 'note' | null {
  const nonEmpty = row.filter(Boolean);
  if (nonEmpty.length === 0) return null;
  const first = nonEmpty[0].trim();
  if (SUMMARY_FOOTER_RE.test(first)) return 'summary_footer';
  if (NOTE_ROW_RE.test(first)) return 'note';
  if (colCount >= 4 && nonEmpty.length <= 1) return 'note';
  if (colCount >= 4 && nonEmpty.length === 2 && nonEmpty[0].length > 10 && parseFiniteNumber(nonEmpty[1]) === null) {
    return 'note';
  }
  return null;
}

function classifySections(rows: string[][], headerRowIndex: number): {
  sections: SummaryTableSection[];
  bodyRowIndexes: number[];
  footerRowIndexes: number[];
  noteRowIndexes: number[];
} {
  const colCount = Math.max(1, rows[headerRowIndex]?.length ?? 1);
  const kinds: SummarySectionKind[] = new Array(rows.length);
  const bodyRowIndexes: number[] = [];
  const footerRowIndexes: number[] = [];
  const noteRowIndexes: number[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (i === headerRowIndex) {
      kinds[i] = 'header';
      continue;
    }
    if (isBlankRow(r)) {
      kinds[i] = 'blank';
      continue;
    }
    if (i < headerRowIndex) {
      kinds[i] = 'note';
      noteRowIndexes.push(i);
      continue;
    }
    const special = classifyFooterOrNote(r, colCount);
    if (special === 'summary_footer') {
      kinds[i] = 'summary_footer';
      footerRowIndexes.push(i);
    } else if (special === 'note') {
      kinds[i] = 'note';
      noteRowIndexes.push(i);
    } else {
      kinds[i] = 'body';
      bodyRowIndexes.push(i);
    }
  }

  // 把尾部出现的连续单值/备注与汇总行合并为可读段（RLE）
  const sections: SummaryTableSection[] = [];
  let start = 0;
  while (start < kinds.length) {
    const kind = kinds[start];
    let end = start;
    while (end + 1 < kinds.length && kinds[end + 1] === kind) end++;
    const sampleRow = rows[start].filter(Boolean).slice(0, 4).join(' | ').slice(0, 120);
    sections.push({
      kind,
      startRow: start + 1,
      endRow: end + 1,
      rowCount: end - start + 1,
      sample: sampleRow || undefined,
    });
    start = end + 1;
  }

  return { sections, bodyRowIndexes, footerRowIndexes, noteRowIndexes };
}

function classifyColumn(header: string, dataType: SummaryColumnProfile['dataType'], missingRate: number): {
  role: SummaryColumnRole;
  zone: SummaryColumnZone;
  confidence: number;
  reason: string;
} {
  const h = header.trim();
  if (!h || dataType === 'empty' || missingRate >= 0.95) {
    return { role: 'unknown', zone: 'ignored', confidence: 0.9, reason: '空列或缺失率过高，默认暂存' };
  }
  if (TIME_HEADER_RE.test(h) || /时间|日期|timestamp|datetime/i.test(h)) {
    return { role: 'time', zone: 'ignored', confidence: 0.9, reason: '时间标识列，默认暂存不参与数值建模' };
  }
  if (/批号|批次|炉号|锅号|batch|lot/i.test(h)) {
    return { role: 'batch_id', zone: 'ignored', confidence: 0.9, reason: '批次标识列，默认暂存用于追溯' };
  }
  if (/备注|说明|注释|操作员|班次|序号|编号|remark|note|operator|shift|comment/i.test(h)) {
    return { role: 'note', zone: 'ignored', confidence: 0.92, reason: '非工艺控制/结果字段，默认暂存' };
  }
  if (OUTCOME_RE.test(h)) {
    const isEnergy = /能耗|电耗|汽耗|单耗|成本|损耗|废品|energy|cost|loss/i.test(h);
    return {
      role: isEnergy ? 'energy_or_cost' : 'yield_or_quality',
      zone: 'outcome',
      confidence: 0.86,
      reason: isEnergy ? '命中能耗/成本结果指标关键词' : '命中收率/产量/质量结果指标关键词',
    };
  }
  if (INPUT_RE.test(h)) {
    const isMaterial = /原料|进料|加料|投料|催化剂|配比|feed|material|catalyst|ratio/i.test(h);
    return {
      role: isMaterial ? 'material' : 'condition',
      zone: 'input',
      confidence: 0.84,
      reason: isMaterial ? '命中物料/配比输入关键词' : '命中工艺条件控制关键词',
    };
  }
  if (IGNORED_RE.test(h) || dataType === 'date') {
    return { role: 'unknown', zone: 'ignored', confidence: 0.72, reason: '标识或日期类字段，默认暂存' };
  }
  if (dataType === 'number') {
    return { role: 'condition', zone: 'input', confidence: 0.52, reason: '数值列但未命中特定关键词，预归为输入待确认' };
  }
  return { role: 'unknown', zone: 'ignored', confidence: 0.65, reason: '未识别文本列，默认暂存以免污染建模' };
}

function formatSpecialValueSkipReason(raw: string, state: IndustrialValueState): string {
  if (raw === '' || state.status === 'empty') return '单元格为空';
  if (state.status === 'percent') return '含百分号量纲，未静默剥离';
  if (state.status === 'ambiguous_decimal_comma') return '疑似逗号小数，未静默改写';
  if (state.status === 'below_lod' || state.status === 'not_detected') {
    return `${state.label}，未静默转成 0 或补造精确值`;
  }
  if (state.status === 'sensor_fault') return '传感器/采集坏点，不可作为精确数值';
  if (state.status === 'out_of_range') return `${state.label}，不可作为精确数值`;
  if (state.status === 'uncertain_reading') return '带不确定度读数，未剥离不确定度作为精确标量';
  return '非有限数值';
}

function buildColumnProfile(index: number, header: string, bodyValues: string[]): {
  profile: SummaryColumnProfile;
  percentExample: string | null;
  decimalCommaExample: string | null;
  specialCounts: Partial<Record<SummarySpecialValueCategory, number>>;
  specialExamplesByCat: Partial<Record<SummarySpecialValueCategory, string>>;
} {
  const total = bodyValues.length;
  const nonEmpty = bodyValues.filter(v => v !== '');
  const missingRate = total > 0 ? Number(((total - nonEmpty.length) / total).toFixed(4)) : 1;
  const uniqueCount = new Set(nonEmpty).size;
  const sampleValues = Array.from(new Set(nonEmpty)).slice(0, MAX_SAMPLE_VALUES);

  let numCount = 0;
  let dateCount = 0;
  let specialTotal = 0;
  let percentCount = 0;
  let percentExample: string | null = null;
  let decimalCommaExample: string | null = null;
  const specialCounts: Partial<Record<SummarySpecialValueCategory, number>> = {};
  const specialExamplesByCat: Partial<Record<SummarySpecialValueCategory, string>> = {};
  const specialValueExamples: string[] = [];
  const nums: number[] = [];
  for (const v of nonEmpty) {
    const state = parseIndustrialValue(v);
    if (state.trainable_numeric && state.value !== null) {
      numCount++;
      nums.push(state.value);
    } else if (isIndustrialSpecialValue(state)) {
      const cat = state.category as SummarySpecialValueCategory;
      specialTotal++;
      specialCounts[cat] = (specialCounts[cat] ?? 0) + 1;
      if (!specialExamplesByCat[cat]) specialExamplesByCat[cat] = v;
      if (specialValueExamples.length < MAX_SAMPLE_VALUES && !specialValueExamples.includes(v)) {
        specialValueExamples.push(v);
      }
      if (cat === 'percent') {
        percentCount++;
        if (!percentExample) percentExample = v;
      }
    } else if (state.status === 'ambiguous_decimal_comma') {
      if (!decimalCommaExample) decimalCommaExample = v;
    } else if (isDateLike(v)) {
      dateCount++;
    }
  }

  let dataType: SummaryColumnProfile['dataType'] = 'empty';
  if (nonEmpty.length === 0) dataType = 'empty';
  else if (numCount / nonEmpty.length >= 0.8) dataType = 'number';
  else if (dateCount / nonEmpty.length >= 0.8) dataType = 'date';
  else if (numCount > 0 || specialTotal > 0) dataType = 'mixed';
  else dataType = 'string';

  let min: number | null = null;
  let max: number | null = null;
  let mean: number | null = null;
  let std: number | null = null;
  if (nums.length > 0 && (dataType === 'number' || dataType === 'mixed')) {
    let s = 0;
    let lo = nums[0];
    let hi = nums[0];
    for (const x of nums) {
      s += x;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    const m = s / nums.length;
    let varSum = 0;
    for (const x of nums) varSum += (x - m) * (x - m);
    min = Number(lo.toFixed(6));
    max = Number(hi.toFixed(6));
    mean = Number(m.toFixed(6));
    std = Number(Math.sqrt(varSum / nums.length).toFixed(6));
  }

  const unitGuess = guessUnit(header) ?? (percentCount > 0 ? '%' : null);
  const cls = classifyColumn(header, dataType, missingRate);
  return {
    profile: {
      index,
      header,
      sampleValues,
      dataType,
      missingRate,
      uniqueCount,
      min,
      max,
      mean,
      std,
      unitGuess,
      ...(specialTotal > 0 ? { specialValueCounts: specialCounts, specialValueExamples } : {}),
      role: cls.role,
      zone: cls.zone,
      confidence: cls.confidence,
      reason: cls.reason,
    },
    percentExample,
    decimalCommaExample,
    specialCounts,
    specialExamplesByCat,
  };
}

function safeFindTask(db: Database.Database | undefined, hints: { id?: number | null; code?: string | null }): { id: number; code: string | null } | null {
  if (!db) return null;
  try {
    if (hints.id && Number.isInteger(hints.id) && hints.id > 0) {
      const row = db.prepare('SELECT id, task_code FROM analysis_tasks WHERE id = ? LIMIT 1').get(hints.id) as { id: number; task_code?: string | null } | undefined;
      if (row) return { id: row.id, code: row.task_code ?? null };
    }
    if (hints.code && hints.code.trim()) {
      const row = db.prepare('SELECT id, task_code FROM analysis_tasks WHERE task_code = ? LIMIT 1').get(hints.code.trim()) as { id: number; task_code?: string | null } | undefined;
      if (row) return { id: row.id, code: row.task_code ?? null };
    }
  } catch {
    // 兼容精简环境
  }
  return null;
}

function extractTaskCodeFromFilename(fileName: string): string | null {
  const m = fileName.match(/\b(AT-\d{8}-[A-Z0-9]{4,12})\b/i);
  return m ? m[1].toUpperCase() : null;
}

function extractTaskIdFromFilename(fileName: string): number | null {
  const m = fileName.match(/(?:task[_-]?|#)(\d{1,12})\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function tryReadDbOrUndefined(deps?: ProfilerDeps): Database.Database | undefined {
  if (deps?.db) return deps.db;
  try {
    return loadDefaultDb();
  } catch {
    return undefined;
  }
}

interface CdprParsedInfo {
  validFormat: boolean;
  isCdpr1: boolean;
  payloadTaskId: number | null;
  payloadTaskCode: string | null;
  recommendationCount: number;
  summary: string;
  schemaVersion: number | null;
  source: string | null;
  processCode: string | null;
  inputManifestSha256: string | null;
  hasRawCompletion: boolean;
  hasOfflineEnvelope: boolean;
  modelName: string | null;
  modelVersion: string | null;
}

function emptyCdprInfo(summary: string, isCdpr1 = false): CdprParsedInfo {
  return {
    validFormat: false,
    isCdpr1,
    payloadTaskId: null,
    payloadTaskCode: null,
    recommendationCount: 0,
    summary,
    schemaVersion: null,
    source: null,
    processCode: null,
    inputManifestSha256: null,
    hasRawCompletion: false,
    hasOfflineEnvelope: false,
    modelName: null,
    modelVersion: null,
  };
}

function parseCdprPayload(rawText: string): CdprParsedInfo {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return emptyCdprInfo('文件内容为空');
  }
  // 支持 CDPR1: 前缀或标准 JSON 对象
  const isCdpr1Prefix = /^CDPR1\b/i.test(trimmed);
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart < 0) {
    return emptyCdprInfo(
      isCdpr1Prefix ? '检测到 CDPR1 标识，但缺少 JSON 载荷' : '未识别到有效的 CDPR JSON 结构',
      isCdpr1Prefix,
    );
  }
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed.slice(jsonStart)) as Record<string, unknown>;
  } catch {
    return emptyCdprInfo('JSON 解析失败', isCdpr1Prefix);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return emptyCdprInfo('载荷不是 JSON 对象');
  }
  const rawSchemaVer = parseInt(String(obj.schema_version), 10);
  const schemaVersion = Number.isInteger(rawSchemaVer) ? rawSchemaVer : null;
  const source = typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim() : null;
  const processCode = typeof obj.process_code === 'string' && obj.process_code.trim() ? obj.process_code.trim() : null;
  const rawHash = typeof obj.input_manifest_sha256 === 'string'
    ? obj.input_manifest_sha256.toLowerCase().replace(/^sha256:/, '').trim()
    : '';
  const inputManifestSha256 = rawHash.length >= 16 ? rawHash : null;
  const hasRawCompletion = typeof obj.raw_completion === 'string';
  const modelName = typeof obj.model_name === 'string' && obj.model_name.trim() ? obj.model_name.trim() : null;
  const modelVersion = typeof obj.model_version === 'string' && obj.model_version.trim() ? obj.model_version.trim() : null;
  const generatedAt = typeof obj.generated_at === 'string' ? obj.generated_at.trim() : '';
  const hasOfflineEnvelope = schemaVersion === 2
    && source === 'offline_gateway'
    && hasRawCompletion
    && !!inputManifestSha256
    && !!processCode
    && !!modelName
    && !!modelVersion
    && !!generatedAt
    && Number.isFinite(Date.parse(generatedAt));

  const hasCdprMarker = isCdpr1Prefix
    || hasOfflineEnvelope
    || String(obj.format || obj.protocol || obj.schema || '').toUpperCase().includes('CDPR')
    || Array.isArray(obj.recommendations)
    || Array.isArray(obj.items);
  const rawTaskId = obj.task_id ?? obj.taskId;
  const payloadTaskId = typeof rawTaskId === 'number' && Number.isInteger(rawTaskId) && rawTaskId > 0
    ? rawTaskId
    : (typeof rawTaskId === 'string' && /^\d+$/.test(rawTaskId) ? Number(rawTaskId) : null);
  const rawCode = obj.task_code ?? obj.taskCode;
  const payloadTaskCode = typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim() : null;
  let recs = Array.isArray(obj.recommendations) ? obj.recommendations : (Array.isArray(obj.items) ? obj.items : []);
  // v2 正式离线回包将建议放在 raw_completion 内，预检阶段仅做安全计数展示，正式还原与验签一律交由 receiveOfflineResult 执行。
  if (recs.length === 0 && hasRawCompletion) {
    const rawStr = String(obj.raw_completion || '');
    const m = rawStr.match(/"recommendations"\s*:\s*\[/);
    if (m) {
      try {
        const innerStart = rawStr.indexOf('{');
        const innerEnd = rawStr.lastIndexOf('}');
        if (innerStart >= 0 && innerEnd > innerStart) {
          const inner = JSON.parse(rawStr.slice(innerStart, innerEnd + 1)) as Record<string, unknown>;
          if (Array.isArray(inner.recommendations)) recs = inner.recommendations;
        }
      } catch {
        // 宽松文本交由主进程正式解析器裁定，此处不抛错。
      }
    }
  }
  const summary = hasOfflineEnvelope
    ? `离线网关 v2 信封（模型 ${modelName}）· 预估 ${recs.length} 条建议${payloadTaskCode ? ` · 任务 ${payloadTaskCode}` : ''}`
    : hasCdprMarker
      ? `识别到 ${recs.length} 条建议条目${payloadTaskCode ? ` · 任务 ${payloadTaskCode}` : ''}（缺少 v2 完整信封或原文）`
      : 'JSON 缺少 CDPR 协议标识或建议条目数组';
  return {
    validFormat: hasCdprMarker,
    isCdpr1: isCdpr1Prefix || String(obj.format || obj.protocol || '').toUpperCase() === 'CDPR1',
    payloadTaskId,
    payloadTaskCode,
    recommendationCount: recs.length,
    summary,
    schemaVersion,
    source,
    processCode,
    inputManifestSha256,
    hasRawCompletion,
    hasOfflineEnvelope,
    modelName,
    modelVersion,
  };
}

/** 一拖即喂智能分诊入口。 */
export async function triageDroppedFile(
  input: { filePath: string; processCode?: string },
  deps?: ProfilerDeps,
): Promise<FileTriageResult> {
  const filePath = input?.filePath;
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return {
      filePath: '',
      fileName: '',
      ext: '',
      sizeBytes: 0,
      category: 'unknown',
      confidence: 'low',
      reason: '未提供文件路径',
      suggestedAction: 'manual_pick',
    };
  }
  const fileName = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase();

  let sizeBytes = 0;
  try {
    const info = assertLocalRegularFile(filePath, MAX_TEXT_FILE_BYTES);
    sizeBytes = info.sizeBytes;
  } catch (e) {
    return {
      filePath,
      fileName,
      ext,
      sizeBytes: 0,
      category: 'unknown',
      confidence: 'low',
      reason: (e as Error).message,
      suggestedAction: 'manual_pick',
    };
  }

  // 分支 1：.cdpr / .cdpr.json / 疑似 CDPR 的 .json
  const lowerName = fileName.toLowerCase();
  if (ext === '.cdpr' || lowerName.endsWith('.cdpr.json') || ext === '.json') {
    if (sizeBytes <= MAX_CDPR_FILE_BYTES) {
      const text = fs.readFileSync(filePath, 'utf8');
      const parsed = parseCdprPayload(text);
      if (ext === '.cdpr' || lowerName.endsWith('.cdpr.json') || parsed.validFormat) {
        const db = tryReadDbOrUndefined(deps);
        const fileCode = extractTaskCodeFromFilename(fileName);
        const fileId = extractTaskIdFromFilename(fileName);
        const matched = safeFindTask(db, {
          id: parsed.payloadTaskId ?? fileId,
          code: parsed.payloadTaskCode ?? fileCode,
        });
        return {
          filePath,
          fileName,
          ext: lowerName.endsWith('.cdpr.json') ? '.cdpr.json' : ext,
          sizeBytes,
          category: 'cdpr_result',
          confidence: parsed.validFormat ? 'high' : 'medium',
          reason: parsed.summary,
          suggestedAction: 'auto_route_cdpr',
          matchedTaskId: matched?.id ?? parsed.payloadTaskId ?? fileId ?? null,
          matchedTaskCode: matched?.code ?? parsed.payloadTaskCode ?? fileCode ?? null,
        };
      }
    }
    return {
      filePath,
      fileName,
      ext,
      sizeBytes,
      category: 'unknown',
      confidence: 'low',
      reason: 'JSON 文件不是可识别的 CDPR 离线结果包',
      suggestedAction: 'manual_pick',
    };
  }

  // 分支 2：表格文件（CSV / TSV / XLSX / XLS）
  if (ext === '.csv' || ext === '.tsv' || ext === '.xlsx' || ext === '.xls') {
    let sheet: ParsedSheet;
    try {
      sheet = await readTabularFile(filePath);
    } catch (e) {
      if (e instanceof XlsFormatError) {
        return {
          filePath,
          fileName,
          ext,
          sizeBytes,
          category: 'unknown',
          confidence: 'low',
          reason: e.message,
          suggestedAction: 'manual_pick',
          formatHint: e.formatHint,
          requiresFormatConfirmation: false,
        };
      }
      return {
        filePath,
        fileName,
        ext,
        sizeBytes,
        category: 'unknown',
        confidence: 'low',
        reason: (e as Error).message || '表格文件读取失败',
        suggestedAction: 'manual_pick',
      };
    }
    if (!sheet.rows.length) {
      return {
        filePath,
        fileName,
        ext,
        sizeBytes,
        category: 'unknown',
        confidence: 'low',
        reason: '表格内容为空，无法自动分类',
        suggestedAction: 'manual_pick',
        sheetNames: sheet.availableSheets,
        rowCountEstimate: 0,
        ...(sheet.pseudoTextXls ? { formatHint: 'pseudo_text_xls' as const, requiresFormatConfirmation: true } : {}),
        ...(sheet.detectedDelimiter ? { detectedDelimiter: sheet.detectedDelimiter } : {}),
      };
    }
    const headerIdx = detectHeaderRow(sheet.rows);
    // 保留原始列索引，防止中间空列导致后续列数值占比统计错位（OPT-23）
    const headerEntries = (sheet.rows[headerIdx] || [])
      .map((h, colIndex) => ({ label: (h ?? '').trim(), colIndex }))
      .filter(entry => entry.label.length > 0);
    const headers = headerEntries.map(entry => entry.label);
    const bodyRows = sheet.rows.slice(headerIdx + 1).filter(r => !isBlankRow(r));
    const joinedHeaders = headers.join(' ');
    const hasTimeCol = headers.some(h => TIME_HEADER_RE.test(h) || /timestamp|sampled_at|采样时间|记录时间/i.test(h));
    const numericCols = headerEntries.filter(({ colIndex }) => {
      const vals = bodyRows.slice(0, 30).map(r => (r[colIndex] ?? '').trim()).filter(Boolean);
      if (!vals.length) return false;
      return vals.filter(v => parseFiniteNumber(v) !== null).length / vals.length >= 0.8;
    }).length;
    const isLab = LAB_KEYWORD_RE.test(fileName) || LAB_KEYWORD_RE.test(joinedHeaders);

    let category: DropFileCategory = 'summary_table';
    let suggestedAction: DropSuggestedAction = 'profile_summary_table';
    let confidence: FileTriageResult['confidence'] = 'high';
    let reason = `检测到自由历史汇总表结构（约 ${bodyRows.length} 行、${headers.length} 列），建议执行五段式剖析与三区确认`;

    if (isLab) {
      category = 'lab_report';
      suggestedAction = 'lab_pipeline';
      confidence = 'medium';
      reason = '文件名或表头命中化验/质检关键词，建议进入化验导入流水线';
    } else if (hasTimeCol && bodyRows.length >= 10 && numericCols >= 2) {
      category = 'timeseries_historian';
      suggestedAction = 'historian_pipeline';
      confidence = 'high';
      reason = `检测到明确时间列与 ${numericCols} 个连续数值位号列（${bodyRows.length} 行），适合走历史时序流水线`;
    }

    if (sheet.pseudoTextXls && sheet.detectedDelimiter) {
      reason = `检测到纯文本伪 .xls（${delimiterDisplayLabel(sheet.detectedDelimiter)} 分隔），请确认按文本表格解析。${reason}`;
    }

    return {
      filePath,
      fileName,
      ext,
      sizeBytes,
      category,
      confidence,
      reason,
      suggestedAction,
      sheetNames: sheet.availableSheets,
      previewHeaders: headers.slice(0, 12),
      rowCountEstimate: bodyRows.length,
      ...(sheet.pseudoTextXls ? { formatHint: 'pseudo_text_xls' as const, requiresFormatConfirmation: true } : {}),
      ...(sheet.detectedDelimiter ? { detectedDelimiter: sheet.detectedDelimiter } : {}),
    };
  }

  return {
    filePath,
    fileName,
    ext,
    sizeBytes,
    category: 'unknown',
    confidence: 'low',
    reason: `暂不支持自动识别 ${ext || '无扩展名'} 文件`,
    suggestedAction: 'manual_pick',
  };
}

/** 自由历史汇总表五段式剖析与三区自动分类。 */
export async function profileSummaryTable(input: {
  filePath: string;
  sheetName?: string;
  headerRowIndex?: number;
}): Promise<SummaryTableProfile> {
  const sheet = await readTabularFile(input.filePath, input.sheetName);
  const fileName = path.basename(input.filePath);
  const totalRows = sheet.rows.length;
  if (totalRows === 0) {
    return {
      filePath: input.filePath,
      fileName,
      sheetName: sheet.sheetName,
      availableSheets: sheet.availableSheets,
      headerRowIndex: 0,
      totalRows: 0,
      dataRowCount: 0,
      sections: [],
      columns: [],
      qualityWarnings: ['工作表为空，没有可剖析的数据'],
      summary: { inputCount: 0, outcomeCount: 0, ignoredCount: 0, numericCount: 0, missingHighCount: 0 },
    };
  }

  const headerDetection = resolveHeaderDetection(sheet.rows, input.headerRowIndex);
  const headerRowIndex = headerDetection.headerRowIndex;
  const { sections, bodyRowIndexes, footerRowIndexes, noteRowIndexes } = classifySections(sheet.rows, headerRowIndex);
  const rawHeaders = sheet.rows[headerRowIndex] || [];
  let maxCols = rawHeaders.length;
  for (const idx of bodyRowIndexes) {
    if (sheet.rows[idx].length > maxCols) maxCols = sheet.rows[idx].length;
  }

  const columns: SummaryColumnProfile[] = [];
  let percentColumnCount = 0;
  let firstPercentExample: string | null = null;
  let decimalCommaColumnCount = 0;
  let firstDecimalCommaExample: string | null = null;
  const totalSpecialCounts: Partial<Record<SummarySpecialValueCategory, number>> = {};
  const firstSpecialExample: Partial<Record<SummarySpecialValueCategory, string>> = {};
  for (let c = 0; c < maxCols; c++) {
    const header = (rawHeaders[c] || '').trim() || `未命名列_${c + 1}`;
    const bodyValues = bodyRowIndexes.map(rIdx => (sheet.rows[rIdx][c] ?? '').trim());
    const built = buildColumnProfile(c, header, bodyValues);
    columns.push(built.profile);
    if (built.percentExample) {
      percentColumnCount++;
      if (!firstPercentExample) firstPercentExample = built.percentExample;
    }
    if (built.decimalCommaExample) {
      decimalCommaColumnCount++;
      if (!firstDecimalCommaExample) firstDecimalCommaExample = built.decimalCommaExample;
    }
    for (const cat of Object.keys(built.specialCounts) as SummarySpecialValueCategory[]) {
      const cnt = built.specialCounts[cat] ?? 0;
      if (cnt > 0) {
        totalSpecialCounts[cat] = (totalSpecialCounts[cat] ?? 0) + cnt;
        if (!firstSpecialExample[cat] && built.specialExamplesByCat[cat]) {
          firstSpecialExample[cat] = built.specialExamplesByCat[cat];
        }
      }
    }
  }

  const qualityWarnings: string[] = [];
  if (sheet.pseudoTextXls && sheet.detectedDelimiter) {
    qualityWarnings.push(`该文件扩展名为 .xls，但内容为纯文本（${delimiterDisplayLabel(sheet.detectedDelimiter)} 分隔），已按受限文本方式读取，请确认分列结果`);
  }
  if (headerDetection.needsConfirmation) {
    const rowHints = headerDetection.candidates.map(c => `第 ${c.sourceRowNumber} 行`).join(' / ');
    qualityWarnings.push(`表头行识别置信度较低，请核对候选源行号：${rowHints}`);
  }
  if (headerRowIndex > 0) {
    qualityWarnings.push(`已跳过前导 ${headerRowIndex} 行标题/备注/空行，自动定位第 ${headerRowIndex + 1} 行为表头`);
  }
  if (percentColumnCount > 0) {
    qualityWarnings.push(`发现 ${percentColumnCount} 列含百分号值（如 ${firstPercentExample}），已保留原值与 % 量纲语义，未静默剥离`);
  }
  if (totalSpecialCounts.below_lod) {
    qualityWarnings.push(`发现 ${totalSpecialCounts.below_lod} 处未检出/检出限值（如 ${firstSpecialExample.below_lod}），已保留原值与语义状态，不会静默转为 0 或参与精确数值训练`);
  }
  if (totalSpecialCounts.sensor_fault) {
    qualityWarnings.push(`发现 ${totalSpecialCounts.sensor_fault} 处传感器/采集坏点（如 ${firstSpecialExample.sensor_fault}），已按故障状态标记，不会混淆为 0 或普通空值`);
  }
  if (totalSpecialCounts.out_of_range) {
    qualityWarnings.push(`发现 ${totalSpecialCounts.out_of_range} 处超量程读数（如 ${firstSpecialExample.out_of_range}），已保留原值与量程方向，不作为精确训练数值`);
  }
  if (totalSpecialCounts.uncertain_reading) {
    qualityWarnings.push(`发现 ${totalSpecialCounts.uncertain_reading} 处带不确定度读数（如 ${firstSpecialExample.uncertain_reading}），已保留原值与不确定度，不作为无不确定度精确标量训练`);
  }
  if (decimalCommaColumnCount > 0) {
    qualityWarnings.push(`发现 ${decimalCommaColumnCount} 列含疑似逗号小数（如 ${firstDecimalCommaExample}），已保留原文本，未按千分位静默改写`);
  }
  if (footerRowIndexes.length > 0) {
    qualityWarnings.push(`已识别并剥离 ${footerRowIndexes.length} 行汇总尾行（合计/均值/最值），不参与统计与建模`);
  }
  if (noteRowIndexes.length > 0) {
    const trailingNotes = noteRowIndexes.filter(i => i > headerRowIndex).length;
    if (trailingNotes > 0) {
      qualityWarnings.push(`已忽略数据区后的 ${trailingNotes} 行备注说明`);
    }
  }
  const missingHighCount = columns.filter(c => c.missingRate >= 0.3 && c.dataType !== 'empty').length;
  if (missingHighCount > 0) {
    qualityWarnings.push(`发现 ${missingHighCount} 列缺失率 ≥ 30%，建议核对或保持暂存`);
  }
  const emptyCount = columns.filter(c => c.dataType === 'empty').length;
  if (emptyCount > 0) {
    qualityWarnings.push(`发现 ${emptyCount} 列全空，已默认归入「无关暂存」区`);
  }

  const summary = {
    inputCount: columns.filter(c => c.zone === 'input').length,
    outcomeCount: columns.filter(c => c.zone === 'outcome').length,
    ignoredCount: columns.filter(c => c.zone === 'ignored').length,
    numericCount: columns.filter(c => c.dataType === 'number').length,
    missingHighCount,
  };

  const sampleRows = bodyRowIndexes.slice(0, 50).map(rIdx => ({
    sourceRowNumber: rIdx + 1,
    cells: (sheet.rows[rIdx] || []).slice(0, maxCols).map(c => (c ?? '').trim().slice(0, 120)),
  }));

  return {
    filePath: input.filePath,
    fileName,
    sheetName: sheet.sheetName,
    availableSheets: sheet.availableSheets,
    headerRowIndex,
    totalRows,
    dataRowCount: bodyRowIndexes.length,
    sections,
    columns,
    qualityWarnings,
    ...(sheet.detectedDelimiter ? { detectedDelimiter: sheet.detectedDelimiter } : {}),
    ...(sheet.pseudoTextXls ? { formatHint: 'pseudo_text_xls' as const } : {}),
    headerConfidence: headerDetection.confidence,
    headerNeedsConfirmation: headerDetection.needsConfirmation,
    headerCandidates: headerDetection.candidates.map(c => ({
      rowIndex: c.rowIndex,
      sourceRowNumber: c.sourceRowNumber,
      preview: c.preview,
    })),
    sampleRows,
    ...(Object.keys(totalSpecialCounts).length > 0 ? { specialValueCounts: totalSpecialCounts } : {}),
    summary,
  };
}

/** 确认导入自由历史汇总表：仅持久化 input + outcome 列，ignored 列不入库。 */
export async function importSummaryTable(
  input: SummaryTableImportConfirmInput,
  actor?: { id?: number; username?: string },
  deps?: ProfilerDeps,
): Promise<SummaryTableImportResult> {
  if (!Array.isArray(input.columns) || input.columns.length === 0) {
    throw new Error('请至少提供一列确认决策');
  }
  const sheet = await readTabularFile(input.filePath, input.sheetName);
  const headerRowIndex = detectHeaderRow(sheet.rows, input.headerRowIndex);
  const { bodyRowIndexes, footerRowIndexes } = classifySections(sheet.rows, headerRowIndex);

  const inputCols = input.columns.filter(c => c.zone === 'input');
  const outcomeCols = input.columns.filter(c => c.zone === 'outcome');
  const ignoredCols = input.columns.filter(c => c.zone === 'ignored');
  if (inputCols.length === 0 && outcomeCols.length === 0) {
    throw new Error('至少需要保留一列「输入条件」或「结果指标」');
  }

  const warnings: string[] = [];
  if (footerRowIndexes.length > 0) {
    warnings.push(`导入时已排除 ${footerRowIndexes.length} 行汇总尾行`);
  }
  if (ignoredCols.length > 0) {
    warnings.push(`已暂存忽略 ${ignoredCols.length} 个无关列（不进入数据行）`);
  }

  const db = resolveDb(deps);
  const batchId = `STB-${randomUUID().slice(0, 12).toUpperCase()}`;
  const createdAt = new Date().toISOString();
  const fileName = path.basename(input.filePath);

  const commit = db.transaction(() => {
    db.prepare(`
      INSERT INTO summary_table_imports (
        id, file_name, sheet_name, process_code, batch_name, header_row_index,
        imported_rows, input_columns_json, outcome_columns_json, ignored_columns_json,
        warnings_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      batchId,
      fileName,
      sheet.sheetName,
      input.processCode ?? null,
      input.batchName ?? fileName,
      headerRowIndex,
      bodyRowIndexes.length,
      JSON.stringify(inputCols),
      JSON.stringify(outcomeCols),
      JSON.stringify(ignoredCols),
      JSON.stringify(warnings),
      actor?.username ?? 'system',
      createdAt,
    );

    const insertRow = db.prepare(`
      INSERT INTO summary_table_import_rows (batch_id, row_index, inputs_json, outcomes_json)
      VALUES (?, ?, ?, ?)
    `);

    for (const rIdx of bodyRowIndexes) {
      const row = sheet.rows[rIdx] || [];
      const inputs: Record<string, string | number | null> = {};
      const outcomes: Record<string, string | number | null> = {};

      for (const col of inputCols) {
        const key = (col.fieldCode || col.header).trim();
        const raw = (row[col.index] ?? '').trim();
        const state = parseIndustrialValue(raw);
        inputs[key] = raw === '' ? null : (state.trainable_numeric && state.value !== null ? state.value : raw);
      }
      for (const col of outcomeCols) {
        const key = (col.fieldCode || col.header).trim();
        const raw = (row[col.index] ?? '').trim();
        const state = parseIndustrialValue(raw);
        outcomes[key] = raw === '' ? null : (state.trainable_numeric && state.value !== null ? state.value : raw);
      }
      insertRow.run(batchId, rIdx + 1, JSON.stringify(inputs), JSON.stringify(outcomes));
    }
  });
  commit();

  return {
    batchId,
    processCode: input.processCode ?? null,
    importedRows: bodyRowIndexes.length,
    inputColumns: inputCols.length,
    outcomeColumns: outcomeCols.length,
    ignoredColumns: ignoredCols.length,
    warnings,
    createdAt,
  };
}

function resolveCdprTaskMatch(
  db: Database.Database | undefined,
  fileName: string,
  parsed: CdprParsedInfo,
  explicitTaskId?: number,
): { matchedTaskId: number | null; matchedTaskCode: string | null; matchedBy: CdprAutoRouteResult['matchedBy']; taskStatus: string | null } {
  let matchedTaskId: number | null = null;
  let matchedTaskCode: string | null = null;
  let matchedBy: CdprAutoRouteResult['matchedBy'] = 'none';

  if (typeof explicitTaskId === 'number' && Number.isInteger(explicitTaskId) && explicitTaskId > 0) {
    const found = safeFindTask(db, { id: explicitTaskId });
    matchedTaskId = found?.id ?? explicitTaskId;
    matchedTaskCode = found?.code ?? parsed.payloadTaskCode ?? null;
    matchedBy = 'payload_task_id';
  } else if (parsed.payloadTaskId) {
    const found = safeFindTask(db, { id: parsed.payloadTaskId });
    matchedTaskId = found?.id ?? parsed.payloadTaskId;
    matchedTaskCode = found?.code ?? parsed.payloadTaskCode ?? null;
    matchedBy = 'payload_task_id';
  } else if (parsed.payloadTaskCode) {
    const found = safeFindTask(db, { code: parsed.payloadTaskCode });
    matchedTaskId = found?.id ?? null;
    matchedTaskCode = found?.code ?? parsed.payloadTaskCode;
    matchedBy = 'payload_task_code';
  } else {
    const fCode = extractTaskCodeFromFilename(fileName);
    const fId = extractTaskIdFromFilename(fileName);
    if (fCode || fId) {
      const found = safeFindTask(db, { id: fId, code: fCode });
      matchedTaskId = found?.id ?? fId ?? null;
      matchedTaskCode = found?.code ?? fCode ?? null;
      matchedBy = 'filename';
    }
  }

  let taskStatus: string | null = null;
  if (db && matchedTaskId) {
    try {
      const row = db.prepare('SELECT task_status, task_code FROM analysis_tasks WHERE id = ? LIMIT 1')
        .get(matchedTaskId) as { task_status?: string | null; task_code?: string | null } | undefined;
      if (row) {
        taskStatus = row.task_status ?? null;
        if (!matchedTaskCode && row.task_code) matchedTaskCode = row.task_code;
      }
    } catch {
      taskStatus = null;
    }
  }

  return { matchedTaskId, matchedTaskCode, matchedBy, taskStatus };
}

/** B1-4：只读核验 .cdpr 原地入账资格（匹配任务、状态、export_hash 与 cdp_export_contexts）。 */
export function inspectCdprForInPlaceCommit(
  input: { filePath: string; taskId?: number },
  deps?: ProfilerDeps,
): CdprAutoRouteResult & { rawText: string } {
  const { realPath } = assertLocalRegularFile(input.filePath, MAX_CDPR_FILE_BYTES);
  const fileName = path.basename(realPath);
  const rawText = fs.readFileSync(realPath, 'utf8');
  const parsed = parseCdprPayload(rawText);
  const db = tryReadDbOrUndefined(deps);
  const { matchedTaskId, matchedTaskCode, matchedBy, taskStatus } = resolveCdprTaskMatch(db, fileName, parsed, input.taskId);

  const base = {
    filePath: realPath,
    fileName,
    matchedTaskId,
    matchedTaskCode,
    matchedBy,
    validFormat: parsed.validFormat,
    committed: false,
    committedToTask: false,
    mode: 'preview' as const,
    taskStatus,
    inputManifestSha256: parsed.inputManifestSha256,
    recommendationCount: parsed.recommendationCount,
    previewSummary: parsed.summary,
    rawText,
  };

  if (!parsed.validFormat) {
    return {
      ...base,
      signatureStatus: 'invalid_format',
      canCommitInPlace: false,
      verificationSummary: `格式未通过校验：${parsed.summary}`,
      message: `文件格式未通过校验：${parsed.summary}`,
    };
  }
  if (!parsed.hasOfflineEnvelope) {
    return {
      ...base,
      signatureStatus: 'unsigned_or_legacy',
      canCommitInPlace: false,
      verificationSummary: '未签名或旧版回包：缺少 schema_version=2、source=offline_gateway、raw_completion 或 input_manifest_sha256，将被正式入账严格拒收。',
      message: '未签名或旧版回包不能直接入账，请使用新版网关重新处理该 .cdp。',
    };
  }
  if (!matchedTaskId || !taskStatus) {
    return {
      ...base,
      signatureStatus: 'task_not_found',
      canCommitInPlace: false,
      verificationSummary: matchedTaskId
        ? `未在当前库中找到任务 #${matchedTaskId}`
        : '未能自动匹配目标任务，请指定目标任务 ID',
      message: '缺少有效的目标任务，请核对或手动指定任务 ID。',
    };
  }
  if (taskStatus !== 'awaiting_offline_result') {
    return {
      ...base,
      signatureStatus: 'invalid_state',
      canCommitInPlace: false,
      verificationSummary: `任务 #${matchedTaskId} 当前状态为 ${taskStatus}（仅「等待离线结果」允许入账）`,
      message: `任务当前状态（${taskStatus}）不允许导入离线结果。`,
    };
  }

  let hashMatched = false;
  let contextMatched = false;
  if (db && parsed.inputManifestSha256) {
    try {
      const logs = db.prepare('SELECT export_hash FROM task_export_logs WHERE task_id = ?').all(matchedTaskId) as Array<{ export_hash?: string | null }>;
      const inputHash = parsed.inputManifestSha256;
      hashMatched = logs.some(row => {
        const stored = String(row.export_hash || '').toLowerCase();
        return stored.length >= 16 && (inputHash === stored || inputHash.startsWith(stored) || stored.startsWith(inputHash));
      });
    } catch {
      hashMatched = false;
    }
    try {
      const ctxRow = db.prepare('SELECT 1 FROM cdp_export_contexts WHERE task_id = ? AND input_manifest_sha256 = ? LIMIT 1')
        .get(matchedTaskId, parsed.inputManifestSha256);
      contextMatched = !!ctxRow;
    } catch {
      contextMatched = false;
    }
  }

  let signatureStatus: CdprSignatureStatus = 'verified_envelope';
  let verificationSummary = `已通过预检：指纹 ${parsed.inputManifestSha256?.slice(0, 12)}… 命中任务 #${matchedTaskId} 导出记录与上下文，点击「确认入账」后将执行同源规则复核与原子事务写入。`;
  let canCommitInPlace = true;
  let message = `已匹配任务 #${matchedTaskId}${matchedTaskCode ? `（${matchedTaskCode}）` : ''}，可原地确认入账。`;

  if (!hashMatched) {
    signatureStatus = 'hash_mismatch';
    canCommitInPlace = false;
    verificationSummary = `指纹不匹配：回包 input_manifest_sha256（${parsed.inputManifestSha256?.slice(0, 12)}…）未命中任务 #${matchedTaskId} 的导出记录，确认入账将被拒收。`;
    message = '回包指纹与本任务导出记录不匹配（疑似篡改或串包），已阻断入账。';
  } else if (!contextMatched) {
    signatureStatus = 'context_missing';
    canCommitInPlace = false;
    verificationSummary = `缺少导出上下文：未找到任务 #${matchedTaskId} 对应的 cdp_export_contexts 记录，无法安全还原与核验。`;
    message = '缺少本机导出上下文，无法完成验签入账。';
  }

  return {
    ...base,
    signatureStatus,
    verificationSummary,
    canCommitInPlace,
    message,
  };
}

/** B1-4：正式入账成功后补记归位回执（失败不掩盖已提交的正式事务）。 */
export function recordCdprRouteReceipt(
  input: {
    fileName: string;
    taskId: number;
    taskCode: string | null;
    matchedBy: CdprAutoRouteResult['matchedBy'];
    recommendationCount: number;
    isCdpr1: boolean;
  },
  actor?: { username?: string },
  deps?: ProfilerDeps,
): void {
  const targetDb = resolveDb(deps);
  targetDb.prepare(`
    INSERT INTO cdpr_auto_route_receipts (
      file_name, task_id, task_code, matched_by, recommendation_count, is_cdpr1, routed_by, routed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.fileName,
    input.taskId,
    input.taskCode,
    input.matchedBy,
    input.recommendationCount,
    input.isCdpr1 ? 1 : 0,
    actor?.username ?? 'system',
    new Date().toISOString(),
  );
}

/** .cdpr 离线结果文件自动识别与受控归位（仅登记回执；正式入账必须走 task.ts 同源 receiveOfflineResult 事务）。 */
export function inspectAndRouteCdpr(
  input: { filePath: string; taskId?: number; confirm?: boolean },
  actor?: { id?: number; username?: string },
  deps?: ProfilerDeps,
): CdprAutoRouteResult {
  const inspected = inspectCdprForInPlaceCommit(input, deps);
  const { rawText: _rawText, ...preview } = inspected;

  if (!preview.validFormat) {
    return preview;
  }

  if (!input.confirm) {
    return preview;
  }

  if (!preview.matchedTaskId) {
    return {
      ...preview,
      committed: false,
      committedToTask: false,
      mode: 'rejected',
      message: '缺少目标任务 ID，无法完成归位',
    };
  }

  const parsed = parseCdprPayload(inspected.rawText);
  recordCdprRouteReceipt({
    fileName: preview.fileName,
    taskId: preview.matchedTaskId,
    taskCode: preview.matchedTaskCode,
    matchedBy: preview.matchedBy,
    recommendationCount: preview.recommendationCount,
    isCdpr1: parsed.isCdpr1,
  }, actor, deps);

  return {
    ...preview,
    committed: true,
    committedToTask: false,
    mode: 'routed_receipt_only',
    message: `已登记任务 #${preview.matchedTaskId} 归位回执（未直接写入正式建议表；正式入账请通过同源 receiveOfflineResult 事务确认）。`,
  };
}

function makeDraftTaskCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `AT-${datePart}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function hasTable(db: Database.Database, tableName: string): boolean {
  const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(tableName);
  return !!row;
}

/**
 * B1-4（OPT-02）：自由汇总表显式选行转正式任务草稿。
 * 红线：必须由用户显式传入源行号、列清单（含单位）、采样时间、工艺与数据来源；
 * 严禁缺省或静默取最后一行直接转正；数值解析复用 parseStrictFiniteNumber，绝不把文本静默改 0。
 */
export async function createDraftTaskFromSummaryRow(
  input: SummaryDraftTaskInput,
  actor?: { id?: number; username?: string },
  deps?: ProfilerDeps,
): Promise<SummaryDraftTaskResult> {
  if (!Number.isInteger(input.selectedRowNumber) || input.selectedRowNumber <= 0) {
    throw Object.assign(new Error('必须显式选择一行数据（源行号为正整数），禁止静默取最后一行'), { errorCode: 'EXPLICIT_ROW_REQUIRED' });
  }
  const processCode = typeof input.processCode === 'string' ? input.processCode.trim() : '';
  if (!processCode) {
    throw Object.assign(new Error('必须显式指定所属工艺'), { errorCode: 'EXPLICIT_PROCESS_REQUIRED' });
  }
  const sampleTime = typeof input.sampleTime === 'string' ? input.sampleTime.trim() : '';
  if (!sampleTime || !Number.isFinite(Date.parse(sampleTime))) {
    throw Object.assign(new Error('必须显式填写有效的采样/业务时间'), { errorCode: 'EXPLICIT_TIME_REQUIRED' });
  }
  const sourceLabel = typeof input.sourceLabel === 'string' ? input.sourceLabel.trim() : '';
  if (!sourceLabel) {
    throw Object.assign(new Error('必须显式填写或选择数据来源'), { errorCode: 'EXPLICIT_SOURCE_REQUIRED' });
  }
  if (!Array.isArray(input.selectedColumns) || input.selectedColumns.length === 0) {
    throw Object.assign(new Error('请至少勾选一列输入或结果指标'), { errorCode: 'EXPLICIT_COLUMN_REQUIRED' });
  }
  for (const col of input.selectedColumns) {
    if (!col || !Number.isInteger(col.index) || col.index < 0) {
      throw Object.assign(new Error('列索引无效'), { errorCode: 'INVALID_COLUMN' });
    }
    if (!col.header || !col.header.trim()) {
      throw Object.assign(new Error('列名不能为空'), { errorCode: 'INVALID_COLUMN' });
    }
    if (col.zone !== 'input' && col.zone !== 'outcome') {
      throw Object.assign(new Error(`列 ${col.header} 归属无效，仅允许输入条件或结果指标`), { errorCode: 'INVALID_COLUMN_ZONE' });
    }
    if (typeof col.unit !== 'string' || !col.unit.trim()) {
      throw Object.assign(new Error(`请为列「${col.header}」显式填写单位（无单位请填“无量纲”）`), { errorCode: 'EXPLICIT_UNIT_REQUIRED' });
    }
  }

  const sheet = await readTabularFile(input.filePath, input.sheetName);
  const headerRowIndex = detectHeaderRow(sheet.rows, input.headerRowIndex);
  const { bodyRowIndexes } = classifySections(sheet.rows, headerRowIndex);
  const targetZeroIndex = input.selectedRowNumber - 1;
  if (!bodyRowIndexes.includes(targetZeroIndex)) {
    throw Object.assign(
      new Error(`源第 ${input.selectedRowNumber} 行不是有效的数据体行（可能是表头、汇总尾行、备注或越界）`),
      { errorCode: 'INVALID_SELECTED_ROW' },
    );
  }
  const row = sheet.rows[targetZeroIndex] || [];
  const db = resolveDb(deps);
  const fileName = path.basename(input.filePath);
  const taskCode = makeDraftTaskCode();
  const taskName = (typeof input.taskName === 'string' && input.taskName.trim())
    ? input.taskName.trim().slice(0, 180)
    : `${fileName.replace(/\.[^.]+$/, '')} · 第 ${input.selectedRowNumber} 行草稿`.slice(0, 180);
  const targetSummary = (typeof input.objective === 'string' && input.objective.trim())
    ? input.objective.trim().slice(0, 1000)
    : `来自自由汇总表「${fileName}」第 ${input.selectedRowNumber} 行（时间：${sampleTime}，来源：${sourceLabel}），草稿待核对后分析。`;
  const creatorName = actor?.username?.trim() || 'system';
  const creatorUserId = typeof actor?.id === 'number' && Number.isInteger(actor.id) ? actor.id : null;
  const nowIso = new Date().toISOString();

  const skippedNonNumeric: Array<{ header: string; rawValue: string; reason: string }> = [];
  const unmappedColumns: string[] = [];
  let inputCount = 0;
  let outcomeCount = 0;

  const taskId = db.transaction(() => {
    const taskCols = (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(r => r.name);
    const colMap: Array<[string, unknown]> = [
      ['task_code', taskCode],
      ['task_name', taskName],
      ['task_type', 'current_optimization'],
      ['task_source', 'manual_create'],
      ['creator_name', creatorName],
      ['creator_user_id', creatorUserId],
      ['confidentiality_level', 'normal'],
      ['task_status', 'draft'],
      ['target_summary', targetSummary],
      ['process_code', processCode],
      ['expert_note', `显式选行草稿｜文件：${fileName}｜工作表：${sheet.sheetName}｜源行号：${input.selectedRowNumber}｜时间：${sampleTime}｜来源：${sourceLabel}`],
      ['created_at', nowIso],
      ['updated_at', nowIso],
    ].filter(([k]) => taskCols.includes(k as string)) as Array<[string, unknown]>;

    const insertTaskSql = `INSERT INTO analysis_tasks (${colMap.map(([k]) => k).join(', ')}) VALUES (${colMap.map(() => '?').join(', ')})`;
    const info = db.prepare(insertTaskSql).run(...colMap.map(([, v]) => v));
    const createdTaskId = Number(info.lastInsertRowid);

    const inputSelections = input.selectedColumns.filter(c => c.zone === 'input');
    const outcomeSelections = input.selectedColumns.filter(c => c.zone === 'outcome');

    // 检查是否可落 task_process_metric_values（需挂载默认草稿层级节点以满足外键约束）
    let stageId: number | null = null;
    let unitId: number | null = null;
    const canWriteProcessValues = inputSelections.length > 0 && hasTable(db, 'task_process_metric_values');
    if (canWriteProcessValues) {
      if (hasTable(db, 'task_device_areas') && hasTable(db, 'task_process_stages') && hasTable(db, 'task_process_units')) {
        const areaInfo = db.prepare(
          'INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, ?)',
        ).run(createdTaskId, 'SUMMARY_DRAFT_AREA', '汇总表草稿区', 0);
        const stageInfo = db.prepare(
          'INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, ?)',
        ).run(createdTaskId, Number(areaInfo.lastInsertRowid), 'SUMMARY_DRAFT_STAGE', '汇总表草稿工段', 0);
        stageId = Number(stageInfo.lastInsertRowid);
        const unitInfo = db.prepare(
          'INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(createdTaskId, stageId, 'SUMMARY_DRAFT_UNIT', '汇总表草稿单元', 'summary_import', 0);
        unitId = Number(unitInfo.lastInsertRowid);
      }
      const pmvCols = new Set((db.prepare('PRAGMA table_info(task_process_metric_values)').all() as Array<{ name: string }>).map(r => r.name));
      for (const col of inputSelections) {
        const raw = (row[col.index] ?? '').trim();
        const detail = parseNumericDetail(raw);
        if (raw === '' || !detail.trainable_numeric || detail.value === null) {
          skippedNonNumeric.push({
            header: col.header,
            rawValue: raw,
            reason: formatSpecialValueSkipReason(raw, detail.industrial),
          });
          continue;
        }
        const fieldCode = (typeof col.fieldCode === 'string' && col.fieldCode.trim()) ? col.fieldCode.trim() : `SUMMARY_IN_${col.index + 1}`;
        if (!col.fieldCode || !col.fieldCode.trim()) unmappedColumns.push(col.header);
        const entries: Array<[string, unknown]> = [
          ['task_id', createdTaskId],
          ['task_process_stage_id', stageId ?? 0],
          ['task_process_unit_id', unitId ?? 0],
          ['field_code', fieldCode],
          ['field_name', col.header.trim()],
          ['actual_value', detail.value],
          ['unit', col.unit.trim()],
          ['is_external_send', 0],
          ['sampled_at', sampleTime],
          ['data_source', `summary_table:${sourceLabel}`],
        ].filter(([k]) => pmvCols.has(k as string)) as Array<[string, unknown]>;
        db.prepare(`INSERT INTO task_process_metric_values (${entries.map(([k]) => k).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`)
          .run(...entries.map(([, v]) => v));
        inputCount++;
      }
    }

    if (outcomeSelections.length > 0 && hasTable(db, 'task_product_result_values')) {
      const prvCols = new Set((db.prepare('PRAGMA table_info(task_product_result_values)').all() as Array<{ name: string }>).map(r => r.name));
      for (const col of outcomeSelections) {
        const raw = (row[col.index] ?? '').trim();
        const detail = parseNumericDetail(raw);
        if (raw === '' || !detail.trainable_numeric || detail.value === null) {
          skippedNonNumeric.push({
            header: col.header,
            rawValue: raw,
            reason: formatSpecialValueSkipReason(raw, detail.industrial),
          });
          continue;
        }
        const fieldCode = (typeof col.fieldCode === 'string' && col.fieldCode.trim()) ? col.fieldCode.trim() : `SUMMARY_OUT_${col.index + 1}`;
        if (!col.fieldCode || !col.fieldCode.trim()) unmappedColumns.push(col.header);
        const entries: Array<[string, unknown]> = [
          ['task_id', createdTaskId],
          ['field_code', fieldCode],
          ['field_name', col.header.trim()],
          ['actual_value_number', detail.value],
          ['unit', col.unit.trim()],
          ['sampled_at', sampleTime],
          ['data_source', `summary_table:${sourceLabel}`],
        ].filter(([k]) => prvCols.has(k as string)) as Array<[string, unknown]>;
        db.prepare(`INSERT INTO task_product_result_values (${entries.map(([k]) => k).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`)
          .run(...entries.map(([, v]) => v));
        outcomeCount++;
      }
    }

    return createdTaskId;
  })();

  return {
    taskId,
    taskCode,
    taskName,
    taskStatus: 'draft',
    selectedRowNumber: input.selectedRowNumber,
    processCode,
    sampleTime,
    sourceLabel,
    inputCount,
    outcomeCount,
    skippedNonNumeric,
    unmappedColumns,
  };
}
