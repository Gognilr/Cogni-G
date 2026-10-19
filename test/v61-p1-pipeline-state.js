'use strict';
/* V6.1 P1：流水线状态聚合器（TC61-STATE-001~005）。独立执行，不占 run-tests.js。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');

app.whenReady().then(main).then(() => {
  console.log('v61-p1-pipeline-state: 5/5 passed');
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-p1-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'p1.db'));
  const db = database.getDatabase();
  const packSvc = require(path.join(root, 'dist', 'services', 'industry-pack-service'));
  const pack = packSvc.parsePackFile(fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8'));
  packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
  const { pipelineStateService, PipelineStateError } = require(path.join(root, 'dist', 'services', 'pipeline-state-service'));

  let seq = 0;
  const now = () => new Date(Date.now() + (seq++) * 1000).toISOString();

  function seedImportBatch(sha, extra = {}) {
    return db.prepare(`INSERT INTO historian_import_batches
      (file_name,file_sha256,row_count,status,imported_by,source_declared_by,source_declared_at,template_id,template_name,process_code)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      extra.file_name || `${sha}.xlsx`,
      sha,
      extra.row_count ?? 1,
      extra.status || 'imported',
      extra.imported_by ?? '测试导入员',
      extra.source_declared_by ?? null,
      extra.source_declared_at ?? null,
      extra.template_id ?? null,
      extra.template_name ?? null,
      extra.process_code ?? null,
    ).lastInsertRowid;
  }
  function seedSample(importBatchId, fieldCode, sampledAt) {
    db.prepare("UPDATE historian_import_batches SET data_origin='IMPORTED' WHERE batch_id=?").run(importBatchId);
    db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at)
      VALUES (?,NULL,'IMPORT',?)`).run(importBatchId, now());
    const raw = require(path.join(root, 'dist', 'services', 'historian-raw-layer'));
    const tag = `GATE-${fieldCode}`;
    const columnIndex = db.prepare('SELECT COALESCE(MAX(column_index),-1)+1 AS n FROM historian_raw_blocks WHERE batch_id=?').get(importBatchId).n;
    raw.writeRawColumn(db, importBatchId, { tag, columnIndex }, [{ sampledAt: sampledAt.replace(/\.000Z$/, ''), value: 1.0 }]);
    const binding = { byTag: new Map([[tag.toUpperCase(), { field_code: fieldCode, scale: 1, offset: 0 }]]), ignored: new Set() };
    db.transaction(() => raw.deriveReceiptFields(db, importBatchId, binding, new Set([fieldCode])))();
  }
  function seedUnmapped(importBatchId, tagName, sampledAt) {
    const raw = require(path.join(root, 'dist', 'services', 'historian-raw-layer'));
    const columnIndex = db.prepare('SELECT COALESCE(MAX(column_index),-1)+1 AS n FROM historian_raw_blocks WHERE batch_id=?').get(importBatchId).n;
    raw.writeRawColumn(db, importBatchId, { tag: tagName, columnIndex }, [{ sampledAt: sampledAt.replace(/\.000Z$/, ''), value: 2.0 }]);
  }
  function seedSteadyWindow(id, importBatchId, start, end, status) {
    db.prepare(`INSERT INTO steady_state_windows (window_id,batch_id,win_start,win_end,stats_json,status)
      VALUES (?,?,?,?,?,?)`).run(id, importBatchId, start, end, '{}', status);
    return id;
  }
  function seedProductionBatch(id, processCode, batchNo, status = 'draft') {
    const ts = now();
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, processCode, 'production', batchNo, ts, ts, status, ts, ts);
    return id;
  }
  function seedProcessWindow(id, productionBatchId, processCode, steadyWindowId, start, end) {
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(id, productionBatchId, processCode, start, end, 'steady', steadyWindowId, now());
  }
  function seedQualityAssessment(productionBatchId, grade = 'B', gateStatus = 'PASS') {
    db.prepare(`INSERT INTO data_quality_assessments (id,entity_type,entity_id,batch_id,grade,gate_status,assessed_at)
      VALUES (?,?,?,?,?,?,?)`).run(`assess-${productionBatchId}`, 'batch', productionBatchId, productionBatchId, grade, gateStatus, now());
  }
  function seedQualityEvent(id, productionBatchId, resolved) {
    db.prepare(`INSERT INTO data_quality_events (id,batch_id,event_type,severity,message,resolved,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, productionBatchId, 'RANGE_VIOLATION', 'high', '越限', resolved ? 1 : 0, now());
  }
  function stepOf(state, code) {
    const s = state.steps.find(x => x.step === code);
    assert.ok(s, `缺少步骤 ${code}`);
    return s;
  }

  // ── TC61-STATE-001：全新回执，其余步骤全 NOT_STARTED ────────────────────────
  {
    const batchId = seedImportBatch('sha-state-001');
    const state = pipelineStateService.getState(batchId);
    assert.strictEqual(state.receipt.batchId, batchId);
    assert.strictEqual(state.receipt.unresolvedExceptionCount, 0);
    assert.strictEqual(stepOf(state, 'source').status, 'NEEDS_ACTION', 'TC61-STATE-001: 未声明来源应需处理');
    assert.strictEqual(stepOf(state, 'template').status, 'NOT_STARTED');
    assert.strictEqual(stepOf(state, 'mapping').status, 'NOT_STARTED');
    assert.strictEqual(stepOf(state, 'quality').status, 'NOT_STARTED');
    assert.strictEqual(stepOf(state, 'steady_state').status, 'NOT_STARTED');
    assert.strictEqual(stepOf(state, 'batch_assembly').status, 'NOT_STARTED');
    assert.deepStrictEqual(state.linkedProductionBatches, []);

    // 来源声明完整后 source 步应变 COMPLETED（重复调用同一 batchId 结果一致、无缓存干扰）。
    db.prepare(`UPDATE historian_import_batches SET source_declared_by=?,source_declared_at=? WHERE batch_id=?`)
      .run('测试声明人', now(), batchId);
    const state2 = pipelineStateService.getState(batchId);
    assert.strictEqual(stepOf(state2, 'source').status, 'COMPLETED', 'TC61-STATE-001: 补齐来源声明后应完成');
  }

  // ── TC61-STATE-002：有未映射行 → mapping=NEEDS_ACTION 且计数正确 ────────────
  {
    const batchId = seedImportBatch('sha-state-002', { process_code: 'fcc' });
    seedUnmapped(batchId, 'TAG.A', '2026-07-10T00:00:00.000Z');
    seedUnmapped(batchId, 'TAG.B', '2026-07-10T00:01:00.000Z');
    seedSample(batchId, 'fcc_cat_to_oil', '2026-07-10T00:02:00.000Z');
    const state = pipelineStateService.getState(batchId);
    const mapping = stepOf(state, 'mapping');
    assert.strictEqual(mapping.status, 'NEEDS_ACTION');
    assert.strictEqual(mapping.blockedCount, 2, 'TC61-STATE-002: 未映射计数必须精确');
    assert.strictEqual(mapping.detail.mappedSampleCount, 1);
  }

  // ── TC61-STATE-003：稳态窗 candidate→NEEDS_ACTION，全部 confirmed→COMPLETED ─
  {
    const batchId = seedImportBatch('sha-state-003');
    seedSteadyWindow(90001, batchId, '2026-07-11T00:00:00.000Z', '2026-07-11T01:00:00.000Z', 'candidate');
    const stateCandidate = pipelineStateService.getState(batchId);
    const steadyCandidate = stepOf(stateCandidate, 'steady_state');
    assert.strictEqual(steadyCandidate.status, 'NEEDS_ACTION');
    assert.strictEqual(steadyCandidate.pendingCount, 1);

    db.prepare(`UPDATE steady_state_windows SET status='confirmed' WHERE window_id=?`).run(90001);
    const stateConfirmed = pipelineStateService.getState(batchId);
    const steadyConfirmed = stepOf(stateConfirmed, 'steady_state');
    assert.strictEqual(steadyConfirmed.status, 'COMPLETED', 'TC61-STATE-003: 全部确认后应完成');
    assert.strictEqual(steadyConfirmed.pendingCount, 0);
  }

  // ── TC61-STATE-004：同一 batch 重复调用结果一致、不依赖进程内缓存（模拟刷新/重启恢复）──
  {
    const batchId = seedImportBatch('sha-state-004');
    seedSteadyWindow(90002, batchId, '2026-07-12T00:00:00.000Z', '2026-07-12T01:00:00.000Z', 'confirmed');
    seedProductionBatch('pb-state-004', 'PC-STATE-004', 'BN-STATE-004', 'draft');
    seedProcessWindow('win-state-004', 'pb-state-004', 'PC-STATE-004', 90002, '2026-07-12T00:00:00.000Z', '2026-07-12T01:00:00.000Z');

    const first = pipelineStateService.getState(batchId);
    const second = pipelineStateService.getState(batchId);
    assert.deepStrictEqual(first, second, 'TC61-STATE-004: 重复调用必须产生一致结果');
    assert.strictEqual(first.linkedProductionBatches.length, 1);
    assert.strictEqual(first.linkedProductionBatches[0].id, 'pb-state-004');
    assert.strictEqual(stepOf(first, 'batch_assembly').status, 'NEEDS_ACTION', 'TC61-STATE-004: draft 批次应需处理');

    // 模拟"重启恢复"：用同一数据库文件重新 getDatabase 拿到的仍是同一连接，
    // 但服务层不持有任何跨调用状态——直接确认批次后立刻重新聚合应反映新事实。
    db.prepare(`UPDATE production_batches SET status='confirmed', locked_at=? WHERE id='pb-state-004'`).run(now());
    const third = pipelineStateService.getState(batchId);
    assert.strictEqual(stepOf(third, 'batch_assembly').status, 'COMPLETED', 'TC61-STATE-004: 确认后应立即反映为完成');
  }

  // ── TC61-STATE-005：回执不存在返回错误码而不抛异常穿透 ──────────────────────
  {
    let threw = null;
    let result = null;
    try {
      result = pipelineStateService.getState(999999);
    } catch (error) {
      threw = error;
    }
    assert.strictEqual(result, null, 'TC61-STATE-005: 不应返回空态冒充成功');
    assert.ok(threw instanceof PipelineStateError, 'TC61-STATE-005: 必须抛出结构化 PipelineStateError');
    assert.strictEqual(threw.errorCode, 'PIPELINE_RECEIPT_NOT_FOUND');
  }

  // ── 反例（对应规格③⑥）：存在未解决质量事件但回执尚无生产批次 → 质量步仍 NOT_STARTED ──
  {
    const batchId = seedImportBatch('sha-state-006');
    // 故意插入一个与本回执无关联链的生产批次及其未解决质量事件，验证空结果集陷阱不会误判。
    seedProductionBatch('pb-state-006-orphan', 'PC-STATE-006', 'BN-STATE-006', 'draft');
    seedQualityEvent('evt-state-006', 'pb-state-006-orphan', false);
    const state = pipelineStateService.getState(batchId);
    const quality = stepOf(state, 'quality');
    assert.strictEqual(quality.status, 'NOT_STARTED', 'TC61-STATE-006(反例): 无关联批次时质量步必须是 NOT_STARTED');
    assert.strictEqual(quality.blockedCount, 0);
    assert.strictEqual(state.linkedProductionBatches.length, 0);
  }

  // ── 补充：质量步骤在有关联批次时正确识别未解决事件与已评估完成 ──────────────
  {
    const batchId = seedImportBatch('sha-state-007');
    seedSteadyWindow(90003, batchId, '2026-07-13T00:00:00.000Z', '2026-07-13T01:00:00.000Z', 'confirmed');
    seedProductionBatch('pb-state-007', 'PC-STATE-007', 'BN-STATE-007', 'draft');
    seedProcessWindow('win-state-007', 'pb-state-007', 'PC-STATE-007', 90003, '2026-07-13T00:00:00.000Z', '2026-07-13T01:00:00.000Z');
    seedQualityEvent('evt-state-007a', 'pb-state-007', false);
    const stateWithUnresolved = pipelineStateService.getState(batchId);
    const qualityUnresolved = stepOf(stateWithUnresolved, 'quality');
    assert.strictEqual(qualityUnresolved.status, 'NEEDS_ACTION', 'TC61-STATE-007: 存在未解决事件应需处理');
    assert.strictEqual(qualityUnresolved.blockedCount, 1);

    db.prepare(`UPDATE data_quality_events SET resolved=1 WHERE id='evt-state-007a'`).run();
    seedQualityAssessment('pb-state-007', 'B', 'PASS');
    const stateResolved = pipelineStateService.getState(batchId);
    const qualityResolved = stepOf(stateResolved, 'quality');
    assert.strictEqual(qualityResolved.status, 'COMPLETED', 'TC61-STATE-007: 全部解决且已评估应完成');
  }

  try { database.closeDatabase(); } catch (_) {}
  fs.rmSync(dir, { recursive: true, force: true });
}
