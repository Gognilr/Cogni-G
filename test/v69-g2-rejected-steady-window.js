'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src/services/historian-import-service.ts'), 'utf8');
const start = source.indexOf('  detectSteadyWindows(');
const end = source.indexOf('  backfillSteadyWindowProcess()', start);
assert.ok(start >= 0 && end > start, 'G2 fixture must locate the production steady-window detector');
const detector = source.slice(start, end);
const rejectedLookup = /SELECT\s+1\s+FROM\s+steady_state_windows[\s\S]*?status\s*=\s*'rejected'[\s\S]*?batch_id\s*=\s*\?[\s\S]*?win_start\s*=\s*\?[\s\S]*?win_end\s*=\s*\?[\s\S]*?process_code\s+IS\s+\?/i;
assert.match(detector, rejectedLookup,
  'G2_REJECTED_STEADY_WINDOW_NOT_REGENERATED: detector must identify the exact rejected batch/window/process key');
const lookupAt = detector.search(rejectedLookup);
const candidateAt = detector.indexOf("insert.run(batchId, winStart, winEnd, JSON.stringify(stats), 'candidate'");
const guard = detector.slice(lookupAt, candidateAt);
assert.ok(candidateAt > lookupAt && /findRejectedWindow|getRejectedWindow|rejectedWindow/i.test(guard) && /continue/.test(guard),
  'G2_REJECTED_STEADY_WINDOW_NOT_REGENERATED: same rejected interval must be skipped before candidate insert');
console.log('PASS G2_REJECTED_STEADY_WINDOW_NOT_REGENERATED');
