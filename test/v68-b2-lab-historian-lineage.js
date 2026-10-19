'use strict';

/**
 * V6.8 RV2 补：化验报告写任务、历史库回填两条写值路径必须留下真实来源血缘。
 *
 * 此前：化验写任务直接 UPDATE、不写血缘（证据依据显示「来源未识别」）；历史库回填由渲染层
 * 逐格走手工改值接口（历史库来源被记成「手工录入」）。修复后两者都按文件来源计算，
 * 且无上游血缘时如实为「来源未识别」，任务格子血缘不带 timestamp（防被批次窗口聚合误认成上游）。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
function test(name, run) {
  try { run(); passed += 1; console.log(`  PASS ${name}`); }
  catch (error) { failed += 1; console.error(`  FAIL ${name}\n    ${error && error.stack || error}`); }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-rv2b-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'rv2b.db'));
    const db = database.getDatabase();
    const { labReportService } = require(path.join(root, 'dist', 'services', 'lab-report-service'));
    const { backfillTaskFromHistorian } = require(path.join(root, 'dist', 'services', 'task-historian-backfill-service'));
    const { inspectTaskValueEvidence } = require(path.join(root, 'dist', 'services', 'task-value-evidence-service'));
    const { recordAggregateFileLineage } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));

    const processCode = 'needle_coke';
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'RV2 补回归工艺', 1)`).run(processCode);
    const stamp = Date.now();
    const labCode = `rv2b_lab_${stamp}`;
    const labNoSourceCode = `rv2b_lab_nosrc_${stamp}`;
    const histCode = `rv2b_hist_${stamp}`;
    const orphanCode = `rv2b_orphan_${stamp}`;
    // Z1 ㉕：回填覆盖产品与中间产物层（空格补 T₀，已有值不覆盖）。
    const prodCode = `rv2b_prod_${stamp}`;
    const prodKeepCode = `rv2b_prodkeep_${stamp}`;
    const stageCode = `rv2b_stage_${stamp}`;
    for (const code of [labCode, labNoSourceCode, histCode, orphanCode, prodCode, prodKeepCode, stageCode]) {
      db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code)
        VALUES (?,?,'c','number','process','temperature',?)`).run(code, code, processCode);
    }
    const userId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('v68-rv2b','V6.8 RV2 回归员','x','admin',1)`).run().lastInsertRowid);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,creator_user_id,target_summary,process_code)
      VALUES (?,?, 'process_optimization', 'V6.8 RV2 回归员', ?, 'RV2 lineage', ?)`)
      .run(`V68-RV2B-${stamp}`, 'V6.8 RV2 补回归', userId, processCode).lastInsertRowid);
    const areaId = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index)
      VALUES (?,'RV2-AREA','RV2 区域',0)`).run(taskId).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index)
      VALUES (?,?,'RV2-STAGE','RV2 工段',0)`).run(taskId, areaId).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
      VALUES (?,?,'RV2-UNIT','RV2 装置','unit',0)`).run(taskId, stageId).lastInsertRowid);
    const metricRow = code => Number(db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,unit) VALUES (?,?,?,?,?,'c')`)
      .run(taskId, stageId, unitId, code, code).lastInsertRowid);
    const labRowId = metricRow(labCode);
    const labNoSourceRowId = metricRow(labNoSourceCode);
    const histRowId = metricRow(histCode);
    const orphanRowId = metricRow(orphanCode);
    const prodRowId = Number(db.prepare(`INSERT INTO task_product_result_values (task_id,field_code,field_name,unit) VALUES (?,?,?,'c')`)
      .run(taskId, prodCode, prodCode).lastInsertRowid);
    const prodKeepRowId = Number(db.prepare(`INSERT INTO task_product_result_values (task_id,field_code,field_name,current_value_number,unit) VALUES (?,?,?,42.5,'c')`)
      .run(taskId, prodKeepCode, prodKeepCode).lastInsertRowid);
    const stageRowId = Number(db.prepare(`INSERT INTO task_stage_result_values (task_id,task_process_stage_id,result_code,result_name,unit) VALUES (?,?,?,?,'c')`)
      .run(taskId, stageId, stageCode, stageCode).lastInsertRowid);

    // ── 化验报告写任务 ───────────────────────────────────────────────────────
    const labFile = path.join(dir, 'rv2b-lab.xlsx');
    fs.writeFileSync(labFile, `rv2b lab report ${stamp}`);
    const labSha = crypto.createHash('sha256').update(fs.readFileSync(labFile)).digest('hex');
    const contract = { sourceSystem: 'lab_report', sourceRecord: 'rv2b-lab.xlsx', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true };
    const labResult = labReportService.writeToTask(taskId, [{ field_code: labCode, value: 42.5, cell: 'B5' }],
      '2026-09-01T08:00:00', contract, 'V6.8 RV2 回归员', { filePath: labFile, templateId: null, templateName: 'RV2 模板', actorUserId: userId });
    const noSourceResult = labReportService.writeToTask(taskId, [{ field_code: labNoSourceCode, value: 7 }],
      '2026-09-01T08:00:00', contract, 'V6.8 RV2 回归员');

    const lineageOf = rowId => db.prepare(`SELECT * FROM data_lineage_records
      WHERE entity_type='task_process_metric_value' AND entity_id=? ORDER BY created_at,id`).all(String(rowId));

    test('化验写任务：每个写入格子都有 LAB_RESULT/FILE 逐值血缘，定位到文件哈希与单元格', () => {
      assert.strictEqual(labResult.written, 1);
      assert.strictEqual(labResult.lineageRecorded, 1, '带文件来源写入必须记录血缘');
      const rows = lineageOf(labRowId);
      assert.strictEqual(rows.length, 1, `应有且仅有一条血缘，实际 ${rows.length}`);
      const lineage = rows[0];
      assert.strictEqual(lineage.acquisition_source, 'FILE');
      assert.strictEqual(lineage.source_file_sha256, labSha, '血缘必须记真实文件 SHA');
      const locator = JSON.parse(lineage.source_locator);
      assert.strictEqual(locator.cell, 'B5');
      assert.strictEqual(locator.value_column, 'actual_value');
      assert.strictEqual(lineage.timestamp, null, '任务格子血缘不得带 timestamp（防被批次窗口聚合误认成上游）');
      assert.ok(lineage.import_batch_id > 0, '必须挂在导入回执上');
    });

    test('化验写任务不带文件来源时不冒充文件来源：证据依据为「来源未识别」', () => {
      assert.strictEqual(noSourceResult.written, 1);
      assert.strictEqual(noSourceResult.lineageRecorded, 0);
      assert.strictEqual(lineageOf(labNoSourceRowId).length, 0);
    });

    // ── 历史库回填 ─────────────────────────────────────────────────────────
    const receipt = code => Number(db.prepare(`INSERT INTO historian_import_batches
      (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at,process_code,data_origin)
      VALUES (?,?,3,NULL,NULL,'imported','V6.8 RV2 回归员',?,'needle_coke','IMPORTED')`)
      .run(`${code}.csv`, crypto.createHash('sha256').update(code).digest('hex'), new Date().toISOString()).lastInsertRowid);
    const histBatch = receipt(`hist-${stamp}`);
    const orphanBatch = receipt(`orphan-${stamp}`);
    const lin = recordAggregateFileLineage({
      // 与回执同一个文件哈希（真实导入即如此；此前写死 'b'×64 与回执不一致，Z1 ㊹ 冻结快照时会被判来源不符）
      batchId: histBatch, fileName: 'rv2b-dcs.csv', fileSha256: crypto.createHash('sha256').update(`hist-${stamp}`).digest('hex'), sourceSystem: 'DCS_FILE_EXPORT',
      declaredBy: 'V6.8 RV2 回归员', declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'A',
      fields: [histCode, prodCode, prodKeepCode, stageCode].map((fieldCode, i) => ({ fieldCode, tag: `TI-RV2-${i}`, firstTimestamp: '2026-09-01T04:00:00' })),
    }, db);
    assert.strictEqual(lin.records, 4, '夹具：回执聚合血缘必须登记成功');
    const ingestion=require(path.join(root,'dist/services/observation-ingestion-service'));
    for(const batchId of [histBatch,orphanBatch]) db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)").run(batchId,new Date().toISOString());
    const sample={run(batchId,fieldCode,sampledAt,value){ingestion.ingestObservations(db,batchId,[{fieldCode,sampledAt,value}]);}};
    for (const [at, value] of [['2026-09-01T08:00:00', 510], ['2026-09-01T06:00:00', 505], ['2026-09-01T04:00:00', 500]]) {
      sample.run(histBatch, histCode, at, value);
      sample.run(orphanBatch, orphanCode, at, value + 1);
    }
    for (const code of [prodCode, prodKeepCode, stageCode]) sample.run(histBatch, code, '2026-09-01T08:00:00', 88.25);

    const backfill = backfillTaskFromHistorian({
      taskId, t0Iso: '2026-09-01T08:00:00', intervalMins: 120, actor: { userId, name: 'V6.8 RV2 回归员' },
    }, db);

    test('历史库回填由服务端写值：命中字段回填、无样本字段计入 no_data', () => {
      assert.strictEqual(backfill.filled, 5, JSON.stringify(backfill));
      assert.ok(backfill.no_data_codes.includes(labCode) && backfill.no_data_codes.includes(labNoSourceCode));
      const row = db.prepare('SELECT current_value,value_t_minus_1,value_t_minus_2,sample_interval_mins,actual_value FROM task_process_metric_values WHERE id=?').get(histRowId);
      assert.deepStrictEqual([row.current_value, row.value_t_minus_1, row.value_t_minus_2, row.sample_interval_mins], [510, 505, 500, 120]);
      // ㉕：实际值为空时补 T₀（界面完成度与提交审核按它判断）。
      assert.strictEqual(row.actual_value, 510, '工艺参数实际值为空时必须补 T₀');
    });

    test('㉕ 回填覆盖产品与中间产物：空格补 T₀，已有的数不覆盖', () => {
      const prod = db.prepare('SELECT current_value_number c, actual_value_number a FROM task_product_result_values WHERE id=?').get(prodRowId);
      assert.deepStrictEqual([prod.c, prod.a], [88.25, 88.25]);
      const keep = db.prepare('SELECT current_value_number c, actual_value_number a FROM task_product_result_values WHERE id=?').get(prodKeepRowId);
      assert.deepStrictEqual([keep.c, keep.a], [42.5, 88.25], '已有当前值不得被覆盖，只补空的实际值');
      assert.strictEqual(db.prepare('SELECT current_value_number v FROM task_stage_result_values WHERE id=?').get(stageRowId).v, 88.25);
      const prodLineage = db.prepare("SELECT COUNT(*) n FROM data_lineage_records WHERE entity_type='task_product_result_value' AND entity_id=? AND source_system='HISTORIAN_BACKFILL'").get(String(prodRowId)).n;
      assert.strictEqual(prodLineage, 2, '产品两格各一条回填血缘');
    });

    test('历史库回填格子血缘经转换边连到导入回执的 FILE 血缘，且不是手工来源', () => {
      const rows = lineageOf(histRowId);
      assert.strictEqual(rows.length, 4, '三个时刻格子 + 实际值各一条血缘');
      for (const row of rows) {
        assert.strictEqual(row.acquisition_source, 'INTERNAL', '回填不是手工录入');
        assert.strictEqual(row.timestamp, null, '任务格子血缘不得带 timestamp');
        const parent = db.prepare(`SELECT r.acquisition_source FROM data_transformations t
          JOIN data_lineage_records r ON r.id=t.input_lineage_id WHERE t.output_lineage_id=?`).get(row.id);
        assert.ok(parent && parent.acquisition_source === 'FILE', '必须经转换边连到导入回执的 FILE 血缘');
      }
      assert.strictEqual(backfill.unlinked_cells, 4, '无上游血缘的回执样本应计为未连通（孤立行 3 个时刻 + 实际值）');
    });

    test('Z1 ㊹ 回填同事务冻结文件来源证据快照：每个导入回执一份、恒 BLOCKED、窗为 [T₀−最大偏移, T₀]', () => {
      const snap = backfill.evidence_snapshots;
      assert.ok(snap, '回填结果必须带 evidence_snapshots');
      assert.deepStrictEqual(snap.failures, [], `不应有发布失败：${JSON.stringify(snap.failures)}`);
      assert.deepStrictEqual(snap.window, { start: '2026-09-01T04:00:00', end: '2026-09-01T08:00:00' });
      assert.strictEqual(snap.published.length, 1, '只有 histBatch 能追溯到文件根，孤立回执不得出快照');
      assert.strictEqual(snap.published[0].import_batch_id, histBatch);
      const row = db.prepare('SELECT evidence_status, source_kind, evidence_window_start s, evidence_window_end e, fact_count, payload_json FROM task_file_evidence_snapshots WHERE id=?').get(snap.published[0].snapshot_id);
      assert.ok(row, '快照必须落库');
      assert.strictEqual(row.evidence_status, 'BLOCKED', '文件来源快照不得冒充权威生产证据');
      assert.deepStrictEqual([row.s, row.e], ['2026-09-01T04:00:00', '2026-09-01T08:00:00']);
      assert.strictEqual(row.fact_count, snap.published[0].fact_count);
      const facts = JSON.parse(row.payload_json).facts;
      assert.ok(facts.every(f => f.locator.range_kind === 'historian_backfill' && f.locator.anchor_t0 === '2026-09-01T08:00:00' && typeof f.locator.historian_reading_key === 'string' && JSON.parse(f.locator.historian_reading_key)[0] === 'historian_field_reading.v1'), '每条事实须带回填锚点与显式字段时间定位键');
      assert.ok(snap.excluded_cells >= 4, `孤立回执的 4 个格子必须被排除在快照外，实际 ${snap.excluded_cells}`);
      const task = db.prepare('SELECT evidence_window_start s, evidence_window_end e, evidence_window_source src FROM analysis_tasks WHERE id=?').get(taskId);
      assert.deepStrictEqual([task.s, task.e, task.src], ['2026-09-01T04:00:00', '2026-09-01T08:00:00', 'historian_backfill'], '任务证据窗须按回填窗写入');
    });

    const evidence = inspectTaskValueEvidence(taskId, null, db);
    test('任务证据依据按真实来源计算：化验、历史库回填为文件来源；无上游或无来源为未识别；无手工', () => {
      assert.strictEqual(evidence.byEntity[`task_process_metric_value:${labRowId}`], 'file', '化验写入应为文件来源');
      assert.strictEqual(evidence.byEntity[`task_process_metric_value:${histRowId}`], 'file', '历史库回填应为文件来源');
      assert.strictEqual(evidence.byEntity[`task_process_metric_value:${orphanRowId}`], 'unclassified', '上游无血缘不得冒充文件来源');
      assert.strictEqual(evidence.byEntity[`task_process_metric_value:${labNoSourceRowId}`], 'unclassified', '无文件来源不得冒充文件来源');
      assert.strictEqual(evidence.manual, 0, `不应出现手工来源，实际 ${JSON.stringify(evidence)}`);
      assert.strictEqual(evidence.basis, 'mixed');
    });

    test('渲染层回填不再逐格调用手工改值接口', () => {
      const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-data-editor.js'), 'utf8');
      const fn = (src.match(/window\.doHistorianBackfill\s*=\s*async function[\s\S]*?\n};/) || [])[0] || '';
      assert.ok(/backfillFromHistorian\(/.test(fn), '应调用服务端回填接口');
      assert.ok(!/updateMetricValue\(/.test(fn), '不得再逐格走手工改值接口');
    });
  } finally {
    try { database && database.closeDatabase && database.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`v68-b2-lab-historian-lineage: ${passed}/${passed + failed} passed`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
