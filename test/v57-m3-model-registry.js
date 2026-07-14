'use strict';

/* V5.7 M3：M2 真实收据 -> 候选/验证/审批/激活/回滚，禁止伪模型版本。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-m3-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'm3.db'));
    const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const capabilities = require(dist('main', 'ipc-capabilities'));
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_model_registry'").get(), 'v34 must create model registry');
    assert(capabilities.HIGH_RISK_OPS.has('model.registry.approve'));
    assert(capabilities.HIGH_RISK_OPS.has('model.registry.activate'));
    const adminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m3-admin', 'M3 Admin', 'x', 'admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'M3 Admin' };

    const addReceiptJob = (suffix, versionId) => {
      const expId = Number(db.prepare("INSERT INTO experiment_records (code,title,process_code,status,owner_user_id,owner_name) VALUES (?,?, 'm3_pc','completed',?,'M3 Admin')").run(`M3-EXP-${suffix}`, `M3 ${suffix}`, adminId).lastInsertRowid);
      const candidateId = Number(db.prepare("INSERT INTO experiment_feedback_candidates (experiment_id,candidate_type,status,reason,created_by_name,training_eligible) VALUES (?,'model_calibration_candidate','confirmed',?,'M3 Admin',1)").run(expId, suffix).lastInsertRowid);
      const snapshot = JSON.stringify({ schema_version: 1, experiment_id: expId, candidate_id: candidateId, measurements: [{ sample_id: 1, field_code: 'feed_density', value_number: 1.1 }, { sample_id: 1, field_code: 'quality', value_number: 98.1 }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const stagingId = Number(db.prepare("INSERT INTO training_staging_items (candidate_id,experiment_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (?,?,'m3_pc','consumed',?,?, 'M3 Admin')").run(candidateId, expId, snapshot, sha).lastInsertRowid);
      const runId = `experiment-training-${suffix}`;
      const paths = { snapshot_path: `/real/ml/version_snapshots/${versionId}.json`, artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: [`/real/ml/model-${versionId}.pkl`] } };
      const metrics = { status: { quality: { r2: 0.91 } }, version: { version_id: versionId, training_run_id: runId, sample_count: 1, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      return Number(db.prepare(`INSERT INTO experiment_training_jobs
        (staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,model_version,validation_json,created_by_name,training_config_json,training_run_id,execution_status,training_metrics_json,artifact_paths_json)
        VALUES (?,'m3_pc','validated',?,?,NULL,?,'M3 Admin',? ,?,'succeeded',?,?)`).run(
        stagingId, snapshot, sha, JSON.stringify(validation), JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }), runId, JSON.stringify(metrics), JSON.stringify(paths),
      ).lastInsertRowid);
    };

    const job1 = addReceiptJob('one', 101);
    const candidate1 = registry.registerCandidate(job1, actor);
    assert.strictEqual(candidate1.status, 'candidate');
    assert.match(candidate1.model_version, /^m3-m3_pc-[a-f0-9]{16}$/);
    assert(!candidate1.model_version.includes(`exp-job-${job1}`), 'must never fabricate job-string model version');
    assert.strictEqual(db.prepare('SELECT model_version FROM experiment_training_jobs WHERE id=?').get(job1).model_version, candidate1.model_version);
    const validated1 = registry.validate(candidate1.id, actor);
    const approved1 = registry.approve(validated1.id, '验证通过，允许上线', actor);
    const active1 = registry.activate(approved1.id, '首次发布', actor);
    assert.strictEqual(active1.status, 'active');

    const job2 = addReceiptJob('two', 102);
    const candidate2 = registry.registerCandidate(job2, actor);
    registry.validate(candidate2.id, actor);
    registry.approve(candidate2.id, '第二版审批', actor);
    const active2 = registry.activate(candidate2.id, '替换第一版', actor);
    assert.strictEqual(active2.status, 'active');
    assert.strictEqual(registry.list('m3_pc').filter(row => row.status === 'active').length, 1, 'each process must have exactly one active model');
    assert.strictEqual(registry.list('m3_pc').find(row => row.id === candidate1.id).status, 'retired');
    const rolledBack = registry.activate(candidate1.id, '第二版指标异常，回滚', actor, true);
    assert.strictEqual(rolledBack.status, 'active');
    assert.strictEqual(registry.list('m3_pc').find(row => row.id === candidate2.id).status, 'retired');
    assert(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code IN ('ML_MODEL_REGISTERED','ML_MODEL_VALIDATED','ML_MODEL_APPROVED','ML_MODEL_ACTIVATED','ML_MODEL_ROLLED_BACK')").get().n >= 7, 'all lifecycle transitions require audit evidence');

    const forgedJob = addReceiptJob('forged', 103);
    db.prepare("UPDATE experiment_training_jobs SET artifact_paths_json='{}' WHERE id=?").run(forgedJob);
    assert.throws(() => registry.registerCandidate(forgedJob, actor), /制品收据|不一致/, 'missing/tampered artifact receipt must fail closed');
    const cap = capabilities.capabilityManager.issue('model.registry.approve', adminId);
    capabilities.capabilityManager.consume(cap, 'model.registry.approve', adminId);
    assert.throws(() => capabilities.capabilityManager.consume(cap, 'model.registry.approve', adminId), /token|令牌|有效/, 'approval token must be one-time');
    console.log('V5.7 M3 model registry regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
