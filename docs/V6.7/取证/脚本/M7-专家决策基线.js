/**
 * M7 专家决策基线：任务停在 awaiting_expert_decision，先把「决策中心」这一段的
 * 真实形态摸出来——不做任何写动作。
 *
 * 要回答的问题（照 J43 的教训：先看入口在不在、候选取不取得到，再谈闭环）：
 *   ① 决策中心列不列得出这个任务？
 *   ② 4 条建议在界面上出得来吗？每条挂着哪些动作（采纳/驳回/部分采纳）？
 *   ③ 驳回需要的 rejection_tags 选项从哪来、是不是空的？
 *   ④ 「完成决策」之后往哪走——反馈中心有没有这个任务的入口？
 *   ⑤ 服务层有而 preload 没桥的三个能力（buildActionPackage / getActionPackage /
 *      saveFeedback）在这条链上是不是必需的——若必需即第五次死层。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-expert-decision-baseline.json');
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
    tasks: all("SELECT id,task_code,task_status FROM analysis_tasks ORDER BY id"),
    recs: all('SELECT id,task_id,recommendation_code,expert_decision_status,action_target_name,'
      + 'action_direction,suggested_range_min,suggested_range_max,unit,priority_level,risk_level'
      + ' FROM recommendations ORDER BY id'),
    feedbacks: all('SELECT COUNT(*) AS n FROM execution_feedbacks')[0] || null,
  };
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);

    rec.before = await readDb(app);
    step('库前态', rec.before);

    await lib.gotoPage(win, 'page-decision-center');
    await win.waitForTimeout(5000);

    rec.列表 = await win.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      return {
        行数: rows.length,
        前三行: rows.slice(0, 3).map(r => ({
          文本: (r.innerText || '').replace(/\s+/g, ' ').slice(0, 160),
          动作: Array.from(r.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
        })),
        空态: (document.querySelector('.empty-state, .gw-empty') || {}).innerText || null,
      };
    });
    step('①决策中心列表', rec.列表);

    // 进这个任务的决策详情
    const taskCode = (rec.before.tasks.find(t => t.task_status === 'awaiting_expert_decision') || {}).task_code;
    rec.目标任务 = taskCode || null;
    if (taskCode) {
      const opened = await win.evaluate((code) => {
        const rows = Array.from(document.querySelectorAll('tbody tr'));
        const hit = rows.find(r => (r.innerText || '').includes(code));
        if (!hit) return { 找到行: false };
        const btn = hit.querySelector('[data-action]');
        if (btn) btn.click();
        return { 找到行: true, 点了: btn && btn.getAttribute('data-action') };
      }, taskCode);
      await win.waitForTimeout(5000);
      rec.详情 = await win.evaluate(() => ({
        建议卡数: document.querySelectorAll('[data-rec-id], .rec-card, .recommendation-card').length,
        页面动作: Array.from(new Set(Array.from(document.querySelectorAll('[data-action]'))
          .map(b => b.getAttribute('data-action')).filter(a => /^dec\./.test(a)))),
        正文前600: (document.querySelector('#decisionDetail, #pageContent, main') || document.body)
          .innerText.replace(/\s+/g, ' ').slice(0, 600),
      }));
      step('②决策详情', { opened, ...rec.详情 });
    }

    rec.toasts = (await lib.readToasts(win)).slice(-5);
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
