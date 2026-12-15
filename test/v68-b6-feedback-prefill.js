'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-b6-'));
  let database;
  let exitCode = 1;
  try {
    app.setPath('userData', userData);
    database = require(path.join(root, 'dist/main/database'));
    database.initDatabase(path.join(userData, 'b6.db'));
    const db = database.getDatabase();
    const fieldCode = 'v68_b6_quality';
    db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES('V68-B6','B6合成工艺',0)").run();
    db.prepare(`INSERT OR IGNORE INTO field_dictionary (field_code,field_name,unit,data_type,field_category,process_code)
      VALUES (?, 'B6 化验质量', '%', 'number', 'product', 'V68-B6')`).run(fieldCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks(
      task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,created_at,updated_at
    ) VALUES('V68-B6','V68-B6','current_optimization','awaiting_feedback','B6 测试','B6 测试','V68-B6',?,?)`)
      .run('2026-07-31T00:00:00.000Z', '2026-07-31T00:00:00.000Z').lastInsertRowid);
    db.prepare(`INSERT INTO task_product_result_values(task_id,field_code,field_name,actual_value_number,unit)
      VALUES(?,?, 'B6 化验质量',8,'%')`).run(taskId, fieldCode);
    const recommendationId = Number(db.prepare(`INSERT INTO recommendations(
      task_id,recommendation_code,recommendation_type,goal_type,goal_text,
      action_target_type,action_target_code,action_target_name,action_direction,
      suggested_range_min,suggested_range_max,unit,priority_level,risk_level,confidence_level,
      expert_decision_status,created_at,updated_at
    ) VALUES(?,'V68-B6-R','x','x','x','metric',?,'B6 质量','increase',10,12,'%',1,'low','high','pending',?,?)`)
      .run(taskId, fieldCode, '2026-07-31T00:00:00.000Z', '2026-07-31T00:00:00.000Z').lastInsertRowid);
    const decisions = require(path.join(root, 'dist/services/recommendation-decision-workflow-service'))
      .recommendationDecisionWorkflowService;
    const approve = () => decisions.decide({
      recommendation_id: recommendationId,
      expert_decision_status: 'accepted',
      final_execution_value: 11,
      expected_decision_status: 'pending',
      decision_at: '2026-08-01T08:00:00.000Z',
      idempotency_key: 'v68-b6-decision',
    }, { name: 'B6 测试员', role: 'admin' });

    // 同一批准值不能跨单位、跨工艺或用于未登记的字段；被拒不得留下已决状态。
    db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES('V68-B6-OTHER','B6异工艺',0)").run();
    db.prepare("INSERT INTO field_dictionary(field_code,field_name,unit,data_type,field_category,process_code) VALUES('b6_other_quality','B6异工艺质量','%','number','product','V68-B6-OTHER')").run();
    for (const [code, unit] of [[fieldCode,null],[fieldCode,'ppm'],['b6_other_quality','%'],['b6_unregistered','%']]) {
      db.exec('SAVEPOINT b6_mismatch');
      try {
        db.prepare('UPDATE recommendations SET action_target_code=?,unit=? WHERE id=?').run(code, unit, recommendationId);
        assert.throws(approve, error => error.errorCode === 'APPROVAL_FIELD_MISMATCH');
        assert.strictEqual(db.prepare('SELECT expert_decision_status FROM recommendations WHERE id=?').get(recommendationId).expert_decision_status, 'pending');
      } finally {
        db.exec('ROLLBACK TO b6_mismatch; RELEASE b6_mismatch');
      }
    }
    const accepted = approve();
    assert.strictEqual(accepted.recommendation.expert_decision_status, 'accepted');
    assert.strictEqual(accepted.recommendation.unit, '%');

    const { writeImportReceipt } = require(path.join(root, 'dist/services/import-receipt-service'));
    const { recordOrigin } = require(path.join(root, 'dist/services/data-provenance-service'));
    const service = require(path.join(root, 'dist/services/recommendation-effectiveness-service'))
      .recommendationEffectivenessService;
    function insertImportedSample({ sourceSystem, fileName, sampledAt, value, valueKind = 'OBSERVED' }) {
      sampledAt=sampledAt.slice(0,19); // This fixture explicitly uses historian wall-time.
      const sha = crypto.createHash('sha256').update(`${sourceSystem}:${fileName}:${sampledAt}:${value}:${valueKind}`).digest('hex');
      const batchId = writeImportReceipt({
        fileName,
        fileSha256: sha,
        rowCount: 1,
        timeFrom: sampledAt,
        timeTo: sampledAt,
        importedBy: 'B6 测试员',
        processCode: 'V68-B6',
        sourceDeclaredBy: 'B6 测试员',
        sourceDeclaredAt: '2026-08-02T00:00:00.000Z',
      }, db);
      require('./helpers/canonical-historian-fixture')(db,{batchId,processCode:'V68-B6',fieldCode,readings:[{sampledAt,value}]});
      const readingKey=require(path.join(root,'dist/services/historian-reading-identity')).historianReadingKey(fieldCode,sampledAt);
      recordOrigin({
        dataClass: sourceSystem === 'LIMS_FILE_EXPORT' ? 'LAB_RESULT' : 'TIMESERIES',
        entityType: sourceSystem === 'LIMS_FILE_EXPORT' ? 'historian_field_reading' : undefined,
        entityId: sourceSystem === 'LIMS_FILE_EXPORT' ? readingKey : undefined,
        fieldCode,
        valueKind,
        acquisitionSource: 'FILE',
        verificationStatus: 'VERIFIED',
        qualityGrade: 'B',
        sourceSystem,
        sourceFileSha256: sha,
        sourceLocator: `${fileName}#${fieldCode}`,
        importBatchId: batchId,
        sourceDeclaredBy: 'B6 测试员',
        sourceDeclaredAt: '2026-08-02T00:00:00.000Z',
        timestamp: sampledAt,
        value,
        originalValue: sourceSystem === 'LIMS_FILE_EXPORT' ? { dataClass: 'LAB_RESULT', sampleNo: fileName } : undefined,
        unit: '%',
      }, db);
      return { readingKey, batchId, sha };
    }

    const beforeDecision = insertImportedSample({ sourceSystem: 'DCS_FILE_EXPORT', fileName: 'before-decision.csv', sampledAt: '2026-07-31T23:00:00.000Z', value: 99 });
    const executionEarly = insertImportedSample({ sourceSystem: 'DCS_FILE_EXPORT', fileName: 'execution-early.csv', sampledAt: '2026-08-02T08:00:00.000Z', value: 10 });
    const execution = insertImportedSample({ sourceSystem: 'DCS_FILE_EXPORT', fileName: 'execution-latest.csv', sampledAt: '2026-08-02T09:00:00.000Z', value: 12 });
    insertImportedSample({ sourceSystem: 'DCS_FILE_EXPORT', fileName: 'prediction-shaped.csv', sampledAt: '2026-08-02T10:00:00.000Z', value: 999, valueKind: 'PREDICTED' });

    let prefill = service.prefillImportedValues(taskId).find(row => row.recommendation_id === recommendationId);
    assert.ok(prefill, 'accepted recommendation should receive an imported-evidence draft');
    assert.strictEqual(prefill.field_code, fieldCode);
    assert.strictEqual(prefill.decision_at, '2026-08-01T08:00:00.000Z', 'window must start at the recorded expert decision');
    assert.ok(prefill.executed.reading_key,'B6_CURRENT_KEY_IS_EXPLICIT_AND_NOT_ROW_ID');
    assert.strictEqual(prefill.executed.value, 12, 'actual execution should use the newest post-decision DCS observation');
    assert.strictEqual(prefill.executed.reading_key, execution.readingKey);
    assert.strictEqual(prefill.observed, null, 'no LIMS assay means observed value stays pending');

    for (const [label, source] of [
      ['B6_FORGED_READING_KEY_REJECTED', { reading_key: JSON.stringify(['historian_field_reading.v1', fieldCode, '2026-08-02T09:00:01']), receipt_id: execution.batchId }],
      ['B6_WRONG_RECEIPT_CANNOT_BORROW_READING_PROVENANCE', { reading_key: execution.readingKey, receipt_id: executionEarly.batchId }],
    ]) {
      assert.throws(() => service.upsert({
        recommendation_id: recommendationId,
        executed_value: 12,
        execution_source: source,
      }, 'B6 测试员'), undefined, label);
      console.log(`PASS ${label}`);
    }
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM recommendation_effectiveness WHERE recommendation_id=?').get(recommendationId).n,
      0, '伪造/错回执来源拒绝时不得留下反馈记录');

    let saved = service.upsert({
      recommendation_id: recommendationId,
      executed_value: prefill.executed.value,
      execution_source: {reading_key:prefill.executed.reading_key,receipt_id:prefill.executed.batch_id},
    }, 'B6 测试员');
    assert.strictEqual(saved.executed_value, 12);
    assert.ok(JSON.parse(saved.missing_json).includes('Observed'), 'missing chemistry must remain pending after partial save');

    insertImportedSample({ sourceSystem: 'LIMS_FILE_EXPORT', fileName: 'pre-decision-assay.csv', sampledAt: '2026-07-31T23:30:00.000Z', value: 98 });
    const firstAssay = insertImportedSample({ sourceSystem: 'LIMS_FILE_EXPORT', fileName: 'assay-first.csv', sampledAt: '2026-08-03T08:00:00.000Z', value: 10.5 });
    prefill = service.prefillImportedValues(taskId).find(row => row.recommendation_id === recommendationId);
    assert.strictEqual(prefill.observed.value, 10.5, 'later imported LIMS value should fill the still-empty observed draft');
    assert.strictEqual(prefill.observed.reading_key, firstAssay.readingKey);

    const lateAssay = insertImportedSample({ sourceSystem: 'LIMS_FILE_EXPORT', fileName: 'assay-late.csv', sampledAt: '2026-08-04T08:00:00.000Z', value: 11.25 });
    prefill = service.prefillImportedValues(taskId).find(row => row.recommendation_id === recommendationId);
    assert.strictEqual(prefill.observed.value, 11.25, 'reopening after a late import should refresh from the newest in-window LIMS evidence');
    assert.strictEqual(prefill.observed.reading_key, lateAssay.readingKey);

    saved = service.upsert({
      recommendation_id: recommendationId,
      executed_value: prefill.executed.value,
      observed_value: prefill.observed.value,
      execution_source: {reading_key:prefill.executed.reading_key,receipt_id:prefill.executed.batch_id},
      observation_source: {reading_key:prefill.observed.reading_key,receipt_id:prefill.observed.batch_id},
    }, 'B6 测试员');
    assert.strictEqual(saved.observed_value, 11.25);
    assert.deepStrictEqual(JSON.parse(saved.missing_json), []);
    const audit = db.prepare(`SELECT detail_json FROM audit_logs
      WHERE action_code='RECOMMENDATION_EFFECTIVENESS_RECORDED' AND action_target_id=? ORDER BY id DESC LIMIT 1`)
      .get(recommendationId);
    const auditDetail = JSON.parse(audit.detail_json);
    assert.strictEqual(auditDetail.imported_sources.executed.reading_key, execution.readingKey, 'saved execution prefill should retain its imported source in audit');
    assert.strictEqual(auditDetail.imported_sources.observed.reading_key, lateAssay.readingKey, 'saved observation prefill should retain the LIMS source in audit');
    assert.strictEqual(db.prepare('SELECT source_system FROM data_lineage_records WHERE id=?').get(auditDetail.imported_sources.observed.lineage_id).source_system,
      'LIMS_FILE_EXPORT', 'observed source must resolve to imported lab evidence');
    assert.notStrictEqual(auditDetail.imported_sources.observed.reading_key, firstAssay.readingKey);

    const page = fs.readFileSync(path.join(root, 'src/renderer/pages/page-feedback-center.js'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'src/main/preload.ts'), 'utf8');
    const ipc = fs.readFileSync(path.join(root, 'src/main/ipc/recommendation-effectiveness.ts'), 'utf8');
    assert.ok(page.includes('recommendationEffectiveness.prefillImported'), 'feedback center should load imported evidence each time it opens');
    assert.ok(page.includes('观察结果来源：LIMS 化验'), 'UI should identify LIMS provenance beside the observed value');
    assert.ok(page.includes('观察结果保持待补'), 'UI should explain that absent assay data remains pending');
    assert.ok(preload.includes('recommendationEffectiveness:prefillImported'));
    assert.ok(ipc.includes("ctx.assertEntityAccess('task',p.data.task_id,'read')"), 'prefill IPC must keep task read-scope checks');
    exitCode = 0;
    console.log('V6.8 B6 imported-feedback prefill, late assay refresh, provenance and predicted-value exclusion passed');
  } catch(error) {
    console.error('FAIL B6_IMPORTED_FEEDBACK',error.stack||error);
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
    app.exit(exitCode);
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
