'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert'),crypto=require('crypto'),{Readable}=require('stream');
const asar=require('@electron/asar'),fuses=require('@electron/fuses');
const rework=process.argv.includes('--rework');
const root=path.resolve(__dirname,'..'),receipt=path.join(root,rework?'docs/V6.9/取证/20261029-T7-T2返工/出包':'docs/V6.9/取证/20261023-T组出包');
const sha=buffer=>crypto.createHash('sha256').update(buffer).digest('hex');
function physicalFiles(dir,prefix=''){
 return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?physicalFiles(path.join(dir,entry.name),prefix+entry.name+'/'):[prefix+entry.name]);
}
async function variant(name,relative){
 const formal=path.join(root,relative,'win-unpacked'),exe=fs.readdirSync(formal).find(n=>n.endsWith('.exe')&&!n.includes('uninstall'));
 const output=fs.mkdtempSync('E:/CogniG-scratch/v69-t7-'+name+'-forensic-');fs.cpSync(formal,output,{recursive:true,force:false,errorOnExist:true});
 const sourceAsar=path.join(formal,'resources/app.asar'),outAsar=path.join(output,'resources/app.asar');
 const files=asar.listPackage(sourceAsar,{isPack:false}).map(name=>name.replace(/^[\\/]+/,'').replace(/\\/g,'/'));
 const streams=[];
 for(const file of files){
  const entry=asar.statFile(sourceAsar,path.normalize(file),false);
  if(entry.files){streams.push({path:file,type:'directory',unpacked:!!entry.unpacked});continue;}
  if(entry.link)throw new Error('unexpected ASAR symlink '+file);
  let content=asar.extractFile(sourceAsar,path.normalize(file));
  if(file==='dist/main/packaged-debug-policy.js'){
   const text=content.toString('utf8');assert.ok(text.includes('exports.ALLOW_PACKAGED_DEBUG = false;'));
   content=Buffer.from(text.replace('exports.ALLOW_PACKAGED_DEBUG = false;','exports.ALLOW_PACKAGED_DEBUG = true;'));
  }
  streams.push({path:file,type:'file',unpacked:!!entry.unpacked,stat:{size:content.length,mode:entry.executable?0o100755:0o100644},streamGenerator:()=>Readable.from(content)});
 }
 // A new ASAR is written only inside the dedicated scratch variant.
 await asar.createPackageFromStreams(outAsar,streams);asar.uncache(outAsar);
 const formalExe=path.join(formal,exe),outExe=path.join(output,exe);
 const before=await fuses.getCurrentFuseWire(formalExe);
 for(const option of [fuses.FuseV1Options.RunAsNode,fuses.FuseV1Options.EnableNodeOptionsEnvironmentVariable,fuses.FuseV1Options.EnableNodeCliInspectArguments])assert.equal(before[option],48,'formal fuse disabled '+option);
 await fuses.flipFuses(outExe,{version:fuses.FuseVersion.V1,[fuses.FuseV1Options.EnableNodeCliInspectArguments]:true});
 const after=await fuses.getCurrentFuseWire(outExe);
 const a=fs.readFileSync(formalExe),b=fs.readFileSync(outExe);assert.equal(a.length,b.length);let differingBytes=0;for(let i=0;i<a.length;i++)if(a[i]!==b[i])differingBytes++;assert.equal(differingBytes,1,'inspect fuse is the only executable byte change');
 const manifest=[],asarDifferences=[];
 for(const file of files){const entry=asar.statFile(sourceAsar,path.normalize(file),false);if(entry.files)continue;const beforeHash=sha(asar.extractFile(sourceAsar,path.normalize(file))),afterHash=sha(asar.extractFile(outAsar,path.normalize(file)));manifest.push({kind:'asar',file,formal:beforeHash,forensic:afterHash});if(beforeHash!==afterHash)asarDifferences.push(file);}
 assert.deepEqual(asarDifferences,['dist/main/packaged-debug-policy.js']);
 const outsideDifferences=[];
 for(const file of physicalFiles(formal)){
  const beforeHash=sha(fs.readFileSync(path.join(formal,file))),afterHash=sha(fs.readFileSync(path.join(output,file)));manifest.push({kind:'physical',file,formal:beforeHash,forensic:afterHash});if(beforeHash!==afterHash)outsideDifferences.push(file);
 }
 assert.deepEqual(outsideDifferences.sort(),[exe,'resources/app.asar'].sort());
 const result={name,formal,forensic:output,executable:exe,formalFuses:before,forensicFuses:after,executableDifferingBytes:differingBytes,asarDifferences,physicalDifferences:outsideDifferences,manifest};
 fs.writeFileSync(path.join(receipt,name+'-variant-comparison.json'),JSON.stringify(result,null,2));
 console.log('PASS '+name+' variant '+output+'; ASAR semantic difference only policy constant; EXE difference only inspect fuse');return result;
}
(async()=>{
 const results=[];results.push(await variant('main',rework?'release/V6.9-20261029-N1-rework':'release/V6.9-20261026-N1-T-group-complete'));results.push(await variant('gateway',rework?'release/CdpGateway-V6.9-20261029-N1-rework':'release/CdpGateway-V6.9-20261023-N1-T-group'));
 fs.writeFileSync(path.join(receipt,'variants.json'),JSON.stringify(results.map(({manifest,...rest})=>rest),null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
