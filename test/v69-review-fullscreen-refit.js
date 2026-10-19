'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { _electron } = require('playwright');
const { firstLogin } = require('./helpers/ui-first-login');
const { launchCensusApp, createCensusEngine, assertNoRendererGone } = require('./helpers/ui-action-census');
const {
  DEFAULT_TIMEOUT_MS,
  EXISTING_FIT_THRESHOLD,
  ZOOM_CAP_THRESHOLD,
  measurePgFullscreen,
  waitForPgFullscreenRefit,
} = require('./helpers/pg-fullscreen-refit');

const ROOT = path.resolve(__dirname, '..');
const ADMIN = { displayName: 'R4 全屏复核管理员', username: 'r4fullscreen', password: 'R4Fullscreen@12345' };
const PACK = path.join(ROOT, 'resources', 'industry-packs', 'needle-coke-demo.cgpack');
const RED_ASSERTION = 'Z1_R4_FULLSCREEN_REFIT_REACHES_EXISTING_FIT_THRESHOLD';
const SCRATCH = path.resolve(process.env.PG_R4_SCRATCH_ROOT || 'E:/CogniG-scratch/v69-review-fullscreen-refit-20261019');

function emitChild(mode) {
  return (async () => {
    let app;
    let userData;
    let probe;
    try {
      ({ app, userData, probe } = await launchCensusApp({
        label: `v69-r4-refit-${mode}`,
        fixtures: { pack: PACK },
        pickOpenFile: (opts, fixtures) => {
          const exts = [].concat(...(((opts || {}).filters) || []).map(f => f.extensions || [])).map(e => String(e).toLowerCase());
          return exts.includes('cgpack') ? fixtures.pack : null;
        },
      }));
      const win = await app.firstWindow();
      probe.attachPage(win);
      const engine = createCensusEngine({
        win,
        prefix: 'pg.',
        pageId: 'page-process-graph',
        adminPassword: ADMIN.password,
        subAttrRe: /^data-pg-[a-z-]*action$/,
        maxDepth: 1,
      });
      await firstLogin(win, ADMIN, { userData, label: 'v69-review-fullscreen-refit' });
      await win.evaluate(() => { try { localStorage.setItem('__onboarding_shown_v1', '1'); } catch {} });
      await win.waitForTimeout(500);
      await engine.instrument();
      await engine.cleanModals();
      await win.evaluate(() => window.switchPage('page-process-graph'));
      await win.waitForFunction(() => typeof window._pgBuildNodeConfig === 'function', undefined, { timeout: 60000 });

      await win.evaluate(() => window.pgImportBundledPack());
      await win.waitForSelector('#pgPackGallery [data-action="pg.doImportBundled"]', { timeout: 30000 });
      const selected = await win.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#pgPackGallery [data-action="pg.doImportBundled"]'));
        const btn = cards.find(b => /fcc|催化裂化/i.test((b.closest('.pack-card') || {}).getAttribute('data-pack-name') || '')) || cards[0];
        if (!btn) return null;
        btn.click();
        return (btn.closest('.pack-card') || {}).getAttribute('data-pack-name') || '';
      });
      assert.ok(selected, 'R4 fixture must select the real bundled FCC process pack');
      for (let i = 0; i < 20 && !(await engine.fillCapability()); i++) await win.waitForTimeout(250);
      await win.waitForFunction(() => window._pgGraph && window._pgGraph.getNodes && window._pgGraph.getNodes().length > 0, undefined, { timeout: 60000 });

      const isEdit = () => win.evaluate(() => {
        const tools = document.getElementById('pgEditTools');
        return !!tools && getComputedStyle(tools).display !== 'none';
      });
      if (await isEdit()) {
        await engine.clickIfVisible('pg.exitEditMode');
        await win.waitForTimeout(300);
        await win.evaluate(() => { const ok = document.querySelector('[data-action="app.executeConfirm"]'); if (ok) ok.click(); });
        await win.waitForTimeout(300);
      }
      await win.evaluate(() => {
        const select = document.getElementById('pgViewMode');
        if (select && select.value !== 'run' && Array.from(select.options).some(o => o.value === 'run')) {
          select.value = 'run';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      await win.waitForTimeout(450);
      assert.strictEqual(await isEdit(), false, 'R4 fullscreen test starts in non-edit view mode');

      const before = await measurePgFullscreen(win);
      assert.ok(before, 'R4 requires #pgMainBody and a real process graph');
      await engine.cleanModals();
      if (mode === 'mutation') {
        const replaced = await win.evaluate(() => {
          window.__pgR4NoFitCalls = 0;
          window._pgRefitSoon = function () { window.__pgR4NoFitCalls++; };
          return typeof window._pgRefitSoon === 'function';
        });
        assert.strictEqual(replaced, true, 'R4 mutation must replace the in-memory refit callback');
      }
      await win.evaluate(() => {
        const button = document.querySelector('[data-action="pg.toggleCanvasFullscreen"]');
        if (button) button.click();
      });
      if (mode === 'mutation') {
        const invoked = await win.evaluate(() => window.__pgR4NoFitCalls === 1);
        assert.strictEqual(invoked, true, 'R4 mutation must be reached through the real fullscreen handler');
      }

      const refit = await waitForPgFullscreenRefit(win);
      const full = refit.state;
      assert.ok(refit.ready,
        `${RED_ASSERTION}: waited ${refit.elapsedMs}ms (bound ${DEFAULT_TIMEOUT_MS}ms), fit=${full ? full.fit : 0}, zoom=${full && full.zoom}`);
      assert.ok(full && full.on && full.top <= 1 && full.height >= full.winH - 2,
        `R4 fullscreen must fill the window: ${JSON.stringify(full)}`);
      assert.ok(full.detailH >= full.winH - 2,
        `R4 node detail panel must grow to window height: ${full.detailH}/${full.winH}`);

      await win.keyboard.press('Escape');
      await win.waitForTimeout(300);
      const back = await measurePgFullscreen(win);
      assert.ok(back && !back.on && Math.abs(back.height - before.height) <= 2,
        `R4 Escape must restore prior layout: before=${before.height}, after=${back && back.height}`);
      await assertNoRendererGone(probe);
      assert.ok(full.fit >= EXISTING_FIT_THRESHOLD || (full.zoom != null && full.zoom >= ZOOM_CAP_THRESHOLD),
        'R4 fit result must satisfy the existing 0.85 or zoom-cap boundary');
      console.log(`R4_FULLSCREEN_REFIT_PASS mode=${mode} elapsedMs=${refit.elapsedMs} fit=${full.fit.toFixed(3)} zoom=${full.zoom}`);
      return 0;
    } catch (error) {
      console.error(error && error.stack || error);
      return 1;
    } finally {
      try { if (app) await app.close(); } catch {}
      try { if (userData) fs.rmSync(userData, { recursive: true, force: true }); } catch {}
    }
  })().then(code => { process.exitCode = code; });
}

function runParent() {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const outcomes = [];
  for (const mode of ['baseline', 'mutation']) {
    const runDir = path.join(SCRATCH, mode);
    fs.mkdirSync(runDir, { recursive: true });
    const childEnv = { ...process.env, TEMP: runDir, TMP: runDir, PG_R4_SCRATCH_ROOT: SCRATCH };
    delete childEnv.NODE_ENV;
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(process.execPath, [__filename, '--child', mode], {
      cwd: ROOT,
      env: childEnv,
      encoding: 'utf8',
      timeout: 240000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const log = (result.stdout || '') + (result.stderr || '');
    fs.writeFileSync(path.join(SCRATCH, `${mode}.log`), log, 'utf8');
    const exitCode = result.status == null ? (result.error ? -2 : -1) : result.status;
    fs.writeFileSync(path.join(SCRATCH, `${mode}.exit`), String(exitCode), 'ascii');
    outcomes.push({ mode, exitCode, logFile: path.join(SCRATCH, `${mode}.log`), timedOut: !!(result.error && result.error.code === 'ETIMEDOUT'), log });
    if (mode === 'baseline') {
      assert.strictEqual(exitCode, 0, `R4 baseline child must pass; see ${path.join(SCRATCH, 'baseline.log')}`);
      assert.match(log, /R4_FULLSCREEN_REFIT_PASS mode=baseline/, 'R4 baseline must print its real Electron pass receipt');
      console.log(`BASELINE_PASS exit=${exitCode} ${path.join(SCRATCH, 'baseline.log')}`);
    } else {
      assert.strictEqual(exitCode, 1, `R4 mutation child must fail; see ${path.join(SCRATCH, 'mutation.log')}`);
      assert.ok(log.includes(RED_ASSERTION), `R4 mutation must fail at ${RED_ASSERTION}; see ${path.join(SCRATCH, 'mutation.log')}`);
      console.log(`EXPECTED_RED ${RED_ASSERTION} child_exit=${exitCode} ${path.join(SCRATCH, 'mutation.log')}`);
    }
  }
  console.log(`v69-review-fullscreen-refit: ${outcomes.length}/2 child outcomes verified; parent exit 0`);
}

if (process.argv[2] === '--child') {
  emitChild(process.argv[3] || 'baseline');
} else {
  try { runParent(); }
  catch (error) { console.error(error && error.stack || error); process.exitCode = 1; }
}
