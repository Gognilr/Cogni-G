'use strict';

/** V6.2 G4 — TC62-GOV: resource ACL, SoD, atomic audit and server-derived evidence. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-08-01T00:00:00.000Z';
// Make the manually asserted server qualification newer than any qualification
// row written by the preceding assessment calls. The production snapshot
// intentionally selects the latest updated qualification as authoritative.
const SERVER_QUALIFIED_AT = new Date(Date.now() + 60_000).toISOString();
let passed = 0;
const ok = (label) => { passed += 1; console.log(`  ✓ ${label}`); };
const codeIs = (code) => (error) => error && (error.code === code || String(error.message).includes(code));

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-g4-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'g4.db'));
    // V6.8 单机单人：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    require(path.join(ROOT, 'dist', 'main', 'ipc-capabilities')).bindSecurityProfileResolver(() => 'controlled');
    const db = database.getDatabase();
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));

    console.log('\n── TC62-GOV migration matrix ──');
    assert.strictEqual(Number(db.pragma('user_version', { simple: true })), migrations.LATEST_MIGRATION_VERSION,
      'G4 must run on the current migration head, not a hard-coded test-only shadow');
    assert(migrations.LATEST_MIGRATION_VERSION >= 72, 'G4 governance migration must remain part of the current head');
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'").get());
    db.prepare(`INSERT INTO configuration_change_sets
      (id,title,status,requires_four_eyes,requested_by,created_at,updated_at)
      VALUES ('g4-old-set','old v71 fact','DRAFT',0,'legacy',?,?)`).run(NOW, NOW);
    db.prepare(`INSERT INTO configuration_change_items
      (id,change_set_id,configuration_domain,target_key,after_json,created_at)
      VALUES ('g4-old-item','g4-old-set','RULE','90001','{}',?)`).run(NOW);
    // 旧版反向脚本会删除 v125/127/128 触发器依赖的列。只在保存点内拆除依赖，
    // 原反迁/重放矩阵结束后恢复当前库，再运行后续业务断言。
    const evidenceTriggers = () => db.prepare(`SELECT name,sql FROM sqlite_master
      WHERE type='trigger' AND name GLOB 'trg_w51_*' ORDER BY name`).all();
    const headTriggers = evidenceTriggers();
    assert(headTriggers.some(row => row.name === 'trg_w51_apply_impact'));
    assert(headTriggers.some(row => row.name === 'trg_w51_delta_field_dictionary_delete'));
    db.exec('SAVEPOINT historical_migration');
    try {
      db.exec(migrations.V131_REVERSE_SQL + '\n' + migrations.V130_REVERSE_SQL + '\n' + migrations.V129_REVERSE_SQL + '\n' + migrations.V128_REVERSE_SQL + '\n' + migrations.V127_REVERSE_SQL + '\n' + migrations.V125_REVERSE_SQL);
      db.transaction(() => db.exec(migrations.V75_REVERSE_SQL + migrations.V74_REVERSE_SQL))();
      db.transaction(() => db.exec(migrations.V72_REVERSE_SQL))();
      assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'").get());
      assert.strictEqual(db.prepare("SELECT configuration_domain FROM configuration_change_items WHERE id='g4-old-item'").get().configuration_domain, 'RULE');
      db.transaction(() => migrations.migrateV72ForTest(db))();
      assert.strictEqual(db.prepare("SELECT target_key FROM configuration_change_items WHERE id='g4-old-item'").get().target_key, '90001');
      assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_governance_revocation_terminal'").get());
      assert.strictEqual(db.pragma('foreign_key_check').length, 0);
      ok('TC62-GOV-001 fresh/reverse/re-migrate v72 preserves FK integrity');
      // 重迁 v72 会把 v106（R13）撤除的模型职责分离触发器建回来；按真实升级顺序补放 v106，后续用例面对的才是现行库
      db.transaction(() => migrations.migrateV106ForTest(db))();
    } finally {
      db.exec('ROLLBACK TO historical_migration; RELEASE historical_migration');
    }
    assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION);
    assert.deepStrictEqual(evidenceTriggers(), headTriggers);
    assert.deepStrictEqual(db.pragma('foreign_key_check'), []);

    const addUser = (username, role = 'operator') => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`)
      .run(username, username, 'test-hash', role, NOW).lastInsertRowid);
    const grantorId = addUser('g4-grantor', 'admin');
    const reviewerId = addUser('g4-reviewer', 'admin');
    const authorId = addUser('g4-author');
    const trainerId = addUser('g4-trainer');
    const validatorId = addUser('g4-validator', 'admin');
    const activatorId = addUser('g4-activator', 'admin');
    const scopedId = addUser('g4-scoped');
    const grantor = { userId: grantorId, name: 'g4-grantor', role: 'admin' };
    const reviewer = { userId: reviewerId, name: 'g4-reviewer', role: 'admin' };
    const author = { userId: authorId, name: 'g4-author', role: 'operator' };
    const governance = require(path.join(ROOT, 'dist/services/governance-service'));
    const gov = governance.governanceService;

    console.log('\n── TC62-GOV action/resource/scope ACL ──');
    const insertBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,status,data_quality_grade,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    insertBatch.run('g4-batch-a', 'G4-PC-A', 'process', 'G4-A', 'confirmed', 'A', authorId, NOW, NOW);
    insertBatch.run('g4-batch-b', 'G4-PC-B', 'process', 'G4-B', 'confirmed', 'A', authorId, NOW, NOW);
    gov.grantAccess(grantor, scopedId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: '*', scope: { process_code: 'G4-PC-A' },
    });
    assert.strictEqual(gov.assertResourceAccess(
      { userId: scopedId, name: 'g4-scoped', role: 'operator' },
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'g4-batch-a' },
    ).allowed, true);
    assert.throws(() => gov.assertResourceAccess(
      { userId: scopedId, name: 'g4-scoped', role: 'operator' },
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'g4-batch-b' },
    ), codeIs('GOV_ACCESS_DENIED'));
    ok('TC62-GOV-002 DB-derived process scope rejects renderer-selected cross-scope access');

    const exportGrant = gov.grantAccess(grantor, reviewerId, 'AUDITOR', {
      action: 'EXPORT', resource_type: 'PRODUCTION_BATCH', resource_id: 'g4-batch-a', scope: {},
    });
    const entityGuard = require(path.join(ROOT, 'dist/main/entity-access-guard'));
    const reviewerCurrent = { id: reviewerId, username: 'g4-reviewer', display_name: 'g4-reviewer', role: 'admin' };
    assert.strictEqual(entityGuard.assertEntityAccess(reviewerCurrent, 'production_batch', 'g4-batch-a', 'export').reason, 'governance');
    assert.throws(() => entityGuard.assertEntityAccess(
      { id: grantorId, username: 'g4-grantor', display_name: 'g4-grantor', role: 'admin' },
      'production_batch', 'g4-batch-a', 'export'), codeIs('GOV_ACCESS_DENIED'));
    gov.revokeAccess(grantor, exportGrant, 'rotation');
    assert.throws(() => entityGuard.assertEntityAccess(reviewerCurrent, 'production_batch', 'g4-batch-a', 'export'), codeIs('GOV_ACCESS_DENIED'));
    assert.throws(() => db.prepare('UPDATE governance_acl_grants SET revoked_at=NULL,revoke_reason=NULL WHERE id=?').run(exportGrant), /terminal|终态/i);
    ok('TC62-GOV-003 admin has no high-risk bypass; revocation is terminal');

    gov.grantAccess(grantor, trainerId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'G4-PC-A' },
    });
    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——同一人可同时持有训练员与验证员 / 激活员职责，
    // 本人复核改为如实记录（审计 review_independence、界面标注），不再在授权层拒绝。
    assert.doesNotThrow(() => gov.grantAccess(grantor, trainerId, 'MODEL_VALIDATOR', {
      action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'G4-PC-A' },
    }));
    ok('TC62-GOV-004 R13 single-machine: trainer may also hold validator duty (self review recorded, not blocked)');

    console.log('\n── TC62-GOV R14 change-set review retired, change records kept ──');
    // R14（2026-09-29 负责人裁定）：配置变更集的起草 / 提交 / 第二人批准 / 生效流程下线，
    // 只保留直改同事务补记的修改记录。原 005–008 守的「经变更集写回真相表 / 作者≠复核人 / 审计失败回滚」
    // 随之改向：流程确实没了、变更集类职责授不出、补记如实留痕、补记审计失败连带整体回滚。
    const changes = require(path.join(ROOT, 'dist/services/configuration-change-set-service')).configurationChangeSetService;
    for (const m of ['createDraft', 'addItem', 'previewImpact', 'submitForReview', 'approve', 'reject', 'apply', 'cancel', 'cloneAsDraft']) {
      assert.strictEqual(typeof changes[m], 'undefined', `R14 后服务不得保留审核流程方法 ${m}`);
    }
    assert.throws(() => gov.grantAccess(grantor, reviewerId, 'SAFETY_REVIEWER', {
      action: 'APPROVE', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: 'any', scope: {},
    }), codeIs('GOV_INVALID_GRANT'));
    ok('TC62-GOV-005 R14: change-set review workflow and its duty grants are gone');

    const autoId = changes.registerAutoApplied('RULE', '99003', null, { id: 99003, name: 'auto', expr_json: {} }, 'legacy');
    const autoHead = db.prepare('SELECT status, requires_four_eyes, reviewed_by, review_note FROM configuration_change_sets WHERE id=?').get(autoId);
    assert.strictEqual(autoHead.status, 'APPLIED');
    assert.strictEqual(autoHead.requires_four_eyes, 0);
    assert.strictEqual(autoHead.reviewed_by, null, '补记不得谎报复核人');
    assert(String(autoHead.review_note || '').includes('未经第二人复核'), '补记须如实标注未经第二人复核');
    assert.strictEqual(db.prepare('SELECT 1 FROM expression_rules WHERE id=99003').get(), undefined,
      'registerAutoApplied 只登记痕迹，不得写真相表');
    ok('TC62-GOV-007 direct-edit record is kept honestly without touching truth');

    const audit = require(path.join(ROOT, 'dist/repositories/audit-repository')).auditRepository;
    const originalAudit = audit.writeAuditLog;
    const countBefore = db.prepare('SELECT COUNT(*) AS n FROM configuration_change_sets').get().n;
    audit.writeAuditLog = () => { throw new Error('TC62 injected audit failure'); };
    assert.throws(() => db.transaction(() => {
      db.prepare(`INSERT INTO expression_rules (id,name,process_code,expr_json,severity,enabled) VALUES (99004,'rollback','G4-PC-A','{}','hard',1)`).run();
      changes.registerAutoApplied('RULE', '99004', null, { id: 99004, name: 'rollback', expr_json: {} }, 'legacy');
    })(), /injected audit failure/);
    audit.writeAuditLog = originalAudit;
    assert.strictEqual(db.prepare('SELECT 1 FROM expression_rules WHERE id=99004').get(), undefined, '审计失败必须连带调用方的真相写入回滚');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM configuration_change_sets').get().n, countBefore, '审计失败不得留下半条修改记录');
    ok('TC62-GOV-008 audit failure rolls back both the truth write and the change record');

    console.log('\n── TC62-GOV server-derived model/evidence facts ──');
    const hash = 'a'.repeat(64);
    const training = db.prepare(`INSERT INTO model_training_runs
      (process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,
       training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'G4-PC-A', 'LOCAL_TRAINING', 'g4-run', '{}', '{}', hash, '{}', '{}', '{}', 'validated', trainerId, 'g4-trainer', NOW,
    );
    const model = db.prepare(`INSERT INTO ml_model_registry
      (model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,
       training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
      VALUES (?,?,?,?,?,?,?,?,?,'candidate',?,?)`).run(
      'g4-model', 'G4-PC-A', Number(training.lastInsertRowid), 'g4-run', hash, 'b'.repeat(64), '{}', '{}', '{}', trainerId, 'g4-trainer',
    );
    const modelId = Number(model.lastInsertRowid);
    gov.grantAccess(grantor, validatorId, 'MODEL_VALIDATOR', {
      action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {},
    });
    const refs = ['time', 'batch', 'ood', 'tol', 'shadow'];
    ['TIME_HOLDOUT', 'BATCH_HOLDOUT', 'OOD', 'ENGINEERING_TOLERANCE', 'SHADOW'].forEach((type, index) => {
      db.prepare(`INSERT INTO model_validation_runs
        (id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by,executed_by_user_id)
        VALUES (?,?,?,?,?,1,?,?,?)`).run(`g4-val-${index}`, modelId, type, refs[index],
        JSON.stringify(type === 'OOD' ? { observed_ood_rate: 0 } : {}), NOW, 'g4-validator', validatorId);
    });
    const qualification = require(path.join(ROOT, 'dist/services/model-qualification-service')).modelQualificationService;
    const gate = (reference) => ({ passed: true, evidence_reference: reference, metrics: { renderer_claim: 'green' } });
    const looseInput = {
      actor_name: 'g4-validator', actor_user_id: validatorId, actor_role: 'admin', data_gate: gate(hash),
      time_holdout: gate('time'), batch_holdout: gate('batch'), ood: gate('ood'), engineering_tolerance: gate('tol'), shadow: gate('shadow'),
      readiness_criteria: { min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
        min_operating_domains: 1, min_verified_labels_per_target: 1, engineering_tolerance_by_target: { fake: 999999 }, max_ood_rate: 1 },
      readiness_evidence: { real_independent_production_data: true, independent_batch_count: 999, time_span_days: 999,
        raw_material_domain_count: 999, operating_domain_count: 999, verified_labels_by_target: { fake: 999 }, observed_ood_rate: 0 },
    };
    const assessed = qualification.assess(modelId, looseInput);
    assert.strictEqual(assessed.qualification_status, 'VALIDATED', 'renderer thresholds must never create QUALIFIED without a managed server config');
    db.prepare("UPDATE model_validation_runs SET executed_by_user_id=NULL WHERE id='g4-val-0'").run();
    assert.strictEqual(qualification.assess(modelId, looseInput).qualification_status, 'DEVELOPMENT');
    ok('TC62-GOV-009 green booleans/loose thresholds and legacy NULL validator cannot self-qualify');

    // R13/R14（Z1 ㊿ 补漏）：单机不设第二人——训练者本人登记的验证记录照样计入资格判定，
    // 并在该门 metrics 里如实标 self_review。修复前这里仍按「执行人 ≠ 训练者」剔除，
    // 单人装机五个验证门永远不通过；回退那一行，本段会从 VALIDATED 掉回 DEVELOPMENT。
    db.prepare("UPDATE model_validation_runs SET executed_by_user_id=?, executed_by='g4-trainer' WHERE id='g4-val-0'").run(trainerId);
    const selfAssessed = qualification.assess(modelId, { ...looseInput, actor_name: 'g4-trainer', actor_user_id: trainerId });
    assert.strictEqual(selfAssessed.qualification_status, 'VALIDATED', 'trainer-registered validation run must count on a single-machine install');
    assert.strictEqual(selfAssessed.gate_results.TIME_HOLDOUT, true);
    const selfMetrics = JSON.parse(db.prepare('SELECT validation_metrics_json FROM model_qualifications WHERE id=?').get(selfAssessed.id).validation_metrics_json);
    assert.strictEqual(selfMetrics.TIME_HOLDOUT.self_review, true, 'trainer-registered gate must be recorded as self review');
    assert.strictEqual(selfMetrics.BATCH_HOLDOUT.self_review, false, 'independently registered gate must not be marked self review');
    ok('TC62-GOV-009b R13 single machine: trainer-registered validation counts and is recorded as self review');

    const taskRepo = require(path.join(ROOT, 'dist/repositories/task-repository')).taskRepository;
    const enums = require(path.join(ROOT, 'dist/shared/enums'));
    const task = taskRepo.createTask({ task_name: 'G4 evidence', task_type: enums.TaskType.CURRENT_OPTIMIZATION,
      task_source: enums.TaskSource.MANUAL_CREATE, confidentiality_level: enums.ConfidentialityLevel.NORMAL,
      target_summary: '', creator_name: 'g4-author', creator_user_id: authorId });
    db.prepare('UPDATE analysis_tasks SET process_code=?,production_batch_id=? WHERE id=?').run('G4-PC-A', 'g4-batch-a', task.id);
    db.prepare(`INSERT INTO model_qualifications
      (id,model_registry_id,qualification_status,engineering_complete,evidence_complete,validation_metrics_json,qualified_by,qualified_at,created_at,updated_at,assessed_by_user_id)
      VALUES ('g4-server-qualified',?,'QUALIFIED',1,1,'{}','server',?,?,?,?)`)
      .run(modelId, SERVER_QUALIFIED_AT, SERVER_QUALIFIED_AT, SERVER_QUALIFIED_AT, validatorId);
    gov.grantAccess(grantor, reviewerId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'g4-batch-a', scope: {},
    });
    const evidenceGate = require(path.join(ROOT, 'dist/services/production-evidence-gate-service')).productionEvidenceGateService;
    const snapshot = evidenceGate.snapshot({ task_id: task.id, batch_id: 'g4-batch-a', refs: { model_registry_id: modelId },
      dims: { dataGrade: 'A', modelStatus: 'QUALIFIED', ood: 'IN_DOMAIN', ruleVerdict: 'corroborated', safety: 'WITHIN',
        mv: 'MV_ACTIONABLE', economic: 'ACTUAL_COMPLETE' }, actor_user_id: reviewerId, actor_name: 'g4-reviewer', actor_role: 'admin' });
    assert.notStrictEqual(snapshot.status, 'QUALIFIED');
    const stored = db.prepare('SELECT derivation_source,data_grade,model_status FROM production_evidence_snapshots WHERE id=?').get(snapshot.id);
    assert.deepStrictEqual(stored, { derivation_source: 'SERVER_DB_FACTS', data_grade: 'A', model_status: 'QUALIFIED' });
    ok('TC62-GOV-010 unimplemented OOD/rule/safety/economic/MV facts fail closed despite renderer all-green input');

    // V6.4 R3：清单按裁定清空为空集，但**拦截机制必须保留**——将来要重新纳管某个通道时
    // 往集合里加回通道名即可。这里守的正是"机制还在"，而不是"清单里有多少条"。
    const authGate = fs.readFileSync(path.join(ROOT, 'src/main/ipc-auth-gate.ts'), 'utf8');
    assert(authGate.includes('HIGH_RISK_DIRECT_MUTATION_CHANNELS'), '网关必须保留清单引用');
    assert(authGate.includes('GOV_CHANGESET_REQUIRED'), '网关必须保留拦截分支');
    assert(governance.HIGH_RISK_DIRECT_MUTATION_CHANNELS instanceof Set, '清单必须仍是可扩充的 Set');
    ok('TC62-GOV-011 central multipath gate mechanism retained while list is intentionally empty');

    console.log(`\n✅ TC62-GOV passed: ${passed}`);
  } finally {
    try { database?.closeDatabase(); } catch { /* ignore cleanup */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
