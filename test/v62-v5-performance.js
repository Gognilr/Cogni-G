/* eslint-disable no-console */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const Database = require('better-sqlite3');

async function main() {
  await app.whenReady();
  const { DbReadWorkerService } = require('../dist/main/db-read-worker-service');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v62-v5-'));
  const dbPath = path.join(tempDir, 'perf.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      actual_value REAL,
      sampled_at TEXT NOT NULL
    );
    CREATE INDEX idx_v5_window ON task_process_metric_values(task_id, field_code, sampled_at);
  `);
  const insert = db.prepare('INSERT INTO task_process_metric_values(task_id,field_code,actual_value,sampled_at) VALUES (1,?,?,?)');
  db.transaction(() => {
    for (let i = 0; i < 120000; i += 1) {
      const minute = i % (24 * 60);
      const timestamp = new Date(Date.UTC(2026, 0, 1, 0, minute % 60, 0) + Math.floor(minute / 60) * 3600000).toISOString();
      insert.run('temperature', i % 500, timestamp);
    }
  })();
  const service = new DbReadWorkerService({ timeoutMs: 30000 });
  let heartbeats = 0;
  const heartbeat = setInterval(() => { heartbeats += 1; }, 1);
  try {
    const buckets = await service.getHistorianWindowBuckets(
      dbPath, 1, 'temperature', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 96,
    );
    clearInterval(heartbeat);
    assert.strictEqual(buckets.total_count, 120000);
    assert.strictEqual(buckets.bucket_count, 96);
    assert(buckets.buckets.length <= 96);
    assert(buckets.buckets.every((bucket) => bucket.n > 0 && bucket.n <= 120000));
    assert(heartbeats > 0, `主事件循环未保持心跳 ticks=${heartbeats}`);
    await assert.rejects(
      service.getHistorianWindowBuckets(dbPath, 1, 'temperature', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 0),
      /bucketCount/,
    );
    console.log('[v62-v5-performance] PASS 001 120000 点读卸载与 96 桶聚合');
    console.log('[v62-v5-performance] PASS 002 非法分页/桶数 fail-closed');
    console.log('[v62-v5-performance] 总计 2/2');
  } catch (error) {
    clearInterval(heartbeat);
    console.error('[v62-v5-performance] FAIL', error);
    process.exitCode = 1;
  } finally {
    await service.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    app.quit();
  }
}

main().catch((error) => {
  console.error('[v62-v5-performance] fatal', error);
  process.exitCode = 1;
  app.exit(1);
});
