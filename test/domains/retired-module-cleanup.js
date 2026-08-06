'use strict';

/**
 * V6.3 Q1：存量库升级前置与退役模块清理工具测试域（SDBR）。
 */
async function runRetiredModuleCleanup({
  R, testDir, path, fs, db, dbMod, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SDBR V6.0 存量库升级前置：退役模块导出+清空工具');
  {
    const migDBR = require(path.join(R, 'dist/main/db-migrations'));
    const SqliteDBR = require('better-sqlite3');
    const dbrPath = path.join(testDir, 'retire_noncore_fixture.db');
    try { fs.rmSync(dbrPath, { force: true }); } catch (_) {}
    const fx = new SqliteDBR(dbrPath);
    fx.pragma('foreign_keys = ON');
    // 同时建立 DOE 内部子→父、experiment_records→DOE 的跨组反向依赖：
    // 它们不存在一个可由旧静态清单同时满足的即时删除顺序，验证 purge 会延迟约束到事务提交；
    // analysis_tasks 是保留表（不在 V43_RETIRE_TABLES），必须全程零影响。
    fx.exec(`
      CREATE TABLE doe_campaigns (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE doe_runs (id INTEGER PRIMARY KEY, campaign_id INTEGER REFERENCES doe_campaigns(id), payload TEXT);
      CREATE TABLE experiment_records (
        id INTEGER PRIMARY KEY,
        linked_doe_run_id INTEGER REFERENCES doe_runs(id),
        linked_doe_campaign_id INTEGER REFERENCES doe_campaigns(id)
      );
      CREATE TABLE experiment_samples (
        id INTEGER PRIMARY KEY,
        experiment_id INTEGER REFERENCES experiment_records(id),
        parent_sample_id INTEGER REFERENCES experiment_samples(id)
      );
      CREATE TABLE hazop_rows (id INTEGER PRIMARY KEY, node_code TEXT);
      CREATE TABLE moc_requests (id INTEGER PRIMARY KEY, code TEXT);
      CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, name TEXT);
    `);
    fx.prepare('INSERT INTO doe_campaigns (id, name) VALUES (1, ?)').run('c1');
    fx.prepare('INSERT INTO doe_runs (id, campaign_id, payload) VALUES (1, 1, ?)').run('{}');
    fx.prepare('INSERT INTO doe_runs (id, campaign_id, payload) VALUES (2, 1, ?)').run('{}');
    fx.prepare('INSERT INTO experiment_records (id, linked_doe_run_id, linked_doe_campaign_id) VALUES (1, 1, 1)').run();
    fx.prepare('INSERT INTO experiment_samples (id, experiment_id, parent_sample_id) VALUES (1, 1, NULL)').run();
    for (const n of ['N1', 'N2', 'N3']) fx.prepare('INSERT INTO hazop_rows (id, node_code) VALUES (NULL, ?)').run(n);
    fx.prepare('INSERT INTO moc_requests (id, code) VALUES (1, ?)').run('M1');
    fx.prepare('INSERT INTO analysis_tasks (id, name) VALUES (1, ?)').run('keep-me');

    await t('SDBR-1 collect 列出所有非空退役表及行数（不含非退役保留表）', () => {
      const map = Object.fromEntries(migDBR.collectRetiredNonCoreRows(fx).map(r => [r.table, r.rows]));
      assertEq(map['doe_runs'], 2, 'doe_runs 行数');
      assertEq(map['hazop_rows'], 3, 'hazop_rows 行数');
      assertEq(map['moc_requests'], 1, 'moc_requests 行数');
      assertEq(map['doe_campaigns'], 1, 'doe_campaigns 行数');
      assertEq(map['experiment_records'], 1, 'experiment_records 行数');
      assertEq(map['experiment_samples'], 1, 'experiment_samples 行数');
      assert(!('analysis_tasks' in map), 'analysis_tasks 是保留表，不得出现');
    });

    await t('SDBR-2 dump 导出所有非空退役表全部行（含整行列，不含保留表）', () => {
      const dump = migDBR.dumpRetiredNonCoreRows(fx);
      assertEq(dump['doe_runs'].length, 2, 'dump doe_runs 行数');
      assertEq(dump['hazop_rows'].length, 3, 'dump hazop_rows 行数');
      assert(dump['doe_runs'][0].payload !== undefined, 'dump 应含整行列');
      assert(!('analysis_tasks' in dump), 'dump 不含保留表');
    });

    await t('SDBR-3 purge 延迟约束后清空交叉依赖退役表（foreign_keys ON）+ 保留表/表结构零影响', () => {
      const purged = migDBR.purgeRetiredNonCoreRows(fx);
      assertEq(purged, 2 + 3 + 1 + 1 + 1 + 1, '被删总行数 = 各退役表之和');
      assertEq(migDBR.collectRetiredNonCoreRows(fx).length, 0, '清空后应无非空退役表');
      assertEq(fx.pragma('foreign_key_check').length, 0, '清空后不得残留外键孤儿');
      const still = fx.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='doe_runs'").get().n;
      assertEq(still, 1, 'doe_runs 表本身应保留（只清行不删表——删表留给 v43）');
      assertEq(fx.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n, 1, '保留表 analysis_tasks 行数不受影响');
    });

    await t('SDBR-4 幂等：已清空库再 collect 为空、再 purge 删 0 行', () => {
      assertEq(migDBR.collectRetiredNonCoreRows(fx).length, 0, 'collect 应为空');
      assertEq(migDBR.purgeRetiredNonCoreRows(fx), 0, 'purge 应删 0 行');
    });

    await t('SDBR-5 CLI 契约：裸开库不走 initDatabase + 复用清行函数 + package.json 已登记', () => {
      const cli = fs.readFileSync(path.join(R, 'scripts/db-retire-noncore.js'), 'utf8');
      assert(/new Database\(/.test(cli), 'CLI 必须裸开库');
      // 注释里散文提到 initDatabase()（空括号）是允许的；只禁"带参真实调用" initDatabase(x)。
      assert(!/initDatabase\([^)]/.test(cli), 'CLI 不得调用 initDatabase（会触发正要绕开的 v43 迁移，链式自锁）');
      assert(/collectRetiredNonCoreRows|purgeRetiredNonCoreRows/.test(cli), 'CLI 必须复用 db-migrations 清行函数（单一事实源）');
      const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));
      assertEq(pkg.scripts['db:retire-noncore'], 'electron scripts/db-retire-noncore.js', 'package.json 未登记退役清理命令');
    });

    try { fx.close(); } catch (_) {}
  }

}

module.exports = { run: runRetiredModuleCleanup };

