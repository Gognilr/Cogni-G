'use strict';
// Q065：沿用 W4-4 联合探针的双工艺切片。真实注册/认证闸、实体访问守卫、约束编译器和版本桥；
// SQLite 仅在内存，许可、会话、资格与传输为替身；不启模型或真实侧车。
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

test('Q065 · 主动采样的步限基准绑定一个已授权任务', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE field_dictionary(field_code TEXT PRIMARY KEY, process_code, field_category, quantity_kind,
      variable_role, constraint_type, safe_range_min, safe_range_max, max_step_change, precision_abs);
    INSERT INTO field_dictionary VALUES ('x','proc_a','process','DIMENSIONLESS','MV','hard',0,3,1,NULL),
      ('z',NULL,'process','DIMENSIONLESS','CV','hard',2,4,NULL,NULL),
      ('other','proc_b','process','DIMENSIONLESS','MV','hard',0,3,1,NULL);
    CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY, process_code, task_type, updated_at, creator_user_id,
      responsible_user_id, executor_user_id);
    INSERT INTO analysis_tasks VALUES (1,'proc_a','analysis','2020-01-01',1,NULL,NULL),
      (2,'proc_a','analysis','2020-01-02',1,NULL,NULL), (3,'proc_b','analysis','2020-01-03',1,NULL,NULL),
      (4,'proc_a','scale_up_deduction','2020-01-04',1,NULL,NULL), (5,'proc_a','analysis','2020-01-05',2,NULL,NULL),
      (6,'proc_a','analysis','2020-01-06',2,NULL,1);
    CREATE TABLE task_process_metric_values(id INTEGER PRIMARY KEY, task_id, field_code, actual_value REAL, sampled_at);
    INSERT INTO task_process_metric_values VALUES (1,1,'x',1.5,'2020-01-01'),(2,1,'z',3,'2020-01-01'),
      (3,2,'x',2,'2020-01-02'),(4,3,'z',3.75,'2020-01-03'),(5,4,'x',2.5,'2020-01-04'),
      (6,4,'z',4,'2020-01-04'),(7,6,'x',0,NULL),(8,6,'z',3,NULL);
    CREATE TABLE task_raw_material_metric_values(task_id, field_code, value_number);
    CREATE TABLE task_product_result_values(task_id, field_code, actual_value_number, current_value_number);
  `);
  let authenticated = true, licensed = true, qualified = true;
  const registrations = new Map(), calls = [];
  const stub = (name, exports) => {
    const id = require.resolve(name === 'electron' ? name : '../dist/' + name);
    const before = require.cache[id];
    require.cache[id] = {id, filename:id, loaded:true, exports};
    t.after(() => { if (before) require.cache[id] = before; else delete require.cache[id]; });
  };
  // sandbox-mode captures app.getPath('userData') at import time. Supply an
  // isolated, uncreated path only; leave the sandbox and production guards real.
  const userData = require('node:path').join(require('node:os').tmpdir(), 'w44-' + require('node:crypto').randomUUID());
  const app = {getPath:key => { assert.equal(key,'userData'); return userData; }};
  stub('electron', {app,ipcMain:{handle:(key, fn) => registrations.set(key,fn)}});
  stub('main/database', {getDatabase:() => db});
  stub('main/logger', {makeLogger:() => ({})});
  stub('main/activity-monitor', {markActivity() {}});
  stub('main/ipc-context', {getIsAuthenticated:() => authenticated});
  stub('main/ipc/ml-training', {registerMlTrainingHandlers() {}});
  stub('main/bootstrap', {});
  stub('main/ipc-capabilities', {});
  stub('repositories/audit-repository', {auditRepository:{writeAuditLog() {}}});
  stub('services/governance-service', {HIGH_RISK_DIRECT_MUTATION_CHANNELS:new Set()});
  stub('services/referential-integrity-service', {referentialIntegrityService:{getRepairModeStatus:() => ({active:false})}});
  stub('services/license-service', {licenseService:{requireFeature(name) {
    assert.equal(name,'active.sampling');
    if (!licensed) throw Error('no license');
  }}});
  stub('services/archive-training-service', {});
  let mode = 'PRODUCTION', lookups = 0;
  stub('services/runtime-mode-service', {getActiveMode:() => mode, isProductionMode:() => mode === 'PRODUCTION'});
  stub('services/ml-model-eligibility', {resolveActiveQualifiedModel:() => {
    lookups++;
    return qualified ? {eligible:true,model:{training_run_id:'r1'}} : {eligible:false,reasonCode:'NONE'};
  }});
  const { assertEntityAccess } = require('../dist/main/entity-access-guard');
  const { mlBridgeService } = require('../dist/services/ml-bridge-service');
  const { constraintCompilerService } = require('../dist/services/constraint-compiler-service');
  const { withAuthGate } = require('../dist/main/ipc-auth-gate');
  const { registerMlHandlers } = require('../dist/main/ipc/ml');
  let actor = {id:1,username:'fixture',role:'operator'};
  withAuthGate(() => registerMlHandlers({
    currentUser:() => actor,
    assertEntityAccess:(kind,id,action) => {
      assert.deepEqual([kind,action], ['task','execute']);
      return assertEntityAccess(actor,kind,id,action);
    },
  }));
  let respond, preflight;
  t.mock.method(mlBridgeService,'callMLService',async (route,body) => {
    calls.push({route,body:structuredClone(body)});
    if (route === '/model_version_status') return preflight ? preflight() :
      {ok:true,loadable:true,process_code:'proc_a',training_run_id:'r1'};
    assert.equal(route,'/suggest_sampling');
    return respond ? respond(body) : {ok:true,served_training_run_id:'r1',suggestions:[]};
  });
  const invoke = async opts => {
    calls.length = 0;
    return registrations.get('ml:suggestSampling')({}, {processCode:'proc_a',taskId:1,...opts});
  };
  const reject = async (opts,code) => {
    const r = await invoke(opts);
    assert.equal(calls.length, 0, '不得向版本桥或采样端点传输');
    assert.equal(r.ok,false);
    if (code) assert.equal(r.errorCode,code);
  };
  const accepted = async (taskId,values,currentValues) => {
    const r = await invoke({taskId,currentValues});
    assert.equal(r.ok,true,r.errorMsg);
    assert.deepEqual(calls.map(c=>c.route), ['/model_version_status','/suggest_sampling']);
    const p = calls[1].body;
    assert.deepEqual(p.current_values,values);
    const set = constraintCompilerService.compileForProcess('proc_a',{operation:'GPBO',taskId},db);
    const opt = constraintCompilerService.toOptimizerPayload(set);
    assert.equal(p.task_id,taskId);
    assert.equal(p.process_code,'proc_a');
    assert.equal(p.constraint_status,'READY');
    assert.deepEqual(p.constraint_failures,[]);
    assert.deepEqual(p.mv_whitelist,['x']);
    assert.deepEqual(p.bounds,{x:[0,3]});
    assert.deepEqual(p.limits,{x:[0,3],z:[2,4]});
    assert.deepEqual(p.max_step_change,{x:1});
    for (const k of ['mv_whitelist','current_values','constraint_status','constraint_failures','constraint_set_sha256'])
      assert.deepEqual(p[k],opt[k]);
    assert.equal(p.constraint_set_sha256,set.content_sha256);
    assert.equal(p.training_run_id,'r1');
    return p.constraint_set_sha256;
  };
  await t.test('同工艺最新任务缺一列，不回填、不接受调用方补齐',async () => {
    await reject({taskId:2});
    await reject({taskId:2,currentValues:{z:3}});
  });
  await t.test('同一任务形成工况；另一任务变化不改值和摘要，本任务变化两者都变',async () => {
    const before = await accepted(1,{x:1.5,z:3});
    db.exec('UPDATE task_process_metric_values SET actual_value=2.25 WHERE id=3');
    assert.equal(await accepted(1,{x:1.5,z:3}),before);
    db.exec('UPDATE task_process_metric_values SET actual_value=3.125 WHERE id=2');
    assert.notEqual(await accepted(1,{x:1.5,z:3.125}),before);
  });
  await t.test('可访问的指派任务、共享字段与真零保留，显式值只能核对', async () => {
    await accepted(6,{x:0,z:3},{x:0});
    for (const currentValues of [{x:1},{other:1},{z:'3x'},{z:Infinity},[],null]) await reject({taskId:6,currentValues});
  });
  await t.test('未授权、不存在、非整数、异工艺、放大任务一律拒绝', async () => {
    await reject({taskId:5},'ENTITY_ACCESS_DENIED');
    await reject({taskId:999},'ENTITY_NOT_FOUND');
    for (const taskId of [undefined,'1',0,1.5,3,4]) await reject({taskId});
    await reject({processCode:''},'PROCESS_CODE_REQUIRED');
  });
  await t.test('同任务重复冲突、跨层覆盖、异工艺残留及无效实测均不外推', async () => {
    for (const sql of [
      "INSERT INTO task_process_metric_values VALUES(9,1,'x',2.9,NULL)",
      "INSERT INTO task_raw_material_metric_values VALUES(1,'x',2.9)",
      "INSERT INTO task_process_metric_values VALUES(9,1,'other',2,NULL)",
      "UPDATE task_process_metric_values SET actual_value='1.5bad' WHERE id=1",
      "UPDATE task_process_metric_values SET actual_value=NULL WHERE id=1",
    ]) {
      db.exec('SAVEPOINT neg; '+sql);
      try { await reject({}); } finally { db.exec('ROLLBACK TO neg; RELEASE neg'); }
    }
  });
  await t.test('认证、许可和资格门保持生效', async () => {
    authenticated = false; await reject({},'UNAUTHORIZED'); authenticated = true;
    licensed = false; await reject({},'FEATURE_NOT_LICENSED'); licensed = true;
    qualified = false; await reject({}); qualified = true;
  });
  await t.test('联合探针：旧裸请求、自选版本、伪摘要和无方向 EI 不能到达采样端点', async () => {
    await reject({acquisition:'ei',target:'y'}, 'OBJECTIVE_SENSE_REQUIRED');
    for (const opts of [{acquisition:'ei',sense:'maximize'},{acquisition:'other'},{target:[]},
      {constraint_set_sha256:'e'.repeat(64)},{mv_whitelist:['x','z']},{training_run_id:'r2'}]) await reject(opts);
    const set = constraintCompilerService.compileForProcess('proc_a',{operation:'GPBO',taskId:1},db);
    const request = {process_code:'proc_a',task_id:1,measured:['x','z'],uncertainty:{},acquisition:'auto',top_k:5};
    await assert.rejects(mlBridgeService.suggestSampling({bounds:{x:[0,3]},limits:{x:[0,3]},target:'y',process_code:'proc_a'}));
    await assert.rejects(mlBridgeService.suggestSampling({...request,...constraintCompilerService.toOptimizerPayload(set)}));
    await assert.rejects(mlBridgeService.suggestSampling({...request,task_id:2},set));
    await assert.rejects(mlBridgeService.suggestSampling({...request,process_code:'proc_b'},set));
    await assert.rejects(mlBridgeService.suggestSampling(request,{...set,content_sha256:'e'.repeat(64)}));
    assert.equal(calls.length,0);
  });
  await t.test('编译投影任一信号缺失、阻断、失败或与原集矛盾都拒绝', async t => {
    const original = constraintCompilerService.toOptimizerPayload.bind(constraintCompilerService);
    let corrupt;
    t.mock.method(constraintCompilerService,'toOptimizerPayload',set => corrupt(structuredClone(original(set))));
    for (const k of ['mv_whitelist','current_values','constraint_status','constraint_failures','constraint_set_sha256',
      'bounds','limits','max_step_change','mechanism_constraints']) {
      corrupt = p => { delete p[k]; return p; };
      await reject({});
    }
    for (const bad of [{constraint_status:'BLOCKED'},{constraint_failures:['CONSTRAINT_CONFLICT:x']},
      {mv_whitelist:['x','z']},{current_values:{x:2,z:3}},{constraint_set_sha256:'e'.repeat(64)}]) {
      corrupt = p => ({...p,...bad});
      await reject({});
    }
  });
  const reply = p => ({
    ok:true, served_training_run_id:'r1', process_code:p.process_code, task_id:p.task_id,
    constraint_set_sha256:p.constraint_set_sha256, adjustable:['x'], target:'y', acquisition_used:'interval_ood',
    suggestions:[{optimizer_generated:true,combo:{x:2},score:1,predicted_value:p.current_values.z,
      interval_validation:{passed:true,checks:[]}}],
  });
  await t.test('仅发布同任务同模型同摘要且通过白名单、步限与机制校核的完整建议', async () => {
    respond = reply;
    const valid = await invoke({target:'y'});
    assert.deepEqual(valid.data.suggestions[0].combo,{x:2});
    assert.equal(valid.data.suggestions[0].predicted_value,3.125);
    for (const bad of [{task_id:2},{process_code:'proc_b'},{constraint_set_sha256:'e'.repeat(64)},
      {constraint_set_sha256:undefined},{adjustable:['z']},{adjustable:['x','x']},{target:'other'},
      {acquisition_used:'ei'},{constraint_blocked:true},{ok:false},{suggestions:'invalid'}]) {
      respond = p => ({...reply(p), ...bad});
      const r = await invoke({target:'y'});
      assert.equal(r.data.constraint_blocked,true);
      assert.deepEqual(r.data.suggestions,[]);
    }
    for (const extra of [{combo:{z:3}},{combo:{x:1,z:3}},{combo:{other:2}},{combo:{x__std:2}},
      {combo:{x:2.6}},{combo:{x:4}},{combo:{x:NaN}},{combo:{}},{optimizer_generated:false},
      {interval_validation:{passed:false,checks:[]}},{interval_validation:undefined},{predicted_value:null}]) {
      respond = p => {
        const result = reply(p);
        result.suggestions.push({...result.suggestions[0], ...extra});
        return result;
      };
      const r = await invoke({});
      assert.equal(r.data.constraint_blocked,true);
      assert.deepEqual(r.data.suggestions,[], '不可删掉个别字段或只保留首条');
    }
    respond = p => ({...reply(p),served_training_run_id:'r2'});
    assert.equal((await invoke({})).ok,false);
    respond = undefined;
  });
  await t.test('等待时任务实测变化、许可撤回或模型失格，旧回执不能发布', async () => {
    db.exec('SAVEPOINT changed');
    try {
      respond = p => { db.exec('UPDATE task_process_metric_values SET actual_value=1.75 WHERE id=1'); return reply(p); };
      assert.equal((await invoke({})).errorCode,'STATE_CONFLICT');
      respond = p => { licensed = false; return reply(p); };
      assert.equal((await invoke({})).ok,false);
      licensed = true;
      respond = p => { qualified = false; return reply(p); };
      assert.equal((await invoke({})).ok,false);
    } finally {
      db.exec('ROLLBACK TO changed; RELEASE changed');
      qualified = licensed = true;
      respond = undefined;
    }
  });
  const dev = {trainingRunId:'run-dev.2'};
  const loaded = {ok:true,loadable:true,process_code:'proc_a',training_run_id:'run-dev.2'};
  const served = p => ({...reply(p),served_training_run_id:'run-dev.2'});
  await t.test('生产不可指定版本，开发必须显式点名，演示不借用开发授权', async () => {
    const mismatch = 'ML_LOADED_MODEL_MISMATCH';
    for (const trainingRunId of [null,undefined,'r1',dev.trainingRunId]) await reject({trainingRunId},mismatch);
    mode = 'DEMO';
    await reject(dev,mismatch);
    mode = 'DEVELOPMENT';
    await reject({},mismatch);
    for (const trainingRunId of [undefined,null,'',' ',1,{},' r1','r1 ','x.','x/'.repeat(2),'r'.repeat(129)]) {
      await reject({trainingRunId},mismatch);
    }
    await reject({...dev,taskId:3});
    await reject({...dev,taskId:5},'ENTITY_ACCESS_DENIED');
    await reject({...dev,currentValues:{z:4}},'STATE_CONFLICT');
    await reject({...dev,constraint_set_sha256:'e'.repeat(64)},'INVALID_PARAM');
    licensed = false; await reject(dev,'FEATURE_NOT_LICENSED'); licensed = true;
    authenticated = false; await reject(dev,'UNAUTHORIZED'); authenticated = true;
  });
  await t.test('开发明确指向非上岗版本，先取同工艺实载身份，不读生产指针、不回退', async () => {
    mode = 'DEVELOPMENT'; qualified = false; lookups = 0;
    preflight = () => loaded;
    respond = served;
    const r = await invoke(dev);
    assert.equal(r.ok,true,r.errorMsg);
    assert.equal(r.data.served_training_run_id,dev.trainingRunId);
    assert.deepEqual(r.data.suggestions[0].combo,{x:2});
    assert.deepEqual(calls.map(c=>c.route),['/model_version_status','/suggest_sampling']);
    assert.deepEqual(calls[0].body,{process_code:'proc_a',training_run_id:dev.trainingRunId});
    const p = calls[1].body;
    assert.deepEqual([p.training_run_id,p.task_id,p.process_code],[dev.trainingRunId,1,'proc_a']);
    assert.equal(p.constraint_set_sha256,constraintCompilerService.compileForProcess('proc_a',{operation:'GPBO',taskId:1},db).content_sha256);
    assert.equal(lookups,0);
  });
  await t.test('开发预检无身份、错版、错工艺、不可用、会话/授权/模式切换均止于预检', async () => {
    mode = 'DEVELOPMENT';
    for (const status of [null,{}, {ok:false},{loadable:false},{process_code:undefined},
      {process_code:'proc_b'},{training_run_id:null},{training_run_id:'r1'},
      {training_run_id:'run-dev.2 '}, {training_run_id:['run-dev.2']}]) {
      preflight = () => status === null ? null : Object.keys(status).length ? {...loaded,...status} : {};
      const r = await invoke(dev);
      assert.equal(r.errorCode,'ML_LOADED_MODEL_MISMATCH');
      assert.deepEqual(calls.map(c=>c.route),['/model_version_status']);
    }
    for (const action of [() => { throw Error('ML_VERSION_UNAVAILABLE'); }, () => { licensed = false; },
      () => { mode = 'PRODUCTION'; }, () => { actor = {...actor}; }]) {
      preflight = () => { action(); return loaded; };
      assert.equal((await invoke(dev)).ok,false);
      assert.deepEqual(calls.map(c=>c.route),['/model_version_status']);
      licensed = true; mode = 'DEVELOPMENT';
    }
  });
  await t.test('开发回执的实际版本、同工艺同任务与摘要仍是硬条件', async () => {
    mode = 'DEVELOPMENT'; preflight = () => loaded;
    for (const bad of [{served_training_run_id:null},{served_training_run_id:'r1'},{served_training_run_id:'run-dev.2 '},
      {task_id:2},{process_code:'proc_b'},{constraint_set_sha256:'e'.repeat(64)}]) {
      respond = p => ({...served(p), ...bad});
      const r = await invoke(dev);
      assert.ok(!r.ok || r.data.constraint_blocked);
      assert.ok(!r.data?.suggestions?.length);
      assert.deepEqual(calls.map(c=>c.route),['/model_version_status','/suggest_sampling']);
    }
    respond = p => { mode = 'PRODUCTION'; return served(p); };
    assert.equal((await invoke(dev)).errorCode,'ML_LOADED_MODEL_MISMATCH');
    qualified = true; preflight = respond = undefined;
  });
});
