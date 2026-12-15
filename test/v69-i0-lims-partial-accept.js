'use strict';

/**
 * V6.9 I0④ / R40：化验文件部分接收。
 *
 * 此前只要有一条记录无法解析或五项信息不全（缺化验完成时间 / 审核状态 / 检测方法），整份文件拒收，
 * 使用者只能回去改源文件。现在：有效记录照常导入（同一事务），无效记录逐条列出原因、不导入；
 * 全部无效时仍然拒收并说清原因；操作员预览不再整份阻断，而是如实告知哪些不会导入。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error && error.stack || error}`); }
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v69-lims-'));
  app.setPath('userData', dir);
  let exitCode = 1;
  try {
    const database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir, 'lims.db'));
    const pc = 'v69_lims_fixture';
    db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc, 'R40 合成工艺');
    db.prepare(`INSERT INTO field_dictionary(field_code,field_name,unit,data_type,field_category,process_code)
      VALUES('v69_yield','收率','%','number','product',?)`).run(pc);
    const { limsImportService } = require('../dist/services/lims-import-service');
    const { limsOperatorImportService } = require('../dist/services/lims-operator-import-service');
    const write = (name, rows) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, ['sample_no,sampled_at,tested_at,review_status,method_no,item_name,value,unit',
        ...rows.map(r => r.join(','))].join('\n'), 'utf8');
      return file;
    };
    const mappings = { 收率: { field_code: 'v69_yield' } };

    await test('有效记录照常导入，信息不全的逐条列出原因、不导入', async () => {
      const file = write('mixed.csv', [
        ['S-1', '2026-06-01 09:00:00', '2026-06-01 11:00:00', 'approved', 'M-1', '收率', '91.5', '%'],
        ['S-2', '2026-06-02 09:00:00', '2026-06-02 11:00:00', 'approved', '', '备注合计', '90.8', 'ppm'],
        ['S-3', '2026-06-03 09:00:00', '2026-06-03 11:00:00', 'approved', 'M-1', '收率', '92.1', '%'],
      ]);
      const result = await limsImportService.importFile({ filePath: file, mappings, operatorName: 'R40 化验员', processCode: pc });
      assert.strictEqual(result.inserted, 2, '两条完整记录应入库');
      assert.strictEqual(result.excluded.incompleteRecords, 1);
      assert.ok(result.excluded.examples.some(e => /第 3 行/.test(e) && /检测方法标准号/.test(e)), JSON.stringify(result.excluded));
      const reader = require('../dist/services/authorized-historian-reader')
        .createProcessHistorianReader(db, { processCode: pc, purpose: 'display' });
      const importedPoints = reader.readReceiptContribution({ batchId: result.batchId, pageSize: 100 }).points
        .filter(point => point.fieldCode === 'v69_yield');
      assert.strictEqual(importedPoints.length, 2);
      assert.strictEqual(result.timeRange.to, '2026-06-03T09:00:00', '回执时间范围按实际入库记录');
    });

    await test('全部信息不全时仍拒收，并说清原因', async () => {
      const file = write('all-bad.csv', [
        ['S-9', '2026-07-01 09:00:00', '', 'approved', 'M-1', '收率', '91.0', '%'],
      ]);
      await assert.rejects(
        () => limsImportService.importFile({ filePath: file, mappings, operatorName: 'R40 化验员', processCode: pc }),
        error => error.errorCode === 'LIMS_NO_RECORDS' && /信息不全/.test(error.message) && /化验完成时间/.test(error.message),
      );
    });

    await test('操作员预览不再整份阻断，如实告知哪些记录不会导入', async () => {
      const file = write('preview.csv', [
        ['S-1', '2026-08-01 09:00:00', '2026-08-01 11:00:00', 'approved', 'M-1', '收率', '91.5', '%'],
        ['S-2', '2026-08-02 09:00:00', '2026-08-02 11:00:00', '', 'M-1', '备注合计', '90.8', 'ppm'],
      ]);
      const preview = await limsOperatorImportService.preview(file, pc, db);
      assert.notStrictEqual(preview.automaticMapping.errorCode, 'LIMS_RECORD_INCOMPLETE', JSON.stringify(preview.automaticMapping));
      assert.ok(preview.warnings.some(w => /不会导入/.test(w) && /1 条信息不全/.test(w)), JSON.stringify(preview.warnings));
    });

    await test('同项目两种来源单位不建计划、不创建回执', async () => {
      const file = write('mixed-units.csv', [
        ['U-1', '2026-08-03 09:00:00', '2026-08-03 11:00:00', 'approved', 'M-1', '收率', '95', '%'],
        ['U-2', '2026-08-04 09:00:00', '2026-08-04 11:00:00', 'approved', 'M-1', '收率', '950000', 'ppm'],
      ]);
      const preview = await limsOperatorImportService.preview(file, pc, db);
      assert.strictEqual(preview.automaticMapping.errorCode, 'LIMS_ITEM_MIXED_UNITS');
      assert.match(preview.automaticMapping.blockReason, /%.*ppm|ppm.*%/);
      await assert.rejects(() => limsImportService.importFile({ filePath: file, mappings, operatorName: 'R40 化验员', processCode: pc }),
        error => error.errorCode === 'LIMS_ITEM_MIXED_UNITS');
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM historian_import_batches WHERE file_name='mixed-units.csv'").get().n, 0);
    });

    await test('03/07 化验模板保留第 5 行示例时，只导入正式记录', async () => {
      const XLSX = require('xlsx');
      const { handoverTemplateService } = require('../dist/services/handover-template-service');
      for (const [id, day] of [['raw-lab', '01'], ['product-lab', '02']]) {
        const definition = handoverTemplateService.listDefinitions().find(item => item.id === id);
        assert.match(definition.headers[4 - (id === 'raw-lab' ? 1 : 0)], /化验完成.*\*$/);
        const workbook = handoverTemplateService.createWorkbook(definition, []);
        const real = id === 'raw-lab'
          ? ['REAL-03', 'LOT-03', '2026-09-01', '2026-09-01', '收率', 92, '%', 'M-1', 0.1, '已审核', '', '']
          : ['REAL-07', 'LOT-07', '产品', '2026-09-02T09:00:00', '2026-09-02T11:00:00', '收率', 92, '%', 'M-1', '已审核', '', ''];
        XLSX.utils.sheet_add_aoa(workbook.Sheets['填报数据'], [real], { origin: 'A6' });
        const file = path.join(dir, definition.fileName);
        XLSX.writeFile(workbook, file);
        const result = await limsImportService.importFile({ filePath: file, mappings, operatorName: 'R51 化验员', processCode: pc });
        assert.strictEqual(result.inserted, 1);
        assert.match(result.timeRange.from, new RegExp(`2026-09-${day}T`));
      }
    });

    exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    console.log(`[V69-I0-LIMS-PARTIAL-ACCEPT] ${passed}/${passed + failed} 通过`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(exitCode);
  }
});
