'use strict';

/* V5.7 S3: global rule/knowledge writes require admin plus one-time step-up. */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function expectThrown(fn, messagePattern) {
  let caught = null;
  let result = null;
  try { result = await fn(); } catch (error) { caught = error; }
  const message = caught && caught.message
    ? caught.message
    : result && result.ok === false
      ? result.errorMsg
      : '';
  assert(caught || (result && result.ok === false), 'expected authorization error');
  assert(messagePattern.test(String(message)), `unexpected authorization error: ${message}`);
}

async function expectResultCode(fn, code, label = '') {
  const result = await fn();
  assert.strictEqual(result.ok, false, label);
  assert.strictEqual(result.errorCode, code, label);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s3-rule-'));
  let database;
  let context;
  let ruleRepository;
  let mlBridgeService;
  const originals = {};
  const originalHandle = ipcMain.handle;
  try {
    const preloadSource = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const rulesPageSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-rules-center.js'), 'utf8');
    const experiencePageSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-experience-center.js'), 'utf8');
    const casePageSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-case-review.js'), 'utf8');
    const preloadContracts = [
      "createConstraintRule: (data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:createConstraintRule', data, capabilityToken)",
      "updateConstraintRule: (ruleId: number, data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:updateConstraintRule', ruleId, data, capabilityToken)",
      "createExpertExperience: (data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:createExpertExperience', data, capabilityToken)",
      "updateExpertExperience: (expId: number, data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:updateExpertExperience', expId, data, capabilityToken)",
      "updateCaseReview: (caseId: number, data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:updateCaseReview', caseId, data, capabilityToken)",
      "deleteCaseReview: (caseId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:deleteCaseReview', caseId, capabilityToken)",
    ];
    preloadContracts.forEach(contract => assert(preloadSource.includes(contract), `missing preload contract: ${contract}`));
    assert(rulesPageSource.includes("currentUserInfo.role !== 'admin'"));
    assert(rulesPageSource.includes("requestCapabilityToken('rule.expression.edit'"));
    assert(rulesPageSource.includes('createConstraintRule(data, token)'));
    assert(rulesPageSource.includes('updateConstraintRule(ruleId, data, token)'));
    assert(rulesPageSource.includes('updateConstraintRule(ruleId, { enabled: !currentEnabled }, token)'));
    assert(rulesPageSource.includes('function _rulesWriteFailed') && rulesPageSource.includes('if (!res || res.ok !== false) return false'));
    assert(experiencePageSource.includes("currentUserInfo.role !== 'admin'"));
    assert(experiencePageSource.includes("requestCapabilityToken('rule:deleteExpertExperience'"));
    assert(experiencePageSource.includes('createExpertExperience(data, token)'));
    assert(experiencePageSource.includes('updateExpertExperience(expId, { enabled: newEnabled }, token)'));
    assert(experiencePageSource.includes('function _experienceWriteFailed') && experiencePageSource.includes('if (!res || res.ok !== false) return false'));
    assert(casePageSource.includes("currentUserInfo.role !== 'admin'"));
    assert(casePageSource.includes("requestCapabilityToken('rule:deleteExpertExperience'"));
    assert(casePageSource.includes('updateCaseReview(caseId, { golden_flag: false }, token)'));
    assert(casePageSource.includes('updateCaseReview(caseId, { enabled: !!currentlyDisabled }, token)'));
    assert(casePageSource.includes('deleteCaseReview(caseId, token)'));
    assert(casePageSource.includes('function _caseKnowledgeWriteFailed') && casePageSource.includes('if (!res || res.ok !== false) return false'));

    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's3-rule.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const { capabilityManager, HIGH_RISK_OPS } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    assert(HIGH_RISK_OPS.has('rule.expression.edit'), 'rule.expression.edit must remain an issuable capability');
    assert(HIGH_RISK_OPS.has('rule:deleteExpertExperience'), 'knowledge edit step-up capability must remain issuable');
    ruleRepository = require(path.join(root, 'dist', 'repositories', 'rule-repository')).ruleRepository;
    mlBridgeService = require(path.join(root, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const operatorId = Number(addUser.run('s3-rule-op', 'S3 Rule Operator', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s3-rule-admin', 'S3 Rule Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, displayName, role) => ({ id, username, display_name: displayName, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES ('S3-RULE-TASK', 'S3 Rule Task', 'process_optimization', 'S3 Rule Admin', ?, 'fixture')`);
    const taskId = Number(addTask.run(adminId).lastInsertRowid);

    const constraintInput = code => ({
      rule_code: code,
      rule_name: code,
      rule_type: 'safety_boundary',
      target_scope_type: 'metric',
      target_scope_code: 'TEMP_S3',
      trigger_expression: 'value > 100',
      lower_bound: null,
      upper_bound: 100,
      priority_level: 'high',
      hit_action: 'block',
      rule_description: 'S3 fixture',
      enabled: true,
    });
    const expertInput = code => ({
      experience_code: code,
      experience_title: code,
      experience_type: 'tuning',
      applicability_scope: 'ALL',
      applicable_process_code: null,
      recommended_action: 'hold temperature',
      experience_body: 'S3 fixture experience',
      owner_expert_name: 'S3 Expert',
      enabled: true,
    });
    const baseRule = ruleRepository.createConstraintRule(constraintInput('S3-BASE-RULE'));
    const baseExpert = ruleRepository.createExpertExperience(expertInput('S3-BASE-EXP'));
    // T09：未反馈或没有完整决策分歧的任务不生成复盘。权限正例用真实可建档的偏差案例。
    assert.strictEqual(ruleRepository.createCaseReviewFromTask(taskId), null);
    db.prepare("UPDATE analysis_tasks SET task_status='feedback_completed' WHERE id=?").run(taskId);
    assert.strictEqual(ruleRepository.createCaseReviewFromTask(taskId), null);
    db.prepare("INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text," +
      "action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status) " +
      "VALUES (?,'S3-REC','process_param','quality_target','fixture','metric','TEMP_S3','S3','increase','partially_accepted')")
      .run(taskId);
    const baseCase = ruleRepository.createCaseReviewFromTask(taskId);
    assert(baseCase);
    assert.strictEqual(baseCase.case_type, 'deviation');
    assert.strictEqual(baseCase.golden_flag, 0);
    assert.strictEqual(ruleRepository.createCaseReviewFromTask(taskId), null);
    const deleteCaseId = Number(db.prepare(`INSERT INTO case_reviews
      (linked_task_id, case_code, case_name, case_type, golden_flag, result_summary)
      VALUES (?, 'S3-DELETE-CASE', 'S3 delete case', 'success', 0, 'fixture')`).run(taskId).lastInsertRowid);
    const deleteCase = ruleRepository.getCaseReviewDetail(deleteCaseId);
    assert(baseCase && deleteCase);

    const counters = {
      createConstraintRule: 0,
      updateConstraintRule: 0,
      createExpertExperience: 0,
      updateExpertExperience: 0,
      updateCaseReview: 0,
      deleteCaseReview: 0,
      bbn: 0,
    };
    for (const name of Object.keys(counters).filter(name => name !== 'bbn')) {
      originals[name] = ruleRepository[name];
      ruleRepository[name] = (...args) => {
        counters[name]++;
        return originals[name].apply(ruleRepository, args);
      };
    }
    originals.updateBbn = mlBridgeService.updateBbn;
    mlBridgeService.updateBbn = async (...args) => {
      counters.bbn++;
      return originals.updateBbn.apply(mlBridgeService, args);
    };

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `duplicate handler: ${channel}`);
      handlers.set(channel, handler);
    };
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'rule')).registerRuleHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `unregistered handler: ${channel}`);
      return handler({}, ...args);
    };

    const operations = [
      {
        channel: 'rule:createConstraintRule', op: 'rule.expression.edit', targetCounter: 'createConstraintRule',
        args: token => [constraintInput('S3-NEW-RULE'), token],
      },
      {
        channel: 'rule:updateConstraintRule', op: 'rule.expression.edit', targetCounter: 'updateConstraintRule',
        args: token => [baseRule.id, { rule_name: 'S3 updated rule' }, token],
      },
      {
        channel: 'rule:createExpertExperience', op: 'rule:deleteExpertExperience', targetCounter: 'createExpertExperience',
        args: token => [expertInput('S3-NEW-EXP'), token],
      },
      {
        channel: 'rule:updateExpertExperience', op: 'rule:deleteExpertExperience', targetCounter: 'updateExpertExperience',
        args: token => [baseExpert.id, { experience_title: 'S3 updated experience' }, token],
      },
      {
        channel: 'rule:updateCaseReview', op: 'rule:deleteExpertExperience', targetCounter: 'updateCaseReview',
        args: token => [baseCase.id, { review_summary: 'S3 reviewed' }, token],
      },
      {
        channel: 'rule:deleteCaseReview', op: 'rule:deleteExpertExperience', targetCounter: 'deleteCaseReview',
        args: token => [deleteCase.id, token],
      },
    ];

    // Unauthenticated and operator calls stop before token consumption and repository/DB mutation.
    for (const user of [null, actor(operatorId, 's3-rule-op', 'S3 Rule Operator', 'operator')]) {
      context.setCurrentUser(user);
      const denial = user ? /管理员|权限不足/ : /未认证|登录/;
      const beforeMalformed = { ...counters };
      await assert.doesNotReject(() => expectThrown(() => invoke('rule:createExpertExperience', {}), denial),
        'EXPERIENCE_AUTH_PRECEDES_SCHEMA_VALIDATION');
      await assert.doesNotReject(() => expectThrown(() => invoke('rule:updateExpertExperience', -1, null), denial),
        'EXPERIENCE_AUTH_PRECEDES_SCHEMA_VALIDATION');
      assert.deepStrictEqual(counters, beforeMalformed);
    }
    console.log('PASS EXPERIENCE_AUTH_PRECEDES_SCHEMA_VALIDATION');
    for (const operation of operations) {
      context.setCurrentUser(null);
      const unauthToken = capabilityManager.issue(operation.op, adminId);
      const beforeUnauth = { ...counters };
      await expectThrown(() => invoke(operation.channel, ...operation.args(unauthToken)), /未认证|登录/);
      assert.deepStrictEqual(counters, beforeUnauth);
      assert.strictEqual(capabilityManager.isValid(unauthToken, operation.op), false,
        '未登录状态不得把显式 userId 签发的 token 视为当前会话可用');

      context.setCurrentUser(actor(operatorId, 's3-rule-op', 'S3 Rule Operator', 'operator'));
      const operatorToken = capabilityManager.issue(operation.op, operatorId);
      const beforeOperator = { ...counters };
      await expectThrown(() => invoke(operation.channel, ...operation.args(operatorToken)), /管理员|权限不足/);
      assert.deepStrictEqual(counters, beforeOperator);
      assert.strictEqual(capabilityManager.isValid(operatorToken, operation.op), true, 'operator rejection must not consume token');
    }

    // Admin without step-up is rejected before any business repository/DB/BBN call.
    context.setCurrentUser(actor(adminId, 's3-rule-admin', 'S3 Rule Admin', 'admin'));
    for (const operation of operations) {
      capabilityManager.clearAll();
      const beforeNoToken = { ...counters };
      await expectResultCode(
        () => invoke(operation.channel, ...operation.args(undefined)),
        'CAPABILITY_REQUIRED',
        operation.channel,
      );
      assert.deepStrictEqual(counters, beforeNoToken);
    }

    // Admin plus the matching one-time capability can perform each explicitly scoped write.
    for (const operation of operations) {
      const token = capabilityManager.issue(operation.op, adminId);
      const beforeSuccess = counters[operation.targetCounter];
      const result = await invoke(operation.channel, ...operation.args(token));
      assert.notStrictEqual(result && result.ok, false, `${operation.channel} should succeed`);
      assert.strictEqual(counters[operation.targetCounter], beforeSuccess + 1);
      assert.strictEqual(capabilityManager.isValid(token, operation.op), false, 'step-up token must be single-use');
    }

    assert(db.prepare("SELECT 1 FROM constraint_rules WHERE rule_code='S3-NEW-RULE'").get());
    assert.strictEqual(db.prepare('SELECT rule_name FROM constraint_rules WHERE id=?').get(baseRule.id).rule_name, 'S3 updated rule');
    assert(db.prepare("SELECT 1 FROM expert_experiences WHERE experience_code='S3-NEW-EXP'").get());
    assert.strictEqual(db.prepare('SELECT experience_title FROM expert_experiences WHERE id=?').get(baseExpert.id).experience_title, 'S3 updated experience');
    assert.strictEqual(db.prepare('SELECT review_summary FROM case_reviews WHERE id=?').get(baseCase.id).review_summary, 'S3 reviewed');
    assert.strictEqual(db.prepare('SELECT 1 FROM case_reviews WHERE id=?').get(deleteCase.id), undefined);
    assert.strictEqual(counters.bbn, 0, 'scoped rule knowledge writes must not trigger BBN');

    console.log('V5.7 S3 rule admin/step-up regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try {
      if (ruleRepository) {
        for (const [name, fn] of Object.entries(originals)) {
          if (name !== 'updateBbn') ruleRepository[name] = fn;
        }
      }
      if (mlBridgeService && originals.updateBbn) mlBridgeService.updateBbn = originals.updateBbn;
    } catch (_) {}
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
  process.exit(1);
});
