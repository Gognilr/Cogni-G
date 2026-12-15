'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const scratch=require('./helpers/qa-scratch')('E:/CogniG-scratch/v61-b7-runtime-preview');
fs.mkdirSync(scratch,{recursive:true});
const runDir=fs.mkdtempSync(path.join(scratch,'run-'));
const env={...process.env,B7_GATE_RUN_DIR:runDir};
delete env.NODE_ENV;
delete env.ELECTRON_RUN_AS_NODE;
let code=1;
try {
  const entry=process.env.B7_GATE_ENTRY || path.join(__dirname,'v61-b7-historian-runtime-preview.js');
  const result=spawnSync(require('electron'),['--no-sandbox',entry],{cwd:root,env,stdio:'inherit',windowsHide:true});
  if(result.error)throw result.error;
  code=typeof result.status==='number'?result.status:1;
} catch(error){console.error('FAIL B7_PREVIEW_CHILD_RUNNER',error);}
finally {
  const resolved=path.resolve(runDir),base=path.resolve(scratch)+path.sep;
  if(!resolved.startsWith(base))throw new Error('scratch cleanup escaped its dedicated directory');
  try {fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
  catch(error){console.error('FAIL B7_PREVIEW_PARENT_SCRATCH_CLEANUP',error);code=1;}
}
process.exit(code);
