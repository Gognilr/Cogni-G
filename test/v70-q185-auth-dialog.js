'use strict';
// Run only the renderer's modal + step-up functions. All actors, controls and IPC are synthetic.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
function section(start, end) {
  const i = app.indexOf(start), j = app.indexOf(end, i + 1);
  assert.ok(i >= 0 && j > i);
  return app.slice(i, j);
}
const source = section('function _destroyModalNow(', 'function showConfirmModal(')
  + section('// ── T4 Capability Token', '// ── #8: 导入同名工艺冲突');
function deferred() {
  let resolve;
  const promise = new Promise(fn => { resolve = fn; });
  return { promise, resolve };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const issued = token => ({ ok: true, data: { token } });
function fixture() {
  const noop = () => {};
  let dialog;
  const body = {
    appendChild(d) { dialog = d; d.parentNode = body; },
    removeChild(d) { if (dialog === d) dialog = null; }
  };
  const document = {
    body, addEventListener: noop, removeEventListener: noop,
    querySelectorAll: () => dialog ? [dialog] : [],
    getElementById: id => id === 'globalModal' ? dialog : dialog?.querySelector('#' + id),
    createElement() {
      const elements = {
        '#capabilityPasswordInput': { value: 'test', addEventListener: noop },
        '#capabilityError': { style: {} }, '#capabilitySubmitBtn': {}
      };
      const classes = new Set();
      return {
        addEventListener: noop, classList: { add: k => classes.add(k), contains: k => classes.has(k) },
        showModal() { this.open = true; }, close() { this.open = false; },
        querySelector: key => elements[key]
      };
    }
  };
  const auth = { isStepUpRequired: async () => ({ ok: true, data: { required: true } }) };
  const env = vm.createContext({ currentUserInfo: { id: 1 }, window: { api: { auth } }, document,
    t: s => s, escapeHtml: s => s, gwAction: noop, icon: noop, trapFocus: noop, releaseFocusTrap: noop,
    _modalEscHandler: null, setTimeout: noop });
  vm.runInContext(source, env);
  return { env, auth, dialog: () => dialog, submit: (op = 'event.edit') =>
    env._capPrompt.submit(op, dialog.querySelector('#capabilitySubmitBtn')) };
}
async function main() {
  for (const action of ['cancel', 'replace', 'actor', 'clear']) {
    const f = fixture(), e = f.env, slow = deferred();
    let calls = 0;
    f.auth.requestCapability = () => { calls++; return slow.promise; };
    const first = e.requestEventEditToken();
    await tick();
    await f.submit('different');
    assert.equal(calls, 0);
    const inFlight = f.submit();
    await f.submit();
    assert.equal(calls, 1);
    if (action === 'actor') e.currentUserInfo = { id: 1 };
    if (action === 'clear') e.clearCapabilityTokenCache();
    if (action === 'cancel') e.closeModal();
    if (action === 'replace' || action === 'cancel') e.showModal('replacement', '', '');
    slow.resolve(issued('old'));
    await inFlight;
    assert.equal(await first, null);
    assert.equal(e.getCachedCapabilityToken('event.edit'), null);
    if (action === 'replace' || action === 'cancel') assert.equal(e._capOpenModal(), f.dialog());
  }
  {
    const f = fixture(), e = f.env, slow = deferred();
    f.auth.requestCapability = () => slow.promise;
    const old = e.requestEventEditToken();
    await tick();
    const oldReply = f.submit();
    const newer = e.requestEventEditToken();
    await tick();
    assert.equal(await old, null);
    f.auth.requestCapability = async () => ({ ok: false });
    await f.submit();
    assert.equal(f.dialog().querySelector('#capabilitySubmitBtn').disabled, false);
    f.auth.requestCapability = async () => issued('new');
    await f.submit();
    assert.equal(await newer, 'new');
    slow.resolve(issued('old'));
    await oldReply;
    assert.equal(await e.requestEventEditToken(), 'new');
    e.currentUserInfo = { id: 2 };
    assert.equal(e.getCachedCapabilityToken('event.edit'), null);
  }
  {
    const f = fixture(), e = f.env, probe = deferred();
    f.auth.isStepUpRequired = () => probe.promise;
    let calls = 0;
    f.auth.requestCapability = async password => { calls++; assert.equal(password, ''); return issued('proof'); };
    const stale = e.requestEventEditToken();
    e.showModal('other', '', '');
    probe.resolve({ ok: true, data: { required: false } });
    assert.equal(await stale, null);
    assert.equal(calls, 0);
    assert.equal(await e.requestEventEditToken(), 'proof');
    assert.equal(await e.requestEventEditToken(), 'proof');
    assert.equal(calls, 1);
    const result = await e.withCapability('event.edit', '', () => {
      e.currentUserInfo = { id: 2 };
      return { ok: false, errorCode: 'CAPABILITY_EXPIRED' };
    });
    assert.equal(result, null);
    assert.equal(calls, 1);
  }
  console.log('Q185-C OK: replacement, cancellation, actor switch, retry, duplicate, stale probe, cache ownership');
}
const watchdog = setTimeout(() => { throw new Error('unsettled capability request'); }, 4000);
main().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => clearTimeout(watchdog));
