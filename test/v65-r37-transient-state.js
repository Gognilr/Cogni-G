'use strict';
/* V6.7 H2：`target_summary` 是任务列表里人会读的一句话，前缀已由内部标记 `V65_SYNTHETIC_DEMO：`
   改成人话 `演示数据：`（见 src/tools/seed-factory/service.ts 的 DEMO_NOTE）。下方 SQL 同步了字面量，
   **行集合与计数一字未变**。更稳的键是血缘列 `data_origin='SYNTHETIC_DEMO'`——它比前缀多覆盖
   R23 批次证据锚那几条任务，换过去要连带重标定本文件的计数基线，故另行处理，本轮只同步前缀。 */

// TC65-R37-TRANSIENT-STATE：语料不得把 analysis_tasks 停在 calling_model 这个
// 瞬时态上。calling_model 只在一次真实 predict() 调用的几秒内存在，任何静态
// 语料铺出的 calling_model 行都会在**下一次应用启动**被
// src/main/bootstrap.ts 的 runCallingModelWatchdog() 判定为僵死并全量回拨
// analysis_failed——这是看门狗的正确产品行为，不是本门要修的对象。本门只守
// 「seed-factory 不再静态铺出 calling_model」这一件事。
//
// 反例判据：把 src/tools/seed-factory/service.ts 里 LIFECYCLE_STATES 数组的
// calling_model 剔除改动回退（即重新加回 TaskStatus.CALLING_MODEL），本门必须
// 转红——450 个闭环任务按 12 态循环，会稳定铺出 calling_model 行。
//
// 只用隔离临时库；不触碰活动库。用 spanDays:3（与 test:v65-light 组内既有的
// v65-s2-seed-entry.js / v65-s6-demo-isolation.js 同规格）而不是 spanDays:1095
// 的全量语料——createTaskChain 的 450 条任务数与 spanDays 无关，spanDays:3 已
// 足以覆盖 LIFECYCLE_STATES 全部循环，且历时远小于全量生成。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r37-'));
app.setPath('userData', tempDir);

/**
 * 静态前置检查：直接读源码确认 LIFECYCLE_STATES 字面量不包含 CALLING_MODEL，
 * 且仍保留 AWAITING_OFFLINE_RESULT（该状态经核实不受任何启动期逻辑改写，
 * 是合法的稳定态，不应该被一并误删）。这一步比对生成结果更快，能在生成
 * 跑之前就先暴露最直接的回退。
 */
function checkLifecycleStatesLiteral() {
  const servicePath = path.join(root, 'src', 'tools', 'seed-factory', 'service.ts');
  const source = fs.readFileSync(servicePath, 'utf8');
  const match = source.match(/const LIFECYCLE_STATES: TaskStatus\[\] = \[([\s\S]*?)\];/);
  assert.ok(match, 'R37 未找到 LIFECYCLE_STATES 定义，源码结构已变化，需要重新核对本门');
  const body = match[1];
  assert.ok(!/TaskStatus\.CALLING_MODEL/.test(body),
    'R37 反例命中：LIFECYCLE_STATES 又把瞬时态 CALLING_MODEL 铺回了静态语料');
  assert.ok(/TaskStatus\.AWAITING_OFFLINE_RESULT/.test(body),
    'R37 AWAITING_OFFLINE_RESULT 是已核实的稳定态，不应被一并移除');
  const entryCount = (body.match(/TaskStatus\./g) || []).length;
  return entryCount;
}

async function main() {
  const literalCount = checkLifecycleStatesLiteral();

  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const dbPath = path.join(tempDir, 'chemical-decision.db');
  database.initDatabase(dbPath);
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 8654323, dryRun: false });
  const db = database.getDatabase();

  const stateRows = db.prepare(`SELECT task_status, COUNT(*) AS n FROM analysis_tasks
    WHERE target_summary LIKE '演示数据：任务 %'
    GROUP BY task_status ORDER BY task_status`).all();
  const total = stateRows.reduce((sum, row) => sum + Number(row.n), 0);
  const callingModelRow = stateRows.find(row => row.task_status === 'calling_model');

  assert.strictEqual(total, 450, `R37 闭环任务总数漂移：${total}`);
  assert.strictEqual(callingModelRow, undefined,
    `TC65-R37-TRANSIENT-STATE 反例命中：语料铺出了 ${callingModelRow ? callingModelRow.n : 0} 条 calling_model 任务，` +
    `这些行会在下一次真实应用启动被 runCallingModelWatchdog() 全量回拨为 analysis_failed`);
  assert.strictEqual(stateRows.length, literalCount,
    `R37 生成结果的稳定态数(${stateRows.length})与 LIFECYCLE_STATES 字面量条目数(${literalCount})不一致`);
  assert.strictEqual(stateRows.length, 11, `R37 稳定态全谱条目数=${stateRows.length}，预期 11`);

  database.closeDatabase();
  console.log(JSON.stringify({
    gate: 'TC65-R37-TRANSIENT-STATE',
    literalLifecycleStateCount: literalCount,
    stateRows,
    result: 'GREEN',
  }));
  await mlStub.close();
  app.quit();
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
