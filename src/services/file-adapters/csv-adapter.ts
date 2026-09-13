/**
 * V6.0 G1 · CSV 适配器（本地文件，零网络）
 *
 * 差异点：整文件读入内存后剥 BOM、按 CRLF/LF/CR 切行、逗号 CSV 语法解析；
 * 表头恒为第 0 行（机器导出无前置说明行）。
 */

import * as path from 'path';
import {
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
  DEFAULT_IMPORT_MAX_ROWS,
  parseCsvText,
  readFileWithSha,
  decodeTextBuffer,
  validateTableSchema,
} from './shared';

export class CsvFileAdapter implements FileAdapter {
  readonly kind = 'csv' as const;
  readonly extensions = ['.csv', '.txt'] as const;

  supports(filePath: string): boolean {
    return (this.extensions as readonly string[]).includes(path.extname(filePath).toLowerCase());
  }

  async parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile> {
    const requestedRows = parseInt(String(options?.maxRows ?? DEFAULT_IMPORT_MAX_ROWS), 10);
    const maxRows = requestedRows > 0 ? Math.min(requestedRows, DEFAULT_IMPORT_MAX_ROWS) : DEFAULT_IMPORT_MAX_ROWS;
    const { buffer, sha256 } = readFileWithSha(filePath);
    // J15：不硬解 UTF-8。国内 DCS 导出多为 GBK，硬解会把中文位号变成乱码，
    // 一路走到映射阶段才以"未映射"的面目出现，人无从判断是编码问题。
    const decoded = decodeTextBuffer(buffer);
    const text = decoded.text;
    const { rows, truncated } = parseCsvText(text, maxRows);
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
      totalRowsHint: truncated ? null : rows.length,
      truncated,
      // J15：把实际采用的编码回报出去——换了编码必须让人知道并能核对，不静默。
      encoding: decoded.encoding,
      encodingLossy: decoded.lossy,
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

export const csvFileAdapter = new CsvFileAdapter();
