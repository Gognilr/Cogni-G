'use strict';

/* V6.1 B2 · 受控事实导入专项（TC61-FACT-001～006）。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const XLSX = require('xlsx');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const {
  HandoverBatchIngestionService,
} = require(path.join(root, 'dist', 'services', 'handover-batch-ingestion-service'));
const {
  HANDOVER_TEMPLATE_DEFINITIONS,
} = require(path.join(root, 'dist', 'services', 'handover-template-service'));

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b2-'));
const declaredAt = '2026-07-29T01:02:03.000Z';

function database() {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE process_defs (
      process_code TEXT PRIMARY KEY
    );
    INSERT INTO process_defs(process_code) VALUES ('PC-COKE');
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT NOT NULL,
      file_sha256 TEXT NOT NULL UNIQUE,
      row_count INTEGER NOT NULL DEFAULT 0,
      time_from TEXT,
      time_to TEXT,
      status TEXT NOT NULL DEFAULT 'imported',
      imported_by TEXT,
      imported_at TEXT NOT NULL DEFAULT (datetime('now')),
      template_id INTEGER,
      template_name TEXT,
      process_code TEXT,
      source_declared_by TEXT,
      source_declared_at TEXT
    );
    CREATE TABLE material_lots (
      id TEXT PRIMARY KEY,
      material_code TEXT NOT NULL,
      material_name TEXT NOT NULL,
      supplier_id TEXT,
      supplier_lot_no TEXT,
      received_at TEXT,
      quantity REAL,
      quantity_unit TEXT,
      storage_location TEXT,
      source_system TEXT,
      source_record_id TEXT,
      quality_grade TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE production_batches (
      id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      batch_type TEXT NOT NULL,
      batch_no TEXT NOT NULL UNIQUE,
      parent_batch_id TEXT,
      start_time TEXT,
      end_time TEXT,
      status TEXT NOT NULL,
      product_code TEXT,
      source_system TEXT,
      source_record_id TEXT,
      data_quality_grade TEXT,
      locked_at TEXT,
      locked_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(parent_batch_id) REFERENCES production_batches(id)
    );
    CREATE TABLE batch_material_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      material_lot_id TEXT NOT NULL,
      relation_type TEXT NOT NULL,
      quantity REAL,
      unit TEXT,
      ratio REAL,
      source_type TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(batch_id) REFERENCES production_batches(id),
      FOREIGN KEY(material_lot_id) REFERENCES material_lots(id)
    );
    CREATE TABLE batch_process_windows (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      process_code TEXT NOT NULL,
      equipment_node_id TEXT,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      window_type TEXT NOT NULL,
      steady_state_window_id INTEGER,
      confidence REAL,
      alignment_method TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(batch_id) REFERENCES production_batches(id)
    );
    CREATE TABLE data_lineage_records (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      field_code TEXT,
      value_kind TEXT NOT NULL,
      acquisition_source TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      quality_grade TEXT NOT NULL,
      source_system TEXT,
      source_tag TEXT,
      source_record_id TEXT,
      source_file_sha256 TEXT,
      source_locator TEXT,
      import_batch_id INTEGER,
      source_declared_by TEXT,
      source_declared_at TEXT,
      verified_by TEXT,
      verified_at TEXT,
      verification_note TEXT,
      original_value_json TEXT,
      current_value_json TEXT,
      unit TEXT,
      timestamp TEXT,
      quality_code TEXT,
      batch_id TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY(import_batch_id) REFERENCES historian_import_batches(batch_id),
      FOREIGN KEY(batch_id) REFERENCES production_batches(id)
    );
    CREATE TABLE test_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT NOT NULL,
      target_id INTEGER NOT NULL,
      operator_name TEXT NOT NULL,
      detail_json TEXT NOT NULL
    );
  `);
  return db;
}

function auditSink(db, fail = false) {
  return {
    write(event) {
      if (fail) throw new Error('injected audit failure');
      db.prepare(`INSERT INTO test_audit(action_code,target_id,operator_name,detail_json)
        VALUES (?,?,?,?)`).run(event.actionCode, event.targetId, event.operatorName, JSON.stringify(event.detail));
    },
  };
}

function template(id) {
  const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(item => item.id === id);
  assert(definition, `缺少模板 ${id}`);
  return definition;
}

function writeTemplate(id, fileName, rows, organizer = '现场整理人') {
  const definition = template(id);
  const width = definition.headers.length;
  const prefix = [
    [definition.title],
    ['整理人：', organizer, '整理日期：', '2026-07-29', '数据覆盖起：', '', '数据覆盖止：'],
    ['填写说明：测试文件'],
    [...definition.headers],
    [...definition.example],
  ];
  const worksheet = XLSX.utils.aoa_to_sheet([
    ...prefix,
    ...rows.map(row => [...row, ...Array(Math.max(0, width - row.length)).fill('')]),
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, '填报数据');
  const target = path.join(tempDir, fileName);
  XLSX.writeFile(workbook, target);
  return target;
}

function previewInput(filePath, processCode) {
  return {
    filePath,
    processCode,
    sourceSystem: 'PILOT_HANDOVER',
    sourceDeclaredAt: declaredAt,
    operatorName: '导入管理员',
  };
}

async function commitPreview(service, preview, filePath, processCode) {
  return service.commit({
    ...previewInput(filePath, processCode),
    expectedSha256: preview.fileSha256,
    expectedPlanHash: preview.planHash,
    acceptedRows: preview.acceptedRows,
    operatorName: '导入管理员',
  });
}

async function main() {
  const db = database();
  const service = new HandoverBatchIngestionService(db, auditSink(db));

  // TC61-FACT-001：模板02严格预览，实际表头映射，示例行不形成生产事实。
  const materialFile = writeTemplate('material-lots', '02-material.xlsx', [
    ['RM-2026-001', '催化油浆', 'SUP-01', '2026-07-01', 1200.5, 't', 'T-201', 'QC-01', '首批'],
  ]);
  const materialPreview = await service.preview(previewInput(materialFile));
  assert.strictEqual(materialPreview.templateId, 'material-lots');
  assert.strictEqual(materialPreview.canCommit, true);
  assert.deepStrictEqual(materialPreview.skippedExampleRows, [5]);
  assert.deepStrictEqual(materialPreview.acceptedRows, [6]);
  assert.strictEqual(materialPreview.rows[0].action, 'CREATE');
  assert.strictEqual(materialPreview.sourceDeclaration.declaredBy, '现场整理人');
  const materialCommit = await commitPreview(service, materialPreview, materialFile);
  assert.strictEqual(materialCommit.idempotent, false);
  assert.strictEqual(materialCommit.created, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM material_lots').get().n, 1);

  // TC61-FACT-002：模板05落生产周期草稿、过程窗，并复用可确定的原料批关联。
  const cycleFile = writeTemplate('operation-cycles', '05-cycle.xlsx', [
    ['C-101A', 88, '生焦', '2026-07-02 06:30', '2026-07-03 06:30', 'RM-2026-001', ''],
  ]);
  const cyclePreview = await service.preview(previewInput(cycleFile, 'PC-COKE'));
  assert.strictEqual(cyclePreview.canCommit, true);
  assert.strictEqual(cyclePreview.rows[0].action, 'CREATE');
  const cycleCommit = await commitPreview(service, cyclePreview, cycleFile, 'PC-COKE');
  assert.strictEqual(cycleCommit.lineageRecords, 2);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM batch_process_windows').get().n, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM batch_material_links').get().n, 1);

  // TC61-FACT-003：模板06将周期草稿受控升级为生焦批，并写煅烧/产品父子关系。
  const linkFile = writeTemplate('batch-links', '06-links.xlsx', [
    ['GC-2026-088', 'C-101A', 88, 'DS-2026-088', 'R-1', '2026-07-04 08:00', '2026-07-05 16:00', 'NC-2026-088', 'NC-1', '班长甲', ''],
  ]);
  const linkPreview = await service.preview(previewInput(linkFile, 'PC-COKE'));
  assert.strictEqual(linkPreview.canCommit, true);
  assert.strictEqual(linkPreview.rows[0].action, 'UPDATE_DRAFT');
  const linkCommit = await commitPreview(service, linkPreview, linkFile, 'PC-COKE');
  assert.strictEqual(linkCommit.lineageRecords, 3);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM production_batches').get().n, 3);
  const green = db.prepare("SELECT * FROM production_batches WHERE batch_no='GC-2026-088'").get();
  const calcined = db.prepare("SELECT * FROM production_batches WHERE batch_no='DS-2026-088'").get();
  const product = db.prepare("SELECT * FROM production_batches WHERE batch_no='NC-2026-088'").get();
  assert(green && calcined && product);
  assert.strictEqual(calcined.parent_batch_id, green.id);
  assert.strictEqual(product.parent_batch_id, calcined.id);
  assert.strictEqual(db.prepare('SELECT batch_id FROM batch_process_windows').get().batch_id, green.id);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, 3);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM data_lineage_records').get().n, 6);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM test_audit').get().n, 3);

  // TC61-FACT-004：同 SHA 用原确认请求安全重试，直接返回原回执且不重复写事实/血缘/审计。
  const replay = await commitPreview(service, materialPreview, materialFile);
  assert.strictEqual(replay.idempotent, true);
  assert.strictEqual(replay.receiptId, materialCommit.receiptId);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, 3);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM data_lineage_records').get().n, 6);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM test_audit').get().n, 3);

  // TC61-FACT-005：任一坏行与同业务键矛盾事实都阻断整文件，不创建半回执。
  const badFile = writeTemplate('material-lots', '02-bad.xlsx', [
    ['RM-2026-BAD', '催化油浆', 'SUP-01', '2026-02-30', 'Infinity', 't', 'T-201', '', ''],
  ]);
  const badPreview = await service.preview(previewInput(badFile));
  assert.strictEqual(badPreview.canCommit, false);
  assert(badPreview.issues.some(item => item.code === 'FACT_TIMESTAMP_INVALID'));
  assert(badPreview.issues.some(item => item.code === 'FACT_NUMBER_INVALID'));
  await assert.rejects(
    () => commitPreview(service, badPreview, badFile),
    error => error.errorCode === 'FACT_VALIDATION_FAILED',
  );
  const conflictFile = writeTemplate('material-lots', '02-conflict.xlsx', [
    ['RM-2026-001', '催化油浆', 'SUP-01', '2026-07-01', 999, 't', 'T-201', 'QC-01', '矛盾'],
  ]);
  const conflictPreview = await service.preview(previewInput(conflictFile));
  assert.strictEqual(conflictPreview.canCommit, false);
  assert(conflictPreview.issues.some(item => item.code === 'FACT_BUSINESS_CONFLICT'));
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, 3);

  // TC61-FACT-006：同步审计失败时，回执、领域事实和血缘全部回滚。
  const rollbackDb = database();
  const rollbackService = new HandoverBatchIngestionService(rollbackDb, auditSink(rollbackDb, true));
  const rollbackFile = writeTemplate('material-lots', '02-rollback.xlsx', [
    ['RM-2026-RB', '催化油浆', 'SUP-02', '2026-07-06', 100, 't', 'T-202', '', ''],
  ]);
  const rollbackPreview = await rollbackService.preview(previewInput(rollbackFile));
  await assert.rejects(
    () => commitPreview(rollbackService, rollbackPreview, rollbackFile),
    error => error.errorCode === 'FACT_IMPORT_FAILED' && /audit failure/.test(error.message),
  );
  for (const table of ['historian_import_batches', 'material_lots', 'data_lineage_records', 'test_audit']) {
    assert.strictEqual(rollbackDb.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0, `${table} 必须回滚为空`);
  }

  const handoverIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'handover-templates.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
  assert(/handoverTemplate:previewFacts/.test(handoverIpc), '受控事实预览 IPC 必须接线');
  assert(/handoverTemplate:commitFacts/.test(handoverIpc), '受控事实提交 IPC 必须接线');
  assert(/capabilityManager\.verify\(capabilityToken \|\| '', 'historian\.import', \{ reusable: true \}\)/.test(handoverIpc), '提交必须校验 historian.import token');
  assert(/sourceDeclaredBy:\s*operatorName/.test(handoverIpc), '来源声明人必须由主进程会话覆盖');
  assert(/operatorName,\s*sourceDeclaredBy/.test(handoverIpc), '真实操作者必须由主进程会话覆盖');
  assert(/previewFacts:\s*\(input:\s*unknown\)/.test(preload), 'preload 必须暴露 previewFacts');
  assert(/commitFacts:\s*\(input:\s*unknown,\s*capabilityToken:\s*string\)/.test(preload), 'preload 必须透传 commitFacts token');

  rollbackDb.close();
  db.close();
  console.log('v61-b2-handover-fact-ingestion: 6/6 passed');
}

app.whenReady().then(main).then(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  app.quit();
}).catch(error => {
  console.error(error);
  fs.rmSync(tempDir, { recursive: true, force: true });
  app.exit(1);
});
