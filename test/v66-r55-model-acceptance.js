'use strict';

/*
 * V6.6 R55 · TC66-R55-BOOST-EARLYSTOP（验收口径这一半）。
 *
 * 判据：**模型必须打败均值基线（R² > 0）才允许上线**。R² ≤ 0 意味着预测不如
 * "永远预测训练集均值"，这种模型不该进部署。
 *
 * 训练侧只负责**计算与公布**（`metrics[target].acceptance`，由
 * test/v66-r55-boost-earlystop.py 的 S6/S7 守）；**阻断落在这里**——注册 / 验证 /
 * 审批 / 激活才是"上线"这个动作本身，`model-registry-service.verifyRun()` 是它们
 * 四个共用的证据核验入口。
 *
 * 🔴 本门要防的误读：早停选对了轮数**不等于**模型可用了。R54/R55 实测的语料
 * 信噪比本来就低，修完早停 R² 也可能只从负数变成略正——那是数据的问题不是算法的
 * 问题。所以这条判据**完全不看轮数怎么选**，只看结论。
 *
 * 反例：把 verifyRun 里的 `r2 > 0` 判据删掉或改成恒真 → S2/S3/S4 转红。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v66-r55-'));
  let database;
  let passed = 0;
  const tc = (id, description, fn) => {
    fn();
    passed += 1;
    console.log(`${id} PASS ${description}`);
  };
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'r55.db'));
    const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const ipcContext = require(dist('main', 'ipc-context'));

    const adminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('r55-admin', 'R55 Admin', 'x', 'admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'R55 Admin', role: 'admin' };
    governance.grantAccess(actor, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'r55_pc' },
    });
    ipcContext.setCurrentUser({ id: adminId, username: 'r55-admin', display_name: 'R55 Admin', role: 'admin' });

    /** 造一份除 R² 外一切合规的训练证据；r2 是唯一变量。 */
    const addReceiptRun = (suffix, versionId, r2) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [{ sample_id: 1, field_code: 'feed_density', value_number: 1.1 }, { sample_id: 1, field_code: 'quality', value_number: 98.1 }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('r55_pc','FEEDBACK',?,?,?,'consumed','R55 Admin')").run(`feedback:${suffix}`, snapshot, sha).lastInsertRowid);
      const runId = `r55-training-${suffix}`;
      const paths = { snapshot_path: `/real/ml/version_snapshots/${versionId}.json`, artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: [`/real/ml/model-${versionId}.pkl`] } };
      const metrics = {
        status: {
          quality: {
            r2,
            mae: 8.5961,
            // 训练侧公布的验收口径（Python 侧 S6/S7 守它的计算），这里守它的执行。
            acceptance: {
              criterion: 'beats_mean_baseline', rule: 'cv_r2 > 0', r2,
              passed: r2 > 0, blocking: true,
              reason_code: r2 > 0 ? null : 'MODEL_LOSES_TO_MEAN_BASELINE',
            },
            boost_rounds: { status: 'selected', selected: 36, source: 'cv_fold_early_stopping_median' },
          },
        },
        version: { version_id: versionId, training_run_id: runId, sample_count: 160, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
      };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (?,'r55_pc','LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'R55 Admin')`).run(
        candidateId, runId, JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality'], model_type: 'xgboost' }), snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), adminId,
      ).lastInsertRowid);
    };

    tc('TC66-R55-S1', '护栏：胜过均值基线的模型仍然照常注册（判据不是把所有人一起拦掉）', () => {
      const good = registry.registerCandidate(addReceiptRun('good', 201, 0.9558), actor);
      assert.strictEqual(good.status, 'candidate');
    });

    tc('TC66-R55-S2', 'R² 为负（输给均值基线）的训练证据禁止注册上线', () => {
      // -0.1697 是 R54 实测的固定 200 轮低信噪比语料真值。
      const runId = addReceiptRun('negative', 202, -0.1697);
      assert.throws(() => registry.registerCandidate(runId, actor),
        /均值基线|R²\s*>\s*0/, 'R² 为负的模型必须在注册这一步就被阻断');
    });

    tc('TC66-R55-S3', 'R² 恰为 0（与均值基线打平）同样不得上线：判据是严格大于', () => {
      const runId = addReceiptRun('tie', 203, 0);
      assert.throws(() => registry.registerCandidate(runId, actor), /均值基线|R²\s*>\s*0/);
    });

    tc('TC66-R55-S4', '阻断覆盖注册之后的每一步：验证 / 审批 / 激活共用同一个证据核验入口', () => {
      const runId = addReceiptRun('drift', 204, 0.42);
      const model = registry.registerCandidate(runId, actor);
      // 注册后指标被改成负 R²（例如重训后回填）：后续晋级必须整条拦掉，
      // 而不是"注册时看过就永远算数"。
      const row = db.prepare('SELECT training_metrics_json FROM model_training_runs WHERE id=?').get(runId);
      const metrics = JSON.parse(row.training_metrics_json);
      metrics.status.quality.r2 = -0.05;
      metrics.status.quality.acceptance.passed = false;
      metrics.status.quality.acceptance.reason_code = 'MODEL_LOSES_TO_MEAN_BASELINE';
      db.prepare('UPDATE model_training_runs SET training_metrics_json=? WHERE id=?').run(JSON.stringify(metrics), runId);
      assert.throws(() => registry.verifyRegisteredModel(model.id), /均值基线|R²\s*>\s*0/,
        '晋级 / 模型卡 / 发布结论共用的核验入口必须同样拦住');
    });

    tc('TC66-R55-S5', '缺 R² 与 R² 不达标是两条不同的阻断原因，不得混成一个', () => {
      const runId = addReceiptRun('missing', 205, 0.7);
      const row = db.prepare('SELECT training_metrics_json FROM model_training_runs WHERE id=?').get(runId);
      const metrics = JSON.parse(row.training_metrics_json);
      delete metrics.status.quality.r2;
      db.prepare('UPDATE model_training_runs SET training_metrics_json=? WHERE id=?').run(JSON.stringify(metrics), runId);
      assert.throws(() => registry.registerCandidate(runId, actor), /有限\s*R²\s*指标/,
        '缺指标必须报"缺可验证指标"，不能报成"没打赢基线"');
    });

    console.log(`TC66-R55-BOOST-EARLYSTOP(acceptance) ${passed}/5 passed`);
    if (passed !== 5) throw new Error(`期望 5 项，实到 ${passed}`);
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
