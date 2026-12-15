'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { app } = require('electron');
const BetterSqlite = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const repositoryMutation = process.env.G3_REPOSITORY_MUTATION;
if (repositoryMutation) {
  const loadJavaScript = Module._extensions['.js'];
  const repositoryPath = path.join(root, 'dist', 'repositories', 'rule-repository.js');
  Module._extensions['.js'] = (module, filename) => {
    if (path.resolve(filename) !== repositoryPath) return loadJavaScript(module, filename);
    let compiledSource = fs.readFileSync(filename, 'utf8');
    const mutations = {
      process_filter: ["applicable_process_code=?", "applicable_process_code=COALESCE(applicable_process_code,?)"],
      null_as_all: ["(source_task_id IS NULL AND (applicability_scope='ALL' OR", "(source_task_id IS NULL AND ((applicability_scope='ALL' OR applicability_scope IS NULL) OR"],
      all_disabled: ["applicability_scope='ALL'", "applicability_scope='NEVER'"],
    };
    const mutation = mutations[repositoryMutation];
    assert.ok(mutation, `G3_UNKNOWN_REPOSITORY_MUTATION:${repositoryMutation}`);
    assert.ok(compiledSource.includes(mutation[0]), `G3_REPOSITORY_MUTATION_ANCHOR_MISSING:${repositoryMutation}`);
    compiledSource = compiledSource.replace(mutation[0], mutation[1]);
    module._compile(compiledSource, filename);
  };
}
const dir = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g3-explicit-scope-'));
const dbPath = path.join(dir, 'scope.db');
const dist = (...parts) => path.join(root, 'dist', ...parts);
const ipcSource = fs.readFileSync(path.join(root, 'src/main/ipc/rule.ts'), 'utf8');
const rendererSource = fs.readFileSync(path.join(root, 'src/renderer/pages/page-experience-center.js'), 'utf8');
const repositorySource = fs.readFileSync(path.join(root, 'src/repositories/rule-repository.ts'), 'utf8');
assert.match(ipcSource, /rule:createExpertExperience[\s\S]*?\.strict\(\)[\s\S]*?source_task_id:\s*null/,
  'G3_RENDERER_CANNOT_FORGE_SOURCE_TASK: create IPC must strictly parse and assign source id server-side');
const createPayload = rendererSource.slice(rendererSource.indexOf('var data = {', rendererSource.indexOf('window.submitExpForm')), rendererSource.indexOf('};', rendererSource.indexOf('var data = {', rendererSource.indexOf('window.submitExpForm'))));
assert.ok(!/source_task_id/.test(createPayload), 'G3_RENDERER_CANNOT_FORGE_SOURCE_TASK: renderer create payload must omit source_task_id');
assert.match(rendererSource, /未指定适用工艺，暂不参与分析/,
  'G3_UNSCOPED_EXPERIENCE_VISIBLE_WARNING');
assert.match(rendererSource, /exp\.editScope[\s\S]*?指定适用范围/,
  'G3_UNSCOPED_EXPERIENCE_HAS_SCOPE_ACTION');
console.log('PASS G3_RENDERER_CANNOT_FORGE_SOURCE_TASK');
console.log('PASS G3_UNSCOPED_EXPERIENCE_VISIBLE_WARNING');
console.log('PASS G3_UNSCOPED_EXPERIENCE_HAS_SCOPE_ACTION');
const processQuery = repositorySource.slice(repositorySource.indexOf('  listExpertExperiences('), repositorySource.indexOf('  private resolveExperienceScope('));
assert.doesNotMatch(processQuery, /applicability_scope\s+IS\s+NULL\s+OR/i, 'G3_UNSCOPED_NULL_NEVER_GLOBAL');
console.log('PASS G3_UNSCOPED_NULL_NEVER_GLOBAL');
assert.match(processQuery, /source_task_id\s+IS\s+NULL\s+AND\s+\(applicability_scope\s*=\s*'ALL'/i, 'G3_ALL_EXPLICITLY_SHARED');
console.log('PASS G3_ALL_EXPLICITLY_SHARED');
const uiContext = {
  window: {}, console, t: value => value, escapeHtml: value => String(value),
  gwAction: name => `data-action="${name}"`, gwRegisterActions: () => {},
  experienceTypeLabels: { parameter_control: '参数控制' }, _expProcesses: [{ process_code: 'g3_scope_a', process_name: '工艺甲' }],
  showDrawer: (title, body, footer) => { uiContext.drawer = { title, body, footer }; },
  showModal: (title, body, footer) => { uiContext.modal = { title, body, footer }; },
};
uiContext.gwAction.on = (event, name) => `data-action-${event}="${name}"`;
vm.runInNewContext(rendererSource, vm.createContext(uiContext), { filename: 'page-experience-center.js' });
uiContext._expProcesses = [{ process_code: 'g3_scope_a', process_name: '工艺甲' }];
uiContext.window._expStep = 1; uiContext.window._expData = {};
uiContext._expRenderStep();
assert.match(uiContext.drawer.body, /<option value="" selected>请选择适用范围<\/option>/, 'G3_CREATE_SCOPE_REQUIRES_EXPLICIT_CHOICE');
assert.doesNotMatch(uiContext.drawer.body, /<option value="ALL" selected>/, 'G3_CREATE_SCOPE_REQUIRES_EXPLICIT_CHOICE');
console.log('PASS G3_CREATE_SCOPE_REQUIRES_EXPLICIT_CHOICE');

app.setPath('userData', path.join(dir, 'userData'));
app.whenReady().then(async () => {
  let database;
  let probe;
  let failed = false;
  try {
    await uiContext.window.editExperienceScope(1, '', '');
    assert.match(uiContext.modal.body, /<option value="" selected>请选择适用范围<\/option>/, 'G3_EDIT_UNSCOPED_REQUIRES_EXPLICIT_CHOICE');
    assert.doesNotMatch(uiContext.modal.body, /<option value="ALL" selected>/, 'G3_EDIT_UNSCOPED_REQUIRES_EXPLICIT_CHOICE');
    assert.match(uiContext.modal.body, /<option value="PROCESS:g3_scope_a">工艺甲 · g3_scope_a<\/option>/, 'G3_EDIT_UNSCOPED_PROCESS_OPTION_AVAILABLE');
    console.log('PASS G3_EDIT_UNSCOPED_REQUIRES_EXPLICIT_CHOICE');
    console.log('PASS G3_EDIT_UNSCOPED_PROCESS_OPTION_AVAILABLE');
    process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
    database = require(dist('main', 'database'));
    const db = database.initDatabase(dbPath);
    const migrateV118 = require(dist('main', 'migrations', 'v118'));
    db.transaction(() => migrateV118.migrateV118ExperienceScope(db))();
    const repo = require(dist('repositories', 'rule-repository')).ruleRepository;
    db.prepare("INSERT OR IGNORE INTO process_defs(process_code,process_name,is_builtin) VALUES('g3_scope_a','工艺甲',1),('g3_scope_b','工艺乙',1)").run();
    const unscopedBefore = repo.countUnscopedManualExperiences({ enabled: true });
    db.prepare(`INSERT INTO expert_experiences(experience_code,experience_title,experience_type,recommended_action,experience_body,owner_expert_name,enabled)
      VALUES('G3-LEGACY-UNSCOPED','旧范围空白','parameter_control','legacy','legacy','测试',1)`).run();
    const legacyBefore = db.prepare("SELECT id,applicability_scope,applicable_process_code FROM expert_experiences WHERE experience_code='G3-LEGACY-UNSCOPED'").get();
    assert.equal(legacyBefore.applicability_scope, null, 'G3_V118_LEGACY_ROWS_REMAIN_UNSCOPED: migration must not backfill historical rows');
    assert.equal(repo.countUnscopedManualExperiences({ enabled: true }), unscopedBefore + 1, 'G3_UNSCOPED_COUNT_ENABLED_MANUAL_ONLY');
    assert.ok(!repo.listExpertExperiences({ enabled: true, process_code: 'g3_scope_a' }).some(row => row.experience_code === 'G3-LEGACY-UNSCOPED'),
      'G3_UNSCOPED_MANUAL_EXCLUDED_FROM_PROCESS');
    const create = (code, scope, process) => repo.createExpertExperience({
      experience_code: code, experience_title: code, experience_type: 'parameter_control',
      applicability_scope: scope, applicable_process_code: process,
      recommended_action: '动作', experience_body: '内容', owner_expert_name: '测试', enabled: true,
    });
    create('G3-PROCESS-A', 'PROCESS', 'g3_scope_a');
    create('G3-ALL', 'ALL', null);
    console.log('PASS G3_UNSCOPED_MANUAL_EXCLUDED_FROM_PROCESS');
    assert.ok(repo.listExpertExperiences({ process_code: 'g3_scope_a' }).some(row => row.experience_code === 'G3-PROCESS-A'),
      'G3_PROCESS_EXPLICITLY_SCOPED');
    assert.ok(!repo.listExpertExperiences({ process_code: 'g3_scope_b' }).some(row => row.experience_code === 'G3-PROCESS-A'),
      'G3_PROCESS_EXPLICIT_SCOPE_ISOLATED');
    assert.ok(repo.listExpertExperiences({ process_code: 'g3_scope_b' }).some(row => row.experience_code === 'G3-ALL'),
      'G3_ALL_EXPLICITLY_SHARED');
    console.log('PASS G3_PROCESS_EXPLICIT_SCOPE_ISOLATED');
    console.log('PASS G3_ALL_EXPLICITLY_SHARED');
    assert.throws(() => repo.createExpertExperience({
      experience_code: 'G3-MISSING-SCOPE', experience_title: 'missing', experience_type: 'parameter_control',
      recommended_action: '动作', experience_body: '内容', owner_expert_name: '测试', enabled: true,
    }), /必须显式选择/, 'G3_MANUAL_SCOPE_REQUIRED');
    console.log('PASS G3_MANUAL_SCOPE_REQUIRED');

    db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,creator_name,target_summary,process_code)
      VALUES('G3-SOURCE-TASK','来源任务','parameter_optimization','测试','目标','g3_scope_b')`).run();
    const taskId = Number(db.prepare("SELECT id FROM analysis_tasks WHERE task_code='G3-SOURCE-TASK'").get().id);
    const derived = repo.createExpertExperience({
      experience_code: 'G3-SOURCE-DERIVED', experience_title: 'derived', experience_type: 'parameter_control',
      applicability_scope: 'PROCESS', applicable_process_code: 'g3_scope_a', source_task_id: taskId,
      recommended_action: '动作', experience_body: '内容', owner_expert_name: '测试', enabled: true,
    });
    assert.equal(derived.applicability_scope, 'PROCESS');
    assert.equal(derived.applicable_process_code, 'g3_scope_b', 'G3_TASK_SCOPE_DERIVED_FROM_SOURCE');
    assert.ok(repo.listExpertExperiences({ process_code: 'g3_scope_b' }).some(row => row.experience_code === 'G3-SOURCE-DERIVED'));
    assert.ok(!repo.listExpertExperiences({ process_code: 'g3_scope_a' }).some(row => row.experience_code === 'G3-SOURCE-DERIVED'));
    console.log('PASS G3_TASK_SCOPE_DERIVED_FROM_SOURCE');
    assert.throws(() => repo.updateExpertExperience(derived.id, { applicability_scope: 'ALL', applicable_process_code: null }),
      /来源任务派生经验/, 'G3_SOURCE_SCOPE_CANNOT_BE_EDITED');
    console.log('PASS G3_SOURCE_SCOPE_CANNOT_BE_EDITED');
    assert.equal(repo.countUnscopedManualExperiences({ enabled: true }), unscopedBefore + 1);

    probe = new BetterSqlite(':memory:');
    probe.exec(`CREATE TABLE process_defs(process_code TEXT PRIMARY KEY);
      CREATE TABLE expert_experiences(id INTEGER PRIMARY KEY, experience_code TEXT);
      INSERT INTO expert_experiences(experience_code) VALUES('LEGACY');`);
    probe.transaction(() => migrateV118.migrateV118ExperienceScope(probe))();
    const legacyScope = probe.prepare("SELECT applicability_scope,applicable_process_code FROM expert_experiences WHERE experience_code='LEGACY'").get();
    assert.deepEqual(legacyScope, { applicability_scope: null, applicable_process_code: null }, 'G3_V118_LEGACY_ROWS_REMAIN_UNSCOPED');
    console.log('PASS G3_V118_LEGACY_ROWS_REMAIN_UNSCOPED');
    migrateV118.reverseV118ForTest(probe);
    assert.deepEqual(probe.prepare('PRAGMA table_info(expert_experiences)').all().map(x => x.name), ['id','experience_code'], 'G3_V118_REVERSE_EMPTY_SUCCEEDS');
    console.log('PASS G3_V118_REVERSE_EMPTY_SUCCEEDS');
    probe.transaction(() => migrateV118.migrateV118ExperienceScope(probe))();
    probe.prepare("UPDATE expert_experiences SET applicability_scope='ALL' WHERE experience_code='LEGACY'").run();
    assert.throws(() => migrateV118.reverseV118ForTest(probe), /explicit experience scope exists/, 'G3_V118_REVERSE_SCOPED_REFUSED');
    console.log('PASS G3_V118_REVERSE_SCOPED_REFUSED');
    probe.close(); probe = null;

    probe = new BetterSqlite(':memory:');
    probe.exec(`CREATE TABLE process_defs(process_code TEXT PRIMARY KEY);
      CREATE TABLE expert_experiences(id INTEGER PRIMARY KEY, experience_code TEXT, applicability_scope TEXT);
      INSERT INTO expert_experiences(experience_code,applicability_scope) VALUES('BAD','NOT_A_SCOPE');`);
    assert.throws(() => probe.transaction(() => migrateV118.migrateV118ExperienceScope(probe))(), /invalid explicit experience scope/,
      'G3_V118_FAILURE_ROLLS_BACK');
    assert.deepEqual(probe.prepare('PRAGMA table_info(expert_experiences)').all().map(x => x.name), ['id','experience_code','applicability_scope'],
      'G3_V118_FAILURE_ROLLS_BACK: failed migration must not leave the second added column');
    console.log('PASS G3_V118_FAILURE_ROLLS_BACK');
    probe.close(); probe = null;
    database.closeDatabase(); database = null;
  } catch (error) {
    failed = true;
    console.error('FAIL G3_EXPLICIT_SCOPE', error.stack || error);
  } finally {
    try { if (probe) probe.close(); } catch (error) { failed = true; console.error('FAIL G3_PROBE_CLEANUP', error.message); }
    try { if (database) database.closeDatabase(); } catch (error) { failed = true; console.error('FAIL G3_DB_CLEANUP', error.message); }
    try { await fs.promises.rm(dir, { recursive: true, force: true }); }
    catch (error) { failed = true; console.error('FAIL G3_SCRATCH_CLEANUP', error.message); }
    app.exit(failed ? 1 : 0);
  }
});
