'use strict';

/**
 * V6.8 H5：第二道安全规则（checkRestoredRecommendations）对建议区间两端各自校验，
 * 任务外字段 fail-closed，任务内但无安全范围的字段保持放行。
 *
 * 本轮特别强调：证明「该挡的还挡着」——下端越界、上端越界、任务外字段、自相矛盾区间、非数值端点都必须被拦；
 * 同时证明没有误杀——合规区间、点值、单端建议、任务内无约束字段都必须放行。
 * 编号 ①–⑭ 与 docs/V6.8/取证/运行产物/H5-20261002/ 的变异反例一一对应。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const results = [];
function check(name, run) {
  try { run(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, message: error && error.message }); }
}

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h5-'));
  let databaseModule;
  try {
    app.setPath('userData', userData);
    databaseModule = require(path.join(root, 'dist', 'main', 'database'));
    databaseModule.initDatabase(path.join(userData, 'h5.db'));
    const db = databaseModule.getDatabase();
    const { ruleEngineService } = require(path.join(root, 'dist', 'services', 'rule-engine-service'));

    // 隔离：关掉 G1 单步幅度元规则，使本门只观察 H5 的区间两端校验（G1 语义不在本任务范围）。
    db.prepare("UPDATE constraint_rules SET enabled = 0 WHERE rule_code = 'GLOBAL-STEP-CHANGE'").run();
    db.prepare('UPDATE expression_rules SET enabled = 0').run();

    const stamp = Date.now().toString(36);
    const F = {
      hard: `h5_hard_${stamp}`, soft: `h5_soft_${stamp}`, noRange: `h5_norange_${stamp}`, noSend: `h5_nosend_${stamp}`,
      prod: `h5_prod_${stamp}`, stage: `h5_stage_${stamp}`, raw: `h5_raw_${stamp}`, ghost: `h5_ghost_${stamp}`,
      aliasGood: `F_h5ok${stamp}`, aliasBad: `F_h5bad${stamp}`,
    };
    const addDict = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, data_type, safe_range_min, safe_range_max, constraint_type)
      VALUES (?, ?, 'number', ?, ?, ?)`);
    addDict.run(F.hard, 'H5硬约束温度', 10, 100, 'hard');
    addDict.run(F.soft, 'H5软约束压力', 10, 100, 'soft');
    addDict.run(F.noRange, 'H5无范围字段', null, null, 'hard');
    addDict.run(F.noSend, 'H5不外发字段', 10, 100, 'hard');
    addDict.run(F.prod, 'H5产品字段', 0, 10, 'hard');
    addDict.run(F.stage, 'H5中间产物字段', 0, 10, 'hard');
    addDict.run(F.raw, 'H5原料字段', 0, 10, 'hard');

    const task = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary)
      VALUES(?,?, 'current_optimization','manual','H5 test','normal','h5')`).run(`H5-${stamp}`, 'H5 第二道规则两端').lastInsertRowid;
    const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)').run(task, `h5a_${stamp}`, 'H5区').lastInsertRowid;
    const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)').run(task, area, `h5s_${stamp}`, 'H5阶段').lastInsertRowid;
    const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 1)').run(task, stage, `h5u_${stamp}`, 'H5单元', 'reactor').lastInsertRowid;
    const addProc = db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?, ?, ?, ?, ?, ?, ?)');
    addProc.run(task, stage, unit, F.hard, 'H5硬约束温度', 50, 1);
    addProc.run(task, stage, unit, F.soft, 'H5软约束压力', 50, 1);
    addProc.run(task, stage, unit, F.noRange, 'H5无范围字段', 50, 1);
    addProc.run(task, stage, unit, F.noSend, 'H5不外发字段', 50, 0);
    db.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?, ?, ?, 5)').run(task, F.prod, 'H5产品字段');
    db.prepare('INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number) VALUES (?, ?, ?, ?, 5)').run(task, stage, F.stage, 'H5中间产物字段');
    const rawId = db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?, 'h5_mat', 'H5原料')").run(task).lastInsertRowid;
    db.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?, ?, ?, ?, 5)').run(task, rawId, F.raw, 'H5原料字段');
    const addAlias = db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, desensitized_value, strategy_type)
      VALUES (?, 'process_metric', ?, ?, ?, 'FIELD_ALIAS')`);
    addAlias.run(task, F.hard, 'H5硬约束温度', F.aliasGood);
    addAlias.run(task, F.hard, 'H5硬约束温度', F.aliasBad);

    const flat = (code, lo, hi) => {
      const r = { field_code: code };
      if (lo !== undefined) r.suggested_range_min = lo;
      if (hi !== undefined) r.suggested_range_max = hi;
      return r;
    };
    const nested = (code, lo, hi, type = 'metric') => ({
      recommendation_code: `R-${code}`,
      suggestion_five_part: {
        action: { action_target_type: type, action_target_code: code, action_target_name: code, action_direction: 'adjust' },
        magnitude: { suggested_range_min: lo, suggested_range_max: hi, unit: 'u' },
      },
    });
    const run = recs => ruleEngineService.checkRestoredRecommendations(task, { recommendations: recs });
    const hardOf = (res, code) => res.violations.filter(v => v.violation_level === 'HARD_VIOLATION' && v.field_code === code);
    const softOf = (res, code) => res.violations.filter(v => v.violation_level === 'SOFT_WARNING' && v.field_code === code);

    check('① 下端越界、上端合规 → 硬拦，并指明下端与对应限值', () => {
      const res = run([flat(F.hard, 5, 50)]);
      assert.strictEqual(res.passed, false, '下端 5 < 安全下限 10 必须不通过');
      const hv = hardOf(res, F.hard);
      assert.strictEqual(hv.length, 1, '只有下端一条违规');
      assert.strictEqual(hv[0].range_end, 'lower');
      assert.strictEqual(hv[0].actual_value, 5);
      assert.strictEqual(hv[0].limit_value, 10, '限值必须是被越过的下限，不是 max ?? min 里的上限');
      const both = run([flat(F.hard, 1, 200)]);
      assert.deepStrictEqual(hardOf(both, F.hard).map(v => v.range_end).sort(), ['lower', 'upper'], '两端都越界应各记一条');
      const nestedLower = run([nested(F.hard, 5, 50)]);
      assert.strictEqual(nestedLower.passed, false, '在线链的 V2 嵌套形态同样必须被拦');
    });

    check('② 上端越界 → 硬拦（原行为不退化）', () => {
      const res = run([flat(F.hard, 40, 150)]);
      assert.strictEqual(res.passed, false);
      const hv = hardOf(res, F.hard);
      assert.strictEqual(hv.length, 1);
      assert.strictEqual(hv[0].range_end, 'upper');
      assert.strictEqual(hv[0].actual_value, 150);
      assert.strictEqual(hv[0].limit_value, 100);
      assert.strictEqual(run([nested(F.hard, 40, 150)]).passed, false, '嵌套形态上端越界同样被拦');
    });

    check('③ 两端都合规（含恰在边界、点值）→ 通过，不误杀', () => {
      for (const [lo, hi] of [[30, 60], [10, 100], [50, 50]]) {
        const res = run([flat(F.hard, lo, hi), nested(F.hard, lo, hi)]);
        assert.strictEqual(res.passed, true, `[${lo},${hi}] 应通过：${JSON.stringify(res.violations)}`);
        assert.strictEqual(hardOf(res, F.hard).length, 0);
      }
    });

    check('④ 单端建议照单端校：合规一端放行、越界一端拦截', () => {
      assert.strictEqual(run([flat(F.hard, undefined, 50)]).passed, true, '只有上端且合规');
      assert.strictEqual(run([flat(F.hard, 30, undefined)]).passed, true, '只有下端且合规');
      assert.strictEqual(run([flat(F.hard, null, 50)]).passed, true, '另一端为 null（C 类屏蔽）且合规');
      const upperOnly = run([flat(F.hard, undefined, 150)]);
      assert.strictEqual(upperOnly.passed, false, '只有上端且越界');
      assert.strictEqual(hardOf(upperOnly, F.hard)[0].range_end, 'upper');
      const lowerOnly = run([flat(F.hard, 5, undefined)]);
      assert.strictEqual(lowerOnly.passed, false, '只有下端且越界');
      assert.strictEqual(hardOf(lowerOnly, F.hard)[0].range_end, 'lower');
    });

    check('⑤ 建议了任务外字段 → 硬拦（扁平与嵌套形态）', () => {
      const res = run([flat(F.ghost, 30, 60)]);
      assert.strictEqual(res.passed, false, '任务外字段必须 fail-closed');
      const hv = hardOf(res, F.ghost);
      assert.strictEqual(hv.length, 1);
      assert.strictEqual(hv[0].range_end, 'field');
      assert.strictEqual(run([nested(F.ghost, 30, 60)]).passed, false, '嵌套形态的任务外字段同样被拦');
    });

    check('⑥ 任务内无范围字段只提示未判定；不外发、产品、原料、中间产物在界内不误拦', () => {
      const res = run([
        flat(F.noRange, 1, 9999), flat(F.noSend, 10, 100), flat(F.prod, 0, 10),
        flat(F.raw, 0, 10), flat(F.stage, 0, 10), nested(F.stage, 0, 10),
      ]);
      assert.strictEqual(res.passed, true, `任务内字段不得被当作任务外硬拦：${JSON.stringify(res.violations)}`);
      assert.strictEqual(res.violations.length, 0);
      assert.match(res.summary, /1 个任务内目标无可用字段边界，未作区间判定/);
    });

    check('⑥b 不外发不等于无约束：原越界区间在四类任务字段均应硬拦，不算已预披露', () => {
      for (const [code, shape, limit] of [
        [F.noSend, flat, 100], [F.prod, flat, 10], [F.raw, flat, 10],
        [F.stage, flat, 10], [F.stage, nested, 10],
      ]) {
        const res = run([shape(code, 500, 900)]);
        assert.strictEqual(res.passed, false, code);
        assert.deepStrictEqual(hardOf(res, code).map(v => [
          v.range_end, v.actual_value, v.limit_value, v.was_predisclosed === true,
        ]), [['lower', 500, limit, false], ['upper', 900, limit, false]], code);
      }
    });

    check('⑦ soft 约束两端同样生效，只告警不翻 passed', () => {
      const both = run([flat(F.soft, 5, 99)]);
      assert.strictEqual(both.passed, true, 'soft 只告警');
      const sv = softOf(both, F.soft);
      assert.deepStrictEqual(sv.map(v => v.range_end).sort(), ['lower', 'upper'], '软约束两端各出一条警告');
      assert.strictEqual(softOf(run([flat(F.soft, 5, 50)]), F.soft)[0].range_end, 'lower', '仅下端进警戒区也要告警');
      assert.strictEqual(softOf(run([flat(F.soft, 30, 60)]), F.soft).length, 0, '合规区间无告警');
    });

    check('⑧ 区间下端大于上端 → 硬拦（自相矛盾），无约束字段同样', () => {
      const res = run([flat(F.hard, 60, 40)]);
      assert.strictEqual(res.passed, false, '倒置区间即使两端各自合规也要拦');
      assert.ok(hardOf(res, F.hard).some(v => v.range_end === 'range'));
      const noRange = run([flat(F.noRange, 60, 40)]);
      assert.strictEqual(noRange.passed, false, '无约束字段的倒置区间同样自相矛盾');
    });

    check('⑨ V2 嵌套形态：字段码与区间取自 suggestion_five_part（在线链真实形态）', () => {
      const res = run([nested(F.hard, 5, 150)]);
      assert.deepStrictEqual(hardOf(res, F.hard).map(v => v.range_end).sort(), ['lower', 'upper']);
      assert.strictEqual(run([nested(F.hard, 30, 60)]).passed, true);
    });

    check('⑩ 违规记录写清实际值与被越过的对应限值，且已落 rule_check_logs', () => {
      const res = run([flat(F.hard, 5, 150)]);
      const byEnd = Object.fromEntries(hardOf(res, F.hard).map(v => [v.range_end, v]));
      assert.strictEqual(byEnd.lower.limit_value, 10);
      assert.strictEqual(byEnd.upper.limit_value, 100);
      assert.ok(/下端\(5\)/.test(byEnd.lower.rule_description) && /上端\(150\)/.test(byEnd.upper.rule_description));
      const log = db.prepare("SELECT violations_json, passed FROM rule_check_logs WHERE task_id = ? AND check_stage = 'second' ORDER BY id DESC LIMIT 1").get(task);
      assert.strictEqual(log.passed, 0);
      const logged = JSON.parse(log.violations_json);
      assert.ok(logged.some(v => v.range_end === 'lower' && v.limit_value === 10), '日志里要能读到下端违规及其限值');
    });

    check('⑪ 嵌套建议里的脱敏别名先还原成真实字段码再校验（合规别名放行，越界别名按真实字段拦）', () => {
      assert.strictEqual(run([nested(F.aliasGood, 30, 60)]).passed, true, '别名对应字段合规，不得被当作任务外字段');
      const bad = run([nested(F.aliasBad, 5, 60)]);
      assert.strictEqual(bad.passed, false);
      assert.strictEqual(hardOf(bad, F.hard).length, 1, '违规应记在真实字段码上');
    });

    check('⑫ 区域/阶段/装置类目标不是字段，不按任务外字段误杀', () => {
      for (const type of ['area', 'stage', 'unit']) {
        const res = run([nested(`h5_not_a_field_${type}`, 1, 2, type)]);
        assert.strictEqual(res.passed, true, `${type} 目标不应被拦：${JSON.stringify(res.violations)}`);
      }
    });

    check('⑬ 区间端点不是有限数值（字符串/NaN/Infinity）→ 硬拦，不被静默当作"没给"', () => {
      for (const bad of ['abc', NaN, Infinity]) {
        const res = run([flat(F.hard, bad, 50)]);
        assert.strictEqual(res.passed, false, `下端 ${String(bad)} 必须拦`);
        assert.ok(hardOf(res, F.hard).some(v => v.range_end === 'lower'));
      }
      assert.strictEqual(run([flat(F.hard, 30, 'abc')]).passed, false, '上端非数值也要拦');
    });

    check('⑭ 无推荐/无目标的条目照旧不产生违规；无 recommendations 仍为 indeterminate', () => {
      assert.strictEqual(run([{}, { field_code: '' }, flat(F.hard, undefined, undefined)]).passed, true);
      const none = ruleEngineService.checkRestoredRecommendations(task, {});
      assert.strictEqual(none.passed, false);
      assert.strictEqual(none.determinate, false);
    });

    // ── 复核（R29）：在线链上还原条目带的三个标记 ─────────────────────────────
    const withFlags = (rec, flags) => Object.assign(rec, flags);

    check('⑮ 还原时被夹到安全边界（_physical_overflow_clamped）→ 硬拦，不把夹过的值当合规', () => {
      // 夹过的值恰好落在限值上（下端 10），两端数值看起来全合规。
      const res = run([withFlags(nested(F.hard, 10, 50), { _physical_overflow_clamped: true })]);
      assert.strictEqual(res.passed, false, '夹过的建议必须不通过');
      const hv = hardOf(res, F.hard);
      assert.strictEqual(hv.length, 1);
      assert.strictEqual(hv[0].range_end, 'clamped');
      assert.strictEqual(hv[0].limit_value, 10, '能给出限值就给');
      assert.ok(/夹到边界/.test(hv[0].rule_description));
      assert.strictEqual(run([nested(F.hard, 10, 50)]).passed, true, '同样的数值没有夹过标记时仍合规（证明拦的是标记）');
    });

    check('⑯ 数值未还原（_values_not_restored，B 类）→ 不做数值比较，只记 SOFT，passed 不变，结论不随脱敏数值变化', () => {
      const inside = run([withFlags(nested(F.hard, 30, 60), { _values_not_restored: true })]);
      const outside = run([withFlags(nested(F.hard, 500, 900), { _values_not_restored: true })]);
      const negative = run([withFlags(nested(F.hard, -3, 0.2), { _values_not_restored: true })]);
      for (const [name, res] of [['范围内', inside], ['范围外', outside], ['负值', negative]]) {
        assert.strictEqual(res.passed, true, `脱敏数值${name}时不得改变 passed：${JSON.stringify(res.violations)}`);
        assert.strictEqual(hardOf(res, F.hard).length, 0, `脱敏数值${name}时不得出现硬违规`);
        const sv = softOf(res, F.hard);
        assert.strictEqual(sv.length, 1, `脱敏数值${name}时恰有一条 SOFT`);
        assert.strictEqual(sv[0].range_end, 'unrestored');
        assert.ok(/脱敏空间/.test(sv[0].rule_description));
      }
      // 任务外字段不因「未还原」而被放过
      assert.strictEqual(run([withFlags(nested(F.ghost, 30, 60), { _values_not_restored: true })]).passed, false);
    });

    check('⑰ 还原失败（restoration_failed）→ 硬拦，即使字段码在任务字段集内', () => {
      const res = run([withFlags(nested(F.hard, 30, 60), { restoration_failed: true })]);
      assert.strictEqual(res.passed, false);
      const hv = hardOf(res, F.hard);
      assert.strictEqual(hv.length, 1);
      assert.strictEqual(hv[0].range_end, 'unverifiable');
      assert.ok(/还原失败/.test(hv[0].rule_description));
      const noCode = run([withFlags({ suggestion_five_part: { action: { action_target_code: '' }, magnitude: {} } }, { restoration_failed: true })]);
      assert.strictEqual(noCode.passed, false, '连字段码都没有的还原失败条目也要拦');
    });

    check('⑱ 端到端：真实 desensitizationPipeline.restore → 第二道规则（A 类夹边界硬拦、B 类不比较、还原失败硬拦、合规放行）', () => {
      const { desensitizationPipeline } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));
      const e = { a: `h5_e2e_a_${stamp}`, aOk: `h5_e2e_aok_${stamp}`, b: `h5_e2e_b_${stamp}`, nomap: `h5_e2e_nomap_${stamp}` };
      for (const code of Object.values(e)) {
        addDict.run(code, 'H5端到端' + code, 10, 100, 'hard');
        addProc.run(task, stage, unit, code, 'H5端到端' + code, 50, 1);
      }
      const addCls = db.prepare("INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed) VALUES (?, 'process_metric', ?, ?, 1)");
      addCls.run(e.a, 'A', 1); addCls.run(e.aOk, 'A', 1); addCls.run(e.b, 'B', 0);
      const addMap = db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, desensitized_value, strategy_type, strategy_params_json)
        VALUES (?, 'process_metric', ?, ?, '0', 'P2_AFFINE', ?)`);
      addMap.run(task, e.a, 'H5端到端A', JSON.stringify({ a: 1, b: 0, epsilon: 0 }));
      addMap.run(task, e.aOk, 'H5端到端A合规', JSON.stringify({ a: 1, b: 0, epsilon: 0 }));
      addMap.run(task, e.b, 'H5端到端B', JSON.stringify({ a: 2, b: 0, epsilon: 0 }));
      const restore = recs => desensitizationPipeline.restore(task, { recommendations: recs }, 'H5 test');

      const clampedRun = restore([nested(e.a, 5, 50)]);
      assert.strictEqual(clampedRun.restored_json.recommendations[0]._physical_overflow_clamped, true, 'pipeline 应给越界条目打夹边界标记');
      assert.strictEqual(clampedRun.restored_json.recommendations[0].suggestion_five_part.magnitude.suggested_range_min, 10, '还原时被夹到下限');
      assert.strictEqual(clampedRun.rule_check.passed, false, '在线链：夹过的建议经第二道规则必须不通过');
      assert.ok(hardOf(clampedRun.rule_check, e.a).some(v => v.range_end === 'clamped'));

      for (const [lo, hi] of [[500, 900], [30, 60]]) {
        const bRun = restore([nested(e.b, lo, hi)]);
        assert.strictEqual(bRun.restored_json.recommendations[0]._values_not_restored, true, 'pipeline 应给 B 类条目打未还原标记');
        assert.strictEqual(bRun.rule_check.passed, true, `B 类脱敏数值 [${lo},${hi}] 不得改变 passed`);
        assert.strictEqual(hardOf(bRun.rule_check, e.b).length, 0);
        assert.deepStrictEqual(softOf(bRun.rule_check, e.b).map(v => v.range_end), ['unrestored']);
      }

      const failedRun = restore([nested(e.nomap, 30, 60)]);
      assert.strictEqual(failedRun.restored_json.recommendations[0].restoration_failed, true);
      assert.strictEqual(failedRun.rule_check.passed, false, '无映射、还原失败的条目必须被拦');
      assert.ok(hardOf(failedRun.rule_check, e.nomap).some(v => v.range_end === 'unverifiable'));

      const okRun = restore([nested(e.aOk, 30, 60)]);
      assert.strictEqual(okRun.rule_check.passed, true, `正常合规建议经在线链不得被误杀：${JSON.stringify(okRun.rule_check.violations)}`);
      assert.strictEqual(okRun.rule_check.violations.length, 0);
    });

    check('⑲ 数值变换策略参数缺失 → 还原失败硬拦；非数值变换策略（P3_PASS）直通字段按真实值比较', () => {
      const { desensitizationPipeline, NUMERIC_TRANSFORM_STRATEGIES } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));
      for (const st of ['P2_AFFINE', 'BUCKINGHAM_PI', 'P1_DEVIATION', 'STAT_PERTURB', 'DIMENSIONLESS']) assert.ok(NUMERIC_TRANSFORM_STRATEGIES.has(st), st + ' 应属数值变换策略集合');
      for (const st of ['P3_PASS', 'P3_ALIAS', 'FIELD_ALIAS', 'FPE']) assert.ok(!NUMERIC_TRANSFORM_STRATEGIES.has(st), st + ' 不属数值变换策略集合');
      const e = { noA: `h5_e2e_noa_${stamp}`, pass: `h5_e2e_pass_${stamp}`, half: `h5_e2e_half_${stamp}` };
      for (const code of Object.values(e)) {
        addDict.run(code, 'H5策略' + code, 10, 100, 'hard');
        addProc.run(task, stage, unit, code, 'H5策略' + code, 50, 1);
        db.prepare("INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed) VALUES (?, 'process_metric', 'A', 1, 1)").run(code);
      }
      const addMap = db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, desensitized_value, strategy_type, strategy_params_json)
        VALUES (?, 'process_metric', ?, ?, '0', ?, ?)`);
      addMap.run(task, e.noA, 'H5缺a', 'P2_AFFINE', JSON.stringify({ b: 0, epsilon: 0 }));      // a 缺
      addMap.run(task, e.pass, 'H5直通', 'P3_PASS', '{}');
      addMap.run(task, e.half, 'H5半成', 'P2_AFFINE', JSON.stringify({ a: 1, b: 0, epsilon: 0 }));
      const restore = recs => desensitizationPipeline.restore(task, { recommendations: recs }, 'H5 test');

      const noA = restore([nested(e.noA, 30, 60)]);
      const rec = noA.restored_json.recommendations[0];
      assert.strictEqual(rec.restoration_failed, true, '参数缺失的数值变换策略必须标还原失败');
      assert.strictEqual(rec.suggestion_five_part.magnitude.suggested_range_min, 30, '端点保持原样，不写成 null 掩盖');
      assert.strictEqual(noA.rule_check.passed, false);
      assert.ok(hardOf(noA.rule_check, e.noA).some(v => v.range_end === 'unverifiable'), '原因必须是还原失败');

      // 部分端点还原成功、部分失败也按失败处理（上端为非数值串，逆变换返回 null）
      const half = restore([nested(e.half, 30, 'abc')]);
      assert.strictEqual(half.restored_json.recommendations[0].restoration_failed, true, '部分端点失败按失败处理');
      assert.strictEqual(half.rule_check.passed, false);

      // P3_PASS：数值本来就是真值，不打任何标记，照常按真实值比较
      const passBad = restore([nested(e.pass, 5, 50)]);
      const pr = passBad.restored_json.recommendations[0];
      assert.ok(pr.restoration_failed !== true && pr._values_not_restored !== true, 'P3_PASS 不得打还原失败/未还原标记');
      assert.strictEqual(passBad.rule_check.passed, false, '直通字段越界按真实值硬拦');
      assert.ok(hardOf(passBad.rule_check, e.pass).some(v => v.range_end === 'lower'));
      const passOk = restore([nested(e.pass, 30, 60)]);
      assert.strictEqual(passOk.rule_check.passed, true, 'P3_PASS 合规放行');
      assert.strictEqual(passOk.rule_check.violations.length, 0, '合规直通字段无任何 SOFT/HARD');
    });
    check('Q-211 正负目标百分数还原、单边空值与负数仿射', () => {
      const { desensitizationPipeline } = require('../dist/services/desensitization-pipeline');
      const { desensitizationService } = require('../dist/services/desensitization-service');
      const { v2ProtocolAdapter } = require('../dist/services/v2-protocol-adapter');
      const fields = { positive: `h5_pos_${stamp}`, negative: `h5_neg_${stamp}` };
      for (const [key, code] of Object.entries(fields)) {
        const target = key === 'positive' ? 50 : -50;
        addDict.run(code, code, -100, 100, 'hard');
        addProc.run(task, stage, unit, code, code, target, 1);
        db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code,
          original_field_name, desensitized_value, strategy_type, strategy_params_json)
          VALUES (?, 'process_metric', ?, ?, '0', 'P1_DEVIATION', ?)`).run(task, code, code, JSON.stringify({ target_value: target }));
      }
      const restore = (code, lo, hi) => {
        const raw = nested(code, lo, hi);
        raw.suggestion_five_part.goal = { goal_text: '核对偏差' };
        const parsed = v2ProtocolAdapter.filterValidRecommendations([raw]);
        const { restored_json } = desensitizationPipeline.restore(task, { recommendations: parsed });
        const magnitude = restored_json.recommendations[0].suggestion_five_part.magnitude;
        return [magnitude.suggested_range_min, magnitude.suggested_range_max];
      };
      for (const [code, expected] of [[fields.positive, [49, 50.5]], [fields.negative, [-50.5, -49]]]) {
        restore(code, -2, 1).forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9));
      }
      assert.deepStrictEqual(restore(fields.positive, null, 0.8), [null, 50.4]);
      assert.deepStrictEqual(restore(fields.negative, null, 0.8), [-50.4, null]);
      assert.deepStrictEqual(restore(fields.negative, 1, -2), [-49, -50.5], '模型倒置区间仍交第二道规则拦截');
      const clipped = {};
      assert.strictEqual(desensitizationService.applyRangeClipping('-50', undefined, clipped), '-50');
      assert.deepStrictEqual(clipped, { range_min: -60, range_max: -40 });
      const { a, b, epsilon } = desensitizationPipeline.getAffineParams(fields.negative, -50, task);
      assert.ok(a < 0.1 && a > 0, '负单点应使用有序区间，而非恒等仿射');
      assert.ok(Math.abs(((a * -50 + b + epsilon) - epsilon - b) / a + 50) < 1e-9);
    });
  } finally {
    try { if (databaseModule && databaseModule.closeDatabase) databaseModule.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  const failed = results.filter(r => !r.ok);
  console.log(`[TC68-H5-SECOND-RULE-BOTH-ENDS] 通过 ${results.length - failed.length}/${results.length} 项`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : `\n      ${r.message}`}`);
  return failed.length === 0 ? 0 : 1;
}

main().then(code => { app.exit(code); }, error => { console.error(error); app.exit(1); });
