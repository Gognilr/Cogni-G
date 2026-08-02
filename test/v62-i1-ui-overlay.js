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
  await tc('TC62-OVERLAY-UI-001', '选择器只消费服务端权威候选，叠加请求只传 snapshot_id', () => {
    assert.match(preload, /getDataOverlay:\s*\(input: \{ snapshot_id: string \}\)/);
    assert.match(preload, /listDataOverlayCandidates:/);
    assert.match(page, /window\.api\.graph\.listDataOverlayCandidates\(input\)/);
    assert.match(page, /window\.api\.graph\.getDataOverlay\(\{ snapshot_id: snapshotId \}\)/);
    assert.doesNotMatch(page, /window\.prompt\(/);
    // `listAssignableUsers` is a separate, legitimate evidence-panel lookup;
    // only the old direct batch list fallback is forbidden here.
    assert.doesNotMatch(page, /window\.api\.batchLineage\.list\(/);
  });

  await tc('TC62-OVERLAY-UI-002', '选择器有可见标签、空态与可访问状态通告', () => {
    assert.match(page, /for="pgOverlaySnapshotSelect"/);
    assert.match(page, /id="pgOverlaySnapshotSelect"/);
    assert.match(page, /aria-describedby="pgOverlayStatus"/);
    assert.match(page, /role="status" aria-live="polite"/);
    assert.match(page, /当前工艺没有可用的权威证据快照/);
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

  await tc('TC62-OVERLAY-UI-006', 'deferred A→B 乱序时旧候选和旧叠加响应均不会应用', async () => {
    const candidatesGuard = pagePureFunction('_pgCanApplyOverlayCandidates');
    const responseGuard = pagePureFunction('_pgCanApplyOverlayResponse');
    const aCandidates = deferred(); const bCandidates = deferred();
    const candidateApplied = [];
    const runCandidates = async (request, pending, current) => {
      await pending.promise;
      if (candidatesGuard(request, current())) candidateApplied.push(request.process_code);
    };
    let candidateCurrent = { generation: 1, process_code: 'A' };
    const pa = runCandidates(candidateCurrent, aCandidates, () => candidateCurrent);
    candidateCurrent = { generation: 2, process_code: 'B' };
    const pb = runCandidates(candidateCurrent, bCandidates, () => candidateCurrent);
    bCandidates.resolve(); await pb; aCandidates.resolve(); await pa;
    assert.deepStrictEqual(candidateApplied, ['B']);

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
    for (const key of ['权威证据快照：', '请选择权威证据快照', '正式残差', '残差标准分', '已切换证据快照，请加载叠加', '相对取样时间 {minutes} 分钟']) {
      assert.ok(locale.includes(`'${key}':`), `missing i18n key ${key}`);
    }
  });

  console.log(`TC62-OVERLAY-UI ${passed}/8 passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
