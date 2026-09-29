'use strict';
/**
 * V6.7 J38 · **按产品自己的授权路径**授权，然后注册候选模型，注册表必须真的落行。
 *
 * 为什么要单独一道运行时门：既有的注册门（v57-m3 / v60-k2 / v66-r55）都用
 * `grantAccess(..., { resource_id: '*', scope: { process_code } })` 直接喂授权——
 * 那是**产品的授权入口产不出的形状**：真实入口（governance:grantDuty）先用
 * `resolveResourceScope(resourceType, resourceId)` 反查作用域，再落授权行。
 * 于是「注册要的那条权限在产品里根本授不出去」这件事，门一直看不见：
 * 2026-09-17 装机复验里，管理员照着界面提示填 training:9，产品回的是「模型不存在」。
 *
 * 本门一律走 resolveResourceScope + grantAccess（resource_id 用真实形态，不用 '*'，
 * scope 不自带），再调 registerCandidate，判据是 `ml_model_registry` 真的多一行。
 */
const assert = require('assert');

/** 捕获并返回错误。assert.throws 的 message 参数在正则不匹配时会顶掉真实错误——
 *  "夹具坏了"与"门没生效"会长得一模一样（J38 建门时实际绕了一圈），所以断言必须带现场。 */
function caught(fn) { try { fn(); return null; } catch (e) { return e; } }
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j38-'));
  let code = 0;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'j38.db'));
    // V6.8 单机单人（R16）：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    require(path.join(root, 'dist', 'main', 'ipc-capabilities')).bindSecurityProfileResolver(() => 'controlled');
    const db = database.getDatabase();
    const governance = require(dist('services', 'governance-service')).governanceService;
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;

    const adminId = Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES ('j38-admin','J38 Admin','x','admin')",
    ).run().lastInsertRowid);
    const admin = { userId: adminId, name: 'J38 Admin', role: 'admin' };

    /** 造一份**可注册**的训练收据（形状与产品一致，J34/J35/J36 之后的那个形状）。 */
    const makeRun = (suffix, processCode, versionId) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [
        { sample_id: 1, field_code: 'feed_density', value_number: 1.1 },
        { sample_id: 1, field_code: 'quality', value_number: 98.1 },
      ] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare(
        `INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)
         VALUES (?,'FEEDBACK',?,?,?,'consumed','J38 Admin')`).run(processCode, `feedback:${suffix}`, snapshot, sha).lastInsertRowid);
      const runId = `j38-training-${suffix}`;
      const paths = { snapshot_path: `/real/ml/version_snapshots/${suffix}.json`,
        artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: [`/real/ml/model-${suffix}.pkl`] } };
      const metrics = { status: { quality: { r2: 0.91, skill_score: 0.62, skill_score_per_fold: [0.6, 0.64], validation_available: true, validation_mode: 'group_batch' } },
        version: { version_id: versionId, training_run_id: runId, sample_count: 1, target_count: 1,
          snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,
         training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'J38 Admin')`).run(
        candidateId, processCode, runId,
        JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }),
        snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), adminId,
      ).lastInsertRowid);
    };

    const runId = makeRun('one', 'j38_pc', 101);
    const otherRunId = makeRun('two', 'j38_other_pc', 102);
    let passed = 0;

    // ① 没有授权时必须挡下——后面那条"授权后能注册"才有意义
    const denied = caught(() => registry.registerCandidate(runId, admin));
    // Z1 ㊿：拒绝原因改为指名职责与去处；判据仍是「被业务授权断言挡下」
    assert.ok(denied && /还没有「模型训练员」业务职责/.test(denied.message) && /系统设置 → 用户管理 → 业务职责/.test(denied.message),
      '未授权时注册必须被这条业务授权断言挡下，实际：' + (denied ? denied.message : '没有抛错'));
    passed += 1;

    // ② 产品的授权路径：作用域由 resolveResourceScope 反查，resource_id 用真实形态
    const scope = governance.resolveResourceScope('MODEL_VALIDATION', `training:${runId}`);
    assert.strictEqual(scope.process_code, 'j38_pc',
      'training:<收据 id> 必须反查到该收据的工艺作用域——反查不到就等于这条权限授不出去');
    passed += 1;

    governance.grantAccess(admin, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: `training:${runId}`, scope,
    });
    passed += 1;

    // ③ 判据：注册表真的落行
    const before = db.prepare('SELECT COUNT(*) n FROM ml_model_registry').get().n;
    const model = registry.registerCandidate(runId, admin);
    const after = db.prepare('SELECT COUNT(*) n FROM ml_model_registry').get().n;
    assert.strictEqual(after, before + 1, '注册成功的判据是 ml_model_registry 真的落行，不是"没报错"');
    assert.strictEqual(model.status, 'candidate');
    assert.strictEqual(model.training_run_evidence_id, runId);
    passed += 1;

    // ④ 授权只对那一份收据有效：另一份收据（另一个工艺）仍然被挡
    const spill = caught(() => registry.registerCandidate(otherRunId, admin));
    assert.ok(spill && /还没有「模型训练员」业务职责/.test(spill.message),
      '按 training:<id> 授出去的权限不得外溢到别的训练收据，实际：' + (spill ? spill.message : '没有抛错'));
    passed += 1;

    // ⑤ 不存在的收据不得解析出作用域（fail-closed，不许凭空给一个空作用域）
    const ghost = caught(() => governance.resolveResourceScope('MODEL_VALIDATION', 'training:999999'));
    assert.ok(ghost && /训练收据不存在/.test(ghost.message),
      '不存在的训练收据必须 fail-closed，实际：' + (ghost ? ghost.message : '没有抛错'));
    const malformed = caught(() => governance.resolveResourceScope('MODEL_VALIDATION', 'training:abc'));
    assert.ok(malformed && /只接受两种形态/.test(malformed.message),
      '非法标识必须 fail-closed 并说明接受哪两种形态，实际：' + (malformed ? malformed.message : '没有抛错'));
    passed += 1;

    // ⑥ 重复授予要说人话，不能把 SQLite 的唯一索引原话甩给使用者（装机实测原话：
    //    「业务职责授权失败：UNIQUE constraint failed: index 'ux_governance_acl_active'」）
    const dup = caught(() => governance.grantAccess(admin, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: `training:${runId}`, scope,
    }));
    assert.ok(dup && /已经有这条业务职责授权/.test(dup.message) && !/UNIQUE constraint/.test(dup.message),
      '重复授予必须给人话提示、且不得漏出数据库原话，实际：' + (dup ? dup.message : '没有抛错'));
    passed += 1;

    console.log(`v67-j38-grant-then-register: ${passed}/7 passed`);
  } catch (e) {
    console.error(e && e.stack || e);
    code = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    // Electron 的退出时机不可靠：硬落退出码。
    app.exit(code);
  }
});
