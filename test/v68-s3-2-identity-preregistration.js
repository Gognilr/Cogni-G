'use strict';

/**
 * V6.8 S3-2（R22 / R28）· S3-b：数据引擎的系统身份 + 训练前门槛预注册 + 抽出的归档训练服务。
 *
 *   ① 迁移 v109：新库有且仅有一个系统账号（account_kind=system、不是 admin）；旧库升级保住真人账号；
 *      重跑幂等；中途失败整体回滚；反向脚本回到 v108；库层触发器挡改账号种类 / 改系统账号 / 再造第二个系统账号；
 *      真人账号计数（首次管理员向导）与用户列表都不含系统账号；
 *   ② 预注册表追加式（不能改、不能删，只能被取代一次）；引擎运行表同工艺单飞；
 *   ③ 预注册晚于训练收据 → 系统路径 freeze 拒；缺预注册 / 内容不一致同样拒；人工路径不变；
 *      字典改了重复性 → 旧行被取代，训练当时有效的仍是旧行；
 *   ④ 非编排器构造系统身份 → 拒（服务直调 + IPC 两路）；系统账号登录 → 拒；用户管理各写通道拒；listUsers 不列；
 *      R16 单机隐式职责不覆盖系统账号；系统账号放行范围只限模型链；静态：runAsDataEngine 只许编排器出现；
 *   ⑤ 资格评估只认挂着引擎运行收据的系统账号验证记录；
 *   ⑥ 缺化验方法重复性的目标不进目标集（只经 lab-repeatability-service 的公开函数取容差，fail-closed）；
 *   ⑦ 抽出 archive-training-service：IPC 变薄壳（行为不变的门另由既有训练测试原样通过来守）。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...parts) => path.join(root, 'dist', ...parts);
let failed = 0;
let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
function caught(fn) { try { fn(); return null; } catch (e) { return e; } }
const codeOf = (e) => (e && (e.errorCode || e.code)) || null;
const sleep = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* 忙等：让两次预注册落在不同毫秒 */ } };

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s3-2-'));
  try {
    app.setPath('userData', dir);
    const Database = require('better-sqlite3');
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's3-2.db'));
    const db = database.getDatabase();
    const migrations = require(dist('main', 'db-migrations'));
    const identity = require(dist('main', 'data-engine-identity'));
    const governance = require(dist('services', 'governance-service')).governanceService;
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const qualification = require(dist('services', 'model-qualification-service')).modelQualificationService;
    const readinessConfig = require(dist('services', 'ml-readiness-config-service')).mlReadinessConfigService;
    const thresholdRegistry = require(dist('services', 'ml-engine-threshold-registry'));
    const { mlEngineRunRepository, EngineRunBusyError } = require(dist('repositories', 'ml-engine-run-repository'));
    const { userRepository } = require(dist('repositories', 'user-repository'));
    const context = require(dist('main', 'ipc-context'));
    const capabilities = require(dist('main', 'ipc-capabilities'));
    // R16：单机档管理员隐式具备全部业务职责——本门要证明这份隐式职责**不覆盖**系统账号。
    db.prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','single_user')").run();
    capabilities.bindSecurityProfileResolver(() => 'single_user');

    const SYS = identity.DATA_ENGINE_USER_ID;
    const sysActor = () => identity.currentDataEngineActor();
    const asEngine = (fn) => identity.runAsDataEngine(fn);
    const forged = { userId: SYS, name: '伪造的系统身份', role: 'admin' };
    const humanAdminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('s32-admin','S32 管理员','x','admin')").run().lastInsertRowid);
    const humanAdmin = { userId: humanAdminId, name: 'S32 管理员', role: 'admin' };
    const sessionOf = (id, username, display, role) => ({ id, username, display_name: display, role });
    const humanSession = sessionOf(humanAdminId, 's32-admin', 'S32 管理员', 'admin');

    // ── ① 迁移 ───────────────────────────────────────────────────────────────
    await test('① 迁移 v109：新库恰有一个系统账号（system、非 admin、固定 id）；常量与迁移逐字一致', () => {
      assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION);
      assert.ok(migrations.LATEST_MIGRATION_VERSION >= 109);
      const rows = db.prepare("SELECT id, username, display_name, role, is_active, account_kind FROM users WHERE account_kind='system'").all();
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].id, SYS);
      assert.strictEqual(rows[0].username, identity.DATA_ENGINE_USERNAME);
      assert.strictEqual(rows[0].display_name, identity.DATA_ENGINE_DISPLAY_NAME);
      assert.notStrictEqual(rows[0].role, 'admin', '系统账号不得是 admin（R16 隐式职责不覆盖它）');
      const v109 = require(dist('main', 'migrations', 'v109'));
      assert.strictEqual(v109.V109_SYSTEM_USER_ID, SYS);
      assert.strictEqual(v109.V109_SYSTEM_USERNAME, identity.DATA_ENGINE_USERNAME);
    });

    await test('① 迁移 v109：真人账号计数与用户列表都不含系统账号；真人新账号 id 不被系统账号挤占', () => {
      // 注意：本库已建了一个真人管理员，所以这里数的是「真人」。
      assert.strictEqual(userRepository.countAll(), 1);
      assert.deepStrictEqual(userRepository.listAll().map(u => u.username), ['s32-admin']);
      assert.strictEqual(userRepository.isSystemAccount(SYS), true);
      assert.strictEqual(userRepository.isSystemAccount(humanAdminId), false);
    });

    await test('① 迁移 v109：旧库升级保住真人账号；重跑幂等；与真人同名则整体回滚；反向脚本回到 v108', () => {
      const legacy = () => {
        const d = new Database(':memory:');
        d.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'operator' CHECK(role IN ('admin','operator')),
          is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT)`);
        d.exec("INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1,'old-admin','旧管理员','h1','admin'),(2,'old-op','旧操作员','h2','operator')");
        return d;
      };
      const up = legacy();
      migrations.migrateV109ForTest(up);
      assert.deepStrictEqual(up.prepare("SELECT id, username, account_kind FROM users WHERE account_kind='human' ORDER BY id").all().map(r => [r.id, r.username]), [[1, 'old-admin'], [2, 'old-op']]);
      assert.strictEqual(up.prepare("SELECT COUNT(*) AS n FROM users WHERE account_kind='system'").get().n, 1);
      migrations.migrateV109ForTest(up);   // 重跑幂等
      assert.strictEqual(up.prepare("SELECT COUNT(*) AS n FROM users WHERE account_kind='system'").get().n, 1);
      assert.strictEqual(up.prepare('SELECT COUNT(*) AS n FROM users').get().n, 3);

      // 中途失败回滚：真人已占用系统账号用户名 → MigrationError，且不留半截（列 / 引擎表都不得残留）
      const clash = legacy();
      clash.exec("INSERT INTO users (id, username, display_name, password_hash, role) VALUES (3,'system.data-engine','冒名真人','h3','operator')");
      const migration = require(dist('main', 'migrations', 'v109')).migration;
      const error = caught(() => migration.run(clash));
      assert.ok(error && error.name === 'MigrationError' && /v109/.test(error.message), String(error));
      const cols = clash.prepare('PRAGMA table_info(users)').all().map(c => c.name);
      assert.ok(!cols.includes('account_kind'), '失败后不得留下 account_kind 列');
      assert.strictEqual(clash.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'ml_engine_%'").get().n, 0, '失败后不得残留引擎表');
      assert.strictEqual(clash.prepare("SELECT display_name FROM users WHERE username='system.data-engine'").get().display_name, '冒名真人', '占用同名的真人账号不得被改写');

      // 反向脚本
      up.exec(migrations.V109_REVERSE_SQL);
      assert.ok(!up.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'account_kind'));
      assert.strictEqual(up.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2, '反向后只剩真人账号');
      assert.strictEqual(up.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'ml_engine_%' OR name LIKE 'trg_users_%'").get().n, 0);
    });

    await test('① 库层触发器：系统账号不可改 / 账号种类不可改 / 不能再造第二个系统账号 / 非法种类被拒', () => {
      const before = JSON.stringify(db.prepare('SELECT * FROM users WHERE id=?').get(SYS));
      for (const sql of [
        "UPDATE users SET role='admin' WHERE id=" + SYS,
        "UPDATE users SET password_hash='x' WHERE id=" + SYS,
        "UPDATE users SET is_active=0 WHERE id=" + SYS,
        "UPDATE users SET display_name='别名' WHERE id=" + SYS,
        "UPDATE users SET username='renamed' WHERE id=" + SYS,
      ]) assert.throws(() => db.exec(sql), /SYSTEM_ACCOUNT_IMMUTABLE/, sql);
      assert.throws(() => db.exec("UPDATE users SET account_kind='system' WHERE id=" + humanAdminId), /USER_ACCOUNT_KIND_IMMUTABLE/);
      assert.throws(() => db.exec("UPDATE users SET account_kind='human' WHERE id=" + SYS), /USER_ACCOUNT_KIND_IMMUTABLE|SYSTEM_ACCOUNT_IMMUTABLE/);
      assert.throws(() => db.prepare("INSERT INTO users (username, display_name, password_hash, role, account_kind) VALUES ('system.second','二号','x','operator','system')").run(), /SYSTEM_ACCOUNT_SINGLE/);
      assert.throws(() => db.prepare("INSERT INTO users (username, display_name, password_hash, role, account_kind) VALUES ('robot','机器人','x','operator','robot')").run(), /USER_ACCOUNT_KIND_INVALID/);
      assert.strictEqual(JSON.stringify(db.prepare('SELECT * FROM users WHERE id=?').get(SYS)), before, '系统账号行必须一字未变');
    });

    // ── ② 预注册表追加式 / 运行表单飞 ─────────────────────────────────────────
    await test('② 预注册表追加式：不能改内容、不能删、只能被取代一次；同工艺×能力只有一行有效', () => {
      const ins = db.prepare(`INSERT INTO ml_engine_threshold_registrations
        (process_code, capability, config_json, config_sha256, registered_at, registered_by_user_id, source)
        VALUES (?,?,?,?,?,?, 'R10_DEFAULT')`);
      const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
      const id = Number(ins.run('pc_append', 'model_qualification', '{"a":1}', sha('a'), new Date().toISOString(), SYS).lastInsertRowid);
      assert.throws(() => ins.run('pc_append', 'model_qualification', '{"a":2}', sha('b'), new Date().toISOString(), SYS), /UNIQUE/, '同工艺×能力不得有两行有效');
      assert.throws(() => db.prepare('UPDATE ml_engine_threshold_registrations SET config_json=? WHERE id=?').run('{"a":9}', id), /APPEND_ONLY/);
      assert.throws(() => db.prepare('UPDATE ml_engine_threshold_registrations SET registered_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', id), /APPEND_ONLY/);
      assert.throws(() => db.prepare('DELETE FROM ml_engine_threshold_registrations WHERE id=?').run(id), /APPEND_ONLY/);
      db.prepare('UPDATE ml_engine_threshold_registrations SET superseded_at=?, superseded_reason=? WHERE id=?').run(new Date().toISOString(), '换版', id);
      assert.throws(() => db.prepare('UPDATE ml_engine_threshold_registrations SET superseded_reason=? WHERE id=?').run('再改', id), /APPEND_ONLY/, '已被取代的行不得再动');
      ins.run('pc_append', 'model_qualification', '{"a":2}', sha('b'), new Date().toISOString(), SYS);   // 取代后可以追加新的有效行
    });

    await test('② 引擎运行表单飞：同工艺同时只能有一条 RUNNING，第二次抛 EngineRunBusyError；结束后可再开', () => {
      const first = mlEngineRunRepository.startRun({ process_code: 'pc_flight', trigger_source: 'gate', stage: 'COLD_START' });
      const second = caught(() => mlEngineRunRepository.startRun({ process_code: 'pc_flight', trigger_source: 'gate', stage: 'COLD_START' }));
      assert.ok(second instanceof EngineRunBusyError, String(second));
      mlEngineRunRepository.startRun({ process_code: 'pc_flight_other', trigger_source: 'gate', stage: 'COLD_START' });   // 别的工艺不受影响
      mlEngineRunRepository.finishRun(first, { status: 'SUCCEEDED' });
      mlEngineRunRepository.startRun({ process_code: 'pc_flight', trigger_source: 'gate', stage: 'COLD_START' });
      assert.strictEqual(mlEngineRunRepository.markInterruptedRunning() >= 2, true, '启动时遗留的 RUNNING 标为 INTERRUPTED');
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_engine_runs WHERE status='RUNNING'").get().n, 0);
    });

    // ── 模型夹具（训练收据 → 注册候选）─────────────────────────────────────────
    const TARGETS = ['gate_quality', 'gate_yield'];
    db.prepare("INSERT INTO field_dictionary (field_code, field_name, repeatability_r, repeatability_note) VALUES ('gate_quality','门测试质量',0.5,'参考值，未经化验室确认')").run();
    db.prepare("INSERT INTO field_dictionary (field_code, field_name, repeatability_r, repeatability_note) VALUES ('gate_yield','门测试收率',0.8,'化验室已确认')").run();
    db.prepare("INSERT INTO field_dictionary (field_code, field_name) VALUES ('gate_noR','门测试无重复性')").run();
    let seq = 0;
    /** 训练收据 + 候选 + 注册（createdAt 指定训练收据时间，以便与预注册时间比先后）。 */
    function mkModel(processCode, { createdAt, createdBy, registrant }) {
      seq += 1;
      const snapshot = JSON.stringify({ schema_version: 1, label: `s32-${seq}`, measurements: [{ sample_id: 1, field_code: 'feed', value_number: seq }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare(
        'INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)'
        + " VALUES (?,'FEEDBACK',?,?,?,'consumed','s32')").run(processCode, `feedback:s32-${seq}`, snapshot, sha).lastInsertRowid);
      const paths = { snapshot_path: `/real/ml/version_snapshots/${700 + seq}.json`,
        artifact_paths: { model_meta: `/real/ml/${seq}/model_meta.json`, scaler: `/real/ml/${seq}/scaler.pkl`, models: [`/real/ml/${seq}/model.pkl`] } };
      const metrics = {
        status: Object.fromEntries(TARGETS.map(t => [t, { r2: 0.9, skill_score: 0.5, validation_available: true, validation_mode: 'group_batch' }])),
        version: { version_id: 700 + seq, training_run_id: `s32-run-${seq}`, sample_count: 1, target_count: TARGETS.length,
          snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
      };
      const runId = Number(db.prepare(
        'INSERT INTO model_training_runs'
        + ' (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,'
        + '  training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at)'
        + " VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,?,?)").run(
        candidateId, processCode, `s32-run-${seq}`,
        JSON.stringify({ feature_field_codes: ['feed'], target_field_codes: TARGETS, model_type: 'xgboost' }),
        snapshot, sha, JSON.stringify(metrics), JSON.stringify({ receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha }),
        JSON.stringify(paths), createdBy.userId, createdBy.name, createdAt).lastInsertRowid);
      const model = registrant === 'engine' ? asEngine(() => registry.registerCandidate(runId, sysActor())) : registry.registerCandidate(runId, registrant);
      return { runId, model, sha };
    }
    const FUTURE = '2999-01-01T00:00:00.000Z';
    const PAST = '2020-01-01T00:00:00.000Z';
    const CAP = 'model_qualification';
    const freezeInput = (config, patch = {}) => ({ reason: 'S3-b 门：兑现训练前预注册', ...config, ...patch });

    // ── ⑥ 缺化验方法重复性的目标不进目标集 ────────────────────────────────────
    await test('⑥ 缺重复性的目标不进目标集（列 missing、写人话）；全缺 → config 为空且不写行', () => {
      const built = thresholdRegistry.buildThresholdConfig(CAP, ['gate_quality', 'gate_noR', 'gate_ghost']);
      assert.deepStrictEqual(built.config.target_fields, ['gate_quality']);
      assert.deepStrictEqual(Object.keys(built.config.engineering_tolerance_by_target), ['gate_quality']);
      assert.strictEqual(built.config.engineering_tolerance_by_target.gate_quality, 0.5, '容差取字典里的 r，不是默认值');
      const missing = Object.fromEntries(built.missing.map(m => [m.field_code, m.reason]));
      assert.deepStrictEqual(Object.keys(missing).sort(), ['gate_ghost', 'gate_noR']);
      assert.ok(/化验方法重复性/.test(missing.gate_noR) && /字典管理/.test(missing.gate_noR), '原因要写人话并指向字典管理');
      assert.deepStrictEqual(built.unconfirmed, ['gate_quality'], '参考值标待化验室确认');
      // R10 默认值逐项取自负责人裁定
      assert.deepStrictEqual({
        c: built.config.min_interval_coverage, l: built.config.min_verified_labels_per_target, b: built.config.min_independent_batches,
        d: built.config.min_time_span_days, rm: built.config.min_raw_material_domains, op: built.config.min_operating_domains, o: built.config.max_ood_rate,
      }, { c: 0.75, l: 30, b: 6, d: 30, rm: 2, op: 2, o: 0.10 });

      const none = thresholdRegistry.buildThresholdConfig(CAP, ['gate_noR', 'gate_ghost']);
      assert.strictEqual(none.config, null);
      assert.ok(/重复性/.test(none.blocked_reason));
      const result = asEngine(() => thresholdRegistry.mlEngineThresholdRegistry.register('pc_six', CAP, ['gate_noR', 'gate_ghost']));
      assert.strictEqual(result.appended, false);
      assert.strictEqual(result.registration, null);
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_engine_threshold_registrations WHERE process_code='pc_six'").get().n, 0, '全缺时不得写预注册行');
      const src = fs.readFileSync(path.join(root, 'src', 'services', 'ml-engine-threshold-registry.ts'), 'utf8');
      assert.ok(/toleranceForTargets\(/.test(src) && !/repeatability_r/.test(src), '容差只能经 lab-repeatability-service 的公开函数取，不得自己读字典列');
    });

    await test('⑥ 预注册必须在数据引擎执行上下文内：上下文外调用 register 抛错、不写行', () => {
      const error = caught(() => thresholdRegistry.mlEngineThresholdRegistry.register('pc_ctx', CAP, TARGETS));
      assert.ok(error && /数据引擎执行上下文/.test(error.message), String(error));
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_engine_threshold_registrations WHERE process_code='pc_ctx'").get().n, 0);
    });

    // ── ③ 预注册晚于训练收据 → freeze 拒 ──────────────────────────────────────
    let regOk;
    await test('③ 预注册早于训练收据 → 系统路径 freeze 通过，内容逐项取自预注册行', () => {
      const result = asEngine(() => thresholdRegistry.mlEngineThresholdRegistry.register('pc_ok', CAP, TARGETS));
      assert.strictEqual(result.appended, true);
      regOk = result.registration;
      const { model } = mkModel('pc_ok', { createdAt: FUTURE, createdBy: { userId: SYS, name: identity.DATA_ENGINE_DISPLAY_NAME }, registrant: 'engine' });
      const frozen = asEngine(() => readinessConfig.freeze(model.id, freezeInput(regOk.config), sysActor(), CAP));
      assert.deepStrictEqual(frozen.thresholds.target_fields, TARGETS);
      assert.deepStrictEqual(frozen.thresholds.engineering_tolerance_by_target, { gate_quality: 0.5, gate_yield: 0.8 });
      assert.strictEqual(frozen.created_by_name, identity.DATA_ENGINE_DISPLAY_NAME);
    });

    let lateModel;
    await test('③ 预注册晚于训练收据 → 系统路径 freeze 拒（ML_THRESHOLD_PREREGISTRATION_LATE）；人工路径不变', () => {
      lateModel = mkModel('pc_late', { createdAt: PAST, createdBy: { userId: SYS, name: identity.DATA_ENGINE_DISPLAY_NAME }, registrant: 'engine' });
      const reg = asEngine(() => thresholdRegistry.mlEngineThresholdRegistry.register('pc_late', CAP, TARGETS)).registration;
      const error = caught(() => asEngine(() => readinessConfig.freeze(lateModel.model.id, freezeInput(reg.config), sysActor(), CAP)));
      assert.strictEqual(codeOf(error), 'ML_THRESHOLD_PREREGISTRATION_LATE', String(error && error.message));
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_readiness_configuration WHERE model_registry_id=?').get(lateModel.model.id).n, 0, '被拒后不得落冻结行');
      // 人工路径：同一个「晚注册」的模型，人工冻结不受预注册约束
      const manual = readinessConfig.freeze(lateModel.model.id, freezeInput(reg.config), humanAdmin, CAP);
      assert.strictEqual(manual.model_registry_id, lateModel.model.id);
    });

    await test('③ 没有预注册 → 拒（MISSING）；冻结内容与预注册不一致 → 拒（NOT_AS_REGISTERED）', () => {
      const none = mkModel('pc_none', { createdAt: FUTURE, createdBy: { userId: SYS, name: identity.DATA_ENGINE_DISPLAY_NAME }, registrant: 'engine' });
      const e1 = caught(() => asEngine(() => readinessConfig.freeze(none.model.id, freezeInput(regOk.config), sysActor(), CAP)));
      assert.strictEqual(codeOf(e1), 'ML_THRESHOLD_PREREGISTRATION_MISSING', String(e1 && e1.message));
      const other = mkModel('pc_ok', { createdAt: FUTURE, createdBy: { userId: SYS, name: identity.DATA_ENGINE_DISPLAY_NAME }, registrant: 'engine' });
      const e2 = caught(() => asEngine(() => readinessConfig.freeze(other.model.id, freezeInput(regOk.config, { min_independent_batches: 1 }), sysActor(), CAP)));
      assert.strictEqual(codeOf(e2), 'ML_THRESHOLD_NOT_AS_REGISTERED', String(e2 && e2.message));
      const e3 = caught(() => asEngine(() => readinessConfig.freeze(other.model.id,
        freezeInput(regOk.config, { engineering_tolerance_by_target: { gate_quality: 9, gate_yield: 0.8 } }), sysActor(), CAP)));
      assert.strictEqual(codeOf(e3), 'ML_THRESHOLD_NOT_AS_REGISTERED', '改容差同样算与预注册不一致');
    });

    await test('③ 字典改了重复性 → 旧预注册行被取代，训练当时有效的仍是旧行；内容未变则不重复追加', () => {
      const same = asEngine(() => thresholdRegistry.mlEngineThresholdRegistry.register('pc_ok', CAP, TARGETS));
      assert.strictEqual(same.appended, false, '内容没变不得追加新行');
      assert.strictEqual(same.registration.id, regOk.id);
      sleep(8);
      db.prepare("UPDATE field_dictionary SET repeatability_r=0.6 WHERE field_code='gate_quality'").run();
      const changed = asEngine(() => thresholdRegistry.mlEngineThresholdRegistry.register('pc_ok', CAP, TARGETS));
      assert.strictEqual(changed.appended, true);
      assert.notStrictEqual(changed.registration.id, regOk.id);
      assert.strictEqual(changed.registration.config.engineering_tolerance_by_target.gate_quality, 0.6);
      const rows = thresholdRegistry.mlEngineThresholdRegistry.listRegistrations('pc_ok', CAP);
      assert.strictEqual(rows.length, 2);
      assert.ok(rows[0].superseded_at, '旧行被标已取代而不是被删除 / 改写');
      assert.strictEqual(rows[0].config.engineering_tolerance_by_target.gate_quality, 0.5, '旧行内容一字未变');
      const betweenMs = Date.parse(regOk.registered_at) + 1;
      assert.strictEqual(thresholdRegistry.mlEngineThresholdRegistry.registrationInEffectAt('pc_ok', CAP, new Date(betweenMs).toISOString()).id, regOk.id,
        '在新行登记之前开训的候选按旧行评估');
      assert.strictEqual(thresholdRegistry.mlEngineThresholdRegistry.registrationInEffectAt('pc_ok', CAP, FUTURE).id, changed.registration.id);
      db.prepare("UPDATE field_dictionary SET repeatability_r=0.5 WHERE field_code='gate_quality'").run();
    });

    // ── ④ 系统身份：服务直调 ─────────────────────────────────────────────────
    await test('④ 非编排器构造系统身份 → 服务直调一律拒（GOV_SYSTEM_ACTOR_FORBIDDEN）并留痕；注册 / 冻结 / 资格评估同样拒', () => {
      const auditBefore = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='GOV_SYSTEM_ACTOR_FORBIDDEN'").get().n;
      const e1 = caught(() => governance.assertAccess(forged, { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(lateModel.model.id), scope: { process_code: 'pc_late' } }));
      assert.strictEqual(codeOf(e1), 'GOV_SYSTEM_ACTOR_FORBIDDEN', String(e1 && e1.message));
      const fresh = mkModel('pc_forge', { createdAt: FUTURE, createdBy: humanAdmin, registrant: humanAdmin });
      const e2 = caught(() => registry.validate(fresh.model.id, forged));
      assert.strictEqual(codeOf(e2), 'GOV_SYSTEM_ACTOR_FORBIDDEN', String(e2 && e2.message));
      const e3 = caught(() => readinessConfig.freeze(fresh.model.id, freezeInput(regOk.config), forged, CAP));
      assert.strictEqual(codeOf(e3), 'GOV_SYSTEM_ACTOR_FORBIDDEN', String(e3 && e3.message));
      const e4 = caught(() => qualification.assess(fresh.model.id, { actor_name: forged.name, actor_user_id: SYS, actor_role: 'admin',
        data_gate: { passed: true, evidence_reference: fresh.sha } }));
      assert.strictEqual(codeOf(e4), 'GOV_SYSTEM_ACTOR_FORBIDDEN', String(e4 && e4.message));
      // 即使把角色伪造成 admin、又处在单机档（R16 隐式职责）——身份取库里的真实 account_kind，不信调用方传入的 role
      assert.strictEqual(capabilities.securityProfileForAuthorization(), 'single_user');
      const control = governance.assertAccess(humanAdmin, { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(fresh.model.id), scope: { process_code: 'pc_forge' } });
      assert.strictEqual(control.grant_id, 'single_user:implicit-admin', '对照：真人管理员在单机档仍走隐式职责');
      const auditAfter = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='GOV_SYSTEM_ACTOR_FORBIDDEN'").get().n;
      assert.ok(auditAfter >= auditBefore + 3, `每次冒用都要留痕（${auditBefore} → ${auditAfter}）`);
    });

    await test('④ 系统账号放行只限模型链：上下文内 MODEL_VALIDATION 的 CREATE/VALIDATE/APPROVE/ACTIVATE 通过；其它资源与动作一律 OUT_OF_SCOPE', () => {
      for (const action of ['CREATE', 'VALIDATE', 'APPROVE', 'ACTIVATE']) {
        const ok = asEngine(() => governance.assertAccess(sysActor(), { action, resource_type: 'MODEL_VALIDATION', resource_id: String(lateModel.model.id), scope: { process_code: 'pc_late' } }));
        assert.strictEqual(ok.grant_id, 'system:data-engine', action);
      }
      for (const [resource_type, action] of [['DECISION', 'APPROVE'], ['PRODUCTION_BATCH', 'EDIT'], ['GRAPH_REVISION', 'APPROVE'], ['EXPORT', 'EXPORT'], ['MODEL_VALIDATION', 'EXPORT'], ['MODEL_VALIDATION', 'DELETE']]) {
        const error = caught(() => asEngine(() => governance.assertAccess(sysActor(), { action, resource_type, resource_id: '1', scope: {} })));
        assert.ok(['GOV_SYSTEM_ACTOR_OUT_OF_SCOPE', 'GOV_ACTION_NOT_ALLOWED'].includes(codeOf(error)), `${resource_type}/${action} → ${codeOf(error)}`);
      }
      // 上下文随调用链结束而失效：离开 runAsDataEngine 后同一个身份对象又被拒
      const leaked = asEngine(() => sysActor());
      const after = caught(() => governance.assertAccess(leaked, { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(lateModel.model.id), scope: { process_code: 'pc_late' } }));
      assert.strictEqual(codeOf(after), 'GOV_SYSTEM_ACTOR_FORBIDDEN', '拿着上下文内取到的身份对象跑出上下文也不行');
      assert.ok(caught(() => identity.currentDataEngineActor()), '上下文外取不到系统身份');
    });

    await test('④ 系统账号不接受人工授权（governance.grantAccess 拒）', () => {
      const error = caught(() => governance.grantAccess(humanAdmin, SYS, 'MODEL_VALIDATOR', {
        action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(lateModel.model.id), scope: { process_code: 'pc_late' } }));
      assert.strictEqual(codeOf(error), 'GOV_SYSTEM_ACCOUNT_NOT_GRANTABLE', String(error && error.message));
    });

    await test('④ 静态：runAsDataEngine 只许编排器出现；其它文件只能引用只读 / 受限的符号', () => {
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
      const files = walk(path.join(root, 'src')).filter(f => /\.(ts|js)$/.test(f) && !/[\\/]renderer[\\/]/.test(f));
      const rel = (f) => path.relative(root, f).replace(/\\/g, '/');
      const ORCHESTRATOR = 'src/services/ml-engine-orchestrator.ts';
      // 只看代码，不看注释（注释里提到这个名字不是调用）
      const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      const users = files.filter(f => /\brunAsDataEngine\b/.test(code(f))).map(rel).sort();
      assert.deepStrictEqual(users.filter(f => f !== 'src/main/data-engine-identity.ts' && f !== ORCHESTRATOR), [],
        'runAsDataEngine 只许数据引擎编排器使用，其它文件出现即是新的冒用入口：' + users.join('、'));
      // 凭据模块的其它导入方：只允许只读检查与身份常量，不得导入 runAsDataEngine
      const ALLOWED_OTHERS = new Set(['isDataEngineContextActive', 'currentDataEngineActor', 'DATA_ENGINE_USER_ID', 'DATA_ENGINE_USERNAME', 'DATA_ENGINE_DISPLAY_NAME']);
      for (const f of files) {
        const text = code(f);
        for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'[^']*data-engine-identity'/g)) {
          const names = match[1].split(',').map(s => s.trim().replace(/^type\s+/, '')).filter(Boolean);
          if (rel(f) === ORCHESTRATOR) continue;
          for (const n of names) assert.ok(ALLOWED_OTHERS.has(n), `${rel(f)} 不得导入 ${n}`);
        }
      }
      // 静态假阳性防线：扫描确实读到了 governance-service 对该模块的只读导入
      assert.ok(/isDataEngineContextActive/.test(fs.readFileSync(path.join(root, 'src/services/governance-service.ts'), 'utf8')));
    });

    // ── ④ 系统身份：IPC ──────────────────────────────────────────────────────
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'auth')).registerAuthHandlers(ctx);
    require(dist('main', 'ipc', 'model-registry')).registerModelRegistryHandlers(ctx);
    require(dist('main', 'ipc', 'access-scope')).registerAccessScopeHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert.ok(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };

    await test('④ IPC：伪造的系统会话（含伪造 role=admin）调模型治理通道 → 拒；真人管理员对照通过', async () => {
      const m = mkModel('pc_ipc', { createdAt: FUTURE, createdBy: humanAdmin, registrant: humanAdmin });
      context.setCurrentUser(sessionOf(SYS, identity.DATA_ENGINE_USERNAME, identity.DATA_ENGINE_DISPLAY_NAME, 'admin'));   // 伪造：库里它是 operator，这里谎称 admin
      const res = await invoke('modelRegistry:validate', m.model.id);
      assert.strictEqual(res.ok, false, JSON.stringify(res));
      assert.strictEqual(res.errorCode || res.code, 'GOV_SYSTEM_ACTOR_FORBIDDEN', JSON.stringify(res));
      context.setCurrentUser(humanSession);
      const ok = await invoke('modelRegistry:validate', m.model.id);
      assert.strictEqual(ok.ok, true, JSON.stringify(ok));
    });

    await test('④ 系统账号登录 → 拒（与不存在的用户名同一句话、同一错误码），审计如实记原因', async () => {
      context.setCurrentUser(null);
      const sysTry = await invoke('auth:login', identity.DATA_ENGINE_USERNAME, '任意密码Aa1');
      const ghostTry = await invoke('auth:login', 'no-such-user-xyz', '任意密码Aa1');
      assert.strictEqual(sysTry.ok, false);
      assert.strictEqual(sysTry.errorCode, ghostTry.errorCode);
      assert.strictEqual(sysTry.error || sysTry.message, ghostTry.error || ghostTry.message, '不得暴露这个账号存在');
      assert.strictEqual(context.getCurrentUser(), null, '登录失败不得建立会话');
      const sysPlaceholder = await invoke('auth:login', identity.DATA_ENGINE_USERNAME, db.prepare('SELECT password_hash FROM users WHERE id=?').get(SYS).password_hash);
      assert.strictEqual(sysPlaceholder.ok, false, '拿占位哈希当密码也进不去');
      const audit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='LOGIN_FAILED' ORDER BY id DESC LIMIT 3").all().map(r => r.detail_json || '');
      assert.ok(audit.some(d => /system_account_login_refused/.test(d)), '审计里要有系统账号登录被拒的原因：' + audit.join(' | '));
    });

    await test('④ 用户管理各写通道拒系统账号（改资料 / 重置密码 / 停用 / 同名创建 / 作用域授权）；listUsers 不列；hasUsers 只看真人', async () => {
      context.setCurrentUser(humanSession);
      const before = JSON.stringify(db.prepare('SELECT * FROM users WHERE id=?').get(SYS));
      const results = {
        update: await invoke('auth:updateUser', SYS, { display_name: '被改名' }),
        updateRole: await invoke('auth:updateUser', SYS, { role: 'admin' }),
        reset: await invoke('auth:resetPassword', SYS, 'Valid-Pass-123x'),
        deactivate: await invoke('auth:setUserActive', SYS, false),
        createSame: await invoke('auth:createUser', { username: identity.DATA_ENGINE_USERNAME, displayName: '冒名', password: 'Valid-Pass-123x', role: 'admin' }),
        createReserved: await invoke('auth:createUser', { username: 'system.other', displayName: '保留名', password: 'Valid-Pass-123x', role: 'admin' }),
        scope: await invoke('accessScope:grant', { userId: SYS, processCode: 'pc_ok' }),
      };
      for (const key of ['update', 'updateRole', 'reset', 'deactivate']) {
        assert.strictEqual(results[key].ok, false, key);
        assert.strictEqual(results[key].errorCode, 'FORBIDDEN', `${key} → ${JSON.stringify(results[key])}`);
      }
      assert.strictEqual(results.createSame.ok, false);
      assert.strictEqual(results.createReserved.ok, false);
      assert.strictEqual(results.createReserved.errorCode, 'INVALID_PARAM');
      assert.strictEqual(results.scope.ok, false);
      assert.strictEqual(results.scope.errorCode, 'FORBIDDEN', JSON.stringify(results.scope));
      assert.strictEqual(JSON.stringify(db.prepare('SELECT * FROM users WHERE id=?').get(SYS)), before, '系统账号行一字未变');
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username LIKE 'system.%'").get().n, 1, '没有新增 system. 账号');
      const list = await invoke('auth:listUsers');
      const names = (list.data || list).map(u => u.username);
      assert.ok(!names.includes(identity.DATA_ENGINE_USERNAME), 'listUsers 不得列出系统账号：' + names.join(','));
      assert.ok(names.includes('s32-admin'));
      // 首次管理员向导：只有系统账号、没有真人时 hasUsers 必须是 false
      const lone = new Database(':memory:');
      lone.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'operator', is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT)`);
      migrations.migrateV109ForTest(lone);
      assert.strictEqual(lone.prepare("SELECT COUNT(*) AS n FROM users WHERE account_kind='human'").get().n, 0);
      assert.strictEqual(lone.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1, '库里只有系统账号时真人数仍为 0');
    });

    await test('④ 全新库首次管理员向导不被系统账号挡住：未建真人前 hasUsers=false（独立库对照）', () => {
      // 当前库已有真人，所以用同一份 repository 的 SQL 口径在一个只有系统账号的副本上验证
      const only = new Database(':memory:');
      only.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'operator' CHECK(role IN ('admin','operator')), is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT)`);
      migrations.migrateV109ForTest(only);
      const src = fs.readFileSync(path.join(root, 'src', 'repositories', 'user-repository.ts'), 'utf8');
      assert.ok(/countAll\(\): number \{[\s\S]*?account_kind='human'/.test(src), 'countAll 必须只数真人账号');
      assert.strictEqual(only.prepare("SELECT COUNT(*) AS n FROM users WHERE account_kind='human'").get().n, 0);
    });

    // ── ⑤ 资格评估只认挂着引擎运行收据的系统账号验证记录 ─────────────────────
    await test('⑤ 系统账号的验证记录：无收据 / 他人收据 / 失败收据不计入；挂着本模型未失败的引擎运行才计入', () => {
      const m = mkModel('pc_recv', { createdAt: FUTURE, createdBy: { userId: SYS, name: identity.DATA_ENGINE_DISPLAY_NAME }, registrant: 'engine' });
      const factId = crypto.randomUUID();
      db.prepare(`INSERT INTO model_validation_runs
        (id, model_registry_id, validation_type, dataset_snapshot_id, metrics_json, pass, executed_at, executed_by, executed_by_user_id)
        VALUES (?,?,'TIME_HOLDOUT',?,'{}',1,?,?,?)`).run(factId, m.model.id, m.sha, new Date().toISOString(), identity.DATA_ENGINE_DISPLAY_NAME, SYS);
      const gate = { passed: true, evidence_reference: m.sha };
      const assess = () => qualification.assess(m.model.id, {
        actor_name: humanAdmin.name, actor_user_id: humanAdmin.userId, actor_role: 'admin',
        data_gate: gate, time_holdout: gate, batch_holdout: gate, ood: gate, engineering_tolerance: gate, shadow: gate,
      }).gate_results.TIME_HOLDOUT;
      const setMetrics = (obj) => db.prepare('UPDATE model_validation_runs SET metrics_json=? WHERE id=?').run(JSON.stringify(obj), factId);

      assert.strictEqual(assess(), false, '没有 engine_run_id 的系统账号验证记录不计入');
      const otherRun = mlEngineRunRepository.startRun({ process_code: 'pc_other_receipt', trigger_source: 'gate', stage: 'VALIDATION' });
      mlEngineRunRepository.attach(otherRun, { model_registry_id: m.model.id });
      setMetrics({ engine_run_id: otherRun });
      assert.strictEqual(assess(), false, '别的工艺的运行收据不能为本工艺的模型背书');
      mlEngineRunRepository.finishRun(otherRun, { status: 'FAILED', reason_text: '门测试' });
      const run = mlEngineRunRepository.startRun({ process_code: 'pc_recv', trigger_source: 'gate', stage: 'VALIDATION' });
      setMetrics({ engine_run_id: run });
      assert.strictEqual(assess(), false, '运行没登记本模型时不计入');
      mlEngineRunRepository.attach(run, { model_registry_id: m.model.id });
      assert.strictEqual(assess(), true, '本工艺、本模型、未失败的运行收据 → 计入');
      mlEngineRunRepository.finishRun(run, { status: 'FAILED', reason_text: '门测试：失败' });
      assert.strictEqual(assess(), false, '失败的运行收据不计入');
      const run2 = mlEngineRunRepository.startRun({ process_code: 'pc_recv', trigger_source: 'gate', stage: 'VALIDATION' });
      mlEngineRunRepository.attach(run2, { model_registry_id: m.model.id });
      setMetrics({ engine_run_id: run2 });
      mlEngineRunRepository.finishRun(run2, { status: 'SUCCEEDED' });
      assert.strictEqual(assess(), true, '成功的运行收据计入');
    });

    // ── ⑦ 抽出归档训练服务 ───────────────────────────────────────────────────
    await test('⑦ ml:trainFromArchived 抽成 archive-training-service：IPC 只留四道入口校验与转发；服务可单独运行', async () => {
      const ml = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml.ts'), 'utf8');
      const svc = fs.readFileSync(path.join(root, 'src', 'services', 'archive-training-service.ts'), 'utf8');
      const handler = ml.slice(ml.indexOf("ipcMain.handle('ml:trainFromArchived'"), ml.indexOf("ipcMain.handle('ml:health'"));
      assert.ok(handler.length > 200 && handler.length < 4000, '处理函数应是薄壳而不是 400 行主体：' + handler.length);
      for (const guard of ['IPC_UNAUTHORIZED_SENDER', "licenseService.requireFeature('ml.train')", "capabilityManager.consume(capabilityToken || '', 'ml:trainFromArchived')", 'sensitiveIpcLimiter.tryRemoveTokens(1)']) {
        assert.ok(handler.includes(guard), '入口校验不得随抽取丢失：' + guard);
      }
      assert.ok(/trainFromArchivedTasks\(\{ excludeTaskIds, purpose: trainingPurpose, actor: \{ name: actor\.name, userId: actor\.userId \?\? null \} \}\)/.test(handler), '转发必须带齐 excludeTaskIds / purpose / 发起人');
      assert.ok(/const trainingPurpose: 'FORMAL' \| 'RESEARCH' = purpose === 'RESEARCH' \? 'RESEARCH' : 'FORMAL';/.test(handler), '缺省 FORMAL 的口径不得变');
      for (const moved of ['openGatedTrainingRun(', 'recordTrainingSnapshot(', 'awaitTrainingOutcome(', 'rebuildMlPoolFromSqlite(', 'finishTrainingRun(']) {
        assert.ok(!ml.includes(moved), `ml.ts 里不应再有训练主体：${moved}`);
        assert.ok(svc.includes(moved), `服务里应有训练主体：${moved}`);
      }
      assert.ok(/export async function trainFromArchivedTasks\(params: ArchiveTrainingParams\)/.test(svc));
      // 服务单独运行：库里没有任何含特征的任务 → 走第一条返回路径（不碰 ML 侧车）
      const service = require(dist('services', 'archive-training-service'));
      const result = await service.trainFromArchivedTasks({ purpose: 'FORMAL', actor: { name: 'gate', userId: humanAdminId } });
      assert.strictEqual(result.ok, false);
      assert.ok(/未找到含特征的训练数据/.test(result.error), JSON.stringify(result));
    });

    console.log(`v68-s3-2-identity-preregistration: ${total - failed} 通过，${failed} 失败`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  } finally {
    try { require(dist('main', 'database')).closeDatabase(); } catch { /* 清理阶段忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
    app.exit(process.exitCode || 0);
  }
});
