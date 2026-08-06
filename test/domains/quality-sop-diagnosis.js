'use strict';

/** S96 SOP 生成器与 S97 异常诊断领域测试。 */
async function run(ctx) {
  const { R, path, db, taskRepo, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  section('S96 V5.0 SOP 生成器（黄金批次 / 三表值列 / version / issue 锁定）');
  {
    let sopSvc96, gbRepo96;
    try { ({ sopService: sopSvc96 } = require(path.join(R, 'dist/services/sop-service'))); } catch (e) {}
    try { ({ goldenBatchRepository: gbRepo96 } = require(path.join(R, 'dist/repositories/golden-batch-repository'))); } catch (e) {}
    if (!sopSvc96 || !gbRepo96 || !taskRepo || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S96 依赖缺失');
    } else {
      const tk96 = taskRepo.createTask({ task_name:'S96黄金批次', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S96', target_summary:'sop' });
      db.prepare("INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES ('S96_PC','S96工艺')").run();
      db.prepare("UPDATE analysis_tasks SET process_code='S96_PC' WHERE id=?").run(tk96.id);
      const da96 = db.prepare("INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, 'A96', 'S96装置区', 0)").run(tk96.id);
      const sg96 = db.prepare("INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, 'S96S', 'S96工段', 0)").run(tk96.id, da96.lastInsertRowid);
      const un96 = db.prepare("INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, 'S96U', 'S96单元', 'unit', 0)").run(tk96.id, sg96.lastInsertRowid);
      db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit, safe_range_min, safe_range_max) VALUES ('s96_proc','S96温度','S96_PC','C',70,90)").run();
      db.prepare("INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES ('s96_proc','S96温度',50,120,'C',1)").run();
      db.prepare("INSERT OR REPLACE INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, hit_action, priority_level, enabled) VALUES ('S96_RULE','S96越限处置','limit','field','s96_proc','temp','停车检查','high',1)").run();
      db.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?, ?, ?, 's96_proc', 'S96温度', 80, 'C')").run(tk96.id, sg96.lastInsertRowid, un96.lastInsertRowid);
      const rm96 = db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, is_replaceable) VALUES (?, 'RM96', 'S96原料', 'S96_RM', 1)").run(tk96.id);
      db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit) VALUES ('s96_raw','S96原料指标','S96_PC','%')").run();
      db.prepare("INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?, ?, 's96_raw', 'S96原料指标', 12.5, '%')").run(tk96.id, rm96.lastInsertRowid);
      db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit) VALUES ('s96_prod','S96产品指标','S96_PC','%')").run();
      db.prepare("INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?, 's96_prod', 'S96产品指标', 99.1, '%')").run(tk96.id);
      gbRepo96.pin(tk96.id, 'S96');
      let sopId96;
      await t('S96-1 generateFromGolden 读取三表三正确值列', () => {
        const r = sopSvc96.generateFromGolden(tk96.id);
        sopId96 = r.sopId;
        const row = db.prepare('SELECT content_json FROM sop_documents WHERE id=?').get(sopId96);
        const txt = row.content_json;
        assert(txt.includes('s96_proc') && txt.includes('s96_raw') && txt.includes('s96_prod'), '三表字段都应进入 SOP');
      });
      await t('S96-2 参数行含 safe_range / industrial_limits / 越限处置', () => {
        const html = sopSvc96.buildHtml(sopId96, 'zh');
        assert(html.includes('70 ~ 90'), 'safe_range');
        assert(html.includes('50 ~ 120'), 'industrial_limits');
        assert(html.includes('停车检查'), 'hit_action');
      });
      await t('S96-3 updateSop version 递增', () => {
        const r = sopSvc96.updateSop(sopId96, { sections: [] });
        assertEq(r.version, 2, 'version 应递增');
      });
      await t('S96-4 issue 后锁定不可改', () => {
        sopSvc96.issue(sopId96);
        let blocked = false;
        try { sopSvc96.updateSop(sopId96, { sections: [] }); } catch (e) { blocked = true; }
        assert(blocked, '已签发 SOP 不可修改');
      });
    }
  }

  // ══ S97 V5.0 异常诊断向导（根因反推）═══════════════════════════════════════
  section('S97 异常诊断（反向 BFS 得分 / 环保护 / weak 标记 / 空网降级）');
  {
    let diagSvc97;
    try { ({ diagnosisService: diagSvc97 } = require(path.join(R, 'dist/services/diagnosis-service'))); } catch (e) {}
    if (!diagSvc97 || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S97 依赖缺失');
    } else {
      // 构造链 A→B→C（p=0.8/0.7），样本数充足；选症状 C 应反推出根因 A 得分≈0.56 排首。
      db.prepare("DELETE FROM causal_edges WHERE parent IN ('S97_A','S97_B','S97_C') OR child IN ('S97_A','S97_B','S97_C')").run();
      db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_A','S97_B',0.8,10,'inferred')").run();
      db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_B','S97_C',0.7,10,'inferred')").run();

      await t('S97-1 反向 BFS 得分：C→根因 A 得分 0.56（A→B→C 连乘 0.8×0.7）', async () => {
        const res = await diagSvc97.diagnose(['S97_C']);
        assert(res.paths_found, '应找到路径');
        assert(res.roots.length >= 1, '应有根因');
        const rootA = res.roots.find(r => r.name === 'S97_A');
        assertNotNull(rootA);
        assert(Math.abs(rootA.score - 0.56) < 1e-6, '根因 A 得分应为 0.56（0.8×0.7），实为 ' + rootA.score);
        // 路径链应为 根因→…→症状 顺序（A→B→C），逐边带 p_value/样本数
        assert(rootA.paths[0].edges[0].parent === 'S97_A', '路径链首边父节点应为根因 A');
        assert(rootA.paths[0].edges[rootA.paths[0].edges.length - 1].child === 'S97_C', '路径链末边子节点应为症状 C');
        assert(rootA.sampleCount === 20, '命中路径样本合计应为 20（两边各 10），实为 ' + rootA.sampleCount);
        // 中间节点 B 是更直接的根因（0.7 > 0.56），诚实性优先：得分高者排首，A 得分独立正确
        const rootB = res.roots.find(r => r.name === 'S97_B');
        assertNotNull(rootB);
        assert(Math.abs(rootB.score - 0.7) < 1e-6, '中间根因 B 得分应为 0.7');
        assertEq(res.roots[0].name, 'S97_B', 'B 更直接（得分 0.7）应排首，A 次之');
      });

      await t('S97-2 环 A→B→A 不死循环', async () => {
        db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_B','S97_A',0.6,10,'inferred')").run();
        const res = await diagSvc97.diagnose(['S97_A']);
        // 已访问集防环：从 A 反推不应无限循环，结果有限
        assert(Array.isArray(res.roots), '应正常返回');
        db.prepare("DELETE FROM causal_edges WHERE parent='S97_B' AND child='S97_A'").run();
      });

      await t('S97-3 sample_count 总和 < 5 出 weak 徽标', async () => {
        db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_W1','S97_W2',0.5,2,'inferred')").run();
        const res = await diagSvc97.diagnose(['S97_W2']);
        const w = res.roots.find(r => r.name === 'S97_W1');
        assertNotNull(w);
        assert(w.weakEvidence === true, '样本合计 2 < 5 应标 weak');
        db.prepare("DELETE FROM causal_edges WHERE parent='S97_W1' OR child='S97_W2'").run();
      });

      await t('S97-4 空网（无入边症状）降级不崩', async () => {
        const res = await diagSvc97.diagnose(['S97_不存在的孤立节点_xyz']);
        assert(res.paths_found === false, '无路径应降级');
        assert(!!res.degraded_reason, '应有降级文案');
        assert(res.sessionId > 0, '仍应落会话日志');
        assert(res.similar && typeof res.similar.available === 'boolean', '相似案例区应降级返回不崩');
      });

      // 清理
      db.prepare("DELETE FROM causal_edges WHERE parent IN ('S97_A','S97_B','S97_C') OR child IN ('S97_A','S97_B','S97_C')").run();
    }
  }

}

module.exports = { run };

