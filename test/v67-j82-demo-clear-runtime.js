'use strict';

/**
 * TC67-J82：在隔离副本上验证产品真实 demo.clear 的完成态、耗时和残留口径。
 *
 * 该探针不接触活动 userData。调用方式：
 *   npx electron --no-sandbox test/v67-j82-demo-clear-runtime.js \
 *     --db-path <隔离副本.db> --out <收据.json> [--expect-clean]
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function arg(name) {
  const prefix = `--${name}=`;
  const inline = process.argv.find(value => value.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const dbPath = arg('db-path');
const outPath = arg('out');
const expectClean = process.argv.includes('--expect-clean');
const inspectOnly = process.argv.includes('--inspect-only');
const dropV2DeleteTrigger = process.argv.includes('--drop-v2-delete-trigger');
const deleteTaskConstraintSources = process.argv.includes('--delete-task-constraint-sources');
const disableForeignKeys = process.argv.includes('--disable-foreign-keys');
if (!dbPath || !outPath) throw new Error('usage: ... --db-path <db> --out <receipt> [--expect-clean]');

function q(db, sql, ...params) {
  try { return db.prepare(sql).get(...params); }
  catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
}

function rows(db, sql, ...params) {
  try { return db.prepare(sql).all(...params); }
  catch (error) { return [{ error: error instanceof Error ? error.message : String(error) }]; }
}

function taskReferences(db, packId = 'v65-needle-coke-3y') {
  const out = [];
  const tables = rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .filter(row => row && row.name).map(row => row.name);
  for (const table of tables) {
    let foreignKeys;
    try { foreignKeys = db.prepare(`PRAGMA foreign_key_list("${table.replace(/"/g, '""')}")`).all(); }
    catch (_) { continue; }
    for (const fk of foreignKeys) {
      if (fk.table !== 'analysis_tasks' || fk.to !== 'id') continue;
      try {
        const n = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}" child
          JOIN analysis_tasks task ON child."${String(fk.from).replace(/"/g, '""')}"=task.id
          WHERE task.pack_id=?`).get(packId).n || 0);
        if (n > 0) out.push({ table, column: fk.from, n, notnull: fk.notnull });
      } catch (_) { /* best effort diagnostic */ }
    }
  }
  return out;
}

function taskColumns(db, packId = 'v65-needle-coke-3y') {
  const out = [];
  const tables = rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .filter(row => row && row.name).map(row => row.name);
  for (const table of tables) {
    let columns;
    try { columns = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all(); }
    catch (_) { continue; }
    for (const column of columns.filter(row => String(row.name).toLowerCase().includes('task_id'))) {
      try {
        const n = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}" child
          JOIN analysis_tasks task ON child."${String(column.name).replace(/"/g, '""')}"=task.id
          WHERE task.pack_id=?`).get(packId).n || 0);
        if (n > 0) out.push({ table, column: column.name, n, notnull: column.notnull });
      } catch (_) { /* best effort diagnostic */ }
    }
  }
  return out;
}

function orphanTaskColumns(db) {
  const out = [];
  const tables = rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .filter(row => row && row.name).map(row => row.name);
  for (const table of tables) {
    let columns;
    try { columns = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all(); }
    catch (_) { continue; }
    for (const column of columns.filter(row => String(row.name).toLowerCase().includes('task_id'))) {
      try {
        const n = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}" child
          LEFT JOIN analysis_tasks task ON child."${String(column.name).replace(/"/g, '""')}"=task.id
          WHERE child."${String(column.name).replace(/"/g, '""')}" IS NOT NULL AND task.id IS NULL`).get().n || 0);
        if (n > 0) out.push({ table, column: column.name, n });
      } catch (_) { /* best effort diagnostic */ }
    }
  }
  return out;
}

function packRows(db, packId = 'v65-needle-coke-3y') {
  const out = [];
  const tables = rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .filter(row => row && row.name).map(row => row.name);
  for (const table of tables) {
    let columns;
    try { columns = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all(); }
    catch (_) { continue; }
    if (!columns.some(column => column.name === 'pack_id')) continue;
    try {
      const n = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}" WHERE pack_id=?`)
        .get(packId).n || 0);
      if (n > 0) out.push({ table, n });
    } catch (_) { /* best effort diagnostic */ }
  }
  return out;
}

function snapshot(db) {
  return {
    quick_check: q(db, 'PRAGMA quick_check'),
    triggers: rows(db, "SELECT name, tbl_name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='production_evidence_snapshots' ORDER BY name"),
    task_references: taskReferences(db),
    task_columns: taskColumns(db),
    orphan_task_columns: orphanTaskColumns(db),
    pack_rows: packRows(db),
    counts: {
      analysis_tasks: q(db, 'SELECT COUNT(*) AS n FROM analysis_tasks'),
      historian_import_batches: q(db, 'SELECT COUNT(*) AS n FROM historian_import_batches'),
      historian_samples: q(db, 'SELECT COUNT(*) AS n FROM historian_samples'),
      historian_observations: q(db, 'SELECT COUNT(*) AS n FROM historian_observations'),
      steady_state_windows: q(db, 'SELECT COUNT(*) AS n FROM steady_state_windows'),
      recommendations: q(db, 'SELECT COUNT(*) AS n FROM recommendations'),
      production_evidence_snapshots: q(db, 'SELECT COUNT(*) AS n FROM production_evidence_snapshots'),
    },
    origins: {
      analysis_tasks: rows(db, "SELECT COALESCE(pack_id, '<NULL>') AS pack_id, COALESCE(data_origin, '<NULL>') AS data_origin, COUNT(*) AS n FROM analysis_tasks GROUP BY pack_id, data_origin ORDER BY n DESC"),
      historian_import_batches: rows(db, "SELECT COALESCE(pack_id, '<NULL>') AS pack_id, COALESCE(data_origin, '<NULL>') AS data_origin, COUNT(*) AS n FROM historian_import_batches GROUP BY pack_id, data_origin ORDER BY n DESC"),
      historian_samples: rows(db, "SELECT COALESCE(pack_id, '<NULL>') AS pack_id, COALESCE(data_origin, '<NULL>') AS data_origin, COUNT(*) AS n FROM historian_samples GROUP BY pack_id, data_origin ORDER BY n DESC"),
      historian_observations: rows(db, 'SELECT COUNT(*) AS n FROM historian_observations'),
      production_evidence_snapshots: rows(db, `SELECT COALESCE(pack_id, '<NULL>') AS pack_id,
        COALESCE(data_origin, '<NULL>') AS data_origin,
        COALESCE(snapshot_contract_version, -1) AS snapshot_contract_version,
        COALESCE(snapshot_status, '<NULL>') AS snapshot_status,
        COALESCE(evidence_status, '<NULL>') AS evidence_status,
        COUNT(*) AS n
        FROM production_evidence_snapshots
        GROUP BY pack_id, data_origin, snapshot_contract_version, snapshot_status, evidence_status
        ORDER BY n DESC`),
    },
    foreign_key_check: rows(db, 'PRAGMA foreign_key_check'),
  };
}

app.whenReady().then(async () => {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  let database;
  let db;
  let clearResult = null;
  let error = null;
  let before = null;
  let after = null;
  try {
    const absoluteDbPath = path.resolve(dbPath);
    app.setPath('userData', path.dirname(absoluteDbPath));
    database = require(path.join(__dirname, '..', 'dist', 'main', 'database'));
    const { demoDataService } = require(path.join(__dirname, '..', 'dist', 'services', 'demo-data-service'));
    db = database.initDatabase(absoluteDbPath);
    if (dropV2DeleteTrigger) db.exec('DROP TRIGGER IF EXISTS trg_production_evidence_v2_delete_immutable');
    if (deleteTaskConstraintSources) db.prepare(`DELETE FROM constraint_rule_rejection_sources
      WHERE task_id IN (SELECT id FROM analysis_tasks WHERE pack_id=?)`).run('v65-needle-coke-3y');
    if (disableForeignKeys) db.pragma('foreign_keys = OFF');
    before = snapshot(db);
    const clearStartedAt = new Date().toISOString();
    const clearStartedMs = Date.now();
    if (!inspectOnly) clearResult = demoDataService.clearNeedleCokeDemoData();
    const clearFinishedAt = new Date().toISOString();
    after = snapshot(db);
    const elapsedMs = Date.now() - clearStartedMs;
    const summaryKeys = [
      'historian_batches', 'historian_samples', 'steady_state_windows',
      'econ_items', 'field_links', 'price_books', 'demo_tasks',
      'scaleup_projects', 'sop_documents', 'knowledge_docs', 'corpus_entries',
      'synthetic_tasks', 'synthetic_historian_batches', 'synthetic_historian_samples',
      'synthetic_steady_state_windows', 'synthetic_evidence_snapshots',
    ];
    const summaryClean = clearResult && summaryKeys.every(key => Number(clearResult.summary?.[key] || 0) === 0);
    // 内置演示清除不应误删存量 LEGACY_EXISTING historian 行；判据看演示 pack 和
    // 业务 summary，而不是把整张表的总行数误当成演示残留。
    const allDemoRowsGone = Boolean(
      summaryClean
      && Array.isArray(after.pack_rows) && after.pack_rows.length === 0
      && Array.isArray(after.foreign_key_check) && after.foreign_key_check.length === 0
      && String(after.quick_check?.quick_check || '') === 'ok'
    );
    const receipt = {
      gate: 'TC67-J82-DEMO-CLEAR-RUNTIME',
      started_at: startedAt,
      clear_started_at: clearStartedAt,
      clear_finished_at: clearFinishedAt,
      elapsed_ms: elapsedMs,
      db_path: absoluteDbPath,
      before,
      clear_result: clearResult,
      after,
      all_demo_rows_gone: allDemoRowsGone,
      expect_clean: expectClean,
      inspect_only: inspectOnly,
      drop_v2_delete_trigger: dropV2DeleteTrigger,
      delete_task_constraint_sources: deleteTaskConstraintSources,
      disable_foreign_keys: disableForeignKeys,
      pass: expectClean ? allDemoRowsGone : true,
      error: null,
      finished_at: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
    if (expectClean && !allDemoRowsGone) process.exitCode = 2;
  } catch (e) {
    error = e instanceof Error ? e.stack || e.message : String(e);
    // 失败也要留下事务边界后的状态，证明不会像原 Gate 2 那样只看到半清结果。
    try { if (db) after = snapshot(db); } catch (_) { /* best effort evidence */ }
    const receipt = {
      gate: 'TC67-J82-DEMO-CLEAR-RUNTIME',
      started_at: startedAt,
      elapsed_ms: Date.now() - startedMs,
      db_path: path.resolve(dbPath),
      before,
      after,
      clear_result: clearResult,
      error,
      pass: false,
      finished_at: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    process.stderr.write(error + '\n');
    process.exitCode = 1;
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) { /* best effort */ }
    try { app.exit(process.exitCode || 0); } catch (_) { /* best effort */ }
  }
}).catch(error => {
  process.stderr.write(String(error && error.stack || error) + '\n');
  process.exitCode = 1;
  try { app.exit(1); } catch (_) { /* best effort */ }
});
