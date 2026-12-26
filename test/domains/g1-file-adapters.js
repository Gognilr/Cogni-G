'use strict';

/** V6.3 Q1：V6.0 G1 文件适配器统一领域。 */
async function run({
  R, testDir, path, fs, crypto, db, dbMod, graphRepo, C, V48_REVERSE_SQL,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SG1 · V6.0 G1 文件适配器统一（五签名收口 CSV/Excel/JSON + 导入回执 + 来源声明 + 聚合级血缘 + v48）');
  {
    const BetterSqliteG1 = require('better-sqlite3');
    let adapters = null, receiptSvc = null, histSvcG1 = null, XLSXG1 = null, migG1 = null;
    try {
      adapters = require(path.join(R, 'dist/services/file-adapters'));
      receiptSvc = require(path.join(R, 'dist/services/import-receipt-service'));
      ({ historianImportService: histSvcG1 } = require(path.join(R, 'dist/services/historian-import-service')));
      migG1 = require(path.join(R, 'dist/main/db-migrations'));
      XLSXG1 = require('xlsx');
    } catch (e) { /* 下方 skip */ }

    if (!adapters || !receiptSvc || !histSvcG1 || !XLSXG1 || !graphRepo) { skip('SG1 依赖缺失（file-adapters / import-receipt-service / xlsx / graphRepo）'); }
    else {
      const g1Dir = path.join(testDir, 'sg1');
      fs.mkdirSync(g1Dir, { recursive: true });
      const sha256Of = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

      // 同一份逻辑数据的三种落盘形态（宽表：时间戳 + 两个位号列）
      const HEADER = ['时间戳', 'SG1-TAG-A', 'SG1-TAG-B'];
      const ROWS = [
        ['2026-03-01 08:00:00', 10, 20],
        ['2026-03-01 08:01:00', 11, 21],
        ['2026-03-01 08:02:00', 12, 22],
      ];
      const csvPath = path.join(g1Dir, 'sg1-wide.csv');
      const jsonPath = path.join(g1Dir, 'sg1-wide.json');
      const xlsxPath = path.join(g1Dir, 'sg1-wide.xlsx');
      fs.writeFileSync(csvPath, '﻿' + [HEADER.join(','), ...ROWS.map(r => r.join(','))].join('\r\n') + '\r\n', 'utf8');
      fs.writeFileSync(jsonPath, JSON.stringify(ROWS.map(r => ({ [HEADER[0]]: r[0], [HEADER[1]]: r[1], [HEADER[2]]: r[2] })), null, 2), 'utf8');
      {
        const wb = XLSXG1.utils.book_new();
        XLSXG1.utils.book_append_sheet(wb, XLSXG1.utils.aoa_to_sheet([HEADER, ...ROWS]), '数据');
        fs.writeFileSync(xlsxPath, XLSXG1.write(wb, { type: 'buffer', bookType: 'xlsx' }));
      }
      // 位号 A 映射（带线性变换 ×2+1），位号 B 故意不映射 → 覆盖率 0.5
      const mapArg = new Map([['SG1-TAG-A', { field_code: 'sg1_tag_a', scale: 2, offset: 1 }]]);
      const parsedByKind = {};

      await t('SG1-1 三适配器五签名齐全 + 注册表按扩展名解析 + 未知类型阻断（不猜格式）', () => {
        assertEq(adapters.FILE_ADAPTERS.length, 3, '应注册 CSV/Excel/JSON 三适配器');
        assertEq(adapters.FILE_ADAPTER_SIGNATURES.length, 5, '五签名清单应为 5 项');
        for (const a of adapters.FILE_ADAPTERS) {
          for (const sig of adapters.FILE_ADAPTER_SIGNATURES) {
            assertEq(typeof a[sig], 'function', `适配器 ${a.kind} 缺签名 ${sig}`);
          }
          assert(Array.isArray(a.extensions) || a.extensions.length >= 0, `${a.kind} 应声明扩展名`);
        }
        assertEq(adapters.resolveAdapter(csvPath).kind, 'csv', '.csv 应解析到 CSV 适配器');
        assertEq(adapters.resolveAdapter(jsonPath).kind, 'json', '.json 应解析到 JSON 适配器');
        assertEq(adapters.resolveAdapter(xlsxPath).kind, 'excel', '.xlsx 应解析到 Excel 适配器');
        let bad = null;
        try { adapters.resolveAdapter(path.join(g1Dir, 'x.pdf')); } catch (e) { bad = e; }
        assertNotNull(bad, '不支持的扩展名应阻断');
        assertEq(bad.errorCode, 'UNSUPPORTED_FILE_TYPE', '错误码应为 UNSUPPORTED_FILE_TYPE');
      });

      await t('SG1-2 parseLocalFile：三格式归一为同一张表 + SHA-256 与文件字节逐字节一致', async () => {
        for (const [kind, p] of [['csv', csvPath], ['json', jsonPath], ['excel', xlsxPath]]) {
          const a = adapters.resolveAdapter(p);
          const parsed = await a.parseLocalFile(p);
          parsedByKind[kind] = parsed;
          assertEq(parsed.kind, kind, `${p} 应由 ${kind} 适配器解析`);
          assertEq(parsed.sha256, sha256Of(p), `${kind} 的 SHA-256 应等于文件内容摘要`);
          assertEq(parsed.dataRowCount, ROWS.length, `${kind} 数据行数应为 ${ROWS.length}`);
          assertEq(parsed.header.join('|'), HEADER.join('|'), `${kind} 表头应归一一致`);
          assertEq(parsed.fileName, path.basename(p), `${kind} 应带回文件名`);
        }
      });

      await t('SG1-3 validateSchema：宽表位号列识别 + 必需列缺失阻断 + 空数据行阻断', async () => {
        for (const kind of ['csv', 'json', 'excel']) {
          const a = adapters.resolveAdapter(parsedByKind[kind].filePath);
          const v = a.validateSchema(parsedByKind[kind], { layout: 'wide' });
          assertEq(v.ok, true, `${kind} 宽表结构应通过：${v.errors.join('；')}`);
          assertEq(v.timeColumn, 0, '时间戳列应为第 0 列');
          assertEq(v.tagColumns.map(c => c.tag).join('|'), 'SG1-TAG-A|SG1-TAG-B', `${kind} 应识别两个位号列`);
        }
        const missing = adapters.csvFileAdapter.validateSchema(parsedByKind.csv, { layout: 'wide', requiredHeaders: ['样品号*'] });
        assertEq(missing.ok, false, '缺必需列应不通过');
        assert(missing.errors.some(e => /样品号/.test(e)), '错误应点名缺失的列');
        const emptyPath = path.join(g1Dir, 'sg1-empty.csv');
        fs.writeFileSync(emptyPath, HEADER.join(',') + '\r\n', 'utf8');
        const emptyParsed = await adapters.csvFileAdapter.parseLocalFile(emptyPath);
        assertEq(adapters.csvFileAdapter.validateSchema(emptyParsed, { layout: 'wide' }).ok, false, '无数据行应不通过');
      });

      await t('SG1-4 mapFields：三适配器结果逐条全等（含 ×scale+offset 与未映射位号计数）', () => {
        const results = ['csv', 'json', 'excel'].map(kind => {
          const a = adapters.resolveAdapter(parsedByKind[kind].filePath);
          return [kind, a.mapFields(parsedByKind[kind], mapArg, { layout: 'wide' })];
        });
        for (const [kind, m] of results) {
          assertEq(m.samples.length, 3, `${kind} 应映射出 3 个样本（仅 TAG-A 有映射）`);
          assertEq(m.samples.map(s => `${s.fieldCode}@${s.sampledAt}=${s.value}`).join(','),
            'sg1_tag_a@2026-03-01T08:00:00=21,sg1_tag_a@2026-03-01T08:01:00=23,sg1_tag_a@2026-03-01T08:02:00=25',
            `${kind} 的线性变换/时间归一结果应一致`);
          assertEq(m.unmapped.length, 3, `${kind} 未映射读数应为 3`);
          assertEq(m.unmappedTagCounts[0].tag, 'SG1-TAG-B', `${kind} 未映射位号应为 TAG-B`);
          assertEq(m.badRows, 0, `${kind} 不应有坏行`);
        }
      });

      await t('SG1-5 extractTimeRange：三适配器一致且等于文件真实首末采样时刻', () => {
        for (const kind of ['csv', 'json', 'excel']) {
          const a = adapters.resolveAdapter(parsedByKind[kind].filePath);
          const m = a.mapFields(parsedByKind[kind], mapArg, { layout: 'wide' });
          const tr = a.extractTimeRange(m);
          assertEq(tr.from, '2026-03-01T08:00:00', `${kind} 起始时刻`);
          assertEq(tr.to, '2026-03-01T08:02:00', `${kind} 结束时刻`);
        }
        assertEq(adapters.csvFileAdapter.extractTimeRange({ samples: [] }).from, null, '无样本时时间范围应为 null 而非臆造');
      });

      await t('SG1-6 getImportedQuality：映射覆盖率 × 行有效率，坏行如实计入不静默丢弃', async () => {
        for (const kind of ['csv', 'json', 'excel']) {
          const a = adapters.resolveAdapter(parsedByKind[kind].filePath);
          const q = a.getImportedQuality(a.mapFields(parsedByKind[kind], mapArg, { layout: 'wide' }));
          assertEq(q.mappingCoverage, 0.5, `${kind} 覆盖率应为 0.5`);
          assertEq(q.rowValidity, 1, `${kind} 行有效率应为 1`);
          assertEq(q.qualityScore, 0.5, `${kind} 综合分应为 0.5`);
          assertEq(q.totalReadings, 6, `${kind} 总读数应为 6`);
        }
        const badPath = path.join(g1Dir, 'sg1-bad.csv');
        fs.writeFileSync(badPath, [HEADER.join(','), '不是时间,1,2', ...ROWS.map(r => r.join(','))].join('\r\n') + '\r\n', 'utf8');
        const badParsed = await adapters.csvFileAdapter.parseLocalFile(badPath);
        const badMapped = adapters.csvFileAdapter.mapFields(badParsed, mapArg, { layout: 'wide' });
        assertEq(badMapped.badRows, 1, '时间戳不可解析的行应计入坏行');
        assertEq(badMapped.badRowExamples.length, 1, '坏行应留样例供人工排查');
        assertEq(adapters.csvFileAdapter.getImportedQuality(badMapped).rowValidity, 0.75, '4 行中 1 行坏 → 行有效率 0.75');
      });

      await t('SG1-7 长表布局与 JSON 多形态归一；结构不可识别时阻断不猜', async () => {
        const longPath = path.join(g1Dir, 'sg1-long.csv');
        fs.writeFileSync(longPath, ['时间戳,位号,数值', '2026-03-01 09:00:00,SG1-TAG-A,10', '2026-03-01 09:01:00,SG1-TAG-A,11'].join('\r\n') + '\r\n', 'utf8');
        const lp = await adapters.csvFileAdapter.parseLocalFile(longPath);
        const lm = adapters.csvFileAdapter.mapFields(lp, mapArg, { layout: 'long' });
        assertEq(lm.samples.length, 2, '长表应解析出 2 个样本');
        assertEq(lm.samples[0].value, 21, '长表也走同一套线性变换');

        const hrPath = path.join(g1Dir, 'sg1-headerrows.json');
        fs.writeFileSync(hrPath, JSON.stringify({ header: HEADER, rows: ROWS }), 'utf8');
        const hp = await adapters.jsonFileAdapter.parseLocalFile(hrPath);
        assertEq(hp.header.join('|'), HEADER.join('|'), '{header, rows} 形态应支持');
        assertEq(hp.dataRowCount, 3, '{header, rows} 行数应正确');

        const wrapPath = path.join(g1Dir, 'sg1-wrap.json');
        fs.writeFileSync(wrapPath, JSON.stringify({ samples: ROWS.map(r => ({ [HEADER[0]]: r[0], [HEADER[1]]: r[1] })) }), 'utf8');
        assertEq((await adapters.jsonFileAdapter.parseLocalFile(wrapPath)).dataRowCount, 3, '包裹对象形态应支持');

        const badJson = path.join(g1Dir, 'sg1-badshape.json');
        fs.writeFileSync(badJson, JSON.stringify({ nope: 1 }), 'utf8');
        let shapeErr = null;
        try { await adapters.jsonFileAdapter.parseLocalFile(badJson); } catch (e) { shapeErr = e; }
        assertNotNull(shapeErr, '不可识别的 JSON 结构应阻断');
        assertEq(shapeErr.errorCode, 'JSON_SHAPE_UNSUPPORTED', '错误码应为 JSON_SHAPE_UNSUPPORTED');
      });

      await t('SG1-8 来源声明：缺声明人阻断（SOURCE_DECLARATION_REQUIRED）、导入人兜底、非法时间阻断', () => {
        let miss = null;
        try { receiptSvc.normalizeSourceDeclaration({}); } catch (e) { miss = e; }
        assertNotNull(miss, '无声明人应阻断');
        assertEq(miss.errorCode, 'SOURCE_DECLARATION_REQUIRED', '错误码应为 SOURCE_DECLARATION_REQUIRED');
        assert(!/未知|unknown/i.test(miss.message), '错误消息不得暗示可用"未知"占位');
        let blank = null;
        try { receiptSvc.normalizeSourceDeclaration({ sourceDeclaredBy: '   ', operatorName: '' }); } catch (e) { blank = e; }
        assertNotNull(blank, '空白字符串不算声明人');
        const fallback = receiptSvc.normalizeSourceDeclaration({ operatorName: 'SG1 操作员' });
        assertEq(fallback.declaredBy, 'SG1 操作员', '无显式声明人时以导入操作人兜底');
        assert(!isNaN(new Date(fallback.declaredAt).getTime()), '声明时间应可解析');
        const explicit = receiptSvc.normalizeSourceDeclaration({ sourceDeclaredBy: '张工', sourceDeclaredAt: '2026-03-01T00:00:00.000Z', operatorName: 'SG1 操作员' });
        assertEq(explicit.declaredBy, '张工', '显式声明人优先于操作人');
        let badAt = null;
        try { receiptSvc.normalizeSourceDeclaration({ sourceDeclaredBy: '张工', sourceDeclaredAt: '昨天下午' }); } catch (e) { badAt = e; }
        assertNotNull(badAt, '无法解析的声明时间应阻断');
        assertEq(badAt.errorCode, 'SOURCE_DECLARATION_INVALID', '错误码应为 SOURCE_DECLARATION_INVALID');
      });

      // —— 端到端导入（回执 / 血缘 / 判重）——
      const g1db = dbMod.getDatabase();
      for (const [code, name] of [['PC-SG1', 'SG1测试工艺'], ['PC-SG1-OTHER', 'SG1其他测试工艺']]) {
        g1db.prepare('INSERT OR IGNORE INTO process_defs (process_code,process_name) VALUES (?,?)').run(code, name);
      }
      for (const fc of ['sg1_tag_a', 'sg1_tag_b']) {
        if (!g1db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(fc)) {
          graphRepo.upsertField({ field_code: fc, field_name: `SG1 测试字段 ${fc}`, unit: '', field_category: 'process', process_code: 'PC-SG1' });
        }
      }
      g1db.prepare('UPDATE field_dictionary SET process_code=? WHERE field_code IN (?,?)')
        .run('PC-SG1', 'sg1_tag_a', 'sg1_tag_b');
      histSvcG1.upsertMapping({ tag_name: 'SG1-TAG-A', field_code: 'sg1_tag_a' });
      histSvcG1.upsertMapping({ tag_name: 'SG1-TAG-B', field_code: 'sg1_tag_b' });
      const impPath = path.join(g1Dir, 'sg1-import.csv');
      fs.writeFileSync(impPath, '﻿' + [HEADER.join(','), ...ROWS.map(r => r.join(','))].join('\r\n') + '\r\n', 'utf8');
      let g1Report = null, g1ImportErr = null;
      try { g1Report = await histSvcG1.importFile({ filePath: impPath, layout: 'wide', operatorName: 'SG1 导入员', processCode: 'PC-SG1' }); }
      catch (e) { g1ImportErr = e; }

      await t('SG1-9 导入回执：SHA-256 / 行数 / 时间范围 / 导入人 / 来源声明两列（v48）全部落库', () => {
        if (g1ImportErr) throw g1ImportErr;
        const row = g1db.prepare('SELECT * FROM historian_import_batches WHERE batch_id = ?').get(g1Report.batchId);
        assertNotNull(row, '应写出回执行');
        assertEq(row.file_sha256, sha256Of(impPath), '回执 SHA-256 应等于文件内容摘要');
        assertEq(row.row_count, ROWS.length, '回执行数应等于数据行数');
        assertEq(row.time_from, '2026-03-01T08:00:00', '回执起始时刻');
        assertEq(row.time_to, '2026-03-01T08:02:00', '回执结束时刻');
        assertEq(row.imported_by, 'SG1 导入员', '回执导入人');
        assertEq(row.source_declared_by, 'SG1 导入员', 'v48：来源声明人应落回执列');
        assertNotNull(row.source_declared_at, 'v48：来源声明时间应落回执列');
        assertEq(g1Report.sourceDeclaredBy, 'SG1 导入员', '报告应回传声明人');
        assertEq(receiptSvc.findReceiptBySha(row.file_sha256).batch_id, g1Report.batchId, 'findReceiptBySha 应命中同一批次');
      });

      await t('SG1-10 聚合级血缘（全局裁定 4）：import_batch × field_code 每字段一行，绝不逐点建行', () => {
        if (g1ImportErr) throw g1ImportErr;
        const n = g1db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records WHERE import_batch_id = ?').get(g1Report.batchId).n;
        const processCode = g1db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(g1Report.batchId).process_code;
        const pts = require(path.join(R, 'dist/services/authorized-historian-reader'))
          .createProcessHistorianReader(g1db, { processCode, purpose: 'display' })
          .readReceiptContribution({ batchId: g1Report.batchId, pageSize: 100 }).points.length;
        assertEq(pts, 6, '本批应入库 6 个数据点（3 行 × 2 位号）');
        assertEq(n, 2, `血缘应恰为 2 行（每 field_code 一行），实为 ${n}`);
        assertEq(g1Report.lineageRecords, 2, '报告的血缘行数应为 2');
        assert(n < pts, '血缘行数必须远小于数据点数（聚合级而非逐点）');
        const rows = g1db.prepare('SELECT * FROM data_lineage_records WHERE import_batch_id = ? ORDER BY field_code').all(g1Report.batchId);
        assertEq(rows.map(r => r.field_code).join(','), 'sg1_tag_a,sg1_tag_b', '两个字段各一行');
        for (const r of rows) {
          assertEq(r.entity_type, 'import_batch', '聚合级血缘实体类型应为 import_batch');
          assertEq(r.entity_id, String(g1Report.batchId), '聚合级血缘实体 id 应为批次号');
          assertEq(r.acquisition_source, 'FILE', '来源应为 FILE');
          assertEq(r.source_file_sha256, sha256Of(impPath), '血缘应带同一文件指纹');
          assertEq(r.source_declared_by, 'SG1 导入员', '血缘声明人应与回执一致');
        }
      });

      await t('SG1-11 同文件 SHA-256 重复导入被阻断（回执是唯一凭证）', async () => {
        let dupErr = null;
        try { await histSvcG1.importFile({ filePath: impPath, layout: 'wide', operatorName: 'SG1 导入员' }); } catch (e) { dupErr = e; }
        assertNotNull(dupErr, '同一文件重复导入应阻断');
        assert(/已.*导入/.test(dupErr.message), `报错应说明已导入过，实为：${dupErr.message}`);
      });

      // 留一份只有单来源观测的迁移前样本。随后跨工艺导入会合法地产生多来源观测，
      // 这类 v66 之后的事实无法从 v47 兼容投影重建，不应混进“真实旧库升级”夹具。
      const g1Base = path.join(g1Dir, 'base.db');
      let baseErr = null;
      try { g1db.exec(`VACUUM INTO '${g1Base.replace(/'/g, "''")}'`); } catch (e) { baseErr = e; }

      await t('SG1-12 完整/部分时间重叠按读数去重保留来源，跨工艺与非重叠文件可继续（R33）', async () => {
        const counts = () => {
          const points = require(path.join(R, 'dist/services/authorized-historian-reader'))
            .createProcessHistorianReader(g1db, { processCode: 'PC-SG1', purpose: 'display' })
            .readProcessWindow({
            start: '2026-03-01T08:00:00', end: '2026-03-01T08:03:00', pageSize: 100,
          }).points;
          return {
            receipts: g1db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n,
            canonicalPoints: points.length,
            sources: points.reduce((sum, point) => sum + point.sources.length, 0),
          };
        };
        const overlapFiles = [
          ['sg1-exact-overlap.csv', [
            ['2026-03-01 08:00:00', 10, 20],
            ['2026-03-01 08:02:00', 12, 22],
          ]],
          ['sg1-partial-overlap.csv', [
            ['2026-03-01 08:01:00', 11, 21],
            ['2026-03-01 08:03:00', 13, 23],
          ]],
        ];
        for (const [name, rows] of overlapFiles) {
          const filePath = path.join(g1Dir, name);
          fs.writeFileSync(filePath,
            '﻿' + [HEADER.join(','), ...rows.map(row => row.join(','))].join('\r\n') + '\r\n', 'utf8');
          const before = counts();
          const report=await histSvcG1.importFile({filePath,layout:'wide',operatorName:'SG1 导入员'});
          assertNotNull(receiptSvc.findReceiptBySha(sha256Of(filePath)),name+' 应保留独立回执');
          const exact=name.includes('exact');
          const after=counts();
          assertEq(after.receipts,before.receipts+1,'合法重叠文件必须导入');
          assertEq(after.canonicalPoints,before.canonicalPoints+(exact?0:2),'规范读数按键去重，仅保留真实新增点');
          assertEq(after.sources,before.sources+4,'该文件四个读数均须保留来源');
          assertEq(report.duplicateSamples,exact?4:2,'复用点数与真实重叠一致');
          assertEq(g1db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions WHERE batch_id=?').get(report.batchId).n,4,'所有候选贡献均落库');
          assertEq(g1db.prepare('SELECT COUNT(*) n FROM data_lineage_records WHERE import_batch_id=?').get(report.batchId).n,2,'保持每回执每字段聚合血缘，不逐点膨胀');
        }

        const nonOverlapPath = path.join(g1Dir, 'sg1-non-overlap.csv');
        fs.writeFileSync(nonOverlapPath, '﻿' + [
          HEADER.join(','),
          '2026-03-01 08:10:00,30,40',
          '2026-03-01 08:11:00,31,41',
        ].join('\r\n') + '\r\n', 'utf8');
        const nonOverlap = await histSvcG1.importFile({ filePath: nonOverlapPath, layout: 'wide', operatorName: 'SG1 导入员' });
        assertNotNull(nonOverlap.batchId, '同工艺的不重叠时间段仍可导入');

        g1db.prepare('UPDATE field_dictionary SET process_code=? WHERE field_code IN (?,?)')
          .run('PC-SG1-OTHER', 'sg1_tag_a', 'sg1_tag_b');
        const otherProcessPath = path.join(g1Dir, 'sg1-other-process-overlap.csv');
        fs.writeFileSync(otherProcessPath, '﻿' + [
          HEADER.join(','),
          '2026-03-01 08:00:00,10,20',
          '2026-03-01 08:01:00,11,21',
        ].join('\r\n') + '\r\n', 'utf8');
        const otherProcess = await histSvcG1.importFile({ filePath: otherProcessPath, layout: 'wide', operatorName: 'SG1 导入员', processCode: 'PC-SG1-OTHER' });
        const otherReceipt = g1db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(otherProcess.batchId);
        assertEq(otherReceipt.process_code, 'PC-SG1-OTHER', '时间重合但工艺不同的 DCS 文件应按工艺隔离');
      });

      await t('SG1-13 无声明人的导入被阻断，且不留下半截回执（阻断发生在写库之前）', async () => {
        const noDeclPath = path.join(g1Dir, 'sg1-nodecl.csv');
        fs.writeFileSync(noDeclPath, [HEADER.join(','), '2026-03-02 08:00:00,30,40'].join('\r\n') + '\r\n', 'utf8');
        let declErr = null;
        try { await histSvcG1.importFile({ filePath: noDeclPath, layout: 'wide' }); } catch (e) { declErr = e; }
        assertNotNull(declErr, '缺来源声明人应阻断导入');
        assertEq(declErr.errorCode, 'SOURCE_DECLARATION_REQUIRED', '错误码应为 SOURCE_DECLARATION_REQUIRED');
        assertEq(receiptSvc.findReceiptBySha(sha256Of(noDeclPath)), null, '阻断的导入不得留下回执行');
      });

      await t('SG1-14 数据工厂标准文件端到端：五签名逐环跑通（黑盒正门，非手搓样例）', async () => {
        let dfCsv = path.join(testDir, 'df_a/needle-coke/dcs/DCS历史数据.csv');
        if (!fs.existsSync(dfCsv)) {
          let dfg = null;
          try { dfg = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* skip below */ }
          if (!dfg) { skip('SG1-13 数据工厂未编译，跳过端到端解析'); return; }
          const out = dfg.generate({ scenarioPath: path.join(R, 'src/tools/data-factory/scenarios/needle-coke.json'), outDir: path.join(testDir, 'sg1_df') });
          dfCsv = path.join(out.outPath, 'dcs/DCS历史数据.csv');
        }
        const a = adapters.resolveAdapter(dfCsv);
        assertEq(a.kind, 'csv', '数据工厂 DCS 导出应由 CSV 适配器承接');
        const parsed = await a.parseLocalFile(dfCsv);
        assertEq(parsed.sha256, sha256Of(dfCsv), '标准文件 SHA-256 应可复核');
        assertGt(parsed.dataRowCount, 100, '应解析出大量数据行');
        const v = a.validateSchema(parsed, { layout: 'wide' });
        assertEq(v.ok, true, `数据工厂宽表应通过结构校验：${v.errors.join('；')}`);
        assertGt(v.tagColumns.length, 1, '应识别多个位号列');
        // 全位号映射 → 覆盖率 100%、零坏行、时间范围与文件首末行一致
        const full = new Map(v.tagColumns.map(c => [c.tag, { field_code: `sg1_df_${c.col}`, scale: 1, offset: 0 }]));
        const m = a.mapFields(parsed, full, { layout: 'wide', validation: v });
        assertEq(m.badRows, 0, '标准文件不应有坏行');
        assertEq(m.unmapped.length, 0, '全位号映射后不应有未映射读数');
        const q = a.getImportedQuality(m);
        assertEq(q.mappingCoverage, 1, '映射覆盖率应为 100%');
        assertEq(q.qualityScore, 1, '导入完整度应为 1');
        const tr = a.extractTimeRange(m);
        const firstTs = adapters.normalizeTimestamp(parsed.rows[parsed.headerRowIndex + 1][0]);
        const lastTs = adapters.normalizeTimestamp(parsed.rows[parsed.rows.length - 1][0]);
        assertEq(tr.from, firstTs, '时间范围起点应等于文件首个数据行时刻');
        assertEq(tr.to, lastTs, '时间范围终点应等于文件末个数据行时刻');
      });

      // —— v48 迁移四路径 ——
      await t('SG1-15 路径①新库全量：v48 = LATEST，回执两列就位（迁移阶梯连续）', () => {
        assert(migG1.LATEST_MIGRATION_VERSION >= 48, `LATEST 应 ≥48，实为 ${migG1.LATEST_MIGRATION_VERSION}`);
        assertEq(g1db.pragma('user_version', { simple: true }), migG1.LATEST_MIGRATION_VERSION, 'user_version 应等于 LATEST');
        const cols = g1db.prepare('PRAGMA table_info(historian_import_batches)').all().map(c => c.name);
        for (const col of ['source_declared_by', 'source_declared_at']) {
          assert(cols.includes(col), `historian_import_batches 应含列 ${col}`);
        }
      });

      let revErrG1 = null, revStateG1 = null;
      const g1Up = path.join(g1Dir, 'upgrade.db');
      if (!baseErr) {
        fs.copyFileSync(g1Base, g1Up);
        try {
          const d = new BetterSqliteG1(g1Up);
          require('./migration-reliability').reverseEvidenceFixturePacks(d, migG1);
          require('../helpers/reverse-v117-fixture')(d,migG1); d.exec(migG1.V60_REVERSE_SQL + migG1.V59_REVERSE_SQL + V48_REVERSE_SQL);
          d.pragma('user_version = 47');
          revStateG1 = {
            cols: d.prepare('PRAGMA table_info(historian_import_batches)').all().map(c => c.name),
            receipts: d.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n,
            lineageDecl: d.prepare('SELECT source_declared_by AS v FROM data_lineage_records WHERE import_batch_id = ? LIMIT 1').get(g1Report && g1Report.batchId),
            ver: d.pragma('user_version', { simple: true }),
          };
          d.close();
        } catch (e) { revErrG1 = e; }
      }

      await t('SG1-16 路径④反向脚本：两列摘干净、回库到 v47 态且回执行数不丢（已登记 LATEST_PACK_ARTIFACTS）', () => {
        if (baseErr) throw baseErr;
        if (revErrG1) throw revErrG1;
        for (const col of ['source_declared_by', 'source_declared_at']) {
          assert(!revStateG1.cols.includes(col), `反向脚本后 ${col} 应已删除`);
        }
        assertGt(revStateG1.receipts, 0, '反向脚本不得丢回执数据');
        assertEq(revStateG1.ver, 47, '版本应回到 47');
        assertNotNull(revStateG1.lineageDecl, '血缘侧的声明真相不受回执列增删影响');
        const src = fs.readFileSync(path.join(R, 'test/domains/migration-reliability.js'), 'utf8')
          + fs.readFileSync(path.join(R, 'test/run-tests.js'), 'utf8');
        assert(/\n\s*48:\s*\{\s*drop:\s*V48_REVERSE_SQL/.test(src), 'SM2 的 LATEST_PACK_ARTIFACTS 必须登记 v48');
        assert(/V48_REVERSE_SQL\s*=\s*`/.test(src), 'V48_REVERSE_SQL 反向脚本必须存在');
      });

      let upErrG1 = null, upStateG1 = null;
      if (!baseErr && !revErrG1) {
        try {
          const up = dbMod.initDatabase(g1Up);
          upStateG1 = {
            ver: up.pragma('user_version', { simple: true }),
            cols: up.prepare('PRAGMA table_info(historian_import_batches)').all().map(c => c.name),
            declBy: up.prepare('SELECT source_declared_by AS v FROM historian_import_batches WHERE batch_id = ?').get(g1Report && g1Report.batchId),
            declAt: up.prepare('SELECT source_declared_at AS v FROM historian_import_batches WHERE batch_id = ?').get(g1Report && g1Report.batchId),
          };
        } catch (e) { upErrG1 = e; }
      }

      await t('SG1-17 路径②v47 库升级：两列回补 + 存量批次的血缘声明被回填进回执（搬运不臆造）', () => {
        if (baseErr) throw baseErr;
        if (upErrG1) throw upErrG1;
        assertEq(upStateG1.ver, migG1.LATEST_MIGRATION_VERSION, '应重迁到 LATEST');
        for (const col of ['source_declared_by', 'source_declared_at']) {
          assert(upStateG1.cols.includes(col), `${col} 应回补`);
        }
        assertEq(upStateG1.declBy.v, 'SG1 导入员', '存量批次的声明人应由血缘回填');
        assertNotNull(upStateG1.declAt.v, '存量批次的声明时间应由血缘回填');
      });

      // 路径③：同批次出现两个互相矛盾的声明人 → 整包回滚
      let failThrewG1 = null, failStateG1 = null, migThrewG1 = null;
      const g1Fail = path.join(g1Dir, 'fail.db');
      if (!baseErr) {
        try {
          fs.copyFileSync(g1Base, g1Fail);
          const d = new BetterSqliteG1(g1Fail);
          require('./migration-reliability').reverseEvidenceFixturePacks(d, migG1);
          require('../helpers/reverse-v117-fixture')(d,migG1); d.exec(migG1.V60_REVERSE_SQL + migG1.V59_REVERSE_SQL + V48_REVERSE_SQL);
          d.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status, quality_grade,
             source_system, source_file_sha256, source_locator, import_batch_id, source_declared_by, source_declared_at, created_at)
            VALUES ('SG1-LIN-CONFLICT','import_batch',?,'sg1_tag_a','OBSERVED','FILE','UNVERIFIED','B',
             'DCS_FILE_EXPORT','0000000000000000000000000000000000000000000000000000000000000000','sg1-conflict.csv#SG1-TAG-A',?,
             '另一个声明人','2026-03-01T00:00:00.000Z',datetime('now'))`).run(String(g1Report.batchId), g1Report.batchId);
          d.pragma('user_version = 47');
          d.close();
        } catch (e) { failThrewG1 = e; }
        try { dbMod.initDatabase(g1Fail); } catch (e) { migThrewG1 = e; }
        try {
          const d = new BetterSqliteG1(g1Fail);
          failStateG1 = {
            ver: d.pragma('user_version', { simple: true }),
            cols: d.prepare('PRAGMA table_info(historian_import_batches)').all().map(c => c.name),
            conflictKept: !!d.prepare("SELECT 1 FROM data_lineage_records WHERE id='SG1-LIN-CONFLICT'").get(),
          };
          d.close();
        } catch (_) {}
      }

      await t('SG1-18 路径③中途失败整包回滚：矛盾声明人抛 MigrationError、版本停在 47、两列一列不落地', () => {
        if (baseErr) throw baseErr;
        if (failThrewG1) throw failThrewG1;
        assertNotNull(migThrewG1, '同批次矛盾声明人应阻断而非自动取一个');
        assertEq(migThrewG1.name, 'MigrationError', '错误类型应为 MigrationError');
        assert(/声明人/.test(migThrewG1.message), `报错应点明声明人矛盾，实为：${migThrewG1.message}`);
        assertNotNull(failStateG1, '应能重新打开失败库');
        assertEq(failStateG1.ver, 47, 'user_version 应仍为 47（整包回滚）');
        for (const col of ['source_declared_by', 'source_declared_at']) {
          assert(!failStateG1.cols.includes(col), `回滚后 ${col} 不应残留（ALTER 亦在同一事务内）`);
        }
        assertEq(failStateG1.conflictKept, true, '原库数据必须原样保留（迁移失败不得动用户数据）');
      });

      await t('SG1-19 B1-2 方言统一与表头定位：分号/制表符预览流式一致、含空备注列真表头、千分位/逗号小数/%语义', async () => {
        const { csvRows } = require(path.join(R, 'dist/services/file-adapters/csv-rows'));
        const { locateHeaderRow } = require(path.join(R, 'dist/services/file-adapters/read-recipe'));
        const semiPath = path.join(g1Dir, 'sg1-semi.csv');
        fs.writeFileSync(semiPath, [
          '时间戳;产量;温度',
          '2026-03-01 08:00:00;"1,250.5";"12,5"',
          '2026-03-01 08:01:00;"1,300.0";"99.8%"',
        ].join('\r\n') + '\r\n', 'utf8');
        const semiParsed = await adapters.csvFileAdapter.parseLocalFile(semiPath);
        assertEq(semiParsed.delimiter, ';', '分号 CSV 应自动嗅探为 ;');
        const streamed = [];
        for await (const row of csvRows(semiPath, 'utf8', semiParsed.delimiter)) streamed.push(row);
        assertEq(JSON.stringify(streamed), JSON.stringify(semiParsed.rows), '预览与流式解析应逐格一致');
        assertEq(adapters.parseStrictFiniteNumber('1,250.5'), 1250.5, '千分位应正确解析');
        assertEq(adapters.parseStrictFiniteNumber('12,5'), null, '逗号小数不得静默变成 125');
        assertEq(adapters.parseStrictFiniteNumber('99.8%'), null, '百分号字符串不得静默剥离量纲');
        assertEq(adapters.parseNumericDetail('99.8%').unitHint, '%', '百分号应保留 % 量纲语义');

        const titleBlankColRows = [
          ['运行汇总报表', '', '', ''],
          ['时间', 'SG1-TAG-A', '', 'SG1-TAG-B'],
          ['2026-03-01 08:00:00', 10, '正常', 20],
        ];
        assertEq(locateHeaderRow(titleBlankColRows), 1, '带标题前缀且含空备注列时应选中真表头行');
      });

      // 复原主库单例（上面多次 initDatabase 已把全局 db 指向 fixture）
      try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); }
      catch (e) { console.log(`${C.yellow}⚠ SG1 复原主库失败: ${e.message}${C.reset}`); }
    }
  }

  // ══ SA3S V6.0 A3s 稳态检测升级 ══════════════════════════════════════════════
  return { db };
}

module.exports = { run };
