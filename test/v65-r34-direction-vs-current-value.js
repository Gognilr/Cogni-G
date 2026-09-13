'use strict';
/* V6.7 H2：`target_summary` 是任务列表里人会读的一句话，前缀已由内部标记 `V65_SYNTHETIC_DEMO：`
   改成人话 `演示数据：`（见 src/tools/seed-factory/service.ts 的 DEMO_NOTE）。下方 SQL 同步了字面量，
   **行集合与计数一字未变**。更稳的键是血缘列 `data_origin='SYNTHETIC_DEMO'`——它比前缀多覆盖
   R23 批次证据锚那几条任务，换过去要连带重标定本文件的计数基线，故另行处理，本轮只同步前缀。 */

// TC65-R34-DIRECTION-VS-CURRENT-VALUE：seed-factory 直接 INSERT INTO recommendations，
// 绕过了 recommendation-repository.ts::saveRecommendations() 里 R34 新增的
// attachCurrentValueAndValidateDirection() 收口（DIRECTION_CONFLICT_VS_CURRENT_VALUE
// fail-closed 校验 + 冻结 current_value_at_proposal 三列）。本门直接在生成结果的数据
// 形态上核对同一条不变量是否成立，因为产品侧那道门根本没被这条写路径经过。
//
// 反例判据：
//   ① 把 src/tools/seed-factory/service.ts 的方向来源从
//      directionFromCurrentValue(resolvedCurrent.value, mid) 改回旧的
//      suggestionDirectionForTarget(suggestionTarget.code) 硬编码——本门必须转红，
//      因为硬编码方向不保证与当前值自洽（h101 恒 decrease，但当前值经常低于区间
//      中点，此时"下调"物理上是错的）。
//   ② 把三个 current_value_* 列的写入去掉（或使 resolveOrBackfillTaskCurrentValue
//      失效）——本门必须转红，因为会出现 action_target_type='metric' 却三列全空的行。
//
// 只用隔离临时库；不触碰活动库。spanDays:3，与 v65-r37-transient-state.js 同规格，
// 不跑全量 1095 天语料。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r34-'));
app.setPath('userData', tempDir);

/**
 * 静态前置检查：确认 seed-factory 的方向来源真的接到了 resolveOrBackfillTaskCurrentValue
 * / directionFromCurrentValue，而不是残留调用旧的按字段硬编码函数。比对生成结果更快，
 * 能在生成跑之前就先暴露最直接的回退（改回硬编码方向但没删掉三列写入的情形）。
 */
function checkDirectionSourceLiteral() {
  const servicePath = path.join(root, 'src', 'tools', 'seed-factory', 'service.ts');
  const source = fs.readFileSync(servicePath, 'utf8');
  // 用函数定义而不是任意出现来判定——历史注释里仍会提到这个名字（叙述"此前为什么错"），
  // 只要它不再作为一个活的函数定义存在，就说明硬编码方向的实现已经被摘掉。
  assert.ok(!/function suggestionDirectionForTarget/.test(source),
    'R34 反例命中：按目标字段硬编码方向的 suggestionDirectionForTarget() 函数定义又回来了');
  const feedbackSite = source.slice(source.indexOf('private createFeedbackForTask'));
  assert.ok(!/suggestionDirectionForTarget\(/.test(feedbackSite),
    'R34 反例命中：createFeedbackForTask 仍在调用 suggestionDirectionForTarget()');
  assert.ok(/resolveOrBackfillTaskCurrentValue\(/.test(source) && /directionFromCurrentValue\(/.test(source),
    'R34 未找到当前值解析/方向推导的调用点，源码结构已变化，需要重新核对本门');
}

async function main() {
  checkDirectionSourceLiteral();

  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const dbPath = path.join(tempDir, 'chemical-decision.db');
  database.initDatabase(dbPath);
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 8654324, dryRun: false });
  const db = database.getDatabase();

  const recs = db.prepare(`SELECT r.id, r.action_target_type, r.action_direction,
      r.suggested_range_min, r.suggested_range_max,
      r.current_value_at_proposal, r.current_value_unit_at_proposal, r.current_value_source_table_at_proposal
    FROM recommendations r
    JOIN analysis_tasks t ON t.id = r.task_id
    WHERE t.target_summary LIKE '演示数据：任务 %'`).all();
  assert.ok(recs.length > 0, 'R34 本门没有取到任何种子建议，夹具本身失效');

  const metricRecs = recs.filter(row => row.action_target_type === 'metric');
  assert.ok(metricRecs.length > 0, 'R34 本门没有取到任何 metric 类建议，夹具本身失效');

  // 反例判据 ②：不得存在 action_target_type='metric' 却三列全空的建议。
  const allEmpty = metricRecs.filter(row =>
    row.current_value_at_proposal == null
    && row.current_value_unit_at_proposal == null
    && row.current_value_source_table_at_proposal == null);
  assert.strictEqual(allEmpty.length, 0,
    `TC65-R34-DIRECTION-VS-CURRENT-VALUE 反例命中：${allEmpty.length} 条 metric 建议三列全空：`
    + `${JSON.stringify(allEmpty.slice(0, 3))}`);

  // 反例判据 ①：increase/decrease 必须与「建议区间中点 vs 提出时刻当前值」自洽，
  // 判据与 src/repositories/recommendation-repository.ts::attachCurrentValueAndValidateDirection()
  // 的 conflict 表达式逐位对应（>= / <= 严格取反）。
  const directional = metricRecs.filter(row =>
    (row.action_direction === 'increase' || row.action_direction === 'decrease')
    && row.current_value_at_proposal != null
    && row.suggested_range_min != null && row.suggested_range_max != null);
  assert.ok(directional.length > 0, 'R34 本门没有取到任何可判定方向自洽性的建议，夹具本身失效');
  const conflicts = directional.filter(row => {
    const mid = (Number(row.suggested_range_min) + Number(row.suggested_range_max)) / 2;
    const current = Number(row.current_value_at_proposal);
    return (row.action_direction === 'increase' && mid <= current)
      || (row.action_direction === 'decrease' && mid >= current);
  });
  assert.strictEqual(conflicts.length, 0,
    `TC65-R34-DIRECTION-VS-CURRENT-VALUE 反例命中：${conflicts.length} 条建议方向与当前值矛盾：`
    + `${JSON.stringify(conflicts.slice(0, 3))}`);

  database.closeDatabase();
  console.log(JSON.stringify({
    gate: 'TC65-R34-DIRECTION-VS-CURRENT-VALUE',
    totalRecommendations: recs.length,
    metricRecommendations: metricRecs.length,
    directionalChecked: directional.length,
    result: 'GREEN',
  }));
  await mlStub.close();
  app.quit();
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
