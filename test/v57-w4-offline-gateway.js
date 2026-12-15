'use strict';

/* V5.7 W4：离线结果必须经 Hash/规则/manifest 原子接入，A4 verifier 永久停用。 */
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
    // 2026-09-19：回包契约改为「网关只带回模型原文，解析统一在主程序一处」，
    // 所以本测试在**共用响应处理器**这一层打桩——它守的是导入侧自己那几道门
    // （来源指纹 / 信封完整性 / 规则 / verifier / manifest 原子性），不是解析本身。
    const completionProcessor = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-completion-processor'));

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
      // 新契约：导入要按 input_manifest_sha256 认领导出时留在本机的上下文。
      // 夹具里的 exportHash 是 16 位短码，导入侧按前缀匹配，这里补一条同源行。
      db.prepare("INSERT OR REPLACE INTO cdp_export_contexts (task_id,input_manifest_sha256,graph_mode,alias_map_json,c5_context_json,exported_by) VALUES (?,?,0,NULL,?,'W4 User')")
        .run(task.id, exportHash, JSON.stringify({
          allowed_evidence_field_codes: ['w4_temp'], evidence_refs: [], canonical_hash: null,
          decision_evidence: {
            state: 'complete', source_mode: 'offline_import', ml_status: 'not_used',
            first_rule_status: 'not_applicable', rule_status: 'passed', missing_evidence: [],
            decision_allowed: true, reason_codes: ['ML_NO_QUALIFIED_MODEL'],
          },
        }));
      return { id: task.id, exportHash };
    };
    const payload = (task, overrides = {}) => JSON.stringify({
      schema_version: 2, source: 'offline_gateway', model_name: 'Offline Model', model_version: '2.1.0',
      process_code: 'W4_PROCESS', input_manifest_sha256: task.exportHash,
      generated_at: '2026-07-14T00:00:00.000Z',
      raw_completion: '{"schema_version":"v2","recommendations":[]}',
      finish_reason: 'stop',
      usage: { completion_tokens: 128, suggested_range_min: 1 },
      ...overrides,
    });
    // 解析结果由共用处理器给出（本测试不重复验证解析，那是 TC67-J58 的事）。
    const parsedRec = () => ({
      task_id: 0, recommendation_code: 'W4-REC-1',
      recommendation_type: 'process_adjustment', goal_type: 'target_achievement', goal_text: '稳定质量',
      action_target_type: 'process_metric', action_target_code: 'w4_temp', action_target_name: 'W4温度',
      action_direction: 'increase', suggested_range_min: 1, suggested_range_max: 2, unit: 'C',
      priority_level: 1, risk_level: 'low', confidence_level: 'high',
      model_reasoning_summary: '本地离线建议', expert_decision_status: 'pending',
      evidence_rules_json: null, evidence_experiences_json: null, evidence_cases_json: null,
      constraint_notes: null, risk_notes: null, final_execution_value: null, expert_feedback_note: null,
    });
    replace(completionProcessor, 'processOutboundCompletion', () => ({
      ok: true, empty: false, responsePayload: {}, restoredJson: {}, secondRuleResult: { passed: true, violations: [] },
      recommendations: [parsedRec()],
    }));
    const rulePass = () => ({ passed: true, determinate: true, violations: [], summary: '全部通过' });
    replace(rules, 'checkRestoredRecommendations', rulePass);
    replace(rules, 'evaluateGlobalConstraints', rulePass);
    let verifierCalls = 0;
    replace(verifier, 'verifyRecommendations', async () => { verifierCalls++; throw new Error('A4: verifier must stay disabled'); });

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
    // 非有限数现在注入信封自带的 usage（网关会带回它），而不是建议体——
    // 新契约下建议体是 raw_completion 里的**字符串**，往里塞 1e400 只是普通文本。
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

    // A clean-looking survivors list isn't evidence: a cross-field/global failure persists
    // when its named field is absent. No recommendation, manifest, snapshot or state change.
    const crossTask = createOfflineTask();
    replace(rules, 'evaluateGlobalConstraints', () => ({ passed:false, determinate:true, summary:'fixture cross-field',
      violations:[{field_code:'missing_target',violation_level:'HARD_VIOLATION'}] }));
    const crossResult = await receive({},crossTask.id,payload(crossTask),'forged');
    restoreLast();
    assert.strictEqual(crossResult.errorCode,'RULE_VIOLATION');
    assertZeroBusinessWrites(crossTask.id);
    const driftTask = createOfflineTask(); let reads=0;
    replace(rules, 'checkRestoredRecommendations', (_id, input) => {
      assert.strictEqual(input.recommendations[0].unit, 'C', 'the restored row must retain its own unit evidence');
      return ++reads===1 ? rulePass() : {passed:false,determinate:false,violations:[],summary:'fixture changed'};
    });
    const drift = await receive({},driftTask.id,payload(driftTask),'forged');
    restoreLast();
    assert.strictEqual(drift.errorCode,'RULE_CHANGED_BEFORE_COMMIT');
    assertZeroBusinessWrites(driftTask.id);
    console.log('W41_OFFLINE_ATOMIC: scoped restored units, cross-field rejection, write-time drift rollback');

    // The real graph decoder binds long aliases to this particular exported snapshot,
    // even when a later live dictionary does not carry the alias (or would disagree).
    const graphAlias='F_0123456789ABCDEF0123', graphNode='Node_1234ABCD';
    function offlineGraphContext(task,identities) {
      const old=JSON.parse(db.prepare('SELECT c5_context_json FROM cdp_export_contexts WHERE task_id=?').get(task.id).c5_context_json);
      db.prepare('UPDATE cdp_export_contexts SET graph_mode=1,alias_map_json=?,c5_context_json=? WHERE task_id=?').run(
        JSON.stringify({nodes:[[graphNode,'fixture node']],fields:[],fluids:[]}),
        JSON.stringify({...old,restoration_version:1,restoration_snapshot:{fieldMappings:[],identities}}),task.id);
      return payload(task,{raw_completion:JSON.stringify({target_node:graphNode,target_metric:graphAlias,action_type:'HOLD',reasoning_chain:'Synthetic graph restoration fixture for isolated import only.'})});
    }
    const snapTask = createOfflineTask(); const identity={alias:graphAlias,canonical:'w4_temp',readable:'W4'};
    const snapshotAccepted=await receive({},snapTask.id,offlineGraphContext(snapTask,[identity]),'forged');
    assert.strictEqual(snapshotAccepted.ok,true,JSON.stringify(snapshotAccepted));
    assert.equal(recRepo.listRecommendationsByTask(snapTask.id)[0].action_target_code,'w4_temp');
    for (const keys of [[],[identity,{...identity,canonical:'other'}]]) {
      const unresolved=createOfflineTask();
      const failed=await receive({},unresolved.id,offlineGraphContext(unresolved,keys),'forged');
      assert.equal(failed.errorCode,'GRAPH_RESTORATION_FAILED');assertZeroBusinessWrites(unresolved.id);
    }

    // A4：即使 verifier 被桩成“反对”并在调用时抛错，离线接入也只由 Hash 与规则决定。
    // 计数断言保证一旦恢复调用，回归立即失败。
    const noVerifierTask = createOfflineTask();
    const noVerifier = await receive({}, noVerifierTask.id, payload(noVerifierTask), 'forged');
    assert.strictEqual(noVerifier.ok, true, noVerifier.errorMsg || noVerifier.error);
    assert.strictEqual(verifierCalls, 0, '离线链不得调用已停用的 recommendation-verifier');
    assert.deepStrictEqual(noVerifier.evidence.reason_codes, ['OFFLINE_HASH_VERIFIED', 'OFFLINE_RULES_PASSED']);
    assert.deepStrictEqual(noVerifier.evidence.decision_evidence.reason_codes, ['ML_NO_QUALIFIED_MODEL']);
    assert.strictEqual(noVerifier.evidence.decision_evidence.state, 'complete');
    assert.strictEqual(noVerifier.evidence.decision_evidence.ml_status, 'not_used');
    assert.strictEqual(noVerifier.evidence.decision_evidence.first_rule_status, 'not_applicable');
    assert.strictEqual(noVerifier.evidence.decision_evidence.decision_allowed, true);
    assert.doesNotMatch(JSON.stringify(noVerifier.evidence), /CORROBORATED/i);
    assert.ok(!Object.prototype.hasOwnProperty.call(noVerifier.evidence, 'verifier'));
    assert.strictEqual(taskRepo.getTaskById(noVerifierTask.id).task_status, 'awaiting_expert_decision');
    const noVerifierManifest = manifests.get('offline_import', noVerifierTask.id);
    assert.ok(noVerifierManifest);
    assert.doesNotMatch(noVerifierManifest.settings_json, /verifier|corroborat/i);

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
    assert.deepStrictEqual(success.evidence.reason_codes, ['OFFLINE_HASH_VERIFIED', 'OFFLINE_RULES_PASSED']);
    assert.deepStrictEqual(success.evidence.decision_evidence.reason_codes, ['ML_NO_QUALIFIED_MODEL']);
    assert.strictEqual(success.evidence.decision_evidence.state, 'complete');
    assert.strictEqual(success.evidence.decision_evidence.decision_allowed, true);
    assert.strictEqual(verifierCalls, 0, 'offline acceptance must not run the disabled verifier');
    assert.ok(/^[a-f0-9]{64}$/.test(success.evidence.payload_sha256[0]));
    const committed = counts(successTask.id);
    assert.deepStrictEqual(committed, { recs: 1, manifests: 1, snapshots: 1, status: 'awaiting_expert_decision' });
    const manifest = manifests.get('offline_import', successTask.id);
    assert.ok(manifest && manifest.snapshot && manifest.snapshot.integrity_ok);
    assert.strictEqual(JSON.parse(manifest.settings_json).evidence_state, 'offline_verified');
    assert.deepStrictEqual(JSON.parse(manifest.settings_json).decision_evidence.reason_codes, ['ML_NO_QUALIFIED_MODEL']);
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
