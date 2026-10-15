const fs=require('fs');
const path=require('path');
const {spawnSync}=require('child_process');
const root='E:/GitHub/Cogni-G';
const out=path.join(root,'docs/V6.8/取证/运行产物/DEF6-20261011');
const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE;
for(const key of Object.keys(env)) if(key.startsWith('COGNIG_')) delete env[key];
const jobs=[['o1',process.execPath,['test/v60-o1-llm-output-policy.js']],['f2',path.join(root,'node_modules/electron/dist/electron.exe'),['--no-sandbox','test/v68-f2-perturb-restore.js']]];
for(const [name,exe,args] of jobs){
  const r=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000});
  fs.writeFileSync(path.join(out,name+'.log'),(r.stdout||'')+(r.stderr||''));
  fs.writeFileSync(path.join(out,name+'.exit'),String(r.status)+'\n');
  console.log(name+' exit='+r.status+' '+((r.stdout||'')+(r.stderr||'')).split('\n').slice(-5).join('\n'));
  if(r.error || r.status!==0) process.exitCode=1;
}
