'use strict';

/* V5.7 A4：真实 SQLite 文件导入只能接收可追溯、质量合格且单位已核验的数据。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-a4-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'a4.db'));
    const db = database.getDatabase();
    // V119: historical read counts are derived from canonical observation sources.
    const countCanonicalSamples = () => db.prepare('SELECT COUNT(*) AS n FROM historian_observation_sources').get().n;
    const canonicalAt = sampledAt => db.prepare(`SELECT o.value, COUNT(s.batch_id) AS source_count
      FROM historian_observations o
      JOIN historian_field_keys f ON f.field_id=o.field_id
      LEFT JOIN historian_observation_sources s ON s.field_id=o.field_id AND s.sampled_second=o.sampled_second
      WHERE f.field_code='a4_temp' AND o.sampled_second=? GROUP BY o.field_id,o.sampled_second`)
      .get(Math.floor(Date.parse(`${sampledAt}Z`) / 1000));
    const { historianImportService } = require(path.join(root, 'dist', 'services', 'historian-import-service'));
    const { validateIndustrialDataContract } = require(path.join(root, 'dist', 'services', 'industrial-data-contract-service'));
    db.prepare("INSERT OR IGNORE INTO process_defs(process_code,process_name) VALUES ('A4-PC','A4 契约测试工艺')").run();
    db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, data_type, field_category, unit, process_code) VALUES ('a4_temp', 'A4 温度', 'number', 'process', 'C', 'A4-PC')").run();
    db.prepare("INSERT INTO historian_tag_mappings (tag_name, field_code, scale_factor, offset_value, enabled) VALUES ('A4-TI', 'a4_temp', 1, 0, 1)").run();
    const csv = path.join(dir, 'a4.csv');
    fs.writeFileSync(csv, 'time,A4-TI\n2026-07-15 08:00:00,100\n2026-07-15 08:05:00,101\n', 'utf8');
    const contract = {
      sourceSystem: 'historian_export', sourceRecord: 'DCS-HIST-20260715-01',
      sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true, sourceBatchOrCycle: 'B-20260715',
    };
    // V6.0 G1：文件导入必须带具名来源声明人（IPC 与数据网关页均传 operatorName）
    const report = await historianImportService.importFile({ filePath: csv, layout: 'wide', operatorName: '契约测试', dataContract: contract });
    assert.strictEqual(report.insertedSamples, 2, '合法契约应写入真实 SQLite 样本');
    assert.strictEqual(report.dataContract.eventTime, '2026-07-15T08:00:00', '采样时间必须来自文件样本');
    assert.strictEqual(report.dataContract.idempotencyKey.length, 64, '文件 SHA 应成为幂等键');
    assert.strictEqual(report.dataContract.resumeStrategy, 'reprocess_unmapped_only');
    assert.strictEqual(countCanonicalSamples(), 2, '合法契约写入的两条规范观测来源必须可核验');

    await assert.rejects(
      () => historianImportService.importFile({ filePath: csv, layout: 'wide', operatorName: '契约测试', dataContract: { ...contract, sourceSystem: 'unknown' } }),
      /不支持或不匹配的数据来源|来源/,
      '未知来源必须在写入前阻断',
    );
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n, 1, '未知来源不得创建批次');
    assert.throws(() => validateIndustrialDataContract({ ...contract, qualityCode: 'suspect' }, 'historian_export', '2026-07-15T08:00:00', 'key'), /待确认流程/, '质量差数据不得降级写入训练库');
    assert.throws(() => validateIndustrialDataContract({ ...contract, sourceTimezone: 'not-a-timezone' }, 'historian_export', '2026-07-15T08:00:00', 'key'), /IANA 时区/, '时区不明必须阻断');
    assert.throws(() => validateIndustrialDataContract({ ...contract, unitsConfirmed: false }, 'historian_export', '2026-07-15T08:00:00', 'key'), /单位/, '单位未确认必须阻断');

    const csvOverlap = path.join(dir, 'a4-overlap-same-value.csv');
    fs.writeFileSync(csvOverlap, 'time,A4-TI\n2026-07-15 08:05:00,101\n2026-07-15 08:10:00,102\n', 'utf8');
    const beforeOverlap = {
      batches: db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n,
      samples: countCanonicalSamples(),
    };
    const sameValueOverlap = await historianImportService.importFile({ filePath: csvOverlap, layout: 'wide', operatorName: '契约测试', dataContract: { ...contract, sourceRecord: 'DCS-HIST-20260715-02' } });
    assert.strictEqual(sameValueOverlap.duplicateSamples, 1, 'R33: 相同读数重叠应合并为已有规范观测');
    assert.strictEqual(sameValueOverlap.insertedSamples, 1, 'R33: 同一文件中新时刻仍应写入规范观测');
    assert.deepStrictEqual(canonicalAt('2026-07-15T08:05:00'), { value: 101, source_count: 2 },
      'R33/R43: 相同读数应由两个回执共同支持一个规范值');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n, beforeOverlap.batches + 1,
      'R33: 逐读数冲突/合并策略仍应保存完整导入回执');

    const csvConflict = path.join(dir, 'a4-overlap-conflict.csv');
    fs.writeFileSync(csvConflict, 'time,A4-TI\n2026-07-15 08:05:00,999\n2026-07-15 08:12:00,102\n', 'utf8');
    const beforeConflictSources = countCanonicalSamples();
    const conflictImport = await historianImportService.importFile({ filePath: csvConflict, layout: 'wide', operatorName: '契约测试', dataContract: { ...contract, sourceRecord: 'DCS-HIST-20260715-02-CONFLICT' } });
    assert.strictEqual(conflictImport.conflictSamples, 1, 'R33: 异值重叠必须作为单读数冲突留痕');
    assert.strictEqual(conflictImport.insertedSamples, 1, 'R33: 同文件无冲突读数仍应完整入规范层');
    assert.deepStrictEqual(canonicalAt('2026-07-15T08:05:00'), { value: 101, source_count: 2 },
      'R43: 未裁决异值不得改写已有规范值或伪装成canonical来源');
    const openConflict = db.prepare(`SELECT status,existing_value,incoming_value,existing_batch,incoming_batch
      FROM historian_observation_conflicts WHERE field_code='a4_temp' AND sampled_at='2026-07-15T08:05:00'
        AND incoming_batch=?`).get(conflictImport.batchId);
    assert.deepStrictEqual(openConflict, { status: 'OPEN', existing_value: 101, incoming_value: 999,
      existing_batch: Number(report.batchId), incoming_batch: Number(conflictImport.batchId) },
    'R33/R43: 异值冲突必须保留双方值与回执身份');
    assert.strictEqual(countCanonicalSamples(), beforeConflictSources + 1,
      'R33: 冲突回执不得成为规范来源，但同文件新读数仍需保留');

    const csvNextRange = path.join(dir, 'a4-next-range.csv');
    fs.writeFileSync(csvNextRange, 'time,A4-TI\n2026-07-15 08:20:00,104\n2026-07-15 08:25:00,105\n', 'utf8');
    const nextRange = await historianImportService.importFile({ filePath: csvNextRange, layout: 'wide', operatorName: '契约测试', dataContract: { ...contract, sourceRecord: 'DCS-HIST-20260715-03' } });
    assert.strictEqual(nextRange.insertedSamples, 2, '不重叠时间范围应可正常导入');
    await assert.rejects(
      () => historianImportService.importFile({ filePath: csvNextRange, layout: 'wide', operatorName: '契约测试', dataContract: { ...contract, sourceRecord: 'DCS-HIST-20260715-03' } }),
      /已于.*导入/,
      '同一来源文件 Hash 必须阻断重复导入',
    );
    console.log('V5.7 A4 industrial data contract regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
