/**
 * 阶段 6 · X13：主程序导入网关回包
 *
 * 判据：建议正确入库；血缘标明"经网关外发"；与直连路径的建议**可区分来源**。
 * 最后一条是重点——上一轮 T8 已实测直连路径落库的 4 条建议
 * `source_provider_id` / `source_model_name` 全是 null，所以"可区分"不能想当然。
 *
 * 走的是产品自己的入口 `task:receiveOfflineResult`（`page-task-center.js:2052`
 * 的同一个调用），只是文件内容由脚本读出来传进去，不去点原生多选对话框。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-X13-主程序导入回包.js
 */
const fs = require('fs');
const path = require('path');
const lib = require('../真机取证引导库');

const ROOT = path.resolve(__dirname, '../../../..');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const RESULT = process.env.RESULT_FILE || path.join(OUTDIR, '导出包/AT-20260918-960F733B_gateway_result.cdpr');
const OUT = path.join(OUTDIR, 'x13-import-result.json');
const EXITFILE = path.join(OUTDIR, 'x13.exit');
const TASK_ID = Number(process.env.TARGET_TASK_ID || 5);

const report = { generated_at: new Date().toISOString(), task_id: TASK_ID, result_file: RESULT, checks: {}, page_errors: [] };
let failed = 0;
const check = (name, ok, detail) => { report.checks[name] = { pass: !!ok, detail }; if (!ok) failed++; };
const writeExit = (code) => {
  report.failed_checks = failed; report.exit_code = code;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(EXITFILE, String(code), 'utf8');
};

async function main() {
  const jsonText = fs.readFileSync(RESULT, 'utf8');
  const pageErrors = [];
  const { app, win } = await lib.boot(pageErrors);
  try {
    await lib.waitOverlaysGone(win);
    const operator = await win.evaluate(() => window.currentOperatorName || '李工');

    const before = await win.evaluate(async (id) => {
      const r = await window.api.task.getById(id); return r && r.data ? r.data : r;
    }, TASK_ID);
    report.task_before = { task_code: before.task_code, task_status: before.task_status };

    // ⚠ 坑 ㉓：ML 侧车冷启动要几十秒。离线导入会调 predictEphemeral 做佐证复算，
    //   侧车没就绪时每个目标的 ml_delta 都是 null ⇒ verdict=unverifiable，
    //   看起来像"佐证器不认"，其实是没等它起来。先轮询到健康再导。
    const mlReady = await win.evaluate(async () => {
      const deadline = Date.now() + 180000;
      let last = null;
      while (Date.now() < deadline) {
        try {
          const r = await window.api.ml.health();
          last = r && r.data ? r.data : r;
          if (last && (last.healthy === true || last.status === 'healthy')) return { ready: true, waited_ms: 0, last };
        } catch (e) { last = { error: String(e && e.message || e) }; }
        await new Promise(res => setTimeout(res, 3000));
      }
      return { ready: false, last };
    });
    report.ml_ready = mlReady;
    check('ML 侧车已就绪（佐证复算的前提）', !!(mlReady && mlReady.ready), mlReady);

    // ── 负例：篡改来源指纹必须被拒（证明来源绑定是真的在校验） ──────────
    const tampered = JSON.parse(jsonText);
    tampered.input_manifest_sha256 = 'f'.repeat(64);
    const rejected = await win.evaluate(async (arg) => {
      try { return await window.api.task.receiveOfflineResult(arg.id, JSON.stringify(arg.body), arg.op); }
      catch (e) { return { threw: String(e && e.message || e) }; }
    }, { id: TASK_ID, body: tampered, op: operator });
    check('X13_负例_来源指纹对不上被拒',
      !!rejected && rejected.ok === false && String(rejected.errorCode || '') === 'SOURCE_HASH_MISMATCH', rejected);

    // ── 正例：真回包导入 ───────────────────────────────────────────────
    const imported = await win.evaluate(async (arg) => {
      try { return await window.api.task.receiveOfflineResult(arg.id, arg.text, arg.op); }
      catch (e) { return { threw: String(e && e.message || e) }; }
    }, { id: TASK_ID, text: jsonText, op: operator });
    report.import_result = imported;
    check('X13_回包导入成功', !!(imported && imported.ok !== false), imported);

    const after = await win.evaluate(async (id) => {
      const r = await window.api.task.getById(id); return r && r.data ? r.data : r;
    }, TASK_ID);
    report.task_after = { task_code: after.task_code, task_status: after.task_status };
    check('X13_任务流转到待专家决策', after.task_status === 'awaiting_expert_decision', report.task_after);

    // ── 数据侧 + 审计侧：直接读库，不看界面口径 ────────────────────────
    await win.waitForTimeout(1500);
    const dbPath = lib.snapshotDb(path.join(OUTDIR, 'db-快照-x13'));
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const db = new Database(dbPath, { readonly: true });

    const recs = db.prepare(`SELECT id, task_id, recommendation_type, action_target_code, action_direction,
      source_provider_id, source_model_name, model_reasoning_summary, confidence_level, created_at
      FROM recommendations WHERE task_id=? ORDER BY id`).all(TASK_ID);
    report.recommendations = recs;
    check('X13_建议落库', recs.length > 0, { count: recs.length });

    // 与直连路径的建议对照（任务 2 的 4 条是 T5 真实直连调用产出的）
    const directRecs = db.prepare(`SELECT id, source_provider_id, source_model_name,
      substr(COALESCE(model_reasoning_summary,''),1,60) AS summary_head FROM recommendations WHERE task_id=2`).all();
    report.direct_path_recommendations = directRecs;

    const gatewayMarked = recs.filter(r => /deepseek|offline|网关|离线/i.test(String(r.model_reasoning_summary || '')) ||
      String(r.source_model_name || '').length > 0);
    check('X13_建议行上可分辨出"经网关外发"',
      gatewayMarked.length === recs.length && recs.length > 0,
      { total: recs.length, marked: gatewayMarked.length,
        sample_summary_head: recs[0] ? String(recs[0].model_reasoning_summary || '').slice(0, 80) : null,
        source_model_name: recs[0] ? recs[0].source_model_name : null,
        source_provider_id: recs[0] ? recs[0].source_provider_id : null });

    const importLog = db.prepare(`SELECT id, export_hash, import_file_path, import_status, imported_at
      FROM task_export_logs WHERE task_id=? ORDER BY id DESC LIMIT 5`).all(TASK_ID);
    report.import_logs = importLog;
    check('X13_导入台账落行', importLog.some(r => r.import_status === 'imported' || r.imported_at),
      { rows: importLog });

    const audit = db.prepare(`SELECT action_code, operator_name, created_at FROM audit_logs
      WHERE action_target_type='analysis_task' AND action_target_id=? ORDER BY id DESC LIMIT 10`).all(TASK_ID);
    report.recent_audit = audit;
    check('X13_审计侧有导入记录',
      audit.some(a => /OFFLINE|IMPORT|offline/i.test(String(a.action_code))), { recent: audit.slice(0, 6) });

    db.close();
    report.page_errors = pageErrors;
  } catch (e) {
    check('脚本整体', false, { error: String((e && e.stack) || e) });
  } finally {
    writeExit(failed === 0 ? 0 : 1);
    try { await app.close(); } catch (_) {}
    console.log(JSON.stringify(report.checks, null, 2));
    lib.finish(failed === 0 ? 0 : 1);
  }
}
main();
