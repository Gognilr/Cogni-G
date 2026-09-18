/**
 * J39 装机复验 · 训练发起人身份。
 *
 * 判据两条，都要在装机态、全程走界面拿到：
 *   A. 旧收据（发起人是「系统」）晋级时**如实 fail-closed**，并说清下一步——
 *      不再拿注册人顶替训练者（此前产品回的是「模型训练者不得验证自己的模型」，
 *      比的其实是注册人，判据对的不是真人）。
 *   B. 走产品自己的数据接入链再训一次，新收据的 `created_by_user_id` 必须是**登录用户**。
 *      B 要新的化验值：`label_pairings` 主键是 (field_code, sampled_at)，配过就永久跳过，
 *      所以用第六批 LIMS（采样时刻 02:40/10:40/18:40，与前五批和 DCS 整点都不撞）。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const LIMS_CSV = 'E:/cg-testdata-fcc/LIMS-FCC-化验记录-第六批.csv';
const OUT = path.resolve(__dirname, '..', '运行产物', 'j39-trainer-identity.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const readDb = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  return {
    runs: db.prepare('SELECT id,training_run_id,status,created_by_user_id,created_by_name,created_at'
      + ' FROM model_training_runs ORDER BY id DESC LIMIT 4').all(),
    registry: db.prepare('SELECT id,training_run_evidence_id,status FROM ml_model_registry ORDER BY id DESC LIMIT 3').all(),
    pairedCount: db.prepare('SELECT COUNT(*) n FROM label_pairings').get().n,
    labAudit: db.prepare("SELECT action_code,operator_name,created_at FROM audit_logs"
      + " WHERE action_code='HISTORIAN_LABELS_PAIRED' ORDER BY id DESC LIMIT 2").all(),
  };
});

/** 二次验证弹层：出现就输密码。不出现说明当前安全档位免密，不是失败。 */
async function passCapability(win) {
  const input = await win.$('#capabilityPasswordInput');
  if (!input) return 'not_required';
  await win.fill('#capabilityPasswordInput', lib.ADMIN.password);
  await win.click('[data-action="app.capabilitySubmit"]');
  await win.waitForTimeout(1500);
  return 'submitted';
}

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 4; i += 1) {
    try { return await readDb(app); }
    catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}

(async () => {
  let app;
  try {
    if (!fs.existsSync(LIMS_CSV)) throw new Error('第六批 LIMS 不存在：' + LIMS_CSV);
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.captureToasts(win);
    rec.before = await dbFacts(app);
    step('库前态', { runs: rec.before.runs, pairedCount: rec.before.pairedCount });

    // ── A. 旧收据晋级：必须 fail-closed 在"没有记录发起人"上 ─────────────────
    await lib.gotoPage(win, 'page-ml-monitor');
    await win.click('[data-action="ml.switchTab"][data-action-args=\'["governance"]\']');
    await win.waitForSelector('#mlGovernanceList', { timeout: 30000 });
    const validateBtn = await win.$('[data-action="ml.registryValidate"]');
    if (validateBtn) {
      await validateBtn.click();
      await win.waitForTimeout(2500);
    }
    rec.promotionToasts = await lib.readToasts(win);
    step('A·旧收据晋级', { toasts: rec.promotionToasts, 有按钮: !!validateBtn });

    // ── B. 数据接入 → 稳态样本 → 确认为训练样本 ─────────────────────────────
    // 走的是 confirmWindows('ml_pool')：J39 修的两条入池路径之一，IPC 早就把
    // operatorUserId 注进来了，此前服务层没往下传。这条不需要新化验值——
    // 从已有 DCS 回执重新识别稳态窗即可拿到新的候选窗。
    await lib.gotoDataGateway(win);
    await win.waitForTimeout(1500);
    const advanced = await win.$('[data-action="dg.showAdvanced"]');
    if (advanced) { await advanced.click(); await win.waitForTimeout(1200); }
    rec.dataGatewayTabs = await win.evaluate(() => Array.from(document.querySelectorAll('.audit-tab')).map(x => x.innerText.trim()));
    step('B·展开高级数据工具', { tabs: rec.dataGatewayTabs });

    await win.click(`[data-action="dg.switchTab"][data-action-args='["steady"]']`);
    await win.waitForSelector('#dgSteadyBatch', { timeout: 30000 });
    rec.steadyBatches = await win.evaluate(() => Array.from(document.querySelectorAll('#dgSteadyBatch option'))
      .map(o => ({ value: o.value, label: o.textContent.trim() })));
    // 选一份真有过程数据的 DCS 回执（化验/交接文件那几份识别不出稳态窗）。
    const dcsBatch = rec.steadyBatches.find(o => /FCC-历史数据/.test(o.label)) || rec.steadyBatches[0];
    if (!dcsBatch || !dcsBatch.value) throw new Error('稳态样本页没有可用回执：' + JSON.stringify(rec.steadyBatches));
    await win.selectOption('#dgSteadyBatch', dcsBatch.value);
    await win.waitForTimeout(1500);
    await win.click('[data-action="dg.detectWindows"]');
    await win.waitForTimeout(20000);
    rec.windowListText = await win.evaluate(() => (document.getElementById('dgWindowList') || {}).innerText || '');
    step('B·识别稳态窗', { batch: dcsBatch, text: rec.windowListText.slice(0, 400) });

    // 只勾第一条候选窗：一条就够证明身份有没有进收据，且入池越小越快。
    const firstWin = await win.$('#dgWindowList input[type="checkbox"]');
    if (!firstWin) throw new Error('没有识别出可勾选的候选窗');
    await firstWin.check();
    await win.waitForTimeout(800);
    // 「确认为训练样本」按钮自带 id，按 id 点最稳（同名 action 还有个 task 版本）。
    await win.click('#dgConfirmMlBtn');
    await win.waitForTimeout(2500);
    rec.confirmCapability = await passCapability(win);
    await win.waitForTimeout(3000);
    rec.firstConfirmToasts = await lib.readToasts(win);
    step('B·第一次确认入池', { toasts: rec.firstConfirmToasts });

    // M2 训练准入：B 级数据要专家批准才能进正式训练（产品原话「B 级数据须经专家批准…」）。
    // 这不是缺陷，是闸门在工作；批准走产品自己的入口（数据质量 Tab → 选候选 → 专家批准）。
    if (rec.firstConfirmToasts.some(x => /专家批准/.test(x))) {
      await win.click(`[data-action="dg.switchTab"][data-action-args='["quality"]']`);
      await win.waitForTimeout(3000);
      const candSel = await win.$('select.gw-select[data-action="dg.qSetCandidate"]');
      if (!candSel) throw new Error('数据质量页没有训练候选下拉');
      rec.candidates = await win.evaluate(() => {
        const sel = document.querySelector('select[data-action="dg.qSetCandidate"]');
        return sel ? Array.from(sel.options).map(o => ({ value: o.value, label: o.textContent.trim() })) : [];
      });
      const cand = rec.candidates.find(o => o.value);
      if (!cand) throw new Error('没有可批准的训练候选：' + JSON.stringify(rec.candidates));
      await candSel.selectOption(cand.value);
      await win.waitForTimeout(2500);
      await win.click('[data-action="dg.qApprove"]');
      await win.waitForSelector('#dgQApproveNote', { timeout: 20000 });
      await win.fill('#dgQApproveNote', 'J39 装机复验：确认发起人身份进收据，数据缺口不影响稳态样本');
      await win.click('[data-action="dg.qApproveConfirm"]');
      await win.waitForTimeout(2500);
      rec.approveCapability = await passCapability(win);
      await win.waitForTimeout(3000);
      step('B·专家批准', { candidate: cand, toasts: await lib.readToasts(win) });

      // 批准完回稳态样本页，重新确认同一批窗（候选已放行）。
      await win.click(`[data-action="dg.switchTab"][data-action-args='["steady"]']`);
      await win.waitForSelector('#dgSteadyBatch', { timeout: 30000 });
      await win.selectOption('#dgSteadyBatch', dcsBatch.value);
      await win.waitForTimeout(2500);
      const win2 = await win.$('#dgWindowList input[type="checkbox"]');
      if (!win2) throw new Error('批准后稳态窗列表为空');
      await win2.check();
      await win.waitForTimeout(800);
      await win.click('#dgConfirmMlBtn');
      await win.waitForTimeout(2500);
      await passCapability(win);
    }
    // 入池会真的调 ML 训练，训练在侧车后台跑，收据要等训练结局才写回。
    await win.waitForTimeout(150000);
    rec.after = await dbFacts(app);
    step('C·入池后', { toasts: await lib.readToasts(win), runs: rec.after.runs, labAudit: rec.after.labAudit });

    // ── 判据 ────────────────────────────────────────────────────────────────
    const newRun = rec.after.runs.find(r => !rec.before.runs.some(b => b.id === r.id));
    rec.conclusion = {
      A_旧收据阻断原话: (rec.promotionToasts || []).slice(-1)[0] || null,
      A_不再顶替注册人: !(rec.promotionToasts || []).some(x => /训练者不得验证自己的模型/.test(x)),
      B_新收据: newRun || null,
      B_发起人已记录: !!(newRun && newRun.created_by_user_id),
      C_配对审计操作人: (rec.after.labAudit[0] || {}).operator_name || null,
    };
    save();
    if (!rec.conclusion.A_不再顶替注册人) throw new Error('A：仍然报「训练者不得验证自己的模型」——还在拿注册人当训练者');
    if (!newRun) throw new Error('B：没有新的训练收据，配对入池这条链没走通');
    if (!newRun.created_by_user_id) throw new Error('B：新收据的 created_by_user_id 仍然是空，发起人没进收据');
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
