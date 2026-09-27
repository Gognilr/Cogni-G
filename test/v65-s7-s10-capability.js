'use strict';

// TC65-S7 / S8 / S9 / S10：只通过 mlReadinessService 与真实服务产物验收能力门。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

// E2：经济模块默认关闭后 seed-factory 不再生成经济价格账套/核算快照（见方案 §5 T2-1）；
// 本门的三年语料规模会触发 R23 v2 证据发布，其查询硬依赖 economic_calculation_runs，
// 与「经济模块是否下线」这个 UI/IPC 层开关无关，故显式打开生成态。
process.env.COGNIG_ECONOMICS = '1';

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s7-s10-'));
app.setPath('userData', tempDir);
const PACK_ID = 'v65-needle-coke-3y';
const PROCESS_CODE = 'needle_coke';
const TARGET_FIELDS = [
  'prod_needle_coke_cte',
  'prod_needle_coke_sulfur',
  'prod_needle_coke_true_density',
  'prod_needle_coke_crystallite_size',
];

function ident(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function count(db, sql, ...params) {
  return Number(db.prepare(sql).get(...params).n || 0);
}

function tableExists(db, table) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function summarize(results) {
  return results.map(result => ({
    capability: result.capability,
    runnable: result.runnable,
    production_ready: result.production_ready,
    effective_sample_count: result.effective_sample_count,
    independent_batch_count: result.independent_batch_count,
    time_span_days: result.time_span_days,
    raw_material_domain_count: result.raw_material_domain_count,
    operating_domain_count: result.operating_domain_count,
    quality_blockers: result.quality_blockers,
    evidence_snapshot_id: result.evidence_snapshot_id,
  }));
}

function assertQualityBlockersClear(results) {
  const forbidden = new Set(['SOURCE_LINEAGE_MISSING', 'VERIFIED_LABEL_MISSING', 'STEADY_WINDOW_MISSING', 'CONFIRMED_BATCH_MISSING']);
  for (const result of results) {
    for (const blocker of result.quality_blockers) {
      assert.ok(!forbidden.has(blocker.code) || blocker.count === 0,
        `${result.capability} 质量证据阻塞: ${JSON.stringify(result.quality_blockers)}`);
    }
  }
}

async function main() {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const { mlReadinessService } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
  const { productionDimensionsOf } = require(path.join(root, 'dist', 'services', 'capability-gate-contract'));
  const dbPath = path.join(tempDir, 'chemical-decision.db');
  database.initDatabase(dbPath);

  try {
    const report = await seedFactoryService.generate({
      scenario: 'needle-coke', spanDays: 1095, seed: 76543210, dryRun: false,
    });
    const db = database.getDatabase();
    const modelId = Number(db.prepare("SELECT id FROM ml_model_registry WHERE pack_id=? AND process_code=? ORDER BY id LIMIT 1")
      .get(PACK_ID, PROCESS_CODE).id);
    assert.ok(modelId > 0, 'S7/S8 必须使用 seed-factory 实际生成的 model_registry_id');

    const baseline = mlReadinessService.getAll(PROCESS_CODE, modelId, db);
    assert.strictEqual(baseline.length, 8, 'S7 必须得到八项能力结果');
    assert.ok(baseline.every(result => result.runnable), `八项 runnable 未全绿: ${JSON.stringify(summarize(baseline))}`);
    assertQualityBlockersClear(baseline);
    assert.ok(baseline.every(result => result.evidence_snapshot_id), '八项能力都必须能回指 evidence_snapshot_id');

    // S7 先红：把所有生成批次降为 C，重新走服务层原始入口；不改门槛、不改 COUNT 断言。
    const originalGrades = db.prepare('SELECT id,data_quality_grade FROM production_batches WHERE pack_id=?').all(PACK_ID);
    db.prepare('UPDATE production_batches SET data_quality_grade=? WHERE pack_id=?').run('C', PACK_ID);
    const qualityRed = mlReadinessService.getAll(PROCESS_CODE, modelId, db);
    assert.ok(qualityRed.every(result => !result.production_ready),
      `全 C 后 production_ready 仍有绿项: ${JSON.stringify(summarize(qualityRed))}`);
    assert.ok(qualityRed.some(result => result.quality_blockers.some(blocker => blocker.code === 'QUALITY_GRADE_C' && blocker.count > 0)),
      `全 C 后未出现质量等级阻塞: ${JSON.stringify(summarize(qualityRed))}`);
    // V6.5 复核修正：原完成门写的是"八项必须重新变红"，该要求不可满足，且被降级成
    // 只算不断言的死变量。两项对批次质量等级天然免疫，原因在服务实现里：
    //   · dag —— 走 deriveDagEvidenceSummary，只按 process_code 过滤 recommendations，
    //     全程不读 production_batches.data_quality_grade；
    //   · model_qualification —— 直接 COUNT(model_qualifications)，同样不看批次等级。
    // 因此正确判据是"恰好 6 项变红，且免疫的恰好是这两项"。写死 6 而不是 >=6：
    // 若将来某次改动让 dag/model_qualification 也跟着批次等级走，或让第三项变得免疫，
    // 本断言都必须红——那是能力语义变了，需要人来判断，不该被范围断言吞掉。
    const redRunnableCount = qualityRed.filter(result => !result.runnable).length;
    const stillRunnable = qualityRed.filter(result => result.runnable).map(result => result.capability).sort();
    assert.strictEqual(redRunnableCount, 6, `全 C 后应恰好 6 项失去 runnable，实际 ${redRunnableCount}: ${JSON.stringify(summarize(qualityRed))}`);
    assert.deepStrictEqual(stillRunnable, ['dag', 'model_qualification'],
      `全 C 后仍 runnable 的能力必须且只能是 dag/model_qualification，实际 ${JSON.stringify(stillRunnable)}`);
    for (const row of originalGrades) db.prepare('UPDATE production_batches SET data_quality_grade=? WHERE id=?').run(row.data_quality_grade, row.id);

    const restored = mlReadinessService.getAll(PROCESS_CODE, modelId, db);
    assert.ok(restored.every(result => result.runnable), '恢复批次等级后八项 runnable 必须恢复');

    // S8 先红：降低真实 OOD 配置阈值，必须由 readiness service 报 OOD_RATE_EXCEEDED。
    const configs = db.prepare('SELECT * FROM ml_readiness_configuration WHERE process_code=? AND model_registry_id=? ORDER BY id')
      .all(PROCESS_CODE, modelId);
    assert.strictEqual(configs.length, 8, 'S8 必须存在八项冻结配置');
    const originalThresholds = new Map(configs.map(row => [row.id, row.thresholds_json]));
    // V6.7 J69：OOD 维只对声明了它的能力有语义；给 dag/corpus_export 之流写 OOD 值会让整份门槛
    // fail-closed 成「未配置」——那是另一条红，不是 OOD 超限。所以反例只压声明了 OOD 的能力。
    const oodCapabilities = new Set(configs.map(row => row.capability).filter(cap => productionDimensionsOf(cap)?.oodRate === true));
    assert.ok(oodCapabilities.size >= 1, 'S8 至少要有一项能力声明 OOD 维，反例才有对象');
    const lowerOodThreshold = db.prepare('UPDATE ml_readiness_configuration SET thresholds_json=? WHERE id=?');
    for (const row of configs) {
      if (oodCapabilities.has(row.capability)) lowerOodThreshold.run(JSON.stringify({ ...JSON.parse(row.thresholds_json), max_ood_rate: 0.001 }), row.id);
    }
    const oodRed = mlReadinessService.getAll(PROCESS_CODE, modelId, db).filter(result => oodCapabilities.has(result.capability));
    assert.strictEqual(oodRed.length, oodCapabilities.size);
    assert.ok(oodRed.every(result => !result.production_ready), `低 OOD 阈值后仍有 production_ready: ${JSON.stringify(summarize(oodRed))}`);
    assert.ok(oodRed.every(result => result.quality_blockers.some(blocker => blocker.code === 'OOD_RATE_EXCEEDED' && blocker.count > 0)),
      `低 OOD 阈值后声明 OOD 维的能力未报告 OOD_RATE_EXCEEDED: ${JSON.stringify(summarize(oodRed))}`);
    for (const [id, thresholdsJson] of originalThresholds) db.prepare('UPDATE ml_readiness_configuration SET thresholds_json=? WHERE id=?').run(thresholdsJson, id);

    // S8 第二个反例：删除配置，必须 fail-closed 到 PRODUCTION_THRESHOLD_CONFIGURATION_MISSING。
    // ⚠ V6.7 J69：8 项**全部**都有产品冻结入口了，所以"缺门槛"只有一种含义——还没冻。
    //   逐项断言（而不是 `every(...some(...))`）：哪一项没 fail-closed 要能当场点名。
    db.prepare('DELETE FROM ml_readiness_configuration WHERE process_code=? AND model_registry_id=?').run(PROCESS_CODE, modelId);
    const missingConfig = mlReadinessService.getAll(PROCESS_CODE, modelId, db);
    assert.ok(missingConfig.every(result => !result.production_ready), '删除配置后不得保留 production_ready');
    assert.ok(missingConfig.length === 8, `能力门应为 8 项，实际 ${missingConfig.length}——候选集形状不对，下面的逐项断言会失去意义`);
    for (const result of missingConfig) {
      assert.ok(result.quality_blockers.some(blocker => blocker.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
        `${result.capability} 删除配置后未 fail-closed: ${JSON.stringify(result.quality_blockers)}`);
    }
    const configColumns = ['process_code', 'model_registry_id', 'model_schema_version', 'capability', 'config_version', 'thresholds_json',
      'source_action', 'created_by_user_id', 'created_by_name', 'created_at', 'active', 'pack_id', 'data_origin'];
    const restoreConfig = db.prepare(`INSERT INTO ml_readiness_configuration (${configColumns.join(',')}) VALUES (${configColumns.map(() => '?').join(',')})`);
    for (const row of configs) restoreConfig.run(...configColumns.map(column => row[column]));
    const green = mlReadinessService.getAll(PROCESS_CODE, modelId, db);
    assert.ok(green.some(result => result.production_ready && result.evidence_snapshot_id),
      `恢复配置后没有 production_ready 绿项: ${JSON.stringify(summarize(green))}`);

    // S9 基础信息：只验服务/仓储真正产出的事实，不手工补能力输出。
    const semanticFields = db.prepare(`SELECT field_code,quantity_kind,mapping_status FROM field_dictionary WHERE field_code IN (${TARGET_FIELDS.map(() => '?').join(',')},?,?,?)`)
      .all(...TARGET_FIELDS, 'rm_fuel_gas_heat_value', 'prod_light_hc_distillation', 'v65_feed_quantity');
    const requiredSemanticCodes = ['rm_fuel_gas_heat_value', 'prod_needle_coke_cte', 'prod_needle_coke_crystallite_size', 'prod_light_hc_distillation'];
    const semanticRows = db.prepare(`SELECT field_code,quantity_kind,mapping_status FROM field_dictionary WHERE field_code IN (${requiredSemanticCodes.map(() => '?').join(',')})`)
      .all(...requiredSemanticCodes);
    assert.strictEqual(semanticRows.length, requiredSemanticCodes.length, 'S9 四个语义字段必须存在');
    assert.ok(semanticRows.every(row => row.quantity_kind !== 'UNKNOWN' && row.mapping_status !== 'DRAFT'), `S9 语义仍未收口: ${JSON.stringify(semanticRows)}`);
    assert.ok(count(db, `SELECT COUNT(*) AS n FROM field_semantic_revisions WHERE field_code IN (${requiredSemanticCodes.map(() => '?').join(',')})`, ...requiredSemanticCodes) >= 4,
      'S9 语义修订必须有追加式记录');
    assert.strictEqual(count(db, `SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE is_active=1 AND (process_code IS NULL OR trim(process_code)='')`), 0,
      'S9 活跃图谱节点不得缺工艺归属');
    const namedUsers = ['v65_model_validator', 'v65_process_engineer', 'v65_operator', 'v65_quality_reviewer'];
    assert.strictEqual(count(db, `SELECT COUNT(*) AS n FROM users WHERE username IN (${namedUsers.map(() => '?').join(',')}) AND role='operator'`, ...namedUsers), namedUsers.length,
      'S9 四个非 admin 职责账号必须存在');
    assert.ok(count(db, `SELECT COUNT(*) AS n FROM user_access_scopes WHERE user_id IN (SELECT id FROM users WHERE username IN (${namedUsers.map(() => '?').join(',')}))`, ...namedUsers) >= namedUsers.length,
      'S9 职责账号必须有最小作用域');
    assert.strictEqual(count(db, 'SELECT COUNT(*) AS n FROM historian_tag_mappings WHERE pack_id=?', PACK_ID), 8, 'S9 Historian/LIMS 位号映射必须完整');
    assert.strictEqual(count(db, 'SELECT COUNT(*) AS n FROM quality_lag_configs WHERE pack_id=?', PACK_ID), 4, 'S9 时滞配置必须完整');
    assert.ok(count(db, 'SELECT COUNT(*) AS n FROM label_pairings WHERE pack_id=?', PACK_ID) > 0, 'S9 标签配对必须由真实对齐链产出');
    assert.ok(count(db, 'SELECT COUNT(*) AS n FROM operation_cycles WHERE pack_id=?', PACK_ID) > 0 && count(db, 'SELECT COUNT(*) AS n FROM cycle_features WHERE pack_id=?', PACK_ID) > 0,
      'S9 周期及周期特征必须存在');
    assert.ok(count(db, "SELECT COUNT(*) AS n FROM source_profiles WHERE applicable_scope='V6.5 SYNTHETIC_DEMO'") > 0
      && count(db, 'SELECT COUNT(*) AS n FROM source_profile_mappings WHERE process_code=?', PROCESS_CODE) > 0
      && count(db, 'SELECT COUNT(*) AS n FROM source_profile_mapping_revisions') > 0, 'S9 来源档案/映射 revision 必须存在');
    assert.ok(count(db, 'SELECT COUNT(*) AS n FROM model_configs WHERE model_code=?', 'v65-local-demo') > 0, 'S9 本地模型配置必须存在');

    // S10 空表补全：能力真跑产物与种子化演示产物分桶记录，禁止把直接 INSERT
    // 的演示行冒充 capability output。
    const capabilityProducts = {
      pred_bias_state: count(db, `SELECT COUNT(*) AS n FROM pred_bias_state WHERE field_code IN (${TARGET_FIELDS.map(() => '?').join(',')})`, ...TARGET_FIELDS),
      feature_lineage: count(db, 'SELECT COUNT(*) AS n FROM feature_lineage WHERE pack_id=?', PACK_ID),
    };
    const seedizedProducts = {
      cp_cluster_labels: count(db, 'SELECT COUNT(*) AS n FROM cp_cluster_labels WHERE pack_id=?', PACK_ID),
      expert_experiences: count(db, 'SELECT COUNT(*) AS n FROM expert_experiences WHERE pack_id=?', PACK_ID),
      task_field_mappings: count(db, 'SELECT COUNT(*) AS n FROM task_field_mappings WHERE pack_id=?', PACK_ID),
      causal_edges: count(db, 'SELECT COUNT(*) AS n FROM causal_edges WHERE pack_id=?', PACK_ID),
      ml_prediction_results: count(db, 'SELECT COUNT(*) AS n FROM ml_prediction_results WHERE pack_id=?', PACK_ID),
      ml_pool_samples: count(db, 'SELECT COUNT(*) AS n FROM ml_pool_samples WHERE pack_id=?', PACK_ID),
      distillation_corpus: count(db, 'SELECT COUNT(*) AS n FROM distillation_corpus WHERE pack_id=?', PACK_ID),
    };
    for (const [table, rows] of Object.entries({ ...capabilityProducts, ...seedizedProducts })) assert.ok(rows > 0, `S10 ${table} 仍为空`);
    assert.ok(tableExists(db, 'field_semantic_revisions'), 'S9/S10 依赖的语义修订表必须存在');

    console.log(JSON.stringify({
      gate: 'TC65-CAPABILITY+TC65-PROD-READY+TC65-BASEINFO+TC65-EMPTY-TABLES',
      report: { datasetSha256: report.datasetSha256, modelId, spanDays: report.plan.spanDays },
      baseline: summarize(baseline),
      red: { qualityRed: summarize(qualityRed), redRunnableCount },
      oodRed: summarize(oodRed),
      missingConfig: summarize(missingConfig),
      green: summarize(green),
      capabilityProducts,
      seedizedProducts,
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
