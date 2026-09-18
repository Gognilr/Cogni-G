/**
 * M7 拒答提示复验（J52 装机复验）：同一条必然拒答的链路，看**界面上那句话**变了没有。
 *
 * 修复前（2026-09-18 实测，FCC-2026-0601）：
 *   [ML_PREDICT_UNAVAILABLE] ML 预测不可用：H5 自适应不确定性拒答：…
 *   排查思路：① 确认「模型配置中心」已配置并启用大模型 ② 提示词模板 ③ API Key 与余额 ④ 外发记录
 *   —— 四条没有一条与真因有关（真因在 ML 段：应用域/特征）。
 *
 * 修复后应当：原因码是 ML_UQ_ABSTAIN，指引指向 ML 段（模型治理 / 补域内批次），
 * 并带出侧车自己给的 supplement_evidence，而不是让人去查 API Key。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-abstain-guidance-recheck.json');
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
    tasks: all('SELECT id,task_code,task_status,is_archived FROM analysis_tasks ORDER BY id'),
    audits: all("SELECT action_code,substr(detail_json,1,400) AS detail,created_at FROM audit_logs"
      + " WHERE action_code='DECISION_EVIDENCE_BLOCKED' ORDER BY id DESC LIMIT 2"),
  };
});

async function passCapability(win, password) {
  const input = await win.$('#capabilityPasswordInput');
  if (!input) return 'not_required';
  await win.fill('#capabilityPasswordInput', password);
  await win.click('[data-action="app.capabilitySubmit"]');
  await win.waitForTimeout(2500);
  return 'submitted';
}

const clickRow = (win, taskCode, action) => win.evaluate((args) => {
  const rows = Array.from(document.querySelectorAll('tbody tr'));
  const hit = rows.find(r => (r.innerText || '').includes(args.taskCode));
  let btn = hit && hit.querySelector('[data-action="' + args.action + '"]');
  if (!btn && hit) {
    const menu = hit.querySelector('[data-action="task.toggleMenu"]');
    if (menu) menu.click();
    btn = hit.querySelector('[data-action="' + args.action + '"]');
  }
  if (!btn) throw new Error('任务行里找不到 ' + args.action);
  btn.click();
}, { taskCode, action });

const rowActions = (win, taskCode) => win.evaluate((code) => {
  const rows = Array.from(document.querySelectorAll('tbody tr'));
  const hit = rows.find(r => (r.innerText || '').includes(code));
  return hit ? Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) : null;
}, taskCode);

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);

    rec.before = await readDb(app);
    const target = rec.before.tasks.find(t => !t.is_archived && t.task_status === 'analysis_failed');
    if (!target) throw new Error('没有停在 analysis_failed 的活跃任务：' + JSON.stringify(rec.before.tasks));
    step('库前态', { 目标任务: target });

    // 等 ML 就绪，否则拿到的是 ML_PREDICT_UNAVAILABLE（真·不可用），验不到拒答那条路
    rec.mlWait = await app.evaluate(async (_electron, processCode) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const bridge = req(p.join(ap, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;
      const t0 = Date.now();
      let healthy = false;
      for (let i = 0; i < 60 && !healthy; i += 1) {
        try { healthy = await bridge.isHealthy(); } catch (e) { healthy = false; }
        if (!healthy) await new Promise(r => setTimeout(r, 3000));
      }
      let engineReady = false;
      if (healthy) {
        try { await bridge.awaitProcessEngineReady(processCode, 180000); engineReady = true; }
        catch (e) { engineReady = String((e && e.message) || e); }
      }
      return { healthy, engineReady, 等待秒: Math.round((Date.now() - t0) / 1000) };
    }, 'fcc');
    step('①等 ML 就绪', rec.mlWait);

    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(5000);
    await clickRow(win, target.task_code, 'task.retryCallModel');
    await win.waitForTimeout(3500);
    await win.click('#globalModal [data-action="task.resetToReviewConfirm"]');
    await win.waitForTimeout(7000);

    const actions = await rowActions(win, target.task_code);
    const entry = (actions || []).find(a => /openDesensPreview|startLocalAnalysis/.test(a));
    if (!entry) throw new Error('重新审核后没有发起入口：' + JSON.stringify(actions));
    await clickRow(win, target.task_code, entry);
    await win.waitForSelector('#globalModal', { timeout: 30000 }).catch(() => {});
    await win.waitForTimeout(9000);
    for (const action of ['task.confirmOutboundAndSend', 'task.executeSubmitTask']) {
      const btn = await win.$('#globalModal [data-action="' + action + '"]');
      if (btn) { await btn.click(); await win.waitForTimeout(5000); }
    }
    await passCapability(win, lib.ADMIN.password);
    step('②已发起', { toasts: (await lib.readToasts(win)).slice(-2) });

    // ── 等失败弹层出现，把**用户看到的原话**抓下来 ──────────────────────────
    rec.失败弹层 = null;
    for (let i = 0; i < 60; i += 1) {
      await win.waitForTimeout(5000);
      const m = await win.evaluate(() => {
        const el = document.getElementById('globalModal');
        if (!el) return null;
        const text = (el.innerText || '').replace(/\s+/g, ' ');
        return /ML|拒答|失败|阻断/.test(text) ? text.slice(0, 1200) : null;
      });
      if (m) { rec.失败弹层 = m; break; }
      const probe = await readDb(app);
      const t = probe.tasks.find(x => x.id === target.id) || {};
      if (t.task_status === 'analysis_failed') {
        // 弹层可能已被关掉，仍要把审计里的原因码取回来
        rec.失败弹层 = rec.失败弹层 || '(弹层未捕获)';
        break;
      }
    }
    rec.after = await readDb(app);
    rec.结论 = {
      任务: rec.after.tasks.find(t => t.id === target.id),
      失败弹层原话: rec.失败弹层,
      最近阻断审计: rec.after.audits,
      指向APIKey: /API Key|余额/.test(String(rec.失败弹层 || '')),
      指向ML段: /模型治理|域内批次|拒答|观察窗/.test(String(rec.失败弹层 || '')),
      toasts: (await lib.readToasts(win)).slice(-3),
    };
    step('③拒答提示复验', rec.结论);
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
