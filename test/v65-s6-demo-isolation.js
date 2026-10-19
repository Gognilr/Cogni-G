'use strict';

// TC65-S6：验证旧 UI 清理入口覆盖 V6.5 synthetic pack，并验证 PRODUCTION 拒绝生成。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s6-'));
app.setPath('userData', tempDir);

function ident(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function tableInfo(db, table) {
  return db.prepare(`PRAGMA table_info(${ident(table)})`).all();
}

function hasColumn(db, table, column) {
  return tableInfo(db, table).some(row => row.name === column);
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all().map(row => row.name);
}

function count(db, sql, ...params) {
  return Number(db.prepare(sql).get(...params).n || 0);
}

function countMarkedRows(db, packId) {
  const rows = {};
  for (const table of tableNames(db)) {
    if (!hasColumn(db, table, 'pack_id')) continue;
    rows[table] = count(db, `SELECT COUNT(*) AS n FROM ${ident(table)} WHERE pack_id=?`, packId);
  }
  return rows;
}

/**
 * 返回 { total, byTable }：只报总数的失败信息（"4 !== 0"）没法定位是哪张表漏了，
 * 排查得靠人肉遍历 schema。残留明细本来就是这条断言该给出的证据。
 */
function countOriginRows(db, packId) {
  let total = 0;
  const byTable = {};
  for (const table of tableNames(db)) {
    if (!hasColumn(db, table, 'pack_id') || !hasColumn(db, table, 'data_origin')) continue;
    const n = count(db, `SELECT COUNT(*) AS n FROM ${ident(table)} WHERE pack_id=? AND data_origin=?`, packId, 'SYNTHETIC_DEMO');
    if (n > 0) byTable[table] = n;
    total += n;
  }
  return { total, byTable };
}

// 本门自己也要分块：规模反例的回执集合可能超过 SQLITE_MAX_VARIABLE_NUMBER，
// 探针若不分块会先于被测代码报 `too many SQL variables`，把红态归错给实现。
const PROBE_CHUNK = 900;

function countByIds(db, table, column, ids) {
  if (!ids.length || !tableNames(db).includes(table) || !hasColumn(db, table, column)) return 0;
  let total = 0;
  for (let offset = 0; offset < ids.length; offset += PROBE_CHUNK) {
    const chunk = ids.slice(offset, offset + PROBE_CHUNK);
    total += count(db, `SELECT COUNT(*) AS n FROM ${ident(table)} WHERE ${ident(column)} IN (${chunk.map(() => '?').join(',')})`, ...chunk);
  }
  return total;
}

/**
 * TC65-DEMO-SCALE（V6.5 R17）：把「来源读数规模」变成被检验的维度。
 *
 * 本门原先只生成 spanDays:3 = 6 个批次，而交付规模的演示包有 21.6 万条
 * historian_observations。「一键清除仍彻底」这句话在 6 个批次上是**恒真**的：
 * 清理可能需要处理大量来源关系；若门只生成少量读数，无法验证大批次清理路径。
 * 本门保留 SQLite 变量上限（本仓库实测 32766）作为规模下界，并避免重新引入样本行身份列表。
 * 2026-08-16 实测：交付库上点「清除演示数据」
 * 直接抛 RangeError，即这条能力在任何真实规模的库上从来没有跑通过，而本门看不见。
 *
 * 故在生成后通过原值推导接口为单回执增加 33,000 个规范读数与来源，清理仍须全部完成。
 */
const SCALE_PROBE_FIELD = 'tc65_scale_probe';
const SCALE_PROBE_ROWS = 33000;

function injectObservationScale(db, importBatchId) {
  const processCode = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(importBatchId)?.process_code;
  assert.ok(processCode, '规模探针必须绑定到演示回执的真实工艺');
  db.prepare(`INSERT OR REPLACE INTO field_dictionary
    (field_code,field_name,process_code,unit,field_category)
    VALUES (?, 'TC65 清理规模探针', ?, '', 'process')`).run(SCALE_PROBE_FIELD, processCode);
  const readings = Array.from({ length: SCALE_PROBE_ROWS }, (_, i) => ({
    sampledAt: new Date(Date.UTC(2020, 0, 1) + i * 60000).toISOString().slice(0, 19),
    value: i,
  }));
  require('./helpers/canonical-historian-fixture')(db, {
    batchId: importBatchId, processCode, fieldCode: SCALE_PROBE_FIELD,
    readings, origin: 'SYNTHETIC_DEMO',
  });
}

/** 克隆一行并覆盖若干列，返回新主键——避免在门里硬编码整张表的列清单。 */
function cloneRow(db, table, sourceId, overrides) {
  const row = db.prepare(`SELECT * FROM ${ident(table)} WHERE id=?`).get(sourceId);
  assert.ok(row, `克隆源行不存在: ${table}#${sourceId}`);
  const merged = Object.assign({}, row, overrides);
  delete merged.id;
  const cols = Object.keys(merged);
  const info = db.prepare(`INSERT INTO ${ident(table)} (${cols.map(ident).join(',')})
    VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(col => merged[col]));
  return Number(info.lastInsertRowid);
}

/**
 * TC65-DEMO-DRAFT-BOUNDARY（V6.5 R17）：驳回沉淀草稿（R13/R14）的清除边界。
 *
 * constraint_rules 既没有 pack_id 也没有 data_origin，本门的两个残留探针
 * （markerResidue / originResidue）结构上看不见它——草稿规则此前完全在清除边界之外。
 * 这里造两条草稿把边界的**两侧**都钉死：
 *   ① packOnly：来源全在演示包内 → 清除后必须消失；
 *   ② mixed：一半来源在演示包内、一半挂在用户自建任务上 → 必须存活，且用户侧来源行不受损。
 * 只删 ① 不删 ② 才算边界正确；把 constraint_rules 整张表清掉同样是错的。
 */
function buildDraftBoundaryFixture(db, packTaskIds) {
  const packRecommendation = db.prepare(
    `SELECT id, task_id FROM recommendations WHERE task_id IN (${packTaskIds.map(() => '?').join(',')}) ORDER BY id LIMIT 1`
  ).get(...packTaskIds);
  assert.ok(packRecommendation, '夹具前提不成立：演示包内必须至少有一条建议');

  // 用户自建任务 + 其建议：pack_id=NULL、task_source 非 system_demo_seed，任何清除路径都不该碰。
  const userTaskId = cloneRow(db, 'analysis_tasks', packRecommendation.task_id, {
    task_code: 'TC65-DRAFT-BOUNDARY-USER-TASK',
    task_source: 'manual_create',
    target_summary: 'TC65 用户自建任务（清除边界反例，勿删）',
    pack_id: null,
    data_origin: 'LEGACY_EXISTING',
  });
  const userRecommendationId = cloneRow(db, 'recommendations', packRecommendation.id, {
    task_id: userTaskId,
    recommendation_code: 'TC65-DRAFT-BOUNDARY-USER-REC',
    expert_decision_status: 'rejected',
    pack_id: null,
    data_origin: 'LEGACY_EXISTING',
  });

  const insertRule = db.prepare(`INSERT INTO constraint_rules
    (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression,
     priority_level, hit_action, rule_description, enabled, source)
    VALUES (?,?,'forbidden_adjustment','metric','tc65_boundary','', 'medium','warn',?,0,'auto_from_rejection')`);
  const insertSource = db.prepare(`INSERT INTO constraint_rule_rejection_sources
    (rule_id, recommendation_id, task_id, created_at) VALUES (?,?,?,?)`);
  const now = new Date().toISOString();

  const packOnlyRuleId = Number(insertRule.run(
    'TC65-DRAFT-PACK-ONLY', '[草稿] 全部来源在演示包内', '来源全在演示包内，一键清除后必须消失').lastInsertRowid);
  insertSource.run(packOnlyRuleId, packRecommendation.id, packRecommendation.task_id, now);

  const mixedRuleId = Number(insertRule.run(
    'TC65-DRAFT-MIXED', '[草稿] 演示与真实来源混合', '仍有用户侧驳回证据支撑，一键清除后必须存活').lastInsertRowid);
  insertSource.run(mixedRuleId, packRecommendation.id, packRecommendation.task_id, now);
  insertSource.run(mixedRuleId, userRecommendationId, userTaskId, now);

  return { packOnlyRuleId, mixedRuleId, userTaskId, userRecommendationId };
}

async function main() {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const { demoDataService } = require(path.join(root, 'dist', 'services', 'demo-data-service'));
  const { switchMode } = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
  const dbPath = path.join(tempDir, 'chemical-decision.db');
  const packId = 'v65-needle-coke-3y';

  database.initDatabase(dbPath);
  try {
    const db = database.getDatabase();
    await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 8654321, dryRun: false });
    const generated = count(db, 'SELECT COUNT(*) AS n FROM production_batches WHERE pack_id=?', packId);
    assert.ok(generated > 0, '清理门前必须先存在 V6.5 synthetic 批次');

    const batchIds = db.prepare('SELECT id FROM production_batches WHERE pack_id=?').all(packId).map(row => row.id);
    const runIds = db.prepare('SELECT id FROM economic_calculation_runs WHERE pack_id=?').all(packId).map(row => row.id);
    const importBatchIds = db.prepare('SELECT batch_id FROM historian_import_batches WHERE pack_id=?').all(packId).map(row => row.batch_id);
    const packTaskIds = db.prepare('SELECT id FROM analysis_tasks WHERE pack_id=?').all(packId).map(row => row.id);
    assert.ok(importBatchIds.length > 0, '规模反例前提不成立：演示包必须有导入回执批次');
    assert.ok(packTaskIds.length > 0, '草稿边界反例前提不成立：演示包必须有分析任务');

    injectObservationScale(db, importBatchIds[0]);
    const scaleProbeFieldId = db.prepare('SELECT field_id FROM historian_field_keys WHERE field_code=?')
      .get(SCALE_PROBE_FIELD)?.field_id;
    assert.ok(scaleProbeFieldId, '规模反例前提不成立：规范字段键必须写入');
    const packObservationIds = countByIds(db, 'historian_observation_sources', 'batch_id', importBatchIds);
    // 反例只有在 id 列表真的越过 SQLITE_MAX_VARIABLE_NUMBER 时才成立，否则这条断言是恒真的。
    assert.ok(packObservationIds > 32766,
      `规模反例失效：演示包观测回执只有 ${packObservationIds} 条，未越过 SQLite 变量上限 32766`);

    const draftFixture = buildDraftBoundaryFixture(db, packTaskIds);

    const cleared = demoDataService.clearNeedleCokeDemoData();
    const markedAfterClear = countMarkedRows(db, packId);
    const markerResidue = Object.values(markedAfterClear).reduce((sum, value) => sum + value, 0);
    const originResidue = countOriginRows(db, packId);
    const orphanEconomic = countByIds(db, 'batch_economic_results', 'batch_id', batchIds)
      + countByIds(db, 'batch_economic_results', 'actual_run_id', runIds)
      + countByIds(db, 'batch_economic_results', 'estimated_run_id', runIds)
      + countByIds(db, 'batch_economic_results', 'scenario_run_id', runIds);
    const orphanHistorianSources = countByIds(db, 'historian_observation_sources', 'batch_id', importBatchIds);

    assert.strictEqual(markerResidue, 0, `一键清理后仍有 pack_id 残留: ${JSON.stringify(markedAfterClear)}`);
    assert.strictEqual(originResidue.total, 0,
      `一键清理后仍有 SYNTHETIC_DEMO 证据残留：${JSON.stringify(originResidue.byTable)}`);
    assert.strictEqual(orphanEconomic, 0, '一键清理后 batch_economic_results 仍引用已删除演示批次/运行');
    assert.strictEqual(orphanHistorianSources, 0, '一键清理后规范观测来源仍引用已删除导入批次');

    // 规模维度：来源回执超过变量上限时，规范事实及来源也必须清干净。
    const scaleProbeLeft = count(db, 'SELECT COUNT(*) AS n FROM historian_observations WHERE field_id=?', scaleProbeFieldId);
    const scaleSourceLeft = count(db, `SELECT COUNT(*) AS n FROM historian_observation_sources s
      JOIN historian_field_keys f USING(field_id) WHERE f.field_code=?`, SCALE_PROBE_FIELD);
    assert.strictEqual(scaleProbeLeft, 0, `一键清理后仍有 ${scaleProbeLeft} 条超限规模观测残留`);
    assert.strictEqual(scaleSourceLeft, 0, '一键清理后仍有超限规模观测回执残留');

    // 草稿边界：只删来源全在包内的草稿，混合来源的草稿及其用户侧证据必须完好。
    const packOnlyDraftLeft = count(db, 'SELECT COUNT(*) AS n FROM constraint_rules WHERE id=?', draftFixture.packOnlyRuleId);
    const mixedDraftLeft = count(db, 'SELECT COUNT(*) AS n FROM constraint_rules WHERE id=?', draftFixture.mixedRuleId);
    const mixedDraftSources = db.prepare('SELECT recommendation_id FROM constraint_rule_rejection_sources WHERE rule_id=?')
      .all(draftFixture.mixedRuleId).map(row => row.recommendation_id);
    const userRecommendationLeft = count(db, 'SELECT COUNT(*) AS n FROM recommendations WHERE id=?', draftFixture.userRecommendationId);
    const danglingDraftSources = count(db,
      'SELECT COUNT(*) AS n FROM constraint_rule_rejection_sources WHERE recommendation_id NOT IN (SELECT id FROM recommendations)');
    assert.strictEqual(packOnlyDraftLeft, 0, '一键清理后来源全在演示包内的驳回沉淀草稿仍残留在规则中心');
    assert.strictEqual(mixedDraftLeft, 1, '一键清理误删了仍有用户侧驳回证据支撑的草稿');
    assert.deepStrictEqual(mixedDraftSources, [draftFixture.userRecommendationId], '混合来源草稿的用户侧来源行未被完整保留');
    assert.strictEqual(userRecommendationLeft, 1, '一键清理误删了用户自建任务下的建议');
    assert.strictEqual(danglingDraftSources, 0, '一键清理后仍有指向已删除建议的草稿来源行');

    const second = demoDataService.clearNeedleCokeDemoData();
    const secondRemoved = Object.values(second.removed).reduce((sum, value) => sum + Number(value || 0), 0);
    assert.strictEqual(secondRemoved, 0, '重复清理必须幂等，不应产生新增删除');

    switchMode('PRODUCTION', { name: 'V65 S6 gate' }, db);
    let rejection;
    try {
      await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 8654322, dryRun: false });
    } catch (error) {
      rejection = error;
    }
    assert.ok(rejection && rejection.errorCode === 'RUNTIME_MODE_FORBIDDEN', 'PRODUCTION 必须拒绝 seed-factory 生成');

    console.log(JSON.stringify({
      gate: 'TC65-DEMO-ISOLATION+TC65-DEMO-SCALE+TC65-DEMO-DRAFT-BOUNDARY+TC65-PRODUCTION-REJECTION',
      generated,
      cleared: cleared.removed,
      markerResidue,
      originResidue,
      orphanEconomic,
      orphanHistorianSources,
      scale: { injectedRows: SCALE_PROBE_ROWS, packObservationReceipts: packObservationIds, leftAfterClear: scaleProbeLeft },
      draftBoundary: {
        packOnlyRuleId: draftFixture.packOnlyRuleId,
        packOnlyDraftLeft,
        mixedRuleId: draftFixture.mixedRuleId,
        mixedDraftLeft,
        mixedDraftSources,
        userRecommendationLeft,
        danglingDraftSources,
      },
      idempotent: secondRemoved === 0,
      productionRejection: { errorCode: rejection.errorCode, rule: rejection.rule },
      result: 'GREEN',
    }));
  } finally {
    database.closeDatabase();
    await mlStub.close();
    app.quit();
  }
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
