'use strict';
/**
 * TC64-AGG-LINEAGE —— V6.4 O64-1 / O64-3：多样本窗口下「由已确认批次建任务」必须可达。
 *
 * 修复前的结构性事实：`fillTaskFromWindowStats()` 把过程窗内的**均值**写成任务事实，而 C1 的
 * 权威快照要求每条任务事实都能找到一条**值、单位、时刻全等**的血缘。只有"窗内恰好一个样本"
 * 时均值等于样本值，两者才自然对得上——D1 的门正是用单样本窗口证明链路可达的。窗内多个样本
 * 才是现场常态，那时均值与任何一条原始样本都不相等，快照必然 `C1_LINEAGE_MISSING` /
 * `C1_FACT_INVALID`，这条产品主路径在常态下 100% 不可用。
 *
 * 本门刻意造**三个样本、且均值不等于任何一条样本值**的窗口——这就是修复前必然失败的场景，
 * 第一条断言先把它证明成立，否则本门证明不了任何东西。
 *
 * 选定路线是「给聚合值生成自己的派生血缘」，不是「放弃 D1 的中间态禁令」：
 * 放开中间态并不解决问题，多样本窗口照样拿不到有效快照，只是把失败推后。
 *
 * 用法：npx electron --no-sandbox test/v64-o64-3-window-aggregate-lineage.js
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
const BATCH_ID = 'o643-batch-001';
const WIN_ID = 'o643-win-001';
const LOT_ID = 'o643-lot-001';
const WIN_START = '2026-07-02T00:00:00';
const WIN_END = '2026-07-02T06:00:00';
const FIELD = 'o643_reactor_temp';
const UNIT = '℃';
// 三个样本，均值 103 不等于其中任何一个——修复前这正是"结构上不可得"的那种窗口。
const SAMPLES = [
  ['2026-07-02T00:30:00', 100],
  ['2026-07-02T03:00:00', 102],
  ['2026-07-02T05:30:00', 107],
];
const MEAN = (100 + 102 + 107) / 3;

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v64-o643-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'o643.db'));
  const db = database.getDatabase();

  const { batchAssemblyService } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));
  const { productionBatchTaskService } = require(path.join(root, 'dist', 'services', 'production-batch-task-service'));
  const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
  const { recordAggregateFileLineage } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
  const aggLineage = require(path.join(root, 'dist', 'services', 'window-aggregate-lineage-service'));
  const gate = require(path.join(root, 'dist', 'services', 'production-evidence-gate-service'));

  // ── ① 导入回执 + 三个样本 + 字段字典 ────────────────────────────────────
  db.prepare(`INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit, field_category)
              VALUES (?,?,?,?,?)`).run(FIELD, 'O64-3 反应温度', PROCESS, UNIT, 'process');
  const o643FileSha = crypto.createHash('sha256').update('o643.xlsx').digest('hex');
  const importBatchId = Number(db.prepare(
    `INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, process_code)
     VALUES ('o643.xlsx', ?, 3, 'imported', ?)`)
    .run(o643FileSha, PROCESS).lastInsertRowid);
  require('./helpers/canonical-historian-fixture')(db, {
    batchId: importBatchId, processCode: PROCESS, fieldCode: FIELD,
    readings: SAMPLES.map(([sampledAt, value]) => ({ sampledAt: sampledAt.slice(0, 19), value })),
  });

  check('前置：窗内确有多个样本，且均值不等于任何一条原始样本值（这正是修复前不可得的场景）', () => {
    const reader = require(path.join(root, 'dist', 'services', 'authorized-historian-reader'))
      .createProcessHistorianReader(db, { processCode: PROCESS, purpose: 'task' });
    const rows = reader.readFieldSeries({ fieldCode: FIELD, start: WIN_START.slice(0, 19), end: WIN_END.slice(0, 19), pageSize: 10 }).points;
    assert.strictEqual(rows.length, 3, `窗内样本数应为 3，实际 ${rows.length}——单样本窗口证明不了本门`);
    for (const row of rows) {
      assert.notStrictEqual(row.value, MEAN, `样本值 ${row.value} 恰等于均值，夹具退化成单样本等价情形`);
    }
  });

  // ── ② 上游血缘走真实导入登记服务（不直插表）───────────────────────────
  const lineageResult = recordAggregateFileLineage({
    batchId: importBatchId,
    fileName: 'o643.xlsx',
    fileSha256: 'o643sha',
    sourceSystem: 'DCS_FILE_EXPORT',
    declaredBy: 'O64-3 管理员',
    declaredAt: WIN_START,
    qualityCode: 'GOOD',
    qualityGrade: 'A',
    fields: [{ fieldCode: FIELD, tag: 'TI-1001', firstTimestamp: SAMPLES[0][0] }],
  }, db);

  check('上游导入回执血缘由真实服务登记（聚合级：一字段一行，不逐点建行）', () => {
    assert.strictEqual(lineageResult.records, 1, `应登记 1 行，实际 ${lineageResult.records}：${JSON.stringify(lineageResult.skipped)}`);
    const row = db.prepare(`SELECT value_kind, verification_status, current_value_json, batch_id
      FROM data_lineage_records WHERE entity_type='import_batch' AND field_code=?`).get(FIELD);
    assert.ok(row, '导入回执血缘必须存在');
    assert.strictEqual(row.value_kind, 'OBSERVED');
    // 关键事实：回执聚合行既不带值也不带生产批次，本来就不可能与任何任务事实"值全等"。
    assert.strictEqual(JSON.parse(row.current_value_json), null, '回执聚合行本就不带具体值');
    assert.strictEqual(row.batch_id, null, '回执聚合行本就不绑生产批次');
  });

  // ── ③ 生产批次 / 过程窗 / 原料批 / 质量评估 → 确认锁定 ──────────────────
  db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, start_time, end_time, status, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(BATCH_ID, PROCESS, 'production', 'O643-BN-001', WIN_START, WIN_END, 'draft', WIN_START, WIN_START);
  db.prepare(`INSERT INTO batch_process_windows (id, batch_id, process_code, window_start, window_end, window_type, confidence, alignment_method, created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(WIN_ID, BATCH_ID, PROCESS, WIN_START, WIN_END, 'steady', 0.9, 'manual', WIN_START);
  db.prepare('INSERT INTO material_lots (id, material_code, material_name, created_at) VALUES (?,?,?,?)')
    .run(LOT_ID, LOT_ID, 'O64-3 原料', WIN_START);
  db.prepare(`INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, created_at)
              VALUES (?,?,?,?)`).run(BATCH_ID, LOT_ID, 'feed', WIN_START);
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
              VALUES (?,?,?,?,?,?,?)`)
    .run(`assess-${BATCH_ID}`, 'batch', BATCH_ID, BATCH_ID, 'A', 'PASS', WIN_START);

  let confirmError = null;
  try {
    batchAssemblyService.confirmBatch({
      batchId: BATCH_ID, processWindowId: WIN_ID, materialLotIds: [LOT_ID],
      labLineageIds: [], productBatchId: null, confidence: 0.9, note: 'O64-3',
    }, 'O64-3 管理员');
  } catch (e) { confirmError = e; }
  check('生产批次可由具名操作者确认锁定（派生血缘的核验凭据就是这次确认）', () => {
    assert.strictEqual(confirmError, null, `确认失败：${confirmError && (confirmError.message || confirmError)}`);
    const row = db.prepare('SELECT status, locked_by, locked_at, data_quality_grade FROM production_batches WHERE id=?').get(BATCH_ID);
    assert.strictEqual(row.status, 'confirmed');
    assert.ok(row.locked_by && row.locked_at, '确认必须留下锁定人与锁定时刻');
    assert.strictEqual(row.data_quality_grade, 'A');
  });

  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active)
              VALUES (920, 'o643_admin', 'O64-3 管理员', 'x', 'admin', 1)`).run();
  governanceService.grantAccess(
    { userId: 920, name: 'O64-3 管理员', role: 'admin' }, 920, 'PROCESS_ENGINEER',
    { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: BATCH_ID,
      scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', BATCH_ID) },
  );

  // ── ④ 建任务 → 同事务发布权威快照（修复前这一步必然抛错）────────────────
  let created = null;
  let createError = null;
  try {
    created = productionBatchTaskService.create({
      batch_id: BATCH_ID, creator_name: 'O64-3 管理员', creator_user_id: 920, creator_role: 'admin',
      responsible_user_id: 920, executor_user_id: 920,
    });
  } catch (e) { createError = e; }

  check('多样本窗口下由已确认批次建任务成功，并同事务发布权威快照', () => {
    assert.strictEqual(createError, null, `建任务失败：${createError && (createError.message || createError)}`);
    assert.ok(created && created.task_id > 0, '应返回任务 id');
    assert.ok(created.evidence_snapshot_id, '必须同事务回报权威快照 id');
  });

  check('任务事实确实是均值（不是某一条原始样本）', () => {
    const row = db.prepare('SELECT actual_value, unit, sampled_at FROM task_process_metric_values WHERE task_id=? AND field_code=?')
      .get(created.task_id, FIELD);
    assert.ok(row, '任务事实必须落库');
    assert.ok(Math.abs(row.actual_value - MEAN) < 1e-9, `任务事实应为均值 ${MEAN}，实际 ${row.actual_value}`);
    assert.strictEqual(row.sampled_at, WIN_START, '窗统计任务事实的时刻取窗口起点');
  });

  check('聚合值有自己的 CALCULATED 派生血缘：值/单位/时刻/批次逐项与任务事实对齐', () => {
    const rows = aggLineage.describeWindowAggregateLineage(db, created.task_id, FIELD);
    assert.strictEqual(rows.length, 1, `派生血缘应恰有一条，实际 ${rows.length}`);
    const row = rows[0];
    assert.strictEqual(row.value_kind, 'CALCULATED', '聚合值不得再冒充 OBSERVED');
    assert.strictEqual(row.verification_status, 'VERIFIED');
    assert.strictEqual(row.unit, UNIT);
    assert.strictEqual(row.timestamp, WIN_START);
    assert.strictEqual(row.batch_id, BATCH_ID);
    const stored = db.prepare('SELECT current_value_json FROM data_lineage_records WHERE id=?').get(row.lineage_id);
    assert.ok(Math.abs(JSON.parse(stored.current_value_json) - MEAN) < 1e-9, '派生血缘的值必须就是那个均值');
  });

  check('派生血缘连回上游回执聚合行，并把样本数与窗口写进变换参数（不逐点建行）', () => {
    const row = aggLineage.describeWindowAggregateLineage(db, created.task_id, FIELD)[0];
    assert.strictEqual(row.upstream_ids.length, 1, '应有且只有一条上游边（回执 × 字段聚合行）');
    const upstream = db.prepare('SELECT entity_type, import_batch_id FROM data_lineage_records WHERE id=?').get(row.upstream_ids[0]);
    assert.strictEqual(upstream.entity_type, 'import_batch');
    assert.strictEqual(upstream.import_batch_id, importBatchId);
    const edge = db.prepare('SELECT transformation_type, parameters_json FROM data_transformations WHERE output_lineage_id=?')
      .get(row.lineage_id);
    assert.strictEqual(edge.transformation_type, 'window_aggregate');
    const params = JSON.parse(edge.parameters_json);
    assert.strictEqual(params.statistic, 'mean');
    assert.strictEqual(params.sample_count, 3, '参与聚合的样本数必须留痕，否则无法复算');
    assert.strictEqual(params.window_start, WIN_START);
    assert.strictEqual(params.window_end, WIN_END);
    const points = db.prepare("SELECT COUNT(*) AS n FROM data_lineage_records WHERE field_code=? AND entity_type='historian_sample'").get(FIELD).n;
    assert.strictEqual(points, 0, '不得逐样本建血缘行（违反全局裁定 4）');
  });

  check('派生血缘经 data_usage_links 挂在该任务上，用途显式为窗口聚合事实', () => {
    const row = aggLineage.describeWindowAggregateLineage(db, created.task_id, FIELD)[0];
    const link = db.prepare('SELECT consumer_type, consumer_id, purpose FROM data_usage_links WHERE lineage_id=?').get(row.lineage_id);
    assert.ok(link, '派生血缘必须被任务消费，否则 C1 根本看不见它');
    assert.strictEqual(link.consumer_type, 'task');
    assert.strictEqual(link.consumer_id, String(created.task_id));
    assert.strictEqual(link.purpose, 'window_aggregate_fact');
  });

  check('快照事实取的就是那条派生血缘（不是回执行、也不是猜的）', () => {
    const derived = aggLineage.describeWindowAggregateLineage(db, created.task_id, FIELD)[0];
    const facts = gate.collectAuthoritativeSnapshotFactsV2(db, {
      task_id: created.task_id, batch_id: BATCH_ID,
      evidence_window: { start: WIN_START, end: WIN_END, timezone: 'UTC' },
    });
    assert.strictEqual(facts.ok, true, `事实收集不应被阻断：${JSON.stringify(facts.reasons || [])}`);
    const fact = facts.value.facts.find(f => f.field_code === FIELD);
    assert.ok(fact, '快照事实里必须有该字段');
    assert.strictEqual(fact.lineage_id, derived.lineage_id, '快照事实必须锚在派生血缘上');
    assert.strictEqual(fact.verification_status, 'VERIFIED');
  });

  check('降级留痕：派生血缘的逐字段结果写进了建任务审计', () => {
    const row = db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='PRODUCTION_BATCH_TASK_CREATED'
                            ORDER BY id DESC LIMIT 1`).get();
    assert.ok(row, '建任务必须有审计行');
    const detail = JSON.parse(row.detail_json);
    assert.ok(Array.isArray(detail.window_aggregate_lineage), '审计里必须能看到派生血缘的登记结果');
    const summary = detail.window_aggregate_lineage[0];
    assert.ok(summary && summary.recorded >= 1 && summary.verified >= 1,
      `审计应记录已登记/已核验条数，实际 ${JSON.stringify(summary)}`);
  });

  // ── ⑤ 反例：把派生血缘拿掉，快照收集必须重新阻断在 C1_LINEAGE_MISSING ──
  check('反例：删掉派生血缘后事实收集必须阻断（证明是它在起作用，不是别的东西顺手让门过了）', () => {
    const derived = aggLineage.describeWindowAggregateLineage(db, created.task_id, FIELD)[0];
    db.prepare('DELETE FROM data_usage_links WHERE lineage_id=?').run(derived.lineage_id);
    try {
      const facts = gate.collectAuthoritativeSnapshotFactsV2(db, {
        task_id: created.task_id, batch_id: BATCH_ID,
        evidence_window: { start: WIN_START, end: WIN_END, timezone: 'UTC' },
      });
      assert.strictEqual(facts.ok, false, '没有派生血缘时必须阻断');
      const codes = (facts.reasons || []).map(r => r.code);
      // 剩下的候选只有导入回执聚合行（它以 production_batch_task_context 被任务消费），
      // 那行既不带值也不绑批次、且从未被核验——原因码落在 C1_LINEAGE_* 一族即可，
      // 不锁死具体某一个：换成"回执行恰好也能匹配"才是本条要防的退化。
      assert.ok(codes.length > 0 && codes.every(c => /^C1_(LINEAGE_|FACT_INVALID)/.test(c)),
        `原因码应全部落在血缘不足一族，实际 ${codes.join(',')}`);
    } finally {
      db.prepare(`INSERT INTO data_usage_links (lineage_id, consumer_type, consumer_id, purpose, created_at)
                  VALUES (?,?,?,?,?)`).run(derived.lineage_id, 'task', String(created.task_id), 'window_aggregate_fact', WIN_START);
    }
  });

  // ── ⑥ 反例：核验凭据不足时不许自称 VERIFIED ────────────────────────────
  check('反例：批次未确认锁定时，派生血缘只能是 UNVERIFIED（凭据不齐不许自称已核验）', () => {
    const draftBatch = 'o643-batch-draft';
    db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, start_time, end_time, status, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(draftBatch, PROCESS, 'production', 'O643-BN-002', WIN_START, WIN_END, 'draft', WIN_START, WIN_START);
    const out = aggLineage.recordWindowAggregateLineage(db, [{
      field_code: FIELD, unit: UNIT, value: 111.5, sampled_at: WIN_START, sample_count: 3, source_kind: 'PRODUCT_RESULT',
    }], {
      taskId: created.task_id, productionBatchId: draftBatch,
      window: { start: WIN_START, end: WIN_END, windowId: null },
      upstreamImportBatchIds: [importBatchId], statistic: 'mean', performedBy: 'O64-3 管理员',
    });
    assert.strictEqual(out.recorded.length, 1);
    assert.strictEqual(out.recorded[0].verification_status, 'UNVERIFIED');
    assert.ok(out.skipped.some(s => /未确认锁定/.test(s.reason)), `降级原因必须如实回报，实际 ${JSON.stringify(out.skipped)}`);
  });

  check('反例：没有任何上游回执血缘时不建变换边，也不许自称已核验', () => {
    const orphanField = 'o643_orphan_temp';
    db.prepare(`INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit, field_category)
                VALUES (?,?,?,?,?)`).run(orphanField, 'O64-3 无来源字段', PROCESS, UNIT, 'process');
    const out = aggLineage.recordWindowAggregateLineage(db, [{
      field_code: orphanField, unit: UNIT, value: 88.25, sampled_at: WIN_START, sample_count: 2, source_kind: 'STAGE_RESULT',
    }], {
      taskId: created.task_id, productionBatchId: BATCH_ID,
      window: { start: WIN_START, end: WIN_END, windowId: null },
      upstreamImportBatchIds: [importBatchId], statistic: 'mean', performedBy: 'O64-3 管理员',
    });
    assert.strictEqual(out.recorded.length, 1);
    assert.strictEqual(out.recorded[0].verification_status, 'UNVERIFIED', '无来源的聚合值不许自称已核验');
    assert.strictEqual(out.recorded[0].upstream, 0);
    const edges = db.prepare('SELECT COUNT(*) AS n FROM data_transformations WHERE output_lineage_id=?')
      .get(out.recorded[0].lineage_id).n;
    assert.strictEqual(edges, 0, '没有上游就不得编造变换边');
    assert.ok(out.skipped.some(s => /没有导入回执血缘/.test(s.reason)), '必须如实报出"无上游"这个原因');
  });

  check('原始样本的核验状态一个字节都没被改动（不凭空提升上游）', () => {
    const row = db.prepare(`SELECT verification_status FROM data_lineage_records
                            WHERE entity_type='import_batch' AND field_code=?`).get(FIELD);
    assert.strictEqual(row.verification_status, 'UNVERIFIED',
      '回执行仍应是 UNVERIFIED：没人逐条核验过原始样本，派生行的凭据是批次确认这件事');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-AGG-LINEAGE：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(err => { console.error(err); app.exit(1); });
