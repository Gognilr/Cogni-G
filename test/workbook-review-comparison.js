'use strict';
// 在真实 XLSX Reader 上跑合成夹具；不触达正式 IPC、数据写入或许可证。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { compareWorkbook } = require('../dist/services/workbook-review-comparison');
const { WorkbookReviewReader } = require('../dist/services/workbook-review-service');
const { makeWorkbook, expected } = require('./workbook-review-fixtures');

const config = {
  period: 0, metric: 3, batch: 1, group: 2, before: '2026-11', after: '2026-12',
  unit: 'percent', sameDefinition: true, sameCoverage: true,
};
const emptyPeriod = { before: '未录', after: '2026-12' };

function close(actual, want) {
  assert.equal(typeof actual, 'number');
  assert.ok(Math.abs(actual - want) < 1e-10, String(actual) + ' != ' + String(want));
}
function refuses(fn, code) {
  assert.throws(fn, err => err.errorCode === code);
}
function verify(result, want) {
  close(result.before, want.beforePct);
  close(result.after, want.afterPct);
  close(result.delta, want.deltaPp);
  close(result.fixedMixAfter, want.fixedMixAfterPct);
  assert.equal(result.sources.length, want.count);
  assert.equal(result.sources.at(-1).address, want.lastCell);
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbr-comparison-'));
  const reader = new WorkbookReviewReader(require('./fixtures/workbook-review-synthetic-host.cjs'));
  const session = {};
  let seq = 0;
  const open = async (variant, book = makeWorkbook(XLSX, variant)) => {
    const file = path.join(dir, 'case-' + (++seq) + '.xlsx');
    XLSX.writeFile(book, file, { bookType: 'xlsx', cellStyles: true });
    const input = await reader.open({
      authorize: () => session,
      pick: async () => file,
      selectSheet: async names => { assert.equal(names[0], '明细'); return 0; },
    });
    return input;
  };
  try {
    const a = await open('A');
    const result = compareWorkbook(a, config);
    verify(result, expected.A);
    assert.equal(result.beforeN, 10);
    assert.equal(result.afterN, 10);
    for (const item of result.groups) {
      const g = expected.A.groups[item.name];
      assert.equal(item.beforeN, g.beforeCount);
      assert.equal(item.afterN, g.afterCount);
      close(item.before, g.beforePct);
      close(item.after, g.afterPct);
    }
    assert.ok(result.warnings.includes('REVIEW_SMALL_GROUP_SAMPLE'));
    assert.ok(result.warnings.includes('REVIEW_TOTAL_UNCONFIRMED'));
    assert.equal(result.totalBefore, null);
    assert.equal(result.totalAfter, null);
    assert.ok(!result.sources.some(source => source.address === 'D12'));
    assert.equal(result.sources.at(-1).period, '2026-12');

    const tail = compareWorkbook(await open('tail'), config);
    verify(tail, expected.tail);
    close(tail.sources.at(-1).value, 67);

    const b = await open('B');
    const bConfig = { ...config, period: 2, metric: 1, batch: 4, group: 3, before: '2026-12', after: '2027-01' };
    const switched = compareWorkbook(b, bConfig);
    verify(switched, expected.B);
    assert.deepEqual(switched.sources.map(cell => cell.address), ['B2', 'B3', 'B4', 'B5']);
    refuses(() => compareWorkbook(b, { ...bConfig, sameDefinition: false }), 'REVIEW_DEFINITION');
    refuses(() => compareWorkbook(b, { ...bConfig, sameCoverage: false }), 'REVIEW_COVERAGE');
    refuses(() => compareWorkbook(b, config), 'REVIEW_NO_COMPARABLE_ROWS');
    refuses(() => compareWorkbook(a, { ...config, ...emptyPeriod }), 'REVIEW_NO_COMPARABLE_ROWS');
    refuses(() => compareWorkbook(a, { ...config, unit: 'number' }), 'REVIEW_UNIT');
    refuses(() => compareWorkbook(a, { ...config, metric: config.period }), 'REVIEW_COLUMNS');

    const zero = compareWorkbook(await open('zero-blank'), config);
    close(zero.sources.find(cell => cell.address === 'D19').value, 0.54);
    assert.equal(zero.sources.find(cell => cell.address === 'D20').value, 0);
    assert.deepEqual(zero.excluded, [{ row: 21, reason: 'METRIC_MISSING' }]);
    assert.equal(zero.afterN, 9);
    assert.equal(zero.fixedMixAfter, null);
    const duplicate = await open('duplicate');
    refuses(() => compareWorkbook(duplicate, config), 'REVIEW_BATCH_IDENTITY');
    assert.ok(compareWorkbook(duplicate, { ...config, batch: undefined }).warnings.includes('REVIEW_BY_ROWS'));

    const missing = makeWorkbook(XLSX, 'A');
    for (let n = 15; n <= 22; n++) missing.Sheets['明细']['C' + n].v = '甲';
    const missingResult = compareWorkbook(await open('A', missing), config);
    assert.equal(missingResult.fixedMixAfter, null);
    assert.equal(missingResult.groups.find(group => group.name === '乙').afterN, 0);
    assert.ok(missingResult.warnings.includes('REVIEW_FIXED_MIX_INCOMPLETE'));
    assert.equal(compareWorkbook(a, { ...config, group: undefined }).groups.length, 0);

    const ratioSheet = () => {
      const book = XLSX.utils.book_new();
      // 从 C1 开始，验证列列表索引与实际原格之间的偏移。
      const sheet = {};
      XLSX.utils.sheet_add_aoa(sheet, [
        ['期', '批次', '收率', '产出 kg', '投入 kg'],
        ['甲期', '01', 0.96, 96, 100], ['甲期', '02', 0.86, 172, 200],
        ['乙期', '03', 0.90, 90, 100], ['乙期', '04', 0.80, 160, 200],
      ], { origin: 'C1' });
      sheet['!ref'] = 'C1:G5';
      for (let row = 2; row <= 5; row++) sheet['E' + row].z = '0.00%';
      XLSX.utils.book_append_sheet(book, sheet, '明细');
      return book;
    };
    const ratioConfig = {
      ...config, group: undefined, before: '甲期', after: '乙期', metric: 2,
      numerator: 3, denominator: 4, sameBasis: true,
    };
    const ratio = await open('A', ratioSheet());
    const both = compareWorkbook(ratio, ratioConfig);
    close(both.before, 91);
    close(both.totalBefore, 268 / 300 * 100);
    close(both.after, 85);
    close(both.totalAfter, 250 / 300 * 100);
    assert.deepEqual(both.sources.map(src => src.address), ['E2', 'E3', 'E4', 'E5']);
    assert.equal(compareWorkbook(ratio, { ...ratioConfig, sameBasis: false }).totalBefore, null);
    for (const v of [0, null]) {
      const invalid = ratioSheet();
      if (v === null) delete invalid.Sheets['明细'].G3;
      else invalid.Sheets['明细'].G3.v = v;
      const raw = compareWorkbook(await open('A', invalid), ratioConfig);
      close(raw.before, 91);
      assert.equal(raw.totalBefore, null);
      assert.ok(raw.warnings.includes('REVIEW_TOTAL_BEFORE_INVALID'));
      close(raw.totalAfter, 250 / 300 * 100);
    }
    console.log('PASS workbook review 02: T03–06, real synthetic XLSX, rollup, contrast, original-row trace and rejection');
  } finally {
    reader.cancel();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
