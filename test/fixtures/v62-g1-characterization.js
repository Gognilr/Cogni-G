'use strict';
/**
 * V6.2 G1 · 现状表征夹具与快照采集器（离线部分）
 *
 * 用途：在**改变语义之前**冻结现有图谱叠加与衡算能力的真实输出，使 I1/I2/C1 改完后
 * 能用 golden diff 证明"语义确实变了、且只变了预期的那些"。
 *
 * 本文件刻意把**现存错误行为**也一并冻结（无工艺过滤的全局衡算、
 * 默认 5% 固定容差）。I1 已纠正的跨量纲均值、NULL 节点和“取最新”则冻结纠正后输出。这些条目在快照里带
 * `__known_wrong` 标记并注明将由哪个 V6.2 任务纠正；纠正后必须**同步更新 golden
 * 并在该任务完成记录里逐条说明差异**，不允许静默重刷。
 *
 * 确定性纪律：快照中不出现 uuid、时间戳和自增主键；节点/边一律用稳定别名，数组按别名排序。
 */

const path = require('path');

const FIXTURE_VERSION = 'v62.g1.offline.v4';
const PROCESS = 'G1C';
const FOREIGN_PROCESS = 'G1X';
const BATCH_ID = 'g1c-batch-001';

/** 快照中出现的稳定别名 → 建库时分配的真实 id */
function makeAliasMap() {
  return { node: new Map(), edge: new Map() };
}

function requireDist(root, rel) {
  return require(path.join(root, 'dist', rel));
}

/**
 * 建库：一个正常工艺 G1C、一个他工艺 G1X、一个 process_code 为 NULL 的遗留节点。
 * 返回别名映射与关键 id。
 */
function buildFixture(root) {
  const db = requireDist(root, 'main/database').getDatabase();
  const graph = requireDist(root, 'repositories/graph-repository').graphRepository;
  const alias = makeAliasMap();
  const now = '2026-08-01T00:00:00Z';

  const addNode = (aliasName, params) => {
    const node = graph.addNode(params);
    alias.node.set(node.node_id, aliasName);
    return node.node_id;
  };
  const addEdge = (aliasName, params) => {
    const edge = graph.addEdge(params);
    alias.edge.set(edge.edge_id, aliasName);
    return edge.edge_id;
  };

  // ── 字段字典 ────────────────────────────────────────────────────────────
  // 刻意让 MIX 节点绑定两个**不同量纲**的字段（°C 与 kPa），以表征跨量纲求均值。
  graph.upsertField({ field_code: 'g1c_temp_c', field_name: '反应温度', unit: '°C', variable_role: 'MV' });
  graph.upsertField({ field_code: 'g1c_press_kpa', field_name: '系统压力', unit: 'kPa', variable_role: 'CV' });
  graph.upsertField({ field_code: 'g1c_f_in', field_name: '进料流量', unit: 't/h', variable_role: 'QV' });
  graph.upsertField({ field_code: 'g1c_f_mid', field_name: '中间流量', unit: 't/h', variable_role: 'QV' });
  graph.upsertField({ field_code: 'g1c_f_out', field_name: '出料流量', unit: 't/h', variable_role: 'QV' });
  graph.upsertField({ field_code: 'g1c_legacy_val', field_name: '遗留节点值', unit: 't/h', variable_role: 'QV' });

  // ── G1C 节点 ────────────────────────────────────────────────────────────
  const nFeed = addNode('FEED', { displayName: 'G1C进料', nodeType: 'source', processCode: PROCESS, z: 10 });
  const nMix = addNode('MIX', { displayName: 'G1C混合器', nodeType: 'unit', processCode: PROCESS, z: 8 });
  const nRx = addNode('RX', { displayName: 'G1C反应器', nodeType: 'reactor', processCode: PROCESS, z: 6, equipmentClass: 'reactor' });
  const nProd = addNode('PROD', { displayName: 'G1C产品', nodeType: 'sink', processCode: PROCESS, z: 4 });
  const nUp = addNode('UP', { displayName: 'G1C高位槽', nodeType: 'tank', processCode: PROCESS, z: 9 });
  const nPump = addNode('PUMP', { displayName: 'G1C泵', nodeType: 'pump', processCode: PROCESS, z: 2 });

  // 后期 ALTER 追加 process_code 前建立的遗留节点：process_code 为 NULL。
  const nLegacy = addNode('LEGACY', { displayName: '遗留未回填节点', nodeType: 'unit', processCode: null, z: 5 });

  graph.bindMetric({ node_id: nMix, field_code: 'g1c_temp_c' });
  graph.bindMetric({ node_id: nMix, field_code: 'g1c_press_kpa' });
  graph.bindMetric({ node_id: nRx, field_code: 'g1c_f_out' });
  graph.bindMetric({ node_id: nLegacy, field_code: 'g1c_legacy_val' });

  // ── G1X 他工艺节点：用于表征"全局衡算不按工艺过滤" ─────────────────────
  const xA = addNode('X_A', { displayName: 'G1X进料', nodeType: 'source', processCode: FOREIGN_PROCESS, z: 1 });
  const xM = addNode('X_M', { displayName: 'G1X中间', nodeType: 'unit', processCode: FOREIGN_PROCESS, z: 1 });
  const xB = addNode('X_B', { displayName: 'G1X产品', nodeType: 'sink', processCode: FOREIGN_PROCESS, z: 1 });

  // ── 边 ──────────────────────────────────────────────────────────────────
  // 主链：进 100 → 中 100 → 出 80，故 RX 节点失衡 20%（> 默认 5%）。
  addEdge('E_FEED_MIX', { fromNode: nFeed, toNode: nMix, edgeType: 'material', flowQuantity: 100, flowUnit: 't/h', linkedFlowFieldCode: 'g1c_f_in' });
  addEdge('E_MIX_RX', { fromNode: nMix, toNode: nRx, edgeType: 'material', flowQuantity: 100, flowUnit: 't/h', linkedFlowFieldCode: 'g1c_f_mid' });
  addEdge('E_RX_PROD', { fromNode: nRx, toNode: nProd, edgeType: 'material', flowQuantity: 80, flowUnit: 't/h', linkedFlowFieldCode: 'g1c_f_out' });
  // 液压头：非泵节点驱动逆重力流 → 警告；泵驱动同样逆流 → 不警告（对照组）。
  addEdge('E_PROD_UP', { fromNode: nProd, toNode: nUp, edgeType: 'material' });
  addEdge('E_PUMP_UP', { fromNode: nPump, toNode: nUp, edgeType: 'material' });

  // G1X 的边刻意绑定 G1C 的 field_code（field_code 全局唯一，边可跨工艺引用同字段），
  // 用于表征 DVR 路径"按全局 field_code 匹配任务值、且不按工艺过滤节点"的现存行为。
  addEdge('E_X_A_M', { fromNode: xA, toNode: xM, edgeType: 'material', flowQuantity: 50, flowUnit: 't/h', linkedFlowFieldCode: 'g1c_f_in' });
  addEdge('E_X_M_B', { fromNode: xM, toNode: xB, edgeType: 'material', flowQuantity: 30, flowUnit: 't/h', linkedFlowFieldCode: 'g1c_f_out' });

  // ── 生产批次与任务 ──────────────────────────────────────────────────────
  db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(BATCH_ID, PROCESS, 'process', 'G1C-001', 'confirmed', 'A', now, now);
  db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run('g1c-golden-old-batch', PROCESS, 'process', 'G1C-GOLD-OLD', 'confirmed', 'A', now, now);
  db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run('g1c-golden-new-batch', PROCESS, 'process', 'G1C-GOLD-NEW', 'confirmed', 'A', now, now);

  const mkTask = (code, updatedAt, batchId) => {
    const id = Number(db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(code, code, 'current_optimization', 'feedback_completed', 'g1', 'g1', PROCESS, batchId, now, updatedAt).lastInsertRowid);
    const areaId = Number(db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index)VALUES(?,?,?,?)').run(id, 'A', 'A', 1).lastInsertRowid);
    const stageId = Number(db.prepare('INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)VALUES(?,?,?,?,?)').run(id, areaId, 'S', 'S', 1).lastInsertRowid);
    const unitId = Number(db.prepare('INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)VALUES(?,?,?,?,?,?)').run(id, stageId, 'U', 'U', 'unit', 1).lastInsertRowid);
    return { id, stageId, unitId };
  };

  // 同一批次两个任务，updated_at 不同：表征叠加"取最新更新任务"的口径漂移面。
  const taskStale = mkTask('g1c-stale', '2026-08-01T23:00:00Z', BATCH_ID);
  const taskCurrent = mkTask('g1c-current', '2026-08-01T09:00:00Z', BATCH_ID);
  // 两个黄金任务，pinned_at 不同：表征"取最新钉选"的口径。
  const goldenOld = mkTask('g1c-golden-old', '2026-08-01T02:00:00Z', 'g1c-golden-old-batch');
  const goldenNew = mkTask('g1c-golden-new', '2026-08-01T03:00:00Z', 'g1c-golden-new-batch');

  const metric = (task, code, value) => db.prepare(`INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit)
    VALUES(?,?,?,?,?,?,?)`).run(task.id, task.stageId, task.unitId, code, code, value, 'u');

  metric(taskCurrent, 'g1c_temp_c', 120);
  metric(taskCurrent, 'g1c_press_kpa', 300);
  metric(taskCurrent, 'g1c_f_in', 100);
  metric(taskCurrent, 'g1c_f_mid', 100);
  metric(taskCurrent, 'g1c_f_out', 80);
  metric(taskCurrent, 'g1c_legacy_val', 5);
  // 旧任务给明显不同的值：一旦叠加口径从"最新更新"变成"权威快照"，diff 立刻可见。
  metric(taskStale, 'g1c_temp_c', 999);
  metric(taskStale, 'g1c_press_kpa', 999);

  metric(goldenOld, 'g1c_temp_c', 10);
  metric(goldenOld, 'g1c_press_kpa', 10);
  metric(goldenNew, 'g1c_temp_c', 100);
  metric(goldenNew, 'g1c_press_kpa', 200);

  db.prepare('INSERT INTO golden_batches(task_id,production_batch_id,label,pinned_at,is_active)VALUES(?,?,?,?,1)').run(goldenOld.id, 'g1c-golden-old-batch', 'old', '2026-07-30T00:00:00Z');
  db.prepare('INSERT INTO golden_batches(task_id,production_batch_id,label,pinned_at,is_active)VALUES(?,?,?,?,1)').run(goldenNew.id, 'g1c-golden-new-batch', 'new', '2026-07-20T00:00:00Z');

  // ── 数据协调运行（叠加只读 adjusted_values_json，不跑 Python） ──────────
  db.prepare(`INSERT INTO reconciliation_models(id,process_code,name,version,input_definition_json,output_definition_json,tolerance,status,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run('g1c-rm', PROCESS, 'g1c模型', 1, '[]', '[]', 0.05, 'active', now);
  db.prepare(`INSERT INTO reconciliation_runs(id,model_id,batch_id,status,residuals_json,adjusted_values_json,created_at)
    VALUES(?,?,?,?,?,?,?)`).run('g1c-rr', 'g1c-rm', BATCH_ID, 'PASSED',
    JSON.stringify({ u_hat: [-0.5], z_scores: [-1.25], eliminated: [] }),
    JSON.stringify({ labels: ['g1c_f_out'], raw_values: [80], reconciled_values: [78], adjustments: [-2] }), now);

  // I1：显式权威快照钉定任务、黄金引用和协调运行，不再从批次猜最新行。
  db.prepare(`INSERT INTO production_evidence_snapshots
    (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
    VALUES(?,?,?,?,?,?,?,?)`).run('g1c-golden-snapshot', goldenNew.id, 'g1c-golden-new-batch', 'CONDITIONAL', 'A', '{"refs":{}}', now, 'SERVER_DB_FACTS');
  db.prepare(`INSERT INTO production_evidence_snapshots
    (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
    VALUES(?,?,?,?,?,?,?,?)`).run('g1c-overlay-snapshot', taskCurrent.id, BATCH_ID, 'CONDITIONAL', 'A', JSON.stringify({ refs: {
      golden_evidence_snapshot_id: 'g1c-golden-snapshot', reconciliation_run_ids: ['g1c-rr'],
    } }), now, 'SERVER_DB_FACTS');

  // ── 经济系数（buildEconomicPayload 为纯 TS/SQLite，可离线表征） ─────────
  db.prepare('INSERT INTO field_economics(field_code,coeff_type,value,currency)VALUES(?,?,?,?)').run('g1c_f_out', 'per_unit_change', 12.5, 'CNY');
  db.prepare('INSERT INTO field_economics(field_code,coeff_type,value,currency)VALUES(?,?,?,?)').run('g1c_f_in', 'per_unit_change', -3.5, 'CNY');

  return { alias, taskCurrentId: taskCurrent.id, taskStaleId: taskStale.id, batchId: BATCH_ID, snapshotId: 'g1c-overlay-snapshot' };
}

// ── 快照采集 ──────────────────────────────────────────────────────────────

const round = (v, n = 6) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(n)) : v);
const byAlias = arr => arr.slice().sort((a, b) => String(a.alias).localeCompare(String(b.alias)));

function collectOverlay(root, ctx) {
  const svc = requireDist(root, 'services/graph-data-overlay-service').graphDataOverlayService;
  const raw = svc.get(ctx.snapshotId);
  if (!raw.available) return { available: false, reason: raw.reason };
  return {
    available: true,
    batch: { process_code: raw.batch.process_code, quality_grade: raw.batch.quality_grade, status: raw.batch.status },
    golden_reference_status: raw.golden_reference.status,
    reconciliation_available: raw.reconciliation_available,
    nodes: byAlias(raw.nodes.map(n => ({
      alias: ctx.alias.node.get(n.node_id) || `?${n.node_id}`,
      primary_metric_field_code: n.primary_metric_field_code,
      primary_metric_selection: n.primary_metric_selection,
      metric_slots: n.metric_slots.map(slot => ({
        field_code: slot.field_code,
        value: round(slot.value),
        unit: slot.unit,
        role: slot.role,
        golden_value: round(slot.golden_value),
        golden_delta: round(slot.golden_delta),
        standardized_deviation: round(slot.standardized_deviation),
        golden_comparison_status: slot.golden_comparison_status,
        reconciliation_adjustment: round(slot.reconciliation_adjustment),
        reconciliation_residual: round(slot.reconciliation_residual),
      })).sort((a, b) => a.field_code.localeCompare(b.field_code)),
    }))),
    edges: byAlias(raw.edges.map(e => ({
      alias: ctx.alias.edge.get(e.edge_id) || `?${e.edge_id}`,
      flow_field_code: e.flow_field_code,
      flow_value: round(e.flow_value),
      reconciliation_adjustment: round(e.reconciliation_adjustment),
      reconciliation_residual: round(e.reconciliation_residual),
    }))),
    diagnostics: raw.diagnostics.map(diagnostic => ({ code: diagnostic.code, count: diagnostic.count })),
  };
}

function collectGlobalPhysics(root, ctx) {
  const rag = requireDist(root, 'services/graph-rag-service').graphRagService;
  const res = rag.runValidationPreview();
  return {
    mass_violations: byAlias(res.mass_violations.map(v => ({
      alias: ctx.alias.node.get(v.node_id) || `?${v.node_id}`,
      f_in: round(v.f_in),
      f_out: round(v.f_out),
      imbalance_ratio: round(v.imbalance_ratio),
    }))),
    head_warnings: res.head_warnings.map(w => ({
      from_alias: ctx.alias.node.get(w.from_node_id) || `?${w.from_node_id}`,
      to_alias: ctx.alias.node.get(w.to_node_id) || `?${w.to_node_id}`,
      from_z: w.from_z,
      to_z: w.to_z,
    })).sort((a, b) => `${a.from_alias}${a.to_alias}`.localeCompare(`${b.from_alias}${b.to_alias}`)),
  };
}

function collectTaskBalance(root, ctx) {
  const rag = requireDist(root, 'services/graph-rag-service').graphRagService;
  const res = rag.validateTaskBalance(ctx.taskCurrentId, { writeFlags: false });
  return {
    tol: round(res.tol),
    checked_nodes: res.checked_nodes,
    skipped_cyclic: byAlias(res.skipped_cyclic.map(s => ({ alias: ctx.alias.node.get(s.node_id) || `?${s.node_id}` }))),
    violations: byAlias(res.violations.map(v => ({
      alias: ctx.alias.node.get(v.node_id) || `?${v.node_id}`,
      f_in: round(v.f_in),
      f_out: round(v.f_out),
      residual: round(v.residual),
      fields: v.fields.map(f => ({ field_code: f.field_code, value: round(f.value), direction: f.direction }))
        .sort((a, b) => `${a.direction}${a.field_code}`.localeCompare(`${b.direction}${b.field_code}`)),
    }))),
  };
}

function collectEconPayload(root) {
  const svc = requireDist(root, 'services/econ-optimizer-service').econOptimizerService;
  const shape = res => (res.ok
    ? { ok: true, payload: res.payload }
    : { ok: false, error: res.error });
  return {
    profit_single: shape(svc.buildEconomicPayload(PROCESS, { targetMetric: 'profit' })),
    profit_three_strategy_points: shape(svc.buildEconomicPayload(PROCESS, { targetMetric: 'profit', numPareto: 3 })),
    cost_with_bounds: shape(svc.buildEconomicPayload(PROCESS, { targetMetric: 'cost', constraints: { g1c_f_in: [80, 120] } })),
    energy_seeded_links: shape(svc.buildEconomicPayload(PROCESS, { targetMetric: 'energy' })),
    empty_process_blocked: shape(svc.buildEconomicPayload('', { targetMetric: 'profit' })),
  };
}

/**
 * 采集完整离线快照。四个容差/豁免变体按固定顺序施加，每步都重新采集 DVR 结果。
 */
function collectSnapshot(root, ctx) {
  const db = requireDist(root, 'main/database').getDatabase();

  const snapshot = {
    fixture_version: FIXTURE_VERSION,
    scope: '离线可复现部分：图谱叠加、全局物理校验、DVR 任务衡算、经济寻优 payload 组装。'
      + ' XGBoost/GPR、OOD、Conformal、反算与 GPBO 策略点需在线 ml_server，见 v62-g1-characterization-online。',

    overlay: collectOverlay(root, ctx),
    global_physics: collectGlobalPhysics(root, ctx),

    task_balance_variants: {},

    econ_payload: collectEconPayload(root),
  };

  // 出厂内置的 G4 全局衡算规则：容差解析链的第一优先级本来就由它占据，
  // 因此"默认 5%"在**新库出厂态**下是否生效取决于该行。先把它作为事实冻结。
  const builtin = db.prepare(
    "SELECT rule_code,enabled,upper_bound FROM constraint_rules WHERE rule_code='GLOBAL-MASS-BALANCE'"
  ).get();
  snapshot.builtin_mass_balance_rule = builtin
    ? { present: true, enabled: builtin.enabled, upper_bound: builtin.upper_bound }
    : { present: false };

  // 出厂内置的周期设备类目：决定哪些 equipment_class 在新库上就已被豁免衡算。
  snapshot.builtin_cyclic_classes = db.prepare(
    'SELECT DISTINCT applies_to_class AS c FROM cycle_type_defs WHERE applies_to_class IS NOT NULL AND is_active=1 ORDER BY c'
  ).all().map(r => r.c);

  // 变体 0：新库出厂态，不做任何改动。
  snapshot.task_balance_variants.as_seeded = collectTaskBalance(root, ctx);

  // 变体 1：显式禁用 G4 规则且无 app_settings → 落到硬编码默认值。
  db.prepare("UPDATE constraint_rules SET enabled=0 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
  snapshot.task_balance_variants.default_tolerance = collectTaskBalance(root, ctx);

  // 变体 2：app_settings 覆盖默认值（规则仍禁用）。
  db.prepare('INSERT INTO app_settings(setting_key,setting_value)VALUES(?,?)').run('dvr_residual_tol', '0.3');
  snapshot.task_balance_variants.app_setting_tolerance = collectTaskBalance(root, ctx);

  // 变体 3：启用 G4 规则并置 upper_bound=3（百分数）→ 应优先于 app_settings 的 0.3。
  db.prepare("UPDATE constraint_rules SET enabled=1, upper_bound=3 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
  snapshot.task_balance_variants.g4_rule_tolerance_wins = collectTaskBalance(root, ctx);

  // 变体 4：周期设备类目豁免（用专属 code，避免与出厂种子冲突）
  db.prepare('INSERT INTO cycle_type_defs(code,label,applies_to_class,is_active)VALUES(?,?,?,1)').run('g1c_cycle', 'G1C周期', 'reactor');
  snapshot.task_balance_variants.cyclic_class_exempt = collectTaskBalance(root, ctx);

  return snapshot;
}

module.exports = { FIXTURE_VERSION, PROCESS, FOREIGN_PROCESS, BATCH_ID, buildFixture, collectSnapshot };
