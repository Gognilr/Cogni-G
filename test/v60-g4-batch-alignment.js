'use strict';

/* V6.0 G4：TC-TIME-001/002 的确定性离线对齐回归。独立执行，不占 run-tests.js。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-g4-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'g4.db'));
    const db = database.getDatabase();
    const { plantCalendarService } = require(path.join(root, 'dist', 'services', 'plant-calendar-service'));
    const { batchAlignmentService } = require(path.join(root, 'dist', 'services', 'batch-alignment-service'));
    plantCalendarService.upsert('g4-calendar', { process_code: 'G4-PC', name: 'G4 日历', production_day_start: '06:00', timezone: 'Asia/Shanghai', shifts: [{ name: '白班', start: '06:00' }], status: 'active' });
    const now = '2026-07-26T00:00:00.000Z';
    db.prepare('INSERT INTO material_lots (id,material_code,material_name,created_at) VALUES (?,?,?,?)').run('lot-g4', 'RM-G4', 'G4 原料', now);
    const batch = db.prepare('INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    batch.run('run-g4-a', 'G4-PC', 'process', 'RUN-G4-A', '2026-07-20T00:00:00.000Z', '2026-07-20T06:00:00.000Z', 'open', now, now);
    batch.run('product-g4-a', 'G4-PC', 'product', 'PRODUCT-G4-A', '2026-07-20T07:00:00.000Z', '2026-07-20T08:00:00.000Z', 'open', now, now);
    db.prepare('INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,created_at) VALUES (?,?,?,?)').run('run-g4-a', 'lot-g4', 'INPUT', now);
    db.prepare('INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at) VALUES (?,?,?,?,?,?,?,?)').run('win-g4-a', 'run-g4-a', 'G4-PC', '2026-07-20T00:00:00.000Z', '2026-07-20T06:00:00.000Z', 'steady', 0.9, now);

    const correct = batchAlignmentService.align({ process_code: 'G4-PC', sample_lag_hours: 6, max_sample_lag_hours: 12, lab_results: [{ id: 'lab-g4-ok', sampled_at: '2026-07-20T12:00:00.000Z', tested_at: '2026-07-21T00:00:00.000Z' }] });
    assert.strictEqual(correct.exceptions.length, 0, '延迟 6 小时取样、12 小时出化验仍必须自动绑定');
    assert.deepStrictEqual(correct.suggestions[0].material_lot_ids, ['lot-g4']);
    assert.strictEqual(correct.suggestions[0].production_batch_id, 'run-g4-a');
    assert.strictEqual(correct.suggestions[0].product_batch_id, 'product-g4-a');
    assert.strictEqual(correct.suggestions[0].coordinates.sampled_at.production_day, '2026-07-20', '生产日坐标必须由 G2t 日历派生');

    // A later calendar revision must not reinterpret historical samples or windows.
    plantCalendarService.upsert('g4-calendar-v2', { process_code: 'G4-PC', name: 'G4 new calendar', production_day_start: '00:00', timezone: 'Asia/Shanghai', shifts: [{ name: 'new shift', start: '00:00' }], effective_from: '2026-07-26T00:00:00.000Z', status: 'active' });
    const historical = batchAlignmentService.align({ process_code: 'G4-PC', sample_lag_hours: 6, max_sample_lag_hours: 12, lab_results: [{ id: 'lab-g4-history', sampled_at: '2026-07-20T12:00:00.000Z' }] });
    assert.strictEqual(historical.suggestions[0].coordinates.sampled_at.calendar_id, 'g4-calendar', 'historical samples use the calendar effective at their timestamp');
    assert.strictEqual(historical.suggestions[0].coordinates.process_window_end.calendar_id, 'g4-calendar', 'historical windows use the calendar effective at their timestamp');

    const outside = batchAlignmentService.align({ process_code: 'G4-PC', sample_lag_hours: 6, max_sample_lag_hours: 12, lab_results: [{ id: 'lab-g4-outside', sampled_at: '2026-07-22T12:00:00.000Z' }] });
    assert.strictEqual(outside.suggestions.length, 0, '窗外化验不得强配');
    assert.strictEqual(outside.exceptions[0].code, 'NO_PROCESS_WINDOW');

    batch.run('run-g4-b', 'G4-PC', 'process', 'RUN-G4-B', '2026-07-20T00:30:00.000Z', '2026-07-20T06:30:00.000Z', 'open', now, now);
    db.prepare('INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at) VALUES (?,?,?,?,?,?,?,?)').run('win-g4-b', 'run-g4-b', 'G4-PC', '2026-07-20T00:30:00.000Z', '2026-07-20T06:30:00.000Z', 'steady', 0.9, now);
    const ambiguous = batchAlignmentService.align({ process_code: 'G4-PC', sample_lag_hours: 6, max_sample_lag_hours: 12, ambiguity_margin: 0.1, lab_results: [{ id: 'lab-g4-ambiguous', sampled_at: '2026-07-20T12:15:00.000Z' }] });
    assert.strictEqual(ambiguous.suggestions.length, 0, '临近双窗不得按排序偷偷选一个');
    assert.strictEqual(ambiguous.exceptions[0].code, 'AMBIGUOUS_TIME_MATCH');
    assert.deepStrictEqual(ambiguous.exceptions[0].candidate_batch_ids, ['run-g4-a', 'run-g4-b']);
    console.log('V6.0 G4 batch alignment regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
