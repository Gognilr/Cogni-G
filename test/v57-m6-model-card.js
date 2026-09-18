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
    const governance = require(dist('services', 'governance-service')).governanceService;
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_model_cards'").get(), 'v35 must create model-card table');
    const adminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m6-admin', 'M6 Admin', 'x', 'admin')").run().lastInsertRowid);
    const validatorId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m6-validator', 'M6 Validator', 'x', 'admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'M6 Admin', role: 'admin' };
    const validatorActor = { userId: validatorId, name: 'M6 Validator', role: 'admin' };
    governance.grantAccess(actor, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'm6_pc' },
    });
    // V6.0 Q1：模型卡锚定通用训练证据（model_training_runs），注册以证据 id 为入参。
    const snapshot = JSON.stringify({ schema_version: 1, measurements: [
      { sample_id: 1, field_code: 'feed_density', value_number: 0.81 }, { sample_id: 2, field_code: 'feed_density', value_number: 0.94 },
      { sample_id: 1, field_code: 'quality', value_number: 97.2 }, { sample_id: 2, field_code: 'quality', value_number: 98.8 },
    ] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('m6_pc','FEEDBACK','feedback:m6',?,?,'consumed','M6 Admin')").run(snapshot, sha).lastInsertRowid);
    const runId = 'experiment-training-m6';
    const paths = { snapshot_path: '/real/ml/version_snapshots/m6.json', artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/m6.pkl'] } };
    const metrics = { status: { quality: { r2: 0.91, mae: 0.2, rmse: 0.3, skill_score: 0.58, validation_available: true, validation_mode: 'group_batch' } }, version: { version_id: 301, training_run_id: runId, sample_count: 2, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
    const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
    const jobId = Number(db.prepare(`INSERT INTO model_training_runs
      (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
      VALUES (?,'m6_pc','LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'M6 Admin')`).run(
      candidateId, runId, JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }), snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), adminId,
    ).lastInsertRowid);
    const model = registry.registerCandidate(jobId, actor);
    governance.grantAccess(actor, validatorId, 'MODEL_VALIDATOR', {
      action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(model.id), scope: {},
    });
    governance.grantAccess(actor, validatorId, 'MODEL_VALIDATOR', {
      action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: String(model.id), scope: {},
    });
    registry.validate(model.id, validatorActor);
    registry.approve(model.id, 'M6 审批', validatorActor);

    const card = cards.generate(model.id, validatorActor);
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
    assert.strictEqual(recordedPayload.production_readiness.allowed, false, 'recorded local index still cannot bypass the human release decision');
    assert(recordedPayload.production_readiness.blockers.some(item => String(item).includes('现场确认')));
    assert.throws(() => cards.recordIndustrialValidation(model.id, { validation_type: 'site', evidence_reference: 'X', sample_count: Infinity, result: {}, ood_coverage: {} }, actor), /有限数值/, 'NaN/Infinity evidence must be rejected');

    db.prepare("UPDATE model_training_runs SET artifact_paths_json='{}' WHERE id=?").run(jobId);
    assert.throws(() => cards.generate(model.id, actor), /制品收据|漂移/, 'tampered M3 artifact receipt must fail closed');
    console.log('V5.7 M6 model-card and industrial validation gate regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
