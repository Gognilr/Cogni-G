'use strict';

/*
 * V5.7 M1（V6.0 Q5 改写）：训练证据的“数据集验证收据”不得被误读为已完成训练。
 *
 * 原用例走 experiment:validateTrainingJob 产出 dataset_validation 收据；实验设计中心 Q3 退役、
 * experiment_training_jobs 表 Q4 删除后，训练证据统一落 model_training_runs，注册边界由
 * model-registry-service.verifyRun（经 registerCandidate 入口）把关。本用例改在通用训练证据上
 * 复核同一不变量：仅通过数据集验证（validation 收据）不等于产生了模型版本，模型版本只能在
 * 注册时由不可变证据哈希铸造，且未通过验证的证据必须 fail-closed，不得被注册为可用模型。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-m1-'));
  let database;
  try {
    app.setPath('userData', userData);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(userData, 'm1.db'));
    const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const adminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m1-admin', 'M1 Admin', 'x', 'admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'M1 Admin', role: 'admin' };
    governance.grantAccess(actor, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'm1_pc' },
    });

    // 构造一条通用训练证据（model_training_runs）。overrides 用于制造“未完成验证/被篡改”的负例。
    const makeRun = (suffix, versionId, overrides = {}) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [{ sample_id: 1, field_code: 'yield', value_number: 97.2 }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('m1_pc','FEEDBACK',?,?,?,'consumed','M1 Admin')").run(`feedback:${suffix}`, snapshot, sha).lastInsertRowid);
      const runId = `training-run-${suffix}`;
      const paths = { snapshot_path: `/real/ml/version_snapshots/${versionId}.json`, artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: [`/real/ml/model-${versionId}.pkl`] } };
      const metrics = { status: { yield: { r2: 0.9, skill_score: 0.55, validation_available: true, validation_mode: 'group_batch' } }, version: { version_id: versionId, training_run_id: runId, sample_count: 1, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      const row = {
        candidate_id: candidateId, process_code: 'm1_pc', source_type: 'LOCAL_TRAINING', training_run_id: runId,
        training_config_json: JSON.stringify({ feature_field_codes: ['yield'], target_field_codes: ['yield'], model_type: 'xgboost' }),
        dataset_snapshot_json: snapshot, dataset_sha256: sha,
        training_metrics_json: JSON.stringify(metrics), validation_json: JSON.stringify(validation),
        artifact_paths_json: JSON.stringify(paths), status: 'validated', created_by_user_id: adminId, created_by_name: 'M1 Admin', ...overrides,
      };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (@candidate_id,@process_code,@source_type,@training_run_id,@training_config_json,@dataset_snapshot_json,@dataset_sha256,@training_metrics_json,@validation_json,@artifact_paths_json,@status,@created_by_user_id,@created_by_name)`).run(row).lastInsertRowid);
    };

    // M1-1：尚未进入 validated 终态（仍为 candidate）的训练证据，不能注册出模型版本。
    const notValidated = makeRun('not-validated', 201, { status: 'candidate' });
    assert.throws(() => registry.registerCandidate(notValidated, actor), /数据集验证.*训练证据|validated/, '未完成验证的训练证据不得铸造模型版本');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_model_registry").get().n, 0, '失败注册不得残留模型版本');

    // M1-2：validation 收据 passed=false（校验未通过），即使 status 被伪造为 validated 也必须 fail-closed。
    const failedValidation = makeRun('failed-validation', 202, { validation_json: JSON.stringify({ receipt_type: 'dataset_validation', passed: false }) });
    assert.throws(() => registry.registerCandidate(failedValidation, actor), /数据集验证收据|注册已阻断/, '未通过的数据集验证收据不得被注册为可用模型');

    // M1-3：数据集快照被篡改（sha 不再自洽），注册硬阻断。
    const tampered = makeRun('tampered', 203, { dataset_snapshot_json: 'tampered-bytes' });
    assert.throws(() => registry.registerCandidate(tampered, actor), /数据集哈希|不可验证/, '篡改快照必须阻断，而非被伪造为可用模型');

    // M1-4：合法完整证据才能注册；模型版本是证据哈希铸造，而非任何预置字符串或作业号。
    const good = makeRun('good', 204);
    const candidate = registry.registerCandidate(good, actor);
    assert.strictEqual(candidate.status, 'candidate', '注册后应为 candidate，验证/审批/激活须另行推进');
    assert.match(candidate.model_version, /^m3-m1_pc-[a-f0-9]{16}$/, '模型版本必须是不可变证据哈希，而非训练作业号');
    assert.strictEqual(candidate.training_run_evidence_id, good, '注册记录必须锚定训练证据 id');
    // 幂等：同一证据重复注册返回同一条，不产生第二个版本。
    assert.strictEqual(registry.registerCandidate(good, actor).id, candidate.id, '同一训练证据重复注册必须幂等');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_model_registry").get().n, 1, '有效证据仅铸造一个模型版本');

    console.log('V5.7 M1 training-evidence dataset-validation receipt regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
