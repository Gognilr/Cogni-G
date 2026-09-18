/**
 * 诊断（不是判据）：任务上下文里每个模型特征列到底从哪一层来、缺的那 20 列缺在哪。
 *
 * 只读：在主进程里构建**产品自己那条链用的同一个上下文包**
 *（`processRepository.getTaskDetail` → `taskContextBuilder.build`），
 * 按层列出 field_code 与它带的键，再与模型工件的 feature_cols 对齐。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-feature-coverage.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(5000);

    rec.diagnosis = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const fsm = req('fs');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const processRepo = req(p.join(ap, 'dist', 'repositories', 'process-repository'));
      const builder = req(p.join(ap, 'dist', 'services', 'task-context-builder'));

      const task = db.prepare('SELECT id,process_code FROM analysis_tasks ORDER BY id DESC LIMIT 1').get();
      const detail = processRepo.processRepository.getTaskDetail(task.id);
      const ctx = builder.taskContextBuilder.build(detail);

      const layer2 = [];
      for (const m of (ctx.layer2_raw_material || [])) {
        for (const metric of (m.metrics || [])) layer2.push({ field_code: metric.field_code, keys: Object.keys(metric) });
      }
      const layer3 = [];
      for (const area of (ctx.layer3_process_dynamic || [])) {
        for (const st of (area.stages || [])) {
          for (const u of (st.units || [])) {
            for (const metric of (u.metrics || [])) layer3.push({ field_code: metric.field_code, keys: Object.keys(metric) });
          }
        }
      }
      const layer4 = (ctx.layer4_intermediate || []).map(r => ({ result_code: r.result_code, keys: Object.keys(r) }));
      const layer5 = (ctx.layer5_product_quality || []).map(r => ({ field_code: r.field_code, keys: Object.keys(r) }));

      // 模型工件声明的特征列
      let featureCols = null;
      try {
        const modelDir = p.join(req('electron').app.getPath('userData'), 'ml', 'models', task.process_code);
        const meta = JSON.parse(fsm.readFileSync(p.join(modelDir, 'model_meta.json'), 'utf8'));
        featureCols = meta.feature_cols || meta.featureCols || (meta.schema && meta.schema.feature_cols) || null;
      } catch (e) { featureCols = { error: String(e) }; }

      // 值表里各字段的实际列值（判断 std 是不是真的没地方放）
      const tableCounts = {};
      for (const t of ['task_process_metric_values', 'task_raw_material_metric_values',
        'task_product_result_values', 'task_stage_result_values']) {
        try {
          tableCounts[t] = db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE task_id=?`).get(task.id).n;
        } catch (e) { tableCounts[t] = String(e); }
      }
      const processRows = db.prepare(
        'SELECT field_code,actual_value,fluctuation_value FROM task_process_metric_values WHERE task_id=? ORDER BY field_code',
      ).all(task.id);
      const rawRows = db.prepare(
        'SELECT field_code,value_number FROM task_raw_material_metric_values WHERE task_id=? ORDER BY field_code',
      ).all(task.id);
      const productRows = db.prepare(
        'SELECT field_code,actual_value_number FROM task_product_result_values WHERE task_id=? ORDER BY field_code',
      ).all(task.id);
      const stageRows = db.prepare(
        'SELECT result_code,current_value_number FROM task_stage_result_values WHERE task_id=? ORDER BY result_code',
      ).all(task.id);

      // fcc_recycle_ratio 为什么不在任务里：查它在字段字典与图谱绑定里的形态
      const recycle = {
        dict: db.prepare('SELECT field_code,field_name,process_code,field_category,unit FROM field_dictionary WHERE field_code=?').get('fcc_recycle_ratio'),
        graphBinding: db.prepare(`SELECT m.field_code,n.node_id,n.node_type,n.is_active
          FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id WHERE m.field_code=?`).all('fcc_recycle_ratio'),
        samples: db.prepare('SELECT COUNT(*) n,MIN(sampled_at) a,MAX(sampled_at) b FROM historian_samples WHERE field_code=?').get('fcc_recycle_ratio'),
      };
      // 同一批里"进得去"的字段做对照
      const control = {
        dict: db.prepare('SELECT field_code,field_category FROM field_dictionary WHERE field_code=?').get('fcc_rxn_temp'),
        graphBinding: db.prepare(`SELECT m.field_code,n.node_id,n.node_type,n.is_active
          FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id WHERE m.field_code=?`).all('fcc_rxn_temp'),
      };
      const windowId = db.prepare(`SELECT ssw.window_id FROM batch_process_windows bpw
        JOIN steady_state_windows ssw ON ssw.window_id=bpw.steady_state_window_id
        WHERE bpw.batch_id=(SELECT production_batch_id FROM analysis_tasks WHERE id=?) LIMIT 1`).get(task.id);

      return {
        task, windowId, tableCounts,
        featureCols: Array.isArray(featureCols) ? featureCols : featureCols,
        layer2, layer3Sample: layer3.slice(0, 3), layer3Fields: layer3.map(x => x.field_code),
        layer4, layer5,
        processRows, rawRows, productRows, stageRows,
        recycle, control,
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
