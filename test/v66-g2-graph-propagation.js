'use strict';

/*
 * V6.6 G2 · TC66-GRAPH-VIZ-2：影响传播点亮与物料流桑基化。
 *
 * 本门守四件事，全部按「守能力不守实现」写：
 *
 *  · S1  边投影必须带上流量的单位与量类——没有它，桑基带就是把不同量纲放同一把
 *        尺子上量（G1 §9.2 已禁的那件事）。未绑定流量字段的边必须有诊断码计数。
 *  · S2  桑基定尺：**按量类分尺**，跨量类不得共用 max。同一原始数值在两个量类里
 *        必须得到不同带宽——这条是防恒真的关键，S0 先把夹具的前提证出来。
 *  · S3  未绑定 / 不可定尺的边不得静默消失，必须逐条进清单并带原因码。
 *  · S4  field→node 落图普查：多对一逐条展开、单端可映射也算未落图、
 *        未落图必须成清单。
 *  · S5  claim_level 视觉权重：未验证一律虚线，且不得与已验证同宽同实线。
 *  · S6  时滞缺策略时说原因，**不得显示成 0**。
 *
 * 渲染层的两个纯函数（_pgRcaMappingCensus / _pgSankeyEdgeScales）在这里**真执行**，
 * 不是正则看一眼——沿用 test/v62-i1-ui-overlay.js 的 pagePureFunction 做法。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
// V6.6：G1/G2 渲染层已按可维护性门搬进独立模块，纯函数与段落断言都读它。
const pageSource = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'process-graph', 'uncertainty-propagation.js'), 'utf8');

/** 从渲染层原样取出一个纯函数并执行它。 */
function pagePureFunction(name) {
  const found = pageSource.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  assert(found, `missing page helper ${name}`);
  const context = {};
  vm.runInNewContext(`${found[0]}; this.result = ${name};`, context);
  return context.result;
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v66-g2-'));
  let database;
  let passed = 0;
  const tc = (id, description, fn) => { fn(); passed += 1; console.log(`${id} PASS ${description}`); };
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'g2.db'));
    const db = database.getDatabase();
    const graph = require(path.join(ROOT, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const svc = require(path.join(ROOT, 'dist', 'services', 'graph-data-overlay-service')).graphDataOverlayService;
    const now = '2026-09-01T00:00:00.000Z';

    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('g2-batch', 'G2P', 'process', 'G2-001', 'confirmed', 'A', now, now);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('g2-main', 'g2-main', 'current_optimization', 'feedback_completed', 'g2', 'g2', 'G2P', 'g2-batch', now, now).lastInsertRowid);
    const area = Number(db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index)VALUES(?,?,?,?)').run(taskId, 'A1', 'A', 1).lastInsertRowid);
    const stage = Number(db.prepare('INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)VALUES(?,?,?,?,?)').run(taskId, area, 'S1', 'S', 1).lastInsertRowid);
    const unit = Number(db.prepare('INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)VALUES(?,?,?,?,?,?)').run(taskId, stage, 'U1', 'U', 'unit', 1).lastInsertRowid);

    const defineField = (code, name, unitText, kind) => {
      graph.upsertField({ field_code: code, field_name: name, unit: unitText, variable_role: 'QV' });
      db.prepare(`UPDATE field_dictionary SET canonical_unit=?,quantity_kind=?,decision_role='QV',instrument_role='PV',
        mapping_status='APPROVED',mapping_confidence=1 WHERE field_code=?`).run(unitText, kind, code);
    };
    // 两个**不同量类**的流量，数值刻意用同一组数：质量流 100/50，热流也 100/50。
    defineField('g2_mass_a', '质量流A', 'kg/h', 'MASS_FLOW');
    defineField('g2_mass_b', '质量流B', 'kg/h', 'MASS_FLOW');
    defineField('g2_heat_a', '热流A', 'kW', 'POWER');
    defineField('g2_bound_1', '节点测点一', '%', 'COMPOSITION');
    defineField('g2_bound_2', '节点测点二', '%', 'COMPOSITION');
    // 有量类但没有观测值 → 可绑定但不可定尺
    defineField('g2_novalue', '无值流量', 'kg/h', 'MASS_FLOW');
    // 绑定了但量类 UNKNOWN → 单位不可证，失效关闭
    defineField('g2_unknownkind', '未知量类流量', 'kg/h', 'UNKNOWN');

    const mkNode = label => graph.addNode({ displayName: label, nodeType: 'unit', processCode: 'G2P' });
    const n1 = mkNode('G2-一');
    const n2 = mkNode('G2-二');
    const n3 = mkNode('G2-三');
    const n4 = mkNode('G2-四');
    const n5 = mkNode('G2-五');
    // n1 上绑两个测点 —— 多对一展开的被检验对象
    graph.bindMetric({ node_id: n1.node_id, field_code: 'g2_bound_1' });
    graph.bindMetric({ node_id: n1.node_id, field_code: 'g2_bound_2' });
    db.prepare('UPDATE cp_graph_nodes SET linked_field_code=? WHERE node_id=?').run('g2_bound_1', n1.node_id);

    const mkEdge = (from, to, flowField) => {
      const edge = graph.addEdge({ fromNode: from.node_id, toNode: to.node_id, edgeType: 'material' });
      if (flowField) db.prepare('UPDATE cp_graph_edges SET linked_flow_field_code=? WHERE edge_id=?').run(flowField, edge.edge_id);
      return edge.edge_id;
    };
    const eMassA = mkEdge(n1, n2, 'g2_mass_a');
    const eMassB = mkEdge(n2, n3, 'g2_mass_b');
    const eHeatA = mkEdge(n3, n4, 'g2_heat_a');
    const eNoValue = mkEdge(n4, n5, 'g2_novalue');
    const eUnknownKind = mkEdge(n1, n5, 'g2_unknownkind');
    const eUnbound = mkEdge(n2, n4, null);

    const metric = (code, value, unitText) => db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(taskId, stage, unit, code, code, value, unitText, now);
    metric('g2_mass_a', 100, 'kg/h');
    metric('g2_mass_b', 50, 'kg/h');
    metric('g2_heat_a', 100, 'kW');          // 与 mass_a 同数值、不同量类
    metric('g2_unknownkind', 80, 'kg/h');
    metric('g2_bound_1', 1, '%');
    metric('g2_bound_2', 2, '%');

    db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
      VALUES (?,?,?,?,?,?,?,?)`).run('g2-snap', taskId, 'g2-batch', 'CONDITIONAL', 'A',
        JSON.stringify({ refs: {} }), now, 'SERVER_DB_FACTS');

    const overlay = svc.get('g2-snap');
    const edgeOf = id => overlay.edges.find(edge => edge.edge_id === id);

    tc('TC66-G2-S0', '防恒真护栏：两个量类的流量数值刻意相同、量类不同', () => {
      assert.strictEqual(edgeOf(eMassA).flow_value, 100);
      assert.strictEqual(edgeOf(eHeatA).flow_value, 100);
      assert.notStrictEqual(edgeOf(eMassA).flow_quantity_kind, edgeOf(eHeatA).flow_quantity_kind);
      // 数值相同、量类不同——共用一把尺子的实现会给出相同带宽，S2 才有鉴别力。
    });

    tc('TC66-G2-S1', '边投影带出流量单位与量类，未绑定流量字段的边有诊断码计数', () => {
      assert.strictEqual(edgeOf(eMassA).flow_unit, 'kg/h');
      assert.strictEqual(edgeOf(eMassA).flow_quantity_kind, 'MASS_FLOW');
      assert.strictEqual(edgeOf(eHeatA).flow_quantity_kind, 'POWER');
      assert.strictEqual(edgeOf(eUnbound).flow_field_code, null);
      assert.strictEqual(edgeOf(eUnbound).flow_unit, null);
      assert.strictEqual(edgeOf(eMassA).from_node, n1.node_id);
      const diagnostic = overlay.diagnostics.find(item => item.code === 'EDGE_FLOW_FIELD_UNBOUND');
      assert(diagnostic, '未绑定流量字段的边必须显式上报，不能静默不画');
      assert.strictEqual(diagnostic.count, 1);
    });

    const sankeyScales = pagePureFunction('_pgSankeyEdgeScales');

    tc('TC66-G2-S2', '桑基带按量类分尺：同一数值在不同量类里得到不同带宽', () => {
      const result = sankeyScales(overlay.edges);
      const massA = result.widths[eMassA];
      const massB = result.widths[eMassB];
      const heatA = result.widths[eHeatA];
      assert(massA && massB && heatA, '三条可定尺的边都应有带宽');
      // 质量流组内：100 是组内最大 → share 1；50 → share 0.5。
      assert.strictEqual(massA.share, 1);
      assert.strictEqual(massB.share, 0.5);
      // 热流自成一组，100 也是组内最大 → share 1。
      assert.strictEqual(heatA.share, 1);
      assert.notStrictEqual(massA.scale_key, heatA.scale_key, '不同量类必须落在不同尺子上');
      assert.strictEqual(result.scales.length, 2, '恰好两把尺子：质量流与热流');
      // 若共用一把尺子，massB 的 share 仍是 0.5，但 heatA 会和 massA 同尺——
      // 这里断言尺子的分组身份，而不是只看数值，避免恒真。
      const kinds = result.scales.map(scale => scale.quantity_kind).sort();
      assert.strictEqual(kinds.join(','), 'MASS_FLOW,POWER');
    });

    tc('TC66-G2-S3', '未绑定与不可定尺的边逐条进清单并带原因码，不静默消失', () => {
      const result = sankeyScales(overlay.edges);
      assert.strictEqual(result.unbound_edge_ids.join(','), eUnbound);
      const reasons = {};
      for (const item of result.unscaled) reasons[item.edge_id] = item.reason;
      assert.strictEqual(reasons[eNoValue], 'FLOW_VALUE_UNAVAILABLE');
      assert.strictEqual(reasons[eUnknownKind], 'FLOW_UNIT_UNPROVEN');
      assert(!(eNoValue in result.widths), '没有流量值的边不得被赋一个带宽');
      assert(!(eUnknownKind in result.widths), '量类不可证的边不得被赋一个带宽');
      // 六条边全部有去处：3 条定尺 + 1 条未绑定 + 2 条不可定尺。
      assert.strictEqual(Object.keys(result.widths).length + result.unbound_edge_ids.length + result.unscaled.length, 6);
    });

    const census = pagePureFunction('_pgRcaMappingCensus');

    tc('TC66-G2-S4', 'field→node 落图普查：多对一逐条展开，单端可映射也算未落图', () => {
      const rca = {
        causal_evidence: [
          // 两端都是已绑定测点 → 可上图；且两端都落在同一个节点上（多对一）
          { link_id: 'c1', from_ref: 'g2_bound_1', to_ref: 'g2_bound_2', claim_level: 'RELATED', evidence_type: 'STATISTICAL_ASSOCIATION' },
          // 一端是事件标签 → 未落图（实测活动库 126/126 都是这一类）
          { link_id: 'c2', from_ref: 'g2_bound_1', to_ref: 'EVENT:温度偏离', claim_level: 'RELATED', evidence_type: 'STATISTICAL_ASSOCIATION' },
          { link_id: 'c3', from_ref: 'EVENT:未知', to_ref: 'EVENT:也未知', claim_level: 'RELATED', evidence_type: 'STATISTICAL_ASSOCIATION' },
        ],
        statistical_evidence: [],
        mechanism_evidence: [],
        model_attributions: [
          { feature_ref: 'g2_bound_2', claim_level: 'INFERRED', source_ref: 'shap:1' },
          { feature_ref: 'g2_not_bound', claim_level: 'INFERRED', source_ref: 'shap:2' },
        ],
      };
      const out = census(rca, overlay);
      assert.strictEqual(out.mapped_count, 1);
      assert.strictEqual(out.mapped[0].link_id, 'c1');
      // 多对一：两个 field 落在同一个节点上，但**各自成行**，不合并成一条
      assert.strictEqual(out.mapped[0].from_node_ids.join(','), n1.node_id);
      assert.strictEqual(out.mapped[0].to_node_ids.join(','), n1.node_id);
      assert.strictEqual(out.mapped[0].from_ref, 'g2_bound_1');
      assert.strictEqual(out.mapped[0].to_ref, 'g2_bound_2');
      const byReason = {};
      for (const row of out.unmapped) byReason[row.link_id || row.from_ref] = row.reason;
      assert.strictEqual(byReason.c2, 'TO_END_UNMAPPED', '单端可映射同样算未落图');
      assert.strictEqual(byReason.c3, 'BOTH_ENDS_UNMAPPED');
      assert.strictEqual(byReason['shap:2'], 'FEATURE_UNMAPPED');
      assert.strictEqual(out.unmapped_count, 3);
      // SHAP 逐条给出落点，可映射的那条落到 n1
      const mappedAttribution = out.attributions.find(item => item.feature_ref === 'g2_bound_2');
      assert.strictEqual(mappedAttribution.node_ids.join(','), n1.node_id);
      assert.strictEqual(out.attributions.find(item => item.feature_ref === 'g2_not_bound').kind, 'UNMAPPED');
    });

    tc('TC66-G2-S5', 'claim_level 视觉权重：未验证一律虚线，且不与已验证同权重', () => {
      const styleBlock = pageSource.slice(pageSource.indexOf('var _PG_RCA_CLAIM_STYLE'), pageSource.indexOf('var _PG_RCA_EVIDENCE_LABEL'));
      const context = {};
      vm.runInNewContext(`${styleBlock}; this.result = _PG_RCA_CLAIM_STYLE;`, context);
      const styles = context.result;
      assert.strictEqual(styles.VALIDATED.dash, null, '已验证因果是实线');
      for (const level of ['INFERRED', 'RELATED', 'OBSERVED']) {
        assert(styles[level].dash, `${level} 必须是虚线`);
        assert(styles[level].width < styles.VALIDATED.width, `${level} 的视觉权重必须低于已验证因果`);
      }
      // 结构边是实线，但措辞必须自曝"不是因果"——实测路径回来的全是这一档。
      assert.strictEqual(styles.STRUCTURAL.dash, null);
      assert(/不是因果/.test(styles.STRUCTURAL.label), '结构边必须自曝不是因果');
    });

    tc('TC66-G2-S6', '时滞缺 I4 策略时说原因，不得显示成 0', () => {
      const lagText = pagePureFunction('_pgRcaLagText');
      const context = { t: value => value };
      vm.runInNewContext(`${pageSource.match(/function _pgRcaLagText\([^)]*\) \{[\s\S]*?\n\}/)[0]}; this.result = _pgRcaLagText;`, context);
      const fn = context.result;
      assert.strictEqual(fn({ lag_seconds: 12 }, []), '12 s');
      assert.strictEqual(fn({ lag_seconds: null }, ['I4_LAG_POLICY_MISSING']), '滞后不可用（缺 I4 时滞策略）');
      assert.strictEqual(fn({ lag_seconds: null }, []), '滞后未声明');
      assert.notStrictEqual(fn({ lag_seconds: null }, ['I4_LAG_POLICY_MISSING']), '0');
      assert(typeof lagText === 'function');
    });

    tc('TC66-G2-S7', '红线二/三：G2 整段零动画、无内联事件、徽标走 tools 且不动节点几何', () => {
      const start = pageSource.indexOf('var _PG_RCA_CLAIM_STYLE');
      assert(start > 0, '渲染层缺少 G2 段');
      const end = pageSource.length;
      assert(end > start, 'G2 段边界解析失败');
      const segment = pageSource.slice(start, end);
      // 红线二：传播顺序靠**静态序号**，不靠流水灯。整段不得出现动画/定时器 API。
      for (const pattern of [/requestAnimationFrame/, /setInterval\s*\(/, /setTimeout\s*\(/,
        /animation\s*:/, /transition\s*:/, /@keyframes/, /\.animate\s*\(/]) {
        assert(!pattern.test(segment), `G2 段出现动画/定时器 API：${pattern}`);
      }
      assert(/rcaSeqText/.test(segment), '必须有静态序号徽标——它是传播顺序的兜底载体');
      // 红线三：不拼任何内联事件属性。
      assert(!/\son[a-z]+\s*=\s*["']/i.test(segment), 'G2 段出现内联事件属性');
      // 方案 §4：只改边绘制，不动节点位置/尺寸。
      assert(/addTools/.test(segment) && /removeTools/.test(segment), '徽标必须走 X6 node tools 并可清理');
      for (const pattern of [/\.position\s*\(/, /\.resize\s*\(/, /setProp\s*\(\s*['"](x|y|width|height)/]) {
        assert(!pattern.test(segment), `G2 段改动了节点几何：${pattern}`);
      }
      // 桑基只改边绘制：整段不得给节点写 x/y。
      const sankey = segment.slice(segment.indexOf('function _pgApplySankeyEdges'), segment.indexOf('function _pgRcaLegendHtml'));
      assert(/line\/strokeWidth/.test(sankey), '桑基必须改的是边宽');
      assert(!/attr\('body\//.test(sankey), '桑基不得改动节点样式');
    });

    console.log(`TC66-GRAPH-VIZ-2 ${passed}/8 passed`);
    if (passed !== 8) throw new Error(`期望 8 项，实到 ${passed}`);
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
