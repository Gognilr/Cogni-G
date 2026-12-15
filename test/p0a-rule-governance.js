'use strict';

/*
 * 2026-07-28 P0-A：规则治理权限、原子导入与审计同事务回归。
 * 真实 Electron IPC handler + 隔离 SQLite；文件解析器由同一服务的 previewRows 覆盖。
 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function expectCode(result, code) {
  assert(result && result.ok === false, `应返回失败：${code}`);
  assert.strictEqual(result.errorCode, code, `错误码应为 ${code}`);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p0a-rule-'));
  const originalHandle = ipcMain.handle;
  let database;
  let context;
  try {
    const capSource = fs.readFileSync(path.join(root, 'src', 'main', 'ipc-capabilities.ts'), 'utf8');
    const authSource = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'auth.ts'), 'utf8');
    const preloadSource = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const pageSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-rules-center.js'), 'utf8');
    const casePageSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-case-review.js'), 'utf8');
    for (const channel of [
      'rule:createConstraintRule',
      'rule:updateConstraintRule',
      'rule:deleteConstraintRule',
      'rule:confirmDraftRule',
      'rule:ignoreDraftRule',
      'rule:importConstraintRules',
    ]) {
      assert(
        capSource.includes(`'${channel}': { auth: 'admin'`),
        `${channel} 必须声明 admin policy`,
      );
    }
    assert(authSource.includes("'rule.expression.edit'"), 'create/update 的 rule.expression.edit token 必须仅 admin 可申请');
    for (const channel of [
      'rule:deleteConstraintRule', 'rule:confirmDraftRule', 'rule:ignoreDraftRule', 'rule:importConstraintRules',
    ]) assert(authSource.includes(`'${channel}'`), `${channel} 必须只能由 admin 申请 token`);
    assert(preloadSource.includes('previewConstraintRulesImport'));
    assert(preloadSource.includes('ignoreDraftRule: (ruleId: number, capabilityToken?: string)'));
    assert(pageSource.includes("requestCapabilityToken('rule:importConstraintRules'"));
    assert(pageSource.includes('escapeHtml(item.message'));
    for (const channel of [
      'rule:deleteExpertExperience',
      'rule:deleteExpressionRule',
      'rule:markCaseAsGoldenTask',
    ]) {
      assert(capSource.includes(`'${channel}': { auth: 'admin'`), `${channel} must be admin-only`);
      assert(authSource.includes(`'${channel}'`), `${channel} must be issuable only by admin`);
    }
    for (const channel of [
      'industrialLimits:upsert',
      'industrialLimits:delete',
      'industrialLimits:setEnabled',
    ]) {
      assert(capSource.includes(`'${channel}': { auth: 'admin'`), `${channel} must be admin-only`);
    }
    assert(authSource.includes("'industrialLimits.edit'"), 'industrialLimits.edit must be admin-only');
    assert(preloadSource.includes('upsert: (params: unknown, capabilityToken?: string)'));
    assert(preloadSource.includes('delete: (paramCode: string, capabilityToken?: string)'));
    assert(preloadSource.includes('setEnabled: (paramCode: string, enabled: boolean, capabilityToken?: string)'));
    assert(preloadSource.includes('markCaseAsGoldenTask: (caseId: number, capabilityToken?: string)'));
    assert(pageSource.includes("'industrialLimits.edit'"), 'industrial limits renderer must request a token');
    assert(casePageSource.includes("'rule:markCaseAsGoldenTask'"), 'case review renderer must request a token');

    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'p0a.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const { capabilityManager, HIGH_RISK_OPS } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { ruleRepository } = require(path.join(root, 'dist', 'repositories', 'rule-repository'));
    const { industrialLimitsRepository } = require(
      path.join(root, 'dist', 'repositories', 'industrial-limits-repository'),
    );
    const { expressionRuleService } = require(
      path.join(root, 'dist', 'services', 'expression-rule-service'),
    );
    const { constraintRuleGovernanceService } = require(
      path.join(root, 'dist', 'services', 'constraint-rule-governance-service'),
    );

    for (const op of [
      'rule.expression.edit',
      'rule:deleteConstraintRule',
      'rule:confirmDraftRule',
      'rule:ignoreDraftRule',
      'rule:importConstraintRules',
      'rule:deleteExpertExperience',
      'rule:deleteExpressionRule',
      'rule:markCaseAsGoldenTask',
      'industrialLimits.edit',
    ]) {
      assert(HIGH_RISK_OPS.has(op), `${op} 必须可签发一次性 capability`);
    }

    const addUser = db.prepare(
      'INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)',
    );
    const operatorId = Number(addUser.run('p0a-op', 'P0A Operator', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('p0a-admin', 'P0A Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, displayName, role) => ({
      id,
      username,
      display_name: displayName,
      role,
    });
    const adminUser = actor(adminId, 'p0a-admin', 'P0A Admin', 'admin');
    const operatorUser = actor(operatorId, 'p0a-op', 'P0A Operator', 'operator');

    const makeRule = code => ({
      rule_code: code,
      rule_name: code,
      rule_type: 'parameter_limit',
      target_scope_type: 'metric',
      target_scope_code: 'P0A_TEMP',
      trigger_expression: 'P0A_TEMP > 100',
      lower_bound: null,
      upper_bound: 100,
      priority_level: 'high',
      hit_action: 'block',
      rule_description: 'P0-A fixture',
      enabled: true,
    });
    const addDraft = (code, fingerprint) => Number(db.prepare(`
      INSERT INTO constraint_rules
        (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
         trigger_expression, lower_bound, upper_bound, priority_level, hit_action,
         rule_description, enabled, source)
      VALUES (?, ?, 'forbidden_adjustment', 'metric', 'P0A_TEMP',
              'P0A_TEMP increase', NULL, NULL, 'medium', 'warn', ?, 0, 'auto_from_rejection')
    `).run(code, code, `P0-A draft [fp:${fingerprint}]`).lastInsertRowid);

    const deleteRule = ruleRepository.createConstraintRule(makeRule('P0A_DELETE'));
    const updateRule = ruleRepository.createConstraintRule(makeRule('P0A_UPDATE'));
    const confirmId = addDraft('P0A_CONFIRM', 'a1b2c3d4');
    const ignoreId = addDraft('P0A_IGNORE', 'b1c2d3e4');

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    context.setCurrentUser(adminUser);
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'rule')).registerRuleHandlers(ctx);
    require(path.join(root, 'dist', 'main', 'ipc', 'audit')).registerAuditHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert.strictEqual(typeof handler, 'function', `handler 未注册：${channel}`);
      return handler({}, ...args);
    };

    const validImportRow = makeRule('P0A_IMPORT_OK');
    const fileSha = 'a'.repeat(64);
    const validPreview = constraintRuleGovernanceService.previewRows(
      [validImportRow],
      { name: 'p0a-rules.xlsx', sha256: fileSha },
      ctx.actor(),
    );
    assert(validPreview.valid && validPreview.preview_id);

    // operator / 非法角色：四个 mutation 全部在 token 消费和数据库写入前拒绝。
    const beforeOperatorCount = Number(db.prepare('SELECT COUNT(*) AS n FROM constraint_rules').get().n);
    context.setCurrentUser(operatorUser);
    for (const [channel, args] of [
      ['rule:createConstraintRule', [makeRule('P0A_OPERATOR_CREATE'), 'forged']],
      ['rule:updateConstraintRule', [updateRule.id, { enabled: false }, 'forged']],
      ['rule:deleteConstraintRule', [deleteRule.id, 'forged']],
      ['rule:confirmDraftRule', [confirmId, 'forged']],
      ['rule:ignoreDraftRule', [ignoreId, 'forged']],
      ['rule:importConstraintRules', [validPreview.preview_id, 'forged']],
    ]) {
      expectCode(await invoke(channel, ...args), 'UNAUTHORIZED');
    }
    assert.strictEqual(
      Number(db.prepare('SELECT COUNT(*) AS n FROM constraint_rules').get().n),
      beforeOperatorCount,
      'operator 拒绝不得改变规则集合',
    );
    assert.strictEqual(ruleRepository.getConstraintRuleDetail(updateRule.id).enabled, 1, 'operator 不得修改规则');
    context.setCurrentUser(actor(operatorId, 'p0a-invalid', 'P0A Invalid', 'auditor'));
    expectCode(await invoke('rule:deleteConstraintRule', deleteRule.id, 'forged'), 'UNAUTHORIZED');

    context.setCurrentUser(adminUser);
    // 切换会话会清空预览 token，但服务端预览仍绑定 admin userId，可继续确认。
    for (const [channel, args] of [
      ['rule:createConstraintRule', [makeRule('P0A_NO_TOKEN_CREATE')]],
      ['rule:updateConstraintRule', [updateRule.id, { enabled: false }]],
      ['rule:deleteConstraintRule', [deleteRule.id]],
      ['rule:confirmDraftRule', [confirmId]],
      ['rule:ignoreDraftRule', [ignoreId]],
      ['rule:importConstraintRules', [validPreview.preview_id]],
    ]) {
      expectCode(await invoke(channel, ...args), 'CAPABILITY_REQUIRED');
    }

    // schema 在 capability 之前校验，非法 ID 不消费合法 token。
    const schemaToken = capabilityManager.issue('rule:deleteConstraintRule', adminId);
    expectCode(await invoke('rule:deleteConstraintRule', 1.5, schemaToken), 'SCHEMA_VALIDATION_FAILED');
    assert(capabilityManager.isValid(schemaToken, 'rule:deleteConstraintRule'));
    capabilityManager.clearAll();

    const createSchemaToken = capabilityManager.issue('rule.expression.edit', adminId);
    expectCode(
      await invoke('rule:createConstraintRule', { ...makeRule('P0A_BAD_CREATE'), rule_type: 'invalid' }, createSchemaToken),
      'SCHEMA_VALIDATION_FAILED',
    );
    assert(capabilityManager.isValid(createSchemaToken, 'rule.expression.edit'), 'create 非法 schema 不得消费 token');
    capabilityManager.clearAll();
    const updateSchemaToken = capabilityManager.issue('rule.expression.edit', adminId);
    expectCode(
      await invoke('rule:updateConstraintRule', updateRule.id, { lower_bound: 200 }, updateSchemaToken),
      'SCHEMA_VALIDATION_FAILED',
    );
    assert(capabilityManager.isValid(updateSchemaToken, 'rule.expression.edit'), 'update 合并后非法 schema 不得消费 token');
    capabilityManager.clearAll();

    // 错 token、过期 token和单次重放。
    const wrongToken = capabilityManager.issue('rule:confirmDraftRule', adminId);
    expectCode(await invoke('rule:deleteConstraintRule', deleteRule.id, wrongToken), 'CAPABILITY_REQUIRED');
    assert(capabilityManager.isValid(wrongToken, 'rule:confirmDraftRule'), '错 op 不应消费其它 op token');
    capabilityManager.clearAll();

    const realNow = Date.now;
    const issuedAt = realNow();
    const expiredToken = capabilityManager.issue('rule:ignoreDraftRule', adminId);
    Date.now = () => issuedAt + 31_000;
    try {
      expectCode(await invoke('rule:ignoreDraftRule', ignoreId, expiredToken), 'CAPABILITY_EXPIRED');
    } finally {
      Date.now = realNow;
    }

    // 非法 rule_type / expression / 文件内重复 code：全量行级错误，整批零写入。
    const beforeInvalid = Number(db.prepare('SELECT COUNT(*) AS n FROM constraint_rules').get().n);
    const invalidPreview = constraintRuleGovernanceService.previewRows(
      [
        { ...makeRule('P0A_BAD_TYPE'), rule_type: 'not_a_rule_type' },
        { ...makeRule('P0A_BAD_EXPR'), trigger_expression: '' },
        makeRule('P0A_DUP_FILE'),
        makeRule('P0A_DUP_FILE'),
      ],
      { name: 'p0a-invalid.xlsx', sha256: 'b'.repeat(64) },
      ctx.actor(),
    );
    assert.strictEqual(invalidPreview.valid, false);
    assert.strictEqual(invalidPreview.preview_id, null);
    assert(invalidPreview.errors.some(error => error.row === 2 && error.errorCode === 'SCHEMA_VALIDATION_FAILED'));
    assert(invalidPreview.errors.some(error => error.row === 3 && error.errorCode === 'SCHEMA_VALIDATION_FAILED'));
    assert(invalidPreview.errors.some(error => error.row === 5 && error.errorCode === 'DUPLICATE_RULE_CODE'));
    assert.strictEqual(
      Number(db.prepare('SELECT COUNT(*) AS n FROM constraint_rules').get().n),
      beforeInvalid,
      '任一非法行时默认整批零写入',
    );
    const validationAudit = db.prepare(
      "SELECT detail_json FROM audit_logs WHERE action_code='CONSTRAINT_RULES_IMPORT_VALIDATION_FAILED' ORDER BY id DESC LIMIT 1",
    ).get();
    assert(validationAudit, '非法导入必须写审计');
    const validationDetail = JSON.parse(validationAudit.detail_json);
    assert.strictEqual(validationDetail.file_sha256, 'b'.repeat(64));
    assert(validationDetail.failures.length >= 3);

    // 审计失败必须回滚业务写：创建、修改、删除与整批导入各覆盖一次。
    const rollbackRule = ruleRepository.createConstraintRule(makeRule('P0A_AUDIT_ROLLBACK_DELETE'));
    const originalWriteAuditLog = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = () => { throw new Error('P0A injected audit failure'); };
    try {
      const rollbackCreateToken = capabilityManager.issue('rule.expression.edit', adminId);
      expectCode(
        await invoke('rule:createConstraintRule', makeRule('P0A_AUDIT_ROLLBACK_CREATE'), rollbackCreateToken),
        'RULE_MUTATION_FAILED',
      );
      assert(!db.prepare("SELECT 1 FROM constraint_rules WHERE rule_code='P0A_AUDIT_ROLLBACK_CREATE'").get(), '审计失败后创建必须回滚');

      const rollbackUpdateToken = capabilityManager.issue('rule.expression.edit', adminId);
      expectCode(
        await invoke('rule:updateConstraintRule', updateRule.id, { enabled: false }, rollbackUpdateToken),
        'RULE_MUTATION_FAILED',
      );
      assert.strictEqual(ruleRepository.getConstraintRuleDetail(updateRule.id).enabled, 1, '审计失败后修改必须回滚');

      const rollbackDeleteToken = capabilityManager.issue('rule:deleteConstraintRule', adminId);
      expectCode(
        await invoke('rule:deleteConstraintRule', rollbackRule.id, rollbackDeleteToken),
        'RULE_MUTATION_FAILED',
      );
      assert(ruleRepository.getConstraintRuleDetail(rollbackRule.id), '审计失败后删除必须回滚');

      const rollbackImportToken = capabilityManager.issue('rule:importConstraintRules', adminId);
      expectCode(
        await invoke('rule:importConstraintRules', validPreview.preview_id, rollbackImportToken),
        'RULE_IMPORT_FAILED',
      );
      assert(!db.prepare("SELECT 1 FROM constraint_rules WHERE rule_code='P0A_IMPORT_OK'").get());
    } finally {
      auditRepository.writeAuditLog = originalWriteAuditLog;
    }

    // 合法导入原子成功；token 不能重放；审计保留文件哈希与逐行成功/失败明细。
    const importToken = capabilityManager.issue('rule:importConstraintRules', adminId);
    const imported = await invoke('rule:importConstraintRules', validPreview.preview_id, importToken);
    assert.strictEqual(imported.ok, true);
    assert.strictEqual(imported.data.imported, 1);
    assert(db.prepare("SELECT 1 FROM constraint_rules WHERE rule_code='P0A_IMPORT_OK'").get());
    expectCode(
      await invoke('rule:importConstraintRules', validPreview.preview_id, importToken),
      'CAPABILITY_REQUIRED',
    );
    const importAudit = db.prepare(
      "SELECT detail_json, entry_hash FROM audit_logs WHERE action_code='CONSTRAINT_RULES_IMPORTED' ORDER BY id DESC LIMIT 1",
    ).get();
    const importDetail = JSON.parse(importAudit.detail_json);
    assert.strictEqual(importDetail.file_sha256, fileSha);
    assert.strictEqual(importDetail.successes.length, 1);
    assert.deepStrictEqual(importDetail.failures, []);
    assert(/^[0-9a-f]{64}$/.test(importAudit.entry_hash));

    // 合法创建/修改必须各自消费一次性 token，并与审计哈希链同事务提交。
    const createToken = capabilityManager.issue('rule.expression.edit', adminId);
    const createdResult = await invoke('rule:createConstraintRule', makeRule('P0A_CREATE_OK'), createToken);
    assert.strictEqual(createdResult.ok, true);
    const createdRule = createdResult.data;
    expectCode(
      await invoke('rule:createConstraintRule', makeRule('P0A_CREATE_REPLAY'), createToken),
      'CAPABILITY_REQUIRED',
    );
    const updateToken = capabilityManager.issue('rule.expression.edit', adminId);
    const updatedResult = await invoke(
      'rule:updateConstraintRule',
      createdRule.id,
      { enabled: false, rule_description: 'P0-A updated' },
      updateToken,
    );
    assert.strictEqual(updatedResult.ok, true);
    assert.strictEqual(ruleRepository.getConstraintRuleDetail(createdRule.id).enabled, 0);

    // 合法删除、确认、忽略均写入哈希链。
    const deleteToken = capabilityManager.issue('rule:deleteConstraintRule', adminId);
    assert.strictEqual((await invoke('rule:deleteConstraintRule', deleteRule.id, deleteToken)).ok, true);
    // Q073：管理员的一次性授权不能替代同工艺来源与结构化禁调条件。
    const rejectedConfirmation = async id => {
      const token = capabilityManager.issue('rule:confirmDraftRule', adminId);
      expectCode(await invoke('rule:confirmDraftRule', id, token), 'RULE_MUTATION_FAILED');
      assert.strictEqual(ruleRepository.getConstraintRuleDetail(id).enabled, 0);
      assert(!db.prepare("SELECT 1 FROM audit_logs WHERE action_code='CONSTRAINT_RULE_DRAFT_CONFIRMED' AND action_target_id=?").get(id));
    };
    await rejectedConfirmation(confirmId); // 旧手填指纹没有可验证的来源。

    const pc = 'P0A_OWNER_PC';
    const field = 'P0A_OWNER_METRIC';
    db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES(?,?)').run(pc, pc);
    db.prepare('INSERT INTO field_dictionary(field_code,field_name,process_code) VALUES(?,?,?)').run(field, field, pc);
    for (let i = 1; i <= 3; i++) {
      const taskId = db.prepare("INSERT INTO analysis_tasks(task_code,task_name,task_type,creator_name,target_summary,process_code) " +
        "VALUES (?,?,'current_optimization','P0A','fixture',?)").run('P0A_SRC_' + i, 'P0A source ' + i, pc).lastInsertRowid;
      db.prepare("INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text," +
        "action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status) " +
        "VALUES (?,?,'process_param','quality_target','fixture','metric',?,?,'increase','rejected')")
        .run(taskId, 'P0A_REJ_' + i, field, field);
    }
    const { recommendationRepository } = require(path.join(root, 'dist', 'repositories', 'recommendation-repository'));
    const patterns = recommendationRepository.aggregateRejectionPatterns(8, { processCode: pc, fieldCodes: [field] });
    assert.strictEqual(ruleRepository.checkAndSeedRejectionDrafts(patterns, pc), 1);
    const scopedId = db.prepare("SELECT id FROM constraint_rules WHERE source='auto_from_rejection' AND target_scope_code=?").get(field).id;
    const provenance = ruleRepository.getConstraintRuleDetail(scopedId).rejection_evidence;
    assert.strictEqual(provenance.source_task_count, 3);
    assert.strictEqual(provenance.source_recommendation_count, 3);
    await rejectedConfirmation(scopedId); // 有可核对的来源，尚未绑定。
    const bindToken = capabilityManager.issue('rule.expression.edit', adminId);
    const bound = await invoke('rule:updateConstraintRule', scopedId, {
      binding_form: 'forbidden', binding: { fields: [field], max_change: 1, direction: 'increase' },
    }, bindToken);
    assert.strictEqual(bound.ok, true);
    assert.strictEqual(ruleRepository.getConstraintRuleDetail(scopedId).enabled, 0);
    const confirmToken = capabilityManager.issue('rule:confirmDraftRule', adminId);
    assert.strictEqual((await invoke('rule:confirmDraftRule', scopedId, confirmToken)).ok, true);
    assert.strictEqual(capabilityManager.isValid(confirmToken, 'rule:confirmDraftRule'), false);
    const confirmed = ruleRepository.getConstraintRuleDetail(scopedId);
    assert.strictEqual(confirmed.enabled, 1);
    assert.strictEqual(confirmed.source, 'manual');
    const ignoreToken = capabilityManager.issue('rule:ignoreDraftRule', adminId);
    assert.strictEqual((await invoke('rule:ignoreDraftRule', ignoreId, ignoreToken)).ok, true);
    assert.strictEqual(ruleRepository.getConstraintRuleDetail(ignoreId), null);
    assert(db.prepare("SELECT 1 FROM rejected_rule_fingerprints WHERE fingerprint='b1c2d3e4'").get());

    // P0-A affiliated rule and industrial-limit write entry hardening.
    const insertExperience = code => Number(db.prepare(`
      INSERT INTO expert_experiences
        (experience_code, experience_title, experience_type, recommended_action,
         experience_body, owner_expert_name, enabled)
      VALUES (?, ?, 'optimization', 'hold', 'fixture', 'P0A', 1)
    `).run(code, code).lastInsertRowid);
    const insertCase = code => {
      const taskId = Number(db.prepare(`
        INSERT INTO analysis_tasks
          (task_code, task_name, task_type, creator_name, target_summary)
        VALUES (?, ?, 'optimization', 'P0A', 'fixture')
      `).run(`TASK_${code}`, `TASK_${code}`).lastInsertRowid);
      return Number(db.prepare(`
        INSERT INTO case_reviews
          (linked_task_id, case_code, case_name, case_type, golden_flag, result_summary)
        VALUES (?, ?, ?, 'success', 0, 'fixture')
      `).run(taskId, code, code).lastInsertRowid);
    };
    // The protected expression is global, so its referenced field must belong to the common dictionary.
    db.prepare('INSERT INTO field_dictionary(field_code,field_name,process_code) VALUES(?,?,NULL)').run('P0A_TEMP','P0A common observation');
    db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES(?,?),(?,?)')
      .run('P0A_EXPR_SCOPE_A','P0A A','P0A_EXPR_SCOPE_B','P0A B');
    db.prepare('INSERT INTO field_dictionary(field_code,field_name,process_code) VALUES(?,?,?)')
      .run('P0A_EXPR_OWNED','P0A scoped observation','P0A_EXPR_SCOPE_A');
    for(const process_code of [null,'P0A_EXPR_SCOPE_B']){
      const before=db.prepare('SELECT COUNT(*) n FROM expression_rules').get().n;
      assert.throws(()=>expressionRuleService.save({name:'must not persist',process_code,
        expr:{t:'bin',op:'>',l:{t:'field',code:'P0A_EXPR_OWNED'},r:{t:'const',v:0}},severity:'hard'}),e=>e.errorCode==='EXPR_FIELD_SCOPE');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM expression_rules').get().n,before);
    }
    const insertExpression = name => expressionRuleService.save({
      name,
      expr: {
        t: 'bin',
        op: '>',
        l: { t: 'field', code: 'P0A_TEMP' },
        r: { t: 'const', v: 100 },
      },
      severity: 'hard',
      enabled: true,
    }).id;
    const rowExists = (table, id) => Boolean(
      db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(id),
    );
    const limitRow = code => db.prepare(
      'SELECT param_code,param_name,min_value,max_value,unit,enabled FROM industrial_limits WHERE param_code=?',
    ).get(code);

    const protectedExperienceId = insertExperience('P0A_EXP_PROTECTED');
    const protectedExpressionId = insertExpression('P0A expression protected');
    const protectedCaseId = insertCase('P0A_CASE_PROTECTED');
    industrialLimitsRepository.upsertLimit('P0A_LIMIT_PROTECTED', 'Protected', 0, 100, 'C');

    // Operators cannot mutate any affiliated-rule or industrial-limit endpoint.
    context.setCurrentUser(operatorUser);
    for (const [channel, args] of [
      ['rule:deleteExpertExperience', [protectedExperienceId, 'forged']],
      ['rule:deleteExpressionRule', [protectedExpressionId, 'forged']],
      ['rule:markCaseAsGoldenTask', [protectedCaseId, 'forged']],
      ['industrialLimits:upsert', [{
        param_code: 'P0A_LIMIT_OPERATOR',
        param_name: 'Operator',
        min_value: 0,
        max_value: 1,
      }, 'forged']],
      ['industrialLimits:delete', ['P0A_LIMIT_PROTECTED', 'forged']],
      ['industrialLimits:setEnabled', ['P0A_LIMIT_PROTECTED', false, 'forged']],
    ]) {
      expectCode(await invoke(channel, ...args), 'UNAUTHORIZED');
    }
    assert(rowExists('expert_experiences', protectedExperienceId));
    assert(rowExists('expression_rules', protectedExpressionId));
    assert.strictEqual(
      db.prepare('SELECT golden_flag FROM case_reviews WHERE id=?').get(protectedCaseId).golden_flag,
      0,
    );
    assert.strictEqual(limitRow('P0A_LIMIT_PROTECTED').enabled, 1);
    assert.strictEqual(limitRow('P0A_LIMIT_OPERATOR'), undefined);

    // A token is actor-bound. Wrong-user attempts do not consume it, and login
    // switching invalidates a previously issued token.
    context.setCurrentUser(adminUser);
    const wrongActorToken = capabilityManager.issue('rule:deleteExpertExperience', operatorId);
    expectCode(
      await invoke('rule:deleteExpertExperience', protectedExperienceId, wrongActorToken),
      'CAPABILITY_ACTOR_MISMATCH',
    );
    expectCode(
      await invoke('rule:deleteExpertExperience', protectedExperienceId, wrongActorToken),
      'CAPABILITY_ACTOR_MISMATCH',
    );
    const switchedToken = capabilityManager.issue('rule:deleteExpertExperience', adminId);
    context.setCurrentUser(operatorUser);
    context.setCurrentUser(adminUser);
    expectCode(
      await invoke('rule:deleteExpertExperience', protectedExperienceId, switchedToken),
      'CAPABILITY_REQUIRED',
    );

    // Strict input validation happens before one-shot capability consumption.
    const badExpertIdToken = capabilityManager.issue('rule:deleteExpertExperience', adminId);
    expectCode(
      await invoke('rule:deleteExpertExperience', 1.5, badExpertIdToken),
      'SCHEMA_VALIDATION_FAILED',
    );
    assert(capabilityManager.isValid(badExpertIdToken, 'rule:deleteExpertExperience'));
    capabilityManager.clearAll();
    const badLimitToken = capabilityManager.issue('industrialLimits.edit', adminId);
    expectCode(await invoke('industrialLimits:upsert', {
      param_code: 'P0A_BAD_LIMIT',
      param_name: 'Bad',
      min_value: 0,
      max_value: 1,
      unexpected: true,
    }, badLimitToken), 'SCHEMA_VALIDATION_FAILED');
    assert(capabilityManager.isValid(badLimitToken, 'industrialLimits.edit'));
    capabilityManager.clearAll();
    const badEnabledToken = capabilityManager.issue('industrialLimits.edit', adminId);
    expectCode(
      await invoke('industrialLimits:setEnabled', 'P0A_LIMIT_PROTECTED', 'false', badEnabledToken),
      'SCHEMA_VALIDATION_FAILED',
    );
    assert(capabilityManager.isValid(badEnabledToken, 'industrialLimits.edit'));
    capabilityManager.clearAll();

    // Affected-row checks are explicit and stable.
    for (const [channel, args, op] of [
      ['rule:deleteExpertExperience', [99999991], 'rule:deleteExpertExperience'],
      ['rule:deleteExpressionRule', [99999992], 'rule:deleteExpressionRule'],
      ['rule:markCaseAsGoldenTask', [99999993], 'rule:markCaseAsGoldenTask'],
      ['industrialLimits:delete', ['P0A_LIMIT_MISSING'], 'industrialLimits.edit'],
      ['industrialLimits:setEnabled', ['P0A_LIMIT_MISSING', false], 'industrialLimits.edit'],
    ]) {
      const token = capabilityManager.issue(op, adminId);
      expectCode(await invoke(channel, ...args, token), 'NOT_FOUND');
    }

    // Business rows, auto-registration and hash-chain audit are one transaction.
    const rollbackExperienceId = insertExperience('P0A_EXP_ROLLBACK');
    const rollbackExpressionId = insertExpression('P0A expression rollback');
    const rollbackCaseId = insertCase('P0A_CASE_ROLLBACK');
    industrialLimitsRepository.upsertLimit('P0A_LIMIT_ROLLBACK', 'Rollback', 0, 100, 'C');
    const configCountBeforeRollback = Number(
      db.prepare('SELECT COUNT(*) AS n FROM configuration_change_sets').get().n,
    );
    const originalAffiliatedAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = () => { throw new Error('P0A affiliated audit failure'); };
    try {
      const expToken = capabilityManager.issue('rule:deleteExpertExperience', adminId);
      expectCode(
        await invoke('rule:deleteExpertExperience', rollbackExperienceId, expToken),
        'RULE_MUTATION_FAILED',
      );
      assert(rowExists('expert_experiences', rollbackExperienceId));

      const expressionToken = capabilityManager.issue('rule:deleteExpressionRule', adminId);
      expectCode(
        await invoke('rule:deleteExpressionRule', rollbackExpressionId, expressionToken),
        'RULE_MUTATION_FAILED',
      );
      assert(rowExists('expression_rules', rollbackExpressionId));

      const caseToken = capabilityManager.issue('rule:markCaseAsGoldenTask', adminId);
      expectCode(
        await invoke('rule:markCaseAsGoldenTask', rollbackCaseId, caseToken),
        'RULE_MUTATION_FAILED',
      );
      assert.strictEqual(
        db.prepare('SELECT golden_flag FROM case_reviews WHERE id=?').get(rollbackCaseId).golden_flag,
        0,
      );

      const upsertToken = capabilityManager.issue('industrialLimits.edit', adminId);
      expectCode(await invoke('industrialLimits:upsert', {
        param_code: 'P0A_LIMIT_ROLLBACK',
        param_name: 'Changed',
        min_value: -50,
        max_value: 200,
        unit: 'K',
      }, upsertToken), 'INDUSTRIAL_LIMIT_MUTATION_FAILED');
      assert.strictEqual(limitRow('P0A_LIMIT_ROLLBACK').param_name, 'Rollback');
      assert.strictEqual(limitRow('P0A_LIMIT_ROLLBACK').min_value, 0);
      assert.strictEqual(limitRow('P0A_LIMIT_ROLLBACK').max_value, 100);

      const enabledToken = capabilityManager.issue('industrialLimits.edit', adminId);
      expectCode(
        await invoke('industrialLimits:setEnabled', 'P0A_LIMIT_ROLLBACK', false, enabledToken),
        'INDUSTRIAL_LIMIT_MUTATION_FAILED',
      );
      assert.strictEqual(limitRow('P0A_LIMIT_ROLLBACK').enabled, 1);

      const deleteLimitToken = capabilityManager.issue('industrialLimits.edit', adminId);
      expectCode(
        await invoke('industrialLimits:delete', 'P0A_LIMIT_ROLLBACK', deleteLimitToken),
        'INDUSTRIAL_LIMIT_MUTATION_FAILED',
      );
      assert(limitRow('P0A_LIMIT_ROLLBACK'));
      assert.strictEqual(
        Number(db.prepare('SELECT COUNT(*) AS n FROM configuration_change_sets').get().n),
        configCountBeforeRollback,
        'audit failure must also roll back auto-registration',
      );
    } finally {
      auditRepository.writeAuditLog = originalAffiliatedAudit;
    }

    // 低风险动作仍可直接成功；G4 受管规则/极值直写必须回滚，且 capability 仍是一次性。
    const successExperienceId = insertExperience('P0A_EXP_SUCCESS');
    const successExpressionId = insertExpression('P0A expression success');
    const successCaseId = insertCase('P0A_CASE_SUCCESS');
    const successExpToken = capabilityManager.issue('rule:deleteExpertExperience', adminId);
    assert.strictEqual(
      (await invoke('rule:deleteExpertExperience', successExperienceId, successExpToken)).ok,
      true,
    );
    expectCode(
      await invoke('rule:deleteExpertExperience', protectedExperienceId, successExpToken),
      'CAPABILITY_REQUIRED',
    );
    // V6.4 R3（负责人 2026-08-13 裁定「高风险配置不走变更集」）：直改是正式路径。
    // 本组断言原先守的是"高风险直删必被阻断并回滚"，判据随裁定改向——
    // 守的能力从「拒绝」变成「成功落库且留下 APPLIED 变更集快照」。
    // 注意上方审计注入段（rollback 组）的同名断言**不受影响**，那验的是
    // "审计失败必须回滚业务写"，与本裁定无关。
    const successExpressionToken = capabilityManager.issue('rule:deleteExpressionRule', adminId);
    assert.strictEqual(
      (await invoke('rule:deleteExpressionRule', successExpressionId, successExpressionToken)).ok,
      true,
      'R3：表达式规则直删应成功',
    );
    assert(!db.prepare('SELECT 1 FROM expression_rules WHERE id=?').get(successExpressionId),
      'R3：直删成功后真相行必须消失');
    assert(db.prepare(
      "SELECT 1 FROM configuration_change_items WHERE configuration_domain='RULE' AND target_key=?",
    ).get(String(successExpressionId)), 'R3：直改必须留下 APPLIED 变更集快照');
    expectCode(
      await invoke('rule:deleteExpressionRule', protectedExpressionId, successExpressionToken),
      'CAPABILITY_REQUIRED',
    );
    const successCaseToken = capabilityManager.issue('rule:markCaseAsGoldenTask', adminId);
    assert.strictEqual(
      (await invoke('rule:markCaseAsGoldenTask', successCaseId, successCaseToken)).ok,
      true,
    );
    expectCode(
      await invoke('rule:markCaseAsGoldenTask', protectedCaseId, successCaseToken),
      'CAPABILITY_REQUIRED',
    );
    assert.strictEqual(
      db.prepare('SELECT golden_flag FROM case_reviews WHERE id=?').get(successCaseId).golden_flag,
      1,
    );

    const successLimitToken = capabilityManager.issue('industrialLimits.edit', adminId);
    assert.strictEqual((await invoke('industrialLimits:upsert', {
      param_code: 'P0A_LIMIT_SUCCESS',
      param_name: 'Success',
      min_value: -10,
      max_value: 90,
      unit: 'C',
    }, successLimitToken)).ok, true, 'R3：工业限值直改 upsert 应成功');
    assert(limitRow('P0A_LIMIT_SUCCESS'), 'R3：upsert 成功后必须留下业务行');
    expectCode(await invoke('industrialLimits:upsert', {
      param_code: 'P0A_LIMIT_REPLAY',
      param_name: 'Replay',
      min_value: 0,
      max_value: 1,
    }, successLimitToken), 'CAPABILITY_REQUIRED');
    // 补位 INSERT 已删除：upsert 改判为成功后该行已真实存在，再插入会主键冲突。
    const successEnabledToken = capabilityManager.issue('industrialLimits.edit', adminId);
    assert.strictEqual(
      (await invoke('industrialLimits:setEnabled', 'P0A_LIMIT_SUCCESS', false, successEnabledToken)).ok,
      true,
      'R3：工业限值直接启停应成功',
    );
    assert.strictEqual(limitRow('P0A_LIMIT_SUCCESS').enabled, 0,
      'R3：启停成功后 enabled 必须落到 0');
    const successDeleteLimitToken = capabilityManager.issue('industrialLimits.edit', adminId);
    assert.strictEqual(
      (await invoke('industrialLimits:delete', 'P0A_LIMIT_SUCCESS', successDeleteLimitToken)).ok,
      true,
      'R3：工业限值直接删除应成功',
    );
    assert.strictEqual(limitRow('P0A_LIMIT_SUCCESS'), undefined, 'R3：删除成功后业务行必须消失');

    for (const action of [
      'CONSTRAINT_RULE_CREATED',
      'CONSTRAINT_RULE_UPDATED',
      'CONSTRAINT_RULE_DELETED',
      'CONSTRAINT_RULE_DRAFT_CONFIRMED',
      'CONSTRAINT_RULE_DRAFT_IGNORED',
      'CONSTRAINT_RULES_IMPORTED',
      'EXPERT_EXPERIENCE_DELETED',
      'CASE_REVIEW_MARKED_GOLDEN',
    ]) {
      const row = db.prepare(
        'SELECT entry_hash FROM audit_logs WHERE action_code=? ORDER BY id DESC LIMIT 1',
      ).get(action);
      assert(row && /^[0-9a-f]{64}$/.test(row.entry_hash), `${action} 必须进入哈希链`);
    }
    const chain = auditRepository.verifyChain();
    assert.strictEqual(chain.ok, true, `审计哈希链应完整：${JSON.stringify(chain)}`);

    console.log('P0-A rule governance regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
