'use strict';

/* V6.0 G2：表格型 LIMS 本地生产入口，不经测试直调适配器的回归。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-g2-prod-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'g2-production.db'));
    const db = database.getDatabase();
    const { limsImportService } = require(path.join(root, 'dist', 'services', 'lims-import-service'));
    db.prepare("INSERT OR IGNORE INTO process_defs(process_code,process_name) VALUES ('G2-PC','G2 LIMS 测试工艺')").run();
    db.prepare("INSERT INTO field_dictionary (field_code, field_name, data_type, field_category, unit, process_code) VALUES ('g2_moisture','G2 水分','number','quality','%','G2-PC')").run();

    const csv = path.join(dir, 'lims.csv');
    const content = [
      'sample_no,sampled_at,tested_at,review_status,method_no,item_name,value,unit',
      'S-001,2026-07-20 08:00:00,2026-07-20 10:00:00,approved,ASTM-D123,Moisture,0.35,%',
    ].join('\n');
    fs.writeFileSync(csv, content, 'utf8');
    const mappings = { Moisture: { field_code: 'g2_moisture' } };
    const preview = await limsImportService.preview(csv, mappings);
    assert.strictEqual(preview.validation.ok, true, '五项 LIMS 身份列完整时必须可预览');
    assert.strictEqual(preview.mapped.records.length, 1);
    const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(csv)).digest('hex');
    assert.strictEqual(preview.fileSha256, expectedSha, '导入凭证必须使用真实文件 SHA');

    const result = await limsImportService.importFile({ filePath: csv, mappings, operatorName: 'G2 测试员', processCode: 'G2-PC' });
    assert.deepStrictEqual({ inserted: result.inserted, lineage: result.lineageRecorded }, { inserted: 1, lineage: 1 });
    const receipt = db.prepare('SELECT file_sha256, data_origin FROM historian_import_batches WHERE batch_id=?').get(result.batchId);
    assert.strictEqual(receipt.file_sha256, expectedSha, '回执保存真实 SHA');
    assert.strictEqual(receipt.data_origin, 'IMPORTED', 'LIMS 产品入口必须把文件回执标记为 IMPORTED');
    const sampleSource = db.prepare(`SELECT b.data_origin, COUNT(*) AS sources
      FROM historian_observation_sources s
      JOIN historian_field_keys f ON f.field_id=s.field_id
      JOIN historian_import_batches b ON b.batch_id=s.batch_id
      WHERE s.batch_id=? AND f.field_code=? AND s.sampled_second=?
      GROUP BY b.data_origin`)
      .get(result.batchId, 'g2_moisture', Math.floor(Date.parse('2026-07-20T08:00:00Z') / 1000));
    assert.ok(sampleSource && sampleSource.sources === 1,
      'LIMS 化验样本必须由规范观测来源证明');
    assert.strictEqual(sampleSource.data_origin, receipt.data_origin,
      'LIMS 化验样本来源应继承回执来源，不能落入 LEGACY_EXISTING 默认值');
    const lineage = db.prepare("SELECT id, source_record_id, verification_status, source_file_sha256, original_value_json FROM data_lineage_records WHERE import_batch_id=?").get(result.batchId);
    assert.strictEqual(lineage.source_record_id, 'S-001');
    assert.strictEqual(lineage.verification_status, 'APPROVED');
    assert.strictEqual(lineage.source_file_sha256, expectedSha);
    const original = JSON.parse(lineage.original_value_json).originalValue;
    assert.deepStrictEqual({ sampledAt: original.sampledAt, testedAt: original.testedAt, methodNo: original.methodNo, reviewStatus: original.reviewStatus }, {
      sampledAt: '2026-07-20T08:00:00', testedAt: '2026-07-20T10:00:00', methodNo: 'ASTM-D123', reviewStatus: 'approved',
    }, '五项语义必须随逐值血缘保留');
    let alignmentRows;
    assert.doesNotThrow(() => { alignmentRows = limsImportService.listForAlignment('G2-PC'); },
      'LIMS_ALIGNMENT_LIST_SUPPORTS_CANONICAL_NESTED_READ');
    assert.ok(Array.isArray(alignmentRows) && alignmentRows.length === 1 && alignmentRows[0].source_record_id === 'S-001',
      'LIMS_ALIGNMENT_LIST_SUPPORTS_CANONICAL_NESTED_READ');
    assert.deepStrictEqual(alignmentRows, [{ id: lineage.id, sampled_at: '2026-07-20T08:00:00', tested_at: '2026-07-20T10:00:00', sample_no: 'S-001', source_record_id: 'S-001' }], 'G4 必须能只读消费真实 LIMS 化验记录');

    await assert.rejects(() => limsImportService.importFile({ filePath: csv, mappings, operatorName: 'G2 测试员' }), /已于.*导入/, '同一真实文件 SHA 必须阻断重复导入');
    const conflicting = path.join(dir, 'lims-conflict.csv');
    fs.writeFileSync(conflicting, content.replace('0.35', '0.36'), 'utf8');
    await assert.rejects(() => limsImportService.importFile({ filePath: conflicting, mappings, operatorName: 'G2 测试员' }), /已存在.*人工处置/, '同字段同采样时刻不得静默吞值或覆盖');
    await assert.rejects(() => limsImportService.importFile({ filePath: csv, mappings: {}, operatorName: 'G2 测试员' }), /未映射化验项目/, '未映射项目不得伪造 field_code 后入库');
    console.log('V6.0 G2 LIMS production entry regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
