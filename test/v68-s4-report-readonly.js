'use strict';

/**
 * V6.8 S4-2c（S4-2a 复核移交③⑤ + S4 方案 §3.8）· 放大推演的「值行只读」「已归档口径」「报告与实测」服务端门。
 *
 * ③ 放大推演任务的值行来自基准任务经已确认映射的换算，在数据编辑器里手改会让值和来源对不上：
 *    服务端对这类任务的数值行写入 / 删除 / 区块清空 / 新增一律拒绝（错误码 SCALEUP_DEDUCTION_VALUES_READONLY、
 *    提示「放大基准值来自基准任务，如需调整请改基准任务后重新发起」），不只是前端隐藏；
 *    放行的只有「是否外发」「专家备注」两类不改数值的编辑；普通任务不受影响（防过度锁）。
 * ⑤ 「已归档」列表（listArchivedTasks）口径：结案的放大推演任务仍列出（只读展示），行上带任务类型 scale_up_deduction 可识别、
 *    可按类型过滤；归档快照不带特征上下文（feature_context 为 null），因此不会成为训练样本。
 * 报告：命中 / 偏高 / 偏低 / 待实测 / 无区间逐条判定；放大推演可选基准任务含草稿（Q8）但不含放大任务 / 回收站 / 无数值 / 别的工艺；
 *       放大任务的执行反馈实测不进偏置校正的最近窗口。
 * 接线：preload / 能力表 / IPC 三处同时登记 report、exportReport、basisTasks。
 * 变异反例见 docs/V6.8/取证/运行产物/S4-2c-*。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { buildWorld, dist, root } = require('./helpers/s4-deduction-world');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const MESSAGE = '放大基准值来自基准任务，如需调整请改基准任务后重新发起';
const readonlyError = e => e && e.errorCode === 'SCALEUP_DEDUCTION_VALUES_READONLY' && e.message === MESSAGE;

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-ro-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's4-ro.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const w = buildWorld();
    const { db } = w;
    const { processRepository: repo } = require(dist('repositories', 'process-repository'));
    const { taskRepository } = require(dist('repositories', 'task-repository'));
    const reportModule = require(dist('services', 'scaleup-deduction-report'));
    const evidence = require(dist('services', 'task-value-evidence-service'));

    const dedId = w.create().task_id;
    // 放大任务各表的行 id；中间产物层没有值行时补一行（直接 SQL，模拟历史上可能存在的行）
    const first = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE task_id=? ORDER BY id LIMIT 1`).get(id);
    const stageOf = db.prepare('SELECT id FROM task_process_stages WHERE task_id=? LIMIT 1').get(dedId);
    if (!db.prepare('SELECT 1 FROM task_stage_result_values WHERE task_id=?').get(dedId) && stageOf) {
      db.prepare(`INSERT INTO task_stage_result_values (task_id,task_process_stage_id,result_code,result_name,current_value_number) VALUES (?,?,?,?,?)`)
        .run(dedId, stageOf.id, 's42t_mid', '目标中间量', 3.5);
    }
    const dump = id => JSON.stringify(['task_process_metric_values', 'task_raw_material_metric_values', 'task_stage_result_values', 'task_product_result_values', 'task_raw_materials', 'task_device_areas']
      .map(t => db.prepare(`SELECT * FROM ${t} WHERE task_id=? ORDER BY id`).all(id)));
    const proc = first('task_process_metric_values', dedId);
    const raw = first('task_raw_material_metric_values', dedId);
    const prod = first('task_product_result_values', dedId);
    const stageRow = first('task_stage_result_values', dedId);
    const rawMat = first('task_raw_materials', dedId);
    const area = first('task_device_areas', dedId);

    // ═══ ③ 值行只读（服务端）═════════════════════════════════════════════════════════
    await test('夹具自检：放大任务三层 + 中间产物层都有值行；基准任务是普通任务', () => {
      for (const row of [proc, raw, prod, stageRow]) assert.ok(row, '放大任务应有四类值行');
      assert.strictEqual(db.prepare('SELECT task_type FROM analysis_tasks WHERE id=?').get(w.baseTask.id).task_type, 'current_optimization');
    });

    await test('③ 改数值（四类值行的每个写入口）→ 抛 SCALEUP_DEDUCTION_VALUES_READONLY + 原提示语；库里一个字节不变', () => {
      const before = dump(dedId);
      const cases = {
        updateProcess: () => repo.updateTaskProcessMetricValue(proc.id, { actual_value: 999 }),
        updateProcessTemporal: () => repo.updateTaskProcessMetricValue(proc.id, { setpoint_value: 1, is_external_send: 0 }),
        updateRaw: () => repo.updateTaskRawMaterialMetricValue(raw.id, { value_number: 999 }),
        updateStage: () => repo.updateTaskStageResultValue(stageRow.id, { current_value_number: 999 }),
        updateProduct: () => repo.updateTaskProductResultValue(prod.id, { actual_value_number: 999 }),
        deleteRawMetric: () => repo.deleteTaskRawMaterialMetricValue(raw.id),
        deleteProduct: () => repo.deleteTaskProductResultValue(prod.id),
        deleteRawMaterial: () => repo.deleteTaskRawMaterial(rawMat.id),
        deleteArea: () => repo.deleteTaskDeviceArea(area.id),
        clearRaw: () => repo.clearTaskSection(dedId, 'raw'),
        clearStage: () => repo.clearTaskSection(dedId, 'stage'),
        clearProduct: () => repo.clearTaskSection(dedId, 'product'),
        saveRawMetrics: () => repo.saveTaskRawMaterialMetrics(dedId, rawMat.id, [{ field_code: 'x', field_name: 'x', value_number: 1 }]),
        saveProcessMetrics: () => repo.saveTaskProcessMetricValues(dedId, proc.task_process_stage_id, proc.task_process_unit_id, [{ field_code: 'x', field_name: 'x', actual_value: 1 }]),
        saveStageResults: () => repo.saveTaskStageResultValues(dedId, stageRow.task_process_stage_id, [{ result_code: 'x', result_name: 'x', current_value_number: 1 }]),
        saveProducts: () => repo.saveTaskProductResultValues(dedId, [{ field_code: 'x', field_name: 'x', actual_value_number: 1 }]),
      };
      for (const [name, run] of Object.entries(cases)) assert.throws(run, readonlyError, `${name} 必须被拒`);
      assert.strictEqual(dump(dedId), before, '被拒的写入不得留下任何改动');
    });

    await test('③ 编辑器真实路径（手工修改 + 血缘事务）同样被拒，且不留手工修订血缘', () => {
      const lineage = () => db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get().n;
      const before = lineage();
      assert.throws(() => evidence.updateTaskValueWithManualLineage('task_process_metric_values', 'task_process_metric_value', proc.id,
        { actual_value: 5 }, { name: 'x' }, () => repo.updateTaskProcessMetricValue(proc.id, { actual_value: 5 })), readonlyError);
      assert.strictEqual(lineage(), before, '事务回滚，不留血缘');
      assert.strictEqual(db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=?').get(proc.id).actual_value, proc.actual_value);
    });

    await test('③ 放行：只改「是否外发」「专家备注」不改数值；普通任务（基准任务）数值照常可改可删可新增（防过度锁）', () => {
      repo.updateTaskProcessMetricValue(proc.id, { is_external_send: 0, expert_comment: '备注' });
      const row = db.prepare('SELECT * FROM task_process_metric_values WHERE id=?').get(proc.id);
      assert.strictEqual(row.is_external_send, 0);
      assert.strictEqual(row.expert_comment, '备注');
      assert.strictEqual(row.actual_value, proc.actual_value, '数值不变');
      repo.updateTaskRawMaterialMetricValue(raw.id, { is_external_send: 0 });
      repo.updateTaskProcessMetricValue(proc.id, { is_external_send: 1 });
      // 普通任务
      const baseProc = first('task_process_metric_values', w.baseTask.id);
      repo.updateTaskProcessMetricValue(baseProc.id, { actual_value: 190.125 });
      assert.strictEqual(db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=?').get(baseProc.id).actual_value, 190.125);
      repo.saveTaskProductResultValues(w.baseTask.id, [{ field_code: 's42f_extra', field_name: '额外', actual_value_number: 1 }]);
      const added = db.prepare("SELECT id FROM task_product_result_values WHERE task_id=? AND field_code='s42f_extra'").get(w.baseTask.id);
      assert.ok(added);
      repo.deleteTaskProductResultValue(added.id);
      assert.ok(!db.prepare('SELECT 1 FROM task_product_result_values WHERE id=?').get(added.id));
      repo.updateTaskProcessMetricValue(baseProc.id, { actual_value: 181.375 });
    });

    await test('③ 前端同口径：编辑器对放大任务只留外发开关，其余输入 / 按钮禁用，并展示同一句提示（静态）', () => {
      const src = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-data-editor.js'), 'utf8');
      assert.ok(src.includes("detail.task.task_type === 'scale_up_deduction') _tdeApplyDeductionReadOnly()"));
      assert.ok(src.includes(MESSAGE));
      const body = src.slice(src.indexOf('var TDE_DEDUCTION_HIDDEN_ACTIONS'), src.indexOf('// #37：回填上次保存的本地补充笔记'));
      assert.ok(body.includes("ctrl.closest('.mfc-send')") && body.includes('ctrl.disabled = true') && body.includes('btn.disabled = true'));
      for (const action of ['tde.clearTaskSection', 'tde.importTaskDataTemplate', 'tde.saveTaskDataEditor', 'tde.showHistorianBackfillModal']) assert.ok(body.includes(action), `${action} 应被隐藏`);
    });

    await test('③ 其余会写值行的入口同样拒绝：导入图谱子图 IPC、模板文件导入、化验 / 历史库回填（静态：每个入口自己带守卫，且在写之前）', () => {
      const read = p => fs.readFileSync(path.join(root, p), 'utf8');
      const proc = read('src/main/ipc/process.ts');
      const at = proc.indexOf("ipcMain.handle('process:importSubgraph'");
      assert.ok(at > 0);
      const next = proc.indexOf("ipcMain.handle('", at + 10);
      const block = proc.slice(at, next > 0 ? next : at + 3000);
      const guardAt = block.indexOf('assertTaskValuesWritable(db, taskId)');
      assert.ok(guardAt > 0, '导入子图 IPC 要拒放大任务');
      assert.ok(guardAt < block.indexOf('INSERT INTO'), '守卫要在第一条写入之前');
      for (const file of ['src/services/task-file-import-service.ts', 'src/services/lims-lab-handoff.ts', 'src/services/task-historian-backfill-service.ts']) {
        assert.ok(/isScaleupDeductionTask\(/.test(read(file)), `${file} 要拒放大任务`);
      }
    });

    // ═══ ⑤ 已归档口径 ═════════════════════════════════════════════════════════════════
    await test('⑤ 结案的放大任务出现在「已归档」列表：行带 task_type=scale_up_deduction 可识别、可按类型过滤；不带特征上下文，不会成为训练样本；普通结案任务不受影响', () => {
      const archive = id => {
        db.prepare("UPDATE analysis_tasks SET task_status='review_completed' WHERE id=?").run(id);
        const res = taskRepository.archiveTask(id, 'S42');
        assert.strictEqual(res.success, true, JSON.stringify(res));
      };
      const ordinary = taskRepository.createTask({
        task_name: 'S42 普通结案', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
        target_summary: 'x', creator_name: 'S42', creator_user_id: w.adminId, process_code: w.FROM,
      });
      archive(dedId); archive(ordinary.id);
      const all = taskRepository.listArchivedTasks({ limit: 50 }).tasks;
      const ded = all.find(r => r.original_task_id === dedId);
      assert.ok(ded, '结案的放大任务应出现在已归档列表（展示用，口径：列出并标注类型）');
      assert.strictEqual(ded.task_type, 'scale_up_deduction');
      assert.ok(all.find(r => r.original_task_id === ordinary.id), '普通结案任务照常列出');
      const onlyDed = taskRepository.listArchivedTasks({ task_type: 'scale_up_deduction', limit: 50 }).tasks;
      assert.deepStrictEqual(onlyDed.map(r => r.original_task_id), [dedId]);
      assert.strictEqual(JSON.parse(ded.snapshot_json).feature_context, null, '归档快照不带特征上下文');
      assert.notStrictEqual(JSON.parse(all.find(r => r.original_task_id === ordinary.id).snapshot_json).feature_context, undefined);
      // 渲染层：任务类型有人话标签
      const app = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
      assert.match(app, /scale_up_deduction:\s*'放大推演'/);
    });

    // ═══ 放大推演可选基准任务（Q8）═══════════════════════════════════════════════════
    await test('基准任务清单：起始级工艺下的草稿也可选（Q8）；放大任务本身 / 回收站 / 没有数值 / 别的工艺的任务不在清单里；不绑定工艺的级别返回空', () => {
      const mk = (name, pc, extra = {}) => taskRepository.createTask({
        task_name: name, task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
        target_summary: 'x', creator_name: 'S42', creator_user_id: w.adminId, process_code: pc, ...extra,
      });
      const empty = mk('S42 没有数值的草稿', w.FROM);
      // 同工艺放大（Q7）产生的放大任务：任务类型是放大推演、工艺却是起始级工艺、也有数值——只有任务类型排除能把它挡在清单外
      const sameProcessDeduction = mk('S42 同工艺放大任务', w.FROM);
      const other = mk('S42 别的工艺', w.TO);
      const trashed = mk('S42 回收站里的', w.FROM);
      for (const t of [other, trashed, sameProcessDeduction]) {
        const a = Number(db.prepare('INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,1)').run(t.id, 'ZA' + t.id, '区').lastInsertRowid);
        const s = Number(db.prepare('INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,1)').run(t.id, a, 'ZS' + t.id, '段').lastInsertRowid);
        const u = Number(db.prepare("INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,'reactor',1)").run(t.id, s, 'ZU' + t.id, '釜').lastInsertRowid);
        db.prepare('INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send) VALUES (?,?,?,?,?,?,1)').run(t.id, s, u, 's42f_temp', 't', 1.5);
      }
      db.prepare('UPDATE analysis_tasks SET is_archived=1 WHERE id=?').run(trashed.id);
      db.prepare("UPDATE analysis_tasks SET task_type='scale_up_deduction' WHERE id=?").run(sameProcessDeduction.id);
      const ids = w.scaleupDeductionService.listBasisTasks(w.projectId, 'lab').map(r => r.id);
      assert.ok(ids.includes(w.baseTask.id), '草稿基准任务应在清单里');
      for (const [label, id] of [['放大任务（目标级工艺）', dedId], ['放大任务（与起始级同工艺）', sameProcessDeduction.id], ['没有数值', empty.id], ['别的工艺', other.id], ['回收站', trashed.id]]) assert.ok(!ids.includes(id), `${label}不应在清单里`);
      assert.deepStrictEqual(w.scaleupDeductionService.listBasisTasks(w.projectId, 'prod'), [], '没建档案的级别为空');
      assert.deepStrictEqual(w.scaleupDeductionService.listBasisTasks(w.projectId, 'nope'), []);
    });

    // ═══ 旧偏置不冒充具名监测证据 ═════════════════════════════════════════════════
    await test('Q027：未定稿的裸反馈与 5 条放大任务反馈均不能写全局偏置；有完整来源的正例见 v70-w53-feedback-evidence', () => {
      const { biasCorrectionService } = require(dist('services', 'bias-correction-service'));
      const ordinary = taskRepository.createTask({
        task_name: 'S42 偏置普通任务', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
        target_summary: 'x', creator_name: 'S42', creator_user_id: w.adminId, process_code: w.FROM,
      });
      db.prepare('INSERT INTO ml_prediction_results (task_id, prediction_json, shap_json, model_version) VALUES (?, ?, ?, ?)')
        .run(ordinary.id, JSON.stringify({ predictions: [{ field_code: 's42_bias_field', predicted_value: 10 }] }), '[]', 'bias-test');
      const feedback = (taskId, values) => db.prepare(`INSERT INTO execution_feedbacks (task_id, feedback_user, actual_result_summary, actual_values_json) VALUES (?, 'S42', 'x', ?)`)
        .run(taskId, JSON.stringify(values));
      feedback(ordinary.id, { s42_bias_field: 12 });
      for (let i = 0; i < 5; i++) feedback(dedId, { s42_bias_field: 99 });
      biasCorrectionService.recomputeAndStoreBias(ordinary.id, JSON.stringify({ s42_bias_field: 12 }));
      const row = db.prepare("SELECT bias_value, n_samples FROM pred_bias_state WHERE field_code='s42_bias_field'").get();
      assert.strictEqual(row, undefined);
      const legacy = biasCorrectionService.applyCorrection([{field_code:'s42_bias_field',predicted_value:1.123456789}]);
      assert.strictEqual(legacy[0].corrected_value,1.123456789);
      assert.strictEqual(legacy[0].n_samples,0);
    });

    // ═══ 报告判定 ═════════════════════════════════════════════════════════════════════
    await test('报告判定：命中 / 高于 / 低于 / 待实测 / 无区间；区间颠倒按有序处理；报告 HTML 转义用户文本、不含字段编码', () => {
      const j = reportModule.judgeVerdict;
      assert.deepStrictEqual(j(150, 250, 200), { verdict: 'hit', deviation: 0 });
      assert.deepStrictEqual(j(150, 250, 250), { verdict: 'hit', deviation: 0 });
      assert.deepStrictEqual(j(150, 250, 250.5), { verdict: 'above', deviation: 0.5 });
      assert.deepStrictEqual(j(150, 250, 149), { verdict: 'below', deviation: 1 });
      assert.strictEqual(j(150, 250, null).verdict, 'no_actual');
      assert.strictEqual(j(null, null, 5).verdict, 'no_range');
      assert.strictEqual(j(250, 150, 200).verdict, 'hit');
      // 任务名里带 HTML：导出 HTML 必须转义
      db.prepare("UPDATE analysis_tasks SET task_name=? WHERE id=?").run('放大<script>alert(1)</script>', dedId);
      const html = reportModule.buildDeductionReport(dedId).html;
      assert.ok(!html.includes('<script>alert(1)</script>') && html.includes('&lt;script&gt;'));
      assert.throws(() => reportModule.buildDeductionReport(w.baseTask.id), /不是放大推演任务/);
      assert.strictEqual(reportModule.getDeductionReport(w.baseTask.id), null);
    });

    // ═══ 三处接线 ═════════════════════════════════════════════════════════════════════
    await test('接线：preload / 能力表 / IPC 同时登记 report、exportReport、basisTasks；三个 IPC 都过许可门 + 严格 schema + 实体访问；渲染适配器暴露', () => {
      const read = p => fs.readFileSync(path.join(root, p), 'utf8');
      const preload = read('src/main/preload.ts');
      const caps = read('src/main/ipc-capabilities.ts');
      const ipc = read('src/main/ipc/scaleup.ts');
      const api = read('src/renderer/pages/scaleup-api.js');
      for (const ch of ['report', 'exportReport', 'basisTasks']) {
        assert.ok(preload.includes(`ipcRenderer.invoke('scaleupDeduction:${ch}'`), `preload 缺 ${ch}`);
        assert.ok(caps.includes(`'scaleupDeduction:${ch}'`), `能力表缺 ${ch}`);
        const at = ipc.indexOf(`ipcMain.handle('scaleupDeduction:${ch}'`);
        assert.ok(at > 0, `IPC 缺 ${ch}`);
        const next = ipc.indexOf("ipcMain.handle('", at + 10);
        const block = ipc.slice(at, next > 0 ? next : at + 1400);   // 只看本通道自己的块，别把下一个通道的许可门算在它头上
        assert.ok(block.includes('licenseGuard: throwIfUnlicensed'), `${ch} 要过许可门`);
        assert.ok(block.includes('.strict()'), `${ch} 要严格 schema`);
        assert.ok(block.includes('assertEntityAccess'), `${ch} 要过实体访问`);
        if (ch === 'exportReport') assert.ok(block.includes("'export'"), '导出要按 export 口径过实体访问');
      }
      for (const fn of ['deductionReport', 'deductionExportReport', 'deductionBasisTasks']) assert.ok(api.includes(fn));
    });
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2c 放大推演值行只读 / 已归档口径 / 报告：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
