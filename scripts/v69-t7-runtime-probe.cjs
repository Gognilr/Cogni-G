'use strict';
const fs=require('fs'),path=require('path'),net=require('net'),assert=require('assert'),{spawn,spawnSync}=require('child_process');
const {captureProcessIdentity,matchesProcessIdentity}=require('./verify-process-identity');
const rework=process.argv.includes('--rework');
const root=path.resolve(__dirname,'..'),receipt=path.join(root,rework?'docs/V6.9/取证/20261029-T7-T2返工/出包':'docs/V6.9/取证/20261023-T组出包');
const [name,mode]=process.argv.slice(2);assert.ok(['main','gateway'].includes(name));assert.ok(['blocked','normal','legacy'].includes(mode));
const prefix=process.argv.find(arg=>arg.startsWith('--prefix='))?.slice(9)||'--';assert.ok(['--','-','/'].includes(prefix));
const label=name+'-'+mode+'-'+({'--':'double','-':'single','/':'slash'}[prefix]);
const variants=JSON.parse(fs.readFileSync(path.join(receipt,'variants.json')));const target=variants.find(v=>v.name===name);
const formal=path.join(root,rework?(name==='main'?'release/V6.9-20261029-N1-rework/win-unpacked':'release/CdpGateway-V6.9-20261029-N1-rework/win-unpacked'):(name==='main'?'release/V6.9-20261026-N1-T-group-complete/win-unpacked':'release/CdpGateway-V6.9-20261023-N1-T-group/win-unpacked'));
const exe=path.join(mode==='legacy'?target.forensic:formal,target.executable);
const scratch=fs.mkdtempSync('E:/CogniG-scratch/v69-t7-'+name+'-'+mode+'-');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const listens=()=>new Promise(resolve=>{const c=net.connect({host:'127.0.0.1',port:9333});c.on('connect',()=>{c.destroy();resolve(true);});c.on('error',()=>resolve(false));c.setTimeout(500,()=>{c.destroy();resolve(false);});});
(async()=>{
 assert.equal(await listens(),false,'9333 must be free before this isolated probe');
 const fd=fs.openSync(path.join(receipt,label+'-process.log'),'wx');
 const env={...process.env,NODE_ENV:''};for(const key of Object.keys(env))if(/^(?:GZT_|COGNIG_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS)/.test(key))delete env[key];
 const child=spawn(exe,['--user-data-dir='+scratch,...(mode==='normal'?[]:[prefix+'remote-debugging-port=9333'])],{cwd:path.dirname(exe),env,windowsHide:false,stdio:['ignore',fd,fd]});
 const identity={...captureProcessIdentity(child.pid),ownerToken:scratch,commandFragment:path.dirname(exe)};
 // Revalidate this fixture's PID, creation time, isolated directory and executable
 // immediately before Windows terminates its tree. No process-name-wide cleanup.
 const cleanup=()=>{const current=captureProcessIdentity(child.pid);if(!current)return true;assert.ok(matchesProcessIdentity(current,identity),'OWNED_FIXTURE_IDENTITY');return spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,encoding:'utf8',timeout:15000}).status===0;};
 let exit=null;child.on('exit',(code,signal)=>{exit=code ?? signal ?? 'terminated';});
 const stopFixture=async()=>{const acknowledged=cleanup();await delay(700);assert.notEqual(exit,null,'OWNED_FIXTURE_STILL_RUNNING');if(!acknowledged)console.log('Cleanup process exited after event-loop reap; initial registry wait was inconclusive');};
 const marker=path.join(receipt,name+'-'+mode+'-'+child.pid+'-uia.json');
 const metadata={name,mode,prefix,exe,pid:child.pid,scratch,marker,startedAt:new Date().toISOString()};
 fs.writeFileSync(path.join(receipt,'current-native-probe.json'),JSON.stringify(metadata,null,2));console.log(JSON.stringify(metadata));
 try{
  if(mode==='legacy'){
   const deadline=Date.now()+60000;let open=false;while(exit===null&&Date.now()<deadline){if(await listens()){open=true;break;}await delay(500);}console.log('LEGACY_ALIVE='+String(exit===null)+' PORT_9333='+open);
   if(exit===null){await stopFixture();}
   fs.writeFileSync(path.join(receipt,label+'.json'),JSON.stringify({...metadata,listeningWhileRunning:open,exit,cleanup:'Owned fixture tree stopped after recording debug listener'},null,2));
   assert.equal(open,false,'T7_PACKAGED_DEBUG_SWITCH_REFUSED');
  }else if(mode==='blocked'){
   const deadline=Date.now()+120000;while(exit===null&&Date.now()<deadline)await delay(250);
   assert.ok(fs.existsSync(marker),'T7_NATIVE_REJECTION_DIALOG_OBSERVED');assert.notEqual(exit,null,'T7_BLOCKED_PROCESS_EXITED_AFTER_NATIVE_DIALOG');assert.notEqual(exit,0,'T7_REJECTION_NONZERO_EXIT');assert.equal(await listens(),false,'T7_BLOCKED_PORT_NOT_LISTENING');
   fs.writeFileSync(path.join(receipt,label+'.json'),JSON.stringify({...metadata,exit,port9333Listening:false},null,2));console.log('PASS T7_BLOCKED_PROCESS_EXITED_AFTER_NATIVE_DIALOG; T7_BLOCKED_PORT_NOT_LISTENING');
  }else{
   await delay(8000);assert.equal(exit,null,'T7_NORMAL_PROCESS_RUNNING');assert.equal(await listens(),false,'T7_NORMAL_NO_DEBUG_PORT');
   console.log('NORMAL_PROCESS_RUNNING; inspect native initialization window');
   const deadline=Date.now()+120000;while(!fs.existsSync(marker)&&Date.now()<deadline)await delay(250);
   assert.ok(fs.existsSync(marker),'T7_NATIVE_INITIALIZATION_WINDOW_OBSERVED');
   if(exit===null){await stopFixture();}
   fs.writeFileSync(path.join(receipt,label+'.json'),JSON.stringify({...metadata,exit,normalStartup:true,port9333Listening:false,cleanup:'Owned process tree stopped after native startup observation; no graceful-quit assertion'},null,2));console.log('PASS T7_NORMAL_PROCESS_RUNNING; T7_NATIVE_INITIALIZATION_WINDOW_OBSERVED');
  }
 }finally{if(exit===null){cleanup();console.error('Owned fixture required forced cleanup');}fs.closeSync(fd);}
})().catch(e=>{console.error(e);process.exitCode=1;});
