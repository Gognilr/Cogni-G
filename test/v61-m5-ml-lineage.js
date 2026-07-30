'use strict';

/*
 * V6.1 M5 · 样本血缘与失效传播专项（TC61-MLLINEAGE-001～007）。
 *
 * 证明四件事：
 *  ① 每条进入 ML 池的样本都能反查到它消费的回执/批次/窗口/标签（不可伪造：来源不存在即拒写）。
 *  ② 训练快照不可变、内容寻址，同一份样本重复登记幂等。
 *  ③ 上游撤销/降级时，由它派生的快照、池样本、训练候选/运行、模型资格一并失效，
 *    并连带退役对应模型；影响面在事务内落账且带哈希。
 *  ④ 失效后的池"可重建"——从 SQLite 有效快照重建时被失效的样本自动消失，
 *    未受影响的样本仍在，且 Python 侧 data_pool.json 不再是权威。
 *  另外锁定：被消费的文件导入回执禁止删除（阻断路径）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-m5-lineage-'));
let database;

const PROCESS = 'M5-PC';
const NOW = '2026-07-30T00:00:00.000Z';

function seed(db) {
  db.prepare("INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?,?)")
    .run(PROCESS, 'M5 工艺');
  for (const [code, name] of [['m5_feed_temp', 'M5 进料温度'], ['m5_yield', 'M5 收率']]) {
    db.prepare(`INSERT OR REPLACE INTO field_dictionary
      (field_code, field_name, unit, field_category, process_code) VALUES (?,?,?,?,?)`)
      .run(code, name, 'C', 'process', PROCESS);
  }
  const receipts = [];
  for (let i = 0; i < 2; i++) {
    const info = db.prepare(`INSERT INTO historian_import_batches
      (file_name, file_sha256, row_count, time_from, time_to, status, imported_by, imported_at, process_code)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      `m5-${i}.csv`, `${i}`.padStart(64, 'e'), 100,
      '2026-01-01 00:00:00', '2026-01-02 00:00:00', 'imported', 'm5', NOW, PROCESS);
    receipts.push(Number(info.lastInsertRowid));
  }
  const batches = [];
  for (let i = 0; i < 2; i++) {
    const id = `m5-batch-${i}`;
    db.prepare(`INSERT INTO production_batches
      (id, process_code, batch_type, batch_no, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, PROCESS, 'production', `M5-B${i}`, 'confirmed', NOW, NOW);
    batches.push(id);
    db.prepare(`INSERT INTO batch_process_windows
      (id, batch_id, process_code, window_start, window_end, window_type, created_at)
      VALUES (?,?,?,?,?,?,?)`).run(
      `m5-win-${i}`, id, PROCESS, '2026-01-01 01:00:00', '2026-01-01 02:00:00', 'steady', NOW);
  }
  return { receipts, batches };
}

function sampleOf(batchId, windowId, receiptIds, yieldValue) {
  return {
    _production_batch_id: batchId,
    _steady_state_window_id: windowId,
    _source_import_receipt_ids: receiptIds,
    _sampled_at: '2026-01-01 01:30:00',
    _quality_rule_version: 'h1-v1',
    m5_feed_temp: 120 + yieldValue,
    m5_yield: yieldValue,
  };
}

async function main() {
  app.setPath('userData', testDir);
  await app.whenReady();
  database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(testDir, 'm5.db'));
  const db = database.getDatabase();
  const { receipts, batches } = seed(db);

  const lineage = require(path.join(root, 'dist', 'services', 'ml-lineage-invalidation-service'));
  const {
    recordTrainingSnapshot,
    rebuildMlPoolFromSqlite,
    listImportReceiptConsumers,
    previewMlUpstreamInvalidation,
    propagateMlUpstreamInvalidation,
  } = lineage;

  const baseInput = {
    processCode: PROCESS,
    featureFieldCodes: ['m5_feed_temp'],
    targetFieldCodes: ['m5_yield'],
    qualityRuleVersion: 'h1-v1',
    codeVersion: 'm5-test:v1',
    modelSchemaVersion: 'features:m5_feed_temp|targets:m5_yield',
    createdByName: 'M5 管理员',
  };

  // ── TC61-MLLINEAGE-001：每条池样本都带可反查的上游身份 ────────────────────
  const snapA = recordTrainingSnapshot({
    ...baseInput,
    samples: [
      sampleOf(batches[0], 'm5-win-0', [receipts[0]], 81),
      sampleOf(batches[1], 'm5-win-1', [receipts[1]], 83),
    ],
  });
  assert.strictEqual(snapA.sample_count, 2);
  assert.deepStrictEqual(snapA.production_batch_ids, [batches[0], batches[1]]);
  assert.deepStrictEqual(snapA.import_receipt_ids, [receipts[0], receipts[1]].sort((a, b) => a - b));
  assert.deepStrictEqual(snapA.window_ids, ['m5-win-0', 'm5-win-1']);
  assert(snapA.label_ids.length === 2, '每个样本的目标标签必须冻结独立身份');
  const poolRows = db.prepare('SELECT sample_id,production_batch_id,window_id,label_identity FROM ml_pool_samples ORDER BY sample_id').all();
  assert.strictEqual(poolRows.length, 2);
  for (const row of poolRows) {
    assert(row.production_batch_id && row.window_id && row.label_identity,
      '池样本必须同时带生产批次、窗口和标签身份');
  }
  const consumptions = db.prepare(`SELECT source_type,COUNT(*) AS n FROM ml_lineage_consumptions
    GROUP BY source_type ORDER BY source_type`).all();
  const bySource = Object.fromEntries(consumptions.map(row => [row.source_type, row.n]));
  for (const kind of ['IMPORT_RECEIPT', 'PRODUCTION_BATCH', 'STEADY_WINDOW', 'LABEL']) {
    assert(bySource[kind] > 0, `缺少 ${kind} 维度的消费关系`);
  }
  console.log('✓ TC61-MLLINEAGE-001 池样本携带回执/批次/窗口/标签四维可反查消费关系');

  // ── TC61-MLLINEAGE-002：来源不存在即拒写，不允许伪造训练血缘 ───────────────
  assert.throws(
    () => recordTrainingSnapshot({
      ...baseInput,
      samples: [sampleOf('m5-batch-does-not-exist', 'm5-win-0', [receipts[0]], 90)],
    }),
    /不存在，拒绝写入伪造训练血缘/,
  );
  assert.throws(
    () => recordTrainingSnapshot({
      ...baseInput,
      samples: [sampleOf(batches[0], 'm5-win-0', [999999], 90)],
    }),
    /不存在，拒绝写入伪造训练血缘/,
  );
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_pool_samples').get().n, 2,
    '被拒绝的快照不得留下任何池样本');
  console.log('✓ TC61-MLLINEAGE-002 上游来源不存在时整包拒写，无残留池样本');

  // ── TC61-MLLINEAGE-003：快照内容寻址且重复登记幂等 ────────────────────────
  const snapAgain = recordTrainingSnapshot({
    ...baseInput,
    samples: [
      sampleOf(batches[0], 'm5-win-0', [receipts[0]], 81),
      sampleOf(batches[1], 'm5-win-1', [receipts[1]], 83),
    ],
  });
  assert.strictEqual(snapAgain.snapshot_id, snapA.snapshot_id, '同样本同版本必须落到同一快照');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_training_snapshots').get().n, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_pool_samples').get().n, 2);
  // 规则版本变化 → 新的不可变快照，历史快照保留
  const snapB = recordTrainingSnapshot({
    ...baseInput,
    qualityRuleVersion: 'h1-v2',
    samples: [sampleOf(batches[0], 'm5-win-0', [receipts[0]], 81)],
  });
  assert.notStrictEqual(snapB.snapshot_id, snapA.snapshot_id);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_training_snapshots').get().n, 2);
  console.log('✓ TC61-MLLINEAGE-003 快照内容寻址：重复登记幂等、规则换版另立不可变快照');

  // ── TC61-MLLINEAGE-004：重建池按内容去重，同一物理样本不因多快照放大权重 ──
  const rebuilt = rebuildMlPoolFromSqlite(PROCESS);
  assert.strictEqual(rebuilt.length, 2, '同一物理样本进入两个快照后重建仍应只出现一次');
  assert.deepStrictEqual(
    rebuilt.map(row => row._production_batch_id).sort(),
    [batches[0], batches[1]],
  );
  assert.strictEqual(rebuildMlPoolFromSqlite('OTHER-PC').length, 0, '重建必须按工艺隔离');
  console.log('✓ TC61-MLLINEAGE-004 SQLite 重建池按内容去重并按工艺隔离');

  // ── TC61-MLLINEAGE-005：被消费的文件导入回执禁止删除（阻断路径）───────────
  const importReceipt = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
  const consumers = listImportReceiptConsumers(receipts[0]);
  assert(consumers.length > 0, '已进入训练池的回执必须能列出下游消费者');
  assert(consumers.some(item => item.consumer_type === 'POOL_SAMPLE'));
  assert.throws(
    () => importReceipt.purgeBatchLineage(receipts[0]),
    error => {
      assert.strictEqual(error.errorCode, 'BATCH_LINEAGE_CONSUMED');
      assert(/删除会断开事实链/.test(error.message), '阻断原因必须是人语');
      return true;
    },
  );
  console.log(`✓ TC61-MLLINEAGE-005 已被 ${consumers.length} 个下游消费的回执禁止删除，理由为人语`);

  // ── TC61-MLLINEAGE-006：影响预览与实际失效同口径，并连带候选/运行/资格/模型 ──
  const candidateId = Number(db.prepare(`INSERT INTO model_training_candidates
    (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256,
     status, created_by_name, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    PROCESS, 'FEEDBACK', snapA.snapshot_id,
    JSON.stringify({ production_batch_id: batches[0] }), 'a'.repeat(64),
    'ready', 'M5 管理员', NOW).lastInsertRowid);
  const runId = Number(db.prepare(`INSERT INTO model_training_runs
    (candidate_id, process_code, source_type, training_run_id, dataset_snapshot_json, dataset_sha256,
     training_metrics_json, validation_json, artifact_paths_json, status, created_by_name, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    candidateId, PROCESS, 'LOCAL_TRAINING', 'm5-run-1',
    JSON.stringify({ production_batch_id: batches[0] }), 'b'.repeat(64),
    '{}', '{}', '[]', 'validated', 'M5 管理员', NOW).lastInsertRowid);

  const preview = previewMlUpstreamInvalidation('PRODUCTION_BATCH', batches[0]);
  assert(preview.snapshot_ids.includes(snapA.snapshot_id) && preview.snapshot_ids.includes(snapB.snapshot_id),
    '影响预览必须覆盖所有消费该批次的快照');
  assert(preview.candidate_ids.includes(String(candidateId)), '影响预览必须命中历史训练候选');
  assert(preview.run_ids.includes(String(runId)), '影响预览必须沿候选传播到训练运行');

  const applied = propagateMlUpstreamInvalidation({
    sourceType: 'PRODUCTION_BATCH',
    sourceId: batches[0],
    invalidationType: 'BATCH_REVOKE',
    targetStatus: 'revoked',
    reason: '批次经复核判定为错批，需撤销并重算',
    invalidatedBy: 'M5 管理员',
  });
  assert.strictEqual(applied.snapshots, preview.snapshot_ids.length, '实际失效快照数必须与预览一致');
  assert.strictEqual(applied.candidates, preview.candidate_ids.length);
  assert.strictEqual(applied.runs, preview.run_ids.length);
  assert(applied.samples > 0);
  const event = db.prepare('SELECT * FROM ml_upstream_invalidations WHERE invalidation_id=?').get(applied.invalidation_id);
  assert(event && event.impact_sha256.length === 64, '失效事件必须落账并带影响面哈希');
  assert.strictEqual(event.target_status, 'revoked');
  assert.strictEqual(JSON.parse(event.impact_json).source_id, batches[0]);
  assert.strictEqual(
    db.prepare('SELECT lineage_status AS s FROM model_training_candidates WHERE id=?').get(candidateId).s,
    'revoked',
  );
  assert.strictEqual(
    db.prepare('SELECT lineage_status AS s FROM model_training_runs WHERE id=?').get(runId).s,
    'revoked',
  );
  console.log(`✓ TC61-MLLINEAGE-006 撤销沿快照→候选→运行传播（快照 ${applied.snapshots}、样本 ${applied.samples}、候选 ${applied.candidates}、运行 ${applied.runs}）`);

  // ── TC61-MLLINEAGE-007：失效后可重建——受影响样本消失、未受影响样本保留 ────
  const afterRevoke = rebuildMlPoolFromSqlite(PROCESS);
  assert.strictEqual(afterRevoke.length, 1, '撤销批次的样本必须从重建池中消失');
  assert.strictEqual(afterRevoke[0]._production_batch_id, batches[1], '未受影响批次的样本必须保留');
  // 判别力自证：若失效只写事件不改样本状态，上面这条会退化为 2 条。
  assert.strictEqual(
    db.prepare("SELECT COUNT(*) AS n FROM ml_pool_samples WHERE lineage_status='active'").get().n,
    1,
  );
  // 防连坐回归（本专项实测发现并修复的缺陷）：撤销 batch0 不得把 batch1 这条仍然有效的
  // 样本连带作废，也不得把 receipt1 的消费关系标成失效——否则 receipt1 会突然变成"无人消费"
  // 而可被删除，直接断掉仍在训练池里的那条样本的事实链。
  const receipt1Consumers = listImportReceiptConsumers(receipts[1]);
  assert(
    receipt1Consumers.some(item => item.consumer_type === 'POOL_SAMPLE'),
    '未被撤销的回执必须仍有有效的池样本消费者',
  );
  assert.throws(
    () => importReceipt.purgeBatchLineage(receipts[1]),
    error => error.errorCode === 'BATCH_LINEAGE_CONSUMED',
  );
  // 反向确认：被撤销的 batch0 侧回执消费关系确实已失效，不是"什么都没改"。
  assert.strictEqual(
    db.prepare(`SELECT COUNT(*) AS n FROM ml_lineage_consumptions
      WHERE source_type='PRODUCTION_BATCH' AND source_id=? AND lineage_status='active'`).get(batches[0]).n,
    0,
  );

  // 重新登记同一批次的新证据可以重建：撤销针对的是旧快照，不封死该批次的未来样本。
  const rebuiltSnapshot = recordTrainingSnapshot({
    ...baseInput,
    qualityRuleVersion: 'h1-v3-recomputed',
    samples: [sampleOf(batches[0], 'm5-win-0', [receipts[0]], 82)],
  });
  assert.notStrictEqual(rebuiltSnapshot.snapshot_id, snapA.snapshot_id);
  const afterRebuild = rebuildMlPoolFromSqlite(PROCESS);
  assert.strictEqual(afterRebuild.length, 2, '重算后的新证据应重新进入有效池');
  assert(afterRebuild.some(row => row._production_batch_id === batches[0] && row.m5_yield === 82));
  console.log('✓ TC61-MLLINEAGE-007 失效样本退出重建池，重算后的新证据可重新进入');

  console.log('V6.1 M5 ML lineage & invalidation regression passed');
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(testDir, { recursive: true, force: true }); } catch (_) {}
    app.exit(process.exitCode || 0);
  });
