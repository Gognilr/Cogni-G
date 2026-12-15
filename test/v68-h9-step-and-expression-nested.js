'use strict';

/**
 * V6.8 H9：G1 单步幅度元规则（evaluateStepChange）与表达式（跨字段）规则的建议区间中点叠加，
 * 在在线链的 V2 嵌套形态（suggestion_five_part.action.action_target_code + magnitude）上同样生效。
 *
 * 起因：H5 让第二道规则的区间校验识别了嵌套形态，但同函数里这两段仍只读扁平 field_code，
 * 在线链（desensitizationPipeline.restore → 第二道规则）上它们是空操作。
 * 本门同时守住：该拦的拦（越幅、一端越幅、中点违反表达式 hard 规则）、不该拦的不拦、
 * 带还原标记的条目（还原失败 / 数值未还原 / 夹边界）不参与计算也不重复起违规、扁平形态行为不退化。
 * V7 W4-1：中点相符不证明整段；单端缺失不得借旧基准通过硬表达式。幅度的实测与上限均以量程百分比表示。
 * 编号 ①–⑥ 与 docs/V6.8/取证/运行产物/H9-20261002/ 的变异反例一一对应。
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
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h9-'));
  let databaseModule;
  try {
    app.setPath('userData', userData);
    databaseModule = require(path.join(root, 'dist', 'main', 'database'));
    databaseModule.initDatabase(path.join(userData, 'h9.db'));
    const db = databaseModule.getDatabase();
    const { ruleEngineService } = require(path.join(root, 'dist', 'services', 'rule-engine-service'));
    const { desensitizationPipeline } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));

    // 前置：G1 种子规则必须在、启用、阻断（否则本门恒真）。表达式规则只保留本门自建的一条。
    const g1 = db.prepare("SELECT enabled, hit_action, upper_bound FROM constraint_rules WHERE rule_code = 'GLOBAL-STEP-CHANGE'").get();
    assert.ok(g1 && g1.enabled === 1 && g1.hit_action === 'block' && g1.upper_bound === 20, 'G1 种子规则应启用、阻断、阈值 20%');
    db.prepare('UPDATE expression_rules SET enabled = 0').run();

    const stamp = Date.now().toString(36);
    const F = {
      step: `h9_step_${stamp}`, aliasStep: `F_h9step${stamp}`,
      eA: `h9_ea_${stamp}`, eB: `h9_eb_${stamp}`,
      pA: `h9_pa_${stamp}`, pB: `h9_pb_${stamp}`, pFail: `h9_pfail_${stamp}`, pClamp: `h9_pclamp_${stamp}`,
    };
    const addDict = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, data_type, safe_range_min, safe_range_max, constraint_type)
      VALUES (?, ?, 'number', ?, ?, ?)`);
    // 量程 100：G1 阈值 20% ⇒ 相对当前值(50)偏离超过 20 即越幅。
    for (const code of [F.step, F.pA, F.pB, F.pFail, F.pClamp]) addDict.run(code, 'H9字段' + code, 0, 100, 'hard');
    // 表达式字段量程放宽到 1000，使 G1 与 H5 都不被触发，只剩表达式中点语义。
    addDict.run(F.eA, 'H9表达式字段A', 0, 1000, 'hard');
    addDict.run(F.eB, 'H9表达式字段B', 0, 1000, 'hard');

    const task = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary)
      VALUES(?,?, 'current_optimization','manual','H9 test','normal','h9')`).run(`H9-${stamp}`, 'H9 G1与表达式中点').lastInsertRowid;
    const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)').run(task, `h9a_${stamp}`, 'H9区').lastInsertRowid;
    const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)').run(task, area, `h9s_${stamp}`, 'H9阶段').lastInsertRowid;
    const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 1)').run(task, stage, `h9u_${stamp}`, 'H9单元', 'reactor').lastInsertRowid;
    const addProc = db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?, ?, ?, ?, ?, ?, 1)');
    for (const code of [F.step, F.pA, F.pB, F.pFail, F.pClamp]) addProc.run(task, stage, unit, code, 'H9字段' + code, 50);
    addProc.run(task, stage, unit, F.eA, 'H9表达式字段A', 60);
    addProc.run(task, stage, unit, F.eB, 'H9表达式字段B', 40);

    // 表达式硬规则：eA > eB。当前值 60 > 40 合规；建议区间中点把 eA 压到 eB 以下才会违规。
    const ast = { t: 'bin', op: '>', l: { t: 'field', code: F.eA }, r: { t: 'field', code: F.eB } };
    db.prepare("INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled) VALUES (?, NULL, ?, 'hard', 1)").run(`H9 eA>eB ${stamp}`, JSON.stringify(ast));

    db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, desensitized_value, strategy_type)
      VALUES (?, 'process_metric', ?, 'H9步长字段', ?, 'FIELD_ALIAS')`).run(task, F.step, F.aliasStep);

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
    const withFlags = (rec, flags) => Object.assign(rec, flags);
    const run = recs => ruleEngineService.checkRestoredRecommendations(task, { recommendations: recs });
    const g1Of = (res, code) => res.violations.filter(v => String(v.rule_description).includes('[通用·单次调整幅度]') && (code === undefined || v.field_code === code));
    const exprOf = res => res.violations.filter(v => String(v.rule_description).includes('[表达式约束]'));
    const of = (res, code) => res.violations.filter(v => v.field_code === code);
    const assertNoHardRangeProof = res => {
      assert.strictEqual(res.passed,false);
      assert.strictEqual(res.determinate,false);
      const unresolved=res.violations.filter(v=>v.violation_level==='HARD_VIOLATION'&&v.rule_description.includes('硬表达式规则')&&v.rule_description.includes('未判定'));
      assert.strictEqual(unresolved.length,1,'没有建议区间证据不是已观测到数值超限');
      assert.strictEqual(unresolved[0].actual_value,null);assert.strictEqual(unresolved[0].limit_value,null);
    };

    // pipeline 端到端夹具：A 类（P2_AFFINE 恒等映射，可还原）、B 类（不还原）、无映射（还原失败）、A 类越界（被夹）。
    const addCls = db.prepare("INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed) VALUES (?, 'process_metric', ?, ?, 1)");
    addCls.run(F.pA, 'A', 1); addCls.run(F.pB, 'B', 0); addCls.run(F.pFail, 'A', 1); addCls.run(F.pClamp, 'A', 1);
    const addMap = db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, desensitized_value, strategy_type, strategy_params_json)
      VALUES (?, 'process_metric', ?, ?, '0', 'P2_AFFINE', ?)`);
    addMap.run(task, F.pA, 'H9端到端A', JSON.stringify({ a: 1, b: 0, epsilon: 0 }));
    addMap.run(task, F.pB, 'H9端到端B', JSON.stringify({ a: 2, b: 0, epsilon: 0 }));
    addMap.run(task, F.pClamp, 'H9端到端夹', JSON.stringify({ a: 1, b: 0, epsilon: 0 }));
    // pFail 故意不建映射 ⇒ 还原失败
    const restore = recs => desensitizationPipeline.restore(task, { recommendations: recs }, 'H9 test');

    check('① 嵌套建议经真实 restore 后，G1 越幅 → 按原级别（block ⇒ HARD）拦截，含别名还原', () => {
      const e = restore([nested(F.pA, 80, 90)]); // 当前 50，下端幅度 30% > 20%，两端在字典范围内（H5 不拦）
      const rec = e.restored_json.recommendations[0];
      assert.ok(rec._physical_overflow_clamped !== true && rec._values_not_restored !== true && rec.restoration_failed !== true, '夹具应走正常还原，不带任何标记');
      assert.strictEqual(e.rule_check.passed, false, '在线链：越幅建议必须被拦');
      const gv = g1Of(e.rule_check, F.pA);
      assert.strictEqual(gv.length, 1);
      assert.strictEqual(gv[0].violation_level, 'HARD_VIOLATION', '按 G1 规则的 block 级别');
      assert.strictEqual(gv[0].limit_value, 20, '判据是量程的20%，不是当前值50');
      assert.strictEqual(gv[0].actual_value, 40, '50→90是量程的40%，证据与阈值同坐标');
      // 脱敏别名：嵌套形态，别名先还原成真实字段码再算幅度
      const alias = run([nested(F.aliasStep, 85, 95)]);
      assert.strictEqual(alias.passed, false);
      assert.strictEqual(g1Of(alias, F.step).length, 1, '违规应记在别名对应的真实字段上');
      // 区域目标不是字段，不参与
      assert.strictEqual(g1Of(run([nested(F.step, 90, 99, 'area')])).length, 0, 'area 目标不得按字段算 G1');
    });

    check('② 嵌套建议幅度合规 → 不误拦（含恰在阈值上、点值、单端）', () => {
      const e = restore([nested(F.pA, 55, 65)]);
      assert.strictEqual(e.rule_check.passed, true, `合规建议经在线链不得被误杀：${JSON.stringify(e.rule_check.violations)}`);
      assert.strictEqual(e.rule_check.violations.length, 0);
      for (const [lo, hi] of [[30, 70], [50, 50], [50, 70]]) { // 30/70 恰为 20% 阈值（不大于）
        const res = run([nested(F.step, lo, hi)]);
        assert.strictEqual(g1Of(res).length, 0, `[${lo},${hi}] 不应越幅`);
        assert.strictEqual(res.passed, true);
      }
      assert.strictEqual(run([nested(F.step, undefined, 65)]).passed, true, '单端合规');
      assert.strictEqual(run([nested(F.step, 40, null)]).passed, true, '另一端为 null 且合规');
    });

    check('③ 区间两端中一端越幅 → 拦（保守口径：两端各算、取较大幅度；单端用那一端）', () => {
      const lowerBig = run([nested(F.step, 10, 55)]); // 下端 -40%，上端 +5%：只看上端会放过
      assert.strictEqual(lowerBig.passed, false, '下端大跳必须被拦');
      const lv = g1Of(lowerBig, F.step);
      assert.strictEqual(lv.length, 1, '一条记录，不因两端各记一条而重复');
      assert.strictEqual(lv[0].actual_value, 40, '50→10是量程的40%，不是端点10');
      assert.strictEqual(lv[0].limit_value, 20);
      const upperBig = run([nested(F.step, 45, 90)]);
      assert.strictEqual(upperBig.passed, false);
      assert.strictEqual(g1Of(upperBig, F.step)[0].actual_value, 40, '50→90是量程的40%');
      assert.strictEqual(g1Of(upperBig, F.step)[0].limit_value, 20);
      assert.strictEqual(run([nested(F.step, 10, undefined)]).passed, false, '单端（仅下端）越幅同样拦');
      assert.strictEqual(run([nested(F.step, undefined, 90)]).passed, false, '单端（仅上端）越幅同样拦');
    });

    check('④ 嵌套建议按整个区间证明：存在反例或未能证明硬规则 → 拦；可证明 → 过', () => {
      const bad = run([nested(F.eA, 30, 40)]); // 中点 35 < eB(40)；当前值 60 本来合规
      assert.strictEqual(bad.passed, false, '中点违反 eA>eB 必须拦');
      assert.strictEqual(exprOf(bad).length, 1);
      assert.ok(!bad.violations.some(v => v.range_end === 'field' || v.range_end === 'unverifiable'), '不是别的原因触发');
      const good = run([nested(F.eA, 70, 80)]);
      assert.strictEqual(good.passed, true, `合规中点不得误拦：${JSON.stringify(good.violations)}`);
      assert.strictEqual(exprOf(good).length, 0);
      assertNoHardRangeProof(run([nested(F.eA,30,undefined)]));
      const crossing=run([nested(F.eA,30,70)]); // midpoint 50 > 40, but the lower end is a counterexample.
      assert.strictEqual(crossing.passed,false);assert.strictEqual(crossing.determinate,true);assert.strictEqual(exprOf(crossing).length,1);
      assert.strictEqual(run([nested(F.eA, 'abc', 40)]).passed, false, '非数值端点仍由 H5 拦（回归）');
      // eB 抬高同样会翻转：eB 中点 90 > eA(60)
      assert.strictEqual(exprOf(run([nested(F.eB, 80, 100)])).length, 1, '另一字段的中点同样参与');
    });

    check('⑤ restoration_failed / _values_not_restored / 夹边界条目不参与 G1 与中点，且不产生重复违规', () => {
      // 真实 restore：还原失败（无映射）。数值 [10,95] 若被当真会触发 G1。
      const failed = restore([nested(F.pFail, 10, 95)]);
      assert.strictEqual(failed.restored_json.recommendations[0].restoration_failed, true);
      assert.strictEqual(g1Of(failed.rule_check).length, 0, '还原失败条目不得算 G1');
      assert.strictEqual(of(failed.rule_check, F.pFail).length, 1, '只剩 H5 的那一条还原失败硬拦，不重复');
      // 真实 restore：B 类留在脱敏空间。
      const b = restore([nested(F.pB, 10, 95)]);
      assert.strictEqual(b.restored_json.recommendations[0]._values_not_restored, true);
      assert.strictEqual(g1Of(b.rule_check).length, 0, '未还原条目不得算 G1');
      assert.strictEqual(b.rule_check.passed, true, 'B 类仍只是 SOFT，不翻 passed');
      assert.deepStrictEqual(of(b.rule_check, F.pB).map(v => v.range_end), ['unrestored']);
      // 真实 restore：A 类越界被夹到边界（夹后的值可能恰好造成大幅度），也不得再算 G1。
      const clamped = restore([nested(F.pClamp, -400, 20)]);
      assert.strictEqual(clamped.restored_json.recommendations[0]._physical_overflow_clamped, true);
      assert.strictEqual(g1Of(clamped.rule_check).length, 0, '夹边界条目不得算 G1');
      assert.deepStrictEqual(of(clamped.rule_check, F.pClamp).map(v => v.range_end), ['clamped'], '只剩 H5 的夹边界硬拦');
      // 表达式中点：带标记的条目即使中点会违反规则也不参与（扁平与嵌套）。
      for (const flags of [{ restoration_failed: true }, { _values_not_restored: true }, { _physical_overflow_clamped: true }]) {
        const key = Object.keys(flags)[0];
        const res = run([withFlags(nested(F.eA, 30, 40), flags)]);
        assert.strictEqual(exprOf(res).length, 0, `${key} 条目不得参与表达式中点`);
        const resFlat = run([withFlags(flat(F.eA, 30, 40), flags)]);
        assert.strictEqual(exprOf(resFlat).length, 0, `${key} 扁平条目同样不参与表达式中点`);
        assertNoHardRangeProof(res);assertNoHardRangeProof(resFlat);
        assert.strictEqual(g1Of(run([withFlags(nested(F.step, 10, 95), flags)])).length, 0, `${key} 条目不得算 G1`);
      }
      // 反证：同样数值去掉标记，G1 与中点都生效（证明上面没算是标记的作用）。
      assert.strictEqual(g1Of(run([nested(F.step, 10, 95)])).length, 1);
      assert.strictEqual(exprOf(run([nested(F.eA, 30, 40)])).length, 1);
    });

    check('⑥ 扁平形态（IPC rule:checkRestored、离线导入）G1 与中点行为不变', () => {
      const bad = run([flat(F.step, 50, 90)]);
      assert.strictEqual(bad.passed, false);
      assert.strictEqual(g1Of(bad, F.step).length, 1);
      assert.strictEqual(g1Of(bad, F.step)[0].violation_level, 'HARD_VIOLATION');
      assert.strictEqual(run([flat(F.step, 55, 65)]).passed, true, '扁平合规不误拦');
      assert.strictEqual(run([flat(F.step, undefined, 90)]).passed, false, '扁平单端（仅上端）越幅');
      assert.strictEqual(run([flat(F.step, 90, undefined)]).passed, false, '扁平单端（仅下端）越幅');
      assert.strictEqual(exprOf(run([flat(F.eA, 30, 40)])).length, 1, '扁平中点违反表达式规则');
      assert.strictEqual(run([flat(F.eA, 70, 80)]).passed, true, '扁平中点合规');
      assertNoHardRangeProof(run([flat(F.eA,30,undefined)]));
      // 无建议字段/空条目照旧无违规；无 recommendations 照旧 indeterminate
      assert.strictEqual(run([{}, { field_code: '' }]).passed, true);
      assert.strictEqual(ruleEngineService.checkRestoredRecommendations(task, {}).determinate, false);
    });

    check('W4-1 真实还原：数值变换成功只采用同笔映射记录的单位，失败或缺失不得借字典/线端单位',()=>{
      const read=(strategy,params,wireUnit)=>{
        db.prepare('UPDATE task_field_mappings SET strategy_type=?,strategy_params_json=? WHERE task_id=? AND original_field_code=?')
          .run(strategy,JSON.stringify(params),task,F.pA);
        const req=nested(F.pA,5,10);req.suggestion_five_part.magnitude.unit=wireUnit;
        return restore([req]).restored_json.recommendations[0];
      };
      db.exec('SAVEPOINT w41restore');
      try{
        let rec=read('P1_DEVIATION',{target_value:40,target_unit:'kg/h'},'%');
        assert.strictEqual(rec.suggestion_five_part.magnitude.suggested_range_max,44);assert.strictEqual(rec.suggestion_five_part.magnitude.unit,'kg/h');
        rec=read('P1_DEVIATION',{target_value:40},'%');assert.strictEqual(rec.suggestion_five_part.magnitude.unit,null);
        rec=read('P2_AFFINE',{a:1,b:0,epsilon:0},'kg/h');assert.strictEqual(rec.suggestion_five_part.magnitude.unit,null);
        rec=read('P1_DEVIATION',{target_value:0,target_unit:'kg/h'},'%');assert.strictEqual(rec.restoration_failed,true);assert.strictEqual(rec.suggestion_five_part.magnitude.unit,null);
        rec=read('P3_ALIAS',{alias:'X',original_name:'fixture'},'kg/h');assert.strictEqual(rec.suggestion_five_part.magnitude.suggested_range_max,10);assert.strictEqual(rec.suggestion_five_part.magnitude.unit,'kg/h');
      }finally{db.exec('ROLLBACK TO w41restore; RELEASE w41restore');}
    });

    check('⑦ G1 查询失败不得被吞成「无违规」：结果 determinate=false 并说明 G1 未能执行（复核补）', () => {
      const originalPrepare = db.prepare;
      db.prepare = function (sql) {
        if (String(sql).includes('m.setpoint_value AS sp')) throw new Error('H9 复核注入：G1 查询失败');
        return originalPrepare.call(this, sql);
      };
      let res;
      try { res = run([flat(F.step, 90, 99)]); } finally { db.prepare = originalPrepare; }
      assert.strictEqual(res.determinate, false, 'G1 没能执行时结论必须是「无法确定」');
      assert.ok(/G1/.test(String(res.summary)), `摘要须说明 G1 评估异常：${res.summary}`);
    });
  } finally {
    try { if (databaseModule && databaseModule.closeDatabase) databaseModule.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  const failed = results.filter(r => !r.ok);
  console.log(`[TC68-H9-STEP-EXPRESSION-NESTED] 通过 ${results.length - failed.length}/${results.length} 项`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : `\n      ${r.message}`}`);
  return failed.length === 0 ? 0 : 1;
}

main().then(code => { app.exit(code); }, error => { console.error(error); app.exit(1); });
