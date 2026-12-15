'use strict';
// A synthetic temporary DB and in-process bridge replies only. No weights loaded, no network or activation.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {app}=require('electron');
const dist=(...parts)=>path.join(__dirname,'..','dist',...parts);
const service=name=>require(dist('services',name));
function frozen(version,metrics){
  const mode=version.validation_mode;
  return {...version, sample_count:12, target_count:1, metrics,
    model_generation:{contract_version:2, generation_id:version.training_run_id, process_code:version.process_code,
      schema_revision:1, schema_hash:'e'.repeat(64)},
    interval_calibration:{quality:{status:'unavailable',calibrated:false,split_mode:mode,calibration_n:1,evaluation_n:1,empirical_coverage:null}}};
}
async function probeReceipts(){
  const {registrableMetrics}=service('formal-training-run-service');
  const {assessProductionBacktest}=service('ml-production-backtest');
  const bridge=service('ml-bridge-service').mlBridgeService, prior=bridge.callMLService;
  const mode='time_rolling_batch', trainingRunId='scope-run-a', processCode='scope_a';
  const row={version_id:4,training_run_id:trainingRunId,process_code:processCode,validation_mode:mode,
    artifacts:{snapshot_path:'synthetic/snapshot',model_meta:'synthetic/meta',scaler:'synthetic/scaler',models:['synthetic/a']}};
  const quality={r2:0,validation_mode:mode,validation_available:true,skill_score:0.1,
    previous_value_baseline:{available:true,skill_score:0.2}};
  const input={targetMetrics:{quality},version:row,trainingRunId,sampleCount:40};
  try {
    const pinned=frozen(row,{quality});
    let reply={ok:true,versions:[pinned]};
    bridge.callMLService=async(route,payload)=>{
      assert.equal(route,'/training_versions');assert.deepEqual(payload,{process_code:processCode,training_run_id:trainingRunId});return reply;
    };
    const get=()=>bridge.trainingVersionFor(trainingRunId,processCode);
    const exact=await get();assert.equal(exact.version_id,4);
    assert.equal(exact.metrics.quality.r2,0);
    assert.equal(exact.interval_calibration.quality.calibrated,false);
    const generation=pinned.model_generation;
    const available={status:'available',calibrated:true,split_mode:mode,calibration_n:10,evaluation_n:10,empirical_coverage:0};
    reply={ok:true,versions:[{...pinned,interval_calibration:{quality:available}}]};
    assert.equal((await get()).interval_calibration.quality.empirical_coverage,0);
    for(const bad of [{calibration_n:'10'},{evaluation_n:-1},{empirical_coverage:null},{status:'unavailable'}]){
      reply={ok:true,versions:[{...pinned,interval_calibration:{quality:{...available,...bad}}}]};
      assert.equal(await get(),null);
    }
    for(const variants of [[pinned,{...pinned,version_id:7}],[{...pinned,process_code:'scope_b'}],
      [{...pinned,training_run_id:trainingRunId+' '}],[],[row],[{...pinned,metrics:{}}],
      [{...pinned,model_generation:{...generation,generation_id:'other'}}],
      [{...pinned,model_generation:{...generation,process_code:'scope_b'}}],
      [{...pinned,model_generation:{...generation,schema_hash:''}}],
      [{...pinned,interval_calibration:undefined}],[{...pinned,interval_calibration:{other:{split_mode:mode}}}],
      [{...pinned,interval_calibration:{quality:{...pinned.interval_calibration.quality,split_mode:'time_rolling'}}}],
      [{...pinned,metrics:{quality:{...quality,validation_mode:'time_rolling'}}}]]){
      reply={ok:true,versions:variants};assert.equal(await get(),null);
    }
    reply={ok:false,versions:[pinned]};assert.equal(await get(),null);
    for(const id of ['other',undefined,'',trainingRunId+' ']){
      const rejected=registrableMetrics({...input,version:{...row,training_run_id:id},
        targetMetrics:{quality,status:{quality},version:row}});
      assert.equal(rejected.artifactPaths,null);assert.equal(rejected.metrics.status,undefined);
      assert.equal(rejected.metrics.version,undefined);assert.equal(rejected.metrics.quality,undefined,'never persist latest metrics on a rejected run');
    }
    const shaped=registrableMetrics({...input,version:exact});
    assert.equal(shaped.metrics.version.training_run_id,trainingRunId);
    assert.equal(shaped.metrics.version.validation_mode,mode);
    assert.deepEqual(shaped.metrics.version.interval_calibration,exact.interval_calibration);
    const late=registrableMetrics({...input,version:exact,
      targetMetrics:{quality:{...quality,r2:-0.4},status:{quality},version:row}});
    assert.deepEqual(late.metrics.status,exact.metrics);
    assert.deepEqual(late.metrics.quality,exact.metrics.quality);
    assert.equal(late.metrics.version.training_run_id,trainingRunId);
    assert.equal(assessProductionBacktest(shaped.metrics,['quality'],0.9).passed,false,'no invented calibration');
    // Separate D1 fixture. A version saying time-only may never be upgraded by its target row.
    const evalMode=(versionMode,targetMode)=>assessProductionBacktest({
      status:{quality:{...quality,validation_mode:targetMode}},
      version:{validation_mode:versionMode,interval_calibration:{
        quality:{status:'available',split_mode:targetMode,empirical_coverage:0.92}}}
    },['quality'],0.9);
    assert.equal(evalMode(mode,mode).passed,true);
    for(const single of ['time_rolling','group_batch']){
      assert.equal(evalMode(single,single).passed,false);
      assert.equal(evalMode(single,mode).passed,false);
    }
    console.log('06-A RECEIPT exact identity, ambiguity, split conflict and missing calibration checked');
  } finally { bridge.callMLService=prior; }
}
async function probeOutcomeReceipts(){
  const bridge=service('ml-bridge-service').mlBridgeService;
  const prior=bridge.callMLService;
  const candidate=frozen({training_run_id:'probe-a',version_id:2,process_code:'scope_a',
    validation_mode:'time_rolling_batch',artifacts:{snapshot_path:'synthetic/snapshot',
      model_meta:'synthetic/meta',scaler:'synthetic/scaler',models:['synthetic/y']}},
    {quality:{r2:0,validation_mode:'time_rolling_batch'}});
  const status={status:'done',training_code:'TRAINING_IDLE',model_loaded:true,
    sample_count:12,metrics:{quality:{r2:0}},ml_available:true,service_state:'ready',message:'finished'};
  const request=()=>bridge.awaitTrainingOutcome('scope_a',1500);
  let body, route;
  try {
    bridge.callMLService=async(endpoint,payload)=>{
      assert.deepEqual(payload,endpoint==='/training_versions'
        ? {process_code:'scope_a',training_run_id:'probe-a'} : {process_code:'scope_a'});
      route=endpoint;
      return body;
    };
    const read=()=>bridge.trainingVersionFor('probe-a','scope_a');
    body={ok:true,versions:[candidate]};assert.equal((await read()).version_id,2);
    assert.equal(route,'/training_versions');
    for(const ok of [false,undefined,null,'false','true',1,{}]){
      body={ok,versions:[candidate]};
      assert.equal(await read(),null);
    }
    for(const value of ['done','idle']){
      body={...status,status:value};
      const result=await request();
      assert.equal(route,'/train_status');
      assert.equal(result.trained,true);
      assert.equal(result.metrics.quality.r2,0);
    }
    for(const stale of [{status:'error'},{status:'unknown'},{status:undefined},{ok:false},{training_code:'TRAINING_IN_PROGRESS'},
        {training_code:undefined},{service_state:'warming'},{service_state:'failed'},{ml_available:false},
        {model_loaded:'false'},{model_loaded:1},{sample_count:'12'},{sample_count:-1},{sample_count:0},
        {sample_count:1.1},{metrics:null},{metrics:[]}]){
      body={...status,...stale};
      const result=await request();
      assert.equal(result.trained,false);
      assert.equal(result.timedOut,false);
      assert.equal(result.status,'unconfirmed');
      assert.deepEqual(result.metrics,{});
      assert.notEqual(result.message,status.message);
      if ('model_loaded' in stale) assert.equal(result.modelLoaded,false);
    }
    for (const fail of [{status:'failed'},{training_code:'TRAINING_FAILED'}]){
      body={...status,...fail,message:'cause retained'};
      const result=await request();
      assert.equal(result.trained,false);
      assert.equal(result.message,body.message);
    }
    body={...status,status:'training',training_code:'TRAINING_IN_PROGRESS'};
    const timeout=await bridge.awaitTrainingOutcome('scope_a',50);
    assert.equal(timeout.timedOut,true);assert.equal(timeout.trained,false);
    console.log('06-Y PASS malformed version/status rejected, no live trainer or activation');
  } finally {bridge.callMLService=prior;}
}
// Only the isolated synthetic database created below. Use the real finish/readback path.
async function probeStoredReceipt(db){
  const bridge=service('ml-bridge-service').mlBridgeService, prior=bridge.callMLService;
  const {registrableMetrics,finishTrainingRun}=service('formal-training-run-service');
  const pc='scope_a', mode='time_rolling_batch', run='synthetic-archived-a';
  const quality={r2:0,validation_mode:mode}, other={quality:{...quality,r2:-0.4}};
  const source=frozen({version_id:4,training_run_id:run,process_code:pc,validation_mode:mode,
    artifacts:{snapshot_path:'synthetic/snapshot',model_meta:'synthetic/meta',scaler:'synthetic/scaler',
      models:['synthetic/a']}},{quality});
  try {
    bridge.callMLService=async(route,payload)=>{
      assert.equal(route,'/training_versions');assert.deepEqual(payload,{process_code:pc,training_run_id:run});
      return {ok:true,versions:[source]};
    };
    const version=await bridge.trainingVersionFor(run,pc);
    const shape=registrableMetrics({trainingRunId:run,version,sampleCount:12,targetMetrics:{...other,added:12,total:12}});
    const id=db.prepare(`INSERT INTO model_training_runs
      (process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,
       training_metrics_json,validation_json,artifact_paths_json,created_by_name)
       VALUES (?,'LOCAL_TRAINING',?,'{"purpose":"FORMAL"}','{}',?,'{}','{}','[]','Synthetic')`)
      .run(pc,run,require('node:crypto').createHash('sha256').update('{}').digest('hex')).lastInsertRowid;
    finishTrainingRun(db,{runId:Number(id),ok:true,actorName:'Synthetic',...shape});
    const stored=db.prepare('SELECT training_metrics_json,artifact_paths_json FROM model_training_runs WHERE id=?').get(id);
    const metrics=JSON.parse(stored.training_metrics_json);
    assert.deepEqual(metrics.status,source.metrics);assert.deepEqual(metrics.quality,quality);
    assert.equal(metrics.version.training_run_id,run);
    assert.deepEqual(metrics.version.interval_calibration,source.interval_calibration);
    assert.deepEqual(metrics.version.model_generation,source.model_generation);
    assert.equal(JSON.parse(stored.artifact_paths_json).snapshot_path,source.artifacts.snapshot_path);
    assert.equal(stored.training_metrics_json.includes('-0.4'),false);
    console.log('Q209 STORED A pinned R2=0, unavailable calibration retained, B=-0.4 absent');
  } finally {bridge.callMLService=prior;}
}
async function probeScope(db){
  const A='scope_a',B='scope_b',q=A+'_q',other=B+'_q';
  const hist=service('historian-import-service').historianImportService;
  const readers=service('authorized-historian-reader');
  const engine=service('ml-engine-orchestrator').mlEngineOrchestrator;
  const register=service('model-registry-service').modelRegistryService;
  for(const pc of [A,B]){
    db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc,pc);
    db.prepare("INSERT INTO field_dictionary(field_code,field_name,field_category,process_code,repeatability_r,repeatability_note) VALUES(?,?,'product',?,0.5,'synthetic')")
      .run(pc+'_q',pc+'_q',pc);
  }
  assert.deepEqual(engine.labelFieldsWithTolerance(A).withR,[q]);
  const original=readers.createProcessHistorianReader,seen=[];
  try {
    readers.createProcessHistorianReader=(database,opts)=>{seen.push(opts.processCode);return original(database,opts);};
    const options={commit:false,restrictProcessCode:A,restrictLabelFields:[q,other]};
    const before=await hist.pairLabelsWithFeatures(options);
    assert.equal(before.paired.length,0);assert.ok(seen.length>0&&seen.every(pc=>pc===A),JSON.stringify(seen));
    const win=db.prepare("INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES(NULL,?,?,'{}','candidate',?,'IMPORTED')")
      .run('2026-03-01T01:00:00.000Z','2026-03-01T02:00:00.000Z',B).lastInsertRowid;
    const add=db.prepare('INSERT INTO label_pairings(label_field_code,label_sampled_at,window_id,data_origin) VALUES(?,?,?,?)');
    add.run(other,'2026-03-01T03:00:00.000Z',win,'IMPORTED');
    const unaffected=await hist.pairLabelsWithFeatures(options);
    assert.equal(unaffected.stale_contract_pairings,0,'another process must never force pool replacement');
    add.run(q,'2026-03-01T03:00:00.000Z',win,'IMPORTED');
    await assert.rejects(hist.pairLabelsWithFeatures(options),/PAIRING_PROCESS_SCOPE_CONFLICT/);
    assert.equal(db.prepare('SELECT window_id FROM label_pairings WHERE label_field_code=?').get(q).window_id,win);
    console.log('06-A LABELS current process only, stale foreign pool insulated, conflicting owner refused');
  } finally { readers.createProcessHistorianReader=original; }
  const pair=hist.pairLabelsWithFeatures,save=register.registerCandidate;
  const calls=[];let registrationCalls=0,replies=[];
  try {
    register.registerCandidate=()=>{registrationCalls++;throw Error('must not register');};
    hist.pairLabelsWithFeatures=async opts=>{
      calls.push({commit:opts.commit,pc:opts.restrictProcessCode,fields:opts.restrictLabelFields});
      return {paired:Array.from({length:40},()=>({field_code:q})),training_runs:opts.commit?replies:undefined};
    };
    const one={process_code:A,run_db_id:1,training_run_id:'synthetic-only',trained:true,failure_reason:null};
    for(const rows of [[one,{...one,run_db_id:2}],[{...one,process_code:B}],[]]){
      replies=rows;
      await assert.rejects(engine.newCycle(A,1,()=>{}),e=>{
        assert.equal(e.reasonCode,rows.length?'ML_ENGINE_TRAINING_SCOPE_MISMATCH':'ML_ENGINE_NO_TRAINING_RUN',String(e));
        return true;
      });
    }
    assert.equal(registrationCalls,0);assert.equal(calls.length,6);
    calls.forEach((v,i)=>assert.deepEqual(v,{commit:i%2===1,pc:A,fields:[q]}));
    console.log('06-A ORCHESTRATOR preview and commit same scope, missing/multiple/cross-process runs never registered');
  } finally { hist.pairLabelsWithFeatures=pair;register.registerCandidate=save; }
}
app.whenReady().then(()=>require('./helpers/isolated-fixture').withElectronScratch(app,__filename,'cognig-06a-',async dir=>{
  let database,code=1;
  try {
    app.setPath('userData',dir);
    database=require(dist('main','database'));database.initDatabase(path.join(dir,'synthetic.db'));
    const db=database.getDatabase();
    require(dist('main','ipc-capabilities')).bindSecurityProfileResolver(()=>'single_user');
    db.prepare("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES('security_profile','single_user')").run();
    await probeReceipts();await probeOutcomeReceipts();await probeScope(db);await probeStoredReceipt(db);
    console.log('06-A PASS synthetic receipt boundary only');code=0;
  } catch(e){console.error(e.stack||e);}
  finally{
    try{database?.closeDatabase();}catch(e){console.error(e);code=1;}
    app.exit(code);
  }
})).catch(e=>{console.error(e);app.exit(1);});
