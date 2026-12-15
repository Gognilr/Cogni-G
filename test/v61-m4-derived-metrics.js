'use strict';

/* V6.1 M4: derived evidence metrics must preserve event semantics and batch dedupe. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-m4-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'm4.db'));
    const db = database.getDatabase();
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const {
      deriveDagEvidenceSummary,
      deriveTrainingSentinelReport,
    } = require(path.join(root, 'dist', 'services', 'derived-metric-service'));
    const { mlReadinessService } = require(
      path.join(root, 'dist', 'services', 'ml-readiness-service'),
    );
    const {
      buildTrustScoreCalibrationReport,
    } = require(path.join(root, 'dist', 'services', 'trust-score-calibration-service'));
    const { sopService } = require(path.join(root, 'dist', 'services', 'sop-service'));
    const {
      desensitizationPipeline,
    } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));
    const { TaskType, TaskSource, ConfidentialityLevel } = require(
      path.join(root, 'dist', 'shared', 'enums'),
    );
    const now = '2026-07-30T00:00:00.000Z';
    const processCode = 'M4-PC';

    db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES (?,?)')
      .run(processCode, 'M4 口径工艺');
    const addBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,status,created_at,updated_at)
      VALUES (?,?,'production',?,'confirmed',?,?)`);
    for (const id of ['M4-B1', 'M4-B2', 'M4-B3']) {
      addBatch.run(id, processCode, id, now, now);
    }

    const createTask = (name, batchId) => {
      const task = taskRepository.createTask({
        task_name: name,
        task_type: TaskType.CURRENT_OPTIMIZATION,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        creator_name: 'M4',
        target_summary: 'derived metrics',
      });
      db.prepare('UPDATE analysis_tasks SET process_code=?,production_batch_id=? WHERE id=?')
        .run(processCode, batchId, task.id);
      return task;
    };
    const t1 = createTask('M4 batch1 old', 'M4-B1');
    const t2 = createTask('M4 batch1 latest', 'M4-B1');
    const t3 = createTask('M4 batch2', 'M4-B2');
    const t4 = createTask('M4 unbound', null);
    const t5 = createTask('M4 batch3', 'M4-B3');
    const tasks = [t1, t2, t3, t4, t5];

    const archive = db.prepare(`INSERT INTO analysis_tasks_archive
      (original_task_id,task_code,task_name,task_type,task_source,creator_name,
       confidentiality_level,task_status,target_summary,task_created_at,task_updated_at,
       snapshot_json,archived_by,process_code)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    tasks.forEach((task, index) => archive.run(
      task.id,
      task.task_code,
      task.task_name,
      task.task_type,
      task.task_source,
      'M4',
      task.confidentiality_level,
      'archived',
      'derived metrics',
      `2026-07-${20 + index}T00:00:00.000Z`,
      `2026-07-${20 + index}T00:00:00.000Z`,
      '{}',
      'M4',
      processCode,
    ));
    const usage = db.prepare(`INSERT INTO data_usage_links
      (lineage_id,consumer_type,consumer_id,purpose,created_at)
      VALUES (?,'task',?,'m4-test',?)`);
    usage.run('M4-L1', String(t1.id), now);
    usage.run('M4-L2', String(t2.id), now);
    usage.run('M4-L5', String(t5.id), now);

    const sentinel = deriveTrainingSentinelReport(db);
    assert.strictEqual(sentinel.totalTasks, 5);
    assert.strictEqual(sentinel.independentBatchCount, 3);
    assert(sentinel.suspiciousBatches.some(row =>
      row.anomaly_code === 'DUPLICATE_BATCH_TASKS'
      && row.production_batch_id === 'M4-B1'
      && row.count === 2));
    assert(sentinel.suspiciousBatches.some(row =>
      row.anomaly_code === 'MISSING_SOURCE_LINEAGE' && row.taskIds.includes(t3.id)));
    assert(sentinel.suspiciousBatches.some(row =>
      row.anomaly_code === 'MISSING_PRODUCTION_BATCH' && row.taskIds.includes(t4.id)));
    assert(!sentinel.suspiciousBatches.some(row => /T00:00:00/.test(row.second)),
      'TC61-METRIC-001/002: sentinel must not call same-second creation a production batch');

    const insertRecommendation = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,
       action_target_type,action_target_code,action_target_name,action_direction,
       rejection_tags_json,created_at,updated_at)
      VALUES (?,?,'adjustment','quality','M4','field','M4-F','M4 field','hold',?,?,?)`);
    insertRecommendation.run(t1.id, 'M4-R1', '["temperature","pressure"]', '2026-07-01', '2026-07-01');
    insertRecommendation.run(t1.id, 'M4-R2', '["temperature","pressure"]', '2026-07-02', '2026-07-02');
    insertRecommendation.run(t2.id, 'M4-R3', '["temperature","pressure"]', '2026-07-03', '2026-07-03');
    insertRecommendation.run(t3.id, 'M4-R4', '["quality"]', '2026-07-20', '2026-07-20');
    const dag = deriveDagEvidenceSummary(db, processCode);
    assert.deepStrictEqual(
      {
        raw: dag.raw_event_count,
        effective: dag.effective_event_count,
        duplicate: dag.duplicate_event_count,
        batches: dag.independent_batch_count,
        variables: dag.variable_count,
      },
      { raw: 4, effective: 2, duplicate: 2, batches: 2, variables: 3 },
      'TC61-METRIC-003/004: DAG must dedupe repeated task/batch evidence and keep variable coverage',
    );
    assert(dag.time_span_days >= 17);
    const dagReadiness = mlReadinessService.get({
      process_code: processCode,
      capability: 'dag',
    }, db);
    assert.strictEqual(dagReadiness.effective_sample_count, 2);
    assert.strictEqual(dagReadiness.independent_batch_count, 2);
    assert(dagReadiness.time_span_days >= 17,
      'TC61-METRIC-003/004: M3 readiness must consume the deduplicated DAG evidence metric');

    const trust = buildTrustScoreCalibrationReport([
      {
        task_id: t1.id,
        production_batch_id: 'M4-B1',
        event_time: '2026-07-01',
        prediction_json: '{"trust_score":0.2}',
        actual_values_json: '{}',
        adopted: 1,
      },
      {
        task_id: t2.id,
        production_batch_id: 'M4-B1',
        event_time: '2026-07-02',
        prediction_json: '{"trust_score":0.8}',
        actual_values_json: '{}',
        adopted: 0,
      },
      {
        task_id: t3.id,
        production_batch_id: 'M4-B2',
        event_time: '2026-07-20',
        prediction_json: '{"trust_score":0.9}',
        actual_values_json: '{}',
        adopted: 1,
      },
    ]);
    assert.strictEqual(trust.scored_task_count, 2);
    assert.strictEqual(trust.independent_batch_count, 2);
    assert.strictEqual(trust.duplicate_event_count, 1);
    assert(trust.time_span_days >= 18,
      'TC61-METRIC-005: TrustScore must report independent batches and time coverage');

    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,field_category,standard_field_type,unit,process_code)
      VALUES ('M4_TEMP','M4 温度','process','temperature','℃',?)`).run(processCode);
    const insertMetric = (taskId, value, suffix) => {
      const area = db.prepare(`INSERT INTO task_device_areas
        (task_id,area_code,area_name,area_index) VALUES (?,?,'M4 区',1)`)
        .run(taskId, `M4-A-${suffix}`).lastInsertRowid;
      const stage = db.prepare(`INSERT INTO task_process_stages
        (task_id,task_device_area_id,stage_code,stage_name,stage_index)
        VALUES (?,?,?,'M4 段',1)`).run(taskId, area, `M4-S-${suffix}`).lastInsertRowid;
      const unit = db.prepare(`INSERT INTO task_process_units
        (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
        VALUES (?,?,?,'M4 单元','unit',1)`).run(taskId, stage, `M4-U-${suffix}`).lastInsertRowid;
      db.prepare(`INSERT INTO task_process_metric_values
        (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit)
        VALUES (?,?,?,'M4_TEMP','M4 温度',?,'℃')`).run(taskId, stage, unit, value);
    };
    [[t1, 100, '1', '2026-07-01'], [t2, 110, '2', '2026-07-02'],
      [t3, 120, '3', '2026-07-10'], [t5, 130, '5', '2026-07-20']]
      .forEach(([task, value, suffix, time]) => {
        insertMetric(task.id, value, suffix);
        db.prepare(`INSERT INTO execution_feedbacks
          (task_id,feedback_status,feedback_user,feedback_time,sample_class,sample_weight)
          VALUES (?,'completed','M4',?,'A',1)`).run(task.id, time);
      });
    // sop-service.buildParamRow 与三路采样都按单位匹配；缺单位或异单位不得混入。
    for (const unit of [null, 'MPa']) {
      const mismatch = sopService.operationEnvelope(processCode, 'M4_TEMP', unit);
      assert.deepStrictEqual([mismatch.sample_count, mismatch.p10, mismatch.p90], [0, null, null]);
    }
    const envelope = sopService.operationEnvelope(processCode, 'M4_TEMP', '℃');
    assert.strictEqual(envelope.sample_count, 3,
      'TC61-METRIC-006: two tasks from M4-B1 must contribute one SOP envelope point');
    assert.deepStrictEqual([envelope.p10, envelope.p90], [112, 128]);

    const mapping = db.prepare(`INSERT INTO task_field_mappings
      (task_id,external_call_id,target_field_category,original_field_code,original_field_name,
       original_value,desensitized_value,strategy_type,created_at)
      VALUES (?,?,'process','M4_TEMP','M4 温度','1','x','P2_FPE',?)`);
    mapping.run(t1.id, 1, '2026-07-01');
    mapping.run(t2.id, 2, '2026-07-02');
    mapping.run(t3.id, 3, '2026-07-10');
    mapping.run(t5.id, 4, '2026-07-20');
    mapping.run(t4.id, 5, '2026-07-21');
    const risk = desensitizationPipeline.computeReidentificationRisk(t1.id, 1);
    assert.strictEqual(risk.available, true);
    assert.strictEqual(risk.independent_batch_count, 3);
    assert.strictEqual(risk.evidence_event_count, 5);
    assert.strictEqual(risk.duplicate_event_count, 1);
    const unboundRisk = desensitizationPipeline.computeReidentificationRisk(t4.id, 1);
    assert.strictEqual(unboundRisk.available, false);
    assert.strictEqual(unboundRisk.risk_level, 'high',
      'TC61-METRIC-007/008: missing batch evidence must fail closed, not low-risk fallback');

    console.log('V6.1 M4 derived metric checks passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
