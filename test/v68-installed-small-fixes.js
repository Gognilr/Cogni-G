'use strict';
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const vm=require('vm');
const {app}=require('electron');
app.whenReady().then(async()=>{
  const dir=fs.mkdtempSync('E:/CogniG-scratch/small-fixes-20261010-');
  app.setPath('userData',dir);
  const database=require('../dist/main/database');
  try {
    database.initDatabase(path.join(dir,'fixture.db'));
    const db=database.getDatabase();
    const repo=require('../dist/repositories/task-repository').taskRepository;
    const audit=require('../dist/repositories/audit-repository').auditRepository;
    const make=(stale)=>{
      const task=repo.createTask({task_name:'合成看门狗',task_type:'target_achievement',task_source:'manual',
        confidentiality_level:'normal',creator_name:'合成回归',target_summary:'合成回归'});
      db.prepare(`UPDATE analysis_tasks SET task_status='calling_model',updated_at=? WHERE id=?`)
        .run(stale?'2000-01-01 00:00:00':new Date().toISOString().slice(0,19).replace('T',' '),task.id);
      return {task,audit:audit.createExternalCallAudit({task_id:task.id,request_id:'synthetic-'+task.id,
        endpoint_name:'synthetic',request_payload_hash:'a'.repeat(64),call_status:'sending'})};
    };
    const stale=make(true),fresh=make(false);
    const completed=audit.createExternalCallAudit({task_id:stale.task.id,request_id:'completed',
      endpoint_name:'synthetic',request_payload_hash:'b'.repeat(64),call_status:'success'});
    require('../dist/main/bootstrap').runCallingModelWatchdog();
    assert.strictEqual(repo.getTaskById(stale.task.id).task_status,'analysis_failed');
    assert.strictEqual(audit.getExternalCallAuditDetail(stale.audit.id).call_status,'timeout');
    assert.strictEqual(audit.getExternalCallAuditDetail(completed.id).call_status,'success');
    assert.strictEqual(repo.getTaskById(fresh.task.id).task_status,'calling_model','当日 SQLite 时间格式不能被误判超时');
    assert.strictEqual(audit.getExternalCallAuditDetail(fresh.audit.id).call_status,'sending');
    console.log('PASS OBS7：过期任务与外发台账同事务收口，新鲜任务和已完成台账保持原状态');
    const source=fs.readFileSync(path.resolve('src/renderer/pages/page-settings.js'),'utf8');
    const start=source.indexOf('async function _refreshSettingsDemoStatus()');
    const end=source.indexOf('\n}',start)+2;
    const element={textContent:''};
    const ctx={document:{getElementById:()=>element},t:s=>s,window:{api:{demo:{status:async()=>({ok:true,data:{installed:true,installed_detail_count:230951,book_active:false}})}}}};
    vm.createContext(ctx);
    vm.runInContext(source.slice(start,end),ctx);
    await ctx._refreshSettingsDemoStatus();
    assert.ok(element.textContent.includes('230'));
    assert.doesNotMatch(element.textContent,/<span|class=/);
    console.log('PASS DEF1：生产渲染函数输出纯文本计数，无 HTML 标签');
  } finally {database.closeDatabase();}
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
