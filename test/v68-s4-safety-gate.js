'use strict';

/**
 * V6.8 S4-2b（R24 / S4 方案 §3.2、§3.4、§6.1 safety-gate 行）：第二道安全规则的「放大专用模式」。
 *
 * 放大推演任务的建议数值落在目标装置的安全区间里才算数。模式只对 task_type='scale_up_deduction' 开启（任务类型由规则引擎自己判定，
 * 不靠调用方传参），普通任务一字不变。放大模式比普通任务多做的事：
 *   · 拒收点值——区间必须两端齐全且下限严格小于上限（只给一端、两端相等、在线链补 0 造成的 [0,0]、扁平建议点了字段却没给范围，一律硬违规）；
 *   · 停用单步幅度 G1（基准在起始规模，大幅变化是预期行为），写一行审计，改由目标装置安全区间的**两端**承担；
 *   · 表达式规则缺基准值的记「未判定」、不阻断，并给出已校核 / 未判定个数；
 *   · 放大倍数超出可信外推范围 → 每条落在字段上的建议带一条软警示。
 * 正向：区间两端都在安全区间内 → 通过（含大幅离开基准值的区间——G1 已停用）；还原后 min<max，含**负斜率变换**（两端互换）。
 * 仍须挡住：下端越界而上端合法、上端越界而下端合法、两端都越界、点值各种形态、任务外字段（含目标级独有但没进任务的字段）、
 *   区间倒置（正斜率下不会被偷偷互换）、还原时被夹到边界；以及 G1 停用**不外溢**——同一建议放在普通任务上 G1 照拦，点值不被当违规。
 * 变异反例见 docs/V6.8/取证/运行产物/S4-2b-*。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { buildWorld, dist, root } = require('./helpers/s4-deduction-world');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-safe-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's4-safe.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const w = buildWorld();
    const { db } = w;
    const { ruleEngineService } = require(dist('services', 'rule-engine-service'));
    const { desensitizationPipeline } = require(dist('services', 'desensitization-pipeline'));
    const { taskContextBuilder } = require(dist('services', 'task-context-builder'));
    const { processRepository } = require(dist('repositories', 'process-repository'));
    const { taskRepository } = require(dist('repositories', 'task-repository'));

    const taskId = w.create().task_id;       // 放大推演任务（目标级工艺 s42_to_proc；s42t_temp 安全区间 [100, 300]，硬约束）
    // 普通孪生任务：同工艺、同字段、同基准值——只有任务类型不同
    const ordinary = taskRepository.createTask({
      task_name: 'S42 普通孪生', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
      target_summary: '普通任务', creator_name: 'S42', creator_user_id: w.adminId, process_code: w.TO,
    });
    {
      const area = Number(db.prepare('INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,1)').run(ordinary.id, 'OA', '普通区').lastInsertRowid);
      const stage = Number(db.prepare('INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,1)').run(ordinary.id, area, 'OS', '普通段').lastInsertRowid);
      const unit = Number(db.prepare("INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,'reactor',1)").run(ordinary.id, stage, 'OU', '普通釜').lastInsertRowid);
      db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send)
        VALUES (?,?,?,?,?,?,1)`).run(ordinary.id, stage, unit, 's42t_temp', '目标反应温度', w.BASE_VALUES.s42f_temp);
    }
    const flat = (code, lo, hi) => {
      const rec = { field_code: code };
      if (lo !== undefined) rec.suggested_range_min = lo;
      if (hi !== undefined) rec.suggested_range_max = hi;
      return rec;
    };
    const nested = (code, lo, hi, extra = {}) => ({
      suggestion_five_part: { action: { action_target_type: 'parameter', action_target_code: code }, magnitude: { suggested_range_min: lo, suggested_range_max: hi } },
      ...extra,
    });
    const check = (id, ...recs) => ruleEngineService.checkRestoredRecommendations(id, { recommendations: recs });
    const hard = r => r.violations.filter(v => v.violation_level === 'HARD_VIOLATION');
    const ends = r => hard(r).map(v => v.range_end).sort();
    const auditCount = id => db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='SCALEUP_DEDUCTION_STEP_RULE_SKIPPED' AND action_target_id=?").get(id).n;
    const setExtrapolated = on => db.prepare('UPDATE scaleup_deduction_tasks SET extrapolation_exceeded=? WHERE task_id=?').run(on ? 1 : 0, taskId);

    await test('夹具自检：G1 全局规则在位；放大任务 s42t_temp 有硬约束 [100,300]；两个孪生任务同工艺同字段', () => {
      const g1 = db.prepare("SELECT enabled FROM constraint_rules WHERE rule_code='GLOBAL-STEP-CHANGE'").get();
      assert.ok(g1 && g1.enabled === 1, 'GLOBAL-STEP-CHANGE 应已播种并启用');
      assert.strictEqual(db.prepare('SELECT task_type FROM analysis_tasks WHERE id=?').get(taskId).task_type, 'scale_up_deduction');
      assert.strictEqual(db.prepare("SELECT process_code FROM analysis_tasks WHERE id=?").get(ordinary.id).process_code, w.TO);
      const fd = db.prepare("SELECT safe_range_min AS lo, safe_range_max AS hi, constraint_type AS t FROM field_dictionary WHERE field_code='s42t_temp'").get();
      assert.deepStrictEqual(fd, { lo: 100, hi: 300, t: 'hard' });
    });

    // ═══ 正向 ══════════════════════════════════════════════════════════════════════════
    await test('① 区间两端都在目标装置安全区间内 → 通过（扁平与 V2 嵌套两种形态），无硬违规', () => {
      for (const rec of [flat('s42t_temp', 150, 250), nested('s42t_temp', 150, 250)]) {
        const r = check(taskId, rec);
        assert.strictEqual(r.passed, true, JSON.stringify(r.violations));
        assert.deepStrictEqual(hard(r), []);
        assert.strictEqual(r.determinate, true);
      }
    });

    await test('① 大幅离开基准值但仍在安全区间内 → 通过（单步幅度 G1 已停用，改由安全区间两端承担）并写一行审计', () => {
      const before = auditCount(taskId);
      const r = check(taskId, flat('s42t_temp', 250, 290));   // 基准 181.375，量程 200：幅度 > 20%，普通任务会被 G1 拦
      assert.strictEqual(r.passed, true, JSON.stringify(r.violations));
      assert.ok(!r.violations.some(v => /单次调整幅度/.test(v.rule_description)), 'G1 不得对放大任务起效');
      assert.ok(/单步幅度规则不适用/.test(r.summary), '摘要说明 G1 不适用：' + r.summary);
      assert.strictEqual(auditCount(taskId), before + 1, '停用 G1 要留一行审计');
    });

    await test('① 表达式规则：缺基准值的记「未判定」不阻断，给出已校核 / 未判定个数；有完整字段的硬规则仍阻断', () => {
      db.prepare('DELETE FROM expression_rules').run();
      const insert = (name, ast, severity = 'hard') => db.prepare('INSERT INTO expression_rules (name,process_code,expr_json,severity,enabled) VALUES (?,?,?,?,1)').run(name, w.TO, JSON.stringify(ast), severity);
      insert('S42 温度须高于 120', { t: 'bin', op: '>', l: { t: 'field', code: 's42t_temp' }, r: { t: 'const', v: 120 } });
      insert('S42 引用任务外字段', { t: 'bin', op: '>', l: { t: 'field', code: 's42t_other' }, r: { t: 'const', v: 0 } });
      const ok = check(taskId, flat('s42t_temp', 150, 250));
      assert.strictEqual(ok.passed, true, JSON.stringify(ok.violations));
      assert.deepStrictEqual(ok.expression_rule_coverage, { evaluated: 1, unresolved: 1 });
      assert.ok(/已校核 1 项 \/ 未判定 1 项/.test(ok.summary));
      // 区间中点 105 不满足「须高于 120」→ 完整字段的硬规则照样阻断
      const bad = check(taskId, flat('s42t_temp', 101, 109));
      assert.strictEqual(bad.passed, false);
      assert.ok(bad.violations.some(v => /S42 温度须高于 120/.test(v.rule_description) && v.violation_level === 'HARD_VIOLATION'));
      // 普通任务不带这份计数
      assert.strictEqual(check(ordinary.id, flat('s42t_temp', 150, 250)).expression_rule_coverage, undefined);
      db.prepare('DELETE FROM expression_rules').run();
    });

    await test('① 放大倍数超出可信外推范围 → 每条落在字段上的建议带软警示（不阻断）；未超外推则没有', () => {
      setExtrapolated(true);
      const warned = check(taskId, flat('s42t_temp', 150, 250));
      assert.strictEqual(warned.passed, true);
      const soft = warned.violations.filter(v => v.violation_level === 'SOFT_WARNING' && /超出可信外推范围/.test(v.rule_description));
      assert.strictEqual(soft.length, 1);
      assert.ok(/37/.test(soft[0].rule_description), '警示里带放大倍数');
      setExtrapolated(false);
      assert.ok(!check(taskId, flat('s42t_temp', 150, 250)).violations.some(v => /外推/.test(v.rule_description)));
      setExtrapolated(true);
    });

    await test('① 还原后 min<max：脱敏空间有序的区间经负斜率变换后两端互换成真实空间的 [下限, 上限]，并通过；正斜率下倒置的区间不被偷偷互换', () => {
      desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(processRepository.getTaskDetail(taskId)));
      const setAffine = (a, b) => db.prepare("UPDATE task_field_mappings SET strategy_params_json=? WHERE task_id=? AND original_field_code='s42t_temp' AND strategy_type='P2_AFFINE'")
        .run(JSON.stringify({ a, b, epsilon: 0, hist_mean: 181.375, hist_std: 1, unit_type_group: 'process' }), taskId);
      const restoreRange = (loD, hiD) => desensitizationPipeline.restore(taskId, { recommendations: [nested('s42t_temp', loD, hiD)] }, 'S42');
      setAffine(-0.02, 7);   // y = -0.02x + 7：真实 [150, 250] ↔ 脱敏 [4, 2]；模型在脱敏空间给 lo<hi = [2, 4]
      const neg = restoreRange(2, 4);
      const mag = neg.restored_json.recommendations[0].suggestion_five_part.magnitude;
      assert.strictEqual(mag.suggested_range_min, 150);
      assert.strictEqual(mag.suggested_range_max, 250);
      assert.strictEqual(neg.rule_check.passed, true, JSON.stringify(neg.rule_check.violations));
      assert.ok(!hard(neg.rule_check).some(v => v.range_end === 'range'));
      setAffine(0.02, 0);    // 正斜率：模型把区间给倒了（[4, 2] → 真实 [200, 100]）——必须留给第二道规则硬拦，不能被互换成合法区间
      const inverted = restoreRange(4, 2);
      const magInv = inverted.restored_json.recommendations[0].suggestion_five_part.magnitude;
      assert.ok(magInv.suggested_range_min > magInv.suggested_range_max, '正斜率下倒置的区间保持倒置');
      assert.strictEqual(inverted.rule_check.passed, false);
      assert.ok(hard(inverted.rule_check).some(v => v.range_end === 'range'), '区间自相矛盾');
    });

    // ═══ 仍须挡住 ═══════════════════════════════════════════════════════════════════════
    await test('① 下端越界而上端合法 → 必拦（只校上端的旧写法会放过）；上端越界而下端合法 → 必拦；两端都越界 → 两端各一条', () => {
      const lowOut = check(taskId, flat('s42t_temp', 50, 250));
      assert.strictEqual(lowOut.passed, false);
      assert.deepStrictEqual(ends(lowOut), ['lower']);
      const highOut = check(taskId, nested('s42t_temp', 150, 350));
      assert.strictEqual(highOut.passed, false);
      assert.deepStrictEqual(ends(highOut), ['upper']);
      const bothOut = check(taskId, flat('s42t_temp', 400, 500));
      assert.strictEqual(bothOut.passed, false);
      assert.deepStrictEqual(ends(bothOut), ['lower', 'upper'], '下限 400 与上限 500 都高于 300：两端各记一条');
      // 下端越界的硬约束违规：违规描述指名被越过的限值
      assert.ok(lowOut.violations.some(v => v.range_end === 'lower' && v.limit_value === 100));
    });

    await test('② 点值一律拒收：只给一端、两端相等、[0,0]（在线链把缺的端补成 0）、扁平建议点了字段却没给任何范围', () => {
      const cases = [
        ['只给下限', flat('s42t_temp', 150, undefined)],
        ['只给上限', flat('s42t_temp', undefined, 250)],
        ['两端相等', flat('s42t_temp', 200, 200)],
        ['V2 嵌套两端相等', nested('s42t_temp', 200, 200)],
        ['V2 适配器补零的 [0,0]', nested('s42t_temp', 0, 0)],
        ['扁平点了字段没给范围', { field_code: 's42t_temp' }],
      ];
      for (const [label, rec] of cases) {
        const r = check(taskId, rec);
        assert.strictEqual(r.passed, false, `${label} 必须被拦：${JSON.stringify(r.violations)}`);
        assert.ok(hard(r).some(v => v.range_end === 'point'), `${label}：应记为点值硬违规（range_end=point）`);
      }
    });

    await test('③ 任务外字段 fail-closed：编造的字段、目标级独有但没进任务的字段（需人工设定的那类）都被拦', () => {
      for (const code of ['s42t_made_up', 's42t_other', 's42t_flow_not_here']) {
        const r = check(taskId, flat(code, 20, 40));
        assert.strictEqual(r.passed, false, code);
        assert.ok(hard(r).some(v => v.range_end === 'field'), `${code} 应按任务外字段硬违规拦下`);
      }
    });

    await test('④ 还原时被夹到安全边界的建议不得当合规呈现（[90, 310] 夹成 [100, 300]）', () => {
      desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(processRepository.getTaskDetail(taskId)));
      db.prepare("UPDATE task_field_mappings SET strategy_params_json=? WHERE task_id=? AND original_field_code='s42t_temp' AND strategy_type='P2_AFFINE'")
        .run(JSON.stringify({ a: 0.02, b: 0, epsilon: 0, hist_mean: 181.375, hist_std: 1, unit_type_group: 'process' }), taskId);
      const r = desensitizationPipeline.restore(taskId, { recommendations: [nested('s42t_temp', 1.8, 6.2)] }, 'S42');   // 真实 [90, 310]
      assert.strictEqual(r.rule_check.passed, false);
      assert.ok(hard(r.rule_check).some(v => v.range_end === 'clamped'));
    });

    await test('⑤ G1 停用不外溢：同一建议放在普通孪生任务上，单步幅度照拦；点值与裸字段建议不被当违规；无外推警示、无审计行', () => {
      const big = check(ordinary.id, flat('s42t_temp', 250, 290));
      assert.strictEqual(big.passed, false, '普通任务上 G1 必须照拦');
      assert.ok(big.violations.some(v => /单次调整幅度/.test(v.rule_description) && v.violation_level === 'HARD_VIOLATION'));
      assert.ok(!/单步幅度规则不适用/.test(big.summary));
      assert.strictEqual(auditCount(ordinary.id), 0, '普通任务不写停用审计');
      const point = check(ordinary.id, flat('s42t_temp', 190, 190));
      assert.ok(!point.violations.some(v => v.range_end === 'point'), '普通任务的点值不属放大模式的拒收范围');
      const bare = check(ordinary.id, { field_code: 's42t_temp' });
      assert.deepStrictEqual(bare.violations.filter(v => v.range_end === 'point'), []);
      assert.ok(!check(ordinary.id, flat('s42t_temp', 190, 195)).violations.some(v => /外推/.test(v.rule_description)));
      // 两端校验是全类型的（H5）：普通任务下端越界同样被拦——放大模式没有"独占"这份严格
      assert.deepStrictEqual(ends(check(ordinary.id, flat('s42t_temp', 50, 200))).filter(Boolean), ['lower']);
    });

    await test('⑥ 模式由任务类型自己判定，不靠调用方传参：规则引擎源码里没有 scaleup 选项参数；判据用共享的单一来源', () => {
      const src = fs.readFileSync(path.join(root, 'src/services/rule-engine-service.ts'), 'utf8');
      assert.match(src, /import \{ isScaleupDeductionTask \} from '\.\.\/shared\/scaleup-deduction-exclusion'/);
      assert.match(src, /checkRestoredRecommendations\(taskId: number, restoredResult: \{ recommendations\?: unknown\[\] \}\): RuleCheckResult/, '签名不带模式参数');
      assert.match(src, /const scaleup = isScaleupDeductionTask\(getDatabase\(\), taskId\)/);
    });
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2b 放大推演第二道安全规则：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
