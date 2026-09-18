/**
 * M8 基线取证 · 「发起资格评估」在装机态到底说什么。
 *
 * 以张工（验证员，≠ 训练发起人李工）登录，对 active 模型走一遍资格评估，
 * 把产品自己的结论原样记下来：资格状态、缺失项、以及库里 `model_qualifications` 有没有落行。
 * 这一轮只取基线，不改任何东西——先知道产品说什么，再决定修什么。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const SECOND = { username: 'zhanggong', password: 'CogniG2026Val', display: '张工' };
const OUT = path.resolve(__dirname, '..', '运行产物', 'm8-qualification-baseline.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const readDb = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).all(...a);
  return {
    registry: one('SELECT id,training_run_evidence_id,status,process_code FROM ml_model_registry ORDER BY id DESC LIMIT 3'),
    qualifications: one('SELECT id,model_registry_id,qualification_status,engineering_complete,evidence_complete,'
      + 'validation_metrics_json,ood_metrics_json,created_at FROM model_qualifications ORDER BY created_at DESC LIMIT 3'),
    validationRuns: one('SELECT model_registry_id,validation_type,pass,executed_by FROM model_validation_runs'),
    readinessConfig: one('SELECT process_code,model_registry_id,capability,active FROM ml_readiness_configuration'),
    predictionObservations: one('SELECT COUNT(*) n FROM prediction_observations'),
    batches: one("SELECT COUNT(*) n, COUNT(DISTINCT product_code) domains FROM production_batches"
      + " WHERE process_code='fcc' AND status NOT IN ('test','simulated')"),
    materialLots: one('SELECT COUNT(DISTINCT l.material_lot_id) n FROM batch_material_links l'
      + " JOIN production_batches b ON b.id=l.batch_id WHERE b.process_code='fcc'"),
  };
});

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 4; i += 1) {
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

async function switchUser(win, username, password) {
  await win.click('#userBarTrigger');
  await win.waitForTimeout(800);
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

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await booted.win.waitForTimeout(4000);   // 让主进程把启动期的查询跑完，避免 busy
    rec.before = await dbFacts(app);
    const active = rec.before.registry.find(r => r.status === 'active') || rec.before.registry[0];
    if (!active) throw new Error('注册表里没有模型');
    rec.modelId = active.id;
    step('库前态', { 模型: active, 资格记录数: rec.before.qualifications.length,
      验证记录数: rec.before.validationRuns.length, 冻结配置数: rec.before.readinessConfig.length,
      预测观测: rec.before.predictionObservations, 批次: rec.before.batches, 原料批: rec.before.materialLots });

    // 资格评估要求评估人 ≠ 训练发起人，所以换张工。
    await switchUser(win, SECOND.username, SECOND.password);
    await lib.captureToasts(win);
    await lib.gotoPage(win, 'page-ml-monitor');
    await win.click(`[data-action="ml.switchTab"][data-action-args='["governance"]']`);
    await win.waitForSelector('#mlGovernanceList', { timeout: 30000 });
    await win.waitForTimeout(1500);

    // 「发起资格评估」→ 模板 JSON 原样提交（模板本身就是产品给的默认值）。
    await win.click(`[data-action="ml.startQualification"][data-action-args='[${rec.modelId}]']`);
    await win.waitForSelector('#mlQualificationJson', { timeout: 20000 });
    rec.template = await win.evaluate(() => (document.getElementById('mlQualificationJson') || {}).value || '');
    await win.click(`[data-action="ml.submitQualification"][data-action-args='[${rec.modelId}]']`);
    await win.waitForTimeout(2000);
    rec.capability = await passCapability(win, SECOND.password);
    await win.waitForTimeout(3000);
    rec.after = await dbFacts(app);
    step('提交模板资格评估', { toasts: await lib.readToasts(win), qualifications: rec.after.qualifications });

    rec.conclusion = {
      资格记录落行: rec.after.qualifications.length > rec.before.qualifications.length,
      最新资格: rec.after.qualifications[0] || null,
      产品提示: (await lib.readToasts(win)).slice(-1)[0] || null,
    };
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
