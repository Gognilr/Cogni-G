'use strict';

/**
 * V6.8 H19：出境提示词披露「有效边界」= 字段字典安全范围 ∩ 作用域硬规则上下界。
 *
 * 缺陷（H17 复核发现，P2）：第二道规则已按 H17 执行字段 / 设备 / 工段作用域硬规则，但出境提示词的安全范围
 * 仍只来自字段字典 ⇒ 大模型在不知情下给出被硬规则收窄区间外的建议，随后被拦（was_predisclosed 为假）。
 * 修：出境三处披露（layer6 约束边界、physical_constraints、candidate_space）同源取有效边界
 * （effective-bounds.ts 复用 classifyScopedRule）；有效边界随字段实际出境变换脱敏（负斜率两端互换，取不到干净变换整条剔除）；
 * 无交集时按 CONSTRAINT_CONFLICT 口径如实披露「无可行区间」、不出境矛盾区间；
 * 第二道对作用域硬规则收窄的违规置 was_predisclosed=true。
 *
 * 编号 ①–⑩ 与 docs/V6.8/取证/运行产物/H19-20261009/ 的变异反例一一对应。
 *   ① layer6 出境：安全范围是有效边界且经变换，规则原值 / 字典原值零出现
 *   ② 软规则不收窄；无规则字段保持字典范围（变换后）
 *   ③ 无交集：不出境矛盾区间，如实披露无可行区间（layer6、physical_constraints、candidate_space 三处）
 *   ④ physical_constraints 云端：有效边界经变换；本地：明文有效边界
 *   ⑤ candidate_space 云端 / 本地同源
 *   ⑥ 负斜率变换：layer6 两端互换，物理约束文本下界仍在前
 *   ⑦ 取不到干净变换（P0_BLOCK / 无映射）：整条剔除，不回退原值
 *   ⑧ 第二道：被收窄区间外的建议被拦且 was_predisclosed=true；软规则不置真
 *   ⑨ 披露与校核等价：有效边界内的值第二道放行，边界外一格被拦
 *   ⑩ 接线：策略覆盖检查零问题 + 链尾 + npm 脚本长度上限
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
let failed = 0; let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const P = 'h19_proc';
const F = { temp: 'h19_temp', press: 'h19_press', free: 'h19_free', neg: 'h19_neg', block: 'h19_blocked' };
// 取值刻意用不易撞车的小数，便于逐字核对「原值是否残留」。
const DICT = { [F.temp]: [301.23, 698.77], [F.press]: [1.5, 9.5], [F.free]: [10.5, 90.5], [F.neg]: [100.25, 900.75], [F.block]: [11.5, 88.5] };
const RULE_TEMP = [512.37, 538.91];
const RULE_PRESS = [20.25, 30.75];
const RULE_FREE_SOFT = [40.5, 60.5];

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h19-'));
  try {
    const database = require(dist('main', 'database'));
    app.setPath('userData', dir);
    database.initDatabase(path.join(dir, 'h19.db'));
    const db = database.getDatabase();
    db.pragma('foreign_keys = OFF');
    db.prepare('UPDATE constraint_rules SET enabled = 0').run();
    db.prepare('UPDATE expression_rules SET enabled = 0').run();

    const { processRepository } = require(dist('repositories', 'process-repository'));
    const { taskContextBuilder } = require(dist('services', 'task-context-builder'));
    const { desensitizationPipeline } = require(dist('services', 'desensitization-pipeline'));
    const { promptRenderingService } = require(dist('services', 'prompt-rendering-service'));
    const { ruleEngineService } = require(dist('services', 'rule-engine-service'));
    const projection = require(dist('services', 'outbound', 'outbound-identity-projection'));
    const coverage = require(dist('services', 'outbound', 'outbound-policy-coverage'));
    const eb = require(dist('services', 'effective-bounds'));

    const names = { [F.temp]: '提升管出口温度', [F.press]: '反应器压力', [F.free]: '无规则参数', [F.neg]: '负斜率参数', [F.block]: '屏蔽参数' };
    const addField = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code, safe_range_min, safe_range_max, constraint_type, variable_role, decision_role)
      VALUES (?, ?, 'C', ?, ?, ?, 'hard', 'MV', 'MV')`);
    for (const [code, [lo, hi]] of Object.entries(DICT)) addField.run(code, names[code], P, lo, hi);
    const addRule = db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, enabled)
      VALUES (?,?,?,?,?,?,?,?, 'medium', ?, 1)`);
    addRule.run('H19-RC-TEMP', '提升管出口温度安全边界', 'safety_boundary', 'metric', F.temp, 'x', RULE_TEMP[0], RULE_TEMP[1], 'block');
    addRule.run('H19-RC-PRESS', '反应器压力安全边界', 'safety_boundary', 'metric', F.press, 'x', RULE_PRESS[0], RULE_PRESS[1], 'block');
    addRule.run('H19-RC-FREE-SOFT', '无规则参数提示范围', 'parameter_limit', 'metric', F.free, 'x', RULE_FREE_SOFT[0], RULE_FREE_SOFT[1], 'warn');

    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code)
      VALUES('H19-T1','H19 任务','current_optimization','manual','H19','normal','h19',?)`).run(P).lastInsertRowid);
    const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)').run(taskId, 'h19a', 'H19区').lastInsertRowid;
    const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)').run(taskId, area, 'h19s', 'H19阶段').lastInsertRowid;
    const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 1)').run(taskId, stage, 'h19u', 'H19单元', 'reactor').lastInsertRowid;
    const addMetric = db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?, ?, ?, ?, ?, ?, 1)');
    const ACTUAL = { [F.temp]: 505.4321, [F.press]: 7.2468, [F.free]: 37.8642, [F.neg]: 456.7893, [F.block]: 44.1357 };
    for (const code of Object.keys(DICT)) addMetric.run(taskId, stage, unit, code, names[code], ACTUAL[code]);
    const addLimit = db.prepare('INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,0,1000,\'C\',1)');
    for (const code of Object.keys(DICT)) addLimit.run(code, names[code]);
    for (const code of [F.temp, F.press, F.free, F.neg]) {
      db.prepare(`INSERT INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
        VALUES (?, 'process_metric', 'A', 0, 1, 1)`).run(code);
    }
    // h19_blocked：C 类核心机密——管线强制 P0_BLOCK，界值取不到干净变换。
    db.prepare(`INSERT INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
      VALUES (?, 'process_metric', 'C', 0, 0, 1)`).run(F.block);

    const detail = processRepository.getTaskDetail(taskId);
    const pkg = taskContextBuilder.build(detail);
    const desensitized = desensitizationPipeline.desensitize(taskId, pkg);
    const desJson = JSON.stringify(desensitized);
    const l6 = desensitized.layer6_constraint_boundary;
    const item = code => l6.find(x => x.field_code === code);
    const affine = code => {
      const row = db.prepare("SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id = ? AND original_field_code = ? AND strategy_type != 'FIELD_ALIAS' ORDER BY id DESC LIMIT 1").get(taskId, code);
      assert.ok(row && row.strategy_type === 'P2_AFFINE', `${code} 应为 P2_AFFINE：${JSON.stringify(row)}`);
      const p = JSON.parse(row.strategy_params_json);
      return x => Math.round((p.a * x + p.b + (Number(p.epsilon) || 0)) * 10000) / 10000;
    };
    const fmt = v => String(v);

    test('① layer6 出境：温度的安全范围是有效边界（字典 ∩ 硬规则）且经变换，规则 / 字典原值零出现', () => {
      const map = affine(F.temp);
      const it = item(F.temp);
      assert.ok(it, '出境包缺少 layer6 条目：' + JSON.stringify(l6));
      assert.strictEqual(it.safe_range.min, map(RULE_TEMP[0]), '下界 = 变换(规则下界 512.37)，不是字典 301.23：' + JSON.stringify(it.safe_range));
      assert.strictEqual(it.safe_range.max, map(RULE_TEMP[1]), '上界 = 变换(规则上界 538.91)，不是字典 698.77');
      assert.notStrictEqual(it.safe_range.min, map(DICT[F.temp][0]), '不得仍是字典下界');
      for (const raw of ['512.37', '538.91', '301.23', '698.77']) assert.ok(!desJson.includes(raw), `出境包含原值 ${raw}`);
    });

    test('② 软规则不收窄；无规则字段保持字典范围（变换后）', () => {
      const map = affine(F.free);
      const it = item(F.free);
      assert.strictEqual(it.safe_range.min, map(DICT[F.free][0]), '软规则 [40.5,60.5] 不得收窄：' + JSON.stringify(it.safe_range));
      assert.strictEqual(it.safe_range.max, map(DICT[F.free][1]));
      assert.ok(!('safe_range_note' in it), '非冲突字段不带无可行区间说明');
    });

    test('③ 无交集：压力字典 [1.5,9.5] 与硬规则 [20.25,30.75] 无交集——三处披露都不出境矛盾区间，如实说无可行区间', () => {
      const it = item(F.press);
      assert.deepStrictEqual(it.safe_range, { min: null, max: null }, '不得出境矛盾区间：' + JSON.stringify(it.safe_range));
      assert.strictEqual(it.safe_range_note, eb.EFFECTIVE_BOUNDS_CONFLICT_NOTE);
      const boundCtx = { transform: (fc, v) => desensitizationPipeline.desensitizeBoundValue(taskId, fc, v) };
      const cloud = promptRenderingService.buildRenderContext(detail, 'm', desensitized, boundCtx, undefined);
      const local = promptRenderingService.buildRenderContext(detail, 'm', undefined, undefined, undefined);
      for (const [label, ctx] of [['云端', cloud], ['本地', local]]) {
        for (const key of ['physical_constraints', 'candidate_space']) {
          const lines = String(ctx[key]).split('\n').filter(l => l.includes(F.press));
          assert.strictEqual(lines.length, 1, `${label} ${key} 应有且仅有一条压力说明：${ctx[key]}`);
          assert.ok(lines[0].includes(eb.EFFECTIVE_BOUNDS_CONFLICT_NOTE), `${label} ${key} 须如实说无可行区间：${lines[0]}`);
          assert.ok(!/\[[-\d.]+, /.test(lines[0]), `${label} ${key} 不得带区间：${lines[0]}`);
          for (const raw of ['20.25', '30.75', '1.5', '9.5']) assert.ok(!lines[0].includes(raw), `${label} ${key} 压力行含数值 ${raw}`);
        }
      }
    });

    const boundCtxCloud = { transform: (fc, v) => desensitizationPipeline.desensitizeBoundValue(taskId, fc, v) };
    const cloudCtx = promptRenderingService.buildRenderContext(detail, 'm', desensitized, boundCtxCloud, undefined);
    const localCtx = promptRenderingService.buildRenderContext(detail, 'm', undefined, undefined, undefined);
    const lineOf = (text, code) => String(text).split('\n').filter(l => l.includes(`（${code}）`))[0] || '';

    test('④ physical_constraints：云端为有效边界经变换，本地为明文有效边界；字典原值不出现', () => {
      const map = affine(F.temp);
      const cloudLine = lineOf(cloudCtx.physical_constraints, F.temp);
      assert.ok(cloudLine.includes(`[${fmt(map(RULE_TEMP[0]))}, ${fmt(map(RULE_TEMP[1]))}]`), '云端：' + cloudLine);
      for (const raw of ['512.37', '538.91', '301.23', '698.77']) assert.ok(!cloudLine.includes(raw), `云端行含原值 ${raw}：${cloudLine}`);
      const localLine = lineOf(localCtx.physical_constraints, F.temp);
      assert.ok(localLine.includes('[512.37, 538.91]'), '本地：' + localLine);
      assert.ok(!localLine.includes('301.23') && !localLine.includes('698.77'), '本地不得仍披露字典范围：' + localLine);
      const freeLine = lineOf(localCtx.physical_constraints, F.free);
      assert.ok(freeLine.includes('[10.5, 90.5]'), '软规则不收窄：' + freeLine);
    });

    test('⑤ candidate_space：云端 / 本地同源取有效边界（与工业极值再取交集）', () => {
      const map = affine(F.temp);
      const cloudLine = lineOf(cloudCtx.candidate_space, F.temp);
      assert.ok(cloudLine.includes(`[${fmt(map(RULE_TEMP[0]))}, ${fmt(map(RULE_TEMP[1]))}]`), '云端：' + cloudLine);
      for (const raw of ['512.37', '538.91', '301.23', '698.77']) assert.ok(!cloudLine.includes(raw), `云端槽位含原值 ${raw}`);
      const localLine = lineOf(localCtx.candidate_space, F.temp);
      assert.ok(localLine.includes('[512.37, 538.91]'), '本地：' + localLine);
    });

    test('⑥ 负斜率变换：layer6 两端互换（下界仍在前），物理约束文本同口径', () => {
      db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, original_value, desensitized_value, strategy_type, strategy_params_json)
        VALUES (?, 'metric', ?, '负斜率参数', '0', '0', 'P2_AFFINE', ?)`).run(taskId, F.neg, JSON.stringify({ a: -2, b: 1000, epsilon: 0 }));
      db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, enabled)
        VALUES ('H19-RC-NEG','负斜率参数安全边界','safety_boundary','metric',?, 'x', 200.5, 400.5, 'medium','block',1)`).run(F.neg);
      const probe = { layer6_constraint_boundary: [{ field_code: F.neg, field_name: '负斜率参数', actual_value: 300, safe_range: { min: 200.5, max: 400.5 }, constraint_type: 'hard' }] };
      desensitizationPipeline.processLayer6(probe, taskId);
      const r = probe.layer6_constraint_boundary[0].safe_range;
      // y = -2x + 1000：200.5 -> 599，400.5 -> 199。互换后 min=199, max=599。
      assert.deepStrictEqual(r, { min: 199, max: 599 }, '负斜率两端须互换：' + JSON.stringify(r));
      // 端到端：重建上下文，物理约束文本下界在前。
      const pkg2 = taskContextBuilder.build(processRepository.getTaskDetail(taskId));
      const des2 = desensitizationPipeline.desensitize(taskId, pkg2);
      const l = des2.layer6_constraint_boundary.find(x => x.field_code === F.neg);
      assert.ok(typeof l.safe_range.min === 'number' && typeof l.safe_range.max === 'number' && l.safe_range.min < l.safe_range.max, '出境区间下界须小于上界：' + JSON.stringify(l.safe_range));
      // 文本侧用确定的负斜率变换 y = -2x + 1000 直接钉死两端顺序（不依赖管线重新落的映射）。
      const negCtx = { transform: (fc, v) => (fc === F.neg ? -2 * v + 1000 : desensitizationPipeline.desensitizeBoundValue(taskId, fc, v)) };
      const ctx = promptRenderingService.buildRenderContext(processRepository.getTaskDetail(taskId), 'm', des2, negCtx, undefined);
      assert.ok(lineOf(ctx.physical_constraints, F.neg).includes('[199, 599]'), '物理约束文本下界须在前：' + lineOf(ctx.physical_constraints, F.neg));
      assert.ok(lineOf(ctx.candidate_space, F.neg).includes('[199, 599]'), '候选槽位下界须在前：' + lineOf(ctx.candidate_space, F.neg));
      assert.ok(!JSON.stringify(des2).includes('200.5') && !JSON.stringify(des2).includes('400.5'), '负斜率字段规则原值不得出境');
    });

    test('⑦ 取不到干净变换（P0_BLOCK 屏蔽 / 无映射）：界值整条剔除，不回退原值', () => {
      const it = item(F.block);
      assert.ok(it, 'layer6 应有屏蔽字段条目');
      for (const end of ['min', 'max']) {
        assert.ok(typeof it.safe_range[end] !== 'number', `屏蔽字段界值不得是数值：${JSON.stringify(it.safe_range)}`);
      }
      assert.ok(!desJson.includes('11.5') && !desJson.includes('88.5'), '屏蔽字段字典界值不得出境');
      // 物理约束 / 候选槽位云端整条剔除
      assert.strictEqual(lineOf(cloudCtx.physical_constraints, F.block), '', '屏蔽字段物理约束行须剔除');
      assert.strictEqual(lineOf(cloudCtx.candidate_space, F.block), '', '屏蔽字段候选槽位行须剔除');
      // 无映射字段：mapBoundPair 返回 null
      assert.strictEqual(eb.mapBoundPair(() => null, 'nowhere', 1, 2), null);
      assert.strictEqual(eb.mapBoundPair((fc, v) => (v === 2 ? null : v), 'nowhere', 1, 2), null, '任一端取不到变换即整条剔除');
    });

    const rec = (code, lo, hi) => ({ field_code: code, suggested_range_min: lo, suggested_range_max: hi });
    const check = r => ruleEngineService.checkRestoredRecommendations(taskId, { recommendations: [r] });
    const hard = res => res.violations.filter(v => v.violation_level === 'HARD_VIOLATION');

    test('⑧ 第二道：被收窄区间外的建议被拦且 was_predisclosed=true；软规则越界不置真', () => {
      const res = check(rec(F.temp, 520, 560));
      assert.strictEqual(res.passed, false);
      const scoped = hard(res).filter(v => v.field_code === F.temp && v.rule_description.includes('提升管出口温度安全边界'));
      assert.ok(scoped.length >= 1, JSON.stringify(res.violations));
      assert.ok(scoped.every(v => v.was_predisclosed === true), '作用域硬规则的违规已随有效边界预披露：' + JSON.stringify(scoped));
      // 落在字典范围内、仅被规则收窄排除的值（下端 305 < 512.37）：同样已预披露。
      const low = hard(check(rec(F.temp, 305, 520))).filter(v => v.rule_description.includes('提升管出口温度安全边界'));
      assert.ok(low.length >= 1 && low.every(v => v.was_predisclosed === true), JSON.stringify(low));
      // 软规则：只警示，不置 was_predisclosed（软规则不进有效边界）。
      const soft = check(rec(F.free, 10.6, 20)).violations.filter(v => v.rule_description.includes('无规则参数提示范围'));
      assert.ok(soft.length >= 1 && soft.every(v => v.violation_level === 'SOFT_WARNING' && v.was_predisclosed !== true), JSON.stringify(soft));
    });

    test('⑨ 披露与校核等价：有效边界内放行，边界外一格被拦（披露的区间就是第二道执行的区间）', () => {
      const resolver = eb.createEffectiveBoundsResolver(db, P);
      const e = resolver.resolve(F.temp, DICT[F.temp][0], DICT[F.temp][1]);
      assert.deepStrictEqual([e.min, e.max, e.narrowed, e.conflict], [RULE_TEMP[0], RULE_TEMP[1], true, false]);
      assert.strictEqual(check(rec(F.temp, e.min, e.max)).passed, true, '有效边界端点含在内');
      assert.strictEqual(check(rec(F.temp, e.min - 0.01, e.max)).passed, false, '下端越出有效边界一格');
      assert.strictEqual(check(rec(F.temp, e.min, e.max + 0.01)).passed, false, '上端越出有效边界一格');
      const p = resolver.resolve(F.press, DICT[F.press][0], DICT[F.press][1]);
      assert.strictEqual(p.conflict, true, '无交集');
      assert.strictEqual(check(rec(F.press, 5, 8)).passed, false, '无交集字段任何区间都被拦');
      const f = resolver.resolve(F.free, DICT[F.free][0], DICT[F.free][1]);
      assert.deepStrictEqual([f.min, f.max, f.narrowed], [DICT[F.free][0], DICT[F.free][1], false], '软规则不参与有效边界');
    });

    test('⑪ 图谱六层包构建器（buildSixLayerPack）的 layer6 同源取有效边界；无交集同样不出境矛盾区间', () => {
      db.prepare("INSERT INTO cp_graph_nodes (node_id, display_name, node_code, node_type, parent_stage_code, parent_area_code, is_active, process_code) VALUES ('h19-n1','H19设备','H19-N1','reactor','h19s','h19a',1,?)").run(P);
      const addNodeMetric = db.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send) VALUES (?,?,?,1)');
      addNodeMetric.run('h19-n1', F.temp, 1);
      addNodeMetric.run('h19-n1', F.press, 2);
      addNodeMetric.run('h19-n1', F.free, 3);
      const pack = taskContextBuilder.buildSixLayerPack({ processCode: P, database: db });
      const six = pack.layer6_constraint_boundary;
      const t = six.find(x => x.field_code === F.temp);
      assert.deepStrictEqual(t.safe_range, { min: RULE_TEMP[0], max: RULE_TEMP[1] }, '六层包 layer6 应为有效边界：' + JSON.stringify(six));
      const p = six.find(x => x.field_code === F.press);
      assert.deepStrictEqual(p.safe_range, { min: null, max: null }, '无交集不出境矛盾区间');
      assert.strictEqual(p.safe_range_note, eb.EFFECTIVE_BOUNDS_CONFLICT_NOTE);
      const fr = six.find(x => x.field_code === F.free);
      assert.deepStrictEqual(fr.safe_range, { min: DICT[F.free][0], max: DICT[F.free][1] }, '软规则不收窄');
    });

    test('⑩ 接线：出境策略覆盖检查零问题；链尾与脚本长度上限', () => {
      const outbound = projection.projectOutboundIdentityPayload(taskId, desensitized);
      const serialized = JSON.stringify(outbound);
      assert.ok(serialized.includes(eb.EFFECTIVE_BOUNDS_CONFLICT_NOTE), '无可行区间说明随出境负载投影保留');
      assert.deepStrictEqual(coverage.inspectOutboundPolicyCoverage(taskId, outbound), []);
      const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      const chain = pkgJson.scripts['test:quality-gates-v68'];
      assert.ok(chain.includes('npm run test:v68-h19-effective-bounds-disclosure'), '新门必须接在 test:quality-gates-v68 链上（H18 起其后还有更晚的门）');
      assert.ok(pkgJson.scripts['test:v68-h19-effective-bounds-disclosure'], '脚本未登记');
      for (const [name, body] of Object.entries(pkgJson.scripts)) assert.ok(body.length <= 8000, `${name} 脚本 ${body.length} 字符超过 8000 上限`);
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    try { require(dist('main', 'database')).closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`[V68-H19-EFFECTIVE-BOUNDS] ${total - failed}/${total} 通过`);
    process.exit(failed ? 1 : 0);
  }
});
