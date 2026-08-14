'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');

const root = path.resolve(__dirname, '..');
const adapters = require(path.join(root, 'dist/services/file-adapters'));
const safeXlsx = require(path.join(root, 'dist/services/safe-xlsx-ingestion-service'));

const pad = n => String(n).padStart(2, '0');
const localWallClock = date => [
  date.getFullYear(),
  pad(date.getMonth() + 1),
  pad(date.getDate()),
].join('-') + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

const wallClockFromDynamicOffset = date => {
  const offsetMinutes = date.getTimezoneOffset();
  const localAsUtc = new Date(date.getTime() - offsetMinutes * 60 * 1000);
  return [
    localAsUtc.getUTCFullYear(),
    pad(localAsUtc.getUTCMonth() + 1),
    pad(localAsUtc.getUTCDate()),
  ].join('-') + `T${pad(localAsUtc.getUTCHours())}:${pad(localAsUtc.getUTCMinutes())}:${pad(localAsUtc.getUTCSeconds())}`;
};

function assertCanonical(value, label) {
  assert.strictEqual(typeof value, 'string', `${label} 必须返回字符串`);
  assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/, `${label} 必须是无时区 canonical wall-clock`);
  assert.ok(!value.includes('Z'), `${label} 不得带 Z`);
  assert.ok(!/[+-]\d{2}:\d{2}$/.test(value), `${label} 不得带 offset`);
}

function makeWorkbook() {
  const displayed = '2026-08-13 10:00:00';
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['sampled_at', 'R5-TEMP', 'R5-TEXT-TIME'],
    [new Date('2026-08-13T01:00:00.000Z'), 10, displayed],
  ]);
  ws.A2.z = 'yyyy-mm-dd hh:mm:ss';
  XLSX.utils.book_append_sheet(wb, ws, 'R5');
  return { displayed, buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) };
}

async function main() {
  const { displayed, buffer } = makeWorkbook();
  const rawBook = XLSX.read(buffer, { type: 'buffer', cellDates: true, dense: true });
  const rawRows = XLSX.utils.sheet_to_json(rawBook.Sheets.R5, { header: 1, defval: null, raw: true });
  const excelDate = rawRows[1][0];
  assert.ok(excelDate instanceof Date, 'TC64-TS-CANON 原始 XLSX 日期格式单元格必须解析为 Date');
  assert.strictEqual(rawRows[1][2], displayed, 'TC64-TS-CANON 文本时间单元格必须保留墙上时钟文本');

  // 第一条红门：Date 分支与同显示文本必须归一到同一 sampled_at。
  // 修复前实际观测：Date -> UTC/Z，文本 -> 本地墙上时钟，断言应失败。
  const dateTimestamp = adapters.normalizeTimestamp(excelDate);
  const textTimestamp = adapters.normalizeTimestamp(displayed);
  console.log(`TC64-TS-CANON precondition observed: date=${dateTimestamp} text=${textTimestamp}`);
  assert.strictEqual(dateTimestamp, textTimestamp,
    'TC64-TS-CANON-1: Excel date-format cell 与同显示文本 cell 的 sampled_at 必须相等');

  const originalParseFile = safeXlsx.safeXlsxIngestionService.parseFile;
  safeXlsx.safeXlsxIngestionService.parseFile = async () => ({
    filePath: 'R5-red-gate.xlsx',
    fileName: 'R5-red-gate.xlsx',
    sha256: 'r5-red-gate',
    sheets: [{
      name: 'R5',
      rows: [
        ['sampled_at', 'R5-TEMP'],
        [excelDate, 10],
        [displayed, 11],
      ],
      totalRowsHint: 3,
      totalColumnsHint: 2,
      truncated: false,
    }],
  });
  try {
    const parsed = await adapters.excelFileAdapter.parseLocalFile('R5-red-gate.xlsx');
    const mapped = adapters.excelFileAdapter.mapFields(
      parsed,
      new Map([['R5-TEMP', { field_code: 'R5-TEMP', scale: 1, offset: 0 }]]),
      { layout: 'wide' },
    );
    assert.strictEqual(mapped.samples.length, 2, 'Excel adapter Date/text 两行都必须产生样本');
    assert.strictEqual(mapped.samples[0].sampledAt, mapped.samples[1].sampledAt,
      'TC64-TS-CANON-1b: Excel adapter Date/text sampled_at 必须相等');
  } finally {
    safeXlsx.safeXlsxIngestionService.parseFile = originalParseFile;
  }

  const dateForms = [
    excelDate,
    displayed,
    '2026-08-13T01:00:00.000Z',
    '2026-08-13T10:00:00+09:00',
    '2026/08/13 10:00:00',
  ];
  const normalized = dateForms.map((value, index) => {
    const result = adapters.normalizeTimestamp(value);
    assertCanonical(result, `TC64-TS-CANON-4[${index}]`);
    return result;
  });
  const expectedWall = localWallClock(excelDate);
  assert.ok(normalized.includes(expectedWall), `全部输入形态应落到本地墙上时钟 ${expectedWall}`);
  const expectedFromDynamicOffset = wallClockFromDynamicOffset(excelDate);
  assert.strictEqual(expectedFromDynamicOffset, expectedWall,
    'TC64-TS-CANON-3: getTimezoneOffset 动态换算必须与 Date local getters 一致');
  assert.strictEqual(adapters.normalizeTimestamp(excelDate), expectedFromDynamicOffset,
    'TC64-TS-CANON-3: Date 结果必须匹配动态 offset 换算（UTC+8 也应合法）');
  assert.strictEqual(adapters.normalizeTimestamp('2026-08-13T01:00:00.000Z'), expectedFromDynamicOffset,
    'TC64-TS-CANON-3: 带 Z 结果必须匹配动态 offset 换算');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v64-r5-'));
  try {
    const workbookPath = path.join(tempDir, 'r5.xlsx');
    fs.writeFileSync(workbookPath, buffer);
    const parsedByRealWorker = await adapters.excelFileAdapter.parseLocalFile(workbookPath);
    const realRows = parsedByRealWorker.rows.slice(parsedByRealWorker.headerRowIndex + 1);
    assertCanonical(realRows[0][0], 'TC64-TS-CANON-actual-worker date cell');
    assert.strictEqual(realRows[0][0], textTimestamp,
      '真实 XLSX worker 已将 Date 单元格转成同一墙上时钟；不得回退为 UTC/Z');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  console.log('TC64-TS-CANON passed');
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
