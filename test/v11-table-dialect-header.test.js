'use strict';

/**
 * 工智策 v1.1 · B1-2 工作包单测（OPT-05 / OPT-06 / OPT-09 / OPT-20 / OPT-23）
 * 覆盖：表头定位与稀疏首行、2 层合并表头展开不污染数据区、CSV/TSV/分号预览与流式一致、
 * 千分位/逗号小数/百分号语义、中间空列分诊零错位、纯文本伪 .xls 与真 BIFF8 .xls 嗅探。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const BetterSqlite = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const {
  analyzeHeaderRow,
  detectCsvDelimiter,
  parseCsvLine,
  parseCsvText,
  parseNumericDetail,
  parseStrictFiniteNumber,
  sniffXlsBufferKind,
  csvFileAdapter,
} = require(path.join(ROOT, 'dist/services/file-adapters'));
const { locateHeaderRow, sniffTimeSeriesRecipe } = require(path.join(ROOT, 'dist/services/file-adapters/read-recipe'));
const { csvRows } = require(path.join(ROOT, 'dist/services/file-adapters/csv-rows'));
const { safeXlsxIngestionService } = require(path.join(ROOT, 'dist/services/safe-xlsx-ingestion-service'));
const {
  triageDroppedFile,
  profileSummaryTable,
  importSummaryTable,
  parseDelimitedText,
} = require(path.join(ROOT, 'dist/services/summary-table-profiler'));

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v11-b12-'));
}

function makeSummaryDb() {
  const db = new BetterSqlite(':memory:');
  db.exec(`
    CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, task_code TEXT);
    CREATE TABLE summary_table_imports (
      id TEXT PRIMARY KEY,
      file_name TEXT,
      sheet_name TEXT,
      process_code TEXT,
      batch_name TEXT,
      header_row_index INTEGER,
      imported_rows INTEGER,
      input_columns_json TEXT,
      outcome_columns_json TEXT,
      ignored_columns_json TEXT,
      warnings_json TEXT,
      created_by TEXT,
      created_at TEXT
    );
    CREATE TABLE summary_table_import_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT,
      row_index INTEGER,
      inputs_json TEXT,
      outcomes_json TEXT
    );
  `);
  return db;
}

async function collectStreamRows(filePath, encoding = 'utf8', delimiter) {
  const out = [];
  for await (const row of csvRows(filePath, encoding, delimiter)) out.push(row);
  return out;
}

test('OPT-05 表头定位：标题前缀 + 含空备注列真表头 + 数据行选中真表头；无前缀稀疏首行正常；低置信给候选源行号', () => {
  const withTitleAndBlankCol = [
    ['2026年12月装置运行日报', '', '', ''],
    ['时间', 'TI-101', '', 'PI-102'],
    ['2026-12-01 08:00:00', 180.5, '正常', 1.25],
    ['2026-12-01 09:00:00', 181.0, '正常', 1.26],
  ];
  assert.equal(locateHeaderRow(withTitleAndBlankCol), 1, '带标题前缀且含空备注列时应选中第 2 行真表头');
  const analyzed = analyzeHeaderRow(withTitleAndBlankCol);
  assert.equal(analyzed.headerRowIndex, 1);
  assert.equal(analyzed.sourceRowNumber, 2);
  assert.equal(analyzed.confidence, 'high');
  assert.equal(analyzed.needsConfirmation, false);

  const sparseFirstRow = [
    ['时间', 'TI-101', '', 'PI-102'],
    ['2026-12-01 08:00:00', 180.5, 'ok', 1.25],
  ];
  assert.equal(locateHeaderRow(sparseFirstRow), 0, '无标题前缀的稀疏首行必须保持为表头');

  const ambiguousRows = [
    ['说明项A', '说明项B', '说明项C'],
    ['备注甲', '备注乙', '备注丙'],
  ];
  const low = analyzeHeaderRow(ambiguousRows);
  assert.equal(low.confidence, 'low');
  assert.equal(low.needsConfirmation, true);
  assert.ok(low.candidates.length >= 2, '低置信时必须返回多个候选行供人工确认');
  assert.equal(low.candidates[0].sourceRowNumber, 1);
  assert.equal(low.candidates[1].sourceRowNumber, 2);
});

test('OPT-05 合并表头展开：2 层合并表头仅展开表头区、跳过标题横幅、绝不污染数据区', async () => {
  const dir = makeTmpDir();
  try {
    const filePath = path.join(dir, 'merged-header.xlsx');
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['装置运行台账', null, null, null, null],
      ['时间', '反应区', null, '精馏区', null],
      [null, '温度(℃)', '压力(MPa)', '塔顶温度(℃)', '回流比'],
      ['2026-12-01 08:00:00', 180.5, null, 82.0, 2.5],
      ['2026-12-01 09:00:00', 181.2, 1.35, 83.1, 2.6],
    ]);
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } }, // 标题横幅（不铺满）
      { s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }, // 垂直合并表头列 0
      { s: { r: 1, c: 1 }, e: { r: 1, c: 2 } }, // 父表头：反应区
      { s: { r: 1, c: 3 }, e: { r: 1, c: 4 } }, // 父表头：精馏区
      { s: { r: 3, c: 1 }, e: { r: 3, c: 2 } }, // 数据区合并：绝对禁止展开污染！
    ];
    XLSX.utils.book_append_sheet(wb, ws, '数据');
    fs.writeFileSync(filePath, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));

    const parsed = await safeXlsxIngestionService.parseFile(filePath, { maxRows: 100 });
    const rows = parsed.sheets[0].rows;
    assert.deepEqual(rows[0], ['装置运行台账', null, null, null, null], '整行标题横幅不得被铺满');
    assert.deepEqual(rows[1], ['时间', '反应区', '反应区', '精馏区', '精馏区'], '父表头合并应展开并保留原列号');
    assert.deepEqual(rows[2], ['时间', '温度(℃)', '压力(MPa)', '塔顶温度(℃)', '回流比'], '垂直合并表头应向下展开');
    assert.equal(rows[3][1], 180.5);
    assert.equal(rows[3][2], null, '数据区合并单元格绝不得被填充污染');
    assert.equal(locateHeaderRow(rows), 2, '展开后应选中唯一列名最多的子表头行');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPT-06 方言统一：, / ; / \\t 预览与流式解析一致且引号内分隔符不干扰嗅探', async () => {
  const dir = makeTmpDir();
  try {
    const cases = [
      {
        name: 'comma.csv',
        delimiter: ',',
        content: [
          '时间戳,产量,备注',
          '2026-12-01 08:00:00,"1,250.5","a;b;c;d"',
          '2026-12-01 09:00:00,"1,300.0","x;y;z"',
        ].join('\r\n'),
        expected: [
          ['时间戳', '产量', '备注'],
          ['2026-12-01 08:00:00', '1,250.5', 'a;b;c;d'],
          ['2026-12-01 09:00:00', '1,300.0', 'x;y;z'],
        ],
      },
      {
        name: 'semicolon.csv',
        delimiter: ';',
        content: [
          '时间戳;温度;压力',
          '2026-12-01 08:00:00;"12,5";"1,25"',
          '2026-12-01 09:00:00;"13,0";"1,30"',
        ].join('\r\n'),
        expected: [
          ['时间戳', '温度', '压力'],
          ['2026-12-01 08:00:00', '12,5', '1,25'],
          ['2026-12-01 09:00:00', '13,0', '1,30'],
        ],
      },
      {
        name: 'tab.csv',
        delimiter: '\t',
        content: [
          '时间戳\t流量\t备注',
          '2026-12-01 08:00:00\t120.5\t"a,b,c"',
          '2026-12-01 09:00:00\t125.0\t"d,e,f"',
        ].join('\r\n'),
        expected: [
          ['时间戳', '流量', '备注'],
          ['2026-12-01 08:00:00', '120.5', 'a,b,c'],
          ['2026-12-01 09:00:00', '125.0', 'd,e,f'],
        ],
      },
    ];

    for (const c of cases) {
      const fp = path.join(dir, c.name);
      fs.writeFileSync(fp, c.content + '\r\n', 'utf8');
      assert.equal(detectCsvDelimiter(c.content), c.delimiter, `${c.name} 分隔符嗅探错误`);
      const preview = await csvFileAdapter.parseLocalFile(fp);
      const parsedText = parseCsvText(c.content);
      const freeRows = parseDelimitedText(c.content);
      const streamAuto = await collectStreamRows(fp, 'utf8');
      const streamExplicit = await collectStreamRows(fp, 'utf8', preview.delimiter);
      const recipe = sniffTimeSeriesRecipe(preview.rows, preview.headerRowIndex, { delimiter: preview.delimiter });

      assert.equal(preview.delimiter, c.delimiter);
      assert.equal(recipe.delimiter, c.delimiter);
      assert.deepEqual(preview.rows, c.expected, `${c.name} 适配器预览解析不一致`);
      assert.deepEqual(parsedText.rows, c.expected, `${c.name} parseCsvText 不一致`);
      assert.deepEqual(freeRows, c.expected, `${c.name} 自由表解析不一致`);
      assert.deepEqual(streamAuto, c.expected, `${c.name} 流式自动嗅探不一致`);
      assert.deepEqual(streamExplicit, c.expected, `${c.name} 流式指定分隔符不一致`);
    }

    assert.deepEqual(parseCsvLine('a;"b;c";d', ';'), ['a', 'b;c', 'd']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPT-06 / OPT-20 数字解析："1,250.5" 正确、12,5 绝不静默变 125、% 保留量纲语义不静默剥离', async () => {
  assert.equal(parseStrictFiniteNumber('1,250.5'), 1250.5);
  assert.equal(parseStrictFiniteNumber('1,234,567'), 1234567);
  assert.equal(parseStrictFiniteNumber('-2,500.25'), -2500.25);

  assert.equal(parseStrictFiniteNumber('12,5'), null, '逗号小数 12,5 不得静默变成 125');
  assert.equal(parseStrictFiniteNumber('12,50'), null);
  assert.equal(parseStrictFiniteNumber('0,125'), null);
  assert.equal(parseStrictFiniteNumber('12,3456'), null);
  assert.equal(parseNumericDetail('12,5').format, 'decimal_comma_ambiguous');

  assert.equal(parseStrictFiniteNumber('99.8%'), null, '带 % 字符串不得静默剥离量纲变成裸数值');
  const pct = parseNumericDetail('99.8%');
  assert.equal(pct.format, 'percent');
  assert.equal(pct.unitHint, '%');
  assert.equal(pct.percentNumericValue, 99.8);

  const dir = makeTmpDir();
  const db = makeSummaryDb();
  try {
    const csv = path.join(dir, 'summary-dialect.csv');
    fs.writeFileSync(csv, [
      '批号;产量;欧式小数测试;纯度',
      'B1;"1,250.5";"12,5";99.8%',
      'B2;"1,350.5";"13,5";98.6%',
    ].join('\n'), 'utf8');

    const profile = await profileSummaryTable({ filePath: csv });
    const outCol = profile.columns.find(c => c.header === '产量');
    const commaCol = profile.columns.find(c => c.header === '欧式小数测试');
    const purityCol = profile.columns.find(c => c.header === '纯度');

    assert.equal(outCol.dataType, 'number');
    assert.equal(outCol.mean, 1300.5, '千分位 "1,250.5" 与 "1,350.5" 应准确统计均值');
    assert.equal(commaCol.mean, null, '12,5 不得被当作 125 计入数值均值');
    assert.notEqual(commaCol.dataType, 'number');
    assert.equal(purityCol.unitGuess, '%', '值含 % 时应保留 % 量纲提示');
    assert.ok(profile.qualityWarnings.some(w => w.includes('百分号')), '应提示保留 % 量纲语义');
    assert.ok(profile.qualityWarnings.some(w => w.includes('逗号小数')), '应提示保留逗号小数原文本');

    const imp = await importSummaryTable({
      filePath: csv,
      headerRowIndex: profile.headerRowIndex,
      columns: [
        { index: 1, header: '产量', zone: 'input' },
        { index: 2, header: '欧式小数测试', zone: 'input' },
        { index: 3, header: '纯度', zone: 'outcome' },
      ],
    }, { id: 1, username: 'tester' }, { db });
    const row0 = db.prepare('SELECT inputs_json, outcomes_json FROM summary_table_import_rows WHERE batch_id = ? ORDER BY row_index LIMIT 1').get(imp.batchId);
    const inputs = JSON.parse(row0.inputs_json);
    const outcomes = JSON.parse(row0.outcomes_json);
    assert.equal(inputs['产量'], 1250.5);
    assert.equal(inputs['欧式小数测试'], '12,5', '12,5 入库必须保持原文本而非 125');
    assert.equal(outcomes['纯度'], '99.8%', '99.8% 入库必须保留 % 量纲而非静默剥离成 99.8');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPT-23 空列保索引：中间空列不得导致分诊后续列数值占比统计错位', async () => {
  const dir = makeTmpDir();
  const db = makeSummaryDb();
  try {
    const csv = path.join(dir, 'empty-middle-col.csv');
    const lines = ['timestamp,,TI_101,PI_102'];
    for (let i = 0; i < 12; i++) {
      lines.push(`2026-12-01 10:${String(i).padStart(2, '0')}:00,,${180 + i},${1.2 + i * 0.01}`);
    }
    fs.writeFileSync(csv, lines.join('\n'), 'utf8');

    const tri = await triageDroppedFile({ filePath: csv }, { db });
    assert.equal(tri.category, 'timeseries_historian', '中间空列后有两个数值位号列时应准确分诊为 timeseries_historian');
    assert.equal(tri.suggestedAction, 'historian_pipeline');
    assert.deepEqual(tri.previewHeaders, ['timestamp', 'TI_101', 'PI_102']);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPT-09 .xls 魔数嗅探：纯文本伪 .xls 可受控识别并提示确认；真二进制 BIFF8 / HTML .xls 友好提示不崩溃', async () => {
  assert.equal(sniffXlsBufferKind(Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0x00])), 'biff8_ole2');
  assert.equal(sniffXlsBufferKind(Buffer.from([0x50, 0x4B, 0x03, 0x04, 0x14, 0x00])), 'zip_ooxml');
  assert.equal(sniffXlsBufferKind(Buffer.from('<html><table><tr><td>1</td></tr></table></html>', 'utf8')), 'html_or_xml');
  assert.equal(sniffXlsBufferKind(Buffer.from('timestamp\tTI_101\tPI_102\n2026-12-01 08:00:00\t180\t1.2\n', 'utf8')), 'plain_text');

  const dir = makeTmpDir();
  const db = makeSummaryDb();
  try {
    // 1. 纯文本伪 .xls（TSV 改后缀）
    const pseudoTsvXls = path.join(dir, 'dcs-export.xls');
    fs.writeFileSync(pseudoTsvXls, [
      '批号\t反应温度(℃)\t收率(%)',
      'B01\t180\t92.5',
      'B02\t185\t94.0',
    ].join('\r\n'), 'utf8');
    const triPseudo = await triageDroppedFile({ filePath: pseudoTsvXls }, { db });
    assert.equal(triPseudo.category, 'summary_table');
    assert.equal(triPseudo.formatHint, 'pseudo_text_xls');
    assert.equal(triPseudo.detectedDelimiter, '\t');
    assert.equal(triPseudo.requiresFormatConfirmation, true);
    assert.match(triPseudo.reason, /纯文本伪 \.xls/);
    const profilePseudo = await profileSummaryTable({ filePath: pseudoTsvXls });
    assert.equal(profilePseudo.formatHint, 'pseudo_text_xls');
    assert.equal(profilePseudo.detectedDelimiter, '\t');
    assert.equal(profilePseudo.dataRowCount, 2);
    assert.equal(profilePseudo.columns[1].mean, 182.5);

    // 2. 真二进制 BIFF8 .xls
    const realBiff8 = path.join(dir, 'legacy-biff8.xls');
    fs.writeFileSync(realBiff8, Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0x00, 0x00, 0x00, 0x00]));
    const triBiff8 = await triageDroppedFile({ filePath: realBiff8 }, { db });
    assert.equal(triBiff8.category, 'unknown');
    assert.equal(triBiff8.formatHint, 'biff8_xls');
    assert.equal(triBiff8.suggestedAction, 'manual_pick');
    assert.match(triBiff8.reason, /另存为 \.xlsx（改扩展名不等于转换）/);
    await assert.rejects(
      () => safeXlsxIngestionService.parseFile(realBiff8),
      err => err.errorCode === 'XLSX_EXTENSION_FORBIDDEN',
    );

    // 3. HTML 伪装 .xls（不引入 HTML 解析器，友好提示）
    const htmlXls = path.join(dir, 'html-fake.xls');
    fs.writeFileSync(htmlXls, '<html><body><table><tr><td>A</td><td>1</td></tr></table></body></html>', 'utf8');
    const triHtml = await triageDroppedFile({ filePath: htmlXls }, { db });
    assert.equal(triHtml.category, 'unknown');
    assert.equal(triHtml.formatHint, 'html_xml_xls');
    assert.match(triHtml.reason, /另存为 \.xlsx/);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
