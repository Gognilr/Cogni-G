'use strict';
/**
 * V6.7 J41 · 预测 → 实绩台账必须在产品里走得通，模型资格的「已核验标签」才涨得动。
 *
 * 缺陷背景（2026-09-17 M8 装机实测）：`prediction_observations` 的两个写入 IPC
 * （recordPrediction / recordActual）服务层与 handler 都在，但 **preload 没桥到渲染层**
 * （V6.3 R2 把它们判成 backend_only 摘掉了），也没有任何服务端自动登记 ⇒ 这张表恒为 0 行。
 * 后果不是"少一张表"：模型资格的 `verified_labels_by_target` 数的就是这张表里
 * 同工艺、批次已确认且独立核验的任务测量（按不同任务计数），于是 M8 的证据完成**永远到不了**，正式建议链也就永远开不了。
 *
 * 判据守**能力**：台账写得进、实绩回得了、误差与覆盖率由服务端现算、入口真的桥到渲染层，
 * 且资格评估读到的「已核验标签」真的随之增加。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

function caught(fn) { try { fn(); return null; } catch (e) { return e; } }

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j41-'));
  let code = 0;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'j41.db'));
    const db = database.getDatabase();
    const governance = require(dist('services', 'governance-service')).governanceService;
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const qualification = require(dist('services', 'model-qualification-service')).modelQualificationService;
    const readinessConfig = require(dist('services', 'ml-readiness-config-service')).mlReadinessConfigService;
    const observations = require(dist('services', 'prediction-observation-service')).predictionObservationService;

    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,'x','admin')",
    ).run(name, name).lastInsertRowid);
    const trainerId = mkUser('j41-trainer');
    const validatorId = mkUser('j41-validator');
    const trainer = { userId: trainerId, name: 'j41-trainer', role: 'admin' };
    const validator = { userId: validatorId, name: 'j41-validator', role: 'admin' };

    const TARGET = 'j41_quality';
    db.prepare("INSERT INTO field_dictionary (field_code,field_name,field_category,process_code) VALUES (?,?,'product','j41_pc')")
      .run(TARGET, 'J41 质量');

    const snapshot = JSON.stringify({ schema_version: 1, measurements: [{ sample_id: 1, field_code: TARGET, value_number: 98 }] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const candidateId = Number(db.prepare(
      'INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)'
      + " VALUES ('j41_pc','FEEDBACK','feedback:j41',?,?,'consumed','j41-trainer')",
    ).run(snapshot, sha).lastInsertRowid);
    const paths = { snapshot_path: '/real/ml/version_snapshots/601.json',
      artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/model-601.pkl'] } };
    const metrics = {
      status: { [TARGET]: { r2: 0.9, skill_score: 0.5, validation_available: true, validation_mode: 'group_batch' } },
      version: { version_id: 601, training_run_id: 'j41-run', sample_count: 1, target_count: 1,
        snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
    };
    const runId = Number(db.prepare(
      'INSERT INTO model_training_runs'
      + ' (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,'
      + '  training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)'
      + " VALUES (?,'j41_pc','LOCAL_TRAINING','j41-run',?,?,?,?,?,?,'validated',?,'j41-trainer')",
    ).run(
      candidateId,
      JSON.stringify({ feature_field_codes: ['feed'], target_field_codes: [TARGET], model_type: 'xgboost' }),
      snapshot, sha, JSON.stringify(metrics),
      JSON.stringify({ receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha }),
      JSON.stringify(paths), trainerId,
    ).lastInsertRowid);

    const grant = (grantor, granteeId, duty, action, resourceId) => {
      const scope = governance.resolveResourceScope('MODEL_VALIDATION', resourceId);
      governance.grantAccess(grantor, granteeId, duty, { action, resource_type: 'MODEL_VALIDATION', resource_id: resourceId, scope });
    };
    grant(validator, trainerId, 'MODEL_TRAINER', 'CREATE', 'training:' + runId);
    const model = registry.registerCandidate(runId, trainer);
    grant(trainer, validatorId, 'MODEL_VALIDATOR', 'VALIDATE', String(model.id));

    let passed = 0;

    // ── ① 登记预测：台账真的落行，区间原样留存 ───────────────────────────────
    const prediction = observations.recordPrediction({
      model_registry_id: model.id, target_field_code: TARGET,
      predicted_value: 90, predicted_lower: 88, predicted_upper: 92,
    }, 'j41-validator');
    assert.ok(prediction.id, '登记预测必须返回台账行');
    assert.strictEqual(prediction.actual_value, null, '刚登记时不该有实绩');
    const listed = observations.listByModel(model.id, 10);
    assert.strictEqual(listed.length, 1, '台账必须能按模型列出来（界面要看的就是这个）');
    assert.strictEqual(listed[0].predicted_upper, 92);
    passed += 1;

    // ── ② 回填实绩：误差由服务端现算，不接受界面自报 ──────────────────────────
    const filled = observations.recordActual(prediction.id, { actual_value: 91 }, 'j41-validator');
    assert.strictEqual(filled.actual_value, 91);
    assert.strictEqual(filled.error_value, 1, '误差必须服务端算（91 − 90）');
    assert.ok(Math.abs(filled.error_percent - (1 / 90 * 100)) < 1e-9, '误差百分比必须服务端算');
    passed += 1;

    // ── ③ 实绩不得静默覆盖 ───────────────────────────────────────────────────
    const overwrite = caught(() => observations.recordActual(prediction.id, { actual_value: 95 }, 'j41-validator'));
    assert.ok(overwrite && /已回录，不允许静默覆盖/.test(overwrite.message),
      '已回填的实绩不得被静默改写，实际：' + (overwrite ? overwrite.message : '没有抛错'));
    passed += 1;

    // ── ④ 区间覆盖率按真值算 ─────────────────────────────────────────────────
    assert.strictEqual(observations.coverage(model.id).total,0,'手工输入留在台账，但不能代替引擎预测');
    assert.strictEqual(prediction.data_origin,'TEST_MANUAL');
    // 守住原来的覆盖率及资格读口，同时用产品自动登记而非人工输入构造两条有效证据。
    db.prepare("UPDATE ml_model_registry SET status='active' WHERE id=?").run(model.id);
    db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES ('j41_pc','J41 fixture',1)").run();
    const reviewedMeasurement = require('./reviewed-measurement-fixture');
    function measured(day,point,low,high,actual,withSource=true) {
      const at = '2026-07-'+day+'T00:00:00.000Z';
      const sampled = '2026-07-'+day+'T02:00:00.000Z';
      const batch = 'J41-B-'+day;
      db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_at,updated_at)
        VALUES (?,'j41_pc','production',?,'confirmed',?,?)`).run(batch,batch,at,at);
      // The gate counts distinct tasks, not two predictions on a single task.
      const task=Number(db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,creator_name,target_summary,process_code,production_batch_id,data_origin)
        VALUES (?,'J41','current_optimization','fixture','J41','j41_pc',?,'IMPORTED')`).run('J41-T-'+day,batch).lastInsertRowid);
      const row=observations.autoRegisterTaskPrediction({task_id:task,computed_at:at,
        prediction_json:JSON.stringify({predictions:[{field_code:TARGET,predicted_value:point,conf_lo:low,conf_hi:high}]})},'engine fixture');
      assert.deepStrictEqual(row.registered,[TARGET]);
      assert.strictEqual(row.model_registry_id,model.id);
      assert.strictEqual(row.batch_id,batch);
      if (withSource) return reviewedMeasurement(db,observations,task,TARGET,actual,sampled);
      const legacy = observations.backfillActualFromTask({task_id:task,field_code:TARGET,actual_value:actual,observed_at:sampled},'lab fixture');
      assert.strictEqual(legacy.filled,true);
      const old = observations.get(legacy.observation_id);
      assert.strictEqual(old.actual_capture_method,'UNKNOWN');
      assert.strictEqual(old.actual_lineage_id,null);
    }
    measured('25',90,88,92,91,false);
    assert.strictEqual(observations.coverage(model.id).total,0,'无血缘实绩不能计入覆盖率或资格');
    measured('26',90,88,92,91);
    const coverage = observations.coverage(model.id);
    assert.strictEqual(coverage.total, 1);
    assert.strictEqual(coverage.with_interval, 1);
    assert.strictEqual(coverage.coverage, 1, '实绩 91 落在 [88,92] 内，覆盖率应为 1');
    const outside = observations.recordPrediction({
      model_registry_id: model.id, target_field_code: TARGET,
      predicted_value: 50, predicted_lower: 49, predicted_upper: 51,
    }, 'j41-validator');
    observations.recordActual(outside.id, { actual_value: 60 }, 'j41-validator');
    assert.strictEqual(observations.coverage(model.id).coverage,1,'手填第二条不能改变正式覆盖率');
    measured('27',50,49,51,60);
    assert.strictEqual(observations.coverage(model.id).coverage, 0.5, '一条落在区间外时覆盖率必须掉到 0.5');
    passed += 1;

    // ── ⑤ 资格评估读到的「已核验标签」随之增加（这才是 M8 的证据）─────────────
    readinessConfig.freeze(model.id, {
      reason: 'J41 门：只为验证已核验标签能被数到', target_fields: [TARGET],
      min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 2, max_ood_rate: 0.1,
      engineering_tolerance_by_target: { [TARGET]: 1 },
    }, validator);
    const gate = { passed: true, evidence_reference: sha };
    const assessed = qualification.assess(model.id, {
      actor_name: validator.name, actor_user_id: validator.userId, actor_role: 'admin',
      data_gate: gate, time_holdout: gate, batch_holdout: gate, ood: gate, engineering_tolerance: gate, shadow: gate,
      readiness_criteria: {
        min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1, min_operating_domains: 1,
        min_verified_labels_per_target: 1, engineering_tolerance_by_target: { [TARGET]: 1 }, max_ood_rate: 0.1,
      },
      readiness_evidence: {
        real_independent_production_data: true, independent_batch_count: 1, time_span_days: 1,
        raw_material_domain_count: 1, operating_domain_count: 1,
        verified_labels_by_target: { [TARGET]: 0 }, observed_ood_rate: 0,
      },
    });
    const row = db.prepare('SELECT validation_metrics_json FROM model_qualifications WHERE id=?').get(assessed.id);
    const derived = JSON.parse(row.validation_metrics_json).ml_readiness_derivation.readiness;
    assert.strictEqual(derived.verified_labels_by_target[TARGET], 2,
      '资格评估数到的已核验标签必须来自台账（两条已回填），实际：'
      + JSON.stringify(derived.verified_labels_by_target));
    assert.ok(!assessed.missing_evidence.some(x => /已核验样本不足/.test(x)),
      '标签够了就不该再报"已核验样本不足"，实际 missing=' + JSON.stringify(assessed.missing_evidence));
    passed += 1;

    // ── ⑥ 入口必须真的桥到渲染层（服务在、界面够不着 = 这次缺陷的原形）────────
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const monitor = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    assert.ok(preload.includes("ipcRenderer.invoke('predictionObservation:recordPrediction'")
      && preload.includes("ipcRenderer.invoke('predictionObservation:recordActual'"),
      'preload 必须把预测与实绩两条写入通道桥给渲染层');
    assert.ok(monitor.includes('window.api.predictionObservation.recordPrediction')
      && monitor.includes('window.api.predictionObservation.recordActual'),
      '渲染层必须真的调用它们（桥搭好没人走等于没搭）');
    assert.ok(monitor.includes("gwAction('ml.predictionLedger'") && monitor.includes("'ml.predictionLedger':"),
      '模型门必须给出「预测台账」入口并注册 action');
    const contract = fs.readFileSync(path.join(root, 'scripts', 'ipc-contract-check.js'), 'utf8');
    assert.ok(!contract.includes("'predictionObservation:recordPrediction'")
      && !contract.includes("'predictionObservation:recordActual'"),
      '这两条不再是"已从 preload 退役"的后端专用通道，必须从豁免名单里移出');
    passed += 1;

    console.log('v67-j41-prediction-ledger: ' + passed + '/6 passed');
  } catch (e) {
    console.error((e && e.stack) || e);
    code = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(code);
  }
});
