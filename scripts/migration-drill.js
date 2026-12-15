#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.2 M4 Migration 存量库升级演练脚本。
 *
 * 本脚本不提交二进制 fixture，而是在运行时生成最小化 SQLite fixture：
 *   - clean-v1-to-current：v1 基线库升到当前版本；
 *   - missing-index-v2：v2 库缺 idx_node_metrics_field，v3 应补唯一索引；
 *   - duplicate-field-code-v2：v2 库存在跨节点重复 field_code，v3 应阻断并停留在 v2；
 *   - dry-run-plan：getMigrationPlan 仅预览，不改库。
 *
 * 用法：
 *   npm run build
 *   electron scripts/migration-drill.js
 *   electron scripts/migration-drill.js --out=test/fixtures/migration-drill/generated --keep
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const PENDING_KEY = 'migration_pending__unique_idx_node_metrics_field';
let electronStubInstalled = false;

function q(filePath) {
  return filePath.replace(/'/g, "''");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function ensureCompiled() {
  const migPath = path.join(ROOT, 'dist', 'main', 'db-migrations.js');
  if (!fs.existsSync(migPath)) {
    throw new Error('dist/main/db-migrations.js 不存在，请先运行 npm run build');
  }
  installElectronStubForNodeCli();
  return require(migPath);
}

function installElectronStubForNodeCli() {
  if (electronStubInstalled) return;
  try {
    const electron = require('electron');
    if (electron && electron.app) {
      electronStubInstalled = true;
      return;
    }
  } catch (_) {
    // 纯 Node CLI 下 electron 可能不存在或不提供 app，下面安装最小 stub。
  }
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        app: {
          isPackaged: false,
          getPath: () => path.join(os.tmpdir(), 'cogni-g-migration-drill-electron-stub'),
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };
  electronStubInstalled = true;
}

function recreateDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function hasTable(db, name) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function hasColumn(db, table, column) {
  if (!hasTable(db, table)) return false;
  return db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === column);
}

function indexInfo(db, indexName) {
  const rows = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='index' AND name=?").all(indexName);
  if (rows.length === 0) return null;
  for (const table of new Set(rows.map(row => row.tbl_name))) {
    const list = db.prepare(`PRAGMA index_list(${table})`).all();
    const hit = list.find(row => row.name === indexName);
    if (hit) return { table, unique: Number(hit.unique) === 1 };
  }
  return { table: rows[0].tbl_name, unique: false };
}

function getSetting(db, key) {
  if (!hasTable(db, 'app_settings')) return null;
  const row = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(key);
  return row ? row.setting_value : null;
}

function createMinimalV1Fixture(filePath, opts = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.rmSync(filePath, { force: true });
  const db = new Database(filePath);
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE app_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      setting_key TEXT NOT NULL UNIQUE,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_code TEXT NOT NULL UNIQUE,
      task_name TEXT NOT NULL,
      task_type TEXT NOT NULL,
      task_status TEXT NOT NULL DEFAULT 'draft',
      target_summary TEXT NOT NULL,
      creator_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE recommendations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      recommendation_text TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- v79 在 execution_feedbacks 上追加反馈证据列与索引；最小 v1 库仍需
    -- 提供这张既有事实表，不能把缺表误判成后续迁移失败。
    CREATE TABLE execution_feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      recommendation_id INTEGER,
      feedback_status TEXT NOT NULL DEFAULT 'not_started',
      feedback_user TEXT NOT NULL DEFAULT 'fixture',
      feedback_time TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE field_classification (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL UNIQUE,
      classification_level TEXT NOT NULL DEFAULT 'A',
      classification TEXT NOT NULL DEFAULT 'B', restore_whitelist INTEGER NOT NULL DEFAULT 0,
      external_send_allowed INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      action TEXT NOT NULL,
      entry_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY,
      node_name TEXT NOT NULL,
      display_name TEXT NOT NULL, node_code TEXT, z REAL NOT NULL DEFAULT 0, unit TEXT,
      linked_field_code TEXT, equipment_class TEXT, parent_area_code TEXT, parent_stage_code TEXT,
      physical_constraints_json TEXT, class_attrs_json TEXT, is_active INTEGER NOT NULL DEFAULT 1,
      node_type TEXT NOT NULL DEFAULT 'unit',
      process_code TEXT
    );

    CREATE TABLE cp_graph_node_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      field_code TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0, is_external_send INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY(node_id) REFERENCES cp_graph_nodes(node_id),
      UNIQUE(node_id, field_code)
    );

    CREATE TABLE decision_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id TEXT NOT NULL UNIQUE,
      task_id INTEGER
    );

    CREATE TABLE scaleup_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER,
      run_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE econ_items (
      item_code TEXT PRIMARY KEY,
      item_type TEXT NOT NULL,
      name TEXT NOT NULL,
      default_unit TEXT
    );

    CREATE TABLE econ_field_links (
      field_code TEXT NOT NULL,
      item_code TEXT NOT NULL,
      link_role TEXT NOT NULL,
      UNIQUE(field_code, item_code, link_role)
    );

    -- v46（V6.0 V45 合包）起对 field_dictionary 做 ALTER ADD COLUMN，真实 v1 库经
    -- legacy 基线已建此表（CogniGraph P0-1），此处补最小骨架保证 drill 场景不因
    -- "no such table" 假失败——字段/约束不必与生产 DDL 完全一致，够 ALTER 落地即可。
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      process_code TEXT, standard_field_type TEXT, safe_range_min REAL, safe_range_max REAL,
      constraint_type TEXT NOT NULL DEFAULT 'soft', lag_minutes INTEGER NOT NULL DEFAULT 0,
      unit TEXT
    );

    -- The real v1 baseline already contains this table; v118 extends it.
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT,file_name TEXT NOT NULL,file_sha256 TEXT NOT NULL UNIQUE,
      row_count INTEGER NOT NULL DEFAULT 0,time_from TEXT,time_to TEXT,status TEXT NOT NULL DEFAULT 'imported',
      imported_by TEXT,imported_at TEXT NOT NULL DEFAULT(datetime('now'))
    );
    CREATE TABLE historian_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,batch_id INTEGER NOT NULL,field_code TEXT NOT NULL,
      sampled_at TEXT NOT NULL,value REAL NOT NULL,UNIQUE(field_code,sampled_at),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_hist_field_time ON historian_samples(field_code,sampled_at);
    CREATE TABLE expert_experiences (id INTEGER PRIMARY KEY, experience_code TEXT);
    CREATE TABLE process_defs (process_code TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')));

    -- Synthetic v1 only: the minimal drill does not run createCoreSchema.
    -- legacy-baseline.ts: graph/limit/unit/window inputs already existed before v2.
    -- Leave all versioned evidence tables, columns and triggers to their actual packs.
    CREATE TABLE cp_graph_edges (
      edge_id TEXT PRIMARY KEY, from_node TEXT NOT NULL REFERENCES cp_graph_nodes(node_id),
      to_node TEXT NOT NULL REFERENCES cp_graph_nodes(node_id), edge_type TEXT NOT NULL DEFAULT 'material',
      from_port TEXT, to_port TEXT, medium TEXT, flow_quantity REAL, flow_unit TEXT,
      linked_flow_field_code TEXT, is_feedback_loop INTEGER NOT NULL DEFAULT 0, design_pressure REAL,
      design_temperature REAL, design_params_json TEXT, is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE cp_graph_area_defs (
      area_code TEXT PRIMARY KEY, area_name TEXT NOT NULL, area_segment INTEGER NOT NULL DEFAULT 1, process_code TEXT
    );
    CREATE TABLE cp_graph_stage_defs (
      stage_code TEXT PRIMARY KEY, stage_name TEXT NOT NULL, area_code TEXT, process_code TEXT
    );
    CREATE TABLE industrial_limits (
      param_code TEXT PRIMARY KEY, param_name TEXT NOT NULL, min_value REAL NOT NULL, max_value REAL NOT NULL,
      unit TEXT, enabled INTEGER NOT NULL DEFAULT 1, pack_id TEXT
    );
    CREATE TABLE units (
      id INTEGER PRIMARY KEY, unit_code TEXT NOT NULL, display_label TEXT NOT NULL, group_label TEXT NOT NULL,
      dimension TEXT, convertible INTEGER NOT NULL DEFAULT 0, pack_id TEXT DEFAULT 'builtin', UNIQUE(unit_code,pack_id)
    );
    CREATE TABLE steady_state_windows (
      window_id INTEGER PRIMARY KEY, batch_id INTEGER, win_start TEXT NOT NULL, win_end TEXT NOT NULL,
      stats_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'candidate', task_id INTEGER, process_code TEXT
    );

    -- db-schema.ts: pre-existing core tables watched by the definition and lab migrations.
    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY, rule_code TEXT NOT NULL UNIQUE, rule_name TEXT NOT NULL, rule_type TEXT NOT NULL,
      target_scope_type TEXT NOT NULL, target_scope_code TEXT NOT NULL, trigger_expression TEXT NOT NULL,
      lower_bound REAL, upper_bound REAL, priority_level TEXT NOT NULL DEFAULT 'medium',
      hit_action TEXT NOT NULL DEFAULT 'warn', rule_description TEXT, enabled INTEGER NOT NULL DEFAULT 1, pack_id TEXT,
      source TEXT NOT NULL DEFAULT 'manual'
    );
    CREATE TABLE task_raw_material_metric_values (
      id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES analysis_tasks(id),
      task_raw_material_id INTEGER NOT NULL, field_code TEXT NOT NULL, value_number REAL, value_text TEXT,
      unit TEXT, data_source TEXT, sampled_at TEXT
    );
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES analysis_tasks(id),
      task_process_stage_id INTEGER NOT NULL, task_process_unit_id INTEGER NOT NULL,
      field_code TEXT NOT NULL, actual_value REAL, unit TEXT, data_source TEXT, sampled_at TEXT
    );
    CREATE TABLE task_product_result_values (
      id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES analysis_tasks(id),
      field_code TEXT NOT NULL, actual_value_number REAL, unit TEXT
    );
    CREATE TABLE task_stage_result_values (
      id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES analysis_tasks(id),
      task_process_stage_id INTEGER NOT NULL, result_code TEXT NOT NULL,
      current_value_number REAL, current_value_text TEXT, unit TEXT
    );
    CREATE TABLE quality_lag_configs (
      id INTEGER PRIMARY KEY, quality_field_code TEXT NOT NULL, process_field_code TEXT NOT NULL,
      lag_minutes_min INTEGER NOT NULL DEFAULT 0, lag_minutes_max INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'operator' CHECK(role IN ('admin','operator')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );
    CREATE INDEX idx_users_username ON users(username);
    CREATE INDEX idx_users_role ON users(role);

    -- v73 要求这两张平台单位/量纲表在存量库中已存在；它们属于
    -- legacy 基线事实，fixture 只需提供足以承接后续迁移的最小结构。
    CREATE TABLE field_type_dimensions (
      standard_field_type TEXT NOT NULL,
      m_exp REAL NOT NULL DEFAULT 0,
      l_exp REAL NOT NULL DEFAULT 0,
      t_exp REAL NOT NULL DEFAULT 0,
      theta_exp REAL NOT NULL DEFAULT 0,
      dimensionless INTEGER NOT NULL DEFAULT 0,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(standard_field_type, pack_id)
    );

    CREATE TABLE unit_conversions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_unit TEXT NOT NULL,
      to_unit TEXT NOT NULL,
      factor REAL NOT NULL,
      offset REAL NOT NULL DEFAULT 0,
      dimension TEXT NOT NULL,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(from_unit, dimension, pack_id)
    );

    INSERT INTO cp_graph_nodes(node_id,node_name,display_name,node_type,process_code) VALUES
      ('N1','节点1','节点1','unit','P1'),
      ('N2','节点2','节点2','unit','P1');

    PRAGMA user_version = 1;
  `);

  if (opts.withIndex !== false) {
    db.exec('CREATE INDEX idx_node_metrics_field ON cp_graph_node_metrics(field_code)');
  }
  if (opts.duplicateFieldCode) {
    db.prepare('INSERT INTO cp_graph_node_metrics(node_id, field_code) VALUES (?, ?)').run('N1', 'dup_field');
    db.prepare('INSERT INTO cp_graph_node_metrics(node_id, field_code) VALUES (?, ?)').run('N2', 'dup_field');
  } else {
    db.prepare('INSERT INTO cp_graph_node_metrics(node_id, field_code) VALUES (?, ?)').run('N1', 'clean_field');
  }
  db.close();
}

function promoteToV2(filePath) {
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS econ_calc_snapshots (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id         INTEGER NOT NULL,
      book_id         INTEGER,
      raw_cost        REAL NOT NULL,
      energy_cost     REAL NOT NULL,
      product_revenue REAL NOT NULL,
      gross_margin    REAL NOT NULL,
      breakdown_json  TEXT NOT NULL,
      sha256          TEXT NOT NULL,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_econ_snap_task ON econ_calc_snapshots(task_id, created_at);
    PRAGMA user_version = 2;
  `);
  db.close();
}

function inspect(db, mig) {
  const idx = indexInfo(db, 'idx_node_metrics_field');
  return {
    version: db.pragma('user_version', { simple: true }),
    latest: mig.LATEST_MIGRATION_VERSION,
    planRemaining: mig.getMigrationPlan(db.pragma('user_version', { simple: true })).map(p => p.version),
    // V6.0 Q4：moc_requests/doe_campaigns 随 v43 退役删表——升级到 LATEST 后应“不存在”。
    retiredTablesGone: !hasTable(db, 'moc_requests') && !hasTable(db, 'doe_campaigns') && !hasTable(db, 'experiment_records'),
    hasModelTrainingRuns: hasTable(db, 'model_training_runs'),
    graphSnapshotsPrevSha: hasColumn(db, 'graph_snapshots', 'prev_sha256'),
    nodeMetricsIndexExists: !!idx,
    nodeMetricsIndexUnique: !!idx && idx.unique,
    pendingUniqueIndex: getSetting(db, PENDING_KEY),
    integrity: db.pragma('integrity_check', { simple: true }),
  };
}

function runScenario(name, filePath, setup, verify) {
  const mig = ensureCompiled();
  setup(filePath, mig);
  const db = new Database(filePath);
  const before = inspect(db, mig);
  let error = null;
  try {
    mig.finalizeMigrationBaseline(db);
  } catch (e) {
    error = e;
  }
  const after = inspect(db, mig);
  const ok = verify({ before, after, error, db, mig });
  db.close();
  return { name, ok: !!ok, file: path.relative(ROOT, filePath).replace(/\\/g, '/'), before, after, error: error ? String(error.message || error) : null };
}

function runMigrationDrill(options = {}) {
  const mig = ensureCompiled();
  const date = options.date || today();
  const baseDir = options.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-g-migration-drill-'));
  recreateDir(baseDir);

  const scenarios = [];
  scenarios.push(runScenario(
    'clean-v1-to-current',
    path.join(baseDir, 'clean-v1.db'),
    (file) => createMinimalV1Fixture(file, { withIndex: true }),
    ({ before, after, error }) => !error
      && before.version === 1
      && before.planRemaining[0] === 2
      && after.version === mig.LATEST_MIGRATION_VERSION
      && after.retiredTablesGone
      && after.hasModelTrainingRuns
      && after.graphSnapshotsPrevSha
      && after.nodeMetricsIndexUnique
      && !after.pendingUniqueIndex
      && after.integrity === 'ok'
  ));

  scenarios.push(runScenario(
    'missing-index-v2',
    path.join(baseDir, 'missing-index-v2.db'),
    (file) => { createMinimalV1Fixture(file, { withIndex: false }); promoteToV2(file); },
    ({ before, after, error }) => !error
      && before.version === 2
      && !before.nodeMetricsIndexExists
      && after.version === mig.LATEST_MIGRATION_VERSION
      && after.nodeMetricsIndexUnique
      && !after.pendingUniqueIndex
      && after.integrity === 'ok'
  ));

  scenarios.push(runScenario(
    'duplicate-field-code-v2',
    path.join(baseDir, 'duplicate-field-code-v2.db'),
    (file) => { createMinimalV1Fixture(file, { withIndex: true, duplicateFieldCode: true }); promoteToV2(file); },
    ({ before, after, error }) => !!error
      && before.version === 2
      && after.version === 2
      && after.nodeMetricsIndexExists
      && !after.nodeMetricsIndexUnique
      && !after.pendingUniqueIndex
      && after.integrity === 'ok'
  ));

  const dryRunFile = path.join(baseDir, 'dry-run-v2.db');
  createMinimalV1Fixture(dryRunFile, { withIndex: false });
  promoteToV2(dryRunFile);
  const dryRunDb = new Database(dryRunFile);
  const dryBefore = inspect(dryRunDb, mig);
  const plan = mig.getMigrationPlan(dryBefore.version);
  const dryAfter = inspect(dryRunDb, mig);
  dryRunDb.close();
  scenarios.push({
    name: 'dry-run-plan',
    ok: dryBefore.version === 2
      && dryAfter.version === 2
      && plan.length > 0
      && plan[0].version === 3
      && plan[plan.length - 1].version === mig.LATEST_MIGRATION_VERSION,
    file: path.relative(ROOT, dryRunFile).replace(/\\/g, '/'),
    before: dryBefore,
    after: dryAfter,
    plan,
    error: null,
  });

  const report = {
    date,
    latest: mig.LATEST_MIGRATION_VERSION,
    workDir: path.relative(ROOT, baseDir).replace(/\\/g, '/'),
    ok: scenarios.every(s => s.ok),
    scenarios,
  };

  if (options.writeReport) {
    writeReports(report);
  }
  if (!options.keep && !options.workDir) {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
  return report;
}

function writeReports(report) {
  const metricsDir = path.join(ROOT, 'docs', 'V5.2', 'metrics');
  fs.mkdirSync(metricsDir, { recursive: true });
  fs.writeFileSync(
    path.join(metricsDir, `migration-drill-${report.date}.json`),
    JSON.stringify(report, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(ROOT, 'docs', 'V5.2', 'Migration升级演练.md'), renderMarkdown(report), 'utf8');
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# V5.2 M4 · 存量库升级演练（${report.date}）`);
  lines.push('');
  lines.push('> 由 `electron scripts/migration-drill.js` 生成。fixture 为运行时最小化 SQLite 库，不提交二进制数据库；需要保留库文件时可加 `--keep --out=test/fixtures/migration-drill/generated`。');
  lines.push('');
  lines.push(`- 最新迁移版本：v${report.latest}`);
  lines.push(`- 工作目录：\`${report.workDir}\``);
  lines.push(`- 总体结果：${report.ok ? '通过' : '失败'}`);
  lines.push('');
  lines.push('| 场景 | 结果 | 迁移前版本 | 迁移后版本 | 关键断言 |');
  lines.push('|------|:--:|-----------:|-----------:|----------|');
  for (const s of report.scenarios) {
    const assertion = s.name === 'clean-v1-to-current'
      ? 'v1→current；MOC/DOE 哨兵表、graph_snapshots.prev_sha256、唯一索引均落地'
      : s.name === 'missing-index-v2'
        ? 'v2 缺 idx_node_metrics_field；v3 自动补唯一索引'
        : s.name === 'duplicate-field-code-v2'
          ? '重复 field_code 阻断 v3；保留原数据且 user_version 停在 v2'
          : 'getMigrationPlan 仅预览 v3→latest，不改 user_version';
    lines.push(`| \`${s.name}\` | ${s.ok ? '✅' : '❌'} | ${s.before.version} | ${s.after.version} | ${assertion} |`);
  }
  lines.push('');
  lines.push('## 后续使用');
  lines.push('');
  lines.push('1. M2/M3 改动迁移执行器后，先跑 `npm run build`。');
  lines.push('2. 再跑 `electron scripts/migration-drill.js`，确认四类 fixture 演练仍通过。');
  lines.push('3. 若需要人工查看库内容，使用 `--keep --out=test/fixtures/migration-drill/generated` 保留生成库。');
  lines.push('');
  lines.push('JSON 原始结果：`docs/V5.2/metrics/migration-drill-' + report.date + '.json`');
  lines.push('');
  return lines.join('\n');
}

function isCliInvocation() {
  return require.main === module
    || process.argv.some(arg => /migration-drill\.js$/i.test(String(arg).replace(/\\/g, '/')));
}

if (isCliInvocation()) {
  const args = process.argv.slice(2);
  const outArg = args.find(arg => arg.startsWith('--out='));
  const keep = args.includes('--keep') || !!outArg;
  const workDir = outArg ? path.resolve(ROOT, outArg.slice('--out='.length)) : undefined;
  const report = runMigrationDrill({ workDir, keep, writeReport: true });
  console.log(`[migration-drill] ${report.ok ? '通过' : '失败'} · latest=v${report.latest} · scenarios=${report.scenarios.length}`);
  for (const s of report.scenarios) {
    console.log(`  ${s.ok ? 'OK ' : 'FAIL'} ${s.name} (${s.before.version} -> ${s.after.version})`);
    if (s.error) console.log(`      ${s.error}`);
  }
  process.exit(report.ok ? 0 : 1);
}

module.exports = { runMigrationDrill };
