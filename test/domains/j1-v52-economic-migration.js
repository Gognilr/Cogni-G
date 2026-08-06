'use strict';

/** V6.3 Q1：V6.0 J1 v52 经济结构合包迁移领域。 */
async function run({
  R, testDir, path, fs, db, dbMod, C, V52_REVERSE_SQL,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SJ1 · V6.0 J1 v52 合包迁移（转换公式 + 经济运行/明细/批次结果）');
  {
    const BetterSqliteJ1 = require('better-sqlite3');
    const migJ1 = require(path.join(R, 'dist/main/db-migrations'));
    const j1Dir = path.join(testDir, 'sj1');
    fs.mkdirSync(j1Dir, { recursive: true });
    const j1Fresh = path.join(j1Dir, 'fresh.db');
    try { fs.rmSync(j1Fresh, { force: true }); } catch (_) {}
    let j1db = null;
    try { j1db = dbMod.initDatabase(j1Fresh); } catch (e) { console.log(`${C.yellow}⚠ SJ1 建库失败: ${e.message}${C.reset}`); }
    if (!j1db) { skip('SJ1 依赖缺失'); }
    else {
      const exists = (name) => !!j1db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      const fkOf = (name) => j1db.prepare(`PRAGMA foreign_key_list(${name})`).all();
      await t('SJ1-1 路径①新库全量建：四张经济表、三账枚举、十条 FK 与账型触发器就位', () => {
        assertEq(j1db.pragma('user_version', { simple: true }), migJ1.LATEST_MIGRATION_VERSION, '新库必须到最新迁移版本');
        for (const name of ['conversion_formulas', 'economic_calculation_runs', 'economic_calculation_lines', 'batch_economic_results']) assert(exists(name), `${name} 应建立`);
        const runFks = fkOf('economic_calculation_runs');
        const lineFks = fkOf('economic_calculation_lines');
        const resultFks = fkOf('batch_economic_results');
        assert(runFks.some(f => f.table === 'production_batches' && f.from === 'batch_id'), '运行必须关联生产批次');
        assert(runFks.some(f => f.table === 'analysis_tasks' && f.from === 'task_id'), '运行必须关联任务');
        assert(runFks.some(f => f.table === 'econ_price_books' && f.from === 'price_book_id'), '运行必须关联账套');
        assert(lineFks.some(f => f.table === 'economic_calculation_runs' && f.from === 'run_id'), '明细必须关联运行');
        assert(lineFks.some(f => f.table === 'data_lineage_records' && f.from === 'quantity_lineage_id'), '明细必须关联数量血缘');
        assert(lineFks.some(f => f.table === 'conversion_formulas' && f.from === 'formula_id'), '明细必须关联转换公式');
        assert(resultFks.some(f => f.table === 'production_batches' && f.from === 'batch_id'), '批次结果必须关联生产批次');
        for (const column of ['actual_run_id', 'estimated_run_id', 'scenario_run_id']) {
          assert(resultFks.some(f => f.table === 'economic_calculation_runs' && f.from === column), `${column} 必须关联经济运行`);
        }
        assertNotNull(j1db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_batch_economic_results_run_type_insert'").get(),
          '批次结果写入必须有账型一致性触发器');
        let badType = null;
        try { j1db.prepare(`INSERT INTO economic_calculation_runs (id,task_id,calculation_type,status,calculation_snapshot_json,created_at) VALUES ('SJ1-BAD',-1,'MIXED','draft','{}',?)`).run(new Date().toISOString()); } catch (e) { badType = e; }
        assertNotNull(badType, 'ACTUAL/ESTIMATED/SCENARIO 之外的账型必须被库约束拒绝');
        assertEq(j1db.pragma('foreign_key_check').length, 0, '新库外键应完整');
      });
      const j1Base = path.join(j1Dir, 'base.db');
      try { fs.rmSync(j1Base, { force: true }); } catch (_) {}
      j1db.exec(`VACUUM INTO '${j1Base.replace(/'/g, "''")}'`);
      try { j1db.close(); } catch (_) {}

      const j1Upgrade = path.join(j1Dir, 'upgrade.db');
      fs.copyFileSync(j1Base, j1Upgrade);
      let reverseErr = null;
      try { const d = new BetterSqliteJ1(j1Upgrade); d.exec(migJ1.V60_REVERSE_SQL + migJ1.V59_REVERSE_SQL + V52_REVERSE_SQL); d.pragma('user_version = 51'); d.close(); } catch (e) { reverseErr = e; }
      await t('SJ1-2 路径④反向脚本：四表摘净并回到 v51', () => {
        if (reverseErr) throw reverseErr;
        const d = new BetterSqliteJ1(j1Upgrade);
        assertEq(d.pragma('user_version', { simple: true }), 51, '反向后版本应为 51');
        for (const name of ['conversion_formulas', 'economic_calculation_runs', 'economic_calculation_lines', 'batch_economic_results']) assert(!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name), `${name} 必须被摘除`);
        d.close();
      });
      let upgradeErr = null, upgradeState = null;
      try { const d = dbMod.initDatabase(j1Upgrade); upgradeState = { ver: d.pragma('user_version', { simple: true }), run: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='economic_calculation_runs'").get(), lineFk: d.prepare('PRAGMA foreign_key_list(economic_calculation_lines)').all().some(x => x.table === 'conversion_formulas' && x.from === 'formula_id'), fk: d.pragma('foreign_key_check').length }; } catch (e) { upgradeErr = e; }
      await t('SJ1-3 路径②v51 升级：重迁 v52 回补结构且不产生 FK 孤儿', () => {
        if (upgradeErr) throw upgradeErr;
        assertEq(upgradeState.ver, migJ1.LATEST_MIGRATION_VERSION, '应升级至最新版本');
        assert(upgradeState.run && upgradeState.lineFk, '运行表与公式引用 FK 应回补');
        assertEq(upgradeState.fk, 0, '升级后不应有外键孤儿');
      });
      const j1Fail = path.join(j1Dir, 'fail.db');
      fs.copyFileSync(j1Base, j1Fail);
      let seedErr = null;
      try { const d = new BetterSqliteJ1(j1Fail); d.exec(migJ1.V60_REVERSE_SQL + migJ1.V59_REVERSE_SQL + V52_REVERSE_SQL); d.exec('CREATE TABLE conversion_formulas (id TEXT PRIMARY KEY)'); d.pragma('user_version = 51'); d.close(); } catch (e) { seedErr = e; }
      await t('SJ1-4 路径③失败夹具：v51 态预置畸形转换公式表', () => { if (seedErr) throw seedErr; });
      let failedMigration = null, failState = null;
      try { dbMod.initDatabase(j1Fail); } catch (e) { failedMigration = e; }
      try { const d = new BetterSqliteJ1(j1Fail); failState = { ver: d.pragma('user_version', { simple: true }), run: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='economic_calculation_runs'").get(), formulaCols: d.prepare('PRAGMA table_info(conversion_formulas)').all().map(x => x.name) }; d.close(); } catch (_) {}
      await t('SJ1-5 路径③中途失败整包回滚：停在 v51、不残留运行表且畸形表原样保留', () => {
        assertNotNull(failedMigration, '畸形既有转换公式表必须让迁移硬停');
        assertEq(failedMigration.name, 'MigrationError', '应抛 MigrationError');
        assertNotNull(failState, '失败库应仍可打开');
        assertEq(failState.ver, 51, '失败时 user_version 不得前进');
        assertEq(failState.run, false, '整包回滚不得残留新运行表');
        assertEq(failState.formulaCols.join(','), 'id', '迁移不得改写原畸形表');
      });
      await t('SJ1-6 LATEST_PACK_ARTIFACTS 已登记 v52 {drop, check}', () => {
        const src = fs.readFileSync(path.join(R, 'test/domains/migration-reliability.js'), 'utf8')
          + fs.readFileSync(path.join(R, 'test/run-tests.js'), 'utf8');
        assert(/\n\s*52:\s*\{\s*drop:\s*V52_REVERSE_SQL/.test(src), 'SM2 必须登记 v52 反向产物');
        assert(/V52_REVERSE_SQL\s*=\s*`/.test(src), 'V52_REVERSE_SQL 反向脚本必须存在');
      });
      try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); } catch (e) { console.log(`${C.yellow}⚠ SJ1 复原主库失败: ${e.message}${C.reset}`); }
    }
  }

  // ══ SK1 V6.0 K1 资格/证据合包迁移 ════════════════════════════════════════════
  return { db };
}

module.exports = { run };
