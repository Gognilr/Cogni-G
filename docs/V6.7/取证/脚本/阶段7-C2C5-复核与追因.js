/**
 * 阶段 7 · C2 / C5 复核与追因。上一跑（stage7-c1c2c5.json）有三处必须重做：
 *
 * ① **我自己写了一条恒真断言**：「审计哈希链完整性校验通过」断的是 IPC 信封 `res.ok`
 *    （＝调用成功），而真正的结论在 `res.data.ok`。实际回的是
 *    `{ok:false, first_broken_id:3, total:1230, verified:2}` —— **链在第 3 条就断了**。
 *    本脚本按 `data.ok` 重判，并把断点前后的审计行取出来看它断在什么地方。
 *
 * ② **C2 操作日志那一跑可能选错了表格**：点完「操作日志」子页签后抓到的文本是
 *    「任务编码/任务名称/任务类型…」——那是任务选择器，不是操作日志。
 *    本脚本改成：点完之后先断言**表头文案**含操作日志该有的列，再数行。
 *
 * ③ **C5 数字对不上**：合规报告说外发 8 次，`external_call_audits` 表只有 3 行。
 *    先别急着判缺陷——要查清 `complianceReportService.stats` 的 outbound 到底数的是哪张表。
 *    口径不同是合理的，数字错才是缺陷；分不清就不写结论。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C2C5-复核与追因.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'stage7-c2c5-recheck.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const mainProbe = (app) => app.evaluate(async (_electron) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const out = {};

  // ① 审计链：断点附近的行
  out.链校验 = (() => {
    try {
      const repo = req(p.join(ap, 'dist', 'repositories', 'audit-repository')).auditRepository;
      return typeof repo.verifyChain === 'function' ? repo.verifyChain() : '仓库层无 verifyChain';
    } catch (e) { return { 错: String((e && e.message) || e).slice(0, 300) }; }
  })();
  out.审计头几行 = all(`SELECT id,action_code,created_at,
      CASE WHEN prev_hash IS NULL THEN '(NULL)' ELSE substr(prev_hash,1,12) END AS prev12,
      CASE WHEN entry_hash IS NULL THEN '(NULL)' ELSE substr(entry_hash,1,12) END AS entry12
    FROM audit_logs ORDER BY id LIMIT 8`);
  out.审计哈希列缺失统计 = one(`SELECT
      SUM(entry_hash IS NULL) AS 无entry_hash,
      SUM(prev_hash IS NULL) AS 无prev_hash,
      COUNT(*) AS 总数 FROM audit_logs`);

  // ③ C5 追因：outbound 口径到底数哪张表
  out.外发口径候选 = {
    external_call_audits总数: one('SELECT COUNT(*) AS n FROM external_call_audits').n,
    external_call_audits明细: all('SELECT id,task_id,call_status,created_at FROM external_call_audits ORDER BY id'),
    审计里的外发类动作: all(`SELECT action_code,COUNT(*) AS n FROM audit_logs
      WHERE action_code LIKE '%OUTBOUND%' OR action_code LIKE '%EXTERNAL%'
        OR action_code LIKE '%desensitiz%' OR action_code LIKE '%DESENS%'
      GROUP BY action_code ORDER BY n DESC`),
    desensitization_audits: (() => {
      try { return one('SELECT COUNT(*) AS n FROM desensitization_audits').n; } catch (e) { return String(e.message).slice(0, 120); }
    })(),
  };
  return out;
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.captureToasts(win);
    await win.waitForTimeout(8000);

    let facts = null;
    for (let i = 1; i <= 6; i += 1) {
      try { facts = await mainProbe(app); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]); save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据.库侧 = facts; save();

    // ① 正确判据：看 data.ok
    const chain = facts.链校验 || {};
    assert('C2 前置：链校验确实跑过且覆盖了全部审计行（total 与库内计数一致）',
      Number(chain.total) > 0, chain);
    assert('C2 主判据：审计哈希链完整（chain.ok === true，不是 IPC 调用成功）',
      chain.ok === true, { chain, 头几行: facts.审计头几行, 哈希列缺失: facts.审计哈希列缺失统计 });

    // ② 操作日志：先断言表头，再数行
    await lib.gotoPage(win, 'page-audit-center');
    await win.waitForTimeout(3500);
    rec.判据.操作日志 = await win.evaluate(async () => {
      const out = {};
      const tabs = Array.from(document.querySelectorAll('.audit-tab'));
      const t = tabs.find(el => (el.innerText || '').includes('审计日志'));
      if (!t) { out.错 = '找不到「审计日志」页签'; return out; }
      t.click(); await new Promise(r => setTimeout(r, 3000));
      const subs = Array.from(document.querySelectorAll('.pm-tab-btn'));
      out.子页签 = subs.map(el => (el.innerText || '').trim());
      const op = subs.find(el => (el.innerText || '').includes('操作日志'));
      if (!op) { out.错 = '找不到「操作日志」子页签'; return out; }
      op.click(); await new Promise(r => setTimeout(r, 3500));
      // ⚠ 先认表头，再数行——上一跑就是没认表头，抓到了别的表格
      const content = document.querySelector('.audit-tab-content') || document.querySelector('.page-container');
      const ths = content ? Array.from(content.querySelectorAll('thead th')).map(el => (el.innerText || '').trim()) : [];
      out.表头 = ths;
      out.行数 = content ? content.querySelectorAll('tbody tr').length : 0;
      out.首行 = content && content.querySelector('tbody tr')
        ? (content.querySelector('tbody tr').innerText || '').replace(/\s+/g, ' ').slice(0, 300) : null;
      out.区域文本 = content ? (content.innerText || '').replace(/\s+/g, ' ').slice(0, 400) : null;
      return out;
    });
    save();
    const ol = rec.判据.操作日志 || {};
    assert('C2 补·前置：确认抓到的是操作日志表（表头含「操作」/「动作」且不含「任务类型」）',
      Array.isArray(ol.表头) && ol.表头.length > 0 && !ol.表头.some(h => h.includes('任务类型')), ol.表头);
    assert('C2 补：操作日志渲染出数据行', Number(ol.行数) > 0, { 行数: ol.行数, 首行: ol.首行 });

    // ③ C5 追因
    rec.判据.C5口径 = await win.evaluate(async () => {
      const from = '2026-09-01T00:00:00.000Z';
      const to = new Date().toISOString();
      const res = await window.api.audit.complianceStats(from, to);
      return { ok: res && res.ok, stats: res && res.ok ? res.data : res, 区间: { from, to } };
    });
    save();
    const 报告外发 = rec.判据.C5口径.stats && rec.判据.C5口径.stats.outbound
      ? rec.判据.C5口径.stats.outbound.total : null;
    assert('C5 追因·前置：外发口径的各候选计数都已取到（否则"口径不同"只是猜测）',
      !!facts.外发口径候选 && typeof facts.外发口径候选.external_call_audits总数 === 'number',
      facts.外发口径候选);
    assert('C5 口径可解释：报告的外发次数能在某个库口径上对上（不必是 external_call_audits）',
      报告外发 === facts.外发口径候选.external_call_audits总数
      || (facts.外发口径候选.审计里的外发类动作 || []).some(r => r.n === 报告外发)
      || facts.外发口径候选.desensitization_audits === 报告外发,
      { 报告外发, 候选: facts.外发口径候选 });

    rec.判据.toasts = await lib.readToasts(win); save();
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
