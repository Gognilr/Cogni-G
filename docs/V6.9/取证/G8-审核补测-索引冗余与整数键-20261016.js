'use strict';

// G8 方案审核补测（Claude Opus 5.5，2026-10-16）：在「去掉投影」之外，量化两件方案没量的事——
//   B 现规范观测 + 来源结构里的冗余（与 UNIQUE 自动索引同列的 idx_obs_field_time、
//     与 UNIQUE(observation_id,batch_id) 前缀重复的 idx_obs_src_obs、两表逐行 created_at）；
//   C 整数键聚簇（字段整数编号 + 整数秒，WITHOUT ROWID，来源表同键聚簇）。
// 隔离合成库，只在 E:\CogniG-scratch 下建库；时间用产品真实形态的 19 字符墙上时间（原探针用 24 字符 ISO，略偏大）。
// 运行：ELECTRON_RUN_AS_NODE=1 npx electron docs/V6.9/取证/G8-审核补测-索引冗余与整数键-20261016.js
const Database = require('../../../node_modules/better-sqlite3');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const repoRoot = path.resolve(__dirname, '../../..');
const scratchDir = path.resolve('E:\\CogniG-scratch', 'v69-g8-review-probe');
const outputPath = path.join(__dirname, 'G8-审核补测-索引冗余与整数键-20261016.json');
const pack = JSON.parse(fs.readFileSync(path.join(repoRoot, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
const fieldCodes = pack.payload.field_dictionary.slice(0, 10).map(x => x.field_code);
const ROWS_PER_FIELD = 100_000;
const T0 = Date.UTC(2026, 0, 1) / 1000;
const wall = s => new Date(s * 1000).toISOString().slice(0, 19);

const VARIANTS = {
  A_current_no_projection: `
    CREATE TABLE historian_observations (observation_id INTEGER PRIMARY KEY AUTOINCREMENT, field_code TEXT NOT NULL,
      sampled_at TEXT NOT NULL, value REAL NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(field_code, sampled_at));
    CREATE INDEX idx_obs_field_time ON historian_observations(field_code, sampled_at);
    CREATE INDEX idx_obs_time ON historian_observations(sampled_at);
    CREATE TABLE historian_observation_sources (id INTEGER PRIMARY KEY AUTOINCREMENT, observation_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(observation_id, batch_id));
    CREATE INDEX idx_obs_src_batch ON historian_observation_sources(batch_id);
    CREATE INDEX idx_obs_src_obs ON historian_observation_sources(observation_id);`,
  B_drop_redundant: `
    CREATE TABLE historian_observations (observation_id INTEGER PRIMARY KEY AUTOINCREMENT, field_code TEXT NOT NULL,
      sampled_at TEXT NOT NULL, value REAL NOT NULL, UNIQUE(field_code, sampled_at));
    CREATE INDEX idx_obs_time ON historian_observations(sampled_at);
    CREATE TABLE historian_observation_sources (observation_id INTEGER NOT NULL, batch_id INTEGER NOT NULL,
      PRIMARY KEY(observation_id, batch_id)) WITHOUT ROWID;
    CREATE INDEX idx_obs_src_batch ON historian_observation_sources(batch_id);`,
  C_integer_keys: `
    CREATE TABLE obs (field_id INTEGER NOT NULL, t INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY(field_id, t)) WITHOUT ROWID;
    CREATE INDEX idx_obs_t ON obs(t);
    CREATE TABLE obs_src (field_id INTEGER NOT NULL, t INTEGER NOT NULL, batch_id INTEGER NOT NULL, PRIMARY KEY(field_id, t, batch_id)) WITHOUT ROWID;
    CREATE INDEX idx_obs_src_batch ON obs_src(batch_id);`,
};

fs.rmSync(scratchDir, { recursive: true, force: true });
fs.mkdirSync(scratchDir, { recursive: true });
const results = {};
try {
  for (const [name, ddl] of Object.entries(VARIANTS)) {
    const file = path.join(scratchDir, `${name}.db`);
    const db = new Database(file);
    db.pragma('journal_mode = DELETE');
    db.pragma('page_size = 4096');
    db.exec(ddl);
    const started = performance.now();
    db.transaction(() => {
      if (name === 'C_integer_keys') {
        const o = db.prepare('INSERT INTO obs VALUES (?,?,?)');
        const s = db.prepare('INSERT INTO obs_src VALUES (?,?,1)');
        fieldCodes.forEach((_, f) => { for (let i = 0; i < ROWS_PER_FIELD; i++) { const t = T0 + i * 60; o.run(f + 1, t, 200 + (i % 997) / 7); s.run(f + 1, t); } });
      } else {
        const o = db.prepare('INSERT INTO historian_observations (field_code, sampled_at, value) VALUES (?,?,?)');
        const s = db.prepare('INSERT INTO historian_observation_sources (observation_id, batch_id) VALUES (?,1)');
        for (const code of fieldCodes) for (let i = 0; i < ROWS_PER_FIELD; i++) {
          const id = o.run(code, wall(T0 + i * 60), 200 + (i % 997) / 7).lastInsertRowid; s.run(id);
        }
      }
    })();
    const writeMs = performance.now() - started;
    db.exec('VACUUM');
    const t1 = performance.now();
    const q = name === 'C_integer_keys'
      ? db.prepare('SELECT t, value FROM obs WHERE field_id=? AND t BETWEEN ? AND ? ORDER BY t').all(3, T0 + 48000 * 60, T0 + 49439 * 60)
      : db.prepare('SELECT sampled_at, value FROM historian_observations WHERE field_code=? AND sampled_at BETWEEN ? AND ? ORDER BY sampled_at').all(fieldCodes[2], wall(T0 + 48000 * 60), wall(T0 + 49439 * 60));
    const queryMs = performance.now() - t1;
    db.close();
    const bytes = fs.statSync(file).size;
    results[name] = { bytes, bytes_per_reading: +(bytes / (ROWS_PER_FIELD * fieldCodes.length)).toFixed(2), write_ms: Math.round(writeMs), field_window_rows: q.length, field_window_ms: +queryMs.toFixed(2) };
    console.log(name, JSON.stringify(results[name]));
  }
  fs.writeFileSync(outputPath, JSON.stringify({ generated_at: new Date().toISOString(), readings: ROWS_PER_FIELD * fieldCodes.length, sources_per_reading: 1, results }, null, 1) + '\n');
} finally {
  fs.rmSync(scratchDir, { recursive: true, force: true });
}
