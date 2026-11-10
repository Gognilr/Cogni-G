const fs=require('fs'),cp=require('child_process'),crypto=require('crypto'),path=require('path');
const root='E:/GitHub/Cogni-G',d='E:/CogniG-scratch/license-tool-current-20261021';
const src=fs.readFileSync(root+'/scripts/license-issuer.js','utf8');
const variants=[['flagship',src.replace("'graph.retire'", "'retired.invalid'"),'FLAGSHIP_CURRENT_FEATURES'],['binding',src.replace('if (fingerprint) payload.machine_fingerprint = fingerprint;', '/* mutant: binding omitted */'),'ISSUER_CUSTOMER_MACHINE_AND_PACK_SCOPE'],['key',src.replace('actual !== expectedPublicKey','false'),'ISSUER_SIGNS_CURRENT_FORMAT_AND_REJECTS_WRONG_KEY']];
const results=[];
for(const [name,code,expected]of variants){
 const script=`const Module=require('module');const file=${JSON.stringify(root+'/scripts/license-issuer.js')};const m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(${JSON.stringify(root+'/scripts')});m._compile(${JSON.stringify(code)},file);require.cache[require.resolve(file)]=m;require(${JSON.stringify(root+'/test/v69-license-issuer.js')});`;
 const r=cp.spawnSync(process.execPath,['-e',script],{cwd:root,encoding:'utf8',env:{...process.env,COGNIG_ISSUER_TEST_ROOT:d+'/mutations'}});
 fs.writeFileSync(d+'/mutation-'+name+'.log',r.stdout+r.stderr);fs.writeFileSync(d+'/mutation-'+name+'.exit',String(r.status));
 if(r.status!==1||!(r.stdout+r.stderr).includes(expected))throw Error('MUTATION_NOT_DETECTED '+name+' '+(r.stdout+r.stderr));results.push({name,exit:r.status,expected});
}
fs.writeFileSync(d+'/mutations.json',JSON.stringify(results,null,2));console.log('MUTATIONS 3/3 real child exit1');
