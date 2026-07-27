/**
 * V6.0 G1 · JSON 适配器（本地文件，零网络）
 *
 * 差异点：JSON 无天然表结构，故 parseLocalFile 负责把三种常见离线导出形态
 * 归一成与 CSV/Excel 相同的 AOA：
 *   ① 顶层数组的对象列表   [{时间戳:…, TIC-1101:…}, …]           → 键并集作表头
 *   ② 顶层数组的数组列表   [["时间戳","TIC-1101"], ["…",1.2]]     → 首行即表头
 *   ③ 包裹对象             {rows|data|samples|records: <①或②>}   → 取该键
 *      另支持 {header:[…], rows:[[…]]} 显式表头形态。
 * 表头恒为第 0 行（归一后不存在说明行）。
 */

import * as path from 'path';
import {
  FileAdapterError,
  type CellValue,
  type FileAdapter,
  type ImportedQuality,
  type MapFieldsOptions,
  type MappedResult,
  type ParseOptions,
  type ParsedFile,
  type SchemaSpec,
  type SchemaValidation,
  type TagMappingEntry,
  type TimeRange,
} from './types';
import {
  buildHeaderMeta,
  computeImportedQuality,
  extractTimeRangeOf,
  mapTableFields,
  DEFAULT_IMPORT_MAX_CELL_CHARS,
  DEFAULT_IMPORT_MAX_COLUMNS,
  DEFAULT_IMPORT_MAX_ROWS,
  readFileWithSha,
  validateTableSchema,
} from './shared';

const ROW_KEYS = ['rows', 'data', 'samples', 'records', 'items'] as const;

export class JsonFileAdapter implements FileAdapter {
  readonly kind = 'json' as const;
  readonly extensions = ['.json'] as const;

  supports(filePath: string): boolean {
    return (this.extensions as readonly string[]).includes(path.extname(filePath).toLowerCase());
  }

  async parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile> {
    const requestedRows = parseInt(String(options?.maxRows ?? DEFAULT_IMPORT_MAX_ROWS), 10);
    const maxRows = requestedRows > 0 ? Math.min(requestedRows, DEFAULT_IMPORT_MAX_ROWS) : DEFAULT_IMPORT_MAX_ROWS;
    const { buffer, sha256 } = readFileWithSha(filePath);
    let doc: unknown;
    try {
      let text = buffer.toString('utf8');
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      doc = JSON.parse(text);
    } catch (e) {
      throw new FileAdapterError('JSON_PARSE_FAILED', `JSON 解析失败：${(e as Error).message}`);
    }
    assertJsonBudget(doc);

    const converted = toAoa(doc, maxRows);
    const totalRowsHint = converted.totalRowsHint;
    const truncated = totalRowsHint > maxRows;
    const rows = converted.rows;
    const headerRowIndex = 0;
    const { header, dataRowCount } = buildHeaderMeta(rows, headerRowIndex);
    return {
      kind: this.kind,
      filePath,
      fileName: path.basename(filePath),
      sha256,
      rows,
      headerRowIndex,
      header,
      dataRowCount,
      totalRowsHint,
      truncated,
      sheetName: null,
    };
  }

  validateSchema(parsed: ParsedFile, spec?: SchemaSpec): SchemaValidation {
    return validateTableSchema(parsed, spec);
  }

  mapFields(parsed: ParsedFile, mappings: Map<string, TagMappingEntry>, options: MapFieldsOptions): MappedResult {
    return mapTableFields(parsed, mappings, options);
  }

  extractTimeRange(mapped: MappedResult): TimeRange {
    return extractTimeRangeOf(mapped);
  }

  getImportedQuality(mapped: MappedResult): ImportedQuality {
    return computeImportedQuality(mapped);
  }
}

/** 归一为 AOA（首行表头）。形态不可识别时阻断式报错，不做"尽力而为"猜测。 */
function toAoa(doc: unknown, maxRows: number): { rows: CellValue[][]; totalRowsHint: number } {
  let list: unknown = doc;
  let explicitHeader: string[] | null = null;

  if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
    const obj = doc as Record<string, unknown>;
    if (Array.isArray(obj.header) && Array.isArray(obj.rows)) {
      explicitHeader = obj.header.map(h => String(h ?? '').trim());
      list = obj.rows;
    } else {
      const key = ROW_KEYS.find(k => Array.isArray(obj[k]));
      if (!key) {
        throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED',
          `JSON 结构不受支持：顶层对象需含 ${ROW_KEYS.join(' / ')} 之一的数组，或 {header, rows}`);
      }
      list = obj[key];
    }
  }

  if (!Array.isArray(list)) {
    throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED', 'JSON 结构不受支持：顶层应为数组或含行数组的对象');
  }
  if (list.length === 0) {
    const rows = explicitHeader ? [explicitHeader] : [];
    return { rows, totalRowsHint: rows.length };
  }
  const totalRowsHint = list.length + (explicitHeader ? 1 : 0);
  const maxDataRows = Math.max(0, maxRows - (explicitHeader ? 1 : 0));
  const boundedList = list.slice(0, maxDataRows);

  if (explicitHeader) {
    if (explicitHeader.length > DEFAULT_IMPORT_MAX_COLUMNS) throw new FileAdapterError('TOO_MANY_COLUMNS', 'JSON 列数超过安全上限');
    const rows: CellValue[][] = [explicitHeader];
    for (const r of boundedList) {
      if (!Array.isArray(r)) throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED', '{header, rows} 形态下 rows 每项必须是数组');
      if (r.length > DEFAULT_IMPORT_MAX_COLUMNS) throw new FileAdapterError('TOO_MANY_COLUMNS', 'JSON 行列数超过安全上限');
      rows.push(r.map(atom));
    }
    return { rows, totalRowsHint };
  }

  if (Array.isArray(list[0])) {
    const rows = (boundedList as unknown[][]).map(r => {
      if (r.length > DEFAULT_IMPORT_MAX_COLUMNS) throw new FileAdapterError('TOO_MANY_COLUMNS', 'JSON 行列数超过安全上限');
      return r.map(atom);
    });
    return { rows, totalRowsHint };
  }

  if (list[0] && typeof list[0] === 'object') {
    // 键并集（首见顺序），保证列位置稳定
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const rec of boundedList as Record<string, unknown>[]) {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED', '对象数组形态下每项必须是对象');
      }
      for (const k of Object.keys(rec)) if (!seen.has(k)) { seen.add(k); keys.push(k); }
      if (keys.length > DEFAULT_IMPORT_MAX_COLUMNS) throw new FileAdapterError('TOO_MANY_COLUMNS', 'JSON 对象字段数超过安全上限');
    }
    const rows: CellValue[][] = [keys.slice()];
    for (const rec of boundedList as Record<string, unknown>[]) {
      rows.push(keys.map(k => atom(rec[k])));
    }
    return { rows, totalRowsHint };
  }

  throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED', 'JSON 结构不受支持：行元素既非数组也非对象');
}

function atom(v: unknown): CellValue {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (v.length > DEFAULT_IMPORT_MAX_CELL_CHARS) throw new FileAdapterError('CELL_TOO_LARGE', 'JSON 单元格超过安全长度上限');
    return v;
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

function assertJsonBudget(root: unknown): void {
  let keys = 0;
  const visit = (value: unknown, depth: number): void => {
    if (depth > 16) throw new FileAdapterError('JSON_TOO_DEEP', 'JSON 嵌套深度超过 16 层安全上限');
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      if (value.length > DEFAULT_IMPORT_MAX_ROWS + 1) {
        // 顶层超额由 maxRows 截断；深层巨型数组没有表格语义，直接阻断。
        if (depth > 0) throw new FileAdapterError('JSON_ARRAY_TOO_LARGE', 'JSON 嵌套数组超过安全元素上限');
      }
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        throw new FileAdapterError('JSON_DANGEROUS_KEY', `JSON 包含禁止键：${key}`);
      }
      keys++;
      if (keys > 1_000_000) throw new FileAdapterError('JSON_TOO_MANY_KEYS', 'JSON 键数量超过安全上限');
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
}

export const jsonFileAdapter = new JsonFileAdapter();
