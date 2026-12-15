'use strict';
// 04-D: the journal under test is the compiled product service. The persistence
// and ACL adapters are disposable test doubles, not product migrations or grants.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { fork } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { recordTaskObservation } = require('../dist/services/task-observation-journal');
const at = hour => '2025-02-01T'+String(hour).padStart(2,'0')+':00:00.000Z';
const scope = {taskId:1, executionId:2, sampleId:'A-1',targetField:'Y'};
const identity = {...scope,processCode:'P',productionBatchId:'B',unit:'kg'};
const frozen = {...identity,confirmed:true,actionField:'A',executedAt:at(1),
  windowStart:at(2),windowEnd:at(5),forecastRef:null};
const append = {...scope,requestId:'initial',action:'APPEND',parent:null,lineageId:'L0',sourceRecordId:'R0'};
const correction = parent=>({...append,requestId:'update',action:'CORRECT',parent,
  reason:'test corrected value',lineageId:'L1',sourceRecordId:'R1'});
const revoke = parent=>({...scope,requestId:'remove',action:'REVOKE',parent,reason:'test retraction'});
const decode = row=>row?JSON.parse(row.body):null;
const waitFor = file=>{
  const until=Date.now()+15000,signal=new Int32Array(new SharedArrayBuffer(4));
  while(!fs.existsSync(file)){
    if(Date.now()>until) throw Error('rendezvous timeout: '+path.basename(file));
    Atomics.wait(signal,0,0,10);
  }
};
function adapter(db,race) {
  const latest=stream=>decode(db.prepare('SELECT body FROM events WHERE stream=? ORDER BY rev DESC LIMIT 1').get(stream));
  return {immediate:body=>{
    if(race?.side==='queued') {
      waitFor(race.lock);
      // A failed immediate transaction is necessary: merely parallel launches
      // could execute serially and never test actual contention.
      db.exec('PRAGMA busy_timeout=0');
      assert.throws(()=>db.exec('BEGIN IMMEDIATE'),e=>e.errcode===5,'expected SQLITE_BUSY from other writer');
      fs.writeFileSync(race.busy,'SQLITE_BUSY',{flag:'wx'});
    }
    db.exec('PRAGMA busy_timeout=12000; BEGIN IMMEDIATE');
    try {
      if(race?.side==='first') {
        fs.writeFileSync(race.lock,'LOCKED',{flag:'wx'});
        waitFor(race.busy);
      }
      const receipt=body({
        authorize:()=>({allowed:db.prepare('SELECT ok FROM access').get().ok===1,actorId:7}),
        context:()=>({inputsFrozen:true,confirmedBatch:true,archived:false,frozen,
          forecastDigest:null,candidates:[]}),
        measurement:(lineageId,sourceRecordId)=>{
          const n=['L0','L1'].indexOf(lineageId);
          return n<0 || sourceRecordId!=='R'+n ? null : {...identity,lineageId,sourceRecordId,
            verified:true,sampledAt:at(3),availableAt:at(6+n),value:n};
        },
        byRequest:(stream,key)=>decode(db.prepare('SELECT body FROM events WHERE stream=? AND request=?').get(stream,key)),
        head:latest,
        auditFor:id=>decode(db.prepare('SELECT body FROM audit WHERE id=?').get(id)),
        previouslyUsed:(stream,id)=>!!db.prepare('SELECT 1 FROM events WHERE stream=? AND lineage=?').get(stream,id),
        appendIfCurrent:item=>{
          if((latest(item.stream)?.id??null)!==item.previous)return false;
          return db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)').run(item.id,item.stream,item.revision,
            item.requestId,item.observation?.fact.lineageId??null,JSON.stringify(item)).changes===1;
        },
        audit:entry=>{
          db.prepare('INSERT INTO audit VALUES (?,?)').run(entry.id,JSON.stringify(entry));
          if(race?.side==='first'&&race.mode==='audit')throw Error('TEST_AUDIT_ROLLBACK');
          if(race?.side==='first'&&race.mode==='rights')db.exec('UPDATE access SET ok=0');
        }
      });
      db.exec('COMMIT');
      return receipt;
    } catch (e) {db.exec('ROLLBACK');throw e;}
  }};
}
function child(dir,mode,side,parent){
  assert.ok(process.send && path.dirname(dir)===os.tmpdir() && /^cognig-t08-[a-zA-Z0-9]+$/.test(path.basename(dir)));
  const db=new DatabaseSync(path.join(dir,'fixture.db'),{open:true});
  const cmd=mode==='race'?(side==='first'?correction(parent):revoke(parent)):append;
  try {
    const race={side,mode,lock:path.join(dir,'locked'),busy:path.join(dir,'busy')};
    try { process.send(recordTaskObservation(adapter(db,race),cmd)); }
    catch(e) {
      if(!['TEST_AUDIT_ROLLBACK','OBSERVATION_STALE_REVISION','OBSERVATION_FORBIDDEN'].includes(e.message))throw e;
      process.send({error:e.message});
    }
  } finally {db.close();}
}
function launch(dir,mode,side,parent){
  return new Promise((resolve,reject)=>{
    let out;
    const worker=fork(__filename,['worker',dir,mode,side,parent||'none'],{timeout:35000,execArgv:[]});
    worker.on('message',x=>{out=x;});
    worker.once('error',reject);
    worker.once('close',(code,signal)=>code===0&&out?resolve(out):reject(Error('worker '+side+' failed: '+code+' '+signal)));
  });
}
async function pair(mode) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cognig-t08-'));
  const db=new DatabaseSync(path.join(dir,'fixture.db'));
  try {
    db.exec('CREATE TABLE events(id TEXT PRIMARY KEY,stream TEXT,rev INTEGER,request TEXT,lineage TEXT,body TEXT,'+
      'UNIQUE(stream,rev),UNIQUE(stream,request),UNIQUE(stream,lineage));'+
      'CREATE TABLE audit(id TEXT PRIMARY KEY REFERENCES events(id),body TEXT);'+
      'CREATE TABLE access(ok INTEGER); INSERT INTO access VALUES(1);');
    const parent=mode==='race'?recordTaskObservation(adapter(db),append).eventId:null;
    const outcomes=await Promise.allSettled(['first','queued'].map(side=>launch(dir,mode,side,parent)));
    for(const o of outcomes)if(o.status==='rejected')throw o.reason;
    const [left,right]=outcomes.map(o=>o.value);
    assert.equal(fs.readFileSync(path.join(dir,'busy'),'utf8'),'SQLITE_BUSY');
    const events=db.prepare('SELECT body FROM events ORDER BY rev').all().map(decode);
    const audit=db.prepare('SELECT body FROM audit ORDER BY rowid').all().map(decode);
    assert.equal(events.length,mode==='race'?2:1);
    assert.deepEqual(audit.map(a=>a.id),events.map(e=>e.id));
    assert.deepEqual(audit.map(a=>a.requestHash),events.map(e=>e.requestHash));
    assert.equal(events[0].observation.fact.value,0);
    const head=events.at(-1);
    assert.equal(head.id,mode==='audit'?right.eventId:left.eventId);
    if(mode==='audit'){
      assert.equal(left.error,'TEST_AUDIT_ROLLBACK');
      assert.equal(right.state,'RECORDED');
      assert.equal(right.revision,1);
    }else{
      assert.equal(left.state,'RECORDED');
      if(mode==='same'){
        assert.equal(right.state,'REPLAYED');
        assert.equal(right.eventId,left.eventId);
      }else if(mode==='rights'){
        assert.equal(right.error,'OBSERVATION_FORBIDDEN');
        assert.equal(db.prepare('SELECT ok FROM access').get().ok,0);
      }else{
        assert.equal(right.error,'OBSERVATION_STALE_REVISION');
        assert.equal(head.previous,parent);
        assert.equal(head.action,'CORRECT');
        assert.equal(head.observation.fact.value,1);
        assert.equal(head.revision,2);
      }
    }
    console.log('PASS T08 BUSY '+mode+' '+events.length+' event(s) and '+audit.length+' audit(s)');
  }finally{
    db.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
  }
}
if(process.argv[2]==='worker')child(...process.argv.slice(3));
else (async()=>{
  for(const mode of ['same','race','audit','rights'])await pair(mode);
  console.log('PASS T08 FOUR TWO-PROCESS RACES');
})().catch(e=>{console.error(e);process.exitCode=1;});
