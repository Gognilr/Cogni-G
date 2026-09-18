/**
 * M7 第二批次全链回归：用 `FCC-2026-0601` 把整条链再走一遍，验证它不是只在一条数据上通。
 *
 * ⚠ 先要绕开一个死结（2026-09-18 实测照出）：
 *   该批次上的旧任务 `AT-20260918-4ABEED0F` 建于窗口特征口径升级（v97）之前，
 *   四张任务值表的 `fluctuation_value` 全是 NULL（原料 7/7、产品 9/9、中间产物 3/3 全缺），
 *   ML 必然判特征缺失而拒答——那次迁移只加列不回填存量，是既定决策，重试不会变好。
 *   而建任务对同一批次是**去重**的（`WHERE production_batch_id=? AND task_type=? AND task_source=?
 *   AND evidence_status='batch_confirmed' AND (is_archived IS NULL OR is_archived=0)`），
 *   直接再建只会拿回那个旧任务。
 *   去重条件里有 `is_archived`，所以正当出路是**把旧任务移入回收站**（软归档，数据完整保留），
 *   不必去碰「彻底删除」那个已记账的缺陷。
 *
 * 本轮判据：
 *   ① 软归档后，同一批次能建出**新**任务；
 *   ② 新任务的四层窗统计标准差**一个都不缺**（旧任务全缺，形成同库前后对照）；
 *   ③ ML 预测落库、外发过审批闸、DeepSeek 产出建议。
 *
 * 必须一次跑完：关掉应用会让在途的 LLM 调用变孤儿（Watchdog 只在下次启动时按 ≥10 分钟回拨）。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-second-batch-regression.json');
const TARGET_BATCH_NO = process.env.TARGET_BATCH_NO || 'FCC-2026-0601';
const RECEIPT_ID = Number(process.env.RECEIPT_ID || 1);
const rec = { startedAt: new Date().toISOString(), 目标批次: TARGET_BATCH_NO, pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const readDb = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const stdCoverage = (taskId) => {
    const out = {};
    for (const [table, label] of [
      ['task_raw_material_metric_values', '原料'],
      ['task_product_result_values', '产品'],
      ['task_stage_result_values', '中间产物'],
    ]) {
      try {
        const r = db.prepare('SELECT COUNT(*) AS n, SUM(CASE WHEN fluctuation_value IS NULL THEN 1 ELSE 0 END)'
          + ' AS missing FROM ' + table + ' WHERE task_id=?').get(taskId);
        out[label] = { 行: r.n, 缺std: r.missing };
      } catch (e) { out[label] = { 错: String(e && e.message || e).slice(0, 60) }; }
    }
    return out;
  };
  const tasks = all('SELECT t.id,t.task_code,t.task_status,t.is_archived,t.production_batch_id,b.batch_no'
    + ' FROM analysis_tasks t LEFT JOIN production_batches b ON b.id=t.production_batch_id ORDER BY t.id');
  return {
    tasks,
    windowStd: Object.fromEntries(tasks.map(t => [t.id, stdCoverage(t.id)])),
    batches: all("SELECT id,batch_no,status FROM production_batches WHERE status='confirmed'"),
    predictions: all('SELECT task_id,model_version,COUNT(*) AS n FROM ml_prediction_results GROUP BY task_id,model_version'),
    recs: all('SELECT task_id,COUNT(*) AS n FROM recommendations GROUP BY task_id'),
    pending: all('SELECT id,task_id,approval_uuid,status,operator_approved,sent_at,field_total_count'
      + ' FROM outbound_security_audits ORDER BY id'),
    calls: all('SELECT task_id,call_status,substr(error_message,1,240) AS error_message,http_status,'
      + 'duration_ms,created_at FROM external_call_audits ORDER BY id DESC LIMIT 5'),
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

const rowActions = (win, taskCode) => win.evaluate((code) => {
  const rows = Array.from(document.querySelectorAll('tbody tr'));
  const hit = rows.find(r => (r.innerText || '').includes(code));
  return hit ? Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) : null;
}, taskCode);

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

const modalInfo = win => win.evaluate(() => {
  const m = document.getElementById('globalModal');
  if (!m) return null;
  return {
    文本: (m.innerText || '').replace(/\s+/g, ' ').slice(0, 600),
    动作: Array.from(m.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
  };
});

/** 打开批次组装面板——传送带会自动展开"第一个未完成步骤"，认批次列表槽才作数。 */
async function openBatchAssemblyPanel(win) {
  await win.waitForSelector('[data-action="ps.toggleStep"]', { timeout: 30000 });
  for (let i = 0; i < 3; i += 1) {
    const filled = await win.evaluate(() => !!document.querySelector('[data-ps-batch-list-slot]'));
    if (filled) return;
    await win.click('[data-action="ps.toggleStep"][data-action-args=\'["batch_assembly"]\']');
    await win.waitForTimeout(5000);
  }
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
    const batch = rec.before.batches.find(b => b.batch_no === TARGET_BATCH_NO);
    if (!batch) throw new Error('没有已确认的批次 ' + TARGET_BATCH_NO);
    const stale = rec.before.tasks.find(t => t.batch_no === TARGET_BATCH_NO && !t.is_archived);
    rec.batchId = batch.id;
    step('库前态', {
      批次: batch, 旧任务: stale || null,
      旧任务窗统计: stale ? rec.before.windowStd[stale.id] : null,
      全部任务: rec.before.tasks,
    });

    // ── ①0 等 ML 就绪 ───────────────────────────────────────────────────────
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
    if (!rec.mlWait.healthy) throw new Error('ML 服务一直没起来，本轮不发起分析');

    // ── ① 把旧任务移入回收站，解开建任务去重 ────────────────────────────────
    if (stale) {
      await lib.gotoPage(win, 'page-task-center');
      await win.waitForTimeout(5000);
      await clickRow(win, stale.task_code, 'task.menuSoftArchive');
      await win.waitForTimeout(3000);
      // ⚠ 确认按钮的 action 是各自命名的（这里是 task.doSoftArchive），不是统一的
      //   app.executeConfirm——写死一个名字会在弹层里点空，且一点提示都没有。
      rec.归档弹层 = await modalInfo(win);
      const okAction = ((rec.归档弹层 && rec.归档弹层.动作) || [])
        .find(a => /doSoftArchive|executeConfirm|confirmArchive/i.test(a));
      if (!okAction) throw new Error('移入回收站的确认弹层里找不到确认入口：'
        + JSON.stringify(rec.归档弹层));
      await win.click('#globalModal [data-action="' + okAction + '"]');
      await win.waitForTimeout(4000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(3000);
      const after = await dbFacts(app);
      rec.归档后旧任务 = after.tasks.find(t => t.id === stale.id);
      step('①a 旧任务移入回收站', {
        旧任务: rec.归档后旧任务, 归档弹层: rec.归档弹层,
        toasts: (await lib.readToasts(win)).slice(-3),
      });
      if (!rec.归档后旧任务 || !rec.归档后旧任务.is_archived) {
        throw new Error('旧任务没有真的进回收站，建任务会继续被去重挡回：'
          + JSON.stringify(rec.归档后旧任务));
      }
    }

    // ── ② 用同一批次建新任务 ────────────────────────────────────────────────
    // ⚠ 上一步的确认弹层/遮罩不关掉，左侧导航就点不动（Playwright 会卡在
    //   "waiting for element to be visible, enabled" 直到超时，报的是导航失败，看不出真因）。
    await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
    await lib.waitOverlaysGone(win);
    await win.waitForTimeout(1500);
    await lib.gotoDataGateway(win);
    await win.waitForTimeout(2000);
    await win.evaluate(() => { if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline'); });
    await win.waitForTimeout(2500);
    await win.evaluate(() => { if (typeof window.dgPipelineSwitchView === 'function') window.dgPipelineSwitchView('pipeline'); });
    await win.waitForTimeout(3500);
    await win.evaluate((rid) => { if (typeof window.dgSwitchReceipt === 'function') return window.dgSwitchReceipt(rid); }, RECEIPT_ID);
    await win.waitForTimeout(4000);
    await openBatchAssemblyPanel(win);

    const composerSel = '[data-action="ps.openTaskComposer"][data-action-args=\'["' + batch.id + '"]\']';
    rec.建任务入口 = await win.evaluate((sel) => {
      const btn = document.querySelector(sel);
      return {
        找到: !!btn,
        本页所有创建入口: Array.from(document.querySelectorAll('[data-action="ps.openTaskComposer"]'))
          .map(b => b.getAttribute('data-action-args')),
      };
    }, composerSel);
    step('②a 建任务入口', rec.建任务入口);
    if (!rec.建任务入口.找到) throw new Error('批次 ' + TARGET_BATCH_NO + ' 上没有「创建分析任务」入口');
    await win.click(composerSel);
    await win.waitForTimeout(6000);

    rec.composer = await win.evaluate(() => {
      const opts = (id) => Array.from(document.querySelectorAll('#' + id + ' option')).map(o => ({ v: o.value, l: o.textContent.trim() }));
      return {
        责任人选项: opts('blTaskResponsible'),
        执行人选项: opts('blTaskExecutor'),
        默认任务名: (document.getElementById('blTaskName') || {}).value || null,
        有提交钮: !!document.querySelector('[data-action="bl.submitTask"]'),
      };
    });
    step('②b 建任务编排器', rec.composer);
    const pick = (list) => (list.find(o => o.v && /李工/.test(o.l)) || list.find(o => o.v) || {}).v;
    const responsible = pick(rec.composer.责任人选项 || []);
    const executor = pick(rec.composer.执行人选项 || []);
    if (!responsible || !executor) throw new Error('可分派人员下拉为空');
    await win.selectOption('#blTaskResponsible', responsible);
    await win.selectOption('#blTaskExecutor', executor);
    await win.click('[data-action="bl.submitTask"]');
    await win.waitForTimeout(3000);
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(9000);

    const afterCreate = await dbFacts(app);
    let fresh = afterCreate.tasks.find(t => t.batch_no === TARGET_BATCH_NO && !t.is_archived);
    if (!fresh) throw new Error('没建出新任务：' + JSON.stringify(afterCreate.tasks));
    if (stale && fresh.id === stale.id) {
      throw new Error('拿回的还是旧任务（去重没被软归档解开）：' + JSON.stringify(fresh));
    }
    rec.newTask = fresh;
    rec.新任务窗统计 = afterCreate.windowStd[fresh.id];
    step('②c 新任务已建', {
      新任务: fresh,
      新任务窗统计: rec.新任务窗统计,
      旧任务窗统计: stale ? afterCreate.windowStd[stale.id] : null,
      toasts: (await lib.readToasts(win)).slice(-3),
    });
    const missTotal = Object.values(rec.新任务窗统计 || {})
      .reduce((a, v) => a + (typeof v.缺std === 'number' ? v.缺std : 0), 0);
    if (missTotal > 0) {
      throw new Error('新任务的窗口标准差仍有缺失，J49 在这条批次上没生效：'
        + JSON.stringify(rec.新任务窗统计));
    }

    // ── ③ 脱敏预览 → 确认外发 ───────────────────────────────────────────────
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(5000);
    rec.新任务行动作 = await rowActions(win, fresh.task_code);
    step('③a 新任务行动作', { actions: rec.新任务行动作, 状态: fresh.task_status });

    // 新建的任务是 draft，要先在数据录入页「提交审核」才到 ready_for_review。
    if (fresh.task_status === 'draft') {
      const editorSel = '[data-action="task.openDataEditor"][data-action-args="[' + fresh.id + ']"]';
      await win.click(editorSel);
      await win.waitForTimeout(9000);
      rec.录入页 = await win.evaluate(() => ({
        有提交审核: !!document.querySelector('[data-action="tde.submitTaskForReview"]'),
        文本前400: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
      }));
      step('③b 数据录入页', rec.录入页);
      if (!rec.录入页.有提交审核) throw new Error('数据录入页没有「提交审核」入口（必填项可能未齐全）');
      await win.click('[data-action="tde.submitTaskForReview"]');
      await win.waitForTimeout(3000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(6000);
      // ⚠ 别在这里"看到弹层就点主按钮"：录入页自带「从工艺图谱导入」抽屉，
      //   盲点会把它打开，整页随后被 inert 挡住。提交审核本身没有二次确认。
      await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
      await win.waitForFunction(() => !document.getElementById('globalModal'), null, { timeout: 15000 }).catch(() => {});
      await win.waitForTimeout(4000);
      const afterReview = await dbFacts(app);
      fresh = afterReview.tasks.find(t => t.id === fresh.id) || fresh;
      step('③c 提交审核后', { 任务: fresh, toasts: (await lib.readToasts(win)).slice(-3) });
      await lib.gotoPage(win, 'page-task-center');
      await win.waitForTimeout(5000);
      rec.新任务行动作 = await rowActions(win, fresh.task_code);
      step('③d 提交审核后的行动作', { actions: rec.新任务行动作, 状态: fresh.task_status });
    }

    const entry = (rec.新任务行动作 || []).find(a => /openDesensPreview|startLocalAnalysis/.test(a));
    if (!entry) throw new Error('新任务行上没有发起分析入口：' + JSON.stringify(rec.新任务行动作));
    await clickRow(win, fresh.task_code, entry);
    await win.waitForSelector('#globalModal', { timeout: 30000 }).catch(() => {});
    await win.waitForTimeout(9000);
    rec.脱敏弹层 = await modalInfo(win);
    step('③b 脱敏预览', { 文本前300: (rec.脱敏弹层 && rec.脱敏弹层.文本 || '').slice(0, 300),
      动作: rec.脱敏弹层 && rec.脱敏弹层.动作 });

    for (const action of ['task.confirmOutboundAndSend', 'task.executeSubmitTask']) {
      const btn = await win.$('#globalModal [data-action="' + action + '"]');
      if (btn) { await btn.click(); await win.waitForTimeout(5000); }
    }
    rec.发送弹层 = await modalInfo(win);
    if (rec.发送弹层 && rec.发送弹层.动作.length) {
      const go = rec.发送弹层.动作.find(a => /confirmOutboundAndSend|executeSubmitTask|sendToModel|callModel/i.test(a));
      if (go) { await win.click('#globalModal [data-action="' + go + '"]'); await win.waitForTimeout(5000); }
    }
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(8000);
    const afterSend = await dbFacts(app);
    step('③c 已发起', {
      发送弹层: rec.发送弹层,
      任务: afterSend.tasks.find(t => t.id === fresh.id),
      本任务预测: afterSend.predictions.filter(p => p.task_id === fresh.id),
      toasts: (await lib.readToasts(win)).slice(-3),
    });

    // ── ④ 等待批 → 张工批准 ─────────────────────────────────────────────────
    let approval = null;
    for (let i = 0; i < 30 && !approval; i += 1) {
      const probe = await dbFacts(app);
      approval = probe.pending.find(r => r.id > maxPendingIdBefore && r.status === 'pending') || null;
      if (!approval) await win.waitForTimeout(5000);
    }
    if (!approval) throw new Error('没有出现新的外发待批记录，外发链路没走到审批闸');
    rec.approval = approval;
    step('④a 新的外发待批', { 待批: approval });

    await win.evaluate(() => {
      if (typeof window.closeModal === 'function') window.closeModal();
      const ov = document.getElementById('mcOverlay');
      if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
    });
    await win.waitForTimeout(1000);
    await switchUser(win, SECOND.username, SECOND.password);
    await lib.captureToasts(win);
    await lib.gotoSettings(win, SECOND.password);
    await lib.settingsTab(win, '混合推理策略');
    await win.waitForTimeout(4000);
    const approveSel = '[data-action="outbound.approvePending"][data-action-args=\'["' + approval.approval_uuid + '"]\']';
    await win.waitForSelector(approveSel, { timeout: 30000 });
    await win.click(approveSel);
    await win.waitForSelector('[data-action="app.executeConfirm"]', { timeout: 20000 });
    await win.click('[data-action="app.executeConfirm"]');
    await win.waitForTimeout(4000);
    await passCapability(win, SECOND.password);
    await win.waitForTimeout(3000);
    const approvedRow = (await dbFacts(app)).pending.find(r => r.id === approval.id) || {};
    step('④b 已批准', { 待批状态: approvedRow.status, operator_approved: approvedRow.operator_approved,
      toasts: (await lib.readToasts(win)).slice(-3) });
    if (approvedRow.status === 'pending') {
      throw new Error('点了批准但状态仍是 pending——审批没生效：' + JSON.stringify(approvedRow));
    }

    // ── ⑤ 等 LLM 终态 ───────────────────────────────────────────────────────
    rec.wait = [];
    for (let i = 0; i < 180; i += 1) {
      await win.waitForTimeout(5000);
      const probe = await dbFacts(app);
      const t = probe.tasks.find(x => x.id === fresh.id) || {};
      const call = probe.calls.find(c => c.task_id === fresh.id) || null;
      const n = (probe.recs.find(r => r.task_id === fresh.id) || {}).n || 0;
      rec.wait.push({ 秒: (i + 1) * 5, 状态: t.task_status, 外发: call && call.call_status, 建议数: n });
      save();
      if (call && call.call_status && call.call_status !== 'sending') break;
      if (t.task_status && !['calling_model'].includes(t.task_status)) break;
    }

    rec.after = await dbFacts(app);
    rec.结论 = {
      新任务: rec.after.tasks.find(x => x.id === fresh.id),
      新任务窗统计: rec.after.windowStd[fresh.id],
      旧任务窗统计: stale ? rec.after.windowStd[stale.id] : null,
      预测: rec.after.predictions.filter(p => p.task_id === fresh.id),
      建议数: (rec.after.recs.find(r => r.task_id === fresh.id) || {}).n || 0,
      外发审计: rec.after.calls.filter(c => c.task_id === fresh.id),
    };
    step('⑤外发结局', rec.结论);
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
