/**
 * J70 装机复验（真机，新包）——**必须真碰 DOM**。
 *
 * J70 的缺陷形态与 J64 同族：`_assetsCard()`（知识与系统底座五行资产统计）随
 * `_splitLayout` 一起失去调用方，它呈现的信息**没有任何地方显示**；
 * 更难看的是 `corpusSt` / `sampleSt` / `ruleCount` 只有它消费，
 * 于是三次 IPC 每次进驾驶舱都照打、结果直接丢掉。
 *
 * 门是静态结构判据，证明不了"抽屉真的渲染出来了"。这里用真 DOM 取证：
 *   ① 知识底座迷你卡可点击（action 已换成打开详情，不再跳工艺图谱）；
 *   ② 点开后抽屉里**五行统计都在**（语料 / 训练样本 / 图谱 / 字典 / 规则）；
 *   ③ 抽屉里补的「完整图谱 →」在（原导航的替代）；
 *   ④ **正向对照**：那五行里的数字与库里真值对得上——防"渲染出五行标题、值全是 —"；
 *   ⑤ 驾驶舱不再拉许可证（J70 顺带删掉的那次白打 IPC）。
 *
 * ⚠ 全程只读，不写任何表。
 *
 * 用法：node docs/V6.7/取证/脚本/J70-装机复验.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'j70-install-recheck.json');
const rec = { startedAt: new Date().toISOString(), 只读: true, pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

/** 库侧真值：用来和抽屉里的数字对照（防"标题在、值全是 —"）。 */
const truth = (app) => app.evaluate(async (_e) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql) => { try { return db.prepare(sql).get().n; } catch (e) { return null; } };
  return {
    图谱节点: one('SELECT COUNT(*) AS n FROM cp_graph_nodes'),
    图谱边: one('SELECT COUNT(*) AS n FROM cp_graph_edges'),
    字段字典: one('SELECT COUNT(*) AS n FROM field_dictionary'),
    约束规则: one('SELECT COUNT(*) AS n FROM constraint_rules'),
  };
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.gotoPage(win, 'page-dashboard');
    await win.waitForTimeout(9000);

    rec.判据.库侧真值 = await truth(app); save();
    assert('前置：库里查得到这几项真值（否则 ④ 的对照恒真）',
      Number(rec.判据.库侧真值.图谱节点) > 0 && Number(rec.判据.库侧真值.字段字典) > 0,
      rec.判据.库侧真值);

    // ── ① 迷你卡入口 ───────────────────────────────────────────────────────
    rec.判据.迷你卡 = await win.evaluate(() => {
      const el = document.getElementById('dashAssetsMini');
      if (!el) return { 错: '找不到 #dashAssetsMini' };
      return {
        文本: (el.innerText || '').replace(/\s+/g, ' ').trim(),
        action: el.getAttribute('data-action'),
      };
    });
    save();
    assert('① 知识底座迷你卡渲染出来了（否则下面全恒真）',
      !!(rec.判据.迷你卡 && rec.判据.迷你卡.文本), rec.判据.迷你卡);
    assert('① **主判据**：迷你卡的 action 是打开资产详情，不再是跳工艺图谱',
      rec.判据.迷你卡.action === 'dash.openKnowledgeBaseDetail', rec.判据.迷你卡.action);

    // ── ②③④ 点开抽屉 ─────────────────────────────────────────────────────
    rec.判据.抽屉 = await win.evaluate(async () => {
      const out = {};
      const el = document.getElementById('dashAssetsMini');
      if (!el) { out.错 = '找不到迷你卡'; return out; }
      el.click();
      await new Promise(r => setTimeout(r, 3500));
      const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
      out.抽屉在 = !!host;
      const body = host ? host.querySelector('.gw-drawer-body') : null;
      const text = body ? (body.innerText || '').replace(/\s+/g, ' ') : '';
      out.文本 = text.slice(0, 700);
      out.资产行数 = body ? body.querySelectorAll('.dash-asset-row').length : 0;
      out.五行标题 = ['精炼语料资产', '训练样本', '工艺图谱', '业务字段字典', '系统约束规则库']
        .filter(w => text.includes(w));
      out.含完整图谱按钮 = /完整图谱/.test(text);
      // 逐行取值，供与库侧真值对照
      out.行 = body ? Array.from(body.querySelectorAll('.dash-asset-row')).map(r => ({
        标签: (r.querySelector('.dash-asset-label') || {}).innerText || '',
        值: ((r.querySelector('.dash-asset-val') || {}).innerText || '').replace(/\s+/g, ' ').trim(),
      })) : [];
      const close = host ? host.querySelector('[data-action*="close"], .gw-drawer-close') : null;
      if (close) close.click();
      return out;
    });
    save();

    assert('② **主判据**：点迷你卡后抽屉真的渲染出资产统计（此前这五行无处显示）',
      rec.判据.抽屉.抽屉在 === true && Number(rec.判据.抽屉.资产行数) === 5,
      { 抽屉在: rec.判据.抽屉.抽屉在, 资产行数: rec.判据.抽屉.资产行数, 文本: rec.判据.抽屉.文本 });
    assert('② 五行标题齐全（语料 / 训练样本 / 图谱 / 字典 / 规则）',
      Array.isArray(rec.判据.抽屉.五行标题) && rec.判据.抽屉.五行标题.length === 5,
      rec.判据.抽屉.五行标题);
    assert('③ 抽屉里补的「完整图谱 →」在（迷你卡原导航的替代）',
      rec.判据.抽屉.含完整图谱按钮 === true, rec.判据.抽屉.文本);

    assert('④ **正向对照**：图谱与字典两行的数字与库里真值对得上（防"标题在、值全是 —"）', (() => {
      const rows = rec.判据.抽屉.行 || [];
      const graphRow = rows.find(r => r.标签.includes('工艺图谱'));
      const dictRow = rows.find(r => r.标签.includes('业务字段字典'));
      const ruleRow = rows.find(r => r.标签.includes('系统约束规则库'));
      if (!graphRow || !dictRow || !ruleRow) return false;
      const t = rec.判据.库侧真值;
      return graphRow.值.includes(String(t.图谱节点)) && graphRow.值.includes(String(t.图谱边))
        && dictRow.值.includes(String(t.字段字典))
        && ruleRow.值.includes(String(t.约束规则));
    })(), { 抽屉行: rec.判据.抽屉.行, 库侧真值: rec.判据.库侧真值 });

    assert('④ 对照：没有一行是空占位（`—` 说明数据没到）',
      (rec.判据.抽屉.行 || []).length === 5 && (rec.判据.抽屉.行 || []).every(r => r.值 && r.值 !== '—'),
      rec.判据.抽屉.行);

    // ── ⑤ 驾驶舱不再拉许可证 ───────────────────────────────────────────────
    rec.判据.许可证拉取 = await win.evaluate(() => {
      // 渲染层源码在打包态读不到，改判"驾驶舱渲染函数里还认不认识这个拉取"
      return { 存在_fetchLicenseStatus: typeof window._fetchLicenseStatus !== 'undefined' };
    });
    save();
    assert('⑤ 驾驶舱不再暴露 `_fetchLicenseStatus`（顺带删掉的那次白打 IPC）',
      rec.判据.许可证拉取.存在_fetchLicenseStatus === false, rec.判据.许可证拉取);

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
