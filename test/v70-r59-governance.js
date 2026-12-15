'use strict';
// Product IPC -> isolated SQLite -> historical worker. Only synthetic FCC files and synthetic accounts.
const assert=require('assert/strict'),crypto=require('crypto'),fs=require('fs'),os=require('os'),path=require('path');
const {app,ipcMain}=require('electron');const root=path.resolve(__dirname,'..');
const A_COLUMNS = ['TI-1001', 'PI-2001', 'XX-0001', 'YY-0001'];
const B_COLUMNS = ['TT-7001', 'TT-7002'];
const CHOICE = {
  'TI-1001': { field: 'fcc_feed_preheat_temp', unit: '℃' },
  'PI-2001': { field: 'fcc_stab_pressure', unit: 'kPa' },          // 按已登记换算 kPa → MPa
  'XX-0001': { skip: true },
  'YY-0001': { defer: true },
  'TT-7001': { field: 'fcc_feed_preheat_temp', unit: '℃' },        // 另一档案的另一位号对应同一旧字段
  'TT-7002': { field: 'fcc_rxn_temp', unit: '℃' },
};
const NEW_FIELD = 'fcc_riser_outlet_temp';
const LATE_FIELD = 'fcc_cat_to_oil';                                // 无量纲

function lines(columns, dayOffset, rows, prefix = '') {
  const out = prefix ? [prefix] : [];
  out.push(['time', ...columns].join(','));
  for (let i = 0; i < rows; i++) {
    const t = new Date(Date.UTC(2026, 5, 1 + dayOffset) + i * 600_000).toISOString().slice(0, 19).replace('T', ' ');
    const cells = columns.map((_, k) => Math.round((200 + k * 300 + i * 0.37 + (k === 3 ? -1094 : 0)) * 1000) / 1000);
    out.push([t, ...cells].join(','));
  }
  return out.join('\n') + '\n';
}


app.whenReady().then(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cogni-r59-'));app.setPath('userData',dir);const saved=ipcMain.handle;let exit=1;
 try{
  const database=require('../dist/main/database'),db=database.initDatabase(path.join(dir,'r59.db'));
  const migration=require('../dist/main/db-migrations'), v123=require('../dist/main/migrations/v123');
  v123.verifyV123MappingChange(db);
  // 只在本次合成库中重建 R59 前的结构；不能只删 v123，留下后续包的表、列或触发器。
  const beforeR59 = v123.migration.version - 1;
  const head = migration.LATEST_MIGRATION_VERSION;
  assert.equal(db.pragma('user_version', { simple: true }), head);
  db.transaction(() => {
    for (const { version } of migration.getMigrationPlan(beforeR59).reverse()) {
      const sql = require('../dist/main/migrations/v' + version)['V' + version + '_REVERSE_SQL'];
      assert.ok(typeof sql === 'string' && sql.trim(), '缺少反向 SQL：v' + version);
      db.exec(sql);
    }
    for (const table of ['mapping_change_proposals', 'ml_training_configs', 'evidence_definition_epochs']) {
      assert.equal(db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(table), undefined, table);
    }
    assert.ok(!db.pragma('table_info(prediction_observations)').some(c => c.name === 'actual_capture_method'),
      'actual_capture_method');
    db.pragma('user_version=' + beforeR59);
  })();
  migration.finalizeMigrationBaseline(db);
  assert.equal(db.pragma('user_version', { simple: true }), head);
  v123.verifyV123MappingChange(db);
  const packSvc=require('../dist/services/industry-pack-service'),pack=packSvc.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));
  packSvc.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});
  const pc='fcc',context=require('../dist/main/ipc-context'),cap=require('../dist/main/ipc-capabilities'),rebind=require('../dist/services/historian-rebind-service');
  const add=(name,role)=>Number(db.prepare('INSERT INTO users(username,display_name,password_hash,role) VALUES(?,?,?,?)').run(name,name,'synthetic',role).lastInsertRowid);
  const admin=add('r59-manager','admin'),op=add('r59-proposer','operator'),reviewer=add('r59-reviewer','operator'),outsider=add('r59-outsider','operator');
  const log=id=>context.setCurrentUser(db.prepare('SELECT id,username,display_name,role FROM users WHERE id=?').get(id));
  for(const u of [admin,op,reviewer])db.prepare('INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(u,pc,admin,new Date().toISOString());
  const handlers=new Map();ipcMain.handle=(k,f)=>handlers.set(k,f);
  for(const [name,fn] of [['historian','registerHistorianHandlers'],['source-profile','registerSourceProfileHandlers'],['mapping-exception','registerMappingExceptionHandlers'],['access-scope','registerAccessScopeHandlers']])require('../dist/main/ipc/'+name)[fn](context.createIpcContext());
  ipcMain.handle=saved;log(admin);
  const call=(k,...args)=>handlers.get(k)({},...args),ok=async(k,...args)=>{const r=await call(k,...args);assert.ok(r.ok,k+' '+JSON.stringify(r));return r.data;};
  const denied=async(k,...args)=>{const r=await call(k,...args);assert.equal(r.ok,false,k+' unexpectedly accepted');return r;};
  const token=cap.capabilityManager.issue('historian.import',admin);
  const contract={sourceSystem:'historian_export',sourceRecord:'synthetic-fixture',sourceTimezone:'Asia/Shanghai',qualityCode:'good',unitsConfirmed:true};
    const choiceFor = (decision, spec) => {
      if (spec.skip) return { raw_tag: decision.raw_tag, skip: true };
      if (spec.defer) return { raw_tag: decision.raw_tag, defer: true };
      const index = decision.candidates.findIndex(x => x.field_code === spec.field);
      assert.ok(index >= 0, `${decision.raw_tag} 候选里没有 ${spec.field}`);
      const cand = decision.candidates[index];
      if (!spec.unit) return { raw_tag: decision.raw_tag, candidate_index: index };
      const norm = u => String(u || '').toLowerCase().replace('℃', 'c');
      const option = (cand.unit_options || []).find(o => norm(o.unit_code) === norm(spec.unit));
      assert.ok(option, `${spec.field} 没有单位 ${spec.unit}`);
      return { raw_tag: decision.raw_tag, candidate_index: index, source_unit: option.unit_code, unit_action: norm(spec.unit) === norm(cand.field_unit) ? 'DIRECT' : 'CONVERT' };
    };

    const preview = async file => {
      const r = await handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true } });
      assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 600));
      return r.data;
    };
    const writeFile = (name, content) => { const file = path.join(dir, name); fs.writeFileSync(file, content); return file; };
    const importFile = async (name, content, choices = CHOICE) => {
      const file = writeFile(name, content);
      let pv = await preview(file);
      const plan = pv.automaticMapping.plan;
      assert.ok(plan, `预览没有计划：${pv.automaticMapping.status} ${pv.automaticMapping.blockReason || ''}`);
      const pending = plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION');
      if (pending.some(d => !choices[d.raw_tag] || !choices[d.raw_tag].defer)) {
        const confirmed = await handlers.get('sourceProfile:confirmOperatorMappings')({}, {
          file_path: file, process_code: pc, default_timezone: 'Asia/Shanghai', choices: pending.map(d => choiceFor(d, choices[d.raw_tag])),
        }, token);
        assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
        pv = await preview(file);
      }
      const imported = await handlers.get('historian:importFile')({}, { filePath: file, layout: 'wide', processCode: pc, mappingPlan: pv.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported).slice(0, 600));
      return imported.data.batchId;
    };

  const batch=await importFile('r59-a.csv',lines(A_COLUMNS,0,12));const second=await importFile('r59-b.csv',lines(A_COLUMNS,4,12));rebind.runPendingRebindJobs(db);
  const {profile_id,profile_version}=db.prepare('SELECT profile_id,profile_version FROM historian_import_mapping_receipts WHERE batch_id=?').get(batch);
  const version=()=>db.prepare('SELECT current_mapping_revision AS r FROM source_profiles WHERE profile_id=? AND version=?').get(profile_id,profile_version).r;
  const handoff=require('../dist/services/task-import-handoff-service').taskImportHandoffService;
  const accessibleTask=handoff.handoff({batch_id:batch,process_code:pc,mode:'create',analysis_purpose:'R59 visible synthetic',actor:{user_id:op,name:'r59-proposer'}}).task_id;
  const hiddenTask=handoff.handoff({batch_id:second,process_code:pc,mode:'create',analysis_purpose:'R59 private synthetic',actor:{user_id:admin,name:'r59-manager'}}).task_id;
  const orig=version();
  const proposal=async(draft,hash,why='合成变更提议')=>ok('mappingChange:propose',{draft,preview_hash:hash,reason:why,request_id:crypto.randomUUID()});
  const pv=draft=>ok('mappingChange:preview',{draft});
  const decide=(p,decision,actor,why='合成签批')=>ok('mappingChange:decide',{proposal_id:p.proposal_id,decision,preview_hash:p.preview_hash,reason:why},decision==='WITHDRAW'?undefined:cap.capabilityManager.issue('mapping.change.approve',actor));
  const operational=()=>JSON.stringify(['source_profiles','source_profile_mappings','source_profile_mapping_revisions','historian_rebind_jobs','historian_receipt_bindings','historian_observations','historian_observation_sources','source_profile_column_choices','historian_mapping_exceptions','historian_corrected_windows'].map(t=>db.prepare('SELECT * FROM '+t).all()));
  const before=()=>db.prepare('SELECT total_changes() AS n').get().n;
  const setMode=mode=>require('../dist/repositories/settings-repository').settingsRepository.set('security_profile',mode);
  async function drafts(){
    log(op);const base=version(),found=(await ok('mappingChange:sources',{})).items.find(x=>x.profile_id===profile_id);
    assert.ok(found);const {mappings}=await ok('mappingChange:source',{profile_id,version:profile_version});
    const column=(await ok('sourceProfile:receiptColumnCandidates',{batch_id:batch,raw_tag:'TI-1001'})).decision;
    const old=mappings.find(m=>m.raw_tag==='TI-1001');
    const to=old.field_code===NEW_FIELD?'fcc_feed_preheat_temp':NEW_FIELD;
    const choice=choiceFor(column,{field:to,unit:'℃'}),rule={field_code:to,scale_factor:1,offset_value:0,source_unit:old.source_unit,target_unit:old.target_unit};
    const ex=await ok('mappingException:submit',{source_kind:'DCS',source_reference:'r59-'+crypto.randomUUID(),import_batch_id:batch,profile_id,profile_version,process_code:pc,exception_type:'UNMAPPED_TAG',conflict_kind:'R59_TEST',raw_tag:'TI-1001',reason:'合成映射例外',candidates:[]});
    const exception=ex.exception||ex;
    return [{entry:'STUDIO',profile_id,profile_version,expected_mapping_revision:base,mappings:mappings.map(m=>m.raw_tag==='TI-1001'?{...m,...rule}:m)},
      {entry:'EXCEPTION',exception_id:exception.exception_id,expected_row_revision:exception.row_revision,rule},
      {entry:'RECEIPT',batch_id:batch,expected_mapping_revision:base,choice}];
  }
  assert.ok(fs.readFileSync(path.join(root,'src/renderer/pages/page-settings.js'),'utf8').includes("'FIELD_SEMANTIC'"));
  for(const mode of ['single_user','controlled'])for(const acceptIndex of [0,1,2]){
    setMode(mode);const ds=await drafts(),snap=operational(),rows=[];
    for(const d of ds){
      const n=before(),v=await pv(d);assert.equal(before(),n,'preview must execute no writes');assert.equal(v.mode,mode);assert.ok(v.affected_tasks>=2);assert.ok(v.visible_tasks.some(t=>t.task_id===accessibleTask));assert.ok(!v.visible_tasks.some(t=>t.task_id===hiddenTask));assert.ok(v.affected_receipts>=2);assert.ok(v.scanned_receipts>=v.affected_receipts);
      const row=await proposal(d,v.preview_hash);assert.equal(row.status,'PENDING');assert.equal(operational(),snap);rows.push({row,v});
    }
    for(const {v} of rows)assert.deepEqual([v.affected_receipts,v.scanned_receipts,v.unavailable_receipts,v.affected_tasks],[rows[0].v.affected_receipts,rows[0].v.scanned_receipts,rows[0].v.unavailable_receipts,rows[0].v.affected_tasks]);
    log(outsider);assert.deepEqual((await ok('mappingChange:list',{})).items,[]);assert.deepEqual((await ok('mappingChange:sources',{})).items,[]);
    await denied('mappingChange:get',{proposal_id:rows[0].row.proposal_id});await denied('mappingChange:preview',{draft:ds[2]});log(op);
    const substitute={...ds[0],mappings:ds[0].mappings.map(m=>m.raw_tag==='TI-1001'?{...m,scale_factor:1.5}:m)};
    const substitutePreview=await pv(substitute);assert.notEqual(substitutePreview.preview_hash,rows[0].v.preview_hash);
    await denied('mappingChange:propose',{draft:substitute,preview_hash:rows[0].v.preview_hash,reason:'不同换算',request_id:crypto.randomUUID()});
    db.exec('ALTER TABLE source_profiles RENAME TO r59_unavailable_profiles');
    await denied('mappingChange:get',{proposal_id:rows[0].row.proposal_id});
    await denied('mappingChange:sources',{});
    db.exec('ALTER TABLE r59_unavailable_profiles RENAME TO source_profiles');
    db.exec('ALTER TABLE historian_mapping_exceptions RENAME TO r59_unavailable_exceptions');await denied('mappingChange:list',{});db.exec('ALTER TABLE r59_unavailable_exceptions RENAME TO historian_mapping_exceptions');
    setMode(mode==='single_user'?'controlled':'single_user');const stale=await ok('mappingChange:get',{proposal_id:rows[0].row.proposal_id});assert.equal(stale.preview,null);assert.ok(stale.proposal.stale);assert.equal(stale.proposal.actions.approve,false);setMode(mode);
    const withdraw=await decide(rows[(acceptIndex+1)%3].row,'WITHDRAW',op);assert.equal(withdraw.status,'WITHDRAWN');assert.equal(operational(),snap);
    const p=rows[acceptIndex].row,req={proposal_id:p.proposal_id,preview_hash:p.preview_hash,decision:'APPROVE',reason:'合成签批'};
    log(admin);await denied('mappingChange:decide',req,cap.capabilityManager.issue('mapping.change.approve',admin));
    let signer=op;
    if(mode==='controlled'){
      signer=reviewer;log(admin);
      const grant=async(resourceId)=>{const found=(await ok('governance:listDuties',reviewer)).find(g=>!g.revoked_at&&g.resource_id===resourceId);return found?{grant_id:found.id}:ok('governance:grantDuty',{userId:reviewer,duty:'SAFETY_REVIEWER',action:'APPROVE',resourceType:'FIELD_SEMANTIC',resourceId});};
      for(const g of await ok('governance:listDuties',reviewer))if(!g.revoked_at&&g.resource_id.startsWith('mapping:'))await ok('governance:revokeDuty',{grantId:g.id,reason:'下一轮彻底隔离授权'});
      const ordinary=await grant('fcc_feed_preheat_temp');log(reviewer);await denied('mappingChange:decide',req,cap.capabilityManager.issue('mapping.change.approve',reviewer));log(admin);
      const granted=[];for(const key of p.approval_resource_ids)granted.push(await grant(key));
      assert.ok((await ok('governance:listDuties',reviewer)).some(g=>g.id===granted[0].grant_id));
      await ok('governance:revokeDuty',{grantId:granted[0].grant_id,reason:'合成撤权'});
      log(reviewer);await denied('mappingChange:decide',req,cap.capabilityManager.issue('mapping.change.approve',reviewer));log(admin);await grant(p.approval_resource_ids[0]);assert.ok(ordinary.grant_id);
    }
    log(signer);assert.equal((await decide(rows[(acceptIndex+2)%3].row,'REJECT',signer)).status,'REJECTED');assert.equal(operational(),snap);
    await denied('mappingChange:decide',req,cap.capabilityManager.issue('historian.import',signer));
    db.exec("CREATE TEMP TRIGGER r59_test_fail BEFORE UPDATE OF status ON mapping_change_proposals WHEN NEW.status='APPROVED' BEGIN SELECT RAISE(ABORT,'synthetic atomic rollback'); END;");
    await denied('mappingChange:decide',req,cap.capabilityManager.issue('mapping.change.approve',signer));assert.equal(operational(),snap);
    db.exec('DROP TRIGGER r59_test_fail');
    const approved=await decide(p,'APPROVE',signer);assert.equal(approved.status,'APPROVED');assert.equal(version(),ds[2].expected_mapping_revision+1);assert.ok(approved.rebind_job_id);
    const jobs=db.prepare('SELECT count(*) n FROM historian_rebind_jobs').get().n;
    assert.equal((await decide(p,'APPROVE',signer)).rebind_job_id,approved.rebind_job_id);assert.equal(jobs,db.prepare('SELECT count(*) n FROM historian_rebind_jobs').get().n);
    assert.equal(rebind.runRebindJob(db,approved.rebind_job_id).status,'DONE');
    assert.ok(db.prepare("SELECT 1 FROM historian_receipt_bindings WHERE batch_id=? AND job_id=?").get(second,approved.rebind_job_id));
    log(op);await denied('mappingChange:propose',{draft:ds[0],reason:'旧预览',preview_hash:rows[0].v.preview_hash,request_id:crypto.randomUUID()});
    console.log('PASS THREE_ENTRIES + NO_WRITE + SCOPED_DECISION + ATOMIC_ROLLBACK '+mode+' '+ds[acceptIndex].entry);
  }
  for(const action of ['sources','source','preview','propose','get','list','decide']){
    const malformed=await denied('mappingChange:'+action,{actor:'untrusted-extra'});
    assert.equal(malformed.errorCode,'R59_INPUT');assert.equal(malformed.messageCode,'R59_INPUT');
  }
  const oldReceipt=await denied('sourceProfile:changeColumnMapping',{batch_id:batch,choice:{raw_tag:'TI-1001',skip:true}},cap.capabilityManager.issue('historian.import',op));
  assert.equal(oldReceipt.errorCode,'R59_APPROVAL_REQUIRED');
  for(const ch of ['fieldMapping:publishRevision','mappingException:approveRule','mappingException:proposeRule','sourceProfile:changeColumnMapping'])await denied(ch,{},cap.capabilityManager.issue('historian.import',op));
  console.log('PASS retired writes, immutable decisions, fresh/upgrade v123, prior revision '+orig);exit=0;
 }catch(e){console.error(e.stack||e);}finally{ipcMain.handle=saved;await new Promise(r=>setTimeout(r,200));app.exit(exit);}
});
