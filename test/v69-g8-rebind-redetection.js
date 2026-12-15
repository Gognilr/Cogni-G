'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
if(!process.versions.electron){
 const dir=fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-redetection-')),env={...process.env,G8_REDETECTION_DIR:dir,TEMP:dir,TMP:dir};
 delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;let code=1;
 try{const result=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,stdio:'inherit',windowsHide:true});if(result.error)throw result.error;code=result.status??1;}
 finally{assert.ok(path.resolve(dir).startsWith(path.resolve(require('./helpers/qa-scratch')('E:/CogniG-scratch'))+path.sep));fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}process.exit(code);
}
const {app}=require('electron'),dir=process.env.G8_REDETECTION_DIR;
app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(async()=>{
  let database,code=1;
  try {
    process.env.COGNIG_RUNTIME_MODE='PRODUCTION';
    database=require(path.join(root,'dist/main/database'));const db=database.initDatabase(path.join(dir,'gate.db'));
    const packs=require(path.join(root,'dist/services/industry-pack-service'));
    const pack=packs.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));
    packs.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});
    const field='fcc_feed_preheat_temp',start='2026-10-01T00:00:00',end='2026-10-01T06:00:00';
    db.exec('UPDATE field_dictionary SET is_steady_key=0,is_steady_required=0');
    db.prepare('UPDATE field_dictionary SET is_steady_key=1 WHERE field_code=?').run(field);
    const batch=require(path.join(root,'dist/services/import-receipt-service')).writeImportReceipt({fileName:'rebind-redetection.csv',fileSha256:'d'.repeat(64),
      rowCount:73,timeFrom:start,timeTo:end,status:'imported',processCode:'fcc',importedBy:'更正重检门',sourceDeclaredBy:'更正重检门',sourceDeclaredAt:new Date().toISOString()},db);
    const readings=Array.from({length:73},(_,i)=>({sampledAt:new Date(Date.UTC(2026,9,1,0,i*5)).toISOString().slice(0,19),value:200+Math.sin(i)*0.02}));
    require('./helpers/canonical-historian-fixture')(db,{batchId:batch,processCode:'fcc',fieldCode:field,readings});
    const service=require(path.join(root,'dist/services/historian-import-service')).historianImportService;
    const opts={windowHours:2,stepMinutes:30};
    const first=service.detectSteadyWindows(batch,opts,'fcc');
    assert.ok(first.windows.length,'G8_REDETECTION_FIXTURE_HAS_INITIAL_WINDOW');
    const id=first.windows[0].window_id;
    db.prepare("UPDATE steady_state_windows SET status='confirmed' WHERE window_id=?").run(id);
    db.prepare(`INSERT INTO historian_rebind_jobs(job_id,profile_id,profile_version,from_revision,to_revision,reason,status,created_at)
      VALUES('g8-redetection','fixture',1,1,2,'CHANGE','QUEUED',?)`).run(new Date().toISOString());
    require(path.join(root,'dist/services/rebind-downstream')).markRebindDownstream(db,batch,'g8-redetection',[field],1,2);
    const reader=require(path.join(root,'dist/services/authorized-historian-reader')).createProcessHistorianReader(db,{processCode:'fcc',purpose:'training'});
    assert.equal(reader.readFieldSeries({fieldCode:field,start,end,pageSize:100}).points.length,0,'G8_OLD_CORRECTED_WINDOW_STILL_EXCLUDED_FROM_TRAINING');
    console.log('PASS G8_OLD_CORRECTED_WINDOW_STILL_EXCLUDED_FROM_TRAINING');
    let rerun;
    try {rerun=await service.detectSteadyWindowsInBackground(batch,opts,'fcc');}
    catch(error){assert.fail('G8_REBIND_CAN_REDETECT_CURRENT_DATA: '+error.message);}
    assert.ok(rerun.windows.length,'G8_REBIND_CAN_REDETECT_CURRENT_DATA');
    assert.ok(rerun.windows.every(row=>row.window_id!==id),'G8_REBIND_REDETECTION_DOES_NOT_REUSE_OLD_CONFIRMED_WINDOW');
    assert.ok(require(path.join(root,'dist/services/rebind-downstream')).isCorrectedWindow(db,id),'G8_OLD_CONFIRMED_WINDOW_CORRECTION_IS_IMMUTABLE');
    console.log('PASS G8_REBIND_CAN_REDETECT_CURRENT_DATA');
    console.log('PASS G8_OLD_CONFIRMED_WINDOW_CORRECTION_IS_IMMUTABLE');
    code=0;
  }catch(error){console.error('FAIL',error.stack||error);}
  finally {if(database)database.closeDatabase();app.exit(code);}
});
