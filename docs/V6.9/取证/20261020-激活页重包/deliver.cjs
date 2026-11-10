const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root='E:/GitHub/Cogni-G',d=__dirname,asar=require(root+'/node_modules/@electron/asar');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
if(fs.readFileSync(d+'/runner.exit','utf8')!=='0')throw Error('RUNNER_NOT_PASSED');
const snapshot=JSON.parse(fs.readFileSync(d+'/source-snapshot.json','utf8'));
for(const row of snapshot)if(hash(fs.readFileSync(root+'/'+row.file))!==row.sha256)throw Error('SOURCE_CHANGED_DURING_PACKAGING '+row.file);
const archive=d+'/win-unpacked/resources/app.asar';
const checks=[];
for(const file of ['src/renderer/pages/onboarding-wizard.js','src/renderer/locales/en.js','src/renderer/pages/page-process-graph.js']) {
 const bytes=asar.extractFile(archive,path.normalize(file));
 if(hash(bytes)!==hash(fs.readFileSync(root+'/'+file)))throw Error('PACKAGED_SOURCE_MISMATCH '+file);
 checks.push({file,sha256:hash(bytes)});
}
const wizard=asar.extractFile(archive,path.normalize('src/renderer/pages/onboarding-wizard.js')).toString('utf8');
for(const text of ['owMachineCode','复制机器码','向授权人员申请本机许可证','选择许可证文件并激活'])if(!wizard.includes(text))throw Error('ACTIVATION_MISSING '+text);
const old=asar.extractFile('E:/CogniG-scratch/v69-graph-hint-repack-20261019/win-unpacked/resources/app.asar',path.normalize('src/renderer/pages/onboarding-wizard.js'));
if(hash(old)===checks[0].sha256)throw Error('OLD_WIZARD_STILL_PACKAGED');
const exeName='工智策 Setup 1.1.5.exe',source=d+'/'+exeName,bytes=fs.readFileSync(source),sha=hash(bytes);
const out=root+'/release/V6.9-20261020-activation-'+sha.slice(0,8);
fs.mkdirSync(out,{recursive:false});
for(const name of [exeName,exeName+'.blockmap'])if(fs.existsSync(d+'/'+name))fs.copyFileSync(d+'/'+name,out+'/'+name,fs.constants.COPYFILE_EXCL);
if(hash(fs.readFileSync(out+'/'+exeName))!==sha)throw Error('DELIVERY_COPY_MISMATCH');
const report={file:out+'/'+exeName,bytes:bytes.length,sha256:sha,appAsarSha256:hash(fs.readFileSync(archive)),sourceChecks:checks,previousWizardSha256:hash(old),checks:4,exit:0};
fs.writeFileSync(d+'/delivery.json',JSON.stringify(report,null,2));
fs.writeFileSync(d+'/activation-package-check.exit','0');
console.log(JSON.stringify(report,null,2));
