'use strict';

/**
 * V6.8 Z1 ㊹：回填建任务也冻结证据快照，且图谱叠加 / 时间轴回放 / 子图建任务可用文件来源证据。
 *
 * 装机核实：数据叠加、时间轴回放、从子图建任务只认按生产批次冻结的权威快照；V6.8 主路径
 * （历史库回填建任务、批次事后关联 R2）的任务没有确认批次 → 这组功能对客户不可达。修法不放宽
 * 权威判定：文件来源快照（恒 BLOCKED）以 `file:` 独立引用接入，结果明示 FILE_SOURCE，批次相关
 * 附加比对（黄金 / 物料平衡校正 / 事件）一律「不适用」。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const seedCanonicalHistorianFixture = require('./helpers/canonical-historian-fixture');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
function test(name, run) {
  try { run(); passed += 1; console.log(`  PASS ${name}`); }
  catch (error) { failed += 1; console.error(`  FAIL ${name}\n    ${error && error.stack || error}`); }
}
function codeOf(fn) { try { fn(); return null; } catch (error) { return error && (error.errorCode || error.code) || String(error); } }

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-z1-fileev-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'fileev.db'));
    const db = database.getDatabase();
    const { backfillTaskFromHistorian } = require(path.join(root, 'dist', 'services', 'task-historian-backfill-service'));
    const { recordAggregateFileLineage } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
    const { graphDataOverlayService } = require(path.join(root, 'dist', 'services', 'graph-data-overlay-service'));
    const { graphReplayService } = require(path.join(root, 'dist', 'services', 'graph-replay-service'));
    const { buildGraphTaskGenerationPreview } = require(path.join(root, 'dist', 'shared', 'contracts', 'graph-task-generation'));

    const processCode = 'fcc';
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'Z1 文件证据回归工艺', 1)`).run(processCode);
    const stamp = Date.now();
    const tempCode = `z1fe_temp_${stamp}`;
    const flowCode = `z1fe_flow_${stamp}`;
    for (const code of [tempCode, flowCode]) {
      db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code)
        VALUES (?,?,'c','number','process','temperature',?)`).run(code, code, processCode);
    }
    // 图谱：两个节点各绑一个测点
    for (const [nodeId, field] of [[`z1fe-n1-${stamp}`, tempCode], [`z1fe-n2-${stamp}`, flowCode]]) {
      db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,x,y,process_code,is_active,linked_field_code)
        VALUES (?,'reactor',?,0,0,?,1,?)`).run(nodeId, nodeId, processCode, field);
      db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code,sort_order) VALUES (?,?,0)').run(nodeId, field);
    }
    const userId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('v68-z1fe','Z1 文件证据回归员','x','admin',1)`).run().lastInsertRowid);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,creator_user_id,target_summary,process_code)
      VALUES (?,?, 'current_optimization', 'Z1 文件证据回归员', ?, 'Z1 file evidence', ?)`)
      .run(`Z1FE-${stamp}`, 'Z1 文件证据回归', userId, processCode).lastInsertRowid);
    const areaId = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,'A','A',0)`).run(taskId).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'S','S',0)`).run(taskId, areaId).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,'U','U','unit',0)`).run(taskId, stageId).lastInsertRowid);
    for (const code of [tempCode, flowCode]) {
      db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,unit) VALUES (?,?,?,?,?,'c')`)
        .run(taskId, stageId, unitId, code, code);
    }
    // 导入回执 + FILE 聚合血缘（文件哈希与回执一致）+ 历史样本
    const fileSha = crypto.createHash('sha256').update(`z1fe-${stamp}`).digest('hex');
    const batchId = Number(db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,row_count,status,imported_by,imported_at)
      VALUES ('z1fe-dcs.csv',?,12,'imported','Z1 文件证据回归员',?)`).run(fileSha, new Date().toISOString()).lastInsertRowid);
    recordAggregateFileLineage({
      batchId, fileName: 'z1fe-dcs.csv', fileSha256: fileSha, sourceSystem: 'DCS_FILE_EXPORT',
      declaredBy: 'Z1 文件证据回归员', declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'A',
      fields: [tempCode, flowCode].map((fieldCode, i) => ({ fieldCode, tag: `TI-Z1-${i}`, firstTimestamp: '2026-09-01T04:00:00' })),
    }, db);
    const readings = [['2026-09-01T04:00:00', 500], ['2026-09-01T05:00:00', 502], ['2026-09-01T06:00:00', 505], ['2026-09-01T07:00:00', 507], ['2026-09-01T08:00:00', 510]];
    seedCanonicalHistorianFixture(db, { batchId, processCode, fieldCode: tempCode, readings: readings.map(([sampledAt, value]) => ({ sampledAt, value })) });
    seedCanonicalHistorianFixture(db, { batchId, processCode, fieldCode: flowCode, readings: readings.map(([sampledAt, value]) => ({ sampledAt, value: value / 10 })) });

    // ① 回填冻结
    const backfill = backfillTaskFromHistorian({ taskId, t0Iso: '2026-09-01T08:00:00', intervalMins: 120, actor: { userId, name: 'Z1 文件证据回归员' } }, db);
    const published = backfill.evidence_snapshots && backfill.evidence_snapshots.published || [];
    test('① 历史库回填同事务冻结文件来源证据快照（BLOCKED），任务证据窗来源为 historian_backfill', () => {
      assert.deepStrictEqual(backfill.evidence_snapshots.failures, []);
      assert.strictEqual(published.length, 1);
      const task = db.prepare('SELECT evidence_window_source src FROM analysis_tasks WHERE id=?').get(taskId);
      assert.strictEqual(task.src, 'historian_backfill');
    });
    const ref = `file:${published[0] && published[0].snapshot_id}`;

    // ② 叠加
    test('② 叠加候选列出 file: 引用；读取叠加标明 FILE_SOURCE、批次为空、黄金对照不可用、数值来自任务', () => {
      const candidates = graphDataOverlayService.listFileCandidates(processCode, 100);
      const mine = candidates.find(c => c.task_id === taskId);
      assert.ok(mine, '候选里必须出现该任务的文件来源证据');
      assert.strictEqual(mine.snapshot_id, ref);
      assert.strictEqual(mine.evidence_kind, 'FILE_SOURCE');
      assert.strictEqual(mine.batch_id, null);
      assert.deepStrictEqual(graphDataOverlayService.resolveAccessBatchIds(ref), [], '文件证据不得解析出批次根');
      assert.deepStrictEqual(graphDataOverlayService.resolveAccessTaskIds(ref), [taskId], '文件证据按所属任务过访问控制');
      const overlay = graphDataOverlayService.get(ref);
      assert.strictEqual(overlay.evidence_kind, 'FILE_SOURCE');
      assert.ok(String(overlay.evidence_label || '').includes('未关联确认生产批次'));
      assert.strictEqual(overlay.batch.id, null);
      assert.ok(!['AVAILABLE', 'COHORT_AVAILABLE'].includes(overlay.golden_reference.status), '文件证据不得出现黄金对照');
      const node = overlay.nodes.find(n => n.node_id === `z1fe-n1-${stamp}`);
      const slot = node && node.metric_slots.find(s => s.field_code === tempCode);
      assert.ok(slot && slot.value === 510, `叠加数值应为任务 T₀ 值 510，实际 ${slot && slot.value}`);
    });

    // ③ 回放
    test('③ 回放按证据窗从历史库聚合，状态 PARTIAL 并声明非权威；事件 / 校正 / 黄金不适用', () => {
      const savedTimezone = process.env.TZ;
      let utcMetrics, tokyoMetrics;
      try {
        process.env.TZ = 'UTC';
        utcMetrics = graphReplayService.replay({ snapshotId: ref, bucketCount: 8 }, db).lanes.metrics;
        process.env.TZ = 'Asia/Tokyo';
        tokyoMetrics = graphReplayService.replay({ snapshotId: ref, bucketCount: 8 }, db).lanes.metrics;
      } finally {
        if (savedTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = savedTimezone;
      }
      assert.deepStrictEqual(tokyoMetrics, utcMetrics, 'FILE_REPLAY_CANONICAL_WALL_TIME_INDEPENDENT_OF_HOST_TZ');
      const tl = graphReplayService.replay({ snapshotId: ref, windowStart: null, windowEnd: null, bucketCount: 8, anchorNodeId: null }, db);
      assert.strictEqual(tl.evidence_kind, 'FILE_SOURCE');
      assert.strictEqual(tl.status, 'PARTIAL');
      assert.ok(tl.diagnostics.some(d => d.code === 'FILE_EVIDENCE_NOT_AUTHORITATIVE'));
      assert.strictEqual(tl.authority.batch_id, null);
      const series = tl.lanes.metrics.find(m => m.field_code === tempCode);
      assert.ok(series && series.source === 'LOCAL_HISTORIAN_AGGREGATE', '温度字段须有历史库曲线');
      const values = series.buckets.flatMap(b => [b.min, b.max]).filter(v => typeof v === 'number');
      assert.ok(values.includes(500) && values.includes(510), `曲线须覆盖窗首 500 与窗末 510（时间口径一致），实际 ${JSON.stringify(values)}`);
      assert.deepStrictEqual([tl.lanes.events.length, tl.lanes.reconciliation.length, tl.lanes.golden.points.length], [0, 0, 0]);
      assert.deepStrictEqual(graphReplayService.resolveAccessBatchIds(ref, db), []);
    });

    // ④ 建任务契约
    const baseInput = {
      node_ids: [`z1fe-n1-${stamp}`], anchor_node_id: `z1fe-n1-${stamp}`, target_summary: '提高收率',
      nodes: [{ node_id: `z1fe-n1-${stamp}`, node_type: 'reactor', display_name: 'n1', process_code: processCode, linked_field_code: tempCode }],
      fields: [{ node_id: `z1fe-n1-${stamp}`, field_code: tempCode, field_name: tempCode, role: 'CV', unit: 'c', quantity_kind: 'TEMPERATURE', mapping_status: 'CONFIRMED', mapping_confidence: 1, measurement_status: 'OK', value_status: 'OBSERVED', classification: 'P1', classification_enabled: true, external_send_allowed: true, local_model_allowed: true }],
    };
    const evidence = (over) => Object.assign({ snapshot_id: ref, evidence_kind: 'FILE_SOURCE', production_batch_id: null, process_code: processCode, snapshot_status: 'BLOCKED', authorized: true, window_start: '2026-09-01T04:00:00Z', window_end: '2026-09-01T08:00:00Z', timezone: 'UTC', quality_grade: null }, over);
    const codes = (preview) => preview.blockers.map(b => b.code);
    test('④ 建任务契约：文件证据不要求批次、带批次即阻断；权威分支缺批次照旧阻断', () => {
      const fileOk = buildGraphTaskGenerationPreview({ ...baseInput, evidence: evidence({}) });
      assert.ok(!codes(fileOk).includes('EVIDENCE_BATCH_MISSING') && !codes(fileOk).includes('EVIDENCE_SNAPSHOT_INVALID'), `文件证据不应有批次/快照阻断：${codes(fileOk)}`);
      const fileWithBatch = buildGraphTaskGenerationPreview({ ...baseInput, evidence: evidence({ production_batch_id: 'B-1' }) });
      assert.ok(codes(fileWithBatch).includes('FILE_EVIDENCE_BATCH_CONFLICT'));
      const authNoBatch = buildGraphTaskGenerationPreview({ ...baseInput, evidence: evidence({ evidence_kind: 'AUTHORITATIVE', snapshot_status: 'VALID' }) });
      assert.ok(codes(authNoBatch).includes('EVIDENCE_BATCH_MISSING'), '权威分支缺批次必须照旧阻断');
      const authBlocked = buildGraphTaskGenerationPreview({ ...baseInput, evidence: evidence({ evidence_kind: undefined, snapshot_status: 'BLOCKED', production_batch_id: 'B-1' }) });
      assert.ok(codes(authBlocked).includes('EVIDENCE_SNAPSHOT_INVALID'), '未声明文件来源时 BLOCKED 快照不得通过（不放宽权威判定）');
    });

    // ⑤ 权威路径不受影响；任务关联批次后文件证据被拒
    test('⑤ 权威快照拒绝路径不变；任务一旦关联生产批次，文件证据即被拒', () => {
      assert.strictEqual(codeOf(() => graphDataOverlayService.get(crypto.randomUUID())), 'EVIDENCE_SNAPSHOT_NOT_FOUND');
      db.prepare("UPDATE analysis_tasks SET production_batch_id='PB-Z1FE' WHERE id=?").run(taskId);
      assert.strictEqual(codeOf(() => graphDataOverlayService.get(ref)), 'FILE_EVIDENCE_SUPERSEDED_BY_BATCH');
      assert.strictEqual(codeOf(() => graphReplayService.replay({ snapshotId: ref, bucketCount: 8 }, db)), 'FILE_EVIDENCE_SUPERSEDED_BY_BATCH');
      assert.ok(!graphDataOverlayService.listFileCandidates(processCode, 100).some(c => c.task_id === taskId), '已关联批次的任务不得再出现在文件证据候选里');
      db.prepare('UPDATE analysis_tasks SET production_batch_id=NULL WHERE id=?').run(taskId);
    });
  } finally {
    try { database && database.closeDatabase && database.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`v68-z1-file-evidence-graph: ${passed}/${passed + failed} passed`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
