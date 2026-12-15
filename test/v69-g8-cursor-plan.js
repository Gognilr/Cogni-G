'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
if(!process.versions.electron){const dir=fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-cursor-plan-'));const env={...process.env,G8_PLAN_DIR:dir};delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;let code=1;try{const r=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{env,cwd:root,stdio:'inherit',windowsHide:true});if(r.error)throw r.error;code=r.status??1;}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}process.exit(code);}else{
const {app}=require('electron'),dir=process.env.G8_PLAN_DIR;app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(()=>{let database,code=1;try{
process.env.COGNIG_RUNTIME_MODE='PRODUCTION';database=require(path.join(root,'dist/main/database'));const db=database.initDatabase(path.join(dir,'gate.db'));
const packs=require(path.join(root,'dist/services/industry-pack-service'));const p=packs.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));packs.importPack(db,{manifest:p.manifest,payload:p.payload},{strategy:'skip',packId:p.manifest.pack_id});
const id=require(path.join(root,'dist/services/import-receipt-service')).writeImportReceipt({fileName:'cursor.csv',fileSha256:'c'.repeat(64),rowCount:60,processCode:'fcc',status:'imported',sourceDeclaredBy:'游标门',importedBy:'游标门'},db);
db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)").run(id,new Date().toISOString());
const writer=require(path.join(root,'dist/services/observation-ingestion-service'));const fields=['fcc_cat_to_oil','fcc_feed_preheat_temp'];
db.transaction(()=>{for(const fieldCode of fields)writer.ingestObservations(db,id,Array.from({length:30},(_,i)=>({fieldCode,sampledAt:new Date(Date.UTC(2026,0,1,0,i)).toISOString().slice(0,19),value:i})));})();
const prepare=db.prepare.bind(db),plans=[];
db.prepare=function(sql){const stmt=prepare(sql);if(sql.includes('o.sampled_second')&&sql.includes('ORDER BY')&&sql.includes('LIMIT ?')){const all=stmt.all.bind(stmt);stmt.all=(...args)=>{plans.push(prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(r=>r.detail).join('\n'));return all(...args);};}return stmt;};
const reader=require(path.join(root,'dist/services/authorized-historian-reader')).createProcessHistorianReader(db,{processCode:'fcc',purpose:'receipt'});
const one=reader.readReceiptContribution({batchId:id,pageSize:7}),two=reader.readReceiptContribution({batchId:id,pageSize:7,cursor:one.nextCursor});assert.equal(one.points.length,7);assert.equal(two.points[0].sampledAt,'2026-01-01T00:07:00');assert.ok(plans.length);
console.log('G8_CURSOR_PLANS',JSON.stringify(plans));
assert.ok(plans.every(p=>!/SCAN o\b|USE TEMP B-TREE FOR ORDER BY/.test(p)), 'G8_CURSOR_PLAN_USES_COMPOSITE_RANGE: '+plans.join('\n---\n'));
assert.ok(plans.every(p=>/SEARCH o USING PRIMARY KEY/.test(p)),'G8_CURSOR_PLAN_USES_COMPOSITE_RANGE');console.log('PASS G8_CURSOR_PLAN_USES_COMPOSITE_RANGE');code=0;
}catch(e){console.error('FAIL G8_CURSOR_PLAN_USES_COMPOSITE_RANGE',e.stack||e);}finally{if(database)database.closeDatabase();app.exit(code);}});
}
