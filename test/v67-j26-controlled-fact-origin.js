'use strict';

/*
 * V6.7 J26 · 受控事实的血缘来源门（TC67-J26-CONTROLLED-FACT-ORIGIN）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 首客验收：模板 05 导入成功（回执 #7，新增 4 条），回库一看——
 * 4 个生产批次、4 个生产周期窗的 `data_origin` 全是列默认值 `LEGACY_EXISTING`，
 * 即"来源不明的历史遗留"。而回执本身是 `IMPORTED`。
 *
 * 与 J14 是同一个缺陷的第二个面：列建好了、渲染层按它打角标、枚举里也有中文名，
 * **就是没有写入方写过它**。受控事实尤其讽刺：这批数据经过模板识别、表头签名、
 * 示例行剔除、计划哈希、幂等回执的完整受控链，是证据最充分的一类，
 * 却被标成证据最少的那一类。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 生产批次 / 生产周期窗 / 原料批的来源必须**从所属回执继承**；
 * ② 是继承不是抄常量：回执的来源变了，新落的事实必须跟着变
 *    （K12、J14 都栽在"两侧各写一份字面量、迟早分家"上）；
 * ③ 老库缺列时导入照常成功——血缘缺失不得让业务写入失败；
 * ④ 落库值必须在渲染层已登记的枚举域内，否则界面上是裸英文码。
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

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j26-'));
let passed = 0;
const ok = () => { passed += 1; };

const ORIGIN_COLUMN = ', data_origin TEXT NOT NULL DEFAULT \'LEGACY_EXISTING\'';

function database(withOrigin) {
  const origin = withOrigin ? ORIGIN_COLUMN : '';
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
      process_code TEXT, source_declared_by TEXT, source_declared_at TEXT${origin});
    CREATE TABLE material_lots (
      id TEXT PRIMARY KEY, material_code TEXT NOT NULL, material_name TEXT NOT NULL,
      supplier_id TEXT, supplier_lot_no TEXT, received_at TEXT, quantity REAL,
      quantity_unit TEXT, storage_location TEXT, source_system TEXT,
      source_record_id TEXT, quality_grade TEXT, created_at TEXT NOT NULL${origin});
    CREATE TABLE production_batches (
      id TEXT PRIMARY KEY, process_code TEXT NOT NULL, batch_type TEXT NOT NULL,
      batch_no TEXT NOT NULL UNIQUE, parent_batch_id TEXT, start_time TEXT, end_time TEXT,
      status TEXT NOT NULL, product_code TEXT, source_system TEXT, source_record_id TEXT,
      data_quality_grade TEXT, locked_at TEXT, locked_by TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL${origin});
    CREATE TABLE batch_material_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL, material_lot_id TEXT NOT NULL,
      relation_type TEXT NOT NULL, quantity REAL, unit TEXT, ratio REAL, source_type TEXT,
      created_at TEXT NOT NULL);
    CREATE TABLE batch_process_windows (
      id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, process_code TEXT NOT NULL,
      equipment_node_id TEXT, window_start TEXT NOT NULL, window_end TEXT NOT NULL,
      window_type TEXT NOT NULL, steady_state_window_id INTEGER, confidence REAL,
      alignment_method TEXT, created_at TEXT NOT NULL${origin},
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

function templateFile(templateId, fileName, rows) {
  const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(item => item.id === templateId);
  assert(definition, `缺少模板 ${templateId}`);
  const book = handoverTemplateService.createWorkbook(definition, []);
  const sheet = book.Sheets['填报数据'];
  const put = (addr, value) => { sheet[addr] = { t: typeof value === 'number' ? 'n' : 's', v: value }; };
  put('B2', '王工');
  rows.forEach((row, index) => row.forEach((cell, col) => {
    if (cell === '' || cell === null || cell === undefined) return;
    put(String.fromCharCode(65 + col) + String(6 + index), cell);
  }));
  const range = XLSX.utils.decode_range(sheet['!ref']);
  range.e.r = Math.max(range.e.r, 5 + rows.length);
  sheet['!ref'] = XLSX.utils.encode_range(range);
  const target = path.join(tempDir, fileName);
  XLSX.writeFile(book, target);
  return target;
}

const inputFor = (filePath) => ({
  filePath, processCode: 'fcc', sourceSystem: 'field_manual',
  sourceDeclaredAt: '2026-06-21T01:02:03.000Z', operatorName: '李工',
});

async function commit(service, filePath) {
  const preview = await service.preview(inputFor(filePath));
  assert.strictEqual(preview.canCommit, true, `文件 ${path.basename(filePath)} 不可提交：${JSON.stringify(preview.issues)}`);
  return service.commit({
    ...inputFor(filePath),
    expectedSha256: preview.fileSha256,
    expectedPlanHash: preview.planHash,
    acceptedRows: preview.acceptedRows,
  });
}

async function main() {
  // ── ① 生产批次 / 生产周期窗必须继承回执来源 ──────────────────────────────
  const db = database(true);
  const service = new HandoverBatchIngestionService(db, { write() {} });
  const cycleFile = templateFile('operation-cycles', '05-a.xlsx', [
    ['FCC-1', 1, '劣质原料', '2026-06-16 00:00', '2026-06-20 23:00', '', ''],
  ]);
  await commit(service, cycleFile);
  const receipt = db.prepare('SELECT batch_id, data_origin FROM historian_import_batches ORDER BY batch_id DESC').get();
  assert(receipt, '导入必须留下回执');
  assert.notStrictEqual(receipt.data_origin, 'LEGACY_EXISTING',
    '回执本身的来源就没写对，J14 的修复被回退了');
  const batch = db.prepare('SELECT * FROM production_batches').get();
  const window = db.prepare('SELECT * FROM batch_process_windows').get();
  assert.strictEqual(batch.data_origin, receipt.data_origin,
    `生产批次的来源是「${batch.data_origin}」而回执是「${receipt.data_origin}」——受控事实被标成来源不明`);
  assert.strictEqual(window.data_origin, receipt.data_origin,
    `生产周期窗的来源是「${window.data_origin}」而回执是「${receipt.data_origin}」`);
  db.close();
  ok();

  // ── ② 是继承不是抄常量 ──────────────────────────────────────────────────
  // 判别方法：**只给事实表建 `data_origin` 列，回执表不建**。
  // 真·继承的实现会因为子查询取不到值而落回列默认 `LEGACY_EXISTING`；
  // 而"在 INSERT 里抄一个 IMPORTED 字面量"的实现会照写 IMPORTED——一眼分得开。
  // 这正是 K12 与 J14 栽过的那种"同一事实两侧各写一份、迟早分家"。
  {
    const splitDb = database(true);
    splitDb.exec('DROP TABLE historian_import_batches');
    splitDb.exec(`CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT NOT NULL,
      file_sha256 TEXT NOT NULL UNIQUE, row_count INTEGER NOT NULL DEFAULT 0,
      time_from TEXT, time_to TEXT, status TEXT NOT NULL DEFAULT 'imported', imported_by TEXT,
      imported_at TEXT NOT NULL DEFAULT (datetime('now')), template_id INTEGER, template_name TEXT,
      process_code TEXT, source_declared_by TEXT, source_declared_at TEXT)`);
    const splitService = new HandoverBatchIngestionService(splitDb, { write() {} });
    const file = templateFile('operation-cycles', '05-b.xlsx', [
      ['FCC-2', 7, '高苛刻度', '2026-07-01 00:00', '2026-07-05 23:00', '', ''],
    ]);
    await commit(splitService, file);
    const row = splitDb.prepare('SELECT * FROM production_batches').get();
    assert.strictEqual(row.data_origin, 'LEGACY_EXISTING',
      `回执没有来源可继承，事实却写成了「${row.data_origin}」——说明写的是字面量常量，不是继承`);
    splitDb.close();
  }
  ok();

  // ── ③ 老库缺列时导入照常成功 ────────────────────────────────────────────
  {
    const legacyDb = database(false);
    const legacyService = new HandoverBatchIngestionService(legacyDb, { write() {} });
    const file = templateFile('operation-cycles', '05-legacy.xlsx', [
      ['FCC-1', 1, '劣质原料', '2026-06-16 00:00', '2026-06-20 23:00', '', ''],
    ]);
    const result = await commit(legacyService, file);
    assert.strictEqual(result.created, 1, '老库（无 data_origin 列）必须照常导入成功');
    assert.strictEqual(legacyDb.prepare('SELECT COUNT(*) n FROM batch_process_windows').get().n, 1);
    legacyDb.close();
  }
  ok();

  // ── ④ 模板 02 的原料批同样继承 ──────────────────────────────────────────
  {
    const lotDb = database(true);
    const lotService = new HandoverBatchIngestionService(lotDb, { write() {} });
    const file = templateFile('material-lots', '02-a.xlsx', [
      ['RM-2026-001', '减压蜡油 VGO', 'SUP-01', '2026-06-01', 1200.5, 't', 'T-201', 'QC-01', ''],
    ]);
    await commit(lotService, file);
    const lotReceipt = lotDb.prepare('SELECT data_origin FROM historian_import_batches').get();
    const lot = lotDb.prepare('SELECT * FROM material_lots').get();
    assert(lot, '模板 02 必须落原料批');
    assert.strictEqual(lot.data_origin, lotReceipt.data_origin,
      `原料批的来源是「${lot.data_origin}」而回执是「${lotReceipt.data_origin}」`);
    lotDb.close();
  }
  ok();

  // ── ⑤ 落库值必须在渲染层登记的枚举域内 ──────────────────────────────────
  {
    const labels = fs.readFileSync(path.join(root, 'src', 'renderer', 'human-labels.js'), 'utf8');
    const block = /dataOrigin:\s*\{([\s\S]*?)\}/.exec(labels);
    assert(block, 'human-labels.js 必须登记 dataOrigin 枚举');
    const checkDb = database(true);
    const checkService = new HandoverBatchIngestionService(checkDb, { write() {} });
    const file = templateFile('operation-cycles', '05-c.xlsx', [
      ['FCC-3', 9, '低苛刻度', '2026-08-01 00:00', '2026-08-05 23:00', '', ''],
    ]);
    await commit(checkService, file);
    const value = checkDb.prepare('SELECT data_origin FROM production_batches').get().data_origin;
    const re = new RegExp(`${value}\\s*:\\s*['"][^'"]*[\\u4e00-\\u9fff][^'"]*['"]`);
    assert(re.test(block[1]), `落库的来源「${value}」没有中文名，界面上会是裸英文码`);
    checkDb.close();
  }
  ok();

  console.log(`v67-j26-controlled-fact-origin: ${passed}/5 passed`);
}

main().then(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(0);
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(1);
});
