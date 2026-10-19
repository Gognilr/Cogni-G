'use strict';
const assert = require('node:assert/strict');

/** Explicit synthetic fixture facts; never called from product code or used as an upgrade backfill. */
module.exports = function seedCanonicalHistorianFixture(db, { batchId, processCode, fieldCode, readings, origin = 'IMPORTED' }) {
  const root = require('node:path').resolve(__dirname, '../..');
  assert.ok(db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode), 'fixture process must exist');
  const field = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get(fieldCode);
  assert.ok(field, 'fixture field must exist');
  assert.ok(field.process_code == null || field.process_code === processCode, 'fixture must not move a field from another process');
  db.prepare('UPDATE field_dictionary SET process_code=? WHERE field_code=?').run(processCode, fieldCode);
  const receipt = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId);
  assert.ok(receipt && (receipt.process_code == null || receipt.process_code === processCode), 'fixture receipt scope must agree');
  db.prepare('UPDATE historian_import_batches SET process_code=?,data_origin=? WHERE batch_id=?').run(processCode, origin, batchId);
  const raw = require(require('node:path').join(root, 'dist/services/historian-raw-layer'));
  const tag = `FIXTURE-${fieldCode}`;
  const columnIndex = db.prepare('SELECT COALESCE(MAX(column_index),-1)+1 AS next FROM historian_raw_blocks WHERE batch_id=?')
    .get(batchId).next;
  raw.writeRawColumn(db, batchId, { tag, columnIndex, description: fieldCode }, readings);
  if (!db.prepare('SELECT 1 FROM historian_receipt_bindings WHERE batch_id=?').get(batchId)) {
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)").run(batchId, new Date().toISOString());
  }
  const fixtureBindings = db.prepare(`SELECT DISTINCT b.raw_tag_normalized,f.field_code FROM historian_raw_blocks b
    JOIN field_dictionary f ON b.raw_tag_normalized=upper('FIXTURE-'||f.field_code)
    WHERE b.batch_id=?`).all(batchId);
  const result = raw.deriveReceiptFields(db, batchId, {
    byTag: new Map(fixtureBindings.map(row => [row.raw_tag_normalized, { field_code: row.field_code, scale: 1, offset: 0 }])), ignored: new Set(),
  }, new Set([fieldCode]));
  assert.equal(result.rejected, 0, 'fixture canonical derivation must not reject readings');
  return result;
};
