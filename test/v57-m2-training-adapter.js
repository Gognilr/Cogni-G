'use strict';

/* V5.7 M2：已复核实验样品 -> 显式 schema -> 真 ML 训练收据；不伪造 model_version。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-m2-'));
  let database;
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'm2.db'));
    const db = database.getDatabase();
    const columns = db.prepare("SELECT name FROM pragma_table_info('experiment_training_jobs')").all().map(row => row.name);
    ['training_config_json', 'training_run_id', 'execution_status', 'training_log_json', 'training_metrics_json', 'artifact_paths_json', 'failure_reason'].forEach(name => assert(columns.includes(name), `v33 must add ${name}`));
    const service = require(dist('services', 'experiment-service')).experimentService;
    const bridge = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const actor = { userId: 1, name: 'M2 Admin', role: 'admin' };
    const userId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m2-admin', 'M2 Admin', 'x', 'admin')").run().lastInsertRowid);
    assert.strictEqual(userId, 1);
    const experimentId = Number(db.prepare("INSERT INTO experiment_records (code, title, process_code, status, owner_user_id, owner_name) VALUES ('M2-EXP', 'M2', 'm2_pc', 'completed', 1, 'M2 Admin')").run().lastInsertRowid);
    const candidateId = Number(db.prepare("INSERT INTO experiment_feedback_candidates (experiment_id, candidate_type, status, reason, created_by_name, training_eligible) VALUES (?, 'model_calibration_candidate', 'confirmed', 'M2', 'M2 Admin', 1)").run(experimentId).lastInsertRowid);
    const measurements = [
      { id: 1, sample_id: 101, field_code: 'feed_density', value_number: 1.01 }, { id: 2, sample_id: 101, field_code: 'product_quality', value_number: 96.1 },
      { id: 3, sample_id: 102, field_code: 'feed_density', value_number: 1.04 }, { id: 4, sample_id: 102, field_code: 'product_quality', value_number: 97.0 },
    ];
    const snapshot = JSON.stringify({ schema_version: 1, experiment_id: experimentId, candidate_id: candidateId, process_code: 'm2_pc', measurements });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const stagingId = Number(db.prepare("INSERT INTO training_staging_items (candidate_id, experiment_id, process_code, dataset_snapshot_json, dataset_sha256, created_by_name) VALUES (?, ?, 'm2_pc', ?, ?, 'M2 Admin')").run(candidateId, experimentId, snapshot, sha).lastInsertRowid);
    const jobId = Number(db.prepare("INSERT INTO experiment_training_jobs (staging_item_id, process_code, status, dataset_snapshot_json, dataset_sha256, created_by_name, validation_json) VALUES (?, 'm2_pc', 'validated', ?, ?, 'M2 Admin', '{\"passed\":true}')").run(stagingId, snapshot, sha).lastInsertRowid);
    let runId = '';
    replace(bridge, 'setSchema', async (features, targets, _monotonic, modelType, _baselines, _chained, processCode) => {
      assert.deepStrictEqual(features, ['feed_density']); assert.deepStrictEqual(targets, ['product_quality']);
      assert.strictEqual(modelType, 'xgboost'); assert.strictEqual(processCode, 'm2_pc'); return { ok: true };
    });
    replace(bridge, 'trainFromSamples', async (samples, processCode, trainingRunId) => {
      assert.strictEqual(processCode, 'm2_pc'); assert.strictEqual(samples.length, 2, 'must group measurements by sample_id');
      assert.strictEqual(samples[0].feed_density, 1.01); assert.strictEqual(samples[1].product_quality, 97.0);
      runId = trainingRunId; return { ok: true, added: 2, total: 2 };
    });
    replace(bridge, 'getTrainStatus', async () => ({ status: 'done', progress: 100, message: 'completed', sample_count: 2, model_loaded: true, targets: ['product_quality'], feature_count: 1, metrics: { product_quality: { r2: 0.8 } }, ml_available: true }));
    replace(bridge, 'trainingVersions', async () => ({ ok: true, versions: [{ version_id: 9, trained_at: new Date().toISOString(), source: 'json_samples', sample_count: 2, target_count: 1, avg_r2: 0.8, training_run_id: runId, snapshot_path: '/real/ml/version_snapshots/9.json', artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/xgb_model_product_quality.pkl'] } }] }));
    const started = await service.startTrainingJob(jobId, { feature_field_codes: ['feed_density'], target_field_codes: ['product_quality'] }, actor);
    assert.strictEqual(started.status, 'running'); assert(started.training_run_id, 'must persist correlation key');
    const finished = await service.syncTrainingJob(jobId, actor);
    assert.strictEqual(finished.status, 'validated', 'only real version receipt may close M2 job');
    assert.strictEqual(finished.execution_status, 'succeeded', 'dataset validation and real training execution must have distinct semantics');
    assert.strictEqual(finished.model_version, null, 'M2 must not forge model_version before M3 registration');
    assert.strictEqual(JSON.parse(finished.artifact_paths_json).snapshot_path, '/real/ml/version_snapshots/9.json');
    assert.strictEqual(db.prepare('SELECT status FROM training_staging_items WHERE id=?').get(stagingId).status, 'consumed');

    const missingReceiptId = Number(db.prepare("INSERT INTO experiment_training_jobs (staging_item_id, process_code, status, dataset_snapshot_json, dataset_sha256, created_by_name, validation_json) VALUES (?, 'm2_pc', 'validated', ?, ?, 'M2 Admin', '{\"passed\":true}')").run(stagingId, snapshot, sha).lastInsertRowid);
    await service.startTrainingJob(missingReceiptId, { feature_field_codes: ['feed_density'], target_field_codes: ['product_quality'] }, actor);
    replace(bridge, 'trainingVersions', async () => ({ ok: true, versions: [] }));
    const failed = await service.syncTrainingJob(missingReceiptId, actor);
    assert.strictEqual(failed.status, 'failed'); assert.strictEqual(failed.execution_status, 'failed'); assert.match(failed.failure_reason, /training_run_id/);
    assert.strictEqual(failed.model_version, null, 'receipt missing must fail closed without model version');
    console.log('V5.7 M2 experiment-to-training adapter regression passed');
  } finally {
    while (originals.length) { const [object, key, value] = originals.pop(); object[key] = value; }
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
