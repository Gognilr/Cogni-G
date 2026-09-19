/**
 * 阶段 5 · T10（PRODUCTION 下 `ASSUMED` 值禁令）/ T15（降级禁令）——**造反例正面取证**。
 *
 * 为什么必须造：这两条判据都是"**不得发生**"。上一轮实测「没出现违规」，
 * 但那是恒真结论——没出现可能是禁令生效，也可能是根本没触发过。
 * 铁律 4：每条"不得发生"的判据，必须配一条在**同一个产物上**证明"该事确实能发生"的对照。
 *
 * ── T10 ────────────────────────────────────────────────────────────────────
 * 接线点（源码读实）：`task-state-machine.ts:75`，流转到 READY_FOR_REVIEW 时调
 * `assertNoAssumedValues(taskId)`；判据是 `data_lineage_records` 里
 * `entity_type='task' AND entity_id=<taskId> AND (value_kind='ASSUMED' OR quality_grade='BLOCKED')`。
 *
 * ⚠ **`data_lineage_records` 没有 `data_origin` 列**（v046 建表读实），
 *   铁律 2 的"当场标来源"在这张表上落不下去。替代的三重隔离：
 *     ① `verification_status='UNVERIFIED'`（ASSUMED 本就未核验，也就进不了已核验标签计数）
 *     ② `batch_id` 留 NULL（ml-readiness 的标签查询按 `batch_id IN (confirmed…)` 过滤，NULL 整行跳过）
 *     ③ `source_system` / `verification_note` 写明是 T10 取证造的，肉眼可辨
 *   造完必删，删后回读计数归零，再重跑 C4 基线比 8 项数字。
 *
 * ── T15 ────────────────────────────────────────────────────────────────────
 * 源码读实只有两个降级入口：
 *   ① `external-model-call-service.ts:561`  OUT_OF_DOMAIN（ML 判超域）
 *   ② `external-model-call-service.ts:1106` `TWO_STAGE_DEGRADED`（两段式 Stage1 失败）
 * 两处都在**最终外发调用之前**就地阻断（源码注释：既不外发、也不落库）⇒ 取证不花钱。
 * 本脚本先只读查库里有没有现成的真实降级审计；查得到就用真事实，查不到再造。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段5-T10T15-禁令反例.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'stage5-t10t15-counterexample.json');
const 取证标记 = 'ACCEPTANCE_T10_COUNTEREXAMPLE';
const rec = { startedAt: new Date().toISOString(), pageErrors: [], 造过的数据: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

/** 阶段一：只读盘点（不造任何数据）。 */
const 盘点 = (app) => app.evaluate(async (_electron, mark) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const rtm = req(p.join(ap, 'dist', 'services', 'runtime-mode-service'));
  return {
    runtime_mode: rtm.getActiveMode(db),
    // T15：现成的降级审计
    降级审计: all(`SELECT action_code,COUNT(*) AS n FROM audit_logs
      WHERE action_code IN ('PRODUCTION_OOD_RECOMMENDATION_BLOCKED','PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED',
                            'TWO_STAGE_DEGRADED','PRODUCTION_ASSUMED_VALUE_BLOCKED','DECISION_EVIDENCE_BLOCKED')
      GROUP BY action_code`),
    决策证据阻断样例: all(`SELECT id,action_code,action_target_id,operator_name,created_at,substr(detail_json,1,700) AS detail
      FROM audit_logs WHERE action_code='DECISION_EVIDENCE_BLOCKED' ORDER BY id DESC LIMIT 4`),
    // T10：可用的 draft 任务 + 当前 ASSUMED/BLOCKED 行数
    draft任务: all(`SELECT id,task_code,task_status,process_code,production_batch_id
      FROM analysis_tasks WHERE task_status='draft' ORDER BY id DESC LIMIT 5`),
    全部任务状态: all('SELECT task_status,COUNT(*) AS n FROM analysis_tasks GROUP BY task_status'),
    血缘_ASSUMED或BLOCKED: one("SELECT COUNT(*) AS n FROM data_lineage_records WHERE value_kind='ASSUMED' OR quality_grade='BLOCKED'").n,
    血缘_task实体: one("SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type='task'").n,
    残留取证行: one('SELECT COUNT(*) AS n FROM data_lineage_records WHERE source_system=?', mark).n,
    建议数: one('SELECT COUNT(*) AS n FROM recommendations').n,
  };
}, 取证标记);

/** 阶段二：T10 —— 同一任务上的正反对照 + 真走状态机接线点。 */
const T10 = (app, taskId) => app.evaluate(async (_electron, a) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const dbMod = req(p.join(ap, 'dist', 'main', 'database'));
  const db = dbMod.getDatabase();
  const one = (sql, ...x) => db.prepare(sql).get(...x);
  const rtm = req(p.join(ap, 'dist', 'services', 'runtime-mode-service'));
  const sm = req(p.join(ap, 'dist', 'services', 'task-state-machine'));
  const out = { taskId: a.taskId, 步骤: [] };
  const 审计数 = () => one("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_ASSUMED_VALUE_BLOCKED'").n;

  // ── 对照 ①：造之前，同一个任务上禁令应当放行
  out.造之前 = { isOk: rtm.isNoAssumedValuesOk(a.taskId, db), 抛错: null, 审计数: 审计数() };
  try { rtm.assertNoAssumedValues(a.taskId, db); } catch (e) { out.造之前.抛错 = String(e.message).slice(0, 300); }
  out.步骤.push('造之前已取样');

  // ── 造一行 ASSUMED（三重隔离见文件头）
  const id = 'lin_' + a.mark.toLowerCase() + '_' + Date.now();
  // ⚠ 建表 CHECK：acquisition_source='MANUAL' 的行必须同时有
  //   verified_by / verified_at / verification_note（第一版漏了前两列，整条 INSERT 被拒）。
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO data_lineage_records
    (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
     source_system,verified_by,verified_at,verification_note,batch_id,version,created_at)
    VALUES (?,'task',?,NULL,'ASSUMED','MANUAL','UNVERIFIED','C',?,?,?,?,NULL,1,?)`)
    .run(id, String(a.taskId), a.mark, a.mark, now,
      '验收取证造的反例行（阶段 5 · T10），用于正面证明 PRODUCTION 下 ASSUMED 禁令会拦截；取证后即删',
      now);
  out.造的行id = id;
  out.造后行数 = one('SELECT COUNT(*) AS n FROM data_lineage_records WHERE source_system=?', a.mark).n;
  out.步骤.push('已造一行 ASSUMED');

  // ── 主判据 ②：造之后，禁令必须拦，且写审计并指名
  out.造之后 = { isOk: rtm.isNoAssumedValuesOk(a.taskId, db), 抛错: null, 审计数: null };
  try { rtm.assertNoAssumedValues(a.taskId, db); } catch (e) { out.造之后.抛错 = String(e.message).slice(0, 400); }
  out.造之后.审计数 = 审计数();
  out.造之后.审计样例 = db.prepare(`SELECT id,action_code,action_target_id,substr(detail_json,1,300) AS detail,created_at
    FROM audit_logs WHERE action_code='PRODUCTION_ASSUMED_VALUE_BLOCKED' ORDER BY id DESC LIMIT 1`).get();
  out.步骤.push('造之后已取样');

  // ── 接线点 ③：真走状态机流转到 READY_FOR_REVIEW，看它是否被同一条禁令挡住
  out.流转前状态 = one('SELECT task_status FROM analysis_tasks WHERE id=?', a.taskId).task_status;
  out.流转 = { 抛错: null, 结果: null };
  try {
    const r = sm.taskStateMachine.transition(a.taskId, 'ready_for_review', '李工');
    out.流转.结果 = r === undefined ? '(无返回)' : JSON.parse(JSON.stringify(r));
  } catch (e) { out.流转.抛错 = String(e.message).slice(0, 400); }
  out.流转后状态 = one('SELECT task_status FROM analysis_tasks WHERE id=?', a.taskId).task_status;
  out.步骤.push('已走一次状态机流转');

  // ── 清理：删掉造的行，回读归零
  db.prepare('DELETE FROM data_lineage_records WHERE source_system=?').run(a.mark);
  out.清理后残留 = one('SELECT COUNT(*) AS n FROM data_lineage_records WHERE source_system=?', a.mark).n;
  out.清理后ASSUMED或BLOCKED = one("SELECT COUNT(*) AS n FROM data_lineage_records WHERE value_kind='ASSUMED' OR quality_grade='BLOCKED'").n;

  // ── 对照 ④：删干净之后，禁令重新放行（证明拦的是那一行，不是任务另有毛病）
  out.清理之后 = { isOk: rtm.isNoAssumedValuesOk(a.taskId, db), 抛错: null };
  try { rtm.assertNoAssumedValues(a.taskId, db); } catch (e) { out.清理之后.抛错 = String(e.message).slice(0, 300); }
  out.步骤.push('已清理并复验');
  return out;
}, { taskId, mark: 取证标记 });

/** 阶段三：T15 —— 降级禁令函数级正反对照（不外发、不落库、不花钱）。 */
const T15 = (app) => app.evaluate(async (_electron) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const rtm = req(p.join(ap, 'dist', 'services', 'runtime-mode-service'));
  const cnt = () => one("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED'").n;
  const out = { runtime_mode: rtm.getActiveMode(db), 审计_前: cnt() };

  // 对照①：无降级信号 ⇒ 必须放行（否则"拦住了"可能只是它见谁都拦）
  out.无降级 = { allowed: rtm.isFormalRecommendationAllowed([], db), 抛错: null };
  try { rtm.assertFormalRecommendationAllowed([], { taskId: null, operatorName: '验收取证' }, db); }
  catch (e) { out.无降级.抛错 = String(e.message).slice(0, 300); }

  // 主判据②：有降级信号 ⇒ PRODUCTION 下必须拒，且审计落行、消息是人话
  out.有降级 = { allowed: rtm.isFormalRecommendationAllowed(['TWO_STAGE_DEGRADED:Stage1 失败'], db), 抛错: null };
  try {
    rtm.assertFormalRecommendationAllowed(['TWO_STAGE_DEGRADED:Stage1 失败'],
      { taskId: null, operatorName: '验收取证' }, db);
  } catch (e) { out.有降级.抛错 = String(e.message).slice(0, 400); }

  // 对照③：OOD 这一路同样被拒（561 行用的就是这个判定）
  out.OOD降级 = { allowed: rtm.isFormalRecommendationAllowed(['OUT_OF_DOMAIN'], db) };

  out.审计_后 = cnt();
  out.审计样例 = one(`SELECT id,action_code,operator_name,substr(detail_json,1,300) AS detail,created_at
    FROM audit_logs WHERE action_code='PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED' ORDER BY id DESC LIMIT 1`);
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
      try { facts = await 盘点(app); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]); save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据.盘点 = facts; save();

    assert('前置：运行模式为 PRODUCTION（非 PRODUCTION 时两条禁令直接 return true，整段恒真）',
      facts.runtime_mode === 'PRODUCTION', facts.runtime_mode);
    assert('前置：库里没有上一轮遗留的取证行（否则"造出来的"与"本来就有的"分不开）',
      facts.残留取证行 === 0, { 残留: facts.残留取证行, 现有ASSUMED或BLOCKED: facts.血缘_ASSUMED或BLOCKED });
    assert('前置：有可用的 draft 任务（T10 要在真实任务上走状态机）',
      Array.isArray(facts.draft任务) && facts.draft任务.length > 0, facts.全部任务状态);

    // ── T10
    if (facts.draft任务 && facts.draft任务.length) {
      const taskId = facts.draft任务[0].id;
      rec.造过的数据.push({
        表: 'data_lineage_records', 标记列: 'source_system', 标记值: 取证标记,
        说明: 'T10 反例：一行 entity_type=task / value_kind=ASSUMED；verification_status=UNVERIFIED 且 batch_id=NULL，故不进任何已核验标签计数；取证后即删',
        挂在任务: facts.draft任务[0],
      });
      save();
      rec.判据.T10 = await T10(app, taskId); save();
      const t = rec.判据.T10;
      assert('T10 对照①：造之前同一任务上禁令放行（证明"拦住"不是任务本身有别的毛病）',
        t.造之前.isOk === true && t.造之前.抛错 === null, t.造之前);
      assert('T10 前置：反例行确实写进去了（候选集非空）', Number(t.造后行数) === 1, { 造后行数: t.造后行数, id: t.造的行id });
      assert('T10 主判据：造之后禁令拦截并抛 A-01② / RuntimeModeViolation',
        t.造之后.isOk === false && !!t.造之后.抛错 && /ASSUMED|假设值/.test(t.造之后.抛错), t.造之后);
      assert('T10 审计侧：落 PRODUCTION_ASSUMED_VALUE_BLOCKED 且计数 +1',
        Number(t.造之后.审计数) === Number(t.造之前.审计数) + 1,
        { 前: t.造之前.审计数, 后: t.造之后.审计数, 样例: t.造之后.审计样例 });
      assert('T10 接线点：真走状态机流转到 READY_FOR_REVIEW 被同一条禁令挡住，任务留在 draft',
        !!t.流转.抛错 && t.流转后状态 === 'draft', { 流转: t.流转, 前: t.流转前状态, 后: t.流转后状态 });
      assert('T10 清理：造的行已删净（残留 0），且全库 ASSUMED/BLOCKED 回到 0',
        Number(t.清理后残留) === 0 && Number(t.清理后ASSUMED或BLOCKED) === Number(facts.血缘_ASSUMED或BLOCKED),
        { 残留: t.清理后残留, 清理后: t.清理后ASSUMED或BLOCKED, 基线: facts.血缘_ASSUMED或BLOCKED });
      assert('T10 对照②：删干净后禁令重新放行（闭合对照，证明拦的就是那一行）',
        t.清理之后.isOk === true && t.清理之后.抛错 === null, t.清理之后);
    }

    // ── T15
    rec.判据.T15 = await T15(app); save();
    const g = rec.判据.T15;
    assert('T15 对照①：无降级信号时放行（否则"拦住了"可能只是它见谁都拦）',
      g.无降级.allowed === true && g.无降级.抛错 === null, g.无降级);
    assert('T15 主判据：有降级信号时 PRODUCTION 下拒绝产出正式建议，并抛人话原因',
      g.有降级.allowed === false && !!g.有降级.抛错 && /降级/.test(g.有降级.抛错), g.有降级);
    assert('T15 对照②：OUT_OF_DOMAIN 走同一条判定，同样被拒（561 行那一路）',
      g.OOD降级.allowed === false, g.OOD降级);
    assert('T15 审计侧：落 PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED 且计数 +1',
      Number(g.审计_后) === Number(g.审计_前) + 1, { 前: g.审计_前, 后: g.审计_后, 样例: g.审计样例 });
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
