'use strict';

/* V6.0 K2 / TC-MODEL-006：工程完成与真实生产证据必须分账，禁止用测试夹具铸造 Qualified。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-k2-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'k2.db'));
    const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const qualification = require(dist('services', 'model-qualification-service')).modelQualificationService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const trainerId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('k2-trainer','K2 Trainer','x','admin')").run().lastInsertRowid);
    const validatorId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('k2-validator','K2 Validator','x','admin')").run().lastInsertRowid);
    const actor = { userId: trainerId, name: 'K2 Trainer', role: 'admin' };
    governance.grantAccess(actor, trainerId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'k2_pc' },
    });

    const snapshot = JSON.stringify({ schema_version: 1, measurements: [{ sample_id: 1, field_code: 'feed_density', value_number: 1.1 }, { sample_id: 1, field_code: 'quality', value_number: 98.1 }] });
    const hash = crypto.createHash('sha256').update(snapshot).digest('hex');
    const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('k2_pc','FEEDBACK','k2',?,?,'consumed','K2 Admin')").run(snapshot, hash).lastInsertRowid);
    const paths = { snapshot_path: '/real/k2/snapshot.json', artifact_paths: { model_meta: '/real/k2/meta.json', scaler: '/real/k2/scaler.pkl', models: ['/real/k2/model.pkl'] } };
    const runId = 'k2-run-1';
    const metrics = { status: { quality: { r2: 0.91, mae: 0.4, skill_score: 0.6, validation_available: true, validation_mode: 'random_kfold' } }, version: { version_id: 1, training_run_id: runId, sample_count: 30, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
    const evidenceId = Number(db.prepare(`INSERT INTO model_training_runs
      (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
      VALUES (?,'k2_pc','LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'K2 Trainer')`).run(candidateId, runId, JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'] }), snapshot, hash, JSON.stringify(metrics), JSON.stringify({ passed: true, dataset_sha256: hash }), JSON.stringify(paths), trainerId).lastInsertRowid);
    const model = registry.registerCandidate(evidenceId, actor);
    governance.grantAccess(actor, validatorId, 'MODEL_VALIDATOR', {
      action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(model.id), scope: {},
    });

    const gate = (reference) => ({ passed: true, evidence_reference: reference, metrics: { mae: 0.4 } });
    const criteria = () => ({ min_independent_batches: 30, min_time_span_days: 180, min_raw_material_domains: 2, min_operating_domains: 2, min_verified_labels_per_target: 1, engineering_tolerance_by_target: { quality: 1 }, max_ood_rate: 0.1 });
    const evidence = () => ({ real_independent_production_data: true, independent_batch_count: 30, time_span_days: 180, raw_material_domain_count: 2, operating_domain_count: 2, verified_labels_by_target: { quality: 1 }, observed_ood_rate: 0.05 });
    const assess = (readinessCriteria, readinessEvidence) => qualification.assess(model.id, {
      actor_name: 'K2 Validator', actor_user_id: validatorId, actor_role: 'admin', data_gate: gate(hash), time_holdout: gate('snapshot:time'), batch_holdout: gate('snapshot:batch'),
      ood: gate('snapshot:ood'), engineering_tolerance: gate('snapshot:engineering'), shadow: gate('snapshot:shadow'),
      readiness_criteria: readinessCriteria, readiness_evidence: readinessEvidence,
    });

    // 场景一：renderer 自报六门全绿，但服务端没有验证事实，必须停在 DEVELOPMENT。
    const noHistory = evidence(); noHistory.real_independent_production_data = false; noHistory.independent_batch_count = 0;
    const r1 = assess(criteria(), noHistory);
    assert.strictEqual(r1.engineering_complete, false);
    assert.strictEqual(r1.evidence_complete, false);
    assert.strictEqual(r1.qualification_status, 'DEVELOPMENT');
    assert.strictEqual(r1.gate_results.TIME_HOLDOUT, false, 'renderer passed=true 不得替代服务端验证事实');

    // 五类验证必须来自独立 validator 的已授权 DB 事实。
    const validationFacts = [
      ['TIME_HOLDOUT', 'snapshot:time', {}], ['BATCH_HOLDOUT', 'snapshot:batch', {}],
      ['OOD', 'snapshot:ood', { observed_ood_rate: 0.05 }],
      ['ENGINEERING_TOLERANCE', 'snapshot:engineering', {}], ['SHADOW', 'snapshot:shadow', {}],
    ];
    validationFacts.forEach(([type, reference, factMetrics], index) => db.prepare(`INSERT INTO model_validation_runs
      (id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by,executed_by_user_id)
      VALUES (?,?,?,?,?,1,?,'K2 Validator',?)`).run(
      `k2-validation-${index}`, model.id, type, reference, JSON.stringify(factMetrics), `2026-07-26T00:00:0${index}.000Z`, validatorId,
    ));

    // 场景二：即使 renderer 自报证据不足，工程状态只由上述服务端事实决定；资格仍因缺冻结阈值 fail-closed。
    const thin = evidence(); thin.time_span_days = 60; thin.raw_material_domain_count = 1; thin.operating_domain_count = 1; thin.verified_labels_by_target.quality = 0;
    const r2 = assess(criteria(), thin);
    assert.strictEqual(r2.qualification_status, 'VALIDATED');
    assert.strictEqual(r2.engineering_complete, true);
    assert.strictEqual(r2.evidence_complete, false);
    assert(r2.missing_evidence.length > 0, '缺服务端冻结 ML readiness 配置必须留下缺证原因');

    // 场景三：renderer 临时删除阈值同样不能改写服务端裁定。
    const noThreshold = criteria(); noThreshold.engineering_tolerance_by_target = {};
    const r3 = assess(noThreshold, evidence());
    assert.strictEqual(r3.qualification_status, 'VALIDATED');
    assert.strictEqual(r3.evidence_complete, false);

    // renderer 所有输入全绿也不能铸造 Qualified；交付冻结阈值表前最多 VALIDATED。
    const r4 = assess(criteria(), evidence());
    assert.strictEqual(r4.qualification_status, 'VALIDATED');
    assert.strictEqual(r4.engineering_complete, true);
    assert.strictEqual(r4.evidence_complete, false);
    assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(model.id).status, 'candidate', 'K2 不得擅自晋级注册表生命周期');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM model_validation_runs WHERE model_registry_id=?').get(model.id).n, 5, '资格评估只读取五类可复核验证事实，不伪造新运行');
    assert.strictEqual(qualification.latest(model.id).qualification_status, 'VALIDATED');
    console.log('V6.0 K2 model qualification regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
