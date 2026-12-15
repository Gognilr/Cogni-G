'use strict';

/* J29/W4-2: real source + SQLite, with only the isolated sidecar/desktop boundary substituted. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerHooks, stripTypeScriptTypes } = require('node:module');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'src');
const fixture = { db: null, saved: [], handlers: new Map(), exported: [], clear: [] };
const fixtureSymbol = Symbol.for('cognig.w42.fixture');
globalThis[fixtureSymbol] = fixture;
const fake = 'const f = globalThis[Symbol.for("cognig.w42.fixture")];';
const stubs = new Map([
  // Excel-only desktop dependencies: keep the real guards, but never read settings or write audit data here.
  ['../repositories/audit-repository', 'export const auditRepository={writeAuditLog(){throw Error("unexpected J29 audit write");}};'],
  ['../repositories/settings-repository', 'export const settingsRepository={get(){throw Error("unexpected J29 setting read");}};'],
  ['../logger', 'export const makeLogger=()=>({info:()=>{},warn:()=>{}});'],
  ['better-sqlite3', 'export default null;'],
  ['electron', 'export const net={}; export const ipcMain={handle:(name,fn)=>f.handlers.set(name,fn)}; export const BrowserWindow={getFocusedWindow:()=>({})}; export const dialog={showSaveDialog:async()=>({canceled:false,filePath:"/isolated-template.xlsx"})};'],
  ['zod', 'const chain=new Proxy(()=>chain,{get:()=>chain,apply:()=>chain}); export const z=chain;'],
  ['./ml-model-eligibility', 'export const resolveActiveQualifiedModel=()=>null;'],
  ['./runtime-mode-service', 'export const getActiveMode=()=>{throw Error("unexpected J29 sampling mode read");}; export const isProductionMode=()=>false; export const classifyTrainingEvidence=()=>({});'],
  ['../main/database', 'export const getDatabase=()=>f.db;'],
  ['../database', 'export const getDatabase=()=>f.db;'],
  ['../repositories/process-repository', 'export const processRepository={saveMLPrediction:(id,row)=>f.saved.push({id,row})};'],
  ['../main/data-engine-identity', 'export const DATA_ENGINE_USER_ID=42; export const DATA_ENGINE_DISPLAY_NAME="fixture";'],
  ['./prediction-observation-service', 'export const predictionObservationService={}; export const parsePredictionTargets=()=>[];'],
  ['../shared/demo-provenance', 'export const NON_EVIDENCE_DATA_ORIGINS=[];'],
  ['./ml-engine-contract', 'export const isEngineAdmittedOrigin=()=>true; export class ShadowPredictionRefusedError extends Error{};'],
  ['../../services/formal-training-run-service', 'export const openGatedTrainingRun=()=>{}; export const finishTrainingRun=()=>{}; export const isTrainingAdmissionBlocked=()=>false;'],
  ['../../services/bundled-model-provenance', 'export const assessFactoryModel=()=>({}); export const applyFactoryModelDisclosure=(s)=>s;'],
  ['../main/logger', 'export const makeLogger=()=>({info:()=>{},warn:()=>{}});'],
  ['../repositories/task-repository', 'export const taskRepository={listArchivedTasks:()=>({tasks:f.archived}),listTrainableLiveTasks:()=>f.tasks.filter(t=>!f.archived.some(a=>a.original_task_id===t.id)),getTaskById:(id)=>f.tasks.find(t=>t.id===id),buildFeatureContextForTask:(id)=>f.build(id)};'],
  ['../repositories/recommendation-repository', 'export const recommendationRepository={getExecutionFeedbacksByTask:()=>f.feedbacks??[]};'],
  ['./bias-correction-service', 'export const biasCorrectionService={clearBiasForTargets:()=>{}};'],
  ['./analysis-enrichment-service', 'export const analysisEnrichmentService={ensure:async(id)=>f.enriched.push(id)};'],
  ['./reconciliation-service', 'export const reconciliationService={assessBatchTrainingEligibility:(pc,batch,taskId)=>{f.balanced.push({pc,batch,taskId,enriched:f.enriched.includes(taskId)});return {eligible_for_a:true,warnings:["default precision is a hint"]};}};'],
  ['./task-batch-alignment-service', 'export const isTaskExcludedFromTrainingByBatchAmbiguity=()=>false;'],
  ['../shared/scaleup-deduction-exclusion', 'export const isScaleupDeductionTask=()=>false;'],
  ['./ml-lineage-invalidation-service', 'export const recordTrainingSnapshot=(p)=>{f.snapshots.push(p);return {snapshot_id:"snapshot-local"};}; export const rebuildMlPoolFromSqlite=()=>[...f.snapshots.at(-1).samples,{_source_kind:"task_context",temp:99999,quality:3}];'],
  ['./formal-training-run-service', 'export const openGatedTrainingRun=(_db,incoming)=>{f.runs.push(incoming);if(f.block)throw Error("fixture quality refused");return {candidate:{candidateId:7},run:{runId:9,trainingRunId:"archive-fixture-run",purpose:incoming.purpose,admission:{grade:"A",decision:"ALLOW"}}};}; export const finishTrainingRun=(_db,r)=>f.finishes.push(r); export const isTrainingAdmissionBlocked=()=>false; export const assessableEntitiesForFeatureKeys=()=>[]; export const datasetValidationReceipt=()=>({passed:true}); export const mergeTrainingDataOrigins=()=> "IMPORTED"; export const importReceiptIdsForTask=()=>[]; export const registrableMetrics=(r)=>({metrics:r.targetMetrics,artifactPaths:null});'],
  ['../ml-paths', 'export const getMlModelsDir=()=>"/isolated";'],
  ['../ipc-result', 'export const ipcOk=(x)=>({ok:true,data:x}); export const ipcErr=(code,error)=>({ok:false,code,error});'],
  ['../ipc-policy', 'export const parseIpcInput=()=>({ok:false});'],
  ['../../services/production-batch-access-service', 'export const productionBatchAccessService={assertProcessScope:(u,pc)=>{if(!u.allowed.includes(pc))throw Error("scope");}};'],
]);
const hooks = registerHooks({
  resolve(spec, context, next) {
    if (stubs.has(spec)) return {
      shortCircuit: true,
      url: 'data:text/javascript,' + encodeURIComponent(fake + stubs.get(spec)),
    };
    if (spec.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const parent = fileURLToPath(context.parentURL);
      if (parent.startsWith(src + path.sep)) {
        const target = path.resolve(path.dirname(parent), spec + (spec.endsWith('.ts') ? '' : '.ts'));
        if (fs.existsSync(target)) return { shortCircuit: true, url: pathToFileURL(target).href };
      }
    }
    return next(spec, context);
  },
  load(url, context, next) {
    if (url.startsWith('file:') && url.endsWith('.ts') && fileURLToPath(url).startsWith(src + path.sep)) {
      const original = fs.readFileSync(fileURLToPath(url), 'utf8');
      return {
        shortCircuit: true, format: 'module',
        source: "import {createRequire as createFixtureRequire} from 'node:module';const require=createFixtureRequire(import.meta.url);\n"
          + stripTypeScriptTypes(original, { mode: 'transform' }),
      };
    }
    return next(url, context);
  },
});
const source = name => require(path.join(src, name + '.ts'));
const { migration, V124_REVERSE_SQL, verifyV124MlTrainingConfigs } = source('main/migrations/v124');
const config = source('services/ml-training-config');
const columns = source('services/training-schema-columns');
const feature = source('services/ml-task-feature-context');
const policy = source('services/ml-validation-policy');
const { mlBridgeService: bridge } = source('services/ml-bridge-service');
const { registerMlTrainingHandlers, getConfiguredMlValidation } = source('main/ipc/ml-training');

class SqliteFixture extends DatabaseSync {
  transaction(fn) {
    const execute = mode => (...args) => {
      this.exec('BEGIN ' + mode);
      try { const out = fn(...args); this.exec('COMMIT'); return out; }
      catch (error) { this.exec('ROLLBACK'); throw error; }
    };
    const tx = execute('DEFERRED');
    tx.immediate = execute('IMMEDIATE');
    return tx;
  }
}

const actor = { name: 'Fixture admin', userId: 23 };
function makeDb(filename = ':memory:') {
  const db = new SqliteFixture(filename);
  db.exec("CREATE TABLE field_dictionary (field_code TEXT PRIMARY KEY, field_name TEXT, unit TEXT, field_category TEXT, process_code TEXT, monotonic_json TEXT);"
    + "INSERT INTO field_dictionary VALUES ('temp','温度','°C','process','fcc','{\"quality\":1}'),('feed','流量','L','raw_material','fcc',NULL),"
    + "('mid','中间产物','kg','intermediate','fcc',NULL),('quality','产品','ppm','product','fcc',NULL),('q2','产品二','ppm','product','fcc',NULL),"
    + "('shared','公用测点',NULL,'process',NULL,NULL),('foreign_x','异工艺测点',NULL,'process','other',NULL),('foreign_y','异工艺产品',NULL,'product','other',NULL);");
  db.transaction(() => migration.run(db))();
  return db;
}

test('v124 preserves old DB data, rollbacks failed upgrades, and has a tight inverse', () => {
  const db = new SqliteFixture(':memory:');
  try {
    db.exec('CREATE TABLE existing(e TEXT); INSERT INTO existing VALUES(\'old\'); PRAGMA user_version=123;');
    assert.throws(() => db.transaction(() => { migration.run(db); db.exec('PRAGMA user_version=124'); throw Error('injected'); })(), /injected/);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 123);
    assert.throws(() => verifyV124MlTrainingConfigs(db), /缺失/);
    db.transaction(() => { migration.run(db); db.exec('PRAGMA user_version=124'); })();
    db.transaction(() => migration.run(db))();
    assert.throws(() => db.prepare('INSERT INTO ml_training_configs VALUES(?,?,?,?,?,?)').run('..bad',1,'{}','time','owner',1), /CHECK/);
    assert.throws(() => db.prepare('INSERT INTO ml_training_configs VALUES(?,?,?,?,?,?)').run('ok',0,'{}','time','owner',1), /CHECK/);
    assert.throws(() => db.prepare('INSERT INTO ml_training_configs VALUES(?,?,?,?,?,?)').run('ok',1,'[]','time','owner',1), /CHECK/);
    assert.equal(db.prepare('SELECT e FROM existing').get().e, 'old');
    db.exec(V124_REVERSE_SQL);
    assert.throws(() => verifyV124MlTrainingConfigs(db), /缺失/);
    assert.equal(db.prepare('SELECT e FROM existing').get().e, 'old');
  } finally { db.close(); }
});

test('only scoped product keys are labels; derivations, genuine zero and unknown codes are distinct', () => {
  const db = makeDb();
  try {
    const got = columns.splitTrainingSchemaColumns(db, 'fcc', ['temp','temp__std','mid','quality','quality__std','shared',
      'foreign_x','foreign_y','_production_batch_id','unknown','dq_flag_count']);
    assert.deepEqual(got.labelCols, ['quality']);
    assert.deepEqual(got.featureCols, ['dq_flag_count','mid','quality__std','shared','temp','temp__std']);
    assert.deepEqual(got.ignored, ['_production_batch_id','foreign_x','foreign_y','unknown']);
    assert.throws(() => config.ensureTrainingConfig(db,'fcc',[{ mid: 1, temp: 0 }],actor), /首次入池/);
    assert.throws(() => config.ensureTrainingConfig(db,'fcc',[{ dq_flag_count: 0, quality: 1 }],actor), /首次入池/);
    assert.throws(() => config.ensureTrainingConfig(db,'fcc',[{ temp: 0 }, {quality: 1}],actor), /首次入池/);
    const proposed = config.prepareTrainingConfig(db,'fcc',[{temp:3,quality:4}]);
    assert.equal(proposed.revision,1); assert.equal(config.readTrainingConfig(db,'fcc'),null);
    const first = config.ensureTrainingConfig(db,'fcc',[{ temp: 0, quality: 1 }],actor);
    assert.equal(first.revision,1);
    assert.deepEqual(first.featureCols,['temp']);
    assert.deepEqual(first.labelCols,['quality']);
    assert.throws(() => config.saveTrainingConfig(db,'fcc',{featureCols:['temp'],labelCols:['mid']},actor), /中间产物/);
    assert.throws(() => config.saveTrainingConfig(db,'fcc',{featureCols:['foreign_x'],labelCols:['quality']},actor), /有效/);
  } finally { db.close(); }
});

test('three source orders cannot override a saved configuration, including after DB restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'cg-w42-config-'));
  const filename = path.join(dir,'sqlite.db');
  let db = makeDb(filename);
  try {
    config.ensureTrainingConfig(db,'fcc',[{ feed: 7, quality: 100, _source_kind:'lab_pairing' }],actor);
    const configured = config.saveTrainingConfig(db,'fcc',{
      featureCols:['temp','feed','mid'], labelCols:['quality','q2'], modelType:'random_forest',
      baselines:{quality:{type:'linear',features:['temp','feed']}},
      chainedTargets:true, hyperparamSearch:false, validation:{mode:'time_rolling_batch',timeField:'_sampled_at',folds:4},
    },actor);
    const dto = config.trainingConfigRequest(configured);
    assert.equal(dto.config_revision,2);
    assert.equal(dto.validation_mode,'time_rolling_batch');
    assert.equal(dto.hyperparam_search,false);
    assert.equal(dto.chained_targets,true);
    assert.deepEqual(dto.baselines.quality.features,['temp','feed']);
    assert.equal(dto.monotonic.temp.quality,1);
    assert.deepEqual(dto.label_cols,['quality','q2']);
    db.close();
    db = new SqliteFixture(filename);
    for (const rows of [
      [{ feed: 5, quality: 91, _source_kind:'lab_pairing' }],
      [{ temp: 20, mid: 2, q2: 99, _source_kind:'task_context' }],
      [{ temp: 23, q2: 99, _source_kind:'steady_window' }],
    ]) {
      const read = config.ensureTrainingConfig(db,'fcc',rows,{name:'Importer'});
      assert.deepEqual(config.trainingConfigRequest(read),JSON.parse(JSON.stringify(dto)));
    }
    assert.equal(db.prepare("SELECT updated_by_user_id FROM ml_training_configs WHERE process_code='fcc'").get().updated_by_user_id,23);
    const other = config.ensureTrainingConfig(db,'other',[{ foreign_x:1, foreign_y:2 }],actor);
    assert.equal(other.revision,1);
    assert.deepEqual(other.labelCols,['foreign_y']);
    assert.equal(config.readTrainingConfig(db,'fcc').revision,2);
    const previous = fixture.db;
    try {
      fixture.db = db;
      assert.deepEqual(getConfiguredMlValidation('fcc'),configured.validation);
      assert.deepEqual(getConfiguredMlValidation('other'),other.validation);
      assert.notDeepEqual(configured.validation,other.validation);
    } finally { fixture.db = previous; }
  } finally { db.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});

test('exact ack before real bridge dispatch; wrong process, legacy sidecar, or stale DB revision never trains', async () => {
  fixture.db = makeDb();
  const prev = bridge.callMLService;
  const calls = [];
  try {
    const cfg = config.ensureTrainingConfig(fixture.db,'fcc',[{temp:1,quality:2}],actor);
    const rows = [{temp:3,quality:4,_sampled_at:'2026-10-10T10:00:00Z'}];
    bridge.callMLService = async (endpoint,dto) => {
      calls.push({endpoint,dto});
      if (endpoint === '/set_schema') return {ok:true,process_code:dto.process_code,config_revision:dto.config_revision};
      return {ok:true,added:1,total:1};
    };
    const got = await bridge.trainConfiguredSamples(cfg,rows,'fixture-run',false,'fixture-hash');
    assert.deepEqual(calls.map(c=>c.endpoint),['/set_schema','/train']);
    assert.equal(calls[0].dto.validation_mode,'group_batch');
    assert.equal(calls[1].dto.config_revision,calls[0].dto.config_revision);
    assert.equal(calls[1].dto.process_code,calls[0].dto.process_code);
    assert.deepEqual(calls[1].dto.validation_override,{mode:'time_rolling',group_field:null,time_field:'_sampled_at',folds:5});
    assert.equal(calls[1].dto.training_run_id,'fixture-run');
    assert.equal(policy.validationReceiptFields(got.validation).mode,'time_rolling');
    assert.equal(config.readTrainingConfig(fixture.db,'fcc').validation.mode,'group_batch');
    for (const ack of [{ok:true},{ok:true,process_code:'other',config_revision:cfg.revision},
      {ok:true,process_code:'fcc',config_revision:0},{ok:false,code:'BAD_SCHEMA'}]) {
      const sent = [];
      bridge.callMLService = async (endpoint) => { sent.push(endpoint); return ack; };
      await assert.rejects(bridge.trainConfiguredSamples(cfg,rows,'blocked-run',false,'fixture-hash'),
        e=>e.code==='TRAINING_CONFIG_ACK_MISMATCH'||e.code==='BAD_SCHEMA');
      assert.deepEqual(sent,['/set_schema']);
    }
    config.saveTrainingConfig(fixture.db,'fcc',{featureCols:['temp'],labelCols:['quality']},actor);
    bridge.callMLService = async () => assert.fail('stale revision must not dispatch');
    await assert.rejects(bridge.trainConfiguredSamples(cfg,rows,'stale-run',false,'fixture-hash'),e=>e.code==='TRAINING_CONFIG_REVISION_MISMATCH');
  } finally { bridge.callMLService = prev; fixture.db.close(); fixture.db = null; }
});

function addTaskFacts(db) {
    db.exec("CREATE TABLE analysis_tasks(id INT,task_type TEXT,process_code TEXT,cycle_id INT,cycle_phase_hours REAL,data_quality_grade TEXT,production_batch_id TEXT,evidence_window_start TEXT,evidence_window_end TEXT,created_at TEXT);"
      + "CREATE TABLE production_batches(id TEXT,process_code TEXT,data_quality_grade TEXT);"
      + "CREATE TABLE task_process_metric_values(id INT,task_id INT,field_code TEXT,actual_value REAL,current_value REAL,setpoint_value REAL,value_t_minus_1 REAL,value_t_minus_2 REAL,sample_interval_mins REAL,fluctuation_value REAL);"
      + "CREATE TABLE task_raw_material_metric_values(id INT,task_id INT,field_code TEXT,value_number REAL,fluctuation_value REAL);"
      + "CREATE TABLE task_stage_result_values(id INT,task_id INT,result_code TEXT,current_value_number REAL,fluctuation_value REAL);"
      + "CREATE TABLE task_product_result_values(id INT,task_id INT,field_code TEXT,actual_value_number REAL,current_value_number REAL,fluctuation_value REAL);"
      + "CREATE TABLE task_data_quality_flags(task_id INT,quality_type TEXT);"
      + "INSERT INTO analysis_tasks VALUES(9,'current_optimization','fcc',NULL,0,'A','batch',NULL,NULL,'2026-01-01'),(10,'scale_up_deduction','fcc',NULL,NULL,'A',NULL,NULL,NULL,'2026-01-01');"
      + "INSERT INTO production_batches VALUES('batch','fcc','D');"
      + "INSERT INTO task_process_metric_values VALUES(1,9,'temp',0,2,10,1,1,2,0),(2,9,'unmeasured',NULL,NULL,NULL,NULL,NULL,NULL,NULL);"
      + "INSERT INTO task_raw_material_metric_values VALUES(1,9,'feed',12,0.5);"
      + "INSERT INTO task_stage_result_values VALUES(1,9,'mid',36,1.5);"
      + "INSERT INTO task_product_result_values VALUES(1,9,'quality',40,39,3.5),(2,9,'q2',NULL,NULL,NULL);"
      + "INSERT INTO task_data_quality_flags VALUES(9,'missing'),(9,'other');");

}

test('one DB-built feature row serves prediction and training; D cannot be overridden by prior prediction or renderer', () => {
  const db = makeDb();
  try {
    addTaskFacts(db);
    const train = feature.buildFeatureContext(db,9);
    const raw = {feature_row:{temp:9999},quality_grade:'A',data_grade:'A',quality_score:1,data_quality:{grade:'A',score:1,flags:[{type:'derived'}]}};
    const inference = feature.predictionContextForTask(db,9,raw,'fcc');
    assert.deepEqual(inference.feature_row,train.features);
    assert.deepEqual({...train.labels},{quality:40});
    assert.equal(inference.feature_row.temp,0);
    assert.equal(inference.feature_row.temp__rate,0.5);
    assert.equal(inference.feature_row.temp__std,0);
    assert.equal(inference.feature_row.feed__std,0.5);
    assert.equal(inference.feature_row.mid,36);
    assert.equal(inference.feature_row.quality__std,3.5);
    assert.equal(inference.feature_row.dq_flag_count,2);
    assert.equal(inference.feature_row.quality,undefined);
    assert.equal(inference.feature_row.unmeasured,undefined);
    assert.deepEqual(inference.data_quality,{grade:'D',score:0.85});
    assert.equal(inference.quality_grade,undefined); assert.equal(inference.quality_score,undefined);
    assert.equal(feature.buildFeatureContext(db,10),null);
    assert.throws(()=>feature.predictionContextForTask(db,9,raw,'other'),/已停止/);
    feature.recordLocalFeatureOverrides(raw, 9, {temp:12,unbound:32});
    const predicted = feature.predictionContextForTask(db,9,raw,'fcc',true);
    assert.equal(predicted.feature_row.temp,12);
    assert.equal(predicted.feature_row.temp__dev,-2);
    assert.equal(predicted.feature_row.unbound,undefined);
    assert.equal(feature.predictionContextForTask(db,9,raw,'fcc',true).feature_row.temp,0, 'consume once');
    feature.recordLocalFeatureOverrides(raw, 8, {temp:15});
    assert.throws(()=>feature.predictionContextForTask(db,9,raw,'fcc',true), /当前任务不匹配/);
    const unregistered = { layer3_process_dynamic:[{stages:[{units:[{metrics:[{ field_code:'temp',actual_value:21 }]}]}]}] };
    assert.throws(()=>feature.predictionContextForTask(db,9,unregistered,'fcc',true), /未经过本次任务/);
    feature.recordLocalFeatureOverrides(raw, 9, {temp:16});
    assert.equal(feature.predictionContextForTask(db,9,raw,'fcc').feature_row.temp,0, 'saved prediction ignores what-if');
  } finally { db.close(); }
});

test('actual desktop handlers allow scope-only template export and require admin, scope and explicit process to clear', async () => {
  fixture.db = makeDb();
  const savedExport = bridge.exportTemplate, savedClear = bridge.clearMLData;
  const originalActor = {role:'operator',allowed:['fcc']};
  try {
    bridge.exportTemplate = async (output,opts)=>{fixture.exported.push({output,opts}); return {ok:true};};
    bridge.clearMLData = async processCode=>{fixture.clear.push(processCode);return {ok:true};};
    let user = originalActor;
    registerMlTrainingHandlers({ currentUser:()=>user, requireAdmin:()=>{if(user.role!=='admin')throw Error('admin required');} });
    const exp = fixture.handlers.get('ml:exportTemplate');
    const clear = fixture.handlers.get('ml:clearData');
    await assert.rejects(clear(null,'fcc'),/admin required/);
    await assert.doesNotReject(async()=>assert.equal((await exp(null,'other')).ok,false));
    assert.equal((await exp(null,'fcc')).ok,true);
    assert.equal(config.readTrainingConfig(fixture.db,'fcc'),null);
    assert.deepEqual(fixture.exported[0].opts.labelCols,['q2','quality']);
    user = {role:'admin',allowed:['fcc','not_registered']};
    await assert.rejects(clear(null,undefined),/有效的工艺/);
    await assert.rejects(clear(null,'../fcc'),/有效的工艺/);
    await assert.rejects(clear(null,'other'),/scope/);
    assert.equal((await clear(null,'not_registered')).code,'ML_PROCESS_UNKNOWN');
    assert.equal((await clear(null,'fcc')).ok,true);
    assert.deepEqual(fixture.clear,['fcc']);
  } finally { bridge.exportTemplate=savedExport;bridge.clearMLData=savedClear; fixture.db.close();fixture.db=null; }
});

// Shared archive adapter is applied by the integration owner; run this at that snapshot.
if (process.argv.includes('--with-archive')) test('archive entry uses current feature rows and the same pinned process schema; failures release the run', async () => {
  fixture.db=makeDb();
  addTaskFacts(fixture.db);
  fixture.archived=[{original_task_id:9,task_type:'current_optimization',process_code:'fcc',snapshot_json:JSON.stringify({
    feature_context:{features:{temp:9999},labels:{quality:4}},
  })}];
  fixture.tasks=[{id:9,task_type:'current_optimization',process_code:'fcc',production_batch_id:'batch',created_at:'2026-01-01',data_origin:'IMPORTED'}];
  fixture.build=id=>feature.buildFeatureContext(fixture.db,id);
  fixture.runs=[];fixture.finishes=[];fixture.snapshots=[];fixture.block=true;
  fixture.enriched=[];fixture.balanced=[];
  const addReceipt=require('./helpers/w53-reviewed-task').prepareJ29(fixture.db,source('shared/contracts/canonical-hash').contentSha256);
  const {trainFromArchivedTasks}=source('services/archive-training-service');
  const original=bridge.callMLService, originalOutcome=bridge.awaitTrainingOutcome, originalVersion=bridge.trainingVersionFor;
  const seen=[];
  const params={actor,purpose:'FORMAL'};
  try {
    bridge.callMLService=async(endpoint,dto)=>{
      seen.push({endpoint,dto});
      if(endpoint==='/set_schema') return {ok:true,process_code:dto.process_code,config_revision:dto.config_revision};
      if(endpoint==='/train') return {ok:true,added:dto.samples.length,total:dto.samples.length};
      assert.fail('unexpected sidecar endpoint '+endpoint);
    };
    bridge.awaitTrainingOutcome=async()=>({trained:true,metrics:{},message:''});
    bridge.trainingVersionFor=async()=>null;
    // 保留原 D 级反例，再证明：仅有 A 级数据但无定稿/反馈回执，仍不得到达质量闸。
    fixture.db.exec("UPDATE production_batches SET data_quality_grade='A'");
    assert.equal((await trainFromArchivedTasks(params)).ok,false);
    assert.equal(fixture.runs.length,0);
    addReceipt();
    fixture.db.exec("UPDATE production_batches SET data_quality_grade='D'");
    assert.equal((await trainFromArchivedTasks(params)).ok,false);
    assert.equal(fixture.runs.length,0);
    fixture.db.exec("UPDATE production_batches SET data_quality_grade='A'");
    assert.equal((await trainFromArchivedTasks(params)).ok,false);
    assert.equal(fixture.runs.length,1,'完整反馈仍必须通过原质量闸');
    assert.deepEqual(seen,[]);
    assert.equal(config.readTrainingConfig(fixture.db,'fcc'),null);
    fixture.block=false;
    const first=config.ensureTrainingConfig(fixture.db,'fcc',[{temp:20,quality:5}],actor);
    const saved=config.saveTrainingConfig(fixture.db,'fcc',{featureCols:['temp','mid'],labelCols:['quality'],modelType:'pls'},actor);
    assert.equal(saved.revision,first.revision+1);
    assert.equal((await trainFromArchivedTasks(params)).ok,true);
    assert.deepEqual(seen.map(o=>o.endpoint),['/set_schema','/train']);
    const schema=seen[0].dto, train=seen[1].dto;
    assert.equal(schema.model_type,'pls');
    assert.deepEqual(schema.feature_cols,['temp','mid']);
    assert.equal(train.config_revision,saved.revision);
    assert.equal(train.samples.length,1,'old cache row is incompatible and excluded');
    assert.equal(train.samples[0].temp,0,'old archive feature scalar did not override true DB fact');
    assert.equal(train.samples[0].quality,40);
    if (process.argv.includes('--with-balance')) {
      assert.deepEqual(fixture.balanced.at(-1),{pc:'fcc',batch:'batch',taskId:9,enriched:true});
      assert.equal(train.samples[0]._sample_class,'A');
      assert.equal(train.samples[0]._sample_weight,0.85,'质量标记缺失 1/2，不能沿用旧反馈权重 1.2');
    }
    assert.equal(fixture.runs.at(-1).trainingConfig.config_revision,schema.config_revision);
    assert.equal(train.samples[0]._label_verification_status,'UNVERIFIED');
    assert.equal(train.samples[0]._production_batch_id,'batch');
    assert.equal(fixture.finishes.at(-1).validation.mode,'group_batch','已绑定批次不能再走缺批次时的时间回退');
  } finally {
    bridge.callMLService=original; bridge.awaitTrainingOutcome=originalOutcome; bridge.trainingVersionFor=originalVersion;
    fixture.feedbacks=undefined;fixture.db.close();fixture.db=null;
  }
});

test.after(()=>{hooks.deregister(); delete globalThis[fixtureSymbol];});
