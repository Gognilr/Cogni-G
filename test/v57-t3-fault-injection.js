'use strict';

/*
 * V5.7 T3：故障注入矩阵。
 *
 * 约束：业务断言均通过已注册的 IPC handler 触发；本文件只在边界处注入
 * 下游故障（例如 SQLite 驱动返回 SQLITE_BUSY），不以 Repository 调用冒充闭环。
 * 运行：npx electron test/v57-t3-fault-injection.js
 */
const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

function runEvidence(root, name, file) {
  const result = childProcess.spawnSync(process.execPath, [path.join(root, 'test', file)], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000,
  });
  assert.strictEqual(result.status, 0, `${name} failed:\n${result.stdout}\n${result.stderr}`);
  return { name, file, outcome: 'passed', detail: (result.stdout || '').trim().split(/\r?\n/).pop() || 'exit 0' };
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-t3-fault-'));
  const originalHandle = ipcMain.handle;
  let database;
  let context;
  const matrix = [];
  try {
    // 这些独立测试都以 Electron + IPC 注册执行，分别保留其业务故障夹具，避免
    // 为了汇总而改写业务测试的断言。
    matrix.push(runEvidence(root, '规则异常/离线规则复核回滚', 'v57-w4-offline-gateway.js'));
    matrix.push(runEvidence(root, '状态并发、CAS 与幂等', 'v57-w5-workflow-concurrency.js'));
    matrix.push(runEvidence(root, 'Hash 篡改/Manifest 原子回滚', 'v57-w4-offline-gateway.js'));
    matrix.push(runEvidence(root, 'FK 孤儿/只读修复态', 'v57-w6-integrity-repair.js'));
    matrix.push(runEvidence(root, 'safeStorage 不可用/备份密码 envelope', 'v57-s5-local-protection.js'));

    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 't3.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { backupService } = require(path.join(root, 'dist', 'services', 'backup-service'));
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { promptTemplateRepository } = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository'));
    const { graphRepository } = require(path.join(root, 'dist', 'repositories', 'graph-repository'));
    const { externalModelCallService } = require(path.join(root, 'dist', 'services', 'external-model-call-service'));
    const { mlBridgeService } = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const runtimeMode = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));

    const ownerId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('t3-owner','T3 Owner','x','operator')").run().lastInsertRowid);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,target_summary)
      VALUES ('T3-BUSY','T3 busy','process_optimization','decision_finalized','T3 Owner',?,'T3')`).run(ownerId).lastInsertRowid);
    const recommendationId = Number(db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status)
      VALUES (?,'T3-BUSY-R','adjustment','quality','goal','field','f','F','increase','accepted')`).run(taskId).lastInsertRowid);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    context.setCurrentUser({ id: ownerId, username: 't3-owner', display_name: 'T3 Owner', role: 'operator' });
    require(path.join(root, 'dist', 'main', 'ipc', 'rule')).registerRuleHandlers(context.createIpcContext());
    require(path.join(root, 'dist', 'main', 'ipc', 'model')).registerModelHandlers(context.createIpcContext());
    require(path.join(root, 'dist', 'main', 'ipc', 'system')).registerSystemHandlers(context.createIpcContext());
    ipcMain.handle = originalHandle;

    // 生产模式下该工艺没有 active 且资格证据完整的注册模型：从真实 model IPC 进入后不得尝试 ML。
    // 外发确认仍独立 fail-closed；这条回归防止以后把无模型又改回主链阻断。
    if (!promptTemplateRepository.getActiveTemplate('target_achievement')) {
      db.prepare("INSERT INTO prompt_templates (template_code,template_name,task_type,model_type,is_default,active_version_no,enabled) VALUES ('T3_TPL','T3 模板','target_achievement',NULL,1,'1',1)").run();
      db.prepare("INSERT INTO prompt_template_versions (template_code,version_no,role_prompt,task_prompt,data_prompt,reasoning_prompt,output_prompt,created_by) VALUES ('T3_TPL','1','role','task','{{context}}','reason','json','test')").run();
    }
    // 图谱作用域必须与任务的 process_code 一致；仅写 parentAreaCode 会让
    // I1/G3 的 fail-closed 过滤排除该节点，导致“离线 ML”反例未真正进入 IPC。
    graphRepository.addNode({ displayName: 'T3 节点', nodeType: 'unit', nodeCode: 'T3-NODE', parentAreaCode: 'T3', parentStageCode: 'T3', processCode: 'T3_PROCESS' });
    const mlTask = taskRepository.createTask({ task_name: 'T3 ML offline', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'T3 Owner', creator_user_id: ownerId, target_summary: 'offline' });
    db.prepare("UPDATE analysis_tasks SET process_code='T3_PROCESS' WHERE id=?").run(mlTask.id);
    runtimeMode.switchMode('PRODUCTION', { name: 'V5.7 T3 production model gate' });
    externalModelCallService.setConfig({ endpoint_url: 'http://127.0.0.1:1', timeout_ms: 1000 });
    const originalPredict = mlBridgeService.predict;
    let mlPredictCalls = 0;
    mlBridgeService.predict = async () => { mlPredictCalls++; const error = new Error('ML service offline'); error.code = 'ECONNREFUSED'; throw error; };
    const mlToken = capabilityManager.issue('model:callExternalModel', ownerId);
    const mlResult = await handlers.get('model:callExternalModel')({ sender: { id: 1 } }, mlTask.id, 'spoofed', mlToken);
    mlBridgeService.predict = originalPredict;
    assert.strictEqual(mlResult.success, false);
    assert.strictEqual(mlResult.decision_evidence.ml_status, 'not_used');
    assert.strictEqual(mlResult.decision_evidence.first_rule_status, 'not_applicable');
    assert.ok(mlResult.decision_evidence.reason_codes.includes('ML_NO_QUALIFIED_MODEL'));
    assert.strictEqual(mlResult.decision_evidence.decision_allowed, false);
    assert.strictEqual(mlPredictCalls, 0, '没有合格注册模型时侧车不可用也不应被探测');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM recommendations WHERE task_id=?').get(mlTask.id).n), 0);
    matrix.push({ name: '无合格模型跳过 ML、外发确认独立阻断', file: 'model:callExternalModel', outcome: 'passed', detail: '真实 IPC 证据为 not_used；ML 未调用，未外发或保存建议' });

    // SQLite_BUSY 作为驱动边界故障注入：必须由真实 workflow IPC 触发 rollback，
    // 不能留下 feedback、状态推进或工作流日志。此处模拟的是数据库驱动抛错而非锁等待性能测试。
    const writeAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = () => {
      const error = new Error('database is locked');
      error.code = 'SQLITE_BUSY';
      throw error;
    };
    let busyError = null;
    try {
      await handlers.get('workflow:submitExecutionFeedback')({}, {
        task_id: taskId, recommendation_id: recommendationId,
        actual_execution_note: 'busy injection', actual_result_summary: 'must rollback',
        idempotency_key: 't3-sqlite-busy', expected_task_status: 'decision_finalized',
      });
    } catch (error) { busyError = error; }
    auditRepository.writeAuditLog = writeAudit;
    assert(busyError && busyError.code === 'SQLITE_BUSY', 'SQLITE_BUSY 必须透传为失败，不能伪造成功');
    assert.strictEqual(db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(taskId).task_status, 'decision_finalized');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM execution_feedbacks WHERE task_id=?').get(taskId).n), 0);
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM workflow_action_logs WHERE entity_id=? AND action='submit_execution_feedback'").get(taskId).n), 0);
    matrix.push({ name: 'SQLite_BUSY 反馈事务回滚', file: 'workflow:submitExecutionFeedback', outcome: 'passed', detail: 'IPC 抛 SQLITE_BUSY；反馈、状态、日志均回滚' });

    // 备份文件写到一半（仅四字节长度字段）时，走真实 backup:verify IPC，必须阻断，
    // 且验证操作本身不写入备份历史/业务表。
    const partial = path.join(dir, 'interrupted.cdbenc');
    fs.writeFileSync(partial, Buffer.from([0, 0, 0, 32]));
    const auditBefore = Number(db.prepare('SELECT COUNT(*) n FROM audit_logs').get().n);
    const verify = handlers.get('backup:verify')({}, partial);
    assert.strictEqual(verify.valid, false, '中断备份不得被识别为可恢复文件');
    assert.match(verify.error, /过小|不完整|格式无效|体积超出读取上限/);
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM audit_logs').get().n), auditBefore, '失败验证不得伪造备份历史或审计写入');
    assert.strictEqual(backupService.verifyBackupIntegrity(partial).valid, false);
    matrix.push({ name: '备份中断/部分文件阻断', file: 'backup:verify', outcome: 'passed', detail: 'IPC 返回 valid=false，未写入备份历史' });

    console.log('V5.7 T3 fault-injection matrix passed');
    console.log(JSON.stringify(matrix, null, 2));
  } finally {
    ipcMain.handle = originalHandle;
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).then(() => app.quit()).catch(error => {
  console.error(error);
  // ⚠ 必须用 app.exit(1)：Electron 下 app.quit() 会吞掉 process.exitCode，
  // 断言失败也会以 exit 0 收场，导致本测试段在 verify 链中形同虚设（2026-07-18 实测确认）。
  app.exit(1);
});
