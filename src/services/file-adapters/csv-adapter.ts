/**
 * V6.0 G1 · CSV 适配器（本地文件，零网络）
 *
 * 差异点：整文件读入内存后剥 BOM、按 CRLF/LF/CR 切行、逗号 CSV 语法解析；
 * 表头恒为第 0 行（机器导出无前置说明行）。
 */

import * as path from 'path';
import {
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
  parseCsvLine,
  readFileWithSha,
  validateTableSchema,
} from './shared';

export class CsvFileAdapter implements FileAdapter {
  readonly kind = 'csv' as const;
  readonly extensions = ['.csv', '.txt'] as const;

  supports(filePath: string): boolean {
    return (this.extensions as readonly string[]).includes(path.extname(filePath).toLowerCase());
  }

  async parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile> {
    const maxRows = options?.maxRows ?? 0;
    const { buffer, sha256 } = readFileWithSha(filePath);
    let text = buffer.toString('utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const lines = text.split(/\r\n|\n|\r/);
    const rows: CellValue[][] = [];
    let truncated = false;
    for (const line of lines) {
      if (!line.trim()) continue;
      if (maxRows > 0 && rows.length >= maxRows) { truncated = true; break; }
      rows.push(parseCsvLine(line));
    }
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
