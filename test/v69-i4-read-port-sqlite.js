'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {app}=require('electron');
const root=path.resolve(__dirname,'..');const scratch=require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-luna-read-port-20261016/i4-sqlite-adapter-20261017');
process.env.NODE_PATH=process.env.NODE_PATH||path.join(root,'node_modules');require('node:module').Module._initPaths();
if(process.env.I4_READ_PORT_SQLITE_NEGATIVE_CONTROL==='foreign-correction'){
  fs.mkdirSync(scratch,{recursive:true});
  const safeService=path.join(scratch,'historian-field-read-service.js');
  fs.copyFileSync(path.join(root,'dist/services/historian-field-read-service.js'),safeService);
  const adapterSource=fs.readFileSync(path.join(root,'dist/services/historian-field-read-compact-adapter.js'),'utf8');
  const unsafeSource=adapterSource.replace(' AND b.process_code=w.process_code','');
  assert.notEqual(unsafeSource,adapterSource,'NEGATIVE_CONTROL_CORRECTION_MUTATION_APPLIED');
  const unsafeAdapter=path.join(scratch,'unsafe-correction-adapter.js');fs.writeFileSync(unsafeAdapter,unsafeSource);
  const env={...process.env,I4_READ_PORT_SQLITE_ADAPTER_COMPILED:unsafeAdapter};delete env.I4_READ_PORT_SQLITE_NEGATIVE_CONTROL;
  const child=require('node:child_process').spawnSync(process.execPath,[__filename],{env,encoding:'utf8'});
  fs.writeFileSync(path.join(scratch,'correction-negative-child.exit'),String(child.status)+'\n');
  fs.writeFileSync(path.join(scratch,'correction-negative-child.log'),child.stdout+'\n'+child.stderr);
  assert.equal(child.status,1,'NEGATIVE_CONTROL_EXPECTED_CORRECTION_CHILD_EXIT_1');
  assert.match(child.stderr,/I4_SQLITE_CORRECTION_RECEIPT_PROCESS_SCOPE/,'NEGATIVE_CONTROL_CORRECTION_NAMED_RED');
  console.log('V69_I4_READ_PORT_CORRECTION_NEGATIVE=EXPECTED_FAILURE child_exit=1');process.exit(0);
}
if(process.env.I4_READ_PORT_SQLITE_NEGATIVE_CONTROL==='unsafe-winner'){
  const compiled=process.env.I4_READ_PORT_COMPILED,adapter=process.env.I4_READ_PORT_SQLITE_ADAPTER_COMPILED;
  assert.ok(compiled&&adapter,'negative control requires scratch-compiled service and adapter');
  const unsafe=path.join(scratch,'negative-control-unsafe-service.js');let source=fs.readFileSync(compiled,'utf8');
  source=source.replace('if (!winnerAllowed) {','if (false) {').replace('if (!sources.some(source => source.receiptId === fact.winnerReceiptId)) {','if (false) {');
  assert.notEqual(source,fs.readFileSync(compiled,'utf8'),'NEGATIVE_CONTROL_MUTATION_APPLIED');fs.writeFileSync(unsafe,source);
  const env={...process.env,I4_READ_PORT_COMPILED:unsafe,I4_READ_PORT_SQLITE_ADAPTER_COMPILED:adapter};delete env.I4_READ_PORT_SQLITE_NEGATIVE_CONTROL;
  const child=require('node:child_process').spawnSync(process.execPath,[__filename],{env,encoding:'utf8'});
  fs.writeFileSync(path.join(scratch,'sqlite-negative-child.exit'),String(child.status)+'\n');
  fs.writeFileSync(path.join(scratch,'sqlite-negative-child.log'),child.stdout+'\n'+child.stderr);
  assert.equal(child.status,1,'NEGATIVE_CONTROL_EXPECTED_CHILD_EXIT_1');assert.match(child.stderr,/I4_SQLITE_UNAUTHORIZED_WINNER_FAIL_CLOSED/,'NEGATIVE_CONTROL_NAMED_RED_ASSERTION');
  console.log('V69_I4_READ_PORT_SQLITE_NEGATIVE_CONTROL=EXPECTED_FAILURE child_exit=1');process.exit(0);
}
app.whenReady().then(()=>{fs.mkdirSync(scratch,{recursive:true});const ud=path.join(scratch,'sqlite-gate-userdata');fs.mkdirSync(ud,{recursive:true});app.setPath('userData',ud);
const databasePath=process.env.G8_DATABASE_COMPILED||path.join(root,'dist/main/database');const db=require(databasePath).initDatabase(path.join(ud,'gate-'+process.pid+'.db'));
const packSvc=require(path.join(root,'dist/services/industry-pack-service'));const p=packSvc.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));packSvc.importPack(db,{manifest:p.manifest,payload:p.payload},{strategy:'skip',packId:p.manifest.pack_id});
const receipt=require(path.join(root,'dist/services/import-receipt-service')),raw=require(path.join(root,'dist/services/historian-raw-layer'));
const compiled=process.env.I4_READ_PORT_COMPILED;const adapterPath=process.env.I4_READ_PORT_SQLITE_ADAPTER_COMPILED;
const {HistorianFieldReadService}=require(compiled||'../dist/services/historian-field-read-service');const {HistorianFieldReadSqliteAdapter}=require(adapterPath||'../dist/services/historian-field-read-sqlite-adapter');
const {wallTimeToEpochSeconds}=require(path.join(root,'dist/services/historian-field-read-service'));
const fieldId=field=>db.prepare('SELECT field_id FROM historian_field_keys WHERE field_code=?').get(field)?.field_id;
const compactKey=(field,time)=>({field_id:fieldId(field),sampled_second:wallTimeToEpochSeconds(time)});
const at='2026-10-16T12:00:00';let n=0,column=0;function makeBatch(dataOrigin='IMPORTED'){const name='i4-'+(++n);const id=receipt.writeImportReceipt({fileName:name+'.csv',fileSha256:crypto.createHash('sha256').update(name).digest('hex'),rowCount:1,timeFrom:at,timeTo:at,status:'imported',importedBy:'I4 SQLite gate',processCode:'fcc',sourceDeclaredBy:'gate',sourceDeclaredAt:new Date().toISOString()},db);if(dataOrigin!=='IMPORTED')db.prepare('UPDATE historian_import_batches SET data_origin=? WHERE batch_id=?').run(dataOrigin,id);db.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES (?,NULL,'IMPORT',?)").run(id,new Date().toISOString());return id;}
function derive(id, tag, field, value, time=at){raw.writeRawColumn(db,id,{tag,columnIndex:++column},[{sampledAt:time,value}]);const binding={byTag:new Map([[tag,{field_code:field,scale:1,offset:0}]]),ignored:new Set()};db.transaction(()=>raw.deriveReceiptFields(db,id,binding,new Set([field])))();}
const a=makeBatch(),b=makeBatch(),c=makeBatch();derive(a,'A','fcc_cat_to_oil',10);derive(b,'B','fcc_cat_to_oil',10);derive(c,'C','fcc_cat_to_oil',11);
db.prepare('INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES (?,? ,\'REBIND\',?)').run(a,9,new Date().toISOString());
const obsKey=compactKey('fcc_cat_to_oil',at);const obs=db.prepare('SELECT value FROM historian_observations WHERE field_id=? AND sampled_second=?').get(obsKey.field_id,obsKey.sampled_second);assert.ok(obs);
const service=new HistorianFieldReadService(new HistorianFieldReadSqliteAdapter(db));const req={processCode:'fcc',start:at,end:at,allowedBatchIds:[a,b,c],purpose:'task',pageSize:10};
const result=service.readProcessWindow(req);assert.equal(result.points.length,1);assert.equal(result.points[0].value,10);assert.deepEqual(result.points[0].sources.map(x=>x.receiptId),[a,b]);assert.equal(result.points[0].sources[0].currentBindingRevision,9);assert.equal(result.points[0].openConflicts.length,1);assert.equal(JSON.stringify(result).includes('observationId'),false);
const acl=service.readProcessWindow({...req,allowedBatchIds:[b,c]});assert.equal(acl.points.length,0,'I4_SQLITE_UNAUTHORIZED_WINNER_FAIL_CLOSED');
const receiptView=service.readReceiptContribution({...req,batchId:b});assert.equal(receiptView.points[0].receiptContributions[0].supportsCanonical,true);
const adapterSource=fs.readFileSync(path.join(root,'src/services/historian-field-read-sqlite-adapter.ts'),'utf8');assert.equal(/SELECT[\s\S]*?historian_samples/i.test(adapterSource),false);
const paged=makeBatch();derive(paged,'PAGE','fcc_cat_to_oil',12,'2026-10-16T12:00:04');const page1=service.readFieldSeries({...req,start:at,end:'2026-10-16T12:00:04',allowedBatchIds:[a,b,c,paged],fieldCode:'fcc_cat_to_oil',pageSize:1});assert.equal(page1.points.length,1);assert.equal(page1.hasMore,true);const page2=service.readFieldSeries({...req,start:at,end:'2026-10-16T12:00:04',allowedBatchIds:[a,b,c,paged],fieldCode:'fcc_cat_to_oil',pageSize:1,cursor:page1.nextCursor});assert.equal(page2.points.length,1);assert.notEqual(page1.points[0].sampledAt,page2.points[0].sampledAt);console.log('PASS SQLITE_STABLE_PAGE_BOUNDARY');
const desc1=service.readFieldSeries({...req,start:at,end:'2026-10-16T12:00:04',allowedBatchIds:[a,b,c,paged],fieldCode:'fcc_cat_to_oil',pageSize:1,order:'desc'});const desc2=service.readFieldSeries({...req,start:at,end:'2026-10-16T12:00:04',allowedBatchIds:[a,b,c,paged],fieldCode:'fcc_cat_to_oil',pageSize:1,order:'desc',cursor:desc1.nextCursor});assert.equal(desc1.points[0].sampledAt,'2026-10-16T12:00:04');assert.equal(desc2.points[0].sampledAt,at);assert.notEqual(desc1.points[0].sampledAt,desc2.points[0].sampledAt);assert.throws(()=>service.readFieldSeries({...req,start:at,end:'2026-10-16T12:00:04',allowedBatchIds:[a,b,c,paged],fieldCode:'fcc_cat_to_oil',pageSize:1,order:'asc',cursor:desc1.nextCursor}),/CURSOR_INVALID/);console.log('PASS SQLITE_DESCENDING_CROSS_PAGE_NO_DUPLICATE_AND_ORDER_BOUND');
const plan=db.prepare(`EXPLAIN QUERY PLAN SELECT field_id,sampled_second,value FROM historian_observations WHERE field_id=? AND sampled_second<? ORDER BY sampled_second DESC LIMIT ?`).all(fieldId('fcc_cat_to_oil'),wallTimeToEpochSeconds('2026-10-16T12:00:04'),500);assert.ok(plan.some(row=>/sqlite_autoindex_historian_observations|PRIMARY KEY/i.test(JSON.stringify(row))));console.log('PASS SQLITE_DESCENDING_QUERY_USES_FIELD_TIME_INDEX');
const demo=makeBatch('SYNTHETIC_DEMO');derive(demo,'DEMO','fcc_feed_preheat_temp',33,'2026-10-16T12:00:05');const demoTask=service.readFieldSeries({...req,start:'2026-10-16T12:00:05',end:'2026-10-16T12:00:05',fieldCode:'fcc_feed_preheat_temp',allowedBatchIds:[demo]});assert.equal(demoTask.points.length,0);const demoDisplay=service.readFieldSeries({...req,purpose:'display',start:'2026-10-16T12:00:05',end:'2026-10-16T12:00:05',fieldCode:'fcc_feed_preheat_temp',allowedBatchIds:[demo]});assert.equal(demoDisplay.points.length,1);assert.equal(demoDisplay.points[0].sources[0].receiptId,demo);console.log('PASS SQLITE_DISPLAY_ADMITS_DEMO_WITHOUT_TRAINING_LEAK');
assert.ok(a<b);const legacyRepresentativeReceipt=Math.min(a,b);assert.equal(legacyRepresentativeReceipt,a);const pipelinePath=process.env.G8_PIPELINE_COMPILED||path.join(root,'dist/services/pipeline-state-service');const pipeline=require(pipelinePath).pipelineStateService;const mappedState=pipeline.getState(b).steps.find(step=>step.step==='mapping');assert.equal(mappedState.detail.mappedSampleCount,1);console.log('PASS SQLITE_PIPELINE_COUNTS_NONREPRESENTATIVE_CANONICAL_SOURCE');
const seriesReceipt=makeBatch();const seriesTag='PERCENTILE-SERIES';const seriesValues=Array.from({length:120},(_,i)=>({sampledAt:`2026-10-16T13:${String(Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}`,value:i+1}));raw.writeRawColumn(db,seriesReceipt,{tag:seriesTag,columnIndex:++column},seriesValues);const seriesBinding={byTag:new Map([[seriesTag,{field_code:'fcc_stab_pressure',scale:1,offset:0}]]),ignored:new Set()};db.transaction(()=>raw.deriveReceiptFields(db,seriesReceipt,seriesBinding,new Set(['fcc_stab_pressure'])))();const repositoryPath=process.env.G8_PROCESS_REPOSITORY_COMPILED||path.join(root,'dist/repositories/process-repository');const percentiles=require(repositoryPath).processRepository.getFieldHistoricalPercentiles('fcc_stab_pressure');assert.equal(percentiles.n,120);assert.equal(percentiles.recent_mean,115.5);console.log('PASS SQLITE_PROCESS_REPOSITORY_BOUNDED_CANONICAL_PERCENTILES');
// Missing binding ledger is incomplete, while a present NULL revision remains known.
const unbound=makeBatch();derive(unbound,'UNBOUND','fcc_feed_preheat_temp',22,'2026-10-16T12:00:01');db.prepare('DELETE FROM historian_receipt_bindings WHERE batch_id=?').run(unbound);
const missing=service.readProcessWindow({...req,start:'2026-10-16T12:00:01',end:'2026-10-16T12:00:01',allowedBatchIds:[unbound]});assert.equal(missing.points.length,0);assert.equal(missing.counts.excludedIncompleteContributions,1);console.log('PASS SQLITE_MISSING_BINDING_LEDGER_FAIL_CLOSED');
const knownNull=service.readProcessWindow(req);assert.equal(knownNull.points[0].sources.find(source=>source.receiptId===b).currentBindingRevision,null);assert.equal(knownNull.points[0].sources.find(source=>source.receiptId===a).currentBindingRevision,9);console.log('PASS SQLITE_PRESENT_BINDING_NULL_DISTINCT');
// Same receipt contributes two values; canonical source and self-conflict remain pair scoped.
const self=makeBatch();raw.writeRawColumn(db,self,{tag:'SELF-HI',columnIndex:++column},[{sampledAt:'2026-10-16T12:00:02',value:90}]);raw.writeRawColumn(db,self,{tag:'SELF-LO',columnIndex:++column},[{sampledAt:'2026-10-16T12:00:02',value:80}]);const selfBinding={byTag:new Map([['SELF-HI',{field_code:'fcc_riser_outlet_temp',scale:1,offset:0}],['SELF-LO',{field_code:'fcc_riser_outlet_temp',scale:1,offset:0}]]),ignored:new Set()};db.transaction(()=>raw.deriveReceiptFields(db,self,selfBinding,new Set(['fcc_riser_outlet_temp'])))();
const selfRead=service.readProcessWindow({...req,start:'2026-10-16T12:00:02',end:'2026-10-16T12:00:02',allowedBatchIds:[self]});assert.equal(selfRead.points[0].value,80);const selfDbConflicts=db.prepare(`SELECT COUNT(*) n FROM historian_observation_conflicts WHERE field_code='fcc_riser_outlet_temp' AND sampled_at=? AND existing_batch=? AND incoming_batch=? AND status='OPEN'`).get('2026-10-16T12:00:02',self,self).n;assert.equal(selfDbConflicts,1);assert.equal(selfRead.points[0].openConflicts.length,1);console.log('PASS SQLITE_SELF_CONFLICT_MULTI_VALUE');
// Removing a same-valued candidate from canonical sources simulates a REJECTED equal candidate.
const rejectedWinner=makeBatch(),rejected=makeBatch();derive(rejectedWinner,'WINNER-EQUAL','fcc_stab_pressure',8,'2026-10-16T12:00:03');derive(rejected,'REJECTED-EQUAL','fcc_stab_pressure',8,'2026-10-16T12:00:03');const rejectedKey=compactKey('fcc_stab_pressure','2026-10-16T12:00:03');db.prepare('DELETE FROM historian_observation_sources WHERE field_id=? AND sampled_second=? AND batch_id=?').run(rejectedKey.field_id,rejectedKey.sampled_second,rejected);
const rejectedRead=service.readReceiptContribution({...req,start:'2026-10-16T12:00:03',end:'2026-10-16T12:00:03',allowedBatchIds:[rejectedWinner,rejected],batchId:rejected});assert.equal(rejectedRead.points[0].receiptContributions.find(x=>x.receiptId===rejected).supportsCanonical,false);console.log('PASS SQLITE_EQUAL_REJECTED_CANDIDATE_NOT_SOURCE');
// Corrected-window metadata is scope checked; task/preview retain facts, training/grouping exclude them.
const job='i4-corrected-'+process.pid;db.prepare(`INSERT INTO historian_rebind_jobs(job_id,profile_id,profile_version,from_revision,to_revision,reason,status,created_at) VALUES (?, 'i4-profile',1,1,2,'CHANGE','DONE',?)`).run(job,new Date().toISOString());
const win=db.prepare(`INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code) VALUES (?,? ,?,'{}','confirmed','fcc')`).run(a,at,at).lastInsertRowid;
db.prepare('INSERT INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at) VALUES (?,?,?,?)').run(win,a,job,new Date().toISOString());
const taskCorrected=service.readProcessWindow({...req,purpose:'task'});assert.equal(taskCorrected.points.length,1);assert.equal(taskCorrected.points[0].correctedWindows.length,1);console.log('PASS SQLITE_CORRECTED_TASK_ANNOTATES');
for (const purpose of ['training', 'grouping']) {
  const healthy = service.readProcessWindow({ ...req, purpose });
  assert.equal(healthy.points.length, 1);
  assert.equal(healthy.points[0].winnerReceiptId, b);
  assert.deepEqual(healthy.points[0].sources.map(source => source.receiptId), [b]);
  const stale = service.readReceiptContribution({ ...req, purpose, batchId: a });
  assert.equal(stale.points.length, 0);
  assert.equal(stale.counts.excludedCorrectedWindow, 1);
  assert.equal(service.readProcessWindow({ ...req, purpose, allowedBatchIds: [a,c] }).points.length, 0,
    'a different-valued unaffected contribution cannot become new canonical backing');
}
console.log('PASS SQLITE_CORRECTION_ISOLATES_RECEIPT');
// A real source row without a matching candidate invalidates the full key proof.
const dangling=makeBatch();const targetKey=compactKey('fcc_cat_to_oil',at);db.prepare('INSERT INTO historian_observation_sources(field_id,sampled_second,batch_id) VALUES (?,?,?)').run(targetKey.field_id,targetKey.sampled_second,dangling);
const damaged=service.readProcessWindow({...req,allowedBatchIds:[a,b,c,dangling]});assert.equal(damaged.points.length,0);assert.equal(damaged.counts.excludedIncompleteContributions,1);console.log('PASS SQLITE_DANGLING_SOURCE_FAIL_CLOSED');
db.prepare('DELETE FROM historian_observation_sources WHERE field_id=? AND sampled_second=? AND batch_id=?').run(targetKey.field_id,targetKey.sampled_second,dangling);
db.prepare("UPDATE historian_import_batches SET process_code='needle_coke' WHERE batch_id=?").run(dangling);
db.prepare('UPDATE historian_corrected_windows SET batch_id=? WHERE window_id=?').run(dangling,win);
const foreignCorrection=service.readProcessWindow({...req,allowedBatchIds:[a,b,c,dangling],purpose:'training'});assert.equal(foreignCorrection.points.length,1,'I4_SQLITE_CORRECTION_RECEIPT_PROCESS_SCOPE');assert.equal(foreignCorrection.points[0].correctedWindows.length,0);console.log('PASS SQLITE_CORRECTION_RECEIPT_PROCESS_SCOPE');
assert.equal(new HistorianFieldReadSqliteAdapter(db).readPage({ ...req, allowedBatchIds: [a,b,c,dangling] }).facts[0].correctedWindows.length,
  0, 'I4_SQLITE_CORRECTION_RECEIPT_PROCESS_SCOPE');
// Count executions (including cached statements) on one multi-field page and its next page.
const proxyCounts = { queries: 0 };
const countedDb = {
  transaction: callback => db.transaction(callback),
  prepare: sql => {
    const stmt = db.prepare(sql);
    return { all: (...args) => { proxyCounts.queries++; return stmt.all(...args); } };
  },
};
const countedAdapter = new HistorianFieldReadSqliteAdapter(countedDb);
const second = '2026-10-16T12:00:01';
raw.writeRawColumn(db,a,{tag:'PAGE',columnIndex:++column},[{sampledAt:at,value:80},{sampledAt:second,value:81}]);
db.transaction(()=>raw.deriveReceiptFields(db,a,{byTag:new Map([['PAGE',{field_code:'fcc_feed_preheat_temp',scale:1,offset:0}]]),ignored:new Set()},new Set(['fcc_feed_preheat_temp'])))();
for (const order of ['asc', 'desc']) {
  proxyCounts.queries = 0;
  const filter = { ...req, end: second, order, pageSize: 2 };
  const page = countedAdapter.readPage(filter);
  assert.equal(page.facts.length, 2);
  assert.ok(page.nextCursor);
  assert.ok(proxyCounts.queries < 15, `one multi-field page used ${proxyCounts.queries} SQL calls`);
  console.log(`PASS SQLITE_PAGE_SQL_COUNT order=${order} calls=${proxyCounts.queries}`);
  proxyCounts.queries = 0;
  const next = countedAdapter.readPage({ ...filter, cursor: page.nextCursor });
  assert.equal(next.facts.length, 1);
  assert.equal(next.hasMore, false);
  assert.ok(proxyCounts.queries < 15);
  const ordered = [...page.facts, ...next.facts].map(fact => `${fact.fieldCode}:${fact.sampledAt}`);
  const expected = [...ordered].sort();
  assert.deepEqual(ordered, order === 'asc' ? expected : expected.reverse());
}
console.log('V69_I4_READ_PORT_SQLITE_GATE=PASS');db.close();app.quit();}).catch(e=>{console.error(e.stack||e);app.exit(1)});
