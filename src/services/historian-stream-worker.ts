import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { parentPort, workerData } from 'worker_threads';
import {
  resolveAdapter,
  type CellValue,
  type FileAdapterKind,
  type ParsedFile,
  type TableLayout,
  type TagMappingEntry,
} from './file-adapters';
import {
  DEFAULT_IMPORT_MAX_BYTES,
  DEFAULT_IMPORT_MAX_CELL_CHARS,
  DEFAULT_IMPORT_MAX_COLUMNS,
  normalizeTimestamp,
  parseStrictFiniteNumber,
} from './file-adapters/shared';

interface Input {
  filePath: string;
  adapterKind?: FileAdapterKind;
  sheet?: string | number;
  layout: TableLayout;
  maxDataRows: number;
  chunkReadings: number;
  mappings: Array<[string, TagMappingEntry]>;
}

interface Metadata {
  kind: FileAdapterKind;
  fileName: string;
  sha256: string;
  dataRowCount: number;
  totalRowsHint: number | null;
  header: string[];
  headerRowIndex: number;
  sheetName: string | null;
}

interface IndexedRow {
  rowIndex: number;
  row: CellValue[];
}

const input = workerData as Input;

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { errorCode: code });
}

function cellText(value: unknown): string {
  return String(value ?? '').trim();
}

function safeRegularFile(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) fail('FILE_NOT_FOUND', `文件不存在: ${filePath}`);
  const link = fs.lstatSync(resolved);
  if (link.isSymbolicLink()) fail('FILE_SYMLINK_FORBIDDEN', '不允许通过符号链接导入文件');
  const real = fs.realpathSync(resolved);
  const stat = fs.statSync(real);
  if (!stat.isFile()) fail('FILE_TYPE_INVALID', '只允许导入普通文件');
  if (!Number.isSafeInteger(stat.size) || stat.size <= 0 || stat.size > DEFAULT_IMPORT_MAX_BYTES) {
    fail('FILE_TOO_LARGE', `文件必须大于 0 且不超过 ${DEFAULT_IMPORT_MAX_BYTES} 字节`);
  }
  return real;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * CSV 正式导入解析器：按字符状态机消费 ReadStream，支持引号内换行，内存上界为
 * “一个物理读块 + 一个单元格 + 一行”。第一遍只计数/取表头，第二遍才映射写入，
 * 因此越过 50 万行时不会先产生任何 staging 事实。
 */
async function* csvRows(filePath: string): AsyncGenerator<CellValue[]> {
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let pendingCr = false;
  let firstCell = true;
  const pushCell = (): void => {
    if (cell.length > DEFAULT_IMPORT_MAX_CELL_CHARS) fail('CELL_TOO_LARGE', 'CSV 单元格超过安全长度上限');
    if (firstCell && cell.charCodeAt(0) === 0xFEFF) cell = cell.slice(1);
    firstCell = false;
    row.push(cell);
    cell = '';
    if (row.length > DEFAULT_IMPORT_MAX_COLUMNS) fail('TOO_MANY_COLUMNS', 'CSV 列数超过安全上限');
  };
  const takeRow = (): CellValue[] | null => {
    pushCell();
    const completed = row;
    row = [];
    return completed.some(value => cellText(value) !== '') ? completed : null;
  };
  for await (const rawChunk of fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 64 * 1024 })) {
    const chunk = String(rawChunk);
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (pendingCr) {
        pendingCr = false;
        if (ch === '\n') continue;
      }
      if (inQuotes) {
        if (ch === '"') {
          if (chunk[i + 1] === '"') {
            cell += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        if (cell.length !== 0) fail('CSV_QUOTE_INVALID', 'CSV 双引号必须位于字段起始处');
        inQuotes = true;
      } else if (ch === ',') {
        pushCell();
      } else if (ch === '\r' || ch === '\n') {
        const completed = takeRow();
        if (completed) yield completed;
        if (ch === '\r') pendingCr = true;
      } else {
        cell += ch;
      }
      if (cell.length > DEFAULT_IMPORT_MAX_CELL_CHARS) fail('CELL_TOO_LARGE', 'CSV 单元格超过安全长度上限');
    }
  }
  if (inQuotes) fail('CSV_UNCLOSED_QUOTE', 'CSV 文件存在未闭合双引号');
  if (cell.length > 0 || row.length > 0) {
    const completed = takeRow();
    if (completed) yield completed;
  }
}

async function csvSource(): Promise<{ metadata: Metadata; rows: AsyncIterable<IndexedRow>; tagColumns: Array<{ col: number; tag: string }> }> {
  const realPath = safeRegularFile(input.filePath);
  let header: string[] | null = null;
  let rowCount = 0;
  for await (const row of csvRows(realPath)) {
    if (!header) header = row.map(cellText);
    else {
      rowCount++;
      if (rowCount > input.maxDataRows) {
        fail('IMPORT_ROW_LIMIT', `数据行数超过单文件上限 ${input.maxDataRows.toLocaleString()} 行，请分多个文件导出后导入`);
      }
    }
  }
  if (!header || rowCount < 1) fail('IMPORT_EMPTY', '文件不含任何数据行');
  const tagColumns = input.layout === 'wide'
    ? header.slice(1).map((tag, index) => ({ col: index + 1, tag })).filter(item => item.tag)
    : [];
  if (input.layout === 'wide' && tagColumns.length === 0) {
    fail('IMPORT_SCHEMA_INVALID', '宽表布局下未在表头找到任何位号列（第一列应为时间戳，其余列为位号）');
  }
  const rows = (async function* (): AsyncGenerator<IndexedRow> {
    let rowIndex = 0;
    for await (const row of csvRows(realPath)) {
      if (rowIndex++ === 0) continue;
      yield { rowIndex: rowIndex - 1, row };
    }
  })();
  return {
    metadata: {
      kind: 'csv',
      fileName: path.basename(realPath),
      sha256: await sha256File(realPath),
      dataRowCount: rowCount,
      totalRowsHint: rowCount + 1,
      header,
      headerRowIndex: 0,
      sheetName: null,
    },
    rows,
    tagColumns,
  };
}

/**
 * Excel/JSON 保持格式适配器唯一入口，但主进程不接收 full AOA；工作线程资源硬限
 * 192 MiB，适配器文件/解压/单元格预算继续生效。逐点映射和跨线程传输仍严格分块。
 * CSV（规模基线主路径）使用上面的真正流式解析器，不经过 ParsedFile 物化。
 */
async function boundedAdapterSource(): Promise<{ metadata: Metadata; rows: AsyncIterable<IndexedRow>; tagColumns: Array<{ col: number; tag: string }> }> {
  const adapter = resolveAdapter(input.filePath, input.adapterKind);
  const parsed: ParsedFile = await adapter.parseLocalFile(input.filePath, {
    maxRows: input.maxDataRows + 2,
    sheet: input.sheet,
  });
  if (parsed.dataRowCount < 1) fail('IMPORT_EMPTY', '文件不含任何数据行');
  if (parsed.dataRowCount > input.maxDataRows || parsed.truncated) {
    fail('IMPORT_ROW_LIMIT', `数据行数超过单文件上限 ${input.maxDataRows.toLocaleString()} 行，请分多个文件导出后导入`);
  }
  const validation = adapter.validateSchema(parsed, { layout: input.layout });
  if (!validation.ok) fail('IMPORT_SCHEMA_INVALID', validation.errors.join('；'));
  const rows = (async function* (): AsyncGenerator<IndexedRow> {
    let start = parsed.headerRowIndex + 1;
    if (input.layout === 'long' && normalizeTimestamp(parsed.rows[parsed.headerRowIndex]?.[0]) != null) {
      start = parsed.headerRowIndex;
    }
    for (let rowIndex = start; rowIndex < parsed.rows.length; rowIndex++) {
      yield { rowIndex, row: parsed.rows[rowIndex] };
    }
  })();
  return {
    metadata: {
      kind: parsed.kind,
      fileName: parsed.fileName,
      sha256: parsed.sha256,
      dataRowCount: parsed.dataRowCount,
      totalRowsHint: parsed.totalRowsHint,
      header: parsed.header,
      headerRowIndex: parsed.headerRowIndex,
      sheetName: parsed.sheetName,
    },
    rows,
    tagColumns: validation.tagColumns,
  };
}

async function run(): Promise<void> {
  const forcedKind = input.adapterKind || (
    ['.csv', '.txt'].includes(path.extname(input.filePath).toLowerCase()) ? 'csv' : undefined
  );
  const source = forcedKind === 'csv' ? await csvSource() : await boundedAdapterSource();
  parentPort?.postMessage({ type: 'metadata', metadata: source.metadata });

  const mappings = new Map(input.mappings);
  const samples: Array<{ tag: string; fieldCode: string; sampledAt: string; value: number }> = [];
  const unmapped: Array<{ tag: string; sampledAt: string; value: number }> = [];
  const unmappedTagCounts = new Map<string, number>();
  const lineageFields = new Map<string, { fieldCode: string; tag: string; firstTimestamp: string }>();
  const usedTags = new Set<string>();
  const badRowExamples: string[] = [];
  let badRows = 0;
  let mappedReadings = 0;
  let unmappedReadings = 0;
  let processedRows = 0;
  let timeFrom: string | null = null;
  let timeTo: string | null = null;

  const flush = (): void => {
    if (samples.length === 0 && unmapped.length === 0) return;
    parentPort?.postMessage({
      type: 'chunk',
      samples: samples.splice(0, samples.length),
      unmapped: unmapped.splice(0, unmapped.length),
      processedRows,
    });
  };
  const noteBad = (rowIndex: number, reason: string): void => {
    badRows++;
    if (badRowExamples.length < 20) badRowExamples.push(`第 ${rowIndex + 1} 行: ${reason}`);
  };
  const take = (tag: string, sampledAt: string, value: number): void => {
    const mapping = mappings.get(tag.trim());
    if (mapping) {
      const transformed = value * mapping.scale + mapping.offset;
      samples.push({ tag, fieldCode: mapping.field_code, sampledAt, value: transformed });
      mappedReadings++;
      usedTags.add(tag.trim());
      const prior = lineageFields.get(mapping.field_code);
      if (!prior || sampledAt < prior.firstTimestamp) {
        lineageFields.set(mapping.field_code, { fieldCode: mapping.field_code, tag, firstTimestamp: sampledAt });
      }
      if (timeFrom === null || sampledAt < timeFrom) timeFrom = sampledAt;
      if (timeTo === null || sampledAt > timeTo) timeTo = sampledAt;
    } else {
      unmapped.push({ tag, sampledAt, value });
      unmappedReadings++;
      unmappedTagCounts.set(tag, (unmappedTagCounts.get(tag) || 0) + 1);
    }
    if (samples.length + unmapped.length >= input.chunkReadings) flush();
  };

  for await (const { rowIndex, row } of source.rows) {
    const sampledAt = normalizeTimestamp(row[0]);
    if (!sampledAt) {
      noteBad(rowIndex, `时间戳无法解析: "${cellText(row[0]).slice(0, 30)}"`);
      processedRows++;
      continue;
    }
    if (input.layout === 'wide') {
      for (const { col, tag } of source.tagColumns) {
        const raw = row[col];
        if (raw == null || cellText(raw) === '') continue;
        const value = parseStrictFiniteNumber(raw);
        if (value === null) {
          noteBad(rowIndex, `位号 ${tag} 数值无法解析: "${String(raw).slice(0, 20)}"`);
          continue;
        }
        take(tag, sampledAt, value);
      }
    } else {
      const tag = cellText(row[1]);
      if (!tag) noteBad(rowIndex, '位号列为空');
      else {
        const value = parseStrictFiniteNumber(row[2]);
        if (value === null) noteBad(rowIndex, `数值无法解析: "${String(row[2] ?? '').slice(0, 20)}"`);
        else take(tag, sampledAt, value);
      }
    }
    processedRows++;
  }
  flush();
  const totalReadings = mappedReadings + unmappedReadings;
  if (totalReadings === 0) fail('IMPORT_QUALITY_UNASSESSABLE', '文件没有任何可评分的有效读数，已阻断正式导入');
  const round2 = (value: number): number => Math.round(value * 100) / 100;
  const mappingCoverage = round2(mappedReadings / totalReadings);
  const rowValidity = round2(Math.max(0, 1 - badRows / source.metadata.dataRowCount));
  parentPort?.postMessage({
    type: 'complete',
    result: {
      mappedReadings,
      unmappedReadings,
      badRows,
      badRowExamples,
      timeFrom,
      timeTo,
      qualityScore: round2(mappingCoverage * rowValidity),
      mappingCoverage,
      rowValidity,
      unmappedTagCounts: [...unmappedTagCounts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((left, right) => right.count - left.count),
      lineageFields: [...lineageFields.values()],
      usedTags: [...usedTags],
    },
  });
}

void run().catch(error => {
  parentPort?.postMessage({
    type: 'error',
    errorCode: typeof error?.errorCode === 'string' ? error.errorCode : 'HISTORIAN_STREAM_FAILED',
    message: error instanceof Error ? error.message : '历史数据流式解析失败',
  });
});
