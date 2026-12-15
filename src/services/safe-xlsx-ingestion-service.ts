/**
 * P0-B · 不可信 XLSX 的唯一摄入端口。
 *
 * 普通导入：主进程有界读取和 ZIP 元数据预检，受限 Worker 解析；
 * 具名核对：须先有独立宿主回执，ZIP 预检与解析均在该宿主内。旧 XLS/BIFF 永久拒绝。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Worker } from 'worker_threads';
import type { ReviewHost } from './workbook-review-host';
import { REVIEW_BUDGET } from './workbook-review-limits';
import { FileAdapterError, type CellValue } from './file-adapters/types';
import { IMPORT_BUDGET } from './file-adapters/shared';

// adm-zip 0.6.0 修复 GHSA-xcpc-8h2w-3j85；这里只读取中央目录元数据，不在主进程解压 entry。
const AdmZip = require('adm-zip') as new(buffer: Buffer) => {
  getEntries(): Array<{
    entryName: string;
    rawEntryName?: Buffer;
    isDirectory: boolean;
    attr?: number;
    header: { size: number; compressedSize: number };
  }>;
};

export const SAFE_XLSX_DEFAULTS = Object.freeze({
  maxFileBytes: IMPORT_BUDGET.maxWholeFileBytes,
  maxEntries: 2_000,
  maxEntryBytes: 32 * 1024 * 1024,
  maxExpandedBytes: 100 * 1024 * 1024,
  maxCompressionRatio: 100,
  maxRows: 500_001,
  maxColumns: 2_048,
  maxCells: 2_000_000,
  maxCellChars: 65_536,
  maxTotalStringChars: 16 * 1024 * 1024,
  timeoutMs: 12_000,
});

export interface SafeXlsxParseOptions {
  /** 临时核对专用：拒绝不透明单元格，不允许预览截断或静默选错工作表。 */
  review?: 'sheets' | 'detail';
  signal?: AbortSignal;
  /** 仅具名核对调用方可提供主进程宿主及活权限检查，不是对外 IPC 字段。 */
  reviewHost?: ReviewHost;
  check?: () => void;
  maxFileBytes?: number;
  maxRows?: number;
  maxColumns?: number;
  maxCells?: number;
  maxCellChars?: number;
  maxTotalStringChars?: number;
  timeoutMs?: number;
  /** 仅历史数据适配器可显式允许按 maxRows 截断；规则/模板导入默认拒绝部分解析。 */
  allowTruncatedRows?: boolean;
  /** 单工作表选择；缺省时读取第一张。 */
  sheet?: string | number;
  /** 同时读取指定工作表；不存在的名称不报错，便于兼容可选模板页。 */
  sheetNames?: readonly string[];
}

export interface SafeXlsxSheet {
  review?: { firstColumn: number; percentCells: string[] };
  name: string;
  rows: CellValue[][];
  /** 每条 rows 项在原始工作表中的 1-based 行号；空白行不会压缩来源位置。 */
  rowNumbers: number[];
  totalRowsHint: number;
  totalColumnsHint: number;
  truncated: boolean;
}

export interface SafeXlsxResult {
  filePath: string;
  fileName: string;
  sha256: string;
  sheets: SafeXlsxSheet[];
  /** V6.9 F6：工作簿里全部工作表名。 */
  allSheetNames: string[];
  reviewSheetIndexes?: number[];
}

export interface WorkerReply {
  ok: boolean;
  sheets?: SafeXlsxSheet[];
  sheetNames?: string[];
  reviewSheetIndexes?: number[];
  errorCode?: string;
  message?: string;
}

export class SafeXlsxError extends FileAdapterError {
  constructor(errorCode: string, message: string) {
    super(errorCode, message);
    this.name = 'SafeXlsxError';
  }
}

const boundedPositiveInt = (raw: unknown, fallback: number, ceiling: number): number => {
  const parsed = parseInt(String(raw ?? fallback), 10);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, ceiling) : fallback;
};

/**
 * 文件身份比较必须走 `bigint` 形态的 stat。
 *
 * 🔴 用 `fs.Stats`（Number 形态）的 `ino` 比较在 Windows 上会**静默放过换文件攻击**：
 * NTFS 的 File ID 是 `(序列号 << 48) | MFT 记录号`，实测量级 ~9.5e15，**超过
 * `Number.MAX_SAFE_INTEGER`（9007199254740991）**，转成 double 后 ulp 为 2；而先后创建
 * 的两个文件 MFT 记录号往往只差 1，四舍五入落到同一个 double 上。实测 400 组并存文件对
 * 里有 **18 组（4.5%）** 真实 File ID 相差 1、Number 形态却完全相等——此时本函数对
 * **两个不同的文件**返回 true，open 后被替换的文件会被当成同一个文件放行。
 *
 * 这不是理论风险：`test/p0b-safe-xlsx.js` 的竞争夹具在完整 `verify` 中就这样漏过一次
 * （`parseFile()` 根本没抛错），单跑几十轮却复现不了——因为它取决于当时 MFT 分配到的
 * 记录号是否恰好落在同一个 double 桶里。
 *
 * `dev` 在 Windows 上是卷序列号（32 位），本身不会溢出，但一并用 BigInt 比较更省心。
 */
function sameFileIdentity(left: fs.BigIntStats, right: fs.BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

/** Node exposes Windows junctions and symbolic links through lstat().isSymbolicLink(). */
function assertNoLinkOrReparsePathComponents(resolved: string): void {
  const parsed = path.parse(resolved);
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const segment of segments) {
    current = path.join(current, segment);
    const entry = fs.lstatSync(current);
    if (entry.isSymbolicLink()) {
      throw new SafeXlsxError('XLSX_SYMLINK_FORBIDDEN', 'Excel import path must not contain a symbolic link or junction');
    }
  }
}

function readBoundedRegularFile(filePath: string, maxBytes: number): {
  buffer: Buffer;
  realPath: string;
  sha256: string;
} {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new SafeXlsxError('XLSX_FILE_PATH_INVALID', 'Excel 文件路径无效');
  }
  // 本产品的 Excel 摄入契约是“本地文件”；显式 UNC 会触发网络访问，必须在 I/O 前拒绝。
  if (/^(?:\\\\|\/\/)/.test(filePath.trim())) {
    throw new SafeXlsxError('XLSX_NETWORK_PATH_FORBIDDEN', '不允许从 UNC 网络路径导入 Excel 文件');
  }
  const resolved = path.resolve(filePath);
  if (path.extname(resolved).toLowerCase() !== '.xlsx') {
    throw new SafeXlsxError('XLSX_EXTENSION_FORBIDDEN', '仅支持 .xlsx 工作簿；旧 .xls 格式已停用');
  }
  // First fix the handle, then verify both the final path and that handle.
  // O_NOFOLLOW protects the leaf where supported. Windows lacks a reliable
  // equivalent, so its fail-closed boundary is post-open lstat reparse checks
  // plus final-path/file-identity comparison before any bytes are read.
  const noFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  let fd: number;
  try {
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | noFollow);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SafeXlsxError('XLSX_FILE_NOT_FOUND', 'Excel 文件不存在');
    }
    throw error;
  }
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) {
      throw new SafeXlsxError('XLSX_NOT_REGULAR_FILE', '所选路径不是普通文件');
    }
    if (!Number.isSafeInteger(opened.size) || opened.size <= 0 || opened.size > maxBytes) {
      throw new SafeXlsxError('XLSX_FILE_TOO_LARGE', `Excel 文件必须大于 0 且不超过 ${maxBytes} 字节`);
    }
    assertNoLinkOrReparsePathComponents(resolved);
    const realPath = fs.realpathSync.native(resolved);
    // 身份比较一律用 bigint 形态（见 sameFileIdentity 注释）。`opened` 仍保留 Number
    // 形态供上面的 size 判定使用——它取自 fd，不受路径竞争影响；这里对同一个 fd 再取一次
    // bigint stat 不引入新的竞争窗口，而路径侧仍然只 stat 一次。
    const finalStat = fs.statSync(realPath, { bigint: true });
    const openedIdentity = fs.fstatSync(fd, { bigint: true });
    if (!finalStat.isFile() || !sameFileIdentity(openedIdentity, finalStat)) {
      throw new SafeXlsxError('XLSX_FILE_CHANGED', 'Excel 文件在打开后被替换或重定向');
    }

    // All reads use the validated FD, never the path after validation.
    const buffer = Buffer.allocUnsafe(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (read <= 0) throw new SafeXlsxError('XLSX_FILE_TRUNCATED', 'Excel 文件读取不完整');
      offset += read;
    }
    const probe = Buffer.allocUnsafe(1);
    if (fs.readSync(fd, probe, 0, 1, buffer.length) > 0) {
      throw new SafeXlsxError('XLSX_FILE_CHANGED', 'Excel 文件在读取期间增长');
    }
    return {
      buffer,
      realPath,
      sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function assertZipBudget(buffer: Buffer): void {
  const signature = buffer.subarray(0, 4);
  const validSignature =
    signature.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ||
    signature.equals(Buffer.from([0x50, 0x4b, 0x05, 0x06])) ||
    signature.equals(Buffer.from([0x50, 0x4b, 0x07, 0x08]));
  if (!validSignature) {
    throw new SafeXlsxError('XLSX_SIGNATURE_INVALID', '文件内容不是有效的 XLSX ZIP 容器');
  }

  let entries: ReturnType<InstanceType<typeof AdmZip>['getEntries']>;
  try {
    entries = new AdmZip(buffer).getEntries();
  } catch {
    throw new SafeXlsxError('XLSX_ARCHIVE_INVALID', 'XLSX ZIP 中央目录损坏');
  }
  if (entries.length === 0 || entries.length > SAFE_XLSX_DEFAULTS.maxEntries) {
    throw new SafeXlsxError('XLSX_ENTRY_COUNT_EXCEEDED', `XLSX ZIP 条目数不得超过 ${SAFE_XLSX_DEFAULTS.maxEntries}`);
  }

  const names = new Set<string>();
  let totalExpanded = 0;
  let totalCompressed = 0;
  let hasContentTypes = false;
  let hasWorkbook = false;
  for (const entry of entries) {
    const rawName = String(entry.entryName || '');
    const archiveName = Buffer.isBuffer(entry.rawEntryName)
      ? entry.rawEntryName.toString('utf8')
      : rawName;
    if (archiveName !== rawName) {
      throw new SafeXlsxError('XLSX_ZIP_SLIP', 'XLSX ZIP 条目路径在读取时被净化，疑似路径穿越');
    }
    if (!archiveName || archiveName.includes('\0') || archiveName.includes('\\') || path.posix.isAbsolute(archiveName)) {
      throw new SafeXlsxError('XLSX_ENTRY_PATH_INVALID', 'XLSX ZIP 含非法条目路径');
    }
    const segments = archiveName.split('/');
    if (segments.includes('..') || segments.includes('.')) {
      throw new SafeXlsxError('XLSX_ZIP_SLIP', 'XLSX ZIP 含路径穿越条目');
    }
    const canonical = rawName.toLowerCase();
    if (names.has(canonical)) {
      throw new SafeXlsxError('XLSX_DUPLICATE_ENTRY', 'XLSX ZIP 含重复条目');
    }
    names.add(canonical);
    if (canonical === '[content_types].xml') hasContentTypes = true;
    if (canonical === 'xl/workbook.xml') hasWorkbook = true;

    // Unix mode S_IFLNK；Office 工作簿中不应存在符号链接型 ZIP entry。
    const unixMode = ((Number(entry.attr) || 0) >>> 16) & 0xf000;
    if (unixMode === 0xa000) {
      throw new SafeXlsxError('XLSX_ARCHIVE_SYMLINK_FORBIDDEN', 'XLSX ZIP 含符号链接条目');
    }
    if (entry.isDirectory) continue;
    const expanded = Number(entry.header.size);
    const compressed = Number(entry.header.compressedSize);
    if (!Number.isSafeInteger(expanded) || expanded < 0 || !Number.isSafeInteger(compressed) || compressed < 0) {
      throw new SafeXlsxError('XLSX_ENTRY_SIZE_INVALID', 'XLSX ZIP 条目声明了非法体积');
    }
    if (expanded > SAFE_XLSX_DEFAULTS.maxEntryBytes) {
      throw new SafeXlsxError('XLSX_ENTRY_TOO_LARGE', `XLSX ZIP 单条目不得超过 ${SAFE_XLSX_DEFAULTS.maxEntryBytes} 字节`);
    }
    if (expanded > 0 && compressed === 0) {
      throw new SafeXlsxError('XLSX_COMPRESSION_RATIO_EXCEEDED', 'XLSX ZIP 条目压缩比异常');
    }
    if (compressed > 0 && expanded / compressed > SAFE_XLSX_DEFAULTS.maxCompressionRatio) {
      throw new SafeXlsxError('XLSX_COMPRESSION_RATIO_EXCEEDED', `XLSX ZIP 单条目压缩比不得超过 ${SAFE_XLSX_DEFAULTS.maxCompressionRatio}`);
    }
    totalExpanded += expanded;
    totalCompressed += compressed;
    if (!Number.isSafeInteger(totalExpanded) || totalExpanded > SAFE_XLSX_DEFAULTS.maxExpandedBytes) {
      throw new SafeXlsxError('XLSX_EXPANDED_SIZE_EXCEEDED', `XLSX ZIP 总解压体积不得超过 ${SAFE_XLSX_DEFAULTS.maxExpandedBytes} 字节`);
    }
  }
  if (totalCompressed > 0 && totalExpanded / totalCompressed > SAFE_XLSX_DEFAULTS.maxCompressionRatio) {
    throw new SafeXlsxError('XLSX_COMPRESSION_RATIO_EXCEEDED', `XLSX ZIP 总压缩比不得超过 ${SAFE_XLSX_DEFAULTS.maxCompressionRatio}`);
  }
  if (!hasContentTypes || !hasWorkbook) {
    throw new SafeXlsxError('XLSX_STRUCTURE_INVALID', 'XLSX 缺少必要的工作簿结构');
  }
}

function assertWorkerResult(result: WorkerReply, limits: {
  maxRows: number;
  maxColumns: number;
  maxCells: number;
  maxCellChars: number;
  maxTotalStringChars: number;
}): SafeXlsxSheet[] {
  if (!result || result.ok !== true || !Array.isArray(result.sheets)) {
    throw new SafeXlsxError(result?.errorCode || 'XLSX_PARSE_FAILED', result?.message || 'Excel 解析失败');
  }
  let cells = 0;
  let stringChars = 0;
  for (const sheet of result.sheets) {
    if (!sheet || typeof sheet.name !== 'string' || !Array.isArray(sheet.rows)) {
      throw new SafeXlsxError('XLSX_WORKER_RESULT_INVALID', 'Excel 解析进程返回了非法结果');
    }
    if (!Array.isArray(sheet.rowNumbers) || sheet.rowNumbers.length !== sheet.rows.length
      || sheet.rowNumbers.some((rowNumber, index) => !Number.isSafeInteger(rowNumber) || rowNumber < 1
        || (index > 0 && rowNumber <= sheet.rowNumbers[index - 1]))) {
      throw new SafeXlsxError('XLSX_WORKER_RESULT_INVALID', 'Excel 解析进程返回了非法来源行号');
    }
    if (sheet.rows.length > limits.maxRows || sheet.totalColumnsHint > limits.maxColumns) {
      throw new SafeXlsxError('XLSX_WORKER_RESULT_INVALID', 'Excel 解析结果越过预算');
    }
    for (const row of sheet.rows) {
      if (!Array.isArray(row) || row.length > limits.maxColumns) {
        throw new SafeXlsxError('XLSX_WORKER_RESULT_INVALID', 'Excel 行列结果越过预算');
      }
      cells += row.length;
      if (cells > limits.maxCells) throw new SafeXlsxError('XLSX_CELL_BUDGET_EXCEEDED', 'Excel 单元格数量超过安全上限');
      for (const value of row) {
        if (typeof value === 'string') {
          if (value.length > limits.maxCellChars) throw new SafeXlsxError('XLSX_CELL_STRING_TOO_LARGE', 'Excel 单元格文本超过安全上限');
          stringChars += value.length;
          if (stringChars > limits.maxTotalStringChars) {
            throw new SafeXlsxError('XLSX_STRING_BUDGET_EXCEEDED', 'Excel 文本总量超过安全上限');
          }
        } else if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
          throw new SafeXlsxError('XLSX_WORKER_RESULT_INVALID', 'Excel 解析结果含非法单元格类型');
        }
      }
    }
  }
  return result.sheets;
}

export class SafeXlsxIngestionService {
  async parseFile(filePath: string, options: SafeXlsxParseOptions = {}): Promise<SafeXlsxResult> {
    const maxFileBytes = boundedPositiveInt(options.maxFileBytes, SAFE_XLSX_DEFAULTS.maxFileBytes, SAFE_XLSX_DEFAULTS.maxFileBytes);
    const maxRows = boundedPositiveInt(options.maxRows, SAFE_XLSX_DEFAULTS.maxRows, SAFE_XLSX_DEFAULTS.maxRows);
    const maxColumns = boundedPositiveInt(options.maxColumns, SAFE_XLSX_DEFAULTS.maxColumns, SAFE_XLSX_DEFAULTS.maxColumns);
    const maxCells = boundedPositiveInt(options.maxCells, SAFE_XLSX_DEFAULTS.maxCells, SAFE_XLSX_DEFAULTS.maxCells);
    const maxCellChars = boundedPositiveInt(options.maxCellChars, SAFE_XLSX_DEFAULTS.maxCellChars, SAFE_XLSX_DEFAULTS.maxCellChars);
    const maxTotalStringChars = boundedPositiveInt(
      options.maxTotalStringChars,
      SAFE_XLSX_DEFAULTS.maxTotalStringChars,
      SAFE_XLSX_DEFAULTS.maxTotalStringChars,
    );
    const timeoutMs = boundedPositiveInt(options.timeoutMs, SAFE_XLSX_DEFAULTS.timeoutMs, 30_000);
    const selectedNames = options.sheetNames
      ? [...new Set(options.sheetNames.map(String).map(name => name.trim()).filter(Boolean))].slice(0, 32)
      : undefined;

    if (options.signal?.aborted) throw new SafeXlsxError('REVIEW_CANCELLED', '核对已取消');
    if (options.review) {
      if (!options.reviewHost || !options.signal || !options.check || options.sheetNames ||
          (options.review !== 'sheets' && options.review !== 'detail') ||
          (options.review === 'sheets' ? options.sheet !== undefined :
            typeof options.sheet !== 'number' || !Number.isSafeInteger(options.sheet) || options.sheet < 0 || options.sheet >= 256)) {
        throw new SafeXlsxError('REVIEW_UNAVAILABLE', '受限工作簿核对条件不足');
      }
      const source: { file?: ReturnType<typeof readBoundedRegularFile> } = {};
      const reply = await options.reviewHost.parse({
        review: options.review, sheet: typeof options.sheet === 'number' ? options.sheet : undefined,
        signal: options.signal, check: options.check,
        load() {
          if (source.file) throw new SafeXlsxError('REVIEW_UNAVAILABLE', '核对读取无效');
          source.file = readBoundedRegularFile(filePath, Math.min(maxFileBytes, REVIEW_BUDGET.maxFileBytes));
          return { buffer: source.file.buffer, sha256: source.file.sha256 };
        },
      });
      const file = source.file;
      if (!file || options.signal.aborted) throw new SafeXlsxError('REVIEW_CANCELLED', '核对已取消');
      const sheets = assertWorkerResult(reply, REVIEW_BUDGET);
      if (sheets.some(sheet => sheet.truncated)) throw new SafeXlsxError('REVIEW_SIZE', '工作表超过核对上限');
      return {
        filePath: file.realPath, fileName: path.basename(file.realPath), sha256: file.sha256, sheets,
        reviewSheetIndexes: reply.reviewSheetIndexes, allSheetNames: reply.sheetNames ?? [],
      };
    }
    const file = readBoundedRegularFile(filePath, maxFileBytes);
    assertZipBudget(file.buffer);
    const workerPath = path.join(__dirname, 'xlsx-parse-worker.js');
    // 复制到独占 ArrayBuffer 后转移所有权；类型上排除 SharedArrayBuffer。
    const transferred = Uint8Array.from(file.buffer).buffer;
    const reply = await new Promise<WorkerReply>((resolve, reject) => {
      const worker = new Worker(workerPath, {
        workerData: {
          buffer: transferred,
          selection: selectedNames
            ? { kind: 'names', names: selectedNames }
            : typeof options.sheet === 'number'
              ? { kind: 'index', index: parseInt(String(options.sheet), 10) }
              : typeof options.sheet === 'string'
                ? { kind: 'name', name: options.sheet.trim() }
                : { kind: 'first' },
          limits: { maxRows, maxColumns, maxCells, maxCellChars, maxTotalStringChars },
        },
        transferList: [transferred],
        resourceLimits: {
          maxOldGenerationSizeMb: 192,
          maxYoungGenerationSizeMb: 32,
          stackSizeMb: 4,
        },
      });
      let settled = false;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', cancel);
        fn();
      };
      const timer = setTimeout(() => {
        finish(() => {
          void worker.terminate();
          reject(new SafeXlsxError('XLSX_PARSE_TIMEOUT', `Excel 解析超过 ${timeoutMs}ms 安全时限`));
        });
      }, timeoutMs);
      const cancel = (): void => finish(() => {
        void worker.terminate();
        reject(new SafeXlsxError('REVIEW_CANCELLED', '核对已取消'));
      });
      options.signal?.addEventListener('abort', cancel, { once: true });
      worker.once('message', (message: WorkerReply) => finish(() => resolve(message)));
      worker.once('error', () => finish(() => reject(new SafeXlsxError('XLSX_WORKER_FAILED', 'Excel 解析进程异常退出'))));
      worker.once('exit', code => {
        if (code !== 0) finish(() => reject(new SafeXlsxError('XLSX_WORKER_FAILED', 'Excel 解析进程被安全终止')));
      });
    });
    const sheets = assertWorkerResult(reply, { maxRows, maxColumns, maxCells, maxCellChars, maxTotalStringChars });
    if (!options.allowTruncatedRows && sheets.some(sheet => sheet.truncated)) {
      throw new SafeXlsxError('XLSX_ROW_BUDGET_EXCEEDED', `Excel 工作表行数不得超过 ${maxRows}`);
    }
    return {
      filePath: file.realPath,
      fileName: path.basename(file.realPath),
      sha256: file.sha256,
      sheets,
      allSheetNames: Array.isArray(reply.sheetNames)
        ? reply.sheetNames.filter((name): name is string => typeof name === 'string').slice(0, 256)
        : sheets.map(sheet => sheet.name),
    };
  }
}

/** 首行为表头的工作表转为无原型记录，防止 "__proto__" 等特殊列名污染对象。 */
export function xlsxRowsToRecords(rows: readonly CellValue[][]): Array<Record<string, unknown>> {
  if (rows.length === 0) return [];
  const headers = rows[0].map(value => String(value ?? '').trim());
  const seen = new Set<string>();
  for (const header of headers) {
    if (!header) continue;
    if (seen.has(header)) throw new SafeXlsxError('XLSX_DUPLICATE_HEADER', `Excel 表头重复：${header}`);
    seen.add(header);
  }
  return rows.slice(1).filter(row => row.some(value => value !== null && String(value).trim() !== '')).map(row => {
    const record = Object.create(null) as Record<string, unknown>;
    headers.forEach((header, index) => {
      if (header) record[header] = row[index] ?? null;
    });
    return record;
  });
}

export const safeXlsxIngestionService = new SafeXlsxIngestionService();
