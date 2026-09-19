/**
 * 阶段 7 · C1（TrustScore 闭环）+ C2 补（操作日志子页签 / 审计链完整性校验）+ C5（报告导出）。
 *
 * C1 判据：预测区间 + 实绩回录配成闭环事件；报告出值。
 *   ⚠ 已知（stage7-c4 基线）：`prediction_observations` 13 行里 11 行有区间+实绩，
 *     但**能力门口径实算 0**。逐条件拆解显示唯一卡点是 `data_quality_grade IN ('A','B')`
 *     —— 这 11 行挂的批次是 **C 级**。本脚本把这条正面坐实，并补上"报告出值"那一半。
 *
 * C2 补：上一跑只走到「审计日志」页签的默认子页签（外发调用记录，3 行），
 *   而 `audit_logs` 有 1221 行——那是**另一个子页签**（操作日志）。
 *   另：「隐私与外发治理」「合规报告」上一跑记成"0 行"，实际它们是**先选条件再生成**的表单页，
 *   0 行是正常态，不是空表。判据就地纠正。
 *
 * C5 判据：导出文件内容与库内一致。
 *   选合规报告作为对象——它明写"由系统审计数据自动生成"，可以拿报告里的外发次数
 *   与库里同区间的 `external_call_audits` 计数逐个对。
 *   ⚠ 原生保存对话框 Playwright 驱不了，按既有做法在主进程打桩落点（坑 ⑤）。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C1C2C5-闭环与报告.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUTDIR = path.resolve(__dirname, '..', '运行产物');
const OUT = path.join(OUTDIR, 'stage7-c1c2c5.json');
const EXPORT_DIR = path.join(OUTDIR, 'c5-导出');
fs.mkdirSync(EXPORT_DIR, { recursive: true });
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

  // ── C1：闭环事件的库内真相
  out.闭环 = {
    台账总行数: one('SELECT COUNT(*) AS n FROM prediction_observations').n,
    有区间且有实绩: one('SELECT COUNT(*) AS n FROM prediction_observations WHERE predicted_lower IS NOT NULL AND predicted_upper IS NOT NULL AND actual_value IS NOT NULL').n,
    按批次: all(`SELECT p.batch_id,b.status,b.data_quality_grade,COUNT(*) AS n,
        SUM(p.actual_value IS NOT NULL) AS 有实绩
      FROM prediction_observations p LEFT JOIN production_batches b ON b.id=p.batch_id
      GROUP BY p.batch_id,b.status,b.data_quality_grade`),
    按来源: all("SELECT COALESCE(data_origin,'(NULL)') AS o,COUNT(*) AS n FROM prediction_observations GROUP BY o"),
  };
  // 报告出值那一半：建议行上的 trust_score
  out.建议TrustScore = all(`SELECT id,task_id,trust_score,
      CASE WHEN trust_score_breakdown_json IS NULL THEN 0 ELSE 1 END AS 有维度明细
    FROM recommendations ORDER BY id DESC LIMIT 20`);
  out.建议总数 = one('SELECT COUNT(*) AS n FROM recommendations').n;
  out.建议有TrustScore数 = one('SELECT COUNT(*) AS n FROM recommendations WHERE trust_score IS NOT NULL').n;

  // ── C2 补：库侧计数（与界面对）
  out.审计 = {
    audit_logs: one('SELECT COUNT(*) AS n FROM audit_logs').n,
    external_call_audits: one('SELECT COUNT(*) AS n FROM external_call_audits').n,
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

    // ── C1 断言（一正一反）
    assert('C1 前置：预测台账非空（否则闭环结论恒真）', facts.闭环.台账总行数 > 0, facts.闭环);
    assert('C1 正向：库里确实存在「有区间 + 有实绩」的行（闭环机制跑通过）',
      facts.闭环.有区间且有实绩 > 0, { 有区间且有实绩: facts.闭环.有区间且有实绩 });
    assert('C1 主判据：这些闭环事件计入能力门（批次须 confirmed 且质量 A/B）',
      (facts.闭环.按批次 || []).some(b => b.status === 'confirmed'
        && ['A', 'B'].includes(String(b.data_quality_grade || '').toUpperCase()) && Number(b.有实绩) > 0),
      facts.闭环.按批次);
    assert('C1 证据纯度：闭环事件的 data_origin 不全是取证/测试来源',
      (facts.闭环.按来源 || []).some(r => !['TEST_MANUAL', 'TEST_ROUNDTRIP', 'SYNTHETIC_DEMO'].includes(r.o)),
      facts.闭环.按来源);
    assert('C1 报告出值：建议行带 TrustScore',
      facts.建议有TrustScore数 > 0, { 建议总数: facts.建议总数, 有TrustScore: facts.建议有TrustScore数 });

    // ── C2 补：审计中心 → 审计日志 → 操作日志子页签 ───────────────────────
    await lib.gotoPage(win, 'page-audit-center');
    await win.waitForTimeout(3500);
    rec.判据.C2_操作日志 = await win.evaluate(async () => {
      const out = { 步骤: [] };
      const tabs = Array.from(document.querySelectorAll('.audit-tab'));
      const t = tabs.find(el => (el.innerText || '').includes('审计日志'));
      if (!t) { out.错 = '找不到「审计日志」页签'; return out; }
      t.click();
      await new Promise(r => setTimeout(r, 2500));
      const sub = Array.from(document.querySelectorAll('.pm-tab-btn'));
      out.子页签 = sub.map(el => (el.innerText || '').trim());
      const op = sub.find(el => (el.innerText || '').includes('操作日志'));
      if (!op) { out.错 = '找不到「操作日志」子页签'; return out; }
      op.click();
      await new Promise(r => setTimeout(r, 3000));
      out.操作日志行数 = document.querySelectorAll('.page-container tbody tr').length;
      const text = (document.querySelector('.page-container') || document.body).innerText.replace(/\s+/g, ' ');
      out.分页文本 = (text.match(/共\s*[\d,]+\s*条|第\s*\d+\s*\/\s*\d+\s*页|[\d,]+\s*条/g) || []).slice(0, 5);
      out.文本片段 = text.slice(0, 600);
      return out;
    });
    save();
    assert('C2 补：操作日志子页签渲染出数据行（库内 ' + facts.审计.audit_logs + ' 条）',
      Number(rec.判据.C2_操作日志.操作日志行数) > 0, rec.判据.C2_操作日志);

    // 审计链完整性校验（只读，按钮就在同一页）
    rec.判据.C2_链校验 = await win.evaluate(async () => {
      try {
        const res = await window.api.audit.verifyChain();
        return { 应答: res && typeof res === 'object' ? Object.keys(res) : typeof res, ok: res && res.ok, data: res && res.data };
      } catch (e) { return { 错: String((e && e.message) || e).slice(0, 300) }; }
    });
    save();
    assert('C2 补：审计哈希链完整性校验通过', !!(rec.判据.C2_链校验 && rec.判据.C2_链校验.ok), rec.判据.C2_链校验);

    // ── C5：合规报告 生成预览 → 导出 Word，与库内计数对照 ─────────────────
    const 导出路径 = path.join(EXPORT_DIR, '合规报告.doc');
    if (fs.existsSync(导出路径)) fs.unlinkSync(导出路径);
    await app.evaluate(({ dialog }, p) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
      dialog.showSaveDialogSync = () => p;
    }, 导出路径);

    rec.判据.C5 = await win.evaluate(async () => {
      const out = {};
      const from = '2026-09-01T00:00:00.000Z';
      const to = new Date().toISOString();
      const statsRes = await window.api.audit.complianceStats(from, to);
      out.区间 = { from, to };
      out.statsOk = !!(statsRes && statsRes.ok);
      out.stats = statsRes && statsRes.ok ? statsRes.data : statsRes;
      if (!out.statsOk) return out;
      const htmlRes = await window.api.audit.complianceReportHtml(out.stats, 'zh');
      out.htmlOk = !!(htmlRes && htmlRes.ok);
      out.html长度 = htmlRes && htmlRes.ok ? String(htmlRes.data).length : null;
      if (!out.htmlOk) return out;
      const expRes = await window.api.report.exportDoc(String(htmlRes.data), '合规报告', 'zh');
      out.导出应答 = expRes && typeof expRes === 'object'
        ? { ok: expRes.ok, errorCode: expRes.errorCode, data: expRes.data } : expRes;
      return out;
    });
    save();

    // 回读导出文件，与库内对照
    const 存在 = fs.existsSync(导出路径);
    rec.判据.C5.文件存在 = 存在;
    if (存在) {
      const buf = fs.readFileSync(导出路径);
      rec.判据.C5.文件字节 = buf.length;
      const text = buf.toString('utf8');
      const stats = rec.判据.C5.stats || {};
      const 外发总数 = stats.outbound ? stats.outbound.total : null;
      rec.判据.C5.报告里的外发次数 = 外发总数;
      rec.判据.C5.文件含该数字 = 外发总数 != null && text.includes(String(外发总数));
      rec.判据.C5.文件片段 = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 800);
    }
    save();

    assert('C5 前置：合规统计取得成功（否则导出对照恒真）', rec.判据.C5.statsOk === true, rec.判据.C5.stats);
    assert('C5：导出产生了文件', 存在 === true, { 路径: 导出路径, 字节: rec.判据.C5.文件字节 });
    assert('C5 内容与库一致：报告里的外发次数 === 库里 external_call_audits 计数',
      rec.判据.C5.报告里的外发次数 === facts.审计.external_call_audits,
      { 报告: rec.判据.C5.报告里的外发次数, 库: facts.审计.external_call_audits });
    assert('C5 对照：导出文件正文里确实出现该数字（防"导了个空壳也算通过"）',
      rec.判据.C5.文件含该数字 === true, { 文件字节: rec.判据.C5.文件字节 });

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
