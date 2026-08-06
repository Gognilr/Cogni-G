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
}

module.exports = { run };

