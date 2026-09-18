/**
 * 外发闭环：重新发起分析 → **在同一个会话里**过人工审批闸 → 看 LLM 段真实结局。
 *
 * 为什么必须一次跑完：`ai_routing_config.require_outbound_approval = 1` 时，
 * `external-model-call-service` 会**阻塞等待**审批写回；关掉应用，等待中的那次调用随之消失，
 * 待批行就成了没人认领的孤儿（重启后 Watchdog 还会把任务从 `calling_model` 回拨成 `analysis_failed`）。
 * 所以「发起」和「批准」必须在同一次运行里。
 *
 * ⚠ 批准这一步是**真的把脱敏后的数据包发往云端模型**，由负责人明确授权后执行（2026-09-18）。
 *   本脚本不读、不打印任何 API Key。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-outbound-approval-close.json');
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
    pending: all('SELECT id,task_id,approval_uuid,status,operator_approved,sent_at,substr(send_result,1,200) AS send_result,'
      + 'field_total_count,field_a_count,field_b_count,field_c_blocked_count,created_at'
      + ' FROM outbound_security_audits ORDER BY id DESC LIMIT 4'),
    calls: all('SELECT task_id,call_status,substr(error_message,1,300) AS error_message,created_at'
      + ' FROM external_call_audits ORDER BY id DESC LIMIT 4'),
    recommendations: all('SELECT COUNT(*) AS n FROM recommendations')[0],
    predictions: all('SELECT task_id,model_version,computed_at FROM ml_prediction_results'),
  };
});

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 5; i += 1) {
    try { return await readDb(app); } catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}

const SECOND = { username: 'zhanggong', password: 'CogniG2026Val', display: '张工' };

/** 切换登录账号——外发审批要求**审批人不得是发起人**（职责分离，队列页头一行就写着）。 */
async function switchUser(win, username, password) {
  await win.evaluate(() => {
    if (typeof window.closeModal === 'function') window.closeModal();
    const ov = document.getElementById('mcOverlay');
    if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
  });
  await win.click('#userBarTrigger');
  await win.waitForTimeout(900);
  await win.click('[data-action="app.logout"]');
  await win.waitForSelector('#authUsername', { state: 'visible', timeout: 30000 });
  await win.fill('#authUsername', username);
  await win.fill('#authPassword', password);
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const a = document.getElementById('authOverlay');
    return !a || getComputedStyle(a).display === 'none' || a.style.display === 'none';
  }, null, { timeout: 60000 });
  await lib.waitOverlaysGone(win);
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
    const maxPendingIdBefore = rec.before.pending.length ? Math.max(...rec.before.pending.map(r => r.id)) : 0;
    const target = rec.before.tasks.find(t => (rec.before.predictions[0] || {}).task_id === t.id)
      || rec.before.tasks.slice(-1)[0];
    if (!target) throw new Error('库里没有可重跑的分析任务');
    rec.taskId = target.id;
    step('库前态', { 任务: rec.before.tasks, 待批: rec.before.pending, 目标任务: target });

    // ── ①0 先等 ML 服务真的起来 ───────────────────────────────────────────────
    // ⚠ 冷启动后立刻发起分析必失败：`predict()` 第一步是**进程级**健康检查，
    //   侧车还在起（真机实测登录后 21 秒就发，直接拿到 ML_PREDICT_UNAVAILABLE），
    //   产品这一侧不等也不重试。取证脚本必须自己等，否则验的是"起得够不够快"。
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
    step('①0 等 ML 服务就绪', rec.mlWait);
    if (!rec.mlWait.healthy) throw new Error('ML 服务一直没起来，本轮不发起外发');

    // ── ① 任务中心：重试 → 直接重调 → 确认外发方式 ─────────────────────────────
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(5000);
    const rowActions = await win.evaluate((taskCode) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(taskCode));
      return hit ? Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) : null;
    }, target.task_code);
    step('①a 任务行动作', { actions: rowActions });
    const entry = (rowActions || []).find(a => /retryCallModel|openDesensPreview|startLocalAnalysis/.test(a));
    if (!entry) throw new Error('任务行上没有可发起分析的入口（任务多半停在 calling_model：'
      + '上一次的调用随应用关闭成了孤儿，Watchdog 只在启动时按 ≥10 分钟阈值回拨）：' + JSON.stringify(rowActions));
    await win.evaluate((args) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(args.taskCode));
      hit.querySelector('[data-action="' + args.action + '"]').click();
    }, { action: entry, taskCode: target.task_code });
    await win.waitForTimeout(4000);

    // 「重试」先问重调方式；随后是脱敏预览 → 选择外发方式。
    for (const action of ['task.retryDirectConfirm', 'task.confirmOutboundAndSend', 'task.executeSubmitTask']) {
      const btn = await win.$(`#globalModal [data-action="${action}"]`);
      if (btn) { await btn.click(); await win.waitForTimeout(4500); }
    }
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(6000);
    step('①b 已发起外发', { toasts: (await lib.readToasts(win)).slice(-3) });

    // ── ② 等新的待批行出现 ────────────────────────────────────────────────────
    let approval = null;
    for (let i = 0; i < 24 && !approval; i += 1) {
      const probe = await dbFacts(app);
      approval = probe.pending.find(r => r.id > maxPendingIdBefore && r.status === 'pending') || null;
      if (!approval) await win.waitForTimeout(5000);
    }
    if (!approval) throw new Error('没有出现新的外发待批记录，外发链路没走到审批闸');
    rec.approval = approval;
    step('②新的外发待批', { 待批: approval });

    // ── ③ 混合推理策略 → 外发待批队列 → 批准 ──────────────────────────────────
    // ⚠ `calling_model` 期间任务中心会挂一个全屏「模型调用中」遮罩（#mcOverlay），
    //   它会把设置入口和密码门整个盖住，点击一律超时。它只是进度提示，先摘掉再走。
    await win.evaluate(() => {
      if (typeof window.closeModal === 'function') window.closeModal();
      const ov = document.getElementById('mcOverlay');
      if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
    });
    await win.waitForTimeout(1000);
    // ⚠ 队列页头一行就写着「审批人不得是发起人」。发起人是李工，必须换成张工来批。
    await switchUser(win, SECOND.username, SECOND.password);
    await lib.captureToasts(win);
    await lib.gotoSettings(win, SECOND.password);
    await lib.settingsTab(win, '混合推理策略');
    await win.waitForTimeout(4000);
    await win.waitForSelector(`[data-action="outbound.approvePending"][data-action-args='["${approval.approval_uuid}"]']`,
      { timeout: 30000 });
    rec.queueText = await win.evaluate(() => {
      const el = document.getElementById('outboundApprovalCardBody');
      return el ? (el.innerText || '').slice(0, 900) : null;
    });
    step('③a 外发待批队列', { 队列文本: rec.queueText });
    await win.click(`[data-action="outbound.approvePending"][data-action-args='["${approval.approval_uuid}"]']`);
    await win.waitForSelector('[data-action="app.executeConfirm"]', { timeout: 20000 });
    await win.click('[data-action="app.executeConfirm"]');
    await win.waitForTimeout(4000);
    await passCapability(win, SECOND.password);
    await win.waitForTimeout(3000);
    const approvedRow = (await dbFacts(app)).pending.find(r => r.id === approval.id) || {};
    step('③b 已批准', {
      toasts: (await lib.readToasts(win)).slice(-4),
      待批状态: approvedRow.status, operator_approved: approvedRow.operator_approved,
      页面: await win.evaluate(() => {
        const el = document.getElementById('outboundApprovalCardBody');
        return el ? (el.innerText || '').slice(0, 500) : null;
      }),
    });
    if (approvedRow.status === 'pending') {
      throw new Error('点了批准但状态仍是 pending——审批没生效：' + JSON.stringify(approvedRow));
    }

    // ── ④ 等 LLM 段真实结局 ───────────────────────────────────────────────────
    rec.wait = [];
    // 推理型模型（deepseek-v4-pro）在这种 17 字段的业务包上要想好几分钟：
    // 单题探针实测 105 秒，业务包更重。上限给到 15 分钟，宁可等也别把在途请求掐了。
    for (let i = 0; i < 180; i += 1) {
      await win.waitForTimeout(5000);
      const probe = await dbFacts(app);
      const t = probe.tasks.find(x => x.id === target.id) || {};
      const call = probe.calls.find(c => c.task_id === target.id) || null;
      const pend = probe.pending.find(r => r.id === approval.id) || {};
      rec.wait.push({ 秒: (i + 1) * 5, 状态: t.task_status, 待批状态: pend.status,
        已发出: pend.sent_at, 外发: call && call.call_status, 建议数: probe.recommendations.n });
      save();
      // ⚠ 判据不能是"外发审计出现了"——它一落行就是 `sending`（在途）。
      //   在 `sending` 时收工等于自己把在途请求掐了（上一轮就这么白跑了一次）。
      //   要等它变成终态，或任务离开 calling_model。
      if (call && call.call_status && call.call_status !== 'sending') break;
      if (t.task_status && !['calling_model'].includes(t.task_status)) break;
    }

    rec.after = await dbFacts(app);
    rec.结论 = {
      任务: rec.after.tasks.find(x => x.id === target.id),
      外发审计: rec.after.calls,
      待批: rec.after.pending.find(r => r.id === approval.id),
      建议数: rec.after.recommendations.n,
      预测: rec.after.predictions,
      toasts: (await lib.readToasts(win)).slice(-6),
    };
    step('④外发结局', rec.结论);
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
