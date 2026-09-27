'use strict';

/* V6.0 ChatGPT 外部审查批次2：水平越权、配置草稿归属、审计原子性、文件授权与 JSON 边界。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-review-b2-'));
  const handlers = new Map();
  const originalHandle = ipcMain.handle;
  let database;
  let capabilities;
  let originalVerify;
  let originalConsume;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'review-b2.db'));
    const db = database.getDatabase();
    const now = new Date().toISOString();
    const context = require(dist('main', 'ipc-context'));
    capabilities = require(dist('main', 'ipc-capabilities')).capabilityManager;
    originalVerify = capabilities.verify;
    originalConsume = capabilities.consume;
    capabilities.verify = () => undefined;
    capabilities.consume = () => undefined;
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);

    const addUser = db.prepare('INSERT INTO users(username,display_name,password_hash,role) VALUES(?,?,?,?)');
    const ownerId = Number(addUser.run('review-owner', 'Review Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('review-other', 'Review Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('review-admin', 'Review Admin', 'x', 'admin').lastInsertRowid);
    const current = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });
    const serviceActor = (userId, name, role = 'operator') => ({ userId, name, role });
    const governance = require(dist('services', 'governance-service')).governanceService;
    const grantor = serviceActor(adminId, 'Review Admin', 'admin');

    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,status,created_at,updated_at)
      VALUES ('B2-OWNER-B','B2','process','B2-OWNER','confirmed',?,?),
             ('B2-OTHER-B','B2','process','B2-OTHER','confirmed',?,?)`).run(now, now, now, now);
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,target_summary,production_batch_id,created_at,updated_at)
      VALUES (?,?,?,'review_completed',?,?,?,?,?,?)`);
    const ownerTask = Number(addTask.run(
      'B2-OWNER-T', 'owner', 'current_optimization', 'Review Owner', ownerId, 'owner', 'B2-OWNER-B', now, now,
    ).lastInsertRowid);
    const otherTask = Number(addTask.run(
      'B2-OTHER-T', 'other', 'current_optimization', 'Review Other', otherId, 'other', 'B2-OTHER-B', now, now,
    ).lastInsertRowid);
    const addRecommendation = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,
       action_target_code,action_target_name,action_direction,suggested_range_min,suggested_range_max,
       priority_level,risk_level,confidence_level,expert_decision_status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const ownerRec = Number(addRecommendation.run(
      ownerTask, 'B2-OR', 'x', 'x', 'x', 'metric', 'x', 'x', 'increase',
      1, 2, 1, 'low', 'high', 'pending', now, now,
    ).lastInsertRowid);
    const otherRec = Number(addRecommendation.run(
      otherTask, 'B2-XR', 'x', 'x', 'x', 'metric', 'x', 'x', 'increase',
      1, 2, 1, 'low', 'high', 'pending', now, now,
    ).lastInsertRowid);

    db.pragma('foreign_keys = OFF');
    db.prepare(`INSERT INTO prediction_observations
      (id,model_registry_id,task_id,target_field_code,created_at)
      VALUES ('B2-OBS-OTHER',999,?,'B2_FIELD',?),
             ('B2-OBS-GLOBAL',999,NULL,'B2_FIELD',?)`).run(otherTask, now, now);
    db.pragma('foreign_keys = ON');

    context.setCurrentUser(current(ownerId, 'review-owner', 'Review Owner'));
    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'production-evidence-gate')).registerProductionEvidenceGateHandlers(ctx);
    require(dist('main', 'ipc', 'prediction-observation')).registerPredictionObservationHandlers(ctx);
    require(dist('main', 'ipc', 'recommendation-effectiveness')).registerRecommendationEffectivenessHandlers(ctx);
    require(dist('main', 'ipc', 'causal-benefit-attribution')).registerCausalBenefitAttributionHandlers(ctx);
    require(dist('main', 'ipc', 'config-change-set')).registerConfigChangeSetHandlers(ctx);
    const invoke = (channel, input, senderId = 1) => {
      const handler = handlers.get(channel);
      assert(handler, `handler missing: ${channel}`);
      return handler({ sender: { id: senderId } }, input);
    };
    const denied = async (channel, input) => {
      const result = await invoke(channel, input);
      assert.strictEqual(result.ok, false, `${channel} should be denied`);
    };

    await denied('productionEvidence:snapshot', { task_id: otherTask, dims: {}, refs: {}, capabilityToken: 'ok' });
    await denied('predictionObservation:recordPrediction', {
      model_registry_id: 1, task_id: otherTask, target_field_code: 'x', capabilityToken: 'ok',
    });
    await denied('predictionObservation:recordActual', { id: 'B2-OBS-OTHER', actual_value: 1, capabilityToken: 'ok' });
    await denied('predictionObservation:get', { id: 'B2-OBS-OTHER' });
    await denied('predictionObservation:get', { id: 'B2-OBS-GLOBAL' });
    await denied('recommendationEffectiveness:upsert', { recommendation_id: otherRec, capabilityToken: 'ok' });
    await denied('recommendationEffectiveness:list', { task_id: otherTask });
    await denied('causalAttribution:attribute', { task_id: otherTask, capabilityToken: 'ok' });
    await denied('causalAttribution:list', { task_id: otherTask });
    assert.strictEqual(db.prepare(
      'SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE task_id=?'
    ).get(otherTask).n, 0, 'denied snapshot must not write');

    context.setCurrentUser(current(adminId, 'review-admin', 'Review Admin', 'admin'));
    assert.strictEqual((await invoke('predictionObservation:get', { id: 'B2-OBS-GLOBAL' })).ok, true);

    const gate = require(dist('services', 'production-evidence-gate-service')).productionEvidenceGateService;
    assert.throws(() => gate.snapshot({
      task_id: ownerTask, recommendation_id: otherRec, dims: {},
    }), /建议必须属于/);
    assert.throws(() => gate.snapshot({
      task_id: ownerTask, recommendation_id: ownerRec, batch_id: 'B2-OTHER-B', dims: {},
    }), /批次必须等于/);
    governance.grantAccess(grantor, adminId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'B2-OWNER-B', scope: {},
    });
    assert.strictEqual(gate.snapshot({
      task_id: ownerTask, recommendation_id: ownerRec, batch_id: 'B2-OWNER-B', dims: {},
      actor_user_id: adminId, actor_name: 'Review Admin', actor_role: 'admin',
    }).task_id, ownerTask);

    context.setCurrentUser(current(ownerId, 'review-owner', 'Review Owner'));
    let deep = {};
    let cursor = deep;
    for (let i = 0; i < 10; i++) { cursor.next = {}; cursor = cursor.next; }
    assert.strictEqual((await invoke('productionEvidence:snapshot', {
      task_id: ownerTask, dims: {}, refs: deep, capabilityToken: 'ok',
    })).ok, false, 'deep refs must be rejected');

    const changeSets = require(dist('services', 'configuration-change-set-service')).configurationChangeSetService;
    const ownerActor = serviceActor(ownerId, 'Review Owner');
    const otherActor = serviceActor(otherId, 'Review Other');
    const adminActor = serviceActor(adminId, 'Review Admin', 'admin');
    const draft = changeSets.createDraft('B2 owner draft', ownerActor);
    assert.strictEqual(draft.requested_by_user_id, ownerId);
    const limitItem = {
      configuration_domain: 'INDUSTRIAL_LIMIT',
      target_key: 'B2_LIMIT',
      after: { param_code: 'B2_LIMIT', param_name: 'B2', min_value: 0, max_value: 10 },
    };
    assert.throws(() => changeSets.addItem(draft.id, limitItem, otherActor), /发起人或管理员/);
    assert.throws(() => changeSets.previewImpact(draft.id, otherActor), /发起人或管理员/);
    assert.throws(() => changeSets.cancel(draft.id, otherActor), /发起人或管理员/);
    assert.throws(() => changeSets.getDetail(draft.id, otherActor), /无权读取/);
    assert(!changeSets.listChangeSets(undefined, otherActor).some(row => row.id === draft.id));
    changeSets.addItem(draft.id, limitItem, ownerActor);
    changeSets.previewImpact(draft.id, ownerActor);
    changeSets.submitForReview(draft.id, ownerActor);
    governance.grantAccess(grantor, ownerId, 'SAFETY_REVIEWER', {
      action: 'REVIEW', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: draft.id, scope: {},
    });
    governance.grantAccess(grantor, otherId, 'SAFETY_REVIEWER', {
      action: 'REVIEW', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: draft.id, scope: {},
    });
    assert.throws(() => changeSets.reject(draft.id, ownerActor, 'self reject'), /发起人不可否决/);
    assert.strictEqual(changeSets.reject(draft.id, otherActor, 'review reject').reviewed_by_user_id, otherId);
    const adminDraft = changeSets.createDraft('admin-editable', ownerActor);
    // 本段守「管理员可编辑他人草稿」，与域无关；账套价格域在经济下线（默认关）时整域拒收，改用极值域
    changeSets.addItem(adminDraft.id, {
      configuration_domain: 'INDUSTRIAL_LIMIT',
      target_key: 'B2_LIMIT',
      after: { param_code: 'B2_LIMIT', min_value: 0, max_value: 1 },
    }, adminActor);
    changeSets.cancel(adminDraft.id, adminActor);

    const dangerous = JSON.parse('{"__proto__":{"polluted":true}}');
    const draftViaIpc = await invoke('configChangeSet:createDraft', { title: 'bounded json' });
    assert.strictEqual(draftViaIpc.ok, true);
    assert.strictEqual((await invoke('configChangeSet:addItem', {
      changeSetId: draftViaIpc.data.id,
      configuration_domain: 'RULE',
      target_key: '1',
      after: dangerous,
    })).ok, false, 'dangerous JSON keys must be rejected');

    const selected = require(dist('main', 'selected-file-access'));
    const csv = path.join(dir, 'selected.csv');
    fs.writeFileSync(csv, 'a,b\n1,2\n', 'utf8');
    selected.grantSelectedFile(10, csv);
    assert.strictEqual(selected.assertSelectedFileAccess(10, csv, ['csv'], 1024), fs.realpathSync.native(csv));
    assert.throws(() => selected.assertSelectedFileAccess(11, csv, ['csv'], 1024), /未由当前窗口选择/);
    assert.throws(() => selected.assertSelectedFileAccess(10, csv, ['xlsx'], 1024), /扩展名/);

    const admission = require(dist('services', 'training-admission-service'));
    db.prepare(`INSERT INTO data_quality_assessments
      (id,entity_type,entity_id,grade,gate_status,assessed_at,assessed_by)
      VALUES ('B2-QA','field_series','B2-QF','B','PASS',?,'b2')`).run(now);
    const candidateId = Number(db.prepare(`INSERT INTO model_training_candidates
      (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name,created_at)
      VALUES ('B2','MANUAL_SELECTION','b2',?,'B2-SHA','ready','b2',?)`)
      .run(JSON.stringify({ entities: [{ entityType: 'field_series', entityId: 'B2-QF' }] }), now).lastInsertRowid);
    const audit = require(dist('repositories', 'audit-repository')).auditRepository;
    const originalAudit = audit.writeAuditLog;
    audit.writeAuditLog = () => { throw new Error('audit medium failure'); };
    assert.throws(() => admission.approveTrainingCandidateWithAudit(db, {
      candidateId, approvedBy: 'Review Admin', note: 'B grade approval',
    }), /audit medium failure/);
    assert.strictEqual(db.prepare(
      'SELECT reviewed_by FROM model_training_candidates WHERE id=?'
    ).get(candidateId).reviewed_by, null, 'audit failure must roll back approval');
    audit.writeAuditLog = originalAudit;
    assert(admission.approveTrainingCandidateWithAudit(db, {
      candidateId, approvedBy: 'Review Admin', note: 'B grade approval',
    }).auditId > 0);

    console.log('V6.0 external review batch 2 regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try {
      if (capabilities) {
        capabilities.verify = originalVerify;
        capabilities.consume = originalConsume;
      }
    } catch (_) {}
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
