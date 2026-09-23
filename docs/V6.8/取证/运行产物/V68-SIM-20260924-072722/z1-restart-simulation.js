'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
const RECOVERY_KEY = 'cognig.operator-import.b5.receipt.v1';
const USER_DATA_PREFIX = path.join(os.tmpdir(), 'cogni-v68-restart-sim-');
const userData = fs.mkdtempSync(USER_DATA_PREFIX);
const receiptDraft = {
  version: 1,
  mode: 'TIMESERIES',
  batchId: 987654321,
  processCode: 'SIMULATION_ONLY',
  fileName: 'synthetic-restart.csv',
  summary: { insertedSamples: 3, unmappedCount: 0 },
  handoff: { mode: 'create', taskId: '', purpose: 'restart recovery simulation', result: null }
};

async function launch() {
  return _electron.launch({
    executablePath: require('electron'),
    args: ['--disable-gpu', '--no-sandbox', '--user-data-dir=' + userData, '.'],
    cwd: ROOT,
    env: Object.assign({}, process.env, { GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData })
  });
}

(async () => {
  let app = null;
  try {
    app = await launch();
    let win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
      { key: RECOVERY_KEY, value: receiptDraft });
    const firstStored = await win.evaluate(key => localStorage.getItem(key), RECOVERY_KEY);
    assert.ok(firstStored, 'first app process must persist the receipt recovery draft');
    await app.close();
    app = null;

    app = await launch();
    win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    const afterRestart = await win.evaluate(key => localStorage.getItem(key), RECOVERY_KEY);
    assert.ok(afterRestart, 'reopened app process must read the same origin storage');
    assert.deepStrictEqual(JSON.parse(afterRestart), receiptDraft,
      'all handoff fields must survive app close and relaunch with the same isolated userData');
    console.log(JSON.stringify({
      result: 'PASS',
      mode: 'SIMULATION_ONLY',
      processes: 2,
      same_userData: true,
      recovery_key: RECOVERY_KEY,
      receipt_fields_preserved: Object.keys(receiptDraft).length,
      real_import_performed: false,
      real_provider_calls: 0
    }));
  } catch (error) {
    console.error((error && error.stack) || error);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
    const resolved = path.resolve(userData);
    if (!resolved.startsWith(path.resolve(USER_DATA_PREFIX))) {
      throw new Error('refusing to clean an unexpected userData path');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
})();