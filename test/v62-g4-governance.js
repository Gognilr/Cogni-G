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
    // 当前头已进入 v74；先摘 C1 的列/触发器，再验证 v72 的反向脚本。
    db.transaction(() => db.exec(migrations.V75_REVERSE_SQL + migrations.V74_REVERSE_SQL))();
    db.transaction(() => db.exec(migrations.V72_REVERSE_SQL))();
    assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'").get());
    assert.strictEqual(db.prepare("SELECT configuration_domain FROM configuration_change_items WHERE id='g4-old-item'").get().configuration_domain, 'RULE');
    db.transaction(() => migrations.migrateV72ForTest(db))();
    assert.strictEqual(db.prepare("SELECT target_key FROM configuration_change_items WHERE id='g4-old-item'").get().target_key, '90001');
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_governance_revocation_terminal'").get());
    assert.strictEqual(db.pragma('foreign_key_check').length, 0);
    ok('TC62-GOV-001 fresh/reverse/re-migrate v72 preserves FK integrity');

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
    assert.throws(() => gov.grantAccess(grantor, trainerId, 'MODEL_VALIDATOR', {
      action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'G4-PC-A' },
    }), /GOV_CONFLICTING_MODEL_DUTIES/);
    ok('TC62-GOV-004 third-party grant cannot combine trainer and validator/activator duties');

    console.log('\n── TC62-GOV four-eyes change-set and rollback ──');
    const changes = require(path.join(ROOT, 'dist/services/configuration-change-set-service')).configurationChangeSetService;
    const grantChangeActions = (changeSetId) => {
      gov.grantAccess(grantor, reviewerId, 'SAFETY_REVIEWER', {
        action: 'APPROVE', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: changeSetId, scope: {},
      });
      gov.grantAccess(grantor, reviewerId, 'SAFETY_REVIEWER', {
        action: 'EXECUTE', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: changeSetId, scope: {},
      });
    };
    const submit = (detail) => { changes.previewImpact(detail.id, author); return changes.submitForReview(detail.id, author); };

    let set = changes.createDraft('create tracked rules', author);
    changes.addItem(set.id, { configuration_domain: 'RULE', target_key: '99001', after: {
      id: 99001, name: 'G4 expression', process_code: 'G4-PC-A', expr_json: { op: 'gt', value: 1 }, severity: 'hard', enabled: 1,
    } }, author);
    changes.addItem(set.id, { configuration_domain: 'CONSTRAINT_RULE', target_key: 'G4-CONSTRAINT-1', after: {
      rule_code: 'G4-CONSTRAINT-1', rule_name: 'G4 constraint', rule_type: 'parameter_limit',
      target_scope_type: 'metric', target_scope_code: 'TEMP', trigger_expression: 'TEMP > 100',
      lower_bound: 0, upper_bound: 100, priority_level: 'high', hit_action: 'block', enabled: 1, pack_id: 'g4-pack', source: 'manual',
    } }, author);
    submit(set); grantChangeActions(set.id);
    changes.approve(set.id, reviewer, 'independent review');
    changes.apply(set.id, reviewer);
    assert.strictEqual(db.prepare('SELECT id FROM expression_rules WHERE id=99001').get().id, 99001);
    const constraint = db.prepare("SELECT target_scope_code,priority_level,pack_id FROM constraint_rules WHERE rule_code='G4-CONSTRAINT-1'").get();
    assert.deepStrictEqual(constraint, { target_scope_code: 'TEMP', priority_level: 'high', pack_id: 'g4-pack' });
    ok('TC62-GOV-005 draft→apply creates stable-key RULE and schema-correct CONSTRAINT_RULE');

    set = changes.createDraft('update tracked expression', author);
    changes.addItem(set.id, { configuration_domain: 'RULE', target_key: '99001', after: {
      id: 99001, name: 'G4 expression v2', process_code: 'G4-PC-A', expr_json: { op: 'gt', value: 2 }, severity: 'hard', enabled: 1,
    } }, author);
    submit(set); grantChangeActions(set.id); changes.approve(set.id, reviewer, 'update review'); changes.apply(set.id, reviewer);
    assert.strictEqual(db.prepare('SELECT name FROM expression_rules WHERE id=99001').get().name, 'G4 expression v2');
    ok('TC62-GOV-006 RULE update remains traceable by explicit target id');

    const selfSet = changes.createDraft('self review must fail', author);
    changes.addItem(selfSet.id, { configuration_domain: 'RULE', target_key: '99002', after: {
      id: 99002, name: 'self', process_code: 'G4-PC-A', expr_json: {}, severity: 'hard', enabled: 1,
    } }, author);
    submit(selfSet);
    gov.grantAccess(grantor, authorId, 'SAFETY_REVIEWER', {
      action: 'APPROVE', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: selfSet.id, scope: {},
    });
    assert.throws(() => changes.approve(selfSet.id, author, 'self'), codeIs('GOV_SELF_REVIEW_BLOCKED'));
    // V6.4 R3（负责人 2026-08-13 裁定「高风险配置不走变更集」）：registerAutoApplied 由
    // "无条件抛错"恢复为"补记一条 APPLIED 快照"。判据随裁定改向——守的能力从
    // 「拒绝直改」变成「直改必须留痕且不得篡改真相表」，不是把断言删掉了事。
    const autoId = changes.registerAutoApplied('RULE', '99003', null, { id: 99003, name: 'auto', expr_json: {} }, 'legacy');
    const autoHead = db.prepare('SELECT status, requires_four_eyes, reviewed_by, review_note FROM configuration_change_sets WHERE id=?').get(autoId);
    assert.strictEqual(autoHead.status, 'APPLIED');
    assert.strictEqual(autoHead.reviewed_by, null, '退化登记不得谎报复核人');
    assert(String(autoHead.review_note || '').includes('未经复核'), '退化登记须如实标注未经复核');
    assert.strictEqual(db.prepare('SELECT 1 FROM expression_rules WHERE id=99003').get(), undefined,
      'registerAutoApplied 只登记痕迹，不得写真相表');
    ok('TC62-GOV-007 author≠reviewer; direct-edit auto-apply is recorded without touching truth');

    const rollbackSet = changes.createDraft('audit rollback', author);
    changes.addItem(rollbackSet.id, { configuration_domain: 'RULE', target_key: '99001', after: {
      id: 99001, name: 'must rollback', process_code: 'G4-PC-A', expr_json: {}, severity: 'hard', enabled: 1,
    } }, author);
    submit(rollbackSet); grantChangeActions(rollbackSet.id); changes.approve(rollbackSet.id, reviewer, 'rollback test');
    const audit = require(path.join(ROOT, 'dist/repositories/audit-repository')).auditRepository;
    const originalAudit = audit.writeAuditLog;
    audit.writeAuditLog = () => { throw new Error('TC62 injected audit failure'); };
    assert.throws(() => changes.apply(rollbackSet.id, reviewer), /injected audit failure/);
    audit.writeAuditLog = originalAudit;
    assert.strictEqual(db.prepare('SELECT name FROM expression_rules WHERE id=99001').get().name, 'G4 expression v2');
    assert.strictEqual(db.prepare('SELECT status FROM configuration_change_sets WHERE id=?').get(rollbackSet.id).status, 'APPROVED');
    ok('TC62-GOV-008 audit failure rolls back truth write and workflow state');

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
