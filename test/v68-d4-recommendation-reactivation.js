'use strict';

/** V6.8 D4: retired counterfactual verification stays disabled until an evidence-backed reactivation gate exists. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const spec = fs.readFileSync(path.join(root, 'docs/V6.8/业务调整决策与解决方案.md'), 'utf8');
const direct = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
const offline = fs.readFileSync(path.join(root, 'src/main/ipc/task.ts'), 'utf8');
const directTest = fs.readFileSync(path.join(root, 'test/v57-m5-decision-evidence.js'), 'utf8');
const offlineTest = fs.readFileSync(path.join(root, 'test/v57-w4-offline-gateway.js'), 'utf8');
const pages = ['page-task-center.js', 'page-decision-center.js', 'page-feedback-center.js']
  .map(name => fs.readFileSync(path.join(root, 'src/renderer/pages', name), 'utf8')).join('\n');
const passed = [];
const failed = [];
function check(name, run) {
  try { run(); passed.push(name); }
  catch (error) { failed.push(`${name}：${error && error.message}`); }
}

check('重新启用规格要求真实执行反馈、可比工况、预先冻结并用留出数据验证', () => {
  assert(spec.includes('本厂真实干预样本'));
  assert(spec.includes('实际执行值'));
  assert(spec.includes('可比工况'));
  assert(spec.includes('预先冻结的方法'));
  assert(spec.includes('时间或批次隔离的留出数据'));
  assert(spec.includes('负责人批准'));
});

check('直连和离线分析路径没有退役 verifier 调用，旧门以抛错桩证明零调用', () => {
  assert.doesNotMatch(direct, /recommendationVerifier|recommendation-verifier/);
  assert.doesNotMatch(offline, /recommendationVerifier|recommendation-verifier/);
  assert.match(directTest, /verifierCalls\+\+; throw new Error\('A4: verifier must stay disabled'\)/);
  assert.match(directTest, /assert\.strictEqual\(verifierCalls, 0, '直连链不得调用已停用的 recommendation-verifier'\)/);
  assert.match(offlineTest, /verifierCalls\+\+; throw new Error\('A4: verifier must stay disabled'\)/);
  assert.match(offlineTest, /assert\.strictEqual\(verifierCalls, 0, '离线链不得调用已停用的 recommendation-verifier'\)/);
});

check('renderer 页面没有恢复本地佐证徽章或复算入口', () => {
  assert.doesNotMatch(pages, /recommendationVerifier|recommendation-verifier|OFFLINE_VERIFIER_CORROBORATED/);
  assert.doesNotMatch(pages, /复算建议效果/);
});

console.log(`[TC68-D4-RECOMMENDATION-REACTIVATION] 通过 ${passed.length} 项`);
passed.forEach(name => console.log(`  ✓ ${name}`));
if (failed.length) {
  console.error(`[TC68-D4-RECOMMENDATION-REACTIVATION] 失败 ${failed.length} 项`);
  failed.forEach(message => console.error(`  ✗ ${message}`));
}
process.exitCode = failed.length ? 1 : 0;
