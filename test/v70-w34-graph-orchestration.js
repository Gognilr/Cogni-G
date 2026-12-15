'use strict';
// Isolated Electron/SQLite composition + real WLS on loopback; no vendor/plant endpoints.
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process'), http=require('node:http');
const root=path.resolve(__dirname,'..');
if (!process.versions.electron) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cogni-w34-'));
  try {
    const env={...process.env,W34_FIXTURE_DIR:dir,TEMP:dir,TMP:dir,NODE_ENV:'test'};
    delete env.ELECTRON_RUN_AS_NODE;delete env.GZT_SMOKE;delete env.GZT_SMOKE_USERDATA;
    const p=spawnSync(require('electron'),['--no-sandbox',__filename],{env,cwd:root,stdio:'inherit',timeout:180000,windowsHide:true});
    if(p.error) throw p.error;
    process.exitCode=p.status??1;
  } finally {fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:150});}
} else {
  const app=require('electron').app, ipcMain=require('electron').ipcMain;
  const dir=process.env.W34_FIXTURE_DIR;
  if(!dir) throw Error('launch with node test/v70-w34-graph-orchestration.js');
  app.setPath('userData',dir);
  const D=p=>require(path.join(root,'dist',p));
  let database,server,solverCalls=0;
  app.whenReady().then(async()=>{
    const calls=[];
    server=http.createServer(async(req,res)=>{
      try {
        assert.equal(req.socket.remoteAddress,'127.0.0.1');
        let body='';for await(const chunk of req)body+=chunk;
        if(req.url==='/health'){res.end(JSON.stringify({status:'ok',service_state:'ready'}));return;}
        assert.equal(req.url,'/reconcile');solverCalls++;calls.push(JSON.parse(body));
        const result=spawnSync(process.env.PYTHON || (process.platform==='win32'?'python':'python3'),
          ['-c','import json,sys; from engines.reconciliation import reconcile; print(json.dumps(reconcile(json.load(sys.stdin)),allow_nan=False))'],
          {cwd:path.join(root,'ml'),input:body,encoding:'utf8',timeout:15000,windowsHide:true});
        assert.equal(result.status,0,result.error?.message || result.stderr);res.end(result.stdout);
      }catch(e){console.error(e);res.statusCode=500;res.end('fixture error');}
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    process.env.COGNIPLANT_TEST_ML_SERVICE_URL='http://127.0.0.1:'+server.address().port;
    database=D('main/database');const db=database.initDatabase(path.join(dir,'acceptance.db'));
    const {switchMode}=D('services/runtime-mode-service');
    const caps=D('main/ipc-capabilities');
    const profile=v=>db.prepare("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES('security_profile',?)").run(v);
    profile('controlled');caps.bindSecurityProfileResolver(()=>db.prepare("SELECT setting_value FROM app_settings WHERE setting_key='security_profile'").get().setting_value);
    const seed=D('main/db-seeds-platform');seed.seedFieldTypeDimensions(db);seed.seedUnitConversions(db);seed.seedUnits(db);
    switchMode('PRODUCTION',{name:'W34 isolated test'},db);
    const now='2026-08-01T00:00:00.000Z',start='2026-08-01T01:00:00.000Z',end='2026-08-01T02:00:00.000Z',sample='2026-08-01T01:30:00.000Z';
    const pc='w34_line', codes=['w34_in','w34_middle','w34_bypass','w34_out'];
    const uid=Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role,is_active,created_at) VALUES('w34-owner','W34 owner','test-only','admin',1,?)").run(now).lastInsertRowid);
    const admin={userId:uid,name:'W34 owner',role:'admin'};
    const {governanceService:gov}=D('services/governance-service');
    db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES(?,?)').run(pc,'Synthetic process');
    gov.grantAccess(admin,uid,'PROCESS_ENGINEER',{action:'EXECUTE',resource_type:'PRODUCTION_BATCH',resource_id:'*',scope:{process_code:pc}});
    for(const [i,code] of codes.entries()){
      db.prepare(`INSERT INTO field_dictionary(field_code,field_name,process_code,field_category,standard_field_type,unit,
        quantity_kind,canonical_unit,value_semantics,basis_mass_or_molar,basis_dry_or_wet,mapping_status,mapping_confidence,precision_abs)
        VALUES(?,?,?,'process_metric','flow','kg/h','MASS_FLOW','kg/h','RATE','MASS','WET','APPROVED',1,1)`).run(code,'Meter '+i,pc);
      db.prepare("INSERT INTO field_classification(field_code,field_category,classification,external_send_allowed,enabled) VALUES(?,'process_metric','B',1,1)").run(code);
    }
    for(const [id,t] of [['src','source'],['n1','unit'],['n2','unit'],['sink','sink']])
      db.prepare('INSERT INTO cp_graph_nodes(node_id,node_type,display_name,process_code,is_active,created_at,updated_at) VALUES(?,?,?,?,1,?,?)').run(id,t,'Fixture '+id,pc,now,now);
    const edges=[['a','src','n1'],['b','n1','n2'],['c','n1','sink'],['d','n2','sink']];
    for(const [i,[id,from,to]] of edges.entries())
      db.prepare("INSERT INTO cp_graph_edges(edge_id,from_node,to_node,edge_type,linked_flow_field_code,is_active,created_at,updated_at) VALUES(?,?,?,'material',?,1,?,?)").run(id,from,to,codes[i],now,now);
    const {artifactVersionService:artifacts}=D('services/artifact-version-service');
    const {productionEvidenceGateService:gate}=D('services/production-evidence-gate-service');
    const snapshot=(taskId,batchId)=>{
      const a=artifacts.ensureCurrentAnchors(pc,admin.name,db);
      const r=gate.createV2({task_id:taskId,batch_id:batchId,evidence_window:{start,end,timezone:'UTC'},
        artifact_uids:{graph:a.graph,field_semantics:a.semantics,units:a.units,constraints:a.constraints},actor_user_id:uid,actor_name:admin.name,actor_role:'admin'});
      assert.equal(r.status,'VALID',JSON.stringify(r));return r;
    };
    const create=(batch,values)=>{
      db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,created_by_user_id,created_at,updated_at)
        VALUES(?,?,'process',?,?,?,'confirmed','A',?,?,?)`).run(batch,pc,batch,start,end,uid,now,now);
      const task=Number(db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,target_summary,creator_name,creator_user_id,process_code,production_batch_id,
        runtime_mode,data_origin,evidence_window_start,evidence_window_end,evidence_window_source) VALUES(?,?,'current_optimization','Verify the two synthetic conservation equations',?,?,?,?,'PRODUCTION','REAL_PRODUCTION',?,?,'batch_process_window')`)
        .run('task-'+batch,'Synthetic unit balance',admin.name,uid,pc,batch,start,end).lastInsertRowid);
      const area=db.prepare("INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES(?,'wa','a',0)").run(task).lastInsertRowid;
      const stage=db.prepare("INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES(?,?,'ws','s',0)").run(task,area).lastInsertRowid;
      const unit=db.prepare("INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES(?,?,'wu','u','unit',0)").run(task,stage).lastInsertRowid;
      for(const [i,val] of values.entries()){
        const code=codes[i],lid='fact-'+batch+'-'+i;
        db.prepare(`INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at,is_external_send)
          VALUES(?,?,?,?,?,?,'kg/h',?,1)`).run(task,stage,unit,code,'Meter '+i,val,sample);
        db.prepare(`INSERT INTO data_lineage_records(id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
          current_value_json,unit,timestamp,quality_code,batch_id,created_at) VALUES(?,'task',?,?,'OBSERVED','INTERNAL','VERIFIED','A',?,'kg/h',?,'OK',?,?)`)
          .run(lid,String(task),code,JSON.stringify(val),sample,batch,now);
        db.prepare("INSERT INTO data_usage_links(lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES(?,'task',?,'fixture',?)").run(lid,String(task),now);
      }snapshot(task,batch);return task;
    };
    const t1=create('w34-batch-1',[100,75,40,60]);
    const registered=new Map(),original=ipcMain.handle;
    ipcMain.handle=function(ch,fn){registered.set(ch,fn);return original.call(this,ch,fn);};
    const ctx={currentUser:()=>({id:uid,role:'admin',display_name:admin.name,username:'w34-owner'}),
      assertEntityAccess:(kind,id)=>{assert.equal(kind,'task');assert.ok(db.prepare('SELECT 1 FROM analysis_tasks WHERE id=? AND creator_user_id=?').get(id,uid));},
      actor:()=>admin,requireAuth:()=>{},requireAdmin:()=>{}};
    try {
      D('main/ipc/reconciliation').registerReconciliationHandlers(ctx);D('main/ipc/audit').registerAuditHandlers(ctx);
    }finally{ipcMain.handle=original;}
    const {analysisEnrichmentService:enrich}=D('services/analysis-enrichment-service');
    const {mlEngineOrchestrator:orch}=D('services/ml-engine-orchestrator');
    const {reconciliationService:rec}=D('services/reconciliation-service');
    const {graphBalanceFacts}=D('services/graph-balance-facts');
    const preview=id=>registered.get('desensitization:previewFull')({},id);
    const countModels=()=>db.prepare("SELECT count(*) n FROM reconciliation_models WHERE model_series_id LIKE 'r49:graph:%'").get().n;
    const stored=id=>db.prepare("SELECT * FROM task_analysis_enrichments WHERE task_id=? AND kind='material_balance'").get(id);
    assert.ok(enrich.listProviderKinds().includes('material_balance'));
    await preview(t1);assert.equal(stored(t1).reason_code,'CONTROLLED_PROFILE');assert.equal(countModels(),0);
    profile('single_user');
    const facts=graphBalanceFacts(t1);assert.equal(facts.ok,true,JSON.stringify(facts));
    assert.throws(()=>rec.ensureSystemGraphModel(pc),'forged direct engine context rejected');
    await preview(t1);const row=stored(t1);assert.equal(row.status,'READY',JSON.stringify(row));
    const payload=JSON.parse(row.payload_json);assert.equal(payload.conclusion,'INSTRUMENT_SUSPECT');
    assert.deepEqual(payload.suspect_fields,[codes[1]]);assert.deepEqual(payload.suspect_nodes,['n1','n2']);
    assert.equal(solverCalls,1);assert.deepEqual(calls[0].constraints,[[1,-1,-1,0],[0,1,0,-1]]);
    const model=rec.get(payload.model_id);assert.ok(Date.parse(model.valid_from)<=Date.now() && Date.now()<Date.parse(model.valid_until));
    assert.equal(Date.parse(model.valid_until)-Date.parse(model.valid_from),24*60*60*1000);
    const clock=Date.now;try{Date.now=()=>Date.parse(model.valid_until);
      assert.equal(rec.currentGraphReceipt(t1,payload),false,'expired model cannot validate a cached receipt');
    }finally{Date.now=clock;}
    assert.equal(countModels(),1);assert.equal(rec.assessBatchTrainingEligibility(pc,'w34-batch-1',t1).code,'OVER_LIMIT');
    await preview(t1);assert.equal(solverCalls,1,'frozen idempotence');
    const manual=db.prepare("INSERT INTO reconciliation_models(id,process_code,name,version,input_definition_json,output_definition_json,status,created_at) VALUES('manual-draft',?,'human draft',1,'[]','[]','draft',?)");
    manual.run(pc,now);orch.ensureAutoBalanceModel(pc);assert.equal(db.prepare("SELECT status FROM reconciliation_models WHERE id='manual-draft'").get().status,'draft');
    db.prepare("UPDATE field_dictionary SET precision_abs=NULL WHERE field_code=?").run(codes[0]);
    db.prepare("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES('pack_instrument_precision_defaults',?)")
      .run(JSON.stringify({[pc]:[{instrument_class:'FLOW',relative_precision:0.01}]}));
    assert.deepEqual(enrich.getReadyEnrichments(t1),[],'changed precision invalidates frozen READY before re-run');
    const t2=create('w34-batch-2',[100,75,40,60]);await preview(t2);
    const advisory=JSON.parse(stored(t2).payload_json);assert.equal(advisory.precision_basis,'DEFAULT_ADVISORY');
    assert.equal(rec.assessBatchTrainingEligibility(pc,'w34-batch-2',t2).eligible_for_a,true);
    const second=rec.get(advisory.model_id);assert.equal(second.supersedes_model_id,payload.model_id);
    assert.equal(rec.get(payload.model_id).status,'inactive');assert.equal(countModels(),2);
    const t3=create('w34-batch-3',[100,75,40]);await preview(t3);
    assert.equal(stored(t3).status,'SKIPPED');assert.equal(stored(t3).reason_code,'MISSING_MEASUREMENT');
    profile('controlled');assert.deepEqual(enrich.getReadyEnrichments(t2),[]);await preview(t2);
    assert.equal(stored(t2).reason_code,'CONTROLLED_PROFILE');assert.equal(solverCalls,2);
    profile('single_user');
    // Change a live edge (not just a task value): the active revision must be replaced once.
    db.prepare("UPDATE cp_graph_edges SET to_node='n2' WHERE edge_id='c'").run();
    const next=orch.ensureAutoBalanceModel(pc);assert.ok(next);assert.notEqual(next,advisory.model_id);
    assert.equal(rec.get(next).supersedes_model_id,advisory.model_id);assert.equal(orch.ensureAutoBalanceModel(pc),next);
    assert.equal(countModels(),3);assert.deepEqual(enrich.getReadyEnrichments(t2),[]);
    switchMode('DEVELOPMENT',{name:'W34 isolated test'},db);await preview(t2);
    assert.equal(stored(t2).reason_code,'NON_PRODUCTION_MODE');assert.equal(countModels(),3);
    console.log('W34 real IPC/SQLite/startup provider/2-row Python WLS: controlled, formal drift, idempotence, provenance, default advisory, supersession, missing and non-production passed');
  }).then(()=>done(0),e=>{console.error(e);done(1);});
  async function done(code){
    try{database?.closeDatabase();}catch(e){console.error(e);code=1;}
    try{
      if(server) await new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
    }catch(e){console.error(e);code=1;}
    app.exit(code);
  }
}
