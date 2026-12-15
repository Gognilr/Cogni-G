'use strict';

// 编译后：ELECTRON_RUN_AS_NODE=1 <electron> test/v70-w43-lab-verifier-grants.js
// 只替代 Electron 外壳和消息传输。真主进程会话、Argon2、策略、迁移、授权、ACL 与审计链。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const { randomUUID } = require('node:crypto');
const SQLite = require('better-sqlite3');
const migration = require('../dist/main/migrations/lab-verifier-grants');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-lab-grants-'));
const file = path.join(dir, 'synthetic.db');
const handlers = new Map();
const load = Module._load;
const shell = {
  app: { getPath: () => dir, getAppPath: () => path.resolve(__dirname, '..'), isPackaged: false },
  ipcMain: { handle(name, fn) { assert(!handlers.has(name)); handlers.set(name, fn); } },
};
Module._load = function (name, ...args) {
  return name === 'electron' ? shell : load.call(this, name, ...args);
};
const invoke = (channel, ...args) => handlers.get(channel)({}, ...args);
function ok(result) {
  assert.equal(result.ok, true, result.errorCode);
  return result.data;
}
function reject(result, code) {
  assert.equal(result.ok, false, '未拒绝');
  if (code) assert.equal(result.errorCode, code);
}
let database, context, db, passed = 0;
const pass = name => { passed++; console.log('PASS', passed, name); };

async function run() {
  const { upLabVerifierGrants: up, downLabVerifierGrants: down, verifyLabVerifierGrants: verify } = migration;
  const exists = conn => !!conn.prepare("SELECT 1 FROM sqlite_schema WHERE name='lab_verifier_grants'").get();
  const isolated = new SQLite(':memory:');
  isolated.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT, role TEXT, is_active INTEGER, account_kind TEXT, created_at TEXT);
    CREATE TABLE process_defs(process_code TEXT PRIMARY KEY, created_at TEXT);
    INSERT INTO users VALUES(1,'pre','admin',1,'human','earlier');
    CREATE INDEX ux_lab_verifier_open ON users(username)`);
  assert.throws(() => up(isolated));
  assert(!exists(isolated));
  assert.equal(isolated.prepare('SELECT username FROM users').get().username, 'pre');
  isolated.exec('DROP INDEX ux_lab_verifier_open');
  up(isolated); verify(isolated);
  assert.equal(isolated.prepare('SELECT COUNT(*) n FROM lab_verifier_grants').get().n, 0);
  isolated.exec('DROP INDEX ux_lab_verifier_open; CREATE UNIQUE INDEX ux_lab_verifier_open ON lab_verifier_grants(grant_id)');
  assert.throws(() => verify(isolated));
  down(isolated);
  assert(!exists(isolated));
  assert.equal(isolated.prepare("SELECT count(*) n FROM sqlite_schema WHERE name LIKE '%lab_verifier%'").get().n, 0);
  up(isolated); verify(isolated); isolated.close();
  pass('中途冲突同事务回滚，旧账号不补授权，同名错误索引拒绝，独立逆向及重装');

  database = require('../dist/main/database');
  context = require('../dist/main/ipc-context');
  const { assertEntityAccess } = require('../dist/main/entity-access-guard');
  const { assertLabVerifierScope } = require('../dist/services/lab-verifier-grant-service');
  const { capabilityManager } = require('../dist/main/ipc-capabilities');
  const { userRepository: users } = require('../dist/repositories/user-repository');
  const { settingsRepository: settings } = require('../dist/repositories/settings-repository');
  const { auditRepository: audit } = require('../dist/repositories/audit-repository');
  db = database.initDatabase(file);
  const version = db.pragma('user_version', { simple: true });
  assert.equal(version, 131);
  assert(exists(db));
  verify(db);
  assert.equal(db.pragma('user_version', { simple: true }), version);
  console.log('Electron', process.versions.electron, 'SQLite', db.prepare('SELECT sqlite_version() v').get().v, 'baseline', version);
  pass('合成新库经正式登记，独立授权结构及版本正确');

  const password = randomUUID();
  const hash = await require('../dist/main/auth-password').hashArgon2idPassword(password);
  const make = (username, role) => users.create({ username, display_name: '同名', role, password_hash: hash });
  const admin = make('issuer', 'admin'), second = make('admin2', 'admin');
  const verifier = make('verifier', 'operator'), source = make('source', 'operator');
  const system = db.prepare("SELECT * FROM users WHERE account_kind='system'").get();
  assert(system);
  const login = ({ id, username, display_name, role }) => context.setCurrentUser({ id, username, display_name, role });
  const ctx = context.createIpcContext();
  require('../dist/main/ipc/auth').registerAuthHandlers(ctx);
  require('../dist/main/ipc/access-scope').registerAccessScopeHandlers(ctx);
  require('../dist/main/ipc/lab-verifier').registerLabVerifierHandlers(ctx);
  const pc = 'Lab_A', alternate = 'Lab_B', batchId = 'lab-batch-A';
  const now = new Date().toISOString();
  const addProcess = code => db.prepare('INSERT INTO process_defs(process_code, process_name, created_at) VALUES (?,?,?)').run(code, code, now);
  addProcess(pc); addProcess(alternate);
  const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
    (task_code,task_name,task_type,creator_name,creator_user_id,target_summary,process_code)
    VALUES ('LAB-SYNTHETIC','合成任务','quality_improve','申报人',?,'合成',?)`).run(source.id, pc).lastInsertRowid);
  const assign = userId => db.prepare('UPDATE analysis_tasks SET responsible_user_id=? WHERE id=?').run(userId, taskId);
  db.prepare(`INSERT INTO production_batches
    (id,process_code,batch_type,batch_no,status,created_by_user_id,created_at,updated_at)
    VALUES (?,?,'process','lab-synthetic-1','confirmed',?,?,?)`).run(batchId, pc, source.id, now, now);
  db.prepare('UPDATE analysis_tasks SET production_batch_id=? WHERE id=?').run(batchId, taskId);
  const target = { userId: verifier.id, processCode: pc };
  const scope = { taskId, batchId, processCode: pc, sourceUserId: source.id };
  const operation = 'lab.verifier.manage';
  const manage = input => invoke('labVerifier:manage', input);
  const request = (pwd = password) => invoke('auth:requestCapability', pwd, operation);
  const issue = async () => ok(await request()).token;
  const grant = (token, extra = {}) => manage({ op: 'grant', ...target, token, previousId: null, ...extra });
  const revoke = (token, previousId, extra = {}) => manage({ op: 'revoke', ...target, token, previousId, ...extra });
  const list = () => ok(manage({ op: 'list', userId: verifier.id })).grants;
  const describe = () => ok(manage({ op: 'describe', ...target }));
  const check = (expected, args = scope) => assert.deepEqual(assertLabVerifierScope(args), expected);
  const denied = (extra = {}) => assert.throws(() => assertLabVerifierScope({ ...scope, ...extra }));
  const read = (kind, id) => assertEntityAccess(context.getCurrentUser(), kind, id, 'read');
  const scopes = () => db.prepare('SELECT * FROM user_access_scopes ORDER BY scope_id').all();
  const initial = scopes();
  reject(manage({ op: 'list', userId: verifier.id }));
  login(verifier); reject(await request()); reject(manage({ op: 'describe', ...target }));
  login(system); reject(await request()); denied();
  login(admin); denied();
  assert.deepEqual(describe(), { grantId: null, canGrant: true });
  assert.deepEqual(list(), []);
  pass('匿名、普通账号和系统身份不能管理，管理员无默认核验权');

  for (const profile of ['controlled', 'single_user']) {
    settings.set('security_profile', profile);
    assert.equal(ok(invoke('auth:isStepUpRequired', operation)).required, true);
    reject(await request(''));
    reject(await request(randomUUID()));
  }
  const unrelated = ok(await invoke('auth:requestCapability', password, 'workbook.review.manage')).token;
  reject(grant(unrelated), 'CAPABILITY_REQUIRED');
  reject(grant(capabilityManager.issue(operation, admin.id)), 'CAPABILITY_REQUIRED');
  const oneUse = await issue();
  capabilityManager.verify(oneUse, operation, { reusable: true });
  reject(grant(oneUse), 'CAPABILITY_REQUIRED');
  pass('两档强二验、其他操作令牌与无强验证凭证拒绝、不可改成会话复用');

  const late = request();
  login(second); login(admin);
  reject(await late);
  let stale = await issue();
  context.setIsAuthenticated(false); reject(grant(stale));
  context.setIsAuthenticated(true); reject(grant(stale));
  stale = await issue(); login(admin); reject(grant(stale));
  stale = await issue(); login(second); reject(grant(stale)); login(admin);
  stale = await issue(); users.updatePasswordHash(admin.id, 'invalidated'); reject(grant(stale));
  users.updatePasswordHash(admin.id, hash);
  stale = await issue(); users.updateProfile(admin.id, {role:'operator'});
  reject(grant(stale)); reject(await request());
  users.updateProfile(admin.id, {role:'admin'}); reject(grant(stale));
  stale = await issue(); users.setActive(admin.id, false); reject(grant(stale)); reject(await request());
  users.setActive(admin.id, true); reject(grant(stale));
  login(admin); list();
  stale = await issue(); database.closeDatabase(); db = database.initDatabase(file); verify(db);
  reject(grant(stale)); reject(manage({op:'list',userId:verifier.id}));
  login(admin); assert.deepEqual(list(), []);
  pass('二验进行中换人、同人重登、锁屏、改密、降权、停用、关闭重开库后旧令牌拒绝');

  for (const userId of [String(verifier.id), -1, 0, 1.1, null, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    reject(manage({ op:'describe', ...target, userId }), 'SCHEMA_VALIDATION_FAILED');
  }
  for (const processCode of [null, '', '*', '%', '__all__', 'all', 'ALL', 'Lab*', pc+' ', pc+'\0']) {
    reject(manage({ op:'describe', ...target, processCode }), 'SCHEMA_VALIDATION_FAILED');
  }
  reject(grant(await issue(), {actorId: second.id}), 'SCHEMA_VALIDATION_FAILED');
  reject(grant(await issue(), {userId:admin.id}));
  reject(grant(await issue(), {userId:system.id}));
  reject(grant(await issue(), {userId:999999}));
  reject(grant(await issue(), {processCode:'NONEXISTENT'}));
  users.setActive(verifier.id,false);
  reject(grant(await issue()));
  users.setActive(verifier.id,true);
  assert.deepEqual(list(), []);
  pass('非法数字身份、伪造操作者、通配、自授、系统、停用账号及字典外工艺拒绝');

  function failAudit(action) {
    db.exec(`CREATE TEMP TRIGGER lab_test_audit_fail BEFORE INSERT ON audit_logs
      WHEN NEW.action_code='${action}' BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
  }
  const resumeAudit = () => db.exec('DROP TRIGGER lab_test_audit_fail');
  failAudit('LAB_VERIFIER_GRANTED');
  const spent = await issue();
  reject(grant(spent)); resumeAudit(); reject(grant(spent));
  assert.deepEqual(list(), []);
  const firstToken = await issue();
  const first = grant(firstToken);
  const { grantId } = ok(first);
  const permission = { userId: verifier.id, grantId };
  assert.equal(first.data.granted,true);
  assert.deepEqual(list(), [{ processCode:pc, grantId }]);
  assert.deepEqual(describe(), { grantId, canGrant:false });
  assert.deepEqual(scopes(), initial);
  const issuedAudit = db.prepare('SELECT * FROM audit_logs WHERE id=?').get(first.auditId);
  assert.equal(issuedAudit.action_code,'LAB_VERIFIER_GRANTED');
  assert.equal(issuedAudit.action_target_id,verifier.id);
  assert.deepEqual(JSON.parse(issuedAudit.detail_json),{ actorId:admin.id, grantId, processCode:pc });
  reject(grant(firstToken, { processCode:alternate }), 'CAPABILITY_REQUIRED');
  reject(grant(await issue()), 'LAB_VERIFIER_CONFLICT');
  reject(revoke(await issue(), randomUUID()), 'LAB_VERIFIER_CONFLICT');
  pass('授予审计故障原子回滚且令牌作废，审计号和具名记录匹配，重复授予与错误版本拒绝');

  login(verifier);
  assert.throws(() => read('task', taskId)); assert.throws(() => read('production_batch', batchId)); denied();
  assign(verifier.id); assert.equal(read('task',taskId).allowed,true); denied();
  login(admin);
  const giveScope = () => ok(invoke('accessScope:grant', target)).scope_id;
  const scopeId = giveScope();
  assign(null); login(verifier);
  assert.equal(read('production_batch',batchId).allowed,true); denied();
  assign(verifier.id); check(permission);
  context.setIsAuthenticated(false); denied(); login(verifier); check(permission);
  database.closeDatabase(); db = database.initDatabase(file); denied();
  login(verifier); check(permission);
  users.updatePasswordHash(verifier.id, 'synthetic-replaced'); denied();
  users.updatePasswordHash(verifier.id, hash); login(verifier); check(permission);
  login(admin); ok(invoke('accessScope:revoke',scopeId));
  login(verifier); denied(); assert.throws(() => read('production_batch',batchId));
  login(admin); giveScope(); login(verifier); check(permission);
  pass('两项原读权缺任一均拒绝，两项齐全方可，原生产范围回收、重开、改密和锁屏即时生效');

  for (const extra of [
    {sourceUserId:verifier.id}, {sourceUserId:system.id}, {sourceUserId:999999},
    {sourceUserId:String(source.id)}, {sourceUserId:null}, {taskId:0}, {taskId:String(taskId)}, {taskId:999999},
    {batchId:'absent'}, {batchId:' '}, {batchId:5}, {processCode:alternate}, {processCode:'*'}, {userId:admin.id},
  ]) denied(extra);
  const batchState = status => db.prepare('UPDATE production_batches SET status=? WHERE id=?').run(status,batchId);
  batchState('draft'); denied(); batchState('confirmed');
  const bindProcess = processCode => db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(processCode,taskId);
  bindProcess(alternate); denied(); bindProcess(pc); check(permission);
  login({ ...verifier, username:'other' }); denied();
  login({ ...verifier, role:'admin' }); denied(); reject(manage({op:'list',userId:source.id}));
  pass('同名异人可区分，申报人、无据来源、错任务/批次/工艺、未确认批次、伪造会话均拒绝');

  login(admin);
  const aclBefore = scopes();
  failAudit('LAB_VERIFIER_REVOKED'); reject(revoke(await issue(),grantId)); resumeAudit();
  login(verifier); check(permission);
  login(admin);
  const revoked = revoke(await issue(),grantId);
  assert.deepEqual(ok(revoked), {granted:false,grantId});
  assert.equal(db.prepare('SELECT action_code FROM audit_logs WHERE id=?').get(revoked.auditId).action_code,'LAB_VERIFIER_REVOKED');
  login(verifier); denied();
  assert(read('task',taskId).allowed && read('production_batch',batchId).allowed);
  assert.deepEqual(scopes(), aclBefore);
  login(admin);
  const again = ok(grant(await issue())).grantId;
  assert.notEqual(again,grantId);
  reject(revoke(await issue(),grantId), 'LAB_VERIFIER_CONFLICT');
  assert.throws(() => db.prepare('UPDATE lab_verifier_grants SET revoked_by=NULL,revoked_at=NULL WHERE grant_id=?').run(grantId));
  assert.throws(() => db.prepare('UPDATE lab_verifier_grants SET process_code=? WHERE grant_id=?').run(alternate,again));
  pass('撤销审计失败保留授权，成功仅收回特权，重新授予新 ID，旧票不可撤新权或复活');

  login(second); denied();
  login(admin); const adminGrant = ok(grant(await issue(),{userId:second.id})).grantId;
  login(second); check({userId:second.id,grantId:adminGrant}); denied({sourceUserId:second.id});
  login(admin); ok(revoke(await issue(),adminGrant,{userId:second.id}));
  login(second); denied();
  pass('管理员原读权保留，但须另一管理员具名授予，仍不能自核');

  login(verifier); check({userId:verifier.id,grantId:again});
  users.setActive(verifier.id,false); denied();
  users.setActive(verifier.id,true); denied();
  login(admin);
  ok(revoke(await issue(),again));
  const fresh = ok(grant(await issue())).grantId;
  login(verifier); check({userId:verifier.id,grantId:fresh});
  db.prepare('DELETE FROM process_defs WHERE process_code=?').run(pc); denied();
  login(admin); assert.deepEqual(list(), [{processCode:pc,grantId:fresh}]);
  addProcess(pc); login(verifier); denied();
  login(admin); ok(revoke(await issue(),fresh));
  assert.deepEqual(list(), []);
  pass('停用再启用、同码同刻工艺重建不复活授权，旧授权仍可查和回收');

  assert.deepEqual(scopes(),aclBefore);
  const chain = audit.verifyChain();
  assert.equal(chain.ok,true);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
  verify(db);
  database.closeDatabase();
  reject(manage({op:'list',userId:verifier.id})); denied();
  pass('原 ACL 不变，完整审计链和外键检查，离线库拒绝');
  console.log('PASS all groups:', passed);
}
run().catch(error => { process.exitCode = 1; console.error(error); }).finally(() => {
  context?.setCurrentUser(null);
  database?.closeDatabase();
  Module._load = load;
  fs.rmSync(dir, { recursive: true, force: true });
});
