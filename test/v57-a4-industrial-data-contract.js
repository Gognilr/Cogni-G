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
    const { historianImportService } = require(path.join(root, 'dist', 'services', 'historian-import-service'));
    const { validateIndustrialDataContract } = require(path.join(root, 'dist', 'services', 'industrial-data-contract-service'));
    db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, data_type, field_category, unit) VALUES ('a4_temp', 'A4 温度', 'number', 'process', 'C')").run();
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
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_samples').get().n, 2);

    await assert.rejects(
      () => historianImportService.importFile({ filePath: csv, layout: 'wide', operatorName: '契约测试', dataContract: { ...contract, sourceSystem: 'unknown' } }),
      /不支持或不匹配的数据来源|来源/,
      '未知来源必须在写入前阻断',
    );
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n, 1, '未知来源不得创建批次');
    assert.throws(() => validateIndustrialDataContract({ ...contract, qualityCode: 'suspect' }, 'historian_export', '2026-07-15T08:00:00', 'key'), /待确认流程/, '质量差数据不得降级写入训练库');
    assert.throws(() => validateIndustrialDataContract({ ...contract, sourceTimezone: 'not-a-timezone' }, 'historian_export', '2026-07-15T08:00:00', 'key'), /IANA 时区/, '时区不明必须阻断');
    assert.throws(() => validateIndustrialDataContract({ ...contract, unitsConfirmed: false }, 'historian_export', '2026-07-15T08:00:00', 'key'), /单位/, '单位未确认必须阻断');

    const csvOverlap = path.join(dir, 'a4-overlap.csv');
    fs.writeFileSync(csvOverlap, 'time,A4-TI\n2026-07-15 08:05:00,101\n2026-07-15 08:10:00,102\n', 'utf8');
    const beforeOverlap = {
      batches: db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n,
      samples: db.prepare('SELECT COUNT(*) AS n FROM historian_samples').get().n,
    };
    await assert.rejects(
      () => historianImportService.importFile({ filePath: csvOverlap, layout: 'wide', operatorName: '契约测试', dataContract: { ...contract, sourceRecord: 'DCS-HIST-20260715-02' } }),
      error => error.errorCode === 'HISTORIAN_TIME_RANGE_OVERLAP' && /整文件未导入/.test(error.message),
      '相邻来源回执共享边界时刻时应按重叠整文件阻断，不能只靠样本唯一键静默去重',
    );
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n, beforeOverlap.batches, '重叠阻断不得创建导入回执');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_samples').get().n, beforeOverlap.samples, '重叠阻断不得写入部分样本');

    const csvNextRange = path.join(dir, 'a4-next-range.csv');
    fs.writeFileSync(csvNextRange, 'time,A4-TI\n2026-07-15 08:10:00,102\n2026-07-15 08:15:00,103\n', 'utf8');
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
