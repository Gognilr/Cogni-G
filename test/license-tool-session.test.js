'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const vault = require('../tools/license-tool-gui/key-vault');
const issuer = require('../scripts/license-issuer');

const pair = crypto.generateKeyPairSync('ed25519');
const pub = pair.publicKey.export({format: 'der', type: 'spki'}).toString('base64');
const pem = pair.privateKey.export({format: 'pem', type: 'pkcs8'}).toString();
const pass = '测'.repeat(15) + '🧪';
const envelope = vault.encryptPrivateKey(pem, pass, pub);
const idle = 15 * 60 * 1000;

test('16 actual characters required for both sealing and opening', () => {
  assert.equal(vault.decryptPrivateKey(envelope, pass, pub), pem);
  for (const short of ['x'.repeat(15), '🧪'.repeat(8), null]) {
    assert.throws(() => vault.encryptPrivateKey(pem, short, pub), /16/);
    assert.throws(() => vault.decryptPrivateKey(envelope, short, pub), /16/);
  }
  assert.throws(() => vault.decryptPrivateKey(envelope, pass + 'x', pub), /无法解锁/);
});

test('Git ignores encrypted files at root and in nested directories', () => {
  const names = ['fictional-vault.enc', 'fixture/nested/fictional-vault.enc'];
  const result = execFileSync('git', ['check-ignore', '--no-index', '--', ...names],
    {cwd: path.join(__dirname, '..'), encoding: 'utf8'});
  assert.deepEqual(result.trim().split(/\r?\n/), names);
});

// Execute the real main-process handlers against a newly generated, fictional
// signer. Only window/input delivery, the clock and the expected public key are
// substituted. Do not read the user's key or write outside the temp directory.
function openTool(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-lt-test-'));
  t.after(() => fs.rmSync(temp, {recursive: true, force: true}));
  const keyPath = path.join(temp, 'fixture.enc');
  fs.writeFileSync(keyPath, JSON.stringify(envelope));
  let now = 0, timer = null, window;
  const notices = [];
  class BrowserWindow extends EventEmitter {
    constructor() {
      super(); window = this;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, send: (name, data) => notices.push([name, data.reason]),
      });
    }
    loadFile() {}
    setMenuBarVisibility() {}
    isDestroyed() { return false; }
  }
  const handlers = new Map();
  const powerMonitor = new EventEmitter();
  const app = Object.assign(new EventEmitter(), {
    whenReady: () => ({ then: cb => cb() }), getPath: () => temp,
  });
  const filename = require.resolve('../tools/license-tool-gui/main');
  const requireFromMain = createRequire(filename);
  const electron = { BrowserWindow, powerMonitor, app, ipcMain: {handle: (id, fn) => handlers.set(id, fn)} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    __dirname: path.dirname(filename), process: {pid: process.pid, platform: process.platform,
      env: {PORTABLE_EXECUTABLE_DIR: temp, COGNIG_EMBEDDED_KEY_PATH: keyPath}},
    require: name => name === 'electron' ? electron : name.endsWith('license-issuer.js')
      ? {...issuer, PRODUCTION_PUBLIC_KEY_B64: pub} : requireFromMain(name),
    performance: {now: () => now},
    setTimeout(fn, ms) { timer = {fn, at: now + ms}; return timer; },
    clearTimeout(id) { if (timer === id) timer = null; },
  }, {filename});
  const call = (name, arg) => handlers.get('lt:' + name)({}, arg);
  return {call, powerMonitor, window, notices, app, keyPath,
    unlock: () => assert.equal(call('unlockEmbeddedKey', pass).ok, true),
    time: ms => { now = ms; },
    tick: () => { if (timer && timer.at <= now) timer.fn(); },
  };
}

const issueInput = {licensee: '示例测试', tier: 'standard', days: 2, allowUnbound: true, authorizedPacks: ['fixture']};
test('native user input renews a session; reads alone do not; exact deadline locks', t => {
  const h = openTool(t); h.unlock();
  const result = h.call('issueLicense', issueInput);
  assert.equal(result.ok, true, result.error);
  h.time(idle - 1);
  h.window.webContents.emit('before-mouse-event', {}, {type: 'mouseDown'});
  h.time(idle); h.tick(); assert.equal(h.call('checkEnv').data.keyMatched, true);
  h.time(2 * idle - 2);
  h.window.webContents.emit('before-input-event', {}, {type: 'keyDown'});
  h.time(3 * idle - 3); assert.equal(h.call('checkEnv').data.keyMatched, true);
  h.time(3 * idle - 2); h.tick();
  assert.equal(h.call('checkEnv').data.keyLocked, true);
  assert.deepEqual(h.notices, [['lt:keyAutoLocked', 'idle']]);
});

test('delayed timer cannot extend access to issue or reissue, even on fresh input', t => {
  const h = openTool(t); h.unlock();
  const issued = h.call('issueLicense', issueInput);
  assert.equal(issued.ok, true, issued.error);
  h.time(idle);
  h.window.webContents.emit('before-input-event', {}, {type: 'keyDown'});
  const reissue = {sourceFile: issued.data.file, allowUnbound: true};
  assert.equal(h.call('issueLicense', issueInput).ok, false);
  assert.equal(h.call('reissueLicense', reissue).ok, false);
  assert.equal(h.call('checkEnv').data.recordCount, 1);
  h.unlock();
  assert.equal(h.call('reissueLicense', reissue).ok, true);
});
test('removing the active envelope locks the embedded session without switching key modes', t => {
  const h = openTool(t); h.unlock();
  fs.unlinkSync(h.keyPath); // generated fixture only
  const env = h.call('checkEnv').data;
  assert.equal(env.keyMode, 'embedded');
  assert.equal(env.keyLocked, true);
  assert.equal(env.keyMatched, false);
  assert.equal(h.call('issueLicense', issueInput).ok, false);
});
test('screen lock, suspend, manual lock, renderer exit and window close forget the session', t => {
  const h = openTool(t);
  for (const action of [() => h.powerMonitor.emit('suspend'), () => h.powerMonitor.emit('lock-screen'),
    () => h.call('lockEmbeddedKey'), () => h.window.webContents.emit('render-process-gone'),
    () => h.window.emit('closed')]) {
    h.unlock(); action();
    assert.equal(h.call('checkEnv').data.keyLocked, true);
    assert.equal(h.call('issueLicense', issueInput).ok, false);
  }
});
