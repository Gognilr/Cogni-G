'use strict';

/* V5.7 M6：模型卡必须锚定 M3 真实训练证据；功能测试不等价于独立/现场验证。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-m6-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'm6.db'));
    const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const cards = require(dist('services', 'model-card-service')).modelCardService;
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_model_cards'").get(), 'v35 must create model-card table');
    const adminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m6-admin', 'M6 Admin', 'x', 'admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'M6 Admin' };
    const expId = Number(db.prepare("INSERT INTO experiment_records (code,title,process_code,status,owner_user_id,owner_name) VALUES ('M6-EXP','M6','m6_pc','completed',?,'M6 Admin')").run(adminId).lastInsertRowid);
    const candidateId = Number(db.prepare("INSERT INTO experiment_feedback_candidates (experiment_id,candidate_type,status,reason,created_by_name,training_eligible) VALUES (?,'model_calibration_candidate','confirmed','M6','M6 Admin',1)").run(expId).lastInsertRowid);
    const snapshot = JSON.stringify({ schema_version: 1, experiment_id: expId, candidate_id: candidateId, measurements: [
      { sample_id: 1, field_code: 'feed_density', value_number: 0.81 }, { sample_id: 2, field_code: 'feed_density', value_number: 0.94 },
      { sample_id: 1, field_code: 'quality', value_number: 97.2 }, { sample_id: 2, field_code: 'quality', value_number: 98.8 },
    ] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const stagingId = Number(db.prepare("INSERT INTO training_staging_items (candidate_id,experiment_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (?,?,'m6_pc','consumed',?,?, 'M6 Admin')").run(candidateId, expId, snapshot, sha).lastInsertRowid);
    const runId = 'experiment-training-m6';
    const paths = { snapshot_path: '/real/ml/version_snapshots/m6.json', artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/m6.pkl'] } };
    const metrics = { status: { quality: { r2: 0.91, mae: 0.2, rmse: 0.3 } }, version: { version_id: 301, training_run_id: runId, sample_count: 2, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
    const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
    const jobId = Number(db.prepare(`INSERT INTO experiment_training_jobs
      (staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,validation_json,created_by_name,training_config_json,training_run_id,execution_status,training_metrics_json,artifact_paths_json)
      VALUES (?,'m6_pc','validated',?,?,?,'M6 Admin',? ,?,'succeeded',?,?)`).run(
      stagingId, snapshot, sha, JSON.stringify(validation), JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }), runId, JSON.stringify(metrics), JSON.stringify(paths),
    ).lastInsertRowid);
    const model = registry.registerCandidate(jobId, actor);
    registry.validate(model.id, actor);
    registry.approve(model.id, 'M6 审批', actor);

    const card = cards.generate(model.id, actor);
    assert.strictEqual(card.model_registry_id, model.id, 'model card must be linked to registry ID, not free-form version text');
    assert.strictEqual(card.card_sha256, crypto.createHash('sha256').update(card.card_json).digest('hex'));
    const payload = JSON.parse(card.card_json);
    assert.strictEqual(payload.applicable_process.process_code, 'm6_pc');
    assert.deepStrictEqual(payload.training.feature_ranges.feed_density, { min: 0.81, max: 0.94, count: 2 });
    assert.strictEqual(payload.validation.training_metric_error.quality.mae, 0.2);
    assert.strictEqual(payload.validation.independent_validation.status, '源码中未发现明确证据');
    assert.strictEqual(payload.production_readiness.allowed, false, 'no onsite evidence must block production readiness');
    assert(payload.production_readiness.blockers.some(item => String(item).includes('源码中未发现明确证据')));
    assert.strictEqual(cards.releaseGate(model.id).conclusion, 'blocked');
    assert.throws(() => cards.generate(999999, actor), /模型注册记录不存在/, 'free-form/non-registry model must not get a card');

    const recorded = cards.recordIndustrialValidation(model.id, {
      validation_type: 'independent_dataset_and_onsite_replay', evidence_reference: 'SITE-VALID-2026-001', sample_count: 24,
      result: { mae: 0.18, false_positive_rate: 0.03 }, ood_coverage: { in_distribution: 18, near_boundary: 4, out_of_distribution: 2 },
    }, actor);
    const recordedPayload = JSON.parse(recorded.card_json);
    assert.strictEqual(recordedPayload.validation.independent_validation.evidence_reference, 'SITE-VALID-2026-001');
    assert.strictEqual(recordedPayload.production_readiness.allowed, false, 'recorded local index still cannot bypass Q2 human release decision');
    assert(recordedPayload.production_readiness.blockers.some(item => String(item).includes('Q2')));
    assert.throws(() => cards.recordIndustrialValidation(model.id, { validation_type: 'site', evidence_reference: 'X', sample_count: Infinity, result: {}, ood_coverage: {} }, actor), /有限数值/, 'NaN/Infinity evidence must be rejected');

    db.prepare("UPDATE experiment_training_jobs SET artifact_paths_json='{}' WHERE id=?").run(jobId);
    assert.throws(() => cards.generate(model.id, actor), /制品收据|漂移/, 'tampered M3 artifact receipt must fail closed');
    console.log('V5.7 M6 model-card and industrial validation gate regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
