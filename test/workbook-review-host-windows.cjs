'use strict';
// Explicit Windows release gate, not a source-only pass. Requires the approved installed runtime
// and the same reviewed pin. Never accepts a workbook, memory budget or transport from argv.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const XLSX = require('xlsx');
const { makeWorkbook, expected } = require('./workbook-review-fixtures');
const { WorkbookReviewReader } = require('../dist/services/workbook-review-service');
const { runReviewJob } = require('../dist/services/workbook-review-host');
const { readReviewPolicy, verifyReviewFiles, WORKBOOK_RUNTIME_DIR, WORKBOOK_RELEASE_PIN } =
  require('../dist/services/workbook-review-release');

async function verify() {
  assert(process.platform === 'win32' && process.arch === 'x64' && WORKBOOK_RELEASE_PIN, 'approved x64 installation required');
  assert.equal(process.argv.length, 3);
  assert(path.isAbsolute(process.argv[2]));
  const dir = path.join(process.argv[2], 'resources', WORKBOOK_RUNTIME_DIR);
  const policy = readReviewPolicy(dir, require('../package.json').version, WORKBOOK_RELEASE_PIN);
  assert(parseInt(os.release().split('.')[2], 10) >= policy.minWindowsBuild && os.totalmem() >= policy.minPhysicalBytes);
  await verifyReviewFiles(dir, policy);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'review-host-native-'));
  const p = path.join(temp, 'synthetic.xlsx');
  try {
    const session = {};
    const source = { authorize: () => session, pick: async () => p, selectSheet: async () => 0 };
    const reads = [];
    let cancelOnLoad = false;
    const reader = new WorkbookReviewReader({
      ready() { readReviewPolicy(dir, policy.appVersion, WORKBOOK_RELEASE_PIN); },
      parse(req) {
        return runReviewJob({ ...req, load() {
          reads.push(req.review);
          const input = req.load();
          if (cancelOnLoad) reader.cancel();
          return input;
        } }, { dir, policy });
      },
    });
    XLSX.writeFile(makeWorkbook(XLSX, 'A'), p, { cellStyles: true });
    const result = await reader.open(source);
    assert.deepEqual(reads, ['sheets', 'detail']);
    assert.equal(result.sheet.rows.length, expected.A.count + 1);
    assert.deepEqual(Object.keys(result).sort(), ['sha256', 'sheet']);
    assert(result.sheet.review.percentCells.includes(expected.A.lastCell));
    cancelOnLoad = true;
    await assert.rejects(reader.open(source), e => e.errorCode === 'REVIEW_CANCELLED');
    assert.deepEqual(reads, ['sheets', 'detail', 'sheets']);
    assert.deepEqual(fs.readdirSync(temp), ['synthetic.xlsx']);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
verify().catch(() => { console.error('Restricted reader installation not verified'); process.exitCode = 1; });
