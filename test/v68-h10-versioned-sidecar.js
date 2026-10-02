'use strict';

/**
 * V6.8 H10：ML 侧车按版本加载——真实侧车（本机 ML venv）+ 真实 bridge + 真实编排器 + 隔离库。
 *
 * 夹具说明（门的诚实边界）：侧车是真的（本门自己起一个、临时 ML_MODEL_DIR、随机端口、结束即杀），
 * 训练 / 版本目录 / 信任清单 / 按版本预测 / 清理全部走真实 Python 代码；主进程侧 bridge、编排器、模型注册、
 * 治理、影子台账、预测台账全部真实。唯一的替身是 `historianImportService.pairLabelsWithFeatures`：它负责
 * 「从历史库配对样本」，本门不测配对，所以替身直接用合成样本在**真实侧车**上训练，并按真实形状补写训练收据
 * （工件路径取自侧车回传的版本条目，即真实的版本目录路径）。
 *
 *   ① 训练候选后，按上岗版本预测的结果与训练候选前逐值一致（整份回应逐值相等）
 *   ② 按候选版本预测得到候选结果（影子预测经版本请求；与上岗版本结果不同，且与直连按版本预测逐值一致）
 *   ③ 不存在的版本 / 工件被篡改（含加载并缓存之后才篡改）/ 工件缺失 → 明确拒绝，绝不回退到别的版本
 *   ④ 已有上岗模型时，编排器训练候选并进入影子期（不再暂停）；正式分析仍用上岗版本
 *   ⑤ 清理不删上岗与影子期版本；只清理超出「最近 N 个」的其余版本；有清理即写审计
 *   ⑥ 旧调用方（不带版本）行为不变：直连 /predict 与开发模式 predictEphemeral 取「最近一次训练」
 *   + 信任：版本目录自带清单（条目数 = 目录文件数）、工艺目录清单不含 versions/；备份恢复按版本目录各写一份清单
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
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
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h10-'));
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  let sidecar = null;
  try {
    // ── 起真实侧车：临时模型目录 + 随机端口；本门结束即杀 ───────────────────────
    const port = await freePort();
    const python = process.env.COGNIG_TEST_ML_PYTHON ? path.resolve(process.env.COGNIG_TEST_ML_PYTHON) : path.join(root, 'ml', '.venv', 'Scripts', 'python.exe');
    assert.ok(fs.existsSync(python), '本机 ML venv 不存在：' + python);
    const sidecarLog = fs.openSync(path.join(dir, 'sidecar.log'), 'w');
    sidecar = spawn(python, [path.join(root, 'ml', 'server.py')], {
      cwd: path.join(root, 'ml'),
      env: { ...process.env, ML_PORT: String(port), ML_MODEL_DIR: modelsDir, ML_AUTH_TOKEN: '', ML_PARENT_PID: '', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      stdio: ['ignore', sidecarLog, sidecarLog], windowsHide: true,
    });
    const base = `http://127.0.0.1:${port}`;
    const sc = async (route, payload) => {
      const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), signal: AbortSignal.timeout(180000) });
      const body = await response.json().catch(() => ({}));
      return { status: response.status, body };
    };
    for (let i = 0; ; i++) {
      try { const r = await fetch(base + '/health', { signal: AbortSignal.timeout(2000) }); if (r.ok) break; } catch { /* 等待侧车起来 */ }
      if (sidecar.exitCode !== null) throw new Error('侧车提前退出，日志：' + fs.readFileSync(path.join(dir, 'sidecar.log'), 'utf8').slice(-2000));
      if (i > 240) throw new Error('侧车 60 秒内未就绪');
      await sleep(250);
    }

    // ── 让 bridge 指向本门的侧车（仅测试进程；bridge 在加载时解析地址，加载完即还原 NODE_ENV）──────
    process.env.NODE_ENV = 'test';
    process.env.COGNIPLANT_TEST_ML_SERVICE_URL = base;
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'h10.db'));
    const db = database.getDatabase();
    const identity = require(dist('main', 'data-engine-identity'));
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const obs = require(dist('services', 'prediction-observation-service')).predictionObservationService;
    const { mlEngineRunRepository } = require(dist('repositories', 'ml-engine-run-repository'));
    const orchestratorModule = require(dist('services', 'ml-engine-orchestrator'));
    const orchestrator = orchestratorModule.mlEngineOrchestrator;
    const { historianImportService: hist } = require(dist('services', 'historian-import-service'));
    const bridge = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const runtime = require(dist('services', 'runtime-mode-service'));
    const eligibility = require(dist('services', 'ml-model-eligibility'));
    const capabilities = require(dist('main', 'ipc-capabilities'));
    const { backupService } = require(dist('services', 'backup-service'));
    delete process.env.NODE_ENV;
    delete process.env.COGNIPLANT_TEST_ML_SERVICE_URL;
    capabilities.bindSecurityProfileResolver(() => 'single_user');
    db.prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','single_user')").run();
    runtime.switchMode('PRODUCTION', { name: 'H10 门' });

    const SYS = identity.DATA_ENGINE_USER_ID;

    // ── 工艺 / 字典 / 任务夹具（与 S3-c 门同形）───────────────────────────────
    const PC = 'h10_main';
    const LABEL = `${PC}_q`;
    db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(PC, PC);
    db.prepare('INSERT INTO field_dictionary (field_code, field_name, field_category, process_code, repeatability_r, repeatability_note) VALUES (?,?,?,?,?,?)')
      .run(LABEL, 'H10-q', 'product', PC, 0.5, '参考值，未经化验室确认');
    const day = 86400000; const base0 = Date.parse('2026-01-01T00:00:00.000Z');
    for (let b = 0; b < 6; b++) {
      db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,start_time,end_time,product_code,created_at,updated_at)
        VALUES(?,?,'production',?,'confirmed',?,?,?,datetime('now'),datetime('now'))`)
        .run(`${PC}-b${b}`, PC, `NO-${PC}-${b}`, new Date(base0 + b * 9 * day).toISOString(), new Date(base0 + b * 9 * day + day).toISOString(), b % 2 ? 'PA' : 'PB');
    }
    for (let l = 0; l < 2; l++) {
      db.prepare("INSERT INTO material_lots(id,material_code,material_name,supplier_lot_no,created_at) VALUES(?,?,?,?,datetime('now'))").run(`${PC}-lot${l}`, `M${l}`, `原料${l}`, `LOT-${PC}-${l}`);
      db.prepare("INSERT INTO batch_material_links(batch_id,material_lot_id,relation_type,created_at) VALUES(?,?, 'raw_material',datetime('now'))").run(`${PC}-b${l}`, `${PC}-lot${l}`);
    }
    const tasks = [];
    for (let i = 0; i < 40; i++) {
      tasks.push(Number(db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code,production_batch_id,data_origin)
        VALUES(?,?, 'current_optimization','manual_create','H10','normal','影子期任务',?,?,'IMPORTED')`)
        .run(`AT-H10-${i}`, `H10 ${i}`, PC, `${PC}-b${i % 6}`).lastInsertRowid));
    }
    // 预测输入：训练域中心附近的小扰动（保证 H5 不确定性门放行，不因 OOD 拒答）
    const ctxFor = (i) => ({ raw_material: { x1: 4.2 + (i % 5) * 0.05, x2: 6.1 + (i % 3) * 0.05 } });
    const CTX = ctxFor(0);

    // ── 在真实侧车上训练一个版本 ───────────────────────────────────────────────
    const pool = (n, a, b, offset) => Array.from({ length: n }, (_, i) => {
      const x1 = 1.0 + (i % 17) * 0.37; const x2 = 3.0 + (i % 11) * 0.51;
      return { x1, x2, [LABEL]: a * x1 + b * x2 + offset + (i % 5) * 0.01 };
    });
    const trainReal = async (pc, runId, { n = 160, a = 2, b = 1, offset = 0 } = {}) => {
      const schema = await sc('/set_schema', { process_code: pc, feature_cols: ['x1', 'x2'], label_cols: [LABEL], model_type: 'random_forest', hyperparam_search: false });
      assert.strictEqual(schema.status, 200, JSON.stringify(schema));
      const added = await sc('/train', { process_code: pc, samples: pool(n, a, b, offset), training_run_id: runId, replace_pool: true });
      assert.strictEqual(added.status, 200, JSON.stringify(added));
      assert.ok(added.body.ok, JSON.stringify(added.body));
      let final;
      for (;;) {
        const st = await sc('/train_status', { process_code: pc });
        if (st.body.status !== 'training') { final = st.body; break; }
        await sleep(300);
      }
      // 侧车先把状态置为完成、之后才落数据池并重签清单（既有行为）；等清单与磁盘一致再返回，避免下一次训练撞上还在写的 data_pool.json
      const poolFile = path.join(modelsDir, pc, 'data_pool.json'); const manifestFile = path.join(modelsDir, pc, 'cognig-ml-trust-manifest.v1.json');
      for (let i = 0; i < 80; i++) {
        try {
          const entry = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).files.find(x => x.rel_path === 'data_pool.json');
          if (entry && entry.sha256 === sha256(poolFile)) break;
        } catch { /* 写入中，重试 */ }
        await sleep(150);
      }
      return final;
    };

    // ── 训练收据替身（按真实形状；工件路径取自侧车回传的真实版本条目）──────────────────
    let seq = 0; let clock = 0;
    const forgeRun = (pc, targets, runId, version, { createdBy = SYS, createdByName = identity.DATA_ENGINE_DISPLAY_NAME } = {}) => {
      seq += 1;
      const snapshot = JSON.stringify({ schema_version: 1, label: `h10-run-${seq}`, measurements: [{ sample_id: seq, field_code: 'feed', value_number: seq }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare(
        "INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name,data_origin) VALUES (?,'FEEDBACK',?,?,?,'consumed','h10','IMPORTED')")
        .run(pc, `feedback:h10-${seq}`, snapshot, sha).lastInsertRowid);
      const art = version.artifacts;
      const paths = { snapshot_path: art.snapshot_path, artifact_paths: { model_meta: art.model_meta, scaler: art.scaler, models: art.models } };
      const status = Object.fromEntries(targets.map(t => [t, {
        r2: 0.9, mae: 0.3, abs_error_p95: 0.4, skill_score: 0.5, validation_available: true, validation_mode: 'time_rolling_batch',
        previous_value_baseline: { available: true, skill_score: 0.4 },
      }]));
      const metrics = { status, version: { version_id: version.version_id, training_run_id: runId, sample_count: 40, target_count: targets.length,
        snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths,
        interval_calibration: Object.fromEntries(targets.map(t => [t, { status: 'available', split_mode: 'time_rolling_batch', empirical_coverage: 0.9 }])) } };
      const createdAt = new Date(Date.now() + (++clock)).toISOString();
      const runDbId = Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at,data_origin)
        VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,?,?,'IMPORTED')`).run(
        candidateId, pc, runId, JSON.stringify({ feature_field_codes: ['x1', 'x2'], target_field_codes: targets, model_type: 'random_forest' }),
        snapshot, sha, JSON.stringify(metrics), JSON.stringify({ receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha }),
        JSON.stringify(paths), createdBy, createdByName, createdAt).lastInsertRowid);
      return { runDbId, runId };
    };

    // 替身：配对 + 训练。预览返回 40 条可配对样本；提交则在真实侧车上真训练一个新版本并补写收据。
    const state = { relation: { a: 2, b: 1, offset: 0 }, runs: [], pairCalls: [] };
    hist.pairLabelsWithFeatures = async (opts) => {
      state.pairCalls.push({ commit: !!opts.commit });
      const fields = (opts.restrictLabelFields || []).slice();
      const paired = Array.from({ length: 40 }, (_, i) => ({ field_code: fields[i % Math.max(fields.length, 1)] || 'none', label_sampled_at: String(i) }));
      if (!opts.commit) return { paired: fields.length ? paired : [], unpaired: [], already_paired: 0, committed: 0 };
      const owner = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get(fields[0]).process_code;
      const runId = `run-h10-${Date.now().toString(36)}-${state.runs.length + 1}`;
      const st = await trainReal(owner, runId, state.relation);
      if (String(st.status).toLowerCase() === 'failed') {
        return { paired, unpaired: [], already_paired: 0, committed: 0, training_runs: [{ process_code: owner, run_db_id: 0, training_run_id: runId, trained: false, failure_reason: st.message }] };
      }
      const version = await bridge.trainingVersionFor(runId, owner);
      assert.ok(version && version.artifacts, '侧车必须回传该次训练的版本条目：' + runId);
      const run = forgeRun(owner, fields, runId, version);
      state.runs.push(runId);
      return { paired, unpaired: [], already_paired: 0, committed: paired.length,
        training_runs: [{ process_code: owner, run_db_id: run.runDbId, training_run_id: runId, trained: true, failure_reason: null }] };
    };

    const versionsDir = (pc = PC) => path.join(modelsDir, pc, 'versions');
    const versionDirs = (pc = PC) => fs.existsSync(versionsDir(pc)) ? fs.readdirSync(versionsDir(pc)).sort() : [];
    const filesIn = (d) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(d, path.join(e.parentPath || e.path, e.name)).replace(/\\/g, '/'));
    const predictedValue = (output) => JSON.parse(output.prediction_json).predictions[0].predicted_value;
    const directPredict = (pc, runId, ctx = CTX) => sc('/predict', { process_code: pc, task_context: ctx, ...(runId !== undefined ? { training_run_id: runId } : {}) });
    const attempt = async (call) => { try { return { value: await call(), error: null }; } catch (e) { return { value: null, error: e }; } };
    const countAnalysisResults = () => db.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results').get().n;

    // ══ 第一轮：编排器在无上岗模型时训练候选（真实侧车），影子期，激活 ═══════════════════
    let v1; let v1Model;
    await test('主流程（真实侧车）：编排器训练候选 → 注册 → 影子期；训练产物落在不可覆盖的版本目录，自带清单（条目数 = 目录文件数），工艺目录清单不含 versions/', async () => {
      const outcome = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      assert.strictEqual(outcome.reason_code, 'SHADOW_STARTED', JSON.stringify(outcome));
      v1 = state.runs[0];
      v1Model = db.prepare("SELECT * FROM ml_model_registry WHERE process_code=? AND training_run_id=?").get(PC, v1);
      assert.ok(v1Model && v1Model.status === 'candidate');
      const v1Dir = path.join(versionsDir(), v1);
      assert.ok(fs.existsSync(v1Dir), '版本目录必须存在：' + v1Dir);
      const manifest = JSON.parse(fs.readFileSync(path.join(v1Dir, 'cognig-ml-trust-manifest.v1.json'), 'utf8'));
      const onDisk = filesIn(v1Dir).filter(f => f !== 'cognig-ml-trust-manifest.v1.json').sort();
      assert.deepStrictEqual(manifest.files.map(f => f.rel_path).sort(), onDisk, '版本清单条目数 = 版本目录文件数');
      for (const f of manifest.files) assert.strictEqual(f.sha256, sha256(path.join(v1Dir, ...f.rel_path.split('/'))), '清单哈希与磁盘一致：' + f.rel_path);
      const rootManifest = JSON.parse(fs.readFileSync(path.join(modelsDir, PC, 'cognig-ml-trust-manifest.v1.json'), 'utf8'));
      assert.ok(!rootManifest.files.some(f => f.rel_path.startsWith('versions/')), '工艺目录清单不含 versions/ 子树');
      // 收据里的工件路径 = 版本目录内的绝对路径（不是会被下次训练覆盖的工艺目录入口）
      const receipt = JSON.parse(db.prepare('SELECT artifact_paths_json FROM model_training_runs WHERE training_run_id=?').get(v1).artifact_paths_json);
      for (const p of [receipt.artifact_paths.model_meta, receipt.artifact_paths.scaler, ...receipt.artifact_paths.models]) {
        assert.ok(path.isAbsolute(p) && path.resolve(p).startsWith(v1Dir), '工件路径必须指向版本目录内：' + p);
        assert.ok(fs.existsSync(p), '工件文件存在：' + p);
      }
    });

    await test('影子期（真实侧车）：predictShadow 经版本请求；影子预测与直连按该版本预测逐值一致；写 SHADOW 台账、不写分析结果', async () => {
      for (let i = 0; i < 30; i++) {
        const res = await bridge.predictShadow(v1Model.id, { task_id: tasks[i], context_json: ctxFor(i) });
        assert.strictEqual(res.written, 1, JSON.stringify(res));
        const row = db.prepare("SELECT predicted_value FROM prediction_observations WHERE model_registry_id=? AND task_id=? AND purpose='SHADOW'").get(v1Model.id, tasks[i]);
        obs.backfillActualFromTask({ task_id: tasks[i], field_code: LABEL, actual_value: row.predicted_value }, '化验员');
        if (i === 0) {
          const direct = await directPredict(PC, v1, ctxFor(0));
          assert.strictEqual(direct.status, 200);
          assert.strictEqual(direct.body.served_training_run_id, v1);
          assert.strictEqual(row.predicted_value, predictedValue(direct.body), '影子预测 = 直连按候选版本预测');
        }
      }
      assert.strictEqual(countAnalysisResults(), 0, '影子预测不写 ml_prediction_results');
      const outcome = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(outcome.reason_code, 'ACTIVATED', JSON.stringify(outcome));
      assert.strictEqual(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(v1Model.id).status, 'active');
    });

    // ══ ① 训练候选之前的基线 ═════════════════════════════════════════════════
    let outV1Before; let v1Value;
    await test('基线：生产模式 predictEphemeral 请求上岗版本（V1），侧车回传服务的就是 V1', async () => {
      const el = eligibility.resolveActiveQualifiedModel(PC);
      assert.ok(el.eligible && el.model.training_run_id === v1, JSON.stringify(el));
      outV1Before = await bridge.predictEphemeral({ task_id: tasks[20], context_json: CTX });
      assert.strictEqual(outV1Before.served_training_run_id, v1);
      v1Value = predictedValue(outV1Before);
      assert.ok(Number.isFinite(v1Value));
    });

    // ══ ④ 已有上岗模型：编排器训练候选并进入影子期 ═══════════════════════════════
    let v2; let v2Model;
    await test('④ 已有上岗模型时编排器照常训练候选进入影子期（不再 ENGINE_RETRAIN_DEFERRED_SINGLE_SLOT）；上岗模型仍是 V1；两个版本目录并存', async () => {
      state.relation = { a: -3, b: 4, offset: 50 };
      const outcome = await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      assert.strictEqual(outcome.reason_code, 'SHADOW_STARTED', JSON.stringify(outcome));
      assert.strictEqual(state.runs.length, 2, '已有上岗模型也训练了第二个版本');
      v2 = state.runs[1];
      v2Model = db.prepare("SELECT * FROM ml_model_registry WHERE process_code=? AND training_run_id=?").get(PC, v2);
      assert.ok(v2Model && v2Model.status === 'candidate');
      assert.strictEqual(mlEngineRunRepository.getState(PC).state, 'SHADOW');
      const el = eligibility.resolveActiveQualifiedModel(PC);
      assert.ok(el.eligible && el.model.training_run_id === v1, '上岗模型仍是 V1');
      assert.deepStrictEqual(versionDirs().filter(d => d === v1 || d === v2).sort(), [v1, v2].sort(), 'V1 与 V2 版本目录并存');
    });

    await test('① 训练候选之后，按上岗版本预测的整份回应与训练候选之前逐值一致（生产模式经 bridge、真实侧车）', async () => {
      const after = await bridge.predictEphemeral({ task_id: tasks[20], context_json: CTX });
      assert.strictEqual(after.served_training_run_id, v1);
      assert.deepStrictEqual(after, outV1Before, '整份回应逐值一致');
      assert.strictEqual(predictedValue(after), v1Value);
      // 旧入口（最近一次训练）此刻已是 V2：结果不同——这正是必须按版本加载的原因
      const legacy = await directPredict(PC);
      assert.strictEqual(legacy.body.served_training_run_id, v2);
      assert.notStrictEqual(predictedValue(legacy.body), v1Value);
    });

    await test('② 按候选版本预测得到候选结果（≠ 上岗版本，且与「最近一次训练」入口及影子预测一致）', async () => {
      const direct = await directPredict(PC, v2);
      assert.strictEqual(direct.status, 200);
      assert.strictEqual(direct.body.served_training_run_id, v2);
      const v2Value = predictedValue(direct.body);
      assert.ok(Math.abs(v2Value - v1Value) > 1, `候选结果应明显不同于上岗版本：${v2Value} vs ${v1Value}`);
      const res = await bridge.predictShadow(v2Model.id, { task_id: tasks[21], context_json: CTX });
      assert.strictEqual(res.written, 1);
      const shadowRow = db.prepare("SELECT predicted_value FROM prediction_observations WHERE model_registry_id=? AND task_id=? AND purpose='SHADOW'").get(v2Model.id, tasks[21]);
      assert.strictEqual(shadowRow.predicted_value, v2Value, '影子预测 = 按候选版本预测');
      const legacy = await directPredict(PC);
      assert.strictEqual(predictedValue(legacy.body), v2Value, '「最近一次训练」入口此刻就是候选');
    });

    await test('⑥ 旧调用方（不带版本）行为不变：直连 /predict 取最近一次训练；开发模式 predictEphemeral 不请求版本、取最近一次训练', async () => {
      const legacy = await directPredict(PC);
      assert.strictEqual(legacy.status, 200);
      assert.strictEqual(legacy.body.served_training_run_id, v2);
      const nullRun = await sc('/predict', { process_code: PC, task_context: CTX, training_run_id: null });
      assert.strictEqual(nullRun.body.served_training_run_id, v2, 'training_run_id 显式为 null 等同没给');
      runtime.switchMode('DEVELOPMENT', { name: 'H10 门' });
      try {
        const spy = []; const original = bridge.callMLService;
        bridge.callMLService = function (route, payload, ...rest) { spy.push({ route, payload }); return original.call(this, route, payload, ...rest); };
        let output;
        try { output = await bridge.predictEphemeral({ task_id: tasks[22], context_json: CTX }); } finally { bridge.callMLService = original; }
        const predictCall = spy.find(c => c.route === '/predict');
        assert.ok(predictCall && !('training_run_id' in predictCall.payload), '开发模式不带版本：' + JSON.stringify(predictCall));
        assert.ok(!spy.some(c => c.route === '/model_version_status'), '开发模式不核对版本');
        assert.strictEqual(output.served_training_run_id, v2, '行为与 H10 之前一致：最近一次训练');
      } finally { runtime.switchMode('PRODUCTION', { name: 'H10 门' }); }
    });

    // ══ ③ 拒绝矩阵（真实侧车）════════════════════════════════════════════════
    await test('③a 不存在的版本 → 侧车 409 ML_VERSION_UNAVAILABLE（VERSION_NOT_FOUND），不回退；非法版本号同样拒绝', async () => {
      const missing = await directPredict(PC, 'run-h10-does-not-exist');
      assert.strictEqual(missing.status, 409, JSON.stringify(missing.body));
      assert.strictEqual(missing.body.code, 'ML_VERSION_UNAVAILABLE');
      assert.strictEqual(missing.body.reason_code, 'VERSION_NOT_FOUND');
      assert.ok(!('prediction_json' in missing.body), '拒绝的回应里不得带任何预测');
      for (const bad of ['../' + v1, 'a/b', '', 'x'.repeat(200), 'run:1']) {
        const r = await directPredict(PC, bad);
        assert.strictEqual(r.status, 409, `非法版本号 ${JSON.stringify(bad)} → ${r.status}`);
        assert.strictEqual(r.body.reason_code, 'VERSION_ID_INVALID');
      }
      // 经 bridge：上岗版本的目录在侧车上不存在（已缓存过的版本，目录被挪走）→ ML_LOADED_MODEL_MISMATCH，不拿「最近一次训练」顶替
      const v1Dir = path.join(versionsDir(), v1);
      assert.strictEqual((await directPredict(PC, v1)).status, 200, '前提：V1 先进缓存');
      fs.renameSync(v1Dir, path.join(dir, 'v1-moved-away'));
      try {
        for (const call of [() => bridge.predictEphemeral({ task_id: tasks[23], context_json: CTX }), () => bridge.predict({ task_id: tasks[23], context_json: CTX })]) {
          const { error } = await attempt(call);
          assert.ok(error && error.code === 'ML_LOADED_MODEL_MISMATCH', String(error && error.message));
        }
        const direct = await directPredict(PC, v1);
        assert.strictEqual(direct.status, 409); assert.strictEqual(direct.body.reason_code, 'VERSION_NOT_FOUND');
      } finally { fs.renameSync(path.join(dir, 'v1-moved-away'), v1Dir); }
      assert.strictEqual(countAnalysisResults(), 0, '被拒的预测不得写 ml_prediction_results');
    });

    await test('③b 工件被篡改（V1 已加载并缓存之后才篡改）/ 文件缺失 / 清单被删 → 明确拒绝（不回退、不靠缓存放行）；还原后恢复且结果不变', async () => {
      const v1Dir = path.join(versionsDir(), v1);
      const pkl = fs.readdirSync(v1Dir).find(f => /^xgb_model_.+\.pkl$/.test(f) && !/_q(10|90)\.pkl$/.test(f));
      const target = path.join(v1Dir, pkl);
      const original = fs.readFileSync(target);
      const warm = await directPredict(PC, v1);       // 先让 V1 进缓存
      assert.strictEqual(warm.status, 200);
      try {
        fs.appendFileSync(target, Buffer.from('\u0000tampered'));
        const tampered = await directPredict(PC, v1);
        assert.strictEqual(tampered.status, 409, '加载并缓存之后才被篡改，下一次预测必须拒绝：' + JSON.stringify(tampered.body).slice(0, 200));
        assert.strictEqual(tampered.body.reason_code, 'VERSION_INTEGRITY_FAILED');
        assert.ok(!('prediction_json' in tampered.body));
        const viaBridge = await attempt(() => bridge.predictEphemeral({ task_id: tasks[24], context_json: CTX }));
        assert.ok(viaBridge.error && viaBridge.error.code === 'ML_LOADED_MODEL_MISMATCH', '经 bridge：' + String(viaBridge.error && viaBridge.error.message));
        // 没有回退到 V2（最近一次训练）出预测
        const viaBridgePredict = await attempt(() => bridge.predict({ task_id: tasks[24], context_json: CTX }));
        assert.ok(viaBridgePredict.error && viaBridgePredict.error.code === 'ML_LOADED_MODEL_MISMATCH');
        fs.writeFileSync(target, original);
        // 文件缺失
        fs.rmSync(target);
        const missing = await directPredict(PC, v1);
        assert.strictEqual(missing.status, 409);
        assert.strictEqual(missing.body.reason_code, 'VERSION_INTEGRITY_FAILED', '清单登记的文件被删');
        fs.writeFileSync(target, original);
        // 清单被删
        const manifestPath = path.join(v1Dir, 'cognig-ml-trust-manifest.v1.json');
        const manifestBytes = fs.readFileSync(manifestPath);
        fs.rmSync(manifestPath);
        const noManifest = await directPredict(PC, v1);
        assert.strictEqual(noManifest.status, 409);
        assert.strictEqual(noManifest.body.reason_code, 'VERSION_INTEGRITY_FAILED', '缺清单 fail-closed');
        fs.writeFileSync(manifestPath, manifestBytes);
      } finally { fs.writeFileSync(target, original); }
      const healed = await bridge.predictEphemeral({ task_id: tasks[20], context_json: CTX });
      assert.strictEqual(healed.served_training_run_id, v1);
      assert.deepStrictEqual(healed, outV1Before, '还原后 V1 的结果与最初逐值一致');
    });

    // ══ ⑤ 清理 ═══════════════════════════════════════════════════════════════
    await test('⑤ 清理不删上岗（V1）与影子期（V2）版本，只清理超出「最近 N 个」的其余版本；有清理即写审计 ML_MODEL_VERSIONS_PRUNED', async () => {
      const keep = orchestratorModule.ML_VERSION_KEEP_RECENT;
      const fillers = [];
      for (let i = 1; i <= keep + 2; i++) {
        const id = `run-h10-fill-${i}`;
        const st = await trainReal(PC, id, { n: 60 + i, a: 1 + i, b: 1, offset: 0 });
        assert.notStrictEqual(String(st.status).toLowerCase(), 'failed', st.message);
        fillers.push(id);
      }
      assert.ok(versionDirs().includes(v1) && versionDirs().includes(v2));
      // 候选 V2 此刻已不是「最近一次训练」（后面又训练了填充版本）：影子预测仍必须按 V2 自己的版本出结果
      const v2Direct = await directPredict(PC, v2);
      assert.strictEqual(v2Direct.status, 200);
      const lateShadow = await bridge.predictShadow(v2Model.id, { task_id: tasks[25], context_json: CTX });
      assert.strictEqual(lateShadow.written, 1, JSON.stringify(lateShadow));
      const lateRow = db.prepare("SELECT predicted_value FROM prediction_observations WHERE model_registry_id=? AND task_id=? AND purpose='SHADOW'").get(v2Model.id, tasks[25]);
      assert.strictEqual(lateRow.predicted_value, predictedValue(v2Direct.body), '候选不是最近一次训练时，影子预测仍按候选自己的版本');
      const auditBefore = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ML_MODEL_VERSIONS_PRUNED'").get().n;
      const outcome = await orchestrator.runOnce(PC, 'gate');        // 影子期未满 → 本轮不训练；轮末整理旧版本
      assert.strictEqual(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      const left = versionDirs();
      assert.ok(left.includes(v1), '上岗版本 V1 不得被清理');
      assert.ok(left.includes(v2), '影子期版本 V2 不得被清理');
      const expectedKeptFillers = fillers.slice(-keep);
      for (const id of expectedKeptFillers) assert.ok(left.includes(id), '最近 N 个保留：' + id);
      for (const id of fillers.slice(0, fillers.length - keep)) assert.ok(!left.includes(id), '超出的旧版本被清理：' + id);
      assert.deepStrictEqual(left.sort(), [v1, v2, ...expectedKeptFillers].sort());
      const audits = db.prepare("SELECT operator_name, detail_json FROM audit_logs WHERE action_code='ML_MODEL_VERSIONS_PRUNED' ORDER BY id DESC").all();
      assert.strictEqual(audits.length, auditBefore + 1, '有清理即写一条审计');
      const detail = JSON.parse(audits[0].detail_json);
      assert.strictEqual(audits[0].operator_name, identity.DATA_ENGINE_DISPLAY_NAME);
      assert.deepStrictEqual(detail.removed.sort(), fillers.slice(0, fillers.length - keep).sort());
      assert.ok(detail.protected_run_ids.includes(v1) && detail.protected_run_ids.includes(v2));
      // 被清理的版本：侧车 409 VERSION_NOT_FOUND（不回退）；保留的 V1 仍按原结果预测
      const gone = await directPredict(PC, fillers[0]);
      assert.strictEqual(gone.status, 409);
      assert.strictEqual(gone.body.reason_code, 'VERSION_NOT_FOUND');
      const still = await bridge.predictEphemeral({ task_id: tasks[20], context_json: CTX });
      assert.deepStrictEqual(still, outV1Before, '清理之后上岗版本的预测仍逐值一致');
      // 再来一轮：没有新的可清理版本 → 不再写审计
      await orchestrator.runOnce(PC, 'gate');
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ML_MODEL_VERSIONS_PRUNED'").get().n, auditBefore + 1, '无清理不写审计');
    });

    await test('清理的侧车端护栏：keep_recent 取 0 时仍不删「最近一次训练」入口对应的版本；非法参数被拒；点名保护的未退役模型不被删', async () => {
      const lastTrained = JSON.parse(fs.readFileSync(path.join(modelsDir, PC, 'model_meta.json'), 'utf8')).training_run_id;
      const r = await sc('/prune_versions', { process_code: PC, keep_recent: 0, protected_run_ids: [v1] });
      assert.strictEqual(r.status, 200); assert.ok(r.body.ok);
      const left = versionDirs();
      assert.ok(left.includes(lastTrained), '最近一次训练的版本不删');
      assert.ok(left.includes(v1), '点名保护的版本不删');
      assert.ok(!left.includes(v2) || lastTrained === v2, '未点名、非最近、keep_recent=0 的版本才会被清');
      for (const body of [{ keep_recent: -1 }, { keep_recent: '5' }, { keep_recent: 2, protected_run_ids: 'x' }]) {
        const bad = await sc('/prune_versions', { process_code: PC, ...body });
        assert.strictEqual(bad.body.ok, false, JSON.stringify(body));
      }
    });

    // ══ 备份恢复：版本目录各写一份独立清单 ════════════════════════════════════
    await test('备份恢复：<工艺>/versions/<run>/ 按版本目录各写一份清单，工艺目录清单不含 versions/ 条目', () => {
      const stage = path.join(dir, 'backup-stage');
      const entry = (rel) => ({ relPath: rel, size: 1, sha256: 'a'.repeat(64), artifactType: rel.endsWith('.json') ? 'json' : 'joblib' });
      const files = [entry('p1/xgb_model_y.pkl'), entry('p1/model_meta.json'),
        entry('p1/versions/run-a/xgb_model_y.pkl'), entry('p1/versions/run-a/model_meta.json'), entry('p1/versions/run-a/clusters/c0_y.pkl'),
        entry('p1/versions/run-b/xgb_model_y.pkl')];
      backupService.writeMlTrustManifests(stage, files, 'backup-id', 'b'.repeat(64));
      const read = (...p) => JSON.parse(fs.readFileSync(path.join(stage, ...p, 'cognig-ml-trust-manifest.v1.json'), 'utf8'));
      assert.deepStrictEqual(read('p1').files.map(f => f.rel_path).sort(), ['model_meta.json', 'xgb_model_y.pkl']);
      assert.deepStrictEqual(read('p1', 'versions', 'run-a').files.map(f => f.rel_path).sort(), ['clusters/c0_y.pkl', 'model_meta.json', 'xgb_model_y.pkl']);
      assert.deepStrictEqual(read('p1', 'versions', 'run-b').files.map(f => f.rel_path), ['xgb_model_y.pkl']);
    });

    console.log(`v68-h10-versioned-sidecar: ${total - failed} 通过，${failed} 失败`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  } finally {
    if (sidecar && sidecar.exitCode === null) {
      sidecar.kill();
      await sleep(800);
      if (sidecar.exitCode === null) { try { sidecar.kill('SIGKILL'); } catch { /* 已退出 */ } }
    }
    try { require(dist('main', 'database')).closeDatabase(); } catch { /* 清理阶段忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode || 0);
  }
});
