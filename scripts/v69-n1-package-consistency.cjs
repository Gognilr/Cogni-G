'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert'),crypto=require('crypto'),asar=require('@electron/asar');
const rework=process.argv.includes('--rework');
const root=path.resolve(__dirname,'..'),receipt=path.join(root,rework?'docs/V6.9/取证/20261029-T7-T2返工/出包':'docs/V6.9/取证/20261023-T组出包');
const sha=buffer=>crypto.createHash('sha256').update(buffer).digest('hex');
function files(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name),prefix+e.name+'/'):[prefix+e.name]);}
const report=[];
for(const [name,output,source] of [['main',rework?'release/V6.9-20261029-N1-rework':'release/V6.9-20261026-N1-T-group-complete',''],['gateway',rework?'release/CdpGateway-V6.9-20261029-N1-rework':'release/CdpGateway-V6.9-20261023-N1-T-group','CdpGateway/']]){
 const archive=path.join(root,output,'win-unpacked/resources/app.asar'),entries=asar.listPackage(archive,{isPack:false}).map(p=>p.replace(/^[\\/]+/,'').replace(/\\/g,'/'));
 const evidence=[];
 for(const dir of ['dist','src/renderer'])for(const relative of files(path.join(root,source,dir))){
  const file=dir+'/'+relative;if((name==='main'&&file.startsWith('dist/tools/')) || file.endsWith('.d.ts'))continue;
  assert.ok(entries.includes(file),'missing bundled runtime file '+file);
  const sourceHash=sha(fs.readFileSync(path.join(root,source,file))),bundledHash=sha(asar.extractFile(archive,path.normalize(file)));assert.equal(bundledHash,sourceHash,'bundled source mismatch '+file);evidence.push({file,sha256:sourceHash});
 }
 assert.ok(!entries.some(p=>/\.db(?:$|-)|(?:^|\/)\.keys\//i.test(p)),'no bundled database or private keys');
 const resource=path.join(root,output,'win-unpacked/resources');let sidecarFiles=0;
 if(name==='main'){
  const staging='E:/CogniG-scratch/v69-fieldtest-20261019-staging';
  for(const file of files(staging)){assert.equal(sha(fs.readFileSync(path.join(resource,'cognig-ml-release',file))),sha(fs.readFileSync(path.join(staging,file))),'sidecar source mismatch '+file);sidecarFiles++;}
  const models=path.join(resource,'cognig-ml-release/ml_models');assert.equal(fs.existsSync(models)?files(models).length:0,0,'no bundled models');assert.ok(!fs.existsSync(path.join(resource,'seed-db')),'no bundled seed database');
 }
 const policy=asar.extractFile(archive,path.normalize('dist/main/packaged-debug-policy.js')).toString();assert.ok(policy.includes('exports.ALLOW_PACKAGED_DEBUG = false;'));
 report.push({name,archive,asar_sha256:sha(fs.readFileSync(archive)),matchedRuntimeFiles:evidence.length,matchedSidecarFiles:sidecarFiles,noDatabaseOrPrivateKey:true,noBundledModels:name==='main'?true:null,files:evidence});
 console.log('PASS '+name+' runtime '+evidence.length+' files; sidecar '+sidecarFiles+' files; production debug constant false');
}
fs.writeFileSync(path.join(receipt,'package-consistency.json'),JSON.stringify(report,null,2));
