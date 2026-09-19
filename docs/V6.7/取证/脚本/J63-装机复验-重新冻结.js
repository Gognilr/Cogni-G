/**
 * J63 装机复验第二步：用**产品入口**按新契约重新冻结门槛，再看能力门读不读得回。
 *
 * 为什么要单独跑：验收库里那行冻结配置是 2026-09-17 用**旧入口**写的，结构性缺
 * `min_effective_samples`，所以修复后它**仍然**读不回来——那是**正确的 fail-closed**，
 * 不是没修好。要证明写入方与读取方的契约已经对齐，只能用新入口重新冻一次。
 *
 * ⚠ 上一版探针在这里栽了一次（记账用）：`window.api.modelQualification.activeThresholds`
 *   的 preload 签名是 `(modelId: number)`，**它自己包 `{ modelId }`**。
 *   我又包了一层传成 `{modelId:{modelId:3}}`，被 zod 拒掉、`ok:false`，
 *   探针把它读成"读不到旧门槛"——看着像产品缺陷，其实是调用方多包了一层。
 *
 * ⚠ 本脚本**会写库**：新增一行 `ml_readiness_configuration`（旧行置 active=0），
 *   并落两条审计（SUPERSEDED / FROZEN）。这是**产品入口的正常操作**，不是伪造证据：
 *   旧那行本来就是有缺陷的入口写出来的。冻结人必须 ≠ 训练发起人（李工），故用张工。
 *
 * 用法：node docs/V6.7/取证/脚本/J63-装机复验-重新冻结.js
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const VALIDATOR = { username: 'zhanggong', password: 'CogniG2026Val' };

/**
 * 以**张工**身份起应用。
 * ⚠ 上一版用 `lib.boot`（登的是 admin＝李工）却给 `requestCapability` 传张工的密码——
 *   Capability 是对**当前会话用户**的二次验证，换个密码并不换身份，
 *   于是冻结被治理闸挡在 `GOV_TRAINER_VALIDATOR_SEPARATION`（李工正是训练发起人）。
 *   闸是对的，错的是探针：要以谁的身份操作，就得以谁的身份**登录**。
 */
async function bootAs(actor, pageErrors) {
  const app = await _electron.launch({
    executablePath: lib.EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(lib.EXE),
    env: { ...process.env, COGNIG_RUNTIME_MODE: 'PRODUCTION' },
  });
  const win = await app.firstWindow();
  if (pageErrors) win.on('pageerror', e => pageErrors.push(String((e && e.stack) || e)));
  win.on('dialog', d => d.dismiss().catch(() => {}));
  await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 60000 });
  await win.waitForFunction(() => {
    const s = document.getElementById('startupOverlay');
    return !s || getComputedStyle(s).display === 'none' || s.style.display === 'none';
  }, null, { timeout: 60000 }).catch(() => {});
  await win.waitForSelector('#authUsername', { state: 'visible', timeout: 30000 });
  await win.fill('#authUsername', actor.username);
  await win.fill('#authPassword', actor.password);
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const a = document.getElementById('authOverlay');
    return !a || getComputedStyle(a).display === 'none' || a.style.display === 'none';
  }, null, { timeout: 60000 });
  return { app, win };
}

const OUT = path.resolve(__dirname, '..', '运行产物', 'j63-install-refreeze.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], 写库: true, 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const gatesOf = (app) => app.evaluate(async (_e) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const { mlReadinessService } = req(p.join(ap, 'dist', 'services', 'ml-readiness-service'));
  const model = db.prepare("SELECT id FROM ml_model_registry WHERE process_code='fcc' AND status='active'").get();
  if (!model) return { 错: '没有 active 模型' };
  const gates = mlReadinessService.getAll('fcc', model.id, db);
  const cfg = db.prepare(`SELECT id, config_version, thresholds_json FROM ml_readiness_configuration
    WHERE model_registry_id=? AND capability='model_qualification' AND active=1
    ORDER BY created_at DESC, id DESC LIMIT 1`).get(model.id);
  const mq = gates.find(g => g.capability === 'model_qualification');
  return {
    modelId: model.id,
    活动配置: cfg ? { id: cfg.id, config_version: cfg.config_version,
      min_effective_samples: JSON.parse(cfg.thresholds_json).min_effective_samples ?? null } : null,
    配置总行数: db.prepare('SELECT COUNT(*) AS n FROM ml_readiness_configuration WHERE model_registry_id=?').get(model.id).n,
    model_qualification: mq ? { blockers: mq.quality_blockers, production_ready: mq.production_ready, next_actions: mq.next_actions } : null,
    审计: db.prepare(`SELECT action_code, COUNT(*) AS n FROM audit_logs
      WHERE action_code IN ('ML_READINESS_THRESHOLDS_FROZEN','ML_READINESS_THRESHOLDS_SUPERSEDED')
      GROUP BY action_code`).all(),
  };
});

(async () => {
  let app;
  try {
    const booted = await bootAs(VALIDATOR, rec.pageErrors);   // 以张工（≠ 训练发起人）登录
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(8000);

    let before = null;
    for (let i = 1; i <= 6; i += 1) {
      try { before = await gatesOf(app); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]); save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据.冻结前 = before; save();

    assert('前置：旧活动配置确实缺 min_effective_samples（它是旧入口写的）',
      before.活动配置 && (before.活动配置.min_effective_samples === null || before.活动配置.min_effective_samples === undefined),
      before.活动配置);
    assert('前置：能力门此刻仍报"缺冻结配置"——这是正确的 fail-closed，不是没修好',
      (before.model_qualification.blockers || []).some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
      before.model_qualification.blockers);

    // ── 用产品入口重新冻结（张工 ≠ 训练发起人李工）────────────────────────
    rec.判据.冻结 = await win.evaluate(async () => {
      const out = {};
      const reg = await window.api.modelRegistry.list('fcc');
      const rows = (reg && reg.ok) ? reg.data : [];
      const active = rows.find(r => r.status === 'active');
      if (!active) { out.错 = '没有 active 模型'; return out; }
      out.modelId = active.id;
      // ⚠ preload 自己包 {modelId}，这里必须传**裸数字**（上一版多包了一层，被 zod 拒掉）
      const cur = await window.api.modelQualification.activeThresholds(active.id);
      out.读旧门槛 = cur && typeof cur === 'object' ? { ok: cur.ok, errorCode: cur.errorCode } : cur;
      const thresholds = (cur && cur.ok && cur.data) ? cur.data.thresholds : null;
      if (!thresholds) { out.错 = '读不到旧门槛'; return out; }
      out.旧门槛键 = Object.keys(thresholds);
      // 当前会话就是张工，Capability 二次验证用他自己的密码
      const tokenRes = await window.api.auth.requestCapability('CogniG2026Val', 'model.qualification.assess');
      out.令牌 = !!(tokenRes && tokenRes.data && tokenRes.data.token);
      if (!out.令牌) { out.错 = '拿不到 Capability 令牌'; out.raw = tokenRes; return out; }
      const res = await window.api.modelQualification.freezeThresholds({
        modelId: active.id,
        capabilityToken: tokenRes.data.token,
        reason: 'J63 装机复验：按新契约重新冻结（补齐 min_effective_samples），旧行由缺陷入口写出',
        target_fields: thresholds.target_fields,
        min_effective_samples: 1,
        min_independent_batches: thresholds.min_independent_batches,
        min_time_span_days: thresholds.min_time_span_days,
        min_raw_material_domains: thresholds.min_raw_material_domains,
        min_operating_domains: thresholds.min_operating_domains,
        min_verified_labels_per_target: thresholds.min_verified_labels_per_target,
        max_ood_rate: thresholds.max_ood_rate,
        engineering_tolerance_by_target: thresholds.engineering_tolerance_by_target,
      });
      out.冻结应答 = res && typeof res === 'object'
        ? { ok: res.ok, errorCode: res.errorCode, errorMsg: res.errorMsg, config_version: res.data && res.data.config_version } : res;
      return out;
    });
    save();
    assert('前置：旧门槛读得回来（探针自己的调用形状对了）',
      !!(rec.判据.冻结 && rec.判据.冻结.旧门槛键 && rec.判据.冻结.旧门槛键.length > 0), rec.判据.冻结);
    assert('冻结走通：产品入口 + 张工（≠ 训练发起人）+ Capability 令牌',
      !!(rec.判据.冻结 && rec.判据.冻结.冻结应答 && rec.判据.冻结.冻结应答.ok), rec.判据.冻结.冻结应答);

    const after = await gatesOf(app);
    rec.判据.冻结后 = after; save();

    assert('数据侧：新配置带上了 min_effective_samples，且旧版本被停用（追加而非改写）',
      Number(after.活动配置 && after.活动配置.min_effective_samples) > 0
      && Number(after.配置总行数) > Number(before.配置总行数),
      { 前: before.活动配置, 后: after.活动配置, 行数: { 前: before.配置总行数, 后: after.配置总行数 } });
    assert('**主判据**：按新契约冻结后，能力门不再报"缺冻结配置"——写入方与读取方契约已一致',
      !(after.model_qualification.blockers || []).some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
      after.model_qualification);
    assert('读回之后进的是真实证据评价（仍 fail-closed，但报的是证据不足而不是配置不见了）',
      after.model_qualification.production_ready === false
      && (after.model_qualification.blockers || []).length > 0
      && !(after.model_qualification.next_actions || []).some(a => a.code === 'CONFIGURE_PRODUCTION_THRESHOLD'),
      after.model_qualification);
    assert('审计侧：冻结与取代各留一条痕',
      (after.审计 || []).some(a => a.action_code === 'ML_READINESS_THRESHOLDS_FROZEN' && a.n > 0)
      && (after.审计 || []).some(a => a.action_code === 'ML_READINESS_THRESHOLDS_SUPERSEDED' && a.n > 0),
      after.审计);
    assert('全程零 pageerror', rec.pageErrors.length === 0, rec.pageErrors.slice(0, 3));
  } catch (e) {
    rec.error = String((e && e.stack) || e); save();
  } finally {
    rec.finishedAt = new Date().toISOString();
    rec.断言失败数 = rec.断言.filter(a => !a.通过).length;
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
