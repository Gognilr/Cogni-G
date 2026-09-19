/**
 * 阶段 7 · C4「能力门进度复核」—— **全程只读，一行数据都不新造**。
 *
 * C4 是本轮核心产出：8 项能力门逐条给出「解锁 / 未解锁 + 还差多少」。
 *
 * ⚠ 本脚本刻意把它做成**三态**而不是二态，源码依据：
 *   · `runnable`         = metric_count >= runnableMinimum（`capability-gate-contract.ts` 的**算法可运行下限常量**）
 *   · `production_ready` = 还要求 `ml_readiness_configuration` 有 active=1 的**冻结阈值**，且六项 + OOD 逐条过
 *   · 拿不到冻结阈值时 `loadThresholds` 返 null ⇒ blocker `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`，
 *     `production_ready` 恒 false。**此时"生产差额"不可计算**——不能写 0、不能写"已解锁"。
 *
 * 三条防恒真（判据写完一律回问：回退修复后这条还会绿吗）：
 *   ① 先断言 getAll 返回**恰好 8 项**且 key 集合等于契约 8 键（候选集非空且形状正确）
 *   ② 逐项断言 current !== null。null 是「证据口径取不到」，跟 0 不是一回事（J21 形态）
 *   ③ 挑 3 项用**独立 SQL 复算**同一 metric，与服务层返回值对齐；不一致就记账，不"以服务层为准"
 *
 * 本脚本同时是 T10/T15 造反例的**基线**：造完删完再跑一次，8 项数字必须逐项相同。
 *
 * 用法（仓库根目录）：node docs/V6.7/取证/脚本/阶段7-C4-能力门进度只读.js
 * 可选：OUT_TAG=after 换产物名，用于造反例前后对比。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const TAG = process.env.OUT_TAG || 'baseline';
const OUT = path.resolve(__dirname, '..', '运行产物', `stage7-c4-capability-gates.${TAG}.json`);
const PROCESS_CODE = process.env.PROCESS_CODE || 'fcc';

const rec = {
  startedAt: new Date().toISOString(), 标签: TAG, 工艺: PROCESS_CODE,
  只读: true, pageErrors: [], 判据: {}, 断言: [],
};
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

/** 主进程侧：调产品自己的评估器，再用独立 SQL 复算交叉核对。全程不写任何表。 */
const probe = (app, processCode) => app.evaluate(async (_electron, code) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const has = (n) => !!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", n);
  const out = { 错: null };

  // ── 前置①：运行模式。非 PRODUCTION 时本轮多条禁令直接 return true，整段会变恒真。
  const rtm = req(p.join(ap, 'dist', 'services', 'runtime-mode-service'));
  out.runtime_mode = rtm.getActiveMode(db);

  // ── 前置②：契约 8 键与运行下限常量（数字来自源码，不是我写死的）
  const contract = req(p.join(ap, 'dist', 'services', 'capability-gate-contract'));
  out.contract_version = contract.CAPABILITY_GATE_CONTRACT_VERSION;
  out.契约键 = contract.CAPABILITY_GATE_DEFINITIONS.map(d => ({
    key: d.key, label: d.label, metric: d.metric,
    runnableMinimum: d.runnableMinimum, 统计单元: d.statisticalUnit,
    独立性要求: d.independenceRequirement, 降级说明: d.degradation, 下一步: d.nextAction,
  }));

  // ── 前置③：该工艺的模型登记。阈值按模型版本隔离，模型 ID 取不到 ⇒ 多项恒 null。
  out.模型登记 = has('ml_model_registry')
    // ⚠ 列名是 model_version，**没有 model_name**（探针第一版猜错过一次）。
    ? all('SELECT id,process_code,model_version,status,created_at,activated_at FROM ml_model_registry WHERE process_code=? ORDER BY id', code)
    : 'ml_model_registry 表不存在';
  const activeModel = Array.isArray(out.模型登记) ? out.模型登记.find(m => m.status === 'active') : null;
  const anyModel = Array.isArray(out.模型登记) && out.模型登记.length ? out.模型登记[out.模型登记.length - 1] : null;
  out.选用模型 = activeModel || anyModel || null;
  const modelId = out.选用模型 ? Number(out.选用模型.id) : undefined;

  // ── 前置④：冻结阈值表。这是 production_ready 的唯一来源（V6.5 S8：删掉即 fail-closed）。
  out.冻结阈值 = has('ml_readiness_configuration')
    ? all('SELECT id,process_code,model_registry_id,capability,active,created_at FROM ml_readiness_configuration ORDER BY id')
    : 'ml_readiness_configuration 表不存在';

  // ── 主取证：调产品自己的评估器
  const svc = req(p.join(ap, 'dist', 'services', 'ml-readiness-service')).mlReadinessService;
  out.能力门 = svc.getAll(code, modelId, db);

  // ── 交叉核对：三项用独立 SQL 复算同一 metric
  const cross = {};
  try {
    const derived = req(p.join(ap, 'dist', 'services', 'derived-metric-service'));
    cross.dag = derived.deriveDagEvidenceSummary(db, code);
  } catch (e) { cross.dag = { 错: String((e && e.message) || e) }; }
  try {
    cross.trust_score_独立SQL = one(`SELECT COUNT(*) AS n FROM prediction_observations p
      JOIN production_batches b ON b.id=p.batch_id
      WHERE b.process_code=? AND p.predicted_lower IS NOT NULL AND p.predicted_upper IS NOT NULL
        AND p.actual_value IS NOT NULL AND b.status='confirmed' AND b.data_quality_grade IN ('A','B')`, code).n;
  } catch (e) { cross.trust_score_独立SQL = { 错: String((e && e.message) || e) }; }
  try {
    cross.sop_envelope_独立SQL = one(`SELECT COUNT(DISTINCT t.production_batch_id) AS n
      FROM execution_feedbacks f
      JOIN analysis_tasks t ON t.id=f.task_id
      JOIN production_batches b ON b.id=t.production_batch_id
      WHERE t.process_code=? AND f.sample_class='A'
        AND b.status='confirmed' AND b.data_quality_grade IN ('A','B')`, code).n;
    cross.execution_feedbacks总数 = one('SELECT COUNT(*) AS n FROM execution_feedbacks').n;
    cross.sample_class分布 = all("SELECT COALESCE(sample_class,'(NULL)') AS sc,COUNT(*) AS n FROM execution_feedbacks GROUP BY sc");
  } catch (e) { cross.sop_envelope_独立SQL = { 错: String((e && e.message) || e) }; }
  out.交叉核对 = cross;

  // ── M8 资格基线（只读）。T10/T15 造反例前后要逐目标对比，确认没污染。
  try {
    const mq = req(p.join(ap, 'dist', 'services', 'model-qualification-service')).modelQualificationService;
    out.M8资格进度 = modelId ? mq.readinessProgress(modelId) : '无模型 ID';
    out.M8最近评估 = modelId ? mq.latest(modelId) : '无模型 ID';
  } catch (e) { out.M8资格进度 = { 错: String((e && e.message) || e) }; }

  // ── 血缘标签基线（ml-readiness 的 verified_labels 来源，T10 造行要确认不污染这里）
  try {
    out.血缘基线 = {
      总行数: one('SELECT COUNT(*) AS n FROM data_lineage_records').n,
      按value_kind: all('SELECT value_kind,COUNT(*) AS n FROM data_lineage_records GROUP BY value_kind'),
      task实体行数: one("SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type='task'").n,
      ASSUMED或BLOCKED: one("SELECT COUNT(*) AS n FROM data_lineage_records WHERE value_kind='ASSUMED' OR quality_grade='BLOCKED'").n,
    };
  } catch (e) { out.血缘基线 = { 错: String((e && e.message) || e) }; }

  return out;
// ⚠ 坑 ⑱ 的姊妹形态：`app.evaluate` 的自定义入参排第二个，**而且必须真的传进去**。
//   漏传时 code 是 undefined，前面几条 SQL 只是查不到行（看着像"库里没有"），
//   一直要到 `getAll` 才炸出「process_code 不合法」。探针第一版就这么假阴过一次。
}, processCode);

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app;
    const win = booted.win;
    await lib.captureToasts(win);

    // ⚠ 坑：登录后驾驶舱会立刻发一串 IPC 查询，`app.evaluate` 的探针可能**插进主进程
    //   正在进行的那条查询的 rowFactory 里**，better-sqlite3 抛
    //   「This database connection is busy executing a query」——不是探针 SQL 有问题。
    //   先静置，再带重试。
    await win.waitForTimeout(8000);
    let facts = null;
    for (let i = 1; i <= 6; i += 1) {
      try { facts = await probe(app, PROCESS_CODE); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]);
        save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据 = facts;
    save();

    // ══ 断言段 ══════════════════════════════════════════════════════════════
    assert('前置：运行模式为 PRODUCTION（否则多条禁令直接放行，整轮判据恒真）',
      facts.runtime_mode === 'PRODUCTION', facts.runtime_mode);

    // ① 候选集非空且形状正确
    const 契约键集 = (facts.契约键 || []).map(d => d.key).sort();
    const 返回键集 = (facts.能力门 || []).map(r => r.capability).sort();
    assert('①候选集形状：getAll 返回恰好 8 项，且 key 集合等于契约 8 键',
      返回键集.length === 8 && 契约键集.length === 8 && JSON.stringify(契约键集) === JSON.stringify(返回键集),
      { 契约键集, 返回键集 });

    // ② current 不得为 null（null = 证据口径取不到，跟 0 不是一回事）
    const 空口径 = (facts.能力门 || []).filter(r => r.effective_sample_count === null || r.effective_sample_count === undefined);
    assert('②逐项 current 非 null（null 属 EVIDENCE_METRIC_UNAVAILABLE，不得与 0 混同）',
      空口径.length === 0, 空口径.map(r => r.capability));

    // ③ 三项独立 SQL 复算与服务层对齐
    const byKey = Object.fromEntries((facts.能力门 || []).map(r => [r.capability, r]));
    const cross = facts.交叉核对 || {};
    const dag对齐 = cross.dag && typeof cross.dag.effective_event_count === 'number'
      && byKey.dag && byKey.dag.effective_sample_count === cross.dag.effective_event_count;
    assert('③-a DAG：服务层 effective_sample_count === deriveDagEvidenceSummary.effective_event_count',
      dag对齐, { 服务层: byKey.dag && byKey.dag.effective_sample_count, 独立复算: cross.dag && cross.dag.effective_event_count });
    assert('③-b TrustScore：服务层 === 独立 SQL 计数',
      byKey.trust_score && byKey.trust_score.effective_sample_count === cross.trust_score_独立SQL,
      { 服务层: byKey.trust_score && byKey.trust_score.effective_sample_count, 独立复算: cross.trust_score_独立SQL });
    assert('③-c SOP 包络：服务层 === 独立 SQL 计数（A 类反馈批次数）',
      byKey.sop_envelope && byKey.sop_envelope.effective_sample_count === cross.sop_envelope_独立SQL,
      { 服务层: byKey.sop_envelope && byKey.sop_envelope.effective_sample_count, 独立复算: cross.sop_envelope_独立SQL,
        执行反馈总数: cross.execution_feedbacks总数, sample_class分布: cross.sample_class分布 });

    // ④ 三态：门槛未冻结必须与"已解锁"分开
    const 未冻结 = (facts.能力门 || []).filter(r =>
      (r.quality_blockers || []).some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'));
    assert('④三态可分：凡 production_ready=false 的项，必须能说出是"下限没到"还是"门槛没冻结"',
      (facts.能力门 || []).every(r => r.production_ready === true || r.runnable === false
        || (r.quality_blockers || []).length > 0),
      { 门槛未冻结项: 未冻结.map(r => r.capability) });

    // ⑤ 谎报防线：不得有任何一项 production_ready=true 却没有冻结阈值
    const 谎报 = (facts.能力门 || []).filter(r => r.production_ready === true
      && (r.quality_blockers || []).some(b => b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'));
    assert('⑤谎报防线：不存在「没有冻结阈值却自称生产就绪」的项', 谎报.length === 0, 谎报.map(r => r.capability));

    // ══ 界面侧：8 项能力门在驾驶舱上的出口 ═════════════════════════════════
    await lib.gotoPage(win, 'page-dashboard');
    await win.waitForTimeout(4000);
    rec.判据.界面_驾驶舱 = await win.evaluate(async () => {
      const out = { 卡片数: 0, 卡片: [], 状态词统计: {}, 错: null };
      try {
        const grid = document.querySelector('.dash-cap-grid');
        if (!grid) { out.错 = '找不到 .dash-cap-grid'; return out; }
        const rows = Array.from(grid.children);
        out.卡片数 = rows.length;
        for (const row of rows) {
          const text = (row.innerText || '').replace(/\s+/g, ' ').trim();
          out.卡片.push(text.slice(0, 400));
          for (const w of ['生产证据已就绪', '仅技术可运行', '未达到技术下限', 'ML 离线']) {
            if (text.includes(w)) out.状态词统计[w] = (out.状态词统计[w] || 0) + 1;
          }
        }
      } catch (e) { out.错 = String((e && e.message) || e); }
      return out;
    });
    save();

    assert('界面侧：驾驶舱能力卡片数 === 8（8 项能力门都有界面出口）',
      rec.判据.界面_驾驶舱 && rec.判据.界面_驾驶舱.卡片数 === 8, rec.判据.界面_驾驶舱 && rec.判据.界面_驾驶舱.卡片数);
    assert('界面侧：界面用三态词区分，不把"门槛没冻结"说成已解锁',
      !!(rec.判据.界面_驾驶舱 && Object.keys(rec.判据.界面_驾驶舱.状态词统计 || {}).length > 0),
      rec.判据.界面_驾驶舱 && rec.判据.界面_驾驶舱.状态词统计);

    // ══ 界面侧：ML 监控页的就绪度面板（源码读实：只列 3 项）═══════════════
    await lib.gotoPage(win, 'page-ml-monitor');
    await win.waitForTimeout(6000);
    rec.判据.界面_ML监控 = await win.evaluate(() => {
      const out = { 面板在: false, 卡片数: 0, 文本: null };
      const panel = document.getElementById('mlReadinessPanel');
      out.面板在 = !!panel;
      if (panel) {
        out.卡片数 = panel.querySelectorAll('.ml-readiness-card').length;
        out.文本 = (panel.innerText || '').replace(/\s+/g, ' ').slice(0, 1500);
      }
      return out;
    });
    save();

    rec.判据.toasts = await lib.readToasts(win);
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    rec.finishedAt = new Date().toISOString();
    rec.断言失败数 = rec.断言.filter(a => !a.通过).length;
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
