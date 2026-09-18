/**
 * M7 驳回抽屉诊断：勾了标签、提交钮也解禁了，一点却什么都没发生——
 * 连「请至少选择一个驳回原因」的告警都没有，库里 expert_decision_status 纹丝不动。
 *
 * 两个嫌疑，逐个摆事实（J42 的教训：把 schema 和调用方参数摆在一起比）：
 *   ① 委托守卫 `if (!actionEl || !handle.el.contains(actionEl)) return;` —— 提交钮画在
 *      抽屉 footer 里，footer 若不是 `handle.el` 的后代，这一句会**静默吞掉**所有点击；
 *   ② 提交函数自己的选择器 `#rejection-drawer .rejection-tag-cb:checked` —— 勾选框若
 *      不在 `#rejection-drawer` 子树内，checked 恒为 0。
 * 两者都会表现成"点了没反应、零提示"。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-rejection-drawer-diag.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const readRecs = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  return db.prepare('SELECT id,recommendation_code,expert_decision_status,rejection_tags_json'
    + ' FROM recommendations ORDER BY id').all();
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);
    rec.before = await readRecs(app);

    await lib.gotoPage(win, 'page-decision-center');
    await win.waitForTimeout(5000);
    await win.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => r.querySelector('[data-action="dec.viewDetail"]'));
      if (hit) hit.querySelector('[data-action="dec.viewDetail"]').click();
    });
    await win.waitForTimeout(5000);

    const target = rec.before.find(r => r.expert_decision_status === 'pending');
    rec.targetId = target ? target.id : null;
    if (!target) throw new Error('没有 pending 的建议可驳回');

    // 打开驳回抽屉
    await win.evaluate((id) => {
      const btn = document.querySelector(`[data-action="dec.decideRec"][data-action-args='[${id},"rejected"]']`);
      if (btn) btn.click();
    }, target.id);
    await win.waitForTimeout(3000);

    // ── 事实一：DOM 归属 ──────────────────────────────────────────────────
    rec.归属 = await win.evaluate(() => {
      const drawer = document.getElementById('rejection-drawer');
      const submit = document.getElementById('rejection-submit-btn');
      const cb = document.querySelector('.rejection-tag-cb');
      const overlay = document.getElementById('rejection-drawer-overlay');
      const chain = (el) => {
        const out = [];
        for (let n = el; n && out.length < 6; n = n.parentElement) {
          out.push(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (n.className && typeof n.className === 'string' ? '.' + n.className.trim().split(/\s+/)[0] : ''));
        }
        return out;
      };
      return {
        有抽屉: !!drawer, 有提交钮: !!submit, 有勾选框: !!cb, 有遮罩: !!overlay,
        抽屉包含提交钮: !!(drawer && submit && drawer.contains(submit)),
        抽屉包含勾选框: !!(drawer && cb && drawer.contains(cb)),
        提交钮祖先链: submit ? chain(submit) : null,
        勾选框祖先链: cb ? chain(cb) : null,
      };
    });
    step('①DOM 归属', rec.归属);

    // ── 事实二：勾选后，提交函数自己的选择器数得到几个 ────────────────────
    await win.evaluate(() => {
      const cb = document.querySelector('.rejection-tag-cb');
      if (cb) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    await win.waitForTimeout(1500);
    rec.勾选后 = await win.evaluate(() => ({
      提交函数数到的: document.querySelectorAll('#rejection-drawer .rejection-tag-cb:checked').length,
      全文档勾中的: document.querySelectorAll('.rejection-tag-cb:checked').length,
      提交钮禁用: !!(document.getElementById('rejection-submit-btn') || {}).disabled,
    }));
    step('②勾选后的计数', rec.勾选后);

    // ── 事实三：真点一下（走完整事件路径），看库变不变 ──────────────────
    await win.click('[data-rj-action="submit"]');
    await win.waitForTimeout(4000);
    rec.点击后 = { 建议: await readRecs(app), toasts: (await lib.readToasts(win)).slice(-3) };
    step('③真点提交', rec.点击后);

    // ── 事实四：绕过委托，直接调提交函数——分出"委托没接上"还是"提交本身坏了" ──
    rec.直调 = await win.evaluate((id) => {
      if (typeof window._submitRejectionDrawer !== 'function') return { 有这个函数: false };
      try { window._submitRejectionDrawer(id, false); return { 有这个函数: true, 已调用: true }; }
      catch (e) { return { 有这个函数: true, 抛错: String(e && e.message || e) }; }
    }, target.id);
    await win.waitForTimeout(4000);
    rec.直调后 = { 建议: await readRecs(app), toasts: (await lib.readToasts(win)).slice(-3) };
    step('④绕过委托直调', { 直调: rec.直调, ...rec.直调后 });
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
