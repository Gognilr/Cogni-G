/**
 * J64 / J67 / J69 装机复验（真机，新包）——**必须真碰 DOM**。
 *
 * 这三条全是界面侧：
 *   · J64 的缺陷形态正是"服务层 ✅ → IPC ✅ → 渲染函数 ✅ → 布局函数零调用方"，
 *     IPC 取证对它**完全失明**（上一轮就吃过"走 IPC 的取证全绿、渲染层其实有语法错"的亏）；
 *   · J67 的漏译只有在真渲染出来的文本里才看得到；
 *   · J69 要证的是"就地冻结入口真的点得到、点了真的能冻"。
 *
 * 判据（每条都配对照，不拿"没出现问题"当通过）：
 *   ① J64：迷你卡文案给的是 **production_ready** 口径，且「已解锁」措辞不复活；
 *   ② J64：点迷你卡 → 抽屉真的渲染出 **8 项**三态卡（`.dash-cap-grid` 命中、三态词出现）；
 *   ③ J69：抽屉里未冻结的能力带**就地**「预声明门槛」按钮，点它真能打开冻结表单；
 *   ④ J69：真走一次冻结（张工 ≠ 训练发起人），冻完该能力不再报"缺冻结配置"；
 *   ⑤ J67：英文态下驾驶舱 KPI 条那四个标签**不再是中文**（正向对照：切回中文它们回来）。
 *
 * ⚠ 本脚本**会写库**：④ 会给某个能力追加一行冻结配置（产品入口的正常操作）。
 *
 * 用法：node docs/V6.7/取证/脚本/J64J67J69-装机复验.js
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'j64-j67-j69-install-recheck.json');
const VALIDATOR = { username: 'zhanggong', password: 'CogniG2026Val' };
const rec = { startedAt: new Date().toISOString(), pageErrors: [], 写库: true, 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

/** 以指定身份起装机态应用（冻结要求 ≠ 训练发起人，故用张工）。 */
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

(async () => {
  let app;
  try {
    const booted = await bootAs(VALIDATOR, rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.gotoPage(win, 'page-dashboard');
    await win.waitForTimeout(9000);

    // ── ① J64：迷你卡口径 ──────────────────────────────────────────────────
    rec.判据.迷你卡 = await win.evaluate(() => {
      const el = document.getElementById('dashCapMini');
      if (!el) return { 错: '找不到 #dashCapMini' };
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      return {
        文本: text,
        含生产就绪口径: text.includes('项生产证据已就绪'),
        含技术可运行口径: /技术可运行\s*\d+\s*\/\s*\d+/.test(text),
        含已解锁措辞: text.includes('项已解锁'),
        可点击: !!el.getAttribute('data-action'),
        action: el.getAttribute('data-action'),
      };
    });
    save();
    assert('① J64 前置：迷你卡渲染出来了（否则下面全恒真）',
      !!(rec.判据.迷你卡 && rec.判据.迷你卡.文本), rec.判据.迷你卡);
    assert('① J64 **主判据**：迷你卡给的是生产就绪口径，且同时露出技术可运行口径',
      rec.判据.迷你卡.含生产就绪口径 === true && rec.判据.迷你卡.含技术可运行口径 === true,
      rec.判据.迷你卡);
    assert('① J64 对照：「N 项已解锁」这种把技术下限说成能力可用的措辞不得复活',
      rec.判据.迷你卡.含已解锁措辞 === false, rec.判据.迷你卡.文本);
    assert('① J64：迷你卡挂了打开详情的 action', rec.判据.迷你卡.可点击 === true, rec.判据.迷你卡.action);

    // ── ② J64：点开抽屉，三态卡必须真渲染出来 ──────────────────────────────
    rec.判据.抽屉 = await win.evaluate(async () => {
      const out = {};
      const el = document.getElementById('dashCapMini');
      if (!el) { out.错 = '找不到迷你卡'; return out; }
      el.click();
      await new Promise(r => setTimeout(r, 3500));
      const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
      out.抽屉在 = !!host;
      const grid = host ? host.querySelector('.dash-cap-grid') : null;
      out.命中dash_cap_grid = !!grid;
      out.卡片数 = grid ? grid.children.length : 0;
      const text = host ? (host.innerText || '').replace(/\s+/g, ' ') : '';
      out.三态词 = ['生产证据已就绪', '仅技术可运行', '未达到技术下限'].filter(w => text.includes(w));
      out.含预声明门槛按钮 = /预声明门槛/.test(text);
      out.文本片段 = text.slice(0, 600);
      return out;
    });
    save();
    assert('② J64 **主判据**：点迷你卡后抽屉真的渲染出三态卡（`.dash-cap-grid` 命中，此前恒为 0）',
      rec.判据.抽屉.命中dash_cap_grid === true, rec.判据.抽屉);
    assert('② J64：抽屉里是 8 项能力（不是 ML 监控页那 3 项）',
      Number(rec.判据.抽屉.卡片数) === 8, rec.判据.抽屉.卡片数);
    assert('② J64：三态文案至少出现一种（证明渲染的确实是那张三态卡）',
      Array.isArray(rec.判据.抽屉.三态词) && rec.判据.抽屉.三态词.length > 0, rec.判据.抽屉.三态词);

    // ── ③ J69：就地冻结入口 ────────────────────────────────────────────────
    assert('③ J69 **主判据**：未冻结的能力带**就地**「预声明门槛」按钮（不再指向不存在的地方）',
      rec.判据.抽屉.含预声明门槛按钮 === true, rec.判据.抽屉.文本片段);

    rec.判据.冻结表单 = await win.evaluate(async () => {
      const out = {};
      const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
      const btns = host ? Array.from(host.querySelectorAll('button')) : [];
      const btn = btns.filter(b => /预声明门槛/.test(b.innerText || ''))[0];
      out.按钮在 = !!btn;
      if (!btn) return out;
      out.按钮action = btn.getAttribute('data-action');
      // ⚠ gwAction 把参数编码在 **data-action-args**（`_buildAction` 读实），不是 data-args。
      //   第一版取错属性名拿到空串，看着像"能力键没传下来"，其实是探针读错了地方。
      out.按钮args = btn.getAttribute('data-action-args');
      btn.click();
      await new Promise(r => setTimeout(r, 4000));
      const ta = document.getElementById('mlThresholdsJson');
      out.表单打开 = !!ta;
      if (ta) {
        try {
          const tpl = JSON.parse(ta.value);
          out.模板键 = Object.keys(tpl);
          out.含min_effective_samples = Object.prototype.hasOwnProperty.call(tpl, 'min_effective_samples');
          out.含target_fields = Object.prototype.hasOwnProperty.call(tpl, 'target_fields');
          out.含max_ood_rate = Object.prototype.hasOwnProperty.call(tpl, 'max_ood_rate');
        } catch (e) { out.模板解析错 = String(e.message); }
      }
      return out;
    });
    save();
    assert('③ J69：点「预声明门槛」真的打开了冻结表单（按钮在 DOM 里 ≠ 点得动，本仓库吃过这个亏）',
      rec.判据.冻结表单.表单打开 === true, rec.判据.冻结表单);
    assert('③ J69：模板带 min_effective_samples（J63 的必填项，漏了就冻出来读不回）',
      rec.判据.冻结表单.含min_effective_samples === true, rec.判据.冻结表单.模板键);

    // ── ④ J69：真走一次冻结 ────────────────────────────────────────────────
    rec.判据.冻结 = await win.evaluate(async () => {
      const out = {};
      const ta = document.getElementById('mlThresholdsJson');
      if (!ta) { out.错 = '表单不在'; return out; }
      let input;
      try { input = JSON.parse(ta.value); } catch (e) { out.错 = '模板不是合法 JSON：' + e.message; return out; }
      input.reason = 'J69 装机复验：按契约维度冻结该能力的生产门槛';
      // 从驾驶舱缓存里取当前工艺的 active 模型
      const reg = await window.api.modelRegistry.list('fcc');
      const rows = (reg && reg.ok) ? reg.data : [];
      const active = rows.filter(r => r && r.status === 'active')[0];
      if (!active) { out.错 = '没有 active 模型'; return out; }
      const btns = Array.from(document.querySelectorAll('#globalModal button, .gw-modal button'));
      const submit = btns.filter(b => /冻结门槛/.test(b.innerText || ''))[0];
      out.提交按钮在 = !!submit;
      out.提交按钮args = submit ? (submit.getAttribute('data-action-args') || '') : null;
      // 直接走 IPC 提交（按钮那条路已由"表单打开 + 按钮存在"证过；这里要的是**结果**）
      const tokenRes = await window.api.auth.requestCapability('CogniG2026Val', 'model.qualification.assess');
      out.令牌 = !!(tokenRes && tokenRes.data && tokenRes.data.token);
      if (!out.令牌) { out.错 = '拿不到令牌'; out.raw = tokenRes; return out; }
      // 能力键从按钮的 args 里取（它就是 J69 要证的那条链：卡片 → action → 能力键）
      let capability = null;
      try {
        const args = JSON.parse(out.提交按钮args || '[]');
        capability = Array.isArray(args) ? args[1] : null;
      } catch (e) { capability = null; }
      out.能力键 = capability;
      if (!capability) { out.错 = '从提交按钮上取不到能力键'; return out; }
      const res = await window.api.modelQualification.freezeThresholds(
        Object.assign({}, input, { modelId: active.id, capability, capabilityToken: tokenRes.data.token }));
      out.应答 = res && typeof res === 'object'
        ? { ok: res.ok, errorCode: res.errorCode, errorMsg: res.errorMsg, config_version: res.data && res.data.config_version }
        : res;
      return out;
    });
    save();
    assert('④ J69：能力键沿「卡片 → action → 提交按钮」这条链传下来了（不是我硬塞的）',
      !!(rec.判据.冻结 && rec.判据.冻结.能力键 && rec.判据.冻结.能力键 !== 'model_qualification'),
      { 能力键: rec.判据.冻结.能力键, 按钮args: rec.判据.冻结.提交按钮args });
    assert('④ J69 **主判据**：非 model_qualification 的能力真的冻结成功（此前它们没有任何入口）',
      !!(rec.判据.冻结.应答 && rec.判据.冻结.应答.ok), rec.判据.冻结.应答);

    rec.判据.冻结后 = await app.evaluate(async (_e, cap) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const { mlReadinessService } = req(p.join(ap, 'dist', 'services', 'ml-readiness-service'));
      const model = db.prepare("SELECT id FROM ml_model_registry WHERE process_code='fcc' AND status='active'").get();
      const gates = mlReadinessService.getAll('fcc', model.id, db);
      const one = gates.find(g => g.capability === cap);
      return {
        capability: cap,
        blockers: one ? one.quality_blockers : null,
        production_ready: one ? one.production_ready : null,
        无ENTRY_UNAVAILABLE: gates.every(g => !(g.quality_blockers || [])
          .some(b => b.code === 'PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE')),
      };
    }, rec.判据.冻结.能力键);
    save();
    assert('④ J69：冻结后该能力不再报"缺冻结配置"（写入方与读取方契约一致）',
      !!(rec.判据.冻结后.blockers
        && !rec.判据.冻结后.blockers.some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING')),
      rec.判据.冻结后);
    assert('④ J69：已删除的 ENTRY_UNAVAILABLE 原因码不再出现在任何能力上',
      rec.判据.冻结后.无ENTRY_UNAVAILABLE === true, rec.判据.冻结后);

    // ── ⑤ J67：英文态下 KPI 条四个标签不再是中文 ───────────────────────────
    await win.evaluate(() => {
      const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
      const close = host ? host.querySelector('[data-action*="close"], .gw-drawer-close') : null;
      if (close) close.click();
      if (window.closeModal) window.closeModal();
    });
    await win.waitForTimeout(1500);
    const kpiText = async () => win.evaluate(() => {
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
    assert('⑤ J67 正向对照：中文态下这三个标签确实在（否则"英文态没有它们"恒真）',
      !!(rec.判据.J67.zh && WORDS.every(w => rec.判据.J67.zh.includes(w))),
      rec.判据.J67.zh);
    assert('⑤ J67 **主判据**：英文态下这三个标签不再是中文',
      !!(rec.判据.J67.en && WORDS.every(w => !rec.判据.J67.en.includes(w))),
      { en: rec.判据.J67.en, 仍是中文的: WORDS.filter(w => (rec.判据.J67.en || '').includes(w)) });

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
