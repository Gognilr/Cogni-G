'use strict';

/* V6.2 I5：条件匹配黄金批次族、准入、包络和 I1/W2 显式引用回放。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-08-01T00:00:00.000Z';
const WINDOW = { start: '2026-08-01T01:00:00.000Z', end: '2026-08-01T05:00:00.000Z', timezone: 'UTC' };
const MATCH = {
  product_code: 'I5-PRODUCT-A', recipe_code: 'I5-RECIPE-A', feed_family: 'I5-FEED-A',
  load_band: 'normal', season: 'summer', utility_regime: 'UTILITY-A',
  catalyst_age_band: 'CYCLE-1', equipment_age_band: 'EQUIP-1', cycle_phase: 'FILL',
  active_train: 'TRAIN-A', operating_mode: 'STEADY', load_value: 100, cycle_phase_hours: 8,
};
const ADMISSION = {
  data_quality_status: 'PASS', balance_status: 'PASS', safety_status: 'PASS',
  economic_status: 'EXPLAINABLE', anomaly_status: 'CLOSED', authenticity_status: 'VERIFIED',
  unresolved_anomaly_count: 0, anomalies_closed: true,
};

function expectCode(fn, code) {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert(error, `expected ${code} to throw`);
  assert(String(error.errorCode || error.code || error.message).includes(code), `expected ${code}, got ${error.errorCode || error.code || error.message}`);
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-i5-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'i5.db'));
    const db = database.getDatabase();
    const { graphRepository } = require(path.join(ROOT, 'dist/repositories/graph-repository'));
    const { productionEvidenceGateService: gate } = require(path.join(ROOT, 'dist/services/production-evidence-gate-service'));
    const { artifactVersionService: artifacts } = require(path.join(ROOT, 'dist/services/artifact-version-service'));
    const { governanceService: governance } = require(path.join(ROOT, 'dist/services/governance-service'));
    const { goldenCohortService } = require(path.join(ROOT, 'dist/services/golden-cohort-service'));
    const { graphDataOverlayService } = require(path.join(ROOT, 'dist/services/graph-data-overlay-service'));
    const { graphReplayService } = require(path.join(ROOT, 'dist/services/graph-replay-service'));

    const processCode = 'I5-PC';
    const fieldCode = 'I5-TEMP';
    db.prepare('INSERT INTO process_defs (process_code,process_name,industry) VALUES (?,?,?)')
      .run(processCode, 'I5 Golden Fixture', 'test');
    const insertUser = db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`);
    const actorId = Number(insertUser.run('i5-admin', 'I5 Admin', 'test-hash', 'admin', NOW).lastInsertRowid);
    const actor = { userId: actorId, name: 'I5 Admin', role: 'admin' };
    governance.grantAccess(actor, actorId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: '*', scope: { process_code: processCode },
    });

    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,process_code)
      VALUES (?,?,?,?,?)`).run(fieldCode, 'I5 temperature', '℃', 'temperature', processCode);
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,process_code)
      VALUES (?,?,?,?,?)`).run('I5-PRODUCT', 'I5 product quality', '%', 'quality', processCode);
    const node = graphRepository.addNode({ nodeType: 'reactor', displayName: 'I5 reactor', nodeCode: 'I5-R1', processCode, linkedFieldCode: fieldCode });
    graphRepository.bindMetric({ node_id: node.node_id, field_code: fieldCode, sort_order: 0, is_external_send: 1 });
    const anchorRows = artifacts.ensureCurrentAnchors(processCode, 'i5-fixture', db);
    const anchors = { graph: anchorRows.graph, field_semantics: anchorRows.semantics, units: anchorRows.units, constraints: anchorRows.constraints };

    const insertBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,product_code,data_quality_grade,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    const createBatch = (id, no, product = 'I5-PRODUCT-A') => insertBatch.run(
      id, processCode, 'process', no, '2026-08-01T00:00:00.000Z', '2026-08-01T06:00:00.000Z', 'confirmed', product, 'A', actorId, NOW, NOW,
    );
    createBatch('i5-current-batch', 'I5-CURRENT');
    createBatch('i5-gold-1', 'I5-GOLD-1');
    createBatch('i5-gold-2', 'I5-GOLD-2');
    createBatch('i5-wrong-load', 'I5-WRONG-LOAD');
    createBatch('i5-wrong-feed', 'I5-WRONG-FEED');

    const taskStructures = new Map();
    const createTask = (code, batchId, value, context, admission = ADMISSION) => {
      const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,task_status,feedback_status,creator_name,target_summary,process_code,production_batch_id,
         evidence_window_start,evidence_window_end,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        code, code, 'current_optimization', 'review_completed', 'completed', 'I5 fixture', 'I5 fixture', processCode, batchId,
        WINDOW.start, WINDOW.end, NOW, NOW,
      ).lastInsertRowid);
      const area = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`)
        .run(taskId, `${code}-A`, `${code} area`, 0).lastInsertRowid);
      const stage = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`)
        .run(taskId, area, `${code}-S`, `${code} stage`, 0).lastInsertRowid);
      const unit = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`)
        .run(taskId, stage, `${code}-U`, `${code} unit`, 'reactor', 0).lastInsertRowid);
      db.prepare(`INSERT INTO task_process_metric_values
        (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(taskId, stage, unit, fieldCode, 'I5 temperature', value, '℃', '2026-08-01T03:00:00.000Z');
      db.prepare(`INSERT INTO task_product_result_values
        (task_id,field_code,field_name,current_value_number,actual_value_number,unit,sampled_at,grade_result,conclusion_flag)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(taskId, 'I5-PRODUCT', 'I5 product quality', 90, 90, '%', '2026-08-01T03:30:00.000Z', 'A', 'PASS');
      for (const [lineageId, codeField, lineValue, unitValue, entityType, at] of [
        [`${code}-temp-lineage`, fieldCode, value, '℃', 'task', '2026-08-01T03:00:00.000Z'],
        [`${code}-product-lineage`, 'I5-PRODUCT', 90, '%', 'task_product_result', '2026-08-01T03:30:00.000Z'],
      ]) {
        db.prepare(`INSERT INTO data_lineage_records
          (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
           current_value_json,unit,timestamp,quality_code,batch_id,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          lineageId, entityType, String(taskId), codeField, 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A', JSON.stringify(lineValue), unitValue, at, 'OK', batchId, NOW,
        );
        db.prepare(`INSERT INTO data_usage_links (lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES (?,?,?,?,?)`)
          .run(lineageId, 'task', String(taskId), 'I5 authoritative snapshot', NOW);
      }
      return { taskId, context, admission };
    };

    const contextFor = (overrides = {}) => ({ ...MATCH, ...overrides });
    const gold1 = createTask('I5-GOLD-TASK-1', 'i5-gold-1', 10, contextFor());
    const gold2 = createTask('I5-GOLD-TASK-2', 'i5-gold-2', 20, contextFor({ load_value: 110 }));
    const wrongLoad = createTask('I5-WRONG-LOAD-TASK', 'i5-wrong-load', 99, contextFor({ load_band: 'high', load_value: 180 }));
    const wrongFeed = createTask('I5-WRONG-FEED-TASK', 'i5-wrong-feed', 77, contextFor({ feed_family: 'I5-FEED-B' }));
    const current = createTask('I5-CURRENT-TASK', 'i5-current-batch', 30, contextFor());
    for (const task of [gold1, gold2, wrongLoad, wrongFeed]) {
      const batchId = task === gold1 ? 'i5-gold-1' : task === gold2 ? 'i5-gold-2' : task === wrongLoad ? 'i5-wrong-load' : 'i5-wrong-feed';
      db.prepare(`INSERT INTO golden_batches (task_id,production_batch_id,label,pinned_at,is_active) VALUES (?,?,?,?,1)`)
        .run(task.taskId, batchId, task.taskId === wrongLoad ? 'wrong load' : task.taskId === wrongFeed ? 'wrong feed' : 'eligible', NOW);
    }

    const createSnapshot = (task, refs) => {
      const result = gate.createV2({
        task_id: task.taskId,
        batch_id: task === gold1 ? 'i5-gold-1' : task === gold2 ? 'i5-gold-2' : task === wrongLoad ? 'i5-wrong-load' : task === wrongFeed ? 'i5-wrong-feed' : 'i5-current-batch',
        evidence_window: WINDOW,
        artifact_uids: anchors,
        consumer_refs: refs,
        actor_user_id: actorId,
        actor_name: actor.name,
        actor_role: actor.role,
      });
      assert.strictEqual(result.status, 'VALID', JSON.stringify(result));
      return result;
    };
    const sharedRefs = task => ({ golden_match_context: task.context, golden_admission: task.admission });
    const gold1Snapshot = createSnapshot(gold1, sharedRefs(gold1));
    const gold2Snapshot = createSnapshot(gold2, sharedRefs(gold2));
    createSnapshot(wrongLoad, sharedRefs(wrongLoad));
    createSnapshot(wrongFeed, sharedRefs(wrongFeed));
    const currentSnapshot = createSnapshot(current, sharedRefs(current));

    const built = goldenCohortService.buildForSnapshot(currentSnapshot.id, db);
    assert.strictEqual(built.status, 'READY');
    assert.strictEqual(built.sample_batch_count, 2);
    assert.deepStrictEqual(built.members.map(item => item.snapshot_id).sort(), [gold1Snapshot.id, gold2Snapshot.id].sort());
    assert(built.exclusion_reasons.some(item => item.code === 'CONDITION_MISMATCH' && item.dimension === 'load_band'));
    assert(built.exclusion_reasons.some(item => item.code === 'CONDITION_MISMATCH' && item.dimension === 'feed_family'));
    const envelope = built.envelopes.find(item => item.field_code === fieldCode);
    assert(envelope);
    assert.strictEqual(envelope.median, 15);
    assert.strictEqual(envelope.n, 2);
    assert.strictEqual(envelope.p25, 12.5);
    assert.strictEqual(envelope.p75, 17.5);
    assert.strictEqual(built.reference.contract, 'golden_cohort.v1');

    const superseded = gate.createV2({
      task_id: current.taskId,
      batch_id: 'i5-current-batch',
      evidence_window: WINDOW,
      artifact_uids: anchors,
      consumer_refs: { ...sharedRefs(current), golden_cohort: built.reference },
      supersedes_snapshot_id: currentSnapshot.id,
      actor_user_id: actorId,
      actor_name: actor.name,
      actor_role: actor.role,
    });
    assert.strictEqual(superseded.status, 'VALID', JSON.stringify(superseded));
    const resolved = goldenCohortService.resolveReference(superseded.id, built.reference, db);
    assert.strictEqual(resolved.ok, true);
    assert.strictEqual(resolved.selection.status, 'READY');
    assert.strictEqual(resolved.selection.selection_sha256, built.selection_sha256);
    const tampered = JSON.parse(JSON.stringify(built.reference));
    tampered.members[0].condition_distance += 1;
    const bad = goldenCohortService.resolveReference(superseded.id, tampered, db);
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.code, 'GOLDEN_COHORT_HASH_MISMATCH');

    const overlay = graphDataOverlayService.get(superseded.id);
    const slot = overlay.nodes.find(item => item.node_id === node.node_id).metric_slots.find(item => item.field_code === fieldCode);
    assert.strictEqual(overlay.golden_reference.status, 'COHORT_AVAILABLE');
    assert.strictEqual(overlay.golden_reference.sample_batch_count, 2);
    assert.strictEqual(slot.golden_value, 15);
    assert.strictEqual(slot.golden_delta, 15);
    assert.strictEqual(slot.golden_sample_count, 2);
    assert.strictEqual(slot.golden_envelope.p25, 12.5);
    const accessRoots = graphDataOverlayService.resolveAccessBatchIds(superseded.id).sort();
    assert.deepStrictEqual(accessRoots, ['i5-current-batch', 'i5-gold-1', 'i5-gold-2'].sort());

    const timeline = graphReplayService.replay({ snapshotId: superseded.id, bucketCount: 8 }, db);
    assert.strictEqual(timeline.lanes.golden.status, 'COHORT_AVAILABLE');
    assert.strictEqual(timeline.lanes.golden.sample_batch_count, 2);
    assert(timeline.lanes.golden.points.some(item => item.field_code === fieldCode && item.value === 15 && item.delta === 15));
    const replayRoots = graphReplayService.resolveAccessBatchIds(superseded.id, db).sort();
    assert.deepStrictEqual(replayRoots, accessRoots);

    expectCode(() => goldenCohortService.buildForSnapshot('missing-snapshot', db), 'GOLDEN_SOURCE_SNAPSHOT_NOT_FOUND');
    console.log('V6.2 I5 golden cohort passed: condition matching, admission, independent-batch envelopes, explicit C1 reference, I1 overlay and W2 replay');
  } finally {
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });

