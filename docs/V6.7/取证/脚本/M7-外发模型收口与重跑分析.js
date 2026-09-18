/**
 * 外发模型收口 + 重新发起分析（全程界面）。
 *
 *  ① 系统设置 → 模型配置：把真实 provider 启用并设为默认，删掉占位模型；
 *  ② 任务中心：对已有预测的任务重跑分析（重试 → 直接重调），
 *     看外发这一段到底走到哪一步——**ML 预测早已落库，本次只验 LLM 段**。
 *
 * ⚠ 本脚本不读、不打印任何 API Key；provider 只回报 id/名称/端点/模型名/启用/默认与"有没有密钥"。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-outbound-provider-close.json');
const PLACEHOLDER_MATCH = /占位模型/;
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
    tasks: all('SELECT id,task_code,task_status,production_batch_id FROM analysis_tasks ORDER BY id'),
    predictions: all('SELECT task_id,model_version,computed_at FROM ml_prediction_results'),
    calls: all('SELECT task_id,call_status,substr(error_message,1,300) AS error_message,created_at'
      + ' FROM external_call_audits ORDER BY id DESC LIMIT 5'),
    recommendations: all('SELECT COUNT(*) AS n FROM recommendations')[0],
    audits: all("SELECT action_code,operator_name,substr(detail_json,1,260) AS detail,created_at FROM audit_logs"
      + " WHERE action_code LIKE 'MODEL_PROVIDER%' OR action_code LIKE '%DECISION%' OR action_code LIKE '%OUTBOUND%'"
      + ' ORDER BY id DESC LIMIT 6'),
  };
});

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 5; i += 1) {
    try { return await readDb(app); } catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}

/** provider 摘要——**绝不带出密钥明文**，只说有没有。 */
const providerSummary = win => win.evaluate(async () => {
  const r = await window.api.model.listProviders();
  const list = Array.isArray(r) ? r : ((r && r.data) || []);
  return list.map(p => ({
    id: p.id, name: p.name, vendor: p.vendor,
    endpoint: p.endpoint_url || p.api_base_url || null,
    model: p.model_name, enabled: !!p.enabled, is_default: !!p.is_default,
    // IPC 层按 V5.7 N1 剥离密钥，只回 `api_key_configured` 布尔——这里也只认它，
    // 脚本一侧同样看不到明文（`p.api_key` 在返回值里根本不存在）。
    hasKey: !!p.api_key_configured,
  }));
});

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
    rec.providersBefore = await providerSummary(win);
    step('库前态', { 任务: rec.before.tasks, 预测: rec.before.predictions, providers: rec.providersBefore });

    const real = rec.providersBefore.find(p => p.hasKey && !PLACEHOLDER_MATCH.test(String(p.name)));
    const placeholder = rec.providersBefore.find(p => PLACEHOLDER_MATCH.test(String(p.name)));
    if (!real) throw new Error('没有找到已填密钥的真实 provider——配置可能没保存');
    rec.realProviderId = real.id;

    // ── ① 模型配置：启用真实 provider、设为默认、删掉占位 ──────────────────────
    await lib.gotoSettings(win);
    await lib.settingsTab(win, '模型配置');
    await win.waitForTimeout(2500);
    await win.click(`[data-action="mc.selectProvider"][data-action-args='["${real.id}"]']`);
    await win.waitForSelector('#mpDetailEnabled', { timeout: 20000 });
    if (!real.enabled) {
      await win.check('#mpDetailEnabled');
      await win.waitForTimeout(3000);
    }
    const setDefaultBtn = await win.$(`[data-action="mc.setDefault"][data-action-args='["${real.id}"]']`);
    if (setDefaultBtn) {
      await setDefaultBtn.click();
      await win.waitForTimeout(2500);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(3000);
    }
    rec.providersAfterEnable = await providerSummary(win);
    step('①a 启用真实模型并设为默认', {
      provider: rec.providersAfterEnable.find(p => p.id === real.id),
      toasts: (await lib.readToasts(win)).slice(-3),
    });

    if (placeholder) {
      await win.click(`[data-action="mc.selectProvider"][data-action-args='["${placeholder.id}"]']`);
      await win.waitForTimeout(2000);
      await win.click(`[data-action="mc.deleteProvider"][data-action-args='["${placeholder.id}"]']`);
      await win.waitForSelector('[data-action="app.executeConfirm"]', { timeout: 20000 });
      await win.click('[data-action="app.executeConfirm"]');
      await win.waitForTimeout(4000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(3000);
    }
    rec.providersAfter = await providerSummary(win);
    rec.占位仍在 = rec.providersAfter.filter(p => PLACEHOLDER_MATCH.test(String(p.name))).map(p => p.id);
    step('①b 删除占位模型', {
      占位仍在: rec.占位仍在,
      启用中的: rec.providersAfter.filter(p => p.enabled),
      toasts: (await lib.readToasts(win)).slice(-3),
    });

    // ── ② 任务中心：对已有预测的任务重跑分析 ─────────────────────────────────
    const predictedTaskId = (rec.before.predictions[0] || {}).task_id;
    const target = rec.before.tasks.find(t => t.id === predictedTaskId) || rec.before.tasks.slice(-1)[0];
    if (!target) throw new Error('库里没有可重跑的分析任务');
    rec.taskId = target.id;

    await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(5000);
    const rowActions = await win.evaluate((taskCode) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(taskCode));
      return hit ? Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) : null;
    }, target.task_code);
    step('②a 任务行动作', { 任务: target, actions: rowActions });
    if (!rowActions || !rowActions.includes('task.retryCallModel')) {
      throw new Error('任务行上没有「重试」入口：' + JSON.stringify(rowActions));
    }

    await win.evaluate((taskCode) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(taskCode));
      hit.querySelector('[data-action="task.retryCallModel"]').click();
    }, target.task_code);
    await win.waitForSelector('[data-action="task.retryDirectConfirm"]', { timeout: 20000 });
    await win.click('[data-action="task.retryDirectConfirm"]');
    await win.waitForTimeout(4000);

    // 「直接重调」会走脱敏预览 → 选择外发方式 → 确认
    for (const action of ['task.confirmOutboundAndSend', 'task.executeSubmitTask']) {
      const btn = await win.$(`#globalModal [data-action="${action}"]`);
      if (btn) { await btn.click(); await win.waitForTimeout(4000); }
    }
    rec.sendCapability = await passCapability(win, lib.ADMIN.password);
    step('②b 已发起重调', { capability: rec.sendCapability, toasts: (await lib.readToasts(win)).slice(-3) });

    // ── ③ 等结果：外发审计落行或任务状态离开 calling_model ───────────────────
    rec.wait = [];
    for (let i = 0; i < 40; i += 1) {
      await win.waitForTimeout(5000);
      const probe = await dbFacts(app);
      const t = probe.tasks.find(x => x.id === target.id) || {};
      const call = probe.calls.find(c => c.task_id === target.id) || null;
      const modal = await win.evaluate(() => {
        const m = document.getElementById('globalModal');
        return m ? (m.innerText || '').slice(0, 500) : null;
      });
      rec.wait.push({ 秒: (i + 1) * 5, 状态: t.task_status, 外发: call && call.call_status, 建议数: probe.recommendations.n, 弹层: modal });
      save();
      if (call || (t.task_status && t.task_status !== 'calling_model')) break;
    }

    rec.after = await dbFacts(app);
    rec.结论 = {
      任务: rec.after.tasks.find(x => x.id === target.id),
      外发审计: rec.after.calls,
      建议数: rec.after.recommendations.n,
      预测仍在: rec.after.predictions,
      审计: rec.after.audits,
      toasts: (await lib.readToasts(win)).slice(-6),
    };
    step('③重跑结果', rec.结论);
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
