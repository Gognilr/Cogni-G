'use strict';
// A real disposable product database. The journal and authorization adapter
// below are synthetic, NOT a registered migration or a product IPC.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { app }=require('electron');
const dist=(...p)=>path.join(__dirname,'..','dist',...p);
app.whenReady().then(()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cognig-04c-'));
  let product,exit=1;
  try {
    app.setPath('userData',dir);
    product=require(dist('main','database'));product.initDatabase(path.join(dir,'synthetic.db'));
    const db=product.getDatabase();
    const run=require(dist('services','task-observation-journal')).recordTaskObservation;
    const hash=require(dist('shared','contracts','canonical-hash')).contentSha256;
    const {assertTaskInputsWritable}=require(dist('shared','task-input-lifecycle'));
    assert.equal(db.pragma('user_version',{simple:true}),131);
    const at=h=>'2026-03-10T'+String(h).padStart(2,'0')+':00:00.000Z';
    const batch=db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_at,updated_at)
      VALUES (?,'scope','process',?,'confirmed',?,?)`);
    const task=db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_status,creator_name,target_summary,
      process_code,production_batch_id,data_origin,analysis_completed_at,created_at,updated_at)
      VALUES (?,?,'current_optimization','review_completed','test','synthetic','scope',?,'IMPORTED',?,?,?)`);
    const make=key=>{
      batch.run(key,key,at(1),at(1));
      const id=Number(task.run('TEST-'+key,'synthetic',key,at(3),at(1),at(3)).lastInsertRowid);
      db.prepare('INSERT INTO task_product_result_values(task_id,field_code,field_name,unit,actual_value_number) VALUES (?,?,?,?,?)')
        .run(id,'Y','Synthetic target','kg',35);
      assert.throws(()=>assertTaskInputsWritable(db,id),e=>e.errorCode==='TASK_INPUTS_FROZEN');
      return id;
    };
    const a=make('A'),b=make('B');
    const original=()=>hash([
      db.prepare('SELECT * FROM analysis_tasks ORDER BY id').all(),
      db.prepare('SELECT * FROM task_product_result_values ORDER BY id').all(),
      db.prepare('SELECT * FROM prediction_observations ORDER BY id').all(),
      db.prepare('SELECT * FROM production_evidence_snapshots ORDER BY id').all(),
      db.prepare('SELECT * FROM model_qualifications ORDER BY id').all(),
    ]);
    const before=original();
    db.exec(`CREATE TEMP TABLE events(id TEXT PRIMARY KEY,stream TEXT NOT NULL,request TEXT NOT NULL,
      rev INTEGER NOT NULL, previous TEXT, lineage TEXT, body TEXT NOT NULL,
      UNIQUE(stream,request), UNIQUE(stream,rev), UNIQUE(stream,lineage));
      CREATE TEMP TABLE audits(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TEMP TRIGGER immutable_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
      CREATE TEMP TRIGGER immutable_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;`);
    const base={taskId:a,executionId:1,productionBatchId:'A',processCode:'scope',sampleId:'A-1',targetField:'Y',unit:'kg'};
    const other={...base,taskId:b,executionId:2,productionBatchId:'B',sampleId:'B-1'};
    const link={id:'first',modelId:6,trainingRunId:'run-1'};
    const first={...base,...link,purpose:'ANALYSIS',value:1,issuedAt:at(3),windowStart:at(5),windowEnd:at(10)};
    const second={...first,id:'second',issuedAt:at(8),value:7};
    const execution={...base,actionField:'A-setpoint',executedAt:at(4),confirmed:true,
      windowStart:at(5),windowEnd:at(10),forecastRef:link};
    const fact={...base,lineageId:'L0',sourceRecordId:'R0',verified:true,value:0,sampledAt:at(6),availableAt:at(12)};
    const otherFact={...fact,...other,lineageId:'LB',sourceRecordId:'RB',sampledAt:at(7),availableAt:at(8)};
    const correction={...fact,lineageId:'L1',sourceRecordId:'R1',value:1.75,availableAt:at(13)};
    const cmd={action:'APPEND',parent:null,taskId:a,executionId:1,sampleId:'A-1',targetField:'Y',
      lineageId:'L0',sourceRecordId:'R0',requestId:'k0'};
    const items=new Map([fact,otherFact,correction].map(f=>[f.lineageId,f]));
    let allowed=true,actor=7,auditFault=false,casLost=false,deniedRead=false;
    let context={},override=null,reads=0;
    const decode=row=>row?JSON.parse(row.body):null;
    const event=id=>decode(db.prepare('SELECT body FROM events WHERE id=?').get(id));
    const head=stream=>decode(db.prepare('SELECT body FROM events WHERE stream=? ORDER BY rev DESC LIMIT 1').get(stream));
    const count=()=>[db.prepare('SELECT count(*) n FROM events').get().n,db.prepare('SELECT count(*) n FROM audits').get().n];
    const port={immediate:body=>db.transaction(()=>body({
      authorize:()=>{if(deniedRead)throw Error('rights unavailable');return {allowed,actorId:actor};},
      context:req=>{
        reads++;
        const row=db.prepare(`SELECT t.is_archived, t.analysis_completed_at,b.status FROM analysis_tasks t
          JOIN production_batches b ON b.id=t.production_batch_id AND b.process_code=t.process_code WHERE t.id=?`).get(req.taskId);
        return {inputsFrozen:!!row?.analysis_completed_at,archived:!!row?.is_archived,confirmedBatch:row?.status==='confirmed',
          frozen:req.taskId===b?{...execution,...other,forecastRef:null}:execution,
          forecastDigest:req.taskId===b?null:hash(first),candidates:[second,first],...context};
      },
      measurement:id=>override || items.get(id) || null,
      byRequest:(stream,id)=>decode(db.prepare('SELECT body FROM events WHERE stream=? AND request=?').get(stream,id)),head,
      auditFor:id=>decode(db.prepare('SELECT body FROM audits WHERE id=?').get(id)),
      previouslyUsed:(stream,id)=>!!db.prepare('SELECT 1 FROM events WHERE stream=? AND lineage=?').get(stream,id),
      appendIfCurrent:item=>{
        if(casLost || (head(item.stream)?.id??null)!==item.previous)return false;
        return db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?)').run(item.id,item.stream,item.requestId,item.revision,
          item.previous,item.observation?.fact.lineageId??null,JSON.stringify(item)).changes===1;
      },
      audit:entry=>{if(auditFault)throw Error('synthetic audit failure');
        db.prepare('INSERT INTO audits VALUES(?,?)').run(entry.id,JSON.stringify(entry));},
    })).immediate()};
    const submit=req=>run(port,req);
    for(const bad of [{actorId:3},{value:5},{registeredAt:at(17)},{verified:true},{taskId:String(a)},{action:'APPROVE'}])
      assert.throws(()=>submit({...cmd,...bad}),/INVALID_REQUEST/);
    allowed=false;assert.throws(()=>submit(cmd),/FORBIDDEN/);allowed=true;
    deniedRead=true;assert.throws(()=>submit(cmd),/rights unavailable/);deniedRead=false;
    assert.equal(reads,0);
    for(const bad of [{inputsFrozen:false},{archived:true},{confirmedBatch:false},{frozen:{...execution,taskId:b}}]){
      context=bad;assert.throws(()=>submit(cmd),/SCOPE/);
    }
    context={frozen:{...execution,actionField:'Y'}};
    assert.deepEqual(submit(cmd),{state:'PENDING',reason:'EXECUTION'});context={};
    for(const bad of [{productionBatchId:'B'},{executionId:2},{targetField:'A-setpoint'},{sampleId:'B-1'},
      {lineageId:'other'},{sourceRecordId:'unknown'},{sampledAt:at(3)},{sampledAt:at(11)},{unit:'g'},
      {verified:false},{value:null},{availableAt:at(5)},{availableAt:'9999-12-31T23:59:59.999Z'}]){
      override={...fact,...bad};assert.equal(submit(cmd).state,'PENDING',JSON.stringify(bad));
    }
    override=null;assert.equal(submit({...cmd,lineageId:'unlocated'}).state,'PENDING');
    assert.deepEqual(count(),[0,0]);
    // A driver may resolve successfully even when a trigger silently ignores
    // the write. Never keep the event or return a success receipt in that case.
    db.exec("CREATE TEMP TRIGGER ignore_audit BEFORE INSERT ON audits BEGIN SELECT RAISE(IGNORE); END;");
    assert.throws(()=>submit(cmd),/UNCONFIRMED/);
    assert.deepEqual(count(),[0,0]);
    db.exec('DROP TRIGGER ignore_audit');
    const review=require(dist('services','task-observation-journal')).readCurrentTaskObservation;
    const selected={taskId:a,executionId:1,sampleId:'A-1',targetField:'Y'};
    const selectionB={...selected,taskId:b,executionId:2,sampleId:'B-1'};
    let rejectRead=false,readFailure=false,readAccesses=0,missingAudit=false,overrideRows=null,observedOverride=null;
    const readPort={snapshot:body=>db.transaction(()=>body({
      authorizeRead:()=>{
        if(readFailure)throw Error('identity service unavailable');
        return {allowed:!rejectRead,actorId:8};
      },
      context:sel=>{
        readAccesses++;
        return {inputsFrozen:true,confirmedBatch:true,archived:false,
          frozen:sel.taskId===b?{...execution,...other,forecastRef:null}:execution,
          forecastDigest:sel.taskId===b?null:hash(first),candidates:[second,first],...context};
      },
      head,
      history:stream=>overrideRows||db.prepare('SELECT body FROM events WHERE stream=? ORDER BY rev').all(stream).map(decode),
      auditFor:id=>missingAudit?null:decode(db.prepare('SELECT body FROM audits WHERE id=?').get(id)),
      measurement:(lineage,source)=>{
        if(observedOverride)return observedOverride;
        const row=items.get(lineage);
        return row?.sourceRecordId===source?row:null;
      },
    }))()};
    const current=(sel=selected)=>review(readPort,sel);
    assert.throws(()=>current({...selected,actorId:8}),/INVALID_REQUEST/);
    rejectRead=true;assert.throws(()=>current(),/FORBIDDEN/);rejectRead=false;
    readFailure=true;assert.throws(()=>current(),/identity service unavailable/);readFailure=false;
    assert.equal(readAccesses,0);assert.deepEqual(current(),{state:'EMPTY'});
    const preview=(patch,reason)=>{
      context=patch;
      db.exec('SAVEPOINT inspect');
      try{const receipt=submit(cmd);assert.equal(receipt.attribution,'MEASUREMENT_ONLY');
        assert.equal(event(receipt.eventId).observation.result.reason,reason);
        context={};assert.equal(current().forecast,null,'new candidate cannot upgrade a past non-match');}
      finally{db.exec('ROLLBACK TO inspect; RELEASE inspect');context={};}
    };
    preview({candidates:[first,first]},'FORECAST_AMBIGUOUS');
    preview({candidates:[{...first,value:99}]},'FORECAST_MISMATCH');
    preview({candidates:[{...first,issuedAt:at(7)}]},'LATE_PREDICTION');
    const rb=submit({...cmd,taskId:b,executionId:2,sampleId:'B-1',lineageId:'LB',sourceRecordId:'RB'});
    assert.equal(rb.attribution,'MEASUREMENT_ONLY');assert.equal(event(rb.eventId).observation.result.reason,'NO_PREDICTION');
    assert.deepEqual(count(),[1,1]);
    assert.equal(current(selectionB).value,0);assert.equal(current(selectionB).forecast,null);
    assert.deepEqual(current(),{state:'EMPTY'});
    auditFault=true;assert.throws(()=>submit(cmd),/synthetic audit failure/);auditFault=false;
    assert.deepEqual(count(),[1,1]);casLost=true;assert.throws(()=>submit(cmd),/STALE_REVISION/);casLost=false;
    const ra=submit(cmd);
    assert.equal(ra.attribution,'MATCHED');assert.equal(ra.revision,1);
    const entry=event(ra.eventId),digest=hash(entry);
    assert.equal(entry.observation.fact.value,0);
    assert.equal(entry.observation.result.forecastId,'first');
    assert.equal(entry.observation.forecastHash,hash(first));
    const snap=current();
    assert.equal(snap.state,'OBSERVED');assert.equal(snap.value,0);
    assert.deepEqual(snap.forecast,{id:'first',predicted:1,absoluteError:1});
    assert.equal(snap.field,'Y');assert.equal(snap.unit,'kg');
    assert.equal(snap.sampledAt,at(6));assert.equal(snap.availableAt,at(12));
    assert.equal(snap.registeredAt,entry.registeredAt);
    for(const candidates of [[first,first],[{...first,value:99}],[second],[]]){
      context={candidates};assert.equal(current().forecast,null);assert.equal(current().value,0);
    }
    context={confirmedBatch:false};assert.deepEqual(current(),{state:'PENDING',reason:'SCOPE'});
    context={frozen:{...execution,processCode:'other'}};assert.deepEqual(current(),{state:'PENDING',reason:'HISTORY'});
    context={};missingAudit=true;assert.deepEqual(current(),{state:'PENDING',reason:'HISTORY'});missingAudit=false;
    observedOverride={...fact,value:555};assert.deepEqual(current(),{state:'PENDING',reason:'SOURCE'});observedOverride=null;
    items.delete('L0');assert.deepEqual(current(),{state:'PENDING',reason:'SOURCE'});items.set('L0',fact);
    assert.deepEqual(count(),[2,2]);
    console.log('04-C EXACT A/Y, late A after B, named forecast only, zero, pending, forecast drift and no prediction');
    const amend={...cmd,action:'CORRECT',parent:ra.eventId,requestId:'k1',reason:'retest',lineageId:'L1',sourceRecordId:'R1'};
    assert.throws(()=>submit({...amend,requestId:cmd.requestId}),/IDEMPOTENCY_CONFLICT/);
    assert.throws(()=>submit({...amend,lineageId:'L0',sourceRecordId:'R0'}),/DUPLICATE_SOURCE/);
    override={...correction,sampledAt:at(7)};assert.throws(()=>submit(amend),/SAMPLE_CHANGED/);override=null;
    context={frozen:{...execution,unit:'g'}};assert.throws(()=>submit(amend),/FROZEN_CONTEXT_CHANGED/);context={};
    const corrected=submit(amend);
    assert.equal(corrected.revision,2);assert.equal(event(corrected.eventId).previous,ra.eventId);
    assert.equal(event(corrected.eventId).observation.fact.value,1.75);
    assert.equal(current().eventId,corrected.eventId);
    assert.equal(current().value,1.75);assert.equal(current().forecast.absoluteError,0.75);
    const newest=event(corrected.eventId);
    for(const bad of [[newest],[entry],[newest,entry],[{...entry,actorId:999},newest],
        [{...entry,requestId:'other'},newest],[{...entry,previous:'missing'},newest]]){
      overrideRows=bad;
      assert.deepEqual(current(),{state:'PENDING',reason:'HISTORY'});
    }
    overrideRows=null;
    assert.throws(()=>submit({...amend,requestId:'other'}),/STALE_REVISION/);
    assert.deepEqual(submit(cmd),{...ra,state:'REPLAYED',current:false});
    actor=8;assert.throws(()=>submit(cmd),/IDEMPOTENCY_CONFLICT/);actor=7;
    allowed=false;assert.throws(()=>submit(amend),/FORBIDDEN/);allowed=true;
    const revoke={action:'REVOKE',parent:corrected.eventId,taskId:a,executionId:1,sampleId:'A-1',
      targetField:'Y',requestId:'k2',reason:'sample withdrawn'};
    auditFault=true;assert.throws(()=>submit(revoke),/synthetic audit failure/);auditFault=false;
    assert.equal(head(entry.stream).id,corrected.eventId);
    const terminal=submit(revoke);assert.equal(terminal.revision,3);assert.equal(terminal.attribution,'REVOKED');
    assert.equal(event(terminal.eventId).observation,null);assert.equal(event(terminal.eventId).previous,corrected.eventId);
    assert.deepEqual(submit(revoke),{...terminal,state:'REPLAYED'});
    assert.deepEqual(current(),{state:'REVOKED',eventId:terminal.eventId,revision:3});
    assert.deepEqual(submit(cmd),{...ra,state:'REPLAYED',current:false});
    assert.equal(current().state,'REVOKED');assert.equal(current(selectionB).state,'OBSERVED');
    rejectRead=true;assert.throws(()=>current(),/FORBIDDEN/);rejectRead=false;
    console.log('PASS T08 CURRENT OBSERVATION READ BOUNDARY');
    assert.throws(()=>submit({...amend,parent:terminal.eventId,requestId:'post'}),/REVOKED/);
    assert.deepEqual(count(),[4,4]);assert.equal(hash(event(ra.eventId)),digest);
    assert.throws(()=>db.prepare('UPDATE events SET rev=0 WHERE id=?').run(ra.eventId),/immutable/);
    assert.throws(()=>db.prepare('DELETE FROM events WHERE id=?').run(ra.eventId),/immutable/);
    assert.equal(before,original());assert.equal(db.pragma('user_version',{simple:true}),131);
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
    console.log('04-C PASS SQLite temporary adapter, retry, stale writer, rollback, correction, revoke; no product migration or qualification');exit=0;
  }catch(e){console.error(e.stack||e);}
  finally{try{product?.closeDatabase();fs.rmSync(dir,{recursive:true,force:true});}catch(e){console.error(e);exit=1;}app.exit(exit);}
}).catch(e=>{console.error(e);app.exit(1);});
