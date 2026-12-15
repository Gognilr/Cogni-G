'use strict';
// 合成响应，运行真实研发入口动作，不使用真实模型。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function main() {
  const page = {};
  const el = { mlServiceLabel: { style: {}, textContent: '' } };
  const filed = '/synthetic/workbook.xlsx';
  const actions = {};
  const trainCalls = [];
  const toasts = [];
  const checkpoints = [];
  let preview = { ok: false, error: '不可读' };
  let modal;
  let confirm;
  let stops = 0;
  let restarts = 0;
  const ui = {
    console, currentUserInfo: { role: 'operator' }, mlMonitorTab: 'status',
    getPageContentEl: () => page, ensureFieldMeta: async () => {},
    gwPanel: o => (o.actions ?? '') + (o.body ?? ''), icon: () => '', escapeHtml: String,
    gwAction: code => code, gwRegisterActions: a => Object.assign(actions, a),
    t: (key, vars = {}) => key.replace(/\{(\w+)\}/g, (_, key) => String(vars[key] ?? key)),
    gwApiErr: (r, fallback) => r?.error || fallback,
    showToast: (message, kind) => toasts.push([message, kind]), showProgress() {}, hideProgress() {}, updateProgress() {},
    showModal: (_title, body, footer) => { modal = { body, footer }; },
    closeModal() { modal = null; },
    showConfirmModal: (_title, fn) => { confirm = fn; },
    requestCapabilityToken: async op => { checkpoints.push(op); return 'confirmed'; },
    setInterval: () => 1, clearInterval() {},
    document: {
      getElementById: id => el[id] || null,
      querySelector: () => ({ textContent: '合成工艺甲' }),
    },
    api: { ml: {
      pickExcelFile: async code => {assert.equal(code,'synthetic_a');return { ok: true, file_path: filed };},
      validateExcel: async (pathname, code) => {
        assert.equal(pathname, filed);
        assert.equal(code, 'synthetic_a');
        return preview;
      },
      trainFromExcel: async (...args) => { trainCalls.push(args); return { ok: true, process_code:'synthetic_a', training_run_id:'synthetic-id',purpose:'RESEARCH' }; },
      stop: async () => { stops++; return { ok: false, message: '仍有另一工艺在训练' }; },
      restart: async () => { restarts++; return { ok: true }; },
    } },
  };
  ui.window = ui;
  vm.createContext(ui);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/pages/page-ml-monitor.js'), 'utf8'), ui);
  ui.mlRefreshTrainStatus=async()=>{};
  ui._mlSetTrainingLock=()=>{};
  ui._mlCurrentProcessCode = 'synthetic_a';
  await ui.mlPickAndTrainExcel();
  assert.equal(modal, undefined, '不可预检不能绕过训练');
  assert.equal(trainCalls.length, 0);
  assert.equal(toasts.at(-1)[1], 'error');
  preview = { ok: true, enough: true, trainable:10, process_code: 'synthetic_a', preflight_token: 'fixture-token' };
  await ui.mlPickAndTrainExcel();
  assert.match(modal.body, /合成工艺甲/);
  ui._mlCurrentProcessCode = 'synthetic_b';
  await actions['ml.confirmExcelTrain']();
  assert.equal(trainCalls.length, 0);
  ui._mlCurrentProcessCode = 'synthetic_a';
  await ui.mlPickAndTrainExcel();
  await actions['ml.confirmExcelTrain']();
  assert.deepEqual(checkpoints, ['ml:trainFromExcel']);
  assert.deepEqual(trainCalls, [[filed, 'synthetic_a', 'fixture-token', 'confirmed']]);
  assert.equal(toasts.at(-1)[1],'success');
  await actions['ml.confirmExcelTrain']();assert.equal(trainCalls.length,1);
  await ui.mlPickAndTrainExcel();
  ui['leave_page-ml-monitor']();await actions['ml.confirmExcelTrain']();
  assert.equal(trainCalls.length,1);
  await ui.mlPickAndTrainExcel();
  ui.requestCapabilityToken=async()=>{ui._mlCurrentProcessCode='synthetic_b';return 'stale';};
  await actions['ml.confirmExcelTrain']();
  assert.equal(trainCalls.length,1);
  assert.equal(confirm,undefined);
  console.log('PASS Q139 FAILED PREVIEW DENIED AND PROCESS SWITCH');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
