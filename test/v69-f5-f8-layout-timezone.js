'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const scratch=require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-f5-f8-20261018');fs.mkdirSync(scratch,{recursive:true});
if(!process.versions.electron){
  const {spawnSync}=require('node:child_process');let failed=0;
  for(const zone of ['UTC','Asia/Tokyo','America/New_York','Asia/Kolkata']){
    const dir=fs.mkdtempSync(path.join(scratch,'run-'));
    const env={...process.env,TZ:zone,FORMAT_GATE_WORKDIR:dir,TEMP:dir,TMP:dir};delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;
    const result=spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,encoding:'utf8',windowsHide:true});
    const label=(process.env.FORMAT_GATE_LABEL || 'green')+'-'+zone.replaceAll('/','_');fs.writeFileSync(path.join(scratch,label+'.log'),String(result.stdout)+String(result.stderr));
    fs.writeFileSync(path.join(scratch,label+'.exit'),String(result.status)+'\n');
    if(result.status!==0){failed++;console.error('FAIL FORMAT_TZ '+zone,result.stdout,result.stderr);}
    else console.log('PASS F5_F8_LAYOUT_AND_SINGLE_TIMEZONE_CONVERSION '+zone);
    const resolved=path.resolve(dir);assert.ok(resolved.startsWith(path.resolve(scratch)+path.sep));
    fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
  console.log(`[V69-F5-F8] ${4-failed} passed / ${failed} failed`);process.exit(failed?1:0);
}
else {
  if(process.env.FORMAT_GATE_HOOK)require(process.env.FORMAT_GATE_HOOK);
  const {app,ipcMain}=require('electron'),dir=process.env.FORMAT_GATE_WORKDIR;
  app.setPath('userData',path.join(dir,'userData'));
  app.whenReady().then(async()=>{
    let database,oldHandle=ipcMain.handle;
    try {
      assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,new Intl.DateTimeFormat('en',{timeZone:process.env.TZ}).resolvedOptions().timeZone,
        'F8_CHILD_USES_REQUESTED_NON_EAST8_ZONE');
      process.env.COGNIG_RUNTIME_MODE='PRODUCTION';
      database=require(path.join(root,'dist/main/database'));const db=database.initDatabase(path.join(dir,'formats.db'));
      const packService=require(path.join(root,'dist/services/industry-pack-service'));
      const pack=packService.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));
      packService.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});
      const context=require(path.join(root,'dist/main/ipc-context'));
      const uid=Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES('formatgate','格式门管理员','x','admin',1)").run().lastInsertRowid);
      context.setCurrentUser({id:uid,username:'formatgate',display_name:'格式门管理员',role:'admin'});
      const handlers=new Map();ipcMain.handle=(channel,handler)=>handlers.set(channel,handler);
      require(path.join(root,'dist/main/ipc/historian')).registerHistorianHandlers(context.createIpcContext());
      require(path.join(root,'dist/main/ipc/source-profile')).registerSourceProfileHandlers(context.createIpcContext());ipcMain.handle=oldHandle;
      const cap=require(path.join(root,'dist/main/ipc-capabilities')).capabilityManager.issue('historian.import',uid);
      const fields=['fcc_feed_preheat_temp','fcc_stab_pressure'];
      const rows=[['2026-06-01T08:00:00+08:00',100,2],['2026-06-01T08:10:00+08:00',110,3]];
      const localWall=iso=>{
        const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:process.env.TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(iso));
        const p=Object.fromEntries(parts.map(item=>[item.type,item.value]));return`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
      };
      const contract={sourceSystem:'historian_export',sourceRecord:'合成长宽表对照',sourceTimezone:'Asia/Shanghai',qualityCode:'good',unitsConfirmed:true};
      async function importFormat(layout){
        const file=path.join(dir,layout+'.csv');
        const csv=layout==='wide'?['时间,'+fields.join(','),...rows.map(row=>row.join(','))]
          :['时间,位号,数值',...rows.flatMap(row=>fields.map((field,index)=>[row[0],field,row[index+1]].join(',')))];
        fs.writeFileSync(file,csv.join('\n')+'\n');
        const preview=()=>handlers.get('historian:previewFile')({},file,{automaticMapping:{processCode:'fcc',operatorConfirmation:true}});
        let pv=await preview();assert.equal(pv.ok,true,`F5_${layout}_PREVIEW: ${JSON.stringify(pv)}`);
        assert.equal(pv.data.inferredLayout,layout,`F5_${layout}_LAYOUT_DETECTED`);
        assert.equal(pv.data.automaticMapping.status,'READY',`F5_${layout}_SERVER_COLUMN_EVIDENCE: ${JSON.stringify(pv.data.automaticMapping)}`);
        assert.equal(pv.data.readRecipe.time.firstTimestamp,localWall(rows[0][0]),'F8_PREVIEW_TIME_CONVERTED_ONCE');
        const pending=pv.data.automaticMapping.plan.decisions.filter(d=>d.disposition==='NEEDS_CONFIRMATION');
        if(pending.length){
          const choices=pending.map(d=>{
            const candidate_index=d.candidates.findIndex(c=>c.field_code===d.raw_tag);
            assert.ok(candidate_index>=0,`F5_${layout}_SERVER_FIELD_CANDIDATE ${d.raw_tag}`);
            const field=db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(d.raw_tag);
            return{raw_tag:d.raw_tag,candidate_index,source_unit:field.unit,unit_action:'DIRECT'};
          });
          const confirmed=await handlers.get('sourceProfile:confirmOperatorMappings')({},
            {file_path:file,process_code:'fcc',default_timezone:'Asia/Shanghai',choices},cap);
          assert.equal(confirmed.ok,true,`F5_${layout}_SERVER_MAPPING: ${JSON.stringify(confirmed)}`);pv=await preview();
        }
        const imported=await handlers.get('historian:importFile')({},
          {filePath:file,layout,processCode:'fcc',mappingPlan:pv.data.automaticMapping.plan,dataContract:contract},cap);
        assert.equal(imported.ok,true,`F5_${layout}_IMPORT: ${JSON.stringify(imported)}`);
        const reader=require(path.join(root,'dist/services/authorized-historian-reader')).createAuthorizedHistorianReader(db,
          {actorUserId:uid,processCode:'fcc',purpose:'receipt'});
        const points=reader.readReceiptContribution({batchId:imported.data.batchId,pageSize:20}).points;
        assert.equal(points.length,4,`F5_${layout}_ALL_FOUR_READINGS`);
        return points.map(point=>[point.fieldCode,point.sampledAt,point.value]);
      }
      const wide=await importFormat('wide'),long=await importFormat('long');
      assert.deepEqual(long,wide,'F5_LONG_WIDE_SAME_VALUES_AND_TIMES');
      const expected=fields.flatMap((field,index)=>rows.map(row=>[field,localWall(row[0]),row[index+1]])).sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
      assert.deepEqual(wide,expected,'F8_EXPLICIT_OFFSET_CONVERTED_ONCE_DESPITE_SOURCE_TIMEZONE');
      console.log('PASS F5_LONG_WIDE_SAME_VALUES_AND_TIMES');console.log('PASS F8_EXPLICIT_OFFSET_CONVERTED_ONCE_DESPITE_SOURCE_TIMEZONE');
      context.setCurrentUser(null);require(path.join(root,'dist/services/ml-engine-orchestrator')).mlEngineOrchestrator.stop();
      await new Promise(resolve=>setImmediate(resolve));database.closeDatabase();app.exit(0);
    }catch(error){console.error(error.stack||error);ipcMain.handle=oldHandle;
      try{require(path.join(root,'dist/services/ml-engine-orchestrator')).mlEngineOrchestrator.stop();}catch{}
      await new Promise(resolve=>setImmediate(resolve));if(database)database.closeDatabase();app.exit(1);}
  });
}
