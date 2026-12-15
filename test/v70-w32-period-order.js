'use strict';
// 合成只读回执；核对真实表单的时期候选、手动选择和比较请求，不读任何工作簿。
const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const source = fs.readFileSync('src/renderer/pages/data-gateway/workbook-review.js', 'utf8');

(async () => {
  const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
  try {
    const page = await browser.newPage({ offline: true, locale: 'zh-CN' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setContent('<div id="page-data-gateway" class="active"><main id="root"></main></div>');
    await page.evaluate(() => {
      window.t = key => key;
      window.requests = [];
      window.generation = 0;
      window.api = { historian: { workbookReview: async req => {
        if (req.op === 'open') {
          const values = window.values;
          const sheet = { name: 'X', rowNumbers: [1, ...values.map((_, i) => i + 2)],
            review: { firstColumn: 1, percentCells: [] },
            rows: [['时期', '收率', '标识'], ...values.map((v, i) => [v, 90 + i, i ? 'P2' : 'P1'])] };
          return { ok: true, data: { id: 'read' + (++window.generation), sheet } };
        }
        if (req.op === 'verify' || req.op === 'status') return { ok: true, data: { allowed: true } };
        if (req.op === 'close') return { ok: true };
        if (req.op === 'compare') {
          window.requests.push([req.spec.before, req.spec.after]);
          return { ok: false, errorCode: 'REVIEW_PERIOD' };
        }
        throw Error(req.op);
      } } };
    });
    await page.addScriptTag({ content: source });
    await page.evaluate(() => window.GwWorkbookReview.render(document.querySelector('#root')));
    const field = key => page.locator('#gw-workbook-' + key);
    const selection = () => Promise.all(['before', 'after'].map(key => field(key).inputValue()));
    const cleared = async () => {
      for (const key of ['definition', 'coverage', 'basis']) assert.equal(await field(key).isChecked(), false);
    };
    const confirm = async () => {
      await field('details-summary').evaluate(el => { el.parentElement.open = true; });
      for (const key of ['definition', 'coverage', 'basis']) await field(key).check();
    };
    async function open(values, expected, hint) {
      await page.evaluate(v => { window.values = v; }, values);
      await field('open').click();
      await field('period-column').waitFor();
      assert.deepEqual(await selection(), expected);
      assert.match(await field('period-order').textContent(), hint);
      await cleared();
    }
    await open(['2026-01', '2025-12', '2026-01'], ['2025-12', '2026-01'], /按日历先后/);
    await field('unit').selectOption('number');
    await confirm();
    await field('compare').click();
    assert.deepEqual(await page.evaluate(() => requests), [['2025-12', '2026-01']]);
    await field('before').selectOption('2026-01');
    await cleared();
    await field('after').selectOption('2025-12');
    assert.match(await field('period-order').textContent(), /手动调整/);
    await confirm();
    await field('compare').click();
    assert.deepEqual(await page.evaluate(() => requests[1]), ['2026-01', '2025-12']);
    await field('period-column').selectOption('2');
    await cleared();
    assert.deepEqual(await selection(), ['P1', 'P2']);
    await confirm();
    await open(['2025-12', '2026-01'], ['2025-12', '2026-01'], /按日历先后/);
    await open(['2024-03-01', '2024-02-29'], ['2024-02-29', '2024-03-01'], /按日历先后/);
    await open(['2027-01-01T00:00:00','2026-12-31T21:00:00'],['2026-12-31T21:00:00','2027-01-01T00:00:00'],/按日历先后/);
    await open(['2026-12-31T21:00:00.875','2026-12-31T21:00:00.125'],['2026-12-31T21:00:00.125','2026-12-31T21:00:00.875'],/按日历先后/);
    for (const pair of [['2026-12-31T21:00:00','2026-12-31'],['2026-12-31T25:00:00','2026-12-31T21:00:00'],
      ['2026-12-31T21:00:00Z','2026-12-31T17:00:00Z'],['2026-12-31T21:00:00.125','2026-12-31T21:00:00'],['前', '后'], ['P1', 'P2'], ['B', 'A'], [46123, 46122], ['2026-03-01', '2026-02-29'],
      ['2026-12', '2026-01-03'], ['2026-13', '2026-04'], ['2026-9', '2026-01'], ['2026/12', '2026/01']]) {
      await open(pair, pair.map(String), /仅按表中出现顺序/);
    }
    await open(['2026-03', '2026-02', '2026-01'], ['', ''], /手动选择/);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => requests.length), 2);
    console.log('PASS period order, manual reversal, confirmation reset and sheet changes');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
