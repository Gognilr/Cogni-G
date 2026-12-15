'use strict';

/** S58 平台安全网阶段一与 S59 平台安全网扩展领域测试。 */
async function run(ctx) {
  const { R, path, dbMod, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr } = ctx;

  section('S58 平台安全网·阶段一 物质燃爆属性库 + GLOBAL-FLAMMABILITY-MARGIN 元规则');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let ruleEngine = null;
    try { ({ ruleEngineService: ruleEngine } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch(_){}
    if (!xdb || !ruleEngine || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 7; _i++) skip('S58 依赖缺失');
    } else {
      const insMetric58 = (taskId, fc, name, actual, unit) =>
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?, 1, 1, ?, ?, ?, ?)").run(taskId, fc, name, actual, unit);

      await t('S58-1 substance_safety_props 种子非空（含 Hydrogen/Methane）', () => {
        const n = xdb.prepare("SELECT COUNT(*) AS n FROM substance_safety_props WHERE pack_id='builtin'").get().n;
        assertGt(n, 10, '应已播种 ~20 条物质');
        const h2 = xdb.prepare("SELECT lel_vol_pct AS lel, uel_vol_pct AS uel FROM substance_safety_props WHERE fluid='Hydrogen'").get();
        assertNotNull(h2, 'Hydrogen 应存在');
        assert(h2.lel === 4 && h2.uel === 75, `H2 LEL/UEL 应为 4/75，实为 ${h2.lel}/${h2.uel}`);
      });

      await t('S58-2 seedSubstanceSafetyProps 幂等（再跑一次行数不增）', () => {
        const before = xdb.prepare("SELECT COUNT(*) AS n FROM substance_safety_props").get().n;
        dbMod.seedSubstanceSafetyProps(xdb);
        const after = xdb.prepare("SELECT COUNT(*) AS n FROM substance_safety_props").get().n;
        assertEq(after, before, '幂等：行数不应增加');
      });

      await t('S58-3 GLOBAL-FLAMMABILITY-MARGIN 规则存在且 rule_type 合法', () => {
        const r = xdb.prepare("SELECT rule_type, target_scope_type, target_scope_code, hit_action, upper_bound FROM constraint_rules WHERE rule_code='GLOBAL-FLAMMABILITY-MARGIN'").get();
        assertNotNull(r, '规则应已播种');
        assertEq(r.rule_type, 'flammability_margin', 'rule_type');
        assertEq(r.target_scope_type, 'global', 'scope=global');
        assertEq(r.target_scope_code, '*', 'scope_code=*');
        assert(r.upper_bound != null, 'upper_bound 应有阈值');
      });

      await t('S58-4 合成介质匹配不等于有组分实测；氧测点不得被当作燃料浓度', () => {
        const PC = 'S58_PROC_FLAM';
        const tr = taskRepo.createTask({ task_name: 'S58燃爆', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'flam' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr.id);
        const a = graphRepo.addNode({ displayName: 'S58源', nodeType: 'source', x: 0, y: 0, processCode: PC }).node_id;
        const b = graphRepo.addNode({ displayName: 'S58反应器', nodeType: 'reactor', x: 100, y: 0, processCode: PC }).node_id;
        // An intentionally fictional reference and alias: no plant threshold or real fuel values.
        xdb.prepare("INSERT INTO substance_safety_props(fluid,aliases_json,hazard_class,pack_id,enabled) VALUES('Fixture-S58-A','[\"合成代号甲\"]','flammable_gas','fixture-s58',1)").run();
        const e=graphRepo.addEdge({fromNode:a,toNode:b,edgeType:'material'});
        xdb.prepare("UPDATE cp_graph_edges SET medium='合成代号甲' WHERE edge_id=?").run(e.edge_id);
        insMetric58(tr.id,'S58_O2','氧含量',12,'%');
        const res=ruleEngine.evaluateGlobalConstraints(tr.id);
        assert(res.summary.includes('未作浓度安全判定'),'目录匹配只证明介质标识，不能证明被测组分或浓度基准');
        assert(!res.violations.some(v=>v.field_code==='S58_O2'&&/燃爆|浓度安全/.test(v.rule_description)),'不能把氧测点判为燃料浓度超限');
        xdb.prepare("UPDATE cp_graph_edges SET medium='无关合成代号' WHERE edge_id=?").run(e.edge_id);
        const other=ruleEngine.evaluateGlobalConstraints(tr.id);
        assert(!other.summary.includes('未作浓度安全判定'),'撤掉匹配后，本规则不应把其它工艺或介质纳入当前任务');
      });

      await t('S58-5 无可燃介质（循环水）/ 无氧含量 metric → 不误报', () => {
        const PC = 'S58_PROC_WATER';
        const tr1 = taskRepo.createTask({ task_name: 'S58水', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'water' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr1.id);
        const a1 = graphRepo.addNode({ displayName: 'S58源2', nodeType: 'source', x: 0, y: 0, processCode: PC }).node_id;
        const b1 = graphRepo.addNode({ displayName: 'S58汇2', nodeType: 'sink', x: 100, y: 0, processCode: PC }).node_id;
        const e1 = graphRepo.addEdge({ fromNode: a1, toNode: b1, edgeType: 'material' });
        xdb.prepare("UPDATE cp_graph_edges SET medium='循环水' WHERE edge_id=?").run(e1.edge_id);
        insMetric58(tr1.id, 'S58_O2_W', '氧含量', 30, '%');
        const r1 = ruleEngine.evaluateGlobalConstraints(tr1.id);
        assert(!r1.violations.some(x => /燃爆裕度/.test(x.rule_description)), '非可燃介质不应触发燃爆预警');
      });

      await t('S58-6 无 process_code 任务（无可定位子图）→ 不跨工艺误报', () => {
        const tr2 = taskRepo.createTask({ task_name: 'S58无工艺', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'noproc' });
        insMetric58(tr2.id, 'S58_O2_N', '氧含量', 30, '%');
        const r2 = ruleEngine.evaluateGlobalConstraints(tr2.id);
        assert(!r2.violations.some(x => /燃爆裕度/.test(x.rule_description)), '无 process_code → 全局图谱不应被误纳入本任务');
      });

      // Z1 ㊲：FCC 装机误报——「轻循环油 LCO」被子串命中为 CO，且任意温度测点都拿去比自燃点
      await t('S58-6b 英文短别名按词边界：「轻循环油 LCO」不得认成 CO；真 CO 边仍命中', () => {
        const PC = 'S58_PROC_LCO';
        const tr = taskRepo.createTask({ task_name: 'S58LCO', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'lco' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr.id);
        const a = graphRepo.addNode({ displayName: 'S58塔', nodeType: 'tower', x: 0, y: 0, processCode: PC }).node_id;
        const b = graphRepo.addNode({ displayName: 'S58出口', nodeType: 'sink', x: 100, y: 0, processCode: PC }).node_id;
        const e = graphRepo.addEdge({ fromNode: a, toNode: b, edgeType: 'material' });
        xdb.prepare("UPDATE cp_graph_edges SET medium='轻循环油 LCO' WHERE edge_id=?").run(e.edge_id);
        insMetric58(tr.id, 'S58_LCO_T', '塔顶温度', 900, '℃');
        xdb.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code) VALUES (?, ?)').run(a, 'S58_LCO_T');
        const r = ruleEngine.evaluateGlobalConstraints(tr.id);
        assert(!r.violations.some(x => /CarbonMonoxide/.test(x.rule_description || '')), 'LCO 不得被认成一氧化碳');
        const { mediumContainsAlias } = require(path.join(R, 'dist/shared/substance-medium-match'));
        assert(mediumContainsAlias('再生烟气co', 'co') && mediumContainsAlias('co+co2', 'co'), '真 CO 介质仍须命中');
        assert(!mediumContainsAlias('轻循环油lco', 'co'), 'LCO 不得命中 CO');
      });

      await t('S58-6c 仅在同介质、同设备、经确认的温度测点上联结合成参考值；不作浓度判定', () => {
        const PC = 'S58_PROC_AUTOIGN';
        const tr = taskRepo.createTask({ task_name: 'S58自燃', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'ai' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr.id);
        const a = graphRepo.addNode({ displayName: 'S58合成源', nodeType: 'source', x: 0, y: 0, processCode: PC }).node_id;
        const b = graphRepo.addNode({ displayName: 'S58合成容器', nodeType: 'reactor', x: 100, y: 0, processCode: PC }).node_id;
        const other = graphRepo.addNode({ displayName: 'S58无关换热器', nodeType: 'heat-exchanger', x: 200, y: 0, processCode: PC }).node_id;
        const burner = graphRepo.addNode({ displayName: 'S58加热炉', nodeType: 'reactor', x: 300, y: 0, processCode: PC }).node_id;
        xdb.prepare("UPDATE cp_graph_nodes SET equipment_class='furnace' WHERE node_id=?").run(burner);
        const e1 = graphRepo.addEdge({ fromNode: a, toNode: b, edgeType: 'material' });
        const e2 = graphRepo.addEdge({ fromNode: a, toNode: burner, edgeType: 'material' });
        xdb.prepare("INSERT INTO substance_safety_props(fluid,aliases_json,hazard_class,pack_id,enabled,autoignition_c) VALUES('Fixture-S58-B','[]','flammable_gas','fixture-s58',1,12.5)").run();
        xdb.prepare("UPDATE cp_graph_edges SET medium='Fixture-S58-B' WHERE edge_id IN (?,?)").run(e1.edge_id,e2.edge_id);
        xdb.prepare('INSERT OR IGNORE INTO process_defs(process_code,process_name) VALUES(?,?)').run(PC,'S58合成工艺');
        const dictionary=xdb.prepare(`INSERT INTO field_dictionary(field_code,field_name,standard_field_type,process_code,unit,canonical_unit,quantity_kind,mapping_status,mapping_confidence,value_semantics)
          VALUES(?,?,'temperature',?,'℃','℃','TEMPERATURE','APPROVED',1,'INSTANT')`);
        for(const [fc,node] of [['S58_AI_ON',b],['S58_AI_OFF',other],['S58_AI_BURN',burner],['S58_AI_UNBOUND',null]]){
          dictionary.run(fc,fc+'温度',PC);
          insMetric58(tr.id,fc,fc+'温度',14,'℃'); // arbitrary toy values, not an operating envelope
          if(node)xdb.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES(?,?)').run(node,fc);
        }
        const temp=()=>ruleEngine.evaluateGlobalConstraints(tr.id).violations.filter(v=>v.rule_description.includes('[平台·温度提示]'));
        const found=temp();assertEq(found.length,1,'非邻接、排除设备类型、未绑定三者都不可形成温度证据');
        assertEq(found[0].field_code,'S58_AI_ON','必须同设备同工艺且单位已验证');
        assert(Math.abs(found[0].actual_value-14)<1e-9 && Math.abs(found[0].limit_value-12.5)<1e-9,'两列应使用同一温标');
        xdb.prepare("UPDATE field_dictionary SET mapping_confidence=0 WHERE field_code='S58_AI_ON'").run();
        assertEq(temp().length,0,'撤掉语义确认后不得再得出肯定温度结论');
      });

      // ── 阶段二：能量平衡 GLOBAL-ENERGY-BALANCE ───────────────────────────────
      await t('S58-7 能量边节点进出偏差 50%>5% → 能量平衡预警；平衡节点(2%)不报', () => {
        const PC = 'S58_PROC_ENERGY';
        const tr3 = taskRepo.createTask({ task_name: 'S58能量', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'energy' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr3.id);
        const eA = graphRepo.addNode({ displayName: 'S58能源', nodeType: 'source', x: 0, y: 0, processCode: PC }).node_id;
        const eMid = graphRepo.addNode({ displayName: 'S58换热器', nodeType: 'unit', x: 100, y: 0, processCode: PC }).node_id;   // 进100 出50 → 不平衡
        const eB = graphRepo.addNode({ displayName: 'S58汇', nodeType: 'sink', x: 200, y: 0, processCode: PC }).node_id;
        const eBal = graphRepo.addNode({ displayName: 'S58平衡换热', nodeType: 'unit', x: 100, y: 100, processCode: PC }).node_id; // 进100 出98 → 平衡
        const mkEnergyEdge = (from, to, q) => {
          const e = graphRepo.addEdge({ fromNode: from, toNode: to, edgeType: 'energy' });
          xdb.prepare("UPDATE cp_graph_edges SET edge_type='energy', flow_quantity=? WHERE edge_id=?").run(q, e.edge_id);
        };
        mkEnergyEdge(eA, eMid, 100); mkEnergyEdge(eMid, eB, 50);
        mkEnergyEdge(eA, eBal, 100); mkEnergyEdge(eBal, eB, 98);
        const r3 = ruleEngine.evaluateGlobalConstraints(tr3.id);
        const ev = r3.violations.filter(x => /能量平衡/.test(x.rule_description));
        assertArr(ev, 1, '应有能量平衡违规');
        assert(ev.some(x => x.field_code === 'node:' + eMid.slice(0,8)), '换热器节点(进100/出50)应违规');
        assert(!ev.some(x => x.field_code === 'node:' + eBal.slice(0,8)), '平衡节点(进100/出98=2%)不应违规');
      });

      await t('S58-8 无能量边 → 能量平衡静默跳过（不报错）', () => {
        const tr4 = taskRepo.createTask({ task_name: 'S58无能量', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'noenergy' });
        const r4 = ruleEngine.evaluateGlobalConstraints(tr4.id);
        assert(!r4.violations.some(x => /能量平衡/.test(x.rule_description)), '无能量边不应产生能量违规');
      });

      // ── 阶段二：变化率突变 GLOBAL-RATE-SPIKE ─────────────────────────────────
      await t('S58-9 相邻时间点跳变 40%>30% → 速率突变预警；缓变(10%)不报', () => {
        const tr5 = taskRepo.createTask({ task_name: 'S58速率', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'rate' });
        // 量程 [0,100]，跳变字段 T-1=20→T0=60（变化40%）；缓变字段 T-1=20→T0=30（变化10%）
        graphRepo.upsertField({ field_code: 'S58_RT_SPIKE', field_name: 'S58突变温度', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 0, safe_range_max: 100 });
        graphRepo.upsertField({ field_code: 'S58_RT_SLOW', field_name: 'S58缓变温度', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 0, safe_range_max: 100 });
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, current_value, value_t_minus_1) VALUES (?,1,1,?,?,?,?)").run(tr5.id, 'S58_RT_SPIKE', 'S58突变温度', 60, 20);
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, current_value, value_t_minus_1) VALUES (?,1,1,?,?,?,?)").run(tr5.id, 'S58_RT_SLOW', 'S58缓变温度', 30, 20);
        const r5 = ruleEngine.evaluateGlobalConstraints(tr5.id);
        const rv = r5.violations.filter(x => /变化率突变/.test(x.rule_description));
        assert(rv.some(x => x.field_code === 'S58_RT_SPIKE'), '突变字段(40%)应预警');
        assert(!rv.some(x => x.field_code === 'S58_RT_SLOW'), '缓变字段(10%)不应预警');
      });

      await t('S58-10 时序不全(T-1 缺)→ 速率突变跳过不报错', () => {
        const tr6 = taskRepo.createTask({ task_name: 'S58缺时序', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'norate' });
        graphRepo.upsertField({ field_code: 'S58_RT_NOPREV', field_name: 'S58无前值', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 0, safe_range_max: 100 });
        // 只有 current_value，无 value_t_minus_1
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, current_value) VALUES (?,1,1,?,?,?)").run(tr6.id, 'S58_RT_NOPREV', 'S58无前值', 90);
        const r6 = ruleEngine.evaluateGlobalConstraints(tr6.id);
        assert(!r6.violations.some(x => /变化率突变/.test(x.rule_description) && x.field_code === 'S58_RT_NOPREV'), '时序不全应跳过');
      });

      // ── 阶段三：单位换算因子表 + 分子量基础表 ─────────────────────────────────
      let toolReg58 = null;
      try { toolReg58 = require(path.join(R, 'dist/services/llm-tool-registry')); } catch(_){}

      await t('S58-11 unit_conversions 种子非空 + 各族 base 行存在', () => {
        const n = xdb.prepare("SELECT COUNT(*) AS n FROM unit_conversions WHERE pack_id='builtin'").get().n;
        assertGt(n, 15, '应播种 ~22 条换算因子');
        const dims = xdb.prepare("SELECT DISTINCT dimension FROM unit_conversions").all().map(r => r.dimension);
        ['pressure','flow','mass','length','volume','temperature'].forEach(d => assert(dims.includes(d), `应含 ${d} 族`));
      });

      await t('S58-12 seedUnitConversions / seedSubstanceMolarMass 幂等（再跑行数不增）', () => {
        const b1 = xdb.prepare("SELECT COUNT(*) AS n FROM unit_conversions").get().n;
        const b2 = xdb.prepare("SELECT COUNT(*) AS n FROM substance_molar_mass").get().n;
        dbMod.seedUnitConversions(xdb); dbMod.seedSubstanceMolarMass(xdb);
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM unit_conversions").get().n, b1, 'unit_conversions 幂等');
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM substance_molar_mass").get().n, b2, 'molar_mass 幂等');
      });

      if (!toolReg58) { skip('S58-13/14 llm-tool-registry 未加载'); skip('—'); }
      else {
        await t('S58-13 unit_convert 表驱动：℃→K→℃ 往返还原 + 跨族报错（无回归）', () => {
          // 25℃ → K = 298.15
          const a = toolReg58.executeTool('unit_convert', { value: 25, from: 'C', to: 'K' }, { taskId: 1, isLocalProvider: true });
          assert(a.ok && Math.abs(a.result.value - 298.15) < 1e-6, `25℃→K 应=298.15，实 ${JSON.stringify(a)}`);
          // 反向还原 298.15K → ℃ = 25
          const b = toolReg58.executeTool('unit_convert', { value: a.result.value, from: 'K', to: '°C' }, { taskId: 1, isLocalProvider: true });
          assert(b.ok && Math.abs(b.result.value - 25) < 1e-6, `往返应还原 25℃，实 ${JSON.stringify(b)}`);
          // 压力同族（无回归）：0.5MPa→kPa=500
          const c = toolReg58.executeTool('unit_convert', { value: 0.5, from: 'MPa', to: 'kPa' }, { taskId: 1, isLocalProvider: true });
          assert(c.ok && Math.abs(c.result.value - 500) < 1e-6, `0.5MPa→kPa 应=500，实 ${JSON.stringify(c)}`);
          // 跨族报错
          const d = toolReg58.executeTool('unit_convert', { value: 1, from: 'MPa', to: 'kg/h' }, { taskId: 1, isLocalProvider: true });
          assert(!d.ok, '跨族换算应报错');
        });

        await t('S58-14 分子量表与 substance_safety_props.fluid 对齐（Hydrogen/Methane 可查）', () => {
          const h2 = xdb.prepare("SELECT molar_mass_g_mol AS m FROM substance_molar_mass WHERE fluid='Hydrogen'").get();
          assertNotNull(h2, 'Hydrogen 分子量应存在');
          assert(Math.abs(h2.m - 2.016) < 1e-3, `H2 分子量应≈2.016，实 ${h2 && h2.m}`);
          // fluid 与燃爆属性库对齐：燃爆库里的可燃物质应能在分子量表查到
          const fl = xdb.prepare("SELECT fluid FROM substance_safety_props WHERE fluid IN (SELECT fluid FROM substance_molar_mass)").all();
          assertGt(fl.length, 10, '两表 fluid 应大面积对齐');
        });
      }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S59 平台安全网扩展（物性多区间 / 量纲注册表 / 本地物质安全参考）');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let propCorr = null, dimRepo = null, localCtx = null;
    try { propCorr = require(path.join(R, 'dist/services/prop-correlation-service')); } catch(_){}
    try { ({ dimensionRegistryRepository: dimRepo } = require(path.join(R, 'dist/repositories/dimension-registry-repository'))); } catch(_){}
    try { localCtx = require(path.join(R, 'dist/services/local-context-builder')); } catch(_){}

    // ── 物性式扩面：多区间 lookup + 水高温段 ────────────────────────────────
    if (!propCorr || !xdb) { skip('S59 prop-correlation 依赖缺失'); }
    else {
      await t('S59-1 水高温段 Antoine 已播种（99–374℃）', () => {
        const r = xdb.prepare("SELECT params_json FROM property_correlations WHERE name='水蒸气压 Antoine(高温段)'").get();
        assertNotNull(r, '高温段水行应存在');
        const p = JSON.parse(r.params_json);
        assert(p.T_max === 374 && p.T_min === 99, '高温段区间应为 99–374');
      });
      await t('S59-2 lookupFromCorrelations 多区间：50℃走主套 / 150℃走高温段 / 主套单点不为空', () => {
        const lo = propCorr.lookupFromCorrelations('Water', 'psat', 50);
        assert(lo != null && lo > 0, `50℃ 水饱和压应有值（主套），实 ${lo}`);
        const hi = propCorr.lookupFromCorrelations('Water', 'psat', 150);
        assert(hi != null && hi > 0, `150℃ 水饱和压应有值（高温段，多区间生效），实 ${hi}`);
        // 物理合理性：150℃ 饱和压 > 50℃ 饱和压
        assert(hi > lo, `150℃ 饱和压(${hi}) 应 > 50℃(${lo})`);
        // 超出所有区间 → null
        const oob = propCorr.lookupFromCorrelations('Water', 'psat', 500);
        assertEq(oob, null, '500℃ 超出所有区间应 null');
      });
      await t('S59-8 物性扩充已播种：rho/cp 各 9 + mu 3（property_correlations）', () => {
        const cnt = (out, ft) => xdb.prepare("SELECT COUNT(*) n FROM property_correlations WHERE output_property=? AND formula_type=? AND pack_id='builtin'").get(out, ft).n;
        assertEq(cnt('rho', 'polynomial'), 9, '密度 polynomial 应 9 条');
        assertEq(cnt('cp', 'polynomial'), 9, '比热 polynomial 应 9 条');
        assertEq(cnt('mu', 'vogel'), 3, '粘度 vogel 应 3 条');
      });
      await t('S59-9 密度/比热 polynomial 求值（水 25℃ρ≈997 / 50℃cp≈4.18）+ 区间守卫', () => {
        const rho = propCorr.lookupFromCorrelations('Water', 'rho', 25);
        assert(rho != null && Math.abs(rho - 997) < 3, `水 25℃ 密度应≈997，实 ${rho}`);
        const cp = propCorr.lookupFromCorrelations('Water', 'cp', 50);
        assert(cp != null && Math.abs(cp - 4.18) < 0.1, `水 50℃ 比热应≈4.18，实 ${cp}`);
        // 超温域（水密度标 0–90℃）→ null
        assertEq(propCorr.lookupFromCorrelations('Water', 'rho', 200), null, '200℃ 超密度温域应 null');
      });
      await t('S59-10 粘度 Vogel 求值（水 20℃≈1.0 / 100℃≈0.28，多项式会发散故用 Vogel）', () => {
        const mu20 = propCorr.lookupFromCorrelations('Water', 'mu', 20);
        assert(mu20 != null && Math.abs(mu20 - 1.0) < 0.1, `水 20℃ 粘度应≈1.0 mPa·s，实 ${mu20}`);
        const mu100 = propCorr.lookupFromCorrelations('Water', 'mu', 100);
        assert(mu100 != null && Math.abs(mu100 - 0.282) < 0.05, `水 100℃ 粘度应≈0.28 mPa·s，实 ${mu100}`);
        assert(mu100 < mu20, '粘度应随温度下降');
      });
      await t('S59-11 propLookupFromCorrelationsOnly 回退返回 rho/mu/cp（非 null）', () => {
        const r = propCorr.propLookupFromCorrelationsOnly('Water', 25, 0.1013);
        assert(r.rho != null, 'rho 应有回退值');
        assert(r.mu != null, 'mu 应有回退值（本次新增）');
        assert(r.cp != null, 'cp 应有回退值（本次新增）');
        assertEq(r.source, 'correlation', 'source 应为 correlation');
      });
    }

    // ── 量纲注册表 ──────────────────────────────────────────────────────────
    if (!dimRepo || !xdb) { skip('S59 dimension-registry 依赖缺失'); }
    else {
      await t('S59-3 field_type_dimensions 种子 + 关键维度正确', () => {
        const temp = dimRepo.getDimension('temperature');
        assert(temp && temp.theta_exp === 1 && temp.m_exp === 0, 'temperature 应为 Θ');
        const pres = dimRepo.getDimension('pressure');
        assert(pres && pres.m_exp === 1 && pres.l_exp === -1 && pres.t_exp === -2, 'pressure 应为 M L⁻¹ T⁻²');
        const conc = dimRepo.getDimension('concentration');
        assert(conc && conc.dimensionless === 1, 'concentration 应为无量纲');
      });
      await t('S59-4 seedFieldTypeDimensions 幂等（再跑行数不增）', () => {
        const before = xdb.prepare("SELECT COUNT(*) AS n FROM field_type_dimensions").get().n;
        dbMod.seedFieldTypeDimensions(xdb);
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM field_type_dimensions").get().n, before, '幂等');
      });
      await t('S59-5 量纲齐性判断：同型齐性 / 异型不齐性 / 未知型 false', () => {
        assert(dimRepo.isHomogeneous('pressure', 'pressure'), '同型应齐性');
        assert(!dimRepo.isHomogeneous('temperature', 'pressure'), '温度≠压力');
        assert(!dimRepo.isHomogeneous('pressure', '__nope__'), '未知型应 false');
      });
      await t('S59-6 getDimensionByFieldCode 经 field_dictionary 解析', () => {
        graphRepo.upsertField({ field_code: 'S59_PRES', field_name: 'S59压力', field_category: 'process', standard_field_type: 'pressure', unit: 'MPa' });
        const d = dimRepo.getDimensionByFieldCode('S59_PRES');
        assert(d && d.m_exp === 1 && d.t_exp === -2, '应解析到 pressure 维度');
      });
    }

    // ── 本地物质安全参考（local-context-builder，仅本地不出网）────────────────
    if (!localCtx || !xdb || !taskRepo || !graphRepo) { skip('S59 local-context 依赖缺失'); }
    else {
      await t('S59-7 buildLocalContextPack 注入介质安全参考（高压氢气→Hydrogen LEL/UEL）', () => {
        const tr = taskRepo.createTask({ task_name: 'S59本地', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S59测试', target_summary: 'local' });
        xdb.prepare("UPDATE analysis_tasks SET process_code='S59' WHERE id=?").run(tr.id);
        // 确保库内有一条可燃介质边（S58-4 的"高压氢气"边通常仍在；此处再补一条确定存在）
        const a = graphRepo.addNode({ displayName: 'S59源', nodeType: 'source', processCode: 'S59', x: 0, y: 0 }).node_id;
        const b = graphRepo.addNode({ displayName: 'S59炉', nodeType: 'reactor', processCode: 'S59', x: 100, y: 0 }).node_id;
        const e = graphRepo.addEdge({ fromNode: a, toNode: b, edgeType: 'material' });
        xdb.prepare("UPDATE cp_graph_edges SET medium='高压氢气' WHERE edge_id=?").run(e.edge_id);
        const pack = localCtx.buildLocalContextPack(tr.id, null, [], []);
        const h2 = pack.substance_safety_refs.find(s => s.fluid === 'Hydrogen');
        assertNotNull(h2, '应匹配到 Hydrogen 安全参考');
        assert(h2.lel_vol_pct === 4 && h2.uel_vol_pct === 75, 'H2 LEL/UEL 应=4/75');
        assert(/介质安全属性参考/.test(pack.evidence_block_text), '证据块应含安全参考小节');
        assert(/Hydrogen/.test(pack.evidence_block_text), '证据块应渲染 Hydrogen');
      });
    }
  }

}

module.exports = { run };

