/**
 * M7 闭环取证 · 预测 → 实绩台账，并让 M8 的「已核验标签」真的涨起来。
 *
 * 顺序（模型门里，张工操作——预测台账写的是验证侧的事实）：
 *   ① 打开「预测台账」→ 登记一条预测（值 + 区间）；
 *   ② 回填实绩 → 误差与区间覆盖由服务端现算；
 *   ③ 重新发起资格评估 → `verified_labels_by_target` 必须从 0 变成非 0。
 *
 * 判据：台账真的落行、实绩回填后误差非空、资格评估数到的已核验标签随之增加。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const SECOND = { username: 'zhanggong', password: 'CogniG2026Val', display: '张工' };
const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-prediction-ledger.json');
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
    registry: all("SELECT id,status,process_code FROM ml_model_registry WHERE status='active' ORDER BY id DESC LIMIT 1"),
    observations: all('SELECT id,target_field_code,predicted_value,predicted_lower,predicted_upper,actual_value,error_percent'
      + ' FROM prediction_observations ORDER BY created_at DESC LIMIT 5'),
    qualifications: all('SELECT id,qualification_status,engineering_complete,evidence_complete,validation_metrics_json,created_at'
      + ' FROM model_qualifications ORDER BY created_at DESC LIMIT 1'),
    audit: all("SELECT action_code,operator_name FROM audit_logs WHERE action_code LIKE 'PREDICTION_OBSERVATION%' ORDER BY id DESC LIMIT 4"),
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

async function ensureNoModal(win) {
  await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
  await win.waitForFunction(() => !document.getElementById('globalModal'), null, { timeout: 15000 }).catch(() => {});
  await win.waitForTimeout(400);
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

async function gotoGovernance(win) {
  await ensureNoModal(win);
  await lib.gotoPage(win, 'page-ml-monitor');
  await win.click(`[data-action="ml.switchTab"][data-action-args='["governance"]']`);
  await win.waitForSelector('#mlGovernanceList', { timeout: 30000 });
  await win.waitForTimeout(1500);
}

const labelsOf = (qual) => {
  if (!qual) return null;
  try {
    return JSON.parse(qual.validation_metrics_json).ml_readiness_derivation.readiness.verified_labels_by_target;
  } catch (e) { return null; }
};

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    rec.before = await dbFacts(app);
    const model = rec.before.registry[0];
    if (!model) throw new Error('装机库里没有 active 模型');
    rec.modelId = model.id;
    rec.labelsBefore = labelsOf(rec.before.qualifications[0]);
    step('库前态', { 模型: model, 台账行数: rec.before.observations.length, 已核验标签: rec.labelsBefore });

    await switchUser(win, SECOND.username, SECOND.password);
    await lib.captureToasts(win);
    await gotoGovernance(win);

    // ── ① 登记一条预测（值 + 区间）─────────────────────────────────────────
    await win.click(`[data-action="ml.predictionLedger"][data-action-args='[${rec.modelId}]']`);
    await win.waitForSelector('#mlPredTarget', { timeout: 20000 });
    rec.ledgerTargets = await win.evaluate(() => Array.from(document.querySelectorAll('#mlPredTarget option'))
      .map(o => o.value).filter(Boolean));
    if (!rec.ledgerTargets.length) throw new Error('台账里没有可选目标字段（门槛没冻结？）');
    // 复跑时用 LEDGER_TARGET_INDEX / LEDGER_VALUES 换一个目标与一组值，
    // 这样能看到**另一个目标**的已核验标签从 0 涨到 1，而不是同一条重复累加。
    const idx = Math.min(Number(process.env.LEDGER_TARGET_INDEX || 0) || 0, rec.ledgerTargets.length - 1);
    const values = (process.env.LEDGER_VALUES || '90,88,92').split(',').map(x => x.trim());
    const target = rec.ledgerTargets[idx];
    rec.target = target;
    rec.predictedValue = Number(values[0]);
    await win.selectOption('#mlPredTarget', target);
    await win.fill('#mlPredValue', values[0]);
    await win.fill('#mlPredLower', values[1]);
    await win.fill('#mlPredUpper', values[2]);
    await win.click(`[data-action="ml.submitPrediction"][data-action-args='[${rec.modelId}]']`);
    await win.waitForTimeout(2000);
    rec.recordCapability = await passCapability(win, SECOND.password);
    await win.waitForTimeout(2500);
    const afterRecord = await dbFacts(app);
    step('①登记预测', { toasts: (await lib.readToasts(win)).slice(-2), observations: afterRecord.observations.slice(0, 2) });
    if (!afterRecord.observations.some(o => o.target_field_code === target && o.predicted_value === rec.predictedValue)) {
      throw new Error('预测没有落进 prediction_observations');
    }

    // ── ② 回填实绩 ────────────────────────────────────────────────────────
    await win.waitForSelector('[data-action="ml.fillActual"]', { timeout: 20000 });
    await win.click('[data-action="ml.fillActual"]');
    await win.waitForSelector('#promptModalInput', { timeout: 20000 });
    await win.fill('#promptModalInput', String(process.env.LEDGER_ACTUAL || '91'));
    await win.click('[data-action="app.executePrompt"]');
    await win.waitForTimeout(2000);
    rec.actualCapability = await passCapability(win, SECOND.password);
    await win.waitForTimeout(2500);
    const afterActual = await dbFacts(app);
    step('②回填实绩', { toasts: (await lib.readToasts(win)).slice(-2), observations: afterActual.observations.slice(0, 2),
      audit: afterActual.audit });
    const filled = afterActual.observations.find(o => o.actual_value != null);
    if (!filled) throw new Error('实绩没有回填进台账');

    // ── ③ 重新发起资格评估：已核验标签必须涨 ────────────────────────────────
    await gotoGovernance(win);
    await win.click(`[data-action="ml.startQualification"][data-action-args='[${rec.modelId}]']`);
    await win.waitForSelector('#mlQualificationJson', { timeout: 20000 });
    await win.click(`[data-action="ml.submitQualification"][data-action-args='[${rec.modelId}]']`);
    await win.waitForTimeout(2000);
    await passCapability(win, SECOND.password);
    await win.waitForTimeout(3000);
    rec.after = await dbFacts(app);
    rec.labelsAfter = labelsOf(rec.after.qualifications[0]);
    step('③重评资格', { toasts: (await lib.readToasts(win)).slice(-1), 已核验标签: rec.labelsAfter,
      资格: rec.after.qualifications[0] && {
        status: rec.after.qualifications[0].qualification_status,
        engineering: rec.after.qualifications[0].engineering_complete,
        evidence: rec.after.qualifications[0].evidence_complete,
      } });

    const before = (rec.labelsBefore || {})[rec.target] || 0;
    const after = (rec.labelsAfter || {})[rec.target] || 0;
    rec.conclusion = {
      台账落行: !!filled,
      预测: { value: filled.predicted_value, lower: filled.predicted_lower, upper: filled.predicted_upper },
      实绩: filled.actual_value,
      误差百分比: filled.error_percent,
      已核验标签_前: before,
      已核验标签_后: after,
      资格状态: rec.after.qualifications[0] ? rec.after.qualifications[0].qualification_status : null,
      审计: rec.after.audit,
    };
    save();
    if (!(after > before)) throw new Error(`已核验标签没有增加（${before} → ${after}），M8 的证据没接通`);
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
