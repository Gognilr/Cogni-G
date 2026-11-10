'use strict';
// Record the actual child exit code; never infer success from a trailing shell command.
const fs=require('fs'),path=require('path'),{spawn}=require('child_process');
const [label,command,...args]=process.argv.slice(2);
if(!/^[a-z0-9-]+$/.test(label||'') || !command) throw new Error('label and command required');
const receipt=path.resolve(__dirname,'../docs/V6.9/取证/20261029-T7-T2返工');
fs.mkdirSync(receipt,{recursive:true});
const log=path.join(receipt,label+'.log'),exitFile=path.join(receipt,label+'.exit');
if(fs.existsSync(log)||fs.existsSync(exitFile)) throw new Error('Evidence already exists: '+label);
const fd=fs.openSync(log,'wx');const env={...process.env};delete env.NODE_ENV;
const child=spawn(command,args,{cwd:path.resolve(__dirname,'..'),env,windowsHide:true,stdio:['ignore',fd,fd]});
child.on('error',e=>{fs.writeSync(fd,String(e));});
child.on('close',(code,signal)=>{fs.closeSync(fd);fs.writeFileSync(exitFile,String(code??-1));console.log(JSON.stringify({label,code,signal,log}));process.exitCode=code??1;});
