'use strict';
/**
 * V6.7 J39 · 职责分离必须比**训练收据上记着的那个人**，缺身份时 fail-closed。
 *
 * 缺陷背景（2026-09-17 装机复验探到）：数据接入两条入池路径开收据时写死「系统」、
 * 不传 actorUserId ⇒ `model_training_runs.created_by_user_id` 恒为 NULL。
 * 而 `trainerUserId()` 在拿不到它时**回退到注册人**——判据于是换了个对象还继续放行：
 *   · 甲训练、乙注册、乙验证 → 回退后比 乙≠乙 ⇒ 挡下（看着像在工作）；
 *   · 甲训练、乙注册、**甲**验证 → 回退后比 乙≠甲 ⇒ **放行**，
 *     而真实情况正是训练者在验证自己的模型——这条才是缺陷的形状。
 *
 * 判据守**能力**：三种身份组合各验一次，外加"收据没记人时必须 fail-closed 且说清下一步"。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

/** 显式捕获：assert.throws 的 message 参数会在正则不匹配时顶掉真实错误（J38 踩过）。 */
function caught(fn) { try { fn(); return null; } catch (e) { return e; } }

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j39-'));
  let code = 0;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'j39.db'));
    const db = database.getDatabase();
    const governance = require(dist('services', 'governance-service')).governanceService;
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;

    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,'x','admin')",
    ).run(name, name).lastInsertRowid);
    const trainerId = mkUser('j39-trainer');
    const registrarId = mkUser('j39-registrar');
    const validatorId = mkUser('j39-validator');
    const trainer = { userId: trainerId, name: 'j39-trainer', role: 'admin' };
    const registrar = { userId: registrarId, name: 'j39-registrar', role: 'admin' };
    const validator = { userId: validatorId, name: 'j39-validator', role: 'admin' };

    /** 造一份可注册的训练收据；byUserId=null 模拟 J39 之前"发起人没记下来"的收据。 */
    const makeRun = (suffix, processCode, byUserId, byName, versionId) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [
        { sample_id: 1, field_code: 'feed_density', value_number: 1.1 },
        { sample_id: 1, field_code: 'quality', value_number: 98.1 },
      ] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare(
        'INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)'
        + " VALUES (?,'FEEDBACK',?,?,?,'consumed',?)",
      ).run(processCode, 'feedback:' + suffix, snapshot, sha, byName).lastInsertRowid);
      const runId = 'j39-training-' + suffix;
      const paths = {
        snapshot_path: '/real/ml/version_snapshots/' + suffix + '.json',
        artifact_paths: {
          model_meta: '/real/ml/model_meta.json',
          scaler: '/real/ml/scaler.pkl',
          models: ['/real/ml/model-' + suffix + '.pkl'],
        },
      };
      const metrics = {
        status: { quality: { r2: 0.91, skill_score: 0.62, validation_available: true, validation_mode: 'group_batch' } },
        version: {
          version_id: versionId, training_run_id: runId, sample_count: 1, target_count: 1,
          snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths,
        },
      };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      return Number(db.prepare(
        'INSERT INTO model_training_runs'
        + ' (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,'
        + '  training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)'
        + " VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,?)",
      ).run(
        candidateId, processCode, runId,
        JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }),
        snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), byUserId, byName,
      ).lastInsertRowid);
    };

    /** 走产品自己的授权路径：作用域由主进程反查，resource_id 用真实形态。 */
    const grant = (grantor, granteeId, duty, action, resourceId) => {
      const scope = governance.resolveResourceScope('MODEL_VALIDATION', resourceId);
      governance.grantAccess(grantor, granteeId, duty, {
        action, resource_type: 'MODEL_VALIDATION', resource_id: resourceId, scope,
      });
    };

    let passed = 0;

    // ── ① 具名发起人的收据：甲训练、乙注册 ─────────────────────────────────
    const namedRun = makeRun('named', 'j39_pc', trainerId, 'j39-trainer', 401);
    grant(trainer, registrarId, 'MODEL_TRAINER', 'CREATE', 'training:' + namedRun);
    const model = registry.registerCandidate(namedRun, registrar);
    assert.strictEqual(model.status, 'candidate');
    assert.strictEqual(model.created_by_user_id, registrarId, '注册人是乙');
    passed += 1;

    // ── ② 训练者本人来验证 ─────────────────────────────────────────────────
    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——本人验证放行，
    // 但必须**如实记成本人复核**。判据仍要比训练收据上的人（甲），不是注册人（乙）：
    // 旧缺陷那样拿注册人当训练者，甲验证时就会被记成「独立复核」——这正是本条要守的。
    const auditOf = (code, id) => {
      const row = db.prepare('SELECT detail_json FROM audit_logs WHERE action_code=? AND CAST(action_target_id AS TEXT)=? ORDER BY id DESC LIMIT 1').get(code, String(id));
      return row ? JSON.parse(row.detail_json || '{}') : null;
    };
    grant(registrar, trainerId, 'MODEL_VALIDATOR', 'VALIDATE', String(model.id));
    const selfValidated = registry.validate(model.id, trainer);
    assert.strictEqual(selfValidated.status, 'validated', 'R13：训练者本人验证须放行');
    assert.strictEqual((auditOf('ML_MODEL_VALIDATED', model.id) || {}).review_independence, 'SELF_REVIEW',
      '训练者本人验证必须记成本人复核（判据要比训练收据上的人，不是注册人）');
    const listed = registry.list('j39_pc').find(row => row.id === model.id);
    assert.ok(listed && Array.isArray(listed.self_review_steps) && listed.self_review_steps.includes('validate'),
      '注册表清单必须标出「验证」是本人复核，界面据此标注');
    passed += 1;

    // ── ③ 第三人验证：放行、记成独立复核、验证人落库 ───────────────────────
    const namedRun2 = makeRun('named2', 'j39_pc', trainerId, 'j39-trainer', 403);
    grant(trainer, registrarId, 'MODEL_TRAINER', 'CREATE', 'training:' + namedRun2);
    const model2 = registry.registerCandidate(namedRun2, registrar);
    grant(registrar, validatorId, 'MODEL_VALIDATOR', 'VALIDATE', String(model2.id));
    const validated = registry.validate(model2.id, validator);
    assert.strictEqual((auditOf('ML_MODEL_VALIDATED', model2.id) || {}).review_independence, 'INDEPENDENT', '第三人验证记成独立复核');
    assert.strictEqual(validated.status, 'validated', '第三人验证必须放行');
    assert.strictEqual(
      db.prepare('SELECT validated_by_user_id v FROM ml_model_registry WHERE id=?').get(model2.id).v,
      validatorId, '验证人要落库，事后可查');
    passed += 1;

    // ── ④ 收据没记发起人：fail-closed，且把下一步说清楚 ─────────────────────
    const anonRun = makeRun('anon', 'j39_pc2', null, '系统', 402);
    grant(trainer, registrarId, 'MODEL_TRAINER', 'CREATE', 'training:' + anonRun);
    const anonModel = registry.registerCandidate(anonRun, registrar);
    grant(registrar, validatorId, 'MODEL_VALIDATOR', 'VALIDATE', String(anonModel.id));
    const anonValidate = caught(() => registry.validate(anonModel.id, validator));
    assert.ok(anonValidate && /没有记录发起人/.test(anonValidate.message),
      '收据没记发起人时必须 fail-closed（不得拿注册人顶替），实际：'
      + (anonValidate ? anonValidate.message : '没有抛错 —— 身份不明照样晋级'));
    assert.ok(/重新发起一次训练/.test(anonValidate.message),
      '阻断信息必须说清下一步怎么办，实际：' + anonValidate.message);
    assert.strictEqual(anonValidate.errorCode, 'GOV_TRAINER_IDENTITY_REQUIRED', '原因码要稳定可查');
    passed += 1;

    // ── ⑤ 阻断不是"看着像"：状态一点没动 ───────────────────────────────────
    assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(anonModel.id).status,
      'candidate', '被阻断的模型不得留下任何状态变化');
    passed += 1;

    // ── ⑥ 身份必须由**主进程**注入，渲染层自报不算数 ──────────────────────
    // 这一条服务层测不到：服务层只看到传进来的 actor，看不见它是谁给的。
    const ipcSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'historian.ts'), 'utf8');
    const commitAt = ipcSrc.indexOf("ipcMain.handle('historian:commitLabelPairing'");
    assert.ok(commitAt > 0, '化验配对提交入口必须在');
    const commitBody = ipcSrc.slice(commitAt, commitAt + 1600);
    assert.ok(commitBody.includes('_ctx.currentUser()'),
      '化验配对提交必须从主进程 currentUser 取发起人——渲染层自报等于自选身份');
    assert.ok(commitBody.includes('actor: { userId: cu?.id'),
      '取到的用户必须真的作为 actor 传进服务层，否则取了也白取');
    assert.ok(!commitBody.includes("operator_name: '系统'"),
      '审计也不得再记「系统」：这条操作是有人点出来的');
    passed += 1;

    // ── ⑦ 稳态窗入池那条同样要把 IPC 注入的 operatorUserId 往下传 ───────────
    const histSrc = fs.readFileSync(path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
    assert.ok(histSrc.includes('actorUserId: extra?.operatorUserId'),
      'confirmWindows 必须把 IPC 注入的 operatorUserId 传给训练收据'
      + '（IPC 早就注入了，服务层不传等于没注入）');
    passed += 1;

    console.log('v67-j39-trainer-identity: ' + passed + '/7 passed');
  } catch (e) {
    console.error((e && e.stack) || e);
    code = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(code);   // Electron 退出时机不可靠，硬落退出码
  }
});
