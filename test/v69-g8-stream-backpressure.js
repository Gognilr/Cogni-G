'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Worker}=require('node:worker_threads');
const {app}=require('electron');
const base=require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-stream-backpressure-20261018');
fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'run-'));
app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(async()=>{let worker,code=1;try{
  const file=path.join(dir,'readings.csv');let csv='time,fcc_feed_preheat_temp\n';
  for(let i=0;i<20000;i++)csv+=new Date(Date.UTC(2026,0,1)+i*60000).toISOString().slice(0,19)+',180\n';
  fs.writeFileSync(file,csv);
  let chunks=0,received=0,hold=true,firstResolve,doneResolve,doneReject;
  const first=new Promise(resolve=>{firstResolve=resolve;});
  const done=new Promise((resolve,reject)=>{doneResolve=resolve;doneReject=reject;});
  const workerPath=path.resolve(__dirname,'../dist/services/historian-stream-worker.js');
  const workerData={filePath:file,layout:'wide',maxDataRows:500000,chunkReadings:5000,
    mappings:[['fcc_feed_preheat_temp',{field_code:'fcc_feed_preheat_temp',scale:1,offset:0}]]};
  if(process.env.G8_STREAM_MUTATION==='unbounded'){
    let source=fs.readFileSync(workerPath,'utf8');
    const before=source.split('await consumed;').length-1;
    assert.equal(before,1,'G8_STREAM_MUTATION_FOUND_CONSUMER_ACK_WAIT');
    source=source.replace('await consumed;','');
    const bootstrap=[
      "const Module=require('node:module');",
      "const path=require('node:path');",
      "const {workerData}=require('node:worker_threads');",
      'const filename=workerData.__g8WorkerFilename;',
      'const workerModule=new Module(filename);',
      'workerModule.filename=filename;',
      'workerModule.paths=Module._nodeModulePaths(path.dirname(filename));',
      'workerModule._compile(workerData.__g8WorkerSource,filename);',
    ].join('\n');
    worker=new Worker(bootstrap,{eval:true,workerData:{...workerData,__g8WorkerFilename:workerPath,__g8WorkerSource:source}});
  }else{
    worker=new Worker(workerPath,{workerData});
  }
  worker.on('error',doneReject);
  worker.on('message',message=>{
    if(message.type==='chunk'){chunks++;received+=message.raw.length;firstResolve();if(!hold)worker.postMessage({type:'chunk-consumed'});}
    if(message.type==='complete')doneResolve(message.result);
    if(message.type==='error')doneReject(new Error(message.message));
  });
  await Promise.race([first,new Promise((_,reject)=>setTimeout(()=>reject(new Error('first chunk timeout')),10000))]);
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(chunks,1,'G8_WORKER_WAITS_FOR_CHUNK_CONSUMPTION');
  console.log('PASS G8_WORKER_WAITS_FOR_CHUNK_CONSUMPTION');
  hold=false;worker.postMessage({type:'chunk-consumed'});
  const result=await Promise.race([done,new Promise((_,reject)=>setTimeout(()=>reject(new Error('completion timeout')),10000))]);
  assert.equal(received,20000,'G8_WORKER_BACKPRESSURE_PRESERVES_ALL_READINGS');assert.equal(result.mappedReadings,20000);
  console.log('PASS G8_WORKER_BACKPRESSURE_PRESERVES_ALL_READINGS');code=0;
}catch(error){console.error('FAIL',error.stack||error);}finally{if(worker)await worker.terminate();fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});app.exit(code);}});
