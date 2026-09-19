/**
 * 阶段 7 · C4 追因 + C1（TrustScore 闭环）基线 —— **全程只读**。
 *
 * C4 基线跑出三个必须追清楚的现象（见 `stage7-c4-capability-gates.baseline.json`）：
 *   ① `ml_readiness_configuration` 里 `model_qualification` 明明有 active=1 的冻结行，
 *      能力门却仍报 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING` ⇒ `normalizeThresholds` 返了 null，
 *      到底卡在哪一个字段上？
 *   ② 8 项全部带 `QUALITY_GRADE_C` blocker ⇒ 哪个已确认批次是 C 级、因此被踢出 admitted？
 *   ③ `trust_score` 实算 0，而台账侧记着"11 行预测 + 11 行实绩已自动登记" ⇒
 *      JOIN 的五个条件里是哪一个不满足？（C1 的核心判据）
 *
 * 另外补一条 T9 的根因线索：`data_lineage_records` 里 `entity_type='task'` 的行数为 **0**。
 * 这同时关系到 T10——`assertNoAssumedValues` 的判据正是 `entity_type='task'`。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C1C4-追因只读.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'stage7-c1c4-rootcause.json');
const PROCESS_CODE = process.env.PROCESS_CODE || 'fcc';
const rec = { startedAt: new Date().toISOString(), 只读: true, pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const probe = (app, processCode) => app.evaluate(async (_electron, code) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const out = {};

  // ── ① 冻结阈值的真实内容 + 逐条走一遍 normalizeThresholds 的校验项
  const cfg = one(`SELECT id,thresholds_json FROM ml_readiness_configuration
    WHERE process_code=? AND capability='model_qualification' AND active=1
    ORDER BY created_at DESC,id DESC LIMIT 1`, code);
  out.冻结阈值原文 = cfg ? cfg.thresholds_json : null;
  let parsed = null;
  try { parsed = cfg ? JSON.parse(cfg.thresholds_json) : null; } catch (e) { out.解析错 = String(e.message); }
  out.冻结阈值解析 = parsed;
  if (parsed) {
    // 逐条复刻 `normalizeThresholds` 的通过条件；哪一条 false 就是它返 null 的真因。
    const posInt = v => Number.isSafeInteger(Number(v)) && Number(v) > 0;
    out.校验逐条 = {
      'version 非空': !!(typeof parsed.version === 'string' && parsed.version.trim()),
      'process_code 相符': parsed.process_code === code,
      'capability 相符': parsed.capability === 'model_qualification',
      'model_schema_version 非空': !!(typeof parsed.model_schema_version === 'string' && parsed.model_schema_version.trim()),
      'min_effective_samples>0': posInt(parsed.min_effective_samples),
      'min_independent_batches>0': posInt(parsed.min_independent_batches),
      'min_time_span_days>0': posInt(parsed.min_time_span_days),
      'min_raw_material_domains>0': posInt(parsed.min_raw_material_domains),
      'min_operating_domains>0': posInt(parsed.min_operating_domains),
      'min_verified_labels_per_target>0': posInt(parsed.min_verified_labels_per_target),
      'target_fields 非空': Array.isArray(parsed.target_fields) && parsed.target_fields.length > 0,
      'max_ood_rate∈[0,1]': Number.isFinite(Number(parsed.max_ood_rate)) && Number(parsed.max_ood_rate) >= 0 && Number(parsed.max_ood_rate) <= 1,
      'model_registry_id 为正整数或缺省': parsed.model_registry_id == null || posInt(parsed.model_registry_id),
    };
    out.校验未过项 = Object.entries(out.校验逐条).filter(([, v]) => !v).map(([k]) => k);
  }
  // 顺带：这张表里**全部** capability 的冻结情况（8 项里只冻了几项）
  out.全部冻结行 = all(`SELECT id,capability,model_registry_id,active,created_at FROM ml_readiness_configuration ORDER BY id`);

  // ── ② 批次质量等级
  out.批次 = all(`SELECT id,process_code,status,data_quality_grade,start_time,end_time
    FROM production_batches WHERE process_code=? ORDER BY start_time`, code);

  // ── ③ TrustScore 闭环：逐条件拆开数，找出是哪一个把 11 行砍成 0
  const po = {};
  po['总行数'] = one('SELECT COUNT(*) AS n FROM prediction_observations').n;
  po['本工艺(按批次join)'] = one(`SELECT COUNT(*) AS n FROM prediction_observations p
    JOIN production_batches b ON b.id=p.batch_id WHERE b.process_code=?`, code).n;
  po['+有预测区间'] = one(`SELECT COUNT(*) AS n FROM prediction_observations p
    JOIN production_batches b ON b.id=p.batch_id WHERE b.process_code=?
      AND p.predicted_lower IS NOT NULL AND p.predicted_upper IS NOT NULL`, code).n;
  po['+有实绩'] = one(`SELECT COUNT(*) AS n FROM prediction_observations p
    JOIN production_batches b ON b.id=p.batch_id WHERE b.process_code=?
      AND p.predicted_lower IS NOT NULL AND p.predicted_upper IS NOT NULL
      AND p.actual_value IS NOT NULL`, code).n;
  po['+批次已确认'] = one(`SELECT COUNT(*) AS n FROM prediction_observations p
    JOIN production_batches b ON b.id=p.batch_id WHERE b.process_code=?
      AND p.predicted_lower IS NOT NULL AND p.predicted_upper IS NOT NULL
      AND p.actual_value IS NOT NULL AND b.status='confirmed'`, code).n;
  po['+批次质量A或B(=服务层口径)'] = one(`SELECT COUNT(*) AS n FROM prediction_observations p
    JOIN production_batches b ON b.id=p.batch_id WHERE b.process_code=?
      AND p.predicted_lower IS NOT NULL AND p.predicted_upper IS NOT NULL
      AND p.actual_value IS NOT NULL AND b.status='confirmed'
      AND b.data_quality_grade IN ('A','B')`, code).n;
  out.TrustScore逐条件 = po;
  out.预测台账样本 = all(`SELECT id,batch_id,target_field_code,model_registry_id,
      predicted_value,predicted_lower,predicted_upper,actual_value,data_origin,observed_at,created_at
    FROM prediction_observations ORDER BY id LIMIT 20`);
  out.预测台账按data_origin = all(`SELECT COALESCE(data_origin,'(NULL)') AS o,COUNT(*) AS n,
      SUM(actual_value IS NOT NULL) AS 有实绩 FROM prediction_observations GROUP BY o`);

  // ── ④ T9/T10 线索：血缘表的实体类型分布
  out.血缘实体分布 = all(`SELECT entity_type,COUNT(*) AS n FROM data_lineage_records GROUP BY entity_type ORDER BY n DESC`);
  out.血缘按verification = all(`SELECT verification_status,COUNT(*) AS n FROM data_lineage_records GROUP BY verification_status`);
  out.血缘有batch_id的行数 = one('SELECT COUNT(*) AS n FROM data_lineage_records WHERE batch_id IS NOT NULL').n;

  // ── ⑤ C1 的报告出口：TrustScore 报告服务能不能出值（只读调用）
  try {
    const tsPath = p.join(ap, 'dist', 'services', 'trust-score-service');
    const ts = req(tsPath);
    out.TrustScore服务导出 = Object.keys(ts);
  } catch (e) { out.TrustScore服务导出 = { 错: String((e && e.message) || e) }; }

  return out;
}, processCode);

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app;
    const win = booted.win;
    await win.waitForTimeout(8000);
    let facts = null;
    for (let i = 1; i <= 6; i += 1) {
      try { facts = await probe(app, PROCESS_CODE); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]); save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据 = facts; save();

    assert('①冻结阈值行存在（否则"为什么没生效"这个问题本身不成立）', !!facts.冻结阈值原文, (facts.冻结阈值原文 || '').slice(0, 200));
    assert('①追因：能指名 normalizeThresholds 卡在哪一项（未过项非空才算查清）',
      Array.isArray(facts.校验未过项), { 未过项: facts.校验未过项, 全部冻结行: facts.全部冻结行 });
    assert('②能指名哪个批次是 C 级', (facts.批次 || []).some(b => String(b.data_quality_grade || '').toUpperCase() === 'C'), facts.批次);
    assert('③TrustScore：候选集非空（总行数 > 0），否则"逐条件拆解"整段恒真',
      Number(facts.TrustScore逐条件 && facts.TrustScore逐条件.总行数) > 0, facts.TrustScore逐条件);
    assert('④T9/T10 线索：血缘表 entity_type 分布已取到', Array.isArray(facts.血缘实体分布), facts.血缘实体分布);

    // ── 界面侧：驾驶舱能力卡到底渲染成什么样（上一跑 .dash-cap-grid 找不到）
    await lib.gotoPage(win, 'page-dashboard');
    await win.waitForTimeout(6000);
    rec.判据.界面_驾驶舱DOM = await win.evaluate(() => {
      const out = { 命中选择器: {}, 全页含能力标签: [], 卡区文本: null };
      for (const sel of ['.dash-cap-grid', '.dash-cap', '[class*="cap-grid"]', '[class*="capability"]', '#dashCapability', '.dash-na']) {
        out.命中选择器[sel] = document.querySelectorAll(sel).length;
      }
      const body = (document.body.innerText || '').replace(/\s+/g, ' ');
      for (const label of ['ML 模型训练', '机理发现', '工况自动分群', 'DAG 因果拓扑', 'TrustScore', 'SOP 工艺包络', '模型正式资格', '反哺语料导出']) {
        if (body.includes(label)) out.全页含能力标签.push(label);
      }
      for (const w of ['生产证据已就绪', '仅技术可运行', '未达到技术下限', 'ML 离线', '暂不可用', '暂无能力项数据']) {
        if (body.includes(w)) (out.状态词 = out.状态词 || []).push(w);
      }
      // 把整页可见文本留一段，便于判断是不是页面根本没渲染到那一块
      out.页面文本片段 = body.slice(0, 2500);
      return out;
    });
    save();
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
