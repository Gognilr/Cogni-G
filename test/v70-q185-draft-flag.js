'use strict';
// Exercise the registered handlers in an isolated, freshly initialized Electron database.
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {app,ipcMain}=require('electron');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cogni-q185-draft-'));
app.setPath('userData',dir);
async function main(){
  const database=require('../dist/main/database');
  const db=database.initDatabase(path.join(dir,'flags.db'));
  const {processRepository}=require('../dist/repositories/process-repository');
  const {auditRepository}=require('../dist/repositories/audit-repository');
  const ctx=require('../dist/main/ipc-context');
  const {TaskStatus}=require('../dist/shared/enums');
  const handlers=new Map(),realHandle=ipcMain.handle;
  const audit=auditRepository.writeAuditLog;
  try{
    ipcMain.handle=(key,fn)=>handlers.set(key,fn);
    require('../dist/main/ipc/process').registerProcessHandlers(ctx.createIpcContext());
    ipcMain.handle=realHandle;
    const call=(name,...args)=>handlers.get('process:'+name)({},...args);
    const addUser=name=>({
      id:Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES(?,?,?,'operator')")
        .run(name,name,'synthetic-only').lastInsertRowid),username:name,display_name:name,role:'operator'});
    const me=addUser('draft-flag-owner'),other=addUser('draft-flag-other');
    ctx.setCurrentUser(me);
    const create=code=>{
      const task=Number(db.prepare("INSERT INTO analysis_tasks(task_code,task_name,task_type,task_status,creator_name,creator_user_id,target_summary) "+
        "VALUES(?,?,'current_optimization',?,?,?,?)").run(code,code,TaskStatus.DRAFT,me.username,me.id,'synthetic').lastInsertRowid);
      processRepository.saveTaskProductResultValues(task,[{field_code:'product',field_name:'Synthetic',current_value_number:0,unit:'kg'}]);
      return task;
    };
    const task=create('fixture-flag'),next=create('fixture-other');
    const data={field_code:'product',quality_type:'other',quality_note:'TEST-NOTE-NOT-FOR-AUDIT',affected_duration_minutes:0};
    const save=(item=data)=>call('saveDataQualityFlag',task,item);
    const list=()=>call('listDataQualityFlags',task);
    const remove=(id,taskId=task)=>call('deleteDataQualityFlag',{task_id:taskId,flag_id:id});
    const failed=r=>assert.equal(r.ok,false,JSON.stringify(r));
    const log=()=>db.prepare("SELECT * FROM audit_logs WHERE action_target_type='task_data_quality_flag' ORDER BY id").all();
    const old=processRepository.saveDataQualityFlag(task,data);
    assert.equal(list()[0].can_remove,false);
    failed(remove(old.id));
    assert.throws(()=>save({...data,field_code:'missing'}));
    failed(save({...data,affected_duration_minutes:-1}));
    failed(save({...data,quality_type:'invalid'}));
    failed(save({...data,field_code:' product '}));
    assert.equal(list().length,1);
    auditRepository.writeAuditLog=()=>{throw Error('simulated audit failure');};
    assert.throws(()=>save());auditRepository.writeAuditLog=audit;
    assert.equal(list().length,1);
    const row=save();assert.equal(row.affected_duration_minutes,0);
    const allowed=()=>list().some(r=>r.id===row.id && r.can_remove===true);
    assert(allowed());assert.equal(log().length,1);
    for(const id of [null,0,'1',-1,1.5,Number.MAX_SAFE_INTEGER+1,String(row.id)])failed(remove(id));
    failed(remove(row.id,next));
    failed(call('deleteDataQualityFlag',{task_id:task,flag_id:row.id,can_remove:true}));
    ctx.setCurrentUser(other);failed(remove(row.id));
    ctx.setCurrentUser(me);
    db.prepare('UPDATE analysis_tasks SET creator_user_id=? WHERE id=?').run(other.id,task);
    failed(remove(row.id));db.prepare('UPDATE analysis_tasks SET creator_user_id=? WHERE id=?').run(me.id,task);
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(me.id);
    failed(remove(row.id));db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(me.id);
    const state=db.prepare('UPDATE analysis_tasks SET task_status=?,is_archived=?,analysis_completed_at=? WHERE id=?');
    for(const args of [[TaskStatus.CALLING_MODEL,0,null],[TaskStatus.DRAFT,1,null],[TaskStatus.DRAFT,0,'2026-01-01']]){
      state.run(...args,task);assert.equal(allowed(),false);failed(remove(row.id));assert.throws(()=>save());
      state.run(TaskStatus.DRAFT,0,null,task);
    }
    db.prepare("UPDATE task_data_quality_flags SET quality_note='not the same' WHERE id=?").run(row.id);
    assert.equal(allowed(),false);failed(remove(row.id));
    db.prepare('UPDATE task_data_quality_flags SET quality_note=? WHERE id=?').run(data.quality_note,row.id);
    auditRepository.writeAuditLog=()=>{throw Error('simulated audit failure');};
    failed(remove(row.id));auditRepository.writeAuditLog=audit;
    assert(allowed());assert.equal(log().length,1);
    const result=remove(row.id);
    assert.equal(result.ok,true);assert.deepEqual(result.data,{task_id:task,flag_id:row.id,deleted:true});
    failed(remove(row.id));
    assert.equal(log().length,2);assert.equal(list().length,1);assert.equal(list()[0].id,old.id);
    assert(!JSON.stringify(log()).includes(data.quality_note));
    const fresh=save();ctx.setCurrentUser(null);ctx.setCurrentUser({...me});
    failed(remove(fresh.id));assert(!list().some(r=>r.can_remove));
    console.log('PASS Q185 MANUAL FLAG OWNER FREEZE SINGLE RETRACTION AND AUDIT');
    // Actual isolated Electron window and preload. We supply the outer shell only.
    // Registration, task detail, renderer functions, IPC and audit use compiled product paths.
    const {BrowserWindow}=require('electron');
    const {withAuthGate}=require('../dist/main/ipc-auth-gate');
    withAuthGate(()=>require('../dist/main/ipc/process').registerProcessHandlers(ctx.createIpcContext()));
    const win=new BrowserWindow({show:false,webPreferences:{
      preload:path.resolve(__dirname,'../dist/main/preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
    try{
      await win.loadURL('data:text/html;charset=utf-8,<title>Q185</title><div id="editorScrollContainer"><div id="editorDataQuality"></div></div>');
      const exec=code=>win.webContents.executeJavaScript(code);
      const detail=processRepository.getTaskDetail(task);
      assert.equal(detail.product_result_values.length,1);
      await exec(`
        var currentPage='page-task-data-editor',currentUserInfo={id:${me.id}},currentEditTaskId=${task};
        window._currentEditorTaskId=currentEditTaskId;
        window.GwFeatureModules={taskDataEditorState:{get:()=>null}};
        var actions={}, notices=[], gwRegisterActions=map=>Object.assign(actions,map), icon=()=>'',t=s=>s;
        var gwAction=(name,...args)=>'data-act="'+name+'" data-args="'+args.join(',')+'"';
        var escapeHtml=x=>{const el=document.createElement('span');el.textContent=x;return el.innerHTML;};
        var showToast=(message,type)=>notices.push({message,type});
        var closeModal=()=>document.getElementById('globalModal').close();
        var showModal=(heading,body,footer)=>{
          const dialog=document.createElement('dialog');dialog.id='globalModal';
          dialog.innerHTML=body+'<div class="modal-footer">'+footer+'</div>';
          document.body.append(dialog);dialog.showModal();
        };
        var detail=${JSON.stringify(detail)};void 0;
      `);
      const script=fs.readFileSync(path.resolve(__dirname,'../src/renderer/pages/page-task-data-editor.js'),'utf8');
      await exec(script+'\\n;void 0;');
      await exec('loadEditorDataQualityFlags(currentEditTaskId,detail)');
      await exec(`(async()=>{
        document.getElementById('dqFieldCode').value='product';
        document.getElementById('dqDuration').value='0';
        await actions['tde.addEditorDataQualityFlag'](currentEditTaskId,document.querySelector('[data-act="tde.addEditorDataQualityFlag"]'));
      })()`);
      const shown=await exec(`Array.from(document.querySelectorAll('[data-act="tde.revokeFlag"]'), b=>b.dataset.args)`);
      const selected=(await exec("window.api.process.listDataQualityFlags(currentEditTaskId)")).filter(r=>r.can_remove===true);
      assert.equal(selected.length,1);assert.equal(selected[0].affected_duration_minutes,0);
      assert.deepEqual(shown,[task+','+selected[0].id]);
      await exec(`(async()=>{
        const button=document.querySelector('[data-act="tde.revokeFlag"]');
        const [task,flag]=button.dataset.args.split(',').map(Number);
        actions['tde.revokeFlag'](task,flag,button);
        await actions['tde.confirmRevokeFlag'](task,flag,document.querySelector('[data-act="tde.confirmRevokeFlag"]'));
      })()`);
      assert.equal(await exec('document.getElementById("globalModal").open'),false);
      assert.equal(await exec(`document.querySelectorAll('[data-act="tde.revokeFlag"]').length`),0);
      assert.equal(list().length,2);assert.equal(log().length,5);
      assert.equal(processRepository.getTaskDetail(task).product_result_values[0].current_value_number,0);
      console.log('PASS Q185 RENDERER PRELOAD IPC DATABASE AND AUDIT');
    }finally{win.destroy();}

  } finally{
    ipcMain.handle=realHandle;auditRepository.writeAuditLog=audit;
    ctx.setCurrentUser(null);database.closeDatabase();
  }
}
app.whenReady().then(main).then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});
