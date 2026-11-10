'use strict';
/*
 * V6.7 J44：批次组装台的写动作必须真的把**用户当下的选择**发出去，
 * 并且早退之后面板必须回到可用态。
 *
 * 缺陷原状（2026-09-18 装机实测，J43 把三处入口改成候选下拉之后立刻显形）：
 *   `_withLock()` 是「先 `_paint()` 再 `run()`」，而 `_paint()` 会重建整段 innerHTML。
 *   于是每个读表单的写动作（关联原料批 / 保存置信度 / 绑定化验血缘 / 关联产品批 /
 *   标记例外已处理）在 `run()` 里读到的都是**重绘后的空控件**，一律早退成
 *   「请先选择…」——这几个按钮从上线起就没有生效过；换成自由文本输入框时同样如此，
 *   所以这不是 J43 引入的，而是 J43 把它照了出来。
 *   连带第二处：`finally` 只放锁不重绘，早退会让面板永久停在禁用态
 *   （按钮全灰、零提示，表现是"点了没反应，只能刷新整页"）。
 *
 * 本门在**真实渲染进程里加载真实面板源码**跑，不做"某行代码在某行之前"的文本序检查：
 *   ① 选中候选 → 点「关联原料批」→ 服务端收到的 materialLotId 必须等于所选项；
 *   ② 多选化验血缘 → 点「绑定化验血缘」→ 服务端收到的 id 集合必须等于所选集合；
 *   ③ 什么都不选就点 → 必须给出人语提示，且**面板回到可用态**（按钮不再 disabled）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
const TOTAL = 4;

app.whenReady().then(main).then(() => {
  console.log(`v67-j44-assembly-write-actions: ${passed}/${TOTAL} passed`);
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});

const read = p => fs.readFileSync(path.join(root, p), 'utf8');

async function main() {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: false, sandbox: false },
  });
  await win.loadURL('about:blank');
  const run = js => win.webContents.executeJavaScript(js, true);

  // ── 最小宿主：只补面板真正用到的全局，其余一律走真实源码 ────────────────────
  await run(`(function () {
    window.t = function (s, p) {
      return String(s).replace(/\\{(\\w+)\\}/g, function (m, k) { return (p && p[k] != null) ? String(p[k]) : m; });
    };
    window.escapeHtml = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
      });
    };
    window.__toasts = [];
    // Isolated panel host: time formatting is covered by the T20 formatter gate.
    window.formatUtcDate = function (value) { return String(value == null ? '' : value); };
    window.showToast = function (msg, kind) { window.__toasts.push({ msg: String(msg), kind: kind }); };
    window.currentUserInfo = { role: 'admin' };
    window.requestCapabilityToken = function () { return Promise.resolve('test-token'); };
    window.__sent = [];
    var CARD = {
      batch: {
        id: 'b-1', batch_no: 'J44-B-1', process_code: 'PC', batch_type: 'production',
        start_time: '2026-06-01T00:00:00', end_time: '2026-06-05T23:00:00', status: 'draft',
        source_system: 'field_manual', source_record_id: 'r1',
        created_at: '2026-06-01T00:00:00Z', updated_at: '2026-06-01T00:00:00Z',
        locked_at: null, locked_by: null,
      },
      materials: [], process_windows: [
        { id: 'w-1', window_start: '2026-06-01T00:00:00', window_end: '2026-06-05T23:00:00', confidence: 1, alignment_method: 'M' },
      ],
      product_batches: [], lab_evidence: [],
      quality: { grade: 'B', gate_status: 'PASS' }, quality_events: [],
    };
    window.api = {
      batchLineage: { card: function () { return Promise.resolve({ ok: true, data: CARD }); } },
      batchAssembly: {
        preflightConfirm: function () { return Promise.resolve({ ok: true, data: { batchId: 'b-1', ok: false, missing: [{ field: 'material_lot', reason: '缺少至少一条原料批关联', action: '返回步骤2关联原料批' }] } }); },
        listCandidates: function () {
          return Promise.resolve({ ok: true, data: {
            batchId: 'b-1', processCode: 'PC', labScope: { from: '2026-06-01T00:00:00', to: '2026-06-05T23:00:00' },
            materialLots: [
              { id: 'mlot_aaa', materialCode: 'RM-A', materialName: '原料甲', supplierId: 'S1', receivedAt: '2026-05-20', quantity: 10, quantityUnit: 't' },
              { id: 'mlot_bbb', materialCode: 'RM-B', materialName: '原料乙', supplierId: 'S2', receivedAt: '2026-05-21', quantity: 20, quantityUnit: 't' },
            ],
            labLineage: [
              { id: 'lin-1', fieldCode: 'f1', fieldName: '字段一', qualityGrade: 'B', verificationStatus: 'VERIFIED', timestamp: '2026-06-02T08:00:00' },
              { id: 'lin-2', fieldCode: 'f2', fieldName: '字段二', qualityGrade: 'B', verificationStatus: 'VERIFIED', timestamp: '2026-06-02T09:00:00' },
            ],
            productBatches: [{ id: 'pb_prod', batchNo: 'J44-P-1', productCode: '92#', batchType: 'product', alreadyLinked: false }],
            truncated: { materialLots: false, labLineage: false, productBatches: false },
          } });
        },
        updateDraft: function (input) {
          window.__sent.push(input);
          return Promise.resolve({ ok: true, data: { batchId: 'b-1', status: 'draft', materialLinksAdded: 1, materialLinksRemoved: 0, labLineageBound: 1, productBound: false } });
        },
      },
    };
  })();`);

  await run(read('src/renderer/pages/ui-components.js'));
  await run(read('src/renderer/pages/data-gateway/pipeline-batch-assembly.js'));
  await run(`(function () {
    var host = document.createElement('div');
    host.id = 'host';
    document.body.appendChild(host);
    return window.GwBatchAssembly.render(host, { batchId: 'b-1' });
  })();`);
  await new Promise(r => setTimeout(r, 800));

  const click = async (action) => {
    await run(`document.querySelector('[data-action="${action}"]').click();`);
    await new Promise(r => setTimeout(r, 600));
  };

  // ── ① 原料批：选中的那一项必须真的发到服务端 ──────────────────────────────
  await run(`(function () { var el = document.getElementById('baAddLotId'); el.value = 'mlot_bbb'; })();`);
  await click('ba.addMaterial');
  const sentMaterial = await run('JSON.stringify(window.__sent)');
  check('关联原料批发出的是用户选中的那一条', () => {
    const sent = JSON.parse(sentMaterial);
    assert.strictEqual(sent.length, 1,
      `点「关联原料批」后服务端应收到 1 次 updateDraft，实际 ${sent.length} 次——` +
      '说明写动作在读表单之前就被重绘清空了值，早退成"请先选择"');
    assert.strictEqual(sent[0].patch.addMaterialLots[0].materialLotId, 'mlot_bbb',
      '服务端收到的原料批必须是用户当下选中的 mlot_bbb');
  });

  // ── ①b 写成功之后面板必须回到可用态 ───────────────────────────────────────
  // `_reload()` 的重绘发生在 `finally` 放锁**之前**，那一次画出来的整段面板都是禁用的；
  // 如果 `finally` 不补一次重绘，一次成功的写操作同样会把面板永久冻住。
  const afterSuccess = await run(`JSON.stringify(Array.prototype.map.call(
    document.querySelectorAll('#host [data-action="ba.addMaterial"],#host [data-action="ba.bindLab"],#host [data-action="ba.runPreflight"]'),
    function (b) { return b.getAttribute('data-action') + '=' + b.disabled; }))`);
  check('写操作成功之后面板回到可用态', () => {
    const buttons = JSON.parse(afterSuccess);
    assert.ok(buttons.length >= 2, `夹具里应当还有写入口按钮，实际 ${JSON.stringify(buttons)}`);
    assert.ok(buttons.every(x => x.endsWith('=false')),
      `一次成功的写操作之后，面板上的写入口必须重新可点，实际 ${JSON.stringify(buttons)}` +
      '——请求中锁放开后没有重绘，整个面板会停在禁用态，表现为"点了没反应"');
  });

  // ── ② 化验血缘多选 ────────────────────────────────────────────────────────
  await run(`(function () {
    window.__sent.length = 0;
    var el = document.getElementById('baBindLabIds');
    Array.prototype.forEach.call(el.options, function (o) { o.selected = (o.value === 'lin-1' || o.value === 'lin-2'); });
  })();`);
  await click('ba.bindLab');
  const sentLab = await run('JSON.stringify(window.__sent)');
  check('绑定化验血缘发出的是用户勾选的全集', () => {
    const sent = JSON.parse(sentLab);
    assert.strictEqual(sent.length, 1, `点「绑定化验血缘」后服务端应收到 1 次 updateDraft，实际 ${sent.length} 次`);
    assert.deepStrictEqual(sent[0].patch.labLineageIds.slice().sort(), ['lin-1', 'lin-2'],
      '服务端收到的化验血缘必须是用户当下多选的全集');
  });

  // ── ③ 空提交：给人语提示，且面板必须回到可用态 ─────────────────────────────
  // 禁用态按"这次点击前后有没有变化"判，而不是"全部按钮都得可用"——
  // 「确认生产批次」在必要事实不齐时本来就该是灰的，那是设计意图，不是卡死。
  const buttonState = `JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#host button'),
    function (b) { return (b.getAttribute('data-action') || b.innerText.trim()) + '=' + b.disabled; }))`;
  const beforeEmpty = await run(buttonState);
  await run(`(function () {
    window.__sent.length = 0; window.__toasts.length = 0;
    document.getElementById('baBindProductId').value = '';
  })();`);
  await click('ba.bindProduct');
  const afterEmpty = await run(`JSON.stringify({
    sent: window.__sent.length,
    toasts: window.__toasts.map(function (x) { return x.msg; }),
    buttons: JSON.parse(${buttonState}),
  })`);
  check('空提交给人语提示，且面板不会卡在禁用态', () => {
    const state = JSON.parse(afterEmpty);
    assert.strictEqual(state.sent, 0, '什么都没选时不应向服务端发写请求');
    assert.ok(state.toasts.some(m => m.includes('请先选择要关联的产品批')),
      `空提交必须给出人语提示，实际 toasts=${JSON.stringify(state.toasts)}`);
    const before = JSON.parse(beforeEmpty);
    assert.deepStrictEqual(state.buttons, before,
      `早退之后按钮可用性必须与点击前一致，实际点击前=${beforeEmpty} 点击后=${JSON.stringify(state.buttons)}` +
      '——留在禁用态时用户看到的是"点了没反应"，只能刷新整页');
    assert.ok(before.some(x => x.endsWith('=false')), '夹具本身必须有可用按钮，否则这条断言恒真');
  });

  win.destroy();
}

function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}
