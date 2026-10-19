'use strict';
/* V6.1 B4：批次组装服务（TC61-BATCH-001~007）。独立执行，不占 run-tests.js。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');

app.whenReady().then(main).then(() => {
  console.log('v61-b4-batch-assembly: 7/7 passed');
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b4-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'b4.db'));
  const db = database.getDatabase();
  const {
    batchAssemblyService,
    BatchAssemblyError,
    BatchAssemblyBlockedError,
  } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));
  const { batchLineageService } = require(path.join(root, 'dist', 'services', 'batch-lineage-service'));
  const seedCanonicalHistorian = require('./helpers/canonical-historian-fixture');

  const OPERATOR = 'B4 测试管理员';
  let seq = 0;
  const now = () => new Date(Date.now() + (seq++) * 1000).toISOString();

  // ── 通用夹具工具 ──────────────────────────────────────────────────────────
  function seedImportBatch(sha, processCode) {
    db.prepare('INSERT OR IGNORE INTO process_defs(process_code,process_name) VALUES (?,?)').run(processCode, `B4 ${processCode}`);
    return db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,row_count,status,process_code,data_origin)
      VALUES (?,?,?,'imported',?,'IMPORTED')`).run(`${sha}.xlsx`, sha, 1, processCode).lastInsertRowid;
  }
  function seedSamples(importBatchId, processCode, fieldCode, sampledAt) {
    db.prepare(`INSERT OR IGNORE INTO field_dictionary (field_code,field_name,data_type,field_category,unit,process_code)
      VALUES (?,?,'number','process','u',?)`).run(fieldCode, fieldCode, processCode);
    seedCanonicalHistorian(db, { batchId: importBatchId, processCode, fieldCode,
      readings: [{ sampledAt: sampledAt.replace(/\.\d{3}Z$/, ''), value: 1.23 }] });
  }
  function seedMaterialLot(id) {
    db.prepare(`INSERT INTO material_lots (id,material_code,material_name,created_at) VALUES (?,?,?,?)`)
      .run(id, id, `原料-${id}`, now());
  }
  function seedWindow(id, batchId, processCode, start, end) {
    db.prepare(`INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, batchId, processCode, start, end, 'steady', now());
  }
  function seedBatch(id, processCode, batchNo, status = 'draft') {
    db.prepare('INSERT OR IGNORE INTO process_defs(process_code,process_name) VALUES (?,?)').run(processCode, `B4 ${processCode}`);
    const ts = now();
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, processCode, 'production', batchNo, ts, ts, status, ts, ts);
  }
  function seedQualityAssessment(batchId, grade = 'B', gateStatus = 'PASS') {
    db.prepare(`INSERT INTO data_quality_assessments (id,entity_type,entity_id,batch_id,grade,gate_status,assessed_at)
      VALUES (?,?,?,?,?,?,?)`).run(`assess-${batchId}`, 'batch', batchId, batchId, grade, gateStatus, now());
  }
  function batchRow(id) {
    return db.prepare('SELECT * FROM production_batches WHERE id=?').get(id);
  }
  function countRows(sql, ...params) { return db.prepare(sql).get(...params).n; }

  // ── TC61-BATCH-001：对齐建议 → 生成草稿成功，事实与来源可回读 ───────────────
  {
    const processCode = 'PC-B4-A';
    seedMaterialLot('lot-001');
    seedBatch('batch-001', processCode, 'BN-001');
    seedWindow('win-001', 'batch-001', processCode, '2026-07-01T00:00:00.000Z', '2026-07-01T06:00:00.000Z');
    const importBatchId = seedImportBatch('sha-001', processCode);
    seedSamples(importBatchId, processCode, 'TEMP.001', '2026-07-01T03:00:00.000Z');

    const result = batchAssemblyService.createDraft({
      idempotencyKey: 'idem-001',
      suggestion: {
        processCode,
        batchNo: 'BN-001',
        processWindowId: 'win-001',
        materialLots: [{ materialLotId: 'lot-001' }],
        confidence: 0.92,
        alignmentMethod: 'production_day_and_lag_window',
      },
    }, OPERATOR);
    assert.strictEqual(result.batchId, 'batch-001', 'TC61-BATCH-001: 应复用既有批次 id，不新建');
    assert.strictEqual(result.created, false);
    assert.strictEqual(result.materialLinksAdded, 1);

    const link = db.prepare('SELECT * FROM batch_material_links WHERE batch_id=? AND material_lot_id=?')
      .get('batch-001', 'lot-001');
    assert.ok(link, 'TC61-BATCH-001: 原料批事实必须可回读');
    const win = db.prepare('SELECT * FROM batch_process_windows WHERE id=?').get('win-001');
    assert.strictEqual(win.confidence, 0.92, 'TC61-BATCH-001: 对齐置信度必须落库可回读');
    assert.strictEqual(win.alignment_method, 'production_day_and_lag_window');
    const audit = db.prepare(`SELECT * FROM audit_logs WHERE action_target_uuid=? ORDER BY id DESC LIMIT 1`).get('batch-001');
    assert.ok(audit, 'TC61-BATCH-001: 来源必须有同事务审计');
    assert.strictEqual(audit.action_code, 'PRODUCTION_BATCH_DRAFT_UPDATED');
  }

  // ── TC61-BATCH-002：缺原料批 / 缺过程窗 / 窗口内无样本 → 各自阻断 ───────────
  {
    const processCode = 'PC-B4-B';
    // 缺原料批：批次只有过程窗，没有任何 batch_material_links。
    seedBatch('batch-002a', processCode, 'BN-002A');
    seedWindow('win-002a', 'batch-002a', processCode, '2026-07-02T00:00:00.000Z', '2026-07-02T06:00:00.000Z');
    const pre1 = batchAssemblyService.preflightConfirm('batch-002a');
    assert.strictEqual(pre1.ok, false);
    assert.ok(pre1.missing.some(m => m.field === 'material_lot'), 'TC61-BATCH-002: 应报缺原料批');
    assert.ok(pre1.missing.every(m => !/[A-Z][0-9]$/.test(m.reason) && !/^[A-Z]\d/.test(m.action)),
      'TC61-BATCH-002: missing 的 reason/action 禁止裸阶段代号');

    // 缺过程窗：批次只有原料批，没有 batch_process_windows。
    seedMaterialLot('lot-002b');
    seedBatch('batch-002b', processCode, 'BN-002B');
    db.prepare(`INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,created_at)
      VALUES (?,?,?,?)`).run('batch-002b', 'lot-002b', 'INPUT', now());
    const pre2 = batchAssemblyService.preflightConfirm('batch-002b');
    assert.strictEqual(pre2.ok, false);
    assert.ok(pre2.missing.some(m => m.field === 'process_window'), 'TC61-BATCH-002: 应报缺过程窗');

    // 窗口内无样本：过程窗+原料批齐全，但没有该工艺窗口内的规范观测来源。
    seedMaterialLot('lot-002c');
    seedBatch('batch-002c', processCode, 'BN-002C');
    seedWindow('win-002c', 'batch-002c', processCode, '2026-07-02T10:00:00.000Z', '2026-07-02T16:00:00.000Z');
    db.prepare(`UPDATE batch_process_windows SET confidence=0.8,alignment_method='m' WHERE id=?`).run('win-002c');
    db.prepare(`INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,created_at)
      VALUES (?,?,?,?)`).run('batch-002c', 'lot-002c', 'INPUT', now());
    const pre3 = batchAssemblyService.preflightConfirm('batch-002c');
    assert.strictEqual(pre3.ok, false);
    assert.ok(pre3.missing.some(m => m.field === 'process_window_samples'), 'TC61-BATCH-002: 应报窗口内无样本');
  }

  // ── TC61-BATCH-003：事实齐全 → ready_for_confirmation → confirmed ─────────
  let batch003Id;
  {
    const processCode = 'PC-B4-C';
    seedMaterialLot('lot-003');
    seedBatch('batch-003', processCode, 'BN-003');
    seedWindow('win-003', 'batch-003', processCode, '2026-07-03T00:00:00.000Z', '2026-07-03T06:00:00.000Z');
    const importBatchId = seedImportBatch('sha-003', processCode);
    seedSamples(importBatchId, processCode, 'TEMP.003', '2026-07-03T03:00:00.000Z');

    const created = batchAssemblyService.createDraft({
      idempotencyKey: 'idem-003',
      suggestion: {
        processCode,
        batchNo: 'BN-003',
        processWindowId: 'win-003',
        materialLots: [{ materialLotId: 'lot-003' }],
        confidence: 0.9,
        alignmentMethod: 'production_day_and_lag_window',
      },
    }, OPERATOR);
    batch003Id = created.batchId;
    assert.strictEqual(created.status, 'draft', 'TC61-BATCH-003: 缺质量门时应仍是 draft');

    seedQualityAssessment(batch003Id, 'B', 'PASS');
    const patched = batchAssemblyService.updateDraft({
      batchId: batch003Id,
      expectedUpdatedAt: batchRow(batch003Id).updated_at,
      patch: { note: '补齐质量门后重算状态' },
    }, OPERATOR);
    assert.strictEqual(patched.status, 'ready_for_confirmation', 'TC61-BATCH-003: 事实齐全后应到 ready_for_confirmation');

    const preflight = batchAssemblyService.preflightConfirm(batch003Id);
    assert.strictEqual(preflight.ok, true);

    const card = batchAssemblyService.confirmBatch({
      batchId: batch003Id,
      processWindowId: 'win-003',
      materialLotIds: ['lot-003'],
      confidence: 0.9,
    }, OPERATOR);
    assert.strictEqual(card.batch.status, 'confirmed', 'TC61-BATCH-003: 确认后必须是 confirmed');
    assert.ok(card.batch.locked_at, 'TC61-BATCH-003: 确认后必须锁定');
  }

  // ── TC61-BATCH-004：已 confirmed 批次再次补正/确认 → 阻断，不静默覆盖 ──────
  {
    assert.throws(
      () => batchAssemblyService.updateDraft({
        batchId: batch003Id,
        expectedUpdatedAt: batchRow(batch003Id).updated_at,
        patch: { note: '试图覆盖已确认批次' },
      }, OPERATOR),
      err => err instanceof BatchAssemblyError && err.errorCode === 'BATCH_ALREADY_CONFIRMED',
      'TC61-BATCH-004: 补正已确认批次必须阻断',
    );
    assert.throws(
      () => batchAssemblyService.confirmBatch({
        batchId: batch003Id,
        processWindowId: 'win-003',
        materialLotIds: ['lot-003'],
        confidence: 0.5,
      }, OPERATOR),
      err => err instanceof BatchAssemblyError && err.errorCode === 'BATCH_ALREADY_CONFIRMED',
      'TC61-BATCH-004: 重复确认已确认批次必须阻断',
    );
    const stillConfirmed = batchRow(batch003Id);
    assert.strictEqual(stillConfirmed.status, 'confirmed');
  }

  // ── TC61-BATCH-005：跨工艺原料批 / 过程窗绑定 → 阻断 ───────────────────────
  {
    const processA = 'PC-B4-D1';
    const processB = 'PC-B4-D2';
    seedMaterialLot('lot-005-shared');
    seedBatch('batch-005a', processA, 'BN-005A');
    seedWindow('win-005a', 'batch-005a', processA, '2026-07-05T00:00:00.000Z', '2026-07-05T06:00:00.000Z');
    db.prepare(`INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,created_at)
      VALUES (?,?,?,?)`).run('batch-005a', 'lot-005-shared', 'INPUT', now());

    seedBatch('batch-005b', processB, 'BN-005B');
    seedWindow('win-005b', 'batch-005b', processB, '2026-07-05T10:00:00.000Z', '2026-07-05T16:00:00.000Z');

    assert.throws(
      () => batchAssemblyService.createDraft({
        idempotencyKey: 'idem-005b',
        suggestion: {
          processCode: processB,
          batchNo: 'BN-005B',
          processWindowId: 'win-005b',
          materialLots: [{ materialLotId: 'lot-005-shared' }],
          confidence: 0.7,
          alignmentMethod: 'manual',
        },
      }, OPERATOR),
      err => err instanceof BatchAssemblyError && err.errorCode === 'BATCH_ASSEMBLY_CROSS_PROCESS_MATERIAL',
      'TC61-BATCH-005: 跨工艺原料批必须阻断',
    );
    assert.strictEqual(
      countRows('SELECT COUNT(*) n FROM batch_material_links WHERE batch_id=?', 'batch-005b'),
      0,
      'TC61-BATCH-005: 阻断后不得留下部分写入',
    );

    // 跨工艺过程窗：win-005a 属于 processA/batch-005a，不能被 batch-005b（processB）占用。
    seedMaterialLot('lot-005c');
    db.prepare(`INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,created_at)
      VALUES (?,?,?,?)`).run('batch-005b', 'lot-005c', 'INPUT', now());
    assert.throws(
      () => batchAssemblyService.updateDraft({
        batchId: 'batch-005b',
        expectedUpdatedAt: batchRow('batch-005b').updated_at,
        patch: { processWindowId: 'win-005a' },
      }, OPERATOR),
      err => err instanceof BatchAssemblyError && err.errorCode === 'BATCH_ASSEMBLY_WINDOW_CONFLICT',
      'TC61-BATCH-005: 跨批次/跨工艺过程窗必须阻断',
    );
  }

  // ── TC61-BATCH-006：重复提交同一草稿生成请求 → 幂等，不产生第二条批次 ──────
  {
    const processCode = 'PC-B4-E';
    seedMaterialLot('lot-006');
    const importBatchId = seedImportBatch('sha-006', processCode);
    seedSamples(importBatchId, processCode, 'TEMP.006', '2026-07-06T03:00:00.000Z');
    // 目标批次已存在（例如由 B2/B3 受控事实导入产生），重复调用 createDraft 必须
    // 复用同一 batch_no 对应的 id，不新增 production_batches 行。
    const beforeCount = countRows('SELECT COUNT(*) n FROM production_batches WHERE batch_no=?', 'BN-006');
    seedBatch('batch-006', processCode, 'BN-006');
    seedWindow('win-006b', 'batch-006', processCode, '2026-07-06T00:00:00.000Z', '2026-07-06T06:00:00.000Z');
    const suggestion = {
      processCode,
      batchNo: 'BN-006',
      processWindowId: 'win-006b',
      materialLots: [{ materialLotId: 'lot-006' }],
      confidence: 0.85,
      alignmentMethod: 'production_day_and_lag_window',
    };
    const first = batchAssemblyService.createDraft({ idempotencyKey: 'idem-006', suggestion }, OPERATOR);
    const second = batchAssemblyService.createDraft({ idempotencyKey: 'idem-006-retry', suggestion }, OPERATOR);
    assert.strictEqual(first.batchId, second.batchId, 'TC61-BATCH-006: 重复提交必须复用同一批次 id');
    assert.strictEqual(
      countRows('SELECT COUNT(*) n FROM production_batches WHERE batch_no=?', 'BN-006') - beforeCount,
      1,
      'TC61-BATCH-006: 不得产生第二条批次',
    );
    assert.strictEqual(
      countRows('SELECT COUNT(*) n FROM batch_material_links WHERE batch_id=? AND material_lot_id=?', 'batch-006', 'lot-006'),
      1,
      'TC61-BATCH-006: 原料批链接不得重复插入',
    );
  }

  // ── TC61-BATCH-007：事务失败（人为注入审计写入失败）→ 整体回滚 ─────────────
  {
    const processCode = 'PC-B4-F';
    seedMaterialLot('lot-007');
    seedBatch('batch-007', processCode, 'BN-007');
    seedWindow('win-007', 'batch-007', processCode, '2026-07-07T00:00:00.000Z', '2026-07-07T06:00:00.000Z');

    const auditRepoModule = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const original = auditRepoModule.auditRepository.writeAuditLog;
    auditRepoModule.auditRepository.writeAuditLog = () => { throw new Error('injected B4 audit failure'); };
    try {
      assert.throws(
        () => batchAssemblyService.createDraft({
          idempotencyKey: 'idem-007',
          suggestion: {
            processCode,
            batchNo: 'BN-007',
            processWindowId: 'win-007',
            materialLots: [{ materialLotId: 'lot-007' }],
            confidence: 0.5,
            alignmentMethod: 'manual',
          },
        }, OPERATOR),
        /injected B4 audit failure/,
        'TC61-BATCH-007: 审计写入失败必须向上抛出',
      );
    } finally {
      auditRepoModule.auditRepository.writeAuditLog = original;
    }
    assert.strictEqual(
      countRows('SELECT COUNT(*) n FROM batch_material_links WHERE batch_id=?', 'batch-007'),
      0,
      'TC61-BATCH-007: 事务失败后不得留下孤立原料批链接',
    );
    const rolledBackWindow = db.prepare('SELECT confidence,alignment_method FROM batch_process_windows WHERE id=?').get('win-007');
    assert.strictEqual(rolledBackWindow.confidence, null, 'TC61-BATCH-007: 事务失败后过程窗置信度不得残留');
    assert.strictEqual(rolledBackWindow.alignment_method, null, 'TC61-BATCH-007: 事务失败后对齐方法不得残留');
    const rolledBackBatch = batchRow('batch-007');
    assert.strictEqual(rolledBackBatch.status, 'draft', 'TC61-BATCH-007: 事务失败后批次状态不得被提前推进');
  }

  // 补充：BatchAssemblyBlockedError 结构必须符合 PLAN 6.3 契约。
  try {
    batchAssemblyService.confirmBatch({
      batchId: 'batch-002a',
      processWindowId: 'win-002a',
      materialLotIds: ['does-not-exist'],
      confidence: 0.5,
    }, OPERATOR);
    assert.fail('缺原料批的批次不应能确认');
  } catch (error) {
    assert.ok(error instanceof BatchAssemblyBlockedError || error instanceof BatchAssemblyError,
      '确认缺项批次必须抛出结构化错误');
  }

  try { database.closeDatabase(); } catch (_) {}
  fs.rmSync(dir, { recursive: true, force: true });
}
