'use strict';
/**
 * Batch 1（P0）单测：
 * 1. 一拖即喂智能分诊（.cdpr / 自由历史汇总表 / 时序表 / 化验单 / 未知）
 * 2. 五段式结构剖析（跳过前导标题与空行、剥离汇总尾行与备注行不污染统计）
 * 3. 三区自动预分类（输入条件 / 结果指标 / 无关列默认 ignored）
 * 4. 确认导入 SQLite 隔离（仅写入 input + outcome，忽略 ignored）
 * 5. .cdpr 自动匹配预检与归位回执
 * 6. 无大模型本地确定性 6 章报告（zh/en 双语、llmUsed === false、无 undefined/NaN）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const {
  parseDelimitedText,
  triageDroppedFile,
  profileSummaryTable,
  importSummaryTable,
  inspectAndRouteCdpr,
} = require('../../dist/services/summary-table-profiler');
const { generateLocalEngineReport } = require('../../dist/services/local-engine-report-service');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-b1-'));
}

function createTempDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY,
      task_code TEXT,
      task_name TEXT,
      task_status TEXT,
      task_type TEXT,
      process_code TEXT,
      objective TEXT,
      created_at TEXT
    );
    INSERT INTO tasks (id, task_code, task_name, task_status, task_type, process_code, objective, created_at)
    VALUES
      (42, 'AT-20261222-ABCD1234', '聚合反应收率排查', 'draft', 'optimization', 'PROC-A', '提升收率并控制能耗', '2026-12-22T01:00:00.000Z'),
      (43, 'AT-20261221-EFGH5678', '历史参照批次', 'completed', 'optimization', 'PROC-A', '基线对比', '2026-12-21T01:00:00.000Z');
  `);
  return db;
}

async function run() {
  const dir = createTempDir();
  const db = createTempDb();

  try {
    // 0. CSV 解析稳健性（BOM + CRLF + 引号转义）
    const csvRows = parseDelimitedText('\uFEFF"批号","备注"\r\nB01,"温度""偏高"",正常"\r\n');
    assert.strictEqual(csvRows[0][0], '批号');
    assert.strictEqual(csvRows[1][1], '温度"偏高",正常');

    // 1. 自由历史汇总表 CSV（含前导标题、空行、数据体、汇总尾行、备注行）
    const summaryCsv = path.join(dir, '2026_批次汇总台账.csv');
    fs.writeFileSync(summaryCsv, [
      '2026年Q4聚合车间批次生产汇总表',
      '',
      '批号,反应温度(℃),反应压力(MPa),收率(%),综合能耗(kWh/t),操作员,备注',
      'B-001,180,1.2,92.5,310,张三,正常',
      'B-002,185,1.3,94.0,305,李四,良好',
      'B-003,190,1.4,91.0,320,王五,轻微波动',
      '合计,555,3.9,277.5,935,,',
      '平均,185,1.3,92.5,311.7,,',
      '备注：本表由值班长手工导出，仅供参考',
    ].join('\n'), 'utf8');

    const triSummary = await triageDroppedFile({ filePath: summaryCsv }, { db });
    assert.strictEqual(triSummary.category, 'summary_table');
    assert.strictEqual(triSummary.suggestedAction, 'profile_summary_table');

    // 2. 五段式剖析 + 不污染统计
    const profile = await profileSummaryTable({ filePath: summaryCsv });
    assert.strictEqual(profile.headerRowIndex, 2, '应自动跳过前导标题行与空行定位第3行为表头');
    assert.strictEqual(profile.dataRowCount, 3, '汇总尾行与备注行不得计入 dataRowCount');
    assert.ok(profile.sections.some(s => s.kind === 'summary_footer'), '应识别出 summary_footer');
    assert.ok(profile.sections.some(s => s.kind === 'note'), '应识别出 note');
    assert.ok(profile.sections.some(s => s.kind === 'blank'), '应识别出 blank');

    const tempCol = profile.columns.find(c => c.header.includes('反应温度'));
    assert.ok(tempCol);
    assert.strictEqual(tempCol.zone, 'input');
    assert.strictEqual(tempCol.max, 190, '汇总尾行 555 不得污染 max');
    assert.strictEqual(tempCol.mean, 185, '汇总尾行 555 不得污染 mean');
    assert.strictEqual(tempCol.unitGuess, '℃');

    const yieldCol = profile.columns.find(c => c.header.includes('收率'));
    assert.ok(yieldCol);
    assert.strictEqual(yieldCol.zone, 'outcome');

    const operatorCol = profile.columns.find(c => c.header === '操作员');
    const noteCol = profile.columns.find(c => c.header === '备注');
    const batchCol = profile.columns.find(c => c.header === '批号');
    assert.strictEqual(operatorCol.zone, 'ignored', '操作员默认归 ignored');
    assert.strictEqual(noteCol.zone, 'ignored', '备注默认归 ignored');
    assert.strictEqual(batchCol.zone, 'ignored', '批号默认归 ignored');

    // 3. 确认导入：仅 input + outcome 入库
    const imp = await importSummaryTable(
      {
        filePath: summaryCsv,
        processCode: 'PROC-A',
        headerRowIndex: profile.headerRowIndex,
        columns: profile.columns.map(c => ({ index: c.index, header: c.header, zone: c.zone, role: c.role, unit: c.unitGuess })),
      },
      { id: 1, username: 'tester' },
      { db },
    );
    assert.strictEqual(imp.importedRows, 3);
    assert.strictEqual(imp.inputColumns, 2);
    assert.strictEqual(imp.outcomeColumns, 2);
    assert.strictEqual(imp.ignoredColumns, 3);

    const storedRows = db.prepare('SELECT inputs_json, outcomes_json FROM summary_table_import_rows WHERE batch_id = ?').all(imp.batchId);
    assert.strictEqual(storedRows.length, 3);
    const firstInputs = JSON.parse(storedRows[0].inputs_json);
    const firstOutcomes = JSON.parse(storedRows[0].outcomes_json);
    assert.ok('反应温度(℃)' in firstInputs && '反应压力(MPa)' in firstInputs);
    assert.ok('收率(%)' in firstOutcomes && '综合能耗(kWh/t)' in firstOutcomes);
    assert.ok(!('操作员' in firstInputs) && !('备注' in firstInputs) && !('操作员' in firstOutcomes));

    // 4. 时序表 & 化验单 & 未知文件分诊
    const tsCsv = path.join(dir, 'historian_export.csv');
    const tsLines = ['timestamp,TI_101,PI_102,FI_103'];
    for (let i = 0; i < 12; i++) tsLines.push(`2026-12-22 10:${String(i).padStart(2, '0')}:00,${180 + i},${1.2 + i * 0.01},${50 + i}`);
    fs.writeFileSync(tsCsv, tsLines.join('\n'), 'utf8');
    const triTs = await triageDroppedFile({ filePath: tsCsv }, { db });
    assert.strictEqual(triTs.category, 'timeseries_historian');

    const labCsv = path.join(dir, '化验室质检单_1222.csv');
    fs.writeFileSync(labCsv, '检样编号,纯度(%)\nS01,99.2\n', 'utf8');
    const triLab = await triageDroppedFile({ filePath: labCsv }, { db });
    assert.strictEqual(triLab.category, 'lab_report');

    const triMissing = await triageDroppedFile({ filePath: path.join(dir, 'not_exists.csv') }, { db });
    assert.strictEqual(triMissing.category, 'unknown');

    // 5. .cdpr 自动识别、任务匹配与归位回执
    const cdprFile = path.join(dir, 'result_AT-20261222-ABCD1234.cdpr');
    fs.writeFileSync(cdprFile, JSON.stringify({
      format: 'CDPR1',
      task_id: 42,
      recommendations: [{ title: '下调反应温度 2℃' }, { title: '保持压力稳定' }],
    }), 'utf8');

    const triCdpr = await triageDroppedFile({ filePath: cdprFile }, { db });
    assert.strictEqual(triCdpr.category, 'cdpr_result');
    assert.strictEqual(triCdpr.matchedTaskId, 42);
    assert.strictEqual(triCdpr.matchedTaskCode, 'AT-20261222-ABCD1234');

    const preRoute = inspectAndRouteCdpr({ filePath: cdprFile, confirm: false }, { username: 'tester' }, { db });
    assert.strictEqual(preRoute.validFormat, true);
    assert.strictEqual(preRoute.committed, false);
    assert.strictEqual(preRoute.matchedTaskId, 42);
    assert.strictEqual(preRoute.recommendationCount, 2);

    const doneRoute = inspectAndRouteCdpr({ filePath: cdprFile, confirm: true }, { username: 'tester' }, { db });
    assert.strictEqual(doneRoute.committed, true);
    const routeCnt = db.prepare('SELECT COUNT(*) AS c FROM cdpr_auto_route_receipts WHERE task_id = 42').get().c;
    assert.strictEqual(routeCnt, 1);

    // 6. 无大模型本地确定性 6 章报告（zh & en）
    const reportZh = generateLocalEngineReport(42, { language: 'zh', db });
    assert.strictEqual(reportZh.mode, 'local_deterministic');
    assert.strictEqual(reportZh.llmUsed, false);
    assert.strictEqual(reportZh.chapters.length, 6);
    assert.deepStrictEqual(reportZh.chapters.map(c => c.index), [1, 2, 3, 4, 5, 6]);
    const serializedZh = JSON.stringify(reportZh);
    assert.ok(!serializedZh.includes('NaN') && !serializedZh.includes('undefined'));
    assert.ok(serializedZh.includes('聚合反应收率排查'));

    const reportEn = generateLocalEngineReport(42, { language: 'en', db });
    assert.strictEqual(reportEn.mode, 'local_deterministic');
    assert.strictEqual(reportEn.llmUsed, false);
    assert.strictEqual(reportEn.chapters.length, 6);
    assert.ok(reportEn.headline.includes('Offline report ready'));

    console.log('PASS: p0-smart-import-local-report (all 6 scenarios verified)');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error('FAIL:', err);
  process.exit(1);
});
