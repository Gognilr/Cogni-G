'use strict';

/* V6.2 W2：图谱中心时间轴回放的 IPC、主进程边界与页面静态契约。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const contract = read('src/shared/contracts/graph-replay.ts');
const service = read('src/services/graph-replay-service.ts');
const reader = read('src/services/authorized-historian-reader.ts');
const ipc = read('src/main/ipc/graph.ts');
const preload = read('src/main/preload.ts');
const page = read('src/renderer/pages/page-process-graph.js');

function check(name, fn) {
  fn();
  console.log(`[TC62-REPLAY-${name}] PASS`);
}

check('001', () => {
  assert(contract.includes("GRAPH_REPLAY_CONTRACT = 'graph_replay_timeline.v1'"));
  assert(contract.includes("GRAPH_REPLAY_PROFILE = 'UI_REPLAY'"));
  assert(contract.includes('raw_points_externalized: false'));
  assert(contract.includes('LOCAL_HISTORIAN_AGGREGATE'));
});

check('002', () => {
  assert(service.includes('contextCompilerService.compile'));
  assert(service.includes("profiles: [GRAPH_REPLAY_PROFILE]"));
  assert(service.includes(`createProcessHistorianReader(db, { processCode, purpose: 'display' })`), '回放必须走服务端按本工艺授权的展示读口');
  assert(service.includes('reader.readFieldSeries({ fieldCode, start, end, pageSize, cursor })'), '字段回放必须经统一读口分页');
  assert(service.includes('Math.min(1000'), '字段分页必须保留1000条上限');
  assert(reader.includes('WHERE process_code=? ORDER BY batch_id'), '后台展示读口仅枚举精确工艺回执');
  assert(reader.includes('PROCESS_HISTORIAN_READER_PROCESS_UNREGISTERED'), '后台展示读口要求已登记工艺');
  assert(service.includes('raw_points_externalized: false'));
});

check('003', () => {
  assert(service.includes('REPLAY_WINDOW_BOUNDS_REQUIRED'));
  assert(service.includes('REPLAY_WINDOW_OUTSIDE_EVIDENCE'));
  assert(service.includes('EVIDENCE_SNAPSHOT_CONTRACT_UNSUPPORTED'));
  assert(service.includes('C2_ANCHOR_NODE_NOT_FOUND'));
});

check('004', () => {
  assert(ipc.includes("const replayRequestSchema = z.object({"));
  assert(ipc.includes(".strict();"));
  assert(ipc.includes("ipcMain.handle('graph:getReplayTimeline'"));
  assert(ipc.includes('graphReplayService.resolveAccessBatchIds'));
  assert(ipc.includes("ctx.assertEntityAccess('production_batch', batchId, 'read')"));
});

check('005', () => {
  assert(preload.includes('getReplayTimeline:'));
  assert(preload.includes("ipcRenderer.invoke('graph:getReplayTimeline', input)"));
});

check('006', () => {
  assert(page.includes('id="pgReplayPanel"'));
  assert(page.includes('id="pgReplayCursor"'));
  assert(page.includes("window.api.graph.getReplayTimeline"));
  assert(page.includes("'pg.replayCursorChange'"));
  assert(page.includes('_pgRenderReplayDetails'));
});

check('007', () => {
  assert(page.includes('_pgInvalidateReplayRequest();'));
  assert(page.includes('_pgCanApplyReplayResponse'));
  assert(page.includes("request.snapshot_id === current.snapshot_id"));
  assert(page.includes("request.process_code === current.process_code"));
});

check('008', () => {
  assert(page.includes('V6.2 W2'));
  assert(page.includes("t('时间回放')")); // Z1 ㊽：回放标题改为「时间回放」（文件来源证据没有批次），入口在任务数据条
  assert(page.includes('事件'));
  assert(page.includes('质量'));
  assert(page.includes('化验'));
  assert(page.includes('协调'));
  assert(page.includes('黄金'));
  assert(!page.includes('historian_samples'));
});

check('009', () => {
  assert(page.includes("leave_page-process-graph"));
  assert(page.includes("pgClearDataOverlay"));
  assert(page.includes("pgOnProcessFilterChange"));
  // Z1 ㊽：回放不再挂视图显隐（原四视图已收成两个），由任务数据条「时间回放」按需展开
  assert(page.includes("gwAction('pg.toggleReplay')"));
  assert(/'<div id="pgReplayPanel" class="data-panel"/.test(page), '回放面板不得再挂 data-pg-view-modes（挂了会被视图切换藏掉）');
});

check('010', () => {
  assert.strictEqual((page.match(/id="pgReplayPanel"/g) || []).length, 1);
  assert.strictEqual((ipc.match(/graph:getReplayTimeline/g) || []).length, 1);
  assert.strictEqual((preload.match(/getReplayTimeline:/g) || []).length, 1);
});

console.log('V6.2 W2 IPC/UI contract: 10/10 passed');
