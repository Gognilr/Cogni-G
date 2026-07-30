'use strict';

/*
 * V6.1 B5 下半场 · 多回执百万测点查询性能门（TC61-SCALE-006～010）。
 *
 * 证明多回执百万测点下，批次建任务的时间窗聚合、不带字段 JOIN 的纯时间窗探测
 * 和按文件导入回执的查询各自走索引（EXPLAIN QUERY PLAN 不得出现 SCAN）并满足耗时门，
 * 且 v65 索引包可反向摘除、由重迁回补。
 *
 * 与上半场 v61-b5-stream-ingest.js 刻意分进程：那一半要开工作线程解析 50 万行，
 * 本半场要建数十 MiB 的库；两者放同一进程时，退出阶段工作线程与大文件句柄
 * 同时收尾会让 Windows 上的 libuv IOCP 报错并把退出码顶成 3，掩盖真实结果。
 *
 * 规模数据一律在本专项内即时生成，不依赖任何现场库或夹具快照。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b5-query-'));
let database;

// —— 查询规模基线：多回执百万测点 ——
const QUERY_SAMPLES = 1_000_000;
const QUERY_RECEIPTS = 5;

// 耗时门取宽松上界：本门用于拦「索引错位导致的数量级退化」，不是机器性能排名。
const MAX_QUERY_MS = 1_500;

function planOf(db, sql, params) {
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params)
    .map(row => row.detail)
    .join(' | ');
}

function medianMs(runs, fn) {
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const started = process.hrtime.bigint();
    fn();
    samples.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

async function main() {
  app.setPath('userData', testDir);
  await app.whenReady();
  database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(testDir, 'b5-query.db'));
  const db = database.getDatabase();

  // ── 构造多回执百万测点查询基线 ───────────────────────────────────────────
  db.prepare("INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES ('B5-PC','B5 工艺')").run();
  const fieldCodes = [];
  for (let i = 1; i <= 20; i++) {
    const code = `b5_scale_f${i}`;
    fieldCodes.push(code);
    db.prepare(`INSERT OR REPLACE INTO field_dictionary
      (field_code, field_name, unit, field_category, process_code)
      VALUES (?,?,?,?,?)`).run(code, `B5 规模字段 ${i}`, 'C', 'process', 'B5-PC');
  }
  const receiptIds = [];
  for (let i = 0; i < QUERY_RECEIPTS; i++) {
    const info = db.prepare(`INSERT INTO historian_import_batches
      (file_name, file_sha256, row_count, time_from, time_to, status, imported_by, imported_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      `b5-scale-${i}.csv`, `${i}`.padStart(64, 'b'), QUERY_SAMPLES / QUERY_RECEIPTS,
      '2026-01-01 00:00:00', '2026-03-01 00:00:00', 'imported', 'b5-scale', '2026-07-30 00:00:00',
    );
    receiptIds.push(info.lastInsertRowid);
  }
  // 用递归 CTE 直接在 SQLite 内生成，避免百万次 JS→原生往返拖垮专项耗时。
  const perField = QUERY_SAMPLES / fieldCodes.length;
  const insertBulk = db.transaction(() => {
    for (let f = 0; f < fieldCodes.length; f++) {
      db.prepare(`WITH RECURSIVE seq(n) AS (
          SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1 < ?
        )
        INSERT INTO historian_samples (batch_id, field_code, sampled_at, value)
        SELECT ?, ?, datetime('2026-01-01 00:00:00', '+' || n || ' seconds'), (n % 1000) / 10.0
        FROM seq`).run(perField, receiptIds[f % receiptIds.length], fieldCodes[f]);
    }
  });
  insertBulk();
  const totalSamples = db.prepare('SELECT COUNT(*) AS n FROM historian_samples').get().n;
  assert.strictEqual(totalSamples, QUERY_SAMPLES);
  const distinctReceipts = db.prepare('SELECT COUNT(DISTINCT batch_id) AS n FROM historian_samples').get().n;
  assert.strictEqual(distinctReceipts, QUERY_RECEIPTS);
  // 刻意不在此处 ANALYZE：全仓 database.ts / db-migrations.ts 均不执行 ANALYZE，
  // 因此真实现场库没有 sqlite_stat1，查询计划必须在"无统计信息"这一生产条件下成立。
  assert(
    !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_stat1'").get(),
    '生产条件基线不得预置统计信息',
  );
  console.log(`✓ TC61-SCALE-006 已建立 ${totalSamples} 测点 / ${distinctReceipts} 个文件导入回执的查询基线（无统计信息，同现场）`);

  // ── TC61-SCALE-007：带字段 JOIN 的时间窗聚合全程走索引（修正 F-40 的判断）──
  // 与 production-batch-task-service.ts 的批次建任务聚合同形。本用例的结论是
  // **基线索引已足够**：SQLite 用 idx_field_process 驱动外层、对每个字段走
  // idx_hist_field_time 范围定位。据此 v65 不为该查询增设覆盖索引（见迁移注释）。
  const windowStart = '2026-01-01 02:00:00';
  const windowEnd = '2026-01-01 03:00:00';
  const windowSql = `SELECT s.field_code, COUNT(*) AS count, AVG(s.value) AS mean,
      MIN(s.value) AS min, MAX(s.value) AS max
    FROM historian_samples s
    JOIN field_dictionary f ON f.field_code = s.field_code
    WHERE s.sampled_at >= ? AND s.sampled_at <= ? AND s.value IS NOT NULL AND f.process_code = ?
    GROUP BY s.field_code`;
  const windowParams = [windowStart, windowEnd, 'B5-PC'];
  const windowPlan = planOf(db, windowSql, windowParams);
  assert(
    !/SCAN historian_samples/.test(windowPlan),
    `时间窗聚合退化为全表扫描：${windowPlan}`,
  );
  assert(
    /idx_hist_field_time/.test(windowPlan),
    `时间窗聚合未使用字段+时间索引：${windowPlan}`,
  );
  const windowRows = db.prepare(windowSql).all(...windowParams);
  assert(windowRows.length > 0, '时间窗聚合必须返回真实字段统计');
  const windowMs = medianMs(5, () => db.prepare(windowSql).all(...windowParams));
  assert(windowMs <= MAX_QUERY_MS, `时间窗聚合 median ${windowMs.toFixed(1)}ms > ${MAX_QUERY_MS}ms`);
  console.log(`✓ TC61-SCALE-007 批次建任务时间窗聚合全程走索引，median ${windowMs.toFixed(1)}ms`);

  // 同一形态在有统计信息时可能改走 idx_hist_field_time 的 skip-scan；仍属索引定位，
  // 但绝不允许退化为全表扫描。现场库无 ANALYZE，此处只作前瞻性防回归。
  db.exec('ANALYZE');
  const analyzedPlan = planOf(db, windowSql, windowParams);
  assert(
    !/SCAN historian_samples/.test(analyzedPlan),
    `有统计信息时时间窗聚合退化为全表扫描：${analyzedPlan}`,
  );
  const analyzedMs = medianMs(5, () => db.prepare(windowSql).all(...windowParams));
  assert(analyzedMs <= MAX_QUERY_MS, `有统计信息时时间窗聚合 median ${analyzedMs.toFixed(1)}ms > ${MAX_QUERY_MS}ms`);
  // 复位回"无统计信息"的现场条件，后续断言不被本段临时统计干扰。
  db.exec('DELETE FROM sqlite_stat1; ANALYZE sqlite_master;');

  // ── TC61-SCALE-008：不带字段 JOIN 的纯时间窗探测命中 v65 的 idx_hist_time ──
  // 与 batch-assembly-service.ts 的过程窗样本探测同形；该形态在 v65 前无任何可用索引。
  const probeSql = 'SELECT 1 FROM historian_samples WHERE sampled_at >= ? AND sampled_at <= ? LIMIT 1';
  const probeParams = [windowStart, windowEnd];
  const probePlan = planOf(db, probeSql, probeParams);
  assert(
    /idx_hist_time/.test(probePlan),
    `纯时间窗探测未命中 v65 的 idx_hist_time：${probePlan}`,
  );
  assert(!/SCAN historian_samples/.test(probePlan), `纯时间窗探测退化为全表扫描：${probePlan}`);
  const probeMs = medianMs(5, () => db.prepare(probeSql).get(...probeParams));
  assert(probeMs <= MAX_QUERY_MS, `纯时间窗探测 median ${probeMs.toFixed(1)}ms > ${MAX_QUERY_MS}ms`);
  console.log(`✓ TC61-SCALE-008 纯时间窗探测命中 idx_hist_time，median ${probeMs.toFixed(1)}ms`);

  // ── TC61-SCALE-009：回执维度查询命中 idx_hist_batch_time ─────────────────
  const receiptSql = 'SELECT COUNT(*) AS n FROM historian_samples WHERE batch_id = ?';
  const receiptPlan = planOf(db, receiptSql, [receiptIds[0]]);
  assert(
    /idx_hist_batch_time/.test(receiptPlan),
    `回执计数未命中 idx_hist_batch_time：${receiptPlan}`,
  );
  assert(!/SCAN historian_samples/.test(receiptPlan), `回执计数退化为全表扫描：${receiptPlan}`);
  const receiptWindowSql = `SELECT field_code, sampled_at, value FROM historian_samples
    WHERE batch_id = ? AND sampled_at >= ? AND sampled_at <= ? ORDER BY sampled_at LIMIT 500`;
  const receiptWindowPlan = planOf(db, receiptWindowSql, [receiptIds[0], windowStart, windowEnd]);
  assert(
    /idx_hist_batch_time/.test(receiptWindowPlan),
    `回执时间窗查询未命中 idx_hist_batch_time：${receiptWindowPlan}`,
  );
  const receiptMs = medianMs(5, () => db.prepare(receiptSql).get(receiptIds[0]));
  assert(receiptMs <= MAX_QUERY_MS, `回执计数 median ${receiptMs.toFixed(1)}ms > ${MAX_QUERY_MS}ms`);
  console.log(`✓ TC61-SCALE-009 回执维度查询命中 idx_hist_batch_time，median ${receiptMs.toFixed(1)}ms`);

  // ── TC61-SCALE-010：v65 索引包可反向摘除并由重迁回补 ─────────────────────
  // 演练刻意换一个全新小库：查询计划只取决于索引结构，与行数无关；而对上面那个
  // 百万测点大库做 close→init 会触发 DB-Guard 对数十 MiB 文件做健康快照，
  // 快照尚在复制时 app.exit 会让进程以非 0 码退出（实测退出码 3）。
  const mig = require(path.join(root, 'dist', 'main', 'db-migrations'));
  assert(typeof mig.V65_REVERSE_SQL === 'string' && mig.V65_REVERSE_SQL.trim().length > 0);
  const drillPath = path.join(testDir, 'b5-migration-drill.db');
  database.closeDatabase();
  database.initDatabase(drillPath);
  const drill = database.getDatabase();
  const indexNames = source => new Set(source.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='historian_samples'",
  ).all().map(row => row.name));
  assert(indexNames(drill).has('idx_hist_field_time'), 'v65 不得替换基线索引');
  assert(indexNames(drill).has('idx_hist_time') && indexNames(drill).has('idx_hist_batch_time'),
    '新库首次迁移即应带上 v65 两条索引');
  drill.exec(mig.V65_REVERSE_SQL);
  const afterReverse = indexNames(drill);
  assert(!afterReverse.has('idx_hist_time') && !afterReverse.has('idx_hist_batch_time'));
  assert(afterReverse.has('idx_hist_field_time'), '反向脚本不得误删基线索引');
  // 判别力自证：摘掉两条新索引后，这正是 v65 之前的真实形态——两类查询都退化为全表扫描。
  assert(
    /SCAN historian_samples/.test(planOf(drill, probeSql, probeParams)),
    '摘除 idx_hist_time 后纯时间窗探测仍未退化，说明该断言不具判别力',
  );
  assert(
    /SCAN historian_samples/.test(planOf(drill, receiptSql, [receiptIds[0]])),
    '摘除 idx_hist_batch_time 后回执计数仍未退化，说明该断言不具判别力',
  );
  drill.pragma('user_version = 64');
  database.closeDatabase();
  database.initDatabase(drillPath);
  const remigrated = database.getDatabase();
  assert.strictEqual(remigrated.pragma('user_version', { simple: true }), mig.LATEST_MIGRATION_VERSION);
  const rebuilt = indexNames(remigrated);
  assert(rebuilt.has('idx_hist_time') && rebuilt.has('idx_hist_batch_time'), '重迁未回补 v65 索引');
  assert(
    /idx_hist_time/.test(planOf(remigrated, probeSql, probeParams)),
    '重迁后纯时间窗探测应重新命中 idx_hist_time',
  );
  console.log('✓ TC61-SCALE-010 v65 索引包反向摘除与重迁回补均可验证');

  console.log('V6.1 B5 query scale regression passed');
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(testDir, { recursive: true, force: true }); } catch (_) {}
    // 本专项会留下数十 MiB 的库文件与 DB-Guard 健康快照。清理这些大文件后立刻
    // app.exit，libuv 线程池里尚未收尾的文件句柄会让进程以非 0 码退出
    // （Windows 上表现为 PostQueuedCompletionStatus，实测退出码 3），
    // 掩盖真实测试结果。让事件循环先排空一轮再退出。
    setTimeout(() => app.exit(process.exitCode || 0), 500);
  });
