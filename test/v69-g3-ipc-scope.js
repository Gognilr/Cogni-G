'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { app, ipcMain } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const SCRATCH_ROOT = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g3-ipc-scope-20261018');
const SCRATCH = fs.mkdtempSync(path.join(SCRATCH_ROOT, 'run-'));
process.env.TEMP = SCRATCH;
process.env.TMP = SCRATCH;
const DIST = (...parts) => path.join(ROOT, 'dist', ...parts);
const mutation = process.env.G3_IPC_MUTATION;
if (mutation) {
  const originalLoader = Module._extensions['.js'];
  const target = path.resolve(DIST('main', 'ipc', 'rule.js'));
  Module._extensions['.js'] = (loadedModule, filename) => {
    if (path.resolve(filename) !== target) return originalLoader(loadedModule, filename);
    let source = fs.readFileSync(filename, 'utf8');
    const mutations = {
      auth_bypass: [
        'try {\n            ctx.requireAuth();\n        }\n        catch (error) {\n            return (0, ipc_result_1.ipcErr)(ipc_result_1.IPC_ERROR_CODES.UNAUTHORIZED, error.message ||',
        'try {\n            /* G3 auth bypass mutation */\n        }\n        catch (error) {\n            return (0, ipc_result_1.ipcErr)(ipc_result_1.IPC_ERROR_CODES.UNAUTHORIZED, error.message ||',
      ],
      process_scope_bypass: [
        'return canReadProcess(experience.applicable_process_code);',
        'return true; // G3 PROCESS scope bypass mutation',
      ],
      source_task_scope_bypass: [
        'return canReadProcess(taskProcessById.get(experience.source_task_id));',
        'return true; // G3 source task scope bypass mutation',
      ],
    };
    const replacement = mutations[mutation];
    assert.ok(replacement, `G3_UNKNOWN_IPC_MUTATION:${mutation}`);
    assert.ok(source.includes(replacement[0]), `G3_IPC_MUTATION_ANCHOR_MISSING:${mutation}`);
    source = source.replace(replacement[0], replacement[1]);
    loadedModule._compile(source, filename);
  };
}

let database;
let failed = 0;
let passed = 0;
let oldHandle;
const handlers = new Map();
function check(name, action) {
  try { action(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}: ${error.stack || error}`); }
}

app.whenReady().then(() => {
  try {
    app.setPath('userData', SCRATCH);
    app.setPath('temp', SCRATCH);
    process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
    database = require(DIST('main', 'database'));
    const db = database.initDatabase(path.join(SCRATCH, 'g3-ipc-scope.db'));
    const now = new Date().toISOString();
    const processA = 'g3_ipc_scope_a';
    const processB = 'g3_ipc_scope_b';
    db.prepare(`INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1),(?,?,1)`)
      .run(processA, 'G3 IPC process A', processB, 'G3 IPC process B');

    const insertUser = db.prepare(`INSERT INTO users(username,display_name,password_hash,role,is_active,created_at)
      VALUES(?,?,? ,?,1,?)`);
    const adminId = Number(insertUser.run('g3-ipc-admin', 'G3 IPC admin', 'synthetic-hash', 'admin', now).lastInsertRowid);
    const operatorId = Number(insertUser.run('g3-ipc-operator', 'G3 IPC operator', 'synthetic-hash', 'operator', now).lastInsertRowid);
    db.prepare(`INSERT INTO user_access_scopes(user_id,plant_code,unit_code,process_code,granted_by_user_id,created_at)
      VALUES(?,NULL,NULL,?,?,?)`).run(operatorId, processA, adminId, now);

    const repo = require(DIST('repositories', 'rule-repository')).ruleRepository;
    const makeExperience = (code, scope, process, sourceTaskId = null) => repo.createExpertExperience({
      experience_code: code,
      experience_title: code,
      experience_type: 'parameter_control',
      applicability_scope: scope,
      applicable_process_code: process,
      source_task_id: sourceTaskId,
      recommended_action: '合成动作',
      experience_body: '合成经验内容',
      owner_expert_name: 'G3 IPC 合成专家',
      enabled: true,
    });
    const processAExperience = makeExperience('G3-IPC-PROCESS-A', 'PROCESS', processA);
    const processBExperience = makeExperience('G3-IPC-PROCESS-B', 'PROCESS', processB);
    const allExperience = makeExperience('G3-IPC-ALL', 'ALL', null);
    db.prepare(`INSERT INTO expert_experiences(experience_code,experience_title,experience_type,recommended_action,
      experience_body,owner_expert_name,enabled) VALUES('G3-IPC-LEGACY-NULL','legacy','parameter_control',
      '合成动作','合成经验内容','G3 IPC 合成专家',1)`).run();
    const unscopedExperience = db.prepare("SELECT id FROM expert_experiences WHERE experience_code='G3-IPC-LEGACY-NULL'").get();
    db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,creator_name,target_summary,process_code)
      VALUES('G3-IPC-SOURCE-A','来源A','parameter_optimization','测试','目标',?),
            ('G3-IPC-SOURCE-B','来源B','parameter_optimization','测试','目标',?),
            ('G3-IPC-SOURCE-NULL','无工艺来源','parameter_optimization','测试','目标',NULL)`).run(processA, processB);
    const taskA = Number(db.prepare("SELECT id FROM analysis_tasks WHERE task_code='G3-IPC-SOURCE-A'").get().id);
    const taskB = Number(db.prepare("SELECT id FROM analysis_tasks WHERE task_code='G3-IPC-SOURCE-B'").get().id);
    const taskNull = Number(db.prepare("SELECT id FROM analysis_tasks WHERE task_code='G3-IPC-SOURCE-NULL'").get().id);
    const sourceA = makeExperience('G3-IPC-SOURCE-EXP-A', 'PROCESS', processB, taskA);
    const sourceB = makeExperience('G3-IPC-SOURCE-EXP-B', 'PROCESS', processA, taskB);
    db.prepare(`INSERT INTO expert_experiences(experience_code,experience_title,experience_type,recommended_action,
      experience_body,owner_expert_name,enabled,source_task_id) VALUES('G3-IPC-SOURCE-EXP-NULL','无工艺来源经验',
      'parameter_control','合成动作','合成经验内容','G3 IPC 合成专家',1,?)`).run(taskNull);
    const sourceNull = db.prepare("SELECT id FROM expert_experiences WHERE experience_code='G3-IPC-SOURCE-EXP-NULL'").get();

    oldHandle = ipcMain.handle;
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    const current = { user: null };
    const ctx = {
      requireAuth() { if (!current.user) throw new Error('未认证，请先登录'); },
      requireAdmin() { if (!current.user || current.user.role !== 'admin') throw new Error('权限不足'); },
      currentUser() { if (!current.user) throw new Error('未认证，请先登录'); return current.user; },
    };
    require(DIST('main', 'ipc', 'rule')).registerRuleHandlers(ctx);
    ipcMain.handle = oldHandle;
    oldHandle = null;
    const listHandler = handlers.get('rule:listExpertExperiences');
    assert.equal(typeof listHandler, 'function', 'G3_IPC_LIST_HANDLER_REGISTERED');

    const unauthenticated = listHandler({}, undefined);
    check('G3_EXPERIENCE_LIST_REQUIRES_AUTH_WITHOUT_PROCESS_SCOPE', () => {
      assert.equal(unauthenticated && unauthenticated.ok, false, 'unauthenticated caller must not receive rows');
      assert.equal(unauthenticated.errorCode, 'UNAUTHORIZED');
    });
    const unauthenticatedNullScope = listHandler({}, { process_code: null });
    check('G3_EXPERIENCE_LIST_REQUIRES_AUTH_WITH_NULL_PROCESS_SCOPE', () => {
      assert.equal(unauthenticatedNullScope && unauthenticatedNullScope.ok, false, 'explicit null scope must not bypass authentication');
      assert.equal(unauthenticatedNullScope.errorCode, 'UNAUTHORIZED');
    });

    current.user = { id: operatorId, username: 'g3-ipc-operator', display_name: 'G3 IPC operator', role: 'operator' };
    const visible = listHandler({}, undefined);
    const visibleIds = new Set(Array.isArray(visible) ? visible.map(row => Number(row.id)) : []);
    check('G3_UNSCOPED_IPC_LIST_FILTERS_PROCESS_SCOPE', () => {
      assert.ok(visibleIds.has(processAExperience.id), 'own PROCESS scope should be visible');
      assert.ok(!visibleIds.has(processBExperience.id), 'other PROCESS scope must be hidden');
    });
    check('G3_UNSCOPED_IPC_LIST_PRESERVES_ALL_AND_NULL_MANUAL', () => {
      assert.ok(visibleIds.has(allExperience.id), 'explicit ALL remains visible to authenticated user');
      assert.ok(visibleIds.has(unscopedExperience.id), 'historical NULL scope remains visible for management');
    });
    check('G3_UNSCOPED_IPC_SOURCE_TASK_FILTERS_BY_TASK_PROCESS', () => {
      assert.ok(visibleIds.has(sourceA.id), 'source-task experience follows task process A');
      assert.ok(!visibleIds.has(sourceB.id), 'source-task experience from process B must be hidden');
    });

    check('G3_EXPLICIT_PROCESS_LIST_REQUIRES_GRANTED_SCOPE', () => {
      const denied = listHandler({}, { process_code: processB });
      assert.equal(denied && denied.ok, false);
      assert.equal(denied.errorCode, 'ENTITY_ACCESS_DENIED');
    });
    check('G3_EXPLICIT_NULL_SCOPE_DOES_NOT_EXPOSE_NULL_PROCESS_SOURCE_TASKS', () => {
      const nullScopeRows = listHandler({}, { process_code: null });
      assert.ok(Array.isArray(nullScopeRows));
      assert.ok(!nullScopeRows.some(row => Number(row.id) === Number(sourceNull.id)),
        'a source task without a real process is not globally visible');
    });
  } catch (error) {
    failed += 1;
    console.error(`FAIL G3_IPC_SCOPE_SETUP: ${error.stack || error}`);
  } finally {
    try { if (oldHandle) ipcMain.handle = oldHandle; } catch (error) { failed += 1; console.error(`FAIL G3_IPC_SCOPE_RESTORE: ${error.message}`); }
    try { if (database) database.closeDatabase(); } catch (error) { failed += 1; console.error(`FAIL G3_IPC_SCOPE_DB_CLOSE: ${error.message}`); }
    try {
      if (path.resolve(SCRATCH).toLowerCase().startsWith(path.resolve(SCRATCH_ROOT).toLowerCase() + path.sep)) {
        fs.rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      }
    } catch (error) { failed += 1; console.error(`FAIL G3_IPC_SCOPE_SCRATCH_CLEANUP: ${error.message}`); }
    console.log(`V69_G3_IPC_SCOPE passed=${passed} failed=${failed} total=${passed + failed}`);
    app.exit(failed ? 1 : 0);
  }
}).catch(error => {
  failed += 1;
  console.error(`FAIL G3_IPC_SCOPE_BOOT: ${error.stack || error}`);
  app.exit(1);
});
