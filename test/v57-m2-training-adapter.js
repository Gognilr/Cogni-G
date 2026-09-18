'use strict';

/*
 * V5.7 M2（V6.0 Q5 改写）：模型注册必须以真实训练收据闭合，缺收据一律 fail-closed。
 *
 * 原用例走 experiment-service.startTrainingJob/syncTrainingJob，把已复核实验样品转成真 ML 训练收据。
 * 实验设计中心 Q3 退役、experiment_training_jobs 表 Q4 删除后，训练收据统一落 model_training_runs，
 * 由 model-registry-service.verifyRun（经 registerCandidate 入口）在注册时重核。本用例改在通用训练
 * 证据上复核同一不变量：缺少 training_run_id/训练配置、缺少或不匹配的 M2 版本收据、样本量/目标数
 * 不可验证时，注册必须硬阻断且不伪造 model_version；唯有收据齐备自洽才可铸造版本。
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-m2-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'm2.db'));
    const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const adminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m2-admin', 'M2 Admin', 'x', 'admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'M2 Admin', role: 'admin' };
    governance.grantAccess(actor, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'm2_pc' },
    });

    // 两个特征字段 + 一个目标，两条样品 —— 与旧用例同构，但收据落在通用训练证据表上。
    const makeRun = (suffix, versionId, overrides = {}) => {
      const measurements = [
        { id: 1, sample_id: 101, field_code: 'feed_density', value_number: 1.01 }, { id: 2, sample_id: 101, field_code: 'product_quality', value_number: 96.1 },
        { id: 3, sample_id: 102, field_code: 'feed_density', value_number: 1.04 }, { id: 4, sample_id: 102, field_code: 'product_quality', value_number: 97.0 },
      ];
      const snapshot = JSON.stringify({ schema_version: 1, suffix, process_code: 'm2_pc', measurements });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('m2_pc','FEEDBACK',?,?,?,'consumed','M2 Admin')").run(`feedback:${suffix}`, snapshot, sha).lastInsertRowid);
      const runId = `training-run-${suffix}`;
      const paths = { snapshot_path: `/real/ml/version_snapshots/${versionId}.json`, artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: [`/real/ml/xgb_model_product_quality-${versionId}.pkl`] } };
      const metrics = { status: { product_quality: { r2: 0.8, skill_score: 0.41, validation_available: true, validation_mode: 'group_batch' } }, version: { version_id: versionId, training_run_id: runId, sample_count: 2, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      const row = {
        candidate_id: candidateId, process_code: 'm2_pc', source_type: 'LOCAL_TRAINING', training_run_id: runId,
        training_config_json: JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['product_quality'], model_type: 'xgboost' }),
        dataset_snapshot_json: snapshot, dataset_sha256: sha,
        training_metrics_json: JSON.stringify(metrics), validation_json: JSON.stringify(validation),
        artifact_paths_json: JSON.stringify(paths), status: 'validated', created_by_user_id: adminId, created_by_name: 'M2 Admin', ...overrides,
      };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (@candidate_id,@process_code,@source_type,@training_run_id,@training_config_json,@dataset_snapshot_json,@dataset_sha256,@training_metrics_json,@validation_json,@artifact_paths_json,@status,@created_by_user_id,@created_by_name)`).run(row).lastInsertRowid);
    };

    // M2-1：缺少 training_run_id（训练从未真正启动）→ fail-closed，不铸造版本。
    const missingRunId = makeRun('missing-runid', 301, { training_run_id: '' });
    assert.throws(() => registry.registerCandidate(missingRunId, actor), /training_run_id|训练配置/, '缺 training_run_id 必须阻断');

    // M2-2：训练指标缺少 M2 版本收据（只有 status 指标）→ fail-closed。
    const noVersionReceipt = makeRun('no-version', 302, { training_metrics_json: JSON.stringify({ status: { product_quality: { r2: 0.8, skill_score: 0.41, validation_available: true, validation_mode: 'group_batch' } } }) });
    assert.throws(() => registry.registerCandidate(noVersionReceipt, actor), /版本收据/, '缺 M2 版本收据必须阻断');

    // M2-3：版本收据 training_run_id 与作业不一致（收据被张冠李戴）→ fail-closed。
    const mismatchRun = (() => {
      const id = makeRun('mismatch', 303);
      const cur = db.prepare('SELECT training_run_id, training_metrics_json FROM model_training_runs WHERE id=?').get(id);
      const m = JSON.parse(cur.training_metrics_json); m.version.training_run_id = 'someone-elses-run';
      db.prepare('UPDATE model_training_runs SET training_metrics_json=? WHERE id=?').run(JSON.stringify(m), id);
      return id;
    })();
    assert.throws(() => registry.registerCandidate(mismatchRun, actor), /版本收据与 training_run_id 不匹配|注册已阻断/, '版本收据错配必须阻断');

    // M2-4：版本收据 target_count 与训练配置目标数不符（样本量/目标数不可验证）→ fail-closed。
    const badCounts = (() => {
      const id = makeRun('bad-counts', 304);
      const cur = db.prepare('SELECT training_metrics_json FROM model_training_runs WHERE id=?').get(id);
      const m = JSON.parse(cur.training_metrics_json); m.version.target_count = 5;
      db.prepare('UPDATE model_training_runs SET training_metrics_json=? WHERE id=?').run(JSON.stringify(m), id);
      return id;
    })();
    assert.throws(() => registry.registerCandidate(badCounts, actor), /样本量或目标数/, '样本量/目标数不可验证必须阻断');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_model_registry").get().n, 0, '所有 fail-closed 场景都不得残留模型版本');

    // M2-5：收据齐备自洽 → 注册成功，版本由证据哈希铸造。
    const good = makeRun('good', 305);
    const candidate = registry.registerCandidate(good, actor);
    assert.match(candidate.model_version, /^m3-m2_pc-[a-f0-9]{16}$/, '完整训练收据才可铸造证据哈希版本');
    assert.strictEqual(candidate.training_run_id, `training-run-good`, '注册必须以同一 training_run_id 收据闭合');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_model_registry").get().n, 1);

    console.log('V5.7 M2 training-evidence receipt-required regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
