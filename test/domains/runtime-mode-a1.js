'use strict';

const { reverseEvidenceFixturePacks } = require('./migration-reliability');

/**
 * V6.3 Q1：V6.0 A1 运行模式测试域（SA1）。
 */
async function runRuntimeModeA1({
  R, testDir, path, fs, dbMod, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SA1 V6.0 A1 运行模式 (v44)');
  {
    const rtm = require(path.join(R, 'dist/services/runtime-mode-service'));
    const migA1 = require(path.join(R, 'dist/main/db-migrations'));
    const SqliteA1 = require('better-sqlite3');
    const a1Dir = path.join(testDir, 'a1runtime');
    fs.mkdirSync(a1Dir, { recursive: true });

    // 独立库工装：只建运行模式表（不跑整库），用于纯粹的模式语义断言。
    function makeModeDb(file, mode) {
      const d = new SqliteA1(path.join(a1Dir, file));
      // ⚠ V6.7 J65：这张工装表必须与产品真实 audit_logs **列齐**（含 action_target_uuid）。
      // 此前少了那一列也能绿，是因为当时的低层审计写入只塞 6 列、恰好绕开它；
      // 审计写入收口到唯一入口（appendChainedAuditRow，按完整列写并维护哈希链）之后，
      // 缺列会让写入整体失败，而 writeBootstrapAudit 的 try/catch 会把它咽成一条 warn
      // ——表现就是"阻断必须留痕: 0 ≤ 0"。工装照着产品 schema 建，才验得着真东西。
      d.exec(`CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action_code TEXT NOT NULL, action_target_type TEXT NOT NULL,
        action_target_id INTEGER NOT NULL DEFAULT 0, action_target_uuid TEXT,
        operator_name TEXT NOT NULL, detail_json TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), prev_hash TEXT, entry_hash TEXT);`);
      d.exec(`CREATE TABLE IF NOT EXISTS system_runtime_profiles (
        id INTEGER PRIMARY KEY,
        mode TEXT NOT NULL CHECK(mode IN ('DEMO','DEVELOPMENT','PRODUCTION')),
        is_active INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, created_by TEXT, activated_at TEXT, activated_by TEXT);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_runtime_profile_one_active
          ON system_runtime_profiles(is_active) WHERE is_active = 1;`);
      if (mode) d.prepare(`INSERT INTO system_runtime_profiles (mode,is_active,created_at,created_by) VALUES (?,1,datetime('now'),'测试')`).run(mode);
      return d;
    }

    // —— 模式档案语义 ——
    await t('SA1-1 模式枚举与默认模式（新库默认 DEVELOPMENT）', () => {
      assertEq(JSON.stringify(rtm.RUNTIME_MODES), JSON.stringify(['DEMO', 'DEVELOPMENT', 'PRODUCTION']));
      assertEq(rtm.DEFAULT_RUNTIME_MODE, 'DEVELOPMENT');
    });

    const devDb = makeModeDb('dev.db', null);
    await t('SA1-2 ensureRuntimeProfile 幂等：新库落一条 active 档案，重入不新增', () => {
      assertEq(rtm.ensureRuntimeProfile(devDb), 'DEVELOPMENT');
      rtm.ensureRuntimeProfile(devDb);
      assertEq(devDb.prepare('SELECT COUNT(*) AS n FROM system_runtime_profiles').get().n, 1, '重入不应重复插入档案');
      assertEq(rtm.getActiveMode(devDb), 'DEVELOPMENT');
      assertEq(rtm.isProductionMode(devDb), false);
    });

    await t('SA1-3 唯一 active 部分索引：第二条 is_active=1 被 DB 拒绝', () => {
      let threw = false;
      try {
        devDb.prepare(`INSERT INTO system_runtime_profiles (mode,is_active,created_at) VALUES ('DEMO',1,datetime('now'))`).run();
      } catch (e) { threw = /UNIQUE|constraint/i.test(e.message); }
      assert(threw, '唯一 active 约束应阻断第二条 active 档案');
    });

    await t('SA1-4 switchMode：旧档案下线 + 新档案上线 + 审计留痕', () => {
      const p = rtm.switchMode('production', { name: '测试管理员' }, devDb);
      assertEq(p.mode, 'PRODUCTION');
      assertEq(rtm.getActiveMode(devDb), 'PRODUCTION');
      assertEq(devDb.prepare('SELECT COUNT(*) AS n FROM system_runtime_profiles WHERE is_active=1').get().n, 1, '任一时刻只允许一条 active');
      assertEq(devDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='RUNTIME_MODE_SWITCHED'").get().n, 1, '切换必须留审计');
      assertEq(rtm.listRuntimeProfiles(devDb).length, 2);
      rtm.switchMode('DEVELOPMENT', { name: '测试管理员' }, devDb);
      assertEq(rtm.getActiveMode(devDb), 'DEVELOPMENT');
    });

    await t('SA1-5 switchMode 拒绝非法模式', () => {
      let threw = false;
      try { rtm.switchMode('PROD', { name: 'x' }, devDb); } catch (e) { threw = /未知运行模式/.test(e.message); }
      assert(threw, '非法模式必须抛错');
    });

    const prodModeDb = makeModeDb('prod-mode.db', 'PRODUCTION');

    // —— 禁令①：演示种子 ——
    await t('SA1-6 PRODUCTION 禁演示种子（阻断 + 审计留痕），非生产放行', () => {
      assertEq(rtm.isDemoSeedAllowed('unit-test', prodModeDb), false);
      assertGt(prodModeDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_DEMO_SEED_BLOCKED'").get().n, 0, '阻断必须留痕，不得静默');
      assertEq(rtm.isDemoSeedAllowed('unit-test', devDb), true);
      let threw = false;
      try { rtm.assertDemoSeedAllowed('demo:install', prodModeDb); } catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
      assert(threw, '生产模式手动载入演示数据必须抛 RUNTIME_MODE_FORBIDDEN');
    });

    // —— 禁令③：测试模型不得晋级 ——
    const goodRun = {
      id: 1, status: 'validated', source_type: 'LOCAL_TRAINING', source_reference: 'run:1',
      dataset_snapshot_json: '{"rows":[{"h101_outlet_temp":501}]}', training_config_json: '{"feature_field_codes":["a"]}',
    };
    await t('SA1-7 classifyTrainingEvidence 判据（未验证/退役迁移/演示标记 → 非生产级）', () => {
      assertEq(rtm.classifyTrainingEvidence(goodRun).productionGrade, true);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, status: 'candidate' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, source_type: 'LEGACY_MIGRATED' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, dataset_snapshot_json: '{"pack":"builtin-needle-coke-demo"}' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, dataset_snapshot_json: '{"data_origin":"MIXED"}' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, dataset_snapshot_json: '{"data_origin":"LEGACY_EXISTING"}' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence(null).productionGrade, false);
    });

    await t('SA1-8 PRODUCTION 禁测试模型 approve/activate；合格证据放行；非生产不拦', () => {
      const bad = { ...goodRun, source_type: 'LEGACY_MIGRATED' };
      for (const action of ['approve', 'activate']) {
        let threw = false;
        try { rtm.assertModelPromotionAllowed(bad, action, prodModeDb); } catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
        assert(threw, `生产模式 ${action} 测试模型必须阻断`);
      }
      assertEq(prodModeDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_TEST_MODEL_PROMOTION_BLOCKED'").get().n, 2, '两次阻断各留一条审计');
      rtm.assertModelPromotionAllowed(goodRun, 'activate', prodModeDb);   // 合格证据不抛
      rtm.assertModelPromotionAllowed(bad, 'activate', devDb);            // 非生产模式不拦
    });

    await t('SA1-8b 模型注册服务已接线晋级门（approve/activate 两处）', () => {
      // 读 TS 源：编译产物会把命名导入调用改写成 (0, mod.fn)(...) 形式，源码断言更稳
      const src = fs.readFileSync(path.join(R, 'src/services/model-registry-service.ts'), 'utf8');
      assertEq(src.split('assertModelPromotionAllowed(').length - 1, 2, 'approve 与 activate 各一处调用');
      assert(/assertModelPromotionAllowed\(.*'approve'\)/.test(src), 'approve 路径须接线');
      assert(/assertModelPromotionAllowed\(.*'activate'\)/.test(src), 'activate 路径须接线');
    });

    // —— 禁令⑤：降级不得出正式建议 ——
    await t('SA1-9 PRODUCTION 降级即禁正式建议；未降级/非生产照常', () => {
      assertEq(rtm.isFormalRecommendationAllowed([], prodModeDb), true);
      assertEq(rtm.isFormalRecommendationAllowed(['TWO_STAGE_DEGRADED:Stage1 失败'], prodModeDb), false);
      assertEq(rtm.isFormalRecommendationAllowed(['TWO_STAGE_DEGRADED:Stage1 失败'], devDb), true);
      let threw = false;
      try { rtm.assertFormalRecommendationAllowed(['X_DEGRADED'], { taskId: 7 }, prodModeDb); }
      catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
      assert(threw, '生产模式降级必须抛错');
      assertGt(prodModeDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED'").get().n, 0, '阻断必须留痕');
    });

    await t('SA1-10 分析主链已接线：降级守卫在最终外发调用之前生效', () => {
      const src = fs.readFileSync(path.join(R, 'dist/services/external-model-call-service.js'), 'utf8');
      assert(src.includes('PRODUCTION_PIPELINE_DEGRADED'), '必须给出可识别的阻断原因码');
      const guardAt = src.indexOf('isFormalRecommendationAllowed)(_degradations');
      const guardAt2 = src.indexOf('isFormalRecommendationAllowed(_degradations');
      const at = guardAt >= 0 ? guardAt : guardAt2;
      const bodyAt = src.indexOf('buildProviderRequestBody)(');
      assertGt(at, 0, '守卫调用应存在');
      assertGt(bodyAt, 0, '最终请求体构造应存在');
      assert(at < bodyAt, '守卫必须在最终请求体构造之前（降级则不外发）');
    });

    // —— TC-RUNTIME-001：PRODUCTION 下初始化新库 ——
    const prodDbPath = path.join(a1Dir, 'prod-full.db');
    let prodInitErr = null;
    const _envBak = process.env.COGNIG_RUNTIME_MODE;
    try {
      process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
      dbMod.initDatabase(prodDbPath);
    } catch (e) { prodInitErr = e; }
    finally { if (_envBak === undefined) delete process.env.COGNIG_RUNTIME_MODE; else process.env.COGNIG_RUNTIME_MODE = _envBak; }

    await t('SA1-11 TC-RUNTIME-001 生产模式新库：不生成任何演示批次/演示价格/演示拓扑', () => {
      if (prodInitErr) throw prodInitErr;
      const pd = dbMod.getDatabase();
      assertEq(pd.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1').get().mode, 'PRODUCTION');
      assertEq(pd.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get().n, 0, '不得播种演示图谱拓扑');
      assertEq(pd.prepare("SELECT COUNT(*) AS n FROM econ_price_books WHERE name LIKE '%演示%'").get().n, 0, '不得播种演示价格账套');
      assertEq(pd.prepare('SELECT COUNT(*) AS n FROM golden_batches').get().n, 0, '不得播种演示黄金批次');
      assertEq(pd.prepare("SELECT COUNT(*) AS n FROM process_defs WHERE process_code='needle_coke'").get().n, 0, '不得播种演示工艺定义');
      assertEq(pd.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n, 0, '不得导入演示行业包字段字典');
    });

    await t('SA1-12 TC-RUNTIME-001 生产初始化必须留审计', () => {
      if (prodInitErr) throw prodInitErr;
      const row = dbMod.getDatabase().prepare("SELECT detail_json FROM audit_logs WHERE action_code='RUNTIME_PRODUCTION_INITIALIZED'").get();
      assertNotNull(row, '生产初始化必须写审计');
      assertEq(JSON.parse(row.detail_json).mode, 'PRODUCTION');
    });

    await t('SA1-13 生产模式平台级基准数据仍就位（只禁演示，不禁平台真相）', () => {
      if (prodInitErr) throw prodInitErr;
      const pd = dbMod.getDatabase();
      assertGt(pd.prepare('SELECT COUNT(*) AS n FROM unit_conversions').get().n, 0, '单位换算属平台知识，必须保留');
      assertGt(pd.prepare('SELECT COUNT(*) AS n FROM substance_safety_props').get().n, 0, '燃爆物性属平台知识，必须保留');
    });

    await t('SA1-14 生产模式下 demo:install 服务入口被阻断', () => {
      if (prodInitErr) throw prodInitErr;
      const demoSvc = require(path.join(R, 'dist/services/demo-data-service')).demoDataService;
      let threw = false;
      try { demoSvc.installNeedleCokeDemoData(); } catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
      assert(threw, '生产模式一键载入演示数据必须被拒');
      assertEq(dbMod.getDatabase().prepare('SELECT COUNT(*) AS n FROM golden_batches').get().n, 0, '拒绝后不得有任何写入');
    });

    // —— v44 迁移四路径 ——
    await t('SA1-15 v44 路径①新库全量：user_version=LATEST 且表/唯一索引就位', () => {
      if (prodInitErr) throw prodInitErr;
      const pd = dbMod.getDatabase();
      assertEq(pd.pragma('user_version', { simple: true }), migA1.LATEST_MIGRATION_VERSION);
      assertGt(migA1.LATEST_MIGRATION_VERSION, 43, 'A1 迁移号应为 44（或更高，若后续包顺延）');
      assertNotNull(pd.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='system_runtime_profiles'").get());
      assertNotNull(pd.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_runtime_profile_one_active'").get());
    });

    // 路径②/③的 fixture：主库仍处 WAL 打开态，必须 VACUUM INTO 出干净单文件（直接 copy 会丢 WAL 内容）。
    const upgPath = path.join(a1Dir, 'upgrade.db');
    const failPath = path.join(a1Dir, 'fail.db');
    if (!prodInitErr) {
      const src = dbMod.getDatabase();
      src.exec(`VACUUM INTO '${upgPath.replace(/'/g, "''")}'`);
      src.exec(`VACUUM INTO '${failPath.replace(/'/g, "''")}'`);
    }

    // 路径②：存量库升级（回退 v44 包产物后重迁）。
    // ⚠ 必须钉死 v44 而非 LATEST-1：后续包（QW1 v45 起）顺延后，LATEST-1 会退到 v44 之后，
    //   v44 产物被删却不会重建 → 迁移后结构漂移终检失败（本段本意是验 v44 四路径）。
    const A1_PACK_VERSION = 44;
    let upgErr = null;
    try {
      const u = new SqliteA1(upgPath);
      reverseEvidenceFixturePacks(u, migA1); require('../helpers/reverse-v117-fixture')(u,migA1); u.exec(migA1.V60_REVERSE_SQL + migA1.V59_REVERSE_SQL);
      u.exec('DROP TABLE IF EXISTS system_runtime_profiles');
      u.pragma(`user_version = ${A1_PACK_VERSION - 1}`);
      u.close();
      dbMod.initDatabase(upgPath);
    } catch (e) { upgErr = e; }
    await t('SA1-16 v44 路径②存量库升级：建表 + 补种 active 档案（默认 DEVELOPMENT）', () => {
      if (upgErr) throw upgErr;
      const ud = dbMod.getDatabase();
      assertEq(ud.pragma('user_version', { simple: true }), migA1.LATEST_MIGRATION_VERSION);
      const row = ud.prepare('SELECT mode, is_active FROM system_runtime_profiles WHERE is_active=1').get();
      assertNotNull(row, '升级库必须补种一条 active 档案');
      assertEq(row.mode, 'DEVELOPMENT', '升级库不看环境变量，落默认模式');
    });

    // 路径③：包内失败 → 整包回滚、user_version 不前进。
    let failErr = null, failVer = null, viewKept = false;
    try {
      const f = new SqliteA1(failPath);
      reverseEvidenceFixturePacks(f, migA1); require('../helpers/reverse-v117-fixture')(f,migA1); f.exec(migA1.V60_REVERSE_SQL + migA1.V59_REVERSE_SQL);
      f.exec('DROP TABLE IF EXISTS system_runtime_profiles');
      f.exec('CREATE VIEW system_runtime_profiles AS SELECT 1 AS id'); // 埋雷：撞名 → 建表失败
      f.pragma(`user_version = ${A1_PACK_VERSION - 1}`);
      f.close();
      try { dbMod.initDatabase(failPath); } catch (e) { failErr = e; }
      const f2 = new SqliteA1(failPath);
      failVer = f2.pragma('user_version', { simple: true });
      viewKept = !!f2.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='system_runtime_profiles'").get();
      f2.close();
    } catch (e) { failErr = failErr || e; }
    await t('SA1-17 v44 路径③中途失败：抛 MigrationError + 整包回滚 + 版本不前进', () => {
      assertNotNull(failErr, '撞名应导致迁移失败');
      assertEq(failErr.name, 'MigrationError', '必须是迁移专属错误（触发硬停、不落 fallback 空库）');
      assertEq(failVer, A1_PACK_VERSION - 1, 'user_version 不得前进');
      assert(viewKept, '原库对象必须原样保留（整包回滚）');
    });

    // 路径④：非生产模式新库仍照常播种演示地基（对照组，证明门只在 PRODUCTION 生效）。
    const devFullPath = path.join(a1Dir, 'dev-full.db');
    let devInitErr = null;
    try { dbMod.initDatabase(devFullPath); } catch (e) { devInitErr = e; }
    await t('SA1-18 对照组：DEVELOPMENT 新库演示地基照常播种（零回归）', () => {
      if (devInitErr) throw devInitErr;
      const dd = dbMod.getDatabase();
      assertEq(dd.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1').get().mode, 'DEVELOPMENT');
      assertGt(dd.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get().n, 0, '非生产模式演示拓扑照旧');
      assertGt(dd.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n, 0, '非生产模式行业包照旧');
    });

    await t('SA1-19 高危 op 已注册且 IPC 走 admin + 一次性 token，读接口免 token', () => {
      const caps = require(path.join(R, 'dist/main/ipc-capabilities'));
      assert(caps.HIGH_RISK_OPS.has('runtime.switchMode'), 'runtime.switchMode 必须是高危 op');
      const src = fs.readFileSync(path.join(R, 'dist/main/ipc/runtime.js'), 'utf8');
      assert(src.includes('requireAdmin'), '切换必须限 admin');
      assert(src.includes('consume') && src.includes('runtime.switchMode'), '切换必须一次性消费 token');
      const getModeAt = src.indexOf("'runtime:getMode'");
      const listAt = src.indexOf("'runtime:listProfiles'");
      assertGt(getModeAt, 0);
      assert(!src.slice(getModeAt, listAt).includes('consume'), '读接口不得要求 token');
    });

    try { devDb.close(); } catch (_) { /* 关闭失败不影响断言 */ }
    try { prodModeDb.close(); } catch (_) { /* 同上 */ }
  }

  // ── V6.1 UX1：顶部状态栏去重（全静态断言，不依赖 DB）──────────────────────
}

module.exports = { run: runRuntimeModeA1 };
