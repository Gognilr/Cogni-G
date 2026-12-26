'use strict';

/** V6.3 Q1：V6.0 G2 LIMS 化验适配器领域。 */
async function run({
  R, testDir, path, fs, db, C, crypto,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SG2 · V6.0 G2 LIMS 化验适配器（五项字段保留 + 逐值级血缘 + 真实 SHA/业务键分离）');
  {
    let limsMod = null, labSvc = null, provSvc = null;
    try {
      limsMod = require(path.join(R, 'dist/services/file-adapters'));
      ({ labReportService: labSvc } = require(path.join(R, 'dist/services/lab-report-service')));
      provSvc = require(path.join(R, 'dist/services/data-provenance-service'));
    } catch (e) { /* 下方 skip */ }

    if (!limsMod || !limsMod.limsFileAdapter || !labSvc || !provSvc || !db) {
      skip('SG2 依赖缺失（lims-adapter / lab-report-service / data-provenance-service）');
    } else {
      const lims = limsMod.limsFileAdapter;
      const g2Dir = path.join(testDir, 'sg2');
      fs.mkdirSync(g2Dir, { recursive: true });

      // 化验单：五项俱全（样品号/采样时间/检测时间/审核状态/方法号）+ 两个化验项目
      const LAB_HEADER = ['样品号', '采样时间', '检测时间', '审核状态', '检测方法', '化验项目', '检测值', '单位'];
      const LAB_ROWS = [
        ['S-001', '2026-03-01 08:00:00', '2026-03-01 10:30:00', '已审核', 'GB/T 260-2016', '水分', '0.35', '%'],
        ['S-001', '2026-03-01 08:00:00', '2026-03-01 10:40:00', '已审核', 'GB/T 268-1987', '灰分', '0.12', '%'],
        ['S-002', '2026-03-01 14:00:00', '2026-03-01 16:20:00', '待审核', 'GB/T 260-2016', '水分', '0.41', '%'],
      ];
      const labCsv = path.join(g2Dir, 'sg2-lab.csv');
      fs.writeFileSync(labCsv, '﻿' + [LAB_HEADER.join(','), ...LAB_ROWS.map(r => r.join(','))].join('\r\n') + '\r\n', 'utf8');

      let parsedLab = null, validation = null, mapped = null;

      await t('SG2-1 五签名齐全且与 G1 口径一致（语义层适配器不进格式注册表，避免抢 .xlsx/.csv）', () => {
        for (const sig of limsMod.LIMS_ADAPTER_SIGNATURES) {
          assert(typeof lims[sig] === 'function', `LIMS 适配器缺签名 ${sig}`);
        }
        // 语义层不得混进按扩展名解析的格式注册表
        assert(!limsMod.FILE_ADAPTERS.some(a => a && a.kind === 'lims'),
          'LIMS 适配器不应出现在 FILE_ADAPTERS（会与 Excel/CSV 抢同一扩展名）');
        // 但必须能从统一入口取到（否则是孤儿代码）
        assert(typeof limsMod.LimsFileAdapter === 'function', 'LIMS 适配器类必须从 file-adapters 入口导出');
      });

      await t('SG2-2 validateSchema：五项列全识别，缺采样时间列则阻断（不猜）', async () => {
        parsedLab = await lims.parseLocalFile(labCsv);
        validation = lims.validateSchema(parsedLab);
        assert(validation.ok, `合法化验单应通过校验，实际错误：${validation.errors.join('；')}`);
        for (const key of ['sampleNo', 'sampledAt', 'testedAt', 'reviewStatus', 'methodNo']) {
          assert(validation.columns[key] !== undefined, `五项字段 ${key} 应被识别到列`);
        }
        // 缺采样时间列 → 必须阻断且给中文人话
        const badCsv = path.join(g2Dir, 'sg2-lab-nosampletime.csv');
        const cols = [0, 5, 6];
        fs.writeFileSync(badCsv, '﻿' + [cols.map(i => LAB_HEADER[i]).join(','),
          ...LAB_ROWS.map(r => cols.map(i => r[i]).join(','))].join('\r\n') + '\r\n', 'utf8');
        const badParsed = await lims.parseLocalFile(badCsv);
        const badV = lims.validateSchema(badParsed);
        assert(!badV.ok, '缺采样时间列必须判不合格');
        assert(badV.errors.join('').includes('采样时间'), '错误消息应点名「采样时间」中文列名（UX 公约 #14 说人话）');
      });

      await t('SG2-3 mapFields：五项随行不丢 + 审核状态归一 + 未映射项目单列不静默丢弃', () => {
        const mappings = new Map([['水分', { field_code: 'sg2_moisture', scale: 1, offset: 0 }]]);
        mapped = lims.mapFields(parsedLab, mappings, { validation });
        assertEq(mapped.records.length, 2, '「水分」两行应映射成功');
        assertEq(mapped.unmapped.length, 1, '「灰分」未配映射应进 unmapped 而非丢弃');
        const rec = mapped.records[0];
        assertEq(rec.sampleNo, 'S-001', '样品号随行');
        assertEq(rec.testedAt && rec.testedAt.slice(0, 10), '2026-03-01', '检测时间随行');
        assertEq(rec.methodNo, 'GB/T 260-2016', '方法号随行');
        // 审核两级不得混为一谈：化验室「已审核」≠ 质量部「已批准/已放行」
        assertEq(rec.reviewState, 'VERIFIED', '「已审核」应归一为 VERIFIED（不是 APPROVED）');
        assertEq(limsMod.normalizeReviewStatus('已放行'), 'APPROVED', '「已放行」才是 APPROVED');
        assertEq(limsMod.normalizeReviewStatus('待审核'), 'UNVERIFIED', '「待审核」应归一为 UNVERIFIED');
        assertEq(limsMod.normalizeReviewStatus(''), 'UNVERIFIED', '空审核状态按未核验处理，不得默认放行');
        assertEq(rec.reviewStatus, '已审核', '原文必须原样保留（归一位只是机器可判的附加信息）');
      });

      await t('SG2-4 extractTimeRange 以采样时间为坐标（不是出报告时刻，否则化验时滞算两遍）', () => {
        const range = lims.extractTimeRange(mapped);
        assertEq(range.from.slice(0, 16), '2026-03-01T08:00', '起点=最早采样时刻');
        assertEq(range.to.slice(0, 16), '2026-03-01T14:00', '终点=最晚采样时刻');
        // 检测时间（10:30/16:20）不得成为时间坐标
        assert(!range.to.includes('16:20'), '时间范围不得取检测时间');
      });

      await t('SG2-5 getImportedQuality：映射覆盖率与五项齐全度分别报告', () => {
        const q = lims.getImportedQuality(mapped);
        assert(Math.abs(q.mappingCoverage - 2 / 3) < 0.02, `映射覆盖率应约 0.67，实际 ${q.mappingCoverage}`);
        assert(typeof q.fiveFieldCompleteness === 'number', '应单独报五项齐全度');
        assertEq(q.totalReadings, 3, '总读数=映射+未映射');
      });

      await t('SG2-6 全局裁定 4：化验值走逐值级血缘（与时序的聚合级形成对照）', () => {
        assertEq(provSvc.GRANULARITY_BY_DATA_CLASS.LAB_RESULT, 'PER_VALUE',
          '化验值必须是 PER_VALUE 粒度');
        assertEq(provSvc.GRANULARITY_BY_DATA_CLASS.TIMESERIES, 'AGGREGATE',
          '时序仍必须是聚合级（对照组，防止一刀切改成逐值）');
      });

      await t('SG2-7 化验落库：每个化验值一条血缘行，且带真实文件 SHA', () => {
        db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, data_type, field_category, unit) VALUES ('sg2_moisture', 'SG2 水分', 'number', 'quality', '%')").run();
        db.prepare("UPDATE field_dictionary SET process_code='fcc' WHERE field_code='sg2_moisture'").run();
        const before = db.prepare("SELECT COUNT(*) n FROM data_lineage_records WHERE entity_type='historian_field_reading'").get().n;
        const realSha = crypto.createHash('sha256').update(fs.readFileSync(labCsv)).digest('hex');
        const res = labSvc.writeToHistorian(
          labCsv,
          [{ field_code: 'sg2_moisture', value: 0.35 }],
          '2026-03-01 08:00:00',
          undefined, undefined,
          { sourceSystem: 'lab_report', sourceRecord: 'SG2-RPT-1', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true },
          '化验室张工', 'fcc',
        );
        assertEq(res.count, 1, '应写入 1 条化验值');
        assertEq(res.lineageRecorded, 1, '应产出 1 条逐值级血缘（不是聚合成 1 行批次级）');
        const importedReceipt = db.prepare('SELECT data_origin,process_code FROM historian_import_batches WHERE batch_id=?').get(res.batchId);
        assertEq(importedReceipt.data_origin, 'IMPORTED', '实验室报表回执必须标记为 IMPORTED');
        const historianReader = require(path.join(R, 'dist/services/authorized-historian-reader'))
          .createProcessHistorianReader(db, { processCode: importedReceipt.process_code, purpose: 'display' });
        const importedPoint = historianReader.readReceiptContribution({ batchId: res.batchId, pageSize: 100 })
          .points.find(point => point.fieldCode === 'sg2_moisture' && point.sampledAt === '2026-03-01T08:00:00');
        assertNotNull(importedPoint, '实验室回录值必须通过规范历史读口按回执读取');
        const after = db.prepare("SELECT COUNT(*) n FROM data_lineage_records WHERE entity_type='historian_field_reading'").get().n;
        assertEq(after - before, 1, '逐值级：每个化验值一行');
        const row = db.prepare("SELECT * FROM data_lineage_records WHERE entity_type='historian_field_reading' ORDER BY rowid DESC LIMIT 1").get();
        assertEq(row.source_file_sha256, realSha, '血缘必须记**真实文件内容 SHA**（证据层不得失真）');
        assertEq(row.source_declared_by, '化验室张工', '来源声明人随行');
        assertEq(row.acquisition_source, 'FILE', '文件来源');
      });

      await t('SG2-8 文件级去重 vs 值级幂等分离：同文件同口径拦，换采样时刻放行', () => {
        const contract = { sourceSystem: 'lab_report', sourceRecord: 'SG2-RPT-2', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true };
        // ① 同文件 + 同业务键（同模板/同采样时刻/同字段集）= 真重复 → 拦
        let blocked = false, msg = '';
        try {
          labSvc.writeToHistorian(labCsv, [{ field_code: 'sg2_moisture', value: 0.35 }],
            '2026-03-01 08:00:00', undefined, undefined, contract, '化验室张工', 'fcc');
        } catch (e) { blocked = true; msg = e.message; }
        assert(blocked, '同文件同取值口径重复导入必须被拦');
        assert(/已于.*导入/.test(msg), `阻断消息应含已导入时间，实际：${msg}`);
        // ② 同文件 + 不同采样时刻 = 合法的多次取值 → 放行（这正是伪 SHA 当初存在的理由）
        const ok = labSvc.writeToHistorian(labCsv, [{ field_code: 'sg2_moisture', value: 0.41 }],
          '2026-03-01 14:00:00', undefined, undefined, contract, '化验室张工', 'fcc');
        assertEq(ok.count, 1, '同一化验报告为不同采样时刻取值必须放行');
        assertEq(ok.lineageRecorded, 1, '合法二次取值同样产出逐值级血缘');
      });

      await t('SG2-9 来源声明缺失即阻断（与历史库链路同一道门）', () => {
        let blocked = false, code = '';
        try {
          labSvc.writeToHistorian(labCsv, [{ field_code: 'sg2_moisture', value: 0.5 }],
            '2026-03-02 08:00:00', undefined, undefined,
            { sourceSystem: 'lab_report', sourceRecord: 'SG2-RPT-3', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true },
            null);
        } catch (e) { blocked = true; code = e.errorCode || ''; }
        assert(blocked, '缺具名来源声明人必须阻断');
        assertEq(code, 'SOURCE_DECLARATION_REQUIRED', `错误码应为 SOURCE_DECLARATION_REQUIRED，实际 ${code}`);
      });

      await t('SG2-10 坏行不静默吞：值非数值/样品号为空逐行计数并给例子', async () => {
        const badCsv = path.join(g2Dir, 'sg2-lab-bad.csv');
        fs.writeFileSync(badCsv, '﻿' + [LAB_HEADER.join(','),
          ['S-003', '2026-03-02 08:00:00', '', '已审核', 'GB/T 260', '水分', 'N/A', '%'].join(','),
          ['', '2026-03-02 09:00:00', '', '已审核', 'GB/T 260', '水分', '0.3', '%'].join(','),
        ].join('\r\n') + '\r\n', 'utf8');
        const p2 = await lims.parseLocalFile(badCsv);
        const m2 = lims.mapFields(p2, new Map([['水分', { field_code: 'sg2_moisture' }]]));
        assertEq(m2.badRows, 2, '两条坏行都应被计数');
        assert(m2.badRowExamples.length === 2, '应给出坏行例子供人工修正');
        assert(m2.badRowExamples.join('').includes('样品号'), '例子应点名原因');
      });

      await t('SG2-11 B1-5 化验宽表（lims-wide）自动逆透视：保原行列与单位、缺失/半定量不置 0、缺元数据降级 UNVERIFIED 并真库落库', async () => {
        const { limsImportService } = require(path.join(R, 'dist/services/lims-import-service'));
        const { limsOperatorImportService } = require(path.join(R, 'dist/services/lims-operator-import-service'));

        db.prepare(`INSERT OR IGNORE INTO process_defs (process_code, process_name, created_at)
          VALUES ('b15_proc', 'B1-5 测试工艺', '2026-01-01T00:00:00.000Z')`).run();
        for (const [code, name, unit] of [
          ['b15_moisture', 'B15 水分', '%'],
          ['b15_ash', 'B15 灰分', '%'],
          ['b15_sulfur', 'B15 硫含量', 'ppm'],
        ]) {
          db.prepare(`INSERT OR IGNORE INTO field_dictionary
            (field_code, field_name, data_type, field_category, unit, process_code)
            VALUES (?, ?, 'number', 'quality', ?, 'b15_proc')`).run(code, name, unit);
        }

        // 化验宽表：样品号 + 批号 + 采样时间 + 多指标列（故意缺方法号与审核状态列）
        const wideCsv = path.join(g2Dir, 'b15-lims-wide.csv');
        const wideLines = [
          ['样品号', '批号', '采样时间', '水分(%)', '灰分（%）', '硫含量[ppm]', '备注'],
          ['W-001', 'LOT-W1', '2026-04-01 08:00:00', '0.35', '0.12', '<0.01', '正常'],
          ['W-002', 'LOT-W1', '2026-04-01 12:00:00', '0.42', 'ND', '<LOD', '复检'],
          ['W-003', 'LOT-W2', '2026-04-01 16:00:00', '', '未检出', '12.5', '补样'],
        ];
        fs.writeFileSync(wideCsv, '\uFEFF' + wideLines.map(r => r.join(',')).join('\r\n') + '\r\n', 'utf8');

        const parsedWide = await lims.parseLocalFile(wideCsv);
        const valWide = lims.validateSchema(parsedWide);
        assert(valWide.ok, `化验宽表缺方法号/审核状态应降级放行而非拒收，实际错误：${valWide.errors.join('；')}`);
        assertEq(valWide.format, 'lims-wide', '应自动识别为 lims-wide');
        assertEq(valWide.wideMetricColumns.length, 3, '应识别出 3 个指标列（备注列被排除）');
        assertEq(valWide.wideMetricColumns[0].itemName, '水分', '应剥离括号单位得到指标名');
        assertEq(valWide.wideMetricColumns[0].unit, '%', '应保留指标单位 %');
        assertEq(valWide.wideMetricColumns[2].unit, 'ppm', '应保留方括号单位 ppm');
        assertEq(valWide.wideMetricColumns[2].sourceCol, 6, '应保留 1-based 原列号');
        assert(valWide.warnings.join('').includes('UNVERIFIED'), '缺方法号/审核状态应给出 UNVERIFIED 降级警告');

        const wideMappings = new Map([
          ['水分', { field_code: 'b15_moisture', scale: 1, offset: 0 }],
          ['灰分', { field_code: 'b15_ash', scale: 1, offset: 0 }],
          ['硫含量', { field_code: 'b15_sulfur', scale: 1, offset: 0 }],
        ]);
        const mappedWide = lims.mapFields(parsedWide, wideMappings, { validation: valWide });
        assertEq(mappedWide.format, 'lims-wide', '映射结果保留宽表格式');
        assertEq(mappedWide.records.length, 4, '应逆透视展开出 4 条有效数值记录（0.35 / 0.12 / 0.42 / 12.5）');
        assertEq(mappedWide.degradedRecords, 4, '缺方法号与审核状态的 4 条记录均应记为降级');
        assert(mappedWide.records.every(r => r.reviewState === 'UNVERIFIED' && r.degradedMetadata === true),
          '宽表缺方法号/审核状态必须全部降级记为 UNVERIFIED');
        assert(mappedWide.records.every(r => r.value !== 0), '严禁把 <0.01 / ND / <LOD / 空值静默转成 0');

        const sulfurRec = mappedWide.records.find(r => r.fieldCode === 'b15_sulfur');
        assertNotNull(sulfurRec, '应展开硫含量有效读数');
        assertEq(sulfurRec.sourceRow, 4, '应保留 1-based 原行号');
        assertEq(sulfurRec.sourceCol, 6, '应保留 1-based 原列号');
        assertEq(sulfurRec.unit, 'ppm', '应保留指标单位');
        assertEq(sulfurRec.value, 12.5, '硫含量读数应为 12.5');

        // 校验 5 处缺失/半定量标记原值、类型、行列索引保真
        assertEq(mappedWide.missingMarkers.length, 5, '应完整保留 5 处缺失/半定量标记');
        const ltMarker = mappedWide.missingMarkers.find(m => m.rawText === '<0.01');
        assertNotNull(ltMarker, '应保留 <0.01 标记');
        assertEq(ltMarker.markerKind, 'BELOW_LOD', '<0.01 应归类为 BELOW_LOD');
        assertEq(ltMarker.limitValue, 0.01, '应保留阈值 0.01 供语义保真');
        assertEq(ltMarker.sourceRow, 2, '<0.01 原行号应为 2');
        assertEq(ltMarker.sourceCol, 6, '<0.01 原列号应为 6');
        const ndMarker = mappedWide.missingMarkers.find(m => m.rawText === 'ND');
        assertNotNull(ndMarker, '应保留 ND 标记');
        assertEq(ndMarker.markerKind, 'NOT_DETECTED', 'ND 应归类为 NOT_DETECTED');
        const lodMarker = mappedWide.missingMarkers.find(m => m.rawText === '<LOD');
        assertNotNull(lodMarker, '应保留 <LOD 标记');
        assertEq(lodMarker.markerKind, 'BELOW_LOD', '<LOD 应归类为 BELOW_LOD');
        const emptyMarker = mappedWide.missingMarkers.find(m => m.markerKind === 'EMPTY');
        assertNotNull(emptyMarker, '应保留空值标记');
        assertEq(emptyMarker.sourceRow, 4, '空值原行号应为 4');
        assertEq(emptyMarker.sourceCol, 4, '空值原列号应为 4');

        // 预览服务也能正确识别宽表并汇总缺失与降级计数
        const opPreview = await limsOperatorImportService.preview(wideCsv, 'b15_proc', db);
        assertEq(opPreview.limsFormat, 'lims-wide', '三步导入预览应识别为 lims-wide');
        assertEq(opPreview.summary.recordCount, 4, '预览记录数应为 4');
        assertEq(opPreview.summary.missingMarkerCount, 5, '预览应报 5 处保留的缺失/半定量标记');
        assertEq(opPreview.summary.degradedRecordCount, 4, '预览应报 4 条 UNVERIFIED 降级记录');

        // 真库导入落库，逐值血缘定位符带行列号且 verification_status === 'UNVERIFIED'
        const impRes = await limsImportService.importFile({
          filePath: wideCsv,
          mappings: {
            水分: { field_code: 'b15_moisture' },
            灰分: { field_code: 'b15_ash' },
            硫含量: { field_code: 'b15_sulfur' },
          },
          operatorName: '化验员宽表测试',
          processCode: 'b15_proc',
        });
        assertEq(impRes.inserted, 4, '宽表应真库入库 4 条精确数值');
        const wideLineage = db.prepare(`SELECT field_code, verification_status, source_locator, original_value_json
          FROM data_lineage_records WHERE import_batch_id=? ORDER BY source_locator`).all(impRes.batchId);
        assertEq(wideLineage.length, 4, '应落库 4 条逐值血缘');
        assert(wideLineage.every(r => r.verification_status === 'UNVERIFIED'), '降级宽表入库血缘必须保持 UNVERIFIED');
        assert(wideLineage.some(r => r.source_locator.endsWith('#R4C6') && r.field_code === 'b15_sulfur'),
          '宽表血缘定位符必须精确到原行列（#R4C6）');
      });

      await t('SG2-12 B1-5 单机档无原料批轻量成批（material_lineage_missing）vs 受控档严格阻断', () => {
        const { batchAssemblyService } = require(path.join(R, 'dist/services/batch-assembly-service'));
        const { batchLineageService } = require(path.join(R, 'dist/services/batch-lineage-service'));
        const { bindSecurityProfileResolver, currentSecurityProfile } = require(path.join(R, 'dist/main/ipc-capabilities'));
        const { writeImportReceipt } = require(path.join(R, 'dist/services/import-receipt-service'));
        const { ingestObservations } = require(path.join(R, 'dist/services/observation-ingestion-service'));

        const prevProfile = currentSecurityProfile();
        try {
          db.prepare(`INSERT OR IGNORE INTO process_defs (process_code, process_name, created_at)
            VALUES ('b15_proc', 'B1-5 测试工艺', '2026-01-01T00:00:00.000Z')`).run();
          db.prepare(`INSERT OR IGNORE INTO field_dictionary
            (field_code, field_name, data_type, field_category, unit, process_code)
            VALUES ('b15_temp', 'B15 温度', 'number', 'process', '℃', 'b15_proc')`).run();

          const receiptId = writeImportReceipt({
            fileName: 'b15-ts.csv',
            fileSha256: crypto.createHash('sha256').update('b15-ts-' + Date.now()).digest('hex'),
            rowCount: 1,
            timeFrom: '2026-04-02T08:00:00',
            timeTo: '2026-04-02T08:05:00',
            status: 'imported',
            importedBy: '单机专家',
            processCode: 'b15_proc',
            sourceDeclaredBy: '单机专家',
            sourceDeclaredAt: '2026-04-02T08:10:00.000Z',
          }, db);
          db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at)
            VALUES(?,NULL,'IMPORT',?)`).run(receiptId, new Date().toISOString());
          ingestObservations(db, receiptId, [{ fieldCode: 'b15_temp', sampledAt: '2026-04-02T08:02:00', value: 215.5 }]);

          const batchId = 'b15-lightweight-' + crypto.randomUUID().slice(0, 8);
          const batchNo = 'B15-LW-' + Date.now();
          const winId = 'b15-win-' + crypto.randomUUID().slice(0, 8);
          const nowIso = new Date().toISOString();
          db.prepare(`INSERT INTO production_batches
            (id, process_code, batch_type, batch_no, start_time, end_time, status, data_origin, created_at, updated_at)
            VALUES (?, 'b15_proc', 'production', ?, '2026-04-02T08:00:00', '2026-04-02T08:05:00', 'draft', 'IMPORTED', ?, ?)`)
            .run(batchId, batchNo, nowIso, nowIso);
          db.prepare(`INSERT INTO batch_process_windows
            (id, batch_id, process_code, window_type, window_start, window_end, confidence, alignment_method, data_origin, created_at)
            VALUES (?, ?, 'b15_proc', 'steady', '2026-04-02T08:00:00', '2026-04-02T08:05:00', 0.92, 'manual_steady', 'IMPORTED', ?)`)
            .run(winId, batchId, nowIso);
          db.prepare(`INSERT INTO data_quality_assessments
            (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
            VALUES (?, 'production_batch', ?, ?, 'A', 'PASS', ?)`)
            .run('b15-qa-' + crypto.randomUUID().slice(0, 8), batchId, batchId, nowIso);

          // ① 受控档（controlled）：无原料批必须全部严格阻断
          bindSecurityProfileResolver(() => 'controlled');
          let ctrlDraftBlocked = false;
          try {
            batchAssemblyService.createDraft({
              idempotencyKey: 'b15-idem-ctrl',
              suggestion: {
                processCode: 'b15_proc',
                batchNo,
                processWindowId: winId,
                materialLots: [],
                confidence: 0.92,
                alignmentMethod: 'manual_steady',
              },
            }, '受控操作员');
          } catch (e) { ctrlDraftBlocked = e.errorCode === 'BATCH_ASSEMBLY_INPUT_INVALID'; }
          assert(ctrlDraftBlocked, 'controlled 档空原料批建草稿必须阻断');

          const ctrlPreflight = batchAssemblyService.preflightConfirm(batchId);
          assertEq(ctrlPreflight.ok, false, 'controlled 档缺原料批预检必须为 false');
          assert(ctrlPreflight.missing.some(m => m.field === 'material_lot'), 'controlled 档预检必须报告缺 material_lot');

          let ctrlConfirmBlocked = false;
          try {
            batchAssemblyService.confirmBatch({
              batchId,
              processWindowId: winId,
              materialLotIds: [],
              confidence: 0.92,
            }, '受控操作员');
          } catch (e) { ctrlConfirmBlocked = true; }
          assert(ctrlConfirmBlocked, 'controlled 档缺原料批确认必须严格阻断');

          let ctrlDirectBlocked = false;
          try {
            batchLineageService.confirm({
              batch_id: batchId,
              process_window_id: winId,
              material_lot_ids: [],
              allow_missing_material_lots: true,
              confidence: 0.92,
            }, '受控操作员');
          } catch (e) { ctrlDirectBlocked = true; }
          assert(ctrlDirectBlocked, 'controlled 档下即使传 allow_missing_material_lots 也必须被 batchLineageService 阻断');

          // ② 单机专家档（single_user）：允许轻量成批并显式标注 material_lineage_missing
          bindSecurityProfileResolver(() => 'single_user');
          const suDraft = batchAssemblyService.createDraft({
            idempotencyKey: 'b15-idem-su',
            suggestion: {
              processCode: 'b15_proc',
              batchNo,
              processWindowId: winId,
              materialLots: [],
              confidence: 0.92,
              alignmentMethod: 'manual_steady',
            },
          }, '单机专家');
          assertEq(suDraft.batchId, batchId, 'single_user 档应复用批号建/更草稿');
          assertEq(suDraft.materialLineageMissing, true, '草稿应显式标记 materialLineageMissing');
          assert(suDraft.lineageFlags.includes('material_lineage_missing'), '草稿应携带 material_lineage_missing 标签');

          const suPreflight = batchAssemblyService.preflightConfirm(batchId);
          assertEq(suPreflight.ok, true, `single_user 档轻量成批预检应通过，实际 missing: ${JSON.stringify(suPreflight.missing)}`);
          assertEq(suPreflight.materialLineageMissing, true, '预检应显式标记 materialLineageMissing');
          assert(suPreflight.lineageFlags.includes('material_lineage_missing'), '预检应含 material_lineage_missing');

          const suConfirmed = batchAssemblyService.confirmBatch({
            batchId,
            processWindowId: winId,
            materialLotIds: [],
            confidence: 0.92,
            note: '单机轻量成批',
          }, '单机专家');
          assertEq(suConfirmed.material_lineage_missing, true, '确认结果必须显式标记 material_lineage_missing');
          assert(suConfirmed.lineage_flags.includes('material_lineage_missing'), '确认结果必须含 material_lineage_missing');
          assertEq(suConfirmed.lightweight_batch, true, '确认结果应标记 lightweight_batch');

          const card = batchLineageService.card(batchId);
          assertEq(card.batch.status, 'confirmed', '批次状态应已确认');
          assertEq(card.material_lineage_missing, true, '批次卡必须持续如实反映 material_lineage_missing');
          assert(card.lineage_flags.includes('material_lineage_missing'), '批次卡 lineage_flags 必须含 material_lineage_missing');
        } finally {
          bindSecurityProfileResolver(() => prevProfile);
        }
      });

      await t('SG2-13 B1-5 单机档 SELF_VERIFIED 单人自核闭环 vs 受控档同人核验严格阻断（绝不伪称独立异人核验）', async () => {
        const ipcCtx = require(path.join(R, 'dist/main/ipc-context'));
        const { bindSecurityProfileResolver, currentSecurityProfile } = require(path.join(R, 'dist/main/ipc-capabilities'));
        const { limsOperatorImportService } = require(path.join(R, 'dist/services/lims-operator-import-service'));
        const {
          listRegisteredLabReceipts,
          verifyRegisteredLabReceipt,
          listSelfVerifiedLabReceipts,
          SINGLE_USER_SELF_VERIFY_GRANT_ID,
        } = require(path.join(R, 'dist/services/lab-receipt-verification-service'));
        const { recordDedicatedLabCellReview } = require(path.join(R, 'dist/services/lab-cell-review-service'));
        const { readVerifiedLabReceiptProof } = require(path.join(R, 'dist/services/lab-receipt-proof-service'));

        const prevProfile = currentSecurityProfile();
        const prevUser = ipcCtx.getCurrentUser();
        const prevAuth = ipcCtx.getIsAuthenticated();
        try {
          const uname = 'b15_sv_' + Date.now();
          const userId = Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role, account_kind, is_active, created_at)
            VALUES (?, 'B15单机专家', 'test-hash', 'admin', 'human', 1, '2026-01-01T00:00:00.000Z')`).run(uname).lastInsertRowid);
          const sessionUser = { id: userId, username: uname, display_name: 'B15单机专家', role: 'admin' };
          ipcCtx.setCurrentUser(sessionUser);

          const proc = 'b15_sv_proc';
          const fieldCode = 'b15_sv_purity';
          const batchNo = 'B15-SV-LOT-' + Date.now();
          const batchId = 'b15-sv-batch-' + crypto.randomUUID().slice(0, 8);
          db.prepare(`INSERT OR IGNORE INTO process_defs (process_code, process_name, created_at)
            VALUES (?, 'B15自核工艺', '2026-01-01T00:00:00.000Z')`).run(proc);
          db.prepare(`INSERT OR IGNORE INTO field_dictionary
            (field_code, field_name, data_type, field_category, unit, process_code, lag_minutes, metadata_version)
            VALUES (?, '产品纯度', 'number', 'quality', '%', ?, 0, 1)`).run(fieldCode, proc);
          const svNodeId = 'B15_SV_NODE_' + Date.now();
          db.prepare(`INSERT OR IGNORE INTO cp_graph_nodes (node_id, process_code, node_type, display_name, is_active)
            VALUES (?, ?, 'sink', 'B15成品出口', 1)`).run(svNodeId, proc);
          db.prepare(`INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code, sort_order)
            VALUES (?, ?, 0)`).run(svNodeId, fieldCode);

          // 用同一个账号导入规范化验单（带 operatorEvidence，生成 labEvidenceV1.sourceUserId === userId）
          const svCsv = path.join(g2Dir, 'b15-self-verify.csv');
          fs.writeFileSync(svCsv, '\uFEFF' + [
            ['样品号', '批次号', '采样时间', '检测时间', '审核状态', '检测方法', '化验项目', '检测值', '单位'].join(','),
            ['SV-001', batchNo, '2026-04-05 10:00:00', '2026-04-05 11:00:00', '已审核', 'GB/T 3001', '产品纯度', '99.2', '%'].join(','),
          ].join('\r\n') + '\r\n', 'utf8');

          const pv = await limsOperatorImportService.preview(svCsv, proc, db);
          assertEq(pv.automaticMapping.status, 'READY', '自核前置化验单预览应就绪');
          const dec = pv.automaticMapping.plan.decisions[0];
          const candIdx = dec.candidates.findIndex(c => c.field_code === fieldCode);
          assert(candIdx >= 0, '候选列表应包含产品纯度字段');
          await limsOperatorImportService.confirmMappings({
            file_path: svCsv,
            process_code: proc,
            default_timezone: 'Asia/Shanghai',
            choices: [{ raw_tag: dec.raw_tag, candidate_index: candIdx, source_unit: '%', unit_action: 'DIRECT' }],
          }, { userId, operatorName: 'B15单机专家' }, db);

          const imported = await limsOperatorImportService.importFile({
            filePath: svCsv,
            processCode: proc,
            operatorName: 'B15单机专家',
            operatorUserId: userId,
            sourceDeclaredAt: '2026-04-05T03:30:00.000Z',
            operatorEvidence: {
              sourceTimezone: 'Asia/Shanghai',
              expectedFileSha256: pv.fileSha256,
              assertCurrent: () => {},
            },
          }, db);
          assertEq(imported.inserted, 1, '应入库 1 条化验实绩');

          // 构造已确认批次 + 稳态窗 + 分析任务 + 候选模型 + 未回填观测
          const createdAt = '2026-04-05T01:30:00.000Z'; // 早于采样瞬时 2026-04-05T02:00:00.000Z
          db.prepare(`INSERT INTO production_batches
            (id, process_code, batch_type, batch_no, start_time, end_time, status, data_origin, locked_at, locked_by, created_by_user_id, created_at, updated_at)
            VALUES (?, ?, 'production', ?, '2026-04-05T09:50:00', '2026-04-05T10:10:00', 'confirmed', 'IMPORTED', ?, 'B15单机专家', ?, ?, ?)`)
            .run(batchId, proc, batchNo, createdAt, userId, createdAt, createdAt);
          const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
            (task_code, task_name, task_type, creator_name, creator_user_id, target_summary, process_code,
             production_batch_id, data_origin, evidence_window_start, evidence_window_end,
             evidence_window_source, evidence_status, task_status, is_archived, created_at)
            VALUES (?, 'B15自核任务', 'current_optimization', 'B15单机专家', ?, '自核验证', ?, ?, 'IMPORTED',
              '2026-04-05T09:50:00', '2026-04-05T10:10:00', 'steady_window', 'batch_confirmed', 'draft', 0, ?)`)
            .run('B15-SV-' + Date.now(), userId, proc, batchId, createdAt).lastInsertRowid);
          const winRowId = Number(db.prepare(`INSERT INTO steady_state_windows
            (task_id, process_code, win_start, win_end, stats_json, status, data_origin, created_at)
            VALUES (?, ?, '2026-04-05T09:50:00', '2026-04-05T10:10:00', '{}', 'confirmed', 'IMPORTED', ?)`)
            .run(taskId, proc, createdAt).lastInsertRowid);
          db.prepare(`INSERT INTO batch_process_windows
            (id, batch_id, process_code, window_type, window_start, window_end, steady_state_window_id, data_origin, created_at)
            VALUES (?, ?, ?, 'steady', '2026-04-05T09:50:00', '2026-04-05T10:10:00', ?, 'IMPORTED', ?)`)
            .run('steady-link:' + winRowId, batchId, proc, winRowId, createdAt);
          const runUid = 'b15-run-' + crypto.randomUUID().slice(0, 8);
          const datasetSha = crypto.createHash('sha256').update('b15-ds-' + runUid).digest('hex');
          const modelSha = crypto.createHash('sha256').update('b15-sv-model-' + runUid).digest('hex');
          const trainRunId = Number(db.prepare(`INSERT INTO model_training_runs
            (process_code, source_type, training_run_id, dataset_snapshot_json, dataset_sha256,
             training_metrics_json, validation_json, artifact_paths_json, status, created_by_user_id, created_by_name, created_at)
            VALUES (?, 'LOCAL_TRAINING', ?, '{}', ?, '{}', '{}', '{}', 'candidate', ?, 'B15单机专家', ?)`)
            .run(proc, runUid, datasetSha, userId, createdAt).lastInsertRowid);
          const modelId = Number(db.prepare(`INSERT INTO ml_model_registry
            (model_version, process_code, training_run_evidence_id, training_run_id, dataset_sha256,
             evidence_sha256, training_metrics_json, validation_json, artifact_paths_json, status,
             created_by_user_id, created_by_name, created_at)
            VALUES (?, ?, ?, ?, ?, ?, '{}', '{}', '{}', 'candidate', ?, 'B15单机专家', ?)`)
            .run('b15-cand-' + runUid, proc, trainRunId, runUid, datasetSha, modelSha, userId, createdAt).lastInsertRowid);
          const obsId = crypto.randomUUID();
          db.prepare(`INSERT INTO prediction_observations
            (id, model_registry_id, task_id, batch_id, target_field_code, predicted_value, created_at, purpose, data_origin, actual_capture_method)
            VALUES (?, ?, ?, ?, ?, 99.0, ?, 'SHADOW', 'IMPORTED', 'UNKNOWN')`)
            .run(obsId, modelId, taskId, batchId, fieldCode, createdAt);

          // ① 受控档（controlled）：同人（user.id === sourceUserId）严守异人独立核验，绝对阻断
          bindSecurityProfileResolver(() => 'controlled');
          const ctrlList = listRegisteredLabReceipts(db, { taskId });
          assertEq(ctrlList.length, 0, 'controlled 档下同人不可列出/核验本人导入的化验回执');

          // ② 单机档领票后切回受控档再提交 → 仍必须严格阻断（防切档绕过）
          bindSecurityProfileResolver(() => 'single_user');
          const raceList = listRegisteredLabReceipts(db, { taskId });
          assertEq(raceList.length, 1, 'single_user 档下同人应看到 1 条可自核项');
          assertEq(raceList[0].verificationStatus, 'SELF_VERIFIED', '列表项必须诚实标明 SELF_VERIFIED');
          bindSecurityProfileResolver(() => 'controlled');
          let raceBlocked = false;
          try {
            verifyRegisteredLabReceipt(db, { taskId, ticket: raceList[0].ticket }, recordDedicatedLabCellReview);
          } catch (e) { raceBlocked = true; }
          assert(raceBlocked, '切回 controlled 档后不得使用单机档领的票完成同人自核');

          // ③ 单机档（single_user）：完整跑通 SELF_VERIFIED 单人自核闭环
          bindSecurityProfileResolver(() => 'single_user');
          const suList = listRegisteredLabReceipts(db, { taskId });
          assertEq(suList.length, 1, 'single_user 档下同人应可重新领票');
          assertEq(suList[0].verificationStatus, 'SELF_VERIFIED', '待自核项应标 SELF_VERIFIED');

          const verifyRes = verifyRegisteredLabReceipt(db, { taskId, ticket: suList[0].ticket }, recordDedicatedLabCellReview);
          assertEq(verifyRes.verified, true, '单机档单人自核应成功');
          assertEq(verifyRes.verificationStatus, 'SELF_VERIFIED', '返回结果必须标明 SELF_VERIFIED');
          assertEq(verifyRes.selfVerified, true, '必须标明 selfVerified=true');
          assertEq(verifyRes.independentVerification, false, '必须诚实标明 independentVerification=false');

          // 验证持久化自核记录可回读且哈希链完整
          const selfRecords = listSelfVerifiedLabReceipts(db, taskId);
          assertEq(selfRecords.length, 1, '应可回读 1 条单人自核记录');
          assertEq(selfRecords[0].verificationStatus, 'SELF_VERIFIED', '持久化记录状态必须为 SELF_VERIFIED');
          assertEq(selfRecords[0].independentVerification, false, '持久化记录必须标明非独立核验');
          assertEq(selfRecords[0].grantId, SINGLE_USER_SELF_VERIFY_GRANT_ID, 'grantId 必须为单机自核专用标识');
          assertEq(selfRecords[0].verifierUserId, userId, '核验人应为本人');
          assertEq(selfRecords[0].sourceUserId, userId, '来源人应为本人');

          // 红线反证：绝不向独立异人核验表写入任何伪记录，且 readVerifiedLabReceiptProof 返回 null
          const fakeCell = db.prepare('SELECT COUNT(*) AS n FROM lab_measured_cells WHERE observation_id=?').get(obsId).n;
          const fakeReview = db.prepare('SELECT COUNT(*) AS n FROM lab_cell_reviews WHERE observation_id=?').get(obsId).n;
          assertEq(fakeCell, 0, '单人自核绝不得写入独立异人核验表 lab_measured_cells');
          assertEq(fakeReview, 0, '单人自核绝不得写入独立异人核验表 lab_cell_reviews');
          const proof = readVerifiedLabReceiptProof(db, {
            taskId, observationId: obsId, modelId, fieldCode, processCode: proc, batchId,
          });
          assertEq(proof, null, 'readVerifiedLabReceiptProof 绝不能把单人自核误判为独立异人核验凭证');

          // 防重复自核：完成后列表不再重复出现
          const afterList = listRegisteredLabReceipts(db, { taskId });
          assertEq(afterList.length, 0, '已完成单人自核的观测不得重复列出');
        } finally {
          bindSecurityProfileResolver(() => prevProfile);
          if (prevAuth && prevUser) ipcCtx.setCurrentUser(prevUser);
          else ipcCtx.setCurrentUser(null);
        }
      });

      await t('SG2-14 B2-3 工业特殊值与半定量原值状态建模（OPT-08）：五类特殊值统一归类且绝不冒充精确训练数值', async () => {
        const { limsOperatorImportService } = require(path.join(R, 'dist/services/lims-operator-import-service'));
        const specialWideCsv = path.join(g2Dir, 'b23-lims-special-wide.csv');
        fs.writeFileSync(specialWideCsv, '\uFEFF' + [
          ['样品号', '采样时间', '硫含量(ppm)', '纯度', '氯离子(mg/L)', '灰分(%)'].join(','),
          ['SP-01', '2026-06-10 08:00:00', '<0.01', '99.8%', '12.4±0.2', '"1,250.5"'].join(','),
          ['SP-02', '2026-06-10 10:00:00', '≤5', 'ND', 'Bad', 'OverRange'].join(','),
          ['SP-03', '2026-06-10 12:00:00', 'BDL', 'Below DL', 'I/O Timeout', '>100'].join(','),
          ['SP-04', '2026-06-10 14:00:00', '未检出', '####', '---', 'OL'].join(','),
        ].join('\r\n') + '\r\n', 'utf8');

        const parsedSp = await lims.parseLocalFile(specialWideCsv);
        const valSp = lims.validateSchema(parsedSp);
        assert(valSp.ok, `含工业特殊值的化验宽表应识别成功，实际错误：${valSp.errors.join('；')}`);
        assertEq(valSp.format, 'lims-wide', '应识别为 lims-wide');

        const mappedSp = lims.mapFields(parsedSp, new Map([
          ['硫含量', { field_code: 'b15_sulfur', scale: 1, offset: 0 }],
          ['灰分', { field_code: 'b15_ash', scale: 1, offset: 0 }],
          ['纯度', { field_code: 'b15_moisture', scale: 1, offset: 0 }],
          ['氯离子', { field_code: 'sg2_moisture', scale: 1, offset: 0 }],
        ]), { validation: valSp });

        assertEq(mappedSp.records.length, 1, '仅千分位精确读数 "1,250.5" 进入 records');
        assertEq(mappedSp.records[0].value, 1250.5, '千分位精确读数应解析为 1250.5');
        assertEq(mappedSp.missingMarkers.length, 15, '其余 15 处特殊值应全部保留在 missingMarkers');
        assert(mappedSp.missingMarkers.every(m => m.trainable_numeric === false && m.state.value === null),
          '所有特殊值必须显式标明 trainable_numeric=false 且 value=null');
        assertEq(mappedSp.specialValueCounts.below_lod, 6, '应准确统计 6 处未检出/检出限');
        assertEq(mappedSp.specialValueCounts.sensor_fault, 4, '应准确统计 4 处传感器/采集坏点');
        assertEq(mappedSp.specialValueCounts.out_of_range, 3, '应准确统计 3 处超量程');
        assertEq(mappedSp.specialValueCounts.uncertain_reading, 1, '应准确统计 1 处带不确定度读数');
        assertEq(mappedSp.specialValueCounts.percent, 1, '应准确统计 1 处百分比量纲值');

        const spPreview = await limsOperatorImportService.preview(specialWideCsv, 'b15_proc', db);
        assertEq(spPreview.summary.missingMarkerCount, 15, '预览应准确报告 15 处保留的特殊值标记');
        assertEq(spPreview.summary.specialValueCounts.sensor_fault, 4, '预览应按类汇报传感器坏点计数');
        assert(spPreview.warnings.join('；').includes('传感器/采集坏点'), '预览警告应区分传感器/采集坏点');
      });
    }
  }

  // ── 清理 & 汇总 ──────────────────────────────────────────────────────────
  // ══ SI1 V6.0 I1 数据协调：WLS / χ² / Measurement Test / GUM ═══════════════
}

module.exports = { run };
