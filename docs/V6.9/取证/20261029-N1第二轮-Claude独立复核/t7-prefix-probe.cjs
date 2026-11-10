'use strict';
const fs=require('fs'),net=require('net'),http=require('http'),{spawn,spawnSync}=require('child_process');
const [exe,arg,port]=process.argv.slice(2);
const scratch=fs.mkdtempSync('E:/CogniG-scratch/review-n1-20261029/ud-');
const listens=()=>new Promise(r=>{const c=net.connect({host:'127.0.0.1',port:+port});c.on('connect',()=>{c.destroy();r(true)});c.on('error',()=>r(false));c.setTimeout(500,()=>{c.destroy();r(false)});});
const getJson=()=>new Promise(r=>{http.get('http://127.0.0.1:'+port+'/json/list',res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>r(b.slice(0,300)))}).on('error',e=>r('ERR '+e.message));});
(async()=>{
  const env={...process.env};delete env.NODE_ENV;
  const child=spawn(exe,['--user-data-dir='+scratch,arg],{env,stdio:'ignore'});
  let exit=null;child.on('exit',c=>exit=c);
  let open=false;const end=Date.now()+25000;
  while(Date.now()<end){if(exit!==null)break;if(await listens()){open=true;break;}await new Promise(r=>setTimeout(r,500));}
  await new Promise(r=>setTimeout(r,4000));
  const targets=open?await getJson():'';
  console.log(JSON.stringify({arg,alive:exit===null,exit,port_listening:open,targets}));
  if(exit===null)spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F']);
})();
