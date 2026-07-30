'use strict';

/*
 * V6.1 B8 · 正式导入路径映射版本冻结接线专项（补充 TC61-MAPREV-001~009 未覆盖的
 * "importFile() 真实调用 → 冻结/幂等/回滚" 三条闭环）。
 *
 * 防假绿纪律（本测试存在的首要理由）：B8 治理四表
 * （`source_mapping_revision_governance` / `historian_import_mapping_receipts` /
 * `historian_mapping_backfill_operations` / `historian_mapping_exceptions`）
 * 曾一度只存在于 test/v61-b8-mapping-revision.js 自建的隔离内存库里，
 * 而 db-migrations.ts 从未创建它们——专项测试 9/9 全绿，真实库里整层治理能力不可用。
 * v60 迁移已清偿该欠账。本测试因此**只用真实迁移链**（database.initDatabase），
 * 绝不手工补建任何治理表：迁移一旦回退或产物缺失，下面的建表探针即 loud 失败。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');

app.whenReady().then(main).then(() => {
  console.log('v61-b8-import-freeze-wiring: passed');
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});

const PROFILE_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_NAME = 'B8 接线测试员';
const ACTOR_USER_ID = 9;


function writeCsv(dir, name, rows) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, rows.join('\n'), 'utf8');
  return p;
}

function csvRows(tagValues) {
  const lines = ['ts,T1'];
  tagValues.forEach(([ts, v]) => lines.push(`${ts},${v}`));
  return lines;
}

function decision(rawTag, disposition, applied) {
  return {
    raw_tag: rawTag,
    source_unit: null,
    method: applied ? 'APPROVED_PROFILE_EXACT' : 'NONE',
    reason: { code: applied ? 'APPROVED_PROFILE_EXACT' : 'UNMAPPED_TAG', message: applied ? '已审批精确映射' : '尚未映射' },
    evidence: [],
    candidates: [],
    disposition,
    applied_mapping: applied,
  };
}

function appliedMapping(revision) {
  return {
    field_code: 'temp_a',
    scale_factor: 1,
    offset_value: 0,
    source_unit: null,
    target_unit: null,
    profile_id: PROFILE_ID,
    profile_version: 1,
    mapping_revision: revision,
    template_id: null,
    template_version: null,
  };
}

function buildPlan(revision) {
  const decisions = [decision('T1', 'AUTO_APPLY', appliedMapping(revision))];
  return {
    local_only: true,
    header_fingerprint_sha256: 'b'.repeat(64),
    source_profile: {
      profile_id: PROFILE_ID,
      version: 1,
      process_code: 'PROC-A',
      source_system_code: 'DCS-B8',
      source_system_name: 'B8 接线测试 DCS',
      current_mapping_revision: revision,
      header_fingerprint_sha256: 'b'.repeat(64),
    },
    source_profile_candidates: [],
    controlled_template: null,
    decisions,
    summary: { total: 1, auto_apply: 1, needs_confirmation: 0, blocked: 0, disposition: 'AUTO_APPLY' },
  };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b8-import-freeze-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'b8.db'));
  const db = database.getDatabase();
  const {
    HistorianImportService,
  } = require(path.join(root, 'dist', 'services', 'historian-import-service'));

  // ── WIRE-00 防假绿探针：治理四表必须由 v60 迁移建立，本测试绝不自建 ──────────
  for (const table of [
    'source_mapping_revision_governance',
    'historian_import_mapping_receipts',
    'historian_mapping_backfill_operations',
    'historian_mapping_exceptions',
  ]) {
    assert.ok(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),
      `v60 迁移必须建立 ${table}；缺失说明迁移产物丢失，不得靠测试夹具补建掩盖`
    );
  }
  console.log('  ✓ WIRE-00 B8 治理四表由真实迁移链建立（非测试夹具自建）');

  const now = new Date().toISOString();
  db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES ('PROC-A','B8 接线测试工艺')`).run();
  db.prepare(`INSERT INTO field_dictionary(field_code, field_name, process_code) VALUES ('temp_a','反应温度','PROC-A')`).run();
  db.prepare(`INSERT INTO source_profiles (
      profile_id, version, revision, source_system_code, source_system_name, process_code,
      file_name_regex, adapter_kind, layout, header_row, default_timezone, status,
      current_mapping_revision, created_by_user_id, created_by_name, created_at, updated_at
    ) VALUES (?,1,1,'DCS-B8','B8 接线测试 DCS','PROC-A','^dcs-b8-.*\\.csv$','csv','wide',1,
      'Asia/Shanghai','approved',0,?,?,?,?)`).run(PROFILE_ID, ACTOR_USER_ID, ACTOR_NAME, now, now);

  const service = new HistorianImportService(() => db);

  // ── 场景 1：真实迁移链（v60 已建 B8 治理四表）下，导入即在同一事务内真实冻结 ────
  const file1 = writeCsv(dir, 'dcs-b8-001.csv', csvRows([
    ['2024-01-01T00:00:00', 10],
    ['2024-01-01T00:10:00', 11],
  ]));
  const report1 = await service.importFile({
    filePath: file1,
    layout: 'wide',
    operatorName: ACTOR_NAME,
    operatorUserId: ACTOR_USER_ID,
    mappingPlan: buildPlan(0),
  });
  assert.strictEqual(report1.mappingFreeze.frozen, true, 'v60 迁移已建治理四表，真实迁移库上必须真实冻结');
  assert.strictEqual(report1.mappingFreeze.reason, null);
  assert.strictEqual(report1.insertedSamples, 2, '计划驱动的位号映射应当在真实导入中生效（B7/B8 闭环）');
  // 迁移落地后不得再走 SCHEMA_NOT_READY 降级路径：该审计一旦出现即说明 v60 产物缺失。
  const skippedAudit = db.prepare(`SELECT * FROM audit_logs WHERE action_code='MAPPING_RECEIPT_FREEZE_SKIPPED_SCHEMA_NOT_READY' AND action_target_id=?`)
    .get(report1.batchId);
  assert.strictEqual(skippedAudit, undefined, 'v60 之后不得再出现 schema 未就绪降级');
  const receipt1 = db.prepare('SELECT * FROM historian_import_mapping_receipts WHERE batch_id=?').get(report1.batchId);
  assert.ok(receipt1, '冻结记录必须真实落在迁移建立的 historian_import_mapping_receipts 表中');
  assert.strictEqual(receipt1.profile_id, PROFILE_ID);
  assert.strictEqual(receipt1.operator_user_id, ACTOR_USER_ID);
  console.log('  ✓ WIRE-01 真实迁移库（v60）上 importFile() 在同一事务内真实冻结映射版本');

  // 重复导入同一文件：dup-sha 阻断，绝不产生第二个批次/冻结尝试
  await assert.rejects(() => service.importFile({
    filePath: file1,
    layout: 'wide',
    operatorName: ACTOR_NAME,
    operatorUserId: ACTOR_USER_ID,
    mappingPlan: buildPlan(0),
  }), /已于.*导入/);
  const batchCountForFile1 = db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches WHERE batch_id=?').get(report1.batchId).n;
  assert.strictEqual(batchCountForFile1, 1);
  console.log('  ✓ WIRE-02 重复导入同一文件被 dup-sha 阻断，不产生第二条批次/冻结记录');

  // ── 场景 2：第二个文件重复验证冻结/幂等/回滚（治理四表由 v60 迁移建立，不再手工补建）──
  const file2 = writeCsv(dir, 'dcs-b8-002.csv', csvRows([
    ['2024-02-01T00:00:00', 20],
    ['2024-02-01T00:10:00', 21],
  ]));
  const report2 = await service.importFile({
    filePath: file2,
    layout: 'wide',
    operatorName: ACTOR_NAME,
    operatorUserId: ACTOR_USER_ID,
    mappingPlan: buildPlan(0),
  });
  assert.strictEqual(report2.mappingFreeze.frozen, true);
  assert.strictEqual(report2.mappingFreeze.reason, null);
  const receiptRow = db.prepare('SELECT * FROM historian_import_mapping_receipts WHERE batch_id=?').get(report2.batchId);
  assert.ok(receiptRow, 'schema 就绪后，导入必须在同一事务内留下冻结回执');
  assert.strictEqual(receiptRow.profile_id, PROFILE_ID);
  assert.strictEqual(receiptRow.auto_apply_count, 1);
  assert.strictEqual(receiptRow.operator_user_id, ACTOR_USER_ID);
  console.log('  ✓ WIRE-03 schema 就绪后，importFile() 在同一事务内真实冻结映射计划');

  // 幂等：同一批次不可能被冻结两次（本路径已被 dup-sha 挡在更前面，这里直接对
  // 仓储层做同批次重放，验证幂等分支而不是覆盖分支）。
  const { MappingRevisionRepository } = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
  const { MappingRevisionService } = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
  const auditSink = {
    write(event) {
      const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
      auditRepository.writeAuditLog({
        action_code: event.actionCode,
        action_target_type: event.targetType,
        action_target_uuid: event.targetId,
        operator_name: event.actor.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    },
  };
  const replayService = new MappingRevisionService(new MappingRevisionRepository(db), auditSink);
  const replay = replayService.freezeImportReceipt({
    idempotency_key: `import-batch-${report2.fileSha256}`,
    batch_id: report2.batchId,
    mapping_plan: buildPlan(0),
  }, { userId: ACTOR_USER_ID, operatorName: ACTOR_NAME });
  assert.strictEqual(replay.idempotent, true);
  const receiptCountForBatch2 = db.prepare('SELECT COUNT(*) AS n FROM historian_import_mapping_receipts WHERE batch_id=?').get(report2.batchId).n;
  assert.strictEqual(receiptCountForBatch2, 1, '同一批次重放冻结不得产生第二条冻结记录');
  console.log('  ✓ WIRE-04 同一批次重复冻结走幂等回读，不产生第二条冻结记录');

  // ── 场景 3：导入事务失败（冻结校验不通过）时，批次回执一并回滚 ─────────────
  const file3 = writeCsv(dir, 'dcs-b8-003.csv', csvRows([
    ['2024-03-01T00:00:00', 30],
  ]));
  const staleBatchCountBefore = db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n;
  await assert.rejects(() => service.importFile({
    filePath: file3,
    layout: 'wide',
    operatorName: ACTOR_NAME,
    operatorUserId: ACTOR_USER_ID,
    // mapping_revision=5 与 source_profiles.current_mapping_revision(0) 不一致 → MAPREV_PLAN_STALE
    mappingPlan: buildPlan(5),
  }), /映射版本冻结失败/);
  const staleBatchCountAfter = db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n;
  assert.strictEqual(staleBatchCountAfter, staleBatchCountBefore, '冻结失败必须使批次回执一并回滚，不留半闭环批次');
  const orphanReceipt = db.prepare(`SELECT r.* FROM historian_import_mapping_receipts r
    LEFT JOIN historian_import_batches b ON b.batch_id = r.batch_id WHERE b.batch_id IS NULL`).all();
  assert.strictEqual(orphanReceipt.length, 0);
  console.log('  ✓ WIRE-05 冻结校验失败（计划过期）使导入事务整体回滚，无孤立批次/回执');

  // 用同一份文件、修正后的合法计划重新导入应当成功——证明上面确实是整体回滚
  // （而不是留下一个占位批次挡住 UNIQUE(file_sha256) 导致误判"看似回滚"）。
  const report3 = await service.importFile({
    filePath: file3,
    layout: 'wide',
    operatorName: ACTOR_NAME,
    operatorUserId: ACTOR_USER_ID,
    mappingPlan: buildPlan(0),
  });
  assert.strictEqual(report3.mappingFreeze.frozen, true);
  console.log('  ✓ WIRE-06 回滚后同一文件可重新导入并成功冻结，确认此前确为整体回滚');

  // ── 场景 4：无 profile / 无 mappingPlan 的旧兼容导入 → LEGACY_UNSCOPED 真实落库 ──
  // 用旧全局 exact 映射（historian_tag_mappings）让至少一行真实映射成功，
  // 这样"记录实际生效的映射"才有非空内容可验证，而不仅仅是退化到空集分支。
  db.prepare(`INSERT INTO historian_tag_mappings(tag_name, field_code, scale_factor, offset_value, enabled)
    VALUES ('T1','temp_a',1,0,1)`).run();
  const file4 = writeCsv(dir, 'legacy-004.csv', csvRows([
    ['2024-04-01T00:00:00', 40],
  ]));
  const report4 = await service.importFile({
    filePath: file4,
    layout: 'wide',
    operatorName: ACTOR_NAME,
    operatorUserId: ACTOR_USER_ID,
    // 故意不传 mappingPlan：模拟无已发布 source profile 的旧兼容导入路径。
  });
  assert.strictEqual(report4.mappingFreeze.frozen, true);
  assert.strictEqual(report4.mappingFreeze.scope, 'LEGACY_UNSCOPED');
  const legacyReceipt = db.prepare('SELECT * FROM historian_import_mapping_receipts WHERE batch_id=?').get(report4.batchId);
  assert.ok(legacyReceipt, '旧兼容路径也必须真实落一条冻结记录，不能只在报告里声明');
  assert.strictEqual(legacyReceipt.mapping_scope, 'LEGACY_UNSCOPED');
  assert.strictEqual(legacyReceipt.profile_id, null);
  assert.strictEqual(legacyReceipt.profile_version, null);
  assert.strictEqual(legacyReceipt.mapping_revision, null);
  assert.strictEqual(legacyReceipt.operator_user_id, ACTOR_USER_ID);
  const legacyPlan = JSON.parse(legacyReceipt.mapping_plan_json);
  assert.strictEqual(legacyPlan.scope, 'LEGACY_UNSCOPED');
  // 旧全局 exact 映射（historian_tag_mappings: T1→temp_a）实际生效，快照必须如实记录，
  // 而不是因为"没有 mappingPlan"就退化成空集。
  assert.deepStrictEqual(legacyPlan.applied_mappings, [
    { raw_tag: 'T1', field_code: 'temp_a', scale_factor: 1, offset_value: 0 },
  ]);
  assert.strictEqual(legacyPlan.summary.auto_apply, 1);
  console.log('  ✓ WIRE-07 无 profile 的旧兼容导入真实落一条 mapping_scope=LEGACY_UNSCOPED 回执（三元组为 NULL，实际映射如实记录）');

  // ── 场景 5：LEGACY_UNSCOPED 回执可被按作用域检索到（本次扩 schema 的全部目的）──
  const { MappingRevisionRepository: Repo2 } = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
  const { MappingRevisionService: Svc2 } = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
  const listService = new Svc2(new Repo2(db), auditSink);
  const legacyList = listService.listReceiptsByScope('LEGACY_UNSCOPED');
  assert.ok(legacyList.some(r => r.batch_id === report4.batchId),
    'listReceiptsByScope 必须能检索到 LEGACY_UNSCOPED 回执——否则"无作用域"事实虽落库仍不可见');
  for (const r of legacyList) {
    assert.strictEqual(r.mapping_scope, 'LEGACY_UNSCOPED');
    assert.strictEqual(r.profile_id, null);
  }
  const scopedList = listService.listReceiptsByScope('SCOPED');
  assert.ok(scopedList.some(r => r.batch_id === report2.batchId));
  assert.ok(!scopedList.some(r => r.batch_id === report4.batchId));
  console.log('  ✓ WIRE-08 previewImpact 之外的按作用域检索通道能找到 LEGACY_UNSCOPED 回执，SCOPED/LEGACY 互不混淆');

  // ── 场景 6：LEGACY_UNSCOPED 回执重放同一 idempotency_key 走幂等，不产生第二条 ──
  const legacyReplay = listService.freezeImportReceipt({
    idempotency_key: `import-batch-${report4.fileSha256}`,
    mapping_scope: 'LEGACY_UNSCOPED',
    batch_id: report4.batchId,
    mapping_plan: legacyPlan,
  }, { userId: ACTOR_USER_ID, operatorName: ACTOR_NAME });
  assert.strictEqual(legacyReplay.idempotent, true);
  const legacyReceiptCount = db.prepare('SELECT COUNT(*) AS n FROM historian_import_mapping_receipts WHERE batch_id=?').get(report4.batchId).n;
  assert.strictEqual(legacyReceiptCount, 1, 'LEGACY_UNSCOPED 回执重放不得产生第二条冻结记录');
  console.log('  ✓ WIRE-09 LEGACY_UNSCOPED 回执重放走幂等回读，不产生第二条冻结记录');

  // ── 场景 7：违反作用域守恒的写入被数据库 CHECK 拒绝（守恒不靠调用方约定）──────
  const file5 = writeCsv(dir, 'legacy-005.csv', csvRows([
    ['2024-05-01T00:00:00', 50],
  ]));
  const report5 = await service.importFile({
    filePath: file5,
    layout: 'wide',
    operatorName: ACTOR_NAME,
    operatorUserId: ACTOR_USER_ID,
  });
  assert.throws(() => {
    db.prepare(`INSERT INTO historian_import_mapping_receipts
      (batch_id, idempotency_key, request_sha256, mapping_scope, profile_id, profile_version, mapping_revision,
       mapping_plan_json, mapping_plan_sha256, auto_apply_count, needs_confirmation_count, blocked_count,
       operator_user_id, operator_name, frozen_at)
      VALUES (?, ?, ?, 'SCOPED', NULL, NULL, NULL, '{}', 'x', 0, 0, 0, ?, ?, ?)`).run(
      report5.batchId + 100000, 'check-violation-probe-key', 'deadbeef', ACTOR_USER_ID, ACTOR_NAME, new Date().toISOString(),
    );
  }, /CHECK constraint failed/i, 'SCOPED 却缺 profile 三元组必须被数据库 CHECK 拒绝，守恒不能只靠服务层约定');
  console.log('  ✓ WIRE-10 违反作用域守恒的写入（SCOPED 但 profile 三元组为空）被数据库 CHECK 拒绝');
}
