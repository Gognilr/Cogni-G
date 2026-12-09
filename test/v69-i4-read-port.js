'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { HistorianFieldReadService, wallTimeToEpochSeconds, epochSecondsToWallTime } = require(process.env.I4_READ_PORT_COMPILED || '../dist/services/historian-field-read-service');

const baseContribution = (receiptId, value, extra = {}) => ({
  receiptId, value, processCode: 'fcc', dataOrigin: 'IMPORTED', currentBindingRevision: 7, ...extra,
});
const baseFact = (extra = {}) => ({
  fieldCode: 'fcc_cat_to_oil', sampledAt: '2026-10-16T12:00:00', canonicalValue: 10,
  winnerReceiptId: 1, canonicalSourceReceiptIds: [1, 2], completeContributions: true,
  fieldScope: { kind: 'process', processCode: 'fcc' },
  contributions: [baseContribution(1, 10), baseContribution(2, 10)],
  conflicts: [], correctedWindows: [], ...extra,
});
const request = (extra = {}) => ({
  processCode: 'fcc', start: '2026-10-16T00:00:00', end: '2026-10-17T00:00:00',
  allowedBatchIds: [1, 2], purpose: 'task', pageSize: 20, ...extra,
});

function main() {
  if (process.env.I4_READ_PORT_NEGATIVE_CONTROL === 'unsafe-winner') {
    const compiledPath = process.env.I4_READ_PORT_COMPILED;
    const scratchPath = process.env.I4_READ_PORT_SCRATCH;
    assert.ok(compiledPath && scratchPath, 'negative control requires compiled service and scratch directory');
    const source = fs.readFileSync(compiledPath, 'utf8');
    const unsafePath = path.join(scratchPath, 'negative-control-unsafe-service.js');
    const unsafeSource = source
      .replace('if (!winnerAllowed) {', 'if (false) {')
      .replace('if (!sources.some(source => source.receiptId === fact.winnerReceiptId)) {', 'if (false) {');
    assert.notEqual(unsafeSource, source, 'NEGATIVE_CONTROL_MUTATION_APPLIED');
    fs.writeFileSync(unsafePath, unsafeSource);
    const childEnv = { ...process.env, I4_READ_PORT_COMPILED: unsafePath };
    delete childEnv.I4_READ_PORT_NEGATIVE_CONTROL;
    const child = spawnSync(process.execPath, [__filename], { env: childEnv, encoding: 'utf8' });
    fs.writeFileSync(path.join(scratchPath, 'mock-negative-child.exit'), String(child.status) + '\n');
    fs.writeFileSync(path.join(scratchPath, 'mock-negative-child.log'), child.stdout + '\n' + child.stderr);
    assert.notEqual(child.status, 0, 'NEGATIVE_CONTROL_EXPECTED_GATE_FAILURE');
    assert.match(child.stderr, /unauthorized canonical winner must fail-close the whole key/, 'NEGATIVE_CONTROL_EXPECTED_NAMED_ASSERTION');
    console.log('V69_I4_READ_PORT_NEGATIVE_CONTROL=EXPECTED_FAILURE');
    return;
  }

  assert.equal(epochSecondsToWallTime(wallTimeToEpochSeconds('2024-02-29T23:59:59')), '2024-02-29T23:59:59');
  assert.throws(() => wallTimeToEpochSeconds('2026-02-29T00:00:00'), /TIMESTAMP_INVALID/);
  assert.throws(() => wallTimeToEpochSeconds('2026-01-01T24:00:00'), /TIMESTAMP_INVALID/);

  let lastFilter;
  const service = new HistorianFieldReadService({ readPage(filter) {
    lastFilter = filter;
    return { facts: [baseFact()], hasMore: true, nextCursor: 'opaque-page-token' };
  } });
  const normal = service.readProcessWindow(request());
  assert.equal(lastFilter.pageSize, 20);
  assert.equal(lastFilter.order, undefined, 'omitted order remains the adapter default ascending order');
  assert.equal(normal.points.length, 1);
  assert.deepEqual(normal.points[0].sources.map(source => source.receiptId), [1, 2]);
  assert.equal(normal.points[0].sources[0].currentBindingRevision, 7);
  assert.equal(normal.nextCursor, 'opaque-page-token');
  assert.equal(JSON.stringify(normal).includes('observationId'), false);
  assert.equal(JSON.stringify(normal).includes('historian_samples'), false);

  const candidateNotSource = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({
    canonicalSourceReceiptIds: [1],
  })], hasMore: false, nextCursor: null }) });
  const sourceProof = candidateNotSource.readProcessWindow(request());
  assert.deepEqual(sourceProof.points[0].sources.map(source => source.receiptId), [1],
    'equal-valued candidates do not become canonical sources unless stored in observation_sources');

  const outOfWindow = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({ sampledAt: '2026-10-18T00:00:00' })], hasMore: false, nextCursor: null }) });
  const rangeResult = outOfWindow.readProcessWindow(request());
  assert.equal(rangeResult.points.length, 0, 'adapter rows outside the requested window are rejected');
  assert.equal(rangeResult.counts.excludedOutsideRange, 1);

  const wrongField = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({ fieldCode: 'fcc_feed_preheat_temp' })], hasMore: false, nextCursor: null }) });
  const fieldResult = wrongField.readFieldSeries({ ...request(), fieldCode: 'fcc_cat_to_oil' });
  assert.equal(fieldResult.points.length, 0, 'field series cannot trust adapter filter alone');
  assert.equal(fieldResult.counts.excludedQueryMismatch, 1);

  const noAcl = new HistorianFieldReadService({ readPage: () => ({
    facts: [baseFact({ winnerReceiptId: 3, canonicalSourceReceiptIds: [3], contributions: [baseContribution(3, 10), baseContribution(1, 11)] })],
    hasMore: false, nextCursor: null,
  }) });
  const deniedWinner = noAcl.readProcessWindow(request({ allowedBatchIds: [1] }));
  assert.equal(deniedWinner.points.length, 0, 'unauthorized canonical winner must fail-close the whole key');
  assert.equal(deniedWinner.counts.excludedInvalidWinner, 1);

  const incomplete = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({ completeContributions: false })], hasMore: false, nextCursor: null }) });
  const incompleteResult = incomplete.readProcessWindow(request());
  assert.equal(incompleteResult.points.length, 0);
  assert.equal(incompleteResult.counts.excludedIncompleteContributions, 1);

  const nonFiniteCanonical = new HistorianFieldReadService({ readPage: () => ({
    facts: [baseFact({ canonicalValue: Infinity })], hasMore: false, nextCursor: null,
  }) });
  const nonFiniteResult = nonFiniteCanonical.readProcessWindow(request());
  assert.equal(nonFiniteResult.points.length, 0, 'non-finite canonical values fail closed at the read boundary');
  assert.equal(nonFiniteResult.counts.excludedInvalidCanonicalValue, 1);
  const nonFiniteContribution = new HistorianFieldReadService({ readPage: () => ({
    facts: [baseFact({ contributions: [baseContribution(1, Infinity)] })], hasMore: false, nextCursor: null,
  }) });
  const nonFiniteContributionResult = nonFiniteContribution.readProcessWindow(request());
  assert.equal(nonFiniteContributionResult.points.length, 0, 'non-finite contribution values fail closed');
  assert.equal(nonFiniteContributionResult.counts.excludedIncompleteContributions, 1);

  const scopeLeak = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({
    fieldScope: { kind: 'shared', applicableProcessCodes: ['coking'] },
  })], hasMore: false, nextCursor: null }) });
  const scopeResult = scopeLeak.readProcessWindow(request());
  assert.equal(scopeResult.points.length, 0, 'shared must explicitly apply to requested process');

  const conflict = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({
    canonicalSourceReceiptIds: [1],
    contributions: [baseContribution(1, 10), baseContribution(2, 11), baseContribution(3, 12, { dataOrigin: 'MYSTERY' })],
    conflicts: [
      { status: 'OPEN', existingReceiptId: 1, incomingReceiptId: 2, existingValue: 10, incomingValue: 11 },
      { status: 'OPEN', existingReceiptId: 1, incomingReceiptId: 3, existingValue: 10, incomingValue: 12 },
      { status: 'RESOLVED', existingReceiptId: 1, incomingReceiptId: 2, existingValue: 10, incomingValue: 11 },
    ],
  })], hasMore: false, nextCursor: null }) });
  const conflictResult = conflict.readProcessWindow(request({ allowedBatchIds: [1, 2, 3] }));
  assert.equal(conflictResult.points[0].openConflicts.length, 1, 'only OPEN conflict with both admitted sources is visible');
  assert.equal(conflictResult.points[0].openConflicts[0].incomingReceiptId, 2);
  assert.equal(conflictResult.counts.excludedIneligibleOrigin, 1);
  assert.equal(conflictResult.counts.suppressedConflicts, 2);

  const correctedFact = baseFact({ correctedWindows: [{ windowId: 91, batchId: 2, processCode: 'fcc', dataOrigin: 'IMPORTED', start: '2026-10-16T11:00:00', end: '2026-10-16T13:00:00' }] });
  const corrected = new HistorianFieldReadService({ readPage: () => ({ facts: [correctedFact], hasMore: false, nextCursor: null }) });
  const preview = corrected.readProcessWindow(request({ allowedBatchIds: [1, 2], purpose: 'preview' }));
  assert.equal(preview.points.length, 1, 'task/preview preserve canonical facts');
  assert.equal(preview.points[0].correctedWindows.length, 1);
  const training = corrected.readProcessWindow(request({ allowedBatchIds: [1, 2], purpose: 'training' }));
  assert.equal(training.points.length, 1, 'training retains exact canonical backing from the unaffected receipt');
  assert.deepEqual(training.points[0].sources.map(source => source.receiptId), [1]);
  assert.equal(training.counts.excludedCorrectedWindow, 0);
  const staleReceipt = corrected.readReceiptContribution(request({ allowedBatchIds: [1, 2], purpose: 'training', batchId: 2 }));
  assert.equal(staleReceipt.points.length, 0, 'training cannot use the corrected receipt itself');
  assert.equal(staleReceipt.counts.excludedCorrectedWindow, 1);
  const forbiddenWindow = corrected.readProcessWindow(request({ allowedBatchIds: [1], purpose: 'preview' }));
  assert.equal(forbiddenWindow.points[0].correctedWindows.length, 0, 'unapproved window metadata is not leaked');

  const receipt = service.readReceiptContribution(request({ batchId: 2 }));
  assert.equal(lastFilter.receiptId, 2);
  assert.deepEqual(receipt.points[0].receiptContributions, [
    { receiptId: 2, value: 10, supportsCanonical: true, currentBindingRevision: 7 },
  ]);

  const selfConflictService = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({
    canonicalSourceReceiptIds: [1],
    contributions: [baseContribution(1, 10), baseContribution(1, 9)],
    conflicts: [{ status: 'OPEN', existingReceiptId: 1, incomingReceiptId: 1, existingValue: 10, incomingValue: 9 }],
  })], hasMore: false, nextCursor: null }) });
  const selfConflict = selfConflictService.readProcessWindow(request({ allowedBatchIds: [1] }));
  assert.equal(selfConflict.points.length, 1, 'one receipt may contribute canonical and conflicting values at one key');
  assert.deepEqual(selfConflict.points[0].sources.map(source => source.receiptId), [1], 'canonical source receipt is de-duplicated');
  assert.deepEqual(selfConflict.points[0].openConflicts, [
    { existingReceiptId: 1, incomingReceiptId: 1, existingValue: 10, incomingValue: 9 },
  ], 'same-receipt OPEN conflict is retained by receipt/value pair');
  const selfReceipt = selfConflictService.readReceiptContribution(request({ allowedBatchIds: [1], batchId: 1 }));
  assert.deepEqual(selfReceipt.points[0].receiptContributions.map(item => item.value), [9, 10]);
  assert.equal(selfReceipt.points[0].receiptContributions.find(item => item.value === 9).supportsCanonical, false,
    'same-valued rejected candidates do not count as canonical support unless observation_sources records them');

  const display = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact({
    canonicalSourceReceiptIds: [1], contributions: [baseContribution(1, 10, { dataOrigin: 'SYNTHETIC_DEMO' })],
  })], hasMore: false, nextCursor: null }) });
  assert.equal(display.readProcessWindow(request({ allowedBatchIds: [1] })).points.length, 0,
    'task purpose remains production-only');
  assert.equal(display.readProcessWindow(request({ allowedBatchIds: [1], purpose: 'display' })).points.length, 1,
    'display purpose explicitly admits synthetic demo origin');
  let descendingFilter;
  new HistorianFieldReadService({ readPage(filter) { descendingFilter = filter; return { facts: [baseFact()], hasMore: false, nextCursor: null }; } })
    .readProcessWindow(request({ order: 'desc' }));
  assert.equal(descendingFilter.order, 'desc', 'requested ordering reaches the storage adapter');
  assert.throws(() => service.readProcessWindow(request({ order: 'sideways' })), /ORDER_INVALID/);

  const overflowing = new HistorianFieldReadService({ readPage: () => ({ facts: [baseFact(), baseFact({ fieldCode: 'fcc_feed_preheat_temp', sampledAt: '2026-10-16T12:01:00' })], hasMore: false, nextCursor: null }) });
  assert.throws(() => overflowing.readProcessWindow(request({ pageSize: 1 })), /PAGE_OVERFLOW/);
  assert.throws(() => service.readProcessWindow(request({ purpose: undefined })), /PURPOSE_INVALID/);
  assert.throws(() => service.readProcessWindow(request({ allowedBatchIds: null })), /ALLOWED_BATCH_IDS_REQUIRED/);
  assert.throws(() => service.readProcessWindow(request({ pageSize: 0 })), /PAGE_SIZE_INVALID/);

  console.log('V69_I4_READ_PORT_GATE=PASS');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || String(error));
  process.exitCode = 1;
}
