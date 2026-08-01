'use strict';

/* V6.2 I1 · TC62-OVERLAY：权威快照、逐字段槽位、工艺隔离与协调语义。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v62-i1-'));
  let database;
  let passed = 0;
  const tc = (id, description, fn) => {
    fn();
    passed += 1;
    console.log(`${id} PASS ${description}`);
  };
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'i1.db'));
    const db = database.getDatabase();
    const graph = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const svc = require(path.join(root, 'dist', 'services', 'graph-data-overlay-service')).graphDataOverlayService;
    const now = '2026-08-01T00:00:00.000Z';

    const addBatch = (id, process, no, status = 'confirmed') => db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(id, process, 'process', no, status, 'A', now, now);
    addBatch('i1-current', 'I1', 'I1-CURRENT');
    addBatch('i1-golden', 'I1', 'I1-GOLDEN');
    addBatch('i1-other', 'OTHER', 'I1-OTHER');
    addBatch('i1-bad-golden', 'I1', 'I1-BAD-GOLDEN');
    addBatch('i1-draft', 'I1', 'I1-DRAFT', 'draft');
    addBatch('i1-voided', 'I1', 'I1-VOIDED', 'voided');
    addBatch('i1-superseded', 'I1', 'I1-SUPERSEDED', 'superseded');

    const addTask = (code, batch, process, updatedAt) => Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(code, code, 'current_optimization', 'feedback_completed', 'i1', 'i1', process, batch, now, updatedAt).lastInsertRowid);
    const currentTask = addTask('i1-authoritative', 'i1-current', 'I1', '2026-08-01T01:00:00.000Z');
    const decoyLatestTask = addTask('i1-decoy-latest', 'i1-current', 'I1', '2026-08-01T23:00:00.000Z');
    const goldenTask = addTask('i1-golden-task', 'i1-golden', 'I1', '2026-08-01T02:00:00.000Z');
    const otherTask = addTask('i1-other-task', 'i1-other', 'OTHER', '2026-08-01T03:00:00.000Z');
    const badGoldenTask = addTask('i1-bad-golden-task', 'i1-bad-golden', 'I1', '2026-08-01T04:00:00.000Z');
    const draftTask = addTask('i1-draft-task', 'i1-draft', 'I1', '2026-08-01T04:10:00.000Z');
    const voidedTask = addTask('i1-voided-task', 'i1-voided', 'I1', '2026-08-01T04:20:00.000Z');
    const supersededTask = addTask('i1-superseded-task', 'i1-superseded', 'I1', '2026-08-01T04:30:00.000Z');

    const taskStructure = new Map();
    for (const taskId of [currentTask, decoyLatestTask, goldenTask, otherTask, badGoldenTask]) {
      const area = Number(db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index)VALUES(?,?,?,?)').run(taskId, `A${taskId}`, 'A', 1).lastInsertRowid);
      const stage = Number(db.prepare('INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)VALUES(?,?,?,?,?)').run(taskId, area, `S${taskId}`, 'S', 1).lastInsertRowid);
      const unit = Number(db.prepare('INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)VALUES(?,?,?,?,?,?)').run(taskId, stage, `U${taskId}`, 'U', 'unit', 1).lastInsertRowid);
      taskStructure.set(taskId, { stage, unit });
    }

    const defineField = (code, name, unit, role, quantity, precision, instrument = 'PV') => {
      graph.upsertField({ field_code: code, field_name: name, unit, variable_role: role });
      db.prepare(`UPDATE field_dictionary SET canonical_unit=?,quantity_kind=?,decision_role=?,instrument_role=?,
        mapping_status='APPROVED',mapping_confidence=1,precision_abs=? WHERE field_code=?`)
        .run(unit, quantity, role, instrument, precision, code);
    };
    defineField('i1_temp', '温度', '℃', 'CV', 'TEMPERATURE', 0.5);
    defineField('i1_pressure', '压力', 'kPa', 'MV', 'PRESSURE', 2);
    defineField('i1_flow', '流量', 'kg/h', 'QV', 'MASS_FLOW', 1);
    defineField('i1_stage_lab', '阶段化验', '%', 'QV', 'COMPOSITION', 0.1, 'NONE');

    const mix = graph.addNode({ displayName: '混合节点', nodeType: 'reactor', processCode: 'I1' });
    const sink = graph.addNode({ displayName: '产品节点', nodeType: 'sink', processCode: 'I1' });
    const sample = graph.addNode({ displayName: '采样点', nodeType: 'sample', processCode: 'I1' });
    graph.bindMetric({ node_id: mix.node_id, field_code: 'i1_temp' });
    graph.bindMetric({ node_id: mix.node_id, field_code: 'i1_pressure' });
    graph.bindMetric({ node_id: sink.node_id, field_code: 'i1_flow' });
    graph.bindMetric({ node_id: sample.node_id, field_code: 'i1_stage_lab' });
    db.prepare('UPDATE cp_graph_nodes SET linked_field_code=? WHERE node_id=?').run('i1_temp', mix.node_id);
    const edge = graph.addEdge({ fromNode: mix.node_id, toNode: sink.node_id, edgeType: 'material' });
    db.prepare('UPDATE cp_graph_edges SET linked_flow_field_code=? WHERE edge_id=?').run('i1_flow', edge.edge_id);

    const otherA = graph.addNode({ displayName: '他工艺源', nodeType: 'source', processCode: 'OTHER' });
    const otherB = graph.addNode({ displayName: '他工艺汇', nodeType: 'sink', processCode: 'OTHER' });
    const otherEdge = graph.addEdge({ fromNode: otherA.node_id, toNode: otherB.node_id, edgeType: 'material' });
    const legacy = graph.addNode({ displayName: '未归属遗留节点', nodeType: 'pump', processCode: 'I1' });
    db.prepare('UPDATE cp_graph_nodes SET process_code=NULL WHERE node_id=?').run(legacy.node_id);
    const legacyEdge = graph.addEdge({ fromNode: legacy.node_id, toNode: sink.node_id, edgeType: 'material' });

    const metric = (taskId, code, value, unit, sampledAt = null) => {
      const structure = taskStructure.get(taskId);
      db.prepare(`INSERT INTO task_process_metric_values
        (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(taskId, structure.stage, structure.unit, code, code, value, unit, sampledAt);
    };
    metric(currentTask, 'i1_temp', 120, '℃', '2026-08-01T00:30:00.000Z');
    metric(currentTask, 'i1_pressure', 300, 'kPa', '2026-08-01T00:31:00.000Z');
    metric(currentTask, 'i1_flow', 50, 'kg/h', '2026-08-01T00:32:00.000Z');
    metric(decoyLatestTask, 'i1_temp', 999, '℃');
    metric(goldenTask, 'i1_temp', 100, '℃');
    metric(goldenTask, 'i1_pressure', 200, 'kPa');
    metric(goldenTask, 'i1_flow', 40, 'kg/h');
    metric(otherTask, 'i1_temp', 777, '℃');
    metric(badGoldenTask, 'i1_temp', 1.8, 'MPa');
    db.prepare(`INSERT INTO task_stage_result_values
      (task_id,task_process_stage_id,result_code,result_name,current_value_number,unit,sample_time_minutes)
      VALUES (?,?,?,?,?,?,?)`).run(currentTask, taskStructure.get(currentTask).stage, 'i1_stage_lab', '阶段化验', 7.5, '%', 45);
    db.prepare(`INSERT INTO task_data_quality_flags(task_id,field_code,quality_type,quality_note)
      VALUES (?,?,?,?)`).run(currentTask, 'i1_temp', 'manual_review', '已复核');

    db.prepare(`INSERT INTO golden_batches(task_id,production_batch_id,label,pinned_at,is_active)
      VALUES (?,?,?,?,1)`).run(goldenTask, 'i1-golden', '显式黄金', now);
    db.prepare(`INSERT INTO golden_batches(task_id,production_batch_id,label,pinned_at,is_active)
      VALUES (?,?,?,?,1)`).run(badGoldenTask, 'i1-bad-golden', '坏单位黄金', '2026-08-01T23:59:00.000Z');

    db.prepare(`INSERT INTO reconciliation_models
      (id,process_code,name,version,input_definition_json,output_definition_json,tolerance,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('i1-model', 'I1', 'I1协调', 1, '[]', '[]', 0.05, 'active', now);
    db.prepare(`INSERT INTO reconciliation_runs
      (id,model_id,batch_id,status,residuals_json,adjusted_values_json,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(
        'i1-run-pinned', 'i1-model', 'i1-current', 'PASSED',
        JSON.stringify({ u_hat: [-0.5], z_scores: [-1.5], eliminated: [] }),
        JSON.stringify({ labels: ['i1_flow'], adjustments: [-2], raw_values: [50], reconciled_values: [48] }),
        '2026-08-01T05:00:00.000Z',
      );
    db.prepare(`INSERT INTO reconciliation_runs
      (id,model_id,batch_id,status,residuals_json,adjusted_values_json,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(
        'i1-run-latest-decoy', 'i1-model', 'i1-current', 'FAILED',
        JSON.stringify({ u_hat: [-99], z_scores: [-99], eliminated: [] }),
        JSON.stringify({ labels: ['i1_flow'], adjustments: [-99] }),
        '2026-08-01T23:00:00.000Z',
      );
    db.prepare(`INSERT INTO reconciliation_runs
      (id,model_id,batch_id,status,residuals_json,adjusted_values_json,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(
        'i1-run-independent-labels', 'i1-model', 'i1-current', 'PASSED',
        JSON.stringify({ labels: ['i1_temp', 'i1_flow'], residuals: [11, -0.5], z_scores: [22, -1.5] }),
        JSON.stringify({ labels: ['i1_flow', 'i1_temp'], adjustments: [-2, 7] }),
        '2026-08-01T05:30:00.000Z',
      );

    const insertSnapshot = (id, taskId, batchId, refs, source = 'SERVER_DB_FACTS') => db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
      VALUES (?,?,?,?,?,?,?,?)`).run(id, taskId, batchId, 'CONDITIONAL', 'A', JSON.stringify({ refs }), now, source);
    insertSnapshot('i1-snap-golden', goldenTask, 'i1-golden', {});
    insertSnapshot('i1-snap-bad-golden', badGoldenTask, 'i1-bad-golden', {});
    insertSnapshot('i1-snap-current', currentTask, 'i1-current', {
      golden_evidence_snapshot_id: 'i1-snap-golden',
      reconciliation_run_ids: ['i1-run-pinned'],
    });
    insertSnapshot('i1-snap-no-refs', currentTask, 'i1-current', {});
    insertSnapshot('i1-snap-independent-labels', currentTask, 'i1-current', {
      reconciliation_run_ids: ['i1-run-independent-labels'],
    });
    insertSnapshot('i1-snap-self-golden', currentTask, 'i1-current', {
      golden_evidence_snapshot_id: 'i1-snap-self-golden',
    });
    insertSnapshot('i1-snap-same-task-golden', currentTask, 'i1-current', {
      golden_evidence_snapshot_id: 'i1-snap-no-refs',
    });
    insertSnapshot('i1-snap-decoy-task', decoyLatestTask, 'i1-current', {});
    insertSnapshot('i1-snap-same-batch-golden', currentTask, 'i1-current', {
      golden_evidence_snapshot_id: 'i1-snap-decoy-task',
    });
    insertSnapshot('i1-snap-bad-units', currentTask, 'i1-current', {
      golden_evidence_snapshot_id: 'i1-snap-bad-golden',
    });
    insertSnapshot('i1-snap-other', otherTask, 'i1-other', {});
    insertSnapshot('i1-snap-legacy', currentTask, 'i1-current', {}, 'UNVERIFIED_LEGACY_INPUT');
    insertSnapshot('i1-snap-batch-mismatch', currentTask, 'i1-golden', {});
    const processMismatchTask = addTask('i1-process-mismatch', 'i1-current', 'OTHER', '2026-08-01T06:00:00.000Z');
    insertSnapshot('i1-snap-process-mismatch', processMismatchTask, 'i1-current', {});
    insertSnapshot('i1-snap-draft', draftTask, 'i1-draft', {});
    insertSnapshot('i1-snap-voided', voidedTask, 'i1-voided', {});
    insertSnapshot('i1-snap-superseded', supersededTask, 'i1-superseded', {});

    const overlay = svc.get('i1-snap-current');
    const mixNode = overlay.nodes.find(node => node.node_id === mix.node_id);
    const temp = mixNode.metric_slots.find(slot => slot.field_code === 'i1_temp');
    const pressure = mixNode.metric_slots.find(slot => slot.field_code === 'i1_pressure');
    const flowEdge = overlay.edges.find(item => item.edge_id === edge.edge_id);

    tc('TC62-OVERLAY-001', '显式快照钉定任务，不按 updated_at 取最新任务', () => {
      assert.strictEqual(temp.value, 120);
      assert.notStrictEqual(temp.value, 999);
      assert.strictEqual(overlay.authority.task_id, currentTask);
    });
    tc('TC62-OVERLAY-002', '温度和压力逐字段输出，不生成跨量纲节点均值', () => {
      assert.strictEqual(mixNode.metric_slots.length, 2);
      assert.strictEqual(temp.value, 120);
      assert.strictEqual(pressure.value, 300);
      assert(!('measured_mean' in mixNode));
      assert(!('relative_deviation' in mixNode));
    });
    tc('TC62-OVERLAY-003', '主显示指标来自节点显式 linked_field_code', () => {
      assert.strictEqual(mixNode.primary_metric_field_code, 'i1_temp');
      assert.strictEqual(mixNode.primary_metric_selection, 'NODE_LINKED_FIELD');
    });
    tc('TC62-OVERLAY-004', '槽位携带单位、角色、质量和观测时间', () => {
      assert.strictEqual(temp.unit, '℃');
      assert.strictEqual(temp.role, 'CV');
      assert.strictEqual(temp.instrument_role, 'PV');
      assert.strictEqual(temp.quality.semantic_mapping_status, 'APPROVED');
      assert.strictEqual(temp.quality.flags[0].code, 'manual_review');
      assert.strictEqual(temp.observed_at, '2026-08-01T00:30:00.000Z');
    });
    tc('TC62-OVERLAY-005', '阶段结果值进入独立逐字段槽位', () => {
      const stageNode = overlay.nodes.find(node => node.node_id === sample.node_id);
      const slot = stageNode.metric_slots.find(item => item.field_code === 'i1_stage_lab');
      assert.strictEqual(slot.value, 7.5);
      assert.strictEqual(slot.source_kind, 'STAGE_RESULT');
      assert.strictEqual(slot.relative_sample_time_minutes, 45);
    });
    tc('TC62-OVERLAY-006', '黄金差值只按显式快照同字段比较，标准化尺度来自 precision_abs', () => {
      assert.strictEqual(temp.golden_value, 100);
      assert.strictEqual(temp.golden_delta, 20);
      assert.strictEqual(temp.standardized_deviation, 40);
      assert.strictEqual(temp.golden_comparison_status, 'AVAILABLE');
    });
    tc('TC62-OVERLAY-007', '无黄金快照引用时不猜 pinned_at 最新黄金', () => {
      const noRefs = svc.get('i1-snap-no-refs');
      const slot = noRefs.nodes.find(node => node.node_id === mix.node_id).metric_slots.find(item => item.field_code === 'i1_temp');
      assert.strictEqual(noRefs.golden_reference.status, 'NOT_REFERENCED');
      assert.strictEqual(slot.golden_delta, null);
    });
    tc('TC62-OVERLAY-008', '单位/量纲不可证明时黄金比较显式阻断', () => {
      const bad = svc.get('i1-snap-bad-units');
      const slot = bad.nodes.find(node => node.node_id === mix.node_id).metric_slots.find(item => item.field_code === 'i1_temp');
      assert.strictEqual(slot.golden_delta, null);
      assert.strictEqual(slot.golden_comparison_status, 'BLOCKED_DIMENSION_MISMATCH');
    });
    tc('TC62-OVERLAY-009', '协调调整量与正式残差/标准化残差分列且只取快照钉定 run', () => {
      assert.strictEqual(flowEdge.reconciliation_adjustment, -2);
      assert.strictEqual(flowEdge.reconciliation_residual, null);
      assert.strictEqual(flowEdge.reconciliation_residual_zscore, null);
      assert.strictEqual(flowEdge.reconciliation_status, 'PARTIAL_RESIDUAL_LABELS_MISSING');
      assert(overlay.diagnostics.some(item => item.code === 'RECONCILIATION_RESIDUAL_LABELS_MISSING'));
      assert.notStrictEqual(flowEdge.reconciliation_adjustment, -99);
    });
    tc('TC62-OVERLAY-010', '未钉定协调 run 时不取最新运行猜测', () => {
      const noRefs = svc.get('i1-snap-no-refs');
      const projected = noRefs.edges.find(item => item.edge_id === edge.edge_id);
      assert.strictEqual(projected.reconciliation_adjustment, null);
      assert.strictEqual(projected.reconciliation_residual, null);
      assert.strictEqual(projected.reconciliation_status, 'NOT_REFERENCED');
    });
    tc('TC62-OVERLAY-011', '其他工艺节点和边均不进入当前工艺叠加', () => {
      assert(!overlay.nodes.some(node => node.node_id === otherA.node_id || node.node_id === otherB.node_id));
      assert(!overlay.edges.some(item => item.edge_id === otherEdge.edge_id));
    });
    tc('TC62-OVERLAY-012', 'NULL process_code 节点和关联边 fail-closed 排除并返回稳定计数诊断', () => {
      assert(!overlay.nodes.some(node => node.node_id === legacy.node_id));
      assert(!overlay.edges.some(item => item.edge_id === legacyEdge.edge_id));
      const diagnostic = overlay.diagnostics.find(item => item.code === 'UNASSIGNED_PROCESS_NODES_EXCLUDED');
      assert(diagnostic && diagnostic.count >= 1);
      assert(!JSON.stringify(diagnostic).includes('未归属遗留节点'));
    });
    tc('TC62-OVERLAY-013', '候选列表仅投影调用方已授权批次的权威快照', () => {
      const candidates = svc.listCandidates(['i1-current'], 'I1', 50);
      assert(candidates.some(item => item.snapshot_id === 'i1-snap-current'));
      assert(!candidates.some(item => item.snapshot_id === 'i1-snap-other'));
      assert(!candidates.some(item => item.snapshot_id === 'i1-snap-legacy'));
      assert.deepStrictEqual(Object.keys(candidates[0]).sort(), [
        'batch_id', 'batch_no', 'batch_status', 'data_grade', 'evidence_status', 'process_code', 'snapshot_created_at', 'snapshot_id',
      ]);
    });
    tc('TC62-OVERLAY-014', '未验证 legacy snapshot 被稳定拒绝，不回退批次任务', () => {
      assert.throws(() => svc.get('i1-snap-legacy'), error => error.errorCode === 'EVIDENCE_SNAPSHOT_NOT_AUTHORITATIVE');
      assert.throws(() => svc.get('i1-current'), error => error.errorCode === 'EVIDENCE_SNAPSHOT_NOT_FOUND');
    });
    tc('TC62-OVERLAY-015', '快照不存在时稳定 fail-closed', () => {
      assert.throws(() => svc.get('missing-snapshot'), error => error.errorCode === 'EVIDENCE_SNAPSHOT_NOT_FOUND');
    });
    tc('TC62-OVERLAY-016', '快照 task 与 batch 关系不一致时稳定阻断', () => {
      assert.throws(() => svc.get('i1-snap-batch-mismatch'), error => error.errorCode === 'SNAPSHOT_TASK_BATCH_MISMATCH');
    });
    tc('TC62-OVERLAY-017', '任务工艺与批次工艺不一致时稳定阻断', () => {
      assert.throws(() => svc.get('i1-snap-process-mismatch'), error => error.errorCode === 'SNAPSHOT_PROCESS_MISMATCH');
    });

    tc('TC62-OVERLAY-018', 'adjusted 与 residuals 使用各自乱序 labels 正确配对', () => {
      const independent = svc.get('i1-snap-independent-labels');
      const projectedEdge = independent.edges.find(item => item.edge_id === edge.edge_id);
      const projectedTemp = independent.nodes.find(node => node.node_id === mix.node_id)
        .metric_slots.find(item => item.field_code === 'i1_temp');
      assert.strictEqual(projectedEdge.reconciliation_adjustment, -2);
      assert.strictEqual(projectedEdge.reconciliation_residual, -0.5);
      assert.strictEqual(projectedEdge.reconciliation_residual_zscore, -1.5);
      assert.strictEqual(projectedEdge.reconciliation_status, 'AVAILABLE');
      assert.strictEqual(projectedTemp.reconciliation_adjustment, 7);
      assert.strictEqual(projectedTemp.reconciliation_residual, 11);
      assert.strictEqual(projectedTemp.reconciliation_residual_zscore, 22);
    });
    tc('TC62-OVERLAY-019', '黄金快照自引用 fail-closed，不产生 delta=0 假象', () => {
      const self = svc.get('i1-snap-self-golden');
      const slot = self.nodes.find(node => node.node_id === mix.node_id)
        .metric_slots.find(item => item.field_code === 'i1_temp');
      assert.strictEqual(self.golden_reference.status, 'BLOCKED_SAME_ORIGIN');
      assert.strictEqual(slot.golden_delta, null);
      assert.strictEqual(slot.standardized_deviation, null);
    });
    tc('TC62-OVERLAY-020', '同 task 的不同快照不得作为黄金来源', () => {
      const sameTask = svc.get('i1-snap-same-task-golden');
      assert.strictEqual(sameTask.golden_reference.status, 'BLOCKED_SAME_ORIGIN');
      assert(sameTask.nodes.every(node => node.metric_slots.every(slot => slot.golden_delta == null)));
    });
    tc('TC62-OVERLAY-021', '同 batch 的不同 task 不得作为黄金来源', () => {
      const sameBatch = svc.get('i1-snap-same-batch-golden');
      assert.strictEqual(sameBatch.golden_reference.status, 'BLOCKED_SAME_ORIGIN');
      assert(sameBatch.nodes.every(node => node.metric_slots.every(slot => slot.golden_delta == null)));
    });
    tc('TC62-OVERLAY-022', 'ACL 前根解析不验证或投影快照权威事实', () => {
      assert.deepStrictEqual(svc.resolveAccessBatchIds('i1-snap-legacy'), ['i1-current']);
      assert.deepStrictEqual(svc.resolveAccessBatchIds('i1-snap-batch-mismatch'), ['i1-golden']);
    });
    tc('TC62-OVERLAY-023', '未授权 IPC 在权威/关系错误之前稳定返回 ACCESS_DENIED', () => {
      const handlers = new Map();
      const originalHandle = ipcMain.handle;
      try {
        ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
        const accessError = new Error('denied');
        accessError.errorCode = 'ENTITY_ACCESS_DENIED';
        const deniedContext = {
          assertEntityAccess: () => { throw accessError; },
          currentUser: () => ({ id: 99, username: 'denied', display_name: 'Denied', role: 'operator' }),
        };
        require(path.join(root, 'dist', 'main', 'ipc', 'graph')).registerGraphHandlers(deniedContext);
      } finally {
        ipcMain.handle = originalHandle;
      }
      const invoke = snapshotId => handlers.get('graph:getDataOverlay')({}, { snapshot_id: snapshotId });
      for (const snapshotId of ['i1-snap-legacy', 'i1-snap-batch-mismatch', 'i1-snap-process-mismatch']) {
        const denied = invoke(snapshotId);
        assert.strictEqual(denied.ok, false);
        assert.strictEqual(denied.errorCode, 'ENTITY_ACCESS_DENIED');
      }
    });
    tc('TC62-OVERLAY-024', 'draft/voided/superseded 批次快照均被稳定拒绝', () => {
      for (const snapshotId of ['i1-snap-draft', 'i1-snap-voided', 'i1-snap-superseded']) {
        assert.throws(() => svc.get(snapshotId), error => error.errorCode === 'PRODUCTION_BATCH_NOT_CONFIRMED');
      }
    });
    tc('TC62-OVERLAY-025', '候选列表排除所有非 confirmed 批次快照', () => {
      const candidates = svc.listCandidates(['i1-current', 'i1-draft', 'i1-voided', 'i1-superseded'], 'I1', 100);
      assert(candidates.some(item => item.snapshot_id === 'i1-snap-current'));
      assert(!candidates.some(item => ['i1-snap-draft', 'i1-snap-voided', 'i1-snap-superseded'].includes(item.snapshot_id)));
      assert(candidates.every(item => item.batch_status === 'confirmed'));
    });

    console.log(`TC62-OVERLAY ${passed}/25 passed`);
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
