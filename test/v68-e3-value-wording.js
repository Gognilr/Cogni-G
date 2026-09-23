'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const decision = read('src/renderer/pages/page-decision-center.js');
const task = read('src/renderer/pages/page-task-center.js');
const feedback = read('src/renderer/pages/page-feedback-center.js');
const en = read('src/renderer/locales/en.js');

assert(decision.includes("t('拟批准值')"), '审核输入必须称为拟批准值');
assert(decision.includes("t('拟批准值（留空=采纳建议值）')"), '部分采纳输入必须解释留空含义');
assert(decision.includes("t('，批准值：')"), '审核完成后的决策结果必须称为批准值');
assert(task.includes("t('批准值：')"), '任务详情不得把审核批准值误报为实际执行值');
assert(!/final_execution_value[^\n]{0,120}t\('执行值：'\)/.test(task), 'final_execution_value 不得继续显示为执行值');
assert(feedback.includes("Executed: t('实际执行值')"), '执行后记录必须称为实际执行值');
assert(feedback.includes("Observed: t('观察结果')"), '后续观测必须称为观察结果');
assert(/t\('观察结果'\)[\s\S]{0,140}id="effectObserved-/.test(feedback), '观察结果输入框必须使用统一术语');
for (const key of ['拟批准值', '批准值：', '，批准值：', '实际执行值', '观察结果']) {
  assert(en.includes(`'${key}'`) || en.includes(`"${key}"`), `英文词条缺失：${key}`);
}

console.log('V6.8 E3 value wording: 13/13 passed');
