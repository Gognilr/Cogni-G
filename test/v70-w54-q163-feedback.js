'use strict';

// 离线 Chromium 对话框 → 真实 task / workflow handler、权限/工作流和临时 SQLite → 导出。
// 替代 Electron 窗口和 IPC 运输、预测读取及经验卡；不触发 ML 引擎、网络或真实数据。
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const fixture = require('./fixtures/q163-corpus');
const source = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file + '.js'), 'utf8');
function snippet(text, start, end) {
  const i = text.indexOf(start), j = text.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return text.slice(i, j);
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'q163-feedback-'));
  const electron = require.resolve('electron'), prior = require.cache[electron], handlers = new Map();
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: {
    app: { getPath: () => root }, Notification: { isSupported: () => false },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  } };
  let browser, dbMod, auth, calls = 0;
  try {
    dbMod = require('../dist/main/database');
    const db = dbMod.initDatabase(path.join(root, 'q163.db'));
    const owner = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES ('q163','Q163','x','operator')").run().lastInsertRowid);
    const actor = { id: owner, username: 'q163', display_name: 'Q163', role: 'operator' };
    auth = require('../dist/main/ipc-context');
    auth.setCurrentUser(actor);
    require('../dist/services/ml-engine-orchestrator').mlEngineOrchestrator.nudge = () => {};
    require('../dist/main/ipc/task').registerTaskHandlers(auth.createIpcContext());
    require('../dist/main/ipc/rule').registerRuleHandlers(auth.createIpcContext());
    const repo = require('../dist/repositories/distillation-corpus-repository').distillationCorpusRepository;
    const invoke = (name, input) => handlers.get(name)({}, input);
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    const page = await browser.newPage({ offline: true });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.exposeFunction('readTask', id => invoke('task:getById', id));
    await page.exposeFunction('submitTask', data => { calls++; return invoke('workflow:submitExecutionFeedback', data); });
    await page.setContent('<div id="app"></div>');
    await page.evaluate(user => {
      Object.assign(window, {
        currentUserInfo: user, currentOperatorName: user.display_name, currentPage: 'page-feedback-center',
        _capModalVersion: 0, _capPrompt: null, _focusTrapLastEl: null, _focusTrapEl: null, _modalEscHandler: null,
        t: s => s, icon: () => '', showToast: (s, kind) => messages.push([s,kind]),
        showExperienceHarvestCard: async () => { window.cards++; },
        api: { task: { getById: readTask }, ml: { getPrediction: async () => null }, workflow: {
          submitExecutionFeedback: async data => {
            const result = await submitTask(data);
            if (window.change) Object.assign(result.data.feedback, window.change);
            return result;
          },
        } },
      });
    }, actor);
    const app = source('app'), decision = source('pages/page-decision-center');
    const fragment = snippet(decision, '// P6-11：记录本次反馈弹窗', '// ══');
    for (const content of [source('pages/ui-components'), snippet(app,'var FOCUSABLE_SELECTORS','function showConfirmModal') +
      snippet(app,'function escapeHtml(str)','window.escapeHtml =') + snippet(app,'function _capOpenModal()', '/**'), fragment]) {
      await page.addScriptTag({ content });
    }
    await page.evaluate(() => gwRegisterActions({ 'dec.submitFeedback': id => { window.sent = submitFeedback(id); } }));
    async function open(patch = '') {
      const { tid } = fixture.prepareDecision(db);
      db.prepare('UPDATE analysis_tasks SET creator_user_id=? WHERE id=?').run(owner, tid);
      fixture.finalize(tid);
      if (patch) db.prepare('UPDATE analysis_tasks SET ' + patch + ' WHERE id=?').run(tid);
      const uuid = repo.create({ task_id: tid, usable_for_sft: true, cloud_response_full: 'Q163', desensitized_prompt: 'Q163' }).corpus_uuid;
      await page.evaluate(async id => {
        document.querySelectorAll('dialog').forEach(_destroyModalNow);
        window.messages = []; window.cards = 0; window.change = null;
        await showFeedbackModal(id);
      }, tid);
      await page.fill('#fbNote', 'executed'); await page.fill('#fbResult', 'measured');
      return { tid, uuid };
    }
    async function save() {
      await page.click('#fbSubmitBtn');
      return page.evaluate(async () => { await window.sent; return { msg: messages.at(-1), cards }; });
    }
    const read = id => db.prepare('SELECT * FROM execution_feedbacks WHERE task_id=?').get(id);
    const eligible = uuid => repo.exportSFT().some(r => r.corpus_uuid === uuid);
    async function fill() {
      await page.click('#fbEvidence summary');
      await page.evaluate(() => {
        const root = document.querySelector('#fbEvidence');
        const set = (scope, key, text) => {
          const el = scope.querySelector('[data-fb-value="' + key + '"]');
          el.value = text; el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        set(root, 'executed_at', '2026-01-02T08:30');
        set(root, 'observation_started_at', '2026-01-02T08:00');
        set(root, 'observation_ended_at', '2026-01-02T09:00');
        set(root, 'actual_revenue', '0');
        for (const group of root.querySelectorAll('[data-fb-group]')) {
          if (group.dataset.fbGroup === 'execution_trajectory') set(group, 'at', '2026-01-02T08:31');
          set(group, 'key', 'field_' + group.dataset.fbGroup); set(group, 'value', '0');
        }
      });
      assert.match(await page.textContent('#fbEvidenceStatus'), /以提交回执/);
    }

    const normal = await open();
    assert.match(await page.textContent('#fbEvidenceStatus'), /证据尚缺/);
    assert.equal((await save()).msg[1], 'warning');
    assert.equal(read(normal.tid).feedback_evidence_status, 'PARTIAL');
    assert.ok(!eligible(normal.uuid));
    const noBatch = await open('production_batch_id=NULL');
    assert.equal(await page.locator('#fbEvidence').count(), 0);
    assert.equal((await save()).msg[1], 'warning');
    assert.equal(read(noBatch.tid).production_batch_id, null);
    console.log('PASS original note only and unbound batch stay PARTIAL');

    const t = await open();
    await fill();
    const rows = '[data-fb-group="actual_quality"]';
    await page.click(rows + ' [data-fb-add]');
    await page.locator(rows + ' [data-fb-value="key"]').last().fill('field_actual_quality');
    await page.locator(rows + ' [data-fb-value="value"]').last().fill('4');
    assert.equal((await save()).msg[1], 'error');
    await page.click(rows + ' [data-fb-remove]');
    await page.fill('[data-fb-value="actual_revenue"]', '1e-999');
    assert.equal((await save()).msg[1], 'error');
    await page.fill('[data-fb-value="actual_revenue"]', '0');
    await page.fill('[data-fb-value="observation_ended_at"]', '2026-01-02T08:20');
    assert.equal((await save()).msg[1], 'error');
    assert.equal(read(t.tid), undefined);
    await page.fill('[data-fb-value="observation_ended_at"]', '2026-01-02T09:00');
    assert.deepEqual((await save()).cards, 1);
    const full = read(t.tid);
    assert.equal(full.feedback_evidence_status, 'COMPLETE');
    assert.equal(full.actual_revenue, 0);
    assert.equal(JSON.parse(full.execution_trajectory_json)[0].value, 0);
    assert.equal(full.production_batch_id, 'Q163-' + t.tid);
    assert.equal(full.feedback_user, 'Q163');
    assert.ok(eligible(t.uuid));
    console.log('PASS repeat field, underflow, reversed observation blocked; real 0, pre-execution baseline, COMPLETE → SFT');

    for (const [key, value] of [['actual_revenue',''], ['abort_reason','stopped']]) {
      const item = await open();
      await fill(); await page.fill('[data-fb-value="' + key + '"]', value);
      assert.equal((await save()).msg[1], 'warning');
      assert.equal(read(item.tid).feedback_evidence_status, 'PARTIAL');
      assert.ok(!eligible(item.uuid));
    }
    console.log('PASS missing or aborted evidence stays PARTIAL');
    const moved = await open();
    await fill();
    db.prepare("UPDATE analysis_tasks SET production_batch_id='other' WHERE id=?").run(moved.tid);
    const before = calls;
    assert.match((await save()).msg[0], /未提交/);
    assert.equal(calls, before);
    assert.equal(read(moved.tid), undefined);
    console.log('PASS rebound batch blocks submission');
    for (const change of [{ feedback_evidence_status:'PARTIAL' }, { production_batch_id:'other' },
      { actual_revenue:null }, { actual_quality_json:'{}' }, { execution_trajectory_json:'[]' }, { feedback_user:'other' }]) {
      await open(); await fill(); await page.evaluate(c => { window.change = c; }, change);
      const result = await save();
      assert.equal(result.cards, 0); assert.match(result.msg[0], /无法确认/);
    }
    console.log('PASS 6 mixed/missing receipt variants never show success');
    const denied = await open();
    await fill();
    db.prepare('UPDATE analysis_tasks SET creator_user_id=123456789 WHERE id=?').run(denied.tid);
    assert.match((await save()).msg[0], /未提交/);
    assert.equal(read(denied.tid), undefined);
    assert.deepEqual(errors, []);
    console.log('PASS revoked owner; Chromium ' + browser.version() + ' / no browser errors / no real training');
  } finally {
    if (browser) await browser.close();
    if (auth) auth.setCurrentUser(null);
    if (dbMod) dbMod.closeDatabase();
    if (prior) require.cache[electron] = prior; else delete require.cache[electron];
    fs.rmSync(root, { recursive:true, force:true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
