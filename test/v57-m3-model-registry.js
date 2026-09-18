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
    const ipcContext = require(dist('main', 'ipc-context'));
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_model_registry'").get(), 'v34 must create model registry');
    // V6.0 Q1：注册证据来源已从 experiment_training_jobs 解耦到通用 model_training_runs。
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_training_runs'").get(), 'v42 must create training-run evidence table');
    assert(db.prepare("SELECT 1 FROM pragma_table_info('ml_model_registry') WHERE name='training_run_evidence_id'").get(), 'v42 registry must reference training_run_evidence_id');
    assert(capabilities.HIGH_RISK_OPS.has('model.registry.approve'));
    assert(capabilities.HIGH_RISK_OPS.has('model.registry.activate'));
    const adminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m3-admin', 'M3 Admin', 'x', 'admin')").run().lastInsertRowid);
    const validatorId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m3-validator', 'M3 Validator', 'x', 'admin')").run().lastInsertRowid);
    const activatorId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m3-activator', 'M3 Activator', 'x', 'admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'M3 Admin', role: 'admin' };
    const validator = { userId: validatorId, name: 'M3 Validator', role: 'admin' };
    const activator = { userId: activatorId, name: 'M3 Activator', role: 'admin' };
    const governance = require(dist('services', 'governance-service')).governanceService;
    governance.grantAccess(actor, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'm3_pc' },
    });
    ipcContext.setCurrentUser({ id: adminId, username: 'm3-admin', display_name: 'M3 Admin', role: 'admin' });

    // V6.0 Q1：直接构造通用训练证据（model_training_runs）+ 训练候选，注册以证据 id 为入参。
    const addReceiptRun = (suffix, versionId) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [{ sample_id: 1, field_code: 'feed_density', value_number: 1.1 }, { sample_id: 1, field_code: 'quality', value_number: 98.1 }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('m3_pc','FEEDBACK',?,?,?,'consumed','M3 Admin')").run(`feedback:${suffix}`, snapshot, sha).lastInsertRowid);
      const runId = `experiment-training-${suffix}`;
      const paths = { snapshot_path: `/real/ml/version_snapshots/${versionId}.json`, artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: [`/real/ml/model-${versionId}.pkl`] } };
      const metrics = { status: { quality: { r2: 0.91, skill_score: 0.62, validation_available: true, validation_mode: 'random_kfold' } }, version: { version_id: versionId, training_run_id: runId, sample_count: 1, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (?,'m3_pc','LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'M3 Admin')`).run(
        candidateId, runId, JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }), snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), adminId,
      ).lastInsertRowid);
    };

    const job1 = addReceiptRun('one', 101);
    const candidate1 = registry.registerCandidate(job1, actor);
    assert.strictEqual(candidate1.status, 'candidate');
    assert.match(candidate1.model_version, /^m3-m3_pc-[a-f0-9]{16}$/);
    assert.strictEqual(candidate1.training_run_evidence_id, job1, 'registry must anchor training_run_evidence_id');
    const grantModelDuties = (modelId) => {
      governance.grantAccess(actor, validatorId, 'MODEL_VALIDATOR', {
        action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {},
      });
      governance.grantAccess(actor, validatorId, 'MODEL_VALIDATOR', {
        action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {},
      });
      governance.grantAccess(actor, activatorId, 'MODEL_ACTIVATOR', {
        action: 'ACTIVATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {},
      });
    };
    grantModelDuties(candidate1.id);
    const validated1 = registry.validate(candidate1.id, validator);
    const approved1 = registry.approve(validated1.id, '验证通过，允许上线', validator);
    const active1 = registry.activate(approved1.id, '首次发布', activator);
    assert.strictEqual(active1.status, 'active');

    const job2 = addReceiptRun('two', 102);
    const candidate2 = registry.registerCandidate(job2, actor);
    grantModelDuties(candidate2.id);
    registry.validate(candidate2.id, validator);
    registry.approve(candidate2.id, '第二版审批', validator);
    const active2 = registry.activate(candidate2.id, '替换第一版', activator);
    assert.strictEqual(active2.status, 'active');
    assert.strictEqual(registry.list('m3_pc').filter(row => row.status === 'active').length, 1, 'each process must have exactly one active model');
    assert.strictEqual(registry.list('m3_pc').find(row => row.id === candidate1.id).status, 'retired');
    const rolledBack = registry.activate(candidate1.id, '第二版指标异常，回滚', activator, true);
    assert.strictEqual(rolledBack.status, 'active');
    assert.strictEqual(registry.list('m3_pc').find(row => row.id === candidate2.id).status, 'retired');
    assert(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code IN ('ML_MODEL_REGISTERED','ML_MODEL_VALIDATED','ML_MODEL_APPROVED','ML_MODEL_ACTIVATED','ML_MODEL_ROLLED_BACK')").get().n >= 7, 'all lifecycle transitions require audit evidence');

    const forgedJob = addReceiptRun('forged', 103);
    db.prepare("UPDATE model_training_runs SET artifact_paths_json='{}' WHERE id=?").run(forgedJob);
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
