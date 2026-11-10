'use strict';
const assert=require('assert'),fs=require('fs');
const {app,ipcMain}=require('electron');
app.setPath('userData',fs.mkdtempSync('E:/CogniG-scratch/v69-t17-authority-'));
app.whenReady().then(async()=>{
 const bootstrap=require('../dist/main/bootstrap'),bridge=require('../dist/services/ml-bridge-service').mlBridgeService;
 const original=ipcMain.handle,handlers=new Map();let role='operator',resets=0,starts=0,stops=0;
 const names=['resetMlRestartCount','setMlUserStopped','stopMlService','startMlService'];const saved=Object.fromEntries(names.map(k=>[k,bootstrap[k]]));const healthy=bridge.isHealthy;
 try{
  bootstrap.resetMlRestartCount=()=>{resets++;};bootstrap.setMlUserStopped=()=>{};bootstrap.stopMlService=()=>{stops++;};bootstrap.startMlService=()=>{starts++;};bridge.isHealthy=async()=>true;
  ipcMain.handle=(channel,fn)=>handlers.set(channel,fn);
  require('../dist/main/ipc/ml').registerMlHandlers({requireAdmin(){if(role!=='admin')throw new Error('仅管理员可以重启 ML 服务');}});
  ipcMain.handle=original;
  const denied=await handlers.get('ml:restart')({});assert.equal(denied.ok,false);assert.equal(resets+starts+stops,0,'T17_OPERATOR_CANNOT_RESTART_OR_RESET_LIMIT');
  console.log('PASS T17_OPERATOR_CANNOT_RESTART_OR_RESET_LIMIT');
  role='admin';const allowed=await handlers.get('ml:restart')({});assert.equal(allowed.ok,true);assert.deepEqual([resets,starts,stops],[1,1,1],'T17_ADMIN_RESETS_LIMIT_AND_RESTARTS');
  console.log('PASS T17_ADMIN_RESETS_LIMIT_AND_RESTARTS');
 }finally{ipcMain.handle=original;Object.assign(bootstrap,saved);bridge.isHealthy=healthy;}
 app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
