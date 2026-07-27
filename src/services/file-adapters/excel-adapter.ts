/**
 * V6.0 G1 · Excel 适配器（本地文件，零网络）
 *
 * 差异点：
 *  ① 用仓内既有 SheetJS（package.json 依赖 xlsx@0.18）在主进程本地解析——
 *     不再依赖 ML 服务 openpyxl，导入链路彻底离线可用（ml_server 离线也能导 xlsx）。
 *  ② cellDates 打开，日期单元格取 Date 对象，避免 Excel 序列号被当成数字。
 *  ③ 交接模板包/化验导出有「标题行 + 登记行 + 说明行」前缀，故表头行需自动定位
 *     （detectHeaderRow），CSV/JSON 不需要。
 */

import * as path from 'path';
import * as XLSX from 'xlsx';
const AdmZip = require('adm-zip') as new(buffer: Buffer) => {
  getEntries(): Array<{ entryName: string; header: { size: number; compressedSize: number } }>;
};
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
  detectHeaderRow,
  extractTimeRangeOf,
  mapTableFields,
  normalizeTimestamp,
  DEFAULT_IMPORT_MAX_COLUMNS,
  DEFAULT_IMPORT_MAX_CELL_CHARS,
  DEFAULT_IMPORT_MAX_ROWS,
  readFileWithSha,
  validateTableSchema,
} from './shared';

export class ExcelFileAdapter implements FileAdapter {
  readonly kind = 'excel' as const;
  readonly extensions = ['.xlsx', '.xlsm', '.xls'] as const;

  supports(filePath: string): boolean {
    return (this.extensions as readonly string[]).includes(path.extname(filePath).toLowerCase());
  }

  async parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile> {
    const requestedRows = parseInt(String(options?.maxRows ?? DEFAULT_IMPORT_MAX_ROWS), 10);
    const maxRows = requestedRows > 0 ? Math.min(requestedRows, DEFAULT_IMPORT_MAX_ROWS) : DEFAULT_IMPORT_MAX_ROWS;
    const { buffer, sha256 } = readFileWithSha(filePath);
    this.assertArchiveBudget(buffer);
    let book: XLSX.WorkBook;
    try {
      book = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    } catch (e) {
      throw new FileAdapterError('EXCEL_PARSE_FAILED', `Excel 解析失败：${(e as Error).message}`);
    }
    const sheetName = this.resolveSheetName(book, options?.sheet);
    const ws = book.Sheets[sheetName];
    if (!ws) throw new FileAdapterError('EXCEL_SHEET_NOT_FOUND', `工作表不存在：${String(options?.sheet ?? sheetName)}`);

    const sheetRange = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
    const hintedRows = sheetRange ? sheetRange.e.r - sheetRange.s.r + 1 : 0;
    const hintedColumns = sheetRange ? sheetRange.e.c - sheetRange.s.c + 1 : 0;
    if (hintedColumns > DEFAULT_IMPORT_MAX_COLUMNS) {
      throw new FileAdapterError('EXCEL_TOO_MANY_COLUMNS', `Excel 工作表列数 ${hintedColumns} 超过安全上限 ${DEFAULT_IMPORT_MAX_COLUMNS}`);
    }
    if (hintedRows * Math.max(1, hintedColumns) > 2_000_000) {
      throw new FileAdapterError('EXCEL_TOO_MANY_CELLS', 'Excel 工作表单元格范围超过 200 万安全上限');
    }
    const boundedRange = sheetRange
      ? { s: sheetRange.s, e: { r: Math.min(sheetRange.e.r, sheetRange.s.r + maxRows - 1), c: sheetRange.e.c } }
      : undefined;
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1, defval: null, blankrows: false, raw: true, ...(boundedRange ? { range: boundedRange } : {}),
    });
    const all: CellValue[][] = raw.map(r => (Array.isArray(r) ? r.map(c => normalizeCell(c)) : []));
    const totalRowsHint = hintedRows || all.length;
    const truncated = totalRowsHint > maxRows;
    const rows = all;

    const headerRowIndex = detectHeaderRow(rows);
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
      sheetName,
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

  private resolveSheetName(book: XLSX.WorkBook, sheet?: string | number): string {
    const names = book.SheetNames || [];
    if (names.length === 0) throw new FileAdapterError('EXCEL_NO_SHEET', 'Excel 文件不含任何工作表');
    if (sheet == null) return names[0];
    if (typeof sheet === 'number') {
      const idx = parseInt(String(sheet), 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= names.length) {
        throw new FileAdapterError('EXCEL_SHEET_NOT_FOUND', `工作表序号越界：${sheet}（共 ${names.length} 张）`);
      }
      return names[idx];
    }
    const name = String(sheet).trim();
    if (!names.includes(name)) {
      throw new FileAdapterError('EXCEL_SHEET_NOT_FOUND', `工作表不存在：${name}（可选：${names.join('、')}）`);
    }
    return name;
  }

  private assertArchiveBudget(buffer: Buffer): void {
    if (buffer.subarray(0, 2).toString('binary') !== 'PK') return; // legacy .xls is not a ZIP container
    let entries: Array<{ entryName: string; header: { size: number; compressedSize: number } }>;
    try {
      entries = new AdmZip(buffer).getEntries();
    } catch (e) {
      throw new FileAdapterError('EXCEL_ARCHIVE_INVALID', `Excel 压缩容器无法读取：${(e as Error).message}`);
    }
    if (entries.length > 2_000) throw new FileAdapterError('EXCEL_ARCHIVE_TOO_MANY_ENTRIES', 'Excel 压缩条目超过 2000 个安全上限');
    let expanded = 0;
    let compressed = 0;
    for (const entry of entries) {
      expanded += Number(entry.header.size) || 0;
      compressed += Number(entry.header.compressedSize) || 0;
      if (expanded > 100 * 1024 * 1024) throw new FileAdapterError('EXCEL_EXPANDED_TOO_LARGE', 'Excel 解压后体积超过 100MB 安全上限');
    }
    if (compressed > 0 && expanded / compressed > 100) {
      throw new FileAdapterError('EXCEL_COMPRESSION_RATIO_EXCEEDED', 'Excel 压缩展开比超过 100 倍安全上限');
    }
  }
}

/** Excel 单元格归一：Date → 本地 ISO 文本；布尔 → 文本；其余保持 string|number|null。 */
function normalizeCell(c: unknown): CellValue {
  if (c == null) return null;
  if (c instanceof Date) return normalizeTimestamp(c);
  if (typeof c === 'number') return c;
  if (typeof c === 'string') {
    if (c.length > DEFAULT_IMPORT_MAX_CELL_CHARS) throw new FileAdapterError('CELL_TOO_LARGE', 'Excel 单元格超过安全长度上限');
    return c;
  }
  if (typeof c === 'boolean') return c ? 'TRUE' : 'FALSE';
  return String(c);
}

export const excelFileAdapter = new ExcelFileAdapter();
