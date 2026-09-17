/**
 * M6 装机全链复验：第三批 LIMS → 配对入池（新侧车，带技能分）→ 走模型注册闸。
 *
 * 验三件事：
 *   ① J33：收据里带逐折技能分/基线/折内 σ/有效分组数（旧侧车训的收据没有这些）。
 *   ② J34：收据的 training_config_json 带特征/目标声明（修复前这里是空的）。
 *   ③ M6：注册闸到底放行还是阻断——**以产品原话为准**，不按我的推断写结论。
 */
const fs = require('fs');
const path = require('path');
const lib = require('E:/GitHub/Cogni-G/docs/V6.7/取证/真机取证引导库.js');

const OUT = 'E:/GitHub/Cogni-G/docs/V6.7/取证/运行产物/m6chain3.json';
const LIMS = 'E:/cg-testdata-fcc/LIMS-FCC-化验记录-第五批.csv';
const MAP = {
  '催化汽油辛烷值RON': 'fcc_prod_gasoline_ron',
  '催化汽油硫含量': 'fcc_prod_gasoline_sulfur',
  'LCO密度(20℃)': 'fcc_prod_lco_density',
  'LCO十六烷指数': 'fcc_prod_lco_cetane',
  '液化气C3+C4含量': 'fcc_prod_lpg_c3c4',
  '油浆密度': 'fcc_prod_slurry_density',
  '油浆灰分': 'fcc_prod_slurry_ash',
};

const rec = { pageErrors: [], steps: [], toasts: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const body = win => win.evaluate(() => {
  const el = document.getElementById('dgTabContent');
  return el ? el.innerText.slice(0, 2000) : null;
});

(async () => {
  const { app, win } = await lib.boot(rec.pageErrors);
  try {
    await lib.captureToasts(win);

    // ── ① 清空数据池（走产品按钮），让新池只含本轮口径 ────────────────────
    await lib.gotoPage(win, 'page-ml-monitor');
    await win.waitForTimeout(6000);
    await win.evaluate(() => {
      const s = document.getElementById('mlProcessSelect');
      const opt = s && (Array.from(s.options).find(o => o.value === 'fcc')
        || Array.from(s.options).find(o => /fcc/i.test(o.textContent)));
      if (opt) { s.value = opt.value; s.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    await win.waitForTimeout(5000);
    await win.click('#btnClearData');
    await win.waitForTimeout(1500);
    await win.click('.modal button:has-text("确认")');
    await win.waitForTimeout(12000);
    rec.steps.push('已清空 fcc 数据池');
    save();

    // ── ② 导入第三批 LIMS ────────────────────────────────────────────────
    await lib.stubOpenDialog(app, LIMS);
    await lib.gotoDataGateway(win);
    await win.evaluate(() => window.dgSwitchTab('pipeline'));
    await win.waitForTimeout(3500);
    await win.click('button:has-text("导入 LIMS 化验文件")');
    await win.waitForTimeout(9000);
    const items = await win.evaluate(() => Array.from(document.querySelectorAll('[data-dg-lims-item]'))
      .map(el => el.getAttribute('data-dg-lims-item')));
    for (const item of items) {
      const code = MAP[item];
      if (!code) continue;
      await win.evaluate(({ item: it, code: cd }) => {
        const el = document.querySelector(`[data-dg-lims-item="${it.replace(/"/g, '\\"')}"]`);
        if (el) { el.value = cd; el.dispatchEvent(new Event('change', { bubbles: true })); }
      }, { item, code });
    }
    const refresh = await win.$('button:has-text("按所选字段重新预览")');
    if (refresh) { await refresh.click(); await win.waitForTimeout(8000); }
    await win.evaluate(() => {
      const el = document.getElementById('dgLimsDeclaredAt');
      if (el) { el.value = '2026-06-21T13:00'; el.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    const importBtn = await win.$('button:has-text("确认导入 LIMS 化验")');
    if (importBtn && !(await importBtn.isDisabled())) { await importBtn.click(); await win.waitForTimeout(15000); }
    rec.steps.push('第三批 LIMS 已导入');
    save();

    // ── ③ 配对入池（触发训练；B 级需批准则批准后重来）─────────────────────
    const commitOnce = async () => {
      await win.evaluate(() => window.dgSwitchTab('pairing'));
      await win.waitForTimeout(5000);
      await win.click('button:has-text("预览配对")');
      await win.waitForTimeout(40000);
      const counts = await win.evaluate(() => ({
        paired: ((window._dgPairResult && window._dgPairResult.paired) || []).length,
        already: window._dgPairResult && window._dgPairResult.already_paired,
      }));
      const btn = await win.$('#dgPairCommitBtn');
      const disabled = btn ? await btn.isDisabled() : true;
      if (btn && !disabled) { await btn.click(); await win.waitForTimeout(90000); }
      return { counts, clicked: !!(btn && !disabled) };
    };
    rec.commit1 = await commitOnce();
    rec.toasts = await lib.readToasts(win);
    save();

    if ((rec.toasts || []).some(t => /批准|准入|阻断/.test(t))) {
      await win.evaluate(() => window.dgSwitchTab('quality'));
      await win.waitForTimeout(8000);
      await win.evaluate(() => {
        const sels = Array.from(document.querySelectorAll('select.gw-select'));
        const target = sels.find(s => Array.from(s.options).some(o => /·\s*fcc\s*·/.test(o.textContent)));
        if (!target) return;
        const opt = Array.from(target.options).find(o => /·\s*fcc\s*·/.test(o.textContent));
        target.value = opt.value; target.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await win.waitForTimeout(6000);
      const approve = await win.$('button:has-text("专家批准进正式训练")');
      if (approve) {
        await approve.click();
        await win.waitForTimeout(2500);
        await win.fill('#dgQApproveNote', 'M6 复验：验证 J33 技能分与 J34 训练配置声明');
        await win.click('button:has-text("确认批准")');
        await win.waitForTimeout(9000);
      }
      rec.commit2 = await commitOnce();
      rec.toasts = await lib.readToasts(win);
      save();
    }

    // ── ④ 读新收据 + 走注册闸（产品原话为准）──────────────────────────────
    rec.m6 = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p2 = req('path');
      const db = req(p2.join(ap, 'dist', 'main', 'database')).getDatabase();
      const row = db.prepare(
        "SELECT id, training_run_id, status, training_config_json, training_metrics_json"
        + " FROM model_training_runs ORDER BY id DESC LIMIT 1").get();
      const out = { run: row && { id: row.id, rid: row.training_run_id, status: row.status } };
      try { out.config = JSON.parse(row.training_config_json || '{}'); } catch (e) { out.config = String(e); }
      try {
        const m = JSON.parse(row.training_metrics_json || '{}');
        out.targets = {};
        for (const [k, v] of Object.entries(m)) {
          if (v && typeof v === 'object' && 'r2' in v) {
            out.targets[k] = {
              r2: v.r2, skill_score: v.skill_score, per_fold: v.skill_score_per_fold,
              neg_folds: v.skill_negative_folds, groups: v.validation_groups,
              baseline: v.baseline && v.baseline.mae_per_fold,
              fold_std: v.fold_label_std, label_std: v.label_std,
              mode: v.validation_mode, avail: v.validation_available,
              acceptance: v.acceptance && { rule: v.acceptance.rule, passed: v.acceptance.passed, reason: v.acceptance.reason_code },
            };
          }
        }
      } catch (e) { out.targets = String(e); }
      try {
        const reg = req(p2.join(ap, 'dist', 'services', 'model-registry-service')).modelRegistryService;
        try {
          const model = reg.registerCandidate(row.id, { name: 'M6 复验', userId: null });
          out.registry = { ok: true, modelId: model && model.id, status: model && model.status };
        } catch (e) { out.registry = { ok: false, error: String((e && e.message) || e) }; }
      } catch (e) { out.registry = { loadError: String((e && e.message) || e) }; }
      return out;
    });
    save();
  } catch (e) { rec.error = String((e && e.stack) || e); save(); }
  finally {
    try { rec.toasts = await lib.readToasts(win); } catch (e) { void e; }
    save();
    try { await app.close(); } catch (e) { void e; }
    await new Promise(r => setTimeout(r, 3000));
    try { rec.db = lib.snapshotDb(path.dirname(OUT) + '/snapm6'); } catch (e) { rec.dbErr = String(e); }
    save();
  }
  lib.finish(rec.error ? 1 : 0);
})();
