'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path');
const {app,ipcMain,dialog}=require('electron');
app.whenReady().then(async()=>{
  const dir=fs.mkdtempSync('E:/CogniG-scratch/v69-t9-t10-');app.setPath('userData',dir);
  const database=require('../dist/main/database');database.initDatabase(path.join(dir,'fixture.db'));const db=database.getDatabase();
  const {taskStateMachine}=require('../dist/services/task-state-machine');
  const {taskRepository}=require('../dist/repositories/task-repository');
  const {capabilityManager}=require('../dist/main/ipc-capabilities');
  const {licenseService}=require('../dist/services/license-service');
  const {cdpExportService}=require('../dist/services/cdp-export-service');
  const userId=Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('t9-admin','合成管理员','x','admin')").run().lastInsertRowid);
  const actor={id:userId,username:'t9-admin',display_name:'合成管理员',role:'admin'};
  require('../dist/main/ipc-context').setCurrentUser(actor);
  const originalHandle=ipcMain.handle,originalDialog=dialog.showSaveDialog,originalFeature=licenseService.requireFeature,originalBuild=cdpExportService.buildPayload;
  const handlers=new Map();let output,failed=0;
  const check=async(name,fn)=>{try{await fn();console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+': '+e.stack);}};
  function task(status) {
    const row=taskRepository.createTask({task_name:'合成状态门',task_type:'current_optimization',task_source:'manual',confidentiality_level:'normal',creator_name:'合成管理员',target_summary:'合成'});
    db.prepare('UPDATE analysis_tasks SET task_status=? WHERE id=?').run(status,row.id);
    const area=Number(db.prepare("INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES(?,'synthetic','合成区',1)").run(row.id).lastInsertRowid);
    const stage=Number(db.prepare("INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES(?,?,'synthetic','合成工段',1)").run(row.id,area).lastInsertRowid);
    const unit=Number(db.prepare("INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES(?,?,'synthetic','合成设备','reactor',1)").run(row.id,stage).lastInsertRowid);
    db.prepare("INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send) VALUES(?,?,?,'synthetic','合成温度',100,1)").run(row.id,stage,unit);
    return row.id;
  }  try{
    await check('T9_CANCEL_PREVIEW_READY_WITHOUT_FAILURE_AUDIT',()=>{const id=task('calling_model');taskStateMachine.finalizeModelCall(id,'cancelled','合成管理员');assert.equal(taskRepository.getTaskById(id).task_status,'ready_for_review');assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='MODEL_CALL_FAILED'").get(id).n,0);});
    ipcMain.handle=(channel,fn)=>handlers.set(channel,fn);
    require('../dist/main/ipc/model').registerModelHandlers({mainWindowId:null,currentUser:()=>actor,getMainWindow:()=>null,requireAuth:()=>{},assertEntityAccess:()=>{},sensitiveIpcLimiter:{tryRemoveTokens:()=>true}});
    ipcMain.handle=originalHandle;licenseService.requireFeature=()=>{};
    dialog.showSaveDialog=async()=>({canceled:false,filePath:output});
    cdpExportService.buildPayload=async id=>{assert.equal(taskRepository.getTaskById(id).task_status,'awaiting_offline_result','T10_STATE_ADVANCED_BEFORE_FILE');return {bytes:Buffer.alloc(40),record(){}};};
    const invoke=id=>handlers.get('cdp:export')({sender:{id:1}},id,'',{},capabilityManager.issue('cdp:export',userId));
    await check('T10_FAILED_TASK_OFFLINE_FINAL_AWAITING',async()=>{const id=task('analysis_failed');output=path.join(dir,'success.cdp');const result=await invoke(id);assert.equal(result.ok,true,JSON.stringify(result));assert.equal(taskRepository.getTaskById(id).task_status,'awaiting_offline_result');assert.ok(fs.existsSync(output));});
    await check('T10_STATE_REJECTION_WRITES_NO_FILE',async()=>{const id=task('draft');output=path.join(dir,'rejected.cdp');const result=await invoke(id);assert.equal(result.ok,false);assert.equal(fs.existsSync(output),false);});
    await check('T10_EXPORT_FAILURE_ROLLS_BACK_TO_READY',async()=>{const id=task('analysis_failed');output=path.join(dir,'write-failed.cdp');cdpExportService.buildPayload=async()=>{throw new Error('synthetic build failure');};const result=await invoke(id);assert.equal(result.ok,false);assert.equal(taskRepository.getTaskById(id).task_status,'ready_for_review');assert.equal(fs.existsSync(output),false);});
  }finally{ipcMain.handle=originalHandle;dialog.showSaveDialog=originalDialog;licenseService.requireFeature=originalFeature;cdpExportService.buildPayload=originalBuild;database.closeDatabase();}
  app.exit(failed?1:0);
}).catch(e=>{console.error(e);app.exit(1);});
