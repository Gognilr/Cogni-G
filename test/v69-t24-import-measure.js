'use strict';
// Evidence only: never imported by the product or the quality chain.
const fs=require('fs'),path=require('path'),assert=require('assert'),inspector=require('inspector');
const {app,ipcMain}=require('electron');
app.whenReady().then(async()=>{
 const root=path.resolve(__dirname,'..');
 const variant=process.argv.includes('--restore-blocking')?'legacy':'fixed';
 const receipt=path.join(root,'docs/V6.9/取证/20261022-T24-导入阻塞',variant);fs.mkdirSync(receipt,{recursive:true});
 const scratch=fs.mkdtempSync('E:/CogniG-scratch/v69-t24-measure-');app.setPath('userData',scratch);
 // Copy the inactive N1 archive, including its WAL. The archive itself is never opened writable.
 const archived='E:/CogniG-scratch/n1r2-testdata-userdata-20261022';
 for(const name of ['chemical-decision.db','chemical-decision.db-wal','chemical-decision-archive.db','chemical-decision-archive.db-wal']){
  const from=path.join(archived,name);if(fs.existsSync(from))fs.copyFileSync(from,path.join(scratch,name));
 }
 const database=require('../dist/main/database');const db=database.initDatabase(path.join(scratch,'chemical-decision.db'));
 const context=require('../dist/main/ipc-context');
 const user=db.prepare("SELECT id,username,display_name,role FROM users WHERE role='admin' AND is_active=1 ORDER BY id LIMIT 1").get();assert.ok(user);context.setCurrentUser(user);
 const originalHandle=ipcMain.handle,handlers=new Map();ipcMain.handle=(channel,fn)=>handlers.set(channel,fn);
 require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
 require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());ipcMain.handle=originalHandle;
 const token=require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import',user.id);
 const originalFile='E:/CogniG-scratch/testdata-fcc/FCC-历史数据-批次4-劣质原料.csv';
 // N1 already imported this report. Preserve every cell and append one empty line in the scratch copy,
 // allowing the real importer to create another receipt while retaining its same-key duplicate safeguards.
 const file=path.join(scratch,path.basename(originalFile));fs.writeFileSync(file,Buffer.concat([fs.readFileSync(originalFile),Buffer.from('\n')]));
 const pv=await handlers.get('historian:previewFile')({},file,{automaticMapping:{processCode:'fcc',operatorConfirmation:true}});assert.equal(pv.ok,true,JSON.stringify(pv));assert.ok(!pv.data.duplicate);
 const pending=pv.data.automaticMapping.plan.decisions.filter(d=>d.disposition==='NEEDS_CONFIRMATION');
 if(pending.length){
  assert.ok(pending.every(d=>['TI-9901','FI-9902'].includes(d.raw_tag)),'must not guess mappings');
  const confirmed=await handlers.get('sourceProfile:confirmOperatorMappings')({}, {file_path:file,process_code:'fcc',default_timezone:'Asia/Shanghai',choices:pending.map(d=>({raw_tag:d.raw_tag,defer:true}))},token);assert.equal(confirmed.ok,true,JSON.stringify(confirmed));
 }
 const ready=await handlers.get('historian:previewFile')({},file,{automaticMapping:{processCode:'fcc',operatorConfirmation:true}});assert.equal(ready.ok,true);
 if(variant==='legacy'){
  const file=path.join(root,'dist/services/historian-import-service.js'),mod=require.cache[require.resolve(file)];
  let source=fs.readFileSync(file,'utf8').replace('new pairing_read_budget_1.PairingReadBudget(db)',"({checkpoint:async()=>{},assertCurrent:()=>{}})").replace('if (!receiptGroups.has(w.window_id))','if (true)').replace('await (0, import_data_group_service_1.resolveImportDataGroupCooperatively)(db, w, () => readBudget.checkpoint())','(0, import_data_group_service_1.resolveImportDataGroup)(db, w)');
  assert.ok(source.includes('if (true)'),'legacy mutation must be applied');
  const variantModule=new (require('module'))(file,module);variantModule.filename=file;variantModule.paths=mod.paths;variantModule._compile(source,file);
  mod.exports.historianImportService.pairLabelsWithFeatures=variantModule.exports.historianImportService.pairLabelsWithFeatures.bind(mod.exports.historianImportService);
 }
 const service=require('../dist/services/historian-import-service').historianImportService,pairingResults=[];
 const originalPair=service.pairLabelsWithFeatures.bind(service);service.pairLabelsWithFeatures=async options=>{
  const result=await originalPair(options);pairingResults.push({commit:!!options?.commit,paired:result.paired.length,unpaired:result.unpaired.length,already:result.already_paired,sha256:require('crypto').createHash('sha256').update(JSON.stringify({paired:result.paired,unpaired:result.unpaired,already:result.already_paired})).digest('hex')});return result;
 };
 const engine=require('../dist/services/ml-engine-orchestrator').mlEngineOrchestrator;
 engine.gateOverride=()=>true; // Exercise the real production nudge in this isolated fixture only.
 const engineRuns=[];const originalRun=engine.runOnce.bind(engine);engine.runOnce=(...args)=>{const run=originalRun(...args);engineRuns.push(run);return run;};
 const session=new inspector.Session();session.connect();const post=(method,params={})=>new Promise((resolve,reject)=>session.post(method,params,(e,r)=>e?reject(e):resolve(r)));
 await post('Profiler.enable');await post('Profiler.setSamplingInterval',{interval:1000});await post('Profiler.start');
 const delays=[];let last=performance.now();const timer=setInterval(()=>{const now=performance.now();delays.push({at_ms:now,delay_ms:Math.max(0,now-last-10)});last=now;},10);
 await new Promise(resolve=>setTimeout(resolve,40));const start=performance.now();
 const result=await handlers.get('historian:importFile')({}, {filePath:file,layout:'wide',processCode:'fcc',mappingPlan:ready.data.automaticMapping.plan,dataContract:{sourceSystem:'historian_export',sourceRecord:'N1-T24-real-report',sourceTimezone:'Asia/Shanghai',qualityCode:'good',unitsConfirmed:true}},token);
 const importMs=performance.now()-start;assert.equal(result.ok,true,JSON.stringify(result));
 await new Promise(resolve=>setTimeout(resolve,100));
 const outcomes=await Promise.all(engineRuns);await new Promise(resolve=>setTimeout(resolve,100));clearInterval(timer);
 const {profile}=await post('Profiler.stop');session.disconnect();
 fs.writeFileSync(path.join(receipt,'import.cpuprofile'),JSON.stringify(profile));
 const weights=new Map();for(let i=0;i<(profile.samples||[]).length;i++){const id=profile.samples[i];weights.set(id,(weights.get(id)||0)+(profile.timeDeltas?.[i]||0));}
 const hot=profile.nodes.map(n=>({function:n.callFrame.functionName||'(anonymous)',url:n.callFrame.url,line:n.callFrame.lineNumber+1,self_ms:(weights.get(n.id)||0)/1000})).sort((a,b)=>b.self_ms-a.self_ms).slice(0,25);
 const summary={variant,pairingResults,scratch,input:path.basename(file),input_bytes:fs.statSync(file).size,input_sha256:require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex'),inserted:result.data.insertedSamples,duplicate_samples:result.data.duplicateSamples,measurement_setup:"Archived N1 DB copy; original report cells unchanged, one trailing blank line added for a distinct file receipt",import_ms:importMs,longest_event_loop_delay_ms:Math.max(...delays.map(d=>d.delay_ms)),sample_interval_ms:10,engine_outcomes:outcomes,hot_functions:hot};
 fs.writeFileSync(path.join(receipt,'measurement.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));engine.stop();database.closeDatabase();
 const responsive=summary.longest_event_loop_delay_ms<1000;console.log((responsive?'PASS':'FAIL')+' T24_MAIN_PROCESS_RESPONSIVE_UNDER_ONE_SECOND');
 app.exit(responsive?0:1);
}).catch(error=>{console.error(error);app.exit(1);});
