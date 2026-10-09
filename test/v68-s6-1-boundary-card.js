'use strict';

/**
 * V6.8 S6-1（R26）· 参数边界卡：「规则与约束」页默认页签，按参数只读汇总六类边界来源。
 *
 *   ① 汇总与各来源逐项一致（真实隔离库夹具，逐类对照原表）：字段安全范围 / 物理极值 / 约束规则 / 表达式规则 /
 *      节点物理约束 / 连线设计参数 / 单步最大调整量 / 是否可调；跨工艺、停用、失效行不进卡
 *   ② 合法性以 compileForProcess 为准：上下界无效 / 范围冲突 / 表达式不可验证 / 设备设置不可读
 *   ③ 只读：汇总前后库内容不变，服务源码无写语句；没有任何读取方引用新服务（规则引擎、脱敏、提示词、放大推演行为零变化）
 *   ④ IPC：单一只读通道，登录 + 工艺范围校验 + 严格入参；preload 只暴露读
 *   ⑤ 渲染：默认页签 = 参数边界，原三页签保留在「按规则类型查看」下；卡片人语、转义、无内联脚本、无字段编码
 *   ⑥ 「在哪里改」：五类编辑器各跳到正确目标；工艺组态消费待办；驾驶舱草稿规则待办仍落在约束规则列表
 *   ⑦ 样式与英文词条齐全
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
const P = 'gate_bc';

function installFixture(db) {
  db.pragma('foreign_keys = OFF');
  for (const t of ['constraint_rules', 'industrial_limits', 'expression_rules', 'cp_graph_edges', 'cp_graph_nodes', 'cp_graph_area_defs']) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("DELETE FROM field_dictionary WHERE process_code IN (?, 'gate_other') OR field_code LIKE 'bc\\_%' ESCAPE '\\'").run(P);
  const fld = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code, safe_range_min, safe_range_max, constraint_type, is_manipulable, max_step_change, variable_role)
    VALUES (@c, @n, @u, @p, @lo, @hi, @ct, @m, @st, @vr)`);
  const f = (c, n, u, p, lo, hi, ct, m, st) => fld.run({ c, n, u, p, lo, hi, ct: ct || 'hard', m: m ? 1 : 0, st: st ?? null, vr: m ? 'MV' : null });
  f('bc_temp', '反应温度', '°C', P, 300, 500, 'hard', true, 5);
  f('bc_press', '反应压力', 'MPa', P, 1, 3, 'soft', false, null);
  f('bc_flow', '进料流量', 't/h', P, null, null, 'hard', true, null);
  f('bc_bad', '异常范围', 'K', P, 10, 5, 'hard', false, null);
  f('bc_conf', '冲突量', 'u', P, 0, 10, 'hard', false, null);
  f('bc_free', '自由可调', 'u', P, null, null, 'hard', true, null);
  f('bc_none', '无边界量', 'u', P, null, null, 'hard', false, null);
  f('bc_badlimit', '坏极值量', 'u', P, null, null, 'hard', false, null);
  f('bc_xss', '<b>x</b>量', 'u', P, 0, 1, 'hard', false, null);
  f('bc_global', '未分类量', 'u', null, 0, 9, 'hard', false, null);
  f('oth_temp', '他艺温度', 'u', 'gate_other', 0, 1, 'hard', false, null);
  const lim = db.prepare('INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,?,?,?,?)');
  lim.run('bc_temp', '反应温度极值', 250, 550, '°C', 1);
  lim.run('bc_conf', '冲突量极值', 20, 30, 'u', 1);
  lim.run('bc_press', '压力极值（停用）', 0, 9, 'MPa', 0);
  lim.run('bc_badlimit', '坏极值', 9, 9, 'u', 1);
  lim.run('oth_temp', '他艺极值', 0, 1, 'u', 1);
  const rule = db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, enabled)
    VALUES (?,?,?,?,?,?,?,?, 'medium', ?, ?)`);
  const ast = JSON.stringify({ t: 'bin', op: '>=', l: { t: 'field', code: 'bc_temp' }, r: { t: 'const', v: 1 } });
  rule.run('R1', '温度联锁规则', 'forbidden_adjustment', 'metric', 'bc_temp', '文本触发', 310, 480, 'block', 1);
  rule.run('R2', '压力下限规则', 'deviation_control', 'metric', 'bc_press', '文本触发', 1.5, null, 'warn', 1);
  rule.run('R3', '通用单次调整约束', 'forbidden_adjustment', 'global', '*', '文本触发', null, 20, 'block', 1);
  rule.run('R4', '一号反应器设备规则', 'deviation_control', 'unit', 'R-101', '文本触发', 0, 5, 'warn', 1);
  rule.run('R5', '反应区区域规则', 'deviation_control', 'area', 'AREA_A', '文本触发', null, null, 'warn', 1);
  rule.run('R6', '无关工段规则', 'deviation_control', 'stage', 'STG_NOPE', '文本触发', null, null, 'warn', 1);
  rule.run('R7', '他艺字段规则', 'deviation_control', 'metric', 'oth_temp', '文本触发', 0, 1, 'warn', 1);
  rule.run('R8', '停用规则', 'deviation_control', 'metric', 'bc_temp', '文本触发', 1, 2, 'warn', 0);
  rule.run('R9', '已编入统一约束集的规则', 'deviation_control', 'metric', P, ast, 1, 9, 'warn', 1);
  const ex = db.prepare('INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled) VALUES (?,?,?,?,?)');
  const bin = (a, b) => JSON.stringify({ t: 'bin', op: '>', l: { t: 'field', code: a }, r: { t: 'field', code: b } });
  ex.run('温度高于压力', P, bin('bc_temp', 'bc_press'), 'hard', 1);
  ex.run('坏表达式', P, '{"t":"fn","name":"evil","args":[]}', 'hard', 1);
  ex.run('他艺表达式', 'gate_other', bin('oth_temp', 'oth_temp'), 'hard', 1);
  ex.run('停用表达式', P, bin('bc_temp', 'bc_press'), 'hard', 0);
  ex.run('流量下限', null, JSON.stringify({ t: 'bin', op: '>=', l: { t: 'field', code: 'bc_flow' }, r: { t: 'const', v: 0 } }), 'soft', 1);
  db.prepare("INSERT OR REPLACE INTO cp_graph_area_defs (area_code, area_name, process_code) VALUES ('AREA_A','反应区',?)").run(P);
  const node = db.prepare(`INSERT INTO cp_graph_nodes (node_id, display_name, node_code, linked_field_code, parent_area_code, physical_constraints_json, is_active, process_code)
    VALUES (?,?,?,?,?,?,?,?)`);
  node.run('n1', '一号反应器', 'R-101', 'bc_press', 'AREA_A', JSON.stringify({ bc_temp: { min: 320, max: 470 } }), 1, P);
  node.run('n2', '二号储罐', 'T-201', null, null, JSON.stringify({ max_temp: 250 }), 1, P);
  node.run('n3', '他艺设备', 'X-1', null, null, JSON.stringify({ oth_temp: { min: 0, max: 1 } }), 1, 'gate_other');
  node.run('n4', '已删设备', 'D-1', null, null, JSON.stringify({ bc_temp: { min: 1, max: 2 } }), 0, P);
  node.run('n5', '坏设置设备', 'B-1', 'bc_flow', null, '{bad', 1, P);
  const edge = db.prepare(`INSERT INTO cp_graph_edges (edge_id, from_node, to_node, flow_quantity, flow_unit, design_params_json, design_pressure, design_temperature, linked_flow_field_code, is_active)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  edge.run('ea', 'n1', 'n2', 12.5, 't/h', '{"a":1,"b":2}', 2, 350, 'bc_flow', 1);
  edge.run('eb', 'n2', 'n1', null, null, null, 1.1, null, null, 1);
  edge.run('ec', 'n1', 'n2', 99, 't/h', null, 9, 9, 'bc_flow', 0);
  edge.run('ed', 'n3', 'n3', 5, 't/h', null, 5, 5, null, 1);
  edge.run('ee', 'n1', 'n2', null, null, null, null, null, null, 1);
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s6-1-'));
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'boundary.db'));
    const db = database.getDatabase();
    const { parameterBoundaryCardService: svc } = require(dist('services', 'parameter-boundary-card-service'));
    const { constraintCompilerService: compiler } = require(dist('services', 'constraint-compiler-service'));

    await test('⓪ 真实种子库：每个工艺都能汇总，启用的全局规则出现在每个工艺的整体性边界里', () => {
      const procs = db.prepare('SELECT process_code FROM process_defs').all().map(r => r.process_code);
      assert.ok(procs.length > 0, '种子库应有工艺');
      const globals = db.prepare("SELECT id FROM constraint_rules WHERE target_scope_type='global' AND enabled=1").all().map(r => String(r.id));
      for (const p of procs) {
        const v = plain(svc.getCards(p, db));
        const ids = v.process_items.filter(i => i.scope === 'global').map(i => i.item.source.source_id);
        assert.deepStrictEqual(globals.slice().sort(), ids.slice().sort(), `${p} 的全局规则`);
      }
    });

    installFixture(db);
    const before = JSON.stringify(['field_dictionary', 'industrial_limits', 'constraint_rules', 'expression_rules', 'cp_graph_nodes', 'cp_graph_edges'].map(t => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()));
    const changes0 = db.prepare('SELECT total_changes() AS n').get().n;
    const view = plain(svc.getCards(P, db));
    const after = JSON.stringify(['field_dictionary', 'industrial_limits', 'constraint_rules', 'expression_rules', 'cp_graph_nodes', 'cp_graph_edges'].map(t => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()));
    const changes1 = db.prepare('SELECT total_changes() AS n').get().n;
    const card = (code) => view.cards.find(c => c.field_code === code);
    const items = (code, type) => ((card(code) || { items: [] }).items).filter(i => !type || i.type === type);
    const pitems = (scope) => view.process_items.filter(i => i.scope === scope);

    // ① 逐类对照 ───────────────────────────────────────────────────────────
    await test('① 字段安全范围：每个有效范围逐项出现在对应参数卡，取值与原表一致；上下界颠倒的标「上下界无效」且仍显示原表取值', () => {
      const rows = db.prepare("SELECT field_code, safe_range_min lo, safe_range_max hi, constraint_type ct FROM field_dictionary WHERE (process_code=? OR process_code IS NULL) AND safe_range_min IS NOT NULL AND safe_range_max IS NOT NULL").all(P);
      assert.ok(rows.length >= 6);
      for (const r of rows) {
        const it = items(r.field_code, 'safe_range');
        assert.strictEqual(it.length, 1, r.field_code);
        assert.strictEqual(it[0].lower, r.lo); assert.strictEqual(it[0].upper, r.hi);
        assert.strictEqual(it[0].hard, r.ct !== 'soft', '软 / 硬约束');
        assert.strictEqual(it[0].problem, r.lo < r.hi ? null : 'invalid_bounds');
      }
      const all = view.cards.flatMap(c => c.items).filter(i => i.type === 'safe_range');
      assert.strictEqual(all.length, rows.length, '卡里不得多出原表没有的安全范围');
      assert.ok(card('bc_global'), '未分类字段（process_code 为空）属于每个工艺');
    });

    await test('① 物理极值：只收启用行与本工艺字段；取值 / 名称 / 单位与原表一致；停用与他艺极值不进卡', () => {
      const rows = db.prepare("SELECT l.param_code, l.min_value, l.max_value, l.unit FROM industrial_limits l JOIN field_dictionary f ON f.field_code=l.param_code WHERE l.enabled=1 AND (f.process_code=? OR f.process_code IS NULL)").all(P);
      const got = view.cards.flatMap(c => c.items.filter(i => i.type === 'physical_limit').map(i => [c.field_code, i]));
      assert.strictEqual(got.length, rows.length);
      for (const r of rows) {
        const hit = got.find(([code]) => code === r.param_code);
        assert.ok(hit, r.param_code);
        assert.strictEqual(hit[1].lower, r.min_value); assert.strictEqual(hit[1].upper, r.max_value); assert.strictEqual(hit[1].unit, r.unit);
      }
      assert.strictEqual(items('bc_press', 'physical_limit').length, 0, '停用极值');
      assert.ok(!card('oth_temp'), '他艺字段不出卡');
    });

    await test('① 单步最大调整量与是否可调：与字段表一致；可调但没有边界的参数仍有卡；既不可调又无边界的没有卡', () => {
      for (const r of db.prepare("SELECT field_code, max_step_change st, is_manipulable m FROM field_dictionary WHERE (process_code=? OR process_code IS NULL)").all(P)) {
        const c = card(r.field_code);
        if (r.st !== null) assert.strictEqual(items(r.field_code, 'step_limit')[0].upper, r.st);
        else assert.strictEqual(items(r.field_code, 'step_limit').length, 0);
        if (r.m) assert.strictEqual(c.manipulable, true, r.field_code);
        else if (c) assert.strictEqual(c.manipulable, false, r.field_code);
      }
      assert.strictEqual(card('bc_free').items.length, 0);
      assert.ok(!card('bc_none'));
    });

    await test('① 约束规则：参数级规则落到所属参数（含取值与动作）；设备级落到该设备关联参数；全局 / 区域进整体性边界；他艺 / 停用 / 无关工段不出现', () => {
      const t = items('bc_temp', 'constraint_rule');
      assert.deepStrictEqual(t.map(i => i.source_name).sort(), ['已编入统一约束集的规则', '温度联锁规则']);
      const r1 = t.find(i => i.source_name === '温度联锁规则');
      assert.strictEqual(r1.lower, 310); assert.strictEqual(r1.upper, 480); assert.strictEqual(r1.hit_action, 'block');
      // H15 之后：字段作用域的规则也进统一约束集（此前恒为 false 正是缺陷本身）；禁调类规则上下界是调整幅度，编不进取值边界 → 收录并标「条件无法验证」。
      assert.strictEqual(r1.compiled, true); assert.strictEqual(r1.problem, 'unverifiable');
      assert.strictEqual(t.find(i => i.source_name !== '温度联锁规则').compiled, true);
      assert.deepStrictEqual(items('bc_press', 'constraint_rule').map(i => i.source_name).sort(), ['一号反应器设备规则', '压力下限规则']);
      const g = pitems('global'); assert.strictEqual(g.length, 1); assert.strictEqual(g[0].item.lower, null); assert.strictEqual(g[0].item.upper, null, '全局规则的百分比口径不当作参数边界');
      assert.deepStrictEqual(pitems('area').map(i => i.target_name), ['反应区']);
      const names = JSON.stringify(view);
      for (const bad of ['他艺字段规则', '停用规则', '无关工段规则']) assert.ok(!names.includes(bad), bad);
    });

    await test('① 表达式规则：跨参数规则出现在每个相关参数卡；坏表达式进整体性边界并标「条件无法验证」；他艺 / 停用不出现；工艺为空的规则属于每个工艺', () => {
      assert.strictEqual(items('bc_temp', 'expression_rule')[0].source_name, '温度高于压力');
      assert.strictEqual(items('bc_press', 'expression_rule')[0].source_name, '温度高于压力');
      assert.strictEqual(items('bc_flow', 'expression_rule')[0].source_name, '流量下限');
      assert.strictEqual(items('bc_flow', 'expression_rule')[0].hard, false);
      const bad = pitems('expression'); assert.strictEqual(bad.length, 1); assert.strictEqual(bad[0].item.source_name, '坏表达式'); assert.strictEqual(bad[0].item.problem, 'unverifiable');
      assert.ok(!JSON.stringify(view).includes('他艺表达式') && !JSON.stringify(view).includes('停用表达式'));
    });

    await test('① 节点物理约束：落到参数的取值一致；未落到参数的设备设计限进整体性边界；已删 / 他艺设备不出现；设置不可读标出', () => {
      const w = items('bc_temp', 'node_workspace'); assert.strictEqual(w.length, 1);
      assert.strictEqual(w[0].lower, 320); assert.strictEqual(w[0].upper, 470); assert.strictEqual(w[0].source_name, '一号反应器');
      assert.deepStrictEqual(pitems('node').map(i => i.target_name).sort(), ['二号储罐']);
      const unreadable = items('bc_flow', 'node_workspace'); assert.strictEqual(unreadable.length, 1); assert.strictEqual(unreadable[0].problem, 'unreadable');
      assert.ok(!JSON.stringify(view).includes('已删设备') && !JSON.stringify(view).includes('他艺设备'));
    });

    await test('① 连线设计参数：按流量字段绑定落到参数（设计流量 / 压力 / 温度 / 其他参数数一致）；未绑定的进整体性边界；停用 / 他艺 / 全空连线不出现', () => {
      const e = items('bc_flow', 'edge_design'); assert.strictEqual(e.length, 1);
      assert.deepStrictEqual(e[0].edge, { flow_quantity: 12.5, flow_unit: 't/h', design_pressure: 2, design_temperature: 350, extra_param_count: 2, medium: null });
      assert.strictEqual(e[0].source_name, '一号反应器 → 二号储罐');
      const un = pitems('edge'); assert.strictEqual(un.length, 1); assert.strictEqual(un[0].item.edge.design_pressure, 1.1);
    });

    await test('② 合法性取编译结论：范围冲突 / 坏极值 / 无效范围各自标出；干净的项不带问题', () => {
      assert.strictEqual(items('bc_conf', 'physical_limit')[0].problem, 'range_conflict');
      assert.strictEqual(items('bc_badlimit', 'physical_limit')[0].problem, 'invalid_bounds');
      assert.strictEqual(items('bc_bad', 'safe_range')[0].problem, 'invalid_bounds');
      assert.strictEqual(items('bc_temp', 'safe_range')[0].problem, null);
      assert.strictEqual(items('bc_temp', 'physical_limit')[0].problem, null);
    });

    await test('② 与 compileForProcess 逐项一致：安全范围 / 单步 / 可调名单 / 哈希', () => {
      const set = plain(compiler.compileForProcess(P, { operation: 'INSPECT' }, db));
      assert.strictEqual(view.constraint_set.content_sha256, set.content_sha256);
      assert.strictEqual(view.constraint_set.status, set.status); assert.strictEqual(view.constraint_set.constraint_count, set.constraints.length);
      for (const c of set.constraints.filter(c => c.kind === 'FIELD_SAFE_RANGE' && c.status === 'READY')) {
        const it = items(c.scope.field_codes[0], 'safe_range')[0];
        assert.ok(it && it.lower === c.lower && it.upper === c.upper);
      }
      for (const c of set.constraints.filter(c => c.kind === 'STEP_LIMIT')) assert.strictEqual(items(c.scope.field_codes[0], 'step_limit')[0].upper, c.upper);
      assert.deepStrictEqual(view.cards.filter(c => c.manipulable).map(c => c.field_code).sort(), set.mv_whitelist.slice().sort());
      assert.deepStrictEqual(plain(svc.getCards(P, db)), view, '同一事实重复汇总结果一致');
    });

    // ③ 只读 / 读取方不变 ───────────────────────────────────────────────────
    await test('③ 只读：汇总前后相关表内容不变、没有产生任何写入；服务源码无写语句', () => {
      assert.strictEqual(before, after); assert.strictEqual(changes0, changes1);
      const src = read('src', 'services', 'parameter-boundary-card-service.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.ok(!/\.run\(|\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bREPLACE\b|\.exec\(/.test(src), '服务不得含写语句');
    });

    await test('③ 读取方零变化：规则引擎 / 脱敏 / 提示词 / 放大推演 / 约束编译 / 决策流水线都不引用新服务；新服务只被一条只读通道引用', () => {
      const users = [];
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.ts$/.test(e.name) && /parameter-boundary-card-service/.test(fs.readFileSync(p, 'utf8'))) users.push(path.relative(root, p).replace(/\\/g, '/')); } };
      walk(path.join(root, 'src'));
      assert.deepStrictEqual(users.sort(), ['src/main/ipc/rule.ts']);
      for (const f of ['rule-engine-service', 'prompt-rendering-service', 'scaleup-service', 'constraint-compiler-service', 'decision-pipeline-orchestrator']) {
        assert.ok(!/parameter-boundary/.test(read('src', 'services', f + '.ts')), f);
      }
      assert.ok(!/parameter-boundary/.test(read('src', 'services', 'outbound', 'outbound-policy-coverage.ts')));
    });

    // ④ IPC ────────────────────────────────────────────────────────────────
    await test('④ IPC：单一只读通道；严格入参；未登录与无工艺范围被拒；preload 只暴露读', async () => {
      const ruleSrc = read('src', 'main', 'ipc', 'rule.ts');
      // S6-2 起另有只读通道 rule:getBoundaryConflicts（边界矛盾检查）；这里守的是「参数边界卡」自己只有一条通道
      const channels = [...ruleSrc.matchAll(/ipcMain\.handle\('(rule:[A-Za-z]*ParameterBoundary[A-Za-z]*)'/g)].map(m => m[1]);
      assert.deepStrictEqual(channels, ['rule:getParameterBoundaryCards']);
      const h = ruleSrc.slice(ruleSrc.indexOf("ipcMain.handle('rule:getParameterBoundaryCards'"));
      assert.ok(/ctx\.requireAuth\(\)/.test(h.slice(0, 900)) && /assertProcessScope\(/.test(h.slice(0, 900)) && /\.strict\(\)/.test(h.slice(0, 600)));
      const pre = read('src', 'main', 'preload.ts');
      assert.ok(/getParameterBoundaryCards: \(process_code: string\) => ipcRenderer\.invoke\('rule:getParameterBoundaryCards', \{ process_code \}\)/.test(pre));
      assert.ok(!/rule:[a-zA-Z]*Boundary[a-zA-Z]*(Save|Update|Delete|Set)/.test(pre + ruleSrc));
      const ruleMod = require(dist('main', 'ipc', 'rule'));
      const handlers = new Map(); const orig = ipcMain.handle;
      let user = { id: 1, username: 'u', display_name: 'U', role: 'admin' }; let authed = true;
      const ctx = { mainWindowId: null, requireAuth() { if (!authed) throw new Error('未登录'); }, assertEntityAccess() {}, requireAdmin() {}, currentUser: () => user, sensitiveIpcLimiter: { tryRemoveTokens: () => true } };
      try { ipcMain.handle = (c, fn) => handlers.set(c, fn); ruleMod.registerRuleHandlers(ctx); } finally { ipcMain.handle = orig; }
      const call = (raw) => handlers.get('rule:getParameterBoundaryCards')({ sender: { id: 1 } }, raw);
      const ok = await call({ process_code: P });
      assert.strictEqual(ok.ok, true); assert.strictEqual(ok.data.cards.length, view.cards.length);
      assert.strictEqual((await call({ process_code: P, extra: 1 })).ok, false, '严格入参');
      assert.strictEqual((await call({})).ok, false);
      authed = false; assert.strictEqual((await call({ process_code: P })).ok, false, '未登录'); authed = true;
      user = { id: 99999, username: 'op', display_name: 'O', role: 'operator' };
      const denied = await call({ process_code: P }); assert.strictEqual(denied.ok, false, '无工艺范围的操作员'); assert.strictEqual(denied.errorCode, 'ENTITY_ACCESS_DENIED');
    });

    // ⑤ 渲染 ───────────────────────────────────────────────────────────────
    const XSS = '<b>x</b>量';
    const mkEnv = (viewData) => {
      const el = { innerHTML: '', querySelector: () => null };
      const bodyHost = { innerHTML: '' };
      const calls = { render: [], il: [], rule: [], expr: [], switched: [] };
      const api = { graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: P, process_name: '门禁工艺' }] }) }, rule: { getParameterBoundaryCards: async () => ({ ok: true, data: viewData }) } };
      const r = loadRenderer(['src/renderer/pages/page-rules-center.js'], {
        getPageContentEl: () => el, showSkeleton: () => {}, switchPage: (p) => calls.switched.push(p),
        gwToolbar: (o) => '<div class="toolbar">' + (o.filters || []).join('') + '</div>',
        gwEmpty: (o) => '<div class="gw-empty">' + (o.title || '') + (o.desc || '') + '</div>',
        gwDataTable: () => '', gwTag: () => '',
        document: { getElementById: (id) => (id === 'bcBody' ? bodyHost : null) },
        window: { api },
      });
      return { r, el, bodyHost, calls };
    };
    const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
    const env = mkEnv(view);
    let renderErr = null;
    try { await env.r.context.renderRulesCenter(); } catch (e) { renderErr = e; }
    const html = env.el.innerHTML;

    await test('⑤ 默认页签是「参数边界」，页签条：参数边界 → 按规则类型查看 → 约束规则 / 表达式约束 / 物理极值管理（原三页签动作不变）', () => {
      assert.strictEqual(env.r.context._rulesCenterTab, 'boundary', '默认页签');
      assert.ifError(renderErr);
      const bs = html.indexOf('audit-tabs'); const bar = html.slice(bs, html.indexOf('物理极值管理', bs) + 30);
      const order = ['参数边界', '按规则类型查看', '约束规则', '表达式约束', '物理极值管理'].map(s => bar.indexOf(s));
      assert.ok(order.every(i => i >= 0) && order.every((v, i) => i === 0 || v > order[i - 1]), bar);
      for (const k of ['boundary', 'rules', 'expression_rules', 'industrial_limits']) assert.ok(bar.includes(`data-act="rules.switchTab" data-arg="${k}"`), k);
      assert.ok(/audit-tab-group-title" role="presentation"/.test(bar) && !/audit-tab-group-title[^>]*data-act/.test(bar), '分组标题不可点');
    });

    await test('⑤ 卡片：每个参数一张、取值人话、问题带标签；整体性边界单独成区；筛选可用', () => {
      assert.ifError(renderErr);
      assert.strictEqual((html.match(/data-bc-card/g) || []).length, view.cards.length + 0);
      const vis = text(html);
      assert.ok(vis.includes('300 ~ 500 °C') && vis.includes('250 ~ 550 °C') && vis.includes('单次调整不超过 5 °C') && vis.includes('320 ~ 470'));
      assert.ok(vis.includes('设计流量 12.5 t/h') && vis.includes('设计压力 2 MPa') && vis.includes('设计温度 350 °C') && vis.includes('另有 2 项其他设计参数'));
      assert.ok(vis.includes('上下界无效') && vis.includes('与其他范围没有交集') && vis.includes('条件无法验证') && vis.includes('设置无法读取'));
      assert.ok(vis.includes('整体性边界') && vis.includes('反应区') && vis.includes('可调') && vis.includes('不可调'));
      env.r.context._rulesBoundaryKeyword = '反应温度'; env.r.context._bcRenderBody();
      assert.strictEqual((env.bodyHost.innerHTML.match(/data-bc-card/g) || []).length, 1, '关键字筛选');
      env.r.context._rulesBoundaryKeyword = ''; env.r.context._rulesBoundaryOnlyManipulable = true; env.r.context._bcRenderBody();
      assert.strictEqual((env.bodyHost.innerHTML.match(/data-bc-manipulable="0"/g) || []).length, 0, '只看可调');
      env.r.context._rulesBoundaryOnlyManipulable = false;
    });

    await test('⑤ 安全：名称一律转义、不露字段编码 / 工艺编码、无内联脚本、无裸 JSON', () => {
      assert.ok(!html.includes('<b>x</b>') && html.includes('&lt;b&gt;x&lt;/b&gt;'));
      const vis = text(html);
      for (const code of ['bc_temp', 'bc_press', 'bc_flow', 'gate_bc', 'oth_temp', 'R-101']) assert.ok(!vis.includes(code), '可见文字不得露出 ' + code);
      assert.ok(!/\son[a-z]+=/i.test(html) && !/javascript:/i.test(html));
      assert.ok(!/[{]\s*"/.test(vis));
      assert.ok(html.includes(XSS.replace(/</g, '&lt;').replace(/>/g, '&gt;')));
    });

    // ⑥ 在哪里改 ──────────────────────────────────────────────────────────
    const rowsByType = {};
    html.split('<div class="bc-row').slice(1).forEach(seg => { const ty = /data-bc-type="([a-z_]+)"/.exec(seg)[1]; const idx = /data-act="rules.boundaryEdit" data-arg="(\d+)"/.exec(seg)[1]; (rowsByType[ty] = rowsByType[ty] || []).push(Number(idx)); });
    const open = async (e, idx) => { await e.r.actions['rules.boundaryEdit'](String(idx)); await new Promise(r => setTimeout(r, 5)); };
    const stubEnv = () => {
      const e = mkEnv(view); const c = e.calls;
      e.r.context.renderRulesCenter = async () => { c.render.push(e.r.context._rulesCenterTab); };
      e.r.window.editIndustrialLimit = (...a) => c.il.push(a);
      e.r.window.showEditRuleModal = (id) => c.rule.push(id);
      e.r.window.showExpressionRuleModal = (id) => c.expr.push(id);
      return e;
    };
    await test('⑥ 「在哪里改」：安全范围 / 单步 → 字段字典编辑器（带工艺与字段）；设备 / 连线 → 工艺组态选中节点', async () => {
      const e = mkEnv(view); e.r.context._rulesBoundaryProcess = P;
      await e.r.context.renderRulesCenter();
      const idxSafe = rowsByType.safe_range[0];
      await open(e, idxSafe);
      assert.deepStrictEqual(plain(e.r.window._pgPendingFieldEdit), { processCode: P, fieldCode: plain(view.cards.flatMap(c => c.items.filter(i => i.type === 'safe_range').map(i => i.editor.field_code)))[0] });
      assert.deepStrictEqual(e.calls.switched, ['page-process-graph']);
      const e2 = mkEnv(view); await e2.r.context.renderRulesCenter();
      await open(e2, rowsByType.node_workspace[0]);
      assert.strictEqual(e2.r.window._pgPendingSelectNodeId, 'n1'); assert.deepStrictEqual(e2.calls.switched, ['page-process-graph']);
      await open(e2, rowsByType.edge_design[0]); assert.strictEqual(e2.r.window._pgPendingSelectNodeId, 'n1');
      await e2.r.actions['rules.boundaryEditField']('bc_free'); assert.strictEqual(e2.r.window._pgPendingFieldEdit.fieldCode, 'bc_free');
    });
    await test('⑥ 「在哪里改」：物理极值 → 物理极值管理页签并带原值；约束规则 → 约束规则页签编辑该条；表达式规则 → 表达式约束页签编辑该条', async () => {
      const e1 = stubEnv(); e1.r.context._boundaryItemIndex = plain(view.cards.flatMap(c => c.items));
      const idxOf = (pred) => e1.r.context._boundaryItemIndex.findIndex(pred);
      await open(e1, idxOf(i => i.type === 'physical_limit' && i.editor.param_code === 'bc_temp'));
      assert.strictEqual(e1.calls.render.pop(), 'industrial_limits'); assert.deepStrictEqual(plain(e1.calls.il[0]), ['bc_temp', '反应温度极值', 250, 550, '°C']);
      await open(e1, idxOf(i => i.type === 'constraint_rule' && i.source_name === '温度联锁规则'));
      assert.strictEqual(e1.calls.render.pop(), 'rules');
      assert.strictEqual(e1.calls.rule[0], db.prepare("SELECT id FROM constraint_rules WHERE rule_code='R1'").get().id);
      await open(e1, idxOf(i => i.type === 'expression_rule' && i.source_name === '温度高于压力'));
      assert.strictEqual(e1.calls.render.pop(), 'expression_rules');
      assert.strictEqual(e1.calls.expr[0], db.prepare("SELECT id FROM expression_rules WHERE name='温度高于压力'").get().id);
      assert.strictEqual(e1.calls.il.length + e1.calls.rule.length + e1.calls.expr.length, 3, '每次只开一个编辑器');
    });
    await test('⑥ 工艺组态消费待办：打开既有字段编辑器（先按工艺取字段清单）、待办用后清空、失败给提示不抛；没有待办不动作；渲染入口确实调用', async () => {
      const src = read('src', 'renderer', 'pages', 'page-process-graph.js').replace(/\r\n/g, '\n');
      const s = src.indexOf('async function _pgConsumePendingFieldEdit()'); const fn = src.slice(s, src.indexOf('\n}\n', s) + 3);
      assert.ok(/await _pgConsumePendingConfigCheck\(\);\n  await _pgConsumePendingFieldEdit\(\);/.test(src), '渲染入口调用');
      const run = async (pending, listFields) => {
        const log = { opened: [], toasts: [], listed: [] };
        const w = { _pgPendingFieldEdit: pending, api: { dict: { listFields: async (...a) => { log.listed.push(a); return listFields(); } } }, pgDictOpenFieldEditor: (c) => log.opened.push(c) };
        const ctx = vm.createContext({ window: w, showToast: (m, t) => log.toasts.push([m, t]), t: (x) => x, gwApiErr: (e, f) => f, _pgDictFieldList: null });
        vm.runInContext(fn + '\nthis.__run = _pgConsumePendingFieldEdit;', ctx);
        await ctx.__run(); log.pending = w._pgPendingFieldEdit; log.list = ctx._pgDictFieldList; return plain(log);
      };
      const good = await run({ processCode: P, fieldCode: 'bc_temp' }, async () => ({ ok: true, data: [{ field_code: 'bc_temp' }] }));
      assert.strictEqual(good.listed[0][1], P); assert.deepStrictEqual(good.opened, ['bc_temp']); assert.strictEqual(good.pending, null); assert.deepStrictEqual(good.list, [{ field_code: 'bc_temp' }]);
      const none = await run(null, async () => ({ data: [] })); assert.deepStrictEqual(none.listed, []); assert.deepStrictEqual(none.opened, []);
      const bad = await run({ processCode: P, fieldCode: 'x' }, async () => { throw new Error('boom'); }); assert.strictEqual(bad.toasts.length, 1); assert.deepStrictEqual(bad.opened, []);
    });
    await test('⑥ 驾驶舱「待确认草稿规则」仍落在约束规则列表，且页面状态记忆不会盖掉这次指定的页签', async () => {
      const dash = read('src', 'renderer', 'pages', 'page-dashboard.js');
      assert.ok(/'dash\.switchPage':\s*function \(page\) \{[\s\S]{0,400}page === 'page-rules-center'[\s\S]{0,200}openRulesCenterTab\('rules'\)/.test(dash));
      const e = mkEnv(view); e.r.context.renderRulesCenter = async () => {};
      e.r.window.openRulesCenterTab('rules');
      assert.strictEqual(e.r.context._rulesCenterTab, 'rules'); assert.deepStrictEqual(e.calls.switched, ['page-rules-center']);
      e.r.window['applyPageState_page-rules-center']({ tab: 'boundary' });
      assert.strictEqual(e.r.context._rulesCenterTab, 'rules', '记忆页签不得盖掉指定页签');
      e.r.window['applyPageState_page-rules-center']({ tab: 'expression_rules' });
      assert.strictEqual(e.r.context._rulesCenterTab, 'expression_rules', '之后正常恢复记忆');
    });

    // ⑦ 样式与词条 ─────────────────────────────────────────────────────────
    await test('⑦ 样式与英文词条：渲染用到的 bc- 类都有样式；用到的中文词条英文齐全', () => {
      const css = read('src', 'renderer', 'styles.css');
      const used = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)).filter(c => /^bc-/.test(c)));
      assert.ok(used.size >= 8);
      for (const c of used) assert.ok(new RegExp('\\.' + c + '(?![\\w-])').test(css), '缺样式 ' + c);
      const sb = { window: {} }; vm.createContext(sb); vm.runInContext(read('src', 'renderer', 'locales', 'en.js'), sb);
      const dict = sb.window.__I18N_EN;
      const src = read('src', 'renderer', 'pages', 'page-rules-center.js');
      const block = src.slice(src.indexOf('参数边界（V6.8 S6-1'), src.indexOf("// B4: 状态记忆"));
      const keys = new Set([...block.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map(m => m[1]).filter(k => /[一-龥]/.test(k)));
      assert.ok(keys.size > 30);
      for (const k of keys) assert.ok(dict[k], '缺英文词条：' + k);
    });

    console.log(`V6.8 S6-1 参数边界卡 ${total - failed}/${total}`);
  } catch (error) {
    failed++; console.error(error && error.stack || error);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
  app.exit(failed ? 1 : 0);
});
