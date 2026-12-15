'use strict';

/*
 * V5.7 T2（V6.0 Q5 外科手术）：核心闭环 E2E（隔离 SQLite + 真实 preload 契约 + IPC handler）。
 *
 * 业务写入均经 task/rule/modelRegistry handler；推荐记录以 SQL 建立夹具，避免把 repository 直调
 * 伪装成端到端流程。DOE/实验设计中心已 Q3 退役、其表 Q4 删除，原 T2 的 DOE 因子写入与实验→训练
 * 作业链路整体移除；M3 模型发布链改由直接构造的通用训练证据（model_training_runs）驱动，仍完整跑通
 * 注册→验证→审批→激活与审计闭环。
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
    // V6.7 J38 推翻了 V5.7 R2 的「registerCandidate 已从 preload 退役」：那次退役正是
    // 「能力在、入口没有」的成因——模型注册在真客户环境因此不可达（死层第四次）。
    // 断言就地升级成守住修复：它必须**在** preload 里，而不是必须不在。
    assert(preload.includes("'modelRegistry:registerCandidate'"), 'V6.7 J38：模型注册必须桥到 renderer，摘出 preload 会让这条链重新变成死层');
    // Q113/Q114: the decision screen reads historical snapshots; it must
    // never run a new rule check to populate an old decision.
    for (const retired of ['rule:checkMLOutput','rule:checkRestored']) {
      assert(!preload.includes(retired), '退役的规则重算入口不得恢复：'+retired);
    }
    for (const channel of ['task:create', 'audit:listDecisionSnapshots', 'recommendation:decide', 'workflow:submitExecutionFeedback',
      'modelRegistry:validate', 'modelRegistry:approve', 'modelRegistry:activate']) {
      // modelRegistry:registerCandidate 在上面单独断言（J38 起它必须公开）。
      assert(preload.includes(`'${channel}'`), `preload 必须公开 ${channel}`);
    }
    assert(!/recommendationRepository\./.test(preload), 'preload 不得暴露 repository');

    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'core-e2e.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));
    const capability = require(dist('main', 'ipc-capabilities')).capabilityManager;
    const addUser = db.prepare('INSERT INTO users (username,display_name,password_hash,role) VALUES (?,?,?,?)');
    const operatorId = Number(addUser.run('t2-owner', 'T2 Owner', 'x', 'operator').lastInsertRowid);
    const peerId = Number(addUser.run('t2-peer', 'T2 Peer', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('t2-admin', 'T2 Admin', 'x', 'admin').lastInsertRowid);
    const validatorId = Number(addUser.run('t2-validator', 'T2 Validator', 'x', 'admin').lastInsertRowid);
    const activatorId = Number(addUser.run('t2-activator', 'T2 Activator', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role) => ({ id, username, display_name, role });
    context.setCurrentUser(actor(operatorId, 't2-owner', 'T2 Owner', 'operator'));

    // Register真实主进程 handler；invoke 只是 Electron IPC 的 in-process test transport。
    replace(ipcMain, 'handle', (channel, handler) => {
      assert(!handlers.has(channel), `重复 IPC handler: ${channel}`); handlers.set(channel, handler);
    });
    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'task')).registerTaskHandlers(ctx);
    require(dist('main', 'ipc', 'rule')).registerRuleHandlers(ctx);
    require(dist('main', 'ipc', 'audit')).registerAuditHandlers(ctx);
    require(dist('main', 'ipc', 'model-registry')).registerModelRegistryHandlers(ctx);
    const invoke = async (channel, ...args) => {
      assert(preload.includes("'"+channel+"'"), '只调用在用公开 IPC：'+channel);
      const handler = handlers.get(channel); assert(handler, `缺失 handler: ${channel}`); return handler({}, ...args);
    };

    // 1) renderer/preload -> task IPC -> repository/service -> DB；创建者由会话而非载荷决定。
    const task = await invoke('task:create', {
      task_name: 'T2 核心闭环', task_type: 'process_optimization', task_source: 'manual',
      confidentiality_level: 'internal', target_summary: 'T2 E2E', process_code: 't2_pc', creator_name: 'forged',
    });
    assert.strictEqual(task.creator_user_id, operatorId);
    assert.strictEqual(task.creator_name, 'forged', '显示名兼容载荷，但归属必须取会话 user_id');
    const taskId = task.id;
    // No snapshot means no historical verdict. Seed only the analysis
    // artifact; the read is through the same public IPC as the decision page.
    const readHistory = () => invoke('audit:listDecisionSnapshots', taskId);
    assert.deepStrictEqual(await readHistory(), []);
    const history = JSON.stringify([{rule_code:'T2-NOTE',violation_level:'SOFT_WARNING'}]);
    db.prepare("INSERT INTO decision_snapshots (snapshot_id,task_id,triggered_rules) VALUES ('T2-SNAP',?,?)").run(taskId,history);
    const stored = db.prepare('SELECT * FROM decision_snapshots WHERE task_id=?').all(taskId);
    assert.strictEqual(stored.length,1);
    assert.strictEqual(stored[0].triggered_rules,history);
    assert.deepStrictEqual(await readHistory(),stored);
    context.setCurrentUser(actor(peerId, 't2-peer', 'T2 Peer', 'operator'));
    await assert.rejects(readHistory,e=>e.errorCode==='ENTITY_ACCESS_DENIED');
    context.setCurrentUser(actor(operatorId, 't2-owner', 'T2 Owner', 'operator'));
    assert.deepStrictEqual(await readHistory(),stored);
    assert.deepStrictEqual(db.prepare('SELECT * FROM decision_snapshots WHERE task_id=?').all(taskId),stored);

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

    // 2) M3 模型发布链：以直接构造的通用训练证据（model_training_runs，validated + 真收据）驱动，
    //    注册候选 -> 验证 -> 审批 -> 激活，全部经真实 modelRegistry IPC + 一次性 capability。
    context.setCurrentUser(actor(adminId, 't2-admin', 'T2 Admin', 'admin'));
    const governance = require(dist('services', 'governance-service')).governanceService;
    const grantor = { userId: adminId, name: 'T2 Admin', role: 'admin' };
    governance.grantAccess(grantor, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 't2_pc' },
    });
    const snapshot = JSON.stringify({ schema_version: 1, process_code: 't2_pc', measurements: [{ sample_id: 1, field_code: 'calcination_temp', value_number: 1300 }, { sample_id: 1, field_code: 'prod_needle_coke_true_density', value_number: 2.16 }] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const runId = 'training-run-t2';
    const paths = { snapshot_path: '/real/ml/version_snapshots/701.json', artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/xgb_model_t2.pkl'] } };
    const metrics = { status: { prod_needle_coke_true_density: { r2: 0.9, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.9 } }, version: { version_id: 701, training_run_id: runId, sample_count: 1, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
    const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
    const candidateId = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('t2_pc','FEEDBACK','feedback:t2',?,?,'consumed','T2 Admin')").run(snapshot, sha).lastInsertRowid);
    const evidenceId = Number(db.prepare(`INSERT INTO model_training_runs
      (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
      VALUES (?,'t2_pc','LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'T2 Admin')`).run(
      candidateId, runId, JSON.stringify({ feature_field_codes: ['calcination_temp'], target_field_codes: ['prod_needle_coke_true_density'], model_type: 'xgboost' }),
      snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), adminId,
    ).lastInsertRowid);

    const model = await invoke('modelRegistry:registerCandidate', evidenceId);
    assert.strictEqual(model.ok, true, model.errorMsg);
    const modelId = model.data.id;
    assert.match(model.data.model_version, /^m3-t2_pc-[a-f0-9]{16}$/, '模型版本必须是不可变证据哈希');
    governance.grantAccess(grantor, validatorId, 'MODEL_VALIDATOR', {
      action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {},
    });
    governance.grantAccess(grantor, validatorId, 'MODEL_VALIDATOR', {
      action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {},
    });
    governance.grantAccess(grantor, activatorId, 'MODEL_ACTIVATOR', {
      action: 'ACTIVATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: {},
    });
    context.setCurrentUser(actor(validatorId, 't2-validator', 'T2 Validator', 'admin'));
    assert.strictEqual((await invoke('modelRegistry:validate', modelId)).data.status, 'validated');
    const approve = await invoke('modelRegistry:approve', modelId, 'T2 审批通过', capability.issue('model.registry.approve', validatorId));
    assert.strictEqual(approve.data.status, 'approved');
    context.setCurrentUser(actor(activatorId, 't2-activator', 'T2 Activator', 'admin'));
    const active = await invoke('modelRegistry:activate', modelId, 'T2 激活', capability.issue('model.registry.activate', activatorId));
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
