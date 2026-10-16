'use strict';

// 隔离 DDL 结构对照，不启动产品、不跑迁移、不写入仓库数据库。
// 运行：node docs/V6.9/取证/G8-存储结构对照-20261016.js
// 数据库只能创建在本脚本固定的 E:\CogniG-scratch 子目录。
const Database = require('../../../node_modules/better-sqlite3');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const repoRoot = path.resolve(__dirname, '../../..');
const scratchRoot = path.resolve('E:\\CogniG-scratch');
const scratchDir = path.resolve(scratchRoot, 'v69-g8-structural-probe-20261016');
const SCRATCH_PREFIX = `${scratchRoot}${path.sep}`;
if (!scratchDir.startsWith(SCRATCH_PREFIX)) throw new Error(`scratch path escaped root: ${scratchDir}`);
const outputPath = path.join(__dirname, 'G8-存储结构对照-20261016.json');
const rawPack = JSON.parse(fs.readFileSync(path.join(repoRoot, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
const fieldCodes = rawPack?.payload?.field_dictionary?.slice(0, 10).map(x => x.field_code);
if (rawPack?.manifest?.process_code !== 'fcc' || !fieldCodes || fieldCodes.length !== 10
  || fieldCodes.some(x => typeof x !== 'string' || !x.startsWith('fcc_'))) {
  throw new Error('fcc.cgpack did not provide ten valid FCC field codes');
}

const ROWS_PER_FIELD = 100_000;
const READING_COUNT = ROWS_PER_FIELD * fieldCodes.length;
const RANGE_START = new Date(Date.UTC(2026, 0, 1) + 48_000 * 60_000).toISOString();
const RANGE_END = new Date(Date.UTC(2026, 0, 1) + 49_439 * 60_000).toISOString();
const timestamps = Array.from({ length: ROWS_PER_FIELD }, (_, i) =>
  new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString());

function createDatabase(file, includeProjection, sourceCount) {
  const db = new Database(file);
  db.pragma('journal_mode = DELETE');
  db.pragma('page_size = 4096');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE historian_import_batches(batch_id INTEGER PRIMARY KEY, process_code TEXT NOT NULL,
      data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING');
    CREATE TABLE historian_observations (
      observation_id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL, sampled_at TEXT NOT NULL, value REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(field_code, sampled_at)
    );
    CREATE INDEX idx_obs_field_time ON historian_observations(field_code, sampled_at);
    CREATE INDEX idx_obs_time ON historian_observations(sampled_at);
    CREATE TABLE historian_observation_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT, observation_id INTEGER NOT NULL, batch_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(observation_id, batch_id),
      FOREIGN KEY(observation_id) REFERENCES historian_observations(observation_id),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_obs_src_batch ON historian_observation_sources(batch_id);
    CREATE INDEX idx_obs_src_obs ON historian_observation_sources(observation_id);
    CREATE TABLE historian_observation_conflicts (
      conflict_id INTEGER PRIMARY KEY AUTOINCREMENT, field_code TEXT NOT NULL, sampled_at TEXT NOT NULL,
      existing_value REAL NOT NULL, incoming_value REAL NOT NULL, existing_batch INTEGER, incoming_batch INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RESOLVED_KEEP','RESOLVED_REPLACE','REJECTED')),
      resolved_by TEXT, resolved_at TEXT, resolution_note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(existing_batch) REFERENCES historian_import_batches(batch_id),
      FOREIGN KEY(incoming_batch) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_obs_conflict_key ON historian_observation_conflicts(field_code,sampled_at,status);
    ${includeProjection ? `CREATE TABLE historian_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER NOT NULL, field_code TEXT NOT NULL,
      sampled_at TEXT NOT NULL, value REAL NOT NULL, pack_id TEXT,
      data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING', UNIQUE(field_code,sampled_at),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_hist_field_time ON historian_samples(field_code,sampled_at);
    CREATE INDEX idx_hist_time ON historian_samples(sampled_at);
    CREATE INDEX idx_hist_batch_time ON historian_samples(batch_id,sampled_at);` : ''}
  `);
  db.prepare("INSERT INTO historian_import_batches(batch_id,process_code,data_origin) VALUES(1,'fcc','SYNTHETIC_DEMO')").run();
  if (sourceCount === 2) db.prepare("INSERT INTO historian_import_batches(batch_id,process_code,data_origin) VALUES(2,'fcc','SYNTHETIC_DEMO')").run();
  return db;
}

function elapsed(run) {
  const start = performance.now();
  const result = run();
  return { ms: Number((performance.now() - start).toFixed(3)), result };
}

function executeAggregate(db) {
  return db.prepare(`SELECT field_code,COUNT(*) AS n,AVG(value) AS mean
    FROM historian_observations WHERE sampled_at>=? AND sampled_at<=?
    GROUP BY field_code ORDER BY field_code`).all(RANGE_START, RANGE_END);
}

function executeFieldSeries(db) {
  return db.prepare(`SELECT observation_id,field_code,sampled_at,value FROM historian_observations
    WHERE field_code=? AND sampled_at>=? AND sampled_at<=? ORDER BY sampled_at`)
    .all(fieldCodes[0], RANGE_START, RANGE_END);
}

function executeReceiptScan(db, batchId) {
  const rows = db.prepare(`SELECT o.field_code,o.sampled_at,o.value FROM historian_observation_sources s
    JOIN historian_observations o ON o.observation_id=s.observation_id
    WHERE s.batch_id=? ORDER BY o.field_code,o.sampled_at`).iterate(batchId);
  let count = 0;
  let checksum = 0;
  for (const row of rows) { count += 1; checksum += row.value; }
  return { count, checksum: Number(checksum.toFixed(3)) };
}

function plan(db, sql, params) {
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map(row => ({ id: row.id, parent: row.parent, detail: row.detail }));
}

function bench(db, batchId) {
  const aggregateSql = `SELECT field_code,COUNT(*) AS n,AVG(value) AS mean FROM historian_observations
    WHERE sampled_at>=? AND sampled_at<=? GROUP BY field_code ORDER BY field_code`;
  const fieldSql = `SELECT observation_id,field_code,sampled_at,value FROM historian_observations
    WHERE field_code=? AND sampled_at>=? AND sampled_at<=? ORDER BY sampled_at`;
  const receiptSql = `SELECT o.field_code,o.sampled_at,o.value FROM historian_observation_sources s
    JOIN historian_observations o ON o.observation_id=s.observation_id
    WHERE s.batch_id=? ORDER BY o.field_code,o.sampled_at`;
  const coldAggregate = elapsed(() => executeAggregate(db));
  const coldField = elapsed(() => executeFieldSeries(db));
  const coldReceipt = elapsed(() => executeReceiptScan(db, batchId));
  const warm = fn => Array.from({ length: 5 }, () => elapsed(fn));
  const warmAggregate = warm(() => executeAggregate(db));
  const warmField = warm(() => executeFieldSeries(db));
  const warmReceipt = warm(() => executeReceiptScan(db, batchId));
  return {
    range: { start: RANGE_START, end: RANGE_END },
    field_time_series: { cold_first_after_reopen_ms: coldField.ms, rows: coldField.result.length,
      warm_ms: warmField.map(x => x.ms), explain: plan(db, fieldSql, [fieldCodes[0], RANGE_START, RANGE_END]) },
    receipt_join_scan: { cold_first_after_reopen_ms: coldReceipt.ms, ...coldReceipt.result,
      warm_ms: warmReceipt.map(x => x.ms), explain: plan(db, receiptSql, [batchId]) },
    time_range_aggregate: { cold_first_after_reopen_ms: coldAggregate.ms,
      rows: coldAggregate.result.reduce((n, x) => n + x.n, 0), field_count: coldAggregate.result.length,
      warm_ms: warmAggregate.map(x => x.ms), explain: plan(db, aggregateSql, [RANGE_START, RANGE_END]) },
    cold_definition: '首次查询发生在写入连接关闭、重新打开数据库后的第一次服务端查询；Windows OS 文件缓存未清空，因此不是物理冷盘测量。warm 为其后连续 5 次。',
  };
}

function runScenario(name, includeProjection, sourceCount) {
  const file = path.resolve(scratchDir, `${name}.db`);
  if (!file.startsWith(SCRATCH_PREFIX)) throw new Error(`database path escaped scratch root: ${file}`);
  if (fs.existsSync(file)) throw new Error(`refusing to overwrite existing scratch database: ${file}`);
  let db = createDatabase(file, includeProjection, sourceCount);
  const insertObservation = db.prepare('INSERT INTO historian_observations(field_code,sampled_at,value) VALUES(?,?,?)');
  const insertSource = db.prepare('INSERT INTO historian_observation_sources(observation_id,batch_id) VALUES(?,?)');
  const insertProjection = includeProjection
    ? db.prepare("INSERT INTO historian_samples(batch_id,field_code,sampled_at,value,pack_id,data_origin) VALUES(1,?,?,?,NULL,'SYNTHETIC_DEMO')")
    : null;
  const write = elapsed(() => db.transaction(() => {
    for (let f = 0; f < fieldCodes.length; f += 1) {
      const code = fieldCodes[f];
      for (let i = 0; i < ROWS_PER_FIELD; i += 1) {
        const value = 100 + f * 10 + (i % 1000) / 100;
        const sampledAt = timestamps[i];
        const id = insertObservation.run(code, sampledAt, value).lastInsertRowid;
        insertSource.run(id, 1);
        if (sourceCount === 2) insertSource.run(id, 2);
        if (insertProjection) insertProjection.run(code, sampledAt, value);
      }
    }
  })());
  const vac = elapsed(() => db.exec('VACUUM'));
  const counts = Object.fromEntries(['historian_observations','historian_observation_sources','historian_observation_conflicts',
    ...(includeProjection ? ['historian_samples'] : [])].map(table => [table, db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n]));
  const fileBytes = fs.statSync(file).size;
  db.close();
  db = new Database(file, { readonly: true, fileMustExist: true });
  const queries = bench(db, 1);
  db.close();
  return { name, schema: includeProjection ? 'three-table projection DDL' : 'canonical observation + sources; projection DDL omitted',
    sources_per_observation: sourceCount, unique_readings: READING_COUNT, field_codes: fieldCodes,
    counts, write_ms: write.ms, vacuum_ms: vac.ms, database_bytes_after_vacuum: fileBytes,
    bytes_per_unique_reading: Number((fileBytes / READING_COUNT).toFixed(3)), queries,
    scratch_database_path: file };
}

if (require.main === module) {
  fs.mkdirSync(scratchDir, { recursive: true });
  const results = [];
  for (const [name, projection, sources] of [
    ['current-single-source', true, 1],
    ['current-two-sources', true, 2],
    ['no-projection-single-source', false, 1],
    ['no-projection-two-sources', false, 2],
  ]) results.push(runScenario(name, projection, sources));
  const result = {
    purpose: '隔离 synthetic SQLite DDL 结构对照；不代表产品实施完成、产品性能门或现场容量保证。',
    exit_code: 0,
    node: process.version,
    better_sqlite3: require('../../../node_modules/better-sqlite3/package.json').version,
    pack_id: rawPack.manifest.pack_id,
    process_code: rawPack.manifest.process_code,
    input_field_codes: fieldCodes,
    rows_per_field: ROWS_PER_FIELD,
    unique_readings_per_scenario: READING_COUNT,
    source_distribution: '单来源：每个观测仅 batch 1；双来源：完全相同 canonical 读数同时关联 batch 1 和 batch 2；冲突为 0。',
    query_semantics: '三表结构和无投影结构使用同一 observation/source 查询。按回执扫描从 observation_sources JOIN observations，并按来源回执唯一键逐行处理，避免 join 回执重复观测。',
    results,
    limitations: [
      'DDL 手工摘取自 src/main/migrations/v066.ts、src/main/migrations/legacy-baseline.ts 与 v091 provenance 列，不通过产品迁移器或服务层。',
      '字段码取当前仓库 resources/industry-packs/fcc.cgpack 的前十个真实 FCC field_dictionary.field_code；时间和值由固定算法合成。',
      '冷样本是写库关闭后重新打开的首次查询，Windows OS 文件缓存未清空；不等于物理冷盘。',
      '只比较三张读数存储表与索引，不包括原值层、实际完整库其它表、冲突负载或 Electron 服务编排。',
      '无投影 DDL 是结构假设；结果不能宣称产品已改造、查询 P95 通过或具备现场容量保证。',
    ],
  };
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ outputPath, scratchDir, exit_code: 0,
    results: results.map(x => ({ name: x.name, fileBytes: x.database_bytes_after_vacuum,
      writeMs: x.write_ms, counts: x.counts, queries: Object.fromEntries(Object.entries(x.queries)
        .filter(([k]) => !['range','cold_definition'].includes(k)).map(([k,v]) => [k, {cold:v.cold_first_after_reopen_ms,warm:v.warm_ms,rows:v.rows ?? v.count}])) })) }, null, 2));
}
