'use strict';

/* V6.2 C2：CanonicalContextIR 四路编译、重放与外发边界。 */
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

function throwsCode(fn, code) {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert(error, `expected ${code} to throw`);
  assert(String(error.code || error.message).includes(code), `expected ${code}, got ${error.code || error.message}`);
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-c2-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'c2.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));
    const { productionEvidenceGateService: gate } = require(path.join(ROOT, 'dist/services/production-evidence-gate-service'));
    const { artifactVersionService: artifacts } = require(path.join(ROOT, 'dist/services/artifact-version-service'));
    const { governanceService: governance } = require(path.join(ROOT, 'dist/services/governance-service'));
    const { graphRepository } = require(path.join(ROOT, 'dist/repositories/graph-repository'));
    const { contextCompilerService: compiler } = require(path.join(ROOT, 'dist/services/context-compiler-service'));
    const { taskContextBuilder } = require(path.join(ROOT, 'dist/services/task-context-builder'));

    assert.strictEqual(Number(db.pragma('user_version', { simple: true })), migrations.LATEST_MIGRATION_VERSION);
    const processCode = 'C2-PC';
    const otherProcessCode = 'C2-OTHER-PC';
    const batchId = 'c2-batch';
    const fieldCode = 'C2-RAW-FIELD';
    const observedAt = '2026-08-01T01:30:00.000Z';
    const insertUser = db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`);
    const adminId = Number(insertUser.run('c2-admin', 'C2 Admin', 'test-hash', 'admin', NOW).lastInsertRowid);
    const actorId = Number(insertUser.run('c2-actor', 'C2 Actor', 'test-hash', 'operator', NOW).lastInsertRowid);
    const actor = { userId: actorId, name: 'C2 Actor', role: 'operator' };
    governance.grantAccess({ userId: adminId, name: 'C2 Admin', role: 'admin' }, actorId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: '*', scope: { process_code: processCode },
    });

    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      batchId, processCode, 'process', 'C2-001', '2026-08-01T00:00:00.000Z', '2026-08-01T12:00:00.000Z',
      'confirmed', 'A', actorId, NOW, NOW,
    );
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,standard_field_type,process_code)
      VALUES (?,?,?,?,?)`).run(fieldCode, 'C2 Raw Device Tag', 'kg/h', 'flow', processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,
       evidence_window_start,evidence_window_end,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'C2-TASK', 'C2 task', 'current_optimization', 'draft', 'C2 fixture', 'C2 fixture task', processCode, batchId,
      WINDOW.start, WINDOW.end, NOW, NOW,
    ).lastInsertRowid);
    const areaId = Number(db.prepare(`INSERT INTO task_device_areas
      (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`).run(taskId, 'C2-A', 'C2 area', 0).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages
      (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`)
      .run(taskId, areaId, 'C2-S', 'C2 stage', 0).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units
      (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`)
      .run(taskId, stageId, 'C2-U', 'C2 unit', 'unit', 0).lastInsertRowid);
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(taskId, stageId, unitId, fieldCode, 'C2 Raw Device Tag', 42, 'kg/h', observedAt);
    const lineageId = 'c2-lineage-raw';
    db.prepare(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
       current_value_json,unit,timestamp,quality_code,batch_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      lineageId, 'task', String(taskId), fieldCode, 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A',
      JSON.stringify(42), 'kg/h', observedAt, 'OK', batchId, NOW,
    );
    db.prepare(`INSERT INTO data_usage_links
      (lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES (?,?,?,?,?)`)
      .run(lineageId, 'task', String(taskId), 'C2 authoritative snapshot', NOW);

    const source = graphRepository.addNode({
      nodeType: 'source', displayName: 'C2 Raw Device Name', nodeCode: 'C2-RAW-TAG',
      processCode, linkedFieldCode: fieldCode, parentAreaCode: 'C2-AREA', parentStageCode: 'C2-STAGE',
    });
    const sink = graphRepository.addNode({
      nodeType: 'sink', displayName: 'C2 Product', nodeCode: 'C2-PROD', processCode,
    });
    graphRepository.addEdge({ fromNode: source.node_id, toNode: sink.node_id, edgeType: 'material', medium: 'C2 raw medium' });
    graphRepository.bindMetric({ node_id: source.node_id, field_code: fieldCode, sort_order: 0, is_external_send: 1 });
    const foreign = graphRepository.addNode({ nodeType: 'unit', displayName: 'C2 Foreign Process', nodeCode: 'C2-FOREIGN', processCode: otherProcessCode });
    assert(foreign.node_id);

    const primaryRows = artifacts.ensureCurrentAnchors(processCode, 'c2-fixture', db);
    const anchors = {
      graph: primaryRows.graph,
      field_semantics: primaryRows.semantics,
      units: primaryRows.units,
      constraints: primaryRows.constraints,
    };
    artifacts.ensureCurrentAnchors(otherProcessCode, 'c2-fixture', db);
    const snapshot = gate.createV2({
      task_id: taskId,
      batch_id: batchId,
      evidence_window: WINDOW,
      artifact_uids: anchors,
      actor_user_id: actorId,
      actor_name: actor.name,
      actor_role: actor.role,
    });
    assert.strictEqual(snapshot.status, 'VALID');

    const compiled = compiler.compile({ snapshotId: snapshot.id, processCode, batchId, anchorNodeId: source.node_id });
    const replay = compiler.compile({ snapshotId: snapshot.id, processCode, batchId, anchorNodeId: source.node_id });
    assert.strictEqual(compiled.canonical_hash, replay.canonical_hash, '同快照双编译必须同哈希');
    assert.strictEqual(compiled.ir.graph_revision.nodes.length, 2, 'IR 只含当前工艺节点');
    assert(!compiled.ir.graph_revision.nodes.some(node => node.node_id === foreign.node_id));
    for (const profile of ['INTERNAL_NUMERIC', 'INTERNAL_PHYSICS', 'UI_REPLAY', 'UI_ROOT_CAUSE', 'OUTBOUND_LLM']) {
      assert(compiled.projections[profile], `missing ${profile} projection`);
      assert(compiled.projections[profile].canonical_hash);
    }
    assert(compiled.ir.temporal_alignment.missing_policy_codes.includes('I4_LAG_POLICY_MISSING'));
    assert(compiled.ir.temporal_alignment.missing_policy_codes.includes('I4_MULTI_RATE_POLICY_MISSING'));
    const outboundText = JSON.stringify(compiled.projections.OUTBOUND_LLM);
    for (const forbidden of [fieldCode, 'C2 Raw Device Name', 'C2-RAW-TAG', lineageId, 'C2 raw medium']) {
      assert(!outboundText.includes(forbidden), `outbound leaked ${forbidden}`);
    }
    const rootCause = compiled.projections.UI_ROOT_CAUSE;
    assert(rootCause.data.nodes.some(node => node.node_id === source.node_id));
    const budgeted = compiler.compile({
      snapshotId: snapshot.id, processCode, batchId,
      profiles: ['UI_REPLAY'],
      budget: { max_nodes: 1, max_edges: 1, max_fields: 1, max_facts: 1, max_events: 1 },
    });
    assert(budgeted.projections.UI_REPLAY.excluded.some(item => item.reason.startsWith('BUDGET_MAX_')));
    assert.strictEqual(budgeted.projections.UI_REPLAY.budget.used_tokens,
      Math.ceil(budgeted.projections.UI_REPLAY.budget.used_bytes / 4));
    const viaBuilder = taskContextBuilder.compileCanonicalContext({ snapshotId: snapshot.id, processCode, batchId, profiles: ['INTERNAL_NUMERIC'] });
    assert(viaBuilder.projections.INTERNAL_NUMERIC);
    throwsCode(() => compiler.compile({ snapshotId: snapshot.id, processCode: otherProcessCode, batchId }), 'C2_PROCESS_MISMATCH');
    throwsCode(() => compiler.compile({ snapshotId: snapshot.id, processCode, batchId, anchorNodeId: 'missing-node' }), 'C2_ANCHOR_NODE_NOT_FOUND');

    console.log('V6.2 C2 CanonicalContextIR passed: immutable anchors, deterministic replay, process isolation, four-way projections, outbound redaction, budget evidence');
  } finally {
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
