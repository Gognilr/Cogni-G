'use strict';
/* V6.7 H2：`target_summary` 是任务列表里人会读的一句话，前缀已由内部标记 `V65_SYNTHETIC_DEMO：`
   改成人话 `演示数据：`（见 src/tools/seed-factory/service.ts 的 DEMO_NOTE）。下方 SQL 同步了字面量，
   **行集合与计数一字未变**。更稳的键是血缘列 `data_origin='SYNTHETIC_DEMO'`——它比前缀多覆盖
   R23 批次证据锚那几条任务，换过去要连带重标定本文件的计数基线，故另行处理，本轮只同步前缀。 */

// TC65-TIMELINE / TC65-BATCH-CORPUS / TC65-TASK-CHAIN：全量生成只落隔离临时库。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

// E2：经济模块默认关闭后 seed-factory 不再生成经济价格账套/核算快照（见方案 §5 T2-1）；
// 本门的三年语料规模会触发 R23 v2 证据发布，其查询硬依赖 economic_calculation_runs，
// 与「经济模块是否下线」这个 UI/IPC 层开关无关，故显式打开生成态。
process.env.COGNIG_ECONOMICS = '1';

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
  const { mlReadinessService } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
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
    WHERE pack_id='v65-needle-coke-3y' AND target_summary LIKE '演示数据：任务 %'
    GROUP BY task_status ORDER BY task_status`).all();
  const monthCount = n(db, `SELECT COUNT(*) AS n FROM (
    SELECT strftime('%Y-%m',created_at) AS month FROM analysis_tasks
    WHERE pack_id='v65-needle-coke-3y' AND target_summary LIKE '演示数据：任务 %' GROUP BY month)`);
  const feedback = q(db, `SELECT COUNT(*) AS total,
      COUNT(DISTINCT CASE WHEN sample_class='A' THEN production_batch_id END) AS a_batches,
      COUNT(DISTINCT CASE WHEN sample_class IN ('A','B','C') THEN id END) AS classified
    FROM execution_feedbacks WHERE pack_id='v65-needle-coke-3y'`);
  const predictions = q(db, `SELECT COUNT(*) AS total,COUNT(DISTINCT target_field_code) AS targets,
      COUNT(DISTINCT substr(COALESCE(observed_at,created_at),1,7)) AS months,
      SUM(CASE WHEN predicted_lower IS NULL OR predicted_upper IS NULL OR actual_value IS NULL THEN 1 ELSE 0 END) AS incomplete
    FROM prediction_observations WHERE pack_id='v65-needle-coke-3y'`);
  const dag = deriveDagEvidenceSummary(db, 'needle_coke');
  const modelId = Number(db.prepare("SELECT id FROM ml_model_registry WHERE pack_id=? AND process_code=? ORDER BY id LIMIT 1")
    .get('v65-needle-coke-3y', 'needle_coke').id);
  assert.ok(modelId > 0, 'TC65-DOMAIN-REAL/TC65-ASSERT-TARGET 必须找到本次生成的模型登记');
  const readiness = mlReadinessService.getAll('needle_coke', modelId, db);
  const readinessByCapability = new Map(readiness.map(result => [result.capability, result]));
  const dagReadiness = readinessByCapability.get('dag');
  const trustReadiness = readinessByCapability.get('trust_score');
  assert.ok(dagReadiness && trustReadiness, `readiness 缺少 DAG/trust_score: ${JSON.stringify(readiness)}`);

  // R1 反例：把证据事件恢复成一次性写入时刻，时间轴必须重新变红；随后还原，
  // 保证后续收据仍来自正确的批次时间轴。
  const dagRecommendationTimes = db.prepare(`SELECT r.id,r.created_at,r.updated_at
    FROM recommendations r JOIN analysis_tasks t ON t.id=r.task_id
    WHERE t.process_code=? AND r.rejection_tags_json IS NOT NULL
      AND r.rejection_tags_json!='' AND r.rejection_tags_json!='[]'`).all('needle_coke');
  const collapsedAt = new Date().toISOString();
  const collapseRecommendation = db.prepare('UPDATE recommendations SET created_at=?,updated_at=? WHERE id=?');
  for (const row of dagRecommendationTimes) collapseRecommendation.run(collapsedAt, collapsedAt, row.id);
  const collapsedDag = deriveDagEvidenceSummary(db, 'needle_coke');
  assert.ok(Number(collapsedDag.time_span_days) < 1000,
    `TC65-DAG-TIMESPAN 反例未坍缩: ${collapsedDag.time_span_days}`);
  const collapsedReadiness = mlReadinessService.getAll('needle_coke', modelId, db);
  const collapsedDagReadiness = collapsedReadiness.find(result => result.capability === 'dag');
  assert.ok(collapsedDagReadiness && collapsedDagReadiness.quality_blockers.some(blocker => blocker.code === 'TIME_SPAN_INSUFFICIENT'),
    `写入时刻反例未触发 TIME_SPAN_INSUFFICIENT: ${JSON.stringify(collapsedDagReadiness)}`);
  const restoreRecommendation = db.prepare('UPDATE recommendations SET created_at=?,updated_at=? WHERE id=?');
  for (const row of dagRecommendationTimes) restoreRecommendation.run(row.created_at, row.updated_at, row.id);
  assert.ok(Number(timeline.n) >= 50000, `时序行数不足: ${timeline.n}`);
  assert.ok(Date.parse(timeline.last_at) - Date.parse(timeline.first_at) >= 1000 * 86400000,
    `时序跨度不足: ${timeline.first_at} -> ${timeline.last_at}`);
  assert.strictEqual(Number(timeline.timezone_shapes), 1);
  assert.strictEqual(Number(timeline.bad_time), 0);
  assert.ok(Number(batch.admitted) >= 1000, `准入批次不足: ${batch.admitted}`);
  // 窗口表 COUNT 仅作为 corpus 观察值；准入工况域必须以 readiness 服务实算为准。
  assert.ok(Number(windows.dedup_windows) >= 1500);
  assert.ok(readiness.every(result => result.operating_domain_count >= 3),
    `TC65-DOMAIN-REAL 准入工况域不足: ${JSON.stringify(readiness)}`);
  assert.ok(materials >= 3 && lineageMissing === 0 && snapshots >= Number(batch.admitted));
  assert.ok(Number(feedback.total) >= 300 && Number(feedback.classified) >= 300 && Number(feedback.a_batches) >= 50);
  // prediction_observations 的表行数、目标数和月份是数据形态观察值；有效样本由
  // trust_score 能力返回值断言，避免 COUNT(*) 把 A/B 过滤和去重损失隐藏掉。
  assert.ok(Number(trustReadiness.effective_sample_count) >= 800,
    `TC65-ASSERT-TARGET trust_score 有效样本不足: ${trustReadiness.effective_sample_count}`);
  assert.ok(Number(predictions.total) >= 800 && Number(predictions.targets) >= 3 && Number(predictions.months) >= 30 && Number(predictions.incomplete) === 0,
    `TC65-PREDICTION-SHAPE 预测观察形态不足: ${JSON.stringify(predictions)}`);
  // R37：LIFECYCLE_STATES 从 12 态收窄到 11 态（剔除瞬时态 calling_model——
  // 它只在调用模型期间存在几秒，任何静态语料铺出的 calling_model 任务都会在
  // 下一次应用启动被 runCallingModelWatchdog() 判定为僵死并回拨 analysis_failed，
  // 见 src/tools/seed-factory/service.ts 顶部 LIFECYCLE_STATES 的注释）。
  // 这里改的是"稳定态全谱覆盖"这个能力的实算目标值，不是为了凑过门放宽阈值：
  // 11 仍然是本次生成实际产出的全部稳定态数，等号未松动。
  assert.ok(stateRows.length === 11, `生命周期态数=${stateRows.length}`);
  assert.ok(!stateRows.some(row => row.task_status === 'calling_model'),
    `TC65-TASK-CHAIN 语料不得铺出瞬时态 calling_model：${JSON.stringify(stateRows)}`);
  assert.ok(monthCount >= 30, `任务月份数=${monthCount}`);
  assert.ok(Number(dagReadiness.independent_batch_count) >= 100, `DAG独立批次=${dagReadiness.independent_batch_count}`);
  assert.ok(Number(dag.time_span_days) >= 1000,
    `TC65-DAG-TIMESPAN 证据跨度不足: ${dag.time_span_days}`);
  assert.ok(Number(dagReadiness.time_span_days) >= 1000,
    `TC65-DAG-TIMESPAN readiness 证据跨度不足: ${dagReadiness.time_span_days}`);
  assert.ok(!dagReadiness.quality_blockers.some(blocker => blocker.code === 'TIME_SPAN_INSUFFICIENT'),
    `TC65-DAG-TIMESPAN readiness 仍被时间跨度阻塞: ${JSON.stringify(dagReadiness)}`);
  console.log(JSON.stringify({ gate: 'TC65-TIMELINE+TC65-BATCH-CORPUS+TC65-TASK-CHAIN+TC65-DAG-TIMESPAN+TC65-DOMAIN-REAL+TC65-ASSERT-TARGET', report, timeline, batch, windows, materials, lineageMissing, snapshots, stateRows, monthCount, feedback, predictions, dag, readiness, collapsedDag, collapsedDagReadiness, result: 'GREEN' }));
  await mlStub.close();
  database.closeDatabase();
  app.quit();
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
