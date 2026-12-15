'use strict';

/* V6.1 B3 · 批次草稿与幂等契约（TC61-IDEM-001～004）。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const XLSX = require('xlsx');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const { HandoverBatchIngestionService } = require(
  path.join(root, 'dist', 'services', 'handover-batch-ingestion-service'),
);
const { HANDOVER_TEMPLATE_DEFINITIONS } = require(
  path.join(root, 'dist', 'services', 'handover-template-service'),
);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b3-'));
const declaredAt = '2026-07-29T01:02:03.000Z';

function database() {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE process_defs (process_code TEXT PRIMARY KEY);
    INSERT INTO process_defs(process_code) VALUES ('PC-COKE'),('PC-OTHER');
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT,file_name TEXT NOT NULL,
      file_sha256 TEXT NOT NULL UNIQUE,row_count INTEGER NOT NULL DEFAULT 0,
      time_from TEXT,time_to TEXT,status TEXT NOT NULL DEFAULT 'imported',imported_by TEXT,
      imported_at TEXT NOT NULL DEFAULT (datetime('now')),template_id INTEGER,template_name TEXT,
      process_code TEXT,source_declared_by TEXT,source_declared_at TEXT
    );
    CREATE TABLE material_lots (
      id TEXT PRIMARY KEY,material_code TEXT NOT NULL,material_name TEXT NOT NULL,supplier_id TEXT,
      supplier_lot_no TEXT,received_at TEXT,quantity REAL,quantity_unit TEXT,storage_location TEXT,
      source_system TEXT,source_record_id TEXT,quality_grade TEXT,created_at TEXT NOT NULL
    );
    CREATE TABLE production_batches (
      id TEXT PRIMARY KEY,process_code TEXT NOT NULL,batch_type TEXT NOT NULL,
      batch_no TEXT NOT NULL UNIQUE,parent_batch_id TEXT,start_time TEXT,end_time TEXT,
      status TEXT NOT NULL,product_code TEXT,source_system TEXT,source_record_id TEXT,
      data_quality_grade TEXT,locked_at TEXT,locked_by TEXT,created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,FOREIGN KEY(parent_batch_id) REFERENCES production_batches(id)
    );
    CREATE TABLE batch_material_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,batch_id TEXT NOT NULL,material_lot_id TEXT NOT NULL,
      relation_type TEXT NOT NULL,quantity REAL,unit TEXT,ratio REAL,source_type TEXT,
      created_at TEXT NOT NULL,FOREIGN KEY(batch_id) REFERENCES production_batches(id),
      FOREIGN KEY(material_lot_id) REFERENCES material_lots(id)
    );
    CREATE TABLE batch_process_windows (
      id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,process_code TEXT NOT NULL,equipment_node_id TEXT,
      window_start TEXT NOT NULL,window_end TEXT NOT NULL,window_type TEXT NOT NULL,
      steady_state_window_id INTEGER,confidence REAL,alignment_method TEXT,created_at TEXT NOT NULL,
      FOREIGN KEY(batch_id) REFERENCES production_batches(id)
    );
    CREATE TABLE data_lineage_records (
      id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,field_code TEXT,
      value_kind TEXT NOT NULL,acquisition_source TEXT NOT NULL,verification_status TEXT NOT NULL,
      quality_grade TEXT NOT NULL,source_system TEXT,source_tag TEXT,source_record_id TEXT,
      source_file_sha256 TEXT,source_locator TEXT,import_batch_id INTEGER,source_declared_by TEXT,
      source_declared_at TEXT,verified_by TEXT,verified_at TEXT,verification_note TEXT,
      original_value_json TEXT,current_value_json TEXT,unit TEXT,timestamp TEXT,quality_code TEXT,
      batch_id TEXT,version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,
      FOREIGN KEY(import_batch_id) REFERENCES historian_import_batches(batch_id),
      FOREIGN KEY(batch_id) REFERENCES production_batches(id)
    );
    CREATE TABLE test_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,action_code TEXT NOT NULL,target_id INTEGER NOT NULL,
      operator_name TEXT NOT NULL,detail_json TEXT NOT NULL
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,action_code TEXT NOT NULL,action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL,detail_json TEXT
    );
  `);
  return db;
}

function auditSink(db, fail = false) {
  return {
    write(event) {
      if (fail) throw new Error('injected B3 audit failure');
      db.prepare(`INSERT INTO test_audit(action_code,target_id,operator_name,detail_json)
        VALUES (?,?,?,?)`).run(
        event.actionCode,
        event.targetId,
        event.operatorName,
        JSON.stringify(event.detail),
      );
      db.prepare(`INSERT INTO audit_logs(action_code,action_target_type,action_target_id,detail_json)
        VALUES (?,?,?,?)`).run(
        event.actionCode,
        event.targetType,
        event.targetId,
        JSON.stringify(event.detail),
      );
    },
  };
}

function writeTemplate(id, fileName, rows) {
  const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(item => item.id === id);
  assert(definition, `缺少模板 ${id}`);
  const worksheet = XLSX.utils.aoa_to_sheet([
    [definition.title],
    ['整理人：', '现场整理人', '整理日期：', '2026-07-29', '数据覆盖起：', '', '数据覆盖止：'],
    ['填写说明：B3 测试文件'],
    [...definition.headers],
    [...definition.example],
    ...rows,
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, '填报数据');
  const target = path.join(tempDir, fileName);
  XLSX.writeFile(workbook, target);
  return target;
}

function input(filePath, extras = {}) {
  return {
    filePath,
    processCode: 'PC-COKE',
    sourceSystem: 'PILOT_HANDOVER',
    sourceDeclaredAt: declaredAt,
    operatorName: '导入管理员',
    ...extras,
  };
}

function commit(service, preview, filePath, extras = {}) {
  return service.commit(input(filePath, {
    expectedSha256: preview.fileSha256,
    expectedPlanHash: preview.planHash,
    acceptedRows: preview.acceptedRows,
    ...extras,
  }));
}

async function main() {
  const db = database();
  const service = new HandoverBatchIngestionService(db, auditSink(db));

  // TC61-IDEM-001：首次确认保存确认指纹；完全相同的 SHA/确认请求安全重放。
  const cycleFile = writeTemplate('operation-cycles', '05-cycle-original.xlsx', [
    ['C-101A', 88, '生焦', '2026-07-02 06:30', '2026-07-03 06:30', '', '原始'],
  ]);
  const cyclePreview = await service.preview(input(cycleFile));
  const cycleCommit = await commit(service, cyclePreview, cycleFile);
  const replay = await commit(service, cyclePreview, cycleFile);
  assert.strictEqual(replay.idempotent, true);
  assert.strictEqual(replay.receiptId, cycleCommit.receiptId);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM data_lineage_records').get().n, 2);

  const freshReplayPreview = await service.preview(input(cycleFile));
  assert.strictEqual(freshReplayPreview.idempotent, true);
  assert.strictEqual(freshReplayPreview.planHash, cyclePreview.planHash,
    '重预览必须沿用原始确认计划指纹，不能因 CREATE 变 REUSE 产生伪冲突');
  const receiptsBeforeReplay = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
  const lineageBeforeReplay = db.prepare('SELECT COUNT(*) n FROM data_lineage_records').get().n;
  const auditsBeforeReplay = db.prepare('SELECT COUNT(*) n FROM audit_logs').get().n;
  const freshReplay = await commit(service, freshReplayPreview, cycleFile);
  assert.strictEqual(freshReplay.idempotent, true);
  assert.strictEqual(freshReplay.receiptId, cycleCommit.receiptId);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, receiptsBeforeReplay);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM data_lineage_records').get().n, lineageBeforeReplay);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM audit_logs').get().n, auditsBeforeReplay);

  // 兼容升级前已存在的回执：原计划哈希从 HANDOVER_FACTS_IMPORTED 审计详情恢复。
  const legacyLineage = db.prepare(`SELECT id,current_value_json FROM data_lineage_records WHERE import_batch_id=?`)
    .all(cycleCommit.receiptId);
  for (const row of legacyLineage) {
    const value = JSON.parse(row.current_value_json);
    delete value.__controlledFactPlanHash;
    db.prepare('UPDATE data_lineage_records SET current_value_json=? WHERE id=?')
      .run(JSON.stringify(value), row.id);
  }
  const legacyReplayPreview = await service.preview(input(cycleFile));
  assert.strictEqual(legacyReplayPreview.planHash, cyclePreview.planHash,
    '旧血缘缺少计划指纹时应从原始导入审计恢复');
  assert.strictEqual((await commit(service, legacyReplayPreview, cycleFile)).idempotent, true);

  // 同 SHA 但来源声明或原确认计划不同，不得冒充安全重放。
  await assert.rejects(
    () => commit(service, cyclePreview, cycleFile, {
      sourceDeclaredAt: '2026-07-29T02:02:03.000Z',
    }),
    error => error.errorCode === 'FACT_REPLAY_CONFIRMATION_CONFLICT',
  );
  await assert.rejects(
    () => commit(service, cyclePreview, cycleFile, {
      expectedPlanHash: 'f'.repeat(64),
    }),
    error => error.errorCode === 'FACT_REPLAY_CONFIRMATION_CONFLICT',
  );

  // TC61-IDEM-002：草稿事实变化默认阻断；显式原因 + updated_at 乐观令牌才允许补正。
  const batch = db.prepare("SELECT * FROM production_batches WHERE source_record_id='C-101A:88'").get();
  db.prepare('UPDATE production_batches SET updated_at=? WHERE id=?')
    .run('2026-07-29T10:00:00.000Z', batch.id);
  const correctedFile = writeTemplate('operation-cycles', '05-cycle-corrected.xlsx', [
    ['C-101A', 88, '生焦', '2026-07-02 07:00', '2026-07-03 07:00', '', '人工补正'],
  ]);
  const blockedCorrection = await service.preview(input(correctedFile));
  assert.strictEqual(blockedCorrection.canCommit, false);
  assert(blockedCorrection.issues.some(item => item.code === 'FACT_BUSINESS_CONFLICT'));
  const correction = {
    businessKey: 'C-101A:88',
    expectedUpdatedAt: '2026-07-29T10:00:00.000Z',
    reason: '班组复核后修正周期边界',
  };
  const correctionPreview = await service.preview(input(correctedFile, { draftCorrections: [correction] }));
  assert.strictEqual(correctionPreview.canCommit, true);
  assert.strictEqual(correctionPreview.rows[0].action, 'UPDATE_DRAFT');
  await commit(service, correctionPreview, correctedFile, { draftCorrections: [correction] });
  const correctedBatch = db.prepare('SELECT * FROM production_batches WHERE id=?').get(batch.id);
  const correctedWindow = db.prepare('SELECT * FROM batch_process_windows WHERE batch_id=?').get(batch.id);
  assert.strictEqual(correctedBatch.start_time, '2026-07-02T07:00:00');
  assert.strictEqual(correctedWindow.window_end, '2026-07-03T07:00:00');

  // 乐观令牌在预览后失效时必须要求重新预览，不能覆盖并发补正。
  db.prepare('UPDATE production_batches SET updated_at=? WHERE id=?')
    .run('2026-07-29T11:00:00.000Z', batch.id);
  const staleFile = writeTemplate('operation-cycles', '05-cycle-stale.xlsx', [
    ['C-101A', 88, '生焦', '2026-07-02 07:30', '2026-07-03 07:30', '', '并发反例'],
  ]);
  const staleCorrection = {
    businessKey: 'C-101A:88',
    expectedUpdatedAt: '2026-07-29T11:00:00.000Z',
    reason: '准备补正但版本随后变化',
  };
  const stalePreview = await service.preview(input(staleFile, { draftCorrections: [staleCorrection] }));
  assert.strictEqual(stalePreview.canCommit, true);
  db.prepare('UPDATE production_batches SET updated_at=? WHERE id=?')
    .run('2026-07-29T11:00:01.000Z', batch.id);
  await assert.rejects(
    () => commit(service, stalePreview, staleFile, { draftCorrections: [staleCorrection] }),
    error => error.errorCode === 'FACT_PLAN_STALE',
  );

  // TC61-IDEM-003：确认/locked 任一成立即只读，不能用补正声明静默覆盖。
  db.prepare(`UPDATE production_batches
    SET status='confirmed',locked_at='2026-07-29T12:00:00.000Z',updated_at='2026-07-29T12:00:00.000Z'
    WHERE id=?`).run(batch.id);
  const lockedFile = writeTemplate('operation-cycles', '05-cycle-locked.xlsx', [
    ['C-101A', 88, '生焦', '2026-07-02 08:00', '2026-07-03 08:00', '', '禁止覆盖'],
  ]);
  const lockedPreview = await service.preview(input(lockedFile, {
    draftCorrections: [{
      businessKey: 'C-101A:88',
      expectedUpdatedAt: '2026-07-29T12:00:00.000Z',
      reason: '不应生效',
    }],
  }));
  assert.strictEqual(lockedPreview.canCommit, false);
  assert(lockedPreview.issues.some(item => item.code === 'FACT_BATCH_LOCKED'));

  // TC61-IDEM-004：预览后出现同业务批号并发占用，提交整包回滚，不留下半回执/血缘/审计。
  const linkFile = writeTemplate('batch-links', '06-concurrent-conflict.xlsx', [
    ['GC-UNIQUE-001', 'C-202B', 99, '', '', '', '', '', '', '班长乙', ''],
  ]);
  const linkPreview = await service.preview(input(linkFile, { processCode: 'PC-OTHER' }));
  assert.strictEqual(linkPreview.canCommit, true);
  db.prepare(`INSERT INTO production_batches
    (id,process_code,batch_type,batch_no,parent_batch_id,start_time,end_time,status,product_code,
     source_system,source_record_id,data_quality_grade,locked_at,locked_by,created_at,updated_at)
    VALUES ('concurrent-owner','PC-COKE','green_coke','GC-UNIQUE-001',NULL,NULL,NULL,'draft',NULL,
      'OTHER_SOURCE','OTHER:CYCLE',NULL,NULL,NULL,?,?)`).run(declaredAt, declaredAt);
  const receiptsBefore = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
  const lineageBefore = db.prepare('SELECT COUNT(*) n FROM data_lineage_records').get().n;
  const auditsBefore = db.prepare('SELECT COUNT(*) n FROM test_audit').get().n;
  await assert.rejects(
    () => commit(service, linkPreview, linkFile, { processCode: 'PC-OTHER' }),
    error => error.errorCode === 'FACT_PLAN_STALE',
  );
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, receiptsBefore);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM data_lineage_records').get().n, lineageBefore);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM test_audit').get().n, auditsBefore);
  assert.strictEqual(
    db.prepare("SELECT id FROM production_batches WHERE batch_no='GC-UNIQUE-001'").get().id,
    'concurrent-owner',
  );

  // 审计末端失败同样整包回滚，覆盖 B3 补正路径的事务反例。
  const rollbackDb = database();
  const rollbackService = new HandoverBatchIngestionService(rollbackDb, auditSink(rollbackDb, true));
  const rollbackFile = writeTemplate('batch-links', '06-audit-rollback.xlsx', [
    ['GC-RB-001', 'C-303C', 1, '', '', '', '', '', '', '班长丙', ''],
  ]);
  const rollbackPreview = await rollbackService.preview(input(rollbackFile));
  await assert.rejects(
    () => commit(rollbackService, rollbackPreview, rollbackFile),
    error => error.errorCode === 'FACT_IMPORT_FAILED' && /B3 audit failure/.test(error.message),
  );
  for (const table of ['historian_import_batches', 'production_batches', 'data_lineage_records', 'test_audit', 'audit_logs']) {
    assert.strictEqual(rollbackDb.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0, `${table} 必须整包回滚`);
  }
  const handoverIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'handover-templates.ts'), 'utf8');
  assert(/draftCorrections:\s*z\.array\(DraftCorrectionSchema\)/.test(handoverIpc), 'IPC 必须严格放行受控草稿补正契约');
  // 锁定实际字段与共用校验器的绑定，再以运行时正反例验证乐观令牌契约。
  assert(/^import\s*\{\s*TimestampWithOffset\s*\}\s*from\s*['"]\.\.\/\.\.\/shared\/contracts\/timestamp['"];/m.test(handoverIpc),
    'IPC 必须使用共用的带时区时间戳校验器');
  const correctionSchemaMatch = /const DraftCorrectionSchema\s*=\s*z\.object\(\{([\s\S]*?)\}\)\.strict\(\)/.exec(handoverIpc);
  assert(correctionSchemaMatch && /^\s*expectedUpdatedAt:\s*TimestampWithOffset,\s*$/m.test(correctionSchemaMatch[1]),
    'IPC 必须要求补正乐观令牌为带时区时间戳');
  const { TimestampWithOffset } = require(path.join(root, 'dist', 'shared', 'contracts', 'timestamp'));
  for (const token of [declaredAt, '2024-02-29T12:34Z', '2024-02-29T12:34+0800', '2024-02-29T12:34:56.123-03:30']) {
    assert.strictEqual(TimestampWithOffset.parse(token), token, '有效补正令牌必须原样保留');
  }
  for (const token of [undefined, null, '', '2024-02-29T12:34:56', '2023-02-29T12:34Z', '2024-02-29T12:34+08:60']) {
    assert.strictEqual(TimestampWithOffset.safeParse(token).success, false, '缺失、无时区或非法令牌必须拒绝');
  }

  rollbackDb.close();
  db.close();
  console.log('v61-b3-batch-idempotency: 4/4 passed');
}

app.whenReady().then(main).then(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  app.quit();
}).catch(error => {
  console.error(error);
  fs.rmSync(tempDir, { recursive: true, force: true });
  app.exit(1);
});
