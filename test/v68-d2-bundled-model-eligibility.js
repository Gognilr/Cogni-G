'use strict';

/** V6.8 D2: bundled synthetic models are disclosed and cannot cross production prediction gates. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
let failed = 0;
const passed = [];
async function check(name, run) {
  try { await run(); passed.push(name); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-d2-'));
  let database;
  try {
    app.setPath('userData', tempDir);
    database = require(path.join(root, 'dist/main/database'));
    database.initDatabase(path.join(tempDir, 'd2.db'));
    const db = database.getDatabase();
    const provenance = require(path.join(root, 'dist/services/bundled-model-provenance'));
    const modelDir = path.join(tempDir, 'needle_coke');
    fs.mkdirSync(modelDir, { recursive: true });
    provenance.writeBundledModelOrigin(modelDir, {
      appVersion: 'test', seededAt: new Date(0).toISOString(), source: 'packaged_resources',
      data_origin: 'SYNTHETIC_DEMO', customer_prediction_allowed: false,
    });
    const marker = provenance.readBundledModelOrigin(modelDir);
    await check('随包模型本机来源标记明确写出合成数据和禁止客户预测', () => {
      assert.strictEqual(marker.data_origin, 'SYNTHETIC_DEMO');
      assert.strictEqual(marker.customer_prediction_allowed, false);
      const db = { prepare: () => ({ get: () => ({ n: 0 }) }) };
      const verdict = provenance.assessFactoryModel('needle_coke', db, tempDir);
      assert.strictEqual(verdict.bundled_data_origin, 'SYNTHETIC_DEMO');
      assert.match(verdict.reason, /合成演示数据/);
      assert.strictEqual(verdict.bundled_model_customer_prediction_allowed, false);
    });

    const registryModule = require(path.join(root, 'dist/services/model-registry-service'));
    const qualificationModule = require(path.join(root, 'dist/services/model-qualification-service'));
    const runtimeModule = require(path.join(root, 'dist/services/runtime-mode-service'));
    const eligibilityModule = require(path.join(root, 'dist/services/ml-model-eligibility'));
    const bridgeModule = require(path.join(root, 'dist/services/ml-bridge-service'));
    const registry = registryModule.modelRegistryService;
    const qualification = qualificationModule.modelQualificationService;
    const originalList = registry.list;
    const originalVerify = registry.verifyRegisteredModel;
    const originalLatest = qualification.latest;
    const originalProduction = runtimeModule.isProductionMode;
    const activeModel = { id: 91, process_code: 'needle_coke', status: 'active' };
    registry.list = () => [activeModel];
    registry.verifyRegisteredModel = () => ({ registry: activeModel, evidence: { job: currentEvidence, metrics: currentEvidence.metrics } });
    qualification.latest = () => ({ qualification_status: 'QUALIFIED', evidence_complete: true });
    runtimeModule.isProductionMode = () => true;

    const productionBacktestMetrics = {
      status: {
        YIELD: {
          validation_mode: 'time_rolling_batch',
          validation_available: true,
          skill_score: 0.2,
          previous_value_baseline: { available: true, skill_score: 0.1 },
        },
      },
      version: {
        interval_calibration: {
          YIELD: { status: 'available', split_mode: 'time_rolling_batch', empirical_coverage: 0.9 },
        },
      },
    };
    let currentEvidence = {
      status: 'validated', source_type: 'LOCAL_TRAINING', source_reference: 'training-run-91',
      dataset_snapshot_json: '{"data_origin":"SYNTHETIC_DEMO","pack_id":"builtin-needle-coke-demo"}',
      training_config_json: '{"target_field_codes":["YIELD"]}',
      metrics: productionBacktestMetrics,
    };
    await check('生产模式即使存在伪造/遗留的 QUALIFIED 行，合成来源模型仍不可进入资格结果', () => {
      const result = eligibilityModule.resolveActiveQualifiedModel('needle_coke');
      assert.deepStrictEqual(result, { eligible: false, reasonCode: 'ML_NON_PRODUCTION_MODEL' });
    });

    currentEvidence = {
      status: 'validated', source_type: 'LOCAL_TRAINING', source_reference: 'training-run-91',
      dataset_snapshot_json: '{"data_origin":"REAL_PRODUCTION","batch_count":8}',
      training_config_json: '{"feature_field_codes":["F_1"],"target_field_codes":["YIELD"]}',
      metrics: productionBacktestMetrics,
    };
    db.prepare(`INSERT INTO ml_readiness_configuration
      (process_code,model_registry_id,model_schema_version,capability,config_version,thresholds_json,source_action,created_by_name)
      VALUES ('needle_coke',91,'test-schema','model_qualification','d2-test','{"min_interval_coverage":0.8}','D2_TEST','D2 Test')`).run();
    await check('生产模式允许通过同一资格门的真实训练收据', () => {
      const result = eligibilityModule.resolveActiveQualifiedModel('needle_coke');
      assert.strictEqual(result.eligible, true);
      assert.strictEqual(result.model.id, activeModel.id);
    });

    currentEvidence.dataset_snapshot_json = '{"data_origin":"SYNTHETIC_DEMO"}';
    runtimeModule.isProductionMode = () => false;
    registry.verifyRegisteredModel = () => { throw new Error('non-production demonstration should not need a promotion receipt'); };
    await check('演示/开发模式仍可读取随包模型，不把客户上岗限制外推到演示', () => {
      const result = eligibilityModule.resolveActiveQualifiedModel('needle_coke');
      assert.strictEqual(result.eligible, true);
    });

    runtimeModule.isProductionMode = () => true;
    registry.list = () => [];
    const bridge = new bridgeModule.MLBridgeService();
    bridge.processCodeForTask = () => 'needle_coke';
    let healthChecks = 0;
    let predictCalls = 0;
    bridge.isHealthy = async () => { healthChecks++; return true; };
    bridge.callMLService = async () => { predictCalls++; return {}; };
    await check('底层 predict 和 predictEphemeral 在访问侧车前先 fail-closed', async () => {
      await assert.rejects(bridge.predict({ task_id: 1, context_json: {} }), /ML_NO_QUALIFIED_MODEL/);
      await assert.rejects(bridge.predictEphemeral({ task_id: 1, context_json: {} }), /ML_NO_QUALIFIED_MODEL/);
      assert.strictEqual(healthChecks, 0, '无已上岗模型时不应探测/调用侧车');
      assert.strictEqual(predictCalls, 0, '无已上岗模型时不得发出 /predict');
    });

    const bridgeSource = fs.readFileSync(path.join(root, 'src/services/ml-bridge-service.ts'), 'utf8');
    const directSource = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
    const uiSource = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    await check('A1 资格投影、predict 双底层门和 UI 来源披露都保持接线', () => {
      assert(directSource.includes('resolveActiveQualifiedModel(_taskProcCode)'));
      assert(bridgeSource.includes('assertProductionModelEligible(processCode, \'predict\')'));
      assert(bridgeSource.includes('assertProductionModelEligible(processCode, \'predictEphemeral\')'));
      assert(uiSource.includes("_mlFactory.bundled_data_origin === 'SYNTHETIC_DEMO'"));
    });

    registry.list = originalList;
    registry.verifyRegisteredModel = originalVerify;
    qualification.latest = originalLatest;
    runtimeModule.isProductionMode = originalProduction;
    console.log(failed === 0 ? `TC68-D2-BUNDLED-MODEL-ELIGIBILITY 全部通过 ${passed.length} 项` : `TC68-D2-BUNDLED-MODEL-ELIGIBILITY 失败 ${failed} 项`);
  } catch (error) {
    failed++;
    console.error((error && error.stack) || error);
  } finally {
    try { if (database) database.closeDatabase(); } catch { /* isolated database fixture cleanup */ }
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* isolated fixture cleanup */ }
  }
  app.exit(failed === 0 ? 0 : 1);
});
