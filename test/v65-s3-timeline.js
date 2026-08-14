'use strict';

// TC65-TIMELINE / TC65-BATCH-CORPUS / TC65-TASK-CHAIN：全量生成只落隔离临时库。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s3-'));
app.setPath('userData', tempDir);

function q(db, sql, ...params) { return db.prepare(sql).get(...params); }
function n(db, sql, ...params) { return Number(q(db, sql, ...params).n || 0); }

async function main() {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const { deriveDagEvidenceSummary } = require(path.join(root, 'dist', 'services', 'derived-metric-service'));
  const dbPath = path.join(tempDir, 'chemical-decision.db');
  database.initDatabase(dbPath);
  const report = await seedFactoryService.generate({
    scenario: 'needle-coke', spanDays: 1095, seed: 76543210, dryRun: false,
  });
  const db = database.getDatabase();
  const timeline = q(db, `SELECT COUNT(*) AS n,MIN(sampled_at) AS first_at,MAX(sampled_at) AS last_at,
      COUNT(DISTINCT CASE WHEN sampled_at GLOB '????-??-??T??:??:??' THEN 'CANONICAL_WALL_CLOCK' ELSE 'OTHER' END) AS timezone_shapes,
      SUM(CASE WHEN sampled_at GLOB '????-??-??T??:??:??' THEN 0 ELSE 1 END) AS bad_time
    FROM historian_samples WHERE data_origin='SYNTHETIC_DEMO' AND pack_id='v65-needle-coke-3y'`);
  const batch = q(db, `SELECT
      SUM(CASE WHEN status='confirmed' AND data_quality_grade IN ('A','B') THEN 1 ELSE 0 END) AS admitted,
      COUNT(*) AS total,
      COUNT(DISTINCT data_quality_grade) AS grades
    FROM production_batches WHERE pack_id='v65-needle-coke-3y'`);
  const windows = q(db, `SELECT COUNT(DISTINCT steady_state_window_id) AS dedup_windows,
      COUNT(DISTINCT window_type) AS window_types
    FROM batch_process_windows WHERE pack_id='v65-needle-coke-3y'`);
  const materials = n(db, `SELECT COUNT(DISTINCT m.material_code) AS n
    FROM material_lots m JOIN batch_material_links l ON l.material_lot_id=m.id
    JOIN production_batches b ON b.id=l.batch_id WHERE b.pack_id='v65-needle-coke-3y'`);
  const lineageMissing = n(db, `SELECT COUNT(*) AS n FROM production_batches b
    WHERE b.pack_id='v65-needle-coke-3y' AND b.status='confirmed' AND b.data_quality_grade IN ('A','B')
      AND NOT EXISTS (SELECT 1 FROM data_lineage_records l WHERE l.batch_id=b.id)`);
  const snapshots = n(db, `SELECT COUNT(*) AS n FROM production_evidence_snapshots
    WHERE pack_id='v65-needle-coke-3y'`);
  const stateRows = db.prepare(`SELECT task_status,COUNT(*) AS n FROM analysis_tasks
    WHERE pack_id='v65-needle-coke-3y' AND target_summary LIKE 'V65_SYNTHETIC_DEMO：任务 %'
    GROUP BY task_status ORDER BY task_status`).all();
  const monthCount = n(db, `SELECT COUNT(*) AS n FROM (
    SELECT strftime('%Y-%m',created_at) AS month FROM analysis_tasks
    WHERE pack_id='v65-needle-coke-3y' AND target_summary LIKE 'V65_SYNTHETIC_DEMO：任务 %' GROUP BY month)`);
  const feedback = q(db, `SELECT COUNT(*) AS total,
      COUNT(DISTINCT CASE WHEN sample_class='A' THEN production_batch_id END) AS a_batches,
      COUNT(DISTINCT CASE WHEN sample_class IN ('A','B','C') THEN id END) AS classified
    FROM execution_feedbacks WHERE pack_id='v65-needle-coke-3y'`);
  const predictions = q(db, `SELECT COUNT(*) AS total,COUNT(DISTINCT target_field_code) AS targets,
      COUNT(DISTINCT substr(COALESCE(observed_at,created_at),1,7)) AS months,
      SUM(CASE WHEN predicted_lower IS NULL OR predicted_upper IS NULL OR actual_value IS NULL THEN 1 ELSE 0 END) AS incomplete
    FROM prediction_observations WHERE pack_id='v65-needle-coke-3y'`);
  const dag = deriveDagEvidenceSummary(db, 'needle_coke');
  assert.ok(Number(timeline.n) >= 50000, `时序行数不足: ${timeline.n}`);
  assert.ok(Date.parse(timeline.last_at) - Date.parse(timeline.first_at) >= 1000 * 86400000,
    `时序跨度不足: ${timeline.first_at} -> ${timeline.last_at}`);
  assert.strictEqual(Number(timeline.timezone_shapes), 1);
  assert.strictEqual(Number(timeline.bad_time), 0);
  assert.ok(Number(batch.admitted) >= 1000, `准入批次不足: ${batch.admitted}`);
  assert.ok(Number(windows.dedup_windows) >= 1500 && Number(windows.window_types) >= 3);
  assert.ok(materials >= 3 && lineageMissing === 0 && snapshots >= Number(batch.admitted));
  assert.ok(Number(feedback.total) >= 300 && Number(feedback.classified) >= 300 && Number(feedback.a_batches) >= 50);
  assert.ok(Number(predictions.total) >= 800 && Number(predictions.targets) >= 3 && Number(predictions.months) >= 30 && Number(predictions.incomplete) === 0);
  assert.ok(stateRows.length === 12, `生命周期态数=${stateRows.length}`);
  assert.ok(monthCount >= 30, `任务月份数=${monthCount}`);
  assert.ok(Number(dag.independent_batch_count) >= 100, `DAG独立批次=${dag.independent_batch_count}`);
  console.log(JSON.stringify({ gate: 'TC65-TIMELINE+TC65-BATCH-CORPUS+TC65-TASK-CHAIN', report, timeline, batch, windows, materials, lineageMissing, snapshots, stateRows, monthCount, feedback, predictions, dag, result: 'GREEN' }));
  await mlStub.close();
  database.closeDatabase();
  app.quit();
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
