/**
 * 阶段 7 · C3 追因：证据抽屉对**所有**实体类型都返回 empty —— 断在哪一层？
 *
 * 上一跑（stage7-c2c3c10.json）的事实：血缘表有 2410 行、6 类实体，
 * 但 `EvidenceDrawer.buildEvidenceModel` 对 `historian_sample` / `import_batch` /
 * `production_batch` / `task_window_aggregate` / `task_field` **一律 empty:true**。
 *
 * 所以 T9 留的那句白（"血缘没登记" vs "抽屉查错键"）还不够分——要先分清三层：
 *   L1 主进程服务层 `listLineageByEntity(entityType, entityId)` 能不能查到行
 *   L2 IPC `provenance:ofEntity` 回来的信封是什么形状（ok/data？裸数组？错误码？）
 *   L3 渲染层 `buildEvidenceModel` 拿到行之后有没有把它装配成非空模型
 *
 * ⚠ 恒真防线：三层各自都先断言**候选集非空**（同一个 entityType+entityId 在库里确实有行），
 *   否则"查不到"可能只是我挑了一个不存在的键。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C3-血缘读取链诊断.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'stage7-c3-lineage-readpath.json');
const rec = { startedAt: new Date().toISOString(), 只读: true, pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const mainProbe = (app) => app.evaluate(async (_electron) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const out = {};

  // 取真实存在的样例：每类实体取**最早的一行**，连同它的 id 类型一起记下来
  out.样例 = all(`SELECT entity_type,entity_id,field_code,typeof(entity_id) AS id类型,id AS lineage_id
    FROM data_lineage_records
    WHERE id IN (SELECT MIN(id) FROM data_lineage_records GROUP BY entity_type)
    ORDER BY entity_type`);

  // L1：直接调服务层
  const svc = req(p.join(ap, 'dist', 'services', 'data-provenance-service'));
  out.服务层导出 = Object.keys(svc).filter(k => /list|trace|get/i.test(k));
  out.L1 = out.样例.map(s => {
    try {
      const rows = svc.listLineageByEntity(s.entity_type, String(s.entity_id), db);
      return { entity_type: s.entity_type, entity_id: String(s.entity_id), 行数: Array.isArray(rows) ? rows.length : null,
        首行键: Array.isArray(rows) && rows[0] ? Object.keys(rows[0]).slice(0, 12) : null };
    } catch (e) { return { entity_type: s.entity_type, 错: String((e && e.message) || e).slice(0, 200) }; }
  });
  // 同一条件的裸 SQL 计数，作为 L1 的对照（服务层查不到 ≠ 库里没有）
  out.裸SQL计数 = out.样例.map(s => ({
    entity_type: s.entity_type,
    n: db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type=? AND entity_id=?')
      .get(s.entity_type, String(s.entity_id)).n,
  }));
  return out;
});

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
    rec.判据.主进程 = facts; save();

    assert('前置：样例集非空（每类实体各取到一条真实行）',
      Array.isArray(facts.样例) && facts.样例.length >= 4, (facts.样例 || []).map(s => s.entity_type));
    assert('前置对照：裸 SQL 对同一 (entity_type, entity_id) 确实查得到行（否则 L1 结论恒真）',
      (facts.裸SQL计数 || []).every(x => x.n > 0), facts.裸SQL计数);
    assert('L1：主进程服务层 listLineageByEntity 查得到行',
      (facts.L1 || []).every(x => Number(x.行数) > 0), facts.L1);

    // L2 / L3：渲染层
    await lib.gotoPage(win, 'page-decision-center');
    await win.waitForTimeout(4000);
    rec.判据.渲染层 = await win.evaluate(async (样例) => {
      const out = { L2: [], L3: [], 抽屉导出: null, 错: null };
      try {
        out.抽屉导出 = window.EvidenceDrawer ? Object.keys(window.EvidenceDrawer) : null;
        for (const s of 样例) {
          // L2：IPC 原样应答（**不做任何解包假设**，形状本身就是要查的事实）
          try {
            const res = await window.api.provenance.ofEntity(s.entity_type, String(s.entity_id));
            out.L2.push({
              entity_type: s.entity_type,
              应答形态: Array.isArray(res) ? 'array' : (res && typeof res === 'object' ? Object.keys(res) : typeof res),
              ok: res && typeof res === 'object' ? res.ok : undefined,
              errorCode: res && typeof res === 'object' ? res.errorCode : undefined,
              行数: Array.isArray(res) ? res.length : (res && Array.isArray(res.data) ? res.data.length : null),
            });
          } catch (e) { out.L2.push({ entity_type: s.entity_type, 错: String((e && e.message) || e).slice(0, 200) }); }

          // L3：抽屉装配
          try {
            const model = await window.EvidenceDrawer.buildEvidenceModel({
              entityType: s.entity_type, entityId: String(s.entity_id), fieldCode: s.field_code || null,
            });
            out.L3.push({
              entity_type: s.entity_type, empty: model && model.empty,
              模型键: model && typeof model === 'object' ? Object.keys(model) : typeof model,
              roots: model && model.roots ? model.roots.length : null,
              ancestors: model && model.ancestors ? model.ancestors.length : null,
              descendants: model && model.descendants ? model.descendants.length : null,
            });
          } catch (e) { out.L3.push({ entity_type: s.entity_type, 错: String((e && e.message) || e).slice(0, 200) }); }
        }
      } catch (e) { out.错 = String((e && e.message) || e); }
      return out;
    }, (facts.样例 || []).map(s => ({ entity_type: s.entity_type, entity_id: s.entity_id, field_code: s.field_code })));
    save();

    const L2 = rec.判据.渲染层.L2 || [];
    const L3 = rec.判据.渲染层.L3 || [];
    assert('L2 前置：IPC 应答形态已取到（候选集非空）', L2.length > 0, L2.map(x => x.entity_type));
    assert('L2：provenance:ofEntity 回得到行', L2.every(x => Number(x.行数) > 0), L2);
    assert('L3：buildEvidenceModel 装配出非空模型', L3.every(x => x.empty === false), L3);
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
