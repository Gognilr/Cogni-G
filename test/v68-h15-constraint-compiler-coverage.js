'use strict';

/**
 * V6.8 H15：约束编译器按作用域真实语义收录约束规则（constraint_rules）。
 *
 * 缺陷（S6-1 实现时发现）：compileForProcess 只收「作用域编码为空或等于工艺编码」的规则，而真实规则的
 * 作用域是 metric（字段码）/ unit（设备位号）/ stage / area / global('*') —— 几乎全部约束规则不进统一约束集。
 * 决策流水线的候选准入（evaluateCandidate）只认编译集：字段作用域里比字段字典更窄的 block 规则从未生效，
 * 候选建议越过这类规则仍被放行。
 *
 * 编号 ①–⑩ 与 docs/V6.8/取证/运行产物/H15-20261009/ 的变异反例一一对应。
 *   ① 收录：各作用域、各类型的真实形态规则进入编译集，来源可追溯
 *   ② 判定一致：编译集对硬规则的判定与「原表直读」口径（production-evidence-gate 同口径）逐值一致，软规则只提示
 *   ③ 越界放行实证并修复：block 规则比字段字典更窄时，候选越过规则必须被拦；边界值含端点
 *   ④ 全局元规则：收录且标明由规则引擎执行，阈值不被当作字段取值边界
 *   ⑤ 不可编译不静默：带原因收录 + 警告 + 集合降级；写成 AST 却校验不过的硬规则整体阻断
 *   ⑥ 冲突 fail-closed：硬规则与既有边界无交集 → 集合阻断
 *   ⑦ 作用域隔离：他艺字段 / 停用 / 无关工段不收；设备按位号与节点 id 都能定位
 *   ⑧ 确定性：规则顺序不影响哈希
 *   ⑨ 真实库读取路径与 compile(input) 一致；真实种子库逐工艺逐条核对；第二道规则对照（H17 起断言：第二道也拦）
 *   ⑩ 接线：链尾 + npm 脚本长度上限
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

const P = 'h15_proc';
const field = (code, lo, hi, extra = {}) => ({
  field_code: code, process_code: P, field_category: 'process', data_type: 'number', unit: 'u', dimension: 'dim',
  safe_range_min: lo, safe_range_max: hi, constraint_type: 'soft', ...extra,
});
const FIELDS = [
  field('fcc_riser_outlet_temp', 300, 700, { variable_role: 'MV', unit: 'C', dimension: 'temperature' }),
  field('fcc_regen_dense_temp', 600, 800, { variable_role: 'MV', unit: 'C', dimension: 'temperature' }),
  field('fcc_cat_to_oil', 0, 20, { variable_role: 'MV', unit: 'ratio', dimension: 'dimensionless' }),
  field('fcc_prod_gasoline_sulfur', 0, 50, { variable_role: 'CV' }),
  field('fcc_unit_linked', 0, 100, { variable_role: 'MV' }),
  field('fcc_unit_byid', 0, 100, { variable_role: 'MV' }),
];
const NODES = [
  { node_id: 'n-r201', node_code: 'R-201', linked_field_code: 'fcc_unit_linked', parent_stage_code: 'FCC-RXN-REGEN', parent_area_code: 'FCC-RXN', process_code: P },
  { node_id: 'n-r202', node_code: 'R-202', linked_field_code: 'fcc_unit_byid', parent_stage_code: 'FCC-RXN-REGEN', parent_area_code: 'FCC-RXN', process_code: P },
  { node_id: 'fcc-r101', node_code: 'R-101', linked_field_code: null, parent_stage_code: 'FCC-RXN-RISER', parent_area_code: 'FCC-RXN', process_code: P },
];
let nextId = 100;
const rule = (rule_code, rule_type, scope_type, scope_code, trigger, lower, upper, hit_action, extra = {}) => ({
  id: ++nextId, rule_code, rule_name: `规则 ${rule_code}`, rule_type, target_scope_type: scope_type, target_scope_code: scope_code,
  trigger_expression: trigger, lower_bound: lower, upper_bound: upper, priority_level: 'medium', hit_action, enabled: 1, ...extra,
});
// 真实种子库里的形态：字段作用域的文本触发、unit / stage / area 作用域、global('*') 元规则、停用行、他艺字段。
const RULES = [
  rule('R-ROT', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', 'fcc_riser_outlet_temp < 500 OR fcc_riser_outlet_temp > 540', 500, 540, 'block'),
  rule('R-REGEN', 'safety_boundary', 'metric', 'fcc_regen_dense_temp', 'fcc_regen_dense_temp < 680 OR fcc_regen_dense_temp > 720', 680, 720, 'block'),
  rule('R-CAT', 'parameter_limit', 'metric', 'fcc_cat_to_oil', 'fcc_cat_to_oil < 5 OR fcc_cat_to_oil > 9', 5, 9, 'warn'),
  rule('R-SULFUR', 'emission_constraint', 'metric', 'fcc_prod_gasoline_sulfur', 'fcc_prod_gasoline_sulfur > 50', null, 50, 'warn'),
  rule('R-UNIT-CODE', 'parameter_limit', 'unit', 'R-201', '一号再生器温度限值', 10, 90, 'block'),
  rule('R-UNIT-ID', 'parameter_limit', 'unit', 'n-r202', '二号再生器温度限值', null, 80, 'block'),
  rule('R-FORBID', 'forbidden_adjustment', 'unit', 'R-101', '禁止在无安全确认流程下单次调整提升管出口温度设定值超过 ±10℃', -10, 10, 'block'),
  rule('R-STAGE', 'equipment_load', 'stage', 'FCC-RXN-REGEN', '再生器烧焦负荷不超过设计取热/烧焦能力上限', null, 110, 'warn'),
  rule('R-AREA', 'deviation_control', 'area', 'FCC-RXN', '反应区偏差提示', null, 5, 'warn'),
  rule('R-STAGE-NOPE', 'equipment_load', 'stage', 'STG-NOWHERE', '无关工段', null, 110, 'warn'),
  rule('R-OTHER', 'safety_boundary', 'metric', 'other_proc_temp', 'other_proc_temp > 1', null, 1, 'block'),
  rule('R-DISABLED', 'safety_boundary', 'metric', 'fcc_cat_to_oil', 'x', 7, 8, 'block', { enabled: 0 }),
  rule('GLOBAL-STEP-CHANGE', 'forbidden_adjustment', 'global', '*', '任一参数单次设定值调整幅度 > 其量程的 20% 须经安全确认', null, 20, 'block'),
  rule('GLOBAL-SP-DEVIATION', 'deviation_control', 'global', '*', '实际值偏离设定值 > 量程的 15% 提示控制回路异常', null, 15, 'warn'),
  rule('GLOBAL-PHYSICAL-SANITY', 'physical_sanity', 'global', '*', '百分比类指标须 0–100', null, null, 'block'),
];
const baseInput = (over = {}) => ({ process_code: P, operation: 'INSPECT', fields: FIELDS, graph_nodes: NODES, constraint_rules: RULES, ...over });
const ruleItems = (set, code) => set.constraints.filter(c => c.source.source_type === 'constraint_rules' && c.metadata.rule_code === code);

// 「原表直读」口径（与 production-evidence-gate 对 metric 规则的读取同一判据）：block 规则，值低于下限或高于上限即违规，端点含。
function oracleBlocks(rows, fieldCode, value) {
  return rows.filter(r => r.enabled === 1 && r.target_scope_type === 'metric' && r.target_scope_code === fieldCode && String(r.hit_action).toLowerCase() === 'block')
    .some(r => (r.lower_bound != null && value < r.lower_bound) || (r.upper_bound != null && value > r.upper_bound));
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h15-'));
  try {
    const { ConstraintCompilerService } = require(dist('services', 'constraint-compiler-service'));
    const compiler = new ConstraintCompilerService();

    await test('① 收录：字段 / 设备 / 工段 / 区域 / 全局作用域的真实形态规则（文本触发）都进入编译集，来源可追溯', () => {
      const set = compiler.compile(baseInput());
      const expected = ['R-ROT', 'R-REGEN', 'R-CAT', 'R-SULFUR', 'R-UNIT-CODE', 'R-UNIT-ID', 'R-FORBID', 'R-STAGE', 'R-AREA', 'GLOBAL-STEP-CHANGE', 'GLOBAL-SP-DEVIATION', 'GLOBAL-PHYSICAL-SANITY'];
      for (const code of expected) assert.ok(ruleItems(set, code).length >= 1, `${code} 没有进入编译集`);
      const rot = ruleItems(set, 'R-ROT')[0];
      assert.strictEqual(rot.operator, 'between'); assert.strictEqual(rot.lower, 500); assert.strictEqual(rot.upper, 540);
      assert.strictEqual(rot.hard, true, 'block 规则是硬约束'); assert.deepStrictEqual(rot.scope.field_codes, ['fcc_riser_outlet_temp']);
      assert.strictEqual(rot.metadata.trigger_form, 'text');
      const sulfur = ruleItems(set, 'R-SULFUR')[0];
      assert.strictEqual(sulfur.operator, 'max'); assert.strictEqual(sulfur.hard, false, 'warn 规则是提示，不是硬约束');
      const unitCode = ruleItems(set, 'R-UNIT-CODE')[0];
      assert.deepStrictEqual(unitCode.scope.field_codes, ['fcc_unit_linked'], '设备规则落到设备关联的参数');
      assert.strictEqual(unitCode.source.source_type, 'constraint_rules'); assert.strictEqual(unitCode.source.source_id, String(RULES.find(r => r.rule_code === 'R-UNIT-CODE').id));
    });

    await test('② 判定一致：硬规则的编译判定与原表直读口径逐值一致（含端点）；软规则只提示不拦', () => {
      const set = compiler.compile(baseInput());
      const rows = RULES;
      const blocked = (fieldCode, value) => compiler.evaluateCandidate(set, { [fieldCode]: value }, { currentValues: { [fieldCode]: value } }).reasons.includes(`OUT_OF_BOUNDS:${fieldCode}`);
      const grid = [299, 300, 450, 499, 499.999, 500, 520, 540, 540.001, 541, 560, 699, 700, 701];
      for (const v of grid) {
        for (const fieldCode of ['fcc_riser_outlet_temp', 'fcc_regen_dense_temp']) {
          const dictOnly = !(v >= (fieldCode === 'fcc_riser_outlet_temp' ? 300 : 600) && v <= (fieldCode === 'fcc_riser_outlet_temp' ? 700 : 800));
          const expectBlocked = dictOnly || oracleBlocks(rows, fieldCode, v);
          assert.strictEqual(blocked(fieldCode, v), expectBlocked, `${fieldCode}=${v}：编译判定 ${blocked(fieldCode, v)} ≠ 原表直读 ${expectBlocked}`);
        }
      }
      // 软规则（warn）：超出 5–9 但在字典 0–20 内 → 不拦。
      assert.strictEqual(blocked('fcc_cat_to_oil', 12), false, 'warn 规则不应拦截');
      assert.deepStrictEqual(set.adapters.gpbo.bounds.fcc_cat_to_oil, [0, 20], '软规则不收窄边界');
      assert.deepStrictEqual(set.adapters.gpbo.bounds.fcc_unit_linked, [10, 90], '设备关联参数的 block 规则收窄边界');
      assert.deepStrictEqual(set.adapters.gpbo.bounds.fcc_unit_byid, [0, 80], '按节点 id 定位的设备规则单端收窄');
    });

    await test('③ 越界放行实证并修复：block 规则比字段字典更窄时，候选越过规则被拦（修前被放行）', () => {
      const set = compiler.compile(baseInput());
      const over = compiler.evaluateCandidate(set, { fcc_riser_outlet_temp: 560 });
      assert.strictEqual(over.passed, false, '560 在字典 [300,700] 内但越过 block 规则 [500,540]，必须拦');
      assert.ok(over.reasons.includes('OUT_OF_BOUNDS:fcc_riser_outlet_temp'), JSON.stringify(over.reasons));
      const ok = compiler.evaluateCandidate(set, { fcc_riser_outlet_temp: 520 });
      assert.strictEqual(ok.passed, true, JSON.stringify(ok.reasons));
      assert.deepStrictEqual(set.adapters.gpbo.bounds.fcc_riser_outlet_temp, [500, 540], '优化器边界同步收窄');
      assert.deepStrictEqual(set.adapters.what_if.bounds.fcc_riser_outlet_temp, [500, 540]);
      assert.deepStrictEqual(set.adapters.reverse_inference.feature_bounds.fcc_riser_outlet_temp, [500, 540]);
      for (const edge of [500, 540]) assert.strictEqual(compiler.evaluateCandidate(set, { fcc_riser_outlet_temp: edge }).passed, true, `端点 ${edge} 含在内`);
      // 没有规则时的对照：同一候选 560 在纯字典集合里被放行（说明门不是靠别的东西拦的）。
      const without = compiler.compile(baseInput({ constraint_rules: [] }));
      assert.strictEqual(compiler.evaluateCandidate(without, { fcc_riser_outlet_temp: 560 }).passed, true);
    });

    await test('④ 全局元规则：收录并标明由规则引擎执行；阈值（百分比等）不被当作字段取值边界', () => {
      const set = compiler.compile(baseInput());
      for (const code of ['GLOBAL-STEP-CHANGE', 'GLOBAL-SP-DEVIATION', 'GLOBAL-PHYSICAL-SANITY']) {
        const items = ruleItems(set, code);
        assert.strictEqual(items.length, 1, code);
        assert.strictEqual(items[0].metadata.enforced_by, 'RULE_ENGINE_META'); assert.deepStrictEqual(items[0].scope.field_codes, []);
        assert.strictEqual(items[0].status, 'READY'); assert.strictEqual(items[0].reason, null);
      }
      assert.strictEqual(ruleItems(set, 'GLOBAL-STEP-CHANGE')[0].hard, true); assert.strictEqual(ruleItems(set, 'GLOBAL-STEP-CHANGE')[0].metadata.threshold_upper, 20);
      assert.strictEqual(ruleItems(set, 'GLOBAL-SP-DEVIATION')[0].hard, false);
      assert.deepStrictEqual(set.adapters.gpbo.bounds, {
        fcc_cat_to_oil: [0, 20], fcc_prod_gasoline_sulfur: [0, 50], fcc_regen_dense_temp: [680, 720], fcc_riser_outlet_temp: [500, 540],
        fcc_unit_byid: [0, 80], fcc_unit_linked: [10, 90],
      }, '全局阈值（20 / 15 / 百分比）不得成为任何字段的边界：边界只来自字典、极值与字段 / 设备作用域的 block 规则');
      assert.deepStrictEqual(set.adapters.gpbo.bounds.fcc_prod_gasoline_sulfur, [0, 50]);
    });

    await test('⑤ 不可编译不静默：带原因收录 + 警告 + 集合降级；写成 AST 却校验不过的硬规则整体阻断', () => {
      const set = compiler.compile(baseInput());
      const byCode = Object.fromEntries(['R-FORBID', 'R-STAGE', 'R-AREA'].map(c => [c, ruleItems(set, c)[0]]));
      assert.strictEqual(byCode['R-FORBID'].metadata.not_compilable_code, 'RULE_ADJUSTMENT_SEMANTICS');
      assert.strictEqual(byCode['R-STAGE'].metadata.not_compilable_code, 'RULE_SCOPE_NOT_BINDABLE');
      assert.strictEqual(byCode['R-AREA'].metadata.not_compilable_code, 'RULE_SCOPE_NOT_BINDABLE');
      for (const item of Object.values(byCode)) { assert.ok(item.reason && item.reason.length > 0, '不可编译必须给出原因'); assert.strictEqual(item.operator, 'expression'); assert.strictEqual(item.expression, null); }
      assert.strictEqual(byCode['R-FORBID'].hard, true, '硬度如实保留，调用方据此披露');
      for (const code of ['R-FORBID', 'R-STAGE', 'R-AREA']) assert.ok(set.warning_codes.includes(`RULE_NOT_COMPILED:${RULES.find(r => r.rule_code === code).id}`), code);
      assert.strictEqual(set.status, 'DEGRADED');
      // 不可编译规则不能因此改写边界：设备 R-101 没有关联参数，-10..10 不得出现在任何字段边界里。
      for (const bound of Object.values(set.adapters.gpbo.bounds)) assert.ok(bound[0] !== -10 && bound[1] !== 10);
      // 有触发表达式的 AST 但没有上下界：触发条件的违规语义未定义 → 不可编译。
      const ast = JSON.stringify({ t: 'bin', op: '>', l: { t: 'field', code: 'fcc_cat_to_oil' }, r: { t: 'const', v: 9 } });
      const astOnly = compiler.compile(baseInput({ constraint_rules: [rule('R-AST', 'parameter_limit', 'metric', 'fcc_cat_to_oil', ast, null, null, 'warn')] }));
      assert.strictEqual(ruleItems(astOnly, 'R-AST')[0].metadata.not_compilable_code, 'RULE_NO_BOUNDS'); assert.strictEqual(astOnly.status, 'DEGRADED');
      // 写成 AST 的 JSON 但校验不过：硬规则 fail-closed，软规则只留不可验证标记。
      const bad = '{"t":"fn","name":"evil","args":[]}';
      const hardBad = compiler.compile(baseInput({ constraint_rules: [rule('R-BAD', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', bad, 500, 540, 'block')] }));
      assert.strictEqual(hardBad.status, 'BLOCKED'); assert.ok(hardBad.failure_codes.some(c => c.startsWith('RULE_EXPRESSION_INVALID:')), JSON.stringify(hardBad.failure_codes));
      assert.strictEqual(compiler.evaluateCandidate(hardBad, { fcc_riser_outlet_temp: 520 }).passed, false, '阻断的集合不放行任何候选');
      const softBad = compiler.compile(baseInput({ constraint_rules: [rule('R-BAD2', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', bad, 500, 540, 'warn')] }));
      assert.notStrictEqual(softBad.status, 'BLOCKED'); assert.ok(ruleItems(softBad, 'R-BAD2')[0].reason);
    });

    await test('⑥ 冲突 fail-closed：硬规则与既有边界没有交集 → 集合阻断；上下界颠倒的硬规则阻断', () => {
      const conflict = compiler.compile(baseInput({ constraint_rules: [rule('R-CONFLICT', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', 'x', 800, 900, 'block')] }));
      assert.strictEqual(conflict.status, 'BLOCKED'); assert.ok(conflict.failure_codes.includes('CONSTRAINT_CONFLICT:fcc_riser_outlet_temp'), JSON.stringify(conflict.failure_codes));
      const soft = compiler.compile(baseInput({ constraint_rules: [rule('R-SOFT', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', 'x', 800, 900, 'warn')] }));
      assert.notStrictEqual(soft.status, 'BLOCKED', '软规则不参与冲突判定');
      const noAction = compiler.compile(baseInput({ constraint_rules: [rule('R-NOACT', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', 'x', 500, 540, null)] }));
      assert.strictEqual(ruleItems(noAction, 'R-NOACT')[0].hard, true, '命中动作缺失按硬处理（fail-closed）'); assert.deepStrictEqual(noAction.adapters.gpbo.bounds.fcc_riser_outlet_temp, [500, 540]);
      const inverted = compiler.compile(baseInput({ constraint_rules: [rule('R-INV', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', 'x', 540, 500, 'block')] }));
      assert.strictEqual(inverted.status, 'BLOCKED'); assert.ok(inverted.failure_codes.some(c => c.startsWith('RULE_BOUND_INVALID:')));
    });

    await test('⑦ 作用域隔离：他艺字段 / 停用 / 无关工段不收；设备按位号与节点 id 都能定位；整工艺规则沿用旧口径', () => {
      const set = compiler.compile(baseInput());
      for (const code of ['R-OTHER', 'R-DISABLED', 'R-STAGE-NOPE']) assert.strictEqual(ruleItems(set, code).length, 0, `${code} 不应出现`);
      assert.strictEqual(ruleItems(set, 'R-UNIT-CODE').length, 1); assert.strictEqual(ruleItems(set, 'R-UNIT-ID').length, 1);
      const whole = compiler.compile(baseInput({ constraint_rules: [rule('R-WHOLE', 'parameter_limit', 'metric', P, JSON.stringify({ t: 'bin', op: '>', l: { t: 'field', code: 'fcc_cat_to_oil' }, r: { t: 'const', v: 0 } }), 1, 9, 'warn')] }));
      const item = ruleItems(whole, 'R-WHOLE')[0];
      assert.ok(item, '作用域编码等于工艺编码的整工艺规则仍被收录');
      assert.strictEqual(item.metadata.not_compilable_code, 'RULE_SCOPE_NOT_BINDABLE'); assert.deepStrictEqual(item.scope.field_codes, ['fcc_cat_to_oil']);
      assert.deepStrictEqual(whole.adapters.gpbo.bounds.fcc_cat_to_oil, [0, 20], '整工艺规则不改写任何参数边界');
    });

    await test('⑧ 确定性：规则与节点顺序不影响约束集哈希', () => {
      const a = compiler.compile(baseInput());
      const b = compiler.compile(baseInput({ constraint_rules: RULES.slice().reverse(), graph_nodes: NODES.slice().reverse(), fields: FIELDS.slice().reverse() }));
      assert.strictEqual(a.content_sha256, b.content_sha256);
    });

    await test('⑨ 真实库读取路径：compileForProcess 与 compile(input) 一致；真实种子库逐工艺逐条核对；第二道规则对照（观察）', () => {
      const database = require(dist('main', 'database'));
      app.setPath('userData', dir);
      database.initDatabase(path.join(dir, 'h15.db'));
      const db = database.getDatabase();
      db.pragma('foreign_keys = OFF');
      const fld = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code, safe_range_min, safe_range_max, constraint_type, variable_role, decision_role)
        VALUES (?, ?, 'C', ?, ?, ?, 'hard', 'MV', 'MV')`);
      fld.run('h15_rot', 'H15提升管出口温度', P, 300, 700);
      db.prepare("INSERT INTO cp_graph_nodes (node_id, display_name, node_code, linked_field_code, parent_stage_code, parent_area_code, is_active, process_code) VALUES ('h15n1','H15设备','H15-R1','h15_rot','H15-STG','H15-AREA',1,?)").run(P);
      const addRule = db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, enabled)
        VALUES (?,?,?,?,?,?,?,?, 'medium', ?, 1)`);
      addRule.run('H15-ROT', 'H15出口温度', 'safety_boundary', 'metric', 'h15_rot', 'h15_rot < 500 OR h15_rot > 540', 500, 540, 'block');
      addRule.run('H15-STAGE', 'H15工段负荷', 'equipment_load', 'stage', 'H15-STG', '负荷不超过上限', null, 110, 'warn');
      const set = compiler.compileForProcess(P, { operation: 'INSPECT' }, db);
      const hit = set.constraints.filter(c => c.metadata.rule_code === 'H15-ROT');
      assert.strictEqual(hit.length, 1, '真实库读取路径收到字段作用域规则'); assert.strictEqual(hit[0].lower, 500);
      assert.deepStrictEqual(set.adapters.gpbo.bounds.h15_rot, [500, 540]);
      assert.strictEqual(set.constraints.filter(c => c.metadata.rule_code === 'H15-STAGE')[0].metadata.not_compilable_code, 'RULE_SCOPE_NOT_BINDABLE', '工段规则经节点 parent_stage_code 定位到');
      assert.strictEqual(compiler.evaluateCandidate(set, { h15_rot: 560 }).passed, false);
      assert.strictEqual(compiler.evaluateCandidate(set, { h15_rot: 520 }).passed, true);
      const viaInput = compiler.compile({ process_code: P, operation: 'INSPECT',
        fields: db.prepare('SELECT * FROM field_dictionary WHERE process_code = ?').all(P).map(r => ({ ...r, dimension: null })),
        industrial_limits: [], expression_rules: [], mechanism_correlations: [], reconciliation_models: [],
        graph_nodes: db.prepare('SELECT node_id, node_code, parent_stage_code, parent_area_code, process_code, linked_field_code, physical_constraints_json, equipment_class FROM cp_graph_nodes WHERE process_code = ?').all(P),
        constraint_rules: db.prepare('SELECT * FROM constraint_rules WHERE enabled = 1 ORDER BY id ASC').all() });
      assert.deepStrictEqual(viaInput.adapters.gpbo.bounds.h15_rot, set.adapters.gpbo.bounds.h15_rot);
      // 真实种子库：每个工艺编译不抛；每条启用的字段作用域规则（字段属于该工艺）都在编译集里。
      const procs = db.prepare('SELECT process_code FROM process_defs').all().map(r => r.process_code);
      assert.ok(procs.length > 0, '种子库应有工艺');
      const seedRules = db.prepare('SELECT * FROM constraint_rules WHERE enabled = 1').all();
      let checked = 0;
      for (const p of procs) {
        const s = compiler.compileForProcess(p, { operation: 'INSPECT' }, db);
        const fieldSet = new Set(db.prepare('SELECT field_code FROM field_dictionary WHERE process_code = ? OR process_code IS NULL').all(p).map(r => r.field_code));
        for (const r of seedRules.filter(x => x.target_scope_type === 'metric' && fieldSet.has(x.target_scope_code))) {
          assert.ok(s.constraints.some(c => c.source.source_type === 'constraint_rules' && c.source.source_id === String(r.id)), `${p}：种子规则 ${r.rule_code} 没有进编译集`);
          checked++;
        }
        for (const r of seedRules.filter(x => x.target_scope_type === 'global')) {
          assert.ok(s.constraints.some(c => c.source.source_id === String(r.id) && c.metadata.enforced_by === 'RULE_ENGINE_META'), `${p}：全局规则 ${r.rule_code} 没有进编译集`);
        }
      }
      console.log(`    种子库：${procs.length} 个工艺，字段作用域种子规则逐条核对 ${checked} 次`);
      // 第二道规则对照（H17 起由「只观察」升级为「第二道也拦」：第二道与编译集读同一套作用域约束规则）。
      const { ruleEngineService } = require(dist('services', 'rule-engine-service'));
      const task = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code)
        VALUES('H15-T','H15 对照','current_optimization','manual','H15','normal','h15',?)`).run(P).lastInsertRowid;
      const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)').run(task, 'h15a', 'H15区').lastInsertRowid;
      const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)').run(task, area, 'h15s', 'H15阶段').lastInsertRowid;
      const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 1)').run(task, stage, 'h15u', 'H15单元', 'reactor').lastInsertRowid;
      db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?, ?, ?, ?, ?, ?, 1)').run(task, stage, unit, 'h15_rot', 'H15提升管出口温度', 520);
      const res = ruleEngineService.checkRestoredRecommendations(task, { recommendations: [{ field_code: 'h15_rot', suggested_range_min: 550, suggested_range_max: 560 }] });
      const compiled = compiler.evaluateCandidate(set, { h15_rot: 560 }).passed;
      console.log(`    对照：同一建议 [550,560]，第二道规则 passed=${res.passed}；编译集 evaluateCandidate(560).passed=${compiled}（H17 后两者一致）`);
      assert.strictEqual(res.passed, false, '字典 [300,700] 内但越过 block 规则 [500,540]：第二道必须拦（H17 前被放行）');
      assert.strictEqual(compiled, false); assert.strictEqual(res.passed, compiled, '第二道与编译集判定一致');
      assert.ok(res.violations.some(v => v.violation_level === 'HARD_VIOLATION' && v.rule_description.includes('H15出口温度')), '违规指名规则');
    });

    await test('⑩ 接线：新门接在 test:quality-gates-v68 链内；任一 npm 脚本不超过 8000 字符', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      assert.ok(pkg.scripts['test:v68-h15-constraint-compiler-coverage'], '缺少单独脚本');
      const chain = pkg.scripts['test:quality-gates-v68'];
      assert.ok(chain.includes('npm run test:v68-h15-constraint-compiler-coverage'), '新门必须接在 test:quality-gates-v68 链内（H17 起链尾是 H17 门）');
      for (const [name, body] of Object.entries(pkg.scripts)) assert.ok(String(body).length <= 8000, `${name} 超过 8000 字符`);
    });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
  console.log(failed === 0 ? `\nV6.8 H15 约束编译器按作用域收录约束规则：${total} 项全部通过` : `\nV6.8 H15：${failed}/${total} 项失败`);
  app.exit(failed === 0 ? 0 : 1);
}).catch(error => { console.error(error); app.exit(1); });
