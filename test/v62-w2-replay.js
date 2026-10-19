'use strict';

/* V6.2 W2：权威快照回放、时间分桶、证据 lane 与失效安全反例。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-08-01T00:00:00.000Z';
const WINDOW = { start: '2026-08-01T01:00:00.000Z', end: '2026-08-01T05:00:00.000Z', timezone: 'UTC' };

function expectCode(fn, code) {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert(error, `expected ${code} to throw`);
  assert(String(error.errorCode || error.code || error.message).includes(code), `expected ${code}, got ${error.errorCode || error.code || error.message}`);
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-w2-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'w2.db'));
    const db = database.getDatabase();
    const { graphRepository } = require(path.join(ROOT, 'dist/repositories/graph-repository'));
    const { productionEvidenceGateService: gate } = require(path.join(ROOT, 'dist/services/production-evidence-gate-service'));
    const { artifactVersionService: artifacts } = require(path.join(ROOT, 'dist/services/artifact-version-service'));
    const { governanceService: governance } = require(path.join(ROOT, 'dist/services/governance-service'));
    const { graphReplayService: replay } = require(path.join(ROOT, 'dist/services/graph-replay-service'));

    const insertUser = db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`);
    const actorId = Number(insertUser.run('w2-admin', 'W2 Admin', 'test-hash', 'admin', NOW).lastInsertRowid);
    const actor = { userId: actorId, name: 'W2 Admin', role: 'admin' };
    const processCode = 'W2-PC';
    const fieldCode = 'W2-FLOW';
    const goldenFieldCode = 'W2-FLOW';
    db.prepare(`INSERT INTO process_defs (process_code,process_name,industry,is_builtin,created_at,updated_at)
      VALUES (?,?,?,0,?,?)`).run(processCode, 'W2 Replay Fixture', 'test', NOW, NOW);
    const createBatch = (id, no) => db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, processCode, 'process', no, '2026-08-01T00:00:00.000Z', '2026-08-01T06:00:00.000Z', 'confirmed', 'A', actorId, NOW, NOW);
    createBatch('w2-current-batch', 'W2-CURRENT');
    createBatch('w2-golden-batch', 'W2-GOLDEN');
    governance.grantAccess(actor, actorId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: '*', scope: { process_code: processCode },
    });
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,process_code)
      VALUES (?,?,?,?,?)`).run(fieldCode, 'W2 Flow', 'kg/h', 'flow', processCode);
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,process_code)
      VALUES (?,?,?,?,?)`).run('W2-LAB', 'W2 Lab', '%', 'ratio', processCode);

    const source = graphRepository.addNode({ nodeType: 'source', displayName: 'W2 Source', nodeCode: 'W2-SOURCE', processCode, linkedFieldCode: fieldCode });
    const sink = graphRepository.addNode({ nodeType: 'sink', displayName: 'W2 Sink', nodeCode: 'W2-SINK', processCode });
    graphRepository.addEdge({ fromNode: source.node_id, toNode: sink.node_id, edgeType: 'material', medium: 'W2 medium' });
    graphRepository.bindMetric({ node_id: source.node_id, field_code: fieldCode, sort_order: 0, is_external_send: 1 });
    const anchorRows = artifacts.ensureCurrentAnchors(processCode, 'w2-fixture', db);
    const anchors = {
      graph: anchorRows.graph,
      field_semantics: anchorRows.semantics,
      units: anchorRows.units,
      constraints: anchorRows.constraints,
    };

    const createTask = (code, batchId, value) => {
      const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,
         evidence_window_start,evidence_window_end,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, code, 'current_optimization', 'draft', 'W2 fixture', 'W2 fixture', processCode, batchId,
        WINDOW.start, WINDOW.end, NOW, NOW).lastInsertRowid);
      const area = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`)
        .run(taskId, `${code}-A`, `${code} area`, 0).lastInsertRowid);
      const stage = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`)
        .run(taskId, area, `${code}-S`, `${code} stage`, 0).lastInsertRowid);
      const unit = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`)
        .run(taskId, stage, `${code}-U`, `${code} unit`, 'unit', 0).lastInsertRowid);
      db.prepare(`INSERT INTO task_process_metric_values
        (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(taskId, stage, unit, fieldCode, 'W2 Flow', value, 'kg/h', '2026-08-01T03:00:00.000Z');
      const lineageId = `${code}-lineage`;
      db.prepare(`INSERT INTO data_lineage_records
        (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
         current_value_json,unit,timestamp,quality_code,batch_id,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        lineageId, 'task', String(taskId), fieldCode, 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A', JSON.stringify(value), 'kg/h',
        '2026-08-01T03:00:00.000Z', 'OK', batchId, NOW,
      );
      db.prepare(`INSERT INTO data_usage_links (lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES (?,?,?,?,?)`)
        .run(lineageId, 'task', String(taskId), 'W2 authoritative snapshot', NOW);
      return { taskId, stage };
    };
    const goldenTask = createTask('W2-GOLDEN-TASK', 'w2-golden-batch', 40).taskId;
    const current = createTask('W2-CURRENT-TASK', 'w2-current-batch', 50);
    db.prepare(`INSERT INTO golden_batches (task_id,production_batch_id,label,pinned_at,is_active)
      VALUES (?,?,?,?,1)`).run(goldenTask, 'w2-golden-batch', 'W2 explicit golden', NOW);

    db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('w2.csv', 'w2-file-sha', 4, WINDOW.start, WINDOW.end, 'imported', 'W2', NOW);
    const importBatchId = Number(db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('w2-file-sha').batch_id);
    const seedCanonicalHistorianFixture = require('./helpers/canonical-historian-fixture');
    seedCanonicalHistorianFixture(db, {
      batchId: importBatchId,
      processCode,
      fieldCode,
      readings: [
        { sampledAt: '2026-08-01T01:10:00', value: 10 },
        { sampledAt: '2026-08-01T02:10:00', value: 20 },
        { sampledAt: '2026-08-01T03:10:00', value: 30 },
        { sampledAt: '2026-08-01T04:10:00', value: 40 },
      ],
    });
    db.prepare(`INSERT INTO process_events(task_id,event_type,severity,started_at,ended_at,description,source,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(current.taskId, 'feed_change', 'warning', '2026-08-01T02:30:00.000Z', '2026-08-01T02:40:00.000Z', 'W2 event', 'manual', NOW);
    db.prepare(`INSERT INTO task_data_quality_flags(task_id,field_code,quality_type,quality_note,affected_duration_minutes)
      VALUES (?,?,?,?,?)`).run(current.taskId, fieldCode, 'outlier', 'W2 quality', 5);
    db.prepare(`INSERT INTO task_product_result_values
      (task_id,field_code,field_name,current_value_number,actual_value_number,unit,sampled_at,grade_result,conclusion_flag)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(current.taskId, 'W2-LAB', 'W2 Lab', 7, 7, '%', '2026-08-01T03:30:00.000Z', 'A', 'PASS');
    db.prepare(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
       current_value_json,unit,timestamp,quality_code,batch_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'w2-lab-lineage', 'task_product_result', String(current.taskId), 'W2-LAB', 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A',
      JSON.stringify(7), '%', '2026-08-01T03:30:00.000Z', 'OK', 'w2-current-batch', NOW,
    );
    db.prepare(`INSERT INTO data_usage_links (lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES (?,?,?,?,?)`)
      .run('w2-lab-lineage', 'task', String(current.taskId), 'W2 authoritative snapshot', NOW);

    const definitionSha = 'a'.repeat(64);
    db.prepare(`INSERT INTO reconciliation_models
      (id,process_code,name,version,input_definition_json,output_definition_json,tolerance,status,created_at,
       contract_version,definition_v2_json,definition_sha256,system_boundary,valid_from,valid_until,
       requested_by,requested_by_user_id,approved_by,approved_by_user_id,approved_at,model_series_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'w2-model', processCode, 'W2 model', 1, '[]', '[]', 0.05, 'active', NOW,
      2, JSON.stringify({ process_code: processCode, input_definition: [], output_definition: [] }), definitionSha,
      'W2 boundary', '2025-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z',
      'W2 Admin', actorId, 'W2 Approver', actorId + 1, NOW, 'w2-series',
    );
    db.prepare(`INSERT INTO reconciliation_runs
      (id,model_id,batch_id,status,residuals_json,adjusted_values_json,created_at,classification,model_version,model_definition_sha256,window_start,window_end)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('w2-run', 'w2-model', 'w2-current-batch', 'PASSED',
      JSON.stringify({ labels: [fieldCode], residuals: [-1.5], z_scores: [-2] }),
      JSON.stringify({ labels: [fieldCode], adjustments: [-2] }), '2026-08-01T03:45:00.000Z', 'PASSED', 1, definitionSha, WINDOW.start, WINDOW.end);

    const goldenSnapshot = gate.createV2({ task_id: goldenTask, batch_id: 'w2-golden-batch', evidence_window: WINDOW, artifact_uids: anchors, actor_user_id: actorId, actor_name: actor.name, actor_role: actor.role });
    assert.strictEqual(goldenSnapshot.status, 'VALID', JSON.stringify(goldenSnapshot));
    const currentSnapshot = gate.createV2({
      task_id: current.taskId, batch_id: 'w2-current-batch', evidence_window: WINDOW, artifact_uids: anchors,
      reconciliation_run_ids: ['w2-run'], consumer_refs: { golden_evidence_snapshot_id: goldenSnapshot.id },
      actor_user_id: actorId, actor_name: actor.name, actor_role: actor.role,
    });
    assert.strictEqual(currentSnapshot.status, 'VALID', JSON.stringify(currentSnapshot));
    const originalTimezone = process.env.TZ;
    let utcMetric;
    let tokyoMetric;
    try {
      process.env.TZ = 'UTC';
      const utcTimeline = replay.replay({ snapshotId: currentSnapshot.id, bucketCount: 8 });
      utcMetric = utcTimeline.lanes.metrics[0];
      process.env.TZ = 'Asia/Tokyo';
      const tokyoTimeline = replay.replay({ snapshotId: currentSnapshot.id, bucketCount: 8 });
      tokyoMetric = tokyoTimeline.lanes.metrics[0];
    } finally {
      if (originalTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimezone;
    }
    assert.deepStrictEqual(tokyoMetric, utcMetric, 'GRAPH_REPLAY_CANONICAL_WALL_TIME_INDEPENDENT_OF_HOST_TZ');
    const timeline = replay.replay({ snapshotId: currentSnapshot.id, bucketCount: 8 });
    assert.strictEqual(timeline.contract, 'graph_replay_timeline.v1');
    assert.strictEqual(timeline.raw_points_externalized, false);
    assert.strictEqual(timeline.authority.process_code, processCode);
    assert(timeline.projection.profile === 'UI_REPLAY' && timeline.projection.canonical_hash);
    assert.strictEqual(timeline.lanes.metrics[0].source, 'LOCAL_HISTORIAN_AGGREGATE');
    assert(timeline.lanes.metrics[0].buckets.some(bucket => bucket.min === 10 && bucket.max === 10));
    assert.strictEqual(timeline.lanes.events.length, 1);
    assert.strictEqual(timeline.lanes.quality.length, 1);
    assert.strictEqual(timeline.lanes.lab.length, 1);
    assert(timeline.lanes.reconciliation.some(point => point.field_code === fieldCode && point.residual === -1.5 && point.adjustment === -2));
    assert.strictEqual(timeline.lanes.golden.status, 'AVAILABLE');
    assert(timeline.lanes.golden.points.some(point => point.field_code === fieldCode && point.value === 40 && point.delta === 10));
    assert(!JSON.stringify(timeline).includes('historian_samples'), 'raw historian table identity must not cross replay response');

    const viewport = replay.replay({ snapshotId: currentSnapshot.id, windowStart: '2026-08-01T02:00:00.000Z', windowEnd: '2026-08-01T04:00:00.000Z', bucketCount: 8 });
    assert.strictEqual(viewport.window.selected.source, 'VIEWPORT');
    expectCode(() => replay.replay({ snapshotId: currentSnapshot.id, windowStart: '2026-07-31T23:00:00.000Z', windowEnd: '2026-08-01T02:00:00.000Z' }), 'REPLAY_WINDOW_OUTSIDE_EVIDENCE');
    expectCode(() => replay.replay({ snapshotId: currentSnapshot.id, windowStart: WINDOW.start }), 'REPLAY_WINDOW_BOUNDS_REQUIRED');
    expectCode(() => replay.replay({ snapshotId: currentSnapshot.id, windowStart: WINDOW.start, windowEnd: WINDOW.end, anchorNodeId: 'missing-node' }), 'C2_ANCHOR_NODE_NOT_FOUND');
    db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
      VALUES (?,?,?,?,?,?,?,?)`).run('w2-legacy', current.taskId, 'w2-current-batch', 'CONDITIONAL', 'A', '{}', NOW, 'SERVER_DB_FACTS');
    expectCode(() => replay.replay({ snapshotId: 'w2-legacy' }), 'EVIDENCE_SNAPSHOT_CONTRACT_UNSUPPORTED');

    console.log('V6.2 W2 replay passed: C1 UI_REPLAY projection, local bucket aggregation, event/quality/lab/reconciliation/golden lanes, viewport and fail-closed boundaries');
  } finally {
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
