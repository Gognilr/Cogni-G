'use strict';
// Real page, modal, and actions. Isolated synthetic IPC responses only.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = name => fs.readFileSync(path.join(__dirname, '../src/renderer', name + '.js'), 'utf8');
const app = source('app');
const fragment = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));

(async () => {
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  try {
    const page = await browser.newPage({ offline: true });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setContent('<div id="app"></div>');
    await page.evaluate(() => {
      Object.assign(window, {
        GwFeatureModules: { taskDataEditorState: { get: () => null } },
        currentEditTaskId: 7, currentPage: 'page-task-data-editor', currentUserInfo: { id: 4 },
        _modalEscHandler: null, _capModalVersion: 0, _capPrompt: null, _focusTrapLastEl: null, _focusTrapEl: null,
        t: s => s, icon: () => '', cycleTypeLabel: s => s, isoHoursDiff: () => 0,
        showToast: (s, kind) => messages.push(kind)
      });
    });
    for (const content of [source('pages/ui-components'), fragment('var FOCUSABLE_SELECTORS', 'function showConfirmModal') +
      fragment('function escapeHtml(str)', 'window.escapeHtml ='), source('pages/page-task-data-editor')]) {
      await page.addScriptTag({ content });
    }
    async function run(scenario) {
      const result = await page.evaluate(async name => {
        document.querySelectorAll('dialog').forEach(_destroyModalNow);
        const root = document.querySelector('#app');
        root.removeAttribute('inert');
        root.innerHTML = '<div id="editorScrollContainer"></div>';
        const panel = document.getElementById('editorScrollContainer');
        const task = { id: 7, task_status: 'draft', process_code: 'A', cycle_id: 5, cycle_phase_hours: 1 };
        const cycle = { cycle_id: 5, cycle_type: 'run', node_id: 'N', started_at: '2026-01-01' };
        if (name === 'locked' || name === 'retry') task.task_status = 'archived';
        window.messages = [];
        let writes = 0, lists = 0;
        window.scheduleStepperRefresh = () => {};
        window.api = {
          task: {
            getDetail: async () => {
              const row = { ...task };
              if (name === 'late-lock' || (writes && name === 'read-lock')) row.task_status = 'result_generated';
              if (name === 'old-result') row.analysis_completed_at = '2026-10-01';
              if (name === 'soft') row.is_archived = 1;
              if (writes && name === 'moved') row.process_code = 'B';
              if (writes && name === 'new-phase') row.cycle_phase_hours = 3;
              if (writes && name === 'new-link') Object.assign(row, { cycle_id: 5, cycle_phase_hours: 1 });
              return { task: row };
            },
            update: async (id, patch) => {
              writes++;
              if (name === 'denied' || name === 'save-denied') return { ok: false, errorCode: 'TASK_INPUTS_FROZEN' };
              Object.assign(task, patch);
              return { ...task };
            }
          },
          cycle: {
            getContext: async () => ({ ok: true, data: cycle }),
            listInProgress: async () => name === 'retry' && ++lists === 1 ? { ok: false } : { ok: true, data: [cycle] }
          }
        };
        const detail = { task: { ...task } };
        await _loadEditorCycleData(detail);
        panel.innerHTML = _buildCycleAssociationCard(detail);
        if (_tdeTaskInputsLocked(task)) _tdeApplyTaskInputsReadOnly();
        if (name === 'retry') await _refreshEditorCycleCard(7);
        else if (name === 'leave') {
          const delayed = editorOpenCycleAssocModal(7);
          window['leave_page-task-data-editor']();
          await delayed;
        } else if (['new-link', 'unlink', 'read-lock', 'moved', 'denied'].includes(name)) {
          await editorClearCycleAssoc(7);
          if (name === 'denied') await editorClearCycleAssoc(7);
        } else if (name !== 'locked') {
          await editorOpenCycleAssocModal(7);
          if (name === 'new-phase' || name === 'zero' || name === 'save-denied') {
            document.querySelector('#editorCycleAssocHours').value = '0';
            await window._editorSaveCycleAssoc(7);
          }
        }
        return {
          saveDisabled: !!document.querySelector('[data-action="tde.editorSaveCycleAssoc"]:disabled'),
          writes, messages, open: !!document.querySelector('dialog[open]:not(.closing)'),
          visible: [...panel.querySelectorAll('button')].some(b => !b.disabled && !b.hidden && b.offsetWidth),
          locked: panel.dataset.taskInputsLocked === '1'
        };
      }, scenario);
      if (scenario === 'leave') {
        assert.equal(result.open, false);
        assert.deepEqual(result.messages, []);
        assert.equal(result.writes, 0);
      } else if (scenario === 'save-denied') {
        assert.equal(result.open && result.locked && result.saveDisabled, true);
        assert.equal(result.writes, 1);
        assert.deepEqual(result.messages, ['warning']);
      } else if (['zero', 'unlink'].includes(scenario)) {
        assert.equal(result.writes, 1);
        assert.deepEqual(result.messages, ['success']);
        assert.equal(result.visible, true);
      } else {
        assert.equal(result.messages.includes('success'), false);
        if (['locked', 'retry', 'late-lock', 'old-result', 'soft', 'denied', 'read-lock'].includes(scenario)) {
          assert.equal(result.locked, true);
          assert.equal(result.visible, false);
          assert.equal(result.open, false);
          assert.equal(result.writes, ['denied', 'read-lock'].includes(scenario) ? 1 : 0);
        } else {
          assert.equal(result.writes, 1);
          assert.deepEqual(result.messages, ['warning']);
        }
      }
    }
    const failed = [];
    for (const name of ['locked', 'retry', 'late-lock', 'old-result', 'soft', 'denied', 'read-lock',
      'moved', 'new-phase', 'new-link', 'save-denied', 'leave', 'zero', 'unlink']) {
      try { await run(name); console.log('PASS', name); }
      catch (e) { failed.push(name); console.error('FAIL', name, e.message); }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(failed, []);
    console.log('W5-2 cycle readback OK', browser.version());
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
