/**
 * 阶段 8 · 重装（Z1 不删数据 + Z2 重装）之后，在**保留下来的老库**上复验 J63–J70 八条。
 *
 * 这是本轮最值钱的增量：三批修复当时是在"卸载前那个包 + 当时那个库"上验的，
 * 卸载重装是一次**换包不换库**的真实扰动，八条必须仍然成立。
 *
 * 与上一轮三个装机复验脚本的区别（有意为之）：
 *   · **不再重新冻结**。要证的是"冻结配置在重装后仍在、能力门仍读得到"，
 *     再冻一次证的是另一件事，还会污染对账。
 *   · **J65 的"新写入不分叉"改用产品自己写的登录审计行**（Z2 那两次启动写的
 *     1318–1323）来证，而不是另写一条取证行 —— 产品自然产生的证据比取证行更硬，
 *     而且这一段因此是零写入的。
 *
 * ⚠ 唯一的写尝试是 `backfillAuditChain`，它按设计必须**拒绝**夹层、`filled:0`
 *   （拒绝即无写入）。如果它真填了，那本身就是缺陷，会被判据抓住。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段8-重装后复验八条.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', '阶段8-重装后复验八条.json');
const rec = { 名: '重装后（保留数据）复验 J63–J70', 起: new Date().toISOString(), pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2), 'utf8');
const assert = (名, ok, 现场) => {
  rec.断言.push({ 判据: 名, 通过: !!ok, 现场 });
  save();
  console.log((ok ? '  ✓ ' : '  ✗ ') + 名 + ' :: ' + JSON.stringify(现场));
};

/** 主进程侧只读取证：J65 / J66 / J63 / J69。 */
const 库侧取证 = (app) => app.evaluate(async () => {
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

  // ── J65 ①：链仍如实报断，且成因指名 ──────────────────────────────────
  out.J65链 = auditRepository.verifyChain();

  // ── J65 ②：回填对夹层如实拒绝（拒绝＝无写入）
  out.J65回填 = dbMod.backfillAuditChain(db);

  // ── J65 ③：新写入不再从创世分叉。
  //    用**产品自己写的**最近若干行（Z2 两次启动的 DEMO_SEED_BLOCKED / LOGIN_SUCCESS），
  //    逐行断言 prev_hash === 上一行 entry_hash，且都不等于创世锚。
  const 尾 = all('SELECT id, action_code, prev_hash, entry_hash FROM audit_logs ORDER BY id DESC LIMIT 8').reverse();
  out.J65尾段 = 尾.map((r, i) => ({
    id: r.id, 动作码: r.action_code,
    有entry_hash: !!r.entry_hash,
    prev是创世锚: r.prev_hash === dbMod.AUDIT_CHAIN_GENESIS,
    prev接上一行: i === 0 ? null : r.prev_hash === 尾[i - 1].entry_hash,
  }));
  out.创世锚12 = String(dbMod.AUDIT_CHAIN_GENESIS || '').slice(0, 12);

  // ── J66：证据下钻仍查得到 ────────────────────────────────────────────
  const recs = all(`SELECT id, task_id, action_target_code FROM recommendations
    WHERE action_target_code IS NOT NULL ORDER BY id DESC LIMIT 5`);
  out.J66 = recs.slice(0, 3).map(r => {
    const key = `${r.task_id}::${r.action_target_code}`;
    let rows = []; let err = null;
    try { rows = provenance.listLineageByEntity('task_field', key, db); } catch (e) { err = String(e.message).slice(0, 200); }
    return { 下钻键: key, 行数: rows.length, 错: err };
  });
  out.J66反向 = recs[0]
    ? provenance.listLineageByEntity('task_field', `${recs[0].task_id}::__not_a_field__`, db).length : null;
  out.J66首键 = out.J66[0] ? out.J66[0].下钻键 : null;

  // ── J63 / J69：冻结配置仍在，8 项能力门不得回到"缺冻结配置" ───────────
  const model = one("SELECT id FROM ml_model_registry WHERE process_code='fcc' AND status='active'");
  out.modelId = model ? model.id : null;
  out.冻结配置 = all(`SELECT capability, config_version, active, created_by_name
    FROM ml_readiness_configuration WHERE active=1 ORDER BY capability`);
  const gates = model ? mlReadinessService.getAll('fcc', model.id, db) : [];
  out.能力门 = gates.map(g => ({
    能力: g.capability,
    production_ready: g.production_ready,
    runnable: g.runnable,
    blockers: (g.quality_blockers || []).map(b => (typeof b === 'string' ? b : (b.code || b.reason_code || JSON.stringify(b)))),
  }));
  return out;
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app;
    const win = booted.win;
    await lib.waitOverlaysGone(win);

    rec.判据.库侧 = await 库侧取证(app);
    save();
    const L = rec.判据.库侧;

    // ───────────────────────── J65 ─────────────────────────
    assert('J65 ① 重装后链**仍然是断的**（保留数据 ⇒ 存量断链原样带过来，不自愈）',
      L.J65链 && L.J65链.ok === false, L.J65链);
    // ⚠ 字段名是 `broken_reason` / `broken_action_code` / `broken_created_at` / `broken_detail`
    //   （第一版我按 `reason_code` 取，取到 undefined ⇒ 把"成因其实指名了"误判成没指名）。
    assert('J65 ① 断点仍指在 id=3，且成因分型 + 断点动作码 + 断点时刻三样都指名（不是只说"失败"）',
      !!(L.J65链 && L.J65链.first_broken_id === 3 && L.J65链.broken_reason
        && L.J65链.broken_action_code && L.J65链.broken_created_at),
      {
        first_broken_id: L.J65链 && L.J65链.first_broken_id,
        成因: L.J65链 && L.J65链.broken_reason,
        断点动作码: L.J65链 && L.J65链.broken_action_code,
        断点时刻: L.J65链 && L.J65链.broken_created_at,
        verified: L.J65链 && (L.J65链.verified + '/' + L.J65链.total),
      });
    assert('J65 ② 回填对夹层**如实拒绝**，且一行都没填',
      L.J65回填 && L.J65回填.refused === 'INTERLEAVED_FILLED_ROWS' && Number(L.J65回填.filled) === 0,
      L.J65回填);
    const 尾 = L.J65尾段 || [];
    const 尾后段 = 尾.slice(1);
    assert('J65 ③ 前置：取到的尾段确实是新包写的多行（否则下面恒真）', 尾.length >= 4, { 行数: 尾.length, ids: 尾.map(r => r.id) });
    assert('J65 ③ **主判据**：新写入逐行 prev = 上一行 entry，无一行回落创世锚',
      尾后段.length > 0 && 尾后段.every(r => r.prev接上一行 === true) && 尾.every(r => r.prev是创世锚 === false),
      { 逐行: 尾, 创世锚12: L.创世锚12 });
    assert('J65 ③ 落地即封链：尾段每行都有 entry_hash',
      尾.every(r => r.有entry_hash === true), 尾.map(r => ({ id: r.id, h: r.有entry_hash })));

    // ───────────────────────── J66 ─────────────────────────
    assert('J66 前置：取到了带字段码的真实建议（否则下钻恒空）',
      Array.isArray(L.J66) && L.J66.length > 0, L.J66);
    assert('J66 **主判据**：`task_field` 下钻在重装后仍查得到血缘',
      Array.isArray(L.J66) && L.J66.every(x => x.行数 > 0 && !x.错), L.J66);
    assert('J66 反向对照：不存在的字段仍回空（不退化成"查全部"）',
      L.J66反向 === 0, { 反向行数: L.J66反向 });

    // ─────────────────────── J63 / J69 ───────────────────────
    assert('J63/J69 冻结配置在重装后仍在（model_qualification product-v4 + ml_train product-v1）',
      Array.isArray(L.冻结配置)
      && L.冻结配置.some(c => c.capability === 'model_qualification' && /^product-v4/.test(c.config_version))
      && L.冻结配置.some(c => c.capability === 'ml_train' && /^product-v1/.test(c.config_version)),
      L.冻结配置);
    assert('J63/J69 前置：能力门确实返回 8 项（否则下面的"没有缺配置"恒真）',
      Array.isArray(L.能力门) && L.能力门.length === 8, { 项数: L.能力门 && L.能力门.length });
    const 缺配置 = (L.能力门 || []).filter(g => g.blockers.some(b => /THRESHOLD_CONFIGURATION_MISSING|THRESHOLD_ENTRY_UNAVAILABLE/.test(b)));
    assert('J63 **主判据**：两项已冻结的能力不得再报"缺冻结配置"',
      !缺配置.some(g => g.能力 === 'model_qualification' || g.能力 === 'ml_train'),
      { 仍报缺配置的能力: 缺配置.map(g => g.能力) });
    assert('J69 对照：已删除的 ENTRY_UNAVAILABLE 原因码不得在任何能力上复活',
      !(L.能力门 || []).some(g => g.blockers.some(b => /ENTRY_UNAVAILABLE/.test(b))),
      (L.能力门 || []).map(g => ({ 能力: g.能力, blockers: g.blockers })));

    // ───────────────────── J64（真碰 DOM）─────────────────────
    await lib.gotoPage(win, 'page-dashboard');
    await win.waitForTimeout(9000);
    rec.判据.J64迷你卡 = await win.evaluate(() => {
      const el = document.getElementById('dashCapMini');
      if (!el) return { 错: '找不到 #dashCapMini' };
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      return {
        文本: text,
        含生产就绪口径: text.includes('项生产证据已就绪'),
        含技术可运行口径: /技术可运行\s*\d+\s*\/\s*\d+/.test(text),
        含已解锁措辞: text.includes('项已解锁'),
        action: el.getAttribute('data-action'),
      };
    });
    save();
    const M = rec.判据.J64迷你卡;
    assert('J64 前置：迷你卡渲染出来了（否则下面全恒真）', !!(M && M.文本), M);
    assert('J64 **主判据**：迷你卡仍给生产就绪口径，并同时露出技术可运行口径',
      M.含生产就绪口径 === true && M.含技术可运行口径 === true, M);
    assert('J64 对照：「N 项已解锁」措辞不得复活', M.含已解锁措辞 === false, M.文本);

    rec.判据.J64抽屉 = await win.evaluate(async () => {
      const out = {};
      const el = document.getElementById('dashCapMini');
      if (!el) { out.错 = '找不到迷你卡'; return out; }
      el.click();
      await new Promise(r => setTimeout(r, 3500));
      const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
      const grid = host ? host.querySelector('.dash-cap-grid') : null;
      out.命中dash_cap_grid = !!grid;
      out.卡片数 = grid ? grid.children.length : 0;
      const text = host ? (host.innerText || '').replace(/\s+/g, ' ') : '';
      out.三态词 = ['生产证据已就绪', '仅技术可运行', '未达到技术下限'].filter(w => text.includes(w));
      const close = host ? host.querySelector('[data-action*="close"], .gw-drawer-close') : null;
      if (close) close.click();
      return out;
    });
    save();
    assert('J64 **主判据**：点迷你卡后抽屉真的渲染出三态卡（`.dash-cap-grid` 命中，修复前恒为 0）',
      rec.判据.J64抽屉.命中dash_cap_grid === true, rec.判据.J64抽屉);
    assert('J64：抽屉里是 8 张能力卡', Number(rec.判据.J64抽屉.卡片数) === 8, rec.判据.J64抽屉.卡片数);
    assert('J64：三态文案至少出现一种', (rec.判据.J64抽屉.三态词 || []).length > 0, rec.判据.J64抽屉.三态词);

    // ───────────────────── J70（真碰 DOM）─────────────────────
    await win.waitForTimeout(1500);
    rec.判据.J70 = await win.evaluate(async () => {
      const out = {};
      const el = document.getElementById('dashAssetsMini');
      if (!el) { out.错 = '找不到 #dashAssetsMini'; return out; }
      out.action = el.getAttribute('data-action');
      el.click();
      await new Promise(r => setTimeout(r, 3500));
      const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
      const body = host ? host.querySelector('.gw-drawer-body') : null;
      out.资产行数 = body ? body.querySelectorAll('.dash-asset-row').length : 0;
      out.行 = body ? Array.from(body.querySelectorAll('.dash-asset-row')).map(r => ({
        标签: ((r.querySelector('.dash-asset-label') || {}).innerText || '').trim(),
        值: ((r.querySelector('.dash-asset-val') || {}).innerText || '').replace(/\s+/g, ' ').trim(),
      })) : [];
      out.含完整图谱入口 = !!(host && /完整图谱/.test(host.innerText || ''));
      const close = host ? host.querySelector('[data-action*="close"], .gw-drawer-close') : null;
      if (close) close.click();
      return out;
    });
    save();
    assert('J70 迷你卡 action 仍是打开资产详情（不是跳工艺图谱）',
      rec.判据.J70.action === 'dash.openKnowledgeBaseDetail', rec.判据.J70.action);
    assert('J70 **主判据**：抽屉仍渲染出五行资产统计',
      Number(rec.判据.J70.资产行数) === 5, rec.判据.J70);
    assert('J70 对照：五行的值不得全是「—」（"渲染出标题、值全空"与"真的没有"不是一回事）',
      (rec.判据.J70.行 || []).filter(r => r.值 && r.值 !== '—').length >= 3, rec.判据.J70.行);
    assert('J70：抽屉里「完整图谱 →」仍在', rec.判据.J70.含完整图谱入口 === true, rec.判据.J70.含完整图谱入口);

    // ───────────────────── J67（真碰 DOM）─────────────────────
    await win.evaluate(() => { if (window.closeModal) window.closeModal(); });
    await win.waitForTimeout(1500);
    const kpiText = () => win.evaluate(() => {
      const strip = document.querySelector('.dash-kpi-strip');
      return strip ? (strip.innerText || '').replace(/\s+/g, ' ') : null;
    });
    rec.判据.J67 = { zh: await kpiText() };
    await win.evaluate(async () => { if (window.setLang) await window.setLang('en'); });
    await win.waitForTimeout(2500);
    await lib.gotoPage(win, 'page-task-center');
    await lib.gotoPage(win, 'page-dashboard');
    await win.waitForTimeout(7000);
    rec.判据.J67.en = await kpiText();
    await win.evaluate(async () => { if (window.setLang) await window.setLang('zh'); });
    await win.waitForTimeout(2000);
    save();
    const WORDS = ['核心行动焦点', 'AI 引擎健康度', '外发算力额度'];
    assert('J67 正向对照：中文态下这三个标签确实在（否则"英文态没有它们"恒真）',
      !!(rec.判据.J67.zh && WORDS.every(w => rec.判据.J67.zh.includes(w))), rec.判据.J67.zh);
    assert('J67 **主判据**：英文态下这三个标签仍是英文',
      !!(rec.判据.J67.en && WORDS.every(w => !rec.判据.J67.en.includes(w))),
      { en: rec.判据.J67.en, 仍是中文的: WORDS.filter(w => (rec.判据.J67.en || '').includes(w)) });

    assert('全程零 pageerror', rec.pageErrors.length === 0, rec.pageErrors.slice(0, 3));
  } catch (e) {
    rec.错 = String((e && e.stack) || e);
    console.error(rec.错);
  } finally {
    try { if (app) await app.close(); } catch (e) { void e; }
    rec.止 = new Date().toISOString();
    rec.失败数 = rec.断言.filter(a => !a.通过).length;
    save();
    console.log('\n失败=' + rec.失败数 + ' pageerror=' + rec.pageErrors.length + (rec.错 ? ' 异常=有' : ''));
    lib.finish(rec.失败数 === 0 && !rec.错 ? 0 : 1);
  }
})();
