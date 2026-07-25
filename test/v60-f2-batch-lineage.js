'use strict';
/* V6.0 F2：批次卡确认与质量例外实体化。独立执行，不占 run-tests.js。 */
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { app } = require('electron');
app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-f2-')); let database;
  try {
    app.setPath('userData', dir); database = require(path.join(root, 'dist', 'main', 'database')); database.initDatabase(path.join(dir, 'f2.db'));
    const db = database.getDatabase(); const { batchLineageService } = require(path.join(root, 'dist', 'services', 'batch-lineage-service'));
    const now = '2026-07-26T00:00:00.000Z';
    db.prepare('INSERT INTO material_lots (id,material_code,material_name,created_at) VALUES (?,?,?,?)').run('lot-f2', 'RM-F2', 'F2 原料', now);
    const insBatch = db.prepare('INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    insBatch.run('run-f2', 'F2-PC', 'process', 'RUN-F2', now, '2026-07-26T06:00:00.000Z', 'open', now, now);
    insBatch.run('product-f2', 'F2-PC', 'product', 'PRODUCT-F2', '2026-07-26T07:00:00.000Z', null, 'open', now, now);
    db.prepare('INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,created_at) VALUES (?,?,?,?)').run('run-f2', 'lot-f2', 'INPUT', now);
    db.prepare('INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at) VALUES (?,?,?,?,?,?,?,?)').run('win-f2', 'run-f2', 'F2-PC', now, '2026-07-26T06:00:00.000Z', 'steady', .91, now);
    const assessmentId = 'assessment-f2';
    db.prepare(`INSERT INTO data_quality_assessments (id,entity_type,entity_id,batch_id,grade,completeness_score,consistency_score,range_score,timing_score,balance_score,overall_score,gate_status,assessed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(assessmentId, 'batch', 'run-f2', 'run-f2', 'B', 1, 1, 1, 1, 1, 1, 'PASS', now);
    db.prepare(`INSERT INTO data_quality_events (id,assessment_id,batch_id,event_type,severity,message,resolved,created_at) VALUES (?,?,?,?,?,?,?,?)`).run('event-f2', assessmentId, null, 'manual_review', 'minor', '待归属例外', 0, now);
    assert.strictEqual(batchLineageService.bindQualityEvents('run-f2', ['event-f2']).bound, 1);
    const card = batchLineageService.confirm({ batch_id: 'run-f2', process_window_id: 'win-f2', material_lot_ids: ['lot-f2'], product_batch_id: 'product-f2', confidence: .91 }, 'F2 测试');
    assert.strictEqual(card.batch.status, 'confirmed'); assert.strictEqual(card.batch.data_quality_grade, 'B');
    assert.strictEqual(card.product_batches[0].id, 'product-f2'); assert.strictEqual(card.quality_events[0].id, 'event-f2');
    assert.throws(() => batchLineageService.confirm({ batch_id: 'run-f2', process_window_id: 'win-f2', material_lot_ids: ['lot-f2'], confidence: .91 }, 'F2 测试'), /锁定/);
    const fks = db.prepare('PRAGMA foreign_key_list(data_quality_events)').all();
    assert.ok(fks.some(x => x.table === 'production_batches' && x.from === 'batch_id'), 'v49 必须补 events.batch_id FK');
    assert.throws(() => db.prepare(`INSERT INTO data_quality_events (id,batch_id,event_type,severity,message,resolved,created_at) VALUES ('bad-f2','自由文本','x','minor','x',0,?)`).run(now), /FOREIGN KEY/);
    console.log('V6.0 F2 batch lineage regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} app.quit(); }
}).catch(error => { console.error(error); app.exit(1); });
