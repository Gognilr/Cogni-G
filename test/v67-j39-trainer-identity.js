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

    // ── ② 缺陷的形状：训练者本人来验证，必须被挡下 ─────────────────────────
    // 旧实现拿注册人（乙）当训练者，比的是 乙≠甲 ⇒ 放行；真实情况是甲在验证自己训的模型。
    grant(registrar, trainerId, 'MODEL_VALIDATOR', 'VALIDATE', String(model.id));
    const selfValidate = caught(() => registry.validate(model.id, trainer));
    assert.ok(selfValidate && /训练者不得验证自己的模型/.test(selfValidate.message),
      '训练者本人验证必须被挡下（判据要比训练收据上的人，不是注册人），实际：'
      + (selfValidate ? selfValidate.message : '没有抛错 —— 模型被自己的训练者验证通过了'));
    passed += 1;

    // ── ③ 第三人验证：放行并真的改状态 ─────────────────────────────────────
    grant(registrar, validatorId, 'MODEL_VALIDATOR', 'VALIDATE', String(model.id));
    const validated = registry.validate(model.id, validator);
    assert.strictEqual(validated.status, 'validated', '第三人验证必须放行');
    assert.strictEqual(
      db.prepare('SELECT validated_by_user_id v FROM ml_model_registry WHERE id=?').get(model.id).v,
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
