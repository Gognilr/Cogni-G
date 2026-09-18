/**
 * M8 闭环取证 · 把 active 模型走到资格评估，全程走界面、两个真人。
 *
 * 顺序（都在模型门里）：
 *   ① 张工「预声明门槛」冻结一组阈值（J40 之前这张表只有种子工厂写过，产品无入口）；
 *   ② 张工「登记验证记录」把五类验证各登记一条（快照哈希 = 训练数据集哈希，界面已预填）；
 *   ③ 张工「发起资格评估」提交（模板的证据索引也已按数据集哈希预填）。
 *
 * 判据不是"变成 QUALIFIED"——资格是否达成取决于**真实生产事实**（批次/原料域/已核验标签）。
 * 判据是：资格账真的落行、六门按服务端事实逐项判定、缺什么说得清楚，
 * 而且**不会被界面自报的 readiness_evidence 糊弄成 QUALIFIED**。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const SECOND = { username: 'zhanggong', password: 'CogniG2026Val', display: '张工' };
const VAL_TYPES = ['TIME_HOLDOUT', 'BATCH_HOLDOUT', 'OOD', 'ENGINEERING_TOLERANCE', 'SHADOW'];
const OUT = path.resolve(__dirname, '..', '运行产物', 'm8-qualification.json');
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
    registry: all('SELECT id,training_run_evidence_id,status,process_code,dataset_sha256 FROM ml_model_registry ORDER BY id DESC LIMIT 3'),
    thresholds: all('SELECT id,model_registry_id,config_version,active,created_by_name FROM ml_readiness_configuration ORDER BY id DESC LIMIT 3'),
    validationRuns: all('SELECT model_registry_id,validation_type,pass,executed_by,dataset_snapshot_id FROM model_validation_runs ORDER BY rowid DESC LIMIT 6'),
    qualifications: all('SELECT id,model_registry_id,qualification_status,engineering_complete,evidence_complete,'
      + 'validation_metrics_json,created_at FROM model_qualifications ORDER BY created_at DESC LIMIT 2'),
    audit: all("SELECT action_code,operator_name FROM audit_logs WHERE action_code LIKE 'ML_READINESS_%' OR action_code LIKE 'MODEL_QUALIFICATION%'"
      + ' ORDER BY id DESC LIMIT 5'),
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

async function ensureNoModal(win) {
  await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
  await win.waitForFunction(() => !document.getElementById('globalModal'), null, { timeout: 15000 })
    .catch(() => {});
  await win.waitForTimeout(400);
}

async function gotoGovernance(win) {
  await ensureNoModal(win);
  await lib.gotoPage(win, 'page-ml-monitor');
  await win.click(`[data-action="ml.switchTab"][data-action-args='["governance"]']`);
  await win.waitForSelector('#mlGovernanceList', { timeout: 30000 });
  await win.waitForTimeout(1500);
}

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    rec.before = await dbFacts(app);
    const model = rec.before.registry.find(r => r.status === 'active') || rec.before.registry[0];
    if (!model) throw new Error('注册表里没有模型');
    rec.modelId = model.id;
    rec.datasetSha256 = model.dataset_sha256;
    step('库前态', { 模型: model, 冻结门槛: rec.before.thresholds, 验证记录: rec.before.validationRuns.length });

    // 资格相关操作都要求 ≠ 训练发起人（李工），所以换张工。
    await switchUser(win, SECOND.username, SECOND.password);
    await lib.captureToasts(win);
    await gotoGovernance(win);

    // ── ① 预声明门槛 ────────────────────────────────────────────────────────
    await win.click(`[data-action="ml.freezeThresholds"][data-action-args='[${rec.modelId}]']`);
    await win.waitForSelector('#mlThresholdsJson', { timeout: 20000 });
    const targets = await app.evaluate(async (_electron, modelId) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const row = db.prepare(`SELECT run.training_config_json cfg FROM ml_model_registry registry
        INNER JOIN model_training_runs run ON run.id=registry.training_run_evidence_id WHERE registry.id=?`).get(modelId);
      try { return JSON.parse(row.cfg || '{}').target_field_codes || []; } catch (e) { return []; }
    }, rec.modelId);
    if (!targets.length) throw new Error('训练收据里没有目标字段，门槛无从声明');
    rec.targets = targets;
    const thresholds = {
      reason: 'M8 装机复验：按首客 FCC 三批次/14 天口径预声明，OOD 上限 0.1',
      target_fields: targets,
      min_independent_batches: 3,
      min_time_span_days: 14,
      min_raw_material_domains: 1,
      min_operating_domains: 1,
      min_verified_labels_per_target: 30,
      max_ood_rate: 0.1,
      engineering_tolerance_by_target: Object.fromEntries(targets.map(t => [t, 1])),
    };
    await win.evaluate((text) => {
      const el = document.getElementById('mlThresholdsJson');
      if (el) el.value = text;
    }, JSON.stringify(thresholds, null, 2));
    await win.click(`[data-action="ml.submitThresholds"][data-action-args='[${rec.modelId}]']`);
    await win.waitForTimeout(2000);
    rec.freezeCapability = await passCapability(win, SECOND.password);
    await win.waitForTimeout(2500);
    const afterFreeze = await dbFacts(app);
    step('①冻结门槛', { toasts: await lib.readToasts(win), thresholds: afterFreeze.thresholds });
    if (!afterFreeze.thresholds.some(t => t.model_registry_id === rec.modelId && t.active === 1)) {
      throw new Error('门槛没有冻结进 ml_readiness_configuration');
    }

    // ── ② 五类验证各登记一条（快照哈希 = 数据集哈希，界面已预填）──────────────
    for (const type of VAL_TYPES) {
      await gotoGovernance(win);
      await win.click(`[data-action="ml.recordValidationRun"][data-action-args='[${rec.modelId},"${model.process_code}"]']`);
      await win.waitForSelector('#mlValType', { timeout: 20000 });
      await win.selectOption('#mlValType', type);
      await win.waitForTimeout(600);
      const snapshot = await win.evaluate(() => (document.getElementById('mlValSnapshot') || {}).value || '');
      if (snapshot !== rec.datasetSha256) {
        await win.fill('#mlValSnapshot', rec.datasetSha256);
      }
      // 每种验证类型要填的指标不同（产品会逐项校验，填不全就拒登记）：
      //   TIME/BATCH_HOLDOUT → 各目标 MAE；ENGINEERING_TOLERANCE → 各目标最大允许误差；
      //   OOD → 观测 OOD 比例；SHADOW → 样本数/失败率/约束违规率/建议写入次数。
      // 第一次跑只填了 OOD，另外四类被产品如实拒掉——五门里只有一门亮。
      await win.evaluate((kind) => {
        const setValue = (el, value) => {
          if (!el) return;
          el.value = String(value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        if (kind === 'OOD') {
          setValue(document.getElementById('mlValOodRate'), '0.02');
          return;
        }
        if (kind === 'SHADOW') {
          setValue(document.getElementById('mlValShadowSamples'), '120');
          setValue(document.getElementById('mlValShadowFailureRate'), '0');
          setValue(document.getElementById('mlValShadowConstraintRate'), '0');
          setValue(document.getElementById('mlValShadowRecWritten'), '0');
          return;
        }
        // 逐目标数值：MAE 取本次折外实测量级，容差取预声明门槛同量级。
        const boxes = Array.from(document.querySelectorAll('.mlValTargetInput'));
        boxes.forEach(box => setValue(box, kind === 'ENGINEERING_TOLERANCE' ? '1' : '0.5'));
      }, type);
      rec.valFieldCount = await win.evaluate(() => document.querySelectorAll('.mlValTargetInput').length);
      await win.click(`[data-action="ml.submitValidationRun"][data-action-args='[${rec.modelId},"${model.process_code}"]']`);
      await win.waitForTimeout(2000);
      await passCapability(win, SECOND.password);
      await win.waitForTimeout(2000);
      step('②登记验证·' + type, { toasts: (await lib.readToasts(win)).slice(-2), 目标输入框: rec.valFieldCount });
    }
    const afterRuns = await dbFacts(app);
    step('②登记五类验证', { toasts: await lib.readToasts(win), validationRuns: afterRuns.validationRuns });

    // ── ③ 发起资格评估（模板证据索引已预填）────────────────────────────────
    await gotoGovernance(win);
    await win.click(`[data-action="ml.startQualification"][data-action-args='[${rec.modelId}]']`);
    await win.waitForSelector('#mlQualificationJson', { timeout: 20000 });
    rec.templatePrefill = await win.evaluate(() => (document.getElementById('mlQualificationJson') || {}).value || '');
    await win.click(`[data-action="ml.submitQualification"][data-action-args='[${rec.modelId}]']`);
    await win.waitForTimeout(2000);
    rec.assessCapability = await passCapability(win, SECOND.password);
    await win.waitForTimeout(3000);
    rec.after = await dbFacts(app);
    const latest = rec.after.qualifications[0] || null;
    let gates = {};
    try { gates = JSON.parse(latest ? latest.validation_metrics_json : '{}'); } catch (e) { gates = {}; }
    step('③资格评估', { toasts: await lib.readToasts(win), 资格: latest && {
      status: latest.qualification_status, engineering: latest.engineering_complete, evidence: latest.evidence_complete,
    } });

    rec.conclusion = {
      资格记录落行: !!latest,
      资格状态: latest ? latest.qualification_status : null,
      工程验证完成: latest ? !!latest.engineering_complete : null,
      证据完成: latest ? !!latest.evidence_complete : null,
      六门: Object.fromEntries(['DATA', ...VAL_TYPES].map(k => [k, gates[k] ? gates[k].passed : null])),
      服务端算出的就绪事实: gates.ml_readiness_derivation ? gates.ml_readiness_derivation.readiness : null,
      冻结门槛: gates.ml_readiness_configuration || null,
      审计: rec.after.audit,
    };
    save();
    if (!latest) throw new Error('资格评估没有落行');
    if (latest.qualification_status === 'QUALIFIED' && !latest.evidence_complete) {
      throw new Error('证据未完成却给出了 QUALIFIED —— 伪造资格');
    }
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
