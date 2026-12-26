/** P0-B · 仅由 SafeXlsxIngestionService 启动的受限 XLSX 解析 Worker。 */
import { parentPort, workerData } from 'worker_threads';
import * as XLSX from 'xlsx';
import type { CellValue } from './file-adapters/types';
import { normalizeTimestamp, parseStrictFiniteNumber } from './file-adapters/shared';
import type { SafeXlsxSheet, WorkerReply } from './safe-xlsx-ingestion-service';
import { REVIEW_BUDGET } from './workbook-review-limits';

interface Input {
  buffer: ArrayBuffer;
  review?: 'sheets' | 'detail';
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

function isEmptyRawCell(value: unknown): boolean {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

function isDataLikeRawCell(value: unknown): boolean {
  if (isEmptyRawCell(value)) return false;
  if (value instanceof Date) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return parseStrictFiniteNumber(value) !== null || normalizeTimestamp(value) !== null;
}

/**
 * 仅在普通读取路径的表头区展开 `!merges` 并保留原列号：
 * - 绝不触及数据区（一旦遇到数据行即划定 headerEndRelR，只展开完全落在 e.r < headerEndRelR 内的合并）；
 * - 跳过整行宽度的单行大标题横幅合并（避免标题行被铺满后误抢表头）；
 * - 严格遵守 maxColumns / maxTotalStringChars 安全预算；
 * - 独立严格核对路径 readDetail 不调用此函数，继续硬拒合并单元格。
 */
function expandHeaderMerges(
  raw: unknown[][],
  merges: readonly XLSX.Range[] | undefined,
  firstRow: number,
  firstCol: number,
  totalColsHint: number,
  limits: Input['limits'],
  budget: { strings: number },
): number {
  if (!Array.isArray(merges) || merges.length === 0 || raw.length === 0) return 0;

  let firstNonEmpty = -1;
  for (let r = 0; r < raw.length; r++) {
    const row = Array.isArray(raw[r]) ? raw[r] : [];
    if (row.some(v => !isEmptyRawCell(v))) {
      firstNonEmpty = r;
      break;
    }
  }
  if (firstNonEmpty < 0) return 0;

  // 仅在小窗口内定位表头区终点（遇到数据行立即截断，最大不超过 10 行）
  const maxHeaderScan = Math.min(raw.length, firstNonEmpty + 10);
  let headerEndRelR = maxHeaderScan;
  let sawTextHeader = false;
  for (let r = firstNonEmpty; r < maxHeaderScan; r++) {
    const row = Array.isArray(raw[r]) ? raw[r] : [];
    let nonEmpty = 0;
    let dataCount = 0;
    let numericCount = 0;
    for (const v of row) {
      if (isEmptyRawCell(v)) continue;
      nonEmpty++;
      if (isDataLikeRawCell(v)) {
        dataCount++;
        if (typeof v === 'number' || parseStrictFiniteNumber(v) !== null) numericCount++;
      }
    }
    if (nonEmpty === 0) continue;
    const isStrongDataRow = nonEmpty >= 2 && (
      dataCount >= 2
      || (isDataLikeRawCell(row[0]) && dataCount >= 1)
      || (sawTextHeader && numericCount >= 1)
    );
    if (isStrongDataRow) {
      headerEndRelR = r;
      break;
    }
    if (nonEmpty >= 2 && dataCount === 0) sawTextHeader = true;
  }
  if (headerEndRelR <= firstNonEmpty) return 0;

  const widthThreshold = Math.max(3, totalColsHint);
  let expandedCount = 0;
  for (const m of merges) {
    if (!m || !m.s || !m.e) continue;
    const rs = m.s.r - firstRow;
    const re = m.e.r - firstRow;
    const cs = m.s.c - firstCol;
    const ce = m.e.c - firstCol;
    if (rs < 0 || cs < 0 || re < rs || ce < cs) continue;
    // 严格保护数据区：合并区域若触及或越过 headerEndRelR，整块跳过不展开
    if (re >= headerEndRelR) continue;
    if (ce >= limits.maxColumns) {
      throw new WorkerBudgetError('XLSX_COLUMN_BUDGET_EXCEEDED', `Excel 合并表头列数超过 ${limits.maxColumns}`);
    }
    // 跳过整行宽度的标题横幅合并（如 A1:E1 "生产报表"）
    const colSpan = ce - cs + 1;
    if (rs === re && cs === 0 && colSpan >= widthThreshold) continue;

    const originRow = raw[rs];
    if (!Array.isArray(originRow)) continue;
    const originVal = originRow[cs];
    if (isEmptyRawCell(originVal)) continue;

    for (let r = rs; r <= re; r++) {
      if (!Array.isArray(raw[r])) raw[r] = [];
      const targetRow = raw[r] as unknown[];
      for (let c = cs; c <= ce; c++) {
        if (r === rs && c === cs) continue;
        if (!isEmptyRawCell(targetRow[c])) continue;
        if (typeof originVal === 'string') {
          if (originVal.length > limits.maxCellChars) {
            throw new WorkerBudgetError('XLSX_CELL_STRING_TOO_LARGE', 'Excel 单元格文本超过安全上限');
          }
          budget.strings += originVal.length;
          if (budget.strings > limits.maxTotalStringChars) {
            throw new WorkerBudgetError('XLSX_STRING_BUDGET_EXCEEDED', 'Excel 文本总量超过安全上限');
          }
        }
        targetRow[c] = originVal;
        expandedCount++;
      }
    }
  }
  return expandedCount;
}

/** 明细表只读核对，不执行公式、不丢弃错误值、不隐式改变参与计算的区域。 */
function readDetail(sheet: XLSX.WorkSheet, name: string, limits: Input['limits']): SafeXlsxSheet {
  const hint = rangeHint(sheet);
  const range = hint.range;
  const ref = sheet['!ref'] || '';
  if (!range || XLSX.utils.encode_range(range) !== ref) {
    throw new WorkerBudgetError('REVIEW_RANGE', '工作表坐标无效');
  }
  if (!range || hint.rows < 2 || hint.columns < 1 || range.s.r < 0 || range.s.c < 0 ||
      range.e.r > 1048575 || range.e.c > 16383) {
    throw new WorkerBudgetError('REVIEW_RANGE', '请选择包含表头和明细的矩形表');
  }
  if (hint.rows > limits.maxRows || hint.columns > limits.maxColumns ||
      hint.rows * hint.columns > limits.maxCells) {
    throw new WorkerBudgetError('REVIEW_SIZE', '工作表超过核对上限，请缩小明细范围');
  }
  if (sheet['!autofilter'] || sheet['!merges']?.length ||
      sheet['!rows']?.some(row => !!row?.hidden) || sheet['!cols']?.some(col => !!col?.hidden)) {
    throw new WorkerBudgetError('REVIEW_VISIBILITY', '工作表含筛选、合并或隐藏行列，请另选未隐藏的明细表');
  }
  const rows: CellValue[][] = [];
  const rowNumbers: number[] = [];
  const percentCells: string[] = [];
  const budget = { strings: 0 };
  // 对照工作表实际单元格与声明范围，避免尾行遗漏。
  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!')) continue;
    const pos = XLSX.utils.decode_cell(key);
    if (pos.r < range.s.r || pos.r > range.e.r || pos.c < range.s.c || pos.c > range.e.c) {
      throw new WorkerBudgetError('REVIEW_RANGE', '发现超出声明范围的单元格');
    }
  }
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: CellValue[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const key = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[key] as XLSX.CellObject | undefined;
      if (cell?.f != null || cell?.F != null || cell?.t === 'e') {
        throw new WorkerBudgetError('REVIEW_UNVERIFIED_CELL', key + ' 含公式或错误值，请使用已核实的值');
      }
      if (cell?.t === 'n' && typeof cell.z === 'string' && cell.z.includes('%')) {
        if (!/^0(?:\.0+)?%$/.test(cell.z)) {
          throw new WorkerBudgetError('REVIEW_FORMAT', key + ' 含无法核定的百分数格式');
        }
        percentCells.push(key);
      }
      // Only the temporary review path: SheetJS 0.20.3 represents an Excel
      // calendar serial with those same wall-clock fields in its UTC components.
      // Reading local getters here would shift the displayed date on each host.
      let reviewValue: unknown = cell?.v;
      if (cell?.t === 'd') {
        if (!(reviewValue instanceof Date) || !Number.isFinite(reviewValue.getTime())) {
          throw new WorkerBudgetError('REVIEW_DATE', key + ' 的日期无法核实');
        }
        reviewValue = reviewValue.toISOString().replace(/(?:\.000)?Z$/, '');
      } else if (cell?.t === 'n' && typeof cell.z === 'string' && XLSX.SSF.is_date(cell.z)) {
        // Example: serial 60 in a 1900 workbook is a non-existent leap day.
        throw new WorkerBudgetError('REVIEW_DATE', key + ' 的日期无法核实');
      }
      row.push(normalizeCell(reviewValue, limits, budget));
    }
    if (row.some(v => v !== null && (typeof v !== 'string' || !!v.trim()))) {
      rows.push(row);
      rowNumbers.push(r + 1);
    }
  }
  if (rows.length < 2) throw new WorkerBudgetError('REVIEW_RANGE', '没有足够的明细行');
  return { name, rows, rowNumbers, totalRowsHint: hint.rows, totalColumnsHint: hint.columns,
    truncated: false, review: { firstColumn: range.s.c, percentCells } };
}

async function run(input: Input): Promise<SafeXlsxSheet[]> {
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(Buffer.from(input.buffer), {
      type: 'buffer',
      cellDates: true,
      dense: !input.review,
      // 清单阶段只读工作簿元数据，不解析任何工作表；明细按未过滤的物理索引读取。
      // 保留原始单元格并在 Worker 内逐项核对坐标，不以截断的预览代替完整数据。
      sheetRows: input.review ? 0 : input.limits.maxRows,
      ...(input.review ? {
        sheets: input.review === 'detail' && input.selection.kind === 'index' ? input.selection.index : [],
        cellStyles: true, cellNF: true, cellFormula: true, sheetStubs: true,
      } : {}),
      WTF: !!input.review,
    });
  } catch {
    throw new WorkerBudgetError('XLSX_PARSE_FAILED', 'Excel 工作簿解析失败');
  }
  if (input.review) {
    if (!book.SheetNames.length || book.SheetNames.length > 256 ||
        new Set(book.SheetNames).size !== book.SheetNames.length ||
        book.SheetNames.some(name => !name.trim() || name.length > 256)) {
      throw new WorkerBudgetError('REVIEW_SHEETS', '无法完整核对工作表清单');
    }
    const info = book.Workbook?.Sheets;
    if (!info || info.length !== book.SheetNames.length ||
        book.SheetNames.some((name, i) => !info[i] || info[i].name !== name ||
          ![0, 1, 2].includes(info[i].Hidden ?? -1))) {
      throw new WorkerBudgetError('REVIEW_SHEETS', '工作表可见性无法确认');
    }
    reviewSheetIndexes = book.SheetNames.map((_, i) => i).filter(i => info[i].Hidden === 0);
    const visible = reviewSheetIndexes.map(i => book.SheetNames[i]);
    if (!visible.length) throw new WorkerBudgetError('REVIEW_SHEETS', '没有可核对的可见工作表');
    allSheetNames = visible;
    if (input.review === 'sheets') return [];
    if (input.selection.kind !== 'index' || !Number.isInteger(input.selection.index) ||
        !reviewSheetIndexes.includes(input.selection.index)) {
      throw new WorkerBudgetError('REVIEW_SHEETS', '请指定一张可见工作表');
    }
    const name = book.SheetNames[input.selection.index];
    const sheet = book.Sheets[name];
    if (!sheet) throw new WorkerBudgetError('REVIEW_SHEETS', '找不到所选的工作表');
    return [readDetail(sheet, name, input.limits)];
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
    const firstRow = hint.range?.s.r ?? 0;
    const firstCol = hint.range?.s.c ?? 0;
    const totalColsForMerge = hint.columns || Math.max(0, ...raw.map(r => (Array.isArray(r) ? r.length : 0)));
    expandHeaderMerges(raw, sheet['!merges'], firstRow, firstCol, totalColsForMerge, input.limits, budget);
    const rows: CellValue[][] = [];
    const rowNumbers: number[] = [];
    const firstPhysicalRow = firstRow + 1;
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
let reviewSheetIndexes: number[] | undefined;

// 独立受限宿主每次仅接一帧，复用原始解析/物理定位，不在宿主之外再开 Worker。
export async function readReviewBuffer(
  bytes: Buffer, review: 'sheets' | 'detail', index: number | null,
): Promise<WorkerReply> {
  const sheets = await run({
    buffer: Uint8Array.from(bytes).buffer, review,
    selection: index === null ? { kind: 'first' } : { kind: 'index', index },
    limits: REVIEW_BUDGET,
  });
  return { ok: true, sheets, sheetNames: allSheetNames, reviewSheetIndexes };
}

if (parentPort) void run(workerData as Input).then(
  sheets => parentPort?.postMessage({ ok: true, sheets, sheetNames: allSheetNames, reviewSheetIndexes }),
  error => parentPort?.postMessage({
    ok: false,
    errorCode: (error as WorkerBudgetError).errorCode || 'XLSX_PARSE_FAILED',
    message: (error as Error).message || 'Excel 解析失败',
  }),
);
