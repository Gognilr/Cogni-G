'use strict';

/* V5.7 W4：离线结果必须经 Hash/规则/verifier/manifest 原子接入。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-w4-offline-'));
  const originals = [];
  const replace = (obj, key, value) => { const old = obj[key]; originals.push(() => { obj[key] = old; }); obj[key] = value; };
  const restoreLast = () => { const fn = originals.pop(); if (fn) fn(); };
  const originalHandle = ipcMain.handle;
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'w4-offline.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const taskIpc = require(path.join(root, 'dist', 'main', 'ipc', 'task'));
    const taskRepo = require(path.join(root, 'dist', 'repositories', 'task-repository')).taskRepository;
    const recRepo = require(path.join(root, 'dist', 'repositories', 'recommendation-repository')).recommendationRepository;
    const rules = require(path.join(root, 'dist', 'services', 'rule-engine-service')).ruleEngineService;
    const verifier = require(path.join(root, 'dist', 'services', 'recommendation-verifier')).recommendationVerifier;
    const manifests = require(path.join(root, 'dist', 'services', 'run-manifest-service')).runManifestService;
    const machine = require(path.join(root, 'dist', 'services', 'task-state-machine')).taskStateMachine;

    const userId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('w4-user','W4 User','x','operator')").run().lastInsertRowid);
    db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code,field_name,data_type,field_category) VALUES ('w4_temp','W4温度','number','process')").run();
    context.setCurrentUser({ id: userId, username: 'w4-user', display_name: 'W4 User', role: 'operator' });
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    taskIpc.registerTaskHandlers(context.createIpcContext());
    ipcMain.handle = originalHandle;
    const receive = handlers.get('task:receiveOfflineResult');
    assert.strictEqual(typeof receive, 'function');

    let sequence = 0;
    const createOfflineTask = () => {
      sequence++;
      const task = taskRepo.createTask({
        task_name: `W4-${sequence}`, task_type: 'target_achievement', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: 'W4 User', creator_user_id: userId, target_summary: 'offline',
      });
      db.prepare("UPDATE analysis_tasks SET process_code='W4_PROCESS', task_status='awaiting_offline_result' WHERE id=?").run(task.id);
      const exportHash = (`abcdef01234567${String(sequence).padStart(2, '0')}`).slice(0, 16);
      taskRepo.saveExportLog(task.id, path.join(dir, `w4-${sequence}.cdp`), exportHash);
      return { id: task.id, exportHash };
    };
    const payload = (task, overrides = {}) => JSON.stringify({
      schema_version: 2, source: 'offline_gateway', model_name: 'Offline Model', model_version: '2.1.0',
      process_code: 'W4_PROCESS', input_manifest_sha256: task.exportHash,
      generated_at: '2026-07-14T00:00:00.000Z',
      recommendations: [{
        recommendation_type: 'process_adjustment', goal_type: 'target_achievement', goal_text: '稳定质量',
        action_target_type: 'process_metric', action_target_code: 'w4_temp', action_target_name: 'W4温度',
        action_direction: 'increase', suggested_range_min: 1, suggested_range_max: 2, unit: 'C',
        priority_level: 1, risk_level: 'low', confidence_level: 'high', reasoning: '本地离线建议',
      }],
      ...overrides,
    });
    const rulePass = () => ({ passed: true, violations: [], summary: '全部通过' });
    replace(rules, 'checkRestoredRecommendations', rulePass);
    replace(rules, 'evaluateGlobalConstraints', rulePass);
    replace(verifier, 'verifyRecommendations', async () => ({ verdict: 'corroborated', detail: [], verification_score: 1 }));

    const counts = (taskId) => ({
      recs: db.prepare('SELECT COUNT(*) n FROM recommendations WHERE task_id=?').get(taskId).n,
      manifests: db.prepare("SELECT COUNT(*) n FROM decision_run_manifests WHERE entity_type='offline_import' AND entity_id=?").get(taskId).n,
      snapshots: db.prepare("SELECT COUNT(*) n FROM decision_run_snapshots s JOIN decision_run_manifests m ON m.id=s.manifest_id WHERE m.entity_type='offline_import' AND m.entity_id=?").get(taskId).n,
      status: taskRepo.getTaskById(taskId).task_status,
    });
    const assertZeroBusinessWrites = (taskId) => assert.deepStrictEqual(counts(taskId), {
      recs: 0, manifests: 0, snapshots: 0, status: 'awaiting_offline_result',
    });

    const infinityTask = createOfflineTask();
    const infinityJson = payload(infinityTask).replace('"suggested_range_min":1', '"suggested_range_min":1e400');
    const infinity = await receive({}, infinityTask.id, infinityJson, 'forged');
    assert.strictEqual(infinity.ok, false);
    assert.strictEqual(infinity.errorCode, 'NON_FINITE_NUMBER');
    assert.strictEqual(infinity.evidence.decision_allowed, false);
    assertZeroBusinessWrites(infinityTask.id);

    const nanTask = createOfflineTask();
    const nanJson = payload(nanTask).replace('"suggested_range_min":1', '"suggested_range_min":NaN');
    const nan = await receive({}, nanTask.id, nanJson, 'forged');
    assert.strictEqual(nan.ok, false);
    assert.strictEqual(nan.errorCode, 'SCHEMA_VALIDATION_FAILED');
    assertZeroBusinessWrites(nanTask.id);

    const tamperTask = createOfflineTask();
    const tampered = await receive({}, tamperTask.id, payload(tamperTask, { input_manifest_sha256: 'ffffffffffffffff' }), 'forged');
    assert.strictEqual(tampered.errorCode, 'SOURCE_HASH_MISMATCH');
    assertZeroBusinessWrites(tamperTask.id);

    const envelopeTask = createOfflineTask();
    const missingModel = await receive({}, envelopeTask.id, payload(envelopeTask, { model_version: '' }), 'forged');
    assert.strictEqual(missingModel.errorCode, 'SCHEMA_VALIDATION_FAILED');
    assertZeroBusinessWrites(envelopeTask.id);

    const ruleTask = createOfflineTask();
    replace(rules, 'checkRestoredRecommendations', () => { throw new Error('rule engine down'); });
    const ruleFailure = await receive({}, ruleTask.id, payload(ruleTask), 'forged');
    restoreLast();
    assert.strictEqual(ruleFailure.errorCode, 'RULE_EXECUTION_FAILED');
    assertZeroBusinessWrites(ruleTask.id);

    const verifierTask = createOfflineTask();
    replace(verifier, 'verifyRecommendations', async () => ({ verdict: 'unverifiable', detail: [], verification_score: null, note: 'offline' }));
    const verifierFailure = await receive({}, verifierTask.id, payload(verifierTask), 'forged');
    restoreLast();
    assert.strictEqual(verifierFailure.errorCode, 'VERIFIER_NOT_CORROBORATED');
    assert.strictEqual(verifierFailure.evidence.state, 'offline_unverified');
    assertZeroBusinessWrites(verifierTask.id);

    const manifestTask = createOfflineTask();
    replace(manifests, 'createOn', () => { throw new Error('manifest disk failure'); });
    const manifestFailure = await receive({}, manifestTask.id, payload(manifestTask), 'forged');
    restoreLast();
    assert.strictEqual(manifestFailure.errorCode, 'ATOMIC_COMMIT_FAILED');
    assertZeroBusinessWrites(manifestTask.id);

    const stateTask = createOfflineTask();
    replace(machine, 'transition', () => false);
    const stateFailure = await receive({}, stateTask.id, payload(stateTask), 'forged');
    restoreLast();
    assert.strictEqual(stateFailure.errorCode, 'STATE_CONFLICT');
    assertZeroBusinessWrites(stateTask.id);

    const successTask = createOfflineTask();
    const success = await receive({}, successTask.id, payload(successTask), 'forged');
    assert.strictEqual(success.ok, true, success.errorMsg || success.error);
    assert.strictEqual(success.evidence.state, 'offline_verified');
    assert.strictEqual(success.evidence.decision_allowed, true);
    assert.ok(/^[a-f0-9]{64}$/.test(success.evidence.payload_sha256[0]));
    const committed = counts(successTask.id);
    assert.deepStrictEqual(committed, { recs: 1, manifests: 1, snapshots: 1, status: 'awaiting_expert_decision' });
    const manifest = manifests.get('offline_import', successTask.id);
    assert.ok(manifest && manifest.snapshot && manifest.snapshot.integrity_ok);
    assert.strictEqual(JSON.parse(manifest.settings_json).evidence_state, 'offline_verified');
    assert.strictEqual(manifest.model_version, '2.1.0');
    const savedRec = recRepo.listRecommendationsByTask(successTask.id)[0];
    assert.match(savedRec.model_reasoning_summary, /^\[Offline Model\]/);

    console.log('V5.7 W4 offline gateway regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    while (originals.length) { try { originals.pop()(); } catch (_) {} }
    try {
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      context.setCurrentUser(null);
    } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
