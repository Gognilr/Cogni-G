'use strict';

/* V6.2 C1: authoritative production evidence snapshot v2. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-08-01T00:00:00.000Z';
const WINDOW = {
  start: '2026-08-01T01:00:00.000Z',
  end: '2026-08-01T02:00:00.000Z',
  timezone: 'UTC',
};

const hasReason = (result, code) => result.reasons.some(reason => reason.code === code);
const throwsCode = (fn, code) => {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert(error, `expected ${code} to throw`);
  assert(error.code === code || String(error.message).includes(code),
    `expected ${code}, got ${error.code || error.message}`);
};

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-c1-'));
  let database;
  let originalAudit;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'c1.db'));
    // V6.8 单机单人：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    require(path.join(ROOT, 'dist', 'main', 'ipc-capabilities')).bindSecurityProfileResolver(() => 'controlled');
    const db = database.getDatabase();
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));
    const { productionEvidenceGateService: gate } = require(path.join(ROOT, 'dist/services/production-evidence-gate-service'));
    const { artifactVersionService: artifacts } = require(path.join(ROOT, 'dist/services/artifact-version-service'));
    const { governanceService: governance } = require(path.join(ROOT, 'dist/services/governance-service'));
    const { auditRepository } = require(path.join(ROOT, 'dist/repositories/audit-repository'));

    assert.strictEqual(Number(db.pragma('user_version', { simple: true })), migrations.LATEST_MIGRATION_VERSION);
    assert(migrations.LATEST_MIGRATION_VERSION >= 74, 'C1 gate must run at or after the v74 snapshot head');
    for (const column of [
      'snapshot_contract_version', 'process_code', 'evidence_window_start', 'evidence_window_end',
      'evidence_timezone', 'graph_snapshot_id', 'graph_artifact_uid', 'graph_sha256',
      'semantic_artifact_uid', 'semantic_schema_sha256', 'unit_artifact_uid', 'unit_set_sha256',
      'constraint_artifact_uid', 'constraint_set_sha256', 'snapshot_sha256', 'snapshot_status',
      'artifact_uid', 'supersedes_snapshot_id', 'superseded_by_snapshot_id', 'published_at',
      'invalidated_at', 'invalidation_reason',
    ]) {
      assert(db.prepare("SELECT 1 FROM pragma_table_info('production_evidence_snapshots') WHERE name=?").get(column),
        `missing v74 column ${column}`);
    }
    for (const name of [
      'trg_production_evidence_v2_insert_contract',
      'trg_production_evidence_v2_content_immutable',
      'trg_production_evidence_v2_delete_immutable',
      'trg_production_evidence_v2_status_monotonic',
      'trg_production_evidence_v2_supersede_chain',
    ]) {
      assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(name), `missing ${name}`);
    }

    const processCode = 'C1-PC';
    const otherProcessCode = 'C1-OTHER-PC';
    const batchId = 'c1-batch';
    const fieldCode = 'c1_flow';
    const observedAt = '2026-08-01T01:30:00.000Z';
    const insertUser = db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`);
    const adminId = Number(insertUser.run('c1-admin', 'C1 Admin', 'test-hash', 'admin', NOW).lastInsertRowid);
    const actorId = Number(insertUser.run('c1-actor', 'C1 Actor', 'test-hash', 'operator', NOW).lastInsertRowid);
    const outsiderId = Number(insertUser.run('c1-outsider', 'C1 Outsider', 'test-hash', 'operator', NOW).lastInsertRowid);
    const admin = { userId: adminId, name: 'C1 Admin', role: 'admin' };
    const actor = { userId: actorId, name: 'C1 Actor', role: 'operator' };
    const outsider = { userId: outsiderId, name: 'C1 Outsider', role: 'operator' };

    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      batchId, processCode, 'process', 'C1-001', '2026-08-01T00:00:00.000Z', '2026-08-01T12:00:00.000Z',
      'confirmed', 'A', actorId, NOW, NOW,
    );
    governance.grantAccess(admin, actorId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: '*', scope: { process_code: processCode },
    });

    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,standard_field_type,process_code)
      VALUES (?,?,?,?,?)`).run(fieldCode, 'C1 Flow', 'kg/h', 'flow', processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,
       evidence_window_start,evidence_window_end,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'C1-TASK', 'C1 task', 'current_optimization', 'draft', 'C1 fixture', 'C1 fixture task', processCode, batchId,
      WINDOW.start, WINDOW.end, NOW, NOW,
    ).lastInsertRowid);
    const areaId = Number(db.prepare(`INSERT INTO task_device_areas
      (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`).run(taskId, 'C1-A', 'C1 area', 0).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages
      (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`)
      .run(taskId, areaId, 'C1-S', 'C1 stage', 0).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units
      (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`)
      .run(taskId, stageId, 'C1-U', 'C1 unit', 'unit', 0).lastInsertRowid);
    const metricId = Number(db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      taskId, stageId, unitId, fieldCode, 'C1 Flow', 42, 'kg/h', observedAt,
    ).lastInsertRowid);
    const lineageId = 'c1-lineage-1';
    db.prepare(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
       current_value_json,unit,timestamp,quality_code,batch_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      lineageId, 'task', String(taskId), fieldCode, 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A',
      JSON.stringify(42), 'kg/h', observedAt, 'OK', batchId, NOW,
    );
    db.prepare(`INSERT INTO data_usage_links
      (lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES (?,?,?,?,?)`)
      .run(lineageId, 'task', String(taskId), 'C1 authoritative snapshot', NOW);

    const anchorRows = artifacts.ensureCurrentAnchors(processCode, 'c1-fixture', db);
    const anchors = {
      graph: anchorRows.graph,
      field_semantics: anchorRows.semantics,
      units: anchorRows.units,
      constraints: anchorRows.constraints,
    };
    const otherAnchorRows = artifacts.ensureCurrentAnchors(otherProcessCode, 'c1-fixture', db);
    const otherAnchors = {
      graph: otherAnchorRows.graph,
      field_semantics: otherAnchorRows.semantics,
      units: otherAnchorRows.units,
      constraints: otherAnchorRows.constraints,
    };
    const baseInput = (overrides = {}) => ({
      task_id: taskId,
      batch_id: batchId,
      evidence_window: WINDOW,
      artifact_uids: anchors,
      actor_user_id: actorId,
      actor_name: actor.name,
      actor_role: actor.role,
      ...overrides,
    });

    const facts = require(path.join(ROOT, 'dist/services/production-evidence-gate-service'))
      .collectAuthoritativeSnapshotFactsV2(db, baseInput());
    assert.strictEqual(facts.ok, true, 'fixture must provide one authoritative fact');
    assert.deepStrictEqual(facts.value.lineage_ids, [lineageId]);

    const first = gate.createV2(baseInput());
    assert.strictEqual(first.status, 'VALID');
    assert.strictEqual(first.persisted, true);
    assert(first.id && first.artifact_uid && first.snapshot_sha256);
    const firstRow = db.prepare(`SELECT * FROM production_evidence_snapshots WHERE id=?`).get(first.id);
    assert.strictEqual(firstRow.snapshot_contract_version, 2);
    assert.strictEqual(firstRow.snapshot_status, 'VALID');
    assert.strictEqual(firstRow.graph_snapshot_id, null, 'v2 must not depend on legacy graph_snapshots');
    assert.strictEqual(firstRow.process_code, processCode);
    assert.strictEqual(firstRow.graph_artifact_uid, anchors.graph);
    assert.strictEqual(firstRow.semantic_artifact_uid, anchors.field_semantics);
    assert.strictEqual(firstRow.unit_artifact_uid, anchors.units);
    assert.strictEqual(firstRow.constraint_artifact_uid, anchors.constraints);
    const firstContent = JSON.parse(firstRow.evidence_json);
    assert.strictEqual(firstContent.contract, 'production_evidence_snapshot.v2');
    assert.deepStrictEqual(firstContent.lineage_ids, [lineageId]);
    assert.strictEqual(firstContent.facts[0].value, 42);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE snapshot_contract_version=2").get().n, 1);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM artifact_versions WHERE kind='EVIDENCE_SNAPSHOT'").get().n, 1);

    if (process.env.COGNI_SYNTHETIC_W51 === '1') require('./v70-w51-lock-checks')({
      db,gate,artifacts,baseInput,first,firstRow,processCode,otherProcessCode,fieldCode,actor,taskId,batchId,
    });
    const idempotent = gate.createV2(baseInput());
    assert.deepStrictEqual(idempotent, first, 'same canonical facts must reuse the same snapshot/artifact');

    const noAnchor = gate.createV2(baseInput({ artifact_uids: null }));
    assert.strictEqual(noAnchor.status, 'REJECTED');
    assert(hasReason(noAnchor, 'C1_ANCHOR_REQUIRED'));
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE snapshot_contract_version=2").get().n, 1);

    const wrongWindow = gate.createV2(baseInput({ evidence_window: {
      start: '2026-08-01T03:00:00.000Z', end: '2026-08-01T04:00:00.000Z', timezone: 'UTC',
    } }));
    assert.strictEqual(wrongWindow.status, 'REJECTED');
    assert(hasReason(wrongWindow, 'C1_WINDOW_MISMATCH'));

    const wrongAnchor = gate.createV2(baseInput({ artifact_uids: { ...anchors, graph: otherAnchors.graph } }));
    assert.strictEqual(wrongAnchor.status, 'REJECTED');
    assert(hasReason(wrongAnchor, 'C1_ANCHOR_SCOPE_MISMATCH'));

    throwsCode(() => gate.createV2(baseInput({ actor_user_id: outsiderId, actor_name: outsider.name, actor_role: outsider.role })),
      'GOV_ACCESS_DENIED');

    db.prepare('UPDATE task_process_metric_values SET actual_value=? WHERE id=?').run(43, metricId);
    db.prepare('UPDATE data_lineage_records SET current_value_json=? WHERE id=?').run(JSON.stringify(43), lineageId);
    const beforeAuditFailure = db.prepare("SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE snapshot_contract_version=2").get().n;
    originalAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = () => { throw new Error('C1 injected audit failure'); };
    assert.throws(() => gate.createV2(baseInput({ supersedes_snapshot_id: first.id })), /C1 injected audit failure/);
    auditRepository.writeAuditLog = originalAudit;
    originalAudit = null;
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE snapshot_contract_version=2").get().n, beforeAuditFailure);
    assert.strictEqual(db.prepare('SELECT superseded_by_snapshot_id FROM production_evidence_snapshots WHERE id=?').get(first.id).superseded_by_snapshot_id, null);
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM artifact_versions WHERE kind='EVIDENCE_SNAPSHOT'").get().n, 1);

    const second = gate.createV2(baseInput({ supersedes_snapshot_id: first.id }));
    assert.strictEqual(second.status, 'VALID');
    assert.strictEqual(second.supersedes_snapshot_id, first.id);
    assert.strictEqual(db.prepare('SELECT superseded_by_snapshot_id FROM production_evidence_snapshots WHERE id=?').get(first.id).superseded_by_snapshot_id, second.id);
    assert.strictEqual(artifacts.get(first.artifact_uid, db).status, 'SUPERSEDED');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE snapshot_contract_version=2").get().n, 2);
    assert.deepStrictEqual(gate.createV2(baseInput({ supersedes_snapshot_id: first.id })), second);

    assert.throws(() => db.prepare('UPDATE production_evidence_snapshots SET snapshot_sha256=? WHERE id=?')
      .run('f'.repeat(64), second.id), /C1_SNAPSHOT_IMMUTABLE/);
    assert.throws(() => db.prepare('DELETE FROM production_evidence_snapshots WHERE id=?').run(second.id), /C1_SNAPSHOT_IMMUTABLE/);

    const propagation = artifacts.propagate({
      rootUid: anchors.graph, targetStatus: 'REVOKED', reason: 'C1 upstream graph revoked', actor: 'c1-test', trigger: 'C1_TEST',
    }, db);
    assert(propagation.changed >= 2, 'root and current evidence artifact must be invalidated');
    assert.strictEqual(artifacts.get(second.artifact_uid, db).status, 'REVOKED');
    const revoked = db.prepare('SELECT snapshot_status,invalidated_at,invalidation_reason FROM production_evidence_snapshots WHERE id=?').get(second.id);
    assert.strictEqual(revoked.snapshot_status, 'REVOKED');
    assert(revoked.invalidated_at);
    assert.strictEqual(revoked.invalidation_reason, 'C1 upstream graph revoked');
    assert.throws(() => db.prepare('UPDATE production_evidence_snapshots SET snapshot_status=? WHERE id=?').run('VALID', second.id), /C1_SNAPSHOT_STATUS_TRANSITION_INVALID/);

    console.log('V6.2 C1 authoritative snapshot v2 passed: fresh schema, facts, anchors, ACL, idempotency, supersede, rollback, invalidation');
  } finally {
    if (originalAudit) {
      try {
        const { auditRepository } = require(path.join(ROOT, 'dist/repositories/audit-repository'));
        auditRepository.writeAuditLog = originalAudit;
      } catch (_) { /* cleanup best effort */ }
    }
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
