'use strict';

/* V6.0 E5a compatibility regression, upgraded to the V6.2 I1 snapshot contract. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e5a-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'e5a.db'));
    const db = database.getDatabase();
    const now = '2026-07-26T00:00:00Z';
    const graph = require(path.join(root, 'dist/repositories/graph-repository')).graphRepository;
    const n1 = graph.addNode({ displayName: 'E5A反应器', nodeType: 'reactor', processCode: 'E5A' });
    const n2 = graph.addNode({ displayName: 'E5A产品', nodeType: 'sink', processCode: 'E5A' });
    graph.upsertField({ field_code: 'e5a_temp', field_name: '温度', unit: '℃', variable_role: 'MV' });
    graph.upsertField({ field_code: 'e5a_flow', field_name: '流量', unit: 'kg/h', variable_role: 'QV' });
    db.prepare("UPDATE field_dictionary SET decision_role=variable_role WHERE field_code IN ('e5a_temp','e5a_flow')").run();
    graph.bindMetric({ node_id: n1.node_id, field_code: 'e5a_temp' });
    graph.bindMetric({ node_id: n2.node_id, field_code: 'e5a_flow' });
    const edge = graph.addEdge({ fromNode: n1.node_id, toNode: n2.node_id, edgeType: 'material' });
    db.prepare('UPDATE cp_graph_edges SET linked_flow_field_code=? WHERE edge_id=?').run('e5a_flow', edge.edge_id);
    const n3 = graph.addNode({ displayName: 'E5A采样点', nodeType: 'sample', processCode: 'E5A' });
    graph.upsertField({ field_code: 'e5a_stage_lab', field_name: '阶段化验', unit: '%', variable_role: 'QV' });
    graph.bindMetric({ node_id: n3.node_id, field_code: 'e5a_stage_lab' });
    const o1 = graph.addNode({ displayName: 'OTHER反应器', nodeType: 'reactor', processCode: 'OTHER' });
    const o2 = graph.addNode({ displayName: 'OTHER产品', nodeType: 'sink', processCode: 'OTHER' });
    const otherEdge = graph.addEdge({ fromNode: o1.node_id, toNode: o2.node_id, edgeType: 'material' });

    const makeTask = (code, batch) => {
      db.prepare(`INSERT INTO production_batches
        (id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(batch, 'E5A', 'process', batch, 'confirmed', 'A', now, now);
      const id = Number(db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(code, code, 'current_optimization', 'feedback_completed', 't', 't', 'E5A', batch, now, now).lastInsertRowid);
      const area = Number(db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index)VALUES(?,?,?,?)').run(id, 'A', 'A', 1).lastInsertRowid);
      const stage = Number(db.prepare('INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)VALUES(?,?,?,?,?)').run(id, area, 'S', 'S', 1).lastInsertRowid);
      const unit = Number(db.prepare('INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)VALUES(?,?,?,?,?,?)').run(id, stage, 'U', 'U', 'unit', 1).lastInsertRowid);
      return { id, stage, unit };
    };
    const current = makeTask('current', 'e5a-current');
    const golden = makeTask('gold', 'e5a-golden');
    const metric = (task, code, value, unit) => db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit)
      VALUES (?,?,?,?,?,?,?)`).run(task.id, task.stage, task.unit, code, code, value, unit);
    metric(current, 'e5a_temp', 110, '℃');
    metric(current, 'e5a_flow', 50, 'kg/h');
    metric(golden, 'e5a_temp', 100, '℃');
    metric(golden, 'e5a_flow', 40, 'kg/h');
    db.prepare(`INSERT INTO task_stage_result_values
      (task_id,task_process_stage_id,result_code,result_name,current_value_number,unit)
      VALUES (?,?,?,?,?,?)`).run(current.id, current.stage, 'e5a_stage_lab', '阶段化验', 7.5, '%');
    db.prepare('INSERT INTO golden_batches(task_id,production_batch_id,label,pinned_at,is_active)VALUES(?,?,?,?,1)')
      .run(golden.id, 'e5a-golden', 'gold', now);
    db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
      VALUES (?,?,?,?,?,?,?,?)`).run('e5a-golden-snapshot', golden.id, 'e5a-golden', 'CONDITIONAL', 'A', '{"refs":{}}', now, 'SERVER_DB_FACTS');
    db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
      VALUES (?,?,?,?,?,?,?,?)`).run('e5a-current-snapshot', current.id, 'e5a-current', 'CONDITIONAL', 'A', JSON.stringify({
        refs: { golden_evidence_snapshot_id: 'e5a-golden-snapshot', reconciliation_run_ids: ['rr'] },
      }), now, 'SERVER_DB_FACTS');
    db.prepare(`INSERT INTO reconciliation_models
      (id,process_code,name,version,input_definition_json,output_definition_json,tolerance,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('rm', 'E5A', 'm', 1, '[]', '[]', 0.05, 'active', now);
    db.prepare(`INSERT INTO reconciliation_runs
      (id,model_id,batch_id,status,residuals_json,adjusted_values_json,created_at)
      VALUES (?,?,?,?,?,?,?)`).run('rr', 'rm', 'e5a-current', 'PASSED', JSON.stringify({ u_hat: [-0.25], z_scores: [-1] }),
        JSON.stringify({ labels: ['e5a_flow'], raw_values: [50], reconciled_values: [48], adjustments: [-2] }), now);

    const svc = require(path.join(root, 'dist/services/graph-data-overlay-service')).graphDataOverlayService;
    const result = svc.get('e5a-current-snapshot');
    assert.strictEqual(result.available, true);
    const reactor = result.nodes.find(node => node.node_id === n1.node_id);
    const temperature = reactor.metric_slots.find(slot => slot.field_code === 'e5a_temp');
    const projectedEdge = result.edges.find(item => item.edge_id === edge.edge_id);
    assert.strictEqual(temperature.value, 110);
    assert.strictEqual(temperature.golden_delta, 10);
    assert.strictEqual(temperature.role, 'MV');
    assert.strictEqual(projectedEdge.flow_value, 50);
    assert.strictEqual(projectedEdge.reconciliation_adjustment, -2);
    assert.strictEqual(projectedEdge.reconciliation_residual, null);
    assert.strictEqual(projectedEdge.reconciliation_residual_zscore, null);
    assert.strictEqual(projectedEdge.reconciliation_status, 'PARTIAL_RESIDUAL_LABELS_MISSING');
    assert(result.diagnostics.some(item => item.code === 'RECONCILIATION_RESIDUAL_LABELS_MISSING'));
    assert(!('reconciliation_residual' in projectedEdge) || projectedEdge.reconciliation_residual !== projectedEdge.reconciliation_adjustment);
    assert(!result.edges.some(item => item.edge_id === otherEdge.edge_id));
    const stage = result.nodes.find(node => node.node_id === n3.node_id).metric_slots.find(slot => slot.field_code === 'e5a_stage_lab');
    assert.strictEqual(stage.value, 7.5);
    assert.throws(() => svc.get('e5a-current'), error => error.errorCode === 'EVIDENCE_SNAPSHOT_NOT_FOUND');
    console.log('V6 E5a graph data overlay snapshot compatibility passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
