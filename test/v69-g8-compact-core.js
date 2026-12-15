'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
if(!process.versions.electron){
  const scratch=require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-compact-core');fs.mkdirSync(scratch,{recursive:true});
  const dir=fs.mkdtempSync(path.join(scratch,'run-')),env={...process.env,G8_COMPACT_RUN_DIR:dir,TEMP:dir,TMP:dir};
  delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;
  let code=1;
  try{const r=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,stdio:'inherit',windowsHide:true});
    if(r.error)throw r.error;code=typeof r.status==='number'?r.status:1;}
  finally{assert.ok(path.resolve(dir).startsWith(path.resolve(scratch)+path.sep));fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
  process.exit(code);
} else {
  const {app}=require('electron'),dir=process.env.G8_COMPACT_RUN_DIR;
  app.setPath('userData',path.join(dir,'userData'));
  app.whenReady().then(()=>{
    let database,passed=0,failed=0;
    const check=(name,fn)=>{try{fn();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name,e.stack||e);}};
    try{
      process.env.COGNIG_RUNTIME_MODE='PRODUCTION';
      database=require(path.join(root,'dist/main/database'));const db=database.initDatabase(path.join(dir,'core.db'));
      const packs=require(path.join(root,'dist/services/industry-pack-service'));
      const pack=packs.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));
      packs.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});
      const migration=require(path.join(root,'dist/main/migrations/v119'));
      migration.verifyV119CompactHistorian(db);
      const writer=require(path.join(root,'dist/services/historian-compact-observation-writer'));
      const {HistorianFieldReadService}=require(path.join(root,'dist/services/historian-field-read-service'));
      const Adapter=require(path.join(root,'dist/services/historian-field-read-compact-adapter')).HistorianFieldReadSqliteAdapter;
      const reader=new HistorianFieldReadService(new Adapter(db));
      const field='fcc_feed_preheat_temp',at='2026-10-01T00:00:00';
      const receipt=name=>{
        const id=require(path.join(root,'dist/services/import-receipt-service')).writeImportReceipt({fileName:name+'.csv',fileSha256:require('node:crypto').createHash('sha256').update(name).digest('hex'),
          rowCount:1,timeFrom:at,timeTo:at,status:'imported',processCode:'fcc',importedBy:'紧凑规范层门',sourceDeclaredBy:'紧凑规范层门',sourceDeclaredAt:new Date().toISOString()},db);
        db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)").run(id,new Date().toISOString());return id;
      };
      const a=receipt('compact-a'),b=receipt('compact-b'),c=receipt('compact-c');
      const read=(fieldCode=field)=>reader.readFieldSeries({processCode:'fcc',purpose:'task',allowedBatchIds:[a,b,c],fieldCode,pageSize:10}).points;
      db.transaction(()=>{for(const[batch,value]of [[a,100],[b,100],[c,110]])writer.ingestObservations(db,batch,[{fieldCode:field,sampledAt:at,value}]);})();
      check('G8_COMPACT_CANONICAL_MULTI_SOURCE_AND_CONFLICT',()=>{
        const point=read()[0];assert.equal(point.value,100);assert.deepEqual(point.sources.map(s=>s.receiptId),[a,b]);assert.equal(point.openConflicts.length,1);
        assert.equal(point.openConflicts[0].incomingValue,110);assert.ok(!('observation_id' in point));
        assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='historian_samples'").get(),undefined);
      });
      const frozen=JSON.stringify(read()[0]);
      db.transaction(()=>writer.removeReceiptContribution(db,a))();
      check('G8_COMPACT_REMOVE_ONE_EQUAL_SOURCE_PRESERVES_OTHER',()=>{
        assert.deepEqual(read()[0].sources.map(s=>s.receiptId),[b]);assert.equal(read()[0].value,100);
      });
      db.transaction(()=>writer.removeReceiptContribution(db,b))();
      check('G8_COMPACT_DELETE_WINNER_PROMOTES_CONFLICTING_RECEIPT',()=>{
        assert.equal(read()[0].value,110);assert.deepEqual(read()[0].sources.map(s=>s.receiptId),[c]);assert.equal(read()[0].openConflicts.length,0);
        assert.equal(JSON.parse(frozen).value,100);
      });
      const field2='fcc_riser_outlet_temp';
      check('G8_COMPACT_TRANSACTION_ROLLBACK_CANNOT_POISON_FIELD_ID_CACHE',()=>{
        assert.throws(()=>db.transaction(()=>{writer.ingestObservations(db,a,[{fieldCode:field2,sampledAt:at,value:500}]);throw Error('forced rollback');})(),/forced rollback/);
        assert.equal(db.prepare('SELECT 1 FROM historian_field_keys WHERE field_code=?').get(field2),undefined);
        db.transaction(()=>writer.ingestObservations(db,b,[{fieldCode:field2,sampledAt:at,value:501}]))();
        assert.equal(read(field2)[0].value,501);
      });
      check('G8_COMPACT_EXISTING_CANDIDATE_SET_REPLAY_ORDER_IS_STABLE',()=>{
        const key=db.prepare('SELECT field_id FROM historian_field_keys WHERE field_code=?').get(field2).field_id;
        const empty=writer.removeReceiptContribution(db,b,[field2],{preserveEmpty:true});
        writer.ingestObservations(db,b,[{fieldCode:field2,sampledAt:at,value:503},{fieldCode:field2,sampledAt:at,value:501}],{allowEmptyObservationKeys:new Set(empty.map(writer.observationKeyToken))});
        writer.pruneEmptyObservationKeys(db,empty);
        assert.equal(read(field2)[0].value,501);assert.equal(db.prepare('SELECT field_id FROM historian_field_keys WHERE field_code=?').get(field2).field_id,key);
      });
      check('G8_COMPACT_DESCENDING_CURSOR_IS_STABLE_AND_SCOPE_BOUND',()=>{
        writer.ingestObservations(db,a,Array.from({length:8},(_,i)=>({fieldCode:field2,sampledAt:`2026-10-01T00:01:0${i}`,value:510+i})));
        const req={processCode:'fcc',purpose:'task',allowedBatchIds:[a,b,c],fieldCode:field2,pageSize:3,order:'desc'};
        const one=reader.readFieldSeries(req),two=reader.readFieldSeries({...req,cursor:one.nextCursor});
        assert.equal(one.points[0].sampledAt,'2026-10-01T00:01:07');assert.equal(two.points[0].sampledAt,'2026-10-01T00:01:04');
        assert.equal(new Set([...one.points,...two.points].map(p=>p.sampledAt)).size,6);
        assert.throws(()=>reader.readFieldSeries({...req,order:'asc',cursor:one.nextCursor}),/CURSOR_INVALID/);
      });
      check('G8_COMPACT_REJECTS_NONCANONICAL_WALL_TIME_AT_WRITE',()=>{
        assert.throws(()=>writer.ingestObservations(db,a,[{fieldCode:field2,sampledAt:'2026-02-30T00:00:00',value:1}]),/TIME|TIMESTAMP|墙上/);
      });
    }catch(error){failed++;console.error('FAIL G8_COMPACT_SETUP',error.stack||error);}
    finally{if(database)database.closeDatabase();console.log(`G8_COMPACT_CORE passed=${passed} failed=${failed}`);app.exit(failed?1:0);}
  });
}
