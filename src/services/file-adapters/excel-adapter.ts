/**
 * V6.0 G1 · Excel 适配器（本地文件，零网络）
 *
 * 差异点：
 *  ① 用仓内既有 SheetJS（package.json 依赖 xlsx@0.18）在主进程本地解析——
 *     不再依赖 ML 服务 openpyxl，导入链路彻底离线可用（ml_server 离线也能导 xlsx）。
 *  ② cellDates 打开，日期单元格取 Date 对象，避免 Excel 序列号被当成数字。
 *  ③ 交接模板包/化验导出有「标题行 + 登记行 + 说明行」前缀，故表头行需自动定位
 *     （locateHeaderRow），与 CSV 共用同一个表头判定。
 */

import * as path from 'path';
import { safeXlsxIngestionService } from '../safe-xlsx-ingestion-service';
import { locateHeaderRow } from './read-recipe';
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
  normalizeTimestamp,
  DEFAULT_IMPORT_MAX_COLUMNS,
  DEFAULT_IMPORT_MAX_CELL_CHARS,
  DEFAULT_IMPORT_MAX_ROWS,
  validateTableSchema,
} from './shared';

export class ExcelFileAdapter implements FileAdapter {
  readonly kind = 'excel' as const;
  readonly extensions = ['.xlsx'] as const;

  supports(filePath: string): boolean {
    return (this.extensions as readonly string[]).includes(path.extname(filePath).toLowerCase());
  }

  async parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile> {
    const requestedRows = parseInt(String(options?.maxRows ?? DEFAULT_IMPORT_MAX_ROWS), 10);
    const maxRows = requestedRows > 0 ? Math.min(requestedRows, DEFAULT_IMPORT_MAX_ROWS) : DEFAULT_IMPORT_MAX_ROWS;
    const result = await safeXlsxIngestionService.parseFile(filePath, {
      sheet: options?.sheet,
      maxRows,
      maxColumns: DEFAULT_IMPORT_MAX_COLUMNS,
      maxCells: 2_000_000,
      maxCellChars: DEFAULT_IMPORT_MAX_CELL_CHARS,
      allowTruncatedRows: true,
    });
    const selected = result.sheets[0];
    if (!selected) throw new FileAdapterError('EXCEL_SHEET_NOT_FOUND', 'Excel 工作表不存在');
    const rows: CellValue[][] = selected.rows.map(row => row.map(normalizeCell));
    const totalRowsHint = selected.totalRowsHint;
    const truncated = selected.truncated;
    const sheetName = selected.name;

    const headerRowIndex = locateHeaderRow(rows);
    const { header, dataRowCount } = buildHeaderMeta(rows, headerRowIndex);
    return {
      kind: this.kind,
      filePath,
      fileName: path.basename(filePath),
      sha256: result.sha256,
      rows,
      headerRowIndex,
      header,
      dataRowCount,
      totalRowsHint,
      truncated,
      sheetName,
      sheetNames: result.allSheetNames,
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
