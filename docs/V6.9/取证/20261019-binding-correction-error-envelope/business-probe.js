'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { loadRenderer } = require('E:/GitHub/Cogni-G/test/helpers/renderer-vm');
let ui;
const helper = error => {
  let fallback = '操作未完成，请稍后重试';
  const sourceProfile = {
    receiptColumnMappings: async () => { throw error; },
    receiptColumnCandidates: async () => { throw error; },
    rebindJob: async () => { throw error; },
  };
  ui = loadRenderer([
    'src/renderer/pages/ui-components.js',
    'src/renderer/pages/data-gateway/binding-correction-panel.js',
  ], {
    document: { addEventListener() {}, getElementById() { return null; } },
    window: { HumanLabels: { failure: () => ({ label: '系统操作失败', nextStep: '' }) }, api: { sourceProfile } },
    gwApiErr: (value, fb) => ui.window.gwApiErr(value, fb || fallback),
    requestCapabilityToken: async () => null,
  });
};
async function main() {
  helper(new Error('该回执不属于当前工艺范围，请选择对应工艺下的文件。'));
  await ui.actions['bc.open'](41);
  let html = ui.modals.at(-1).body;
  assert.match(html, /该回执不属于当前工艺范围/);
  console.log('PASS BINDING_CORRECTION_PRESERVES_CHINESE_SCOPE_REJECTION');

  helper(new Error('SqliteError: SQLITE_CONSTRAINT FOREIGN KEY constraint failed'));
  await ui.actions['bc.open'](42);
  html = ui.modals.at(-1).body;
  assert.match(html, /系统返回的是技术错误信息/);
  assert.doesNotMatch(html, /SqliteError|SQLITE_CONSTRAINT|FOREIGN KEY/);
  console.log('PASS BINDING_CORRECTION_HIDES_SQL_AND_USES_HUMAN_FALLBACK');

  const page = fs.readFileSync('E:/GitHub/Cogni-G/src/renderer/pages/page-data-gateway.js', 'utf8');
  const begin = page.indexOf('function _dgBatchImportPlan(preview) {');
  const assign = page.indexOf('window._dgBatchImportPlan = _dgBatchImportPlan;', begin);
  assert.ok(begin >= 0 && assign > begin, 'page plan helper anchors exist');
  const context = { window: {}, t: key => key };
  vm.runInNewContext(page.slice(begin, assign), context);
  const plan = context._dgBatchImportPlan({ automaticMapping: { status: 'BLOCKED', blockReason: '这份文件的列对应关系尚未确认' } });
  const userText = ui.window.gwApiErr({ ok: false, errorMsg: plan.message }, '导入计划生成失败，请检查映射后重试');
  assert.match(userText, /列对应关系尚未确认/);
  const machinePlan = context._dgBatchImportPlan({ automaticMapping: { status: 'BLOCKED', blockReason: 'SqliteError: SQLITE_CONSTRAINT' } });
  const machineText = ui.window.gwApiErr({ ok: false, errorMsg: machinePlan.message }, '导入计划生成失败，请检查映射后重试');
  assert.match(machineText, /系统返回的是技术错误信息/);
  assert.doesNotMatch(machineText, /SqliteError|SQLITE_CONSTRAINT/);
  console.log('PASS DATA_GATEWAY_PLAN_REASON_PRESERVED_AND_MACHINE_TEXT_HIDDEN');
  console.log('BINDING_FAILURE_PROBE passed=3 failed=0 total=3');
}
main().catch(error => { console.error(error.stack || error); process.exit(1); });