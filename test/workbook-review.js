'use strict';
// 合成工作簿按产品读取器真实进出 Worker；没有伪造许可证、正式用户、真实资料或外发。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { makeWorkbook, expected } = require('./workbook-review-fixtures');
const { WorkbookReviewReader } = require('../dist/services/workbook-review-service');
const { safeXlsxIngestionService } = require('../dist/services/safe-xlsx-ingestion-service');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbook-review-'));
  const subject = {};
  const reader = new WorkbookReviewReader(require('./fixtures/workbook-review-synthetic-host.cjs'));
  const write = (variant, book = makeWorkbook(XLSX, variant)) => {
    const file = path.join(dir, variant + '.xlsx');
    XLSX.writeFile(book, file, { bookType: 'xlsx', cellStyles: true });
    return file;
  };
  const fixture = (file, extra = {}) => ({
    authorize: () => subject, pick: async () => file,
    selectSheet: async (names) => {
      assert.deepEqual(names, ['明细', '无关数据']);
      return 0;
    },
    ...extra,
  });
  const denied = async (input, code) => assert.rejects(reader.open(input), e => e.errorCode === code);
  const parse = safeXlsxIngestionService.parseFile;
  let loads = 0;
  try {
    const file = write('A');
    const original = fs.readFileSync(file);
    let picks = 0;
    safeXlsxIngestionService.parseFile = function (...args) { loads++; return parse.apply(this, args); };
    const counted = async () => { picks++; return file; };
    await denied(fixture(file, { authorize: () => null, pick: counted }), 'REVIEW_DENIED');
    await denied(fixture(file, { authorize: () => { throw Error('unavailable'); }, pick: counted }), 'REVIEW_UNAVAILABLE');
    assert.equal(picks, 0);
    await denied(fixture(file, { authorize: () => ({}), pick: counted }), 'REVIEW_DENIED');
    await denied(fixture(file, { pick: async () => null }), 'REVIEW_CANCELLED');
    assert.equal(loads, 0);
    const a = await reader.open(fixture(file));
    assert.deepEqual(Object.keys(a).sort(), ['sha256', 'sheet']);
    assert.equal(a.sheet.name, '明细');
    assert.equal(a.sheet.rows.length, expected.A.count + 1);
    assert.deepEqual(a.sheet.rowNumbers, Array.from({ length: 22 }, (_, i) => i + 1).filter(n => n !== 12));
    assert.equal(a.sheet.rows.at(-1)[3], 0.87);
    assert.equal(a.sheet.review.percentCells.length, 20);
    assert.ok(a.sheet.review.percentCells.includes(expected.A.lastCell));
    assert.deepEqual(original, fs.readFileSync(file));
    const tail = await reader.open(fixture(write('tail')));
    assert.equal(tail.sheet.rows.at(-1)[3], expected.tail.lastRawValue);
    assert.notEqual(a.sha256, tail.sha256);
    const other = await reader.open(fixture(file, { selectSheet: async () => 1 }));
    assert.equal(other.sheet.name, '无关数据');
    assert.equal(other.sheet.rows.length, 4);
    await denied(fixture(file, { selectSheet: async () => null }), 'REVIEW_CANCELLED');
    await denied(fixture(file, { selectSheet: async () => 2 }), 'REVIEW_SHEETS');
    for (const variant of ['formula', 'error', 'hidden', 'hidden-column', 'filter']) {
      await denied(fixture(write(variant)), ['formula', 'error'].includes(variant)
        ? 'REVIEW_UNVERIFIED_CELL' : 'REVIEW_VISIBILITY');
    }
    const zero = await reader.open(fixture(write('zero-blank')));
    assert.deepEqual(zero.sheet.rows.slice(-4).map(row => row[3]), [0.0054, 0, null, 0.87]);
    const offsetBook = XLSX.utils.book_new();
    const offset = { '!ref': 'D5:E7', D5:{ t:'s', v:'期' }, E5:{ t:'s', v:'量' },
      D6:{ t:'s', v:'甲' }, E6:{ t:'n', v:1 }, D7:{ t:'s', v:'乙' }, E7:{ t:'n', v:2 } };
    XLSX.utils.book_append_sheet(offsetBook, offset, '偏移');
    const positioned = await reader.open(fixture(write('offset', offsetBook)));
    assert.equal(positioned.sheet.review.firstColumn, 3);
    assert.deepEqual(positioned.sheet.rowNumbers, [5, 6, 7]);
    const hiddenSheet = makeWorkbook(XLSX);
    XLSX.utils.book_append_sheet(hiddenSheet, XLSX.utils.aoa_to_sheet([['列'], ['可见尾表']]), '第三张');
    XLSX.utils.book_set_sheet_visibility(hiddenSheet, 1, 1);
    const visible = await reader.open(fixture(write('hidden-sheet', hiddenSheet), {
      selectSheet: async names => names.join('/') === '明细/第三张' ? 1 : null,
    }));
    assert.equal(visible.sheet.name, '第三张');
    assert.equal(visible.sheet.rows[1][0], '可见尾表');
    const big = makeWorkbook(XLSX);
    big.Sheets['明细']['!ref'] = 'A1:D10002';
    big.Sheets['明细'].D10002 = { t: 'n', v: 1 };
    await denied(fixture(write('oversize', big)), 'REVIEW_SIZE');
    await denied(fixture(file, { selectSheet: async () => {
      fs.copyFileSync(path.join(dir, 'tail.xlsx'), file);
      return 0;
    } }), 'REVIEW_CHANGED');
    fs.writeFileSync(file, original);
    let checks = 0;
    await denied(fixture(file, { authorize: () => ++checks === 5 ? null : subject }), 'REVIEW_DENIED');
    assert.equal(checks, 5);
    let resume;
    const slow = reader.open(fixture(file, { pick: () => new Promise(resolve => { resume = resolve; }) }));
    const fast = reader.open(fixture(write('B')));
    resume(file);
    await assert.rejects(slow, e => e.errorCode === 'REVIEW_CANCELLED');
    assert.equal((await fast).sheet.rows[0][1], '收率');
    const abort = reader.open(fixture(file));
    await Promise.resolve();
    reader.cancel();
    await assert.rejects(abort, e => e.errorCode === 'REVIEW_CANCELLED');
    console.log('PASS workbook review 01: denied before picker/parser, real XLSX Worker, physical D22, visibility, invalidated source, stale request / cancellation');
  } finally {
    safeXlsxIngestionService.parseFile = parse;
    reader.cancel();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
