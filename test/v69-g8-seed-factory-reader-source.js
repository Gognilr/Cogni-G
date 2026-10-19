'use strict';

const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/tools/seed-factory/service.ts'), 'utf8');

const failures = [];
function requireCondition(condition, message) {
  if (!condition) failures.push(message);
}

requireCondition(source.includes("createProcessHistorianReader(db, { processCode: PROCESS_CODE, purpose: 'display' })"),
  'seed factory must use a server-side reader bound to needle_coke and display purpose');
requireCondition(source.includes('reader.readProcessWindow(request)') && source.includes('reader.readFieldSeries({ ...request, fieldCode: options.fieldCode })'),
  'seed factory must read paged process and field-series canonical facts');
requireCondition(source.includes('removeReceiptContribution(db, Number(receiptId))'),
  'builtin timeline retirement must remove contributions before deleting receipt rows');
requireCondition(!/\b(?:FROM|JOIN|UPDATE|DELETE\s+FROM)\s+historian_samples\b/i.test(source),
  'seed factory must not use the retired historian_samples projection');
requireCondition(!/\b(?:FROM|JOIN|UPDATE|DELETE\s+FROM)\s+historian_observations\b/i.test(source),
  'seed factory must not query compact observation storage directly');
requireCondition(!/historian_samples\s*:\s*\(db\.prepare\([^)]*SELECT\s+id/i.test(source),
  'seed cleanup must not reinterpret legacy sample IDs as compact observation identities');

if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exitCode = 1;
} else {
  console.log('PASS seed-factory canonical reader and receipt cleanup source contract');
}
