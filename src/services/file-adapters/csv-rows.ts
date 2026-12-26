/** One bounded CSV row iterator shared by preview evidence and committed import. */
import * as fs from 'fs';
import type { CellValue } from './types';
import {
  DEFAULT_IMPORT_MAX_CELL_CHARS,
  DEFAULT_IMPORT_MAX_COLUMNS,
  detectCsvDelimiter,
  type CsvDelimiter,
} from './shared';
function fail(code:string,message:string):never {throw Object.assign(new Error(message),{errorCode:code});}
const cellText=(value:unknown)=>String(value??'').trim();

export async function* csvRows(
  filePath: string,
  encoding: 'utf8' | 'gbk',
  delimiter?: CsvDelimiter,
): AsyncGenerator<CellValue[]> {
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let pendingQuote = false;
  let pendingCr = false;
  let firstCell = true;
  let resolvedDelimiter: CsvDelimiter | null = delimiter ?? null;
  let sniffBuffer = '';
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
  const consumeChunk = function* (chunk: string, activeDelimiter: CsvDelimiter): Generator<CellValue[]> {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (pendingCr) {
        pendingCr = false;
        if (ch === '\n') continue;
      }
      if (pendingQuote) {
        pendingQuote = false;
        if (ch === '"') {
          cell += '"';
          if (cell.length > DEFAULT_IMPORT_MAX_CELL_CHARS) fail('CELL_TOO_LARGE', 'CSV 单元格超过安全长度上限');
          continue;
        }
        inQuotes = false;
      }
      if (inQuotes) {
        if (ch === '"') {
          if (i === chunk.length - 1) {
            pendingQuote = true;
          } else if (chunk[i + 1] === '"') {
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
      } else if (ch === activeDelimiter) {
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
  };
  // V6.9 F1：按读法判定的编码流式解码（此前写死 UTF-8，GBK 中文表头在这里变成乱码、映射覆盖率 0）。
  // 开头窗口判出的编码在文件后部解不干净时如实拦下，不把乱码写进库。
  const decoder = new TextDecoder(encoding === 'gbk' ? 'gb18030' : 'utf-8');
  const decodeChecked = (bytes: Buffer | undefined, final: boolean): string => {
    const text = final ? decoder.decode() : decoder.decode(bytes, { stream: true });
    if (text.includes('\uFFFD')) {
      fail('IMPORT_ENCODING_INCONSISTENT', `文件后部有无法按 ${encoding === 'gbk' ? 'GBK' : 'UTF-8'} 解码的字节（与文件开头的编码不一致），请另存为「CSV UTF-8」后重试`);
    }
    return text;
  };
  const chunks = (async function* (): AsyncGenerator<string> {
    for await (const raw of fs.createReadStream(filePath, { highWaterMark: 64 * 1024 })) yield decodeChecked(raw as Buffer, false);
    yield decodeChecked(undefined, true);
  })();
  for await (const chunk of chunks) {
    if (resolvedDelimiter === null) {
      sniffBuffer += chunk;
      const lineBreaks = (sniffBuffer.match(/\r\n|\r|\n/g) || []).length;
      if (lineBreaks < 5 && sniffBuffer.length < 64 * 1024) continue;
      resolvedDelimiter = detectCsvDelimiter(sniffBuffer);
      const pending = sniffBuffer;
      sniffBuffer = '';
      yield* consumeChunk(pending, resolvedDelimiter);
      continue;
    }
    yield* consumeChunk(chunk, resolvedDelimiter);
  }
  if (resolvedDelimiter === null) {
    resolvedDelimiter = detectCsvDelimiter(sniffBuffer);
    if (sniffBuffer) yield* consumeChunk(sniffBuffer, resolvedDelimiter);
  }
  if (pendingQuote) inQuotes = false;
  if (inQuotes) fail('CSV_UNCLOSED_QUOTE', 'CSV 文件存在未闭合双引号');
  if (cell.length > 0 || row.length > 0) {
    const completed = takeRow();
    if (completed) yield completed;
  }
}

