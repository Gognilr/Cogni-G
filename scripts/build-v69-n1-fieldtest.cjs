'use strict';
// Explicit N1 functional-test output. Does not install, sign, commit or overwrite an old package.
const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process');
const rework=process.argv.includes('--rework');
const root=path.resolve(__dirname,'..'),receipt=path.join(root,rework?'docs/V6.9/取证/20261029-T7-T2返工/出包':'docs/V6.9/取证/20261023-T组出包');
fs.mkdirSync(receipt,{recursive:true});
const completeFinal=process.argv.includes('--main-complete-final');
const providerFinal=completeFinal || process.argv.includes('--main-provider-final');
const utcFinal=providerFinal || process.argv.includes('--main-utc-final');
const finalMain=utcFinal || process.argv.includes('--main-final');
const output=path.join(root,rework?'release/V6.9-20261029-N1-rework':completeFinal?'release/V6.9-20261026-N1-T-group-complete':providerFinal?'release/V6.9-20261026-N1-T-group-provider':utcFinal?'release/V6.9-20261023-N1-T-group-utc':finalMain?'release/V6.9-20261023-N1-T-group-final':'release/V6.9-20261023-N1-T-group');
const gatewayOutput=path.join(root,rework?'release/CdpGateway-V6.9-20261029-N1-rework':'release/CdpGateway-V6.9-20261023-N1-T-group');
if(fs.existsSync(output)||(!finalMain&&fs.existsSync(gatewayOutput)))throw new Error('本批输出目录已存在；不得覆盖，请另选新目录');
const env={...process.env,NODE_ENV:'',CSC_IDENTITY_AUTO_DISCOVERY:'false',COGNIG_FIELD_TEST_BUILD:'1',COGNIG_FIELD_TEST_STAGING:'E:/CogniG-scratch/v69-fieldtest-20261019-staging',COGNIG_FIELD_TEST_EPOCH:'1792200713'};
delete env.COGNIG_FIELD_TEST_SEED_DB;
function run(name,args,cwd=root){
 const fd=fs.openSync(path.join(receipt,name+'.log'),'w');let result;
 try{result=spawnSync(process.execPath,args,{cwd,env,stdio:['ignore',fd,fd]});}finally{fs.closeSync(fd);}
 fs.writeFileSync(path.join(receipt,name+'.exit'),String(result.status??-1));
 if(result.status!==0)throw new Error(name+' failed exit='+result.status);
 console.log('PASS '+name);
}
run('root-build',['C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js','run','build']);
if(!finalMain)run('gateway-tsc',[path.join(root,'node_modules/typescript/bin/tsc'),'-p','tsconfig.main.json'],path.join(root,'CdpGateway'));
const common={electronDist:path.join(root,'node_modules/electron/dist')};
const rootConfig=path.join(receipt,completeFinal?'main-complete-final-builder.cjs':providerFinal?'main-provider-final-builder.cjs':utcFinal?'main-utc-final-builder.cjs':finalMain?'main-final-builder.cjs':'main-builder.cjs'),gwConfig=path.join(receipt,'gateway-builder.cjs');
fs.writeFileSync(rootConfig,`const base=require(${JSON.stringify(path.join(root,'scripts/electron-builder-fieldtest.cjs'))});module.exports={...base,...${JSON.stringify(common)},directories:{...base.directories,output:${JSON.stringify(output)}}};\n`);
fs.writeFileSync(gwConfig,`const base=require(${JSON.stringify(path.join(root,'CdpGateway/package.json'))}).build;module.exports={...base,...${JSON.stringify(common)},directories:{...base.directories,output:${JSON.stringify(gatewayOutput)}}};\n`);
const cli=path.join(root,'node_modules/electron-builder/out/cli/cli.js');
run(completeFinal?'main-complete-final-nsis':providerFinal?'main-provider-final-nsis':utcFinal?'main-utc-final-nsis':finalMain?'main-final-nsis':'main-nsis',[cli,'--config',rootConfig,'--win','--x64','--publish','never']);
if(!finalMain)run('gateway-nsis',[cli,'--projectDir',path.join(root,'CdpGateway'),'--config',gwConfig,'--win','--x64','--publish','never']);
const crypto=require('crypto');
const artifacts=[output,gatewayOutput].flatMap(dir=>fs.readdirSync(dir).filter(name=>name.endsWith('.exe')).map(name=>{const file=path.join(dir,name);return{file,bytes:fs.statSync(file).size,sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')};}));
fs.writeFileSync(path.join(receipt,'artifacts.json'),JSON.stringify(artifacts,null,2));console.log(JSON.stringify(artifacts,null,2));
