/**
 * 诊断（不是判据）：建任务时权威证据快照为什么把 4 个字段判成
 * 「血缘无法同时证明值、单位、时间窗、批次与工艺」。
 *
 * 做法：在主进程里给 `window-aggregate-lineage-service` 的导出函数打一层记录桩
 * （TS→CJS 后调用方是 `mod.fn(...)`，故补丁能拦到），再照常触发一次建任务。
 * 建任务会整体回滚，但桩记下的 recorded/skipped 留在内存里，照样能读回来。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-task-block-diagnosis.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);

    rec.diagnosis = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const aggMod = req(p.join(ap, 'dist', 'services', 'window-aggregate-lineage-service'));
      const taskMod = req(p.join(ap, 'dist', 'services', 'production-batch-task-service'));

      const captured = [];
      const key = Object.keys(aggMod).find(k => typeof aggMod[k] === 'function' && /record/i.test(k));
      const original = aggMod[key];
      aggMod[key] = function (...args) {
        const out = original.apply(this, args);
        try { captured.push(JSON.parse(JSON.stringify(out))); } catch (e) { captured.push({ error: String(e) }); }
        return out;
      };

      const batch = db.prepare("SELECT id,batch_no FROM production_batches WHERE status='confirmed' LIMIT 1").get();
      let createError = null;
      try {
        taskMod.productionBatchTaskService.createFromProductionBatch({
          batch_id: batch.id,
          creator_name: 'admin',
          creator_user_id: 1,
          creator_role: 'admin',
          responsible_user_id: 1,
          executor_user_id: 1,
          task_name: '诊断用任务',
          target_summary: '诊断用目标摘要',
        });
      } catch (e) { createError = String((e && e.message) || e); }
      aggMod[key] = original;

      const fields = ['fcc_cat_to_oil', 'fcc_prod_gasoline_ron', 'fcc_prod_lco_cetane', 'fcc_recycle_ratio'];
      const upstreamByField = {};
      for (const f of fields) {
        upstreamByField[f] = {
          import_batch: db.prepare("SELECT id,import_batch_id,verification_status,quality_grade,unit,timestamp FROM data_lineage_records WHERE field_code=? AND entity_type='import_batch'").all(f),
          perValueInWindow: db.prepare("SELECT COUNT(*) n FROM data_lineage_records WHERE field_code=? AND entity_type NOT IN ('import_batch','task_window_aggregate') AND timestamp BETWEEN ? AND ?").get(f, '2026-06-01T00:00:00', '2026-06-05T23:00:00'),
        };
      }
      return {
        patchedExport: key,
        batch,
        createError,
        captured,
        upstreamByField,
        dictUnits: db.prepare(`SELECT field_code,unit FROM field_dictionary WHERE field_code IN (${fields.map(() => '?').join(',')})`).all(...fields),
      };
    });
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
