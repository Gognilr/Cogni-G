'use strict';
const assert = require('assert'); const crypto = require('crypto'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { app } = require('electron');
app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dist = (...p) => path.join(root, 'dist', ...p); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-m1-')); let database;
  try {
    app.setPath('userData', dir); database = require(dist('main', 'database')); database.initDatabase(path.join(dir, 'm1.db')); const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService; const svc = require(dist('services', 'prediction-observation-service')).predictionObservationService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const actor = { userId: Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('m1-admin','M1 Admin','x','admin')").run().lastInsertRowid), name: 'M1 Admin', role: 'admin' };
    governance.grantAccess(actor, actor.userId, 'MODEL_TRAINER', { action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'm1_pc' } });
    const snapshot = JSON.stringify({ schema_version: 1, measurements: [] }); const hash = crypto.createHash('sha256').update(snapshot).digest('hex');
    db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run('m1_quality', 'M1质量');
    const candidate = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('m1_pc','FEEDBACK','m1',?,?,'consumed','M1')").run(snapshot, hash).lastInsertRowid);
    const cfg = JSON.stringify({ feature_field_codes: ['m1_quality'], target_field_codes: ['m1_quality'] });
    const validation = JSON.stringify({ passed: true, dataset_sha256: hash }); const paths = JSON.stringify({ snapshot_path: '/m1/snapshot.json', artifact_paths: { model_meta: '/m1/meta.json', scaler: '/m1/scaler.pkl', models: ['/m1/model.pkl'] } }); const metrics = JSON.stringify({ status: { m1_quality: { r2: 0.9, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.9 } }, version: { version_id: 1, training_run_id: 'm1-run', sample_count: 1, target_count: 1, snapshot_path: '/m1/snapshot.json', artifact_paths: { model_meta: '/m1/meta.json', scaler: '/m1/scaler.pkl', models: ['/m1/model.pkl'] } } });
    const run = Number(db.prepare(`INSERT INTO model_training_runs (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name) VALUES (?,'m1_pc','LOCAL_TRAINING','m1-run',?,? ,?,?,?,?, 'validated',?,'M1')`).run(candidate, cfg, snapshot, hash, metrics, validation, paths, actor.userId).lastInsertRowid);
    const model = registry.registerCandidate(run, actor); const now = '2026-07-26T00:00:00.000Z';
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES ('m1-batch','m1_pc','process','M1-001','confirmed',?,?)`).run(now, now);
    const task = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,production_batch_id,created_at,updated_at) VALUES ('M1-T','M1','current_optimization','review_completed','M1','M1','m1-batch',?,?)`).run(now, now).lastInsertRowid);
    const p1 = svc.recordPrediction({ model_registry_id: model.id, task_id: task, batch_id: 'm1-batch', target_field_code: 'm1_quality', predicted_value: 100, predicted_lower: 90, predicted_upper: 110 }, 'M1');
    const actual = svc.recordActual(p1.id, { actual_value: 105, actual_unit: '%', observed_at: now }, 'M1'); assert.strictEqual(actual.error_value, 5); assert.strictEqual(actual.error_percent, 5); assert.strictEqual(svc.coverage(model.id, 'm1_quality').coverage, 1);
    const p2 = svc.recordPrediction({ model_registry_id: model.id, batch_id: 'm1-batch', target_field_code: 'm1_quality', predicted_value: 100, predicted_lower: 90, predicted_upper: 110 }, 'M1'); svc.recordActual(p2.id, { actual_value: 120 }, 'M1'); assert.strictEqual(svc.coverage(model.id, 'm1_quality').coverage, 0.5);
    assert.throws(() => svc.recordPrediction({ model_registry_id: model.id, task_id: task, batch_id: 'not-real', target_field_code: 'm1_quality' }, 'M1'), /生产批次不存在/); assert.throws(() => svc.recordActual(p1.id, { actual_value: 106 }, 'M1'), /已回录/);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prediction_observations'").get()); assert(db.prepare("SELECT 1 FROM pragma_foreign_key_list('prediction_observations') WHERE \"table\"='production_batches' AND \"from\"='batch_id'").get());
    db.exec('DROP TABLE prediction_observations'); assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prediction_observations'").get()); console.log('V6.0 M1 prediction observation regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} app.quit(); }
}).catch(e => { console.error(e); app.exit(1); });
