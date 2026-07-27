'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

(async () => {
  const root = path.resolve(__dirname, '..');
  const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

  const econIpc = read('src/main/ipc/econ.ts');
  assert.match(econIpc, /taskIdForRun[\s\S]*assertEntityAccess\('task', taskId, 'read'\)/, 'trace IPC 必须先反查任务并执行实体授权');
  assert.match(econIpc, /econ\.formula\.approve/, '公式审批必须使用独立 capability');
  assert.doesNotMatch(econIpc, /validation_status:\s*z\.enum\(\['DRAFT', 'APPROVED'/, '注册入口不得接受客户端自报 Approved');

  const preload = read('src/main/preload.ts');
  const economicsPage = read('src/renderer/pages/page-economics-center.js');
  assert.match(preload, /getBatchRunTrace/);
  assert.match(economicsPage, /openBatchRunTrace/);
  assert.match(economicsPage, /逐行追溯/);

  let resolveFields;
  const formatWindow = {
    api: { dict: { listFields: () => new Promise(resolve => { resolveFields = resolve; }) } },
    CustomEvent: function CustomEvent(name, opts) { this.type = name; this.detail = opts.detail; },
    dispatchEvent: () => {},
  };
  vm.runInNewContext(read('src/renderer/format-quantity.js'), { window: formatWindow, isFinite, Promise, Number, Math });
  assert.strictEqual(formatWindow.formatQuantity('review_precision', 1.234), '…', '字典未就绪时不得用固定两位冒充精度');
  await Promise.resolve();
  resolveFields({ ok: true, data: [{ field_code: 'review_precision', precision_abs: 0.1, unit: 'kg' }] });
  await formatWindow.ensureQuantityDictLoaded();
  assert.strictEqual(formatWindow.formatQuantity('review_precision', 1.234), '1.2');
  formatWindow.invalidateQuantityDict();
  assert.strictEqual(formatWindow.formatQuantity('review_precision', 1.234), '…', '缓存失效后必须重新等待真实精度');

  const actions = {};
  const disclosureWindow = {
    t: value => value,
    escapeHtml: value => String(value),
    icon: () => '',
    gwAction: (name, ...args) => `data-action="${name}" data-args="${args.join('|')}"`,
    gwRegisterActions: map => Object.assign(actions, map),
    gwDrawer: () => ({}),
  };
  disclosureWindow.window = disclosureWindow;
  const disclosureContext = {
    window: disclosureWindow,
    globalThis: disclosureWindow,
    module: { exports: {} },
    gwAction: disclosureWindow.gwAction,
  };
  vm.runInNewContext(read('src/renderer/pages/three-tier-disclosure.js'), disclosureContext);
  const disclosure = disclosureWindow.ThreeTierDisclosure;
  const lineageOnly = disclosure.buildDisclosureModel({
    conclusion: 'c',
    evidence: { entityType: 'task_field', entityId: '1::x', fieldCode: 'x' },
  });
  assert.match(disclosure.render(lineageOnly), /查看数据来源/);
  assert.doesNotMatch(disclosure.render(lineageOnly), /查看技术全文/);
  const technical = disclosure.buildDisclosureModel({
    conclusion: 'c',
    dataGrade: { value: 'A', detail: 'quality gate' },
    technicalEvidence: { snapshotId: 'snapshot-1', reasons: [{ code: 'OK', message: 'verified' }] },
  });
  assert.match(disclosure.render(technical), /查看技术全文/);
  assert.strictEqual(typeof actions['disclosure.openTechnical'], 'function');

  const accounting = read('src/services/batch-economic-accounting-service.ts');
  const breakEven = read('src/services/break-even-purchase-price-service.ts');
  const trace = read('src/services/economic-traceability-service.ts');
  assert.match(accounting, /CONFIRMED_BATCH_OBSERVATION/);
  assert.match(accounting, /SCENARIO 覆盖未改变任何有效经济输入/);
  assert.match(breakEven, /calculation_type='ACTUAL' AND status='COMPLETE'/);
  assert.doesNotMatch(breakEven, /calcForTask/);
  assert.match(trace, /创建人与审批人必须不同/);
  assert.match(trace, /inferDimension/);

  console.log('V6.0 external review batch 5 regression passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
