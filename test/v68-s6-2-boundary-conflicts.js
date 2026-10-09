'use strict';

/**
 * V6.8 S6-2（R26）· 边界矛盾检查：只读、提示不阻断。
 *
 *   ① 六类矛盾各有夹具被检出、指向正确的参数 / 规则 / 编辑器：安全范围超出物理极值、上下限颠倒（安全范围 / 物理极值 / 约束规则）、
 *      约束规则界值超出物理极值、单位与字段规范单位不一致（字段 / 物理极值 / 连线设计流量）、可调参数缺少安全范围、
 *      无法自动校核的规则（H15 复核移交：DEGRADED / RULE_NOT_COMPILED 的展示面，含原因分类）
 *   ② 无矛盾夹具零误报（含 ℃ 与 °C 等价、全局元规则、他艺极值、停用行、端点相等）
 *   ③ 只读且不改读取方：前后库不变、无写语句、编译集哈希不变、没有任何读取方引用新服务
 *   ④ IPC：单一只读通道、严格入参、登录 + 工艺范围、preload 只暴露读
 *   ⑤ 参数边界页签：矛盾提示区与卡内提示是人话、转义、无字段编码 / 内联脚本 / 裸 JSON；零矛盾显示「没有发现」
 *   ⑥ 「在哪里改」各到正确编辑器；从组态检查点来时先切到规则与约束页再开编辑器
 *   ⑦ 组态检查出现「参数边界矛盾」一节；矛盾检查读不到 / 抛错时页签与组态检查照常工作（不阻断）
 *   ⑧ 分组标签（S6-1 复核移交）与 S5-3 审计页分组标题同一样式；样式与英文词条齐全
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { app, ipcMain } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const P = 'gate_cf';
const OK = 'gate_cf_ok';

function installFixture(db) {
  db.pragma('foreign_keys = OFF');
  for (const t of ['constraint_rules', 'industrial_limits', 'expression_rules', 'cp_graph_edges', 'cp_graph_nodes', 'cp_graph_area_defs']) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("DELETE FROM field_dictionary WHERE process_code IN (?, ?, 'gate_other') OR field_code LIKE 'cf\\_%' ESCAPE '\\' OR field_code LIKE 'ok\\_%' ESCAPE '\\'").run(P, OK);
  const fld = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, canonical_unit, process_code, safe_range_min, safe_range_max, constraint_type, is_manipulable, variable_role)
    VALUES (@c, @n, @u, @cu, @p, @lo, @hi, 'hard', @m, @vr)`);
  const f = (c, n, u, cu, p, lo, hi, m) => fld.run({ c, n, u, cu, p, lo, hi, m: m ? 1 : 0, vr: m ? 'MV' : null });
  // ── 有矛盾的工艺 ──
  f('cf_temp', '裂解温度', '℃', '℃', P, 300, 700, true);           // 安全范围上限 700 超出物理极值 0~600
  f('cf_press', '进料压力', 'MPa', 'MPa', P, 5, 2, true);           // 安全范围上下限颠倒
  f('cf_flow', '回流量', 't/h', 'kg/h', P, 0, 100, true);          // 字段单位 ≠ 规范单位；物理极值单位 m3/h ≠ 规范单位
  f('cf_free', '塔顶温度', '℃', '℃', P, null, null, true);        // 可调但两端皆缺
  f('cf_half', '回流比', '无量纲', '无量纲', P, 1, null, true);     // 可调但缺上限
  f('cf_level', '液位', '%', '%', P, 10, 90, false);               // 约束规则：界值超物理极值 / 上下限颠倒 / 各类无法自动校核
  f('cf_steam', '蒸汽流量', 'kg/h', null, P, 0, 10, false);         // 连线设计流量单位 t/h 与之不一致（无规范单位则以字段单位为准）
  f('cf_badlim', '坏极值量', 'u', 'u', P, 0, 10, false);           // 物理极值上下限颠倒
  f('cf_same', '定值量', 'u', 'u', P, 5, 5, false);                // 安全范围上下限相同：与编译器口径一致，也算颠倒
  f('cf_fine', '正常量', 'kg', 'kg', P, 10, 20, false);            // 一切正常：不得被检出
  f('cf_other', '他艺量', 'u', 'u', 'gate_other', 0, 100, true);   // 他艺：不得出现
  // ── 无矛盾的工艺（零误报）──
  f('ok_temp', '干净温度', '°C', '℃', OK, 100, 200, true);          // °C 与 ℃ 等价
  f('ok_press', '干净压力', 'MPa', 'MPa', OK, 1, 5, true);
  f('ok_edge', '端点相等', 'u', 'u', OK, 0, 10, false);            // 安全范围恰好等于物理极值：不算超出
  f('ok_free', '不可调无范围', 'u', 'u', OK, null, null, false);   // 不可调且无范围：不是矛盾
  f('ok_flow', '干净流量', 't/h', 't/h', OK, 0, 50, false);
  const lim = db.prepare('INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,?,?,?,?)');
  lim.run('cf_temp', '裂解温度极值', 0, 600, '℃', 1);
  lim.run('cf_press', '进料压力极值', 0, 10, 'MPa', 1);
  lim.run('cf_flow', '回流量极值', 0, 500, 'm3/h', 1);
  lim.run('cf_level', '液位极值', 0, 100, '%', 1);
  lim.run('cf_badlim', '坏极值', 9, 3, 'u', 1);
  lim.run('cf_steam', '蒸汽极值（停用）', 100, 200, 'kg/h', 0);
  lim.run('cf_other', '他艺极值', 600, 500, 'u', 1);           // 他艺字段的极值（且本身颠倒）：本工艺不得出现
  lim.run('ok_temp', '干净温度极值', 0, 400, '℃', 1);
  lim.run('ok_edge', '端点极值', 0, 10, 'u', 1);
  const rule = db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, enabled)
    VALUES (?,?,?,?,?,?,?,?, 'medium', ?, ?)`);
  rule.run('C1', '液位上限放宽规则', 'parameter_limit', 'metric', 'cf_level', '文本触发', 5, 130, 'block', 1);    // 上限 130 超出物理极值 0~100
  rule.run('C2', '液位颠倒规则', 'parameter_limit', 'metric', 'cf_level', '文本触发', 80, 20, 'warn', 1);          // 上下限颠倒
  rule.run('C3', '液位禁调规则', 'forbidden_adjustment', 'metric', 'cf_level', '文本触发', 0, 150, 'warn', 1);    // 无法自动校核：禁调（上下界是调整幅度，150 不能拿去和物理极值 0~100 比）
  rule.run('C4', '液位偏差规则', 'deviation_control', 'metric', 'cf_level', '文本触发', 1, 2, 'warn', 1);         // 无法自动校核：类型口径未知
  rule.run('C5', '反应区区域规则', 'parameter_limit', 'area', 'AREA_CF', '文本触发', 1, 9, 'warn', 1);           // 无法自动校核：作用范围不对应单个参数
  rule.run('C6', '液位描述规则', 'parameter_limit', 'metric', 'cf_level', '只是文字描述', null, null, 'warn', 1);  // 无法自动校核：没有数值上下界
  rule.run('C7', '液位坏表达式规则', 'parameter_limit', 'metric', 'cf_level', '{"t":"fn","name":"evil","args":[]}', 1, 9, 'warn', 1); // 无法自动校核：表达式不过校验
  rule.run('C8', '通用单次调整约束', 'forbidden_adjustment', 'global', '*', '文本触发', null, 20, 'block', 1);    // 全局元规则：不是取值边界，不参与任何检查
  rule.run('C9', '他艺字段规则', 'parameter_limit', 'metric', 'cf_other', '文本触发', 0, 9999, 'warn', 1);        // 他艺：不出现
  rule.run('C10', '停用规则', 'parameter_limit', 'metric', 'cf_level', '文本触发', 0, 9999, 'warn', 0);            // 停用：不出现
  rule.run('C11', '正常量规则', 'parameter_limit', 'metric', 'cf_fine', '文本触发', 12, 18, 'block', 1);           // 正常
  rule.run('C12', '干净温度规则', 'parameter_limit', 'metric', 'ok_temp', '文本触发', 120, 180, 'warn', 1);         // 正常
  rule.run('C13', '干净端点规则', 'parameter_limit', 'metric', 'ok_edge', '文本触发', 0, 10, 'warn', 1);           // 恰好等于极值
  rule.run('C14', '干净全局规则', 'sampling_policy', 'global', '*', '文本触发', 50, 5, 'warn', 1);                 // 全局元规则：即便数值像“颠倒”也不是取值边界
  const ex = db.prepare('INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled) VALUES (?,?,?,?,?)');
  const bin = (a, b) => JSON.stringify({ t: 'bin', op: '>', l: { t: 'field', code: a }, r: { t: 'field', code: b } });
  ex.run('坏表达式规则', P, '{"t":"fn","name":"evil","args":[]}', 'hard', 1);
  ex.run('温度高于压力', P, bin('cf_temp', 'cf_press'), 'hard', 1);
  ex.run('干净表达式', OK, bin('ok_temp', 'ok_press'), 'hard', 1);
  db.prepare("INSERT OR REPLACE INTO cp_graph_area_defs (area_code, area_name, process_code) VALUES ('AREA_CF','反应区',?)").run(P);
  const node = db.prepare(`INSERT INTO cp_graph_nodes (node_id, display_name, node_code, linked_field_code, parent_area_code, physical_constraints_json, is_active, process_code)
    VALUES (?,?,?,?,?,?,?,?)`);
  node.run('cn1', '一号反应器', 'R-901', null, 'AREA_CF', null, 1, P);
  node.run('cn2', '二号储罐', 'T-901', null, null, null, 1, P);
  node.run('on1', '干净一号', 'R-801', null, null, null, 1, OK);
  node.run('on2', '干净二号', 'T-801', null, null, null, 1, OK);
  const edge = db.prepare(`INSERT INTO cp_graph_edges (edge_id, from_node, to_node, flow_quantity, flow_unit, linked_flow_field_code, is_active)
    VALUES (?,?,?,?,?,?,?)`);
  edge.run('ce1', 'cn1', 'cn2', 5, 't/h', 'cf_steam', 1);     // 设计流量单位 t/h ≠ 蒸汽流量 kg/h
  edge.run('ce2', 'cn2', 'cn1', 5, 'm3/h', 'cf_steam', 0);   // 停用连线（单位也不一致）：不出现
  edge.run('oe1', 'on1', 'on2', 5, 't/h', 'ok_flow', 1);      // 单位一致
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s6-2-'));
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'conflicts.db'));
    const db = database.getDatabase();
    const { boundaryConflictService: svc } = require(dist('services', 'boundary-conflict-service'));
    const { constraintCompilerService: compiler } = require(dist('services', 'constraint-compiler-service'));

    installFixture(db);
    const TABLES = ['field_dictionary', 'industrial_limits', 'constraint_rules', 'expression_rules', 'cp_graph_nodes', 'cp_graph_edges'];
    const snap = () => JSON.stringify(TABLES.map(t => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()));
    const before = snap();
    const changes0 = db.prepare('SELECT total_changes() AS n').get().n;
    const hash0 = compiler.compileForProcess(P, { operation: 'INSPECT' }, db).content_sha256;
    const view = plain(svc.check(P, db));
    const after = snap();
    const changes1 = db.prepare('SELECT total_changes() AS n').get().n;
    const hash1 = compiler.compileForProcess(P, { operation: 'INSPECT' }, db).content_sha256;
    const of = (kind) => view.conflicts.filter(c => c.kind === kind);
    const sig = (c) => `${c.kind}|${c.field_code || '-'}|${c.subject}|${c.subject_name || '-'}`;

    // ① 六类矛盾 ───────────────────────────────────────────────────────────
    await test('① 安全范围超出物理极值：指向裂解温度，带安全范围与物理极值、只有上端越界；端点相等 / 他艺 / 停用不算', () => {
      const hits = of('safe_beyond_physical');
      assert.deepStrictEqual(hits.map(sig), ['safe_beyond_physical|cf_temp|safe_range|-']);
      const c = hits[0];
      assert.strictEqual(c.field_name, '裂解温度');
      assert.deepStrictEqual([c.lower, c.upper, c.ref_lower, c.ref_upper, c.side], [300, 700, 0, 600, 'upper']);
      assert.deepStrictEqual(plain(c.editor), { kind: 'field_dictionary', field_code: 'cf_temp' });
    });

    await test('① 上下限颠倒：安全范围（含上下限相同）、物理极值、约束规则各一条，各指向正确对象与编辑器；他艺字段的颠倒极值不出现', () => {
      const hits = of('bounds_inverted');
      assert.deepStrictEqual(hits.map(sig).sort(), [
        'bounds_inverted|cf_badlim|physical_limit|坏极值',
        'bounds_inverted|cf_level|constraint_rule|液位颠倒规则',
        'bounds_inverted|cf_press|safe_range|-',
        'bounds_inverted|cf_same|safe_range|-',
      ]);
      const safe = hits.find(c => c.field_code === 'cf_press');
      assert.deepStrictEqual([safe.lower, safe.upper], [5, 2]); assert.strictEqual(safe.editor.kind, 'field_dictionary');
      assert.deepStrictEqual(hits.find(c => c.field_code === 'cf_same') && [hits.find(c => c.field_code === 'cf_same').lower, hits.find(c => c.field_code === 'cf_same').upper], [5, 5], '上下限相同也算');
      const lim = hits.find(c => c.subject === 'physical_limit');
      assert.deepStrictEqual([lim.lower, lim.upper], [9, 3]); assert.strictEqual(lim.editor.kind, 'industrial_limit'); assert.strictEqual(lim.editor.param_code, 'cf_badlim');
      const r = hits.find(c => c.subject === 'constraint_rule');
      assert.deepStrictEqual([r.lower, r.upper], [80, 20]);
      assert.deepStrictEqual(plain(r.editor), { kind: 'constraint_rule', rule_id: db.prepare("SELECT id FROM constraint_rules WHERE rule_code='C2'").get().id });
    });

    await test('① 约束规则界值超出物理极值：只比取值边界类规则，指向规则与参数；禁调类（调整幅度）、全局元规则、他艺、停用不比', () => {
      const hits = of('rule_beyond_physical');
      assert.deepStrictEqual(hits.map(sig), ['rule_beyond_physical|cf_level|constraint_rule|液位上限放宽规则']);
      const c = hits[0];
      assert.deepStrictEqual([c.lower, c.upper, c.ref_lower, c.ref_upper, c.side], [5, 130, 0, 100, 'upper']);
      assert.strictEqual(c.editor.rule_id, db.prepare("SELECT id FROM constraint_rules WHERE rule_code='C1'").get().id);
    });

    await test('① 单位与字段规范单位不一致：字段自己的单位、物理极值的单位、连线设计流量的单位各一条；停用连线不算', () => {
      const hits = of('unit_mismatch');
      assert.deepStrictEqual(hits.map(sig).sort(), [
        'unit_mismatch|cf_flow|field_unit|-',
        'unit_mismatch|cf_flow|physical_limit|回流量极值',
        'unit_mismatch|cf_steam|edge_flow_unit|一号反应器 → 二号储罐',
      ]);
      const field = hits.find(c => c.subject === 'field_unit');
      assert.deepStrictEqual([field.unit, field.ref_unit], ['t/h', 'kg/h']);
      const lim = hits.find(c => c.subject === 'physical_limit');
      assert.deepStrictEqual([lim.unit, lim.ref_unit], ['m3/h', 'kg/h']); assert.strictEqual(lim.editor.kind, 'industrial_limit');
      const edge = hits.find(c => c.subject === 'edge_flow_unit');
      assert.deepStrictEqual([edge.unit, edge.ref_unit], ['t/h', 'kg/h']); assert.deepStrictEqual(plain(edge.editor), { kind: "graph_node", node_id: "cn1", focus: "edge_design", edge_id: plain(edge.editor).edge_id }); assert.ok(plain(edge.editor).edge_id);
    });

    await test('① 可调参数缺少安全范围：两端皆缺 / 缺上限各一条；不可调的无范围参数不算', () => {
      const hits = of('manipulable_no_range');
      assert.deepStrictEqual(hits.map(sig).sort(), ['manipulable_no_range|cf_free|safe_range|-', 'manipulable_no_range|cf_half|safe_range|-']);
      assert.strictEqual(hits.find(c => c.field_code === 'cf_free').side, 'both');
      assert.strictEqual(hits.find(c => c.field_code === 'cf_half').side, 'upper');
    });

    await test('① 无法自动校核的规则（H15 复核移交）：六种原因各一条，人话原因分类；全局元规则、他艺、停用不算；表达式规则解析失败也列出', () => {
      const hits = of('rule_uncheckable');
      const byName = Object.fromEntries(hits.map(c => [c.subject_name, c.reason]));
      assert.deepStrictEqual(byName, {
        '液位禁调规则': 'adjustment_semantics',
        '液位偏差规则': 'type_unsupported',
        '反应区区域规则': 'scope_not_bindable',
        '液位描述规则': 'no_bounds',
        '液位坏表达式规则': 'expression_invalid',
        '坏表达式规则': 'expression_invalid',
      });
      assert.strictEqual(hits.find(c => c.subject_name === '坏表达式规则').editor.kind, 'expression_rule');
      assert.strictEqual(hits.find(c => c.subject_name === '液位禁调规则').editor.kind, 'constraint_rule');
      // 与编译集同一事实：每条无法校核的约束规则在编译集里都带 RULE_NOT_COMPILED 或不可验证原因
      const set = plain(compiler.compileForProcess(P, { operation: 'INSPECT' }, db));
      assert.ok(set.status === 'DEGRADED' || set.status === 'BLOCKED', set.status);
      assert.strictEqual(view.constraint_set_status, set.status);
    });

    await test('① 总览：只多不少地汇总计数；正常的参数与规则一条都不出现', () => {
      assert.strictEqual(view.process_code, P);
      assert.deepStrictEqual(view.counts, { bounds_inverted: 4, safe_beyond_physical: 1, rule_beyond_physical: 1, unit_mismatch: 3, manipulable_no_range: 2, rule_uncheckable: 6 });
      assert.strictEqual(view.conflicts.length, 17);
      const text = JSON.stringify(view);
      for (const clean of ['cf_fine', '正常量', '正常量规则', 'cf_other', '他艺', '停用规则', '通用单次调整约束']) assert.ok(!text.includes(clean), '不得出现 ' + clean);
      assert.strictEqual(new Set(view.conflicts.map(c => c.conflict_id)).size, view.conflicts.length, '矛盾 id 唯一');
      assert.deepStrictEqual(plain(svc.check(P, db)), view, '同一事实重复检查结果一致');
    });

    // ② 零误报 ─────────────────────────────────────────────────────────────
    await test('② 无矛盾夹具零误报：℃ 与 °C 等价、端点相等、全局元规则、不可调无范围、一致的连线单位、干净表达式', () => {
      const clean = plain(svc.check(OK, db));
      assert.deepStrictEqual(clean.conflicts, []);
      assert.deepStrictEqual(clean.counts, { bounds_inverted: 0, safe_beyond_physical: 0, rule_beyond_physical: 0, unit_mismatch: 0, manipulable_no_range: 0, rule_uncheckable: 0 });
      // 夹具确有“看起来可疑”的东西：这些才是误报的候选
      assert.ok(db.prepare("SELECT 1 FROM constraint_rules WHERE rule_code='C14' AND lower_bound > upper_bound").get(), '全局元规则的数值颠倒但不是取值边界');
      assert.ok(db.prepare("SELECT 1 FROM field_dictionary WHERE field_code='ok_temp' AND unit <> canonical_unit").get(), '°C 与 ℃ 写法不同');
    });

    await test('② 空库 / 未登记工艺不抛错，返回零矛盾；入参不合法才抛', () => {
      assert.deepStrictEqual(plain(svc.check('no_such_process', db)).conflicts, []);
      assert.throws(() => svc.check('', db), /process_code/);
      assert.throws(() => svc.check(123, db), /process_code/);
    });

    // ③ 只读 / 读取方不变 ───────────────────────────────────────────────────
    await test('③ 只读且不改约束集：检查前后相关表内容不变、没有产生任何写入、编译集哈希不变；服务源码无写语句', () => {
      assert.strictEqual(before, after); assert.strictEqual(changes0, changes1); assert.strictEqual(hash0, hash1);
      const src = read('src', 'services', 'boundary-conflict-service.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.ok(!/\.run\(|\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bREPLACE\b|\.exec\(/.test(src), '服务不得含写语句');
    });

    await test('③ 读取方零变化：规则引擎 / 脱敏 / 提示词 / 放大推演 / 约束编译 / 决策流水线 / 参数边界卡服务都不引用新服务；新服务只被一条只读通道引用', () => {
      const users = [];
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.ts$/.test(e.name) && /boundary-conflict-service/.test(fs.readFileSync(p, 'utf8'))) users.push(path.relative(root, p).replace(/\\/g, '/')); } };
      walk(path.join(root, 'src'));
      assert.deepStrictEqual(users.sort(), ['src/main/ipc/rule.ts']);
      for (const f of ['rule-engine-service', 'prompt-rendering-service', 'scaleup-service', 'constraint-compiler-service', 'decision-pipeline-orchestrator', 'parameter-boundary-card-service']) {
        assert.ok(!/boundary-conflict/.test(read('src', 'services', f + '.ts')), f);
      }
      assert.ok(!/boundary-conflict/.test(read('src', 'services', 'outbound', 'outbound-policy-coverage.ts')));
    });

    // ④ IPC ────────────────────────────────────────────────────────────────
    await test('④ IPC：单一只读通道；严格入参；未登录与无工艺范围被拒；失败走错误信封不抛；preload 只暴露读', async () => {
      const ruleSrc = read('src', 'main', 'ipc', 'rule.ts');
      const channels = [...ruleSrc.matchAll(/ipcMain\.handle\('(rule:[A-Za-z]*Conflict[A-Za-z]*)'/g)].map(m => m[1]);
      assert.deepStrictEqual(channels, ['rule:getBoundaryConflicts']);
      const h = ruleSrc.slice(ruleSrc.indexOf("ipcMain.handle('rule:getBoundaryConflicts'"));
      assert.ok(/ctx\.requireAuth\(\)/.test(h.slice(0, 900)) && /assertProcessScope\(/.test(h.slice(0, 900)) && /\.strict\(\)/.test(h.slice(0, 600)));
      const pre = read('src', 'main', 'preload.ts');
      assert.ok(/getBoundaryConflicts: \(process_code: string\) => ipcRenderer\.invoke\('rule:getBoundaryConflicts', \{ process_code \}\)/.test(pre));
      assert.ok(!/rule:[a-zA-Z]*Conflict[a-zA-Z]*(Save|Update|Delete|Set|Resolve|Fix)/.test(pre + ruleSrc));
      const ruleMod = require(dist('main', 'ipc', 'rule'));
      const handlers = new Map(); const orig = ipcMain.handle;
      let user = { id: 1, username: 'u', display_name: 'U', role: 'admin' }; let authed = true;
      const ctx = { mainWindowId: null, requireAuth() { if (!authed) throw new Error('未登录'); }, assertEntityAccess() {}, requireAdmin() {}, currentUser: () => user, sensitiveIpcLimiter: { tryRemoveTokens: () => true } };
      try { ipcMain.handle = (c, fn) => handlers.set(c, fn); ruleMod.registerRuleHandlers(ctx); } finally { ipcMain.handle = orig; }
      const call = (raw) => handlers.get('rule:getBoundaryConflicts')({ sender: { id: 1 } }, raw);
      const ok = await call({ process_code: P });
      assert.strictEqual(ok.ok, true); assert.strictEqual(ok.data.conflicts.length, view.conflicts.length);
      assert.strictEqual((await call({ process_code: P, extra: 1 })).ok, false, '严格入参');
      assert.strictEqual((await call({})).ok, false);
      authed = false; assert.strictEqual((await call({ process_code: P })).ok, false, '未登录'); authed = true;
      user = { id: 99999, username: 'op', display_name: 'O', role: 'operator' };
      const denied = await call({ process_code: P }); assert.strictEqual(denied.ok, false, '无工艺范围的操作员'); assert.strictEqual(denied.errorCode, 'ENTITY_ACCESS_DENIED');
    });

    // ⑤ 参数边界页签 ───────────────────────────────────────────────────────
    const cardsView = {
      process_code: P, constraint_set: { status: 'DEGRADED', content_sha256: 'x', constraint_count: 1 }, process_items: [],
      cards: [
        { field_code: 'cf_temp', field_name: '裂解温度', unit: '℃', manipulable: true, items: [] },
        { field_code: 'cf_fine', field_name: '正常量', unit: 'kg', manipulable: false, items: [{ item_id: 'safe_range|cf_fine', type: 'safe_range', hard: true, problem: null, lower: 10, upper: 20, unit: 'kg', source_name: null, hit_action: null, edge: null, compiled: true, source: { source_type: 'field_dictionary', source_id: 'cf_fine' }, editor: { kind: 'field_dictionary', field_code: 'cf_fine' } }] },
      ],
    };
    const mkEnv = (conflictsImpl, pageId) => {
      const el = { innerHTML: '', querySelector: () => null };
      const bodyHost = { innerHTML: '' };
      const calls = { render: [], il: [], rule: [], expr: [], switched: [], closed: 0 };
      const api = {
        graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: P, process_name: '门禁工艺' }] }) },
        rule: { getParameterBoundaryCards: async () => ({ ok: true, data: cardsView }), getBoundaryConflicts: conflictsImpl },
      };
      const active = pageId === 'page-rules-center';
      const r = loadRenderer(['src/renderer/pages/page-rules-center.js'], {
        getPageContentEl: () => el, showSkeleton: () => {}, switchPage: (p) => calls.switched.push(p), closeModal: () => { calls.closed++; },
        gwToolbar: (o) => '<div class="toolbar">' + (o.filters || []).join('') + '</div>',
        gwEmpty: (o) => '<div class="gw-empty">' + (o.title || '') + (o.desc || '') + '</div>',
        gwDataTable: () => '', gwTag: () => '',
        document: { getElementById: (id) => (id === 'bcBody' ? bodyHost : (id === 'page-rules-center' ? { classList: { contains: (c) => c === 'active' && active } } : null)) },
        window: { api },
      });
      return { r, el, bodyHost, calls };
    };
    const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
    const env = mkEnv(async () => ({ ok: true, data: view }), 'page-rules-center');
    let renderErr = null;
    try { await env.r.context.renderRulesCenter(); } catch (e) { renderErr = e; }
    const html = env.el.innerHTML;
    const vis = text(html);

    await test('⑤ 页签顶部出现矛盾提示区：总数、六类分组标题、逐条人话（含数值与单位），指向对应参数 / 规则', () => {
      assert.ifError(renderErr);
      assert.ok(html.includes('data-bc-conflicts="17"'));
      assert.ok(vis.includes('发现 17 处边界矛盾，仅作提示，不影响使用'));
      for (const title of ['上下限颠倒（4）', '安全范围超出物理极值（1）', '约束规则界值超出物理极值（1）', '单位与规范单位不一致（3）', '可调参数缺少安全范围（2）', '无法自动校核的规则（6）']) assert.ok(vis.includes(title), title);
      const must = [
        '「裂解温度」的安全范围 300 ~ 700 ℃ 超出了物理极值 0 ~ 600 ℃',
        '「进料压力」的安全范围上限 2 不大于下限 5，这个范围没法用',
        '「定值量」的安全范围上限 5 不大于下限 5，这个范围没法用',
        '「坏极值量」的物理极值上限 3 不大于下限 9，这个极值没有意义',
        '规则「液位颠倒规则」（作用于「液位」）的上限 20 不大于下限 80',
        '规则「液位上限放宽规则」给「液位」定的界值 5 ~ 130 % 超出了物理极值 0 ~ 100 %',
        '「回流量」填写的单位 t/h 与字段规范单位 kg/h 不一致',
        '「回流量」的物理极值单位 m3/h 与字段规范单位 kg/h 不一致',
        '连线「一号反应器 → 二号储罐」的设计流量单位 t/h 与「蒸汽流量」的规范单位 kg/h 不一致',
        '「塔顶温度」是可调参数，但没有设置安全范围',
        '「回流比」是可调参数，但没有设置安全范围的上限',
        '规则「液位禁调规则」无法自动校核：禁调类规则的上下界是调整幅度，不是取值边界。这类规则只能靠人工把关，不计为已通过',
        '规则「液位偏差规则」无法自动校核：这类规则的上下界含义尚未约定',
        '规则「反应区区域规则」无法自动校核：规则的作用范围没有对应到某一个参数',
        '规则「液位描述规则」无法自动校核：规则没有数值上下界，触发条件只是文字描述',
        '规则「液位坏表达式规则」无法自动校核：触发条件的表达式无法通过校验',
        '规则「坏表达式规则」无法自动校核',
      ];
      for (const s of must) assert.ok(vis.includes(s), '缺少：' + s);
    });

    await test('⑤ 卡内提示：与某参数有关的矛盾也显示在它的卡里；没有矛盾的卡里没有', () => {
      const cards = html.split('<div class="bc-card"').slice(1);
      const temp = cards.find(c => c.includes('裂解温度'));
      assert.ok(temp && /bc-conflict" data-bc-conflict="safe_beyond_physical"/.test(temp), '裂解温度卡内');
      const fine = cards.find(c => c.includes('正常量'));
      assert.ok(fine && !fine.includes('data-bc-conflict='), '正常量卡内不得有矛盾提示');
    });

    await test('⑤ 安全：名称一律转义、不露字段编码 / 工艺编码、无内联脚本、无裸 JSON；提示区本身不含「阻断」字样', () => {
      const evil = view.conflicts.map(c => ({ ...c, field_name: c.field_name ? '<b>x</b>' + c.field_name : c.field_name, subject_name: c.subject_name ? '<i>y</i>' + c.subject_name : c.subject_name }));
      const e2 = mkEnv(async () => ({ ok: true, data: { ...view, conflicts: evil } }), 'page-rules-center');
      return e2.r.context.renderRulesCenter().then(() => {
        const h = e2.el.innerHTML;
        assert.ok(!h.includes('<b>x</b>') && !h.includes('<i>y</i>') && h.includes('&lt;b&gt;x&lt;/b&gt;'));
        const v = text(h);
        for (const code of ['cf_temp', 'cf_press', 'cf_flow', 'cf_level', 'gate_cf', 'R-901', 'C1', 'bounds_inverted', 'adjustment_semantics']) assert.ok(!v.includes(code), '可见文字不得露出 ' + code);
        assert.ok(!/\son[a-z]+=/i.test(h) && !/javascript:/i.test(h));
        assert.ok(!/[{]\s*"/.test(v));
        assert.ok(!v.includes('阻断') && !v.includes('禁止保存'), '只提示，文案不得暗示会拦住什么');
      });
    });

    await test('⑤ 零矛盾：显示「没有发现边界矛盾」，不出现分组与「在哪里改」提示行', async () => {
      const e = mkEnv(async () => ({ ok: true, data: plain(svc.check(OK, db)) }), 'page-rules-center');
      await e.r.context.renderRulesCenter();
      assert.ok(e.el.innerHTML.includes('data-bc-conflicts="0"') && text(e.el.innerHTML).includes('没有发现边界矛盾'));
      assert.ok(!e.el.innerHTML.includes('data-bc-conflict-group'));
    });

    // ⑥ 在哪里改 ──────────────────────────────────────────────────────────
    // 复用已渲染的页面（含索引）：先在 stub 环境里渲染一次再取下标
    const prep = async (pageId) => {
      const e = mkEnv(async () => ({ ok: true, data: view }), pageId);
      await e.r.context.renderRulesCenter();
      e.pageHtml = e.el.innerHTML;
      // 之后的 renderRulesCenter 换成桩，避免再走真实渲染
      e.r.context.renderRulesCenter = async () => { e.calls.render.push(e.r.context._rulesCenterTab); };
      e.r.window.editIndustrialLimit = (...a) => e.calls.il.push(a);
      e.r.window.showEditRuleModal = (id) => e.calls.rule.push(id);
      e.r.window.showExpressionRuleModal = (id) => e.calls.expr.push(id);
      return e;
    };
    const rowIdx = (e, kind, textPart) => {
      const segs = e.pageHtml.split('<div class="bc-conflict" data-bc-conflict="').slice(1);
      const hit = segs.find(s => s.startsWith(kind + '"') && text(s).includes(textPart));
      assert.ok(hit, kind + ' ' + textPart);
      return String(/data-act="rules.boundaryConflictEdit" data-arg="(\d+)"/.exec(hit)[1]);
    };

    await test('⑥ 在规则与约束页内点「在哪里改」：字段 → 工艺组态字段编辑器（带工艺）；物理极值 → 物理极值页签并带原值；约束规则 / 表达式规则 → 各自页签编辑该条', async () => {
      const e = await prep('page-rules-center');
      await e.r.actions['rules.boundaryConflictEdit'](rowIdx(e, 'safe_beyond_physical', '裂解温度'));
      assert.deepStrictEqual(plain(e.r.window._pgPendingFieldEdit), { processCode: P, fieldCode: 'cf_temp' });
      assert.deepStrictEqual(e.calls.switched, ['page-process-graph']);
      await e.r.actions['rules.boundaryConflictEdit'](rowIdx(e, 'bounds_inverted', '坏极值量')); await new Promise(r => setTimeout(r, 5));
      assert.strictEqual(e.calls.render.pop(), 'industrial_limits'); assert.deepStrictEqual(plain(e.calls.il[0]), ['cf_badlim', '坏极值', 9, 3, 'u']);
      await e.r.actions['rules.boundaryConflictEdit'](rowIdx(e, 'rule_beyond_physical', '液位上限放宽规则')); await new Promise(r => setTimeout(r, 5));
      assert.strictEqual(e.calls.render.pop(), 'rules'); assert.strictEqual(e.calls.rule[0], db.prepare("SELECT id FROM constraint_rules WHERE rule_code='C1'").get().id);
      await e.r.actions['rules.boundaryConflictEdit'](rowIdx(e, 'rule_uncheckable', '坏表达式规则')); await new Promise(r => setTimeout(r, 5));
      assert.strictEqual(e.calls.render.pop(), 'expression_rules'); assert.strictEqual(e.calls.expr[0], db.prepare("SELECT id FROM expression_rules WHERE name='坏表达式规则'").get().id);
      await e.r.actions['rules.boundaryConflictEdit'](rowIdx(e, 'unit_mismatch', '连线'));
      assert.strictEqual(e.r.window._pgPendingSelectNodeId, 'cn1');
      assert.strictEqual(e.calls.closed, 5, '每次点击先关闭可能开着的弹窗');
      await e.r.actions['rules.boundaryConflictEdit']('9999'); // 失效下标：只提示不抛
    });

    await test('⑥ 从组态检查弹窗点来（当前不在规则与约束页）：规则 / 极值 / 表达式编辑器先切页再等渲染完成后打开；字段与设备直接去工艺组态', async () => {
      const e = await prep('page-process-graph');
      e.r.context._rulesBoundaryProcess = 'some_other_process'; // 用户上次在参数边界页签停在别的工艺
      await e.r.actions['rules.boundaryConflictEdit'](rowIdx(e, 'rule_beyond_physical', '液位上限放宽规则'));
      assert.deepStrictEqual(e.calls.switched, ['page-rules-center'], '先切到规则与约束页');
      assert.strictEqual(e.r.window._rcPendingEditor.kind, 'constraint_rule', '编辑器待办挂起');
      assert.strictEqual(e.calls.rule.length, 0, '页面还没渲染好，不得提前开编辑器');
      assert.strictEqual(e.r.context._rulesBoundaryProcess, P);
      // 真实 renderRulesCenter 渲染完成后消费待办
      const e2 = mkEnv(async () => ({ ok: true, data: view }), 'page-process-graph');
      e2.r.window.showEditRuleModal = (id) => e2.calls.rule.push(id);
      e2.r.context._renderRulesListTab = async () => {}; // 约束规则页签本身的渲染不是本断言的对象
      e2.r.window._rcPendingEditor = { kind: 'constraint_rule', rule_id: 77 };
      await e2.r.context.renderRulesCenter();
      assert.deepStrictEqual(e2.calls.rule, [77]); assert.strictEqual(e2.r.window._rcPendingEditor, null, '用后清空');
      await e.r.actions['rules.boundaryConflictEdit'](rowIdx(e, 'safe_beyond_physical', '裂解温度'));
      assert.deepStrictEqual(e.calls.switched, ['page-rules-center', 'page-process-graph']);
    });

    // ⑦ 组态检查 + 不阻断 ───────────────────────────────────────────────────
    const graphSrc = read('src', 'renderer', 'pages', 'page-process-graph.js').replace(/\r\n/g, '\n');
    const s0 = graphSrc.indexOf('window.pgRunConfigCheck = async function');
    const configFn = graphSrc.slice(s0, graphSrc.indexOf('\n};\n', s0) + 4);
    const runConfigCheck = async (conflictsImpl) => {
      const modals = []; const toasts = [];
      const boundaryHtml = env.r.window.boundaryConflictsHtml;
      const w = { api: { graph: { getReadiness: async () => ({ ok: true, data: {} }), validatePhysics: async () => ({ ok: true, data: {} }) }, rule: { getBoundaryConflicts: conflictsImpl } }, boundaryConflictsHtml: boundaryHtml };
      const ctx = vm.createContext({
        window: w, _pgCurrentProcessCode: P, t: (x) => x, escapeHtml: (x) => String(x), gwAction: (n) => `data-act="${n}"`, gwApiErr: (r, f) => f,
        _pgReadinessCheckHtml: () => '<div>readiness</div>', _pgPhysicsCheckHtml: () => '<div>physics</div>',
        showModal: (title, body) => modals.push({ title, body }), showToast: (m, ty) => toasts.push([m, ty]),
      });
      vm.runInContext(configFn, ctx);
      await w.pgRunConfigCheck();
      return { modals, toasts };
    };
    await test('⑦ 组态检查出现「参数边界矛盾」一节，内容与页签同一份人话与「在哪里改」', async () => {
      assert.ok(/getBoundaryConflicts\(_pgCurrentProcessCode\)/.test(configFn), '组态检查按当前工艺取矛盾');
      const r = await runConfigCheck(async () => ({ ok: true, data: view }));
      assert.strictEqual(r.modals.length, 1);
      const body = r.modals[0].body;
      assert.ok(body.includes('data-pg-config-boundary') && body.includes('参数边界矛盾') && body.includes('data-bc-conflicts="17"'));
      assert.ok(text(body).includes('「裂解温度」的安全范围 300 ~ 700 ℃ 超出了物理极值 0 ~ 600 ℃'));
      assert.ok(body.includes('data-act="rules.boundaryConflictEdit"'));
      const idxReadiness = body.indexOf('readiness'); const idxPhysics = body.indexOf('physics'); const idxBoundary = body.indexOf('data-pg-config-boundary');
      assert.ok(idxReadiness >= 0 && idxPhysics > idxReadiness && idxBoundary > idxPhysics, '原两节在前，矛盾一节在后');
    });
    await test('⑦ 不阻断：矛盾检查失败 / 抛错 / 未提供时，组态检查照常弹出（只是少一节）；参数边界页签照常渲染卡片', async () => {
      for (const impl of [async () => { throw new Error('boom'); }, async () => ({ ok: false, error: 'x' }), undefined]) {
        const r = await runConfigCheck(impl);
        assert.strictEqual(r.modals.length, 1, '组态检查仍弹出'); assert.ok(!r.modals[0].body.includes('data-pg-config-boundary'));
        assert.ok(r.modals[0].body.includes('readiness') && r.modals[0].body.includes('physics'));
        assert.deepStrictEqual(r.toasts, []);
        const e = mkEnv(impl, 'page-rules-center');
        await e.r.context.renderRulesCenter();
        assert.strictEqual((e.el.innerHTML.match(/data-bc-card/g) || []).length, 2, '卡片照常');
        assert.ok(!e.el.innerHTML.includes('data-bc-conflicts'));
      }
    });
    await test('⑦ 不阻断：服务端没有任何地方因矛盾而拒绝 / 中止——检查结果只经只读通道返回，约束集状态与流水线不读它（见 ③）；有矛盾的工艺仍可照常编译并给出同一约束集', () => {
      const set = plain(compiler.compileForProcess(P, { operation: 'INSPECT' }, db));
      assert.strictEqual(set.content_sha256, hash0);
      assert.ok(view.conflicts.length > 0 && set.constraints.length > 0);
    });

    // ⑧ 样式与词条 ─────────────────────────────────────────────────────────
    await test('⑧ 分组标签（S6-1 复核移交）：与 S5-3 审计页同一类、同一写法（presentation、无动作、不可聚焦），页签条同一布局', () => {
      const bar = html.slice(html.indexOf('<div class="audit-tabs"'), html.indexOf('物理极值管理') + 20);
      const rulesGroup = /<span class="audit-tab-group-title" role="presentation" data-audit-group="config">按规则类型查看<\/span>/.exec(bar);
      assert.ok(rulesGroup, bar);
      assert.ok(!/tabindex|data-act|onclick|<button/.test(rulesGroup[0]));
      const audit = read('src', 'renderer', 'pages', 'page-audit-center.js');
      assert.ok(/'<span class="audit-tab-group-title" role="presentation" data-audit-group="'/.test(audit), '审计页的分组标题写法');
      const rulesBarTag = /<div class="audit-tabs"[^>]*>/.exec(html)[0]; const auditBarTag = /var tabBar = '(<div class="audit-tabs"[^>]*>)/.exec(audit)[1];
      assert.strictEqual(rulesBarTag, auditBarTag, '页签条同一布局');
      const css = read('src', 'renderer', 'styles.css');
      const rule = /\.audit-tab-group-title \{([^}]*)\}/.exec(css)[1];
      assert.ok(/pointer-events: none/.test(rule) && /cursor: default/.test(rule) && /font-size: calc\(10px/.test(rule), '不可点、无悬停、小号');
      assert.ok(!/\.audit-tab-group-title:hover/.test(css));
    });
    await test('⑧ 样式与英文词条：渲染用到的 bc- 类都有样式；用到的中文词条英文齐全', () => {
      const css = read('src', 'renderer', 'styles.css');
      const used = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)).filter(c => /^bc-/.test(c)));
      for (const c of ['bc-conflicts', 'bc-conflicts-note', 'bc-conflict-group', 'bc-conflict', 'bc-conflict-text']) assert.ok(used.has(c), '页面应渲染 ' + c);
      assert.ok(/bc-conflicts--clear/.test(css));
      for (const c of used) assert.ok(new RegExp('\\.' + c + '(?![\\w-])').test(css), '缺样式 ' + c);
      const sb = { window: {} }; vm.createContext(sb); vm.runInContext(read('src', 'renderer', 'locales', 'en.js'), sb);
      const dict = sb.window.__I18N_EN;
      const src = read('src', 'renderer', 'pages', 'page-rules-center.js');
      const block = src.slice(src.indexOf('V6.8 S6-2 边界矛盾检查'), src.indexOf('function _bcRowHtml'));
      const keys = new Set([...block.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map(m => m[1]).filter(k => /[一-龥]/.test(k)));
      assert.ok(keys.size >= 20, '矛盾提示的词条数 ' + keys.size);
      for (const k of keys) assert.ok(dict[k], '缺英文词条：' + k);
      const graph = read('src', 'renderer', 'pages', 'page-process-graph.js');
      assert.ok(graph.includes("t('参数边界矛盾')") && dict['参数边界矛盾']);
      assert.ok(dict['没有发现边界矛盾'] && dict['发现 {n} 处边界矛盾，仅作提示，不影响使用']);
    });

    console.log(`V6.8 S6-2 边界矛盾检查 ${total - failed}/${total}`);
  } catch (error) {
    failed++; console.error(error && error.stack || error);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
  app.exit(failed ? 1 : 0);
});
