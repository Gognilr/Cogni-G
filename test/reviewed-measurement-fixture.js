'use strict';
// Same isolated, previously reviewed source shape as v60-m1. This is not the
// v2 independent-receipt channel: a receipt alone never changes a model gate.
const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const { recordOrigin, recordConsumption } = require('../dist/services/data-provenance-service');

module.exports = function reviewedMeasurement(db, ledger, task, field, value, observedAt) {
  assert.match(path.basename(path.dirname(db.name)), /^cogni-v6(?:7-j41|8-s3-2-engine)-/);
  assert.ok(Number.isFinite(value));
  const source = 'synthetic-lab-import';
  const reviewer = 'synthetic-lab-review';
  return db.transaction(() => {
    const pending = db.prepare(`SELECT id,created_at FROM prediction_observations
      WHERE task_id=? AND target_field_code=? AND actual_value IS NULL AND data_origin<>'TEST_MANUAL'`).all(task, field);
    assert.ok(pending.length && pending.every(o => Date.parse(o.created_at) < Date.parse(observedAt)));
    const batch = db.prepare(`SELECT b.id FROM analysis_tasks t JOIN production_batches b
      ON b.id=t.production_batch_id AND b.process_code=t.process_code AND b.status='confirmed'
      WHERE t.id=? AND t.data_origin='IMPORTED'`).get(task);
    assert.ok(batch);
    const csv = 'field,value,unit,task,batch,observed_at\n' + [field,value,'kg',task,batch.id,observedAt].join(',') + '\n';
    const sha = crypto.createHash('sha256').update(csv).digest('hex');
    const receipt = Number(db.prepare(`INSERT INTO historian_import_batches
      (file_name,file_sha256,row_count,status,imported_by,imported_at)
      VALUES ('synthetic-measurement.csv',?,1,'lab_task_imported',?,?)`).run(sha,source,observedAt).lastInsertRowid);
    const table='task_product_result_values', column='actual_value_number';
    const rowId = Number(db.prepare(`INSERT INTO task_product_result_values
      (task_id,field_code,field_name,unit,actual_value_number,sampled_at,data_source)
      VALUES (?,?,?,'kg',?,?,'lab_report')`).run(task,field,field,value,observedAt).lastInsertRowid);
    // Check the exact cell and import against the source before creating the
    // fresh, reviewed fixture. Do not promote or update any existing lineage.
    const row = db.prepare(`SELECT p.field_code,p.actual_value_number,p.unit,p.task_id,t.production_batch_id,p.sampled_at
      FROM task_product_result_values p JOIN analysis_tasks t ON t.id=p.task_id WHERE p.id=?`).get(rowId);
    assert.deepStrictEqual(Object.values(row).map(String), csv.split('\n')[1].split(','));
    assert.strictEqual(db.prepare('SELECT file_sha256 FROM historian_import_batches WHERE batch_id=?').get(receipt).file_sha256,sha);
    const reviewedAt = new Date().toISOString();
    assert.ok(Date.parse(reviewedAt) >= Date.parse(observedAt));
    const cell = recordOrigin({
      dataClass:'LAB_RESULT', entityType:'task_product_result_value', entityId:String(rowId), fieldCode:field,
      valueKind:'OBSERVED', acquisitionSource:'FILE', verificationStatus:'VERIFIED', qualityGrade:'B',
      sourceSystem:'LIMS_FILE_EXPORT', sourceFileSha256:sha, importBatchId:receipt,
      sourceLocator:JSON.stringify({file_sha256:sha,cell:'B2',target_table:table,target_row_id:rowId,
        value_column:column,target_column:column,field_code:field,sampled_at:observedAt}),
      sourceDeclaredBy:source, sourceDeclaredAt:observedAt, value, originalValue:value, unit:'kg',
      verifiedBy:reviewer, verifiedAt:reviewedAt, verificationNote:'Synthetic source & measurement matched: B2',
    },db);
    recordConsumption({lineageIds:cell.id,consumerType:'task',consumerId:String(task),
      purpose:['lab_report_task',table,rowId,column].join(':')},db);
    const filled = ledger.backfillActualFromTask({task_id:task,field_code:field,actual_value:value,
      observed_at:observedAt,task_cell_lineage_id:cell.id},source);
    assert.strictEqual(filled.filled,true,JSON.stringify(filled));
    for (const {id} of pending) {
      const actual = ledger.get(id);
      assert.strictEqual(actual.actual_lineage_id,cell.id);
      assert.strictEqual(actual.actual_capture_method,'TASK_MEASUREMENT');
      assert.strictEqual(actual.actual_value,value);
    }
    return cell.id;
  })();
};
