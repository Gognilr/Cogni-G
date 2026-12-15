'use strict';
// Bundle this file and its pinned dependencies as a single self-contained, read-only entry.
// Only anonymous bounded pipes; no workbook path, worksheet name or key material on argv.
const { createHash } = require('node:crypto');
const { assertZipBudget } = require('../../dist/services/safe-xlsx-ingestion-service');
const { readReviewBuffer } = require('../../dist/services/xlsx-parse-worker');
const { REVIEW_BUDGET, MAX_REVIEW_OUTPUT } = require('../../dist/services/workbook-review-limits');

async function read() {
  const nonce = process.argv[2];
  if (process.argv.length !== 3 || !/^[0-9a-f]{48}$/.test(nonce) ||
      !process.permission || !process.execArgv.includes('--permission') ||
      process.permission.has('fs.write') || process.versions.node !== '24.14.1') {
    throw Error('unsupported');
  }
  const chunks = [];
  let size = 0;
  for await (const data of process.stdin) {
    size += data.length;
    if (size > REVIEW_BUDGET.maxFileBytes + 512) throw Error('length');
    chunks.push(data);
  }
  const frame = Buffer.concat(chunks, size);
  const at = frame.indexOf(10);
  if (at < 1 || at > 511) throw Error('header');
  const { nonce: token, protocol, sha256, review, sheet, length } = JSON.parse(frame.subarray(0, at).toString('utf8'));
  const data = frame.subarray(at + 1);
  if (token !== nonce || protocol !== 'cogni-review.v1' ||
      !(review === 'sheets' ? sheet === null :
          review === 'detail' && Number.isSafeInteger(sheet) && sheet >= 0 && sheet < 256) ||
      length !== data.length || length < 1 || length > REVIEW_BUDGET.maxFileBytes ||
      createHash('sha256').update(data).digest('hex') !== sha256) throw Error('binding');
  let value;
  try {
    assertZipBudget(data);
    value = await readReviewBuffer(data, review, sheet);
  } catch (error) {
    value = { ok: false, errorCode: error?.errorCode || 'REVIEW_READ_FAILED' };
  }
  const result = Buffer.from(JSON.stringify({ nonce, protocol, sha256, review, sheet, ...value }) + '\n');
  if (result.length > MAX_REVIEW_OUTPUT - 256) throw Error('output');
  process.stdout.write(result);
}
read().catch(() => { process.exitCode = 72; });
