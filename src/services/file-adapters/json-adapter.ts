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
    const maxRows = options?.maxRows ?? 0;
    const { buffer, sha256 } = readFileWithSha(filePath);
    let doc: unknown;
    try {
      let text = buffer.toString('utf8');
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      doc = JSON.parse(text);
    } catch (e) {
      throw new FileAdapterError('JSON_PARSE_FAILED', `JSON 解析失败：${(e as Error).message}`);
    }

    const all = toAoa(doc);
    const totalRowsHint = all.length;
    const truncated = maxRows > 0 && all.length > maxRows;
    const rows = truncated ? all.slice(0, maxRows) : all;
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
function toAoa(doc: unknown): CellValue[][] {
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
  if (list.length === 0) return explicitHeader ? [explicitHeader] : [];

  if (explicitHeader) {
    const rows: CellValue[][] = [explicitHeader];
    for (const r of list) {
      if (!Array.isArray(r)) throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED', '{header, rows} 形态下 rows 每项必须是数组');
      rows.push(r.map(atom));
    }
    return rows;
  }

  if (Array.isArray(list[0])) {
    return (list as unknown[][]).map(r => r.map(atom));
  }

  if (list[0] && typeof list[0] === 'object') {
    // 键并集（首见顺序），保证列位置稳定
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const rec of list as Record<string, unknown>[]) {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED', '对象数组形态下每项必须是对象');
      }
      for (const k of Object.keys(rec)) if (!seen.has(k)) { seen.add(k); keys.push(k); }
    }
    const rows: CellValue[][] = [keys.slice()];
    for (const rec of list as Record<string, unknown>[]) {
      rows.push(keys.map(k => atom(rec[k])));
    }
    return rows;
  }

  throw new FileAdapterError('JSON_SHAPE_UNSUPPORTED', 'JSON 结构不受支持：行元素既非数组也非对象');
}

function atom(v: unknown): CellValue {
  if (v == null) return null;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

export const jsonFileAdapter = new JsonFileAdapter();
