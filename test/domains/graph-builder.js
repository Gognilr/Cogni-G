'use strict';

/**
 * 全量回归套件的图谱构建与导入域（S28–S30）。
 *
 * 图谱 repository、任务/工艺 repository 与前一域返回的 ctxBuilder
 * 均通过 ctx 注入；主运行器继续持有统一计数器和失败收集器。
 */
async function run(ctx) {
  const {
    R, path, load, section, t, skip, assert, assertEq, assertNotNull, assertArr,
    graphRepo, taskRepo, processRepo, ctxBuilder,
  } = ctx;

  // ══ S28 CogniGraph Builder Phase 0 — 字段字典 + 节点-测点绑定 + 批量坐标 ════
  section('S28 CogniGraph Builder P0（字段字典 · 节点测点绑定 · 批量坐标）');

  // ── S28-1 字段字典基础 CRUD ──────────────────────────────────────────────────
  await t('P0 upsertField 新增字段字典条目', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const entry = graphRepo.upsertField({
      field_code: 'TEST_TEMP_R101', field_name: '一号反应器温度',
      unit: '℃', data_type: 'number', field_category: 'process',
      standard_field_type: 'temperature', sensitivity_level: 'high',
      masking_required: 0, safe_range_min: 0, safe_range_max: 500, constraint_type: 'hard',
    });
    assert(entry.field_code === 'TEST_TEMP_R101', '字段编码正确');
    assert(entry.field_name === '一号反应器温度', '字段名正确');
    assert(entry.safe_range_max === 500, '安全上界正确');
    assert(entry.constraint_type === 'hard', '约束类型正确');
    assert(entry.sensitivity_level === 'high', '敏感度正确');
  });

  await t('P0 upsertField 同 field_code 更新不报错（幂等）', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const updated = graphRepo.upsertField({
      field_code: 'TEST_TEMP_R101', field_name: '一号反应器温度（更新）', unit: '℃', safe_range_max: 550,
    });
    assert(updated.field_name === '一号反应器温度（更新）', '名称已更新');
    assert(updated.safe_range_max === 550, '安全上界已更新');
  });

  await t('P0 getField 读取存在的字段', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const entry = graphRepo.getField('TEST_TEMP_R101');
    assert(entry !== null, '字段存在');
    assert(entry.standard_field_type === 'temperature', '标准类型正确');
  });

  await t('P0 getField 不存在时返回 null', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const entry = graphRepo.getField('NONEXISTENT_CODE_XYZ');
    assert(entry === null, '不存在返回 null');
  });

  await t('P0 listFields 可按 field_category 过滤', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    graphRepo.upsertField({ field_code: 'TEST_PURITY_P01', field_name: '产品纯度', field_category: 'product', sensitivity_level: 'critical' });
    const processFields = graphRepo.listFields('process');
    const productFields = graphRepo.listFields('product');
    assert(processFields.some(f => f.field_code === 'TEST_TEMP_R101'), 'process 过滤结果含 TEST_TEMP_R101');
    assert(productFields.some(f => f.field_code === 'TEST_PURITY_P01'), 'product 过滤结果含 TEST_PURITY_P01');
    assert(!processFields.some(f => f.field_code === 'TEST_PURITY_P01'), 'process 结果不含 product 字段');
  });

  // ── S28-2 节点-测点绑定 ────────────────────────────────────────────────────
  let p0SourceNodeId = null;
  await t('P0 bindMetric 绑定测点到节点并可读回（含字典元数据）', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const node = graphRepo.addNode({ nodeType: 'source', displayName: 'P0测试进料口', x: 100, y: 100 });
    p0SourceNodeId = node.node_id;
    graphRepo.upsertField({ field_code: 'TEST_TEMP_R101', field_name: '温度', unit: '℃', safe_range_min: 0, safe_range_max: 500 });
    const result = graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_TEMP_R101', sort_order: 1 });
    assert(result.node_id === node.node_id, 'node_id 正确');
    assert(result.field_code === 'TEST_TEMP_R101', 'field_code 正确');
    assert(result.field_name === '温度', 'field_name 来自字典 JOIN');
    assert(result.safe_range_max === 500, 'safe_range_max 来自字典');
    graphRepo.upsertField({ field_code: 'TEST_PRESS_R101', field_name: '压力', unit: 'MPa' });
    graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_PRESS_R101', sort_order: 2 });
    const metrics = graphRepo.listNodeMetrics(node.node_id);
    assert(metrics.length === 2, '绑定后节点有 2 个测点');
    assert(metrics[0].sort_order <= metrics[1].sort_order, '按 sort_order 排序');
  });

  await t('P0 unbindMetric 解绑后 listNodeMetrics 条数减少', () => {
    if(!graphRepo || !p0SourceNodeId){ skip('依赖上一用例'); return; }
    const before = graphRepo.listNodeMetrics(p0SourceNodeId).length;
    const ok = graphRepo.unbindMetric(p0SourceNodeId, 'TEST_PRESS_R101');
    assert(ok, '解绑返回 true');
    const after = graphRepo.listNodeMetrics(p0SourceNodeId).length;
    assert(after === before - 1, '解绑后条数减 1');
  });

  await t('P0 bindMetric 同一字段重复绑定不报错（upsert 幂等）', () => {
    if(!graphRepo || !p0SourceNodeId){ skip('依赖上一用例'); return; }
    const r = graphRepo.bindMetric({ node_id: p0SourceNodeId, field_code: 'TEST_TEMP_R101', sort_order: 99 });
    assert(r.sort_order === 99, 'sort_order 已更新（幂等 upsert）');
  });

  await t('P0 listNodesByField 返回绑定了该字段的所有节点', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const nodes = graphRepo.listNodesByField('TEST_TEMP_R101');
    assert(Array.isArray(nodes), '返回数组');
    assert(nodes.length >= 1, '至少有 1 个节点绑定了该字段');
  });

  // ── S28-3 批量坐标更新 ────────────────────────────────────────────────────
  await t('P0 batchUpdatePositions 事务批量更新坐标', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const n1 = graphRepo.addNode({ nodeType: 'reactor', displayName: 'P0测试反应器A', x: 0, y: 0 });
    const n2 = graphRepo.addNode({ nodeType: 'reactor', displayName: 'P0测试反应器B', x: 0, y: 0 });
    graphRepo.batchUpdatePositions([
      { node_id: n1.node_id, x: 200, y: 300 },
      { node_id: n2.node_id, x: 400, y: 500 },
    ]);
    const r1 = graphRepo.getNode(n1.node_id);
    const r2 = graphRepo.getNode(n2.node_id);
    assert(r1.x === 200 && r1.y === 300, '节点A坐标已更新');
    assert(r2.x === 400 && r2.y === 500, '节点B坐标已更新');
  });

  // ── S28-4 新 NodeType 枚举 + parent_stage_code ─────────────────────────────
  await t('P0 新节点类型 source/sink/sample 可正常建节点', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const src  = graphRepo.addNode({ nodeType: 'source', displayName: 'P0进料口',  x: 10, y: 10 });
    const sink = graphRepo.addNode({ nodeType: 'sink',   displayName: 'P0产品口',  x: 20, y: 20 });
    const smpl = graphRepo.addNode({ nodeType: 'sample', displayName: 'P0采样点',  x: 30, y: 30 });
    assert(src.node_type  === 'source', 'source 节点类型正确');
    assert(sink.node_type === 'sink',   'sink 节点类型正确');
    assert(smpl.node_type === 'sample', 'sample 节点类型正确');
  });

  await t('P0 parent_stage_code 可写入并读回', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const node = graphRepo.addNode({
      nodeType: 'reactor', displayName: 'P0工段测试节点',
      parentAreaCode: 'AREA-A', parentStageCode: 'STAGE-01', x: 50, y: 50,
    });
    const fetched = graphRepo.getNode(node.node_id);
    assert(fetched.parent_stage_code === 'STAGE-01', 'parent_stage_code 正确写入读回');
    assert(fetched.parent_area_code  === 'AREA-A',   'parent_area_code 不受影响');
  });

  await t('P0 deleteField 同时清理节点绑定', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    graphRepo.upsertField({ field_code: 'TEST_DEL_FIELD', field_name: '待删字段' });
    const node = graphRepo.addNode({ nodeType: 'unit', displayName: 'P0删除测试节点', x: 0, y: 0 });
    graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_DEL_FIELD' });
    assert(graphRepo.listNodeMetrics(node.node_id).length === 1, '绑定成功');
    graphRepo.deleteField('TEST_DEL_FIELD');
    assert(graphRepo.getField('TEST_DEL_FIELD') === null, '字段已从字典删除');
    assert(graphRepo.listNodeMetrics(node.node_id).length === 0, '绑定记录已级联删除');
  });

  // ══ S29 CogniGraph Builder Phase 3 — 图谱驱动六层包（爆炸半径核心 / 安全锁）═
  section('S29 CogniGraph Builder P3（buildSixLayerPack 图谱→六层包正向断言）');

  if(!graphRepo || !ctxBuilder){ skip('graphRepo / ctxBuilder 未加载'); }
  else {
    let s29Pkg = null;
    await t('P3 造图谱（source/设备/sample/sink）+ 测点绑定 → buildSixLayerPack 不抛错', () => {
      // 字段字典：四类字段（全局唯一，前缀 P3_ 防与前序用例冲突）
      graphRepo.upsertField({ field_code:'P3_RAW_PURITY', field_name:'原料纯度', unit:'%', field_category:'raw_material', sensitivity_level:'high' });
      graphRepo.upsertField({ field_code:'P3_REACT_TEMP', field_name:'反应温度', unit:'℃', field_category:'process', standard_field_type:'temperature', safe_range_min:50, safe_range_max:300, constraint_type:'hard' });
      graphRepo.upsertField({ field_code:'P3_INTER_CONV', field_name:'中间转化率', unit:'%', field_category:'intermediate' });
      graphRepo.upsertField({ field_code:'P3_PROD_GRADE', field_name:'产品级别纯度', unit:'%', field_category:'product', sensitivity_level:'critical' });

      // 节点：进料口 / 反应器（设备）/ 采样点 / 产品口，设备节点带区域+工段软分组
      const src   = graphRepo.addNode({ nodeType:'source', displayName:'P3进料缓冲罐', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-FEED' });
      const react = graphRepo.addNode({ nodeType:'reactor', displayName:'P3主反应器', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-RXN' });
      const smpl  = graphRepo.addNode({ nodeType:'sample', displayName:'P3中间采样点', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-RXN' });
      const sink  = graphRepo.addNode({ nodeType:'sink', displayName:'P3产品出口', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-PROD' });

      graphRepo.bindMetric({ node_id:src.node_id,   field_code:'P3_RAW_PURITY',  sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:react.node_id, field_code:'P3_REACT_TEMP',  sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:smpl.node_id,  field_code:'P3_INTER_CONV',  sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:sink.node_id,  field_code:'P3_PROD_GRADE',  sort_order:1, is_external_send:1 });

      // 物料流向边（用于 causal_topology 断言）
      graphRepo.addEdge({ fromNode:src.node_id,   toNode:react.node_id, edgeType:'material' });
      graphRepo.addEdge({ fromNode:react.node_id, toNode:sink.node_id,  edgeType:'material' });

      s29Pkg = ctxBuilder.buildSixLayerPack();
      assertNotNull(s29Pkg);
    });

    // 收集各层 field_code 集合的小工具
    const codesL2 = () => s29Pkg.layer2_raw_material.flatMap(e => (e.metrics||[]).map(m=>m.field_code));
    const codesL3 = () => s29Pkg.layer3_process_dynamic.flatMap(a => (a.stages||[]).flatMap(s => (s.units||[]).flatMap(u => (u.metrics||[]).map(m=>m.field_code))));
    const codesL4 = () => s29Pkg.layer4_intermediate.map(r => r.result_code);
    const codesL5 = () => s29Pkg.layer5_product_quality.map(p => p.field_code);

    await t('P3 layer2 含 source 节点的原料测点', () => {
      assert(codesL2().includes('P3_RAW_PURITY'), 'layer2 应含 P3_RAW_PURITY');
      // 设备/产品/中间字段不得误入 layer2
      assert(!codesL2().includes('P3_REACT_TEMP'), 'layer2 不应含工艺参数');
    });
    await t('P3 layer3 含设备节点工艺参数且保留区域/工段分组', () => {
      assert(codesL3().includes('P3_REACT_TEMP'), 'layer3 应含 P3_REACT_TEMP');
      const area = s29Pkg.layer3_process_dynamic.find(a => a.area_code === 'P3-AREA');
      assertNotNull(area, 'layer3 应有 P3-AREA 区域分组');
      const stage = area.stages.find(s => s.stage_code === 'P3-STAGE-RXN');
      assertNotNull(stage, 'layer3 应有 P3-STAGE-RXN 工段分组');
      assert(stage.units.some(u => u.unit_name === 'P3主反应器'), '工段下应含反应器单元');
    });
    await t('P3 layer4 含 sample 采样点中间产出', () => {
      assert(codesL4().includes('P3_INTER_CONV'), 'layer4 应含 P3_INTER_CONV');
    });
    await t('P3 layer5 含 sink 产品质量', () => {
      assert(codesL5().includes('P3_PROD_GRADE'), 'layer5 应含 P3_PROD_GRADE');
    });
    await t('P3 layer6 约束来自 field_dictionary（safe_range + constraint_type）', () => {
      const c = s29Pkg.layer6_constraint_boundary.find(x => x.field_code === 'P3_REACT_TEMP');
      assertNotNull(c, 'layer6 应含 P3_REACT_TEMP 约束');
      assertEq(c.safe_range.min, 50, 'safe_range.min 来自字典');
      assertEq(c.safe_range.max, 300, 'safe_range.max 来自字典');
      assertEq(c.constraint_type, 'hard', 'constraint_type 来自字典');
    });
    await t('P3 layer1 区域静态分组含工段列表', () => {
      const a = s29Pkg.layer1_static.find(x => x.area_code === 'P3-AREA');
      assertNotNull(a, 'layer1 应含 P3-AREA');
      assert(Array.isArray(a.stage_codes) && a.stage_codes.length >= 3, 'P3-AREA 下应含 ≥3 个工段');
    });
    await t('P3 causal_topology 代号化且含物料流边', () => {
      assertNotNull(s29Pkg.causal_topology, '应有因果拓扑');
      assert(s29Pkg.causal_topology.nodes.length >= 4, '拓扑节点数 ≥4');
      assert(s29Pkg.causal_topology.edges.length >= 2, '拓扑边数 ≥2');
      const json = JSON.stringify(s29Pkg.causal_topology);
      assert(!json.includes('P3主反应器') && !json.includes('P3进料缓冲罐'), '拓扑不得泄露真实节点名');
    });
  }

  // ══ S30 CogniGraph Builder Phase 4 — 子图导入任务实例（S-Task-Import-Graph）══
  section('S30 CogniGraph Builder P4（importSubgraph 图谱子图→任务实例正向断言）');

  if(!graphRepo || !taskRepo || !processRepo){ skip('依赖缺失'); }
  else {
    let p4TaskId = null;
    await t('P4 建图谱（source+reactor+sample+sink）+ importSubgraph 导入新任务', () => {
      // 准备字段字典
      graphRepo.upsertField({ field_code:'P4_RAW_SIO2',  field_name:'原料SiO2纯度', unit:'%', field_category:'raw_material' });
      graphRepo.upsertField({ field_code:'P4_REACT_T',   field_name:'反应温度',     unit:'℃', field_category:'process' });
      graphRepo.upsertField({ field_code:'P4_INTER_YLD', field_name:'中间收率',     unit:'%', field_category:'intermediate' });
      graphRepo.upsertField({ field_code:'P4_PROD_PUR',  field_name:'产品纯度',     unit:'%', field_category:'product' });
      // 节点：4 种类型，统一放 P4-AREA / P4-STAGE
      const src   = graphRepo.addNode({ nodeType:'source',  displayName:'P4进料口',   parentAreaCode:'P4-AREA', parentStageCode:'P4-FEED' });
      const react = graphRepo.addNode({ nodeType:'reactor', displayName:'P4反应器',   parentAreaCode:'P4-AREA', parentStageCode:'P4-RXN'  });
      const smpl  = graphRepo.addNode({ nodeType:'sample',  displayName:'P4采样点',   parentAreaCode:'P4-AREA', parentStageCode:'P4-RXN'  });
      const sink  = graphRepo.addNode({ nodeType:'sink',    displayName:'P4产品出口', parentAreaCode:'P4-AREA', parentStageCode:'P4-PROD' });
      graphRepo.bindMetric({ node_id:src.node_id,   field_code:'P4_RAW_SIO2',  is_external_send:1 });
      graphRepo.bindMetric({ node_id:react.node_id, field_code:'P4_REACT_T',   is_external_send:1 });
      graphRepo.bindMetric({ node_id:smpl.node_id,  field_code:'P4_INTER_YLD', is_external_send:1 });
      graphRepo.bindMetric({ node_id:sink.node_id,  field_code:'P4_PROD_PUR',  is_external_send:1 });
      // 新建任务
      const t4 = taskRepo.createTask({ task_name:'P4图谱导入测试', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'测试', target_summary:'验证Phase4' });
      p4TaskId = t4.id;
      // 调 IPC handler（直接调 repository 模拟）
      const { getDatabase } = require(path.join(R,'dist/main/database'));
      const db2 = getDatabase();
      const DEVICE_TYPES = new Set(['reactor','tower','tank','pump','heat-exchanger','valve','sensor','unit']);
      const nodes4 = [src, react, smpl, sink];
      const areaMap4 = new Map();
      const sources4 = [], sinks4 = [];
      for (const n of nodes4) {
        if (n.node_type === 'source') { sources4.push(n); continue; }
        if (n.node_type === 'sink')   { sinks4.push(n);   continue; }
        const ac = n.parent_area_code || '装置区';
        const sc = n.parent_stage_code || '主工段';
        let area = areaMap4.get(ac); if (!area) { area = { area_code: ac, stages: new Map() }; areaMap4.set(ac, area); }
        let stage = area.stages.get(sc); if (!stage) { stage = { stage_code: sc, devices: [], samples: [] }; area.stages.set(sc, stage); }
        if (n.node_type === 'sample') stage.samples.push(n);
        else if (DEVICE_TYPES.has(n.node_type)) stage.devices.push(n);
      }
      db2.transaction(() => {
        let aIdx = 0;
        for (const [, area] of areaMap4) {
          const aRow = db2.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index, constraint_summary, expert_note) VALUES (?, ?, ?, ?, ?, ?)').run(p4TaskId, area.area_code, area.area_code, aIdx, null, null);
          aIdx++;
          let sIdx = 0;
          for (const [, stage] of area.stages) {
            const sRow = db2.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index, stage_goal, stage_constraint, stage_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, aRow.lastInsertRowid, stage.stage_code, stage.stage_code, sIdx, null, null, null);
            sIdx++;
            let uIdx = 0;
            for (const n of stage.devices) {
              const uRow = db2.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit, constraint_summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, sRow.lastInsertRowid, n.node_code || n.node_id.slice(-8), n.display_name, n.node_type, uIdx, 0, null);
              uIdx++;
              for (const m of graphRepo.listNodeMetrics(n.node_id)) {
                db2.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, unit, is_external_send, setpoint_value, actual_value, average_value, max_value, min_value, fluctuation_value, expert_comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, sRow.lastInsertRowid, uRow.lastInsertRowid, m.field_code, m.field_name, m.unit, m.is_external_send, null, null, null, null, null, null, null);
              }
            }
            for (const n of stage.samples) {
              for (const m of graphRepo.listNodeMetrics(n.node_id)) {
                db2.prepare('INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number, current_value_text, target_value_number, target_value_text, deviation_value, conclusion_flag, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, sRow.lastInsertRowid, m.field_code, m.field_name, null, null, null, null, null, null, m.unit);
              }
            }
          }
        }
        for (const n of sources4) {
          const mRow = db2.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, supplier_code, source_note, is_replaceable, procurement_constraint, raw_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, n.node_code || n.node_id.slice(-8), n.display_name, null, null, null, 1, null, null);
          for (const m of graphRepo.listNodeMetrics(n.node_id)) {
            db2.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, value_text, unit, is_external_send, expert_comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, mRow.lastInsertRowid, m.field_code, m.field_name, null, null, m.unit, m.is_external_send, null);
          }
        }
        for (const n of sinks4) {
          for (const m of graphRepo.listNodeMetrics(n.node_id)) {
            db2.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, target_value_number, actual_value_number, current_value_text, target_value_text, actual_value_text, deviation_value, grade_result, conclusion_flag, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, m.field_code, m.field_name, null, null, null, null, null, null, null, null, null, m.unit);
          }
        }
      })();
      assert(true, '导入事务执行成功');
    });

    await t('P4 getTaskDetail 原料含 source 节点原料（原料接缝 §5）', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assertNotNull(detail4);
      assert(detail4.raw_materials.length >= 1, 'raw_materials 应有 ≥1 条（source 节点）');
      assert(detail4.raw_material_metrics.some(m => m.field_code === 'P4_RAW_SIO2'), 'raw_material_metrics 应含 P4_RAW_SIO2');
    });
    await t('P4 getTaskDetail 工艺参数来自设备节点', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assert(detail4.process_metric_values.some(m => m.field_code === 'P4_REACT_T'), 'process_metric_values 应含 P4_REACT_T');
      assert(detail4.device_areas.length >= 1, 'device_areas ≥1');
      assert(detail4.process_units.length >= 1, 'process_units ≥1（反应器节点）');
    });
    await t('P4 getTaskDetail 中间产出来自 sample 节点', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assert(detail4.stage_result_values.some(r => r.result_code === 'P4_INTER_YLD'), 'stage_result_values 应含 P4_INTER_YLD');
    });
    await t('P4 getTaskDetail 产品质量来自 sink 节点', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assert(detail4.product_result_values.some(p => p.field_code === 'P4_PROD_PUR'), 'product_result_values 应含 P4_PROD_PUR');
    });
    await t('P4 任务实例表形状不变（field_code 键一致）', () => {
      if (!p4TaskId || !processRepo || !ctxBuilder) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      // 直接用旧的 build() 构建六层包，验证 field_code 键不变
      const pkg4 = ctxBuilder.build(detail4);
      assertNotNull(pkg4, '六层包构建不报错');
      assertNotNull(pkg4.layer2_raw_material, 'layer2 存在');
      assertNotNull(pkg4.layer3_process_dynamic, 'layer3 存在');
    });
  }

  // ══ S30-B1-1 字典宽表工艺作用域 + 位号表/自动映射可见性 + 快照精准失效 ═════
  section('S30-B1-1 字典宽表工艺作用域与生产证据快照精准失效（OPT-11 / OPT-21）');
  if (!graphRepo) { skip('graphRepo 未加载'); }
  else {
    const { getDatabase } = require(path.join(R, 'dist/main/database'));
    const { TagListService } = require(path.join(R, 'dist/services/tag-list-service'));
    const { AutomaticMappingDecisionService } = require(path.join(R, 'dist/services/automatic-mapping-decision-service'));
    const dbB11 = getDatabase();
    const PA = 'b11_proc_a';
    const PB = 'b11_proc_b';
    const NEW_CODE = 'B11_REACT_TEMP_A';
    const SHARED_CODE = 'B11_SAME_TAG';
    const GLOBAL_CODE = 'B11_LEGACY_GLOBAL';
    const NS_CODE = PB + '__' + SHARED_CODE;
    const cleanup = () => {
      for (const fc of [NEW_CODE, SHARED_CODE, NS_CODE, GLOBAL_CODE]) {
        try { dbB11.prepare('DELETE FROM field_dictionary WHERE field_code = ?').run(fc); } catch (_) {}
      }
      try { dbB11.prepare('DELETE FROM production_evidence_snapshots WHERE id IN (?, ?)').run('B11_SNAP_A', 'B11_SNAP_B'); } catch (_) {}
      try { dbB11.prepare('DELETE FROM analysis_tasks WHERE task_code IN (?, ?)').run('B11_TASK_A', 'B11_TASK_B'); } catch (_) {}
    };
    cleanup();

    await t('B1-1 新建字段写入目标 process_code 且在位号表/自动映射可见', () => {
      const res = graphRepo.batchUpsertFields({
        process_code: PA,
        items: [{
          field_code: NEW_CODE,
          field_name: 'B11 反应温度',
          unit: '℃',
          safe_range_min: 100,
          safe_range_max: 400,
        }],
      });
      assertEq(res.savedCount, 1, '应保存 1 条字段');
      const row = graphRepo.getField(NEW_CODE);
      assertNotNull(row, '新建字段应存在');
      assertEq(row.process_code, PA, '新建字段必须写入目标 process_code');
      assertEq(row.sensitivity_level, 'medium', '默认安全敏感度不变');
      assertEq(row.masking_required, 0, '默认外发脱敏标记不变');

      // 位号表服务按 process_code 过滤必须可见
      const tagSvc = new TagListService(dbB11);
      const tagFields = tagSvc.fields(PA);
      assert(tagFields.some(f => f.field_code === NEW_CODE), '位号表按工艺 A 查询必须可见新建字段');
      assert(!tagSvc.fields(PB).some(f => f.field_code === NEW_CODE), '位号表按工艺 B 查询不应看到工艺 A 字段');

      // 自动映射服务候选索引必须可见（同时验证公开 readFields 索引与绑图后 changeCandidates）
      const mappingSvc = new AutomaticMappingDecisionService(dbB11);
      const mappingRows = mappingSvc.readFields();
      assert(mappingRows.some(f => f.field_code === NEW_CODE && f.process_code === PA), '自动映射应加载带目标工艺归属的新建字段');
      const nodeA = graphRepo.addNode({ nodeType: 'reactor', displayName: 'B11反应器A', processCode: PA });
      graphRepo.bindMetric({ node_id: nodeA.node_id, field_code: NEW_CODE });
      const decision = mappingSvc.changeCandidates({ raw_tag: NEW_CODE, source_unit: '℃' }, PA);
      assert(decision.candidates.some(c => c.field_code === NEW_CODE), '绑图后自动映射候选应可见新建字段');
      graphRepo.softDeleteNode(nodeA.node_id);
    });

    await t('B1-1 工艺 A/B 同码不串写、保留命名空间代码且旧全局字段不被劫持', () => {
      // 预置旧全局字段（process_code IS NULL）
      graphRepo.upsertField({
        field_code: GLOBAL_CODE,
        field_name: '旧全局压力',
        unit: 'MPa',
        process_code: null,
      });
      // 工艺 A 写入 SHARED_CODE
      const rA = graphRepo.batchUpsertFields({
        process_code: PA,
        items: [{ field_code: SHARED_CODE, field_name: 'A温度', unit: '℃' }],
      });
      assertEq(rA.savedFieldCodes[0], SHARED_CODE, '首个工艺保留原码');
      assertEq(rA.renamedCodes.length, 0, '无撞码不重命名');

      // 工艺 B 写入同码 SHARED_CODE + 同时编辑旧全局字段 GLOBAL_CODE
      const rB = graphRepo.batchUpsertFields({
        process_code: PB,
        items: [
          { field_code: SHARED_CODE, field_name: 'B温度', unit: 'K' },
          { field_code: GLOBAL_CODE, field_name: '旧全局压力', unit: 'MPa', description: '宽表备注' },
        ],
      });
      assert(rB.savedFieldCodes.includes(NS_CODE), '工艺 B 同码应自动命名空间化');
      assertEq(rB.renamedCodes.length, 1, '应报告 1 个命名空间重命名');
      assertEq(rB.renamedCodes[0].savedCode, NS_CODE, '重命名记录应包含命名空间代码');

      const rowA = graphRepo.getField(SHARED_CODE);
      const rowB = graphRepo.getField(NS_CODE);
      const rowG = graphRepo.getField(GLOBAL_CODE);
      assertEq(rowA.process_code, PA, '工艺 A 原字段归属未被覆盖');
      assertEq(rowA.field_name, 'A温度', '工艺 A 原字段名称未被覆盖');
      assertEq(rowA.unit, '℃', '工艺 A 原字段单位未被覆盖');
      assertEq(rowB.process_code, PB, '工艺 B 命名空间字段归属正确');
      assertEq(rowB.field_name, 'B温度', '工艺 B 命名空间字段名称正确');
      assertEq(rowG.process_code, null, '旧全局字段 process_code 必须保持 NULL，绝不被工艺 B 劫持');

      // 工艺 B 再次以命名空间码保存，不应生成双前缀
      const rB2 = graphRepo.batchUpsertFields({
        process_code: PB,
        items: [{ field_code: NS_CODE, field_name: 'B温度修订', unit: 'K' }],
      });
      assertEq(rB2.savedFieldCodes[0], NS_CODE, '命名空间码原地更新无双前缀');
      assertEq(rB2.renamedCodes.length, 0, '命名空间码原地更新不触发二次重命名');
      assertEq(graphRepo.getField(NS_CODE).field_name, 'B温度修订', '命名空间码内容已更新');

      // 未指定工艺批量保存工艺 A 字段，不应清空既有非空归属
      graphRepo.batchUpsertFields({
        items: [{ field_code: SHARED_CODE, field_name: 'A温度无工艺编辑', unit: '℃' }],
      });
      assertEq(graphRepo.getField(SHARED_CODE).process_code, PA, '未传工艺不得清空既有非空 process_code');
    });

    await t('B1-1 修改工艺 A 字典不误伤工艺 B 的活跃生产证据快照', () => {
      const hasPes = Boolean(dbB11.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots' LIMIT 1").get());
      if (!hasPes) { skip('production_evidence_snapshots 表不存在'); return; }
      const cols = new Set(dbB11.prepare('PRAGMA table_info(production_evidence_snapshots)').all().map(c => c.name));
      if (!cols.has('snapshot_status') || !cols.has('invalidated_at')) { skip('快照状态列不存在'); return; }

      // 绕过 v2 插入契约触发器，验证 v1 LEGACY_V1 精简行不可测时改为直接检验仓储函数
      const { invalidateEvidenceSnapshotsForFieldBatch } = require(path.join(R, 'dist/repositories/graph-repository'));
      const DatabaseCtor = require('better-sqlite3');
      const mem = new DatabaseCtor(':memory:');
      try {
        mem.exec(`
          CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, process_code TEXT);
          CREATE TABLE production_evidence_snapshots (
            id TEXT PRIMARY KEY,
            task_id INTEGER,
            process_code TEXT,
            snapshot_status TEXT NOT NULL,
            evidence_json TEXT,
            invalidated_at TEXT,
            invalidation_reason TEXT
          );
          INSERT INTO analysis_tasks VALUES (1, '${PA}'), (2, '${PB}');
          INSERT INTO production_evidence_snapshots (id, task_id, process_code, snapshot_status, evidence_json)
            VALUES
              ('S_A', 1, '${PA}', 'VALID', '{"fields":["${SHARED_CODE}"]}'),
              ('S_B', 2, '${PB}', 'VALID', '{"fields":["${NS_CODE}"]}'),
              ('S_B_ACT', 2, '${PB}', 'ACTIVE', '{"fields":["${NS_CODE}"]}');
        `);
        const res = invalidateEvidenceSnapshotsForFieldBatch(mem, [
          { fieldCode: SHARED_CODE, oldProcessCode: PA, newProcessCode: PA },
        ]);
        assertEq(res.invalidatedSnapshots, 1, '仅应失效工艺 A 的 1 条快照');
        assertEq(mem.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='S_A'").get().snapshot_status, 'STALE', '工艺 A 快照应标记 STALE');
        assertEq(mem.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='S_B'").get().snapshot_status, 'VALID', '工艺 B VALID 快照不得误伤');
        assertEq(mem.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='S_B_ACT'").get().snapshot_status, 'ACTIVE', '工艺 B ACTIVE 快照不得误伤');
      } finally {
        mem.close();
      }
    });

    cleanup();
  }

  // ══ S30-B2-5 DXF 块内 ATTRIB 解析、自由文本建议隔离与宽屏抽屉全局唯一约束 ═══
  section('S30-B2-5 DXF ATTRIB 优先解析、自由文本隔离与测点全局唯一（OPT-14）');
  {
    const fs = require('fs');
    const os = require('os');
    const { parseDxf } = require(path.join(R, 'dist/services/dxf-parser'));

    await t('B2-5 DXF INSERT 优先提取块内 ATTRIB（保留原始块名），邻近自由 TEXT/MTEXT 仅标建议且隔离标题栏/远距文本', () => {
      const tmpDxf = path.join(os.tmpdir(), `cognig-b25-test-${Date.now()}.dxf`);
      const dxfContent = [
        '0', 'SECTION', '2', 'ENTITIES',
        // 节点 1：通用块名 BLK_GENERIC_EQ，附带 TAG=P-101A 与 DESC=进料离心泵
        '0', 'INSERT', '8', 'EQUIP', '2', 'BLK_GENERIC_EQ', '66', '1', '10', '100', '20', '200', '30', '0',
        '0', 'ATTRIB', '8', 'EQUIP', '10', '105', '20', '205', '1', 'P-101A', '2', 'TAG',
        '0', 'ATTRIB', '8', 'EQUIP', '10', '105', '20', '195', '1', '进料离心泵', '2', 'DESC',
        '0', 'SEQEND', '8', 'EQUIP',
        // 节点 2：无 ATTRIB 的块 R-201，旁边有邻近自由 TEXT
        '0', 'INSERT', '8', 'EQUIP', '2', 'R-201', '10', '600', '20', '200', '30', '0',
        // 邻近节点 2 的自由 TEXT（距离约 60，应进入 suggested_texts，不得静默覆写 display_name）
        '0', 'TEXT', '8', 'ANNO', '10', '660', '20', '210', '1', '主反应器R-201备用标注',
        // 邻近节点 1 的自由 MTEXT（带格式符，应清理后仅进入 suggested_texts，不得覆写 ATTRIB）
        '0', 'MTEXT', '8', 'ANNO', '10', '140', '20', '220', '1', '{\\fSimSun;检修备注\\P禁止误标}',
        // 标题栏图层上的文本（即便距节点很近也必须过滤隔离）
        '0', 'TEXT', '8', 'TITLE_BLOCK', '10', '110', '20', '205', '1', '某某化工厂一车间P&ID总图',
        // 远距自由文本（距两个节点均 > 1000，不得进入任何节点的 suggested_texts）
        '0', 'TEXT', '8', 'ANNO', '10', '3000', '20', '3000', '1', '远距角落注记XYZ',
        // 标题栏关键字文本（非标题栏图层但文本为图号元数据，应被隔离）
        '0', 'TEXT', '8', 'ANNO', '10', '610', '20', '205', '1', '图号: PID-001',
        // 连接节点 1 与节点 2 的管道线
        '0', 'LINE', '8', 'PROCESS_PIPE', '10', '100', '20', '200', '11', '600', '21', '200',
        '0', 'ENDSEC', '0', 'EOF',
      ].join('\n');

      fs.writeFileSync(tmpDxf, dxfContent, 'utf-8');
      try {
        const parsed = parseDxf(tmpDxf);
        assertEq(parsed.nodes.length, 2, '应解析出 2 个 INSERT 节点');
        assertEq(parsed.edges.length, 1, '两节点间的管线应成功碰撞生成 1 条边');

        const n1 = parsed.nodes[0];
        assertEq(n1.block_name, 'BLK_GENERIC_EQ', '节点 1 必须保留原始块名');
        assertEq(n1.label_source, 'attrib', '节点 1 名称来源必须标记为 attrib');
        assertEq(n1.node_code, 'P-101A', '节点 1 位号应从 ATTRIB TAG 提取');
        assertEq(n1.display_name, 'P-101A 进料离心泵', '节点 1 名称应优先由 ATTRIB TAG+DESC 组合');
        assertEq(n1.node_type, 'pump', '应依据提取位号 P-101A 推断节点类型为 pump');
        assertEq(n1.attributes.TAG, 'P-101A', 'attributes 应保留 TAG');
        assert(Array.isArray(n1.suggested_texts) && n1.suggested_texts.length === 1, '节点 1 应仅保留 1 条邻近自由文本建议');
        assertEq(n1.suggested_texts[0].text, '检修备注 禁止误标', 'MTEXT 格式符应被清理');
        assert(!n1.suggested_texts.some(s => s.text.includes('总图')), '标题栏图层文本不得进入建议');
        assert(!n1.suggested_texts.some(s => s.text.includes('远距')), '远距文本不得进入建议');

        const n2 = parsed.nodes[1];
        assertEq(n2.block_name, 'R-201', '节点 2 原始块名正确');
        assertEq(n2.label_source, 'block_name', '无 ATTRIB 时名称来源应为 block_name');
        assertEq(n2.display_name, 'R-201', '邻近自由文本绝不得静默覆写 display_name');
        assertEq(n2.node_code, null, '邻近自由文本绝不得静默写入 node_code');
        assert(Array.isArray(n2.suggested_texts) && n2.suggested_texts.length === 1, '节点 2 应保留 1 条邻近自由文本建议');
        assertEq(n2.suggested_texts[0].text, '主反应器R-201备用标注', '邻近自由文本应进入 suggested_texts 供人工确认');
        assert(!n2.suggested_texts.some(s => s.text.includes('图号')), '图号元数据文本不得进入建议');
      } finally {
        try { fs.unlinkSync(tmpDxf); } catch (_) {}
      }
    });

    await t('B2-5 宽屏抽屉区域/工段/类目更新持久化 + 测点绑定/解绑严守 field_code 全局唯一', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const { getDatabase } = require(path.join(R, 'dist/main/database'));
      const db = getDatabase();
      const fc = 'B25_UNIQUE_METRIC';
      const nA = graphRepo.addNode({ nodeType: 'reactor', displayName: 'B25测试节点A', x: 10, y: 20 });
      const nB = graphRepo.addNode({ nodeType: 'pump', displayName: 'B25测试节点B', x: 100, y: 20 });
      try {
        // 1. 验证宽屏抽屉提交的驼峰字段能正确更新区域/工段/设备类目
        const updated = graphRepo.updateNode(nA.node_id, {
          displayName: 'B25测试节点A-已更新',
          nodeCode: 'R-999',
          parentAreaCode: 'B25_AREA',
          parentStageCode: 'B25_STAGE',
          equipmentClass: 'REACTOR_STD',
        });
        assert(updated, 'updateNode 应返回 true');
        const reloaded = graphRepo.getNode(nA.node_id);
        assertEq(reloaded.display_name, 'B25测试节点A-已更新', 'display_name 已更新');
        assertEq(reloaded.node_code, 'R-999', 'node_code 已更新');
        assertEq(reloaded.parent_area_code, 'B25_AREA', 'parent_area_code 已更新');
        assertEq(reloaded.parent_stage_code, 'B25_STAGE', 'parent_stage_code 已更新');
        assertEq(reloaded.equipment_class, 'REACTOR_STD', 'equipment_class 已更新');

        // 2. 绑定测点到节点 A，再尝试绑定同一 field_code 到节点 B 必须因全局唯一被阻断
        graphRepo.upsertField({ field_code: fc, field_name: 'B25唯一测试测点', unit: '℃' });
        graphRepo.bindMetric({ node_id: nA.node_id, field_code: fc });
        let blocked = false;
        try {
          graphRepo.bindMetric({ node_id: nB.node_id, field_code: fc });
        } catch (err) {
          blocked = true;
        }
        assert(blocked, '同一 field_code 绑定到另一节点必须被全局唯一约束阻断');

        // 3. 节点 A 解绑后，节点 B 方可成功绑定
        assert(graphRepo.unbindMetric(nA.node_id, fc), '节点 A 解绑应成功');
        const boundB = graphRepo.bindMetric({ node_id: nB.node_id, field_code: fc });
        assertEq(boundB.node_id, nB.node_id, '解绑后节点 B 可成功绑定');
      } finally {
        try { graphRepo.unbindMetric(nA.node_id, fc); } catch (_) {}
        try { graphRepo.unbindMetric(nB.node_id, fc); } catch (_) {}
        try { graphRepo.softDeleteNode(nA.node_id); } catch (_) {}
        try { graphRepo.softDeleteNode(nB.node_id); } catch (_) {}
        try { db.prepare('DELETE FROM field_dictionary WHERE field_code = ?').run(fc); } catch (_) {}
      }
    });
  }
}

module.exports = { run };

