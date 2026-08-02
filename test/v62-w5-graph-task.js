'use strict';

/* V6.2 W5：图上选子图生成任务的服务契约、字段/质量漏斗和 IPC/UI 静态门。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

let passed = 0;
const ok = label => { passed += 1; console.log(`[v62-w5-graph-task] PASS ${String(passed).padStart(3, '0')} ${label}`); };

const {
  buildGraphTaskGenerationPreview,
  GRAPH_TASK_GENERATION_CONTRACT,
} = require('../dist/services');

function field(code, nodeId, overrides = {}) {
  return {
    field_code: code,
    field_name: code,
    node_id: nodeId,
    role: 'CV',
    mapping_status: 'APPROVED',
    mapping_confidence: 1,
    measurement_status: 'ACTIVE',
    value_status: 'OBSERVED',
    classification: 'A',
    classification_enabled: true,
    external_send_allowed: true,
    local_model_allowed: true,
    ...overrides,
  };
}

function input(overrides = {}) {
  return {
    node_ids: ['n-a', 'n-b'],
    anchor_node_id: 'n-a',
    target_summary: '降低出口波动并保持约束',
    nodes: [
      { node_id: 'n-a', node_type: 'reactor', display_name: '反应器', process_code: 'P-W5', linked_field_code: 'f-a' },
      { node_id: 'n-b', node_type: 'tank', display_name: '储罐', process_code: 'P-W5', linked_field_code: 'f-b' },
    ],
    fields: [field('f-a', 'n-a'), field('f-b', 'n-b', { classification: 'B', external_send_allowed: true })],
    evidence: {
      snapshot_id: 'snap-w5', production_batch_id: 'batch-w5', process_code: 'P-W5', snapshot_status: 'VALID',
      authorized: true, window_start: '2026-08-01T00:00:00.000Z', window_end: '2026-08-01T01:00:00.000Z',
      timezone: 'UTC', quality_grade: 'A',
    },
    ...overrides,
  };
}

app.whenReady().then(() => {
  try {
    const ready = buildGraphTaskGenerationPreview(input());
    assert.strictEqual(ready.contract, GRAPH_TASK_GENERATION_CONTRACT);
    assert.strictEqual(ready.allowed, true);
    assert.deepStrictEqual(ready.selected_node_ids, ['n-a', 'n-b']);
    assert.deepStrictEqual(ready.field_funnel, {
      source_fields: 2, authorized_fields: 2, qualified_fields: 2, task_fields: 2,
      local_model_fields: 2, cloud_included_fields: 2, blocked_fields: 0,
    });
    ok('授权快照、单一工艺、锚点和正向证据窗才能生成 READY 预览');

    const blockedField = buildGraphTaskGenerationPreview(input({
      required_field_codes: ['f-b'],
      fields: [field('f-a', 'n-a'), field('f-b', 'n-b', { value_status: 'MISSING', classification: 'C', external_send_allowed: false })],
    }));
    assert.strictEqual(blockedField.allowed, false);
    assert(blockedField.blockers.some(item => item.code === 'REQUIRED_FIELD_NOT_QUALIFIED'));
    assert.strictEqual(blockedField.field_funnel.blocked_fields, 1);
    ok('缺关键测点、C 类字段或质量不达标时漏斗保留阻断项且不生成任务');

    const crossProcess = buildGraphTaskGenerationPreview(input({
      nodes: [
        { node_id: 'n-a', node_type: 'reactor', display_name: '反应器', process_code: 'P-W5', linked_field_code: 'f-a' },
        { node_id: 'n-b', node_type: 'tank', display_name: '储罐', process_code: 'OTHER', linked_field_code: 'f-b' },
      ],
    }));
    assert(crossProcess.blockers.some(item => item.code === 'CROSS_PROCESS_SELECTION'));
    assert.strictEqual(crossProcess.allowed, false);
    ok('跨工艺子图 fail-closed，不把不同作用域拼入一个任务');

    const invalidEvidence = buildGraphTaskGenerationPreview(input({
      anchor_node_id: 'n-a',
      evidence: { ...input().evidence, authorized: false, snapshot_status: 'STALE', window_start: '2026-08-01T01:00:00.000Z', window_end: '2026-08-01T00:00:00.000Z' },
    }));
    assert(invalidEvidence.blockers.some(item => item.code === 'EVIDENCE_NOT_AUTHORIZED'));
    assert(invalidEvidence.blockers.some(item => item.code === 'EVIDENCE_SNAPSHOT_INVALID'));
    assert(invalidEvidence.blockers.some(item => item.code === 'EVIDENCE_WINDOW_INVALID'));
    ok('越权、失效快照和反向时间窗全部 fail-closed');

    const reordered = buildGraphTaskGenerationPreview({ ...input(), node_ids: ['n-b', 'n-a'], nodes: [...input().nodes].reverse(), fields: [...input().fields].reverse() });
    assert.strictEqual(reordered.preview_sha256, ready.preview_sha256);
    ok('节点/字段输入重排仍产生确定性预览哈希');

    const ipc = read('src/main/ipc/graph.ts');
    const preload = read('src/main/preload.ts');
    const page = read('src/renderer/pages/page-process-graph.js');
    const processIpc = read('src/main/ipc/process.ts');
    assert(ipc.includes("graph:previewTaskGeneration"));
    assert(ipc.includes("graph:createTaskFromSubgraph"));
    assert(ipc.includes('graphDataOverlayService.resolveAccessBatchIds'));
    assert(ipc.includes('productionBatchTaskService.create'));
    assert(preload.includes('previewTaskGeneration:'));
    assert(preload.includes('createTaskFromSubgraph:'));
    assert(page.includes("pg.openTaskFromSubgraph"));
    assert(page.includes('_pgRenderTaskGenerationPreview'));
    assert(page.includes('shiftKey'));
    assert(page.includes('process.importSubgraph'));
    assert(processIpc.includes("process:importSubgraph"));
    ok('主进程/预加载/图谱 UI 复用既有 importSubgraph，且不新增平行任务数据表');

    console.log(`[v62-w5-graph-task] 总计 ${passed}/6`);
    app.quit();
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    app.exit(1);
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
