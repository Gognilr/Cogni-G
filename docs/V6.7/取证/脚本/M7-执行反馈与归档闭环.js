/**
 * M7 执行反馈与归档闭环：任务已 `decision_finalized`，把最后一段走完。
 *
 *   decision_finalized ──「填写反馈」──▶ awaiting_feedback
 *                      ──「完成反馈」──▶ feedback_completed
 *                      ──「归档」────────▶ archived
 *
 * 每步都回库读 `analysis_tasks.task_status` 与 `execution_feedbacks`——
 * 界面说成功不算数。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-feedback-archive-close.json');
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
    tasks: all('SELECT id,task_code,task_status FROM analysis_tasks ORDER BY id'),
    feedbacks: all('SELECT id,task_id,feedback_status,substr(actual_execution_note,1,70) AS 执行,'
      + " substr(actual_result_summary,1,70) AS 结果, substr(deviation_reason,1,60) AS 偏差,"
      + ' feedback_user,created_at FROM execution_feedbacks ORDER BY id'),
  };
});

/** 反馈中心里按任务码定位行，点它上面的某个动作（菜单项要先展开 ⋯）。 */
const clickRowAction = (win, taskCode, action) => win.evaluate((args) => {
  const rows = Array.from(document.querySelectorAll('tbody tr'));
  const hit = rows.find(r => (r.innerText || '').includes(args.taskCode));
  if (!hit) return { ok: false, 原因: '反馈中心没有这个任务' };
  let btn = hit.querySelector(`[data-action="${args.action}"]`);
  if (!btn) {
    const menu = hit.querySelector('[data-action="fb.toggleMenu"]');
    if (menu) menu.click();
    btn = hit.querySelector(`[data-action="${args.action}"]`);
  }
  if (!btn) {
    return { ok: false, 原因: '这一行没有该动作',
      现有: Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) };
  }
  btn.click();
  return { ok: true };
}, { taskCode, action });

/**
 * 重进反馈中心。⚠ 已经在这一页时再 gotoPage 不会重渲染（`renderFeedbackCenter`
 *   只在 `switchPage` 里调），拿到的还是旧状态那一版行——表现为「状态明明变了，按钮还是上一步的」。
 */
async function reenterFeedbackCenter(win) {
  await lib.gotoPage(win, 'page-task-center');
  await win.waitForTimeout(2500);
  await lib.gotoPage(win, 'page-feedback-center');
  await win.waitForTimeout(4500);
}

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);

    rec.before = await readDb(app);
    const target = rec.before.tasks.find(t => t.task_status === 'decision_finalized')
      || rec.before.tasks.find(t => ['awaiting_feedback', 'feedback_completed'].includes(t.task_status));
    if (!target) throw new Error('没有可走反馈的任务：' + JSON.stringify(rec.before.tasks));
    rec.taskCode = target.task_code;
    step('库前态', { 任务: target, 反馈: rec.before.feedbacks });

    await lib.gotoPage(win, 'page-feedback-center');
    await win.waitForTimeout(5000);
    rec.行 = await win.evaluate((code) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(code));
      return hit ? {
        文本: (hit.innerText || '').replace(/\s+/g, ' ').slice(0, 180),
        动作: Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
      } : { 没找到: true };
    }, target.task_code);
    step('①反馈中心的这一行', rec.行);

    // ── ② 填写反馈 ────────────────────────────────────────────────────────
    rec.点填写 = await clickRowAction(win, target.task_code, 'fb.showFeedbackModal');
    await win.waitForTimeout(4000);
    rec.反馈弹层 = await win.evaluate(() => {
      const m = document.getElementById('globalModal');
      if (!m) return { 有弹层: false };
      return {
        有弹层: true,
        必填项: Array.from(m.querySelectorAll('textarea,input')).map(e => e.id).filter(Boolean).slice(0, 10),
        动作: Array.from(m.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
      };
    });
    if (rec.反馈弹层.有弹层) {
      await win.evaluate(() => {
        const set = (id, v) => { const e = document.getElementById(id); if (e) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } };
        set('fbNote', '已按建议下调剂油比至 7.0、再生密相温度降至 692℃；反应温度维持原值未上调。');
        set('fbResult', '再生器密相温度回落到安全区间，燃爆裕度预警解除；汽油 RON 基本持平。');
        set('fbDeviation', '反应温度建议未执行：当班受进料波动限制，按保守原则维持原值。');
      });
      await win.waitForTimeout(1200);
      await win.click('#fbSubmitBtn');
      await win.waitForTimeout(5000);
    }
    rec.after填写 = await readDb(app);
    step('②填写反馈', {
      点击: rec.点填写, 弹层: rec.反馈弹层,
      任务: rec.after填写.tasks.find(t => t.id === target.id),
      反馈: rec.after填写.feedbacks,
      toasts: (await lib.readToasts(win)).slice(-3),
    });

    // ── ③ 完成反馈 ────────────────────────────────────────────────────────
    await reenterFeedbackCenter(win);
    rec.点完成 = await clickRowAction(win, target.task_code, 'fb.completeFeedback');
    await win.waitForTimeout(4000);
    const confirmBtn = await win.$('#globalModal [data-action="app.executeConfirm"]');
    if (confirmBtn) { await confirmBtn.click(); await win.waitForTimeout(4000); }
    rec.after完成 = await readDb(app);
    step('③完成反馈', {
      点击: rec.点完成,
      任务: rec.after完成.tasks.find(t => t.id === target.id),
      toasts: (await lib.readToasts(win)).slice(-3),
    });

    // ── ④ 归档 ────────────────────────────────────────────────────────────
    await reenterFeedbackCenter(win);
    rec.点归档 = await clickRowAction(win, target.task_code, 'fb.archive');
    await win.waitForTimeout(4000);
    const archBtn = await win.$('#globalModal [data-action="app.executeConfirm"]');
    if (archBtn) { await archBtn.click(); await win.waitForTimeout(4000); }
    rec.after归档 = await readDb(app);
    step('④归档', {
      点击: rec.点归档,
      任务: rec.after归档.tasks.find(t => t.id === target.id),
      toasts: (await lib.readToasts(win)).slice(-3),
    });

    rec.结论 = {
      任务: rec.after归档.tasks.find(t => t.id === target.id),
      反馈: rec.after归档.feedbacks,
    };
    step('⑤结论', rec.结论);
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
