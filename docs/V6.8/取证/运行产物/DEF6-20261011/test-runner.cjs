const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process');
const root='E:/GitHub/Cogni-G',out=root+'/docs/V6.8/取证/运行产物/DEF6-20261011';
const [name,test]=process.argv.slice(2);if(!name||!test)throw Error('name and test required');
const env={...process.env,DEF6_RECEIPT_DIR:out,DEF6_RECEIPT_NAME:name};delete env.ELECTRON_RUN_AS_NODE;
for(const k of Object.keys(env))if(/^COGNIG_/i.test(k))delete env[k];
const r=spawnSync(root+'/node_modules/electron/dist/electron.exe',['--no-sandbox',test],{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000});
fs.writeFileSync(path.join(out,name+'.log'),(r.stdout||'')+(r.stderr||''));fs.writeFileSync(path.join(out,name+'.exit'),String(r.status)+'\n');
console.log(((r.stdout||'')+(r.stderr||'')).split('\n').filter(s=>/PASS|FAIL|ERROR|DEF6/.test(s)).join('\n'));
console.log('CHILD_EXIT='+r.status);if(r.error)throw r.error;process.exitCode=r.status===null?2:r.status;
