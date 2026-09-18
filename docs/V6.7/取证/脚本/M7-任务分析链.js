/**
 * M7 另一半 · 在装机态把**任务分析链**走一遍，拿产品自己产出的预测值 + 置信区间。
 *
 * 链路：授生产批次「执行」职责（建任务时要冻结权威证据快照）→ 数据接入·稳态样本
 *      → 识别稳态窗 → 「生成分析任务」→ 任务中心提交分析（ML 预测在外发之前就落库）
 *      → 读预测：值 + 区间，判据是**区间非退化**（下界 < 上界，且不是所有目标同一个数）。
 *
 * ⚠ 大模型没配也没关系：`external-model-call-service` 先做 ML 推理并落库，再走 provider 路由；
 *   LLM 段失败不会抹掉已保存的预测（`predict()` 内部 saveMLPrediction 在前）。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-task-prediction.json');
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
    tasks: all('SELECT id,task_code,task_name,task_status,process_code,production_batch_id,linked_batch_code'
      + ' FROM analysis_tasks ORDER BY id DESC LIMIT 3'),
    predictions: all("SELECT task_id,model_version,substr(prediction_json,1,4000) prediction_json,computed_at"
      + ' FROM ml_prediction_results ORDER BY rowid DESC LIMIT 2'),
    grants: all("SELECT business_duty,action,resource_type,resource_id FROM governance_acl_grants"
      + " WHERE revoked_at IS NULL AND resource_type='PRODUCTION_BATCH'"),
    batches: all("SELECT id,batch_no,status FROM production_batches WHERE process_code='fcc' LIMIT 8"),
  };
});

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 5; i += 1) {
    try { return await readDb(app); }
    catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}

async function passCapability(win, password) {
  const input = await win.$('#capabilityPasswordInput');
  if (!input) return 'not_required';
  await win.fill('#capabilityPasswordInput', password);
  await win.click('[data-action="app.capabilitySubmit"]');
  await win.waitForTimeout(2000);
  return 'submitted';
}

async function ensureNoModal(win) {
  await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
  await win.waitForFunction(() => !document.getElementById('globalModal'), null, { timeout: 15000 }).catch(() => {});
  await win.waitForTimeout(400);
}

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);
    rec.before = await dbFacts(app);
    step('库前态', { 任务数: rec.before.tasks.length, 预测数: rec.before.predictions.length,
      批次: rec.before.batches, 生产批次授权: rec.before.grants });

    // ── ① 授「生产批次 · 执行」职责（建任务要冻结权威证据快照）─────────────────
    if (rec.before.grants.length === 0) {
      await lib.gotoSettings(win);
      await lib.settingsTab(win, '用户管理');
      await win.waitForSelector('#settingsTabContent table tbody tr', { timeout: 30000 });
      const rowIndex = await win.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('#settingsTabContent table tbody tr'));
        return rows.findIndex(tr => (tr.querySelector('td') || {}).innerText.includes('李工'));
      });
      if (rowIndex < 0) throw new Error('用户列表里没有李工');
      await win.locator('#settingsTabContent table tbody tr').nth(rowIndex)
        .locator('[data-action="settings.manageDuties"]').click();
      await win.waitForSelector('#dutyGrantResourceType', { timeout: 20000 });
      rec.batchOptions = await win.evaluate(() => Array.from(document.querySelectorAll('#dutyGrantBatch option'))
        .map(o => ({ value: o.value, label: o.textContent.trim() })).filter(o => o.value));
      if (!rec.batchOptions.length) throw new Error('授权弹层里没有生产批次可选');
      for (const opt of rec.batchOptions) {
        await win.waitForSelector('#dutyGrantResourceType', { timeout: 20000 });
        await win.selectOption('#dutyGrantResourceType', 'PRODUCTION_BATCH');
        await win.waitForTimeout(400);
        await win.selectOption('#dutyGrantBatch', opt.value);
        await win.selectOption('#dutyGrantDuty', 'PROCESS_ENGINEER');
        await win.selectOption('#dutyGrantAction', 'EXECUTE');
        await win.click('[data-action="settings.doGrantDuty"]');
        await win.waitForTimeout(2200);
      }
      const afterGrant = await dbFacts(app);
      step('①授生产批次执行职责', { toasts: (await lib.readToasts(win)).slice(-2), grants: afterGrant.grants });
      await ensureNoModal(win);
    } else {
      step('①授生产批次执行职责', { 跳过: '已有授权', grants: rec.before.grants });
    }

    // ── ② 数据接入 → 稳态样本 → 识别稳态窗 → 生成分析任务 ─────────────────────
    await lib.gotoDataGateway(win);
    await win.waitForTimeout(1500);
    const advanced = await win.$('[data-action="dg.showAdvanced"]');
    if (advanced) { await advanced.click(); await win.waitForTimeout(1200); }
    await win.click(`[data-action="dg.switchTab"][data-action-args='["steady"]']`);
    await win.waitForSelector('#dgSteadyBatch', { timeout: 30000 });
    const batches = await win.evaluate(() => Array.from(document.querySelectorAll('#dgSteadyBatch option'))
      .map(o => ({ value: o.value, label: o.textContent.trim() })).filter(o => o.value));
    const dcsBatch = batches.find(o => /FCC-历史数据/.test(o.label)) || batches[0];
    if (!dcsBatch) throw new Error('稳态样本页没有可用回执');
    await win.selectOption('#dgSteadyBatch', dcsBatch.value);
    await win.waitForTimeout(1500);
    await win.click('[data-action="dg.detectWindows"]');
    await win.waitForTimeout(20000);
    const firstWin = await win.$('#dgWindowList input[type="checkbox"]');
    if (!firstWin) throw new Error('没有识别出可勾选的候选窗');
    await firstWin.check();
    await win.waitForTimeout(800);
    rec.beforeConfirm = await win.evaluate(() => {
      const btn = document.getElementById('dgConfirmTaskBtn');
      const boxes = Array.from(document.querySelectorAll('#dgWindowList input[type="checkbox"]'));
      return {
        按钮在: !!btn, 按钮可点: !!(btn && !btn.disabled),
        候选窗数: boxes.length, 已勾选: boxes.filter(b => b.checked).length,
        列表首行: (document.getElementById('dgWindowList') || {}).innerText.slice(0, 200),
      };
    });
    step('②a 点「生成分析任务」前', rec.beforeConfirm);
    await win.click('#dgConfirmTaskBtn');
    await win.waitForTimeout(2500);
    rec.confirmCapability = await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(8000);
    rec.afterConfirmToasts = await lib.readToasts(win);
    rec.afterConfirmModal = await win.evaluate(() => {
      const m = document.getElementById('globalModal');
      return m ? (m.innerText || '').slice(0, 300) : null;
    });
    step('②b 点完之后', { capability: rec.confirmCapability, toasts: rec.afterConfirmToasts.slice(-3), modal: rec.afterConfirmModal });
    const afterTask = await dbFacts(app);
    const task = afterTask.tasks.find(x => !rec.before.tasks.some(b => b.id === x.id)) || afterTask.tasks[0];
    if (!task) throw new Error('没有生成分析任务');
    rec.taskId = task.id;
    step('②生成分析任务', { toasts: (await lib.readToasts(win)).slice(-2), 任务: task });

    // ── ③ 任务中心：看这行任务给了哪些动作 ────────────────────────────────────
    await ensureNoModal(win);
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(3000);
    rec.taskRowActions = await win.evaluate((taskId) => {
      const rows = Array.from(document.querySelectorAll('tr,div.task-row,div.task-card'));
      const hit = rows.find(r => (r.innerText || '').includes('#' + taskId) || (r.getAttribute('data-task-id') === String(taskId)));
      const scope = hit || document;
      return Array.from(scope.querySelectorAll('[data-action]'))
        .map(b => b.getAttribute('data-action') + ' | ' + (b.getAttribute('data-action-args') || ''))
        .filter(x => x.indexOf('task.') === 0).slice(0, 25);
    }, rec.taskId);
    rec.taskStatus = task.task_status;
    step('③任务中心动作', { 状态: rec.taskStatus, actions: rec.taskRowActions });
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
