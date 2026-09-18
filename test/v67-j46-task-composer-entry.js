'use strict';
/*
 * V6.7 J46：从已确认生产批次「创建分析任务」，表单必须真的出得来。
 *
 * 缺陷原状（2026-09-18 装机实测，批次确认通了之后立刻显形）：
 *   任务创建表单画在**批次详情面板内部**，而详情面板在拿不到批次卡时整段早退成
 *   「读取批次证据失败，请重新展开重试。」。取卡只写在 `bl.toggleDetail` 里，
 *   而流水线上「创建分析任务」按钮走的是 `ps.openTaskComposer → GwBatchList.openTaskComposer`，
 *   那条路径从不取卡 ⇒ 点完只看到那句错误，责任人/执行人下拉与提交按钮根本不存在。
 *   **首客因此建不出任何分析任务**，整条「批次 → 任务 → 预测」链在这里断掉。
 *
 * 门守的是能力：**从这个入口点进去，任务创建表单必须可用**（有人可选、有提交按钮），
 * 且批次卡只取一次（缓存命中不重复请求）。在真实渲染进程里加载真实源码跑。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
const TOTAL = 3;

app.whenReady().then(main).then(() => {
  console.log(`v67-j46-task-composer-entry: ${passed}/${TOTAL} passed`);
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});

function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const read = p => fs.readFileSync(path.join(root, p), 'utf8');

async function main() {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: false, sandbox: false },
  });
  await win.loadURL('about:blank');
  const run = js => win.webContents.executeJavaScript(js, true);

  await run(`(function () {
    window.t = function (s, p) {
      return String(s).replace(/\\{(\\w+)\\}/g, function (m, k) { return (p && p[k] != null) ? String(p[k]) : m; });
    };
    window.escapeHtml = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
      });
    };
    window.showToast = function () {};
    window.currentUserInfo = { role: 'admin' };
    window.requestCapabilityToken = function () { return Promise.resolve('test-token'); };
    window.HumanLabels = { enumLabel: function (domain, value) { return String(value); } };
    window.__cardCalls = 0;
    var BATCH = {
      id: 'b-confirmed', batch_no: 'J46-B-1', process_code: 'PC', status: 'confirmed',
      start_time: '2026-06-01T00:00:00', end_time: '2026-06-05T23:00:00',
      locked_at: '2026-06-06T00:00:00Z', locked_by: 'admin',
      material_count: 1, window_count: 1, data_quality_grade: 'B',
    };
    window.api = {
      batchLineage: {
        list: function () { return Promise.resolve({ ok: true, data: [BATCH] }); },
        card: function () {
          window.__cardCalls += 1;
          return Promise.resolve({ ok: true, data: {
            batch: BATCH, materials: [{ id: 'm1' }], process_windows: [{ id: 'w1' }],
            product_batches: [], lab_evidence: [], controlled_fact_lineage_count: 0,
            quality: { grade: 'B', gate_status: 'PASS' }, quality_events: [],
          } });
        },
        listAssignableUsers: function () {
          return Promise.resolve({ ok: true, data: [
            { id: 1, username: 'admin', display_name: '李工' },
            { id: 2, username: 'zhanggong', display_name: '张工' },
          ] });
        },
      },
      task: {
        previewFromProductionBatch: function () {
          return Promise.resolve({ ok: true, data: {
            production_batch_id: 'b-confirmed', batch_no: 'J46-B-1', process_code: 'PC',
            data_quality_grade: 'B', window_start: '2026-06-01T00:00:00', window_end: '2026-06-05T23:00:00',
            field_count: 29, source_import_batches: [1],
            default_task_name: 'J46 默认任务名', default_target_summary: 'J46 默认目标摘要',
          } });
        },
      },
    };
  })();`);

  await run(read('src/renderer/pages/ui-components.js'));
  await run(read('src/renderer/pages/data-gateway/pipeline-batch-list.js'));
  await run(`(function () {
    var host = document.createElement('div');
    host.id = 'host';
    document.body.appendChild(host);
    return window.GwBatchList.render(host, { processCode: 'PC' });
  })();`);
  await new Promise(r => setTimeout(r, 800));

  // 关键动作：不经「详情」展开，直接走流水线上的「创建分析任务」入口。
  await run(`window.GwBatchList.openTaskComposer('b-confirmed');`);
  await new Promise(r => setTimeout(r, 1200));

  const state = await run(`JSON.stringify({
    责任人选项: Array.prototype.map.call(document.querySelectorAll('#blTaskResponsible option'), function (o) { return o.value; }),
    执行人选项: Array.prototype.map.call(document.querySelectorAll('#blTaskExecutor option'), function (o) { return o.value; }),
    有提交按钮: !!document.querySelector('[data-action="bl.submitTask"]'),
    默认任务名: (document.getElementById('blTaskName') || {}).value || null,
    文本: (document.getElementById('host').innerText || '').slice(0, 600),
    取卡次数: window.__cardCalls,
  })`);

  check('从「创建分析任务」入口进去，表单真的出得来', () => {
    const s = JSON.parse(state);
    assert.ok(s.有提交按钮,
      `点「创建分析任务」后必须出现提交入口，实际界面文本=${JSON.stringify(s.文本)}` +
      '——任务创建表单画在批次详情面板里，这条入口没取批次卡就会整段退化成"读取批次证据失败"');
    assert.ok(s.责任人选项.filter(Boolean).length >= 1 && s.执行人选项.filter(Boolean).length >= 1,
      `责任人/执行人下拉必须有可选项，实际 ${JSON.stringify(s)}`);
  });

  check('表单按服务端摘要预填，不让人从零猜', () => {
    const s = JSON.parse(state);
    assert.strictEqual(s.默认任务名, 'J46 默认任务名', '任务名必须按服务端返回的默认值预填');
  });

  await run(`window.GwBatchList.openTaskComposer('b-confirmed');`);
  await new Promise(r => setTimeout(r, 400));
  await run(`window.GwBatchList.openTaskComposer('b-confirmed');`);
  await new Promise(r => setTimeout(r, 900));
  const calls = await run('window.__cardCalls');
  check('批次卡有缓存，反复开合不重复请求', () => {
    assert.strictEqual(calls, 1, `批次卡应当只取一次，实际取了 ${calls} 次`);
  });

  win.destroy();
}
