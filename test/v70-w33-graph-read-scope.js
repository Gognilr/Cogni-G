'use strict';

// W3-3 Q106/Q186/Q104: renderer actions + actual graph-catalog handlers using a synthetic SQLite database.
// This does not substitute for the Windows Electron census, release, or field acceptance.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const vm = require('node:vm');
const source = (name) => readFileSync(resolve(__dirname, '..', name), 'utf8');
const ok = (data) => ({ ok: true, data });
const rejected = { ok: false, errorMsg: 'internal-fixture-data' };
const esc = (val) => String(val ?? '').replace(/[&<>"']/g, (v) => '##' + v.charCodeAt(0) + ';');
const nilEl = () => ({ innerHTML: '', addEventListener() {}, querySelector() { return null; } });
const plain = (val) => JSON.parse(JSON.stringify(val));

function renderer(api, nodes = {}) {
  const actions = new Map();
  const messages = [];
  let modal;
  let confirm;
  const state = { processCode: 'P', editMode: true, selectedNodeId: 'N1' };
  const context = {
    api,
    document: { addEventListener() {}, getElementById: (id) => nodes[id] || null },
    GwFeatureModules: { processGraphState: { get: (name) => state[name], set: (name, v) => { state[name] = v; } } },
    t: (s) => s, icon: () => '', escapeHtml: esc, cycleTypeLabels: {},
    gwEmpty: ({ title, action }) => '<section aria-label="' + esc(title) + '">' + action + '</section>',
    showToast: (text, kind) => messages.push([text, kind]),
    showModal: (title, body, footer) => { modal = { title, body, footer }; },
    closeModal: () => {},
    showConfirmModal: (_m, cb) => { confirm = cb; },
    gwApiErr: () => '未知错误',
    gwRegisterActions: (values) => Object.entries(values).forEach(([k, v]) => actions.set(k, v)),
    gwAction: (name) => 'data-action="' + name + '"',
    HumanLabels: { enumLabel: (_domain, code) => code === 'MEASURE_MAPPING_NOT_APPROVED' ? '映射未确认' : code },
  };
  context.gwAction.on = (_, name) => context.gwAction(name);
  context.window = context;
  vm.runInNewContext(source('src/renderer/pages/page-process-graph.js'), context);
  context._pgRequestEditToken = async () => 'synthetic-token';
  return { context, actions, messages, modal: () => modal, confirm: () => confirm() };
}

test('Q106 inspector: failed list is not unbound; actual delegated retry yields true empty', async () => {
  const host = nilEl();
  const r = renderer({ graph: { listNodeMetrics: async () => rejected } }, { pgMetricList_N1: host });
  await r.context._pgLoadInspectorMetrics('N1');
  assert.match(host.innerHTML, /读取失败/);
  assert.match(host.innerHTML, /data-action="pg.retryInspectorMetrics"/);
  assert.doesNotMatch(host.innerHTML, /暂无.*绑定|internal-fixture-data/);
  r.context.api.graph.listNodeMetrics = async () => ok([]);
  await r.actions.get('pg.retryInspectorMetrics')('N1');
  assert.match(host.innerHTML, /暂无测点绑定/);
  assert.doesNotMatch(host.innerHTML, /读取失败/);
});

test('Q106 picker cannot offer new binding if existing occupancy is unknown', async () => {
  const r = renderer({
    dict: { listFields: async () => ok([]) },
    graph: { listNodeMetrics: async () => ok([]), listAllBoundMetrics: () => { throw Error('fixture'); } }
  });
  await r.actions.get('pg.inspectorOpenMetricPicker')('N1');
  assert.match(r.modal().body, /读取失败/);
  assert.doesNotMatch(r.modal().body, /快速新建|字典暂无/);
  r.context.api.graph.listAllBoundMetrics = async () => ok([]);
  await r.actions.get('pg.inspectorOpenMetricPicker')('N1');
  assert.match(r.modal().body, /快速新建并绑定/);
  assert.doesNotMatch(r.modal().body, /读取失败/);
});

test('Q106/Q089 evidence: request matches strict field schema, failures are independent from real absence', async () => {
  const r = renderer({ measurement: {
    get: async (q) => {
      assert.deepEqual(plain(q), { field_code: 'F1' });
      return ok({ field_code: 'F1', field_name: '测试指标' });
    },
    evaluateBinding: async () => rejected,
    select: async (q) => {
      assert.deepEqual(plain(q), { field_code: 'F1', process_code: 'P' });
      return ok({ state: 'ABSENT', value: null, evidence_grade: 'ABSENT', reasons: ['MEASURE_MAPPING_NOT_APPROVED'] });
    },
    listExceptions: async () => rejected,
  } });
  await r.actions.get('pg.metricInspectState')('N1', 'F1', 'P');
  assert.match(r.modal().body, /测试指标/);
  assert.match(r.modal().body, /绑定门[^]*读取失败/);
  assert.match(r.modal().body, /无观测值[^]*无证据/);
  assert.match(r.modal().body, /映射未确认/);
  assert.match(r.modal().body, /当前工艺例外[^]*读取失败/);
  assert.doesNotMatch(r.modal().body, /0 条|MEASURE_MAPPING_NOT_APPROVED|internal-fixture-data/);
  assert.match(r.modal().footer, /pg.metricInspectState/);
  r.context.api.measurement.evaluateBinding = async () => ok({ allowed: true, reasons: [] });
  r.context.api.measurement.listExceptions = async () => ok([]);
  await r.actions.get('pg.metricInspectState')('N1', 'F1', 'P');
  assert.match(r.modal().body, /当前工艺例外：0 条/);
  assert.doesNotMatch(r.modal().body, /读取失败/);
});

test('Q106/Q148 scoped check: no checked node / no hydraulic warnings is not a pass; failed check can retry', async () => {
  const seenScopes = [];
  const r = renderer({
    graph: {
      getReadiness: async (p) => { seenScopes.push(p); return rejected; },
      validatePhysics: async (p) => { seenScopes.push(p); return ok({ mass_violations: [], head_warnings: [], mass_checked_nodes: 0 }); },
    },
    rule: { getBoundaryConflicts: async (p) => { seenScopes.push(p); throw Error('fixture'); } },
  });
  r.context.boundaryConflictsHtml = () => '<div>合成的边界检查结果</div>';
  await r.context.pgRunConfigCheck();
  assert.deepEqual(seenScopes, ['P', 'P', 'P']);
  assert.match(r.modal().body, /没有可检查的节点/);
  assert.match(r.modal().body, /不能据此确认液压头方向正确/);
  assert.doesNotMatch(r.modal().body, /所有非反馈边液压头方向正确/);
  assert.match(r.modal().body, /参数边界矛盾[^]*读取失败[^]*pg.runConfigCheck/);
  r.context.api.rule.getBoundaryConflicts = async () => ok({ conflicts: [] });
  await r.context.pgRunConfigCheck();
  assert.match(r.modal().body, /合成的边界检查结果/);
});

test('Q145 unrelated edit must not truncate original calibration seconds; clear is explicit null', async () => {
  const field = (newValue, oldValue) => ({
    value: newValue, getAttribute: (name) => name === 'value' ? oldValue : null,
  });
  const from = field('2026-12-09T07:07', '2026-12-09T07:07');
  const until = field('', '2026-12-18T06:14');
  let saved;
  const r = renderer({ measurement: { revise: async (q) => { saved = q; return ok(null); } } },
    { pgMeasureCalFrom: from, pgMeasureCalUntil: until });
  const oldTZ = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Shanghai';
    assert.equal(r.context._pgIsoToDatetimeLocal('2026-12-09T00:07:42.750Z'), '2026-12-09T08:07');
  } finally {
    if (oldTZ === undefined) delete process.env.TZ; else process.env.TZ = oldTZ;
  }
  await r.context.pgMetricSaveMeasurement('F1', 'N1');
  assert.ok(saved);
  assert.equal(Object.hasOwn(saved.patch, 'calibration_valid_from'), false);
  assert.equal(saved.patch.calibration_valid_until, null);
});

test('Q186 resetting throughput sends null and bad dates/numbers do not write', async () => {
  const throughput = { value: '' };
  const at = { value: '2026-12-09T08:30' };
  const calls = [];
  const r = renderer({ cycle: { resetHealthBaseline: async (q) => { calls.push(q); return ok(null); } } },
    { pgBaselineThroughput: throughput, pgBaselineAt: at });
  await r.context.pgDoResetBaseline('N1');
  assert.equal(calls[0].cumulative_throughput, null);
  throughput.value = '3junk';
  await r.context.pgDoResetBaseline('N1');
  throughput.value = '3'; at.value = 'not-a-date';
  await r.context.pgDoResetBaseline('N1');
  assert.equal(calls.length, 1);
});

test('Q104: a successful save ends undo; partial save retains only uncommitted operations', async () => {
  const calls = [];
  const r = renderer({ graph: { updateNode: async (key) => { calls.push(key); return key === 'N1' ? ok({}) : rejected; } } });
  r.context._pgGraph = {};
  r.context._pgPendingChanges = { N1: { x: 1 }, N2: { x: 2 } };
  r.context._pgUndoStack = [{ type: 'move', nodeId: 'N1' }, { type: 'rename', nodeId: 'N2' }];
  await r.context.pgSaveChanges();
  assert.deepEqual(calls, ['N1', 'N2']);
  assert.deepEqual(Object.keys(r.context._pgPendingChanges), ['N2']);
  assert.deepEqual(plain(r.context._pgUndoStack).map((u) => u.nodeId), ['N2']);
  r.context.api.graph.updateNode = async () => ok(null);
  await r.context.pgSaveChanges();
  assert.deepEqual(Object.keys(r.context._pgPendingChanges), []);
  assert.equal(r.context._pgUndoStack.length, 0);
});

test('Q186 renderer area list filters another process and exposes legacy as unassigned', () => {
  const host = nilEl();
  const r = renderer({}, { pgDictPanel_area: host });
  r.context._pgAreaDefsReadOk = true;
  r.context._pgAreaDefs = [
    { area_code: 'A', area_name: 'P范畴', area_segment: 1, process_code: 'P' },
    { area_code: 'B', area_name: 'Q范畴', area_segment: 1, process_code: 'Q' },
    { area_code: 'L', area_name: '历史区域', area_segment: 1, process_code: null },
  ];
  r.context._pgDictRenderAreaPanel();
  assert.match(host.innerHTML, /P范畴/);
  assert.doesNotMatch(host.innerHTML, /Q范畴/);
  assert.match(host.innerHTML, /历史区域[^]*历史字典未指定工艺/);
});

test('Q186 actual catalog IPC handlers / SQLite: scope, legacy preservation, referenced area, token and principal checked', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE cp_graph_area_defs (area_code TEXT PRIMARY KEY, area_name TEXT, area_segment INTEGER, sort_order INTEGER, process_code TEXT);' +
      'CREATE TABLE cp_graph_stage_defs (stage_code TEXT PRIMARY KEY, stage_name TEXT, area_code TEXT, sort_order INTEGER, process_code TEXT);');
    const routes = new Map();
    let actor = { id: 1, role: 'admin' };
    const scopeAccess = (who, p) => who.role === 'admin' || p === 'P';
    const err = (errorCode, errorMsg) => ({ ok: false, errorCode, errorMsg });
    const sandbox = {
      ipcMain: { handle: (k, v) => routes.set(k, v) },
      getDatabase: () => db,
      ipcOk: ok, ipcErr: err,
      productionBatchAccessService: {
        assertProcessScope: (who, p) => { if (!scopeAccess(who, p)) throw Error('denied'); },
        filterProcesses: (who, rows) => rows.filter((r) => scopeAccess(who, r.process_code)),
      },
    };
    const code = source('src/main/ipc/graph-catalog.ts').replace(/^import .*$/gm, '').replace(/^export /gm, '');
    vm.runInNewContext(stripTypeScriptTypes(code), sandbox);
    sandbox.registerGraphCatalogHandlers({
      currentUser: () => actor,
      requireAdmin: () => { if (actor.role !== 'admin') throw Error('denied'); },
    }, (token) => token === 'fixture-token' ? null : err('CAPABILITY_REQUIRED'));
    const call = (key, q, token = 'fixture-token') => routes.get('graph:' + key)(null, q, token);
    const a = (code, p, name = code) => ({ area_code: code, area_name: name, process_code: p });
    const s = (code, p, area) => ({ stage_code: code, stage_name: code, area_code: area, process_code: p });
    assert.ok(call('upsertAreaDef', a('A', 'P')).ok);
    assert.ok(call('upsertAreaDef', a('B', 'Q')).ok);
    assert.ok(call('upsertAreaDef', a('L', null)).ok);
    assert.ok(call('upsertAreaDef', a('L', null, 'legacy rename')).ok);
    assert.equal(call('upsertAreaDef', a('L', 'P')).errorCode, 'GRAPH_CATALOG_SCOPE_MISMATCH');
    assert.equal(call('upsertAreaDef', a('A', 'Q')).errorCode, 'GRAPH_CATALOG_SCOPE_MISMATCH');
    assert.equal(call('deleteAreaDef', { area_code: 'A', process_code: 'Q' }).errorCode, 'GRAPH_CATALOG_SCOPE_MISMATCH');
    assert.equal(call('deleteAreaDef', 'A').errorCode, 'GRAPH_CATALOG_SCOPE_MISMATCH');
    assert.ok(call('upsertStageDef', s('S', 'P', 'A')).ok);
    assert.equal(call('upsertStageDef', s('S', 'Q', 'B')).errorCode, 'GRAPH_CATALOG_SCOPE_MISMATCH');
    assert.equal(call('upsertStageDef', s('BAD', 'P', 'B')).errorCode, 'GRAPH_CATALOG_SCOPE_MISMATCH');
    actor = { id: 2, role: 'operator' };
    assert.deepEqual(plain(call('listAreaDefs').data).map((row) => row.area_code), ['A']);
    assert.equal(call('upsertAreaDef', a('Q2', 'Q')).errorCode, 'UNAUTHORIZED');
    assert.equal(call('upsertAreaDef', a('B', 'P')).errorCode, 'UNAUTHORIZED');
    assert.equal(call('deleteAreaDef', 'L').errorCode, 'UNAUTHORIZED');
    assert.equal(call('deleteAreaDef', { area_code: 'B', process_code: 'Q' }).errorCode, 'UNAUTHORIZED');
    assert.equal(call('deleteStageDef', { stage_code: 'S', process_code: 'P' }, 'wrong-token').errorCode, 'CAPABILITY_REQUIRED');
    assert.ok(call('deleteStageDef', { stage_code: 'S', process_code: 'P' }).ok);
    actor = { id: 1, role: 'admin' };
    assert.deepEqual(plain(call('listAreaDefs').data).map((row) => [row.area_code, row.process_code]), [['A', 'P'], ['B', 'Q'], ['L', null]]);
  } finally { db.close(); }
});
