'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),SCRATCH=require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-product-scale');
if(!process.versions.electron){
  fs.mkdirSync(SCRATCH,{recursive:true});const dir=fs.mkdtempSync(path.join(SCRATCH,'run-'));
  const env={...process.env,G8_SCALE_DIR:dir,TEMP:dir,TMP:dir};delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;
  (async()=>{let code=1,peakWorkingSetBytes=0,resourceFailure=false,timer;
    try{
      const child=require('node:child_process').spawn(require('electron'),['--no-sandbox',__filename],{cwd:ROOT,env,stdio:'inherit',windowsHide:true});
      if(process.platform==='win32')timer=setInterval(()=>{
        try{
          const bytes=Number(require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-Command',`(Get-Process -Id ${child.pid} -ErrorAction Stop).WorkingSet64`],{encoding:'utf8',windowsHide:true}).trim());
          peakWorkingSetBytes=Math.max(peakWorkingSetBytes,bytes);
          if(bytes>2*1024**3){resourceFailure=true;console.error(`FAIL G8_SCALE_BOUNDED_PROCESS_MEMORY: ${bytes} > 2147483648`);child.kill();}
        }catch{/* Child may have exited between the timer and the process lookup. */}
      },2000);
      code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',status=>resolve(resourceFailure?1:(status??1)));});
      if(timer)clearInterval(timer);
      const file=path.join(dir,'receipt.json');
      const result=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
      Object.assign(result,{peakWorkingSetBytes,memoryLimitBytes:2*1024**3,resourceFailure,exit:code});
      fs.writeFileSync(path.join(SCRATCH,`receipt-${process.env.G8_SCALE_ROWS||34483}.json`),JSON.stringify(result,null,2));
      if(code===0)console.log('PASS G8_SCALE_BOUNDED_PROCESS_MEMORY',peakWorkingSetBytes);
    }finally{if(timer)clearInterval(timer);assert.ok(path.resolve(dir).startsWith(path.resolve(SCRATCH)+path.sep));fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250});}
    process.exit(code);
  })().catch(e=>{console.error(e);process.exit(1);});
}else{
const {app}=require('electron'),dir=process.env.G8_SCALE_DIR;app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(async()=>{let database,code=1;try{
  process.env.COGNIG_RUNTIME_MODE='PRODUCTION';database=require(path.join(ROOT,'dist/main/database'));
  const db=database.initDatabase(path.join(dir,'scale.db'));
  const packs=require(path.join(ROOT,'dist/services/industry-pack-service'));
  const pack=packs.parsePackFile(fs.readFileSync(path.join(ROOT,'resources/industry-packs/fcc.cgpack'),'utf8'));
  packs.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});
  const fields=db.prepare("SELECT field_code FROM field_dictionary WHERE process_code='fcc' AND data_type='number' ORDER BY field_code LIMIT 30").all().map(r=>r.field_code);
  assert.equal(fields.length,29,'G8_SCALE_ALL_REAL_FCC_NUMERIC_FIELDS');
  const n=Number(process.env.G8_SCALE_ROWS||34483);assert.ok(Number.isSafeInteger(n)&&n>0&&n<=500000);
  const service=require(path.join(ROOT,'dist/services/historian-import-service')).historianImportService;
  for(const field of fields)service.upsertMapping({tag_name:field,field_code:field,scale_factor:1,offset_value:0});
  const file=path.join(dir,'scale.csv'),fd=fs.openSync(file,'w');fs.writeSync(fd,'time,'+fields.join(',')+'\n');
  const base=Date.UTC(2026,0,1);let buffer='';
  for(let i=0;i<n;i++){buffer+=new Date(base+i*60000).toISOString().slice(0,19)+','+fields.map((_,j)=>100+j+i%100).join(',')+'\n';if(i%1000===999){fs.writeSync(fd,buffer);buffer='';}}
  if(buffer)fs.writeSync(fd,buffer);fs.closeSync(fd);
  console.log('G8_SCALE_INPUT',JSON.stringify({rows:n,fields:fields.length,points:n*fields.length,bytes:fs.statSync(file).size}));
  let phase='';const start=performance.now();const report=await service.importFile({filePath:file,layout:'wide',processCode:'fcc',operatorName:'G8合成规模门',
    onProgress:p=>{if(p.phase!==phase){phase=p.phase;console.log('G8_SCALE_PHASE',phase,p.processedRows);}}});
  const importMs=performance.now()-start;
  assert.equal(report.insertedSamples,n*fields.length,'G8_SCALE_PRODUCT_IMPORT_ALL_POINTS');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_observations').get().n,n*fields.length);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_observation_sources WHERE batch_id=?').get(report.batchId).n,n*fields.length);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='historian_samples'").get(),undefined,'G8_SCALE_NO_PROJECTION');
  const reader=require(path.join(ROOT,'dist/services/authorized-historian-reader')).createProcessHistorianReader(db,{processCode:'fcc',purpose:'task'});
  const samples=[];for(let i=0;i<6;i++){const t=performance.now();const page=reader.readFieldSeries({fieldCode:fields[0],start:'2026-01-01T00:00:00',end:'2026-01-01T23:59:00',pageSize:2000});samples.push(performance.now()-t);assert.equal(page.points.length,Math.min(n,1440),'G8_SCALE_FIELD_WINDOW_COMPLETE');assert.deepEqual(page.points[0].sources.map(s=>s.receiptId),[report.batchId]);}
  const plans={};for(const table of ['historian_observation_sources','historian_observation_contributions']){plans[table]=db.prepare(`EXPLAIN QUERY PLAN SELECT field_id,sampled_second FROM ${table} WHERE batch_id=?`).all(report.batchId);assert.match(plans[table].map(r=>r.detail).join('\n'),/SEARCH.*INDEX/,'G8_SCALE_RECEIPT_INDEX_NO_FULL_SCAN');}
  db.pragma('wal_checkpoint(TRUNCATE)');const before=fs.statSync(path.join(dir,'scale.db')).size;const vt=performance.now();db.exec('VACUUM');const vacuumMs=performance.now()-vt;
  const bytes=fs.statSync(path.join(dir,'scale.db')).size;assert.equal(db.pragma('quick_check',{simple:true}),'ok');
  const sizes=db.prepare('SELECT name,SUM(pgsize) bytes FROM dbstat GROUP BY name ORDER BY bytes DESC').all();
  const result={schema:119,rows:n,fields,uniquePoints:n*fields.length,sourceRows:n*fields.length,importMs,queryMs:samples,queryFirstMs:samples[0],queryWarmP50:[...samples.slice(1)].sort((a,b)=>a-b)[2],queryWarmP95:Math.max(...samples.slice(1)),beforeVacuumBytes:before,bytes,bytesPerPoint:bytes/(n*fields.length),vacuumMs,plans,sizes};
  fs.writeFileSync(path.join(dir,'receipt.json'),JSON.stringify(result,null,2));
  console.log('G8_SCALE_RESULT',JSON.stringify({points:result.uniquePoints,importMs,bytes,bytesPerPoint:result.bytesPerPoint,queryMs:samples}));
  console.log('PASS G8_SCALE_PRODUCT_IMPORT_ALL_POINTS');console.log('PASS G8_SCALE_FIELD_WINDOW_COMPLETE');console.log('PASS G8_SCALE_NO_PROJECTION');console.log('PASS G8_SCALE_RECEIPT_INDEX_NO_FULL_SCAN');code=0;
}catch(e){console.error('FAIL G8_PRODUCT_SCALE',e.stack||e);}finally{if(database)database.closeDatabase();app.exit(code);}});
}
