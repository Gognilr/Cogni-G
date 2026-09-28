'use strict';

// V6.2 I1 renderer contract: independent of Electron/X6, including executable race tests.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
const locale = fs.readFileSync(path.join(root, 'src', 'renderer', 'locales', 'en.js'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
const taskCenter = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
const taskEditor = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-data-editor.js'), 'utf8');
const drawer = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'evidence-drawer.js'), 'utf8');
const replayService = fs.readFileSync(path.join(root, 'src', 'services', 'graph-replay-service.ts'), 'utf8');
const replayContract = fs.readFileSync(path.join(root, 'src', 'shared', 'contracts', 'graph-replay.ts'), 'utf8');
const overlayService = fs.readFileSync(path.join(root, 'src', 'services', 'graph-data-overlay-service.ts'), 'utf8');
const HumanLabels = require(path.join(root, 'src', 'renderer', 'human-labels.js'));
let passed = 0;
async function tc(id, description, fn) { await fn(); passed += 1; console.log(`${id} PASS ${description}`); }

function pagePureFunction(name) {
  const found = page.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  assert(found, `missing page helper ${name}`);
  const context = {};
  vm.runInNewContext(`${found[0]}; this.result = ${name};`, context);
  return context.result;
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

(async () => {
  // Z1 ㊽（用户拍板）：工具栏不再放证据快照下拉——某次任务的数据从任务进入：任务详情 / 数据编辑页
  // 「在流程图上查看本任务数据」→ 服务端按任务找快照（过任务 ACL）→ 叠加只传 snapshot_id。
  await tc('TC62-OVERLAY-UI-001', '叠加入口在任务：按任务向服务端要快照，叠加请求只传 snapshot_id', () => {
    assert.match(preload, /getDataOverlay:\s*\(input: \{ snapshot_id: string \}\)/);
    assert.match(preload, /findTaskOverlaySnapshot:\s*\(input: \{ task_id: number \}\)/);
    assert.match(page, /window\.api\.graph\.findTaskOverlaySnapshot\(\{ task_id: taskId \}\)/);
    assert.match(page, /window\.api\.graph\.getDataOverlay\(\{ snapshot_id: snapshotId \}\)/);
    assert.match(appJs, /window\.openTaskOnGraph = function/);
    assert.match(taskCenter, /gwAction\('task\.openOnGraph', taskId\)/);
    assert.match(taskCenter, /'task\.openOnGraph': function \(tid\) \{ closeModal\(\); openTaskOnGraph\(tid\); \}/);
    assert.match(taskEditor, /gwAction\('tde\.openTaskOnGraph'\)/);
    assert.match(taskEditor, /'tde\.openTaskOnGraph':\s*function \(\) \{ openTaskOnGraph\(window\._currentEditorTaskId/);
    assert.doesNotMatch(page, /id="pgOverlaySnapshotSelect"/, '工具栏证据快照下拉不得回潮');
    assert.doesNotMatch(page, /window\.prompt\(/);
    // `listAssignableUsers` is a separate, legitimate evidence-panel lookup;
    // only the old direct batch list fallback is forbidden here.
    assert.doesNotMatch(page, /window\.api\.batchLineage\.list\(/);
  });

  await tc('TC62-OVERLAY-UI-002', '任务数据条标明任务与来源、状态可访问通告、任务无数据时如实说明', () => {
    assert.match(page, /id="pgTaskDataBar"/);
    assert.match(page, /id="pgOverlayStatus" role="status" aria-live="polite"/);
    assert.match(page, /正在查看任务 \{code\} 的数据/);
    assert.match(page, /这个任务还没有冻结的数据/);
    for (const action of ['pg.toggleOverlayDetails', 'pg.toggleReplay', 'pg.clearDataOverlay']) {
      assert.ok(page.slice(page.indexOf('id="pgTaskDataBar"'), page.indexOf('id="pgOverlayDetails"')).includes(`gwAction('${action}')`), `任务数据条缺 ${action}`);
    }
    // 回放不再自动加载、明细默认收起（按需展开）
    const load = page.slice(page.indexOf('window.pgLoadDataOverlay = async function'), page.indexOf('window.pgClearDataOverlay'));
    assert.doesNotMatch(load, /_pgLoadReplayTimeline\(/);
    assert.match(page, /host\.style\.display = _pgOverlayDetailsOpen \? '' : 'none';/);
  });

  await tc('TC62-OVERLAY-UI-003', '节点只使用主指标槽和计量学格式化，不回退跨字段均值', () => {
    assert.match(page, /function _pgPrimaryMetricSlot/);
    assert.match(page, /primary_metric_field_code/);
    assert.match(page, /window\.formatQuantity/);
    assert.doesNotMatch(page, /measured_mean|golden_mean|relative_deviation|toPrecision\(/);
  });

  await tc('TC62-OVERLAY-UI-004', '最小详情披露快照、字段、单位、角色、质量、时间、黄金差值和标准化偏差', () => {
    for (const key of ['snapshot_id', 'field_name', 'slot.unit', 'slot.role', 'quality.value_status', 'slot.observed_at', 'slot.golden_delta', 'slot.standardized_deviation']) {
      assert.ok(page.includes(key), `missing ${key}`);
    }
    assert.match(page, /relative_sample_time_minutes != null/); // 0 is a valid relative sample time.
  });

  await tc('TC62-OVERLAY-UI-005', '协调调整量和正式残差分列展示，绝不改名混用', () => {
    assert.match(page, /协调调整量/);
    assert.match(page, /正式残差/);
    assert.match(page, /reconciliation_adjustment/);
    assert.match(page, /reconciliation_residual/);
  });

  await tc('TC62-OVERLAY-UI-006', 'deferred A→B 乱序时旧叠加响应不会应用', async () => {
    const responseGuard = pagePureFunction('_pgCanApplyOverlayResponse');

    const aOverlay = deferred(); const bOverlay = deferred();
    const overlayApplied = [];
    const runOverlay = async (request, pending, current) => {
      await pending.promise;
      if (responseGuard(request, current())) overlayApplied.push(request.snapshot_id);
    };
    let overlayCurrent = { generation: 3, snapshot_id: 'snap-A', process_code: 'A' };
    const oa = runOverlay(overlayCurrent, aOverlay, () => overlayCurrent);
    overlayCurrent = { generation: 4, snapshot_id: 'snap-B', process_code: 'B' };
    const ob = runOverlay(overlayCurrent, bOverlay, () => overlayCurrent);
    bOverlay.resolve(); await ob; aOverlay.resolve(); await oa;
    assert.deepStrictEqual(overlayApplied, ['snap-B']);
    assert.strictEqual(responseGuard({ generation: 4, snapshot_id: 'snap-B', process_code: 'A' }, overlayCurrent), false);
  });

  await tc('TC62-OVERLAY-UI-007', '切换、清除和离页均提升请求代次', () => {
    assert.match(page, /leave_page-process-graph[\s\S]{0,160}_pgInvalidateOverlayRequest\(\)/);
    assert.match(page, /pgClearDataOverlay[\s\S]{0,120}_pgInvalidateOverlayRequest\(\)/);
    assert.match(page, /pgOnProcessFilterChange[\s\S]{0,120}_pgInvalidateOverlayRequest\(\)/);
  });

  await tc('TC62-OVERLAY-UI-008', '新增用户文案均有英文翻译', () => {
    for (const key of ['在流程图上查看本任务数据', '正在查看任务 {code} 的数据', '时间回放', '数据明细', '退出查看', '文件来源证据 · 未关联确认生产批次', '正式残差', '残差标准分', '已切换证据快照，请加载叠加', '相对取样时间 {minutes} 分钟']) {
      assert.ok(locale.includes(`'${key}':`), `missing i18n key ${key}`);
    }
  });

  await tc('TC62-OVERLAY-UI-009', 'Z1 ㊹：先预热字段字典再渲染叠加与证据抽屉（此前首次叠加整列显示「…」且不重绘）', () => {
    const body = page.slice(page.indexOf('window.pgLoadDataOverlay = async function'), page.indexOf('window.pgClearDataOverlay'));
    const ensure = body.indexOf('await window.ensureQuantityDictLoaded()');
    assert.ok(ensure > 0, '叠加加载必须等待字段字典');
    for (const render of ['_pgFormatOverlayQuantity(slot, slot.value)', '_pgRenderOverlayDetails(data)']) {
      const at = body.indexOf(render);
      assert.ok(at > ensure, `${render} 必须在字典就位之后`);
    }
    const open = drawer.slice(drawer.indexOf('async function open(opts)'));
    const drawerEnsure = open.indexOf('await window.ensureQuantityDictLoaded()');
    assert.ok(drawerEnsure > 0 && drawerEnsure < open.indexOf('window.gwDrawer('), '证据抽屉必须先等字段字典再渲染（数值格式化在其后的渲染函数里）');
  });

  await tc('TC62-OVERLAY-UI-010', 'Z1 ㊹：叠加 / 回放不上屏英文码——服务端能产出的每个状态码都有中文名', () => {
    const goldenStatuses = new Set([...replayService.matchAll(/status: '([A-Z_]+)', snapshot_id/g)].map(m => m[1]));
    assert.ok(goldenStatuses.has('NOT_APPLICABLE_FILE_EVIDENCE') && goldenStatuses.size >= 5, `黄金参照状态抽取不完整：${[...goldenStatuses]}`);
    const replayStatuses = (replayContract.match(/GraphReplayStatus = ([^;]+);/) || [])[1].match(/'([A-Z_]+)'/g).map(v => v.slice(1, -1));
    const valueStatuses = ['OBSERVED', 'SELECTED_BY_SOURCE_PRECEDENCE', 'MISSING'];
    for (const v of valueStatuses) assert.ok(overlayService.includes(`'${v}'`), `叠加服务不再产出 ${v}，请同步本用例`);
    const roles = ['MV', 'CV', 'QV', 'STATE', 'OTHER', 'UNKNOWN'];
    const cases = [['replayGoldenStatus', goldenStatuses], ['replayStatus', replayStatuses], ['overlayValueStatus', valueStatuses], ['graphRole', roles]];
    for (const [domain, values] of cases) {
      for (const value of values) {
        assert.ok(HumanLabels.hasEnumLabel ? HumanLabels.hasEnumLabel(domain, value) : HumanLabels.ENUMS[domain][value], `${domain}.${value} 没有中文名`);
        assert.notStrictEqual(HumanLabels.enumLabel(domain, value), value);
      }
    }
    // 页面侧真的走人语化，而不是把码原样拼进去
    assert.doesNotMatch(page, /String\(slot\.role \|\|/);
    assert.doesNotMatch(page, /String\(series\.role \|\|/);
    assert.doesNotMatch(page, /String\(timeline\.status \|\|/);
    assert.doesNotMatch(page, /return item\.code; \}\)\.join/);
    const context = { window: { HumanLabels }, t: (k) => k, isFinite, Number, String };
    vm.runInNewContext(`${page.match(/function _pgEnumText\([^)]*\) \{[\s\S]*?\n\}/)[0]}; this.f = _pgEnumText;`, context);
    assert.strictEqual(context.f('graphRole', 'UNKNOWN'), '未声明');
    assert.strictEqual(context.f('replayGoldenStatus', 'NOT_APPLICABLE_FILE_EVIDENCE'), '文件来源证据不适用');
  });

  await tc('TC62-OVERLAY-UI-011', 'Z1 ㊹：黄金差值为空时区分「不适用 / 无黄金参照 / 无观测值」', () => {
    const context = { t: (k) => k, isFinite, Number, _pgFormatOverlayQuantity: (slot, v) => `Q${v}` };
    vm.runInNewContext(`${page.match(/function _pgGoldenDeltaText\([^)]*\) \{[\s\S]*?\n\}/)[0]}; this.f = _pgGoldenDeltaText;`, context);
    assert.strictEqual(context.f({ evidence_kind: 'FILE_SOURCE' }, { value: 5, golden_delta: null }), '不适用');
    assert.strictEqual(context.f({}, { value: 5, golden_delta: null }), '无黄金参照');
    assert.strictEqual(context.f({}, { value: null, golden_delta: null }), '无观测值');
    assert.strictEqual(context.f({}, { value: 5, golden_delta: 1.5 }), 'Q1.5');
  });

  await tc('TC62-OVERLAY-UI-012', 'Z1 ㊾：回放时间按本地时间到分钟显示，不把 UTC ISO 串摆给人看', () => {
    const fmt = pagePureFunction('_pgFmtLocalTime');
    const d = new Date('2026-05-31T15:00:00.000Z');
    const pad = n => String(n).padStart(2, '0');
    assert.strictEqual(fmt('2026-05-31T15:00:00.000Z'), `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`);
    assert.strictEqual(fmt(''), '');
    assert.strictEqual(fmt('不是时间'), '不是时间');
    const render = page.slice(page.indexOf('function _pgRenderReplayDetails'), page.indexOf('function _pgClearReplayPanel'));
    assert.match(render, /_pgFmtLocalTime\(cursorBucket\.start\)/);
    assert.match(render, /_pgFmtLocalTime\(selected\.start\)/);
    assert.doesNotMatch(render, /String\(selected\.start \|\| ''\)/);
  });

  console.log(`TC62-OVERLAY-UI ${passed}/12 passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
