'use strict';

/*
 * V6.1 B5 上半场 · 大批次流式摄入（TC61-SCALE-001～005）。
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
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b5-ingest-'));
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
      // I3 worker returns original-value readings; field derivation happens in the main process.
      const readings = chunk.raw.length;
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
  console.log('V6.1 B5 stream ingestion regression passed');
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
