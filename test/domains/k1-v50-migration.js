'use strict';

const { reverseEvidenceFixturePacks } = require('./migration-reliability');

/** V6.3 Q1：V6.0 K1 v50 资格/证据合包迁移领域。 */
async function run({
  R, testDir, path, fs, db, dbMod, C, V50_REVERSE_SQL,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SK1 · V6.0 K1 v50 合包迁移（模型资格/生产证据/配置变更集）');
  {
    const BetterSqliteK1 = require('better-sqlite3');
    const migK1 = require(path.join(R, 'dist/main/db-migrations'));
    const k1Dir = path.join(testDir, 'sk1');
    fs.mkdirSync(k1Dir, { recursive: true });
    const k1Fresh = path.join(k1Dir, 'fresh.db');
    try { fs.rmSync(k1Fresh, { force: true }); } catch (_) {}
    let k1db = null;
    try { k1db = dbMod.initDatabase(k1Fresh); } catch (e) { console.log(`${C.yellow}⚠ SK1 建库失败: ${e.message}${C.reset}`); }
    if (!k1db) { skip('SK1 依赖缺失'); }
    else {
      const exists = (name) => !!k1db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      const fkOf = (name) => k1db.prepare(`PRAGMA foreign_key_list(${name})`).all();
      await t('SK1-1 路径①新库全量建：v50 六表、资格/证据/变更集外键均存在', () => {
        assertEq(k1db.pragma('user_version', { simple: true }), migK1.LATEST_MIGRATION_VERSION, '新库必须到最新迁移版本');
        for (const name of ['model_qualifications', 'model_validation_runs', 'model_deployment_history',
          'production_evidence_snapshots', 'configuration_change_sets', 'configuration_change_items']) assert(exists(name), `${name} 应建立`);
        assert(fkOf('model_qualifications').some(f => f.table === 'ml_model_registry' && f.from === 'model_registry_id'), '资格必须关联注册模型');
        assert(fkOf('production_evidence_snapshots').some(f => f.table === 'production_batches' && f.from === 'batch_id'), '证据快照必须关联批次');
        assert(fkOf('configuration_change_items').some(f => f.table === 'configuration_change_sets' && f.from === 'change_set_id'), '变更明细必须关联变更集');
        assertEq(k1db.pragma('foreign_key_check').length, 0, '新库外键应完整');
      });
      await t('SK1-2 资格/验证/四眼与配置域约束拒绝非法枚举', () => {
        const now = new Date().toISOString();
        let statusErr = null, validationErr = null, domainErr = null;
        try { k1db.prepare(`INSERT INTO configuration_change_sets (id,title,status,requested_by,created_at,updated_at) VALUES ('SK1-BAD-S','x','BROKEN','u',?,?)`).run(now, now); } catch (e) { statusErr = e; }
        try { k1db.prepare(`INSERT INTO model_validation_runs (id,model_registry_id,validation_type,metrics_json,pass,executed_at) VALUES ('SK1-BAD-V',-1,'NOT_A_GATE','{}',1,?)`).run(now); } catch (e) { validationErr = e; }
        k1db.prepare(`INSERT INTO configuration_change_sets (id,title,status,requested_by,created_at,updated_at) VALUES ('SK1-CS','x','DRAFT','u',?,?)`).run(now, now);
        try { k1db.prepare(`INSERT INTO configuration_change_items (id,change_set_id,configuration_domain,target_key,after_json,created_at) VALUES ('SK1-BAD-D','SK1-CS','UNKNOWN','x','{}',?)`).run(now); } catch (e) { domainErr = e; }
        assertNotNull(statusErr, '非法变更集状态必须被 CHECK 拒绝');
        assertNotNull(validationErr, '非法验证类型必须被 CHECK 拒绝');
        assertNotNull(domainErr, '非法配置域必须被 CHECK 拒绝');
      });
      const k1Base = path.join(k1Dir, 'base.db');
      try { fs.rmSync(k1Base, { force: true }); } catch (_) {}
      k1db.exec(`VACUUM INTO '${k1Base.replace(/'/g, "''")}'`);
      try { k1db.close(); } catch (_) {}

      const k1Upgrade = path.join(k1Dir, 'upgrade.db');
      fs.copyFileSync(k1Base, k1Upgrade);
      let reverseErr = null;
      try { const d = new BetterSqliteK1(k1Upgrade); reverseEvidenceFixturePacks(d, migK1); require('../helpers/reverse-v117-fixture')(d,migK1); d.exec(migK1.V60_REVERSE_SQL + migK1.V59_REVERSE_SQL + V50_REVERSE_SQL); d.pragma('user_version = 49'); d.close(); } catch (e) { reverseErr = e; }
      await t('SK1-3 路径④反向脚本：六表摘净并回到 v49', () => {
        if (reverseErr) throw reverseErr;
        const d = new BetterSqliteK1(k1Upgrade);
        assertEq(d.pragma('user_version', { simple: true }), 49, '反向后版本应为 49');
        assert(!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_qualifications'").get(), '资格表必须被摘除');
        d.close();
      });
      let upgradeErr = null, upgradeState = null;
      try { const d = dbMod.initDatabase(k1Upgrade); upgradeState = { ver: d.pragma('user_version', { simple: true }), q: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_qualifications'").get(), c: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='configuration_change_items'").get(), fk: d.pragma('foreign_key_check').length }; } catch (e) { upgradeErr = e; }
      await t('SK1-4 路径②v49 升级：重迁 v50 回补六表且 FK 无新增孤儿', () => {
        if (upgradeErr) throw upgradeErr;
        assertEq(upgradeState.ver, migK1.LATEST_MIGRATION_VERSION, '应升级至最新版本');
        assert(upgradeState.q && upgradeState.c, '资格与配置表应回补');
        assertEq(upgradeState.fk, 0, '升级后不应有外键孤儿');
      });
      const k1Fail = path.join(k1Dir, 'fail.db');
      fs.copyFileSync(k1Base, k1Fail);
      let seedErr = null;
      try { const d = new BetterSqliteK1(k1Fail); reverseEvidenceFixturePacks(d, migK1); require('../helpers/reverse-v117-fixture')(d,migK1); d.exec(migK1.V60_REVERSE_SQL + migK1.V59_REVERSE_SQL + V50_REVERSE_SQL); d.exec('CREATE TABLE model_qualifications (id TEXT PRIMARY KEY)'); d.pragma('user_version = 49'); d.close(); } catch (e) { seedErr = e; }
      await t('SK1-5 路径③失败夹具：v49 态预置畸形资格表', () => { if (seedErr) throw seedErr; });
      let failedMigration = null, failState = null;
      try { dbMod.initDatabase(k1Fail); } catch (e) { failedMigration = e; }
      try { const d = new BetterSqliteK1(k1Fail); failState = { ver: d.pragma('user_version', { simple: true }), evidence: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get(), malformed: d.prepare('PRAGMA table_info(model_qualifications)').all().map(x => x.name) }; d.close(); } catch (_) {}
      await t('SK1-6 路径③中途失败整包回滚：停在 v49、不残留半包表、原畸形库保留', () => {
        assertNotNull(failedMigration, '畸形既有表必须让迁移硬停');
        assertEq(failedMigration.name, 'MigrationError', '应抛 MigrationError');
        assertNotNull(failState, '失败库应仍可打开');
        assertEq(failState.ver, 49, '失败时 user_version 不得前进');
        assertEq(failState.evidence, false, '整包回滚不得残留证据表');
        assertEq(failState.malformed.join(','), 'id', '迁移不得改写原库畸形表');
      });
      await t('SK1-7 LATEST_PACK_ARTIFACTS 已登记 v50 {drop, check}', () => {
        const src = fs.readFileSync(path.join(R, 'test/domains/migration-reliability.js'), 'utf8')
          + fs.readFileSync(path.join(R, 'test/run-tests.js'), 'utf8');
        assert(/\n\s*50:\s*\{\s*drop:\s*V50_REVERSE_SQL/.test(src), 'SM2 必须登记 v50 反向产物');
        assert(/V50_REVERSE_SQL\s*=\s*`/.test(src), 'V50_REVERSE_SQL 必须存在');
      });
      try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); } catch (e) { console.log(`${C.yellow}⚠ SK1 复原主库失败: ${e.message}${C.reset}`); }
    }
  }

  // ══ SG1 V6.0 G1 文件适配器统一 ══════════════════════════════════════════════
  return { db };
}

module.exports = { run };
