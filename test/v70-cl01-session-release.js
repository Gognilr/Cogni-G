'use strict';
// Node 24, after tsc. Real auth gate, session setters, review reader and repair scan.
// IPC transport, file picker/worker, review permission and accounts are synthetic.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE scaleup_projects(id INTEGER PRIMARY KEY); CREATE TABLE scaleup_levels(id INTEGER PRIMARY KEY, project_id INTEGER);');
const handlers = new Map();
let parse, pick;
function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('electron', { ipcMain: { handle(name, fn) { assert.ok(!handlers.has(name)); handlers.set(name, fn); } } });
stub('../dist/main/database', { getDatabase: () => db });
stub('../dist/main/logger', { makeLogger: () => ({ error: assert.fail }) });
stub('../dist/repositories/user-repository', { userRepository: { countAll: () => 2 } });
stub('../dist/services/workbook-review-host', { installedReviewHost: { ready() {}, parse: assert.fail } });
stub('../dist/services/safe-xlsx-ingestion-service', {
  safeXlsxIngestionService: { parseFile: (_path, opts) => parse(opts) },
});
for (const path of ['main/sandbox-mode', 'services/license-service', 'services/workbook-review-access',
  'services/ml-engine-orchestrator', 'services/historian-import-service', 'services/file-adapters',
  'services/production-batch-access-service', 'repositories/audit-repository',
  'repositories/task-repository', 'repositories/settings-repository']) stub('../dist/' + path, {});

const identity = require('../dist/main/ipc-context');
const ctx = identity.createIpcContext();
const { withAuthGate } = require('../dist/main/ipc-auth-gate');
const { referentialIntegrityService: integrity } = require('../dist/services/referential-integrity-service');
const alice = { id: 1, username: 'a', role: 'operator' }, bob = { ...alice, id: 2, username: 'b' };
const access = { permit() { ctx.requireAuth(); return { session: ctx.currentUser(), grantId: 'temporary' }; } };
withAuthGate(() => {
  require('../dist/main/ipc/auth').registerAuthHandlers(ctx);
  require('../dist/main/ipc/integrity').registerIntegrityHandlers(ctx);
  require('../dist/main/ipc/historian').registerWorkbookReviewHandlers(ctx, access, () => pick());
});
const call = (channel, ...args) => handlers.get(channel)({}, ...args);
const review = (op, id) => call('historian:workbookReview', id ? { op, id } : { op });
const checkDenied = (r, code) => {
  assert.equal(r.ok, false);
  assert.equal(r.errorCode, code);
  assert.equal(r.data, undefined);
};
function refresh(active) {
  const r = call('integrity:refreshRepairMode');
  assert.equal(r.ok, true);
  assert.equal(r.data.repair_mode.active, active);
}
function begin(t) {
  identity.setCurrentUser(alice);
  pick = async () => 'synthetic-only';
  parse = async opts => opts.review === 'sheets'
    ? { sha256: 'synthetic', allSheetNames: ['A'], reviewSheetIndexes: [0] }
    : { sha256: 'synthetic', sheets: [{ name: 'A', review: { firstColumn: 0, percentCells: [] },
        rowNumbers: [1], rows: [['synthetic']], truncated: false }] };
  const timers = new Set();
  const schedule = global.setTimeout, cancel = global.clearTimeout;
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => {
    if (ms !== 900000) return schedule(fn, ms, ...args);
    const timer = { fire: fn, unref() {} };
    timers.add(timer);
    return timer;
  });
  t.mock.method(global, 'clearTimeout', timer => { if (!timers.delete(timer)) cancel(timer); });
  t.after(async () => {
    db.exec('DELETE FROM scaleup_levels');
    identity.setCurrentUser(alice);
    refresh(false);
    await review('close');
    identity.setCurrentUser(null);
  });
  return timers;
}
async function open() {
  const r = await review('open');
  assert.equal(r.ok, true, r.errorCode);
  assert.ok(r.data.id);
  return r.data.id;
}
const events = {
  lock() { identity.setIsAuthenticated(false); return 'UNAUTHORIZED'; },
  logout() { assert.equal(call('auth:lock'), true); return 'UNAUTHORIZED'; },
  switch() { identity.setCurrentUser(bob); },
  relogin() { identity.setCurrentUser({ ...alice }); },
  repair() {
    db.exec('INSERT INTO scaleup_levels VALUES(1,404)');
    assert.equal(call('integrity:orphanReport').data.report.repair_mode.active, true);
    return 'DATABASE_REPAIR_MODE';
  },
};
function resume() {
  db.exec('DELETE FROM scaleup_levels');
  identity.setCurrentUser(alice); // same reference: the explicit end must win even over an ABA
  refresh(false);
}
for (const [label, invalidate] of Object.entries(events)) {
  test('retire active immediately: ' + label, async t => {
    const timers = begin(t);
    const id = await open();
    assert.equal(timers.size, 1);
    const [oldTimer] = timers;
    const blocked = invalidate();
    const retired = timers.size === 0;
    if (blocked) checkDenied(await review('close'), blocked);
    resume();
    assert.ok(retired, 'the review timer survived the boundary');
    checkDenied(await review('verify', id), 'REVIEW_CHANGED');
    const next = await open();
    oldTimer.fire(); // already queued callback must not take the replacement with it
    assert.equal((await review('verify', next)).ok, true);
  });
  test('cancel in-flight immediately and discard late worker result: ' + label, async t => {
    const timers = begin(t);
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const normal = parse;
    parse = async opts => {
      if (opts.review === 'detail') { started.resolve(opts.signal); await release.promise; }
      return normal(opts);
    };
    const previous = review('open');
    const signal = await started.promise;
    const blocked = invalidate();
    const abortedAtBoundary = signal.aborted;
    if (blocked) checkDenied(await review('close'), blocked);
    resume();
    parse = normal;
    const next = await open();
    release.resolve();
    checkDenied(await previous, 'REVIEW_CANCELLED');
    assert.equal((await review('verify', next)).ok, true);
    assert.equal(timers.size, 1);
    assert.equal(abortedAtBoundary, true, 'reader not cancelled until the next open');
  });
}
test('repair start and end while picker is open: late choice never starts parsing', async t => {
  begin(t);
  const choice = Promise.withResolvers();
  pick = () => choice.promise;
  let reads = 0;
  const normal = parse;
  parse = opts => { reads++; return normal(opts); };
  const pending = review('open');
  events.repair();
  resume();
  choice.resolve('late');
  checkDenied(await pending, 'REVIEW_CANCELLED');
  assert.equal(reads, 0);
});
test('benign refresh, no-op setters and expiry; no accumulation after close', async t => {
  const timers = begin(t);
  const id = await open();
  identity.setCurrentUser(alice);
  identity.setIsAuthenticated(true);
  refresh(false);
  assert.equal((await review('verify', id)).ok, true);
  const [timer] = timers;
  timer.fire();
  checkDenied(await review('verify', id), 'REVIEW_CHANGED');
  for (let i = 0; i < 12; ++i) {
    await open();
    assert.equal((await review('close')).ok, true);
  }
  assert.equal(timers.size, 0);
});
