/** P0-B · 仅由 SafeXlsxIngestionService 启动的受限 XLSX 解析 Worker。 */
import { parentPort, workerData } from 'worker_threads';
import * as XLSX from 'xlsx';
import type { CellValue } from './file-adapters/types';
import type { SafeXlsxSheet } from './safe-xlsx-ingestion-service';

interface Input {
  buffer: ArrayBuffer;
  selection:
    | { kind: 'first' }
    | { kind: 'index'; index: number }
    | { kind: 'name'; name: string }
    | { kind: 'names'; names: string[] };
  limits: {
    maxRows: number;
    maxColumns: number;
    maxCells: number;
    maxCellChars: number;
    maxTotalStringChars: number;
  };
}

class WorkerBudgetError extends Error {
  constructor(readonly errorCode: string, message: string) {
    super(message);
  }
}

function localIso(value: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
}

function normalizeCell(value: unknown, limits: Input['limits'], budget: { strings: number }): CellValue {
  if (value == null) return null;
  if (value instanceof Date) return localIso(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new WorkerBudgetError('XLSX_CELL_VALUE_INVALID', 'Excel 含非有限数值');
    return value;
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  const text = String(value);
  if (text.length > limits.maxCellChars) {
    throw new WorkerBudgetError('XLSX_CELL_STRING_TOO_LARGE', 'Excel 单元格文本超过安全上限');
  }
  budget.strings += text.length;
  if (budget.strings > limits.maxTotalStringChars) {
    throw new WorkerBudgetError('XLSX_STRING_BUDGET_EXCEEDED', 'Excel 文本总量超过安全上限');
  }
  return text;
}

function selectedSheetNames(book: XLSX.WorkBook, selection: Input['selection']): string[] {
  const names = book.SheetNames || [];
  if (names.length === 0) throw new WorkerBudgetError('XLSX_NO_SHEET', 'Excel 工作簿没有工作表');
  if (selection.kind === 'first') return [names[0]];
  if (selection.kind === 'index') {
    if (!Number.isInteger(selection.index) || selection.index < 0 || selection.index >= names.length) {
      throw new WorkerBudgetError('XLSX_SHEET_NOT_FOUND', 'Excel 工作表序号越界');
    }
    return [names[selection.index]];
  }
  if (selection.kind === 'name') {
    if (!names.includes(selection.name)) throw new WorkerBudgetError('XLSX_SHEET_NOT_FOUND', `Excel 工作表不存在：${selection.name}`);
    return [selection.name];
  }
  const wanted = new Set(selection.names);
  return names.filter(name => wanted.has(name));
}

function rangeHint(sheet: XLSX.WorkSheet): { rows: number; columns: number; range?: XLSX.Range } {
  const ref = String((sheet as XLSX.WorkSheet & { '!fullref'?: string })['!fullref'] || sheet['!ref'] || '');
  if (!ref) return { rows: 0, columns: 0 };
  let range: XLSX.Range;
  try {
    range = XLSX.utils.decode_range(ref);
  } catch {
    throw new WorkerBudgetError('XLSX_RANGE_INVALID', 'Excel 工作表范围声明无效');
  }
  const rows = range.e.r - range.s.r + 1;
  const columns = range.e.c - range.s.c + 1;
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(columns) || rows < 0 || columns < 0) {
    throw new WorkerBudgetError('XLSX_RANGE_INVALID', 'Excel 工作表范围声明无效');
  }
  return { rows, columns, range };
}

async function run(input: Input): Promise<SafeXlsxSheet[]> {
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(Buffer.from(input.buffer), {
      type: 'buffer',
      cellDates: true,
      dense: true,
      sheetRows: input.limits.maxRows,
      WTF: false,
    });
  } catch {
    throw new WorkerBudgetError('XLSX_PARSE_FAILED', 'Excel 工作簿解析失败');
  }
  const names = selectedSheetNames(book, input.selection);
  // V6.9 F6：把工作簿里全部工作表名带回去，界面据此让人选（只回名字，不读其它表的内容）
  allSheetNames = (book.SheetNames || []).slice(0, 256).map(String);
  const budget = { cells: 0, strings: 0 };
  const output: SafeXlsxSheet[] = [];
  for (const name of names) {
    const sheet = book.Sheets[name];
    if (!sheet) continue;
    const hint = rangeHint(sheet);
    if (hint.columns > input.limits.maxColumns) {
      throw new WorkerBudgetError('XLSX_COLUMN_BUDGET_EXCEEDED', `Excel 工作表列数超过 ${input.limits.maxColumns}`);
    }
    if (hint.rows * Math.max(1, hint.columns) > input.limits.maxCells) {
      throw new WorkerBudgetError('XLSX_CELL_BUDGET_EXCEEDED', `Excel 工作表声明范围超过 ${input.limits.maxCells} 个单元格`);
    }
    const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: null,
      // 保留空行位置用于来源行号，随后仅输出非空行以兼容既有调用方。
      blankrows: true,
      raw: true,
    });
    const rows: CellValue[][] = [];
    const rowNumbers: number[] = [];
    const firstPhysicalRow = (hint.range?.s.r ?? 0) + 1;
    raw.forEach((rawRow, index) => {
      const row = Array.isArray(rawRow) ? rawRow : [];
      if (row.length > input.limits.maxColumns) {
        throw new WorkerBudgetError('XLSX_COLUMN_BUDGET_EXCEEDED', `Excel 工作表列数超过 ${input.limits.maxColumns}`);
      }
      budget.cells += row.length;
      if (budget.cells > input.limits.maxCells) {
        throw new WorkerBudgetError('XLSX_CELL_BUDGET_EXCEEDED', `Excel 单元格数量超过 ${input.limits.maxCells}`);
      }
      const normalized = row.map(value => normalizeCell(value, input.limits, budget));
      if (normalized.some(value => value !== null && !(typeof value === 'string' && value.trim() === ''))) {
        rows.push(normalized);
        rowNumbers.push(firstPhysicalRow + index);
      }
    });
    output.push({
      name,
      rows,
      rowNumbers,
      totalRowsHint: hint.rows || rows.length,
      totalColumnsHint: hint.columns || Math.max(0, ...rows.map(row => row.length)),
      // V6.7 J19：截断只有一种含义——**声明范围超过了我们愿意读的行数**（`sheetRows` 真的切了）。
      // 原判据 `hint.rows > rows.length` 把「被 blankrows:false 丢掉的空行」也算成截断：
      // 产品自己发给客户的交接模板末尾就带一行空行，于是客户填完提交，
      // 收到的是「文件超过受控读取上限，禁止以截断内容形成批次事实」——
      // 一份 9 行的表被判成超限，提示与真因毫无关系，用户无从下手。
      // Excel 里到处是空行（分节、留白、手滑回车），把空行当截断等于把正常文件判死。
      truncated: hint.rows > input.limits.maxRows,
    });
  }
  return output;
}

let allSheetNames: string[] = [];

void run(workerData as Input).then(
  sheets => parentPort?.postMessage({ ok: true, sheets, sheetNames: allSheetNames }),
  error => parentPort?.postMessage({
    ok: false,
    errorCode: (error as WorkerBudgetError).errorCode || 'XLSX_PARSE_FAILED',
    message: (error as Error).message || 'Excel 解析失败',
  }),
);
