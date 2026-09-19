/**
 * 阶段 7 · C2（审计中心）/ C3（证据链完整性）/ C10（中英双语）—— **全程只读**。
 *
 * C2 判据：全链活动可查；图表/列表非空（历史缺陷：柱子曾恒透明）。
 *   ⚠ 「非空」必须配对照：光说"有行"不够，要说清**哪个页签有行、哪个页签空**，
 *     并且空的那几个要能指名是"确实没数据"还是"查不动"。
 *
 * C3 判据：从建议反查到原始导入行，链路不断。
 *   ⚠ T9 留了一句白：「究竟是血缘没按 task_field 登记，还是抽屉查错了键」。
 *     本脚本正面回答：把**产品自己用的两个实体类型**与**血缘表里真实存在的实体类型**
 *     各查一遍，两侧一对就知道是哪一头的问题。
 *     这也是防恒真的对照——若两边都空，说明是血缘机制整体没接；
 *     若真实实体查得到而产品接入点查不到，说明是接入点用错实体。
 *
 * C10 判据：关键页切英文无漏译、无串味。
 *   ⚠ 本产品的 i18n 是 gettext 风格（中文原文即 key，查不到回退中文），
 *     所以「漏译」的表现**不是显示 key**，而是**英文界面里混着中文**。
 *     判据因此写成：切 en 后统计各页可见文本里的中文字符占比与样例。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C2C3C10-只读.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'stage7-c2c3c10.json');
const rec = { startedAt: new Date().toISOString(), 只读: true, pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const dbProbe = (app) => app.evaluate(async (_electron) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const out = {};
  out.audit_logs总数 = one('SELECT COUNT(*) AS n FROM audit_logs').n;
  out.audit_logs按动作Top20 = all('SELECT action_code,COUNT(*) AS n FROM audit_logs GROUP BY action_code ORDER BY n DESC LIMIT 20');
  out.audit_logs时间范围 = one('SELECT MIN(created_at) AS 最早,MAX(created_at) AS 最新 FROM audit_logs');
  out.workflow_action_logs总数 = one('SELECT COUNT(*) AS n FROM workflow_action_logs').n;
  out.external_call_audits总数 = one('SELECT COUNT(*) AS n FROM external_call_audits').n;
  out.external_call_audits按状态 = all('SELECT call_status,COUNT(*) AS n FROM external_call_audits GROUP BY call_status');

  // C3：血缘表真实存在的实体类型 vs 产品接入点用的实体类型
  out.血缘实体类型 = all('SELECT entity_type,COUNT(*) AS n FROM data_lineage_records GROUP BY entity_type ORDER BY n DESC');
  out.产品接入点实体类型 = ['task_field', 'task_process_metric_value'];
  out.接入点是否有行 = Object.fromEntries(out.产品接入点实体类型.map(t => [t,
    one('SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type=?', t).n]));
  // 真实存在的实体里各挑一条样例 id，供渲染层反查
  out.样例实体 = all(`SELECT entity_type,entity_id,field_code FROM data_lineage_records
    WHERE entity_type IN ('task_window_aggregate','historian_sample','import_batch','production_batch')
    GROUP BY entity_type`);
  // 建议行（C3 的起点）
  out.建议样例 = all(`SELECT id,task_id,action_target_code,source_provider_id,source_model_name
    FROM recommendations ORDER BY id DESC LIMIT 5`);
  return out;
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app;
    const win = booted.win;
    await lib.captureToasts(win);
    await win.waitForTimeout(8000);

    let facts = null;
    for (let i = 1; i <= 6; i += 1) {
      try { facts = await dbProbe(app); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]); save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据.数据侧 = facts; save();

    assert('C2 数据侧：audit_logs 非空且动作种类 > 1（候选集非空前置断言）',
      facts.audit_logs总数 > 0 && facts.audit_logs按动作Top20.length > 1,
      { 总数: facts.audit_logs总数, 动作种类: facts.audit_logs按动作Top20.length, 时间范围: facts.audit_logs时间范围 });
    assert('C3 前置：血缘表非空且实体类型已取到（否则下面的对照恒真）',
      Array.isArray(facts.血缘实体类型) && facts.血缘实体类型.length > 0, facts.血缘实体类型);

    // ══ C2 界面侧：逐个页签走一遍 ═══════════════════════════════════════════
    await lib.gotoPage(win, 'page-audit-center');
    await win.waitForTimeout(4000);
    const tabs = await win.evaluate(() => Array.from(document.querySelectorAll('.audit-tab'))
      .map(el => ({ 文案: (el.innerText || '').trim(), active: el.classList.contains('active') })));
    rec.判据.审计中心页签 = tabs; save();

    const tabResults = [];
    for (let i = 0; i < tabs.length; i += 1) {
      const before = rec.pageErrors.length;
      try {
        await win.evaluate((idx) => {
          const el = document.querySelectorAll('.audit-tab')[idx];
          if (el) el.click();
        }, i);
        await win.waitForTimeout(2500);
        const snap = await win.evaluate(() => {
          const body = document.querySelector('.page-container');
          const text = body ? (body.innerText || '').replace(/\s+/g, ' ') : '';
          return {
            表格行数: document.querySelectorAll('.page-container tbody tr').length,
            含暂无: /暂无|没有数据|无记录|加载失败|不可用/.test(text),
            文本片段: text.slice(0, 500),
            // 历史缺陷「柱子恒透明」：把页面里所有带内联 background 的窄条元素量一遍
            条形元素: Array.from(document.querySelectorAll('.page-container div[style*="background"]'))
              .slice(0, 40)
              .map(el => {
                const cs = getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return { w: Math.round(r.width), h: Math.round(r.height), bg: cs.backgroundColor, op: cs.opacity };
              })
              .filter(x => x.h > 0 && x.h <= 24 && x.w > 0),
          };
        });
        tabResults.push({ 页签: tabs[i].文案, ...snap, 新增pageError: rec.pageErrors.length - before });
      } catch (e) {
        tabResults.push({ 页签: tabs[i].文案, 错: String((e && e.message) || e).slice(0, 200) });
      }
      save();
    }
    rec.判据.审计中心逐页签 = tabResults; save();

    assert('C2 界面侧：页签枚举非空（否则逐页签结论恒真）', tabs.length > 0, tabs.map(t => t.文案));
    assert('C2 界面侧：至少一个页签渲染出数据行（正向对照，防"全空也算走通"）',
      tabResults.some(r => (r.表格行数 || 0) > 0),
      tabResults.map(r => ({ 页签: r.页签, 行数: r.表格行数, 含暂无: r.含暂无 })));
    assert('C2 界面侧：切页签过程零 pageerror',
      tabResults.every(r => !r.新增pageError), tabResults.filter(r => r.新增pageError).map(r => r.页签));
    const 透明条 = tabResults.flatMap(r => (r.条形元素 || []).filter(x =>
      x.bg === 'rgba(0, 0, 0, 0)' || x.bg === 'transparent' || Number(x.op) < 0.05));
    assert('C2 界面侧：进度/柱状条无「恒透明」（历史缺陷点复核）', 透明条.length === 0, 透明条.slice(0, 10));

    // ══ C3 界面侧：证据抽屉，两类实体各查一次（这一对就是对照）═══════════
    rec.判据.C3抽屉 = await win.evaluate(async (样例) => {
      const out = { 逐实体: [], 错: null };
      try {
        const drawer = window.EvidenceDrawer;
        if (!drawer || typeof drawer.buildEvidenceModel !== 'function') { out.错 = '拿不到 EvidenceDrawer.buildEvidenceModel'; return out; }
        for (const item of 样例) {
          try {
            const model = await drawer.buildEvidenceModel({
              entityType: item.entityType, entityId: item.entityId, fieldCode: item.fieldCode || null,
            });
            out.逐实体.push({
              来源: item.来源, entityType: item.entityType, entityId: String(item.entityId),
              empty: model && model.empty === true,
              roots: model && model.roots ? model.roots.length : null,
              ancestors: model && model.ancestors ? model.ancestors.length : null,
              transformationSteps: model && model.transformationSteps ? model.transformationSteps.length : null,
              descendants: model && model.descendants ? model.descendants.length : null,
            });
          } catch (e) {
            out.逐实体.push({ 来源: item.来源, entityType: item.entityType, 错: String((e && e.message) || e).slice(0, 200) });
          }
        }
      } catch (e) { out.错 = String((e && e.message) || e); }
      return out;
    }, [
      // 产品自己的两个接入点（决策中心/经济中心 与 任务数据编辑器）
      ...(facts.建议样例 || []).slice(0, 1).map(r => ({
        来源: '产品接入点 task_field（决策中心下钻）', entityType: 'task_field',
        entityId: `${r.task_id}::${r.action_target_code}`, fieldCode: r.action_target_code,
      })),
      // 血缘表里真实存在的实体类型
      ...(facts.样例实体 || []).map(r => ({
        来源: '血缘表真实实体', entityType: r.entity_type, entityId: r.entity_id, fieldCode: r.field_code,
      })),
    ]);
    save();

    const c3 = rec.判据.C3抽屉.逐实体 || [];
    assert('C3 前置：抽屉查询候选集非空（至少查了 2 类实体）', c3.length >= 2, c3.map(x => x.entityType));
    assert('C3 对照：血缘表里真实存在的实体，抽屉查得到（证明血缘机制本身是活的）',
      c3.some(x => x.来源 === '血缘表真实实体' && x.empty === false), c3.filter(x => x.来源 === '血缘表真实实体'));
    assert('C3 主判据：产品接入点（task_field）能查到血缘 ⇒ 建议可反查原始导入行',
      c3.some(x => x.来源.startsWith('产品接入点') && x.empty === false), c3.filter(x => x.来源.startsWith('产品接入点')));

    // ══ C10 中英双语 ═══════════════════════════════════════════════════════
    const 关键页 = ['page-dashboard', 'page-data-gateway', 'page-decision-center', 'page-audit-center', 'page-ml-monitor'];
    const 中文占比 = (s) => {
      const cjk = (s.match(/[一-龥]/g) || []).length;
      const letters = (s.match(/[A-Za-z]/g) || []).length;
      return { cjk, letters, 中文字符数: cjk, 拉丁字母数: letters };
    };
    rec.判据.C10 = { zh: {}, en: {}, 切换错: null };
    for (const page of 关键页) {
      try {
        await lib.gotoPage(win, page);
        await win.waitForTimeout(3000);
        const text = await win.evaluate(() => (document.querySelector('#pageContent, .content-area, main') || document.body).innerText.replace(/\s+/g, ' '));
        rec.判据.C10.zh[page] = { ...中文占比(text), 样例: text.slice(0, 200) };
      } catch (e) { rec.判据.C10.zh[page] = { 错: String((e && e.message) || e).slice(0, 200) }; }
    }
    save();

    const switched = await win.evaluate(async () => {
      if (typeof window.setLang !== 'function') return { ok: false, 原因: '没有 window.setLang' };
      await window.setLang('en');
      return { ok: true, lang: window.getLang ? window.getLang() : null };
    });
    rec.判据.C10.切换结果 = switched; save();
    await win.waitForTimeout(3000);

    if (switched.ok) {
      for (const page of 关键页) {
        try {
          await lib.gotoPage(win, page);
          await win.waitForTimeout(3000);
          const text = await win.evaluate(() => (document.querySelector('#pageContent, .content-area, main') || document.body).innerText.replace(/\s+/g, ' '));
          const stat = 中文占比(text);
          // 漏译样例：英文态下仍是中文的连续片段
          const 中文片段 = (text.match(/[一-龥][一-龥·、，。（）]{2,}/g) || []).slice(0, 25);
          rec.判据.C10.en[page] = { ...stat, 中文片段, 样例: text.slice(0, 200) };
        } catch (e) { rec.判据.C10.en[page] = { 错: String((e && e.message) || e).slice(0, 200) }; }
      }
      save();
      // 切回中文，别把机器留在英文态
      await win.evaluate(async () => { if (window.setLang) await window.setLang('zh'); });
      await win.waitForTimeout(2000);
    }

    assert('C10 前置：语言切换入口存在且切得动（否则下面的漏译统计恒真）', switched.ok === true, switched);
    const enPages = Object.entries(rec.判据.C10.en || {});
    assert('C10 正向对照：英文态下确实出现了英文（拉丁字母数显著 > 0），证明切换真的生效',
      enPages.length > 0 && enPages.every(([, v]) => (v.拉丁字母数 || 0) > 50),
      enPages.map(([k, v]) => ({ 页: k, 中文: v.中文字符数, 英文: v.拉丁字母数 })));
    assert('C10 主判据：英文态下关键页无中文残留',
      enPages.length > 0 && enPages.every(([, v]) => (v.中文字符数 || 0) === 0),
      enPages.map(([k, v]) => ({ 页: k, 中文字符数: v.中文字符数, 片段: (v.中文片段 || []).slice(0, 8) })));

    rec.判据.toasts = await lib.readToasts(win); save();
  } catch (e) {
    rec.error = String((e && e.stack) || e); save();
  } finally {
    rec.finishedAt = new Date().toISOString();
    rec.断言失败数 = rec.断言.filter(a => !a.通过).length;
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    // ⚠ 断言失败**不**让脚本退 1：本轮是验收，失败是结论不是事故。
    //   只有脚本自身跑不完（rec.error）才算失败。
    lib.finish(rec.error ? 1 : 0);
  }
})();
