/**
 * M7 专家决策闭环：把停在 `awaiting_expert_decision` 的任务往下走完。
 *
 *   ① 采纳一条建议（弹层 → 确认采纳）
 *   ② 驳回一条建议（驳回原因抽屉 → 勾标签 → 提交）
 *   ③ 把剩下的也决策掉，点「完成决策」，看任务状态往哪走
 *   ④ 进反馈与验证，看执行反馈这一段有没有入口
 *
 * 每一步都回库读 `recommendations.expert_decision_status` 与 `analysis_tasks.task_status`——
 * 界面说"已保存"不算数（这条战线上"提示成功但没生效"出现过不止一次）。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-expert-decision-close.json');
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
    recs: all('SELECT id,recommendation_code,expert_decision_status,final_execution_value,'
      + 'action_target_name,rejection_tags_json FROM recommendations ORDER BY id'),
    feedbacks: all('SELECT COUNT(*) AS n FROM execution_feedbacks')[0],
  };
});

/** 决策中心 → 目标任务的决策详情。 */
async function openDetail(win, taskCode) {
  await lib.gotoPage(win, 'page-decision-center');
  await win.waitForTimeout(5000);
  const r = await win.evaluate((code) => {
    const rows = Array.from(document.querySelectorAll('tbody tr'));
    const hit = rows.find(row => (row.innerText || '').includes(code));
    if (!hit) return { ok: false, 原因: '决策列表里没有这个任务' };
    const btn = hit.querySelector('[data-action="dec.viewDetail"]');
    if (!btn) return { ok: false, 原因: '这一行没有「查看推荐」入口' };
    btn.click();
    return { ok: true };
  }, taskCode);
  await win.waitForTimeout(5000);
  return r;
}

/** 点某条建议上的采纳/驳回按钮——按 data-action-args 精确命中，不靠文本。 */
const clickRecAction = (win, recId, decision) => win.evaluate((args) => {
  const sel = `[data-action="dec.decideRec"][data-action-args='[${args.recId},"${args.decision}"]']`;
  const btn = document.querySelector(sel);
  if (!btn) {
    return {
      ok: false,
      选择器: sel,
      现有: Array.from(document.querySelectorAll('[data-action="dec.decideRec"]'))
        .map(b => b.getAttribute('data-action-args')).slice(0, 8),
    };
  }
  btn.click();
  return { ok: true };
}, { recId, decision });

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);

    rec.before = await readDb(app);
    const target = rec.before.tasks.find(t => t.task_status === 'awaiting_expert_decision');
    if (!target) throw new Error('没有停在待专家决策的任务：' + JSON.stringify(rec.before.tasks));
    rec.taskId = target.id; rec.taskCode = target.task_code;
    step('库前态', { 任务: target, 建议: rec.before.recs });

    rec.打开详情 = await openDetail(win, target.task_code);
    if (!rec.打开详情.ok) throw new Error('打不开决策详情：' + JSON.stringify(rec.打开详情));
    step('①打开决策详情', rec.打开详情);

    // ── ② 采纳第一条（留空实际执行值＝采纳建议值）────────────────────────────
    const acceptId = (rec.before.recs.find(r => /^REC-001/.test(r.recommendation_code)) || rec.before.recs[0]).id;
    rec.acceptId = acceptId;
    rec.点采纳 = await clickRecAction(win, acceptId, 'accepted');
    await win.waitForTimeout(3000);
    rec.采纳弹层 = await win.evaluate(() => {
      const m = document.getElementById('globalModal');
      return m ? { 有弹层: true, 文本: (m.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
        动作: Array.from(m.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) } : { 有弹层: false };
    });
    if (rec.采纳弹层.有弹层) {
      await win.click('#globalModal [data-action="dec.confirmDecideRec"]');
      await win.waitForTimeout(4000);
    }
    rec.after采纳 = await readDb(app);
    step('②采纳一条', {
      点击: rec.点采纳, 弹层: rec.采纳弹层,
      该条: rec.after采纳.recs.find(r => r.id === acceptId),
      toasts: (await lib.readToasts(win)).slice(-2),
    });

    // ── ③ 驳回一条（抽屉里必须选原因标签）──────────────────────────────────
    const rejectId = (rec.before.recs.find(r => /^REC-003/.test(r.recommendation_code))
      || rec.before.recs[rec.before.recs.length - 1]).id;
    rec.rejectId = rejectId;
    rec.点驳回 = await clickRecAction(win, rejectId, 'rejected');
    await win.waitForTimeout(3000);
    rec.驳回抽屉 = await win.evaluate(() => {
      const cbs = Array.from(document.querySelectorAll('.rejection-tag-cb'));
      return {
        标签数: cbs.length,
        前五: cbs.slice(0, 5).map(c => c.value),
        有提交钮: !!document.querySelector('[data-rj-action="submit"]'),
        提交钮初始禁用: !!(document.querySelector('#rejection-submit-btn') || {}).disabled,
      };
    });
    if (rec.驳回抽屉.标签数 > 0) {
      await win.evaluate(() => {
        const cb = document.querySelector('.rejection-tag-cb');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await win.waitForTimeout(1500);
      rec.勾选后 = await win.evaluate(() => ({
        提交钮仍禁用: !!(document.querySelector('#rejection-submit-btn') || {}).disabled,
      }));
      await win.click('[data-rj-action="submit"]');
      await win.waitForTimeout(4000);
    }
    rec.after驳回 = await readDb(app);
    step('③驳回一条', {
      点击: rec.点驳回, 抽屉: rec.驳回抽屉, 勾选后: rec.勾选后 || null,
      该条: rec.after驳回.recs.find(r => r.id === rejectId),
      toasts: (await lib.readToasts(win)).slice(-2),
    });

    // ── ④ 把剩下的 pending 全部采纳——「完成决策」要求一条不剩 ────────────────
    rec.补决策 = [];
    for (const r of rec.after驳回.recs.filter(x => x.expert_decision_status === 'pending')) {
      const hit = await clickRecAction(win, r.id, 'accepted');
      await win.waitForTimeout(2500);
      const had = await win.evaluate(() => !!document.getElementById('globalModal'));
      if (had) {
        await win.click('#globalModal [data-action="dec.confirmDecideRec"]');
        await win.waitForTimeout(3500);
      }
      rec.补决策.push({ id: r.id, 点击: hit, 有弹层: had });
      save();
    }
    rec.after补决策 = await readDb(app);
    step('④补齐剩余决策', {
      明细: rec.补决策,
      仍pending: rec.after补决策.recs.filter(x => x.expert_decision_status === 'pending').map(x => x.id),
    });

    // ── ⑤ 完成决策 → 任务应当离开 awaiting_expert_decision ────────────────────
    rec.完成决策 = await win.evaluate(() => {
      const btn = document.querySelector('[data-action="dec.confirmCompleteDecision"]');
      if (!btn) return { ok: false, 原因: '页面上没有「完成决策」按钮' };
      btn.click();
      return { ok: true, args: btn.getAttribute('data-action-args') };
    });
    await win.waitForTimeout(5000);
    rec.完成后弹层 = await win.evaluate(() => {
      const m = document.getElementById('globalModal');
      return m ? (m.innerText || '').replace(/\s+/g, ' ').slice(0, 200) : null;
    });
    rec.after完成 = await readDb(app);
    step('⑤完成决策', {
      点击: rec.完成决策, 弹层: rec.完成后弹层,
      任务: rec.after完成.tasks.find(t => t.id === target.id),
      toasts: (await lib.readToasts(win)).slice(-3),
    });

    rec.结论 = {
      任务: rec.after完成.tasks.find(t => t.id === target.id),
      建议: rec.after完成.recs.map(r => ({ id: r.id, code: r.recommendation_code,
        决策: r.expert_decision_status, 驳回标签: r.rejection_tags_json })),
      反馈数: rec.after完成.feedbacks.n,
      当前页: await win.evaluate(() => {
        const p = document.querySelector('.page.active, [data-page].active');
        return p ? (p.id || p.getAttribute('data-page')) : null;
      }),
    };
    step('⑥结论', rec.结论);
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
