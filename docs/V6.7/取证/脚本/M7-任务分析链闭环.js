/**
 * 判据 2：用已确认的生产批次建分析任务 → 提交分析 → 拿**产品自己产出的预测值 + 置信区间**。
 *
 * 链路（全程界面）：
 *   数据接入 → 导入流水线 → 流水线状态 → 批次组装 → 已确认批次「创建分析任务」
 *   → 选责任人/执行人 → 确认创建任务
 *   → 任务中心 →（草稿）录入数据 → 提交审核 →（待审）发起分析
 *   → 读 `ml_prediction_results`，判据是**区间非退化**：下界 < 上界，且不是所有目标同一个数。
 *
 * ⚠ 大模型没配也拿得到：`external-model-call-service` 先 `mlBridgeService.predict()`
 *   并落库（`saveMLPrediction` 在 provider 路由之前），LLM 段失败不会抹掉已保存的预测。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-task-prediction-close.json');
const RECEIPT_ID = Number(process.env.RECEIPT_ID || 1);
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
    tasks: all('SELECT id,task_code,task_name,task_status,process_code,production_batch_id,evidence_status,'
      + 'data_quality_grade,responsible_user_id,executor_user_id,runtime_mode FROM analysis_tasks ORDER BY id DESC LIMIT 5'),
    predictions: all('SELECT task_id,model_version,computed_at,length(prediction_json) AS len,'
      + 'substr(prediction_json,1,60000) AS prediction_json FROM ml_prediction_results ORDER BY rowid DESC LIMIT 2'),
    calls: all('SELECT task_id,call_status,error_message,created_at FROM external_call_audits ORDER BY id DESC LIMIT 4'),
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


/**
 * 打开「批次组装」面板。
 * ⚠ `ps.toggleStep` 是**开关**：面板可能已被自动展开到这一步，再点一次就关上了。
 *   所以点完要看 psPanelHost 有没有内容，空了就再点一次。
 */
async function openBatchAssemblyPanel(win) {
  await win.waitForSelector('[data-action="ps.toggleStep"]', { timeout: 30000 });
  for (let i = 0; i < 3; i += 1) {
    // 判据要认**这一步**的面板：传送带会自动展开"第一个未完成步骤"，
    // 只看 psPanelHost 非空会把别的步骤当成已打开。批次列表槽只在批次组装面板里出现。
    const filled = await win.evaluate(() => !!document.querySelector('[data-ps-batch-list-slot]'));
    if (filled) return;
    await win.click("[data-action=\"ps.toggleStep\"][data-action-args='[\"batch_assembly\"]']");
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
    step('库前态', { 任务数: rec.before.tasks.length, 预测数: rec.before.predictions.length });

    // ── ① 数据接入 → 流水线状态 → 批次组装 → 已确认批次建任务 ──────────────────
    await lib.gotoDataGateway(win);
    await win.waitForTimeout(2000);
    await win.evaluate(() => { if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline'); });
    await win.waitForTimeout(2500);
    await win.evaluate(() => { if (typeof window.dgPipelineSwitchView === 'function') window.dgPipelineSwitchView('pipeline'); });
    await win.waitForTimeout(3500);
    await win.waitForSelector('[data-action="ps.toggleStep"]', { timeout: 30000 });
    await win.evaluate((rid) => { if (typeof window.dgSwitchReceipt === 'function') return window.dgSwitchReceipt(rid); }, RECEIPT_ID);
    await win.waitForTimeout(4000);
    await openBatchAssemblyPanel(win);
    const composerBtn = await win.$('[data-action="ps.openTaskComposer"]');
    if (!composerBtn) throw new Error('已确认批次上没有「创建分析任务」入口');
    await composerBtn.click();
    await win.waitForTimeout(6000);
    rec.composer = await win.evaluate(() => {
      const opts = (id) => Array.from(document.querySelectorAll('#' + id + ' option')).map(o => ({ v: o.value, l: o.textContent.trim() }));
      const btn = document.querySelector('[data-action="bl.submitTask"]');
      const panel = btn && btn.closest('.data-panel');
      return {
        责任人选项: opts('blTaskResponsible'),
        执行人选项: opts('blTaskExecutor'),
        默认任务名: (document.getElementById('blTaskName') || {}).value || null,
        摘要文本: panel ? (panel.innerText || '').slice(0, 900) : null,
        批次列表槽: (function () { const el = document.getElementById('psBatchListSlot'); return el ? (el.innerText || '').slice(0, 1600) : null; })(),
        面板全文: (function () { const el = document.getElementById('psPanelHost'); return el ? (el.innerText || '').slice(0, 2000) : null; })(),
      };
    });
    step('①建任务编排器', rec.composer);
    const pickUser = (list) => (list.find(o => o.v && /李工/.test(o.l)) || list.find(o => o.v) || {}).v;
    const responsible = pickUser(rec.composer.责任人选项 || []);
    const executor = pickUser(rec.composer.执行人选项 || []);
    if (!responsible || !executor) throw new Error('可分派人员下拉为空');
    await win.selectOption('#blTaskResponsible', responsible);
    await win.selectOption('#blTaskExecutor', executor);
    await win.click('[data-action="bl.submitTask"]');
    await win.waitForTimeout(3000);
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(8000);
    let facts = await dbFacts(app);
    // 同一生产批次的任务是**幂等**的：重跑时服务返回既有任务而不是再建一个，
    // 所以这里按"绑定到该已确认批次"取，不按"库里多出来的那一条"取。
    const confirmedBatchId = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const row = db.prepare("SELECT id FROM production_batches WHERE status='confirmed' ORDER BY locked_at LIMIT 1").get();
      return row && row.id;
    });
    // 复验第二个批次时用 TARGET_BATCH_ID 指定，避免总是落到最早确认的那一个。
    const wantBatchId = process.env.TARGET_BATCH_ID || confirmedBatchId;
    let task = facts.tasks.find(x => x.production_batch_id === wantBatchId);
    if (!task) throw new Error('没有生成分析任务：' + JSON.stringify((await lib.readToasts(win)).slice(-3)));

    // J49 复验：上一轮建的任务是按旧口径落的表（原料/产品/中间产物三层没有窗口标准差），
    // 拿它验修复等于验旧数据。设 RECREATE_TASK=1 时走产品自己的「彻底删除」把它删掉，
    // 再用同一条链重建一次——判据必须落在**新代码产出的任务**上。
    const staleStd = await app.evaluate(async (_electron, taskId) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const n = db.prepare('SELECT COUNT(*) n FROM task_raw_material_metric_values WHERE task_id=? AND fluctuation_value IS NULL').get(taskId).n;
      return n;
    }, task.id);
    if (process.env.RECREATE_TASK === '1' && staleStd > 0) {
      await lib.gotoPage(win, 'page-task-center');
      await win.waitForTimeout(3000);
      await win.evaluate((taskCode) => {
        const rows = Array.from(document.querySelectorAll('tbody tr'));
        const hit = rows.find(r => (r.innerText || '').includes(taskCode));
        hit.querySelector('[data-action="task.toggleMenu"]').click();
      }, task.task_code);
      await win.waitForTimeout(1200);
      await win.evaluate((taskCode) => {
        const rows = Array.from(document.querySelectorAll('tbody tr'));
        const hit = rows.find(r => (r.innerText || '').includes(taskCode));
        hit.querySelector('[data-action="task.menuConfirmDelete"]').click();
      }, task.task_code);
      await win.waitForSelector('#deleteConfirmCode', { timeout: 20000 });
      await win.fill('#deleteConfirmCode', task.task_code);
      await win.waitForTimeout(800);
      await win.click('#btnDoDelete');
      await win.waitForTimeout(3000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(5000);
      step('②a 删掉旧口径任务', { 旧任务: task.task_code, 旧任务原料行缺std数: staleStd,
        toasts: (await lib.readToasts(win)).slice(-2) });

      // 回到批次组装台重建一次
      await lib.gotoDataGateway(win);
      await win.waitForTimeout(2000);
      await win.evaluate(() => { if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline'); });
      await win.waitForTimeout(2500);
      await win.evaluate(() => { if (typeof window.dgPipelineSwitchView === 'function') window.dgPipelineSwitchView('pipeline'); });
      await win.waitForTimeout(3500);
      await win.evaluate((rid) => { if (typeof window.dgSwitchReceipt === 'function') return window.dgSwitchReceipt(rid); }, RECEIPT_ID);
      await win.waitForTimeout(4000);
      await openBatchAssemblyPanel(win);
      const again = await win.waitForSelector('[data-action="ps.openTaskComposer"]', { timeout: 30000 })
        .catch(async () => {
          const text = await win.evaluate(() => {
            const el = document.getElementById('psPanelHost');
            return el ? (el.innerText || '').slice(0, 1200) : '(没有 psPanelHost)';
          });
          throw new Error('重建时找不到「创建分析任务」入口；面板文本=' + text);
        });
      await again.click();
      await win.waitForTimeout(6000);
      await win.selectOption('#blTaskResponsible', responsible);
      await win.selectOption('#blTaskExecutor', executor);
      await win.click('[data-action="bl.submitTask"]');
      await win.waitForTimeout(3000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(8000);
      facts = await dbFacts(app);
      task = facts.tasks.find(x => x.production_batch_id === wantBatchId);
      if (!task) throw new Error('重建分析任务失败：' + JSON.stringify((await lib.readToasts(win)).slice(-3)));
    }

    // J49 判据：新建任务的四层窗统计必须均值与标准差齐全。
    rec.windowStdCoverage = await app.evaluate(async (_electron, taskId) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const count = (sql) => db.prepare(sql).get(taskId);
      return {
        过程: count('SELECT COUNT(*) total,SUM(fluctuation_value IS NULL) missing FROM task_process_metric_values WHERE task_id=?'),
        原料: count('SELECT COUNT(*) total,SUM(fluctuation_value IS NULL) missing FROM task_raw_material_metric_values WHERE task_id=?'),
        产品: count('SELECT COUNT(*) total,SUM(fluctuation_value IS NULL) missing FROM task_product_result_values WHERE task_id=?'),
        中间产物: count('SELECT COUNT(*) total,SUM(fluctuation_value IS NULL) missing FROM task_stage_result_values WHERE task_id=?'),
      };
    }, task.id);
    step('②c 四层窗统计标准差覆盖', rec.windowStdCoverage);
    rec.taskId = task.id;
    step('②分析任务已创建', { 任务: task, toasts: (await lib.readToasts(win)).slice(-2) });

    // ── ② 任务中心：草稿 → 录入数据 → 提交审核 ────────────────────────────────
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(4000);
    rec.taskRow = await win.evaluate((taskCode) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(taskCode));
      if (!hit) return { 找到: false, 表格文本: (document.body.innerText || '').slice(0, 800) };
      return {
        找到: true,
        行文本: hit.innerText.replace(/\n/g, ' | '),
        动作: Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
      };
    }, task.task_code);
    step('③任务中心行', rec.taskRow);
    if (!rec.taskRow.找到) throw new Error('任务中心里找不到刚建的任务');

    // 任务是幂等的：重跑时它可能已经是 ready_for_review，这一段就不必再走一遍。
    if (task.task_status === 'draft') {
      await win.click('[data-action="task.openDataEditor"][data-action-args=\'[' + task.id + ']\']');
      await win.waitForTimeout(9000);
      rec.editor = await win.evaluate(() => ({
        有提交审核: !!document.querySelector('[data-action="tde.submitTaskForReview"]'),
        文本: (document.body.innerText || '').slice(0, 1500),
      }));
      step('④数据录入页', rec.editor);
      if (!rec.editor.有提交审核) throw new Error('数据录入页没有「提交审核」入口（必填项可能未齐全）');
      await win.click('[data-action="tde.submitTaskForReview"]');
      await win.waitForTimeout(3000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(6000);
      // ⚠ 别在这里"看到弹层就点主按钮"：数据录入页自带「从工艺图谱导入」抽屉，
      //   盲点会把它打开，整页随后被 inert 挡住。提交审核本身没有二次确认弹层。
      await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
      await win.waitForFunction(() => !document.getElementById('globalModal'), null, { timeout: 15000 }).catch(() => {});
      await win.waitForTimeout(4000);
    } else {
      step('④数据录入页', { 跳过: '任务已不是草稿态', 状态: task.task_status });
    }
    facts = await dbFacts(app);
    rec.afterReview = facts.tasks.find(x => x.id === task.id);
    step('⑤提交审核后', { 任务: rec.afterReview, toasts: (await lib.readToasts(win)).slice(-3) });

    // ── ②b 外发目标：没有任何已启用的大模型时，「在线直发」按钮是灰的，
    //      整条链在"选择外发方式"处就停住 ⇒ 到不了 ML 推理那一步。
    //      这里用产品自己的入口（系统设置 → 模型配置 → 新增模型）配一个占位 provider：
    //      **端点故意指向本机未监听端口**，外发段会如实失败；而 ML 预测在 provider 路由
    //      之前就已落库，正是本判据要验的东西。
    rec.providersBefore = await win.evaluate(async () => {
      const r = await window.api.model.listProviders();
      const list = Array.isArray(r) ? r : (r && r.data) || [];
      return list.map(p => ({ id: p.id, name: p.name, enabled: p.enabled, is_default: p.is_default }));
    });
    if (!rec.providersBefore.some(p => p.enabled)) {
      await lib.gotoSettings(win);
      await lib.settingsTab(win, '模型配置');
      await win.waitForTimeout(3000);
      await win.click('[data-action="mc.showCreateModal"]');
      await win.waitForSelector('#cpName', { timeout: 20000 });
      await win.fill('#cpName', '现场占位模型（端点不可达）');
      await win.selectOption('#cpVendor', 'custom').catch(() => {});
      await win.fill('#cpBaseUrl', 'http://127.0.0.1:59999/v1/chat/completions');
      await win.fill('#cpModel', 'placeholder-model');
      await win.click('[data-action="mc.createProvider"]');
      await win.waitForTimeout(5000);
      const created = await win.evaluate(async () => {
        const r = await window.api.model.listProviders();
        const list = Array.isArray(r) ? r : (r && r.data) || [];
        return list.map(p => ({ id: p.id, name: p.name, enabled: p.enabled, is_default: p.is_default }));
      });
      const target = created.find(p => /占位/.test(String(p.name)));
      if (target && !target.is_default) {
        await win.evaluate((id) => window.setDefaultProvider(id), target.id);
        await win.waitForTimeout(3000);
      }
      rec.providersAfter = await win.evaluate(async () => {
        const r = await window.api.model.listProviders();
        const list = Array.isArray(r) ? r : (r && r.data) || [];
        return list.map(p => ({ id: p.id, name: p.name, enabled: p.enabled, is_default: p.is_default }));
      });
      step('②b 配置占位外发模型', { before: rec.providersBefore, after: rec.providersAfter });
    } else {
      step('②b 配置占位外发模型', { 跳过: '已有启用的模型', providers: rec.providersBefore });
    }

    // ── ③ 发起分析 ────────────────────────────────────────────────────────────
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(5000);
    rec.analyzeEntry = await win.evaluate((taskCode) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(taskCode));
      return hit ? Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) : null;
    }, task.task_code);
    step('⑥待分析行的动作', { actions: rec.analyzeEntry });
    const already = (await dbFacts(app)).predictions.some(p => p.task_id === task.id);
    if (already) {
      step('⑥c 已有预测，跳过重新发起分析', { taskId: task.id });
    } else {
    // 上一轮失败过的任务停在 analysis_failed，行上给的是「重试」。先把它退回待审核，
    // 再照常走脱敏预览 → 外发，链路与首次完全一致。
    if ((rec.analyzeEntry || []).includes('task.retryCallModel')) {
      await win.evaluate((args) => {
        const rows = Array.from(document.querySelectorAll('tbody tr'));
        const hit = rows.find(r => (r.innerText || '').includes(args.taskCode));
        hit.querySelector('[data-action="task.retryCallModel"]').click();
      }, { taskCode: task.task_code });
      await win.waitForTimeout(3000);
      await win.click('#globalModal [data-action="task.resetToReviewConfirm"]');
      await win.waitForTimeout(6000);
      rec.analyzeEntry = await win.evaluate((taskCode) => {
        const rows = Array.from(document.querySelectorAll('tbody tr'));
        const hit = rows.find(r => (r.innerText || '').includes(taskCode));
        return hit ? Array.from(hit.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) : null;
      }, task.task_code);
      step('⑥b 重置为待审核后的行动作', { actions: rec.analyzeEntry });
    }
    const analyze = (rec.analyzeEntry || []).find(a => /startLocalAnalysis|openDesensPreview/.test(a));
    if (!analyze) throw new Error('任务行上没有发起分析入口：' + JSON.stringify(rec.analyzeEntry));
    // 同一 data-action 在页面上可能出现多次（行内按钮 + 其它入口），只点任务行里的那个。
    await win.evaluate((args) => {
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const hit = rows.find(r => (r.innerText || '').includes(args.taskCode));
      const btn = hit && hit.querySelector('[data-action="' + args.action + '"]');
      if (!btn) throw new Error('任务行里找不到 ' + args.action);
      btn.click();
    }, { action: analyze, taskCode: task.task_code });
    await win.waitForSelector('#globalModal', { timeout: 30000 }).catch(() => {});
    await win.waitForTimeout(8000);
    rec.analyzeModal = await win.evaluate(() => {
      const m = document.getElementById('globalModal');
      return m ? {
        文本: (m.innerText || '').slice(0, 1200),
        动作: Array.from(m.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
      } : null;
    });
    step('⑦发起分析弹层', rec.analyzeModal);
    if (!rec.analyzeModal) {
      rec.analyzePageText = await win.evaluate(() => (document.body.innerText || '').slice(0, 1200));
      step('⑦x 弹层没出来时的页面', { 文本: rec.analyzePageText, toasts: (await lib.readToasts(win)).slice(-3) });
    }
    const go = ((rec.analyzeModal && rec.analyzeModal.动作) || [])
      .find(a => /startLocalAnalysisConfirm|confirmOutboundAndSend|confirmDesens|sendToModel|callModel/i.test(a));
    if (!go) throw new Error('发起分析弹层里找不到确认发送入口：' + JSON.stringify(rec.analyzeModal && rec.analyzeModal.动作));
    await win.click('#globalModal [data-action="' + go + '"]');
    await win.waitForTimeout(4000);
    // 「选择外发方式」弹层：方式一在线直发。点完确认才真正入队。
    rec.sendModal = await win.evaluate(() => {
      const m = document.getElementById('globalModal');
      return m ? {
        文本: (m.innerText || '').slice(0, 700),
        动作: Array.from(m.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action') + '|' + (b.innerText || '').trim().slice(0, 12) + '|' + b.disabled),
      } : null;
    });
    step('⑦a 选择外发方式', rec.sendModal);
    const sendGo = ((rec.sendModal && rec.sendModal.动作) || []).map(x => x.split('|')[0])
      .find(a => /executeSubmitTask|confirmOutbound|sendOnline|confirmSend/i.test(a));
    if (sendGo) {
      await win.click('#globalModal [data-action="' + sendGo + '"]');
      await win.waitForTimeout(4000);
    }
    rec.afterSendClick = await win.evaluate(() => ({
      有密码门: !!document.getElementById('capabilityPasswordInput'),
      弹层文本: (function () { const m = document.getElementById('globalModal'); return m ? (m.innerText || '').slice(0, 600) : null; })(),
      toast区: (function () { const c = document.getElementById('toast-container'); return c ? (c.innerText || '').slice(0, 400) : null; })(),
    }));
    step('⑦b 点确认发送之后', rec.afterSendClick);
    rec.capabilityResult = await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(6000);
    rec.afterCapability = await win.evaluate(() => ({
      弹层文本: (function () { const m = document.getElementById('globalModal'); return m ? (m.innerText || '').slice(0, 600) : null; })(),
      toast区: (function () { const c = document.getElementById('toast-container'); return c ? (c.innerText || '').slice(0, 400) : null; })(),
      页面: (document.body.innerText || '').slice(0, 500),
    }));
    step('⑦c 过密码门之后', { capability: rec.capabilityResult, ...rec.afterCapability });
    // 侧车按工艺惰性建引擎，首次预测要等那束引擎预热（J48），最长等 3 分钟。
    rec.wait = [];
    let predicted = false;
    for (let i = 0; i < 36 && !predicted; i += 1) {
      await win.waitForTimeout(5000);
      const probe = await dbFacts(app);
      predicted = probe.predictions.some(p => p.task_id === task.id);
      const modal = await win.evaluate(() => {
        const m = document.getElementById('globalModal');
        return m ? (m.innerText || '').slice(0, 500) : null;
      });
      const status = (probe.tasks.find(x => x.id === task.id) || {}).task_status;
      rec.wait.push({ 秒: (i + 1) * 5, 状态: status, 有预测: predicted, 弹层: modal });
      save();
      if (modal && /失败|blocked|阻断/.test(modal)) break;
    }
    }
    rec.afterAnalyzeToasts = (await lib.readToasts(win)).slice(-6);

    facts = await dbFacts(app);
    rec.after = facts;
    const pred = facts.predictions.find(p => p.task_id === task.id);
    step('⑧分析之后', {
      任务: facts.tasks.find(x => x.id === task.id),
      外发审计: facts.calls, toasts: rec.afterAnalyzeToasts, 有预测: !!pred,
    });
    if (!pred) throw new Error('ml_prediction_results 没有本任务的预测行');

    const parsed = JSON.parse(pred.prediction_json);
    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    // 侧车给的区间有两套，键名以实际产物为准（2026-09-18 真机核对）：
    //   · 保形区间 conf_lo / conf_hi（conf_method=cqr_mondrian_oof，带 interval_calibration 证据）
    //   · 分位区间 q10 / q90
    // 早前这里猜的是 lower_bound / ci_low / prediction_interval，一个都不存在 ⇒ "没有带区间的目标"
    // 是**取值口径写错**，不是产品没给区间。
    const pick = (p, keys) => {
      for (const k of keys) { const v = num(p[k]); if (v !== null) return v; }
      return null;
    };
    const items = (parsed.predictions || []).map(p => ({
      field_code: p.field_code,
      value: num(p.predicted_value),
      lower: pick(p, ['conf_lo', 'q10', 'lower_bound', 'ci_low']),
      upper: pick(p, ['conf_hi', 'q90', 'upper_bound', 'ci_high']),
      interval_source: num(p.conf_lo) !== null ? (p.conf_method || 'conformal') : (num(p.q10) !== null ? 'quantile' : null),
    }));
    const withInterval = items.filter(x => x.lower !== null && x.upper !== null);
    const degenerate = withInterval.filter(x => !(x.lower < x.upper));
    const distinctValues = new Set(items.map(x => String(x.value)));
    rec.判据 = {
      模型版本: pred.model_version,
      计算时刻: pred.computed_at,
      目标数: items.length,
      带区间的目标数: withInterval.length,
      区间退化的目标: degenerate,
      不同预测值个数: distinctValues.size,
      预测明细: items,
      原始键: Object.keys(parsed),
      首条原始项: (parsed.predictions || [])[0] || null,
    };
    step('⑨预测值与置信区间', rec.判据);
    if (!withInterval.length) throw new Error('预测里没有任何带区间的目标');
    if (degenerate.length) throw new Error('存在退化区间（下界不小于上界）：' + JSON.stringify(degenerate));
    if (distinctValues.size <= 1) throw new Error('所有目标的预测值是同一个数，判为退化');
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
