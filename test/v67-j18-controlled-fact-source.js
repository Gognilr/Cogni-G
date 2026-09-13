'use strict';

/*
 * V6.7 J18 · 受控事实导入的「来源系统」可用性门（TC67-J18-FACT-SOURCE-SYSTEM）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 首客验收真机实测：在「三步导入」里选中填好的模板 05（生产周期），文件刚被识别就报
 *   「sourceSystem 必须是 1～128 位受控业务系统编码，不能填写 URL、IP、localhost 或共享路径」
 * 根因是两侧口径分家：渲染层的四个来源选项是**纯中文**（'现场人工整理' 等）且
 * label 与 value 同一个串直送服务端，而服务端
 * `handover-batch-ingestion-service` 的 `IDENTIFIER` 只收 ASCII。
 * ⇒ **下拉里选哪一个都必然被拒**，模板 02/05/06 三张受控事实表在真机上一张也导不进去。
 *
 * 为什么这条这么要紧：模板 05 是全仓库**唯一**能写
 * `batch_process_windows.window_type='production_cycle'` 的生产写入点（另一处是合成语料，
 * 它直接 INSERT，从不走这条通道）。这条链不通，下游四件事全部静默恒空：
 * 稳态窗→生产批次归属（恒 NO_MATCH）、化验时滞配对（恒 PRODUCTION_BATCH_SCOPE_REQUIRED）、
 * 导入流水线第六步「批次组装」（恒未开始）、批次质量摘要与 ML 就绪度的窗证据。
 *
 * 为什么既有的 `v61-b2-handover-fact-ingestion` 没抓到：它自己造了一个合法编码
 * `sourceSystem: 'PILOT_HANDOVER'` 去调服务，**从不消费界面上真正能选到的那几个取值**——
 * 守的是实现（服务端能接受某个编码），不是能力（用户在界面上选得到的来源都能导进去）。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 渲染层 UI 上能选到的每一个来源取值，服务端**都**必须接受（逐个真调 preview）；
 * ② 放宽服务端校验不是修法：非法来源（中文串 / URL / UNC 路径）必须继续被拒；
 * ③ 受控事实真的落成"能被稳态窗归属"的 `production_cycle` 窗，而不只是"没报错"；
 * ④ 每个来源取值都有人语中文名，不许裸英文码上屏（J4 同型）。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const Module = require('module');
const XLSX = require('xlsx');

const root = path.resolve(__dirname, '..');

// 与 J14 门同一口径：本门测的是纯解析/写库逻辑，不需要真 Electron 运行时。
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

const panelPath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js');
const labelsPath = path.join(root, 'src', 'renderer', 'human-labels.js');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j18-'));

let passed = 0;
const ok = () => { passed += 1; };

// ── ① 界面上真正能选到的来源取值（从渲染层源码取，不在门里另抄一份）────────────
function renderedSourceOptions() {
  const source = fs.readFileSync(panelPath, 'utf8');
  const match = /var\s+FACT_SOURCE_OPTIONS\s*=\s*\[([\s\S]*?)\]\s*;/.exec(source);
  assert(match, '渲染层必须有 FACT_SOURCE_OPTIONS（受控事实来源下拉的唯一取值来源）');
  const values = [];
  const re = /(['"])((?:(?!\1)[\s\S])*)\1/g;
  let hit;
  while ((hit = re.exec(match[1])) !== null) values.push(hit[2]);
  return values;
}

const OPTIONS = renderedSourceOptions();
// 空集假绿防线：解析退化成 0/1 项时本门会变成恒真断言，必须当场红。
assert(OPTIONS.length >= 3,
  `只从渲染层解析出 ${OPTIONS.length} 个来源选项（应 >=3），本段会变成恒真断言`);
ok();

function database() {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE process_defs (process_code TEXT PRIMARY KEY);
    INSERT INTO process_defs(process_code) VALUES ('fcc');
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT NOT NULL, file_sha256 TEXT NOT NULL UNIQUE,
      row_count INTEGER NOT NULL DEFAULT 0, time_from TEXT, time_to TEXT,
      status TEXT NOT NULL DEFAULT 'imported', imported_by TEXT,
      imported_at TEXT NOT NULL DEFAULT (datetime('now')),
      template_id INTEGER, template_name TEXT, process_code TEXT,
      source_declared_by TEXT, source_declared_at TEXT);
    CREATE TABLE material_lots (
      id TEXT PRIMARY KEY, material_code TEXT NOT NULL, material_name TEXT NOT NULL,
      supplier_id TEXT, supplier_lot_no TEXT, received_at TEXT, quantity REAL,
      quantity_unit TEXT, storage_location TEXT, source_system TEXT,
      source_record_id TEXT, quality_grade TEXT, created_at TEXT NOT NULL);
    CREATE TABLE production_batches (
      id TEXT PRIMARY KEY, process_code TEXT NOT NULL, batch_type TEXT NOT NULL,
      batch_no TEXT NOT NULL UNIQUE, parent_batch_id TEXT, start_time TEXT, end_time TEXT,
      status TEXT NOT NULL, product_code TEXT, source_system TEXT, source_record_id TEXT,
      data_quality_grade TEXT, locked_at TEXT, locked_by TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(parent_batch_id) REFERENCES production_batches(id));
    CREATE TABLE batch_material_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL, material_lot_id TEXT NOT NULL,
      relation_type TEXT NOT NULL, quantity REAL, unit TEXT, ratio REAL, source_type TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(batch_id) REFERENCES production_batches(id),
      FOREIGN KEY(material_lot_id) REFERENCES material_lots(id));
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
      created_at TEXT NOT NULL,
      FOREIGN KEY(import_batch_id) REFERENCES historian_import_batches(batch_id),
      FOREIGN KEY(batch_id) REFERENCES production_batches(id));
  `);
  return db;
}

const auditSink = () => ({ write() { /* 本门不校验审计内容，另有 J14/B2 门看守 */ } });

/**
 * 用**产品自己发给客户的那份模板**建文件，而不是在门里手搓一张表头——
 * 手搓表头等于给门自己造一个"理想客户"，而真实客户手里只有导出的这一份。
 * 填报方式也按填表说明来：保留示例行，从第 6 行起写数据，并把登记行填满。
 */
function writeCycleTemplate(fileName, rows) {
  const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(item => item.id === 'operation-cycles');
  assert(definition, '缺少模板 05 定义');
  const book = handoverTemplateService.createWorkbook(definition, []);
  const sheet = book.Sheets['填报数据'];
  const put = (addr, value) => { sheet[addr] = { t: typeof value === 'number' ? 'n' : 's', v: value }; };
  // 登记行四项（含最后一格「数据覆盖止」的值，J19 之前它在模板里没有位置）
  put('B2', '王工'); put('D2', '2026-06-21'); put('F2', '2026-06-01'); put('H2', '2026-06-20');
  rows.forEach((row, index) => {
    row.forEach((cell, col) => {
      if (cell === '' || cell === null || cell === undefined) return;
      put(String.fromCharCode(65 + col) + String(6 + index), cell);
    });
  });
  const range = XLSX.utils.decode_range(sheet['!ref']);
  range.e.r = Math.max(range.e.r, 5 + rows.length);
  range.e.c = Math.max(range.e.c, 7);
  sheet['!ref'] = XLSX.utils.encode_range(range);
  const target = path.join(tempDir, fileName);
  XLSX.writeFile(book, target);
  return target;
}

async function main() {
  // ── ② 界面上能选到的每一个来源，服务端都必须接受 ───────────────────────────
  const accepted = [];
  for (let i = 0; i < OPTIONS.length; i++) {
    const option = OPTIONS[i];
    const db = database();
    const service = new HandoverBatchIngestionService(db, auditSink());
    const file = writeCycleTemplate(`05-cycle-${i}.xlsx`, [
      ['FCC-1', 1, '劣质原料', '2026-06-16 00:00', '2026-06-20 23:00', '', ''],
    ]);
    let preview = null;
    let failure = null;
    try {
      preview = await service.preview({
        filePath: file, processCode: 'fcc', sourceSystem: option,
        sourceDeclaredAt: '2026-06-21T01:02:03.000Z', operatorName: '李工',
      });
    } catch (error) {
      failure = error;
    }
    assert(!failure,
      `界面来源选项「${option}」被服务端拒绝：${failure && failure.errorCode} ${failure && failure.message}`);
    assert.strictEqual(preview.templateId, 'operation-cycles',
      `来源「${option}」下模板 05 未被识别`);
    assert.strictEqual(preview.canCommit, true, `来源「${option}」下模板 05 不可提交`);
    accepted.push({ option, db, service, file, preview });
  }
  ok();

  // ── ③ 放宽校验不是修法：非法来源必须继续被拒 ─────────────────────────────
  const illegal = ['现场人工整理', 'http://lims.local/export', '\\\\fileserver\\share', '10.1.2.3', ''];
  for (let i = 0; i < illegal.length; i++) {
    const bad = illegal[i];
    const db = database();
    const service = new HandoverBatchIngestionService(db, auditSink());
    const file = writeCycleTemplate(`05-bad-${i}.xlsx`, [
      ['FCC-1', 1, '劣质原料', '2026-06-16 00:00', '2026-06-20 23:00', '', ''],
    ]);
    let code = null;
    try {
      await service.preview({
        filePath: file, processCode: 'fcc', sourceSystem: bad,
        sourceDeclaredAt: '2026-06-21T01:02:03.000Z', operatorName: '李工',
      });
    } catch (error) { code = error.errorCode || error.message; }
    assert.strictEqual(code, 'FACT_SOURCE_SYSTEM_INVALID',
      `非法来源「${bad}」必须继续被拒（实得 ${code}）——放宽服务端校验不是 J18 的修法`);
    db.close();
  }
  ok();

  // ── ④ 真的落成"能被稳态窗归属"的生产周期窗 ──────────────────────────────
  const first = accepted[0];
  const commit = await first.service.commit({
    filePath: first.file, processCode: 'fcc', sourceSystem: first.option,
    sourceDeclaredAt: '2026-06-21T01:02:03.000Z', operatorName: '李工',
    expectedSha256: first.preview.fileSha256, expectedPlanHash: first.preview.planHash,
    acceptedRows: first.preview.acceptedRows,
  });
  assert.strictEqual(commit.created, 1, '模板 05 提交必须新建 1 条生产事实');
  const window = first.db.prepare(
    "SELECT * FROM batch_process_windows WHERE window_type='production_cycle'").get();
  assert(window, '提交后必须落 production_cycle 过程窗（稳态窗归属只认这一种窗）');
  assert.strictEqual(window.process_code, 'fcc');
  const batch = first.db.prepare('SELECT * FROM production_batches WHERE id=?').get(window.batch_id);
  assert(batch, '过程窗必须挂在真实生产批次上');
  assert.strictEqual(batch.source_system, first.option,
    '落库的来源系统必须就是界面选中的那个取值');
  ok();
  for (const entry of accepted) entry.db.close();

  // ── ⑤ 每个来源取值都要有人语中文名 ──────────────────────────────────────
  const labels = fs.readFileSync(labelsPath, 'utf8');
  const enumBlock = /factSourceSystem:\s*\{([\s\S]*?)\}/.exec(labels);
  assert(enumBlock, 'human-labels.js 必须登记 factSourceSystem 枚举（否则界面显示裸英文码）');
  for (const option of OPTIONS) {
    const re = new RegExp(`${option}\\s*:\\s*['"][^'"]*[\\u4e00-\\u9fff][^'"]*['"]`);
    assert(re.test(enumBlock[1]), `来源取值「${option}」缺中文名，界面会直接上屏英文码`);
  }
  ok();

  // ── ⑥ 渲染层必须用注册表取显示名，而不是把编码直接当 label ─────────────────
  const panel = fs.readFileSync(panelPath, 'utf8');
  const optionMap = /FACT_SOURCE_OPTIONS\.map\(function \(s\) \{ return \{ value: s, label: ([^;]*?) \};/.exec(panel);
  assert(optionMap, '来源下拉必须由 FACT_SOURCE_OPTIONS 生成选项');
  assert(!/label:\s*s\s*\}/.test(optionMap[0]),
    '下拉 label 不得直接用受控编码——编码是给服务端的，界面要显示中文名');
  ok();

  console.log(`v67-j18-controlled-fact-source: ${passed}/6 passed`);
}

main().then(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(0);
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(1);
});
