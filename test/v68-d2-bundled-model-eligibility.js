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
    const { DATA_ENGINE_USER_ID } = require(path.join(root, 'dist/main/data-engine-identity'));
    const activeModel = { id: 91, process_code: 'needle_coke', status: 'active', training_run_evidence_id: 71,
      training_run_id: 'training-run-91', model_version: 'test-schema', dataset_sha256: 'a'.repeat(64), evidence_sha256: 'b'.repeat(64) };
    registry.list = () => [activeModel];
    registry.verifyRegisteredModel = () => ({ registry: activeModel, evidence: { job: currentEvidence, metrics: currentEvidence.metrics } });
    const complete = {
      id: 'q91', model_registry_id: 91, qualification_status: 'QUALIFIED', evidence_complete: true,
      engineering_complete: true, missing_evidence: [], gate_results: {
        DATA: true, TIME_HOLDOUT: true, BATCH_HOLDOUT: true, OOD: true, ENGINEERING_TOLERANCE: true,
        SHADOW: true, D1_BACKTEST: true, D1_FORMAL: true,
      },
    };
    qualification.latest = () => complete;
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
      id: 71, process_code: activeModel.process_code, training_run_id: activeModel.training_run_id,
      dataset_sha256: activeModel.dataset_sha256, created_by_user_id: 12, lineage_status: 'active',
      status: 'validated', source_type: 'LOCAL_TRAINING', source_reference: 'training-run-91',
      dataset_snapshot_json: '{"data_origin":"REAL_PRODUCTION","batch_count":8}',
      training_config_json: '{"feature_field_codes":["F_1"],"target_field_codes":["YIELD"]}',
      metrics: productionBacktestMetrics,
    };
    db.prepare(`INSERT INTO ml_readiness_configuration
      (process_code,model_registry_id,model_schema_version,capability,config_version,thresholds_json,source_action,created_by_name)
      VALUES ('needle_coke',91,'test-schema','model_qualification','d2-test','{"min_interval_coverage":0.8}','D2_TEST','D2 Test')`).run();
    await check('D2 原样本仅登记覆盖率，缺冻结目标集合时不可当成功', () => {
      assert.deepStrictEqual(eligibilityModule.resolveProductionEligibleModel('needle_coke'),
        { eligible: false, reasonCode: 'ML_PRODUCTION_BACKTEST_INCOMPLETE' });
    });
    // Use a fresh model id instead of updating a frozen declaration.
    activeModel.id = complete.model_registry_id = 92;
    complete.id = 'q92';
    db.prepare(`INSERT INTO ml_readiness_configuration
      (process_code,model_registry_id,model_schema_version,capability,config_version,thresholds_json,source_action,created_by_name)
      VALUES ('needle_coke',92,'test-schema','model_qualification','d2-scoped','{"min_interval_coverage":0.8,"target_fields":["YIELD"]}','D2_TEST','D2 Test')`).run();
    await check('生产模式允许通过同一资格门的真实来源合成训练收据', () => {
      const result = eligibilityModule.resolveActiveQualifiedModel('needle_coke');
      assert.strictEqual(result.eligible, true);
      assert.strictEqual(result.model.id, activeModel.id);
    });

    const project = () => eligibilityModule.resolveProductionEligibleModel('needle_coke');
    const incomplete = { eligible: false, reasonCode: 'ML_QUALIFICATION_INCOMPLETE' };
    await check('生产投影不能借旧资格覆盖研发用途、准入拒绝或训练行的非生产来源', () => {
      const saved = currentEvidence;
      const config = JSON.parse(saved.training_config_json);
      const formal = { ...config, purpose: 'FORMAL', admission_grade: 'A', admission_decision: 'ALLOWED' };
      const verdict = (patch, origin = 'REAL_PRODUCTION') => {
        currentEvidence = { ...saved, data_origin: origin, training_config_json: JSON.stringify({ ...formal, ...patch }) };
        return project();
      };
      const rejected = { eligible: false, reasonCode: 'ML_NON_PRODUCTION_MODEL' };
      try {
        assert.strictEqual(verdict({}).eligible, true);
        assert.strictEqual(verdict({ admission_grade: 'B' }, 'IMPORTED').eligible, true);
        for (const patch of [
          { purpose: 'RESEARCH' }, { purpose: null },
          { admission_grade: 'UNASSESSED' }, { admission_grade: 'C' }, { admission_grade: 'D' },
          { admission_decision: 'PENDING_APPROVAL' }, { admission_decision: 'BLOCKED' },
          { admission_decision: 'RESEARCH_ONLY' }, { admission_decision: true },
          { admission_grade: 'B', admission_decision: undefined },
          { admission_grade: undefined }, { purpose: undefined },
        ]) assert.deepStrictEqual(verdict(patch), rejected, JSON.stringify(patch));
        for (const origin of ['SYNTHETIC_DEMO', 'MIXED', 'LEGACY_EXISTING', 'SANDBOX', null, '']) {
          assert.deepStrictEqual(verdict({}, origin), rejected, String(origin));
        }
        assert.strictEqual(eligibilityModule.qualifiedLocalModel('needle_coke'), null);
      } finally { currentEvidence = saved; }
    });
    await check('特征与标签按完整字段码互斥，不把同前缀当成同一列', () => {
      const saved = currentEvidence;
      const config = JSON.parse(saved.training_config_json);
      const verdict = (features) => {
        currentEvidence = { ...saved, training_config_json: JSON.stringify({ ...config, feature_field_codes: features }) };
        return project();
      };
      try {
        assert.strictEqual(verdict(['YIELD_OLD', 'F_1']).eligible, true);
        for (const malformed of [
          ['YIELD'], ['F_1', 'YIELD'], ['F_1', 'F_1'], ['F_1', ''], ['F_1', null],
          [' YIELD'], ['F_1', 42], ['F_1', {}], [], null, 'F_1', undefined,
        ]) assert.deepStrictEqual(verdict(malformed), incomplete, JSON.stringify(malformed));
        assert.strictEqual(eligibilityModule.qualifiedLocalModel('needle_coke'), null);
      } finally { currentEvidence = saved; }
    });
    await check('登记与资格齐备时仍须使用同版本冻结声明；读取异常拒绝', () => {
      const previousVersion = activeModel.model_version;
      const latest = qualification.latest;
      try {
        activeModel.model_version = 'other-schema';
        assert.deepStrictEqual(project(), { eligible: false, reasonCode: 'ML_PRODUCTION_BACKTEST_INCOMPLETE' });
        activeModel.model_version = previousVersion;
        qualification.latest = () => { throw new Error('unavailable'); };
        assert.deepStrictEqual(project(), { eligible: false, reasonCode: 'ML_MODEL_ELIGIBILITY_UNAVAILABLE' });
      } finally { activeModel.model_version = previousVersion; qualification.latest = latest; }
    });
    await check('生产读取只接受唯一活动模型，空工艺不做全库查找', () => {
      const list = registry.list;
      try {
        registry.list = () => { throw new Error('blank code must not reach registry'); };
        assert.deepStrictEqual(eligibilityModule.resolveProductionEligibleModel(' '), { eligible: false, reasonCode: 'ML_NO_QUALIFIED_MODEL' });
        registry.list = () => [activeModel, { ...activeModel, id: 93 }];
        assert.deepStrictEqual(project(), incomplete);
      } finally { registry.list = list; }
    });
    await check('资格和训练收据须与当前登记同工艺、同模型、同一条训练', () => {
      const verify = registry.verifyRegisteredModel;
      try {
        for (const patch of [{ process_code: 'second' }, { id: 72 }, { created_by_user_id: null },
          { training_run_id: 'other' }, { dataset_sha256: 'd'.repeat(64) }, { lineage_status: 'revoked' }]) {
          registry.verifyRegisteredModel = () => ({ registry: activeModel, evidence: {
            job: { ...currentEvidence, ...patch }, metrics: currentEvidence.metrics } });
          assert.deepStrictEqual(project(), incomplete);
        }
        for (const patch of [{ id: 93 }, { process_code: 'second' }, { status: 'retired' },
          { evidence_sha256: 'f'.repeat(64) }, { model_version: 'drifted' }]) {
          registry.verifyRegisteredModel = () => ({ ...verify(), registry: { ...activeModel, ...patch } });
          assert.deepStrictEqual(project(), incomplete);
        }
      } finally { registry.verifyRegisteredModel = verify; }
    });
    await check('资格必须逐门通过，旧绿灯、错号和真值字符串均不能代替', () => {
      const latest = qualification.latest;
      try {
        for (const patch of [{ model_registry_id: 91 }, { engineering_complete: false }, { evidence_complete: 'true' },
          { missing_evidence: ['缺证据'] }, { gate_results: {} },
          { gate_results: { ...complete.gate_results, D1_FORMAL: undefined } }, { gate_results: { ...complete.gate_results, CURRENT_SHADOW: false } }]) {
          qualification.latest = () => ({ ...complete, ...patch });
          assert.deepStrictEqual(project(), incomplete);
        }
        for (const gate of Object.keys(complete.gate_results)) {
          qualification.latest = () => ({ ...complete, gate_results: { ...complete.gate_results, [gate]: false } });
          assert.deepStrictEqual(project(), incomplete);
        }
      } finally { qualification.latest = latest; }
    });
    await check('引擎收据不可沿用无 CURRENT_SHADOW 的旧资格，合成完整投影也不启用 R54', () => {
      const latest = qualification.latest;
      const trainer = currentEvidence.created_by_user_id;
      try {
        currentEvidence.created_by_user_id = DATA_ENGINE_USER_ID;
        assert.deepStrictEqual(project(), incomplete);
        qualification.latest = () => ({ ...complete, gate_results: { ...complete.gate_results, CURRENT_SHADOW: true } });
        assert.strictEqual(project().eligible, true);
        assert.strictEqual(eligibilityModule.qualifiedLocalModel('needle_coke'), null);
      } finally { currentEvidence.created_by_user_id = trainer; qualification.latest = latest; }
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
