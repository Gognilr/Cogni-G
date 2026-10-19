'use strict';
const fs=require('fs'),cp=require('child_process'),assert=require('assert');const dir=__dirname;
for(const [name,mutation,expected] of [['source-green','0',0],['bounds-reverted-red','1',1]]){
const env={...process.env,TEMP:dir,TMP:dir,FILE_REPLAY_MUTATION:mutation};delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;
const fd=fs.openSync(dir+'/'+name+'.log','w');const r=cp.spawnSync('E:/GitHub/Cogni-G/node_modules/electron/dist/electron.exe',['--no-sandbox',dir+'/probe.js'],{cwd:'E:/GitHub/Cogni-G',env,stdio:['ignore',fd,fd],windowsHide:true});fs.closeSync(fd);fs.writeFileSync(dir+'/'+name+'.exit',String(r.status));assert.equal(r.status,expected,name);if(mutation==='1')assert.match(fs.readFileSync(dir+'/'+name+'.log','utf8'),/FILE_REPLAY_CANONICAL_WALL_TIME_INDEPENDENT_OF_HOST_TZ/);console.log(name+' exit='+r.status);
}fs.writeFileSync(dir+'/runner.exit','0');
