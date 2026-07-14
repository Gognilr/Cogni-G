'use strict';

/* V5.7 M1：真实 SQLite + IPC，数据集验证只能形成验证收据，不能伪造模型版本。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-m1-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    app.setPath('userData', userData);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(userData, 'm1.db'));
    const db = database.getDatabase();
    const userId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('m1-owner', 'M1 Owner', 'x', 'operator')").run().lastInsertRowid);
    const experimentId = Number(db.prepare("INSERT INTO experiment_records (code, title, process_code, status, owner_user_id, owner_name) VALUES ('M1-EXP', 'M1 experiment', 'M1', 'completed', ?, 'M1 Owner')").run(userId).lastInsertRowid);
    const candidateId = Number(db.prepare("INSERT INTO experiment_feedback_candidates (experiment_id, candidate_type, status, reason, created_by_name, training_eligible) VALUES (?, 'model_calibration_candidate', 'confirmed', 'M1', 'M1 Owner', 1)").run(experimentId).lastInsertRowid);
    const snapshot = JSON.stringify({ schema_version: 1, experiment_id: experimentId, measurements: [{ id: 1, field_code: 'yield', value_number: 97.2 }] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const stagingId = Number(db.prepare("INSERT INTO training_staging_items (candidate_id, experiment_id, process_code, dataset_snapshot_json, dataset_sha256, created_by_name) VALUES (?, ?, 'M1', ?, ?, 'M1 Owner')").run(candidateId, experimentId, snapshot, sha).lastInsertRowid);
    const jobId = Number(db.prepare("INSERT INTO experiment_training_jobs (staging_item_id, process_code, dataset_snapshot_json, dataset_sha256, created_by_name) VALUES (?, 'M1', ?, ?, 'M1 Owner')").run(stagingId, snapshot, sha).lastInsertRowid);

    const context = require(dist('main', 'ipc-context'));
    context.setCurrentUser({ id: userId, username: 'm1-owner', display_name: 'M1 Owner', role: 'operator' });
    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
    const capability = require(dist('main', 'ipc-capabilities')).capabilityManager;
    replace(capability, 'verify', () => undefined);
    require(dist('main', 'ipc', 'experiment')).registerExperimentHandlers(context.createIpcContext());
    const validate = handlers.get('experiment:validateTrainingJob');
    assert(validate, '必须注册 validateTrainingJob IPC');

    const first = await validate({}, jobId, 'test-token');
    assert.strictEqual(first.ok, true, first.message || '验证 IPC 应成功');
    assert.strictEqual(first.data.status, 'validated', 'validated 仅表示数据集已验证');
    assert.strictEqual(first.data.model_version, null, '数据集验证不得生成 model_version');
    const receipt = JSON.parse(first.data.validation_json);
    assert.deepStrictEqual({
      receipt_type: receipt.receipt_type, passed: receipt.passed, training_started: receipt.training_started, model_artifact: receipt.model_artifact,
    }, { receipt_type: 'dataset_validation', passed: true, training_started: false, model_artifact: null }, '必须保存不可误读为训练完成的验证收据');
    assert.strictEqual(receipt.dataset_sha256, sha, '验证收据必须保留冻结数据集 Hash');
    assert.strictEqual(receipt.measurement_count, 1, '验证收据必须留存样本数');
    const stored = db.prepare('SELECT status, model_version, validation_json, started_at, finished_at FROM experiment_training_jobs WHERE id=?').get(jobId);
    assert.strictEqual(stored.model_version, null, '库内 model_version 必须为 null');
    assert.strictEqual(stored.started_at, null, '数据集验证不得伪造训练开始时间');
    assert.strictEqual(stored.finished_at, null, '数据集验证不得伪造训练完成时间');
    const staging = db.prepare('SELECT status, consumed_at FROM training_staging_items WHERE id=?').get(stagingId);
    assert.deepStrictEqual(staging, { status: 'ready', consumed_at: null }, '验证不得消费训练暂存项；真实训练适配器才可消费');

    const second = await validate({}, jobId, 'test-token');
    assert.strictEqual(second.ok, true, '重复验证必须幂等返回原验证收据');
    assert.strictEqual(second.data.model_version, null, '重复验证同样不得生成模型版本');
    assert.strictEqual(second.data.validation_json, stored.validation_json, '重复验证不得改写验证收据');

    const legacyId = Number(db.prepare("INSERT INTO experiment_training_jobs (staging_item_id, process_code, status, dataset_snapshot_json, dataset_sha256, model_version, validation_json, created_by_name) VALUES (?, 'M1', 'validated', ?, ?, ?, '{\"passed\":true}', 'M1 Owner')").run(stagingId, snapshot, sha, 'exp-job-999-1').lastInsertRowid);
    const legacy = await validate({}, legacyId, 'test-token');
    assert.strictEqual(legacy.ok, true, '历史 validated 记录应可读取');
    assert.strictEqual(legacy.data.model_version, null, '历史 exp-job 伪版本必须在重验时清除');

    const brokenId = Number(db.prepare("INSERT INTO experiment_training_jobs (staging_item_id, process_code, dataset_snapshot_json, dataset_sha256, created_by_name) VALUES (?, 'M1', ?, 'tampered', 'M1 Owner')").run(stagingId, snapshot).lastInsertRowid);
    const broken = await validate({}, brokenId, 'test-token');
    assert.strictEqual(broken.ok, false, '损坏快照必须阻断，而不是被伪造为可用模型');
    const failed = db.prepare('SELECT status, model_version, validation_json, started_at FROM experiment_training_jobs WHERE id=?').get(brokenId);
    assert.strictEqual(failed.status, 'failed', '数据集校验失败应保留 failed 语义');
    assert.strictEqual(failed.model_version, null, '失败记录不得遗留模型版本');
    assert.strictEqual(failed.started_at, null, '失败的验证不得伪造训练开始');
    assert.strictEqual(JSON.parse(failed.validation_json).training_started, false, '失败收据必须明确训练未启动');
    console.log('V5.7 M1 training dataset validation receipt regression passed');
  } finally {
    while (originals.length) { const [object, key, value] = originals.pop(); object[key] = value; }
    try { require(path.join(path.resolve(__dirname, '..'), 'dist', 'main', 'ipc-context')).setCurrentUser(null); } catch (_) {}
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
