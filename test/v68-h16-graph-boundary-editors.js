'use strict';

/**
 * V6.8 H16 · 节点物理约束与连线设计参数的结构化编辑器。
 *
 *   ① 节点物理约束可增 / 改 / 删：走既有 graph:updateNode 通道，落库值与读回一致；每次改动同事务补记一条
 *      GRAPH_REVISION 域修改记录（改前改后）与一条审计；原样保存不留痕
 *   ② 连线设计参数可增 / 改 / 删：走既有 graph:updateEdge 通道，同上留痕
 *   ③ 非法值由服务端拒绝（不只前端）：上下限颠倒 / 相等、单位与字段不符、单位不在字典、非数值、非结构、
 *      未知参数、负压力 / 绝对零度以下 / 有流量没单位 / 流量单位与绑定字段不符；被拒时库、修改记录、审计都不动
 *   ④ 原子性：留痕失败则主写入连带回滚；老数据里本次没碰的项不会让无关保存被拦
 *   ⑤ 读取方随之可见：约束编译集的设备工作区、参数边界卡的设备 / 连线两类、矛盾检查（颠倒 / 超出物理极值）
 *   ⑥ 「在哪里改」直达：卡片与矛盾提示的编辑器指向带 focus / edge_id，规则页转成待办，工艺组态消费待办并打开对应编辑区
 *   ⑦ 渲染：编辑器选择优于输入（参数 / 单位均为下拉）、人语、转义、无内联脚本、保存的入参正确、前端也拦下明显非法值
 *   ⑧ 样式、英文词条、审计动作名、懒加载登记、门接进链尾
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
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
const P = 'gate_h16';
const ACTOR = 'H16 管理员';

function installFixture(db) {
  db.pragma('foreign_keys = OFF');
  for (const t of ['constraint_rules', 'industrial_limits', 'expression_rules', 'cp_graph_edges', 'cp_graph_nodes', 'cp_graph_area_defs']) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("DELETE FROM field_dictionary WHERE process_code = ? OR field_code LIKE 'hh\\_%' ESCAPE '\\'").run(P);
  const fld = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code, safe_range_min, safe_range_max, constraint_type, is_manipulable, variable_role)
    VALUES (@c, @n, @u, @p, @lo, @hi, 'hard', @m, @vr)`);
  const f = (c, n, u, lo, hi, m) => fld.run({ c, n, u, p: P, lo, hi, m: m ? 1 : 0, vr: m ? 'MV' : null });
  f('hh_temp', '反应温度', '°C', 300, 500, true);
  f('hh_press', '反应压力', 'MPa', 1, 3, false);
  f('hh_flow', '进料流量', 't/h', null, null, true);
  f('hh_xss', '<b>x</b>量', 'MPa', 0, 1, false);
  db.prepare('INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,?,?,?,1)').run('hh_temp', '反应温度极值', 250, 550, '°C');
  const node = db.prepare(`INSERT INTO cp_graph_nodes (node_id, display_name, node_code, linked_field_code, physical_constraints_json, is_active, process_code, node_type)
    VALUES (?,?,?,?,?,1,?, 'unit')`);
  node.run('hn1', '一号反应器', 'H-101', null, null, P);
  node.run('hn2', '二号储罐', 'H-201', null, JSON.stringify({ max_temp: 250, legacy_unknown: { min: 1, max: 2 } }), P);
  db.prepare("INSERT INTO cp_graph_nodes (node_id, display_name, node_code, is_active, process_code, node_type) VALUES ('hn3','<b>x</b>设备','H-301',1,?, 'unit')").run(P);
  const edge = db.prepare(`INSERT INTO cp_graph_edges (edge_id, from_node, to_node, linked_flow_field_code, is_active) VALUES (?,?,?,?,1)`);
  edge.run('he1', 'hn1', 'hn2', 'hh_flow');
  edge.run('he2', 'hn2', 'hn1', null);
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h16-'));
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'h16.db'));
    const db = database.getDatabase();
    installFixture(db);

    const { capabilityManager } = require(dist('main', 'ipc-capabilities'));
    const { licenseService } = require(dist('services', 'license-service'));
    capabilityManager.verify = () => undefined; // 令牌与许可证属另门职责；这里只关心通道后面的校验与留痕
    licenseService.requireFeature = () => undefined;
    const { configurationChangeSetService } = require(dist('services', 'configuration-change-set-service'));
    const { constraintCompilerService: compiler } = require(dist('services', 'constraint-compiler-service'));
    const { parameterBoundaryCardService: cards } = require(dist('services', 'parameter-boundary-card-service'));
    const { boundaryConflictService: conflicts } = require(dist('services', 'boundary-conflict-service'));
    const graphMod = require(dist('main', 'ipc', 'graph'));
    const handlers = new Map(); const orig = ipcMain.handle;
    const ctx = { mainWindowId: null, requireAuth() {}, assertEntityAccess() {}, requireAdmin() {}, currentUser: () => ({ id: 1, username: 'h16admin', display_name: ACTOR, role: 'admin' }), actor: () => ({ userId: 1 }), sensitiveIpcLimiter: { tryRemoveTokens: () => true } };
    try { ipcMain.handle = (c, fn) => handlers.set(c, fn); graphMod.registerGraphHandlers(ctx); } finally { ipcMain.handle = orig; }
    const ev = { sender: { id: 1 } };
    const updNode = (id, params) => handlers.get('graph:updateNode')(ev, id, params, 'tok');
    const updEdge = (id, params) => handlers.get('graph:updateEdge')(ev, id, params, 'tok');
    const nodeRow = (id) => db.prepare('SELECT * FROM cp_graph_nodes WHERE node_id=?').get(id);
    const edgeRow = (id) => db.prepare('SELECT * FROM cp_graph_edges WHERE edge_id=?').get(id);
    const counts = () => ({
      sets: db.prepare('SELECT COUNT(*) n FROM configuration_change_sets').get().n,
      items: db.prepare('SELECT COUNT(*) n FROM configuration_change_items').get().n,
      audits: db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_code IN ('GRAPH_NODE_CONSTRAINTS_UPDATED','GRAPH_EDGE_DESIGN_UPDATED')").get().n,
    });
    const lastItem = (key) => db.prepare('SELECT i.*, s.requested_by, s.status, s.configuration_version FROM configuration_change_items i JOIN configuration_change_sets s ON s.id=i.change_set_id WHERE i.target_key=? ORDER BY i.rowid DESC LIMIT 1').get(key);
    const lastAudit = (code, uuid) => db.prepare('SELECT * FROM audit_logs WHERE action_code=? AND action_target_uuid=? ORDER BY id DESC LIMIT 1').get(code, uuid);
    const unitsPresent = db.prepare("SELECT display_label FROM units WHERE display_label IN ('℃','MPa','t/h','kg/h')").all().map(r => r.display_label);
    assert.ok(['℃', 'MPa', 't/h', 'kg/h'].every(u => unitsPresent.includes(u)), '单位字典应含夹具用到的单位：' + unitsPresent);

    // ① 节点物理约束 增 / 改 / 删 ─────────────────────────────────────────────
    await test('① 节点物理约束：增（两项）→ 落库、读回一致；同事务补记 GRAPH_REVISION 修改记录（改前 null）与审计（署名取认证会话）', async () => {
      const c0 = counts();
      const json = JSON.stringify({ hh_temp: { min: 320, max: 470, unit: '°C' }, hh_press: { min: 1.2, max: 2.8, unit: 'MPa' } });
      const r = await updNode('hn1', { physicalConstraintsJson: json });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.deepStrictEqual(JSON.parse(nodeRow('hn1').physical_constraints_json), JSON.parse(json));
      const c1 = counts();
      assert.strictEqual(c1.sets, c0.sets + 1); assert.strictEqual(c1.items, c0.items + 1); assert.strictEqual(c1.audits, c0.audits + 1);
      const it = lastItem('graph_node|hn1|physical_constraints');
      assert.strictEqual(it.configuration_domain, 'GRAPH_REVISION'); assert.strictEqual(it.status, 'APPLIED'); assert.strictEqual(it.requested_by, ACTOR);
      assert.deepStrictEqual(JSON.parse(it.before_json), { physical_constraints_json: null });
      assert.deepStrictEqual(JSON.parse(JSON.parse(it.after_json).physical_constraints_json), JSON.parse(json));
      assert.ok(it.configuration_version >= 1);
      const au = lastAudit('GRAPH_NODE_CONSTRAINTS_UPDATED', 'hn1');
      assert.ok(au, '应有审计'); assert.strictEqual(au.operator_name, ACTOR);
      const d = JSON.parse(au.detail_json); assert.strictEqual(d.node_id, 'hn1'); assert.strictEqual(d.before, null); assert.strictEqual(d.after, json);
    });
    await test('① 改（下限上限）：留痕里改前是上一版、改后是新值，配置版本号递增', async () => {
      const v0 = lastItem('graph_node|hn1|physical_constraints').configuration_version;
      const before = nodeRow('hn1').physical_constraints_json;
      const json = JSON.stringify({ hh_temp: { min: 330, max: 460, unit: '°C' }, hh_press: { min: 1.2, max: 2.8, unit: 'MPa' } });
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: json })).ok, true);
      const it = lastItem('graph_node|hn1|physical_constraints');
      assert.strictEqual(JSON.parse(it.before_json).physical_constraints_json, before);
      assert.strictEqual(JSON.parse(it.after_json).physical_constraints_json, json);
      assert.ok(it.configuration_version > v0, '版本号递增');
    });
    await test('① 删（去掉一项 / 全部清空）：清空后落库为 NULL，留痕改后为 null；空串与空对象同样视为清空', async () => {
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 330, max: 460, unit: '°C' } }) })).ok, true);
      assert.deepStrictEqual(Object.keys(JSON.parse(nodeRow('hn1').physical_constraints_json)), ['hh_temp']);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: null })).ok, true);
      assert.strictEqual(nodeRow('hn1').physical_constraints_json, null);
      assert.strictEqual(JSON.parse(lastItem('graph_node|hn1|physical_constraints').after_json).physical_constraints_json, null);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 1, max: 2 } }) })).ok, true);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: '' })).ok, true); assert.strictEqual(nodeRow('hn1').physical_constraints_json, null);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 1, max: 2 } }) })).ok, true);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: '{}' })).ok, true); assert.strictEqual(nodeRow('hn1').physical_constraints_json, null);
    });
    await test('① 原样保存不留痕；只改名称等无关字段不产生物理约束留痕', async () => {
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 330, max: 460, unit: '°C' } }) })).ok, true);
      const c0 = counts();
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: nodeRow('hn1').physical_constraints_json })).ok, true);
      assert.strictEqual((await updNode('hn1', { displayName: '一号反应器' })).ok, true);
      assert.deepStrictEqual(counts(), c0);
    });

    // ② 连线设计参数 增 / 改 / 删 ─────────────────────────────────────────────
    await test('② 连线设计参数：增（介质 / 压力 / 温度 / 流量 + 单位 / 其它）→ 落库一致；补记修改记录与审计', async () => {
      const c0 = counts();
      const params = { medium: '蒸汽', designPressure: 2.5, designTemperature: 350, flowQuantity: 12.5, flowUnit: 't/h', designParamsJson: JSON.stringify({ 壁厚: 8, 材质: '316L' }) };
      const r = await updEdge('he1', params);
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      const row = edgeRow('he1');
      assert.deepStrictEqual([row.medium, row.design_pressure, row.design_temperature, row.flow_quantity, row.flow_unit], ['蒸汽', 2.5, 350, 12.5, 't/h']);
      assert.deepStrictEqual(JSON.parse(row.design_params_json), { 壁厚: 8, 材质: '316L' });
      const c1 = counts(); assert.strictEqual(c1.sets, c0.sets + 1); assert.strictEqual(c1.audits, c0.audits + 1);
      const it = lastItem('graph_edge|he1|design_params');
      assert.strictEqual(it.configuration_domain, 'GRAPH_REVISION'); assert.strictEqual(it.requested_by, ACTOR);
      assert.strictEqual(JSON.parse(it.before_json).design_pressure, null);
      const a = JSON.parse(it.after_json); assert.deepStrictEqual([a.medium, a.design_pressure, a.flow_unit], ['蒸汽', 2.5, 't/h']);
      const au = lastAudit('GRAPH_EDGE_DESIGN_UPDATED', 'he1'); assert.ok(au); assert.strictEqual(au.operator_name, ACTOR);
      assert.strictEqual(JSON.parse(au.detail_json).from, 'hn1');
    });
    await test('② 改 / 删：改压力留痕前后值；清空各项落库 NULL；只改端口等无关字段不留设计参数痕迹', async () => {
      assert.strictEqual((await updEdge('he1', { designPressure: 3.1 })).ok, true);
      const it = lastItem('graph_edge|he1|design_params');
      assert.strictEqual(JSON.parse(it.before_json).design_pressure, 2.5); assert.strictEqual(JSON.parse(it.after_json).design_pressure, 3.1);
      const c0 = counts();
      assert.strictEqual((await updEdge('he1', { fromPort: null })).ok, true);
      assert.deepStrictEqual(counts(), c0, '端口等无关字段不进设计参数留痕');
      assert.strictEqual((await updEdge('he1', { medium: null, designPressure: null, designTemperature: null, flowQuantity: null, flowUnit: null, designParamsJson: null })).ok, true);
      const row = edgeRow('he1');
      assert.deepStrictEqual([row.medium, row.design_pressure, row.design_temperature, row.flow_quantity, row.flow_unit, row.design_params_json], [null, null, null, null, null, null]);
      assert.strictEqual(JSON.parse(lastItem('graph_edge|he1|design_params').after_json).design_params_json, null);
    });

    // ③ 服务端拒绝 ───────────────────────────────────────────────────────────
    const rejectNode = async (label, json, code) => {
      const before = nodeRow('hn1').physical_constraints_json; const c0 = counts();
      const r = await updNode('hn1', { physicalConstraintsJson: json });
      assert.strictEqual(r.ok, false, label + ' 应被拒');
      assert.strictEqual(r.errorCode, code, label + ' 原因码：' + r.errorCode + ' ' + r.errorMsg);
      assert.ok(/[一-龥]/.test(r.errorMsg), label + ' 应给人话原因');
      assert.strictEqual(nodeRow('hn1').physical_constraints_json, before, label + ' 库不得被改');
      assert.deepStrictEqual(counts(), c0, label + ' 不得留痕');
    };
    await test('③ 节点：上下限颠倒 / 相等被拒（BOUNDS_INVERTED）', async () => {
      await rejectNode('颠倒', JSON.stringify({ hh_temp: { min: 470, max: 320, unit: '°C' } }), 'BOUNDS_INVERTED');
      await rejectNode('相等', JSON.stringify({ hh_temp: { min: 400, max: 400 } }), 'BOUNDS_INVERTED');
      await rejectNode('lower/upper 写法颠倒', JSON.stringify({ hh_temp: { lower: 9, upper: 3 } }), 'BOUNDS_INVERTED');
      await rejectNode('设备自身的上下限颠倒', JSON.stringify({ lower: 9, upper: 3 }), 'BOUNDS_INVERTED');
      await rejectNode('设备自身的下限不是数值', JSON.stringify({ lower: 'x' }), 'NOT_A_NUMBER');
    });
    await test('③ 节点：单位与字段登记单位不符被拒（UNIT_MISMATCH）；单位不在字典被拒（UNIT_UNKNOWN）', async () => {
      await rejectNode('温度写成 MPa', JSON.stringify({ hh_temp: { min: 320, max: 470, unit: 'MPa' } }), 'UNIT_MISMATCH');
      await rejectNode('压力写成 °C', JSON.stringify({ hh_press: { min: 1, max: 2, unit: '°C' } }), 'UNIT_MISMATCH');
      await rejectNode('不存在的单位', JSON.stringify({ hh_temp: { min: 320, max: 470, unit: '约摸度' } }), 'UNIT_UNKNOWN');
      await rejectNode('单位不是文字', JSON.stringify({ hh_temp: { min: 320, max: 470, unit: 5 } }), 'UNIT_UNKNOWN');
    });
    await test('③ 节点：非数值被拒（NOT_A_NUMBER）——文字、数字文本、两端皆空（Q-186 起允许只填一端）', async () => {
      await rejectNode('文字', JSON.stringify({ hh_temp: { min: 'abc', max: 470 } }), 'NOT_A_NUMBER');
      await rejectNode('数字文本', JSON.stringify({ hh_temp: { min: '320', max: '470' } }), 'NOT_A_NUMBER');
      await rejectNode('两端皆空', JSON.stringify({ hh_temp: { min: null, max: null } }), 'NOT_A_NUMBER');
      await rejectNode('单端写成文字', JSON.stringify({ hh_temp: { min: 320, max: 'x' } }), 'NOT_A_NUMBER');
    });
    await test('③ 节点：未知参数 / 不是结构 / 不是合法文本被拒（FIELD_UNKNOWN / NOT_AN_OBJECT / INVALID_JSON）', async () => {
      await rejectNode('未知参数', JSON.stringify({ nonexistent_field: { min: 1, max: 2 } }), 'FIELD_UNKNOWN');
      await rejectNode('数组', '[1,2]', 'NOT_AN_OBJECT');
      await rejectNode('标量', '5', 'NOT_AN_OBJECT');
      await rejectNode('坏文本', '{bad', 'INVALID_JSON');
    });
    const rejectEdge = async (label, params, code) => {
      const before = JSON.stringify(edgeRow('he1')); const c0 = counts();
      const r = await updEdge('he1', params);
      assert.strictEqual(r.ok, false, label + ' 应被拒');
      assert.strictEqual(r.errorCode, code, label + ' 原因码：' + r.errorCode + ' ' + r.errorMsg);
      assert.ok(/[一-龥]/.test(r.errorMsg));
      assert.strictEqual(JSON.stringify(edgeRow('he1')), before, label + ' 库不得被改'); assert.deepStrictEqual(counts(), c0, label + ' 不得留痕');
    };
    await test('③ 连线：非数值 / 负压力 / 绝对零度以下 / 负流量被拒', async () => {
      await rejectEdge('压力文字', { designPressure: 'abc' }, 'NOT_A_NUMBER');
      await rejectEdge('温度数字文本', { designTemperature: '350' }, 'NOT_A_NUMBER');
      await rejectEdge('负压力', { designPressure: -1 }, 'OUT_OF_RANGE');
      await rejectEdge('绝对零度以下', { designTemperature: -300 }, 'OUT_OF_RANGE');
      await rejectEdge('负流量', { flowQuantity: -5, flowUnit: 't/h' }, 'OUT_OF_RANGE');
      await rejectEdge('Infinity 经 JSON 变 null 不算数值', { designPressure: Number.POSITIVE_INFINITY }, 'NOT_A_NUMBER');
    });
    await test('③ 连线：有流量没单位 / 单位不在字典 / 与绑定流量字段单位不符被拒', async () => {
      await rejectEdge('流量无单位', { flowQuantity: 10 }, 'UNIT_REQUIRED');
      await rejectEdge('单位不在字典', { flowQuantity: 10, flowUnit: '约摸度' }, 'UNIT_UNKNOWN');
      await rejectEdge('与绑定字段单位不符', { flowQuantity: 10, flowUnit: 'kg/h' }, 'UNIT_MISMATCH');
      await rejectEdge('只改单位也要对得上', { flowUnit: 'kg/h' }, 'UNIT_MISMATCH');
    });
    await test('③ 连线：其它设计参数不是结构 / 介质过长被拒；未绑定流量字段的连线只要求单位在字典里', async () => {
      await rejectEdge('设计参数是数组', { designParamsJson: '[1]' }, 'NOT_AN_OBJECT');
      await rejectEdge('设计参数坏文本', { designParamsJson: '{x' }, 'INVALID_JSON');
      await rejectEdge('介质过长', { medium: 'x'.repeat(65) }, 'TEXT_TOO_LONG');
      assert.strictEqual((await updEdge('he2', { flowQuantity: 3, flowUnit: 'kg/h' })).ok, true, '未绑定流量字段：任一字典单位可用');
      assert.strictEqual((await updEdge('he2', { flowQuantity: 3, flowUnit: '约摸度' })).ok, false);
    });

    // ④ 原子性与老数据 ───────────────────────────────────────────────────────
    await test('④ 留痕失败则主写入连带回滚（修改记录写不进去时，节点 / 连线都不得改）', async () => {
      const orig0 = configurationChangeSetService.registerAutoApplied;
      configurationChangeSetService.registerAutoApplied = () => { throw new Error('模拟留痕失败'); };
      try {
        const nBefore = nodeRow('hn1').physical_constraints_json; const eBefore = JSON.stringify(edgeRow('he1')); const c0 = counts();
        const r1 = await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 100, max: 200 } }) });
        const r2 = await updEdge('he1', { designPressure: 1.5 });
        assert.strictEqual(r1.ok, false); assert.strictEqual(r2.ok, false);
        assert.strictEqual(nodeRow('hn1').physical_constraints_json, nBefore); assert.strictEqual(JSON.stringify(edgeRow('he1')), eBefore);
        assert.deepStrictEqual(counts(), c0, '审计也不得留下半截');
      } finally { configurationChangeSetService.registerAutoApplied = orig0; }
    });
    await test('④ 老数据不拦无关保存：库里原有的非规范项（未知参数的范围、其它键）原样保留；只有被改动的项才校验', async () => {
      assert.strictEqual((await updNode('hn2', { displayName: '二号储罐' })).ok, true);
      const legacy = JSON.parse(nodeRow('hn2').physical_constraints_json);
      const next = Object.assign({}, legacy, { hh_temp: { min: 300, max: 400, unit: '°C' } });
      assert.strictEqual((await updNode('hn2', { physicalConstraintsJson: JSON.stringify(next) })).ok, true, '只新增一项，老的未知参数范围不应拦住');
      assert.deepStrictEqual(JSON.parse(nodeRow('hn2').physical_constraints_json), next);
      const touched = Object.assign({}, next, { legacy_unknown: { min: 9, max: 3 } });
      const r = await updNode('hn2', { physicalConstraintsJson: JSON.stringify(touched) });
      assert.strictEqual(r.ok, false, '动了老项就要校验'); assert.ok(['BOUNDS_INVERTED', 'FIELD_UNKNOWN'].includes(r.errorCode));
    });
    await test('④ 不存在 / 已删除的目标给 NOT_FOUND，不留痕；通道仍要求令牌与许可（鉴权段未被旁路）', async () => {
      const c0 = counts();
      assert.strictEqual((await updNode('no_such_node', { physicalConstraintsJson: null })).errorCode, 'NOT_FOUND');
      assert.strictEqual((await updEdge('no_such_edge', { designPressure: 1 })).errorCode, 'NOT_FOUND');
      assert.deepStrictEqual(counts(), c0);
      const src = read('src', 'main', 'ipc', 'graph.ts').replace(/\r\n/g, '\n');
      const un = src.slice(src.indexOf("ipcMain.handle('graph:updateNode'")); assert.ok(/requireGraphEdit\(capabilityToken\)/.test(un.slice(0, 400)));
      const ue = src.slice(src.indexOf("ipcMain.handle('graph:updateEdge'")); assert.ok(/requireGraphEdit\(capabilityToken\)/.test(ue.slice(0, 400)));
      assert.ok(/graphBoundaryEditService\.updateNode\(/.test(un.slice(0, 1600)) && /graphBoundaryEditService\.updateEdge\(/.test(ue.slice(0, 2400)), '两通道都经边界编辑服务');
      assert.ok(!/ipcMain\.handle\('graph:(set|save|update)[A-Za-z]*(Constraint|Design|Boundary)/.test(src), '不另开写通道');
    });

    // ⑤ 读取方随之可见 ───────────────────────────────────────────────────────
    await test('⑤ 约束编译集读到新值：设备工作区约束的上下限等于编辑器写入值；改完再读是新值；清空后消失', async () => {
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 320, max: 470, unit: '°C' } }) })).ok, true);
      const pick = () => plain(compiler.compileForProcess(P, { operation: 'INSPECT' }, db).constraints.filter(c => c.kind === 'EQUIPMENT_WORKSPACE' && c.source.source_id === 'hn1'));
      let ws = pick(); assert.strictEqual(ws.length, 1); assert.deepStrictEqual([ws[0].lower, ws[0].upper, ws[0].scope.field_codes[0]], [320, 470, 'hh_temp']);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 340, max: 450, unit: '°C' } }) })).ok, true);
      ws = pick(); assert.deepStrictEqual([ws[0].lower, ws[0].upper], [340, 450]);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: null })).ok, true); assert.strictEqual(pick().length, 0);
      assert.strictEqual((await updNode('hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 340, max: 450, unit: '°C' } }) })).ok, true);
    });
    await test('⑤ 参数边界卡读到新值：设备物理约束挂在对应参数卡上带新上下限；连线设计参数按流量字段归卡，值是新值', async () => {
      assert.strictEqual((await updEdge('he1', { designPressure: 2.2, designTemperature: 300, flowQuantity: 8, flowUnit: 't/h', medium: '氮气' })).ok, true);
      const v = plain(cards.getCards(P, db));
      const ws = v.cards.find(c => c.field_code === 'hh_temp').items.find(i => i.type === 'node_workspace' && i.source.source_id === 'hn1');
      assert.deepStrictEqual([ws.lower, ws.upper, ws.source.source_id], [340, 450, 'hn1']);
      const ed = v.cards.find(c => c.field_code === 'hh_flow').items.find(i => i.type === 'edge_design');
      assert.deepStrictEqual([ed.edge.flow_quantity, ed.edge.flow_unit, ed.edge.design_pressure, ed.edge.design_temperature, ed.edge.medium], [8, 't/h', 2.2, 300, '氮气']);
    });
    await test('⑤ 矛盾检查（S6-2 裁定 ①）：节点工作范围颠倒记 bounds_inverted、超出物理极值记 safe_beyond_physical（subject=node_workspace）；合法范围不报', async () => {
      const kinds = () => plain(conflicts.check(P, db).conflicts.filter(c => c.subject === 'node_workspace'));
      assert.deepStrictEqual(kinds(), [], '编辑器写入的合法范围（在 250~550 内）不应报矛盾');
      // 经导入等旁路写入的老数据：编辑器不会产生，但检查必须能发现
      db.prepare("UPDATE cp_graph_nodes SET physical_constraints_json=? WHERE node_id='hn1'").run(JSON.stringify({ hh_temp: { min: 470, max: 320 } }));
      let k = kinds(); assert.strictEqual(k.length, 1); assert.strictEqual(k[0].kind, 'bounds_inverted'); assert.deepStrictEqual([k[0].lower, k[0].upper, k[0].field_code, k[0].subject_name], [470, 320, 'hh_temp', '一号反应器']);
      assert.deepStrictEqual(plain(k[0].editor), { kind: 'graph_node', node_id: 'hn1', focus: 'node_constraints' });
      db.prepare("UPDATE cp_graph_nodes SET physical_constraints_json=? WHERE node_id='hn1'").run(JSON.stringify({ hh_temp: { min: 200, max: 600 } }));
      k = kinds(); assert.strictEqual(k.length, 1); assert.strictEqual(k[0].kind, 'safe_beyond_physical'); assert.strictEqual(k[0].side, 'both');
      assert.deepStrictEqual([k[0].ref_lower, k[0].ref_upper], [250, 550]);
      db.prepare("UPDATE cp_graph_nodes SET physical_constraints_json=? WHERE node_id='hn1'").run(JSON.stringify({ hh_temp: { min: 300, max: 600 } }));
      k = kinds(); assert.strictEqual(k.length, 1); assert.strictEqual(k[0].side, 'upper');
      db.prepare("UPDATE cp_graph_nodes SET physical_constraints_json=? WHERE node_id='hn1'").run(JSON.stringify({ hh_temp: { min: 340, max: 450, unit: '°C' } }));
      assert.deepStrictEqual(kinds(), []);
    });

    // ⑥ 「在哪里改」直达 ─────────────────────────────────────────────────────
    const view = plain(cards.getCards(P, db));
    const allItems = view.cards.flatMap(c => c.items).concat(view.process_items.map(p => p.item));
    await test('⑥ 卡片编辑器指向：设备物理约束 → focus=node_constraints；连线设计参数 → focus=edge_design 且带 edge_id；矛盾提示（连线流量单位）同样带', async () => {
      const ws = allItems.filter(i => i.type === 'node_workspace'); assert.ok(ws.length >= 1);
      for (const i of ws) assert.strictEqual(i.editor.focus, 'node_constraints');
      const ed = allItems.filter(i => i.type === 'edge_design'); assert.ok(ed.length >= 1);
      for (const i of ed) { assert.strictEqual(i.editor.focus, 'edge_design'); assert.strictEqual(i.editor.edge_id, i.source.source_id); }
      db.prepare("UPDATE cp_graph_edges SET flow_unit='kg/h' WHERE edge_id='he1'").run();
      const cf = plain(conflicts.check(P, db).conflicts.find(c => c.subject === 'edge_flow_unit'));
      assert.deepStrictEqual(cf.editor, { kind: 'graph_node', node_id: 'hn1', focus: 'edge_design', edge_id: 'he1' });
      db.prepare("UPDATE cp_graph_edges SET flow_unit='t/h' WHERE edge_id='he1'").run();
    });
    const el = { innerHTML: '', querySelector: () => null };
    const rcCalls = { switched: [] };
    const rc = loadRenderer(['src/renderer/pages/page-rules-center.js'], {
      getPageContentEl: () => el, showSkeleton: () => {}, switchPage: (p) => rcCalls.switched.push(p),
      gwToolbar: () => '', gwEmpty: () => '', gwDataTable: () => '', gwTag: () => '',
      document: { getElementById: () => null },
      window: { api: { graph: { listProcesses: async () => ({ ok: true, data: [] }) }, rule: {} } },
    });
    await test('⑥ 规则页「在哪里改」：把 focus / 节点 / 连线 / 工艺记成工艺组态待办并切页；无 focus 的老指向不留待办；提示语区分两类', async () => {
      rc.context._rulesBoundaryProcess = P;
      await rc.context._boundaryOpenEditor({ kind: 'graph_node', node_id: 'hn1', focus: 'edge_design', edge_id: 'he1' });
      assert.deepStrictEqual(plain(rc.window._pgPendingBoundaryEdit), { processCode: P, focus: 'edge_design', nodeId: 'hn1', edgeId: 'he1' });
      assert.strictEqual(rc.window._pgPendingSelectNodeId, 'hn1'); assert.deepStrictEqual(rcCalls.switched, ['page-process-graph']);
      await rc.context._boundaryOpenEditor({ kind: 'graph_node', node_id: 'hn2', focus: 'node_constraints' });
      assert.deepStrictEqual(plain(rc.window._pgPendingBoundaryEdit), { processCode: P, focus: 'node_constraints', nodeId: 'hn2', edgeId: null });
      await rc.context._boundaryOpenEditor({ kind: 'graph_node', node_id: 'hn3' });
      assert.strictEqual(rc.window._pgPendingBoundaryEdit, null);
      const h1 = rc.context._bcEditHint({ kind: 'graph_node', node_id: 'a', focus: 'edge_design' }); const h2 = rc.context._bcEditHint({ kind: 'graph_node', node_id: 'a', focus: 'node_constraints' });
      assert.ok(h1 !== h2 && h1.includes('设计参数') && h2.includes('物理约束'), h1 + '|' + h2);
    });
    await test('⑥ 矛盾提示文案：设备工作范围颠倒 / 超出物理极值转成人话（带设备名、参数名、数值），不露编码', async () => {
      db.prepare("UPDATE cp_graph_nodes SET physical_constraints_json=? WHERE node_id='hn1'").run(JSON.stringify({ hh_temp: { min: 470, max: 320 } }));
      let c = plain(conflicts.check(P, db).conflicts.find(x => x.subject === 'node_workspace'));
      let line = rc.context._bcConflictText(c);
      assert.ok(line.includes('一号反应器') && line.includes('反应温度') && line.includes('320') && line.includes('470') && line.includes('工作范围'), line);
      db.prepare("UPDATE cp_graph_nodes SET physical_constraints_json=? WHERE node_id='hn1'").run(JSON.stringify({ hh_temp: { min: 200, max: 600 } }));
      c = plain(conflicts.check(P, db).conflicts.find(x => x.subject === 'node_workspace'));
      line = rc.context._bcConflictText(c);
      assert.ok(line.includes('一号反应器') && line.includes('超出了物理极值') && line.includes('250') && line.includes('550'), line);
      assert.ok(!/hh_temp|hn1/.test(line), '不露编码：' + line);
      db.prepare("UPDATE cp_graph_nodes SET physical_constraints_json=? WHERE node_id='hn1'").run(JSON.stringify({ hh_temp: { min: 340, max: 450, unit: '°C' } }));
    });

    // ⑦ 渲染：编辑器 ─────────────────────────────────────────────────────────
    const graphNodes = db.prepare('SELECT * FROM cp_graph_nodes WHERE process_code=?').all(P);
    const graphEdges = db.prepare('SELECT * FROM cp_graph_edges').all();
    const fieldRows = db.prepare('SELECT * FROM field_dictionary WHERE process_code=?').all(P);
    const unitRows = db.prepare('SELECT unit_code, display_label FROM units').all();
    const mkEd = (overrides = {}) => {
      const log = { selected: [], updates: [], toasts: [], opened: [], labels: [], process: [] };
      const store = {};
      const elOf = (id) => store[id] || (store[id] = { value: '', id });
      const cells = { hn1: { getData: () => ({ process_code: P, physical_constraints_json: nodeRow('hn1').physical_constraints_json }), setData: (d) => { log.cellData = d; } }, he1: { setLabels: (l) => log.labels.push(l) } };
      const api = {
        graph: {
          listAll: async () => ({ ok: true, data: { nodes: graphNodes.map(n => ({ ...n, physical_constraints_json: nodeRow(n.node_id).physical_constraints_json })), edges: graphEdges.map(e => edgeRow(e.edge_id)) } }),
          listNodeMetrics: async () => ({ ok: true, data: [{ field_code: 'hh_temp' }] }),
          updateNode: async (...a) => { log.updates.push(['node', ...a]); return overrides.updateResult || { ok: true, data: {} }; },
          updateEdge: async (...a) => { log.updates.push(['edge', ...a]); return overrides.updateResult || { ok: true, data: {} }; },
        },
        dict: { listFields: async () => ({ ok: true, data: fieldRows }) },
        unit: { listAll: async () => ({ ok: true, data: unitRows }) },
      };
      const r = loadRenderer(['src/renderer/pages/process-graph/boundary-editors.js'], {
        document: { getElementById: (id) => (store[id] || (id.startsWith('pgb') ? null : null)) },
        gwApiErr: (res, fallback) => (res && (res.errorMsg || res.error || res.stack || res.message)) || fallback,
        _pgCurrentProcessCode: P,
        _pgGraph: { getCellById: (id) => cells[id] || null },
        _pgRequestEditToken: async () => (overrides.noToken ? null : 'TOKEN'),
        _pgSelectNode: async (id) => { log.selected.push(id); },
        _pgBuildEdgeConfig: (e) => ({ labels: [{ medium: e.medium }] }),
        pgOnProcessFilterChange: async (code) => { if (overrides.switchFails) throw new Error('boom-switch'); log.process.push(code); },
        window: { api },
      });
      return { r, log, store, elOf, api };
    };
    const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
    await test('⑦ 节点编辑器：参数与单位都是下拉（先列该设备已绑定的测点）、已有项回填、其它键原样保留；人语无字段编码；转义；无内联脚本', async () => {
      const e = mkEd();
      await e.r.context.pgbOpenNodeConstraints('hn1');
      const modal = e.r.modals[e.r.modals.length - 1]; assert.ok(modal, '应弹出编辑器');
      const body = modal.body;
      assert.ok(modal.title.includes('一号反应器'));
      assert.ok(/<select[^>]*class="form-select pgb-field" id="pgbF_0"/.test(body), '参数是下拉');
      assert.ok(/<select[^>]*class="form-select pgb-unit" id="pgbU_0"/.test(body), '单位是下拉');
      assert.ok(/<optgroup label="该设备已绑定的测点">[\s\S]*反应温度[\s\S]*<optgroup label="本工艺其它参数">/.test(body), '已绑定测点在前');
      assert.ok(/<option value="hh_temp" selected>/.test(body), '已有项回填参数');
      assert.ok(/id="pgbMin_0"[^>]*value="340"/.test(body) && /id="pgbMax_0"[^>]*value="450"/.test(body));
      assert.ok(/<option value="°C" selected>/.test(body), '单位回填');
      for (const u of ['MPa', 't/h', 'kg/h']) assert.ok(body.includes(`value="${u}"`), '单位来自字典：' + u);
      const visible = text(body); assert.ok(!/hh_temp|hh_press|hh_flow/.test(visible), '界面文字不得露字段编码：' + visible);
      assert.ok(body.includes('&lt;b&gt;x&lt;/b&gt;量') && !body.includes('<b>x</b>量'), '字段名转义');
      assert.ok(!/\son[a-z]+\s*=/.test(body) && !/<script|javascript:/i.test(body), '无内联脚本');
      assert.ok(/data-act="pgb\.nodeSave"/.test(modal.footer) && /data-act="pgb\.nodeAddRow"/.test(body));
      const other = mkEd(); await other.r.context.pgbOpenNodeConstraints('hn2');
      assert.ok(text(other.r.modals[0].body).includes('另有 2 项设置按原样保留'), '老的非规范项只提示数量、不展示');
    });
    await test('⑦ 节点保存：入参 = 结构化 JSON（保留其它键）+ 令牌；成功后关窗提示并刷新；前端先拦颠倒 / 非数值 / 重复 / 未选参数', async () => {
      const e = mkEd(); await e.r.context.pgbOpenNodeConstraints('hn1');
      const set = (i, f, mn, mx, u) => { e.elOf('pgbF_' + i).value = f; e.elOf('pgbMin_' + i).value = mn; e.elOf('pgbMax_' + i).value = mx; e.elOf('pgbU_' + i).value = u; };
      set(0, 'hh_temp', '350', '440', '°C');
      await e.r.actions['pgb.nodeSave']();
      assert.deepStrictEqual(plain(e.log.updates), [['node', 'hn1', { physicalConstraintsJson: JSON.stringify({ hh_temp: { min: 350, max: 440, unit: '°C' } }) }, 'TOKEN']], JSON.stringify(e.r.toasts));
      assert.ok(e.r.toasts.some(t => t.type === 'success'), JSON.stringify(e.r.toasts));
      // 前端校验
      const bad = async (label, mn, mx, fieldCode = 'hh_temp') => {
        const x = mkEd(); await x.r.context.pgbOpenNodeConstraints('hn1');
        const s = (i, f, a, b, u) => { x.elOf('pgbF_' + i).value = f; x.elOf('pgbMin_' + i).value = a; x.elOf('pgbMax_' + i).value = b; x.elOf('pgbU_' + i).value = u; };
        s(0, fieldCode, mn, mx, '°C'); await x.r.actions['pgb.nodeSave']();
        assert.deepStrictEqual(x.log.updates, [], label + ' 不得调用通道'); assert.ok(x.r.toasts.some(t => t.type === 'error'), label);
      };
      await bad('颠倒', '450', '350'); await bad('非数值', 'abc', '5'); await bad('两端皆空（Q-186 起允许只填一端，但不能都空）', '', ''); await bad('未选参数', '1', '2', '');
      const dup = mkEd(); await dup.r.context.pgbOpenNodeConstraints('hn1');
      await dup.r.actions['pgb.nodeAddRow'](); // 第二行
      const sd = (i, f, a, b) => { dup.elOf('pgbF_' + i).value = f; dup.elOf('pgbMin_' + i).value = a; dup.elOf('pgbMax_' + i).value = b; dup.elOf('pgbU_' + i).value = '°C'; };
      sd(0, 'hh_temp', '1', '2'); sd(1, 'hh_temp', '3', '4'); await dup.r.actions['pgb.nodeSave'](); assert.deepStrictEqual(dup.log.updates, []);
      const noTok = mkEd({ noToken: true }); await noTok.r.context.pgbOpenNodeConstraints('hn1'); noTok.elOf('pgbF_0').value = 'hh_temp'; noTok.elOf('pgbMin_0').value = '1'; noTok.elOf('pgbMax_0').value = '2'; noTok.elOf('pgbU_0').value = '°C';
      await noTok.r.actions['pgb.nodeSave'](); assert.deepStrictEqual(noTok.log.updates, [], '没有二次验证不调用通道');
      const rej = mkEd({ updateResult: { ok: false, errorMsg: '「反应温度」的下限必须小于上限' } }); await rej.r.context.pgbOpenNodeConstraints('hn1');
      rej.elOf('pgbF_0').value = 'hh_temp'; rej.elOf('pgbMin_0').value = '1'; rej.elOf('pgbMax_0').value = '2'; rej.elOf('pgbU_0').value = '°C';
      await rej.r.actions['pgb.nodeSave'](); assert.ok(rej.r.toasts.some(t => t.type === 'error' && t.message.includes('下限必须小于上限')), '服务端的拒绝原因要给用户看');
    });
    await test('⑦ 保存时按原样保留编辑器之外的内容：只改一项，其它键与老的非规范项原样带回；连线的嵌套设计参数同样保留', async () => {
      const e = mkEd(); await e.r.context.pgbOpenNodeConstraints('hn2');
      const before = JSON.parse(nodeRow('hn2').physical_constraints_json);
      e.elOf('pgbF_0').value = 'hh_temp'; e.elOf('pgbMin_0').value = '310'; e.elOf('pgbMax_0').value = '410'; e.elOf('pgbU_0').value = '°C';
      await e.r.actions['pgb.nodeSave']();
      const sent = JSON.parse(plain(e.log.updates[0])[2].physicalConstraintsJson);
      assert.deepStrictEqual(sent, Object.assign({}, before, { hh_temp: { min: 310, max: 410, unit: '°C' } }));
      assert.strictEqual(sent.max_temp, 250); assert.deepStrictEqual(sent.legacy_unknown, { min: 1, max: 2 });
    });
    await test('⑦ 选参数后单位默认取该参数登记的单位；删一项后保存为空 → 入参为 null（清空）', async () => {
      const e = mkEd(); await e.r.context.pgbOpenNodeConstraints('hn1');
      await e.r.actions['pgb.nodeAddRow'](); e.elOf('pgbF_0').value = 'hh_temp'; e.elOf('pgbMin_0').value = '340'; e.elOf('pgbMax_0').value = '450'; e.elOf('pgbU_0').value = '°C';
      e.elOf('pgbF_1').value = 'hh_press'; e.elOf('pgbMin_1').value = ''; e.elOf('pgbMax_1').value = ''; e.elOf('pgbU_1').value = '';
      await e.r.actions['pgb.nodeFieldChange'](1);
      const body = e.r.context.document.getElementById('pgbRows'); // 重绘宿主在本夹具里不存在 → 以状态为准
      assert.strictEqual(plain(e.r.context._pgbState.rows[1]).unit, 'MPa', '默认单位取字段登记单位');
      await e.r.actions['pgb.nodeRemoveRow'](1); await e.r.actions['pgb.nodeRemoveRow'](0);
      await e.r.actions['pgb.nodeSave']();
      assert.deepStrictEqual(plain(e.log.updates), [['node', 'hn1', { physicalConstraintsJson: null }, 'TOKEN']]);
      void body;
    });
    await test('⑦ 连线编辑器：压力 / 温度 / 流量 / 流量单位下拉 / 介质 / 其它设计参数行；显示绑定流量参数及其单位；转义；无内联脚本', async () => {
      db.prepare("UPDATE cp_graph_edges SET medium='<b>x</b>汽', design_pressure=2.2, design_temperature=300, flow_quantity=8, flow_unit='t/h', design_params_json=? WHERE edge_id='he1'").run(JSON.stringify({ 壁厚: 8, 嵌套: { a: 1 } }));
      const e = mkEd(); await e.r.context.pgbOpenEdgeDesign('he1');
      const modal = e.r.modals[e.r.modals.length - 1]; assert.ok(modal, JSON.stringify(e.r.toasts)); const body = modal.body;
      assert.ok(modal.title.includes('一号反应器') && modal.title.includes('二号储罐'));
      assert.ok(/id="pgbPressure"[^>]*value="2.2"/.test(body) && /id="pgbTemperature"[^>]*value="300"/.test(body) && /id="pgbFlow"[^>]*value="8"/.test(body));
      assert.ok(/<select[^>]*id="pgbFlowUnit"/.test(body) && /<option value="t\/h" selected>/.test(body), '流量单位是下拉');
      assert.ok(text(body).includes('绑定的流量参数：进料流量，单位 t/h'), text(body));
      assert.ok(body.includes('value="&lt;b&gt;x&lt;/b&gt;汽"') && !body.includes('<b>x</b>汽'), '介质转义');
      assert.ok(/id="pgbEN_0"[^>]*value="壁厚"/.test(body) && /id="pgbEV_0"[^>]*value="8"/.test(body), '其它设计参数行');
      assert.ok(text(body).includes('另有 1 项设置按原样保留'), '嵌套项按原样保留');
      assert.ok(!/hh_flow/.test(text(body)) && !/\son[a-z]+\s*=/.test(body) && !/<script/i.test(body));
    });
    await test('⑦ 连线保存：入参正确（数值化、清空为 null、其它参数合并保留嵌套项）；成功就地刷新标签；前端拦非数值 / 负值 / 有流量无单位', async () => {
      const e = mkEd(); await e.r.context.pgbOpenEdgeDesign('he1');
      const v = (id, x) => { e.elOf(id).value = x; };
      v('pgbMedium', '氮气'); v('pgbPressure', '3.5'); v('pgbTemperature', ''); v('pgbFlow', '9'); v('pgbFlowUnit', 't/h'); v('pgbEN_0', '壁厚'); v('pgbEV_0', '10');
      await e.r.actions['pgb.edgeSave']();
      assert.strictEqual(e.log.updates.length, 1); const [kind, id, params, tok] = plain(e.log.updates[0]);
      assert.deepStrictEqual([kind, id, tok], ['edge', 'he1', 'TOKEN']);
      assert.deepStrictEqual([params.medium, params.designPressure, params.designTemperature, params.flowQuantity, params.flowUnit], ['氮气', 3.5, null, 9, 't/h']);
      assert.deepStrictEqual(JSON.parse(params.designParamsJson), { 壁厚: 10, 嵌套: { a: 1 } });
      assert.strictEqual(e.log.labels.length, 1, '就地刷新连线标签');
      const bad = async (label, setter) => {
        const x = mkEd(); await x.r.context.pgbOpenEdgeDesign('he1'); const s = (id, val) => { x.elOf(id).value = val; };
        s('pgbMedium', ''); s('pgbPressure', ''); s('pgbTemperature', ''); s('pgbFlow', ''); s('pgbFlowUnit', ''); s('pgbEN_0', '壁厚'); s('pgbEV_0', '1');
        setter(s); await x.r.actions['pgb.edgeSave']();
        assert.deepStrictEqual(x.log.updates, [], label + ' 不得调用通道'); assert.ok(x.r.toasts.some(t => t.type === 'error'), label);
      };
      await bad('压力非数值', s => s('pgbPressure', 'abc')); await bad('负压力', s => s('pgbPressure', '-1')); await bad('绝对零度以下', s => s('pgbTemperature', '-500'));
      await bad('流量无单位', s => { s('pgbFlow', '5'); s('pgbFlowUnit', ''); }); await bad('其它参数缺名称', s => { s('pgbEN_0', ''); s('pgbEV_0', '3'); });
      const x = mkEd(); await x.r.context.pgbOpenEdgeDesign('he1');
      x.elOf('pgbMedium').value = ''; x.elOf('pgbPressure').value = ''; x.elOf('pgbTemperature').value = ''; x.elOf('pgbFlow').value = ''; x.elOf('pgbFlowUnit').value = '';
      x.elOf('pgbEN_0').value = ''; x.elOf('pgbEV_0').value = '';
      await x.r.actions['pgb.edgeSave']();
      const p2 = plain(x.log.updates[0])[2]; assert.deepStrictEqual([p2.medium, p2.designPressure, p2.flowQuantity, p2.flowUnit], [null, null, null, null], '全部清空 = 删除');
      assert.deepStrictEqual(JSON.parse(p2.designParamsJson), { 嵌套: { a: 1 } }, '清空可编辑项后嵌套项仍保留');
    });
    await test('⑥ 工艺组态消费待办：连线 → 打开该连线的设计参数编辑器；设备 → 选中并打开物理约束编辑器；用后清空；无待办不动作；不在当前视图时先切工艺；失败给提示不抛', async () => {
      const e1 = mkEd(); e1.r.window._pgPendingBoundaryEdit = { processCode: P, focus: 'edge_design', nodeId: 'hn1', edgeId: 'he1' };
      await e1.r.context._pgConsumePendingBoundaryEdit();
      assert.strictEqual(e1.r.window._pgPendingBoundaryEdit, null); assert.deepStrictEqual(e1.log.selected, ['hn1'], '先选中连线所在的设备');
      assert.ok(e1.r.modals.length === 1 && e1.r.modals[0].title.includes('连线设计参数'), '打开连线设计参数编辑器');
      const e2 = mkEd(); e2.r.window._pgPendingBoundaryEdit = { processCode: P, focus: 'node_constraints', nodeId: 'hn1', edgeId: null };
      await e2.r.context._pgConsumePendingBoundaryEdit();
      assert.deepStrictEqual(e2.log.selected, ['hn1']); assert.ok(e2.r.modals[0].title.includes('设备物理约束'));
      const e3 = mkEd(); await e3.r.context._pgConsumePendingBoundaryEdit(); assert.deepStrictEqual([e3.r.modals.length, e3.log.selected, e3.log.process], [0, [], []]);
      const e4 = mkEd(); e4.r.window._pgPendingBoundaryEdit = { processCode: 'other_proc', focus: 'node_constraints', nodeId: 'not_in_view', edgeId: null };
      await e4.r.context._pgConsumePendingBoundaryEdit(); assert.deepStrictEqual(e4.log.process, ['other_proc'], '目标不在当前视图 → 先切到它所在的工艺');
      const e5 = mkEd(); e5.api.graph.listAll = async () => { throw new Error('boom'); }; e5.r.window._pgPendingBoundaryEdit = { processCode: P, focus: 'edge_design', nodeId: 'hn1', edgeId: 'he1' };
      await e5.r.context._pgConsumePendingBoundaryEdit(); assert.ok(e5.r.toasts.some(t => t.type === 'error'));
      // 外层 catch 自己的提示：切工艺这一步抛错（不经任何编辑器内部的 try/catch）→ 必须有「打开编辑器失败」提示，不得静默
      const e6 = mkEd({ switchFails: true }); e6.r.window._pgPendingBoundaryEdit = { processCode: 'other_proc', focus: 'node_constraints', nodeId: 'not_in_view', edgeId: null };
      await e6.r.context._pgConsumePendingBoundaryEdit();
      assert.ok(e6.r.toasts.some(x => x.type === 'error' && String(x.message).includes('打开编辑器失败')), '消费待办失败必须给出提示');
    });

    // ⑧ 静态：面板接线 / 样式 / 词条 / 审计名 / 登记 / 链尾 ─────────────────────
    await test('⑧ 面板与入口接线：节点面板有「物理约束」区并加载摘要；关联边每行有「设计参数」入口；连线右键菜单有「编辑设计参数」；渲染入口消费待办；懒加载清单先于主文件登记', () => {
      const pg = read('src', 'renderer', 'pages', 'page-process-graph.js').replace(/\r\n/g, '\n');
      assert.ok(pg.includes("pgbNodeConstraints_' + safeId") && pg.includes("gwAction('pgb.nodeOpen', nd.node_id || '')") && /pgbLoadNodeConstraints\(nodeId\);\n  await _pgLoadInspectorMetrics\(nodeId\);/.test(pg));
      assert.ok(pg.includes("gwAction('pgb.edgeOpen', e.id)"));
      assert.ok(pg.includes("'edit-edge-design'") && /action === 'edit-edge-design'[^\n]*pgbOpenEdgeDesign\(args\[0\]\)/.test(pg));
      assert.ok(/await _pgConsumePendingFieldEdit\(\);\n  await _pgConsumePendingBoundaryEdit\(\);\n\}/.test(pg), '渲染入口消费待办');
      const app = read('src', 'renderer', 'app.js').replace(/\r\n/g, '\n');
      const iMod = app.indexOf("'pages/process-graph/boundary-editors.js'");
      assert.ok(iMod > 0 && app.slice(iMod, iMod + 700).includes("'pages/page-process-graph.js'"), '编辑器模块须在懒加载清单里、先于主文件');
      const mod = read('src', 'renderer', 'pages', 'process-graph', 'boundary-editors.js');
      assert.ok(!/\son(click|change|input)\s*=|javascript:/.test(mod), '无内联脚本');
      assert.ok(/escapeHtml\(r\.name\)/.test(mod) && /escapeHtml\(edge\.medium \|\| ''\)/.test(mod));
    });
    await test('⑧ 样式、英文词条（编辑器里每条 t() 都有）、审计动作人话名齐全', () => {
      const css = read('src', 'renderer', 'styles.css');
      for (const c of ['pgb-summary', 'pgb-sum-row', 'pgb-form', 'pgb-row', 'pgb-field', 'pgb-num', 'pgb-unit', 'pgb-pair', 'pgb-field-block', 'pgb-label', 'pgb-empty']) assert.ok(new RegExp('\\.' + c + '\\b').test(css), c);
      const en = read('src', 'renderer', 'locales', 'en.js');
      const mod = read('src', 'renderer', 'pages', 'process-graph', 'boundary-editors.js');
      const keys = new Set(); const re = new RegExp("\\bt\\('((?:[^'\\\\]|\\\\.)*)'", 'g'); let m; while ((m = re.exec(mod))) keys.add(m[1]);
      ['物理约束', '编辑', '设计参数', '编辑设计参数', '在工艺组态里修改这条连线的设计参数', '在工艺组态里修改这台设备的物理约束', '设备「{rule}」给「{name}」设的工作范围上限 {hi} 不大于下限 {lo}', '设备「{rule}」给「{name}」设的工作范围 {range} 超出了物理极值 {ref}'].forEach(k => keys.add(k));
      const missing = [...keys].filter(k => !en.includes(JSON.stringify(k)) && !en.includes("'" + k + "'")); assert.deepStrictEqual(missing, [], '缺英文词条');
      const labels = read('src', 'renderer', 'human-labels.js');
      assert.ok(/GRAPH_NODE_CONSTRAINTS_UPDATED: '修改设备物理约束'/.test(labels) && /GRAPH_EDGE_DESIGN_UPDATED: '修改连线设计参数'/.test(labels));
      assert.ok(en.includes('"修改设备物理约束"') && en.includes('"修改连线设计参数"'));
    });
    await test('⑧ 门接进 test:quality-gates-v68 链内，且各 npm 脚本不超 8000 字符', () => {
      const pkg = JSON.parse(read('package.json'));
      assert.strictEqual(pkg.scripts['test:v68-h16-graph-boundary-editors'], 'electron --no-sandbox test/v68-h16-graph-boundary-editors.js');
      const chain = pkg.scripts['test:quality-gates-v68'].split(' && ').map(s => s.trim());
      assert.ok(chain.includes('npm run test:v68-h16-graph-boundary-editors'), '门须在链内（后续新门可接在其后）');
      for (const [k, v] of Object.entries(pkg.scripts)) assert.ok(v.length <= 8000, k + ' 超长 ' + v.length);
    });

    console.log(`\nV6.8 H16 graph boundary editors: ${total - failed}/${total} passed`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error); process.exitCode = 1;
  } finally {
    try { require(dist('main', 'database')).closeDatabase?.(); } catch { /* 忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode || 0);
  }
});
