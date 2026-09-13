'use strict';

/*
 * V6.7 J19 · 交接模板在真实客户文件上的可用性门（TC67-J19-HANDOVER-TEMPLATE-USABILITY）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 首客验收：按产品自己的「下载数据模板包」导出模板 05，照填表说明填好四个生产周期，
 * 再从「三步导入」送回去——**连续撞上两堵与真因无关的墙**：
 *   ① 「模板表头存在重复列或列数异常」：因为客户把登记行最后一格（数据覆盖止）填了，
 *      Excel 用域从 7 列变 8 列，表头行多出一个空单元格。客户的表头一个字都没动。
 *   ② 「文件超过受控读取上限，禁止以截断内容形成批次事实」：因为 `truncated` 的判据是
 *      「声明范围行数 > 解析出的非空行数」，而 `blankrows:false` 会丢掉空行——
 *      **产品自己发出的模板末尾就带一行空行**，于是一份 9 行的表被判成"超限"。
 *
 * 两处都不是"用户填错"，是判据把正常的 Excel 行为当成了异常。Excel 里到处是空行与空列
 * （分节、留白、手滑回车、点一下右边的格子），把它们当成结构错误等于把正常文件判死。
 *
 * 顺带修掉模板自身的一个缺口：模板 05 的表头只有 7 列，而登记行第 7 格正好是
 * 「数据覆盖止：」这个**标签本身**——这个必填登记项在模板里根本没有可填的单元格。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 模板里每一个登记标签都有对应的值格（客户填得下）；
 * ② 用产品自己的模板 + 按填表说明填写 = 可提交（这是唯一的验收口径）；
 * ③ 空行不是截断；④ 但真超限必须继续被判为截断（不许把判据整死）；
 * ⑤ 尾部空列可容忍；⑥ 但真重复列必须继续被拒。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const Module = require('module');
const XLSX = require('xlsx');

const root = path.resolve(__dirname, '..');

const _origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => root } };
  }
  return _origLoad.apply(this, arguments);
};

const {
  HandoverBatchIngestionService,
} = require(path.join(root, 'dist', 'services', 'handover-batch-ingestion-service'));
const {
  HANDOVER_TEMPLATE_DEFINITIONS,
  handoverTemplateService,
} = require(path.join(root, 'dist', 'services', 'handover-template-service'));
const { excelFileAdapter } = require(path.join(root, 'dist', 'services', 'file-adapters', 'excel-adapter'));

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j19-'));
const CYCLE = ['FCC-1', 1, '劣质原料', '2026-06-16 00:00', '2026-06-20 23:00', '', ''];
let passed = 0;
const ok = () => { passed += 1; };

function database() {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE process_defs (process_code TEXT PRIMARY KEY);
    INSERT INTO process_defs(process_code) VALUES ('fcc');
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT NOT NULL,
      file_sha256 TEXT NOT NULL UNIQUE, row_count INTEGER NOT NULL DEFAULT 0,
      time_from TEXT, time_to TEXT, status TEXT NOT NULL DEFAULT 'imported', imported_by TEXT,
      imported_at TEXT NOT NULL DEFAULT (datetime('now')), template_id INTEGER, template_name TEXT,
      process_code TEXT, source_declared_by TEXT, source_declared_at TEXT);
    CREATE TABLE production_batches (
      id TEXT PRIMARY KEY, process_code TEXT NOT NULL, batch_type TEXT NOT NULL,
      batch_no TEXT NOT NULL UNIQUE, parent_batch_id TEXT, start_time TEXT, end_time TEXT,
      status TEXT NOT NULL, product_code TEXT, source_system TEXT, source_record_id TEXT,
      data_quality_grade TEXT, locked_at TEXT, locked_by TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE batch_process_windows (
      id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, process_code TEXT NOT NULL,
      equipment_node_id TEXT, window_start TEXT NOT NULL, window_end TEXT NOT NULL,
      window_type TEXT NOT NULL, steady_state_window_id INTEGER, confidence REAL,
      alignment_method TEXT, created_at TEXT NOT NULL,
      FOREIGN KEY(batch_id) REFERENCES production_batches(id));
    CREATE TABLE data_lineage_records (
      id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, field_code TEXT,
      value_kind TEXT NOT NULL, acquisition_source TEXT NOT NULL, verification_status TEXT NOT NULL,
      quality_grade TEXT NOT NULL, source_system TEXT, source_tag TEXT, source_record_id TEXT,
      source_file_sha256 TEXT, source_locator TEXT, import_batch_id INTEGER,
      source_declared_by TEXT, source_declared_at TEXT, verified_by TEXT, verified_at TEXT,
      verification_note TEXT, original_value_json TEXT, current_value_json TEXT, unit TEXT,
      timestamp TEXT, quality_code TEXT, batch_id TEXT, version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL);
  `);
  return db;
}

const cycleDefinition = () => {
  const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(item => item.id === 'operation-cycles');
  assert(definition, '缺少模板 05 定义');
  return definition;
};

/** 产品自己发出的那份模板（不是门里手搓的表头）。 */
function exportedTemplate() {
  return handoverTemplateService.createWorkbook(cycleDefinition(), []);
}

function saveAs(book, fileName) {
  const target = path.join(tempDir, fileName);
  XLSX.writeFile(book, target);
  return target;
}

function put(sheet, addr, value) {
  sheet[addr] = { t: typeof value === 'number' ? 'n' : 's', v: value };
}

function growRange(sheet, lastRow, lastCol) {
  const range = XLSX.utils.decode_range(sheet['!ref']);
  range.e.r = Math.max(range.e.r, lastRow);
  range.e.c = Math.max(range.e.c, lastCol);
  sheet['!ref'] = XLSX.utils.encode_range(range);
}

/** 按填表说明填：登记行填满、保留示例行、从第 6 行起写数据。 */
function filledTemplate(fileName, rows) {
  const book = exportedTemplate();
  const sheet = book.Sheets['填报数据'];
  put(sheet, 'B2', '王工'); put(sheet, 'D2', '2026-06-21');
  put(sheet, 'F2', '2026-06-01'); put(sheet, 'H2', '2026-06-20');
  rows.forEach((row, index) => row.forEach((cell, col) => {
    if (cell === '' || cell === null || cell === undefined) return;
    put(sheet, String.fromCharCode(65 + col) + String(6 + index), cell);
  }));
  growRange(sheet, 5 + rows.length, 7);
  return saveAs(book, fileName);
}

const previewInput = (filePath) => ({
  filePath, processCode: 'fcc', sourceSystem: 'field_manual',
  sourceDeclaredAt: '2026-06-21T01:02:03.000Z', operatorName: '李工',
});

async function main() {
  // ── ① 登记行的每个标签都要有值格 ────────────────────────────────────────
  const blank = exportedTemplate();
  const blankSheet = blank.Sheets['填报数据'];
  const declaration = XLSX.utils.sheet_to_json(blankSheet, { header: 1, raw: false, defval: '' })[1];
  const labels = declaration.filter(cell => String(cell).trim().endsWith('：'));
  assert(labels.length >= 4, `登记行标签只解析出 ${labels.length} 个（应 >=4），本段会变成恒真断言`);
  for (const label of labels) {
    const index = declaration.indexOf(label);
    assert(index + 1 < declaration.length,
      `登记项「${label}」在模板里没有可填的单元格——客户填到表外就会触发列数异常`);
  }
  ok();

  // ── ② 产品模板 + 按说明填写 = 可提交 ───────────────────────────────────
  {
    const file = filledTemplate('05-filled.xlsx', [CYCLE]);
    const db = database();
    const service = new HandoverBatchIngestionService(db, { write() {} });
    let preview = null;
    let thrown = null;
    try { preview = await service.preview(previewInput(file)); } catch (error) { thrown = error; }
    assert(!thrown,
      `按填表说明填好的产品模板被直接拒收：${thrown && (thrown.errorCode || '')} ${thrown && thrown.message}`);
    assert.strictEqual(preview.templateId, 'operation-cycles');
    assert.deepStrictEqual(preview.issues, [],
      `按填表说明填好的模板不应有任何阻断：${JSON.stringify(preview.issues)}`);
    assert.strictEqual(preview.canCommit, true, '产品自己发出的模板填好后必须可提交');
    assert.deepStrictEqual(preview.skippedExampleRows, [5], '示例行必须被跳过而不是当成生产事实');
    db.close();
  }
  ok();

  // ── ③ 空行不是截断 ────────────────────────────────────────────────────
  {
    const book = exportedTemplate();
    const sheet = book.Sheets['填报数据'];
    put(sheet, 'B2', '王工');
    [CYCLE].forEach(row => row.forEach((cell, col) => {
      if (cell !== '') put(sheet, String.fromCharCode(65 + col) + '6', cell);
    }));
    // 第 7 行留空，第 8 行继续写——真实表格里最常见的"分节空行"
    ['FCC-1', 2, '低苛刻度', '2026-06-21 00:00', '2026-06-25 23:00', '', ''].forEach((cell, col) => {
      if (cell !== '') put(sheet, String.fromCharCode(65 + col) + '8', cell);
    });
    growRange(sheet, 8, 7);
    const file = saveAs(book, '05-blankrow.xlsx');
    const parsed = await excelFileAdapter.parseLocalFile(file, { maxRows: 20000 });
    assert.strictEqual(parsed.truncated, false,
      '文件里的空行被当成了截断——一份十行的表会被判「超过受控读取上限」');
    const db = database();
    const preview = await new HandoverBatchIngestionService(db, { write() {} }).preview(previewInput(file));
    assert(!preview.issues.some(issue => issue.code === 'FACT_FILE_TRUNCATED'),
      '含空行的模板不得报 FACT_FILE_TRUNCATED');
    assert.strictEqual(preview.canCommit, true, '含空行的模板必须仍可提交');
    assert.strictEqual(preview.rows.length, 2, '空行前后的两行数据都要被解析出来');
    db.close();
  }
  ok();

  // ── ④ 真超限必须继续被判为截断（不许把判据整死）───────────────────────
  {
    const rows = [];
    for (let i = 0; i < 40; i++) {
      rows.push(['FCC-1', i + 1, '低苛刻度',
        `2026-07-${String((i % 27) + 1).padStart(2, '0')} 00:00`,
        `2026-07-${String((i % 27) + 1).padStart(2, '0')} 12:00`, '', '']);
    }
    const file = filledTemplate('05-many.xlsx', rows);
    const parsed = await excelFileAdapter.parseLocalFile(file, { maxRows: 10 });
    assert.strictEqual(parsed.truncated, true,
      '声明范围确实超过读取上限时必须判为截断，否则会拿半份文件形成生产事实');
  }
  ok();

  // ── ⑤ 尾部空列可容忍 ──────────────────────────────────────────────────
  {
    const book = exportedTemplate();
    const sheet = book.Sheets['填报数据'];
    put(sheet, 'B2', '王工');
    CYCLE.forEach((cell, col) => { if (cell !== '') put(sheet, String.fromCharCode(65 + col) + '6', cell); });
    put(sheet, 'J3', '');           // 用户在表右边点了一下：用域被撑到第 10 列
    growRange(sheet, 6, 9);
    const file = saveAs(book, '05-widerange.xlsx');
    const db = database();
    let preview = null;
    let thrown = null;
    try {
      preview = await new HandoverBatchIngestionService(db, { write() {} }).preview(previewInput(file));
    } catch (error) { thrown = error; }
    assert(!thrown,
      `表头右侧多出空列就整份拒收：${thrown && (thrown.errorCode || '')} ${thrown && thrown.message}`);
    assert.strictEqual(preview.canCommit, true,
      '表头右侧的空列不是业务列，不得因此整份拒收');
    db.close();
  }
  ok();

  // ── ⑥ 表头**中间**的空列必须继续被拒 ──────────────────────────────────
  // 这是"容忍空列"最容易被做过头的地方：右侧的空列是 Excel 用域的尾巴，
  // 中间插进来的空列却是真正的结构错位——数据列会整体右移，按列名取值全部取错。
  {
    const headers = cycleDefinition().headers;
    const book = exportedTemplate();
    const sheet = book.Sheets['填报数据'];
    put(sheet, 'B2', '王工');
    // 在「周期类型」和「开始时间」之间插入一个空列：表头集合不变（签名仍命中模板），
    // 但真实列数多了一列，且数据整体右移。
    headers.forEach((header, col) => {
      const target = col < 3 ? col : col + 1;
      put(sheet, String.fromCharCode(65 + target) + '4', header);
    });
    put(sheet, 'D4', '');
    CYCLE.forEach((cell, col) => {
      if (cell === '') return;
      put(sheet, String.fromCharCode(65 + (col < 3 ? col : col + 1)) + '6', cell);
    });
    growRange(sheet, 6, 7);
    const file = saveAs(book, '05-midblankcol.xlsx');
    const db = database();
    let code = null;
    try {
      await new HandoverBatchIngestionService(db, { write() {} }).preview(previewInput(file));
    } catch (error) { code = error.errorCode || error.message; }
    assert.strictEqual(code, 'FACT_HEADER_INVALID',
      `表头中间的空列必须继续被拒（实得 ${code}）——容忍尾部空列不等于不看表头`);
    db.close();
  }
  ok();

  console.log(`v67-j19-handover-template-usability: ${passed}/6 passed`);
}

main().then(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(0);
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(1);
});
