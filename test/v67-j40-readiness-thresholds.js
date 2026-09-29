'use strict';
/**
 * V6.7 J40 · ML readiness 门槛必须能**在产品里**预声明并冻结，资格判定才走得动。
 *
 * 缺陷背景（2026-09-17 M8 装机实测）：资格判定只认服务端冻结配置
 * （`ml_readiness_configuration`，V6.5 S8 的规矩：阈值先声明、不可评价后补写），
 * 而 `src/` 下**没有任何地方写过这张表**——唯一写它的是 `src/tools/seed-factory`（演示语料生成器）。
 * 于是演示语料一切正常、真实客户环境永远停在
 * 「缺少与模型及工艺匹配的服务端冻结 ML readiness 配置」，M8（正式资格）100% 不可达。
 *
 * 判据守**能力**：
 *   ① 没冻结门槛时，资格评估必须如实报缺（不是静默当成 0 门槛放行）；
 *   ② 产品入口能把门槛冻结进表，且资格评估随即采信它；
 *   ③ 门槛不是想写就写：目标必须是该模型真在预测的目标、定门槛的人不得是训练发起人、要写依据；
 *   ④ 换门槛只能追加新版本，旧版本停用且两条都留痕。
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j40-'));
  let code = 0;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'j40.db'));
    // V6.8 单机单人（R16）：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    require(path.join(root, 'dist', 'main', 'ipc-capabilities')).bindSecurityProfileResolver(() => 'controlled');
    const db = database.getDatabase();
    const governance = require(dist('services', 'governance-service')).governanceService;
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const qualification = require(dist('services', 'model-qualification-service')).modelQualificationService;
    const readinessConfig = require(dist('services', 'ml-readiness-config-service')).mlReadinessConfigService;

    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,'x','admin')",
    ).run(name, name).lastInsertRowid);
    const trainerId = mkUser('j40-trainer');
    const validatorId = mkUser('j40-validator');
    const trainer = { userId: trainerId, name: 'j40-trainer', role: 'admin' };
    const validator = { userId: validatorId, name: 'j40-validator', role: 'admin' };

    const TARGETS = ['quality', 'yield'];
    const snapshot = JSON.stringify({ schema_version: 1, measurements: [
      { sample_id: 1, field_code: 'feed_density', value_number: 1.1 },
      { sample_id: 1, field_code: 'quality', value_number: 98.1 },
    ] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const candidateId = Number(db.prepare(
      'INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)'
      + " VALUES ('j40_pc','FEEDBACK','feedback:j40',?,?,'consumed','j40-trainer')",
    ).run(snapshot, sha).lastInsertRowid);
    const paths = { snapshot_path: '/real/ml/version_snapshots/501.json',
      artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/model-501.pkl'] } };
    const metrics = {
      status: Object.fromEntries(TARGETS.map(t => [t, { r2: 0.9, skill_score: 0.5, validation_available: true, validation_mode: 'group_batch' }])),
      version: { version_id: 501, training_run_id: 'j40-run', sample_count: 1, target_count: TARGETS.length,
        snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
    };
    const runId = Number(db.prepare(
      'INSERT INTO model_training_runs'
      + ' (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,'
      + '  training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)'
      + " VALUES (?,'j40_pc','LOCAL_TRAINING','j40-run',?,?,?,?,?,?,'validated',?,'j40-trainer')",
    ).run(
      candidateId,
      JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: TARGETS, model_type: 'xgboost' }),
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

    /** 资格评估的入参：证据索引一律用数据集哈希（产品模板现在就是这么预填的）。 */
    const assessInput = () => {
      const gate = { passed: true, evidence_reference: sha };
      return {
        actor_name: validator.name, actor_user_id: validator.userId, actor_role: 'admin',
        data_gate: gate, time_holdout: gate, batch_holdout: gate, ood: gate, engineering_tolerance: gate, shadow: gate,
        readiness_criteria: {
          min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1, min_operating_domains: 1,
          min_verified_labels_per_target: 1, engineering_tolerance_by_target: { quality: 1 }, max_ood_rate: 0.1,
        },
        readiness_evidence: {
          real_independent_production_data: true, independent_batch_count: 99, time_span_days: 99,
          raw_material_domain_count: 99, operating_domain_count: 99,
          verified_labels_by_target: { quality: 99, yield: 99 }, observed_ood_rate: 0,
        },
      };
    };

    let passed = 0;

    // ── ① 没冻结门槛 ⇒ 必须如实报缺，且绝不能被界面自报的 readiness_evidence 糊弄过去 ──
    const before = qualification.assess(model.id, assessInput());
    assert.ok(before.missing_evidence.some(x => /服务端冻结 ML readiness 配置/.test(x)),
      '没有冻结门槛时必须如实报缺，实际 missing=' + JSON.stringify(before.missing_evidence));
    assert.notStrictEqual(before.qualification_status, 'QUALIFIED',
      '界面自报的 readiness_evidence 不得让模型取得资格——那正是"伪造 Qualified"');
    passed += 1;

    // ── ② 产品入口能冻结门槛，且资格评估随即采信 ─────────────────────────────
    const frozen = readinessConfig.freeze(model.id, {
      reason: 'J40 门：首批正式模型按三批次/14 天口径预声明',
      target_fields: TARGETS,
      min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 1, max_ood_rate: 0.1,
      engineering_tolerance_by_target: { quality: 0.5, yield: 0.8 },
    }, validator);
    assert.strictEqual(frozen.model_registry_id, model.id);
    assert.deepStrictEqual(frozen.thresholds.target_fields, TARGETS);
    const row = db.prepare('SELECT COUNT(*) n FROM ml_readiness_configuration WHERE model_registry_id=? AND active=1').get(model.id);
    assert.strictEqual(row.n, 1, '冻结后必须**真的落行**，不是只返回一个对象');
    passed += 1;

    const afterFreeze = qualification.assess(model.id, assessInput());
    assert.ok(!afterFreeze.missing_evidence.some(x => /服务端冻结 ML readiness 配置/.test(x)),
      '冻结之后不得再报"缺少冻结配置"，实际 missing=' + JSON.stringify(afterFreeze.missing_evidence));
    // 真实事实仍然不足（这个夹具库里没有生产批次），所以状态照样不是 QUALIFIED——这才是诚实的。
    assert.ok(afterFreeze.missing_evidence.length > 0, '库里没有生产批次事实时仍须报缺');
    passed += 1;

    // ── ③ 门槛不是想写就写 ───────────────────────────────────────────────────
    const wrongTarget = caught(() => readinessConfig.freeze(model.id, {
      reason: '给模型没有的目标定门槛', target_fields: ['not_a_target'],
      min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 1, max_ood_rate: 0.1,
      engineering_tolerance_by_target: { not_a_target: 1 },
    }, validator));
    assert.ok(wrongTarget && /不在该模型的训练目标里/.test(wrongTarget.message),
      '给模型不预测的目标定门槛必须被拒（否则门槛是空的），实际：' + (wrongTarget ? wrongTarget.message : '没有抛错'));
    passed += 1;

    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——训练者本人定门槛不再拒绝。
    // 这里只验「本人定门槛不被挡」；冻结的正式用例在下方由原定门槛人完成，互不影响版本序列。
    const selfFreezeErr = caught(() => readinessConfig.freeze(model.id, {
      reason: '训练者自己定门槛（R13 单机）', target_fields: TARGETS,
      min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 1, max_ood_rate: 0.1,
      engineering_tolerance_by_target: { quality: 1, yield: 1 },
    }, trainer));
    assert.ok(!selfFreezeErr || !/不得为自己的模型预声明门槛/.test(selfFreezeErr.message),
      'R13：训练者本人定门槛不得再被职责分离挡下，实际：' + (selfFreezeErr ? selfFreezeErr.message : '已冻结'));
    passed += 1;

    const noReason = caught(() => readinessConfig.freeze(model.id, {
      reason: '   ', target_fields: TARGETS,
      min_effective_samples: 1, min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 1, max_ood_rate: 0.1,
      engineering_tolerance_by_target: { quality: 1, yield: 1 },
    }, validator));
    assert.ok(noReason && /必须写明这组门槛的依据/.test(noReason.message),
      '门槛必须带依据（写进审计），实际：' + (noReason ? noReason.message : '没有抛错'));
    passed += 1;

    // ── ④ 换门槛 = 追加新版本，旧版本停用，两条都留痕 ────────────────────────
    const second = readinessConfig.freeze(model.id, {
      reason: '首月运行后收紧 OOD 上限', target_fields: TARGETS,
      min_effective_samples: 1, min_independent_batches: 2, min_time_span_days: 2, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 2, max_ood_rate: 0.05,
      engineering_tolerance_by_target: { quality: 0.4, yield: 0.7 },
    }, validator);
    assert.notStrictEqual(second.id, frozen.id, '换门槛必须是新版本，不是就地改写');
    const rows = db.prepare('SELECT id,active FROM ml_readiness_configuration WHERE model_registry_id=? ORDER BY id').all(model.id);
    assert.strictEqual(rows.length, 2, '旧版本必须留在表里可追溯');
    assert.strictEqual(rows.find(r => r.id === frozen.id).active, 0, '旧版本必须停用');
    assert.strictEqual(rows.find(r => r.id === second.id).active, 1, '新版本必须生效');
    const audits = db.prepare("SELECT action_code FROM audit_logs WHERE action_code LIKE 'ML_READINESS_THRESHOLDS_%'").all()
      .map(r => r.action_code);
    assert.ok(audits.includes('ML_READINESS_THRESHOLDS_FROZEN') && audits.includes('ML_READINESS_THRESHOLDS_SUPERSEDED'),
      '冻结与取代都要入审计，实际：' + JSON.stringify(audits));
    passed += 1;

    // ── ⑤ 入口必须真的桥到渲染层（服务在、界面够不着 = 这次缺陷的原形）────────
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const monitor = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    assert.ok(preload.includes("ipcRenderer.invoke('modelQualification:freezeThresholds'"),
      'preload 必须桥出冻结门槛通道');
    assert.ok(monitor.includes('window.api.modelQualification.freezeThresholds'),
      '渲染层必须真的调用它（桥搭好没人走等于没搭）');
    assert.ok(monitor.includes("gwAction('ml.freezeThresholds'") && monitor.includes("'ml.freezeThresholds':"),
      '模型门面板必须给出「预声明门槛」按钮并注册 action');
    passed += 1;

    // ── ⑥ Z1 ㊿：通道层必须把区间覆盖率下限原样送到服务端 ─────────────────────────
    // 此前通道 schema 没有这一项，zod 默认剥掉未知键——服务层测试（上面 ①–④）直接调服务，看不见这层丢值；
    // 而生产模式下服务端要求 model_qualification 必须带它，于是门槛在装机上恒冻不了。这里走真实 IPC handler。
    const { ipcMain } = require('electron');
    const context = require(dist('main', 'ipc-context'));
    const capabilityManager = require(dist('main', 'ipc-capabilities')).capabilityManager;
    const handlers = new Map();
    const originalHandle = ipcMain.handle;
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    try { require(dist('main', 'ipc', 'model-qualification')).registerModelQualificationHandlers(context.createIpcContext()); }
    finally { ipcMain.handle = originalHandle; }
    context.setCurrentUser({ id: validatorId, username: 'j40-validator', display_name: 'j40-validator', role: 'admin' });
    const token = capabilityManager.issue('model.qualification.assess', validatorId);
    const viaIpc = handlers.get('modelQualification:freezeThresholds')({}, {
      modelId: model.id, capabilityToken: token, reason: '经通道冻结，带区间覆盖率下限', target_fields: TARGETS,
      min_effective_samples: 1, min_independent_batches: 2, min_time_span_days: 2, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 2, max_ood_rate: 0.05,
      engineering_tolerance_by_target: { quality: 0.4, yield: 0.7 }, min_interval_coverage: 0.8,
    });
    assert.ok(viaIpc && viaIpc.ok, '经通道冻结失败：' + JSON.stringify(viaIpc));
    const stored = JSON.parse(db.prepare('SELECT thresholds_json FROM ml_readiness_configuration WHERE model_registry_id=? AND active=1').get(model.id).thresholds_json);
    assert.strictEqual(stored.min_interval_coverage, 0.8, '区间覆盖率下限必须经通道送达并冻结，实际：' + JSON.stringify(stored.min_interval_coverage));
    passed += 1;

    console.log('v67-j40-readiness-thresholds: ' + passed + '/9 passed');
  } catch (e) {
    console.error((e && e.stack) || e);
    code = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(code);
  }
});
