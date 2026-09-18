/**
 * 批次装配向导 · 装机态基线取证（走通它之前，先把"现在到底卡在哪"钉死）。
 *
 * 路径：数据接入 → 导入流水线 → 选回执 → 第 6 步「批次组装」→ 原地组装台。
 * 只读：本脚本不点任何写入按钮，preflightConfirm 服务端本身无副作用。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-assembly-baseline.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const readDb = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  return {
    batches: all('SELECT id,batch_no,batch_type,status,data_quality_grade,product_code,parent_batch_id FROM production_batches ORDER BY start_time'),
    materialLots: all('SELECT COUNT(*) n FROM material_lots')[0],
    materialLinks: all('SELECT COUNT(*) n FROM batch_material_links')[0],
    receipts: all('SELECT batch_id,file_name,template_id,status FROM historian_import_batches ORDER BY batch_id'),
    tasks: all('SELECT COUNT(*) n FROM analysis_tasks')[0],
    predictions: all('SELECT COUNT(*) n FROM ml_prediction_results')[0],
    ledger: all('SELECT COUNT(*) n FROM prediction_observations WHERE actual_value IS NOT NULL')[0],
  };
});

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 5; i += 1) {
    try { return await readDb(app); } catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);
    rec.before = await dbFacts(app);
    step('库前态', rec.before);

    // ① 每个生产批次的「确认前必要事实检查」——服务端原话，逐条留证
    rec.preflight = await win.evaluate(async (ids) => {
      const out = [];
      for (const id of ids) {
        let r = null;
        try { r = await window.api.batchAssembly.preflightConfirm(id); } catch (e) { r = { ok: false, error: String(e) }; }
        out.push({ batchId: id, ok: !!(r && r.ok), data: r && r.data ? r.data : null, raw: r && r.ok ? null : r });
      }
      return out;
    }, rec.before.batches.map(b => b.id));
    step('①四个批次的确认前检查', { preflight: rec.preflight });

    // ② 走界面：数据接入 → 导入流水线 → 回执 #1 → 第 6 步
    await lib.gotoDataGateway(win);
    await win.waitForTimeout(2000);
    await win.evaluate(() => { if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline'); });
    await win.waitForTimeout(3000);
    // 「导入流水线」页签下还有两个视图：三步导入（默认）与流水线状态；批次组装在后者。
    await win.evaluate(() => { if (typeof window.dgPipelineSwitchView === 'function') window.dgPipelineSwitchView('pipeline'); });
    await win.waitForTimeout(4000);
    rec.pipelineTabText = await win.evaluate(() => {
      const el = document.getElementById('dgTabContent') || document.querySelector('.page-content') || document.body;
      return (el.innerText || '').slice(0, 1200);
    });
    step('②a 导入流水线页现状', { 文本: rec.pipelineTabText });
    await win.waitForSelector('[data-action="ps.toggleStep"]', { timeout: 30000 });
    rec.receiptOptions = await win.evaluate(() => Array.from(document.querySelectorAll('[data-action="ps.switchReceipt"] option'))
      .map(o => ({ v: o.value, l: o.textContent.trim() })));
    await win.evaluate(() => { if (typeof window.dgSwitchReceipt === "function") return window.dgSwitchReceipt(1); });
    await win.waitForTimeout(4000);
    await win.click("[data-action=\"ps.toggleStep\"][data-action-args='[\"batch_assembly\"]']");
    await win.waitForTimeout(5000);

    rec.assemblyPanel = await win.evaluate(() => {
      const host = document.getElementById('psPanelHost');
      const slot = document.getElementById('psBatchAssemblySlot');
      const q = (sel) => { const el = document.querySelector(sel); return el ? { placeholder: el.placeholder || null, title: el.title || null, tag: el.tagName, type: el.type || null } : null; };
      return {
        面板文本: host ? (host.innerText || '').slice(0, 2600) : null,
        组装台已挂载: !!(slot && slot.innerHTML.trim()),
        原料批输入框: q('#baAddLotId'),
        化验血缘输入框: q('#baBindLabIds'),
        产品批输入框: q('#baBindProductId'),
        确认按钮禁用: (() => { const b = Array.from(document.querySelectorAll('button')).find(x => (x.innerText || '').trim() === '确认生产批次'); return b ? b.disabled : null; })(),
      };
    });
    step('②批次组装面板现状', rec.assemblyPanel);
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
