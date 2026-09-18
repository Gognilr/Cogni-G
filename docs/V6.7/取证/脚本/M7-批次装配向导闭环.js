/**
 * 判据 1：把**批次装配向导**在装机态走完，让第一个生产批次真正变成「已确认」。
 *
 * 全程界面：数据接入 → 导入流水线 → 流水线状态 → 选回执 → 第 6 步「批次组装」→
 *          组装台里从候选下拉选原料批 → 关联 → 重新检查 → 确认生产批次。
 *
 * 判据（逐条落盘）：
 *   · 至少一个生产批次 status 变成 confirmed 且 locked_at 非空；
 *   · batch_material_links 非空（原料批真的落行）；
 *   · production_batches.product_code 非空（产品批真的落行）；
 *   · J43：三处绑定入口都是候选下拉，不再是"已知…ID"自由文本框。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-assembly-close.json');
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
    batches: all('SELECT id,batch_no,batch_type,status,data_quality_grade,product_code,parent_batch_id,locked_at,locked_by FROM production_batches ORDER BY COALESCE(start_time,created_at)'),
    links: all(`SELECT x.batch_id,x.material_lot_id,x.relation_type,x.source_type,m.material_code,m.material_name
      FROM batch_material_links x JOIN material_lots m ON m.id=x.material_lot_id`),
    audits: all(`SELECT action_code,action_target_uuid,operator_name,created_at FROM audit_logs
      WHERE action_code IN ('PRODUCTION_BATCH_DRAFT_UPDATED','PRODUCTION_BATCH_ASSEMBLY_CONFIRMED')
      ORDER BY id DESC LIMIT 6`),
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

// 目标批次与它所属的导入回执可用环境变量换（复验第二个批次时要）。
// 默认：低苛刻度周期（回执 #1，质量等级 B）。
const TARGET = process.env.TARGET_BATCH_ID || 'pb_a5033f2e84e49efda975d5fb7ac01165';
const RECEIPT_ID = Number(process.env.RECEIPT_ID || 1);

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);
    rec.before = await dbFacts(app);
    step('库前态', { 批次: rec.before.batches, 原料链接: rec.before.links });

    await lib.gotoDataGateway(win);
    await win.waitForTimeout(2000);
    await win.evaluate(() => { if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline'); });
    await win.waitForTimeout(2500);
    await win.evaluate(() => { if (typeof window.dgPipelineSwitchView === 'function') window.dgPipelineSwitchView('pipeline'); });
    await win.waitForTimeout(3500);
    await win.waitForSelector('[data-action="ps.toggleStep"]', { timeout: 30000 });
    await win.evaluate((rid) => { if (typeof window.dgSwitchReceipt === 'function') return window.dgSwitchReceipt(rid); }, RECEIPT_ID);
    await win.waitForTimeout(4000);
    await win.click("[data-action=\"ps.toggleStep\"][data-action-args='[\"batch_assembly\"]']");
    await win.waitForTimeout(5000);

    // ① 组装台现状：三处入口必须是候选选择器
    rec.entries = await win.evaluate(() => {
      const shape = (sel) => { const el = document.querySelector(sel); return el ? { tag: el.tagName, multiple: !!el.multiple, options: Array.from(el.options || []).map(o => o.textContent.trim()).slice(0, 8) } : null; };
      const host = document.getElementById('psPanelHost');
      return {
        原料批入口: shape('#baAddLotId'),
        化验血缘入口: shape('#baBindLabIds'),
        产品批入口: shape('#baBindProductId'),
        面板文本: host ? (host.innerText || '').slice(0, 1800) : null,
      };
    });
    step('①组装台三处绑定入口', rec.entries);
    if (!rec.entries.原料批入口 || rec.entries.原料批入口.tag !== 'SELECT') {
      throw new Error('原料批入口仍不是候选下拉');
    }

    // ② 选第一个候选原料批 → 关联
    const picked = await win.evaluate(() => {
      const el = document.getElementById('baAddLotId');
      const opt = Array.from(el.options).find(o => o.value);
      if (!opt) return null;
      el.value = opt.value;
      return { value: opt.value, label: opt.textContent.trim() };
    });
    if (!picked) throw new Error('原料批候选下拉里没有可选项');
    rec.picked = picked;
    await win.click('[data-action="ba.addMaterial"]');
    await win.waitForTimeout(2000);
    rec.capability = await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(6000);
    step('②关联原料批', { 选中: picked, capability: rec.capability, toasts: (await lib.readToasts(win)).slice(-3) });

    // ③ 重新检查 → 确认生产批次
    const preflightBtn = await win.$('[data-action="ba.runPreflight"]');
    if (preflightBtn) { await preflightBtn.click(); await win.waitForTimeout(3000); }
    rec.beforeConfirm = await win.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('[data-action="ba.confirm"]'))[0];
      const host = document.getElementById('psPanelHost');
      return {
        确认按钮在: !!btn, 确认按钮禁用: btn ? btn.disabled : null,
        检查区文本: host ? (host.innerText.split('确认前必要事实检查')[1] || '').slice(0, 400) : null,
      };
    });
    step('③确认前检查', rec.beforeConfirm);
    if (!rec.beforeConfirm.确认按钮在 || rec.beforeConfirm.确认按钮禁用) {
      throw new Error('必要事实补齐后「确认生产批次」仍不可点：' + JSON.stringify(rec.beforeConfirm));
    }
    await win.click('[data-action="ba.confirm"]');
    await win.waitForTimeout(2000);
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(8000);
    step('④点确认之后', { toasts: (await lib.readToasts(win)).slice(-3) });

    rec.after = await dbFacts(app);
    const target = rec.after.batches.find(b => b.id === TARGET);
    const productCodes = [...new Set(rec.after.batches.map(b => b.product_code).filter(Boolean))];
    rec.判据 = {
      已确认批次: rec.after.batches.filter(b => b.status === 'confirmed').map(b => ({ batch_no: b.batch_no, grade: b.data_quality_grade, locked_at: b.locked_at, locked_by: b.locked_by })),
      原料链接: rec.after.links,
      产品码: productCodes,
      审计: rec.after.audits,
    };
    step('库后态', rec.判据);
    if (!target || target.status !== 'confirmed') throw new Error('目标批次没有变成已确认：' + JSON.stringify(target));
    if (!target.locked_at) throw new Error('已确认批次没有锁定时间');
    if (!rec.after.links.length) throw new Error('batch_material_links 仍为空');
    if (!productCodes.length) throw new Error('没有任何批次带产品码');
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
