/**
 * 把交接模板 02（原料采购批次台账）与 06（批号对应表）走产品自己的通道导进去。
 *
 * 为什么这两张表非导不可：
 *  · 02 → `material_lots`：批次装配向导的「关联原料批」唯一的候选来源；
 *    没有它，`computeMissing` 的 material_lot 阻断项无解，生产批次永远确认不了。
 *  · 06 → 产品批次（`batch_type=product` + `product_code`）：模型资格的「工况域」
 *    数的就是 COUNT(DISTINCT product_code)；同时把 `__cycle__:<hash>` 占位批号
 *    换成客户真实批号。
 *
 * 全程走界面：数据接入 → 导入流水线 → 三步导入 → 选文件 → 确认。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-controlled-facts-02-06.json');
const FILES = [
  { label: '模板02 原料采购批次台账', path: 'E:/cg-testdata-fcc/交接模板包/02_原料采购批次台账.xlsx' },
  { label: '模板06 批号对应表', path: 'E:/cg-testdata-fcc/交接模板包/06_批号对应表.xlsx' },
];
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
    materialLots: all('SELECT id,material_code,material_name,supplier_id,received_at,quantity,quantity_unit,storage_location,source_system,data_origin FROM material_lots ORDER BY received_at'),
    batches: all('SELECT id,batch_no,batch_type,status,product_code,parent_batch_id,source_system,source_record_id,data_origin FROM production_batches ORDER BY COALESCE(start_time,created_at)'),
    links: all('SELECT batch_id,material_lot_id,relation_type,source_type FROM batch_material_links'),
    receipts: all('SELECT batch_id,file_name,template_id,status,row_count FROM historian_import_batches WHERE template_id IS NOT NULL ORDER BY batch_id'),
  };
});

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 5; i += 1) {
    try { return await readDb(app); } catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}

async function passCapability(win, password) {
  const input = await win.$('#capabilityPasswordInput');
  if (!input) return 'not_required';
  await win.fill('#capabilityPasswordInput', password);
  await win.click('[data-action="app.capabilitySubmit"]');
  await win.waitForTimeout(2500);
  return 'submitted';
}

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);
    rec.before = await dbFacts(app);
    step('库前态', { 原料批: rec.before.materialLots.length, 批次: rec.before.batches.length, 链接: rec.before.links.length });

    await lib.gotoDataGateway(win);
    await win.waitForTimeout(2000);
    await win.evaluate(() => { if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline'); });
    await win.waitForTimeout(2500);
    await win.evaluate(() => { if (typeof window.dgPipelineSwitchView === 'function') window.dgPipelineSwitchView('operator'); });
    await win.waitForTimeout(3000);

    for (const target of FILES) {
      await lib.stubOpenDialog(app, target.path);
      // 「继续导入下一份文件」——第二轮要先复位面板
      const startOver = await win.$('[data-action="op.startOver"]');
      if (startOver) { await startOver.click(); await win.waitForTimeout(1500); }
      await win.click('[data-action="op.pickFile"]');
      await win.waitForTimeout(3000);
      rec.capability = await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(9000);
      const beforeCommit = await win.evaluate(() => {
        const el = document.getElementById('dgTabContent') || document.body;
        return {
          文本: (el.innerText || '').slice(0, 2400),
          有来源选择: !!document.getElementById('opFactSource'),
          来源选项: Array.from(document.querySelectorAll('#opFactSource option')).map(o => o.value + '=' + o.textContent.trim()),
          有确认按钮: !!document.querySelector('[data-action="op.confirmFacts"]'),
        };
      });
      step(target.label + ' · 预览', beforeCommit);
      if (!beforeCommit.有确认按钮) throw new Error(target.label + '：没有出现受控事实的确认入口');
      await win.click('[data-action="op.confirmFacts"]');
      await win.waitForTimeout(2500);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(9000);
      const afterCommit = await win.evaluate(() => {
        const el = document.getElementById('dgTabContent') || document.body;
        return (el.innerText || '').slice(0, 1600);
      });
      step(target.label + ' · 导入结果', { 文本: afterCommit, toasts: (await lib.readToasts(win)).slice(-3) });
    }

    rec.after = await dbFacts(app);
    step('库后态', {
      原料批: rec.after.materialLots,
      批次: rec.after.batches,
      链接: rec.after.links,
      受控回执: rec.after.receipts,
    });
    const productCodes = [...new Set(rec.after.batches.map(b => b.product_code).filter(Boolean))];
    rec.判据 = {
      原料批落行: rec.after.materialLots.length,
      产品批产品码: productCodes,
      合成批号仍存在: rec.after.batches.filter(b => String(b.batch_no).startsWith('__cycle__:')).map(b => b.batch_no),
    };
    save();
    if (!rec.after.materialLots.length) throw new Error('模板02 导入后 material_lots 仍是 0 行');
    if (!productCodes.length) throw new Error('模板06 导入后没有任何批次带产品码');
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
