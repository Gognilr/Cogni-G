'use strict';

/**
 * V6.3 Q1：经济聚合性能、设备越限归一与表达式规则领域（SMX2/SMT3/SME1）。
 */
async function runEconomicExpressionRules({
  R, path, dbMod, taskRepo, C,
  section, t, skip, assert, assertEq, assertNotNull,
}) {
  section('SMX2 经济全表聚合性能索引 (X2)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!zdb || !taskRepo) {
      skip('数据库或 taskRepo 不可用');
    } else {
      await t('SMX2-1 field_code + actual_value 覆盖索引已由版本化迁移创建', () => {
        const index = zdb.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_task_metric_values_field_value'").get();
        assertNotNull(index, '应存在 X2 覆盖索引');
        assert(/field_code\s*,\s*actual_value/i.test(index.sql || ''), '索引列顺序应为 (field_code, actual_value)');
      });

      await t('SMX2-2 GROUP BY 聚合结果与旧口径逐字段等值', () => {
        const stamp = Date.now().toString(36);
        const task = taskRepo.createTask({ task_name: 'SMX2聚合', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SMX2', target_summary: 'aggregate' });
        const areaId = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, ?)').run(task.id, `smx2_area_${stamp}`, 'SMX2区域', 1).lastInsertRowid;
        const stageId = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, ?)').run(task.id, areaId, `smx2_stage_${stamp}`, 'SMX2阶段', 1).lastInsertRowid;
        const unitId = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, ?)').run(task.id, stageId, `smx2_unit_${stamp}`, 'SMX2单元', 'reactor', 1).lastInsertRowid;
        const rows = [
          [`smx2_a_${stamp}`, 1], [`smx2_a_${stamp}`, 2.5], [`smx2_b_${stamp}`, 10],
          [`smx2_b_${stamp}`, null], [`smx2_c_${stamp}`, -3],
        ];
        const insert = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?, ?, ?, ?, ?, ?)');
        for (const [fieldCode, value] of rows) insert.run(task.id, stageId, unitId, fieldCode, fieldCode, value);

        const oldRows = zdb.prepare('SELECT field_code, actual_value FROM task_process_metric_values WHERE task_id=? AND field_code LIKE ?').all(task.id, `smx2_%_${stamp}`);
        const old = new Map();
        for (const row of oldRows) {
          const current = old.get(row.field_code) || { c: 0, sum: 0 };
          current.c++;
          if (row.actual_value !== null) current.sum += row.actual_value;
          old.set(row.field_code, current);
        }
        const actual = zdb.prepare('SELECT field_code, COUNT(*) AS c, AVG(actual_value) AS a FROM task_process_metric_values WHERE task_id=? AND field_code LIKE ? GROUP BY field_code ORDER BY field_code').all(task.id, `smx2_%_${stamp}`);
        assertEq(actual.length, old.size, '分组数应一致');
        for (const row of actual) {
          const expected = old.get(row.field_code);
          assertNotNull(expected, `旧口径应含 ${row.field_code}`);
          assertEq(row.c, expected.c, `${row.field_code} COUNT 一致`);
          const nonNull = oldRows.filter(x => x.field_code === row.field_code && x.actual_value !== null);
          const expectedAvg = nonNull.length ? nonNull.reduce((sum, x) => sum + x.actual_value, 0) / nonNull.length : null;
          assertEq(row.a, expectedAvg, `${row.field_code} AVG 一致`);
        }
      });
    }
  }

  // ══ SMT3 V5.3 T3 设备越限局部化 + 单位归一（全离线、自清理）══════════════
  section('SMT3 V5.3 T3 设备越限局部化与单位归一');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT3 = null;
    try { ({ scaleupService: scaleSvcT3 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT3) {
      for (let _i = 0; _i < 4; _i++) skip('SMT3 依赖缺失');
    } else {
      const stampT3 = Date.now();
      const pcT3 = 'SMT3_PC_' + stampT3;
      const nA = 'SMT3_A_' + stampT3;
      const nB = 'SMT3_B_' + stampT3;
      const nC = 'SMT3_C_' + stampT3;
      const nR1 = 'SMT3_R1_' + stampT3;
      const nR2 = 'SMT3_R2_' + stampT3;
      const fBound = 'smt3_bound_' + stampT3;
      const fUnbound = 'smt3_unbound_' + stampT3;
      const fKpa = 'smt3_kpa_' + stampT3;
      const fUnknown = 'smt3_unknown_' + stampT3;
      zdb.prepare('INSERT INTO process_defs (process_code, process_name) VALUES (?,?)').run(pcT3, 'SMT3工艺');
      const insNode = zdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, process_code, is_active) VALUES (?,?,?,?,1)');
      insNode.run(nA, 'reactor', 'SMT3反应器A', pcT3);
      insNode.run(nB, 'reactor', 'SMT3反应器B', pcT3);
      insNode.run(nC, 'tank', 'SMT3储罐C', pcT3);
      insNode.run(nR1, 'pipe', 'SMT3远端低压源', pcT3);
      insNode.run(nR2, 'pipe', 'SMT3远端低压端', pcT3);
      const insEdge = zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, is_active) VALUES (?,?,?,?,?,?,1)');
      insEdge.run('SMT3_EA_' + stampT3, nA, nB, 'material', '本地高压线', 6);
      insEdge.run('SMT3_EB_' + stampT3, nB, nC, 'material', '本地中压线', 3);
      insEdge.run('SMT3_ER_' + stampT3, nR1, nR2, 'material', '远端低压线', 1);
      const insField = zdb.prepare('INSERT INTO field_dictionary (field_code, field_name, standard_field_type, unit) VALUES (?,?,?,?)');
      insField.run(fBound, 'SMT3绑定压力', 'pressure', 'MPa');
      insField.run(fUnbound, 'SMT3未绑定压力', 'pressure', 'MPa');
      insField.run(fKpa, 'SMT3千帕压力', 'pressure', 'kPa');
      insField.run(fUnknown, 'SMT3未登记单位压力', 'pressure', 'mystery-pressure');
      const insMetric = zdb.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order) VALUES (?,?,0)');
      insMetric.run(nA, fBound);
      insMetric.run(nB, fKpa);
      insMetric.run(nA, fUnknown);

      await t('SMT3-1 绑定字段仅比较所属节点邻边，远端低压边不误报', () => {
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fBound]: 5 }, {}, []);
        assertEq(risks.filter(r => r.field_code === fBound && r.kind === 'edge_pressure').length, 0, '5 MPa 不应被远端 1 MPa 边误报');
      });
      await t('SMT3-2 未绑定字段回退全图最小值，并标记 global_min', () => {
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fUnbound]: 5 }, {}, []);
        const flag = risks.find(r => r.field_code === fUnbound && r.kind === 'edge_pressure');
        assertNotNull(flag, '未绑定字段 5 MPa 应触发全图 1 MPa 包络');
        assertEq(flag.match, 'global_min', '未绑定字段应标记 global_min');
      });
      await t('SMT3-3 kPa 候选值归一后按邻边 MPa 设计值比较', () => {
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fKpa]: 5000 }, {}, []);
        const flag = risks.find(r => r.field_code === fKpa && r.kind === 'edge_pressure');
        assertNotNull(flag, '5000 kPa (=5 MPa) 应超过所属节点邻边 3 MPa');
        assertEq(flag.match, 'node_bound', '已绑定字段应标记 node_bound');
        assertEq(flag.unit_normalized, true, 'kPa 应经 unit_conversions 归一');
      });
      await t('SMT3-4 未登记单位维持直接比较，且只对该字段提示', () => {
        const warnings = [];
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fUnknown]: 7 }, {}, warnings);
        const flag = risks.find(r => r.field_code === fUnknown && r.kind === 'edge_pressure');
        assertNotNull(flag, '未登记单位仍应按兼容口径直接比较');
        assertEq(flag.unit_normalized, false, '未登记单位不得标为已归一');
        assert(warnings.some(w => w.includes(fUnknown) && /未登记换算/.test(w)), '应只提示该未登记单位字段');
      });
      zdb.prepare('DELETE FROM cp_graph_node_metrics WHERE field_code IN (?,?,?)').run(fBound, fKpa, fUnknown);
      zdb.prepare('DELETE FROM cp_graph_edges WHERE edge_id IN (?,?,?)').run('SMT3_EA_' + stampT3, 'SMT3_EB_' + stampT3, 'SMT3_ER_' + stampT3);
      zdb.prepare('DELETE FROM cp_graph_nodes WHERE node_id IN (?,?,?,?,?)').run(nA, nB, nC, nR1, nR2);
      zdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?,?,?)').run(fBound, fUnbound, fKpa, fUnknown);
      zdb.prepare('DELETE FROM process_defs WHERE process_code=?').run(pcT3);
    }
  }

  // ══ SME1 V5.3 E1 规则引擎 2.0 表达式约束（全离线、自清理）═══════════════════
  section('SME1 V5.3 E1 表达式约束规则');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let exprSvc = null, ruleEng = null;
    try { ({ expressionRuleService: exprSvc } = require(path.join(R, 'dist/services/expression-rule-service'))); } catch (e) { /* skip */ }
    try { ({ ruleEngineService: ruleEng } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (e) { /* skip */ }
    if (!zdb || !exprSvc || !ruleEng || !taskRepo) {
      for (let _i = 0; _i < 6; _i++) skip('SME1 依赖缺失');
    } else {
      const stampE1 = Date.now();
      const fA = 'sme1_temp_a_' + stampE1;
      const fB = 'sme1_temp_b_' + stampE1;
      zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fA, 'SME1反应温度');
      zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fB, 'SME1夹套温度');
      const astGT = { t: 'bin', op: '>', l: { t: 'field', code: fA }, r: { t: 'field', code: fB } };
      const ruleIds = [];

      await t('E1-1 AST 校验：合法通过 / 非法 op / 根非布尔 / 超深度均拒', () => {
        assert(exprSvc.validate(astGT).ok, '跨字段比较应通过校验');
        assert(!exprSvc.validate({ t: 'bin', op: '^', l: { t: 'const', v: 1 }, r: { t: 'const', v: 2 } }).ok, '非白名单 op 应拒');
        assert(!exprSvc.validate({ t: 'bin', op: '+', l: { t: 'field', code: fA }, r: { t: 'const', v: 1 } }).ok, '根为数值应拒（须布尔）');
        let deep = { t: 'field', code: fA };
        for (let i = 0; i < 12; i++) deep = { t: 'bin', op: '+', l: deep, r: { t: 'const', v: 1 } };
        assert(!exprSvc.validate({ t: 'bin', op: '>', l: deep, r: { t: 'const', v: 0 } }).ok, '超深度应拒');
      });

      await t('E1-2 CRUD：save 校验拒存非法 AST，合法可 save/list/delete', () => {
        let threw = false;
        try { exprSvc.save({ name: 'SME1非法', expr: { t: 'const', v: 1 } }); } catch (e) { threw = /校验失败|布尔/.test(String(e.message)); }
        assert(threw, '根非布尔的 AST 应拒存并给中文错误');
        const saved = exprSvc.save({ name: 'SME1_A大于B_' + stampE1, expr: astGT, severity: 'hard' });
        ruleIds.push(saved.id);
        assert(saved.id > 0 && saved.description.includes('必须大于'), '保存成功且人语描述含算符文言');
        const found = exprSvc.list().some(r => r.id === saved.id);
        assert(found, 'list 应能查到新存规则');
      });

      await t('E1-3 求值：命中违规/通过/缺字段 loud 跳过三态', () => {
        const vm = {}; vm[fA] = 80; vm[fB] = 90;
        const hit = exprSvc.checkExpressionRules(vm, null);
        assert(hit.violations.some(v => v.violation_level === 'HARD_VIOLATION' && v.description.includes('SME1反应温度')), 'A<B 时应命中 hard 违规且描述用中文字段名');
        const vm2 = {}; vm2[fA] = 95; vm2[fB] = 90;
        assertEq(exprSvc.checkExpressionRules(vm2, null).violations.length, 0, 'A>B 时应通过');
        const miss = exprSvc.checkExpressionRules({}, null);
        assertEq(miss.violations.length, 0, '缺字段不判违规');
        assert(miss.warnings.some(w => w.includes('未判定')), '缺字段应明确披露未判定');
        assert(miss.unresolved.some(u=>u.rule_id===ruleIds[0]&&u.severity==='hard'&&u.missingBaseline),'缺值不可伪作已求值或已命中的违规');
      });

      const tkE1 = taskRepo.createTask({ task_name: 'E1双道', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'e1' });

      await t('E1-4 第一道拦截：预测值叠加触发 hard 违规并翻 passed=false', () => {
        const res = ruleEng.checkMLOutput(tkE1.id, { predictions: [
          { field_code: fA, predicted_value: 70 },
          { field_code: fB, predicted_value: 85 },
        ] });
        assert(res.passed === false, 'hard 表达式违规应翻 passed=false');
        assert(res.violations.some(v => String(v.rule_description).includes('[表达式约束]')), '违规记录应含表达式人语描述');
      });

      await t('E1-5 soft 违规仅告警不翻 passed', () => {
        const softAst = { t: 'bin', op: '>', l: { t: 'field', code: fB }, r: { t: 'field', code: fA } };
        const savedSoft = exprSvc.save({ name: 'SME1_soft_' + stampE1, expr: softAst, severity: 'soft' });
        ruleIds.push(savedSoft.id);
        // 上一条 hard 规则会同时命中，先禁用它，隔离 soft 语义
        zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(ruleIds[0]);
        const res = ruleEng.checkMLOutput(tkE1.id, { predictions: [
          { field_code: fA, predicted_value: 95 },
          { field_code: fB, predicted_value: 90 },
        ] });
        assert(res.passed === true, 'soft 表达式违规不应翻 passed');
        assert(res.violations.some(v => v.violation_level === 'SOFT_WARNING'), '应存在 SOFT_WARNING 违规记录');
      });

      await t('E1-6 第二道拦截：建议区间中点叠加语义', () => {
        zdb.prepare('UPDATE expression_rules SET enabled = 1 WHERE id = ?').run(ruleIds[0]);
        zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(ruleIds[1]);
        // H5 升级（不刷掉）：第二道规则对「任务外字段」fail-closed。原夹具里 fA/fB 并不在任务 tkE1 的值表中，
        // passed=false 会被「任务外字段」硬拦顶成真（恒真断言）。先把两字段登记进该任务，使断言只可能由表达式中点语义触发。
        const e16Area = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)').run(tkE1.id, 'sme1_a_' + stampE1, 'SME1区').lastInsertRowid;
        const e16Stage = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)').run(tkE1.id, e16Area, 'sme1_s_' + stampE1, 'SME1阶段').lastInsertRowid;
        const e16Unit = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 1)').run(tkE1.id, e16Stage, 'sme1_u_' + stampE1, 'SME1单元', 'reactor').lastInsertRowid;
        for (const fc of [fA, fB]) {
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?, ?, ?, ?, ?, 75, 0)').run(tkE1.id, e16Stage, e16Unit, fc, fc);
        }
        const res = ruleEng.checkRestoredRecommendations(tkE1.id, { recommendations: [
          { field_code: fA, suggested_range_min: 60, suggested_range_max: 80 },
          { field_code: fB, suggested_range_min: 80, suggested_range_max: 90 },
        ] });
        assert(res.passed === false, '建议中点（70 vs 85）触发 hard 表达式违规应翻 passed=false');
        assert(res.violations.some(v => String(v.rule_description).includes('[表达式约束]')), '必须是表达式中点语义触发，而不是别的原因');
        assert(!res.violations.some(v => v.range_end === 'field'), '字段已在任务内，不得再出现「任务外字段」硬拦');
      });

      for (const rid of ruleIds) { try { exprSvc.delete(rid); } catch (_) {} }
      zdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?)').run(fA, fB);
    }
  }
}

module.exports = { run: runEconomicExpressionRules };

