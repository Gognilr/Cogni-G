'use strict';

/*
 * V5.7 T2：核心闭环 E2E（隔离 SQLite + 真实 preload 契约 + IPC handler）。
 *
 * 业务写入均经 task/rule/doe/experiment/modelRegistry handler；测试仅以 SQL 建立
 * 推荐记录夹具，避免把 repository 直调伪装成端到端流程。ML HTTP 服务是进程外依赖，
 * 因而仅在 bridge 边界模拟其已验收的 HTTP 回执；M2 的真实 HTTP 在线矩阵由
 * ml/.venv/Scripts/python.exe ml/server.py 启动后执行 npm run test:ml-online 覆盖。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-t2-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    // preload 是 renderer 唯一的允许面；以下静态断言防止 E2E 通过隐藏 IPC 绕过它。
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    for (const channel of ['task:create', 'rule:checkMLOutput', 'recommendation:decide', 'workflow:submitExecutionFeedback', 'doe:configureFactors', 'experiment:startTrainingJob', 'modelRegistry:registerCandidate']) {
      assert(preload.includes(`'${channel}'`), `preload 必须公开 ${channel}`);
    }
    assert(!/recommendationRepository\./.test(preload), 'preload 不得暴露 repository');

    app.setPath('userData', dir);
    const artifactDir = path.join(dir, 'ml-artifacts');
    fs.mkdirSync(artifactDir, { recursive: true });
    const modelMetaPath = path.join(artifactDir, 'model_meta.json');
    const scalerPath = path.join(artifactDir, 'scaler.pkl');
    const modelPath = path.join(artifactDir, 't2.pkl');
    const snapshotPath = path.join(artifactDir, 't2-snapshot.json');
    [modelMetaPath, scalerPath, modelPath, snapshotPath].forEach(file => fs.writeFileSync(file, 'T2 isolated ML receipt'));
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'core-e2e.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));
    const capability = require(dist('main', 'ipc-capabilities')).capabilityManager;
    const bridge = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const addUser = db.prepare('INSERT INTO users (username,display_name,password_hash,role) VALUES (?,?,?,?)');
    const operatorId = Number(addUser.run('t2-owner', 'T2 Owner', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('t2-admin', 'T2 Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role) => ({ id, username, display_name, role });
    context.setCurrentUser(actor(operatorId, 't2-owner', 'T2 Owner', 'operator'));

    // Register真实主进程 handler；invoke 只是 Electron IPC 的 in-process test transport。
    replace(ipcMain, 'handle', (channel, handler) => {
      assert(!handlers.has(channel), `重复 IPC handler: ${channel}`); handlers.set(channel, handler);
    });
    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'task')).registerTaskHandlers(ctx);
    require(dist('main', 'ipc', 'rule')).registerRuleHandlers(ctx);
    require(dist('main', 'ipc', 'doe')).registerDoeHandlers(ctx);
    require(dist('main', 'ipc', 'experiment')).registerExperimentHandlers(ctx);
    require(dist('main', 'ipc', 'model-registry')).registerModelRegistryHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel); assert(handler, `缺失 handler: ${channel}`); return handler({}, ...args);
    };
    const editToken = () => capability.issue('experiment.edit', operatorId);
    const doeToken = () => capability.issue('doe.edit', operatorId);

    // 1) renderer/preload -> task IPC -> repository/service -> DB；创建者由会话而非载荷决定。
    const task = await invoke('task:create', {
      task_name: 'T2 核心闭环', task_type: 'process_optimization', task_source: 'manual',
      confidentiality_level: 'internal', target_summary: 'T2 E2E', process_code: 't2_pc', creator_name: 'forged',
    });
    assert.strictEqual(task.creator_user_id, operatorId);
    assert.strictEqual(task.creator_name, 'forged', '显示名兼容载荷，但归属必须取会话 user_id');
    const taskId = task.id;
    const rule = await invoke('rule:checkMLOutput', taskId, { predictions: [] });
    assert(rule && typeof rule === 'object', '规则 IPC 必须返回可消费结果');

    // 推荐是分析输出夹具；后续专家决策与反馈均走真实 workflow IPC/事务。
    const recId = Number(db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,priority_level,risk_level,model_reasoning_summary,confidence_level)
      VALUES (?, 'T2-REC-1','process_param','quality_target','提升质量','metric','t2_feature','特征','increase',5,'low','E2E fixture','high')`).run(taskId).lastInsertRowid);
    const decision = await invoke('recommendation:decide', { recommendation_id: recId, expert_decision_status: 'accepted', decision_note: 'T2 专家确认', idempotency_key: 't2-decide-1' });
    assert.strictEqual(decision.expert_decision_status, 'accepted');
    // 上游模型编排的 analysis→decision 状态在此隔离用例中不是被测对象；以已完成专家决策的前置状态夹具进入反馈事务。
    db.prepare("UPDATE analysis_tasks SET task_status='decision_finalized' WHERE id=?").run(taskId);
    const feedback = await invoke('workflow:submitExecutionFeedback', {
      task_id: taskId, recommendation_id: recId, feedback_status: 'completed', actual_execution_note: '已执行', actual_result_summary: '质量改善', feedback_user: 'T2 Owner',
    });
    assert.strictEqual(feedback.ok, true, feedback.errorMsg);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM execution_feedbacks WHERE task_id=?').get(taskId).n, 1);
    assert(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='execution_feedback_submitted'").get().n >= 1, '反馈必须有审计');

    // 2) DOE 写操作经 capability + IPC，因子落库可读。
    const campaign = await invoke('doe:createCampaign', { name: 'T2 DOE', process_code: 't2_pc', objective: 'quality', target_field_code: 't2_target' }, doeToken());
    assert.strictEqual(campaign.ok, true, campaign.errorMsg);
    const factors = [{ field_code: 't2_feature', factor_type: 'continuous', low: 0, high: 10, unit: 'u' }];
    const configured = await invoke('doe:configureFactors', campaign.data.id, factors, doeToken());
    assert.strictEqual(configured.ok, true, configured.errorMsg);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM doe_campaign_factors WHERE campaign_id=?').get(campaign.data.id).n, 1);

    // 3) 实验 -> 人工复核 -> 候选 -> 暂存 -> 数据集验证，全部真实实验 IPC。
    const experiment = await invoke('experiment:create', { title: 'T2 实验', process_code: 't2_pc', linked_task_id: taskId }, editToken());
    assert.strictEqual(experiment.ok, true, experiment.errorMsg);
    const expId = experiment.data.id;
    const protocol = await invoke('experiment:setControlledProtocol', expId, {
      protocol_snapshot: { revision: 'T2-1', steps: ['measure'] }, acceptance_criteria: { prod_needle_coke_true_density: { min: 2.1, max: 2.2 } },
      method_version: 'T2-M1', instrument_calibration_status: 'valid',
    }, editToken());
    assert.strictEqual(protocol.ok, true, JSON.stringify(protocol));
    const sample = await invoke('experiment:addSample', expId, { sample_code: 'T2-S1' }, editToken());
    assert.strictEqual((await invoke('experiment:transition', expId, 'in_progress', '开始', editToken())).ok, true);
    const measurement1 = await invoke('experiment:addMeasurement', expId, { sample_id: sample.data.id, field_code: 'calcination_temp', value_number: 1300 }, editToken());
    const measurement2 = await invoke('experiment:addMeasurement', expId, { sample_id: sample.data.id, field_code: 'prod_needle_coke_true_density', value_number: 2.16 }, editToken());
    assert.strictEqual(measurement1.ok, true, JSON.stringify(measurement1));
    assert.strictEqual(measurement2.ok, true, JSON.stringify(measurement2));
    const review1 = await invoke('experiment:reviewMeasurement', expId, measurement1.data.id, '复核', editToken());
    const review2 = await invoke('experiment:reviewMeasurement', expId, measurement2.data.id, '复核', editToken());
    assert.strictEqual(review1.ok, true, JSON.stringify(review1));
    assert.strictEqual(review2.ok, true, JSON.stringify(review2));
    const acceptance = await invoke('experiment:recordAcceptanceResult', expId, { pass: true, prod_needle_coke_true_density: 2.16 }, [], editToken());
    assert.strictEqual(acceptance.ok, true, JSON.stringify(acceptance));
    const completed = await invoke('experiment:transition', expId, 'completed', '完成', editToken());
    assert.strictEqual(completed.ok, true, JSON.stringify(completed));
    const candidate = await invoke('experiment:createFeedbackCandidate', expId, 'model_calibration_candidate', 'T2 校准样本', editToken());
    assert.strictEqual(candidate.ok, true, candidate.errorMsg);

    // 候选确认与训练启动须切换到 admin，保留操作者/审批者边界。
    context.setCurrentUser(actor(adminId, 't2-admin', 'T2 Admin', 'admin'));
    const adminEdit = () => capability.issue('experiment.edit', adminId);
    const candidateDecision = await invoke('experiment:decideFeedbackCandidate', candidate.data.id, 'confirmed', '审批', adminEdit());
    if (!candidateDecision.ok) throw new Error(`候选确认失败: ${JSON.stringify(candidateDecision)}`);
    assert.strictEqual(candidateDecision.ok, true, JSON.stringify(candidateDecision));
    const staging = await invoke('experiment:stageTrainingCandidate', candidate.data.id, adminEdit());
    assert.strictEqual(staging.ok, true, staging.errorMsg);
    const job = await invoke('experiment:createTrainingJob', staging.data.id, adminEdit());
    if (!job.ok) throw new Error(`创建训练作业失败: ${JSON.stringify(job)}`);
    assert.strictEqual(job.ok, true, JSON.stringify(job));
    const validated = await invoke('experiment:validateTrainingJob', job.data.id, adminEdit());
    assert.strictEqual(validated.ok, true, validated.errorMsg);
    assert.strictEqual(validated.data.status, 'validated');
    assert.strictEqual(validated.data.model_version, null, '数据集验证不能伪造模型版本');

    // 外部 ML 是唯一 mock 边界：真实 M2 service 仍从 IPC 调用，并以同一 training_run_id 收据闭合。
    let observedRunId = '';
    replace(bridge, 'setSchema', async (features, targets, _m, type, _b, _c, processCode) => {
      assert.deepStrictEqual(features, ['calcination_temp']); assert.deepStrictEqual(targets, ['prod_needle_coke_true_density']); assert.strictEqual(type, 'xgboost'); assert.strictEqual(processCode, 't2_pc'); return { ok: true };
    });
    replace(bridge, 'trainFromSamples', async (samples, processCode, trainingRunId) => { assert.strictEqual(processCode, 't2_pc'); assert.strictEqual(samples.length, 1); observedRunId = trainingRunId; return { ok: true, added: 1, total: 1 }; });
    replace(bridge, 'getTrainStatus', async () => ({ status: 'done', progress: 100, message: 'done', sample_count: 1, model_loaded: true, targets: ['prod_needle_coke_true_density'], feature_count: 1, metrics: { prod_needle_coke_true_density: { r2: 0.9 } }, ml_available: true }));
    replace(bridge, 'trainingVersions', async () => ({ ok: true, versions: [{ version_id: 701, trained_at: new Date().toISOString(), source: 'json_samples', sample_count: 1, target_count: 1, avg_r2: 0.9, training_run_id: observedRunId, snapshot_path: snapshotPath, artifact_paths: { model_meta: modelMetaPath, scaler: scalerPath, models: [modelPath] } }] }));
    const trainToken = capability.issue('experiment.train', adminId);
    const started = await invoke('experiment:startTrainingJob', job.data.id, { feature_field_codes: ['calcination_temp'], target_field_codes: ['prod_needle_coke_true_density'], model_type: 'xgboost' }, trainToken);
    assert.strictEqual(started.ok, true, started.errorMsg);
    const synced = await invoke('experiment:syncTrainingJob', job.data.id, adminEdit());
    assert.strictEqual(synced.data.execution_status, 'succeeded');
    assert.strictEqual(synced.data.model_version, null, 'M2 成功仍不能越权注册生产模型');

    // 4) M3 仅消费 M2 真收据，注册候选并经 admin + 单次 capability 审批/激活。
    const model = await invoke('modelRegistry:registerCandidate', job.data.id);
    assert.strictEqual(model.ok, true, model.errorMsg);
    const modelId = model.data.id;
    assert.strictEqual((await invoke('modelRegistry:validate', modelId)).data.status, 'validated');
    const approve = await invoke('modelRegistry:approve', modelId, 'T2 审批通过', capability.issue('model.registry.approve', adminId));
    assert.strictEqual(approve.data.status, 'approved');
    const active = await invoke('modelRegistry:activate', modelId, 'T2 激活', capability.issue('model.registry.activate', adminId));
    assert.strictEqual(active.data.status, 'active');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM ml_model_registry WHERE process_code='t2_pc' AND status='active'").get().n, 1);
    assert(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code IN ('ML_MODEL_REGISTERED','ML_MODEL_ACTIVATED')").get().n >= 2, '模型发布必须保留审计');

    console.log('V5.7 T2 core closed-loop IPC E2E passed');
  } finally {
    while (originals.length) { const [object, key, value] = originals.pop(); object[key] = value; }
    try { database?.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
