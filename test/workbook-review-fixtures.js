'use strict';

/* V7 工作簿核对：纯合成输入与独立真值，值以百分点或百分数表示时注明单位。 */
const MAIN_SHEET = '明细';
const OTHER_SHEET = '无关数据';
const PERCENT_FORMAT = '0.00%';

const expected = {
  A: {
    beforePct: 94, afterPct: 89, deltaPp: -5, fixedMixAfterPct: 95,
    groups: { 甲: { beforeCount: 8, afterCount: 2, beforePct: 96, afterPct: 97 },
      乙: { beforeCount: 2, afterCount: 8, beforePct: 86, afterPct: 87 } },
    count: 20, physicalBlankRow: 12, beforeRange: 'D2:D11', afterRange: 'D13:D22', lastCell: 'D22',
  },
  tail: { beforePct: 94, afterPct: 87, deltaPp: -7, fixedMixAfterPct: 94.5, afterGroupBPct: 84.5,
    count: 20, lastCell: 'D22', lastRawValue: 0.67 },
  B: { beforePct: 85, afterPct: 90, deltaPp: 5, fixedMixAfterPct: 90,
    count: 4, beforeRange: 'B2:B3', afterRange: 'B4:B5', lastCell: 'B5' },
  formula: { address: 'D22', cachedRawValue: 0.87, displayPct: 87, formula: '87/100' },
  error: { address: 'D22', errorValue: '#DIV/0!' },
  hidden: { physicalRow: 22, address: 'D22', hidden: true },
  'hidden-column': { physicalColumn: 'D', address: 'D22', hidden: true },
  filter: { ref: 'A1:D22' },
  'zero-blank': { smallAddress: 'D19', smallRawValue: 0.0054, smallPct: 0.54,
    zeroAddress: 'D20', zeroRawValue: 0, blankAddress: 'D21', tailAddress: 'D22' },
  duplicate: { firstAddress: 'B21', secondAddress: 'B22', repeatedId: 'B09' },
};

const VARIANTS = new Set(Object.keys(expected));

function rowsA() {
  const block = (period, group, idPrefix, first, count, value) =>
    Array.from({ length: count }, (_, i) =>
      [period, idPrefix + String(first + i).padStart(2, '0'), group, value]);
  return [
    ['期', '批次', '规格', '收率'],
    ...block('2026-11', '甲', 'A', 1, 8, 0.96),
    ...block('2026-11', '乙', 'B', 1, 2, 0.86),
    [], // 保留物理第 12 行：验证归一化后仍能追溯 Excel 原格。
    ...block('2026-12', '甲', 'A', 9, 2, 0.97),
    ...block('2026-12', '乙', 'B', 3, 8, 0.87),
  ];
}

function rowsB() {
  return [
    ['备注', '收率', '期', '规格', '批次'],
    ['新版表', 0.90, '2026-12', '甲', 'R01'],
    ['新版表', 0.80, '2026-12', '乙', 'R02'],
    ['新版表', 0.96, '2027-01', '甲', 'R03'],
    ['新版表', 0.84, '2027-01', '乙', 'R04'],
  ];
}

function percentColumn(XLSX, rows, col) {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  for (let r = 2; r <= rows.length; r++) {
    const cell = sheet[col + r];
    if (cell && cell.t === 'n') cell.z = PERCENT_FORMAT;
  }
  return sheet;
}

function makeWorkbook(XLSX, variant = 'A') {
  if (!VARIANTS.has(variant)) throw new RangeError('未知工作簿夹具：' + String(variant));
  const rows = variant === 'B' ? rowsB() : rowsA();
  const sheet = percentColumn(XLSX, rows, variant === 'B' ? 'B' : 'D');

  switch (variant) {
    case 'tail':
      sheet.D22.v = 0.67;
      break;
    case 'formula':
      // 常数公式的缓存只是输入证据，不表示产品可以据此将公式值当成已核实事实。
      sheet.D22 = { t: 'n', v: 0.87, z: PERCENT_FORMAT, f: '87/100' };
      break;
    case 'error':
      sheet.D22 = { t: 'e', v: 7 }; // Excel 错误代码 7 表示 #DIV/0!。
      break;
    case 'hidden':
      sheet['!rows'] = [];
      sheet['!rows'][21] = { hidden: true };
      break;
    case 'hidden-column':
      sheet['!cols'] = [];
      sheet['!cols'][3] = { hidden: true };
      break;
    case 'filter':
      // 只声明 AutoFilter 范围，不伪造某个过滤条件已生效或把它等同于隐藏行。
      sheet['!autofilter'] = { ref: 'A1:D22' };
      break;
    case 'zero-blank':
      sheet.D19.v = 0.0054;
      sheet.D20.v = 0;
      delete sheet.D21;
      break;
    case 'duplicate':
      sheet.B22.v = 'B09'; // 同期间、同规格的同批号；不可无条件当作两个独立批。
      break;
    default:
      break;
  }

  const other = percentColumn(XLSX, [
    ['期', '批次', '规格', '收率'],
    ['2026-11', 'Z01', '甲', 0.10],
    ['2026-12', 'Z02', '乙', 0.20],
    ['2027-01', 'Z03', '甲', 0.30],
  ], 'D');
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, MAIN_SHEET);
  XLSX.utils.book_append_sheet(book, other, OTHER_SHEET);
  return book;
}

module.exports = { makeWorkbook, expected };
