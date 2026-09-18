'use strict';

/* V6.2 H6 TC62-CHAMP：同快照影子对照、服务端资格门、晋级与熔断回退。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const preloadSource = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
  for (const channel of ['modelChampion:evaluate', 'modelChampion:promote', 'modelChampion:rollback', 'modelChampion:autoRollback']) {
    assert(!preloadSource.includes(channel), `R2 backend-only H6 bridge must stay out of preload: ${channel}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v62-h6-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'h6.db'));
    const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const champ = require(dist('services', 'champion-challenger-service')).championChallengerService;
    const contracts = require(dist('shared/contracts/champion-challenger'));
    const governance = require(dist('services', 'governance-service')).governanceService;
    const currentHead = db.pragma('user_version', { simple: true });
    assert(currentHead >= 81, `H6 migration must be present at v81 or a later head (actual v${currentHead})`);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_champion_decisions'").get(), 'H6 decision ledger missing');
    assert.strictEqual(contracts.CHAMPION_CHALLENGER_CONTRACT, 'champion_challenger.v1');

    const trainerId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('h6-trainer','H6 Trainer','x','admin')").run().lastInsertRowid);
    const validatorId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('h6-validator','H6 Validator','x','admin')").run().lastInsertRowid);
    const activatorId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('h6-activator','H6 Activator','x','admin')").run().lastInsertRowid);
    const trainer = { userId: trainerId, name: 'H6 Trainer', role: 'admin' };
    const validator = { userId: validatorId, name: 'H6 Validator', role: 'admin' };
    const activator = { userId: activatorId, name: 'H6 Activator', role: 'admin' };
    governance.grantAccess(trainer, trainerId, 'MODEL_TRAINER', { action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'h6_pc' } });

    const addReceiptRun = (suffix, versionId) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [{ sample_id: 1, field_code: 'feed_density', value_number: 1.1 }, { sample_id: 1, field_code: 'quality', value_number: 98.1 }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('h6_pc','FEEDBACK',?,?,?,'consumed','H6 Trainer')").run(`feedback:${suffix}`, snapshot, sha).lastInsertRowid);
      const runId = `h6-run-${suffix}`;
      const paths = { snapshot_path: `/real/h6/${versionId}.json`, artifact_paths: { model_meta: '/real/h6/meta.json', scaler: '/real/h6/scaler.pkl', models: [`/real/h6/model-${versionId}.pkl`] } };
      const metrics = { status: { quality: { r2: 0.94, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.9 } }, version: { version_id: versionId, training_run_id: runId, sample_count: 100, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { passed: true, dataset_sha256: sha };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (?,'h6_pc','LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'H6 Trainer')`).run(
        candidateId, runId, JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }), snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), trainerId,
      ).lastInsertRowid);
    };
    const grantDuties = modelId => {
      governance.grantAccess(trainer, validatorId, 'MODEL_VALIDATOR', { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {} });
      governance.grantAccess(trainer, validatorId, 'MODEL_VALIDATOR', { action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {} });
      governance.grantAccess(trainer, activatorId, 'MODEL_ACTIVATOR', { action: 'ACTIVATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {} });
    };
    const qualify = modelId => db.prepare(`INSERT INTO model_qualifications
      (id,model_registry_id,qualification_status,engineering_complete,evidence_complete,qualified_by,qualified_at,created_at,updated_at,assessed_by_user_id)
      VALUES (?,?, 'QUALIFIED',1,1,'H6 Validator',datetime('now'),datetime('now'),datetime('now'),?)`).run(`h6-qualification-${modelId}`, modelId, validatorId);
    const validation = (modelId, type, reference, metrics, index) => db.prepare(`INSERT INTO model_validation_runs
      (id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by,executed_by_user_id)
      VALUES (?,?,?,?,?,1,?,'H6 Validator',?)`).run(`h6-${modelId}-${type}-${index}`, modelId, type, reference, JSON.stringify(metrics), `2026-08-01T00:00:${String(index).padStart(2, '0')}.000Z`, validatorId);

    const firstRun = addReceiptRun('champion', 201);
    const firstCandidate = registry.registerCandidate(firstRun, trainer); grantDuties(firstCandidate.id);
    registry.validate(firstCandidate.id, validator); registry.approve(firstCandidate.id, 'H6 初始验证', validator); registry.activate(firstCandidate.id, 'H6 初始 Champion', activator);
    qualify(firstCandidate.id);
    validation(firstCandidate.id, 'BATCH_HOLDOUT', 'h6-snapshot-1', { mae_by_target: { quality: 1.00 }, rmse_by_target: { quality: 1.2 } }, 1);

    const secondRun = addReceiptRun('challenger', 202);
    const secondCandidate = registry.registerCandidate(secondRun, trainer); grantDuties(secondCandidate.id);
    registry.validate(secondCandidate.id, validator); registry.approve(secondCandidate.id, 'H6 Challenger 审批', validator); qualify(secondCandidate.id);
    validation(secondCandidate.id, 'BATCH_HOLDOUT', 'h6-snapshot-1', { mae_by_target: { quality: 0.95 }, rmse_by_target: { quality: 1.1 } }, 2);
    validation(secondCandidate.id, 'TIME_HOLDOUT', 'h6-time-1', { mae_by_target: { quality: 0.96 } }, 3);
    validation(secondCandidate.id, 'OOD', 'h6-ood-1', { observed_ood_rate: 0.02 }, 4);
    validation(secondCandidate.id, 'ENGINEERING_TOLERANCE', 'h6-eng-1', { max_abs_error_by_target: { quality: 0.5 } }, 5);
    validation(secondCandidate.id, 'SHADOW', 'h6-snapshot-1', { sample_count: 100, failure_rate: 0, same_snapshot: true, recommendations_written: 0, constraint_violation_rate: 0 }, 6);

    const assessment = champ.evaluate(secondCandidate.id, { actor: validator });
    assert.strictEqual(assessment.decision, 'PROMOTE_ELIGIBLE', JSON.stringify(assessment));
    assert(Object.values(assessment.gate_results).every(gate => gate.passed), 'all H6 gates must pass before promotion');
    assert.strictEqual(assessment.criteria.criteria_id, 'tc62-champ-default.v1');
    console.log('  PASS TC62-CHAMP-001 same snapshot + holdout/OOD/engineering/shadow/constraint gates');

    const promoted = champ.promote(secondCandidate.id, 'H6 预注册门通过，晋级 Challenger', activator);
    assert.strictEqual(promoted.action, 'CHALLENGER_PROMOTE');
    assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(secondCandidate.id).status, 'active');
    assert.strictEqual(db.prepare("SELECT action FROM model_deployment_history WHERE id=?").get(promoted.deployment_history_id).action, 'CHALLENGER_PROMOTE');
    console.log('  PASS TC62-CHAMP-002 promotion writes deployment history and keeps one active model');

    validation(secondCandidate.id, 'SHADOW', 'h6-snapshot-2', { sample_count: 100, failure_rate: 0.5, same_snapshot: true, recommendations_written: 0, constraint_violation_rate: 0.1 }, 7);
    const blocked = champ.evaluate(secondCandidate.id, { actor: validator });
    assert.notStrictEqual(blocked.decision, 'PROMOTE_ELIGIBLE');
    assert(blocked.reason_codes.includes('CONSTRAINT_VIOLATION_LIMIT_EXCEEDED'));
    assert(blocked.reason_codes.includes('SHADOW_FAILURE_RATE_EXCEEDED'));
    console.log(`  PASS TC62-CHAMP-003 failed shadow/constraint evidence blocks decision: ${blocked.reason_codes.join(',')}`);

    const rolledBack = champ.automaticRollback('h6_pc', { circuit_open: true, shadow_failure_rate: 0.5, constraint_violation_rate: 0.1, reason: 'H6 熔断演练' }, activator);
    assert.strictEqual(rolledBack.action, 'CIRCUIT_BREAKER_ROLLBACK');
    assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(firstCandidate.id).status, 'active');
    assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(secondCandidate.id).status, 'retired');
    assert(db.prepare("SELECT COUNT(*) AS n FROM model_deployment_history WHERE action='CIRCUIT_BREAKER_ROLLBACK'").get().n >= 1);
    console.log('  PASS TC62-CHAMP-004 circuit breaker rolls back to verified Qualified version');

    const decisionId = assessment.decision_id;
    assert.throws(() => db.prepare('UPDATE model_champion_decisions SET decision=? WHERE id=?').run('HOLD', decisionId), /H6_CHAMPION_DECISION_IMMUTABLE/);
    assert.throws(() => db.prepare('DELETE FROM model_champion_decisions WHERE id=?').run(decisionId), /H6_CHAMPION_DECISION_IMMUTABLE/);
    assert(db.prepare('SELECT COUNT(*) AS n FROM model_champion_decisions').get().n >= 3);
    console.log('  PASS TC62-CHAMP-005 decision ledger is append-only and auditable');
    console.log('V6.2 H6 Champion/Challenger passed: 5/5');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
