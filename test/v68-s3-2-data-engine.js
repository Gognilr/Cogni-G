'use strict';

/**
 * V6.8 S3-2（R22 / R28）· S3-c：数据引擎编排器主流程 + 影子台账（迁移 v110）——方案 §6「仍须挡住」逐条。
 *
 * 夹具说明（门的诚实边界）：侧车（Python）不在隔离库里起，所以只替换**与侧车通信**的那几个方法——
 *   historianImportService.pairLabelsWithFeatures（样本配对 + 训练，替身按真实形状伪造训练收据）与
 *   mlBridgeService 的 isHealthy / callMLService（按工艺 /health；H10 起按版本：/model_version_status、/predict、/prune_versions）。
 * 其余全部走真实服务：预注册、治理、冻结、验证记录、资格评估、批准、激活、退回、预测台账、单飞、状态表。
 *
 *   1 合成 / 测试 / 随包来源不能上岗      2 随机 k 折好看但时间切分输给朴素基准不能上岗
 *   3 预注册晚于训练收据 → freeze 拒（并验证引擎流程里先后次序）   4 非编排器构造系统身份拒（回归）
 *   5 已上岗模型 OOD 仍触发 A-01 L1        6 缺重复性的目标不进目标集、不能上岗
 *   7 影子预测不写 ml_prediction_results、不进外发包（泄漏扫描零命中）
 *   8 全部客观门通过 → 自动激活、旧模型 retired、分析改引用新模型；契约漂移 / 覆盖率跌破 → 自动退回
 *   9 沙盘 / DEVELOPMENT / 冒烟 / 受控档编排器不启动         10 同工艺并发触发只跑一次
 *   + ALS：上下文内创建的定时器 / 监听器 / nudge 排队，回调里凭据无效；迁移 v110 四类证据
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const caught = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const codeOf = (e) => (e && (e.errorCode || e.code)) || null;

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s3-2-engine-'));
  try {
    app.setPath('userData', dir);
    const Database = require('better-sqlite3');
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'engine.db'));
    const db = database.getDatabase();
    const migrations = require(dist('main', 'db-migrations'));
    const identity = require(dist('main', 'data-engine-identity'));
    const governance = require(dist('services', 'governance-service')).governanceService;
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const qualification = require(dist('services', 'model-qualification-service')).modelQualificationService;
    const readinessConfig = require(dist('services', 'ml-readiness-config-service')).mlReadinessConfigService;
    const thresholdRegistry = require(dist('services', 'ml-engine-threshold-registry')).mlEngineThresholdRegistry;
    const obs = require(dist('services', 'prediction-observation-service')).predictionObservationService;
    const contract = require(dist('services', 'ml-engine-contract'));
    const { mlEngineRunRepository } = require(dist('repositories', 'ml-engine-run-repository'));
    const orchestratorModule = require(dist('services', 'ml-engine-orchestrator'));
    const orchestrator = orchestratorModule.mlEngineOrchestrator;
    const { historianImportService: hist } = require(dist('services', 'historian-import-service'));
    const bridge = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const runtime = require(dist('services', 'runtime-mode-service'));
    const eligibility = require(dist('services', 'ml-model-eligibility'));
    const capabilities = require(dist('main', 'ipc-capabilities'));
    capabilities.bindSecurityProfileResolver(() => 'single_user');
    db.prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','single_user')").run();
    runtime.switchMode('PRODUCTION', { name: 'S3-c 门' });

    const SYS = identity.DATA_ENGINE_USER_ID;
    const asEngine = (fn) => identity.runAsDataEngine(fn);
    const humanAdminId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('s3c-admin','S3c 管理员','x','admin')").run().lastInsertRowid);
    const human = { userId: humanAdminId, name: 'S3c 管理员', role: 'admin' };
    const CAP = 'model_qualification';

    // ── 字典与工艺夹具 ─────────────────────────────────────────────────────
    const field = (code, name, category, pc, r) => db.prepare(
      'INSERT INTO field_dictionary (field_code, field_name, field_category, process_code, repeatability_r, repeatability_note) VALUES (?,?,?,?,?,?)')
      .run(code, name, category, pc, r ?? null, r ? '参考值，未经化验室确认' : null);
    let seq = 0; let clock = 0;
    const mkProcess = (tag, labels) => {
      const pc = `s3c_${tag}`;
      db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc, pc);
      for (const [suffix, r] of labels) field(`${pc}_${suffix}`, `${tag}-${suffix}`, 'product', pc, r);
      return pc;
    };
    const mkBatchesAndTasks = (pc, nTasks) => {
      const day = 86400000; const base = Date.parse('2026-01-01T00:00:00.000Z');
      for (let b = 0; b < 6; b++) {
        db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,start_time,end_time,product_code,created_at,updated_at)
          VALUES(?,?,'production',?,'confirmed',?,?,?,datetime('now'),datetime('now'))`)
          .run(`${pc}-b${b}`, pc, `NO-${pc}-${b}`, new Date(base + b * 9 * day).toISOString(), new Date(base + b * 9 * day + day).toISOString(), b % 2 ? 'PA' : 'PB');
      }
      for (let l = 0; l < 2; l++) {
        db.prepare("INSERT INTO material_lots(id,material_code,material_name,supplier_lot_no,created_at) VALUES(?,?,?,?,datetime('now'))").run(`${pc}-lot${l}`, `M${l}`, `原料${l}`, `LOT-${pc}-${l}`);
        db.prepare("INSERT INTO batch_material_links(batch_id,material_lot_id,relation_type,created_at) VALUES(?,?, 'raw_material',datetime('now'))").run(`${pc}-b${l}`, `${pc}-lot${l}`);
      }
      const ids = [];
      for (let i = 0; i < nTasks; i++) {
        ids.push(Number(db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code,production_batch_id,data_origin)
          VALUES(?,?, 'current_optimization','manual_create','S3c','normal','影子期任务',?,?,'IMPORTED')`)
          .run(`AT-S3C-${pc}-${i}`, `S3c ${i}`, pc, `${pc}-b${i % 6}`).lastInsertRowid));
      }
      return ids;
    };

    // ── 训练收据替身（按真实形状）────────────────────────────────────────────
    /** quality: 'good' | 'naive'（时间切分输给上一值朴素基准）| 'randomkfold'（同 naive，强调 R² 高）；origin: 数据来源 */
    const forgeRun = (pc, targets, { createdBy = SYS, createdByName = identity.DATA_ENGINE_DISPLAY_NAME, quality = 'good', origin = 'IMPORTED', marker = '', createdAtOverride = null, p95 = null } = {}) => {
      seq += 1;
      const snapshot = JSON.stringify({ schema_version: 1, label: `s3c-run-${seq}${marker}`, measurements: [{ sample_id: seq, field_code: 'feed', value_number: seq }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare(
        "INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name,data_origin) VALUES (?,'FEEDBACK',?,?,?,'consumed','s3c',?)")
        .run(pc, `feedback:s3c-${seq}`, snapshot, sha, origin).lastInsertRowid);
      const paths = { snapshot_path: `/real/ml/version_snapshots/${900 + seq}.json`,
        artifact_paths: { model_meta: `/real/ml/${seq}/model_meta.json`, scaler: `/real/ml/${seq}/scaler.pkl`, models: [`/real/ml/${seq}/model.pkl`] } };
      const prevSkill = quality === 'good' ? 0.4 : -0.2;
      const status = Object.fromEntries(targets.map(t => [t, {
        r2: quality === 'randomkfold' ? 0.99 : 0.9, mae: 0.3, abs_error_p95: p95 === 'none' ? null : (p95 && p95[t] !== undefined ? p95[t] : 0.4), skill_score: 0.5, validation_available: true, validation_mode: 'time_rolling_batch',
        previous_value_baseline: { available: true, skill_score: prevSkill },
      }]));
      const metrics = { status, version: { version_id: 900 + seq, training_run_id: `s3c-run-${seq}`, sample_count: 40, target_count: targets.length,
        snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths,
        interval_calibration: Object.fromEntries(targets.map(t => [t, { status: 'available', split_mode: 'time_rolling_batch', empirical_coverage: 0.9 }])) } };
      const createdAt = createdAtOverride || new Date(Date.now() + (++clock)).toISOString();
      const runId = Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at,data_origin)
        VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,?,?,?)`).run(
        candidateId, pc, `s3c-run-${seq}`, JSON.stringify({ feature_field_codes: ['feed'], target_field_codes: targets, model_type: 'xgboost' }),
        snapshot, sha, JSON.stringify(metrics), JSON.stringify({ receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha }),
        JSON.stringify(paths), createdBy, createdByName, createdAt, origin).lastInsertRowid);
      return { runId, sha, trainingRunId: `s3c-run-${seq}` };
    };

    // ── 与侧车通信的替身 ────────────────────────────────────────────────────
    const state = { p95: null, trainInFlight: 0, trainMaxOverlap: 0, trainHold: 0, quality: 'good', origin: 'IMPORTED', pairs: 40, loadedTrainingRun: null, pairCalls: [], predictCalls: 0, ood: 'in_dist', slow: 0 };
    hist.pairLabelsWithFeatures = async (opts) => {
      state.pairCalls.push(JSON.parse(JSON.stringify({ commit: !!opts.commit, admittedDataOrigins: opts.admittedDataOrigins, restrictLabelFields: opts.restrictLabelFields, trainingApproval: opts.trainingApproval, actor: opts.actor })));
      if (state.slow) await sleep(state.slow);
      const fields = (opts.restrictLabelFields || []).slice();
      const paired = Array.from({ length: state.pairs }, (_, i) => ({ field_code: fields[i % Math.max(fields.length, 1)] || 'none', label_sampled_at: String(i) }));
      if (!opts.commit) return { paired: fields.length ? paired : [], unpaired: [], already_paired: 0, committed: 0 };
      const owner = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get(fields[0]).process_code;
      state.trainInFlight += 1; state.trainMaxOverlap = Math.max(state.trainMaxOverlap, state.trainInFlight);
      try { await sleep(state.trainHold || 3); } finally { state.trainInFlight -= 1; }
      const run = forgeRun(owner, fields, { quality: state.quality, origin: state.origin, p95: state.p95 });
      state.loadedTrainingRun = run.trainingRunId;
      return { paired, unpaired: [], already_paired: 0, committed: paired.length,
        training_runs: [{ process_code: owner, run_db_id: run.runId, training_run_id: run.trainingRunId, trained: true, failure_reason: null }] };
    };
    bridge.isHealthy = async () => true;
    // H10：侧车按 training_run_id 加载版本。unloadable 里的版本侧车回 409 ML_VERSION_UNAVAILABLE；servedOverride 模拟「服务了别的版本」。
    state.unloadable = new Set(); state.servedOverride = null; state.versionCalls = []; state.pruneCalls = [];
    const versionGone = () => new Error('ML Service error 409: {"error":"模型版本不存在","code":"ML_VERSION_UNAVAILABLE","reason_code":"VERSION_NOT_FOUND"}');
    bridge.callMLService = async (route, payload) => {
      if (route === '/health') {
        // 保留真实 awaitProcessEngineReady，只有夹具中登记的工艺可以就绪。
        const pc = payload?.process_code;
        state.healthPc = pc;
        if (!pc || pc === state.notReady || !db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(pc)) {
          return { status: 'error', service_state: 'failed' };
        }
        return { status: 'ok', service_state: 'ready', process_code: pc };
      }
      if (route === '/model_version_status') {
        state.versionPc = payload.process_code;
        state.versionCalls.push(payload.training_run_id);
        if (state.statusDown) throw new Error('ML Service connection error: 侧车不可达');
        if (state.unloadable.has(payload.training_run_id)) throw versionGone();
        return { ok: true, loadable: true, training_run_id: payload.training_run_id };
      }
      if (route === '/prune_versions') { state.pruneCalls.push(JSON.parse(JSON.stringify(payload))); return { ok: true, removed: [], kept: [], protected_present: [] }; }
      assert.strictEqual(route, '/predict');
      state.predictCalls += 1;
      state.lastPredictPayload = payload;
      if (payload.training_run_id && state.unloadable.has(payload.training_run_id)) throw versionGone();
      const fields = state.shadowTargets;
      return { prediction_json: JSON.stringify({ source: 'model', predictions: fields.map(f => ({ field_code: f, predicted_value: 10, conf_lo: 9, conf_hi: 11 })) }),
        shap_json: null, anomaly_flags_json: null, model_version: 'xgboost-v2.0.0', ood_status: state.ood,
        ...(state.omitServed ? {} : { served_training_run_id: state.servedOverride || payload.training_run_id || null }) };
    };
    const countAnalysisResults = () => db.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results').get().n;

    const reviewedMeasurement = require('./reviewed-measurement-fixture');
    // Use the clocks of this isolated SQLite database and the real producer.
    // A timestamp equal to a prediction is not a later measurement.
    const afterForecast = async () => {
      const last = Date.now();
      for (let i=0; i<20 && Date.now()<=last; i++) await sleep(2);
      assert.ok(Date.now()>last);
      return new Date().toISOString();
    };
    const analysis = (modelId,task,field,value,low,high) => {
      const result = obs.autoRegisterTaskPrediction({
        task_id:task, computed_at:new Date().toISOString(),
        prediction_json:JSON.stringify({predictions:[{field_code:field,predicted_value:value,conf_lo:low,conf_hi:high}]}),
      },'synthetic analysis');
      assert.deepStrictEqual(result.registered,[field]);
      assert.strictEqual(result.model_registry_id,modelId);
    };
    /** 把某模型的影子期跑满：n 个任务、每目标一行、每行独立的合成测量来源。 */
    const shadowPhase = async (modelId, pc, tasks, targets, { actual = 10.2 } = {}) => {
      state.shadowTargets = targets;
      const before = obs.shadowStats(modelId,targets);
      for (const taskId of tasks) {
        const result = await bridge.predictShadow(modelId, { task_id: taskId, context_json: { layer: 'raw' } });
        assert.strictEqual(state.lastPredictPayload.process_code,pc);
        assert.strictEqual(result.written,targets.length);
      }
      const observedAt = await afterForecast();
      for (const taskId of tasks) for (const field of targets) {
        reviewedMeasurement(db,obs,taskId,field,actual,observedAt);
      }
      await afterForecast();
      const stats = obs.shadowStats(modelId,targets);
      assert.strictEqual(stats.length,targets.length);
      stats.forEach((item,i) => {
        assert.strictEqual(item.observed,before[i].observed+tasks.length);
        assert.strictEqual(item.with_interval,item.observed);
        assert.strictEqual(item.covered,item.observed);
      });
    };

    // ══ 迁移 v110 四类证据 ══════════════════════════════════════════════════
    await test('迁移 v110：新库两列 + 两道触发器 + 索引；旧库升级保住旧行（默认 ANALYSIS）；非法用途被拒', () => {
      assert.ok(migrations.LATEST_MIGRATION_VERSION >= 110);
      const cols = db.prepare('PRAGMA table_info(prediction_observations)').all().map(c => c.name);
      assert.ok(cols.includes('purpose') && cols.includes('ood_flag'));
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_prediction_observations_purpose_%'").get().n, 2);
      const legacy = () => {
        const d = new Database(':memory:');
        d.exec('CREATE TABLE prediction_observations (id TEXT PRIMARY KEY, model_registry_id INTEGER, target_field_code TEXT, actual_value REAL)');
        d.exec("INSERT INTO prediction_observations VALUES ('old1',1,'t',1.0),('old2',1,'t',2.0)");
        return d;
      };
      const up = legacy();
      migrations.migrateV110ForTest(up);
      assert.deepStrictEqual(up.prepare('SELECT DISTINCT purpose FROM prediction_observations').all().map(r => r.purpose), ['ANALYSIS'], '旧行默认是分析台账');
      migrations.migrateV110ForTest(up);   // 幂等
      assert.throws(() => up.prepare("INSERT INTO prediction_observations (id,model_registry_id,target_field_code,purpose) VALUES ('x',1,'t','BOGUS')").run(), /PREDICTION_OBSERVATION_PURPOSE_INVALID/);
      assert.throws(() => up.prepare("UPDATE prediction_observations SET ood_flag=7 WHERE id='old1'").run(), /PREDICTION_OBSERVATION_PURPOSE_INVALID/);
      up.exec(migrations.V110_REVERSE_SQL);
      assert.ok(!up.prepare('PRAGMA table_info(prediction_observations)').all().some(c => c.name === 'purpose' || c.name === 'ood_flag'), '反向脚本去列');
      assert.strictEqual(up.prepare('SELECT COUNT(*) AS n FROM prediction_observations').get().n, 2, '反向后旧行保留');
    });

    await test('迁移 v110：中途失败整体回滚（预存非法用途行 → verify 抛 MigrationError，列与触发器一个不留）', () => {
      const d = new Database(':memory:');
      d.exec('CREATE TABLE prediction_observations (id TEXT PRIMARY KEY, model_registry_id INTEGER, target_field_code TEXT)');
      const migration = require(dist('main', 'migrations', 'v110')).migration;
      // 预置同名但畸形的触发器，让 verify 的触发器检查失败 → 整包回滚
      d.exec("CREATE TRIGGER trg_prediction_observations_purpose_insert BEFORE INSERT ON prediction_observations BEGIN SELECT 1; END");
      const error = caught(() => migration.run(d));
      assert.ok(error && error.name === 'MigrationError' && /v110/.test(error.message), String(error));
      assert.ok(!d.prepare('PRAGMA table_info(prediction_observations)').all().some(c => c.name === 'purpose'), '失败后不得留下 purpose 列');
    });

    // ══ 5 影子台账：predictShadow 的边界（#1 来源、#7 不泄漏）══════════════════
    const pcShadow = mkProcess('shadow', [['q', 0.5]]);
    const shadowTargets = [`${pcShadow}_q`];
    const shadowTasks = mkBatchesAndTasks(pcShadow, 4);
    const regEngine = (runInfo) => asEngine(() => registry.registerCandidate(runInfo.runId, identity.currentDataEngineActor()));
    let shadowModel;
    await test('#7 predictShadow：只写预测台账（purpose=SHADOW）；不写 ml_prediction_results、不进分析口径；外发相关表零命中', async () => {
      const run = forgeRun(pcShadow, shadowTargets); state.loadedTrainingRun = run.trainingRunId; state.shadowTargets = shadowTargets;
      shadowModel = regEngine(run);
      const before = countAnalysisResults();
      const input = { task_id: shadowTasks[0], context_json: { layer: 'raw' } };
      state.notReady = pcShadow;
      try {
        await assert.rejects(bridge.predictShadow(shadowModel.id, input), /当前候选工艺的 ML 服务未就绪/);
        assert.strictEqual(state.healthPc, pcShadow);
        assert.strictEqual(state.versionCalls.length, 0);
        assert.strictEqual(state.predictCalls, 0);
        assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM prediction_observations WHERE model_registry_id=?").get(shadowModel.id).n, 0);
      } finally { state.notReady = null; }
      state.healthPc = null;
      const res = await bridge.predictShadow(shadowModel.id, input);
      assert.strictEqual(state.healthPc, pcShadow);
      assert.strictEqual(state.versionPc, pcShadow);
      assert.deepStrictEqual(state.versionCalls, [run.trainingRunId]);
      assert.strictEqual(state.lastPredictPayload.process_code, pcShadow);
      assert.strictEqual(state.lastPredictPayload.training_run_id, run.trainingRunId);
      assert.strictEqual(res.written, 1);
      assert.strictEqual(countAnalysisResults(), before, '不得写 ml_prediction_results');
      const rows = db.prepare('SELECT purpose, ood_flag, predicted_lower FROM prediction_observations WHERE model_registry_id=?').all(shadowModel.id);
      assert.deepStrictEqual(rows.map(r => r.purpose), ['SHADOW']);
      assert.strictEqual(rows[0].ood_flag, 0);
      assert.strictEqual(obs.coverage(shadowModel.id).total, 0, 'coverage() 缺省口径只数分析台账，影子行不进');
      // 首次预测只增加尝试；尚无独立核验的实绩，不能报成已测覆盖。
      const [attempt] = obs.shadowStats(shadowModel.id, shadowTargets);
      assert.strictEqual(attempt.attempts, 1);
      assert.strictEqual(attempt.observed, 0);
      assert.strictEqual(attempt.failed, 0);
      assert.deepStrictEqual(obs.coverage(shadowModel.id, null, 'SHADOW'), {
        total: 0, with_interval: 0, covered: 0, coverage: null,
      });
      assert.strictEqual(obs.summaryForTask(shadowTasks[0]).observations, 0, '任务级汇总不含影子行');
      const dup = await bridge.predictShadow(shadowModel.id, { task_id: shadowTasks[0], context_json: {} });
      assert.strictEqual(dup.duplicated, 1, '同一 (模型, 任务, 目标) 只留一行');
      // 泄漏扫描：外发 / 离线外发相关表里不得出现影子行的 id 或候选模型
      const shadowId = db.prepare("SELECT id FROM prediction_observations WHERE purpose='SHADOW'").get().id;
      for (const table of ['external_call_audits', 'cdp_export_contexts', 'ml_prediction_results']) {
        const text = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all());
        assert.ok(!text.includes(shadowId), `${table} 不得含影子行 id`);
      }
      const src = fs.readFileSync(path.join(root, 'src', 'services', 'ml-bridge-service.ts'), 'utf8');
      const body = src.slice(src.indexOf('async predictShadow('), src.indexOf('V6.8 D2: production predictions require'));
      assert.ok(body.length > 500 && !/saveMLPrediction|ml_prediction_results/.test(body), 'predictShadow 不得调用 saveMLPrediction / 写 ml_prediction_results');
    });

    await test('#1/#7 predictShadow 拒绝：合成 / 随包 / 来源不明 / 人工训练 / 已批准 / 工艺不符 / 演示任务 / 侧车加载的不是该候选', async () => {
      const refusal = async (modelId, task, expected, label) => {
        let error = null;
        try { await bridge.predictShadow(modelId, { task_id: task, context_json: {} }); } catch (e) { error = e; }
        assert.ok(error && error.errorCode === expected, `${label} → ${error && (error.errorCode || error.message)}`);
      };
      const syn = regEngine(forgeRun(pcShadow, shadowTargets, { origin: 'SYNTHETIC_DEMO' }));
      await refusal(syn.id, shadowTasks[1], 'SHADOW_MODEL_NOT_PRODUCTION_SOURCE', '合成来源');
      const legacy = regEngine(forgeRun(pcShadow, shadowTargets, { origin: 'LEGACY_EXISTING' }));
      await refusal(legacy.id, shadowTasks[1], 'SHADOW_MODEL_NOT_PRODUCTION_SOURCE', '来源不明');
      const marker = regEngine(forgeRun(pcShadow, shadowTargets, { marker: '-synthetic-bundle' }));
      await refusal(marker.id, shadowTasks[1], 'SHADOW_MODEL_NOT_PRODUCTION_SOURCE', '快照带随包 / 合成标记');
      const manual = registry.registerCandidate(forgeRun(pcShadow, shadowTargets, { createdBy: humanAdminId, createdByName: human.name }).runId, human);
      await refusal(manual.id, shadowTasks[1], 'SHADOW_MODEL_NOT_ENGINE_TRAINED', '人工训练');
      await refusal(999999, shadowTasks[1], 'SHADOW_MODEL_NOT_FOUND', '不存在');
      db.prepare("UPDATE ml_model_registry SET status='approved' WHERE id=?").run(shadowModel.id);
      await refusal(shadowModel.id, shadowTasks[1], 'SHADOW_MODEL_STATUS_NOT_ALLOWED', '已批准');
      db.prepare("UPDATE ml_model_registry SET status='candidate' WHERE id=?").run(shadowModel.id);
      const otherPc = mkProcess('shadow_other', [['q', 0.5]]); const otherTasks = mkBatchesAndTasks(otherPc, 1);
      await refusal(shadowModel.id, otherTasks[0], 'SHADOW_TASK_NOT_OBSERVABLE', '任务不属于该模型的工艺');
      db.prepare("UPDATE analysis_tasks SET data_origin='SYNTHETIC_DEMO' WHERE id=?").run(shadowTasks[2]);
      await refusal(shadowModel.id, shadowTasks[2], 'SHADOW_TASK_NOT_OBSERVABLE', '演示来源的任务');
      const shadowRunId = db.prepare('SELECT training_run_id FROM ml_model_registry WHERE id=?').get(shadowModel.id).training_run_id;
      state.unloadable.add(shadowRunId);
      await refusal(shadowModel.id, shadowTasks[3], 'SHADOW_MODEL_NOT_LOADED', '侧车无法加载该候选的版本');
      state.unloadable.delete(shadowRunId);
      state.servedOverride = 'someone-else';
      const servedMismatch = await bridge.predictShadow(shadowModel.id, { task_id: shadowTasks[3], context_json: {} }).then(() => null, e => e);
      assert.ok(servedMismatch && servedMismatch.code === 'ML_LOADED_MODEL_MISMATCH', '侧车回传的服务版本对不上 → 拒绝（不记失败行、不当成该候选的预测）：' + (servedMismatch && servedMismatch.message));
      state.servedOverride = null;
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM prediction_observations WHERE model_registry_id=? AND task_id=?")
        .get(shadowModel.id, shadowTasks[3]).n, 0, '不可加载或错版均不得写入影子台账');
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM prediction_observations WHERE model_registry_id IN (?,?,?,?)").get(syn.id, legacy.id, marker.id, manual.id).n, 0, '被拒的模型不留任何台账行');
    });

    await test('#1 合成来源模型：生产模式下 approve / activate 仍被 A-01③ 挡住（引擎不能绕开）', () => {
      const pc = mkProcess('syn', [['q', 0.5]]);
      const model = regEngine(forgeRun(pc, [`${pc}_q`], { marker: '-synthetic-pack' }));
      const error = caught(() => asEngine(() => { const a = identity.currentDataEngineActor(); registry.validate(model.id, a); registry.approve(model.id, 'x', a); }));
      assert.ok(error && /A-01|测试模型|生产模式/.test(error.message), String(error && error.message));
      assert.notStrictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(model.id).status, 'active');
    });

    // ══ 主流程：新库一轮到影子期，再到自动激活 ═══════════════════════════════
    const PC = mkProcess('main', [['q', 0.5], ['y', 0.8], ['noR', null]]);
    const TARGETS = [`${PC}_q`, `${PC}_y`];
    const mainTasks = mkBatchesAndTasks(PC, 30);
    // 旧的（人工训练的）上岗模型：激活后应被 retired
    const oldRun = forgeRun(PC, TARGETS, { createdBy: humanAdminId, createdByName: human.name });
    const oldModel = registry.registerCandidate(oldRun.runId, human);
    state.pc = PC;
    let firstRun; let candidate;
    await test('主流程 ①–⑤：一轮 → 预注册早于训练收据；缺重复性的目标不进目标集；注册候选；冻结兑现预注册；三条回测验证记录；状态 SHADOW', async () => {
      const outcome = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      firstRun = outcome;
      assert.strictEqual(outcome.reason_code, 'SHADOW_STARTED');
      const commit = state.pairCalls.find(c => c.commit);
      assert.deepStrictEqual(commit.admittedDataOrigins, ['IMPORTED', 'REAL_PRODUCTION'], '#1 只收本厂真实来源（白名单）');
      assert.deepStrictEqual(commit.restrictLabelFields, TARGETS, '#6 缺重复性的 noR 不进训练目标集');
      assert.ok(/R22/.test(commit.trainingApproval.note), 'B 级由系统自动准入并留备注');
      assert.strictEqual(commit.actor.userId, SYS);
      const reg = thresholdRegistry.listRegistrations(PC, CAP);
      assert.strictEqual(reg.length, 1);
      assert.deepStrictEqual(reg[0].config.target_fields, TARGETS);
      assert.ok(!(`${PC}_noR` in reg[0].config.engineering_tolerance_by_target));
      candidate = db.prepare("SELECT r.*, run.created_at AS trained_at FROM ml_model_registry r JOIN model_training_runs run ON run.id=r.training_run_evidence_id WHERE r.process_code=? AND r.status='candidate' AND r.created_by_user_id=900000001").get(PC);
      assert.ok(candidate && candidate.created_by_user_id === SYS);
      assert.ok(Date.parse(reg[0].registered_at) < Date.parse(candidate.trained_at), '#3 预注册早于训练收据');
      const frozen = readinessConfig.activeConfig(candidate.id, CAP);
      assert.deepStrictEqual(frozen.thresholds.target_fields, TARGETS);
      assert.strictEqual(frozen.created_by_name, identity.DATA_ENGINE_DISPLAY_NAME);
      const types = db.prepare('SELECT validation_type, pass, executed_by_user_id, metrics_json FROM model_validation_runs WHERE model_registry_id=? ORDER BY validation_type').all(candidate.id);
      assert.deepStrictEqual(types.map(t => t.validation_type), ['BATCH_HOLDOUT', 'ENGINEERING_TOLERANCE', 'TIME_HOLDOUT']);
      assert.ok(types.every(t => t.pass === 1 && t.executed_by_user_id === SYS && JSON.parse(t.metrics_json).engine_run_id === outcome.run_id));
      assert.strictEqual(mlEngineRunRepository.getState(PC).state, 'SHADOW');
      const run = mlEngineRunRepository.getRun(outcome.run_id);
      assert.strictEqual(run.model_registry_id, candidate.id);
      const eng = db.prepare("SELECT metrics_json FROM model_validation_runs WHERE model_registry_id=? AND validation_type='ENGINEERING_TOLERANCE'").get(candidate.id);
      const engMetrics = JSON.parse(eng.metrics_json);
      assert.strictEqual(engMetrics.error_statistic, 'time_rolling_abs_error_p95');
      assert.deepStrictEqual(Object.keys(engMetrics.abs_error_p95_by_target).sort(), TARGETS);
      assert.ok(!('max_abs_error_by_target' in engMetrics), '不再把 MAE 装进 max_abs_error_by_target');
    });

    await test('影子期未满：观测不足 → 状态 SHADOW 写人话进度，不上岗；不弹窗不进待办', async () => {
      // Isolated negative control: a successful untraced write is not evidence.
      const unknown = obs.backfillActualFromTask({task_id:shadowTasks[0],field_code:shadowTargets[0],actual_value:10.2},'legacy fixture');
      assert.strictEqual(unknown.filled,true);
      assert.strictEqual(obs.get(unknown.observation_id).actual_capture_method,'UNKNOWN');
      assert.strictEqual(obs.shadowStats(shadowModel.id,shadowTargets)[0].observed,0);
      assert.strictEqual(obs.coverage(shadowModel.id,null,'SHADOW').total,0);
      await shadowPhase(candidate.id, PC, mainTasks.slice(0, 5), TARGETS);
      const outcome = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(outcome.reason_code, 'SHADOW_ACCUMULATING');
      assert.ok(/已有 5 条/.test(outcome.reason_text) && /至少 10 条/.test(outcome.reason_text), outcome.reason_text);
      assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(candidate.id).status, 'candidate');
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM task_batch_alignment_reviews WHERE status='PENDING_REVIEW'").get().n, 0);
    });

    await test('#8 全部客观门通过 → 自动激活；旧模型 retired；分析改引用新模型；验证记录挂引擎收据；审计「数据引擎自动」', async () => {
      await shadowPhase(candidate.id, PC, mainTasks.slice(5), TARGETS);
      assert.deepStrictEqual(obs.recentCoverage(candidate.id,10),{n:10,covered:10,coverage:1});
      assert.ok(obs.shadowStats(candidate.id,TARGETS).every(r=>r.observed===30 && r.batches===6));
      db.prepare("UPDATE ml_model_registry SET status='active' WHERE id=?").run(oldModel.id);   // 旧（人工训练的）上岗模型：自动激活时应被 retired
      const outcome = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(outcome.reason_code, 'ACTIVATED', JSON.stringify(outcome));
      assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(candidate.id).status, 'active');
      assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(oldModel.id).status, 'retired');
      const types = db.prepare('SELECT validation_type FROM model_validation_runs WHERE model_registry_id=? ORDER BY validation_type').all(candidate.id).map(r => r.validation_type);
      assert.deepStrictEqual(types, ['BATCH_HOLDOUT', 'ENGINEERING_TOLERANCE', 'OOD', 'SHADOW', 'TIME_HOLDOUT']);
      const q = qualification.latest(candidate.id);
      assert.strictEqual(q.qualification_status, 'QUALIFIED');
      const el = eligibility.resolveActiveQualifiedModel(PC);
      assert.ok(el.eligible && el.model.id === candidate.id, '分析改引用新模型：' + JSON.stringify(el));
      assert.ok(/数据引擎自动/.test(db.prepare("SELECT approval_note FROM ml_model_registry WHERE id=?").get(candidate.id).approval_note));
      assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE action_code='ML_MODEL_ACTIVATED' AND operator_name=?").get(identity.DATA_ENGINE_DISPLAY_NAME));
      assert.strictEqual(mlEngineRunRepository.getState(PC).state, 'QUALIFIED');
    });

    await test('#7 影子期全程：ml_prediction_results 仍为 0 行；影子行从未成为任何分析的输入', () => {
      assert.strictEqual(countAnalysisResults(), 0);
      assert.strictEqual(obs.coverage(candidate.id).total, 0, '激活后分析台账口径仍不含影子行');
      assert.ok(obs.coverage(candidate.id, null, 'SHADOW').total >= 60);
    });

    await test('H10 · 阻断 B 已撤：已有上岗模型时引擎照常训练候选进入影子期，与上岗模型并存；正式分析仍请求上岗版本；每轮结束整理旧版本', async () => {
      const active = eligibility.resolveActiveQualifiedModel(PC).model;
      const commitsBefore = state.pairCalls.filter(c => c.commit).length;
      state.pruneCalls.length = 0;
      const out = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(out.status, 'SUCCEEDED', JSON.stringify(out));
      assert.strictEqual(out.reason_code, 'SHADOW_STARTED', JSON.stringify(out));
      assert.notStrictEqual(out.reason_code, 'ENGINE_RETRAIN_DEFERRED_SINGLE_SLOT');
      assert.strictEqual(state.pairCalls.filter(c => c.commit).length, commitsBefore + 1, '已有上岗模型也提交了训练');
      const newCand = db.prepare("SELECT id, training_run_id FROM ml_model_registry WHERE process_code=? AND status='candidate' ORDER BY id DESC").get(PC);
      assert.ok(newCand && newCand.id !== active.id, '新候选进入影子期');
      assert.strictEqual(mlEngineRunRepository.getState(PC).state, 'SHADOW');
      const el = eligibility.resolveActiveQualifiedModel(PC);
      assert.ok(el.eligible && el.model.id === active.id, '上岗模型仍是原来的那个（候选只是并存）');
      // 正式分析仍请求上岗版本（不是刚训练出来的候选）
      state.shadowTargets = TARGETS;
      await bridge.predictEphemeral({ task_id: mainTasks[0], context_json: { layer: 'raw' } });
      assert.strictEqual(state.lastPredictPayload.training_run_id, active.training_run_id);
      assert.notStrictEqual(state.lastPredictPayload.training_run_id, newCand.training_run_id);
      // 每轮结束整理旧版本：保护集含上岗与影子期候选，保留最近 5 个
      assert.ok(state.pruneCalls.length >= 1, '每轮结束调用清理');
      const prune = state.pruneCalls[state.pruneCalls.length - 1];
      assert.strictEqual(prune.keep_recent, orchestratorModule.ML_VERSION_KEEP_RECENT);
      assert.ok(prune.protected_run_ids.includes(active.training_run_id) && prune.protected_run_ids.includes(newCand.training_run_id), '保护集 = 上岗 + 影子期候选：' + JSON.stringify(prune));
      // 夹具复位：退役这个额外候选，后续用例按原先的「无影子期候选」前提继续
      db.prepare("UPDATE ml_model_registry SET status='retired' WHERE id=?").run(newCand.id);
    });

    await test('阻断 A（H10 版）：生产模式预测请求上岗版本并核对侧车可加载、回传身份一致；版本不可加载 / 身份对不上 / 取不到状态 / 旧侧车不回传 → ML_LOADED_MODEL_MISMATCH', async () => {
      const active = eligibility.resolveActiveQualifiedModel(PC).model;
      const ctx = { task_id: mainTasks[0], context_json: { layer: 'raw' } };
      state.shadowTargets = TARGETS;
      const attempt = async (call) => { try { await call(); return null; } catch (e) { return e; } };
      const both = [() => bridge.predictEphemeral(ctx), () => bridge.predict(ctx)];
      assert.strictEqual(await attempt(() => bridge.predictEphemeral(ctx)), null, '可加载且回传一致 → 放行');
      assert.strictEqual(state.lastPredictPayload.training_run_id, active.training_run_id, '请求的是上岗版本');
      // 人工归档训练了新模型但没上岗：H10 起不再把上岗模型的权重顶掉——仍请求上岗版本、照常放行
      const manual = forgeRun(PC, TARGETS, { createdBy: humanAdminId, createdByName: human.name });
      registry.registerCandidate(manual.runId, human);
      assert.strictEqual(await attempt(() => bridge.predictEphemeral(ctx)), null, '人工训练了别的版本不影响上岗版本的预测');
      assert.strictEqual(state.lastPredictPayload.training_run_id, active.training_run_id);
      const expectMismatch = async (label) => {
        for (const call of both) {
          const error = await attempt(call);
          assert.ok(error && error.code === 'ML_LOADED_MODEL_MISMATCH' && /侧车(无法加载已上岗版本|返回的预测不是已上岗版本)/.test(error.message), label + '：' + String(error && error.message));
        }
      };
      state.unloadable.add(active.training_run_id); await expectMismatch('上岗版本在侧车不可加载（不存在 / 工件被篡改）'); state.unloadable.clear();
      state.servedOverride = manual.trainingRunId; await expectMismatch('侧车服务的是别的版本（回传身份对不上）'); state.servedOverride = null;
      state.omitServed = true; await expectMismatch('旧侧车忽略版本参数、不回传服务版本'); state.omitServed = false;
      state.statusDown = true; await expectMismatch('取不到侧车的版本状态'); state.statusDown = false;
      assert.strictEqual(await attempt(() => bridge.predictEphemeral(ctx)), null, '复位后恢复放行');
      const ext = fs.readFileSync(path.join(root, 'src', 'services', 'external-model-call-service.ts'), 'utf8');
      assert.ok(/isMlLoadedModelMismatch\(mlErr\)[\s\S]{0,200}ML_LOADED_MODEL_MISMATCH[\s\S]{0,300}mlStatus: 'not_used'/.test(ext), '分析链把它按「未使用 ML」降级（R17 披露），不抛成报错');
      assert.strictEqual(countAnalysisResults(), 0, '被拒的预测不得写 ml_prediction_results');
    });

    await test('回填分层：同一任务同一字段的分析行与影子行各自回填、互不串（各按自己的预测算误差）', async () => {
      const target = TARGETS[0];
      const active = eligibility.resolveActiveQualifiedModel(PC).model;
      const previous = db.prepare("SELECT * FROM prediction_observations WHERE task_id=? AND target_field_code=? AND purpose='SHADOW'").get(mainTasks[1],target);
      assert.strictEqual(previous.actual_value,10.2,'前置：原影子行已在影子期回填过');
      // A fresh task avoids overwriting the earlier measured cell. Manual
      // predictions stay open and must not absorb either of the two captures.
      const t = Number(db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,creator_name,target_summary,process_code,production_batch_id,data_origin)
        VALUES ('AT-S3C-DUAL','dual','current_optimization','S3c','dual',?,?,'IMPORTED')`).run(PC,PC+'-b1').lastInsertRowid);
      const manual = obs.recordPrediction({model_registry_id:active.id,task_id:t,target_field_code:target,predicted_value:1},'gate');
      analysis(active.id,t,target,5,4,6);
      const otherRun = forgeRun(PC,TARGETS); const otherModel = regEngine(otherRun);
      state.loadedTrainingRun = otherRun.trainingRunId;
      try {
        await bridge.predictShadow(otherModel.id,{task_id:t,context_json:{}});
        const lineage = reviewedMeasurement(db,obs,t,target,7,await afterForecast());
        const rows = db.prepare(`SELECT purpose,model_registry_id,predicted_value,actual_value,error_value,actual_lineage_id
          FROM prediction_observations WHERE task_id=? AND target_field_code=? AND actual_value=7`).all(t,target);
        assert.strictEqual(rows.length,2);
        const byPurpose = Object.fromEntries(rows.map(r => [r.purpose,r]));
        assert.ok(byPurpose.ANALYSIS && byPurpose.SHADOW, '两种用途各回填一条：' + JSON.stringify(rows));
        assert.strictEqual(byPurpose.ANALYSIS.model_registry_id,active.id);
        assert.strictEqual(byPurpose.SHADOW.model_registry_id,otherModel.id);
        assert.ok(rows.every(r => r.actual_lineage_id===lineage));
        assert.strictEqual(byPurpose.ANALYSIS.error_value, 2, '分析行按它自己的预测 5 算误差');
        assert.strictEqual(byPurpose.SHADOW.error_value, -3, '影子行按它自己的预测 10 算误差');
        assert.strictEqual(obs.get(manual.id).actual_value,null);
        assert.deepStrictEqual(db.prepare('SELECT * FROM prediction_observations WHERE id=?').get(previous.id),previous);
      } finally {
        db.prepare("UPDATE ml_model_registry SET status='retired' WHERE id=?").run(otherModel.id);
      }
    });

    await test('#5 已上岗模型 OOD 仍触发 A-01 L1：L1 禁令函数照旧、分析链的 L1 分支原样保留', () => {
      assert.strictEqual(runtime.isFormalRecommendationAllowed(['OUT_OF_DOMAIN']), false, '生产模式下 OUT_OF_DOMAIN 仍禁止正式建议');
      const src = fs.readFileSync(path.join(root, 'src', 'services', 'external-model-call-service.ts'), 'utf8');
      assert.ok(/classified\.outOfDomain && !isFormalRecommendationAllowed\(\['OUT_OF_DOMAIN'\]\)/.test(src), '分析链的 L1 分支必须仍在');
      assert.ok(/PRODUCTION_OOD_RECOMMENDATION_BLOCKED/.test(src));
      const orch = fs.readFileSync(path.join(root, 'src', 'services', 'ml-engine-orchestrator.ts'), 'utf8');
      assert.ok(!/isFormalRecommendationAllowed|OUT_OF_DOMAIN/.test(orch.replace(/\/\*[\s\S]*?\*\//g, '')), '编排器不碰 L1 禁令');
    });

    await test('#8 自动退回（契约漂移）：RV4 漂移告警出现 → 系统身份 retire，分析回到「无已上岗模型」，管理员告警审计', async () => {
      db.prepare("INSERT INTO audit_logs(action_code,action_target_type,action_target_id,operator_name,detail_json) VALUES ('ML_FEATURE_SCHEMA_DRIFT_ALERT','analysis_task',1,'gate',?)")
        .run(JSON.stringify({ model_registry_id: candidate.id, reason_code: 'ML_FEATURE_SCHEMA_DRIFT' }));
      const outcome = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(outcome.reason_code, 'ML_FEATURE_SCHEMA_DRIFT', JSON.stringify(outcome));
      assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(candidate.id).status, 'retired');
      assert.strictEqual(eligibility.resolveActiveQualifiedModel(PC).eligible, false);
      assert.strictEqual(eligibility.resolveActiveQualifiedModel(PC).reasonCode, 'ML_NO_QUALIFIED_MODEL');
      assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE action_code='ML_ENGINE_AUTO_RETIRED_ALERT'").get(), '管理员告警审计');
      assert.strictEqual(mlEngineRunRepository.getState(PC).state, 'RETIRED');
      // 退回之后没有上岗模型 → 才重新训练
      const commitsBefore = state.pairCalls.filter(c => c.commit).length;
      state.loadedTrainingRun = null;
      const next = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(next.status, 'SUCCEEDED', JSON.stringify(next));
      assert.strictEqual(state.pairCalls.filter(c => c.commit).length, commitsBefore + 1, '退回后无上岗模型才重新训练');
    });

    await test('#8 自动退回（覆盖率）：最近 10 条观测区间覆盖率 < 冻结门槛 → 退回；不足 10 条 / 达标 → 不退回', async () => {
      const pc = mkProcess('cov', [['q', 0.5]]); const tasks = mkBatchesAndTasks(pc, 10);
      const t = `${pc}_q`; state.pc = pc;
      const run = forgeRun(pc, [t], { createdBy: humanAdminId, createdByName: human.name });
      const model = registry.registerCandidate(run.runId, human);
      const cfg = thresholdRegistry; void cfg;
      readinessConfig.freeze(model.id, { reason: '门：覆盖率退回', min_effective_samples: 30, min_independent_batches: 6, min_time_span_days: 30, min_raw_material_domains: 2, min_operating_domains: 2,
        min_verified_labels_per_target: 30, max_ood_rate: 0.1, min_interval_coverage: 0.75, target_fields: [t], engineering_tolerance_by_target: { [t]: 0.5 } }, human, CAP);
      db.prepare("UPDATE ml_model_registry SET status='active' WHERE id=?").run(model.id);
      // Manual notes cannot force retirement, even when every interval misses.
      for (const task of tasks) {
        const manual = obs.recordPrediction({model_registry_id:model.id,task_id:task,target_field_code:t,
          predicted_value:10,predicted_lower:9,predicted_upper:11},'gate');
        obs.recordActual(manual.id,{actual_value:50},'gate');
      }
      assert.deepStrictEqual(obs.recentCoverage(model.id,10),{n:0,covered:0,coverage:null});
      for (const task of tasks) analysis(model.id,task,t,10,9,11);
      const sampled = await afterForecast();
      for (const id of tasks.slice(0,9)) reviewedMeasurement(db,obs,id,t,50,sampled);
      await afterForecast();
      assert.deepStrictEqual(obs.recentCoverage(model.id,10),{n:9,covered:0,coverage:null});
      let outcome = await orchestrator.runOnce(pc, 'gate');
      assert.notStrictEqual(outcome.reason_code, 'COVERAGE_BELOW_THRESHOLD', '不足 10 条证据不退回');
      assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(model.id).status, 'active');
      reviewedMeasurement(db,obs,tasks[9],t,50,await afterForecast());
      await afterForecast();
      assert.deepStrictEqual(obs.recentCoverage(model.id,10),{n:10,covered:0,coverage:0});
      outcome = await orchestrator.runOnce(pc, 'gate');
      assert.strictEqual(outcome.reason_code, 'COVERAGE_BELOW_THRESHOLD', JSON.stringify(outcome));
      assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(model.id).status, 'retired');
    });

    // ══ #2 时间切分输给朴素基准不能上岗 ═════════════════════════════════════
    await test('#2 随机 k 折很好（R²=0.99）但时间切分输给「上一值」朴素基准 → 回测验证记录不通过、资格不是 QUALIFIED、不上岗', async () => {
      const pc = mkProcess('naive', [['q', 0.5]]); const tasks = mkBatchesAndTasks(pc, 30);
      state.pc = pc; state.quality = 'randomkfold'; state.loadedTrainingRun = null;
      let outcome = await orchestrator.runOnce(pc, 'gate');
      assert.strictEqual(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      const model = db.prepare("SELECT * FROM ml_model_registry WHERE process_code=? AND status='candidate'").get(pc);
      const time = db.prepare("SELECT pass FROM model_validation_runs WHERE model_registry_id=? AND validation_type='TIME_HOLDOUT'").get(model.id);
      assert.strictEqual(time.pass, 0, '时间切分没赢朴素基准 → 回测记录不通过');
      await shadowPhase(model.id, pc, tasks, [`${pc}_q`]);
      outcome = await orchestrator.runOnce(pc, 'gate');
      assert.strictEqual(outcome.reason_code, 'QUALIFICATION_NOT_MET', JSON.stringify(outcome));
      assert.ok(/TIME_HOLDOUT|上一实测值基准/.test(outcome.reason_text), outcome.reason_text);
      assert.notStrictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(model.id).status, 'active');
      state.quality = 'good';
    });

    // ══ #6 缺重复性 ═══════════════════════════════════════════════════════
    await test('#6 全部目标缺重复性 → FAILED（人话 + 还差什么），不预注册、不训练、不注册', async () => {
      const pc = mkProcess('nor', [['a', null], ['b', null]]); state.pc = pc;
      const before = state.pairCalls.length;
      const outcome = await orchestrator.runOnce(pc, 'gate');
      assert.strictEqual(outcome.status, 'FAILED');
      assert.strictEqual(outcome.reason_code, 'ML_ENGINE_NO_REPEATABILITY');
      assert.ok(/重复性/.test(outcome.reason_text) && outcome.reason_text.includes(`${pc}_a`));
      assert.strictEqual(state.pairCalls.length, before, '没有目标就不进样本与训练');
      assert.strictEqual(thresholdRegistry.listRegistrations(pc, CAP).length, 0);
      assert.strictEqual(mlEngineRunRepository.getState(pc).state, 'FAILED');
    });

    // ══ #3 预注册晚于训练收据 ═════════════════════════════════════════════
    await test('#3 预注册晚于训练收据 → 系统路径 freeze 拒（回归）', () => {
      const pc = mkProcess('late', [['q', 0.5]]);
      const run = forgeRun(pc, [`${pc}_q`], { createdAtOverride: '2020-01-01T00:00:00.000Z' });
      const model = regEngine(run);
      sleepSync(5);
      const reg = asEngine(() => thresholdRegistry.register(pc, CAP, [`${pc}_q`])).registration;
      const error = caught(() => asEngine(() => readinessConfig.freeze(model.id, { reason: 'late', ...reg.config }, identity.currentDataEngineActor(), CAP)));
      assert.strictEqual(codeOf(error), 'ML_THRESHOLD_PREREGISTRATION_LATE', String(error && error.message));
    });
    function sleepSync(ms) { const end = Date.now() + ms; while (Date.now() < end) { /* 忙等 */ } }

    // ══ #4 非编排器构造系统身份 ═══════════════════════════════════════════
    await test('#4 非编排器构造系统身份 → 注册 / 验证记录 / 评估 / 退回 / 冻结 全拒（回归）', () => {
      const forged = { userId: SYS, name: '伪造', role: 'admin' };
      const pc = mkProcess('forge', [['q', 0.5]]);
      const model = registry.registerCandidate(forgeRun(pc, [`${pc}_q`], { createdBy: humanAdminId, createdByName: human.name }).runId, human);
      const activeRow = forgeRun(pc, [`${pc}_q`], { createdBy: humanAdminId, createdByName: human.name }); const activeModel = registry.registerCandidate(activeRow.runId, human); db.prepare("UPDATE ml_model_registry SET status='active' WHERE id=?").run(activeModel.id);
      for (const [label, fn] of [
        ['validate', () => registry.validate(model.id, forged)],
        ['retire', () => registry.retire(activeModel.id, 'x', forged)],
        ['freeze', () => readinessConfig.freeze(model.id, { reason: 'x' }, forged, CAP)],
        ['assess', () => qualification.assess(model.id, { actor_name: '伪', actor_user_id: SYS, actor_role: 'admin', data_gate: { evidence_reference: 'x' } })],
      ]) assert.strictEqual(codeOf(caught(fn)), 'GOV_SYSTEM_ACTOR_FORBIDDEN', label);
      assert.strictEqual(codeOf(caught(() => asEngine(() => governance.assertAccess(identity.currentDataEngineActor(), { action: 'DELETE', resource_type: 'MODEL_VALIDATION', resource_id: '1', scope: {} })))), 'GOV_ACTION_NOT_ALLOWED');
    });

    // ══ ALS 泄漏 ═══════════════════════════════════════════════════════════
    await test('ALS：上下文内注册的 setInterval / EventEmitter 监听器 / 懒单例，回调里凭据无效（治理层拒绝）', async () => {
      const { EventEmitter } = require('events');
      const emitter = new EventEmitter(); const seen = { timer: [], listener: [], lazy: [] };
      let lazy = null;
      const getLazy = () => lazy || (lazy = { fire: () => seen.lazy.push(identity.isDataEngineContextActive()) });
      let interval;
      asEngine(() => {
        assert.strictEqual(identity.isDataEngineContextActive(), true);
        interval = setInterval(() => seen.timer.push(identity.isDataEngineContextActive()), 5);
        emitter.on('tick', () => seen.listener.push(identity.isDataEngineContextActive()));
        getLazy();
      });
      await sleep(40); clearInterval(interval);
      emitter.emit('tick'); getLazy().fire();
      assert.ok(seen.timer.length >= 2 && seen.timer.every(v => v === false), 'setInterval 回调里凭据必须已吊销：' + seen.timer);
      assert.deepStrictEqual(seen.listener, [false]);
      assert.deepStrictEqual(seen.lazy, [false]);
      // 治理层视角：同样的回调里拿到的系统身份被拒
      const actor = asEngine(() => identity.currentDataEngineActor());
      const model = db.prepare('SELECT id, process_code FROM ml_model_registry LIMIT 1').get();
      assert.strictEqual(codeOf(caught(() => governance.assertAccess(actor, { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(model.id), scope: { process_code: model.process_code } }))), 'GOV_SYSTEM_ACTOR_FORBIDDEN');
    });

    await test('ALS：编排器在仍处于有效期的上下文内被 nudge，排队回调也不继承凭据（storage.exit）', async () => {
      const seen = [];
      const original = orchestrator.runOnce;
      orchestrator.runOnce = async () => { seen.push(identity.isDataEngineContextActive()); return { status: 'SKIPPED' }; };
      try {
        await identity.runAsDataEngine(async () => {
          assert.strictEqual(orchestrator.nudge(PC, 'als'), true);
          await sleep(60);                       // 凭据此刻仍有效，排队的定时器在这段时间内触发
          assert.strictEqual(identity.isDataEngineContextActive(), true);
        });
      } finally { orchestrator.runOnce = original; }
      assert.deepStrictEqual(seen, [false], 'nudge 排队的回调必须在上下文外运行');
    });

    await test('ALS 静态：编排器里 runAsDataEngine 只出现在同步治理段，不 await、不建定时器 / 监听器', () => {
      const src = fs.readFileSync(path.join(root, 'src', 'services', 'ml-engine-orchestrator.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      const calls = [...src.matchAll(/runAsDataEngine\(/g)].length;
      assert.strictEqual(calls, 1, '只有 asEngine 这一个封装调用点');
      const wrap = src.slice(src.indexOf('function asEngine'), src.indexOf('const sysActor'));
      assert.ok(!/await|setTimeout|setInterval|\.on\(/.test(wrap));
      assert.ok(!/asEngine\(async/.test(src), '不得把异步函数包进凭据');
      for (const m of src.matchAll(/asEngine\(([\s\S]*?)\);\n/g)) assert.ok(!/await /.test(m[1]), 'asEngine 段内不得 await：' + m[1].slice(0, 80));
      assert.ok(/runOutsideDataEngineContext/.test(src));
    });

    // ══ #9 / #10 ═══════════════════════════════════════════════════════════
    await test('#9 沙盘 / 冒烟 / 非生产 / 受控档 → 不启动；bootstrap 用同一判定；退出时停止', async () => {
      const d = orchestratorModule.engineStartDecision;
      const ok = { productionMode: true, sandbox: false, smoke: false, securityProfile: 'single_user' };
      assert.strictEqual(d(ok).start, true);
      assert.strictEqual(d({ ...ok, sandbox: true }).start, false);
      assert.strictEqual(d({ ...ok, smoke: true }).start, false);
      assert.strictEqual(d({ ...ok, productionMode: false }).start, false);
      assert.strictEqual(d({ ...ok, securityProfile: 'controlled' }).start, false);
      const boot = fs.readFileSync(path.join(root, 'src', 'main', 'bootstrap.ts'), 'utf8');
      assert.ok(/engineStartDecision\(\{[\s\S]*?isSandboxActive\(\)[\s\S]*?GZT_SMOKE[\s\S]*?\}\);\s*\r?\n\s*if \(decision\.start\) mlEngineOrchestrator\.start\(\)/.test(boot), 'bootstrap 必须按判定启动');
      assert.ok(/export function stopMlService\(\): void \{\s*\r?\n[^\n]*\r?\n\s*try \{ mlEngineOrchestrator\.stop\(\)/.test(boot), '退出时停止并标 INTERRUPTED');
      // 运行时：DEVELOPMENT 模式 → nudge 不排队、runOnce 直接 SKIPPED、不留运行行
      const rowsBefore = db.prepare('SELECT COUNT(*) AS n FROM ml_engine_runs').get().n;
      runtime.switchMode('DEVELOPMENT', { name: 'gate' });
      try {
        assert.strictEqual(orchestrator.nudge(PC, 'dev'), false);
        const out = await orchestrator.runOnce(PC, 'dev');
        assert.strictEqual(out.status, 'SKIPPED');
      } finally { runtime.switchMode('PRODUCTION', { name: 'gate' }); }
      capabilities.bindSecurityProfileResolver(() => 'controlled');
      try { assert.strictEqual(orchestrator.nudge(PC, 'controlled'), false); assert.strictEqual((await orchestrator.runOnce(PC, 'c')).status, 'SKIPPED'); }
      finally { capabilities.bindSecurityProfileResolver(() => 'single_user'); }
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_engine_runs').get().n, rowsBefore, '不启动就不留任何运行行');
    });

    await test('触发点：historian:importFile / LIMS 导入 / 反馈保存成功后 nudge（只排队）', () => {
      const read = (...p) => fs.readFileSync(path.join(root, 'src', ...p), 'utf8');
      assert.ok(/mlEngineOrchestrator\.nudge\(opts\.processCode \|\| '', 'historian_import'\)/.test(read('main', 'ipc', 'historian.ts')));
      assert.ok(/mlEngineOrchestrator\.nudge\(parsed\.data\.process_code, 'lims_import'\)/.test(read('main', 'ipc', 'lims-import.ts')));
      assert.ok(/mlEngineOrchestrator\.nudge\(row\.process_code, 'feedback_saved'\)/.test(read('main', 'ipc', 'rule.ts')));
      assert.ok(/queueShadowObservation\(taskId, _taskProcCode/.test(read('services', 'external-model-call-service.ts')));
      assert.ok(!/model-queue/.test(read('services', 'ml-engine-orchestrator.ts').replace(/\/\*[\s\S]*?\*\//g, '')), '训练在侧车里跑，不占用大模型调用队列');
    });

    await test('#10 同工艺并发触发 → 只跑一次（进程内单飞 + 合并补跑）；库里已有 RUNNING 行时第二次被唯一索引挡下', async () => {
      const pc = mkProcess('flight', [['q', 0.5]]); state.pc = pc; state.slow = 80; state.pairs = 5;   // 5 < 30 → ACCUMULATING 结束，不进训练
      const before = db.prepare('SELECT COUNT(*) AS n FROM ml_engine_runs WHERE process_code=?').get(pc).n;
      const [a, b, c] = await Promise.all([orchestrator.runOnce(pc, 't1'), orchestrator.runOnce(pc, 't2'), orchestrator.runOnce(pc, 't3')]);
      const kinds = [a, b, c].map(x => x.status).sort();
      assert.deepStrictEqual(kinds, ['COALESCED', 'COALESCED', 'SUCCEEDED']);
      await sleep(300);                          // 合并的触发会补跑一轮（总共 ≤ 2 行，且从不并发）
      const after = db.prepare('SELECT COUNT(*) AS n FROM ml_engine_runs WHERE process_code=?').get(pc).n;
      assert.ok(after - before >= 1 && after - before <= 2, `运行行数 ${after - before}`);
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_engine_runs WHERE process_code=? AND status='RUNNING'").get(pc).n, 0);
      state.slow = 0; state.pairs = 40;
      mlEngineRunRepository.startRun({ process_code: pc, trigger_source: 'manual', stage: 'COLD_START' });
      const busy = await orchestrator.runOnce(pc, 'again');
      assert.strictEqual(busy.status, 'COALESCED');
      assert.strictEqual(busy.reason_code, 'ML_ENGINE_RUN_BUSY');
      mlEngineRunRepository.markInterruptedRunning();
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_engine_runs WHERE process_code=? AND status='INTERRUPTED'").get(pc).n, 1, '启动时遗留 RUNNING 标 INTERRUPTED');
    });

    await test('阻断 C：工程精度门用时间滚动绝对误差 P95——P95 超容差（MAE 仍小）→ 不通过；P95 缺失 → 部分缺失记 pass=0 并明示、全缺 fail-closed', async () => {
      // MAE=0.3 < r=0.5，但 P95=0.9 > r：拿 MAE 比会放行，拿 P95 比必须不通过
      const pc = mkProcess('p95', [['q', 0.5], ['y', 0.8]]); state.pc = pc; state.p95 = { [pc + '_q']: 0.9 };
      let out = await orchestrator.runOnce(pc, 'gate');
      assert.strictEqual(out.status, 'SUCCEEDED', JSON.stringify(out));
      let model = db.prepare("SELECT id FROM ml_model_registry WHERE process_code=? AND status='candidate'").get(pc);
      let rec = db.prepare("SELECT pass, metrics_json FROM model_validation_runs WHERE model_registry_id=? AND validation_type='ENGINEERING_TOLERANCE'").get(model.id);
      assert.strictEqual(rec.pass, 0, 'P95 超出重复性 r → 工程精度门不通过');
      assert.strictEqual(JSON.parse(rec.metrics_json).abs_error_p95_by_target[pc + '_q'], 0.9);
      // 部分缺失：y 没有 P95
      const pc2 = mkProcess('p95b', [['q', 0.5], ['y', 0.8]]); state.pc = pc2; state.p95 = { [pc2 + '_y']: 0.2 };
      const origForge = forgeRun;
      state.p95 = { [pc2 + '_y']: 0.2, [pc2 + '_q']: undefined };
      const run2 = await (async () => {
        // 让 q 的 P95 缺失：用 'none' 语义逐目标——这里直接把收据里的 q.abs_error_p95 置空
        const o = hist.pairLabelsWithFeatures; hist.pairLabelsWithFeatures = async (opts) => {
          const res = await o(opts);
          if (opts.commit) {
            const row = db.prepare('SELECT training_metrics_json FROM model_training_runs WHERE id=?').get(res.training_runs[0].run_db_id);
            const m = JSON.parse(row.training_metrics_json); m.status[pc2 + '_q'].abs_error_p95 = null;
            db.prepare('UPDATE model_training_runs SET training_metrics_json=? WHERE id=?').run(JSON.stringify(m), res.training_runs[0].run_db_id);
            // 指标改写后哈希不影响注册（证据哈希在注册时现算）
          }
          return res;
        };
        try { return await orchestrator.runOnce(pc2, 'gate'); } finally { hist.pairLabelsWithFeatures = o; }
      })();
      assert.strictEqual(run2.status, 'SUCCEEDED', JSON.stringify(run2));
      model = db.prepare("SELECT id FROM ml_model_registry WHERE process_code=? AND status='candidate'").get(pc2);
      rec = db.prepare("SELECT pass, metrics_json FROM model_validation_runs WHERE model_registry_id=? AND validation_type='ENGINEERING_TOLERANCE'").get(model.id);
      const metrics = JSON.parse(rec.metrics_json);
      assert.strictEqual(rec.pass, 0, '有目标缺 P95 → 该记录 pass=0（绝不用 MAE 顶替）');
      assert.deepStrictEqual(metrics.p95_missing_targets, [pc2 + '_q']);
      assert.ok(/缺时间滚动绝对误差 P95/.test(metrics.reason));
      // 全缺：fail-closed
      const pc3 = mkProcess('p95c', [['q', 0.5]]); state.pc = pc3; state.p95 = 'none';
      out = await orchestrator.runOnce(pc3, 'gate');
      assert.strictEqual(out.status, 'FAILED');
      assert.strictEqual(out.reason_code, 'ML_ENGINE_ABS_ERROR_P95_MISSING');
      state.p95 = null; void origForge;
      // 服务端形状：接受 abs_error_p95_by_target，仍兼容旧 max_abs_error_by_target
      const cc = require(dist('services', 'champion-challenger-service')).championChallengerService;
      assert.doesNotThrow(() => cc.assertMetricsShape('ENGINEERING_TOLERANCE', { abs_error_p95_by_target: { a: 0.1 } }));
      assert.doesNotThrow(() => cc.assertMetricsShape('ENGINEERING_TOLERANCE', { max_abs_error_by_target: { a: 0.1 } }));
      assert.throws(() => cc.assertMetricsShape('ENGINEERING_TOLERANCE', { abs_error_p95_by_target: { a: -1 } }), /非负/);
    });

    await test('阻断 D：训练步全局串行——两个工艺同时触发，训练提交不重叠', async () => {
      const a = mkProcess('serialA', [['q', 0.5]]); const b = mkProcess('serialB', [['q', 0.5]]);
      state.trainHold = 120; state.trainMaxOverlap = 0; state.trainInFlight = 0; state.p95 = null;
      const before = state.pairCalls.filter(c => c.commit).length;
      const [ra, rb] = await Promise.all([orchestrator.runOnce(a, 'gate'), orchestrator.runOnce(b, 'gate')]);
      state.trainHold = 0;
      assert.strictEqual(ra.status, 'SUCCEEDED', JSON.stringify(ra)); assert.strictEqual(rb.status, 'SUCCEEDED', JSON.stringify(rb));
      assert.strictEqual(state.pairCalls.filter(c => c.commit).length - before, 2, '两个工艺各训练一次');
      assert.strictEqual(state.trainMaxOverlap, 1, '训练调用不得重叠（全局串行）：最大并发 ' + state.trainMaxOverlap);
      // 一个失败不挡住后面的
      const original = hist.pairLabelsWithFeatures; let n = 0;
      hist.pairLabelsWithFeatures = async (opts) => { if (opts.commit && ++n === 1) throw new Error('第一个训练故意失败'); return original(opts); };
      try {
        const c = mkProcess('serialC', [['q', 0.5]]); const d = mkProcess('serialD', [['q', 0.5]]);
        const [rc, rd] = await Promise.all([orchestrator.runOnce(c, 'gate'), orchestrator.runOnce(d, 'gate')]);
        assert.deepStrictEqual([rc.status, rd.status].sort(), ['FAILED', 'SUCCEEDED']);
      } finally { hist.pairLabelsWithFeatures = original; }
    });

    await test('B 级自动准入（真实 confirmWindows）：系统自动准入写审计、备注「R22 系统自动准入（B 级）」；不带准入则照旧被拦；C 级仍被拒', async () => {
      const pc = mkProcess('bgrade', [['q', 0.5]]);
      const feature = pc+'_x', label = pc+'_q';
      field(feature,'B input','process',pc,null);
      const mkWindow = (code, grade, labelled=true) => {
        const stamp = new Date().toISOString();
        const values = { [feature]: {mean:1,std:0.1,slope:0,n:30} };
        // H1 assesses receipt × field; an unlabeled window never reaches R22.
        const sha = crypto.createHash('sha256').update(JSON.stringify({code,values,labels:labelled?{[label]:10}:{}})).digest('hex');
        const receipt = Number(db.prepare(`INSERT INTO historian_import_batches
          (file_name,file_sha256,row_count,imported_by,imported_at) VALUES (?,?,30,'S3c',?)`)
          .run(code+'.csv',sha,stamp).lastInsertRowid);
        for (const key of labelled?[feature,label]:[feature]) {
          db.prepare(`INSERT INTO data_quality_assessments
            (id,entity_type,entity_id,grade,overall_score,gate_status,rule_version,assessed_at,assessed_by)
            VALUES (?,'import_receipt_field',?,?,0.9,?,'H1-v1',?,'S3c')`)
            .run('s3c-qa-'+code+'-'+key,receipt+'#'+key,grade,grade==='B'?'WARN':'RESTRICTED',stamp);
        }
        const id = Number(db.prepare(`INSERT INTO steady_state_windows
          (batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES (?,?,?,?,'candidate',?,'IMPORTED')`)
          .run(receipt,'2026-03-01T01:00:00.000Z','2026-03-01T02:00:00.000Z',JSON.stringify(values),pc).lastInsertRowid);
        return {id,receipt,labels:labelled?{[id]:{[label]:10}}:{}};
      };
      const stubs = { trainFromSamples: bridge.trainFromSamples, awaitTrainingOutcome: bridge.awaitTrainingOutcome,
        getTrainStatus: bridge.getTrainStatus, callMLService: bridge.callMLService, trainingVersionFor: bridge.trainingVersionFor };
      let published=0, submitted=0;
      bridge.callMLService = async (route,payload) => {
        assert.strictEqual(route,'/set_schema');
        assert.strictEqual(payload.process_code,pc);
        assert.ok(payload.feature_cols.includes(feature));
        assert.deepStrictEqual(payload.label_cols,[label]);
        published++;
        return {ok:true,process_code:pc,config_revision:payload.config_revision};
      };
      bridge.trainFromSamples = async (samples,processCode) => {
        assert.strictEqual(processCode,pc);
        assert.strictEqual(samples.length,1);
        assert.strictEqual(samples[0][label],10);
        submitted++;
        return {ok:true,added:samples.length,total:samples.length};
      };
      bridge.awaitTrainingOutcome = async () => ({ trained: false, timedOut: false, status: 'idle', message: '样本不足', metrics: {}, modelLoaded: false, sampleCount: 1 });
      bridge.getTrainStatus = async () => ({ status: 'idle', service_state: 'ready' });
      bridge.trainingVersionFor = async () => null;
      const approval = { approvedBy: identity.DATA_ENGINE_DISPLAY_NAME, note: 'R22 系统自动准入（B 级）' };
      const extra = { operatorName: identity.DATA_ENGINE_DISPLAY_NAME, operatorUserId: SYS };
      const status = win => db.prepare('SELECT status FROM steady_state_windows WHERE window_id=?').get(win.id).status;
      const auditCount = () => db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='TRAINING_ADMISSION_APPROVED'").get().n;
      const runs = () => db.prepare('SELECT candidate_id,status FROM model_training_runs WHERE process_code=?').all(pc);
      const confirm = (win,withApproval=false) => hist.confirmWindows([win.id],'ml_pool',
        {...extra,labels:win.labels,...(withApproval?{trainingApproval:approval}:{})});
      try {
        const auditBefore = auditCount();
        const plain = mkWindow('s3c_b_plain','B',false);
        const held = await confirm(plain);
        assert.strictEqual(held.confirmed,1);
        assert.strictEqual(held.mlTotal,0);
        assert.match(held.warning,/没有产品质量标签/);
        assert.strictEqual(status(plain),'confirmed');
        assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM model_training_candidates WHERE process_code=?').get(pc).n,0);
        assert.deepStrictEqual([published,submitted,auditCount()],[0,0,auditBefore]);
        const b1 = mkWindow('s3c_b_one','B');
        let blocked = null;
        try { await confirm(b1); } catch (e) { blocked = e; }
        assert.ok(blocked && blocked.code === 'TRAINING_ADMISSION_BLOCKED' && blocked.decision === 'PENDING_APPROVAL', '不带准入 → B 级照旧被拦：' + (blocked && blocked.message));
        assert.strictEqual(status(b1),'candidate');
        assert.deepStrictEqual(db.prepare('SELECT status,reviewed_by,reviewed_at FROM model_training_candidates WHERE id=?').get(blocked.candidateId),
          {status:'ready',reviewed_by:null,reviewed_at:null});
        assert.deepStrictEqual(runs(),[]);
        assert.deepStrictEqual([published,submitted,auditCount()],[0,0,auditBefore]);
        const ok = await confirm(b1,true);
        assert.strictEqual(ok.confirmed,1);
        assert.strictEqual(status(b1),'confirmed');
        assert.strictEqual(ok.mlTotal,1);
        assert.deepStrictEqual([published,submitted],[1,1]);
        // Pool admission is not validation, training success or activation.
        assert.deepStrictEqual(runs(),[{candidate_id:blocked.candidateId,status:'failed'}]);
        const audits = db.prepare("SELECT operator_name,action_target_id,detail_json FROM audit_logs WHERE action_code='TRAINING_ADMISSION_APPROVED' ORDER BY id DESC").all();
        assert.strictEqual(audits.length,auditBefore+1,'B 级自动准入必须写审计');
        assert.strictEqual(audits[0].operator_name,identity.DATA_ENGINE_DISPLAY_NAME);
        assert.strictEqual(Number(audits[0].action_target_id),blocked.candidateId);
        const detail = JSON.parse(audits[0].detail_json);
        assert.strictEqual(detail.note,'R22 系统自动准入（B 级）');
        assert.strictEqual(detail.grade,'B');
        assert.strictEqual(detail.decision,'ALLOWED');
        assert.deepStrictEqual(detail.entities.map(r=>r.id).sort(),[feature,label].map(f=>b1.receipt+'#'+f).sort());
        const c1 = mkWindow('s3c_c_one','C');
        await assert.rejects(confirm(c1,true),e=>e.errorCode==='APPROVAL_NOT_ALLOWED' && /等级 C/.test(e.message));
        assert.strictEqual(status(c1),'candidate');
        assert.deepStrictEqual([published,submitted,auditCount(),runs().length],[1,1,auditBefore+1,1]);
        assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM ml_model_registry WHERE process_code=?').get(pc).n,0);
      } finally { Object.assign(bridge, stubs); }
    });

    await test('失败停在该步：训练被准入闸拒 → FAILED + reason_code + 人话，状态 FAILED，不弹窗不进待办', async () => {
      const pc = mkProcess('blocked', [['q', 0.5]]); state.pc = pc;
      const original = hist.pairLabelsWithFeatures;
      hist.pairLabelsWithFeatures = async (opts) => {
        if (!opts.commit) return original(opts);
        const error = new Error('数据尚未过质量门（无评估记录）'); error.code = 'TRAINING_ADMISSION_BLOCKED'; throw error;
      };
      try {
        const outcome = await orchestrator.runOnce(pc, 'gate');
        assert.strictEqual(outcome.status, 'FAILED');
        assert.strictEqual(outcome.stage, 'TRAIN');
        assert.strictEqual(outcome.reason_code, 'ML_ENGINE_TRAINING_BLOCKED');
        assert.ok(/质量门/.test(outcome.reason_text));
        assert.strictEqual(db.prepare('SELECT status FROM ml_engine_runs WHERE id=?').get(outcome.run_id).status, 'FAILED');
        assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_model_registry WHERE process_code=?").get(pc).n, 0);
      } finally { hist.pairLabelsWithFeatures = original; }
    });

    console.log(`v68-s3-2-data-engine: ${total - failed} 通过，${failed} 失败`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  } finally {
    try { require(dist('main', 'database')).closeDatabase(); } catch { /* 清理阶段忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode || 0);
  }
});
