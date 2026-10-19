'use strict';
/**
 * TC64-EVIDENCE-REACH —— V6.4 D1：权威证据快照从零到一
 *
 * 必须证明的是**可达性**，不是"service 存在"：空库 → historian 回执与样本 → 过程窗与原料批 →
 * 确认生产批次 → 由已确认批次建任务 → **同事务自动发布权威快照** → 工艺组态的下拉查询能查到它。
 * 夹具直插一行 production_evidence_snapshots 不算数，故本门全程只调用真实服务。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

const PROCESS = 'needle_coke';
const BATCH_ID = 'tc64-batch-001';
const WIN_ID = 'tc64-win-001';
const LOT_ID = 'tc64-lot-001';
const WIN_START = '2026-07-01T00:00:00';
const WIN_END = '2026-07-01T06:00:00';
const FIELD = 'tc64_reactor_temp';
const UNIT = '℃';
const VALUE = 512.5;

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v64-d1-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'd1.db'));
  const db = database.getDatabase();

  const { batchAssemblyService } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));
  const { productionBatchTaskService } = require(path.join(root, 'dist', 'services', 'production-batch-task-service'));

  // ── 空态：一行快照都没有 ────────────────────────────────────────────────
  check('起点确实是空库（没有任何权威快照）', () => {
    const n = db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots').get().n;
    assert.strictEqual(n, 0, `起点应无快照，实际 ${n}`);
  });

  // ── ① historian 回执 + 样本 ─────────────────────────────────────────────
  db.prepare(`INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit, field_category)
              VALUES (?,?,?,?,?)`).run(FIELD, 'TC64 反应温度', PROCESS, UNIT, 'process');
  const tc64FileSha = crypto.createHash('sha256').update('tc64.xlsx').digest('hex');
  const importBatchId = Number(db.prepare(
    `INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, process_code)
     VALUES ('tc64.xlsx', ?, 1, 'imported', ?)`)
    .run(tc64FileSha, PROCESS).lastInsertRowid);
  require('./helpers/canonical-historian-fixture')(db, {
    batchId: importBatchId, processCode: PROCESS, fieldCode: FIELD,
    readings: [{ sampledAt: WIN_START.slice(0, 19), value: VALUE }],
  });

  // ── ② 生产批次 + 过程窗 + 原料批 + 质量评估 ─────────────────────────────
  db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, start_time, end_time, status, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(BATCH_ID, PROCESS, 'production', 'TC64-BN-001', WIN_START, WIN_END, 'draft', WIN_START, WIN_START);
  db.prepare(`INSERT INTO batch_process_windows (id, batch_id, process_code, window_start, window_end, window_type, confidence, alignment_method, created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(WIN_ID, BATCH_ID, PROCESS, WIN_START, WIN_END, 'steady', 0.9, 'manual', WIN_START);
  db.prepare(`INSERT INTO material_lots (id, material_code, material_name, created_at) VALUES (?,?,?,?)`)
    .run(LOT_ID, LOT_ID, 'TC64 原料', WIN_START);
  db.prepare(`INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, created_at)
              VALUES (?,?,?,?)`).run(BATCH_ID, LOT_ID, 'feed', WIN_START);
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
              VALUES (?,?,?,?,?,?,?)`)
    .run(`assess-${BATCH_ID}`, 'batch', BATCH_ID, BATCH_ID, 'A', 'PASS', WIN_START);

  // ── ③ 血缘：一条与窗口锚点对齐的观测记录 ────────────────────────────────
  // 单样本窗口下窗口均值 == 该样本值，故任务事实与血缘可逐项互证（值/单位/时刻/批次/工艺）。
  db.prepare(`INSERT INTO data_lineage_records
      (id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status,
       quality_grade, quality_code, current_value_json, original_value_json, unit, timestamp,
       batch_id, import_batch_id, source_system, source_file_sha256, source_locator,
       source_declared_by, source_declared_at, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('tc64-lin-001', 'import_batch', String(importBatchId), FIELD, 'OBSERVED', 'FILE', 'VERIFIED',
      'A', 'GOOD', JSON.stringify(VALUE), JSON.stringify(VALUE), UNIT, WIN_START,
      BATCH_ID, importBatchId, 'historian', tc64FileSha, 'tc64.xlsx!A1',
      'TC64 管理员', WIN_START, WIN_START);

  // ── ④ 确认生产批次 ──────────────────────────────────────────────────────
  let confirmError = null;
  try {
    batchAssemblyService.confirmBatch({
      batchId: BATCH_ID, processWindowId: WIN_ID, materialLotIds: [LOT_ID],
      labLineageIds: [], productBatchId: null, confidence: 0.9, note: 'TC64 D1',
    }, 'TC64 管理员');
  } catch (e) { confirmError = e; }
  check('生产批次可确认（六步链走到装配确认）', () => {
    assert.strictEqual(confirmError, null, `确认失败：${confirmError && (confirmError.message || confirmError)}`);
    const status = db.prepare('SELECT status FROM production_batches WHERE id=?').get(BATCH_ID).status;
    assert.strictEqual(status, 'confirmed');
  });

  // ── ⑤ 由已确认批次建任务 → 同事务自动发布快照 ───────────────────────────
  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active)
              VALUES (910, 'tc64_admin', 'TC64 管理员', 'x', 'admin', 1)`).run();
  // 业务职责授权：权威快照的发布要过 governance_acl_grants。这一层此前没有任何写入路径
  // （grantAccess 零调用者），D1 补上了 admin 具名入口；这里走真实服务，不直插表。
  const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
  let grantError = null;
  try {
    governanceService.grantAccess(
      { userId: 910, name: 'TC64 管理员', role: 'admin' }, 910, 'PROCESS_ENGINEER',
      {
        action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: BATCH_ID,
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', BATCH_ID),
      },
    );
  } catch (e) { grantError = e; }
  check('业务职责可被授予（此前 grantAccess 零调用者，整层不可达）', () => {
    assert.strictEqual(grantError, null, `授权失败：${grantError && (grantError.message || grantError)}`);
    const n = db.prepare("SELECT COUNT(*) AS n FROM governance_acl_grants WHERE user_id=910 AND revoked_at IS NULL").get().n;
    assert.strictEqual(n, 1);
  });

  let created = null;
  let createError = null;
  try {
    created = productionBatchTaskService.create({
      batch_id: BATCH_ID, creator_name: 'TC64 管理员', creator_user_id: 910, creator_role: 'admin',
      responsible_user_id: 910, executor_user_id: 910,
    });
  } catch (e) { createError = e; }

  check('由已确认批次建任务成功且回报快照 id', () => {
    assert.strictEqual(createError, null, `建任务失败：${createError && (createError.message || createError)}`);
    assert.ok(created && created.task_id > 0, '应返回任务 id');
    assert.ok(created.evidence_snapshot_id, '建任务必须同事务回报权威快照 id');
  });

  check('权威快照真的落库且是 v2 契约', () => {
    const row = db.prepare(`SELECT id, snapshot_contract_version, snapshot_status, process_code, batch_id, artifact_uid
                            FROM production_evidence_snapshots`).get();
    assert.ok(row, '必须有且只有真实发布出来的快照行');
    assert.strictEqual(row.snapshot_contract_version, 2);
    assert.strictEqual(row.snapshot_status, 'VALID');
    assert.strictEqual(row.process_code, PROCESS);
    assert.strictEqual(row.batch_id, BATCH_ID);
    assert.ok(row.artifact_uid, '快照必须挂上 EVIDENCE_SNAPSHOT 工件锚');
  });

  check('四个根锚已被登记为 ACTIVE 工件（此前全仓库无任何路径登记过）', () => {
    const kinds = db.prepare(`SELECT kind, COUNT(*) AS n FROM artifact_versions
                              WHERE status='ACTIVE' GROUP BY kind`).all();
    const map = new Map(kinds.map(k => [k.kind, k.n]));
    for (const kind of ['GRAPH_REVISION', 'FIELD_SEMANTIC_SET', 'UNIT_SET', 'CONSTRAINT_SET']) {
      assert.ok((map.get(kind) || 0) >= 1, `${kind} 必须有 ACTIVE 版本，否则快照根本无从发布`);
    }
  });

  check('工艺组态的下拉查询能查到该快照（可达性，而非只是落库）', () => {
    const rows = db.prepare(`SELECT id FROM production_evidence_snapshots
                             WHERE process_code=? AND snapshot_status='VALID' AND snapshot_contract_version=2
                             ORDER BY created_at DESC`).all(PROCESS);
    assert.ok(rows.length >= 1, '按工艺筛选必须能查到刚发布的快照，否则下拉仍然是空的');
  });

  check('自动发布留下了可审计的痕迹', () => {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_EVIDENCE_SNAPSHOT_AUTOPUBLISHED'`).get().n;
    assert.strictEqual(n, 1, '自动发布必须写审计，否则"谁在什么时候冻结了什么"无从追');
  });

  check('幂等：同批次重复建任务不重复发布快照', () => {
    const again = productionBatchTaskService.create({
      batch_id: BATCH_ID, creator_name: 'TC64 管理员', creator_user_id: 910, creator_role: 'admin',
      responsible_user_id: 910, executor_user_id: 910,
    });
    assert.strictEqual(again.reused, true, '同批次同用途应复用既有任务');
    const n = db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots').get().n;
    assert.strictEqual(n, 1, `快照不得重复发布，实际 ${n} 行`);
  });

  // ── fail-closed：快照被阻断时任务不得留下 ───────────────────────────────
  check('快照被阻断时整包回滚，不留"任务已建、证据未冻结"的中间态', () => {
    const otherBatch = 'tc64-batch-blocked';
    db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, start_time, end_time, status, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(otherBatch, PROCESS, 'production', 'TC64-BN-002', WIN_START, WIN_END, 'confirmed', WIN_START, WIN_START);
    db.prepare(`INSERT INTO batch_process_windows (id, batch_id, process_code, window_start, window_end, window_type, confidence, alignment_method, created_at)
                VALUES (?,?,?,?,?,?,?,?,?)`)
      .run('tc64-win-blocked', otherBatch, PROCESS, WIN_START, WIN_END, 'steady', 0.9, 'manual', WIN_START);
    // 故意不给这批次任何血缘：快照必然 BLOCKED。
    const before = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
    let threw = null;
    try {
      productionBatchTaskService.create({
        batch_id: otherBatch, creator_name: 'TC64 管理员', creator_user_id: 910, creator_role: 'admin',
        responsible_user_id: 910, executor_user_id: 910,
      });
    } catch (e) { threw = e; }
    assert.ok(threw, '快照无法发布时必须抛错，不得静默建出没有证据的任务');
    const after = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
    assert.strictEqual(after, before, '被阻断后任务行数必须不变（整包回滚）');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-EVIDENCE-REACH：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });
