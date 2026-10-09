'use strict';

/**
 * V6.8 H17：第二道规则（checkRestoredRecommendations）读取字段 / 设备 / 工段 / 区域作用域的约束规则（constraint_rules）。
 *
 * 缺陷（H15 实证，P0）：第二道只读字段字典安全范围、表达式规则与全局元规则，不读按作用域落到字段 / 设备的约束规则。
 * 夹具：字典 [300,700]、block 规则 [500,540]，大模型建议 [550,560] 第二道 passed=true——出境建议的最后一道硬门放行了越界建议。
 * 修：第二道与约束编译器共用 classifyScopedRule（同一套作用域解析与硬 / 软口径），硬规则对建议区间两端各自校验，
 * 软规则只警示，无法自动校核的规则计「未判定」且不静默算通过。
 *
 * 编号 ①–⑨ 与 docs/V6.8/取证/运行产物/H17-20261009/ 的变异反例一一对应。
 *   ① 夹具：[550,560] 第二道拦截并指名规则（人话名，不露规则编码）
 *   ② 两端：下端越界、上端越界各拦一次；端点含在内；区间合规放行
 *   ③ 软规则（warn）：越界只警示，不阻断
 *   ④ 设备作用域（按位号 / 按节点 id）落到关联参数；他艺字段、停用规则、无关工段不参与
 *   ⑤ 不可编译规则：计「未判定」并披露，不静默算通过；绑定到建议字段的另给警示；已校核数同步
 *   ⑥ 硬规则的上下界 / 表达式本身无效：与编译器一样 fail-closed
 *   ⑦ 放大推演任务同样生效
 *   ⑧ 与编译集（evaluateCandidate）逐值对拍：同一建议两处判定一致
 *   ⑨ 接线：链尾 + npm 脚本长度上限
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const P = 'h17_proc';
const P2 = 'h17_proc_bad';
const F = {
  rot: 'h17_riser_temp', regen: 'h17_regen_temp', cat: 'h17_cat_ratio', sulfur: 'h17_sulfur',
  unitLinked: 'h17_unit_linked', unitById: 'h17_unit_byid', nb: 'h17_no_bounds', free: 'h17_free_param', bad: 'h17_bad_rule_field',
};
const RANGE = { [F.rot]: [300, 700], [F.regen]: [600, 800], [F.cat]: [0, 20], [F.sulfur]: [0, 50], [F.unitLinked]: [0, 100], [F.unitById]: [0, 100], [F.nb]: [0, 100], [F.free]: [0, 100] };

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h17-'));
  try {
    const database = require(dist('main', 'database'));
    app.setPath('userData', dir);
    database.initDatabase(path.join(dir, 'h17.db'));
    const db = database.getDatabase();
    db.pragma('foreign_keys = OFF');
    const { ruleEngineService } = require(dist('services', 'rule-engine-service'));
    const { ConstraintCompilerService } = require(dist('services', 'constraint-compiler-service'));
    const compiler = new ConstraintCompilerService();

    // 隔离：种子里的约束规则 / 表达式规则全部停用，只留本门夹具；单步幅度 G1 同时关闭（不是本任务范围）。
    db.prepare('UPDATE constraint_rules SET enabled = 0').run();
    db.prepare('UPDATE expression_rules SET enabled = 0').run();

    const addField = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code, safe_range_min, safe_range_max, constraint_type, variable_role, decision_role)
      VALUES (?, ?, 'C', ?, ?, ?, 'hard', 'MV', 'MV')`);
    const names = { [F.rot]: '提升管出口温度', [F.regen]: '再生器密相温度', [F.cat]: '剂油比', [F.sulfur]: '汽油硫含量', [F.unitLinked]: '一号再生器温度', [F.unitById]: '二号再生器温度', [F.nb]: '无上下界参数', [F.free]: '无规则参数' };
    for (const [code, [lo, hi]] of Object.entries(RANGE)) addField.run(code, names[code], P, lo, hi);
    addField.run(F.bad, '坏规则参数', P2, 0, 100);
    const addNode = db.prepare("INSERT INTO cp_graph_nodes (node_id, display_name, node_code, linked_field_code, parent_stage_code, parent_area_code, is_active, process_code) VALUES (?,?,?,?,?,?,1,?)");
    addNode.run('h17-n-r201', '一号再生器', 'H17-R-201', F.unitLinked, 'H17-STG-REGEN', 'H17-AREA', P);
    addNode.run('h17-n-r202', '二号再生器', 'H17-R-202', F.unitById, 'H17-STG-REGEN', 'H17-AREA', P);
    addNode.run('h17-n-r101', '提升管', 'H17-R-101', null, 'H17-STG-RISER', 'H17-AREA', P);

    const addRule = db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, enabled)
      VALUES (?,?,?,?,?,?,?,?, 'medium', ?, ?)`);
    const rule = (code, name, type, scopeType, scopeCode, trigger, lo, hi, action, enabled = 1) => addRule.run(code, name, type, scopeType, scopeCode, trigger, lo, hi, action, enabled);
    rule('H17-RC-ROT', '提升管出口温度安全边界', 'safety_boundary', 'metric', F.rot, `${F.rot} < 500 OR ${F.rot} > 540`, 500, 540, 'block');
    rule('H17-RC-REGEN', '再生器密相温度窄带', 'safety_boundary', 'metric', F.regen, 'x', 680, 720, 'critical');
    rule('H17-RC-CAT', '剂油比提示范围', 'parameter_limit', 'metric', F.cat, 'x', 5, 9, 'warn');
    rule('H17-RC-SULFUR', '汽油硫含量提示上限', 'emission_constraint', 'metric', F.sulfur, 'x', null, 30, 'notify');
    rule('H17-RC-UNIT-CODE', '一号再生器温度限值', 'parameter_limit', 'unit', 'H17-R-201', '一号再生器温度限值', 10, 90, 'block');
    rule('H17-RC-UNIT-ID', '二号再生器温度上限', 'parameter_limit', 'unit', 'h17-n-r202', '二号再生器温度限值', null, 80, 'block');
    rule('H17-RC-FORBID', '提升管出口温度禁调', 'forbidden_adjustment', 'unit', 'H17-R-101', '禁止在无安全确认下单次调整超过 ±10', -10, 10, 'block');
    rule('H17-RC-STAGE', '再生工段负荷', 'equipment_load', 'stage', 'H17-STG-REGEN', '再生器烧焦负荷不超过上限', null, 110, 'warn');
    rule('H17-RC-AREA', '反应区偏差', 'deviation_control', 'area', 'H17-AREA', '反应区偏差提示', null, 5, 'warn');
    rule('H17-RC-NOBOUND', '无界软规则', 'safety_boundary', 'metric', F.nb, '描述性文本触发', null, null, 'warn');
    rule('H17-RC-NOWHERE', '无关工段负荷', 'equipment_load', 'stage', 'H17-STG-NOWHERE', 'x', null, 110, 'warn');
    rule('H17-RC-OTHER', '他艺字段规则', 'safety_boundary', 'metric', 'h17_other_proc_field', 'x', null, 1, 'block');
    rule('H17-RC-DISABLED', '停用的剂油比规则', 'safety_boundary', 'metric', F.cat, 'x', 7, 8, 'block', 0);
    rule('H17-RC-BAD-BOUND', '坏上下界规则', 'safety_boundary', 'metric', F.bad, 'x', 90, 10, 'block');
    rule('H17-RC-NOACT', '命中动作缺失的规则', 'safety_boundary', 'metric', F.free, 'x', 20, 80, '');
    rule('H17-RC-GLOBAL', '全局调整幅度', 'forbidden_adjustment', 'global', '*', '任一参数单次调整幅度 > 20% 须确认', null, 20, 'block', 1);

    let seq = 0;
    function makeTask(processCode, fields, taskType = 'current_optimization') {
      seq++;
      const task = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code)
        VALUES(?,?,?,'manual','H17','normal','h17',?)`).run(`H17-T${seq}`, `H17 任务 ${seq}`, taskType, processCode).lastInsertRowid;
      const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)').run(task, `h17a${seq}`, 'H17区').lastInsertRowid;
      const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)').run(task, area, `h17s${seq}`, 'H17阶段').lastInsertRowid;
      const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 1)').run(task, stage, `h17u${seq}`, 'H17单元', 'reactor').lastInsertRowid;
      const add = db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?, ?, ?, ?, ?, ?, 1)');
      for (const code of fields) add.run(task, stage, unit, code, names[code] || code, 50);
      return Number(task);
    }
    const ALL_FIELDS = Object.keys(RANGE);
    const taskId = makeTask(P, ALL_FIELDS);
    const check = (rec, id = taskId) => ruleEngineService.checkRestoredRecommendations(id, { recommendations: Array.isArray(rec) ? rec : [rec] });
    const rangeRec = (code, lo, hi) => ({ field_code: code, suggested_range_min: lo, suggested_range_max: hi });
    const hard = res => res.violations.filter(v => v.violation_level === 'HARD_VIOLATION');
    const soft = res => res.violations.filter(v => v.violation_level === 'SOFT_WARNING');
    const set = compiler.compileForProcess(P, { operation: 'INSPECT' }, db);

    await test('① 夹具：字典 [300,700]、block 规则 [500,540]，建议 [550,560] 第二道拦截并指名规则（修前 passed=true）', () => {
      const res = check(rangeRec(F.rot, 550, 560));
      assert.strictEqual(res.passed, false, '越过 block 规则必须拦');
      const hit = hard(res).filter(v => v.field_code === F.rot);
      assert.ok(hit.length >= 1, JSON.stringify(res.violations));
      assert.ok(hit.every(v => v.rule_description.includes('提升管出口温度安全边界')), '违规指名规则的人话名：' + JSON.stringify(hit));
      for (const v of res.violations) assert.ok(!v.rule_description.includes('H17-RC-'), '不得露出规则内部编码：' + v.rule_description);
      // 550 与 560 两端都高于上限 540：两端各记一条（range_end 标的是区间的哪一端，不是越过哪一侧）。
      assert.ok(hit.some(v => v.range_end === 'lower' && v.actual_value === 550 && v.limit_value === 540), JSON.stringify(hit));
      assert.ok(hit.some(v => v.range_end === 'upper' && v.actual_value === 560 && v.limit_value === 540), JSON.stringify(hit));
      assert.strictEqual(compiler.evaluateCandidate(set, { [F.rot]: 560 }).passed, false, '编译集同样拦');
    });

    await test('② 两端：下端越界、上端越界各拦一次；端点含在内；区间合规放行', () => {
      const lowSide = check(rangeRec(F.rot, 490, 520));
      assert.strictEqual(lowSide.passed, false); assert.ok(hard(lowSide).some(v => v.range_end === 'lower' && v.actual_value === 490 && v.limit_value === 500), JSON.stringify(lowSide.violations));
      assert.ok(!hard(lowSide).some(v => v.range_end === 'upper'), '上端 520 合规');
      const highSide = check(rangeRec(F.rot, 520, 560));
      assert.strictEqual(highSide.passed, false); assert.ok(hard(highSide).some(v => v.range_end === 'upper' && v.actual_value === 560), JSON.stringify(highSide.violations));
      assert.ok(!hard(highSide).some(v => v.range_end === 'lower'), '下端 520 合规');
      const edge = check(rangeRec(F.rot, 500, 540));
      assert.strictEqual(edge.passed, true, '端点 500 / 540 含在内：' + JSON.stringify(edge.violations));
      assert.strictEqual(check(rangeRec(F.rot, 510, 530)).passed, true);
      // 单端建议：只给上端越界值也拦；只给下端合规值放行。
      assert.strictEqual(check({ field_code: F.rot, suggested_range_max: 560 }).passed, false);
      assert.strictEqual(check({ field_code: F.rot, suggested_range_min: 510 }).passed, true);
      // 命中动作缺失（空串）按硬规则 fail-closed，与编译器同口径。
      const noAct = check(rangeRec(F.free, 10, 50));
      assert.strictEqual(noAct.passed, false, JSON.stringify(noAct.violations)); assert.ok(hard(noAct).some(v => v.range_end === 'lower' && v.rule_description.includes('命中动作缺失的规则')));
      assert.strictEqual(check(rangeRec(F.free, 30, 70)).passed, true);
      // critical 与 block 同为硬规则。
      assert.strictEqual(check(rangeRec(F.regen, 650, 700)).passed, false, 'critical 规则 [680,720]：下端 650 越界');
      assert.strictEqual(check(rangeRec(F.regen, 690, 710)).passed, true);
    });

    await test('③ 软规则（warn / notify）：越界只警示，不阻断', () => {
      const cat = check(rangeRec(F.cat, 12, 15));
      assert.strictEqual(cat.passed, true, 'warn 规则不阻断：' + JSON.stringify(cat.violations));
      assert.strictEqual(hard(cat).length, 0);
      assert.ok(soft(cat).some(v => v.field_code === F.cat && v.rule_description.includes('剂油比提示范围') && v.range_end === 'upper'), JSON.stringify(cat.violations));
      const sulfur = check(rangeRec(F.sulfur, 20, 40));
      assert.strictEqual(sulfur.passed, true, 'notify 规则不阻断');
      assert.ok(soft(sulfur).some(v => v.field_code === F.sulfur && v.rule_description.includes('汽油硫含量提示上限')));
      assert.strictEqual(check(rangeRec(F.cat, 6, 8)).violations.filter(v => v.rule_description.includes('剂油比提示范围')).length, 0, '范围内无警示');
    });

    await test('④ 设备作用域（按位号 / 按节点 id）落到关联参数；他艺字段 / 停用规则 / 无关工段不参与', () => {
      const unitCode = check(rangeRec(F.unitLinked, 5, 50));
      assert.strictEqual(unitCode.passed, false); assert.ok(hard(unitCode).some(v => v.range_end === 'lower' && v.rule_description.includes('一号再生器温度限值')), JSON.stringify(unitCode.violations));
      const unitId = check(rangeRec(F.unitById, 10, 90));
      assert.strictEqual(unitId.passed, false); assert.ok(hard(unitId).some(v => v.range_end === 'upper' && v.actual_value === 90 && v.rule_description.includes('二号再生器温度上限')), JSON.stringify(unitId.violations));
      assert.strictEqual(check(rangeRec(F.unitLinked, 20, 80)).passed, true);
      // 停用的 [7,8] block 规则不参与：剂油比 12 不被硬拦。
      assert.strictEqual(check(rangeRec(F.cat, 12, 12)).passed, true);
      // 只受字典约束的参数（本门另给 F.free 配了动作缺失规则，这里取其合规区间）。
      assert.strictEqual(check(rangeRec(F.free, 30, 70)).passed, true);
      const all = check(rangeRec(F.free, 30, 70));
      const text = JSON.stringify(all);
      for (const name of ['他艺字段规则', '停用的剂油比规则', '无关工段负荷']) assert.ok(!text.includes(name), `${name} 不应出现`);
    });

    await test('⑤ 不可编译规则计「未判定」并披露，不静默算通过；绑定到建议字段的另给警示；已校核数同步', () => {
      const res = check(rangeRec(F.rot, 510, 530));
      assert.strictEqual(res.passed, true, '合规建议仍放行');
      const cov = res.scoped_rule_coverage;
      assert.ok(cov, '结果带约束规则覆盖');
      assert.strictEqual(cov.evaluated, 1, '本次建议只涉及 ROT 一条可校核规则：' + JSON.stringify(cov));
      for (const name of ['提升管出口温度禁调', '再生工段负荷', '反应区偏差', '无界软规则']) assert.ok(cov.unresolved_rule_names.includes(name), `${name} 应计未判定：` + JSON.stringify(cov));
      assert.strictEqual(cov.unresolved, 4, JSON.stringify(cov));
      assert.ok(res.summary.includes('未判定 4 项') && res.summary.includes('已校核 1 项'), res.summary);
      assert.ok(res.summary.includes('未判定项不计为通过'), res.summary);
      assert.ok(!res.summary.includes('H17-RC-'), '摘要不露规则编码');
      // 绑定到建议字段的不可编译规则：另给一条软警示，指名规则。
      const nb = check(rangeRec(F.nb, 10, 20));
      assert.strictEqual(nb.passed, true);
      assert.ok(soft(nb).some(v => v.field_code === F.nb && v.rule_description.includes('无界软规则') && v.rule_description.includes('无法自动校核')), JSON.stringify(nb.violations));
      // 不可编译规则不改写别的字段的判定：禁调规则的 ±10 不是取值边界。
      assert.strictEqual(check(rangeRec(F.unitLinked, 20, 30)).passed, true);
      // 全局元规则不进这一组（由规则引擎的元规则另行评估）。
      assert.ok(!cov.unresolved_rule_names.includes('全局调整幅度'));
    });

    await test('⑥ 硬规则的上下界无效：与编译器一样 fail-closed（编译集阻断，第二道不放行）', () => {
      const task2 = makeTask(P2, [F.bad]);
      const res = check(rangeRec(F.bad, 40, 60), task2);
      assert.strictEqual(res.passed, false, JSON.stringify(res.violations));
      assert.ok(hard(res).some(v => v.rule_description.includes('坏上下界规则') && v.rule_description.includes('上下界无效')), JSON.stringify(res.violations));
      const set2 = compiler.compileForProcess(P2, { operation: 'INSPECT' }, db);
      assert.strictEqual(set2.status, 'BLOCKED'); assert.strictEqual(compiler.evaluateCandidate(set2, { [F.bad]: 50 }).passed, false);
      assert.ok(res.scoped_rule_coverage.unresolved >= 1);
    });

    await test('⑦ 放大推演任务同样生效（停用单步幅度不影响本条）', () => {
      const scaleTask = makeTask(P, ALL_FIELDS, 'scale_up_deduction');
      const res = check(rangeRec(F.rot, 550, 560), scaleTask);
      assert.strictEqual(res.passed, false);
      assert.ok(hard(res).some(v => v.field_code === F.rot && v.rule_description.includes('提升管出口温度安全边界')), JSON.stringify(res.violations));
      assert.ok(res.summary.includes('单步幅度规则不适用'), '放大模式仍停用单步幅度：' + res.summary);
      assert.strictEqual(check(rangeRec(F.rot, 510, 530), scaleTask).passed, true, '放大任务合规区间放行');
      const low = check(rangeRec(F.rot, 490, 520), scaleTask);
      assert.strictEqual(low.passed, false); assert.ok(hard(low).some(v => v.range_end === 'lower'));
      const soft1 = check(rangeRec(F.cat, 12, 15), scaleTask);
      assert.strictEqual(soft1.passed, true); assert.ok(soft(soft1).some(v => v.rule_description.includes('剂油比提示范围')));
    });

    await test('⑧ 与编译集（evaluateCandidate）逐值对拍：同一建议两处判定一致', () => {
      const grid = {
        [F.rot]: [299, 300, 450, 499, 499.999, 500, 520, 540, 540.001, 541, 560, 699, 700, 701],
        [F.regen]: [599, 600, 679, 680, 700, 720, 721, 799, 800, 801],
        [F.cat]: [-1, 0, 4, 5, 9, 12, 20, 21],
        [F.unitLinked]: [-1, 0, 9, 10, 50, 90, 91, 100, 101],
        [F.unitById]: [-1, 0, 50, 80, 80.5, 100, 101],
        [F.sulfur]: [0, 20, 30, 40, 50, 51],
        [F.free]: [-1, 0, 19, 20, 50, 80, 81, 100, 101],
      };
      let compared = 0; let blockedCount = 0;
      for (const [code, values] of Object.entries(grid)) {
        for (const v of values) {
          const res = check(rangeRec(code, v, v));
          const compiled = compiler.evaluateCandidate(set, { [code]: v }, { currentValues: { [code]: v } });
          const compiledBlocks = compiled.reasons.includes(`OUT_OF_BOUNDS:${code}`);
          const gateBlocks = !res.passed;
          assert.strictEqual(gateBlocks, compiledBlocks, `${code}=${v}：第二道 ${gateBlocks ? '拦' : '放'} ≠ 编译集 ${compiledBlocks ? '拦' : '放'}`);
          compared++; if (gateBlocks) blockedCount++;
        }
      }
      assert.ok(compared >= 50 && blockedCount > 10 && blockedCount < compared, `对拍样本应既有拦也有放：${blockedCount}/${compared}`);
      // 区间两端：任一端越界即拦，与编译集「任一端越界」一致。
      for (const [lo, hi] of [[490, 520], [520, 560], [510, 530], [490, 560]]) {
        const res = check(rangeRec(F.rot, lo, hi));
        const either = [lo, hi].some(v => compiler.evaluateCandidate(set, { [F.rot]: v }).reasons.includes(`OUT_OF_BOUNDS:${F.rot}`));
        assert.strictEqual(!res.passed, either, `区间 [${lo},${hi}]`);
      }
    });

    await test('⑨ 接线：新门接在 test:quality-gates-v68 链内；任一 npm 脚本不超过 8000 字符', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      assert.ok(pkg.scripts['test:v68-h17-second-rule-scoped-constraints'], '缺少单独脚本');
      const chain = pkg.scripts['test:quality-gates-v68'];
      assert.ok(chain.includes('npm run test:v68-h17-second-rule-scoped-constraints'), '新门必须接在 test:quality-gates-v68 链内（S6-2 起链尾是 S6-2 门）');
      for (const [name, body] of Object.entries(pkg.scripts)) assert.ok(String(body).length <= 8000, `${name} 超过 8000 字符`);
    });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
  console.log(failed === 0 ? `\nV6.8 H17 第二道规则读取作用域约束规则：${total} 项全部通过` : `\nV6.8 H17：${failed}/${total} 项失败`);
  app.exit(failed === 0 ? 0 : 1);
}).catch(error => { console.error(error); app.exit(1); });
