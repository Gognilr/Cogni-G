/**
 * 阶段 7 · C3 证据链完整性 —— **改用正确调用方式重做**（上一版探针是恒真的）。
 *
 * ⚠ 上一版（含 2026-09-18 的 T9 取证）都这么调：
 *       drawer.buildEvidenceModel({ entityType, entityId, fieldCode })
 *   而 `window.EvidenceDrawer.buildEvidenceModel` 是**纯函数**，签名是
 *       buildEvidenceModel(rows, traceBack, traceForward)
 *   传一个对象进去 ⇒ `rows.length` 是 undefined ⇒ 第一行 `if (!rows || !rows.length)`
 *   直接返回 `{empty:true, roots:[], ancestors:[], …}`。
 *   **无论库里有没有血缘，它都返回 empty** —— 典型的恒真断言。
 *   所以 T9 的「🔴 未达成」那条，其证据是无效的，必须重判。
 *
 * 本脚本照抄产品自己 `open()` 里的调用顺序：
 *   ofEntity(entityType, entityId) → rows → traceBack(rows[last].id) / traceForward(...)
 *   → buildEvidenceModel(rows, traceBack, traceForward)
 * 并且**真的把抽屉打开一次读 DOM**（铁律：凡"用户要用的"，判据必须有一条碰渲染层）。
 *
 * 判据结构（一正一反，不靠"没出现"）：
 *   对照 A：血缘表里真实存在的实体 → 模型必须非空、抽屉 DOM 必须有内容
 *           ⇒ 证明血缘机制与抽屉渲染都是活的
 *   主判据 B：产品决策中心下钻用的 `task_field` → 看它能不能反查到原始导入行
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C3-证据链正确调用.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'stage7-c3-evidence-chain.json');
const rec = { startedAt: new Date().toISOString(), 只读: true, pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const mainProbe = (app) => app.evaluate(async (_electron) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  return {
    // 对照 A 的样例：挑一条**变换链最可能存在**的实体（窗统计由原始样本派生）
    样例_真实实体: all(`SELECT entity_type,entity_id,field_code FROM data_lineage_records
      WHERE id IN (SELECT MIN(id) FROM data_lineage_records GROUP BY entity_type) ORDER BY entity_type`),
    // 主判据 B 的样例：决策中心真实存在的建议（下钻键 = taskId::field_code）
    建议样例: all(`SELECT id,task_id,action_target_code FROM recommendations ORDER BY id DESC LIMIT 3`),
    task_field行数: one("SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type='task_field'").n,
    task_process_metric_value行数: one("SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type='task_process_metric_value'").n,
    // 变换边 / 消费记录是否存在（决定"链路不断"能不能成立）
    变换边数: one('SELECT COUNT(*) AS n FROM data_transformations').n,
    消费记录数: (() => { try { return one('SELECT COUNT(*) AS n FROM data_usage_links').n; } catch (e) { return String(e.message); } })(),
  };
});

/** 照抄产品 open() 的调用顺序，在渲染层完整走一遍。 */
const rendererChain = (win, 样例) => win.evaluate(async (list) => {
  const out = [];
  for (const s of list) {
    const item = { 来源: s.来源, entityType: s.entityType, entityId: String(s.entityId) };
    try {
      const rowsRes = await window.api.provenance.ofEntity(s.entityType, String(s.entityId));
      const rows = (rowsRes && rowsRes.ok) ? (rowsRes.data || []) : [];
      item.ofEntity行数 = rows.length;
      if (!rows.length) { item.结论 = 'ofEntity 零行 ⇒ 抽屉必然显示「暂无血缘记录」'; out.push(item); continue; }
      const targetId = rows[rows.length - 1].id;
      const tbRes = await window.api.provenance.traceBack(targetId);
      const tfRes = await window.api.provenance.traceForward(targetId);
      const traceBack = (tbRes && tbRes.ok) ? tbRes.data : null;
      const traceForward = (tfRes && tfRes.ok) ? tfRes.data : null;
      item.traceBack可用 = !!traceBack;
      item.traceForward可用 = !!traceForward;
      // ✅ 正确调用：三个位置参数
      const model = window.EvidenceDrawer.buildEvidenceModel(rows, traceBack, traceForward);
      item.模型 = {
        empty: model.empty,
        roots: (model.roots || []).length,
        ancestors: (model.ancestors || []).length,
        transformationSteps: (model.transformationSteps || []).length,
        descendants: (model.descendants || []).length,
        consumers: (model.consumers || []).length,
        target有值: !!model.target,
      };
      item.结论 = model.empty ? '模型仍为空' : '模型非空';
    } catch (e) { item.错 = String((e && e.message) || e).slice(0, 300); }
    out.push(item);
  }
  return out;
}, 样例);

/** 真开一次抽屉读 DOM（IPC 取证证明不了界面活着）。 */
const openDrawer = (win, entityType, entityId, fieldCode) => win.evaluate(async (a) => {
  const out = { 容器: null, 文本: null, 错: null };
  try {
    await window.EvidenceDrawer.open({ entityType: a.entityType, entityId: String(a.entityId), fieldCode: a.fieldCode || null });
    await new Promise(r => setTimeout(r, 2500));
    const host = document.querySelector('.gw-drawer, .gw-drawer-overlay');
    out.容器 = host ? (host.className || host.id) : null;
    const body = host ? host.querySelector('.gw-drawer-body') : null;
    out.文本 = body ? (body.innerText || '').replace(/\s+/g, ' ').slice(0, 900) : null;
    out.暂无血缘 = !!(out.文本 && out.文本.includes('暂无血缘记录'));
    // 关掉，别挡住后续操作（坑 ㉝）
    const close = host ? host.querySelector('[data-action*="close"], .gw-drawer-close') : null;
    if (close) close.click();
    await new Promise(r => setTimeout(r, 800));
  } catch (e) { out.错 = String((e && e.message) || e).slice(0, 300); }
  return out;
}, { entityType, entityId, fieldCode });

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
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

    await lib.gotoPage(win, 'page-decision-center');
    await win.waitForTimeout(4000);

    const 样例 = [
      ...(facts.样例_真实实体 || []).map(s => ({ 来源: '对照A·血缘表真实实体', entityType: s.entity_type, entityId: s.entity_id, fieldCode: s.field_code })),
      ...(facts.建议样例 || []).slice(0, 2).map(r => ({ 来源: '主判据B·决策中心下钻', entityType: 'task_field', entityId: `${r.task_id}::${r.action_target_code}`, fieldCode: r.action_target_code })),
    ];
    rec.判据.链路 = await rendererChain(win, 样例); save();

    const A = rec.判据.链路.filter(x => x.来源.startsWith('对照A'));
    const B = rec.判据.链路.filter(x => x.来源.startsWith('主判据B'));
    assert('前置：两侧样例都非空（对照 A 与主判据 B 各至少一条）', A.length > 0 && B.length > 0, { A: A.length, B: B.length });
    assert('对照A：血缘表真实实体 → ofEntity 有行', A.every(x => Number(x.ofEntity行数) > 0), A.map(x => ({ e: x.entityType, n: x.ofEntity行数 })));
    assert('对照A：正确调用 buildEvidenceModel(rows, traceBack, traceForward) 后模型非空（证明装配逻辑是活的）',
      A.every(x => x.模型 && x.模型.empty === false), A.map(x => ({ e: x.entityType, m: x.模型 })));
    assert('主判据B：决策中心下钻键 task_field 能查到血缘行',
      B.every(x => Number(x.ofEntity行数) > 0), { task_field库内行数: facts.task_field行数, B });

    // ── 真开抽屉：对照 A 一条 + 主判据 B 一条
    const a0 = 样例.find(s => s.来源.startsWith('对照A') && s.entityType === 'task_window_aggregate') || 样例[0];
    rec.判据.抽屉_对照A = await openDrawer(win, a0.entityType, a0.entityId, a0.fieldCode); save();
    const b0 = 样例.find(s => s.来源.startsWith('主判据B'));
    if (b0) { rec.判据.抽屉_主判据B = await openDrawer(win, b0.entityType, b0.entityId, b0.fieldCode); save(); }

    assert('渲染层对照：抽屉对真实实体渲染出内容（不是「暂无血缘记录」）',
      !!(rec.判据.抽屉_对照A && rec.判据.抽屉_对照A.文本 && rec.判据.抽屉_对照A.暂无血缘 === false),
      rec.判据.抽屉_对照A);
    assert('渲染层主判据：抽屉对决策中心下钻键渲染出内容',
      !!(rec.判据.抽屉_主判据B && rec.判据.抽屉_主判据B.暂无血缘 === false), rec.判据.抽屉_主判据B);
    assert('C3 链路不断：变换边数 > 0（否则"从建议反查到原始导入行"根本无边可走）',
      Number(facts.变换边数) > 0, { 变换边数: facts.变换边数, 消费记录数: facts.消费记录数 });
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
