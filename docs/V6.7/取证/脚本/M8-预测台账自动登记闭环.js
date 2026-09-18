/**
 * M8 预测台账自动登记闭环（J53 装机取证）
 *
 * 要证的是**产品自己**把台账两端接上了，不是有人手敲：
 *   ① 一次任务分析产出预测 → `prediction_observations` 自动按目标各落一行，
 *      带保形区间（conf_lo/conf_hi）、绑生产批次与当前正式模型，
 *      行的时刻等于 `ml_prediction_results.computed_at`（预测发生的时刻）；
 *   ② 化验回录（真的走 `labReport:writeToTask` 这条产品通道，带能力门与工业数据准入契约）
 *      → 同任务同字段的台账行自动补上实绩，误差由服务端现算；
 *   ③ 资格页/模型门把「每目标还差多少条标签」「当前 OOD 率 vs 门槛」显示出来。
 *
 * ⚠ 本轮**刻意不走到外发**：预测在 provider 路由之前就已落库，台账登记发生在那一步；
 *   继续往下会真的调一次 DeepSeek（2–3 分钟、真花钱），与本轮判据无关。
 *   脚本结束时任务停在外发审批闸前，这是**故意的**，不是卡住。
 *
 * ⚠ 现场没有真实化验单。取证用的化验值**取自该任务自己的历史库实测值**
 *   （`task_product_result_values.actual_value_number` / `task_stage_result_values.current_value_number`），
 *   形状、口径、单位都是真的，只是由脚本装进 xlsx 再走一遍化验通道。
 *   副作用：这些行的 `data_source` 会从 `historian` 变成 `lab_report`——测试环境可接受，如实记账。
 *
 * 用法（仓库根目录）：node docs/V6.7/取证/脚本/M8-预测台账自动登记闭环.js
 * 换目标批次：TARGET_BATCH_NO=FCC-2026-0601 node ...（默认 FCC-2026-0616，它工况在域内）
 * 回执号按批次时间窗自动认（写死过一次，实测 0616 来自回执 5 而不是 1）；必要时 RECEIPT_ID=5 覆盖。
 */
const fs = require('fs');
const path = require('path');
const XLSX = require(path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', 'xlsx'));
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm8-prediction-ledger-auto.json');
const XLSX_PATH = path.resolve(__dirname, '..', '运行产物', 'm8-lab-report.xlsx');
const TARGET_BATCH_NO = process.env.TARGET_BATCH_NO || 'FCC-2026-0616';
const rec = { startedAt: new Date().toISOString(), 目标批次: TARGET_BATCH_NO, pageErrors: [], steps: [], 判据: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const readDb = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  return {
    tasks: all('SELECT t.id,t.task_code,t.task_status,t.is_archived,t.production_batch_id,t.process_code,b.batch_no'
      + ' FROM analysis_tasks t LEFT JOIN production_batches b ON b.id=t.production_batch_id ORDER BY t.id'),
    batches: all("SELECT id,batch_no,status,data_quality_grade,start_time,end_time FROM production_batches WHERE status='confirmed'"),
    receipts: all('SELECT batch_id,file_name,status,time_from,time_to FROM historian_import_batches ORDER BY batch_id'),
    activeModels: all("SELECT id,model_version,process_code,status FROM ml_model_registry WHERE status='active'"),
    predResults: all('SELECT task_id,model_version,computed_at FROM ml_prediction_results'),
    ledger: all('SELECT id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,'
      + 'predicted_lower,predicted_upper,actual_value,error_value,error_percent,created_at,observed_at'
      + ' FROM prediction_observations ORDER BY created_at,rowid'),
    audits: all("SELECT action_code,substr(detail_json,1,300) AS detail,created_at FROM audit_logs"
      + " WHERE action_code IN ('PREDICTION_OBSERVATION_RECORDED','PREDICTION_OBSERVATION_ACTUAL_RECORDED',"
      + "'PREDICTION_OBSERVATION_AUTO_SKIPPED','LAB_REPORT_WRITE_TASK') ORDER BY id DESC LIMIT 12"),
  };
});

/** 该任务上模型目标的实测值（化验单的数据来源，见文件头说明）。 */
const readTaskActuals = (app, taskId) => app.evaluate(async (_electron, id) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const out = [];
  for (const r of db.prepare('SELECT field_code,actual_value_number FROM task_product_result_values WHERE task_id=?').all(id)) {
    if (typeof r.actual_value_number === 'number') out.push({ field_code: r.field_code, value: r.actual_value_number, 层: '产品' });
  }
  for (const r of db.prepare('SELECT result_code,current_value_number FROM task_stage_result_values WHERE task_id=?').all(id)) {
    if (typeof r.current_value_number === 'number') out.push({ field_code: r.result_code, value: r.current_value_number, 层: '中间产物' });
  }
  return out;
}, taskId);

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

const modalInfo = win => win.evaluate(() => {
  const m = document.getElementById('globalModal');
  if (!m) return null;
  return {
    文本: (m.innerText || '').replace(/\s+/g, ' ').slice(0, 600),
    动作: Array.from(m.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
  };
});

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

/** 打开批次组装面板——认批次列表槽才作数（传送带会自动展开"第一个未完成步骤"）。 */
async function openBatchAssemblyPanel(win) {
  await win.waitForSelector('[data-action="ps.toggleStep"]', { timeout: 30000 });
  for (let i = 0; i < 3; i += 1) {
    const filled = await win.evaluate(() => !!document.querySelector('[data-ps-batch-list-slot]'));
    if (filled) return;
    await win.click('[data-action="ps.toggleStep"][data-action-args=\'["batch_assembly"]\']');
    await win.waitForTimeout(5000);
  }
}

/** 造化验单 xlsx：A 列字段码、B 列数值；末行 B 列放采样时刻锚点。 */
function writeLabXlsx(rows, sampledAt) {
  const aoa = rows.map(r => [r.field_code, r.value]);
  aoa.push(['采样时间', sampledAt]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'LAB');
  fs.mkdirSync(path.dirname(XLSX_PATH), { recursive: true });
  XLSX.writeFile(wb, XLSX_PATH);
  return {
    mapping: rows.map((r, i) => ({ mode: 'cell', field_code: r.field_code, cell: 'B' + (i + 1) })),
    anchor: { sample_time: { mode: 'cell', cell: 'B' + (rows.length + 1) } },
  };
}

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.captureToasts(win);

    rec.before = await dbFacts(app);
    const batch = rec.before.batches.find(b => b.batch_no === TARGET_BATCH_NO);
    if (!batch) throw new Error('没有已确认的批次 ' + TARGET_BATCH_NO);
    const activeModel = rec.before.activeModels.find(m => m.process_code === 'fcc');
    if (!activeModel) throw new Error('fcc 工艺没有 active 模型，自动登记会如实阻断（这一条另有单测覆盖）');
    const stale = rec.before.tasks.find(t => t.batch_no === TARGET_BATCH_NO && !t.is_archived);
    // ⚠ 回执号**不能写死**：批次装配面板是按回执列批次的，写死 1 只会拿到那条回执下的批次
    //   （实测 FCC-2026-0616 来自回执 5「FCC-历史数据-批次4-劣质原料.csv」，写死 1 就找不到入口）。
    //   按批次时间窗认回执；`RECEIPT_ID` 仍可显式覆盖。
    const receipt = process.env.RECEIPT_ID
      ? { batch_id: Number(process.env.RECEIPT_ID), file_name: '(环境变量指定)' }
      : (rec.before.receipts || []).find(r => r.time_from === batch.start_time && r.time_to === batch.end_time)
        || (rec.before.receipts || []).find(r => r.time_from && batch.start_time
          && r.time_from <= batch.end_time && r.time_to >= batch.start_time);
    if (!receipt) throw new Error('找不到覆盖该批次时间窗的导入回执：' + JSON.stringify(rec.before.receipts));
    rec.receiptId = receipt.batch_id;
    step('库前态', {
      批次: batch, 生效模型: activeModel, 台账行数: rec.before.ledger.length,
      认到的回执: receipt, 台账: rec.before.ledger, 旧任务: stale || null, 全部任务: rec.before.tasks,
    });

    // ── ⓪ 等 ML 就绪（冷启动后立刻发起分析必失败，侧车要几十秒预热那束引擎）────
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
    step('⓪ 等 ML 就绪', rec.mlWait);
    if (!rec.mlWait.healthy) throw new Error('ML 服务一直没起来，本轮不发起分析');

    // ── ① 解开同批次建任务的去重 ────────────────────────────────────────────
    // J54 之后分两种情况，别再无脑软归档：
    //  · 旧任务**已结案**（task_status='archived'）：去重本就不该拦它，直接建新任务。
    //    （而且它在任务中心根本不显示——那张表只列「分析阶段」5 个状态——硬去点必然找不到行。）
    //  · 旧任务**在办**：仍走「移入回收站」这条原有出路。
    if (stale && stale.task_status === 'archived') {
      step('① 旧任务已结案，按 J54 直接建新任务（不软归档）', { 旧任务: stale });
    } else if (stale) {
      await lib.gotoPage(win, 'page-task-center');
      await win.waitForTimeout(5000);
      await clickRow(win, stale.task_code, 'task.menuSoftArchive');
      await win.waitForTimeout(3000);
      const modal = await modalInfo(win);
      const okAction = ((modal && modal.动作) || []).find(a => /doSoftArchive|executeConfirm|confirmArchive/i.test(a));
      if (!okAction) throw new Error('移入回收站的确认弹层里找不到确认入口：' + JSON.stringify(modal));
      await win.click('#globalModal [data-action="' + okAction + '"]');
      await win.waitForTimeout(4000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(3000);
      const after = await dbFacts(app);
      const archived = after.tasks.find(t => t.id === stale.id);
      step('① 旧任务移入回收站', { 旧任务: archived, toasts: (await lib.readToasts(win)).slice(-3) });
      if (!archived || !archived.is_archived) throw new Error('旧任务没进回收站，建任务会继续被去重挡回');
    }

    // ── ② 同批次建新任务 → 提交审核 ─────────────────────────────────────────
    await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
    await lib.waitOverlaysGone(win);
    await win.waitForTimeout(1500);
    await lib.gotoDataGateway(win);
    await win.waitForTimeout(2000);
    await win.evaluate(() => { if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline'); });
    await win.waitForTimeout(2500);
    await win.evaluate(() => { if (typeof window.dgPipelineSwitchView === 'function') window.dgPipelineSwitchView('pipeline'); });
    await win.waitForTimeout(3500);
    await win.evaluate((rid) => { if (typeof window.dgSwitchReceipt === 'function') return window.dgSwitchReceipt(rid); }, rec.receiptId);
    await win.waitForTimeout(4000);
    await openBatchAssemblyPanel(win);

    const composerSel = '[data-action="ps.openTaskComposer"][data-action-args=\'["' + batch.id + '"]\']';
    // 失败时把本页所有创建入口一并记下来——否则只知道"没找到"，不知道面板上到底有谁。
    rec.建任务入口 = await win.evaluate((sel) => ({
      找到: !!document.querySelector(sel),
      本页所有创建入口: Array.from(document.querySelectorAll('[data-action="ps.openTaskComposer"]'))
        .map(b => b.getAttribute('data-action-args')),
    }), composerSel);
    step('②a 建任务入口', { 回执: rec.receiptId, ...rec.建任务入口 });
    if (!rec.建任务入口.找到) {
      throw new Error('批次 ' + TARGET_BATCH_NO + ' 上没有「创建分析任务」入口（回执 ' + rec.receiptId
        + '）；本页入口：' + JSON.stringify(rec.建任务入口.本页所有创建入口));
    }
    await win.click(composerSel);
    await win.waitForTimeout(6000);
    const composer = await win.evaluate(() => {
      const opts = (id) => Array.from(document.querySelectorAll('#' + id + ' option')).map(o => ({ v: o.value, l: o.textContent.trim() }));
      return { 责任人选项: opts('blTaskResponsible'), 执行人选项: opts('blTaskExecutor') };
    });
    const pick = (list) => (list.find(o => o.v && /李工/.test(o.l)) || list.find(o => o.v) || {}).v;
    const responsible = pick(composer.责任人选项 || []);
    const executor = pick(composer.执行人选项 || []);
    if (!responsible || !executor) throw new Error('可分派人员下拉为空：' + JSON.stringify(composer));
    await win.selectOption('#blTaskResponsible', responsible);
    await win.selectOption('#blTaskExecutor', executor);
    await win.click('[data-action="bl.submitTask"]');
    await win.waitForTimeout(3000);
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(9000);

    let fresh = (await dbFacts(app)).tasks
      .filter(t => t.batch_no === TARGET_BATCH_NO && !t.is_archived && t.task_status !== 'archived')
      .pop();
    if (!fresh) throw new Error('没建出新任务');
    if (stale && fresh.id === stale.id) throw new Error('拿回的还是旧任务（去重没解开）');
    rec.newTask = fresh;
    step('② 新任务已建', { 新任务: fresh, toasts: (await lib.readToasts(win)).slice(-3) });

    if (fresh.task_status === 'draft') {
      await lib.gotoPage(win, 'page-task-center');
      await win.waitForTimeout(5000);
      await win.click('[data-action="task.openDataEditor"][data-action-args="[' + fresh.id + ']"]');
      await win.waitForTimeout(9000);
      const hasSubmit = await win.evaluate(() => !!document.querySelector('[data-action="tde.submitTaskForReview"]'));
      if (!hasSubmit) throw new Error('数据录入页没有「提交审核」入口（必填项可能未齐全）');
      await win.click('[data-action="tde.submitTaskForReview"]');
      await win.waitForTimeout(3000);
      await passCapability(win, lib.ADMIN.password);
      await win.waitForTimeout(6000);
      await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
      await win.waitForFunction(() => !document.getElementById('globalModal'), null, { timeout: 15000 }).catch(() => {});
      await win.waitForTimeout(4000);
      fresh = (await dbFacts(app)).tasks.find(t => t.id === fresh.id) || fresh;
      step('②b 提交审核后', { 任务: fresh, toasts: (await lib.readToasts(win)).slice(-3) });
    }

    // ── ③ 发起分析 → 等预测落库（外发审批闸之前就该有台账）──────────────────
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(5000);
    const actions = await rowActions(win, fresh.task_code);
    const entry = (actions || []).find(a => /openDesensPreview|startLocalAnalysis/.test(a));
    if (!entry) throw new Error('新任务行上没有发起分析入口：' + JSON.stringify(actions));
    await clickRow(win, fresh.task_code, entry);
    await win.waitForSelector('#globalModal', { timeout: 30000 }).catch(() => {});
    await win.waitForTimeout(9000);
    rec.脱敏弹层 = await modalInfo(win);
    for (const action of ['task.confirmOutboundAndSend', 'task.executeSubmitTask']) {
      const btn = await win.$('#globalModal [data-action="' + action + '"]');
      if (btn) { await btn.click(); await win.waitForTimeout(5000); }
    }
    const sendModal = await modalInfo(win);
    if (sendModal && sendModal.动作.length) {
      const go = sendModal.动作.find(a => /confirmOutboundAndSend|executeSubmitTask|sendToModel|callModel/i.test(a));
      if (go) { await win.click('#globalModal [data-action="' + go + '"]'); await win.waitForTimeout(5000); }
    }
    await passCapability(win, lib.ADMIN.password);
    step('③ 已发起分析', { 脱敏弹层: rec.脱敏弹层, 发送弹层: sendModal });

    let afterPredict = null;
    for (let i = 0; i < 60; i += 1) {
      await win.waitForTimeout(5000);
      afterPredict = await dbFacts(app);
      if (afterPredict.predResults.some(p => p.task_id === fresh.id)) break;
    }
    const predResult = (afterPredict.predResults || []).find(p => p.task_id === fresh.id);
    if (!predResult) throw new Error('等不到这次分析的预测落库（任务：' + fresh.task_code + '）');
    const newLedger = afterPredict.ledger.filter(r => r.task_id === fresh.id);
    rec.判据.预测侧 = {
      预测落库时刻: predResult.computed_at,
      新增台账行数: newLedger.length,
      台账时刻全等于预测时刻: newLedger.length > 0 && newLedger.every(r => r.created_at === predResult.computed_at),
      全部绑到该批次: newLedger.length > 0 && newLedger.every(r => r.batch_id === batch.id),
      全部挂在生效模型: newLedger.length > 0 && newLedger.every(r => r.model_registry_id === activeModel.id),
      带区间的行数: newLedger.filter(r => r.predicted_lower != null && r.predicted_upper != null).length,
      实绩为空的行数: newLedger.filter(r => r.actual_value == null).length,
      目标: newLedger.map(r => r.target_field_code),
    };
    step('③b 预测侧判据', { 判据: rec.判据.预测侧, 新增台账: newLedger });
    if (!newLedger.length) throw new Error('预测落库了但台账一行没有——自动登记没生效');
    if (!rec.判据.预测侧.台账时刻全等于预测时刻) throw new Error('台账行的时刻不等于预测的 computed_at');
    if (rec.判据.预测侧.带区间的行数 !== newLedger.length) throw new Error('有台账行丢了保形区间');

    // ── ④ 化验回录 → 自动回填实绩（真走 labReport 通道）─────────────────────
    const actuals = await readTaskActuals(app, fresh.id);
    const ledgerTargets = new Set(newLedger.map(r => r.target_field_code));
    const labRows = actuals.filter(a => ledgerTargets.has(a.field_code));
    rec.化验单 = { 文件: XLSX_PATH, 行: labRows, 台账目标数: ledgerTargets.size, 任务上有实测值的目标数: labRows.length };
    if (!labRows.length) throw new Error('该任务上一个模型目标的实测值都没有，化验单没有可写的内容');
    const sampledAt = '2026-06-20 12:00:00';
    const tpl = writeLabXlsx(labRows, sampledAt);
    step('④ 化验单已生成', rec.化验单);

    await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
    await lib.waitOverlaysGone(win);
    // 建模板：真的走 labReport:upsertTemplate（带能力门），不直接写库。
    await win.evaluate((args) => {
      window.__j53Tpl = window.withCapability('historian.import', 'J53 取证：登记化验模板', (token) =>
        window.api.labReport.upsertTemplate({
          template_name: args.name, file_type: 'xlsx',
          mapping_json: JSON.stringify(args.mapping), anchor_json: JSON.stringify(args.anchor), enabled: 1,
        }, token));
    }, { name: 'J53 取证化验模板 ' + Date.now(), mapping: tpl.mapping, anchor: tpl.anchor });
    await win.waitForTimeout(1500);
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(2500);
    rec.模板结果 = await win.evaluate(() => window.__j53Tpl);
    if (!rec.模板结果 || !rec.模板结果.ok) throw new Error('化验模板登记失败：' + JSON.stringify(rec.模板结果));
    const templateId = rec.模板结果.data && (rec.模板结果.data.template_id || rec.模板结果.data);
    step('④b 化验模板已登记', { 模板: rec.模板结果, templateId });

    await win.evaluate((args) => {
      window.__j53Write = window.withCapability('historian.import', 'J53 取证：化验回录', (token) =>
        window.api.labReport.writeToTask(args.taskId, args.filePath, args.templateId, {
          sourceSystem: 'lab_report', sourceRecord: 'J53-取证化验单.xlsx',
          sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true,
        }, token));
    }, { taskId: fresh.id, filePath: XLSX_PATH, templateId: Number(templateId) });
    await win.waitForTimeout(1500);
    await passCapability(win, lib.ADMIN.password);
    await win.waitForTimeout(6000);
    rec.回录结果 = await win.evaluate(() => window.__j53Write);
    step('④c 化验回录结果', { 结果: rec.回录结果 });
    if (!rec.回录结果 || !rec.回录结果.ok) throw new Error('化验回录失败：' + JSON.stringify(rec.回录结果));

    const afterLab = await dbFacts(app);
    const filled = afterLab.ledger.filter(r => r.task_id === fresh.id && r.actual_value != null);
    // 误差必须服务端现算：实绩 − 预测，界面不报数。
    const 误差自洽 = filled.every(r => Math.abs((r.actual_value - r.predicted_value) - r.error_value) < 1e-9);
    rec.判据.实绩侧 = {
      回填行数: filled.length,
      服务端算的误差全部自洽: 误差自洽,
      落在区间内的行数: filled.filter(r => r.predicted_lower != null && r.actual_value >= r.predicted_lower && r.actual_value <= r.predicted_upper).length,
      回填明细: filled.map(r => ({
        目标: r.target_field_code, 预测: r.predicted_value, 区间: [r.predicted_lower, r.predicted_upper],
        实绩: r.actual_value, 误差: r.error_value, 误差百分比: r.error_percent,
      })),
      接口自报: rec.回录结果.data && rec.回录结果.data.ledger,
    };
    step('④d 实绩侧判据', rec.判据.实绩侧);
    if (!filled.length) throw new Error('化验写进去了但台账实绩一条都没回填');
    if (!误差自洽) throw new Error('台账里的误差与「实绩 − 预测」对不上');

    // ── ⑤ 资格进度要在界面上看得见 ──────────────────────────────────────────
    await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
    await lib.waitOverlaysGone(win);
    await lib.gotoPage(win, 'page-ml-monitor');
    await win.waitForTimeout(4000);
    await win.evaluate(() => { if (typeof window.mlSwitchTab === 'function') window.mlSwitchTab('governance'); });
    await win.waitForTimeout(2000);
    await win.evaluate(() => { if (typeof window.mlRefreshModelGovernance === 'function') return window.mlRefreshModelGovernance(); });
    await win.waitForTimeout(6000);
    rec.判据.界面 = await win.evaluate(() => {
      const host = document.getElementById('mlGovernanceList');
      const text = host ? (host.innerText || '').replace(/\s+/g, ' ') : '';
      return {
        有资格进度块: /资格进度/.test(text),
        说得出还差多少: /还差\s*\d+\s*条/.test(text),
        说得出各目标缺口: /各目标缺口/.test(text),
        说得出OOD对照: /当前 OOD 率\s*[\d.]+%\s*\/\s*门槛\s*[\d.]+%/.test(text),
        文本片段: (text.match(/资格进度[\s\S]{0,420}/) || [''])[0],
      };
    });
    rec.判据.进度接口 = await win.evaluate((id) => window.api.modelQualification.readinessProgress(id), activeModel.id);
    step('⑤ 资格进度', { 界面: rec.判据.界面, 接口: rec.判据.进度接口 });
    for (const key of ['有资格进度块', '说得出还差多少', '说得出各目标缺口', '说得出OOD对照']) {
      if (!rec.判据.界面[key]) throw new Error('模型门没有把「' + key + '」显示出来：' + JSON.stringify(rec.判据.界面));
    }

    rec.after = await dbFacts(app);
    rec.结论 = {
      台账行数: { 前: rec.before.ledger.length, 后: rec.after.ledger.length },
      本次任务: fresh.task_code,
      预测侧: rec.判据.预测侧,
      实绩侧: { 回填行数: rec.判据.实绩侧.回填行数, 误差自洽: rec.判据.实绩侧.服务端算的误差全部自洽 },
      资格进度: rec.判据.进度接口 && rec.判据.进度接口.data,
      备注: '刻意停在外发审批闸之前——预测与台账登记都发生在 provider 路由之前，继续往下只会多花一次 DeepSeek 调用。',
    };
    step('结论', rec.结论);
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
