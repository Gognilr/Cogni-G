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
    }
  }

  // ── 清理 & 汇总 ──────────────────────────────────────────────────────────
  // ══ SI1 V6.0 I1 数据协调：WLS / χ² / Measurement Test / GUM ═══════════════
}

module.exports = { run };
