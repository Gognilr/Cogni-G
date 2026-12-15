'use strict';
/**
 * V6.7 J53 · 预测 → 实绩台账必须**自动**登记与回填，M8 的已核验标签才涨得动。
 *
 * 缺陷背景（2026-09-18 装机实测）：J41 把手工入口补齐之后，装机现场把首客全链
 * 从头到尾跑通了两轮（两条批次、11 个目标的预测 + 保形区间都真的落了库），
 * `prediction_observations` 仍然**只有 2 行**——那 2 行还是人手一条条敲进去的。
 * 因为台账的两端都没有自动触发：
 *  · 预测侧：`saveMLPrediction` 只写 `ml_prediction_results`，不登记台账；
 *  · 实绩侧：化验回录只改任务值表，不回填台账。
 * 后果不是"少了个便利功能"：M8 的冻结门槛是「每目标已核验标签 ≥ 30」×11 个目标 = 330 条，
 * 靠人手敲不是产品路径 ⇒ QUALIFIED **永远不亮**，正式建议链永远开不了。
 *
 * 判据守**能力**（不守某个函数名、不守行数）：
 *  ① 预测一落库，台账就按目标各留一行，预测值与**保形区间**（conf_lo/conf_hi）原样进账，
 *    并绑到该工艺**当前正式版本**与任务所属生产批次上；
 *  ② 台账是**追加式**的：`ml_prediction_results` 是 INSERT OR REPLACE，台账绝不能跟着被覆盖；
 *    同一次预测重复触发幂等，重新预测则追加新行；
 *  ③ 化验回录一到，实绩自动回填，误差与区间覆盖**由服务端现算**；
 *  ④ 取不到具名回录人时不回填（不拿别人顶替回录人的身份）；
 *  ⑤ 登记不上时**指名真因**并留审计，不静默；
 *  ⑥ 资格进度（每目标缺口 / OOD 对照）是服务端现算的事实，门槛没冻结就直说没冻结；
 *  ⑦ 进度真的桥到渲染层并被调用（服务在、界面够不着 = J38/J41/J52 反复出现的那种死层）；
 *  ⑧ 无定位旧回录不会自动成为已核验标签。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

function caught(fn) { try { fn(); return null; } catch (e) { return e; } }

// 两组隔离窗口串行运行。关掉第一组的最后一个窗口不能让 Electron 提前以 0 退出。
// 仅由下方 finally 的 app.exit(code) 按实际断言结果结束。
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j53-'));
  let code = 0;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'j53.db'));
    const db = database.getDatabase();
    const governance = require(dist('services', 'governance-service')).governanceService;
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const qualification = require(dist('services', 'model-qualification-service')).modelQualificationService;
    const readinessConfig = require(dist('services', 'ml-readiness-config-service')).mlReadinessConfigService;
    const observations = require(dist('services', 'prediction-observation-service')).predictionObservationService;
    const processRepo = require(dist('repositories', 'process-repository')).processRepository;
    const labReport = require(dist('services', 'lab-report-service')).labReportService;

    const PROCESS = 'j53_pc';
    const TARGET_A = 'j53_gasoline_ron';
    const TARGET_B = 'j53_gasoline_sulfur';
    const UNKNOWN_TARGET = 'j53_not_in_dictionary';

    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,'x','admin')",
    ).run(name, name).lastInsertRowid);
    const trainerId = mkUser('j53-trainer');
    const validatorId = mkUser('j53-validator');
    const trainer = { userId: trainerId, name: 'j53-trainer', role: 'admin' };
    const validator = { userId: validatorId, name: 'j53-validator', role: 'admin' };

    for (const [code_, name] of [[TARGET_A, 'J53 汽油 RON'], [TARGET_B, 'J53 汽油硫']]) {
      db.prepare("INSERT INTO field_dictionary (field_code,field_name,field_category,process_code) VALUES (?,?,'product',?)")
        .run(code_, name, PROCESS);
    }

    // ── 夹具：一条真的走到 active 的注册模型（自动登记只认当前正式版本）──────────
    const snapshot = JSON.stringify({ schema_version: 1, measurements: [{ sample_id: 1, field_code: TARGET_A, value_number: 91 }] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const candidateId = Number(db.prepare(
      'INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)'
      + " VALUES (?,'FEEDBACK','feedback:j53',?,?,'consumed','j53-trainer')",
    ).run(PROCESS, snapshot, sha).lastInsertRowid);
    const paths = { snapshot_path: '/real/ml/version_snapshots/653.json',
      artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/model-653.pkl'] } };
    const metrics = {
      status: {
        [TARGET_A]: { r2: 0.9, skill_score: 0.5, validation_available: true, validation_mode: 'group_batch' },
        [TARGET_B]: { r2: 0.88, skill_score: 0.4, validation_available: true, validation_mode: 'group_batch' },
      },
      version: { version_id: 653, training_run_id: 'j53-run', sample_count: 2, target_count: 2,
        snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
    };
    const runId = Number(db.prepare(
      'INSERT INTO model_training_runs'
      + ' (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,'
      + '  training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)'
      + " VALUES (?,?,'LOCAL_TRAINING','j53-run',?,?,?,?,?,?,'validated',?,'j53-trainer')",
    ).run(
      candidateId, PROCESS,
      JSON.stringify({ feature_field_codes: ['feed'], target_field_codes: [TARGET_A, TARGET_B], model_type: 'xgboost' }),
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
    grant(trainer, validatorId, 'MODEL_VALIDATOR', 'APPROVE', String(model.id));
    grant(trainer, validatorId, 'MODEL_ACTIVATOR', 'ACTIVATE', String(model.id));

    // ── 夹具：一个已确认批次 + 一个绑定它的分析任务 ─────────────────────────────
    const BATCH = 'pb_j53_0601';
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,data_quality_grade,start_time,end_time,created_at,updated_at)
      VALUES (?,?,'production','J53-2026-0601','confirmed','A','2026-06-01T00:00:00','2026-06-05T23:00:00',datetime('now'),datetime('now'))`)
      .run(BATCH, PROCESS);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,target_summary,process_code,production_batch_id,task_status)
      VALUES ('AT-J53-0001','J53 任务','PRODUCTION','j53-trainer','J53 目标',?,?,'draft')`)
      .run(PROCESS, BATCH).lastInsertRowid);
    db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name) VALUES (?,?,?)')
      .run(taskId, TARGET_A, 'J53 汽油 RON');
    // ⚠ 目标 B 刻意放在**中间产物层**：首客 FCC 的油浆灰分/密度就在这一层
    //   （PROD-FCC-SLURRY 的 product_type='intermediate'），键列叫 result_code 不是 field_code。
    //   化验回录若只试前三张表，这类目标的实绩永远落不下来，M8 就永远差这两个目标。
    const areaId = Number(db.prepare("INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,'J53-A','J53 区',1)")
      .run(taskId).lastInsertRowid);
    const stageId = Number(db.prepare("INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'J53-S','J53 段',1)")
      .run(taskId, areaId).lastInsertRowid);
    db.prepare('INSERT INTO task_stage_result_values (task_id,task_process_stage_id,result_code,result_name) VALUES (?,?,?,?)')
      .run(taskId, stageId, TARGET_B, 'J53 汽油硫');

    // 侧车真实输出的形状：保形区间是 conf_lo/conf_hi，另有分位 q10/q90；两者不是一回事。
    db.prepare("UPDATE analysis_tasks SET data_origin='IMPORTED' WHERE id=?").run(taskId);
    const predictionJson = (ron) => JSON.stringify({
      source: 'xgboost',
      predictions: [
        { field_code: TARGET_A, predicted_value: ron, q10: ron - 0.5, q90: ron + 0.5,
          conf_lo: ron - 5, conf_hi: ron + 5, conf_method: 'cqr_mondrian_oof' },
        // 只有分位、没有保形：允许退到分位对，但绝不能因此丢掉区间。
        { field_code: TARGET_B, predicted_value: 200, q10: 150, q90: 240 },
        // 不在字段字典里的目标：跳过并指名原因，不许把整批拖垮。
        { field_code: UNKNOWN_TARGET, predicted_value: 1 },
      ],
    });

    let passed = 0;

    // ── ① 没有生效模型时：不静默，指名真因并留审计 ─────────────────────────────
    const blocked = observations.autoRegisterTaskPrediction(
      { task_id: taskId, computed_at: '2026-09-18T10:00:00.000Z', prediction_json: predictionJson(91) }, 'j53-probe');
    assert.strictEqual(blocked.blocked_reason, 'NO_ACTIVE_MODEL_FOR_PROCESS',
      '该工艺还没有 active 模型时必须指名这一条真因，实际：' + JSON.stringify(blocked));
    assert.strictEqual(observations.listByModel(model.id, 10).length, 0, '阻断时一行都不许落');
    const skipAudit = db.prepare(`SELECT detail_json FROM audit_logs
      WHERE action_code='PREDICTION_OBSERVATION_AUTO_SKIPPED' ORDER BY id DESC LIMIT 1`).get();
    assert.ok(skipAudit && /NO_ACTIVE_MODEL_FOR_PROCESS/.test(skipAudit.detail_json),
      '阻断必须留审计并写清原因码，实际：' + JSON.stringify(skipAudit));
    passed += 1;

    registry.validate(model.id, validator);
    registry.approve(model.id, 'J53 审批', validator);
    registry.activate(model.id, 'J53 激活', validator);

    // ── ② 预测落库即自动登记：保形区间原样进账、绑批次与生效模型 ────────────────
    processRepo.saveMLPrediction(taskId, {
      task_id: taskId, prediction_json: predictionJson(91), shap_json: null,
      anomaly_flags_json: null, model_version: 'xgboost-v2.0.0',
    });
    let ledger = observations.listByModel(model.id, 50);
    assert.strictEqual(ledger.length, 2,
      '两个在字典里的目标各应落一行（字典外的那个跳过），实际：' + JSON.stringify(ledger.map(r => r.target_field_code)));
    const rowA = ledger.find(r => r.target_field_code === TARGET_A);
    assert.ok(rowA, '目标 A 必须落账');
    assert.strictEqual(rowA.predicted_value, 91);
    assert.strictEqual(rowA.predicted_lower, 86, '区间下界必须取保形 conf_lo（86），不是分位 q10（90.5）');
    assert.strictEqual(rowA.predicted_upper, 96, '区间上界必须取保形 conf_hi（96），不是分位 q90（91.5）');
    assert.strictEqual(rowA.batch_id, BATCH, '台账必须绑到任务所属生产批次（M8 的证据按批次数）');
    assert.strictEqual(rowA.model_registry_id, model.id, '台账必须挂在该工艺的当前正式版本上');
    assert.strictEqual(rowA.task_id, taskId);
    const rowB = ledger.find(r => r.target_field_code === TARGET_B);
    assert.strictEqual(rowB.predicted_lower, 150, '没有保形区间时退到分位对，绝不能丢成无区间');
    assert.strictEqual(rowB.predicted_upper, 240);
    const computedAt = db.prepare('SELECT computed_at FROM ml_prediction_results WHERE task_id=?').get(taskId).computed_at;
    assert.strictEqual(rowA.created_at, computedAt,
      '台账行的时刻必须等于这次预测的 computed_at（预测发生的时刻，不是写库时刻）');
    passed += 1;

    // ── ③ 同一次预测重复触发幂等；重新预测则追加，且旧行不被覆盖 ────────────────
    observations.autoRegisterTaskPrediction(
      { task_id: taskId, computed_at: computedAt, prediction_json: predictionJson(91) }, 'j53-probe');
    assert.strictEqual(observations.listByModel(model.id, 50).length, 2,
      '同一次预测（同 task+目标+computed_at）重复触发只能有一行');
    processRepo.saveMLPrediction(taskId, {
      task_id: taskId, prediction_json: predictionJson(93), shap_json: null,
      anomaly_flags_json: null, model_version: 'xgboost-v2.0.0',
    });
    ledger = observations.listByModel(model.id, 50);
    assert.strictEqual(ledger.length, 4,
      '重新预测是一件新发生的事，台账必须追加而不是覆盖，实际 ' + ledger.length + ' 行');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results WHERE task_id=?').get(taskId).n), 1,
      'ml_prediction_results 仍是 INSERT OR REPLACE：同一任务只留一行（两张表语义不同，别被带跑）');
    assert.ok(observations.get(rowA.id) && observations.get(rowA.id).predicted_value === 91,
      '第一次预测那一行必须原样还在（追加式台账不许被后一次预测抹掉）');
    passed += 1;

    // ── ④ 化验回录自动回填实绩，误差由服务端现算 ────────────────────────────────
    const written = labReport.writeToTask(taskId, [{ field_code: TARGET_A, value: 94 }], '2026-06-05T12:00:00', {
      sourceSystem: 'lab_report', sourceRecord: 'j53-lab-report.xlsx', sourceTimezone: 'Asia/Shanghai',
      qualityCode: 'good', unitsConfirmed: true,
    }, 'j53-lab');
    assert.strictEqual(written.written, 1, '化验值必须真的写进任务值表');
    assert.deepStrictEqual(written.ledger.filled, [TARGET_A], '写进任务的字段必须顺带回填台账，实际：' + JSON.stringify(written.ledger));
    const latestA = observations.listByModel(model.id, 50)
      .filter(r => r.target_field_code === TARGET_A && r.actual_value != null)[0];
    assert.strictEqual(latestA.actual_value, 94);
    assert.strictEqual(latestA.predicted_value, 93, '回填的必须是最近一条未回填的预测（这次预测才是被这份化验检验的那次）');
    assert.strictEqual(latestA.error_value, 1, '误差必须服务端算（94 − 93），界面不报数');
    assert.ok(Math.abs(latestA.error_percent - (1 / 93 * 100)) < 1e-9, '误差百分比必须服务端算');
    assert.strictEqual(observations.get(rowA.id).actual_value, null, '更早那一次预测没有被这份化验检验过，留空是事实');
    passed += 1;

    // ── ⑤ 中间产物层同样写得进、回得上（这一层此前整张表被漏掉）+ 身份不许顶替 ──
    const anonymous = labReport.writeToTask(taskId, [{ field_code: TARGET_B, value: 205 }], '2026-06-05T12:00:00', {
      sourceSystem: 'lab_report', sourceRecord: 'j53-lab-report.xlsx', sourceTimezone: 'Asia/Shanghai',
      qualityCode: 'good', unitsConfirmed: true,
    }, '');
    assert.strictEqual(anonymous.written, 1,
      '中间产物层（result_code 键列）必须写得进去；写不进去 = 这一层的目标永远凑不满已核验标签');
    const stageRow = db.prepare('SELECT current_value_number,data_source,sampled_at FROM task_stage_result_values WHERE task_id=? AND result_code=?')
      .get(taskId, TARGET_B);
    assert.strictEqual(stageRow.current_value_number, 205);
    assert.strictEqual(stageRow.data_source, 'lab_report', '这一层也必须留下来源（v98 补的列）');
    assert.ok(stageRow.sampled_at, '这一层也必须留下采样时刻');
    assert.deepStrictEqual(anonymous.ledger.filled, [], '没有具名回录人时不许回填台账');
    assert.ok(anonymous.ledger.skipped.some(s => s.field_code === TARGET_B && s.reason === 'ACTOR_UNKNOWN'),
      '跳过必须指名 ACTOR_UNKNOWN，实际：' + JSON.stringify(anonymous.ledger.skipped));
    const named = labReport.writeToTask(taskId, [{ field_code: TARGET_B, value: 208 }], '2026-06-05T13:00:00', {
      sourceSystem: 'lab_report', sourceRecord: 'j53-lab-report-2.xlsx', sourceTimezone: 'Asia/Shanghai',
      qualityCode: 'good', unitsConfirmed: true,
    }, 'j53-lab');
    assert.deepStrictEqual(named.ledger.filled, [TARGET_B],
      '具名回录人在场时，中间产物层的实绩同样要回到台账，实际：' + JSON.stringify(named.ledger));
    passed += 1;

    // ── ⑥ 资格进度是服务端现算的事实；门槛没冻结就直说没冻结 ────────────────────
    const before = qualification.readinessProgress(model.id);
    assert.strictEqual(before.thresholds_frozen, false, '还没冻结门槛时必须如实说没冻结');
    assert.strictEqual(before.min_verified_labels_per_target, null, '没冻结就不许给默认门槛（给了就是界面自己编门槛）');
    assert.strictEqual(before.observed_ood_rate, null, '没有 OOD 验证记录时必须是 null，不许用 0 冒充合格');
    readinessConfig.freeze(model.id, {
      reason: 'J53 门：验证资格进度看得见缺口', target_fields: [TARGET_A, TARGET_B],
      min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 3, max_ood_rate: 0.1,
      engineering_tolerance_by_target: { [TARGET_A]: 1, [TARGET_B]: 1 },
    }, validator);
    db.prepare(`INSERT INTO model_validation_runs (id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by,executed_by_user_id)
      VALUES (?,?,'OOD',?,?,1,'2026-09-18T11:00:00.000Z','j53-validator',?)`)
      .run(crypto.randomUUID(), model.id, sha, JSON.stringify({ observed_ood_rate: 0.02 }), validatorId);
    const progress = qualification.readinessProgress(model.id);
    assert.strictEqual(progress.thresholds_frozen, true);
    assert.strictEqual(progress.min_verified_labels_per_target, 3);
    assert.strictEqual(progress.total_required, 6, '两个目标 × 每目标 3 条');
    assert.strictEqual(progress.total_verified, 0, '两条无定位回录都不能用于资格');
    assert.strictEqual(progress.total_shortfall, 6, '还差 6 条——「还差多少」必须说得出来，不能只说"不足"');
    const shortB = progress.targets.find(x => x.target_field_code === TARGET_B);
    assert.strictEqual(shortB.verified_labels, 0);
    assert.strictEqual(shortB.shortfall, 3, '每个目标各自的缺口都要给出来');
    assert.ok(shortB.pending_observations >= 1, '已预测待回填的条数要看得见（不自动认证）');
    // J55：非证据来源（演示种子 / 取证回环）不得计入已核验标签，但**排除条数要看得见**。
    const roundtrip = observations.listByModel(model.id, 50)
      .filter(r => r.target_field_code === TARGET_A && r.actual_value != null)[0];
    db.prepare("UPDATE prediction_observations SET data_origin='TEST_ROUNDTRIP' WHERE id=?").run(roundtrip.id);
    const afterMark = qualification.readinessProgress(model.id);
    const markedA = afterMark.targets.find(x => x.target_field_code === TARGET_A);
    assert.strictEqual(markedA.verified_labels, 0,
      '标成 TEST_ROUNDTRIP 之后，这一条不得再算进已核验标签——实绩不是独立产生的，拿它数标签等于自证');
    assert.strictEqual(markedA.excluded_non_evidence, 1,
      '被排除的条数必须显式给出来：台账里有行、进度却不涨而不说原因，用户只会以为坏了');
    assert.strictEqual(afterMark.total_excluded_non_evidence, 2);
    const assessedAfterMark = JSON.parse(db.prepare('SELECT validation_metrics_json FROM model_qualifications WHERE model_registry_id=? ORDER BY created_at DESC LIMIT 1').get(model.id)?.validation_metrics_json || '{}');
    void assessedAfterMark;
    // 手工登记那一类（TEST_MANUAL：测试期人工敲入，连预测那一半也是编的）同样不得计入。
    db.prepare("UPDATE prediction_observations SET data_origin='TEST_MANUAL' WHERE id=?").run(roundtrip.id);
    assert.strictEqual(qualification.readinessProgress(model.id).targets.find(x => x.target_field_code === TARGET_A).excluded_non_evidence, 1,
      'TEST_MANUAL 也必须落在排除名单里——两类测试数据分开标是为了事后追溯，不是为了给其中一类开口子');
    db.prepare("UPDATE prediction_observations SET data_origin='LEGACY_EXISTING' WHERE id=?").run(roundtrip.id);
    assert.strictEqual(qualification.readinessProgress(model.id).targets.find(x => x.target_field_code === TARGET_A).verified_labels,
      progress.targets.find(x => x.target_field_code === TARGET_A).verified_labels,
      'LEGACY_EXISTING 不能恢复标签；无定位仍然未知');

    assert.strictEqual(progress.observed_ood_rate, 0.02);
    assert.strictEqual(progress.max_ood_rate, 0.1);
    assert.strictEqual(progress.ood_within_threshold, true, 'OOD 现值与门槛必须成对给出并给出结论');
    passed += 1;

    // ── ⑦ 进度真的桥到渲染层并被调用（服务在、界面够不着 = 死层）─────────────────
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const monitor = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    assert.ok(preload.includes("ipcRenderer.invoke('modelQualification:readinessProgress'"),
      'preload 必须把资格进度桥给渲染层');
    assert.ok(monitor.includes('window.api.modelQualification.readinessProgress'),
      '渲染层必须真的调用它（桥搭好没人走等于没搭）');
    assert.ok(/var details = progress\.data\[row\.id\];\s*var sameModel = details && details\.model_registry_id === row\.id && details\.process_code === row\.process_code;/.test(monitor)
      && /_mlReadinessProgressHtml\(\s*sameModel \? details : null,\s*sameModel \? null : progress\.errors\[row\.id\]/.test(monitor),
      '模型门每一行只显示同登记模型且同工艺的资格进度，错配时只能显示错误');
    assert.ok(/_mlReadinessProgressHtml\(\s*ledgerProgress\.data\[modelId\]/.test(monitor),
      '预测台账弹层里也要显示缺口');
    passed += 1;

    // ── ⑧ 资格评估不把无来源的自动回填误算为已核验标签 ────────────────────────────
    const gate = { passed: true, evidence_reference: sha };
    const assessed = qualification.assess(model.id, {
      actor_name: validator.name, actor_user_id: validator.userId, actor_role: 'admin',
      data_gate: gate, time_holdout: gate, batch_holdout: gate, ood: gate, engineering_tolerance: gate, shadow: gate,
      readiness_criteria: {
        min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1, min_operating_domains: 1,
        min_verified_labels_per_target: 1, engineering_tolerance_by_target: { [TARGET_A]: 1 }, max_ood_rate: 0.1,
      },
      readiness_evidence: {
        real_independent_production_data: true, independent_batch_count: 1, time_span_days: 1,
        raw_material_domain_count: 1, operating_domain_count: 1,
        verified_labels_by_target: { [TARGET_A]: 0 }, observed_ood_rate: 0,
      },
    });
    const derived = JSON.parse(db.prepare('SELECT validation_metrics_json FROM model_qualifications WHERE id=?')
      .get(assessed.id).validation_metrics_json).ml_readiness_derivation.readiness;
    assert.strictEqual(derived.verified_labels_by_target[TARGET_A], 0,
      '无来源旧回录不得为资格计数，实际：' + JSON.stringify(derived.verified_labels_by_target));
    assert.ok(assessed.missing_evidence.some(x => new RegExp(TARGET_B).test(x)),
      '还差的目标必须被如实列出来（1 条 < 门槛 3 条），实际 missing=' + JSON.stringify(assessed.missing_evidence));
    const bad = caught(() => observations.recordPrediction({
      model_registry_id: model.id, target_field_code: TARGET_A, predicted_value: 1, created_at: 'not-a-time',
    }, 'j53-probe'));
    assert.ok(bad && /created_at/.test(bad.message), '非法预测时刻必须被拒，实际：' + (bad ? bad.message : '没有抛错'));
    passed += 1;

    // W5-2 Q036：同一真实 SQLite 夹具，分析输入写入与执行反馈是两类事实。
    // 草稿的化验结果/计量单位仍按既有链收录；归档后的输入、血缘和实绩台账保持原样。
    const productRow = db.prepare('SELECT id FROM task_product_result_values WHERE task_id=? AND field_code=?')
      .get(taskId, TARGET_A);
    processRepo.updateTaskProductResultValue(productRow.id, { unit: '1' });
    assert.strictEqual(db.prepare('SELECT unit FROM task_product_result_values WHERE id=?').get(productRow.id).unit, '1');
    const beforeFreeze = (id) => ({
      product: db.prepare('SELECT actual_value_number,unit,data_source,sampled_at FROM task_product_result_values WHERE id=?').get(id),
      lineage: db.prepare("SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type='task_product_result_value' AND entity_id=?").get(String(id)).n,
      ledger: observations.listByModel(model.id, 50).map(row => [row.id, row.actual_value, row.actual_unit]),
    });
    const addRaw = db.prepare('INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name) VALUES (?,?,?)');

    const otherRaw = Number(addRaw.run(taskId, 'R02', '其它任务原料').lastInsertRowid);
    const frozenValue = beforeFreeze(productRow.id);
    const taskRepo = require(dist('repositories', 'task-repository')).taskRepository;
    const labContract = {
      sourceSystem: 'lab_report', sourceRecord: 'j53-lab-report-readonly.xlsx', sourceTimezone: 'Asia/Shanghai',
      qualityCode: 'good', unitsConfirmed: true,
    };
    for (const status of ['result_generated', 'decision_finalized', 'archived']) {
      assert.strictEqual(taskRepo.updateTaskStatus(taskId, status).task_status, status);
      assert.throws(() => processRepo.updateTaskProductResultValue(productRow.id, { actual_value_number: 95 }), { errorCode: 'TASK_INPUTS_FROZEN' });
      assert.throws(() => labReport.writeToTask(taskId, [{ field_code: TARGET_A, value: 95 }],
        '2026-06-05T13:00:00', labContract, 'j53-lab'), { errorCode: 'TASK_INPUTS_FROZEN' });
      assert.deepStrictEqual(beforeFreeze(productRow.id), frozenValue, '已分析的数据、单位、逐值血缘与实绩台账均不受被拒绝写入影响');
    }
    passed += 1;

    // ⑩ 04-A：真实 preload + 注册 IPC。化验回写应在取模板或解析文件前就拒绝。
    // 另有一份可编辑的草稿，防止把“所有操作都失败”误判为权限收紧生效。
    const { BrowserWindow } = require('electron');
    const identity = require(dist('main', 'ipc-context'));
    const ctx = identity.createIpcContext();
    const { withAuthGate } = require(dist('main', 'ipc-auth-gate'));
    const { capabilityManager } = require(dist('main', 'ipc-capabilities'));
    const { ipcMain } = require('electron');
    const { EntityAccessError } = require(dist('shared','entity-access-error'));
    const parentFailures = [];
    withAuthGate(() => {
      // Electron strips errorCode when serializing an exception. Observe only
      // this handler inside the real auth gate; rethrow the original error.
      const guarded = ipcMain.handle;
      ipcMain.handle = (channel, handler) => guarded.call(ipcMain,channel,
        channel !== 'process:saveRawMaterialMetrics' ? handler : (...args) => {
          try { return handler(...args); }
          catch (error) { parentFailures.push(error); throw error; }
        });
      try { require(dist('main', 'ipc', 'process')).registerProcessHandlers(ctx); }
      finally { ipcMain.handle = guarded; }
      require(dist('main', 'ipc', 'lab-report')).registerLabReportHandlers(ctx);
    });
    const draftId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,target_summary,process_code,task_status)
      VALUES ('AT-J53-0002','J53 草稿','PRODUCTION','j53-trainer','J53 草稿目标',?,'draft')`)
      .run(PROCESS).lastInsertRowid);
    const draftRow = Number(db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name) VALUES (?,?,?)')
      .run(draftId, TARGET_A, 'J53 草稿').lastInsertRowid);
    const ownRaw = Number(addRaw.run(draftId, 'R01', '草稿原料').lastInsertRowid);
    const metric = [{ field_code: 'M01', field_name: 'J53 原料', value_number: 0, unit: 'kg' }];
    const win = new BrowserWindow({ show: false, webPreferences: {
      preload: dist('main', 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false,
    } });
    try {
      identity.setMainWindow(win);
      identity.setCurrentUser({ id: trainerId, username:'j53-trainer', display_name:'j53-trainer', role:'admin' });
      await win.loadURL('data:text/html;charset=utf-8,<main></main>');
      const invoke = (method, ...args) =>
        win.webContents.executeJavaScript('window.api.' + method + '(...' + JSON.stringify(args) + ')');
      const update = (id, value) => invoke('process.updateProductMetricValue', id, { actual_value_number:value });
      assert.strictEqual(await update(draftRow, 0), true);
      const readDraft = () => db.prepare('SELECT actual_value_number FROM task_product_result_values WHERE id=?').get(draftRow).actual_value_number;
      assert.strictEqual(readDraft(), 0);
      await assert.rejects(update(String(draftRow), 8), /正整数/);
      assert.strictEqual(readDraft(), 0);
      assert.strictEqual(await invoke('process.saveRawMaterialMetrics', draftId, ownRaw, metric), true);
      // Same process is not a substitute for the same parent task. A foreign
      // parent and an absent parent must be indistinguishable before any save.
      const owner = db.prepare(`SELECT r.task_id,t.process_code FROM task_raw_materials r
        JOIN analysis_tasks t ON t.id=r.task_id WHERE r.id=?`);
      assert.notStrictEqual(taskId,draftId);
      assert.deepStrictEqual(owner.get(ownRaw),{task_id:draftId,process_code:PROCESS});
      assert.deepStrictEqual(owner.get(otherRaw),{task_id:taskId,process_code:PROCESS});
      const absent = db.prepare('SELECT MAX(id)+1 AS id FROM task_raw_materials').get().id;
      const rawRows = () => db.prepare('SELECT * FROM task_raw_material_metric_values ORDER BY id').all();
      const before = rawRows();
      for (const id of [otherRaw,absent]) {
        await assert.rejects(invoke('process.saveRawMaterialMetrics',draftId,id,metric), {
          message: "Error invoking remote method 'process:saveRawMaterialMetrics': EntityAccessError: 目标记录不存在",
        });
        assert.strictEqual(parentFailures.length,1);
        const denied = parentFailures.shift();
        assert.ok(denied instanceof EntityAccessError);
        assert.strictEqual(denied.errorCode,'ENTITY_NOT_FOUND');
        assert.strictEqual(denied.code,'ENTITY_NOT_FOUND');
        assert.deepStrictEqual(rawRows(),before);
      }
      // The repository's fallback is a different, later denial.
      assert.throws(() => processRepo.saveTaskRawMaterialMetrics(draftId,otherRaw,metric),
        {errorCode:'INVALID_MATERIAL_PARENT',message:'原料记录不可用或与当前任务不符'});
      assert.deepStrictEqual(rawRows(),before);
      assert.strictEqual(db.prepare('SELECT count(*) n FROM task_raw_material_metric_values WHERE task_id=?').get(draftId).n, 1);
      const frozen = /分析输入已锁定/;
      await assert.rejects(update(productRow.id, 95), frozen);
      await assert.rejects(invoke('process.clearTaskSection', taskId, 'product'), frozen);
      const token = capabilityManager.issue('historian.import', trainerId);
      const late = await invoke('labReport.writeToTask', taskId, path.join(dir,'not-read.xlsx'), 999, labContract, token);
      assert.strictEqual(late.errorCode, 'TASK_INPUTS_FROZEN');
      assert.deepStrictEqual(beforeFreeze(productRow.id), frozenValue);
      // 固定的历史反例：草稿标签不能抹掉已有完成证据，软归档也不可改。
      db.prepare("UPDATE analysis_tasks SET analysis_completed_at=datetime('now') WHERE id=?").run(draftId);
      await assert.rejects(update(draftRow, 10), frozen);
      db.prepare('UPDATE analysis_tasks SET analysis_completed_at=NULL,is_archived=1 WHERE id=?').run(draftId);
      await assert.rejects(update(draftRow, 11), frozen);
      assert.strictEqual(readDraft(), 0);
      passed += 1;
    } finally {
      identity.setCurrentUser(null);
      win.destroy();
    }
    assert.strictEqual(passed, 10);
    await require('./helpers/w52-task-ml-receipt')({
      db, dist, root, processRepo, processCode:PROCESS, targetA:TARGET_A, targetB:TARGET_B, modelId:model.id,
    });
    console.log('v67-j53-prediction-ledger-auto: ' + passed + '/10 passed; freeze + IPC ownership, not event matching');
  } catch (e) {
    console.error((e && e.stack) || e);
    code = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(code);
  }
});
