'use strict';

/*
 * V6.1 B5 · 大批次流式摄入与查询性能门专项（TC61-SCALE-001～010）。
 *
 * 本专项证明两件事，缺一不可：
 *  ① 摄入侧：50 万数据行 / 200 万单元格的宽表在解析→映射→分块回传的全过程中，
 *    主进程一次只接收有界读数，完整样本集永不常驻；超限、取消和坏行都在写库前定性。
 *  ② 查询侧：多回执百万测点下，按时间窗和按回执两类真实查询各自命中 v65 覆盖索引
 *    （EXPLAIN QUERY PLAN 不得出现 SCAN），并满足耗时门。
 *
 * 规模数据一律在本专项内即时生成，不依赖任何现场库或夹具快照。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b5-scale-'));
let database;

// —— 摄入规模基线：50 万数据行 × (1 时间列 + 3 位号列) = 200 万单元格 ——
const SCALE_ROWS = 500_000;
const SCALE_TAGS = ['B5.TI-001', 'B5.PI-002', 'B5.FI-003'];
const CHUNK_READINGS = 5_000;

// —— 查询规模基线：多回执百万测点 ——
const QUERY_SAMPLES = 1_000_000;
const QUERY_RECEIPTS = 5;

// 耗时门取宽松上界：本门用于拦「索引错位导致的数量级退化」，不是机器性能排名。
const MAX_QUERY_MS = 1_500;

function writeWideCsv(filePath, rows) {
  const stream = fs.createWriteStream(filePath, { encoding: 'utf8' });
  let writeError = null;
  stream.on('error', error => { writeError = error; });
  const write = chunk => new Promise((resolve, reject) => {
    if (writeError) { reject(writeError); return; }
    if (stream.write(chunk)) resolve();
    else stream.once('drain', resolve);
  });
  return (async () => {
    await write(`timestamp,${SCALE_TAGS.join(',')}\n`);
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    let buffer = '';
    let cells = 0;
    for (let i = 0; i < rows; i++) {
      // 每 5 万行放一个无法解析的时间戳，验证坏行被计数而不是静默丢弃。
      const stamp = i > 0 && i % 50_000 === 0
        ? 'not-a-timestamp'
        : new Date(base + i * 1000).toISOString().slice(0, 19).replace('T', ' ');
      buffer += `${stamp},${(i % 900) / 10 + 10},${(i % 700) / 10 + 20},${(i % 500) / 10 + 30}\n`;
      cells += 1 + SCALE_TAGS.length;
      if (buffer.length >= 1 << 20) {
        await write(buffer);
        buffer = '';
      }
    }
    if (buffer) await write(buffer);
    await new Promise(resolve => stream.end(resolve));
    if (writeError) throw writeError;
    return cells;
  })();
}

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
  database.initDatabase(path.join(testDir, 'b5-scale.db'));
  const db = database.getDatabase();

  const {
    streamHistorianFile,
    HistorianImportCancelledError,
  } = require(path.join(root, 'dist', 'services', 'historian-stream-ingestion-service'));

  const mappings = new Map(SCALE_TAGS.map((tag, index) => [
    tag,
    { field_code: `b5_field_${index + 1}`, scale: 1, offset: 0 },
  ]));

  // ── TC61-SCALE-001：50 万行 / 200 万单元格宽表流式摄入 ───────────────────
  const csvPath = path.join(testDir, 'b5-scale.csv');
  const cells = await writeWideCsv(csvPath, SCALE_ROWS);
  assert.strictEqual(cells, SCALE_ROWS * (1 + SCALE_TAGS.length));
  assert(cells >= 2_000_000, `单元格规模 ${cells} 未达 200 万基线`);
  const fileBytes = fs.statSync(csvPath).size;

  let metadata = null;
  let chunkCount = 0;
  let maxChunkReadings = 0;
  let receivedReadings = 0;
  let peakHeapDelta = 0;
  const baselineHeap = process.memoryUsage().heapUsed;
  const result = await streamHistorianFile({
    filePath: csvPath,
    layout: 'wide',
    maxDataRows: SCALE_ROWS,
    mappings,
    onMetadata(value) { metadata = value; },
    onChunk(chunk) {
      chunkCount++;
      const readings = chunk.samples.length + chunk.unmapped.length;
      maxChunkReadings = Math.max(maxChunkReadings, readings);
      receivedReadings += readings;
      // 主进程只累计计数，立即丢弃读数本体；峰值堆增量即为"是否常驻"的探针。
      peakHeapDelta = Math.max(peakHeapDelta, process.memoryUsage().heapUsed - baselineHeap);
    },
  });
  assert(metadata, '流式摄入必须先回传文件元数据');
  assert.strictEqual(metadata.dataRowCount, SCALE_ROWS);
  assert.strictEqual(metadata.kind, 'csv');
  assert.strictEqual(metadata.header.length, 1 + SCALE_TAGS.length);
  console.log(`✓ TC61-SCALE-001 ${SCALE_ROWS} 行 / ${cells} 单元格 / ${(fileBytes / 1048576).toFixed(1)}MiB 宽表完成流式摄入`);

  // ── TC61-SCALE-002：分块有界，完整样本集不常驻主进程 ─────────────────────
  assert(chunkCount > 100, `分块数 ${chunkCount} 过少，说明未真正分块回传`);
  assert(
    maxChunkReadings <= CHUNK_READINGS,
    `单次回传读数 ${maxChunkReadings} 超过 ${CHUNK_READINGS} 上界`,
  );
  assert.strictEqual(receivedReadings, result.mappedReadings + result.unmappedReadings);
  assert(receivedReadings > 1_400_000, `有效读数 ${receivedReadings} 未达规模基线`);
  // 汇总回执只带统计与去重后的位号/字段清单，不得夹带逐点数组。
  for (const key of Object.keys(result)) {
    if (!Array.isArray(result[key])) continue;
    assert(
      result[key].length <= SCALE_TAGS.length + 20,
      `汇总结果 ${key} 长度 ${result[key].length} 疑似逐点数组`,
    );
  }
  // 200 万读数若整体常驻，仅对象本体即数百 MiB；此处取 320MiB 作回归探针上界。
  assert(
    peakHeapDelta < 320 * 1024 * 1024,
    `主进程峰值堆增量 ${(peakHeapDelta / 1048576).toFixed(1)}MiB 过高，疑似完整样本常驻`,
  );
  console.log(`✓ TC61-SCALE-002 ${chunkCount} 个分块、单块≤${maxChunkReadings} 读数、峰值堆增量 ${(peakHeapDelta / 1048576).toFixed(1)}MiB`);

  // ── TC61-SCALE-003：坏行被计数并给出人语样例，不静默丢弃 ─────────────────
  const expectedBadRows = Math.floor((SCALE_ROWS - 1) / 50_000);
  assert.strictEqual(result.badRows, expectedBadRows);
  assert(result.badRowExamples.length > 0 && result.badRowExamples.length <= 20);
  assert(/时间戳无法解析/.test(result.badRowExamples[0]), '坏行样例必须是人语说明');
  assert(result.rowValidity > 0 && result.rowValidity <= 1);
  // 如实锁定既有口径：rowValidity 是保留两位小数的 0~1 评分，50 万行下 9 条坏行
  // 四舍五入后仍显示 1.00。坏行的权威口径是 badRows/badRowExamples（此处已断言不为 0），
  // 评分粒度不足以表达大文件的稀疏坏行 —— 属 M7 质量门接线范围，B5 不在此改评分语义。
  assert.strictEqual(result.rowValidity, Math.round((1 - expectedBadRows / SCALE_ROWS) * 100) / 100);
  console.log(`✓ TC61-SCALE-003 坏行 ${result.badRows} 条被计数（行有效率评分 ${result.rowValidity}，两位小数粒度）`);

  // ── TC61-SCALE-004：超过单文件行数上限在写库前阻断 ───────────────────────
  await assert.rejects(
    streamHistorianFile({
      filePath: csvPath,
      layout: 'wide',
      maxDataRows: SCALE_ROWS - 1,
      mappings,
      onMetadata() { assert.fail('超限文件不得回传元数据'); },
      onChunk() { assert.fail('超限文件不得回传任何读数'); },
    }),
    error => {
      assert.strictEqual(error.errorCode, 'IMPORT_ROW_LIMIT');
      return true;
    },
  );
  console.log('✓ TC61-SCALE-004 超过单文件行数上限在产生任何暂存事实前阻断');

  // ── TC61-SCALE-005：中途取消立即停摄入且不返回结果 ───────────────────────
  const controller = new AbortController();
  let cancelledChunks = 0;
  await assert.rejects(
    streamHistorianFile({
      filePath: csvPath,
      layout: 'wide',
      maxDataRows: SCALE_ROWS,
      mappings,
      signal: controller.signal,
      onMetadata() {},
      onChunk() {
        cancelledChunks++;
        if (cancelledChunks === 3) controller.abort();
      },
    }),
    error => {
      assert(error instanceof HistorianImportCancelledError);
      assert.strictEqual(error.errorCode, 'HISTORIAN_IMPORT_CANCELLED');
      return true;
    },
  );
  assert(cancelledChunks >= 3 && cancelledChunks < chunkCount, '取消后不应继续消费完整文件');
  console.log(`✓ TC61-SCALE-005 第 ${cancelledChunks} 块取消后立即中止，未返回导入结果`);
  fs.rmSync(csvPath, { force: true });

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

  console.log('V6.1 B5 stream ingestion & query scale regression passed');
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
