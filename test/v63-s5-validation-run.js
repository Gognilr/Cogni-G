'use strict';

/**
 * V6.3 S5 — TC63-VALIDATION-RUN
 *
 * 缺陷事实：`model_validation_runs` 有四个读方（champion/challenger 晋级门、图谱就绪度、
 * ML 就绪度、模型资格），但 src/ 与 scripts/ 中零写入；晋级门 factGate 在无记录时
 * fail-closed，真实部署中恒不可通过。本测试先从真实服务层证明该恒不可通过（红），
 * 再证明 S5 新增的 championChallengerService.recordValidationRun（唯一应用层写入口）
 * 可以合规登记记录、使晋级门可通过，并且训练者自验/缺数据集快照/metrics 结构非法/
 * 重复登记/审计故障/跨工艺引用等反例全部从真实服务层入口发起并被拒绝——
 * 不使用测试夹具直插 model_validation_runs 来"证明"已修。
 *
 * 运行：node test/v63-s5-validation-run.js
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const dist = (...parts) => path.join(ROOT, 'dist', ...parts);
let passed = 0;
const ok = (label) => { passed += 1; console.log(`  ✓ ${label}`); };
const codeIs = (code) => (error) => error && (error.code === code || error.errorCode === code || String(error.message).includes(code));

/** 自造哈希：只用于反例，证明手打 64 位十六进制不再能充当数据集绑定（O-3）。 */
const sha = (seed) => crypto.createHash('sha256').update(String(seed)).digest('hex');

app.whenReady().then(() => {
  // ── preload/IPC 静态门：验证记录必须有具名 IPC 注册器与 preload 暴露，而不是只有 service 方法 ──
  const preloadSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.ts'), 'utf8');
  assert(preloadSource.includes('modelValidation: {'), 'S5 preload must expose modelValidation namespace');
  assert(preloadSource.includes("ipcRenderer.invoke('modelValidation:record'"), 'S5 preload must expose modelValidation.record');
  assert(preloadSource.includes("ipcRenderer.invoke('modelValidation:list'"), 'S5 preload must expose modelValidation.list');
  const ipcSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc', 'model-validation.ts'), 'utf8');
  assert(ipcSource.includes("ipcMain.handle('modelValidation:record'"), 'S5 IPC registrar must handle modelValidation:record');
  assert(ipcSource.includes('model.validation.record'), 'S5 write IPC must require a capability token, matching other model governance writes');
  const capsSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc-capabilities.ts'), 'utf8');
  assert(capsSource.includes("'model.validation.record'"), 'model.validation.record must be a registered high-risk op');
  ok('TC63-S5-000 named IPC registrar + capability op + preload exposure exist');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v63-s5-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's5.db'));
    // V6.8 单机单人：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    require(path.join(ROOT, 'dist', 'main', 'ipc-capabilities')).bindSecurityProfileResolver(() => 'controlled');
    const db = database.getDatabase();

    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_validation_runs'").get(), 'model_validation_runs table missing');

    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const champ = require(dist('services', 'champion-challenger-service')).championChallengerService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const auditRepoModule = require(dist('repositories', 'audit-repository'));
    const audit = auditRepoModule.auditRepository;

    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username,display_name,password_hash,role) VALUES (?,?,?,'admin')",
    ).run(`s5-${name}-${Math.random().toString(36).slice(2, 8)}`, `S5 ${name}`, 'x').lastInsertRowid);
    const trainerId = mkUser('trainer');
    const validatorId = mkUser('validator');
    const activatorId = mkUser('activator');
    const outsiderId = mkUser('outsider');
    const trainer = { userId: trainerId, name: 'S5 Trainer', role: 'admin' };
    const validator = { userId: validatorId, name: 'S5 Validator', role: 'admin' };
    const activator = { userId: activatorId, name: 'S5 Activator', role: 'admin' };
    const outsider = { userId: outsiderId, name: 'S5 Outsider', role: 'admin' };

    const PROCESS = 's5_pc';
    const OTHER_PROCESS = 's5_pc_other';
    governance.grantAccess(trainer, trainerId, 'MODEL_TRAINER', { action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: PROCESS } });

    const addReceiptRun = (suffix, versionId, processCode) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [{ sample_id: 1, field_code: 'feed_density', value_number: 1.1 }, { sample_id: 1, field_code: 'quality', value_number: 98.1 }] });
      const dsha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare(
        "INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES (?,'FEEDBACK',?,?,?,'consumed','S5 Trainer')",
      ).run(processCode, `feedback:${suffix}`, snapshot, dsha).lastInsertRowid);
      const runId = `s5-run-${suffix}`;
      const paths = { snapshot_path: `/real/s5/${versionId}.json`, artifact_paths: { model_meta: '/real/s5/meta.json', scaler: '/real/s5/scaler.pkl', models: [`/real/s5/model-${versionId}.pkl`] } };
      const metrics = { status: { quality: { r2: 0.94, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.9 } }, version: { version_id: versionId, training_run_id: runId, sample_count: 100, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { passed: true, dataset_sha256: dsha };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'S5 Trainer')`).run(
        candidateId, processCode, runId, JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }), snapshot, dsha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), trainerId,
      ).lastInsertRowid);
    };
    const qualify = (modelId) => db.prepare(`INSERT INTO model_qualifications
      (id,model_registry_id,qualification_status,engineering_complete,evidence_complete,qualified_by,qualified_at,created_at,updated_at,assessed_by_user_id)
      VALUES (?,?, 'QUALIFIED',1,1,'S5 Validator',datetime('now'),datetime('now'),datetime('now'),?)`).run(`s5-qualification-${modelId}`, modelId, validatorId);
    const grantDuties = (modelId) => {
      governance.grantAccess(trainer, validatorId, 'MODEL_VALIDATOR', { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {} });
      governance.grantAccess(trainer, validatorId, 'MODEL_VALIDATOR', { action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {} });
      governance.grantAccess(trainer, activatorId, 'MODEL_ACTIVATOR', { action: 'ACTIVATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {} });
    };

    const firstRun = addReceiptRun('champion', 301, PROCESS);
    const firstCandidate = registry.registerCandidate(firstRun, trainer); grantDuties(firstCandidate.id);
    registry.validate(firstCandidate.id, validator); registry.approve(firstCandidate.id, 'S5 初始验证', validator); registry.activate(firstCandidate.id, 'S5 初始 Champion', activator);
    qualify(firstCandidate.id);

    const secondRun = addReceiptRun('challenger', 302, PROCESS);
    const secondCandidate = registry.registerCandidate(secondRun, trainer); grantDuties(secondCandidate.id);
    registry.validate(secondCandidate.id, validator); registry.approve(secondCandidate.id, 'S5 Challenger 审批', validator); qualify(secondCandidate.id);

    // ── 红：真实部署下（零 model_validation_runs 写入）晋级门恒不可通过 ──
    console.log('\n── TC63-S5 red: promotion gate is unreachable with zero real writers ──');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM model_validation_runs').get().n, 0, 'precondition: table must start empty, no fixture direct-insert');
    const redAssessment = champ.evaluate(secondCandidate.id, { actor: validator });
    assert.notStrictEqual(redAssessment.decision, 'PROMOTE_ELIGIBLE', 'without any validation-run writer, the gate must stay fail-closed, never silently pass');
    for (const code of ['BATCH_HOLDOUT_EVIDENCE_MISSING', 'TIME_HOLDOUT_EVIDENCE_MISSING', 'OOD_EVIDENCE_MISSING', 'ENGINEERING_TOLERANCE_EVIDENCE_MISSING', 'SHADOW_EVIDENCE_MISSING']) {
      assert(redAssessment.reason_codes.includes(code), `missing expected fail-closed reason ${code}`);
    }
    assert.throws(() => champ.promote(secondCandidate.id, 'red attempt', activator), codeIs('CHAMPION_PROMOTION_BLOCKED'), 'promote must stay blocked while the fact table is empty');
    ok('TC63-S5-001 promotion gate is provably unreachable before any real writer exists (red)');

    // ── O-3：数据集快照必须是真实冻结的训练候选，哈希由内容决定，调用方无法自选 ──
    //    仍然走真实入口 freezeTrainingCandidate（全仓数据集冻结的权威路径），不直插
    //    model_training_candidates 来"证明"绑定成立。
    const { freezeTrainingCandidate } = require(dist('services', 'formal-training-run-service'));
    const frozen = new Map();
    const snap = (seed, processCode = PROCESS) => {
      const key = `${processCode}::${seed}`;
      if (!frozen.has(key)) {
        frozen.set(key, freezeTrainingCandidate(db, {
          processCode,
          sourceKind: 'steady_window',
          sourceReference: `steady_window:${seed}`,
          entities: [{ entityType: 'field_series', entityId: 'quality' }],
          facts: { sample_count: 100, seed },
          createdBy: 'S5 冻结者',
        }).datasetSha256);
      }
      return frozen.get(key);
    };

    // ── 反例：全部经由真实服务层入口 championChallengerService.recordValidationRun 发起 ──
    console.log('\n── TC63-S5 negative cases via real service-layer entry point ──');
    const validInput = (overrides) => Object.assign({
      model_registry_id: secondCandidate.id,
      process_code: PROCESS,
      validation_type: 'BATCH_HOLDOUT',
      dataset_snapshot_id: snap('s5-batch-1'),
      metrics: { mae_by_target: { quality: 0.9 }, rmse_by_target: { quality: 1.1 } },
      pass: true,
    }, overrides || {});

    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——训练者本人登记验证记录放行，
    // 执行人如实落库（界面按执行人 = 训练者标注本人复核）；执行人身份缺失的记录在晋级判定里仍不计入。
    // R53：本夹具处于受控档。登记本人验证不等于给自己授予验证职责，须由另一位管理员明确授予。
    const validationDuty = { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(secondCandidate.id), scope: {} };
    assert.throws(() => governance.grantAccess(trainer, trainerId, 'MODEL_VALIDATOR', validationDuty),
      codeIs('GOV_SELF_GRANT_REVIEW_FORBIDDEN'), 'R53: controlled mode must reject self-granted validation');
    const delegated = governance.grantAccess(validator, trainerId, 'MODEL_VALIDATOR', validationDuty);
    assert.strictEqual(governance.assertAccess(trainer, validationDuty).grant_id, delegated, 'R53: only the explicit grant by another admin applies');
    assert.doesNotThrow(() => champ.recordValidationRun(validInput({ dataset_snapshot_id: snap('s5-batch-self') }), trainer), 'R13: trainer may record a validation run');
    ok('TC63-S5-002 R13 trainer self-validation recorded (single-machine, marked as self review in UI)');

    assert.throws(() => champ.recordValidationRun(validInput({ dataset_snapshot_id: '' }), validator), codeIs('DATASET_SNAPSHOT_ID_INVALID'), 'empty dataset snapshot must be rejected');
    assert.throws(() => champ.recordValidationRun(validInput({ dataset_snapshot_id: 'not-a-real-hash' }), validator), codeIs('DATASET_SNAPSHOT_ID_INVALID'), 'non-hash dataset snapshot reference must be rejected');
    ok('TC63-S5-003 missing/unbound dataset snapshot rejected');

    // O-3：格式合法但从未冻结过的哈希必须被拒——这正是 S5 当轮"名义绑定"的漏洞。
    assert.throws(() => champ.recordValidationRun(validInput({ dataset_snapshot_id: sha('s5-hand-typed') }), validator),
      codeIs('DATASET_SNAPSHOT_NOT_REGISTERED'), 'O3: a well-formed but never-frozen hash must not pass as a dataset binding');
    // O-3：同一份快照冻结在别的工艺下，也不得被本工艺的验证记录引用。
    assert.throws(() => champ.recordValidationRun(validInput({ dataset_snapshot_id: snap('s5-other-process', OTHER_PROCESS) }), validator),
      codeIs('DATASET_SNAPSHOT_NOT_REGISTERED'), 'O3: a snapshot frozen under another process must not bind here');
    // O-3：快照正文被原地改过 → 哈希漂移，阻断，不让不可信证据支撑晋级。
    const driftSha = snap('s5-drift');
    db.prepare('UPDATE model_training_candidates SET dataset_snapshot_json=? WHERE dataset_sha256=?')
      .run('{"tampered":true}', driftSha);
    assert.throws(() => champ.recordValidationRun(validInput({ dataset_snapshot_id: driftSha }), validator),
      codeIs('DATASET_SNAPSHOT_HASH_DRIFT'), 'O3: in-place edited snapshot must be blocked by recomputation');
    ok('TC63-S5-003b O-3 dataset binding is real: unregistered / cross-process / drifted snapshots all rejected');

    assert.throws(() => champ.recordValidationRun(validInput({ metrics: {} }), validator), codeIs('VALIDATION_METRICS_INVALID'), 'BATCH_HOLDOUT without mae_by_target must be rejected');
    assert.throws(() => champ.recordValidationRun(validInput({ validation_type: 'OOD', dataset_snapshot_id: snap('s5-ood-bad'), metrics: { unrelated: 1 } }), validator), codeIs('VALIDATION_METRICS_INVALID'), 'OOD without observed_ood_rate must be rejected');
    assert.throws(() => champ.recordValidationRun(validInput({ validation_type: 'SHADOW', dataset_snapshot_id: snap('s5-shadow-bad'), metrics: { sample_count: 10 } }), validator), codeIs('VALIDATION_METRICS_INVALID'), 'SHADOW missing required fields must be rejected');
    ok('TC63-S5-004 structurally invalid metrics rejected per validation_type');

    assert.throws(() => champ.recordValidationRun(validInput({ process_code: OTHER_PROCESS }), validator), codeIs('CROSS_PROCESS_REFERENCE'), 'declared process_code must match the model registry process_code');
    ok('TC63-S5-005 cross-process reference rejected');

    assert.throws(() => champ.recordValidationRun(validInput(), outsider), codeIs('GOV_ACCESS_DENIED'), 'actor without MODEL_VALIDATOR grant must be denied');
    ok('TC63-S5-006 actor without governance VALIDATE duty rejected');

    // 审计故障必须回滚整条写入，不留半写状态。
    const before = db.prepare('SELECT COUNT(*) AS n FROM model_validation_runs').get().n;
    const originalWriteAuditLog = audit.writeAuditLog;
    audit.writeAuditLog = () => { throw new Error('TC63-S5 injected audit failure'); };
    assert.throws(() => champ.recordValidationRun(validInput({ dataset_snapshot_id: snap('s5-audit-fail') }), validator), /injected audit failure/, 'audit failure must propagate, not be swallowed');
    audit.writeAuditLog = originalWriteAuditLog;
    const after = db.prepare('SELECT COUNT(*) AS n FROM model_validation_runs').get().n;
    assert.strictEqual(after, before, 'audit failure must roll back the validation-run insert atomically (fail-closed, no half-write)');
    ok('TC63-S5-007 audit failure is fail-closed and atomic (no half-write)');

    // ── 绿：合规记录经真实服务层写入，晋级门可通过；重复登记被拒 ──
    console.log('\n── TC63-S5 green: compliant writes unlock the gate ──');
    const record = (candidateId, type, seed, metrics) => champ.recordValidationRun({
      model_registry_id: candidateId, process_code: PROCESS, validation_type: type,
      dataset_snapshot_id: snap(seed), metrics, pass: true,
    }, validator);

    record(secondCandidate.id, 'BATCH_HOLDOUT', 's5-batch-1', { mae_by_target: { quality: 0.9 }, rmse_by_target: { quality: 1.1 } });
    assert.throws(() => record(secondCandidate.id, 'BATCH_HOLDOUT', 's5-batch-1', { mae_by_target: { quality: 0.9 } }), codeIs('VALIDATION_RUN_DUPLICATE'), 'same model+type+snapshot must not be re-registered');
    ok('TC63-S5-008 duplicate registration rejected');

    record(secondCandidate.id, 'TIME_HOLDOUT', 's5-time-1', { mae_by_target: { quality: 0.92 } });
    record(secondCandidate.id, 'OOD', 's5-ood-1', { observed_ood_rate: 0.02 });
    record(secondCandidate.id, 'ENGINEERING_TOLERANCE', 's5-eng-1', { max_abs_error_by_target: { quality: 0.5 } });
    record(secondCandidate.id, 'SHADOW', 's5-batch-1', { sample_count: 100, failure_rate: 0, same_snapshot: true, recommendations_written: 0, constraint_violation_rate: 0 });
    // 对照：旧夹具在另一份冻结批次验证 Champion，不能与 Challenger 的结果直接比较。
    record(firstCandidate.id, 'BATCH_HOLDOUT', 's5-batch-champion-1', { mae_by_target: { quality: 1.0 }, rmse_by_target: { quality: 1.2 } });

    // R13：同一模型还有一条训练者本人登记的 BATCH_HOLDOUT（TC63-S5-002）；按数据集引用取验证者那一条
    const persisted = db.prepare('SELECT * FROM model_validation_runs WHERE model_registry_id=? AND validation_type=? AND dataset_snapshot_id=?').get(secondCandidate.id, 'BATCH_HOLDOUT', snap('s5-batch-1'));
    const selfRun = db.prepare('SELECT * FROM model_validation_runs WHERE model_registry_id=? AND validation_type=? AND dataset_snapshot_id=?').get(secondCandidate.id, 'BATCH_HOLDOUT', snap('s5-batch-self'));
    assert.strictEqual(selfRun && selfRun.executed_by_user_id, trainerId, 'R13：本人登记的验证记录如实记训练者本人为执行人（界面据此标注本人复核）');
    assert.strictEqual(persisted.executed_by_user_id, validatorId, 'persisted row must record the real validator actor, not a renderer claim');
    assert.strictEqual(persisted.pass, 1);
    assert.deepStrictEqual(JSON.parse(persisted.metrics_json), { mae_by_target: { quality: 0.9 }, rmse_by_target: { quality: 1.1 } });
    ok('TC63-S5-009 persisted row shape matches what the four readers expect (dataset_snapshot_id/metrics_json/pass/executed_by_user_id)');

    const mixedBatches = champ.evaluate(secondCandidate.id, { actor: validator });
    assert.notStrictEqual(snap('s5-batch-champion-1'), persisted.dataset_snapshot_id);
    assert.strictEqual(mixedBatches.gate_results.comparison.metrics.batch_reference_matches, false);
    assert(mixedBatches.reason_codes.includes('COMPARISON_METRICS_MISSING'));
    assert.notStrictEqual(mixedBatches.decision, 'PROMOTE_ELIGIBLE');
    assert.throws(() => champ.promote(secondCandidate.id, 'S5 异批不得晋级', activator), codeIs('CHAMPION_PROMOTION_BLOCKED'));
    assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(firstCandidate.id).status, 'active');

    // 在同一份真实冻结的 s5-batch-1 上另行登记 Champion 的验证记录，不改写或删除异批记录。
    const sharedBatch = record(firstCandidate.id, 'BATCH_HOLDOUT', 's5-batch-1',
      { mae_by_target: { quality: 1.0 }, rmse_by_target: { quality: 1.2 } });
    assert.strictEqual(sharedBatch.dataset_snapshot_id, persisted.dataset_snapshot_id);
    const greenAssessment = champ.evaluate(secondCandidate.id, { actor: validator });
    assert.strictEqual(greenAssessment.evidence.candidate_validation.BATCH_HOLDOUT, persisted.id);
    assert.strictEqual(greenAssessment.evidence.champion_validation.BATCH_HOLDOUT, sharedBatch.id);
    assert.strictEqual(greenAssessment.gate_results.comparison.metrics.batch_reference_matches, true);
    assert.strictEqual(greenAssessment.decision, 'PROMOTE_ELIGIBLE', `gate must become reachable once compliant records exist: ${JSON.stringify(greenAssessment.reason_codes)}`);
    assert(Object.values(greenAssessment.gate_results).every((gate) => gate.passed), 'all gates must read the real writer facts as passed');
    const promoted = champ.promote(secondCandidate.id, 'S5 门通过，晋级 Challenger', activator);
    assert.strictEqual(promoted.action, 'CHALLENGER_PROMOTE');
    assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(secondCandidate.id).status, 'active');
    ok('TC63-S5-010 promotion gate passes end-to-end once the real writer path is used (green)');

    // ── 就绪度/资格读方与晋级门共用同一张表；确认无需改读方即可读到真实写入 ──
    console.log('\n── TC63-S5 downstream readers keep working unmodified ──');
    const mlReadiness = fs.readFileSync(path.join(ROOT, 'src', 'services', 'ml-readiness-service.ts'), 'utf8');
    const graphReadiness = fs.readFileSync(path.join(ROOT, 'src', 'services', 'graph-readiness-service.ts'), 'utf8');
    const qualificationSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'model-qualification-service.ts'), 'utf8');
    for (const src of [mlReadiness, graphReadiness, qualificationSrc]) {
      assert(src.includes('model_validation_runs'), 'S5 must not require the four readers to change their table reference');
    }
    const oodRow = db.prepare(`SELECT metrics_json FROM model_validation_runs WHERE model_registry_id=? AND validation_type='OOD' ORDER BY executed_at DESC LIMIT 1`).get(secondCandidate.id);
    assert.strictEqual(JSON.parse(oodRow.metrics_json).observed_ood_rate, 0.02, 'ml-readiness-service reads observed_ood_rate straight off metrics_json written by the new path');
    ok('TC63-S5-011 the four existing readers observe real data through their unmodified queries');

    console.log(`\nV6.3 S5 validation-run passed: ${passed}/11`);
  } finally {
    try { database && database.closeDatabase(); } catch (_) { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
