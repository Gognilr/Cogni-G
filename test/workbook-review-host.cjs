'use strict';
// Run at the final gate after the ordinary build. Transport fixtures do not qualify a Windows release.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { WorkbookReviewReader } = require('../dist/services/workbook-review-service');
const { safeXlsxIngestionService } = require('../dist/services/safe-xlsx-ingestion-service');
const { runReviewJob } = require('../dist/services/workbook-review-host');
const { verifyReviewFiles, readReviewPolicy, RUNTIME_FILES } = require('../dist/services/workbook-review-release');
const { REVIEW_BUDGET } = require('../dist/services/workbook-review-limits');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const bytes = Buffer.from('synthetic');
const example = () => ({
  protocol: 'cogni-review.v1', platform: 'win32-x64', nodeVersion: '24.14.1', appVersion: 'synthetic-only',
  minPhysicalBytes: 4096 * 64, jobCommitBytes: 4096 * 8, minWindowsBuild: 10000,
  approvalId: 'synthetic-only', platformEvidenceSha256: hash('synthetic-only'),
  expiresAt: new Date(Date.now() + 60000).toISOString(),
  files: Object.fromEntries(RUNTIME_FILES.map(name => [name, hash(name)])),
});

test('unapproved host denies before picker; no low-level review Worker fallback', async () => {
  const reader = new WorkbookReviewReader({ ready() { throw Error('sensitive-path'); }, parse: assert.fail });
  let picks = 0;
  await assert.rejects(reader.open({
    authorize: () => ({}), pick: () => { picks++; return null; }, selectSheet: assert.fail,
  }), err => err.errorCode === 'REVIEW_HOST_UNAVAILABLE' && !err.message.includes('sensitive-path'));
  assert.equal(picks, 0);
  await assert.rejects(safeXlsxIngestionService.parseFile('not-a-file', { review: 'sheets' }),
    e => e.errorCode === 'REVIEW_UNAVAILABLE');
});

test('signature, complete approval, release identity and all artifact digests are required', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-release-unit-'));
  const keys = crypto.generateKeyPairSync('ed25519');
  try {
    for (const name of RUNTIME_FILES) fs.writeFileSync(path.join(dir, name), name);
    function publish(value, corrupt = false) {
      const body = Buffer.from(JSON.stringify(value)), signature = crypto.sign(null, body, keys.privateKey);
      if (corrupt) signature[0] ^= 1;
      const data = Buffer.from(JSON.stringify({ payload: body.toString('base64'), signature: signature.toString('base64') }));
      fs.writeFileSync(path.join(dir, 'approval.json'), data);
      return { spkiBase64: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        envelopeSha256: hash(data) };
    }
    const policy = example();
    const read = pin => readReviewPolicy(dir, policy.appVersion, pin);
    assert.throws(() => read(null));
    assert.throws(() => read(publish(policy, true)));
    for (const bad of [{ jobCommitBytes: 0 }, { minWindowsBuild: undefined }, { approvalId: ' ' },
      { expiresAt: new Date(0).toISOString() }, { platform: 'other' }, { appVersion: 'other' },
      { jobCommitBytes: policy.minPhysicalBytes }]) assert.throws(() => read(publish({ ...policy, ...bad })));
    const valid = publish(policy);
    assert.deepEqual(read(valid), policy);
    await verifyReviewFiles(dir, policy);
    fs.writeFileSync(path.join(dir, 'review-parser.cjs'), 'changed');
    await assert.rejects(verifyReviewFiles(dir, policy));
    fs.unlinkSync(path.join(dir, 'node.exe'));
    assert.throws(() => read(valid));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function synthetic(mode) {
  const policy = example();
  const control = new AbortController();
  const state = { loads: 0, killed: false, revoked: false, launches: 0, sent: 0 };
  const request = {
    review: 'sheets', signal: control.signal,
    check() { if (state.revoked) throw Object.assign(Error('revoked'), { errorCode: 'REVIEW_DENIED' }); },
    load() {
      state.loads++;
      if (mode === 'revoke-during-read') state.revoked = true;
      return { buffer: bytes, sha256: hash(bytes) };
    },
  };
  const start = (_release, nonce) => {
    state.launches++;
    const host = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stdin: new PassThrough(), killed: false, exitCode: null,
      kill() { this.killed = state.killed = true; },
    });
    const receipt = [nonce, '17', policy.jobCommitBytes].join(' ') + '\n';
    const sent = [];
    host.stdin.on('data', chunk => { state.sent += chunk.length; sent.push(chunk); });
    host.stdin.on('finish', () => {
      const frame = Buffer.concat(sent), eol = frame.indexOf(10);
      const req = JSON.parse(frame.subarray(0, eol).toString());
      assert.deepEqual(frame.subarray(eol + 1), bytes);
      assert.deepEqual(Object.keys(req).sort(), ['length','nonce','protocol','review','sha256','sheet']);
      if (mode === 'cancel') control.abort();
      if (mode === 'revoke-after-send') state.revoked = true;
      if (mode === 'stall') return;
      const result = { ...req, ok: true, sheets: [], sheetNames: ['A'], reviewSheetIndexes: [1] };
      if (mode === 'other-source') result.sha256 = hash('other');
      if (mode === 'other-request') result.nonce = 'mismatch';
      if (mode === 'other-phase') result.review = 'detail';
      if (mode === 'bad-index') result.reviewSheetIndexes = [256];
      if (mode === 'invalid-length') result.reviewSheetIndexes = [];
      if (mode === 'opaque-error') Object.assign(result, { ok: false, errorCode: 'PRIVATE', message: 'private' });
      host.stdout.write(JSON.stringify(result) + '\n');
      if (mode === 'trailing') host.stdout.write('more\n');
      if (mode !== 'missing-done') host.stdout.write('DONE ' + (mode === 'other-pid' ? receipt.replace(' 17 ', ' 18 ') : receipt));
      host.emit('close', mode === 'bad-exit' ? 71 : 0, null);
    });
    queueMicrotask(() => {
      if (mode === 'revoked') state.revoked = true;
      const line = 'READY ' + (mode === 'budget' ? receipt.replace(String(policy.jobCommitBytes), '1') : receipt);
      host.stdout.write(line.slice(0, 4));
      host.stdout.write(line.slice(4));
    });
    return host;
  };
  const pending = runReviewJob(request, { policy, dir: 'synthetic' }, start, async () => {
    if (mode === 'bad-files') throw Error('sensitive-path');
  });
  return { pending, state };
}

test('only same-job, complete replies are usable; application never receives parser exception text', async () => {
  const normal = synthetic('normal');
  assert.deepEqual(await normal.pending, { ok: true, sheets: [], sheetNames: ['A'], reviewSheetIndexes: [1] });
  assert.equal(normal.state.loads, 1);
  const failure = await synthetic('opaque-error').pending;
  assert.equal(failure.errorCode, 'REVIEW_READ_FAILED');
  assert(!JSON.stringify(failure).includes('private'));
});
for (const mode of ['bad-files','budget','revoked','cancel','revoke-during-read','revoke-after-send',
  'missing-done','bad-exit','other-source','other-phase','other-request','other-pid','trailing','bad-index','invalid-length']) {
  test('restricted review refuses: ' + mode, async () => {
    const { pending, state } = synthetic(mode);
    await assert.rejects(pending, e => e.errorCode === (mode.startsWith('revok') ? 'REVIEW_DENIED' :
      mode === 'cancel' ? 'REVIEW_CANCELLED' : 'REVIEW_HOST_UNAVAILABLE') && !e.message.includes('sensitive-path'));
    if (['bad-files', 'budget', 'revoked'].includes(mode)) assert.equal(state.loads, 0);
    if (mode === 'bad-files') assert.equal(state.launches, 0);
    else assert(state.killed);
    if (mode === 'revoke-during-read') assert.equal(state.sent, 0);
  });
}
test('timeout disposes a stalled parser and publishes nothing', async t => {
  const schedule = global.setTimeout;
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => schedule(fn, ms === REVIEW_BUDGET.timeoutMs ? 5 : ms, ...args));
  const { pending, state } = synthetic('stall');
  await assert.rejects(pending, e => e.errorCode === 'REVIEW_HOST_UNAVAILABLE');
  assert(state.killed);
});
