/**
 * J63 / J65 / J66 装机复验（真机，新包）。
 *
 * 门在临时库上全绿不等于装机态生效——本轮改的又正好是**启动期审计写入**，
 * 所以必须在真机上看两件事：
 *   A. **全新库**：链从第一行起就连得上（`verifyChain().ok === true 且 verified === total`）。
 *      这一段用**第二个应用实例 + 独立 `--user-data-dir`** 跑，不碰验收库。
 *   B. **既有验收库**：
 *      · J66——C3 的原始现场 `task_field` 下钻，现在必须查得到血缘（此前恒空）；
 *      · J65——存量断链**不修复**（回填必须拒绝夹层），但**新写入不得再从创世分叉**；
 *      · J63——旧那行冻结配置是用旧入口写的、仍缺 `min_effective_samples`，
 *        所以能力门**仍应 fail-closed**（这是正确行为）；用产品入口重新冻结一次后必须读得回来。
 *        ⚠ 冻结人不得是训练发起人：李工是训练发起人，故用**张工**。
 *
 * 用法：node docs/V6.7/取证/脚本/J63J65J66-装机复验.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { _electron } = require('playwright');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'j63-j65-j66-install-recheck.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const withTimeout = (p, ms, label) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms)),
]);

/** A 段：独立 userData 起一次，只看新库的链。不登录（主进程探针不需要会话）。 */
async function freshDbCheck() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j65-fresh-'));
  let app = null;
  try {
    app = await withTimeout(_electron.launch({
      executablePath: lib.EXE,
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${tmp}`],
      cwd: path.dirname(lib.EXE),
      env: { ...process.env, COGNIG_RUNTIME_MODE: 'PRODUCTION' },
    }), 120000, '新库实例启动');
    await withTimeout(app.firstWindow(), 120000, '新库实例首窗');
    // 启动期审计（运行模式初始化 + 演示种子阻断）都已写完，此刻正是旧缺陷的断点时刻
    await new Promise(r => setTimeout(r, 12000));
    return await app.evaluate(async (_electron2) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const dbMod = req(p.join(ap, 'dist', 'main', 'database'));
      const db = dbMod.getDatabase();
      const { auditRepository } = req(p.join(ap, 'dist', 'repositories', 'audit-repository'));
      const chain = auditRepository.verifyChain();
      const rows = db.prepare('SELECT id, action_code, prev_hash, entry_hash FROM audit_logs ORDER BY id').all();
      // 再写一条业务审计，确认写入路径也维持链
      auditRepository.writeAuditLog({
        action_code: 'J65_INSTALL_RECHECK', action_target_type: 'system', operator_name: '装机复验',
      }, db);
      const after = auditRepository.verifyChain();
      return {
        userDataPath: req('electron').app.getPath('userData'),
        链: chain, 写入后: after,
        行数: rows.length,
        无链字段行数: rows.filter(r => !r.prev_hash || !r.entry_hash).length,
        创世锚行: rows.filter(r => r.prev_hash === dbMod.AUDIT_CHAIN_GENESIS).map(r => ({ id: r.id, action_code: r.action_code })),
        头五行: rows.slice(0, 5).map(r => ({ id: r.id, action_code: r.action_code, prev12: (r.prev_hash || '').slice(0, 12), entry12: (r.entry_hash || '').slice(0, 12) })),
      };
    });
  } finally {
    try { if (app) await app.close(); } catch (e) { void e; }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { void e; }
  }
}

/** B 段：既有验收库。J66 只读复验 + J65 存量态 + J63 重新冻结。 */
const realDbProbe = (app) => app.evaluate(async (_electron2) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const dbMod = req(p.join(ap, 'dist', 'main', 'database'));
  const db = dbMod.getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const { auditRepository } = req(p.join(ap, 'dist', 'repositories', 'audit-repository'));
  const provenance = req(p.join(ap, 'dist', 'services', 'data-provenance-service'));
  const { mlReadinessService } = req(p.join(ap, 'dist', 'services', 'ml-readiness-service'));
  const out = {};

  // ── J66：C3 的原始现场。取一条真实建议的 task_id + 字段码去下钻。
  const recs = all(`SELECT id, task_id, action_target_code FROM recommendations
    WHERE action_target_code IS NOT NULL ORDER BY id DESC LIMIT 5`);
  out.建议样例 = recs;
  out.J66 = recs.slice(0, 3).map(r => {
    const key = `${r.task_id}::${r.action_target_code}`;
    let rows = [];
    let err = null;
    try { rows = provenance.listLineageByEntity('task_field', key, db); } catch (e) { err = String(e.message).slice(0, 200); }
    return {
      下钻键: key, 行数: rows.length, 错: err,
      首行: rows[0] ? { entityType: rows[0].entityType, entityId: rows[0].entityId, fieldCode: rows[0].fieldCode, valueKind: rows[0].valueKind } : null,
    };
  });
  // 反向对照：不存在的字段必须回空
  out.J66反向 = provenance.listLineageByEntity('task_field',
    `${recs[0] ? recs[0].task_id : 1}::__not_a_field__`, db).length;

  // ── J65：存量库的实况
  out.J65 = { 链前: auditRepository.verifyChain() };
  out.J65.回填 = dbMod.backfillAuditChain(db);
  const maxBefore = one('SELECT MAX(id) AS v FROM audit_logs').v;
  auditRepository.writeAuditLog({
    action_code: 'J65_INSTALL_RECHECK', action_target_type: 'system', operator_name: '装机复验',
  }, db);
  const newRow = one('SELECT id, prev_hash, entry_hash FROM audit_logs WHERE id>?', maxBefore);
  out.J65.新写入 = newRow ? {
    id: newRow.id,
    prev是创世锚: newRow.prev_hash === dbMod.AUDIT_CHAIN_GENESIS,
    有entry_hash: !!newRow.entry_hash,
    prev12: (newRow.prev_hash || '').slice(0, 12),
  } : null;
  out.J65.上一行entry12 = (one('SELECT entry_hash FROM audit_logs WHERE id=?', maxBefore) || {}).entry_hash;
  out.J65.链后 = auditRepository.verifyChain();

  // ── J63：旧配置仍缺字段 ⇒ 仍应 fail-closed（正确行为）
  const model = one("SELECT id FROM ml_model_registry WHERE process_code='fcc' AND status='active'");
  out.J63 = { modelId: model ? model.id : null };
  const cfg = model ? one(`SELECT id, thresholds_json FROM ml_readiness_configuration
    WHERE model_registry_id=? AND capability='model_qualification' AND active=1`, model.id) : null;
  out.J63.旧配置缺字段 = cfg ? !(JSON.parse(cfg.thresholds_json).min_effective_samples > 0) : null;
  const gates = model ? mlReadinessService.getAll('fcc', model.id, db) : [];
  const pick = key => gates.find(g => g.capability === key);
  out.J63.重新冻结前 = {
    model_qualification: pick('model_qualification') ? pick('model_qualification').quality_blockers : null,
    ml_train: pick('ml_train') ? pick('ml_train').quality_blockers : null,
  };
  return out;
});

/** B 段第二步：用产品入口重新冻结（张工 ≠ 训练发起人李工），再看能力门读不读得回。 */
const refreeze = (win) => win.evaluate(async () => {
  const out = {};
  const reg = await window.api.modelRegistry.list('fcc');
  const rows = (reg && reg.ok) ? reg.data : [];
  const active = rows.find(r => r.status === 'active');
  out.modelId = active ? active.id : null;
  if (!active) { out.错 = '没有 active 模型'; return out; }
  const cur = await window.api.modelQualification.activeThresholds({ modelId: active.id });
  const thresholds = (cur && cur.ok && cur.data) ? cur.data.thresholds : null;
  out.旧门槛键 = thresholds ? Object.keys(thresholds) : null;
  if (!thresholds) { out.错 = '读不到旧门槛'; return out; }
  const tokenRes = await window.api.auth.requestCapability('CogniG2026Val', 'model.qualification.assess');
  out.令牌 = !!(tokenRes && tokenRes.data && tokenRes.data.token);
  if (!out.令牌) { out.错 = '拿不到 Capability 令牌'; out.raw = tokenRes; return out; }
  const input = {
    modelId: active.id,
    capabilityToken: tokenRes.data.token,
    reason: 'J63 装机复验：按新契约重新冻结（补齐 min_effective_samples）',
    target_fields: thresholds.target_fields,
    min_effective_samples: 1,
    min_independent_batches: thresholds.min_independent_batches,
    min_time_span_days: thresholds.min_time_span_days,
    min_raw_material_domains: thresholds.min_raw_material_domains,
    min_operating_domains: thresholds.min_operating_domains,
    min_verified_labels_per_target: thresholds.min_verified_labels_per_target,
    max_ood_rate: thresholds.max_ood_rate,
    engineering_tolerance_by_target: thresholds.engineering_tolerance_by_target,
  };
  const res = await window.api.modelQualification.freezeThresholds(input);
  out.冻结应答 = res && typeof res === 'object' ? { ok: res.ok, errorCode: res.errorCode, errorMsg: res.errorMsg } : res;
  return out;
});

(async () => {
  let app;
  try {
    // ══ A 段：新库 ══
    rec.判据.A_新库 = await freshDbCheck(); save();
    const A = rec.判据.A_新库;
    assert('A 前置：新库确实写了启动期审计（否则链判据恒真）', Number(A.行数) > 0,
      { 行数: A.行数, 头五行: A.头五行 });
    assert('A **主判据**：全新库的审计链从第一行起完整（旧缺陷下这里必断）',
      A.链 && A.链.ok === true && A.链.verified === A.链.total, A.链);
    assert('A 无未封链行（NULL 链字段是断链的唯一源头）', Number(A.无链字段行数) === 0, A.无链字段行数);
    assert('A 只有第一行的 prev 等于创世锚（其余等于创世锚即分叉过）',
      Array.isArray(A.创世锚行) && A.创世锚行.length === 1, A.创世锚行);
    assert('A 再写一条业务审计后链仍完整（写入路径也维持链）',
      A.写入后 && A.写入后.ok === true && A.写入后.verified === A.写入后.total, A.写入后);

    // ══ B 段：既有验收库 ══
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(8000);
    let facts = null;
    for (let i = 1; i <= 6; i += 1) {
      try { facts = await realDbProbe(app); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]); save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据.B_验收库 = facts; save();

    assert('B 前置：库里有带字段码的建议（J66 下钻的候选集非空）',
      Array.isArray(facts.建议样例) && facts.建议样例.length > 0, facts.建议样例);
    assert('B · J66 **主判据**：C3 的原始现场 task_field 下钻现在查得到血缘（此前恒空）',
      (facts.J66 || []).some(x => Number(x.行数) > 0), facts.J66);
    assert('B · J66 反向对照：不存在的字段仍回空（没退化成"查全部"）',
      Number(facts.J66反向) === 0, facts.J66反向);

    assert('B · J65 存量断链**不修复**：回填对夹层如实拒绝（不重写历史）',
      facts.J65.回填 && facts.J65.回填.refused === 'INTERLEAVED_FILLED_ROWS' && facts.J65.回填.filled === 0,
      facts.J65.回填);
    assert('B · J65 **主判据**：新写入不再从创世锚分叉，且落地即封链',
      facts.J65.新写入 && facts.J65.新写入.prev是创世锚 === false && facts.J65.新写入.有entry_hash === true,
      { 新写入: facts.J65.新写入, 上一行entry12: (facts.J65.上一行entry12 || '').slice(0, 12) });
    assert('B · J65 断点成因已指名（只回 id 等于没报）',
      !!(facts.J65.链后 && facts.J65.链后.broken_reason), facts.J65.链后);

    assert('B · J63 前置：旧那行冻结配置确实缺 min_effective_samples（它是用旧入口写的）',
      facts.J63.旧配置缺字段 === true, facts.J63);
    assert('B · J63 正确的 fail-closed：旧配置读不回来时仍报"缺冻结配置"，不得静默放行',
      (facts.J63.重新冻结前.model_qualification || []).some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
      facts.J63.重新冻结前.model_qualification);
    assert('B · J63 原因码分型：无冻结入口的能力报 ENTRY_UNAVAILABLE，不报"管理员还没配"',
      (facts.J63.重新冻结前.ml_train || []).some(b => b.code === 'PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE')
      && !(facts.J63.重新冻结前.ml_train || []).some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
      facts.J63.重新冻结前.ml_train);

    // 用产品入口重新冻结（张工），再看能力门
    rec.判据.B_重新冻结 = await refreeze(win); save();
    assert('B · J63 重新冻结走通（产品入口 + 张工 ≠ 训练发起人）',
      !!(rec.判据.B_重新冻结 && rec.判据.B_重新冻结.冻结应答 && rec.判据.B_重新冻结.冻结应答.ok),
      rec.判据.B_重新冻结);

    rec.判据.B_冻结后 = await app.evaluate(async (_e) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const { mlReadinessService } = req(p.join(ap, 'dist', 'services', 'ml-readiness-service'));
      const model = db.prepare("SELECT id FROM ml_model_registry WHERE process_code='fcc' AND status='active'").get();
      const gates = mlReadinessService.getAll('fcc', model.id, db);
      const mq = gates.find(g => g.capability === 'model_qualification');
      const cfg = db.prepare(`SELECT thresholds_json FROM ml_readiness_configuration
        WHERE model_registry_id=? AND capability='model_qualification' AND active=1`).get(model.id);
      return {
        新配置有该字段: cfg ? JSON.parse(cfg.thresholds_json).min_effective_samples : null,
        model_qualification: mq ? { blockers: mq.quality_blockers, production_ready: mq.production_ready, next: mq.next_actions } : null,
      };
    });
    save();
    assert('B · J63 **主判据**：按新契约冻结后，能力门不再报"缺冻结配置"（写入方与读取方契约已一致）',
      !!(rec.判据.B_冻结后.model_qualification
        && !rec.判据.B_冻结后.model_qualification.blockers.some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING')),
      rec.判据.B_冻结后);
    assert('B · J63 读回之后进的是真实证据评价（仍 fail-closed，但报的是证据不足）',
      rec.判据.B_冻结后.model_qualification
      && rec.判据.B_冻结后.model_qualification.production_ready === false
      && rec.判据.B_冻结后.model_qualification.blockers.length > 0,
      rec.判据.B_冻结后.model_qualification);

    // 界面侧：J66 的抽屉必须真的渲染出内容（IPC 取证证明不了界面活着）
    await lib.gotoPage(win, 'page-decision-center');
    await win.waitForTimeout(4000);
    rec.判据.B_抽屉 = await win.evaluate(async (key) => {
      const out = { 文本: null, 暂无血缘: null, 错: null };
      try {
        const [taskId, fieldCode] = key.split('::');
        await window.EvidenceDrawer.open({ entityType: 'task_field', entityId: key, fieldCode });
        await new Promise(r => setTimeout(r, 3000));
        const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
        const body = host ? host.querySelector('.gw-drawer-body') : null;
        out.文本 = body ? (body.innerText || '').replace(/\s+/g, ' ').slice(0, 700) : null;
        out.暂无血缘 = !!(out.文本 && out.文本.includes('暂无血缘记录'));
        out.任务 = taskId; out.字段 = fieldCode;
        const close = host ? host.querySelector('[data-action*="close"], .gw-drawer-close') : null;
        if (close) close.click();
      } catch (e) { out.错 = String((e && e.message) || e).slice(0, 300); }
      return out;
    }, (facts.J66.find(x => x.行数 > 0) || facts.J66[0]).下钻键);
    save();
    assert('B · J66 界面侧：证据抽屉真的渲染出血缘内容（不是「暂无血缘记录」）',
      rec.判据.B_抽屉 && rec.判据.B_抽屉.暂无血缘 === false && !!rec.判据.B_抽屉.文本,
      rec.判据.B_抽屉);
    assert('B 全程零 pageerror', rec.pageErrors.length === 0, rec.pageErrors.slice(0, 3));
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
