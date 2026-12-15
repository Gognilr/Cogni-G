'use strict';

/**
 * V6.8 H18：约束规则结构化绑定（禁调 / 聚合量上下限 / 偏差限）。
 *
 * 缺陷（H15 发现）：种子里的禁调、工段负荷、区域偏差类规则只有自由文本，编译器与第二道规则只能标「不可编译」。
 * 修：constraint_rules 增 binding_form / binding_json（迁移 v112）；classifyScopedRule 同源扩展出 structured 类，
 * 编译器（evaluateCandidate）与第二道规则共用 constraint-rule-binding.evaluateBinding；旧纯文本规则仍标不可编译、计未判定。
 *
 * 编号 ①–⑩ 与 docs/V6.8/取证/运行产物/H18-20261009/mutations.json 的变异反例一一对应。
 *   ① 禁调：完全禁调出现即硬违规并指名；限量禁调两端 / 方向各自判定
 *   ② 聚合量上下限：合计越下限 / 越上限各拦一次；合规放行
 *   ③ 偏差限：最坏偏差超限拦；合规放行
 *   ④ 旧纯文本规则：仍不可编译、计未判定、不静默通过
 *   ⑤ 编译集收入三类绑定规则（带形态元数据）
 *   ⑥ 编译集 evaluateCandidate 与第二道逐条对拍
 *   ⑦ 迁移 v112 三类证据（新库 / 老库升级保留数据 / 幂等）+ 触发器 + 反向脚本
 *   ⑧ 服务端校验拒非法值
 *   ⑨ 绑定损坏的硬规则 fail-closed；知识上下文规则界值走 mapBoundPair
 *   ⑩ 接线：链尾 + 随包工艺包绑定可解析 + npm 脚本长度上限
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const P = 'h18_proc';
const F = { forbid: 'h18_forbid', step: 'h18_step', c: 'h18_agg_c', d: 'h18_agg_d', e: 'h18_dev_sp', f: 'h18_dev_pv', free: 'h18_free', legacy: 'h18_legacy' };

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h18-'));
  try {
    const database = require(dist('main', 'database'));
    app.setPath('userData', dir);
    database.initDatabase(path.join(dir, 'h18.db'));
    const db = database.getDatabase();
    const seeds=require(dist('main','db-seeds-platform'));seeds.seedFieldTypeDimensions(db);seeds.seedUnitConversions(db);seeds.seedUnits(db);
    db.pragma('foreign_keys = OFF');
    const { ruleEngineService } = require(dist('services', 'rule-engine-service'));
    const { ConstraintCompilerService } = require(dist('services', 'constraint-compiler-service'));
    const binding = require(dist('services', 'constraint-rule-binding'));
    const compiler = new ConstraintCompilerService();

    db.prepare('UPDATE constraint_rules SET enabled = 0').run();
    db.prepare('UPDATE expression_rules SET enabled = 0').run();

    const names = { [F.forbid]: '完全禁调参数', [F.step]: '限量禁调参数', [F.c]: '合计参数甲', [F.d]: '合计参数乙', [F.e]: '偏差设定值', [F.f]: '偏差实测值', [F.free]: '无规则参数', [F.legacy]: '旧文本规则参数' };
    const addField = db.prepare(`INSERT INTO field_dictionary (field_code, field_name,unit,process_code,safe_range_min,safe_range_max,constraint_type,variable_role,decision_role,standard_field_type,quantity_kind,canonical_unit,value_semantics,basis_mass_or_molar,basis_dry_or_wet)
      VALUES(?,?,'kg/h',?,0,1000,'hard','MV','MV','flow','MASS_FLOW','kg/h','RATE','MASS','WET')`);
    for (const code of Object.values(F)) addField.run(code, names[code], P);
    const addNode = db.prepare('INSERT INTO cp_graph_nodes (node_id, display_name, node_code, linked_field_code, parent_stage_code, parent_area_code, is_active, process_code) VALUES (?,?,?,?,?,?,1,?)');
    addNode.run('h18-n1', '一号设备', 'H18-U-1', null, 'H18-STG', 'H18-AREA', P);
    addNode.run('h18-n2', '二号设备', 'H18-U-2', null, 'H18-STG', 'H18-AREA', P);

    const addRule = db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, enabled, binding_form, binding_json)
      VALUES (?,?,?,?,?,?,?,?, 'medium', ?, 1, ?, ?)`);
    const rule = (code, name, type, st, sc, lo, hi, action, form = null, body = null) =>
      addRule.run(code, name, type, st, sc, '文字描述', lo, hi, action, form, body ? JSON.stringify(body) : null);
    rule('H18-R-FORBID', '完全禁调规则', 'forbidden_adjustment', 'metric', F.forbid, null, null, 'block', 'forbidden', { form: 'forbidden', fields: [F.forbid], max_change: null, direction: 'both' });
    rule('H18-R-STEP', '限量禁调规则', 'forbidden_adjustment', 'unit', 'H18-U-1', -10, 10, 'block', 'forbidden', { form: 'forbidden', fields: [F.step], max_change: 10, direction: 'both' });
    rule('H18-R-AGG', '工段合计规则', 'equipment_load', 'stage', 'H18-STG', null, 110, 'block', 'aggregate', { form: 'aggregate', fields: [F.c, F.d], method: 'sum', lower: 80, upper: 120, unit: 'kg/h' });
    rule('H18-R-DEV', '区域偏差规则', 'deviation_control', 'area', 'H18-AREA', null, 5, 'block', 'deviation', { form: 'deviation', field_a: F.e, field_b: F.f, max_deviation: 5, unit: 'kg/h' });
    rule('H18-R-TEXT', '旧文本禁调规则', 'forbidden_adjustment', 'metric', F.legacy, -10, 10, 'block');

    db.prepare("INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code) VALUES('H18-T1','H18','current_optimization','manual','H18','normal','h18',?)").run(P);
    const taskId = Number(db.prepare("SELECT id FROM analysis_tasks WHERE task_code='H18-T1'").get().id);
    const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)').run(taskId, 'h18a', 'H18区').lastInsertRowid;
    const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)').run(taskId, area, 'h18s', 'H18阶段').lastInsertRowid;
    const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 1)').run(taskId, stage, 'h18u', 'H18单元', 'reactor').lastInsertRowid;
    const addVal = db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send,unit) VALUES (?, ?, ?, ?, ?, 50, 1,\'kg/h\')');
    for (const code of Object.values(F)) addVal.run(taskId, stage, unit, code, names[code]);

    const check = rec => ruleEngineService.checkRestoredRecommendations(taskId, { recommendations: Array.isArray(rec) ? rec : [rec] });
    const rr = (code, lo, hi) => ({ field_code: code, suggested_range_min: lo, suggested_range_max: hi,unit:'kg/h' });
    const hard = res => res.violations.filter(v => v.violation_level === 'HARD_VIOLATION');
    const named = (res, name) => hard(res).filter(v => v.rule_description.includes(name));
    const current = Object.fromEntries(Object.values(F).map(c => [c, 50]));
    const set = compiler.compileForProcess(P, { operation: 'INSPECT',taskId }, db);

    await test('① 禁调：完全禁调出现即硬违规并指名；限量禁调两端各自判定，方向只限上调时下调放行', () => {
      const res = check(rr(F.forbid, 50, 50));
      assert.strictEqual(res.passed, false);
      assert.ok(named(res, '完全禁调规则').length >= 1, JSON.stringify(res.violations));
      for (const v of res.violations) assert.ok(!v.rule_description.includes('H18-R-'), '不得露规则编码：' + v.rule_description);
      assert.strictEqual(check(rr(F.free, 10, 20)).passed, true, '建议别的参数不受影响');
      assert.strictEqual(check(rr(F.step, 55, 58)).passed, true, '±10 内放行');
      const up = check(rr(F.step, 55, 65));
      assert.strictEqual(up.passed, false); assert.ok(named(up, '限量禁调规则').some(v => v.actual_value === 15 && v.limit_value === 10 && v.rule_description.includes('65') && v.rule_description.includes('50')), JSON.stringify(up.violations));
      const down = check(rr(F.step, 35, 45));
      assert.strictEqual(down.passed, false, '双向：下调 15 也拦');
      assert.ok(named(down,'限量禁调规则').some(v=>v.actual_value===15&&v.limit_value===10),'比较列都是非负绝对幅度，不拿端点或百分比比较');
      assert.strictEqual(check(rr(F.step, 40, 60)).passed, true, '恰好 ±10 含在内');
      const inc = binding.evaluateBinding({ form: 'forbidden', fields: [F.step], max_change: 10, direction: 'increase' }, { current, proposed: { [F.step]: { lo: 30, hi: 40 } } });
      assert.strictEqual(inc.state, 'passed', '只限上调：下调放行');
    });

    await test('② 聚合量上下限：合计越下限 / 越上限各拦一次并指名；合规放行', () => {
      assert.strictEqual(check(rr(F.c, 45, 55)).passed, true, '合计 95~105 在 [80,120] 内');
      const noSource=check({...rr(F.c,45,55),unit:null});
      assert.strictEqual(noSource.determinate,false,'a dictionary unit alone is not evidence for these proposed coordinates');
      assert.strictEqual(noSource.passed,false);assert.ok(named(noSource,'工段合计规则').some(v=>v.actual_value===null&&v.limit_value===null));
      const low = check(rr(F.c, 10, 20));
      assert.strictEqual(low.passed, false); assert.ok(named(low, '工段合计规则').some(v => v.actual_value === 60 && v.limit_value === 80), JSON.stringify(low.violations));
      const high = check(rr(F.d, 60, 80));
      assert.strictEqual(high.passed, false); assert.ok(named(high, '工段合计规则').some(v => v.actual_value === 130 && v.limit_value === 120), JSON.stringify(high.violations));
      const mean = binding.evaluateBinding({ form: 'aggregate', fields: [F.c, F.d], method: 'mean', lower: null, upper: 55, unit: null }, { current, proposed: { [F.c]: { lo: 60, hi: 70 } } });
      assert.strictEqual(mean.state, 'violated', '均值 (70+50)/2=60 > 55');
    });

    await test('③ 偏差限：最坏偏差超限拦并指名；合规放行；缺当前值记未判定', () => {
      assert.strictEqual(check(rr(F.e, 52, 54)).passed, true);
      const bad = check(rr(F.e, 52, 58));
      assert.strictEqual(bad.passed, false); assert.ok(named(bad, '区域偏差规则').some(v => v.actual_value === 8 && v.limit_value === 5), JSON.stringify(bad.violations));
      const missing = binding.evaluateBinding({ form: 'deviation', field_a: F.e, field_b: F.f, max_deviation: 5, unit: null }, { current: {}, proposed: { [F.e]: { lo: 1, hi: 2 } } });
      assert.strictEqual(missing.state, 'undetermined'); assert.deepStrictEqual(missing.missing, [F.f]);
    });

    await test('④ 旧纯文本规则仍标不可编译、计未判定，不静默通过', () => {
      const res = check(rr(F.legacy, 50, 90));
      assert.ok(res.violations.some(v => v.violation_level === 'SOFT_WARNING' && v.rule_description.includes('旧文本禁调规则') && v.rule_description.includes('无法自动校核')), JSON.stringify(res.violations));
      assert.ok(res.scoped_rule_coverage.unresolved_rule_names.includes('旧文本禁调规则'), JSON.stringify(res.scoped_rule_coverage));
      assert.ok(set.warning_codes.some(w => w.startsWith('RULE_NOT_COMPILED:')), '编译集同样标未编译');
      const textCons = set.constraints.find(c => c.metadata.rule_code === 'H18-R-TEXT');
      assert.strictEqual(textCons.metadata.not_compilable_code, 'RULE_ADJUSTMENT_SEMANTICS');
      assert.ok(!textCons.metadata.binding_form);
    });

    await test('⑤ 编译集收入三类绑定规则（带形态元数据，不再带不可编译原因）', () => {
      for (const [code, form] of [['H18-R-FORBID', 'forbidden'], ['H18-R-STEP', 'forbidden'], ['H18-R-AGG', 'aggregate'], ['H18-R-DEV', 'deviation']]) {
        const c = set.constraints.find(x => x.metadata.rule_code === code);
        assert.ok(c, code); assert.strictEqual(c.metadata.binding_form, form); assert.strictEqual(c.reason, null); assert.ok(!c.metadata.not_compilable_code);
        assert.strictEqual(binding.parseBinding(c.metadata.binding_form, c.metadata.binding_json).ok, true);
      }
    });

    await test('⑥ 编译集 evaluateCandidate 与第二道逐条对拍（同一建议两处判定一致）', () => {
      const cases = [[F.forbid, 50], [F.step, 61], [F.step, 59], [F.step, 39], [F.c, 10], [F.c, 90], [F.c, 55], [F.d, 80], [F.e, 56], [F.e, 52], [F.f, 70], [F.free, 5]];
      const idOf = code => set.constraints.find(x => x.metadata.rule_code === code).constraint_id;
      const ruleOf = { [F.forbid]: 'H18-R-FORBID', [F.step]: 'H18-R-STEP', [F.c]: 'H18-R-AGG', [F.d]: 'H18-R-AGG', [F.e]: 'H18-R-DEV', [F.f]: 'H18-R-DEV', [F.free]: null };
      const ruleName = { 'H18-R-FORBID': '完全禁调规则', 'H18-R-STEP': '限量禁调规则', 'H18-R-AGG': '工段合计规则', 'H18-R-DEV': '区域偏差规则' };
      let blocked = 0;
      for (const [code, v] of cases) {
        const second = check(rr(code, v, v));
        const cand = compiler.evaluateCandidate(set, { [code]: v }); // actual task values/units frozen by compileForProcess
        for (const rc of Object.keys(ruleName)) {
          const s2 = named(second, ruleName[rc]).length > 0;
          const cc = cand.reasons.includes('STRUCTURED_RULE_VIOLATION:' + idOf(rc));
          assert.strictEqual(s2, cc, `${code}=${v} 规则 ${rc}：第二道=${s2} 编译集=${cc}`);
          if (s2) blocked++;
        }
      }
      assert.ok(blocked >= 6, '对拍用例须真有被拦的：' + blocked);
    });

    await test('⑦ 迁移 v112：新库有列与触发器；老库升级保留数据；幂等；触发器挡非法；反向脚本可回退', () => {
      const cols = db.prepare("SELECT name FROM pragma_table_info('constraint_rules')").all().map(r => r.name);
      assert.ok(cols.includes('binding_form') && cols.includes('binding_json'), '新库');
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name IN ('trg_constraint_rules_binding_insert','trg_constraint_rules_binding_update')").get().n, 2);
      const mig = require(dist('main', 'db-migrations'));
      const old = new Database(':memory:');
      old.exec("CREATE TABLE constraint_rules (id INTEGER PRIMARY KEY AUTOINCREMENT, rule_code TEXT NOT NULL UNIQUE, rule_name TEXT, target_scope_type TEXT NOT NULL DEFAULT 'metric')");
      old.prepare("INSERT INTO constraint_rules (rule_code, rule_name) VALUES ('OLD-1','旧规则')").run();
      mig.migrateV112ForTest(old); mig.migrateV112ForTest(old);
      assert.strictEqual(old.prepare("SELECT rule_name n FROM constraint_rules WHERE rule_code='OLD-1'").get().n, '旧规则', '升级保留数据');
      assert.strictEqual(old.prepare("SELECT binding_form f FROM constraint_rules WHERE rule_code='OLD-1'").get().f, null, '旧行仍是纯文本规则');
      const bad = (form, json, scope = 'metric') => () => old.prepare('INSERT INTO constraint_rules (rule_code, rule_name, target_scope_type, binding_form, binding_json) VALUES (?,?,?,?,?)').run('X' + Math.random(), 'x', scope, form, json);
      assert.throws(bad('forbidden', null), /CONSTRAINT_RULE_BINDING_INVALID/);
      assert.throws(bad(null, '{}'), /CONSTRAINT_RULE_BINDING_INVALID/);
      assert.throws(bad('weird', '{}'), /CONSTRAINT_RULE_BINDING_INVALID/);
      assert.throws(bad('forbidden', 'not json'), /CONSTRAINT_RULE_BINDING_INVALID/);
      assert.throws(bad('forbidden', '{}', 'global'), /CONSTRAINT_RULE_BINDING_INVALID/);
      bad('forbidden', '{}')();
      old.exec(mig.V112_REVERSE_SQL);
      assert.ok(!old.prepare("SELECT name FROM pragma_table_info('constraint_rules')").all().some(r => /^binding_/.test(r.name)), '反向脚本删列');
      old.close();
    });

    await test('⑧ 服务端校验拒非法值（治理服务）：非法形态 / 数值 / 不存在的参数 / 全局规则都拒；合法写入并落规范 JSON', () => {
      const { constraintRuleGovernanceService: svc } = require(dist('services', 'constraint-rule-governance-service'));
      const actor = { name: 'h18', userId: 1 };
      const base = { rule_name: '治理校验', rule_type: 'forbidden_adjustment', target_scope_type: 'metric', target_scope_code: F.free, trigger_expression: '描述', lower_bound: null, upper_bound: null, priority_level: 'medium', hit_action: 'block', rule_description: null, enabled: true };
      let n = 0;
      const create = extra => svc.createConstraintRule({ ...base, rule_code: 'H18-GOV-' + (++n), ...extra }, actor);
      assert.throws(() => create({ binding_form: 'forbidden', binding: { form: 'forbidden', fields: [] } }), /参数/);
      assert.throws(() => create({ binding_form: 'forbidden', binding: { form: 'forbidden', fields: [F.free], max_change: -1 } }), /大于 0/);
      assert.throws(() => create({ binding_form: 'aggregate', binding: { form: 'aggregate', fields: [F.c], method: 'sum', lower: 9, upper: 3 } }), /上限必须大于下限/);
      assert.throws(() => create({ binding_form: 'deviation', binding: { form: 'deviation', field_a: F.e, field_b: F.e, max_deviation: 1 } }), /不能相同/);
      assert.throws(() => create({ binding_form: 'forbidden', binding: { form: 'forbidden', fields: ['no_such_field_h18'], max_change: null } }), /字段字典/);
      assert.throws(() => create({ binding_form: 'forbidden' }), /同时/);
      assert.throws(() => create({ target_scope_type: 'global', target_scope_code: '*', binding_form: 'forbidden', binding: { form: 'forbidden', fields: [F.free], max_change: null } }), /全局/);
      const ok = create({ binding_form: 'forbidden', binding: { direction: 'both', max_change: 3, fields: [F.free], form: 'forbidden' } });
      assert.strictEqual(ok.binding_form, 'forbidden');
      assert.strictEqual(ok.binding_json, JSON.stringify({ form: 'forbidden', fields: [F.free], max_change: 3, direction: 'both' }), '落库为规范 JSON');
      const cleared = svc.updateConstraintRule(ok.id, { binding_form: null, binding: null }, actor);
      assert.strictEqual(cleared.binding_form, null);
      assert.throws(() => svc.updateConstraintRule(ok.id, { binding_form: 'forbidden' }, actor));
      db.prepare('UPDATE constraint_rules SET enabled = 0 WHERE rule_code LIKE ?').run('H18-GOV-%');
    });

    await test('⑨ 绑定损坏的硬规则 fail-closed（编译阻断 + 第二道拦截）；知识上下文规则界值走 mapBoundPair', () => {
      db.prepare("INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, priority_level, hit_action, enabled, binding_form, binding_json) VALUES ('H18-R-BROKEN','损坏绑定规则','forbidden_adjustment','metric',?, 'x','medium','block',1,'forbidden','{\"form\":\"forbidden\",\"fields\":[]}')").run(F.free);
      const s2 = compiler.compileForProcess(P, { operation: 'INSPECT' }, db);
      assert.strictEqual(s2.status, 'BLOCKED'); assert.ok(s2.failure_codes.some(c => c.startsWith('RULE_BOUND_INVALID:')), s2.failure_codes.join());
      const res = check(rr(F.free, 10, 20));
      assert.strictEqual(res.passed, false); assert.ok(named(res, '损坏绑定规则').length >= 1, JSON.stringify(res.violations));
      db.prepare("DELETE FROM constraint_rules WHERE rule_code='H18-R-BROKEN'").run();
      const src = fs.readFileSync(path.join(root, 'src', 'services', 'prompt-rendering-service.ts'), 'utf8');
      const seg = src.slice(src.indexOf('private buildKnowledgeContextFromDB'));
      assert.ok(seg.includes('mapBoundPair(boundCtx.transform, r.target_scope_code, r.lower_bound, r.upper_bound)'), '规则界值须经 mapBoundPair');
      assert.ok(!seg.includes('mapRuleBound'), '旧的逐端变换已移除');
      assert.ok(/r\.binding_form \|\| r\.rule_type === 'forbidden_adjustment'|!r\.binding_form && r\.rule_type !== 'forbidden_adjustment'/.test(seg), '调整幅度类规则云端不写界值');
      const neg = require(dist('services', 'effective-bounds')).mapBoundPair((c, v) => 1000 - v, 'x', 500, 540);
      assert.deepStrictEqual(neg, { lo: 460, hi: 500 }, '负斜率两端互换');
    });

    await test('⑩ 接线：链尾 + npm 脚本长度上限 + 随包工艺包绑定可解析且字段在字典内', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      assert.ok(pkg.scripts['test:v68-h18-structured-constraint-rules'], '单门脚本');
      assert.ok(pkg.scripts['test:quality-gates-v68'].includes('test:v68-h18-structured-constraint-rules'), '接 quality-gates-v68 链');
      for (const [k, v] of Object.entries(pkg.scripts)) assert.ok(v.length <= 8000, `${k} 长度 ${v.length}`);
      let bound = 0;
      for (const file of fs.readdirSync(path.join(root, 'resources', 'industry-packs'))) {
        const pack = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'industry-packs', file), 'utf8')).payload;
        const codes = new Set(pack.field_dictionary.map(f => f.field_code));
        for (const r of pack.constraint_rules) {
          if (!r.binding_form) continue;
          const parsed = binding.parseBinding(r.binding_form, r.binding);
          assert.ok(parsed.ok, `${file}:${r.rule_code}`);
          for (const c of binding.bindingFields(parsed.binding)) assert.ok(codes.has(c), `${file}:${r.rule_code} 字段 ${c}`);
          bound++;
        }
      }
      assert.ok(bound >= 14, '禁调规则绑定数 ' + bound);
    });
  } catch (error) {
    failed++;
    console.error(error && error.stack || error);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`\nH18 结构化约束规则：${total - failed}/${total} 通过`);
    app.exit(failed ? 1 : 0);
  }
});
