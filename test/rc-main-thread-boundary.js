const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { app } = require('electron');
const Database = require('better-sqlite3');

async function main() {
  await app.whenReady();
  const {
    DbReadWorkerService,
    resolveWorkerDatabasePath,
  } = require('../dist/main/db-read-worker-service');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-rc-worker-'));
  const dbPath = path.join(tmpDir, 'worker.db');
  const db = new Database(dbPath);
  assert.strictEqual(resolveWorkerDatabasePath(db), path.resolve(dbPath));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, task_status TEXT NOT NULL, task_type TEXT NOT NULL DEFAULT 'current_optimization',
      process_code TEXT, production_batch_id TEXT);
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, field_code TEXT NOT NULL, actual_value REAL
    );
    CREATE TABLE task_field_mappings (
      id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, external_call_id INTEGER, strategy_type TEXT NOT NULL,
      desensitized_value TEXT NOT NULL, original_field_code TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO analysis_tasks(id, task_status, process_code, production_batch_id)
      VALUES (1, 'archived', 'plant', 'b1'), (2, 'draft', 'plant', 'b2'),
             (3, 'draft', 'other', 'b3');
  `);

  const insertValue = db.prepare(
    'INSERT INTO task_process_metric_values(task_id, field_code, actual_value) VALUES (1, ?, ?)'
  );
  db.transaction(() => {
    for (let i = 0; i < 80_000; i++) insertValue.run('temperature', i % 100);
  })();
  const insertMapping = db.prepare(`
    INSERT INTO task_field_mappings(task_id, strategy_type, desensitized_value, original_field_code, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const taskId of [1, 2, 3]) {
    insertMapping.run(taskId, 'P2', '15', 'f1', '2026-07-28T00:00:00Z');
    insertMapping.run(taskId, 'P2', '95', 'f2', '2026-07-28T00:00:01Z');
    insertMapping.run(taskId, 'P2', '125', 'f3', '2026-07-28T00:00:02Z');
  }

  // Electron/worker cold start plus an 80k-row native SQLite scan can exceed the
  // production default on a loaded Windows runner. Keep this functional fixture
  // generous; the dedicated timeout/recycle contract below still uses 80ms.
  const service = new DbReadWorkerService({ timeoutMs: 30_000 });
  let heartbeats = 0;
  let spinning = true;
  const heartbeat = setInterval(() => { heartbeats++; }, 1);
  const spinImmediate = () => {
    if (!spinning) return;
    heartbeats++;
    setImmediate(spinImmediate);
  };
  setImmediate(spinImmediate);
  const stats = await service.getHistoricalParamStats(dbPath, 'temperature');
  spinning = false;
  clearInterval(heartbeat);
  assert(stats);
  assert.strictEqual(stats.count, 80_000);
  assert.strictEqual(stats.min, 0);
  assert.strictEqual(stats.max, 99);
  assert(heartbeats > 0, `主事件循环在查询期间未产生 heartbeat（ticks=${heartbeats}）`);

  const k = await service.computeKAnonymity(dbPath, 1);
  assert.deepStrictEqual([k.available, k.k, k.vulnerable_fields, k.total_fields], [true, 2, [], 3]);
  for (let i = 0; i < 5; i++) insertMapping.run(1, 'P2', '125', 'f3', '2026-07-28T00:00:05Z');
  insertMapping.run(1, 'P0_BLOCK', 'hidden', 'f4', '2026-07-28T00:00:06Z');
  insertMapping.run(1, 'FIELD_ALIAS', 'F_ALIAS', 'f1', '2026-07-28T00:00:06Z');
  const repeated = await service.computeKAnonymity(dbPath, 1);
  assert.deepStrictEqual([repeated.k, repeated.total_fields, repeated.independent_batch_count], [2, 3, 2]);
  insertMapping.run(2, 'P2', '190', 'f3', '2026-07-28T00:00:06Z');
  const unique = await service.computeKAnonymity(dbPath, 1);
  assert.deepStrictEqual([unique.k, unique.vulnerable_fields], [1, ['f3']]);

  // 主连接未提交数据不得泄漏到 worker 的独立只读事务快照。
  db.exec('BEGIN');
  insertValue.run('snapshot', 10);
  const beforeCommit = await service.getHistoricalParamStats(dbPath, 'snapshot');
  assert.strictEqual(beforeCommit, null);
  db.exec('COMMIT');
  const afterCommit = await service.getHistoricalParamStats(dbPath, 'snapshot');
  assert(afterCommit);
  assert.strictEqual(afterCommit.count, 1);
  await service.close();

  let workerGeneration = 0;
  const fixture = path.join(__dirname, 'fixtures', 'rc-db-worker-fixture.js');
  const timeoutService = new DbReadWorkerService({
    // Leave enough time for a healthy Windows worker to start; the first fixture
    // worker spins forever, so it still deterministically exercises timeout/recycle.
    timeoutMs: 1_000,
    workerFactory: () => new Worker(fixture, { workerData: { hang: ++workerGeneration === 1 } }),
  });
  const timedOut = assert.rejects(
    timeoutService.getHistoricalParamStats(dbPath, 'temperature'),
    error => error && error.code === 'DB_READ_WORKER_TIMEOUT',
  );
  const queuedRead = timeoutService.getHistoricalParamStats(dbPath, 'temperature');
  const [, recovered] = await Promise.all([timedOut, queuedRead]);
  assert.strictEqual(recovered.count, 1);
  assert.strictEqual(workerGeneration, 2, '超时后必须创建全新 worker');
  await timeoutService.close();

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('[R-C] SQLite worker heartbeat / snapshot / timeout / recycle PASS');
  app.quit();
}

main().catch(error => {
  console.error(error);
  app.exit(1);
});
