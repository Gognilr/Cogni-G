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
import type {
  CdprAutoRouteResult,
  DropFileCategory,
  DropSuggestedAction,
  FileTriageResult,
  SummaryColumnProfile,
  SummaryColumnRole,
  SummaryColumnZone,
  SummarySectionKind,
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
  if (!path.isAbsolute(trimmed)) {
    throw new Error('仅支持本机绝对文件路径');
  }
  if (!fs.existsSync(trimmed)) {
    throw new Error(`文件不存在：${path.basename(trimmed)}`);
  }
  const stat = fs.statSync(trimmed);
  if (!stat.isFile()) {
    throw new Error('目标路径不是常规文件');
  }
  if (stat.size > maxBytes) {
    throw new Error(`文件超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）`);
  }
  return { realPath: trimmed, sizeBytes: stat.size };
}

/** 轻量稳健 CSV/TSV 解析器（支持 BOM、CRLF、双引号包裹与 "" 转义）。 */
export function parseDelimitedText(raw: string, delimiter = ','): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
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
    } else if (ch === delimiter) {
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
    const content = fs.readFileSync(realPath, 'utf8');
    const delimiter = ext === '.tsv' ? '\t' : detectDelimiter(content);
    const rows = parseDelimitedText(content, delimiter);
    return { sheetName: path.basename(realPath, ext), availableSheets: [path.basename(realPath, ext)], rows };
  }
  if (ext === '.xlsx' || ext === '.xls') {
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

function detectDelimiter(content: string): string {
  const firstLines = content.split(/\r?\n/).slice(0, 5).join('\n');
  const commaCount = (firstLines.match(/,/g) || []).length;
  const tabCount = (firstLines.match(/\t/g) || []).length;
  const semiCount = (firstLines.match(/;/g) || []).length;
  if (tabCount > commaCount && tabCount >= semiCount) return '\t';
  if (semiCount > commaCount && semiCount > tabCount) return ';';
  return ',';
}

function isBlankRow(row: string[]): boolean {
  return row.every(c => !c || !c.trim());
}

function nonEmptyCount(row: string[]): number {
  let n = 0;
  for (const c of row) {
    if (c && c.trim()) n++;
  }
  return n;
}

const SUMMARY_FOOTER_RE = /^(合计|总计|小计|平均|均值|最大|最小|中位|标准差|汇总)(?:$|[\s：:，,（(]|值|行)|^(total|sum|avg|average|mean|min|max|subtotal|summary)\b/i;
const NOTE_ROW_RE = /^(备注|说明|注释|注：|注:|来源|制表|填表|审核|负责人|单位说明)|^(note|remark|source|prepared by)\b/i;
const TIME_HEADER_RE = /^(时间|日期|采样时间|记录时间|时间戳|timestamp|datetime|date|time|ts|t_?stamp|sampled_at)$/i;
const LAB_KEYWORD_RE = /(化验|质检|检样|分析单|化验单|检测结果|检验|lims|assay|lab_?id|sample_?id|purity_?lab)/i;
const OUTCOME_RE = /(收率|产量|产率|纯度|合格率|转化率|选择性|得率|能耗|电耗|汽耗|单耗|成本|损耗|废品率|不良率|指标|结果|目标|yield|purity|conversion|selectivity|energy|cost|quality|output|loss|spec)/i;
const INPUT_RE = /(温度|压力|流量|液位|配比|比例|进料|加料|投料|原料|催化剂|转速|搅拌|反应时间|停留时间|时长|开度|阀|设定|电流|电压|ph|浓度|湿度|风量|炉温|回流比|temp|temperature|pressure|flow|level|ratio|feed|catalyst|rpm|speed|duration|valve|current|voltage|conc|reflux)/i;
const IGNORED_RE = /(备注|说明|注释|序号|编号|操作员|操作人|班次|班组|负责人|审核人|记录人|姓名|车间|日期|时间|批号|批次|炉号|锅号|釜号|remark|note|comment|operator|shift|batch|lot|index|no\.?|id|date|time|timestamp|created|updated)/i;

function parseFiniteNumber(s: string): number | null {
  const cleaned = s.replace(/,/g, '').replace(/%$/, '').trim();
  if (!cleaned) return null;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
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

function detectHeaderRow(rows: string[][], explicitIndex?: number): number {
  if (typeof explicitIndex === 'number' && Number.isInteger(explicitIndex) && explicitIndex >= 0 && explicitIndex < rows.length) {
    return explicitIndex;
  }
  const limit = Math.min(rows.length, 20);
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < limit; i++) {
    const r = rows[i];
    const ne = nonEmptyCount(r);
    if (ne < 2) continue;
    let textCells = 0;
    let numCells = 0;
    for (const c of r) {
      if (!c) continue;
      if (parseFiniteNumber(c) !== null) numCells++;
      else textCells++;
    }
    const nextNe = i + 1 < rows.length ? nonEmptyCount(rows[i + 1]) : 0;
    const score = ne * 3 + textCells * 2 - numCells * 2 + (nextNe >= Math.max(2, Math.floor(ne * 0.6)) ? 4 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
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

function buildColumnProfile(index: number, header: string, bodyValues: string[]): SummaryColumnProfile {
  const total = bodyValues.length;
  const nonEmpty = bodyValues.filter(v => v !== '');
  const missingRate = total > 0 ? Number(((total - nonEmpty.length) / total).toFixed(4)) : 1;
  const uniqueCount = new Set(nonEmpty).size;
  const sampleValues = Array.from(new Set(nonEmpty)).slice(0, MAX_SAMPLE_VALUES);

  let numCount = 0;
  let dateCount = 0;
  const nums: number[] = [];
  for (const v of nonEmpty) {
    const n = parseFiniteNumber(v);
    if (n !== null) {
      numCount++;
      nums.push(n);
    } else if (isDateLike(v)) {
      dateCount++;
    }
  }

  let dataType: SummaryColumnProfile['dataType'] = 'empty';
  if (nonEmpty.length === 0) dataType = 'empty';
  else if (numCount / nonEmpty.length >= 0.8) dataType = 'number';
  else if (dateCount / nonEmpty.length >= 0.8) dataType = 'date';
  else if (numCount > 0) dataType = 'mixed';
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

  const cls = classifyColumn(header, dataType, missingRate);
  return {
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
    unitGuess: guessUnit(header),
    role: cls.role,
    zone: cls.zone,
    confidence: cls.confidence,
    reason: cls.reason,
  };
}

function safeFindTask(db: Database.Database | undefined, hints: { id?: number | null; code?: string | null }): { id: number; code: string | null } | null {
  if (!db) return null;
  try {
    if (hints.id && Number.isInteger(hints.id) && hints.id > 0) {
      const row = db.prepare('SELECT id, task_code FROM tasks WHERE id = ? LIMIT 1').get(hints.id) as { id: number; task_code?: string | null } | undefined;
      if (row) return { id: row.id, code: row.task_code ?? null };
    }
    if (hints.code && hints.code.trim()) {
      const row = db.prepare('SELECT id, task_code FROM tasks WHERE task_code = ? LIMIT 1').get(hints.code.trim()) as { id: number; task_code?: string | null } | undefined;
      if (row) return { id: row.id, code: row.task_code ?? null };
    }
  } catch {
    // 兼容精简测试库或无 tasks 表环境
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
}

function parseCdprPayload(rawText: string): CdprParsedInfo {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { validFormat: false, isCdpr1: false, payloadTaskId: null, payloadTaskCode: null, recommendationCount: 0, summary: '文件内容为空' };
  }
  // 支持 CDPR1: 前缀或标准 JSON 对象
  const isCdpr1Prefix = /^CDPR1\b/i.test(trimmed);
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart < 0) {
    return {
      validFormat: false,
      isCdpr1: isCdpr1Prefix,
      payloadTaskId: null,
      payloadTaskCode: null,
      recommendationCount: 0,
      summary: isCdpr1Prefix ? '检测到 CDPR1 标识，但缺少 JSON 载荷' : '未识别到有效的 CDPR JSON 结构',
    };
  }
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed.slice(jsonStart)) as Record<string, unknown>;
  } catch {
    return { validFormat: false, isCdpr1: isCdpr1Prefix, payloadTaskId: null, payloadTaskCode: null, recommendationCount: 0, summary: 'JSON 解析失败' };
  }
  if (!obj || typeof obj !== 'object') {
    return { validFormat: false, isCdpr1: false, payloadTaskId: null, payloadTaskCode: null, recommendationCount: 0, summary: '载荷不是 JSON 对象' };
  }
  const hasCdprMarker = isCdpr1Prefix
    || String(obj.format || obj.protocol || obj.schema || '').toUpperCase().includes('CDPR')
    || Array.isArray(obj.recommendations)
    || Array.isArray(obj.items);
  const rawTaskId = obj.task_id ?? obj.taskId;
  const payloadTaskId = typeof rawTaskId === 'number' && Number.isInteger(rawTaskId) && rawTaskId > 0
    ? rawTaskId
    : (typeof rawTaskId === 'string' && /^\d+$/.test(rawTaskId) ? Number(rawTaskId) : null);
  const rawCode = obj.task_code ?? obj.taskCode;
  const payloadTaskCode = typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim() : null;
  const recs = Array.isArray(obj.recommendations) ? obj.recommendations : (Array.isArray(obj.items) ? obj.items : []);
  const summary = hasCdprMarker
    ? `识别到 ${recs.length} 条建议条目${payloadTaskCode ? ` · 任务 ${payloadTaskCode}` : ''}`
    : 'JSON 缺少 CDPR 协议标识或建议条目数组';
  return {
    validFormat: hasCdprMarker,
    isCdpr1: isCdpr1Prefix || String(obj.format || obj.protocol || '').toUpperCase() === 'CDPR1',
    payloadTaskId,
    payloadTaskCode,
    recommendationCount: recs.length,
    summary,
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
    const sheet = await readTabularFile(filePath);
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
      };
    }
    const headerIdx = detectHeaderRow(sheet.rows);
    const headers = (sheet.rows[headerIdx] || []).map(h => h.trim()).filter(Boolean);
    const bodyRows = sheet.rows.slice(headerIdx + 1).filter(r => !isBlankRow(r));
    const joinedHeaders = headers.join(' ');
    const hasTimeCol = headers.some(h => TIME_HEADER_RE.test(h) || /timestamp|sampled_at|采样时间|记录时间/i.test(h));
    const numericCols = headers.filter((_, idx) => {
      const vals = bodyRows.slice(0, 30).map(r => r[idx] || '').filter(Boolean);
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

  const headerRowIndex = detectHeaderRow(sheet.rows, input.headerRowIndex);
  const { sections, bodyRowIndexes, footerRowIndexes, noteRowIndexes } = classifySections(sheet.rows, headerRowIndex);
  const rawHeaders = sheet.rows[headerRowIndex] || [];
  let maxCols = rawHeaders.length;
  for (const idx of bodyRowIndexes) {
    if (sheet.rows[idx].length > maxCols) maxCols = sheet.rows[idx].length;
  }

  const columns: SummaryColumnProfile[] = [];
  for (let c = 0; c < maxCols; c++) {
    const header = (rawHeaders[c] || '').trim() || `未命名列_${c + 1}`;
    const bodyValues = bodyRowIndexes.map(rIdx => (sheet.rows[rIdx][c] ?? '').trim());
    columns.push(buildColumnProfile(c, header, bodyValues));
  }

  const qualityWarnings: string[] = [];
  if (headerRowIndex > 0) {
    qualityWarnings.push(`已跳过前导 ${headerRowIndex} 行标题/备注/空行，自动定位第 ${headerRowIndex + 1} 行为表头`);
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
    summary,
  };
}

function ensureSummaryTableSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS summary_table_imports (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      sheet_name TEXT,
      process_code TEXT,
      batch_name TEXT,
      header_row_index INTEGER NOT NULL DEFAULT 0,
      imported_rows INTEGER NOT NULL DEFAULT 0,
      input_columns_json TEXT NOT NULL,
      outcome_columns_json TEXT NOT NULL,
      ignored_columns_json TEXT NOT NULL,
      warnings_json TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS summary_table_import_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      row_index INTEGER NOT NULL,
      inputs_json TEXT NOT NULL,
      outcomes_json TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES summary_table_imports(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_summary_table_import_rows_batch
      ON summary_table_import_rows(batch_id);
  `);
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
  ensureSummaryTableSchema(db);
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
        const num = parseFiniteNumber(raw);
        inputs[key] = raw === '' ? null : (num !== null ? num : raw);
      }
      for (const col of outcomeCols) {
        const key = (col.fieldCode || col.header).trim();
        const raw = (row[col.index] ?? '').trim();
        const num = parseFiniteNumber(raw);
        outcomes[key] = raw === '' ? null : (num !== null ? num : raw);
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

function ensureCdprRouteSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cdpr_auto_route_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT NOT NULL,
      task_id INTEGER NOT NULL,
      task_code TEXT,
      matched_by TEXT NOT NULL,
      recommendation_count INTEGER NOT NULL DEFAULT 0,
      is_cdpr1 INTEGER NOT NULL DEFAULT 0,
      routed_by TEXT,
      routed_at TEXT NOT NULL
    );
  `);
}

/** .cdpr 离线结果文件自动识别与受控归位（confirm=false 仅预检；confirm=true 写归位回执）。 */
export function inspectAndRouteCdpr(
  input: { filePath: string; taskId?: number; confirm?: boolean },
  actor?: { id?: number; username?: string },
  deps?: ProfilerDeps,
): CdprAutoRouteResult {
  const { realPath } = assertLocalRegularFile(input.filePath, MAX_CDPR_FILE_BYTES);
  const fileName = path.basename(realPath);
  const text = fs.readFileSync(realPath, 'utf8');
  const parsed = parseCdprPayload(text);
  const db = tryReadDbOrUndefined(deps);

  let matchedTaskId: number | null = null;
  let matchedTaskCode: string | null = null;
  let matchedBy: CdprAutoRouteResult['matchedBy'] = 'none';

  if (typeof input.taskId === 'number' && Number.isInteger(input.taskId) && input.taskId > 0) {
    const found = safeFindTask(db, { id: input.taskId });
    matchedTaskId = found?.id ?? input.taskId;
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

  if (!parsed.validFormat) {
    return {
      filePath: realPath,
      fileName,
      matchedTaskId,
      matchedTaskCode,
      matchedBy,
      validFormat: false,
      committed: false,
      recommendationCount: 0,
      previewSummary: parsed.summary,
      message: `文件格式未通过校验：${parsed.summary}`,
    };
  }

  if (!input.confirm) {
    return {
      filePath: realPath,
      fileName,
      matchedTaskId,
      matchedTaskCode,
      matchedBy,
      validFormat: true,
      committed: false,
      recommendationCount: parsed.recommendationCount,
      previewSummary: parsed.summary,
      message: matchedTaskId
        ? `已匹配到任务 #${matchedTaskId}${matchedTaskCode ? `（${matchedTaskCode}）` : ''}，请确认归位`
        : '未能自动匹配目标任务，请手动指定任务 ID 后归位',
    };
  }

  if (!matchedTaskId) {
    return {
      filePath: realPath,
      fileName,
      matchedTaskId: null,
      matchedTaskCode,
      matchedBy: 'none',
      validFormat: true,
      committed: false,
      recommendationCount: parsed.recommendationCount,
      previewSummary: parsed.summary,
      message: '缺少目标任务 ID，无法完成归位',
    };
  }

  const targetDb = resolveDb(deps);
  ensureCdprRouteSchema(targetDb);
  targetDb.prepare(`
    INSERT INTO cdpr_auto_route_receipts (
      file_name, task_id, task_code, matched_by, recommendation_count, is_cdpr1, routed_by, routed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fileName,
    matchedTaskId,
    matchedTaskCode,
    matchedBy,
    parsed.recommendationCount,
    parsed.isCdpr1 ? 1 : 0,
    actor?.username ?? 'system',
    new Date().toISOString(),
  );

  const note = parsed.isCdpr1
    ? '已登记 CDPR1 归位回执；正式强签名建议入账请在任务详情中通过离线导入核验完成。'
    : '已登记归位回执（草稿/非强签名包不会直接覆盖正式建议表）。';

  return {
    filePath: realPath,
    fileName,
    matchedTaskId,
    matchedTaskCode,
    matchedBy,
    validFormat: true,
    committed: true,
    recommendationCount: parsed.recommendationCount,
    previewSummary: parsed.summary,
    message: `已归位到任务 #${matchedTaskId}。${note}`,
  };
}
