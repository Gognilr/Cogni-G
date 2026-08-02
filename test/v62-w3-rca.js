'use strict';

/* V6.2 W3：异常传播与根因证据路径专项门 TC62-RCA。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-08-01T00:00:00.000Z';
const WINDOW = {
  start: '2026-08-01T01:00:00.000Z',
  end: '2026-08-01T03:00:00.000Z',
  timezone: 'UTC',
};
function throwsCode(fn, code) {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert(error, 'expected ' + code + ' to throw');
  assert(String(error.errorCode || error.code || error.message).includes(code),
    'expected ' + code + ', got ' + (error.errorCode || error.code || error.message));
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-w3-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'w3.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));
    const { graphRepository } = require(path.join(ROOT, 'dist/repositories/graph-repository'));
    const { eventRepository } = require(path.join(ROOT, 'dist/repositories/event-repository'));
    const { governanceService } = require(path.join(ROOT, 'dist/services/governance-service'));
    const { productionEvidenceGateService } = require(path.join(ROOT, 'dist/services/production-evidence-gate-service'));
    const { artifactVersionService } = require(path.join(ROOT, 'dist/services/artifact-version-service'));
    const { rootCauseEvidencePathService } = require(path.join(ROOT, 'dist/services/root-cause-evidence-path-service'));

    assert.strictEqual(Number(db.pragma('user_version', { simple: true })), migrations.LATEST_MIGRATION_VERSION);
    const processCode = 'W3-PC';
    const foreignProcessCode = 'W3-FOREIGN-PC';
    const batchId = 'W3-BATCH';
    const fieldCode = 'W3-ANOMALY';
    const insertUser = db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`);
    const adminId = Number(insertUser.run('w3-admin', 'W3 Admin', 'test-hash', 'admin', NOW).lastInsertRowid);
    const actorId = Number(insertUser.run('w3-actor', 'W3 Actor', 'test-hash', 'operator', NOW).lastInsertRowid);
    governanceService.grantAccess({ userId: adminId, name: 'W3 Admin', role: 'admin' }, actorId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: '*', scope: { process_code: processCode },
    });
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      batchId, processCode, 'process', 'W3-001', '2026-08-01T00:00:00.000Z', '2026-08-01T04:00:00.000Z',
      'confirmed', 'A', actorId, NOW, NOW,
    );
    db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES (?,?)`).run(processCode, 'W3 工艺');
    db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES (?,?)`).run(foreignProcessCode, 'W3 外工艺');
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,standard_field_type,process_code,variable_role,is_manipulable)
      VALUES (?,?,?,?,?,?,?)`).run(fieldCode, 'W3 异常温度', 'C', 'temperature', processCode, 'PV', 0);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,
       evidence_window_start,evidence_window_end,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'W3-TASK', 'W3 RCA task', 'current_optimization', 'draft', 'W3 fixture', 'W3 anomaly',
      processCode, batchId, WINDOW.start, WINDOW.end, NOW, NOW,
    ).lastInsertRowid);
    const areaId = Number(db.prepare(`INSERT INTO task_device_areas
      (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`).run(taskId, 'W3-A', 'W3 area', 0).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages
      (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`)
      .run(taskId, areaId, 'W3-S', 'W3 stage', 0).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units
      (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`)
      .run(taskId, stageId, 'W3-U', 'W3 unit', 'unit', 0).lastInsertRowid);
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(taskId, stageId, unitId, fieldCode, 'W3 异常温度', 120, 'C', '2026-08-01T01:30:00.000Z');
    const lineageId = 'w3-lineage-anomaly';
    db.prepare(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
       current_value_json,unit,timestamp,quality_code,batch_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      lineageId, 'task', String(taskId), fieldCode, 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A',
      JSON.stringify(120), 'C', '2026-08-01T01:30:00.000Z', 'HIGH', batchId, NOW,
    );
    db.prepare(`INSERT INTO data_usage_links
      (lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES (?,?,?,?,?)`)
      .run(lineageId, 'task', String(taskId), 'W3 authoritative snapshot', NOW);

    const upstream = graphRepository.addNode({
      nodeType: 'source', displayName: 'W3 upstream feed', nodeCode: 'W3-SRC',
      processCode, linkedFieldCode: 'W3-UPSTREAM',
    });
    const anchor = graphRepository.addNode({
      nodeType: 'unit', displayName: 'W3 anomaly unit', nodeCode: 'W3-UNIT',
      processCode, linkedFieldCode: fieldCode,
    });
    const downstream = graphRepository.addNode({
      nodeType: 'sink', displayName: 'W3 product', nodeCode: 'W3-SINK', processCode,
    });
    const controller = graphRepository.addNode({
      nodeType: 'sensor', displayName: 'W3 controller', nodeCode: 'W3-CTRL', processCode,
    });
    graphRepository.addEdge({ fromNode: upstream.node_id, toNode: anchor.node_id, edgeType: 'material', medium: 'W3 feed' });
    graphRepository.addEdge({ fromNode: anchor.node_id, toNode: downstream.node_id, edgeType: 'energy', medium: 'W3 heat' });
    graphRepository.addEdge({ fromNode: controller.node_id, toNode: anchor.node_id, edgeType: 'signal', medium: 'W3 control' });
    graphRepository.bindMetric({ node_id: anchor.node_id, field_code: fieldCode });
    const foreign = graphRepository.addNode({ nodeType: 'unit', displayName: 'W3 foreign', nodeCode: 'W3-FOREIGN', processCode: foreignProcessCode });
    assert(foreign.node_id);

    eventRepository.create({
      task_id: taskId,
      process_code: processCode,
      production_batch_id: batchId,
      event_type: 'instrument_fault',
      severity: 'critical',
      started_at: '2026-08-01T01:45:00.000Z',
      ended_at: '2026-08-01T02:00:00.000Z',
      affected_node_ids_json: JSON.stringify([anchor.node_id]),
      description: 'W3 fixture instrument fault',
      source: 'manual',
      confirmation_status: 'CONFIRMED',
      root_cause_status: 'UNKNOWN',
      created_by: 'W3 Actor',
    });
    db.prepare(`INSERT INTO causal_edges
      (parent,child,p_value,sample_count,edge_type,field_code,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run('W3 upstream cause', 'W3 anomaly', 0.82, 24, 'inferred', fieldCode, NOW);
    db.prepare(`INSERT OR REPLACE INTO ml_prediction_results
      (task_id,prediction_json,shap_json,anomaly_flags_json,model_version,computed_at)
      VALUES (?,?,?,?,?,?)`).run(
      taskId, '{}',
      JSON.stringify({ top_features: [{ field_code: fieldCode, feature_name: 'W3 异常温度', shap_value: -2.5 }] }),
      '[]', 'w3-model-1', NOW,
    );

    const anchors = artifactVersionService.ensureCurrentAnchors(processCode, 'w3-fixture', db);
    const snapshot = productionEvidenceGateService.createV2({
      task_id: taskId,
      batch_id: batchId,
      evidence_window: WINDOW,
      artifact_uids: {
        graph: anchors.graph,
        field_semantics: anchors.semantics,
        units: anchors.units,
        constraints: anchors.constraints,
      },
      actor_user_id: actorId,
      actor_name: 'W3 Actor',
      actor_role: 'operator',
    });
    assert.strictEqual(snapshot.status, 'VALID');

    const result = rootCauseEvidencePathService.build({
      snapshotId: snapshot.id,
      processCode,
      batchId,
      anchorNodeId: anchor.node_id,
      taskId,
      maxDepth: 3,
    }, db);
    assert.strictEqual(result.contract, 'root_cause_evidence_path.v1');
    assert.strictEqual(result.anchor.node_id, anchor.node_id);
    assert(result.paths.some(path => path.direction === 'UPSTREAM'));
    assert(result.paths.some(path => path.direction === 'DOWNSTREAM'));
    assert(result.paths.some(path => path.evidence_links.some(link => link.evidence_type === 'PHYSICAL_FLOW')));
    assert(result.paths.some(path => path.evidence_links.some(link => link.evidence_type === 'CONTROL_RELATION')));
    assert.strictEqual(result.events.length, 1);
    assert.strictEqual(result.model_attributions.length, 1);
    assert.strictEqual(result.model_attributions[0].claim_level, 'INFERRED');
    assert.strictEqual(result.causal_evidence.length, 1);
    assert.strictEqual(result.causal_evidence[0].claim_level, 'INFERRED');
    assert.strictEqual(result.evidence_summary.causal_validated, 0, '现有 BBN 边不可升级为已验证因果');
    assert(result.blocked_reasons.some(reason => reason.code === 'I4_LAG_POLICY_MISSING'));
    assert(!result.retrieval.node_ids.includes(foreign.node_id), 'C3 结果不得混入外工艺节点');
    assert(result.projection.canonical_hash);
    const replay = rootCauseEvidencePathService.build({
      snapshotId: snapshot.id, processCode, batchId, anchorNodeId: anchor.node_id, taskId, maxDepth: 3,
    }, db);
    assert.strictEqual(result.canonical_hash, replay.canonical_hash, '同快照同锚点必须稳定哈希');
    throwsCode(() => rootCauseEvidencePathService.build({
      snapshotId: snapshot.id, processCode: foreignProcessCode, anchorNodeId: anchor.node_id,
    }, db), 'RCA_PROCESS_MISMATCH');
    throwsCode(() => rootCauseEvidencePathService.build({
      snapshotId: snapshot.id, processCode, anchorNodeId: foreign.node_id,
    }, db), 'RCA_ANCHOR_NOT_IN_SNAPSHOT');
    throwsCode(() => rootCauseEvidencePathService.build({
      snapshotId: snapshot.id, processCode, anchorFieldCode: 'W3-NOT-IN-SNAPSHOT',
    }, db), 'RCA_ANCHOR_FIELD_NOT_IN_SNAPSHOT');

    const contractSource = fs.readFileSync(path.join(ROOT, 'src/shared/contracts/root-cause-evidence.ts'), 'utf8');
    const serviceSource = fs.readFileSync(path.join(ROOT, 'src/services/root-cause-evidence-path-service.ts'), 'utf8');
    const ipcSource = fs.readFileSync(path.join(ROOT, 'src/main/ipc/graph.ts'), 'utf8');
    const preloadSource = fs.readFileSync(path.join(ROOT, 'src/main/preload.ts'), 'utf8');
    const pageSource = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/page-process-graph.js'), 'utf8');
    assert(contractSource.includes('CAUSAL_HYPOTHESIS') && contractSource.includes('CAUSAL_VALIDATED')
      && contractSource.includes('lag_seconds') && contractSource.includes('applicable_scope'));
    assert(serviceSource.includes('contextRetrievalService.retrieve')
      && serviceSource.includes("graphProjectionService.project(ir, 'UI_ROOT_CAUSE'")
      && serviceSource.includes('SHAP 是模型归因，不是统计因果或现场确认'));
    assert(ipcSource.includes("ipcMain.handle('graph:rootCausePath'") && ipcSource.includes('rootCausePathSchema'));
    assert(preloadSource.includes('rootCausePath') && pageSource.includes('pgRootCausePanel')
      && pageSource.includes('pg.runRootCausePath'));

    console.log('V6.2 W3 RCA passed: 8/8');
  } finally {
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
